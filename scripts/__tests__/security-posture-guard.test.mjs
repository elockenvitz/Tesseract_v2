/**
 * Non-vacuity proof for scripts/security-posture-guard.mjs.
 *
 * CLAUDE.md standing rule 3: a gate must be shown to FAIL when it should, by
 * deliberate injection, and the documented recurring defect in this repository
 * is a gate that asserts a threshold rather than the subject the threshold
 * governs. So every test here follows the same shape:
 *
 *   1. establish a CLEAN input that the guard passes,
 *   2. inject ONE defect of the kind the check exists to catch,
 *   3. assert the guard now reports a finding, naming the subject,
 *   4. where it matters, assert the clean case is still clean, so the test
 *      cannot be passing because the guard fails on everything.
 *
 * The injections are the real failure shapes, measured on 2026-11-29:
 *   A2  a function deployed with verify_jwt off while its declared class
 *       requires a verified caller          <- fetch-url-metadata, v12
 *   A4  a committed fix production is not running
 *                                           <- fetch-url-metadata, 311 days
 *   B1  a privileged, browser-reachable view with no security_invoker
 *                                           <- organization_members_v
 *   C1  a new anon-executable callable SECURITY DEFINER function
 *                                           <- the class behind 23 of 118
 *
 * And the traps the guard must not fall into:
 *   - an exemption that names a test which does not exist, or which exists
 *     and asserts nothing, must NOT satisfy a reachable view,
 *   - 95 trigger-returning functions must not be reported, because PostgreSQL
 *     cannot execute them outside a trigger,
 *   - the ratchet must fail on a RISE and not on the current value, which is
 *     the "asserts a threshold rather than the subject" defect,
 *   - a stale capture must report UNVERIFIED and not PASS.
 */
import { describe, it, expect } from 'vitest'
import {
  captureRefreshUnavailability,
  evaluatePosture,
  ackCovers,
  parseDeployAllowlist,
  sharedImportsOf,
  UNDEPLOYED_GRACE_MS,
} from '../security-posture-guard.mjs'

const NOW = Date.parse('2026-11-29T12:00:00Z')
const DAY = 86_400_000

/** A capture and exemption pair with nothing wrong with it. */
function clean() {
  return {
    capture: {
      captured_at: new Date(NOW - DAY).toISOString(),
      project_ref: 'wfcebeagznzgeuyysbnt',
      edgeFunctions: [
        {
          slug: 'gated-fn',
          version: 7,
          verify_jwt: true,
          updated_at: NOW - DAY,
          provenance: 'ci',
        },
      ],
      views: [
        { name: 'safe_v', security_invoker: 'true', owner: 'postgres', anon_select: false, authenticated_select: true },
      ],
      anonDefinerFunctions: { callableCount: 1, triggerOnlyCount: 95, callable: [{ name: 'current_org_id', args: '', returns: 'uuid' }] },
    },
    exemptions: {
      maxCaptureAgeDays: 10,
      views: [],
      edge: { gatewayPublic: [], deployedNotInRepo: [], cliProvenance: [], undeployedChange: [] },
      anonCallableDefinerFunctions: [{ name: 'current_org_id', status: 'reviewed', reason: 'no argument, NULL for anon' }],
      $ratchet: { maxNonReviewedViewExemptions: 0, maxNonReviewedEdgeEntries: 0, maxNonReviewedAnonCallableFunctions: 0, maxUndeployedChangeEntries: 0 },
    },
    registry: { 'gated-fn': { serviceRole: false, reviewed: true, authClass: 'user-jwt', test: 'x.test.ts' } },
    deployAllowlist: new Set(['gated-fn']),
    sourceCommitMs: { 'gated-fn': NOW - 2 * DAY },
    testEvidence: () => ({ exists: true, executable: true }),
    nowMs: NOW,
  }
}

const run = (input) => evaluatePosture(input)
const text = (r) => r.findings.join('\n')

describe('the clean baseline', () => {
  it('reports no findings and is not stale, so every injection below starts from green', () => {
    const r = run(clean())
    expect(r.findings).toEqual([])
    expect(r.stale).toBeNull()
  })
})

describe('check A — Edge Function deployment drift', () => {
  it('A1 fails on a function deployed with no source and no registry entry', () => {
    const input = clean()
    input.capture.edgeFunctions.push({ slug: 'org-deletion-runner', version: 12, verify_jwt: true, updated_at: NOW - 200 * DAY, provenance: 'ci' })
    const r = run(input)
    expect(text(r)).toMatch(/\[A1\] org-deletion-runner v12 is DEPLOYED with no source/)
  })

  it('A1 accepts it only when the acknowledgement pins the SAME version, so a redeploy re-opens it', () => {
    const input = clean()
    input.capture.edgeFunctions.push({ slug: 'org-deletion-runner', version: 12, verify_jwt: true, updated_at: NOW - 200 * DAY, provenance: 'ci' })
    input.exemptions.edge.deployedNotInRepo = [{ slug: 'org-deletion-runner', version: 12, status: 'needs-review', reason: 'tracked' }]
    input.exemptions.$ratchet.maxNonReviewedEdgeEntries = 1
    expect(run(input).findings).toEqual([])

    // Same acknowledgement, a NEW build. The acknowledgement must expire.
    input.capture.edgeFunctions[1].version = 13
    expect(text(run(input))).toMatch(/\[A1\] org-deletion-runner v13/)
  })

  it('A2 fails when verify_jwt is off and the declared class needs a verified caller — the fetch-url-metadata shape', () => {
    const input = clean()
    input.capture.edgeFunctions[0].verify_jwt = false
    const r = run(input)
    expect(text(r)).toMatch(/\[A2\] gated-fn is deployed with verify_jwt=FALSE but its declared authClass is 'user-jwt'/)
  })

  it('A2 does not fire for a class that legitimately has no verified caller', () => {
    const input = clean()
    input.capture.edgeFunctions[0].verify_jwt = false
    input.registry['gated-fn'].authClass = 'webhook'
    expect(run(input).findings).toEqual([])
  })

  it('A2 accepts verify_jwt=false only on a REVIEWED exemption, never on a needs-review one', () => {
    const input = clean()
    input.capture.edgeFunctions[0].verify_jwt = false

    input.exemptions.edge.gatewayPublic = [{ slug: 'gated-fn', status: 'needs-review', reason: 'probably fine' }]
    input.exemptions.$ratchet.maxNonReviewedEdgeEntries = 1
    expect(text(run(input))).toMatch(/\[A2\] gated-fn is deployed with verify_jwt=FALSE/)

    input.exemptions.edge.gatewayPublic = [{ slug: 'gated-fn', status: 'reviewed', reason: 'a provider redirect cannot carry a JWT' }]
    input.exemptions.$ratchet.maxNonReviewedEdgeEntries = 0
    expect(run(input).findings).toEqual([])
  })

  it('A3 fails when an allowlisted function was deployed outside the gated workflow', () => {
    const input = clean()
    input.capture.edgeFunctions[0].provenance = 'cli'
    expect(text(run(input))).toMatch(/\[A3\] gated-fn v7 was deployed OUTSIDE .*deploy-edge-function\.yml/)
  })

  it('A3 fails differently when there is no gated route at all, so the message names the real fix', () => {
    const input = clean()
    input.capture.edgeFunctions[0].provenance = 'cli'
    input.deployAllowlist = new Set()
    expect(text(run(input))).toMatch(/not on its allowlist, so there is no reviewed route to ship it/)
  })

  it('A3 treats an unreadable entrypoint as unproven rather than as ci', () => {
    const input = clean()
    input.capture.edgeFunctions[0].provenance = 'unknown'
    expect(text(run(input))).toMatch(/\[A3\] gated-fn/)
  })

  it('A4 fails when the committed source leads the deployed build — the 311-day fetch-url-metadata gap', () => {
    const input = clean()
    input.capture.edgeFunctions[0].updated_at = Date.parse('2026-01-01T00:00:00Z')
    input.sourceCommitMs['gated-fn'] = Date.parse('2026-11-09T00:00:00Z')
    const r = run(input)
    expect(text(r)).toMatch(/\[A4\] gated-fn: committed source is NEWER than the deployed build by ~31[0-9] day\(s\)/)
  })

  it('A4 does not fire inside the deploy window, and does fire just outside it', () => {
    const input = clean()
    const deployed = NOW - 30 * DAY
    input.capture.edgeFunctions[0].updated_at = deployed

    // Commit and deploy in the same session, either order: not a finding.
    input.sourceCommitMs['gated-fn'] = deployed + UNDEPLOYED_GRACE_MS - 1000
    expect(run(input).findings).toEqual([])

    // One second past the window: a finding. This is the boundary, so the
    // threshold is tested against the subject and not merely asserted.
    input.sourceCommitMs['gated-fn'] = deployed + UNDEPLOYED_GRACE_MS + 1000
    expect(text(run(input))).toMatch(/\[A4\] gated-fn/)
  })

  it('an acknowledgement pinned to the BUNDLE HASH survives a version bump', () => {
    // MEASURED 2026-12-10: refreshing the capture moved every function's
    // `version` (14 of 16 by exactly 5) while 14 of 16 kept an IDENTICAL
    // ezbr_sha256 and an identical updated_at to the millisecond. The code had
    // not changed. Every version-pinned acknowledgement went stale at once and
    // the guard reported 11 A3 ERRORs about functions never deployed at all.
    const input = clean()
    const fn = input.capture.edgeFunctions[0]
    fn.provenance = 'cli'
    fn.version = 17
    fn.ezbr_sha256 = 'abc123'
    input.exemptions.edge = {
      cliProvenance: [
        { slug: fn.slug, version: 12, bundle_sha256: 'abc123', status: 'needs-review', reason: 'r' },
      ],
    }
    expect(run(input).findings.filter((f) => /\[A3\]/.test(f))).toEqual([])
  })

  it('the same acknowledgement EXPIRES when the bundle hash changes', () => {
    // A real redeploy -- the condition the pin exists for.
    const input = clean()
    const fn = input.capture.edgeFunctions[0]
    fn.provenance = 'cli'
    fn.version = 17
    fn.ezbr_sha256 = 'NEW-hash'
    input.exemptions.edge = {
      cliProvenance: [
        { slug: fn.slug, version: 17, bundle_sha256: 'abc123', status: 'needs-review', reason: 'r' },
      ],
    }
    expect(text(run(input))).toMatch(/\[A3\]/)
  })

  it('a version-only pin still works, but is reported for migration', () => {
    // Not broken outright: an existing entry must not silently stop being
    // honoured. But it must not sit unnoticed either, since this is the pin
    // that produced the eleven false errors.
    const input = clean()
    const fn = input.capture.edgeFunctions[0]
    fn.provenance = 'cli'
    fn.version = 17
    input.exemptions.edge = {
      cliProvenance: [{ slug: fn.slug, version: 17, status: 'needs-review', reason: 'r' }],
    }
    const r = run(input)
    expect(r.findings.filter((f) => /\[A3\]/.test(f))).toEqual([])
    expect(r.warnings.join('\n')).toMatch(/\[A7\][\s\S]*pinned to `version`/)
  })

  it('ackCovers prefers the hash over the version when both are present', () => {
    const fn = { slug: 'x', version: 17, ezbr_sha256: 'aaa' }
    // Version agrees, hash does not. The hash must decide.
    expect(ackCovers({ bundle_sha256: 'bbb', version: 17 }, fn)).toEqual({
      covers: false,
      pin: 'bundle_sha256',
    })
  })

  it('ackCovers treats an unpinned entry as a STANDING decision', () => {
    // e.g. "verify_jwt must be false for an OAuth redirect target" -- true of
    // the function's nature, not of one build.
    const fn = { slug: 'x', version: 17, ezbr_sha256: 'aaa' }
    expect(ackCovers({}, fn)).toEqual({ covers: true, pin: 'standing' })
  })

  it('ackCovers covers nothing when the function is not deployed', () => {
    expect(ackCovers({ bundle_sha256: 'aaa' }, null)).toEqual({
      covers: false,
      pin: 'not-deployed',
    })
  })

  it('A4 does NOT fire on source recovered from the deployed bundle', () => {
    // The 2026-12-09 case: six functions were live with no repository source
    // and were recovered FROM the deployed bundle. The commit date is the day
    // of recovery and the deployed build is months old, so A4 reported ~289
    // days of drift against source that IS what production runs. False, and a
    // permanently-wrong red check stops being read.
    const input = clean()
    input.capture.edgeFunctions[0].updated_at = Date.parse('2026-02-24T00:00:00Z')
    input.sourceCommitMs['gated-fn'] = Date.parse('2026-12-09T00:00:00Z')
    input.recoveryCommit = { 'gated-fn': 'abc123def456' }
    input.sourceCommitSha = { 'gated-fn': 'abc123def456' }
    const r = run(input)
    expect(r.findings.filter((f) => /\[A4\]/.test(f))).toEqual([])
    // Not silent: it still says why it declined, on the acknowledged channel.
    // A skipped check that prints nothing is indistinguishable from a check
    // that looked and found nothing.
    expect(r.acknowledged.join('\n')).toMatch(/\[A4\] gated-fn: source is EXACTLY as recovered/)
  })

  it('the recovery exemption EXPIRES the moment the source commit differs', () => {
    // This is the part that makes the exemption safe. An edit to a recovered
    // function that has not been redeployed is exactly an undeployed change,
    // so the exemption must not become a permanent hole.
    const input = clean()
    input.capture.edgeFunctions[0].updated_at = Date.parse('2026-02-24T00:00:00Z')
    input.sourceCommitMs['gated-fn'] = Date.parse('2026-12-09T00:00:00Z')
    input.recoveryCommit = { 'gated-fn': 'abc123def456' }

    // Still the recovery commit: exempt.
    input.sourceCommitSha = { 'gated-fn': 'abc123def456' }
    expect(run(input).findings.filter((f) => /\[A4\]/.test(f))).toEqual([])

    // Any other commit: exemption gone, whatever the dates say.
    input.sourceCommitSha = { 'gated-fn': 'f00dfeed0000' }
    expect(text(run(input))).toMatch(/\[A4\] gated-fn: committed source is NEWER/)
  })

  it('the exemption does NOT depend on a date window, which was the bug', () => {
    // The first version compared `recovered_at` with the ~2-day deploy-window
    // grace, so an edit committed within two days of the recovery was
    // exempted AS IF it were the recovery. The very next edit to a recovered
    // function -- the sso-token-exchange updateUserById fix -- landed inside
    // that window and was wrongly reported as "not an undeployed change".
    //
    // Here the edit is SAME-DAY as the recovery, which the old rule would
    // have excused. The commit differs, so it is caught.
    const input = clean()
    input.capture.edgeFunctions[0].updated_at = Date.parse('2026-02-24T00:00:00Z')
    input.recoveredAtMs = { 'gated-fn': Date.parse('2026-12-09T00:00:00Z') }
    input.sourceCommitMs['gated-fn'] = Date.parse('2026-12-09T06:00:00Z')
    input.recoveryCommit = { 'gated-fn': 'recovery-sha' }
    input.sourceCommitSha = { 'gated-fn': 'the-edit-sha' }
    expect(text(run(input))).toMatch(/\[A4\] gated-fn: committed source is NEWER/)
  })

  it('the exemption is per function, not global', () => {
    const input = clean()
    input.capture.edgeFunctions[0].updated_at = Date.parse('2026-02-24T00:00:00Z')
    input.sourceCommitMs['gated-fn'] = Date.parse('2026-12-09T00:00:00Z')
    // A DIFFERENT slug is recovered; this one is not exempt.
    input.recoveryCommit = { 'some-other-fn': 'abc123def456' }
    input.sourceCommitSha = { 'some-other-fn': 'abc123def456' }
    expect(text(run(input))).toMatch(/\[A4\] gated-fn: committed source is NEWER/)
  })

  it('an absent recovery map leaves A4 behaving exactly as before', () => {
    // The stricter default: no inventory, or a malformed one, must not switch
    // the check off for everything.
    const input = clean()
    input.capture.edgeFunctions[0].updated_at = Date.parse('2026-01-01T00:00:00Z')
    input.sourceCommitMs['gated-fn'] = Date.parse('2026-11-09T00:00:00Z')
    delete input.recoveryCommit
    delete input.sourceCommitSha
    expect(text(run(input))).toMatch(/\[A4\] gated-fn: committed source is NEWER/)
  })

  it('a recorded recovery commit with no resolvable source SHA does NOT exempt', () => {
    // A shallow clone, or a git failure, leaves sourceCommitSha empty. That
    // must fall through to the normal judgement rather than silently excusing
    // every recovered function.
    const input = clean()
    input.capture.edgeFunctions[0].updated_at = Date.parse('2026-02-24T00:00:00Z')
    input.sourceCommitMs['gated-fn'] = Date.parse('2026-12-09T00:00:00Z')
    input.recoveryCommit = { 'gated-fn': 'abc123def456' }
    input.sourceCommitSha = {}
    expect(text(run(input))).toMatch(/\[A4\] gated-fn: committed source is NEWER/)
  })

  it('A4 counts a change to an imported _shared module as an undeployed change', () => {
    // The guard resolves this in main(); here the contract is that a caller
    // passing the shared module's newer commit time gets the finding, which is
    // what main() does with sharedImportsOf().
    const input = clean()
    input.capture.edgeFunctions[0].updated_at = NOW - 60 * DAY
    input.sourceCommitMs['gated-fn'] = NOW - 1 * DAY // e.g. verified-user.ts moved
    expect(text(run(input))).toMatch(/\[A4\] gated-fn/)
  })

  it('A4 stays silent when the deployed build is newer than the source, which is the normal state', () => {
    const input = clean()
    input.capture.edgeFunctions[0].updated_at = NOW
    input.sourceCommitMs['gated-fn'] = NOW - 10 * DAY
    expect(run(input).findings).toEqual([])
  })

  it('A5 warns, and does not fail, for a registered function that is not deployed', () => {
    const input = clean()
    input.registry['holdings-api'] = { serviceRole: true, reviewed: true, authClass: 'service-role', test: 'y.test.ts' }
    const r = run(input)
    expect(r.findings).toEqual([])
    expect(r.warnings.join('\n')).toMatch(/\[A5\] holdings-api is in authz-registry\.json but is not deployed/)
  })
})

/**
 * A6 exists because of a gap found on 2026-11-29. After fetch-url-metadata was
 * fixed, deciding which of the 19 acknowledged edge entries could be retired
 * had to be computed by hand against the capture, outside the guard. Views
 * (B2) and functions (C2) already had this; the edge sections did not, so the
 * edge ratchet could only ever go up.
 */
describe('A6 — an edge acknowledgement that has outlived its subject', () => {
  const ackCli = (input, over = {}) => {
    input.exemptions.edge.cliProvenance = [
      { slug: 'gated-fn', version: 7, status: 'needs-review', reason: 'laptop-deployed', ...over },
    ]
    input.exemptions.$ratchet.maxNonReviewedEdgeEntries = 1
    return input
  }

  it('warns when a cli acknowledgement now has ci provenance', () => {
    const input = ackCli(clean())
    // clean() already has provenance 'ci', so the acknowledgement is stale.
    const r = run(input)
    expect(r.findings).toEqual([])
    expect(r.warnings.join('\n')).toMatch(/\[A6\] edge\.cliProvenance still acknowledges gated-fn, but it now has ci provenance.*lower/s)
  })

  it('does NOT warn while the acknowledgement still applies', () => {
    const input = ackCli(clean())
    input.capture.edgeFunctions[0].provenance = 'cli'
    const r = run(input)
    expect(r.warnings.filter((w) => w.includes('[A6]'))).toEqual([])
  })

  it('warns when the deployed version moved past a version-only pin, WITHOUT calling it an expiry', () => {
    // This assertion used to require the words "so the acknowledgement has
    // expired". That claim was wrong, and this test was holding it in place:
    // measurement on 2026-12-10 showed `version` advances with no redeploy at
    // all (14 of 16 functions kept an identical bundle hash while every
    // version rose). A moved version number is now reported as something to
    // repin and re-check, not as proof the code changed.
    //
    // Changed because the belief was false, not to get a green run -- the
    // guard still warns on exactly the same input, and says something true.
    const input = ackCli(clean(), { version: 6 })
    input.capture.edgeFunctions[0].provenance = 'cli'
    const w = run(input).warnings.join('\n')
    expect(w).toMatch(/\[A6\][\s\S]*pinned to version 6 and the deployed version now reads 7/)
    expect(w).toMatch(/repin on bundle_sha256/)
    expect(w).not.toMatch(/version moved 6 -> 7, so the acknowledgement has expired/)
  })

  it('A6 DOES call it an expiry when the bundle hash moved, because then it is one', () => {
    const input = ackCli(clean(), { version: 7, bundle_sha256: 'reviewed-hash' })
    input.capture.edgeFunctions[0].provenance = 'cli'
    input.capture.edgeFunctions[0].ezbr_sha256 = 'different-hash'
    expect(run(input).warnings.join('\n')).toMatch(
      /\[A6\][\s\S]*deployed BUNDLE changed[\s\S]*so the acknowledgement has expired/,
    )
  })

  it('warns when an acknowledged function is no longer deployed at all', () => {
    const input = ackCli(clean(), { slug: 'deleted-fn' })
    expect(run(input).warnings.join('\n')).toMatch(/\[A6\].*deleted-fn, but it is no longer deployed/)
  })

  it('warns when a gatewayPublic acknowledgement now has verify_jwt true', () => {
    const input = clean()
    input.exemptions.edge.gatewayPublic = [{ slug: 'gated-fn', status: 'needs-review', reason: 'probably fine' }]
    input.exemptions.$ratchet.maxNonReviewedEdgeEntries = 1
    expect(run(input).warnings.join('\n')).toMatch(/\[A6\] edge\.gatewayPublic still acknowledges gated-fn, but verify_jwt is now true/)
  })

  it('warns when a deployedNotInRepo acknowledgement is now in the registry', () => {
    const input = clean()
    input.exemptions.edge.deployedNotInRepo = [{ slug: 'gated-fn', version: 7, status: 'needs-review', reason: 'no source' }]
    input.exemptions.$ratchet.maxNonReviewedEdgeEntries = 1
    expect(run(input).warnings.join('\n')).toMatch(/\[A6\] edge\.deployedNotInRepo still acknowledges gated-fn, but it is now in the registry/)
  })

  it('never warns about a REVIEWED entry, which is a standing decision and not slack', () => {
    const input = clean()
    input.exemptions.edge.gatewayPublic = [
      { slug: 'gated-fn', status: 'reviewed', reason: 'a provider redirect cannot carry a JWT' },
    ]
    expect(run(input).warnings.filter((w) => w.includes('[A6]'))).toEqual([])
  })
})

describe('check B — view security posture', () => {
  const definerView = (over = {}) => ({
    name: 'organization_members_v',
    security_invoker: 'unset',
    owner: 'postgres',
    anon_select: false,
    authenticated_select: true,
    ...over,
  })

  it('B1 fails on a privileged, browser-reachable view with no security_invoker and no exemption', () => {
    const input = clean()
    input.capture.views.push(definerView())
    const r = run(input)
    expect(text(r)).toMatch(/\[B1\] view public\.organization_members_v is owned by postgres, has no security_invoker, and is REACHABLE/)
  })

  it('B1 passes once a REVIEWED exemption names a test that exists and asserts', () => {
    const input = clean()
    input.capture.views.push(definerView())
    input.exemptions.views = [{ name: 'organization_members_v', status: 'reviewed', test: 'supabase/tests/x.sql', reason: 'server-derived predicate' }]
    expect(run(input).findings).toEqual([])
  })

  it('B1 REFUSES an exemption whose test does not exist — the trap that let public-proxy/test:null stand', () => {
    const input = clean()
    input.capture.views.push(definerView())
    input.exemptions.views = [{ name: 'organization_members_v', status: 'reviewed', test: 'supabase/tests/gone.sql', reason: 'trust me' }]
    input.testEvidence = () => ({ exists: false, executable: false })
    expect(text(run(input))).toMatch(/exemption names 'supabase\/tests\/gone\.sql', which does not exist/)
  })

  it('B1 REFUSES an exemption whose test exists but asserts nothing', () => {
    const input = clean()
    input.capture.views.push(definerView())
    input.exemptions.views = [{ name: 'organization_members_v', status: 'reviewed', test: 'supabase/tests/prose.sql', reason: 'documented' }]
    input.testEvidence = () => ({ exists: true, executable: false })
    expect(text(run(input))).toMatch(/contains no executable assertions/)
  })

  it('B1 REFUSES a reachable exemption that names no test at all', () => {
    const input = clean()
    input.capture.views.push(definerView())
    input.exemptions.views = [{ name: 'organization_members_v', status: 'reviewed', test: null, reason: 'the predicate is right there' }]
    expect(text(run(input))).toMatch(/but names no test\. Its predicate is then the only control and nothing observes it/)
  })

  it('B1 REFUSES a non-reviewed status, so the file cannot become a suppression list', () => {
    const input = clean()
    input.capture.views.push(definerView())
    input.exemptions.views = [{ name: 'organization_members_v', status: 'needs-review', test: 'supabase/tests/x.sql', reason: 'later' }]
    input.exemptions.$ratchet.maxNonReviewedViewExemptions = 1
    expect(text(run(input))).toMatch(/has an exemption with status 'needs-review', which is not a review/)
  })

  it('B1 allows a test-free exemption ONLY when no browser role can reach the view', () => {
    const input = clean()
    input.capture.views.push(definerView({ name: 'expired_targets_needing_update', anon_select: false, authenticated_select: false }))
    input.exemptions.views = [{ name: 'expired_targets_needing_update', status: 'reviewed', test: null, reason: 'no grant to either browser role' }]
    expect(run(input).findings).toEqual([])

    // Add the grant the exemption's reasoning depends on, and the exemption
    // must stop applying. Reachability is recomputed, never read from the text.
    input.capture.views[1].authenticated_select = true
    expect(text(run(input))).toMatch(/\[B1\] view public\.expired_targets_needing_update/)
  })

  it('B1 ignores a definer view owned by an unprivileged role', () => {
    const input = clean()
    input.capture.views.push(definerView({ owner: 'app_reader' }))
    expect(run(input).findings).toEqual([])
  })

  it('B2 warns when a view gains security_invoker, so a closed item stops being carried', () => {
    const input = clean()
    input.capture.views.push(definerView({ security_invoker: 'true' }))
    input.exemptions.views = [{ name: 'organization_members_v', status: 'reviewed', test: 'supabase/tests/x.sql', reason: 'was definer' }]
    const r = run(input)
    expect(r.findings).toEqual([])
    expect(r.warnings.join('\n')).toMatch(/now has security_invoker=true; its exemption is obsolete/)
  })
})

describe('check C — anon-executable callable SECURITY DEFINER functions', () => {
  it('C1 fails on a new anon-callable definer function', () => {
    const input = clean()
    input.capture.anonDefinerFunctions.callable.push({ name: 'get_all_org_secrets', args: 'p_org uuid', returns: 'jsonb' })
    const r = run(input)
    expect(text(r)).toMatch(/\[C1\] public\.get_all_org_secrets\(p_org uuid\) is a NEW anon-executable SECURITY DEFINER function/)
  })

  it('C1 tells the reader to revoke from anon AND public, because neither implies the other here', () => {
    const input = clean()
    input.capture.anonDefinerFunctions.callable.push({ name: 'get_all_org_secrets', args: '', returns: 'jsonb' })
    expect(text(run(input))).toMatch(/revoke EXECUTE from anon AND from public/)
  })

  it('C1 does NOT report trigger-returning functions, which is what makes the check readable', () => {
    // The capture carries 95 of them and the advisor lint reports all 118.
    // PostgreSQL refuses to execute a trigger function outside a trigger, so
    // PostgREST cannot call them; reporting them buries the 23 that matter.
    const input = clean()
    input.capture.anonDefinerFunctions.triggerOnlyCount = 95
    const r = run(input)
    expect(r.findings).toEqual([])
    expect(r.counts.triggerOnly).toBe(95)
    expect(r.counts.callable).toBe(1)
  })

  it('C1 keeps an acknowledged open item visible on every run instead of hiding it', () => {
    const input = clean()
    input.capture.anonDefinerFunctions.callable.push({ name: 'user_has_workflow_access', args: 'p_w uuid, p_u uuid', returns: 'boolean' })
    input.exemptions.anonCallableDefinerFunctions.push({ name: 'user_has_workflow_access', status: 'needs-narrowing', reason: 'existence oracle' })
    input.exemptions.$ratchet.maxNonReviewedAnonCallableFunctions = 1
    const r = run(input)
    expect(r.findings).toEqual([])
    expect(r.acknowledged.join('\n')).toMatch(/public\.user_has_workflow_access: needs-narrowing — OPEN ITEM/)
  })

  it('C2 warns when a listed function is no longer anon-callable, so closing one is visible', () => {
    const input = clean()
    input.exemptions.anonCallableDefinerFunctions.push({ name: 'is_portfolio_pm', status: 'needs-narrowing', reason: 'oracle' })
    input.exemptions.$ratchet.maxNonReviewedAnonCallableFunctions = 1
    const r = run(input)
    expect(r.warnings.join('\n')).toMatch(/is_portfolio_pm is listed as anon-callable but the capture says it no longer is/)
  })
})

describe('the ratchets', () => {
  it('fail on a RISE in acknowledged-unreviewed items, not on the current value', () => {
    const input = clean()
    input.exemptions.anonCallableDefinerFunctions.push({ name: 'a', status: 'needs-narrowing', reason: '' })
    input.exemptions.$ratchet.maxNonReviewedAnonCallableFunctions = 1
    expect(run(input).findings).toEqual([]) // at the limit: allowed

    input.exemptions.anonCallableDefinerFunctions.push({ name: 'b', status: 'needs-narrowing', reason: '' })
    expect(text(run(input))).toMatch(/rose to 2, above the declared limit of 1\. The backlog may only shrink/)
  })

  it('fail when a limit is not declared at all, so an absent ratchet is not a free pass', () => {
    const input = clean()
    delete input.exemptions.$ratchet.maxNonReviewedEdgeEntries
    expect(text(run(input))).toMatch(/no limit declared in \$ratchet\. An undeclared limit is not a ratchet/)
  })

  it('count every edge section, so moving an item between sections cannot launder it', () => {
    const input = clean()
    input.exemptions.edge.gatewayPublic = [{ slug: 'x', status: 'needs-review', reason: '' }]
    input.exemptions.edge.cliProvenance = [{ slug: 'y', version: 1, status: 'needs-review', reason: '' }]
    input.exemptions.edge.deployedNotInRepo = [{ slug: 'z', version: 1, status: 'needs-review', reason: '' }]
    input.exemptions.$ratchet.maxNonReviewedEdgeEntries = 3
    expect(run(input).counts.nonReviewedEdge).toBe(3)
  })
})

/**
 * A4 compares a source commit date with a deploy date, so it is only as good
 * as the git history it can see. The first CI run of this guard reported ten
 * A4 findings, every one of them dated that day, because actions/checkout
 * defaults to a ONE-COMMIT clone and `git log -1 -- <path>` then returns the
 * checkout commit for every path. A gate that fires on everything is muted as
 * fast as one that fires on nothing.
 */
describe('a check whose input is unusable reports UNVERIFIED, not PASS', () => {
  it('says so, and does not pass, when a check could not run', () => {
    const input = clean()
    input.unavailable = ['check A4 did not run: shallow clone']
    const r = run(input)
    expect(r.findings).toEqual([])
    expect(r.stale).toMatch(/check A4 did not run: shallow clone/)
  })

  it('reports BOTH an unavailable check and a real finding, so neither hides the other', () => {
    const input = clean()
    input.unavailable = ['check A4 did not run: shallow clone']
    input.capture.edgeFunctions[0].verify_jwt = false
    const r = run(input)
    expect(text(r)).toMatch(/\[A2\] gated-fn/)
    expect(r.stale).toMatch(/shallow clone/)
  })

  it('combines an unavailable check with a stale capture rather than dropping one', () => {
    const input = clean()
    input.unavailable = ['check A4 did not run: shallow clone']
    input.capture.captured_at = new Date(NOW - 40 * DAY).toISOString()
    const r = run(input)
    expect(r.stale).toMatch(/shallow clone/)
    expect(r.stale).toMatch(/40\.0 days old/)
  })

  it('with empty sourceCommitMs, A4 produces nothing — the shape a shallow clone yields', () => {
    const input = clean()
    input.sourceCommitMs = {}
    // The deployed build is a year behind the (unavailable) source.
    input.capture.edgeFunctions[0].updated_at = Date.parse('2026-01-01T00:00:00Z')
    const r = run(input)
    expect(r.findings.filter((f) => f.includes('[A4]'))).toEqual([])
  })
})

describe('freshness', () => {
  it('reports a stale capture, because a snapshot past its window does not speak for production', () => {
    const input = clean()
    input.capture.captured_at = new Date(NOW - 40 * DAY).toISOString()
    const r = run(input)
    expect(r.findings).toEqual([])
    expect(r.stale).toMatch(/the capture is 40\.0 days old \(limit 10\)/)
  })

  it('reports a capture with no usable timestamp as stale rather than fresh', () => {
    const input = clean()
    delete input.capture.captured_at
    expect(run(input).stale).toMatch(/no usable captured_at/)
  })

  it('does not call a capture inside the window stale', () => {
    const input = clean()
    input.capture.captured_at = new Date(NOW - 9 * DAY).toISOString()
    expect(run(input).stale).toBeNull()
  })
})

describe('the inputs the guard parses out of the repository', () => {
  it('reads the gated workflow allowlist', () => {
    const yaml = 'env:\n  ALLOWLIST: "ai-chat yahoo-chart-proxy fetch-url-metadata"\n'
    expect([...parseDeployAllowlist(yaml)]).toEqual(['ai-chat', 'yahoo-chart-proxy', 'fetch-url-metadata'])
  })

  it('treats a missing allowlist as empty rather than as everything', () => {
    expect(parseDeployAllowlist('env: {}').size).toBe(0)
  })

  it('finds the _shared modules a function imports, which is how a shared change counts as undeployed', () => {
    const src = [
      "import { corsHeaders } from '../_shared/cors.ts'",
      "import { authorizeVerifiedUser } from '../_shared/verified-user.ts'",
      "import { x } from './local.ts'",
      "import { y } from 'https://esm.sh/thing'",
    ].join('\n')
    expect(sharedImportsOf(src).sort()).toEqual(['cors.ts', 'verified-user.ts'])
  })
})

/**
 * The refresh that never ran.
 *
 * Measured 2026-12-08: ci.yml's `Refresh security posture capture` step is
 * gated on `if: env.SUPABASE_ACCESS_TOKEN != ''`, and that secret belongs to
 * the `production` environment while the job declares none. The secret
 * resolved to an empty string, so the step was skipped on every run, and a
 * skipped step is GREEN. The guard then reported the stale capture's contents
 * as though they described production: three functions flagged as carrying
 * undeployed security fixes when all three had since been deployed.
 *
 * "Nothing was found" and "nothing could look" must not print the same way.
 */
describe('captureRefreshUnavailability', () => {
  it('reports nothing when the refresh actually ran', () => {
    expect(captureRefreshUnavailability({ POSTURE_CAPTURE_REFRESHED: '1' })).toEqual([])
  })

  it('reports unavailability when the variable is absent', () => {
    const reasons = captureRefreshUnavailability({})
    expect(reasons).toHaveLength(1)
    expect(reasons[0]).toMatch(/NOT refreshed/)
  })

  it('names the actual cause, so the next reader does not re-derive it', () => {
    const [reason] = captureRefreshUnavailability({})
    expect(reason).toContain('SUPABASE_ACCESS_TOKEN')
    expect(reason).toContain('production')
    expect(reason).toContain('empty string')
  })

  // A skipped step and a failed step both leave the flag unset. Neither may
  // read as a refreshed capture.
  it.each([
    ['empty', ''],
    ['skipped-looking', 'skipped'],
    ['truthy but wrong', 'true'],
    ['numeric zero', '0'],
    ['undefined', undefined],
  ])('treats %s as not refreshed', (_label, value) => {
    expect(captureRefreshUnavailability({ POSTURE_CAPTURE_REFRESHED: value })).toHaveLength(1)
  })

  it('defaults to not refreshed when given no environment at all', () => {
    expect(captureRefreshUnavailability()).toHaveLength(1)
  })

  // The payoff: an unavailability reason must force UNVERIFIED even when the
  // capture is fresh enough and every ratchet is satisfied.
  it('makes an otherwise-clean evaluation UNVERIFIED', () => {
    const base = {
      capture: {
        captured_at: new Date().toISOString(),
        project_ref: 'test',
        edgeFunctions: [],
        views: [],
        anonDefinerFunctions: [],
      },
      exemptions: {},
      registry: { functions: [] },
      deployAllowlist: {},
      sourceCommitMs: () => null,
      testEvidence: () => ({ exists: true, executable: true }),
      nowMs: Date.now(),
    }

    const clean = evaluatePosture({ ...base, unavailable: [] })
    expect(clean.stale).toBeNull()

    const blind = evaluatePosture({
      ...base,
      unavailable: captureRefreshUnavailability({}),
    })
    expect(blind.stale).toBeTruthy()
    expect(blind.stale).toMatch(/NOT refreshed/)
  })
})

/**
 * A4 acknowledgements — the release-deferral mechanism.
 *
 * Added 2026-12-13. A4 reports committed source that production is not
 * running, and NOTHING a staging branch contains can make it go away: the
 * only remedy is a deployment. Left unacknowledged it sits permanently red,
 * and a permanently red check hides the next thing that turns it red — which
 * in this repository is not hypothetical, it is how an unauthenticated fetch
 * proxy survived ten months behind an accepted baseline.
 *
 * So A4 drift is acknowledged like every other open item here. The whole
 * safety of that rests on ONE property, and these tests exist to hold it:
 *
 *   an A4 acknowledgement must expire by itself when EITHER artifact moves.
 *
 * Deploy the function and the bundle pin breaks. Commit to the function —
 * or to any _shared module it imports — and the source pin breaks. Neither
 * requires anybody to remember to re-arm the check. If any test below can be
 * made to pass with only one pin, or with none, the mechanism has become a
 * suppression list and the header of
 * docs/security/security-posture-exemptions.json is no longer true.
 */
describe('check A4 — acknowledging a release-deferred undeployed change', () => {
  /** gated-fn, committed 40 days after its deployed build: a real A4 drift. */
  function drifted() {
    const input = clean()
    input.sourceCommitMs['gated-fn'] = NOW
    input.capture.edgeFunctions[0].updated_at = NOW - 40 * DAY
    input.capture.edgeFunctions[0].ezbr_sha256 = 'bundle-aaa'
    input.driftCommitSha = { 'gated-fn': 'source-aaa' }
    return input
  }

  const ack = (over = {}) => ({
    slug: 'gated-fn',
    bundle_sha256: 'bundle-aaa',
    source_sha: 'source-aaa',
    status: 'needs-deployment',
    reason: 'deferred to the coordinated release',
    remediation: 'docs/production-release-sequence.md Phase 1',
    ...over,
  })

  it('fires without an acknowledgement, so the baseline for every test below is RED', () => {
    expect(text(run(drifted()))).toMatch(/\[A4\] gated-fn: committed source is NEWER/)
  })

  it('is acknowledged when both pins match, and is reported rather than hidden', () => {
    const input = drifted()
    input.exemptions.edge.undeployedChange = [ack()]
    input.exemptions.$ratchet.maxUndeployedChangeEntries = 1
    const r = run(input)
    expect(r.findings).toEqual([])
    // Printed on every run, with the tracking document named. An item nobody
    // can see is a suppression whatever the file calls itself.
    expect(r.acknowledged.join('\n')).toMatch(
      /\[A4\] gated-fn: ~40 day\(s\) undeployed — needs-deployment.*production-release-sequence/s,
    )
  })

  it('EXPIRES when the function is redeployed, which is how the backlog shrinks on its own', () => {
    const input = drifted()
    input.exemptions.edge.undeployedChange = [ack()]
    input.exemptions.$ratchet.maxUndeployedChangeEntries = 1
    expect(run(input).findings).toEqual([])

    // The deploy lands. New bundle hash, and the source is now older than the
    // build, so A4 stops firing at all — but the stale-acknowledgement sweep
    // must say the entry is now retirable, or the ratchet never comes down.
    input.capture.edgeFunctions[0].ezbr_sha256 = 'bundle-bbb'
    input.capture.edgeFunctions[0].updated_at = NOW + DAY
    const r = run(input)
    expect(r.warnings.join('\n')).toMatch(/gated-fn.*BUNDLE changed.*expired/s)
  })

  it('EXPIRES on a NEW commit to the function, because that is a change nobody reviewed', () => {
    const input = drifted()
    input.exemptions.edge.undeployedChange = [ack()]
    input.exemptions.$ratchet.maxUndeployedChangeEntries = 1
    expect(run(input).findings).toEqual([])

    // This is the attack the double pin exists to stop: acknowledge "51 days
    // behind" today, then land a security fix tomorrow and have it covered by
    // yesterday's review.
    input.driftCommitSha['gated-fn'] = 'source-bbb'
    const t = text(run(input))
    expect(t).toMatch(/\[A4\] gated-fn: its acknowledgement does not cover what is live/)
    expect(t).toMatch(/committed SOURCE changed \(source-aaa -> source-bbb\)/)
    expect(t).toMatch(/\[A4\] gated-fn: committed source is NEWER/)
  })

  it('REFUSES an entry pinned only to the bundle, which would survive any number of new commits', () => {
    const input = drifted()
    input.exemptions.edge.undeployedChange = [ack({ source_sha: undefined })]
    input.exemptions.$ratchet.maxUndeployedChangeEntries = 1
    const t = text(run(input))
    expect(t).toMatch(/must pin BOTH `bundle_sha256`.*and.*`source_sha`/s)
    expect(t).toMatch(/\[A4\] gated-fn: committed source is NEWER/)
  })

  it('REFUSES an entry pinned only to the source, which would outlive the drift it describes', () => {
    const input = drifted()
    input.exemptions.edge.undeployedChange = [ack({ bundle_sha256: undefined })]
    input.exemptions.$ratchet.maxUndeployedChangeEntries = 1
    expect(text(run(input))).toMatch(/must pin BOTH/)
  })

  it('REFUSES an unpinned entry, so there is no standing exemption from A4 at all', () => {
    const input = drifted()
    input.exemptions.edge.undeployedChange = [ack({ bundle_sha256: undefined, source_sha: undefined })]
    input.exemptions.$ratchet.maxUndeployedChangeEntries = 1
    const t = text(run(input))
    expect(t).toMatch(/must pin BOTH/)
    expect(t).toMatch(/\[A4\] gated-fn: committed source is NEWER/)
  })

  it('does not let a _shared change hide behind a pin taken from the function directory alone', () => {
    // The guard computes driftCommitSha over the function's own directory AND
    // every _shared module it imports, precisely so this case cannot arise:
    // a fix landing in _shared/auth.ts raises sourceCommitMs and fires A4
    // while the function's own directory has not moved. If the pin were
    // narrower, the old acknowledgement would still match.
    const input = drifted()
    input.exemptions.edge.undeployedChange = [ack()]
    input.exemptions.$ratchet.maxUndeployedChangeEntries = 1
    expect(run(input).findings).toEqual([])

    input.driftCommitSha['gated-fn'] = 'shared-module-fix-commit'
    expect(text(run(input))).toMatch(/committed SOURCE changed/)
  })

  it('counts on its OWN ratchet, so the count can only fall and no existing ceiling was raised', () => {
    const input = drifted()
    input.exemptions.edge.undeployedChange = [ack()]
    input.exemptions.$ratchet.maxUndeployedChangeEntries = 1
    expect(run(input).findings).toEqual([])

    // An eleventh entry against a limit of ten must fail, and must name THIS
    // counter — not maxNonReviewedEdgeEntries, which is left untouched at 0
    // throughout, proving the new class was not folded into the old budget.
    input.capture.edgeFunctions.push({
      slug: 'second-fn', version: 3, verify_jwt: true, updated_at: NOW - 40 * DAY,
      provenance: 'ci', ezbr_sha256: 'bundle-ccc',
    })
    input.registry['second-fn'] = { serviceRole: false, reviewed: true, authClass: 'user-jwt', test: 'y.test.ts' }
    input.deployAllowlist.add('second-fn')
    input.sourceCommitMs['second-fn'] = NOW
    input.driftCommitSha['second-fn'] = 'source-ccc'
    input.exemptions.edge.undeployedChange.push(ack({ slug: 'second-fn', bundle_sha256: 'bundle-ccc', source_sha: 'source-ccc' }))

    const t = text(run(input))
    expect(t).toMatch(/\[RATCHET\] undeployed-change acknowledgements rose to 2, above the declared limit of 1/)
    expect(t).not.toMatch(/non-reviewed edge entries/)
  })

  it('fails when no limit is declared, because an undeclared limit is not a ratchet', () => {
    const input = drifted()
    input.exemptions.edge.undeployedChange = [ack()]
    delete input.exemptions.$ratchet.maxUndeployedChangeEntries
    expect(text(run(input))).toMatch(
      /\[RATCHET\] undeployed-change acknowledgements: no limit declared/,
    )
  })
})
