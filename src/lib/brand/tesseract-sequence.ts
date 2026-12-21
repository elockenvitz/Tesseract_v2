/**
 * The four supplied loading-animation modes, plus a stitched sequence of all four.
 *
 * ── WHY THIS SITS BESIDE `tesseract-geometry.ts` AND NOT INSIDE IT (YET) ─────
 *
 * The app already has a Tesseract animation: `tesseract-geometry.ts` ->
 * `TesseractMark` -> `TesseractLoader`, mounted on the boot path from `App.tsx`
 * and `boot-loader.ts`. This module is NOT a replacement for it and must not
 * become a silent second copy of it.
 *
 * What is genuinely shared is imported, not re-derived: `VERTICES` and `EDGES`
 * come from the existing module, because both files build the same 16 vertices
 * and the same 32 one-bit-apart edges. Duplicating those would be the exact
 * drift the existing file's own header warns about.
 *
 * What is NOT shared is the camera and the phase schedule. The existing module
 * projects with one schedule (`morphSchedule`/`spinSchedule`, a three-beat
 * invert-turn-invert loop); these four modes need a four-phase timeline
 * (hold -> retract -> move -> grow) and a different rotation basis. Forcing the
 * two into one projection right now would mean changing the function the boot
 * path depends on, before anyone has chosen a mode. So the projection lives
 * here until a mode is approved, and consolidating it is the follow-up.
 *
 * `EDGES` ordering note: the existing module enumerates edges in a different
 * order than the supplied engine did. `connect` draws edges in rank tiers
 * (outer cube, then connectors, then inner), and within a tier the order is
 * whatever the array gives. Visually equivalent; worth knowing if a frame-exact
 * comparison against the supplied reference is ever needed.
 *
 * Rendering is solid colour only. Depth reads as line weight plus a shade mixed
 * toward the background, never transparency, and where lines cross the nearer
 * one is drawn over a thin gap painted in the background colour. That is why
 * `background` must match what the loader actually sits on.
 *
 * No dependencies. Respects `prefers-reduced-motion`. Cancels its frame and
 * removes its SVG on teardown.
 */

import { VERTICES, EDGES } from './tesseract-geometry'
// The one clock. Imported rather than declared again so that this engine, the
// pre-JS splash and anything still on `tesseract-draw` all count from the same
// zero — a second epoch would put two marks on screen a few frames apart.
import { EPOCH } from './tesseract-draw'

export type TesseractMode = 'tumble' | 'dots' | 'inside' | 'connect'
export type TesseractPlayMode = TesseractMode | 'sequence'

export const TESSERACT_MODES: TesseractMode[] = ['tumble', 'dots', 'inside', 'connect']

/** Human labels, for the preview and any future picker. */
export const TESSERACT_MODE_LABELS: Record<TesseractMode, string> = {
  tumble: 'A · Depth tumble',
  dots: 'B · Dissolve to dots',
  inside: 'C · Inside-out',
  connect: 'D · Connect the dots',
}

interface Phases {
  hold: number
  ret: number
  move: number
  grow: number
  spin: 0 | 1
  four: 0 | 1
  dots: boolean
}

/** Phase table, in ms. `hold` is the only timing a caller may override. */
const T: Record<TesseractMode, Phases> = {
  tumble: { hold: 1200, ret: 0, move: 1800, grow: 0, spin: 1, four: 0, dots: false },
  dots: { hold: 1200, ret: 400, move: 1600, grow: 400, spin: 1, four: 1, dots: true },
  inside: { hold: 1200, ret: 400, move: 1600, grow: 400, spin: 0, four: 1, dots: true },
  connect: { hold: 1200, ret: 400, move: 1600, grow: 1100, spin: 1, four: 1, dots: true },
}

const D4 = 2.45
const S = 23

const ease = (u: number): number =>
  u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2
const clamp01 = (x: number): number => Math.max(0, Math.min(1, x))
const hexTriplet = (h: string): number[] => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))
const mix = (a: number[], b: number[], t: number): string =>
  '#' + a.map((v, i) => Math.round(v + ((b[i] ?? 0) - v) * t).toString(16).padStart(2, '0')).join('')

/**
 * Three-way edge rank for `connect`: outer cube (w > 0 at both ends), then the
 * connectors, then the inner cube. The existing `EDGE_KIND` is only two-way
 * (cube vs link), so it cannot express "outer before inner" and is not used here.
 */
function edgeRank([i, j]: [number, number]): number {
  const oi = (VERTICES[i]?.[3] ?? 0) > 0
  const oj = (VERTICES[j]?.[3] ?? 0) > 0
  return oi && oj ? 0 : oi || oj ? 1 : 2
}

const DRAW_ORDER: number[] = EDGES.map((_, n) => n)
  .sort((a, b) => edgeRank(EDGES[a] as [number, number]) - edgeRank(EDGES[b] as [number, number]) || a - b)

function phasesFor(mode: TesseractMode, holdOverride?: number): Phases {
  const base = T[mode]
  return holdOverride == null ? base : { ...base, hold: Math.max(0, holdOverride) }
}

/** One loop of `mode`, in ms. */
export function modeDuration(mode: TesseractMode, holdOverride?: number): number {
  const c = phasesFor(mode, holdOverride)
  return c.hold + c.ret + c.move + c.grow
}

interface Phase {
  L: number
  D: number
  p: number
  g: number
  c: Phases
  growing: boolean
}

function phaseAt(mode: TesseractMode, ms: number, holdOverride?: number): Phase {
  const c = phasesFor(mode, holdOverride)
  const total = c.hold + c.ret + c.move + c.grow
  const m = total > 0 ? ms % total : 0
  let L = 1
  let D = 0
  let p = 0
  let g = 1
  if (m < c.hold) {
    L = 1; D = 0; p = 0
  } else if (m < c.hold + c.ret) {
    const v = ease((m - c.hold) / c.ret)
    L = 1 - v; D = v
  } else if (m < c.hold + c.ret + c.move) {
    L = c.dots ? 0 : 1
    D = c.dots ? 1 : 0
    p = ease((m - c.hold - c.ret) / c.move)
  } else {
    g = c.grow > 0 ? (m - c.hold - c.ret - c.move) / c.grow : 1
    L = ease(g); D = 1 - L; p = 1
  }
  return { L, D, p, g, c, growing: m >= c.hold + c.ret + c.move }
}

type Point = [number, number, number, number]

function project(c: Phases, p: number): Point[] {
  const sp = c.spin
  const b = Math.sin(Math.PI * p)
  const ry = ((45 + 90 * p * sp) * Math.PI) / 180
  const rx = ((-30 + 24 * b * sp) * Math.PI) / 180
  const rz = ((30 - 52 * b * sp) * Math.PI) / 180
  const t4 = (p * c.four * Math.PI) / 2
  const c4 = Math.cos(t4)
  const s4 = Math.sin(t4)
  const cy = Math.cos(ry), sy = Math.sin(ry)
  const cx = Math.cos(rx), sx = Math.sin(rx)
  const cz = Math.cos(rz), sz = Math.sin(rz)
  return VERTICES.map(([vx, vy, vz, vw]) => {
    const X = vx * c4 - vw * s4
    const W = vx * s4 + vw * c4
    const k = (D4 - 1) / (D4 - W)
    const x = X * k
    const y = vy * k
    const z = vz * k
    const x1 = x * cy + z * sy
    const z1 = -x * sy + z * cy
    const y2 = y * cx - z1 * sx
    const z2 = y * sx + z1 * cx
    return [50 + (x1 * cz - y2 * sz) * S, 50 - (x1 * sz + y2 * cz) * S, z2, W]
  })
}

interface Item {
  z: number
  x1: number; y1: number; x2: number; y2: number
  w: number; col: string; cap: string
  hx1: number; hy1: number; hx2: number; hy2: number; hw: number; hcap: string
}

function frame(mode: TesseractMode, ms: number, bgHex: string, fgHex: string, bw: number, holdOverride?: number): Item[] {
  const st = phaseAt(mode, ms, holdOverride)
  if (mode === 'connect' && st.growing) st.D = 1 - ease(clamp01((st.g - 0.6) / 0.4))
  const P = project(st.c, st.p)
  const bg = hexTriplet(bgHex)
  const fg = hexTriplet(fgHex)
  const light = bg.reduce((s, v) => s + v, 0) > 382
  const lo = light ? 0.45 : 0.35
  let zmin = Infinity
  let zmax = -Infinity
  for (const q of P) { zmin = Math.min(zmin, q[2]); zmax = Math.max(zmax, q[2]) }
  const dep = (z: number): number => (z - zmin) / (zmax - zmin || 1)
  const items: Item[] = []

  EDGES.forEach(([i, j], n) => {
    let h = st.L / 2
    if (mode === 'connect' && st.growing) {
      const k = DRAW_ORDER.indexOf(n)
      const slot = 1 / 32
      h = 0.5 * ease(clamp01((st.g - k * slot * 0.75) / (slot * 8)))
    }
    if (h < 0.002) return
    const Pi = P[i] as Point
    const Pj = P[j] as Point
    const z = (Pi[2] + Pj[2]) / 2
    const d = dep(z)
    const oi = Pi[3] > 0.99
    const oj = Pj[3] > 0.99
    let w: number
    let t: number
    if (oi && oj) { w = bw * (0.6 + 0.4 * d); t = lo + (1 - lo) * d }
    else if (!oi && !oj) { w = bw * 0.6; t = lo + 0.1 + 0.35 * d }
    else { w = bw * 0.45; t = lo - 0.05 + 0.3 * d }
    const col = mix(bg, fg, t)
    const gw = w + bw * 0.9
    for (const [s, e] of [[Pi, Pj], [Pj, Pi]] as [Point, Point][]) {
      const ex = s[0] + (e[0] - s[0]) * h
      const ey = s[1] + (e[1] - s[1]) * h
      const h0 = Math.min(0.13, h)
      items.push({
        z, x1: s[0], y1: s[1], x2: ex, y2: ey, w, col, cap: 'round',
        hx1: s[0] + (e[0] - s[0]) * h0, hy1: s[1] + (e[1] - s[1]) * h0,
        hx2: ex, hy2: ey, hw: h > 0.14 ? gw : 0, hcap: 'butt',
      })
    }
  })

  if (st.D > 0.002) {
    for (const q of P) {
      const d = dep(q[2])
      const r = st.D * bw * (0.9 + 1.1 * d)
      items.push({
        z: q[2] + 0.001, x1: q[0], y1: q[1], x2: q[0], y2: q[1],
        w: 2 * r, col: mix(bg, fg, lo + (1 - lo) * d), cap: 'round',
        hx1: q[0], hy1: q[1], hx2: q[0], hy2: q[1], hw: 2 * r + bw * 0.9, hcap: 'round',
      })
    }
  }

  return items.sort((a, b) => a.z - b.z)
}

/** Default stitched order. */
export const TESSERACT_SEQUENCE: TesseractMode[] = ['tumble', 'dots', 'inside', 'connect']

/**
 * Pause on the resting drawing between stitched segments, ms.
 *
 * Each mode natively opens with a 1200 ms hold. Four of those is 4.8 s of the
 * 14.5 s total spent completely still, which reads as four separate clips
 * rather than one piece. 240 ms registers the resting tesseract as a beat
 * instead of a stop. Pass 1200 to restore the original per-mode pacing.
 */
export const SEQUENCE_HOLD_BETWEEN = 240
/** Pause before the first segment, so the shape registers before it moves. */
export const SEQUENCE_HOLD_FIRST = 600

export interface Segment { mode: TesseractMode; hold: number; total: number; start: number }

/**
 * Lay the segments end to end.
 *
 * Stitching needs no crossfade because of a property of the projection: every
 * mode both begins and ends on the same resting drawing. At p=0 the camera is
 * ry=45 deg; at p=1 it is ry=135 deg with a quarter turn in the 4th dimension —
 * and a tesseract is carried onto itself by both, so the two poses are identical
 * on screen. `sin(pi*p)` is 0 at each end, so the other two tilts match as well.
 */
export function buildSequence(
  modes: TesseractMode[] = TESSERACT_SEQUENCE,
  opts: { holdBetween?: number; holdFirst?: number } = {},
): { segments: Segment[]; total: number } {
  const list = modes.filter(m => TESSERACT_MODES.includes(m))
  const use = list.length ? list : TESSERACT_SEQUENCE
  const between = opts.holdBetween ?? SEQUENCE_HOLD_BETWEEN
  const first = opts.holdFirst ?? SEQUENCE_HOLD_FIRST
  let start = 0
  const segments = use.map((mode, i) => {
    const hold = Math.max(0, i === 0 ? first : between)
    const seg: Segment = { mode, hold, total: modeDuration(mode, hold), start }
    start += seg.total
    return seg
  })
  return { segments, total: start }
}

/** Total length of one full pass of a stitched sequence, ms. */
export function sequenceDuration(
  modes: TesseractMode[] = TESSERACT_SEQUENCE,
  opts: { holdBetween?: number; holdFirst?: number } = {},
): number {
  return buildSequence(modes, opts).total
}

export interface MountOptions {
  mode?: TesseractPlayMode
  sequence?: TesseractMode[]
  holdBetween?: number
  holdFirst?: number
  /** Hex #RRGGBB behind the loader. MUST match what it sits on. */
  background?: string
  /** Hex #RRGGBB of the tesseract. */
  color?: string
  /** Base line width in viewBox units (0-100). Defaults by pixel size. */
  lineWidth?: number
  label?: string
  onSegment?: (seg: { mode: TesseractMode; index: number }) => void
  /**
   * How the figure runs.
   *
   *   'loop'   continuous — the loading states
   *   'once'   one full pass, then settle on the resting frame — entrances
   *   'static' the resting frame only — a logo at rest
   *
   * `'static'` is not a loop that happens to be paused. It schedules no
   * animation frame and keeps none scheduled, which is the difference between
   * a header mark that costs nothing and one that costs a frame callback on
   * every screen in the application that shows it.
   *
   * `'once'` settles on frame 0 rather than stopping wherever the clock
   * landed, so an entrance finishes on the logo instead of on an arbitrary
   * rotation.
   */
  play?: 'loop' | 'once' | 'static'
  /**
   * Stretch one pass to this wall-clock duration, ms. Omit for native pacing.
   *
   * The phase table is a set of proportions, not a speed, so this scales the
   * clock the frames are read against rather than editing any phase. A logo
   * turning under a pointer wants the same motion as the loader at roughly a
   * third of the rate: slow enough to read as life rather than as progress,
   * because a mark inverting at loading speed implies something is happening
   * when nothing is.
   */
  periodMs?: number
  /**
   * Zoom about the centre. Same meaning as `TesseractMark`'s prop of the same
   * name, so the placements that pass one keep their existing proportions.
   *
   * The approved artwork is drawn with air around it. That reads as precision
   * at 96px and leaves a 9px glyph inside a 16px icon, which is why the
   * launcher has always zoomed in. Applied to the viewBox rather than to the
   * geometry: the stroke then scales with the figure, so the approved line
   * weights stay in proportion instead of thickening as the mark shrinks.
   */
  fill?: number
}

const NS = 'http://www.w3.org/2000/svg'

/**
 * Mount the animation into `el`. Returns a teardown that cancels the frame,
 * drops the media-query listener and removes the SVG.
 */
export function mountTesseract(el: HTMLElement, opts: MountOptions = {}): () => void {
  const play: TesseractPlayMode = opts.mode ?? 'dots'
  const isSequence = play === 'sequence'
  const single: TesseractMode = TESSERACT_MODES.includes(play as TesseractMode)
    ? (play as TesseractMode)
    : 'dots'
  const seq = isSequence ? buildSequence(opts.sequence ?? TESSERACT_SEQUENCE, opts) : null

  const bg = opts.background ?? '#FFFFFF'
  const color = opts.color ?? '#F5A300'
  const px = el.clientWidth || 48
  /*
   * ── Stroke weight comes from the approved artwork, per display size ──────
   *
   * The supplied brand assets are not one drawing at one weight. They are the
   * same geometry drawn THREE times, with the stroke made heavier as the
   * intended display size gets smaller — because a wireframe that reads at
   * 300px disappears at 20px. Measured over the 64 visible edges of each file,
   * normalised to the figure's own extent (76.26 in all of them), the median
   * stroke is:
   *
   *   tesseract-cube-icon-light/dark/white   large      2.05% of the figure
   *   tesseract-cube-icon-dark-small         small      3.46%
   *   tesseract-cube-favicon                 smallest   4.25%
   *
   * These three constants reproduce exactly those weights at the sizes each
   * variant was drawn for. They are not a visual preference: they are the
   * approved artwork's own ramp, expressed in the engine's units.
   *
   * The earlier values (4.6 / 3.4 / 2.4) were roughly double throughout, which
   * put the FAVICON weight on marks 300px and larger. They replaced a bug in
   * the other direction — a screen-pixel width passed in as a viewBox-unit one,
   * which rendered strokes at 0.28 device pixels — so the lesson is that this
   * number has a correct value, not a safe direction to err in.
   *
   * If these are ever retuned, re-derive them from the artwork rather than by
   * eye, and keep the ratio to `MAX_WIDTH_RATIO` below in mind: the clamp that
   * prevents clipping is computed from `bw`, so a heavier stroke buys a
   * slightly tighter zoom.
   */
  const bw = opts.lineWidth ?? (px < 64 ? 2.40 : px < 160 ? 1.95 : 1.16)

  /*
   * Zoom about the centre, as a viewBox window rather than scaled geometry —
   * CLAMPED so it can never cut the figure.
   *
   * The clamp is not defensive tidiness; it fixes a shipped defect. Callers
   * inherited `fill={1.5}` from the August mark, whose projection sat small in
   * its frame and needed enlarging. The approved December cube already spans
   * 11.87..88.13 of the 100 window — about 76% of it — so the same 1.5 cropped
   * a window of 16.67..83.33 and sliced the corners off the cube at every logo
   * placement.
   *
   * A caller asking for more zoom than the drawing can give now gets the
   * tightest window that still contains it, rather than a quietly truncated
   * mark. Half the widest stroke is included, since a stroke straddles its
   * path and a round cap extends past the endpoint.
   */
  /*
   * The bound is the ANIMATED envelope, not the resting one.
   *
   * At rest the figure spans 11.87..88.13 — a half-extent of 38.13 — and an
   * earlier version of this clamp used that number. It was wrong in a way that
   * only showed once something moved: measured over 891 rendered frames of the
   * stitched sequence, the figure sweeps 4.58..95.42, a half-extent of 45.42.
   * The growing modes push well past the resting silhouette, so a window sized
   * to the resting figure clips the moving one. A mark that is correct when
   * still and clipped while turning is worse than one that is simply small.
   *
   * Half the widest stroke is added on top, since a stroke straddles its path
   * and a round cap runs past the endpoint. The depth ramp takes the widest
   * stroke to roughly 1.9x the base.
   *
   * The arithmetic lands near 1.0, which is the real conclusion: the approved
   * artwork is drawn for the full 0..100 window and there is no headroom to
   * zoom into. `fill` therefore does almost nothing for this figure — which is
   * correct, and better stated here than discovered again as a clipped corner.
   */
  const ANIMATED_HALF_EXTENT = 45.42     // (95.42 - 4.58) / 2, measured
  const MAX_WIDTH_RATIO = 1.9            // widest depth-ramped stroke / base
  const safeHalf = ANIMATED_HALF_EXTENT + (bw * MAX_WIDTH_RATIO) / 2
  const requested = opts.fill && opts.fill > 0 ? opts.fill : 1
  const maxZoom = 50 / safeHalf
  const fillZoom = Math.min(requested, maxZoom)
  const vbSize = 100 / fillZoom
  const vbOrigin = 50 - vbSize / 2

  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', `${vbOrigin} ${vbOrigin} ${vbSize} ${vbSize}`)
  svg.setAttribute('width', '100%')
  svg.setAttribute('height', '100%')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', opts.label ?? 'Loading')
  svg.style.display = 'block'
  const g = svg.appendChild(document.createElementNS(NS, 'g'))
  el.appendChild(svg)

  const pool: [SVGLineElement, SVGLineElement][] = []
  let lastSegment = -1

  function resolve(ms: number): { mode: TesseractMode; local: number; hold?: number } {
    /*
     * Single-mode playback honours `holdFirst` as its per-cycle resting
     * interval. Without this the option was silently ignored outside sequence
     * mode, which is exactly the case the application loaders use: Mode A's
     * native 1200ms hold is right when it opens a stitched film, and far too
     * long when the same animation is the thing standing between someone and
     * their dashboard. 400ms is the approved loader figure.
     *
     * It applies on every cycle, not just the first, because a loader loops:
     * the "initial" rest recurs once per revolution, and leaving the later ones
     * at 1200ms would reintroduce the dead air this removes.
     */
    if (!seq) return { mode: single, local: ms, hold: opts.holdFirst }
    const m = ((ms % seq.total) + seq.total) % seq.total
    let idx = seq.segments.length - 1
    for (let k = 0; k < seq.segments.length; k++) {
      const s = seq.segments[k] as Segment
      if (m < s.start + s.total) { idx = k; break }
    }
    const s = seq.segments[idx] as Segment
    if (idx !== lastSegment) {
      lastSegment = idx
      opts.onSegment?.({ mode: s.mode, index: idx })
    }
    return { mode: s.mode, local: m - s.start, hold: s.hold }
  }

  function draw(ms: number): void {
    const at = resolve(ms)
    const items = frame(at.mode, at.local, bg, color, bw, at.hold)
    while (pool.length < items.length) {
      const gap = g.appendChild(document.createElementNS(NS, 'line'))
      const ln = g.appendChild(document.createElementNS(NS, 'line'))
      gap.setAttribute('stroke', bg)
      pool.push([gap, ln])
    }
    pool.forEach(([gap, ln], n) => {
      const it = items[n]
      if (!it) {
        gap.setAttribute('stroke-width', '0')
        ln.setAttribute('stroke-width', '0')
        return
      }
      gap.setAttribute('x1', String(it.hx1)); gap.setAttribute('y1', String(it.hy1))
      gap.setAttribute('x2', String(it.hx2)); gap.setAttribute('y2', String(it.hy2))
      gap.setAttribute('stroke-width', String(it.hw)); gap.setAttribute('stroke-linecap', it.hcap)
      ln.setAttribute('x1', String(it.x1)); ln.setAttribute('y1', String(it.y1))
      ln.setAttribute('x2', String(it.x2)); ln.setAttribute('y2', String(it.y2))
      ln.setAttribute('stroke-width', String(it.w)); ln.setAttribute('stroke', it.col)
      ln.setAttribute('stroke-linecap', it.cap)
    })
  }

  /*
   * `matchMedia` is optional, and the fallback is deliberately "animate".
   *
   * Calling it unguarded crashed the component in any environment that does not
   * implement it -- jsdom first, but the same would apply to an older embedded
   * webview. Because this loader IS the boot screen, that was not a degraded
   * animation: React unmounted the tree and the application showed nothing. The
   * unit suite caught it, which is the whole reason the loader has one.
   *
   * When the query is unavailable the preference cannot be read, so the choice
   * is which way to fail. It animates: treating an unknown preference as
   * "reduce" would silently freeze the loader for everyone on such a browser,
   * and a still mark is indistinguishable from a hung application. A real
   * reduced-motion user on a browser without matchMedia is the rarer case, and
   * the static fallback is still reachable through the OS compositor.
   */
  const mm = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null
  const reduce: Pick<MediaQueryList, 'matches'> & {
    addEventListener?: MediaQueryList['addEventListener']
    removeEventListener?: MediaQueryList['removeEventListener']
  } = mm ?? { matches: false }
  let raf = 0
  /*
   * A looping figure reads the SHARED epoch, not its own mount time.
   *
   * A cold boot passes through three of these — the pre-JS splash, the app
   * shell's loader and then a page's — and each handover would visibly snap
   * the cube back to its resting frame if every mount started its own clock.
   * Reading one epoch means a mark that appears at t=3.2s draws frame 3.2s and
   * the figure simply carries on turning.
   *
   * An entrance is the exception and keeps its own start, because 'once' is
   * defined relative to the moment it appeared.
   */
  let t0 = EPOCH
  // `play` is already taken in this scope for the MODE being played, so the
  // run style gets its own name rather than shadowing it.
  const runStyle = opts.play ?? 'loop'
  const onePass = runStyle === 'once'
  /*
   * One native pass: the whole stitched sequence when there is one, otherwise
   * the single mode's own loop. Read from the same functions that schedule the
   * frames, so a timing change cannot leave an entrance cutting off early or
   * hanging past its end.
   *
   * Declared before the two values derived from it. A `const` referenced above
   * its declaration throws at run time rather than reading as undefined, and
   * this file is on the boot path.
   */
  const nativeMs = seq ? seq.total : modeDuration(single, opts.holdFirst)
  const passMs = onePass ? nativeMs : 0
  const rate = opts.periodMs && opts.periodMs > 0 ? nativeMs / opts.periodMs : 1
  const tick = (now: number): void => {
    const ms = (now - t0) * rate
    if (onePass && ms >= passMs) { draw(0); raf = 0; return }
    draw(ms)
    raf = requestAnimationFrame(tick)
  }
  const start = (): void => {
    cancelAnimationFrame(raf)
    raf = 0
    // Reduced motion and 'static' land in the same place by different routes:
    // one is the reader's instruction, the other the caller's.
    if (runStyle === 'static' || reduce.matches) { draw(0); return }
    t0 = onePass ? performance.now() : EPOCH
    raf = requestAnimationFrame(tick)
  }
  reduce.addEventListener?.('change', start)
  draw(0)
  start()

  return () => {
    cancelAnimationFrame(raf)
    reduce.removeEventListener?.('change', start)
    svg.remove()
  }
}
