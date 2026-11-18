// Marine widget: waves compass + 5-day chart + surf/sail go/no-go + saved coasts (Open-Meteo Marine/Forecast)
export async function render(ctx) {
  const c = ctx.theme.colors;
  const DEF = { name: 'Biarritz, FR', lat: 43.48055, lon: -1.55684 };
  let place = ctx.state.place || DEF;
  let coasts = Array.isArray(ctx.state.coasts) ? ctx.state.coasts : [];
  let cache = ctx.state.cache || {};
  const key = p => p.lat.toFixed(2) + ',' + p.lon.toFixed(2);
  if (!cache[key(place)] && ctx.state.last?.place) cache[key(ctx.state.last.place)] = ctx.state.last;
  let data = cache[key(place)] || null, err = '', loading = true, alive = true, seq = 0;
  ctx.mount.innerHTML = `<div style="padding:12px;color:${c.text};font:14px system-ui">Loading waves…</div>`;
  ctx.onCleanup(() => { alive = false; });
  const esc = s => String(s).replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
  const card = d => ['N','NE','E','SE','S','SW','W','NW'][Math.round(d / 45) % 8];
  const diff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
  const saved = () => coasts.some(x => key(x) === key(place));

  function scores(d) {
    const cu = d.current, w = d.wind, H = cu.wave_height, P = cu.wave_period;
    const surf = [], sail = [];
    let s = 0;
    if (H < 0.5) { surf.push([0, `Waves ${H} m: too small`]); } else if (H <= 2.5) { s += H >= 0.8 ? 40 : 20; surf.push([1, `Waves ${H} m: surfable`]); } else if (H <= 4) { s += 20; surf.push([0, `Waves ${H} m: big, experts only`]); } else surf.push([0, `Waves ${H} m: dangerous`]);
    if (P >= 10) { s += 30; surf.push([1, `Period ${P} s: powerful groundswell`]); } else if (P >= 7) { s += 20; surf.push([1, `Period ${P} s: decent`]); } else { s += 5; surf.push([0, `Period ${P} s: short, choppy wind swell`]); }
    if (w) {
      const dd = diff(w.dir, cu.wave_direction), sp = w.speed;
      if (sp < 8) { s += 30; surf.push([1, `Wind ${sp} kn: light, clean faces`]); }
      else if (dd > 110) { s += sp < 20 ? 25 : 10; surf.push([1, `Wind ${sp} kn from ${card(w.dir)}: roughly offshore (opposes swell)`]); }
      else if (dd < 60) { s += sp < 15 ? 10 : 0; surf.push([0, `Wind ${sp} kn from ${card(w.dir)}: onshore, messy`]); }
      else { s += 15; surf.push([0, `Wind ${sp} kn from ${card(w.dir)}: cross-shore`]); }
    } else s += 15, surf.push([0, 'Wind unavailable (neutral)']);
    let k = 100;
    if (w) {
      const sp = w.speed, g = w.gust ?? sp;
      if (sp < 6) { k -= 45; sail.push([0, `Wind ${sp} kn: too light`]); }
      else if (sp <= 20) sail.push([1, `Wind ${sp} kn: good sailing range`]);
      else if (sp <= 27) { k -= 30; sail.push([0, `Wind ${sp} kn: strong, reef`]); }
      else { k -= 70; sail.push([0, `Wind ${sp} kn: gale-ish`]); }
      if (g > 30) { k -= 30; sail.push([0, `Gusts ${g} kn: too high`]); } else if (g - sp > 10) { k -= 15; sail.push([0, `Gusts ${g} kn: gusty (+${(g - sp).toFixed(0)})`]); } else sail.push([1, `Gusts ${g} kn: steady`]);
    } else { k -= 30; sail.push([0, 'Wind unavailable']); }
    if (H > 3) { k -= 40; sail.push([0, `Waves ${H} m: rough sea`]); } else if (H > 1.8) { k -= 20; sail.push([0, `Waves ${H} m: lumpy`]); } else sail.push([1, `Waves ${H} m: manageable`]);
    if (P < 5 && H > 1) { k -= 10; sail.push([0, `Period ${P} s: steep, short waves`]); }
    return { surf: { v: s, r: surf }, sail: { v: Math.max(0, k), r: sail } };
  }
  const verdict = v => v >= 65 ? ['GO', c.up] : v >= 40 ? ['MARGINAL', '#d9a400'] : ['NO-GO', c.down];
  function scoreCard(title, o) {
    const [t, col] = verdict(o.v);
    return `<div style="flex:1 1 220px;min-width:0;border:1px solid ${c.grid};border-radius:8px;padding:8px"><div style="display:flex;justify-content:space-between;align-items:center"><b>${title}</b><span style="color:${col};font-weight:700">${t} · ${o.v}/100</span></div><div style="height:6px;background:${c.grid};border-radius:3px;margin:6px 0"><div style="width:${o.v}%;height:6px;border-radius:3px;background:${col}"></div></div><ul style="margin:0;padding:0;list-style:none;font-size:12px">${o.r.map(([ok, x]) => `<li style="color:${ok ? c.text : c.down}">${ok ? '✓' : '✗'} ${esc(x)}</li>`).join('')}</ul></div>`;
  }

  async function load() {
    const my = ++seq, p = place; loading = true; err = ''; draw();
    try {
      const [r, wr] = await Promise.all([
        ctx.data.http({ url: `https://marine-api.open-meteo.com/v1/marine?latitude=${p.lat}&longitude=${p.lon}&current=wave_height,wave_period,wave_direction&hourly=wave_height,wave_period&forecast_days=5&timezone=auto`, cacheSeconds: 600 }),
        ctx.data.http({ url: `https://api.open-meteo.com/v1/forecast?latitude=${p.lat}&longitude=${p.lon}&current=wind_speed_10m,wind_gusts_10m,wind_direction_10m&wind_speed_unit=kn&timezone=auto`, cacheSeconds: 600 }).catch(() => null)
      ]);
      if (r.status !== 200 || !r.data?.current) throw new Error(r.data?.reason || 'No marine data here (inland or unsupported point). HTTP ' + r.status);
      const wc = wr?.data?.current;
      const d = { place: p, current: r.data.current, t: r.data.hourly.time, h: r.data.hourly.wave_height, p: r.data.hourly.wave_period, wind: wc ? { speed: wc.wind_speed_10m, gust: wc.wind_gusts_10m, dir: wc.wind_direction_10m } : null, at: Date.now() };
      cache[key(p)] = d;
      const ks = Object.keys(cache); if (ks.length > 12) delete cache[ks[0]];
      ctx.setState({ cache });
      if (my === seq) { data = d; const sc = scores(d); try { ctx.glance?.set({ template: 'list', title: p.name, items: [{ label: 'Waves', value: d.current.wave_height + ' m ' + d.current.wave_period + ' s' }, { label: 'Surf', value: verdict(sc.surf.v)[0], state: sc.surf.v >= 65 ? 'good' : sc.surf.v >= 40 ? 'warn' : 'bad' }, { label: 'Sail', value: verdict(sc.sail.v)[0], state: sc.sail.v >= 65 ? 'good' : sc.sail.v >= 40 ? 'warn' : 'bad' }], staleAfter: 1800 })?.catch?.(() => {}); } catch (e) {} }
    } catch (e) { if (my === seq) err = e.message || String(e); }
    if (my === seq) { loading = false; if (alive) draw(); }
  }
  function select(p) { place = p; data = cache[key(p)] || null; ctx.setState({ place }); ctx.emit('selection', { place: p.name, lat: p.lat, lon: p.lon }); load(); }
  function toggleSave() {
    coasts = saved() ? coasts.filter(x => key(x) !== key(place)) : [...coasts, place];
    ctx.setState({ coasts }); draw();
  }
  async function search(q) {
    try {
      const r = await ctx.data.http({ url: 'https://geocoding-api.open-meteo.com/v1/search?count=5&name=' + encodeURIComponent(q) });
      const x = (r.data?.results || [])[0];
      if (!x) { err = 'No place found for "' + q + '"'; return draw(); }
      select({ name: x.name + (x.country_code ? ', ' + x.country_code : ''), lat: x.latitude, lon: x.longitude });
    } catch (e) { err = e.message; draw(); }
  }
  function compass(dir) {
    const a = dir ?? 0;
    const ticks = ['N','E','S','W'].map((l, i) => `<text x="${60 + 50 * Math.sin(i * Math.PI / 2)}" y="${64 - 50 * Math.cos(i * Math.PI / 2)}" text-anchor="middle" font-size="10" fill="${c.text}">${l}</text>`).join('');
    return `<svg viewBox="0 0 120 120" width="140" height="140" role="img" aria-label="Waves from ${dir}°"><circle cx="60" cy="60" r="40" fill="none" stroke="${c.grid}" stroke-width="2"/>${ticks}<g transform="rotate(${a + 180} 60 60)"><line x1="60" y1="90" x2="60" y2="35" stroke="${c.accent}" stroke-width="4" stroke-linecap="round"/><polygon points="60,26 52,40 68,40" fill="${c.accent}"/></g></svg>`;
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
    const cur = data?.current, bs = `min-height:44px;padding:0 12px;border-radius:6px;border:1px solid ${c.grid}`;
    const sc = data ? scores(data) : null;
    const chips = coasts.map((x, i) => `<button data-i="${i}" aria-pressed="${key(x) === key(place)}" style="${bs};background:${key(x) === key(place) ? c.accent : 'transparent'};color:${key(x) === key(place) ? '#fff' : c.text};white-space:nowrap">${esc(x.name)}</button>`).join('');
    ctx.mount.innerHTML = `<div style="box-sizing:border-box;height:100%;overflow:auto;padding:12px;color:${c.text};font:14px system-ui">
      <div style="display:flex;gap:6px;margin-bottom:8px"><input id="q" placeholder="Search coast…" style="flex:1;min-width:0;height:40px;font-size:16px;padding:0 8px;background:transparent;color:${c.text};border:1px solid ${c.grid};border-radius:6px"><button id="go" style="${bs};background:${c.accent};color:#fff">Go</button></div>
      ${coasts.length ? `<div style="display:flex;gap:6px;overflow-x:auto;margin-bottom:8px">${chips}</div>` : ''}
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><b>${esc(place.name)}</b><button id="sv" style="${bs};background:transparent;color:${c.text}">${saved() ? '★ Saved · remove' : '☆ Save coast'}</button></div>
      ${loading ? `<div style="opacity:.7">Updating…</div>` : ''}${err ? `<div style="color:${c.down}">⚠ ${esc(err)}${cur ? ' (showing last data)' : ''}</div>` : ''}
      ${cur ? `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:12px">${compass(cur.wave_direction)}<div><div style="font-size:34px;font-weight:700">${cur.wave_height} m</div><div>Period ${cur.wave_period} s</div><div>From ${cur.wave_direction}° (${card(cur.wave_direction)})</div>${data.wind ? `<div>Wind ${data.wind.speed} kn (gust ${data.wind.gust}) from ${card(data.wind.dir)}</div>` : ''}<div style="opacity:.6;font-size:12px">${cur.time} local · fetched ${new Date(data.at).toLocaleTimeString()}</div></div></div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin:8px 0">${scoreCard('🏄 Surf', sc.surf)}${scoreCard('⛵ Sail', sc.sail)}</div>
      <div style="font-size:11px;opacity:.6">Rule-of-thumb scores for current conditions; onshore/offshore is inferred from wind vs swell direction, not the real coastline. Not a safety guarantee.</div>
      <div style="margin-top:8px;font-size:12px;opacity:.7">Hourly wave height, next 5 days (dashed = now)</div>${chart()}` : (loading ? '' : '<div>No data.</div>')}</div>`;
    const q = ctx.mount.querySelector('#q');
    const go = () => q.value.trim() && search(q.value.trim());
    ctx.mount.querySelector('#go').onclick = go; q.onkeydown = e => e.key === 'Enter' && go();
    ctx.mount.querySelector('#sv').onclick = toggleSave;
    ctx.mount.querySelectorAll('[data-i]').forEach(b => b.onclick = () => select(coasts[+b.dataset.i]));
  }
  ctx.actions?.register?.('select_coast', { title: 'Switch coast', description: 'Input {name: string} search a place and show it' }, async ({ name }) => { if (!name) throw Error('name required'); await search(String(name)); return { place: place.name }; });
  ctx.actions?.setReadout?.(() => ({ place: place.name, saved: coasts.map(x => x.name), waves: data?.current?.wave_height }));
  const off = ctx.onResume(() => load()); ctx.onCleanup(off);
  if (data) draw();
  load();
}
