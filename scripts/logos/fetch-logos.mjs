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
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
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
const key = process.env.LOGODEV_SECRET_KEY

function refuse(why) {
  console.error(`REFUSED: ${why}`)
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

console.log(`${securities.length} securities in the fixed universe.`)
if (!apply) {
  console.log('DRY RUN. Nothing fetched and nothing written. Re-run with --apply.')
  for (const s of securities) console.log(`  would acquire ${s.ticker.padEnd(6)} <- ${s.domain}`)
  process.exit(0)
}

mkdirSync(OUT_DIR, { recursive: true })

const acquired = []
const missing = []

for (const s of securities) {
  const ticker = s.ticker.toUpperCase()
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
    console.log(`  ${ticker.padEnd(6)} OK ${bytes.length} bytes (${kind})`)
  } catch (err) {
    missing.push(`${ticker} (${err?.message ?? 'failed'})`)
    console.log(`  ${ticker.padEnd(6)} FAILED -- ${err?.message ?? 'unknown'}`)
  }
}

/*
 * MERGE, do not replace. A `--only NVDA` run must not delete the other
 * twenty-four from the manifest and blank the logos that are already on
 * disk. Only tickers whose file actually exists stay listed.
 */
const previous = existsSync(MANIFEST)
  ? (JSON.parse(readFileSync(MANIFEST, 'utf8')).tickers ?? [])
  : []
const merged = [...new Set([...previous, ...acquired])]
  .filter(t => existsSync(join(OUT_DIR, `${t}.png`)))
merged.sort()

writeFileSync(MANIFEST, JSON.stringify({
  tickers: merged,
  acquiredAt: new Date().toISOString(),
  note: 'Generated by scripts/logos/fetch-logos.mjs. Do not hand-edit. A ticker is listed here only when public/logos/<TICKER>.png exists.',
}, null, 2) + '\n')

console.log(`\nAcquired ${acquired.length} this run. Manifest now lists ${merged.length}.`)
if (missing.length) console.log(`No logo for ${missing.length}:\n  ${missing.join('\n  ')}`)
if (acquired.length === 0) {
  console.error('\nREFUSED: nothing was acquired; leaving the build without logos rather than claiming success.')
  process.exit(1)
}
