# Founder change ledger — 17 December 2026

What changed, in plain language, with the exact path to see it. Open
`http://127.0.0.1:5193/` and sign in as **Emily Thompson / Brightwater
Capital**. Setup details are in `local-review-environment.md`.

**Verification vocabulary, used strictly below:**

- **Implemented** — the code is written and committed locally.
- **Automated** — tests cover the specific behaviour, and each new gate was
  proven to fail when the defect is reintroduced.
- **Visual** — somebody watched it render. **Nothing today has this.** I
  cannot sign in, so no authenticated surface has been seen rendering.

---

## 1. Asset Page → Overview → the whole page reads as two columns

**Path:** global search → NVDA → the page opens on Overview.

### What was wrong

You reported the Overview as messy, and the four things you listed turned out
to be one structural cause rather than four problems.

The case ("Our view") was rendered as the page's *lead*. In the ordinary
arrival — nothing urgently owed — that meant one of two things. If something
*was* owed, you got a tall case beside a short decision card, which is the
"large amount of unused space below the right-hand card" you described:
nothing followed the card in that column, so the column just stopped. If
nothing was owed, the case rendered **bare at full page width**.

Then a *separate* grid came below it holding everything else. So exposure and
valuation — the only hard figures on the page — sat underneath several
hundred words of argument. That is both the "buried" complaint and the
"unbalanced lower row" complaint: two grids holding unrelated things, neither
able to balance the other.

And the orphaned fourth section was arithmetic. The case always renders the
business model plus at least three core sections — thesis, where we differ,
risks to thesis — so there are never fewer than four, and five when catalysts
are written. Four items across three columns is one full row and a single
card beside two empty cells.

### What changed

One grid instead of two. The left, wider column reads: the case, then what
changed, then the process. The right column holds the figures: the decision
or exposure that used to sit in the lead row, then exposure and valuation,
then the decision record.

The research sections inside the case now run in **two** tracks, not three.
Three were justified when the block ran the full page width; it now sits in
the ~62% reading column, where three tracks are about 330px each — a
newspaper column — and two are about 555px. Both the measure and the orphan
point the same way.

The **ACT AI briefing moved below** the grid. Its rule is unchanged — it
reads what the firm already holds, so it must come after the analysts' own
words — but the case moved down, so "after the analysts" moved with it. A
reader going from the argument to the figures that test it no longer crosses
a full-width assistant panel.

### Why this is better

The five questions the Overview exists to answer are now answerable without
scrolling past the argument to reach the numbers. "How are we positioned" sits
level with "what do we think", which is how the two are actually read — one
against the other.

### What to test

1. Open NVDA. The exposure and valuation should be in the **right-hand
   column, level with the thesis**, not below it.
2. Count the research sections — there should be four or five, in **two
   columns**, with no lone card on its own row.
3. Scroll to the bottom: the ACT AI briefing should be the last thing, not a
   band through the middle.
4. Open an asset where a **decision is waiting**. The decision card should be
   at the top of the right column with the figures beneath it, not alone with
   empty space under it.

**Functionality changed?** No. No figure, no calculation, no data path. Purely
where things sit.

**Commit:** `90c35eee` · **Implemented** ✓ · **Automated** ✓ · **Visual** ✗

### A regression I introduced and the tests caught

An intermediate version dropped the case entirely from the Work and Decision
tabs' Overview composition. An existing test failed by name. It is fixed, and
the reason the condition is gone is written into the code so it is not
reintroduced. Worth telling you because it is the kind of thing that would
have looked fine in a screenshot of the one mode I was looking at.

---

## 2. Asset Page → Overview → the disconnected button row

**Path:** NVDA → Overview → the row of buttons.

### What was wrong

A row of four buttons sitting apart from the content each one concerned. You
asked whether they could be attached to their sections instead. For two of
them the section **already had the same button**, on the same screen.

- **"Review the case"** opened Research. The case block's own header already
  has a control that opens Research — and it reads "Update the case" when the
  case is stale, which is a better label because it names the job.
- **"Where we are exposed"** was never navigation at all. It scrolled to a
  block on the same page. That made sense when the exposure sat far below the
  argument. After change 1 the exposure is in the column *beside* the case, so
  the button scrolled to something already level with it.

### What changed

Both retired. The row keeps only what points **off** this surface — the
process and the recommendation — plus the ACT AI control, which is untouched
and still last. In the ordinary case the row went from four buttons to one or
two.

### What did NOT change, deliberately

"Open the requirements" and "Open the recommendation" stay, even though the
Work and Decision blocks each carry an equivalent button. I could not
establish by reading that those blocks are on the page in *every* state that
offers the action, and losing the only route to a tab is worse than one
surplus button. Left alone rather than guessed at.

### What to test

1. The case is **still reachable**: the "Open Research →" control in the Our
   View block header. This is the route that replaced the retired button — if
   it does not work, tell me, because the whole removal rests on it.
2. On a held name, confirm nothing is lost by the missing "Where we are
   exposed" — the exposure should be visible in the right column already.

**Functionality changed?** One scroll shortcut removed; no destination lost.
The Research route is covered by a test that fails if that control stops
navigating.

**Commit:** `47405fb1` · **Implemented** ✓ · **Automated** ✓ · **Visual** ✗

---

## 3. Asset Page → Work — reviewed, no bounded defect found

**Path:** NVDA → Work.

I reviewed the Work tab against everything in your brief and am **not**
changing it. That is a finding, not an omission, so here is what I checked.

**Process switching was already fixed.** The switcher's own notes record what
it replaced: three clicks and two layers of popover to answer "which process
am I on", with the open run listed as a choice rather than a fact. It is now
one panel, flat groups, the open run shown at the top with a check. Your
brief said to preserve that and not reintroduce the resolved problems, so I
left it alone.

**Requirement identity is already correct here.** This was worth checking
rather than assuming, because it is the one thing in your brief with a
correctness consequence — resolving a requirement against the wrong workflow
would show a plausible but wrong task description. The Work tab scopes every
read to one workflow and keys the label on the full
`(workflow_id, stage_id, item_id)`, which its header documents explicitly. It
matches the correction made to the Overview yesterday. The two surfaces
cannot disagree about what a requirement is called.

**"What do I do next" is already answered.** The stage view derives a resume
point, a per-requirement work state, and what finishing would look like,
rather than presenting a bare list of titles.

**What I deliberately did not do.** Further Work improvements would be
judgements about visual prominence and density — whether a piece of metadata
is too loud next to actionable work. I cannot see anything render, so those
would be guesses dressed as improvements. Every change I made today rests on
reasoning that holds without pixels: a duplicate button, an orphan that is
arithmetic, a column that stops. I am not willing to restyle an 856-line
component on inference. **If you see specific prominence problems on Work
when you review it, tell me what they are and I will fix them precisely.**

---

## A correction to something I told you yesterday

Yesterday I deferred the Overview's left-column dead space and said the
existing layout architecture did not support a clean fix without height
measurement or masonry. **The masonry part was wrong.** This codebase already
has CSS multi-column packing in two places — the Work tab's own overview uses
`columns-2`/`columns-3` with `break-inside-avoid` for exactly this reason,
and there is a dedicated `MasonryGrid` component used by Ideas.

So the tool exists. My reason for not using it is different and, I think,
better: CSS columns flow content *down one column and into the next*, which
would interleave the Overview's two columns. Those columns are not two halves
of one list — one means "what we think" and the other means "what the figures
say", and a reader relies on that separation. Packing them would mix the case
with the exposure.

What actually reduced the gap is change 1: giving the right column more to
hold. Whatever residual space is left sits at the bottom of one column, which
is inherent to any column layout — the Work tab's own notes say the same
thing about itself.

---

## 4. Asset Page → History — reviewed, one correctness property verified

**Path:** NVDA → History.

Your brief named one thing in History with a correctness consequence: *"Do
not show a current valuation as though it was the valuation available when a
historical decision was made."* That is the kind of error nobody spots by
looking, because the number renders perfectly — it is simply the wrong
number.

**Checked, and it holds.** The timeline reads `price_target_outcomes`' own
`target_price` — the figure recorded on the outcome row at the time — and
makes no read of a live quote or of `assets.current_price` anywhere in its
path. A historical event therefore carries the valuation that existed when it
happened.

I made no changes to History. The event types, grouping, filters and
navigation are all present and coherent on inspection, and judging whether
their visual prominence is right is a call I would be making blind.

---

## 5. Lists → a column that can be chosen must be able to draw

**Path:** any list → the column picker.

### What was wrong

Nothing visible — this is a gate, not a fix. You asked me to check the
previously reported missing cell renderers explicitly and specifically not to
assume a registered column works because it can be selected.

**All fourteen render.** But nothing was stopping that from changing. The
renderer ends in a silent "not mine" fallthrough, so a column registered
without a renderer would appear in the picker, occupy a header, and draw an
empty cell forever. The existing test that loops over every column only
checks it has a *sort* comparator — which passes perfectly happily on a
column that can be sorted and cannot be drawn.

### What changed

A test that renders every registered column with **empty** data and fails
naming any that comes back blank. Empty data on purpose: a cell that only
survives a fully populated row is the defect being looked for.

### Worth knowing, because the count misleads

The column presets name **seventeen** columns while the row renderer
implements **fourteen**, which reads like three missing renderers. It is not —
Assignee, Status and Tags are implemented in the table view instead. I
checked rather than reporting a gap that was not there.

**Functionality changed?** No. Test only.

**Commit:** `a42e1257` · **Implemented** ✓ · **Automated** ✓ · **Visual** n/a

---

## 6. Lists interaction model and All Assets — already addressed, verified

Two things your brief asked me to preserve turned out to be already built and
already covered, so I verified rather than touched them.

**The ticker must not look selected when another cell was clicked.** There is
a dedicated test file for exactly this, and its notes name the original
defect — clicking Exposure on a name we do not hold ringed the ticker. It
asserts the CSS cannot express that pairing. Passing.

**All Assets screening integrity.** Both risks you listed were closed
earlier: screening cannot assemble a ladder across two analysts (it goes
through the author-coherent selection), and it cannot read another
organization's price targets (that read is org-scoped). Superseded targets
are handled in the same selection. Verified, no change needed.

---

## 7. The ACT AI card stops being a card until it has something to say

**Path:** NVDA → Overview → bottom of the page.

### What was wrong

You described it as a full-width card consuming substantial space for
essentially one action. Before it runs, that is literally what it was: a
rounded card, a bordered header, a padded body — and one button inside all of
that. Chrome exists to frame content, and in that state there was none.

### What changed

Before it runs it is **one compact row**: the same title, the same "what this
briefing will do" line, the same button. It becomes the full card the moment
there is something to put in it — an answer, an error, or the working
indicator.

Combined with change 1, which moved it below the detail grid, the briefing no
longer takes a band across the middle of the page for a question nobody has
asked yet.

### What did NOT change

The briefing itself. Same prompt, same resolver, same behaviour, same cost. I
changed the container, not the assistant. Nothing runs until you press it,
which was already true.

### What to test

1. On a fresh asset page, the briefing should be a slim row at the bottom —
   title, one line of context, one button.
2. Press it. It should expand into the full card with the working indicator,
   then the answer.
3. Confirm the answer and its sources are exactly as before.

**Functionality changed?** No. Container only. Four tests assert both states
keep the title, the framing and the button — because a compact state is a
second render path, and that is how a control goes quietly missing.

**Commit:** `88182012` · **Implemented** ✓ · **Automated** ✓ · **Visual** ✗

---

## The honest shape of today

I want to be straight with you about something, because it affects how you
read everything above.

**The binding constraint today was not time — it was that I cannot see the
product.** I am not permitted to enter a password, so every authenticated
surface is invisible to me. The review environment is built and verified, and
it is waiting for you.

That changed what kind of work was legitimate. Every change above rests on
reasoning that holds **without** pixels:

- An orphaned section that is arithmetic — four items, three tracks.
- A button whose destination already has a button inside the section it opens.
- A column that stops because nothing follows it.
- A price field with no writer since August, ordering a December list.
- A registered column that could silently render nothing.

What I did **not** do is restyle components on inference. Work, History and
the Lists interaction model are all surfaces where I found the named
correctness properties already satisfied and the remaining improvements to be
judgements about visual prominence and density. Making those blind would have
produced changes that look like progress in a commit log and might easily
make the product worse. Your brief said not to manufacture work, and three
"reviewed, no change" findings are the honest answer.

**This unblocks the moment you sign in.** Once you have looked at the
Overview and can tell me what still reads badly — on Work, on History,
anywhere — those become precise, verifiable changes rather than guesses. That
is the single highest-value thing you can give me.

## Decisions I need from you

**1. The Overview's five questions.** Change 1 reorganises *where* things sit
but keeps every block. If after seeing it you still think the Overview tries
to reproduce too much of Research, the next step is reducing how much research
prose it previews — that is a content decision, not a layout one, and I have
not taken it.

**2. "Ask ACT AI" alone in the action row.** On a name with no open process,
the general-mode row is now just the ACT AI control. That is minimal, which
you asked for, but it does leave one lone button. Say if you would rather it
disappeared entirely when nothing else is in the row.
