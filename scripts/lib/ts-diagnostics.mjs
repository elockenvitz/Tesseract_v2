/**
 * Telling a NEW TypeScript diagnostic from one we already owe.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * `typecheck-cards.mjs` holds an aggregate ceiling: repo-wide errors must not
 * rise above a number. That ratchet is worth keeping and this module does not
 * replace it. But an aggregate is blind in the one direction that matters.
 *
 * On 2026-12-02, PR #398 left two dangling references behind:
 *
 *     SimulationPage.tsx(1050,37): error TS2304: Cannot find name 'totalValue'.
 *     SimulationPage.tsx(3135,33): error TS2304: Cannot find name 'totalValue'.
 *
 * Both `simulations` insert paths threw a ReferenceError before the insert was
 * issued. `tsc` reported both on every single run for six days, the required
 * check stayed green, and the build shipped to production -- because the total
 * was under the ceiling, and a total says nothing about what is in it. Fix
 * three unrelated errors and you may introduce three new ones for free.
 *
 * So this module compares diagnostics by IDENTITY, not by count.
 *
 * ── What a fingerprint deliberately ignores ──────────────────────────────
 *
 * Line and column. A diagnostic's position moves whenever anything above it
 * in the file changes, so a position-keyed baseline would fail on every
 * unrelated edit and would be retrained into uselessness within a week.
 *
 * ── What it deliberately keeps ───────────────────────────────────────────
 *
 * The file, the TS code, and the message text. The message is where the
 * identifier lives: `Cannot find name 'totalValue'` and `Cannot find name
 * 'baseline'` are different debts and must not collapse into one. Stripping
 * identifiers to "normalize" would have hidden exactly the defect that
 * prompted this.
 *
 * ── Counts, not sets ─────────────────────────────────────────────────────
 *
 * Each fingerprint carries how many times it occurs. Two identical
 * diagnostics in one file are a real possibility -- the two TS2304s above
 * differed only in position -- so a set would let the second one in free.
 */

/**
 * TypeScript codes that mean "this will throw at runtime", as opposed to
 * "this type is wider than it should be".
 *
 * These may NEVER enter the baseline. The repo carries 8000-odd nullability
 * and `any` diagnostics that are genuine debt and will take months to pay
 * down; it must not be possible to add a new unbound identifier to that pile
 * and call it debt. `accept` refuses them and `check` fails on them even when
 * a baseline entry claims to permit them.
 *
 * Kept deliberately short. Every code here must be one where the program is
 * already broken, not merely under-typed:
 *
 *   TS2304  Cannot find name 'x'                      -- the #398 defect
 *   TS2552  Cannot find name 'x'. Did you mean 'y'?   -- same, with a hint
 *   TS2448  Block-scoped variable 'x' used before its declaration
 *   TS2454  Variable 'x' is used before being assigned
 *   TS2663  Cannot find name 'x'. Did you mean the instance member 'this.x'?
 *   TS2693  'x' only refers to a type, but is being used as a value here
 */
export const RUNTIME_CRITICAL_CODES = Object.freeze([
  'TS2304', 'TS2552', 'TS2448', 'TS2454', 'TS2663', 'TS2693',
])

export function isRuntimeCritical(code) {
  return RUNTIME_CRITICAL_CODES.includes(code)
}

/**
 * One line of `tsc --noEmit` output, parsed.
 *
 * Shape: `path/to/file.ts(LINE,COL): error TSxxxx: message`
 *
 * Returns null for anything that is not a diagnostic line -- tsc interleaves
 * blank lines, continuation lines of multi-line messages, and summary text,
 * and treating those as diagnostics would inflate every count.
 */
export function parseDiagnosticLine(line) {
  const m = /^(.+?)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s*(.*)$/.exec(line.trim())
  if (!m) return null
  return {
    file: normalizePath(m[1]),
    line: Number(m[2]),
    column: Number(m[3]),
    code: m[4],
    message: m[5].trim(),
  }
}

/** Windows and POSIX separators must produce the same fingerprint. */
export function normalizePath(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '')
}

/**
 * An ABSOLUTE path inside a message, rewritten to repo-relative.
 *
 * ── Why this is needed, and how it was found ─────────────────────────────
 *
 * Some TypeScript messages embed the resolved module path, absolute:
 *
 *   Namespace '"/home/runner/work/Tesseract_v2/Tesseract_v2/src/lib/chartData"'
 *     has no exported member 'ChartEvent'.
 *
 * The same diagnostic on this laptop reads `'"C:/dev/_wt-cta/src/lib/
 * chartData"'`. Same defect, same file, same code -- different message, so a
 * different fingerprint.
 *
 * The first CI run of `guard:types:new` failed on exactly this: three TS2694
 * reported as THREE NEW and three paid down, with the total unchanged at
 * 8418. The totals matching is the tell. Without this, a baseline is bound to
 * the machine that captured it, and not only across operating systems -- every
 * git worktree has a different absolute path, so the guard would have failed
 * in each of the thirty worktrees in this repo.
 *
 * ── Why this narrowing is safe when stripping identifiers would not be ───
 *
 * The header above warns against "normalizing" messages, because
 * `Cannot find name 'totalValue'` and `Cannot find name 'baseline'` are
 * different debts. That warning is about IDENTIFIERS, which carry the
 * substance of a diagnostic.
 *
 * A path prefix carries none. `/home/runner/work/...` and `C:/dev/...` say
 * where the checkout happens to live, which is not a property of the code.
 * The rewrite keeps the whole repo-relative path -- `src/lib/chartData`
 * survives in full, so two different modules still fingerprint differently --
 * and discards only the part above the repository root.
 *
 * Conservative by construction: it only fires when the path contains a known
 * top-level directory of this repo. A path it cannot anchor is left exactly
 * as tsc printed it, rather than guessed at.
 */
/*
 * The anchor must be a COMPLETE path segment. Without the negative lookahead
 * this matched the `node_modules` prefix of `node_modules_elsewhere` and
 * rewrote `/usr/lib/node_modules_elsewhere/thing` to
 * `node_modules_elsewhere/thing` -- inventing a repo-relative path out of
 * one that was never in the repo. Caught by its own test, which is the only
 * reason to write the negative cases.
 */
const ABSOLUTE_PATH_IN_MESSAGE =
  /(?:[A-Za-z]:)?[\\/](?:[^\s"'`]*?[\\/])?((?:src|scripts|supabase|node_modules)(?![A-Za-z0-9_.-])(?:[\\/][^\s"'`\\/]+)*)/g

export function normalizeMessagePaths(message) {
  return message.replace(ABSOLUTE_PATH_IN_MESSAGE, (_match, relative) =>
    relative.replace(/\\/g, '/'),
  )
}

/**
 * Identity of a diagnostic: file, code, message. Never position.
 *
 * The separator is a character that cannot occur in a path or a TS code, so a
 * message containing it cannot forge a different file's fingerprint.
 */
export function fingerprint(d) {
  return `${d.file}\u0000${d.code}\u0000${collapseWhitespace(
    normalizeMessagePaths(d.message),
  )}`
}

function collapseWhitespace(s) {
  return s.replace(/\s+/g, ' ').trim()
}

export function parseDiagnostics(stdout) {
  const out = []
  for (const line of String(stdout).split(/\r?\n/)) {
    const d = parseDiagnosticLine(line)
    if (d) out.push(d)
  }
  return out
}

/** `{ fingerprint: count }`, which is what a baseline file stores. */
export function tally(diagnostics) {
  const counts = Object.create(null)
  for (const d of diagnostics) {
    const fp = fingerprint(d)
    counts[fp] = (counts[fp] || 0) + 1
  }
  return counts
}

function fileOf(fp) {
  return fp.split('\u0000')[0]
}

function codeOf(fp) {
  return fp.split('\u0000')[1]
}

/** The part of a fingerprint that survives a file move: code + message. */
function bodyOf(fp) {
  const parts = fp.split('\u0000')
  return `${parts[1]}\u0000${parts[2]}`
}

/**
 * Compare the current run against the baseline.
 *
 * Verdict:
 *   added      fingerprints absent from the baseline, or present with a
 *              HIGHER count than the baseline allows
 *   removed    baseline fingerprints no longer occurring -- debt paid
 *   moves      a file rename, recognised rather than reported as 100 new
 *              errors (see below)
 *   critical   runtime-critical diagnostics present now, baseline or not
 *
 * ── Why moves get special treatment ──────────────────────────────────────
 *
 * Renaming a file changes the `file` component of every fingerprint in it, so
 * a rename would otherwise read as "every diagnostic in this file is new" and
 * block the rename until someone regenerated the baseline. Regenerating a
 * baseline to land a rename is exactly how a baseline stops being evidence.
 *
 * So: when the multiset of code+message bodies ADDED under one path is
 * identical to the multiset REMOVED under exactly one other path, that is a
 * move. The diagnostics are the same diagnostics; only their address changed.
 * Nothing is forgiven -- the same debts are still owed, under the new name --
 * and if even one body differs it is not a move and the difference is
 * reported as added.
 */
export function compareToBaseline(current, baseline) {
  const currentCounts = tally(current)
  const base = { ...(baseline || {}) }

  const added = []
  const removed = []

  for (const [fp, count] of Object.entries(currentCounts)) {
    const allowed = base[fp] || 0
    if (count > allowed) {
      // Report the surplus, not the whole fingerprint: two occurrences where
      // one is permitted is ONE new diagnostic, not two.
      for (let i = 0; i < count - allowed; i += 1) added.push(fp)
    }
  }

  for (const [fp, allowed] of Object.entries(base)) {
    const now = currentCounts[fp] || 0
    if (now < allowed) {
      for (let i = 0; i < allowed - now; i += 1) removed.push(fp)
    }
  }

  const moves = detectMoves(added, removed)
  const movedAdded = new Set()
  const movedRemoved = new Set()
  for (const mv of moves) {
    for (const fp of mv.addedFingerprints) movedAdded.add(fp)
    for (const fp of mv.removedFingerprints) movedRemoved.add(fp)
  }

  const genuinelyAdded = added.filter(fp => !movedAdded.has(fp))
  const genuinelyRemoved = removed.filter(fp => !movedRemoved.has(fp))

  // Runtime-critical is judged on what is in the code NOW, independent of the
  // baseline. A baseline entry cannot license a ReferenceError.
  const critical = current.filter(d => isRuntimeCritical(d.code))

  return {
    added: genuinelyAdded,
    removed: genuinelyRemoved,
    moves,
    critical,
    currentTotal: current.length,
    baselineTotal: Object.values(base).reduce((s, n) => s + n, 0),
  }
}

function detectMoves(added, removed) {
  const addedByFile = groupBy(added, fileOf)
  const removedByFile = groupBy(removed, fileOf)
  const moves = []

  for (const [toFile, addedFps] of Object.entries(addedByFile)) {
    const addedBodies = addedFps.map(bodyOf).sort()

    // Exactly one candidate source, or it is not an unambiguous move.
    const candidates = Object.entries(removedByFile).filter(([fromFile, removedFps]) => {
      if (fromFile === toFile) return false
      const removedBodies = removedFps.map(bodyOf).sort()
      return sameMultiset(addedBodies, removedBodies)
    })

    if (candidates.length === 1) {
      const [fromFile, removedFps] = candidates[0]
      moves.push({
        from: fromFile,
        to: toFile,
        count: addedFps.length,
        addedFingerprints: addedFps,
        removedFingerprints: removedFps,
      })
      delete removedByFile[fromFile]
    }
  }

  return moves
}

function groupBy(items, keyOf) {
  const out = Object.create(null)
  for (const it of items) {
    const k = keyOf(it)
    ;(out[k] = out[k] || []).push(it)
  }
  return out
}

function sameMultiset(a, b) {
  if (a.length !== b.length || a.length === 0) return false
  return a.every((v, i) => v === b[i])
}

/**
 * Human-readable form of a fingerprint, for the failure report.
 *
 * A guard that fails without naming what it caught sends someone to re-run
 * `tsc` by hand and read 8000 lines.
 */
export function describeFingerprint(fp) {
  const [file, code, message] = fp.split('\u0000')
  return `${file}: ${code}: ${message}`
}

/**
 * Human-readable form of a DIAGNOSTIC OBJECT, for the failure report.
 *
 * Two different shapes live in a verdict and they are easy to confuse:
 *
 *   verdict.added     fingerprint STRINGS  -> describeFingerprint
 *   verdict.critical  diagnostic OBJECTS   -> describeDiagnostic
 *
 * `critical` is built by filtering `current`, so it keeps line and column;
 * `added` is a set difference over fingerprints, which deliberately drop them
 * so a diagnostic moving down a file is not reported as new.
 *
 * This function exists because that distinction was got wrong: the Edge runner
 * called describeFingerprint on a critical ENTRY, and `fp.split is not a
 * function` took the whole gate down with a TypeError the first time a
 * runtime-critical diagnostic actually appeared. The gate had been proven
 * non-vacuous for added and removed, and the critical branch had never once
 * executed. A reporting path that only runs on failure is exactly the path
 * that gets shipped broken.
 */
export function describeDiagnostic(d) {
  const where = d.line != null && d.column != null ? `(${d.line},${d.column})` : ''
  return `${d.file}${where}: ${d.code}: ${d.message}`
}

/**
 * Does this run's verdict mean failure?
 *
 * Separated from the reporting so it can be tested on its own, and so there
 * is ONE definition of failure rather than a condition repeated at each
 * print site.
 */
export function isFailure(verdict) {
  return verdict.added.length > 0 || verdict.critical.length > 0
}

/**
 * The baseline with paid-down debt pruned and moves re-addressed.
 *
 * Used by `accept`. Takes the CURRENT tally as the new baseline, which is the
 * only honest answer -- but refuses to write runtime-critical entries, so
 * `accept` cannot be used to launder a ReferenceError into the backlog.
 */
export function nextBaseline(current) {
  const counts = tally(current)
  const out = Object.create(null)
  const refused = []
  for (const [fp, count] of Object.entries(counts)) {
    if (isRuntimeCritical(codeOf(fp))) {
      /*
       * Fingerprint AND count, because they differ, and the difference is the
       * whole reason this module counts at all.
       *
       * The two #398 diagnostics share ONE fingerprint -- same file, same
       * code, same message, different line -- so a refusal list of bare
       * fingerprints reports "1" where two occurrences exist. CI caught the
       * first version of this understating exactly that, which is the same
       * class of mistake the module exists to prevent: a count that is not
       * the count of the thing it claims to be counting.
       */
      refused.push({ fingerprint: fp, count })
      continue
    }
    out[fp] = count
  }
  return {
    baseline: sortKeys(out),
    refused,
    /** Distinct fingerprints refused. */
    refusedFingerprints: refused.length,
    /** Actual diagnostics refused -- the number a human cares about. */
    refusedOccurrences: refused.reduce((s, r) => s + r.count, 0),
  }
}

/** Stable key order, so a regenerated baseline produces a readable diff. */
function sortKeys(obj) {
  const out = Object.create(null)
  for (const k of Object.keys(obj).sort()) out[k] = obj[k]
  return out
}
