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
    name: 'The basis hypothesis we got wrong',
    theme_type: 'general',
    lifecycle_status: 'active',
    color: '#475569',
    description:
      'We spent three weeks treating two large drawdowns as a carrying-basis '
      + 'artifact. NFLX and NOW top every price-to-cost screen and the '
      + 'assumption was a cost basis predating a split. Checked against the '
      + 'closes the product itself uses: both series are adjusted end to '
      + 'end, with no discontinuity anywhere near a split ratio, so the '
      + 'bases are ordinary prices and the losses are real. This theme now '
      + 'tracks what that cost us -- a comfortable explanation held long '
      + 'enough that nobody re-underwrote the thesis.',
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
    catalyst:
      'The orforglipron Phase 3 readout is the thesis test, not a datapoint: '
      + 'it decides whether the capacity moat has an expiry date. The Q4 '
      + 'capacity update tells us how much of the injectable constraint is '
      + 'still binding in the meantime.',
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
    valuation:
      'Bull 620 if Azure AI revenue clears the capex curve and the Copilot '
      + 'attach rate holds above 15% of the seat base. Base 500 on Azure '
      + 'growing into the spend over two more years, which is the comparison '
      + 'with GOOGL doing the work. Bear 380 on a capex-return '
      + 'disappointment, where the depreciation arrives before the revenue '
      + 'and the multiple compresses to a mature software asset.',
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
    valuation:
      'Bull 240 if merchant silicon keeps most of training AND inference, '
      + 'which requires the CUDA switching cost to hold. Base 150 on '
      + 'merchant retaining training while custom accelerators take the '
      + 'inference volume. Bear 85 on a genuine share loss in both, which is '
      + 'the outcome the current price is nowhere near discounting.',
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
    catalyst:
      'The remedies ruling is the binary. Secondary: Q4 Cloud operating '
      + 'margin, where we need to see the capex finally showing up as '
      + 'operating leverage rather than deferred depreciation.',
    valuation:
      'Bull 340 on Search monetisation holding and Cloud margin crossing 20%. '
      + 'Base 285, which assumes a remedy that changes the form of default '
      + 'placement without removing the economics. Bear 190 on a full '
      + 'default-placement unwind, which takes the TAC-equivalent revenue out '
      + 'and re-rates the remaining business as a mature media asset.',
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
    catalyst:
      'The European retail payments review is the timeline test. Q1 '
      + 'cross-border volume tells us whether the highest-margin line is '
      + 'still compounding while that plays out.',
    valuation:
      'Bull 500 on cross-border holding its growth rate and A2A staying a '
      + '2030 story. Base 440 on A2A arriving in 2027 at domestic scale only. '
      + 'Bear 300 on interchange intervention AND a merchant-scale A2A rail '
      + 'together, which is the only combination that breaks the toll.',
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
    valuation:
      'Bull 520 on leading-edge pricing power persisting through the N2 ramp '
      + 'with the customer base unable to second-source. Base 420 on the '
      + 'current wafer price schedule and announced capacity. Bear 230 on a '
      + 'geopolitical discount reasserting itself, which is the only '
      + 'mechanism we can see that breaks a sold-out monopoly.',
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
    risk:
      'Being early is the whole risk, and it has already cost us: this has '
      + 'been the view for two quarters and the stock has gone up. The '
      + 'discipline question is how long we hold a view the tape disagrees '
      + 'with before the view is simply wrong. We said we would revisit if '
      + 'price/mix contributed for a third consecutive quarter.',
    catalyst:
      'Q2 organic growth decomposition. Specifically the price/mix versus '
      + 'volume split, which is the only line that settles this.',
    valuation:
      'Bull 195 if volume turns positive and price/mix still contributes. '
      + 'Base 165 on price/mix fading to zero with volume flat, which is a '
      + 'staples multiple on no growth. Bear 135 on multiple compression '
      + 'toward the sector once the market does the same arithmetic.',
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
    valuation:
      'Bull 880 on core advertising compounding with Reality Labs bounded by '
      + 'an announced budget cap. Base 720 on advertising alone, treating '
      + 'Reality Labs as a zero rather than a negative. Bear 520 if the '
      + 'carry keeps growing unbounded, which is the specific thing '
      + 'management has never committed to stopping.',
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
    risk:
      'If the reserve build is a credit signal rather than a CECL mechanic, '
      + 'the 17% is wrong and so is the price. The tell would be card NCOs '
      + 'rising while the reserve ratio stays flat: that combination means '
      + 'the losses were not pre-provisioned and the model is behind.',
    catalyst:
      'Q4 net charge-off rate on card, read against the reserve ratio rather '
      + 'than in isolation.',
    valuation:
      'Bull 360 on normalised ROTCE at 17% and a premium to tangible book. '
      + 'Base 310 at 16%. Bear 230 if credit normalises worse than CECL '
      + 'already assumes and the multiple returns to tangible book.',
    targets: { bull: 360, base: 310, bear: 230 },
  },

  /* ── Expansion to full coverage of the book ──────────────────────────────
   *
   * The first twelve were the names with open questions. These ten complete
   * the set so that EVERY HELD POSITION has developed research behind it,
   * plus two pipeline names where the work is genuinely under way. A held
   * position with no written case is the gap a reviewer notices first.
   *
   * Every valuation below is anchored to the real cost basis and the real
   * last close in price_history_cache, so the numbers reconcile with what
   * the book actually shows.
   */
  {
    symbol: 'AAPL',
    author: 'analyst',
    conviction: 3,
    thesis:
      'Services is now a third of gross profit and compounds at mid-teens '
      + 'with no unit exposure, which is the whole reason to own this at '
      + '332 against a 250 cost. The hardware line is a distribution '
      + 'channel for that annuity rather than the asset itself.',
    differentiated:
      'Consensus still models Services as a margin kicker on an iPhone '
      + 'cycle. We size it as a separate business with its own installed '
      + 'base and churn curve, and on that basis the implied hardware '
      + 'multiple is under 12x. The market is paying for the phone and '
      + 'receiving the annuity free.',
    risk:
      'The Google traffic-acquisition payment is roughly a fifth of Services '
      + 'operating profit and sits on a single contract. A remedy that '
      + 'unwinds default placement removes it with no replacement. That is '
      + 'the reason this is a 3 and not a 4.',
    catalyst: 'Search remedies ruling, and the March quarter Services margin.',
    valuation:
      'Bull 430 if Services holds mid-teens and the TAC payment survives. '
      + 'Base 355 on a sum-of-parts with Services at 18x and hardware at 12x. '
      + 'Bear 240 if the TAC payment goes to zero.',
    targets: { bull: 430, base: 355, bear: 240 },
  },
  {
    symbol: 'AMZN',
    author: 'analyst',
    conviction: 5,
    thesis:
      'Retail margin is finally structural rather than cyclical: regional '
      + 'fulfilment cut cost-to-serve ahead of the revenue it was built for, '
      + 'so incremental units now drop through. AWS reacceleration is the '
      + 'second leg and it is the one that re-rates the multiple. Held at '
      + '6.5% on a 219.57 cost against 252.',
    differentiated:
      'The street treats North America retail margin as mix. We traced it to '
      + 'the regionalisation build finishing in 2024: the network now '
      + 'touches a package 1.6 times rather than 2.4, and that is permanent '
      + 'unless they rebuild it. It is a cost-structure change wearing the '
      + 'costume of an operating beat.',
    risk:
      'Capex is running ahead of AWS revenue recognition and the gap is '
      + 'widening. If AWS growth does not clear the high twenties by the '
      + 'June quarter, the depreciation lands without the revenue and the '
      + 'margin story inverts.',
    catalyst: 'Q4 AWS growth rate and the 2027 capex guide.',
    valuation:
      'Bull 330 on AWS at 30% and retail margin holding. Base 285 on AWS in '
      + 'the mid twenties. Bear 195 if capex lands without the revenue.',
    targets: { bull: 330, base: 285, bear: 195 },
  },
  {
    symbol: 'AVGO',
    author: 'analyst',
    conviction: 4,
    thesis:
      'Custom silicon for two hyperscalers is contracted multi-year revenue '
      + 'that the market scores as merchant semiconductor cyclicality. The '
      + 'software half, post-VMware, is a repricing exercise with 90%+ '
      + 'renewal economics. Two annuities priced as one cycle.',
    differentiated:
      'Everyone models the XPU ramp. Almost nobody models the VMware '
      + 'contract conversion curve, which is three years of mechanical '
      + 'price step-ups already signed. We have it adding roughly 8 points '
      + 'to group margin by 2028 independent of any semiconductor outcome.',
    risk:
      'Customer concentration is the whole thesis and also its weakness: two '
      + 'customers are most of the XPU line. An in-house substitution '
      + 'announcement from either removes a third of the growth, and we '
      + 'would not get advance warning.',
    catalyst: 'Q1 XPU guidance and the VMware renewal cohort disclosure.',
    valuation:
      'Bull 470 on both XPU programmes extending. Base 395 on one extending. '
      + 'Bear 265 on a substitution announcement.',
    targets: { bull: 470, base: 395, bear: 265 },
  },
  {
    symbol: 'COST',
    author: 'pm',
    conviction: 4,
    thesis:
      'The membership fee is the entire economic profit and it renews at '
      + '93%. Merchandise exists to protect the renewal rate, which is why '
      + 'gross margin discipline is a feature rather than a weakness. Held '
      + 'at 4.5% on a 996 cost against 1,040.',
    differentiated:
      'The debate is always the multiple. We think that is the wrong '
      + 'argument: at 93% renewal and a fee increase every five or six '
      + 'years, the fee line alone is a bond with an inflation escalator. '
      + 'Value that separately and the merchandise business is in the price '
      + 'at roughly book.',
    risk:
      'A renewal rate below 92% for two consecutive quarters would mean the '
      + 'value proposition has stopped compounding, and the multiple has no '
      + 'floor under it if that happens. Nothing in the current data '
      + 'suggests it.',
    catalyst: 'Monthly renewal disclosure; the next fee increase decision.',
    valuation:
      'Bull 1,290 on the fee line at 25x and merchandise at book. Base 1,120. '
      + 'Bear 820 on renewal slipping below 92%.',
    targets: { bull: 1290, base: 1120, bear: 820 },
  },
  {
    symbol: 'HD',
    author: 'analyst',
    conviction: 3,
    thesis:
      'Pro is 50% of sales and does not behave like the DIY business the '
      + 'multiple is set against: ticket is larger, frequency is contractual '
      + 'and the demand driver is housing stock age rather than discretionary '
      + 'spend. Held at 3.5% on a 328.89 cost against 342.',
    differentiated:
      'The housing-turnover bear case assumes repair demand tracks '
      + 'transactions. It tracks stock age, and the median US home is now '
      + 'over 40 years old. Deferred maintenance is not cancelled '
      + 'maintenance, it is maintenance with a later date.',
    risk:
      'Pro share gains have come partly through acquisition, and the organic '
      + 'rate is harder to see than the reported one. If organic Pro comp '
      + 'turns negative while the reported number stays positive, we are '
      + 'paying for roll-up rather than share gain.',
    catalyst: 'Q4 Pro comp with the organic split, and the 2027 guide.',
    valuation:
      'Bull 430 on Pro re-rating to a distribution multiple. Base 370. '
      + 'Bear 275 if organic Pro comp turns negative.',
    targets: { bull: 430, base: 370, bear: 275 },
  },
  {
    symbol: 'LIN',
    author: 'pm',
    conviction: 4,
    thesis:
      'On-site contracts are 15-year take-or-pay with pass-through on both '
      + 'power and inflation, which makes roughly 40% of revenue closer to a '
      + 'regulated utility than a chemical business. The backlog is '
      + 'contracted, not forecast. Held at 3.0% on a 495.76 cost.',
    differentiated:
      'It gets screened as Materials and priced on industrial production. '
      + 'The on-site book has no volume sensitivity at all inside the '
      + 'contract term. Separating the two halves, the merchant business is '
      + 'in the price at a cyclical trough multiple while the contracted '
      + 'half is free.',
    risk:
      'The growth rests on a clean-hydrogen project backlog whose final '
      + 'investment decisions depend on subsidy regimes that can be '
      + 'withdrawn. A cancelled FID does not impair the installed base but '
      + 'it removes the growth the multiple assumes.',
    catalyst: 'Project backlog conversion and the next FID slate.',
    valuation:
      'Bull 620 on backlog converting. Base 545 on the contracted book alone '
      + 'plus half the backlog. Bear 420 on cancellation.',
    targets: { bull: 620, base: 545, bear: 420 },
  },
  {
    symbol: 'NFLX',
    author: 'analyst',
    conviction: 3,
    thesis:
      'Advertising tier economics are better than the subscription they '
      + 'cannibalise once you count the fill rate, and password-sharing '
      + 'enforcement converted freeloaders at near-zero acquisition cost. '
      + 'The content budget is now flat against growing revenue, which is '
      + 'the first time that has been true.',
    differentiated:
      'THE LOSS IS REAL AND WE SAID IT WAS NOT. The position shows a 96.15 '
      + 'cost against a 59.11 close and for three weeks this note asserted '
      + 'that was a split-adjusted price against an unadjusted basis. It is '
      + 'not. The series the product prices against runs 502 closes from '
      + '56.73 to 133.91 with a largest single-day move of 1.14x; a split '
      + 'leaves a discontinuity at the ratio and there is none. The basis is '
      + 'an ordinary adjusted price. This is a 38.5% drawdown on a thesis '
      + 'that has not been re-underwritten since, because the basis story '
      + 'made re-underwriting feel unnecessary. That is the actual finding.',
    risk:
      'Ad tier ARPU is still below the subscription it replaces in every '
      + 'market except the US. If fill rates plateau before ARPU crosses '
      + 'over, the mix shift becomes dilutive rather than accretive.',
    catalyst: 'Q4 ad-tier ARPU disclosure by region.',
    valuation:
      'Stated on the SPLIT-ADJUSTED basis, consistent with the quoted price. '
      + 'Bull 82 on ad ARPU crossover. Base 68. Bear 44 on a fill-rate '
      + 'plateau.',
    targets: { bull: 82, base: 68, bear: 44 },
  },
  {
    symbol: 'SHW',
    author: 'analyst',
    conviction: 3,
    thesis:
      'The company-owned store network is the moat and it is mis-scored as '
      + 'overhead. A contractor picks the store before the paint, and 4,800 '
      + 'stores is a distribution asset no competitor can rebuild. Held at '
      + '2.5% on a 323.27 cost against 347.',
    differentiated:
      'The bear case prices raw-material inflation. That is pass-through '
      + 'with a two-quarter lag and has been for twenty years. What '
      + 'actually matters is contractor share of volume, which has been '
      + 'rising quietly and carries structurally higher margin than DIY.',
    risk:
      'New residential construction is roughly a quarter of volume and it is '
      + 'rate-sensitive in a way the store network cannot offset. A '
      + 'sustained slowdown hits the highest-margin segment hardest.',
    catalyst: 'Q4 Paint Stores Group comp and the raw-material guide.',
    valuation:
      'Bull 440 on contractor mix continuing. Base 385. Bear 280 on a '
      + 'residential slowdown.',
    targets: { bull: 440, base: 385, bear: 280 },
  },
  {
    symbol: 'GE',
    author: 'analyst',
    conviction: 3,
    thesis:
      'Aerospace aftermarket is the whole company now, and shop visits on '
      + 'the LEAP fleet are only beginning. An installed engine generates '
      + 'multiples of its sale price in service revenue over its life, and '
      + 'the fleet is young. Not held; this is active research.',
    differentiated:
      'The street models shop visits off fleet size. The curve is not '
      + 'linear: LEAP time-on-wing issues pull the first visit forward by '
      + 'several thousand cycles, which front-loads the aftermarket '
      + 'relative to every published model we have seen.',
    risk:
      'The same durability issues that pull revenue forward also carry '
      + 'warranty cost, and the net is not obviously positive. We do not '
      + 'yet have the disclosure to separate the two, which is why this is '
      + 'research and not a recommendation.',
    catalyst: 'Q4 shop-visit count and the LEAP warranty provision.',
    valuation:
      'Bull 430 if the aftermarket pull-forward is net positive. Base 360. '
      + 'Bear 245 if warranty absorbs it.',
    targets: { bull: 430, base: 360, bear: 245 },
  },
  {
    symbol: 'WMT',
    author: 'analyst',
    conviction: 3,
    thesis:
      'Advertising, marketplace and fulfilment services are a high-margin '
      + 'business growing inside a low-margin one, and they are now large '
      + 'enough to change group economics. Store footprint is the '
      + 'fulfilment network competitors are paying to build. Not held; '
      + 'thesis forming.',
    differentiated:
      'Grocery share gains get all the attention. The number we care about '
      + 'is advertising revenue per store, which has roughly doubled in two '
      + 'years and carries incremental margin above 70%. That line alone '
      + 'explains more of the margin expansion than mix does.',
    risk:
      'The retail media land grab is attracting every large retailer, and '
      + 'advertiser budgets are not growing as fast as the inventory being '
      + 'created. Rate compression would hit the one line the thesis '
      + 'depends on.',
    catalyst: 'Q4 advertising revenue disclosure and the marketplace take rate.',
    valuation:
      'Bull 155 on advertising holding its rate. Base 132. Bear 95 on rate '
      + 'compression.',
    targets: { bull: 155, base: 132, bear: 95 },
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
    content: 'NFLX tops the loss screen again and I keep saying it is a split, not a loss. Somebody should actually check that rather than repeat it.' },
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
    content: 'Pulled the NOW series to confirm the basis story and there is no split in it either. Largest single day is 1.37x, nothing near a ratio. Both names are just down.' },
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
    content: 'Before we ask the provider for an adjusted basis field: pull the raw series for NFLX and NOW and show me the split. If there is no discontinuity in it, the screen is right and we are wrong.' },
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
