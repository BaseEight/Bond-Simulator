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

## The open question: will it reach the data?

Pages is static hosting. Every request runs in the visitor's browser against
`home.treasury.gov`, `api.bls.gov`, `treasurydirect.gov` and
`api.fiscaldata.treasury.gov` — so **each of those hosts decides whether to
allow it**, exactly as in any other browser. Hosting on GitHub changes nothing
about that. Treasury publishes no CORS policy I could confirm, and one API
directory lists it as both "Unknown" and "does not support CORS", so the
honest answer is that this has to be tested.

The **Data sources** panel is that test. It probes all four hosts and reports
round-trip time or the failure. A browser cannot distinguish "blocked by CORS"
from "host unreachable" — both arrive as an opaque `TypeError` — so the panel
says exactly that rather than guessing.

### If they're blocked

Put a proxy template in the same panel, containing `{url}`:

```
https://your-worker.example.workers.dev/?u={url}
```

A minimal Cloudflare Worker:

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

The template is stored in your browser only, never committed.

## Without any network

Everything stays usable by hand. Drag the rate paths, type CPI-U months, enter
coupon, maturity, dated date, Ref CPI or the index ratio directly. The stored
curve is labelled with its age and warns past 30 days.

## Tests

```bash
npm install && npm test
```

`test/smoke.mjs` renders with every fetch failing; `test/smoke2.mjs` renders
against realistic Treasury CSV and BLS JSON and checks the parsed values.

## Rebuilding

```bash
npm install && npm run build   # regenerates app.js
```

## Not included

No Claude API calls. On a public static page there is no key, and embedding one
would expose it — so the model-assisted lookups are gone. Data now comes from
the official endpoints or from you.
