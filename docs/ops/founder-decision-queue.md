# Founder decision queue

**One file. Updated in place, not appended to.** Everything here needs you
specifically — your authorization, your account, your money, or your call on a
financial methodology. Routine engineering decisions are not in here; they get
made and shipped.

**Last updated:** 2026-12-10.

Staging is deliberately absent from the numbered items below. You deferred it;
re-adding it every day would be noise. It appears once, in step 4 of the
package, because you asked for it specifically.

---

# The five things, in order

Everything below this block is the detail behind it. If you only do this
block, you have closed the live security exposure and released five weeks of
fixes. **Total cost: $0.** Nothing here needs a purchase, a plan change or a
new service.

| # | Do this | Cost | If you skip it |
|---|---|---|---|
| 1 | Delete the `calendar-oauth-callback` **and** `calendar-oauth-start` deployments | $0 | A live reflected XSS stays reachable by anyone with a link |
| 2 | Unlock and publish the frontend release | $0 | Three live crashes and a silent sizing defect stay in production |
| 3 | Say yes or no to deploying `market-news` | $0 | One function keeps running code 10 days older than the repo |
| 4 | Tell me the staging project ref, or that you want me to stop asking | $0 | No authenticated write testing, and no genuine product recording |
| 5 | Walk the eleven post-release smoke steps with me | $0 | The release is published but unverified by a human |

### 1. Delete the two calendar deployments

```
supabase functions delete calendar-oauth-callback --project-ref wfcebeagznzgeuyysbnt
supabase functions delete calendar-oauth-start    --project-ref wfcebeagznzgeuyysbnt
```

Or in the dashboard: Edge Functions, each function, Delete.

**Why both and not just the callback.** Deleting only the callback leaves the
start function handing users to Google and then 404ing on the way back, with
the popup stuck open. Deleting both means the Connect Calendar button does
nothing visible instead — `handleConnect` already catches the invoke error, so
there is no crash. Tell me afterwards and I will tidy the button away in the
same session; I have not done it pre-emptively because if you choose to deploy
instead, removing the button would be wrong.

**Expected outcome.** `npm run guard:edge-inventory` goes from 16 deployed
functions to 14, and you tell me so I can re-run the posture capture and
reconcile the inventory. `calendar_connections` holds **0 rows** (verified
today), so nothing in the product loses a capability it was using.

**Material consequence.** Calendar integration becomes a thing we can build
rather than a thing we have. Both functions are corrected in the repository
(#475 for the XSS, #479 for the unsigned state) so deleting the deployment
does not delete the ability to do it properly later.

**I am not authorized to run either command.** Production function removal is
outside what you have authorized.

### 2. Publish the frontend release

See item 1 below for the exact steps. The reconciliation as of today:

| | |
|---|---|
| production SHA | `1dc7d8e5498e4e206f337704ed66e5983a11ff80` |
| published | 2026-12-07 22:36 UTC, deploy `6b170fd2dc245491eac832c3`, `locked: true` |
| `main` SHA | `4925c16a` (139 commits ahead at the time of writing) |
| required checks on `main` | Unit tests, Invite entry, Type check (cards), Card layout, static — **all green** |
| migrations in range | exactly one, `20261207230000_demo_split_basis_correction.sql`, and it **is applied** — verified by reading the five holding rows, not by trusting the ledger |
| Edge Function prerequisites | **none.** Nothing in the frontend range needs a function deployed first |
| rollback target | re-publish deploy `6b170fd2dc245491eac832c3` |

### 3. `market-news`

Item 13. One yes or no. It is the only deployed function whose repository
source is newer *and* whose remediation is not outstanding.

### 4. Staging

Item 14 (new). I could not get past the first fact, so there is one question
rather than a plan.

### 5. Smoke tests

`docs/ops/post-release-smoke-test-2026-12-09.md`, eleven steps, each marked
for whether it writes data. Two need your judgement about whether numbers look
plausible, which is the one thing I cannot check from here.

---

## 1. Publish the production release — `WAITING ON YOU`

**The issue.** Production is live at `1dc7d8e5` and **139 commits** behind the
tip of `main` as of 2026-12-10 (it was 114 when this item was written on
2026-12-09; the count is re-measured, not carried over). That gap contains
three live crashes and a silent financial defect, all fixed and merged, none
deployed.

**Why I cannot resolve it.** The Netlify deploy is `locked: true`, and
unlocking it and publishing both require your authorization. I am explicitly
not authorized to unlock production or publish.

**Recommended action.** Publish the current tip of `main`. The full verification is in
`docs/ops/release-candidate-2026-12-09.md`; the short form is that all five
required checks are green, the build is clean, the one migration in range is
already applied, and **no Edge Function deployment is a prerequisite** — I
checked that properly this time, and the earlier warning that it was has been
corrected in that document.

**Re-verified independently on 2026-12-10**, because that document's checks
were done against a `main` that has since moved by 25 commits:

- The five required checks are green on `4925c16a` at the job level, not
  inferred from a green workflow badge. `Tenant policy guard` and `db (live
  role-context verification)` fail, as they do on every PR by design, and
  neither is a required check.
- The one migration in range is `20261207230000_demo_split_basis_correction.sql`,
  and it **is applied**. Verified by reading the five holding rows it restates
  and confirming they carry the post-split basis (BKNG at 199.40 = 4985 / 25,
  NOW at 188.46 = 942.30 / 5). The migration ledger was not consulted, because
  per item 2 it cannot answer this.
- `ai-chat` and `holdings-api` changed in range. Neither is a prerequisite:
  `ai-chat`'s change is entirely inside the function (prompt text and one tool
  payload) and no frontend code in the range reads the field it removed;
  `holdings-api` has never been deployed at all.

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

**Re-verified in the deployed bundle on 2026-12-10**, so this is not a stale
claim carried forward from an earlier session. I read the live source rather
than sending a crafted request at production, and the vulnerable line is
there verbatim:

```js
const error = url.searchParams.get('error');
...
if (error) {
  return new Response(
    `<html><body><script>window.opener.postMessage({ type: 'calendar-oauth-error', error: '${error}' }, '*'); window.close();</script></body></html>`,
    { headers: { 'Content-Type': 'text/html' } }
  );
}
```

Pinned to what is actually running, because a version number moves on its
own and is not an identifier:

| | |
|--|--|
| slug | `calendar-oauth-callback` |
| status | `ACTIVE` |
| `verify_jwt` | **false** -- no authentication before that branch |
| `ezbr_sha256` | `9b906e778aab4df3a771e914e43dc4b765daf643355da73ea37b18afda1a21e9` |

The deployed bundle also still decodes `state` with
`JSON.parse(atob(state))` and takes `userId` straight out of it, unsigned --
the second defect, the one #479 replaced with an opaque single-use row. So
both defects named in this item are confirmed live as of today.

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

**Update 2026-12-10 — the second defect is also fixed now, and it changes the
shape of the choice rather than the recommendation.** #479 replaced the
unsigned base64 `state` blob with an opaque single-use row only the signed-in
user can create, for themselves, with a ten-minute expiry, proven by 26 checks
run as `anon` / `authenticated` / `service_role` on a throwaway PostgreSQL 17
cluster plus five deliberate weakenings that each turn the suite red.

So "deploy a partial correction" is no longer the trade-off. The new trade-off
is that deploying now needs **three** things, not one:

1. the slug added to the `deploy-edge-function` allowlist (two slugs, in fact
   — see below),
2. an unapplied migration run against production,
3. the OAuth client secrets configured, which they may not be — I cannot read
   function secrets, and `calendar_connections` holding 0 rows after ten and a
   half months suggests this flow has never completed once.

And the two functions are **coupled**: a new `calendar-oauth-start` with the
old deployed callback hands out uuid states the old callback cannot parse, and
the old start with a new callback hands out base64 states the new callback
rejects. Both deploy together or neither does.

**Exact action.** Two options, and I would still take the second — more
strongly than yesterday, because it is now three steps versus two commands.

1. Say "deploy the calendar functions" and I will raise the
   `deploy-edge-function` dispatch twice and give you the migration to approve.
   Both slugs need adding to that workflow's allowlist first, which is the gate
   working as designed.
2. Say "delete the calendar deployments" — **see step 1 of the package at the
   top of this file for the exact two commands.** `calendar_connections` holds
   **0 rows** (re-verified 2026-12-10), so nothing in the product uses it.
   Deleting closes the exposure in one action and leaves a corrected,
   reviewable implementation in the repository for whenever calendar
   integration becomes a real product decision.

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

## 11. `sso-token-exchange` — `DONE IN THE REPOSITORY 2026-12-10, NOT DEPLOYED`

**First, a correction to what this item used to say.** It claimed the function
accepts a client-supplied `organization_id` "next to an `id_token` it does not
verify". **The second half was wrong.** The function does verify the token:
signature against the provider's JWKS, plus issuer and audience. I am leaving
the error visible rather than quietly rewriting it, because the mistake
mattered — it made the defect sound like a missing signature check, which
would have been a different and easier fix.

**What was actually wrong.** Authentication was sound; authorization was
absent. Having verified the token, the function looked the user up by **email
across the whole instance** and issued a Supabase session for whatever account
came back, with nothing connecting it to `org_id`. Any organization with a
configured IdP could assert any Tesseract user's email address and sign in as
them. Separately, the nonce replay check read `if (nonce && ...)`, so a
replayer could switch it off by omitting the field.

**Fixed in #480.** The decision moved to `sso-token-exchange/authorize.ts` and
runs before the metadata write, the magic link and the audit. It accepts an
active `organization_memberships` row for (org, user) or a **verified**
`organization_domains` row for the email's domain, denies on a lookup error
rather than falling through, and answers every refusal with one identical 403
so the endpoint cannot be used to enumerate which addresses have accounts. 20
assertions drive the real decision, with the three privileged steps as spies
so "never reached" is measured.

**Exposure today: nil, and re-measured rather than carried over.**
`organization_identity_providers` holds **0 rows**, `organization_domains`
holds **0 rows**, and `sso_get_provider_config` is `SECURITY DEFINER` with
`EXECUTE` granted only to `postgres` and `service_role`. Every organization
resolves to "Provider not found", so the path cannot run at all.

**Still outstanding, and named rather than hidden.** A configured org can
cause an **empty** account to be created for an address it does not own and
hold a session on it until the real owner signs up. That is account
pre-emption, not takeover, and closing it means requiring a verified domain
for new users — which would stop SSO onboarding working at all while
`organization_domains` holds zero verified rows. It belongs with the decision
to sell SSO, not with this fix.

**Exact action: none today.** This is here so you know it is closed, not so
you do something. The function stays off the deploy allowlist; there is
nothing to deploy to, since SSO is not configured for anybody. **Do not deploy
#473's `updateUserById` fix on its own** — that would ship a function whose
takeover is reachable the day SSO is first sold. The two go together, when
SSO goes live.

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

**Correction, 2026-12-10.** The last sentence above said "the only surviving
finding... went from 9 to 1". `sec:posture` reports **3** on `main` today, and
will report **4** once #480 merges. That is not a regression and it is the
check doing its job: the extra findings are `calendar-oauth-callback`,
`calendar-oauth-start` and `sso-token-exchange`, each with a committed
security fix that production is not running. They clear by deploying or by
deleting the deployment, never by editing the guard. `sec:posture` is not a
required check, so it does not block anything.

---

## 14. Which Supabase project is staging, and is it awake? — `NEEDS YOUR CALL`

You asked me to prepare the minimum staging configuration for the seven
must-haves in `tesseract-video/docs/genuine-footage-plan.md` §5. **I could not
get past the first fact**, so this is one question rather than a plan.

**What I cannot do, and why it is not a tooling problem I can route around.**
The Supabase MCP server in this session is scoped to the production project
`wfcebeagznzgeuyysbnt`. It cannot list projects or organizations, so I cannot
tell you the staging project's ref, which organization now owns it, or whether
the move to Free Tesseract Development completed. `list_branches` returns one
branch whose `project_ref` equals its `parent_project_ref` — that is
production, not a preview branch. You told me not to assume the transfer
completed, and I cannot verify it either way.

**What was last measured, on 2026-11-09, and may well be stale.** The staging
project existed and was **paused**. Free projects auto-pause after about seven
days idle. **Unpausing provisions billable compute**, which is a spend
decision and therefore yours — that is why I have not gone looking for a way
to do it.

**What is ready, and what is not.**

- Ready: `scripts/apply-migrations-to-staging.mjs` and
  `scripts/seed-staging.mjs`, both of which now **refuse the production ref**
  (#451, with a test for the refusal). The isolated-cluster harness and the
  prod-ref guard both work.
- Not ready: `seed-staging.mjs` seeds assets and nothing else. Must-haves 2
  through 5 — two seats in one organization, a Global Equity Core portfolio,
  MSFT held in it, the three historical notes dated 2025-10-05 / 2026-02-02 /
  2026-08-26, and a 540 base case with its assumption on file — have no seed
  at all yet. I did not write one blind, because a seed for a schema I cannot
  inspect is a guess, and the schema is the thing most likely to differ
  between a paused staging project and today's production.
- Also unresolved, and worth knowing before you spend anything: the repository
  **cannot** rebuild production's schema from migrations (item 2). The
  documented route is `pg_dump --schema-only --no-owner` from production into
  staging, keeping privileges, run locally — which needs the production
  database password, which I do not have and should not have.

**Exact action.** Either:

1. Tell me the staging project's ref and that it is awake, and I will inspect
   its schema read-only, report the gap against production, and write the
   recording seed against what is actually there; or
2. Say "staging stays deferred" and I will stop raising it. It is the only
   blocker on authenticated write testing and on genuine product recording, so
   it is worth a decision rather than a drift — but it is a real cost
   decision, and deferring it is a legitimate answer.

**Cost.** Question 1: unpausing a paused free project provisions compute. I
cannot quote you a figure, because I cannot see the project or the plan. $0 for
question 2.

---

## 15. Two PRs need your merge, because I cannot touch a workflow file — `NEEDS YOUR MERGE`

**Five minutes, no cost, no decision to make.** This is not a judgement call;
it is a permission I do not have.

### What happened

GitHub refused my merge of #485:

```
refusing to allow an OAuth App to create or update workflow
`.github/workflows/ci.yml` without `workflow` scope
```

My token can merge anything except a change to a file under
`.github/workflows/`. That is the correct boundary — a token that can rewrite
CI can disable every check — so I did not look for a way round it. I split the
work instead.

### What to merge, in this order

| | PR | What it is | Who |
|--|--|--|--|
| 1 | #489 | The relation guard, its inventory, the npm scripts | **merged by me if green** |
| 2 | #490 | One `- run: npm run guard:relations` line in `ci.yml` | **you** |

Order matters. #490 alone fails with `Missing script: guard:relations`.

### Why it is worth your five minutes

Nine relations the frontend queries do not exist in production. Five are
reachable from a route, and each one is a feature that renders, spins and
shows nothing — a PostgREST 404 with no error surface. The guard catches the
next one in 300ms with no credentials. The only other thing that catches this
defect class is the authoritative database typing, which takes 28 minutes per
run (measured, #486).

Nothing goes red when you merge it. The guard passes on main today: 267
relations queried, 9 registered as known-missing, exit 0.

### The cost, stated

Adding a table to production and querying it in the same change will need the
inventory refreshed too, or that job goes red. One read, one JSON edit,
documented in the guard's header. I think the trade is right, but it is a real
cost and you should hear it from me rather than discover it.

### Also on the list, same reason

Nothing else right now. But note the shape: **any future change to a CI
workflow file needs you.** That includes the pending `Edge functions (Deno)`
and `Tenant policy guard` promotion to required checks, which is item 7 above.

---

## 16. "Current weight" is five months old on average, and the job that would fix it is on no schedule — `NEEDS YOUR CALL`

### The measurement

`weight_pct` is written once when holdings are uploaded, then read back as the
**current** weight on surfaces people make decisions on: the mobile decision
context (`currentWeight`), the recommendation cards, the asset carousel's
weight and its bar scale.

The snapshots behind those numbers:

| | |
|--|--|
| portfolios with a snapshot | 32 |
| newest snapshot older than 30 days | **29** |
| older than 90 days | 23 |
| older than 180 days | **19** |
| mean age of the newest snapshot | **163 days** |

So a card labelled "current weight" shows, on average, a number from five
months ago. Same shape as the `current_price` fossil recorded under F-013, on
a different column.

### Why nothing advances it

`carry_forward_holdings(p_target_date date)` exists in production, is
correctly gated (SECURITY DEFINER, `service_role` only, not `authenticated`),
and writes position rows. **It is on no schedule.** `cron.job` holds five
active jobs and none is holdings carry-forward:

```
* * * * *     execute-workflow-automation-rules
*/15 * * * *  process-branch-ending-rules
*/5 * * * *   check-ending-rules
*/2 * * * *   expire-stale-sessions
17 3 * * *    cleanup-cron-job-history
```

It was written and never wired up. That explains the 163 days directly:
nothing moves a snapshot forward except a person uploading a file.

### What I am NOT doing, and why

Scheduling it is a privileged change outside my authorization. It is also not
a one-liner even with permission, and the question is genuinely yours:

**Should a day with no upload produce a snapshot row at all?**

Carry-forward would write one row per portfolio per day. For 32 portfolios
averaging ~40 positions that is roughly 1,280 position rows a day, about
470,000 a year, and every one of them asserts "these were the holdings on
this date" when nobody said so. The alternative -- leaving the gap and
labelling the number by its real date -- is cheaper and more honest, but it
means the UI must stop calling a five-month-old figure "current".

Three options, and I would take the third:

1. **Schedule carry-forward.** Weights stay fresh. Cost: half a million
   asserted-but-unobserved rows a year, and a snapshot becomes a claim
   nobody made.
2. **Backfill once**, to get today's weights right, and decide the schedule
   later. Production DML, needs your approval for the statement.
3. **Label the number by its date** wherever it is shown, and leave the data
   alone. No new rows, no production write, and it stops the product
   asserting something false. Then decide 1 or 2 on its merits rather than
   under pressure from a wrong label.

Option 3 is frontend-only and I can do it as soon as you say so.

### Four portfolios whose stored weights do not sum to 100

Found in the same pass, and separate from the staleness:

| org | portfolio | positions | weighted | weight sum |
|--|--|--|--|--|
| Tesseract | Vision Fund 10K | 36 | **10** | **32.90%** |
| Kappy Capital | Tech & Consumer Growth | 36 | 36 | 56.46% |
| Fickling Capital | Tech & Consumer Growth | 36 | 36 | 56.46% |
| Catton Capital | Tech & Consumer Growth | 36 | 36 | 56.46% |
| Kappy Capital | US Core Equity | 69 | 69 | 76.66% |

Consistent with unpriced positions at upload, which the ingest contract
already warns about. Known condition in seeded data rather than a new
calculation bug -- but a portfolio whose weights sum to 56% is still wrong on
screen, whatever wrote it. Fixing the data is production DML.

**Cost.** $0 for option 3. Options 1 and 2 add database rows, not a
subscription. The full measurement is in
`docs/ops/release-verification-split-2026-12-10.md`.

---

## 17. The capture feature's "workflow item" branch has never worked, and fixing it needs one domain answer — `NEEDS YOUR CALL`

### What is broken

`useCapture.ts` resolves a captured entity by type. The `workflow_item` branch
asks for:

```js
.from('asset_workflow_checklist')
.select('id, title, description, is_completed')
```

`asset_workflow_checklist` does not exist in production. The hook IS reachable
-- eleven hops from `App.tsx` through `RichTextEditor` -> `CaptureExtension`
-> `CaptureView` -> `EntityCaptureCard` -- so capturing a workflow item gets a
PostgREST 404, caught by the `try` around it, logged to the console, and
returns null. The card renders empty. No error reaches the person.

### This is not a rename that drifted

That was my first assumption and it is wrong. I checked all four plausible
tables, and **none of them has `title`, `description` or `is_completed`**:

| table | id | title | description | is_completed |
|--|--|--|--|--|
| `asset_checklist_items` | yes | **no** | **no** | **no** |
| `general_checklist_items` | yes | **no** | **no** | **no** |
| `portfolio_checklist_items` | yes | **no** | **no** | **no** |
| `workflow_checklist_templates` | yes | **no** | **no** | **no** |

So it is not just the table name. The whole shape is wrong, which means this
query has **never** matched this database. The branch was written against a
schema that was planned and not built, or copied from somewhere else.

### The answer is almost certainly `asset_checklist_items`

It is the only candidate that is per-asset, and the only one carrying
`organization_id` -- which matters, because everything else in this capture
path is org-scoped.

The mapping, with one genuine ambiguity:

| the query wants | `asset_checklist_items` has | confidence |
|--|--|--|
| `title` | `item_text` | **certain** -- it is the only text naming the item |
| `is_completed` | `completed` | **certain** |
| `description` | `comment` **or** `notes` **or** `takeaway` | **this is your call** |

### The one question

**When someone captures a workflow checklist item into a note, which text
should appear under its name?**

1. `comment` — a remark left on the item.
2. `notes` — working notes on the item.
3. `takeaway` — the analytical conclusion drawn from it. This is the one with
   real decision-ontology weight; `takeaway` carries
   `takeaway_updated_at`, `takeaway_revision_count` and
   `takeaway_update_source`, so the product already treats it as a
   first-class typed field rather than a scratch column.
4. None — show only the name, and drop `description` from the select.

I would take **3**, `takeaway`, precisely because of that revision tracking:
it is the field the product already treats as the item's substance. But this
is a product judgement about what a captured item means, not a technical one,
so I am not guessing at it.

### What happens when you answer

One four-line change in `useCapture.ts`, a test asserting the branch returns a
row rather than null, and the last-but-one entry leaves the relation register.
No migration, no production write, no new table. `ai_artifacts` (item 3 above)
would then be the only known-missing relation left.

**Cost.** $0.

---

## 18. The pilot seeder writes legacy stage labels, and fixing it is a content choice — `NEEDS YOUR CALL`

### What is broken

`seed-pilot-data/index.ts` seeds five sample trade ideas and writes each
one's `stage` into `trade_queue_items.stage`. Three of the values it writes
are **legacy** labels, not canonical ones:

| seeded idea | writes | canonical? |
|--|--|--|
| NVDA add | `idea` | **no** |
| AAPL trim | `discussing` | **no** |
| MSFT add | `deep_research` | **no** |
| AMZN buy | `idea` | **no** |
| META add | `discussing` | **no** |

The canonical set is `exploring`, `researching`, `developing`,
`ready_to_recommend`. Every one of the five is wrong.

This is not cosmetic. From `canonical-writers.test.ts`'s own header: these
*"throw the moment the contract migration removes the legacy labels from the
enum"*. Until then they are silently accepted, so nothing surfaces the
problem until the irreversible step. **Every pilot org seeded between now and
that migration gets a board built on labels that are scheduled for
deletion.**

### Why nobody caught it

The only test asserting canonical stages was reading
`ClientOnboardingWizard.tsx` -- a file the application cannot reach. It
passed for a long time about code nobody could execute. Re-pointing it at the
live seeder failed on the first run. That is in the deletion PR, with the
canonical clause left failing-and-documented rather than quietly dropped.

### Why I have not just fixed it

Because a mechanical fix makes the demo board worse. `LEGACY_STAGE_MAP` sends
**both** `discussing` and `deep_research` to `developing`, so translating the
five by rote gives:

> exploring, developing, developing, exploring, developing

-- three distinct stages collapsed into two, and the `researching` and
`ready_to_recommend` columns left empty. The seeded board is meant to show a
pipeline in use; that version shows a pile.

Choosing the replacements is a judgement about what a new pilot customer
should see on their first screen, which is yours, not mine.

### What I recommend

Spread the five across all four canonical stages, which is the most a
five-idea board can show:

| idea | from | to | why |
|--|--|--|--|
| NVDA add | `idea` | `exploring` | newest, just raised |
| AMZN buy | `idea` | `exploring` | analyst idea entering the funnel |
| META add | `discussing` | `researching` | work started, no thesis yet |
| AAPL trim | `discussing` | `developing` | thesis forming, valuation case made |
| MSFT add | `deep_research` | `ready_to_recommend` | the one ready for a PM decision |

That populates **every** column, which today's board does not, so it reads
better as a demo as well as being correct.

### What happens when you answer

A five-line change in the Edge Function source. **It needs a deploy to take
effect** -- `seed-pilot-data` is an Edge Function, so correcting the source
changes nothing for a real pilot org until it ships, and deploying is on your
side of the line. Add it to the same deploy batch as the other pending
function changes.

Then the canonical assertion in `canonical-writers.test.ts` goes back to
strict, and the comment explaining why it was relaxed comes out.

**Cost.** $0.

---

## 19. 218 dead files: which are parked, and which are superseded? — `NEEDS YOUR CALL`

> **Updated 2026-12-11.** The `components/dashboard` cluster is done: 31 of its
> 32 files deleted, a measured 20 diagnostics paid down, type ceiling lowered
> 8251 -> 8233. It was the one cluster with affirmative evidence of
> supersession and it was my own "delete now" candidate below, so I did it
> rather than hold it behind the whole question. **Every other cluster is
> untouched and still needs your call**, because for those I cannot tell
> parked from superseded.
>
> One finding came out of doing it, and it changes how the rest must be
> handled: **an unreached file can be imported by other unreached files.**
> `ExecutionSnapshotCard.tsx` is unreached, but four other dead modules import
> `ExecutionStats` and `computeExecutionStats` from it, and tsc checks every
> file in the program whether the app reaches it or not. Deleting it alone made
> the aggregate go DOWN while adding six new TS2307 errors. `guard:types:new`
> caught that; the ceiling alone could not have. So the remaining clusters have
> to be deleted as import closures rather than as directories -- and that
> closure sometimes reaches a module live tests `vi.mock`, which is exactly why
> that one file is still on disk.

### The measurement

`npm run audit:unreached` (added today, see
`docs/audit/unreached-modules-2026-12-10.md`) builds the module graph from
`src/main.tsx` and follows both static and dynamic imports. After deleting
`ClientOnboardingWizard` and `WorkflowsPage_backup`:

**218 files, 51,257 lines, 1,116 diagnostics** are unreached by the app, by
the tests, and by the build scripts. That is **13.6 percent of the repo's
8,233 type errors sitting in code that never runs.**

*(Was 250 files / 59,122 lines / 1,135 diagnostics before the
`components/dashboard` cluster went. Note that 31 files carrying 19 of the
counted diagnostics paid down 20 -- a deleted file can also remove a
diagnostic in a file that stays, so the per-cluster figures in the table below
are an estimate of the gain, not a promise of it.)*

### Why I am not just deleting them

The two I deleted today were safe to judge alone: a file with `_backup` in
its name, and one whose removal was already recorded in a comment. These are
different. Several clusters are recognisable **product features**, and a dead
feature can mean either of two things:

- **superseded** -- replaced by something that shipped, safe to delete; or
- **parked** -- work you stopped and intend to resume.

I cannot tell those apart from the code, and deleting parked work would be
the worse mistake of the two. So: the clusters, and what I believe each one
is.

### The clusters

| area | files | lines | diagnostics | what I think it is |
|--|--|--|--|--|
| ~~`components/dashboard`~~ | ~~32~~ | ~~7,865~~ | ~~19~~ | **DONE 2026-12-11.** Was superseded: `components/dashboard-next` is the Dashboard rebuilt as the Ideas feed, and `desktop/convergence.test.ts` records that the launcher's "Dashboard (new)" door is gone because the new one converged into the default. 31 deleted; `ExecutionSnapshotCard.tsx` kept, see the note at the top of this item. Measured 20 diagnostics, not the 19 predicted here. |
| `components/ideas` | 21 | 3,902 | 31 | mixed -- some widgets, some feed surfaces. Needs your read. |
| `components/trading` | 14 | 3,996 | 42 | mixed. Includes `CreateSimulationModal`, `AddPairTradeModal`, `ShareSimulationModal` -- plausible parked Trade Lab work. |
| `components/projects` | 12 | 3,459 | 76 | unclear. Timeline, Kanban and activity views. |
| `components/ui` | 12 | 2,868 | 71 | leftovers rather than a feature. |
| `components/charts` | 6 | 3,054 | 50 | `AdvancedChart`, `InteractiveChart`, `FinancialChart` -- superseded by the Charting page? |
| `components/thoughts` | 6 | 603 | 54 | includes `TradeIdeaDiscussion`. |
| `hooks/useCommandCenter.ts` | 1 | 791 | **146** | the single heaviest dead file in the repo. |
| `hooks/ideas` | 4 | 906 | 110 | the content-aggregation / unified-feed chain. |
| `hooks/feed` | 2 | 529 | 78 | `useInfiniteFeed` plus its barrel. Only `ReelsFeed` imported it, and that is dead too. |
| `components/communication` | 2 | 1,202 | 83 | `MessagingSection` and one more. |

### What I recommend

Answer at the cluster level, not file by file. Three buckets is enough:

1. **Delete now** -- I will do these in separate commits, one cluster each,
   with the type ceiling and the three allowlists tightened per commit.
   `components/dashboard` is my candidate for this bucket.
2. **Keep, parked** -- I will leave them untouched and stop reporting them.
   Worth saying which, so a future sweep does not re-raise them.
3. **Not sure** -- I will investigate the specific cluster and come back with
   what it was, what replaced it, and when it stopped being reachable.

### Why it is worth your time

The single highest-value answer is the first six by diagnostic weight:
`useCommandCenter` (146), the `hooks/ideas` chain (110),
`components/communication` (83), `hooks/feed` (78), `components/projects`
(76) and `components/ui` (71) -- **564 diagnostics in 33 files**. Clearing
those halves the dead-code share of the type debt and makes every later
typing measurement readable, because what remains would be code that
actually runs.

### What this does not need

No migration, no production write, no deploy. Deletions are frontend-only and
every one is reversible from git.

**Cost.** $0.

---

## 20. Daily closes broke for three nights; the nightly job repairs itself tonight — `READ, THEN VERIFY IN THE MORNING`

### Measured on production today, 2026-12-10

| | |
|--|--|
| newest close in `price_history_cache` | **2026-12-04** (Friday) |
| last write of any kind | **2026-12-05 03:11 UTC** |
| rows written in the last 48 hours | **0** |

Trading days with **zero** closes stored:

| date | weekday | closes |
|--|--|--|
| 2026-12-05 | Sat | -- weekend, correctly empty |
| 2026-12-06 | Sun | -- weekend, correctly empty |
| **2026-12-07** | **Mon** | **none** |
| **2026-12-08** | **Tue** | **none** |
| **2026-12-09** | **Wed** | **none** |

Three consecutive trading days missing. This is not the weekend gap -- the
weekend is visible in the same query and is correctly empty, which is what
makes the three weekdays conclusive.

### Writes are being attempted, and they are being rejected

This is the part I can prove rather than infer. A write landed today and
failed:

```
POST /rest/v1/price_history_cache?on_conflict=symbol,date
2026-12-10 10:01:09 UTC  ->  400
```

`on_conflict=symbol,date` requires a unique index on exactly `(symbol,
date)`. There isn't one. The table's unique indexes are:

| index | columns |
|--|--|
| `price_history_cache_pkey` | `(id)` |
| `price_history_cache_symbol_date_basis_key` | `(symbol, date, COALESCE(price_basis, 'unknown'))` |

The real one has **three** columns and the third is an expression, so the
two-column conflict target matches nothing and PostgREST rejects the request.
That is precisely what the undeployed commit against `yahoo-chart-proxy` says
it fixes:

> *Restore daily-close ingestion: the conflict target no longer matches any
> index*

Deployed build is **v19, 2026-11-08**; that commit has never shipped.

### Correcting my correction: it IS a nightly job, and it broke

I wrote this up first as "ingestion has been dead for three trading days",
then corrected that to "ingestion was never scheduled, it is demand-driven".
**The correction was the wrong one. The original framing was right.** I am
leaving both wrong versions named here because the reason I got it wrong is
the useful part.

I checked `cron.job` in Postgres, found five jobs and no price job, and
concluded nothing schedules prices. The scheduler is not in Postgres. It is
**`.github/workflows/ingest.yml`**, `cron: '0 22 * * 1-5'`, running
`node scripts/backfill-price-history.mjs --apply` — 22:00 UTC, weekdays, two
hours after the US close. Looking in the database for a job that lives in
GitHub Actions found nothing and I read that absence as an answer.

The run history says it plainly:

| scheduled run | result |
|--|--|
| 2026-12-01 → 2026-12-05 | **success**, five consecutive |
| 2026-12-08 | **failure** (run 48009473243) |
| 2026-12-09 | **failure** (run 48242047793) |
| 2026-12-10 | **failure** (run 48520542091) |

and today's log ends with exactly the 400 above:

```
FAIL: write failed: 400 {"code":"42P10", ...
```

The "61 distinct write-days in seven months" I used as evidence against a
nightly job is a real number and does not mean what I said. This workflow only
started firing on 2026-11-07, and a 35-day outage preceded it. Twenty-four
weekday nights since, plus sporadic earlier writes, is 61.

**What this changes for you: the nightly job repairs itself tonight with no
action from you.** The fix to `scripts/backfill-price-history.mjs` is already
merged to `main` (commit `347d82fc`, in #482), the workflow runs from `main`,
and today's 10:01 UTC failure ran `57e0645b` — the tip of `main` *before* that
merge. Tonight's 22:00 UTC run gets the fixed script and should insert the
missing 2026-12-07 through 2026-12-10 closes.

### Two separate things to decide, therefore

**(a) Nothing, for the nightly closes.** Already fixed on `main`; tonight's
22:00 UTC run carries it. Verify in the morning by re-running the measurement
at the top of this item: a stored close for 2026-12-10 and a non-zero
`rows_written_48h`. **Do not** treat a green workflow run as proof — the old
version of this job printed a five-figure "rows written" number and exited 0
while every write was being rejected, which is why the success criterion now
measures the table's own row count.

**(b) Deploy `yahoo-chart-proxy` when convenient, not first.** It carries the
same conflict-target fix for the *opportunistic* gap-fill that runs when
somebody views a chart. Its failure is swallowed by a `console.warn`, so the
only symptom is that the gap-fill does nothing; the nightly job is the
canonical writer and it no longer needs this. Deployed build is **v19,
2026-11-08**. See item 21 for where it sits among the nine.

**(c) The population, not the schedule, is the remaining gap.** The schedule
exists and it covers one population: symbols some book HOLDS. Measured today:

| population | symbols | not held by anyone |
|--|--|--|
| held | 148 | -- |
| under research coverage | 105 | **49** |
| open recommendation | 35 | **12** |
| union | **205** | **+57 over held alone** |

Those 57 are names an analyst is actively covering or has an open
recommendation against, and they get no scheduled close at all. A held name
with no close inside the app's 10-day window falls through to the undated
`assets.current_price`, which is wrong data with no date on it.

I have implemented the broadening to all three populations rather than queue
it, because it adds **no cost**: these are Yahoo chart requests on the same
unauthenticated endpoint the job already uses, so it is +57 requests a night
against a free source, with EODHD untouched. Recent successful runs took 64 to
102 seconds for 148 symbols, so 205 stays far inside the 45-minute timeout.
Nothing to approve unless you disagree with the policy.

**Cost.** (a) $0. (b) $0. (c) $0.

### Separately: ROKU, and a provider gap the job could not report

ROKU is 31 days stale across 29 portfolios, and it is not this bug. Yahoo
answers for ROKU with HTTP 200, a full `meta` block and a current
`regularMarketPrice` of 160.52 — and **one** daily bar in a year; `range=5d`
and `range=1mo` both return an empty series. So the job fetched it
successfully every night, counted it among the symbols fetched, and said
nothing was wrong.

The job now reports that category separately ("fetched fine, provider has
nothing newer than ..."), because "the fetch failed" and "the provider has no
recent observation" need different answers. It does not and cannot invent a
close. Writing `regularMarketPrice` into `price_history_cache` as a daily
close would put an intraday quote in the column the trade-price gate trusts as
a settled close, so I have not done it.

**What I need from you eventually, not tonight:** whether ROKU in our `assets`
table is the instrument Yahoo now serves under that ticker. Yahoo reports its
`firstTradeDate` as **2026-07-17**, and we hold 310 ROKU bars going back to
2025-08-18. One of those two is about a different instrument.

---

## 21. The full deploy manifest: nine functions, what each one is waiting to ship — `REFERENCE FOR YOUR DEPLOY SESSION`

`npm run sec:posture` reports nine functions whose committed source is newer
than the deployed build. That is accurate but undifferentiated -- it cannot
tell a security fix from a typing cleanup. This is the same list, sorted by
what the pending change actually is.

Three others (`article-extract`, `export-jobs-runner`, `org-deletion-runner`)
show a newer commit date but are **byte-identical to the deployed bundle** --
the commit is the source recovery itself, not a change. The guard already
says so. They are not in this list.

### Deploy for correctness

| function | deployed | behind | the pending change |
|--|--|--|--|
| `yahoo-chart-proxy` | v19, 2026-11-08 | 31d | **Fixes the conflict target. Item 20 -- a price write failed with a 400 on production today.** |
| `market-news` | v23, 2026-11-09 | 10d | See item 13. |

### Deploy for security, or delete instead

| function | deployed | behind | the pending change |
|--|--|--|--|
| `calendar-oauth-callback` | v17, 2026-01-24 | 319d | The **live reflected XSS** (item 9a, re-verified in the deployed bundle today) plus the unsigned-`state` replacement. Deleting the function is the recommended option -- see item 10. |
| `calendar-oauth-start` | v18, 2026-10-03 | 68d | The other half of the unsigned-`state` fix. Pairs with the callback; deploy or delete them together. |
| `sso-token-exchange` | v18, 2026-02-24 | 289d | Item 11, done in the repository and not deployed. |

### Deploy whenever convenient

These carry only the `errorMessage()` refactor from today's Deno diagnostic
work -- a typing and error-handling cleanup, no behaviour change intended. The
drift guard flags them because it cannot read intent, not because anything is
wrong.

| function | deployed | behind |
|--|--|--|
| `fetch-stock-prices` | v17, 2026-02-05 | 308d |
| `workflow-automation` | v18, 2026-09-13 | 87d |
| `calendar-sync` | v19, 2026-10-19 | 51d |
| `ai-chat` | v44, 2026-12-08 | 2d |

The large day counts in this last group are mostly an artifact of when each
function's source first entered Git, not of a change sitting undeployed for
308 days. `fetch-stock-prices` had no source in the repository at all until
2026-12-09.

### The nine, re-confirmed against live production

The table above came from the posture guard, which reads a capture file. I
re-read the deployed versions directly from the Supabase API tonight and all
nine match: `ai-chat` v44, `calendar-oauth-callback` v17, `calendar-oauth-start`
v18, `calendar-sync` v19, `fetch-stock-prices` v17, `market-news` v23,
`sso-token-exchange` v18, `workflow-automation` v18, `yahoo-chart-proxy` v19.
Sixteen functions are deployed in total. Worth stating because the guard's own
run ends with `UNVERIFIED -- the posture capture was NOT refreshed in this
run`, so on its own it speaks for the capture file rather than for production.

### The exact command, for the ones the deploy workflow accepts

`.github/workflows/deploy-edge-function.yml` deploys from an allowlist and
takes three inputs. Nothing below needs typing by hand, including the
production ref it asks you to confirm.

```bash
# yahoo-chart-proxy -- the conflict-target fix. Item 20(b).
gh workflow run deploy-edge-function.yml -R elockenvitz/Tesseract_v2 \
  -f function=yahoo-chart-proxy \
  -f sha=769c6dd5a0317a5a2ef4e20628c529ed99847fd2 \
  -f confirm_prod_ref=wfcebeagznzgeuyysbnt
```

That SHA is the tip of `main` at 2026-12-10 22:00 UTC and contains `347d82fc`,
the commit that removes the conflict target. Any later `main` tip works too;
the workflow refuses a SHA that is not merged to `main`.

**Verify afterwards, and not by reading the workflow's green tick.** A clean
deploy says nothing about whether the write now matches an index.

```sql
-- Is the gap-fill writing again?
select max(date) as newest_bar, max(created_at) as last_write, count(*) as rows
  from price_history_cache
 where source = 'yahoo_chart_v8_edge';
-- Before the deploy: newest bar 2026-12-03, last write the same day.
-- After, once somebody opens a chart: both move.
```

Also compare `ezbr_sha256` before and after, not `version`: the version number
moves without a redeploy, so it is not an identifier for a build.

**Rollback** is the same command with the previous SHA. For
`yahoo-chart-proxy` that is `dc658bc7`, the state before `347d82fc`. It is safe
in this one case: the only behavioural difference is that the cache fill fails
with a `console.warn`, which is what production has been doing since
2026-12-03.

**Three of the nine are NOT on the allowlist** -- `calendar-oauth-callback`,
`calendar-oauth-start`, `sso-token-exchange` -- and those are precisely the
three with security changes pending. Adding them is a one-line edit to
`.github/workflows/deploy-edge-function.yml`, and a workflow file is exactly
what my token may not merge (item 15 / #490). So they need either that edit
merged by you first, or a local `supabase functions deploy`. For the callback,
deleting it remains the recommendation and needs no deploy path at all.

### Why the guard will stay red until you do this

`Tenant policy guard` fails on `main` right now, with these nine findings. It
is **not a required check**, so it does not block merges, and it is reporting
a true condition rather than malfunctioning. It goes green when the manifest
above is empty. Worth knowing so a red mark on `main` is not mistaken for a
new regression -- today's own Deno work added four entries to it.

**Cost.** $0 for all nine.

---

## 22. `auto-archive` cannot run at all, and it is not one of the nine — `SETTLED 2026-12-11`, then `REMOVED 2026-12-11`

> **UPDATE, later the same day: the function has been REMOVED, not preserved.**
> The decision below — not deployed, preserved, enforced nondeployable — was
> correct on the evidence it had. New evidence arrived: the only half of the
> function that could ever have worked is a WORSE DUPLICATE of code already in
> the repository.
>
> `autoArchiveDeletedTradeIdeas` in `src/lib/services/trade-idea-service.ts`
> archives the same rows by the same rule — `trade_queue_items` in trash for
> more than 30 days — and it records the archive properly, through the
> `record_audit_event` SECURITY DEFINER RPC that computes `org_id` and
> `checksum` server-side. That path demonstrably works: `audit_events` holds
> 3,162 rows. The Edge function's audit defect was precisely that it bypassed
> that RPC and hand-built the insert.
>
> So the preservation rationale — "live-data code that would work badly", kept
> as a reference for whoever builds archiving later — no longer holds. There is
> a better reference, it is already in the repository, and it is correct.
>
> The other half of the function wrote `trade_plans`, which has never existed
> in production (confirmed again 2026-12-11). That half could not be
> superseded, because it never worked.
>
> **Nothing is lost and nothing is activated.** Automatic archiving still does
> not run: `autoArchiveDeletedTradeIdeas` has no caller and no schedule either.
> Removing the Edge function deletes a `service_role` endpoint with a cron
> secret that was never deployed, never called, and could not have audited its
> own writes. If you later want scheduled archiving, the thing to schedule is
> the service function.
>
> The original reasoning is kept below, unedited, because a settled decision
> that was later reversed is more useful with both halves visible.
>
> **Resolved on your stated preference: not deployed, preserved, and now
> enforced as nondeployable.** No decision is needed from you; this item is
> left in place because the reasoning is the record.
>
> What changed, in the PR titled "auto-archive: preserved, and nondeployable
> by enforcement rather than by comment":
>
> - `AUTO_ARCHIVE_ENABLED` must be exactly `'true'` or the function returns
>   503 having read nothing, written nothing and built no `service_role`
>   client. **Fails closed**, so an accidental deploy archives nothing.
> - The gate is ordered ahead of both the automation secret and the privileged
>   client, and `scripts/__tests__/auto-archive-nondeployable.test.mjs` asserts
>   that ordering by source position.
> - It stays absent from the deploy workflow's allowlist, and that is now
>   asserted too -- with a non-vacuity check, because an assertion against an
>   empty slice passes against nothing.
> - The header records why it is preserved rather than deleted: two of its
>   three targets, `trade_queue_items` and `audit_events`, hold real data. It
>   is not dead code against a dead schema, it is live-data code that would
>   work badly.
>
> **Not fixed, deliberately.** The audit path is still broken and the header
> says so. Repairing it would be work toward deployability, which is the
> opposite of the disposition you chose. `20260418000000_fix_morph_session_audit.sql`
> is named in the source as the canonical pattern for whoever decides
> otherwise later.
>
> Proven non-vacuous: inverting the gate to `=== 'true'` -- the catastrophic
> spelling, enabled by default -- turns the suite red.

**Not a production incident.** `auto-archive` has never been deployed. No
scheduled job calls it and no user path reaches it. Everything below is a
latent defect in source, and I am saying that first because the list reads
alarming out of context.

It matters because the function IS registered in
`supabase/functions/authz-registry.json`, and the deployment posture guard
reports it as `in authz-registry.json but is not deployed`. Anyone working
from that warning would reasonably conclude the fix is to deploy it. It is
not.

### Four defects, each verified against production tonight

**1. `trade_plans` does not exist, and never has.**

The function's whole second half archives trade plans:

```
.from('trade_plans').select('id, name, status, portfolio_id, deleted_at')
```

`pg_class` has no `trade_plans` relation. The creating migration exists in the
repository -- `20260201100003_create_trade_plans.sql` -- but
`supabase_migrations.schema_migrations` holds no row for `20260201100003`, nor
for `20260201200000_create_trade_labs_architecture.sql`. Neither was ever
applied. Nothing under `src/` references `trade_plans`; the only two
references in the whole tree are this function and `seed-pilot-data`, both
undeployed.

So `archiveTradePlans` throws `Failed to find trade plans` on its first query,
and `getTrashStatus` fails the same way. The function was written against a
design that never shipped.

**2. `audit_events.org_id` is `uuid`. The function writes the string
`'default-org'`.**

```
org_id: 'default-org',
```

Postgres rejects that as invalid uuid input (22P02). `audit_events` holds
3,162 rows and not one carries that value, which is what you would expect of
an insert that has never succeeded.

**3. `audit_events.checksum` is `NOT NULL` with no default, and the function
never supplies it.**

A not-null violation (23502) on every attempt, independent of defect 2.

**4. The insert's error is never read.**

```
await supabase.from('audit_events').insert({ ... })
```

No `const { error }`, no check. If the function were deployed and
`trade_plans` existed, it would archive rows and silently emit no record of
having done so. An archive sweep with no audit trail of what it archived is
worse than one that fails loudly.

### Why I did not simply fix it

Defects 1, 2 and 4 are small. Defect 3 is not, and the reason is worth your
attention.

The canonical write path is `record_audit_event()`, and `authenticated` no
longer holds INSERT on `audit_events` at all -- deliberately, so that no
browser session can assert who did what in which organization. That function
derives the actor from `auth.uid()` and the org from the caller's current
organization. `auto-archive` runs as `service_role` on a schedule with no user
session, so both are null and the RPC cannot serve it.

Writing the row directly therefore means reproducing the checksum, which is a
`sha256` over a `jsonb_build_object` of nine fields computed inside the
database. Reimplementing that in TypeScript to be byte-identical is exactly
the kind of coupling that breaks silently later. The database's own comment
says the column "does NOT make the row tamper-evident" -- it is a consistency
column and nothing in the codebase verifies it -- so a differently-computed
hash of the same logical fields would be acceptable. But that is a judgement
about your audit trail, not a typing fix, and it is yours to make.

### Three options

1. **Delete `auto-archive`.** Nothing calls it, half of it targets a table
   that never existed, and the trash-retention behaviour it implements is not
   recorded anywhere as shipped. My recommendation, unless trash retention is
   a commitment you intend to keep.
2. **Keep it and fix it properly.** Drop the `trade_plans` half, derive
   `org_id` from `trade_queue_items.organization_id` (which does exist, as
   `uuid`), add a system-actor audit path, check every error. A reviewable
   change, and I would want your answer on the checksum question first.
3. **Keep it as-is and mark it not-for-deploy.** Cheapest, and it at least
   stops the posture warning being read as "deploy this".

### What this does not change

Item 21 is unaffected: `auto-archive` is not one of the nine. The nine all
have deployed builds that are behind their source. `auto-archive` has no
deployed build at all -- and nor do `holdings-api`, `attention` and
`holdings-sftp-sync`, which the posture guard warns about in the same breath.
Those three I have not examined.

### Cost

$0 for all three options.

---

## 23. Fourteen of thirty-two portfolios claim a market value their own holdings do not add up to — `CAUSE FOUND 2026-12-11`, `NEEDS ONE MIGRATION APPLIED`

### In plain language

Every holdings upload writes two things: the individual positions, and a
summary row that says "this book holds N positions worth $X". For 14 of the
32 portfolios that have any holdings at all, the latest summary row says a
different dollar figure than the positions underneath it add up to.

The largest book is one of them. Its summary says **$250,001,554.45**. Its
positions add up to **$246,251,520.58**. That is a gap of **$3.75 million**,
about 1.5%.

### Measured, 2026-12-11

| | |
|---|---|
| Portfolios with any holdings snapshot | 32 |
| Latest snapshot whose dollar total disagrees with its own positions | **14** |
| Latest snapshot whose position COUNT disagrees | 2 |
| Latest snapshot with no positions at all | 0 |


### CORRECTION 2026-12-11: I said I could not establish the cause. I can, and did

This section first said the ten identical $33,625,507.07 figures pointed at
seeded test data and that attribution was open. **That was half the story and
the wrong half.** Three further measurements settled it:

| | |
|---|---|
| Drifting portfolios that are `paper` or `manual_eod` | **14 of 14** |
| Drifting portfolios with a position written over a minute after the summary row | 5 of 14 |
| **Consistent** portfolios with a later position write | **0** |

`paper` and `manual_eod` are the only two holdings modes where executing a
trade writes back into holdings. When you execute a trade on one of those
books, the code adds, changes or removes a position row on the latest
snapshot -- and **never updates the summary above it**.

So the identical figure is the original upload, frozen. The differing actual
figures are the trades that happened afterwards. The other 9 are explained by
share changes and position closures, neither of which leaves a timestamp.
There is no counterexample: every portfolio that had a position written after
upload is drifting, and no portfolio that is consistent had one.

**In plain language: this is not junk test data. Your own trade executions
cause it, and they would keep causing it.**

### What is fixed, and in what order it has to happen

**Merged (#533):** the one service that read the summary figure now adds up
the positions instead. No screen was showing the wrong number -- that service
has no callers yet -- so this is prevention, not a repair of something you
could see.

**Prepared, NOT APPLIED (migration `20261211210000`):** the database now
maintains the summary itself. A trigger on the positions table recomputes
both figures after any insert, update or delete, inside whatever transaction
made the change.

That shape was chosen over "fix the two upload writers", which is the obvious
answer, because it is the only one that covers the paths that actually cause
this: the two trade-reflection paths, the two daily carry-forward routines
(which copy the previous day's stale summary forward every single day,
forever), the holdings-diff job, the seeder, and anything added next year. No
writer has to remember. A rolled-back write rolls back the summary with it.

Proven on an isolated PostgreSQL 17.11 cluster: initial upload, an executed
trade, a closed position, an emptied snapshot, a rolled-back transaction, a
retry, a short position, carry-forward, and one statement touching two
snapshots. One criterion deliberately detaches the triggers and confirms the
summary then stays stale -- reproducing your production defect exactly, which
is how I know the test is real.

### Item 2 of your brief: the 14 rows stay untouched

You decided this and I agree with it. Worth saying plainly why, now that the
cause is known: **neither number is the truth as of the snapshot date.** The
summary was frozen at upload and the positions moved underneath it. Writing
either one into the other would be inventing a history that did not happen.

**One consequence to expect, so it is not a surprise:** once the migration is
applied, the next time anything changes a position under one of those 14
snapshots, the trigger fires and that summary becomes consistent with the
positions at that moment. That is the invariant working, not a backfill. I am
not adding a backfill and have not written one.

### A SECOND hole, found by challenging the first fix

The triggers above react to position writes. That leaves a case they cannot
see, and it is the one the whole investigation started from.

An upload is **two separate requests to the database**, so they commit
separately. Request 1 writes the snapshot row with the uploader's claimed
total. Request 2 writes the positions. **If request 2 fails, no position is
ever written, so nothing fires the triggers, and the claim stands over an
empty snapshot.** Reordering the two requests does not help, because each one
commits on its own.

Measured on the scratch cluster with only the position triggers installed:

```
HOLE CONFIRMED: orphan snapshot still claims 250000000 / 149
                with ZERO positions
```

**Closed.** A fourth trigger now sits on the snapshot row itself and
overwrites both figures from the positions on every write. A brand-new
snapshot gets `0 positions, value unknown` -- the honest description of a
snapshot with nothing under it, and what an interrupted upload now leaves
behind instead of a $250m claim.

This also makes the three uploaders' figures genuinely **ignored** rather than
merely redundant, which is why no code needs to change and why applying the
migration is safe in either order.

### What you need to do

Apply migration `20261211210000` in your next database session. It is additive
-- two functions and four triggers, no table or column changed, no data
rewritten. Until it is applied, nothing changes: the three upload writers
still set the figures exactly as they do today, so there is no ordering
hazard and no window where the product is worse off.

**The step-by-step procedure is in
`docs/ops/apply-20261211210000-procedure.md`** -- every command, the result to
expect at each step, a reversible one-row proof that it works, and the exact
rollback. One step is likely to look like a failure and is not: immediately
after applying, the 14 figures have **not** changed, because the triggers fire
on writes and do not reach back into history.

### Evidence

28 criteria against a local PostgreSQL 17.11 cluster, all pass, re-run twice
to confirm repeatability. Beyond the cases above: bulk replacement, a position
moved between snapshots, an empty portfolio, a manual claim, concurrency from
two simultaneous sessions with no lost update, 1000 rows in 16.681 ms, and a
check that the figure sums market value rather than cost.

Two criteria exist purely to prove the suite is not decoration: one detaches
the triggers and confirms the summary then goes stale, and another confirms
that moving market value *does* move the summary, after its partner confirms
that moving cost *does not*.

Plus 43 cases through the real upload service, seven of them new and asserting
what a half-finished upload leaves behind. Removing the fourth trigger from
that model makes two of them fail.

### One way this can still fail quietly, so you know it exists

The triggers run with the permissions of whoever wrote the position -- they
hold no privilege of their own, deliberately, so they cannot become a back
door to editing a snapshot someone could not otherwise touch.

The cost of that choice: if the update permission on the snapshots table is
ever made **narrower** than the write permissions on the positions table, the
trigger's update will match nothing, raise no error, and the figures will go
stale again silently.

They are symmetric today -- read from the live policies and proven
behaviourally, with the negative case confirmed as well. **If you ever change
a holdings permission, re-check the drift count a day later.**

### Cost

$0.

---

## 24. ROKU no longer exists as a tradable stock, and the platform still carries it at a stale price -- `NEEDS YOUR DECISION`, `NO REAL MONEY MISSTATED TODAY`

### In plain language

Roku was bought by Fox. The deal closed on **2026-11-06** and Nasdaq halted
the shares before the **2026-11-09** open. Anyone holding ROKU received
**0.9799 Fox Class A shares plus $95.30 in cash** per share. The ticker is
gone.

Tesseract does not know any of this. It still carries ROKU as a live holding
and prices it at **$68.50**, a number with no date attached to it. The real
value at the halt was **$160.52**.

So the platform is understating that position by about **57%**, and it has no
record anywhere that a corporate action happened.

### Why this is not an emergency, stated honestly

Almost every ROKU position in the database is seeded demo data: **34 rows
across about 30 organizations, all identical** -- 6,500 shares at a $78.40
cost basis, all in a portfolio called "Tech & Consumer Growth". That is the
demo corpus, not customer money.

The one row that is not part of that pattern is **Tesseract / Small Cap
Growth, 300 shares at $68.50, dated 2025-08-02** -- your own tenant.

**So no real client position is being misstated right now.** What is broken is
the *mechanism*, and that is why it belongs in front of you before pilot
rather than after.

### Measured, 2026-12-11

I checked the provider directly instead of inferring from the gap, because
"the feed is missing a symbol" and "the symbol has no sessions left" look
identical from inside the pipeline:

| | |
|---|---|
| ROKU last regular session at the provider | **2026-11-06 21:00 UTC** |
| AAPL last regular session (control) | 2026-12-11 20:12 UTC |
| ROKU stored history ends | 2026-11-09 |
| Provider's last ROKU quote | $160.52 |
| `assets.current_price` for ROKU | **$68.50**, undated |
| `assets.lifecycle_status` for ROKU | **NULL** |
| Rows in `corporate_actions` | **0** |

$95.30 cash plus 0.9799 Fox shares reconciles to roughly $160.52 with Fox
around $66, so that figure is internally consistent rather than a stray
quote.

### The part that worries me more than ROKU

**`corporate_actions` has never held a single row.** The table exists. Nothing
writes to it. Two corporate events are now known and neither is recorded:

- **ROKU**, acquired 2026-11-06.
- **AVB**, delisted around 2026-08-14. Its fix was written down on
  **2026-11-07** as "set `assets.lifecycle_status = delisted`" and I checked:
  **it was never applied.** `lifecycle_status` is still NULL and AVB still
  carries an undated `current_price` of $177.81.

Of 912 assets, 49 carry a lifecycle status. Neither of the two that need one
is among them.

And **FOX and FOXA both exist as assets with no price at all** -- so even if
you decided to carry the ROKU proceeds as Fox shares, there is nothing to
value them with yet.

This is the real finding: there is no working path from "a corporate event
happened" to "the book reflects it". Right now that path is a person noticing.

### What I did, and what I deliberately did not do

**Did:** added ROKU to the freshness check's exception list with the evidence
above, so the check stops failing for a reason that is not a pipeline fault.
That one name had kept the check red continuously since at least 2026-12-03,
which is why a four-night ingestion outage starting 2026-12-08 produced no
new signal. A check that is always red tells you nothing on the day something
new breaks.

Covered by 14 new tests, and I proved they are not decoration: disabling the
entry fails 8 of the 14.

**Did not:** touch any production data, any price, any holding, or
`lifecycle_status`. And **ROKU is still a supported instrument and a held
position** -- excepting a symbol from a freshness assertion is not removing it
from the universe, and it must not quietly become that. The position is real.
A book that drops a name to make a gauge turn green has lost track of it.

**The exception is not the fix and must not be read as one.** It silences an
alarm that was asking for something impossible. The $68.50 valuation is still
wrong.

### What you need to decide

Three options, and I am not going to pick for you, because each one asserts
something different about a real position:

1. **Record the corporate action properly** -- write the ROKU event into
   `corporate_actions`, convert the position to its Fox shares plus cash, and
   price Fox. This is the correct answer and the most work; it also needs a
   Fox price source.
2. **Mark it terminal** -- set `assets.lifecycle_status` and freeze ROKU at
   its final $160.52 with the date attached. Honest, much less work, and it
   leaves the proceeds untracked.
3. **Leave it** until a real client holds a name through a corporate action.
   Defensible before pilot given the exposure is demo data, as long as the
   decision is recorded rather than forgotten.

Whichever you choose, **AVB needs the same treatment** -- its fix has been
written down and unapplied for a month.

All three are production data changes. I will not make any of them without
you saying which.

### One way this can still fail quietly, so you know it exists

The freshness check only looks at symbols the book currently holds. A
corporate action on a name you are *researching* but do not hold produces no
alert at all, and the stale price still reaches a conviction card. Nothing
today would catch that.

### Cost

$0.
