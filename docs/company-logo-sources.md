# Company logos: what is permissible, and what it would take

Investigated 2026-12-13. **No code change made beyond the fallback.** This is
a decision document, because the blocker is a licence and not an engineering
problem.

## The short version

| Question | Answer |
|---|---|
| Do we already pay a provider that serves logos? | **Yes — EODHD.** It has dedicated ticker-logo endpoints (200×200 transparent PNG, and SVG). No fundamentals call needed. |
| Does our subscription permit **displaying** them in a commercial product? | **Unverified, and probably not by default.** |
| Is the engineering work large? | **No.** The seam already exists; see below. |
| Should we ship it now? | **No.** Not on an unverified permission. |

## What the licence position actually is

EODHD's API is proprietary and governed by its terms of service — the MIT
licence on its published OpenAPI spec covers the spec file only, not the data
or the images. A vendor-facing summary of EODHD's terms reports that they
prohibit reselling, retransmitting, redistributing or **displaying** data, and
grant display rights only under a B2B commercial licence; EODHD's own
channels direct buyers to confirm redistribution rights **in writing with
sales**.

I could not retrieve EODHD's primary terms page, so treat the above as
indirect. That is precisely why this is a decision document: the honest
position is "capability yes, permission unknown", and the way to resolve it is
one email to EODHD sales asking, specifically:

> Does our current plan permit displaying ticker logos retrieved from your
> logo endpoints inside a commercial, multi-tenant SaaS product, and may we
> cache those images on our own infrastructure?

Note the separate issue: a logo is a **trademark**. A provider granting
redistribution of the *file* is not the trademark owner granting use of the
*mark*. Nominative use — showing Apple's logo to identify Apple's stock in a
financial tool — is the ordinary, defensible case, which is why every
competitor does it. It is still a question worth one line from counsel before
launch rather than after.

## Why we are not using a free logo endpoint

Clearbit-style domain-keyed endpoints are the obvious shortcut and
`CompanyMark` already refuses it, for two reasons that both still hold:

1. **No redistribution right.** An endpoint answering is not a licence, the
   same reasoning error as treating a price API as permission to display
   prices.
2. **It leaks the user's research.** A logo fetched per ticker tells a third
   party every symbol a buy-side analyst looks at, keystroke by keystroke.
   For this customer base that is a confidentiality problem, not a privacy
   footnote.

## What it would take, once permitted

The architecture is already in place. `CompanyMark` is the single component
every surface uses to render a security, and it already takes `src` and falls
back to the ticker mark when the image fails to load.

1. **One column**: `assets.logo_path` (a Storage path, not a URL — see the
   org-logo work for why a signed path beats a stored URL).
2. **One backfill**, run once per symbol, not per page view: fetch from
   EODHD's logo endpoint, store the bytes in Supabase Storage under an
   org-independent `logos/` prefix (logos are global reference data, not
   tenant data), record the path.
3. **Serve from our own Storage.** This is what makes it cheap and what keeps
   the user's ticker list off the provider's logs. It also means a provider
   outage cannot blank every mark in the product.
4. **Pass `src`** from the asset queries that already select `symbol` and
   `company_name`. Nothing else changes: same box, same fallback.

Cost: one fetch per symbol, one-off, for ~38 symbols today. Storage for 38
PNGs at 200×200 is negligible. **No new subscription, no per-render cost.**

Watch the known trap: `assets.logo_path` must not be derived from a mutable
`current_org_id()` at read time, and the bytes must not be resized in the
browser — the org-logo work already paid for that lesson by pushing 1.44 MB
into a 24×24 box.

## What shipped instead, today

The fallback itself was the real complaint. `AAPL` drew as `AA`, which is
Alcoa's ticker. The mark now draws the whole symbol — `AAPL`, `NVDA`, `CAT`,
`BRK` — with the type stepping down so four characters fit the same fixed
box. That needs no licence and no provider, and it removes most of the sting
while the licensing question is answered.

## Sources

- [EODHD Financial Data API (OpenAPI/redoc) — documents the Logos endpoints](https://eodhistoricaldata.github.io/EODHD-openapi/redoc.html)
- [EODHD OpenAPI repository — API proprietary, spec MIT only](https://github.com/EodHistoricalData/eodhd-openapi)
- [EODHD vendor licensing summary (third-party, unverified author)](https://github.com/jonathanbarakat-crypto/sift/pull/26)
- [EODHD open-source apps guide — licence covers code, subscription governs data](https://eodhd.com/financial-academy/building-stocks-apps-examples/run-eodhd-open-source-market-data-apps)
