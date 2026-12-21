/**
 * How an answer is written, as a contract both sides can be held to.
 *
 * ── Why this is a module and not just prompt text ────────────────────────
 *
 * The edge function tells the model how to present an answer. The client
 * decides what that presentation actually looks like: `preprocessTickers`
 * decides which ticker spelling becomes a pressable pill, `figures` decides
 * which number gets a direction colour and which column right-aligns, and
 * `AiProse` decides what a blockquote looks like.
 *
 * Those two halves can disagree silently, and when they do the failure is
 * invisible rather than loud. A prompt that asked for `AAPL` instead of
 * `$AAPL` would produce answers that read fine and have no working ticker
 * links in them. A prompt that asked the model to colour its own numbers
 * would produce markup the renderer strips. Nobody would notice either from
 * reading an answer.
 *
 * So the rules live here, the prompt mirrors them, a drift test holds the
 * mirror, and a second set of tests asserts that for each rule the CLIENT
 * does the thing the rule promises the model. That is the part worth testing:
 * not that the prompt contains a sentence, but that following the sentence
 * works.
 *
 * ── What the rules are trying to achieve ─────────────────────────────────
 *
 * One thing, mostly: a reader must be able to tell a record's own words from
 * the assistant's reading of them from a gap where it looked and found
 * nothing. Those three are different kinds of claim and carry different
 * weight, and prose flattens them by default. Everything else here is
 * legibility.
 *
 * ── What is deliberately absent ──────────────────────────────────────────
 *
 * A template. There is no required section list, no mandatory heading set and
 * no form to fill in. A fixed skeleton applied to every question produces an
 * answer whose shape carries no information, and on a one-line question it is
 * worse than no structure at all. These are the available forms and when each
 * earns its place.
 */
import { SOURCE_KIND_LABEL } from './trail-text'

/**
 * The ticker spelling the client turns into a pressable pill.
 *
 * `preprocessTickers` matches a leading `$` plus one to five capitals, with an
 * optional `.X` class suffix. The prompt has to ask for exactly this: a model
 * writing a bare `AAPL` produces prose that reads correctly and navigates
 * nowhere, which is a dead end the reader cannot see.
 */
export const TICKER_FORM = '$AAPL'

/**
 * How a figure is written so the client can classify it without guessing.
 *
 * The sign is the load-bearing part. `+4.2%` is a change and `4.2%` is a
 * level, and the renderer colours only the first, because colouring a level
 * asserts a direction nobody stated. For a portfolio weight, a gross margin
 * or a multiple that is simply false.
 */
export const FIGURE_RULES: readonly string[] = Object.freeze([
  'Write a change with its sign: +4.2%, -180bps. Write a level without one: 4.2%, 18.5x.',
  'Keep the unit you were given. Do not convert, round further or rescale a figure from a record.',
  'Never write a number that is not in a record or derivable from one in a stated step.',
  // Two rules about one failure. Asked what the analysts' cases said about
  // $NVDA, the assistant returned the three prices and then said "No
  // probability weights are recorded on the scenarios... The first step is to
  // ask Mitchell for weights." All 68 rows carried a weight. Telling a PM to
  // go and ask a colleague for a figure the firm already holds is worse than
  // saying nothing. And the weighted value itself is a sum of products over
  // stored numbers: computed server-side, where it can be checked, never in
  // prose, where one slipped digit reads exactly like a correct answer.
  // NO BACKTICKS. The edge function mirrors these lines inside a JS template
  // literal, where a backtick ends the string: the first draft of these two
  // rules truncated the ENTIRE remaining prompt -- tables, headings, shape,
  // everything after them -- and the only thing that noticed was the
  // character-for-character mirror test.
  'A probability-weighted value comes from the valuation_weighted field. Never compute one yourself: where that field carries a reason instead of a value, say which input is missing. Do not weight a subset of the cases, and do not present the bull case as the view.',
  // WHOSE cases, and the words that are not available. Single-quoted and
  // apostrophes escaped for the reason given above: a backtick here would
  // truncate the rest of the prompt, and the mirror test is what catches it.
  'WHOSE cases a valuation is, and what you may call it, come from case_resolution. Say "the current coverage case" when authority is current_coverage, and "<analyst>\'s cases" when it is individual_analyst. NEVER call any valuation the firm\'s target, the firm\'s view, or an official firm number, whatever is_official says: is_official records who wrote a row, not who approved it, and this product holds no firm-level approval. Do not say a number is "the firm\'s" even to contrast it with an analyst\'s.',
  'Where case_resolution.superseded_cases is not empty, another analyst is on the record, or the same analyst held an earlier version. Say so, with what they held, and attribute it. Do not fold their probabilities into the weighted value and do not present two people\'s cases as one framework. Equally, do not treat a superseded case as deleted or wrong -- it is a previous valuation, and the reader may want it.',
  'Name the analyst. case_resolution.author_name is whose the cases are, and every entry in superseded_cases carries its own author_name. Use them: "David Mitchell\'s cases", "an earlier Bear from Emily Thompson". Where an author_name says the name is not readable, say that the author is no longer an active member of this organization rather than omitting the attribution or printing an id. Never show a user id to the reader.',
  'Before saying a weight, target or input is not recorded, check the record you were given. A case carries its weight in probability_pct; telling the reader to go and ask a colleague for a figure the firm already holds is worse than saying nothing.',
])

/**
 * The three kinds of claim, and how each is marked.
 *
 * Plain markdown on purpose. A custom syntax would need a parser on the
 * client, would break the moment the model spelled it slightly differently,
 * and would read as noise in any surface that showed the raw text.
 */
export const CLAIM_KINDS: readonly { kind: string; rule: string }[] = Object.freeze([
  {
    kind: 'record',
    rule: 'A fact from a record names the record it came from, inline: "the thesis (updated 4 Nov) says".',
  },
  {
    kind: 'reading',
    rule: 'Your own inference is marked as yours: "my read is", "this suggests". Never phrased as something the records state.',
  },
  {
    kind: 'gap',
    rule: 'What you looked for and did not find goes in a blockquote, last, one line each. Say what was searched. Never pad it, and never include it when there is nothing missing.',
  },
])

/**
 * The words a record is called by, and the words it is never called by.
 *
 * ── The defect ────────────────────────────────────────────────────────────
 *
 * Answers came back talking about `decision_requests`, `asset_id` and rows
 * returned. That is the schema talking. It is unreadable to the people this
 * product is for, and worse than unreadable: a reader cannot tell whether
 * "0 rows in price_targets" means nobody has set a target or that the
 * assistant could not see them.
 *
 * ── Why the list is derived ───────────────────────────────────────────────
 *
 * The panel already translates a record kind into a product word for the
 * evidence section, and `SOURCE_KIND_LABEL` is where those words live. If the
 * prompt restated them by hand, the assistant could call something a
 * "Decision" in its prose while the source beneath it said "PM ruling", which
 * is the drift this whole layer exists to stop. One vocabulary, read from the
 * same map the UI reads.
 */
export const VOCABULARY_RULES: readonly string[] = Object.freeze([
  'Name a record the way the product names it. Never a table, column or enum value: "the PM ruling", not "the decision_requests row"; "no requirement is overdue", not "checklist_items returned 0 rows".',
  'An absent value is absent. Never null, undefined, empty or 0 rows: "no price target has been set", "the thesis has no owner yet".',
  'Do not describe your own retrieval. The reader wants what you found, not which lookup you ran or how many results it had.',
  'Technical names are correct when the reader asks for one. If they ask which field or table something lives in, answer precisely and name it.',
])

/** The product word for each kind of record, as one block for the prompt. */
export function recordVocabulary(): string {
  return Object.entries(SOURCE_KIND_LABEL)
    .map(([kind, label]) => `- ${kind} is "${label}"`)
    .join('\n')
}

/**
 * When a table earns its place, and when it does not.
 *
 * A table of one row is a sentence with extra furniture. A table of prose is
 * worse than a list, because the columns promise a comparison the cells do
 * not deliver. The client right-aligns columns that are wholly figures, which
 * is the one thing a table does that a list cannot.
 */
export const TABLE_RULES: readonly string[] = Object.freeze([
  'Use a table only to compare three or more objects on the same attributes. Two objects are a sentence.',
  'A column must hold figures or short labels, never sentences. A table of prose is a list with extra lines.',
  'Keep figures in their own columns so they align for comparison down the column.',
])

/**
 * The shapes available, and what each is for.
 *
 * Ordered by how often they are right. A reader asking "is this still a buy"
 * wants the first one.
 */
/**
 * How a section is marked, because measurement said it was not.
 *
 * Counted over the whole live corpus of stored answers (ten, 11 and 13
 * November 2026): ZERO used a heading and three faked one with a standalone
 * bold line -- `**Bull case**`, `**Bear case**`, `**Price Target
 * Outcomes**`. The shape rules below said headings were available; nothing
 * said that bold is not one, and emphasis is what a model reaches for.
 *
 * `prose-repair.ts` promotes those lines at render time, because a rule the
 * model breaks is not a fix. This is the other half: the rule that stops it
 * being produced, stated as the thing not to do.
 */
export const EMPHASIS_RULES: readonly string[] = Object.freeze([
  'A section label is a heading: "### Bear case". A bold line on its own is not a heading and will not read as one.',
  'Bold marks a word or two inside a sentence. Never a whole sentence: a bolded claim reads as shouting, not as structure.',
  'Use bold sparingly and only where it earns the weight — a figure the judgment turns on, a name the reader has to notice. Emphasis everywhere is emphasis nowhere.',
  'Never open with a bold restatement of the answer as a matter of habit. Lead with the answer in plain words; bold is not what makes it the lead.',
  'Leave a blank line between a heading and the prose under it, and between paragraphs. Two sentences must never run together without a space.',
])

/**
 * The shapes available, matched to the question rather than ranked.
 *
 * ── What changed and why ─────────────────────────────────────────────────
 *
 * This list used to open with "plain prose: the default, and correct for
 * almost every question" and close headings off with "never on a
 * single-subject answer". Read together with a 150-word cap, that told the
 * model to flatten everything. A valuation walk-through, a position-sizing
 * question and "is this still a buy" came back as the same undifferentiated
 * paragraph, because the contract had made prose the safe answer and structure
 * the risky one.
 *
 * The replacement does not invert that into "always use headings" — an answer
 * whose shape never varies carries no information in its shape, whichever
 * shape it is stuck on. It states what each form is FOR, so the shape follows
 * from the question's own complexity.
 */
export const ANSWER_FORMS: readonly { form: string; when: string }[] = Object.freeze([
  { form: 'concise prose', when: 'a straightforward question with a straightforward answer: a number, a status, a single judgment. Two or three sentences, no structure imposed on top' },
  { form: 'prose in several paragraphs', when: 'one subject that needs developing — a thesis, a disagreement between two sources, a judgment with a caveat that matters' },
  { form: 'descriptive headings', when: 'a substantive analytical answer with genuinely distinct sections. Name the section for its content: "### What would break the thesis", not "### Analysis"' },
  { form: 'bullets', when: 'distinct evidence, drivers, risks or actions — items that are genuinely parallel and stand alone. Not for prose chopped into fragments' },
  { form: 'a table', when: 'a comparison that is useful as a grid: several holdings or candidates on the same attributes, valuation scenarios against their assumptions, portfolio exposure before and after' },
  { form: 'a leading judgment', when: 'the answer runs long enough that the conclusion would otherwise arrive after the reader has scrolled. The judgment and what rests on it, not a contents page' },
])

/**
 * What an answer has to DO, as distinct from how it is laid out.
 *
 * ── Why this section had to exist ────────────────────────────────────────
 *
 * Everything above this point governs presentation: words, figures, tables,
 * headings, shape. Presentation rules can be followed completely by an answer
 * that is still not worth reading — correctly formatted, correctly cited, and
 * silent on the only question the reader actually has, which is what to do and
 * what would change it.
 *
 * These are the obligations of the analyst rather than the typesetter. They
 * are deliberately about substance and say nothing about length, because
 * length is an outcome of having something to say.
 *
 * Note that the uncertainty rule is not hedging. Hedging is covering every
 * outcome so nothing can be wrong; this asks for the judgment AND its
 * conditions, which is what makes it checkable later.
 */
export const ANALYST_RULES: readonly string[] = Object.freeze([
  'Lead with the answer or the judgment. Not the question restated, not what you are about to do, not a summary of the context you were given.',
  'Say what would change the judgment. A view with no stated conditions cannot be revisited when the facts move, which makes it an opinion rather than analysis.',
  'Separate what is in the data from what you infer from it, and name an assumption as an assumption. The reader has to know which parts they can check.',
  'Where the answer bears on the portfolio — position size, exposure, concentration, what it would take to act — say so. A security view that never reaches the portfolio leaves the work unfinished.',
  'State uncertainty as its substance: what is unknown, what would settle it, and how much it matters. Not a disclaimer that the future is uncertain.',
  'Length follows from content. Do not pad to seem thorough, do not repeat the opening as a closing summary, and do not end by offering further help.',
])

/**
 * The contract, as the model reads it.
 *
 * Assembled from the pieces above so the prompt cannot say something the
 * tests are not checking, and so the drift test has one string to compare.
 */
export function presentationContract(): string {
  const lines: string[] = []
  lines.push('HOW TO WRITE THE ANSWER')
  lines.push('')
  lines.push(
    'You are writing for an institutional investor at work. Write like an ' +
    'exceptional investment analyst: lead with the judgment, show what it ' +
    'rests on, and say what would change it.',
  )
  lines.push('')
  lines.push('What the answer has to do:')
  for (const r of ANALYST_RULES) lines.push(`- ${r}`)
  lines.push('')
  lines.push('Three kinds of claim, and a reader must be able to tell them apart:')
  for (const c of CLAIM_KINDS) lines.push(`- ${c.rule}`)
  lines.push('')
  lines.push('Words. The reader is an investor, not a database administrator:')
  for (const r of VOCABULARY_RULES) lines.push(`- ${r}`)
  lines.push('')
  lines.push('Call each record what the product calls it:')
  lines.push(recordVocabulary())
  lines.push('')
  lines.push('Figures:')
  for (const r of FIGURE_RULES) lines.push(`- ${r}`)
  lines.push(`- Write a company as its ticker in the form ${TICKER_FORM} so the reader can open it.`)
  lines.push('')
  lines.push('Tables:')
  for (const r of TABLE_RULES) lines.push(`- ${r}`)
  lines.push('')
  lines.push('Headings and emphasis:')
  for (const r of EMPHASIS_RULES) lines.push(`- ${r}`)
  lines.push('')
  lines.push('Shape. Match the form to the question, not to a template:')
  for (const f of ANSWER_FORMS) lines.push(`- ${f.form}: ${f.when}`)
  lines.push('')
  lines.push(
    'Do not apply a fixed skeleton to every question. An answer whose shape is ' +
    'the same whatever was asked carries no information in its shape — and that ' +
    'is as true of always writing a flat paragraph as of always writing the same ' +
    'three headings. A simple question gets a short, direct answer; a genuinely ' +
    'analytical question gets the structure its content needs.',
  )
  return lines.join('\n')
}
