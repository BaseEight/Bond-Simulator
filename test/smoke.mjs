import { JSDOM } from 'jsdom';
import { pathToFileURL } from 'node:url';

// Resolve the bundle relative to this file so it runs anywhere, CI included.
const BUNDLE = pathToFileURL(new URL('../app.js', import.meta.url).pathname).href;
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>',
  { url: 'https://example.github.io/bonds/', pretendToBeVisual: true });
const g = dom.window;
for (const k of ['window','document','HTMLElement','Element','Node','SVGElement',
                 'localStorage','getComputedStyle','requestAnimationFrame','cancelAnimationFrame',
                 'MutationObserver','DOMParser','Event','CustomEvent'])
  try { globalThis[k] = g[k]; } catch { Object.defineProperty(globalThis, k, { value: g[k], configurable: true }); }
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const errors = [];
const origErr = console.error;
console.error = (...a) => { errors.push(a.join(' ').slice(0, 300)); };

// Every outbound call fails, which is the worst case on a static host.
let calls = [];
globalThis.fetch = async (u) => { calls.push(String(u).slice(0, 70)); throw new TypeError('Failed to fetch'); };

await import(BUNDLE);
await new Promise(r => setTimeout(r, 900));
console.error = origErr;

const html = g.document.getElementById('root').innerHTML;
console.log('rendered bytes:', html.length);
console.log('react errors :', errors.length ? errors.slice(0,3) : 'none');
console.log('fetches tried:', calls.length);
calls.slice(0,6).forEach(c => console.log('   ', c));
const has = (t) => html.includes(t);
let failed = 0;
console.log('\nsanity checks');
for (const [label, ok] of [
  ['renders the app shell',        has('Treasury real return simulator')],
  ['Data sources panel present',   has('Data sources')],
  ['CPI-U series panel present',   has('CPI-U series')],
  ['empty holdings state shown',   has('No holdings yet')],
  ['no seeded TIPS',              !has('912810US5')],
  ['stale-curve warning shown',    has('days old')],
  ['no NaN in output',            !has('NaN')],
  ['rate chart drew dots',         (html.match(/<circle/g)||[]).length > 10],
]) { if (!ok) failed++; console.log(` ${ok ? 'PASS' : 'FAIL'}  ${label}`); }
if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
