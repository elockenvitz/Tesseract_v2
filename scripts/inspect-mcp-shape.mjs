/**
 * Report the SHAPE of every .mcp.json, never a value.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * On 2026-11-28 a `cat .mcp.json` put the account-wide Supabase management
 * token into a transcript, and the token had to be rotated. The lesson
 * recorded from it is that a secret READ is a secret DISCLOSED, because the
 * transcript is stored, summarised and pasted.
 *
 * So when the config has to change, it gets inspected by something that
 * cannot emit a value even by accident. This script prints:
 *
 *   - which servers exist, by name
 *   - each server's `command` and `args` (args are not secret here: they
 *     carry `--read-only` and `--project-ref`, which is what we need to see)
 *   - each server's env KEY NAMES, and for each key a classification of the
 *     value: "placeholder" for ${VAR} form, "literal" otherwise, plus its
 *     length. Never the value.
 *
 * The length is deliberate and bounded information: it distinguishes "empty
 * string" from "something is there" when diagnosing a config, and it cannot
 * reconstruct a token.
 *
 * ── The placeholder question is the point ────────────────────────────────
 *
 * CLAUDE.md prefers `${VAR}` to a literal, because a config holding a
 * placeholder can be read and diffed safely while one holding a literal
 * cannot. Before writing anything to this file we need to know which form
 * is in use, because a rewrite that assumes the wrong one either destroys
 * the credential or hard-codes it.
 */
import { readFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'

function worktreeRoots() {
  try {
    const out = execFileSync('git', ['worktree', 'list', '--porcelain'], {
      encoding: 'utf8',
    })
    return out
      .split('\n')
      .filter(l => l.startsWith('worktree '))
      .map(l => l.slice('worktree '.length).trim())
      .filter(Boolean)
  } catch {
    return [process.cwd()]
  }
}

function classify(value) {
  if (typeof value !== 'string') return `${typeof value}`
  if (/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(value)) return 'placeholder'
  if (value.length === 0) return 'empty'
  return 'literal'
}

let found = 0
for (const root of worktreeRoots()) {
  const file = path.join(root, '.mcp.json')
  if (!existsSync(file)) {
    console.log(`${file}\n  (absent)`)
    continue
  }
  found++
  console.log(file)

  let parsed
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    // Deliberately does NOT print the exception, which can quote file content.
    console.log(`  PARSE ERROR: ${e.constructor.name} (message withheld: it can quote file content)`)
    continue
  }

  const servers = parsed?.mcpServers ?? {}
  console.log(`  top-level keys: ${Object.keys(parsed).join(', ') || '(none)'}`)
  for (const [name, srv] of Object.entries(servers)) {
    const args = Array.isArray(srv?.args) ? srv.args : []
    console.log(`  server "${name}"`)
    console.log(`    command: ${srv?.command ?? '(none)'}`)
    console.log(`    args: ${JSON.stringify(args)}`)
    const env = srv?.env ?? {}
    const keys = Object.keys(env)
    if (keys.length === 0) {
      console.log('    env: (none)')
    } else {
      for (const k of keys) {
        console.log(`    env.${k}: ${classify(env[k])}, length ${String(env[k] ?? '').length}`)
      }
    }
    for (const extra of Object.keys(srv ?? {})) {
      if (!['command', 'args', 'env'].includes(extra)) {
        console.log(`    (also has key "${extra}": ${classify(srv[extra])})`)
      }
    }
  }
}

console.log(`\n${found} config file(s) present.`)
console.log('No value was printed. Only names, args, classifications and lengths.')
