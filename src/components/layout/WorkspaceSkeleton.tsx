/*
 * The tab-content placeholder for the cold-boot window.
 *
 * ── What it is standing in for ──────────────────────────────────────────────
 *
 * `DashboardPage` used to render `null` behind an opaque full-screen overlay
 * until auth, the organization resolve and the pilot-flags query had all
 * settled. That is why FCP and LCP were the same event at 10,608 ms: nothing
 * painted progressively, the overlay faded and the whole application arrived
 * at once.
 *
 * Only two of those three gates have anything to do with what the page looks
 * like. The chrome -- header, rails, background, theme -- never depended on
 * the pilot decision, so it no longer waits for it. This fills the space the
 * chrome frames while the decision resolves.
 *
 * ── Why the geometry is written down ───────────────────────────────────────
 *
 * A skeleton of the wrong height turns a 10.6-second blank into a
 * 10.6-second blank followed by a layout shift, which measures better and
 * feels worse. Cumulative layout shift across this swap is the metric that
 * catches this component failing at its one job.
 *
 * So the proportions here are taken from the dashboard feed this most often
 * precedes: a heading block, then cards in a single column. It cannot match
 * every tab type -- a chart page and a notes page are different shapes -- and
 * it does not try to. It matches the common case and keeps a neutral,
 * non-committal shape for the rest, which is why nothing here is labelled or
 * card-bordered: a wrong-shaped grey block reads as loading, a wrong-shaped
 * CARD reads as the product drawing the wrong thing.
 *
 * ── Honest limit ───────────────────────────────────────────────────────────
 *
 * This addresses roughly the first 1.8 seconds of the wait, which is where
 * the JavaScript finishes. The remaining ~8.8 seconds is network and
 * sequencing -- the duplicate requests and the sequential rounds -- and no
 * skeleton improves it. It is a perceived-performance change and should be
 * described as one.
 */

/** One placeholder row. Varied widths so a column of these does not read as a
 *  progress bar. */
function Line({ width, className = '' }: { width: string; className?: string }) {
  return (
    <div
      className={`h-3.5 rounded bg-gray-200 animate-pulse dark:bg-gray-700 ${className}`}
      style={{ width }}
    />
  )
}

export function WorkspaceSkeleton() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6" aria-hidden="true">
      {/* Heading block: matches the feed's title and its one-line summary. */}
      <div className="mb-8 space-y-3">
        <div className="h-6 w-48 rounded bg-gray-200 animate-pulse dark:bg-gray-700" />
        <Line width="70%" />
      </div>

      {/* Cards. Three is the number that fits a typical viewport without the
          list running off the fold -- a fourth would animate below the screen
          and cost paint for nothing. */}
      <div className="space-y-4">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="rounded-lg border border-gray-100 p-4 dark:border-gray-800"
          >
            <div className="mb-3 flex items-center gap-3">
              <div className="h-8 w-8 flex-shrink-0 rounded-full bg-gray-200 animate-pulse dark:bg-gray-700" />
              <Line width={['40%', '32%', '46%'][i]} />
            </div>
            <div className="space-y-2">
              <Line width="100%" />
              <Line width={['88%', '94%', '76%'][i]} />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
