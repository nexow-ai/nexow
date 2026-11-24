// NASA EONET open events: map + list + category chips + detail with sources/dates.
const COLORS = { wildfires: ['#ef4444', '🔥'], severeStorms: ['#8b5cf6', '🌀'], volcanoes: ['#f97316', '🌋'], seaLakeIce: ['#06b6d4', '🧊'], floods: ['#3b82f6', '🌊'], drought: ['#ca8a04', '☀️'], dustHaze: ['#a16207', '🌫️'], earthquakes: ['#dc2626', '📈'], landslides: ['#78716c', '⛰️'], snow: ['#94a3b8', '❄️'], tempExtremes: ['#e11d48', '🌡️'], waterColor: ['#14b8a6', '💧'], manmade: ['#64748b', '🏭'] };
const cat = (id) => COLORS[id] || ['#22c55e', '📍'];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const URL_ = 'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=60';

function pos(g) {
  const c = g.coordinates;
  if (g.type === 'Point') return [c[1], c[0]];
  const pts = [];
  (function walk(a) { if (typeof a[0] === 'number') pts.push(a); else a.forEach(walk); })(c);
  if (!pts.length) return null;
  return [pts.reduce((s, p) => s + p[1], 0) / pts.length, pts.reduce((s, p) => s + p[0], 0) / pts.length];
}
function norm(e) {
  const gs = (e.geometry || []).filter((g) => g && g.coordinates);
  const last = gs[gs.length - 1];
  const p = last && pos(last);
  if (!p || !isFinite(p[0]) || !isFinite(p[1])) return null;
  const c = (e.categories || [])[0] || { id: 'other', title: 'Other' };
  return { id: e.id, title: e.title, link: e.link, cat: c.id, catTitle: c.title, lat: p[0], lng: p[1], date: last.date, first: gs[0].date, n: gs.length, mag: last.magnitudeValue != null ? `${last.magnitudeValue} ${last.magnitudeUnit || ''}` : '', sources: (e.sources || []).map((s) => ({ id: s.id, url: s.url })) };
}

export async function render(ctx) {
  const C = ctx.theme.colors;
  const root = ctx.mount;
  root.innerHTML = `<div style="padding:16px;color:${C.text};font:14px system-ui">Loading NASA EONET events…</div>`;
  let events = ctx.state.events || [];
  let fetchedAt = ctx.state.fetchedAt || 0;
  let hidden = new Set(ctx.state.hidden || []);
  let error = '', loading = true, selected = null, timer = null, alive = true;
  const bg = ctx.theme.dark ? '#111827' : '#ffffff', line = ctx.theme.dark ? '#374151' : '#e5e7eb';
  root.innerHTML = `<style>
.e{display:flex;flex-direction:column;height:100%;min-height:320px;background:${bg};color:${C.text};font:13px system-ui;box-sizing:border-box}
.e *{box-sizing:border-box}.chips{display:flex;flex-wrap:wrap;gap:6px;padding:8px;border-bottom:1px solid ${line};align-items:center}
.chip{min-height:32px;padding:4px 10px;border-radius:16px;border:2px solid;background:transparent;color:inherit;cursor:pointer;font:inherit}
.chip.off{opacity:.4}.body{flex:1;display:flex;min-height:0;position:relative}
.list{width:250px;overflow:auto;border-right:1px solid ${line};flex:none}.it{display:block;width:100%;text-align:left;padding:8px;min-height:44px;border:0;border-bottom:1px solid ${line};background:transparent;color:inherit;font:inherit;cursor:pointer}
.it.sel{background:${ctx.theme.dark ? '#1f2937' : '#eef2ff'}}.map{flex:1;min-width:0;min-height:240px}
.st{padding:6px 8px;font-size:12px;opacity:.85;display:flex;gap:8px;align-items:center;flex-wrap:wrap}.btn{min-height:32px;padding:2px 12px;cursor:pointer}
.det{padding:8px;border-top:1px solid ${line};max-height:40%;overflow:auto}.det a{color:${C.accent}}
.ov{position:absolute;inset:0;background:${bg}cc;display:flex;align-items:center;justify-content:center;z-index:1000;text-align:center;padding:12px}
@media(max-width:560px){.body{flex-direction:column-reverse}.list{width:100%;height:35%;border-right:0;border-top:1px solid ${line}}}
</style><div class="e"><div class="chips" id="chips"></div><div class="body"><div class="map" id="map"></div><div class="list" id="list"></div><div class="ov" id="ov"></div></div><div class="st" id="st"></div><div class="det" id="det" hidden></div></div>`;
  const $ = (id) => root.querySelector('#' + id);
  let L, map, layer, markers = new Map(), ro;

  const visible = () => events.filter((e) => !hidden.has(e.cat));
  function icon(e, sel) {
    const [col, em] = cat(e.cat);
    const s = sel ? 36 : 28;
    return L.divIcon({ className: '', iconSize: [s, s], iconAnchor: [s / 2, s / 2], html: `<div style="width:${s}px;height:${s}px;border-radius:50%;background:${col};border:2px solid #fff;display:flex;align-items:center;justify-content:center;font-size:${s * 0.55}px;box-shadow:0 1px 4px #0008">${em}</div>` });
  }
  function drawChips() {
    const counts = {}, titles = {};
    events.forEach((e) => { counts[e.cat] = (counts[e.cat] || 0) + 1; titles[e.cat] = e.catTitle; });
    $('chips').innerHTML = Object.keys(counts).sort((a, b) => counts[b] - counts[a]).map((k) => `<button class="chip ${hidden.has(k) ? 'off' : ''}" data-c="${esc(k)}" aria-pressed="${!hidden.has(k)}" style="border-color:${cat(k)[0]}">${cat(k)[1]} ${esc(titles[k])} <b>${counts[k]}</b></button>`).join('') || '<span>No events</span>';
  }
  function drawList() {
    $('list').innerHTML = visible().sort((a, b) => (b.date || '').localeCompare(a.date || '')).map((e) => `<button class="it ${e.id === selected ? 'sel' : ''}" data-id="${esc(e.id)}"><span style="color:${cat(e.cat)[0]}">${cat(e.cat)[1]}</span> <b>${esc(e.title)}</b><br><small>${esc(e.catTitle)} · ${esc((e.date || '').slice(0, 10))}</small></button>`).join('') || '<div style="padding:10px">No events in selected categories.</div>';
  }
  function drawMarkers() {
    if (!map) return;
    layer.clearLayers(); markers.clear();
    visible().forEach((e) => {
      const m = L.marker([e.lat, e.lng], { icon: icon(e, e.id === selected), title: e.title }).on('click', () => select(e.id, false));
      layer.addLayer(m); markers.set(e.id, m);
    });
  }
  function detail() {
    const e = events.find((x) => x.id === selected), d = $('det');
    if (!e) { d.hidden = true; return; }
    d.hidden = false;
    d.innerHTML = `<b>${cat(e.cat)[1]} ${esc(e.title)}</b><br>${esc(e.catTitle)}${e.mag ? ' · ' + esc(e.mag) : ''}<br>First reported: ${esc(e.first?.slice(0, 16).replace('T', ' '))} · Latest: ${esc(e.date?.slice(0, 16).replace('T', ' '))} UTC (${e.n} report${e.n > 1 ? 's' : ''})<br>Sources: ${e.sources.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.id)}</a>`).join(', ') || 'none listed'}${e.link ? ` · <a href="${esc(e.link)}" target="_blank" rel="noopener">EONET</a>` : ''}`;
  }
  function select(id, fly = true) {
    selected = id; drawList(); drawMarkers(); detail();
    const e = events.find((x) => x.id === id);
    if (e && map && fly) map.flyTo([e.lat, e.lng], Math.max(map.getZoom(), 5), { duration: 1 });
    const el = $('list').querySelector('.sel'); if (el) el.scrollIntoView({ block: 'nearest' });
  }
  function status() {
    const age = fetchedAt ? new Date(fetchedAt).toLocaleTimeString() : 'never';
    $('st').innerHTML = `<span>${visible().length}/${events.length} events · updated ${age}</span>${error ? `<span style="color:#ef4444">${esc(error)}</span>` : ''}<button class="btn" id="retry">${error ? 'Retry' : 'Refresh'}</button>`;
    const ov = $('ov');
    if (loading && !events.length) { ov.hidden = false; ov.textContent = 'Loading events from NASA EONET (can take a while)…'; }
    else if (error && !events.length) { ov.hidden = false; ov.innerHTML = `<div>Could not load: ${esc(error)}<br><br><button class="btn" id="retry2">Retry</button></div>`; }
    else ov.hidden = true;
  }
  function paint() { drawChips(); drawList(); drawMarkers(); detail(); status(); }
  async function load() {
    loading = true; error = ''; status();
    try {
      const r = await ctx.data.http({ url: URL_, timeoutMs: 30000, cacheSeconds: 300 });
      if (r.status !== 200 || !r.data?.events) throw new Error('EONET returned HTTP ' + r.status);
      events = r.data.events.map(norm).filter(Boolean);
      fetchedAt = Date.now();
      ctx.setState({ events: events.slice(0, 400), fetchedAt });
    } catch (e) { error = e?.message || String(e); }
    loading = false;
    if (alive) { paint(); if (map && events.length && !loaded) { loaded = true; fit(); } }
  }
  let loaded = false;
  function fit() { const v = visible(); if (v.length) map.fitBounds(v.map((e) => [e.lat, e.lng]), { padding: [20, 20], maxZoom: 4 }); }

  root.addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-c],[data-id],#retry,#retry2'); if (!t) return;
    if (t.dataset.c) { hidden.has(t.dataset.c) ? hidden.delete(t.dataset.c) : hidden.add(t.dataset.c); ctx.setState({ hidden: [...hidden] }); paint(); }
    else if (t.dataset.id) select(t.dataset.id, true);
    else load();
  });
  paint(); load();
  timer = setInterval(() => { if (!ctx.paused) load(); }, 600000);
  const offR = ctx.onResume(() => load());
  ctx.onCleanup(() => { alive = false; clearInterval(timer); offR(); ro && ro.disconnect(); map && map.remove(); });

  try {
    L = (await import('https://esm.sh/leaflet@1.9.4')).default;
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(link);
    map = L.map($('map'), { maxZoom: ctx.map.maxZoom, worldCopyJump: true }).setView([20, 0], 2);
    const tiles = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);
    ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl()));
    layer = L.layerGroup().addTo(map);
    ro = new ResizeObserver(() => map.invalidateSize()); ro.observe(root);
    drawMarkers();
    if (events.length && !loaded && !loading) { loaded = true; fit(); }
    else if (events.length) { loaded = true; fit(); }
  } catch (e) { error = 'Map failed: ' + (e?.message || e); status(); }
}
