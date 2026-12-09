/**
 * Whether a simulated position's ACHIEVED weight needs saying out loud.
 *
 * ── The gap this closes ──────────────────────────────────────────────────
 *
 * `normalizeSizing` already computes both numbers and has for some time:
 *
 *   target_weight    the weight that was INSTRUCTED
 *   achieved_weight  the weight the position actually REACHES, after share
 *                    rounding and after the pro-forma adjustment for an
 *                    execution price that differs from the valuation price
 *
 * Its own comment says why: "A target is not achieved merely because it was
 * displayed, so this is computed rather than assumed."
 *
 * And then nothing read it. `achieved_weight` had exactly three references in
 * the entire repository -- the line that computes it, the line that types it,
 * and a sentence in a comment. No consumer, no test. Trade Lab's card,
 * labelled "Simulation Result", printed `target_weight`: the instruction,
 * presented as the outcome.
 *
 * So the engine knew the difference and kept the answer; no surface asked.
 *
 * ── When it is worth showing ─────────────────────────────────────────────
 *
 * Not always. Share rounding means the two almost never agree to the last
 * decimal, and a second number that differs in the eighth place is noise that
 * teaches a reader to ignore the row.
 *
 * The rule here is the only one that needs no threshold argument: show the
 * achieved weight when it would PRINT DIFFERENTLY at the precision the
 * surface displays. If both round to 6.08%, there is one number and showing
 * it twice says nothing. If the instruction reads 6.08% and the position
 * reaches 5.86%, that is the whole point.
 *
 * This deliberately has no opinion about whether a divergence is acceptable.
 * It is a disclosure rule, not a tolerance: the desk decides what is material
 * to them, and cannot do that without seeing it.
 */

export interface WeightDisclosure {
  /** The weight as instructed. */
  instructed: number
  /** The weight the position reaches. */
  achieved: number
  /**
   * True when the two differ at the displayed precision, so the surface
   * should print both. False when one number tells the whole story.
   */
  diverges: boolean
}

/**
 * @param instructed `computed.target_weight`
 * @param achieved   `computed.achieved_weight`
 * @param decimals   the precision the surface prints at, default 2
 */
export function weightDisclosure(
  instructed: number | null | undefined,
  achieved: number | null | undefined,
  decimals = 2,
): WeightDisclosure | null {
  if (instructed == null || !Number.isFinite(instructed)) return null

  /*
   * No achieved weight is not the same as "it matched".
   *
   * `achieved_weight` is null when the pro-forma total is not positive --
   * a book being fully liquidated, say. Reporting `diverges: false` there
   * would claim agreement that was never computed, so the caller gets
   * nothing and shows the instruction alone, unannotated.
   */
  if (achieved == null || !Number.isFinite(achieved)) return null

  const atPrecision = (n: number) => n.toFixed(decimals)

  return {
    instructed,
    achieved,
    diverges: atPrecision(instructed) !== atPrecision(achieved),
  }
}
