/**
 * Pure evaluator: does an asset satisfy a screen's criteria tree?
 * Used both by the client-side results hook and, potentially, by a
 * future server-side RPC.
 *
 * ── This is now a view onto the three-valued engine ──────────────────────
 *
 * `screen-evaluation.ts` answers match / non-match / insufficient data.
 * "Matched" is `true`, so this function is defined as that and nothing else.
 * The matched set is unchanged; what used to be lumped into `false` now
 * splits into a definitive failure and an unanswerable condition, which is
 * what a screen needs in order to tell "we priced it at 2%" apart from "we
 * never priced it".
 *
 * Callers that only need membership keep using this. Anything that reports
 * counts, or explains a verdict, must use the three-valued engine directly —
 * a boolean cannot carry the third answer, so re-deriving it here would
 * reintroduce exactly the conflation this replaced.
 */

import type { ScreenCriteria } from './screen-types'
import { evaluateCriteriaTri } from './screen-evaluation'

export function evaluateCriteria(asset: any, criteria: ScreenCriteria | null | undefined): boolean {
  return evaluateCriteriaTri(asset, criteria) === true
}
