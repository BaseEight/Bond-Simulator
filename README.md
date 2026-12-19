# Bond return simulator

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

### If you would rather proxy

The panel also accepts a proxy template containing `{url}`, stored in your
browser only:

```
https://your-worker.example.workers.dev/?u={url}
```

```js
export default {
  async fetch(req) {
    const target = new URL(req.url).searchParams.get('u');
    if (!target) return new Response('missing u', { status: 400 });
    const r = await fetch(decodeURIComponent(target));
    return new Response(r.body, {
      status: r.status,
      headers: { 'content-type': r.headers.get('content-type') || 'text/plain',
                 'access-control-allow-origin': '*' },
    });
  },
};
```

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
