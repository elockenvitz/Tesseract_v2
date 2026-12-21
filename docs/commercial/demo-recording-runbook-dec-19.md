# Demo recording runbook — verified 19 Dec 2026

Supplements `video-recording-package.md` (the master package, 517 lines). This
file records only what was **verified on the released build on 19 Dec** and the
states that reproduce reliably. Where the two disagree, this file is newer.

## Environment

| | |
|---|---|
| Record on | `https://tesseract-platform-staging.netlify.app` |
| Why not production | Production's `assets.sector` holds **two names for one GICS sector** (`Financials` 68 and `Financial Services` 41) plus `Other` 208. Staging's taxonomy is clean: 0 `Financial Services`, 0 `Other`, 39 assets. |
| Frontend parity | Staging's bundle is byte-identical in `src/` to the released production commit `8ad429a5`. Verified: zero diff across `src/`, `index.html`, `package.json`, `vite.config.ts`, `netlify.toml`. |
| Known divergence | Staging's `ai-chat` Edge Function is **v10**; production is **v45**. v10 lacks the quota-message fix (see ACT AI below). |
| Organization | Brightwater Capital, `456942a9-d8d9-4ac7-abd2-6fc72a6c5a75` |

## Identities — authority verified, not assumed

All three seats carry org `role = 'member'` and `is_org_admin = false`. The role
distinction lives in **`portfolio_team.role`**, and it is correct:

| Seat | `portfolio_team.role` | Execute authority | Content |
|---|---|---|---|
| `demo-analyst-456942a9@…` — David Mitchell | `analyst` | No (correct) | 45 price targets, 26 coverage, 2 workflows, 2 lists |
| `demo-pm-456942a9@…` — Emily Thompson | `pm` | **Yes** | 14 targets, 12 coverage, 3 workflows, 3 lists |
| `demo-cio-456942a9@…` — Margaret Chen | `cio` | No (correct) | 9 targets, 7 workflows, 4 lists |

The PM seat's execute authority comes from the `portfolio_team` branch of
`user_has_portfolio_execute_authority`, **not** from
`portfolio_memberships.is_portfolio_manager` (which is `false` for all three).
Checking only the latter gives a false "the PM seat has no authority" reading.

**Do not record from the founder's seat.** `elockenvitz@yahoo.com` is an active
Brightwater member with org-admin and PM rights but **zero** research content —
0 price targets, 0 coverage, 0 lists. Every personal surface renders empty.

## Opening frames that are actually populated

Alphabetical order puts **ANT (Anthropic, PBC)** first in every asset table, and
ANT has 21 price rows against 506 for every other name, so it shows `no history`
and a blank sector. It is deliberate content for the "new listing" story, not a
defect — but it should not lead a flagship frame.

| Surface | Open it this way |
|---|---|
| All Assets | Assets → **Research** → **Needs attention (22)**. Rows 2-7 (COST, META, NFLX, PG, WMT, AAPL) all carry a view, case age, evidence count, a named change and an owner. |
| Portfolio | Brightwater Global Equity → **Overview**. $243.4M, +$3.2M today, 20 positions, 5 portfolio signals, clean sector allocation. |
| Positions | Portfolio → **Positions (20)**. Filters: All / Contributors / Detractors / Largest / Big Movers / Gainers-Losers / Stale Research. |
| Pipeline | **Pipeline** tab. Exploring 7 / Researching 3 / Developing 6 / Ready to Recommend 3, with a "Decision Inbox 3 pending" bar. The single best screen in the product. |
| ACT AI | Sparkle icon, top right. Opens with four context-grounded prompts and sends nothing. |

## Figures verified on 19 Dec

Arithmetic reconciles independently — safe to state on camera.

- Portfolio: MKT VALUE **$243.4M**, TODAY **+$3.2M (+1.35%)**, UNREALIZED P&L **-$3.0M**, RETURN ON COST **-1.23%**, **20** positions vs SPY.
- AAPL: 55,367 sh × ($328.99 − $250.42) = $4,350,185 against $4,350,462 shown (avg-cost rounding); return 31.4%; weight $18.2M/$243.4M = 7.5%. All three agree.
- ASML: 5,712 sh × −$592.82 = −$3,386,186 against −$3,386,188 shown; −29.8%.
- GOOGL blended view **$279.75** = 0.25×340 + 0.55×285 + 0.20×190, exactly.
- MSFT ladder: Bull **$620** (25%), Base **$500** (55%), Bear **$380** (20%).
- NVDA ladder: Bull **$240** (25%), Base **$150** (55%), Bear **$85** (20%).

The book is **not** uniformly underwater: AAPL +31.4%, CAT +46.8%, AMZN +18.5%,
AVGO +16.3%, GOOGL +14.2% against ASML −29.8%, NVDA, TSM, UNH. The Portfolio
Signals panel surfaces drawdowns by design — it is not the whole book, and
narration should not imply it is.

## ACT AI

Quota at the time of writing: **40 of 40 requests used**, but only **$0.79 of
the $2.00** budget spent. The request counter is the binding limit, not money.
At ~$0.0198 per request the approved $2 cap covers roughly 100 requests.

The panel's own suggested prompts are the best demonstration material because
they are grounded in real firm state:

1. "Summarize the recommendations waiting for a decision" — *3 in your decision inbox, the longest for 18 days*
2. "Which of my ideas are ready to recommend, and what is the case for each?" — *1 of your ideas is at ready to recommend*
3. "What is holding up GE, and what would move it forward?" — *GE has not moved stage in 47 days*
4. "What is left to finish on PG?" — *1 of your requirements is still open*

**Until the quota is raised, do not send an ACT AI request on camera.** Staging
runs `ai-chat` v10, which has no `request_limit_reached` branch, so an exhausted
quota there still renders "AI features are not enabled for your organization" —
false, since `platform_ai_enabled` is `true`. Production's v45 fixes this.

## Avoid on camera

- The **account chip** reads "Investor" for every seat, including the PM and CIO. `Header.tsx:959` renders `userDetails?.user_role`, and no table has a `user_role` column — the fallback is unconditional. It sits in the always-visible desktop header, so it cannot be dodged by not opening the menu. Do not narrate a seat's job title against this chip.
- **GOOGL case history**: two `is_official` Base cases, $185 (PM, 2025-08-01) and $285 (analyst, 2026-12-03). Surfaces that pick "newest" and surfaces that pick "official" can disagree. The blended VIEW column is correct; a case-history panel may not be. AMZN has the same duplication at Bear but both rows are $195, so it is invisible.
- **Alphabetical sorts** that lead with ANT.
- **Tab switches** remount the workspace pane; expect a brief "Loading…". Pause between surfaces rather than cutting on the switch.

## Reset

Nothing in the sequences above writes. Specifically: opening ACT AI sends no
request; the Pipeline and Positions views are read-only; the "Needs attention"
filter is client-side. Opening **Trade Lab** auto-creates a simulation — it is
not in any sequence here for that reason.

## Known limitations

- Analyst and CIO seats need the founder to sign in; a password cannot be typed on their behalf.
- Mobile was not verified at any viewport.
- `MobileRatingField.tsx` still carries the old "Nobody has rated" copy; the desktop fix landed, mobile did not.
