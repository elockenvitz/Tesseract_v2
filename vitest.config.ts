import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { playwright } from '@vitest/browser-playwright';
import { readdirSync, readFileSync, statSync } from 'node:fs';
const dirname = typeof __dirname !== 'undefined' ? __dirname : path.dirname(fileURLToPath(import.meta.url));

/*
 * ── Why the unit tests run in two projects ────────────────────────────────
 *
 * Every unit file used to get `environment: 'jsdom'`, `css: true` and a
 * setup file that imports `@testing-library/react` and `jest-dom`. Most of
 * them never touch a DOM: they read source text and assert on it.
 *
 * Measured on a 40-file sample of those source-reading tests:
 *
 *   jsdom + setup : 23.6s wall   (setup 35.5s, environment 172s cumulative)
 *   node, no setup:  6.7s wall   (setup 0ms,   environment 12ms)
 *
 * Same 40 files, same 709 assertions, all passing either way. The cost was
 * never the testing — `tests` was 1.2s of it — it was building a DOM and
 * loading a React testing stack 577 times over.
 *
 * ── The split is computed, not listed ─────────────────────────────────────
 *
 * A hand-maintained list of "these files need a DOM" is exactly the kind of
 * thing that goes stale silently, which is the defect class `unit-guard.mjs`
 * exists to catch. So the classification is recomputed from the working tree
 * on every run: a file needs jsdom if it mentions one.
 *
 * Misclassification is safe in both directions, which is what makes a
 * heuristic acceptable here. A DOM test wrongly sent to node fails LOUDLY
 * (`document is not defined`) rather than silently passing; a node test left
 * in jsdom is merely slow. There is no quiet-wrong outcome.
 */
/* `sessionStorage` belongs here for the same reason `localStorage` does: a
   test touching either needs jsdom, and routing it to the node project gives
   it a ReferenceError rather than a store. */
const DOM_HINT = /@testing-library|\brender\(|document\.|window\.|screen\.|HTMLElement|localStorage|sessionStorage/;

/*
 * Files that need a DOM without ever saying so.
 *
 * The scan reads the test file, not the modules it imports, so a test whose
 * SUBJECT touches `window`, `sessionStorage` or `Storage` looks pure. These
 * six are those — found by running the split and reading the failures, not
 * by guessing.
 *
 * A list like this is usually a liability. It is safe here because being
 * wrong is loud: a DOM test placed in the node project dies with
 * `ReferenceError: window is not defined` on the first run, naming itself.
 * It cannot decay into a silent pass, so the worst a stale entry costs is
 * one red run and a one-line edit.
 *
 * ── One counter-example, found the hard way ──────────────────────────────
 *
 * That "loud" claim has an exception, and `desktop-research.test.ts` was it.
 * Its subject is `openResearch`, which OPENS with
 * `if (typeof window === 'undefined') return false` -- a guard that exists so
 * a surface does not break when rendered without a DOM. Under the node
 * project that guard turned "there is no DOM here" into "the request was
 * refused", so the suite neither crashed nor passed: it sat red on an
 * assertion about behaviour it could not reach, and stayed there.
 *
 * So the rule is narrower than it reads: a module that GUARDS on `window`
 * instead of touching it degrades quietly, and the misclassification shows up
 * as a confusing failure rather than a self-naming one.
 */
const NEEDS_DOM_DESPITE_NO_HINT = [
  'src/lib/asset-work/__tests__/requirement-drafts.test.ts',
  'src/lib/desktop-ideas/desktop-ideas.test.ts',
  'src/lib/desktop-research/desktop-research.test.ts',
  'src/lib/mobile/__tests__/feed-backgrounded.test.ts',
  'src/lib/mobile/__tests__/feed-position-teardown.test.ts',
  'src/lib/mobile/__tests__/feed-session-scope.test.ts',
  'src/lib/today/__tests__/create-actions.test.ts',
];

function collectTests(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) collectTests(full, acc);
    else if (/\.test\.tsx?$/.test(name)) acc.push(full);
  }
  return acc;
}

const SRC = path.join(dirname, 'src');
/** Files with no DOM reference, as paths relative to the root, POSIX-style. */
const NODE_TESTS = collectTests(SRC)
  .filter((f) => !DOM_HINT.test(readFileSync(f, 'utf8')))
  .map((f) => path.relative(dirname, f).split(path.sep).join('/'))
  .filter((rel) => !NEEDS_DOM_DESPITE_NO_HINT.includes(rel));

/**
 * Node-environment tests for build/safety tooling, which lives outside `src`
 * and so is invisible to `collectTests`. Without this the suites exist and are
 * never collected -- a test the runner ignores is decoration, which is the
 * exact defect class this repo's standing rules name.
 */
const TOOLING_TESTS = [
  'scripts/__tests__/**/*.test.mjs',
  /* Staging tooling keeps its tests beside the scripts they cover, so this
     needs its own entry: the pattern above is anchored at `scripts/__tests__`
     and does not reach `scripts/staging/__tests__`. Added when
     org-allowlist.test.mjs reported "No test files found" -- the guard it
     covers bypasses RLS, so a suite the runner ignores would have been the
     worst possible place for this defect class to recur. */
  'scripts/staging/__tests__/**/*.test.mjs',
  /* Logo acquisition. Same anchoring problem a third time: the pattern above
     reaches `scripts/staging`, not `scripts/logos`. The parser these tests
     cover failed silently on all 25 securities because it knew one response
     shape, so an unrun suite is exactly the wrong outcome here. */
  'scripts/logos/__tests__/**/*.test.mjs',
  /* Edge Function shared modules. Same reasoning again: `supabase/functions`
     is outside `src`, so the `unit` project's `src/**` glob cannot see it,
     and without this entry the suite would report "No test files found" and
     exit 1 -- which reads like a tooling fault rather than an ungated
     directory. The research-vocabulary drift gate lives here, and a gate the
     runner never loads is the worst kind: it looks like coverage. */
  'supabase/functions/**/__tests__/**/*.test.ts',
];

// More info at: https://storybook.js.org/docs/next/writing-tests/integrations/vitest-addon
export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    css: true,
    /*
     * ── A worker cap, because the flake was memory and not the tests ──────
     *
     * `guard:unit` has been intermittently red on the same few files for a
     * week, always "Test timed out in 5000ms", always files whose cases pass
     * in about a second when run on their own.
     *
     * MEASURED on this machine: 16 cores, 14.9 GB of RAM, 3.9 GB of it free
     * with nothing but the editor running. Unset, vitest starts one worker
     * per core, so a full run opens about sixteen jsdom environments at once
     * and the box goes to swap. The victims are always the heaviest mounts --
     * `outcomes-detail-mobile` and `outcomes-mobile-home` render a whole page
     * through a dozen providers -- and a one-second render under GC thrash
     * crosses five seconds without anything being wrong with the test.
     *
     * Eight, not one: the suite is 642 files and serialising it would make
     * the gate too slow to run, which is its own way of losing a check.
     *
     * This cannot mask a real failure. A timeout is reported, never
     * swallowed, and no assertion, timeout value or subject is touched -- the
     * only thing that changes is how many environments share the machine. It
     * does not bind on CI, where the runner has fewer cores than this cap.
     */
    maxWorkers: 8,
    /*
     * ── Why the test run supplies its own Supabase env ────────────────────
     *
     * MEASURED on 2026-12-11: a full local `--project unit` run is 5,873 tests
     * passed and 44 FILES that never load, every one of them on
     * `Missing Supabase environment variables` thrown at import of
     * `src/lib/supabase.ts`. CI does not see those 44, because
     * `.github/workflows/ci.yml` sets `VITE_SUPABASE_URL` and
     * `VITE_SUPABASE_ANON_KEY` to `ci-placeholder` values on every test job.
     *
     * So the local suite was quietly a different suite from the gating one --
     * 44 files' worth of assertions that could only ever be checked by pushing.
     * The same placeholders here close that gap.
     *
     * Deliberately the SAME placeholder host CI uses, and deliberately forced
     * rather than defaulted. A developer with a real `.env` has it pointing at
     * production, because production is the only Supabase project there is; a
     * test run must not inherit that. The one escape is
     * `VITEST_ALLOW_NETWORK=1`, which is the same single opt-out that
     * `src/test/no-network.ts` reads, so a deliberate integration run turns
     * both off together and nothing else can turn either off alone.
     *
     * Safe because of that guard, not on its own: `ci-placeholder.supabase.co`
     * is not a local host, so a test that actually reaches a client is blocked
     * with a named error rather than resolving DNS for a hostname that does
     * not exist. Before the guard, this change would have pointed 44 newly
     * loading files at the open internet.
     */
    env:
      process.env.VITEST_ALLOW_NETWORK === '1'
        ? {}
        : {
            VITE_SUPABASE_URL: 'https://ci-placeholder.supabase.co',
            VITE_SUPABASE_ANON_KEY: 'ci-placeholder-anon-key',
          },
    projects: [
      // Unit tests that need a DOM.
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.{ts,tsx}'],
          // Everything the node project takes, this one leaves.
          exclude: NODE_TESTS,
          environment: 'jsdom',
        }
      },
      // Unit tests that only read source and assert on it. Same assertions,
      // no DOM and no React testing stack — see the note above.
      {
        extends: true,
        test: {
          name: 'unit-node',
          include: [...NODE_TESTS, ...TOOLING_TESTS],
          environment: 'node',
          setupFiles: [],
          css: false,
        }
      },
      // Storybook tests
      {
        extends: true,
        plugins: [
        // The plugin will run tests for the stories defined in your Storybook config
        // See options at: https://storybook.js.org/docs/next/writing-tests/integrations/vitest-addon#storybooktest
        storybookTest({
          configDir: path.join(dirname, '.storybook')
        })],
        test: {
          name: 'storybook',
          browser: {
            enabled: true,
            headless: true,
            provider: playwright({}),
            instances: [{
              browser: 'chromium'
            }]
          },
          setupFiles: ['.storybook/vitest.setup.ts']
        }
      }
    ]
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src')
    }
  }
});