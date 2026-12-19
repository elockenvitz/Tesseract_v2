#!/usr/bin/env node
/**
 * Acquire company logos ONCE, for a fixed public universe, into our own repo.
 *
 * ── Why this script exists at all ─────────────────────────────────────────
 *
 * The product must never ask the logo provider for a logo at the moment a
 * user opens a security: that request would carry the ticker, and the
 * sequence of such requests is the firm's investment interest. So the
 * browser only ever loads `/logos/<TICKER>.png` from our own origin, and
 * this script is what puts those files there.
 *
 * ── Why it uses the API and not the image CDN ─────────────────────────────
 *
 * The provider's fair-use terms permit self-hosting images obtained through
 * the API, and explicitly forbid building a local copy by downloading from
 * the image CDN. So this calls the brands API with the SECRET key, follows
 * the temporary download URL it returns, and stores the bytes. Doing it the
 * easy way -- curl img.logo.dev in a loop -- would breach the terms that
 * make this integration free and permitted in the first place.
 *
 * ── Credentials ───────────────────────────────────────────────────────────
 *
 * LOGODEV_SECRET_KEY is read from the environment and never printed, never
 * written to the manifest, and never passed as a command-line argument.
 *
 * Usage:
 *   LOGODEV_SECRET_KEY=sk_... node scripts/logos/fetch-logos.mjs --dry-run
 *   LOGODEV_SECRET_KEY=sk_... node scripts/logos/fetch-logos.mjs --apply
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const OUT_DIR = join(ROOT, 'public', 'logos')
const MANIFEST = join(ROOT, 'src', 'lib', 'logos', 'manifest.json')
const UNIVERSE = join(HERE, 'universe.json')

/**
 * Pull the image URL out of the API response.
 *
 * The first version of this checked `meta.url` and `meta.logo.url` and
 * nothing else, so a v2 response -- which nests under `data` -- produced
 * "no url in response" for all 25 securities while the HTTP call itself
 * succeeded. A parser that knows exactly one shape fails silently and
 * blames the data.
 *
 * So: try the documented shapes in order, then fall back to a bounded walk
 * for any `url`-ish key holding something that looks like an image. The walk
 * is depth-limited and ignores obvious non-images, because grabbing the
 * first string containing "http" would happily download a docs page.
 */
function extractLogoUrl(meta) {
  const direct = [
    meta?.data?.logo?.url,
    meta?.data?.url,
    meta?.logo?.url,
    meta?.url,
    meta?.data?.logo?.href,
    meta?.logo?.href,
  ]
  for (const c of direct) if (typeof c === 'string' && c.startsWith('http')) return c

  const seen = new Set()
  const walk = (node, depth) => {
    if (!node || depth > 4 || typeof node !== 'object' || seen.has(node)) return null
    seen.add(node)
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string' && /^https?:\/\//.test(v) && /url|href|src|download/i.test(k)) {
        /* Skip links that are plainly not the asset. */
        if (/docs?\.|\/docs\/|logo\.dev\/?$/.test(v)) continue
        return v
      }
    }
    for (const v of Object.values(node)) {
      if (v && typeof v === 'object') {
        const found = walk(v, depth + 1)
        if (found) return found
      }
    }
    return null
  }
  return walk(meta, 0)
}

/** Top-level shape of a response, for a diagnostic that leaks no values. */
function shapeOf(meta, depth = 0) {
  if (meta === null || typeof meta !== 'object') return typeof meta
  if (Array.isArray(meta)) return `[${meta.length}]`
  if (depth >= 2) return '{...}'
  return `{${Object.keys(meta).map(k => `${k}:${shapeOf(meta[k], depth + 1)}`).join(', ')}}`
}

/** PNG, JPEG, GIF, WEBP or SVG by magic bytes -- not by the server's word. */
function looksLikeImage(buf) {
  if (buf.length < 12) return false
  const hex = buf.subarray(0, 4).toString('hex')
  if (hex === '89504e47') return 'png'
  if (hex.startsWith('ffd8ff')) return 'jpg'
  if (hex === '47494638') return 'gif'
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp'
  const head = buf.subarray(0, 300).toString('utf8').trimStart()
  if (head.startsWith('<svg') || head.startsWith('<?xml')) return 'svg'
  return false
}

/**
 * Does the brand we got back look like the company we asked for?
 *
 * A WRONG DOMAIN IS THE DANGEROUS FAILURE, not a missing one. `universe.json`
 * is hand-authored, and a mistyped domain returns somebody else's logo with a
 * perfectly healthy 200. That puts another company's trademark on a security
 * in a buy-side product, and nothing downstream would ever flag it -- the
 * file is a valid PNG and the manifest is happy.
 *
 * So compare the brand name the API reports against the name we expected.
 * Deliberately loose: it only has to catch "we asked for Danaher and got
 * Dell", not spot every punctuation difference.
 */
function nameLooksRight(expected, returned) {
  if (!expected || !returned) return true // nothing to check against
  const norm = (v) => String(v).toUpperCase().replace(/[^A-Z0-9]/g, '')
  const e = norm(expected)
  const r = norm(returned)
  if (!e || !r) return true
  if (e.startsWith(r) || r.startsWith(e)) return true
  if (e.includes(r) || r.includes(e)) return true
  /* First significant word in common, e.g. "NVIDIA" vs "NVIDIA Corp". */
  const firstWord = (v) => String(v).toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean)[0] ?? ''
  return firstWord(expected) === firstWord(returned) && firstWord(expected).length >= 4
}

/** Turn an HTTP status into something a reader can act on. */
function classify(status) {
  if (status === 401 || status === 403) {
    return `AUTH (${status}) -- the secret key was rejected. Check it is the sk_ key from the dashboard and is still active.`
  }
  if (status === 429) {
    return `QUOTA (429) -- rate limit or monthly allowance reached. Wait and retry; do NOT enable paid overages.`
  }
  if (status === 402) {
    return `QUOTA (402) -- the plan's allowance is exhausted.`
  }
  if (status === 404) return `UNAVAILABLE (404) -- the provider has no logo for this domain.`
  return `HTTP ${status}`
}

const apply = process.argv.includes('--apply')
/*
 * `--only TICKER` acquires one security. Testing a parser fix by spending 25
 * of a 500k monthly allowance -- and 25 of the far smaller API credit -- is
 * how an allowance disappears into debugging.
 */
const onlyIdx = process.argv.indexOf('--only')
const only = onlyIdx !== -1 ? (process.argv[onlyIdx + 1] ?? '').toUpperCase() : null

/*
 * ── Spending is capped in REQUESTS, and the cap is the point ──────────────
 *
 * Each self-hosting request costs credits, and the allowance is finite and
 * not replaceable without paying. So the script counts what it is about to
 * spend and STOPS at the cap rather than discovering the limit by hitting
 * it. A 404 still costs: the budget counts requests ATTEMPTED, never
 * requests that happened to succeed.
 */
const CREDITS_PER_REQUEST = 2
const budgetIdx = process.argv.indexOf('--max-credits')
const maxCredits = budgetIdx !== -1 ? Number(process.argv[budgetIdx + 1]) : 400
if (!Number.isFinite(maxCredits) || maxCredits <= 0) {
  console.error('REFUSED: --max-credits must be a positive number.')
  process.exit(1)
}
const maxRequests = Math.floor(maxCredits / CREDITS_PER_REQUEST)

/* Re-fetching an image we already hold spends credits to get the same bytes. */
const force = process.argv.includes('--force')

/*
 * Pacing. The provider allows 100 requests a minute, and the first bulk run
 * hit HTTP 429 at roughly that count. A second a request keeps a long run
 * comfortably under the limit; the whole point of this script is that it runs
 * once, unattended, so finishing slowly beats stopping early.
 */
const paceIdx = process.argv.indexOf('--pace-ms')
const paceMs = paceIdx !== -1 ? Number(process.argv[paceIdx + 1]) : 1000
if (!Number.isFinite(paceMs) || paceMs < 0) {
  console.error('REFUSED: --pace-ms must be zero or a positive number.')
  process.exit(1)
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

/* Rebuild the manifest from disk and exit. Makes no API requests. */
const reconcileOnly = process.argv.includes('--reconcile')

/*
 * `--reconcile` repairs the manifest from what is on disk and stops. It
 * needs no key and spends nothing, because it talks to no one -- it exists
 * because a run that died on a rate limit left 99 paid-for images unlisted.
 */
if (reconcileOnly) {
  if (!existsSync(OUT_DIR)) {
    console.error('REFUSED: public/logos does not exist; there is nothing to reconcile.')
    process.exit(1)
  }
  const n = writeManifest()
  console.log(`Reconciled. The manifest now lists ${n} logos, read from public/logos.`)
  process.exit(0)
}

const key = process.env.LOGODEV_SECRET_KEY

function refuse(why) {
  console.error(`REFUSED: ${why}`)
  /* Record what was already downloaded before leaving. A run that stops on a
     rate limit must not strand the images it already paid for. */
  try {
    if (existsSync(OUT_DIR)) {
      const n = writeManifest()
      console.error(`Manifest saved with ${n} logos; nothing acquired so far is lost.`)
    }
  } catch (e) {
    console.error(`WARNING: could not save the manifest: ${e?.message ?? e}`)
  }
  process.exit(1)
}

if (!key) {
  refuse(
    'LOGODEV_SECRET_KEY is not set.\n' +
    '  Create a free Community account at https://www.logo.dev, copy the\n' +
    '  SECRET key (sk_...) from the dashboard, and pass it in the\n' +
    '  environment. Do not paste it into a file in this repository and do\n' +
    '  not pass it as a command-line argument.',
  )
}
/* A publishable key here would 401 after 25 requests and leave a half-built
   manifest. Fail on the shape instead, before spending anything. */
if (!key.startsWith('sk_')) {
  refuse(`expected a secret key beginning 'sk_', got one beginning '${key.slice(0, 3)}'.`)
}

/**
 * Rewrite the manifest from WHAT IS ACTUALLY ON DISK.
 *
 * Called after every successful download, and on every exit path including
 * the quota and auth refusals. The first version wrote it once, at the end,
 * after the loop -- so when the run hit HTTP 429 partway through and called
 * `refuse()`, the process exited BEFORE the write and 99 already-downloaded,
 * already-paid-for logos stayed invisible to the application. The images
 * were on disk the whole time; nothing listed them.
 *
 * Reading the directory rather than tracking a list in memory means the
 * manifest is correct even if the process dies between the download and the
 * write, and that a file deleted by hand disappears from the manifest on the
 * next run instead of becoming a broken image.
 */
function writeManifest() {
  const onDisk = readdirSync(OUT_DIR)
    .filter(f => f.toLowerCase().endsWith('.png'))
    .map(f => f.replace(/\.png$/i, ''))
    .filter(t => {
      /* Validate on the way in: a truncated download from a killed run must
         not be listed as a logo. */
      try {
        const buf = readFileSync(join(OUT_DIR, `${t}.png`))
        return looksLikeImage(buf) !== false
      } catch { return false }
    })
  onDisk.sort()
  writeFileSync(MANIFEST, JSON.stringify({
    tickers: onDisk,
    acquiredAt: new Date().toISOString(),
    note: 'Generated by scripts/logos/fetch-logos.mjs from the contents of public/logos. Do not hand-edit.',
  }, null, 2) + '\n')
  return onDisk.length
}

const universe = JSON.parse(readFileSync(UNIVERSE, 'utf8'))
const allSecurities = universe.securities ?? []
if (allSecurities.length === 0) refuse('the universe is empty; there is nothing to acquire.')

const securities = only
  ? allSecurities.filter(s => s.ticker.toUpperCase() === only)
  : allSecurities
if (only && securities.length === 0) {
  refuse(`--only ${only} is not in the universe. Add it to scripts/logos/universe.json first.`)
}

const seen = new Set()
for (const s of allSecurities) {
  if (!s.ticker || !s.domain) refuse(`every entry needs a ticker and a domain; got ${JSON.stringify(s)}`)
  const t = s.ticker.toUpperCase()
  if (seen.has(t)) refuse(`${t} appears twice in the universe.`)
  seen.add(t)
}

/*
 * Skip what we already hold. Default, not an option: re-fetching 25 images
 * we already have would spend 50 credits to download identical bytes.
 * `--force` exists for a deliberate refresh.
 */
const alreadyHeld = (t) => existsSync(join(OUT_DIR, `${t}.png`))
const pending = force ? securities : securities.filter(s => !alreadyHeld(s.ticker.toUpperCase()))
const skipped = securities.length - pending.length

/* Trim to the budget BEFORE spending anything, so the run is predictable
   and the remainder is reported rather than silently dropped. */
const planned = pending.slice(0, maxRequests)
const deferred = pending.length - planned.length

console.log(`${securities.length} securities in the universe.`)
console.log(`${skipped} already held and skipped${force ? ' (--force overrides)' : ''}.`)
console.log(`${planned.length} to acquire, costing at most ${planned.length * CREDITS_PER_REQUEST} credits (cap ${maxCredits}).`)
if (deferred > 0) {
  console.log(`${deferred} deferred: they do not fit in this run's budget. Re-run to continue.`)
}
if (planned.length === 0) {
  console.log('\nNothing to do.')
  process.exit(0)
}

if (!apply) {
  console.log('DRY RUN. Nothing fetched and nothing written. Re-run with --apply.')
  for (const s of planned) console.log(`  would acquire ${s.ticker.padEnd(6)} <- ${s.domain}`)
  process.exit(0)
}

mkdirSync(OUT_DIR, { recursive: true })

const acquired = []
const missing = []

let spent = 0

for (const s of planned) {
  const ticker = s.ticker.toUpperCase()
  if (spent + CREDITS_PER_REQUEST > maxCredits) {
    console.log(`\n  Budget reached at ${spent} credits. Stopping.`)
    break
  }
  /* Pace BEFORE the request, skipping the wait on the first one. */
  if (spent > 0 && paceMs > 0) await sleep(paceMs)
  spent += CREDITS_PER_REQUEST
  try {
    const endpoint = `https://api.logo.dev/v2/brands/logo?domain=${encodeURIComponent(s.domain)}`
    const metaRes = await fetch(endpoint, { headers: { Authorization: `Bearer ${key}` } })

    if (!metaRes.ok) {
      const why = classify(metaRes.status)
      missing.push(`${ticker} ${why}`)
      /* An auth or quota failure will hit every remaining security the same
         way. Stop rather than burn the allowance proving it 24 more times. */
      if ([401, 402, 403, 429].includes(metaRes.status)) {
        console.error(`\n  ${ticker}: ${why}`)
        refuse('stopping: this failure applies to every security, not just this one.')
      }
      console.log(`  ${ticker.padEnd(6)} ${why}`)
      continue
    }

    let meta
    try {
      meta = await metaRes.json()
    } catch {
      missing.push(`${ticker} MALFORMED (response was not JSON)`)
      console.log(`  ${ticker.padEnd(6)} MALFORMED -- not JSON`)
      continue
    }

    /* The API returns a TEMPORARY url. Store the file, never the url. */
    /* Reject another company's logo before it reaches disk. */
    const returnedName = meta?.data?.name ?? meta?.name ?? meta?.data?.brand?.name ?? null
    if (!nameLooksRight(s.name, returnedName)) {
      missing.push(`${ticker} MISMATCH (expected "${s.name}", provider returned "${returnedName}")`)
      console.log(`  ${ticker.padEnd(6)} MISMATCH -- expected "${s.name}", got "${returnedName}". Check the domain in universe.json.`)
      continue
    }

    const url = extractLogoUrl(meta)
    if (!url) {
      /* Print the SHAPE, not the values: the previous version of this script
         said only "no url in response", which told nobody which of the two
         guesses it had made was wrong. */
      missing.push(`${ticker} MALFORMED (no url found)`)
      console.log(`  ${ticker.padEnd(6)} MALFORMED -- no url. Response shape: ${shapeOf(meta)}`)
      continue
    }

    const imgRes = await fetch(url)
    if (!imgRes.ok) {
      const why = classify(imgRes.status)
      missing.push(`${ticker} download ${why}`)
      console.log(`  ${ticker.padEnd(6)} download ${why}`)
      continue
    }

    const ctype = imgRes.headers.get('content-type') ?? ''
    const bytes = Buffer.from(await imgRes.arrayBuffer())
    if (bytes.length === 0) {
      missing.push(`${ticker} MALFORMED (empty file)`)
      console.log(`  ${ticker.padEnd(6)} MALFORMED -- empty file`)
      continue
    }

    /* Magic bytes, not the content-type header. A CDN error page served as
       200 text/html would otherwise be written to disk as NVDA.png and the
       manifest would claim a logo that renders as a broken image. */
    const kind = looksLikeImage(bytes)
    if (!kind) {
      missing.push(`${ticker} MALFORMED (not an image; content-type ${ctype || 'absent'})`)
      console.log(`  ${ticker.padEnd(6)} MALFORMED -- ${bytes.length} bytes, not an image (content-type ${ctype || 'absent'})`)
      continue
    }

    writeFileSync(join(OUT_DIR, `${ticker}.png`), bytes)
    acquired.push(ticker)
    /* Record it NOW, not at the end. A run that dies on a rate limit, a
       network drop or a Ctrl-C must leave every image it paid for listed and
       rendering. */
    writeManifest()
    console.log(`  ${ticker.padEnd(6)} OK ${bytes.length} bytes (${kind})`)
  } catch (err) {
    missing.push(`${ticker} (${err?.message ?? 'failed'})`)
    console.log(`  ${ticker.padEnd(6)} FAILED -- ${err?.message ?? 'unknown'}`)
  }
}

const merged = { length: writeManifest() }

console.log(`\nAcquired ${acquired.length} this run, spending ${spent} credits of the ${maxCredits} allowed.`)
console.log(`Manifest now lists ${merged.length} logos.`)
if (deferred > 0) console.log(`${deferred} still deferred. Re-run with a fresh budget to continue.`)
if (missing.length) console.log(`No logo for ${missing.length}:\n  ${missing.join('\n  ')}`)
if (acquired.length === 0) {
  console.error('\nREFUSED: nothing was acquired; leaving the build without logos rather than claiming success.')
  process.exit(1)
}
