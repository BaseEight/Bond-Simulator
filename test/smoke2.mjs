import { JSDOM } from 'jsdom';
import { pathToFileURL } from 'node:url';

// Resolve the bundle relative to this file so it runs anywhere, CI included.
const BUNDLE = pathToFileURL(new URL('../app.js', import.meta.url).pathname).href;
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>',
  { url: 'https://example.github.io/bonds/', pretendToBeVisual: true });
const g = dom.window;
for (const k of ['window','document','HTMLElement','Element','Node','SVGElement','localStorage',
                 'getComputedStyle','requestAnimationFrame','cancelAnimationFrame','MutationObserver',
                 'DOMParser','Event','CustomEvent'])
  try { globalThis[k] = g[k]; } catch { Object.defineProperty(globalThis, k, { value: g[k], configurable: true }); }

const NOM = `"Date","1 Mo","3 Mo","1 Yr","2 Yr","3 Yr","5 Yr","7 Yr","10 Yr","20 Yr","30 Yr"
12/17/2026,3.95,4.02,4.44,4.81,4.86,4.90,4.94,4.98,5.30,5.44
12/16/2026,3.94,4.01,4.43,4.80,4.85,4.89,4.93,4.97,5.29,5.43`;
const REAL = `"Date","5 YR","7 YR","10 YR","20 YR","30 YR"
12/17/2026,2.31,2.42,2.55,2.88,3.01
12/16/2026,2.30,2.41,2.54,2.87,3.00`;
const BLS = JSON.stringify({ status:'REQUEST_SUCCEEDED', Results:{ series:[{ seriesID:'CUUR0000SA0', data:[
  {year:'2026',period:'M10',value:'327.112'},{year:'2026',period:'M09',value:'326.401'},
  {year:'2026',period:'M13',value:'325.000'},
  {year:'2025',period:'M12',value:'318.220'},{year:'2025',period:'M11',value:'317.905'}]}]}});

const seen = [];
globalThis.fetch = async (u) => {
  u = String(u); seen.push(u);
  const body = u.includes('real_yield') ? REAL : u.includes('bls.gov') ? BLS : NOM;
  return { ok: true, status: 200, text: async () => body };
};

const errs = []; const oe = console.error; console.error = (...a) => errs.push(a.join(' ').slice(0,200));
await import(BUNDLE);
await new Promise(r => setTimeout(r, 1200));
console.error = oe;

const html = g.document.getElementById('root').innerHTML;
const txt = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
console.log('react errors:', errs.length ? errs.slice(0,2) : 'none');
const show = (re) => { const m = txt.match(re); return m ? m[0] : '(not found)'; };
console.log('\nparsed from mocked responses');
console.log('  as-of          :', show(/As of \S+/));
console.log('  10y nom/real   :', show(/10y nominal \/ real [\d.]+% \/ [\d.]+%/));
console.log('  30y nom/real   :', show(/30y nominal \/ real [\d.]+% \/ [\d.]+%/));
console.log('  CPI note       :', show(/\d+ months of CPI-U, through [A-Za-z]+ \d{4}/));
console.log('  Reference CPI  :', show(/Reference CPI today [\d.]+/));
let failed = 0;
console.log('\nchecks');
for (const [l, ok] of [
  ['curve replaced built-in',  txt.includes('2026-12-17')],
  ['30y real parsed (3.01)',   txt.includes('3.01')],
  ['annual avg M13 excluded',  !txt.includes('325.000')],
  ['no stale warning now',     !txt.includes('days old') || !txt.includes('stored levels')],
  ['no NaN',                   !txt.includes('NaN')],
]) { if (!ok) failed++; console.log(` ${ok?'PASS':'FAIL'}  ${l}`); }
if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
