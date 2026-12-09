# Smoke test for the 2026-12-09 release

**Candidate `2074145f`. Run this after publishing, signed in, against
production.**

Eleven steps. It takes about twenty minutes if you read the notes, and it is
the only thing that turns "fixed in code" into "fixed in the product". I have
not run any of it: nothing below has been exercised in a running authenticated
application, by me or by anyone.

## Read this part first

**Some of these steps write to the database.** Not because the test writes
anything on purpose, but because some pages write when they load. Opening
Trade Lab creates a simulation row. That is the product working as designed,
and it is why "the record exists" is never by itself evidence that a feature
works.

Each step below is marked:

| mark | meaning |
|---|---|
| **READ** | Loads and displays. Creates nothing. Run freely. |
| **WRITES** | Creates or changes a row just by being used. Fine to run, but it leaves a trace in your own org. |
| **WRITES — MONEY** | Touches trade or position records. Do NOT run these on a real portfolio. Use a paper portfolio. |

Nothing here needs you to execute a trade. If a step seems to ask you to,
stop: you have misread it, or I have written it badly.

## What each step is actually testing

A step is not "does the page open". Every one of these has a specific failure
it is looking for, and the failure is named. If you see the named failure, the
fix did not work and I need to know. If you see something else wrong, that is
worth more than the step passing.

---

## 1. Coverage view-mode buttons — READ

**Where:** Coverage page.
**Do:** Click each view-mode button in turn. All of them.
**Looking for:** A button that does nothing at all.

Before #454 these threw a `ReferenceError` on click, because the handler
referenced a variable that was never declared in that scope. The page itself
loaded fine, which is why this was invisible until someone clicked.

**Pass:** every button changes the view.
**Fail:** one or more buttons are inert. Open the browser console (F12) and
send me what it says.

> Coverage is admin-only by RLS and has close to zero adoption, so you may be
> the only person who has ever clicked these.

## 2. Assignment dialog close button — READ

**Where:** anywhere with an assignment dialog, for example assigning an
analyst to a workflow stage.
**Do:** open the dialog, click the X, not the Cancel button and not the
backdrop. The **X**.
**Looking for:** the dialog staying open, or the page freezing.

**Pass:** the dialog closes and the page stays responsive.
**Fail:** nothing happens on the X while Cancel works. That is the same defect
class as step 1 and means the fix missed a path.

## 3. Template drilldown — READ

**Where:** investment case templates.
**Do:** open a template, then drill into a section from the summary view.
**Looking for:** a blank panel, or a crash on the second drilldown.

#462 changed a timer reference in this component. A timer held in the wrong
kind of reference survives a re-render it should not, so the failure mode to
watch for is the **second** drilldown behaving differently from the first. Do
it twice.

**Pass:** both drilldowns show content.
**Fail:** the first works and the second does not.

## 4. Quick Thoughts, asking for one that is not there — READ

**Where:** a Quick Thought deep link with an id that does not exist. Take a
working link and change one character of the id.
**Looking for:** a spinner that never stops.

**Pass:** a clear "not found" state.
**Fail:** an endless spinner, or a blank page with no explanation. Both mean
the not-found branch is not being reached.

## 5. Trade idea sizing shows a portfolio — READ

**Where:** a trade idea that is linked to a portfolio.
**Do:** look at the sizing figures.
**Looking for:** sizing that is blank, zero, or obviously nonsense when the
idea clearly has a portfolio attached.

This is the silent one. Before #455 the sizing context was not passed through,
so the numbers were wrong rather than absent. **Wrong numbers look like
numbers.** If you have any idea what the position size for this name should
roughly be, that intuition is the test. Mine cannot be.

**Pass:** sizing is present and plausible.
**Fail:** present and implausible. This is the step where I most need you and
can least help myself.

## 6. Prices say when they were observed — READ

**Where:** an idea card with a target gap or a scenario.
**Looking for:** the word `NOW` next to a price.

#458 replaced a bare `NOW` with the date the price was actually observed, and
refuses a close older than ten days rather than presenting it as current. The
specific thing that prompted it was an MSFT price of **$450.00 with no date
attached at all**.

**Pass:** a date like `Dec 4`, or no price shown.
**Fail:** `NOW` beside a price. That means a stale price is still being
presented as current.

## 7. Portfolio loads and the weights look right — READ

**Where:** your main portfolio.
**Looking for:** a total that is wrong in a way you would recognise, or
weights that do not sum to roughly 100%.

Context you will want: the product holds two different prices per position.
`holdings.price` is what the position **cost**, not what it is worth now. A
portfolio valued at cost comes out near **$250M**; valued at market, near
**$294M**. Both numbers are correct answers to different questions, and the
whole of #444 and #448 was about not mixing them in one row.

**Pass:** one basis throughout, weights near 100%.
**Fail:** a row whose weight cannot be reconciled with its neighbours, which
is what mixing the two bases looks like.

## 8. Trade Lab opens — WRITES

**This step creates a simulation row just by loading.** Expected, harmless,
and worth knowing before you see a new row appear.

**Where:** Trade Lab.
**Do:** open it. Create a variant. Do **not** execute anything.
**Looking for:** a failure to create the simulation at all.

#432 fixed `baseline_total_value` not being bound, which stopped simulations
being created outright.

**Pass:** the lab opens and a variant can be created.
**Fail:** an error on load or on creating a variant.

## 9. Achieved weight versus the weight you asked for — WRITES

**Where:** Trade Lab, the Simulation Result panel, and then the execute
confirmation dialog. **Open the dialog. Do not confirm it.**

**Looking for:** the two weights.

#459 made the distinction visible: the weight you **instructed** and the
weight you would actually **achieve** are not the same number, because paying
less than the valuation price changes the denominator. The dialog now shows
"Achieved weight" in amber when they diverge.

**Pass:** both numbers visible; when they differ, the amber row explains it.
**Fail:** one number presented as if it were both.

> Closing the dialog without confirming executes nothing. If you are not
> certain of that, skip this step and tell me, and I will find another way to
> show it.

## 10. "Since Decision" says what it is measuring — READ

**Where:** Decision Accountability page, the "Since Decision" column.
**Do:** hover for the tooltip.
**Looking for:** a tooltip that does not say which price it measures from, or
how many decisions are in the sample.

The reason this matters: when a decision has no recorded baseline price, the
calculation falls back to a **placeholder of 100**. For LLY that produced a
return of **+1050%**, which is not a return, it is a missing field. The
tooltip now names the basis and the sample size so a figure like that is
readable as what it is.

**Pass:** the tooltip names both.
**Fail:** a bare percentage with no stated basis.

## 11. Holdings upload, the same date twice — WRITES

Only if #466 has merged and shipped. **Use a paper portfolio.**

**Do:** upload a holdings CSV for a date. Then upload a different file for the
**same** date.
**Looking for:** a raw database error message.

**Pass:** a plain-language amber panel saying holdings already exist for that
date, how many positions are on file, and offering to replace them.
**Fail:** the words "duplicate key value violates unique constraint". That is
the exact message this fixed.

If you are not an organization administrator, the replace will decline and
tell you so. That is correct: the delete policy on positions requires the
admin role.

---

## What this does not cover

Being straight about the limits, because a checklist that implies more than it
proves is worse than none.

- **It tests the paths I changed.** It is not a regression sweep of the
  product.
- **It is one browser, one session, your org.** Not multi-user, not
  cross-organization, not mobile.
- **Steps 5 and 7 depend on your judgement**, not on anything I can assert.
  Those are the two where wrong output looks like right output.
- **It proves nothing about the Edge Functions.** None are deployed in this
  release and `holdings-api` has never been deployed at all.
- **A passing run is not an acceptance test.** It is eleven specific
  defects not reproducing, in one session. That is worth having and it is
  not the same claim.

## If something fails

Send me the step number, what you saw, and the browser console if the page
misbehaved. A failure here is more useful than a pass: it means a fix that
looked right in code does not hold in the product, which is precisely the
gap this document exists to close.
