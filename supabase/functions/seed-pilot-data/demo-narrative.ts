/**
 * The demo organization's investment content, as data.
 *
 * Separated from index.ts so the story can be edited without anyone
 * touching the authorization gate. Nothing here performs I/O or decides
 * who may call anything; it is a set of plain tables that the seeder
 * resolves against existing global assets.
 *
 * ── Four rules this file follows ───────────────────────────────────────
 *
 * 1. EVERY SYMBOL MUST ALREADY EXIST. `assets` is global reference data
 *    with no organization_id (the documented Standing Rule 5 exception).
 *    The seeder resolves symbols to existing rows and SKIPS anything it
 *    cannot find. It never inserts an asset, because a duplicate MSFT
 *    would pollute reference data for all 29 organizations. All 50
 *    symbols below were verified present before this file was written.
 *
 * 2. DATES ARE OFFSETS, NEVER LITERALS. Every date is `daysAgo`,
 *    resolved at seed time. A date literal is a time bomb: it is correct
 *    on the day it is written and wrong, in a way nobody notices, every
 *    day after. This demo is meant to be regenerated, so "last quarter"
 *    has to still mean last quarter in six months.
 *
 * 3. EVERY FIGURE IS A HYPOTHETICAL ASSUMPTION. No price here is a
 *    factual market quote. The Microsoft numbers are carried verbatim
 *    from the approved public website so the site, the video and the
 *    product tell one story with one set of arithmetic.
 *
 * 4. NO EM DASHES. This text renders inside the application, and the
 *    house copy rule covers application copy.
 */

export type Seat = 'analyst' | 'pm' | 'cio'

// ============================================================================
// The flagship narrative: Microsoft
// ============================================================================

/**
 * Carried verbatim from the public website's stakeholder section. The
 * arithmetic was checked there and is repeated here so the two cannot
 * drift:
 *
 *   0.25(620) + 0.55(540) + 0.20(380) = 528
 *   620/450 = +38%   540/450 = +20%   380/450 = -16%   528/450 = +17%
 *   310 bps held + 180 bps requested  = 490 bps target
 *
 * If you change a number here, change it on the website too, or the demo
 * and the marketing stop agreeing in front of a prospect.
 */
export const FLAGSHIP = {
  symbol: 'MSFT',
  thesis: 'Azure AI demand turns capex into durable margin.',
  reference: 450,
  weighted: 528,
  heldBps: 310,
  targetBps: 490,
  requestedBps: 180,
} as const

// ============================================================================
// Coverage: who is responsible for what
// ============================================================================

/**
 * 38 names. Depth is deliberately uneven: six names carry a full
 * research trail and the rest carry a line of context. A demo where
 * every name is equally deep looks seeded, because no real book is.
 */
export const COVERAGE: { symbol: string; seat: Seat; note: string }[] = [
  // The flagship and its close comparables sit with the analyst.
  { symbol: 'MSFT',  seat: 'analyst', note: 'Core holding. Thesis revised after the capex schedule slipped; sizing is the open question.' },
  { symbol: 'NVDA',  seat: 'analyst', note: 'High conviction on the demand, unresolved on the multiple. Not yet sized.' },
  { symbol: 'AMZN',  seat: 'analyst', note: 'AWS margin work in progress ahead of the next print.' },
  { symbol: 'AAPL',  seat: 'analyst', note: 'Under reassessment. Services growth decelerating against our original case.' },
  { symbol: 'AVGO',  seat: 'analyst', note: 'Early work. Custom silicon attach rate is the question that decides it.' },
  { symbol: 'COST',  seat: 'analyst', note: 'Quality is not in doubt. Entry price is. Deferred twice.' },
  { symbol: 'GOOGL', seat: 'analyst', note: 'Search monetization intact; cloud is the swing factor.' },
  { symbol: 'META',  seat: 'analyst', note: 'Held. Engagement durable, capex discipline the thing to watch.' },
  { symbol: 'ASML',  seat: 'analyst', note: 'Monopoly economics, cyclical order book. Sized small on purpose.' },
  { symbol: 'TSM',   seat: 'analyst', note: 'Leading-edge pricing power holding. Concentration risk acknowledged.' },
  { symbol: 'AMD',   seat: 'analyst', note: 'Second source in accelerators. Watching share, not headlines.' },
  { symbol: 'CRM',   seat: 'analyst', note: 'Seat growth slowing; margin story has to carry it from here.' },
  { symbol: 'ADBE',  seat: 'analyst', note: 'Pricing power vs generative substitution. Unresolved.' },
  { symbol: 'NOW',   seat: 'analyst', note: 'Execution has been excellent. Valuation leaves no room for it to stop.' },
  { symbol: 'NFLX',  seat: 'analyst', note: 'Ads tier is doing more work than the subscriber line suggests.' },

  // Portfolio manager keeps a short list of names they size personally.
  { symbol: 'LLY',   seat: 'pm', note: 'Incretin franchise. Position capped by single-name policy, not by conviction.' },
  { symbol: 'UNH',   seat: 'pm', note: 'Held through the noise. Reviewing the regulatory path.' },
  { symbol: 'JPM',   seat: 'pm', note: 'Core financial. Rate sensitivity is the whole position.' },
  { symbol: 'V',     seat: 'pm', note: 'Compounder. Nothing in the case has changed in two years.' },
  { symbol: 'MA',    seat: 'pm', note: 'Paired with V. Sized as one exposure, not two.' },
  { symbol: 'BRK.B', seat: 'pm', note: 'Ballast. Reviewed annually rather than quarterly.' },
  { symbol: 'SPGI',  seat: 'pm', note: 'Toll road on issuance. Cyclical entry, structural hold.' },
  { symbol: 'BLK',   seat: 'pm', note: 'Flows are the fundamental. Watching fee compression.' },

  // Breadth: carried for universe coverage, intentionally thin.
  { symbol: 'LIN',  seat: 'analyst', note: 'Industrial gas. Pricing discipline intact.' },
  { symbol: 'SHW',  seat: 'analyst', note: 'Housing-linked. On the watch list, not the book.' },
  { symbol: 'CAT',  seat: 'analyst', note: 'Late-cycle. Backlog is the tell.' },
  { symbol: 'DE',   seat: 'analyst', note: 'Precision agriculture is the real story. Early.' },
  { symbol: 'HON',  seat: 'analyst', note: 'Portfolio reshaping. Waiting for the separation detail.' },
  { symbol: 'GE',   seat: 'analyst', note: 'Aerospace aftermarket carries it. Watching the services mix.' },
  { symbol: 'PG',   seat: 'pm',      note: 'Defensive anchor. Volume, not price, is the question now.' },
  { symbol: 'KO',   seat: 'pm',      note: 'Held for the correlation, not the growth.' },
  { symbol: 'WMT',  seat: 'analyst', note: 'Retail media is the margin story nobody underwrites.' },
  { symbol: 'HD',   seat: 'analyst', note: 'Housing turnover drives it. Patient.' },
  { symbol: 'TMO',  seat: 'analyst', note: 'Bioprocessing destocking looks finished. Confirming.' },
  { symbol: 'DHR',  seat: 'analyst', note: 'Same cycle as TMO, different mix. Paired work.' },
  { symbol: 'ABBV', seat: 'pm',      note: 'Post-Humira base is the whole debate.' },
  { symbol: 'XOM',  seat: 'pm',      note: 'Capital discipline has held longer than we assumed.' },
  { symbol: 'NEE',  seat: 'analyst', note: 'Rate base growth vs financing cost. Sensitive to the curve.' },
]

// ============================================================================
// Research notes
// ============================================================================

/**
 * 31 notes. The six deep names carry a dated trail that reads in order,
 * which is the point: the product's claim is that prior work stays on
 * the name, and that only shows if the notes disagree with each other
 * over time.
 */
export const NOTES: { symbol: string; seat: Seat; title: string; daysAgo: number; body: string }[] = [
  // ── MSFT: the flagship trail, oldest to newest ──────────────────────
  {
    symbol: 'MSFT', seat: 'analyst', daysAgo: 420,
    title: 'Initiation: Azure AI demand turns capex into durable margin',
    body: [
      'The case is that AI workloads are not a separate business but a mix shift inside Azure, and that the mix is structurally higher margin once the capacity is paid for.',
      '',
      'What has to be true:',
      '1. Azure growth re-accelerates and holds above the pre-AI trend for at least four quarters.',
      '2. Capex peaks within two years and the depreciation schedule does not outrun the revenue it supports.',
      '3. Copilot attaches to existing enterprise seats rather than requiring a new sale.',
      '',
      'What would make us wrong: capex outrunning monetization, or supply limits capping the revenue the spend was meant to unlock. Both are named here deliberately so a later review can check them rather than reconstruct them.',
      '',
      'All figures in this note are hypothetical assumptions.',
    ].join('\n'),
  },
  {
    symbol: 'MSFT', seat: 'analyst', daysAgo: 300,
    title: 'Channel work: Copilot seat attach is running ahead of the model',
    body: [
      'Eleven conversations across enterprise resellers. The consistent message is that Copilot is being added to existing agreements at renewal rather than bought separately, which is the second condition from initiation.',
      '',
      'This raises conviction rather than changing the target. The attach rate was the assumption with the least evidence behind it at initiation, and it now has some.',
      '',
      'Raising conviction to high. Figures hypothetical.',
    ].join('\n'),
  },
  {
    symbol: 'MSFT', seat: 'analyst', daysAgo: 95,
    title: 'Capex schedule has slipped two quarters',
    body: [
      'The capacity build is landing later than the initiation case assumed. This is the first of the two named risks showing up, and it is worth being precise about which one: this is a timing problem, not a demand problem.',
      '',
      'Demand signals are unchanged. What changes is when the revenue arrives relative to the depreciation, which pushes the base case out rather than down.',
      '',
      'Rebuilding the base case on the later schedule. Figures hypothetical.',
    ].join('\n'),
  },
  {
    symbol: 'MSFT', seat: 'analyst', daysAgo: 88,
    title: 'Base case rebuilt on the later schedule',
    body: [
      'Base case moves from 540 to 505 purely on timing. The terminal margin assumption is untouched, because nothing we learned bears on it.',
      '',
      'The position is held at 310 bps against a 490 bps target. The open question is sizing, not ownership: the assumption that failed was one we had named, which is the case for staying in it rather than the case for adding.',
      '',
      'Conviction to medium. All figures hypothetical assumptions, not market data.',
    ].join('\n'),
  },
  {
    symbol: 'MSFT', seat: 'cio', daysAgo: 80,
    title: 'Leadership note: this is what a named risk looks like when it arrives',
    body: [
      'Worth recording for the firm rather than the position. The capex risk that showed up was written down at initiation fourteen months earlier, which meant the response was a sizing decision made in an afternoon instead of a thesis argument made over a fortnight.',
      '',
      'The process point generalizes: the value was not in predicting it, it was in having named it.',
    ].join('\n'),
  },

  // ── NVDA: conviction high, valuation unresolved ─────────────────────
  {
    symbol: 'NVDA', seat: 'analyst', daysAgo: 150,
    title: 'Demand is not the question',
    body: [
      'Accelerator demand is visible, broad and confirmed across three independent channels. We do not need another data point on demand.',
      '',
      'The question is entirely what to pay. At the current multiple the position needs the cycle to extend well beyond the visible order book, and we have no edge on that.',
      '',
      'Figures hypothetical.',
    ].join('\n'),
  },
  {
    symbol: 'NVDA', seat: 'analyst', daysAgo: 40,
    title: 'Why this is still not sized',
    body: [
      'Recording the reason so the next person does not re-run the same work. We are not out of this name because we dislike it. We are out because every scenario that justifies the entry requires an assumption about cycle length that we cannot support.',
      '',
      'If the multiple compresses without the demand signal breaking, this becomes a position quickly. That is the trigger to watch.',
    ].join('\n'),
  },
  {
    symbol: 'NVDA', seat: 'pm', daysAgo: 38,
    title: 'PM response: agreed, and the trigger is written down',
    body: 'Agreed with the analyst. Noting explicitly that the decision not to own this is a decision, and it is on the record with its reasoning so a future review can judge it. Figures hypothetical.',
  },

  // ── AMZN: earnings research and recurring process ───────────────────
  {
    symbol: 'AMZN', seat: 'analyst', daysAgo: 60,
    title: 'AWS margin: the sum of parts is doing the work',
    body: [
      'Retail profitability is inflecting while AWS margin expands, and the market appears to be underwriting one of those but not both.',
      '',
      'Sum of parts suggests meaningful upside from the current reference. The weak point in the analysis is the assumed steady state for retail margin, which is the number to challenge first.',
      '',
      'Figures hypothetical.',
    ].join('\n'),
  },
  {
    symbol: 'AMZN', seat: 'analyst', daysAgo: 12,
    title: 'Pre-earnings checklist complete',
    body: [
      'Working through the standard pre-earnings process. Three things to listen for, in priority order:',
      '',
      '1. AWS backlog conversion, which is the one that matters.',
      '2. Retail unit economics ex-advertising.',
      '3. Any change to the capex path.',
      '',
      'Nothing here changes the case ahead of the print. This note exists so that after the print we are comparing against what we actually said beforehand.',
    ].join('\n'),
  },

  // ── AAPL: reassessment of an existing holding ───────────────────────
  {
    symbol: 'AAPL', seat: 'analyst', daysAgo: 500,
    title: 'Initiation: services re-rates the whole business',
    body: 'The original case. Hardware is the installed base and services is the earnings stream, and services growth sustains a multiple hardware alone would not. What would make us wrong: services growth converging to hardware growth. Figures hypothetical.',
  },
  {
    symbol: 'AAPL', seat: 'analyst', daysAgo: 45,
    title: 'Reassessment: the thing we said would make us wrong is happening',
    body: [
      'Services growth has decelerated for three consecutive quarters toward the hardware rate. That is the exact condition the initiation note named as the falsifier.',
      '',
      'This is not a case of new information arriving. It is the original case failing on its own terms, which is a different and more serious thing.',
      '',
      'Recommending a trim rather than an exit: the installed base is intact and the valuation is no longer demanding. Figures hypothetical.',
    ].join('\n'),
  },
  {
    symbol: 'AAPL', seat: 'pm', daysAgo: 42,
    title: 'Decision: trim, and the reasoning',
    body: 'Trimming to fund higher-conviction names. Taking the analyst case: the thesis has weakened on its own terms rather than on sentiment. Keeping a position because the downside case is unremarkable, not because we still believe the original story. Figures hypothetical.',
  },

  // ── AVGO: a developing idea ─────────────────────────────────────────
  {
    symbol: 'AVGO', seat: 'analyst', daysAgo: 25,
    title: 'Early work: custom silicon is the whole question',
    body: [
      'Two businesses in one: infrastructure software, which is understood and priced, and custom accelerators, which are neither.',
      '',
      'The custom silicon attach rate at the large cloud customers decides whether this is a compounder or a cyclical. I do not have a defensible number yet and am not going to pretend otherwise.',
      '',
      'Next step is supply chain work on the attach rate. Figures hypothetical.',
    ].join('\n'),
  },
  {
    symbol: 'AVGO', seat: 'analyst', daysAgo: 6,
    title: 'Open question logged: attach rate methodology',
    body: 'Recording the methodological problem rather than leaving it in my head. Published disclosure does not separate custom silicon revenue, so any attach rate is inferred. Before this becomes a recommendation I need the inference written down where someone can disagree with it.',
  },

  // ── COST: deferred on valuation ─────────────────────────────────────
  {
    symbol: 'COST', seat: 'analyst', daysAgo: 200,
    title: 'Quality established, price not',
    body: 'Membership economics are among the best in the universe. The analysis is finished and the conclusion is that we want to own this at a price we have not seen. Figures hypothetical.',
  },
  {
    symbol: 'COST', seat: 'pm', daysAgo: 190,
    title: 'Deferred: first time',
    body: 'Deferring rather than rejecting. The work is good and the answer is price. Revisit on a meaningful drawdown or a step change in the membership fee structure.',
  },
  {
    symbol: 'COST', seat: 'pm', daysAgo: 30,
    title: 'Deferred: second time, same reason',
    body: 'Second deferral on the same grounds. Noting that two deferrals on identical reasoning is itself information: if we defer a third time we should either widen the entry discipline or take the name off the list, because carrying it costs analyst attention.',
  },

  // ── Breadth: one note each, thin on purpose ─────────────────────────
  { symbol: 'GOOGL', seat: 'analyst', daysAgo: 70, title: 'Cloud is the swing factor', body: 'Search is resilient and priced as though it is not. The variance in the outcome is almost entirely cloud margin. Figures hypothetical.' },
  { symbol: 'META',  seat: 'analyst', daysAgo: 55, title: 'Capex discipline is the thing to watch', body: 'Engagement is durable and monetization is closing the gap. The risk has moved from the top line to the spending line. Figures hypothetical.' },
  { symbol: 'ASML',  seat: 'analyst', daysAgo: 110, title: 'Monopoly economics, cyclical order book', body: 'Structural position is unassailable; the order book is not. Sized small deliberately, because the right answer on this name is to own it through a cycle we cannot time.' },
  { symbol: 'TSM',   seat: 'analyst', daysAgo: 100, title: 'Leading-edge pricing power is holding', body: 'Pricing on leading-edge nodes has held better than the initiation case assumed. The concentration risk is real and is a position-sizing input, not a reason to avoid the name.' },
  { symbol: 'LLY',   seat: 'pm', daysAgo: 85, title: 'Capped by policy, not by conviction', body: 'Recording why this is not larger: the single-name limit, not the case. If the limit were higher this would be a bigger position, and that should be visible to whoever reads this later.' },
  { symbol: 'UNH',   seat: 'pm', daysAgo: 65, title: 'Holding through the noise', body: 'Reviewing the regulatory path quarterly. Nothing in the current cycle changes the earnings base we underwrote.' },
  { symbol: 'JPM',   seat: 'pm', daysAgo: 48, title: 'Rate sensitivity is the position', body: 'Owning this is a rate view expressed through a balance sheet we trust. Worth being honest that it is a macro position in a fundamental wrapper.' },
  { symbol: 'V',     seat: 'pm', daysAgo: 160, title: 'Nothing has changed, which is the point', body: 'Two years and no change to the case. Recording the absence of change deliberately, because a quiet position with no note looks neglected rather than settled.' },
  { symbol: 'WMT',   seat: 'analyst', daysAgo: 35, title: 'Retail media is the unmodelled margin', body: 'The advertising business inside the retailer is growing faster than the retailer and carries a different margin. Most models do not separate it. Figures hypothetical.' },
  { symbol: 'TMO',   seat: 'analyst', daysAgo: 20, title: 'Destocking looks finished', body: 'Bioprocessing order patterns suggest the destocking cycle has run its course. Confirming with two more channel conversations before this changes anything.' },
  { symbol: 'NOW',   seat: 'analyst', daysAgo: 28, title: 'Execution excellent, valuation unforgiving', body: 'The company has done nothing wrong. The price assumes it continues to do nothing wrong for a long time, which is a different risk from execution risk. Figures hypothetical.' },
  { symbol: 'XOM',   seat: 'pm', daysAgo: 75, title: 'Capital discipline has outlasted our assumption', body: 'We underwrote a return to overspending that has not happened. Worth noting as an assumption we got wrong in the favourable direction, which is still getting it wrong.' },
]

// ============================================================================
// Valuation scenarios
// ============================================================================

/**
 * `type` maps to the price_targets enum, which is exactly bull / base /
 * bear. MSFT carries two generations so the reassessment has something
 * to compare against: the original base at 540 and the rebuilt 505.
 */
/**
 * Valuation scenarios, expressed the way the product models them.
 *
 * A valuation lives on `analyst_price_targets`, keyed to a row in
 * `scenarios`. The Bull/Base/Bear scenarios are GLOBAL defaults
 * (is_default, no organization_id), shared by every organization and read
 * only here: the seeder never creates a scenario, because
 * scenarios_set_organization_id() derives the tenant from
 * current_org_id(), which is null under service_role, and would raise.
 *
 * `analyst_price_targets` is a CURRENT-STATE table: one live row per
 * scenario per analyst. A superseded assumption is therefore NOT a second
 * row. It is a revision of the row that supersedes it, recorded by
 * track_analyst_price_target_changes() into
 * `analyst_price_target_history`. That is what `revisedTo` below means,
 * and it is why the MSFT and AAPL stories are told as one target each
 * rather than two.
 *
 * `scenarioName` must be one of the global defaults. Every price is
 * hypothetical. Dates are offsets, never literals.
 */
export const VALUATIONS: {
  symbol: string
  seat: Seat
  /** The global default scenario. Also maps to price_targets.type. */
  scenarioName: 'Bull' | 'Base' | 'Bear'
  price: number
  probability: number
  daysAgo: number
  reasoning: string
  /**
   * A deliberate revision. The target is created at the price above and
   * then updated to this one, so the superseded number survives in
   * analyst_price_target_history rather than as a competing live row.
   */
  revisedTo?: { price: number; probability: number; daysAgo: number; reasoning: string }
  /**
   * Horizon. create_outcome_for_target() derives the outcome's
   * target_date from created_at plus this, so a target backdated further
   * than its horizon is ALREADY past due the moment it is seeded, and
   * targetFreshness renders a pending row with a past horizon as expired.
   * The flagship's original distribution is 420 days old, so it carries a
   * 24 month horizon and is still live. Getting this wrong makes the
   * demonstration look like neglected research.
   */
  timeframe?: string
  /**
   * A genuinely resolved verdict, for a target whose horizon really has
   * passed. Only set this where the arithmetic agrees: an 'expired'
   * status on a row whose target_date is still a year out would be a
   * false statement about live research.
   *
   * Note what is NOT done here. The superseded MSFT and AAPL base cases
   * are NOT marked expired, because after a revision the outcome row
   * belongs to the CURRENT target, not to the number it replaced. The
   * superseded number lives in analyst_price_target_history, which is the
   * mechanism built for it and what PriceTargetHistoryChart renders.
   */
  outcome?: { status: 'expired'; evaluatedDaysAgo: number; priceAtExpiry: number; notes: string }
}[] = [
  // MSFT. The website's published distribution is 620 / 540 / 380 at
  // 25 / 55 / 20, which weights to 528. The base case is then rebuilt to
  // 505 on the later capex schedule; the bull and bear are untouched, so
  // the rebuilt distribution weights to 508.75. Both figures are a
  // consequence of the numbers, not a separate claim.
  { symbol: 'MSFT', seat: 'analyst', scenarioName: 'Bull', price: 620, probability: 25, daysAgo: 420, timeframe: '24 months', reasoning: 'Capex peaks on schedule and Copilot attaches at the top of the observed range. Hypothetical.' },
  {
    symbol: 'MSFT', seat: 'analyst', scenarioName: 'Base', price: 540, probability: 55, daysAgo: 420, timeframe: '24 months',
    reasoning: 'Azure mix shift holds, capex peaks within two years, attach at the midpoint. Hypothetical.',
    revisedTo: { price: 505, probability: 55, daysAgo: 88, reasoning: 'Same terminal margin, two quarters later. Timing only; the margin assumption is untouched. Hypothetical.' },
  },
  { symbol: 'MSFT', seat: 'analyst', scenarioName: 'Bear', price: 380, probability: 20, daysAgo: 420, timeframe: '24 months', reasoning: 'Capex outruns monetization, or supply caps the revenue the spend was meant to unlock. Hypothetical.' },

  { symbol: 'NVDA', seat: 'analyst', scenarioName: 'Bull', price: 210, probability: 30, daysAgo: 150, reasoning: 'Cycle extends well beyond the visible order book. We have no edge on this. Hypothetical.' },
  { symbol: 'NVDA', seat: 'analyst', scenarioName: 'Base', price: 150, probability: 45, daysAgo: 150, reasoning: 'Demand as observed, multiple compresses toward the sector. Hypothetical.' },
  { symbol: 'NVDA', seat: 'analyst', scenarioName: 'Bear', price: 95,  probability: 25, daysAgo: 150, reasoning: 'Order book proves to be a pull-forward. Hypothetical.' },

  { symbol: 'AMZN', seat: 'analyst', scenarioName: 'Bull', price: 285, probability: 30, daysAgo: 60, reasoning: 'AWS margin and retail profitability both inflect. Hypothetical.' },
  { symbol: 'AMZN', seat: 'analyst', scenarioName: 'Base', price: 240, probability: 50, daysAgo: 60, reasoning: 'Sum of parts on current trajectory. Hypothetical.' },
  { symbol: 'AMZN', seat: 'analyst', scenarioName: 'Bear', price: 170, probability: 20, daysAgo: 60, reasoning: 'Retail steady-state margin disappoints. The weak point in our own analysis. Hypothetical.' },

  // AAPL. The original case is rebuilt downward when the named falsifier
  // (services growth converging to the hardware rate) actually happens.
  {
    symbol: 'AAPL', seat: 'analyst', scenarioName: 'Base', price: 205, probability: 55, daysAgo: 500, timeframe: '24 months',
    reasoning: 'Services sustains the multiple. Hypothetical.',
    revisedTo: { price: 180, probability: 55, daysAgo: 45, reasoning: 'Rebuilt as services growth converges to hardware. The named falsifier. Hypothetical.' },
  },
  { symbol: 'AAPL', seat: 'analyst', scenarioName: 'Bear', price: 145, probability: 25, daysAgo: 45, reasoning: 'Services growth reaches hardware rate and stays. Hypothetical.' },

  { symbol: 'GOOGL', seat: 'analyst', scenarioName: 'Base', price: 215, probability: 55, daysAgo: 70, reasoning: 'Search resilient, cloud margin the swing factor. Hypothetical.' },
  { symbol: 'META',  seat: 'analyst', scenarioName: 'Base', price: 640, probability: 55, daysAgo: 55, reasoning: 'Monetization gap closes, capex discipline holds. Hypothetical.' },

  // ── Resolved targets, held by the portfolio manager ─────────────────
  // The uniqueness key is per analyst, so the PM can hold a view on the
  // same scenario as the analyst. These two are the outcome ledger: their
  // horizons have genuinely passed, so 'expired' is arithmetically true
  // rather than asserted. They are on the PM seat precisely so they do not
  // contradict the analyst's live distribution above.
  {
    symbol: 'GOOGL', seat: 'pm', scenarioName: 'Base', price: 185, probability: 55, daysAgo: 500,
    reasoning: 'Earlier mark, set before the cloud margin inflected. Hypothetical.',
    outcome: { status: 'expired', evaluatedDaysAgo: 134, priceAtExpiry: 198, notes: 'Horizon passed with the price above the mark. The call was directionally right and too conservative. Hypothetical.' },
  },
  {
    symbol: 'AMZN', seat: 'pm', scenarioName: 'Bear', price: 195, probability: 25, daysAgo: 430,
    reasoning: 'Earlier downside mark on the retail margin question. Hypothetical.',
    outcome: { status: 'expired', evaluatedDaysAgo: 64, priceAtExpiry: 221, notes: 'Horizon passed without the downside case being reached. Hypothetical.' },
  },

  // COST is deliberately absent. It has no global default scenario rows,
  // so a valuation cannot be attached to it without creating one, and the
  // seeder does not create global reference data. COST keeps its coverage
  // and its notes, which is also the honest shape of the narrative: the
  // name is on the deferred-on-valuation list.
]

// ============================================================================
// Outcome reviews
// ============================================================================

/**
 * Five reviews. `decision_quality`, `thesis_played_out` and
 * `sizing_quality` are constrained by CHECK constraints on
 * decision_reviews; the values below are drawn from those vocabularies:
 *   decision_quality   good | mixed | bad | unrated
 *   thesis_played_out  yes | partial | no | unknown
 *   sizing_quality     too_small | appropriate | too_large | unknown
 *
 * The honest spread matters commercially. A review table where every
 * decision was good is not a product demonstration, it is a brochure,
 * and an investment professional will read it as one.
 */
export const REVIEWS: {
  symbol: string
  seat: Seat
  daysAgo: number
  decisionQuality: 'good' | 'mixed' | 'bad' | 'unrated'
  thesisPlayedOut: 'yes' | 'partial' | 'no' | 'unknown'
  sizingQuality: 'too_small' | 'appropriate' | 'too_large' | 'unknown'
  processNote: string
}[] = [
  {
    symbol: 'MSFT', seat: 'cio', daysAgo: 78,
    decisionQuality: 'good', thesisPlayedOut: 'partial', sizingQuality: 'appropriate',
    processNote: 'The thesis is partly intact and the process was sound. The risk that materialized was named at initiation, so the response was a sizing decision rather than a reconstruction. Good decision, incomplete outcome. Those are different things and the review should say so.',
  },
  {
    symbol: 'AAPL', seat: 'cio', daysAgo: 40,
    decisionQuality: 'mixed', thesisPlayedOut: 'no', sizingQuality: 'too_large',
    processNote: 'The thesis failed on exactly the condition the initiation note named, which is the good part. The bad part is that we held full size for three quarters while the deceleration was visible. The information was there and the position did not move.',
  },
  {
    symbol: 'NVDA', seat: 'cio', daysAgo: 36,
    decisionQuality: 'good', thesisPlayedOut: 'unknown', sizingQuality: 'unknown',
    processNote: 'Reviewing a decision not to own something. The reasoning was explicit and the trigger to revisit was written down. Whether it was right is unknowable yet; whether it was made well is not.',
  },
  {
    symbol: 'COST', seat: 'cio', daysAgo: 28,
    decisionQuality: 'mixed', thesisPlayedOut: 'unknown', sizingQuality: 'unknown',
    processNote: 'Two deferrals on identical reasoning. The discipline is defensible and the repetition is not free: it has consumed analyst attention twice for the same conclusion. Either the entry discipline widens or the name comes off the list.',
  },
  {
    symbol: 'AMZN', seat: 'pm', daysAgo: 15,
    decisionQuality: 'good', thesisPlayedOut: 'yes', sizingQuality: 'too_small',
    processNote: 'Thesis played out as written. Sizing was too conservative relative to the conviction expressed in the research, which is a pattern worth watching rather than a one-off.',
  },
]

// ============================================================================
// Workflows
// ============================================================================

/**
 * Five workflows, ALL seeded WITHOUT automation rules.
 *
 * This is deliberate and load-bearing. `execute-workflow-automation-rules`
 * runs every minute in production against `workflow_automation_rules`
 * filtered on is_active. A workflow with no rule attached is inert, so
 * the demo organization's state cannot drift between takes on its own.
 *
 * The seeder must never create a workflow_automation_rules row. If a
 * future demo needs to show automation, the honest way is a rule created
 * live during the demonstration, not a background job mutating the
 * recording.
 */
export const WORKFLOWS: { name: string; seat: Seat; scope: string; description: string }[] = [
  { name: 'Pre-earnings review',        seat: 'analyst', scope: 'asset', description: 'The standard checks before a print: what we said last time, what has to be true now, and what we are listening for.' },
  { name: 'New idea to recommendation', seat: 'analyst', scope: 'asset', description: 'How an idea becomes something a portfolio manager can act on, including the valuation work and the named falsifiers.' },
  { name: 'Quarterly thesis review',    seat: 'analyst', scope: 'asset', description: 'Revisit the case on every core holding. Specifically: has anything we said would make us wrong happened?' },
  { name: 'Position sizing review',     seat: 'pm',      scope: 'portfolio', description: 'Conviction against weight across the book, to find positions whose size no longer matches their case.' },
  { name: 'Post-decision review',       seat: 'cio',     scope: 'portfolio', description: 'Assess the decision separately from the outcome, so the record distinguishes a good call from a lucky one.' },
]

// ============================================================================
// Helpers
// ============================================================================

/** Resolve a `daysAgo` offset to an ISO timestamp. See rule 2 above. */
export function daysAgoIso(days: number, now: Date = new Date()): string {
  const d = new Date(now.getTime() - days * 86_400_000)
  return d.toISOString()
}

/** Every symbol this file references, for one batched asset lookup. */
export function allSymbols(): string[] {
  return [...new Set([
    ...COVERAGE.map(c => c.symbol),
    ...NOTES.map(n => n.symbol),
    ...VALUATIONS.map(v => v.symbol),
    ...REVIEWS.map(r => r.symbol),
  ])]
}
