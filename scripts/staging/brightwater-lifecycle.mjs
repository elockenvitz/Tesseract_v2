/**
 * Brightwater Capital — the decision lifecycle, written as WHOLE CHAINS.
 *
 * WHY A CHAIN AND NOT A TABLE PER ENTITY.
 *
 * A decision in this product is four records, and the project's own note says
 * it must stay four: `trade_queue_items` (the analyst's recommendation) ->
 * `decision_requests` (the formal ask plus the PM's ruling) ->
 * `accepted_trades` (the Trade Book row, the ONLY committed trade) ->
 * `decision_reviews` + `price_target_outcomes` (the retrospective).
 *
 * Seeding those four tables independently is exactly how you get a demo where
 * the Trade Book shows an execution with no recommendation behind it and the
 * Outcomes page reviews a decision nobody made. So each entry below is one
 * case from idea to retrospective, and the seeder walks it in order. The
 * chronology is then a property of the data rather than something checked
 * afterwards: `idea_day < recommendation.day <= decision.day <= trade.day <
 * review.day` is asserted for every case before a single row is written.
 *
 * WEIGHT RECONCILIATION.
 *
 * `target_weight` on an executed trade is the weight the position ACTUALLY
 * carries in the current holdings snapshot. `delta_weight` is the change that
 * trade made. The pre-trade weight is therefore `target - delta`, which is
 * what the narrative quotes. This makes the Trade Book reconcile against
 * `portfolio_holdings_positions` by construction, and the seeder verifies it:
 * an executed trade whose `target_weight` disagrees with the live position
 * weight is a failure, not a rounding note.
 *
 * Non-held names (an idea that never became a position) carry no
 * `target_weight` against the snapshot, because there is nothing to
 * reconcile against -- and the cases below never pretend otherwise.
 *
 * PRICES.
 *
 * Every `price_at_acceptance` is looked up from `price_history_cache` at the
 * trade's own date -- the real close, not a number invented to suit the
 * story. A decision dated day 38 cannot see day 41's price, and the seeder
 * resolves each price from the date rather than from the outcome.
 *
 * `day` is an offset into the 45 working days, 1 being the oldest.
 */

/* ── Dispositions present, deliberately ─────────────────────────────────────
 *
 *   approved + executed + reviewed    the complete happy path
 *   approved with MODIFIED SIZING     PM cut the analyst's ask
 *   rejected                          PM declined, with a reason
 *   deferred                          waiting on a named catalyst
 *   withdrawn by the analyst          new information retired the idea
 *   open recommendation, no ruling    the queue the founder complained about
 *   early-stage idea, no ask yet      research in flight
 *
 * A demo with only the happy path teaches a reviewer that the product cannot
 * express the others.
 */

export const CASES = [
  /* ── 1. ASML: the add that worked, reviewed well ───────────────────── */
  {
    key: 'asml-add-on-timing-read',
    symbol: 'ASML',
    author: 'analyst',
    action: 'add',
    // `trade_stage` has no 'executed' -- that lives on `status`. The furthest
    // stage an idea reaches on the board is 'deciding'; the execution is
    // recorded by the status and by the accepted_trades row, not by the
    // stage. (trade_stage carries 15 labels from three overlapping
    // vocabularies; these cases stay inside the one the live rows use.)
    stage: 'deciding',
    status: 'executed',
    conviction: 4,
    idea_day: 18,
    rationale:
      'Add to ASML. The bookings gap is High-NA acceptance timing, not '
      + 'demand -- I can now show the split rather than assert it. Installed-'
      + 'base service revenue is roughly a quarter of gross profit and does '
      + 'not cycle, and nobody models it separately. Down a third from our '
      + 'cost on a monopoly whose customers cannot substitute.',
    thesis_direction: 'long',
    recommendation: {
      day: 38,
      urgency: 'medium',
      requested_action: 'add',
      requested_weight: 3.75,
      context_note:
        'Asking to take ASML from 2.5% to 3.75%. Two quarters of evidence '
        + 'for the timing read and none against it. Sizing deliberately '
        + 'below a full position until the Q4 bookings print.',
      status: 'accepted',
      decision_day: 41,
      decided_by: 'pm',
      decision_note:
        'Approved at the full ask. The timing decomposition is the first '
        + 'differentiated piece of work on this name in a year. Size it '
        + 'before the print, not after.',
    },
    trade: {
      day: 41,
      action: 'add',
      delta_weight: 1.25,
      execution_status: 'complete',
      execution_note: 'Worked over two sessions. No material impact.',
      reconciliation_status: 'matched',
      acceptance_note: 'Approved at the full ask on the timing decomposition.',
    },
    review: {
      day: 44,
      decision_quality: 'good',
      thesis_played_out: 'unknown',
      sizing_quality: 'appropriate',
      process_note:
        'Good process, outcome still unknown and that distinction matters. '
        + 'The analyst separated a timing artifact from a demand signal and '
        + 'showed the arithmetic. Sizing below a full position ahead of the '
        + 'catalyst was the right call whichever way the print goes.',
    },
  },

  /* ── 2. UNH: the loss, half exited, reviewed honestly ──────────────── */
  {
    key: 'unh-half-exit',
    symbol: 'UNH',
    author: 'cio',
    action: 'trim',
    // `trade_stage` has no 'executed' -- that lives on `status`. The furthest
    // stage an idea reaches on the board is 'deciding'; the execution is
    // recorded by the status and by the accepted_trades row, not by the
    // stage. (trade_stage carries 15 labels from three overlapping
    // vocabularies; these cases stay inside the one the live rows use.)
    stage: 'deciding',
    status: 'executed',
    conviction: 2,
    idea_day: 33,
    rationale:
      'Reduce UNH by half. The segment disclosure no longer lets us verify '
      + 'the Optum margin assumption the thesis rested on. Four consecutive '
      + 'quarters of utilisation above the underwriting. I cannot state the '
      + 'current thesis without restating the one that already failed, and '
      + 'that is disqualifying for the thesis.',
    thesis_direction: 'long',
    recommendation: {
      day: 40,
      urgency: 'high',
      requested_action: 'trim',
      requested_weight: 0,
      context_note:
        'Asking to exit completely, 3.5% to zero. Holding this because '
        + 'selling crystallises an admission is not a reason, and it is the '
        + 'only reason I can articulate.',
      status: 'accepted_with_modification',
      decision_day: 44,
      decided_by: 'pm',
      sizing_modified: true,
      approved_weight: 1.75,
      decision_note:
        'Half, not all. I agree the thesis is retired. I am not willing to '
        + 'exit the whole position into the rate notice when an adverse '
        + 'outcome is already most of what is priced. The remaining 1.75% is '
        + 'a position, not a thesis, and the review should say exactly that.',
    },
    trade: {
      day: 44,
      action: 'trim',
      delta_weight: -1.75,
      execution_status: 'complete',
      execution_note: 'Half the position out. Remainder flagged for review after the rate notice.',
      reconciliation_status: 'matched',
      acceptance_note: 'Sizing reduced from a full exit to half by the PM.',
    },
    review: {
      day: 45,
      decision_quality: 'bad',
      thesis_played_out: 'no',
      sizing_quality: 'too_large',
      process_note:
        'The decision to cut was right and late. We held four quarters past '
        + 'the point the underwriting assumption stopped being verifiable, '
        + 'and the thing that eventually forced it was a conversation, not a '
        + 'process. The signal we missed -- segment disclosure losing the '
        + 'granularity a thesis depends on -- is watchable on other '
        + 'positions and is now a standing checklist item.',
    },
  },

  /* ── 3. CAT: trimming a winner, correctly flagged as sizing ────────── */
  {
    key: 'cat-trim-on-size',
    symbol: 'CAT',
    author: 'pm',
    action: 'trim',
    // `trade_stage` has no 'executed' -- that lives on `status`. The furthest
    // stage an idea reaches on the board is 'deciding'; the execution is
    // recorded by the status and by the accepted_trades row, not by the
    // stage. (trade_stage carries 15 labels from three overlapping
    // vocabularies; these cases stay inside the one the live rows use.)
    stage: 'deciding',
    status: 'executed',
    conviction: 4,
    idea_day: 23,
    rationale:
      'Trim CAT. This is not a view on the business -- the dealer inventory '
      + 'and backlog combination still says mid-cycle, not peak. It is that '
      + 'the position is up 37% from cost and reshoring is our largest '
      + 'active exposure in a book where we never explicitly chose that '
      + 'concentration.',
    thesis_direction: 'long',
    recommendation: {
      day: 35,
      urgency: 'low',
      requested_action: 'trim',
      requested_weight: 3.5,
      context_note:
        'From 4.25% to 3.5%. Pure risk management. Writing the rationale '
        + 'carefully so the retrospective does not score this as a thesis '
        + 'change.',
      status: 'accepted',
      decision_day: 37,
      decided_by: 'cio',
      decision_note:
        'Approved. Agree on both counts: the business is fine and the '
        + 'exposure was unchosen. Worth noting we only caught the '
        + 'concentration because somebody looked, not because anything '
        + 'surfaced it.',
    },
    trade: {
      day: 37,
      action: 'trim',
      delta_weight: -0.75,
      execution_status: 'complete',
      execution_note: 'Trimmed into strength over three sessions.',
      reconciliation_status: 'matched',
      acceptance_note: 'Risk management, not a thesis change. Recorded as such deliberately.',
    },
    review: {
      day: 43,
      decision_quality: 'good',
      thesis_played_out: 'yes',
      sizing_quality: 'too_small',
      process_note:
        'Right decision, and the trim was too small. We took 0.75% off a '
        + 'theme that is still the largest active exposure in the book. The '
        + 'process finding is not about CAT: it is that theme-level exposure '
        + 'is invisible until somebody adds it up by hand.',
    },
  },

  /* ── 4. GOOGL: add, approved, executed, still early ────────────────── */
  {
    key: 'googl-add-on-search-resilience',
    symbol: 'GOOGL',
    author: 'analyst',
    action: 'add',
    // `trade_stage` has no 'executed' -- that lives on `status`. The furthest
    // stage an idea reaches on the board is 'deciding'; the execution is
    // recorded by the status and by the accepted_trades row, not by the
    // stage. (trade_stage carries 15 labels from three overlapping
    // vocabularies; these cases stay inside the one the live rows use.)
    stage: 'deciding',
    status: 'executed',
    conviction: 4,
    idea_day: 4,
    rationale:
      'Add to GOOGL. The AI-disruption case required query volume to migrate '
      + 'AND monetisation per query to fall. Volume grew and monetisation '
      + 'held. Cloud has crossed into funding its own capex, which is the '
      + 'comparison that makes MSFT look expensive rather than GOOGL cheap.',
    thesis_direction: 'long',
    recommendation: {
      day: 12,
      urgency: 'medium',
      requested_action: 'add',
      requested_weight: 6.5,
      context_note:
        'From 5.65% to 6.5%. The remedies ruling is the one risk I cannot '
        + 'underwrite, so I am asking for three quarters of a point, not two.',
      status: 'accepted',
      decision_day: 14,
      decided_by: 'pm',
      decision_note:
        'Approved. The volume-and-monetisation decomposition is the right '
        + 'frame and the sizing respects the remedies risk honestly.',
    },
    trade: {
      day: 14,
      action: 'add',
      delta_weight: 0.75,
      execution_status: 'complete',
      execution_note: 'Filled in one session.',
      reconciliation_status: 'matched',
      acceptance_note: 'Sized to respect the remedies risk.',
    },
    review: {
      day: 30,
      decision_quality: 'good',
      thesis_played_out: 'yes',
      sizing_quality: 'too_small',
      process_note:
        'Thesis played out and we were deliberately small for a reason that '
        + 'has not yet materialised. That is defensible, but it is the third '
        + 'case this quarter where we were right on direction and small on '
        + 'size. The pattern is worth a separate look.',
    },
  },

  /* ── 5. LLY: add, approved, executed, thesis confirmed ─────────────── */
  {
    key: 'lly-add-on-capacity-moat',
    symbol: 'LLY',
    author: 'cio',
    action: 'add',
    // `trade_stage` has no 'executed' -- that lives on `status`. The furthest
    // stage an idea reaches on the board is 'deciding'; the execution is
    // recorded by the status and by the accepted_trades row, not by the
    // stage. (trade_stage carries 15 labels from three overlapping
    // vocabularies; these cases stay inside the one the live rows use.)
    stage: 'deciding',
    status: 'executed',
    conviction: 5,
    idea_day: 5,
    rationale:
      'Add to LLY. The constraint is fill-finish capacity, not demand, and '
      + 'that is the part competitors cannot buy on a two-year horizon. We '
      + 'are up 28% and I think the market is still pricing the TAM rather '
      + 'than the bottleneck.',
    thesis_direction: 'long',
    recommendation: {
      day: 9,
      urgency: 'medium',
      requested_action: 'add',
      requested_weight: 6.0,
      context_note: 'From 5.25% to 6%. Highest conviction name in the book.',
      status: 'accepted',
      decision_day: 10,
      decided_by: 'pm',
      decision_note:
        'Approved same week. The capacity framing has been consistent for '
        + 'three quarters and the evidence keeps arriving.',
    },
    trade: {
      day: 10,
      action: 'add',
      delta_weight: 0.75,
      execution_status: 'complete',
      execution_note: 'Filled across two sessions.',
      reconciliation_status: 'matched',
      acceptance_note: 'Highest conviction position in the book.',
    },
    review: {
      day: 42,
      decision_quality: 'good',
      thesis_played_out: 'yes',
      sizing_quality: 'appropriate',
      process_note:
        'The Q4 capacity update confirmed the constraint binds into 2028. '
        + 'Thesis intact, sizing appropriate, and the oral-formulation risk '
        + 'is correctly identified as the thing that retires the edge rather '
        + 'than tests it. Best-documented case of the quarter.',
    },
  },

  /* ── 6. MSFT: the REJECTED recommendation ──────────────────────────── */
  {
    key: 'msft-trim-rejected',
    symbol: 'MSFT',
    author: 'analyst',
    action: 'trim',
    stage: 'deciding',
    status: 'rejected',
    conviction: 3,
    idea_day: 6,
    rationale:
      'Trim MSFT. Azure AI is disclosed as a growth contribution rather than '
      + 'a level, so the return on the capex cannot be verified from '
      + 'outside. We are down 12% from cost while GOOGL is up on comparable '
      + 'capital intensity, and I think the market is right to '
      + 'discriminate.',
    thesis_direction: 'long',
    recommendation: {
      day: 20,
      urgency: 'medium',
      requested_action: 'trim',
      requested_weight: 7.0,
      context_note:
        'From 9% to 7%. Not a call that the business is bad -- a call that '
        + 'we cannot underwrite the capex return at this weight.',
      status: 'rejected',
      decision_day: 24,
      decided_by: 'pm',
      decision_note:
        'Declined. The argument is that disclosure is insufficient, which is '
        + 'an argument for waiting for Q2, not for selling 2% ahead of it. '
        + 'If Q2 discloses the level and it is good, trimming here is the '
        + 'expensive way to be wrong. Revisit with the print in hand.',
    },
    trade: null,
    review: {
      day: 45,
      decision_quality: 'mixed',
      thesis_played_out: 'unknown',
      sizing_quality: 'unknown',
      process_note:
        'Recording the rejection as a reviewable decision rather than a '
        + 'non-event. The PM\'s reasoning -- that insufficient disclosure '
        + 'argues for waiting rather than acting -- is sound. The open '
        + 'question is whether "wait for the print" has a deadline, because '
        + 'two prints have now passed on other names under the same logic.',
    },
  },

  /* ── 7. DE: the DEFERRED recommendation ────────────────────────────── */
  {
    key: 'de-initiate-deferred',
    symbol: 'DE',
    author: 'pm',
    action: 'buy',
    stage: 'deciding',
    status: 'deciding',
    conviction: 3,
    idea_day: 7,
    rationale:
      'Initiate DE at 2%. If the CAT reshoring read is right we should own '
      + 'more than one name in it. Same end markets, earlier in its own '
      + 'replacement cycle, and precision-agriculture attach rates are a '
      + 'margin story the market treats as a feature list.',
    thesis_direction: 'long',
    recommendation: {
      day: 28,
      urgency: 'medium',
      requested_action: 'buy',
      requested_weight: 2.0,
      context_note:
        'New position. Funded from the CAT trim rather than from cash, so '
        + 'the theme exposure is unchanged and the concentration is reduced.',
      status: 'deferred',
      decision_day: 31,
      decided_by: 'cio',
      deferred_trigger: 'Q4 dealer inventory disclosure, late February',
      decision_note:
        'Deferred, not declined. The theme logic is right and I want the '
        + 'dealer inventory print before adding a second cyclical on the '
        + 'same read. If inventory confirms, this goes through at 2% '
        + 'without further discussion.',
    },
    trade: null,
    review: null,
  },

  /* ── 8. NVDA: open recommendation, NO ruling yet ───────────────────── */
  {
    key: 'nvda-hold-open-ask',
    symbol: 'NVDA',
    author: 'analyst',
    action: 'add',
    stage: 'ready_for_decision',
    status: 'discussing',
    conviction: 3,
    idea_day: 3,
    rationale:
      'Add to NVDA on the drawdown, and I want to be explicit that my '
      + 'conviction is 3 and the range of outcomes is genuinely symmetric. '
      + 'Compute demand is real. The unresolved question is merchant share '
      + 'once four customers each fund a substitute.',
    thesis_direction: 'long',
    recommendation: {
      day: 36,
      urgency: 'medium',
      requested_action: 'add',
      requested_weight: 8.0,
      context_note:
        'From 7% to 8%. Flagging honestly that I do not have a '
        + 'differentiated view on demand, only on concentration. If that is '
        + 'not enough to justify adding, declining is the right answer.',
      status: 'pending',
      decision_day: null,
      decided_by: null,
      decision_note: null,
    },
    trade: null,
    review: null,
  },

  /* ── 9. V: add, approved with modified sizing ──────────────────────── */
  {
    key: 'v-add-sizing-cut',
    symbol: 'V',
    author: 'analyst',
    action: 'add',
    // `trade_stage` has no 'executed' -- that lives on `status`. The furthest
    // stage an idea reaches on the board is 'deciding'; the execution is
    // recorded by the status and by the accepted_trades row, not by the
    // stage. (trade_stage carries 15 labels from three overlapping
    // vocabularies; these cases stay inside the one the live rows use.)
    stage: 'deciding',
    status: 'executed',
    conviction: 4,
    idea_day: 11,
    rationale:
      'Add to V. A toll on nominal consumption with incremental margins '
      + 'above 80% and no capital intensity worth modelling. Up 22% from '
      + 'cost and still compounding.',
    thesis_direction: 'long',
    recommendation: {
      day: 16,
      urgency: 'medium',
      requested_action: 'add',
      requested_weight: 6.0,
      context_note: 'From 4.5% to 6%. Core compounder, happy to size up.',
      status: 'accepted_with_modification',
      decision_day: 18,
      decided_by: 'cio',
      sizing_modified: true,
      approved_weight: 5.0,
      decision_note:
        'Approved at 5%, not 6%. You have flagged the European A2A timeline '
        + 'as a 2027 risk in two separate notes and then asked to size up as '
        + 'though it were a 2030 risk. Take half the increase now and the '
        + 'rest when you have the evidence you said you were missing.',
    },
    trade: {
      day: 18,
      action: 'add',
      delta_weight: 0.5,
      execution_status: 'complete',
      execution_note: 'Filled in one session.',
      reconciliation_status: 'matched',
      acceptance_note: 'Sizing cut from 6% to 5% pending A2A evidence.',
    },
    review: {
      day: 39,
      decision_quality: 'good',
      thesis_played_out: 'yes',
      sizing_quality: 'appropriate',
      process_note:
        'The sizing cut was the right intervention and for the right stated '
        + 'reason: the analyst\'s own written risk and their requested size '
        + 'disagreed. Worth generalising -- a recommendation whose sizing '
        + 'contradicts a risk the same author logged should surface that '
        + 'automatically.',
    },
  },

  /* ── 10. TSM: add, approved, executed ──────────────────────────────── */
  {
    key: 'tsm-add-on-pricing-power',
    symbol: 'TSM',
    author: 'analyst',
    action: 'add',
    // `trade_stage` has no 'executed' -- that lives on `status`. The furthest
    // stage an idea reaches on the board is 'deciding'; the execution is
    // recorded by the status and by the accepted_trades row, not by the
    // stage. (trade_stage carries 15 labels from three overlapping
    // vocabularies; these cases stay inside the one the live rows use.)
    stage: 'deciding',
    status: 'executed',
    conviction: 4,
    idea_day: 9,
    rationale:
      'Add to TSM. Pricing power went UP over the period the stock fell a '
      + 'third. Leading-edge capacity is sold out and wafer pricing is set '
      + 'by a monopolist two nodes ahead. The drawdown prices geopolitical '
      + 'risk as a probability; I think it is better modelled as a discount '
      + 'rate.',
    thesis_direction: 'long',
    recommendation: {
      day: 21,
      urgency: 'medium',
      requested_action: 'add',
      requested_weight: 4.5,
      context_note:
        'From 3.75% to 4.5%. Caveat stated plainly: if the geopolitical risk '
        + 'is binary rather than continuous, my framing fails and I have no '
        + 'edge on which it is.',
      status: 'accepted',
      decision_day: 23,
      decided_by: 'pm',
      decision_note:
        'Approved. The caveat is the most useful sentence in the write-up '
        + 'and it is why this is a 4.5% position and not a 7% one.',
    },
    trade: {
      day: 23,
      action: 'add',
      delta_weight: 0.75,
      execution_status: 'complete',
      execution_note: 'Worked over two sessions in ADR form.',
      reconciliation_status: 'matched',
      acceptance_note: 'Sized against a stated absence of edge on the binary risk.',
    },
    review: {
      day: 40,
      decision_quality: 'good',
      thesis_played_out: 'unknown',
      sizing_quality: 'appropriate',
      process_note:
        'Clean process. An analyst stating where they have no edge, and the '
        + 'position being sized to that admission, is the behaviour we want '
        + 'to see more of.',
    },
  },

  /* ── 11. CRM: idea WITHDRAWN by the analyst ────────────────────────── */
  {
    key: 'crm-initiate-withdrawn',
    symbol: 'CRM',
    author: 'analyst',
    action: 'buy',
    stage: 'thesis_forming',
    status: 'cancelled',
    conviction: 2,
    idea_day: 25,
    rationale:
      'Looked at CRM as a value name after the derating. Withdrawing it '
      + 'before it reaches a recommendation: seat growth is decelerating '
      + 'while the AI pricing model is per-seat, so the pricing model and '
      + 'the growth model are in direct tension. That is not a cheap '
      + 'compounder, it is a melting multiple with a story attached.',
    thesis_direction: 'long',
    withdrawn_day: 29,
    withdrawn_reason:
      'Retired by the author before any ask. The revenue bridge work showed '
      + 'the pricing model and the growth model cannot both hold.',
    recommendation: null,
    trade: null,
    review: null,
  },

  /* ── 12-18. Earlier-stage ideas: research genuinely in flight ──────── */
  {
    key: 'ge-grid-lag-research',
    symbol: 'GE', author: 'pm', action: 'buy', stage: 'deep_research',
    status: 'idea', conviction: 3, idea_day: 15,
    rationale:
      'Grid orders follow the datacentre build with about a four-quarter '
      + 'lag. If that holds, the order book is forecastable from capex '
      + 'already announced. Testing it against the last two build cycles '
      + 'before this becomes an ask.',
    thesis_direction: 'long', recommendation: null, trade: null, review: null,
  },
  {
    key: 'avgo-custom-silicon-hedge',
    symbol: 'AVGO', author: 'analyst', action: 'add', stage: 'deep_research',
    status: 'idea', conviction: 3, idea_day: 13,
    rationale:
      'Custom silicon backlog is the direct hedge against the NVDA '
      + 'merchant-share question. Open question I have not resolved: whether '
      + 'that is a genuine hedge or just being long the same capex twice.',
    thesis_direction: 'long', recommendation: null, trade: null, review: null,
  },
  {
    key: 'abbv-fill-finish-screen',
    symbol: 'ABBV', author: 'cio', action: 'buy', stage: 'investigate',
    status: 'idea', conviction: 2, idea_day: 14,
    rationale:
      'If the LLY capacity moat is the real thesis, the screen is who else '
      + 'has fill-finish at scale. ABBV is the first name off that screen '
      + 'and nothing more than that yet.',
    thesis_direction: 'long', recommendation: null, trade: null, review: null,
  },
  {
    key: 'hon-segment-comparability',
    symbol: 'HON', author: 'pm', action: 'buy', stage: 'aware',
    status: 'idea', conviction: 2, idea_day: 27,
    rationale:
      'The portfolio reshuffle makes the segments comparable for the first '
      + 'time in years. Worth a fresh look purely because the accounting '
      + 'finally permits one.',
    thesis_direction: 'long', recommendation: null, trade: null, review: null,
  },
  {
    key: 'nee-interconnection-queue',
    symbol: 'NEE', author: 'pm', action: 'buy', stage: 'investigate',
    status: 'idea', conviction: 3, idea_day: 39,
    rationale:
      'The interconnection queue is the bottleneck, and whoever owns queue '
      + 'positions wins regardless of which generation technology prevails. '
      + 'That is a different argument from the usual utility case.',
    thesis_direction: 'long', recommendation: null, trade: null, review: null,
  },
  {
    key: 'wmt-retail-media-remix',
    symbol: 'WMT', author: 'pm', action: 'buy', stage: 'thesis_forming',
    status: 'idea', conviction: 3, idea_day: 36,
    rationale:
      'Advertising and marketplace are now a meaningful share of profit. '
      + 'That mix deserves a different multiple than a grocer, and the '
      + 'market still applies the grocer multiple.',
    thesis_direction: 'long', recommendation: null, trade: null, review: null,
  },
  {
    key: 'adbe-commoditisation-short-look',
    symbol: 'ADBE', author: 'analyst', action: 'sell', stage: 'investigate',
    status: 'idea', conviction: 2, idea_day: 37,
    rationale:
      'Generative tooling is commoditising the thing the subscription was '
      + 'for. We hold none, so this is a question about whether it belongs '
      + 'on a do-not-own list rather than a position.',
    thesis_direction: 'short', recommendation: null, trade: null, review: null,
  },
  {
    key: 'amd-merchant-share-other-side',
    symbol: 'AMD', author: 'analyst', action: 'buy', stage: 'aware',
    status: 'idea', conviction: 2, idea_day: 20,
    rationale:
      'If merchant silicon share is the NVDA risk, AMD is the direct '
      + 'expression of the other side of it. No position and no view, which '
      + 'is itself worth recording.',
    thesis_direction: 'long', recommendation: null, trade: null, review: null,
  },
  {
    key: 'xom-energy-gap',
    symbol: 'XOM', author: 'pm', action: 'buy', stage: 'aware',
    status: 'idea', conviction: 1, idea_day: 34,
    rationale:
      'We hold no energy at all. This exists so the absence is a decision '
      + 'with an owner rather than a gap nobody noticed.',
    thesis_direction: 'long', recommendation: null, trade: null, review: null,
  },

  /* ── 19-24. More completed chains, to populate the Trade Book ──────── */
  {
    key: 'pg-trim-on-price-exhaustion',
    symbol: 'PG', author: 'pm', action: 'trim', stage: 'deciding',
    status: 'executed', conviction: 3, idea_day: 3,
    rationale:
      'Trim PG. Three years of price/mix with volume flat. Once price stops '
      + 'contributing, organic growth is volume, and volume has been zero.',
    thesis_direction: 'long',
    recommendation: {
      day: 8, urgency: 'low', requested_action: 'trim', requested_weight: 3.5,
      context_note: 'From 4% to 3.5%. Early rather than wrong, I hope.',
      status: 'accepted', decision_day: 11, decided_by: 'cio',
      decision_note: 'Approved. Modest size and the arithmetic is sound even if the timing is uncertain.',
    },
    trade: {
      day: 11, action: 'trim', delta_weight: -0.5, execution_status: 'complete',
      execution_note: 'Filled in one session.', reconciliation_status: 'matched',
      acceptance_note: 'Price/mix exhaustion thesis. Modest sizing.',
    },
    review: {
      day: 41, decision_quality: 'mixed', thesis_played_out: 'no',
      sizing_quality: 'appropriate',
      process_note:
        'Two quarters on and the stock is up 21% from cost. The arithmetic '
        + 'still holds and the timing was wrong, which is the definition of '
        + 'early. Small sizing is what makes being early survivable, and '
        + 'that part was right.',
    },
  },
  {
    key: 'meta-hold-reviewed',
    symbol: 'META', author: 'analyst', action: 'add', stage: 'deciding',
    status: 'deciding', conviction: 3, idea_day: 11,
    rationale:
      'Advertising alone supports the current price on our decomposition, '
      + 'which makes Reality Labs a free option. The problem is that the '
      + 'carry is not optional and management has never bounded it.',
    thesis_direction: 'long',
    recommendation: {
      day: 43, urgency: 'low', requested_action: 'hold', requested_weight: 5.0,
      context_note:
        'Explicitly asking for NO change until the 2027 Reality Labs guide. '
        + 'Filing it as a recommendation so the hold is a decision with a '
        + 'date rather than inertia.',
      status: 'pending', decision_day: null, decided_by: null, decision_note: null,
    },
    trade: null, review: null,
  },
  {
    key: 'aapl-trim-on-services-strength',
    symbol: 'AAPL', author: 'analyst', action: 'trim', stage: 'deciding',
    status: 'executed', conviction: 3, idea_day: 16,
    rationale:
      'Trim AAPL. Up 35% from cost and services did all the work while the '
      + 'AI narrative contributed nothing. Taking some of the gain where the '
      + 'multiple now embeds a product cycle we have not underwritten.',
    thesis_direction: 'long',
    recommendation: {
      day: 26, urgency: 'low', requested_action: 'trim', requested_weight: 7.5,
      context_note: 'From 8.25% to 7.5%. Gain-taking, not a thesis change.',
      status: 'accepted', decision_day: 29, decided_by: 'pm',
      decision_note: 'Approved. Same category as the CAT trim: risk management on a working position.',
    },
    trade: {
      day: 29, action: 'trim', delta_weight: -0.75, execution_status: 'complete',
      execution_note: 'Worked over two sessions.', reconciliation_status: 'matched',
      acceptance_note: 'Gain-taking on services-driven strength.',
    },
    review: {
      day: 44, decision_quality: 'good', thesis_played_out: 'yes',
      sizing_quality: 'appropriate',
      process_note:
        'Clean. The note correctly separated what drove the return '
        + '(services) from what the narrative claimed drove it (AI), which '
        + 'is the kind of distinction that makes a retrospective useful.',
    },
  },
  {
    key: 'jpm-add-on-cecl-read',
    symbol: 'JPM', author: 'cio', action: 'add', stage: 'deciding',
    status: 'executed', conviction: 3, idea_day: 10,
    rationale:
      'Add to JPM. Reserve build is being read as a credit signal when it '
      + 'is a CECL mechanic. Normalised ROTCE is 17% on our numbers against '
      + 'the 15% the market underwrites, and the whole difference is that '
      + 'one assumption.',
    thesis_direction: 'long',
    recommendation: {
      day: 19, urgency: 'medium', requested_action: 'add', requested_weight: 5.0,
      context_note:
        'From 4.5% to 5%. If the reserve build IS a credit signal then the '
        + '17% is wrong and so is the price, so this is sized small.',
      status: 'accepted', decision_day: 22, decided_by: 'pm',
      decision_note: 'Approved. The risk is correctly identified as a single assumption and sized accordingly.',
    },
    trade: {
      day: 22, action: 'add', delta_weight: 0.5, execution_status: 'complete',
      execution_note: 'Filled in one session.', reconciliation_status: 'matched',
      acceptance_note: 'Sized to a single-assumption thesis.',
    },
    review: {
      day: 43, decision_quality: 'mixed', thesis_played_out: 'unknown',
      sizing_quality: 'appropriate',
      process_note: 'Awaiting the Q4 card NCO rate, which is the one number that settles it.',
    },
  },
  {
    /*
     * This idea used to assert that NFLX's loss was a split artifact and
     * that nothing was wrong with the position. It was WRONG, and because it
     * rendered on the ideas feed it was telling a reader in writing not to
     * treat a real 38% loss as a loss.
     *
     * Checked against the price series the product actually uses: 502 daily
     * closes, range 56.73 to 133.91, largest single-day move 1.14x. A split
     * leaves a discontinuity near the ratio and there is none, so the series
     * is adjusted throughout and a 96.15 basis is an ordinary price within
     * it. The position is down 38.5% because the stock fell.
     *
     * The idea is kept rather than deleted, inverted to what the record
     * should show: a hypothesis raised, checked against the evidence, and
     * refused. That is a better demonstration of the product than a
     * comfortable wrong answer.
     */
    key: 'nflx-basis-check-concluded',
    symbol: 'NFLX', author: 'founder', action: 'add', stage: 'aware',
    status: 'idea', conviction: 2, idea_day: 8,
    rationale:
      'No action proposed. This records a hypothesis we checked and refused. '
      + 'NFLX tops the loss screen and the assumption in the room was a '
      + 'pre-split carrying basis. It is not: 502 closes, no discontinuity '
      + 'anywhere in the series, largest single day 1.14x. The basis is an '
      + 'ordinary adjusted price and the position is down 38.5% because the '
      + 'stock fell. The screen is right and the thesis is what needs '
      + 'revisiting.',
    thesis_direction: 'long', recommendation: null, trade: null, review: null,
  },
  {
    key: 'amzn-add-on-retail-margin',
    symbol: 'AMZN', author: 'analyst', action: 'add', stage: 'deciding',
    status: 'executed', conviction: 4, idea_day: 2,
    rationale:
      'Add to AMZN. North America retail margin is compounding on fixed '
      + 'logistics the market still treats as a growth cost. AWS '
      + 'reacceleration is the free part.',
    thesis_direction: 'long',
    recommendation: {
      day: 6, urgency: 'medium', requested_action: 'add', requested_weight: 6.5,
      context_note: 'From 5.75% to 6.5%.',
      status: 'accepted', decision_day: 7, decided_by: 'pm',
      decision_note: 'Approved. The fixed-cost leverage argument is well evidenced.',
    },
    trade: {
      day: 7, action: 'add', delta_weight: 0.75, execution_status: 'complete',
      execution_note: 'Filled in one session.', reconciliation_status: 'matched',
      acceptance_note: 'Retail margin leverage thesis.',
    },
    review: {
      day: 32, decision_quality: 'good', thesis_played_out: 'yes',
      sizing_quality: 'appropriate',
      process_note: 'Thesis and sizing both held up. Nothing to change.',
    },
  },

  /* ── 25-29. Routine completed chains ───────────────────────────────────
   *
   * Not every decision is interesting, and a Trade Book containing only the
   * contentious ones would misrepresent what a quarter looks like. These
   * five are ordinary: a thesis, an ask, a ruling, a fill. They exist so the
   * ratio of routine to contentious is realistic.
   */
  {
    key: 'cost-add-on-membership-economics',
    symbol: 'COST', author: 'pm', action: 'add', stage: 'deciding',
    status: 'executed', conviction: 4, idea_day: 12,
    rationale:
      'Add to COST. Membership income is the earnings; the retail operation '
      + 'is a logistics business run close to cost. Renewal rates and fee '
      + 'increases are the only two variables that matter and both are '
      + 'going the right way.',
    thesis_direction: 'long',
    recommendation: {
      day: 17, urgency: 'low', requested_action: 'add', requested_weight: 4.5,
      context_note: 'From 4% to 4.5%. Routine add on a core compounder.',
      status: 'accepted', decision_day: 19, decided_by: 'cio',
      decision_note: 'Approved. No argument with the membership framing.',
    },
    trade: {
      day: 19, action: 'add', delta_weight: 0.5, execution_status: 'complete',
      execution_note: 'Filled in one session.', reconciliation_status: 'matched',
      acceptance_note: 'Routine add on membership economics.',
    },
    review: {
      day: 38, decision_quality: 'good', thesis_played_out: 'yes',
      sizing_quality: 'appropriate',
      process_note: 'Routine and correct. Recorded for completeness.',
    },
  },
  {
    key: 'hd-add-on-pro-mix',
    symbol: 'HD', author: 'pm', action: 'add', stage: 'deciding',
    status: 'executed', conviction: 3, idea_day: 20,
    rationale:
      'Add to HD. Pro customer mix is a higher-margin, less cyclical revenue '
      + 'stream than DIY and it is now a third of sales. The market still '
      + 'models HD as a housing-turnover derivative.',
    thesis_direction: 'long',
    recommendation: {
      day: 24, urgency: 'low', requested_action: 'add', requested_weight: 3.5,
      context_note: 'From 3.25% to 3.5%. Small add.',
      status: 'accepted', decision_day: 26, decided_by: 'cio',
      decision_note: 'Approved. Modest size, sound mix argument.',
    },
    trade: {
      day: 26, action: 'add', delta_weight: 0.25, execution_status: 'complete',
      execution_note: 'Filled in one session.', reconciliation_status: 'matched',
      acceptance_note: 'Pro mix thesis, small sizing.',
    },
    review: null,
  },
  {
    key: 'lin-add-on-pricing-durability',
    symbol: 'LIN', author: 'pm', action: 'add', stage: 'deciding',
    status: 'executed', conviction: 4, idea_day: 30,
    rationale:
      'Add to LIN. Pricing holds through volume declines every cycle and '
      + 'every cycle the market forgets. On-site contracts are take-or-pay '
      + 'with inflation pass-through, which is as close to a bond with equity '
      + 'upside as industrial gases get.',
    thesis_direction: 'long',
    recommendation: {
      day: 33, urgency: 'low', requested_action: 'add', requested_weight: 3.0,
      context_note: 'From 2.75% to 3%.',
      status: 'accepted', decision_day: 35, decided_by: 'cio',
      decision_note: 'Approved.',
    },
    trade: {
      day: 35, action: 'add', delta_weight: 0.25, execution_status: 'complete',
      execution_note: 'Filled in one session.', reconciliation_status: 'matched',
      acceptance_note: 'Pricing durability thesis.',
    },
    review: null,
  },
  {
    key: 'shw-trim-on-volume',
    symbol: 'SHW', author: 'pm', action: 'trim', stage: 'deciding',
    status: 'executed', conviction: 3, idea_day: 19,
    rationale:
      'Trim SHW. Volume down, price up, margin up -- the same pattern as PG '
      + 'and the same question about how long price can carry it. Taking the '
      + 'exposure down while the answer is unknown.',
    thesis_direction: 'long',
    recommendation: {
      day: 27, urgency: 'low', requested_action: 'trim', requested_weight: 2.5,
      context_note: 'From 2.75% to 2.5%. Same logic as the PG trim.',
      status: 'accepted', decision_day: 30, decided_by: 'cio',
      decision_note: 'Approved. Consistent with the staples call, which is what I want to see.',
    },
    trade: {
      day: 30, action: 'trim', delta_weight: -0.25, execution_status: 'complete',
      execution_note: 'Filled in one session.', reconciliation_status: 'matched',
      acceptance_note: 'Consistent with the price-exhaustion thesis on PG.',
    },
    review: {
      day: 42, decision_quality: 'good', thesis_played_out: 'unknown',
      sizing_quality: 'appropriate',
      process_note:
        'Applying one thesis consistently across two names is the thing worth '
        + 'noting here. The outcome is still open on both.',
    },
  },
  {
    /*
     * A CORRECTING trade. `accepted_trades.corrects_accepted_trade_id` exists
     * precisely for this and nothing in the demo exercised it: the first
     * GOOGL add was entered at the wrong sizing mode and had to be corrected
     * rather than reverted. A Trade Book where nobody ever makes an
     * operational mistake is not a Trade Book anyone will recognise.
     */
    key: 'googl-sizing-correction',
    symbol: 'GOOGL', author: 'pm', action: 'add', stage: 'deciding',
    status: 'executed', conviction: 4, idea_day: 14,
    rationale:
      'Operational correction, not a new view. The GOOGL add on day 14 was '
      + 'entered against shares rather than weight and filled 0.1% light. '
      + 'Correcting the balance rather than reverting the original, so the '
      + 'audit trail keeps both.',
    thesis_direction: 'long',
    corrects: 'googl-add-on-search-resilience',
    recommendation: {
      day: 15, urgency: 'high', requested_action: 'add', requested_weight: 6.5,
      context_note:
        'Correcting a fill shortfall on the day-14 add. No change to the '
        + 'approved target; this closes the gap to it.',
      status: 'accepted', decision_day: 15, decided_by: 'cio',
      decision_note: 'Approved same day. Operational, and the original ruling stands.',
    },
    trade: {
      day: 15, action: 'add', delta_weight: 0.1, execution_status: 'complete',
      execution_note: 'Balance of the day-14 order. Closes the shortfall.',
      reconciliation_status: 'matched',
      acceptance_note: 'Corrects the under-filled day-14 add. Original ruling unchanged.',
    },
    review: null,
  },
]

/* ── Lists ──────────────────────────────────────────────────────────────── */

/**
 * Manual curation is the point. Six of these nine have hand-picked membership
 * in a deliberate order; two are coverage-derived; one is a working queue
 * with assignees and due dates. A list that is only a saved filter would not
 * need `sort_order`, and most of these do.
 */
export const LISTS = [
  {
    key: 'core-conviction', name: 'Core Holdings — Conviction Tier 1',
    list_type: 'mutual', lifecycle: 'active', content_mode: 'manual',
    owner: 'cio', color: '#1d4ed8',
    description: 'The eight positions we would defend in a drawdown. Order is conviction, not weight.',
    brief: 'Reviewed monthly. A name leaves this list by decision, not by drift.',
    symbols: ['LLY', 'GOOGL', 'CAT', 'V', 'AAPL', 'AMZN', 'ASML', 'TSM'],
  },
  {
    key: 'semis-post-drawdown', name: 'Semis Watch — Post-Drawdown',
    list_type: 'mutual', lifecycle: 'active', content_mode: 'manual',
    owner: 'analyst', color: '#b45309',
    description: 'The five names the capex-digestion theme actually touches, held and unheld.',
    brief: 'Working list for the Q1 exposure review. Includes the two we do not own on purpose.',
    symbols: ['ASML', 'TSM', 'NVDA', 'AVGO', 'AMD'],
  },
  {
    key: 'positions-under-review', name: 'Positions Under Review',
    list_type: 'mutual', lifecycle: 'active', content_mode: 'manual',
    owner: 'pm', color: '#be123c',
    description: 'Open questions on held positions. A name is here because a decision is owed, not because it is down.',
    brief: 'Every name needs an owner and a date. Empty is the goal.',
    symbols: ['UNH', 'MSFT', 'META', 'NVDA', 'PG'],
  },
  {
    key: 'reshoring-candidates', name: 'Industrials Reshoring Candidates',
    list_type: 'mutual', lifecycle: 'active', content_mode: 'manual',
    owner: 'pm', color: '#15803d',
    description: 'The adjacencies to CAT we have identified and mostly do not own.',
    brief: 'Ordered by how far the work has got, not by preference.',
    symbols: ['CAT', 'DE', 'GE', 'HON', 'NEE', 'LIN'],
  },
  {
    key: 'q1-research-queue', name: 'Q1 Research Queue',
    list_type: 'mutual', lifecycle: 'active', content_mode: 'manual',
    owner: 'founder', color: '#7c3aed',
    description: 'What the team has committed to finishing this quarter, with owners and dates.',
    brief: 'If it is not on this list it is not committed work.',
    symbols: ['GE', 'AVGO', 'ABBV', 'CRM', 'WMT', 'V', 'HON'],
    assigned: true,
  },
  {
    key: 'dividend-compounders', name: 'Dividend Compounders',
    list_type: 'mutual', lifecycle: 'active', content_mode: 'manual',
    owner: 'pm', color: '#0f766e',
    description: 'Long-horizon income names. Separate from the core list on purpose: different job in the book.',
    symbols: ['PG', 'KO', 'LIN', 'HD', 'SHW', 'XOM'],
  },
  {
    key: 'names-we-passed', name: 'Names We Passed On',
    list_type: 'mutual', lifecycle: 'active', content_mode: 'manual',
    owner: 'analyst', color: '#475569',
    description: 'Ideas that got far enough to deserve a record of why we declined. Kept so we do not relitigate them monthly.',
    brief: 'Each entry carries the reason. Revisit only on new evidence.',
    symbols: ['CRM', 'ADBE', 'NOW', 'BRK.B'],
  },
  {
    key: 'healthcare-coverage', name: 'Healthcare Coverage — Margaret',
    list_type: 'mutual', lifecycle: 'active', content_mode: 'manual',
    owner: 'cio', color: '#7c3aed',
    description: 'Margaret\'s healthcare book. Mirrors coverage assignment rather than conviction.',
    symbols: ['LLY', 'UNH', 'ABBV', 'DHR', 'TMO'],
  },
  {
    /*
     * The brief here read "These are NOT losses. Do not act on a screen that
     * says they are." That is the single most damaging sentence that was in
     * this corpus: a written instruction, on a list a portfolio manager
     * opens, to disregard a real 38% loss. It was based on a corporate action
     * that the price series shows never happened.
     *
     * Rewritten to the conclusion the evidence supports. The list keeps its
     * two names because the names are still the ones worth looking at -- for
     * the opposite reason.
     */
    key: 'split-basis-hygiene', name: 'Losses We Explained Away',
    list_type: 'mutual', lifecycle: 'active', content_mode: 'manual',
    owner: 'founder', color: '#64748b',
    description: 'Positions we attributed to a corporate action until somebody checked the price series. Both are adjusted end to end, with no discontinuity near a split ratio, so the bases are ordinary prices and the drawdowns are real.',
    brief: 'These ARE losses. We spent three weeks believing otherwise, and the screen was right before we were.',
    symbols: ['NFLX', 'NOW'],
  },
]

/* ── Projects ───────────────────────────────────────────────────────────── */

export const PROJECTS = [
  {
    key: 'semi-exposure-review', title: 'Q1 2027 semiconductor exposure review',
    status: 'in_progress', priority: 'high', owner: 'analyst', start_day: 12, due_day: 58,
    description:
      'Three of the four largest drawdowns in the book are one theme. This '
      + 'project decides whether that exposure is intentional and, if it '
      + 'stays, what evidence would retire it. Deliverable is a sizing '
      + 'recommendation on all five semis names, not a research note.',
  },
  {
    key: 'unh-position-decision', title: 'Managed care — UNH position decision',
    status: 'completed', priority: 'urgent', owner: 'cio', start_day: 17, due_day: 44,
    completed_day: 44,
    description:
      'Forced a decision on a position held four quarters past the point its '
      + 'underwriting assumption stopped being verifiable. Closed with a half '
      + 'exit and a standing checklist item on segment-disclosure '
      + 'degradation.',
  },
  {
    key: 'glp1-landscape', title: 'GLP-1 competitive landscape refresh',
    status: 'in_progress', priority: 'medium', owner: 'cio', start_day: 14, due_day: 52,
    description:
      'Establishes the earliest credible date an oral formulation reaches '
      + 'scale manufacture. That date is when the LLY capacity edge expires, '
      + 'so it governs sizing on a 6% position.',
  },
  {
    key: 'decision-quality-retro', title: '2026 decision quality retrospective',
    status: 'in_progress', priority: 'high', owner: 'founder', start_day: 41, due_day: 50,
    description:
      'Reviewing every closed decision this quarter. Early finding: the ones '
      + 'that went wrong were sized right and the ones that went right were '
      + 'sized small. If that holds across the full set it is a sizing '
      + 'process problem, not a research problem.',
  },
  {
    key: 'grid-capex-lag', title: 'Grid capex lag — testing the four-quarter rule',
    status: 'in_progress', priority: 'medium', owner: 'pm', start_day: 15, due_day: 55,
    description:
      'Tests whether grid orders follow datacentre capex with a four-quarter '
      + 'lag across the last two build cycles. If it holds, GE and NEE order '
      + 'books are forecastable from capex already announced.',
  },
  {
    /* Was "exclude pre-split cost basis", blocked on a data-provider field,
     * premised on an artifact that does not exist. Closed as not-a-defect,
     * which is what actually happened once somebody checked the series. */
    key: 'screen-hygiene', title: 'Loss screen — the split hypothesis, closed',
    status: 'completed', priority: 'medium', owner: 'founder', start_day: 8, due_day: 48,
    /* Required: valid_completed_at refuses a completed project with no date,
     * and the cross-field gate caught this change missing it. Day 24 is when
     * the analyst pulled the NOW series and settled it. */
    completed_day: 24,
    description:
      'We believed NFLX and NOW topped the loss screen on a pre-split '
      + 'carrying basis and spent three weeks trying to get an adjusted '
      + 'basis field out of the provider. The premise was wrong. Both series '
      + 'are adjusted end to end, with no discontinuity anywhere near a '
      + 'split ratio, so the carrying bases are ordinary prices and the '
      + 'losses are real. The screen was correct the whole time. Closing '
      + 'this: the work that remains is on the theses, not the tooling.',
  },
]
