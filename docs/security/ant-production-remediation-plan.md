# ANT: the isolated production remediation

Prepared 2026-12-15, updated 2026-12-16 after the staging apply.
**Nothing in here has been applied to production.**

A real user could not create a Trade Idea for ANT, the newly listed Anthropic
stock. This plan resolves that, and separately closes a privilege escalation
found while investigating it.

The two are **not the same change** and must not be approved as one. The
security fix is safe to apply now and does not help the user. The user's fix
depends on the security fix having landed first.

---

## 1. What production actually looks like today

Every line below was read from production on 2026-12-15, read-only
(`current_setting('transaction_read_only')` = `on`, verified by one read, never
by attempting a write).

### The privilege escalation

`public.assets` is the **global** securities universe. Every organisation reads
from it. On production:

| Policy | Command | Expression | Role |
|---|---|---|---|
| SELECT | `r` | `USING (true)` | `authenticated` |
| INSERT | `a` | `WITH CHECK (auth.uid() = created_by)` | `authenticated` |
| UPDATE | `w` | on `created_by` | `authenticated` |
| DELETE | `d` | on `created_by` | `authenticated` |

So **any authenticated user can insert a row into the universe every
organisation reads**, setting `identity_source`, `lifecycle_status`,
`current_price` and `market_cap` to anything, as long as `created_by` is
themselves.

**Why this was missed.** The grants are COLUMN-level, so the obvious check
reads clean:

```
has_table_privilege('authenticated','public.assets','INSERT')      -> false
has_any_column_privilege('authenticated','public.assets','INSERT') -> true
```

22 of 34 columns are insertable, including `identity_source`,
`lifecycle_status`, `current_price`, `market_cap`, `sector` and `created_by`.
The 12 research fields are not.

### Nothing legitimate uses it

- **No code in `src/` writes to the `assets` table** — on `staging` or on
  `main`. Searched both. Every `.from('assets')` hit that looked like a write
  is the **storage bucket** of the same name (`.upload`, `.remove`).
- The only writer anywhere is `scripts/staging/seed-staging.mjs`, which runs as
  `service_role` against staging.
- `service_role` and `postgres` both have `rolbypassrls = true`, and
  `assets.relforcerowsecurity` is `false`, so the SECURITY DEFINER RPC bypasses
  both policy and grant. **Revoking the client grants cannot break it.**

### The row census confirms it

| Figure | Value |
|---|---|
| Rows | 912 |
| `created_by IS NULL` (service_role loads) | 406 |
| Distinct creators for the other 506 | **exactly 1** (a 2025 seeding account) |
| Rows with `identity_source` not starting `yahoo_chart_v8:` | 1 |
| **Provisional rows** | **0** |
| Rows with `sector = ''` | 1 |

**No production user has ever created an asset.** Closing the write surface
removes a capability nobody is using.

### What is missing on production

Production's migration ledger stops at `20261207230000`. Sixteen migrations in
the repository are newer. Confirmed by probing the objects themselves, because
a missing ledger row proves nothing:

| Probe | Production |
|---|---|
| `register_research_subject` | **absent** |
| `assets_sector_not_blank` | **absent** |
| `calendar_oauth_states` | absent |
| `corporate_action_registry` | absent |
| `organization_memberships.coverage_admin` | absent |
| `assets.identity_source` / `lifecycle_status` | **present** |
| `assets_symbol_key` (UNIQUE on bare `symbol`) | **present** |

---

## 2. The finding that splits this release

**Production's frontend has no registration UI.** `src/lib/asset-discovery/`
and everything around it exist only on `staging`; `origin/main` has none of it.

That has two consequences, and they point in opposite directions:

1. **Closing the write surface breaks nothing.** No production client writes to
   the table, so the REVOKEs and policy drops remove an unused capability.
2. **Closing the write surface fixes nothing for the user either.** They cannot
   add ANT because ANT is not in the universe and their frontend offers no way
   to put it there. The RPC alone does not help: nothing on production calls it.

**The dangerous middle.** Applying `20261215210000` (the close) WITHOUT
`20261215190000` (the RPC) would leave production with neither a direct insert
nor a registration path. Today that changes nothing in practice, because no
client uses either — but it removes the only remaining escape hatch before the
replacement exists, and it is the ordering that a partial apply would most
plausibly get wrong.

**Apply the three together, in order, or not at all.**

---

## 3. Release A — the security fix

**Safe to apply now. Does not resolve the user's report.**

### Exact statements, in this order

| # | Migration | What it does |
|---|---|---|
| 1 | `20261215190000_register_research_subject.sql` | Creates the SECURITY DEFINER RPC. Validates the symbol, overrides provenance server-side, rate-limits, returns the existing row on conflict |
| 2 | `20261215200000_register_research_subject_fix_ambiguity.sql` | Fixes a column/variable ambiguity in the above |
| 3 | `20261215210000_close_assets_client_write_surface.sql` | REVOKEs client INSERT/UPDATE/DELETE, drops the write policies, normalises blank `sector`/`industry` |

### Dependencies — all satisfied on production

The RPC touches only `public.assets`, `public.organizations`, `public.coverage`,
`current_org_id()` and `auth.uid()`. All ten columns it inserts
(`symbol`, `company_name`, `exchange`, `asset_type`, `currency`, `mic`, `isin`,
`identity_source`, `lifecycle_status`, `created_by`) exist on production with
compatible types. `ON CONFLICT (symbol)` resolves against `assets_symbol_key`,
a non-partial UNIQUE index that production has.

**None of the other thirteen unapplied migrations is required.** This release is
genuinely isolated.

### What migration 3 does, precisely

1. `REVOKE INSERT, UPDATE, DELETE ON TABLE public.assets FROM authenticated`
   and `REVOKE ALL ... FROM anon`.
2. A `DO` block that **discovers** write policies by
   `pol.polcmd IN ('a','w','c','d')` and drops each by name. `'r'` is excluded
   so the SELECT policy survives — every organisation still reads the universe.
3. `UPDATE public.assets SET sector = NULL WHERE sector = ''` (and `industry`),
   then `CHECK (sector <> '')` on both, then drops the empty-string DEFAULT on
   **both** columns.

### Two defects this plan already survived

Both were found by RUNNING the regression suite, not by reading the migration.

1. **The policy drop was a silent no-op.** It named policies by invented
   spellings (`assets_insert` and so on) that match NEITHER database, and
   `IF EXISTS` turned the mismatch into success. The migration applied green
   having dropped nothing. Now it discovers by `polcmd`.
2. **It cleared the blank DEFAULT on `sector` but not `industry`.** The new
   CHECK then rejected **every insert, including `register_research_subject`'s
   own** — reproducing the user's original incident by a different route.

### Verification before approval

```
npm run test:migration-assets-write-surface
```

Asserts the suite is RED before the migration and GREEN after, reproduces the
bypass itself first, and treats a non-reproducing fixture as a failure.
**9/9**, and **14/14 with `--inject`**, five injections each caught by name.
Runs against a disposable local cluster on port 55452, never production.

### Proven on staging, on a real Supabase instance

Applied to staging on 2026-12-16 through
`.github/apply-migration-staging.request` (dry run 49713462783, apply
49713711055, both success). The before-state was recorded by read first, so
the after-state is checked against something rather than merely looked at.

**CORRECTION.** An earlier version of this section, and the commit messages of
PRs #613 and #615, claimed staging's policy names are NOT production's. **That
is wrong**, verified by reading production: both carry the identical four.

| Policy | Verb |
|---|---|
| `Users can create assets` | INSERT |
| `Users can update their own assets` | UPDATE |
| `Users can delete their own assets` | DELETE |
| `Users can read all assets` | SELECT |

What was true is narrower, and is stated above: the first draft named policies
by spellings that matched neither database.

The correction runs in our favour. The staging apply was a DIRECT REHEARSAL of
the production apply -- same four policy names, same privilege shape -- rather
than a test against different names. The evidence transfers more directly than
was claimed, not less.

What staging does NOT rehearse is scale and content: production holds **912
assets to staging's 39**, and its single blank-classification row is a
different row with a different history. Re-read the before-state on production
immediately before applying; do not reuse staging's numbers.

| | Before | After | Expected |
|---|---|---|---|
| `has_any_column_privilege(authenticated, assets, INSERT)` | `true` | **`false`** | false |
| `... UPDATE` | `true` | **`false`** | false |
| `has_table_privilege(authenticated, assets, DELETE)` | `true` | **`false`** | false |
| Write policies | **3** | **0** | 0 |
| SELECT policies | 1 | **1** (`Users can read all assets`) | survives |
| `assets_sector_not_blank` | absent | **present** | present |
| `assets_industry_not_blank` | absent | **present** | present |
| Rows with `sector = ''` or `industry = ''` | 1 | **0** | 0 |
| `sector` column DEFAULT | `''::text` | **dropped** | dropped |
| `register_research_subject` | present | **present** | survives |
| Total rows | 39 | **39** | unchanged |
| Ledger head | `20261215200000` | **`20261215210000`** | advanced |

And the RPC's own authority is intact and correctly narrow:

| Check | Result |
|---|---|
| `authenticated` may EXECUTE | **true** |
| `anon` may EXECUTE | **false** |
| `prosecdef` (SECURITY DEFINER) | **true** |

ANT's row survived the close and carries no invented data:
`identity_source = user_provisional`, `lifecycle_status = unresolved`,
`sector = NULL` (not `''`), `current_price = NULL`.

**Still not proven on staging:** an authenticated end-to-end registration
through the UI, and an authenticated direct-insert attempt being denied. Both
are covered by the isolated suite against a disposable cluster; neither was
exercised here, because the first writes a row into the demo universe before
filming and the second is a deliberate write attempt. Noted rather than
claimed.

### Post-apply verification on production (read-only)

```sql
-- 1. The client write surface is closed.
select has_any_column_privilege('authenticated','public.assets','INSERT')  as insert_open,
       has_any_column_privilege('authenticated','public.assets','UPDATE')  as update_open,
       has_table_privilege('authenticated','public.assets','DELETE')       as delete_open;
-- expect: false, false, false

-- 2. Reads still work for every org.
select count(*) from pg_policy where polrelid='public.assets'::regclass and polcmd='r';
-- expect: 1

-- 3. No write policy survived.
select count(*) from pg_policy where polrelid='public.assets'::regclass and polcmd <> 'r';
-- expect: 0

-- 4. The RPC exists and is callable by authenticated.
select to_regproc('public.register_research_subject') is not null;
-- expect: true

-- 5. No blank classification remains.
select count(*) from public.assets where sector = '' or industry = '';
-- expect: 0
```

### Rollback

Each migration carries a rollback block at its foot. The one on
`20261215210000` is **deliberately wider than what it restores**: it re-grants
the columns and recreates the policies by their production names. Running it
returns production to today's state, including the privilege escalation. The
blank-sector normalisation is NOT reversed, because restoring `''` over `NULL`
would reinstate a false classification.

**Forward-fix is preferred.** The only plausible failure is the CHECK rejecting
an insert from a path not audited here; the fix is to drop the two constraints,
which needs no data change.

---

## 4. Release B — the user's actual fix

**Blocked on Release A. Requires a frontend deploy.**

The user needs the registration UI, which lives only on `staging`. This is a
`main` release carrying `src/lib/asset-discovery/` and the Trade Idea form's
offer to register an unknown ticker.

It cannot be reduced to a migration, and it should not be bundled into the
coordinated MVP release if the user is waiting: the UI plus Release A is a
coherent, independently shippable unit.

**Not yet assessed:** which other staging frontend changes would ride along on
a `main` release, and whether any of them depends on one of the thirteen other
unapplied migrations. That assessment is the gate on Release B and is **not
done**.

---

## 5. The bare-symbol uniqueness limitation

`assets_symbol_key` is `UNIQUE (symbol)`, non-partial. The universe is keyed on
a **bare ticker with no exchange**.

Consequences:

- "ANT" on one exchange and "ANT" on another **cannot coexist**. The second
  registration returns the first one's row.
- A ticker that is reassigned after a delisting silently resolves to the old
  company's row and its research history.
- `assets_isin_mic_key` and `assets_figi_key` exist and are the right keys, but
  they are **partial** (`WHERE ... IS NOT NULL`) and a user-provisional row has
  neither an ISIN nor a MIC, so they do not constrain it.

**Smallest safe MVP mitigation** — not implemented, recommended:

The RPC already returns `created = false` and the existing row on conflict. Have
it also return the existing row's `identity_source` and `company_name` so the
client can say *"ANT already exists as Anthropic, PBC — is that the one you
mean?"* rather than silently attaching the idea to whatever holds the ticker.
That is a return-shape change and one dialog; it needs no schema change and no
uniqueness redesign.

**Do not** add `UNIQUE (symbol, exchange)` for the MVP: 406 production rows have
a null-ish exchange and the backfill is a data project, not a migration.

---

## 6. What is NOT in this plan

Deliberately excluded, recorded so they are not mistaken for done:

- **Rate-limit, concurrency and idempotency verification under load.** The RPC
  has a rate limit; it has not been load-tested, and concurrent registration of
  the same symbol is handled only by `ON CONFLICT`.
- **Provisional-row visibility between organisations.** Production has zero
  provisional rows, so there is no live exposure — but the model is unaddressed:
  a provisional row IS globally visible once created.
- **Blocking execution and financial calculation on unverified identities.** Not
  audited.
- **EODHD discovery for verified registration.** Not investigated.
- The other thirteen unapplied migrations.

---

## 7. What is needed from the founder

1. **Approve Release A** — the three migrations above, in that order, applied by
   a human to production. State the approval per statement, as the production
   access policy requires.
2. **Decide whether Release B ships with Release A or waits for the coordinated
   MVP release.** The user is waiting; Release A alone does not help them.
3. **Confirm the bare-symbol mitigation** in §5 is the scope you want, or say it
   should wait.

Nothing here requires a decision tonight, and nothing here has been applied.
