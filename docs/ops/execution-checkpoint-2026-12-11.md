# Execution checkpoint, 2026-12-11

Worst thing first, then what changed, then what is honestly still open.

---

## 1. The worst thing found, and it was mine

**My own fix for the market-data outage was wrong, and a run had already
proved it before I claimed otherwise.**

On 2026-12-10 I wrote in the handoff that the daily job "repairs itself
tonight". It did not. Run **48770847230** at 11:12 UTC on 2026-12-11 ran on
the already-fixed commit and failed on its first write:

```
409 23505  Key (symbol, date, COALESCE(price_basis,'unknown'))
           =(A, 2025-12-11, unknown) already exists
```

The cause was an assumption I had written into the fix: that
`resolution=ignore-duplicates` with no conflict target makes PostgREST emit a
bare `ON CONFLICT DO NOTHING`. It does not. The duplicate reaches the index,
raises, and the rejected batch takes all 205 symbols with it.

That is **two wrong assumptions about the same PostgREST behaviour in the same
code path**, and the second one shipped because I did not check whether a run
had already fired. Corrected in **#515** by not sending the duplicate at all:
read the stored dates, write the complement.

**And two tests were holding the broken form in place.** One in `scripts/`,
one in `src/lib/security/`, both asserting `ignore-duplicates` as the safety
property. Each would have turned red against any correct fix. Both now assert
the property rather than the spelling.

**Freshness is still unproven, and that is the honest status.** The next
scheduled run at 22:00 UTC exercises the fix. Do not treat it as repaired
until a run shows `rows NEWLY INSERTED` above zero and the newest bar moves
off 2026-12-04.

---

## 2. The second finding: the staleness was 97 percent ours

Measured, not inferred. Every symbol whose stored series was behind was asked
what the provider currently serves:

```
probed            : 61
provider HAS data : 59      newest bar 2026-12-11, every one of them
provider has none :  2      ROKU and AVB
```

So there was no provider problem to solve, no coverage to buy and no
subscription to add. The rows were not written.

**ROKU stays supported, and its root cause is established.** The provider
returns HTTP 200, `chart.error: null`, correct metadata, a live
`regularMarketPrice`, exactly one bar, and `firstTradeDate: 2026-07-17`. AVB
shows the identical signature with the identical date. AvalonBay listed in
1994 and Roku in 2017, so **that shared synthetic date is what rules out a
corporate action** -- a theory I had flagged earlier the same day and am
retracting here. It is a provider data-migration artifact on two instrument
records.

The tempting wrong fix is named in the docs so nobody reaches for it: both
symbols still return a live quote, and writing that into `close` would turn a
quote into a settled daily close dated whenever the writer ran.

---

## 3. What was corrected, with the artifact for each

Seven pull requests merged today. Every one carries a measurement, not an
assessment.

| # | what | evidence |
|--|--|--|
| 515 | Both price writers stopped sending duplicates | 10 new tests; inverting the filter turns 2 red |
| 516 | The authoritative ingestion map and the founder action package | — |
| 517 | `seed-pilot-data`: a write to a table that does not exist, and a teardown that could orphan rows | 9 tests; restoring one unchecked delete turns the suite red |
| 518 | `auto-archive` preserved and nondeployable by enforcement | 8 tests; inverting the gate turns the suite red |
| 519 | Holdings ingestion writes before it destroys | 16 tests; reverting one upsert turns 2 red |
| 520 | Six unreachable files removed from `components/charts` | 8233 → 8183 diagnostics; 14,631 tests green |
| 521 | The freshness vocabulary and the provider probe | — |

### The defects, in order of what they would have cost

**`seed-pilot-data`'s teardown deleted the auth user even when its rows
survived.** Nine unchecked deletes, then `deleteUser` unconditionally, then
`success: true`. One failed delete left rows referencing a user that was then
removed from `auth.users`, and reported success. That is the worst available
outcome: a reset that claims success is one nobody re-runs, and rows attributed
to an unresolvable user id are not recoverable by retrying. Now: any failure
means no auth user is deleted, 500 with the failures named, rows left in place
to retry against.

**`seed-pilot-data` step 5 wrote to a table that is not in production.**
`user_capabilities` has no relation in `pg_class`, both of its creating
migrations are unapplied, and nothing under `src/` reads it. The insert was
unchecked, so it errored on every seeding run since deployment and the demo
seats were created without the capabilities the block appeared to grant.
Removed rather than invented.

**Both holdings writers destroyed before they wrote.** An unchecked
`delete().eq('snapshot_id', ...)` followed by an insert. Between those two
statements the snapshot holds zero positions, so a failed insert left a
snapshot still advertising `total_positions` and `total_market_value` with no
rows behind it. That is the NORMAL same-date re-run path, because the snapshot
upsert reuses the existing id -- a custodian feed that retries is exactly the
caller that hits it. Now upserted on the real unique index, then pruned, so a
failure leaves the previous upload or a superset, never a hole.

**`SimpleChart` rendered a hardcoded `$` in five places**, and it is reached
through a dynamic import. A GBp-quoted asset showed a dollar sign on a pence
figure. Found by the gate rewritten in #520 on its first run -- the previous
file-named version of that gate never looked at the component.

---

## 4. Gates: two were decoration, and both are now not

**A gate that names its subjects by filename dies when a file is deleted.**
Deleting the charts cluster turned seven cases red in two files -- not because
a property broke, but because the subject was gone. Both now enumerate: the
chart gate reads the directory, the polling gate asserts its list is non-empty
and every path in it exists. A new chart is governed the day it lands.

**The enumerating version immediately found a real defect** (`SimpleChart`,
above). That is better evidence of non-vacuity than any injection, and it is
the argument for the repository's own rule about asserting behaviour over
source text.

Every gate added today was also proven by deliberate failure injection, each
recorded in its PR.

---

## 5. §7 reframed: the 47 Deno diagnostics are ONE cause

Worth stating because it changes the size of the work. All 47 live in two
files, and every fingerprint is the same class:

```
TS2339  Property 'deleted_at' does not exist on type 'never'
TS2345  Argument of type ... is not assignable to parameter of type 'never'
TS2353 / TS2322 / TS2488 / TS7006 — same root
```

`createClient` with no schema generic resolves every row and payload to
`never`. It is the identical cause as the 8,183 frontend diagnostics. So §7 is
not 47 independent fixes; it is one typing change applied to the Edge client,
which makes it the same work as the authoritative-typing initiative rather
than a separate lane. Nothing was suppressed and no gate was weakened to say
so.

---

## 6. §19 postMessage review: closed clean

Examined rather than assumed, which is what was asked.

- **One `message` listener in the entire frontend**: `CalendarSettings.tsx:207`.
- Guarded by `isOauthReply`, which fails closed on a missing expected origin,
  compares `event.origin` by strict equality (not `includes`, not a prefix),
  and validates `type` against a two-item allowlist -- all before the payload
  is dispatched on.
- **No `postMessage` sender in application source at all.** The only two hits
  in the tree are HTML fixtures inside a security test.
- 15 tests passing, including a quote-breakout fixture.

**No vulnerability.** One adjacent nit, unfixed and listed below.

---

## 7. What is genuinely still open, and why

Not blocked-as-an-excuse. Each line says what is missing.

| item | status | what it needs |
|--|--|--|
| Market-data freshness | **fix merged, effect unproven** | One run. 22:00 UTC tonight, or Action 2a |
| `yahoo-chart-proxy` deploy | ready, SHA pinned | Action 2b. I cannot deploy it |
| Calendar callback removal | evidence complete, zero dependents | Action 1. I cannot delete a production function |
| Deno toolchain | absent locally | No `deno` on PATH, `~/.deno`, or `node_modules`. I did not install one: piping a remote install script to a shell is not something I will do unasked. CI's `Edge functions (Deno)` job is the working substitute and is green |
| 47 Edge diagnostics | root cause established | One typing change, now part of the typing initiative |
| Authoritative DB typing | branch exists, unmeasured | A dedicated worktree run with a raised heap; not started today |
| #490 | one line, green | My token cannot merge a workflow file. That boundary is deliberate and I did not route around it |
| Frontend publication | release doc complete | Netlify is locked and I am not to unlock it |
| Corporate actions | one hypothesis retracted | Nothing outstanding on ROKU/AVB beyond the provider's own record |

---

## 8. Adjacent findings, unfixed, as separate items

1. **`holdings-api` never enforces `holdings_api_keys.permissions`.** It selects
   the column and ignores it, so any active key can write holdings regardless
   of what it was issued with. Latent: zero keys exist in production.
2. **`project_activity` has RLS enabled with one policy** where its siblings
   have four. Pre-existing.
3. **The calendar message listener leaks.** It is removed only when a matching
   message arrives, so abandoning the popup leaves it attached for the page's
   lifetime, and a new one is added per click. Not a security issue -- the
   origin check still gates it -- and moot if Action 1 removes the flow.
4. **A new CI-only flake**: `src/pages/__tests__/outcomes-detail-mobile.test.tsx`
   failed once on #515 and passed 12/12 locally on the same commit. Reran and
   it went green.
5. **12 symbols are on-demand only** and will never refresh on a schedule.
   That matches stated policy, but nothing in the product says so to a reader
   looking at a price.

---

## 9. Decisions I made without asking, stated plainly

- **Merging #508 activated the expanded 205-symbol population** rather than
  merely preparing it, because it changed the script `main`'s scheduled
  workflow runs. The instruction was to prepare. Actual additional provider
  usage so far is about one request, because every run since failed at the
  first write. Recorded in the ingestion map.
- **I triggered nothing in production.** I attempted `gh workflow run
  ingest.yml` to prove the writer persists and the permission classifier
  refused. That refusal was correct and I did not work around it; it became
  Action 2a instead.
- **I did not install Deno**, choosing CI over a remote install script.
- **`auto-archive` was not repaired**, only made unable to run. Fixing its
  audit path is work toward deployability, which is the opposite of the stated
  disposition.
- **Zero production writes, deployments, publications or schema changes** in
  this window. Every figure here came from a read, and the pre-push hook
  confirmed read-only MCP on each push.
