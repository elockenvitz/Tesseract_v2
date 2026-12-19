/**
 * The registered scope of `guard:unit`, and the assertions that keep it real.
 *
 * ── Why the directory list is code now ────────────────────────────────────
 *
 * It used to live in package.json:
 *
 *     "guard:unit": "vitest run --project unit src/lib/org-scope src/lib/ideas ..."
 *
 * Those trailing paths are not directory scopes. Vitest treats positional
 * arguments as SUBSTRING FILTERS over test-file paths, and it only errors when
 * the whole filter set matches nothing. Demonstrated on this repository:
 *
 *     vitest run --project unit src/lib/brand src/lib/definitely-not-here
 *     -> 2 passed (2), exit 0
 *
 * The second filter matched no file, and nothing said so. Rename a directory,
 * move its tests, or land a glob change, and that directory's tests silently
 * stop running while the guard keeps printing a green summary.
 *
 * ── The second way a directory disappears ─────────────────────────────────
 *
 * Asserting the registered directories are still populated only protects the
 * ones somebody remembered to register. It says nothing about a test directory
 * that was never registered in the first place, and that is the commoner case:
 * a lane adds `src/pages/__tests__`, the gate does not know the path exists,
 * and 100% of that directory's coverage is missing from the gate on the day it
 * lands. Nothing anywhere reports a number that moved.
 *
 * That happened between this lane's baseline and current main:
 * `src/pages/__tests__/dashboard-mobile-route.test.tsx` arrived on main and no
 * guard ran it. Three unmerged lanes were each independently adding paths to
 * the package.json filter list to work around the same gap.
 *
 * So every test file on disk must now be classified, and there are only two
 * legitimate answers:
 *
 *   GATED_DIRS     run by this gate; a failure here blocks
 *   DEFERRED_DIRS  known to exist, deliberately outside the gate
 *
 * A test file under neither FAILS the guard by name. `guard:unit` is a
 * deliberate subset of the suite — CI's `Unit tests` job runs the whole `unit`
 * project — so the deferred list is not a backlog to burn down. It is the
 * difference between "we decided not to gate this" and "we never noticed it".
 */
import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

/**
 * Directories whose unit tests gate a merge.
 *
 * Matched as SUBTREES: everything below the path is gated. Add a directory
 * here when its tests are load bearing enough that a guard run should refuse
 * to pass without them.
 */
export const GATED_DIRS = [
  'src/lib/org-scope',
  'src/lib/ideas',
  // Which securities a user may add to the global master, and what the
  // dropdown offers when nothing local matched. Gated because both failure
  // modes are silent: a client looser than the function promises a
  // registration the server then refuses with a raw Postgres error, and an
  // offer made while the local search is still in flight creates a SECOND row
  // for a security that was about to appear. Neither throws.
  'src/lib/asset-discovery',
  // The pin between the `src` and Deno copies of the valuation rule. Gated
  // because the failure is exactly what it already did once: the two copies
  // agreed on the arithmetic, diverged on WHICH ROWS the arithmetic ran over,
  // and the asset header and ACT AI published different numbers for the same
  // asset. Nothing threw, both surfaces looked confident, and the comment
  // claiming a mirror test existed was itself false for two releases.
  'src/lib/valuation',
  // Recovery from a deploy that landed under an open tab. Gated because both
  // directions fail badly and neither throws: recognising too little leaves a
  // red "unexpected error" screen in front of a PM mid-session every time we
  // ship, and recognising too much reloads the app on an ordinary dropped
  // request, hiding a real bug behind a refresh. The reload guard is the
  // sharper one -- if it ever stops being one-shot, the result is a refresh
  // loop in front of a customer, which is worse than the crash it replaces.
  'src/lib/app',
  // What All Assets shows by default. Gated because both of its properties
  // fail INVISIBLY and in opposite directions: a column with no cell renderer
  // looks like a field the firm holds no data for, and a preset with no
  // version cannot reach anyone who already has saved column state while
  // looking perfectly correct to anyone testing with a cleared browser. The
  // second one is how a default column change shipped to nobody.
  'src/lib/assets',
  // The same feature's rendered half. Gated because its load-bearing
  // property is a negative one: the component is mounted INSIDE the Trade
  // Idea form, so a control that submits, or an Enter key that bubbles,
  // posts a half-filled idea and loses everything the user typed. Nothing
  // throws when that regresses.
  'src/components/assets',
  // The outcome-eligibility rule: whether an investment outcome may be
  // recorded at all. Gated because getting it wrong either fabricates
  // decisions that never happened or blocks real ones, and neither failure
  // mode shows up as a crash.
  'src/lib/decisions',
  // What a recommendation said when it was submitted. Gated because the
  // failure is silent and backwards-looking: a broken freeze does not throw
  // or render wrong today, it quietly re-narrates past decisions in today's
  // words the next time somebody edits an idea.
  'src/lib/recommendations',
  // Where "Resume work" goes. Gated because the failure is silent by
  // construction: a CTA pointed at a route nothing consumes navigates
  // somewhere plausible and opens nothing, which is exactly what the first
  // version of it did.
  'src/lib/navigation',
  'src/lib/ops',
  'src/lib/guards',
  // The research-editing safety net: the audience picker, the inline editor
  // and the unsaved-work guard. Gated because every failure here is silent —
  // an audience that stages but never saves, or a nav gesture that drops an
  // edit, looks exactly like success.
  'src/components/contributions',
  // Audience reachability: who a group actually reaches, now that membership
  // is inherited. An understated count makes an author share more narrowly
  // than they meant; an overstated one, more widely. Neither throws.
  'src/lib/contributions',
  // Whose move it is. Mislabelling a decision request sends an analyst after
  // something the server will refuse, or leaves a PM unaware a book is waiting
  // on them — and both read as a quiet UI, not as an error.
  'src/lib/asset-work',
  'src/components/asset/work',
  // Which mode renders which destination. A sub-page that maps to no mode,
  // or a mode that lands on a destination another mode renders, is a nav
  // button that appears to do nothing — and the three Work sub-pages share
  // one surface, so a missing anchor is a section nobody can reach.
  'src/lib/asset-workspace',
  // The Theme page's counterpart of the above, plus the migration off its six
  // old tabs. Gated for the migration: it only ever runs for a reader
  // returning to a tab a previous build saved, which is the one path nobody
  // exercises by hand, and a section that maps to no mode lands them on a
  // blank page with no error anywhere.
  'src/lib/theme-workspace',
  // The Theme page's research body: the audience wiring, and the gates that
  // hold a theme field card identical to an asset field card. Gated, not
  // deferred, because its two failure modes are both silent. An audience
  // that stages but never reaches `set_theme_contribution_audience` shows a
  // restriction the database does not have — the `a_pin_audience` trigger
  // RESTORES the old value and reports success. And "the theme card matches
  // the asset card" is a claim about two files at once, so it stops being
  // true when the ASSET side changes, with nothing on the theme side edited
  // to notice.
  'src/components/themes/research',
  // Stage-deadline identity: the conflict target, the workflow that carries
  // both the unique key and the row's organization, the tenant filter path and
  // the query keys. Gated because every failure here is silent — a conflict
  // target matching no index duplicates rows instead of replacing one and
  // fails the save with a code nobody reads; a read missing workflow_id
  // returns another workflow's deadline rather than an error; and a filter
  // naming a column the table does not have fails the read rather than
  // widening it, so nothing looks broken until a deadline will not save.
  'src/lib/deadlines',
  'src/hooks/ideas',
  'src/hooks/mobile',
  'src/lib/signals',
  'src/lib/mobile',
  'src/lib/brand',
  'src/lib/charts',
  'src/lib/security',
  'src/lib/services',
  'src/lib/coverage',
  // Moved up from DEFERRED_DIRS. Holds the wiring assertions for the
  // corporate-action safeguard; see the note at its old position below.
  'src/lib/portfolio/__tests__',
  /*
   * `src/lib/trade-lab` had test files but no `__tests__` directory -- its
   * suites sat beside their sources as `*.test.ts` -- so the directory came
   * into existence with the sizing price-validity gate and was neither gated
   * nor deferred. This is the lane that converts an approved weight into a
   * share count and a cash movement; its tests belong in the gate.
   */
  'src/lib/trade-lab',
  'src/components/coverage',
  'src/components/signals',
  'src/components/mobile',
  'src/components/ui',
  'src/components/charts',
  'src/components/feed',
  // Whether a control acts on one person or on the whole desk. The Defer
  // button used to do a personal snooze for most items and a SHARED
  // `revisit_at` write for trade ideas, under one label and with a silent
  // third outcome when the write was refused. Gated rather than deferred
  // because that is not a rendering bug: every failure mode here either
  // moves somebody else's queue without telling them or reports success for
  // a write the database declined, and neither throws.
  'src/components/attention',
  // Arrived on main after this lane's baseline, ungated. Two of the three
  // lanes queued behind main were adding it to the filter list by hand.
  'src/pages',
  /*
   * Gated on the feature lanes before scope moved into this file.
   *
   * Each of these was a hand-maintained entry in the old `guard:unit`
   * filter list on `fix/mobile-compatibility` or `feat/tile-engine-v2`.
   * Deferring them here would have quietly downgraded coverage those
   * lanes had already decided they wanted, which is the exact silent
   * disappearance this accounting exists to prevent — so they arrive
   * gated, and the two that main had listed as deferred move up.
   */
  'src/lib/tile-engine',
  /*
   * The standalone desktop Ideas lane, and the tab compatibility boundary that
   * retired the surface it replaced. Both arrived gated rather than deferred:
   * they are new, they hold the only assertions that Explore and Ideas resolve
   * to the same object and that a saved session still opens something, and an
   * unlisted directory is how a suite goes missing with no number moving.
   */
  'src/lib/desktop-ideas',
  'src/lib/tabs',
  // The pilot onboarding model: four steps, two of them marks and two of them
  // rows. It decides what a new pilot is shown, so it is gated on arrival.
  'src/lib/pilot',
  /*
   * The Lists surface: the collapsed watchlist line, the contextual expanded
   * workspace, the mobile row, and the per-list attention counts.
   *
   * Gated on arrival because every failure mode here is silent. The curated
   * column default already shipped once without reaching the screen — saved
   * state overrode it while the new ORDER made it look applied. The attention
   * counts are folded from org-wide scans, so a missing membership filter
   * reports the whole organisation's backlog on every card and reads as a busy
   * desk. And the expansion's modes claim things about a security ("No case
   * written yet") that are wrong rather than merely missing when the data has
   * not arrived.
   */
  'src/components/lists',
  'src/hooks/lists',
  // `work-state` decides what the Work column says. It is gated because the
  // failure is silent and was shipped once: a name awaiting a recommendation
  // reported "Thin evidence", so the loudest thing on the row was the least
  // important true thing about it.
  'src/lib/lists',
  // The local logo resolver. Gated rather than deferred because its failure
  // mode is the quiet kind: the acquisition parser already failed on all 25
  // securities at once while reporting nothing, and a resolver that silently
  // returns no logo renders a plausible-looking initials fallback instead of
  // an error. Listing it here is also what unblocks the deploy -- `guard:unit`
  // is the FIRST command in the Netlify build command, and it fails closed on
  // an unclassified directory, so this one unlisted directory would have
  // failed the consolidated staging build before Vite ever ran.
  'src/lib/logos',
  // `columnPersistence` — whether a curated default or a reader's saved layout
  // wins. See above: it failed silently once already.
  'src/components/table',
  // The current-org heal decides whether a durable tenant pointer may be
  // rewritten. Getting it wrong stranded two live workspaces in another org.
  'src/lib/org',
  // Which Templates sections a phone may open, and — as each type graduates
  // to real mobile authoring — that a phone writes what a desktop writes.
  'src/components/templates/__tests__',
  // The Investment Case PDF save payload. It holds the regression test for a
  // product decision that lives in an ABSENCE: mobile omits `section_config`
  // and `is_default` exactly as the desktop does. A decision recorded only by
  // a missing line is the kind the next person undoes while adding a field,
  // so the assertion that names both columns is gated rather than deferred.
  'src/lib/templates/__tests__',
  // The Excel reference grammar. `FieldMapping.cell` is one flat string with
  // the sheet embedded in it, so this grammar IS the contract between the
  // desktop grid and a phone that types the same reference. A drift here
  // points a mapping at the wrong sheet, which reads as a data problem.
  'src/lib/excel/__tests__',
  // How a committed trade's numbers are written — in particular that the
  // notional sign comes from the action, because `notional_value` is stored
  // unsigned. Getting that wrong shows a sale as money coming in, so it
  // arrives gated.
  'src/lib/trade-book/__tests__',
  // What a surface keeps while the reader is somewhere else: the per-scroller
  // offset memory, and how long an asset surface's query data is retained
  // after it unmounts. Both exist because leaving a tab and returning drew a
  // skeleton over content that was already fetched and put the reader back at
  // the top of a page they had read down. Gated on arrival, and gated rather
  // than deferred because the whole point is a value that LOOKS safe to
  // lower: `gcTime: 0` reads like caution and is what caused the reload.
  'src/lib/ui/__tests__',
  // Where a Projects row menu opens. The status, priority and tag menus are
  // `position: fixed` and were placed straight from the anchor's rect, so on a
  // phone a menu opened from a card low in the list ran off the bottom edge —
  // and a fixed element off-screen cannot be scrolled to, which made changing
  // a project's status from the list impossible rather than merely awkward.
  // Gated on arrival; it also holds the only assertion that desktop placement
  // is unmoved.
  'src/lib/projects',
  // The Projects phone layout. Source-level, because jsdom computes no widths
  // and so cannot see that five kanban columns across 390px are 58px each. It
  // holds the class decisions that fix is made of.
  'src/components/projects/__tests__',
  // The Process creation wizard's mobile layout. It arrived with the mobile
  // fringe lane and was left unlisted, which is precisely the silent
  // disappearance this accounting exists to catch — the guard caught it. It
  // holds the only assertions that the wizard's steps, footer and panes
  // survive a phone, so it arrives gated rather than deferred.
  'src/components/workflow/__tests__',
  /*
   * `src/test/__tests__` — the guard that stops a unit test reaching
   * production.
   *
   * Gated rather than deferred because it protects the ONE database. Its
   * failure mode is silent by construction: a suite that quietly regains
   * network access looks identical to one that never had it, right up until a
   * test writes a row. 38 requests carrying the fixture id `a1` reached
   * production's gateway this way between 2026-12-09 and 2026-12-10, and the
   * same gap admits an INSERT.
   */
  'src/test/__tests__',
  // The shared pilot banner shell — four surfaces now render through it.
  'src/components/pilot',
  'src/lib/notifications',
  'src/components/notifications',
  'src/lib/capture',
  'src/components/notes',
  'src/components/tabs',
  /*
   * `src/components/portfolio-v2/__tests__` — why the benchmark slot is blank.
   *
   * Gated rather than deferred because what it holds is a FINANCIAL honesty
   * case, not a layout one: the Portfolio lens printed "Benchmark · 0% priced"
   * for two books that have no benchmark on file at all, which reads as a
   * market-data failure that is not happening. The suite pins the two causes
   * to two different sentences, and pins the case that must NOT change -- a
   * real index, none of it priceable, still reads "0% priced".
   *
   * Losing it silently would let the absent case go back to borrowing the
   * unpriced case's words, which is the defect, so it belongs inside the gate.
   */
  'src/components/portfolio-v2/__tests__',
  /*
   * `src/components/portfolio/__tests__` — the corporate-action warning.
   *
   * Gated, not deferred, because this suite guards a FINANCIAL safeguard at
   * the only point where it becomes visible. The warning it covers exists
   * because the registry answer was computed correctly for weeks and reached
   * no screen: `registryOk` was produced and nothing read it, so ROKU sat at
   * an undated $68.50 for 35 days after Fox acquired it.
   *
   * The specific failure these tests exist to catch is "unknown" rendering as
   * "clear". A failed registry read produces an EMPTY set of affected
   * symbols, and an empty set looks exactly like good news. A model test
   * alone cannot catch that, because the model was already right; the defect
   * was that nothing rendered it. So these assertions are on the DOM.
   *
   * Losing it silently would let an unreachable registry go back to looking
   * like a clean book, which is the defect itself.
   */
  'src/components/portfolio/__tests__',
  /*
   * `src/components/common` — the shared company mark.
   *
   * Gated rather than deferred because the suite's load-bearing case is a
   * NEGATIVE: that no application caller passes a logo URL. There is no
   * licensed company-logo source, so the first caller to add one needs that
   * assertion to fail in front of a reviewer, not to go unrun.
   */
  'src/components/common',
  /*
   * The Asset page's own surfaces: the Snapshot, the Decision Memory summary
   * and Our View.
   *
   * Arrived across increments 2B–2E and were left unlisted the whole way —
   * exactly the silent disappearance this accounting exists to catch, and the
   * guard caught it rather than a person. Gated rather than deferred because
   * every failure mode here is a claim about the firm's own record: that a
   * failed read is not an empty history, that an execution nobody observed is
   * not reported as observed, and that one analyst's opinion is not rendered
   * as the firm's position.
   */
  'src/components/asset/__tests__',
  /*
   * The entry orientation: the band the Dashboard's work pane opens with when
   * the reader pressed an event rather than a name.
   *
   * Gated, although its sibling `src/components/asset-v2` is deferred. That
   * entry covers the co-located suite for a surface that was parked as a
   * PAGE; this directory covers the composition that ships in the pane
   * beside the Dashboard feed, and its failure modes are claims about the
   * firm's record of the same kind as the directory above: a target event
   * stated without the mark it was measured against, a reading implied to be
   * today when it is a week old, a target reported as current after the
   * ladder was edited, or one organisation's event drawn over another's data.
   */
  'src/components/asset-v2/__tests__',
  /*
   * The AI presentation layer: the prose renderer, the research trail, the
   * message shell and the three non-answer states.
   *
   * Gated because every failure mode here is a false claim about evidence. A
   * failed lookup that renders like an empty one tells a reader the firm holds
   * no research on a name when the query fell over. A level toned as a change
   * asserts a direction the model never stated. A truncated answer with no
   * marker reads as a complete one. None of those crash, and all three are
   * claims about the firm's own record, which is the same reason
   * `src/components/asset/__tests__` is gated above.
   */
  'src/components/ai/__tests__',
  /*
   * The Research layout surfaces: Supporting Research, the layout status
   * chip and the section controls inside arrange mode.
   *
   * Left unlisted since Supporting Research arrived, which is the silent
   * disappearance this accounting exists to catch — the guard caught it
   * rather than a person. Gated rather than deferred because every
   * failure here is a wrong claim about the reader's own page: that it
   * is following a template it is actually overriding, or that a rename
   * survived a change it did not.
   */
  'src/components/research/__tests__',
  'src/components/layout',  'src/hooks/__tests__',
  /* `src/hooks/ai/__tests__` is its own entry because `src/hooks/__tests__`
     does not contain it: these are substring filters over paths, not a
     recursive walk. */
  'src/hooks/ai/__tests__',
  'src/components/communication',
  /*
   * How stored research is RENDERED, and the promoted draft that reaches the
   * capture form.
   *
   * Both gated because both fail by being plausible. The prose renderer's
   * safety property is that no element is ever created from markup in a
   * stored note, which is a property a reader cannot see holding; its
   * absence looks like ordinary text until the day a note contains a tag.
   * The capture form's is that a promotion arrives with its words AND its
   * provenance, and a draft that lands with neither is an empty form the
   * reader can still type into -- indistinguishable from working.
   */
  'src/components/smart-input/__tests__',
  'src/components/thoughts/__tests__',

  /*
   * Gated on the lanes that introduced them.
   *
   * `src/lib/auth` came in with the mobile lane's session-event work and
   * `src/lib/market-data` is the data lane's read seam. Both were entries
   * in those branches' old `guard:unit` filter lists, so they arrive gated
   * rather than deferred — the filter list is gone, not the decision it
   * carried.
   */
  'src/lib/auth',
  'src/lib/market-data',

  /*
   * Arrived during backlog closure, gated on arrival.
   *
   * `src/lib/ai` is the AI System V2 action vocabulary, response policy,
   * envelope, context selector, history budget and stream protocol. Its
   * prompt-drift test is the only thing holding the edge function's copy of
   * the prompt to the client's, so an ungated run of it is worth less than
   * no run at all — the drift would land silently.
   *
   * `src/lib/onboarding` is the activation definition. It has no caller yet,
   * which is exactly why it is gated: an unwired module with green tests is
   * the one that rots without anyone noticing.
   *
   * Both were caught by this guard's own unclassified-scope check rather
   * than by anyone remembering to add them.
   */
  'src/lib/ai',
  'src/lib/onboarding',

  /*
   * `src/lib/text` is the rich-text flattener, and it is gated because its
   * suite is half behaviour and half a source-wiring check over nine other
   * components. Those two halves only mean something together: the flattener
   * can be correct while a surface still interpolates a stored field raw,
   * which is the defect that put `**Bear case**` in front of readers.
   *
   * It arrived with that fix and was caught by this guard's own
   * unclassified-scope check, not by anyone remembering to add it -- which
   * is the third time that check has earned its place.
   */
  'src/lib/text',

  /*
   * `src/lib/messaging` is the read seam the direct-messaging panel uses.
   * Gated rather than deferred because what its tests assert is the NUMBER of
   * queries each read makes, and that is the whole reason the code was moved
   * out of the component: a regression there is invisible in review and shows
   * up only as database load.
   *
   * The header's unread-badge half of this seam is NOT in this release; it
   * needs an unapplied `has_unread_direct_messages` migration. When that lands
   * its module joins this same directory and is gated by this entry already.
   */
  'src/lib/messaging',

  /*
   * The mobile pilot surfaces: Outcomes, the Trade Book / Decision Inbox, and
   * the ops layout. Their tests landed with the pilot lane and were caught
   * here as unclassified; the pilot runs on these screens, so they are gated.
   */
  'src/components/outcomes/__tests__',
  'src/components/trading/__tests__',
  'src/components/ops/__tests__',
  /*
   * The auth shell. `AuthLayout` is what dismisses the full-viewport boot
   * loader, and three of the six pages using it never did — so a pilot user
   * clicking their password-recovery link reached a correctly-rendered "Set
   * your new password" form and saw "Loading…" over it indefinitely, with the
   * recovery token already spent. Fast, deterministic, and guarding a path
   * that locks a user out of their own account. Gated on arrival.
   */
  'src/components/auth/__tests__',
  /*
   * The chart workspace that a tab switch must not destroy, and the key that
   * keeps one account's selections away from the next. Gated because both
   * failures are silent: a broken store quietly resets the selected asset
   * (which is the bug it was written for), and a key that drops the principal
   * quietly shows the previous account's symbols to whoever signs in next.
   * Gated on arrival.
   */
  'src/lib/charting/__tests__',
  /*
   * The drawing palette's own contract: that every tool the engine can build
   * is offered, that no two claim a key, that a one-point tool's instruction
   * says click rather than drag, and that the inspector never attaches a
   * currency the chart surface was never given. Gated because all four fail
   * silently -- a tool that quietly stops being listed looks exactly like a
   * tool that was never built, which is the state this whole surface was
   * found in. Gated on arrival.
   */
  'src/components/charting/workspace/__tests__',

  /*
   * The canvas engine. Nothing here throws when it is wrong -- a scale
   * computed against the whole series instead of the visible window draws a
   * chart that is complete, correct in every value, and unreadable, which
   * is exactly how split-adjusted volume reached a user. A renderer defect
   * has no stack trace and no failing request; the only way it fails loudly
   * is a test that reads the geometry back. Gated on arrival.
   */
  'src/components/charting/engine/__tests__',
  // What a file type means, what a size reads as, and what the repository
  // refuses to store. Desktop and mobile both import these, so a drift here
  // is two surfaces disagreeing about the same file. Gated on arrival.
  'src/lib/files',
  // The Files surface's own tests live in src/pages/__tests__ (already gated
  // above), not beside the components — so `src/components/files` is
  // deliberately NOT listed. The accounting guard rejects a gated directory
  // with no test files in it, because vitest treats these as substring
  // filters and silently ignores one that matches nothing: the suite would
  // shrink and still report PASS.
  // Research's coverage-gap queue: the work queue a fresh account lands on.
  'src/components/research-v2/__tests__',
  // Today's coverage backfill: what a thin or new account's home shows.
  'src/components/today/__tests__',
  // Ideas' thin field: coverage prompts, and the pilot's seeded rows leaving
  // the lens at graduation.
  'src/components/ideas-v2/__tests__',
  // Which price a decision is measured against today: the rule Outcomes and
  // the Dashboard both read performance through.
  'src/lib/outcomes/__tests__',
  /*
   * The canonical current-price authority: which price the whole product
   * answers with, and whether it is fit for the purpose asking.
   *
   * Gated because the measured defect was one instrument showing four
   * different prices on one screen, with a judgment ("NVDA is larger than
   * its conviction") computed from one of them and stated flatly. A
   * regression here is not a display bug; it is a wrong number underneath a
   * financial decision, and nothing downstream can detect it.
   */
  'src/lib/pricing/__tests__',
  /*
   * When each Dashboard lens is allowed to assign its final geometry.
   *
   * Every lens turns a ranked list into tile SIZES by index, so a late input
   * that reorders the list resizes the whole gallery. These pin which inputs
   * each lens holds for, and that a failed scan is never reported as an empty
   * one. The lens directories themselves stay deferred; this is the rule they
   * share, and it is cheap and fast.
   */
  'src/components/desktop/__tests__',
  /*
   * The decision engine's own rules: which states Today treats as finished,
   * and the post-process rollups.
   *
   * Promoted from deferred because a terminal-state omission here is silent
   * and durable -- an approved idea kept asking to be decided, and the only
   * reason it never surfaced in production is that a different column happened
   * to catch it. Three files, 42 tests, ~2s.
   */
  'src/engine/decisionEngine/__tests__',
  /*
   * The Memory Spine's read rules. `thesis.reviewed` is the first fact the
   * product stores about a conclusion rather than an edit, and the rule it
   * feeds -- the attention clock runs from the later of written and confirmed,
   * while every displayed date stays the written one -- is exactly the kind
   * that decays silently if nothing watches it.
   */
  'src/lib/memory/__tests__',
  /*
   * Storage object identity. A signed URL carries a token that changes on
   * every signing, so using one as a cache key or an effect dependency turns
   * every refresh into a full re-download. That cost 782.693 MB of egress in
   * one day -- 86.1% of the project's total -- from a single 1.44 MB logo, and
   * nothing in the product looked wrong while it happened. These watch the
   * call counts, which is the only place the defect is visible.
   */
  'src/lib/storage/__tests__',
  /*
   * How a benchmark file is read. Moved up from deferred: `latestBenchmarkRows`
   * kept five read sites CORRECT when the table became a dated series, and
   * precisely because the numbers stayed right, nobody noticed those sites were
   * transferring all 33 dates to use one -- 2.46 MB to need 76 KB on the
   * largest book, growing by a date a day, and most of one day's PostgREST
   * egress. The assertions here are about row COUNTS, which is the only place
   * that defect is visible, so they gate.
   */
  'src/lib/holdings/__tests__',
  /*
   * `src/lib/pilot/__tests__` -- the seeded-portfolio share derivation.
   *
   * Gated because the defect it covers is invisible in the seeded data. The
   * old template hardcoded `{ NOW, shares: 1500, price: 815.70 }`, which is
   * internally exact against a $50M book -- and sits on a pre-split price the
   * split-adjusted cache then valued at one fifth. 33 such rows reached ~30
   * pilot organizations, each book looking entirely plausible on its own
   * terms. The assertion that matters is that a stale literal CANNOT move the
   * resulting weight, which nothing about the output reveals.
   */
  'src/lib/pilot/__tests__',
  /*
   * The Trade Lab simulation baseline's price basis. Gated because the defect
   * was invisible in the output and even looked self-consistent: the baseline
   * was built from `shares * carrying_price`, so Trade Lab reported MSFT at
   * 14.50% while the Portfolio page reported 16.74% -- and the rendered table
   * mixed the bases inside ONE row, showing `14.50%` beside `$44,744,114`,
   * which is 94,107 x the 475.46 market close. Weights still summed to 100%.
   * The assertion that matters is AGREEMENT with the canonical Portfolio
   * engine given the same marks, which no amount of looking at the numbers
   * reveals, since both engines agreeing on the WRONG basis was the prior
   * state. The baseline is also persisted into `simulations.baseline_holdings`.
   */
  'src/lib/trade-lab/__tests__',
  /*
   * The per-object view cursor. Its two properties -- only a real detail open
   * counts, and the prior value is readable before it moves -- are both
   * invisible when broken: the cursor still exists, it just stops meaning
   * "when did you last look".
   */
  'src/lib/attention-state/__tests__',
  /*
   * The feed candidate contract and its first producer. What it guards is
   * mostly absence -- no ranking, no layout, and an id the adapter passes
   * through untouched because it IS the dismissal key. All three fail
   * silently: the feed still works, it just stops remembering.
   */
  'src/lib/feed/__tests__',
  /*
   * Today's domain layer: tiering, adaptation, diversity, enrichment and the
   * time labels every tile reads from.
   *
   * It was deferred by history rather than by decision -- the commit that
   * classified every directory put everything not already gated on the
   * deferred list in one pass, and `src/lib/today` was simply ungated that
   * day. Since then Today became the Dashboard's home surface and its
   * component tests were gated, leaving the logic those components render
   * outside the gate. Matched as a subtree, so `src/lib/today/__tests__` comes
   * with it.
   */
  'src/lib/today',
  /*
   * The research layer: the layout resolver, the case state, field types and
   * spans, and now `subject.ts` -- the registry naming which tables an asset's
   * research page reads and which a theme's does.
   *
   * It was deferred by history, in the same pass that ungated `src/lib/today`:
   * everything not already gated went onto the deferred list that day. The
   * subject registry is what makes it worth revisiting, because its failure
   * mode is not a broken screen. A descriptor pointing a theme at an asset
   * table would read ANOTHER SUBJECT'S rows under the theme's policies, and
   * every query would keep succeeding. `subject.test.ts` is the only thing
   * that observes it, and a test that cannot fail the gate is decoration.
   *
   * Matched as a subtree, so `src/lib/research/__tests__` comes with it.
   * Verified before gating: 18 files / 525 tests pass, so this gates a green
   * directory rather than importing a known failure.
   */
  'src/lib/research',
  /*
   * The Dashboard-as-feed trial's own shell. Two things in it are worth
   * gating and neither announces a failure.
   *
   * `place` decides whether one reader's selected name is handed to the next
   * reader to sign in on the same browser -- signing out does not reload this
   * application, so an unkeyed store would do exactly that, and it would look
   * like a convenience working correctly.
   *
   * The lens and the work pane coming back after a tab switch are the other
   * half, and they are asserted across a real unmount, which is the event the
   * tab host actually performs.
   */
  'src/components/dashboard-next/__tests__',
  /*
   * The Ideas application's own shell: the way back out of the work pane,
   * the feed rail, and the Explore tile.
   *
   * Gated because the failures here are all navigational and all quiet -- an
   * exit that points away from the column it widens, a tile that resolves to
   * nothing, a rail that loses the reader's place. None of them throws.
   */
  'src/components/ideas-app/__tests__',
  /*
   * The legal publication and acceptance gates.
   *
   * Gated rather than deferred because both failure modes are silent and
   * neither is a crash:
   *
   *   - The publication gate decides whether draft legal text is served to
   *     the public. Opening it early publishes a policy naming a legal entity
   *     that does not exist, which is a false statement rather than a missing
   *     one.
   *   - The acceptance gate decides whether a consent record is written. Open
   *     it early and it manufactures an acceptance row for an unapproved
   *     draft, which is worse than having no record, because it looks like
   *     consent.
   *
   * The gates are environment flags, so a regression is a one-character edit
   * with no visible symptom in the app. `envFlag` reading `value === 'true'`
   * instead of `Boolean(value)` is the whole difference between closed and
   * open-whenever-anyone-sets-it-to-"false"; that case is asserted in
   * src/legal/__tests__/gates.test.ts.
   */
  'src/legal/__tests__',
  'src/components/legal/__tests__',

  /*
   * The landing page's request-access box.
   *
   * Gated because of one failure mode with no runtime signal at all: the host
   * records only the fields declared in `public/forms/access-request.html`, so
   * a field the dialog posts without declaring there is dropped on arrival
   * with a 200 response. The visitor is thanked, the data is gone, and nothing
   * logs anything. The parity test is the only place that mismatch can be
   * seen, and it cannot be reproduced by running the app, because the endpoint
   * does not exist outside a real deploy.
   */
  'src/components/landing/__tests__',

  /*
   * NOT GATED, on purpose, and worth recording why it was attempted.
   *
   *   'scripts/__tests__'
   *
   * That directory holds the tests OF THE GATES — including, since 2026-11-26,
   * the regression tests for the unconditional-policy guard's inventory
   * resolution. CI's required `Unit tests` job DOES collect them, through
   * `TOOLING_TESTS` in vitest.config.ts, so they are not decoration. What they
   * are not is part of `guard:unit`, the pre-push subset.
   *
   * Adding them here needs two changes this accounting will not accept
   * piecemeal: `TEST_FILE` matches only `.test.tsx?`, so the directory
   * resolves to zero files and is rejected as contributing nothing; and
   * `allTestFiles` walks `SOURCE_ROOT` ('src') alone, so any gated file
   * outside `src` makes the two scans disagree and the guard fails closed.
   * Both were tried and reverted — the second check is correct to refuse an
   * inconsistent scope, and rewiring the dual-root accounting is a change of
   * its own with the self-test to re-prove.
   */

  // The calendar connect kill switch. GATED rather than deferred, which is
  // unusual for a `src/components` directory, because the thing it protects
  // is not a rendering detail.
  //
  // `calendar-oauth-start` sets `redirect_uri` to
  // `calendar-oauth-callback`, and that deployment is being removed rather
  // than repaired. With the callback gone and the button live, a click
  // sends a user to Google, collects their consent, and returns them to a
  // 404 while holding a live authorization code. So the switch has to stay
  // off until the callback is back on the deploy allowlist, the fixed
  // version is shipped through CI, and 20261210120000 is applied.
  //
  // The suite asserts the guard sits BEFORE both side effects in
  // `handleConnect`, not merely that the button is hidden. Someone
  // "cleaning up an unused flag" is exactly how this regresses, and the
  // pre-push gate is where that should be caught rather than in review.
  'src/components/calendar',
]

/**
 * Test directories that exist and are deliberately not gated.
 *
 * Matched EXACTLY, never as a prefix, and that is the whole point. A broad
 * entry like `src/lib` would absorb every future `src/lib/<new>/__tests__`
 * into the deferred set without anyone deciding to, which is the silent
 * disappearance this list exists to prevent. So the entries are the precise
 * directories that hold the files, and a new one fails until it is classified.
 *
 * 75 files across 41 directories today. Being on this list is not a judgement
 * about the tests; CI runs the whole `unit` project regardless.
 */
export const DEFERRED_DIRS = [
  'src/components/asset-v2',
  'src/components/dashboard',
  /*
   * The entries above are matched EXACTLY, so `src/components/dashboard` does
   * not cover `src/components/dashboard/__tests__`. Both of the pairs below
   * were unclassified for that reason -- a subdirectory appearing beside an
   * already-deferred directory, which is precisely the case the exact match
   * is designed to surface rather than absorb. Deferred to match the sibling
   * each one sits beside; neither is a new judgement about the tests.
   */
  'src/components/dashboard/__tests__',
  'src/components/decisions-v2',
  'src/components/desktop',
  'src/components/ideas-v2',
  'src/components/organization/__tests__',
  'src/components/portfolio-v2',
  'src/components/research-v2',
  'src/components/thoughts',
  'src/components/today',
  'src/engine/decisionEngine',
  // `src/engine/decisionEngine/__tests__` moved UP to the gated list.
  'src/features/assets/actionLoop',
  'src/hooks',
  'src/hooks/workflow',
  'src/lib',
  'src/lib/__tests__',
  'src/lib/activity/__tests__',
  'src/lib/attention-feed/__tests__',
  'src/lib/attention-state',
  'src/lib/dashboard/__tests__',
  'src/lib/desktop-asset',
  'src/lib/desktop-asset/__tests__',
  'src/lib/desktop-decisions',
  // 'src/lib/desktop-ideas' moved UP to the gated list: the standalone Ideas
  // lane now holds the assertions that Explore and the feed resolve to the same
  // object, which is not a suite to leave outside the gate.
  'src/lib/desktop-portfolio',
  'src/lib/desktop-research',
  'src/lib/engagement',
  'src/lib/financial-data/__tests__',
  // 'src/lib/holdings/__tests__' moved UP to the gated list: it now holds the
  // row-count assertions that keep benchmark reads off the whole history.
  // 'src/lib/lists' moved UP as well: it now holds `work-state`, which decides
  // what the Work column says.
  'src/lib/permissions/__tests__',
  'src/lib/portfolio',
  // 'src/lib/portfolio/__tests__' moved UP to the gated list: it now holds the
  // assertions that keep the corporate-action safeguard CONNECTED. That
  // safeguard was built in four layers and joined at none of them, and the
  // break that hid longest was a narrowing function silently dropping
  // `unappliedEvents` -- which type-checks and reads as correct. A suite whose
  // failure mode is a safeguard quietly doing nothing does not belong outside
  // the gate. 6 files / 87 tests, green at the time of the move.
  // 'src/lib/research' and its `__tests__` moved UP to the gated list: the
  // subject registry's failure mode is reading another subject's rows with
  // every query still succeeding.
  'src/lib/storage',
  // 'src/lib/today' and its `__tests__` moved UP to the gated list.
  // 'src/lib/trade-lab' moved UP as well: it holds `normalize-sizing`, which
  // turns an approved weight into a share count and a cash movement, and the
  // price-validity gate that decides whether a price may do that at all.
]

/** Kept as the old name so nothing that imports it breaks. */
export const REGISTERED_DIRS = GATED_DIRS

/** Mirrors the `unit` project's include glob in vitest.config.ts. */
const TEST_FILE = /\.test\.tsx?$/

/**
 * Directories the walker refuses to descend into.
 *
 * `dist` and `coverage` used to be on this list, which was a bug of exactly
 * the kind this file exists to catch. Both are build outputs at the REPO root,
 * but the rule matched a bare directory NAME at any depth — and this product
 * has `src/lib/coverage` and `src/components/coverage`, which are gated source
 * directories holding six test files. Walking the tree silently skipped all
 * six, so the whole-tree total read 222 where `find` counted 228.
 *
 * Nothing failed. The gated scope was still resolved correctly, because the
 * skip applies to directories it descends into and not to the root it is
 * given, so the miscount only showed up in the accounting. It was found by
 * two numbers in the same run disagreeing.
 *
 * Only build and vendor directories that cannot share a name with a source
 * module belong here. `classifyTestFiles` now also fails if the walk loses a
 * file the gated scope found, so the next version of this cannot be silent.
 */
const SKIP_DIR = /^(node_modules|\.git)$/
/** The tree the `unit` project globs over. */
export const SOURCE_ROOT = 'src'

export const toPosix = (p) => String(p).split(path.win32.sep).join('/')

/** Every test file under `dir`, as repo-relative POSIX paths. */
export function testFilesUnder(root, dir) {
  const abs = path.resolve(root, dir)
  if (!existsSync(abs) || !statSync(abs).isDirectory()) return null
  const found = []
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIR.test(entry.name)) walk(path.join(d, entry.name))
      } else if (TEST_FILE.test(entry.name)) {
        found.push(toPosix(path.relative(root, path.join(d, entry.name))))
      }
    }
  }
  walk(abs)
  return found
}

/** Every test file the `unit` project would collect, gated or not. */
export const allTestFiles = (root) => testFilesUnder(root, SOURCE_ROOT) ?? []

/**
 * Resolve the gated scope against the working tree.
 *
 * Returns the union of test files plus, per directory, what was found — so a
 * directory that has quietly emptied is reported by name rather than as a
 * smaller total.
 */
export function resolveScope(root, dirs = GATED_DIRS) {
  const perDir = dirs.map((dir) => ({ dir, files: testFilesUnder(root, dir) }))
  const all = new Set()
  for (const { files } of perDir) (files ?? []).forEach((f) => all.add(f))
  return { perDir, files: [...all].sort() }
}

/** Registered directories that are gone, or that no longer hold any test. */
export function scopeProblems(perDir) {
  const problems = []
  for (const { dir, files } of perDir) {
    if (files === null) {
      problems.push(`gated directory "${dir}" does not exist — its tests are not running`)
    } else if (files.length === 0) {
      problems.push(`gated directory "${dir}" contains no test files — it contributes nothing`)
    }
  }
  return problems
}

const parentDir = (file) => toPosix(file).replace(/\/[^/]*$/, '')

/**
 * Sort every test file on disk into gated, deferred, or neither.
 *
 * Gated wins over deferred wherever both could match, so a broad deferred
 * entry can never hide a gated subtree.
 */
export function classifyTestFiles({ all, gatedFiles, deferredDirs = DEFERRED_DIRS }) {
  const gatedSet = new Set(gatedFiles)
  const deferredSet = new Set(deferredDirs.map(toPosix))
  const gated = []
  const deferred = []
  const unclassified = []
  for (const file of all) {
    if (gatedSet.has(file)) gated.push(file)
    else if (deferredSet.has(parentDir(file))) deferred.push(file)
    else unclassified.push(file)
  }

  /**
   * Two walks of the same tree that disagree.
   *
   * `all` comes from walking src; `gatedFiles` comes from walking each gated
   * directory. Every gated file must therefore appear in `all`. When it did
   * not, the cause was a skip rule in the walker eating `src/lib/coverage`,
   * and the only symptom was a total that no single check compared against
   * anything. Now the disagreement is the finding.
   */
  const seen = new Set(all)
  const lost = gatedFiles.filter((f) => !seen.has(f))

  return { gated, deferred, unclassified, lost }
}

/**
 * A test directory nobody has classified.
 *
 * Reported by DIRECTORY rather than by file, because the directory is the
 * decision: gate it, or record that it is deliberately deferred.
 */
export function unclassifiedProblems(unclassified) {
  if (!unclassified.length) return []
  const dirs = [...new Set(unclassified.map(parentDir))].sort()
  return [
    `${unclassified.length} test file(s) in ${dirs.length} director(y/ies) are neither gated nor deferred:`,
    ...dirs.map((d) => `    ${d}`),
    'Add each to GATED_DIRS to gate it, or to DEFERRED_DIRS to record that it is',
    'deliberately outside the gate. Leaving it unlisted is how a directory of',
    'tests goes missing without any number moving.',
  ]
}

/** Deferred entries that no longer point at anything, so the list can be tidied. */
export function staleDeferredDirs(root, deferredDirs = DEFERRED_DIRS) {
  return deferredDirs.filter((dir) => {
    const files = testFilesUnder(root, dir)
    return files === null || files.length === 0
  })
}

/**
 * Compare what the runner says it executed against what is on disk.
 *
 * This is the assertion the old command could not make. It is derived, not
 * pinned: the expectation is recomputed from the working tree every run, so it
 * cannot rot into "today's number of tests" and it does not punish anyone for
 * adding or removing a test file.
 */
export function assessUnitReport({ expectedFiles, report }) {
  const problems = []

  if (!report || typeof report !== 'object') {
    problems.push('the test runner produced no parseable JSON report — it did not finish')
    return problems
  }

  const results = Array.isArray(report.testResults) ? report.testResults : []
  const ran = new Set(results.map((r) => toPosix(r?.name ?? '')))
  const expected = new Set(expectedFiles)

  const missing = [...expected].filter((f) => !hasSuffix(ran, f))
  if (missing.length) {
    problems.push(
      `${missing.length} gated test file(s) were never executed by the runner:`,
    )
    missing.slice(0, 20).forEach((f) => problems.push('    ' + f))
  }

  if (report.success !== true) {
    problems.push(`the runner reported success=${JSON.stringify(report.success)}`)
  }
  if (Number(report.numFailedTests) > 0) {
    problems.push(`${report.numFailedTests} failing test(s)`)
  }
  if (Number(report.numFailedTestSuites) > 0) {
    problems.push(`${report.numFailedTestSuites} failing test file(s)`)
  }

  // A file that fails to collect contributes zero assertions, so a suite count
  // of zero on a non-empty scope means collection, not the tests, went wrong.
  if (expected.size > 0 && Number(report.numTotalTests) === 0) {
    problems.push('the runner executed no tests at all, on a scope that has test files')
  }

  const failedResults = results.filter((r) => r?.status === 'failed')
  if (failedResults.length) {
    problems.push(`${failedResults.length} test file(s) reported status "failed":`)
    failedResults.slice(0, 20).forEach((r) => problems.push('    ' + toPosix(r?.name ?? '')))
  }

  return problems
}

/** The reporter emits absolute paths; the scope is repo-relative. */
const hasSuffix = (set, rel) => {
  for (const r of set) if (r === rel || r.endsWith('/' + rel)) return true
  return false
}
