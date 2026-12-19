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

log(`\n${wrote}/3 files written`);
if (!wrote) { console.error('nothing fetched — leaving the site to fall back to live calls'); process.exit(0); }
