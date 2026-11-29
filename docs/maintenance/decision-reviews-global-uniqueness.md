# Maintenance item: `decision_reviews.decision_id` is globally unique

**Status: open, low priority. Do NOT fix it the way `price_targets` was
fixed.** Raised 2026-11-28 while scoping the price target uniqueness keys
to the tenant. Recorded separately so that work stayed reviewable.

## The observation

```
decision_reviews_decision_id_key  UNIQUE (decision_id)
```

`decision_id` is `text`, carries no `organization_id`, and the key is
global across all 29 organizations. On its face this is the same shape as
the two price target keys that migration
`20261128120000_price_target_tenant_uniqueness.sql` had to scope.

## Assessed practical risk: low, and the reasoning matters

Measured against production:

| | |
|---|---|
| Rows | 9 |
| `decision_id` values that are uuid-shaped | **9 of 9**, all exactly 36 chars |
| `subject_type = 'idea'` | 3 |
| `subject_type = 'unknown'` | 6 |

Every write path supplies a row id, never a composed or human-readable
string: `useDecisionAccountability.ts` passes `item.id`, `evt.id` and
`d.id`, and `useDecisionReview.ts` passes the `decisionId` it was handed.
Those ids are `gen_random_uuid()` values on org-scoped parent tables.

So a cross-tenant collision would need two organizations to generate the
same uuid. **There is no practical collision risk**, and no user-facing
defect to fix. This is unlike `price_targets`, where the colliding values
were `(asset_id, type)` drawn from a *shared global* table and collision
was not merely possible but already present in production data.

## Why scoping this key would be actively harmful

`src/hooks/useDecisionReview.ts:170`:

```ts
.upsert(payload, { onConflict: 'decision_id' })
```

**The global uniqueness is load-bearing.** It is the upsert's conflict
target, which is how saving a review a second time updates the existing
row instead of inserting a duplicate. Changing the constraint to
`UNIQUE (organization_id, decision_id)` without changing that
`onConflict` would make the upsert fail to match any constraint, and
Postgres would reject it. A reviewer who pattern-matched this onto the
price target migration and "fixed" it would break saving a decision
review.

If it is ever changed, both halves move together, in the same change:

1. `onConflict: 'organization_id,decision_id'` in `useDecisionReview.ts`.
2. The constraint, with `organization_id` NOT NULL first, because 
   `onConflict` cannot match a partial or nullable-grouped key the way
   `NULLS NOT DISTINCT` allows. Check how many rows have a null
   `organization_id` before assuming that is free; the column is nullable
   today.

A regression test covering the second save of a review would be the gate.

## Adjacent, also unfixed

**6 of 9 rows carry `subject_type = 'unknown'`.** The CHECK constraint
`decision_reviews_one_subject` permits it when no typed subject id is set,
so these are reviews not linked to an idea, a decision request or a trade
event. That is the untyped free-text record this product exists to
replace, sitting in the table named after the idea. It is a data quality
item, not a schema one, and it is out of scope here. The demo seeder
deliberately writes only `subject_type = 'idea'` rows with a real
`trade_queue_item_id`, and a test asserts it.

Related: `project_decision_reviews_point_at_ideas` and
`project_decision_reviews_tenant_isolation` in the team notes.
