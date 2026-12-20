# Temporary production execution restriction — 2026-12-19

**Status: PREPARED, NOT APPLIED.** Production still has execution open as of
the last read on 2026-12-19 (`has_table_privilege('authenticated',
'public.accepted_trades','INSERT')` = true).

## What the restriction is

Three revokes, in
`supabase/migrations/20261219210000_contain_accepted_trade_execution.sql`,
released through `supabase/release/execution-containment-manifest.json`:

```sql
REVOKE INSERT ON public.accepted_trades FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.apply_trade_to_holdings(
  uuid, uuid, numeric, numeric, numeric) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.apply_trade_to_holdings(
  uuid, uuid, numeric, numeric, numeric) FROM PUBLIC;
REVOKE INSERT ON public.accepted_trades FROM anon;
```

## Why

The commit path valued every position at its **carrying price** — cost — for
both the numerator and the denominator of a weight. Production holds 28
confirmed material cost-basis substitutions ($2,157,117 absolute cash
variance) and one direction reversal (accepted trade
`180dc9cd-97fb-4a22-9835-4b79ac64434d`, a `buy` committed as −1,674 MSFT
shares, `execution_status` 'complete', never reverted). The application fix is
verified but not released.

The RPC revoke is not optional. `apply_trade_to_holdings` is SECURITY INVOKER,
recomputes nothing, and was callable directly by any authenticated row-owner
or org admin — moving shares *and* cash with no `accepted_trades` row at all.

## Known cost while it is active

- **All 33 pending production decision requests become un-approvable.**
  Approving fails with a permission error rather than being hidden; there is
  no feature flag on this path.
- Reading, annotating, reverting and reconciling existing trades continue to
  work (SELECT/UPDATE/DELETE are retained).
- Portfolio import and maintenance are untouched.
- `service_role` is unaffected.

## Residual bypass, not closed

UPDATE on `portfolio_holdings` survives, because it *is* the manual import and
maintenance surface. A row owner or org admin can still edit their own
holdings directly — 10 of 32 production users own holdings rows, across 40
portfolios. Moving shares and cash coherently becomes manual and unrecorded
rather than one RPC call. **Execution-path containment is complete; containment
of all holdings mutation is not, and is not claimed.**

## Conditions for lifting it

All three must hold:

1. `20261211170000_accepted_trade_price_provenance.sql` is applied to
   production. It is **not** in the ledger today, and the corrected code
   writes `price_basis` / `price_as_of` / `price_gated`, none of which exist
   on production. Lifting the restriction without this means the corrected
   path fails on insert.
2. `20261219200000_accepted_trade_direction_invariant.sql` is applied.
3. The corrected frontend build is deployed and verified by its build SHA.

Then run
`supabase/release/rollback/20261219210000_contain_accepted_trade_execution_rollback.sql`,
which restores byte-exactly the privileges measured before containment. **It
requires its own approval.** Running it before the three conditions above
reinstates the defective path.

## Evidence

22 checks on a disposable PostgreSQL 17.11 cluster, all green: the bypass
reproduced before containment (a position moved to 999,999 shares at $1.00
with no trade record); INSERT and EXECUTE both refused after; SELECT, UPDATE
and holdings maintenance surviving; `service_role` unaffected; `anon` refused;
the PUBLIC-grant near-miss reproduced and closed; and the migration's own
assertions firing by name when a revoke is withheld.

Manifest gates validated read-only against production: `pre_sql` true,
`verify_sql` false — so the release can run, and would refuse to report
success before the change lands.
