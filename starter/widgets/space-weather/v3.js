// Space weather: aurora verdict + Kp gauge (click to pin threshold) + solar wind speed & Bz sparklines (NOAA SWPC)
// Data: products/noaa-planetary-k-index.json, json/rtsw/rtsw_wind_1m.json, json/rtsw/rtsw_mag_1m.json (live). Read-only; refresh 5 min.
// Each feed loads independently; a failed feed is named and the last good data for it is kept.
// Pinned Kp threshold persists in ctx.state.threshold; events: 'click:kp-threshold' (user pin) and 'kp' (new reading).
const B = 'https://services.swpc.noaa.gov/';
const U = { kp: B + 'products/noaa-planetary-k-index.json', wind: B + 'json/rtsw/rtsw_wind_1m.json', mag: B + 'json/rtsw/rtsw_mag_1m.json' };
const NAMES = { kp: 'Kp index', wind: 'Solar wind speed', mag: 'Bz (magnetometer)' };
const ts = (s) => Date.parse(s + 'Z');
const kpCol = (k) => (k < 4 ? '#3fb950' : k < 5 ? '#d9b300' : k < 7 ? '#f0883e' : '#f85149');
const kpLabel = (k) => (k < 4 ? 'Quiet' : k < 5 ? 'Unsettled' : 'Storm G' + Math.min(5, Math.floor(k) - 4));

function verdict(k) {
  const r = Math.floor(k);
  if (r <= 1) return 'Aurora unlikely tonight: only the far north (Arctic Circle, ~66°+ latitude) might see any.';
  if (r === 2) return 'Low chance tonight: visible only from high latitudes (~64°+, northern Scandinavia, Alaska, northern Canada).';
  if (r === 3) return 'Possible tonight in the far north (~60°+: Iceland, northern Scotland, southern Alaska).';
  if (r === 4) return 'Fair chance tonight: aurora may be seen down to ~55° latitude (Scotland, Denmark, Canadian prairies).';
  if (r === 5) return 'Good chance tonight: minor storm, aurora possible to ~51° (northern England, Germany, northern US border states).';
  if (r === 6) return 'Likely tonight: moderate storm, aurora possible to ~48° (northern US, central Europe).';
  if (r === 7) return 'Very likely tonight: strong storm, aurora possible to ~45° (Oregon to New York, southern England, France).';
  return 'Aurora very likely tonight: severe storm, possible to ~40° or lower (southern US, Mediterranean).';
}

function series(rows, field) {
  const cut = Date.now() - 864e5;
  let r = rows.filter((x) => x[field] != null && ts(x.time_tag) >= cut);
  const act = r.filter((x) => x.active);
  if (act.length > 20) r = act;
  r.sort((a, b) => ts(a.time_tag) - ts(b.time_tag));
  const step = Math.max(1, Math.floor(r.length / 144));
  return r.filter((_, i) => i % step === 0 || i === r.length - 1).map((x) => ({ t: ts(x.time_tag), v: x[field] }));
}

function gauge(k, c, th) {
  const a = Math.PI * (1 - Math.min(9, k) / 9), R = 80, cx = 100, cy = 100;
  const pt = (f, r = R) => { const an = Math.PI * (1 - f); return [cx + r * Math.cos(an), cy - r * Math.sin(an)]; };
  const segs = [[0, 4, '#3fb950'], [4, 5, '#d9b300'], [5, 7, '#f0883e'], [7, 9, '#f85149']].map(([s, e, col]) => {
    const [x1, y1] = pt(s / 9), [x2, y2] = pt(e / 9);
    return `<path d="M${x1} ${y1} A${R} ${R} 0 0 1 ${x2} ${y2}" stroke="${col}" stroke-width="12" fill="none" opacity=".4"/>`;
  }).join('');
  let mark = '';
  if (th != null) {
    const [x1, y1] = pt(th / 9, 70), [x2, y2] = pt(th / 9, 92), [tx, ty] = pt(th / 9, 100);
    mark = `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${c.text}" stroke-width="3" stroke-dasharray="4 2"/><text x="${tx}" y="${ty}" text-anchor="middle" font-size="9" fill="${c.text}">${th}</text>`;
  }
  const nx = cx + 64 * Math.cos(a), ny = cy - 64 * Math.sin(a);
  return `<svg id="g" viewBox="0 0 200 120" style="width:100%;max-width:280px;cursor:pointer" role="img" aria-label="Kp ${k}. Click to pin an alert threshold.">${segs}${mark}<line x1="${cx}" y1="${cy}" x2="${nx}" y2="${ny}" stroke="${c.text}" stroke-width="3" stroke-linecap="round"/><circle cx="${cx}" cy="${cy}" r="5" fill="${c.text}"/><text x="${cx}" y="${cy + 16}" text-anchor="middle" font-size="16" font-weight="700" fill="${kpCol(k)}">Kp ${k}</text></svg>`;
}

function spark(pts, c, o) {
  if (!pts || !pts.length) return '<div style="opacity:.6">No data</div>';
  const W = 300, H = 70, vs = pts.map((p) => p.v);
  let lo = Math.min(...vs, o.zero ? 0 : Infinity), hi = Math.max(...vs, o.zero ? 0 : -Infinity);
  if (lo === hi) { lo -= 1; hi += 1; }
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const X = (t) => ((t - t0) / (t1 - t0 || 1)) * W, Y = (v) => H - 4 - ((v - lo) / (hi - lo)) * (H - 8);
  const d = pts.map((p, i) => (i ? 'L' : 'M') + X(p.t).toFixed(1) + ' ' + Y(p.v).toFixed(1)).join('');
  const z = o.zero ? `<line x1="0" x2="${W}" y1="${Y(0)}" y2="${Y(0)}" stroke="${c.grid}" stroke-dasharray="3"/>` : '';
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:70px">${z}<path d="${d}" fill="none" stroke="${o.color}" stroke-width="1.8" vector-effect="non-scaling-stroke"/></svg>`;
}

export async function render(ctx) {
  const m = ctx.mount;
  const old = ctx.state.last || {};
  let data = { kp: old.kp || null, spd: old.spd || [], bz: old.bz || [], at: old.at && typeof old.at === 'object' ? old.at : { kp: old.at || 0, wind: old.at || 0, mag: old.at || 0 } };
  let th = Number.isFinite(ctx.state.threshold) ? ctx.state.threshold : null;
  let errs = {}, busy = true, timer = null, lastEmitted = null;
  const hasAny = () => data.kp || data.spd.length || data.bz.length;
  const payload = () => ({ kp: data.kp ? data.kp.v : null, threshold: th, exceeded: th != null && data.kp ? data.kp.v >= th : false });
  const setTh = (v) => {
    th = v;
    ctx.setState({ threshold: th });
    ctx.emit('click:kp-threshold', payload());
    draw();
  };
  const draw = () => {
    const c = ctx.theme.colors;
    const latest = Math.max(data.at.kp || 0, data.at.wind || 0, data.at.mag || 0);
    const age = latest ? Math.round((Date.now() - latest) / 60000) : null;
    const k = data.kp ? data.kp.v : null;
    const failed = Object.keys(errs);
    const errHtml = failed.length ? `<div role="alert" style="font-size:12px;color:#f85149;margin-bottom:8px">${failed.map((f) => `${NAMES[f]} feed failed (${errs[f]})${(f === 'kp' ? data.kp : f === 'wind' ? data.spd.length : data.bz.length) ? ', showing last data' : ''}`).join(' · ')}</div>` : '';
    const vcol = k == null ? c.grid : kpCol(k);
    const ver = `<div style="border-left:4px solid ${vcol};background:${vcol}22;padding:8px 10px;margin-bottom:10px;border-radius:4px;font-weight:600;font-size:14px">${k == null ? (errs.kp ? 'Aurora verdict unavailable: Kp feed failed.' : 'Aurora verdict loading…') : verdict(k)}</div>`;
    let body;
    if (!hasAny()) body = `<div style="padding:20px;text-align:center">${failed.length ? 'No data available.' : 'Loading space weather…'}</div>`;
    else {
      const spd = data.spd, bz = data.bz;
      const ls = spd.length ? spd[spd.length - 1].v : null, lb = bz.length ? bz[bz.length - 1].v : null;
      const btn = 'min-height:44px;min-width:44px;cursor:pointer';
      const thLine = th == null ? 'Click the gauge to pin a Kp alert threshold.' : (k != null && k >= th ? `<b style="color:#f85149">Threshold Kp ≥ ${th} reached</b>` : `Alert at Kp ≥ ${th}${k != null ? ' · not reached' : ''}`);
      body = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px">
<section style="text-align:center"><div style="font-size:12px;opacity:.7">Planetary Kp (3-hour)</div>${k == null ? 'No Kp data' : gauge(k, c, th) + `<div style="color:${kpCol(k)};font-weight:600">${kpLabel(k)}</div>`}
<div style="font-size:12px;margin:4px 0" aria-live="polite">${thLine}</div>
<div style="display:flex;gap:6px;justify-content:center;align-items:center"><button id="tm" aria-label="Lower threshold" style="${btn}">−</button><button id="tp" aria-label="Raise threshold" style="${btn}">+</button><button id="tc" aria-label="Clear threshold" style="${btn}" ${th == null ? 'disabled' : ''}>Clear</button></div></section>
<section><div style="display:flex;justify-content:space-between;font-size:12px"><span style="opacity:.7">Solar wind speed · 24 h</span><b>${ls == null ? '—' : Math.round(ls) + ' km/s'}</b></div>${spark(spd, c, { color: '#4c9aff' })}
<div style="display:flex;justify-content:space-between;font-size:12px;margin-top:10px"><span style="opacity:.7">Bz (GSM) · 24 h</span><b style="color:${lb != null && lb < -5 ? '#f85149' : 'inherit'}">${lb == null ? '—' : lb.toFixed(1) + ' nT'}</b></div>${spark(bz, c, { color: '#c678dd', zero: true })}
<div style="font-size:11px;opacity:.6">Sustained southward (negative) Bz drives geomagnetic storms.</div></section></div>`;
    }
    const foot = age != null ? `Updated ${age < 1 ? 'just now' : age + ' min ago'}${age > 30 ? ' · STALE' : ''}` : '';
    m.innerHTML = `<div style="box-sizing:border-box;width:100%;height:100%;overflow:auto;padding:12px;color:${c.text};background:${c.background};font-family:system-ui,sans-serif">
<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><b>Space weather</b><button id="r" aria-label="Refresh" style="min-height:44px;min-width:44px;cursor:pointer">${busy ? '…' : '⟳'}</button></div>${ver}${errHtml}${body}
<div style="font-size:11px;opacity:.6;margin-top:8px">${foot} · Source: NOAA SWPC · Verdict is a rough guide based on Kp; clouds and moonlight matter.</div></div>`;
    m.querySelector('#r').onclick = load;
    const g = m.querySelector('#g');
    if (g) g.onclick = (e) => {
      const r = g.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * 200, y = ((e.clientY - r.top) / r.height) * 120;
      const ang = Math.min(Math.PI, Math.max(0, Math.atan2(100 - y, x - 100)));
      const v = Math.round((1 - ang / Math.PI) * 9);
      setTh(v === th ? null : v);
    };
    const tm = m.querySelector('#tm'), tp = m.querySelector('#tp'), tc = m.querySelector('#tc');
    if (tm) tm.onclick = () => setTh(Math.max(0, (th ?? 5) - 1));
    if (tp) tp.onclick = () => setTh(Math.min(9, (th ?? 4) + 1));
    if (tc) tc.onclick = () => setTh(null);
  };
  async function get(u) {
    const r = await ctx.data.http({ url: u, timeoutMs: 30000, cacheSeconds: 60 });
    if (r.status !== 200 || !Array.isArray(r.data)) throw new Error('HTTP ' + r.status);
    return r.data;
  }
  async function load() {
    busy = true; draw();
    const jobs = {
      kp: async () => { const kp = await get(U.kp); const kl = kp[kp.length - 1]; if (!kl) throw new Error('empty'); data.kp = { v: Number(kl.Kp), t: kl.time_tag }; },
      wind: async () => { const s = series(await get(U.wind), 'proton_speed'); if (!s.length) throw new Error('no recent data'); data.spd = s; },
      mag: async () => { const s = series(await get(U.mag), 'bz_gsm'); if (!s.length) throw new Error('no recent data'); data.bz = s; },
    };
    const keys = Object.keys(jobs);
    const res = await Promise.allSettled(keys.map((k) => jobs[k]()));
    errs = {};
    res.forEach((r, i) => { if (r.status === 'fulfilled') data.at[keys[i]] = Date.now(); else errs[keys[i]] = (r.reason && r.reason.message) || String(r.reason); });
    ctx.setState({ last: data });
    if (data.kp && data.kp.v !== lastEmitted) { lastEmitted = data.kp.v; ctx.emit('kp', payload()); }
    if (ctx.glance && data.kp) ctx.glance.set({ template: 'metric', title: 'Kp index', value: String(data.kp.v), subtitle: kpLabel(data.kp.v), staleAfter: 1800 }).catch(() => {});
    busy = false; draw();
  }
  draw();
  const start = () => { clearInterval(timer); timer = setInterval(() => { if (!ctx.paused) load(); }, 300000); };
  start();
  ctx.onPause(() => clearInterval(timer));
  ctx.onResume(() => { load(); start(); });
  ctx.onThemeChange(draw);
  ctx.onCleanup(() => clearInterval(timer));
  load();
}
