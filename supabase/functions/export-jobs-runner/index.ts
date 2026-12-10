import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: Record<string, any>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

const WORKER_ID = `export-runner-${crypto.randomUUID().slice(0, 8)}`;

// Tables to export per org (tenant-scoped)
const EXPORT_TABLES = [
  { table: 'organizations', filter: 'id' },
  { table: 'organization_governance', filter: 'organization_id' },
  { table: 'organization_memberships', filter: 'organization_id' },
  { table: 'organization_invites', filter: 'organization_id' },
  { table: 'organization_domains', filter: 'organization_id' },
  { table: 'organization_identity_providers', filter: 'organization_id' },
  { table: 'teams', filter: 'organization_id' },
  { table: 'portfolios', filter: 'organization_id', via: 'teams' },
  { table: 'workflows', filter: 'organization_id' },
  { table: 'projects', filter: 'organization_id' },
  { table: 'themes', filter: 'organization_id' },
  { table: 'topics', filter: 'organization_id' },
  { table: 'captures', filter: 'organization_id' },
  { table: 'calendar_events', filter: 'organization_id' },
];

async function gatherExportData(
  supabase: any,
  orgId: string,
  scope: string
): Promise<Record<string, any>> {
  const result: Record<string, any> = {};

  for (const def of EXPORT_TABLES) {
    try {
      if (def.table === 'organizations') {
        const { data } = await supabase.from(def.table).select('*').eq('id', orgId).maybeSingle();
        result[def.table] = data ? [data] : [];
      } else if (def.table === 'portfolios' && def.via === 'teams') {
        // Portfolios are linked via teams.organization_id
        const { data: teamIds } = await supabase
          .from('teams')
          .select('id')
          .eq('organization_id', orgId);
        if (teamIds && teamIds.length > 0) {
          const ids = teamIds.map((t: any) => t.id);
          const { data } = await supabase.from('portfolios').select('*').in('team_id', ids);
          result[def.table] = data || [];
        } else {
          result[def.table] = [];
        }
      } else {
        const { data } = await supabase
          .from(def.table)
          .select('*')
          .eq(def.filter, orgId)
          .limit(10000);
        result[def.table] = data || [];
      }
    } catch (e: any) {
      // Non-fatal: skip tables that don't exist or error
      result[def.table] = { error: e?.message || 'fetch_failed' };
    }
  }

  // If full scope, include audit log (respect retention)
  if (scope === 'full') {
    try {
      const { data: gov } = await supabase
        .from('organization_governance')
        .select('retention_days_audit_log')
        .eq('organization_id', orgId)
        .maybeSingle();
      const retentionDays = gov?.retention_days_audit_log || 365;
      const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString();

      const { data } = await supabase
        .from('organization_audit_log')
        .select('*')
        .eq('organization_id', orgId)
        .gte('created_at', cutoff)
        .order('created_at', { ascending: false })
        .limit(50000);
      result['organization_audit_log'] = data || [];
    } catch (e: any) {
      result['organization_audit_log'] = { error: e?.message };
    }
  }

  return result;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, serviceRoleKey);

  try {
    // 0. Release stale locks from crashed workers (Phase 16.1A)
    const { data: released, error: releaseErr } = await supabase.rpc(
      'release_stale_export_locks',
      { p_max_age: '30 minutes' }
    );
    if (releaseErr) {
      console.error('Stale lock release error:', releaseErr);
      // Non-fatal: continue to claim jobs
    } else if (released && released > 0) {
      console.log(`Released ${released} stale export lock(s)`);
    }

    // 1. Claim jobs
    const { data: jobs, error: claimErr } = await supabase.rpc('claim_next_export_job', {
      p_worker_id: WORKER_ID,
      p_limit: 3,
    });

    if (claimErr) {
      console.error('Claim error:', claimErr);
      return json({ error: claimErr.message }, 500);
    }

    if (!jobs || jobs.length === 0) {
      return json({ message: 'No jobs to process', worker: WORKER_ID });
    }

    const results: Array<{ job_id: string; status: string; error?: string }> = [];

    for (const job of jobs) {
      try {
        // 2. Gather data
        const exportData = await gatherExportData(supabase, job.organization_id, job.scope);

        // Add metadata
        const artifact = {
          export_version: '1.0',
          organization_id: job.organization_id,
          job_id: job.id,
          scope: job.scope,
          exported_at: new Date().toISOString(),
          tables: exportData,
        };

        const jsonStr = JSON.stringify(artifact, null, 2);
        const bytes = new TextEncoder().encode(jsonStr).length;
        const storagePath = `${job.organization_id}/${job.id}.json`;

        // 3. Upload to storage
        const { error: uploadErr } = await supabase.storage
          .from('org-exports')
          .upload(storagePath, jsonStr, {
            contentType: 'application/json',
            upsert: true,
          });

        if (uploadErr) throw new Error(`Upload failed: ${uploadErr.message}`);

        // 4. Create signed URL (7 day expiry)
        const expiresAt = new Date(Date.now() + 7 * 86400000);
        const { data: signedData, error: signErr } = await supabase.storage
          .from('org-exports')
          .createSignedUrl(storagePath, 7 * 86400); // seconds

        if (signErr) throw new Error(`Signed URL failed: ${signErr.message}`);

        // 5. Mark complete
        const { error: completeErr } = await supabase.rpc('complete_export_job', {
          p_job_id: job.id,
          p_storage_path: storagePath,
          p_result_url: signedData?.signedUrl || null,
          p_expires_at: expiresAt.toISOString(),
          p_bytes: bytes,
        });

        if (completeErr) throw new Error(`Complete RPC failed: ${completeErr.message}`);

        results.push({ job_id: job.id, status: 'succeeded' });
      } catch (jobErr: any) {
        console.error(`Job ${job.id} failed:`, jobErr);

        // Mark failed with retry
        await supabase.rpc('fail_export_job', {
          p_job_id: job.id,
          p_error_code: 'EXPORT_ERROR',
          p_error_message: jobErr?.message?.slice(0, 1000) || 'Unknown error',
        });

        results.push({ job_id: job.id, status: 'failed', error: jobErr?.message });
      }
    }

    return json({
      worker: WORKER_ID,
      processed: results.length,
      results,
    });
  } catch (err: any) {
    console.error('Export runner error:', err);
    return json({ error: err?.message || 'Internal error' }, 500);
  }
});
