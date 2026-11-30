# Platform-funded ACT AI: configuring the Anthropic credential

This is the procedure for putting the platform's Anthropic API key
into production, and for rotating it. It is written so that the key
never enters a transcript, a commit, a database row or a browser.

**Read the whole page before doing any of it.** Step 3 is where the
key is typed, and steps 1 and 2 exist so that step 3 is reversible.

---

## The custody model, in one paragraph

The key lives in exactly one place: a **Supabase Edge Function
secret** named `ANTHROPIC_API_KEY`, readable only by the function
runtime via `Deno.env.get`. It is **not** in the database, **not** in
`.env`, **not** in the frontend bundle, and **not** in any API
response. The database stores only two facts about it: when it was
last rotated, and when a platform-funded call last succeeded. The Ops
Portal shows those two timestamps and has no mechanism to display the
key, because there is nothing for it to read.

This is deliberately different from the BYOK model. An organization's
own key is stored in `vault.secrets` because the platform has to hold
a different key per organization. There is only one platform key, so
it needs no per-tenant storage and it gets none.

---

## Before you start

**Do not paste the key into Claude Code, a chat window, a terminal
that is being recorded, or a commit.** A secret that is read is a
secret that is disclosed: transcripts are stored, summarised and
pasted. This repository has already had one account-wide token
disclosed that way and rotated as a result.

The commands below are written so that the key is typed into an
interactive prompt and never appears as a command-line argument.
Command-line arguments are visible to other processes on the machine
and are captured in shell history and CI logs.

---

## Step 1 — apply the migrations

Two migrations, in this order:

```
supabase/migrations/20261130150000_platform_managed_ai.sql
supabase/migrations/20261130150100_platform_managed_ai_functions.sql
```

Applying them changes nothing user-visible on its own. Afterwards:

- every organization is **disabled** for platform-funded AI, including
  the demo organization, because absence of an entitlement row means
  disabled;
- `platform_ai_config.platform_ai_enabled` remains **false**;
- `platform_model` is corrected from `claude-3-5-sonnet-20241022`
  (retired) to `claude-sonnet-5-5`, but only if it still holds the
  retired string.

Production DDL needs explicit approval for the statement, and is
never applied through MCP or `supabase db push`.

Verify with one read:

```sql
select platform_ai_enabled, platform_model, default_org_monthly_budget_usd
from platform_ai_config;

select count(*) from organization_ai_entitlements;   -- expect 0
```

## Step 2 — deploy the function

`ai-chat` must be deployed from CI, not a laptop, so the deployed
build matches the repository. Until this is deployed, the entitlement
check does not exist in production and the old single-switch
behaviour is what is running — which is why the global switch stays
off until step 4.

Confirm the deployed version afterwards, by build SHA rather than by
the deploy having been attempted.

## Step 3 — set the secret

Interactive, so the key is never an argument:

```bash
supabase secrets set --project-ref wfcebeagznzgeuyysbnt ANTHROPIC_API_KEY
# paste the key at the prompt, then press Enter
```

If your CLI version does not prompt, use a file and delete it
immediately:

```bash
printf '%s' 'sk-ant-...' > key.txt      # in an editor, not the shell
supabase secrets set --project-ref wfcebeagznzgeuyysbnt --env-file key.txt
rm -P key.txt     # -P overwrites before unlinking
```

Verify that the secret EXISTS without printing it:

```bash
supabase secrets list --project-ref wfcebeagznzgeuyysbnt
```

`secrets list` prints names and a digest, never values. If a command
you are about to run would print the value, it is the wrong command.

## Step 4 — turn it on, narrowly

In the Ops Portal, **AI Management**:

1. Choose the default model from the allowlist.
2. Set the default monthly budget per organization.
3. Turn the **global switch** on.
4. Activate **Tesseract Demo** only, and give it a budget.

Order matters. The global switch is necessary but not sufficient, so
turning it on while no organization is entitled grants nothing; doing
it the other way round would briefly entitle an organization under a
switch you had not yet reviewed.

## Step 5 — confirm it works, and that it is contained

Send one ACT AI message as a demo user, then check:

- **AI Management** shows a non-empty *Last successful call*. This is
  the only honest evidence that a working key is deployed. Until a
  real call succeeds, "configured" means a model is chosen, not that
  the credential is valid.
- **AI Usage** shows one request attributed to Tesseract Demo.
- A user in any other organization gets
  `AI features are not enabled for your organization.` — this is the
  containment check, and it is the one worth actually performing.

---

## Rotation

1. Issue a new key in the Anthropic console.
2. Repeat **step 3** with the new value. The function picks it up on
   its next cold start; redeploy to force it.
3. Click **Record rotation** in AI Management. This stamps
   `credential_rotated_at`, clears `credential_last_success_at` and
   writes an `audit_events` row. Clearing the success timestamp is
   intentional: after a rotation, the previous key's success tells
   you nothing about the new one.
4. Send one message to repopulate *Last successful call*.
5. Revoke the old key in the Anthropic console. Do this last — not
   first — so a failed rotation does not take ACT AI down.

## If the key leaks

1. Revoke it at the Anthropic console **first**. Everything else is
   secondary to that.
2. Turn the global switch off in AI Management, which stops every
   platform-funded request immediately and does not affect
   organizations using their own key.
3. Rotate per the procedure above.
4. Check **AI Usage** for spend you do not recognise, by organization.

---

## What this does NOT protect against

Stated plainly, because a control list that only describes successes
is not useful for deciding whether to proceed.

- **The per-organization budget is enforced, but it is enforced in
  our database, not at Anthropic.** A bug that bypasses
  `reserve_platform_ai_budget` bypasses the cap. Set a hard spend
  limit on the Anthropic account itself as the backstop; that is the
  only control that cannot be bypassed by our own code.
- **An in-flight request is not bounded by the budget**, only
  admitted by it. The reservation is an upper bound taken before the
  call, so the overshoot is capped at one request's maximum cost per
  concurrent request, not at zero.
- **A leaked reservation shrinks an organization's budget until the
  month rolls over.** If settlement fails (a crash, an aborted
  stream), the estimate stays committed. `unsettled_count` is
  surfaced on the AI Management page precisely because there is no
  other symptom; a number climbing there means settlement is failing.
- **`credential_last_success_at` is a liveness signal, not a
  validity one.** It tells you the key worked at that moment. It
  cannot tell you the key has not been revoked since.
- **Deactivating an organization does not refund committed spend**
  for the current month, and does not delete its usage history. Both
  are deliberate: the history is what the invoice is reconciled
  against.
