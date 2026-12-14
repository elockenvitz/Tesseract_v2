# The paint-once gate — what it is, and what may replace it

**Status: analysis complete, change specified, NOT implemented and NOT
measured.**

You approved replacing the paint-once gate with progressive rendering and
correctly sized skeletons. This document says exactly where the gate is, what
it is actually protecting, and what a replacement must preserve — because the
naive version of this change reintroduces a bug that was deliberately fixed.

It does **not** report a performance improvement. You asked for measurement
before and after, and there is no "after" yet.

---

## 1. Where the gate is

Two pieces, and the second is the one that matters.

**`index.html`** paints `#tesseract-boot-loader` over everything at
`z-index: 2147483647`. It is opaque and stays until something calls
`hideBootLoader()`.

**`src/pages/DashboardPage.tsx:1975–2001`** is what decides when that happens
for a signed-in user:

```ts
const stillBlocking = isOrgTransitioning || awaitingPilotDecision
...
if (stillBlocking) {
  if (!bootCompletedRef.current || isOrgTransitioning) {
    return null          // ← the paint-once gate
  }
  return <PageLoader loading className="h-screen …" />
}
```

On a cold boot the entire dashboard renders **`null`** behind an opaque
full-screen overlay until auth, the organization resolve and the pilot-flags
query have all settled.

**That is why FCP equals LCP at 10,608 ms.** They are the same event: the
overlay fades and the whole application appears at once. There is no
progressive paint to measure because nothing paints progressively.

---

## 2. What the gate is actually protecting — read this before changing it

It would be easy to read `stillBlocking` as "wait until the data is ready."
**It is not.** It waits on exactly two things: whether `currentOrgId` has
resolved, and whether the pilot-flags query is still in flight.

The comments at lines 1931–1945 record the bug it exists to prevent, and it is
a real one:

> during the first render after a reload `currentOrgId` is briefly null, which
> disables the pilot-flags query (`enabled: !!currentOrgId`) and makes
> `isLoading` read as false. Dashboard paints for that one frame, then the
> query wakes up and the route guard swaps to Trade Lab — that was the visible
> flash.

So the invariant is: **no pilot-gated tab may paint before the pilot decision
is known.** A pilot session that briefly sees the Dashboard before being moved
to Trade Lab is the failure.

There is a second, related property worth naming. `visibleTabs` is itself
filtered by the pilot decision. So rendering the tab bar before the decision
settles would show tabs that then vanish — not a flash of the wrong page, but a
reflow of the navigation.

**Any replacement that paints the tab bar or tab content early, without
addressing these two properties, is a regression wearing a performance
improvement's clothes.** This is the whole reason the gate is phrased the way
it is, and the reason I am writing this down before changing it.

---

## 3. The proposed replacement

Split the one gate into three regions, each with its own readiness condition.

| Region | Depends on the pilot decision? | Proposed behaviour |
|---|---|---|
| App chrome — header, rails, background, theme | **No** | Paint immediately, at bundle parse |
| Tab bar | **Yes** — `visibleTabs` is filtered by it | Correctly sized skeleton holding the exact final height, swapped in place |
| Tab content | **Yes** — the route guard acts on it | Correctly sized skeleton, swapped in place |

The invariant survives: nothing pilot-gated paints before the decision. What
changes is that the parts which were never pilot-gated stop waiting for it.

**"Correctly sized" is the load-bearing word.** A skeleton of the wrong height
converts a 10.6-second blank into a 10.6-second blank followed by a layout
shift, which measures better and feels worse. The skeletons must reserve the
tab bar's real height and the content region's real first-screen geometry, so
the swap moves nothing. This project already has the rule — reserve the late
slot — and this is the largest instance of it.

### What this does and does not buy

**Does:** FCP moves from 10,608 ms to roughly bundle-parse time. The user sees
the application's shape, branding and navigation chrome immediately instead of
an opaque spinner.

**Does not:** make the data arrive sooner. LCP is still governed by the
pilot-flags round trip and everything downstream of it. **Skeletons are not the
performance fix** — they fix perceived performance only, and the measured
baseline makes clear where the real time goes:

| Baseline, measured | Value |
|---|---|
| FCP = LCP | 10,608 ms |
| Data requests | 170 |
| Duplicate requests | 57 |
| DOMContentLoaded | 2,200 ms |
| JS (1,806 KB) done at | 1,762 ms |
| Long tasks | 3, totalling 476 ms |

**CPU is not the bottleneck.** 476 ms of long tasks against a 10,608 ms LCP
means roughly 95% of the wait is network and sequencing. The JavaScript has
finished at 1,762 ms and the screen stays blank for another 8.8 seconds.

So the progressive-rendering change addresses the first 1.8 seconds of
perceived wait. **The remaining ~8.8 seconds needs the request work**, which is
the other half of what you approved: the duplicate requests, the unnecessary
fetching, and the sequential waterfalls.

---

## 4. Sequencing, and why this order

1. **Progressive rendering + correctly sized skeletons** (this document).
   Independent of the request work, lowest risk, and it is what makes the
   remaining latency *visible* rather than hidden behind an opaque overlay —
   which matters for measuring the next step honestly.
2. **The 57 duplicate requests.** Quote-request coalescing (PR #566, merged) is
   the first cut. The remainder needs attribution per call site before any
   further coalescing, because a duplicate that two features both legitimately
   need is a caching problem, not a call-site problem.
3. **The sequential rounds.** Collapsing four dependent round trips into two is
   the only item on this list that moves LCP materially, and it is the most
   invasive. It should go last, against a baseline measured with the overlay
   already gone.

---

## 5. How it will be measured

Not asserted — measured, before and after, on the same page load:

- **Actual:** FCP, LCP, DOMContentLoaded, total data requests, duplicate
  requests, long-task count and total.
- **Perceived:** time to first meaningful paint of the chrome, and
  **cumulative layout shift across the skeleton swap** — the number that
  catches a wrongly sized skeleton, which is this change's specific failure
  mode.

A pixel-correlation check alone is not sufficient here: it is blind to
mis-drawn content, and a skeleton is by definition content drawn in place of
something else.

---

## 6. What I need from you

Nothing to proceed — this is inside the scope you approved. I am recording it
before implementing because the gate protects a real invariant and I would
rather the constraint be reviewable than discovered.

One thing worth your eye: **the chrome will appear ~8.8 seconds before the
content it frames.** That is strictly better than a blank screen on every
measure I can take, but it is a visible change in how the product feels on
entry, and it is the kind of thing a founder should see before it ships rather
than after.
