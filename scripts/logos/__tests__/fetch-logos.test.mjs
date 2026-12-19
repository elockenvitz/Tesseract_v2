import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

/**
 * The response parser, the image validator and the failure classifier.
 *
 * The first version of the acquisition script checked `meta.url` and
 * `meta.logo.url` and nothing else. The v2 API nests under `data`, so every
 * one of 25 securities came back "no url in response" while the HTTP calls
 * themselves succeeded -- a parser that knows one shape fails silently and
 * blames the data. These tests pin the shapes and cost no API requests.
 */
const src = readFileSync('scripts/logos/fetch-logos.mjs', 'utf8')
const slice = src.slice(
  src.indexOf('function extractLogoUrl'),
  src.indexOf('const apply = process.argv'),
)
const { extractLogoUrl, shapeOf, looksLikeImage, classify, nameLooksRight } = await import(
  'data:text/javascript,' + encodeURIComponent(
    slice + '\nexport { extractLogoUrl, shapeOf, looksLikeImage, classify, nameLooksRight }')
)

describe('the url survives every response shape we have seen', () => {
  it('reads v2 data.logo.url -- the shape that broke it', () => {
    expect(extractLogoUrl({ data: { logo: { url: 'https://cdn/x.png' } } }))
      .toBe('https://cdn/x.png')
  })

  it('still reads the older flat and nested shapes', () => {
    expect(extractLogoUrl({ logo: { url: 'https://a/b.png' } })).toBe('https://a/b.png')
    expect(extractLogoUrl({ url: 'https://a/c.png' })).toBe('https://a/c.png')
    expect(extractLogoUrl({ data: { url: 'https://a/d.png' } })).toBe('https://a/d.png')
  })

  it('finds a url the known shapes miss', () => {
    expect(extractLogoUrl({ result: { asset: { downloadUrl: 'https://a/e.png' } } }))
      .toBe('https://a/e.png')
  })

  it('returns null rather than inventing one', () => {
    expect(extractLogoUrl({ data: { name: 'NVIDIA' } })).toBeNull()
  })

  it('does not mistake a docs link for the asset', () => {
    /* The bounded walk must not grab the first http string it sees. */
    expect(extractLogoUrl({ docsUrl: 'https://logo.dev/docs/x' })).toBeNull()
  })
})

describe('a failed parse reports the shape, not the values', () => {
  it('names keys only', () => {
    const shape = shapeOf({ data: { logo: { url: 'https://secret' }, name: 'NVIDIA' } })
    expect(shape).toBe('{data:{logo:{...}, name:string}}')
    expect(shape).not.toContain('secret')
    expect(shape).not.toContain('NVIDIA')
  })
})

describe('what gets written to disk is actually an image', () => {
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(20)])
  const jpg = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(20)])

  it('accepts real image bytes', () => {
    expect(looksLikeImage(png)).toBe('png')
    expect(looksLikeImage(jpg)).toBe('jpg')
  })

  it('rejects an error page served as 200', () => {
    /* Without this, a CDN error page lands on disk as NVDA.png and the
       manifest claims a logo that renders as a broken image. */
    expect(looksLikeImage(Buffer.from('<!DOCTYPE html><html>nope</html>'))).toBe(false)
  })

  it('rejects an empty body', () => {
    expect(looksLikeImage(Buffer.alloc(0))).toBe(false)
  })
})

describe('failures are told apart', () => {
  it('distinguishes auth, quota and unavailable', () => {
    expect(classify(401)).toMatch(/^AUTH/)
    expect(classify(403)).toMatch(/^AUTH/)
    expect(classify(429)).toMatch(/^QUOTA/)
    expect(classify(402)).toMatch(/^QUOTA/)
    expect(classify(404)).toMatch(/^UNAVAILABLE/)
  })

  it('never advises paying to clear a quota failure', () => {
    expect(classify(429)).toMatch(/do NOT enable paid overages/)
  })
})

describe('a mistyped domain cannot put another company logo on a security', () => {
  /*
   * THE DANGEROUS FAILURE IS A WRONG LOGO, NOT A MISSING ONE. universe.json
   * is hand-authored; a mistyped domain returns somebody else's brand with a
   * perfectly healthy 200, writes a valid PNG, and satisfies every other
   * check in this script. Nothing downstream would ever flag it -- the
   * product would simply show another company's trademark on a security.
   */
  it('accepts the same company under a different legal form', () => {
    expect(nameLooksRight('NVIDIA', 'NVIDIA Corporation')).toBe(true)
    expect(nameLooksRight('Eli Lilly', 'Eli Lilly and Company')).toBe(true)
    expect(nameLooksRight("Coca-Cola", 'The Coca-Cola Company')).toBe(true)
    expect(nameLooksRight('JPMorgan Chase', 'JPMorgan Chase & Co.')).toBe(true)
  })

  it('REJECTS a different company', () => {
    expect(nameLooksRight('Danaher', 'Dell Technologies')).toBe(false)
    expect(nameLooksRight('Linde', 'LinkedIn')).toBe(false)
    expect(nameLooksRight('Block', 'Blackstone')).toBe(false)
  })

  it('does not block when there is nothing to compare', () => {
    /* An absent expected name must not fail every acquisition. */
    expect(nameLooksRight('', 'Anything')).toBe(true)
    expect(nameLooksRight('Apple', null)).toBe(true)
  })
})

describe('an interrupted run does not strand what it paid for', () => {
  /*
   * The first bulk run downloaded ~100 logos, hit HTTP 429 at TFC, and
   * called refuse() -- which exited BEFORE the single end-of-run manifest
   * write. 99 images sat on disk, paid for, and invisible to the
   * application, because nothing listed them.
   *
   * Two changes make that unrepeatable: the manifest is rewritten after
   * EVERY successful download, and it is read from the DIRECTORY rather than
   * from a list held in memory, so it is correct even if the process dies
   * between the download and the write.
   */
  it('writes the manifest incrementally, not once at the end', () => {
    const loop = src.slice(src.indexOf('for (const s of planned)'))
    const write = loop.indexOf('writeManifest()')
    expect(write, 'the loop must record each success as it happens').toBeGreaterThan(-1)
  })

  it('persists progress before exiting on a refusal', () => {
    const refuse = src.slice(src.indexOf('function refuse('), src.indexOf('function refuse(') + 600)
    expect(refuse).toContain('writeManifest()')
    expect(
      refuse.indexOf('writeManifest()') < refuse.indexOf('process.exit'),
      'the manifest must be saved BEFORE the process exits',
    ).toBe(true)
  })

  it('builds the manifest from the directory, not from memory', () => {
    const fn = src.slice(src.indexOf('function writeManifest'), src.indexOf('function writeManifest') + 900)
    expect(fn).toContain('readdirSync')
    expect(fn, 'a truncated download must not be listed as a logo').toContain('looksLikeImage')
  })

  it('paces requests to stay under the provider rate limit', () => {
    expect(src).toContain('await sleep(paceMs)')
    expect(src, 'one second by default, against a 100-per-minute limit')
      .toMatch(/paceIdx !== -1 \? Number\(process\.argv\[paceIdx \+ 1\]\) : 1000/)
  })
})
