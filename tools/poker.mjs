// Runs on GitHub every 10 minutes (see .github/workflows/poker.yml).
// Copies the Poker Flat magnetometer readings from UAF into poker.json, because browsers may not read UAF's server directly.
// Writes log.txt beside it, saying what was tried.
import {mkdirSync, writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const OUT = process.argv[2] || 'out', H = 36e5, UA = {'user-agent': 'GPOE-Aurora (MIT student expedition; github.com/' + (process.env.GITHUB_REPOSITORY || 'local') + ')'};
const log = [], say = s => { log.push(s); console.log(s); };
const pad = n => String(n).padStart(2, '0');

async function get(url, ms = 60000) {
  try {
    const r = await fetch(url, {headers: UA, signal: AbortSignal.timeout(ms), redirect: 'follow'}), t = await r.text();
    say(`${r.status} ${t.length} bytes ${r.headers.get('content-type') || ''} ${url}`);
    return r.ok ? t : null;
  } catch (e) { say(`FAILED ${url}: ${e.cause?.code || e.cause?.message || e.message}`); return null; }
}
// Lines with a clock time and at least three numbers, averaged to one point a minute: [time, H, D, Z]
export function parse(txt, day0) {
  const bins = new Map();
  for (const l of txt.split('\n')) {
    const c = l.match(/(\d{1,2}):(\d{2}):(\d{2})/); if (!c) continue;
    const v = l.split(/[,;\s]+/).filter(x => /^[-+]?\d*\.?\d+(e[-+]?\d+)?$/i.test(x)).slice(-3).map(Number);
    if (v.length < 3 || v.some(x => Math.abs(x) > 99998)) continue;
    const k = day0 + c[1] * H + c[2] * 6e4, b = bins.get(k) || [0, 0, 0, 0];
    v.forEach((x, i) => { b[i] += x; }); b[3]++; bins.set(k, b);
  }
  return [...bins].map(([t, b]) => [t, ...b.slice(0, 3).map(x => +(x / b[3]).toFixed(1))]).sort((a, b) => a[0] - b[0]);
}
const names = d => { const y = d.getUTCFullYear(), m = pad(d.getUTCMonth() + 1), dd = pad(d.getUTCDate()); return {y, m, dd, dir: `/DATA/www/${y}/${m}/${dd}/poker/`, file: `poker_${y}_${m}_${dd}`}; };

// Look through UAF's own pages and their scripts for data addresses
async function discover() {
  const found = new Set();
  for (const page of ['https://www.gi.alaska.edu/monitors/magnetometer/archive', 'https://www.gi.alaska.edu/monitors/magnetometer']) {
    const html = await get(page); if (!html) continue;
    const scan = (t, from) => { for (const m of t.matchAll(/["'(]((?:https?:|wss?:)?\/\/[^"'()\s<>]+|\/[^"'()\s<>]*(?:magnet|DATA)[^"'()\s<>]*)["')]/gi)) if (/magnet|rcs\.alaska|wss?:|\.csv|\.nc\b|DATA\//i.test(m[1])) found.add(new URL(m[1].replace(/\\\//g, '/'), page).href + '   <- ' + from); };
    scan(html, page);
    const js = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(m => new URL(m[1].replace(/&amp;/g, '&'), page).href).filter(u => /alaska\.edu/.test(u));
    for (const u of js.slice(0, 25)) { const t = await get(u); if (!t) continue; scan(t, u); for (const m of t.matchAll(/.{0,120}(?:WebSocket|socket\.io|\.csv|DATA\/).{0,160}/g)) say('  code: ' + m[0].trim()); }
    const st = html.match(/<script[^>]+drupal-settings-json[^>]*>([\s\S]*?)<\/script>/); if (st) say('  settings: ' + st[1].slice(0, 3000));
  }
  say('Addresses found:'); [...found].slice(0, 120).forEach(x => say('  ' + x));
  return [...found].map(x => x.split('   <- ')[0]);
}

async function main() {
  const now = Date.now(), today = Math.floor(now / (24 * H)) * 24 * H, res = {updated: new Date(now).toISOString(), source: null, error: null, rows: []};
  say('Run at ' + res.updated);
  const days = now - today < 10 * H ? [today - 24 * H, today] : [today];
  const tryBase = async base => {
    let rows = [];
    for (const t0 of days) { const n = names(new Date(t0)), t = await get(base + n.dir + n.file + '.csv', 180000); if (t) { say('  first lines: ' + t.slice(0, 300).replace(/\n/g, ' | ')); say('  last lines: ' + t.slice(-300).replace(/\n/g, ' | ')); rows.push(...parse(t, t0)); } }
    rows = rows.filter(r => r[0] > now - 10 * H && r[0] < now + 3e5);
    if (rows.length < 5) return false;
    res.rows = rows; res.source = base; return true;
  };
  const bases = ['https://magnetometer.rcs.alaska.edu', 'http://magnetometer.rcs.alaska.edu'];
  let ok = false; for (const b of bases) if (ok = await tryBase(b)) break;
  if (!ok) {
    for (const b of bases) { const n = names(new Date(today)), t = await get(b + n.dir); if (t) say('  listing: ' + t.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 1500)); }
    const extra = [...new Set((await discover()).filter(u => /^https?:/.test(u)).map(u => new URL(u).origin))].filter(o => !bases.includes(o) && !/www\.gi\.alaska/.test(o) && /alaska\.edu/.test(o));
    for (const b of extra) if (ok = await tryBase(b)) break;
  }
  if (!ok) res.error = 'UAF data not found (see log.txt)';
  say(ok ? `OK: ${res.rows.length} minutes, newest ${new Date(res.rows.at(-1)[0]).toISOString()}` : 'No data.');
  mkdirSync(OUT, {recursive: true}); writeFileSync(OUT + '/poker.json', JSON.stringify(res)); writeFileSync(OUT + '/log.txt', log.join('\n').slice(0, 400000));
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
