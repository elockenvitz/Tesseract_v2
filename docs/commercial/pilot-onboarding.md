# Pilot onboarding

For the first session with a real investment team. Written to be handed to
whoever runs that session, not to be read by the team.

Everything here is a claim about the DEPLOYED product, verified on staging on
2026-12-16 unless the line says otherwise. Where a step cannot be done in the
product yet, it says so and says who does it instead — a runbook that quietly
assumes a missing screen wastes the one session you get.

---

## Before the team arrives

### 1. Create the organization

**This is not self-service.** There is no "create your firm" screen. The
organization row, its slug and its first member are created by us.

What to have ready:

| Thing | Why it matters |
|---|---|
| Firm's legal name and short display name | The display name appears in the top-left on every screen |
| The first admin's email | They become the member who can invite everyone else |
| A logo, square, PNG | Optional. Storage transforms are a PAID Supabase feature — upload a correctly sized file rather than relying on resizing |

### 2. Know which seats you are creating

Tesseract distinguishes three working roles. They are not decoration: several
surfaces show a different thing per seat, and a demo given from the wrong seat
looks empty.

| Role | Sees | Can |
|---|---|---|
| **Analyst** | Their own coverage, their own research and ideas | Write research, raise recommendations |
| **PM** | The book, the decision inbox | Approve recommendations, execute in Trade Lab |
| **CIO** | Across books | Review outcomes |

**Execute in Trade Lab is PM-only.** An analyst walking through the trade flow
will reach a wall at the last step. That is correct behaviour; brief them.

### 3. Signup is open and unverified — decide what you want

As deployed, signup does not verify an email address and invites do not expire.
For a pilot this is usually fine and occasionally not. If the firm cares, say
so now rather than after they have invited someone.

---

## The first session, in order

A real team can complete this in about 90 minutes. The order matters: coverage
and portfolios are what make every later screen non-empty.

### Step 1 — Invite the team (10 min)

The admin invites analysts, PMs and the CIO by email. Each sets their own
password. **Do this first**: everything after this is more useful with more
than one person in it, and coverage cannot be assigned to someone who does not
exist yet.

### Step 2 — Create the portfolio (10 min)

One book is enough for a first session. Give it a name the team actually uses.

Holdings are loaded by us from a position file, not typed in. Have the file
ready: symbol, shares, cost basis, and the as-of date.

> **Cost basis matters more than it looks.** The `price` on a holding is the
> COST, not a current mark. A position loaded without cost basis will show no
> return, not a zero return.

### Step 3 — Assign coverage (10 min)

Every name in the book should have a covering analyst. This is the step teams
skip and then wonder why the product feels empty.

Coverage drives:

- whose investment case is "the current one" on the Asset Page
- who appears in the Covered By column on All Assets
- whose research the dashboard surfaces

> **If a surface looks empty, check the seat before checking the data.**
> Several surfaces are per-user by design. "Coverage is empty" has almost
> always meant "this seat covers nothing", not "coverage is broken".

### Step 4 — Write one piece of research (15 min)

Pick a name the team argues about. Have an analyst write the thesis and record
an investment case — Bull, Base and Bear with probabilities.

**Use probabilities that sum to 100.** Where they do, the Asset Page publishes
the probability-weighted value and labels it `coverage view, weighted across
3 cases`. Where they do not, the product refuses to blend and shows a single
case instead, saying which one. That refusal is deliberate and worth
demonstrating.

### Step 5 — Raise and decide one recommendation (20 min)

The analyst raises a recommendation with a written rationale. The PM opens the
decision inbox and decides.

> **Approving auto-executes.** An approved recommendation becomes an accepted
> trade. Do not approve anything in a session you are treating as a rehearsal.

### Step 6 — Add a security that is not in the book (10 min)

Search for a ticker the firm does not hold. If it is not in the universe, the
registration flow creates it as a **provisional research subject**:
`identity_source = user_provisional`, `lifecycle_status = unresolved`, with
**no price and no sector**.

That is the correct behaviour, and it is worth saying out loud: the product
will not invent a price, a sector or a classification it does not have.
Research and Trade Ideas can be written against a provisional subject; sizing
and execution cannot, because they need a resolved identity.

### Step 7 — Ask ACT AI something real (15 min)

Not "what can you do". Ask it a question about the firm's own position. Good
first questions:

- *"What recommendations are waiting on me?"*
- *"Whose investment case is the current one on [name], and is anyone else on record?"*
- *"Where am I most concentrated?"*

The second is the one that lands. It names the analysts, preserves a superseded
view rather than deleting it, and declines to average two people's scenarios
together.

---

## Pilot acceptance criteria

A real team has genuinely used the product when, in the first session, they
have:

1. Invited at least three people across two roles
2. Loaded one portfolio with cost basis
3. Assigned coverage for every holding
4. Written one investment case with probabilities summing to 100
5. Raised one recommendation and decided it
6. Registered one security that was not already in the universe
7. Asked ACT AI one question about their own book and got a correct answer

Seven is the one that converts. The first six prove the product works; the
seventh is the moment someone sees why it is different from a spreadsheet.

---

## Known limitations — say these before they are discovered

Being first to name a limitation is worth more than hoping nobody looks.

### Market data

- Pricing is **EODHD**, entitled **per user, not per organization**. A seat
  without the entitlement sees no live price. Check every pilot seat before
  the session.
- Intraday intervals are limited to **1m, 5m, 1h and 1d**. There is no 15m.
- Prices are end-of-day for most names. The header states its own as-of time
  and source; read it rather than assuming freshness.

### AI

- ACT AI is metered. A pilot will not exhaust it, but it is not unlimited.
- It answers from the firm's own records. It is not a general research
  assistant and will decline to invent a figure it cannot source.
- It has no cross-book tool: do not ask it "which targets are stale across
  every portfolio" and expect an answer.

### Product

- **No mobile app.** The product is responsive and usable on a phone; it is
  not in an app store.
- **Global search is unreliable** and can report "Search is unavailable right
  now" on load before anything is typed. Navigate from the app launcher.
- **Holdings are loaded by us**, not imported by the team.
- **The organization is created by us**, not self-service.
- Rating and "what this company does" are free text fields that start empty
  and stay empty until someone fills them.

### Data correctness

- A price return and absolute P&L are different numbers and the product keeps
  them apart. If someone asks "how much did we make", check which they mean.
- An approved decision and an executed transaction are separate records. The
  product will not show an execution it did not observe.

---

## Feedback and support

- One named person on our side owns the pilot. The team should have that name
  and a direct channel, not a form.
- The in-app **Send feedback** control exists and works; treat it as a
  supplement to the direct channel, not a replacement.
- Collect two things weekly: what they tried to do and could not, and what
  they did outside Tesseract that they expected to do inside it. The second
  question is the more valuable one.

---

## What this document does not cover

- Billing, contracts and the legal entity. See the commercial launch package.
- Security posture for a prospect's diligence questionnaire. See the pilot
  readiness note.
- Anything requiring a production change. Production is behind staging; what a
  pilot gets depends on which release lands first.
