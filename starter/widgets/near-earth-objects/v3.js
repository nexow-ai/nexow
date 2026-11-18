// NASA NeoWs weekly close approaches: radial chart, click for details, sort toggle (persisted), cached, friendly 429.
// Design: read-only; source NASA NeoWs feed (DEMO_KEY); units lunar distances / km/s / m; period 7 days from today; stale data kept on error.
export async function render(ctx) {
  const c = ctx.theme.colors;
  const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  ctx.mount.innerHTML = `<div style="padding:12px;color:${c.text};font:14px sans-serif">Loading asteroids…</div>`;
  const iso = d => d.toISOString().slice(0, 10);
  const start = new Date(), end = new Date(Date.now() + 6 * 864e5);
  let rows = ctx.state.rows || null, at = ctx.state.at || null, err = null;
  let sort = ctx.state.sort === 'size' ? 'size' : 'distance';
  let sel = null;
  // glance.set returns a promise that may reject (e.g. signed out): always attach a catch handler.
  function publishGlance() {
    try {
      const p = ctx.glance?.set({ template: 'metric', title: 'Asteroids this week', value: String(rows.length), subtitle: rows.filter(x => x.h).length + ' hazardous', accent: 'orange', staleAfter: 3600 });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) { /* ignore */ }
  }
  if (rows) draw();
  async function load() {
    try {
      const r = await ctx.data.http({ url: `https://api.nasa.gov/neo/rest/v1/feed?start_date=${iso(start)}&end_date=${iso(end)}&api_key=DEMO_KEY`, cacheSeconds: 3600 });
      if (r.status !== 200 || !r.data?.near_earth_objects) throw new Error(r.status === 429 ? 'NASA\'s shared DEMO_KEY is rate limited right now (HTTP 429). Please try again in a while.' : 'NASA API error ' + r.status);
      const out = [];
      for (const day of Object.values(r.data.near_earth_objects)) for (const a of day) {
        const ca = a.close_approach_data?.[0]; if (!ca) continue;
        const m = a.estimated_diameter?.meters || {};
        out.push({ n: a.name, h: !!a.is_potentially_hazardous_asteroid, ld: +ca.miss_distance.lunar, d: ((m.estimated_diameter_min + m.estimated_diameter_max) / 2) || 0, v: +ca.relative_velocity?.kilometers_per_second || 0, t: ca.close_approach_date_full || ca.close_approach_date, ts: ca.epoch_date_close_approach || 0 });
      }
      rows = out; at = Date.now(); err = null;
      ctx.setState({ rows: rows.slice(0, 300), at });
      publishGlance();
    } catch (e) { err = e.message; }
    draw();
  }
  function draw() {
    const W = 400, R = 180, cx = 200, cy = 200;
    if (!rows) { ctx.mount.innerHTML = `<div style="padding:12px;color:${c.down}">${esc(err || 'No data')}</div>`; return; }
    if (!rows.length) { ctx.mount.innerHTML = `<div style="padding:12px;color:${c.text}">No close approaches this week.</div>`; return; }
    const list = rows.slice().sort(sort === 'size' ? (a, b) => b.d - a.d : (a, b) => a.ld - b.ld);
    const maxLd = Math.max(20, ...rows.map(r => r.ld)), rs = Math.sqrt;
    const rad = ld => 14 + (rs(ld) / rs(maxLd)) * (R - 14);
    const t0 = start.getTime(), span = 7 * 864e5;
    let s = '';
    for (const ld of [1, 5, 10, 20, 50, 100, 200].filter(v => v < maxLd)) s += `<circle cx="${cx}" cy="${cy}" r="${rad(ld)}" fill="none" stroke="${c.grid}"/><text x="${cx + 3}" y="${cy - rad(ld) - 2}" font-size="9" fill="${c.text}" opacity=".7">${ld} LD</text>`;
    s += `<circle cx="${cx}" cy="${cy}" r="8" fill="#3b82f6"/>`;
    list.forEach((r, i) => {
      const a = (((r.ts - t0) % span + span) % span / span) * 2 * Math.PI - Math.PI / 2;
      const rr = Math.max(2, Math.min(14, 2 + rs(r.d) / 3));
      const on = sel === r.n;
      s += `<circle data-i="${i}" cx="${cx + rad(r.ld) * Math.cos(a)}" cy="${cy + rad(r.ld) * Math.sin(a)}" r="${rr}" fill="${r.h ? '#ef4444' : c.accent}" fill-opacity=".8" stroke="${on ? c.text : 'none'}" stroke-width="2" style="cursor:pointer"><title>${esc(r.n)}</title></circle>`;
    });
    const hz = rows.filter(r => r.h).length;
    const cur = list.find(r => r.n === sel);
    const btn = (k, l) => `<button data-s="${k}" style="min-height:36px;padding:0 12px;border:1px solid ${c.grid};border-radius:6px;background:${sort === k ? c.accent : 'transparent'};color:${sort === k ? '#fff' : c.text};cursor:pointer">${l}</button>`;
    ctx.mount.innerHTML = `<div style="padding:8px;color:${c.text};font:13px sans-serif;height:100%;overflow:auto;box-sizing:border-box">
      <div><b>${rows.length}</b> approaches ${iso(start)} → ${iso(end)} · <span style="color:#ef4444">${hz} hazardous</span></div>
      <div style="margin:6px 0;display:flex;gap:6px;align-items:center">Sort: ${btn('distance', 'Distance')}${btn('size', 'Size')}</div>
      <svg viewBox="0 0 ${W} ${W}" style="width:100%;max-height:60vh" role="img" aria-label="Radial chart of asteroid close approaches"><g>${s}</g></svg>
      <div style="padding:8px;border:1px solid ${c.grid};border-radius:6px;margin:6px 0">${cur ? `<b>${esc(cur.n)}</b>${cur.h ? ' <span style="color:#ef4444">· potentially hazardous</span>' : ''}<br>Speed: ${cur.v.toFixed(2)} km/s (${Math.round(cur.v * 3600).toLocaleString()} km/h)<br>Size: ~${Math.round(cur.d)} m<br>Approach: ${esc(cur.t)}<br>Distance: ${cur.ld.toFixed(2)} LD` : 'Click an asteroid dot or row for details.'}</div>
      <div>${list.slice(0, 30).map((r, i) => `<div data-i="${i}" style="display:flex;justify-content:space-between;gap:8px;min-height:32px;align-items:center;cursor:pointer;border-bottom:1px solid ${c.grid};${sel === r.n ? 'font-weight:700' : ''}"><span style="color:${r.h ? '#ef4444' : c.text}">${esc(r.n)}</span><span>${r.ld.toFixed(1)} LD · ${Math.round(r.d)} m</span></div>`).join('')}</div>
      <div style="opacity:.7;font-size:12px;margin-top:6px">Radius = miss distance (LD, sqrt scale) · angle = time across 7 days · dot size = est. diameter · red = hazardous. Updated ${at ? new Date(at).toLocaleString() : ''}${err ? ` · <span style="color:${c.down}">showing cached data: ${esc(err)}</span>` : ''}</div></div>`;
    ctx.mount.querySelectorAll('[data-s]').forEach(b => b.onclick = () => { sort = b.dataset.s; ctx.setState({ sort }); draw(); });
    ctx.mount.querySelectorAll('[data-i]').forEach(e => e.onclick = () => { sel = list[+e.dataset.i].n; draw(); });
  }
  await load();
  const off = ctx.onResume(load); ctx.onCleanup(off);
}
