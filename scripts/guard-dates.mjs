#!/usr/bin/env node
/**
 * Run the unit suite with the clock moved forward, and require it to pass.
 *
 * ── Why this gate exists ──────────────────────────────────────────────────
 *
 * On 2026-12-09 at 00:00 UTC two tests went red at the same moment and
 * blocked every open pull request. Nothing had been pushed. Both depended on
 * the gap between a fixture date and the real wall clock:
 *
 *   - `scenario-year-range.test.tsx` pinned `now` in its fixture while the
 *     component fell through to `Date.now()`. It passed for 45 days.
 *   - `contextual-workspace.test.tsx` used a literal `2026-11-09` against
 *     copy that changes wording at 30 days. It passed for 29 days.
 *
 * ── Why it is not a source lint ───────────────────────────────────────────
 *
 * The obvious gate is a regex for date literals in test files. It does not
 * work, for two reasons.
 *
 * A date literal is only a bomb in relation to a threshold somewhere else --
 * 45 days in `fitsTheLabel`, 30 days in `waitingFor` -- and no regex over the
 * test file can see that relationship. It would have to flag every literal,
 * which means flagging the legitimate historical fixtures too, and rewriting
 * those was explicitly out of scope.
 *
 * This codebase also has a documented history of gates that read source text
 * instead of behaviour and passed while the subject was broken. So this one
 * asserts the property directly: MOVE THE CLOCK AND RE-RUN. A test that
 * controls its own time is unaffected. A test that depends on real time
 * passing fails as soon as time passes, which is the whole definition.
 *
 * ── What it found on its first run ────────────────────────────────────────
 *
 * `today-history-not-truncated.test.ts` -- a third bomb, not yet fired. Its
 * fixture generated `2026-01-NN` rows while the hook filters by
 * `HISTORY_DAYS` relative to now, so past a certain date every fixture row
 * fell outside the window and the assertion saw `[]` instead of 14.
 *
 * ── Scope, stated honestly ────────────────────────────────────────────────
 *
 * The shim lives in `src/test/setup.ts`, which the `unit` project loads and
 * the `unit-node` project does not (`setupFiles: []` for that project). Both
 * fired bombs and the latent one were in `unit`. Extending the same shim to
 * `unit-node` is a follow-up, and until it happens this gate does not speak
 * for that project.
 *
 * Only the no-argument forms of `Date` shift. `new Date('2026-11-09')` keeps
 * meaning that date.
 */
import { spawnSync } from 'node:child_process'

/*
 * Two offsets, not one.
 *
 * 400 days clears any annual threshold and is the broad sweep. 31 days is
 * deliberately just past the 30-day copy boundary in `waitingFor`, because a
 * single large offset can jump clean over a narrow window and land somewhere
 * that passes again -- which is exactly how the first bomb stayed invisible
 * for 45 days.
 */
const OFFSETS = [31, 400]

let failed = false

for (const days of OFFSETS) {
  console.log(`\n=== unit suite at +${days} days ===`)
  const run = spawnSync(
    process.execPath,
    ['node_modules/vitest/vitest.mjs', 'run', '--project', 'unit'],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        TEST_CLOCK_OFFSET_DAYS: String(days),
        // The suite does not reach a real Supabase; these only satisfy the
        // module-load assertion in `src/lib/supabase.ts`. Placeholders, not
        // credentials.
        VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL ?? 'http://127.0.0.1:54321',
        VITE_SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY ?? 'placeholder-not-a-real-key',
      },
    },
  )

  if (run.status !== 0) {
    failed = true
    console.error(`\nFAIL: the suite does not survive +${days} days.`)
  }
}

if (failed) {
  console.error(`
A test that passes today and fails at a future date is a test that will red
every open pull request at midnight, with nothing pushed. That has already
happened once here.

Fix the FIXTURE, not this gate. Express fixture dates as ages against ONE
clock reading taken at module scope:

    const CLOCK = Date.now()
    const daysAgo = (n) => new Date(CLOCK - n * 86_400_000).toISOString()

One reading, not a Date.now() per call site: two readings milliseconds apart
can straddle a day boundary and produce a race that only ever reds CI.

If the component rather than the fixture reads the wall clock, inject the
clock and make the parameter REQUIRED. An optional \`now\` with a
\`Date.now()\` default is how the first of these bombs survived: the fixture
passed a value the component then ignored.
`)
  process.exit(1)
}

console.log(`\nPASS: the unit suite survives +${OFFSETS.join(' and +')} days.`)
console.log('      Scope: the `unit` project only. `unit-node` loads no setup file.')
