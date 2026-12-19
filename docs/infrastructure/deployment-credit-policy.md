# Deployment credits: what went wrong, and the standing policy

**Opened:** 2026-12-16
**Status:** diagnosis complete and evidenced. Infrastructure configuration is
being RETAINED by founder decision; the policy below is the adopted remedy.

---

## The finding

**The staging project treats the `staging` branch as its production branch, so
every merge to staging is billed as a production deployment at 15 credits.**

Not inference. One deploy record carries both facts at once:

```
deploy 6b2222401db57a8577dc80af   (tesseract-platform-staging)
  "branch":  "staging"
  "context": "production"      <-- billed
  "deploy_time": 341
```

Netlify's current billing documentation gives the rates:

| | Credits |
|---|---|
| Production deploy | **15 each** |
| Deploy Preview | **0 — free and unlimited** |
| Branch deploy | **0 — free and unlimited** |
| Failed deploy | **0 — not counted** |
| Rollback to an earlier production deploy | **0** |

The billing page reads 72 production deployments for 1,080 credits.
1,080 / 72 = 15 exactly, which corroborates the rate independently.

---

## What it cost

Read from the Netlify deploy list, not estimated. Published
(`context=production`, `state=ready`) deploys on `tesseract-platform-staging`:

| Window | Published | Credits |
|---|---|---|
| 2026-12-15 18:00 → 2026-12-16 05:31 UTC (the overnight session) | **26** | **390** |
| 2026-12-15 03:31 → 2026-12-16 05:31 UTC (the full day) | **36** | **540** |

540 credits is **48% of the 1,116.6 consumed across the whole 5 Dec – 4 Jan
period**, from one day on one branch. 221.3 credits remain — **14 production
deploys** before the account stops deploying, on a plan with a hard limit and
no auto-recharge.

### The part that bought nothing

Of the 26 overnight deploys, **14 rebuilt and republished a byte-identical
application** — they touched only `docs/` or `.github/`:

```
cda432c4  Repin ai-chat to the #597 squash, and deploy it          [.github,docs]
cac45942  The complete recording package for all six videos        [docs]
8a1986dc  Apply register_research_subject to staging               [.github]
ba42c13c  Apply the register_research_subject ambiguity fix        [.github]
0856b636  Correct Video 4: no firm target to film                 [docs]
877f96a3  Record the measured outcome of the ai-chat deploy        [.github]
5994d59b  Apply the assets write-surface close to staging          [.github]
cbe76a02  Prepare the isolated ANT production remediation          [docs]
1088357c  Update the execution checklist through PR #613           [docs]
3a28f899  Re-verify the recording package against the deployed app [docs]
762e7e64  Add the coordinated production release manifest          [docs]
59f5fc97  Prepare the NOW/BKNG remediation                         [docs]
8d301874  The Tier 1 sector SQL would have aborted on production   [docs]
057cd12a  Update the checklist through #623                        [docs]
```

**210 credits — 54% of the overnight spend — to publish the same bytes.**

This came directly from how that session was run: documentation and checklist
commits were merged one PR at a time, specifically so progress would survive a
context loss. Each bought a 5.7-minute rebuild of an application that had not
changed. The engineering discipline was right; the delivery mechanism was
wrong, and the cost was invisible because nothing in the loop reported it.

### What was NOT the problem

Deploy previews are being correctly skipped. 49 preview records exist for the
same window, all `skipped: true` or `state: error`, none billable. The
`[preview]` opt-in gate works as designed and is not implicated.

---

## Recorded, not acted on: the trap in the obvious fix

Changing the Netlify production branch would remove the charge, and the
founder has decided against restructuring. Recording the trap in case that is
ever revisited, because it is not obvious and it fails silently:

`scripts/netlify-should-build.mjs` decides whether to build, and its first
condition is `context === 'production' || branch === 'main'`. Moving staging to
a branch deploy flips `CONTEXT` to `branch-deploy`; `staging` is not `main`, so
the gate falls through to the `[preview]` marker check, finds no marker, and
**skips** — exit 0, an ordinary skip, a green deploy record, no error.

Demonstrated directly:

```
$ CONTEXT=branch-deploy BRANCH=staging node scripts/netlify-should-build.mjs
  netlify: skipping build for "staging".
  exit=0      <-- SKIP. Staging would simply stop updating.
```

The first symptom would be somebody asking why a merged fix was not on the
site, days later, with nothing red to explain it. Any such change must name
`staging` in that gate **first**, as a separate, earlier commit.

---

## Standing policy for autonomous sessions

The previous rule — "do not incur new spending" — did not cover this, and was
read as satisfied all night while 540 credits were consumed. **Consuming a
prepaid allowance is spending.** Replaced with the following.

### Hard limits

1. **No autonomous action may cause a Netlify build.** Under the retained
   configuration that means **no merges to `staging` or `main`** without
   explicit per-occasion approval.
2. **No pushes at all during a restricted session**, including feature
   branches. A skipped preview still creates a deploy record, which means a
   build container started to evaluate the ignore command. That cannot be
   conclusively called "no build", so it is treated as one.
3. No deploy by any route: GitHub merge, CLI, API, build hook, retry, re-run,
   empty commit, or workflow dispatch that checks out and builds.
4. No purchase of credits, plan upgrade, or auto-recharge.

### Permitted without approval

- All local work: code, tests, typecheck, lint, guards, local production builds.
- Local commits on local branches, held unpushed.
- Read-only inspection of Netlify, Supabase, and GitHub.
- `workflow_dispatch` of a workflow that performs **no build** — confirmed by
  reading it — and only when the underlying operation is separately authorized.

### What a session must report

Any session that could consume a metered allowance states, in its report:

- The allowance touched, the unit, and the count consumed.
- The remaining balance.
- Whether any consumption bought nothing (a rebuild of identical output).

"Nothing was purchased" is not a sufficient statement about consumption. Where
exact usage cannot be determined, say so rather than reporting an assumed zero.

### Batching

Work accumulates locally and ships as one coordinated release. Fourteen
documentation merges should have been one. A release request names every
change in the batch and asks for one deployment.

### The general rule

**A prepaid allowance is a budget, not a free resource.** Before an autonomous
session begins, every metered resource it can consume — deployment credits,
build minutes, AI tokens, API quota, database compute — is named with its
remaining balance and per-action cost, or treated as forbidden.

---

## Evidence index

- Deploy record proving `branch: staging` + `context: production`:
  `6b2222401db57a8577dc80af`
- Deploy list: `netlify api listSiteDeploys` (read-only), 100 records per site
- Billing rates: Netlify "How credits work", retrieved 2026-12-16
- Gate behaviour: `scripts/netlify-should-build.mjs` run directly with
  `CONTEXT`/`BRANCH` set
- Nothing queued or running on either site at the time of writing
