# Founder change ledger — 18 December 2026

Everything below is a local commit on `release/assets-write-surface-manifest`.
Nothing is pushed, nothing is deployed, no production data was touched, and no
money was spent. Netlify credits stand where they stood.

Five changes landed. Read the first two; the rest are detail.

---

## 1. Fourteen of your 22 assets claimed to have no research. They all had research.

`ba924348` · Overview, Research, Lists

**What you would have seen.** Open GOOGL, AMZN, WMT, V, UNH, JPM, HD, PG, COST,
LIN, SHW, GE, AVGO or ASML and the investment case said "Nobody has written
where we differ" and "Nobody has written what would break it". The paragraphs
existed. They had been fetched. They were sitting in the browser, unread.

**Why.** Research sections have two spellings in this corpus. Eight assets use
the current ones (`where_different`, `risks_to_thesis`); fourteen use older ones
(`differentiated_view`, `risks`). The Overview asked for the current spelling
and nothing else, so it concluded the research did not exist.

**How I decided they were the same section, rather than assuming it.** Not from
the names looking alike. The seeder that wrote the data labels the
`differentiated_view` string "where we differ from consensus" and the `risks`
string "what would change our mind" — the captions of the current sections. The
author of the data says they are the same thing.

I deliberately did **not** alias `valuation`, even though it is also legacy-only
prose. It restates the bull/base/bear ladder, and the ladder already has its own
card. Aliasing it would print the same figures twice. A section is not
equivalent merely because it is old.

**What it will not do.** It will not show superseded text beside its
replacement — where one analyst wrote both spellings, only the current one
shows. It will not merge two analysts into one paragraph; if two people used
different spellings, both paragraphs survive. It changes no stored row. This is
a read.

**One consumer is affected and NOT fixed: ACT AI.** The assistant filters on the
five current spellings in three places, so on those fourteen assets it will tell
you there is no research. It is an Edge Function and deploying one is outside
today's authorization. **If you film ACT AI, use NVDA, MSFT, AAPL, CAT, LLY,
META, NFLX or TSM.** Those eight carry the current spelling and are unaffected.

---

## 2. Every process on staging dead-ended, and starting a new one did too.

`b17da321` (navigation) and `14745279` (the data) · Work tab

**What you would have seen.** Press Resume on any process and you land on "This
process has no stages", with no way back, no process switcher and no menu. The
page that most needed an exit was the only one that did not draw one.

Two separate problems, both now addressed.

**The navigation.** The empty-state branch dropped the header row that carries
the back link and the switcher. Restored, and proved by deleting it again and
watching three tests fail. Verified in the browser: "All work" returns to the
overview with all fourteen sections.

**The data, which is the real cause.** You asked whether the seven stage-less
workflows were uninitialized processes, bad demo data, legacy structures or a
product defect. **It is incomplete demo data, and the product is behaving as
designed.**

The evidence is unambiguous. Every workflow created 2026-05-28 — the five
templates — has its stages. Every workflow the seeder created in October through
December — the seven dated cycles — has none, while carrying a full set of
requirements. The seeder writes stages for templates and never copies them per
cycle.

It matters totally rather than cosmetically, because the Work tab opens the
cycle, never the template, and the process picker offers cycles and not
templates *on purpose*. So all fifteen live runs dead-ended, and there was no
process a reader could start that would not. I verified that by starting one:
LIN, no process running, exactly one offered, pressed Resume, empty state.

**The seeder's own check was green the whole time.** It verifies "every process
template has stages". Templates were never the problem. It was a true statement
about the half nobody opens. I added "every process run has stages" beside it,
and proved it is not decoration by running both against the live data:

| Check | Subjects | Failures |
|---|---|---|
| every process template has stages (existing) | 5 | **0** |
| every process run has stages (new) | 7 | **7** |

**What has not happened.** I corrected the script; I did not run it. Re-seeding
is a database write and today's authorization excludes those. The seven cycles
are still stage-less. The navigation fix is what makes that survivable until
someone re-seeds, and **re-seeding needs your say-so.**

---

## 3. The exposure figures were wearing each other's labels.

`c794789d` · History tab

The Net Exposure tile said "at book price" whether or not it was, and the
holdings column headed "Mkt Val" was showing book value. On NVDA the column read
$25,592,089.50, which is shares times the 186.50 acquisition cost exactly — a
cost, presented as a market value.

Labels only. No arithmetic changed, no historical record touched. The tile now
says which price actually struck it, and the column is headed "Book Val".

---

## 4. The decision history was squeezing the Overview's right column.

`f8a668b2` · Overview

The two columns were 319px apart on NVDA and 363px on MSFT. I first assumed the
column ratio was wrong; measuring it in the live page disproved that — sweeping
the ratio from 1.62fr to 0.90fr moved the gap by 45px and left the right column
at 841px at every width. Moving the decision history beside the case instead
took NVDA to 105px. Measured before and after in the browser.

---

## 5. NVDA now says what the company does.

Contributed through the research editor, not the database.

You asked for David Mitchell's seat if it was readily available. It was not —
signing in as him means entering his password, which I do not do. So this is
Emily's, which you authorized, and it is attributed to Emily Thompson
accurately. NVDA's Overview now reads "2 contributors": the business description
is hers, the thesis, the differentiated view and the risks remain David's.

Two factual paragraphs on segments, fabless manufacturing and CUDA. No
investment judgment, no price view, nothing attributed to anyone who did not
write it.

**The firm rating is still "not assigned", deliberately.** You said that is a
separate decision and must not be inferred from research sentiment. It has not
been.

This also served as acceptance testing of the contribution flow, which worked.
One usability note: the Overview's "Nobody has written what this company does →"
link lands on the read-only firm view rather than on an editor open at that
field, so you have to find "Edit my research" yourself. Worth closing.

---

## Still open, for your decision

- **Re-seeding staging** to give the seven cycles their stages. Needs your
  authorization; the script is ready.
- **ACT AI and the older section spellings.** Needs a deploy, and a decision
  about where the vocabulary should live, since an Edge Function cannot import
  the frontend's table.
- **Kestrel.** The only invite on file targets `cio@kestrel.invalid`, which is an
  unroutable address by design. The platform-administrator seat is your Yahoo
  account; no Gmail account exists yet. I can walk you through the invite
  control once you are signed in as platform admin.
- **Two empty tiles on History** ("Active vs BM", "Last action") and two empty
  table columns (Bench Wgt, Active Wgt). All four are empty because no benchmark
  is configured, which the column headers already say on hover. Not a defect;
  worth deciding whether they should appear at all when there is no benchmark.

## Adjacent problems found, not fixed

- `contribution_summaries` holds a single row under section `unified`, which is
  not a research section key. Left alone rather than guessed at.
- The Lists `individual` content source used `.single()` on a section query,
  which would have returned an error for any analyst holding both spellings —
  the ordinary shape on eight assets. Fixed in passing as part of change 1
  because the alias would otherwise have introduced the failure.
