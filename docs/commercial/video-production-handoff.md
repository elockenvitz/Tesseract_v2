# Commercial video production — handoff index

An index, not a rewrite. Everything here points into work that already exists;
nothing in the underlying package has been altered.

## Where the material lives

| Document | What it holds |
|---|---|
| `docs/commercial/video-recording-package.md` | **The master package**, 517 lines. All six videos: objective, narration, storyboard, exact navigation, and the figures verified against the live app. |
| `docs/recording-the-demo.md` | Mechanical recording guidance: capture setup and how to drive the app. One correction to it is recorded at line 28 of the master package. |
| `docs/commercial/demo-script-90s.md` | The short-form 90-second cut. |
| `docs/handoff/video-session-financial-reference.md` | The figures reference, so narration and screen cannot disagree. |

## The six videos

Section lines are in `video-recording-package.md`.

| # | Title | Line | Depends on the 22 Dec baseline? |
|---|---|---|---|
| 1 | The record of a decision | 79 | No |
| 2 | A recommendation, and the decision on it | 129 | **Analyst seat** — founder must sign in |
| 3 | Where the book is actually concentrated | 170 | No |
| 4 | The coverage case, not the best case | 217 | **Yes** — the NVDA Asset Page scene |
| 5 | Adding a security nobody seeded | 294 | No |
| 6 | What the firm already knows about one name | 355 | **Analyst seat** — founder must sign in |

**Recording order** is at line 391 and was chosen deliberately. **Figures
re-verified against the deployed app on 16 Dec** are at line 410 — read that
before filming, as it corrects earlier numbers, including a 65-point error on
NVDA in Lists and the dashboard, and it establishes AMZN as the best asset for
the disagreement scene.

## Which shots depend on the December 22 baseline

**Video 4's NVDA Asset Page scene, and only that.** The master package's
"Still unfixed, and visible on camera" section (line 492) lists three defects.
Tonight's work closes two of them in code:

| On-camera defect | State |
|---|---|
| "Nobody has rated NVDA yet" | **Fixed in code** (`b76b922a`) — now "Rating not assigned" |
| "Delivery unstated" beside the price | **Fixed in code** (`57004f80`) — now "Real-time or delayed not stated" |
| "Nobody has written what this company does" | **Open.** A genuine data gap: NVDA has 7 written sections and no `business_model` row. 22 Dec data task. |

Neither fix is on any build that can be filmed today. So Video 4 should not be
recorded until after the 22 December deployment, or those frames will show
copy that is about to change.

Videos 1, 3 and 5 do not touch the changed surfaces and can be recorded
against the current build.

**Do not revise line 492 of the master package until after the deployment.**
That section describes what a camera would see, and today a camera still sees
the old copy.

## What needs the founder personally

1. **The analyst and CIO seats.** Signing in requires `DEMO_SEAT_PASSWORD`
   typed into a login form. Entering a password to authenticate is outside
   what I may do, so every verified frame in the package is from the PM seat.
   Videos 2 and 6 are materially stronger from the analyst seat. This is
   unrelated to any deployment and will not resolve itself.
2. **Screen recording itself.** The only capture available to me is a silent
   animated GIF of a browser tab — no audio, no cursor emphasis, no editing.
   Useful as a reference clip for whoever records properly; not a deliverable.
3. **NVDA demo content**, if Video 4's Overview is to be filmed without
   scrolling past an empty section.

## Readiness status

| Component | Status |
|---|---|
| Narration scripts | Complete, all six |
| Storyboards | Complete, all six |
| Navigation sequences | Complete and verified against the live app on 16 Dec |
| Demo accounts | PM seat verified. **Analyst and CIO seats blocked on the founder.** |
| Demo data | Verified, except NVDA's missing business-model section |
| Recording automation | None beyond GIF capture, which is not production-grade |
| Financial figures | Re-verified 16 Dec; see line 410 |

Nothing in this lane needs further engineering investigation. It needs the
22 December deployment for Video 4, and the founder's own login for Videos 2
and 6.
