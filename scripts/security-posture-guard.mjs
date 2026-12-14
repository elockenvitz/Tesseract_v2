#!/usr/bin/env node
/**
 * Security posture guard — three checks the Nov 2026 remediation needed and
 * nothing in this repository could previously perform.
 *
 *   A  EDGE DEPLOYMENT DRIFT   does the DEPLOYED configuration of each Edge
 *                              Function match its declared authorization
 *                              model, did the build come through the gated
 *                              workflow, and is there a committed security fix
 *                              that production is not running?
 *   B  VIEW POSTURE            is there a view in `public`, owned by a
 *                              privileged role, reachable by a browser role,
 *                              with no `security_invoker` and no REVIEWED
 *                              exemption that names a real test?
 *   C  CALLABLE ANON GRANTS    has a new `anon`-executable SECURITY DEFINER
 *                              function appeared that is actually callable?
 *
 * ── Why one script and not three ─────────────────────────────────────────
 *
 * All three read the same committed capture, and the repository's standing
 * instruction is to keep guards lightweight and avoid redundant release
 * checks. One process, one file read, one line in security-check.mjs tier 1.
 *
 * ── Why a committed capture ──────────────────────────────────────────────
 *
 * The three facts live in production, not in the repository: `verify_jwt` is
 * deployment configuration, `security_invoker` appears in zero of 371
 * migrations because the views were made directly in production, and a
 * function's ACL is not derivable from the migration that created it. So
 * `scripts/capture-security-posture.mjs` writes
 * docs/audit/baselines/security-posture-capture.json and this guard reads it,
 * exactly as the unconditional-policy guard reads ci-policy-inventory.json. A
 * capture past `maxCaptureAgeDays` makes the guard report UNVERIFIED rather
 * than PASS, because a stale capture does not speak for production.
 *
 * ── The one thing it deliberately does NOT claim ─────────────────────────
 *
 * `ezbr_sha256` is the hash of the BUILT BUNDLE that the platform produced. It
 * is not a hash of `index.ts`, it is not reproducible from the repository
 * (esm.sh resolves dependency RANGES at bundle time -- see the second outage
 * described in `_shared/verified-user.ts`), and comparing it with any digest
 * of the source would be a check that passes or fails for reasons unrelated to
 * the source. So provenance is established two other ways, both honest:
 *
 *   - `entrypoint_path`, which records WHERE the build was made from. A deploy
 *     through .github/workflows/deploy-edge-function.yml leaves
 *     /home/runner/work/...; `supabase functions deploy` from a laptop leaves
 *     /tmp/user_fn_<ref>_.... That is a real signal and not an attestation: a
 *     laptop whose working directory were /home/runner/work would read as ci.
 *   - TIME. If the last commit touching a function's source (or a `_shared`
 *     module it imports) is NEWER than the deployed build's `updated_at`, then
 *     a committed change is not running in production. That is what went wrong
 *     with fetch-url-metadata: the SSRF fix was committed and production ran a
 *     build from 2026-01-01 for ten months.
 *
 * EXIT CODES, matching scripts/security-check.mjs:
 *   0  PASS        every check ran and found nothing new
 *   1  FAILED      a check found a problem
 *   2  BROKEN      an input could not be read or parsed
 *   3  UNVERIFIED  nothing found, but the capture is too old to speak
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CAPTURE = join(ROOT, 'docs', 'audit', 'baselines', 'security-posture-capture.json')
// The exemptions are HAND-WRITTEN review decisions, so they live in
// docs/security/ and not beside the capture in docs/audit/baselines/, whose
// rule is that generated captures are not carried on main. Keeping them apart
// also means the ignore negation covers the generated file only.
const EXEMPTIONS = join(ROOT, 'docs', 'security', 'security-posture-exemptions.json')
const REGISTRY = join(ROOT, 'supabase', 'functions', 'authz-registry.json')
const WORKFLOW = join(ROOT, '.github', 'workflows', 'deploy-edge-function.yml')
const FUNCTIONS_DIR = join(ROOT, 'supabase', 'functions')

/** Classes whose callers must be a verified user, so verify_jwt must be on. */
const VERIFIED_CALLER_CLASSES = new Set(['platform-admin', 'user-jwt', 'user-jwt-rls'])

/** How far a source commit may lead its deployed build before it counts. */
export const UNDEPLOYED_GRACE_MS = 48 * 60 * 60 * 1000

const isReviewed = (e) => e?.status === 'reviewed'

/**
 * Pure decision core. Everything it needs is passed in, so every branch is
 * driven from vitest without a database, a network or a git repository.
 *
 * @param {object} input
 * @param {object} input.capture           the committed capture
 * @param {object} input.exemptions        the committed exemptions
 * @param {Record<string, any>} input.registry   authz-registry.json `functions`
 * @param {Set<string>} input.deployAllowlist    slugs the gated workflow may deploy
 * @param {Record<string, number>} input.sourceCommitMs  slug -> last source commit, ms
 * @param {(p: string) => {exists: boolean, executable: boolean}} input.testEvidence
 * @param {number} input.nowMs
 */
/**
 * Does this acknowledgement still cover what is actually deployed?
 *
 * ── Why this is not `ack.version === fn.version` any more ────────────────
 *
 * It was, and the idea behind it was right: an acknowledgement is a review of
 * a specific artifact, so a redeploy should expire it. The field was wrong.
 *
 * MEASURED, 2026-12-10, by diffing the 2026-11-29 capture against a fresh one:
 *
 *   16 of 16 functions had their `version` increase, 14 of them by exactly 5
 *   14 of 16 had an IDENTICAL `updated_at`, to the millisecond
 *   14 of 16 had an IDENTICAL `ezbr_sha256`
 *
 * So the deployed bundle did not change for those 14, and their deploy
 * timestamps did not move, but the version number advanced anyway. `version`
 * is not an identifier of the deployed artifact; it counts something else.
 *
 * The consequence was not theoretical. Refreshing the capture turned 11
 * acknowledgements stale at once and the guard reported 11 A3 ERRORs claiming
 * functions had been deployed outside the gated workflow with no
 * acknowledgement -- none of which had been deployed at all. A check that
 * cries wolf on eleven untouched functions teaches its reader to skip the
 * section, which costs more than the check was ever worth.
 *
 * `ezbr_sha256` is the content hash of the deployed bundle. It changes if and
 * only if the code changes, which is exactly the condition an acknowledgement
 * should expire on. Pin on that.
 *
 * A `version`-only pin still works, so no existing entry silently stops being
 * honoured, but it is reported so it gets migrated. Returning a reason rather
 * than a boolean so the caller can say WHICH pin matched.
 */
export function ackCovers(ack, fn) {
  if (!ack) return { covers: false, pin: 'none' }
  if (!fn) return { covers: false, pin: 'not-deployed' }

  if (typeof ack.bundle_sha256 === 'string' && ack.bundle_sha256.length > 0) {
    return {
      covers: ack.bundle_sha256 === fn.ezbr_sha256,
      pin: 'bundle_sha256',
    }
  }

  if (typeof ack.version === 'number') {
    return { covers: ack.version === fn.version, pin: 'version-only' }
  }

  // No pin at all is a STANDING decision, e.g. "verify_jwt must be false for
  // an OAuth redirect target" -- true of the function's nature, not of one
  // build. Those are deliberate and stay.
  return { covers: true, pin: 'standing' }
}

/**
 * Does this acknowledgement still cover an A4 undeployed-change finding?
 *
 * A4 is the one check whose subject is a RELATIONSHIP between two artifacts --
 * the committed source and the deployed build -- rather than a property of
 * one. So it needs its own rule, and the rule is stricter than `ackCovers`:
 *
 *   BOTH sides must be pinned, and there is NO standing form.
 *
 * Why both. Pin only the deployed bundle and the entry survives any number of
 * new commits to that function, so acknowledging "calendar-sync is 51 days
 * behind" would silently also cover a security fix committed tomorrow -- which
 * is precisely the thing A4 exists to catch, and precisely how the
 * fetch-url-metadata proxy stayed open for ten months behind an accepted
 * baseline. Pin only the source commit and a redeploy leaves the entry
 * claiming a drift that no longer exists, so the backlog stops shrinking on
 * its own and the ratchet has to be lowered by someone remembering to.
 *
 * Why no standing form. "Production is behind" is never true of a function's
 * nature. An A4 entry with no pin would be a permanent exemption from the
 * check, which is a suppression list, which is the thing
 * security-posture-exemptions.json says in its own header it must not become.
 *
 * The consequence is the property that makes this safe to use for a deferred
 * release: deploy the function and the ack expires by itself; commit to the
 * function and the ack expires by itself. Either way A4 re-arms without
 * anybody choosing to re-arm it.
 *
 * @param {object} ack entry from edge.undeployedChange
 * @param {object} fn the deployed function from the capture
 * @param {string | undefined} sourceSha commit that last touched its source
 */
export function ackCoversUndeployedChange(ack, fn, sourceSha) {
  if (!ack) return { covers: false, why: 'no acknowledgement' }
  if (!fn) return { covers: false, why: 'not deployed' }

  const pinnedBundle = typeof ack.bundle_sha256 === 'string' && ack.bundle_sha256.length > 0
  const pinnedSource = typeof ack.source_sha === 'string' && ack.source_sha.length > 0
  if (!pinnedBundle || !pinnedSource) {
    return {
      covers: false,
      why:
        'an A4 acknowledgement must pin BOTH `bundle_sha256` (the deployed build) and ' +
        '`source_sha` (the committed source). An entry missing either is not an ' +
        'acknowledgement of a specific drift, it is a standing exemption from the check.',
    }
  }
  if (ack.bundle_sha256 !== fn.ezbr_sha256) {
    return {
      covers: false,
      why:
        `the deployed BUNDLE changed (${ack.bundle_sha256.slice(0, 12)} -> ` +
        `${String(fn.ezbr_sha256).slice(0, 12)}): this function has been redeployed, so the ` +
        `acknowledgement has expired and the entry should be deleted and the ratchet lowered`,
    }
  }
  if (ack.source_sha !== sourceSha) {
    return {
      covers: false,
      why:
        `the committed SOURCE changed (${ack.source_sha.slice(0, 12)} -> ` +
        `${String(sourceSha).slice(0, 12)}): this is a NEW undeployed change, not the one ` +
        `that was reviewed. Re-review it and repin, or deploy it.`,
    }
  }
  return { covers: true, why: 'both the deployed bundle and the committed source are as reviewed' }
}

export function evaluatePosture(input) {
  const {
    capture,
    exemptions,
    registry,
    deployAllowlist,
    sourceCommitMs,
    testEvidence,
    nowMs,
    // slug -> ms when its source was RECOVERED from the deployed bundle.
    // See the A4 block for why this is the one case where a newer source
    // commit does not mean an undeployed change.
    recoveredAtMs = {},
    // slug -> the commit the recovery landed in, and slug -> the commit that
    // last touched its source now. Equal means still exactly as recovered.
    recoveryCommit = {},
    sourceCommitSha = {},
    // slug -> the commit that last touched the function's own source OR any
    // _shared module it imports: the subject an A4 acknowledgement pins to.
    driftCommitSha = {},
    // Checks whose INPUT was unusable, so they did not run. They make the
    // result UNVERIFIED, never PASS: "nothing was found" and "nothing could
    // look" must not print the same way.
    unavailable = [],
  } = input
  const findings = []
  const acknowledged = []
  const warnings = []

  const ex = exemptions ?? {}
  const edgeEx = ex.edge ?? {}
  const bySlug = (list, slug) => (list ?? []).filter((e) => e.slug === slug)

  // Acknowledgements used to be pinned to `version`, so that a redeploy would
  // expire the review and force a fresh look. Pinning on the right idea, wrong
  // field. See ackCovers for what the measurement showed.
  const pinnedOnVersionOnly = []

  // ── A. EDGE DEPLOYMENT DRIFT ───────────────────────────────────────────
  const deployed = capture.edgeFunctions ?? []
  const deployedSlugs = new Set(deployed.map((f) => f.slug))

  for (const fn of deployed) {
    const entry = registry[fn.slug]

    // A1 — deployed with no reviewed authorization model at all.
    if (!entry) {
      const ack = bySlug(edgeEx.deployedNotInRepo, fn.slug).find((e) => {
        const r = ackCovers(e, fn)
        if (r.covers && r.pin === 'version-only') pinnedOnVersionOnly.push(`deployedNotInRepo:${e.slug}`)
        return r.covers
      })
      if (ack) {
        acknowledged.push(`[A1] ${fn.slug} v${fn.version}: deployed, no source in supabase/functions/ and no registry entry — ${ack.status}`)
      } else {
        findings.push(
          `[A1] ${fn.slug} v${fn.version} is DEPLOYED with no source in supabase/functions/ and no authz-registry.json entry, ` +
          `and no acknowledgement for this version. A deployed function with no reviewed auth model is exactly what Rule 6 forbids.`,
        )
      }
    } else if (entry.serviceRole !== undefined) {
      // A2 — the gateway's own flag must not contradict the declared class.
      if (fn.verify_jwt === false && VERIFIED_CALLER_CLASSES.has(entry.authClass)) {
        const ack = bySlug(edgeEx.gatewayPublic, fn.slug).find(isReviewed)
        if (ack) {
          acknowledged.push(`[A2] ${fn.slug}: verify_jwt=false with class '${entry.authClass}' — reviewed: ${ack.reason}`)
        } else {
          findings.push(
            `[A2] ${fn.slug} is deployed with verify_jwt=FALSE but its declared authClass is '${entry.authClass}', ` +
            `which requires a verified caller. Either the deployment is wrong or the class is. ` +
            `(verify_jwt is a PLATFORM check that runs before the handler and rejects a caller with no valid user ` +
            `JWT; API keys are not JWTs and fail it. It is not the whole gate — the handler still has to derive ` +
            `WHICH user is calling — but it must not be OFF for this class. A redeploy PRESERVES this flag, so ` +
            `shipping new code does not turn it on; set it in supabase/config.toml.)`,
          )
        }
      }
    }

    // A3 — provenance. Pinned to the deployed BUNDLE HASH, so a redeploy
    // expires the acknowledgement and forces a fresh look, while a version
    // number that moves on its own does not. See ackCovers.
    if (fn.provenance !== 'ci') {
      const ack = bySlug(edgeEx.cliProvenance, fn.slug).find((e) => {
        const r = ackCovers(e, fn)
        if (r.covers && r.pin === 'version-only') pinnedOnVersionOnly.push(`cliProvenance:${e.slug}`)
        return r.covers
      })
      if (ack) {
        acknowledged.push(`[A3] ${fn.slug} v${fn.version}: built outside the gated workflow (${fn.provenance}) — ${ack.status}`)
      } else if (deployAllowlist.has(fn.slug)) {
        findings.push(
          `[A3] ${fn.slug} v${fn.version} was deployed OUTSIDE .github/workflows/deploy-edge-function.yml ` +
          `(provenance=${fn.provenance}) even though it is on that workflow's allowlist, and no acknowledgement ` +
          `covers this version. A gated route exists; use it.`,
        )
      } else {
        findings.push(
          `[A3] ${fn.slug} v${fn.version} was deployed outside the gated workflow (provenance=${fn.provenance}) ` +
          `and is not on its allowlist, so there is no reviewed route to ship it. Add it to the allowlist or remove the function.`,
        )
      }
    }

    // A4 — a committed change that production is not running.
    //
    // UNDEPLOYED_GRACE_MS exists because a commit and its deploy land in
    // either order within the same working session, and because the
    // 2026-11-26 repository consolidation squashed 37 branches into one
    // commit, rewriting author dates at a granularity finer than a day. A
    // margin below two days is deploy-window noise, not an undeployed change;
    // a margin above it is a committed change production is not running, which
    // is what this check is for. The margin is reported, so a reader can judge
    // a borderline case instead of trusting the threshold.
    const srcMs = sourceCommitMs[fn.slug]

    // RECOVERED SOURCE is the one case where a newer commit does NOT mean an
    // undeployed change. On 2026-12-09 six functions were found live with no
    // repository source at all, and were recovered FROM the deployed bundle.
    // Their commit date is the day of recovery while their deployed build is
    // months old, so A4 reported a 289-day drift on source that is, by
    // construction, exactly what production is running. That finding is
    // false, and a check that sits permanently and wrongly red stops being
    // read — which costs more than the check is worth.
    //
    // The exemption is narrow and expires by itself: it holds only while the
    // newest source commit IS the recovery. Commit any edit to a recovered
    // function and srcMs moves past recovered_at, so A4 fires again — and
    // correctly, because an edit to a deployed function that has not been
    // redeployed is exactly an undeployed change.
    // The test is COMMIT IDENTITY, not a date window. An earlier version
    // compared `recovered_at` with the same ~2-day grace A4 uses for
    // deploy-window noise, and that left a two-day hole in which an edit to
    // recovered source would have been exempted as if it were the recovery.
    // The very next edit to a recovered function landed inside that window.
    const expectedSha = recoveryCommit[fn.slug]
    const actualSha = sourceCommitSha[fn.slug]
    if (expectedSha && actualSha && expectedSha === actualSha) {
      acknowledged.push(
        `[A4] ${fn.slug}: source is EXACTLY as recovered from the deployed bundle ` +
        `(commit ${String(expectedSha).slice(0, 8)}), so the newer commit date is the recovery ` +
        `itself and not an undeployed change. Any later commit to it re-arms this check.`,
      )
    } else if (typeof srcMs === 'number' && srcMs - fn.updated_at > UNDEPLOYED_GRACE_MS) {
      const days = Math.floor((srcMs - fn.updated_at) / 86_400_000)

      // A4 drift is a PRODUCTION RELEASE item, not a staging defect. Nothing a
      // staging branch can contain will make it go away: the only remedy is a
      // deployment. Left unacknowledged it sits permanently red, and a check
      // that is always red hides the next thing that turns it red -- which is
      // how an accepted baseline becomes a blind spot rather than a backlog.
      //
      // So it is acknowledged the same way every other open item in this file
      // is: written down, printed in full on every run, counted against a
      // one-way ratchet, and expiring by itself the moment either artifact
      // moves. See ackCoversUndeployedChange for why BOTH pins are required.
      // This is deliberately NOT a scope flag or a severity downgrade; the
      // finding still exists, is still reported, and still has to be answered
      // by deploying rather than by editing this file again.
      const driftSha = driftCommitSha[fn.slug]
      const acks = bySlug(edgeEx.undeployedChange, fn.slug)
      const covering = acks.map((e) => [e, ackCoversUndeployedChange(e, fn, driftSha)]).find(([, r]) => r.covers)
      if (covering) {
        const [ack] = covering
        acknowledged.push(
          `[A4] ${fn.slug}: ~${days} day(s) undeployed — ${ack.status}. ${ack.reason} ` +
          `(tracked in ${ack.remediation})`,
        )
      } else {
        // An entry that exists but no longer covers is the interesting case:
        // say WHY, rather than reporting the drift as though nothing had ever
        // been reviewed. An expired acknowledgement and a never-reviewed
        // function need different actions from the reader.
        for (const r of acks.map((e) => ackCoversUndeployedChange(e, fn, driftSha))) {
          findings.push(`[A4] ${fn.slug}: its acknowledgement does not cover what is live — ${r.why}`)
        }
        findings.push(
        `[A4] ${fn.slug}: committed source is NEWER than the deployed build by ~${days} day(s) ` +
        `(source ${new Date(srcMs).toISOString().slice(0, 10)}, deployed v${fn.version} ` +
        `${new Date(fn.updated_at).toISOString().slice(0, 10)}). An UNDEPLOYED change — if any of it is a security fix, ` +
        `production is not running it. This is the exact shape of the 2026-11-29 fetch-url-metadata finding.`,
        )
      }
    }
  }

  // A6 — STALE EDGE ACKNOWLEDGEMENTS.
  //
  // B2 and C2 already catch a view or function exemption that has outlived its
  // subject. The edge sections had no equivalent, and the gap showed on
  // 2026-11-29: after fetch-url-metadata was fixed, working out which of the
  // 19 acknowledged edge entries could be retired had to be done BY HAND,
  // against the capture, outside the guard. A ratchet nobody can see the slack
  // in is a ratchet that only ever goes up.
  //
  // Warnings, not findings: an acknowledgement that no longer applies is not a
  // vulnerability, it is a number that should have gone down. The point is that
  // the guard now says so on its own, so lowering the limit is evidence-led
  // instead of remembered.
  for (const [section, list] of [
    ['gatewayPublic', edgeEx.gatewayPublic],
    ['deployedNotInRepo', edgeEx.deployedNotInRepo],
    ['cliProvenance', edgeEx.cliProvenance],
    ['undeployedChange', edgeEx.undeployedChange],
  ]) {
    for (const e of list ?? []) {
      if (isReviewed(e)) continue
      const fn = deployed.find((f) => f.slug === e.slug)
      let why = null
      if (!fn) why = 'it is no longer deployed'
      else if (section === 'cliProvenance' && fn.provenance === 'ci') why = 'it now has ci provenance'
      else if (section === 'gatewayPublic' && fn.verify_jwt === true) why = 'verify_jwt is now true'
      else if (section === 'deployedNotInRepo' && registry[e.slug]) why = 'it is now in the registry'
      else if (
        typeof e.bundle_sha256 === 'string' &&
        fn &&
        e.bundle_sha256 !== fn.ezbr_sha256
      ) {
        why =
          `the deployed BUNDLE changed (${e.bundle_sha256.slice(0, 12)} -> ` +
          `${String(fn.ezbr_sha256).slice(0, 12)}), so the acknowledgement has expired`
      } else if (
        typeof e.version === 'number' &&
        typeof e.bundle_sha256 !== 'string' &&
        fn &&
        e.version !== fn.version
      ) {
        // Still reported, but no longer stated as an expiry: a moved version
        // number does not mean the code changed. See ackCovers.
        why =
          `it is pinned to version ${e.version} and the deployed version now reads ${fn.version}. ` +
          `A version number moves on its own, so this may not be a redeploy -- repin on ` +
          `bundle_sha256 (${String(fn.ezbr_sha256).slice(0, 12)}) and re-review only if the hash differs`
      }
      if (why) {
        warnings.push(
          `[A6] edge.${section} still acknowledges ${e.slug}, but ${why}. Delete the entry and lower ` +
          `$ratchet.maxNonReviewedEdgeEntries by one.`,
        )
      }
    }
  }

  // A5 — registered but absent from production. A warning: not shipping is not
  // a vulnerability, but a registry that describes nothing real rots.
  for (const slug of Object.keys(registry)) {
    if (!deployedSlugs.has(slug)) {
      warnings.push(`[A5] ${slug} is in authz-registry.json but is not deployed.`)
    }
  }

  // ── B. VIEW POSTURE ────────────────────────────────────────────────────
  const viewEx = new Map((ex.views ?? []).map((v) => [v.name, v]))
  const PRIVILEGED_OWNERS = new Set(['postgres', 'supabase_admin'])

  for (const v of capture.views ?? []) {
    if (v.security_invoker === 'true') continue
    if (!PRIVILEGED_OWNERS.has(v.owner)) continue

    const reachable = v.anon_select === true || v.authenticated_select === true
    const entry = viewEx.get(v.name)

    if (!entry) {
      findings.push(
        `[B1] view public.${v.name} is owned by ${v.owner}, has no security_invoker, and is ` +
        `${reachable ? 'REACHABLE by a browser role' : 'not reachable by a browser role'} ` +
        `(anon=${v.anon_select}, authenticated=${v.authenticated_select}). It runs with the owner's rights and ` +
        `bypasses RLS on its base tables. Add security_invoker, or a REVIEWED exemption naming the test that pins ` +
        `its in-body tenant predicate.`,
      )
      continue
    }

    if (!isReviewed(entry)) {
      findings.push(`[B1] view public.${v.name} has an exemption with status '${entry.status}', which is not a review.`)
      continue
    }

    // A reviewed exemption on a REACHABLE view must name a real test. An
    // unreachable one (no grant to either browser role) need not: there is no
    // path to test.
    if (reachable) {
      if (!entry.test) {
        findings.push(
          `[B1] view public.${v.name} is exempt and reachable (anon=${v.anon_select}, authenticated=${v.authenticated_select}) ` +
          `but names no test. Its predicate is then the only control and nothing observes it.`,
        )
      } else {
        const evidence = testEvidence(entry.test)
        if (!evidence.exists) findings.push(`[B1] view public.${v.name}: exemption names '${entry.test}', which does not exist.`)
        else if (!evidence.executable) findings.push(`[B1] view public.${v.name}: '${entry.test}' contains no executable assertions.`)
        else acknowledged.push(`[B1] view public.${v.name}: definer rights, reviewed, pinned by ${entry.test}`)
      }
    } else if (reachable === false && (v.anon_select || v.authenticated_select)) {
      // Defensive: reachability is recomputed from the capture, never trusted
      // from the exemption text.
      findings.push(`[B1] view public.${v.name}: exemption claims unreachable, capture says otherwise.`)
    } else {
      acknowledged.push(`[B1] view public.${v.name}: definer rights but unreachable by anon and authenticated — reviewed`)
    }
  }

  // B2 — stale exemptions. Not a finding; a file that outlives its subject.
  const viewNames = new Set((capture.views ?? []).map((v) => v.name))
  for (const name of viewEx.keys()) {
    if (!viewNames.has(name)) warnings.push(`[B2] view exemption for ${name} no longer matches any view in the capture.`)
    else {
      const v = (capture.views ?? []).find((x) => x.name === name)
      if (v?.security_invoker === 'true') warnings.push(`[B2] view ${name} now has security_invoker=true; its exemption is obsolete and should be deleted.`)
    }
  }

  // B3 — an anon SELECT grant on a view is rarely needed. Tracked, not fatal:
  // with security_invoker=true plus RLS the grant yields nothing, which is why
  // it is a tidiness item and not an exposure.
  const anonViews = (capture.views ?? []).filter((v) => v.anon_select === true).map((v) => v.name)
  if (anonViews.length > 0) {
    warnings.push(`[B3] ${anonViews.length} view(s) grant SELECT to anon: ${anonViews.join(', ')}. Harmless where security_invoker=true and RLS denies, unnecessary everywhere.`)
  }

  // ── C. CALLABLE ANON GRANTS ────────────────────────────────────────────
  //
  // Trigger-returning functions are excluded, and that exclusion is the whole
  // reason this check is usable: 95 of the 118 functions the advisor lint
  // reports return `trigger`, and PostgreSQL refuses to execute a trigger
  // function outside a trigger, so PostgREST cannot call them. Reporting them
  // buries the 23 that matter.
  const fnEx = new Map((ex.anonCallableDefinerFunctions ?? []).map((f) => [f.name, f]))
  const callable = capture.anonDefinerFunctions?.callable ?? []

  for (const fn of callable) {
    const entry = fnEx.get(fn.name)
    if (!entry) {
      findings.push(
        `[C1] public.${fn.name}(${fn.args}) is a NEW anon-executable SECURITY DEFINER function returning ${fn.returns}, ` +
        `callable via /rest/v1/rpc/${fn.name}. Review it and add an entry, or revoke EXECUTE from anon AND from public ` +
        `(neither revoke implies the other on this project).`,
      )
    } else if (isReviewed(entry)) {
      acknowledged.push(`[C1] public.${fn.name}: reviewed anon-callable`)
    } else {
      acknowledged.push(`[C1] public.${fn.name}: ${entry.status} — OPEN ITEM`)
    }
  }

  // C2 — stale entries, so closing one is visible rather than silent.
  const callableNames = new Set(callable.map((f) => f.name))
  for (const name of fnEx.keys()) {
    if (!callableNames.has(name)) {
      warnings.push(`[C2] ${name} is listed as anon-callable but the capture says it no longer is. Delete the entry and lower the ratchet.`)
    }
  }

  // ── RATCHETS. The point: an acknowledged backlog may only shrink. ──────
  const ratchet = ex.$ratchet ?? {}
  const nonReviewedViews = (ex.views ?? []).filter((v) => !isReviewed(v)).length
  const nonReviewedEdge =
    (edgeEx.gatewayPublic ?? []).filter((e) => !isReviewed(e)).length +
    (edgeEx.deployedNotInRepo ?? []).filter((e) => !isReviewed(e)).length +
    (edgeEx.cliProvenance ?? []).filter((e) => !isReviewed(e)).length
  const nonReviewedFns = (ex.anonCallableDefinerFunctions ?? []).filter((f) => !isReviewed(f)).length

  // Counted SEPARATELY, on its own declared limit, rather than folded into
  // maxNonReviewedEdgeEntries. Two reasons, and the second is the important
  // one:
  //
  //  - Raising an existing ceiling to fit new entries is how a ratchet stops
  //    being a ratchet. A new class of acknowledgement gets a new limit
  //    declared at what was actually measured, and the old limit is untouched.
  //  - This backlog has a different retirement mechanism from the others. The
  //    other three shrink when somebody fixes code. This one shrinks when the
  //    coordinated production release deploys a function, at which point the
  //    entry's bundle pin expires on its own and A6 says so. Keeping it on its
  //    own counter means the release's progress is readable as one number.
  const undeployedChangeEntries = (edgeEx.undeployedChange ?? []).length

  const checkRatchet = (label, measured, max) => {
    if (typeof max !== 'number') {
      findings.push(`[RATCHET] ${label}: no limit declared in $ratchet. An undeclared limit is not a ratchet.`)
    } else if (measured > max) {
      findings.push(`[RATCHET] ${label} rose to ${measured}, above the declared limit of ${max}. The backlog may only shrink.`)
    }
  }
  checkRatchet('non-reviewed view exemptions', nonReviewedViews, ratchet.maxNonReviewedViewExemptions)
  checkRatchet('non-reviewed edge entries', nonReviewedEdge, ratchet.maxNonReviewedEdgeEntries)
  checkRatchet('non-reviewed anon-callable functions', nonReviewedFns, ratchet.maxNonReviewedAnonCallableFunctions)
  checkRatchet('undeployed-change acknowledgements', undeployedChangeEntries, ratchet.maxUndeployedChangeEntries)

  // ── FRESHNESS ──────────────────────────────────────────────────────────
  const maxAgeDays = ex.maxCaptureAgeDays ?? 10
  const capturedAt = Date.parse(capture.captured_at ?? '')
  const reasons = [...unavailable]
  if (!Number.isFinite(capturedAt)) {
    reasons.push('the capture carries no usable captured_at')
  } else {
    const ageDays = (nowMs - capturedAt) / 86_400_000
    if (ageDays > maxAgeDays) {
      reasons.push(
        `the capture is ${ageDays.toFixed(1)} days old (limit ${maxAgeDays}); re-run npm run sec:capture-posture`,
      )
    }
  }
  const stale = reasons.length > 0 ? reasons.join('; ') : null

  // Surfaced, not silently honoured. A version-only pin still works, so
  // migrating is not urgent, but it is the pin that produced 11 false A3
  // errors from a capture refresh, so it should not sit unnoticed either.
  if (pinnedOnVersionOnly.length > 0) {
    warnings.push(
      `[A7] ${pinnedOnVersionOnly.length} acknowledgement(s) are pinned to \`version\`, which moves ` +
        `WITHOUT a redeploy (measured: 14 of 16 functions kept an identical bundle hash while every ` +
        `version advanced). Repin on \`bundle_sha256\`: ${[...new Set(pinnedOnVersionOnly)].join(', ')}`,
    )
  }

  return {
    findings,
    warnings,
    acknowledged,
    stale,
    counts: {
      nonReviewedViews,
      nonReviewedEdge,
      nonReviewedFns,
      undeployedChangeEntries,
      deployed: deployed.length,
      views: (capture.views ?? []).length,
      callable: callable.length,
      triggerOnly: capture.anonDefinerFunctions?.triggerOnlyCount ?? 0,
    },
  }
}

/** Slugs .github/workflows/deploy-edge-function.yml is allowed to deploy. */
/**
 * Whether this run was able to refresh the capture from production.
 *
 * Exported so the behaviour is testable: the decision used to sit inline at
 * the CLI call site, where nothing could assert it.
 *
 * Only the exact string `'1'` counts as refreshed. A skipped step, a failed
 * step and an absent variable all read the same way on purpose -- each means
 * the guard is speaking for a file rather than for production.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string[]} zero or one unavailability reason
 */
export function captureRefreshUnavailability(env = {}) {
  if (env.POSTURE_CAPTURE_REFRESHED === '1') return []
  return [
    'the posture capture was NOT refreshed in this run, so every check speaks for ' +
      'the capture file rather than for production. Set POSTURE_CAPTURE_REFRESHED=1 ' +
      'on the path where scripts/capture-security-posture.mjs actually ran. If it ' +
      'was skipped for want of SUPABASE_ACCESS_TOKEN: that secret is scoped to the ' +
      '`production` environment, and a job without `environment: production` ' +
      'receives an empty string',
  ]
}

export function parseDeployAllowlist(yaml) {
  const m = /ALLOWLIST:\s*"([^"]*)"/.exec(yaml)
  return new Set(m ? m[1].trim().split(/\s+/).filter(Boolean) : [])
}

/** `_shared/<x>.ts` modules a function's source imports. */
export function sharedImportsOf(source) {
  const out = new Set()
  for (const m of source.matchAll(/from\s+['"]\.\.\/_shared\/([A-Za-z0-9._-]+)['"]/g)) out.add(m[1])
  return [...out]
}

/**
 * Is this a shallow clone, where per-path commit dates are meaningless?
 *
 * `actions/checkout@v4` defaults to `fetch-depth: 1`. In that clone there is
 * exactly ONE commit, so `git log -1 --format=%ct -- <any path>` returns the
 * checkout commit's date for every path — today's date, for everything.
 *
 * MEASURED: the first CI run of this guard reported A4 against ten functions,
 * every one of them "source 2026-11-29", where the same guard on a full local
 * clone reported three. Seven false positives. A gate that fires on everything
 * gets muted exactly as fast as one that fires on nothing, and the reviewer
 * would have learned to scroll past the real 331-day finding sitting among
 * them.
 *
 * So A4 is not run in a shallow clone. The workflow now passes
 * `fetch-depth: 0`, and this check exists because that is workflow
 * configuration someone can change back — the guard must be able to tell that
 * its own input is unusable rather than trust a YAML line. A missing signal is
 * reported as UNVERIFIED, never as PASS and never as a finding.
 */
function isShallowClone() {
  try {
    const out = execFileSync('git', ['rev-parse', '--is-shallow-repository'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return out === 'true'
  } catch {
    // No git at all: treat provenance-by-time as unavailable rather than clean.
    return true
  }
}

function lastCommitMs(paths) {
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%ct', '--', ...paths], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return out ? Number(out) * 1000 : null
  } catch {
    return null
  }
}

/**
 * The SHA of the last commit touching these paths.
 *
 * Used to decide whether a recovered function is still EXACTLY as recovered.
 * A SHA is either the recovery commit or it is not; there is no window to
 * fall inside, which is the whole reason this replaced a date comparison.
 */
function lastCommitSha(paths) {
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%H', '--', ...paths], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return out || null
  } catch {
    return null
  }
}

function main() {
  for (const [label, path] of [['capture', CAPTURE], ['exemptions', EXEMPTIONS], ['registry', REGISTRY]]) {
    if (!existsSync(path)) {
      console.error(`BROKEN: the ${label} file is missing: ${path}`)
      if (label === 'capture') console.error('Run: npm run sec:capture-posture -- <project-ref>')
      process.exit(2)
    }
  }

  let capture, exemptions, registry
  try {
    capture = JSON.parse(readFileSync(CAPTURE, 'utf8'))
    exemptions = JSON.parse(readFileSync(EXEMPTIONS, 'utf8'))
    registry = JSON.parse(readFileSync(REGISTRY, 'utf8')).functions ?? {}
  } catch (err) {
    console.error(`BROKEN: could not parse an input: ${err.message}`)
    process.exit(2)
  }

  const deployAllowlist = existsSync(WORKFLOW)
    ? parseDeployAllowlist(readFileSync(WORKFLOW, 'utf8'))
    : new Set()

  // Last commit touching each function's own source OR a _shared module it
  // imports. A change in verified-user.ts is a change to every gate built on
  // it, so it counts as an undeployed change for its importers.
  //
  // Left EMPTY in a shallow clone, which disables A4 rather than letting it
  // report today's date for every path. See isShallowClone().
  const shallow = isShallowClone()
  const sourceCommitMs = {}

  // The commit an A4 acknowledgement is pinned to, over EXACTLY the paths that
  // make A4 fire -- the function's own directory plus every _shared module it
  // imports. Not the same thing as `sourceCommitSha` below, which answers the
  // narrower question "is this still byte-for-byte the recovered source?" and
  // deliberately looks only at the function's own directory.
  //
  // Using the recovery map's narrower paths here would be a real hole: a
  // security fix landing in _shared/auth.ts raises sourceCommitMs, so A4
  // fires, while the function's own directory has not moved, so the pin would
  // still match and the ack would cover a change nobody reviewed.
  const driftCommitSha = {}
  if (!shallow && existsSync(FUNCTIONS_DIR)) {
    for (const d of readdirSync(FUNCTIONS_DIR, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name === '_shared') continue
      const idx = join(FUNCTIONS_DIR, d.name, 'index.ts')
      if (!existsSync(idx)) continue
      const paths = [`supabase/functions/${d.name}`]
      for (const shared of sharedImportsOf(readFileSync(idx, 'utf8'))) {
        paths.push(`supabase/functions/_shared/${shared}`)
      }
      const ms = lastCommitMs(paths)
      if (ms !== null) sourceCommitMs[d.name] = ms
      const sha = lastCommitSha(paths)
      if (sha) driftCommitSha[d.name] = sha
    }
  }

  // Which functions had their source recovered from the deployed bundle, and
  // in WHICH COMMIT. Read from the deployed inventory rather than kept as a
  // second list here, because two lists that must agree eventually do not.
  //
  // The commit, not the date. The first version of this used `recovered_at`
  // plus the same ~2-day grace A4 uses for deploy-window noise, which left a
  // two-day hole: an edit to recovered source committed within two days of
  // the recovery would have been exempted as if it WERE the recovery. The
  // very next change to a recovered function -- the sso-token-exchange
  // updateUserById fix -- landed inside that window, so the hole was not
  // hypothetical. A commit SHA either matches or it does not.
  const recoveredAtMs = {}
  const recoveryCommit = {}
  const INVENTORY = join(FUNCTIONS_DIR, 'deployed-inventory.json')
  if (existsSync(INVENTORY)) {
    try {
      const inv = JSON.parse(readFileSync(INVENTORY, 'utf8'))
      for (const fn of inv.functions ?? []) {
        if (fn.status !== 'deployed_source_recovered') continue
        if (fn.recovery_commit) recoveryCommit[fn.slug] = fn.recovery_commit
        if (!fn.recovered_at) continue
        const ms = Date.parse(fn.recovered_at)
        if (Number.isFinite(ms)) recoveredAtMs[fn.slug] = ms
      }
    } catch {
      // A malformed inventory must not turn A4 off for everything; leaving
      // the map empty means every function is judged normally, which is the
      // stricter of the two outcomes.
    }
  }

  // Is each recovered function's source STILL exactly as recovered? Only the
  // function's own directory, deliberately: a change to a _shared module it
  // imports is a real undeployed change and must not be exempted by the fact
  // that this function's own file has not moved.
  const sourceCommitSha = {}
  if (!shallow) {
    for (const slug of Object.keys(recoveryCommit)) {
      const sha = lastCommitSha([`supabase/functions/${slug}`])
      if (sha) sourceCommitSha[slug] = sha
    }
  }

  const testEvidence = (p) => {
    const abs = join(ROOT, p)
    if (!existsSync(abs) || !statSync(abs).isFile()) return { exists: false, executable: false }
    const src = readFileSync(abs, 'utf8')
    // A .sql role-context suite is "executable" when it actually asserts:
    // expected/observed pairs, not a file of prose. A .ts suite needs real
    // it()/expect() calls, same rule as the edge-authz guard.
    const executable = p.endsWith('.sql')
      ? /expected/i.test(src) && /observed/i.test(src)
      : /\b(it|test)\s*\(/.test(src) && /\bexpect\s*\(/.test(src)
    return { exists: true, executable }
  }

  const result = evaluatePosture({
    capture,
    exemptions,
    registry,
    deployAllowlist,
    sourceCommitMs,
    recoveredAtMs,
    recoveryCommit,
    sourceCommitSha,
    driftCommitSha,
    testEvidence,
    nowMs: Date.now(),
    unavailable: [
      ...(shallow
        ? [
            'check A4 (undeployed security fixes) did not run: this is a SHALLOW git clone, ' +
              'where every path reports the checkout commit\'s date. Use fetch-depth: 0',
          ]
        : []),
      // ── Why an unrefreshed capture must be UNVERIFIED, not merely old ────
      //
      // The capture is a snapshot of PRODUCTION. CI is meant to refresh it on
      // every run. When the refresh does not happen, every check below
      // reports on whatever production looked like the last time somebody
      // held a token, while printing like a current result.
      //
      // Not theoretical. Measured 2026-12-08: the refresh step in ci.yml is
      // gated on `if: env.SUPABASE_ACCESS_TOKEN != ''`, and
      // SUPABASE_ACCESS_TOKEN is scoped to the `production` ENVIRONMENT while
      // the `Tenant policy guard` job declares no environment. The secret
      // therefore resolves to an empty string, the condition is always false,
      // and the refresh has been skipped on every run -- silently, because a
      // skipped step is green. The capture reached 8.4 days old inside a
      // 10-day tolerance, and A4 reported three functions as carrying
      // undeployed security fixes when all three had since been deployed:
      // ai-chat v35 vs live v44, market-news v18 vs v23, seed-pilot-data
      // v13 vs v20. Every one was an artifact of the capture's age.
      //
      // The reported direction is noise. The unreported direction is the
      // risk: a capture taken BEFORE a bad deploy shows no drift at all, and
      // drift is the single thing A4 exists to catch.
      //
      // So a run must say out loud whether it could see production. The
      // workflow sets POSTURE_CAPTURE_REFRESHED=1 only on the path where the
      // refresh actually ran; absent that the guard is UNVERIFIED whatever
      // the capture's age, which is honest and distinct from both PASS and
      // FAIL.
      ...captureRefreshUnavailability(process.env),
    ],
  })

  console.error(`security-posture-guard: capture ${capture.captured_at} (project ${capture.project_ref})`)
  console.error(
    `  ${result.counts.deployed} deployed function(s), ${result.counts.views} view(s), ` +
    `${result.counts.callable} anon-callable definer function(s) ` +
    `(+${result.counts.triggerOnly} trigger-only, excluded as not callable)`,
  )
  console.error('')

  // Acknowledged items are printed on EVERY run, in full. A backlog nobody
  // reads is a baseline silently accepted.
  if (result.acknowledged.length > 0) {
    console.error(`  Acknowledged (${result.acknowledged.length}) — open items are listed, not hidden:`)
    for (const a of result.acknowledged) console.error(`    - ${a}`)
    console.error('')
  }
  if (result.warnings.length > 0) {
    for (const w of result.warnings) console.error(`  WARN  ${w}`)
    console.error('')
  }
  if (result.findings.length > 0) {
    for (const f of result.findings) console.error(`  ERROR ${f}`)
    console.error('')
  }

  console.error(
    `  ratchets: views ${result.counts.nonReviewedViews}/${exemptions.$ratchet?.maxNonReviewedViewExemptions}, ` +
    `edge ${result.counts.nonReviewedEdge}/${exemptions.$ratchet?.maxNonReviewedEdgeEntries}, ` +
    `functions ${result.counts.nonReviewedFns}/${exemptions.$ratchet?.maxNonReviewedAnonCallableFunctions}, ` +
    `undeployed ${result.counts.undeployedChangeEntries}/${exemptions.$ratchet?.maxUndeployedChangeEntries}`,
  )

  // Printed before the verdict either way: a check that could not run is
  // information the reader needs whether or not something else failed.
  if (result.stale) {
    console.error(`  UNVERIFIED  ${result.stale}`)
  }

  if (result.findings.length > 0) {
    console.error(`\nsecurity-posture-guard FAILED — ${result.findings.length} finding(s).`)
    if (result.stale) console.error('Note: a check could not run, so the finding list may be incomplete.')
    process.exit(1)
  }
  if (result.stale) {
    console.error(`\nsecurity-posture-guard UNVERIFIED — ${result.stale}.`)
    console.error('Nothing was found, and nothing here speaks for production either.')
    process.exit(3)
  }
  console.error(`\nsecurity-posture-guard PASS — no new drift. ${result.warnings.length} warning(s).`)
  process.exit(0)
}

if (process.argv[1]?.endsWith('security-posture-guard.mjs')) main()
