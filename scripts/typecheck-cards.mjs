#!/usr/bin/env node
/**
 * Scoped type-check gate for the signal-card surface.
 *
 * The repo-wide `Type check` job runs `tsc --noEmit` against a solution-style
 * tsconfig with `"files": []` and project references. That does NOT build the
 * referenced projects: it exits 0 unconditionally, and a deliberately injected
 * type error produced exit 0. It has never checked a file.
 *
 * The correct invocation reports thousands of errors repo-wide, so it cannot be
 * turned on wholesale without a re-baseline. The card surface is already at
 * zero, so it can be gated today — and would have caught the `evidence` prop
 * that SignalCardSection was passed and never declared.
 *
 * ── Which command guarantees what ─────────────────────────────────────────
 *
 * This note exists because the trap above caught somebody a second time: a
 * phase report claimed "typecheck clean" after running a command that checks no
 * files. It was documented here and nowhere a person would look first, so the
 * scripts are now named for what they do.
 *
 *   npm run typecheck       tsc -p tsconfig.app.json --noEmit
 *                           Checks the whole application. Reports the ~8.8k
 *                           historical backlog and is NOT a gate. Use it to see
 *                           whether the file you touched is clean.
 *
 *   npm run typecheck:all   tsc -b
 *                           Builds every referenced project, app and node.
 *                           Slowest, widest, also not a gate.
 *
 *   npm run guard:types     this script
 *                           The GATE. Card surface only, ceiling of zero
 *                           errors, and a completion contract on the compiler.
 *
 *   npx tsc --noEmit        Checks NOTHING. The root config is solution-style
 *                           with "files": [], so this exits 0 whatever the code
 *                           says. Never use it and never quote it as evidence.
 *
 * ── The third time it caught somebody ─────────────────────────────────────
 *
 * A JSX syntax error was introduced in UniversalNoteEditor while another lane
 * was editing it. The application did not compile. This gate printed PASS.
 *
 * It printed PASS because a syntax error makes TypeScript report syntactic
 * diagnostics and skip semantic analysis of the entire program. All 8,769 type
 * errors disappeared along with the ability to find any new one, and the gate
 * read that silence as a clean card surface. Reproduced here exactly:
 *
 *                             clean      one JSX syntax error
 *     tsc exit status             2                         2
 *     files actually loaded   3,131                     3,132
 *     diagnostics             8,773                         4
 *     verdict                  PASS                      PASS
 *
 * Note what did NOT change: the exit status, and the number of files loaded.
 * Neither an exit code nor a file count can tell these two runs apart, so the
 * completion contract below is causal instead. A grammar-band diagnostic is
 * PROOF that type-checking did not happen, and it fails the gate on its own.
 *
 * See scripts/lib/tsc-report.mjs for why the old file counter reported 5,524
 * files on a repository that only has 3,131.
 */
import { spawnSync } from 'node:child_process'
import { classifyChildOutcome, requireCompleted } from './lib/guard-process.mjs'
import { parseTscOutput, assessTscCompletion, scopeDiagnostics } from './lib/tsc-report.mjs'

const PATHS = [
  'src/lib/signals',
  'src/components/signals',
  'src/hooks/mobile/useScenarioCards',
  'src/hooks/mobile/useRecommendationCards',
  'src/components/mobile/SignalCardSection',
  'src/components/mobile/MobileDashboard',
  'src/components/mobile/PortfolioLensTile',
  'src/components/mobile/DerivedInsightTile',
  'src/components/mobile/TemplateFeedTile',
  'src/lib/mobile/feed-templates',
]
const MAX_ERRORS = 0

/**
 * The repo-wide ceiling. The backlog may shrink; it may not grow.
 *
 * ── Why a count, when this repo has been burned by counts ─────────────────
 *
 * "Ratchets that assert a threshold rather than the subject the threshold
 * governs" is a named defect class here, and a bare `errors <= 8769` is
 * exactly that shape. It is safe in THIS script and would not be in a new one,
 * because everything that makes the number mean something is already above:
 *
 *   - `requireCompleted` rejects a tsc that was killed, crashed, timed out or
 *     never started, so a missing compiler cannot read as zero errors.
 *   - `assessTscCompletion` fails on a grammar-band diagnostic, because a
 *     syntax error makes tsc skip semantic analysis for the whole program and
 *     report almost nothing. That failure is documented above: 8,773 errors
 *     became 4, and both exit status and file count were unchanged.
 *   - `MIN_FILES` rejects a program that was never built.
 *
 * So the count can only fall by code improving, not by the check getting
 * quieter. That is the property a ceiling needs and the reason the other
 * ratchets in this repository did not have it.
 *
 * ── Why not fix the 8,769 ─────────────────────────────────────────────────
 *
 * Not a backlog anybody should burn down as a task. The value is entirely in
 * the derivative: this stops the number growing, which is what makes the
 * zero-error surfaces above expandable one directory at a time. Widening
 * `PATHS` is the actual mechanism for progress; this only stops the ground
 * being lost while that happens.
 *
 * ── Keeping it honest ─────────────────────────────────────────────────────
 *
 * A ceiling that sits far above the real number stops binding. When the count
 * falls the run says so and names the value to write here, so the slack is
 * visible rather than silently accumulating. Lowering it is a one-line commit
 * and should accompany whatever removed the errors.
 */
// 8765 → 8752 when the Idea Generator and its feed module were deleted, then
// → 8734 when the legacy desktop Dashboard workbench went the same way, then
// → 8730 with PilotActionDashboard and the twelve-step checklist, then
// → 8727 when four pilot banners collapsed onto one shell. The
// errors went with the files; the ground is not lost by leaving the slack here.
//
// → 8694, closing that slack. The mobile fringe lane removed the standalone
// Priorities app and used several previously-unused symbols, and the leftover
// 31 points stopped being harmless: two new type errors were introduced during
// that work and this gate still said PASS, because the count rose into slack
// rather than through a ceiling. They were caught by diffing the number by
// hand, which is not a gate. A ceiling above the real count is a ceiling that
// does not bind, so this now sits exactly on the committed baseline.
//
// → 8681 when the Files truthfulness pass removed thirteen: one TS2322 for an
// `initialFileId` prop FilesPage never declared — the type system had been
// reporting that dead-end route the whole time, from inside the ceiling — and
// twelve unused imports left behind by the file-manager markup that came out.
//
// → 8678 during the Projects detail composition pass, and this one is a
// worked example of why the slack must be closed the moment it appears
// rather than "at closeout". That pass left 2 points of slack, reported by
// this gate with the note below. Inside it sat a `ChevronLeft` used in new
// JSX and never imported — a TS2304 that the gate counted and then passed
// anyway, because the total stayed under the ceiling. It reached the browser
// as `ReferenceError: ChevronLeft is not defined`, which took down the whole
// project detail tab and left the app on a loading screen. The gate had the
// error in hand and said PASS.
//
// → 8676 when the My Tasks project popover was removed with the props that
// only fed it. Closed in the same change that created it, per the lesson
// directly above.
//
// → 8677 for ONE new error, deliberately. Deliverables had no rename: a
// typo meant deleting the task and losing its assignees and due date to
// retype the name. The new `renameDeliverableMutation` calls
// `supabase.from(...).update(...)`, and every write in ProjectDetailTab
// produces the same TS2769 because the client is untyped there — so the
// feature costs exactly one error of an existing kind. Raised knowingly
// rather than left as slack, which is the failure this ceiling exists to
// prevent; type the client and this comes back down with its neighbours.
//
// → 8676 with the Templates mobile UX pass. Extracting the type nav into
// TemplateTypeNav left four icon imports unused in TemplatesTab; removing
// those also took out a fifth (`Copy`) that had been unread since before
// this lane. Four of the five were created and cleared by the same pass, so
// the ground actually gained is one — held here rather than left as slack a
// later regression could hide in.
//
// → 8671 with the four-stage Idea Pipeline. Collapsing eleven stage values to
// four made `ResearchStage` a narrow union, and TypeScript then rejected every
// site still naming a retired stage — 37 of them. Those were not new errors;
// they were pre-existing wrongness the old eleven-value union had been wide
// enough to accept, including four `=== 'deciding'` comparisons that could
// never be true. Fixing them cleared the 37 and five besides, mostly dead
// array literals and an unused `groupedDecidingProposals`. Held at the
// measured floor.
//
// → 8667 closing the decision/outcome bypasses. Routing the Attention feed's
// Approve/Reject and the simulation Trade List through the service deleted
// several hand-written `.update()` payloads, each of which had been producing
// the `never` error from the untyped Database type. The `as never` casts on
// the payloads that remain are the documented workaround for that same defect,
// not a claim that those payloads are correct.
// → 8662 with the expand/contract rollout. Normalising `effectiveStage` at
// the Trade Lab boundary made its type canonical, and TypeScript then rejected
// every downstream comparison against a retired label — a stage filter, two
// colour ladders, a sort rank and a third copy of the submit-time auto-advance,
// all of which would have silently stopped matching after the contract
// migration rather than failing loudly. Fixing them cleared those and five
// besides.
// Lowered 8662 -> 8657 by the Active Idea Semantics fix. The drop is not
// cleanup: collapsing three byte-identical pipeline-badge queries into one
// fetcher, and two inline copies of the deferred-resurface date arithmetic
// into `isDeferredResurfaced`, removed the duplicated rows that carried the
// errors. Held here so the duplicates cannot come back unnoticed.
//
// Lowered 8657 -> 8655 by the Trade Lab lifecycle convergence, for the same
// reason: deleting two hand-rolled fan-in implementations in favour of
// `resolveIdeaAfterDecision` removed the loosely-typed `as any` track scans
// they each carried.
// 8653 -> 8652: removing the dead price-target history query from
// ThesisHistoryView took its `target_price` error with it.
// 8652 -> 8638: removing the research_field_presets query and the
// all-sections read it existed to serve, and replacing three membership
// `.single()` lookups with the current-org context, took fourteen more.
//
// → 8654 on main, for ONE new error, deliberately, with the atomic
// organization delete. The ops portal's two-statement delete became a single
// `delete_organization` RPC, and that one `supabase.rpc(...)` call produces
//   TS2345: Argument of type '{ p_organization_id: string }' is not assignable
//           to parameter of type 'undefined'
// It is one more instance of an existing class, not a new kind of wrongness:
// EVERY `supabase.rpc` call site in this repo already produces that identical
// error, including the three RPCs declared in `src/types/database.ts`. The
// comment in that file says they are "declared here so the calls are checked
// rather than falling through to the untyped overload" — measured, that is not
// true. `set_message_pinned` is declared and its call site at
// MessagingSection.tsx:389 still errors, as does mark_conversation_read at
// DirectMessaging.tsx:367. The `Functions` block is not wired into
// supabase-js's `rpc` overloads at all. Typing the RPC surface properly would
// clear it along with its three neighbours — a separate change, since it
// touches unrelated call sites.
//
// → 8639 where those two lines met. This branch had taken the ceiling to 8638
// and main had raised it to 8654; both moved from 8653, so neither value is
// right for the merge. 8638 + main's one RPC error = 8639, and that is the
// MEASURED figure after merging, not the arithmetic — the guard was run and
// reported it. Resolving a ceiling conflict by picking a side is how a ratchet
// silently gains slack, which is exactly what this number exists to prevent.
//
// → 8638: the Our View summary replaced two inline `coverage?.map(c =>
// c.user_id)` reads with one annotated memo. The `coverage` query selects an
// embed the generated row type does not describe, so its rows infer as `never`
// and each inline read carried its own error. Measured, not arithmetic.
// 8621 -> 8619: `question` was missing from both `Record<VisualPrimitive, ...>`
// maps (`tile-engine/presentation` and `tile-engine/adopt/project`), which
// TypeScript had been reporting all along. A ratchet that only ever rises
// spends every gain silently, so it comes down with them.
// 8611 -> 8600: the direct-messaging and unread-badge reads moved out of their
// components into `src/lib/messaging`, where the row shapes are declared
// instead of inferred from an embed the generated types do not describe. Eleven
// errors went with the inline code. Measured by running the guard, not derived.
// 8600 -> 8586: the Asset page's inline org-chart query moved into
// `src/hooks/useOrgAudienceContext.ts`, where the node rows are typed as
// `AudienceNode` once instead of being re-inferred from a nested
// `org_chart_nodes(...)` embed at every use. Fourteen errors went with it.
// Measured by running the guard, not derived.
//
// ── The merge of main into discovery/asset-page-2, 2026-11-09 ────────────
//
// The two lines moved this number independently and in opposite directions.
// This branch had taken it to 8586 by moving four inline queries into typed
// modules; main had gone 8653 -> 8654 (one RPC call site), then 8654 -> 8652
// (the price_history_cache upserts deleted), then 8652 -> 8643 (its own
// version of the messaging and case-history extraction, worth nine).
//
// Neither value is right for the merged tree. Main's 8643 counts errors the
// branch's extractions already removed; the branch's 8586 does not count the
// RPC call site main added. Picking either side is exactly the silent slack
// this ceiling exists to prevent, so the figure below was MEASURED by running
// the guard against the merged tree, not computed from the two deltas.
//
// MEASURED: 8582. FOUR BELOW the branch's 8586, and 61 below main's 8643.
//
// The merge removes errors rather than adding them, because where the two
// lines implemented the same thing twice the better-typed version won:
//   - `useContributions.ts` keeps this branch's audience handling, which
//     never reads `contribution_visibility_targets` from a content path.
//     Porting main's `audienceDiffers` comparison in ADDED 6 errors, because
//     the stored-target read infers its rows from an embed the generated
//     types do not describe. Measured both ways: 8588 with it, 8582 without.
//     The guarantee is unchanged -- this branch reaches it one layer up, at
//     the caller, which `contribution-visibility-preservation.test.ts` pins.
//   - the choice between main's and this branch's `conversation-queries.ts`
//     moves the figure not at all, which independently confirms the two
//     independently-written modules are type-equivalent.
// Every one of the 15 files resolved by hand carries zero diagnostics.
//
// 8582 -> 8581 (sec/ai-byok-vault): the BYOK key column is gone from
// `organization_ai_config`, so the write that set `byok_api_key: null`
// against an untyped table is gone with it. The two `set_org_ai_api_key`
// calls that replaced it pass through one documented helper in
// `useAIConfig.ts`, because `rpc()` in this repo resolves `Fn['Args']` to
// `never` for every declared function -- a pre-existing defect that roughly
// thirty call sites already pay for inside this ceiling.
//
// 8577 -> 8576 (navigate-out-of-pane): the nav drawer's inline
// `result => { ... }` callback in `Layout` had an implicitly-typed parameter.
// Both drawer callbacks now go through `handleChromeNavigation`, whose
// parameter is stated once.
// 8576 -> 8579 (contextual workspace): a correction, not a budget. The
// 8576 above was the last figure measured during the Layout change; by the
// time the contextual-workspace commits landed the tree measured 8579, and
// the three are NOT attributable to the change shipped alongside this line:
// HEAD without it measures 8579 and the two diagnostic lists are identical,
// line for line. Nor do any of the three name an identifier this work
// introduced -- the new modules (`entry.ts`, `DecisionAtHand`, `WorkAtHand`,
// `WorkspaceActions`, `useAssetOpenRequirements`) carry zero diagnostics
// each. They are three more implicitly-typed expressions inside
// `AssetTab.tsx` / `InvestmentSnapshot.tsx` class files that already hold
// hundreds, surfaced by a commit between the two measurements that I did not
// bisect. Recorded here rather than quietly absorbed.
//
// 8573 -> 8571 on 2026-11-16. Replacing the three inline withdrawal blocks in
// `TradeIdeaDetailModal.tsx` with `withdrawDecisionRequestsForProposal`
// removed two implicitly-typed `(r: any)` expressions. Ratcheted because the
// gate asked: ground gained and not held is ground given back.
//
// 8571 -> 8570 on 2026-11-16. Routing the chart price formatters through
// `displayMoney` removed an implicitly-typed expression in
// `FinancialChart.tsx`. Ratcheted because the gate asked.
//
// 8570 -> 8569 on 2026-11-16. Converting the remaining route-level pages and
// tabs in `DashboardPage.tsx` to `lazy()` removed an implicitly-typed
// expression along with a static import. Ratcheted because the gate asked.
//
// 8569 -> 8568 on 2026-11-16. Replacing `(supabase.rpc as any)` in
// `useObjectSearch.ts` with the typed `callGlobalSearch` helper removed
// another one. Ratcheted because the gate asked.
//
// 8568 -> 8563 on the charting stack (#338) and 8568 -> 8562 on the
// decision-integrity stack (#344), independently, which is the one conflict
// this release had. Both are CEILINGS, so neither branch's number is right
// for the combination: the two sets of removals overlap unpredictably and the
// only honest value is the one measured against the merged tree.
//
// Measured on the merged tree: 8567. That is BELOW main's own committed
// ceiling of 8568, so this release still tightens the gate. It is above both
// branch numbers because each was measured against a tree the other had not
// touched, and the additions and removals do not cancel.
//
// Composition against main's ACTUAL count of 8562 (not its ceiling), by file:
//   +4  src/legal/acceptance.ts                             new, #351/#352
//   +3  src/lib/charting/__tests__/plot-model.test.ts        new, #338
//   +2  src/pages/DecisionAccountabilityPage.tsx             #344
//   +2  src/components/charting/workspace/OhlcReadout.tsx    new, #338
//   +1  .../workspace/__tests__/instrument-header-dense      new, #338
//   -1  src/contexts/OrganizationContext.tsx
//   -3  src/components/charting/engine/renderer.ts
//   -3  src/components/charting/engine/SubPanelRenderer.ts
//
// Net +5. Recorded as a follow-up rather than fixed here: five errors across
// four unrelated features is a separate reviewable change, and the release
// still lands under the ceiling main is currently enforcing.
//
// ── Tightened to 8566 on the INTEGRATED base, 2026-12-01 ──────────────────
//
// The evening brief asked for 8564. That was the count on #385's branch
// ALONE. Merging #384 (165c82c2) and #386 (3e8e8e98) alongside it brought the
// repo-wide total to 8566, so 8564 would have redded the build on the very
// commit it was meant to hold -- the same "neither branch's number is right
// for the combination" trap recorded above, one release later.
//
// Measured here, on ff793d4c:
//   NODE_OPTIONS=--max-old-space-size=8192 npm run guard:types
//   -> repo-wide errors: 8566  (ceiling 8567)   card-surface errors: 0
//
// 8566 holds the one error of ground the merge actually gained and nothing it
// did not. It obscures nothing: the gate prints the live count on every run,
// and card-surface errors are counted separately and must stay at zero.
//
// ── Then 8554, with F-003b, 2026-12-01 ────────────────────────────────────
//
// F-003b's change to `bulkPromoteFromSimulation` replaced a pile of property
// reads off rows typed `never` with ONE row cast (`VariantRow`) -- the house
// style that function already used inline for `variant.asset`. That removed
// 12 errors as a side effect of the fix, not as a campaign:
//
//   NODE_OPTIONS=--max-old-space-size=8192 npm run guard:types
//   -> repo-wide errors: 8554  (ceiling 8566)   card-surface errors: 0
//
// Held at the measured figure so the ground is not quietly given back.
//
// 8496 as of the valuation-consumer correction: routing the three Portfolio
// tabs and the three trade-idea surfaces through `buildBook` deleted 36 errors
// outright, because the inline `parseFloat(h.price)` arithmetic was operating
// on `any` row shapes and the canonical `Position` is typed. A ratchet that
// keeps the old number would bank the win and then allow it to be spent.
//
// 8494 after binding Trade Lab's `baseline_total_value`. Those two errors were
// not stylistic: `TS2304: Cannot find name 'totalValue'` at SimulationPage
// 1050 and 3135 meant BOTH `simulations` insert paths threw a ReferenceError
// before the insert was issued, in a build that is live in production. A
// ceiling of 8496 is exactly how a feature-killing defect hid for six days --
// the error was reported on every run and counted as backlog. Lowering the
// ceiling is what stops either reference coming back, so this is the gate for
// that fix; it is not bookkeeping.
//
// 8493 after importing `X` into QuickThoughtDetailPanel. Same defect class,
// found the same way, and worse placed: the unbound reference was inside the
// `if (!thought)` not-found branch, so the ONE path whose job is to fail
// gracefully was the path that threw. A user opening a deleted Quick Thought,
// or one their RLS cannot see, got a React crash instead of the words "Quick
// thought not found".
//
// This gates the type error, not the render. The render is not covered by a
// test -- there is no test file for this component and mocking supabase,
// useAuth and react-query to prove one import would be disproportionate. The
// honest claim is narrow: this ceiling stops the reference coming back.
// 2026-12-09: 8493 -> 8463 -> 8418, closing the runtime-critical backlog.
//
// RUNTIME-CRITICAL DIAGNOSTICS ARE NOW ZERO: 48 -> 0. Every TS2304 and
// TS2552 in the app project is gone, and TS2448/TS2454/TS2663/TS2693 were
// already at zero. That set is the one that denotes an identifier the
// runtime cannot resolve, so it is the set most likely to be a crash.
//
// Note what this ceiling can and cannot do about keeping it there. It is an
// AGGREGATE: a new unbound identifier can be introduced while two unrelated
// errors elsewhere are removed, and the total still falls. That is exactly
// the hole `guard:types:new` exists to close, by comparing against a
// per-diagnostic baseline and refusing to baseline a runtime-critical code
// at all. Now that the count is zero, that refusal costs nothing.
// 2026-12-09, later: 8418 -> 8416. The last two TS2540s, both the same root
// cause -- `useRef<T>(null)` is React's DOM-ref overload and returns a
// read-only `current`. Fixed at the declaration by including null in the type
// parameter, which selects the mutable overload. No cast, no suppression.
//
// Readonly-assignment diagnostics are now ZERO repo-wide, and none of them
// were ever in the test clock shim: that concern is closed by measurement.
//
// 2026-12-09, later still: 8416 -> 8412. Moving the holdings snapshot write
// out of `useHoldingsUpload` into its own service took six diagnostics with
// it and brought two back under the new filename -- the SAME two, because
// every Supabase write in this repo carries `TS2769: No overload matches this
// call`. The cause is not the call sites: `src/types/database.ts` is inert.
// `createClient<Database>` resolves the schema generic to `never`, so a table
// the file DOES declare -- `notifications`, `coverage` -- is typed exactly as
// badly as one it never mentions. 425 TS2769 diagnostics, about 5% of this
// ceiling, and no Supabase write in the application is type-checked at all.
// Recorded here rather than worked around, because the fix belongs in its own
// change where the effect can be measured.
// Lowered 8412 -> 8406 on 2026-12-09: declaring OpsSnapshotRow at the two Ops
// query boundaries, instead of letting the inert schema type those rows as
// `never`, paid down six. A ratchet only earns the name if it is actually
// tightened when debt is paid, so it is tightened here.
// Lowered 8406 -> 8389 on 2026-12-10: deleting src/hooks/useChartData.ts, 568
// lines with zero importers, removed exactly its 17 baseline diagnostics.
// Same argument as above, and the arithmetic is the check: the drop matching
// the file's own fingerprint count is what shows nothing ELSE moved.
// Lowered 8389 -> 8366 on 2026-12-10: deleting RelatedAssets.tsx and
// useWorkflowQueries.ts, both also zero-importer, paid down 23 more.
// Lowered 8366 -> 8318 on 2026-12-10: deleting src/pages/WorkflowsPage_backup.tsx,
// 753 lines, zero importers, exporting a SECOND `WorkflowsPage` that shadowed
// the real one sitting next to it. 48 diagnostics, and the measured drop was
// exactly 48 -- the arithmetic agreeing is what shows nothing else moved.
// Lowered 8318 -> 8253 on 2026-12-10: deleting ClientOnboardingWizard.tsx,
// 1,356 lines, unreachable from the app, and carrying a one-click
// no-confirmation delete of EVERY active portfolio's holdings history. 65
// diagnostics, measured drop exactly 65. The safety argument, not the count,
// is why that one went first.
// Lowered 8253 -> 8251 on 2026-12-10, and this one is worth reading because it
// is the first time the inert-schema cascade was paid down rather than noted.
// The content-source write moved into `src/lib/lists/column-content-source-write.ts`,
// which declares the three statements it sends instead of accepting what
// `createClient<Database>` infers. The payload is now actually checked -- a
// misspelled column stops compiling -- and the TS2769 plus TS2345 that the
// call site used to carry are gone, along with an unused `useAuth()` binding.
// One documented `as unknown as` at the seam, no `any`. The same move would
// work at the other write sites; see the note above for why that belongs in
// its own change.
// Lowered 8251 -> 8233 on 2026-12-11 by deleting 31 of the 32 unreached files
// in `src/components/dashboard/`, superseded by `components/dashboard-next`.
// Founder queue item 19's cluster table predicted 19 diagnostics; the measured
// drop is 20. The measured number is the one recorded here.
//
// The 32nd file, `ExecutionSnapshotCard.tsx`, is KEPT and the reason is worth
// reading, because it is the trap in deleting from an unreached list. It is
// unreached, but four OTHER unreached modules import `ExecutionStats` and
// `computeExecutionStats` from it. tsc checks every file in the program whether
// the app reaches it or not, so deleting it alone produced six new TS2307s --
// the aggregate went DOWN while new diagnostics appeared, which is precisely
// the shape `guard:types:new` exists to catch, and it caught it. Deleting the
// four importers as well would reach `useCockpitFeed`, which six live test
// files `vi.mock`, so that closure is a separate change rather than a bigger
// version of this one.
//
// Lowered 8233 -> 8183 on 2026-12-11 by deleting six unreachable files from
// `src/components/charts/`: AdvancedChart, FinancialChart, InteractiveChart,
// the barrel `index.ts`, and `utils/chartUtils` + `utils/indicators`, which
// only the first three imported. 3,048 lines, 50 diagnostics.
//
// The import closure here had three traps, and a plain static-import grep
// would have walked into all of them:
//
//   1. `SimpleChart` looks unreferenced and is NOT. `SmartInputRenderer.tsx`
//      reaches it through `import('../charts/SimpleChart')`, a dynamic import.
//   2. `utils/dataAdapter` and `types.ts` are imported from OUTSIDE the
//      directory, by `rich-text-editor/extensions/chart/ChartView.tsx`. They
//      stay even though the barrel that also exported them is gone.
//   3. `AdvancedChart` and `FinancialChart` appear in `market-data/polling.ts`
//      and `table/AssetDetailCarousel.tsx` -- in COMMENTS, as provenance for a
//      measurement and as a note about why a chart was written inline. A
//      filename match is not an import.
//
// `ChartScrubSurface` and `PriceChart` have real importers and stay.
//
// Lowered 8183 -> 8179 on 2026-12-11 by putting the statement contracts behind
// one reusable module, `src/lib/supabase-typed.ts`, and adopting it at the
// `accepted_trades` writer -- one insert and three updates on the SOLE
// canonical commit system -- plus the content-source module that first proved
// the method.
//
// Four diagnostics is a small number and the count is not the point. The point
// is that those payloads are now CHECKED: a deliberate `notional_valeu` typo
// in the insert produced
//
//   TS2353: Object literal may only specify known properties, and
//           'notional_valeu' does not exist in type 'AcceptedTradeRow'
//
// on a run where the aggregate total FELL, 8253 -> 8189. An aggregate ceiling
// would have passed that; `guard:types:new` named it. Before this change a
// misspelled column in the committed-trade insert compiled, shipped, and
// silently dropped a financial field with no error anywhere.
//
// Two things went wrong on the way and are worth not repeating:
//
//   1. `npm exec -- tsc --noEmit -p tsconfig.app.json` reported ZERO errors
//      against a repository holding 8,183 of them. It produced no output at
//      all, so three "clean" verifications in a row were vacuous and only the
//      injected typo revealed it. Use `guard:types:new`, which has a
//      source-file floor and fails closed.
//   2. Constraining the contract's generic to `Record<string, object>` does
//      not work: an interface does not satisfy it, because TypeScript gives an
//      implicit index signature to type aliases and not to interfaces. Six
//      TS2344s, again on a run where the total fell.
//
// Lowered again, 8179 -> 8155 on 2026-12-11, by adopting the same contract in
// `trade-idea-service.ts` -- "THE ONLY WAY to mutate trade ideas", 23 writes
// across five tables -- at its eight inserts, the two lab reads the inserts
// assign into, and the `revisit_at` update whose `as never` cast is now gone.
//
// Most of that 24 is not this file. Giving `PostgrestResult` its real shape --
// a discriminated union, so `if (error) throw` narrows `data` to non-null --
// paid down 19 diagnostics across every module that had already adopted the
// contract. The two-independently-nullable-fields version forced a `!` or a
// redundant null check at each call site, which is how a contract stops
// checking anything.
//
// Proven non-vacuous again, on this file: a `propsed_weight` typo in the
// pair-leg insert produced TS2345 naming `TradeQueueItemRow`, on a run whose
// total was 8156 -- 97 BELOW the 8253 baseline. The ceiling below would have
// passed it. `guard:types:new` is the gate that catches this class; the
// ceiling only stops the total drifting back up.
// 8155 -> 8026. All 129 came out of `src/lib/services/simulation-share-service.ts`,
// which was the single densest cluster left: 807 lines holding 1.6% of the
// repository's whole type debt, 120 of them TS2339 "property does not exist on
// type 'never'". Adopting the typed contract with eight row interfaces
// transcribed from `information_schema` on 2026-12-11 cleared every one.
//
// Two things that change came OUT of that work rather than going into it:
//
//   - `insert` now takes `Partial<Row>` instead of `Row`. `Row` describes what
//     comes back, where `id`/`created_at` are always present, so it cannot
//     also describe a payload that omits them. The trade is stated in
//     `supabase-typed.ts` and its test case was INVERTED rather than deleted:
//     a missing NOT NULL column is now a runtime 23502, while an unknown
//     column on a fresh literal -- the check that found `seed-pilot-data`
//     writing a column `simulation_trades` does not have -- still fires.
//   - `Filter` gained `not`, `or`, `contains` and `overlaps`, which the
//     contract simply lacked.
//
// One real defect fell out: `.eq('portfolio_id', (await ...).data?.portfolio_id)`
// passed `string | undefined`, so a failed inner read sent
// `portfolio_id=eq.undefined`. A client typed as `never` can never surface
// that.
const MAX_REPO_ERRORS = 8026

/**
 * A floor on real source files, now that they are counted as source files.
 *
 * 3,131 today. This is deliberately NOT tight: it is here to catch a program
 * that was never built, and the reproduction above proves it cannot catch an
 * aborted compile on its own — the file count moved by one. Tightening it
 * toward 3,131 would buy nothing and would break every time a dependency
 * changes how many `.d.ts` files it ships.
 */
const MIN_FILES = 2200

/**
 * tsc's documented completion codes.
 *
 * 0 Success, 1 DiagnosticsPresent_OutputsSkipped, 2
 * DiagnosticsPresent_OutputsGenerated. This repo's accepted baseline exits 2.
 * 3 (InvalidProject) and 4 (ProjectReferenceCycle) are NOT completions, and
 * anything else is a crash.
 */
const TSC_COMPLETION_CODES = [0, 1, 2]

/** Generous, because a cold full check of this repo takes minutes. */
const TIMEOUT_MS = Number(process.env.GUARD_TYPES_TIMEOUT_MS ?? 20 * 60 * 1000)

/**
 * One compile, not two.
 *
 * This ran `--listFilesOnly` for the proof-of-work count and then a second full
 * check for the diagnostics. `--listFiles` emits both from one pass. Measured
 * at 102s for the pair and 96s for the one — the saving is modest, because the
 * checking is what costs and the listing is nearly free, but a redundant full
 * compile is still a redundant full compile.
 *
 * ── --fast ────────────────────────────────────────────────────────────────
 *
 * With `--fast` the compile is incremental against a build-info file cached
 * under node_modules. Cold that is the same ~96s; warm it is ~10s, which is the
 * difference between a type check you run while iterating and one you skip.
 *
 * Deliberately opt-in, and deliberately NOT what `guard:types` uses. A gate
 * should do the same work every time regardless of what happens to be cached,
 * and in CI there is no cache to hit. `guard:quick` opts in; the gate does not.
 */
const FAST = process.argv.includes('--fast')
const args = ['tsc', '-p', 'tsconfig.app.json', '--noEmit', '--listFiles']
if (FAST) {
  args.push('--incremental', '--tsBuildInfoFile', 'node_modules/.cache/tsc-cards.tsbuildinfo')
}

/**
 * The exit code is kept.
 *
 * The previous version was `try { execFileSync } catch (e) { return e.stdout }`,
 * which discards the status, the signal and any spawn failure. A tsc that was
 * killed, crashed, overflowed maxBuffer, or never started at all came back from
 * that catch looking exactly like a tsc that finished with findings.
 */
const child = spawnSync('npx', args, {
  encoding: 'utf8',
  maxBuffer: 256 * 1024 * 1024,
  shell: process.platform === 'win32',
  timeout: TIMEOUT_MS,
})

requireCompleted(
  classifyChildOutcome({
    status: child.status,
    signal: child.signal,
    error: child.error,
    stderr: child.stderr,
    allowedExitCodes: TSC_COMPLETION_CODES,
    label: 'tsc',
  }),
  [`command: npx ${args.join(' ')}`, `timeout: ${TIMEOUT_MS}ms`],
)

const report = parseTscOutput(child.stdout)

console.log(`tsc exit status: ${child.status}`)
console.log(`source files loaded by tsc: ${report.files.length}${FAST ? ' (incremental)' : ''}`)
console.log(`diagnostics: ${report.diagnostics.length} (+${report.continuations} elaboration lines)`)

const incomplete = assessTscCompletion(report, { minFiles: MIN_FILES })
if (incomplete.length) {
  console.error('FAIL: tsc did not complete a type-check of this repository.')
  incomplete.forEach((p) => console.error('  ' + p))
  console.error('')
  console.error('Nothing below this point can be trusted: a compile that aborts before')
  console.error('semantic analysis reports NO type errors, on the card surface or anywhere.')
  process.exit(1)
}

const scoped = scopeDiagnostics(report.diagnostics, PATHS)

const repoErrors = report.diagnostics.length

console.log(`repo-wide errors: ${repoErrors}  (ceiling ${MAX_REPO_ERRORS})`)
console.log(`card-surface errors: ${scoped.length}`)

if (scoped.length > MAX_ERRORS) {
  console.error(`FAIL: ${scoped.length} type errors on the card surface, ceiling is ${MAX_ERRORS}:`)
  scoped.slice(0, 40).forEach((d) => console.error('  ' + d.raw))
  process.exit(1)
}

if (repoErrors > MAX_REPO_ERRORS) {
  console.error('')
  console.error(`FAIL: repo-wide type errors rose to ${repoErrors}, ceiling is ${MAX_REPO_ERRORS}.`)
  console.error('')
  console.error(`This gate does not ask you to fix the ${MAX_REPO_ERRORS} that were already`)
  console.error('here. It asks that your change not add to them. To see only what you')
  console.error('touched:')
  console.error('')
  console.error('    npm run typecheck')
  console.error('')
  console.error('If the new errors are genuinely pre-existing and merely newly VISIBLE —')
  console.error('a file that now gets loaded because something started importing it —')
  console.error(`say so in the commit and raise MAX_REPO_ERRORS in ${'scripts/typecheck-cards.mjs'}.`)
  console.error('Raising it silently is how this number got to five figures in the first')
  console.error('place.')
  process.exit(1)
}

if (repoErrors < MAX_REPO_ERRORS) {
  /*
    Slack is reported, never auto-applied. A ratchet that lowers itself has no
    committed record of what the number was or why it moved, and the next
    person cannot tell a real repair from a compile that checked less.
  */
  console.log('')
  console.log(`NOTE: ${MAX_REPO_ERRORS - repoErrors} fewer repo-wide errors than the ceiling.`)
  console.log(`      Lower MAX_REPO_ERRORS to ${repoErrors} in scripts/typecheck-cards.mjs`)
  console.log('      so the ground gained is held.')
}

console.log('PASS')
