/**
 * The signal card contract.
 *
 * One shape that every card type renders from. No card component reads from
 * the database, and no card component special-cases a type — if a type will
 * not map, the contract is wrong and changes here rather than growing a
 * branch in the component. That rule is the entire point: the seven card
 * components that exist today each invented their own header, their own
 * action bar and their own idea of what a card is, because there was never a
 * contract to drift from.
 *
 * Builders return {@link CardResult}, not a card. A card that would display a
 * contradiction is not a card to be filtered later — it is a suppression with
 * a reason, and making that unrepresentable at the type level is the only way
 * "no card renders a null or contradictory value" survives the next card type
 * somebody adds.
 */

export type Severity = 'critical' | 'attention' | 'informational'

/** Drives the accent rail. Four surfaces, deliberately few. */
/**
 * `desk` is what a colleague said, as opposed to what the data noticed.
 *
 * The other four surfaces are all machine observations — a weight, a target, a
 * price, a queue. The ideas feed carries human posts, and folding them into
 * `research` would have made the surface word meaningless on exactly the cards
 * where provenance matters most: "Priya thinks this" and "the book is 6.2%
 * overweight" are not the same kind of claim and should not wear the same
 * badge.
 */
export type Surface = 'risk' | 'research' | 'workflow' | 'market' | 'desk'

/**
 * Discriminated union of every card type.
 *
 * `conviction_undersized` and `conviction_oversized` are separate members
 * rather than one type with a direction: they are opposite claims, with
 * opposite metric polarity and opposite primary actions. Merging them is what
 * produced a four-variant component that could not be reasoned about.
 */
export type SignalType =
  // risk
  | 'active_risk'
  | 'crowding'
  | 'conviction_undersized'
  | 'conviction_oversized'
  // research
  | 'recommendation'
  /**
   * The price against the analyst's own scenario ladder.
   *
   * The richest data in the product and, until now, the least used: targets
   * are stored one row per scenario with a probability, so a name carries a
   * bear/base/bull spread and a probability-weighted expected value. Every
   * other surface reduces that to a single number and throws the shape away.
   */
  | 'scenario_gap'
  | 'research_stale'
  | 'no_research'
  | 'target_hit'
  | 'target_expired'
  /**
   * Held, sized, and nobody has ever put a number on it.
   *
   * Distinct from `no_research`, which is about the absence of written work.
   * A name can be covered thoroughly in notes and still have no price anyone
   * would defend, and that is a different gap with a different fix: the first
   * needs somebody to write, the second needs somebody to commit to a figure.
   * Merging them would mean the card could not name what is actually missing.
   *
   * Distinct from `target_expired` for the same reason in the other direction:
   * an expired view was at least a view once, and the card can put the old
   * number on the axis. This one has nothing to draw a line at.
   */
  | 'no_target'
  /**
   * Observations about the team's own attention, rather than about a position.
   *
   * Added rather than forced into an existing member: "three analysts are on
   * this name this week" is not crowding (that is portfolios), and "two people
   * disagree about it" is not stale research. Mapping them onto near-misses
   * would have made the type meaningless for ranking and dedupe, which is the
   * failure the contract exists to prevent.
   */
  | 'team_focus'
  /**
   * Who is responsible for this name, and is that coverage adequate.
   *
   * ── Why this is not `awaiting_review` or `project_overdue` ───────────────
   *
   * It was both, by accident. `collectNeglectedCoverage` raises an item for a
   * name the reader covers and has not contributed to in three weeks, and it
   * carries `attention_type: 'action_required'` — which `ATTENTION_TYPE` maps
   * to `project_overdue`, so the chip read "Overdue". A deadline nobody set had
   * apparently been missed.
   *
   * Coverage asks a question no other family asks: not what work is late, not
   * which judgment needs revisiting, not what new research arrived, but who is
   * answerable for this investment and whether that is still true. It gets its
   * own type because the reader has to be able to see it, filter to it, and
   * turn it off.
   */
  | 'coverage_gap'
  /**
   * Posts, not observations — the ideas feed.
   *
   * These were the last kinds rendering outside the contract, through
   * `ReelsFeedItem` and the old `FeedTileHeader`, which is why the mobile feed
   * still looked like two products: a colleague's trade idea sat next to an
   * active-risk card wearing entirely different furniture.
   *
   * They are separate members rather than one `post` type for the same reason
   * conviction is split in two: a pair trade has two legs and a thesis update
   * has a prior version, so they rank, dedupe and render differently. One type
   * with a `kind` field is the four-variant component the contract exists to
   * prevent.
   */
  | 'thought'
  | 'trade_idea'
  | 'pair_trade'
  | 'research_note'
  | 'thesis_update'
  | 'discussion'
  | 'thesis_conflict'
  /** A dated event approaching on a name the desk follows, not only earnings. */
  | 'catalyst_ahead'
  // workflow
  | 'project_overdue'
  | 'awaiting_review'
  /**
   * Work the reader themselves parked, now due back.
   *
   * ── Why this is its own type ─────────────────────────────────────────────
   *
   * Every other member of this union is an OBSERVATION: the data noticed a
   * gap, a drift, a deadline. This one is a PROMISE BEING KEPT — a person set
   * a date and asked to be shown this on it. The claim is not "we think you
   * should look at this" but "you told us to".
   *
   * Folding it into `awaiting_review` would lose exactly that. Awaiting
   * review is work owed to somebody else and inferred from a queue; this is
   * work owed to yourself and recorded as an obligation row. They want
   * different copy, different severity and a different question, and a reader
   * who cannot tell them apart learns to distrust both.
   *
   * It is also NOT `research_stale`. Staleness is the system's opinion about
   * neglect; a parked idea is the opposite of neglected — somebody made a
   * decision about when to return to it. Treating the two the same is how a
   * product nags people for following their own plan.
   */
  | 'ready_to_revisit'
  // market
  | 'news'
  | 'unusual_move'
  | 'earnings_ahead'
  | 'earnings_result'
  | 'corporate_action'
  | 'economic_release'

/**
 * Where a displayed number came from, and how much to trust it.
 *
 * Carried per number rather than per card because a single card routinely
 * mixes vintages: a live quote, a target set in March, a weight computed from
 * a holdings snapshot two weeks old. One card-level timestamp would have to
 * misrepresent two of the three.
 */
export type NumberSource =
  /** Live market quote. */
  | 'quote'
  /** portfolio_holdings — an upload-time mark carried forward nightly, NOT
   *  a live price. Valid for weights, never for comparison to a quote or a
   *  target. See docs/tickets/holdings-freshness.md. */
  | 'holdings'
  /** Stored in the product by a person — a target, a rating, an estimate. */
  | 'stated'
  /** Derived from other numbers on this card. */
  | 'computed'

/**
 * The word on the card's own pill, when the TYPE is too broad to be truthful.
 *
 * ── Why this exists, and why it is not the usual answer ───────────────────
 *
 * `KIND_LABEL` maps one label per `SignalType`, and that is right almost
 * everywhere: a type is one kind of finding, so one word describes it. It
 * serves three levels at once — the card pill, the Curate filter list, and the
 * empty-state sentence — and that economy is what keeps the vocabulary from
 * drifting between them.
 *
 * The Research family broke the assumption rather than the economy. Two types
 * carry five framings, and the type-level label is FALSE for one member of
 * each: `research_stale` reads "Unreviewed change" over a card whose entire
 * content is that nothing changed, and `no_research` reads "No thesis" over a
 * name whose thesis is written and whose other two sections are not.
 *
 * Splitting the types would have been the wrong fix — the audit argued that at
 * length, and the action, the panes and the reader's task really are shared. So
 * the CARD may name itself more precisely while the TYPE keeps the broad word
 * the filter needs. Two semantic levels, which is what they always were.
 *
 * Optional, and absent on every other builder, so nothing else changes.
 */
export interface CardMetric {
  /** Preformatted for display — the builder owns units and precision. */
  value: string
  label: string
  direction?: 'good' | 'bad' | 'neutral'
  source: NumberSource
  /** ISO. Rendered in the eyebrow whenever the number is shown. */
  asOf: string
  /**
   * Where the vintage came from, when `source` alone does not say.
   *
   * A `computed` number inherits the provenance of its stalest input. The
   * recommendation delta is computed from a holdings snapshot, so it is a
   * snapshot number and must be marked as one — reading the "book" prefix off
   * `source === 'holdings'` showed it as a bare date and implied a currency it
   * does not have.
   *
   * Omitted when `source` is self-describing.
   */
  vintage?: NumberSource
}

/**
 * What the eyebrow should call this number's age.
 *
 * The one place the "book" prefix is decided, so a fourth card type cannot
 * reintroduce the bug by checking `source` directly.
 */
export function vintageOf(metric: CardMetric): NumberSource {
  return metric.vintage ?? metric.source
}

export type EntityKind =
  | 'asset'
  | 'portfolio'
  | 'project'
  | 'person'
  | 'idea'
  /** A subject that is not an object in the book — a CPI print, an index
   *  level. Added because economic releases are about nothing the product
   *  owns, and making `entity` nullable would break dedupeKey, which needs
   *  it. */
  | 'market'

export interface CardEntity {
  kind: EntityKind
  id: string
  name: string
  ticker?: string
}

/**
 * A book the position sits in, with whatever the source could tell us.
 *
 * Weight is optional and frequently absent: `TargetBreach` and `StaleTarget`
 * carry portfolio NAMES and no sizes at all. A row with no weight shows the
 * name alone rather than a zero, because "0.0%" is a claim and silence is not.
 */
export interface PortfolioRef {
  id?: string
  name: string
  weightPct?: number
  valueUsd?: number
  /** Weight against the benchmark, where the card's source knows one. */
  activePct?: number
  /**
   * The index's weight in this book's benchmark.
   *
   * `undefined` and `null` are different answers and both are honest:
   * `undefined` means the source did not supply one, `null` means the book has
   * NO benchmark file, so "active" is undefined rather than equal to the
   * position. A real `0` means the file exists and does not list the name —
   * the whole position is active. None of the three may render as "0.0%"
   * except the last.
   */
  benchmarkPct?: number | null
}

export interface CardContextChip {
  label: string
  href?: string
  /**
   * The books behind the label, for inline disclosure.
   *
   * "In 2 portfolios" was inert text stating a number the reader immediately
   * wanted to expand, and a single portfolio name was a link that navigated
   * away from the card on the first tap. Both are the same mistake: the answer
   * to "which ones, and how big" is small enough to show in place, and leaving
   * the feed to find it costs the reader their position in it.
   *
   * Present means the chip discloses. Navigation still exists and is now an
   * explicit action per row rather than a side effect of touching a label.
   */
  portfolios?: PortfolioRef[]
}

export type EvidenceKind =
  | 'none'
  | 'sparkline'
  | 'peer_bar'
  | 'timeline'
  /** The scenario ladder: every case as a marker on a price axis, with the
   *  live price against them. The one chart on this surface that carries the
   *  argument rather than decorating it — the spread IS the claim. */
  | 'scenario_ladder'

export interface EvidenceAnnotation {
  date: string
  label: string
  /** `horizon` marks a deadline — the end of a target's stated timeframe, a
   *  catalyst date — as distinct from `event`, which marks something that
   *  happened. Stale-target and catalyst-countdown both need the former. */
  kind: 'entry' | 'target' | 'thesis' | 'event' | 'horizon'
}

export interface CardEvidence {
  kind: EvidenceKind
  data: unknown
  annotations?: EvidenceAnnotation[]
}

export interface CardAction {
  id: string
  label: string
  /** Resolvable without navigation. A `false` here should be rare and
   *  deliberate — leaving the feed to act is the failure this surface exists
   *  to avoid. */
  inline: boolean
  /**
   * Extra routing context this action needs, merged into `FeedActionContext`.
   *
   * ── The drift this closes ─────────────────────────────────────────────────
   *
   * `resolveFeedAction` is called from two places: the BUILDER, to check that
   * a contextual label has a destination behind it, and `SignalCardSection`,
   * to actually go there. They were passing different contexts — the builder
   * had the research item, the card surface had only the asset — so
   * `open_research` type-checked, declared a label, passed the routability
   * guard, and then at tap time resolved down its fallback branch into the
   * targets sheet. The button was honest at build time and wrong at run time.
   *
   * Anything an action needs to resolve therefore travels ON the action, where
   * both call sites can see it, rather than being assembled independently at
   * each one.
   */
  route?: {
    research?: { id?: string | null; kind?: 'note' | 'thought' | null; title?: string | null } | null
    /**
     * The pipeline idea this action opens.
     *
     * Needed because a card's ENTITY is the asset, and one asset carries
     * several ideas — so "open the idea" cannot be recovered from the
     * entity, and a surface that tried would open an arbitrary one. The
     * parked-work card is the first producer with a destination its entity
     * does not name; see `builders/readyToRevisit`.
     */
    idea?: { tradeQueueItemId: string } | null
  }
}

export interface CardActions {
  /** Exactly one. A card with no primary action is a card with no point. */
  primary: CardAction
  /**
   * 0–2 inline actions that are genuinely worth a button.
   *
   * Snooze and dismiss are NOT among them. They were, and four buttons on a
   * 390px row gave triage the same visual weight as the decision the card
   * exists to prompt — while also being the reason the row overflowed on
   * Linux font metrics. Housekeeping belongs in `menu`.
   */
  quick: CardAction[]
  /**
   * Overflow, behind the ⋯ control. Snooze, dismiss, and "why am I seeing
   * this" live here. Always non-empty: a card you cannot get rid of is a card
   * that trains people to scroll past the surface.
   */
  menu: CardAction[]
  /** Always present, always last, always navigates. */
  open: { label: string; href: string }
}

export interface CardProvenance {
  actor?: { name: string; avatarUrl?: string }
  /** When the underlying thing happened. */
  occurredAt: string
  /**
   * Human-readable, machine-generated: "You hold this in 3 portfolios and
   * have not written on it since March."
   *
   * Shown behind "Why am I seeing this". Not decoration — a proactive surface
   * that cannot explain itself trains people to distrust it.
   */
  reason: string
}

export interface CardExpiry {
  staleAfterDays: number
  /** ISO. A date after which the card resolves itself — an earnings date, a
   *  target horizon. */
  autoResolveOn?: string
}

export interface SignalCard {
  id: string
  type: SignalType
  surface: Surface
  severity: Severity
  /**
   * The card's own pill, overriding `KIND_LABEL[type]`.
   *
   * See the note above `CardMetric`. Only set where one type carries several
   * genuinely different findings and the type-level word would be false for
   * this one. Everything else leaves it absent and reads from the map.
   */
  kindLabel?: string
  /**
   * The claim and its qualifier, as a sentence — and NOT the number.
   *
   * "MSFT is your largest overweight in Core Equity", not "ACTIVE RISK" and
   * not "MSFT is a +3.1% overweight". The headline states what is true; the
   * metric block below it carries the figure.
   *
   * This rule replaces "a full sentence containing the number", which put the
   * same value on screen twice in 22px and then again in 38px directly
   * beneath. For any card resting on a single number — which is most of them
   * — the two are guaranteed to collide.
   *
   * A second dimension that genuinely helps the reader (the 6.2% position
   * behind a +3.1% active weight) belongs in `body`, never in `metric`.
   */
  headline: string
  /** The one number the decision turns on. Null when the claim is not
   *  numeric — a coverage gap, an overdue project. */
  metric: CardMetric | null
  /** One or two sentences: why it matters now, what happens if ignored. Not
   *  a restatement of the headline. */
  body: string
  /**
   * The question the card is actually asking, in the reader's words.
   *
   * ── Why this is a field and not part of `body` ────────────────────────────
   *
   * A card has three jobs and the first two were already separated: the
   * headline says WHAT HAPPENED, the metric says WHY IT MATTERS. The third —
   * what the reader is being asked to think about — had no home, so it was
   * either buried in the last clause of the body or living inside a response
   * control the reader had to scroll to before they knew a question existed.
   *
   * On a phone that ordering is the whole problem. A reader scanning a feed
   * decides whether to engage in about a second, and "has the investment view
   * changed?" is the line that earns the engagement. It has to be legible
   * above the fold, in its own right, at a glance.
   *
   * Kept short deliberately: one interrogative sentence. Anything longer is
   * body copy wearing a question mark.
   *
   * Optional because not every card asks something. A news card reports; an
   * economic release reports. Inventing a question for those would train the
   * reader to ignore the line on the cards that genuinely have one.
   */
  prompt?: string
  entity: CardEntity
  /**
   * The ONE book this card's claim is about, as identity.
   *
   * ── Why this field exists ────────────────────────────────────────────────
   *
   * `selectionFor` used to resolve a card's portfolio with
   * `(card as unknown as { books?: {id,name}[] }).books?.[0]`. No builder has
   * ever emitted a `books` field and `SignalCard` never declared one, so the
   * read returned `undefined` for every card of every family -- and the
   * `as unknown` cast is what kept the typechecker from saying so. Every
   * selection therefore carried `portfolioId: null`, and the surfaces
   * downstream filled the hole with the LARGEST position across all books,
   * which named Concentrated Quality on a Global Equity Core request and
   * inverted the direction of the trade.
   *
   * So this is identity, not a label. `context` already carries the book's
   * NAME as a presentation chip, and `lib/desktop-ideas/selection.ts`
   * documents at length why branching on a presentation string is not
   * allowed. An id and a name together are what a router may act on.
   *
   * Optional because most families argue about a name across the whole desk
   * rather than about one book. Present means "this claim belongs to exactly
   * this book". Absent means the card makes no per-book claim, and a consumer
   * must represent that as UNKNOWN rather than substituting a book of its
   * own choosing.
   */
  book?: PortfolioRef
  context: CardContextChip[]
  /** Omitted entirely, or `kind: 'none'`, unless the evidence changes the
   *  decision. Charts require an argument to appear, not an argument to
   *  suppress. */
  evidence?: CardEvidence
  actions: CardActions
  provenance: CardProvenance
  expiry: CardExpiry
  /**
   * type + entity + trigger period. Identifies *the same claim recurring*,
   * and nothing else.
   *
   * Explicitly NOT the one-card-per-entity-per-day cap: two different claims
   * about one name are competitors to be ranked, and collapsing them here
   * would silently drop the loser instead of demoting it to a secondary line.
   */
  dedupeKey: string

  /**
   * The capital issue this card is, where it is one.
   *
   * ── Why the card has to say so ────────────────────────────────────────────
   *
   * A held position outside its written framework and an unheld name outside
   * the same framework are the same `SignalType` and two different findings.
   * The reader is told which by the copy; nothing downstream was, so Curate
   * could not offer Portfolio as a family and the reader had no way to ask for
   * these cards or turn them off.
   *
   * The alternative was a second `SignalType`, which would have meant a new
   * tier to place, a new judgment scope, a new registry entry and a second
   * derivation — all to express a distinction the same card already makes in
   * its own words. `research:<framing>` reached the same conclusion first; this
   * is deliberate parity with it.
   *
   * Absent means the card is not about capital, which is most of them.
   */
  capital?: {
    /** `portfolioId:assetId:issueType` — the Stage 1 compound identity. */
    issueKey: string
    /** The family, e.g. `framework_break`. Curate filters on this. */
    issueType: string
    /** The book, so a consumer never has to re-derive which one. */
    portfolioId: string
    portfolioName: string | null
  }
}

/** Why a card did not render. Logged with its entity — see logSuppression. */
export type SuppressionReason =
  /** Placeholder or keyboard-mash content. */
  | 'content_quality'
  /** A displayed number is null, or zero standing in for unknown. */
  | 'missing_number'
  /** Two numbers on the card contradict each other. */
  | 'inconsistent_numbers'
  /** The claim needs a live quote and there isn't one. */
  | 'quote_unavailable'
  /** The quote exists but is older than the freshness threshold. */
  | 'quote_stale'
  /** Would compare a holdings snapshot price to a target or a live quote. */
  | 'snapshot_vs_live'
  /** Source table too sparse for absence to mean anything — see
   *  `MIN_COVERAGE`. */
  | 'insufficient_coverage'
  /** User snoozed this type+entity and the condition has not fired. */
  | 'snoozed'
  /** Already resolved. */
  | 'resolved'

export type CardResult =
  | { ok: true; card: SignalCard }
  | { ok: false; reason: SuppressionReason; entity: string; detail?: string }

export const suppress = (
  reason: SuppressionReason,
  entity: string,
  detail?: string,
): CardResult => ({ ok: false, reason, entity, detail })

export const emit = (card: SignalCard): CardResult => ({ ok: true, card })
