# Decision and execution: what is actually related

**Correcting a claim I made on 2026-12-08.** Measured against production,
read-only.

## The claim I got wrong

I reported that **4 of the 33 active decision requests also have an
`accepted_trades` row**, and that the merged Today fix would therefore show
four trades that were already in the Trade Book as though they still awaited
a decision.

I established that by joining on `trade_queue_item_id` alone. **That
over-matches.** A `trade_queue_item` is the IDEA. Multiple portfolios hang off
one idea, and multiple decision requests can too. So a shared queue item says
the two records concern the same idea, not that one executed the other — the
same error as inferring relatedness from a shared ticker, which is the thing
I was explicitly told not to do.

## The four, each traced

| | symbol | request | trade's `decision_request_id` | portfolios | chronology |
|---|---|---|---|---|---|
| 1 | CLOV | `caaf6868` pending | **`624e4a16` — a DIFFERENT request** | same | trade 11h **before** the request |
| 2 | MSFT | `88758ddc` pending | **NULL** | same | trade 20h **before** the request |
| 3 | ORCL | `5ada8b28` pending | **`93f12b34` — a DIFFERENT request** | **different** (`2c5543b7` vs `19b789e0`) | trade after |
| 4 | V | `820207f9` pending | **NULL** | **different** (`2c5543b7` vs `65245b80`) | trade after |

## The finding

**None of the four is demonstrably the execution of its pending request.**
Not one.

- **ORCL and V**: the trade is in a **different portfolio**. A trade in book A
  cannot be the execution of a decision owed in book B, however much they
  share an idea.
- **CLOV and ORCL**: the trade carries an explicit `decision_request_id`
  pointing at a **different request**. The system already recorded which
  decision produced that trade, and it was not this one.
- **MSFT**: unlinked, and the trade **predates its request by twenty hours**.
  A trade cannot execute a decision that did not yet exist.

So all four are what the taxonomy calls *a pending decision with an unrelated
trade in the same security* — **independent pending decisions**.

## Consequences

1. **Today is correct to show all four.** My earlier concern was unfounded. The
   #435 fix is not surfacing resolved work; it is surfacing four genuinely
   unresolved decisions.
2. **The reconciliation-exception state has zero instances in production
   today.** Building UI for it now would be building for a state that does not
   occur. The smallest correct action is to define the detection rule and
   leave the experience alone until a real case exists.
3. **Nothing needs linking, accepting, rejecting or closing.** There is no
   inconsistency to reconcile, so the instruction not to auto-link those two
   unlinked records costs nothing — they are unlinked because they are
   unrelated.

## The relatedness rule, stated so it can be tested

A recorded trade is the execution of a decision request only when **all** hold:

1. Same `trade_queue_item_id`, **and**
2. Same `portfolio_id` — the decision is owed per book, **and**
3. Either `accepted_trades.decision_request_id = decision_requests.id`
   (explicit, authoritative), **or** no explicit link exists on that trade
   **and** the trade was created at or after the request.

Condition 3's second branch is weak evidence and should only ever raise an
exception for human review, never resolve a request automatically. Condition 1
alone — what I used — is not evidence of anything but a shared idea.

Applying the rule to production: **0 of 33 active requests have a
demonstrably related recorded trade.**

## The taxonomy, with current counts

| state | rule | instances |
|---|---|---|
| normal awaiting decision | pending, no related trade | **33** |
| execution responsibility | accepted, not yet executed | not measured here |
| resolved with outcome | accepted and executed | not measured here |
| **reconciliation exception** | pending + demonstrably related trade | **0** |
| decision/execution exception | rejected + demonstrably related trade | **0** |
| independent pending decision | pending + unrelated trade, same security | **4** |

## Adjacent, not fixed

- `delta_weight` and `target_weight` are **NULL on 3 of these 4
  `accepted_trades` rows**. A committed trade with no recorded size is its own
  problem and is not this one.
- Two decision requests share one `trade_queue_item_id` in the CLOV and ORCL
  cases, with the trade linked to the other. Whether one idea should carry two
  live requests in the same book is a workflow question, not a defect I can
  settle from the data.
- `accepted_trades.portfolio_id` `2c5543b7` appears as the trade portfolio in
  three of the four rows while being the *request* portfolio in only one.
  Worth a look at whether that book is a catch-all in seeded data.

## Not done

No production record was modified. No request was linked, accepted, rejected
or closed. No decision artifact was altered. Every query read-only with
`transaction_read_only` verified `on`.
