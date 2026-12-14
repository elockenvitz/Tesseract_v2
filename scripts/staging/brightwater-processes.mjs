/**
 * Brightwater process templates and runs.
 *
 * ── THE DATA MODEL, WHICH IS NOT OBVIOUS ────────────────────────────────────
 *
 * A process TEMPLATE is a `workflows` row with `parent_workflow_id IS NULL`,
 * plus `workflow_stages` (one per stage) and `workflow_checklist_templates`
 * (one per requirement).
 *
 * A process RUN is a SEPARATE `workflows` row that branches from the
 * template (`parent_workflow_id`, `branch_suffix`, `branched_at`), plus:
 *   - `workflow_checklist_templates` COPIED AGAIN under the run's id, and
 *   - a progress row per subject, in `asset_workflow_progress` or
 *     `portfolio_workflow_progress` depending on the template's scope_type,
 *   - requirement rows in `asset_checklist_items` or
 *     `portfolio_checklist_items`.
 *
 * Three traps, all of them documented in src/components/asset/work/
 * useProcessReport.ts because they were each found the hard way:
 *
 *   1. `asset_checklist_items.stage_id` holds the stage KEY (a text slug),
 *      NOT `workflow_stages.id`. Joining on the uuid matches nothing.
 *
 *   2. `item_text` on the instance row is NULL in real data and STAYS null
 *      even on worked rows. The label lives in
 *      `workflow_checklist_templates`, keyed (workflow_id, stage_id,
 *      item_id). Writing instance rows without the per-run template copy
 *      renders every requirement as "Untitled requirement" -- observed on
 *      AAPL in production, where all five rows were null including one
 *      holding a 452-character assessment. A process seeded without the
 *      copy looks populated in the database and reads as junk on screen.
 *
 *   3. The per-run copy is keyed to the RUN's workflow_id, not the
 *      template's. Copying it once under the template is not enough.
 *
 * ── THE STORY ───────────────────────────────────────────────────────────────
 *
 * The runs below are not decoration. Each one lands on names that already
 * have research and decisions in this simulation, so a reviewer opening
 * AMZN sees the earnings prep that preceded the add, and opening UNH sees
 * the thesis review that preceded the trim the PM sized down.
 *
 * `takeaway` is where the value is. An unchecked box proves nothing; a
 * checked box with a written finding is the record this product exists to
 * keep.
 */

export const PROCESS_TEMPLATES = [
  {
    key: 'pre-earnings',
    /* `name` MUST match the existing workflows row -- these five shells were
     * created by the base seeder with good descriptions and zero stages. We
     * populate them rather than creating a second set. */
    name: 'Pre-earnings review',
    scope: 'asset',
    cadence_days: 90,
    kickoff_cadence: 'quarterly',
    stages: [
      {
        key: 'pe-restate',
        label: 'Restate the case',
        description: 'What we said last quarter, in writing, before we look at anything new.',
        deadline_days: 7,
        items: [
          ['pe-last-said', 'Pull the last quarter note and restate the thesis in one paragraph', true],
          ['pe-targets', 'Confirm the current bull / base / bear are still the published numbers', true],
          ['pe-falsifier', 'Restate the named falsifier and whether it has been approached', true],
        ],
      },
      {
        key: 'pe-expectations',
        label: 'Set expectations',
        description: 'The specific lines we will judge the print against, committed before it lands.',
        deadline_days: 3,
        items: [
          ['pe-consensus', 'Record consensus on the two or three lines that actually matter', true],
          ['pe-ourview', 'State where we differ from consensus and by how much', true],
          ['pe-listening', 'Write down what we are listening for on the call', false],
        ],
      },
      {
        key: 'pe-after',
        label: 'Read the print',
        description: 'The assessment, written while the detail is still fresh.',
        deadline_days: 2,
        items: [
          ['pe-vs', 'Assess the result against the expectations recorded above', true],
          ['pe-thesis', 'State whether the thesis is unchanged, strengthened or damaged', true],
          ['pe-action', 'Decide whether this warrants a recommendation', true],
        ],
      },
    ],
  },
  {
    key: 'new-idea',
    name: 'New idea to recommendation',
    scope: 'asset',
    cadence_days: 365,
    kickoff_cadence: 'as_needed',
    stages: [
      {
        key: 'ni-frame',
        label: 'Frame the question',
        description: 'What would have to be true, and what would prove us wrong.',
        deadline_days: 10,
        items: [
          ['ni-question', 'State the single question this work has to answer', true],
          ['ni-variant', 'State the variant perception: what do we believe that consensus does not', true],
          ['ni-falsifier', 'Name the falsifier BEFORE doing the work', true],
        ],
      },
      {
        key: 'ni-work',
        label: 'Do the work',
        description: 'The evidence, and specifically the evidence against.',
        deadline_days: 21,
        items: [
          ['ni-unit', 'Build the unit economics from primary disclosure, not from a model', true],
          ['ni-bear', 'Write the bear case as its strongest proponent would', true],
          ['ni-channel', 'Check the variant perception against something outside the filings', false],
          ['ni-valuation', 'Set bull / base / bear with the assumption behind each', true],
        ],
      },
      {
        key: 'ni-recommend',
        label: 'Recommend or drop',
        description: 'A decision either way. An idea that stays open forever is not research.',
        deadline_days: 5,
        items: [
          ['ni-size', 'Propose a weight and justify it against the conviction', true],
          ['ni-ask', 'Raise the recommendation, or record why this is being dropped', true],
        ],
      },
    ],
  },
  {
    key: 'thesis-review',
    name: 'Quarterly thesis review',
    scope: 'asset',
    cadence_days: 90,
    kickoff_cadence: 'quarterly',
    stages: [
      {
        key: 'tr-falsifier',
        label: 'Check the falsifiers',
        description: 'Has anything we said would make us wrong actually happened?',
        deadline_days: 10,
        items: [
          ['tr-named', 'List the falsifiers named when the position was opened', true],
          ['tr-approached', 'For each, state whether it has been approached, met, or is untested', true],
          ['tr-newrisk', 'Record any risk that has emerged which was not named at the outset', true],
        ],
      },
      {
        key: 'tr-basis',
        label: 'Check the basis',
        description: 'Does the carrying mark still mean what the performance number implies?',
        deadline_days: 5,
        items: [
          ['tr-mark', 'Confirm the cost basis is corporate-action adjusted', true],
          ['tr-perf', 'Confirm the stated performance reconciles to the basis', true],
        ],
      },
      {
        key: 'tr-verdict',
        label: 'Reach a verdict',
        description: 'Hold, resize, or exit. Explicitly.',
        deadline_days: 5,
        items: [
          ['tr-conviction', 'Restate conviction and say what changed it, if anything', true],
          ['tr-weight', 'State whether the current weight still matches the conviction', true],
          ['tr-verdict', 'Record the verdict and the reasoning', true],
        ],
      },
    ],
  },
  {
    key: 'sizing-review',
    name: 'Position sizing review',
    scope: 'portfolio',
    cadence_days: 90,
    kickoff_cadence: 'quarterly',
    stages: [
      {
        key: 'sz-map',
        label: 'Map conviction against weight',
        description: 'The whole book, scored, so the mismatches are visible rather than remembered.',
        deadline_days: 7,
        items: [
          ['sz-score', 'Score conviction on every position from the current written thesis', true],
          ['sz-plot', 'Identify positions where weight and conviction disagree by more than one band', true],
          ['sz-basis', 'Flag any position whose cost basis looks unadjusted for a corporate action', true],
        ],
      },
      {
        key: 'sz-act',
        label: 'Act on the mismatches',
        description: 'A mismatch that is noted and not acted on is a mismatch that is tolerated.',
        deadline_days: 10,
        items: [
          ['sz-raise', 'Raise a sizing recommendation for each mismatch, or record why not', true],
          ['sz-concentration', 'Confirm the top five weights are still within the mandate', true],
        ],
      },
    ],
  },
  {
    key: 'post-decision',
    name: 'Post-decision review',
    scope: 'portfolio',
    cadence_days: 30,
    kickoff_cadence: 'monthly',
    stages: [
      {
        key: 'pd-separate',
        label: 'Separate the decision from the outcome',
        description: 'A good call that lost money is still a good call. Record which it was.',
        deadline_days: 7,
        items: [
          ['pd-info', 'Confirm what was known at the time, and exclude anything learned since', true],
          ['pd-quality', 'Rate the decision on the information available then, not on the result', true],
          ['pd-sizing', 'Rate the sizing separately from the direction', true],
        ],
      },
      {
        key: 'pd-learn',
        label: 'Record what transfers',
        description: 'The part that applies to the next decision, not a post-mortem.',
        deadline_days: 5,
        items: [
          ['pd-pattern', 'State whether this is a one-off or an instance of a pattern', true],
          ['pd-change', 'Record any change to process that follows from it', false],
        ],
      },
    ],
  },
]

/**
 * Runs. `through` is the last stage key completed; later stages stay open.
 * `takeaways` are keyed by item id and are what make the record worth reading.
 */
export const PROCESS_RUNS = [
  /* ── Pre-earnings, Q4 cycle: five names, three closed, two still open ──── */
  {
    key: 'pe-q4', template: 'pre-earnings', suffix: 'Q4 2026',
    started_day: 6, owner: 'analyst',
    subjects: [
      {
        symbol: 'AMZN', through: 'pe-after', completed_day: 19, by: 'analyst',
        takeaways: {
          'pe-last-said': 'Thesis unchanged from Q3: retail margin is structural, not mix. '
            + 'Published bull/base/bear 330/285/195.',
          'pe-ourview': 'We are 180bp above consensus on North America retail margin and '
            + 'roughly in line on AWS growth. The margin line is where we differ.',
          'pe-vs': 'North America retail margin came in 90bp above our own number, which was '
            + 'already above consensus. The regionalisation explanation held: cost-to-serve '
            + 'fell again on flat units. AWS was in line.',
          'pe-thesis': 'Strengthened. The margin is now three consecutive quarters of the same '
            + 'mechanism, which is long enough to stop calling it mix.',
          'pe-action': 'Yes. Raised an add to 6.5% on 14 October, accepted 21 October.',
        },
      },
      {
        symbol: 'MSFT', through: 'pe-after', completed_day: 24, by: 'analyst',
        takeaways: {
          'pe-ourview': 'Consensus has Azure decelerating gently. We think the capex '
            + 'disclosure forces the question of when AI revenue clears the depreciation.',
          'pe-vs': 'Azure held, but the 2027 capex guide moved up again without a matching '
            + 'revenue commitment. That is the second quarter in a row.',
          'pe-thesis': 'Damaged, mildly. Not the business -- the comparison. GOOGL is spending '
            + 'comparably and showing the return; this is not, yet.',
          'pe-action': 'Yes. Raised a trim to 7% on 20 October. The PM rejected it on '
            + '13 November, on the view that the capex IS the moat.',
        },
      },
      {
        symbol: 'GOOGL', through: 'pe-after', completed_day: 28, by: 'analyst',
        takeaways: {
          'pe-vs': 'Query volume grew and monetisation per query held. Both legs the '
            + 'disruption case needed were intact.',
          'pe-thesis': 'Strengthened. Cloud also crossed into funding its own capex, which '
            + 'was the second condition.',
          'pe-action': 'Yes. Added twice -- 16 October and a 0.1% correction on 30 October '
            + 'after the first fill came in short.',
        },
      },
      {
        symbol: 'AAPL', through: 'pe-expectations', by: 'analyst',
        takeaways: {
          'pe-last-said': 'Services as a separate annuity; implied hardware multiple under 12x. '
            + 'Conviction 3, held back by the TAC concentration.',
          'pe-ourview': 'We are in line on hardware and above on Services margin. The number '
            + 'that matters is Services gross margin, not iPhone units.',
          'pe-listening': 'Any language on the search remedies and what replaces default '
            + 'placement if it goes.',
        },
      },
      {
        symbol: 'NVDA', through: 'pe-restate', by: 'analyst',
        takeaways: {
          'pe-last-said': 'The most genuinely unresolved name in the book. Compute demand is '
            + 'real; merchant share of it is the open question.',
          'pe-falsifier': 'Named falsifier was a hyperscaler announcing in-house inference at '
            + 'scale. Not met, but two have signalled intent.',
        },
      },
    ],
  },

  /* ── Quarterly thesis review, Q4: six core holdings ────────────────────── */
  {
    key: 'tr-q4', template: 'thesis-review', suffix: 'Q4 2026',
    started_day: 11, owner: 'pm',
    subjects: [
      {
        symbol: 'UNH', through: 'tr-verdict', completed_day: 41, by: 'pm',
        takeaways: {
          'tr-approached': 'The named falsifier was a second consecutive quarter of MLR above '
            + '85%. That has now happened. The falsifier was MET.',
          'tr-conviction': 'Cut from 3 to 1. This is the one position in the book where the '
            + 'thing we said would make us wrong actually happened.',
          'tr-weight': 'Weight no longer matches conviction at all. Recommended a full exit.',
          'tr-verdict': 'Exit. The PM sized it to a trim rather than a full exit, judging the '
            + 'MLR partly cyclical. Reviewed afterwards as a bad decision, too large.',
        },
      },
      {
        symbol: 'ASML', through: 'tr-verdict', completed_day: 33, by: 'analyst',
        takeaways: {
          'tr-approached': 'Falsifier was two consecutive quarters of net bookings below '
            + 'EUR 4bn with no High-NA deferral. One quarter met, with a deferral that '
            + 'explains it. UNTESTED, not met.',
          'tr-conviction': 'Held at 4. The air pocket is still consistent with shipment timing.',
          'tr-verdict': 'Hold and add on weakness. Added 1.25% on 8 December.',
        },
      },
      {
        symbol: 'NFLX', through: 'tr-basis', completed_day: 30, by: 'analyst',
        takeaways: {
          'tr-mark': 'THE BASIS IS WRONG. Carrying cost of 96.15 against a 59.11 close is a '
            + 'split-adjusted price against an unadjusted basis. The shares split and the '
            + 'book was never restated.',
          'tr-perf': 'Does NOT reconcile. The stated -38% is an artifact. There is no thesis '
            + 'failure here and no investment decision to take -- this is an operations fix.',
        },
      },
      {
        symbol: 'LLY', through: 'tr-verdict', completed_day: 36, by: 'cio',
        takeaways: {
          'tr-approached': 'Falsifier is an oral GLP-1 at comparable efficacy reaching scale '
            + 'manufacture. Untested until the orforglipron readout.',
          'tr-conviction': 'Held at 5. Capacity remains the binding constraint.',
          'tr-verdict': 'Hold. Revisit immediately on the Phase 3 readout -- that is a thesis '
            + 'test, not a datapoint.',
        },
      },
      {
        symbol: 'CAT', through: 'tr-verdict', completed_day: 39, by: 'analyst',
        takeaways: {
          'tr-conviction': 'Held at 4 on the business, but the weight had run up with the price.',
          'tr-weight': 'Weight above conviction band. Recommended a trim to 3.5%.',
          'tr-verdict': 'Trim, executed 2 December. Reviewed as a good decision but too small '
            + 'a trim.',
        },
      },
      {
        symbol: 'PG', through: 'tr-falsifier', by: 'pm',
        takeaways: {
          'tr-named': 'No hard falsifier was named when this was opened, which is itself the '
            + 'finding. The view is arithmetic, not a thesis with a test.',
          'tr-newrisk': 'Being early is the risk, and it is now two quarters old with the '
            + 'stock up. Set a test: a third consecutive quarter of price/mix contribution '
            + 'means the view is wrong.',
        },
      },
    ],
  },

  /* ── New idea to recommendation: the pipeline names ───────────────────── */
  {
    key: 'ni-cycle', template: 'new-idea', suffix: 'Autumn 2026',
    started_day: 14, owner: 'analyst',
    subjects: [
      {
        symbol: 'AVGO', through: 'ni-work', by: 'analyst',
        takeaways: {
          'ni-question': 'Is the VMware contract conversion curve modelled anywhere in '
            + 'consensus, or is the whole debate about XPU units?',
          'ni-variant': 'Two annuities priced as one semiconductor cycle. The software half '
            + 'is three years of already-signed price step-ups.',
          'ni-falsifier': 'An in-house substitution announcement from either XPU customer.',
          'ni-unit': 'Built renewal cohorts from the segment disclosure. Roughly 8 points of '
            + 'group margin by 2028, independent of any semiconductor outcome.',
          'ni-bear': 'Strongest bear: customer concentration IS the thesis. Two customers are '
            + 'most of the XPU line and we get no advance warning of substitution.',
        },
      },
      {
        symbol: 'GE', through: 'ni-work', by: 'analyst',
        takeaways: {
          'ni-question': 'Does the LEAP time-on-wing issue pull aftermarket revenue forward '
            + 'by enough to matter, net of warranty?',
          'ni-variant': 'The shop-visit curve is not linear in fleet size. Durability issues '
            + 'pull the first visit forward by several thousand cycles.',
          'ni-bear': 'The same durability issue carries warranty cost. We cannot yet separate '
            + 'the two from disclosure, which is why this stays research.',
        },
      },
      {
        symbol: 'WMT', through: 'ni-frame', by: 'analyst',
        takeaways: {
          'ni-question': 'Is advertising revenue per store compounding fast enough to change '
            + 'group margin on its own?',
          'ni-variant': 'Everyone watches grocery share. Advertising per store has roughly '
            + 'doubled in two years at above 70% incremental margin.',
          'ni-falsifier': 'Retail media rate compression as every large retailer creates '
            + 'inventory faster than advertiser budgets grow.',
        },
      },
      {
        symbol: 'NEE', through: 'ni-frame', by: 'analyst',
        takeaways: {
          'ni-question': 'Does the contracted renewables backlog survive a subsidy change, or '
            + 'is the growth entirely policy-dependent?',
          'ni-falsifier': 'A cancelled final investment decision on a signed project.',
        },
      },
    ],
  },

  /* ── Portfolio-scope runs ─────────────────────────────────────────────── */
  {
    key: 'sz-q3', template: 'sizing-review', suffix: 'Q3 2026',
    started_day: 2, owner: 'pm', portfolio: true,
    subjects: [
      {
        portfolio: true, through: 'sz-act', completed_day: 16, by: 'pm',
        takeaways: {
          'sz-score': 'Scored all 20 positions from the written thesis. Three had no current '
            + 'written case at all, which is its own finding.',
          'sz-plot': 'Four mismatches: UNH and PG overweight relative to conviction, ASML and '
            + 'TSM underweight.',
          'sz-basis': 'NFLX and NOW both carry marks that look unadjusted for splits. '
            + 'Referred to operations rather than treated as performance.',
          'sz-raise': 'Raised sizing recommendations on UNH and ASML. PG deferred pending a '
            + 'falsifier being set.',
          'sz-concentration': 'Top five at 36.5%, within the 40% mandate limit.',
        },
      },
    ],
  },
  {
    key: 'sz-q4', template: 'sizing-review', suffix: 'Q4 2026',
    started_day: 35, owner: 'pm', portfolio: true,
    subjects: [
      {
        portfolio: true, through: 'sz-map', by: 'pm',
        takeaways: {
          'sz-score': 'Rescored after the Q4 trades. Every held position now has a written '
            + 'case, which was not true in Q3.',
          'sz-basis': 'NFLX basis still unadjusted. The operations fix has not landed and it '
            + 'is now distorting a second quarterly review.',
        },
      },
    ],
  },
  {
    key: 'pd-nov', template: 'post-decision', suffix: 'November 2026',
    started_day: 26, owner: 'cio', portfolio: true,
    subjects: [
      {
        portfolio: true, through: 'pd-learn', completed_day: 34, by: 'cio',
        takeaways: {
          'pd-info': 'Reviewed the October adds on October information only. Excluded the '
            + 'November print from the AMZN assessment deliberately.',
          'pd-quality': 'AMZN, GOOGL, LLY all good calls on the information available. The '
            + 'MSFT trim we rejected was also a defensible ask -- rejecting it was a '
            + 'judgement, not a correction.',
          'pd-sizing': 'GOOGL and CAT were both sized too small relative to conviction. That '
            + 'is now twice in a quarter.',
          'pd-pattern': 'Pattern, not one-off: we size high-conviction adds at the same '
            + 'increment as medium-conviction ones.',
          'pd-change': 'Proposal: the sizing increment should scale with the conviction band '
            + 'rather than being fixed at 0.75%.',
        },
      },
    ],
  },
  {
    key: 'pd-dec', template: 'post-decision', suffix: 'December 2026',
    started_day: 44, owner: 'cio', portfolio: true,
    subjects: [
      {
        portfolio: true, through: 'pd-separate', by: 'cio',
        takeaways: {
          'pd-info': 'Reviewing the UNH trim. The MLR data was available before the decision; '
            + 'nothing material has been learned since.',
          'pd-quality': 'Bad decision. The falsifier had been met and we sized to a trim '
            + 'anyway. The information was there.',
          'pd-sizing': 'Too large as a partial, too small as an exit. A half-measure on a met '
            + 'falsifier is the worst of both.',
        },
      },
    ],
  },
]
