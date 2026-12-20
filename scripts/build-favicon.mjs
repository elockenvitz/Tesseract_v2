/**
 * Renders the browser-tab icons from the app's own mark.
 *
 *     node scripts/build-favicon.mjs
 *
 * ── What was wrong ───────────────────────────────────────────────────────
 *
 * `favicon.png` and `apple-touch-icon.png` were downscales of
 * `public/Tesseract Icon.png` — a 1024px soft amber glow on a SOLID BLACK
 * plate. At 16px that is a dark square with a smudge in it, and it is not the
 * mark the application actually shows: the top-left launcher draws the
 * wireframe hypercube, in amber, on nothing.
 *
 * ── Where the geometry comes from ────────────────────────────────────────
 *
 * The resting frame inlined in `index.html` for the pre-JS splash, which is
 * generated from `lib/brand/tesseract-geometry` and is the same projection
 * `TesseractMark` draws. Read rather than re-derived, for the same reason
 * `build-social-preview.mjs` reads it: a hand-copied fourth copy of the
 * geometry is a copy that drifts.
 *
 * Two transforms are applied, and they are exactly what `TesseractLogo`
 * passes `TesseractMark` for the launcher — this is the launcher's icon, so it
 * is rendered with the launcher's parameters rather than the splash's:
 *
 *   fill 1.5    Scaled about the centre. The splash's geometry is sized for
 *               96px, where air around the figure reads as precision. At 16px
 *               that same margin leaves a glyph of about 9px.
 *   weight 1.4  Thinner stroke (links at 0.6 of it, as everywhere else). The
 *               splash's 2.6 at icon scale is a quarter of the glyph's own
 *               width, and the edges close up into a blob.
 *   no nodes    Sixteen vertex dots at 16px fill the gaps between the lines.
 *
 * Nothing else is changed: same vertices, same edges, same per-edge depth
 * opacities, same `#f59e0b`.
 *
 * ── Transparency is the point ────────────────────────────────────────────
 *
 * Every raster here is screenshotted with `omitBackground`, so the alpha
 * channel is genuinely empty rather than filled with the page colour. A tab
 * strip is light in one theme and dark in the other, and a baked-in plate is
 * wrong in one of them — which is the defect being fixed, not a detail.
 *
 * Note for iOS: Safari composites a transparent `apple-touch-icon` onto black
 * when a site is added to the Home Screen. That is Apple's behaviour and no
 * icon can opt out of it; the alternative is baking a plate in, which would
 * reintroduce the black square in every other place the file is used.
 *
 * ── Why the filenames carry a hash ───────────────────────────────────────
 *
 * Browsers cache favicons aggressively and out of band — Chrome keeps its own
 * favicon database and will keep painting the old icon through an ordinary
 * reload, and often through a hard refresh too. A content-addressed filename
 * is a new cache key, which is the only reliable way to make a changed icon
 * actually appear. `favicon.ico` is the exception and must keep its name:
 * browsers request `/favicon.ico` implicitly, by path, with no tag to read.
 */
import { chromium } from '@playwright/test'
import { readFileSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const indexPath = join(root, 'index.html')

/* ------------------------------------------------- the mark, from one place */

const indexHtml = readFileSync(indexPath, 'utf8')
/*
 * ── ROUTE A, 2026-12-20: the supplied cube artwork is the canonical source ──
 *
 * This script used to EXTRACT the 32-line boot mark from index.html and
 * re-derive a favicon from it — growing it by 1.5, thickening the pen to 2.4,
 * and lifting the depth-shading floor from 0.30/0.88 into 0.55–1.0 so the
 * inner frame survived at 16px. That machinery existed because the input was a
 * 96px splash mark being squeezed into a 16px tab strip, and all of it has been
 * deleted.
 *
 * It is deleted rather than retuned because the input changed, not the taste.
 * `tesseract-cube-favicon.svg` is a distinct supplied asset from the icon
 * variants precisely because it is already drawn for small sizes: its depth
 * shading, stroke weights and proportions are the designed treatment at
 * favicon scale. Re-deriving on top of that would apply optical compensation
 * twice, which is exactly the redrawing the brand direction rules out.
 *
 * So the artwork is read and hashed VERBATIM. No growth, no stroke
 * substitution, no opacity remapping, no recolouring, no reorientation. If the
 * icon needs to change, the artwork changes and this script is untouched.
 *
 * Two consequences worth knowing:
 *
 *   * The supplied file carries a <rect> background tile, where the derived
 *     mark had none. The icon is therefore no longer transparent, by design —
 *     that tile is the intended colour treatment. `omitBackground` below stays
 *     on regardless, so the area OUTSIDE the tile is still genuinely empty.
 *   * index.html's inline boot SVG is now decoupled from the favicon. It is
 *     still read here (the managed <link> block lives in it), but its geometry
 *     no longer determines the icon. Changing the boot loader no longer
 *     silently changes the favicon, which was a real coupling: a loader tweak
 *     would rehash every icon.
 */
const ART = join(root, 'public', 'brand', 'cube', 'tesseract-cube-favicon.svg')

let svg
try {
  svg = readFileSync(ART, 'utf8')
} catch {
  throw new Error(
    `canonical favicon artwork not found at ${ART}\n`
    + 'Route A reads the supplied cube SVG directly. If the brand assets moved, '
    + 'update ART — do not fall back to re-deriving from the boot mark.',
  )
}

/*
 * Assert the artwork is what this script thinks it is. A silently empty or
 * truncated file would otherwise rasterise to six blank PNGs and a valid-looking
 * hash, and the guard downstream would confirm that the blanks match the blanks.
 */
const artLines = (svg.match(/<line\b/g) || []).length
if (!/^\s*<svg\b/.test(svg)) {
  throw new Error(`${ART} does not begin with an <svg> element`)
}
if (!/viewBox="[^"]+"/.test(svg)) {
  throw new Error(`${ART} has no viewBox; the rasteriser cannot scale it`)
}
if (artLines < 32) {
  throw new Error(
    `${ART} has only ${artLines} <line> elements. The supplied cube carries 86 `
    + '(each edge drawn with its depth-shaded companion). Fewer than 32 means a '
    + 'truncated or substituted file, not a design change.',
  )
}

const hash = createHash('sha256').update(svg).digest('hex').slice(0, 8)

/* ------------------------------------------------------------- the rasters */

const browser = await chromium.launch()

async function raster(size) {
  const page = await browser.newPage({
    viewport: { width: size, height: size },
    deviceScaleFactor: 1,
  })
  await page.setContent(
    `<style>*{margin:0;padding:0}html,body{width:${size}px;height:${size}px;background:transparent}`
    + `svg{width:100%;height:100%;display:block}</style>${svg}`,
    { waitUntil: 'load' },
  )
  // `omitBackground` is what makes the alpha channel genuinely empty. Without
  // it Chromium paints white behind the page and the "transparent" icon is a
  // white square in a dark tab strip.
  const png = await page.screenshot({ type: 'png', omitBackground: true })
  await page.close()
  return png
}

const PNG_SIZES = [16, 32, 48, 180, 192, 512]
const pngs = new Map()
for (const s of PNG_SIZES) pngs.set(s, await raster(s))

await browser.close()

/* ------------------------------------------------------------------- .ico */

/**
 * A real multi-resolution ICO, with PNG payloads.
 *
 * Written by hand because no image library is installed and adding one to
 * emit a 100-byte header is a dependency for nothing. PNG-in-ICO has been
 * supported since Windows Vista and is what every modern toolchain emits.
 *
 * Layout: a 6-byte header, then one 16-byte directory entry per image, then
 * the payloads. `width`/`height` are single bytes where 0 means 256.
 */
function buildIco(images) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)              // reserved
  header.writeUInt16LE(1, 2)              // 1 = icon
  header.writeUInt16LE(images.length, 4)

  let offset = 6 + images.length * 16
  const entries = []
  for (const { size, data } of images) {
    const e = Buffer.alloc(16)
    e.writeUInt8(size >= 256 ? 0 : size, 0)
    e.writeUInt8(size >= 256 ? 0 : size, 1)
    e.writeUInt8(0, 2)                    // palette size, 0 for PNG
    e.writeUInt8(0, 3)                    // reserved
    e.writeUInt16LE(1, 4)                 // colour planes
    e.writeUInt16LE(32, 6)                // bits per pixel
    e.writeUInt32LE(data.length, 8)
    e.writeUInt32LE(offset, 12)
    entries.push(e)
    offset += data.length
  }
  return Buffer.concat([header, ...entries, ...images.map(i => i.data)])
}

const ico = buildIco([16, 32, 48].map(size => ({ size, data: pngs.get(size) })))

/* ----------------------------------------------------------------- publish */

// Clear superseded hashed icons, so public/ does not collect one dead set per
// design change. `favicon.ico` is overwritten in place — its name is fixed.
for (const f of readdirSync(join(root, 'public'))) {
  // Note the trailing `\.` rather than a full extension: the published names
  // are `favicon.<hash>.32.png` and `favicon.<hash>.svg`, so a pattern anchored
  // on `<hash>.(svg|png)$` matches the SVG and misses every sized PNG. It did,
  // and three dead icons survived a regeneration until the guard named them.
  if (/^(favicon|apple-touch-icon)\.[0-9a-f]{8}\./.test(f) && !f.includes(hash)) {
    unlinkSync(join(root, 'public', f))
  }
}

const names = {
  svg: `favicon.${hash}.svg`,
  png32: `favicon.${hash}.32.png`,
  png192: `favicon.${hash}.192.png`,
  png512: `favicon.${hash}.512.png`,
  apple: `apple-touch-icon.${hash}.png`,
  ico: 'favicon.ico',
}

writeFileSync(join(root, 'public', names.svg), svg)
writeFileSync(join(root, 'public', names.png32), pngs.get(32))
writeFileSync(join(root, 'public', names.png192), pngs.get(192))
writeFileSync(join(root, 'public', names.png512), pngs.get(512))
writeFileSync(join(root, 'public', names.apple), pngs.get(180))
writeFileSync(join(root, 'public', names.ico), ico)

/* --------------------------------------------------- rewrite the references */

/*
 * One managed block, replaced wholesale. Rewriting individual tags in place
 * invites the half-updated state this script exists to prevent — a new PNG
 * beside a stale `apple-touch-icon` that browsers happily keep using.
 */
const START = '<!-- BEGIN generated icons -->'
const END = '<!-- END generated icons -->'

const block = [
  START,
  '<!--',
  '  Generated by scripts/build-favicon.mjs from the mark below. Do not edit',
  '  by hand: the hashes are content-addressed and `guard:favicon` recomputes',
  '  them from the files.',
  '',
  '  SVG first — every current browser prefers it and it stays sharp on a',
  '  high-DPI tab strip. The PNG and the .ico are the fallback chain, and',
  '  /favicon.ico is also requested implicitly by path, with no tag to read.',
  '-->',
  `<link rel="icon" type="image/svg+xml" href="/${names.svg}" />`,
  `<link rel="icon" type="image/png" sizes="32x32" href="/${names.png32}" />`,
  '<link rel="icon" type="image/x-icon" sizes="16x16 32x32 48x48" href="/favicon.ico" />',
  `<link rel="apple-touch-icon" sizes="180x180" href="/${names.apple}" />`,
  `<link rel="manifest-icon" type="image/png" sizes="192x192" href="/${names.png192}" />`,
  `<link rel="manifest-icon" type="image/png" sizes="512x512" href="/${names.png512}" />`,
  END,
].join('\n    ')

const s = indexHtml.indexOf(START)
const e = indexHtml.indexOf(END)
if (s === -1 || e === -1) {
  throw new Error(
    `index.html has no "${START}" / "${END}" block. Refusing to guess where the `
    + 'icon tags belong — add the markers around them first.')
}
writeFileSync(indexPath, indexHtml.slice(0, s) + block + indexHtml.slice(e + END.length))

console.log(`wrote public/${names.svg} and 4 PNGs + favicon.ico (${(ico.length / 1024).toFixed(1)}KB)`)
console.log(`updated index.html icon block (hash ${hash})`)
