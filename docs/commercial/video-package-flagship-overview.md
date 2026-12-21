# Video 1 — Flagship Tesseract overview

**Target 100 seconds.** Record from the Brightwater PM seat (Emily Thompson) on
`tesseract-platform-staging.netlify.app`. Every figure below was verified on the
released build on 19 Dec 2026.

## Purpose and audience

For an institutional buy-side viewer — a CIO, a director of research, a PM — who
has 100 seconds and has seen a dozen "AI for investing" tools. The job is not to
show features. It is to make one claim and prove it on screen:

> A firm's investment reasoning is an asset. Today it lives in email, chat and
> people's heads, and it is lost the moment the decision is made. Tesseract
> captures it as structured records, so a firm can look back at *why* it decided
> something and judge the decision separately from the outcome.

Everything in the cut serves that claim. The product's own phrase for this is
the decision ontology: typed, linked records rather than free text.

## Opening narrative

Open on the **MSFT Decision Timeline**, not on a dashboard. Most products open
on a dashboard and every viewer has learned to discount it. Opening on six dated
events — an idea, a recommendation, a rejection with reasoning, a review that
separates decision quality from outcome — states the thesis before a word of
voiceover lands.

## Voiceover script

Written to be read at roughly 150 words per minute. Pauses marked `//`.

> Every investment firm makes hundreds of decisions a year. //
> Almost none of them can explain, eighteen months later, *why*.
>
> This is Microsoft, in a real book. // In October, an analyst proposed
> trimming it — and wrote down the reason. Azure's AI contribution is disclosed
> as growth, not as a level, so the return on that spending can't be verified
> from outside.
>
> In November, the portfolio manager said no — and wrote down *that* reason.
> Insufficient disclosure is an argument for waiting for the next print, not
> for selling ahead of it.
>
> In December, the CIO reviewed the decision. // Not the outcome — the
> decision. "Good decision, incomplete outcome. Those are different things."
>
> That chain is the product. //
>
> It starts in the pipeline, where ideas carry conviction and age, and
> somebody's name. // It runs through the research — a thesis, where the firm
> differs from consensus, the risks, and a bull, base and bear case with
> probabilities that have to sum to a hundred.
>
> It lands in the book. Two hundred and forty-three million dollars, twenty
> positions, with each one's exposure traceable to the case behind it. //
>
> And because the reasoning is structured rather than written in an email,
> you can ask across it. // Not a chatbot — questions grounded in the firm's
> own record. Three recommendations are waiting. The longest has been waiting
> eighteen days.
>
> Tesseract. // The decision operating system for investment teams.

**Word count ~255, which reads in about 100 seconds at this pace.** Trim the
pipeline sentence first if it runs long.

## Storyboard

| # | Dur | Screen | Navigation | Cursor | Narration |
|---|---|---|---|---|---|
| 1 | 0-18s | **MSFT → History**, Decision Timeline, 6 events | Already open at record start | Still, then slow scroll of the timeline | "Every investment firm… explain *why*." |
| 2 | 18-32s | Same, hovering the **Oct 20 IDEA** row | Hover only, do not click | Rest on the Oct 20 reasoning text | "This is Microsoft… verified from outside." |
| 3 | 32-44s | Same, hovering the **Nov 13 DECIDED Trim: Rejected** row | Hover only | Move down one row, rest | "In November, the portfolio manager said no…" |
| 4 | 44-54s | Same, hovering the **Sep 27 REVIEWED** row | Hover only | Rest on "Good decision, incomplete outcome" | "In December, the CIO reviewed the decision…" |
| 5 | 54-56s | — | — | — | "That chain is the product." Hold on the full timeline. |
| 6 | 56-66s | **Pipeline** tab | Click `Pipeline` in the tab bar | Sweep left to right across the four columns | "It starts in the pipeline…" |
| 7 | 66-78s | **MSFT → Research**, Firm view | Click `MSFT` tab, then `Research` | Rest on the Bull/Base/Bear cards, then the thesis sections | "It runs through the research…" |
| 8 | 78-88s | **Brightwater Global Equity → Overview** | Click the portfolio tab | Rest on the $243.4M tile, then Largest Positions | "It lands in the book…" |
| 9 | 88-96s | **ACT AI panel** open, prompts visible | Click the sparkle icon | Rest on "3 in your decision inbox, the longest for 18 days" | "And because the reasoning is structured…" |
| 10 | 96-100s | Logo / wordmark | — | — | "Tesseract. The decision operating system for investment teams." |

## Start and end states

- **Start**: MSFT tab open on **History**, scrolled to the top of Decision Timeline, ACT AI panel **closed**, the `All` filter selected (not Ideas/Decisions/Review).
- **End**: ACT AI panel open on the MSFT asset context, no prompt sent.

## Exact navigation

1. Sign in as the PM seat. Confirm the header reads `Brightwater Capital`.
2. Open MSFT. Fastest route: **Pipeline → the `ADD MSFT` card in Developing**, or search `MSFT` and press Enter.
3. Click **History**. Confirm `Decision Timeline 6 events` and the filter chips `All | Ideas 2 | Decisions 2 | Review 2`.
4. Record scenes 1-5 without clicking anything — hover only. A click opens a detail pane and breaks the shot.
5. Scene 6: click the `Pipeline` workspace tab. Allow ~2s for the pane to mount.
6. Scene 7: click the `MSFT` tab, then `Research`. **Verify no banner reads "AI features are not enabled"** (see Required state).
7. Scene 8: click the `Brightwater Glo…` tab. Allow ~3-6s; the portfolio pane is the slowest mount in the app.
8. Scene 9: click the sparkle icon. **Do not type. Do not send.**

## Figures spoken on camera

| Spoken | Verified |
|---|---|
| "$243 million, twenty positions" | MKT VALUE $243.4M, POSITIONS 20 |
| "down 12% from cost" | From David Mitchell's own thesis text |
| "three waiting, longest eighteen days" | ACT AI prompt subtitle, live |
| "sum to a hundred" | MSFT 25 + 55 + 20 = 100 |

MSFT's weighted target of **$506** is 0.25×620 + 0.55×500 + 0.20×380 exactly.
If the voiceover names it, that is the number.

## Required state before recording

**The ACT AI quota must be raised and staging's `ai-chat` redeployed first.**
Until then, MSFT → Research renders *"The summary could not be generated. AI
features are not enabled for your organization."* That is false — Brightwater is
entitled; it had used 40 of 40 requests — and staging's v10 function lacks the
corrected message. Scene 7 cannot be recorded over that banner.

## Editing

- No motion graphics, no kinetic type, no stock footage. The product is the visual.
- One transition style throughout: a 200ms cross-dissolve on tab changes. Hard cuts everywhere else.
- Cut the portfolio-tab mount delay in post; do not let a spinner reach the final cut.
- Caption the three timeline quotes as on-screen text, since the rendered font is small at 1080p.
- No music under the first 18 seconds. Let the timeline sit in silence.

## Language to avoid

No "AI-powered", "revolutionary", "supercharge", "10x", "unlock", "game-changing",
"harness the power of". The viewer is an institutional allocator; this register
reads as a tell. Say what the product records and what a user can ask of it.

## Current functionality vs vision

Everything in this cut is **shipped and recorded live**. Nothing is a mockup. Two
honesty constraints:

- Do not imply the AI *makes* decisions. It reads the firm's record and answers questions about it.
- Do not imply the book is real money.

## Synthetic-data disclosure

A persistent corner caption for the whole video:

> Demonstration data. Brightwater Capital is a fictional firm; positions,
> prices and research are synthetic and are not investment advice or actual
> performance.

The account chip reads **"Investor"** for every seat — a known cosmetic defect,
deferred to the January frontend backlog. Frame to keep the top-right chip out
of shot, or crop it, and never narrate a job title against it.
