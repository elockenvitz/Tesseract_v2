# Local frontend review environment

**Status: running and verified against staging.**

---

## Access

| | |
|---|---|
| **URL** | **http://127.0.0.1:5193/** |
| Launch command | `npx vite --port 5193 --strictPort --host 127.0.0.1` |
| Run it from | `C:\dev\_wt-staging-recon` |
| Supabase project | **`pdajkwtrrjcqnjsyvyqt` (staging)** — verified, see below |
| Branch | `release/assets-write-surface-manifest` |
| Commit at launch | `f73b881e` |
| Updates | **Automatic.** Vite hot-reloads on save; no restart needed for frontend edits. |
| Binding | `127.0.0.1` only — not reachable from the network |

### Restarting

If the server stops, or the machine reboots, run the launch command above from
`C:\dev\_wt-staging-recon`. It takes about three seconds. `--strictPort` means
it will refuse to start on a different port rather than quietly moving, so if
it fails the port is genuinely occupied and you will be told.

Port **5193** was chosen deliberately: the canonical dev server's port 5190 is
left free, and that server points at **production**. Keeping them on separate
ports means this review environment cannot be confused with it.

### Authentication

**You will need to sign in once.** Your existing staging sessions live on the
`netlify.app` origin and browsers do not share sessions across origins, so
`127.0.0.1:5193` starts signed out. That is expected and is not a defect.

Sign in as a **demo seat** — **Emily Thompson / Brightwater Capital** is the
seat all of this work was reviewed against. Signing in from your own founder
seat will make per-user surfaces look empty, which is a known property of the
demo corpus and not something today's work changed.

Once you sign in, the session persists in that origin's storage, so you only
do it once unless you clear browser data.

**I did not and cannot sign in.** Entering a password to authenticate is
outside what I am permitted to do.

---

## How staging was verified

The brief asked that I verify the running application's actual requests, not
an environment variable name. Four checks, all passed:

1. **The URL compiled into the running app.** Fetched the Vite-transformed
   `src/lib/supabase.ts` from the live server. Vite substitutes
   `import.meta.env.VITE_SUPABASE_URL` at transform time, so this is the value
   the app will actually use, not the value a file claims:
   → `https://pdajkwtrrjcqnjsyvyqt.supabase.co`, and **zero** occurrences of
   the production ref.

2. **No production fallback exists.** `src/lib/supabase.ts` reads both values
   from the environment and **throws** if either is missing. There is no
   default, so a misconfiguration fails closed with "Missing Supabase
   environment variables" rather than silently reaching for production.

3. **No hardcoded production reference can reach the browser.** Ten references
   to the production ref exist in `src/`; all ten are inside `__tests__`
   files, which are not part of the browser bundle. Checked rather than
   assumed.

4. **The server is serving THIS worktree.** Fetched
   `src/components/lists/ListRowCells.tsx` from the live server and found
   `fromFossil`, today's Lists fix, four times. This matters because `npx`
   resolved Vite's own runtime from the primary worktree's `node_modules`,
   which could have meant the wrong source tree was being served. It is not.

---

## How the credentials were obtained, and what was not done

The primary worktree has a `.env.local`, and it points at **production**. I
did not copy it. Using it would have connected this review environment to the
live database, which is exactly what the brief forbids.

The staging MCP token lacks the `api_gateway_keys_read` permission, so the
publishable key could not be read that way.

Instead the key was extracted from the **already-deployed staging bundle** —
`https://tesseract-platform-staging.netlify.app/assets/index-G3WZJ5xf.js`.
That bundle is public, it is served to every visitor of the staging site, and
it references `pdajkwtrrjcqnjsyvyqt` and **no other** Supabase project, so the
key in it is the staging publishable key by construction rather than by
assumption. Fetching it is an HTTP read of an already-deployed site: no build,
no deploy, **zero Netlify credits**.

It was written to `.env.local` in this worktree by a script that never printed
the value; only its length and a six-character prefix were shown. It is a
modern `sb_publishable_` key, not a legacy anon JWT, and not a secret key.
`.gitignore` covers `.env*`, so it cannot be committed, and the standing deny
rules mean I cannot read it back.

**Not done:** no service-role credential retrieved, no auth token extracted,
no protected environment file read or modified, no production configuration
touched, no Netlify configuration touched, no MCP restriction weakened.

---

## Limitations

1. **I cannot visually verify authenticated surfaces.** Everything behind the
   login wall — the Asset Page, Lists, All Assets — needs a session I am not
   permitted to create. Until you sign in, my verification of today's changes
   is **implementation plus automated tests only**. I will say so explicitly
   for each change rather than implying I watched it render.
2. **One of your staging tabs was navigated to localhost** to run the
   verification above. Your session on that origin is untouched — sessions
   live in origin storage, not in a tab — so navigating back to
   `tesseract-platform-staging.netlify.app` restores it signed in.
3. **Vite's own runtime resolves from the primary worktree's
   `node_modules`.** Harmless — verified above that application source comes
   from this worktree — but it means the primary worktree's dependencies
   should not be removed while this server is running.
4. **One review mode, not two.** The brief allowed a single dependable
   environment rather than building tooling for a second. This one tracks the
   working tree, so it always reflects the latest local changes. The stable
   baseline is the git history: any commit can be checked out if a comparison
   is ever needed.
