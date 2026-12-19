# Recording the commercial demo

Everything here is staging. Nothing in this document touches production.

---

## The environment

| | |
|---|---|
| **URL** | https://tesseract-platform-staging.netlify.app |
| **Organization** | Brightwater Capital |
| **Portfolio** | Brightwater Global Equity (benchmark SPY) |
| **Supabase project** | `pdajkwtrrjcqnjsyvyqt` — staging. **Not** production (`wfcebeagznzgeuyysbnt`). |

A second organization, **Kestrel Asset Management**, exists on the same
database. It is there so cross-tenant isolation can be proven, and it has no
seats. Do not open it on camera; it is deliberately empty.

## The three seats

| Role | Name on screen |
|---|---|
| Analyst | David Mitchell |
| PM | Emily Thompson |
| CIO | Margaret Chen |

**Addresses and password are deliberately not written down here.** This file is
committed to the repository, so it carries no credentials and no addresses.

- The three seat addresses are printed by the readiness gate on every run, and
  are listed in the Supabase dashboard for the staging project under
  Authentication.
- The shared password is the `DEMO_SEAT_PASSWORD` function secret on the
  staging project. Read it from that dashboard when you need it.

All three seats are ordinary members: not org admins, not pilot users, no
coverage admin. That matters — an org admin sees governance surfaces a real
analyst would not, which would misrepresent the product.

Your own account is also a PM on the portfolio and **is** an org admin. Use a
demo seat for recording, not your own account.

---

## The organization

```
Brightwater Capital                     division
├── Investment Management               department
│   ├── Global Equity                   team   ← runs the book
│   │   └── Brightwater Global Equity   portfolio
│   └── Research                        team   ← all 38 coverage assignments
└── Operations & Compliance             department
```

Margaret Chen sits on Investment Management, Global Equity and Research (and
is coverage admin on Research). Emily Thompson is Portfolio Manager on Global
Equity and on the portfolio node. David Mitchell is Research Analyst on Global
Equity, the portfolio node and Research. The org-admin account sits on the root
and on Operations.

Role labels matter: the product matches `Portfolio Manager` and `pm` to decide
PM authority, so the labels are spelled out rather than coded.

All three seats see the whole hierarchy under their own permissions — verified
per seat, not just as row counts.

## Before you record

Run the readiness gate. It is read-only and takes about a minute.

Touch `.github/seed-staging.request`, commit, and push to `staging`. The
workflow seeds and then runs `scripts/staging/recording-readiness.mjs`. Wait
for **STAGING IS CAMERA-READY**.

That gate checks, among other things:

- exactly one portfolio, so there is no ambiguity about what is on screen
- all 38 symbols have price history, and the newest close is the last weekday
- `market_value = shares × price` on every position
- the book is not accidentally flat (market $240.0m against cost $246.4m)
- the AI entitlement is exactly $2 / 40 requests, and no other org is entitled
- every research note is readable by the whole team, not private to its author
- the hierarchy is present and complete: one root, all four node types, every
  organization member placed somewhere in it, every coverage assignment
  attached to a team, the portfolio attached to a team, every member named
- no leftover test writes from an acceptance run

If it says NOT READY, it names what is wrong. Fix that before recording; a
re-seed usually does it.

---

## What is safe to show, and what is not

### Works, and is worth showing

- **Holdings and weights.** Correct and provenance-traceable. Weights derive
  from stored closes on the snapshot date, and the product says so on screen.
- **Day change.** Fixed on 2026-12-13. It was showing a six-trading-day move
  labelled as today's. Verified against the deployed site and against the
  provider's own figure.
- **ACT AI on a portfolio.** Ask for the largest positions. It answers from the
  real book — MSFT 9.4%, AAPL 7.8%, NVDA 7.3% — and states that these are
  stored marks rather than live prices.
- **ACT AI on an asset.** Ask about the investment case on MSFT, AAPL, NVDA,
  LLY, CAT, NFLX, TSM or META. Those eight have a thesis, a where-different
  and a risks section, plus price targets and notes. It cites them.
- **ACT AI's honesty.** If you attach something it cannot read, it says so and
  refuses to guess. That is a genuinely good thing to show a prospect.

### Avoid on camera

- **Asking ACT AI for P&L on a portfolio.** It will decline, correctly: the
  portfolio context block carries weights but no cost basis, so it cannot
  compute an unrealised gain or loss per position. The refusal is honest but it
  looks like a gap, because it is one. Ask about weights and the case instead.
- **The other 30 assets.** Only the eight names above have research. The rest
  have prices and nothing else.
- **Ops and Compliance surfaces.** `resolveOrgRole` compares `user_type`
  against lowercase `'ops'` and `'compliance'`, while the database permits only
  `'Operations'`, `'Compliance'` and `'Investor'`. Those branches can never
  match, so every user resolves to the investment role and the governance UI
  never appears.
- **Executing a trade as the analyst or the CIO seat.** The screen hides the
  button, but the API permits it. Showing the PM executing is fine and is the
  intended flow.
- **Creating a new organization on camera.** Until the governance health fix
  ships, a brand-new org with no structure reports **100% health**, which is
  the opposite of true. Brightwater itself is fine — it has a real hierarchy
  now and scores on its actual structure.

---

## After a destructive test

`.github/verify-staging-access.request` runs the authenticated acceptance
suite. It deliberately attempts privilege escalation and commits probe trades,
then reverts everything and re-runs the readiness gate.

If you run it, wait for the readiness gate at the end to say CAMERA-READY
before recording. The acceptance run is expected to report findings — those are
real findings about the product, not damage to the data.

---

## Spending the AI budget

Brightwater is entitled to **$2 and 40 requests per month**. The cap is
enforced in the database by `reserve_platform_ai_budget`, in a single statement
that tests the ceiling and takes the row lock together, so concurrent requests
cannot overshoot it.

As of 2026-12-13, validation has used **$0.1635 and 12 requests**. Roughly 28
requests remain this month. A recording session that leans on ACT AI heavily
could reach the ceiling; if it does, requests are refused rather than billed,
and the counter resets at the start of the month.

`.github/verify-act-ai.request` re-runs the validation. Each run costs about
four requests and three cents.
