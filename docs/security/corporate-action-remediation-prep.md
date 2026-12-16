# NOW / BKNG corporate action remediation — preparation

Prepared 2026-12-16 from production **reads only**
(`transaction_read_only = on`, verified). **Nothing here has been applied, and
the central finding is that most of it must not be applied yet.**

---

## The finding that changes the task

**`corporate_actions` exists on production and holds ZERO rows.**

The table is fully formed. It has exactly the columns this work needs:

```
action_type, effective_date, ex_date, record_date,
ratio_numerator, ratio_denominator,
verification_status, evidence_url, evidence_note, verified_by, verified_at,
provider, source_event_id, source_payload
```

Production therefore has the infrastructure for authoritative corporate-action
records and **no authoritative record of any corporate action whatsoever**.

That is the blocker, and it is the right answer rather than an obstacle to work
around. Adjusting a cost basis without a verified corporate-action record is
fabricating financial history. Every row below that is marked "do not remediate"
is marked that way for this reason, not for lack of effort.

---

## BKNG: already correct. Close it.

**BKNG needs no remediation.** A standing claim that it remains outstanding is
wrong, and this corrects it.

| Check | Production |
|---|---|
| Distinct `price` (cost basis) values across all holdings | **1** |
| That value | **199.4000** |
| Rows carrying anything else | **0** |

199.40 is 4985.00 / 25, the post-split basis the December correction
established. Every BKNG holding on production already carries it, in every
organization. There is nothing left to do.

---

## NOW: scoped, evidenced, and blocked on one record

| Check | Production |
|---|---|
| Distinct basis values | **2** — `188.4600` and `815.7000` |
| Rows at the corrected 188.46 | 3 (the Tesseract Demo org) |
| **Rows at 815.70** | **33** |
| Date range of those 33 rows | 2026-04-21 → 2026-11-20 |
| Organizations affected | 28 |

188.46 is 942.30 / 5, the post-split basis.

The December migration (`20261207230000`) corrected five rows by primary key in
one organization, and **says so in its own comment**: *"The same defect exists
in roughly 29 other organizations across eleven symbols, and those are NOT
touched."* This is a documented scope limit, not an oversight — and the count
is confirmed: 28 other organizations hold the same seeded portfolio.

### Why these 33 rows still cannot be corrected tonight

The arithmetic is obvious and that is exactly the trap. 815.70 / 5 = 163.14
would be the post-split basis **if** that lot predates the split **and** the
split is 5:1. Neither is established by anything in production:

- There is no `corporate_actions` row for NOW, so the ratio and the ex-date are
  not recorded anywhere a query can reach.
- 815.70 is not 942.30. These are different lots at different costs, so the
  demo org's corrected figure does not transfer.
- The 33 rows span April to November 2026. Without the ex-date, there is no way
  to tell which lots are pre-split and which are post.

### What unblocks it

One verified `corporate_actions` row for NOW, carrying `ratio_numerator`,
`ratio_denominator`, `ex_date`, and an `evidence_url` with
`verification_status` set by a human. Then the remediation is mechanical:
divide the basis of every lot dated before the ex-date by the ratio, leave the
rest, and assert the row count.

That record needs an authoritative source. I have not invented one.

---

## The other nine symbols: do NOT screen by magnitude

The migration's comment says eleven symbols. Here is why nine of them cannot be
identified from the data, and why any attempt would corrupt correct records.

Distinct cost-basis values per symbol on production, by the ratio between the
highest and lowest:

| Symbol | Distinct basis values | Lowest | Highest | Ratio |
|---|---|---|---|---|
| META | **4** | 100.00 | 612.40 | 6.124 |
| NVDA | 2 | 178.60 | 875.30 | 4.901 |
| **NOW** | 2 | 188.46 | 815.70 | 4.328 |
| V | 2 | 100.00 | 318.25 | 3.183 |
| AAPL | **7** | 175.50 | 340.84 | 1.942 |
| UNH | 2 | 331.80 | 585.60 | 1.765 |
| ADBE | 2 | 279.71 | 485.60 | 1.736 |
| AVGO | 2 | 178.90 | 308.05 | 1.722 |
| AMZN | **4** | 155.30 | 262.63 | 1.691 |
| SPOT | 2 | 325.80 | 533.11 | 1.636 |
| MNST | **3** | 53.20 | 77.56 | 1.458 |
| AXP | 2 | 245.60 | 353.67 | 1.440 |
| JPM | 2 | 185.60 | 248.30 | 1.338 |
| NKE | 2 | 76.20 | 98.40 | 1.291 |
| PM | 2 | 102.30 | 128.60 | 1.257 |

**There is no break in this series.** It runs smoothly from 6.12 down to 1.26.
A threshold anywhere in it splits a continuum, not two populations.

And the shape rules the screen out on its own terms: AAPL has **seven**
distinct basis values and META **four**. A split produces one old basis and one
new one. Seven values is seven lots bought at seven different times, which is
what a portfolio normally looks like.

A magnitude screen on this data would "find" splits in META, NVDA and V — and
would then divide correct cost bases by an invented factor across 28
organizations' books. That is strictly worse than leaving it alone.

> This is the same failure the project has already recorded in the other
> direction: a split-adjusted price series without discontinuities does **not**
> prove no corporate action occurred. The converse holds too. **A ratio is not
> evidence.**

---

## Recommended sequence

1. **Close BKNG.** It is correct. Stop carrying it as outstanding.
2. **Populate `corporate_actions` for NOW** from an authoritative source, with
   `evidence_url` and a human `verified_by`. One row.
3. **Then** remediate NOW's 33 rows, scoped by ex-date, with a row-count
   assertion and a rollback — following the pattern of
   `20261207230000`, which asserts organization scope, locks each row, and
   refuses if the count is not exactly what was reviewed.
4. **Leave the other nine symbols alone** until there is a per-symbol
   authoritative record. They may be entirely correct; nothing in production
   says otherwise.

## What I need from you

**One decision, and it is not urgent:** whether to source authoritative
corporate-action data for NOW, and from where. EODHD is already entitled and
may carry it; I have not checked whether that entitlement covers corporate
actions, and I have not spent anything to find out.

Until that record exists, items 3 and 4 are correctly blocked, and no
production change should be made on this subject.
