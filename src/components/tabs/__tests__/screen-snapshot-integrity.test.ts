/**
 * Turning a screen's matches into a list, honestly.
 *
 * ── Two defects in the shipped snapshot mutation ─────────────────────────
 *
 * 1. THE LIST WAS BORN WITHOUT AN AUTHORISED ORGANISATION.
 *
 *    The insert carried no `organization_id`. A BEFORE INSERT trigger
 *    (`set_asset_lists_org_id`) fills it from `users.current_organization_id`,
 *    so the row was never null — which is what made it invisible. That
 *    column is mutable session state, not the organisation the workspace is
 *    showing, and when the two differ the snapshot is filed under whichever
 *    the row happened to say last. Same defect as SaveAsListButton
 *    (36b0b7ce) and AddToListButton (288942e4), one more call site.
 *
 * 2. A HALF-CREATED LIST WAS REPORTED AS A FAILURE AND NOTHING ELSE.
 *
 *    Creating the list and inserting its members are two statements with no
 *    transaction around them. When the second failed the mutation threw, so
 *    the reader saw an error — while an EMPTY list carrying the screen's
 *    name and the word "snapshot" sat in their sidebar looking like it had
 *    worked.
 *
 * ── What these assert ────────────────────────────────────────────────────
 *
 * The mutation lives inside a 1,100-line component and closes over six
 * hooks; rendering it to exercise a Supabase failure would test the mock.
 * These assert the contract at the call site, which is where both defects
 * lived and where both failed silently — a missing column and a missing
 * sentence, neither of which raises anything.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const SRC = readFileSync(resolve(process.cwd(), 'src/components/tabs/ListTab.tsx'), 'utf8')

/**
 * The snapshot mutation's body, so neighbouring code cannot satisfy these.
 *
 * Comments are stripped, the way lists-pane.test.tsx does it, because this
 * mutation's own prose names the defects it fixes — including the literal
 * `organization_id: null` it no longer sends. Without stripping, an
 * assertion that the code does NOT do something is satisfied or tripped by
 * the comment explaining why it does not.
 */
const stripComments = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const SNAPSHOT = (() => {
  const start = SRC.indexOf('const snapshotScreenMutation')
  expect(start, 'snapshotScreenMutation not found').toBeGreaterThan(-1)
  return stripComments(SRC.slice(start, SRC.indexOf('const isLoading =', start)))
})()

describe('a list made from a screen is born in the right organisation', () => {
  it('stamps the organisation at the call site', () => {
    expect(SNAPSHOT).toMatch(/organization_id: currentOrgId/)
  })

  it('reads the organisation from the authorised context, not the session row', () => {
    // useOrganizationOptional is the canonical reader. Anything else here —
    // a users table read, a JWT claim — would be the trigger's mistake moved
    // into the client.
    expect(SRC).toMatch(/useOrganizationOptional\(\)\?\.currentOrgId \?\? null/)
    // Comments are already stripped, so this is the code: the mutation must
    // not read the session column itself, and must not send anything but
    // the authorised context as the organisation.
    expect(SNAPSHOT).not.toMatch(/current_organization_id/)
    const sent = [...SNAPSHOT.matchAll(/organization_id:\s*([A-Za-z0-9_.?]+)/g)].map(m => m[1])
    expect(sent).toEqual(['currentOrgId'])
  })

  it('fails closed when no organisation is selected', () => {
    // Sending null would hand the decision back to the trigger and create
    // exactly the organisation-ambiguous record the preceding assignment
    // ruled out. "No organisation" is not "whichever one was last named".
    expect(SNAPSHOT).toMatch(/if \(!currentOrgId\)/)
    const guard = SNAPSHOT.slice(SNAPSHOT.indexOf('if (!currentOrgId)'))
    expect(guard.slice(0, 200)).toMatch(/throw new Error/)
  })

  it('refuses the guard before it reaches either insert', () => {
    // Order matters: a denied snapshot must leave no row behind.
    expect(SNAPSHOT.indexOf('if (!currentOrgId)'))
      .toBeLessThan(SNAPSHOT.indexOf(".from('asset_lists')"))
  })
})

describe('a half-created list is described, not hidden', () => {
  it('names the list and the count when the members fail to insert', () => {
    const branch = SNAPSHOT.slice(SNAPSHOT.indexOf('if (itemsErr)'))
    expect(branch).toMatch(/was created but none of its/)
    expect(branch).toMatch(/matchIds\.length/)
    expect(branch).toMatch(/so it is empty/)
  })

  it('carries the underlying error rather than swallowing it', () => {
    const branch = SNAPSHOT.slice(SNAPSHOT.indexOf('if (itemsErr)'))
    expect(branch).toMatch(/itemsErr\.message/)
  })

  it('does not delete the partial list on the error path', () => {
    // A destructive write on an error path, against a row nobody has looked
    // at, and the populated-list deletion trigger conflict means the cleanup
    // could fail halfway too. The reader can see it and decide.
    expect(SNAPSHOT).not.toMatch(/\.delete\(\)/)
    expect(SNAPSHOT).toMatch(/left in place for you to review or delete/)
  })

  it('still throws, because the snapshot did not complete', () => {
    // Reporting success over an empty list would be the opposite defect.
    const branch = SNAPSHOT.slice(SNAPSHOT.indexOf('if (itemsErr)'))
    expect(branch.slice(0, 400)).toMatch(/throw new Error/)
  })
})

describe('the membership captured is the one the reader confirmed', () => {
  it('reads the match set once, before either write', () => {
    // Re-reading per statement would let the screen re-evaluate mid-flight
    // and write a set the reader never saw a count for.
    expect(SNAPSHOT).toMatch(/const matchIds = screenAssets\.map\(a => a\.id\)/)
    expect(SNAPSHOT.indexOf('const matchIds'))
      .toBeLessThan(SNAPSHOT.indexOf(".from('asset_lists')"))
    // One read, not one per insert.
    expect(SNAPSHOT.match(/screenAssets\.map/g) || []).toHaveLength(1)
  })

  it('refuses to create an empty snapshot', () => {
    expect(SNAPSHOT).toMatch(/matchIds\.length === 0/)
  })

  it('reports how many were added on success', () => {
    expect(SNAPSHOT).toMatch(/added: matchIds\.length/)
  })
})
