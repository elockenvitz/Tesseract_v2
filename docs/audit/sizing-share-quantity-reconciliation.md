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

## 8. Publication

**No recapture is warranted on the evidence.** One displayed number, `Sim Wt
6.08%`, is the genuine stored target and is correctly shown as such. The
figure that would be wrong — an achieved weight of 6.08% — is not asserted by
any caption or narration, and the session has confirmed no portfolio value or
percentage is claimed in copy anywhere in the four films.

The rail-versus-table inconsistency the session already labelled
(`+2.00% ON COST, +3.39% AT MARKET`) is accurate and remains the right
caption.

## 9. Not done

No production record was modified. No simulation, trade, holding or decision
was altered. Every query read-only with `transaction_read_only` verified `on`.
