// Runs on the Actions runner, which is a server: no browser, no CORS. It
// writes the data the page needs into the published site, so the page can
// load it same-origin and never be blocked.
import { mkdir, writeFile } from 'node:fs/promises';
import { ORIGINS, RATES_CSV, BLS_URL, parseRatesCsv, parseBls } from '../src/data.js';

const OUT = new URL('../public/data/', import.meta.url);
const log = (...a) => console.log(...a);

async function get(url, kind = 'text') {
  const res = await fetch(url, { headers: { 'User-Agent': 'bond-simulator (github pages build)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return kind === 'json' ? res.json() : res.text();
}

// In early January the current year's file can be empty, so fall back a year.
async function curveFor(kind) {
  const y = new Date().getFullYear();
  let last;
  for (const yr of [y, y - 1]) {
    try { return parseRatesCsv(await get(RATES_CSV(kind, yr))); }
    catch (e) { last = e; }
  }
  throw last;
}

async function task(name, fn) {
  try { const v = await fn(); log(`  ok    ${name}`); return v; }
  catch (e) { log(`  FAIL  ${name}: ${e.message}`); return null; }
}

await mkdir(OUT, { recursive: true });
const fetchedAt = new Date().toISOString();
let wrote = 0;

log('yield curves');
const [nom, real] = await Promise.all([
  task('nominal par curve', () => curveFor('daily_treasury_yield_curve')),
  task('real (TIPS) curve', () => curveFor('daily_treasury_real_yield_curve')),
]);
if (nom && real) {
  await writeFile(new URL('curve.json', OUT), JSON.stringify(
    { asOf: nom.asOf, source: 'Treasury daily rate CSVs', fetchedAt,
      nominal: nom.anchors, real: real.anchors }, null, 2));
  log(`  -> curve.json  as of ${nom.asOf}, ${nom.anchors.length} nominal / ${real.anchors.length} real tenors`);
  wrote++;
}

log('CPI-U');
const cpi = await task('BLS CUUR0000SA0', async () => {
  const y = new Date().getFullYear();
  return parseBls(await get(BLS_URL(y - 2, y), 'json'));
});
if (cpi) {
  const months = Object.keys(cpi).sort();
  await writeFile(new URL('cpi.json', OUT), JSON.stringify({ fetchedAt, months: cpi }, null, 2));
  log(`  -> cpi.json    ${months.length} months, through ${months[months.length - 1]}`);
  wrote++;
}

// TreasuryDirect is blocked from browsers too, so every outstanding
// marketable Treasury goes into the site. Matured issues are dropped to keep
// the file small — they cannot be held.
log('Treasury securities');
const TYPES = ['TIPS', 'Note', 'Bond', 'Bill', 'FRN', 'CMB'];
const today = new Date().toISOString().slice(0, 10);

const pick = (...v) => v.find((x) => x !== undefined && x !== null && x !== '') || '';

const securities = {};
let scanned = 0;
for (const type of TYPES) {
  const rows = await task(`${type} list`, async () => {
    const r = await get(`${ORIGINS.td}/TA_WS/securities/search?type=${type}&format=json`, 'json');
    if (!Array.isArray(r)) throw new Error('unexpected shape');
    return r;
  });
  if (!rows) continue;
  scanned += rows.length;
  // Which list a row came from is authoritative. TreasuryDirect does not
  // reliably put "TIPS" in securityType, so inferring it from that field
  // flagged every TIPS as nominal — and a TIPS priced off the nominal curve
  // is wrong in the worst direction.
  const fromTipsList = type === 'TIPS';
  for (const r of rows) {
    const cusip = (r.cusip || '').toUpperCase();
    const maturity = (r.maturityDate || '').slice(0, 10);
    if (!cusip || !maturity || maturity < today) continue;   // outstanding only
    const prev = securities[cusip] || {};
    securities[cusip] = {
      cusip,
      isTips: fromTipsList || prev.isTips === true
        || /tips|inflation/i.test(r.securityType || '')
        || !!pick(r.refCpiOnDatedDate, prev.refCpiOnDatedDate),
      securityType: pick(r.securityType, prev.securityType),
      securityTerm: pick(r.securityTerm, prev.securityTerm),
      interestRate: pick(r.interestRate, prev.interestRate),
      maturityDate: maturity,
      datedDate: pick((r.datedDate || '').slice(0, 10), prev.datedDate),
      refCpiOnDatedDate: pick(r.refCpiOnDatedDate, prev.refCpiOnDatedDate),
      indexRatioOnIssueDate: pick(r.indexRatioOnIssueDate, prev.indexRatioOnIssueDate),
      interestPaymentFrequency: pick(r.interestPaymentFrequency, prev.interestPaymentFrequency),
      // keep the most recent auction's clearing figures
      auctionDate: pick((r.auctionDate || '').slice(0, 10), prev.auctionDate),
      highYield: pick(r.highYield, prev.highYield),
      pricePer100: pick(r.pricePer100, prev.pricePer100),
    };
  }
}

const list = Object.values(securities);
if (list.length) {
  await writeFile(new URL('securities.json', OUT), JSON.stringify(
    { fetchedAt, count: list.length, securities }, null, 0));
  const tipsCount = list.filter((x) => x.isTips).length;
  const types = [...new Set(list.map((x) => x.securityType || '(blank)'))].sort();
  log(`  -> securities.json  ${list.length} outstanding of ${scanned} scanned (${tipsCount} TIPS)`);
  log(`     securityType values seen: ${types.join(', ')}`);
  if (!tipsCount) log('     WARNING: no TIPS flagged — check the TIPS list fetch');
  wrote++;
}


// ---------------------------------------------------------------------------
// FINRA fixed income (optional)
//
// The Fixed Income Specific Terms (§2.3) permit redistribution to End Users
// for their non-commercial personal or professional use, provided FINRA is
// identified as owner and source, no fee is charged, and End Users do not
// redistribute further. This runs only when credentials are present.
//
// The exact dataset names under the fixedIncomeMarket group are not published
// anywhere I could read, so the first authenticated run lists them rather than
// guessing. Pick the one you want and set FINRA_DATASET.
// ---------------------------------------------------------------------------
const FINRA_ID = process.env.FINRA_CLIENT_ID;
const FINRA_SECRET = process.env.FINRA_CLIENT_SECRET;

if (FINRA_ID && FINRA_SECRET) {
  log('\nFINRA fixed income');
  await task('access token + dataset discovery', async () => {
    const basic = Buffer.from(`${FINRA_ID}:${FINRA_SECRET}`).toString('base64');
    const tokenRes = await fetch(
      'https://ews.fip.finra.org/fip/rest/ews/oauth2/access_token?grant_type=client_credentials',
      { method: 'POST', headers: { Authorization: `Basic ${basic}` } });
    if (!tokenRes.ok) throw new Error(`token HTTP ${tokenRes.status}`);
    const { access_token: token } = await tokenRes.json();
    if (!token) throw new Error('no access_token in the response');

    const auth = { Authorization: `Bearer ${token}`, Accept: 'application/json' };

    // Documented discovery endpoint: GET /datasets?group=... returns dataset
    // details, so the names need not be guessed.
    const metaRes = await fetch('https://api.finra.org/datasets?group=fixedincomemarket', { headers: auth });
    if (metaRes.ok) {
      const meta = await metaRes.json();
      const names = (Array.isArray(meta) ? meta : meta.datasets || [])
        .map((d) => d.datasetName || d.name).filter(Boolean);
      log(`     datasets in fixedincomemarket: ${names.length ? names.join(', ') : '(none listed)'}`);
    } else {
      log(`     /datasets HTTP ${metaRes.status}`);
    }

    const dataset = process.env.FINRA_DATASET;
    if (!dataset) return 'token ok; set FINRA_DATASET to pull a dataset';

    // Accept defaults to text/plain, so JSON must be asked for. limit defaults to 1000.
    const res = await fetch(
      `https://api.finra.org/data/group/fixedincomemarket/name/${dataset}?limit=${process.env.FINRA_LIMIT || 1000}`,
      { headers: auth });
    if (!res.ok) throw new Error(`${dataset} HTTP ${res.status}`);
    const rows = await res.json();
    await writeFile(new URL('finra.json', OUT), JSON.stringify(
      { fetchedAt, dataset, source: 'FINRA', attribution: 'Data provided by FINRA', rows }, null, 0));
    log(`  -> finra.json  ${Array.isArray(rows) ? rows.length : '?'} rows from ${dataset}`);
    return `${dataset} ok`;
  });
} else {
  // Report which variable is missing without ever printing a value.
  const state = (v) => (v ? `set (${v.length} chars)` : 'MISSING');
  log('\nFINRA fixed income: skipped');
  log(`     FINRA_CLIENT_ID     ${state(FINRA_ID)}`);
  log(`     FINRA_CLIENT_SECRET ${state(FINRA_SECRET)}`);
  log(`     FINRA_DATASET       ${process.env.FINRA_DATASET || '(unset — fine, discovery runs first)'}`);
  log('     If both read MISSING: the names must match exactly, they must be');
  log('     repository secrets (Settings > Secrets and variables > Actions >');
  log('     Secrets tab), not environment secrets or variables.');
}

log(`\n${wrote}/3 core files written`);
if (!wrote) console.error('nothing fetched — the site will fall back to live calls and manual entry');
