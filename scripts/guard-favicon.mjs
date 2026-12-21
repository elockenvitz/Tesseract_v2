/**
 * The browser-tab icon must be the app's mark, genuinely transparent, and
 * reachable under the name index.html publishes.
 *
 *     node scripts/guard-favicon.mjs
 *
 * ── The failures this exists to catch ────────────────────────────────────
 *
 * 1. A PLATE BAKED IN. The previous icons were downscales of the glow PNG on
 *    solid #0A0A0B, so the tab showed a dark square. "Transparent" is not
 *    something you can see in a file listing, and a screenshot of a PNG on a
 *    white page looks identical whether the background is white or absent.
 *    So the alpha channel is decoded here and the corner pixels are asserted
 *    to be fully transparent.
 *
 * 2. A STALE REFERENCE. Two scripts used to write `public/favicon.png` and
 *    whichever ran last won. A tag pointing at a file nobody regenerates, or
 *    a file nobody references, is how the old icon survives a redesign.
 *
 * 3. A CACHED ICON. Browsers keep favicons in their own store and will paint
 *    the old one through a reload. The published names are content-addressed
 *    so a changed icon is a changed URL; this recomputes the hash from the
 *    file and fails if they disagree.
 *
 * `favicon.ico` is deliberately exempt from (3): browsers request that path
 * implicitly, with no tag to read, so its name cannot move.
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { createHash, } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pub = join(root, 'public')
const html = readFileSync(join(root, 'index.html'), 'utf8')

const problems = []
const checks = []
const ok = (name, cond, detail = '') => {
  if (cond) checks.push(name)
  else problems.push(`${name}${detail ? `\n    ${detail}` : ''}`)
}

/* ------------------------------------------------------------------ title */

const title = (html.match(/<title>([^<]*)<\/title>/) || [])[1] ?? null
ok('the document title is the agreed string',
  title === 'Tesseract | The decision operating system for investment teams',
  `found: ${title}`)
ok('there is exactly one <title>',
  (html.match(/<title>/g) || []).length === 1)

/* ------------------------------------------------------------- the block */

const START = '<!-- BEGIN generated icons -->'
const END = '<!-- END generated icons -->'
const s = html.indexOf(START)
const e = html.indexOf(END)
ok('the generated icon block is present and ordered', s !== -1 && e > s)

const block = s !== -1 && e > s ? html.slice(s, e) : ''
const links = [...block.matchAll(/<link\b[^>]*href="\/([^"]+)"[^>]*>/g)].map(m => ({
  tag: m[0],
  file: m[1],
  rel: (m[0].match(/rel="([^"]+)"/) || [])[1],
}))

ok('every icon tag lives inside the generated block',
  (html.match(/rel="(icon|apple-touch-icon)"/g) || []).length
    === (block.match(/rel="(icon|apple-touch-icon)"/g) || []).length,
  'An icon tag outside the block is one the generator will not update.')

for (const rel of ['icon', 'apple-touch-icon']) {
  ok(`a ${rel} is declared`, links.some(l => l.rel === rel))
}
ok('an SVG icon is offered first',
  links[0]?.file.endsWith('.svg') === true,
  `first icon is ${links[0]?.file}`)
ok('an .ico fallback is declared at the fixed path',
  links.some(l => l.file === 'favicon.ico'))

/* --------------------------------------------------- files, hashes, alpha */

/**
 * Minimal PNG alpha reader: inflate IDAT, unfilter the first scanline, and
 * return the alpha of its first and last pixel.
 *
 * Only row 0 is needed — the mark is centred, so the top corners are
 * background wherever the background is. Written by hand because no image
 * library is installed and this is the whole of what must be known.
 */
function cornerAlpha(buf) {
  if (buf.slice(1, 4).toString() !== 'PNG') return null
  const width = buf.readUInt32BE(16)
  const bitDepth = buf.readUInt8(24)
  const colorType = buf.readUInt8(25)
  const interlace = buf.readUInt8(28)
  // 6 = truecolour with alpha. Anything else cannot carry per-pixel alpha in
  // the form this check reads, and for an icon is itself the problem.
  if (colorType !== 6 || bitDepth !== 8 || interlace !== 0) {
    return { colorType, bitDepth, unsupported: true }
  }

  const idat = []
  let p = 8
  while (p < buf.length) {
    const len = buf.readUInt32BE(p)
    const type = buf.slice(p + 4, p + 8).toString()
    if (type === 'IDAT') idat.push(buf.slice(p + 8, p + 8 + len))
    if (type === 'IEND') break
    p += 12 + len
  }
  const raw = inflateSync(Buffer.concat(idat))

  const bpp = 4
  const stride = width * bpp
  const filter = raw[0]
  const row = Buffer.alloc(stride)
  for (let i = 0; i < stride; i++) {
    const x = raw[1 + i]
    const a = i >= bpp ? row[i - bpp] : 0
    // Row 0, so the prior row (b) and its diagonal (c) are zero throughout.
    row[i] = filter === 0 ? x
      : filter === 1 ? (x + a) & 0xff
      : filter === 2 ? x
      : filter === 3 ? (x + (a >> 1)) & 0xff
      : filter === 4 ? (x + a) & 0xff
      : x
  }
  /*
   * The corners alone cannot tell a transparent icon from a tiled one.
   *
   * The approved plate is a ROUNDED rect, so its corners are transparent too —
   * a corner-only check passed the navy app icons as "genuinely transparent",
   * which is a gate that cannot see its own failure. The top-CENTRE pixel sits
   * on the straight part of the plate edge, above the figure (the geometry
   * starts at 11.87% of the height), so it is plate or nothing.
   */
  const mid = (width >> 1) * 4
  return {
    colorType,
    bitDepth,
    first: row[3],
    last: row[stride - 1],
    midAlpha: row[mid + 3],
    midRgb: [row[mid], row[mid + 1], row[mid + 2]],
  }
}

const referenced = new Set()
for (const l of links) {
  referenced.add(l.file)
  const path = join(pub, l.file)
  ok(`${l.file} exists`, existsSync(path))
  if (!existsSync(path)) continue

  const bytes = readFileSync(path)

  // Content-addressed, except the one name that cannot move.
  const named = (l.file.match(/\.([0-9a-f]{8})\./) || [])[1]
  if (l.file === 'favicon.ico') {
    ok('favicon.ico keeps its fixed path', named === undefined)
  } else {
    ok(`${l.file} carries a content hash`, Boolean(named),
      'An unversioned icon cannot be purged from a browser\'s favicon store.')
  }

  if (l.file.endsWith('.png')) {
    const a = cornerAlpha(bytes)
    ok(`${l.file} is 8-bit RGBA`, a && !a.unsupported,
      a ? `colorType=${a.colorType} bitDepth=${a.bitDepth}` : 'not a PNG')
    if (a && !a.unsupported) {
      /*
       * Two destinations, two requirements — and each is asserted, so neither
       * can pass by accident.
       *
       * TAB icons must be transparent: a tab strip is light in one theme and
       * dark in the other, so a baked-in plate is wrong half the time.
       *
       * APP icons must carry the approved navy plate: they sit on a home
       * screen over an unknown wallpaper, at a size where the OS draws its own
       * mask, and a transparent wireframe has no ground to stand on.
       *
       * Asserting only the first is what let the tiled icons through as
       * "transparent" when their corners happened to be round.
       */
      const isAppIcon = /apple-touch-icon|\.(180|192|512)\.png$/.test(l.file)
      if (isAppIcon) {
        ok(`${l.file} carries the approved navy tile`,
          a.midAlpha === 255
            && a.midRgb[0] === 0x0a && a.midRgb[1] === 0x0e && a.midRgb[2] === 0x17,
          `top-centre is rgba(${a.midRgb.join(',')},${a.midAlpha}), expected `
          + 'rgba(10,14,23,255). A standalone app icon needs the plate: iOS '
          + 'composites a transparent one onto flat black and Android crops it '
          + 'with an adaptive mask.')
      } else {
        ok(`${l.file} has a genuinely transparent background`,
          a.first === 0 && a.last === 0 && a.midAlpha === 0,
          `top-left alpha=${a.first}, top-right alpha=${a.last}, `
          + `top-centre alpha=${a.midAlpha} — 0 is transparent, 255 is an `
          + 'opaque plate (which is the bug this replaced). The centre is '
          + 'checked because a ROUNDED plate has transparent corners.')
      }
    }
  }

  if (l.file.endsWith('.svg')) {
    const svg = bytes.toString('utf8')
    /*
     * ── ROUTE A, 2026-12-20: these three were restated, not removed ──
     *
     * They used to assert the DERIVED mark's properties: no <rect>, the literal
     * amber #f59e0b, and exactly 32 edges. The supplied cube artwork satisfies
     * none of those — it carries an intentional navy tile, a 19-shade amber
     * depth ramp instead of one flat hex, and 86 lines because each edge is
     * drawn with its depth-shaded companion.
     *
     * Deleting them would have been the easy way to a green run and would have
     * left the icon unguarded. Each is rewritten to assert the SAME INTENT
     * against the new source:
     *
     *   "no background"  -> the plate must be the brand navy, never white. The
     *                       original bug was an icon that looked transparent and
     *                       rendered as a white box in a dark tab strip. A navy
     *                       tile is the designed treatment; a white one is still
     *                       that bug.
     *   "brand amber"    -> the amber must still be amber, and still a RAMP. A
     *                       single flat colour means the depth shading was
     *                       flattened, which is the redrawing the brand
     *                       direction forbids.
     *   "full mark"      -> still a tesseract, not a cube. 86 lines for this
     *                       asset; anything under 32 is a simplified
     *                       substitute.
     */
    const rect = svg.match(/<rect\b[^>]*>/)
    const plate = rect && (rect[0].match(/fill="([^"]+)"/) || [])[1]
    ok('the icon plate is the brand navy, not a white box',
      !plate || plate.toLowerCase() === '#0a0e17',
      `the background rect is ${plate}, not #0A0E17. A light plate is the `
      + 'white-box-in-a-dark-tab-strip bug this check has always guarded.')

    const ambers = [...new Set(
      (svg.match(/#[0-9A-Fa-f]{6}/g) || [])
        .map(c => c.toLowerCase())
        .filter(c => {
          const r = parseInt(c.slice(1, 3), 16)
          const g = parseInt(c.slice(3, 5), 16)
          const b = parseInt(c.slice(5, 7), 16)
          return r > g && g > b && r > 60      // warm, ordered: the amber family
        }),
    )]
    /*
     * Depth must survive, in WHICHEVER channel carries it.
     *
     * This used to count distinct amber hues, because the supplied artwork
     * encodes depth by mixing the brand amber toward the plate — 19 tones.
     * The published icon is transparent and carries the same ramp as opacity
     * on one amber, so a hue count now reads 1 and would condemn a correct
     * icon. The property being guarded is unchanged: the ramp must not be
     * flattened to a single depth.
     */
    const opacities = [...new Set(
      (svg.match(/stroke-opacity="([0-9.]+)"/g) || [])
        .map(s => s.match(/"([0-9.]+)"/)[1]),
    )]
    const depthLevels = Math.max(ambers.length, opacities.length)
    ok('the SVG keeps the depth ramp, as hue or as opacity', depthLevels >= 8,
      `only ${depthLevels} distinct depth level(s) `
      + `(${ambers.length} amber shade(s), ${opacities.length} opacity step(s)). `
      + 'The supplied artwork carries 19. One flat level means the depth '
      + 'shading was flattened.')

    const edgeCount = (svg.match(/<line\b/g) || []).length
    ok('the SVG carries the full tesseract, not a cube', edgeCount >= 32,
      `${edgeCount} lines — under 32 means a simplified mark. The supplied cube `
      + 'favicon carries 86 (each edge plus its depth-shaded companion).')
    // The published name must agree with the bytes, or a changed icon keeps a
    // cached URL. Checked against the SVG only: it is the hash's source.
    const actual = createHash('sha256').update(svg).digest('hex').slice(0, 8)
    ok('the hash in the filename matches the SVG on disk',
      l.file.includes(actual),
      `filename says ${named}, bytes hash to ${actual}. Re-run `
      + '`node scripts/build-favicon.mjs`.')
  }
}

/* ------------------------------------------------------------- no orphans */

const strays = readdirSync(pub).filter(f =>
  /^(favicon|apple-touch-icon)\b/.test(f) && !referenced.has(f))
ok('no unreferenced icon files are left in public/', strays.length === 0,
  `${strays.join(', ')} — a file nothing points at is the old icon waiting to come back.`)

/*
 * ── ROUTE A, 2026-12-20: the published icon must BE the supplied artwork ──
 *
 * The hash check above proves the filename matches the bytes it names. It
 * cannot prove those bytes came from the current artwork — edit
 * `public/brand/cube/tesseract-cube-favicon.svg`, do not re-run the generator,
 * and every check above still passes while the site serves the previous icon.
 * That is the "stale" case, and until Route A it was not detectable: the old
 * pipeline DERIVED the icon from the boot mark, so there was no source file to
 * compare a published icon against.
 *
 * Under Route A the published SVG is the artwork verbatim, so the comparison is
 * byte equality. This is the check that lets the guard see a stale icon at all.
 */
const ART = join(root, 'public', 'brand', 'cube', 'tesseract-cube-favicon.svg')
if (!existsSync(ART)) {
  ok('the canonical cube artwork is present', false,
    `${ART} is missing. Route A reads it as the icon source, so the pipeline `
    + 'cannot run and the published icon cannot be validated.')
} else {
  const art = readFileSync(ART)
  const publishedSvg = readdirSync(join(root, 'public'))
    .find(f => /^favicon\.[0-9a-f]{8}\.svg$/.test(f))
  if (!publishedSvg) {
    ok('a hashed favicon SVG is published', false,
      'no favicon.<hash>.svg in public/ — run `node scripts/build-favicon.mjs`.')
  } else {
    /*
     * Derived from the supplied artwork, not byte-identical to it.
     *
     * This used to assert byte equality, which held while the published icon
     * WAS the supplied file. It no longer is: the plate and the 22 gap strokes
     * that depend on it are stripped, because a baked-in dark square is the
     * wrong colour on half of all tab strips. See build-favicon.mjs.
     *
     * Byte equality is replaced by the three properties that actually matter,
     * each of which a stale or substituted file would fail:
     *   - no plate, and no trace of the plate colour (the point of untiling)
     *   - every visible edge of the artwork is present, unmoved
     *   - no edge that is NOT in the artwork
     */
    const pubText = readFileSync(join(root, 'public', publishedSvg), 'utf8')
    const artText = art.toString('utf8')

    const PLATE = '#0A0E17'
    ok('the published icon carries no background plate',
      !/<rect\b/.test(pubText) && !new RegExp(PLATE, 'i').test(pubText),
      `${publishedSvg} still contains a <rect> or the plate colour ${PLATE}. `
      + 'The tab icon must be transparent. Re-run `node scripts/build-favicon.mjs`.')

    /*
     * Compared on GEOMETRY, not on the whole tag.
     *
     * The published icon re-ramps colour: the artwork's amber tones are the
     * brand amber pre-mixed toward the plate, and over transparency that mix
     * reads as mud, so each stroke is redrawn in #F5A300 with its depth factor
     * as opacity. The line WORK must still be the artwork's, untouched, which
     * is what this checks — a redrawn or re-projected cube fails it.
     */
    const geomOf = (s) => (s.match(/<line\b[^>]*\/>/g) || []).map(l => {
      const g = (a) => (l.match(new RegExp(`${a}="([^"]+)"`)) || [])[1]
      return [g('x1'), g('y1'), g('x2'), g('y2'), g('stroke-width')].join(',')
    })
    const artLines = (artText.match(/<line\b[^>]*\/>/g) || [])
    const artVisibleGeom = geomOf(
      artLines.filter(l => !new RegExp(`stroke="${PLATE}"`, 'i').test(l)).join(''))
    const pubGeom = geomOf(pubText)

    ok('every visible edge of the supplied artwork is published, unmoved',
      artVisibleGeom.length > 0
        && artVisibleGeom.every(e => pubGeom.includes(e)),
      `${publishedSvg} is missing or has moved edges from `
      + 'public/brand/cube/tesseract-cube-favicon.svg. The artwork is the '
      + 'source — re-run `node scripts/build-favicon.mjs`, do NOT hand-edit '
      + 'the published file.')

    ok('the published icon adds no edge the artwork does not have',
      pubGeom.every(e => artVisibleGeom.includes(e)),
      `${publishedSvg} contains line work absent from the supplied artwork, `
      + 'which means something redrew the cube rather than deriving it.')

    /*
     * And the colour model is the transparent one, not the baked-in one. A
     * single stroke left on a pre-mixed tone is a muddy edge on the tab.
     */
    const strokes = [...pubText.matchAll(/stroke="(#[0-9a-fA-F]{6})"/g)]
      .map(m => m[1].toUpperCase())
    const offRamp = [...new Set(strokes.filter(c => c !== '#F5A300'))]
    ok('every stroke is the brand amber, with depth carried by opacity',
      strokes.length > 0 && offRamp.length === 0
        && /stroke-opacity="/.test(pubText),
      offRamp.length
        ? `${publishedSvg} still carries pre-mixed tones: ${offRamp.slice(0, 5).join(', ')}. `
          + 'Those were blended toward the plate and read as brown over '
          + 'transparency. Re-run `node scripts/build-favicon.mjs`.'
        : `${publishedSvg} has no stroke-opacity, so depth is not being drawn.`)
  }
}

// The social preview is a separate artefact and must not be disturbed by this.
ok('the social preview is untouched by the icon pipeline',
  html.includes('social-preview.') && !/build-favicon[^\n]*social-preview/.test(
    readFileSync(join(root, 'scripts/build-favicon.mjs'), 'utf8')))

/* ---------------------------------------------------------------- report */

for (const c of checks) console.log(`  ok   ${c}`)
if (problems.length) {
  console.error(`\nFAIL: ${problems.length} browser-icon problem(s).\n`)
  for (const p of problems) console.error(`  ${p}\n`)
  process.exit(1)
}
console.log(`\nBrowser tab branding is correct. ${checks.length} checks passed.`)
