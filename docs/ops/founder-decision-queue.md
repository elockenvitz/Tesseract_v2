# Founder decision queue

**One file. Updated in place, not appended to.** Everything here needs you
specifically — your authorization, your account, your money, or your call on a
financial methodology. Routine engineering decisions are not in here; they get
made and shipped.

**Last updated:** 2026-12-09.

Staging is deliberately absent. You deferred it, and re-adding it every day
would be noise rather than information.

---

## 1. Publish the production release — `WAITING ON YOU`

**The issue.** Production is live at `1dc7d8e5` and 89 commits behind
`main` at `2f57caf0`. That gap contains three live crashes and a silent
financial defect, all fixed and merged, none deployed.

**Why I cannot resolve it.** The Netlify deploy is `locked: true`, and
unlocking it and publishing both require your authorization. I am explicitly
not authorized to unlock production or publish.

**Recommended action.** Publish `2f57caf0`. The full verification is in
`docs/ops/release-candidate-2026-12-09.md`; the short form is that all five
required checks are green, the build is clean, the one migration in range is
already applied, and no Edge Function deployment is a prerequisite.

**Alternative.** Publish only #454 and #455 — the three crashes plus the
sizing defect. No new gate, no new display logic, no migration. Smaller blast
radius if you would rather not ship seven PRs at once.

**Consequence of deferring.** The Coverage page's List / Gaps / Workload
buttons stay broken for every user. The assign dialog's close button stays
broken. Every trade idea with a linked portfolio keeps losing its sizing
context silently. These are not cosmetic and they are already fixed.

**Cost.** $0. A Netlify publish of an already-built artifact.

**Exact action.** Unlock deploy `6b170fd2dc245491eac832c3` on project
`tesseract2025`, publish `main` at `2f57caf0`, then confirm the published
build's SHA reads `2f57caf0`.

---

## 2. The migration ledger does not describe production — `NEEDS YOUR CALL`

**The issue, measured today.** `supabase_migrations.schema_migrations` holds
830 rows. The repo holds 379 migration files. They overlap on **75**.

- **304 repo files have no ledger entry.**
- **755 ledger entries have no file in the repo.**

I spot-checked three of the unledgered files by asking production whether
their objects actually exist, and the answer came back **mixed**:

| migration | object | present? |
|---|---|---|
| `20261113120000_ai_artifacts.sql` | table `ai_artifacts` | **NO** |
| `20261114120000_ai_conversation_folder_org_boundary.sql` | function `ai_conversation_folder_must_be_own` | **yes** |
| `20261115210000_trade_event_rationales_anon_revoke.sql` | anon grants removed | **yes** |

So the ledger is unreliable **in both directions**, and a missing ledger row
tells you nothing on its own. The only way to know whether a given change is
live is to ask production about the object.

**Why I cannot resolve it.** Applying production DDL needs your explicit
approval per statement, and I will not run `supabase db push` or apply
migrations through MCP. Beyond that, "reconcile the history" could mean
repairing the ledger, backfilling files, or declaring the repo
non-authoritative — and which of those you want is a judgement about how you
intend to rebuild this database, not a technical fact.

**Recommended action.** Do not touch the ledger. Instead let me produce a
per-object audit: for each of the 304 unledgered files, one read-only query
asking whether its objects exist. The output is a list of what is genuinely
missing, which is usually short — today's sample suggests roughly a third.
Then you approve specific statements, individually.

**Alternative.** Declare production authoritative and regenerate the repo's
migrations from the live schema. Cleaner going forward, but it discards the
intent recorded in 304 files, including their comments.

**Consequence of deferring.** You cannot rebuild this database from the
repository, and nobody can tell from a migration file whether its change is
live. Item 3 below is one concrete instance of the cost.

**Cost.** $0 for the audit. It is read-only.

**Exact action.** Tell me to produce the per-object audit. Nothing is applied
without a second, per-statement approval from you.

---

## 3. `ai_artifacts` does not exist in production — `NEEDS YOUR APPROVAL`

**The issue.** `20261113120000_ai_artifacts.sql` creates
`public.ai_artifacts` with its indexes. The table is **not in production** —
confirmed read-only today. ACT AI's artifact feature probes a table that is
not there.

**Why I cannot resolve it.** It is production DDL. It also creates a new
organization-owned entity, which under our own rule has to ship with its RLS
policies, grants and a cross-org regression test in the same change — so
applying the file as-is needs that verified first.

**Recommended action.** Hold. Let me verify the migration's RLS posture and
write the cross-org test before anything is applied, then bring you the
single statement for approval.

**Consequence of deferring.** The artifact feature stays non-functional. It
is not a regression — it has never worked in production — so this is lost
capability rather than a broken promise to users.

**Cost.** $0.

**Exact action.** Nothing yet. This is here so it is not forgotten; I will
bring you a verified statement.

---

## 4. Point-in-time recovery is off — `NEEDS YOUR MONEY`

**The issue.** Daily backups exist and are real — that was verified and an
earlier claim to the contrary was retracted. PITR specifically is off, so the
recovery floor is the most recent daily snapshot. A bad afternoon costs up to
a day.

**Why I cannot resolve it.** Enabling PITR is a paid plan change on your
Supabase account. I am not authorized to purchase services or introduce
recurring costs.

**Recommended action.** Enable it before the first external pilot user puts
real data in. Not before — today the data is yours and test corpora.

**Consequence of deferring.** Acceptable now. Unacceptable the day a design
partner's analyst has spent a week in here.

**Cost.** A Supabase plan upgrade. Recurring. The same upgrade is separately
needed before about five concurrent users for the usage ceiling, so these two
are one decision.

**Exact action.** Upgrade the Supabase plan on project `wfcebeagznzgeuyysbnt`
and enable PITR. Please do this yourself — I should not be entering payment
details.

---

## 5. The Alpha Vantage key is still unrotated — `NEEDS YOUR ACCOUNT`

**The issue.** A provider key was exposed to the browser bundle and has not
been rotated since. Carried forward from the earlier finding; I have not
re-verified it today, because verifying it means reading a secret-bearing
file and I will not put a credential into a transcript.

**Why I cannot resolve it.** Rotation happens in the provider's account,
behind your login.

**Recommended action.** Rotate it. Anything that was in a browser bundle
should be assumed public.

**Consequence of deferring.** Someone else can spend your Alpha Vantage
quota. Low severity, genuinely non-zero.

**Cost.** $0.

**Exact action.** Log into Alpha Vantage, issue a new key, and tell me when
it is done so the old one can be removed from configuration.

---

## 6. How the "Since Decision" return should be measured — `NEEDS YOUR CALL`

**The issue.** The accountability page's "Since Decision" tile averages
`move_since_decision_pct`, which measures against the captured decision
price. That price inherits `baseline?.price || 100`, so it is the literal 100
for any position booked while the quote provider was down. LLY filled at a
real 1152.44 and read roughly **+1050%**.

As of #460 the tile now states its basis and its sample size, so the number
is no longer presented as an unqualified verdict. The arithmetic is unchanged.

**Why I cannot resolve it.** Changing how a return is measured is a financial
methodology change, and those need your review rather than my judgement. I
also deliberately did not invent an outlier screen: a magnitude test is
exactly what produced false positives on NOW and BKNG, where 5x and 25x
divergences from the carrying basis are **both correct** — real splits.

**Recommended action.** Rebuild the aggregate to measure from the dated
closes, the same series the decision tiles already use. That makes the
headline and the chart the same arithmetic on the same rows, which is the fix
that already worked on the tiles.

**Alternative.** Exclude rows whose decision price cannot be corroborated by
a close on that date. Narrower, keeps the current basis, and still needs the
closes — so it is most of the same work.

**Consequence of deferring.** A performance figure on a page about
accountability can be dominated by a trade that never happened at that price.
It is now labelled, which is a real improvement, but a label is not a fix.

**Cost.** $0 in money. It needs a per-symbol close series for every row in
the aggregate rather than one symbol at a time, so it is a day of work, not
an afternoon.

**Exact action.** Tell me which of the two you want and I will build it.

---

## 7. Make the Edge Function check blocking — `NEEDS A SETTING CHANGE`

**The issue.** Until today the Edge Functions had **no static validation of
any kind** — no Deno in `package.json`, no deno step in any workflow, no
`deno.json`. Fifteen functions holding `service_role` clients, serving as the
authorization boundary for cron and webhook traffic, and nothing had ever
typechecked a line of them.

`Edge functions (Deno)` now runs on every PR and ratchets at 53 errors: the
count may fall, and the 54th fails the build.

**It has already paid for itself.** On its first run it found 54 errors, one
of which was a real data-integrity defect: `holdings-api` called `.catch()` on
a `PostgrestFilterBuilder`, which has no `catch`. The upload API was returning
**HTTP 500 after committing the positions**, so a retrying client double-wrote
holdings. Fixed in #464, which is why the ceiling is 53 and not 54.

**Why I cannot resolve it.** It runs, and it goes red when it should — but it
is **not a required check**, so a PR can merge past it. Making it required is
a branch-protection change, and I am not authorized to change branch
protection.

Note the contrast with the other gate added today. `guard:types:new` became
blocking with no action from you, because it went *inside* the already-required
`Type check (cards)` job. This one cannot: it needs the Deno toolchain, and
bolting a Deno install onto that job would couple two unrelated gates and slow
the one that already blocks.

**Recommended action.** Add it to the required set. It is proven non-vacuous:
I injected one type error, pushed, and it failed with `rose to 55, above the
ceiling of 54`. The injection and its revert are both in #463's history, so
the proof is auditable rather than described.

**Alternative.** Leave it advisory. It still shows red on the PR; it just
cannot stop a merge.

**Consequence of deferring.** The most privileged code in the system keeps a
gate that can be walked past. Today's defect is the argument for closing that:
a false 500 on a holdings ingestion endpoint, and nothing else in the system
would have caught it.

**Cost.** $0. Roughly a minute of CI per PR.

**Exact action.** In GitHub branch protection for `main`, add
**`Edge functions (Deno)`** to the required status checks. The five existing
required names are unchanged.
