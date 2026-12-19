/**
 * The attribution the logo provider's free Community plan requires.
 *
 * Their terms are specific about placement, and the specifics are the whole
 * reason this is a component rather than a line of text someone pastes once:
 *
 *   - It must be on the PRODUCTION site. A link on localhost or staging does
 *     not satisfy it.
 *   - It must be on a page anyone can open WITHOUT LOGGING IN. A link behind
 *     the sign-in wall does not count, which rules out the app shell, the
 *     dashboard and every surface that actually shows logos.
 *   - It must be visible to users -- a footer, an about page, or near a grid
 *     of logos.
 *
 * So this belongs in the public marketing/legal footer, not in the
 * application chrome. Any link to logo.dev passes their check, so the wording
 * is ours; the href is not.
 *
 * It renders unconditionally. Gating it on whether logos happen to be present
 * would make the obligation disappear exactly when a build has logos but an
 * empty manifest, which is the state most likely to ship unnoticed.
 */
export function LogoAttribution({ className }: { className?: string }) {
  return (
    <a
      href="https://logo.dev"
      target="_blank"
      rel="noopener noreferrer"
      className={className ?? 'text-xs text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'}
      data-testid="logo-attribution"
    >
      Logos provided by Logo.dev
    </a>
  )
}
