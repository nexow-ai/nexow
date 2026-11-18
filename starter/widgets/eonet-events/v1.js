// NASA EONET open events on ctx.map, per-category colour + emoji icon, legend chips filter.
const CATS = {
  wildfires: ['#ef4444', '🔥'], severeStorms: ['#3b82f6', '🌀'], volcanoes: ['#f97316', '🌋'],
  seaLakeIce: ['#06b6d4', '🧊'], floods: ['#6366f1', '🌊'], drought: ['#d97706', '🏜️'],
  dustHaze: ['#a16207', '🌫️'], earthquakes: ['#a855f7', '📳'], landslides: ['#78716c', '⛰️'],
  snow: ['#94a3b8', '❄️'], tempExtremes: ['#ec4899', '🌡️'], waterColor: ['#14b8a6', '💧'], manmade: ['#64748b', '🏭'],
};
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function pos(g) {
  if (!g) return null;
  if (g.type === 'Point') return [g.coordinates[1], g.coordinates[0]];
  const pts = (g.coordinates || []).flat(3 - 0 > 0 ? 1 : 1);
  let ring = g.coordinates?.[0]; if (Array.isArray(ring?.[0]?.[0])) ring = ring[0];
  if (!Array.isArray(ring) || !ring.length) return null;
  let x = 0, y = 0; ring.forEach(p => { x += p[0]; y += p[1]; });
  return [y / ring.length, x / ring.length];
}
export async function render(ctx) {
  const c = ctx.theme.colors;
  ctx.mount.innerHTML = `<div style="height:100%;display:flex;flex-direction:column;background:${c.background};color:${c.text};font:13px system-ui;min-height:0">
  <div id="bar" style="display:flex;flex-wrap:wrap;gap:6px;padding:6px;align-items:center;max-height:96px;overflow:auto"></div>
  <div id="map" style="flex:1;min-height:200px;position:relative"></div></div>`;
  const bar = ctx.mount.querySelector('#bar'), mapEl = ctx.mount.querySelector('#map');
  bar.textContent = 'Loading NASA EONET events…';
  let hidden = new Set(ctx.state.hidden || []);
  let events = [], fetchedAt = ctx.state.fetchedAt || null, err = null;
  try {
    const [L0] = await Promise.all([import('https://esm.sh/leaflet@1.9.4')]);
    var L = L0.default;
    const lk = document.createElement('link'); lk.rel = 'stylesheet'; lk.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(lk);
  } catch (e) { bar.textContent = 'Map library failed: ' + e.message; return; }
  const map = L.map(mapEl, { maxZoom: ctx.map.maxZoom, worldCopyJump: true }).setView([20, 0], 2);
  const tiles = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);
  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl()));
  const layer = L.layerGroup().addTo(map);
  const ro = new ResizeObserver(() => map.invalidateSize()); ro.observe(ctx.mount);
  ctx.onCleanup(() => { ro.disconnect(); map.remove(); });
  const style = id => CATS[id] || ['#22c55e', '📍'];
  function draw(fit) {
    layer.clearLayers();
    const counts = {}, pts = [];
    events.forEach(e => { counts[e.cat] = (counts[e.cat] || 0) + 1; });
    events.forEach(e => {
      if (hidden.has(e.cat)) return;
      const [col, ic] = style(e.cat);
      const m = L.marker(e.ll, { icon: L.divIcon({ className: '', iconSize: [28, 28], iconAnchor: [14, 14],
        html: `<div style="width:28px;height:28px;border-radius:50%;background:${col};border:2px solid #fff;display:flex;align-items:center;justify-content:center;font-size:15px;box-shadow:0 1px 4px #0006">${ic}</div>` }) });
      m.bindPopup(`<div style="max-width:240px"><b>${esc(e.title)}</b><br><span style="color:${col}">${ic} ${esc(e.catTitle)}</span><br>${e.date ? esc(new Date(e.date).toUTCString()) + '<br>' : ''}${e.mag != null ? esc(e.mag + ' ' + (e.unit || '')) + '<br>' : ''}${e.desc ? esc(e.desc) + '<br>' : ''}<a href="${esc(e.link)}" target="_blank" rel="noopener">Details</a></div>`);
      layer.addLayer(m); pts.push(e.ll);
    });
    if (fit && pts.length) map.fitBounds(pts, { padding: [20, 20], maxZoom: 5 });
    bar.innerHTML = Object.keys(counts).sort().map(id => {
      const [col, ic] = style(id), off = hidden.has(id), t = events.find(e => e.cat === id).catTitle;
      return `<button data-id="${id}" aria-pressed="${!off}" style="min-height:32px;padding:2px 10px;border-radius:16px;border:2px solid ${col};background:${off ? 'transparent' : col + '33'};color:${c.text};opacity:${off ? .5 : 1};cursor:pointer">${ic} ${esc(t)} ${counts[id]}</button>`;
    }).join('') + `<span style="opacity:.7;margin-left:auto">${events.length} open${err ? ' · ⚠ ' + esc(err) + ' (showing last data)' : ''}${fetchedAt ? ' · ' + new Date(fetchedAt).toLocaleTimeString() : ''}</span>`;
  }
  bar.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    hidden.has(b.dataset.id) ? hidden.delete(b.dataset.id) : hidden.add(b.dataset.id);
    ctx.setState({ hidden: [...hidden] }); draw(false);
  });
  async function load(fit) {
    try {
      const r = await ctx.data.http({ url: 'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=2000', cacheSeconds: 300, timeoutMs: 30000 });
      if (r.status !== 200 || !r.data?.events) throw new Error('HTTP ' + r.status);
      events = r.data.events.map(ev => {
        const g = ev.geometry?.[ev.geometry.length - 1], ll = pos(g), cat = ev.categories?.[0];
        return ll && { id: ev.id, title: ev.title, desc: ev.description, link: ev.link, cat: cat?.id || 'other', catTitle: cat?.title || 'Other', ll, date: g.date, mag: g.magnitudeValue, unit: g.magnitudeUnit };
      }).filter(Boolean);
      err = null; fetchedAt = Date.now(); ctx.setState({ fetchedAt });
    } catch (e) { err = e.message; }
    if (!events.length) { bar.textContent = err ? 'Error: ' + err : 'No open events.'; return; }
    draw(fit);
  }
  await load(true);
  const t = setInterval(() => { if (!ctx.paused) load(false); }, 600000);
  ctx.onCleanup(() => clearInterval(t));
  ctx.onResume(() => load(false));
}
