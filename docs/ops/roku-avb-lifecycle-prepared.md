# ROKU and AVB lifecycle updates: prepared, not applied

**Scope: `assets.lifecycle_status` only.** Holdings adjustments are
deliberately out of scope and live in
`docs/ops/roku-avb-reconciliation-prepared.md`. Nothing here moves a share,
a price or a dollar.

Measured against production 2026-12-11.

---

## 1. Exact subjects

| | AVB | ROKU |
|---|---|---|
| `assets.id` | `d1c3e94d-49fb-40e5-b197-c1da14f6fe7f` | `568ede10-49b9-4f68-bc76-2c165f570359` |
| `company_name` | AvalonBay Communities, Inc. | Roku Inc. |
| `asset_type` | `stock` | `stock` |
| `currency` | USD | USD |
| `exchange` | `Unknown` | `Unknown` |
| **`lifecycle_status` BEFORE** | **`NULL`** | **`NULL`** |
| **`lifecycle_status` AFTER** | **`delisted`** | **`delisted`** |
| `portfolio_holdings` rows | 2 | 34 |
| `price_history_cache` rows | 256 | 310 |
| Stored history range | 2025-08-18 to **2026-08-24** | 2025-08-18 to **2026-11-09** |

`exchange = 'Unknown'` on both is a pre-existing placeholder across the
asset table, not something this change introduces or relies on.

---

## 2. Verified event evidence

### ROKU: acquired by Fox, ceased trading

- Fox completed the acquisition on **2026-11-06**.
- Roku asked Nasdaq to halt the Class A shares before the **2026-11-09**
  open, then filed to deregister.
- Each eligible share converted to **0.9799 FOX Class A shares plus USD
  95.30 cash**.

**Measured rather than inferred**, because "the feed is missing a symbol" and
"the symbol has no sessions left" look identical from inside the pipeline.
Querying the provider directly on 2026-12-11:

```
ROKU   last regular session 2026-11-06 21:00 UTC
AAPL   last regular session 2026-12-11 20:12 UTC   (control)
```

35 days apart. The provider still answers for ROKU and still quotes
**$160.52**, which reconciles with the merger terms against FOX near $66.
It has no session after Nov 6.

**Corroborated by our own stored data:** `price_history_cache` holds 310 ROKU
rows ending **2026-11-09** and nothing after. The last bars are the halt.

### AVB: delisted

- The provider carries the symbol as **`AVB:DL`** with a final price of
  **184.06** on **2026-08-14** and no bar after it.
- Our stored history ends **2026-08-24**, consistent with a delisting in that
  window.

**A caveat I am not going to paper over.** AVB's 256 stored rows span a close
range of **$57.58 to $193.62**. A large part of that series is around $60,
which is not a plausible AvalonBay price against a 52-week range of roughly
$160 to $216, while the ~$184 rows are plausible. **So the stored AVB series
is contaminated, independently of the delisting.** Marking the asset delisted
does not clean that up, and is not pretending to.

**I previously reported "0 price rows" for both symbols and said the
exception file's 256-row note disagreed with the measurement. That was my
error.** I joined `price_history_cache` on `asset_id`, and **`asset_id` is
NULL on all 51,740 rows** of that table: the cache is keyed by `symbol`. The
note was right. See §5.

---

## 3. The statement

```sql
-- REVIEW ONLY. Requires explicit approval of THIS statement.
-- Production: wfcebeagznzgeuyysbnt
begin;

-- Addressed by primary key, not by symbol. A symbol can be reused or
-- renamed; these ids cannot drift.
update assets
   set lifecycle_status = 'delisted'
 where id in ('d1c3e94d-49fb-40e5-b197-c1da14f6fe7f',   -- AVB
              '568ede10-49b9-4f68-bc76-2c165f570359')   -- ROKU
   and lifecycle_status is null;                        -- idempotent

-- READ BACK BEFORE COMMITTING.
select id, symbol, lifecycle_status
  from assets
 where id in ('d1c3e94d-49fb-40e5-b197-c1da14f6fe7f',
              '568ede10-49b9-4f68-bc76-2c165f570359');

-- Expect exactly 2 rows, both 'delisted'. Anything else: rollback;
commit;
```

**`and lifecycle_status is null` makes it idempotent and is also a guard:** if
someone has already set a value, this leaves it alone rather than
overwriting a decision you cannot see from here.

---

## 4. Why this is safe, checked rather than assumed

**The CHECK constraint accepts the value.**

```sql
select pg_get_constraintdef(oid) from pg_constraint
 where conrelid = 'public.assets'::regclass and contype = 'c';
```

returns, among others:

```
CHECK (lifecycle_status = ANY (ARRAY['active','renamed','delisted','unresolved']))
```

**I verified this rather than inferring it from the existing NULLs, because a
CHECK constraint passes on NULL.** 863 assets are NULL, which says nothing
about what the column will accept. A previous defect in this codebase was
exactly that: `in (...)` on a nullable column accepted the row it was written
to reject, and 17 tests agreed with it.

**The value is already in use.** Current distribution across `assets`:

| `lifecycle_status` | Assets |
|---|---|
| `(null)` | 863 |
| **`delisted`** | **34** |
| `renamed` | 8 |
| `unresolved` | 6 |
| `active` | 1 |

So this is a well-trodden path, not a first.

**What changes in the product.** `heldSymbols()` already excludes delisted
names, so both symbols leave the held universe for the ingestion **and** for
the freshness check in one step. The two entries in
`scripts/market-data-exceptions.mjs` then become unnecessary, and **that file
fails when an exception is no longer needed** - so the next freshness run
will tell you this landed rather than carrying the suppression silently.

**What does NOT change.** Holdings are untouched. The 34 ROKU rows and 2 AVB
rows keep their shares and prices. The 300-share Tesseract ROKU position
still sits in Small Cap Growth at $68.50. It stops being treated as a live,
priceable name; it does not become FOXA shares plus cash.

---

## 5. Rollback

```sql
-- Returns both assets to exactly their prior state (NULL).
begin;
update assets
   set lifecycle_status = null
 where id in ('d1c3e94d-49fb-40e5-b197-c1da14f6fe7f',
              '568ede10-49b9-4f68-bc76-2c165f570359')
   and lifecycle_status = 'delisted';

select id, symbol, lifecycle_status
  from assets
 where id in ('d1c3e94d-49fb-40e5-b197-c1da14f6fe7f',
              '568ede10-49b9-4f68-bc76-2c165f570359');
-- Expect 2 rows, both null.
commit;
```

**This rollback is exact.** The before-state was `NULL` for both, verified
above, so restoring it loses nothing. The `and lifecycle_status = 'delisted'`
clause means a rollback run twice, or run after someone set a different
value deliberately, does nothing rather than clobbering it.

**One consequence of rolling back:** the freshness check will start reporting
both symbols as unpriceable failures again, and the two exception entries in
`market-data-exceptions.mjs` become load-bearing once more. If you roll back,
do not also delete those entries.

---

## 6. Adjacent finding, not fixed here

**`price_history_cache.asset_id` is NULL on all 51,740 rows.** The column
exists and the ingestion never populates it; the table is keyed by `symbol`.

I checked whether anything depends on it before calling it harmless: no
shipped code in `src` or `supabase/functions` selects or filters
`price_history_cache` by `asset_id`, and the ingestion does not write it. So
it is a dead column rather than a live defect.

It is worth recording because it cost me a wrong measurement in this very
document, and it will cost the next person the same one. A join on
`asset_id` against this table silently returns nothing, which looks exactly
like "there is no data" rather than "you joined on the wrong key".
