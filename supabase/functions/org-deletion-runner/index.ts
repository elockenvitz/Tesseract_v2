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

const WORKER_ID = `deletion-runner-${crypto.randomUUID().slice(0, 8)}`;

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, serviceRoleKey);

  try {
    // 1. Release stale locks first
    const { data: released } = await supabase.rpc('release_stale_deletion_locks', {
      p_stale_minutes: 30,
    });
    if (released && released > 0) {
      console.log(`Released ${released} stale deletion locks`);
    }

    // 2. Claim orgs due for deletion
    const { data: orgs, error: claimErr } = await supabase.rpc('claim_next_org_deletion', {
      p_worker_id: WORKER_ID,
      p_limit: 5,
    });

    if (claimErr) {
      console.error('Claim error:', claimErr);
      return json({ error: claimErr.message }, 500);
    }

    if (!orgs || orgs.length === 0) {
      return json({ message: 'No orgs due for deletion', worker: WORKER_ID });
    }

    const results: Array<{ organization_id: string; org_name: string; status: string; error?: string }> = [];

    for (const org of orgs) {
      try {
        // 3. Execute soft deletion
        const { error: execErr } = await supabase.rpc('execute_org_deletion', {
          p_org_id: org.organization_id,
        });

        if (execErr) throw new Error(execErr.message);

        results.push({
          organization_id: org.organization_id,
          org_name: org.org_name,
          status: 'deleted',
        });
      } catch (delErr: any) {
        console.error(`Deletion failed for org ${org.organization_id}:`, delErr);

        // Release lock on failure
        await supabase
          .from('organization_governance')
          .update({
            deletion_locked_at: null,
            deletion_locked_by: null,
            updated_at: new Date().toISOString(),
          })
          .eq('organization_id', org.organization_id);

        // Audit the failure
        await supabase.from('organization_audit_log').insert({
          organization_id: org.organization_id,
          actor_id: null,
          action: 'org.deletion_failed',
          target_type: 'organization',
          target_id: org.organization_id,
          details: { error: delErr?.message?.slice(0, 500), worker: WORKER_ID },
        });

        results.push({
          organization_id: org.organization_id,
          org_name: org.org_name,
          status: 'failed',
          error: delErr?.message,
        });
      }
    }

    return json({
      worker: WORKER_ID,
      processed: results.length,
      results,
    });
  } catch (err: any) {
    console.error('Deletion runner error:', err);
    return json({ error: err?.message || 'Internal error' }, 500);
  }
});
