import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The embed that silently returned nothing.
 *
 * ── What happened ──────────────────────────────────────────────────────────
 *
 * The committed-trade read shipped with a bare `decision_requests(...)` embed.
 * PostgREST refused the whole request with 300 PGRST201, because TWO foreign
 * keys join these tables:
 *
 *   accepted_trades_decision_request_id_fkey
 *     accepted_trades.decision_request_id -> decision_requests.id
 *   decision_requests_accepted_trade_id_fkey
 *     decision_requests.accepted_trade_id -> accepted_trades.id
 *
 * A refused query in this hook is an EMPTY map, not an error anyone sees. So
 * every decision read as though no trade had ever been committed against it,
 * the Outcomes banner kept saying "9 decisions unmatched after 30+ days", and
 * the deploy looked like a no-op. The fifteen rule tests all passed, because
 * the rule was right; only the live request shape was wrong.
 *
 * ── Why this test reads source text, which is normally wrong ───────────────
 *
 * The honest check is the request itself, and it was run: against staging, the
 * disambiguated select returns all 16 trades, 16 with a direct link and 16
 * complete-and-dated. But a unit suite cannot reach PostgREST, and nothing
 * else in the repository would notice this regressing -- a bare embed
 * type-checks, lints and renders a plausible empty state.
 *
 * So this asserts the one thing that distinguishes the broken shape from the
 * working one, and nothing else about the query. It is a guard against a
 * specific silent failure, not a description of the code.
 */

const HOOK = join(process.cwd(), 'src/hooks/useDecisionAccountability.ts')

describe('the committed-trade embed', () => {
  const source = readFileSync(HOOK, 'utf8')

  it('names the foreign key, because two of them join these tables', () => {
    expect(source).toContain(
      'decision_requests!accepted_trades_decision_request_id_fkey(trade_queue_item_id)',
    )
  })

  it('never embeds decision_requests without naming which key', () => {
    // The literal PostgREST rejects, matched anywhere in the file -- prose
    // included. There is no reading of an unqualified embed here that works,
    // so the hook's own comment is written to avoid spelling it too. That is
    // deliberate: a guard narrowed to "but not in a comment" is a guard that
    // can be talked past.
    const bare = /decision_requests\(/g
    const hits = source.match(bare) || []
    expect(hits).toHaveLength(0)
  })

  it('keeps the select free of comments, which go into the URL verbatim', () => {
    // The first fix put the explanation INSIDE the template literal. The
    // select string is sent as a query parameter exactly as written, so a
    // `/* ... */` in it is not a comment -- it is column names.
    const select = source.slice(
      source.indexOf("from('accepted_trades')"),
      source.indexOf('.eq(\'is_active\', true)'),
    )
    expect(select).not.toContain('/*')
    expect(select).not.toContain('//')
  })
})
