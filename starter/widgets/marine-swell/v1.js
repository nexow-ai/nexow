// Marine widget: current waves as compass + 5-day hourly chart (Open-Meteo Marine)
export async function render(ctx) {
  const c = ctx.theme.colors;
  let place = ctx.state.place || { name: 'Biarritz, FR', lat: 43.48055, lon: -1.55684 };
  let data = ctx.state.last || null, err = '', loading = true;
  ctx.mount.innerHTML = `<div style="padding:12px;color:${c.text};font:14px system-ui">Loading waves…</div>`;
  let alive = true; ctx.onCleanup(() => { alive = false; });

  async function load() {
    loading = true; err = ''; draw();
    try {
      const r = await ctx.data.http({ url: `https://marine-api.open-meteo.com/v1/marine?latitude=${place.lat}&longitude=${place.lon}&current=wave_height,wave_period,wave_direction&hourly=wave_height,wave_period&forecast_days=5&timezone=auto`, cacheSeconds: 600 });
      if (r.status !== 200 || !r.data?.current) throw new Error(r.data?.reason || 'No marine data here (inland or unsupported point). HTTP ' + r.status);
      data = { place, current: r.data.current, t: r.data.hourly.time, h: r.data.hourly.wave_height, p: r.data.hourly.wave_period, at: Date.now() };
      ctx.setState({ last: data });
      try { ctx.glance?.set({ template: 'metric', title: place.name, value: data.current.wave_height + ' m', subtitle: data.current.wave_period + ' s · ' + data.current.wave_direction + '°', staleAfter: 1800 })?.catch?.(() => {}); } catch (e) {}
    } catch (e) { err = e.message || String(e); }
    loading = false; if (alive) draw();
  }
  async function search(q) {
    try {
      const r = await ctx.data.http({ url: 'https://geocoding-api.open-meteo.com/v1/search?count=5&name=' + encodeURIComponent(q) });
      const res = r.data?.results || [];
      if (!res.length) { err = 'No place found for "' + q + '"'; return draw(); }
      const x = res[0];
      place = { name: x.name + (x.country_code ? ', ' + x.country_code : ''), lat: x.latitude, lon: x.longitude };
      ctx.setState({ place }); load();
    } catch (e) { err = e.message; draw(); }
  }
  function compass(dir) {
    const a = dir ?? 0;
    const ticks = ['N','E','S','W'].map((l, i) => `<text x="${60 + 50 * Math.sin(i * Math.PI / 2)}" y="${64 - 50 * Math.cos(i * Math.PI / 2)}" text-anchor="middle" font-size="10" fill="${c.text}">${l}</text>`).join('');
    return `<svg viewBox="0 0 120 120" width="150" height="150" role="img" aria-label="Waves from ${dir}°"><circle cx="60" cy="60" r="40" fill="none" stroke="${c.grid}" stroke-width="2"/>${ticks}<g transform="rotate(${a + 180} 60 60)"><line x1="60" y1="90" x2="60" y2="35" stroke="${c.accent}" stroke-width="4" stroke-linecap="round"/><polygon points="60,26 52,40 68,40" fill="${c.accent}"/></g></svg>`;
  }
  function chart() {
    const h = data.h, W = 600, H = 150, m = 24, mx = Math.max(...h.filter(v => v != null), 0.5);
    const X = i => m + i * (W - m - 4) / (h.length - 1), Y = v => H - 16 - v / mx * (H - 30);
    const path = h.map((v, i) => v == null ? '' : (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join('');
    const nowI = data.t.findIndex(t => t >= data.current.time.slice(0, 13));
    let days = '';
    data.t.forEach((t, i) => { if (t.endsWith('T00:00')) days += `<line x1="${X(i)}" x2="${X(i)}" y1="4" y2="${H - 16}" stroke="${c.grid}"/><text x="${X(i) + 2}" y="${H - 3}" font-size="9" fill="${c.text}">${t.slice(5, 10)}</text>`; });
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Hourly wave height, 5 days">${days}<text x="2" y="12" font-size="9" fill="${c.text}">${mx.toFixed(1)}m</text><path d="${path}L${X(h.length - 1)} ${H - 16}L${X(0)} ${H - 16}Z" fill="${c.accent}" opacity=".15"/><path d="${path}" fill="none" stroke="${c.accent}" stroke-width="2"/>${nowI >= 0 ? `<line x1="${X(nowI)}" x2="${X(nowI)}" y1="4" y2="${H - 16}" stroke="${c.down}" stroke-dasharray="3"/>` : ''}</svg>`;
  }
  function draw() {
    const cur = data?.current;
    ctx.mount.innerHTML = `<div style="box-sizing:border-box;height:100%;overflow:auto;padding:12px;color:${c.text};font:14px system-ui">
      <div style="display:flex;gap:6px;margin-bottom:8px"><input id="q" placeholder="Search coast…" style="flex:1;min-width:0;height:40px;font-size:16px;padding:0 8px;background:transparent;color:${c.text};border:1px solid ${c.grid};border-radius:6px"><button id="go" style="min-height:44px;padding:0 12px;border-radius:6px;border:1px solid ${c.grid};background:${c.accent};color:#fff">Go</button></div>
      <div style="font-weight:600">${place.name}</div>
      ${loading ? `<div style="opacity:.7">Updating…</div>` : ''}${err ? `<div style="color:${c.down}">⚠ ${err}${cur ? ' (showing last data)' : ''}</div>` : ''}
      ${cur ? `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:12px">${compass(cur.wave_direction)}<div><div style="font-size:34px;font-weight:700">${cur.wave_height} m</div><div>Period ${cur.wave_period} s</div><div>From ${cur.wave_direction}° (${['N','NE','E','SE','S','SW','W','NW'][Math.round(cur.wave_direction / 45) % 8]})</div><div style="opacity:.6;font-size:12px">${cur.time} local · fetched ${new Date(data.at).toLocaleTimeString()}</div></div></div>
      <div style="margin-top:8px;font-size:12px;opacity:.7">Hourly wave height, next 5 days (dashed = now)</div>${chart()}` : (loading ? '' : '<div>No data.</div>')}</div>`;
    const q = ctx.mount.querySelector('#q');
    const go = () => q.value.trim() && search(q.value.trim());
    ctx.mount.querySelector('#go').onclick = go; q.onkeydown = e => e.key === 'Enter' && go();
  }
  const off = ctx.onResume(() => load()); ctx.onCleanup(off);
  if (data) draw();
  load();
}
