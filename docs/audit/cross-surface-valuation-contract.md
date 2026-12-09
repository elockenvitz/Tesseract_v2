# The cross-surface portfolio valuation contract

**P0.** Measured 2026-12-08/09 against production, read-only, on Global Equity
Core (`b7764e0d-add9-4a28-902b-5c91574213cc`, Tesseract Demo).

Both figures in the original finding have been **independently reproduced from
their own inputs**, not taken from either surface's own report.

---

## 1. What the two numbers are

| | value | what it is |
|---|---|---|
| "book mark" basis | **250,001,554.45** | `sum(shares × portfolio_holdings.price)` over the latest snapshot, 2026-11-30 |
| "resolved" basis | **294,496,409.40** | the same shares against `price_history_cache` latest closes, 2026-12-04 |

The second matches, to the cent, the `baseline_total_value` Trade Lab actually
persisted in simulation `3743f3db-917b-4cd3-9cf5-3d92acffdde0`
(294,496,409.40144956). So the reproduction is exact, and the gap is 17.8%.

## 2. The finding that explains it

**`portfolio_holdings.price` is not a mark. It is the acquisition cost.**

    Global Equity Core:  59 of 59 rows have price = cost, to the cent.

Not approximately. Identically, on every row.

Across the whole database, latest snapshot per portfolio:

| org | rows | `price = cost` | |
|---|---|---|---|
| Kappy Capital | 104 | 104 | 100% |
| Tesseract Demo | 70 | 70 | 100% |
| **Tesseract** | 50 | 24 | **48%** |
| Petrini / QA / Tails / Barbero / Daniil / … | 35-36 each | all or nearly all | 94-100% |

**This is systemic, not a demo artifact.** Thirty organizations, and the only
one with substantial variation is the founder's own `Tesseract` org, where
real trades have moved marks through `apply_trade_to_holdings`.

So the "book mark" basis is, in practice, **total cost basis** nearly
everywhere in this database.

## 3. The contract, traced per surface

| | accept-sizing / Decision Inbox | Trade Lab baseline |
|---|---|---|
| **holdings source** | `portfolio_holdings`, latest snapshot | same |
| **quantity basis** | `shares` as filed | same |
| **price source** | `portfolio_holdings.price` | `price_history_cache` via the resolver, `markFor` |
| **observation date** | 2026-11-30 (snapshot date) | 2026-12-04 (latest close) |
| **cash** | at par, `price = 1.00` | at par, via `isCashLine` → `priced: true` |
| **denominator** | sum over all 59 rows, cash included | identical, cash included |
| **currency** | one currency, USD (cash NULL) | same |
| **corporate actions** | none applied | none applied |
| **missing price** | **fails closed** — refuses to convert a weight into shares | marks the row `unpriced`, excludes from the total, reports partial |
| **declared basis** | `priceBasis: 'book_mark'`, explicit | `originsUsed`, explicit |

**Both surfaces label their basis.** This is not a silent divergence, and
`accept-sizing.ts` carries a written rationale for using the snapshot plus a
safeguard about `apply_trade_to_holdings` re-dating marks. It was a decision,
not an accident.

The denominators are therefore **compatible in construction** — same rows,
same cash treatment, same currency — and differ **only** in the price source
and its observation date.

## 4. NVDA 178.60 vs 138.81 is not a defect

Per the standing instruction not to classify a historical loss as defective
merely because it differs from market price:

    NVDA  cost 178.60   market 138.81   -22.3%

178.60 is a true acquisition cost. 138.81 is a true close for 2026-12-04.
**This is a real 22% loss, correctly recorded on both sides.** It is not a
split (the ratio is 1.287, not a round factor), not a currency error (both
USD), and not stale ingestion.

The same holds the other way: AAPL +25.1%, MSFT +16.8% are real gains.

## 5. Why this is P0 and not cosmetic

Sizing the **same** target weight of 6.08% on each basis:

| symbol | price move | shares, cost basis | shares, market basis | difference |
|---|---|---|---|---|
| **NVDA** | **-22.3%** | 85,107 | **128,992** | **+43,885 (+51.6%)** |
| MSFT | +16.8% | 39,460 | 39,790 | +329 (+0.8%) |
| AAPL | +25.1% | 54,975 | 51,769 | -3,206 (-5.8%) |

A 51.6% difference in the size of a real trade, roughly $6.1m of NVDA at the
market price.

**And MSFT at 0.8% is exactly the misleading case.** My original "the two
surfaces agree to six decimals" conclusion was drawn on MSFT, whose price
happened to move nearly in step with the book. The agreement was a
coincidence of one name. Any regression test for this must use a name whose
price diverged from the book, which is why NVDA is the fixture below.

## 6. What is wrong, stated precisely

Not "Trade Lab disagrees with the Decision Inbox". Three separate things:

1. **A current-weight claim computed on an acquisition-cost basis.**
   `sizing_context.currentWeight` on MSFT's request is 3.0999162453531683,
   which reproduces exactly as `7,749,838.80 / 250,001,554.45` — cost over
   cost. The field is named `currentWeight`; the number is a cost-basis
   weight. **The label overclaims.** This is the defect of the three.
2. **A missing marking process.** Nothing periodically writes a mark into
   `portfolio_holdings.price`. It is set at acquisition and then only moved by
   `apply_trade_to_holdings`. A field named `price` that holds cost will be
   read as a price by every future consumer.
3. **Two observation dates for one as-of.** Even with correct marks, 11-30 and
   12-04 are different days. The resolver's close is also **2 trading days
   stale** as of 2026-12-09 (12-04 was a Friday; 12-07 and 12-08 are missing).

## 7. What must NOT change

- MSFT's stored `submission_snapshot` is an **immutable historical record** of
  what the analyst was shown on 2026-11-30. It stays exactly as it is. The
  weight in it was computed on the wrong basis, and that is now a documented
  fact about that record, not a reason to rewrite it.
- `cost` is the acquisition cost and is correct. No backfill.
- No production holdings, trades or decision records were or will be modified.

---

## The founder decision

The stated product principle — current sizing, exposure and simulation should
share one explicitly defined valuation basis for the same portfolio and
as-of date — settles the **direction**: a current recommendation must not be
sized off acquisition cost. It does not settle the **mechanism**, and the
mechanism has consequences, so here are the three real options.

### (a) Size off the resolver, fail closed on a missing or stale price
Point every current-valuation surface at the existing resolver. No new
authority; it already is the authority, and `accept-sizing` already refuses
rather than guesses when a price is absent.

- Correct in principle and consistent across surfaces immediately.
- **Changes the size of real trades.** NVDA would size 51.6% larger.
- Depends on cache coverage. 16 template symbols currently have no cached
  price at all, so those positions would block sizing rather than mis-size it.
  That is the right failure, but it is a visible one.

### (b) Keep the book-mark basis and institute a marking process
Write a genuine mark into `portfolio_holdings.price` on a schedule, so the
field means what its name says.

- Preserves the existing basis and the `apply_trade_to_holdings` safeguard.
- Does not change any sizing code.
- **Is new recurring infrastructure**, and until it runs the basis stays cost.
- Needs a decision about what to do on a day with no price.

### (c) Rename rather than re-base, and surface the basis
Leave both bases, stop calling a cost-basis number "current", and show the
basis and as-of date wherever a weight is displayed.

- Smallest change, no financial behaviour altered, ships fastest.
- **Does not fix the sizing difference.** A PM accepting a recommendation
  would still get a trade sized off cost.
- Honest, but it makes the problem legible rather than absent.

**My recommendation is (a) for the sizing path specifically, with (c) applied
to every display immediately as it is independent and carries no financial
risk.** (b) is worth doing eventually but is infrastructure, and it is not
what stands between a PM and a correctly sized trade today.

I am not implementing (a) without your word, because it changes the number of
shares a real accepted recommendation turns into.

### What I am doing without waiting

- A cross-surface regression test using NVDA, a name whose price diverged
  22% from its cost, so the test cannot pass on a coincidence.
- This document, and the tracker entry.

### Consumers still to be traced

Checked: `accept-sizing` / Decision Inbox, Trade Lab baseline.
Not yet traced: portfolio workspace, exposure, ACT AI, mobile sizing sheet
(`MobileSizingSheet` takes `portfolioTotalValue` from its caller, so it
inherits whichever basis that caller used).
