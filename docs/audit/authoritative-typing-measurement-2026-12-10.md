# Authoritative database typing: one valid measurement

**Date:** 2026-12-10. **Supersedes** the invalidated run of 2026-12-09, where
the candidate file was stashed while the compiler was reading it.

---

## The headline, which is the opposite of the standing assumption

The authoritative schema **removes 4,431 diagnostics**, more than half the
repository's total.

| | inert `database.ts` (today's `main`) | authoritative `database.ts` |
|---|---|---|
| diagnostics | **8,406** | **3,975** |
| `Relationships` keys | 4 | 314 |
| file size | 40,217 bytes | 702,315 bytes |
| wall-clock compile | **2m 20s** | **28m 07s** |
| exit code | 2 | 2 |

The standing story was that integrating the real schema would produce "an
uncontrolled thousands-of-errors change". It produces **fewer** errors than
the repository has today. What it costs is **twelve times the compile time**,
and that is the finding that actually governs whether it can ship.

### Why this measurement is trustworthy and the last one was not

Both runs used the identical command in the identical worktree at the
identical commit, with **only `src/types/database.ts` swapped**:

```
NODE_OPTIONS=--max-old-space-size=8192 npx tsc -p tsconfig.app.json --noEmit
```

- Worktree `C:/dev/_wt-types-measure`, commit `df621d2e`, untouched for the
  duration of each run. Editing the tree mid-compile is exactly what ruined
  the previous attempt.
- The inert measurement came to **8,406**, which is `MAX_REPO_ERRORS` in
  `scripts/typecheck-cards.mjs` **exactly**. That is the independent check
  that this command is the same one the existing gate measures, so the two
  columns above are directly comparable rather than two different questions.
- The candidate was NOT measured against `main`. `df621d2e` is 19 files behind
  `main`, so a branch-to-branch diff would have confounded the schema with
  everything else. Swapping one file removes that.

---

## Where the 4,431 go

| code | inert | authoritative | delta | what it means |
|---|---|---|---|---|
| TS2339 property does not exist | 4,853 | 690 | **-4,163** | row types resolving to `never`, now resolving to rows |
| TS2345 argument not assignable | 707 | 332 | -375 | same cause, at call boundaries |
| TS2769 no overload matches | 425 | 204 | -221 | `.insert()` / `.update()` against `never` |
| TS2698 spread types | 76 | 0 | -76 | spreading a `never` |
| TS6133 declared but never read | 1,764 | 1,764 | **0** | **unrelated to typing** |
| TS2322 type not assignable | 216 | **466** | **+250** | the interesting ones: see below |
| TS18047 possibly null | 51 | 51 | 0 | unrelated |

Two things worth saying plainly:

- **1,764 of the remaining 3,975 (44%) are TS6133** — unused locals and
  imports, identical in both columns. They are lint-grade debt that
  `tsconfig.app.json` surfaces as errors, and no amount of schema work
  touches them. The typing-attributable remainder is ~2,200, not 3,975.
- **TS2322 is the only code that gets WORSE**, and that is the point. With no
  usable schema there is nothing to be unassignable *to*.

---

## The files that get worse are the files with real bugs

| file | inert | authoritative | delta |
|---|---|---|---|
| `src/hooks/useChartData.ts` | 17 | 42 | **+25** |
| `src/components/notes/UniversalNoteEditor.tsx` | 105 | 128 | +23 |
| `src/lib/audit/audit-service.ts` | 1 | 9 | +8 |
| `src/hooks/ai/useAiArtifacts.ts` | 0 | 6 | **+6** |
| `src/hooks/usePilotScenario.ts` | 4 | 10 | +6 |
| `src/lib/org-activity-log.ts` | 2 | 7 | +5 |
| `src/components/ideas/widgets/RelatedAssets.tsx` | 11 | 15 | +4 |

And the largest reductions, for contrast:

| file | inert | authoritative | delta |
|---|---|---|---|
| `src/components/coverage/CoverageManager.tsx` | 453 | 85 | -368 |
| `src/hooks/useAttention.ts` | 263 | 35 | -228 |
| `src/pages/WorkflowsPage.tsx` | 381 | 180 | -201 |
| `src/pages/SimulationPage.tsx` | 254 | 93 | -161 |
| `src/lib/services/simulation-share-service.ts` | 129 | 4 | -125 |

---

## What the real types actually caught, separated by whether it is a defect

### REAL, and already gated: nine relations that do not exist

`useChartData.ts` (+25), `useAiArtifacts.ts` (+6) and `RelatedAssets.tsx` (+4)
gain errors because they query relations absent from production. A full sweep
of every literal `.from()` target against production's 314 `public` relations
found **nine**:

| relation | reachable? | call site |
|---|---|---|
| `ai_artifacts` | **yes** | `src/hooks/ai/useAiArtifacts.ts` |
| `asset_workflow_checklist` | **yes** | `src/hooks/useCapture.ts` |
| `investment_themes` | **yes** | `src/hooks/workflow/useWorkflowQueries.ts` |
| `profiles` | **yes** | `src/components/projects/CreateCollectionModal.tsx` |
| `theme_asset_links` | **yes** | `src/components/ideas/widgets/RelatedAssets.tsx` |
| `chart_configurations` | no | `src/hooks/useChartData.ts` |
| `chart_templates` | no | `src/hooks/useChartData.ts` |
| `custom_data_series` | no | `src/hooks/useChartData.ts` |
| `shared_charts` | no | `src/hooks/useChartData.ts` |

Each is a PostgREST 42P01 at runtime. Two carry **writes**:
`.update({ view_count })` on `shared_charts` and `.update({ use_count })` on
`chart_templates`. Three look like renames the query never followed:
production has `themes` not `investment_themes`, `theme_assets` not
`theme_asset_links`, and `users` / `user_profile_extended` but no `profiles`.

`useChartData.ts` has **zero non-test importers**, which is why its four are
dead code rather than broken features.

**Gated in #485** by `npm run guard:relations`, wired into the required
`Type check (cards)` job. That guard needs the relation NAMES only, so it runs
in 300ms and does not wait on the 28-minute compile. Three injections prove it
fails when it should.

### NOT a defect, and must not be reported as one: 14 null-vs-undefined

`audit-service.ts` (+8) and `org-activity-log.ts` (+5) gain errors of the form
`Type 'string | null' is not assignable to type 'string | undefined'`. Those
look like invalid writes and are not. Both are **RPC calls**, and the
generated `Args` type models an optional parameter as `p_x?: string`
(omittable), while the code passes an explicit `null`.

Explicit `null` and omission are only equivalent when the SQL default IS null,
so this was checked against the live signatures rather than assumed:

```
record_audit_event(..., p_entity_display_name text DEFAULT NULL::text,
  p_parent_entity_type text DEFAULT NULL::text,
  p_parent_entity_id uuid DEFAULT NULL::uuid,
  p_from_state jsonb DEFAULT NULL::jsonb, p_to_state jsonb DEFAULT NULL::jsonb,
  p_changed_fields text[] DEFAULT NULL::text[],
  p_metadata jsonb DEFAULT '{}'::jsonb, ...)
```

**Every `?? null` in the caller lands on a parameter whose default is NULL.**
The two parameters with non-null defaults (`p_metadata jsonb DEFAULT '{}'`,
`p_source_type text DEFAULT 'direct'`) are both given non-null values by the
caller (`?? {}` and `?? 'direct'`). So the behaviour is identical and these 14
are a convention mismatch in the generator, not 14 broken audit writes.

This is recorded at length because the superficial reading -- "the real types
found 14 invalid writes in the audit path" -- is wrong, alarming, and was one
query away from being checked.

### Found while checking the above: one duplicated function signature

`log_org_activity_event` exists **twice** in production, identical but for a
trailing `p_initiator_user_id uuid DEFAULT NULL`. PostgREST picks a candidate
by the argument names supplied, and the single caller
(`src/lib/org-activity-log.ts`) always supplies that argument, so resolution
is unambiguous **today**. A caller that omitted it could get
`PGRST203 could not choose the best candidate function`.

Latent schema drift, not a live defect. Dropping the older signature is
production DDL and needs founder approval, so it is recorded rather than
fixed.

### Still to work through

`TS2769 no overload matches` at write sites, 204 of them under the real types,
including `src/lib/services/holdings-snapshot-write.ts(317,13)` -- a snapshot
write path, so worth reading before anything else in that set. Not yet
examined.

---

## Recommendation on integration

**Do not merge the authoritative `database.ts` as it stands**, and do not let
it block the frontend release. The blocker is not the diagnostic count, which
is better than today's. It is the compile time:

- `Type check (cards)` currently takes **3m 11s** in CI.
- The same work with the authoritative schema took **28m 07s** locally with an
  8 GB heap.

That turns a required check into a 30-minute gate on every pull request, which
is its own way of losing a check.

The sequence that follows from the measurement:

1. **Done.** `guard:relations` (#485) takes the one finding class that is
   unambiguously a runtime defect and gates it in 300ms, with no schema
   integration at all.
2. **Next, and independent of the schema:** the 1,764 TS6133 unused
   locals/imports. Identical in both columns, so removing them is pure
   subtraction that makes every later measurement easier to read.
3. **Then:** work the TS2769 write sites from the authoritative run as a
   findings list, starting with `holdings-snapshot-write.ts`. Reading the
   compiler's output does not require shipping the types.
4. **Only then** decide whether to integrate, and measure the compile cost of
   a trimmed schema first. 314 relations is every relation in `public`; the
   frontend queries 267 and most of the 702 KB is `Relationships` metadata
   that only `select` with embedded resources needs.

The candidate stays preserved at `df621d2e` on
`types/authoritative-candidate` (pushed), unmerged and documented, so the
measurement is repeatable. The baseline run swapped the inert file into that
worktree; it has been restored and `git status` is clean, so the candidate is
byte-intact at 702,315 bytes with 314 `Relationships` keys.

### Repeating it

```
# candidate column
cd C:/dev/_wt-types-measure          # on types/authoritative-candidate
NODE_OPTIONS=--max-old-space-size=8192 npx tsc -p tsconfig.app.json --noEmit

# inert column, same tree, same commit, one file swapped
git show df621d2e^:src/types/database.ts > src/types/database.ts
NODE_OPTIONS=--max-old-space-size=8192 npx tsc -p tsconfig.app.json --noEmit
git checkout -- src/types/database.ts
```

Do not edit anything in that worktree while either run is in flight. That is
what invalidated the 2026-12-09 attempt.

---

## Verification limits, stated

- Both figures are from **one** run each. Neither was repeated, so the compile
  times carry whatever noise one run carries. The diagnostic counts are
  deterministic and do not.
- The candidate commit is 19 files behind `main`. That does not affect the
  comparison, which swapped one file inside one commit, but it does mean
  neither column is the diagnostic count of `main` today.
- `tsc` exited 2 in both columns. Exit 2 is "diagnostics reported", not a
  crash; the full output was parsed in both cases and the line counts are
  consistent with the per-file sums.
- The nine missing relations were confirmed against production with a single
  read while `transaction_read_only = on`. Reachability was established by
  importer tracing, not by exercising the UI, so "reachable" means the module
  is imported by a component, not that a user has reached it.
