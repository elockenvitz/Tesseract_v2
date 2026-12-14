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

---

## Results, 2026-12-14 — authenticated, signed in as Emily Thompson

Both origins measured back to back in one browser session, same window, same
account, desktop 1920x945, warm HTTP cache (119-125 cached resources each).
Confirmed the builds really differ: `WorkspaceSkeleton.tsx` and
`attention/pass-cache.ts` are PRESENT on the preview and ABSENT on staging.

### The headline is unflattering: progressive paint bought nothing measurable

| | Staging (before) | Preview (after) |
|---|---|---|
| first-paint / FCP | 252 ms | 252 ms |
| **Header present** | **1,213 ms** | **1,221 ms** |
| Skeleton elements at peak | **12** | **12** |
| First real content | 3,655 ms | 4,015 ms |
| Settled | 4,885 ms | 4,429 ms |
| LCP | 8,952 ms | 6,568 ms |
| CLS | 0 | 0.0055 |

**Chrome already painted at ~1.2 s before the change, and it paints at ~1.2 s
after.** The 12 `.animate-pulse` elements are identical on both sides -- they
are the dashboard's own pre-existing tile skeletons, not `WorkspaceSkeleton`.
Counting them was not a test of this change, and for one measurement round it
looked like a pass. The blocking branch this change short-circuits was not what
held the chrome back.

The 10,608 ms figure in `dashboard-load-performance.md` was a COLD load. Warm,
staging already paints at 252 ms. **A warm load cannot test the blank-screen
problem**, and the HTTP cache cannot be cleared from the tools available here.

### What IS attributable, and proven

`useAttention` is the only code path the preview changed that touches these,
so the reduction is clean:

| Request path | Staging | Preview |
|---|---|---|
| `/rest/v1/project_assignments` | **8x** | **1x** |
| `/rest/v1/projects` | 6x | 3x |
| `/rest/v1/quick_thoughts` | 12x | 8x |
| `/rest/v1/trade_queue_items` | 10x | 8x |
| `/rest/v1/coverage` | 7x | 5x |

8x -> 1x is the fix doing exactly what it was written to do, in a deployed
build. Other rows are confounded (staging carries the `useScreenResults`
repoint the preview lacks) and totals drift with time on page, so only the
`project_assignments` row is quoted as proof.

### The next bottleneck, now measured precisely

`/.netlify/functions/quote`: **59 calls for 38 distinct symbols.** 17 symbols
fetched once, **21 fetched exactly twice** -- so 21 wasted calls, each a
Netlify function invocation hitting Yahoo. The existing coalescer dedupes
same-tick callers; these are two mount points requesting the same symbols on
different ticks, which it cannot see. Fixing this needs a short-lived result
cache keyed by (symbol, range, interval), not a wider in-flight map.

Cold entry bundle, fetched with `cache: 'reload'`: **5,258 KB JS + 361 KB CSS,
1,379 ms**. So the bundle explains roughly 2 s of a cold load. The rest of the
~10.6 s is the data waterfall, which is where the remaining work is.

### Not measured -- stated, not estimated

- **Mobile.** `resize_window` returns "Successfully resized" and the viewport
  stays 1920x945; Chrome refuses a resize while the window is maximized. The
  success message is a false positive. No mobile number is reported here
  because none was taken.
- **Organization switching.** Emily Thompson has exactly ONE active membership
  (Brightwater Capital), confirmed in the database. There is no second org to
  switch to, so this account cannot exercise the path at all.
- **Pilot gating** held in the sense that matters: at 1,221 ms the body held
  602 characters and 12 skeletons, and the tab labels appear only at 4,015 ms
  with 21,536 characters. No ungated tab flashed before the gated set resolved.
  That is consistent with the loading branch passing `tabs={[]}`, but it is one
  observation of one account, not a gate.

### CORRECTION: the quote endpoint is not a bottleneck, and I published that it was

The section above states that 21 duplicate quote calls each cost "a Netlify
function invocation hitting Yahoo". **That is wrong.** It was committed before
I checked it, which is the error.

What the response data actually shows, for all 21 pairs:

- Both requests carry identical parameters (`sameShapeBoth: 21`).
- 15 of 21 second requests start before the first finishes.
- **One request in every pair has `transferSize: 0`** -- served from Chrome's
  own cache, never the network. `pairsWhereBothTransferred: 0`.
- No service worker is registered (`serviceWorkers: 0`), so this is not a
  worker double-reporting the same fetch.

So the Netlify function was invoked **38 times, not 59**, once per distinct
symbol. The 21 extra Resource Timing entries are Chrome coalescing identical
concurrent GETs onto one network fetch. They cost a cache read.

**The in-flight coalescer is working.** 38 symbols, 38 network fetches.

I had a fix half-written for this before checking: caching negative results,
on the theory that the first call returned null and nothing was cached. That
theory was also wrong -- every first response was HTTP 200 with a real body
(`refetched_firstResponseStatuses: {"200": 21}`). Two wrong causes in a row for
a defect that does not exist.

The lesson for the remaining work: **a duplicate in Resource Timing is not a
duplicate request.** `transferSize` distinguishes them, and the earlier "57 of
170 were exact duplicates" baseline in `dashboard-load-performance.md` was
counted WITHOUT that check, so that figure is an upper bound on waste and not a
measurement of it. The real remaining cost is the waterfall's depth and the
~5.6 MB cold bundle, not repeated identical GETs.
