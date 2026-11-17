// Flights overhead: live OpenSky traffic on a map, coloured by altitude, with trails,
// filters, saved places, a follow mode and a stats tab. Works as a list if the map
// library cannot load, and keeps the last good picture when OpenSky rate-limits.
export async function render(ctx) {
  const C = ctx.theme.colors;
  const dark = ctx.theme.dark;
  const POLL_MS = 30_000;
  const MIN_GAP_MS = 25_000;
  const STALE_AGE_S = 90;       // a single aircraft position older than this is dimmed
  const TRAIL_MAX = 24;
  const emit = (n, p) => { try { if (typeof ctx.emit === 'function') ctx.emit(n, p); } catch (e) {} };
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const FT = 3.28084, KT = 1.94384;

  // Altitude bands (feet). Same bands colour the markers, the histogram and the legend.
  const BANDS = [
    { l: 'Gnd', lo: -Infinity, hi: 0, c: '#8a8f98' }, { l: '<3k', lo: 0, hi: 3000, c: '#f2b134' },
    { l: '3-10k', lo: 3000, hi: 10000, c: '#e8743b' }, { l: '10-20k', lo: 10000, hi: 20000, c: '#c2185b' },
    { l: '20-30k', lo: 20000, hi: 30000, c: '#7b3fe4' }, { l: '30-40k', lo: 30000, hi: 40000, c: '#2f6fe0' },
    { l: '40k+', lo: 40000, hi: Infinity, c: '#0fb5a6' },
  ];
  const altFt = (a) => a.ground ? -1 : (a.alt ?? 0) * FT;
  const bandOf = (a) => { const f = altFt(a); return a.ground ? 0 : Math.max(1, BANDS.findIndex((b, i) => i > 0 && f >= b.lo && f < b.hi)); };

  // ── prefs (ctx.state) ────────────────────────────────────────────────────
  const S0 = ctx.state || {};
  const pref = {
    lat: Number.isFinite(S0.lat) ? S0.lat : 51.5, lng: Number.isFinite(S0.lng) ? S0.lng : 0, zoom: Number.isFinite(S0.zoom) ? S0.zoom : 7,
    follow: typeof S0.follow === 'string' ? S0.follow : null,
    tab: S0.tab === 'stats' ? 'stats' : 'list', sort: ['alt', 'speed', 'vrate', 'call'].includes(S0.sort) ? S0.sort : 'alt',
    band: Number.isInteger(S0.band) ? S0.band : null, air: ['all', 'air', 'ground'].includes(S0.air) ? S0.air : 'all',
    q: typeof S0.q === 'string' ? S0.q : '', trails: S0.trails !== false,
    places: Array.isArray(S0.places) ? S0.places.slice(0, 8) : [],
    wind: ['ground', 'cruise'].includes(S0.wind) ? S0.wind : 'off',
  };
  const save = (p) => { Object.assign(pref, p); try { ctx.setState(p); } catch (e) {} };

  // ── runtime ──────────────────────────────────────────────────────────────
  let aircraft = [];                 // parsed state vectors
  let trails = new Map();            // icao -> [[lat,lng],…]
  let fetchedAt = 0, lastErr = '', stale = false, isFetching = false, backoffUntil = 0, backoffSecs = 0, hint = '';
  let selected = pref.follow, searchMsg = '';
  let L = null, map = null, tiles = null, markers = new Map(), trailLines = new Map(), iconKeys = new Map();
  let mapProblem = '';

  // ── layout ───────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    .of{display:flex;flex-direction:column;height:100%;background:${C.background};color:${C.text};font-family:system-ui,sans-serif;font-size:12px;overflow:hidden}
    .of *{box-sizing:border-box}.of button{font:inherit;color:inherit;cursor:pointer}
    .of-bar{display:flex;gap:6px;padding:6px 8px;border-bottom:1px solid ${C.grid};align-items:center;flex-wrap:wrap}
    .of-in{padding:5px 9px;border-radius:6px;border:1px solid ${C.grid};background:transparent;color:${C.text};outline:none;min-width:0}
    .of-b{padding:4px 9px;border-radius:6px;border:1px solid ${C.grid};background:transparent;font-size:12px}
    .of-b.on{border-color:${C.accent};background:${C.accent}22;color:${C.accent}}
    .of-main{display:flex;flex:1;min-height:0}
    .of-map{flex:1;min-width:0;position:relative}
    .of-side{width:250px;flex-shrink:0;border-left:1px solid ${C.grid};display:flex;flex-direction:column;min-height:0}
    @media (max-width:640px){.of-main{flex-direction:column}.of-side{width:auto;border-left:none;border-top:1px solid ${C.grid};height:50%}.of-map{min-height:40%}}
    .of-hud{position:absolute;left:8px;bottom:8px;z-index:1000;background:rgba(0,0,0,.7);color:#fff;border-radius:6px;padding:6px 9px;font-size:11px;line-height:1.55;max-width:230px;pointer-events:none}
    .of-follow{display:none;align-items:center;justify-content:space-between;gap:8px;padding:4px 10px;background:#f5c518;color:#111;font-weight:600}
    .of-row{display:grid;grid-template-columns:1fr auto;gap:0 8px;padding:5px 8px;border-bottom:1px solid ${C.grid}66;cursor:pointer}
    .of-row:hover{background:${C.accent}12}.of-row.sel{background:rgba(245,197,24,.2)}
    .of-dim{opacity:.62}.of-msg{padding:22px 14px;text-align:center;line-height:1.5;opacity:.8}
    .of-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:12px;border:1px solid ${C.grid};background:transparent;font-size:11px}
    .of-pop{min-width:190px;line-height:1.65;font-size:12px;color:#111}
    .of-leg{display:flex;flex-wrap:wrap;gap:6px;padding:4px 8px;border-bottom:1px solid ${C.grid};font-size:10px}
    .of-sw{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:3px;vertical-align:middle}
  `;
  document.head.appendChild(style);
  ctx.mount.innerHTML = '';
  const root = document.createElement('div');
  root.className = 'of';
  root.innerHTML = `
    <div class="of-bar"><input class="of-in" data-q placeholder="Search a place…" style="flex:1;min-width:110px" aria-label="Search a place"><button class="of-b" data-go>🔍</button>
      <button class="of-b" data-save title="Save this view as a place">☆ Save view</button><span data-places style="display:flex;gap:4px;flex-wrap:wrap"></span></div>
    <div class="of-bar" style="padding:4px 8px"><input class="of-in" data-filter placeholder="Filter callsign / country" style="flex:1;min-width:100px" aria-label="Filter aircraft">
      <select class="of-in" data-air aria-label="Airborne filter"><option value="all">Air + ground</option><option value="air">Airborne</option><option value="ground">On ground</option></select>
      <button class="of-b" data-trails title="Show trails">〰 Trails</button></div>
    <div class="of-follow" data-followbar><span data-followlabel></span><button class="of-b" data-unfollow style="color:#111;border-color:#0004">✕ Stop following</button></div>
    <div class="of-main"><div class="of-map" data-map><div class="of-hud" data-hud></div></div>
      <div class="of-side"><div class="of-bar" style="padding:4px 8px;gap:4px" data-tabs></div><div class="of-leg" data-legend></div><div style="flex:1;overflow-y:auto" data-side></div></div></div>`;
  ctx.mount.appendChild(root);
  const $ = (s) => root.querySelector(s);
  const mapDiv = $('[data-map]'), hudEl = $('[data-hud]'), sideEl = $('[data-side]'), qEl = $('[data-q]'), filterEl = $('[data-filter]'), airEl = $('[data-air]');
  filterEl.value = pref.q; airEl.value = pref.air;

  // ── data ─────────────────────────────────────────────────────────────────
  const parse = (s) => ({ icao: s[0], call: String(s[1] || '').trim() || s[0], country: s[2] || '', ts: s[4] || s[3] || 0, lng: s[5], lat: s[6], alt: s[7] ?? s[13], ground: !!s[8], spd: s[9], hdg: s[10] ?? 0, trk: s[10], vr: s[11] });
  function view() {
    const q = pref.q.trim().toLowerCase();
    const a = aircraft.filter(x => {
      if (pref.air === 'air' && x.ground) return false;
      if (pref.air === 'ground' && !x.ground) return false;
      if (pref.band !== null && bandOf(x) !== pref.band) return false;
      if (q && !(x.call + ' ' + x.country + ' ' + x.icao).toLowerCase().includes(q)) return false;
      return true;
    });
    const key = { alt: x => -(x.alt ?? -1e9), speed: x => -(x.spd ?? -1), vrate: x => -Math.abs(x.vr ?? 0) }[pref.sort];
    return key ? a.sort((x, y) => key(x) - key(y)) : a.sort((x, y) => x.call.localeCompare(y.call));
  }
  function currentBounds() {
    if (map) { const b = map.getBounds(); return { s: b.getSouth(), w: b.getWest(), n: b.getNorth(), e: b.getEast() }; }
    const half = 540 / Math.pow(2, pref.zoom);       // no map: ask for the area the saved view would have shown
    return { s: pref.lat - half * 0.6, n: pref.lat + half * 0.6, w: pref.lng - half, e: pref.lng + half };
  }
  async function fetchAircraft(force) {
    if (isFetching) return;
    const now = Date.now();
    if (now < backoffUntil) { hint = `rate-limited, retry in ${Math.ceil((backoffUntil - now) / 1000)}s`; return paintHud(); }
    if (!force && fetchedAt && now - fetchedAt < MIN_GAP_MS) return;
    const b = currentBounds();
    if ((b.n - b.s) * (b.e - b.w) > 30 * 40) { hint = 'Zoom in to load aircraft'; return paintHud(); }
    isFetching = true; hint = 'fetching…'; paintHud();
    try {
      const url = `https://opensky-network.org/api/states/all?lamin=${b.s.toFixed(4)}&lomin=${b.w.toFixed(4)}&lamax=${b.n.toFixed(4)}&lomax=${b.e.toFixed(4)}`;
      const r = await ctx.data.http({ url, cacheSeconds: 30, timeoutMs: 15000 });
      if (!r) throw new Error('no response');
      if (r.status === 429) { backoffSecs = backoffSecs ? Math.min(backoffSecs * 2, 600) : 120; backoffUntil = Date.now() + backoffSecs * 1000; throw new Error('OpenSky rate limit (429), backing off ' + backoffSecs + 's'); }
      if (r.status !== 200) throw new Error('OpenSky answered HTTP ' + r.status);
      backoffSecs = 0; backoffUntil = 0; lastErr = ''; stale = false; hint = '';
      const rows = Array.isArray(r.data && r.data.states) ? r.data.states : [];
      aircraft = rows.map(parse).filter(a => Number.isFinite(a.lat) && Number.isFinite(a.lng));
      fetchedAt = Date.now();
      for (const a of aircraft) { const t = trails.get(a.icao) || []; const last = t[t.length - 1]; if (!last || last[0] !== a.lat || last[1] !== a.lng) t.push([a.lat, a.lng]); if (t.length > TRAIL_MAX) t.shift(); trails.set(a.icao, t); }
      for (const k of [...trails.keys()]) if (!aircraft.some(a => a.icao === k)) trails.delete(k);
    } catch (e) { lastErr = (e && e.message) || 'network error'; stale = aircraft.length > 0; hint = ''; }
    isFetching = false;
    paintAll();
    followPan();
  }

  // ── map ──────────────────────────────────────────────────────────────────
  function planeIcon(a, followed, dim) {
    const col = BANDS[bandOf(a)].c, k = `${Math.round(a.hdg / 6)}|${col}|${followed}|${dim}|${a.ground}`;
    if (iconKeys.get(a.icao) === k) return null;
    iconKeys.set(a.icao, k);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 26 26" style="opacity:${dim ? 0.45 : 1}"><g transform="rotate(${a.hdg},13,13)">
      ${followed ? '<circle cx="13" cy="13" r="12" fill="none" stroke="#f5c518" stroke-width="2"/>' : ''}
      <polygon points="13,2 17,19 13,16 9,19" fill="${col}" stroke="#fff" stroke-width="1.1"/><polygon points="7,12 19,12 17,15 9,15" fill="${col}" stroke="#fff" stroke-width=".8"/></g></svg>`;
    return L.divIcon({ html: svg, className: '', iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -13] });
  }
  function popupEl(a) {
    const el = document.createElement('div');
    el.className = 'of-pop';
    const ft = a.alt != null ? Math.round(a.alt * FT).toLocaleString() : '—', kt = a.spd != null ? Math.round(a.spd * KT) : '—';
    const fpm = a.vr != null ? Math.round(a.vr * 196.85) : null, age = a.ts ? Math.round(Date.now() / 1000 - a.ts) : null;
    el.innerHTML = `<div style="font-size:14px;font-weight:700">${esc(a.call)}</div><div>${esc(a.country)} · ICAO ${esc(a.icao)}</div>
      <div>${a.ground ? 'On the ground' : `<b>${ft} ft</b> · <b>${kt} kt</b> · hdg ${Math.round(a.hdg)}°`}</div>
      ${windLine(a)}
      <div>Vertical: ${fpm === null ? '—' : (fpm > 100 ? '▲ ' : fpm < -100 ? '▼ ' : '● ') + Math.abs(fpm).toLocaleString() + ' fpm'}</div>
      <div class="of-dim">Position ${age === null ? 'age unknown' : age < 90 ? age + 's old' : '<b style="color:#c77700">' + Math.round(age / 60) + 'm old</b>'}</div>`;
    const btn = document.createElement('button');
    btn.className = 'of-b'; btn.style.cssText = 'margin-top:4px;color:#111';
    btn.textContent = pref.follow === a.icao ? '✕ Unfollow' : '📍 Follow';
    btn.addEventListener('click', () => { toggleFollow(a.icao); });
    el.appendChild(btn);
    return el;
  }
  function paintMap() {
    if (!map) return;
    const seen = new Set(), shown = new Set(view().map(a => a.icao));
    for (const a of aircraft) {
      if (!shown.has(a.icao)) continue;
      seen.add(a.icao);
      const followed = a.icao === pref.follow || a.icao === selected, age = a.ts ? Date.now() / 1000 - a.ts : 0, dim = stale || age > STALE_AGE_S;
      let m = markers.get(a.icao);
      const icon = planeIcon(a, followed, dim);
      if (!m) {
        m = L.marker([a.lat, a.lng], { icon: icon || undefined, zIndexOffset: followed ? 1000 : 0 }).addTo(map);
        m.on('click', () => select(a.icao, true));
        markers.set(a.icao, m);
      } else { m.setLatLng([a.lat, a.lng]); if (icon) m.setIcon(icon); }
    }
    for (const [k, m] of markers) if (!seen.has(k)) { m.remove(); markers.delete(k); iconKeys.delete(k); }
    // trails: the followed/selected aircraft always, everything else when the toggle is on
    for (const [k, line] of trailLines) if (!seen.has(k) || (!pref.trails && k !== pref.follow && k !== selected)) { line.remove(); trailLines.delete(k); }
    for (const a of aircraft) {
      if (!seen.has(a.icao)) continue;
      const t = trails.get(a.icao), want = pref.trails || a.icao === pref.follow || a.icao === selected;
      if (!want || !t || t.length < 2) continue;
      const col = BANDS[bandOf(a)].c, hl = a.icao === pref.follow || a.icao === selected;
      let line = trailLines.get(a.icao);
      if (!line) { line = L.polyline(t, { color: col, weight: hl ? 3 : 1.5, opacity: hl ? 0.9 : 0.5 }).addTo(map); trailLines.set(a.icao, line); }
      else line.setLatLngs(t).setStyle({ color: col, weight: hl ? 3 : 1.5, opacity: hl ? 0.9 : 0.5 });
    }
  }
  function followPan() {
    if (!map || !pref.follow) return;
    const a = aircraft.find(x => x.icao === pref.follow);
    if (a) map.panTo([a.lat, a.lng], { animate: true, duration: 0.5 });
  }

  // ── selection / follow ───────────────────────────────────────────────────
  function select(icao, fromMap) {
    selected = icao;
    const a = aircraft.find(x => x.icao === icao);
    if (a) {
      emit('aircraft', { icao24: a.icao, callsign: a.call, country: a.country, lat: a.lat, lng: a.lng, altitudeFt: a.alt != null ? Math.round(a.alt * FT) : null, speedKt: a.spd != null ? Math.round(a.spd * KT) : null });
      if (map && !fromMap) map.setView([a.lat, a.lng], Math.max(map.getZoom(), 9));
      const m = markers.get(icao);
      if (m) { m.unbindPopup(); m.bindPopup(popupEl(a), { maxWidth: 260 }).openPopup(); }
    }
    paintAll();
  }
  function toggleFollow(icao) {
    const on = pref.follow !== icao;
    save({ follow: on ? icao : null });
    if (on) { selected = icao; followPan(); }
    if (map) map.closePopup();
    paintAll();
  }

  // ── painting: sidebar, stats, hud ────────────────────────────────────────
  function paintHud() {
    const age = fetchedAt ? Math.round((Date.now() - fetchedAt) / 1000) : null;
    const bad = lastErr || (age !== null && age > POLL_MS / 1000 * 2.5);
    const next = backoffUntil > Date.now() ? Math.ceil((backoffUntil - Date.now()) / 1000) : fetchedAt ? Math.max(0, Math.round((fetchedAt + POLL_MS - Date.now()) / 1000)) : null;
    hudEl.innerHTML = `<div><b>${aircraft.length}</b> aircraft${stale ? ' (stale)' : ''}</div><div style="${bad ? 'color:#ffb74d' : ''}">${age === null ? 'not loaded yet' : (bad ? '⚠ ' : '● ') + 'updated ' + (age < 90 ? age + 's' : Math.round(age / 60) + 'm') + ' ago'}</div>
      ${next !== null && !isFetching ? `<div style="opacity:.7">next in ${next}s</div>` : ''}${lastErr ? `<div style="color:#ffb74d">${esc(lastErr)}${stale ? ' · showing last data' : ''}</div>` : ''}${hint ? `<div style="opacity:.8">${esc(hint)}</div>` : ''}${mapProblem ? `<div style="color:#ffb74d">${esc(mapProblem)}</div>` : ''}`;
  }
  function paintBars() {
    $('[data-places]').innerHTML = pref.places.map((p, i) => `<span class="of-chip"><a href="#" data-place="${i}">${esc(p.name)}</a><a href="#" data-delplace="${i}" aria-label="Remove ${esc(p.name)}">✕</a></span>`).join('');
    $('[data-trails]').classList.toggle('on', pref.trails);
    const fb = $('[data-followbar]'), a = pref.follow && aircraft.find(x => x.icao === pref.follow);
    fb.style.display = pref.follow ? 'flex' : 'none';
    $('[data-followlabel]').textContent = pref.follow ? (a ? `📍 Following ${a.call} · ${a.alt != null ? Math.round(a.alt * FT).toLocaleString() + ' ft' : ''}` : '📍 Following ' + pref.follow + ' (not in view right now)') : '';
    $('[data-tabs]').innerHTML = [['list', 'Aircraft'], ['stats', 'Stats']].map(([k, l]) => `<button class="of-b${pref.tab === k ? ' on' : ''}" data-tab="${k}">${l}</button>`).join('')
      + (pref.tab === 'list' ? `<select class="of-in" data-sort style="margin-left:auto;padding:2px 4px" aria-label="Sort aircraft">${[['alt', 'Altitude'], ['speed', 'Speed'], ['vrate', 'Climb rate'], ['call', 'Callsign']].map(([k, l]) => `<option value="${k}"${pref.sort === k ? ' selected' : ''}>${l}</option>`).join('')}</select>` : '');
    const counts = new Array(BANDS.length).fill(0); aircraft.forEach(x => counts[bandOf(x)]++);
    $('[data-legend]').innerHTML = BANDS.map((b, i) => `<span data-band="${i}" style="cursor:pointer;${pref.band === i ? 'font-weight:700;text-decoration:underline' : ''}"><i class="of-sw" style="background:${b.c}"></i>${b.l} ${counts[i]}</span>`).join('');
  }
  function histSvg() {
    const counts = new Array(BANDS.length).fill(0); aircraft.forEach(x => counts[bandOf(x)]++);
    const mx = Math.max(1, ...counts), W = 230, H = 70, bw = W / BANDS.length;
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Aircraft by altitude band">${counts.map((n, i) => { const h = (n / mx) * 44; return `<g data-band="${i}" style="cursor:pointer"><rect x="${i * bw}" y="0" width="${bw}" height="${H}" fill="transparent"/><rect x="${i * bw + 3}" y="${52 - h}" width="${bw - 6}" height="${h}" rx="2" fill="${BANDS[i].c}" opacity="${pref.band === null || pref.band === i ? 1 : 0.3}"/><text x="${i * bw + bw / 2}" y="63" font-size="8" text-anchor="middle" fill="${C.text}" opacity=".7">${BANDS[i].l}</text>${n ? `<text x="${i * bw + bw / 2}" y="${49 - h}" font-size="8" text-anchor="middle" fill="${C.text}">${n}</text>` : ''}</g>`; }).join('')}</svg>`;
  }
  function scatterSvg(list) {
    const pts = list.filter(a => !a.ground && a.alt != null && a.spd != null);
    if (pts.length < 2) return '<div class="of-dim">Not enough airborne aircraft for a scatter plot.</div>';
    const W = 230, H = 130, L0 = 26, B = 16, maxA = Math.max(12000, ...pts.map(a => a.alt * FT)), maxS = Math.max(300, ...pts.map(a => a.spd * KT));
    const dots = pts.map(a => `<circle data-icao="${esc(a.icao)}" cx="${L0 + (a.spd * KT / maxS) * (W - L0 - 6)}" cy="${H - B - (a.alt * FT / maxA) * (H - B - 6)}" r="${a.icao === selected ? 5 : 3}" fill="${BANDS[bandOf(a)].c}" stroke="${a.icao === selected ? C.text : 'none'}" style="cursor:pointer"><title>${esc(a.call)} · ${Math.round(a.alt * FT).toLocaleString()} ft · ${Math.round(a.spd * KT)} kt</title></circle>`).join('');
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Speed versus altitude"><line x1="${L0}" x2="${L0}" y1="4" y2="${H - B}" stroke="${C.grid}"/><line x1="${L0}" x2="${W - 4}" y1="${H - B}" y2="${H - B}" stroke="${C.grid}"/>${dots}
      <text x="${W / 2}" y="${H - 3}" font-size="8" text-anchor="middle" fill="${C.text}" opacity=".7">speed → ${Math.round(maxS)} kt</text><text x="3" y="12" font-size="8" fill="${C.text}" opacity=".7">${Math.round(maxA / 1000)}k</text></svg>`;
  }
  function statsHtml() {
    const list = aircraft;
    if (!list.length) return '<div class="of-msg">No aircraft to summarise yet.</div>';
    const air = list.filter(a => !a.ground), climb = air.filter(a => (a.vr ?? 0) > 1), desc = air.filter(a => (a.vr ?? 0) < -1), level = air.length - climb.length - desc.length;
    const byC = new Map(); list.forEach(a => byC.set(a.country || 'Unknown', (byC.get(a.country || 'Unknown') || 0) + 1));
    const top = [...byC].sort((a, b) => b[1] - a[1]).slice(0, 6), tmax = top[0][1];
    const avgSpd = air.filter(a => a.spd != null).reduce((s, a, _, r) => s + a.spd * KT / r.length, 0);
    return `<div style="padding:8px"><div style="font-weight:600;margin-bottom:2px">By altitude <span class="of-dim">(tap to filter)</span></div>${histSvg()}
      <div style="font-weight:600;margin:8px 0 2px">Speed vs altitude</div>${scatterSvg(list)}
      <div style="font-weight:600;margin:8px 0 4px">Flight phase</div><div style="display:flex;height:10px;border-radius:5px;overflow:hidden;background:${C.grid}">${[[climb.length, '#43a047'], [level, '#9e9e9e'], [desc.length, '#e53935']].map(([n, c]) => `<i style="width:${air.length ? n / air.length * 100 : 0}%;background:${c}"></i>`).join('')}</div>
      <div class="of-dim" style="margin-top:2px">▲ ${climb.length} climbing · ● ${level} level · ▼ ${desc.length} descending · ${list.length - air.length} on ground</div>
      <div style="font-weight:600;margin:8px 0 4px">Registered in</div>${top.map(([c, n]) => `<div style="display:flex;gap:6px;align-items:center;margin:2px 0"><span style="width:84px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c)}</span><i style="height:7px;border-radius:4px;background:${C.accent};width:${n / tmax * 90}px"></i>${n}</div>`).join('')}
      <div class="of-dim" style="margin-top:8px">Average airborne speed ${Math.round(avgSpd) || '—'} kt</div></div>`;
  }
  function listHtml() {
    const v = view();
    if (!aircraft.length) return `<div class="of-msg">${lastErr ? 'Could not load aircraft: ' + esc(lastErr) + '. It will retry on its own.' : hint === 'Zoom in to load aircraft' ? 'Zoom in to load aircraft for this area.' : isFetching || !fetchedAt ? 'Loading aircraft…' : 'No aircraft reported in this area right now. Pan or zoom the map, or search another place.'}</div>`;
    if (!v.length) return '<div class="of-msg">No aircraft match your filters.<br><button class="of-b" data-clearfilters style="margin-top:8px">Clear filters</button></div>';
    return v.slice(0, 200).map(a => {
      const ft = a.ground ? 'ground' : a.alt != null ? Math.round(a.alt * FT).toLocaleString() + ' ft' : '—', arrow = a.vr == null ? '' : a.vr > 0.5 ? '▲' : a.vr < -0.5 ? '▼' : '●';
      const col = a.vr > 0.5 ? '#4caf50' : a.vr < -0.5 ? '#f44336' : '#999', old = a.ts && Date.now() / 1000 - a.ts > STALE_AGE_S;
      return `<div class="of-row${a.icao === selected ? ' sel' : ''}" data-icao="${esc(a.icao)}"><b><i class="of-sw" style="background:${BANDS[bandOf(a)].c}"></i>${esc(a.call)}${a.icao === pref.follow ? ' 📍' : ''}</b><span class="of-dim" style="text-align:right">${esc(a.country)}</span>
        <span class="of-dim">${ft}${old ? ' · old' : ''}</span><span style="text-align:right"><span style="color:${col}">${arrow}</span> ${a.spd != null ? Math.round(a.spd * KT) + ' kt' : ''}</span></div>`;
    }).join('') + (v.length > 200 ? `<div class="of-dim" style="padding:6px 8px">+${v.length - 200} more, filter to narrow</div>` : '');
  }
  function paintSide() { const top = sideEl.scrollTop; sideEl.innerHTML = pref.tab === 'stats' ? statsHtml() : listHtml(); sideEl.scrollTop = top; }
  function paintAll() { paintBars(); paintSide(); paintMap(); paintHud(); }

  // ── events ───────────────────────────────────────────────────────────────
  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-icao],[data-tab],[data-band],[data-place],[data-delplace],[data-go],[data-save],[data-trails],[data-unfollow],[data-clearfilters]');
    if (!t) return;
    const d = t.dataset;
    if (d.icao) return select(d.icao, false);
    if (d.tab) { save({ tab: d.tab }); return paintAll(); }
    if (d.band !== undefined) { save({ band: pref.band === +d.band ? null : +d.band }); return paintAll(); }
    if (d.place !== undefined) { e.preventDefault(); const p = pref.places[+d.place]; if (p) goTo(p.lat, p.lng, p.zoom); return; }
    if (d.delplace !== undefined) { e.preventDefault(); save({ places: pref.places.filter((_, i) => i !== +d.delplace) }); return paintBars(); }
    if (d.go !== undefined) return search();
    if (d.save !== undefined) {
      const c = map ? map.getCenter() : { lat: pref.lat, lng: pref.lng };
      const name = (qEl.value.trim() || `${c.lat.toFixed(1)}, ${c.lng.toFixed(1)}`).slice(0, 22);
      save({ places: [...pref.places.filter(p => p.name !== name), { name, lat: +c.lat.toFixed(4), lng: +c.lng.toFixed(4), zoom: map ? map.getZoom() : pref.zoom }].slice(-8) });
      return paintBars();
    }
    if (d.trails !== undefined) { save({ trails: !pref.trails }); return paintAll(); }
    if (d.unfollow !== undefined) return toggleFollow(pref.follow);
    if (d.clearfilters !== undefined) { filterEl.value = ''; airEl.value = 'all'; save({ q: '', air: 'all', band: null }); paintAll(); }
  });
  root.addEventListener('change', (e) => { if (e.target.matches('[data-sort]')) { save({ sort: e.target.value }); paintSide(); } });
  let ft = 0;
  filterEl.addEventListener('input', () => { clearTimeout(ft); ft = setTimeout(() => { save({ q: filterEl.value }); paintSide(); paintMap(); }, 180); });
  airEl.addEventListener('change', () => { save({ air: airEl.value }); paintAll(); });
  qEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } });

  function goTo(lat, lng, zoom) {
    save({ lat, lng, zoom });
    if (map) map.setView([lat, lng], zoom); else fetchAircraft(true);
  }
  // Place search is its own source: a Nominatim failure only changes the search note.
  async function search() {
    const q = qEl.value.trim(); if (!q) return;
    hint = 'searching…'; paintHud();
    try {
      const r = await ctx.data.http({ url: `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=1`, headers: { 'Accept-Language': 'en' }, cacheSeconds: 300 });
      if (!r || r.status !== 200) throw new Error('search service answered ' + (r && r.status));
      const p = r.data && r.data[0];
      if (!p) { hint = `No place found for "${q}"`; return paintHud(); }
      hint = '';
      emit('location', { name: p.display_name ? String(p.display_name).split(',')[0] : q, lat: +p.lat, lon: +p.lon });
      if (map && p.boundingbox) { const bb = p.boundingbox; map.fitBounds([[+bb[0], +bb[2]], [+bb[1], +bb[3]]], { padding: [20, 20] }); }
      else goTo(+p.lat, +p.lon, 10);
    } catch (e) { hint = 'Place search failed: ' + ((e && e.message) || 'network error'); }
    paintHud();
  }

  // ─── wind overlay (Open-Meteo, keyless): a 4x3 grid over the visible map ──
  let windMode = pref.wind;
  let windGrid = [], windTimer = null, windPoll = null, windSeq = 0, windLayer = null, windStatus = null;
  const windBtns = {};
  const paintWindBtns = () => Object.entries(windBtns).forEach(([k, b]) => {
    b.style.cssText = 'padding:1px 7px;border-radius:4px;border:none;cursor:pointer;font-size:11px;font-weight:600;color:#fff;background:' + (k === windMode ? '#2196f3' : 'rgba(255,255,255,.18)') + ';';
  });

  function setWind(m) {
    windMode = m; save({ wind: m }); paintWindBtns();
    windGrid = []; windLayer.clearLayers(); refreshWind();
  }
  function scheduleWind() {
    if (windMode === 'off') return;
    clearTimeout(windTimer); windTimer = setTimeout(refreshWind, 1200);
  }
  function drawWind(mode) {
    windLayer.clearLayers();
    windGrid.forEach(g => {
      const c = g.sp < 20 ? '#4caf50' : g.sp < 50 ? '#f5a623' : '#f44336';
      // direction is where the wind comes FROM; the arrow points where it is going
      const html = '<div style="transform:rotate(' + ((g.dr + 180) % 360) + 'deg);width:40px;height:40px;display:flex;align-items:center;justify-content:center;"><svg width="22" height="22" viewBox="0 0 24 24"><path d="M12 2 L18 20 L12 16 L6 20 Z" fill="' + c + '" stroke="#000" stroke-width="1" opacity=".85"/></svg></div>'
        + '<div style="position:absolute;left:0;right:0;top:30px;text-align:center;font-size:10px;font-weight:700;color:#fff;text-shadow:0 0 3px #000;">' + Math.round(g.sp) + ' kt</div>';
      L.marker([g.lat, g.lon], { icon: L.divIcon({ className: '', iconSize: [40, 40], iconAnchor: [20, 20], html }), interactive: false, keyboard: false, zIndexOffset: -500 }).addTo(windLayer);
    });
    windStatus.textContent = (mode === 'cruise' ? 'Cruise wind, 250 hPa (about 34,000 ft)' : 'Ground wind, 10 m') + ' | Open-Meteo';
  }
  async function refreshWind() {
    clearInterval(windPoll);
    if (windMode === 'off') { windLayer.clearLayers(); windGrid = []; windStatus.textContent = ''; return; }
    windPoll = setInterval(refreshWind, 600000);
    const seq = ++windSeq, mode = windMode, b = map.getBounds();
    const lats = [], rawLons = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) {
      lats.push(Math.max(-85, Math.min(85, b.getSouth() + (b.getNorth() - b.getSouth()) * (r + 0.5) / 3)));
      rawLons.push(b.getWest() + (b.getEast() - b.getWest()) * (c + 0.5) / 4);
    }
    const qLons = rawLons.map(x => (((x + 540) % 360) - 180).toFixed(3));
    const vars = mode === 'cruise' ? 'hourly=wind_speed_250hPa,wind_direction_250hPa&forecast_hours=1' : 'current=wind_speed_10m,wind_direction_10m';
    windStatus.textContent = 'Loading wind...';
    try {
      const res = await ctx.data.http({ url: 'https://api.open-meteo.com/v1/forecast?latitude=' + lats.map(x => x.toFixed(3)).join(',') + '&longitude=' + qLons.join(',') + '&' + vars + '&wind_speed_unit=kn', cacheSeconds: 600, timeoutMs: 15000 });
      if (seq !== windSeq) return;
      const arr = Array.isArray(res.data) ? res.data : (res.data && typeof res.data === 'object' ? [res.data] : []);
      if (res.status !== 200 || !arr.length) {
        windStatus.textContent = res.status === 429 ? 'Wind: rate-limited, keeping the last field.' : 'Wind unavailable (' + (res.status || 'no data') + ').';
        return;
      }
      windGrid = arr.map((o, i) => ({
        lat: lats[i], lon: rawLons[i],
        sp: mode === 'cruise' ? o.hourly?.wind_speed_250hPa?.[0] : o.current?.wind_speed_10m,
        dr: mode === 'cruise' ? o.hourly?.wind_direction_250hPa?.[0] : o.current?.wind_direction_10m
      })).filter(g => Number.isFinite(g.sp) && Number.isFinite(g.dr));
      if (!windGrid.length) { windStatus.textContent = 'Wind: no data for this area.'; return; }
      drawWind(mode);
    } catch (e) {
      if (seq === windSeq) windStatus.textContent = 'Wind unavailable (' + (e.message || 'network error') + ').';
    }
  }
  // Head/tailwind on an aircraft from the nearest grid point.
  function windLine(a) {
    if (!map || windMode === 'off' || !windGrid.length || a.trk == null) return '';
    let g = null, best = Infinity;
    for (const w of windGrid) {
      const dlon = (((w.lon - a.lng) + 540) % 360) - 180, dlat = w.lat - a.lat;
      const d = dlat * dlat + (dlon * Math.cos(a.lat * Math.PI / 180)) ** 2;
      if (d < best) { best = d; g = w; }
    }
    if (!g) return '';
    const comp = g.sp * Math.cos((g.dr + 180 - a.trk) * Math.PI / 180);
    const ft = (a.alt ?? 0) * FT;
    const note = windMode === 'cruise' && ft < 20000 ? ' cruise-level wind; this aircraft is lower' : windMode === 'ground' && ft > 5000 ? ' ground wind; this aircraft is high' : '';
    return '<div>' + (comp >= 0 ? 'Tailwind' : 'Headwind') + ': <b style="color:' + (comp >= 0 ? '#4caf50' : '#f44336') + ';">' + Math.abs(Math.round(comp)) + ' kt</b>' + (note ? '<span style="opacity:.6;font-size:10px;">' + note + '</span>' : '') + '</div>';
  }
  function initWind() {
    windLayer = L.layerGroup().addTo(map);
  const windBox = document.createElement('div');
  windBox.style.cssText = 'position:absolute;top:8px;right:8px;z-index:1000;background:rgba(0,0,0,.65);color:#fff;border-radius:6px;padding:5px 8px;font-size:11px;line-height:1.5;max-width:210px;';
  const windRow = document.createElement('div');
  windRow.style.cssText = 'display:flex;gap:4px;align-items:center;';
  windRow.append('Wind');
  windStatus = document.createElement('div');
  windStatus.style.cssText = 'opacity:.8;margin-top:3px;';
  [['off', 'Off', 'Hide the wind'], ['ground', 'Ground', 'Wind 10 m above the ground'], ['cruise', 'Cruise', 'Wind at 250 hPa, about 34,000 ft']].forEach(([k, label, tip]) => {
    const b = document.createElement('button'); b.textContent = label; b.title = tip; b.onclick = () => setWind(k);
    windBtns[k] = b; windRow.appendChild(b);
  });
  windBox.append(windRow, windStatus);
  mapDiv.appendChild(windBox);
    paintWindBtns();
    map.on('moveend', scheduleWind);
    ctx.onCleanup(() => { clearTimeout(windTimer); clearInterval(windPoll); windSeq++; });
    refreshWind();
  }


  // ── boot: map is optional, aircraft list works without it ───────────────
  paintAll();
  try {
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(link); ctx.onCleanup(() => link.remove());
    const mod = await import('https://esm.sh/leaflet@1.9.4');
    L = mod.default || mod;
    map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom, zoomControl: true }).setView([pref.lat, pref.lng], pref.zoom);
    tiles = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);
    mapDiv.appendChild(hudEl);   // keep the HUD above the map
    const ro = new ResizeObserver(() => map.invalidateSize()); ro.observe(ctx.mount);
    ctx.onCleanup(() => ro.disconnect());
    try { ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl())); } catch (e) {}
    initWind();
    let moveT = 0;
    map.on('moveend', () => {
      const c = map.getCenter(); save({ lat: c.lat, lng: c.lng, zoom: map.getZoom() });
      clearTimeout(moveT); moveT = setTimeout(() => fetchAircraft(false), 600);
    });
    ctx.onCleanup(() => clearTimeout(moveT));
  } catch (e) {
    map = null;
    mapProblem = 'Map could not load, showing the list only.';
    mapDiv.style.display = 'none';
    $('.of-side').style.width = 'auto'; $('.of-side').style.flex = '1';
    root.querySelector('.of-main').appendChild(hudEl); hudEl.style.cssText = 'position:static;pointer-events:auto;background:transparent;color:inherit;max-width:none;padding:4px 8px';
  }

  await fetchAircraft(true);
  const poll = setInterval(() => { if (Date.now() >= backoffUntil) fetchAircraft(false); }, POLL_MS);
  const tick = setInterval(paintHud, 1000);
  ctx.onCleanup(() => { clearInterval(poll); clearInterval(tick); clearTimeout(ft); });
  try { const off = ctx.onResume(() => fetchAircraft(false)); if (typeof off === 'function') ctx.onCleanup(off); } catch (e) {}
  try { const off = ctx.on && ctx.on('location', (p) => { if (p && Number.isFinite(+p.lat) && Number.isFinite(+(p.lon ?? p.lng))) goTo(+p.lat, +(p.lon ?? p.lng), Math.max(pref.zoom, 8)); }); if (typeof off === 'function') ctx.onCleanup(off); } catch (e) {}
  ctx.onCleanup(() => {
    try { if (map) map.remove(); } catch (e) {}
    style.remove();
  });
}
