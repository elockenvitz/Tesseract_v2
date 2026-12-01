# F-013 — Restricted EODHD integration: design

Scope: EODHD across the investment lifecycle, restricted to the owner and the
three synthetic Tesseract Demo stakeholder identities, with an isolated price
cache and provider-independent architecture. No external customers, no
globally shared EODHD data, nothing activated.

This builds on `f013-pricing-authority-design.md` (#374) and the
implementation sequence (#377). It answers the five deliverables in the
brief, and leads with four findings that change the shape of the work.

---

## The worst of it, first

### F-1 · RLS cannot read a function secret, so the current entitlement model cannot guard persisted data

Entitlement today is `EODHD_AUTHORIZED_USER_IDS`, a **Supabase function
secret**, read by `entitlementConfigFromEnv(k => Deno.env.get(k))`. Postgres
has no access to it. There is no `current_setting()` that reaches it, and a
`SECURITY DEFINER` helper cannot read it either.

That was never a problem, because of a property that is easy to miss: the
secret's *only* job was to gate an outbound HTTP call that the function itself
makes. Nothing was stored, so nothing needed a read policy.

The brief asks to "enforce entitlement checks at both the retrieval and
persistence layers." The moment a row of EODHD data exists in Postgres, its
read policy has to answer "is this caller entitled" — and the only authority
that knows is in a place RLS cannot see.

**So restricted persistence is not an increment on the current design. It
requires entitlement to exist in the database**, and that is the single
largest piece of new work in this plan. The design below keeps it from
becoming a second competing authority (§2.1).

### F-2 · Containing the cache does not contain the derived number

This is the leak path the brief asks about and that nothing currently
addresses.

Suppose an entitled identity accepts a recommendation sized from an EODHD
price. `createAcceptedTrade` writes that number into
`accepted_trades.price_at_acceptance`. That row is **org-readable** under
ordinary four-verb org RLS. The licensed number has now left the licensed
boundary — not by being cached, but by being **used**.

The same shape applies to every class-5 through class-8 consumer:

| Write site | Column | Who can then read it |
|---|---|---|
| `createAcceptedTrade` | `accepted_trades.price_at_acceptance` | every active member of that org |
| any re-mark of the book | `portfolio_holdings.price` | every member with portfolio access |
| outcome recording | outcome price fields | every member of that org |
| Trade Lab | simulation row prices | the simulation's sharing tier |
| ACT AI | answer text and evidence | the conversation's owner only (verified below) |

For the restricted phase this is **harmless in fact and still important in
design**: all four entitled identities are the same human, operating inside
two organizations that same human owns. Nobody unauthorized can read those
rows today. But the brief asks for provider independence and for a path to
future org-level entitlements, and on that path this is the hole. A cache
boundary that a derived value walks straight through is not a boundary.

The design records provenance on committed prices (§2.4) so the question
"which rows carry licensed data" is answerable at all. It does **not**
propose blocking commits in the restricted phase, because there is nothing to
protect them from yet.

### F-3 · The guard written for exactly this has zero callers

`mayPersistToSharedCache(provider)` exists in
`supabase/functions/_shared/market-data-entitlement.ts` and is referenced
**nowhere else in the repository** — not at a write site, not in a test. Today
that costs nothing, because `eodhd-market-data` constructs no `service_role`
client and writes no table at all. The containment is real but it is
structural accident, not the designed guard.

It becomes load-bearing the instant ingestion is built. §2.3 wires it and
gives it a failure it can observe.

### F-4 · The Tesseract organization is not a personal environment

The brief describes "my own personal Tesseract investment environment." That
organization has **11 active members, 10 of them other people** with real
personal email addresses. Tesseract Demo has 4 (the three synthetic personas
plus the owner).

This matters because "entitle my environment" and "entitle my identities"
differ by ten people under a single-seat subscription. Every grant in this
design is keyed to an explicit `auth.users.id`. No grant is ever derived from
organization membership, and §2.1 makes that structural rather than a
convention.

The four identities in scope:

| Identity | Role | Status |
|---|---|---|
| owner (`elockenvitz@…`) | real | **already entitled** |
| `demo-analyst-…@demo.tesseract.app` | synthetic (analyst) | prepared, not activated |
| `demo-cio-…@demo.tesseract.app` | synthetic (CIO) | prepared, not activated |
| `demo-pm-…@demo.tesseract.app` | synthetic (PM) | prepared, not activated |

---

## 1. What is required to complete the integration

### 1.1 The sequencing insight: almost none of this needs EODHD

EODHD is wired to consumer class 1 (informational display) and partly class 2.
Classes 3 through 8 are not blocked on the provider. They are blocked on the
**pricing authority**, which does not exist yet.

The provider is an ingestion detail *behind* the authority. That means the
entire lifecycle can be built, tested and reviewed against the existing Yahoo
cache and synthetic fixtures, and the provider swapped underneath it later
without touching a single consumer.

This is why "proceed with provider-independent implementation rather than
waiting on a commercial contract" is the right call, and it is not a
compromise — it is the better order regardless of licensing.

```
Phase A — no licensing required, no new provider, nothing activated
  A1  the nine properties, in storage                    migration
  A2  resolve_current_price(asset_id, purpose)            server authority
  A3  promote currentPriceFor into the shared resolver    frontend authority
  A4  purpose-aware fitness (assessSizingPrice extended)
  A5  wire classes 2,3,4,6,8 to the authority
  A6  wire class 5 (sizing) — this is C-1 and F-003b
  A7  synthetic lifecycle validation (§5)

Phase B — licensing required
  B1  market_data_entitlements + definer helper            §2.1
  B2  restricted_price_cache + the four isolation layers   §2.2–2.3
  B3  the EODHD ingestion writer                           §2.3
  B4  activate the three persona grants                    §4
```

Phase A is where the product value is. Phase B is where the provider goes.

### 1.2 The nine required properties, and where each lands

The current resolver returns three of them.

| Property | Today | Where it must live |
|---|---|---|
| current price | `CurrentPrice.price` | ✅ exists |
| as-of timestamp | `CurrentPrice.asOf` | ✅ exists, `null` on the undated fallback |
| explicit unavailable | returns `null` | ✅ exists, but callers conflate it with stale |
| freshness status | `stale: boolean` | ⚠️ a boolean cannot express three tiers — becomes an enum |
| provider source | nowhere in the resolver | **storage** (`source` exists; the resolver must carry it) |
| currency | nowhere | **storage** — new column, plus pence handling already in `currency.ts` |
| raw vs adjusted | nowhere, and **structurally absent in storage** | **storage** — new column; every stored close is currently `'unknown'` |
| trading-session semantics | nowhere | **storage** — needs `assets.exchange`, which is the literal `'Unknown'` corpus-wide |
| pricing purpose | nowhere | **the resolver's argument**, not a stored property |

Two of these are genuinely absent rather than merely unplumbed, and one —
trading session — is blocked on a data-quality problem (`assets.exchange`)
that is listed as an adjacent finding, not solved here. Until it is solved,
**non-US positions are priced on a US calendar**, and the design must say so
rather than imply a correctness it does not have.

### 1.3 The authority rule, restated

One table is the authority. Both sides read it; neither computes a price of
its own.

- **Storage** is the authority. `restricted_price_cache` for licensed data,
  `price_history_cache` for global data.
- **Postgres owns resolution.** `resolve_current_price(asset_id, purpose)`,
  `SECURITY DEFINER`, is the single resolution implementation.
- **TypeScript calls it.** The promoted `currentPriceFor` becomes a thin
  client of the RPC, not a parallel implementation.
- **`assessSizingPrice` stays pure** and keeps judging fitness-for-purpose.
  It takes a resolved price and a purpose; it never fetches.
- **`assets.current_price` is legacy seeded data.** Not written, not read as
  an authority, not populated. It stays until a separate change removes it.

### 1.4 Per-class work

| Class | Surface | Work in Phase A |
|---|---|---|
| 1 informational | header, charts, lists | already routed; add the as-of label where missing |
| 2 current valuation | NAV, weights, concentration | read the authority; portfolio-level as-of; **never** present seeded `cost` as cost basis |
| 3 historical valuation | performance, attribution | close *for that date*; fail closed on a gap |
| 4 simulation | Trade Lab variants | authority + as-of; refuse promotion when unresolved (**F-003b**) |
| 5 sizing | accept-sizing, weight→shares | **C-1**: fail closed, with a quantified acknowledgment |
| 6 execution estimate | pre-trade notional | show, label stale, do not block |
| 7 confirmed execution | `price_at_acceptance`, trade book | **immutable**; never repriced; `createCorrectionTrade` untouched |
| 8 ACT AI context | answers, derived judgments | carry the as-of into the answer, or decline the comparison |

---

## 2. Restricted access and cache isolation

### 2.1 Entitlement: one authority, in the database, with the secret as a ceiling

The naive fix for F-1 is to move entitlement into a table and have the edge
function read that instead of the secret. That collapses the two authorities
in the wrong direction, because it throws away the property the secret was
chosen for: **widening it requires a commit, a review and a deploy.** A
table-only model lets anyone with production database access grant a seat
silently. That is the same argument the `seed-pilot-data` source-constant
allowlist rests on, and it still holds.

So: **intersection, not replacement.**

```
entitled(user, provider)  ==  user ∈ EODHD_AUTHORIZED_USER_IDS   (the secret)
                              AND
                              an unrevoked row in market_data_entitlements
```

- The **secret stays the spend ceiling**. It gates the outbound provider call,
  exactly as today. Widening it still needs a deploy through the gated
  workflow (now possible — see #378).
- The **table governs reading persisted rows**, because that is the only
  authority RLS can see.
- Neither alone is sufficient. Widening the real boundary requires **both** a
  reviewed deploy and a database grant.

```sql
create table market_data_entitlements (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references auth.users(id) on delete cascade,
  provider       text not null check (provider in ('eodhd')),
  granted_by     uuid not null references auth.users(id),
  granted_at     timestamptz not null default now(),
  revoked_at     timestamptz,
  note           text,
  unique (user_id, provider)
);

-- Deliberately NOT organization-scoped. A seat is a person, not a tenant.
-- See F-4: the two orgs in scope have 11 and 4 members.
```

RLS, all four verbs:

| Verb | Policy |
|---|---|
| SELECT | `user_id = auth.uid() OR is_platform_admin()` — you can see your own grant and nobody else's |
| INSERT | `is_platform_admin()` |
| UPDATE | `is_platform_admin()` — revocation is an update, so history survives |
| DELETE | **no policy** — grants are never deleted, only revoked |

And the helper RLS can call, following the established definer pattern
(`is_platform_admin()`, `current_org_id()`, `is_member_of_org()` are all
`SECURITY DEFINER` already — and per the known transitive-RLS trap, a policy
subquery runs under the caller's RLS, so this *must* be a definer function):

```sql
create function is_market_data_entitled(p_provider text default 'eodhd')
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from market_data_entitlements
    where user_id = auth.uid() and provider = p_provider and revoked_at is null
  );
$$;
revoke execute on function is_market_data_entitled(text) from anon;
```

The `revoke` is not decoration: **every public function in this project is
born anon-executable**, so omitting it leaves the helper callable by the anon
key.

### 2.2 The isolated cache

```sql
create table restricted_price_cache (
  symbol      text not null,
  date        date not null,
  close       numeric not null check (close > 0),
  open        numeric, high numeric, low numeric, volume bigint,
  currency    text not null,
  adjusted    text not null check (adjusted in ('raw','adjusted')),
  source      text not null check (source like 'eodhd%'),
  effective_at timestamptz not null,
  observed_at  timestamptz not null default now(),
  primary key (symbol, date, adjusted)
);
```

Note what is deliberately present that `price_history_cache` lacks:
`currency`, `adjusted`, `effective_at` vs `observed_at`. Three of the nine
properties that are structurally absent today exist here from the first
migration rather than being retrofitted.

RLS:

| Verb | Policy |
|---|---|
| SELECT | `is_market_data_entitled('eodhd')` |
| INSERT / UPDATE / DELETE | **no policy at all** |

No write policy means no client can write it, because RLS denies by default.
`service_role` bypasses RLS and is therefore the sole writer. This is not a
new pattern — it is exactly how `price_history_cache` already works
(SELECT-only policy, `yahoo-chart-proxy` writing under `service_role`), and
reusing it means reusing something already reviewed.

### 2.3 Four isolation layers, each independently sufficient

**Layer 1 — a CHECK constraint on the shared cache. This is the important one.**

```sql
alter table price_history_cache
  add constraint price_history_cache_global_sources_only
  check (source like 'yahoo%');
```

`service_role` bypasses RLS. It does **not** bypass check constraints. So this
is the one guard that holds even if a future edge function is careless, is
compromised, or is deployed from a laptop with a bug in it. Every existing row
satisfies it (the three live source tags are `yahoo_chart_v8`,
`yahoo_chart_v8_edge`, `yahoo_finance`), so it applies without a backfill.

It is enforcement rather than a label, which is the distinction this codebase
keeps having to relearn.

**Layer 2 — RLS on the restricted cache**, per §2.2.

**Layer 3 — wire `mayPersistToSharedCache` at the write site** (F-3), with a
test that fails when the call is removed rather than one that asserts the
function exists.

**Layer 4 — provider in the cache key.** Already true:
`quoteQueryKey(symbol, provider)` and `['price-history', provider, symbol,
timeframe]`. No in-browser bleed between providers, and no work needed.

### 2.4 The derived-value leak (F-2)

Provenance on committed prices, so the question is answerable:

- a `price_source` column alongside any newly committed price
- `createAcceptedTrade` records which provider the sizing basis came from
- the authority's verdict carries `source` through to every consumer, so a
  class-5 or class-8 output can state it

For the restricted phase this is **recording, not blocking**. All four
identities are one person inside two organizations that person owns. When
org-level entitlement arrives, the blocking rule has somewhere to stand:
an identity may commit only a price whose provider its organization is
entitled to.

### 2.5 Leak-path status

| Path | Status |
|---|---|
| shared `price_history_cache` | closed by Layer 1 (CHECK) + Layer 3 (guard) |
| restricted cache cross-user read | closed by Layer 2 (RLS + definer helper) |
| browser cache bleed | **already closed** — provider is in every cache key |
| ACT AI conversations | **already closed** — `ai_conversations` RLS is `auth.uid() = user_id`, per-user, not org |
| derived committed prices | **open by design** in the restricted phase; provenance recorded (§2.4) |
| edge response caching / CDN | **unverified** — must confirm the function sets no cacheable response headers |
| `assets.current_price` | not a path: legacy, not written by this work |

The CDN row is an honest unknown, not a cleared check. It needs one look at
the response headers before Phase B.

---

## 3. What can be reused

Substantially more than a greenfield integration would suggest.

| Component | Reuse |
|---|---|
| `eodhd-adapter.ts`, `eodhd-client.ts`, `eodhd-series.ts` | **as-is** — fetch, daily bars, window caps |
| `eodhd-symbol.ts` | **as-is** — `AAPL` → `AAPL.US` resolution |
| `_shared/eodhd.ts` | **as-is** — the provider call surface |
| `decideMarketDataAccess` | **extend** — add the DB check to the existing pure, default-deny decision |
| `market-data/currency.ts` | **as-is** — GBX/GBp pence handling already correct |
| `provider-routing.ts` | **as-is** — fails to Yahoo in every direction but explicit yes |
| `sizing-price.ts` / `assessSizingPrice` | **extend** — add purpose; keep it pure |
| `outcomes/current-price.ts` | **promote** — becomes the shared resolver |
| `price_history_cache` write-authority pattern | **copy** — SELECT-only policy, `service_role` sole writer |
| definer-helper pattern | **copy** — `is_platform_admin()` is the template |
| `authz-registry.json` + runtime authz test | **copy** — the registration pattern for any new privileged function |
| `/ops/market-data` diagnostic | **extend** — add entitlement and cache state |
| `ProviderManager` | **adopt** — the right abstraction, currently zero callers |

Not reusable: there is no write path to reuse, because none exists. The
ingestion writer is new code.

---

## 4. What requires licensing confirmation

Phase A requires **none of this**. Everything below gates Phase B only.

| # | Question to put to EODHD | Gates |
|---|---|---|
| L-1 | May three additional login identities, which I alone operate as synthetic demo personas, use my single seat? | activating the persona grants (B4) |
| L-2 | May fetched data be **persisted** server-side rather than used transiently? | the restricted cache existing at all (B2) |
| L-3 | If yes, for how long may it be retained, and must it be purged? | a retention policy on the restricted cache |
| L-4 | May **derived values** (portfolio valuations, weights, concentration, sizing) computed from the data be displayed and stored? | classes 2, 4, 5 reading EODHD (F-2) |
| L-5 | May data be retrieved on a **schedule** in bulk, rather than only in response to interaction? | the ingestion writer (B3) |
| L-6 | What are the request-rate and daily-volume limits on my plan? | the refresh frequency and tier design |
| L-7 | Is redistribution to a third party ever permitted, and on what terms? | nothing now; it is the precondition for any future commercial expansion |

L-2 is the one to ask first. If persistence is not permitted, the restricted
cache does not exist, and EODHD stays interactive-only while ingestion runs on
a provider that does permit it — which the provider-independent architecture
accommodates without rework.

**Nothing in Phase B is built speculatively ahead of its answer.** The
migrations can be written and tested against synthetic data (§5) without being
applied.

---

## 5. Validating the lifecycle on synthetic data

The point of this section is that the whole investment lifecycle can be proven
correct **with no provider call and no licensed byte**, which is what makes
Phase A reviewable before Phase B is authorized.

### 5.1 A fixture provider

A `FixtureProvider` implementing the same interface as the EODHD adapter,
returning deterministic bars from a committed JSON fixture. Two rules carried
over from this codebase's existing test discipline:

- **Dates are relative.** Every fixture date is computed from a single
  `Date.now()` reading at setup, never a literal. A date literal in a fixture
  is a time bomb, and one has already blocked a production deploy overnight
  here.
- **One clock reading per fixture.** Two `Date.now()` calls is a 1 ms race
  that only ever reds CI.

### 5.2 The lifecycle walk

One synthetic portfolio, one synthetic asset, walked end to end with the
provider mocked:

| Step | Assertion |
|---|---|
| 1. ingest | the restricted cache holds the bar with currency, `adjusted`, `effective_at`, `source` |
| 2. resolve (informational) | price + as-of + source returned; **never refused** for age |
| 3. resolve (valuation) | NAV, weights and concentration computed; the as-of appears **once at portfolio level** |
| 4. target proximity | computed from the resolved price, not from `assets.current_price` |
| 5. simulate | a Trade Lab variant prices and displays |
| 6. promote | **refused** when sizing is unresolved (F-003b) |
| 7. size a recommendation | fresh price → shares; **stale price → fails closed** with the quantified share/cash comparison (C-1) |
| 8. assumed execution | proceeds computed from the committed basis, not re-derived |
| 9. outcome | measured against the resolved price, with its as-of |
| 10. historical record | re-reading steps 7–9 later returns the **same** numbers — never repriced (class 7) |
| 11. ACT AI | the answer states the as-of, or declines the comparison |

### 5.3 The negative tests, which are the real deliverable

A denial-only suite reads green on a dead end, so each of these pairs a denial
with a matching allow:

| Test | Must prove |
|---|---|
| unentitled identity → retrieval | 403, **zero** provider requests, credential never read |
| unentitled identity → restricted cache SELECT | zero rows, while an entitled identity gets the row |
| revoked grant | `revoked_at` set → immediately denied, and the allow case still passes |
| **CHECK constraint** | an `INSERT` into `price_history_cache` with `source = 'eodhd_eod'` **fails**, under `service_role`, while a `yahoo_%` insert succeeds |
| org-scope grant attempt | a grant keyed to an organization cannot be expressed — there is no column for it (F-4, structural) |
| `mayPersistToSharedCache` removed | the test fails (F-3 — the guard observes its own failure mode) |
| stale price → sizing | refused, with the comparison; and research / drafts / rejection / deferral / `createCorrectionTrade` all still work |

The CHECK-constraint test is the one to write first. It is the only guard in
this design that holds against a privileged writer, and a constraint that has
never been observed rejecting a row is an assumption.

---

## Open decisions

1. **The secret-plus-table intersection (§2.1).** It is more moving parts than
   a table alone. The alternative loses the deploy-gate property. Recommended:
   intersection.
2. **Whether the three personas get grants at all**, versus running the demo
   on Yahoo and keeping EODHD to the owner. The demo looks identical either
   way except on the surfaces EODHD actually improves. Recommended: ask L-1
   and L-2 before deciding, since a "no" settles it.
3. **Phase A step order.** A1→A2→A3 is forced. A5 and A6 can proceed in
   parallel once A4 lands.
4. **`assets.exchange`.** Trading-session semantics cannot be correct until it
   holds a real exchange. Recommended: treat session handling as US-only and
   **say so in the UI** rather than implying a correctness that is not there.
5. **Retention on the restricted cache**, pending L-3.

## Adjacent problems, found and not fixed here

1. `price_history_cache` has no `adjusted` column, so a split silently rebases
   a chart. The new restricted table has one; the old one still does not.
2. `assets.exchange` is the literal `'Unknown'` corpus-wide.
3. `portfolio_holdings.cost` is seeded equal to `price`. It is not acquisition
   cost and must not be labelled "cost basis" anywhere it is shown.
4. `ProviderManager` has zero callers.
5. Three Yahoo source tags coexist in `price_history_cache.source`, so "which
   provider said this" is already ambiguous for global data.
6. `ai_conversations` carries two redundant `ALL` policies with identical
   predicates. Harmless, untidy.
7. `sec:posture` reports the deployed EODHD function as v5 while the live API
   reports v9 — its deploy inventory is stale.
