// Upcoming launches tiles with live countdowns, agency chips, pinning, cached fetch, stale badge on rate limit (Launch Library 2)
export async function render(ctx) {
  const c = ctx.theme.colors;
  const root = ctx.mount;
  root.innerHTML = `<div style="padding:12px;color:${c.text};font:14px system-ui">Loading launches…</div>`;
  const URL = 'https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=20&mode=list';
  const FRESH_MS = 10 * 60 * 1000;
  let rows = ctx.state.rows || [], at = ctx.state.at || 0, err = '', stale = false, loading = false;
  let pins = Array.isArray(ctx.state.pins) ? ctx.state.pins.slice() : [];
  let agency = ctx.state.agency ?? 'All';
  const esc = s => String(s ?? '—').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
  const short = n => String(n || 'Unknown').replace(/ (Corporation|Limited|Ltd\.?|Inc\.?|Company)$/i, '');
  const cd = net => {
    let s = Math.floor((new Date(net) - Date.now()) / 1000), sign = 'T-';
    if (s < 0) { sign = 'T+'; s = -s; }
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    const p = n => String(n).padStart(2, '0');
    return `${sign}${d ? d + 'd ' : ''}${p(h)}:${p(m)}:${p(x)}`;
  };
  const ago = t => {
    const m = Math.floor((Date.now() - t) / 60000);
    return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.floor(m / 60) + ' h ago';
  };
  function draw() {
    const counts = {};
    rows.forEach(r => { const a = short(r.lsp_name); counts[a] = (counts[a] || 0) + 1; });
    const names = Object.keys(counts).sort((a, b) => counts[b] - counts[a] || a.localeCompare(b));
    if (agency !== 'All' && !counts[agency]) agency = 'All';
    const list = rows.filter(r => agency === 'All' || short(r.lsp_name) === agency)
      .sort((a, b) => (pins.includes(b.id) - pins.includes(a.id)) || (new Date(a.net) - new Date(b.net)));
    const chip = (n, label) => `<button data-ag="${esc(n)}" aria-pressed="${agency === n}" style="min-height:36px;padding:0 12px;border-radius:18px;border:1px solid ${c.grid};cursor:pointer;font:12px system-ui;white-space:nowrap;background:${agency === n ? c.accent : 'transparent'};color:${agency === n ? '#fff' : c.text}">${esc(label)}</button>`;
    const tiles = list.map(r => {
      const [rocket, mission] = String(r.name).split(' | ');
      const pinned = pins.includes(r.id);
      return `<div style="background:${c.grid}33;border:1px solid ${pinned ? c.accent : c.grid};border-radius:10px;padding:12px;min-width:0;position:relative;${stale ? 'opacity:.8' : ''}">
        <button data-pin="${esc(r.id)}" aria-pressed="${pinned}" aria-label="${pinned ? 'Unpin' : 'Pin'} ${esc(r.name)}" style="position:absolute;top:4px;right:4px;min-width:44px;min-height:44px;border:0;background:none;cursor:pointer;font-size:18px;opacity:${pinned ? 1 : .45}">📌</button>
        <div style="font-size:11px;opacity:.7;padding-right:40px">${esc(r.status?.abbrev)} · ${esc(new Date(r.net).toLocaleString())}</div>
        <div class="cd" data-net="${esc(r.net)}" style="font:600 22px ui-monospace,monospace;color:${c.accent};margin:4px 0">${cd(r.net)}</div>
        <div style="font-weight:600;overflow-wrap:anywhere">${esc(r.mission || mission)}</div>
        <div style="font-size:13px">🚀 ${esc(rocket)} · ${esc(short(r.lsp_name))}</div>
        <div style="font-size:12px;opacity:.75">📍 ${esc(r.pad)}, ${esc(r.location)}</div></div>`;
    }).join('');
    const badge = stale ? `<span role="status" style="background:#d9822b;color:#fff;border-radius:10px;padding:2px 8px;font-weight:600">STALE · ${esc(err)}</span>` : (err ? '⚠ ' + esc(err) + ' — showing cached' : '');
    root.innerHTML = `<div style="height:100%;overflow:auto;padding:10px;box-sizing:border-box;color:${c.text};font:14px system-ui">
      <div style="font-size:12px;opacity:.95;margin-bottom:8px;display:flex;flex-wrap:wrap;gap:8px;align-items:center">
        ${badge}
        <span>${at ? 'Fetched ' + esc(new Date(at).toLocaleString()) + ' (' + ago(at) + ')' : 'Not fetched yet'}</span>
        <button id="rf" ${loading ? 'disabled' : ''} style="min-height:36px">${loading ? 'Loading…' : 'Refresh'}</button></div>
      ${rows.length ? `<div role="group" aria-label="Filter by agency" style="display:flex;gap:6px;overflow-x:auto;padding-bottom:8px;margin-bottom:4px">${chip('All', 'All (' + rows.length + ')')}${names.map(n => chip(n, n + ' (' + counts[n] + ')')).join('')}</div>` : ''}
      ${list.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(240px,100%),1fr));gap:10px">${tiles}</div>` : `<div>${loading ? 'Loading launches…' : err ? 'No cached launches available.' : 'No upcoming launches.'}</div>`}</div>`;
  }
  root.addEventListener('click', e => {
    const p = e.target.closest('[data-pin]'), a = e.target.closest('[data-ag]');
    if (p) {
      const id = p.dataset.pin;
      pins = pins.includes(id) ? pins.filter(x => x !== id) : [...pins, id];
      ctx.setState({ pins }); draw();
    } else if (a) {
      agency = a.dataset.ag; ctx.setState({ agency }); draw();
    } else if (e.target.closest('#rf')) load(true);
  });
  async function load(force) {
    if (!force && rows.length && Date.now() - at < FRESH_MS) return;
    loading = true; draw();
    try {
      const r = await ctx.data.http({ url: URL, cacheSeconds: 300 });
      if (r.status === 429 || /throttl|rate/i.test(r.data?.detail || '')) { const e = new Error('Rate limited'); e.rate = true; throw e; }
      if (r.status !== 200 || !r.data?.results) throw new Error('HTTP ' + r.status);
      rows = r.data.results.map(x => ({ id: x.id, name: x.name, status: { abbrev: x.status?.abbrev }, net: x.net, lsp_name: x.lsp_name, mission: x.mission, pad: x.pad, location: x.location }));
      at = Date.now(); err = ''; stale = false;
      ctx.setState({ rows, at });
    } catch (e) {
      err = e.message || 'Failed';
      stale = !!rows.length;
      if (e.rate && rows.length) err = 'Rate limited – showing cached data';
    }
    loading = false; draw();
    glance();
  }
  async function glance() {
    const n = rows.filter(r => new Date(r.net) > Date.now()).sort((a, b) => (pins.includes(b.id) - pins.includes(a.id)) || (new Date(a.net) - new Date(b.net)))[0];
    if (n) { try { await ctx.glance?.set({ template: 'countdown', title: String(n.name).slice(0, 40), target: n.net, staleAfter: 1800 }); } catch (e) {} }
  }
  draw();
  const t = setInterval(() => {
    if (ctx.paused) return;
    root.querySelectorAll('.cd').forEach(el => { el.textContent = cd(el.dataset.net); });
  }, 1000);
  ctx.onCleanup(() => clearInterval(t));
  await load(false);
  glance();
}
