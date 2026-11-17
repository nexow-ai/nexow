export async function render(ctx) {
  const C = ctx.theme.colors, dark = !!ctx.theme.dark;
  const GRID = C.grid || '#8884', TINT = dark ? '#ffffff0d' : '#0000000a', DOWN = C.down || '#e44';
  const st = ctx.state || {};
  const save = p => { try { ctx.setState(p); } catch (e) {} };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // Leaflet is optional: if the CDN fails the panel (pins, matrix, trip) still works.
  let L = null;
  try {
    L = (await import('https://esm.sh/leaflet@1.9.4')).default;
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(link);
    L.Icon.Default.mergeOptions({ iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png', iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png', shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png' });
  } catch (e) { L = null; }

  const EXAMPLE_KEY = '__examples_inserted__';
  const EXAMPLES = [
    { id: 'ex-1', lat: 48.8584, lng: 2.2945, name: 'Eiffel Tower', address: 'Champ de Mars, Paris, France', note: 'Example pin — iconic iron lattice tower.' },
    { id: 'ex-2', lat: 27.1751, lng: 78.0421, name: 'Taj Mahal', address: 'Dharmapuri, Agra, Uttar Pradesh, India', note: 'Example pin — Mughal marble mausoleum.' },
    { id: 'ex-3', lat: -13.1631, lng: -72.545, name: 'Machu Picchu', address: 'Cusco Region, Peru', note: 'Example pin — 15th-century Inca citadel.' },
    { id: 'ex-4', lat: 40.6892, lng: -74.0445, name: 'Statue of Liberty', address: 'Liberty Island, New York, USA', note: 'Example pin — colossal neoclassical sculpture.' },
  ].map(p => ({ ...p, kind: 'landmark' }));

  async function loadPins() {
    const items = await ctx.store.list();
    return items.filter(i => String(i.key).startsWith('pin:')).map(i => i.value).filter(Boolean).sort((a, b) => (b.pinnedAt || 0) - (a.pinnedAt || 0));
  }
  const savePin = p => ctx.store.put('pin:' + p.id, p);
  const delPin = id => ctx.store.delete('pin:' + id);

  // ---- state ----
  let pins = [], results = [], resKind = 'all';
  let tab = ['pins', 'results', 'matrix', 'trip'].includes(st.tab) ? st.tab : 'pins';
  let sort = ['recent', 'name', 'near', 'kind'].includes(st.sort) ? st.sort : 'recent';
  let kind = st.kind || 'all';
  let sel = st.sel || null, editing = null, pair = null;
  let history = Array.isArray(st.history) ? st.history.slice(0, 6) : [];
  let status = { msg: '', err: false, retry: null };
  const queryCache = {}, reverseCache = {};
  let lastCall = 0, debounce = null;

  // ---- layout ----
  ctx.mount.innerHTML = `<style>
  .np{display:flex;height:100%;background:${C.background};color:${C.text};font:13px system-ui,sans-serif;overflow:hidden;box-sizing:border-box}
  .np *{box-sizing:border-box}.np button{font:inherit;color:inherit;cursor:pointer}
  .np.nw{flex-direction:column}
  .np .side{width:310px;min-width:260px;display:flex;flex-direction:column;border-right:1px solid ${GRID};overflow:hidden}
  .np.nw .side{width:100%;height:58%;border-right:0;border-bottom:1px solid ${GRID}}
  .np .map{flex:1;position:relative;min-height:80px}
  .np .row{display:flex;gap:6px;padding:8px 10px 4px}
  .np input.q{flex:1;min-width:0;padding:6px 9px;border-radius:8px;border:1px solid ${GRID};background:${C.background};color:${C.text}}
  .np .go{padding:6px 10px;border-radius:8px;border:0;background:${C.accent};color:#fff}
  .np .chips{display:flex;gap:4px;flex-wrap:wrap;padding:2px 10px 4px}
  .np .chip{border:1px solid ${GRID};background:none;border-radius:11px;padding:1px 8px;font-size:11px}
  .np .chip.on{background:${C.accent};border-color:${C.accent};color:#fff}
  .np .status{padding:0 10px 4px;font-size:11px;min-height:16px;opacity:.75}
  .np .tabs{display:flex;border-bottom:1px solid ${GRID}}
  .np .tab{flex:1;border:0;border-bottom:2px solid transparent;background:none;padding:5px 2px;font-size:12px;opacity:.65}
  .np .tab.on{opacity:1;font-weight:700;border-bottom-color:${C.accent}}
  .np .body{flex:1;overflow:auto}
  .np .card{padding:8px 10px;border-bottom:1px solid ${GRID};cursor:pointer}
  .np .card.on{background:${C.accent}22}
  .np .nm{font-weight:600;line-height:1.3;word-break:break-word}
  .np .sub{font-size:11px;opacity:.6;line-height:1.35}
  .np .tag{font-size:9px;background:${GRID};border-radius:4px;padding:1px 5px;margin-left:4px;text-transform:uppercase;font-weight:600}
  .np .lk{background:none;border:0;color:${C.accent};font-size:11px;padding:2px 0}
  .np .x{background:none;border:0;opacity:.45;float:right}
  .np .msg{padding:18px 14px;text-align:center;opacity:.6;line-height:1.5}
  .np textarea{width:100%;background:${C.background};color:${C.text};border:1px solid ${C.accent};border-radius:6px;padding:5px;font:12px system-ui}
  .np .pad{padding:8px 10px}.np h4{margin:8px 0 4px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;opacity:.6}
  .np .kpi{display:flex;gap:6px;flex-wrap:wrap}.np .kpi div{flex:1;min-width:84px;background:${TINT};border-radius:7px;padding:5px 8px}
  .np .kpi b{display:block;font-size:15px}.np .kpi span{font-size:10px;opacity:.6;text-transform:uppercase}
  </style><div class="np" id="np"><div class="side">
    <div class="row"><input class="q" id="q" placeholder="Search place or address…"><button class="go" id="go" aria-label="Search">&#128269;</button></div>
    <div class="chips" id="hist"></div><div class="status" id="status"></div>
    <div class="tabs" id="tabs"></div><div class="body" id="body"></div></div><div class="map" id="map"></div></div>`;
  const $ = id => ctx.mount.querySelector('#' + id);
  const root = $('np'), input = $('q');
  input.value = st.lastQuery || '';
  let map = null, pinLayer = null, ov = null, resLayer = null, clickMarker = null;
  const markers = {};
  if (L) {
    try {
      map = L.map($('map'), { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
      L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);
      ov = L.layerGroup().addTo(map); resLayer = L.layerGroup().addTo(map);
    } catch (e) { map = null; }
  }
  if (!map) $('map').innerHTML = `<div class="msg">The map library could not load — pins, distances and trips still work in the panel.</div>`;
  const ro = new ResizeObserver(() => { root.classList.toggle('nw', ctx.mount.clientWidth > 0 && ctx.mount.clientWidth < 560); if (map) map.invalidateSize(); });
  ro.observe(ctx.mount); ctx.onCleanup(() => { ro.disconnect(); clearTimeout(debounce); });

  // ---- geometry ----
  const hav = (a, b) => {
    const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
    return 12742 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  };
  const fd = km => km < 1 ? Math.round(km * 1000) + ' m' : km < 10 ? km.toFixed(1) + ' km' : Math.round(km).toLocaleString('en-US') + ' km';
  function tour(list, startId) {
    if (list.length < 2) return { order: list.slice(), legs: [], km: 0 };
    const left = list.slice(), si = Math.max(0, left.findIndex(p => p.id === startId)), order = [left.splice(si, 1)[0]];
    while (left.length) {
      const last = order[order.length - 1]; let bi = 0, bd = Infinity;
      left.forEach((p, i) => { const x = hav(last, p); if (x < bd) { bd = x; bi = i; } });
      order.push(left.splice(bi, 1)[0]);
    }
    for (let imp = true, g = 0; imp && g < 40; g++) { // 2-opt on the open path, start fixed
      imp = false;
      for (let i = 1; i < order.length - 1; i++) for (let k = i + 1; k < order.length; k++) {
        const a = order[i - 1], b = order[i], c = order[k], e = order[k + 1];
        if (hav(a, c) + (e ? hav(b, e) : 0) < hav(a, b) + (e ? hav(c, e) : 0) - 1e-6) { order.splice(i, k - i + 1, ...order.slice(i, k + 1).reverse()); imp = true; }
      }
    }
    const legs = order.slice(1).map((p, i) => hav(order[i], p));
    return { order, legs, km: legs.reduce((a, b) => a + b, 0) };
  }
  const selPin = () => pins.find(p => p.id === sel) || null;
  function sortedPins() {
    const s = selPin();
    let l = pins.filter(p => kind === 'all' || (p.kind || 'place') === kind);
    if (sort === 'name') l = l.slice().sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === 'kind') l = l.slice().sort((a, b) => (a.kind || 'place').localeCompare(b.kind || 'place') || a.name.localeCompare(b.name));
    else if (sort === 'near' && s) l = l.slice().sort((a, b) => hav(s, a) - hav(s, b));
    return l;
  }

  // ---- map layers ----
  const pinIcon = (on, ex) => L.divIcon({ className: '', iconSize: [28, 30], iconAnchor: [14, 30], popupAnchor: [0, -30],
    html: `<svg width="22" height="30" viewBox="0 0 22 30" style="margin-left:3px"><ellipse cx="11" cy="29" rx="5" ry="2" fill="rgba(0,0,0,.18)"/><path d="M11 1C6 1 2 5 2 10c0 6.500 9 19 9 19s9-12.500 9-19c0-5-4-9-9-9z" fill="${ex ? '#aaa' : on ? C.accent : '#e05'}" stroke="#fff" stroke-width="1.500"/><circle cx="11" cy="10" r="3.500" fill="#fff" opacity=".85"/></svg>` });
  const numIcon = (n, c) => L.divIcon({ className: '', iconSize: [22, 22], iconAnchor: [11, 11], html: `<div style="width:22px;height:22px;border-radius:50%;background:${c || C.accent};color:#fff;font:700 11px system-ui;display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:0 1px 4px #0006">${n}</div>` });
  function syncMarkers() {
    if (!map) return;
    for (const id of Object.keys(markers)) if (!pins.find(p => p.id === id)) { map.removeLayer(markers[id]); delete markers[id]; }
    for (const p of pins) {
      const popup = () => `<div style="min-width:170px;max-width:230px"><b>${esc(p.name)}</b><br><span style="font-size:11px;opacity:.7">${esc(p.address)}</span>${p.note ? `<div style="font-size:11px;margin-top:4px">${esc(p.note)}</div>` : ''}</div>`;
      if (markers[p.id]) markers[p.id].setIcon(pinIcon(p.id === sel, p.example));
      else { const m = L.marker([p.lat, p.lng], { icon: pinIcon(p.id === sel, p.example) }).addTo(map); m.bindPopup(popup); m.on('click', () => select(p.id, true)); markers[p.id] = m; }
    }
  }
  function overlays() {
    if (!map) return;
    ov.clearLayers();
    const s = selPin();
    if (tab === 'trip') {
      const t = tour(sortedPins().slice(0, 40), sel);
      if (t.order.length > 1) ov.addLayer(L.polyline(t.order.map(p => [p.lat, p.lng]), { color: C.accent, weight: 2.500, opacity: .8 }));
      t.order.forEach((p, i) => ov.addLayer(L.marker([p.lat, p.lng], { icon: numIcon(i + 1), interactive: false })));
    } else if (pair) {
      const a = pins.find(p => p.id === pair[0]), b = pins.find(p => p.id === pair[1]);
      if (a && b) ov.addLayer(L.polyline([[a.lat, a.lng], [b.lat, b.lng]], { color: C.accent, weight: 3 })).addLayer(L.marker([(a.lat + b.lat) / 2, (a.lng + b.lng) / 2], { icon: L.divIcon({ className: '', html: `<div style="background:${C.accent};color:#fff;border-radius:9px;padding:1px 6px;font:700 11px system-ui;white-space:nowrap">${fd(hav(a, b))}</div>` }), interactive: false }));
    } else if (s) pins.forEach(p => { if (p.id !== s.id) ov.addLayer(L.polyline([[s.lat, s.lng], [p.lat, p.lng]], { color: C.accent, weight: 1.500, opacity: .5, dashArray: '5 6' })); });
  }
  function fit() { if (map && pins.length) map.fitBounds(L.latLngBounds(pins.map(p => [p.lat, p.lng])), { padding: [40, 40], maxZoom: 10 }); }

  // ---- panel views ----
  const chips = (list, cur, key) => list.map(k => `<button class="chip${k === cur ? ' on' : ''}" data-act="${key}" data-v="${esc(k)}">${esc(k)}</button>`).join('');
  function pinsView() {
    if (!pins.length) return `<div class="msg">No pins yet.<br>Search a place or click the map to pin it.</div>`;
    const s = selPin(), kinds = ['all', ...new Set(pins.map(p => p.kind || 'place'))];
    const list = sortedPins();
    return `<div class="chips" style="padding-top:6px">${chips(kinds, kind, 'kind')}<button class="chip" data-act="sort" style="margin-left:auto">Sort: ${sort}${sort === 'near' && !s ? ' (select a pin)' : ''}</button></div>`
      + (list.length ? list.map(p => `<div class="card${p.id === sel ? ' on' : ''}" data-act="sel" data-id="${esc(p.id)}"><button class="x" data-act="del" data-id="${esc(p.id)}" title="Remove pin">&#10005;</button>
        <div class="nm">${esc(p.name)}<span class="tag">${esc(p.kind || 'place')}</span>${p.example ? '<span class="tag">example</span>' : ''}</div><div class="sub">${esc(p.address)}</div>
        <div class="sub" style="font-family:monospace;opacity:.45">${(+p.lat).toFixed(4)}, ${(+p.lng).toFixed(4)}</div>
        ${s && s.id !== p.id ? `<div style="font-size:11px;font-weight:600;color:${C.accent}">${fd(hav(s, p))} from ${esc(s.name)}</div>` : ''}
        ${editing === p.id ? `<textarea rows="3" id="note">${esc(p.note || '')}</textarea><div><button class="lk" data-act="savenote" data-id="${esc(p.id)}">Save</button> <button class="lk" data-act="cancel" style="color:inherit">Cancel</button></div>`
          : `${p.note ? `<div class="sub" style="opacity:.8;white-space:pre-wrap">${esc(p.note)}</div>` : ''}<button class="lk" data-act="edit" data-id="${esc(p.id)}">${p.note ? 'Edit note' : 'Add note'}</button>`}</div>`).join('')
        : `<div class="msg">No pins of kind "${esc(kind)}"</div>`)
      + (pins.some(p => p.example) ? `<div class="pad"><button class="lk" data-act="clearex">Clear example pins</button></div>` : '');
  }
  function resultsView() {
    if (!results.length) return `<div class="msg">${status.err ? 'Search failed — see the message above.' : 'Search results appear here.'}</div>`;
    const cls = ['all', ...new Set(results.map(r => r.category || r.class || 'place'))];
    const list = results.map((r, i) => ({ r, i })).filter(x => resKind === 'all' || (x.r.category || x.r.class || 'place') === resKind);
    return `<div class="chips" style="padding-top:6px">${chips(cls, resKind, 'rk')}</div>` + list.map(({ r, i }) => {
      const parts = String(r.display_name || '').split(','), pinned = pins.some(p => p.id === 'search-' + r.place_id), imp = Math.max(0, Math.min(1, +r.importance || 0));
      return `<div class="card" data-act="zoom" data-i="${i}"><button class="x" style="opacity:1;border:1px solid ${GRID};border-radius:6px;padding:2px 7px" data-act="pinres" data-i="${i}" title="${pinned ? 'Already pinned' : 'Pin this place'}">${pinned ? '&#128205;' : '+'}</button>
        <div class="nm">${i + 1}. ${esc(r.name || parts[0])}<span class="tag">${esc(r.type || r.class)}</span></div><div class="sub">${esc(parts.slice(1).join(',').trim())}</div>
        <svg viewBox="0 0 100 4" width="90" height="4" role="img" aria-label="importance ${imp.toFixed(2)}"><rect width="100" height="4" rx="2" fill="${GRID}"/><rect width="${imp * 100}" height="4" rx="2" fill="${C.accent}"/></svg><span class="sub" style="font-size:9px"> relevance ${imp.toFixed(2)}</span></div>`;
    }).join('');
  }
  function matrixView() {
    const list = sortedPins().slice(0, 10);
    if (list.length < 2) return `<div class="msg">Pin at least two places to see the distance matrix.</div>`;
    const n = list.length, cs = 30, off = 22, D = list.map(a => list.map(b => hav(a, b)));
    let max = 1, far = null, near = null, nnSum = 0;
    D.forEach((row, i) => { let nn = Infinity; row.forEach((v, j) => { if (i === j) return; if (v > max) max = v; if (!far || v > far.v) far = { i, j, v }; if (!near || v < near.v) near = { i, j, v }; nn = Math.min(nn, v); }); nnSum += nn; });
    const W = off + n * cs;
    const cells = D.map((row, i) => row.map((v, j) => {
      const t = Math.log(1 + v) / Math.log(1 + max), on = pair && ((pair[0] === list[i].id && pair[1] === list[j].id) || (pair[1] === list[i].id && pair[0] === list[j].id));
      return i === j ? `<rect x="${off + j * cs}" y="${off + i * cs}" width="${cs - 1}" height="${cs - 1}" fill="${GRID}" opacity=".3"/>`
        : `<g data-act="pair" data-a="${esc(list[i].id)}" data-b="${esc(list[j].id)}" style="cursor:pointer"><rect x="${off + j * cs}" y="${off + i * cs}" width="${cs - 1}" height="${cs - 1}" rx="3" fill="${C.accent}" opacity="${(.95 - .8 * t).toFixed(2)}" ${on ? `stroke="${C.text}" stroke-width="2"` : ''}><title>${esc(list[i].name)} - ${esc(list[j].name)}: ${fd(v)}</title></rect><text x="${off + j * cs + cs / 2}" y="${off + i * cs + cs / 2 + 3}" font-size="8" text-anchor="middle" fill="${t < .5 ? '#fff' : C.text}">${v >= 1000 ? (v / 1000).toFixed(1) + 'k' : v < 10 ? v.toFixed(1) : Math.round(v)}</text></g>`;
    }).join('')).join('');
    const axes = list.map((p, i) => `<text x="${off + i * cs + cs / 2}" y="14" font-size="9" text-anchor="middle" fill="${C.text}" ${p.id === sel ? 'font-weight="700"' : ''}>${i + 1}</text><text x="${off / 2}" y="${off + i * cs + cs / 2 + 3}" font-size="9" text-anchor="middle" fill="${C.text}" ${p.id === sel ? 'font-weight="700"' : ''}>${i + 1}</text>`).join('');
    const lbl = (x) => x ? `${x.i + 1} &harr; ${x.j + 1} · ${fd(x.v)}` : '—';
    return `<div class="pad"><div class="kpi"><div><span>Farthest</span><b>${lbl(far)}</b></div><div><span>Closest</span><b>${lbl(near)}</b></div><div><span>Avg nearest</span><b>${fd(nnSum / n)}</b></div></div>
      <h4>Distance matrix (great-circle km)</h4><svg viewBox="0 0 ${W} ${W}" width="100%" style="max-width:${W * 1.6}px" role="img" aria-label="Pairwise distance matrix">${axes}${cells}</svg>
      <div class="sub" style="margin-top:4px">${list.map((p, i) => `<span style="white-space:nowrap;margin-right:8px">${i + 1} ${esc(p.name)}</span>`).join('')}</div><div class="sub">Tap a cell to draw that pair on the map. Darker = closer.${pins.length > 10 ? ' Showing the first 10.' : ''}</div></div>`;
  }
  function tripView() {
    const list = sortedPins().slice(0, 40);
    if (list.length < 3) return `<div class="msg">Pin at least three places to plan a trip.</div>`;
    const t = tour(list, sel), max = Math.max(...t.legs, 1), W = 300, rh = 18;
    const direct = hav(t.order[0], t.order[t.order.length - 1]);
    return `<div class="pad"><div class="kpi"><div><span>Stops</span><b>${t.order.length}</b></div><div><span>Trip length</span><b>${fd(t.km)}</b></div><div><span>Start to end</span><b>${fd(direct)}</b></div></div>
      <h4>Shortest tour from ${esc(t.order[0].name)}</h4><svg viewBox="0 0 ${W} ${t.legs.length * rh + 2}" width="100%" role="img" aria-label="Leg lengths">${t.legs.map((v, i) => `<g data-act="sel" data-id="${esc(t.order[i + 1].id)}" style="cursor:pointer"><rect x="86" y="${i * rh + 2}" width="${Math.max(2, v / max * (W - 140))}" height="${rh - 5}" rx="2" fill="${C.accent}" opacity=".85"/><text x="82" y="${i * rh + 13}" font-size="9" text-anchor="end" fill="${C.text}">${i + 1} &rarr; ${i + 2}</text><text x="${90 + Math.max(2, v / max * (W - 140))}" y="${i * rh + 13}" font-size="9" fill="${C.text}">${fd(v)}</text></g>`).join('')}</svg>
      <div class="sub">${t.order.map((p, i) => `<div>${i + 1}. ${esc(p.name)}</div>`).join('')}</div><div class="sub" style="margin-top:4px">Nearest-neighbour + 2-opt, straight-line legs.${pins.length > 40 ? ' First 40 pins.' : ''}</div></div>`;
  }
  function paint() {
    $('hist').innerHTML = history.length ? `<span class="sub" style="padding-top:2px">recent</span>` + history.map(h => `<button class="chip" data-act="hist" data-v="${esc(h)}">${esc(h)}</button>`).join('') : '';
    $('status').innerHTML = esc(status.msg) + (status.retry ? ` <button class="lk" data-act="retry">Retry</button>` : '');
    $('status').style.color = status.err ? DOWN : C.text;
    $('tabs').innerHTML = [['pins', `Pins (${pins.length})`], ['results', 'Results'], ['matrix', 'Matrix'], ['trip', 'Trip']].map(([k, l]) => `<button class="tab${k === tab ? ' on' : ''}" data-act="tab" data-v="${k}">${l}</button>`).join('');
    const b = $('body'), top = b.scrollTop;
    b.innerHTML = tab === 'pins' ? pinsView() : tab === 'results' ? resultsView() : tab === 'matrix' ? matrixView() : tripView();
    b.scrollTop = top;
    const ta = b.querySelector('#note'); if (ta) ta.focus();
    overlays();
  }
  const say = (msg, err, retry) => { status = { msg, err: !!err, retry: retry || null }; const s = $('status'); if (s) paint(); };

  // ---- data ----
  async function refresh() { pins = await loadPins(); if (sel && !selPin()) { sel = null; save({ sel }); } syncMarkers(); paint(); }
  function select(id, fromMap) {
    sel = sel === id ? null : id; save({ sel });
    const p = selPin();
    if (p) { if (map && !fromMap) map.setView([p.lat, p.lng], Math.max(map.getZoom ? map.getZoom() : 0, 12)); ctx.emit('place', { name: p.name, lat: +p.lat, lng: +p.lng, kind: p.kind || 'place' }); }
    syncMarkers(); paint();
  }
  async function geo(url, ttl) { // Nominatim asks for at most ~1 request/second
    const wait = lastCall + 1100 - Date.now(); if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    return ctx.data.http({ url, cacheSeconds: ttl, headers: { 'Accept-Language': 'en' } });
  }
  async function doSearch(q) {
    q = q.trim(); if (!q) return;
    const key = q.toLowerCase();
    let data = queryCache[key];
    if (!data) {
      say('Searching…');
      let res;
      try { res = await geo(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&addressdetails=1&limit=8`, 60); }
      catch (e) { results = []; if (resLayer) resLayer.clearLayers(); tab = 'results'; return say('Could not reach Nominatim. Check the connection and retry.', true, () => doSearch(q)); }
      if (!res || res.status === 429) { tab = 'results'; return say('Rate limited by Nominatim — wait a few seconds and retry.', true, () => doSearch(q)); }
      if (res.status !== 200) { tab = 'results'; return say(`Search error (${res.status}).`, true, () => doSearch(q)); }
      data = Array.isArray(res.data) ? res.data.filter(r => isFinite(parseFloat(r.lat)) && isFinite(parseFloat(r.lon))) : [];
      queryCache[key] = data;
    }
    results = data; resKind = 'all'; tab = 'results';
    history = [q, ...history.filter(h => h.toLowerCase() !== key)].slice(0, 6); save({ lastQuery: q, history, tab });
    if (resLayer) {
      resLayer.clearLayers();
      data.forEach((r, i) => resLayer.addLayer(L.marker([+r.lat, +r.lon], { icon: numIcon(i + 1) }).bindPopup(`<b>${esc(r.name || String(r.display_name).split(',')[0])}</b><br><span style="font-size:11px">${esc(r.display_name)}</span>`)));
      if (data.length) map.fitBounds(L.latLngBounds(data.map(r => [+r.lat, +r.lon])), { padding: [40, 40], maxZoom: 14 });
    }
    say(data.length ? `${data.length} result${data.length > 1 ? 's' : ''} for "${q}"` : `No results for "${q}". Try fewer words or a nearby city.`);
  }
  async function pinFrom(r, kindName, id) {
    await savePin({ id, lat: +r.lat, lng: +(r.lon ?? r.lng), name: r.name || String(r.display_name).split(',')[0], address: r.display_name || '', kind: kindName || 'place', note: '', pinnedAt: Date.now(), example: false });
    sel = id; save({ sel }); await refresh(); ctx.emit('place', { name: selPin().name, lat: selPin().lat, lng: selPin().lng, kind: selPin().kind });
  }

  // ---- interaction ----
  root.addEventListener('click', async e => {
    if (e.target.closest('textarea')) return;
    const t = e.target.closest('[data-act]'); if (!t) return;
    const d = t.dataset, id = d.id;
    switch (d.act) {
      case 'sel': return select(id);
      case 'del': await delPin(id); if (sel === id) { sel = null; save({ sel }); } return refresh();
      case 'kind': kind = d.v; save({ kind }); return paint();
      case 'rk': resKind = d.v; return paint();
      case 'sort': sort = { recent: 'name', name: 'near', near: 'kind', kind: 'recent' }[sort]; save({ sort }); return paint();
      case 'edit': editing = id; return paint();
      case 'cancel': editing = null; return paint();
      case 'savenote': { const p = pins.find(x => x.id === id), ta = $('body').querySelector('#note'); editing = null; if (p) await savePin({ ...p, note: ta ? ta.value.trim() : p.note }); return refresh(); }
      case 'clearex': for (const p of pins.filter(x => x.example)) await delPin(p.id); await ctx.store.put(EXAMPLE_KEY, { inserted: true }); await refresh(); return fit();
      case 'tab': tab = d.v; save({ tab }); return paint();
      case 'hist': input.value = d.v; return doSearch(d.v);
      case 'retry': return status.retry && status.retry();
      case 'pair': pair = pair && pair[0] === d.a && pair[1] === d.b ? null : [d.a, d.b]; return paint();
      case 'zoom': { const r = results[+d.i]; if (r && map) map.setView([+r.lat, +r.lon], 15); return; }
      case 'pinres': { const r = results[+d.i]; if (r && !pins.some(p => p.id === 'search-' + r.place_id)) await pinFrom(r, r.category || r.class, 'search-' + r.place_id); return; }
    }
  });
  $('go').onclick = () => doSearch(input.value);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); clearTimeout(debounce); doSearch(input.value); return; }
    clearTimeout(debounce); debounce = setTimeout(() => doSearch(input.value), 900);
  });
  input.addEventListener('input', () => save({ lastQuery: input.value }));

  if (map) map.on('click', async ev => {
    const { lat, lng } = ev.latlng;
    if (clickMarker) { map.removeLayer(clickMarker); clickMarker = null; }
    const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
    let place = reverseCache[key];
    if (!place) {
      let res;
      try { res = await geo(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=jsonv2&addressdetails=1`, 300); }
      catch (e) { return say('Could not reach Nominatim for that point.', true); }
      if (res && res.status === 429) return say('Rate limited by Nominatim — wait a few seconds and click again.', true);
      if (!res || res.status !== 200 || !res.data || res.data.error) return say('No place found at that point.');
      place = reverseCache[key] = res.data;
    }
    const name = place.name || String(place.display_name || '').split(',')[0] || 'Unknown place', id = 'map-' + place.place_id, dup = pins.some(p => p.id === id);
    clickMarker = L.marker([lat, lng], { icon: numIcon('+') }).addTo(map);
    const box = document.createElement('div'); box.style.cssText = 'min-width:170px;max-width:230px';
    box.innerHTML = `<b>${esc(name)}</b><br><span style="font-size:11px;opacity:.7">${esc(place.display_name)}</span>`;
    const btn = document.createElement('button'); btn.textContent = dup ? 'Already pinned' : 'Pin this place';
    btn.style.cssText = `margin-top:8px;width:100%;padding:5px;border-radius:6px;border:0;background:${C.accent};color:#fff;cursor:pointer`;
    btn.onclick = async () => { if (dup) return; await pinFrom({ lat, lng, name, display_name: place.display_name }, place.category || 'place', id); if (clickMarker) { map.removeLayer(clickMarker); clickMarker = null; } tab = 'pins'; paint(); };
    box.appendChild(btn); clickMarker.bindPopup(box).openPopup();
    say(`Reverse geocoded: ${name}`);
  });
  if (typeof ctx.on === 'function') {
    const off = ctx.on('place', p => {
      if (!p) return;
      if (typeof p === 'string') { input.value = p; doSearch(p); }
      else if (p.query) { input.value = p.query; doSearch(p.query); }
      else if (map && isFinite(+p.lat) && isFinite(+p.lng)) map.setView([+p.lat, +p.lng], 12);
    });
    if (typeof off === 'function') ctx.onCleanup(off);
  }

  // ---- boot ----
  try {
    if (!(await ctx.store.get(EXAMPLE_KEY))) { for (const ex of EXAMPLES) await savePin({ ...ex, pinnedAt: Date.now(), example: true }); await ctx.store.put(EXAMPLE_KEY, { inserted: true }); }
  } catch (e) { say('Saved pins are unavailable right now.', true); }
  try { await refresh(); } catch (e) { pins = []; paint(); }
  fit();
  if (!status.msg) say('Search above, or click the map to pin a place.');
}
