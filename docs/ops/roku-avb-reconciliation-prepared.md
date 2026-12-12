# ROKU and AVB reconciliation: what is actually possible

**Nothing here has been applied.**

**The headline, and it is not what I expected to write: recording the ROKU
merger is blocked by the schema, not by a decision from you.** The
`corporate_actions` table as deployed cannot represent a cash-and-stock
merger without putting a dollar figure into a prose field.

One part *is* available today and closes most of the visible problem. It is
§A. Read that and you can stop.

---

## The exposure, measured 2026-12-11

| | ROKU | AVB |
|---|---|---|
| Holding rows | **34** | **2** |
| Distinct portfolios | 29 | 1 |
| Rows in the real Tesseract tenant | **1** | **2, both of them** |
| `assets.lifecycle_status` | `NULL` | `NULL` |

**ROKU splits into two populations.** 33 rows are **6,500 shares at $78.40**
in a portfolio called "Tech & Consumer Growth" across 28 organizations.
Identical share count and price in 28 unrelated funds is a seed script, not
a market. The 34th is real: Tesseract / "Small Cap Growth", **300 shares at
$68.50, dated 2025-08-02**.

**AVB is entirely in the real tenant.** Tesseract / "Vision Fund 10K", two
dated snapshots of one position: 22,206 shares at $177.81 (2026-04-13) and
22,496.48 at $177.81 (2026-02-05). At that price roughly **$3.95M**, which
makes it the larger exposure by far.

---

# A. What you can do today

Mark both assets delisted. This is a plain UPDATE on `assets`, it needs none
of the blocked machinery below, and it is what
`scripts/market-data-exceptions.mjs` has been asking for since 2026-11-07.

```sql
-- REVIEW ONLY. Needs your explicit approval for these statements.
begin;
update assets set lifecycle_status = 'delisted'
 where symbol in ('ROKU','AVB')
   and lifecycle_status is null;

select symbol, lifecycle_status from assets where symbol in ('ROKU','AVB');
-- Expect 2 rows, both 'delisted'. Anything else: rollback.
commit;
```

**Verified safe before writing it, not assumed:**

- The CHECK constraint is
  `lifecycle_status = ANY (ARRAY['active','renamed','delisted','unresolved'])`,
  so `'delisted'` is accepted. **I checked this rather than trusting the
  existing NULLs, because a CHECK constraint passes on NULL** and 863 assets
  are NULL, which proves nothing about what the column will take.
- **34 assets already carry `'delisted'`**, so this is a well-trodden path,
  not a first.

**What it fixes:** `heldSymbols()` already excludes delisted names, so both
symbols leave the held universe for the ingestion **and** for the freshness
check in one step. The two entries in `market-data-exceptions.mjs` then
become unnecessary, and **that file fails when an exception is no longer
needed**, so the check will tell you this landed rather than carrying the
suppression forever.

**What it does not fix:** the 300-share ROKU position still sits in
Tesseract's Small Cap Growth book at $68.50. It stops being treated as a
live, priceable name; it does not become FOXA shares plus cash.

**Rollback:** `update assets set lifecycle_status = null where symbol in
('ROKU','AVB');`

---

# B. Why the corporate-action record is blocked

I drafted the INSERT, then read the actual table. My draft was wrong in three
ways, and two of them are not fixable by editing the statement.

## B1. The identity layer is empty, and it is required

```
corporate_actions.security_id   NOT NULL  -> securities(id)   ON DELETE RESTRICT
securities.issuer_id            NOT NULL  -> issuers(id)
```

| Table | Rows |
|---|---|
| `corporate_actions` | 0 |
| `securities` | **0** |
| `issuers` | **0** |

`security_id` is NOT NULL, so **no corporate action can be recorded for any
asset until `securities` and `issuers` are populated.** Note this is not a
ROKU problem: the table has never held a row, for anything.

Recording ROKU therefore means creating an issuer, then a security, then the
action. `securities` also demands `security_class`, `identity_source` and
`confidence`, which is a deliberate provenance design and the right one, but
it means the first corporate action ever recorded is also the moment someone
decides what this project's security-identity vocabulary is. **That is a
design decision, not a data entry task, and it is well outside "finish the
reconciliation preparation".**

## B2. There is no column for the cash. This is the one to look at.

ROKU converted to **0.9799 FOX Class A shares PLUS $95.30 in cash** per
share. The schema can hold the share side exactly:

```
ratio_numerator   bigint    9799
ratio_denominator bigint   10000
```

and the constraints are well built around it (`forward_split` and
`reverse_split` each enforce the ratio's direction; ratios must be positive
or both NULL).

**There is no `cash_per_share` column, and nothing equivalent.** The full
column list is: `id, security_id, listing_asset_id, action_type,
effective_date, ex_date, record_date, ratio_numerator, ratio_denominator,
provider, source_event_id, source_payload, evidence_url, evidence_note,
verification_status, verified_at, verified_by, processing_status,
processed_at, processing_error, reconciliation_status, reconciliation_note,
revision, supersedes_id, created_at, updated_at`.

So the $95.30 can only go into `evidence_note` or `reconciliation_note`,
which are prose, or into `source_payload`, which is untyped JSON.

**I am stopping here rather than doing that.** Per the project instruction:
when a change would flatten a typed entity into free text, stop and flag it.
A merger's cash consideration is exactly such an entity. Writing "$95.30 per
share in cash" into a note would mean the figure that determines $28,590 of
real value in one book, and a great deal more if this ever runs against a
real client's position, is held somewhere no query can reliably find and no
constraint can check. The share ratio would be typed and verifiable while
the cash sat in a sentence beside it.

**What it needs:** a migration adding `cash_per_share numeric` with a
constraint tying it to the action types that can carry it, in the same style
as the existing ratio constraints. That is a small, clean change. It is also
a schema change, which I am not making unprompted.

## B3. A merger has no successor-security column

`listing_asset_id` is a FK to `assets`, but it reads as "which listing this
action concerns", not "what the security became". There is no
`successor_security_id`. So "ROKU became FOXA" has no typed home either.

Less urgent than B2, because it is a reference rather than a number, but it
is the same shape of gap.

## B4. One thing the schema gets right, worth not breaking

```
CHECK (verification_status <> 'verified' OR verified_at IS NOT NULL)
CHECK (verification_status <> 'verified' OR evidence_url IS NOT NULL
                                        OR evidence_note IS NOT NULL)
```

A row cannot claim to be verified without a timestamp and a citation. When
these rows are eventually written, **do not route around this by recording
them as `'suspected'`** to avoid supplying evidence. The ROKU evidence is
real and citable.

---

# C. AVB is simpler but blocked on the same thing

A `delisting` needs no ratio, no cash and no successor, so B2 and B3 do not
apply. It is still blocked by B1, because `security_id` is NOT NULL.

When it is unblocked, the row is:

```
action_type           'delisting'          -- in the CHECK vocabulary
effective_date        2026-08-14
provider              'manual'             -- in the CHECK vocabulary
verification_status   'verified'
verified_at           <now>
evidence_note         'Provider carries the symbol as AVB:DL with a final
                       price of 184.06 on 2026-08-14 and no bar after it.'
ratio_*               NULL, NULL
```

**Do not let this one wait on ROKU.** §A already removes AVB from the held
universe, and that is the whole practical effect for a delisting with no
successor.

---

# D. RESOLVED: the note was right and my measurement was wrong

I reported "0 rows in `price_history_cache` for AVB" and said the exception
file's 256-row note disagreed with it. **The note was correct. My query was
wrong.**

**`price_history_cache.asset_id` is NULL on all 51,740 rows.** The column
exists; the ingestion never populates it; the table is keyed by `symbol`. I
joined on `asset_id` and got nothing, which looks exactly like "there is no
data" rather than "you joined on the wrong key".

Keyed correctly:

| Symbol | Rows | Range | Close range |
|---|---|---|---|
| AVB | **256** | 2025-08-18 to 2026-08-24 | $57.58 to $193.62 |
| ROKU | **310** | 2025-08-18 to 2026-11-09 | $82.93 to $162.77 |

Both match the exception file exactly, including ROKU's history ending at the
2026-11-09 halt.

**And the AVB contamination is real.** A $57.58 to $193.62 range on one name
is not one security's year. The low end is implausible for AvalonBay against
a 52-week range of roughly $160 to $216; the ~$184 rows are plausible.
Marking the asset delisted stops new rows arriving. It does not clean up the
existing series, and nothing in this file claims otherwise.

**The dead column is adjacent debt, not a live defect.** I checked before
saying so: no shipped code in `src` or `supabase/functions` selects or
filters `price_history_cache` by `asset_id`, and the ingestion does not write
it. Recorded because it will cost the next person the same wrong measurement
it cost me.

---

# What I recommend

1. **Approve §A.** Two rows, one UPDATE, reversible, closes the visible
   problem for both symbols and retires two suppressions.
2. **Leave the 33 demo ROKU rows alone.** §A stops them reading as live
   positions. Reconciling seeded rows buys accuracy in a corpus that is not
   accurate about anything else.
3. **Do not record corporate actions yet.** B1 and B2 are real design
   decisions, and the milestone you named is a demonstrable product, not a
   security-master build-out.
4. **If you want the ROKU position genuinely restated**, B2's migration comes
   first. Ask me and I will write it as its own reviewable change: one
   column, one constraint, in the style the table already uses.

**On the 300-share Tesseract position specifically:** I have not written a
restatement. It is not one UPDATE. It has to create or increase a FOXA
position, remove the ROKU one, and put $28,590 where the portfolio accounts
for cash, and I do not know how this book represents cash. Guessing would
either lose $28,590 or invent a position. `corporate_action_applications`
exists and has the right shape for recording it (`from_quantity`,
`to_quantity`, `from_price`, `to_price`, `from_total_cost`, `to_total_cost`),
which is a good sign the design anticipated this, but it is also blocked on
B1.
