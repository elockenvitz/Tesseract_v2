/**
 * A unit test may not reach the network, and therefore may not reach
 * production.
 *
 * ── Why this exists, with the measurement ───────────────────────────────
 *
 * There is one Supabase project and it is live. `src/lib/supabase.ts` reads
 * `VITE_SUPABASE_URL` from the environment, and `src/test/setup.ts` did not
 * intercept anything, so a test that reached a real client -- directly, or
 * through a component whose module mock was incomplete -- sent a real request
 * to production under whatever key the environment held.
 *
 * That is not hypothetical. Production's gateway log for 2026-12-09 23:05 to
 * 2026-12-10 16:28 holds 38 requests of exactly one shape:
 *
 *   GET /rest/v1/assets?select=id,symbol,company_name&id=in.(a1)  ->  400
 *   user-agent: node        client: supabase-js-web/2.56.1
 *   key: publishable        origin: AWS us-east-2
 *
 * `a1` is a FIXTURE id. It appears in 101 test files in this repository and
 * nowhere in application source, no production table holds it, and
 * `notifications.context_id` is typed `uuid` so it cannot. A Node process --
 * not a browser, and making no other kind of request -- was driving the mobile
 * dashboard's asset-name lookup against production with test data.
 *
 * Reads are the mild case. The same gap admits a test that INSERTS, and this
 * repository has suites that write holdings, trades and price rows.
 *
 * ── Why a thrown error and not a silent stub ────────────────────────────
 *
 * A stub that returns an empty result makes a test pass while proving nothing,
 * which is the defect class CLAUDE.md names: a check that cannot observe its
 * own failure. Throwing names the file and the URL, so the fix is to mock the
 * module the test actually depends on.
 *
 * ── Scope, stated honestly ──────────────────────────────────────────────
 *
 * This installs in the `unit` project, which is the one with `setupFiles`.
 * `unit-node` runs with `setupFiles: []` by design, so it is NOT covered here;
 * those suites read source and assert on it. Opt out for a single run with
 * `VITEST_ALLOW_NETWORK=1`, which exists so that a deliberate integration
 * suite stays possible rather than being worked around by deleting this.
 */

/** Set to `1` to permit real requests for one run. */
export const ALLOW_NETWORK_VAR = 'VITEST_ALLOW_NETWORK'

/** Hosts a test may always reach, because they leave the machine. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

export function isLocalUrl(url: string): boolean {
  // A relative URL cannot leave the machine under jsdom, whose default origin
  // is localhost. Treating it as local keeps `fetch('/api/x')` in a component
  // from failing for the wrong reason.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) return true
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'data:' || parsed.protocol === 'blob:') return true
    const host = parsed.hostname
    return (
      LOCAL_HOSTS.has(host) ||
      host.endsWith('.localhost') ||
      host.endsWith('.test')
    )
  } catch {
    // An unparseable URL is not a host this can clear.
    return false
  }
}

/** The message a blocked request fails with. Exported so a test can assert it. */
export function blockedMessage(method: string, url: string): string {
  return [
    `Blocked a real network request from a unit test:`,
    `  ${method.toUpperCase()} ${url}`,
    ``,
    `There is one Supabase project and it is production. Mock the module this`,
    `test depends on -- vi.mock('../../lib/supabase', ...) -- rather than`,
    `letting a real client through.`,
    ``,
    `Production's log holds 38 requests for the fixture id "a1" that arrived`,
    `this way. See src/test/no-network.ts.`,
    ``,
    `If a request is genuinely intended, run with ${ALLOW_NETWORK_VAR}=1.`,
  ].join('\n')
}

interface Installable {
  fetch?: unknown
  XMLHttpRequest?: { prototype: { open?: unknown } }
}

/**
 * Replace `fetch` and `XMLHttpRequest.prototype.open` with versions that
 * refuse a non-local URL.
 *
 * Takes its global as an argument so the installer itself is testable without
 * breaking the runner's own network access.
 */
export function installNoNetwork(
  globalObject: Installable,
  getEnv: (name: string) => string | undefined = (n) => process.env[n],
): { installed: boolean } {
  if (getEnv(ALLOW_NETWORK_VAR) === '1') return { installed: false }

  const realFetch = globalObject.fetch

  globalObject.fetch = ((input: unknown, init?: { method?: string }) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : String((input as { url?: unknown })?.url ?? input)

    if (isLocalUrl(url)) {
      if (typeof realFetch === 'function') {
        return (realFetch as (i: unknown, x?: unknown) => unknown)(input, init)
      }
      return Promise.reject(new Error(`No fetch implementation for ${url}`))
    }

    throw new Error(blockedMessage(init?.method ?? 'GET', url))
  }) as unknown

  const xhr = globalObject.XMLHttpRequest
  if (xhr && typeof xhr.prototype.open === 'function') {
    const realOpen = xhr.prototype.open as (
      this: unknown,
      method: string,
      url: string,
      ...rest: unknown[]
    ) => void

    xhr.prototype.open = function patchedOpen(
      this: unknown,
      method: string,
      url: string,
      ...rest: unknown[]
    ) {
      if (!isLocalUrl(String(url))) throw new Error(blockedMessage(method, String(url)))
      return realOpen.call(this, method, url, ...rest)
    }
  }

  return { installed: true }
}
