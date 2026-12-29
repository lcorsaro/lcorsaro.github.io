// GPOE Aurora prediction engine. Pure functions, no page access, so it can be tested in Node.
// All times are milliseconds UTC.
const Engine = (() => {
  const R = Math.PI / 180, MIN = 6e4, H = 36e5;
  const L1_KM = 1.5e6;
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  const num = x => { if (x == null || x === '') return null; const v = +x; return Number.isFinite(v) && v > -9000 ? v : null; };
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
  const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
  const utc = s => Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z');
  const interp = (xs, ys, x) => {
    if (x <= xs[0]) return ys[0];
    for (let i = 1; i < xs.length; i++) if (x <= xs[i]) return ys[i-1] + (ys[i] - ys[i-1]) * (x - xs[i-1]) / (xs[i] - xs[i-1]);
    return ys[ys.length - 1];
  };

  // ---------- Sky geometry ----------
  const days = t => (t - 946728000000) / 864e5;             // since J2000
  function eq(lam, bet) {
    const e = 23.439 * R;
    return {ra: Math.atan2(Math.sin(lam) * Math.cos(e) - Math.tan(bet) * Math.sin(e), Math.cos(lam)),
            dec: Math.asin(Math.sin(bet) * Math.cos(e) + Math.cos(bet) * Math.sin(e) * Math.sin(lam))};
  }
  function sunEcl(d) { const g = (357.529 + 0.98560028 * d) * R; return (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * R; }
  const gmst = d => (18.697374558 + 24.06570982441908 * d) * 15 * R;
  function alt(p, d, lat, lon) {
    const ha = gmst(d) + lon * R - p.ra;
    return Math.asin(Math.sin(lat * R) * Math.sin(p.dec) + Math.cos(lat * R) * Math.cos(p.dec) * Math.cos(ha)) / R;
  }
  const sunAlt = (t, lat, lon) => { const d = days(t); return alt(eq(sunEcl(d), 0), d, lat, lon); };
  function moon(t, lat, lon) {
    const d = days(t), M = (134.963 + 13.064993 * d) * R, F = (93.272 + 13.22935 * d) * R;
    const lam = (218.316 + 13.176396 * d + 6.289 * Math.sin(M)) * R, bet = 5.128 * Math.sin(F) * R;
    const el = Math.acos(clamp(Math.cos(bet) * Math.cos(lam - sunEcl(d)), -1, 1));
    return {alt: alt(eq(lam, bet), d, lat, lon), illum: (1 - Math.cos(el)) / 2};
  }

  // ---------- Magnetic coordinates (centred dipole, 2025 pole) ----------
  const PLA = 80.8 * R, PLO = -72.8 * R;
  function mag(lat, lon) {
    const a = lat * R, l = lon * R - PLO;
    return {lat: Math.asin(clamp(Math.sin(a) * Math.sin(PLA) + Math.cos(a) * Math.cos(PLA) * Math.cos(l), -1, 1)) / R,
            lon: Math.atan2(Math.cos(a) * Math.sin(l), Math.cos(a) * Math.sin(PLA) * Math.cos(l) - Math.sin(a) * Math.cos(PLA)) / R};
  }
  function sunMagLon(t) {
    const d = days(t), s = eq(sunEcl(d), 0);
    return mag(s.dec / R, (s.ra - gmst(d)) / R).lon;
  }
  const mlt = (mlon, sml) => (((12 + (mlon - sml) / 15) % 24) + 24) % 24;

  // ---------- Auroral oval from Kp ----------
  const AMP_K = [0, 1, 2, 3, 4, 5, 6, 9], AMP_P = [.24, .42, .58, .72, .82, .9, .95, .98];
  const amp = kp => interp(AMP_K, AMP_P, kp);
  // 0..1 intensity directly above a point
  function oval(mlat, m, kp) {
    const sh = 2.5 * (1 - Math.cos(m * 15 * R));
    const eb = 66.5 - 2.05 * kp + sh, pb = 70 + 0.3 * kp + sh;
    const dm = Math.min(Math.abs(m - 23.3), 24 - Math.abs(m - 23.3));
    return amp(kp) * smooth(eb, eb + 2.5, mlat) * (1 - smooth(pb - 1, pb + 3, mlat)) * (0.45 + 0.55 * Math.exp(-(dm * dm) / (2 * 3.5 * 3.5)));
  }
  const REACH = [[-3, .7], [-1.5, 1], [0, 1], [1.5, 1], [3, .75], [4.5, .5], [6, .3]];
  // 0..1 strength of what can be seen from a point, including toward the horizon
  function visible(lat, lon, t, kp) {
    const g = mag(lat, lon), m = mlt(g.lon, sunMagLon(t));
    return Math.max(...REACH.map(([d, w]) => w * oval(g.lat + d, m, kp)));
  }

  // ---------- Solar wind ----------
  function kpNewell(v, n, by, bz) {
    const bt = Math.hypot(by, bz), th = Math.atan2(Math.abs(by), bz);
    const phi = Math.pow(v, 4 / 3) * Math.pow(bt, 2 / 3) * Math.pow(Math.sin(th / 2), 8 / 3);
    return clamp(0.05 + 2.244e-4 * phi + 2.844e-6 * Math.sqrt(n) * v * v, 0, 9);
  }
  function pickSource(rows, key) {
    const ok = rows.filter(r => num(r[key]) != null);
    if (!ok.length) return [];
    const newest = f => Math.max(...f.map(r => utc(r.time_tag)));
    const act = ok.filter(r => r.active);
    if (act.length && newest(ok) - newest(act) < 15 * MIN) return act;
    const by = {}; ok.forEach(r => (by[r.source] ||= []).push(r));
    return Object.values(by).sort((a, b) => newest(b) - newest(a))[0];
  }
  // Two raw NOAA lists in, one 5-minute series out, each point stamped with its arrival at Earth
  function solarWind(magRows, windRows) {
    const m = pickSource(magRows, 'bz_gsm'), w = pickSource(windRows, 'proton_speed'), bins = new Map();
    const put = (r, ks) => {
      const k = Math.floor(utc(r.time_tag) / (5 * MIN)) * 5 * MIN;
      if (!bins.has(k)) bins.set(k, {});
      const b = bins.get(k);
      for (const [to, from] of ks) { const v = num(r[from]); if (v != null) (b[to] ||= []).push(v); }
    };
    m.forEach(r => put(r, [['bz', 'bz_gsm'], ['by', 'by_gsm'], ['bt', 'bt']]));
    w.forEach(r => put(r, [['v', 'proton_speed'], ['n', 'proton_density']]));
    const s = [...bins].sort((a, b) => a[0] - b[0]).map(([t, b]) => ({t, bz: b.bz && mean(b.bz), by: b.by && mean(b.by), bt: b.bt && mean(b.bt), v: b.v && mean(b.v), n: b.n && mean(b.n)}));
    let v = null, n = null, last = 0;
    for (const p of s) {
      if (p.v != null) { v = p.v; p.fresh = true; } if (p.n != null) n = p.n;
      p.v = v; p.n = n ?? 5;
      p.arr = v ? Math.max(last, p.t + L1_KM / v * 1000) : null; if (p.arr) last = p.arr;
    }
    s.forEach((p, i) => {                                       // Kp-equivalent from a 30-minute trailing mean
      const w = s.slice(Math.max(0, i - 5), i + 1).filter(q => q.bz != null && q.v != null && p.t - q.t <= 25 * MIN);
      if (w.length < 3) return;
      p.kp = kpNewell(mean(w.map(q => q.v)), mean(w.map(q => q.n)), mean(w.map(q => q.by ?? 0)), mean(w.map(q => q.bz)));
    });
    return {source: (m[0] || w[0] || {}).source || null, pts: s.filter(p => p.bz != null || p.fresh)};
  }

  // ---------- Kp at any time ----------
  // f: NOAA forecast rows [{t, kp, kind}], sw: solarWind(), est: latest estimated Kp {t, kp}
  function kpAt(t, now, {sw, f, est}) {
    const row = f && f.filter(r => r.t <= t && t < r.t + 3 * H)[0];
    const base = row ? row.kp : (est && now - est.t < 3 * H ? est.kp : null);
    const p = sw ? sw.pts.filter(q => q.kp != null && q.arr) : [];
    if (p.length) {
      const last = p[p.length - 1];
      if (now - last.t < 45 * MIN) {
        if (t <= last.arr) { let b = p[0]; for (const q of p) if (Math.abs(q.arr - t) < Math.abs(b.arr - t)) b = q; if (Math.abs(b.arr - t) < 20 * MIN) return b.kp; }
        else { const w = Math.exp(-(t - last.arr) / (2 * H)); return base == null ? (w > .3 ? last.kp : null) : w * last.kp + (1 - w) * base; }
      }
    }
    return base;
  }
  // The biggest rise that is already measured at L1 but has not reached Earth yet
  function incoming(now, sw) {
    if (!sw) return null;
    const p = sw.pts.filter(q => q.kp != null && q.arr);
    if (!p.length || now - p[p.length - 1].t > 30 * MIN) return null;
    const cur = p.filter(q => q.arr <= now).pop(), ahead = p.filter(q => q.arr > now);
    if (!ahead.length) return null;
    const top = ahead.reduce((a, b) => b.kp > a.kp ? b : a), from = cur ? cur.kp : ahead[0].kp;
    const first = ahead.find(q => q.kp >= from + 0.5 * (top.kp - from)) || top;
    return {kp: top.kp, t: first.arr, from, until: ahead[ahead.length - 1].arr, rising: top.kp >= 3 && top.kp - from >= 0.7};
  }
  // Energy loading: southward field that has been arriving for a while
  function loading(now, sw) {
    if (!sw) return {primed: false, bz: null};
    const w = sw.pts.filter(q => q.arr && q.bz != null && q.arr <= now + 5 * MIN && q.arr > now - 45 * MIN);
    const bz = mean(w.map(q => q.bz));
    return {primed: w.length >= 5 && bz < -3, bz};
  }

  // ---------- Local magnetometer (College, Fairbanks) ----------
  function substorm(now, series) {                              // series [{t, h}]
    const s = (series || []).filter(p => p.h != null);
    if (s.length < 60) return null;
    const last = s[s.length - 1];
    if (now - last.t > 60 * MIN) return null;
    const base = median(s.filter(p => p.t > last.t - 8 * H).map(p => p.h));
    const cur = mean(s.slice(-3).map(p => p.h)), w = s.filter(p => p.t > last.t - 20 * MIN);
    const drop = cur - Math.max(...w.map(p => p.h)), dev = cur - base;
    const phase = drop < -80 && dev < -60 ? 'onset' : dev < -150 ? 'active' : Math.abs(dev) > 80 ? 'unsettled' : 'quiet';
    return {t: last.t, base, dev, drop, phase};
  }

  // ---------- OVATION ----------
  function ovationGrid(d) {
    const g = new Uint8Array(360 * 181);
    for (const [lo, la, v] of d.coordinates) g[(((lo % 360) + 360) % 360) * 181 + la + 90] = v;
    return {t: utc(d['Forecast Time']), g};
  }
  function ovationAt(o, lat, lon) {
    const x = ((lon % 360) + 360) % 360, y = clamp(lat + 90, 0, 179.999), i = Math.floor(x), j = Math.floor(y), a = x - i, b = y - j;
    const q = (ii, jj) => o.g[(ii % 360) * 181 + jj];
    return (1-a)*(1-b)*q(i,j) + a*(1-b)*q(i+1,j) + (1-a)*b*q(i,j+1) + a*b*q(i+1,j+1);
  }
  const ovationSeen = (o, lat, lon) => Math.max(ovationAt(o, lat, lon), ovationAt(o, lat + 1, lon), .8 * ovationAt(o, lat + 2.5, lon), .5 * ovationAt(o, lat + 4, lon));

  // ---------- Weather ----------
  // One Open-Meteo location to an hourly list
  const VARS = {total: 'cloud_cover', low: 'cloud_cover_low', mid: 'cloud_cover_mid', high: 'cloud_cover_high', snow: 'snowfall', precip: 'precipitation', temp: 'temperature_2m', wind: 'wind_speed_10m'};
  function weather(loc) {
    const h = loc.hourly;
    return h.time.map((s, i) => {
      const o = {t: typeof s === 'number' ? s * 1000 : utc(s)};
      for (const k in VARS) {
        o[k] = h[VARS[k]] ? num(h[VARS[k]][i]) : null;
      }
      o.rain = o.precip == null ? null : Math.max(0, o.precip - (o.snow || 0) / 0.7);   // 1 mm water is about 0.7 cm snow
      return o;
    });
  }
  function wxAt(w, t) {
    if (!w || !w.length || t < w[0].t - H || t > w[w.length - 1].t + H) return null;
    const i = clamp(Math.floor((t - w[0].t) / H), 0, w.length - 1), a = w[i], b = w[Math.min(i + 1, w.length - 1)], f = clamp((t - a.t) / H), o = {t};
    for (const k of ['total', 'low', 'mid', 'high', 'snow', 'rain', 'temp', 'wind']) o[k] = a[k] == null ? b[k] : b[k] == null ? a[k] : a[k] + (b[k] - a[k]) * f;
    return o;
  }
  // 0..1 share of the aurora that gets through
  function clear(w, elev = 200) {
    if (!w) return null;
    let c;
    if (w.low != null && w.mid != null && w.high != null) {
      c = (1 - .95 * w.low / 100) * (1 - .9 * w.mid / 100) * (1 - .5 * w.high / 100);
      if (w.total != null) c = Math.min(c, 1 - .45 * w.total / 100);
    } else if (w.total != null) c = 1 - .92 * w.total / 100;
    else return null;
    if ((w.snow || 0) > .05 || (w.rain || 0) > .1) c *= .5;
    if (w.temp != null && w.temp < -32 && elev < 250) c *= .75;   // ice fog in the valley
    return clamp(c);
  }

  // ---------- Score ----------
  const darkness = (t, lat, lon) => 1 - smooth(-11, -6, sunAlt(t, lat, lon));
  // What someone reported from the Poker Flat camera: counts for 45 minutes, for times up to 90 minutes ahead
  const camOn = (D, now, t) => D.cam && now - D.cam.t < 45 * MIN && t - now < 90 * MIN ? D.cam : null;
  function camSky(c, site, cam) {
    if (c == null || !cam || cam.v === 'quiet') return c;
    const km = Math.hypot((site.lat - 65.126) * 111, (site.lon + 147.479) * 46.8), w = Math.exp(-km / 25);
    return c + ((cam.v === 'aurora' ? Math.max(c, .9) : Math.min(c, .1)) - c) * w;
  }
  // Aurora strength at a place and time, 0..1, before clouds and daylight
  function strength(site, t, now, D) {
    const kp = kpAt(t, now, D);
    if (kp == null) return null;
    const lead = t - now;
    // Activity tends to persist: do not let the forecast drop straight below what was just observed
    const seen = D.hp && now - D.hp.t < 2.5 * H ? D.hp.kp - .7 * Math.max(0, lead) / H : 0;
    let a = visible(site.lat, site.lon, t, Math.max(kp, seen));
    if (D.ov && Math.abs(t - D.ov.t) < 50 * MIN) a = .6 * a + .4 * clamp(ovationSeen(D.ov, site.lat, site.lon) / 50);
    if (D.sub && lead < 60 * MIN) {
      if (D.sub.phase === 'onset') a = Math.max(a, .95 - .3 * clamp(lead / (60 * MIN)));
      else if (D.sub.phase === 'active') a = Math.max(a, .8 - .3 * clamp(lead / (60 * MIN)));
    }
    if (D.load && D.load.primed && lead < 75 * MIN) a = Math.min(1, a + .08);
    const cam = camOn(D, now, t);
    if (cam && cam.v === 'aurora') a = Math.max(a, .95 - .35 * clamp(lead / (90 * MIN)));
    if (cam && cam.v === 'quiet' && lead < 30 * MIN) a = Math.min(a, .3);
    return a;
  }
  function score(site, t, now, D) {
    const a = strength(site, t, now, D), w = wxAt(D.wx && D.wx[site.id], t), c = camSky(clear(w, site.elev), site, camOn(D, now, t)), d = darkness(t, site.lat, site.lon);
    if (a == null || c == null) return {t, a, c, d, w, s: null};
    const mo = moon(t, site.lat, site.lon);
    return {t, a, c, d, w, s: Math.round(100 * a * c * d * site.dark * (1 - (mo.alt > 0 ? .12 * mo.illum : 0)))};
  }
  // Score for leaving Fairbanks now: averaged over the 90 minutes after arrival
  function leaveNow(site, now, D) {
    const arrive = now + site.drive * MIN, xs = [0, 30, 60, 90].map(m => score(site, arrive + m * MIN, now, D));
    if (xs.some(x => x.s == null)) return {site, arrive, s: null, at: xs[0]};
    return {site, arrive, s: Math.round(mean(xs.map(x => x.s))), a: mean(xs.map(x => x.a)), c: mean(xs.map(x => x.c)), d: mean(xs.map(x => x.d)), at: xs[0]};
  }
  const rank = (r, w) => r.s == null ? -99 : r.s - w * r.site.drive;
  function windowBest(sites, from, to, now, D) {
    let best = null;
    for (const site of sites) for (let t = Math.ceil(from / (H / 2)) * H / 2; t <= to; t += H / 2) {
      const x = score(site, t, now, D);
      if (x.s != null && (!best || x.s - .08 * site.drive > best.x.s - .08 * best.site.drive)) best = {site, x};
    }
    if (!best) return null;
    let a = best.x.t, b = a;
    const ok = t => t >= from && t <= to && (score(best.site, t, now, D).s ?? 0) >= .8 * best.x.s;
    while (ok(a - H / 2)) a -= H / 2; while (ok(b + H / 2)) b += H / 2;
    return {site: best.site, s: best.x.s, x: best.x, from: a, to: b + H / 2};
  }

  const GO = 45, MAYBE = 25, level = s => s == null ? 'none' : s >= GO ? 'good' : s >= MAYBE ? 'maybe' : 'no';
  function verdict(sites, now, D) {
    const hurry = D.sub && (D.sub.phase === 'onset' || D.sub.phase === 'active') ? .4 : .08;   // a substorm fades fast, so near beats perfect
    const rows = sites.map(s => leaveNow(s, now, D)).sort((a, b) => rank(b, hurry) - rank(a, hurry));
    const best = rows[0], inc = incoming(now, D.sw), next = windowBest(sites, now, now + 24 * H, now, D);
    const out = {rows, best, inc, next, load: D.load, sub: D.sub};
    if (!best || best.s == null) return {...out, state: 'nodata'};
    const active = D.sub && (D.sub.phase === 'onset' || D.sub.phase === 'active');
    if (best.s >= GO) return {...out, state: 'go', why: active ? 'substorm' : inc && inc.rising ? 'incoming' : 'odds'};
    const dark = best.d > .5, open = rows.filter(r => r.c > .4);
    if (dark && open.length && ((inc && inc.rising) || (D.load && D.load.primed) || active)) return {...out, state: 'ready', why: inc && inc.rising ? 'incoming' : active ? 'substorm' : 'loading', best: open[0]};
    if (dark && best.a >= .5 && best.c < .4 && !(next && next.s >= GO)) return {...out, state: 'cloud', best: [...rows].sort((a, b) => b.c - a.c)[0]};
    if (best.s >= MAYBE && !(next && next.s >= GO)) return {...out, state: 'maybenow'};
    if (next && next.s >= MAYBE) return {...out, state: next.s >= GO ? 'wait' : 'maybe'};
    return {...out, state: 'quiet'};
  }

  // ---------- NOAA text and Kp lists ----------
  const kpForecast = rows => (Array.isArray(rows[0]) ? rows.slice(1).map(r => ({time_tag: r[0], kp: r[1], observed: r[2]})) : rows)
    .map(r => ({t: utc(r.time_tag), kp: num(r.kp ?? r.Kp), kind: r.observed})).filter(r => r.kp != null);
  function outlook27(txt) {
    const out = [], mo = 'JanFebMarAprMayJunJulAugSepOctNovDec';
    for (const m of txt.matchAll(/^\s*(\d{4})\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d+)\s+(\d+)\s+(\d+)/gm)) out.push({t: Date.UTC(+m[1], mo.indexOf(m[2]) / 3, +m[3]), a: +m[5], kp: +m[6]});
    return out;
  }

  return {MIN, H, GO, MAYBE, level, clamp, num, mean, utc, sunAlt, moon, mag, mlt, sunMagLon, oval, visible, kpNewell, solarWind, kpAt, incoming, loading, substorm,
    ovationGrid, ovationAt, ovationSeen, weather, wxAt, clear, darkness, strength, score, leaveNow, windowBest, verdict, kpForecast, outlook27};
})();
if (typeof module !== 'undefined') module.exports = Engine;
