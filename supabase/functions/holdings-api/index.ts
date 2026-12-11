/**
 * Holdings API — REST endpoint for programmatic holdings upload.
 *
 * Client IT teams or custodians call this endpoint with a Bearer API key
 * to push daily holdings data.
 *
 * Endpoints:
 *   POST /holdings-api/upload
 *     Headers: Authorization: Bearer hk_xxxxxxxx
 *     Body: {
 *       portfolio_id: "uuid" (optional — uses first active portfolio if omitted),
 *       snapshot_date: "2026-04-08" (optional — defaults to today),
 *       positions: [
 *         { symbol: "AAPL", shares: 1000, price: 180.50, market_value: 180500 },
 *         { symbol: "MSFT", shares: 500 }
 *       ]
 *     }
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') || 'https://tesseract.app',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// Simple SHA-256 hash for API key verification
async function hashKey(key: string): Promise<string> {
  const encoder = new TextEncoder()
  const data = encoder.encode(key)
  const hashBuffer = await crypto.subtle.digest('SHA-256', data)
  const hashArray = Array.from(new Uint8Array(hashBuffer))
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('')
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const supabase = createClient(supabaseUrl, serviceRoleKey)

    // 1. Authenticate via API key
    const authHeader = req.headers.get('authorization') || ''
    const apiKey = authHeader.replace(/^Bearer\s+/i, '').trim()

    if (!apiKey || !apiKey.startsWith('hk_')) {
      return new Response(JSON.stringify({ error: 'Invalid API key format. Expected: Bearer hk_...' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const keyHash = await hashKey(apiKey)
    const { data: keyRecord, error: keyErr } = await supabase
      .from('holdings_api_keys')
      // `created_by` is read further down, for `holdings_upload_log.uploaded_by`.
      // It was missing from this list, which is the whole of the bug fixed
      // below: a column you do not select is `undefined`, not absent.
      .select('id, organization_id, permissions, expires_at, is_active, created_by')
      .eq('key_hash', keyHash)
      .eq('is_active', true)
      .single()

    if (keyErr || !keyRecord) {
      return new Response(JSON.stringify({ error: 'Invalid or expired API key' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    if (keyRecord.expires_at && new Date(keyRecord.expires_at) < new Date()) {
      return new Response(JSON.stringify({ error: 'API key has expired' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // Update last_used_at
    await supabase.from('holdings_api_keys')
      .update({ last_used_at: new Date().toISOString() })
      .eq('id', keyRecord.id)

    // 2. Parse request body
    const body = await req.json()
    const { portfolio_id, snapshot_date, positions } = body

    if (!positions || !Array.isArray(positions) || positions.length === 0) {
      return new Response(JSON.stringify({ error: 'positions array is required and must not be empty' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // 3. Resolve portfolio
    let portfolioId = portfolio_id
    if (!portfolioId) {
      const { data: portfolios } = await supabase
        .from('portfolios')
        .select('id')
        .eq('organization_id', keyRecord.organization_id)
        .eq('is_active', true)
        .limit(1)
      portfolioId = portfolios?.[0]?.id
    }

    if (!portfolioId) {
      return new Response(JSON.stringify({ error: 'No portfolio found. Provide portfolio_id or create a portfolio first.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // Verify portfolio belongs to the org
    const { data: portfolio } = await supabase
      .from('portfolios')
      .select('id, organization_id')
      .eq('id', portfolioId)
      .single()

    if (!portfolio || portfolio.organization_id !== keyRecord.organization_id) {
      return new Response(JSON.stringify({ error: 'Portfolio not found or does not belong to your organization' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // 4. Validate positions
    const warnings: string[] = []
    const validPositions: any[] = []

    for (let i = 0; i < positions.length; i++) {
      const p = positions[i]
      if (!p.symbol || typeof p.symbol !== 'string') {
        warnings.push(`Position ${i}: missing or invalid symbol, skipped`)
        continue
      }
      if (p.shares === undefined || p.shares === null || isNaN(Number(p.shares))) {
        warnings.push(`Position ${i} (${p.symbol}): missing or invalid shares, skipped`)
        continue
      }
      validPositions.push({
        symbol: p.symbol.toUpperCase().trim(),
        shares: Number(p.shares),
        price: p.price != null ? Number(p.price) : null,
        market_value: p.market_value != null ? Number(p.market_value) : null,
        cost_basis: p.cost_basis != null ? Number(p.cost_basis) : null,
        weight_pct: p.weight_pct != null ? Number(p.weight_pct) : null,
        sector: p.sector || null,
        asset_class: p.asset_class || null,
      })
    }

    if (validPositions.length === 0) {
      return new Response(JSON.stringify({ error: 'No valid positions in payload', warnings }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // 5. Resolve symbols against assets table
    const symbols = validPositions.map((p: any) => p.symbol)
    const { data: assets } = await supabase.from('assets').select('id, symbol').in('symbol', symbols)
    const assetMap = new Map((assets || []).map((a: any) => [a.symbol, a.id]))

    const unresolvedSymbols = symbols.filter(s => !assetMap.has(s))
    if (unresolvedSymbols.length > 0) {
      warnings.push(`Unresolved symbols: ${unresolvedSymbols.join(', ')}`)
    }

    // 6. Create snapshot
    const date = snapshot_date || new Date().toISOString().split('T')[0]
    const totalMarketValue = validPositions.reduce((s: number, p: any) => s + (p.market_value || 0), 0)

    const { data: snapshot, error: snapErr } = await supabase
      .from('portfolio_holdings_snapshots')
      .upsert({
        portfolio_id: portfolioId,
        organization_id: keyRecord.organization_id,
        snapshot_date: date,
        source: 'api_sync',
        total_market_value: totalMarketValue || null,
        total_positions: validPositions.length,
      }, { onConflict: 'portfolio_id,snapshot_date' })
      .select('id')
      .single()

    if (snapErr) {
      return new Response(JSON.stringify({ error: `Snapshot creation failed: ${snapErr.message}` }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    /*
     * 7. Replace the positions for this snapshot -- write first, prune second.
     *
     * ── What this was, and what it cost ──────────────────────────────────
     *
     * This read:
     *
     *   await supabase.from('portfolio_holdings_positions')
     *     .delete().eq('snapshot_id', snapshot.id)       // UNCHECKED
     *   ...
     *   const { error: posErr } = await ... .insert(positionRows)
     *
     * Two distinct failures, both silent in the worst way.
     *
     * The destroy came FIRST and was NOT ATOMIC with the write. Between the
     * two statements the snapshot holds zero positions. If the insert then
     * failed -- one bad numeric, a constraint, a timeout, a dropped
     * connection -- the portfolio was left with a snapshot row still
     * advertising `total_positions: N` and `total_market_value: X`, and NO
     * position rows behind it. The previous good upload was gone. On a
     * same-date re-upload that is the normal path, because the snapshot
     * upsert on (portfolio_id, snapshot_date) reuses the existing snapshot id
     * rather than making a new one.
     *
     * And the delete's error was discarded, so a failed destroy fell through
     * to an insert that then collided on
     * `portfolio_holdings_positions_snapshot_id_symbol_key` and failed the
     * whole upload for a reason the caller could not act on.
     *
     * ── The fix, and why this shape ──────────────────────────────────────
     *
     * `(snapshot_id, symbol)` is UNIQUE in production, so the new state can
     * be written over the old one directly:
     *
     *   1. UPSERT every incoming position on (snapshot_id, symbol).
     *   2. THEN delete the rows for this snapshot whose symbol is not in the
     *      incoming set.
     *
     * Still two statements, so still not a transaction -- PostgREST gives no
     * multi-statement transaction. But the ORDER is now the safe one. A
     * failure at step 1 leaves the previous upload untouched. A failure at
     * step 2 leaves a superset: every current position is correct, and some
     * positions that have since been closed linger. Both are recoverable by
     * re-running. Neither is an empty snapshot that claims to hold value.
     *
     * Both errors are checked.
     */
    const positionRows = validPositions.map((p: any) => ({
      snapshot_id: snapshot.id,
      portfolio_id: portfolioId,
      organization_id: keyRecord.organization_id,
      asset_id: assetMap.get(p.symbol) || null,
      symbol: p.symbol,
      shares: p.shares,
      price: p.price,
      market_value: p.market_value,
      cost_basis: p.cost_basis,
      weight_pct: p.weight_pct,
      sector: p.sector,
      asset_class: p.asset_class,
    }))

    const { error: posErr } = await supabase
      .from('portfolio_holdings_positions')
      .upsert(positionRows, { onConflict: 'snapshot_id,symbol' })

    if (posErr) {
      // Nothing was destroyed. The previous upload for this snapshot is intact.
      return new Response(JSON.stringify({ error: `Position write failed: ${posErr.message}` }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    /*
     * Prune the symbols this upload no longer carries. After the write, so a
     * failure here leaves a superset rather than a hole.
     *
     * Done by reading the stored symbols and deleting an explicit list, NOT
     * by `.not('symbol', 'in', '(...)')` with a hand-built list. A symbol is
     * caller-supplied text; hand-quoting it into a PostgREST filter is a
     * string-injection seam, and a symbol containing a quote or comma would
     * silently change which rows the delete matched. `.in()` with an array
     * lets the client do the escaping.
     */
    const incoming = new Set(positionRows.map((p: { symbol: string }) => p.symbol))
    const { data: storedRows, error: storedErr } = await supabase
      .from('portfolio_holdings_positions')
      .select('symbol')
      .eq('snapshot_id', snapshot.id)

    const stale = (storedRows ?? [])
      .map((r: { symbol: string }) => r.symbol)
      .filter((s: string) => !incoming.has(s))

    const { error: deleteErr } = stale.length > 0
      ? await supabase
        .from('portfolio_holdings_positions')
        .delete()
        .eq('snapshot_id', snapshot.id)
        .in('symbol', stale)
      : { error: null }

    const pruneErr = storedErr ?? deleteErr

    if (pruneErr) {
      // Reported, not fatal: every position in this upload is already written
      // and correct. Closed positions may linger until the next run, which is
      // why this says so rather than returning 200 in silence.
      console.error(`[holdings-api] positions written but prune failed: ${pruneErr.message}`)
      return new Response(JSON.stringify({
        warning: 'Positions were written, but closed positions could not be removed. Re-run to finish.',
        error: pruneErr.message,
        snapshot_id: snapshot.id,
        positions_written: positionRows.length,
      }), {
        status: 207,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    /*
     * 8. Log the upload. NON-BLOCKING, and now actually non-blocking.
     *
     * ── What this was, and why it reported a false failure ────────────────
     *
     * This read `.insert({ ... }).catch(() => {}) // Non-blocking`.
     *
     * `.insert()` returns a `PostgrestFilterBuilder`. That object implements
     * `then`, so it is awaitable -- but it is NOT a Promise and has no
     * `catch`. So `.catch(...)` was `undefined`, and calling it threw
     * `TypeError: ....catch is not a function`.
     *
     * The throw happens at step 8, AFTER step 7 has already committed the
     * positions. The whole handler is inside one `try` whose `catch` returns
     * HTTP 500. So the actual behaviour of a SUCCESSFUL upload was:
     *
     *   1. positions written to the snapshot        committed
     *   2. the "non-blocking" log call throws       TypeError
     *   3. the outer catch returns 500              "catch is not a function"
     *   4. the client is told the upload FAILED     while the data is in
     *
     * A client that retries on 500 -- which is the correct thing for a client
     * to do -- double-writes holdings. That is the part that makes this a
     * data-integrity defect rather than a crash.
     *
     * ── The fix, and why there is no catch at all now ─────────────────────
     *
     * The Supabase client does not throw on a failed insert; it RESOLVES with
     * `{ error }`. So the original `catch` was both broken and unnecessary --
     * there was never an exception for it to catch. Reading the error and
     * logging it is the whole of what "non-blocking" needs to mean here.
     *
     * Found by `deno check`, on the first run of a gate that did not exist
     * this morning. Nothing had ever typechecked this file.
     */
    // No creator on the key means no value for a NOT NULL column that is a
    // foreign key to `users`. Skipped and recorded, rather than attempted and
    // silently rejected by the database.
    if (!keyRecord.created_by) {
      console.error(
        'holdings_upload_log row SKIPPED: API key',
        keyRecord.id,
        'has no created_by, and uploaded_by is NOT NULL referencing users(id).',
        'The upload itself succeeded; snapshot',
        snapshot.id,
      )
    }

    const { error: uploadLogError } = keyRecord.created_by
      ? await supabase.from('holdings_upload_log').insert({
      organization_id: keyRecord.organization_id,
      portfolio_id: portfolioId,
      snapshot_id: snapshot.id,
      filename: `api_upload_${date}`,
      snapshot_date: date,
      positions_count: validPositions.length,
      warnings,
      status: warnings.length > 0 ? 'partial' : 'success',
      /*
       * The person who created the API key.
       *
       * This read `keyRecord.created_by || keyRecord.id`, and `created_by`
       * was NOT in the select above, so it was always `undefined` and the
       * fallback always won. The fallback is a `holdings_api_keys.id`, and
       * the column it lands in is
       *
       *     holdings_upload_log.uploaded_by  FOREIGN KEY -> users(id)
       *
       * An API key id is not a user id, so the insert violated that foreign
       * key EVERY time. Not sometimes: every time. Before #464 the broken
       * `.catch` turned that into an HTTP 500 on a successful upload; after
       * #464 it logged and carried on. Either way the audit row was never
       * going to be written, so #464 fixed the symptom and this fixes the
       * cause.
       *
       * The fallback is gone rather than repaired. `uploaded_by` is NOT NULL
       * -- which I checked rather than assumed, having first written `?? null`
       * here and been wrong -- so there is no honest value to substitute when
       * a key has no creator. The audit row is skipped in that case instead,
       * a few lines up, and the skip is logged. A row naming the wrong thing
       * is worse than a row that is absent and accounted for.
       *
       * Found by `deno check` as TS2339: Property 'created_by' does not
       * exist on type '{ id: any; organization_id: any; permissions: any;
       * expires_at: any; is_active: any; }'. The compiler had the answer
       * written out in full; nothing had ever asked it.
       */
      uploaded_by: keyRecord.created_by,
        })
      : { error: null }
    if (uploadLogError) {
      // Deliberately not returned to the caller and deliberately not thrown.
      // The positions are already committed and the upload genuinely
      // succeeded; a missing audit-log row must not turn that into a failure
      // report, which is the exact mistake being corrected here.
      console.error(
        'holdings_upload_log insert failed (non-blocking):',
        uploadLogError.message,
      )
    }

    return new Response(JSON.stringify({
      success: true,
      snapshot_id: snapshot.id,
      snapshot_date: date,
      positions_count: validPositions.length,
      warnings,
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })

  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
