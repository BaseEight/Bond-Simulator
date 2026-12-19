// Shared by the browser bundle and the CI fetch script, so the site and the
// data cache can never parse Treasury's files differently.

export const ORIGINS = {
  rates: 'https://home.treasury.gov',
  td: 'https://www.treasurydirect.gov',
  fd: 'https://api.fiscaldata.treasury.gov',
  bls: 'https://api.bls.gov',
};

export const RATES_CSV = (kind, year) =>
  `${ORIGINS.rates}/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all`
  + `?type=${kind}&field_tdr_date_value=${year}&page&_format=csv`;

// Latest dated row of a Treasury rates CSV -> [[tenor in years, yield], ...]
export function parseRatesCsv(text) {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) throw new Error('empty CSV');
  const cells = (l) => l.split(',').map((c) => c.replace(/^"|"$/g, '').trim());
  const head = cells(lines[0]);
  let best = null, bestDate = null;
  for (const line of lines.slice(1)) {
    const row = cells(line);
    const d = new Date(row[0]);
    if (Number.isNaN(d.getTime())) continue;
    if (!bestDate || d > bestDate) { bestDate = d; best = row; }
  }
  if (!best) throw new Error('no dated rows');
  const anchors = [];
  head.forEach((h, i) => {
    const m = h.match(/^(\d+)\s*(MO|YR)/i);
    const v = parseFloat(best[i]);
    if (!m || !Number.isFinite(v)) return;
    const years = /mo/i.test(m[2]) ? parseInt(m[1], 10) / 12 : parseInt(m[1], 10);
    if (years >= 1) anchors.push([years, v]);
  });
  if (anchors.length < 2) throw new Error('no usable tenors');
  return { asOf: bestDate.toISOString().slice(0, 10), anchors };
}

// BLS public API v2 with no registration key: capped at 25 requests a day.
export const BLS_URL = (a, b) =>
  `${ORIGINS.bls}/publicAPI/v2/timeseries/data/CUUR0000SA0?startyear=${a}&endyear=${b}`;

export function parseBls(data) {
  if (data.status && data.status !== 'REQUEST_SUCCEEDED') {
    throw new Error((data.message && data.message[0]) || data.status);
  }
  const rows = (((data.Results || {}).series || [])[0] || {}).data || [];
  const out = {};
  for (const r of rows) {
    const m = /^M(\d{2})$/.exec(r.period);   // M13 is the annual average, skip it
    const v = parseFloat(r.value);
    if (m && m[1] !== '13' && Number.isFinite(v)) out[`${r.year}-${m[1]}`] = v;
  }
  if (!Object.keys(out).length) throw new Error('no monthly observations returned');
  return out;
}
