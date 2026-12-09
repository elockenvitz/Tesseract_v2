# The $129.86 share quantity, reconciled

**P0.** Every displayed figure is reproduced below from its own inputs. The
implied price is real, its source is established, and the row contains one
genuine defect whose size is now known exactly.

## 1. What was displayed

    Shares 57,111   Wt% 2.69%   Sim Wt 6.08%
    Sim Shrs 133,945   Sim $ $17,394,098
    d Wt +3.39%   d Shrs +76,834   d $ $9,977,758

## 2. Where 129.86 comes from

**A separately resolved current price, not stored anywhere.** Not a fallback,
not a haircut, not a corporate action, and not in any table — I checked
`price_history_cache` for every NVDA close between 129.00 and 130.90 across
its entire history and there are none.

`assetPriceForVariant` (`src/lib/trade-lab/variant-price.ts:71`) prefers
`priceMap[assetId]` — a live resolution carrying its own provenance — over
`bookPrice`, which is the price stored in the simulation's baseline. So the
sizing price is whatever the resolver returned at the moment the row was
sized, which was 129.86. The 0.9355 ratio against 138.81 is simply NVDA
falling further after the 2026-12-04 close; it is not a multiplier applied by
any code.

The persisted baseline confirms the other side:

    simulations.baseline_holdings[NVDA] = {
      price: 138.80999755859375, shares: 57111,
      value: 7927577.770568848, weight: 2.691909822154126,
      as_of: "2026-11-30"
    }

## 3. The full chain, each step reproduced

`normalize-sizing.ts:626` for `target_weight` mode:

| step | computation | result |
|---|---|---|
| target weight | `sizingSpec.value`, passed through | **6.07998%** |
| current weight | `current_position.weight`, the **baseline** value at 138.81 | **2.69191%** |
| delta weight | `target − current` | **3.38807%** → displays 3.39% |
| delta notional | `deltaWeight × baseline_total_value` | 0.0338807 × 294,496,409 = **$9,977,758** |
| delta shares | `deltaNotional / priceValue`, **priceValue = 129.86** | **76,834** |
| sim shares | `57,111 + 76,834` | **133,945** |
| sim notional | `shares × priceValue` | 133,945 × 129.86 = **$17,394,098** |

Every displayed number follows. Nothing is unexplained.

## 4. The defect

**The current weight is measured at one price and the trade is sized at
another.** One division, one mixed basis.

The consequence is exact:

    17,394,098 / 294,496,409 = 5.9064%

**A PM instructing 6.08% receives 5.91%.** The shortfall is not arbitrary — it
is precisely the existing position's price move as a share of the book:

    57,111 × (138.81 - 129.86) = $511,143
    511,143 / 294,496,409       = 0.1736%
    6.07998% - 0.1736%          = 5.9064%     exact, to four decimals

The book still values NVDA's existing 57,111 shares at 138.81 while the
purchase is priced at 129.86. The delta is therefore measured from a 2.69%
starting point that is no longer true at the price being transacted.

In shares: roughly 137,700-137,900 are needed to reach 6.08%, against 133,945
displayed. **About 2.9% short, consistently in the direction of
under-exposure** whenever a held name has fallen since the baseline, and
over-exposure when it has risen.

## 5. So: legitimate assumption, or defect? Both, separately.

- **The price choice is legitimate and deliberate.** Sizing a trade you are
  about to place at the price you would transact at is correct, and
  `variant-price.ts` records `source`, `as_of` and `basis` so the booking
  guard can judge it later. That module exists because eleven production
  trades were once sized at the literal 100. It is doing its job.
- **Mixing it with a stale current weight is the defect.** The two numbers
  describe the same position at two different prices, and the subtraction
  between them is not meaningful.
- **The interface does not disclose it.** `Wt%` 2.69% is at 138.81 and
  `Sim $` is at 129.86, in adjacent columns of one row, with no indication
  that two observations are involved.

## 6. What is NOT wrong

- **6.08% is the genuine stored target.** `sizing_weight = 4.599916…` on the
  MSFT request and ~6.07998% here are *target* weights, not increments. The
  table is not misreporting the target; the trade as sized simply does not
  reach it. Nothing on screen makes a false statement about what the analyst
  asked for.
- The dollars are weight-consistent against the baseline total.
- The shares and the notional are consistent with each other and with the
  sizing price.
- NVDA at 178.60 vs 138.81 remains a true cost against a true close.

## 7. The fix, and why I have not applied it

The smallest change that removes the first-order error: derive the current
weight from the **same** price used for sizing, rather than reading the
baseline's stored weight.

    currentWeight = (shares × priceValue) / portfolio_total_value × 100

That makes the numerator and the sizing price agree and eliminates the
$511,143 term. A **residual** remains: the denominator still values every
*other* position at its baseline price, so a fully consistent answer revalues
the whole book at sizing time. That is the larger change and it belongs with
the cross-surface valuation decision in
`cross-surface-valuation-contract.md`, not ahead of it.

Not applied yet because it changes the number of shares a real trade becomes
and the regression test for it cannot run while the commercial session is
rendering. It lands with coverage, not on reasoning alone.

**Regression coverage required:** a fixture where the sizing price differs
materially from the baseline price, asserting the resulting weight equals the
instructed target. NVDA at 138.81 baseline against 129.86 sizing is the case;
a fixture where the two prices are equal would pass under either behaviour.

**Status: FIXED and merged** in #445, main `2a8fd45d`. Both halves, with 20
regression cases. Not yet deployed.

## 7a. Correcting two things I said earlier

Both were wrong in ways that change the answer, so they are recorded rather
than quietly amended above.

**(i) The direction. The old code OVER-buys; it does not under-buy.** I first
reported this as "about 2.9% short, in the direction of under-exposure". That
read the displayed `Sim $` of $17,394,098, which is itself computed at the
execution price. I used a mixed-basis figure to judge a mixed-basis bug.

Marked at the valuation price, 133,945 shares are worth $18,592,905, which is
**6.31% of the book against a 6.08% instruction**. Over, not under. The
correct count is ~128,991, so the row over-buys by **~4,950 shares, ~$688,000
at 138.81**.

The rule worth keeping: **an execution price BELOW the valuation price
over-buys; above it, under-buys; the error is zero when they are equal.** That
last clause is why every single-price fixture in `normalize-sizing.test.ts`
passed throughout, and why no one-price test could have caught this.

**(ii) The displayed WEIGHT in production was correct.** While fixing this I
briefly believed the shown weight was wrong too, because a half-finished fix
produced 5.8615% from the 6.07998% instruction. That was an artifact of my own
incomplete change, not of production.

The reason is the whole shape of the bug. `normalize-sizing.ts:809` recomputes
the displayed weight as `roundedDeltaShares x price / total`. In production
both steps used the execution price:

    deltaShares = deltaDollars / 129.86          inflates the count
    deltaWeight = deltaShares x 129.86 / total   recovers the dollars exactly

**Dividing by a price and multiplying straight back by it cancels.** So the
displayed weight came out right (3.3881% delta, 6.08% target) while the share
count — the only figure anyone would actually trade on — was inflated by 3.8%.
The two errors cancelled in the display and compounded in the quantity.

Both halves are now fixed and covered independently, because they are separate
lines and fixing one alone leaves the row inconsistent in a new way. CI caught
exactly that: three of my own new tests failed on the half-finished version.

## 8. Publication

**Assessment as asked: the visible table materially misrepresents the trade
QUANTITY. It does not misrepresent the weight.**

- **`Sim Wt 6.08%` and `d Wt +3.39%` are correct** — the genuine stored target
  and a correctly derived delta, for the cancellation reason in 7a(ii).
- **THREE figures are wrong, not two.** The commercial session pulled the
  delivered flagship at 60.0s at full resolution and read the row left to
  right: `57,111 · 2.69% · 0.00% · 0.00% · 6.08% · 133,945 · $17,394,098 ·
  +3.39% · +76,834 · $9,977,758`. So **`Sim $ $17,394,098` is legible too**,
  and wrong on the same basis — it is `133,945 x 129.86`. At the valuation
  basis the correct trio is **128,991 shares, $17,905,245, +71,880**.
  My own list named only the two share counts.
- **The row contradicts itself on screen, with no outside data required.**
  This is the finding that matters, and it is theirs rather than mine:

      $17,394,098 / $294,602,338 = 5.904%     from two columns of the same view
      the adjacent column says              6.08%
      difference                            0.176pp

  And 0.176pp is exactly the `57,111 x 8.95 = $511,147` term — the held
  position's price move as a share of the book. A reader who divides the two
  numbers the row itself provides lands 0.176pp from the weight the row
  asserts. That is the tell that the dollars came from one price and the
  weight from another.

  My earlier framing — that a viewer would need to compute `9,977,758 / 76,834
  = 129.86` and know that price exists in no table — understated it. The
  inconsistency is visible inside the frame.

- **Unreconciled, noted not chased:** the total shown in frame is
  `$294,602,338`, while the persisted `baseline_total_value` is
  `$294,496,409.40` — a difference of $105,929. Not explained by the
  pro-forma term (`76,834 x 8.95 = $687,664`). A separate question about what
  the displayed total is measuring.

So my earlier "no recapture warranted" was reasoned from the wrong premise and
should not be relied on. **Whether to recapture is a judgement about audience
and cost, not about correctness, and it is the founder's call.** What can be
said technically:

- The affected frames are the simulation table shots the commercial session
  identified: flagship 60.0s and 68.0s, Analyst 44.0s and 48.0s, and the PM
  and CIO equivalents.
- No caption or narration states a share count or a portfolio value anywhere
  in the four films, so nothing spoken or written is false. The defect is
  confined to numbers legible in the frame.
- A recapture of those scenes needs #445 **deployed** first, or it reshoots
  the same number.

The rail-versus-table caption the session already wrote
(`TARGET 6.08%: +2.00% ON COST, +3.39% AT MARKET`) is accurate and unaffected.

## 9. Not done

No production record was modified. No simulation, trade, holding or decision
was altered. Every query read-only with `transaction_read_only` verified `on`.
