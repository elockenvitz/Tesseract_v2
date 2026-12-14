# Dashboard load: measured profile, targets, and what to fix

Measured **2026-12-13** against the deployed staging build
(`tesseract-platform-staging.netlify.app/dashboard`), signed in as the
founder, Brightwater Capital, desktop Chrome, cold navigation.

Read with `performance` buffered entries, which read the past, so the probe
being injected after load does not distort the absolute times.

---

## First, a correction to the number we have both been quoting

**"377 requests and 8.5 seconds" is a 2026-11-19 measurement and it is out of
date.** Two fixes landed on 2026-11-26 that were written before it:

- **#318** — one price-history request per symbol instead of one per surface
- **#323** — stopped pacing the quote fetch against a provider we no longer call

Measured today on staging: **156 resource entries, 170 data requests**, not
377. The market-data group that dominated the old profile (71 `quote` + 71
`yahoo-chart-proxy`) is now 42 `quote` calls and no `yahoo-chart-proxy` at the
top at all.

So the request count improved materially. **Time to content did not.**

| | 2026-11-19 (production) | 2026-12-13 (staging) |
|---|---|---|
| First contentful paint | 776 ms — *the spinner* | **10,608 ms** |
| Largest contentful paint | 8,460 ms | **10,608 ms** |
| Requests | 377 total | 156 |

Note FCP and LCP are now **the same number**. In November something painted at
776 ms, even if it was only "Loading…". Today **nothing paints for 10.6
seconds**. By the measure that matters to someone opening the product, it got
worse while the request count got better.

Caveat worth stating: staging's Brightwater book is 38 assets against
production's ~69 tickers, so production is likely slower still, not faster.

---

## Where the 10.6 seconds actually goes

Four consecutive phases, each with a different cause and a different fix.

```
0 ─────── 1,762 ──── 2,954 ──────────────── 9,608 ── 10,608 ms
│  bundle   │  dead   │   data: 4 rounds      │ paint │
│  1.8 MB   │ 1,193ms │   170 requests        │ 1,000 │
│  5 files  │ no net  │   57 of them dupes    │  ms   │
           │  no CPU │                        │       │
```

### Phase 1 — 0 to 1,762 ms: the bundle

5 JS files, **1,806 KB**, all finished by 1,762 ms. Not the dominant cost, but
not free either, and it delays everything behind it.

### Phase 2 — 1,762 to 2,954 ms: 1,193 ms of nothing

**This is the most suspicious finding in the profile.** The JavaScript has
arrived. The first data request has not yet been made. There is **no network
activity and no CPU work** in this window — 3 long tasks for the whole load,
476 ms total, worst 354 ms.

Nearly 1.2 seconds of pure waiting, before the product has asked the server
for anything. That is the session/org-resolution chain gating the first query.
It is almost certainly the cheapest second available anywhere in this profile.

### Phase 3 — 2,954 to 9,608 ms: the data phase, in four sequential rounds

Request starts, bucketed per second:

```
0s: 6   2s: 8   4s: 51   5s: 33   6s: 37   7s: 13   8s: 2   10s: 1
```

That is not one burst. It is **four rounds** — 2.95 s, 4 s, 5 s, 6 s — each
waiting on the one before. The first round (`coverage`, `portfolio_holdings`)
takes 1,174 ms, and only then does the 51-request round fire.

Two compounding problems:

**(a) 121 requests in three seconds.** This throttles the instance it is
asking. Already measured on this project: `quick_thoughts` took 6,752 ms
inside a 53-query burst and 245 ms when asked alone. The herd is slow because
it is a herd.

**(b) 57 of the 170 requests — 37% — are exact duplicates.**

| times | request |
|---|---|
| 17 | `/.netlify/functions/quote` |
| 15 | `/.netlify/functions/quote` |
| 6 | `/.netlify/functions/quote` |
| 5 | Sentry envelope |
| 4 | `functions/v1/market-events` |
| 4 | `rest/v1/project_assignments` |
| 3 | `rest/v1/users` |
| 3 | `functions/v1/market-news` |

Three separate duplicate groups of the same quote endpoint — **38 wasted quote
calls**. #318 deduplicated price history per symbol; the quote path still has
several callers asking the same question independently. The slowest individual
requests are `market-news` at 1,666 ms / 1,413 ms / 1,307 ms and `quote` at
1,365 ms, so these are not cheap duplicates.

### Phase 4 — 9,608 to 10,608 ms: a full second after the data arrived

The last data request needed for paint finished at **9,608 ms**. Nothing
painted until **10,608 ms**.

That second is the paint-once gate: the gallery latches `loading` until every
producer has finished its first attempt, so the grid paints once instead of
reflowing as each sparkline lands. That was a deliberate choice and a
defensible one — but it means **the slowest producer on the page sets the time
to first pixel for everything**, and the user stares at nothing until then.

---

## Proposed targets

Measured against this same staging profile, signed in, cold.

| Metric | Today | Target | Why this number |
|---|---|---|---|
| **Something meaningful painted** | 10,608 ms | **< 1,500 ms** | A header, the org name and skeletons need no data. There is no technical reason for a blank screen after the bundle parses. |
| **First real content** (lead card) | 10,608 ms | **< 4,000 ms** | Phase 2 (1.2 s) plus one data round, not four. |
| **Fully settled** | ~10,600 ms | **< 6,000 ms** | |
| **Duplicate requests** | 57 (37%) | **0** | A duplicate is never correct. This is the one row that is not a trade-off. |
| **Requests before first content** | 170 | **< 60** | |
| **Sequential round trips before first content** | 4 | **≤ 2** | |

---

## Ranked proposals

Ordered by seconds returned per unit of risk. Each is separately reviewable;
none is started.

### 1. Paint the shell immediately, and skeleton the tiles — ~9 s perceived

The single biggest win, and it is a **product decision, not an optimisation**.
Today the choice is "one clean paint at 10.6 s" versus "reflow". There is a
third option the gate's author did not take: paint the chrome and the layout
at once with per-tile skeletons, and let each tile resolve in place. No
reflow — the tile box is already the right size — and the user sees the
product in under a second.

This needs your sign-off because it changes how the dashboard *feels*, and the
current behaviour was chosen on purpose.

### 2. Kill the 57 duplicates — ~1-2 s, zero product risk

38 of them are quote calls from independent callers. The fix is the same shape
as #318: one request per symbol, shared. This is pure waste with no trade-off
and no design decision attached. **Start here if you only want one thing
done.**

### 3. Close the 1,193 ms dead zone — ~1 s

Find what gates the first query and overlap it with the bundle rather than
following it. Needs a short investigation to name the cause before I propose a
fix; I will not guess at it.

### 4. Collapse four request rounds into two — ~2-3 s

The rounds exist because later queries need ids from earlier ones. Some of
that is genuine dependency; some is a client-side join that belongs in one
query. Worth auditing round 2 (51 requests) specifically.

### 5. Leave the main thread alone

3 long tasks, 476 ms total. **Do not virtualize the tiles and do not split the
bundle further for this.** Both would reclaim time that is not being spent.
This is recorded because it is the obvious-looking fix and it is the wrong one.

---

## How to re-measure honestly

- Install the probe or use **buffered** entries; a late unbuffered observer
  reads zero.
- Match on `/rest/v1/|\.netlify/functions|/functions/v1/`. Counting
  `/rest/v1/` alone is how "162" and "377" were both true at once.
- Never measure on the dev server. Its DOMContentLoaded is ~9x production's,
  and its 250-entry resource buffer fills with Vite modules by ~626 ms.
- Use `largest-contentful-paint`, not polling `innerText`, which forces layout
  on every sample.
- The tail past ~11 s is polling (`morph_sessions`, `notifications`,
  `has_unread_direct_messages`, ~10 s interval), not load. Today's last
  response ended at 35.6 s and that is not a load problem.
