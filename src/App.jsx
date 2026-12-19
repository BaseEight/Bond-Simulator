import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { ORIGINS, RATES_CSV, BLS_URL, parseRatesCsv, parseBls } from './data.js';
import { Plus, Trash2, Search, Loader2, AlertTriangle, Check, Shield, Landmark, Globe, Lock, RotateCcw } from 'lucide-react';

const BOND_COLORS = ['#E3A458', '#59C48C', '#E2685D', '#54C7C0', '#B18CD9', '#F2C46D', '#7FB3FF'];
const COLORS = { nominal: '#6FA8FF', inflation: '#E3A458', real: '#59C48C' };
const LABELS = { nominal: 'Nominal risk-free', inflation: 'Inflation', real: 'Real rate' };

// Under the Vite dev server these route through its proxy: the browser talks to
// localhost and the dev server fetches Treasury server-side, where CORS does not
// apply. Hosted, they stay absolute and the browser may well block them.
/* ------------------------------------------------------------------ */
/* Data sources                                                        */
/*                                                                     */
/* On a static host every request runs in the visitor's browser, so    */
/* each origin below decides for itself whether to allow it. None is   */
/* guaranteed to. Every fetch records why it failed, and an optional   */
/* proxy template can be set at runtime without editing code.          */
/* ------------------------------------------------------------------ */

const PROXY_KEY = 'bondsim.proxy';
let proxyTemplate = '';
try { proxyTemplate = localStorage.getItem(PROXY_KEY) || ''; } catch { /* private mode */ }

function setProxyTemplate(t) {
  proxyTemplate = t || '';
  try { t ? localStorage.setItem(PROXY_KEY, t) : localStorage.removeItem(PROXY_KEY); } catch { /* ignore */ }
}
const getProxyTemplate = () => proxyTemplate;

// A template must contain {url}, e.g. https://me.workers.dev/?u={url}
const viaProxy = (url) =>
  proxyTemplate.includes('{url}') ? proxyTemplate.replace('{url}', encodeURIComponent(url)) : url;

// A browser cannot tell "blocked by CORS" from "host unreachable" — both
// arrive as an opaque TypeError with no detail. Say that, rather than
// claiming to know which it was.
async function getText(url, { timeout = 20000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  const t0 = Date.now();
  try {
    const res = await fetch(viaProxy(url), { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    return { text, ms: Date.now() - t0 };
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`timed out after ${timeout / 1000}s`);
    if (e instanceof TypeError) throw new Error('blocked by the browser (CORS) or unreachable');
    throw e;
  } finally { clearTimeout(timer); }
}

async function getJson(url, opts) {
  const { text, ms } = await getText(url, opts);
  try { return { data: JSON.parse(text), ms }; }
  catch { throw new Error('response was not JSON (a proxy or error page?)'); }
}

// In early January the current year's file can be empty, so fall back a year.
async function fetchCurveCsv() {
  const now = new Date();
  const years = [now.getFullYear(), now.getFullYear() - 1];
  const get = async (kind) => {
    let last;
    for (const y of years) {
      try { return parseRatesCsv((await getText(RATES_CSV(kind, y))).text); }
      catch (e) { last = e; }
    }
    throw last;
  };
  const [nom, real] = await Promise.all([
    get('daily_treasury_yield_curve'),
    get('daily_treasury_real_yield_curve'),
  ]);
  return { asOf: nom.asOf, source: 'Treasury daily rate CSVs', nominal: nom.anchors, real: real.anchors };
}

// One CPI-U series serves every date the model needs, so a single source
// covers both today's reference CPI and every bond's dated date.
async function fetchCpiSeries() {
  const end = new Date().getFullYear();
  const { data } = await getJson(BLS_URL(end - 2, end));
  return parseBls(data);
}

// Written into the site by the build, so this is same-origin and immune to the
// cross-origin refusals that stop the live Treasury calls.
const siteData = (name) => new URL(`data/${name}`, document.baseURI).href;

async function fetchCached(name) {
  const { data, ms } = await getJson(siteData(name));
  return { data, ms };
}

const RATE_MIN = -3, RATE_MAX = 15, SNAP = 0.05, MAX_HORIZON = 40;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

const fmtMoney = (v) => '$' + Math.round(v).toLocaleString('en-US');
const fmtPct = (v, d = 2) => (v * 100).toFixed(d) + '%';
const snap = (v) => Math.round(v / SNAP) * SNAP;
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
const dateOnly = (s) => (s ? String(s).slice(0, 10) : null);
const yearsUntil = (d) => Math.max(1, Math.round((new Date(d) - new Date()) / (365.25 * 864e5)));

/* ------------------------------------------------------------------ */
/* Fisher relation                                                     */
/* ------------------------------------------------------------------ */

const G = (p) => 1 + p / 100;
const P = (g) => (g - 1) * 100;

const DERIVE = {
  real: (s, k) => P(G(s.nominal[k]) / G(s.inflation[k])),
  nominal: (s, k) => P(G(s.real[k]) * G(s.inflation[k])),
  inflation: (s, k) => P(G(s.nominal[k]) / G(s.real[k])),
};

const freePair = (derived) => ['nominal', 'inflation', 'real'].filter((k) => k !== derived);

// How far the dragged series can travel before the derived series would run off
// the chart. Solved by inverting the derived formula at each end of the axis,
// so the drawn lines never disagree with the identity.
//   derived nominal:   n = (1+r)(1+i) - 1, dragged is r or i
//   dragged nominal:   the derived one is r or i, and n is the product side
//   otherwise:         derived = (1+other)/(1+dragged) - 1
function dragBounds(derived, dragging, otherValue) {
  let lo, hi;
  if (derived === 'nominal') { lo = P(G(RATE_MIN) / G(otherValue)); hi = P(G(RATE_MAX) / G(otherValue)); }
  else if (dragging === 'nominal') { lo = P(G(RATE_MIN) * G(otherValue)); hi = P(G(RATE_MAX) * G(otherValue)); }
  else { lo = P(G(otherValue) / G(RATE_MAX)); hi = P(G(otherValue) / G(RATE_MIN)); }
  if (lo > hi) [lo, hi] = [hi, lo];
  return [Math.max(RATE_MIN, lo), Math.min(RATE_MAX, hi)];
}

const reconcile = (s, d) => ({ ...s, [d]: s[d].map((_, k) => snap(DERIVE[d](s, k))) });

// Grow or trim all three paths to horizon + 1 points, extending with the last
// known value. Returns the same object when already the right length so the
// memo downstream stays stable.
function resizeSeries(s, horizon) {
  const n = horizon + 1;
  if (s.nominal.length === n && s.inflation.length === n && s.real.length === n) return s;
  const fit = (a, fallback) => Array.from({ length: n },
    (_, i) => (Number.isFinite(a[i]) ? a[i] : (Number.isFinite(a[a.length - 1]) ? a[a.length - 1] : fallback)));
  return { nominal: fit(s.nominal, 4), inflation: fit(s.inflation, 2.5), real: fit(s.real, 1.5) };
}

/* ------------------------------------------------------------------ */
/* Model calls                                                         */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Treasury yield curves                                               */
/* ------------------------------------------------------------------ */

// Published levels for 3 Sep 2026, used until a live fetch succeeds. Nominal is
// the Treasury par yield curve; the real anchors are the 10y CMT real yield and
// the real yield the Feb-2056 TIPS reopening cleared at.
const DEFAULT_CURVE = {
  asOf: '2026-09-03',
  source: 'built-in',
  nominal: [[1, 4.11], [2, 4.35], [5, 4.52], [10, 4.78], [30, 5.25]],
  real: [[10, 2.45], [30, 2.97]],
};

// Treasury publishes nominal par yields at 1,2,3,5,7,10,20,30y and real yields
// only at 5,7,10,20,30y. Fill the gaps linearly; hold flat past either end.
function interpolateCurve(anchors, N) {
  const a = [...anchors].sort((x, y) => x[0] - y[0]);
  const out = [];
  for (let y = 1; y <= N; y++) {
    if (y <= a[0][0]) { out.push(a[0][1]); continue; }
    if (y >= a[a.length - 1][0]) { out.push(a[a.length - 1][1]); continue; }
    let j = 0; while (a[j + 1][0] < y) j++;
    const [t0, v0] = a[j], [t1, v1] = a[j + 1];
    out.push(v0 + ((v1 - v0) * (y - t0)) / (t1 - t0));
  }
  return out; // index 0 is year 1
}

// Par yields -> discount factors -> one-year implied forward rates. A par bond
// priced off these discount factors comes back to exactly 100, which is the
// check that the bootstrap is right.
function parToForwards(par) {
  const D = []; let sum = 0;
  for (let t = 1; t <= par.length; t++) {
    const c = par[t - 1] / 100;
    const d = (1 - c * sum) / (1 + c);
    D.push(d); sum += d;
  }
  return { D, fwd: D.map((d, i) => (((i === 0 ? 1 : D[i - 1]) / d) - 1) * 100) };
}

// Turn a curve into the app's year-by-year paths.
//   'forward' — the short rate the market implies for each future year
//   'par'     — today's par yield at each tenor, held as the rate for that year
function curveToSeries(curve, mode, horizon) {
  const build = (anchors) => {
    const par = interpolateCurve(anchors, Math.max(horizon, 1));
    const arr = mode === 'forward' ? parToForwards(par).fwd : par;
    return Array.from({ length: horizon + 1 },
      (_, t) => snap(clamp(arr[Math.min(Math.max(t, 1), arr.length) - 1])));
  };
  const nominal = build(curve.nominal);
  const real = build(curve.real);
  const inflation = nominal.map((n, i) => snap(clamp(P(G(n) / G(real[i])))));
  return { nominal, real, inflation };
}

const clamp = (v) => Math.max(RATE_MIN, Math.min(RATE_MAX, v));

/* ------------------------------------------------------------------ */
/* Control points                                                      */
/* ------------------------------------------------------------------ */

function autoStep(horizon) {
  if (horizon <= 12) return 1;
  if (horizon <= 24) return 2;
  return 5;
}

function knotYears(horizon, step) {
  const ks = [];
  for (let y = 0; y <= horizon; y += step) ks.push(y);
  if (ks[ks.length - 1] !== horizon) ks.push(horizon);
  return ks;
}

function interpolateAcross(arr, knots) {
  const out = arr.slice();
  for (let j = 0; j < knots.length - 1; j++) {
    const a = knots[j], b = knots[j + 1];
    if (b - a < 2) continue;
    const va = out[a], vb = out[b];
    for (let k = a + 1; k < b; k++) out[k] = snap(va + ((k - a) / (b - a)) * (vb - va));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Reference CPI                                                       */
/* ------------------------------------------------------------------ */

// Treasury's rule, not a tunable: the reference CPI for a day in month M
// interpolates between the CPI-U prints for M-3 and M-2. Those two months are
// fixed by the rule and shift as the calendar moves — nothing to configure.
function cpiMonthsFor(date) {
  const y = date.getFullYear(), m = date.getMonth();
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  return {
    earlier: key(new Date(y, m - 3, 1)),
    later: key(new Date(y, m - 2, 1)),
    day: date.getDate(),
    daysInMonth: new Date(y, m + 1, 0).getDate(),
  };
}

function refCpiFor(date, cpi) {
  const w = cpiMonthsFor(date);
  const a = cpi[w.earlier], b = cpi[w.later];
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return a + ((w.day - 1) / w.daysInMonth) * (b - a);
}

const monthLabel = (key) => {
  const [y, m] = key.split('-');
  return `${MONTHS[parseInt(m, 10) - 1]} ${y}`;
};

const parseDate = (iso) => {
  const d = iso ? new Date(`${iso}T12:00:00`) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

const daysSince = (iso) => {
  const d = parseDate(iso);
  return d ? Math.round((Date.now() - d.getTime()) / 864e5) : null;
};

/* ------------------------------------------------------------------ */
/* Lookup                                                              */
/* ------------------------------------------------------------------ */

async function fetchTreasuryDirect(cusip) {
  const { data: rows } = await getJson(
    `${ORIGINS.td}/TA_WS/securities/search?cusip=${encodeURIComponent(cusip)}&format=json`);
  if (!Array.isArray(rows) || !rows.length) return null;
  const pick = (k) => rows.map((r) => r[k]).find((v) => v !== '' && v != null);
  const latest = [...rows].sort((a, b) => new Date(b.auctionDate || 0) - new Date(a.auctionDate || 0))[0];
  const securityType = pick('securityType') || '';
  const refCpiDated = num(pick('refCpiOnDatedDate'));
  return {
    isTips: /tips/i.test(securityType) || !!refCpiDated,
    securityType, securityTerm: pick('securityTerm') || '',
    coupon: num(pick('interestRate')),
    maturityDate: dateOnly(pick('maturityDate')),
    datedDate: dateOnly(pick('datedDate')),
    refCpiDated,
    indexRatioOnIssue: num(pick('indexRatioOnIssueDate')),
    paymentFrequency: pick('interestPaymentFrequency') || '',
    lastAuctionDate: dateOnly(latest?.auctionDate),
    lastAuctionYield: num(latest?.highYield),
    lastAuctionPrice: num(latest?.pricePer100),
    auctionCount: rows.length,
  };
}

async function fetchFiscalData(cusip) {
  const fields = 'cusip,security_type,security_term,interest_rate,maturity_date,dated_date,ref_cpi_on_dated_date,high_yield,price_per100,auction_date';
  const { data: json } = await getJson(
    `${ORIGINS.fd}/services/api/fiscal_service/v1/accounting/od/auctions_query?fields=${fields}`
    + `&filter=cusip:eq:${encodeURIComponent(cusip)}&sort=-auction_date&page%5Bsize%5D=10`);
  const rows = Array.isArray(json.data) ? json.data : [];
  if (!rows.length) return null;
  const r = rows[0];
  const refCpiDated = rows.map((x) => num(x.ref_cpi_on_dated_date)).find((v) => v && v > 0) || null;
  return {
    isTips: !!refCpiDated || /tips|inflation/i.test(r.security_type || ''),
    securityType: r.security_type || '', securityTerm: r.security_term || '',
    coupon: num(r.interest_rate), maturityDate: dateOnly(r.maturity_date),
    datedDate: dateOnly(r.dated_date), refCpiDated, indexRatioOnIssue: null, paymentFrequency: '',
    lastAuctionDate: dateOnly(r.auction_date), lastAuctionYield: num(r.high_yield),
    lastAuctionPrice: num(r.price_per100), auctionCount: rows.length,
  };
}

/* ------------------------------------------------------------------ */
/* Rate chart                                                          */
/* ------------------------------------------------------------------ */

function RateChart({ horizon, series, derived, knots, onChange, markers }) {
  const svgRef = useRef(null);
  const [drag, setDrag] = useState(null);
  const [focused, setFocused] = useState(null);
  const W = 720, H = 300, padL = 46, padR = 18, padT = 18, padB = 40;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const free = freePair(derived);
  const r = knots.length > 20 ? 4.5 : 6;
  const tickEvery = Math.max(1, Math.ceil((horizon + 1) / 12));

  const x = useCallback((t) => padL + (horizon === 0 ? 0 : (t / horizon) * plotW), [horizon, plotW]);
  const y = useCallback((v) => padT + (1 - (v - RATE_MIN) / (RATE_MAX - RATE_MIN)) * plotH, [plotH]);
  const invY = useCallback((py) => RATE_MIN + (1 - (py - padT) / plotH) * (RATE_MAX - RATE_MIN), [plotH]);
  const toVal = useCallback((cy) => {
    const b = svgRef.current.getBoundingClientRect();
    return snap(invY(((cy - b.top) / b.height) * H));
  }, [invY]);

  useEffect(() => {
    if (!drag) return;
    const move = (e) => {
      e.preventDefault();
      onChange(drag.key, drag.index, toVal(e.touches ? e.touches[0].clientY : e.clientY));
    };
    const up = () => setDrag(null);
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [drag, toVal, onChange]);

  const key = (e, k, i, v) => {
    let d = 0;
    if (e.key === 'ArrowUp') d = e.shiftKey ? 0.5 : 0.05;
    else if (e.key === 'ArrowDown') d = e.shiftKey ? -0.5 : -0.05;
    else return;
    e.preventDefault();
    onChange(k, i, snap(v + d));
  };

  const lp = (arr) => arr.map((v, i) => `${i === 0 ? 'M' : 'L'} ${x(i)} ${y(v)}`).join(' ');

  return (
    <div>
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', touchAction: 'none', display: 'block' }}>
        {[-3, 0, 3, 6, 9, 12, 15].map((g) => (
          <g key={g}>
            <line x1={padL} x2={W - padR} y1={y(g)} y2={y(g)} stroke={g === 0 ? '#3A414D' : '#2A2F39'}
              strokeWidth={g === 0 ? 1.4 : 1} strokeDasharray={g === 0 ? '' : '3 3'} />
            <text x={padL - 8} y={y(g) + 4} textAnchor="end" fill="#8C919C" fontSize="11">{g}%</text>
          </g>
        ))}

        {/* maturity markers */}
        {markers.map((m, j) => (
          <g key={j}>
            <line x1={x(m.year)} x2={x(m.year)} y1={padT} y2={padT + plotH} stroke={m.color} strokeWidth="1"
              strokeDasharray="2 4" opacity=".5" />
            <text x={x(m.year)} y={padT + plotH + 26} textAnchor="middle" fill={m.color} fontSize="9.5" opacity=".85">
              {m.label}
            </text>
          </g>
        ))}

        {Array.from({ length: horizon + 1 }, (_, t) => (
          t % tickEvery === 0 || t === horizon ? (
            <text key={t} x={x(t)} y={padT + plotH + 14} textAnchor="middle" fill="#8C919C" fontSize="10.5">{`Y${t}`}</text>
          ) : null
        ))}

        <path d={lp(series[derived])} fill="none" stroke={COLORS[derived]} strokeWidth="1.7" strokeDasharray="5 3" opacity=".75" />
        {knots.map((i) => (
          <circle key={`d${i}`} cx={x(i)} cy={y(series[derived][i])} r={r * 0.55} fill="#14171C"
            stroke={COLORS[derived]} strokeWidth="1.5" opacity=".85" />
        ))}

        {free.map((k) => <path key={`p${k}`} d={lp(series[k])} fill="none" stroke={COLORS[k]} strokeWidth="2.2" />)}

        {free.map((k) => knots.map((i) => (
          <circle key={`${k}${i}`} cx={x(i)} cy={y(series[k][i])} r={drag?.key === k && drag.index === i ? r + 2 : r}
            fill={COLORS[k]} stroke="#14171C" strokeWidth="2" style={{ cursor: 'ns-resize' }}
            tabIndex={0} onFocus={() => setFocused({ k, i })} onBlur={() => setFocused(null)}
            onKeyDown={(e) => key(e, k, i, series[k][i])}
            onPointerDown={(e) => { e.preventDefault(); setDrag({ key: k, index: i }); }}>
            <title>{`${LABELS[k]}, year ${i}: ${series[k][i].toFixed(2)}%`}</title>
          </circle>
        )))}

        {(drag || focused) && (() => {
          const k = drag ? drag.key : focused.k;
          const i = drag ? drag.index : focused.i;
          const v = series[k][i];
          const bx = Math.min(Math.max(x(i), padL + 40), W - padR - 40);
          return (
            <g pointerEvents="none">
              <rect x={bx - 40} y={y(v) - 32} width="80" height="21" rx="4" fill="#20252D" stroke="#3A414D" />
              <text x={bx} y={y(v) - 17} textAnchor="middle" fill="#ECE9E2" fontSize="11"
                fontFamily="ui-monospace, monospace">{`Y${i} ${v.toFixed(2)}%`}</text>
            </g>
          );
        })()}
      </svg>

      <div className="legend">
        {['nominal', 'inflation', 'real'].map((k) => (
          <span key={k}><i style={{ background: COLORS[k], opacity: k === derived ? 0.75 : 1 }} />
            {LABELS[k]}{k === derived && <em> — derived</em>}</span>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Simulation                                                          */
/* ------------------------------------------------------------------ */

function simulate(bonds, series, horizon) {
  // Clamped reads: a rate array should always be horizon + 1 long, but if one
  // ever lags behind, hold the last value instead of producing NaN.
  const rate = (arr, i) => {
    const v = arr[Math.max(0, Math.min(i, arr.length - 1))];
    return Number.isFinite(v) ? v : 0;
  };
  const nominal = (t) => rate(series.nominal, t);
  const inflation = (t) => rate(series.inflation, t);
  const real = (t) => rate(series.real, t);

  const years = Array.from({ length: horizon + 1 }, (_, i) => i);
  const cpi = [1];
  for (let t = 1; t <= horizon; t++) cpi.push(cpi[t - 1] * (1 + inflation(t) / 100));
  const cpiAt = (k) => (k <= horizon ? cpi[k] : cpi[horizon] * Math.pow(1 + inflation(horizon) / 100, k - horizon));

  const cashFlow = (b, k) => {
    if (k < 1 || k > b.maturity) return 0;
    if (b.type === 'tips') {
      const adjPar = b.faceValue * b.indexRatio * cpiAt(k);
      // 31 CFR 356.31: a stripped principal component is repaid at the greater
      // of inflation-adjusted principal or par, as a whole TIPS is. No such
      // floor is described for interest components, so they are not floored.
      const atMaturity = b.strip === 'interest' ? adjPar : Math.max(adjPar, b.faceValue);
      return adjPar * (b.coupon / 100) + (k === b.maturity ? atMaturity : 0);
    }
    return b.faceValue * (b.coupon / 100) + (k === b.maturity ? b.faceValue : 0);
  };

  const price = (b, t) => {
    if (t >= b.maturity) return 0;
    if (b.type === 'tips') {
      const ry = (real(t) + b.spread) / 100;
      const realPar = b.faceValue * b.indexRatio;
      let pv = 0;
      for (let k = t + 1; k <= b.maturity; k++)
        pv += (realPar * (b.coupon / 100) + (k === b.maturity ? realPar : 0)) / Math.pow(1 + ry, k - t);
      return pv * cpiAt(t);
    }
    const y = (nominal(t) + b.spread) / 100;
    let pv = 0;
    for (let k = t + 1; k <= b.maturity; k++) pv += cashFlow(b, k) / Math.pow(1 + y, k - t);
    return pv;
  };

  const pricePaths = bonds.map((b) => years.map((t) => price(b, t)));
  const yieldPaths = bonds.map((b) => years.map((t) => (b.type === 'tips' ? real(t) : nominal(t)) + b.spread));

  let cash = 0;
  const cashPath = [0];
  for (let t = 1; t <= horizon; t++) {
    cash = cash * (1 + nominal(t) / 100) + bonds.reduce((s, b) => s + cashFlow(b, t), 0);
    cashPath.push(cash);
  }

  // What you actually paid drives returns. A bond with no entered price falls
  // back to the model's own year-0 valuation, which is the old behaviour.
  const paid = bonds.map((b, i) => (Number.isFinite(b.pricePaid) ? b.pricePaid : pricePaths[i][0]));
  const costBasis = paid.reduce((s, v) => s + v, 0);
  const modelInitial = bonds.reduce((s, b, i) => s + pricePaths[i][0], 0);
  const entryMark = modelInitial - costBasis;

  const initial = costBasis;
  const nominalValue = years.map((t, ti) => bonds.reduce((s, b, i) => s + pricePaths[i][ti], 0) + cashPath[ti]);
  const realValue = nominalValue.map((v, ti) => v / cpi[ti]);
  const realTotal = realValue.map((v) => (initial > 0 ? v / initial - 1 : 0));
  const ann = (v, t) => (t === 0 || initial <= 0 || v <= 0 ? 0 : Math.pow(v / initial, 1 / t) - 1);
  const realAnn = years.map((t, ti) => ann(realValue[ti], t));
  return { years, pricePaths, yieldPaths, cashPath, cpi, nominalValue, realValue,
    realTotal, realAnn, initial, paid, costBasis, modelInitial, entryMark };
}

function ValueChart({ sim, horizon, markers }) {
  const W = 720, H = 290, padL = 58, padR = 18, padT = 16, padB = 42;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const all = [...sim.nominalValue, ...sim.realValue, sim.initial];
  const maxV = Math.max(...all) * 1.06 || 1, minV = Math.min(...all, 0);
  const x = (t) => padL + (horizon === 0 ? 0 : (t / horizon) * plotW);
  const y = (v) => padT + (1 - (v - minV) / (maxV - minV)) * plotH;
  const lp = (a) => a.map((v, i) => `${i === 0 ? 'M' : 'L'} ${x(i)} ${y(v)}`).join(' ');
  const tickEvery = Math.max(1, Math.ceil((horizon + 1) / 12));
  const dotR = horizon > 20 ? 2.2 : 3.2;
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
        {Array.from({ length: 6 }, (_, i) => {
          const v = minV + ((maxV - minV) * i) / 5;
          return (
            <g key={i}>
              <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke="#2A2F39" strokeDasharray="3 3" />
              <text x={padL - 8} y={y(v) + 4} textAnchor="end" fill="#8C919C" fontSize="11">{'$' + Math.round(v / 1000) + 'k'}</text>
            </g>
          );
        })}
        {markers.map((m, j) => (
          <g key={j}>
            <line x1={x(m.year)} x2={x(m.year)} y1={padT} y2={padT + plotH} stroke={m.color} strokeWidth="1" strokeDasharray="2 4" opacity=".5" />
            <text x={x(m.year)} y={padT + plotH + 28} textAnchor="middle" fill={m.color} fontSize="9.5" opacity=".85">{m.label}</text>
          </g>
        ))}
        {sim.years.map((t) => (t % tickEvery === 0 || t === horizon
          ? <text key={t} x={x(t)} y={padT + plotH + 15} textAnchor="middle" fill="#8C919C" fontSize="10.5">{`Y${t}`}</text>
          : null))}
        <line x1={padL} x2={W - padR} y1={y(sim.initial)} y2={y(sim.initial)} stroke="#5A6070" strokeWidth="1.2" strokeDasharray="6 4" />
        <text x={W - padR} y={y(sim.initial) - 6} textAnchor="end" fill="#8C919C" fontSize="10.5">Initial investment</text>
        <path d={lp(sim.nominalValue)} fill="none" stroke={COLORS.nominal} strokeWidth="2.4" />
        <path d={lp(sim.realValue)} fill="none" stroke={COLORS.real} strokeWidth="2.4" />
        {sim.nominalValue.map((v, i) => <circle key={`a${i}`} cx={x(i)} cy={y(v)} r={dotR} fill={COLORS.nominal} />)}
        {sim.realValue.map((v, i) => <circle key={`b${i}`} cx={x(i)} cy={y(v)} r={dotR} fill={COLORS.real} />)}
      </svg>
      <div className="legend">
        <span><i style={{ background: COLORS.nominal }} /> Nominal value</span>
        <span><i style={{ background: COLORS.real }} /> Real value (year-0 dollars)</span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

const MODES = [
  { derived: 'real', label: 'Nominal + inflation' },
  { derived: 'nominal', label: 'Real + inflation' },
  { derived: 'inflation', label: 'Nominal + real' },
];

export default function BondSimulator() {
  const [derived, setDerived] = useState('real');
  const [autoHorizon, setAutoHorizon] = useState(true);
  const [manualHorizon, setManualHorizon] = useState(10);
  const [stepMode, setStepMode] = useState('auto');
  const [curve, setCurve] = useState(DEFAULT_CURVE);
  const [curveMode, setCurveMode] = useState('forward');
  const [curveStatus, setCurveStatus] = useState('idle');
  const [curveNote, setCurveNote] = useState('');
  const [series, setSeries] = useState(() => curveToSeries(DEFAULT_CURVE, 'forward', 30));
  const [cpi, setCpi] = useState({});            // "YYYY-MM" -> CPI-U level
  const [cpiStatus, setCpiStatus] = useState('idle');
  const [cpiNote, setCpiNote] = useState('');
  const [proxy, setProxy] = useState(getProxyTemplate());
  const [probes, setProbes] = useState({});      // per-source reachability
  const [bonds, setBonds] = useState([]);

  const longest = useMemo(
    () => (bonds.length ? bonds.reduce((m, b) => Math.max(m, b.maturity), 1) : 30),
    [bonds]);
  const horizon = autoHorizon ? Math.min(MAX_HORIZON, longest) : manualHorizon;
  const step = stepMode === 'auto' ? autoStep(horizon) : stepMode;
  const knots = useMemo(() => knotYears(horizon, step), [horizon, step]);

  // The horizon can change mid-render (a CUSIP lookup that returns a longer
  // maturity moves it immediately), so the arrays are sized here rather than in
  // an effect. Doing it in an effect left one render where horizon had already
  // grown but the arrays had not, and every read past the old end was undefined.
  const view = useMemo(
    () => reconcile(resizeSeries(series, horizon), derived),
    [series, horizon, derived]
  );

  const setPoint = useCallback((key, index, rawValue) => {
    setSeries((prev) => {
      if (key === derived) return prev;
      const base = reconcile(resizeSeries(prev, horizon), derived);
      const other = freePair(derived).find((k) => k !== key);
      const [lo, hi] = dragBounds(derived, key, base[other][index]);
      let arr = base[key].slice();
      arr[index] = snap(Math.max(lo, Math.min(hi, rawValue)));
      arr = interpolateAcross(arr, knots).map((v, i) => {
        const [l, h] = dragBounds(derived, key, base[other][i]);
        return snap(Math.max(l, Math.min(h, v)));
      });
      return reconcile({ ...base, [key]: arr }, derived);
    });
  }, [derived, knots, horizon]);

  const preset = (key, kind) => {
    setSeries((prev) => {
      const base = reconcile(resizeSeries(prev, horizon), derived);
      const other = freePair(derived).find((k) => k !== key);
      const s = base[key][0];
      const h = Math.floor(horizon / 2);
      const slope = (kind === 'rising' ? 6 : -6) / Math.max(1, horizon);
      let arr = base[key].map((_, i) => {
        if (kind === 'flat') return s;
        if (kind === 'rising' || kind === 'falling') return s + slope * i;
        return i <= h ? s + (4 / Math.max(1, h)) * i : s + 4 - (4 / Math.max(1, horizon - h)) * (i - h);
      });
      arr = interpolateAcross(arr, knots).map((v, i) => {
        const [l, hh] = dragBounds(derived, key, base[other][i]);
        return snap(Math.max(l, Math.min(hh, v)));
      });
      return reconcile({ ...base, [key]: arr }, derived);
    });
  };

  const today = useMemo(() => new Date(), []);
  const refCpiToday = useMemo(() => refCpiFor(today, cpi), [today, cpi]);

  // Every month the model needs, across today and each bond's dated date.
  const neededMonths = useMemo(() => {
    const want = new Set();
    const add = (d) => { if (d) { const w = cpiMonthsFor(d); want.add(w.earlier); want.add(w.later); } };
    add(today);
    bonds.filter((b) => b.type === 'tips').forEach((b) => add(parseDate(b.datedDate)));
    return [...want].sort();
  }, [today, bonds]);

  const pricedBonds = useMemo(() => bonds.map((b) => ({
    ...b,
    indexRatio: b.type !== 'tips' ? 1
      : Number.isFinite(b.indexRatioOverride) ? b.indexRatioOverride
      : (Number.isFinite(b.refCpiDated) && refCpiToday) ? refCpiToday / b.refCpiDated
      : (refCpiFor(parseDate(b.datedDate), cpi) && refCpiToday)
        ? refCpiToday / refCpiFor(parseDate(b.datedDate), cpi)
      : 1,
  })), [bonds, refCpiToday, cpi]);

  const markers = useMemo(() => bonds
    .filter((b) => b.maturity <= horizon)
    .map((b, i) => ({
      year: b.maturity,
      color: BOND_COLORS[bonds.indexOf(b) % BOND_COLORS.length],
      label: `${b.name.slice(0, 18)} matures`,
    })), [bonds, horizon]);

  const addBond = () => setBonds((p) => [...p, {
    id: Date.now(), type: 'nominal', cusip: '', name: `Bond ${p.length + 1}`,
    faceValue: 1000, coupon: 5, maturity: 5, spread: 1, strip: 'none', pricePaid: null, priceSource: null,
    refCpiDated: null, indexRatioOverride: null, datedDate: '', refCpiStatus: 'idle', refCpiNote: '', source: 'manual', note: '', facts: null, status: 'idle',
  }]);
  const removeBond = (id) => setBonds((p) => p.filter((b) => b.id !== id));
  const patch = (id, f) => setBonds((p) => p.map((b) => (b.id === id ? { ...b, ...f } : b)));
  const setStrip = (id, strip) => setBonds((p) => p.map((b) => (b.id === id
    ? { ...b, strip, ...(strip === 'none' ? {} : { coupon: 0 }) } : b)));

  const edit = (id, field, value) => setBonds((p) => p.map((b) => (b.id === id
    ? { ...b, [field]: value, source: ['treasurydirect', 'fiscaldata', 'websearch'].includes(b.source) ? 'edited' : b.source }
    : b)));

  const applyOfficial = (id, f, src) => patch(id, {
    type: f.isTips ? 'tips' : 'nominal',
    name: (f.isTips ? `US Treasury TIPS ${f.maturityDate || ''}` : `US Treasury ${f.securityTerm || f.securityType} ${f.maturityDate || ''}`).trim(),
    coupon: f.coupon ?? undefined,
    maturity: f.maturityDate ? yearsUntil(f.maturityDate) : undefined,
    spread: 0, refCpiDated: f.refCpiDated, datedDate: f.datedDate || '', source: src, status: 'done', note: '', facts: f,
  });

  const lookup = async (id) => {
    const bond = bonds.find((b) => b.id === id);
    const cusip = bond?.cusip.trim().toUpperCase();
    if (!cusip) return;
    patch(id, { status: 'loading', note: '', facts: null });
    const problems = [];

    // TreasuryDirect refuses browsers, so the build bakes every outstanding
    // marketable Treasury into the site. This is the normal path, not a backup.
    try {
      const { data } = await fetchCached('securities.json');
      const hit = (data.securities || {})[cusip];
      if (hit) {
        applyOfficial(id, {
          isTips: !!hit.isTips,
          securityType: hit.securityType, securityTerm: hit.securityTerm,
          coupon: num(hit.interestRate),
          maturityDate: hit.maturityDate || null,
          datedDate: hit.datedDate || null,
          refCpiDated: num(hit.refCpiOnDatedDate),
          indexRatioOnIssue: num(hit.indexRatioOnIssueDate),
          paymentFrequency: hit.interestPaymentFrequency || '',
          lastAuctionDate: hit.auctionDate || null,
          lastAuctionYield: num(hit.highYield), lastAuctionPrice: num(hit.pricePer100),
          auctionCount: 1,
        }, 'sitecache');
        return;
      }
      problems.push(`not among the ${data.count || 0} outstanding Treasuries in this site's list`
        + ' — STRIPS are created by dealers rather than auctioned, so they are absent from Treasury\u2019s'
        + ' securities data. If this is one, pick its component type above and enter the terms by hand');
    } catch (e) {
      problems.push(`site cache: ${e.message}`);
    }

    try {
      const f = await fetchTreasuryDirect(cusip);
      if (f) { applyOfficial(id, f, 'treasurydirect'); return; }
      problems.push('TreasuryDirect has no record of this CUSIP');
    } catch (e) { problems.push(`TreasuryDirect: ${e.message}`); }
    try {
      const f = await fetchFiscalData(cusip);
      if (f) { applyOfficial(id, f, 'fiscaldata'); return; }
      problems.push('Fiscal Data has no record either');
    } catch (e) { problems.push(`Fiscal Data: ${e.message}`); }
    patch(id, {
      status: 'notfound', source: 'manual',
      note: `${problems.join('. ')}. Only marketable Treasuries are in these datasets — enter the terms below by hand.`,
    });
  };

  const seedFromCurve = (c = curve, mode = curveMode) =>
    setSeries(reconcile(curveToSeries(c, mode, horizon), derived));

  const loadCurve = useCallback(async (opts = {}) => {
    setCurveStatus('loading'); setCurveNote('');
    const apply = (next, note, probe) => {
      setCurve(next);
      setSeries(reconcile(curveToSeries(next, curveMode, horizon), derived));
      setCurveStatus('done'); setCurveNote(note);
      setProbes((p) => ({ ...p, ...probe }));
    };

    // 1. the copy the build baked into this site
    if (!opts.liveOnly) {
      try {
        const { data } = await fetchCached('curve.json');
        if (Array.isArray(data.nominal) && Array.isArray(data.real)) {
          const age = daysSince((data.fetchedAt || '').slice(0, 10));
          apply({ asOf: data.asOf, source: 'site cache', nominal: data.nominal, real: data.real },
            `Built into this site from Treasury, as of ${data.asOf}`
            + `${age !== null ? ` (fetched ${age === 0 ? 'today' : `${age}d ago`})` : ''}.`,
            { cache: { ok: true, detail: `curve ${data.asOf}` } });
          return;
        }
      } catch (e) {
        setProbes((p) => ({ ...p, cache: { ok: false, detail: e.message } }));
      }
    }

    // 2. straight from Treasury, which a browser usually cannot do
    try {
      const next = await fetchCurveCsv();
      apply(next, `Live from Treasury, ${next.asOf}.`, { rates: { ok: true, detail: `as of ${next.asOf}` } });
    } catch (e) {
      setCurveStatus('error');
      setCurveNote(`${e.message}. Keeping the stored levels — drag the paths to set them by hand.`);
      setProbes((p) => ({ ...p, rates: { ok: false, detail: e.message } }));
    }
  }, [curveMode, horizon, derived]);

  const loadCpi = useCallback(async () => {
    setCpiStatus('loading'); setCpiNote('');
    const apply = (months, note, probe) => {
      setCpi((prev) => ({ ...prev, ...months }));
      const keys = Object.keys(months).sort();
      setCpiStatus('done');
      setCpiNote(`${note} ${keys.length} months, through ${monthLabel(keys[keys.length - 1])}.`);
      setProbes((p) => ({ ...p, ...probe }));
    };
    try {
      const { data } = await fetchCached('cpi.json');
      if (data.months && Object.keys(data.months).length) {
        apply(data.months, 'Built into this site from BLS.', { cache: { ok: true, detail: 'cpi + curve' } });
        return;
      }
    } catch { /* fall through to the live call */ }
    try {
      apply(await fetchCpiSeries(), 'Live from BLS.', { bls: { ok: true, detail: 'live' } });
    } catch (e) {
      setCpiStatus('error');
      setCpiNote(`${e.message}. Enter the months below by hand from bls.gov.`);
      setProbes((p) => ({ ...p, bls: { ok: false, detail: e.message } }));
    }
  }, []);

  // One cheap request per host, purely to report what this browser can reach.
  const probeAll = useCallback(async () => {
    setProbes({ cache: { pending: true }, rates: { pending: true }, bls: { pending: true },
      td: { pending: true }, fd: { pending: true } });
    const run = async (key, fn) => {
      try { const detail = await fn(); setProbes((p) => ({ ...p, [key]: { ok: true, detail } })); }
      catch (e) { setProbes((p) => ({ ...p, [key]: { ok: false, detail: e.message } })); }
    };
    await Promise.all([
      run('cache', async () => {
        const { data, ms } = await fetchCached('curve.json');
        return `${data.asOf} · ${ms} ms`;
      }),
      run('rates', async () => {
        const { ms } = await getText(RATES_CSV('daily_treasury_yield_curve', new Date().getFullYear()));
        return `${ms} ms`;
      }),
      run('bls', async () => {
        const y = new Date().getFullYear();
        const { ms } = await getJson(BLS_URL(y, y));
        return `${ms} ms`;
      }),
      run('td', async () => {
        const { ms } = await getJson(`${ORIGINS.td}/TA_WS/securities/search?type=TIPS&format=json`);
        return `${ms} ms`;
      }),
      run('fd', async () => {
        const { ms } = await getJson(
          `${ORIGINS.fd}/services/api/fiscal_service/v1/accounting/od/auctions_query?page%5Bsize%5D=1`);
        return `${ms} ms`;
      }),
    ]);
  }, []);

  // Pull live data once on load. Failures leave the stored curve in place.
  const booted = useRef(false);
  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    loadCurve();
    loadCpi();
  }, [loadCurve, loadCpi]);

  const sim = useMemo(() => simulate(pricedBonds, view, horizon), [pricedBonds, view, horizon]);
  const last = sim.years.length - 1;
  const stuckTips = pricedBonds.filter((b) => b.type === 'tips' && b.indexRatio === 1);
  const free = freePair(derived);
  const truncated = bonds.filter((b) => b.maturity > horizon);
  const anyPriced = bonds.some((b) => Number.isFinite(b.pricePaid));

  const badge = (b) => {
    if (b.source === 'sitecache') return <span className="badge tr"><Landmark size={10} /> Treasury (cached)</span>;
    if (b.source === 'treasurydirect') return <span className="badge tr"><Landmark size={10} /> TreasuryDirect</span>;
    if (b.source === 'fiscaldata') return <span className="badge tr"><Landmark size={10} /> Fiscal Data</span>;
    if (b.source === 'websearch') return <span className="badge ws"><Globe size={10} /> Web</span>;
    if (b.source === 'edited') return <span className="badge ed"><Check size={10} /> Edited</span>;
    return null;
  };

  return (
    <div className="root">
      <style>{`
        .root{--ink:#14171C;--panel:#1B1F26;--alt:#20252D;--border:#2A2F39;--text:#ECE9E2;
          --dim:#8C919C;--pos:#59C48C;--neg:#E2685D;--warn:#E3A458;
          background:var(--ink);color:var(--text);padding:26px;min-height:100%;
          font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
        .mono{font-family:ui-monospace,"SF Mono",Menlo,monospace}
        h1{font-family:Georgia,ui-serif,serif;font-size:26px;font-weight:600;margin:0 0 6px;letter-spacing:-.01em}
        .lede{margin:0 0 22px;color:var(--dim);font-size:14px;max-width:680px;line-height:1.55}
        .panel{background:var(--panel);border:1px solid var(--border);border-radius:6px;padding:18px;margin-bottom:16px}
        .panel h2{font-size:13px;font-weight:600;margin:0 0 4px}
        .panel .sub{font-size:11.5px;color:var(--dim);margin:0 0 14px;line-height:1.5}
        .layout{display:grid;grid-template-columns:1fr 372px;gap:18px;align-items:start}
        @media(max-width:960px){.layout{grid-template-columns:1fr}}
        .input{background:var(--alt);border:1px solid var(--border);color:var(--text);border-radius:4px;
          padding:6px 8px;font-size:13px;width:100%}
        .input:focus{outline:none;border-color:#4A5568}
        .input:disabled{opacity:.45}
        .btn{background:var(--alt);border:1px solid var(--border);color:var(--text);border-radius:4px;
          padding:6px 11px;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
        .btn:hover{border-color:#4A5568}
        .btn:disabled{opacity:.5;cursor:default}
        .btn-full{width:100%;justify-content:center}
        .modes{display:flex;border:1px solid var(--border);border-radius:5px;overflow:hidden;margin-bottom:6px}
        .modes button{flex:1;background:transparent;border:none;border-right:1px solid var(--border);
          color:var(--dim);font-size:11.5px;padding:8px 6px;cursor:pointer}
        .modes button:last-child{border-right:none}
        .modes button.on{background:#242B34;color:var(--text);font-weight:600}
        .modes button:hover:not(.on){background:#1F242C}
        .modeline{font-size:11px;color:var(--dim);margin:0 0 14px;display:flex;align-items:center;gap:6px}
        .presets{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px;font-size:11.5px;color:var(--dim)}
        .presets .btn{padding:4px 8px;font-size:11px}
        .presets .who{width:96px}
        .legend{display:flex;gap:16px;flex-wrap:wrap;font-size:11.5px;color:var(--dim);margin-top:10px}
        .legend i{display:inline-block;width:11px;height:3px;border-radius:2px;margin-right:6px;vertical-align:middle}
        .legend em{font-style:normal;opacity:.75}
        .hint{font-size:11.5px;color:var(--dim);line-height:1.55;margin:10px 0 0;max-width:640px}
        .stats{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:16px}
        @media(max-width:760px){.stats{grid-template-columns:repeat(2,1fr)}}
        .stat{background:var(--panel);border:1px solid var(--border);border-radius:6px;padding:13px 15px}
        .stat .l{font-size:11px;color:var(--dim);margin-bottom:5px}
        .stat .v{font-size:21px;font-weight:600}
        .pos{color:var(--pos)}.neg{color:var(--neg)}
        .bond{background:var(--alt);border:1px solid var(--border);border-radius:5px;padding:12px;margin-bottom:10px}
        .bond.tips{border-color:#3B5648}
        .bond-head{display:flex;align-items:center;gap:6px;margin-bottom:9px;flex-wrap:wrap}
        .swatch{width:9px;height:9px;border-radius:50%;flex:none}
        .bond-name{background:transparent;border:none;color:var(--text);font-size:12.5px;font-weight:600;flex:1;min-width:90px}
        .bond-name:focus{outline:none}
        .icon-btn{background:none;border:none;color:var(--dim);cursor:pointer;padding:3px;border-radius:4px;display:flex;flex:none}
        .icon-btn:hover{color:var(--neg);background:rgba(226,104,93,.1)}
        .badge{font-size:9.5px;padding:2px 5px;border-radius:3px;display:inline-flex;align-items:center;gap:3px;flex:none}
        .badge.tr{background:#22323F;color:#8FBEFF}
        .badge.ws{background:#3A3222;color:var(--warn)}
        .badge.ed{background:#2A2F39;color:var(--dim)}
        .chip{font-size:9.5px;padding:2px 5px;border-radius:3px;background:#2C3B33;color:var(--pos);flex:none}
        .toggle{display:flex;border:1px solid var(--border);border-radius:4px;overflow:hidden;margin-bottom:9px}
        .toggle button{flex:1;background:transparent;border:none;color:var(--dim);font-size:11.5px;
          padding:5px 4px;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:5px}
        .toggle button.on{background:#2C3B33;color:var(--pos)}
        .toggle button.on.nom{background:#26313F;color:#8FBEFF}
        .cusip-row{display:flex;gap:6px;margin-bottom:9px}
        .cusip-row .input{font-size:12.5px;letter-spacing:.04em}
        .g2{display:grid;grid-template-columns:1fr 1fr;gap:8px}
        .f{display:flex;flex-direction:column;gap:3px}
        .f span{font-size:10.5px;color:var(--dim)}
        .ro{background:#191D24;color:var(--dim)}
        .facts{margin-top:9px;border-top:1px solid var(--border);padding-top:8px}
        .facts div{display:flex;justify-content:space-between;font-size:11px;padding:2px 0;gap:10px}
        .facts .k{color:var(--dim)}
        .facts .v{font-family:ui-monospace,Menlo,monospace;text-align:right}
        .note{font-size:11px;line-height:1.5;margin-top:8px;display:flex;gap:6px;align-items:flex-start}
        .note.warn{color:var(--warn)}.note.bad{color:var(--neg)}.note.info{color:var(--dim)}
        .derived-box{background:#191D24;border:1px solid var(--border);border-radius:4px;padding:9px 11px;margin-top:10px}
        .derived-box .row{display:flex;justify-content:space-between;font-size:11.5px;padding:2px 0;gap:10px}
        .derived-box .k{color:var(--dim)}
        .derived-box .v{font-family:ui-monospace,Menlo,monospace}
        .derived-box .big{font-size:15px;font-weight:600;color:var(--text)}
        .checkline{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text);margin-bottom:10px;cursor:pointer}
        .checkline input{accent-color:#6FA8FF;width:14px;height:14px}
        .checkline .muted{color:var(--dim);font-size:11px}
        table{width:100%;border-collapse:collapse;font-size:12.5px}
        th{text-align:right;padding:7px 9px;color:var(--dim);font-weight:500;border-bottom:1px solid var(--border);white-space:nowrap}
        td{text-align:right;padding:5px 9px;border-bottom:1px solid var(--border)}
        th:first-child,td:first-child{text-align:left}
        tr.matured td{color:#6C727E}
        .scroll{overflow-x:auto;max-height:420px;overflow-y:auto}
        .fine{font-size:11.5px;color:var(--dim);line-height:1.6;margin:0}
        .fine + .fine{margin-top:9px}
        .spin{animation:sp 1s linear infinite}
        @keyframes sp{to{transform:rotate(360deg)}}
        .banner{background:#2A2318;border:1px solid #4A3D24;border-radius:5px;padding:10px 12px;
          font-size:11.5px;color:var(--warn);line-height:1.5;margin-bottom:12px;display:flex;gap:8px}
        .formula{font-family:ui-monospace,Menlo,monospace;font-size:10.5px;color:var(--dim);
          background:#191D24;border-radius:4px;padding:7px 9px;margin-top:9px;line-height:1.5}
        .derivedtag{color:var(--dim)}
        .months{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}
        .srcrow{display:flex;align-items:center;gap:8px;font-size:11.5px;padding:4px 0;border-bottom:1px solid var(--border)}
        .srcrow:last-child{border-bottom:none}
        .srcrow .nm{flex:1;color:var(--text)}
        .srcrow .dt{color:var(--dim);font-family:ui-monospace,Menlo,monospace;font-size:10.5px;
          max-width:190px;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .dotok{width:7px;height:7px;border-radius:50%;flex:none;background:var(--pos)}
        .dotbad{width:7px;height:7px;border-radius:50%;flex:none;background:var(--neg)}
        .dotwait{width:7px;height:7px;border-radius:50%;flex:none;background:var(--dim)}
        .empty{border:1px dashed var(--border);border-radius:5px;padding:18px 14px;text-align:center;
          color:var(--dim);font-size:12px;line-height:1.6;margin-bottom:10px}
        .paid{margin-top:9px;border-top:1px solid var(--border);padding-top:9px}
        .paidnote{font-size:10.5px;color:var(--dim);line-height:1.5;margin-top:5px}
        .linkbtn{background:none;border:none;color:#8FBEFF;font-size:10.5px;padding:0;cursor:pointer;text-decoration:underline}
        .linkbtn:hover{color:#B8D5FF}
        .stat .sub2{font-size:10.5px;color:var(--dim);margin-top:4px}
        .seg{display:flex;border:1px solid var(--border);border-radius:4px;overflow:hidden}
        .seg button{flex:1;background:transparent;border:none;border-right:1px solid var(--border);
          color:var(--dim);font-size:11px;padding:5px 4px;cursor:pointer}
        .seg button:last-child{border-right:none}
        .seg button.on{background:#242B34;color:var(--text)}
      `}</style>

      <h1>Real bond returns simulator</h1>
      <p className="lede">
        Draw any two of the nominal, inflation, and real rate paths — the third follows from the Fisher relation.
        The charts run to the maturity of your longest holding, so a 30-year bond is modeled to the end of its life.
      </p>

      <div className="layout">
        <div>
          <div className="panel">
            <h2>Rate paths <span style={{ color: '#8C919C', fontWeight: 400 }}>— {horizon} years</span></h2>
            <p className="sub">Choose which two you want to control. The third is computed and drawn dashed. Dotted vertical lines mark where each holding matures.</p>

            <div className="modes">
              {MODES.map((m) => (
                <button key={m.derived} className={derived === m.derived ? 'on' : ''}
                  onClick={() => setDerived(m.derived)}>Drag {m.label}</button>
              ))}
            </div>
            <p className="modeline">
              <Lock size={11} /> {LABELS[derived]} is derived: {' '}
              {derived === 'real' && '(1 + nominal) ÷ (1 + inflation) − 1'}
              {derived === 'nominal' && '(1 + real) × (1 + inflation) − 1'}
              {derived === 'inflation' && '(1 + nominal) ÷ (1 + real) − 1'}
            </p>

            {free.map((k) => (
              <div className="presets" key={k}>
                <span className="who">{LABELS[k]}</span>
                <button className="btn" onClick={() => preset(k, 'flat')}>Flat</button>
                <button className="btn" onClick={() => preset(k, 'rising')}>Rising</button>
                <button className="btn" onClick={() => preset(k, 'falling')}>Falling</button>
                <button className="btn" onClick={() => preset(k, 'spike')}>Spike</button>
              </div>
            ))}

            <RateChart horizon={horizon} series={view} derived={derived} knots={knots}
              onChange={setPoint} markers={markers} />
            <p className="hint">
              Drag a dot to reshape that path; years between control points are filled in by straight lines, and
              the dashed series updates with it. Tab to a dot and use arrow keys, shift for larger steps. Drags
              stop where the derived series would leave the chart.
            </p>
          </div>

          <div className="stats">
            <div className="stat"><div className="l">{anyPriced ? 'Cost basis' : 'Value today (model)'}</div>
              <div className="v mono">{fmtMoney(sim.costBasis)}</div>
              {anyPriced ? (
                <div className="sub2">model price today {fmtMoney(sim.modelInitial)}
                  {Math.abs(sim.entryMark) > 1 && (
                    <span className={sim.entryMark >= 0 ? 'pos' : 'neg'}> ({sim.entryMark >= 0 ? '+' : ''}{fmtMoney(sim.entryMark)})</span>
                  )}
                </div>
              ) : (
                <div className="sub2">no purchase prices entered — returns are measured off the model's own price</div>
              )}</div>
            <div className="stat"><div className="l">Nominal value, Y{horizon}</div><div className="v mono">{fmtMoney(sim.nominalValue[last])}</div></div>
            <div className="stat"><div className="l">Real value, Y{horizon}</div><div className={`v mono ${sim.realValue[last] >= sim.initial ? 'pos' : 'neg'}`}>{fmtMoney(sim.realValue[last])}</div></div>
            <div className="stat"><div className="l">Real annualized</div><div className={`v mono ${sim.realAnn[last] >= 0 ? 'pos' : 'neg'}`}>{fmtPct(sim.realAnn[last])}</div></div>
          </div>

          <div className="panel">
            <h2>Portfolio value</h2>
            <p className="sub">Mark-to-market value of all holdings plus reinvested coupons, through to the final maturity.</p>
            <ValueChart sim={sim} horizon={horizon} markers={markers} />
          </div>

          <div className="panel">
            <h2>Holding values by year</h2>
            <p className="sub">Nominal price of each position with its discount yield. A position drops to zero the year it matures and its proceeds move into cash.</p>
            <div className="scroll">
              <table className="mono">
                <thead><tr><th>Year</th>{pricedBonds.map((b) => <th key={b.id}>{b.name}</th>)}<th>Cash</th></tr></thead>
                <tbody>
                  {sim.years.map((t) => (
                    <tr key={t} className={pricedBonds.every((b) => t >= b.maturity) ? 'matured' : ''}>
                      <td>Y{t}</td>
                      {pricedBonds.length === 0 && (
              <div className="empty">
                No holdings yet. Add one and enter a CUSIP to pull its terms from Treasury, or type the coupon and
                maturity in by hand.
              </div>
            )}
            {pricedBonds.map((b, i) => (
                        <td key={b.id}>
                          {t >= b.maturity ? '—' : <>{fmtMoney(sim.pricePaths[i][t])}
                            <span style={{ color: '#6C727E', fontSize: 11 }}> @{sim.yieldPaths[i][t].toFixed(2)}%</span></>}
                        </td>
                      ))}
                      <td>{fmtMoney(sim.cashPath[t])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel">
            <h2>Portfolio year by year</h2>
            <p className="sub">Real values are deflated to year-0 purchasing power. The derived column is marked.</p>
            <div className="scroll">
              <table className="mono">
                <thead><tr>
                  <th>Year</th>
                  <th>Nominal{derived === 'nominal' && <span className="derivedtag"> ·d</span>}</th>
                  <th>Inflation{derived === 'inflation' && <span className="derivedtag"> ·d</span>}</th>
                  <th>Real{derived === 'real' && <span className="derivedtag"> ·d</span>}</th>
                  <th>Price level</th><th>Nominal value</th><th>Real value</th><th>Real total</th><th>Real ann.</th>
                </tr></thead>
                <tbody>
                  {sim.years.map((t) => (
                    <tr key={t}>
                      <td>Y{t}</td>
                      <td>{view.nominal[t].toFixed(2)}%</td>
                      <td>{view.inflation[t].toFixed(2)}%</td>
                      <td className={view.real[t] >= 0 ? 'pos' : 'neg'}>{view.real[t].toFixed(2)}%</td>
                      <td>{sim.cpi[t].toFixed(3)}</td>
                      <td>{fmtMoney(sim.nominalValue[t])}</td>
                      <td>{fmtMoney(sim.realValue[t])}</td>
                      <td className={sim.realTotal[t] >= 0 ? 'pos' : 'neg'}>{fmtPct(sim.realTotal[t])}</td>
                      <td className={sim.realAnn[t] >= 0 ? 'pos' : 'neg'}>{t === 0 ? '—' : fmtPct(sim.realAnn[t])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div>
          <div className="panel">
            <h2>Horizon</h2>
            <p className="sub">How far the charts and tables run.</p>
            <label className="checkline">
              <input type="checkbox" checked={autoHorizon} onChange={(e) => setAutoHorizon(e.target.checked)} />
              <span>Run to the longest holding <span className="muted">({longest} {longest === 1 ? 'year' : 'years'})</span></span>
            </label>
            <input className="input mono" type="number" min={1} max={MAX_HORIZON}
              value={autoHorizon ? horizon : manualHorizon} disabled={autoHorizon}
              onChange={(e) => setManualHorizon(Math.max(1, Math.min(MAX_HORIZON, parseInt(e.target.value) || 1)))} />
            {truncated.length > 0 && (
              <div className="note warn"><AlertTriangle size={13} style={{ flex: 'none', marginTop: 1 }} />
                <span>{truncated.length} {truncated.length === 1 ? 'holding matures' : 'holdings mature'} after
                  year {horizon}, so {truncated.length === 1 ? 'it is' : 'they are'} still carried at a
                  mark-to-market price at the end rather than paid off.</span></div>
            )}

            <p className="sub" style={{ margin: '14px 0 6px' }}>Control points on the rate paths</p>
            <div className="seg">
              {[['auto', `Auto (${autoStep(horizon)}y)`], [1, 'Every year'], [2, '2 years'], [5, '5 years']].map(([v, l]) => (
                <button key={String(v)} className={stepMode === v ? 'on' : ''} onClick={() => setStepMode(v)}>{l}</button>
              ))}
            </div>
            <div className="note info"><span>
              {knots.length} draggable points per path. Years in between are straight-line interpolated, so fewer
              points means smoother paths and less dragging.
            </span></div>
          </div>

          <div className="panel">
            <h2>Data sources</h2>
            <p className="sub">
              Every request runs in your browser, so each host decides whether to allow it. A failure here is
              almost always the host declining a cross-origin request, not an outage.
            </p>
            {[['cache', 'this site — data baked in at build'],
              ['rates', 'home.treasury.gov — yield curves'],
              ['bls', 'api.bls.gov — CPI-U'],
              ['td', 'treasurydirect.gov — CUSIP'],
              ['fd', 'fiscaldata.treasury.gov — auctions']].map(([k, label]) => {
              const st = probes[k];
              return (
                <div className="srcrow" key={k}>
                  <span className={!st ? 'dotwait' : st.pending ? 'dotwait' : st.ok ? 'dotok' : 'dotbad'} />
                  <span className="nm">{label}</span>
                  <span className="dt" title={st && st.detail ? st.detail : ''}>
                    {!st ? 'not tested' : st.pending ? 'testing…' : st.detail}
                  </span>
                </div>
              );
            })}
            <button className="btn btn-full" style={{ marginTop: 10 }} onClick={probeAll}>
              <Search size={13} /> Test all sources
            </button>

            <p className="sub" style={{ margin: '14px 0 6px' }}>CORS proxy (optional)</p>
            <input className="input mono" placeholder="https://your-worker.dev/?u={url}"
              value={proxy} onChange={(e) => { setProxy(e.target.value); setProxyTemplate(e.target.value); }} />
            <div className="note info"><span>
              If the hosts above refuse, route through a proxy you control. The template must contain
              <code> {'{url}'} </code>, which is replaced with the encoded target. Saved in this browser only.
            </span></div>
          </div>

          <div className="panel">
            <h2>Market curve</h2>
            <p className="sub">Seeds all three paths from the Treasury par yield curve and the TIPS real yield curve. Inflation comes out as the breakeven between them.</p>
            <div className="seg" style={{ marginBottom: 9 }}>
              <button className={curveMode === 'forward' ? 'on' : ''}
                onClick={() => { setCurveMode('forward'); seedFromCurve(curve, 'forward'); }}>Implied forwards</button>
              <button className={curveMode === 'par' ? 'on' : ''}
                onClick={() => { setCurveMode('par'); seedFromCurve(curve, 'par'); }}>Par curve as-is</button>
            </div>
            <div className="cusip-row">
              <button className="btn" style={{ flex: 1, justifyContent: 'center' }}
                onClick={() => seedFromCurve()}><RotateCcw size={13} /> Re-seed paths</button>
              <button className="btn" onClick={loadCurve} disabled={curveStatus === 'loading'}>
                {curveStatus === 'loading' ? <Loader2 size={13} className="spin" /> : <Search size={13} />} Update
              </button>
            </div>
            <div className="derived-box">
              <div className="row"><span className="k">As of</span>
                <span className="v">{curve.asOf}
                  {(() => {
                    const age = daysSince(curve.asOf);
                    if (age === null) return null;
                    return <span className={age > 30 ? 'neg' : 'dim'}> &middot; {age}d old</span>;
                  })()}
                </span></div>
              <div className="row"><span className="k">10y nominal / real</span>
                <span className="v">{(curve.nominal.find((a) => a[0] === 10)?.[1] ?? '—')}% / {(curve.real.find((a) => a[0] === 10)?.[1] ?? '—')}%</span></div>
              <div className="row"><span className="k">30y nominal / real</span>
                <span className="v">{(curve.nominal.find((a) => a[0] === 30)?.[1] ?? '—')}% / {(curve.real.find((a) => a[0] === 30)?.[1] ?? '—')}%</span></div>
            </div>
            {curveNote && <div className={`note ${curveStatus === 'error' ? 'bad' : 'info'}`}>
              <AlertTriangle size={13} style={{ flex: 'none', marginTop: 1 }} /><span>{curveNote}</span></div>}
            {curve.source === 'built-in' && (daysSince(curve.asOf) || 0) > 30 && (
              <div className="note warn"><AlertTriangle size={13} style={{ flex: 'none', marginTop: 1 }} />
                <span>These are stored levels from {curve.asOf}, {daysSince(curve.asOf)} days old, because no live
                  fetch has succeeded. Rates will have moved. Drag the paths to set them by hand if the fetch keeps
                  failing.</span></div>
            )}
          </div>

          <div className="panel">
            <h2>CPI-U series</h2>
            <p className="sub">
              One series covers every date. Treasury fixes which months apply — the reference CPI for a day in
              month M interpolates the prints from M&#8722;3 and M&#8722;2 — so the months below are dictated by the
              calendar and by each bond's dated date, not chosen.
            </p>
            <button className="btn btn-full" onClick={loadCpi} disabled={cpiStatus === 'loading'}>
              {cpiStatus === 'loading' ? <Loader2 size={13} className="spin" /> : <Search size={13} />}
              Fetch from BLS
            </button>

            {neededMonths.length > 0 && (
              <div className="months">
                {neededMonths.map((k) => (
                  <div className="f" key={k}>
                    <span>{monthLabel(k)}</span>
                    <input className="input mono" type="number" step="0.001" placeholder="—"
                      value={Number.isFinite(cpi[k]) ? cpi[k] : ''}
                      onChange={(e) => setCpi((prev) => {
                        const next = { ...prev };
                        if (e.target.value === '') delete next[k]; else next[k] = parseFloat(e.target.value);
                        return next;
                      })} />
                  </div>
                ))}
              </div>
            )}

            {refCpiToday ? (
              <div className="derived-box"><div className="row">
                <span className="k">Reference CPI today</span>
                <span className="v big">{refCpiToday.toFixed(5)}</span></div></div>
            ) : (
              <div className="note info"><span>
                Today's reference CPI needs {monthLabel(cpiMonthsFor(today).earlier)} and{' '}
                {monthLabel(cpiMonthsFor(today).later)}. A month is published about two weeks after it ends, so a
                very recent month may not exist yet.
              </span></div>
            )}
            {cpiNote && <div className={`note ${cpiStatus === 'error' ? 'bad' : 'info'}`}>
              <AlertTriangle size={13} style={{ flex: 'none', marginTop: 1 }} /><span>{cpiNote}</span></div>}
            <div className="note info"><span>CPI-U (NSA), All Items, US City Average — BLS series CUUR0000SA0.</span></div>
          </div>

          <div className="panel">
            <h2>Holdings</h2>
            <p className="sub">Search tries TreasuryDirect first, then Fiscal Data, then a web search for non-Treasury paper.</p>
            {stuckTips.length > 0 && (
              <div className="banner"><AlertTriangle size={14} style={{ flex: 'none', marginTop: 1 }} />
                <span>{stuckTips.length === 1 ? 'A TIPS holding has' : `${stuckTips.length} TIPS holdings have`} an
                  index ratio of 1.00, so accrued inflation is missing and the value is understated. Either fill in
                  both CPI-U months plus the bond's Ref CPI on dated date, or type the index ratio in
                  directly.</span></div>
            )}
            {pricedBonds.length === 0 && (
              <div className="empty">
                No holdings yet. Add one and enter a CUSIP to pull its terms from Treasury, or type the coupon and
                maturity in by hand.
              </div>
            )}
            {pricedBonds.map((b, i) => (
              <div className={`bond ${b.type === 'tips' ? 'tips' : ''}`} key={b.id}>
                <div className="bond-head">
                  <span className="swatch" style={{ background: BOND_COLORS[i % BOND_COLORS.length] }} />
                  <input className="bond-name" value={b.name} onChange={(e) => edit(b.id, 'name', e.target.value)} />
                  {b.type === 'tips' && <span className="chip">TIPS</span>}
                  {badge(b)}
                  <button className="icon-btn" onClick={() => removeBond(b.id)} aria-label="Remove holding"><Trash2 size={14} /></button>
                </div>
                <div className="toggle">
                  <button className={b.type === 'nominal' ? 'on nom' : ''} onClick={() => edit(b.id, 'type', 'nominal')}>Nominal</button>
                  <button className={b.type === 'tips' ? 'on' : ''} onClick={() => edit(b.id, 'type', 'tips')}>
                    <Shield size={12} /> Inflation-linked</button>
                </div>
                <div className="seg" style={{ marginBottom: 9 }}>
                  {[['none', 'Whole security'], ['principal', 'Principal STRIP'], ['interest', 'Interest STRIP']]
                    .map(([v, label]) => (
                      <button key={v} className={(b.strip || 'none') === v ? 'on' : ''}
                        onClick={() => setStrip(b.id, v)}>{label}</button>
                    ))}
                </div>
                {b.strip && b.strip !== 'none' && (
                  <div className="note info"><span>
                    Zero coupon: one payment at maturity, so the coupon is fixed at 0.
                    {b.strip === 'interest'
                      ? ' An interest component has no deflation floor, so a falling price level can take it below par.'
                      : ' A principal component keeps the floor at original par.'}
                  </span></div>
                )}

                <div className="cusip-row">
                  <input className="input mono" placeholder="CUSIP" maxLength={9} value={b.cusip}
                    onChange={(e) => edit(b.id, 'cusip', e.target.value.toUpperCase())}
                    onKeyDown={(e) => e.key === 'Enter' && lookup(b.id)} />
                  <button className="btn" onClick={() => lookup(b.id)} disabled={b.status === 'loading' || !b.cusip.trim()}>
                    {b.status === 'loading' ? <Loader2 size={13} className="spin" /> : <Search size={13} />}
                    {b.status === 'loading' ? 'Looking up' : 'Search'}
                  </button>
                </div>
                <div className="g2">
                  <div className="f"><span>{b.type === 'tips' ? 'Original par ($)' : 'Face value ($)'}</span>
                    <input className="input mono" type="number" value={b.faceValue}
                      onChange={(e) => edit(b.id, 'faceValue', parseFloat(e.target.value) || 0)} /></div>
                  <div className="f"><span>{b.strip && b.strip !== 'none' ? 'Coupon (zero)' : b.type === 'tips' ? 'Real coupon (%)' : 'Coupon (%)'}</span>
                    <input className={`input mono${b.strip && b.strip !== 'none' ? ' ro' : ''}`}
                      type="number" step="0.125" readOnly={!!b.strip && b.strip !== 'none'} value={b.coupon}
                      onChange={(e) => edit(b.id, 'coupon', parseFloat(e.target.value) || 0)} /></div>
                  <div className="f"><span>Years to maturity</span>
                    <input className="input mono" type="number" min={1} max={MAX_HORIZON} value={b.maturity}
                      onChange={(e) => edit(b.id, 'maturity', Math.max(1, Math.min(MAX_HORIZON, parseInt(e.target.value) || 1)))} /></div>
                  {b.type === 'tips' ? (
                    <div className="f"><span>Index ratio</span>
                      <input className="input mono" type="number" step="0.00001"
                        placeholder={b.indexRatio.toFixed(5)}
                        value={Number.isFinite(b.indexRatioOverride) ? b.indexRatioOverride : ''}
                        onChange={(e) => patch(b.id, { indexRatioOverride:
                          e.target.value === '' ? null : parseFloat(e.target.value) })} /></div>
                  ) : (
                    <div className="f"><span>Credit spread (%)</span>
                      <input className="input mono" type="number" step="0.05" value={b.spread}
                        onChange={(e) => edit(b.id, 'spread', parseFloat(e.target.value) || 0)} /></div>
                  )}
                </div>
                {b.type === 'tips' && (() => {
                  const seriesRef = refCpiFor(parseDate(b.datedDate), cpi);
                  const datedRef = Number.isFinite(b.refCpiDated) ? b.refCpiDated : seriesRef;
                  const derivedRatio = datedRef && refCpiToday ? refCpiToday / datedRef : null;
                  const overridden = Number.isFinite(b.indexRatioOverride);
                  const w = parseDate(b.datedDate) ? cpiMonthsFor(parseDate(b.datedDate)) : null;
                  return (
                    <div className="paid">
                      <div className="g2">
                        <div className="f"><span>Dated date</span>
                          <input className="input mono" type="date" value={b.datedDate || ''}
                            onChange={(e) => patch(b.id, { datedDate: e.target.value })} /></div>
                        <div className="f"><span>Ref CPI on dated date</span>
                          <input className="input mono" type="number" step="0.00001"
                            placeholder={seriesRef ? seriesRef.toFixed(5) : 'from CPI series'}
                            value={Number.isFinite(b.refCpiDated) ? b.refCpiDated : ''}
                            onChange={(e) => patch(b.id, { refCpiDated:
                              e.target.value === '' ? null : parseFloat(e.target.value) })} /></div>
                      </div>
                      <div className="paidnote">
                        {overridden
                          ? <>Index ratio entered directly. Clear it to return to the CPI calculation.</>
                          : derivedRatio
                            ? <>Index ratio {derivedRatio.toFixed(5)} = {refCpiToday.toFixed(5)} &divide; {datedRef.toFixed(5)}
                                {!Number.isFinite(b.refCpiDated) && w && <> (dated-date CPI from {monthLabel(w.earlier)} and {monthLabel(w.later)})</>}</>
                            : !b.datedDate
                              ? <>Index ratio stuck at 1.00 — set the dated date and the series supplies the rest.</>
                              : !refCpiToday
                                ? <>Index ratio stuck at 1.00 — today's reference CPI is missing from the series.</>
                                : w
                                  ? <>Index ratio stuck at 1.00 — the series is missing {monthLabel(w.earlier)} or {monthLabel(w.later)},
                                      which this dated date needs. Add them in the CPI-U panel, or type the Ref CPI or index ratio in directly.</>
                                  : null}
                      </div>
                    </div>
                  );
                })()}

                {(() => {
                  const modelPrice = sim.pricePaths[i] ? sim.pricePaths[i][0] : 0;
                  const per100 = b.faceValue > 0 ? (100 * (Number.isFinite(b.pricePaid) ? b.pricePaid : modelPrice)) / b.faceValue : 0;
                  const auctionRaw = b.facts?.lastAuctionPrice;
                  const auctionRatio = b.type === 'tips' ? (b.facts?.indexRatioOnIssue || 1) : 1;
                  const auctionCost = Number.isFinite(auctionRaw) ? (auctionRaw / 100) * b.faceValue * auctionRatio : null;
                  const auto = !Number.isFinite(b.pricePaid);
                  return (
                    <div className="paid">
                      <div className="f"><span>Price paid ($ total)</span>
                        <div className="cusip-row" style={{ marginBottom: 0 }}>
                          <input className="input mono" type="number" step="0.01"
                            placeholder={modelPrice.toFixed(2)}
                            value={auto ? '' : b.pricePaid}
                            onChange={(e) => patch(b.id, {
                              pricePaid: e.target.value === '' ? null : parseFloat(e.target.value),
                              priceSource: e.target.value === '' ? null : 'entered' })} />
                          {!auto && (
                            <button className="btn" title="Revert to the model's price"
                              onClick={() => patch(b.id, { pricePaid: null, priceSource: null })}><RotateCcw size={13} /></button>
                          )}
                        </div>
                      </div>
                      <div className="paidnote">
                        {auto
                          ? <>Using the model's price today, {fmtMoney(modelPrice)} — it moves as you drag the rate paths.</>
                          : <>{per100.toFixed(3)} per 100. Model price today {fmtMoney(modelPrice)}.</>}
                        {auctionCost != null && (
                          <> <button className="linkbtn"
                            onClick={() => patch(b.id, { pricePaid: Math.round(auctionCost * 100) / 100, priceSource: 'auction' })}>
                            Prefill auction clearing price ({fmtMoney(auctionCost)})
                          </button></>
                        )}
                      </div>
                      {b.priceSource === 'auction' && (
                        <div className="note warn"><AlertTriangle size={13} style={{ flex: 'none', marginTop: 1 }} />
                          <span>This is the price the security cleared at auction, not what you paid. Replace it
                            with the settlement total from your confirmation.</span></div>
                      )}
                    </div>
                  );
                })()}

                {b.facts && (
                  <div className="facts">
                    {b.facts.securityTerm && <div><span className="k">Term</span><span className="v">{b.facts.securityTerm}</span></div>}
                    {b.facts.maturityDate && <div><span className="k">Matures</span><span className="v">{b.facts.maturityDate}</span></div>}
                    {b.facts.datedDate && <div><span className="k">Dated</span><span className="v">{b.facts.datedDate}</span></div>}
                    {b.facts.refCpiDated && <div><span className="k">Ref CPI on dated date</span><span className="v">{b.facts.refCpiDated}</span></div>}
                    {b.facts.indexRatioOnIssue && <div><span className="k">Index ratio at issue</span><span className="v">{b.facts.indexRatioOnIssue}</span></div>}
                    {b.facts.paymentFrequency && <div><span className="k">Pays</span><span className="v">{b.facts.paymentFrequency}</span></div>}
                    {b.facts.lastAuctionYield != null && <div><span className="k">Last auction yield</span><span className="v">{b.facts.lastAuctionYield}%</span></div>}
                    {b.facts.lastAuctionPrice != null && <div><span className="k">Last auction price</span><span className="v">{b.facts.lastAuctionPrice}</span></div>}
                  </div>
                )}
                {(b.source === 'treasurydirect' || b.source === 'fiscaldata' || b.source === 'sitecache') && (
                  <div className="note info"><Landmark size={13} style={{ flex: 'none', marginTop: 1 }} />
                    <span>Official Treasury record. Coupons are annualized here; the security pays semiannually.</span></div>
                )}
                {b.source === 'websearch' && (
                  <div className="note warn"><AlertTriangle size={13} style={{ flex: 'none', marginTop: 1 }} />
                    <span>From a web search, not an authoritative feed. Check against your statement. {b.note}</span></div>
                )}
                {(b.status === 'notfound' || b.status === 'error') && (
                  <div className="note bad"><AlertTriangle size={13} style={{ flex: 'none', marginTop: 1 }} /><span>{b.note}</span></div>
                )}
                {b.status === 'loading' && b.note && <div className="note info"><span>{b.note}</span></div>}
              </div>
            ))}
            <button className="btn btn-full" onClick={addBond}><Plus size={14} /> Add holding</button>
          </div>

          <div className="panel">
            <h2>Curve versus path</h2>
            <p className="fine">
              A yield curve describes today's market: the 4.78% ten-year is the yield on a bond maturing in ten
              years, not a forecast of the rate in year ten. The app's paths are the rate prevailing in each future
              year, so the two need converting. Implied forwards does that properly — bootstrapping discount
              factors from the par yields and reading off the one-year rate the market implies for each year. The
              difference is large at the long end: a 5.25% thirty-year par yield implies a forward short rate
              near 7%.
            </p>
            <p className="fine">
              Par curve as-is skips that step and uses each tenor's yield as the rate for that year. It is easier
              to reconcile against a quote sheet but it is not a coherent forward path, and it will understate
              the back end.
            </p>
            <p className="fine">
              Either way, year-0 prices will not exactly match market prices, because the model discounts every
              bond at a single rate per year rather than along a full curve. A ten-year and a thirty-year bond
              cannot both be priced correctly off one number. Some of the gap in the cost basis card is that
              approximation rather than anything wrong with your inputs.
            </p>
            <p className="fine">
              Treasury publishes real yields only from five years out, so shorter real rates are held flat from
              the five-year point. Near-dated breakeven inflation is therefore the least trustworthy part of the
              seeded paths.
            </p>
          </div>

          <div className="panel">
            <h2>Price paid and cost basis</h2>
            <p className="fine">
              Leave the price blank and each bond is valued at the model's own year-0 price, which moves as you
              drag the rate paths. Enter a price and it becomes fixed cost basis, and every return figure is
              measured against it.
            </p>
            <p className="fine">
              The gap under Cost basis is worth watching. If the model prices your holdings well above what you
              paid, that is not free money — it means the rate paths you drew imply lower yields than the market
              charged you at purchase. Dragging the year-0 rates until that gap closes calibrates your starting
              assumptions to prices you actually saw.
            </p>
            <p className="fine">
              The auction-price shortcut uses the clearing price from the Treasury record, which is the auction
              date rather than your trade date. For TIPS it multiplies the unadjusted price by the index ratio at
              issue, so a reopening bought later will differ. Treat it as a starting point and overwrite it with
              the settlement total from your confirmation, which also includes accrued interest that this model
              ignores.
            </p>
          </div>

          <div className="panel">
            <h2>Reading a full-life projection</h2>
            <p className="fine">
              Once the horizon covers every maturity, the portfolio ends as pure cash: each bond pays its principal,
              the position drops out, and proceeds compound at the nominal rate for whatever years remain. The final
              real value is therefore a genuine hold-to-maturity outcome rather than a mark at an arbitrary cutoff.
            </p>
            <p className="fine">
              That also means the reinvestment assumption does much more work over 30 years than over 10. Everything
              a bond pays before its maturity sits in cash earning the nominal path you drew, so a long projection is
              as much a bet on reinvestment rates as on the bonds themselves.
            </p>
          </div>

          <div className="panel">
            <h2>Model assumptions</h2>
            <p className="fine">
              Coupons are annual though Treasuries pay semiannually. Bonds are repriced each year off a flat curve
              rather than a full term structure. TIPS discount at the real path and index to the inflation path;
              nominal bonds discount at the nominal path. Principal is floored at original par at maturity, but the
              floor's option value is not in the interim marks. Defaults, calls, accrued interest, and taxes are
              not modeled.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
