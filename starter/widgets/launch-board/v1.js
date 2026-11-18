// Upcoming launches tiles with live countdowns (Launch Library 2)
export async function render(ctx) {
  const c = ctx.theme.colors;
  const root = ctx.mount;
  root.innerHTML = `<div style="padding:12px;color:${c.text};font:14px system-ui">Loading launches…</div>`;
  const URL = 'https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=12&mode=list';
  let rows = ctx.state.rows || [], at = ctx.state.at || 0, err = '';
  const esc = s => String(s ?? '—').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
  const cd = net => {
    let s = Math.floor((new Date(net) - Date.now()) / 1000), sign = 'T-';
    if (s < 0) { sign = 'T+'; s = -s; }
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    const p = n => String(n).padStart(2, '0');
    return `${sign}${d ? d + 'd ' : ''}${p(h)}:${p(m)}:${p(x)}`;
  };
  function draw() {
    const tiles = rows.map(r => {
      const [rocket, mission] = String(r.name).split(' | ');
      return `<div style="background:${c.grid}33;border:1px solid ${c.grid};border-radius:10px;padding:12px;min-width:0">
        <div style="font-size:11px;opacity:.7">${esc(r.status?.abbrev)} · ${esc(new Date(r.net).toLocaleString())}</div>
        <div class="cd" data-net="${esc(r.net)}" style="font:600 22px ui-monospace,monospace;color:${c.accent};margin:4px 0">${cd(r.net)}</div>
        <div style="font-weight:600;overflow-wrap:anywhere">${esc(r.mission || mission)}</div>
        <div style="font-size:13px">🚀 ${esc(rocket)}</div>
        <div style="font-size:12px;opacity:.75">📍 ${esc(r.pad)}, ${esc(r.location)}</div></div>`;
    }).join('');
    root.innerHTML = `<div style="height:100%;overflow:auto;padding:10px;box-sizing:border-box;color:${c.text};font:14px system-ui">
      <div style="font-size:12px;opacity:.7;margin-bottom:8px">${err ? '⚠ ' + esc(err) + ' — showing cached · ' : ''}${at ? 'updated ' + new Date(at).toLocaleTimeString() : ''}
      <button id="rf" style="margin-left:8px;min-height:36px">Refresh</button></div>
      ${rows.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px">${tiles}</div>` : '<div>No upcoming launches.</div>'}</div>`;
    root.querySelector('#rf').onclick = load;
  }
  async function load() {
    try {
      const r = await ctx.data.http({ url: URL, cacheSeconds: 300 });
      if (r.status !== 200 || !r.data?.results) throw new Error(r.status === 429 ? 'Rate limited (try later)' : 'HTTP ' + r.status);
      rows = r.data.results; at = Date.now(); err = '';
      ctx.setState({ rows, at });
    } catch (e) { err = e.message || 'Failed'; }
    draw();
  }
  if (rows.length) draw();
  const t = setInterval(() => {
    if (ctx.paused) return;
    root.querySelectorAll('.cd').forEach(el => { el.textContent = cd(el.dataset.net); });
  }, 1000);
  ctx.onCleanup(() => clearInterval(t));
  await load();
  const nxt = rows[0];
  if (nxt) { try { await ctx.glance?.set({ template: 'countdown', title: String(nxt.name).slice(0, 40), target: nxt.net, staleAfter: 1800 }); } catch (e) {} }
}
