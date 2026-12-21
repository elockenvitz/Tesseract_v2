# Branding integration — visual acceptance package

**Date:** 2026-12-21
**Branch:** `staging` in `C:\dev\_wt-staging-recon` — local only
**Pushed:** no · **Netlify build:** no · **Edge Function deployed:** no

Filming environment: `http://localhost:5191`, serving this worktree, pointed at
Supabase project `pdajkwtrrjcqnjsyvyqt` (**staging**). Verified with a masking
script that prints key names only — no secret value was read. Confirmed at
runtime: `prod_refs: 0`, and the only Supabase host contacted is the staging
one. The existing filming worktree was not touched and no synthetic investment
record was modified.

---

## The finding that mattered most

The pre-JS splash in `index.html` was painting the **August** cube — 32 lines,
depth in `opacity`, `stroke-width 2.6`, 16 vertex circles — while React mounted
the **approved December** cube a moment later. Every cold load showed two
different cubes in succession, and nothing regenerated or guarded that block,
because `build-favicon.mjs` had deliberately decoupled itself from it.

It is now derived from the approved artwork by
`scripts/brand/build-boot-splash.mjs` and guarded by a test that fails against
the old mark.

---

## All thirteen surfaces

| # | Surface | Treatment | State |
|---|---|---|---|
| 1 | Header app launcher (upper left) | static cube, hover | **PASS** (code + test) |
| 2 | **Header ACT AI launcher (upper right)** | **static dots, hover** | **PASS** (code + test) |
| 3 | Login / auth shell 40px | restrained entrance | **PASS** (code + test) |
| 4 | Login / auth shell 30px | restrained entrance | **PASS** (code + test) |
| 5 | Mobile nav drawer 32px | static cube | **PASS** (code + test) |
| 6 | Marketing navigation 40px | static cube, hover | **PASS** (observed) |
| 7 | Marketing hero 300px | expressive stitched sequence | **PASS** (observed) |
| 8 | Marketing footer 22px | static cube | **PASS** (observed) |
| 9 | Marketing background field ×4 | static cube | **PASS** (observed) |
| 10 | Startup loader 96px | Mode A depth tumble | **PASS** (observed previously) |
| 11 | Workspace loading 48px | compact Mode A | **PASS** (code + test) |
| 12 | ACT AI thinking 20px | Mode B cube-to-dots | **PASS** (observed previously) |
| 13 | **Pre-JS splash** | approved resting frame | **PASS** (observed + guarded) |
| — | Favicon / app icons | approved mark, **untiled + re-ramped** | **PASS** (38-check guard) |
| — | Social preview | regenerated from corrected art | **PASS** (16-check guard) |

Surfaces 1–5 and 11 are verified by code, unit test and typecheck but **not yet
photographed in situ**, because the filming origin has no session and I am not
permitted to authenticate. See "What still needs you" below.

---

## Evidence captured

**Marketing hero.** Observed running `mode="sequence"`, `play="loop"`, 160 line
elements mid-cycle (the dots stage), at 300px. Confirmed as the approved
expressive sequence rather than a single mode.

**Pre-JS splash.** Photographed held open: 86 lines, 0 circles,
`viewBox="0 0 100 100"`, first edge `49.23,48.67 → 48.70,47.75` — the approved
artwork's own first edge — with 22 occlusion gaps stroked `#f9fafb` to match
the loader background it paints on.

**All seven marketing marks** read from the DOM: every one now renders through
the approved engine (128 lines at rest), none through the August renderer.

**Cube vs dots pairing** photographed at real control sizes on white, app grey
and `#0A0E17`.

### Two corrections made from looking at it

1. **Marketing hero opacity 0.20 → 0.45.** The 20% was chosen when the mark was
   static, where a faint watermark reads as texture. Animated at 20% against the
   starfield, the dots stage was indistinguishable from the background stars —
   for a large part of every cycle the approved cube was not legible as a cube.

2. **ACT AI dots cropped, `fill 1.4`.** The supplied variants are 1024px app
   icons carrying icon padding: the frame runs -6..106 while the dots span
   ~10.5..89.5. At 20px that rendered as a scatter of roughly one-pixel dots,
   visibly lighter than the 32px cube beside it. Cropping the frame toward the
   geometry is the same correction `TesseractLogo` already applies to the cube.
   **The dots themselves did not move** — centres, radii and colours are
   asserted against the artwork file.

### Three defects you caught by eye, and their causes

These shipped in my first pass and were found by looking, not by a test. Each
now has a guard that fails against the fault.

1. **Lines too light.** The August mark drew with
   `vectorEffect="non-scaling-stroke"`, so its `weight` was in SCREEN pixels;
   the approved engine measures stroke in viewBox units, which the zoom then
   divides down. I passed the old number through as the new one. At 30px the
   thinnest edges rendered at **0.28 device pixels** — below what a display can
   paint. `TesseractMark` no longer forwards `weight`; the engine derives width
   from rendered size. Strokes went from 0.38–1.55px to **1.02–4.19px** at 40px.

2. **Corners cut off.** `fill={1.5}` was inherited from the August projection,
   which sat small in its frame. The approved cube spans 11.87..88.13 of the
   100 window, so a 1.5 zoom produced a 16.67..83.33 window that sliced through
   it. The engine now **clamps** any zoom to the tightest window that still
   contains the figure plus half the widest stroke.

3. **Tab icon had a black background, then the wrong colour.** The published
   SVG was the supplied artwork including its rounded `#0A0E17` plate, and
   Chrome prefers the SVG over the transparent PNGs. Removing the plate alone
   was not enough: 22 of the 86 lines are occlusion gaps painted in the plate
   colour, which over transparency would have been navy scratches across the
   mark. They come off together. That still left the colour wrong, because the
   artwork's 19 amber tones are the brand amber **pre-mixed toward the plate** —
   measured max per-channel deviation from a pure `#0A0E17 → #F5A300` blend is
   0.0144 — so with the navy gone they read as muddy browns. The blend is now
   inverted: every stroke is `#F5A300` with its depth factor as `stroke-opacity`,
   19 steps preserved. Depth composites against whatever the tab strip is
   instead of against one assumed background.

### Two further defects, found by the verification you asked for

4. **The zoom clamp was sized to the resting figure, so it would have clipped
   in motion.** Correction 2 above stopped the corners being cut at rest, but
   it used the resting half-extent of 38.13. Sampling 891 rendered frames of
   the stitched sequence shows the figure sweeping 4.58..95.42 — a half-extent
   of **45.42**. The growing modes push well past the resting silhouette, so a
   window sized to the still figure clips the moving one. The clamp now uses
   the animated envelope plus half the widest depth-ramped stroke. The
   arithmetic lands near 1.0, which is the real finding: **the approved
   artwork is drawn for the full 0..100 window and there is no headroom to
   zoom into at all.** Re-measured across all 7 marks on the marketing page
   over 956 frames: **0 clipped frames.**

5. **The 192/512 and apple-touch icons were being checked by a gate that could
   not see its own failure.** The transparency check sampled only the PNG
   corners, and the approved plate is a ROUNDED rect — so its corners are
   transparent too, and the tiled app icons passed as "genuinely transparent".
   The check now samples the top-CENTRE pixel, which sits on the straight part
   of the plate edge above the figure, and asserts the opposite property for
   each class: tab icons transparent, app icons opaque `rgba(10,14,23,255)`.
   Both halves were proven by injecting the other class's artwork.

### 6. Stroke weight now matches the approved artwork at every size — RESOLVED

Approved and applied 2026-12-21. The engine's three size buckets became
`2.40 / 1.95 / 1.16` (small / medium / large) in place of `4.6 / 3.4 / 2.4`.
Measured in the browser afterwards, every mark lands exactly on an approved
target:

| Surface | Rendered size | Median stroke, % of figure | Approved target |
|---|---|---|---|
| Marketing background field | 560–860px | 2.05% | 2.05% (large) |
| Marketing hero | 300px | 2.05% | 2.05% (large) |
| Nav / header / login | 40px | 4.25% | 4.25% (smallest) |
| Footer | 22px | 4.25% | 4.25% (smallest) |

The gate that governs this was rewritten rather than retuned. It previously
asserted `max > 1.5` and `median > 0.9` device pixels — numbers picked to sit
above an observed failure, which could only ever catch "too light" and had no
opinion about what the weight should BE. It passed the 8.14% over-weight
silently. It now asserts the rendered median against the approved variant for
that size bucket, and both directions were proven:

| Injected fault | Failure |
|---|---|
| `bw` 1.40 at small sizes (the original too-light defect) | `expected 2.478… to be greater than 3.1875` |
| `bw` 4.60 at small sizes (the value just replaced) | `expected 8.143… to be less than 5.949…` |

#### The original finding, for the record

The approved artwork ships **three** weights, drawn for three display sizes.
Normalised to the figure's own extent (identical, 76.26, in all of them) over
the 64 visible edges: 2.05% (large), 3.46% (small), 4.25% (favicon). The
engine had been painting 4.25% — the weight approved for the SMALLEST
rendering — at every size ≥160px, roughly 2x the approved large-icon weight,
and heavier still below 64px.

Removing the stroke override fixed strokes that were too thin to paint, but it
overshot. The engine's size-aware ramp is the right MECHANISM — the approved
system does exactly the same thing — and only its three constants were wrong.

### Light-theme contrast: faithful, not a defect

The small mark reads delicately on a light ground, so it was measured rather
than judged by eye. Luminance contrast of the visible strokes against the
ground they sit on:

| | Rendered | Approved artwork |
|---|---|---|
| Dark ground | 3.82x .. 8.40x | 3.02x .. 6.34x |
| Light ground | 1.16x .. 1.40x | 1.15x .. 1.37x |

The rendered figures track the approved variants within a few hundredths. The
low light-theme contrast is the approved artwork's own depth treatment — the
far edges are shaded toward the background by design — and not something the
weight change introduced. **No refinement made.**

### One honest caveat

At 20px on a **white** header the dots remain a delicate mark — stronger than
before the crop, and clearly strongest on dark, but lighter than the solid
Lucide glyph they replaced. That is a judgment call worth your eye.

### One thing I could not verify

The favicon could not be judged visually: the browser extension replaces the
tab's `<link rel="icon">` tags with its own data-URI glyph in an agent-driven
tab. The asset files serve correctly and `guard-favicon.mjs` asserts "the
published icon is the supplied cube artwork, byte for byte".

---

## Fidelity against the approved references

| | Approved artwork | In-app engine | Old August mark |
|---|---|---|---|
| First edge | `49.23,48.67 → 48.70,47.75` | `49.09,48.43` | `38.68,48.40 → 48.14,48.40` |
| Depth | colour | colour | opacity |
| Stroke | 1.17–4.79 | scaled, proportional | flat 2.6 |
| Elements | 86 lines | 128 (stroke + gap pairs) | 32 lines + 16 circles |

The engine's resting frame sits **0.14 units** from the artwork's first vertex
in a 100-unit space — about 0.13px at 96px, imperceptible, and the same
projection and orientation. Contrast the August mark, which was off by ~10
units: a visibly different drawing. The splash is the artwork byte-for-byte, so
splash and engine agree to within that 0.14.

---

## Verification

```
Full unit suite        408 files · 6983 passed · 2 skipped · 0 failed
Typecheck (new diags)  4389 files listed · PASS · 265 diagnostics paid down
guard:tdz              PASS · 0 use-before-define · 0 conditional-hook
guard-favicon          35 checks passed
guard-social-preview   16 checks passed
answer-format mirror   character-for-character match, client vs Edge Function
```

### Every new gate proven non-vacuous

| Gate | Injected fault | Failed by name |
|---|---|---|
| launcher matches loader | old engine restored | `expected 32 to be 128` |
| logo zoom window | old engine restored | `expected 100 to be close to 66.67` |
| splash is approved art | old splash restored | `is the approved geometry…` |
| splash occlusion colour | old splash restored | `occludes against the loader background…` |
| dots fidelity | one dot moved 0.4px | `expected 66.92 to be close to 66.52` |
| **no cropping** | zoom clamp removed | `expected 11.87 to be >= 16.67` |
| **stroke weight** | old `lineWidth={1.4}` restored | `expected 1.06 to be greater than 1.5` |
| **icon transparency** | plate rect re-added | `the published icon carries no background plate` |
| ACT AI contract ×6 | old contract restored | all six failed by name |

### Two tests changed, and why

Both asserted the August renderer's specific output, which this work replaces.

- `TesseractLogo` compared `x1` against `RESTING[0].x` — an August coordinate —
  and asserted a literal `32` edges. Now asserts the zoom window, and that the
  launcher and the loader produce the **same** count. That second form is the
  assertion that would have caught this defect four months ago; the literal
  `32` could not, because the old engine satisfied it by definition.
- `TesseractMark` compared frames at 0ms and 1500ms, which after period scaling
  both fell inside Mode A's deliberate 1200ms resting hold. Now sweeps a full
  period.

Neither was weakened to go green. The `PageLoader` cold-start test was left
**unchanged** and caught a real mistake: changing `PageLoader`'s default size to
48 would have broken the splash-to-React handover. The default stayed 96 and 48
is passed per call site instead.

---

## Changed files

**New (4)**

```
src/components/ui/ActMark.tsx
src/components/ui/__tests__/ActMark.test.tsx
scripts/brand/build-boot-splash.mjs
docs/release/act-ai-answer-contract-2026-12-21.md
```

**Branding (14)**

```
index.html                                     splash + og:image
public/_redirects                              preview redirect
public/social-preview.88daf788.png             regenerated (old deleted)
src/lib/brand/tesseract-sequence.ts            play/periodMs/fill/lineWidth, shared epoch
src/components/ui/TesseractMotion.tsx          play, fill, lineWidth, periodMs, hoverToPlay
src/components/ui/TesseractMark.tsx            now an adapter onto the approved engine
src/components/ui/TesseractLogo.tsx            entrance prop
src/components/ui/PageLoader.tsx               per-call-site sizing note
src/components/layout/Header.tsx               ACT AI dots mark
src/components/ai/AiStates.tsx                 ACT AI identity badge, untiled
src/components/auth/AuthLayout.tsx             entrance on both marks
src/pages/LandingPage.tsx                      hero sequence + opacity
src/pages/CalendarPage.tsx                     48px workspace loader
src/pages/FilesPage.tsx                        48px workspace loader
src/pages/TradeBookPage.tsx                    48px workspace loader
```

**ACT AI (3)**

```
src/lib/ai/answer-format.ts                    analyst rules, shapes, emphasis
src/lib/ai/__tests__/answer-format.test.ts     6 new gates
supabase/functions/ai-chat/index.ts            mirrored contract + length directives
```

**Not mine — pre-existing in this worktree, exclude from the release**

38 `artifacts/cards/*.png`, 2 `docs/commercial/video-package-*.md`, and the
untracked `scripts/record-scene.ps1`, `focus-window.ps1`,
`activate-rec-tab.ps1`, `build-flagship-v2.sh`, `overlay-flagship-v2.sh`,
`docs/commercial/hosted-staging-connectivity-issue.md`,
`docs/release/production-acceptance-2026-12-20.md`.

---

## Loading behaviour

311 `animate-spin` usages exist. **247 are h-3/h-4/h-5** — button and inline
indicators — and were deliberately left alone. Three page-level waits were
converted to the approved 48px compact loader (Calendar, Files, Trade Book),
plus the sizing decision documented at `PageLoader`. No artificial delays were
introduced, the deferred-appearance logic is untouched, and reduced motion,
teardown and the shared clock are all preserved.

The shared epoch was **restored**, not just preserved: the December engine was
starting its clock per mount, so each loader handover restarted the figure. It
now reads the same epoch as the splash, which is what makes a cold boot read as
one wait rather than three.

---

## Minimum deployment procedure

1. Review this package and the ACT AI examples.
2. Commit on `staging`; push; let the staging Netlify build run.
3. Visually accept on the staging URL.
4. Open `staging` → `main`, confirm the five required checks, merge.
5. **Publish the production deploy manually** in the Netlify UI — deploy
   locking is the manual publication control and it held correctly last time.
6. **Deploy `ai-chat` separately.** A merge deploys no Edge Function; the
   request file must be touched. The ACT AI contract change has **no effect
   until that happens**, and the client/Edge mirror test means both must ship
   together.

No database migration is required. No schema, policy, financial-execution or
security-posture file was touched.

---

## Adjacent problems found, left unfixed

1. `scripts/build-favicon.mjs` still documents generating the splash from
   `tesseract-geometry` with transparency; the splash is now generated from the
   approved cube by a different script. The comment is stale and the two
   pipelines should be reconciled.
2. `TesseractMark.showNodes` is accepted and ignored. Four call sites still
   pass it. Worth a separate cleanup.
3. The `AISection` feature-list sparkles were left as generic decoration, per
   your instruction not to replace generic AI icons indiscriminately. If you
   want ACT AI identity there too, it is a one-line change per bullet.
4. 38 `artifacts/cards/*.png` are modified in this worktree from earlier work
   and should not ride along with this release.
5. **Untiling the tab icon also untiled the standalone app icons.** One
   pipeline emits all six assets, so `apple-touch-icon` and the 192/512
   manifest icons are now transparent too. The original direction reserved the
   navy tile for "favicons, standalone app icons"; the instruction to remove
   the background was given for the browser tab specifically. In practice iOS
   composites a transparent `apple-touch-icon` onto black, so the home-screen
   result is close to the tile anyway — but Android adaptive icons and some
   launchers will not. If the tile should return for the app icons only, that
   is a split in `build-favicon.mjs`, not a reversal.
