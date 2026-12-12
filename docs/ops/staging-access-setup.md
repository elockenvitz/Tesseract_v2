# Staging deployment access: the two things only you can do

Everything after these two is automated. Neither step asks you to run a
command, and neither puts a credential anywhere I can read it.

Measured 2026-12-12, so you know why each one is needed:

| channel | state |
| --- | --- |
| staging MCP (my SQL access) | read-only, `transaction_read_only = on` |
| Management API token I hold | read-only, and missing `edge_functions_write` |
| `TQ_STAGING_DB_URL` in my shell | not set, in any scope |
| staging service-role key | not set |
| Netlify CLI | not logged in |
| Netlify site git link | **absent** -- last deploy was by API on 2026-05-22 |
| Edge Functions on staging | **0**, against production's 16 |

So the release candidate cannot build and the demo data cannot be seeded. Both
have the same two causes.

---

## 1. Link the Netlify site to GitHub (about two minutes)

This is what makes a push to the `staging` branch build and publish. The
branch already exists and already points at the release candidate.

1. Open <https://app.netlify.com/projects/tesseract-platform-staging>
2. Left sidebar: **Project configuration**
3. Choose **Build & deploy**, then the **Continuous deployment** section
4. Next to *Repository*, click **Link repository** (it may read *Link to a
   different repository*)
5. Pick **GitHub**, authorize if asked, and choose **elockenvitz/Tesseract_v2**
6. On the settings page that follows, set these three and nothing else:

   | Field | Value |
   | --- | --- |
   | Production branch | `staging` |
   | Build command | leave blank |
   | Publish directory | leave blank |

   Blank is correct for the last two. `netlify.toml` in the repository already
   sets both, and a value typed here **overrides** it, which would silently
   skip the pre-build guards that stop a broken bundle publishing.

7. Still on **Build & deploy**, find **Branch deploys** and set it to
   **None**. Without this every branch builds an 8 MB bundle with a 7 GB heap,
   which costs build minutes to no purpose.
8. Click **Save**, then **Deploys** in the sidebar, then
   **Trigger deploy** -> **Deploy site**.

### Do not touch the environment variables

Already correct, and I verified it from the outside rather than taking it on
trust: the live bundle at `tesseract-platform-staging.netlify.app` contains
`pdajkwtrrjcqnjsyvyqt`, the staging project ref, and does not contain the
production ref. The site is pointed at staging today. Changing or re-entering
those values is the one edit here that could point the staging site at
production.

### Expect the first build to take a while

The build runs the legal publish step, the unit guard and the mobile ratchet
before Vite. Several minutes is normal. It is green as of `3845ff22` -- a
fixture time bomb was failing that gate this morning and is fixed.

---

## 2. Create a `staging` environment in GitHub with one secret

This is what lets the CI workflow deploy Edge Functions to staging. The secret
goes into GitHub, where I can use it through a workflow and cannot read it.

### 2a. Generate a Supabase token

1. Open <https://supabase.com/dashboard/account/tokens>
2. **Generate new token**
3. Name it `github-actions-staging-deploy`
4. Copy it. Keep the tab open until step 2b is done -- it is shown once.

### 2b. Put it in GitHub, scoped to staging only

1. Open
   <https://github.com/elockenvitz/Tesseract_v2/settings/environments>
2. **New environment**, name it exactly `staging`, click **Configure
   environment**
3. Leave **Required reviewers** OFF. That is the difference between this and
   the existing `production` environment, and it is deliberate: production
   deploys should stop and wait for a human, staging deploys should not.
4. Under **Environment secrets**, click **Add secret**
   - Name: `SUPABASE_ACCESS_TOKEN`
   - Value: paste the token from 2a
5. **Add secret**, then close the Supabase tab.

That is all. Do not add it as a repository secret -- a repository secret is
visible to every environment including `production`, and the point of putting
it here is that it is reachable only from a staging job.

### Why a token with full permissions is safe here

The credential does not choose the project. `scripts/supabase-target.mjs`
holds the two refs as a frozen, checked-in map, and
`scripts/deploy-request-guard.mjs` derives the target from the environment you
pick, never from typed input. A production token used on a staging run still
deploys to staging, because the **ref** selects the project. The workflow also
runs two separate, mutually exclusive deploy commands rather than one
parameterised one, so the literal target appears in the job log.

---

## Optional third step, only if you want seeding tonight

Synthetic demo organizations, users, portfolios and research are seeded by the
`seed-pilot-data` Edge Function, which authorizes its caller as a platform
admin. Running it needs a staging session, which needs a credential I do not
have and should not hold.

The clean way is the same pattern as above -- a secret GitHub holds and I
never see:

1. Open
   <https://supabase.com/dashboard/project/pdajkwtrrjcqnjsyvyqt/settings/api-keys>
2. Reveal the **`service_role`** key and copy it
3. Back at the `staging` environment from step 2b, **Add secret**
   - Name: `SUPABASE_SERVICE_ROLE_KEY`
   - Value: paste the key
4. **Add secret**

This one is a real secret, not a publishable key: it bypasses RLS on the
staging project. Scoped to the `staging` environment it cannot be read by a
`production` job, and it cannot reach production at all, because it is only
valid for `pdajkwtrrjcqnjsyvyqt`.

Skip this step if you would rather seed by hand later. Steps 1 and 2 are
enough to get the application deployed and running.

---

## What I do once each step lands

| After | I can |
| --- | --- |
| Step 1 | Deploy the release candidate and confirm the build SHA, then check the app loads against the restored database |
| Step 2 | Deploy `ai-chat`, `yahoo-chart-proxy`, `seed-pilot-data` and `market-events` to staging |
| Step 3 | Seed the demo organizations, then validate market data, holdings, trade sizing and ACT AI, run authenticated acceptance and tenant isolation, and prepare the recording environment |

I will not deploy `workflow-automation` to staging. It runs every minute and
would drift the demo between recording takes. Six further functions stay off
the allowlist entirely, because the authz registry records them as having no
caller authorization.

---

## One thing to decide, separately

`tesseract-platform-staging.netlify.app` is publicly reachable with no
password and no SSO. Once synthetic client-facing demo content is on it, that
content is on a public URL. If you want it closed, it is one toggle:
**Project configuration -> Access & security -> Visitor access -> Password
protection**. It does not block any of the work above, and I have not changed
it.
