# ACT AI answer contract — before and after

**Status:** local only. Nothing deployed. The ai-chat Edge Function is NOT redeployed.

## What these examples are, and are not

The answers below are **illustrative**, written by hand to show what the revised
contract asks for against what the previous one produced. They are **not**
captured output from a live model run — producing those requires deploying the
revised Edge Function, which this assignment explicitly withholds.

The "before" answers are modelled on the measured failure pattern recorded in
`src/lib/ai/prose-repair.ts`, which audited the whole live corpus of stored
answers (ten answers, 11 and 13 November 2026) and found:

- **0 of 10** used a real heading
- **3 of 10** faked one with a standalone bold line
- **2 of 10** ran sentences together
- **1 of 10** leaked a database column name to the reader

All figures, holdings, analysts and portfolios below are **synthetic test data
created for this document**. They are not client investment results, not
production records, and not a representation of actual performance.

---

## Example 1 — a straightforward question

> **Question:** What is our position size in $NVDA?

### Before

> **Position size.** The portfolio currently holds a position in $NVDA of
> 42,500 shares, representing 4.2% of the portfolio. **This is an overweight
> position.** Let me know if you would like me to break this down further.

Three problems. The answer opens with a bold restatement of the question rather
than the number. "This is an overweight position" is bolded as though it were a
section label. It closes with an offer of further help.

### After

> 42,500 shares, 4.2% of the portfolio against a 2.8% benchmark weight — a
> 140bps active overweight, the third largest in the book.

The question was simple, so the answer is. No heading, no bullets, no closing
offer. The benchmark comparison is there because "position size" to a portfolio
manager means size *relative to something*.

---

## Example 2 — a substantive analytical question

> **Question:** Is our $NVDA thesis still intact after the Q3 print?

### Before

> **Thesis status.** The thesis remains intact. Q3 revenue came in at $18.1bn
> versus guidance of $16.0bn. Data center revenue grew 41% quarter over quarter.
> **Gross margin** expanded to 74%. The thesis documented in the system was last
> updated on 4 Nov and cites data center demand as the primary driver. There are
> some risks to consider including customer concentration and competitive
> dynamics. Overall the thesis appears to be tracking well against expectations.

Formatted correctly and almost useless. 150 words with no structure, no
distinction between what the records say and what ACT AI concluded, no
statement of what would change the view, and no portfolio consequence. The
"risks to consider" are named but not assessed.

### After

> The thesis holds, and the Q3 print strengthened its central claim rather than
> merely clearing it.
>
> ### What the print confirmed
>
> Data center revenue of $18.1bn against $16.0bn guided is a 13% beat, and the
> 41% sequential growth is the second consecutive quarter above 35%. The thesis
> (updated 4 Nov) rests on data center demand being supply-constrained rather
> than demand-constrained; two quarters of sequential acceleration against
> raised guidance is consistent with that, and hard to explain under the
> alternative.
>
> Gross margin at 74% is up 310bps year over year. My read is that this is the
> more informative number: it suggests pricing power rather than volume alone,
> which is what the thesis actually claims.
>
> ### What would break it
>
> The thesis fails if sequential data center growth drops below roughly 15%
> while inventory builds — that combination would mean the constraint was
> demand all along. It also fails, more slowly, if gross margin compresses
> toward 65% as competing accelerators ship in volume.
>
> Customer concentration is the live risk the thesis does not currently address:
> the top four customers are an estimated 40% of data center revenue. That is my
> estimate from the segment disclosure, not a figure in the record, and it is
> worth confirming before the next review.
>
> ### Portfolio
>
> At 4.2% against a 2.8% benchmark weight this is the third largest active
> position in the book. The print supports the overweight; it does not by itself
> argue for adding, because the 140bps of active risk is already concentrated in
> one thesis that the concentration risk above could undermine.

Headings are descriptive ("What would break it", not "Analysis"). Facts cite
their record inline. The inference is marked as inference ("my read is"). The
estimate is named as an estimate. The answer reaches the portfolio. Nothing is
bolded, because nothing needed to be.

---

## Example 3 — a comparison

> **Question:** How do our three semiconductor positions compare on valuation?

### Before

> **Semiconductor positions.** We hold three semiconductor names. $NVDA trades
> at 32.1x forward earnings with a 4.2% position size. $AMD trades at 28.4x
> forward earnings with a 1.8% position size. $AVGO trades at 24.7x forward
> earnings with a 2.1% position size. $NVDA is the most expensive of the three.

Three objects compared on the same attributes, written as a paragraph. The
reader has to hold six numbers in their head to make the comparison the
question asked for.

### After

> $AVGO is the cheapest on forward earnings but the comparison is misleading
> without growth, which reverses the ranking.
>
> | | Fwd P/E | Est. rev growth | PEG | Position | Active |
> |---|---|---|---|---|---|
> | $NVDA | 32.1x | 48% | 0.67 | 4.2% | +140bps |
> | $AMD | 28.4x | 22% | 1.29 | 1.8% | +60bps |
> | $AVGO | 24.7x | 14% | 1.76 | 2.1% | -20bps |
>
> On PEG the ordering inverts: $NVDA is the cheapest of the three despite
> carrying the highest multiple. Growth estimates are consensus, not our own
> model, so the PEG column is only as good as that consensus — and consensus has
> been revised up for $NVDA in each of the last three quarters, which is a
> reason to treat 48% as a floor rather than a point estimate.
>
> The three together are 8.1% of the portfolio and 180bps of active weight
> against a single underlying driver. That is the exposure worth reviewing, more
> than any individual multiple.

A table, because this is a genuine grid comparison. The lead states the
judgment and immediately qualifies it. The provenance of the growth column is
stated. The answer surfaces the concentration the question did not ask about
but the portfolio manager needs.

---

## Contract changes

| | Before | After |
|---|---|---|
| Length | "Under 150 words of prose. Under 600 characters is typical and good." | No cap. "Length follows from content." |
| Standard length | "Under 300 words." | No cap. |
| Brief shape | A numbered 3-part skeleton applied to every question | Direct answer; structure only if the content has it |
| Headings | "never on a single-subject answer" | Descriptive headings where there are genuinely distinct sections |
| Prose | "the default, and correct for almost every question" | One form among six, matched to complexity |
| Bold | Permitted per sentence rule only | Sparing, and never a habitual bold opener |
| Tables | 3+ objects on the same attributes | Also valuation scenarios and portfolio exposure |
| Judgment | not required | Lead with it; say what would change it |
| Provenance | citation rules only | Fact vs inference vs assumption vs uncertainty |
| Portfolio | not required | Required where the answer bears on it |

## Preserved unchanged

Every security, authorization, grounding, citation, numerical-accuracy and
data-provenance rule carried through **verbatim**. Specifically:

- the three claim kinds and their citation forms
- the record-vocabulary table (14 record types)
- all 9 figure rules, including the `valuation_weighted` prohibition on
  computing a probability-weighted value, the `case_resolution` authority rules,
  the superseded-case attribution rules, and the standing ban on calling any
  valuation "the firm's"
- the never-show-a-user-id rule
- the table formatting rules
- the ticker spelling the client turns into a link

Verified by `src/lib/ai/__tests__/answer-format.test.ts`, which compares the
client contract against the Edge Function mirror character for character.
