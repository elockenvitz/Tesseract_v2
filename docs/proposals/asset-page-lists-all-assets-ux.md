# Asset Page, Lists and All Assets — UX proposal

**Status: proposal for review. Nothing in here is implemented.**

Scope, as you defined it: the **Asset Page** (the dedicated asset tab), **Lists**,
and **All Assets**. The contextual dashboard **Asset Workspace is a separate
surface and is not part of this redesign** — it is named here only where a
decision would otherwise leak into it.

---

## The finding that should set the agenda

Two of the three surfaces in scope are single files of roughly 6,700 lines.

| Surface | Implementation | Lines |
|---|---|---|
| Asset Page | `src/components/tabs/AssetTab.tsx` | **6,703** |
| All Assets (desktop) | `src/components/table/AssetTableView.tsx` | **6,719** |
| All Assets (mobile) | `src/components/mobile/MobileAssetsList.tsx` | 302 |
| Lists | `src/pages/ListsPage.tsx` | 1,083 |
| All Assets page shell | `src/pages/AssetsListPage.tsx` | 74 |
| Largest Asset Page section | `src/components/asset/InvestmentSnapshot.tsx` | 1,797 |

**This is the actual constraint on the redesign, and it is not a visual
problem.** A layout change inside a 6,700-line component cannot be reviewed,
cannot be reverted cleanly, and cannot be reasoned about without reading the
whole file. Any proposal that opens with screens rather than with this number
is proposing something that cannot be safely built.

So this proposal is in two halves: **what should change for the user**, and
**what has to be true structurally before that can be built without breaking
things**. The second half is not a prerequisite I invented to delay the first —
it is where the risk actually lives.

---

## 1. The scope question I still need answered

**You defined the Asset Page as Overview, Work and History. The code has four
modes.**

`src/lib/asset-workspace/modes.ts:30`:

```ts
export type AssetMode = 'overview' | 'research' | 'work' | 'history'
```

The file's own reasoning for the four:

> Overview — what is the state of this name
> Research — the written case
> Work — everything with an open loop: ideas, the running process, the lists this name sits in
> History — what was decided, and the capital behind it

So **Research** is the mode you did not name. The question is whether that is
an omission in your description or a decision about the product.

### My recommendation: keep Research as a mode

Three reasons, in order of weight:

1. **The written case is not an open loop.** Work is defined as "everything
   with an open loop." A thesis is a standing artifact you read, not a task you
   close. Folding it into Work makes Work mean "everything that is not a
   snapshot or a record", which is not a question a user asks.
2. **The mapping is already total and already shipped.** `SUBPAGE_MODE` maps
   all six destinations with no gaps, and `research` is the *only* sub-page in
   its mode — so removing the mode means deciding where the research sub-page
   goes, not just deleting a tab.
3. **It survives the existing navigation contract.** The file is explicit that
   `AssetSubPage` is kept as the unit of navigation precisely so that persisted
   `activeSubPage` state, `asset.focus` deep-links, and every
   `onOpenSubPage` / `onOpenList` / `onOpenProcess` handoff keep working. A
   mode rename is cheap; a sub-page rename breaks three things at once.

**If you want three modes, say so and I will treat Research as a section within
one of them** — but that is a product decision about whether the written case
is a destination, and it is yours, not mine.

Everything below assumes four modes. It mostly does not depend on the answer;
where it does, I say so.

---

## 2. What is wrong for the user today

### 2.1 Mobile-first is not what the code is

This product's stated core is mobile-first. For All Assets:

- desktop: **6,719** lines
- mobile: **302** lines

A **22x** asymmetry. I have not reviewed the mobile list's behaviour against
the desktop table's feature for feature, so I will not claim it is 22x worse.
What I will claim is that one of these was designed and the other was
accommodated, and the ratio says which.

**This is the single clearest gap between what the product says it is and what
the code is.** If mobile-first is real, All Assets is where it is most visibly
not true.

### 2.2 There is a dead placeholder with the most obvious name in the product

`src/pages/AssetsPage.tsx` is 20 lines and is referenced nowhere — the only
match for its own name is its own `export function AssetsPage()`. The real
surface is `src/pages/AssetsListPage.tsx`.

A future contributor looking for "the assets page" finds the wrong file first.
This costs nothing to fix and should not be bundled into a redesign: deleting a
frontend file in this repository touches four lists plus two ratchets that do
not self-lower, so it is its own small change.

### 2.3 The three surfaces answer overlapping questions

- **All Assets** — every name, in a table
- **Lists** — named subsets of names
- **Asset Page** — one name, in depth

The seam that is unclear is between **All Assets** and **Lists**. Both are
"a set of assets, with columns, that I scan." A user deciding where to go has
to already know whether the set they want has been named by someone.

Lists currently sit *inside* the Asset Page as well, as a Work sub-page
("the lists this name sits in") — so "list" means two different things
depending on where you are standing: a cohort you are scanning, and a tag on a
name you are reading.

**The governing principle here is already settled in this project: the asset
or case is the source of truth, and a list is a view onto it.** The design
should make that visible rather than present lists as containers that own
things.

### 2.4 The Asset Page's heaviest section is a 1,797-line snapshot

`InvestmentSnapshot.tsx` is the Overview mode's substance and is more than a
quarter of all asset-component code. Overview is the mode a user lands on most
and reads fastest. That a single component this large sits at the fastest-read
point of the product is worth examining on its own terms.

---

## 3. Proposed direction

### 3.1 One question per mode, and make the mode answer it

The four-mode model already encodes the right idea — "am I orienting, reading,
working, or looking back?" The implementation does not yet hold the line.

**Recommendation:** each mode should answer its question **above the fold, on a
phone, without scrolling.** Not a summary of the mode's contents — the answer.

- **Overview** — what is the state of this name? One verdict, one number, one
  freshness marker. Not eleven cards.
- **Research** — what do we think, and when did we last think it?
- **Work** — what is open, and what is waiting on me?
- **History** — what did we decide, and what did it do?

This is a layout rule, which in this project is what "look and feel" means. It
is also the rule that makes a 1,797-line snapshot a design problem rather than
just a large file.

### 3.2 Collapse the All Assets / Lists seam

**Recommendation:** treat Lists as a *saved filter* over the All Assets
surface, not a separate surface with its own table.

One scanning surface, one column model, one sort/filter grammar. A list becomes
a named, shareable, possibly-curated selection within it. The Asset Page's
"lists this name sits in" then reads as what it is — a membership fact about
the asset — rather than a different feature wearing the same word.

**What this risks:** Lists has 1,083 lines of its own behaviour, some of which
is curation (ordering, manual membership) that a filter cannot express. If
manual ordering matters to users, "saved filter" is the wrong model and this
recommendation is wrong. **I do not know whether it matters**, and that is a
question about how your users work, not about the code.

### 3.3 Design mobile first, for real, starting with All Assets

**Recommendation:** the next All Assets change should be a mobile change, and
the desktop table should follow from it rather than the reverse.

This is the recommendation most likely to feel like a step backwards in the
short term, because the desktop table is where the existing capability is. It
is also the only way the 22x ratio closes.

---

## 4. What has to be true structurally first

Not a refactor-for-its-own-sake list. Each item is something a redesign of
these surfaces will otherwise break.

| # | Change | Why the redesign needs it |
|---|---|---|
| 1 | Split `AssetTab.tsx` (6,703) by mode | A mode's layout cannot be changed or reverted independently while all four share one file |
| 2 | Extract the column model from `AssetTableView.tsx` (6,719) | §3.2 requires one column grammar across All Assets and Lists; it currently lives inside the desktop table |
| 3 | Decompose `InvestmentSnapshot.tsx` (1,797) | §3.1's "one answer above the fold" is a decision about what Overview *omits*, which cannot be made inside one component this size |
| 4 | Delete the dead `AssetsPage.tsx` | Separate small change; four lists and two ratchets |

**Items 1 and 2 are the work.** 3 follows from 1. 4 is unrelated and cheap.

I would do these as separate, reviewable changes with no visual change in any
of them, so that a later layout change is a small diff against a readable file
rather than a large diff against an unreadable one.

---

## 5. Decisions I need

**Three modes or four?** §1. I recommend four, keeping Research. This is the
one answer that changes the shape of the rest.

**Is manual curation essential to Lists?** §3.2. If users hand-order or
hand-pick list membership in a way a filter cannot express, the "Lists as a
saved filter" recommendation is wrong and I should not build toward it.

**Is a short-term mobile-led regression on All Assets acceptable?** §3.3.
Closing the 22x gap means the desktop table stops being the place new
capability lands first. That is a real cost and it should be your call.

---

## 6. What I am explicitly not proposing

- **Touching the contextual dashboard Asset Workspace.** Out of scope by your
  definition, and it is a genuinely separate surface.
- **Renaming `AssetSubPage` or any of its six destinations.** Persisted state,
  deep-links and three handoff callbacks depend on those names. The modes are
  the design layer; the sub-pages are the navigation contract.
- **A visual language / theming pass.** The theme system has its own open
  questions (the body reads the layout stack; system versus user themes) and
  mixing them into a layout proposal would make both unreviewable.
- **New data.** Nothing here needs a table, a column or a migration. Every
  recommendation is a change to how existing, already-permitted data is
  arranged — which is also why none of it is blocked on the staging database.
