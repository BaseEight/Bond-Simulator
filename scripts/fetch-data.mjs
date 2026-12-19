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

// Every TIPS in one file, so the common CUSIP lookup needs no live call.
log('TIPS reference list');
const tips = await task('TreasuryDirect TIPS', async () => {
  const rows = await get(`${ORIGINS.td}/TA_WS/securities/search?type=TIPS&format=json`, 'json');
  if (!Array.isArray(rows)) throw new Error('unexpected shape');
  const by = new Map();
  for (const r of rows) {
    if (!r.cusip) continue;
    const prev = by.get(r.cusip) || {};
    by.set(r.cusip, {
      cusip: r.cusip,
      securityType: r.securityType || prev.securityType || 'TIPS',
      securityTerm: r.securityTerm || prev.securityTerm || '',
      interestRate: r.interestRate || prev.interestRate || '',
      maturityDate: r.maturityDate || prev.maturityDate || '',
      datedDate: r.datedDate || prev.datedDate || '',
      refCpiOnDatedDate: r.refCpiOnDatedDate || prev.refCpiOnDatedDate || '',
      indexRatioOnIssueDate: r.indexRatioOnIssueDate || prev.indexRatioOnIssueDate || '',
      interestPaymentFrequency: r.interestPaymentFrequency || prev.interestPaymentFrequency || '',
      auctionDate: r.auctionDate || prev.auctionDate || '',
      highYield: r.highYield || prev.highYield || '',
      pricePer100: r.pricePer100 || prev.pricePer100 || '',
    });
  }
  return [...by.values()];
});
if (tips) {
  await writeFile(new URL('tips.json', OUT), JSON.stringify({ fetchedAt, securities: tips }, null, 2));
  log(`  -> tips.json   ${tips.length} securities`);
  wrote++;
}

log(`\n${wrote}/3 files written`);
if (!wrote) { console.error('nothing fetched — leaving the site to fall back to live calls'); process.exit(0); }
