{
const {MIN, H, clamp} = Engine, TZ = 'America/Anchorage';
const $ = id => document.getElementById(id), set = (id, v) => { $(id).textContent = v; };
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const store = {get(k, d) { try { return JSON.parse(localStorage.getItem('gpoe.' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('gpoe.' + k, JSON.stringify(v)); } catch {} }};
const fmt = o => new Intl.DateTimeFormat('en-GB', {timeZone: TZ, ...o});
const fT = fmt({hour: '2-digit', minute: '2-digit'}), fD = fmt({weekday: 'short'}), fDD = fmt({weekday: 'short', day: 'numeric', month: 'short'}), fHr = fmt({hour: '2-digit', hourCycle: 'h23'});
const hm = t => fT.format(t), hr = t => +fHr.format(t);
const near = t => hm(Math.round(t / (5 * MIN)) * 5 * MIN);
const when = t => fDD.format(t) === fDD.format(Date.now()) ? hm(t) : fD.format(t) + ' ' + hm(t);
const k1 = x => x == null ? '–' : (Math.round(x * 10) / 10).toFixed(1);
const pct = x => x == null ? '–' : Math.round(x * 100) + '%';

// ---------- State ----------
const D = {hp: null, hpObs: null, hpFc: null, min1: null, xyz: {}, cam: store.get('cam', null), sw: null, f: null, est: null, ov: null, sub: null, load: null, wx: {}, mag: null, grid: null, out27: null};
const feeds = {};                        // name -> {ok, t: data time, err}
const prefs = store.get('prefs', {off: [], maxDrive: 999, custom: [], alerts: false, red: false});
const sites = () => [...SITES, ...prefs.custom];
const activeSites = () => { const s = sites().filter(x => !prefs.off.includes(x.id) && x.drive <= prefs.maxDrive); return s.length ? s : sites().slice(0, 1); };
const siteBy = id => sites().find(s => s.id === id);

// ---------- Fetching ----------
const SW = 'https://services.swpc.noaa.gov';
async function get(url, as = 'json', ms = 25000) {
  const c = new AbortController(), id = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, {cache: 'no-store', signal: c.signal});
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const t = (await r.text()).replace(/\0+$/, '');
    return as === 'json' ? JSON.parse(t) : t;
  } finally { clearTimeout(id); }
}
// NOAA's solar wind files are megabytes long but newest-first, so read only the top
async function getTop(url, bytes) {
  const c = new AbortController(), id = setTimeout(() => c.abort(), 30000);
  try {
    const r = await fetch(url, {cache: 'no-store', signal: c.signal});
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const rd = r.body.getReader(), dec = new TextDecoder(); let s = '', cut = false;
    for (;;) { const {done, value} = await rd.read(); if (done) break; s += dec.decode(value, {stream: true}); if (s.length > bytes) { cut = true; break; } }
    if (cut) rd.cancel().catch(() => {});
    return JSON.parse(cut ? s.slice(0, s.lastIndexOf('}') + 1) + ']' : s.replace(/\0+$/, ''));
  } finally { clearTimeout(id); }
}
const jobs = {
  wind: {name: 'Solar wind (NOAA)', every: 2 * MIN, stale: 30 * MIN, async run() {
    const [m, w] = await Promise.all([getTop(SW + '/json/rtsw/rtsw_mag_1m.json', 380000), getTop(SW + '/json/rtsw/rtsw_wind_1m.json', 680000)]);
    const s = Engine.solarWind(m, w); if (!s.pts.length) throw new Error('empty'); D.sw = s; return s.pts[s.pts.length - 1].t;
  }},
  kp: {name: 'Kp estimate (NOAA)', every: 2 * MIN, stale: 30 * MIN, async run() {
    const d = await get(SW + '/json/planetary_k_index_1m.json'), l = d[d.length - 1];
    D.est = {t: Engine.utc(l.time_tag), kp: Engine.num(l.estimated_kp ?? l.kp_index)};
    const h = {}; d.forEach(r => { const v = Engine.num(r.estimated_kp ?? r.kp_index), k = Math.floor(Engine.utc(r.time_tag) / H) * H; if (v != null) (h[k] ||= []).push(v); });
    D.min1 = Object.entries(h).map(([t, v]) => ({t: +t, kp: Engine.mean(v)})); return D.est.t;
  }},
  mag: {name: 'College magnetometer (USGS)', every: 2 * MIN, stale: 45 * MIN, async run() {
    const now = Date.now(), iso = t => new Date(t).toISOString().slice(0, 19) + 'Z';
    const d = await get(`https://geomag.usgs.gov/ws/data/?id=CMO&elements=H&type=variation&sampling_period=60&format=json&starttime=${iso(now - 9 * H)}&endtime=${iso(now)}`);
    const v = (d.values.find(x => x.id === 'H') || d.values[0]).values;
    D.mag = d.times.map((t, i) => ({t: Engine.utc(t), h: Engine.num(v[i])})).filter(p => p.h != null && p.h < 90000);
    if (!D.mag.length) throw new Error('empty'); return D.mag[D.mag.length - 1].t;
  }},
  hp: {name: 'Hourly Kp, observed (GFZ)', every: 10 * MIN, stale: 4 * H, async run() {
    const iso = t => new Date(t).toISOString().slice(0, 19) + 'Z', now = Date.now();
    const d = await get(`https://kp.gfz.de/app/json/?start=${iso(now - 30 * H)}&end=${iso(now)}&index=Hp60`);
    const o = d.datetime.map((t, i) => ({t: Engine.utc(t), kp: Engine.num(d.Hp60[i])})).filter(r => r.kp != null && r.kp >= 0);
    if (!o.length) throw new Error('empty'); D.hpObs = o; return o[o.length - 1].t;
  }},
  hpf: {name: 'Hourly Kp, forecast (GFZ)', every: 30 * MIN, stale: 12 * H, async run() {
    const d = await get('https://spaceweather.gfz.de/fileadmin/SW-Monitor/hp60_product_file_FORECAST_HP60_SWIFT_DRIVEN_LAST.json'), T = d['Time (UTC)'];
    const o = Object.keys(T).map(k => { const m = T[k].match(/(\d+)-(\d+)-(\d+) (\d+):(\d+)/); return {t: Date.UTC(+m[3], m[2] - 1, +m[1], +m[4], +m[5]), kp: Engine.num(d.median[k])}; }).filter(r => r.kp != null).sort((a, b) => a.t - b.t);
    if (!o.length) throw new Error('empty'); D.hpFc = o; return o[0].t;
  }},
  xyz: {name: 'Three-direction magnetometers (USGS)', every: 3 * MIN, stale: 45 * MIN, async run() {
    const iso = t => new Date(t).toISOString().slice(0, 19) + 'Z', now = Date.now();
    const one = async id => {
      const d = await get(`https://geomag.usgs.gov/ws/data/?id=${id}&elements=X,Y,Z&type=adjusted&sampling_period=60&format=json&starttime=${iso(now - 8 * H)}&endtime=${iso(now)}`), out = {};
      for (const e of d.values) { const p = d.times.map((t, i) => [Engine.utc(t), Engine.num(e.values[i])]).filter(q => q[1] != null && Math.abs(q[1]) < 90000); if (p.length) { const m = [...p].sort((a, b) => a[1] - b[1])[p.length >> 1][1]; out[e.id] = p.map(q => [q[0], q[1] - m]); } }
      if (!Object.keys(out).length) throw new Error('empty'); D.xyz[id] = out; return Math.max(...Object.values(out).map(p => p[p.length - 1][0]));
    };
    const r = await Promise.allSettled([one('CMO'), one('DED')]), ok = r.filter(x => x.status === 'fulfilled');
    if (!ok.length) throw r[0].reason; return Math.max(...ok.map(x => x.value));
  }},
  pkr: {name: 'Poker Flat magnetometer (UAF)', every: 3 * MIN, stale: 60 * MIN, async run() {
    // Written every 10 minutes or so by tools/poker.mjs, running on GitHub
    const own = location.hostname.endsWith('.github.io') ? location.hostname.split('.')[0] : 'lcorsaro', dir = location.pathname.split('/')[1], repo = dir && !dir.includes('.') && location.hostname.endsWith('.github.io') ? dir : own + '.github.io';
    let r; try { r = await get(`https://raw.githubusercontent.com/${own}/${repo}/data/poker.json?t=${Math.floor(Date.now() / (3 * MIN))}`); }
    catch (e) { throw new Error(/404/.test(e.message) ? 'the GitHub job has not run yet' : e.message); }
    if (!r.rows.length) throw new Error(r.error || 'no data');
    const p = r.rows.filter(q => q[0] > Date.now() - 8 * H); if (p.length < 5) throw new Error('last reading was ' + when(r.rows[r.rows.length - 1][0]));
    const out = {}; ['X', 'Y', 'Z'].forEach((k, i) => { const m = [...p].sort((a, b) => a[i + 1] - b[i + 1])[p.length >> 1][i + 1]; out[k] = p.map(q => [q[0], q[i + 1] - m]); });
    D.xyz.PKR = out; return p[p.length - 1][0];
  }},
  ov: {name: 'OVATION aurora model (NOAA)', every: 5 * MIN, stale: 90 * MIN, async run() { D.ov = Engine.ovationGrid(await get(SW + '/json/ovation_aurora_latest.json')); return D.ov.t; }},
  fc: {name: 'Three-day Kp forecast (NOAA)', every: 30 * MIN, stale: 30 * H, async run() { const f = Engine.kpForecast(await get(SW + '/products/noaa-planetary-k-index-forecast.json')); if (!f.length) throw new Error('empty'); D.f = f; return Date.now(); }},
  o27: {name: '27-day outlook (NOAA)', every: 6 * H, stale: 48 * H, async run() { const o = Engine.outlook27(await get(SW + '/text/27-day-outlook.txt', 'text')); if (!o.length) throw new Error('empty'); D.out27 = o; return Date.now(); }},
  wx: {name: 'Clouds, snow, rain', every: H, stale: 4 * H, async run() {
    const list = sites(), key = list.map(s => s.lat + ',' + s.lon).join('|'), c = store.get('wx3', null);
    if (c && c.key === key && Date.now() - c.t < 50 * MIN) { applyWx(c, list); return c.t; }
    const a = await meteo(list), g = await meteo(GRID, a.m), r = {key, t: Date.now(), m: a.m, sites: a.w, grid: g.w};
    applyWx(r, list); store.set('wx3', r); return r.t;
  }},
};
// Weather grid for the map
const GLAT = [63.5, 64, 64.5, 65, 65.5, 66, 66.5], GLON = [-151, -150, -149, -148, -147, -146, -145, -144];
const GRID = GLAT.flatMap(lat => GLON.map(lon => ({lat, lon})));
// ECMWF's 9 km model first: the one Windy shows by default. Its coarser open version and Open-Meteo's own pick are only backups.
const MODELS = ['ecmwf_ifs', 'ecmwf_ifs025', ''];
async function meteo(pts, start = 0) {
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${pts.map(p => p.lat)}&longitude=${pts.map(p => p.lon)}&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,snowfall,precipitation,temperature_2m,wind_speed_10m&wind_speed_unit=ms&timeformat=unixtime&forecast_days=4`;
  let err = new Error('no cloud data');
  for (let m = start; m < MODELS.length; m++) try {
    const d = await get(u + (MODELS[m] ? '&models=' + MODELS[m] : ''));
    const w = (Array.isArray(d) ? d : [d]).map(l => Engine.weather(l).map(o => { for (const k in o) if (k !== 't' && o[k] != null) o[k] = +o[k].toFixed(1); return o; }));
    if (w[0].slice(0, 48).some(o => o.total != null)) return {w, m};
  } catch (e) { err = e; }
  throw err;
}
function applyWx(r, list) { D.wx = {}; list.forEach((s, i) => { D.wx[s.id] = r.sites[i]; }); D.grid = r.grid; D.wxModel = ['ECMWF 9 km', 'ECMWF 25 km', 'backup model'][r.m]; }

const running = {}, tried = {};
async function run(k, force) {
  const j = jobs[k], now = Date.now();
  if (running[k] || (!force && now - (tried[k] || 0) < j.every)) return;
  running[k] = true; tried[k] = now;
  try { feeds[k] = {ok: true, t: await j.run()}; }
  catch (e) { feeds[k] = {ok: false, t: feeds[k] && feeds[k].t, err: e.name === 'AbortError' ? 'timed out' : e.message}; tried[k] = now - j.every + MIN; }
  running[k] = false; queue();
}
const refresh = force => { for (const k in jobs) run(k, force); };
let q; const queue = () => { clearTimeout(q); q = setTimeout(render, 80); };

// ---------- Verdict ----------
let V = null, simT = 0;                  // simT: hours ahead shown on the map
const navUrl = s => 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(s.q || s.lat + ',' + s.lon);
const dur = m => m < 60 ? m + ' min' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + String(m % 60).padStart(2, '0') : '');
function words(v, now) {
  const b = v.best, n = v.next, inc = v.inc, kpNow = Engine.kpAt(now, now, D);
  const go = b && ({arrive: hm(b.arrive)});
  const facts = r => [['Arrive', hm(r.arrive)], ['Drive', dur(r.site.drive)], ['Clear sky', pct(r.c)]];
  const plan = w => [['Best from', when(w.from)], ['Until', hm(w.to)], ['Clear sky', pct(w.x.c)]];
  switch (v.state) {
    case 'go': return {h: `Go to ${b.site.name} now`, nav: b.site, facts: facts(b), sub:
      v.why === 'substorm' ? `A substorm is under way over Fairbanks. Look up before you drive: it can peak and fade within the hour.` :
      v.why === 'incoming' ? `Kp ${k1(inc.kp)} conditions reach Earth about ${near(inc.t)}. Leave now and you are there by ${go.arrive}.` :
      `Good aurora odds and an open sky. Leave now and you are there by ${go.arrive}.`};
    case 'ready': return {h: v.why === 'incoming' ? `Get ready: Kp ${k1(inc.kp)} at ${near(inc.t)}` : v.why === 'substorm' ? 'Substorm under way' : 'Get ready: loaded', nav: b.site, facts: facts(b), sub:
      v.why === 'incoming' ? `Stronger solar wind is on its way. ${b.site.name} has the best open sky.` :
      v.why === 'substorm' ? `The Fairbanks magnetometer is moving. ${b.site.name} has the best open sky.` :
      `The solar wind field has pointed south for a while, so a brightening is more likely in the next hour. Clearest: ${b.site.name}.`};
    case 'wait': return {h: `Plan for ${n.site.name}, ${when(n.from)}`, nav: n.site, facts: plan(n), sub: `${lightNote(now)}The best window in the next 24 hours is ${when(n.from)} to ${hm(n.to)}. Leave Fairbanks by ${hm(n.from - n.site.drive * MIN)}.`};
    case 'maybenow': return {h: `Slim chance now: ${b.site.name}`, nav: b.site, facts: facts(b), sub: `Worth a look if you are keen: ${pct(b.c)} clear sky on arrival. Check the Poker Flat camera first.`};
    case 'maybe': return {h: `Slim chance, ${when(n.from)}`, nav: n.site, facts: plan(n), sub: `${lightNote(now)}${n.site.name} is the best of a weak night. Check again before you drive.`};
    case 'cloud': return {h: 'Aurora likely, but clouded in', facts: facts(b), sub: `Every site is mostly covered. The thinnest cloud is at ${b.site.name}.`};
    case 'quiet': return {h: 'Stay in and get some sleep', facts: [['Kp now', k1(kpNow)]], sub: `${lightNote(now)}Nothing worth a drive in the next 24 hours, going by the current forecast.`};
    default: {
      const miss = Object.keys(jobs).filter(k => feeds[k] && !feeds[k].ok).map(k => jobs[k].name);
      return miss.length ? {h: 'Not enough data', facts: [], sub: `Not loading: ${miss.join(', ')}. The app keeps trying. Look at the cameras and the sky.`} : {h: 'Checking the sky', facts: [], sub: 'Loading solar wind, magnetometer and cloud data.'};
    }
  }
}
function lightNote(now) {
  const alt = t => Engine.sunAlt(t, 64.84, -147.72);
  if (alt(now) < -8) return '';
  for (let t = now; t < now + 24 * H; t += 10 * MIN) if (alt(t) < -8) return `Too light now, dark from about ${near(t)}. `;
  return 'It does not get dark tonight. ';
}
function render() {
  const now = Date.now(); set('clock', hm(now));
  D.hp = (D.hpObs || D.min1 || []).slice(-1)[0] || null;
  const live = {...D};
  if (D.sw && now - D.sw.pts[D.sw.pts.length - 1].t > 60 * MIN) live.sw = null;
  D.sub = live.sub = Engine.substorm(now, D.mag); D.load = live.load = Engine.loading(now, live.sw);
  V = Engine.verdict(activeSites(), now, live);
  const w = words(V, now);
  $('sign').dataset.state = V.state; set('s-head', w.h); set('s-sub', w.sub);
  $('s-facts').innerHTML = w.facts.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('');
  $('s-nav').hidden = !w.nav; if (w.nav) $('s-nav').href = navUrl(w.nav);
  renderInc(now); renderCam(now); renderRank(); renderWhy(now); renderGauges(now); renderForecast(now); renderInstr(now); renderMap(); notify(w, now);
  $('offline').hidden = navigator.onLine; if (!navigator.onLine) set('offline', 'No connection. Showing the last data received.');
}
function renderInc(now) {
  const i = V.inc, big = (D.f || []).find(r => r.t > now && r.t < now + 72 * H && r.kp >= 4 && r.kind !== 'observed');
  const tail = big ? ` NOAA forecasts Kp ${k1(big.kp)} ${when(big.t)}.` : '';
  $('inc').dataset.on = i && i.rising ? 1 : 0;
  if (i && i.rising) { set('inc-h', `Aurora Kp ${k1(i.kp)} incoming at ${near(i.t)}`); set('inc-t', `Up from ${k1(i.from)}, measured upstream of Earth.${tail}`); }
  else if (i) { set('inc-h', `Nothing bigger before ${near(i.until)}`); set('inc-t', `Solar wind on its way is worth Kp ${k1(i.kp)}.${tail}`); }
  else { set('inc-h', big ? `Kp ${k1(big.kp)} forecast ${when(big.t)}` : 'No upstream reading'); set('inc-t', 'Solar wind data is missing, so there is no short-range warning right now.'); }
}
function renderCam(now) {
  const c = D.cam && now - D.cam.t < 45 * MIN ? D.cam : null;
  document.querySelectorAll('#camsay button').forEach(b => b.setAttribute('aria-pressed', !!c && c.v === b.dataset.c));
  set('camnote', c ? `Counted until ${hm(c.t + 45 * MIN)}. Tap again to undo.` : 'Your answer corrects the advice for the next 45 minutes, on this device.');
}
$('camsay').addEventListener('click', e => { const v = e.target.dataset.c; if (!v) return; const on = D.cam && D.cam.v === v && Date.now() - D.cam.t < 45 * MIN; D.cam = on ? null : {v, t: Date.now()}; store.set('cam', D.cam); render(); });
function renderRank() {
  const li = r => { const w = r.at.w || {}, l = Engine.level(r.s); return `<li><button type="button" data-id="${esc(r.site.id)}"><span class="lv ${l}">${LV[l]}</span><span class="nm">${esc(r.site.name)}<small>${pct(r.c)} clear sky${w.snow > .05 ? ', snowing' : ''}${w.rain > .1 ? ', raining' : ''}</small></span><span class="dr">${dur(r.site.drive)}</span></button></li>`; };
  $('rank').innerHTML = V.rows.slice(0, 3).map(li).join(''); $('rank2').innerHTML = V.rows.slice(3).map(li).join('');
}
function renderWhy(now) {
  const out = [], b = V.rows[0], kp = Engine.kpAt(now, now, D), s = D.sub, m = Engine.moon(now, 64.84, -147.72), sun = Engine.sunAlt(now, 64.84, -147.72);
  if (kp != null) out.push(['Activity', `About Kp ${k1(kp)} at Earth now. ${kp >= 5 ? 'Storm level.' : kp >= 3 ? 'Active: bright aurora is common here.' : kp >= 1.5 ? 'Normal for Fairbanks: aurora is possible overhead late at night.' : 'Quiet: at best a faint arc low in the north.'}`]);
  if (s) out.push(['Ground', {onset: `Magnetometer fell ${Math.round(-s.drop)} nT in 20 minutes: substorm onset.`, active: `Magnetometer is ${Math.round(-s.dev)} nT below normal: strong currents overhead.`, unsettled: `Magnetometer is ${Math.round(Math.abs(s.dev))} nT ${s.dev < 0 ? 'below' : 'above'} normal: some activity.`, quiet: 'Magnetometer is quiet: no substorm in progress.'}[s.phase]]);
  if (D.load && D.load.bz != null) out.push(['Build-up', D.load.primed ? `Bz has averaged ${k1(D.load.bz)} nT for 45 minutes: energy is loading.` : `Bz has averaged ${k1(D.load.bz)} nT over 45 minutes: no strong build-up.`]);
  if (b && b.c != null) { const c = [...V.rows].filter(r => r.c != null).sort((x, y) => y.c - x.c)[0]; out.push(['Sky', `Clearest on arrival is ${c.site.name}, ${pct(c.c)}.`]); }
  out.push(['Light', `Sun is ${Math.abs(Math.round(sun))}° ${sun > 0 ? 'up' : 'below the horizon'}. Moon ${Math.round(m.illum * 100)}% lit and ${m.alt > 0 ? 'up' : 'down'}.`]);
  const t = b && b.at.w && b.at.w.temp; if (t != null && t < -25) out.push(['Cold', `${Math.round(t)} °C at ${b.site.name}. Carry survival gear, tell someone your plan, and never sleep in an idling car: the exhaust can kill.`]);
  $('why').innerHTML = out.map(([a, x]) => `<li><b>${a}.</b> ${esc(x)}</li>`).join('');
}
function renderGauges(now) {
  const p = D.sw && D.sw.pts.filter(q => q.bz != null), l = p && p[p.length - 1], s = D.sub, o = D.ov && Engine.ovationSeen(D.ov, 64.84, -147.72), hp = D.hpObs && D.hpObs[D.hpObs.length - 1], i = V.inc;
  const wx = D.wx.poker && Engine.wxAt(D.wx.poker, now), pk = D.xyz.PKR && D.xyz.PKR.X[D.xyz.PKR.X.length - 1], fresh = hp && now - hp.t < 2.5 * H, mo = Engine.moon(now, 65.126, -147.479), sg = x => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x);
  const kp = fresh ? hp.kp : D.est && D.est.kp;
  const g = [
    ['Kp now', kp == null ? '–' : k1(kp), fresh ? `hour from ${hm(hp.t)}` + (D.est ? `; NOAA 3-hour: ${k1(D.est.kp)}` : '') : D.est ? 'NOAA estimate, ' + hm(D.est.t) : 'no data', kp >= 3, 1],
    ['Kp on its way', i ? k1(i.kp) : '–', i ? 'peak before ' + near(i.until) : 'no data', i && i.kp >= 3],
    ['Bz', l ? sg(+l.bz.toFixed(1)) + ' nT' : '–', l ? (l.bz < -5 ? 'strongly south, great' : l.bz < 0 ? 'south, helps' : 'north, blocks') : 'no data', l && l.bz < -3],
    ['Bt', l && l.bt != null ? k1(l.bt) + ' nT' : '–', 'total field', l && l.bt > 10],
    ['Solar wind', l && l.v ? Math.round(l.v) + ' km/s' : '–', l && l.v ? (l.v > 500 ? 'fast' : l.v > 400 ? 'moderate' : 'slow') : 'no data', l && l.v > 500],
    ['Density', l && l.n ? k1(l.n) + ' /cm³' : '–', l && l.n ? (l.n > 10 ? 'dense' : 'normal') : 'no data', l && l.n > 10],
    ['Aurora chance', o == null ? '–' : Math.round(o) + '%', D.ov ? 'Fairbanks, OVATION ' + hm(D.ov.t) : 'no data', o > 30],
    pk && now - pk[0] < 45 * MIN ? ['Poker Flat field', sg(Math.round(pk[1])) + ' nT', 'north, at ' + hm(pk[0]), pk[1] < -80] : ['College field', s ? sg(Math.round(s.dev)) + ' nT' : '–', s ? {onset: 'substorm onset', active: 'substorm active', unsettled: 'unsettled', quiet: 'quiet'}[s.phase] : 'no data', s && s.phase !== 'quiet'],
    ['Poker Flat sky', wx && wx.total != null ? Math.round(wx.total) + '%' : '–', 'cloud, forecast', wx && wx.total < 30],
    ['Poker Flat temp', wx && wx.temp != null ? sg(Math.round(wx.temp)) + ' °C' : '–', wx && wx.wind != null ? `wind ${Math.round(wx.wind)} m/s` : 'no data'],
    ['Moon', Math.round(mo.illum * 100) + '%', mo.alt > 0 ? 'up' : 'down']];
  $('gauges').innerHTML = g.map(([a, b, c, h, big]) => `<div class="${h ? 'hot' : ''}${big ? ' big' : ''}"><span>${a}</span><b>${b}</b><small>${c}</small></div>`).join('');
}

// ---------- Forecast ----------
let night = 0; const LV = {good: 'Good', maybe: 'Maybe', no: 'No', none: '–'};
function nightStart(now, i) {            // 17:00 Alaska on the evening of night i
  let t = Math.floor(now / H) * H; if (hr(t) < 9) t -= 10 * H;
  while (hr(t) !== 17) t += hr(t) < 17 ? H : -H;
  t += i * 24 * H; while (hr(t) !== 17) t += hr(t) < 17 ? H : -H; return t;
}
const kpCol = k => k >= 5 ? '#ff6f91' : k >= 4 ? '#ffcc1f' : k >= 2.5 ? '#5fe39a' : '#5d6b65';
function renderForecast(now) {
  const n = V.next && V.next.s >= Engine.MAYBE ? V.next : null;
  const best = [0, 1, 2].map(i => { const a = nightStart(now, i); return Engine.windowBest(activeSites(), Math.max(now, a), a + 15 * H, now, D); });
  const names = [0, 1, 2].map(i => { const a = nightStart(now, i); return i === 0 ? 'Tonight' : `${fD.format(a)} night, ${fmt({day: 'numeric', month: 'short'}).format(a)}`; });
  const top = best.map((b, i) => ({b, i})).filter(x => x.b).sort((x, y) => y.b.s - x.b.s)[0];
  set('f-head', top ? (top.b.s >= Engine.MAYBE ? `Best night: ${names[top.i].replace('Tonight', 'tonight')}` : 'A quiet few nights') : 'Forecast');
  set('f-lead', top ? `${top.b.site.name}, ${when(top.b.from)} to ${hm(top.b.to)}: ${pct(top.b.x.c)} clear sky.` : 'Waiting for the Kp and weather forecasts.');
  $('nights').innerHTML = names.map((x, i) => `<button type="button" data-n="${i}" aria-pressed="${i === night}">${x}${best[i] ? `<small class="${Engine.level(best[i].s)}">${LV[Engine.level(best[i].s)]}</small>` : ''}</button>`).join('');
  const a = nightStart(now, night), hrs = Array.from({length: 15}, (_, i) => a + i * H);
  $('plan').innerHTML = hrs.map(t => `<span class="hr">${fHr.format(t)}</span>`).join('') + activeSites().map(s => ({s, c: hrs.map(t => t < now - H ? {t} : Engine.score(s, t, now, D))}))
    .sort((x, y) => Math.max(...y.c.map(q => q.s ?? 0)) - Math.max(...x.c.map(q => q.s ?? 0)))
    .map(({s, c}) => `<span class="nm">${esc(s.name)}</span>` + c.map(q => { const v = q.s; const l = Engine.level(v); return v == null ? '<button type="button" disabled aria-label="no data"></button>' : `<button type="button" class="${l}" data-t="${q.t}" aria-label="${esc(s.name)} ${hm(q.t)}, ${LV[l]}"></button>`; }).join('')).join('');
  if (D.sw) {
    const p = D.sw.pts.filter(q => q.kp != null && q.arr > now - 3 * H);
    line('c-sw', p.map(q => [q.arr, q.kp]), {y0: 0, y1: Math.max(5, ...p.map(q => q.kp + .5)), x0: now - 2 * H, x1: now + 90 * MIN, now, ticks: [0, 3, 5, 7], unit: 'Kp '});
  }
  hourly(now);
  if (D.f) bars('c-kp', D.f.filter(r => r.t + 3 * H > now && r.t < now + 75 * H).map(r => ({v: r.kp, l: hr(r.t) < 3 ? fD.format(r.t) : ''})), true);
  if (D.out27) { const o = D.out27.filter(r => r.t > now - 24 * H); bars('c-27', o.map((r, i) => ({v: r.kp, l: i % 5 === 0 ? new Intl.DateTimeFormat('en-GB', {day: 'numeric', month: 'short', timeZone: 'UTC'}).format(r.t) : ''})), true); }
}
function hourly(now) {                  // 12 hours back, 36 ahead
  const h0 = Math.floor(now / H) * H, obs = D.hpObs || D.min1 || [], at = (l, t) => (l || []).find(r => r.t === t), d = [];
  for (let t = h0 - 12 * H; t < h0 + 36 * H; t += H) {
    const o = t <= h0 ? at(obs, t) : null, f = at(D.hpFc, t), v = o ? o.kp : f && t >= h0 ? f.kp : t >= h0 ? Engine.kpAt(t + H / 2, now, D) : null;
    d.push({v: v ?? 0, none: v == null, dim: !o, now: t === h0, l: hr(t) % 6 === 0 ? (hr(t) ? fHr.format(t) : fD.format(t)) : ''});
  }
  if (d.some(x => !x.none)) bars('c-hr', d);
  set('hr-note', `Solid bars are ${D.hpObs ? 'observed (GFZ Hp60, a Kp for each hour)' : D.min1 ? "observed (hourly mean of NOAA's one-minute estimate, last 6 hours)" : 'observed'}. Faded bars are the forecast (${D.hpFc ? 'GFZ' : "solar wind for the next hour, then NOAA's three-hour blocks"}). The line marks this hour.`);
}
function bars(id, d) {                  // every bar carries its number; the chart scrolls sideways when bars would get too thin
  const s = $(id), box = s.parentElement, bw = box.clientWidth; if (!bw || !d.length) return;
  const w = Math.max(bw, d.length * 30), h = 220, top = Math.max(5, ...d.map(x => x.v)), b = w / d.length, y = v => 24 + (h - 50) * (1 - v / top);
  s.style.width = w + 'px'; s.setAttribute('viewBox', `0 0 ${w} ${h}`);
  s.innerHTML = d.map((x, i) => x.none ? '' : `<rect x="${i * b + 1.5}" width="${b - 3}" y="${y(x.v)}" height="${h - 26 - y(x.v)}" rx="2" fill="${kpCol(x.v)}" ${x.dim ? 'opacity=".55"' : ''}/><text class="em" text-anchor="middle" x="${i * b + b / 2}" y="${y(x.v) - 6}">${k1(x.v)}</text>`).join('') +
    d.map((x, i) => (x.now ? `<line x1="${i * b}" x2="${i * b}" y1="0" y2="${h - 26}" stroke="#fff" stroke-width="2"/>` : '') + (x.l ? `<text x="${Math.min(i * b + 2, w - 46)}" y="${h - 7}">${x.l}</text>` : '')).join('');
  const n = d.findIndex(x => x.now); if (n > 0 && !box.dataset.set && w > bw) { box.scrollLeft = Math.max(0, n * b - bw / 3); box.dataset.set = 1; }
}
function line(id, pts, o) {
  const s = $(id), w = s.clientWidth, h = 210; if (!w || pts.length < 2) return;
  const X = t => 38 + (w - 42) * (t - o.x0) / (o.x1 - o.x0), Y = v => 8 + (h - 34) * (1 - (v - o.y0) / (o.y1 - o.y0));
  pts = pts.filter(p => p[0] >= o.x0 && p[0] <= o.x1); if (pts.length < 2) return;
  let d = '', last = 0; for (const [t, v] of pts) { d += (last && t - last < 25 * MIN ? 'L' : 'M') + X(t).toFixed(1) + ' ' + Y(v).toFixed(1); last = t; }
  const step = o.x1 - o.x0 > 5 * H ? 2 * H : 30 * MIN, tx = []; for (let t = Math.ceil(o.x0 / step) * step; t < o.x1; t += step) tx.push(t);
  const keep = Math.ceil(tx.length / (w / 62));
  s.setAttribute('viewBox', `0 0 ${w} ${h}`);
  s.innerHTML = o.ticks.filter(v => v >= o.y0 && v <= o.y1).map(v => `<line x1="38" x2="${w}" y1="${Y(v)}" y2="${Y(v)}" stroke="#343c39"/><text x="0" y="${Y(v) + 4}">${v}</text>`).join('') +
    (o.now ? `<rect x="${X(o.now)}" width="${w - 4 - X(o.now)}" y="8" height="${h - 34}" fill="#ffcc1f" opacity=".1"/><line x1="${X(o.now)}" x2="${X(o.now)}" y1="8" y2="${h - 26}" stroke="#ffcc1f"/><text class="em" x="${X(o.now) + 5}" y="22">on its way</text>` : '') +
    `<path d="${d}" fill="none" stroke="${o.col || '#5fe39a'}" stroke-width="2.2" stroke-linejoin="round"/>` + tx.filter((_, i) => i % keep === 0).map(t => `<text text-anchor="middle" x="${clamp(X(t), 54, w - 18)}" y="${h - 6}">${hm(t)}</text>`).join('');
}
function three(id, s, now) {
  const el = $(id); if (!s || !el.clientWidth) return;
  const all = Object.values(s).flat().map(q => Math.abs(q[1])), m = Math.max(100, all.reduce((a, b) => Math.max(a, b), 0)) * 1.1, st = m > 700 ? 500 : m > 250 ? 200 : 100;
  const o = {y0: -m, y1: m, x0: now - 8 * H, x1: now, ticks: [-2 * st, -st, 0, st, 2 * st]}; let first = true;
  for (const [k, c] of [['X', '#5fe39a'], ['Y', '#ffcc1f'], ['Z', '#ff6f91']]) if (s[k] && s[k].length > 1) { const keep = first ? '' : el.innerHTML; line(id, s[k], {...o, col: c}); if (!first) { const p = el.querySelector('path').outerHTML; el.innerHTML = keep + p; } first = false; }
}
function renderInstr(now) {
  const pf = feeds.pkr; set('pkr-note', D.xyz.PKR ? `Latest reading ${pf && pf.t ? hm(pf.t) : ''} Alaska time.` : pf && !pf.ok ? `Not loading: ${pf.err}. The app keeps trying.` : 'Loading.'); $('c-pkr').style.display = D.xyz.PKR ? '' : 'none'; three('c-pkr', D.xyz.PKR, now);
  three('c-cmo', D.xyz.CMO, now); three('c-ded', D.xyz.DED, now);
  if (D.mag && D.sub) { const p = D.mag.map(q => [q.t, q.h - D.sub.base]), m = Math.max(120, ...p.map(q => Math.abs(q[1]))) * 1.1, st = m > 700 ? 500 : m > 250 ? 200 : 100; line('c-mag', p, {y0: -m, y1: m, x0: now - 8 * H, x1: now, ticks: [-2 * st, -st, 0, st, 2 * st]}); }
  if (D.sw) { const p = D.sw.pts.filter(q => q.bz != null && q.arr).map(q => [q.arr, q.bz]), m = Math.max(6, ...p.map(q => Math.abs(q[1]))) * 1.1; line('c-bz', p, {y0: -m, y1: m, x0: now - 2 * H, x1: now + 90 * MIN, now, ticks: [-20, -10, -5, 0, 5, 10, 20]}); }
  $('feeds').innerHTML = Object.entries(jobs).map(([k, j]) => { const f = feeds[k], old = f && f.t && now - f.t > j.stale; return `<li><span>${j.name}${k === 'wind' && D.sw && D.sw.source ? ', ' + esc(D.sw.source) : ''}${k === 'wx' && D.wxModel ? ', ' + D.wxModel : ''}</span><span class="${!f || (f.ok && !old) ? '' : 'bad'}">${!f ? 'loading' : !f.ok ? 'not loading (' + esc(f.err) + ')' : old ? 'old: ' + when(f.t) : k === 'ov' ? 'for ' + hm(f.t) : hm(f.t)}</span></li>`; }).join('');
}

// ---------- Map ----------
const show = {aurora: true, cloud: true, precip: true};
const map = L.map('map', {zoomControl: false, minZoom: 5, maxZoom: 12, attributionControl: true, zoomSnap: .25}).setView([64.95, -147.6], 8);
L.control.zoom({position: 'bottomright'}).addTo(map); map.attributionControl.setPrefix('');
// Background map: OpenStreetMap, no key needed. If it stops answering, switch to the USGS topo map.
const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 19, className: 'base', attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'}).addTo(map);
let bad = 0; osm.on('tileload', () => { bad = 0; }).on('tileerror', () => {
  if (++bad !== 6 || !navigator.onLine) return;
  map.removeLayer(osm);
  L.tileLayer('https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}', {maxZoom: 16, className: 'base', attribution: 'USGS The National Map'}).addTo(map);
});
const cv = L.DomUtil.create('canvas', '', map.getPane('overlayPane')); cv.style.position = 'absolute';
const pins = L.layerGroup().addTo(map);
function gridAt(lat, lon, hourly) {      // bilinear weather between grid points, fading out over one degree past the edge
  const nx = GLON.length, x0 = lon - GLON[0], y0 = (lat - GLAT[0]) * 2, x = clamp(x0, 0, nx - 1.001), y = clamp(y0, 0, GLAT.length - 1.001), i = Math.floor(x), j = Math.floor(y);
  const fade = clamp(1 - Math.max(Math.abs(x0 - x), Math.abs(y0 - y) / 2));
  if (!fade) return null;
  const a = x - i, b = y - j, q = [hourly[j * nx + i], hourly[j * nx + i + 1], hourly[(j + 1) * nx + i], hourly[(j + 1) * nx + i + 1]];
  if (q.some(v => !v)) return null;
  const f = k => (1-a)*(1-b)*(q[0][k]||0) + a*(1-b)*(q[1][k]||0) + (1-a)*b*(q[2][k]||0) + a*b*(q[3][k]||0);
  return {c: Math.max(f('low'), f('mid') * .9, f('high') * .5, f('total') * .5) / 100 * fade, snow: f('snow') * fade, rain: f('rain') * fade};
}
function drawOverlay() {
  const sz = map.getSize(), st = 6, W = Math.ceil(sz.x / st), Hh = Math.ceil(sz.y / st), now = Date.now(), t = now + simT * H;
  if (!sz.x) return;
  L.DomUtil.setPosition(cv, map.containerPointToLayerPoint([0, 0])); cv.width = W; cv.height = Hh; cv.style.width = W * st + 'px'; cv.style.height = Hh * st + 'px';
  const ctx = cv.getContext('2d'), im = ctx.createImageData(W, Hh), px = im.data;
  const kp = Engine.kpAt(t, now, D), useOv = D.ov && Math.abs(t - D.ov.t) < 75 * MIN, sml = Engine.sunMagLon(t);
  const wx = D.grid && D.grid.map(w => Engine.wxAt(w, t));
  const lons = Array.from({length: W}, (_, x) => map.containerPointToLatLng([x * st + 3, 0]).lng);
  for (let y = 0; y < Hh; y++) {
    const lat = map.containerPointToLatLng([0, y * st + 3]).lat;
    for (let x = 0; x < W; x++) {
      const lon = lons[x]; let r = 0, g = 0, b = 0, a = 0;
      const over = (R, G, B, A) => { const n = A + a * (1 - A); if (n > 0) { r = (R * A + r * a * (1 - A)) / n; g = (G * A + g * a * (1 - A)) / n; b = (B * A + b * a * (1 - A)) / n; a = n; } };
      if (show.aurora) {
        let v = 0;
        if (useOv) v = clamp(Engine.ovationAt(D.ov, lat, lon) / 60); else if (kp != null) { const m = Engine.mag(lat, lon); v = Engine.oval(m.lat, Engine.mlt(m.lon, sml), kp); }
        if (v > .02) over(95 + 130 * Math.max(0, v - .7), 227 - 90 * Math.max(0, v - .7), 154, .05 + .5 * v);
      }
      const w = wx && (show.cloud || show.precip) ? gridAt(lat, lon, wx) : null;
      if (w && show.cloud && w.c > .05) over(201, 207, 205, .5 * w.c);
      if (w && show.precip) { if (w.snow > .02) over(90, 169, 255, clamp(w.snow * 1.6, 0, .55)); if (w.rain > .05) over(255, 148, 70, clamp(w.rain * .9, 0, .55)); }
      const k = (y * W + x) * 4; px[k] = r; px[k + 1] = g; px[k + 2] = b; px[k + 3] = a * 255;
    }
  }
  ctx.putImageData(im, 0, 0);
  const src = useOv ? "NOAA's OVATION model" : kp != null ? `an oval modelled from Kp ${k1(kp)}` : null;
  set('mapnote', (src ? `Aurora from ${src}, shown without daylight. ` : 'Aurora data is not loaded. ') + (D.grid ? 'Clouds, snow and rain: ' + D.wxModel + '.' : 'Cloud data is not loaded.'));
}
let popped = false;
function renderMap() {
  const now = Date.now(), t = now + simT * H;
  if (!map.getSize().x) return;
  set('tlabel', simT ? `${fD.format(t)} ${hm(Math.round(t / H) * H)}` : 'If you leave now');
  if (!popped) {
    pins.clearLayers();
    const rows = activeSites().map(s => { const r = !simT && V.rows.find(q => q.site.id === s.id); return {s, x: r ? {...r.at, s: r.s, c: r.c, d: r.d} : Engine.score(s, t, now, D)}; }).sort((a, b) => simT ? (b.x.s ?? -1) - (a.x.s ?? -1) : V.rows.findIndex(r => r.site.id === a.s.id) - V.rows.findIndex(r => r.site.id === b.s.id));
    rows.forEach(({s, x}, i) => {
      const top = i === 0 && x.s > 0, z = top ? 30 : 20;
      const m = L.marker([s.lat, s.lon], {title: s.name, alt: `${s.name}, ${LV[Engine.level(x.s)]}`, zIndexOffset: top ? 1000 : -i, icon: L.divIcon({className: '', iconSize: [z, z], html: `<div class="pin ${Engine.level(x.s)} ${top ? 'first' : ''}"></div>`})}).addTo(pins);
      if (top || map.getZoom() >= 9) m.bindTooltip(esc(s.name), {permanent: true, direction: 'bottom', offset: [0, z / 2], className: 'nm'});
      const w = x.w || {}, sky = w.low != null ? `Cloud: low ${Math.round(w.low)}%, middle ${Math.round(w.mid)}%, high ${Math.round(w.high)}%.` : w.total != null ? `Cloud ${Math.round(w.total)}%.` : 'No weather data.';
      m.bindPopup(`<h3>${esc(s.name)}</h3><p><b>${LV[Engine.level(x.s)]}</b> ${simT ? 'at ' + when(t) : 'if you leave now'}. ${pct(x.c)} clear sky.${x.d < .5 ? ' Too light.' : ''}</p><p>${sky}${w.temp != null ? ` ${Math.round(w.temp)} °C, wind ${Math.round(w.wind)} m/s.` : ''}</p><p>${dur(s.drive)} from Fairbanks. ${esc(s.note || '')}</p><p><a href="${esc(navUrl(s))}" target="_blank" rel="noopener">Directions</a></p>`, {maxWidth: 260, autoPanPaddingTopLeft: [10, 60]});
      m.siteId = s.id;
    });
  }
  drawOverlay();
}
map.on('popupopen', () => { popped = true; }).on('popupclose', () => { popped = false; queue(); }).on('moveend zoomend resize', drawOverlay).on('zoomend', () => queue());
function openSite(id) { go('map'); setTimeout(() => { map.closePopup(); const s = siteBy(id); map.setView([s.lat, s.lon], Math.max(8, map.getZoom()), {animate: false}); renderMap(); pins.eachLayer(m => { if (m.siteId === id) m.openPopup(); }); }, 60); }

const windySrc = l => `https://embed.windy.com/embed2.html?lat=64.95&lon=-147.6&detailLat=64.84&detailLon=-147.72&zoom=7&level=surface&overlay=${l}&product=ecmwf&menu=&message=true&marker=&calendar=now&pressure=&type=map&location=coordinates&detail=&metricWind=m%2Fs&metricTemp=%C2%B0C&radarRange=-1`;
$('mode').addEventListener('click', e => {
  const m = e.target.dataset.m; if (!m) return; const on = m === 'windy';
  document.querySelectorAll('#mode button').forEach(b => b.setAttribute('aria-pressed', b === e.target));
  for (const id of ['windy', 'wlay']) $(id).hidden = !on;
  for (const id of ['timebar', 'key', 'mapnote']) $(id).hidden = on;
  if (on && !$('windy').src) $('windy').src = windySrc('clouds'); if (!on) setTimeout(renderMap, 0);
});
$('wlay').addEventListener('click', e => { const w = e.target.dataset.w; if (!w) return; document.querySelectorAll('#wlay button').forEach(b => b.setAttribute('aria-pressed', b === e.target)); $('windy').src = windySrc(w); });
let play = 0; const stop = () => { clearInterval(play); play = 0; set('b-play', 'Play'); };
const setT = v => { simT = v; $('slider').value = v; map.closePopup(); renderMap(); };
$('slider').addEventListener('input', e => { stop(); setT(+e.target.value); });
$('b-play').addEventListener('click', () => { if (play) return stop(); set('b-play', 'Stop'); play = setInterval(() => setT(simT >= 72 ? 0 : simT + 1), 600); });

// ---------- Alerts ----------
async function notify(w, now) {
  if (!prefs.alerts) return;
  const i = V.inc, last = store.get('last', {}), ev = [];
  if (V.state === 'go' && (last.go !== V.best.site.id || now - last.goT > 2 * H)) { ev.push([w.h, w.sub]); last.go = V.best.site.id; last.goT = now; }
  if (V.sub && V.sub.phase === 'onset' && Engine.darkness(now, 64.84, -147.72) > .5 && now - (last.subT || 0) > H) { ev.push(['Substorm over Fairbanks', 'The magnetometer just dropped. Look up now.']); last.subT = now; }
  if (i && i.rising && now - (last.incT || 0) > H) { ev.push([`Aurora Kp ${k1(i.kp)} incoming at ${near(i.t)}`, 'Measured upstream of Earth.']); last.incT = now; }
  if (!ev.length) return; store.set('last', last);
  for (const [h, b] of ev) {
    toast(h); if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    try { const reg = await navigator.serviceWorker?.getRegistration(); if (window.Notification && Notification.permission === 'granted') reg ? reg.showNotification(h, {body: b, icon: 'icons/icon-192.png', tag: h, data: './'}) : new Notification(h, {body: b}); } catch {}
  }
}
function alertUi() {
  const p = window.Notification ? Notification.permission : 'none';
  set('b-alert', prefs.alerts ? 'Alerts on' : 'Turn on alerts'); $('b-alert').setAttribute('aria-pressed', prefs.alerts);
  set('al-note', (prefs.alerts ? 'On. ' : 'Off. ') + 'You get an alert for “go now”, a rising Kp on its way, and a substorm over Fairbanks. They only work while the app is open: phones pause it once it is closed or the screen locks.' + (prefs.alerts && p !== 'granted' ? ' Notifications are not allowed on this device, so alerts only show inside the app.' : ''));
}
$('b-alert').addEventListener('click', async () => {
  prefs.alerts = !prefs.alerts;
  if (prefs.alerts && window.Notification && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch {} }
  store.set('prefs', prefs); alertUi(); toast(prefs.alerts ? 'Alerts on while the app is open' : 'Alerts off'); queue();
});
let tt; function toast(s) { set('toast', s); clearTimeout(tt); tt = setTimeout(() => set('toast', ''), 5000); }

// ---------- Settings ----------
function siteList() {
  $('sitelist').innerHTML = sites().map(s => `<label><input type="checkbox" data-id="${esc(s.id)}" ${prefs.off.includes(s.id) ? '' : 'checked'}><span>${esc(s.name)}<small>${dur(s.drive)}. ${esc(s.note || '')}</small></span>${s.custom ? `<button type="button" data-del="${esc(s.id)}">Remove</button>` : ''}</label>`).join('');
  $('maxdrive').value = prefs.maxDrive;
}
const save = () => { store.set('prefs', prefs); queue(); };
$('b-set').addEventListener('click', () => { siteList(); alertUi(); $('dlg').showModal(); });
$('sitelist').addEventListener('change', e => { const id = e.target.dataset.id; prefs.off = prefs.off.filter(x => x !== id); if (!e.target.checked) prefs.off.push(id); save(); });
$('sitelist').addEventListener('click', e => { const id = e.target.dataset.del; if (!id) return; e.preventDefault(); prefs.custom = prefs.custom.filter(s => s.id !== id); siteList(); save(); });
$('maxdrive').addEventListener('change', e => { prefs.maxDrive = +e.target.value; save(); });
$('addsite').addEventListener('submit', e => {
  e.preventDefault(); const f = new FormData(e.target);
  prefs.custom.push({id: 'c' + Date.now(), custom: true, name: f.get('name').trim(), lat: +f.get('lat'), lon: +f.get('lon'), drive: +f.get('drive'), elev: +f.get('elev') || 200, dark: .95, note: 'Added on this device.'});
  e.target.reset(); siteList(); save(); run('wx', true); toast('Site added');
});
const redUi = () => { document.documentElement.classList.toggle('red', prefs.red); $('b-red').setAttribute('aria-pressed', prefs.red); };
$('b-red').addEventListener('click', () => { prefs.red = !prefs.red; redUi(); store.set('prefs', prefs); });

// ---------- Views ----------
const VIEWS = ['now', 'map', 'forecast', 'magnetic', 'cameras', 'links'], wide = matchMedia('(min-width:1000px)');
let fitted = false;
function go(v) { if (location.hash.slice(1) === v) view(); else location.hash = v; }
function view() {
  let v = location.hash.slice(1); if (!VIEWS.includes(v)) v = 'now'; if (v === 'map' && wide.matches) v = 'now';
  const ch = document.body.dataset.view !== v; document.body.dataset.view = v;
  document.querySelectorAll('#tabs a').forEach(a => a.hash === '#' + v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  if (ch) scrollTo(0, 0); map.invalidateSize();
  if (!fitted && map.getSize().x) { fitted = true; map.fitBounds(activeSites().filter(s => s.drive <= 80).map(s => [s.lat, s.lon]).concat([[64.84, -147.72]]), {paddingTopLeft: [30, 30], paddingBottomRight: [30, 40], animate: false}); }
  render(); images();
}
addEventListener('hashchange', view); wide.addEventListener('change', view);
$('rank').addEventListener('click', e => { const b = e.target.closest('button'); if (b) openSite(b.dataset.id); });
$('nights').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { night = +b.dataset.n; render(); } });
$('plan').addEventListener('click', e => { const t = +e.target.dataset.t; if (!t) return; go('map'); setTimeout(() => setT(clamp(Math.round((t - Date.now()) / H), 0, +$('slider').max)), 60); });
// ---------- Poker Flat livestream ----------
// Frames are named by the UTC second they were taken, so step back from now until one loads.
const frameUrl = t => { const s = new Date(t).toISOString(); return 'https://allsky.gi.alaska.edu/PKR/tagged_cam/PKR_' + (s.slice(2, 10) + s.slice(11, 19)).replace(/[-:]/g, '') + '.jpg'; };
const tryFrame = t => new Promise(ok => { const i = new Image(), url = frameUrl(t), id = setTimeout(() => ok(null), 8000); i.onload = () => { clearTimeout(id); ok({t, url}); }; i.onerror = () => { clearTimeout(id); ok(null); }; i.src = url; });
let frame = null, frameHold = 0, finding = null;
function liveFrame() {
  const now = Date.now();
  if (frame && now - frame.t < 50000) return Promise.resolve(frame);
  if (now < frameHold || Engine.darkness(now, 65.126, -147.479) < .3) return Promise.resolve(null);
  return finding ||= (async () => {
    const top = Math.floor(now / 1000) * 1000 - 8000;
    for (let k = 0; k < 64; k += 4) {
      const hit = (await Promise.all([0, 1, 2, 3].map(j => tryFrame(top - (k + j) * 1000)))).find(Boolean);
      if (hit) { finding = null; return frame = hit; }
    }
    finding = null; frameHold = Date.now() + 10 * MIN; return null;      // camera off: leave the server alone for a while
  })();
}
async function liveImages(v) {
  const list = document.querySelectorAll(`#v-${v} img[data-live]`); if (!list.length) return;
  const f = await liveFrame();
  list.forEach(i => { if (f) i.src = f.url; else if (i.dataset.src) i.src = i.dataset.src + '?t=' + Math.floor(Date.now() / MIN); i.closest('figure').classList.toggle('bad', !f && !i.dataset.src); });
  document.querySelectorAll('.livecap').forEach(e => { e.textContent = f ? `Livestream, ${fmt({hour: '2-digit', minute: '2-digit', second: '2-digit'}).format(f.t)} Alaska time.` : Engine.darkness(Date.now(), 65.126, -147.479) < .3 ? 'The livestream is off in daylight.' : 'No recent livestream frame found.' + (v === 'now' ? ' Showing the filtered science camera.' : ''); });
}
let imgT = {};
function images() {                      // only load pictures for the open section, at most every 2 minutes
  const v = document.body.dataset.view; if (Date.now() - (imgT[v] || 0) < MIN) return; imgT[v] = Date.now();
  liveImages(v);
  document.querySelectorAll(`#v-${v} img[data-src]:not([data-live])`).forEach(i => { const f = i.closest('figure'); i.onload = () => f.classList.remove('bad'); i.onerror = () => f.classList.add('bad'); i.src = i.dataset.src + (i.dataset.src.includes('?') ? '&t=' : '?t=') + Math.floor(Date.now() / MIN); });
}
$('slider').max = 72;
let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(render, 200); });
addEventListener('online', () => refresh(true)); addEventListener('offline', queue);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { refresh(); images(); queue(); } });
setInterval(() => { if (document.visibilityState === 'visible') { refresh(); images(); queue(); } }, 30000);
redUi(); alertUi(); view(); refresh(true);
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
