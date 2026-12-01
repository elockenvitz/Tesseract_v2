/**
 * How far back the reader's OWN quick thoughts stay reachable, in days.
 *
 * ── The defect (F-017) ────────────────────────────────────────────────────
 *
 * The feed widens a time window as the reader scrolls -- 90 days, then 30 more
 * per page -- which is right for sources that arrive constantly. A person's
 * own thoughts do not arrive constantly. Measured against production on
 * 2026-11-30:
 *
 *   organization            non-archived   inside 90d
 *   the reporting org                 15            1
 *   the demo org                       8            6
 *
 * So the author of fifteen thoughts opened the Thoughts lens and found one.
 * The other fourteen ran from 2025-12-10 to 2026-10-05, and reaching them
 * meant scrolling roughly nine pages to let the window creep outward -- on a
 * lens whose own empty state says "No thoughts captured yet", which is the
 * opposite of true.
 *
 * ── This is the same bug, in the same file, as PROPOSAL_DAYS_BACK ─────────
 *
 * `proposalWindowDays` exists because open trade proposals had exactly this
 * shape: "the rolling window left 1 of 23 ideas visible". The reasoning
 * transfers without modification. A thought is in the feed because its author
 * wrote it down to come back to; when they wrote it has nothing to do with
 * whether they should be able to find it. Authorship already bounds this
 * source, and age should not bound it again.
 *
 * Still bounded, because an unbounded feed query is a table scan waiting to
 * happen -- just bounded by something unrelated to scroll depth.
 *
 * ── What this deliberately does NOT widen ────────────────────────────────
 *
 * Only the reader's OWN thoughts. Other people's thoughts keep the rolling
 * window, because "what has my firm been thinking about lately" is a
 * reasonable thing for a feed to mean, and widening it for everyone would
 * change the feed's character rather than fix a retrieval bug. RLS is
 * unchanged either way: this can only ever widen a lower bound on rows the
 * caller was already permitted to read.
 */
export const AUTHORED_THOUGHT_DAYS_BACK = 365

/**
 * Which lower bound the reader's own thoughts should use.
 *
 * An explicit `timeRange` from the reader always wins, exactly as it does for
 * proposals: somebody who asks for the last week means it, and quietly serving
 * them a year would be the same class of mistake in the other direction.
 */
export function authoredThoughtWindowDays(
  timeRange: 'day' | 'week' | 'month' | 'all' | undefined,
  scrolledWindowDays: number,
): number {
  if (timeRange && timeRange !== 'all') return scrolledWindowDays
  return AUTHORED_THOUGHT_DAYS_BACK
}

/**
 * The PostgREST `or` predicate that lets the reader's own thoughts out of the
 * scroll window while leaving everyone else's inside it.
 *
 * Returns `null` when there is no signed-in user to compare against, so the
 * caller falls back to the plain rolling bound rather than emitting a filter
 * with an empty id in it — `created_by.eq.` matches nothing and would read as
 * "this author has no thoughts" rather than as a missing session.
 *
 * Lives here, as a string-returning function, so the behaviour is testable
 * without standing up a Supabase double deep enough that the double's own
 * fidelity becomes the thing under test.
 */
export function authoredThoughtOrFilter(
  userId: string | null | undefined,
  rollingStartIso: string,
): string | null {
  if (!userId) return null
  return `created_by.eq.${userId},created_at.gte.${rollingStartIso}`
}
