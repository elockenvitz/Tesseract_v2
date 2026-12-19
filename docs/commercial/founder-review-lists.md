# Founder review package — Lists and All Assets

**Status: implementation complete for what was found, visually unaccepted.**
Local commits only. Nothing deployed, nothing seen rendering.

Read `founder-review-asset-page.md` first for how to run the frontend locally
without spending a Netlify credit. The same single command covers all three
surfaces.

---

## Lists

### What changed

**One fix, two defects, both from the same cause.** A column called "Last" was
being ordered and drawn from `assets.current_price` — a field that looks like
a price and is not one. It is a fossil of the August 2026 seed: nothing writes
it, no job refreshes it, it is empty for 56% of held assets, and every row
sampled was last written **18 August 2026**.

**The sort.** Clicking "Last" fell back to that column whenever a security had
no cached market history. Sorting a December list by an August price does not
put the names in a slightly wrong order — it orders them by a different
quantity. It was also the only one of the four price columns doing this; 1M,
6M and Trend already let an unanswerable figure fall to the bottom. It now
behaves like its siblings.

**The display.** The cell drew that August price in exactly the same weight as
a live quote, with no marker and no tooltip, so it read as today's price on
the surface a reader scans fastest. It is still shown — a price with a known
origin beats a blank — but greyed, tagged **"stored"**, and carrying "Last
stored price. No recent market data for this security."

### Where to look and what to test

**Navigate:** any list with the Last column visible.

1. **Click the "Last" heading.** The order must follow the prices you can see.
   A name with no recent data must not appear at the top.
2. **Find a greyed price tagged "stored."** Hover it: it should say there is no
   recent market data. That name is telling you the figure is old — which is
   the point; previously it looked current.
3. **Check a name with live data.** It should be unchanged: full-weight black,
   no tag.

**What could break:** the list's price sort. If a sort looks wrong, that is
where to look. The displayed numbers themselves are unchanged — only their
weight, their tag and their ordering moved.

### What I checked and left alone

- **Valuation coherence.** Lists resolves targets through the same
  author-coherent path as the Asset Page, scoped to your organization on every
  read. The two surfaces cannot disagree on a target. No change needed.
- **Cell renderers.** The column presets name 17 columns and the row renderer
  implements 14, which reads like three missing cells. It is not: Assignee,
  Status and Tags are implemented in the table view instead. Checked rather
  than assumed.

### Known limitation, not fixed

Sorting by "Last" reads a cached close while the cell can *display* a live
quote, so on a name where those differ the row shows one number and sorts by
another. Both are real prices, so this is much narrower than the fossil
defect, and closing it needs the live quote threaded down from the parent
table — a wider change than belongs in a fix of this size. **January**, unless
you see it bite during review.

---

## All Assets

### No new changes were needed

Both risks the brief named were already closed by committed work earlier in
this session, and I verified that rather than assuming it:

- **Screening cannot build a ladder across two analysts.** It screens through
  the same author-coherent selection fixed in `3254fde1`. Superseded targets
  are handled there too, so a screen cannot match on a target that has been
  replaced.
- **Screening cannot read another organization's targets.** The price-target
  read is scoped to your organization as of `8f65befa`. That one is worth
  noting: it was a genuine cross-tenant read before that commit.

### What to test anyway

**Navigate:** All Assets → run a screen with a valuation criterion.

1. Confirm results only contain securities your organization covers.
2. On a name where two analysts disagree, confirm the screen used one
   analyst's complete ladder — not a bull from one and a bear from the other.
   AMZN and GOOGL are the names where this shows.

**Expected:** fewer results than before `8f65befa`, if any screen previously
matched on another organization's target. That reduction is the fix working.

---

## Decisions needing your judgment

**1. Should "stored" prices appear in Lists at all?**

I kept them, greyed and tagged, on the reasoning that a price with a stated
origin is more useful than a blank. The alternative is to show nothing for
those securities. You are better placed to judge whether a PM scanning a list
wants an old price clearly marked, or no price at all. Say the word and I will
make it blank.

**2. The fossil column has 45 non-test readers across the codebase.**

I fixed the two instances on Lists because that surface is read fastest and
the field was actively misleading there. The same field is read in 45 other
non-test files. A retirement plan already exists — `docs/f013-pricing-authority-design.md`,
PR #374 — and a canonical replacement already exists in
`lib/outcomes/current-price.ts`, currently scoped to Outcomes. That is a
January project, not an overnight one, but it is the real fix and it is worth
knowing that tonight's change treats a symptom on one surface.
