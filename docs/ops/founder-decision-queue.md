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

**The issue.** Production is live at `1dc7d8e5` and **114 commits** behind the
tip of `main`. That gap contains three live crashes and a silent financial
defect, all fixed and merged, none deployed.

**Why I cannot resolve it.** The Netlify deploy is `locked: true`, and
unlocking it and publishing both require your authorization. I am explicitly
not authorized to unlock production or publish.

**Recommended action.** Publish the current tip of `main`. The full verification is in
`docs/ops/release-candidate-2026-12-09.md`; the short form is that all five
required checks are green, the build is clean, the one migration in range is
already applied, and **no Edge Function deployment is a prerequisite** — I
checked that properly this time, and the earlier warning that it was has been
corrected in that document.

**Alternative.** Publish only #454 and #455 — the three crashes plus the
sizing defect. No new gate, no new display logic, no migration. Smaller blast
radius if you would rather not ship a dozen PRs at once.

**Consequence of deferring.** The Coverage page's List / Gaps / Workload
buttons stay broken for every user. The assign dialog's close button stays
broken. Every trade idea with a linked portfolio keeps losing its sizing
context silently. These are not cosmetic and they are already fixed.

**Cost.** $0. A Netlify publish of an already-built artifact.

**Exact action.** Unlock deploy `6b170fd2dc245491eac832c3` on project
`tesseract2025`, publish the tip of `main`, confirm the published build's SHA
matches that tip (`git log origin/main --oneline -1` tells you what it is;
deliberately not pinned here, because every SHA this document has pinned went
stale within hours and following a stale one publishes less than you
reviewed), then walk
`docs/ops/post-release-smoke-test-2026-12-09.md`. Eleven steps, each marked
for whether it writes data. Two of them (trade idea sizing, portfolio
weights) need your judgement about whether the numbers are plausible, which
is the one thing I cannot check from here.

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

*(The argument above has weakened slightly, honestly: that holdings-api
defect turned out never to have been deployed, so nothing was actually
failing in production. The gate still found a real bug in code nothing had
ever typechecked, which is the point. I am not going to overstate it.)*

---

## 8. Should the holdings upload API exist at all? — `NEEDS YOUR CALL`

**The issue.** `supabase/functions/holdings-api/` is a REST endpoint for
custodians or client IT teams to push daily holdings with a Bearer API key.
It is written, it is in the repo, and it has **never been deployed**. There
are **zero** rows in `holdings_api_keys`, zero snapshots with
`source = 'api_sync'`, and zero upload-log rows.

Three other functions are in the same position: `holdings-sftp-sync`,
`attention`, `auto-archive`.

**Why I cannot resolve it.** Deploying it is not shipping a fix, it is
**standing up a new public endpoint for the first time**. New auth surface,
new ingestion path into customer portfolio data, and a commitment to maintain
it. That is a product decision, not a release step.

**Recommended action.** Leave it undeployed for now. You have no customer
asking for programmatic holdings upload, the CSV upload path works, and an
unused authenticated endpoint is attack surface for no benefit. Deploy it
when a pilot customer actually asks.

**Alternative.** Deploy it to have it ready. If you choose this, say so and I
will prepare the exact command and a test plan. The code carries the #464
correction already, so whenever it is first deployed it goes out fixed.

**Consequence of deferring.** None that I can find. Nothing is broken by its
absence because nothing uses it.

**Cost.** $0 either way.

**Exact action.** Tell me "leave them" and I will stop raising it, or tell me
which you want and I will prepare that deployment specifically.

---

## 9. Six Edge Functions are live with no source code in the repository — `RESOLVED 2026-12-10`

> **Done, in #471.** All six sources were recovered from the deployed bundles
> read-only, committed, and registered with an auth class, a stated exposure
> and a written remediation. Nothing was deployed, deleted or modified.
> `guard:edge-inventory` now fails CI if a deployed function has no source,
> so the blind spot cannot silently reopen.
>
> The recovery immediately paid for itself: the Deno typecheck found that
> `sso-token-exchange` calls a GoTrue method that **does not exist**, which
> has broken SSO sign-in for returning users since 2026-02-24. Unreachable
> today (zero identity providers configured). Fixed in #473.
>
> **What it turned into** is items 10 to 13 below. The original text is kept
> for the record.



**The issue.** Production runs 16 Edge Functions. The repository contains 14.
They are not the same 14. These six are live in production and their source
is **not in Git**:

```
sso-token-exchange          verify_jwt: false
calendar-oauth-callback     verify_jwt: false
org-deletion-runner
export-jobs-runner
fetch-stock-prices
article-extract
```

Their `entrypoint_path` reads `/tmp/user_fn_.../source/index.ts`, which is
the signature of a deploy from someone's laptop rather than from CI, where it
would read `/home/runner/work/...`.

**Why this matters more than it sounds.** Two of them accept unauthenticated
requests (`verify_jwt: false`). `org-deletion-runner` deletes organizations.
Nobody can review code that is not in the repository, the new
`Edge functions (Deno)` gate cannot typecheck it, and if one breaks there is
no source to fix. They are also invisible to every security sweep I have run,
because every one of those reads the repo.

**Why I cannot resolve it.** Recovering the deployed source means pulling it
from the live project, and deciding what to do next — commit it as-is, rewrite
it, or delete the function — is a judgement about production services I should
not make alone. Deleting one could break a feature nobody remembers depends
on it.

**Recommended action.** Let me pull the deployed source for all six
read-only, commit it to the repository exactly as it is with no edits, and
report what each one actually does. That is reversible, changes nothing in
production, and turns six unknowns into six reviewable files. Then you decide
what goes and what stays.

**Alternative.** Leave them. They have presumably worked for months.

**Consequence of deferring.** Two unauthenticated production endpoints stay
unreviewed and unreviewable. This is the single largest gap I found today that
is not already fixed, and it was not on anyone's list.

**Cost.** $0. Read-only retrieval.

**Exact action.** Say "pull the six" and I will fetch and commit them without
changing production. Nothing is deployed, deleted or modified by that.

---

## 9a. A reflected XSS is live in production right now — `NEEDS YOUR CALL FIRST`

**This is the only item in this file where the fix exists and production is
still exposed.** Everything else here is either latent behind zero configured
rows, or a cost decision.

**The issue.** `calendar-oauth-callback` interpolates the `error` query
parameter straight into a `<script>` block, in a `text/html` response, at an
endpoint with `verify_jwt: false`. That branch runs **before** any
authentication, any database lookup and any secret, so anyone with a crafted
link executes script on the project's Supabase origin:

```
/functions/v1/calendar-oauth-callback?error='}); <payload>; //
```

Live since 2026-01-24. Invisible until last night because the function was
deployed with no source in the repository.

**What it is worth, not inflated.** The origin is the project's supabase.co
subdomain, not the app's own domain, so it cannot read the app's session.
What it can do is run script on a domain your users have reason to trust and
reach `window.opener` — the real application window, since the app opens this
as a popup. Navigating the opener to a credential-phishing page is the obvious
use, and it works.

**Fixed in #475**, with a test that executes the generated script and proves
the old construction runs injected code while the new one does not. **Not
deployed**, because deploying an Edge Function is not something I am
authorized to do.

**Cost.** $0 either way.

**Exact action.** Two options, and I would take the second.

1. Say "deploy calendar-oauth-callback" and I will raise the
   `deploy-edge-function` workflow dispatch. #475 is already merged, so the
   fixed source is on `main` — **merging it did not deploy it.** Note the slug
   is **not currently on that workflow's allowlist** and would need adding,
   which is the gate working: it is held off the allowlist until its *other*
   defect is fixed too, an unsigned base64 `state` blob that causes calendar
   tokens to be written for any claimed userId with `service_role`.
2. Say "delete the calendar-oauth-callback deployment". `calendar_connections`
   holds **0 rows**, so nothing in the product uses it. Deleting closes the
   exposure immediately, costs nothing in function, and does not require
   shipping a function whose second defect is still open.

---

## 10. Two deployed Edge Functions should probably just be deleted — `NEEDS YOUR CALL`

Now that the source is readable, two of the six turn out to be dead weight
that still holds a `service_role` key.

**`article-extract`** (deployed 2026-08-14, v14). Superseded by
`netlify/functions/article-extract.mjs`, which is what `src/hooks/useArticle.ts`
actually calls. Nothing in the app calls the Supabase one. Its SSRF guard
checks only the **initial** host and then follows redirects, so a public host
can redirect it inward.

**`fetch-stock-prices`** (deployed 2026-02-05, v17). Superseded by
`yahoo-chart-proxy` and `eodhd-market-data`. On a provider failure it returns
`price: 0` rather than an error, which is a silent wrong number in a
financial product — the worst failure mode available.

**Cost.** $0 either way.

**Exact action.** Say "delete those two deployments" and I will raise it as
the exact Supabase action for you to run, since deleting a deployed function
is not something I am authorized to do. Or say "keep them" and I will write
the SSRF and `price: 0` fixes instead.

---

## 11. `sso-token-exchange` needs its authorization redesigned before SSO is sold — `NEEDS YOUR CALL`

**The issue.** The function accepts a **client-supplied `organization_id`**
next to an `id_token` it does not verify, then links the SSO identity to an
existing account found by **email**, with no check that the email belongs to
the organization whose provider signed the token. That is a cross-org account
takeover shape.

**Exposure today: nil, and I checked rather than assumed.**
`organization_identity_providers` holds zero rows and its RLS forbids all
client writes (`INSERT WITH CHECK false`), so no organization can configure a
provider and the path cannot run. It is latent, not live.

**What is already enforced.** The function is registered as authClass
`oidc-id-token` with a written remediation, and the gate **requires** its slug
to be absent from the deploy allowlist — so no new version can ship until the
remediation lands. That is checked in CI, not just written down.

**Exact action.** This is not a tonight-sized change, and it should not be
done the week SSO is being demonstrated either. Say "redesign the SSO
exchange" and it becomes a dedicated change: verify the `id_token` signature
against the provider's JWKS, derive the organization from the **verified**
token rather than from the request body, and match the email against that
organization's verified domains.

---

## 12. Two privileged runners have no authorization at all — `NEEDS YOUR CALL`

**`org-deletion-runner`** and **`export-jobs-runner`** both construct a
`service_role` client and perform privileged work with **zero** authorization
check. Rule 6 of CLAUDE.md exists because of exactly this shape.

**Why they have not caused harm.** Both are bounded by RPCs that themselves
require `service_role`, there are **0 scheduled deletions** and **0 export
jobs**, and — the part I checked specifically — **no cron job invokes
either**. They are reachable in principle and idle in practice.

**Exact action.** Say "authorize them" and I will add the internal-secret
gate with a timing-safe compare that fails closed when unset, matching the
cron class already used elsewhere. Say "delete them" and I will raise the
exact Supabase action. Leaving them as they are is also a defensible call
given nothing invokes them — but it should be a decision, not a drift.

---

## 13. `market-news` is running code ten days older than the repository — `NEEDS YOUR CALL`

**The issue.** Committed source is ~10 days newer than the deployed build
(source 2026-11-20, deployed v23 2026-11-09). If any of that difference is a
security fix, production is not running it. This is the only surviving
finding from the security posture guard, which went from 9 findings to 1
tonight.

It is also on the deploy allowlist, so a gated route exists and was not used.

**Exact action.** Say "deploy market-news" and I will raise the
`deploy-edge-function` workflow dispatch for it — deploying is not something I
am authorized to do unprompted. Or say "revert it" and I will show you the
diff first so you can see what the ten days contain.
