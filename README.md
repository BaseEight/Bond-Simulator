# Real bond return simulator

Static page — no server, no build step required to deploy. `index.html` and the
prebuilt `app.js` are all GitHub Pages needs.

## Deploy

```bash
git init && git add -A && git commit -m "bond simulator"
git remote add origin git@github.com:<you>/<repo>.git
git push -u origin main
```

Then **Settings → Pages → Source: Deploy from a branch → `main` / `(root)`**.

## How it gets data

Pages is static hosting: every request from the page runs in the visitor's
browser, so each host decides whether to allow it. Testing from a deployed
page showed:

| Host | Cross-origin from a browser |
| --- | --- |
| `home.treasury.gov` | **refused** |
| `api.bls.gov` | allowed |
| `treasurydirect.gov` | **refused** |
| `api.fiscaldata.treasury.gov` | untested |

Only BLS allows it, so everything else is fetched at build time instead.

So Treasury data cannot be fetched by the page. The workaround is that the
**Actions runner is a server**, and CORS does not apply to it. On every push
and every weekday at 11:00 UTC, `scripts/fetch-data.mjs` pulls the nominal and
real yield curves, the CPI-U series and the full list of outstanding Treasuries, and writes them
into the published site as `data/*.json`. The page then loads those
same-origin, which can never be blocked.

Order of preference, per source: the baked-in cache, then a live call, then
stored defaults, then your own typing. The **Data sources** panel shows which
one answered. A browser cannot distinguish "blocked by CORS" from "host
unreachable" — both arrive as an opaque `TypeError` — so it reports that
rather than guessing.

Treasury and the app share `src/data.js` for parsing, so the cache and a live
call can never disagree about how a CSV is read.

### Corporate bonds and FINRA

Corporates are modelled with a credit spread added to the nominal path, and
are entered by hand — Treasury's data does not cover them.

FINRA's Query API can supply them. Its
[Fixed Income Specific Terms](https://developer.finra.org/sites/default/files/2022-12/Developer%20API%20-%20Specific%20Terms%20-%20Fixed%20Income%20%2812-2022%29%5B6%5D.pdf)
§2.3 permit redistribution to End Users for non-commercial personal or
professional use, subject to four conditions:

1. FINRA must be clearly identified as owner and source, including on derived
   data (§2.3(a));
2. no fee may be charged to End Users for the data (§2.3(b));
3. End Users may not redistribute it further (§2.3(c));
4. you must take commercially reasonable efforts to enforce that (§2.3(d)).

**Getting credentials (free).** Individual users can provision Public and
Mock credentials only, both $0/month — Firm and Organization credentials are
$1,650/month and are not needed here.

1. At developer.finra.org, use the Console button on the FINRA Gateway login
   page to create an **Individual API User Account**.
2. Create a credential of type **Public**, accepting the Terms of Service.
3. FINRA emails an activation link, valid 24 hours. Open it, enter the
   **Client ID** as the User ID — not your Gateway user ID — and set a
   password. **That password is the client secret.**
4. Add `FINRA_CLIENT_ID` and `FINRA_CLIENT_SECRET` as repository secrets. The
   build step skips cleanly without them.

A **Mock** credential works against mock datasets (dataset name + `MOCK`) and
is a safe way to prove the token exchange before using real data.

Auth is OAuth client credentials: `POST` to
`https://ews.fip.finra.org/fip/rest/ews/oauth2/access_token?grant_type=client_credentials`
with `Authorization: Basic base64("clientid:clientsecret")`, then
`Authorization: Bearer <token>` against `https://api.finra.org`. `Accept`
defaults to `text/plain`, so JSON must be requested explicitly.

**What the free tier actually contains — checked, December 2026.** Discovery
against `fixedincomemarket` with a Public credential returns aggregates only:

```
AGENCYCMOPRICING, AGENCYMARKETBREADTH, AGENCYMARKETSENTIMENT,
AGENCYMBSARMHYBRIDPRICING, AGENCYMBSPRICING, AGENCYMBSTRADINGACTIVITY,
AGENCYTBAPRICING, COLLATERALIZEDOBLIGATIONPRICING,
CORPORATE144AMARKETBREADTH, CORPORATE144AMARKETSENTIMENT,
CORPORATEMARKETBREADTH, CORPORATEMARKETSENTIMENT,
CORPORATESANDAGENCIESCAPPEDVOLUME, DAILYCMBSPRICING,
NONAGENCYCMOABSPRICING, NONAGENCYCMOVINTAGEPRICING,
SECURITIZEDPRODUCTERRATA, SECURITIZEDPRODUCTSCAPPEDVOLUME,
SECURITIZEDPRODUCTTRADINGACTIVITY, TRACEMONTHLYVOLUME,
TREASURYDAILYAGGREGATES, TREASURYMONTHLYAGGREGATES, WEEKLYCMBSPRICING
```
(each also exists with a `MOCK` suffix.)

There is **no security master and no per-CUSIP pricing**, so a corporate bond
cannot be looked up by CUSIP from the free tier. Security-level TRACE data
sits in the separate TRACE licensing programme referenced by §8. Corporates
are therefore entered by hand, with a credit spread you source yourself.

`FINRA_DATASET` is intentionally left unset: the step then only verifies the
credential, which costs nothing and keeps the integration ready if licensing
changes.

Note that §8 says the separate TRACE data licensing programme is not displaced
by these terms, and condition 4 deserves thought for a public site: a terms-of-use
page is the obvious commercially-reasonable effort, but that is a judgement call.

## STRIPS

Each holding can be a whole security, a **principal STRIP** or an **interest
STRIP**. Both components are zero coupon, so the coupon is fixed at 0, but
they differ at maturity, per
[31 CFR 356.31](https://www.law.cornell.edu/cfr/text/31/356.31):

- a stripped **principal** component is repaid at the greater of
  inflation-adjusted principal or par — the deflation floor applies;
- a stripped **interest** component is paid its adjusted value times the
  maturity-date Reference CPI, with no floor described, so sustained deflation
  can take it below par.

STRIPS are created by dealers rather than auctioned, so they do not appear in
Treasury's securities data and will not resolve from a CUSIP. Enter the terms
by hand. Interest components are fungible — the same maturity date shares a
CUSIP whatever security it came from.

## Without any network

Everything stays usable by hand. Drag the rate paths, type CPI-U months, enter
coupon, maturity, dated date, Ref CPI or the index ratio directly. The stored
curve is labelled with its age and warns past 30 days.

## Tests

```bash
npm install && npm test
```

`smoke.mjs` renders with every fetch failing. `smoke2.mjs` renders against
realistic Treasury CSV and BLS JSON and checks the parsed values. `smoke3.mjs`
covers the real deployment case: Treasury refused, cache present, and asserts
the page makes no cross-origin call at all.

## Rebuilding

```bash
npm install && npm run build   # regenerates app.js
```

## Not included

No Claude API calls. On a public static page there is no key, and embedding one
would expose it — so the model-assisted lookups are gone. Data now comes from
the official endpoints or from you.
