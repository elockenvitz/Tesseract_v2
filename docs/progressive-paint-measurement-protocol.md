# Measuring the progressive-paint change

The protocol for the before/after on PR #585, written down before the numbers
exist so the method cannot be chosen to flatter the result.

## Where

**The Netlify deploy preview for the PR**, authenticated, against staging's
Brightwater data. Not a local dev server: the canonical one is not running and
starting another would measure Vite's dev transform pipeline rather than the
built bundle, which is not the thing users wait for.

- **Before** — `https://tesseract-platform-staging.netlify.app` (the staging
  branch, without this change)
- **After** — the PR's `deploy-preview-585--…` URL

Both are production builds of the same app against the same database, so the
only difference is the change itself.

> **Note, 2026-12-14:** the first preview build for #585 did not publish.
> Netlify reported *"Canceled build due to no content change"* and the
> preview URL returns 404. There is nothing to measure until a preview
> publishes; the numbers below are deliberately left empty rather than
> estimated.

## What, and why each one

| Metric | Why it is here |
|---|---|
| **FCP** | The change's direct target. Was identical to LCP at 10,608 ms, which is the signature of nothing painting progressively. |
| **LCP** | Should move far less than FCP. If both drop together, something other than the skeleton changed. |
| **CLS across the skeleton swap** | **The metric that catches this change's specific failure mode.** A skeleton of the wrong height turns a 10.6-second blank into a blank followed by a jump — better FCP, worse experience. A CLS regression here means the fix is a disguise. |
| **DOMContentLoaded** | Separates parse/execute cost from network wait. |
| **Time to usable content** | What a user would call "loaded": the first tile carrying real data, not a skeleton. Measured by hand from a recording, because no synthetic metric captures it. |
| **Total requests** | Baseline 377. |
| **Duplicate requests** | Baseline 57 of 170 on the dashboard path. This change removes 3 (`project_assignments` ×4 → ×1). Quote coalescing already in the repo covers 38. |
| **Long tasks: count and total** | A faster first paint that blocks interaction longer is not an improvement. |

## How, so the numbers are comparable

1. **Cold load each time.** Empty cache, hard reload. A warm run measures the
   cache, and the complaint is about the first load.
2. **Five runs per URL, report the median.** One run of a 10-second load is
   noise. Report the spread too — if it is wide, the median is not the story.
3. **Same account, same organization, same first tab.** Brightwater, signed in.
   The tab set determines which queries fire.
4. **Throttling off.** The baseline was measured unthrottled; adding it now
   would make before and after incomparable.
5. **One browser profile with no extensions.** Extension requests land in the
   same waterfall and are indistinguishable from the app's.

## Also verify, because these are what the change could break

- **Pilot gating.** No pilot-gated tab may appear and then disappear. Watch the
  bar through the skeleton swap: the tab set must not change after it paints.
  This is the invariant the original blocking gate existed to protect.
- **Organization switching.** Must still show the overlay and render `null`,
  not the skeleton — a reload is imminent and chrome about to be discarded is
  worse than a cover.
- **Mobile.** The skeleton must hold the mobile shell's geometry, which is a
  different layout from desktop. CLS is measured separately there.
- **The loading render passes `tabs={[]}`.** Passing the pilot-filtered list is
  exactly the regression the guard prevents, and it would look correct.

## Results

Empty until a preview publishes and the runs are done. **Unmeasured is the
honest entry; an estimate here would be indistinguishable from a measurement
to anyone reading it later.**

| Metric | Before (staging) | After (preview) | Δ |
|---|---|---|---|
| FCP | | | |
| LCP | | | |
| CLS (skeleton swap) | | | |
| DOMContentLoaded | | | |
| Time to usable content | | | |
| Total requests | | | |
| Duplicate requests | | | |
| Long tasks (count / total) | | | |

## What this change cannot fix

Progressive paint addresses roughly the first 1.8 seconds, where the
JavaScript finishes. The remaining **~8.8 seconds is network and sequencing**,
and no amount of skeleton work touches it. The next lever is the request
waterfall: the duplicate groups still outstanding are `market-events` ×4,
`users` ×3, `market-news` ×3 and Sentry ×5, plus `projects` ×4 and
`trade_queue_items` ×3 inside `useAttention`.

**Progressive paint alone is insufficient.** Treating a faster first paint as
the fix would make the product feel attended to while the wait is unchanged.

---

## Why the first two preview builds did not publish

Not a Netlify fault and not a configuration change. `netlify.toml` sets
`ignore = "node scripts/netlify-should-build.mjs"`, which **skips the build
unless the branch is `main` or the commit message contains `[preview]`** —
previews are opt-in here because each one runs two guards and a Vite build of
an 8 MB bundle with a 7 GB heap.

Netlify reports that skip as *"Canceled build due to no content change"* with
`state: error`, and — worth knowing — **the GitHub check still reports
SUCCESS**. A green check next to a preview URL that 404s is the "a label is not
enforcement" pattern: the check describes a build that was never published.

So a measurement run needs `[preview]` in the commit message. That is the
documented mechanism, used here for exactly the reason the script's own
comment gives: "sometimes a preview URL is the point."

---

## Status, 2026-12-14: preview live, authenticated measurement blocked

**The preview publishes now** — `https://deploy-preview-585--tesseract-platform-staging.netlify.app/` returns 200. Getting there took three separate pre-existing defects, each masking the next:

1. Previews are opt-in; the commit message needs `[preview]`.
2. `guard:unit` was red, and the build command chains it.
3. `netlify/functions/quote.d.mts` was read as a function named `quote.d` and the deploy was refused. `.d.ts` failed identically; the fix was Netlify's directory pattern.

**What is measured so far, and why it is not the answer:**

| | Preview (after) | Staging (before) |
|---|---|---|
| Landed on | `/` — public landing page | `/dashboard` |
| Session | **none** (3 storage keys) | authenticated (17 keys) |
| FCP | 5,996 ms | 828 ms *(warm cache)* |
| DOMContentLoaded | 1,867 ms | 1,506 ms |
| Requests | 12 | 93 |

**These two numbers must not be compared.** They are different pages, different auth states and different cache states. Quoting "FCP 5,996 vs 828" as a regression would be false.

**The blocker.** Supabase keeps its session in `localStorage`, scoped to the origin. `deploy-preview-585--…` is a different origin from `tesseract-platform-staging…`, so the preview has no session and redirects to the public page. The progressive-paint change acts on the **authenticated dashboard** — that is where FCP and LCP were the same 10,608 ms event — so an unauthenticated load measures almost none of it.

Signing in requires entering a password, which I do not do. **One sign-in by the account holder on the preview URL unblocks every remaining metric**, after which the whole table above can be filled from cold loads on both origins.

The "before" column does not depend on that: `docs/dashboard-load-performance.md` already holds the cold authenticated baseline (FCP = LCP = 10,608 ms, 377 requests, 57 of 170 duplicated).
