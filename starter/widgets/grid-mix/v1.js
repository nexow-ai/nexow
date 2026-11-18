export async function render(ctx) {
  const C = ctx.theme.colors;
  const root = ctx.mount;
  root.innerHTML = `<div style="padding:12px;color:${C.text};font:14px system-ui">Loading UK grid…</div>`;
  const colors = { biomass:'#8d6e63', coal:'#444', imports:'#9575cd', gas:'#ef8a3c', nuclear:'#e5c339', other:'#999', hydro:'#29b6f6', solar:'#fdd835', wind:'#43a047' };
  const get = async u => { const r = await ctx.data.http({ url: 'https://api.carbonintensity.org.uk' + u, cacheSeconds: 120 }); if (r.status !== 200 || !r.data) throw new Error('HTTP ' + r.status); return r.data.data; };
  const hhmm = s => new Date(s).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  async function load() {
    try {
      const now = new Date(); now.setUTCMinutes(now.getUTCMinutes() < 30 ? 0 : 30, 0, 0);
      const iso = now.toISOString().slice(0, 16) + 'Z';
      const [cur, mix, fc] = await Promise.all([get('/intensity'), get('/generation'), get('/intensity/' + iso + '/fw48h')]);
      ctx.setState({ cache: { cur, mix, fc: fc.map(d => [d.from, d.intensity.forecast]), at: Date.now() } });
      draw(cur, mix, fc.map(d => [d.from, d.intensity.forecast]), Date.now(), null);
    } catch (e) {
      const c = ctx.state.cache;
      if (c) draw(c.cur, c.mix, c.fc, c.at, e.message);
      else root.innerHTML = `<div style="padding:12px;color:${C.down}">Error: ${e.message}</div>`;
    }
  }
  function draw(cur, mix, fc, at, err) {
    const ci = cur[0].intensity, g = mix.generationmix.filter(m => m.perc > 0).sort((a, b) => b.perc - a.perc);
    const vals = fc.map(f => f[1]), mn = Math.min(...vals), mx = Math.max(...vals), rng = Math.max(1, mx - mn);
    const pts = fc.map((f, i) => `${(i / Math.max(1, fc.length - 1) * 300).toFixed(1)},${(70 - (f[1] - mn) / rng * 60).toFixed(1)}`).join(' ');
    root.innerHTML = `<div style="padding:12px;box-sizing:border-box;height:100%;overflow:auto;color:${C.text};font:14px system-ui">
      <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap"><span style="font-size:36px;font-weight:700">${ci.actual ?? ci.forecast}</span><span>gCO₂/kWh · ${ci.index}</span></div>
      <div style="opacity:.6;font-size:12px">Now (${hhmm(cur[0].from)}) · updated ${new Date(at).toLocaleTimeString()}${err ? ' · stale: ' + err : ''}</div>
      <h4 style="margin:12px 0 4px">Generation mix (%)</h4>
      <div style="display:flex;height:24px;border-radius:4px;overflow:hidden" role="img" aria-label="generation mix">${g.map(m => `<div title="${m.fuel} ${m.perc}%" style="width:${m.perc}%;background:${colors[m.fuel] || '#888'}"></div>`).join('')}</div>
      <div style="display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px;margin-top:4px">${g.map(m => `<span><i style="display:inline-block;width:10px;height:10px;background:${colors[m.fuel] || '#888'};border-radius:2px"></i> ${m.fuel} ${m.perc}%</span>`).join('')}</div>
      <h4 style="margin:12px 0 4px">48h forecast (gCO₂/kWh)</h4>
      <svg viewBox="0 0 300 80" preserveAspectRatio="none" style="width:100%;height:100px"><polyline points="${pts}" fill="none" stroke="${C.accent}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
      <div style="display:flex;justify-content:space-between;font-size:12px;opacity:.7"><span>${fc.length ? hhmm(fc[0][0]) : ''}</span><span>min ${mn} · max ${mx}</span><span>+48h</span></div></div>`;
    ctx.glance?.set({ template: 'metric', title: 'UK carbon intensity', value: String(ci.actual ?? ci.forecast), unit: 'g/kWh', subtitle: ci.index, staleAfter: 1800 }).catch(() => {});
  }
  if (ctx.state.cache) { const c = ctx.state.cache; draw(c.cur, c.mix, c.fc, c.at, null); }
  load();
  const t = setInterval(() => { if (!ctx.paused) load(); }, 300000);
  ctx.onCleanup(() => clearInterval(t));
  ctx.onResume(load);
}
