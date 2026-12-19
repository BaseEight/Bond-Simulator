// The real-world case: Treasury refuses the browser, but the build already
// baked its data into the site, so the page should never need Treasury.
import { JSDOM } from 'jsdom';
import { pathToFileURL } from 'node:url';
const BUNDLE = pathToFileURL(new URL('../app.js', import.meta.url).pathname).href;

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>',
  { url: 'https://baseeight.github.io/Bond-Simulator/', pretendToBeVisual: true });
for (const k of ['window','document','HTMLElement','Element','Node','SVGElement','localStorage',
  'getComputedStyle','requestAnimationFrame','cancelAnimationFrame','MutationObserver','DOMParser','Event','CustomEvent'])
  try { globalThis[k] = dom.window[k]; } catch { Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true }); }

const CURVE = JSON.stringify({ asOf: '2026-12-17', source: 'Treasury daily rate CSVs',
  fetchedAt: new Date().toISOString(),
  nominal: [[1,4.44],[2,4.81],[5,4.90],[10,4.98],[30,5.44]], real: [[5,2.31],[10,2.55],[30,3.01]] });
const CPI = JSON.stringify({ fetchedAt: new Date().toISOString(),
  months: { '2026-09': 326.401, '2026-10': 327.112, '2025-11': 317.905, '2025-12': 318.220 } });

const SECS = JSON.stringify({ fetchedAt: new Date().toISOString(), count: 2, securities: {
  '912810US5': { cusip:'912810US5', isTips:true, securityType:'TIPS', securityTerm:'30-Year',
    interestRate:'2.375', maturityDate:'2056-02-15', datedDate:'2026-02-15',
    refCpiOnDatedDate:'324.08800', indexRatioOnIssueDate:'0.99991',
    interestPaymentFrequency:'Semi-Annual', auctionDate:'2026-08-20', highYield:'0.029730', pricePer100:'88.317' },
  '91282CNL8': { cusip:'91282CNL8', isTips:false, securityType:'Note', securityTerm:'10-Year',
    interestRate:'4.750', maturityDate:'2036-11-15', datedDate:'2026-11-15',
    refCpiOnDatedDate:'', indexRatioOnIssueDate:'',
    interestPaymentFrequency:'Semi-Annual', auctionDate:'2026-11-12', highYield:'0.04812', pricePer100:'99.48' } } });

let treasuryHits = 0, cacheHits = 0;
globalThis.fetch = async (u) => {
  u = String(u);
  if (u.includes('/Bond-Simulator/data/')) {
    cacheHits++;
    const body = u.includes('cpi.json') ? CPI : u.includes('curve.json') ? CURVE : SECS;
    return { ok: true, status: 200, text: async () => body };
  }
  treasuryHits++;                       // what a real browser would be refused
  throw new TypeError('Failed to fetch');
};

const errs = []; const oe = console.error; console.error = (...a) => errs.push(a.join(' ').slice(0,200));
await import(BUNDLE);
await new Promise(r => setTimeout(r, 1000));
console.error = oe;

const txt = dom.window.document.getElementById('root').innerHTML.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ');
console.log('cache requests:', cacheHits, '| cross-origin attempts:', treasuryHits);
console.log('react errors  :', errs.length ? errs.slice(0,2) : 'none');
const m = txt.match(/10y nominal \/ real [\d.]+% \/ [\d.]+%/);
console.log('curve read    :', m ? m[0] : '(none)');
const r = txt.match(/Reference CPI today [\d.]+/);
console.log('reference CPI :', r ? r[0] : '(none)');

let failed = 0;
console.log('\nchecks');
for (const [l, ok] of [
  ['served from the site cache',   cacheHits >= 2],
  ['no Treasury call needed',      treasuryHits === 0],
  ['curve values applied',         txt.includes('4.98') && txt.includes('3.01')],
  ['as-of from cache',             txt.includes('2026-12-17')],
  ['CPI series applied',           !!r],
  ['no stale-curve warning',       !txt.includes('stored levels')],
  ['no NaN',                       !txt.includes('NaN')],
  ['no react errors',              errs.length === 0],
]) { if (!ok) failed++; console.log(` ${ok?'PASS':'FAIL'}  ${l}`); }
if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
