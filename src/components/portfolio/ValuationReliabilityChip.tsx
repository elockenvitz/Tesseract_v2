/*
 * The visible end of the corporate-action safeguard.
 *
 * ── Why this is a chip and not a banner ───────────────────────────────────
 *
 * Three of the four states are ambient conditions rather than events: the
 * registry being unreachable, or a holding being unpriced, can persist for
 * days. A banner that reappears on every render of every portfolio during a
 * registry outage gets dismissed, then ignored, and then the one that matters
 * is ignored with it. That is the same alert-fatigue failure that let a
 * four-night ingestion outage pass unnoticed behind an already-red check.
 *
 * So this follows the pattern the positions tab already uses for its
 * `unpricedCount`: a small coloured span next to the figure it qualifies,
 * carrying the full sentence in a `title`. It sits beside the number rather
 * than on top of the page, and it is absent entirely when nothing is wrong.
 *
 * ── Why `affected` looks different from `unverified` ──────────────────────
 *
 * They are different claims and must not look alike. `unverified` means
 * nothing is known; `affected` means something specific is wrong and is
 * named. Rendering both in the same amber would tell a reader that a
 * confirmed problem and an unavailable check deserve the same attention.
 */
import type { ValuationReliability } from '../../lib/portfolio/valuation-reliability'

/** Per-state colour. `affected` is the only one that is a confirmed defect. */
const TONE: Record<ValuationReliability['level'], string> = {
  affected: 'text-rose-600 dark:text-rose-400',
  unverified: 'text-amber-600 dark:text-amber-500',
  verified: 'text-amber-600 dark:text-amber-500',
}

interface Props {
  reliability: ValuationReliability
  /** Extra classes, so a caller can match its own row density. */
  className?: string
}

/**
 * A discreet qualifier for a figure, or nothing at all.
 *
 * Renders null when `chip` is null, which is the `verified` and complete
 * case. A surface can therefore place this unconditionally beside a total
 * without a guard of its own.
 */
export function ValuationReliabilityChip({ reliability, className = '' }: Props) {
  if (!reliability.chip) return null
  return (
    <span
      className={`text-[10px] font-medium ${TONE[reliability.level]} ${className}`.trim()}
      title={reliability.note ?? undefined}
      data-testid="valuation-reliability-chip"
      data-level={reliability.level}
    >
      {reliability.chip}
    </span>
  )
}

/**
 * The marker for one affected holding's row.
 *
 * Deliberately narrow: a row has far less width than a header, so this is a
 * short word with the explanation in the `title` rather than the sentence
 * inline. It names the symbol in the tooltip so the marker is still
 * self-explanatory when read on its own.
 */
export function AffectedRowMarker({
  symbol,
  className = '',
}: {
  symbol?: string | null
  className?: string
}) {
  const who = symbol ? symbol : 'This holding'
  return (
    <span
      className={`text-[10px] font-medium text-rose-600 dark:text-rose-400 ${className}`.trim()}
      title={
        `${who} has a verified corporate action that has not been applied to ` +
        'the share count, so it is not valued here and is excluded from the ' +
        'book total. Its value is unknown, not zero.'
      }
      data-testid="affected-row-marker"
    >
      Corporate action
    </span>
  )
}
