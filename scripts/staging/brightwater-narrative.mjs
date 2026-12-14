/**
 * Brightwater Capital — the narrative spine of the 45-day simulation.
 *
 * Separated from the seeder so the CONTENT is reviewable on its own. The
 * seeder decides when a record is written and what it points at; this file
 * decides what it says.
 *
 * Two rules govern everything here.
 *
 * 1. THE STORY IS BUILT FROM THE REAL PRICE DATA, NOT INVENTED AROUND IT.
 *    Staging carries genuine daily closes for all 38 symbols (2024-12-12 to
 *    2026-12-11) and genuine cost basis on the 20 held positions. The
 *    divergences below are therefore facts, not fiction:
 *
 *      ASML   1313.11 vs 1989.44 cost   -34%
 *      NVDA    127.53 vs  186.50 cost   -32%
 *      TSM     330.97 vs  477.57 cost   -31%
 *      UNH     341.69 vs  415.63 cost   -18%
 *      MSFT    439.91 vs  497.41 cost   -12%
 *      META    687.34 vs  738.09 cost    -7%
 *      JPM     302.90 vs  315.43 cost    -4%
 *      CAT     530.00 vs  388.21 cost   +37%
 *      AAPL    338.65 vs  250.42 cost   +35%
 *      LLY    1374.86 vs 1074.68 cost   +28%
 *      V       429.40 vs  350.71 cost   +22%
 *      PG      173.06 vs  143.31 cost   +21%
 *
 *    The semiconductor drawdown, the managed-care reset and the industrials
 *    run are the three arcs the team's 45 days are organised around, because
 *    they are the three things the portfolio actually did.
 *
 * 2. NFLX AND NOW ARE NOT LOSSES, AND NOTHING HERE SAYS THEY ARE.
 *    NFLX shows 61.89 against a 96.15 basis and NOW shows 75.55; both are
 *    SPLIT ARTIFACTS, not drawdowns, and the project already has a memory
 *    note saying never to judge a position from divergence alone. Writing a
 *    "failed investment" arc on either would have produced a demo that looks
 *    coherent and teaches the reader something false. They appear in the
 *    corpus only in contexts where the split is the point.
 *
 * Everything in this file is SYNTHETIC INVESTMENT ACTIVITY authored for a
 * demonstration tenant. The prices and the company identities are real; the
 * opinions, the people and the decisions are not. `SYNTHETIC_MARKER` is
 * carried in the metadata of every record the seeder writes so the two can
 * never be confused in the database.
 */

export const SYNTHETIC_MARKER = 'brightwater-simulation-v1'

/* ── The three arcs ─────────────────────────────────────────────────────── */

export const THEMES = [
  {
    key: 'semi-capex-digestion',
    name: 'Semiconductor capex digestion',
    theme_type: 'sector',
    lifecycle_status: 'playing_out',
    color: '#b45309',
    description:
      'The 2025 build-out is being absorbed, not abandoned. Our three semis '
      + 'positions are all down roughly a third from cost, and the question '
      + 'that matters is whether this is a cycle we sit through or a '
      + 'derating we were wrong about. Leaning toward the former on ASML and '
      + 'TSM, genuinely unresolved on NVDA.',
    owner: 'analyst',
    symbols: ['ASML', 'TSM', 'NVDA', 'AVGO', 'AMD'],
  },
  {
    key: 'managed-care-reset',
    name: 'Managed care margin reset',
    theme_type: 'sector',
    lifecycle_status: 'playing_out',
    color: '#be123c',
    description:
      'Utilisation normalised above where the industry underwrote it and the '
      + 'repricing lag is longer than we assumed. UNH is down 18% from cost '
      + 'and the thesis we underwrote is not the thesis currently playing '
      + 'out. This theme exists to force that admission rather than let the '
      + 'position drift.',
    owner: 'cio',
    symbols: ['UNH'],
  },
  {
    key: 'industrial-reshoring',
    name: 'Industrial reshoring and grid capex',
    theme_type: 'macro',
    lifecycle_status: 'active',
    color: '#15803d',
    description:
      'The best-performing idea in the book and the one we are most at risk '
      + 'of over-owning. CAT is up 37% from cost on volume the street still '
      + 'models as cyclical peak. DE, GE and HON are the obvious adjacencies '
      + 'and we own none of them.',
    owner: 'pm',
    symbols: ['CAT', 'DE', 'GE', 'HON', 'NEE'],
  },
  {
    key: 'glp1-franchise',
    name: 'GLP-1 franchise economics',
    theme_type: 'sector',
    lifecycle_status: 'active',
    color: '#7c3aed',
    description:
      'LLY is up 28% and is now a 6% position on a thesis about supply, not '
      + 'demand. Demand was never the question. The work outstanding is '
      + 'whether manufacturing scale is a durable moat or a two-year head '
      + 'start, and what that means for sizing from here.',
    owner: 'cio',
    symbols: ['LLY', 'ABBV', 'DHR', 'TMO'],
  },
  {
    key: 'ai-monetisation',
    name: 'AI infrastructure monetisation',
    theme_type: 'strategy',
    lifecycle_status: 'active',
    color: '#1d4ed8',
    description:
      'Separating the names that SELL AI capacity from the names that have '
      + 'to EARN a return on it. MSFT is down 12% from cost while GOOGL is '
      + 'up 11%, on substantially the same capital intensity, which is the '
      + 'whole argument in one comparison.',
    owner: 'analyst',
    symbols: ['MSFT', 'GOOGL', 'META', 'AVGO', 'NOW', 'CRM', 'ADBE'],
  },
  {
    key: 'payments-disintermediation',
    name: 'Payments disintermediation risk',
    theme_type: 'strategy',
    lifecycle_status: 'emerging',
    color: '#0f766e',
    description:
      'V is up 22% and we have been adding. The emerging question is whether '
      + 'account-to-account rails are a 2030 problem or a 2027 problem. Filed '
      + 'as emerging because we have an opinion and no evidence.',
    owner: 'analyst',
    symbols: ['V', 'MA', 'JPM', 'SPGI'],
  },
  {
    key: 'staples-pricing-exhaustion',
    name: 'Staples pricing power exhaustion',
    theme_type: 'sector',
    lifecycle_status: 'emerging',
    color: '#92400e',
    description:
      'PG is up 21% from cost on three years of price, not volume. When '
      + 'price/mix stops contributing, the multiple has to be defended by '
      + 'something else. Watching COST and WMT for the same pattern.',
    owner: 'pm',
    symbols: ['PG', 'KO', 'COST', 'WMT'],
  },
  {
    key: 'post-split-optics',
    name: 'Post-split cost basis hygiene',
    theme_type: 'general',
    lifecycle_status: 'active',
    color: '#475569',
    description:
      'Operational, not an investment theme. NFLX and NOW both show a cost '
      + 'basis that predates a real split, so every screen that ranks by '
      + 'price-to-cost puts them at the top of the loss list. They are not '
      + 'losses. This theme tracks the names where carrying optics and '
      + 'economics disagree, so nobody acts on the wrong one.',
    owner: 'founder',
    symbols: ['NFLX', 'NOW'],
  },
]

/* ── Coverage assignments, by analyst ───────────────────────────────────── */

export const COVERAGE_PLAN = {
  analyst: {
    priority: 'high',
    symbols: ['ASML', 'TSM', 'NVDA', 'AVGO', 'AMD', 'MSFT', 'GOOGL', 'META',
      'NOW', 'CRM', 'ADBE', 'AAPL', 'AMZN', 'NFLX'],
  },
  pm: {
    priority: 'high',
    symbols: ['CAT', 'DE', 'GE', 'HON', 'NEE', 'PG', 'KO', 'COST', 'WMT',
      'SHW', 'LIN', 'HD', 'XOM'],
  },
  cio: {
    priority: 'medium',
    symbols: ['LLY', 'UNH', 'ABBV', 'DHR', 'TMO', 'JPM', 'V', 'MA', 'SPGI',
      'BLK', 'BRK.B'],
  },
}

/* ── Developed research: the asset pages a reviewer should open first ───── */

/**
 * Twelve names carry a full research page. Each has a thesis, a
 * differentiated view, the risk that would break it, and a named catalyst
 * with a date. Everything else gets lighter coverage, which is also realistic
 * -- a team of four does not have a developed page on 38 names.
 */
export const RESEARCH = [
  {
    symbol: 'ASML',
    author: 'analyst',
    conviction: 4,
    thesis:
      'Monopoly on EUV with a customer base that cannot substitute, trading '
      + 'at a third off our cost because the 2026 order book was pulled '
      + 'forward into 2025. The installed base generates service revenue '
      + 'that does not cycle, and that is roughly a quarter of gross profit '
      + 'nobody models separately.',
    differentiated:
      'The street is treating the order air pocket as a demand signal. We '
      + 'read it as a shipment-timing artifact: High-NA units recognised on '
      + 'acceptance rather than shipment move revenue across quarters '
      + 'without changing the installed base trajectory at all.',
    risk:
      'If the air pocket extends past two quarters it stops being timing and '
      + 'starts being demand. The specific thing that would change our mind '
      + 'is a second consecutive quarter of net bookings below EUR 4bn with '
      + 'no High-NA deferral to explain it.',
    catalyst: 'Q4 bookings, late January. Net bookings and the High-NA split.',
    valuation:
      'Bull 2,400 on 2028 service-inclusive earnings. Base 1,750 assuming the '
      + 'order book normalises over three quarters. Bear 1,050 if High-NA '
      + 'adoption slips a full cycle.',
    targets: { bull: 2400, base: 1750, bear: 1050 },
  },
  {
    symbol: 'UNH',
    author: 'cio',
    conviction: 2,
    thesis:
      'Held on a thesis -- scale advantage in care delivery converting to '
      + 'durable margin -- that the last four quarters have not supported. '
      + 'Down 18% from cost. The honest position is that we were early on '
      + 'the utilisation call and wrong on how long repricing takes.',
    differentiated:
      'We no longer claim a differentiated view here. That is the finding. '
      + 'The original edge was an assumption about Optum margin durability '
      + 'that the segment disclosure no longer lets us verify.',
    risk:
      'The risk is now ours, not the thesis\'s: holding a position because '
      + 'exiting would crystallise an admission. Flagged deliberately.',
    catalyst: 'Q4 MLR and the 2027 MA rate notice.',
    valuation:
      'Bull 470 if MLR normalises to 84%. Base 360 on current trajectory. '
      + 'Bear 250 if the rate notice is adverse and buybacks pause.',
    targets: { bull: 470, base: 360, bear: 250 },
  },
  {
    symbol: 'CAT',
    author: 'pm',
    conviction: 4,
    thesis:
      'Up 37% from cost. Dealer inventory is still below the pre-2024 '
      + 'average while backlog has grown, which is not what a cyclical peak '
      + 'looks like. Energy and Transportation is the segment the market '
      + 'still underwrites as cyclical and it is increasingly a grid and '
      + 'data-centre power business.',
    differentiated:
      'Consensus models peak margin and mean-reverts it. We think the mix '
      + 'shift toward power generation is structural, which moves the floor '
      + 'rather than the peak.',
    risk:
      'We are up 37% and the theme is our largest active exposure. The real '
      + 'risk is position management, not the business. If dealer inventory '
      + 'normalises above average while backlog flattens, the mix argument '
      + 'loses its evidence.',
    catalyst: 'Q4 dealer inventory disclosure and 2027 E&T guidance.',
    valuation:
      'Bull 640 on structural E&T margin. Base 540. Bear 390, back to cost, '
      + 'on a conventional cyclical roll-over.',
    targets: { bull: 640, base: 540, bear: 390 },
  },
  {
    symbol: 'LLY',
    author: 'cio',
    conviction: 5,
    thesis:
      'Up 28% and now a 6% position. The thesis was never demand. It was '
      + 'that manufacturing capacity is the binding constraint and that LLY '
      + 'committed capital to it two years before the demand was provable.',
    differentiated:
      'The market prices the TAM. We price the fill-finish capacity, which '
      + 'is the part that cannot be bought on a two-year horizon.',
    risk:
      'Oral formulations compress the capacity moat. If an oral GLP-1 with '
      + 'comparable efficacy reaches scale manufacture, our edge expires and '
      + 'the position is a consensus long on a crowded TAM.',
    catalyst: 'Orforglipron Phase 3 readout and the Q4 capacity update.',
    valuation:
      'Bull 1,900 on capacity-constrained pricing through 2029. Base 1,450. '
      + 'Bear 820 on oral substitution plus pricing intervention.',
    targets: { bull: 1900, base: 1450, bear: 820 },
  },
  {
    symbol: 'MSFT',
    author: 'analyst',
    conviction: 3,
    thesis:
      'Down 12% from cost while GOOGL, on comparable capital intensity, is '
      + 'up. That comparison is the whole position review: both are spending '
      + 'heavily, and only one is being credited with a return.',
    differentiated:
      'We think the market is right to discriminate and wrong about which '
      + 'way. Azure AI revenue is disclosed as a growth contribution rather '
      + 'than a level, which makes the return on the capex unverifiable from '
      + 'outside -- and unverifiable is being priced as absent.',
    risk:
      'If the next two quarters disclose the level and it is good, we are '
      + 'wrong in the most expensive direction: underweight into a rerate.',
    catalyst: 'FY Q2 Azure segment detail.',
    valuation: 'Bull 620. Base 500. Bear 380 on a capex-return disappointment.',
    targets: { bull: 620, base: 500, bear: 380 },
  },
  {
    symbol: 'NVDA',
    author: 'analyst',
    conviction: 3,
    thesis:
      'Down 32% from cost and the most genuinely unresolved name in the '
      + 'book. The compute demand is real; the question is what share of it '
      + 'accrues to merchant silicon once the largest buyers have credible '
      + 'internal alternatives.',
    differentiated:
      'We hold no differentiated view on demand. Where we may differ is on '
      + 'customer concentration: four buyers are most of the datacentre '
      + 'line, and each is funding a substitute.',
    risk:
      'Symmetric, which is why conviction is 3 and not 4 or 2. Either the '
      + 'substitutes underdeliver and this is a generational entry, or they '
      + 'do not and the margin structure resets permanently.',
    catalyst: 'Q4 datacentre mix and any customer-concentration disclosure.',
    valuation: 'Bull 240. Base 150. Bear 85 on merchant share loss.',
    targets: { bull: 240, base: 150, bear: 85 },
  },
  {
    symbol: 'GOOGL',
    author: 'analyst',
    conviction: 4,
    thesis:
      'Up 11% from cost. Search monetisation has not degraded the way the '
      + 'AI-disruption case required, and Cloud has crossed into funding its '
      + 'own capex.',
    differentiated:
      'The disruption case assumed query volume migrates. Observed: query '
      + 'volume grew and monetisation per query held. The bear case needed '
      + 'both to break and neither did.',
    risk: 'Remedies in the distribution case. A default-placement unwind is '
      + 'the one outcome we cannot underwrite from here.',
    catalyst: 'Remedies ruling; Q4 Cloud operating margin.',
    valuation: 'Bull 340. Base 285. Bear 190 on an adverse remedy.',
    targets: { bull: 340, base: 285, bear: 190 },
  },
  {
    symbol: 'V',
    author: 'analyst',
    conviction: 4,
    thesis:
      'Up 22% from cost. A toll on nominal consumption with incremental '
      + 'margins above 80% and no capital intensity worth modelling.',
    differentiated:
      'Consensus treats account-to-account rails as a 2030 risk. We think '
      + 'the regulatory path in Europe pulls it into 2027, and that the '
      + 'market is not discounting a timeline at all.',
    risk:
      'Interchange intervention plus a credible A2A rail at merchant scale. '
      + 'Either alone is absorbable; together they are not.',
    catalyst: 'European retail payments review; Q1 cross-border volume.',
    valuation: 'Bull 500. Base 440. Bear 300 on interchange plus A2A.',
    targets: { bull: 500, base: 440, bear: 300 },
  },
  {
    symbol: 'TSM',
    author: 'analyst',
    conviction: 4,
    thesis:
      'Down 31% from cost on a business whose pricing power went up over '
      + 'the same period. Leading-edge capacity is sold out and the price '
      + 'per wafer is set by a monopolist with a two-node lead.',
    differentiated:
      'The drawdown prices geopolitical risk as a probability. We think it '
      + 'is better modelled as a discount rate: it changes what the asset is '
      + 'worth, not whether it earns.',
    risk:
      'The discount-rate framing fails if the risk is binary rather than '
      + 'continuous. We have no edge on that question and say so.',
    catalyst: 'Q4 capex guide and N2 pricing commentary.',
    valuation: 'Bull 520. Base 420. Bear 230.',
    targets: { bull: 520, base: 420, bear: 230 },
  },
  {
    symbol: 'PG',
    author: 'pm',
    conviction: 3,
    thesis:
      'Up 21% from cost on three years of price/mix with volume roughly '
      + 'flat. The compounding has been real and the mechanism is reaching '
      + 'its limit.',
    differentiated:
      'We are not differentiated on the business. We may be early on the '
      + 'arithmetic: once price/mix stops contributing, organic growth is '
      + 'volume, and volume has been zero.',
    risk: 'Being early is the risk. This has been the view for two quarters '
      + 'and the stock has gone up.',
    catalyst: 'Q2 organic growth decomposition.',
    valuation: 'Bull 195. Base 165. Bear 135 on multiple compression.',
    targets: { bull: 195, base: 165, bear: 135 },
  },
  {
    symbol: 'META',
    author: 'analyst',
    conviction: 3,
    thesis:
      'Down 7% from cost -- the mildest drawdown in the book and the one '
      + 'with the widest range of outcomes. Core advertising is compounding; '
      + 'Reality Labs is consuming roughly a fifth of operating profit.',
    differentiated:
      'We value the two separately and most of the street does not. On our '
      + 'decomposition the advertising business alone supports the current '
      + 'price, which makes Reality Labs a free option with a negative '
      + 'carry.',
    risk:
      'The negative carry is not optional and management has not bounded it. '
      + 'An unbounded commitment is not a free option.',
    catalyst: 'Q4 Reality Labs loss guidance for 2027.',
    valuation: 'Bull 880. Base 720. Bear 520.',
    targets: { bull: 880, base: 720, bear: 520 },
  },
  {
    symbol: 'JPM',
    author: 'cio',
    conviction: 3,
    thesis:
      'Down 4% from cost. A fortress balance sheet trading near tangible '
      + 'book times a normalised ROTCE we think is 17%, not the 15% the '
      + 'market underwrites.',
    differentiated:
      'The difference is entirely in the credit normalisation assumption. '
      + 'We think reserve build is being read as a credit signal when it is '
      + 'a CECL mechanic.',
    risk: 'If it is a credit signal, the 17% is wrong and so is the price.',
    catalyst: 'Q4 NCO rate on card.',
    valuation: 'Bull 360. Base 310. Bear 230.',
    targets: { bull: 360, base: 310, bear: 230 },
  },
]

/* ── Thoughts and Prompts ───────────────────────────────────────────────── */

/**
 * `quick_thoughts` carries both, distinguished by `idea_type`. A Thought is an
 * observation; a Prompt is a question someone owes an answer to. Keeping them
 * in one list keeps the voices consistent.
 *
 * `day` is an offset into the 45 working days, 0 being the oldest.
 */
export const THOUGHTS = [
  { day: 1, author: 'analyst', symbol: 'ASML', sentiment: 'concerned', source_type: 'earnings',
    content: 'Bookings miss is being read as demand. Worth checking whether High-NA acceptance timing explains the whole gap before we treat it as a signal.' },
  { day: 1, author: 'pm', symbol: 'CAT', sentiment: 'bullish', source_type: 'general',
    content: 'Dealer inventory still below the pre-2024 average with backlog up. That is not what cyclical peak looks like.' },
  { day: 2, author: 'cio', symbol: 'UNH', sentiment: 'concerned', source_type: 'news_article',
    content: 'Fourth consecutive quarter where utilisation came in above where it was underwritten. At some point that stops being noise.' },
  { day: 3, author: 'analyst', symbol: 'NVDA', sentiment: 'curious', source_type: 'conversation',
    content: 'Every one of the four largest datacentre customers is funding an internal alternative. Nobody seems to net that against the TAM.' },
  { day: 3, author: 'pm', symbol: 'PG', sentiment: 'neutral', source_type: 'earnings',
    content: 'Three years of price/mix, volume flat. The compounding is real; the mechanism is finite.' },
  { day: 4, author: 'analyst', symbol: 'GOOGL', sentiment: 'bullish', source_type: 'earnings',
    content: 'Query volume grew and monetisation per query held. The disruption case needed both to break.' },
  { day: 5, author: 'cio', symbol: 'LLY', sentiment: 'excited', source_type: 'research',
    content: 'Fill-finish capacity is the part of this that cannot be bought on a two-year horizon. That is the whole position.' },
  { day: 6, author: 'analyst', symbol: 'MSFT', sentiment: 'concerned', source_type: 'earnings',
    content: 'Azure AI disclosed as a growth contribution, not a level. Unverifiable is being priced as absent and I think that is fair.' },
  { day: 7, author: 'pm', symbol: 'DE', sentiment: 'curious', source_type: 'price_move',
    content: 'If the CAT reshoring read is right we should own DE too, and we own none of it. Either the theme is wrong or the book is.' },
  { day: 8, author: 'founder', symbol: 'NFLX', sentiment: 'neutral', source_type: 'general',
    content: 'NFLX shows up top of the loss screen again. It is a split, not a loss. We need the screen to know the difference.' },
  { day: 9, author: 'analyst', symbol: 'TSM', sentiment: 'bullish', source_type: 'research',
    content: 'Pricing power went UP over the period the stock fell a third. Worth writing that down plainly.' },
  { day: 10, author: 'cio', symbol: 'JPM', sentiment: 'neutral', source_type: 'earnings',
    content: 'Reserve build is being read as a credit signal. It is a CECL mechanic until the NCO rate says otherwise.' },
  { day: 11, author: 'analyst', symbol: 'META', sentiment: 'curious', source_type: 'general',
    content: 'Advertising alone supports the price on our numbers, which makes Reality Labs a free option. Except management has never bounded the spend.' },
  { day: 12, author: 'pm', symbol: 'COST', sentiment: 'neutral', source_type: 'general',
    content: 'Membership income is the earnings. Everything else is a logistics business run at cost.' },
  { day: 13, author: 'analyst', symbol: 'AVGO', sentiment: 'bullish', source_type: 'earnings',
    content: 'Custom silicon backlog is the hedge against the NVDA merchant-share question. Same theme, opposite side.' },
  { day: 14, author: 'cio', symbol: 'ABBV', sentiment: 'curious', source_type: 'research',
    content: 'If the GLP-1 capacity moat is real, the interesting question is who else has fill-finish at scale.' },
  { day: 15, author: 'pm', symbol: 'GE', sentiment: 'bullish', source_type: 'news_article',
    content: 'Grid orders are following the datacentre build with about a four-quarter lag. That lag is the opportunity.' },
  { day: 16, author: 'analyst', symbol: 'AAPL', sentiment: 'neutral', source_type: 'general',
    content: 'Up 35% from cost and the AI story has contributed nothing to it. Services did the work.' },
  { day: 17, author: 'cio', symbol: 'UNH', sentiment: 'bearish', source_type: 'conversation',
    content: 'Discussed with Emily. Neither of us can state the current thesis without restating the one that already failed.' },
  { day: 18, author: 'analyst', symbol: 'ASML', sentiment: 'bullish', source_type: 'research',
    content: 'Checked it: service revenue on the installed base is about a quarter of gross profit and does not cycle. Nobody models it separately.' },
  { day: 19, author: 'pm', symbol: 'SHW', sentiment: 'neutral', source_type: 'earnings',
    content: 'Volume down, price up, margin up. Same pattern as PG and the same question about how long it runs.' },
  { day: 20, author: 'analyst', symbol: 'AMD', sentiment: 'curious', source_type: 'price_move',
    content: 'If merchant silicon share is the NVDA risk, AMD is the direct expression of the other side. We have no position and no view.' },
  { day: 21, author: 'founder', symbol: null, sentiment: 'neutral', source_type: 'general',
    content: 'Three of the four largest drawdowns in the book are the same theme. That is a concentration we chose without choosing it.' },
  { day: 22, author: 'cio', symbol: 'LLY', sentiment: 'concerned', source_type: 'news_article',
    content: 'Oral formulation timelines pulling in. That is the one development that retires our edge rather than tests it.' },
  { day: 23, author: 'pm', symbol: 'CAT', sentiment: 'neutral', source_type: 'general',
    content: 'Up 37%. The business is fine and the position size is the thing I am actually worried about.' },
  { day: 24, author: 'analyst', symbol: 'NOW', sentiment: 'neutral', source_type: 'general',
    content: 'Second name where the carrying basis predates a split. Same hygiene problem as NFLX, same wrong conclusion if you screen on it.' },
  { day: 25, author: 'analyst', symbol: 'CRM', sentiment: 'bearish', source_type: 'earnings',
    content: 'Seat growth decelerating while AI pricing is per-seat. The pricing model and the growth model are in tension.' },
  { day: 26, author: 'cio', symbol: 'V', sentiment: 'concerned', source_type: 'news_article',
    content: 'European retail payments review timeline looks like 2027, not 2030. We have an opinion here and no evidence.' },
  { day: 27, author: 'pm', symbol: 'HON', sentiment: 'curious', source_type: 'research',
    content: 'Portfolio reshuffle makes the segments comparable for the first time in years. Worth a fresh look.' },
  { day: 28, author: 'analyst', symbol: 'MSFT', sentiment: 'curious', source_type: 'conversation',
    content: 'If Q2 discloses the Azure AI level and it is good, being underweight is the expensive way to be wrong.' },
  { day: 29, author: 'cio', symbol: 'TMO', sentiment: 'neutral', source_type: 'general',
    content: 'Bioprocessing destocking has run four quarters. Comparisons get easy regardless of demand.' },
  { day: 30, author: 'pm', symbol: 'LIN', sentiment: 'bullish', source_type: 'earnings',
    content: 'Pricing holds through volume declines every cycle and every cycle the market forgets.' },
  { day: 31, author: 'analyst', symbol: 'NVDA', sentiment: 'neutral', source_type: 'general',
    content: 'Conviction stays at 3. The range of outcomes is genuinely symmetric and pretending otherwise would be false precision.' },
  { day: 32, author: 'founder', symbol: null, sentiment: 'curious', source_type: 'general',
    content: 'We have three recommendations outstanding with no decision for more than a week. The queue is where process goes to die.' },
  { day: 33, author: 'cio', symbol: 'UNH', sentiment: 'bearish', source_type: 'research',
    content: 'Segment disclosure no longer lets us verify the Optum margin assumption the original thesis rested on. That is disqualifying for the thesis, not necessarily for the position.' },
  { day: 34, author: 'pm', symbol: 'XOM', sentiment: 'neutral', source_type: 'general',
    content: 'No energy exposure at all. Deliberate, but it should be a decision we revisit rather than a default.' },
  { day: 35, author: 'analyst', symbol: 'GOOGL', sentiment: 'concerned', source_type: 'news_article',
    content: 'Remedies ruling is the one outcome on this name I cannot underwrite from here.' },
  { day: 36, author: 'pm', symbol: 'WMT', sentiment: 'curious', source_type: 'earnings',
    content: 'Advertising and marketplace are now a meaningful share of profit. That is a different multiple than a grocer.' },
  { day: 37, author: 'analyst', symbol: 'ADBE', sentiment: 'bearish', source_type: 'general',
    content: 'Generative tooling is commoditising the thing the subscription was for. Hard to see the pricing hold.' },
  { day: 38, author: 'cio', symbol: 'BLK', sentiment: 'neutral', source_type: 'research',
    content: 'Private markets fee rate is the entire story and the disclosure is the worst in the group.' },
  { day: 39, author: 'pm', symbol: 'NEE', sentiment: 'bullish', source_type: 'news_article',
    content: 'Interconnection queue is the bottleneck and the people who own the queue positions win regardless of the technology.' },
  { day: 40, author: 'analyst', symbol: 'TSM', sentiment: 'neutral', source_type: 'general',
    content: 'Discount rate, not probability. If the geopolitical risk is binary that framing fails and I have no edge on which it is.' },
  { day: 41, author: 'founder', symbol: null, sentiment: 'neutral', source_type: 'general',
    content: 'Reviewed the last twelve decisions. The ones that went wrong were sized right; the ones that went right were sized small. That is the pattern to fix.' },
  { day: 42, author: 'cio', symbol: 'LLY', sentiment: 'excited', source_type: 'earnings',
    content: 'Capacity update confirms the constraint is still binding into 2028. Thesis intact.' },
  { day: 43, author: 'pm', symbol: 'CAT', sentiment: 'neutral', source_type: 'general',
    content: 'Trimming is not a view on the business. Writing that in the note so the retrospective does not misread it.' },
  { day: 43, author: 'analyst', symbol: 'META', sentiment: 'curious', source_type: 'general',
    content: 'Waiting on the 2027 Reality Labs guide before changing anything. An unbounded commitment is not a free option.' },
  { day: 44, author: 'cio', symbol: 'UNH', sentiment: 'neutral', source_type: 'conversation',
    content: 'Decision made. Half out. The remaining half is a position, not a thesis, and the review should say so.' },
  { day: 44, author: 'analyst', symbol: 'ASML', sentiment: 'bullish', source_type: 'general',
    content: 'Added. Two quarters of evidence for the timing read and none against it.' },
  { day: 45, author: 'founder', symbol: null, sentiment: 'neutral', source_type: 'general',
    content: 'Quarter-end. Three themes carried the book and one of them we never chose explicitly.' },
  { day: 45, author: 'pm', symbol: 'GE', sentiment: 'bullish', source_type: 'general',
    content: 'Starting the work properly. The four-quarter grid lag is the whole idea and it is testable.' },
]

export const PROMPTS = [
  { day: 2, author: 'cio', assignee: 'analyst', symbol: 'ASML',
    content: 'Can you separate the High-NA acceptance timing from underlying bookings and tell me what the gap actually is? I want a number, not a direction.' },
  { day: 3, author: 'pm', assignee: 'analyst', symbol: 'NVDA',
    content: 'What share of the datacentre line is the four largest customers, and what is each of them spending on an internal alternative?' },
  { day: 5, author: 'founder', assignee: 'pm', symbol: 'CAT',
    content: 'If the reshoring theme is right, why do we own exactly one name in it? Give me the three we should own and why we do not.' },
  { day: 6, author: 'cio', assignee: 'cio', symbol: 'UNH',
    content: 'Write the current thesis in three sentences without referring to the original one. If that cannot be done, that is the answer.' },
  { day: 8, author: 'analyst', assignee: 'founder', symbol: 'NFLX',
    content: 'Can the loss screen exclude names whose basis predates a split? It is surfacing the wrong five names every week.' },
  { day: 9, author: 'pm', assignee: 'pm', symbol: 'PG',
    content: 'Decompose the last twelve quarters of organic growth into price, mix and volume. I want to see the point where price stops contributing.' },
  { day: 11, author: 'cio', assignee: 'analyst', symbol: 'MSFT',
    content: 'What would Azure AI have to disclose at Q2 for us to be clearly wrong on being underweight?' },
  { day: 13, author: 'analyst', assignee: 'cio', symbol: 'LLY',
    content: 'Who else has fill-finish capacity at scale? If the answer is nobody, that is a bigger statement than our position size implies.' },
  { day: 15, author: 'founder', assignee: 'cio', symbol: null,
    content: 'Three of our four largest drawdowns are the same theme. Was that a decision? If not, how would we have caught it?' },
  { day: 17, author: 'pm', assignee: 'analyst', symbol: 'AVGO',
    content: 'Does the custom silicon backlog genuinely hedge the NVDA merchant-share risk, or are we just long the same capex twice?' },
  { day: 19, author: 'cio', assignee: 'pm', symbol: 'GE',
    content: 'Test the four-quarter grid lag against the last two build cycles. If it does not hold, the theme needs a different mechanism.' },
  { day: 22, author: 'analyst', assignee: 'cio', symbol: 'LLY',
    content: 'What is the earliest credible date an oral GLP-1 reaches scale manufacture? That date is when our edge expires.' },
  { day: 25, author: 'founder', assignee: 'founder', symbol: null,
    content: 'Three recommendations have been open more than a week. What is the actual bottleneck -- information, or somebody\'s calendar?' },
  { day: 27, author: 'pm', assignee: 'analyst', symbol: 'CRM',
    content: 'If AI pricing is per-seat and seats are decelerating, what does the revenue bridge look like in 2028?' },
  { day: 29, author: 'cio', assignee: 'analyst', symbol: 'V',
    content: 'Find me evidence on the European A2A timeline. We have had an opinion for a month and no evidence, and that is backwards.' },
  { day: 31, author: 'analyst', assignee: 'pm', symbol: 'XOM',
    content: 'We hold no energy. Is that a decision with a rationale or a gap nobody has owned?' },
  { day: 34, author: 'founder', assignee: 'cio', symbol: 'UNH',
    content: 'Before any sizing change: what would have told us earlier, and is that signal something we can watch on the other positions?' },
  { day: 37, author: 'pm', assignee: 'analyst', symbol: 'TSM',
    content: 'Is the geopolitical risk continuous or binary? You said you have no edge -- say what evidence would give you one.' },
  { day: 40, author: 'cio', assignee: 'pm', symbol: 'PG',
    content: 'The staples exhaustion call is two quarters old and the stock is up. At what point is being early just being wrong?' },
  { day: 42, author: 'founder', assignee: 'founder', symbol: null,
    content: 'For the retrospective: pull every decision where we were right on direction and small on size. I think that is the whole pattern.' },
]
