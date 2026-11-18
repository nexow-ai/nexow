// NASA NeoWs weekly close approaches as radial chart (SVG). Cached via ctx.state.
// Design: read-only; source NASA NeoWs feed (DEMO_KEY); units lunar distances; period 7 days from today; stale data kept on error.
export async function render(ctx) {
  const c = ctx.theme.colors;
  ctx.mount.innerHTML = `<div style="padding:12px;color:${c.text};font:14px sans-serif">Loading asteroids…</div>`;
  const iso = d => d.toISOString().slice(0, 10);
  const start = new Date(), end = new Date(Date.now() + 6 * 864e5);
  let rows = ctx.state.rows || null, at = ctx.state.at || null, err = null;
  if (rows) draw();
  async function load() {
    try {
      const r = await ctx.data.http({ url: `https://api.nasa.gov/neo/rest/v1/feed?start_date=${iso(start)}&end_date=${iso(end)}&api_key=DEMO_KEY`, cacheSeconds: 3600 });
      if (r.status !== 200 || !r.data?.near_earth_objects) throw new Error(r.status === 429 ? 'NASA DEMO_KEY rate limit reached (HTTP 429). Try again later.' : 'NASA API error ' + r.status);
      rows = [];
      for (const day of Object.values(r.data.near_earth_objects)) for (const a of day) {
        const ca = a.close_approach_data?.[0]; if (!ca) continue;
        const m = a.estimated_diameter?.meters || {};
        rows.push({ n: a.name, h: !!a.is_potentially_hazardous_asteroid, ld: +ca.miss_distance.lunar, d: ((m.estimated_diameter_min + m.estimated_diameter_max) / 2) || 0, t: ca.close_approach_date_full || ca.close_approach_date, ts: ca.epoch_date_close_approach || 0 });
      }
      at = Date.now(); err = null;
      ctx.setState({ rows: rows.slice(0, 300), at });
    } catch (e) { err = e.message; }
    draw();
  }
  function draw() {
    const W = 400, R = 180, cx = 200, cy = 200;
    if (!rows) { ctx.mount.innerHTML = `<div style="padding:12px;color:${c.down}">${err}</div>`; return; }
    if (!rows.length) { ctx.mount.innerHTML = `<div style="padding:12px;color:${c.text}">No close approaches this week.</div>`; return; }
    const maxLd = Math.max(20, ...rows.map(r => r.ld)), rs = Math.sqrt;
    const rad = ld => 14 + (rs(ld) / rs(maxLd)) * (R - 14);
    const t0 = start.getTime(), span = 7 * 864e5;
    let s = '';
    for (const ld of [1, 5, 10, 20, 50, 100, 200].filter(v => v < maxLd)) s += `<circle cx="${cx}" cy="${cy}" r="${rad(ld)}" fill="none" stroke="${c.grid}"/><text x="${cx + 3}" y="${cy - rad(ld) - 2}" font-size="9" fill="${c.text}" opacity=".7">${ld} LD</text>`;
    s += `<circle cx="${cx}" cy="${cy}" r="8" fill="#3b82f6"/>`;
    rows.forEach(r => {
      const a = (((r.ts - t0) % span + span) % span / span) * 2 * Math.PI - Math.PI / 2;
      const rr = Math.max(2, Math.min(14, 2 + rs(r.d) / 3));
      s += `<circle cx="${cx + rad(r.ld) * Math.cos(a)}" cy="${cy + rad(r.ld) * Math.sin(a)}" r="${rr}" fill="${r.h ? '#ef4444' : c.accent}" fill-opacity=".8"><title>${r.n}\n${r.ld.toFixed(2)} LD · ~${Math.round(r.d)} m\n${r.t}${r.h ? '\nPotentially hazardous' : ''}</title></circle>`;
    });
    const hz = rows.filter(r => r.h).length, near = rows.reduce((a, b) => a.ld < b.ld ? a : b);
    ctx.mount.innerHTML = `<div style="padding:8px;color:${c.text};font:13px sans-serif;height:100%;overflow:auto;box-sizing:border-box">
      <div><b>${rows.length}</b> approaches ${iso(start)} → ${iso(end)} · <span style="color:#ef4444">${hz} hazardous</span> · closest ${near.n} at ${near.ld.toFixed(1)} LD</div>
      <svg viewBox="0 0 ${W} ${W}" style="width:100%;max-height:70vh" role="img" aria-label="Radial chart of asteroid close approaches"><g>${s}</g></svg>
      <div style="opacity:.7;font-size:12px">Radius = miss distance (lunar distances, sqrt scale) · angle = time across the 7 days · dot size = est. diameter · red = hazardous · blue = Earth. Updated ${at ? new Date(at).toLocaleTimeString() : ''}${err ? ` · <span style="color:${c.down}">stale: ${err}</span>` : ''}</div></div>`;
  }
  await load();
  const off = ctx.onResume(load); ctx.onCleanup(off);
}
