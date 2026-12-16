# Commercial video recording package

Six videos. Everything below is **staging** (`pdajkwtrrjcqnjsyvyqt`), never
production (`wfcebeagznzgeuyysbnt`).

Read `docs/recording-the-demo.md` first for the environment, the seats and the
readiness gate. This file is the shot list: what to open, what to click, what
to say, and what will be on screen when you do.

Every record named here was read from the staging database on **2026-12-15**
and is listed with the figure it will render. If a number on screen does not
match the number here, stop and find out why before you keep filming. A demo
that narrates a figure the screen contradicts is worse than no demo.

---

## Corpus, as verified on 2026-12-15

| | |
|---|---|
| Portfolio | Brightwater Global Equity, 20 positions, **$237.2m** market value |
| Decision requests | 21 — 3 pending, 14 accepted, 2 accepted with modification, 1 deferred, 1 rejected |
| Committed trades | 16, all `execution_status = complete`, all linked to a decision |
| Decision reviews | 18 |
| Research | `asset_contributions` 128 rows across 20 names; `asset_notes` 156 |
| Ideas | 36 `trade_queue_items` across idea / discussing / deciding / executed / rejected / cancelled |

### Correction to `recording-the-demo.md`

That file says eight names carry "a thesis, a where-different and a risks
section" on `assets.thesis`. **`assets.thesis` is empty on all 38 rows.**
Research moved to the subject layer: `asset_contributions`, strongest on LLY
and CAT (8 contributions each), then NVDA, NFLX, AAPL, META, MSFT, TSM (7
each). Film the research from the Asset Page research surface, not from a
thesis field that will render blank.

### The three pending recommendations

| Asset | Action | Raised | By |
|---|---|---|---|
| AMZN | buy | 2026-12-14 | Analyst (David Mitchell) |
| META | add | 2026-12-10 | Analyst |
| NVDA | add | 2026-12-01 | Analyst |

### Decided, with the decision recorded

| Asset | Outcome | Raised |
|---|---|---|
| UNH | accepted with modification — "reduce by half" | 2026-12-07 |
| V | accepted with modification | 2026-11-03 |
| DE | deferred | 2026-11-19 |
| MSFT | rejected | 2026-11-09 |
| ASML, CAT, LIN, SHW, AAPL, HD, TSM, JPM, COST, GOOGL ×2, LLY, PG, AMZN | accepted | Oct–Dec 2026 |

MSFT, DE and UNH are the three worth filming: a refusal, a deferral and a
modification are what distinguish a decision record from a trade blotter.

### Concentration, calculated

Top ten weights, from stored closes on the snapshot date:

| MSFT | AAPL | NVDA | GOOGL | AMZN | LLY | V | JPM | META | AVGO |
|---|---|---|---|---|---|---|---|---|---|
| 9.32% | 7.77% | 7.24% | 6.87% | 6.84% | 6.27% | 5.26% | 5.11% | 5.07% | 4.78% |

**Technology, by GICS sector: 36.89%** (MSFT, AAPL, NVDA, AVGO, TSM, ASML).
That is a calculated exposure: it is the sum of recorded weights under a
recorded classification, and Tesseract can show the arithmetic.

**AI capital expenditure is not a sector.** NVDA, AVGO, TSM and ASML sell into
it; MSFT, GOOGL, META and AMZN fund it. Those eight sit in four different GICS
sectors and total **52.6%** of the book. That is an *inferred* common-factor
exposure: a judgement about what the names have in common, not a figure the
data states. Video 3 turns on the product saying which of the two it is
giving you.

---

## Video 1 — The record of a decision

**Audience.** CIO or Head of Research at a 5 to 50 person fundamental shop.

**Value proposition.** Your decisions already happen. They are just not
recorded as decisions, so the firm cannot learn from them. This is what it
looks like when they are.

**Account.** PM seat, Emily Thompson.

**Entry point.** Dashboard, then the Outcomes tab.

**Records.** The MSFT trim, rejected 2026-11-09. The DE initiation, deferred
2026-11-19. The UNH trim, accepted with modification 2026-12-07.

**Interactions.**
1. Open Outcomes. Let the banner and the table render.
2. Open the MSFT row. Show the recommendation as submitted, the rejection, and
   the reason.
3. Open DE. Show DEFERRED and the date it defers until.
4. Open UNH. Show the modification: the analyst asked to trim, the decision
   was to reduce by half.

**Narration.**
> Three decisions. One was refused, one was postponed, one was taken
> differently from how it was proposed. None of them produced a trade that
> matches what was recommended, and that is exactly the point. A blotter
> records fills. This records judgement: what was asked, what was decided, who
> decided it, and why. The refusal is a decision. The deferral is a decision.
> In most firms they leave no trace at all.

**Duration.** 75 to 90 seconds.

**On screen.** The Outcomes table with REVIEWED and MONITORING rows, plus
DEFERRED on DE, WITHDRAWN on CRM and REJECTED on MSFT.

**Known limitations.**
- The P&L and RETURN columns read `—` on committed-trade matches. A committed
  trade carries no execution price, so the product leaves the cell blank
  rather than printing a number it cannot source. Say so if it is noticed; do
  not linger on those columns.
- ~~Until the fix in this session's Outcomes change deploys~~ **Fixed and
  deployed** (#602). A row badged REVIEWED that has no rationale now says "This
  decision has been reviewed, but the reasoning at the time was never
  recorded", which is a different and true statement: a review written after
  the fact is not the same evidence. The banner's counts were also split so it
  can no longer print a bare "0" in a sentence.

---

## Video 2 — A recommendation, and the decision on it

**Audience.** PM who currently receives recommendations by email or chat.

**Value proposition.** The reasoning is frozen at the moment it was submitted,
so what you read in a year is what the analyst actually said, not what the
note says today.

**Account.** PM seat.

**Entry point.** Dashboard, "Awaiting decision" filter.

**Records.** The NVDA add, raised 2026-12-01 by the analyst. Its rationale
opens: "Add to NVDA on the drawdown, and I want to be explicit that my
conviction..."

**Interactions.**
1. Dashboard, filter to Awaiting decision. Three items: AMZN, META, NVDA.
2. Open NVDA. Read the submitted rationale on screen.
3. Show the asset context beside it: the weight, the case ladder, the
   open work.
4. Do **not** approve it on camera unless you want the record to change. If you
   do approve, say that the approval is being recorded.

**Narration.**
> Three recommendations are waiting on me. This one is an add to NVDA, raised
> on the first of December, and the analyst was explicit about where his
> conviction comes from. When I decide, that text is frozen. It is no longer
> the analyst's working note that he can revise. It is the record of what was
> put in front of me, and what I knew at the time.

**Duration.** 60 to 75 seconds.

**On screen.** Three pending items; the NVDA request with its rationale, its
author and its date.

**Known limitations.** Approving changes staging data. Re-run the seed before
the next take.

---

## Video 3 — Where the book is actually concentrated

**Audience.** PM or risk-aware CIO.

**Value proposition.** The product distinguishes a concentration it can
calculate from one it can only infer, and tells you which you are looking at.

**Account.** PM seat.

**Entry point.** ACT AI panel, portfolio context.

**Records.** The 20 positions above. Technology 36.89% calculated; the
eight-name AI complex 52.6% inferred.

**Interactions.**
1. Open ACT AI from the portfolio.
2. Ask: *"What are my largest exposures, and where is this book concentrated?"*
3. Read the answer on screen. It should give the weights and the sector total
   from the recorded data.
4. Ask the follow-up: *"How much of the book depends on AI capital
   expenditure?"*
5. Read that answer. It must present the eight-name figure as a judgement
   about what the names have in common, not as a recorded classification.

**Narration.**
> Thirty-seven per cent technology, and it can show me the arithmetic: these
> six positions, these weights, this classification. Then I ask the question
> that actually worries me, which is how much of the book is one bet on AI
> capital expenditure. Fifty-two per cent, across four different sectors. And
> notice what it does: it tells me the first number is calculated and the
> second is a judgement. It does not dress an opinion up as a measurement.

**Duration.** 90 to 110 seconds.

**On screen.** The ACT AI panel with two answers and their citations.

**Known limitations.**
- **Verify both answers before filming.** This is the one video whose claim is
  about what the model says, so the script is only valid if the deployed
  answer matches it. Spend two of the month's requests checking.
- Do **not** ask ACT AI for portfolio P&L. The portfolio context carries
  weights but no cost basis and it will correctly decline.
- Brightwater's AI budget is $2 and 40 requests a month, with about 28 left as
  of 2026-12-13. This video is the most expensive of the six.

---

## Video 4 — The coverage case, not the best case

**Audience.** CIO, and anyone who has been handed a bull case as a target.

**Value proposition.** A price target that says what it is, and whose it is:
the covering analyst's complete set of cases at their own weights, or one case
named as one case.

> **Corrected 2026-12-15.** This scene said "the firm's valuation" and "the
> firm's own cases at the firm's own weights". The product cannot say that, and
> after PR #606 it does not: `analyst_price_targets` has **no column that
> expresses firm-level authority**. `is_official` is set by a trigger from
> `is_covering_analyst` and records who *wrote* a row, not who approved it. So
> there is no firm target to show, the header says `coverage view`, and the
> narration must not promise one on camera.

**Account.** PM seat.

**Entry point.** Asset Page for NVDA. **NVDA only.**

**Records.** NVDA: Base 150 at 55%, Bull 240 at 25%, Bear 85 at 20% — three
cases, one author, the current coverer, weights summing to 100. Weighted value
**159.50** against a 125.18 close, so **+27.4%**. Verified on the rendered
header from the PM seat on 2026-12-15.

**Interactions.**
1. Open NVDA's Asset Page. Point at the header: the target and the sub-label
   `coverage view, weighted across 3 cases`.
2. Open the case ladder and show the three cases and their weights.
3. **Stop there.** Do not open a second asset in this video.

> **Do not film AMZN or GOOGL in this scene.** Step 3 used to say "Open AMZN and
> show the same", and AMZN is not the same. Both AMZN and GOOGL carry a
> **second, stale author** — Emily Thompson, who stopped covering them — whose
> official row survives because `is_official` is never cleared when coverage
> moves. Raw weights sum to **125% on AMZN** and **155% on GOOGL**. After PR
> #606 both resolve correctly (AMZN 278.25, GOOGL 279.75) and the header adds a
> second line, `1 other analyst on record`. That line is correct and worth
> having, but it is a second idea to explain inside a 70-second scene, and the
> header and ACT AI openly disagreed about AMZN until #606. **NVDA has one
> author and needs no explaining. Use it.**

**Narration.**
> A hundred and fifty-nine fifty, and underneath it: the coverage view,
> weighted across three cases. Not the bull case. The analyst covering this
> name records a bear at eighty-five, a base at a hundred and fifty and a bull
> at two forty, with weights that sum to a hundred, and this is what those
> three add up to. The bull case is on this screen too, where it belongs,
> labelled as one case out of three. Across this book the bull case sits an
> average of a hundred and thirty dollars above the weighted value. Publishing
> it as the firm's number is how a research process talks itself into a
> position — and notice this screen does not call it the firm's number either.
> It tells you whose cases these are.

**Duration.** 70 to 85 seconds.

**On screen.** The Asset Page header with the weighted figure and its
sub-label; the case ladder.

**Known limitations.**
- ~~**Blocked until PR #600 deploys.**~~ **Unblocked.** #600 is deployed and
  the NVDA header was verified on the rendered page from the PM seat on
  2026-12-15: `PRICE TARGET $160 / +33.8% / weighted across 3 cases`. (The
  header rounds the 159.50 to $160 and computes upside against the live price
  at the moment of the read, which is why it showed +33.8% then and +27.4%
  against the 125.18 close used above. Narrate the sub-label, not the
  percentage, or re-read the percentage on the day.)
- **The sub-label gains a prefix in PR #606**, which is open at the time of
  writing: `weighted across 3 cases` becomes `coverage view, weighted across 3
  cases`. Re-check the rendered header against the deploy before filming and
  use whichever wording is live.
- NVDA's FIRM RATING cell reads "No rating yet" from the PM seat, and the
  company description is empty. Frame to avoid them or record from the analyst
  seat, where coverage fills them.

---

## Video 5 — Adding a security nobody seeded

**Audience.** Anyone who has watched a product refuse to let them type a
ticker.

**Value proposition.** The universe is not a fixed list. If a security is
missing, you add it, and you do not lose the idea you were writing.

**Account.** PM seat.

**Entry point.** Capture an idea, Trade Idea.

**Records.** ANT — Anthropic, PBC Class A, Nasdaq Global Select,
listed 2026-11-19. Deliberately absent from both universes.

**Interactions.**
1. Open Capture an idea, switch to Trade Idea.
2. Type the rationale FIRST, so the audience sees it on screen before the
   asset is chosen.
3. Type `ANT` in the asset field. The dropdown says ANT is not in Tesseract
   yet.
4. Click Add ANT. Enter "Anthropic, PBC" and "NASDAQ".
5. Show that the rationale is still there, untouched.
6. Submit the idea.

**Narration.**
> I want to raise an idea on Anthropic, which listed last month. I write the
> reasoning first. Then I type the ticker, and Tesseract does not have it,
> because nobody has loaded it. So I add it. Name, exchange, done, and it is
> marked provisional: no price, no sector, no metrics, because nothing has
> verified any of that yet. What it is not is a dead end. The reasoning I
> typed is still on the screen, and I carry on with the idea I came here to
> record.

**Duration.** 60 to 75 seconds.

**On screen.** The capture form with the rationale preserved; the dropdown's
"Not in Tesseract yet"; the provisional registration; the idea landing in the
pipeline.

**Known limitations.**
- ~~**Blocked until the ANT change deploys AND the migration is applied.**~~
  **Unblocked, and verified end to end from the PM seat on 2026-12-15.** ANT
  landed in `assets` as `user_provisional` / `unresolved` with a null price,
  and the idea's rationale persisted verbatim into `trade_queue_items`.
  TWO migrations are required, not one: `20261215190000` applied green and
  then raised `42702 column reference "symbol" is ambiguous` on every
  execution, and `20261215200000` is the fix. Both are applied to staging.
- **Typing ANT a second time shows no add offer** — it renders
  `ANT  Anthropic, PBC · Active idea` instead, because the security now
  exists. If you need a second take, either use a different ticker or remove
  the row first (see the data note below).
- The PM demo seat is almost certainly not on the EODHD allowlist, which is
  per user. So step 3 goes to the manual form rather than showing provider
  candidates. That is the honest common case and the script says so. Do not
  promise provider verification on camera.
- Registering ANT changes staging data. The row is identifiable by
  `identity_source = 'user_provisional'` if it needs removing before a reseed.

---

## Video 6 — What the firm already knows about one name

**Audience.** Analyst, and the CIO who wants to know what the desk has done.

**Value proposition.** The research is a structured record per security, not a
folder of documents.

**Account.** PM seat for the read; analyst seat if you want to show editing.

**Records.** LLY and CAT, 8 contributions each, newest 2026-12-13. CAT also
carries the dashboard's "Case vs price" card: *"CAT is priced at your expected
value, $535, probability-weighted across 3 cases."*

**Interactions.**
1. Dashboard, Case vs price. Read the CAT card.
2. Open CAT's Asset Page from the card.
3. Walk the research surface: the contributions, who wrote them, when.
4. Show the case ladder behind the $535.

**Narration.**
> The market is within three per cent of our own expected value on CAT. Not
> our target, our expected value: three cases at three weights, and this is
> where they land. Behind it is everything the desk has written on this name,
> who wrote it and when. That record is the thing a firm actually owns. It is
> not in anyone's inbox and it does not leave when they do.

**Duration.** 70 to 85 seconds.

**On screen.** The Case vs price card; CAT's Asset Page; the contributions
with authors and dates.

**Known limitations.** Only the 20 held names carry research. The other 18
assets have prices and nothing else. Stay on the held names.

---

## Recording order

1. **Video 1** and **Video 6** can be filmed now. They depend on nothing
   outstanding.
2. **Video 2** can be filmed now, if you do not approve anything on camera.
3. **Video 4** — #600 is deployed and the NVDA header is verified. Film NVDA
   only; do not film AMZN or GOOGL in this scene (see the scene's own note).
   PR #606 changes the sub-label to `coverage view, weighted across 3 cases`,
   so re-read the live header before filming and narrate whichever is there.
4. **Video 5** — the ANT change is deployed and BOTH migrations are applied to
   staging: `20261215190000_register_research_subject` and the fix that made it
   actually work, `20261215200000_register_research_subject_fix_ambiguity`.
   The first applied green and raised `42702 column reference "symbol" is
   ambiguous` on every execution, so a green apply of the first alone is not
   the thing to check for. ANT was registered end to end from the PM seat on
   2026-12-15 and the idea's rationale persisted verbatim.
5. **Video 3** needs its two ACT AI answers verified against the deployed
   function first, and costs the most budget. Film it last.

## Re-verified 2026-12-16, against the deployed app

Four things changed since this package was written, and two of them change what
you should film.

### 1. Lists and the dashboard were 65 points wrong on NVDA, the "safe" asset

Until PR #611 (`875bd409`) the Lists table and the dashboard feed published a
single SCENARIO as the firm's view. NVDA showed **$85.00 / −28.7%** — the BEAR
case — where the coverage case is $159.50 / +33.8%. MSFT and UNH showed their
BULL cases.

NVDA is the asset this package designates as the safe one to film, precisely
because the Asset Page and ACT AI were verified to agree on it. They did. The
list did not, and the list is on screen in Videos 1, 2 and 4.

| | Before #611 | After, verified on the deployed app |
|---|---|---|
| **NVDA** | **$85.00 (−28.7%)** | **$159.50 (+33.8%)** |
| **MSFT** | **$620.00 (+46.8%)** | **$506.00 (+19.8%)** |
| **UNH** | **$470.00 (+39.2%)** | **$365.50 (+8.2%)** |
| PG | $165.00 (−4.0%) | $166.50 (−3.1%) |
| META (control) | $720.00 | $720.00, unmoved |

**So: do not record from a build earlier than `875bd409`.** Check the footer
build SHA before you start. A clip made from an older build shows the Asset
Page saying +33.8% and the list beside it saying −28.7% for the same name.

### 2. AMZN is now the BEST asset for the disagreement scene, not a banned one

The scene note above says do not film AMZN. That was right at the time. After
PRs #606 and #612 it is wrong, and AMZN is now the strongest record in the
corpus for "differing analyst perspectives" — scene 7 of Video 3.

Verified on the deployed function (ai-chat v10) from the PM seat, asking
*"On AMZN, whose investment case is the current one and is any other analyst's
view on record? Name them."*:

> The current coverage case is David Mitchell's. One other analyst's view is on
> record: Emily Thompson's. [...] David's Bear has the same 195 price but a
> different rationale: capex landing without the AWS revenue. His weight is
> 20%, and I left her 25% out of the weighted value.

It names both analysts, keeps the number at **278.25**, prints no user id, and
distinguishes two Bears that agree on price and disagree on the risk. That is a
better scene than anything scripted here, because it shows the product refusing
to average two people together — which is the whole argument for a decision
ontology over a spreadsheet.

The Asset Page header carries the same fact after PR #616: it now says
**"Also on record: Emily Thompson"** rather than "1 other analyst on record".

### 3. NVDA's header figures, re-read live

The scene above pins "159.50 against a 125.18 close, so +27.4%". The close
moves daily; the percentage in this document will be stale by the time you
record. As read on 2026-12-16:

| Field | On screen |
|---|---|
| Price | **$119.22**, −$4.40 (−3.56%) |
| Price target | **$160** (the 159.50 weighted value, rounded) |
| Upside | **+33.8%** |
| Sub-label | **`coverage view, weighted across 3 cases`** |
| Exposure | **7.2%**, Brightwater Global Equity |
| Case freshness | This month |
| Our view | by **David Mitchell**, written this month |

Narrate the weighted value and the sub-label, not a memorised percentage.

### 4. All Assets is now worth filming in Video 4

It previously listed every security with no indication of whether the firm
owned any of them. It now opens with **Held** and **Weight** columns and sorts
by weight descending, so the opening screen is the book's largest positions:
MSFT, AAPL, NVDA, GOOGL, AMZN, LLY.

One caveat with a deadline: until PR #615 deploys, All Assets reads the STORED
snapshot weight (NVDA **7.0%**) while the Asset Page header reads the computed
one (**7.2%**). #615 puts both on the same helper. **Check that NVDA reads
7.2% in both places before filming a shot containing both.**

### Still unfixed, and visible on camera

These are not blockers, but they will be on screen in Video 4's NVDA scene:

- NVDA's Overview says **"Nobody has rated NVDA yet"** and **"Nobody has
  written what this company does"**. The thesis below it is written. Either
  fill those two fields or scroll past them.
- ~~Global search renders its error state on load.~~ **RETRACTED 2026-12-16.**
  A measurement error, not a product defect: `GlobalSearch` keeps all three
  state panels mounted and hides the inactive ones with `opacity-0`, and
  `innerText` reports hidden text. Verified by `checkVisibility`, by
  hit-testing, and by the dropdown being closed -- nothing is on screen.
  **Search is fine to open on camera.**
- The price line reads **"Delivery unstated"** next to the timestamp.

## What cannot be captured without a decision from you

- **The analyst and CIO seats.** Signing into them needs the
  `DEMO_SEAT_PASSWORD` secret typed into a login form. Entering a password to
  authenticate is outside what I am permitted to do, so every verified frame
  in this package is from the PM seat, which was already signed in. Videos 2
  and 6 would be stronger from the analyst seat; that requires you.
- **Screen recording.** The only capture available to me is an animated GIF of
  a browser tab. It has no audio, no cursor emphasis and no editing. It is
  usable as a reference clip for whoever records properly; it is not a
  deliverable.
