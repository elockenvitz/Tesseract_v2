/**
 * The All Assets screen, kept across a remount.
 *
 * ── The defect ───────────────────────────────────────────────────────────
 *
 * The criteria were component state. `AssetsListPage` is rendered by the
 * tab switcher without a key, so anything that remounts it — switching
 * workspace tabs and back, a dialog that re-renders the tree — discarded
 * the screen silently and the table returned to all 39 securities. Observed
 * in the running application: a screen reading "14 / 39 match" became
 * "no criteria — matches all assets" with no action by the reader.
 *
 * A saved screen persists in `asset_lists.screen_criteria`. All Assets has
 * no row and must not acquire one, so its screen persists here instead:
 * same session, same tab, nothing written to the database.
 *
 * ── Why the organisation is part of the key ──────────────────────────────
 *
 * A screen is built from one organisation's proprietary fields — its
 * targets, its coverage, its priorities. Restoring it after the reader
 * switches organisation would apply one tenant's thresholds to another
 * tenant's rows and present the result as theirs. Keying by organisation
 * means a switch produces an empty screen rather than a borrowed one.
 *
 * `sessionStorage`, not `localStorage`: a screen is a working state, not a
 * preference, and it should not still be there in a week. It is also not a
 * substitute for saved screens — §25 forbids presenting browser-local
 * persistence as organisation-wide saved screens, and this is deliberately
 * invisible: the reader saves a screen by making a list from it.
 */

import type { ScreenCriteria } from './screen-types'

const PREFIX = 'tesseract:all-assets-screen'

function keyFor(orgId: string | null): string {
  return `${PREFIX}:${orgId ?? 'no-org'}`
}

/**
 * Shape-check rather than trust.
 *
 * The value survives a reload, so it can be edited by hand or left behind
 * by an older build with a different shape. A malformed entry yields no
 * screen — which shows every security — rather than a half-screen, which
 * would show an arbitrary subset and look deliberate.
 */
function isCriteria(value: unknown): value is ScreenCriteria {
  if (!value || typeof value !== 'object') return false
  const g = value as Partial<ScreenCriteria>
  return (
    typeof g.id === 'string'
    && (g.combinator === 'AND' || g.combinator === 'OR')
    && Array.isArray(g.rules)
  )
}

export function readAllAssetsScreen(orgId: string | null): ScreenCriteria | null {
  try {
    const raw = sessionStorage.getItem(keyFor(orgId))
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isCriteria(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function writeAllAssetsScreen(
  orgId: string | null,
  criteria: ScreenCriteria | null,
): void {
  try {
    /* An empty rule set is not a screen. Storing it would restore a
       "screen" that selects everything, which is indistinguishable from
       no screen but renders a criteria panel claiming to be active. */
    if (!criteria || criteria.rules.length === 0) {
      sessionStorage.removeItem(keyFor(orgId))
      return
    }
    sessionStorage.setItem(keyFor(orgId), JSON.stringify(criteria))
  } catch {
    /* A disabled or full store costs the restore, not the screen. */
  }
}

/** Exported for the test that proves the organisation is in the key. */
export const allAssetsScreenKey = keyFor
