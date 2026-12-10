# 251 files under `src/` are never loaded by the app

Measured 2026-12-10 on `main` at the commit that merged #500.

| | |
|--|--|
| files under `src/` (excluding `.d.ts` and tests) | 1,761 |
| reached from `src/main.tsx` / `src/App.tsx` | 1,472 |
| **unreached by the app, by tests, and by scripts** | **251 files, 60,478 lines** |
| diagnostics those files carry | **1,200** |
| share of the repo's 8,318 type errors | **14.4 percent** |
| reached only by tests | 42 files, 11,282 lines, 19 diagnostics |

Run it with `npm run audit:unreached`.

## Why this matters for the typing initiative

The authoritative-typing measurement in
`authoritative-typing-measurement-2026-12-10.md` put the repo at 8,318 errors
and asked what order to pay them down in. **One seventh of that number is in
code the application never loads.** Typing a dead file buys nothing, and the
dead files are over-represented in the count: they are 14 percent of the
diagnostics from 9 percent of the lines, because nothing has ever forced them
to compile cleanly.

This does not reduce the ceiling on its own. It says where not to spend
effort.

## The finding that matters on its own

`src/components/onboarding/ClientOnboardingWizard.tsx` is on this list -- 1,356
lines, 65 diagnostics, unreachable. It was already known dead;
`ProtectedRoute.tsx:10` carries the comment recording its removal.

It also contains a **one-click, no-confirmation delete** of a portfolio's
entire snapshot history, trade sheets and lab variants, wired to
`existingPortfolios` -- every active portfolio in the organization -- behind a
handler named `handleRemoveCreatedPortfolio`. The name says it removes
something the wizard just created. It does not.

Dead is the only reason that is not currently a live data-loss defect. It
should be deleted rather than left one import away from being reachable. Three
tests block that, because they assert against its source text rather than its
behaviour; see the separate note on those.

## Method, and what it cannot see

The graph starts at `src/main.tsx` (Vite's entry, confirmed from
`index.html`) and `src/App.tsx`, and follows:

- `import ... from '...'`
- bare side-effect `import '...'`
- `export ... from '...'`
- **`import('...')`** -- dynamic, which is not optional here. Pages route
  through `React.lazy` in `DashboardPage.tsx`, so a static-only scan reports
  every lazily routed page and everything beneath it as dead. I made exactly
  that mistake earlier the same day and read three live modules as orphans.

Specifiers resolve through `.ts`, `.tsx`, `.js`, `.jsx`, `index.ts` and
`index.tsx`, plus the `@/` and `src/` prefixes.

Files reached only from `__tests__` are reported **separately**. They are not
dead code in the repository, but they are not shipped either, and conflating
the two would overstate the headline number by 42 files.

### Confirmed blind spot

**Storybook.** `*.stories.tsx` files are loaded by Storybook's own glob, not by
the app, so they appear here correctly as "not shipped" and incorrectly as
"deletable". Three of them, 24 diagnostics. Any future `.stories` file will do
the same.

### Checked and absent

`import.meta.glob` appears **nowhere** in `src/`. That was the blind spot most
likely to invalidate the whole sweep -- a glob import would pull in files with
no parseable specifier anywhere -- so its absence is worth recording rather
than assuming.

### What else could be wrong

A string-keyed registry, a path assembled at runtime, or a module loaded by a
bundler plugin would all look dead here. **This is a candidate list, not a
delete list.** The script exits 0 whatever it finds and nothing in CI runs it,
deliberately: a ratchet on this number would fail on the first legitimate
Storybook file.

## Two positive controls

The method was not trusted on its own output.

1. **`ClientOnboardingWizard.tsx`** was independently known dead from a source
   comment before this sweep ran. The sweep lists it.
2. **`WorkflowsPage_backup.tsx`** was found dead by hand and deleted in #500.
   Running the sweep on the commit *before* that merge reports 252 files /
   61,231 lines / 1,248 diagnostics; after it, 251 / 60,478 / 1,200. The three
   differences are 1 file, 753 lines and 48 diagnostics -- exactly that file.
   The arithmetic agreeing is the check.

## One near-miss worth recording

Validating the sweep by grep, I found two apparent disagreements:
`useContentAggregation` and `useInfiniteFeed` both had importers that grep
could see and the sweep called dead.

Both were the sweep being right.

- `useInfiniteFeed`'s importers are `ReelsFeed.tsx` and `hooks/feed/index.ts`,
  and **both are themselves orphans**. Transitively dead, which grep cannot
  express.
- `useContentAggregation`'s third apparent importer,
  `useQuickThoughtsFeed.ts`, is reachable -- but line 76 is a comment,
  `* Mirrors the implementation in useContentAggregation.ts`. Grep matched
  prose.

The general lesson, which has now cost time twice in one day: a name appearing
in a reachable file is not an import, and an import in an unreachable file is
not reachability.

## Suggested order, if this gets picked up

Not done here, and not a single change.

1. The three `.stories.tsx` files are false positives -- leave them.
2. `ClientOnboardingWizard.tsx` first, on the data-loss argument above rather
   than the diagnostic count. Needs the three source-text tests rewritten.
3. The next six by diagnostic weight are `useCommandCenter.ts` (146),
   `useContentAggregation.ts` (104), `MessagingSection.tsx` (83),
   `useInfiniteFeed.ts` (78), `TradeIdeaDiscussion.tsx` (54) and
   `useWorkflowMutations.ts` (34) -- 499 diagnostics in six files.
4. Each needs its own check and its own commit, because the tenant allowlist,
   the relation register and the unscoped-query list all hold entries keyed by
   these paths, and a deletion that leaves one behind fails CI. That is the
   good outcome: as of today all three of those lists fail on a stale entry.
