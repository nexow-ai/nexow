export async function render(ctx) {
  const { colors } = ctx.theme;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const el = (tag, css, txt) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (txt != null) e.textContent = txt; return e; };

  // --- persisted prefs ---
  const S = ctx.state || {};
  const pref = { win: S.win || 'day', minMag: Number.isFinite(S.minMag) ? S.minMag : 0, depth: S.depth || 'all', colorBy: S.colorBy || 'depth', muted: !!S.muted };
  const save = p => { Object.assign(pref, p); ctx.setState(p); };

  const WINDOWS = [['hour', 'Hour', 'all_hour'], ['day', '24h', 'all_day'], ['week', 'Week M2.5+', '2.5_week']];
  const DEPTHS = [['all', 'Any depth'], ['shallow', 'Shallow < 70 km'], ['mid', 'Mid 70-300 km'], ['deep', 'Deep > 300 km']];
  const depthClass = d => (d < 70 ? 'shallow' : d < 300 ? 'mid' : 'deep');
  const DEPTH_COL = { shallow: '#f59e0b', mid: '#22c55e', deep: '#6366f1' };
  const magColor = m => (m == null || m < 2.5 ? '#34d399' : m < 4 ? '#facc15' : m < 5 ? '#fb923c' : m < 6 ? '#f97316' : m < 7 ? '#ef4444' : '#b91c1c');
  const colorOf = q => (pref.colorBy === 'depth' ? DEPTH_COL[depthClass(q.depth)] : magColor(q.mag));
  const radius = m => Math.max(12000, Math.pow(2, m == null ? 0 : m) * 900);
  const isSig = q => q.sig >= 600 || (q.mag != null && q.mag >= 6);
  const ago = ms => {
    const m = Math.max(0, Math.floor((Date.now() - ms) / 60000));
    return m < 60 ? m + 'm ago' : m < 1440 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm ago' : Math.floor(m / 1440) + 'd ' + Math.floor((m % 1440) / 60) + 'h ago';
  };

  // --- layout ---
  ctx.mount.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;background:' + colors.background + ';color:' + colors.text + ';font-family:sans-serif;';
  const btnCss = on => 'padding:4px 10px;border-radius:6px;border:1px solid ' + (on ? colors.accent : colors.grid) + ';cursor:pointer;font-size:12px;font-weight:600;background:' + (on ? colors.accent : colors.background) + ';color:' + (on ? '#fff' : colors.text) + ';';
  const bar = css => el('div', 'display:flex;align-items:center;gap:10px;padding:6px 12px;border-bottom:1px solid ' + colors.grid + ';flex-wrap:wrap;flex-shrink:0;' + (css || ''));

  const top = bar();
  top.appendChild(el('b', 'font-size:14px;', 'Earthquake Explorer'));
  const winBtns = el('div', 'display:flex;gap:4px;');
  const wb = {};
  WINDOWS.forEach(([k, label]) => { const b = el('button', '', label); b.onclick = () => { save({ win: k }); load(); }; wb[k] = b; winBtns.appendChild(b); });
  top.appendChild(winBtns);
  const stats = el('div', 'margin-left:auto;font-size:12px;display:flex;gap:12px;flex-wrap:wrap;');
  top.appendChild(stats);
  ctx.mount.appendChild(top);

  const ctl = bar('font-size:12px;');
  const magLbl = el('span', 'min-width:84px;');
  const magIn = el('input'); magIn.type = 'range'; magIn.min = 0; magIn.max = 7; magIn.step = 0.5; magIn.value = pref.minMag; magIn.style.width = '110px';
  magIn.setAttribute('aria-label', 'Minimum magnitude');
  const depthSel = el('select', 'font-size:12px;padding:3px;border-radius:6px;border:1px solid ' + colors.grid + ';background:' + colors.background + ';color:' + colors.text + ';');
  depthSel.setAttribute('aria-label', 'Depth filter');
  DEPTHS.forEach(([v, l]) => { const o = el('option', '', l); o.value = v; depthSel.appendChild(o); });
  depthSel.value = pref.depth;
  const colorBtn = el('button');
  ctl.append(magLbl, magIn, depthSel, colorBtn);
  const legend = el('span', 'margin-left:auto;display:flex;gap:8px;opacity:.85;');
  ctl.appendChild(legend);
  ctx.mount.appendChild(ctl);

  const body = el('div', 'display:flex;flex:1;min-height:0;overflow:hidden;');
  const side = el('div', 'width:220px;flex-shrink:0;overflow-y:auto;border-right:1px solid ' + colors.grid + ';');
  const mapDiv = el('div', 'flex:1;min-width:0;position:relative;');
  body.append(side, mapDiv);
  ctx.mount.appendChild(body);
  const msg = el('div', 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:16px;z-index:999;background:' + colors.background + 'cc;font-size:14px;', 'Loading earthquakes...');
  mapDiv.appendChild(msg);
  const detail = el('div', 'position:absolute;left:10px;bottom:10px;z-index:1000;max-width:280px;padding:10px 12px;border-radius:8px;font-size:12px;background:' + colors.background + ';color:' + colors.text + ';border:1px solid ' + colors.grid + ';box-shadow:0 2px 10px #0004;display:none;');
  mapDiv.appendChild(detail);

  const foot = bar('border-bottom:0;border-top:1px solid ' + colors.grid + ';font-size:11px;');
  const playBtn = el('button', '', 'Play');
  const listenBtn = el('button', '', 'Listen');
  const muteBtn = el('button');
  const scrub = el('input', 'flex:1;min-width:120px;'); scrub.type = 'range'; scrub.min = 0; scrub.max = 1000; scrub.value = 1000;
  scrub.id = 'scrub'; scrub.setAttribute('aria-label', 'Replay time');
  const scrubLbl = el('span', 'min-width:110px;');
  const charts = el('div', 'display:flex;gap:12px;align-items:flex-end;');
  foot.append(playBtn, listenBtn, muteBtn, scrub, scrubLbl, charts);
  const swarm = el('div', 'flex-shrink:0;position:relative;height:96px;border-top:1px solid ' + colors.grid + ';user-select:none;');
  ctx.mount.appendChild(swarm);
  ctx.mount.appendChild(foot);

  // --- map ---
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
  const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(link);
  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
  const tiles = L.tileLayer(ctx.map.tileUrl('dataviz'), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);
  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl('dataviz')));
  // Narrow (phone / small tile): the map needs the room more than the list does.
  const fit = () => {
    const narrow = ctx.mount.clientWidth < 520;
    side.style.display = narrow ? 'none' : '';
    swarm.style.height = narrow ? '64px' : '96px';
    charts.style.display = narrow ? 'none' : 'flex'; legend.style.display = narrow ? 'none' : 'flex';
    map.invalidateSize();
  };
  const ro = new ResizeObserver(fit); ro.observe(mapDiv); ro.observe(ctx.mount);
  const layer = L.layerGroup().addTo(map);
  // A wired widget (news map, weather) can steer this one: fly to the place it announces.
  const offPlace = ctx.on('place', p => {
    if (p && Number.isFinite(+p.lat) && Number.isFinite(+p.lon)) map.flyTo([+p.lat, +p.lon], Math.max(map.getZoom(), 5), { duration: 0.8 });
  });
  ctx.onCleanup(offPlace);

  // --- state ---
  let all = [], shown = [], tMin = 0, tMax = 0, selected = null, timer = null, brush = null, swarmSet = new Set(), lastBase = [], lis = null;
  const cursor = () => (+scrub.value >= 1000 ? Infinity : tMin + (tMax - tMin) * (+scrub.value / 1000));

  function stop() { if (timer) { clearInterval(timer); timer = null; } playBtn.textContent = 'Play'; if (lis) stopListen(false); }
  playBtn.onclick = () => {
    if (timer) return stop();
    if (+scrub.value >= 1000) scrub.value = 0;
    playBtn.textContent = 'Pause';
    timer = setInterval(() => { scrub.value = Math.min(1000, +scrub.value + 8); draw(); if (+scrub.value >= 1000) stop(); }, 120);
  };
  scrub.oninput = () => { stop(); draw(); };
  magIn.oninput = () => { save({ minMag: +magIn.value }); draw(); };
  depthSel.onchange = () => { save({ depth: depthSel.value }); draw(); };
  colorBtn.onclick = () => { save({ colorBy: pref.colorBy === 'depth' ? 'mag' : 'depth' }); draw(); };
  ctx.onCleanup(() => { stop(); clearInterval(poll); if (lis) stopListen(false); ro.disconnect(); ro2.disconnect(); map.remove(); link.remove(); });

  function showDetail(q) {
    selected = q.id;
    detail.style.display = 'block';
    detail.innerHTML = '<div style="font-size:20px;font-weight:800;color:' + colorOf(q) + ';">M ' + (q.mag == null ? '?' : q.mag.toFixed(1)) + (isSig(q) ? ' <span style="font-size:10px;padding:2px 6px;border-radius:99px;background:#ef4444;color:#fff;vertical-align:middle;">SIGNIFICANT</span>' : '') + '</div>'
      + '<div>' + esc(q.place || 'Unknown location') + '</div>'
      + '<div style="opacity:.75;margin-top:4px;">Depth ' + q.depth.toFixed(1) + ' km (' + depthClass(q.depth) + ') | ' + ago(q.time) + '</div>'
      + '<div style="opacity:.75;">' + new Date(q.time).toLocaleString() + (q.felt ? ' | felt by ' + q.felt : '') + (q.tsunami ? ' | tsunami flag' : '') + '</div>'
      + (q.url ? '<a href="' + esc(q.url) + '" target="_blank" rel="noopener" style="color:' + colors.accent + ';">USGS event page</a> ' : '')
      + '<div id="eqnews" style="margin-top:8px;font-size:11px;opacity:.85;">Checking news coverage...</div>' + '<a href="#" id="eqx" style="color:' + colors.text + ';opacity:.6;float:right;">close</a>';
    const x = detail.querySelector('#eqx'); if (x) x.onclick = e => { e.preventDefault(); selected = null; detail.style.display = 'none'; };
    ctx.emit('place', { lat: q.lat, lon: q.lon, name: q.place || '' });
    loadNews(q);
  }

  // --- GDELT news coverage of the selected place (keyless, rate-limited: one call at a time, 6 s apart) ---
  const newsCache = new Map();
  let gdeltNext = 0, newsFor = null;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  function placeName(q) { const p = String(q.place || ''); return (p.split(' of ').pop() || p).trim(); }
  function drawNews(box, name, pts) {
    const max = Math.max(1e-9, ...pts.map(p => p.v)), W = 240, H = 34;
    const line = pts.map((p, i) => (i * W / Math.max(1, pts.length - 1)).toFixed(1) + ',' + (H - 2 - (p.v / max) * (H - 4)).toFixed(1)).join(' ');
    const peak = pts.reduce((a, p) => (p.v > a.v ? p : a), pts[0]);
    box.innerHTML = '<div style="opacity:.7;">News mentioning ' + esc(name) + ', last 7 days</div>'
      + '<svg width="' + W + '" height="' + H + '" role="img" aria-label="News coverage timeline"><polyline fill="none" stroke="' + colors.accent + '" stroke-width="1.5" points="' + line + '"/></svg>'
      + '<div style="opacity:.6;">Peak ' + esc(peak.d) + '</div>';
  }
  async function loadNews(q) {
    const name = placeName(q), id = q.id;
    newsFor = id;
    const box = () => (newsFor === id ? detail.querySelector('#eqnews') : null);
    if (newsCache.has(name)) { const c = newsCache.get(name); const b = box(); if (b) (c.length ? drawNews(b, name, c) : (b.textContent = 'No news coverage found for ' + name + '.')); return; }
    const wait = Math.max(0, gdeltNext - Date.now()); gdeltNext = Date.now() + wait + 6000;
    if (wait) await sleep(wait);
    if (newsFor !== id) return;
    const status = t => { const b = box(); if (b && !b.querySelector('svg')) b.textContent = t; else if (b) { const n = b.querySelector('.st') || b.appendChild(el('div', 'opacity:.6;')); n.className = 'st'; n.textContent = t; } };
    try {
      const url = 'https://api.gdeltproject.org/api/v2/doc/doc?query=' + encodeURIComponent('"' + name + '" earthquake') + '&mode=timelinevol&format=json&timespan=7d';
      const res = await ctx.data.http({ url, cacheSeconds: 600 });
      if (res.status === 429) return status('GDELT is rate-limiting right now; try another quake in a moment.');
      const d = res.data;
      if (res.status !== 200 || !d || typeof d !== 'object') return status('GDELT answered with an error page instead of data; try again later.');
      const series = (d.timeline && d.timeline[0] && d.timeline[0].data) || [];
      const pts = series.map(p => ({ d: String(p.date || '').slice(0, 8).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3'), v: +p.value || 0 }));
      newsCache.set(name, pts);
      const b = box(); if (!b) return;
      if (!pts.length) b.textContent = 'No news coverage found for ' + name + '.'; else drawNews(b, name, pts);
    } catch (e) { status('Could not reach GDELT (' + e.message + ').'); }
  }

  function chart(title, svg) { const d = el('div'); d.innerHTML = '<div style="opacity:.6;">' + title + '</div>' + svg; return d; }
  function drawCharts(list) {
    // magnitude histogram, 1-unit bins 0..8
    const bins = Array(9).fill(0); list.forEach(q => { bins[Math.min(8, Math.max(0, Math.floor(q.mag || 0)))]++; });
    const mx = Math.max(1, ...bins);
    const hist = '<svg width="110" height="34" role="img" aria-label="Magnitude histogram">' + bins.map((n, i) => '<rect x="' + (i * 12 + 1) + '" y="' + (34 - (n / mx) * 32) + '" width="10" height="' + (n / mx) * 32 + '" fill="' + magColor(i) + '"><title>M' + i + ': ' + n + '</title></rect>').join('') + '</svg>';
    // activity per bucket
    const N = 24, span = Math.max(1, tMax - tMin), per = Array(N).fill(0);
    list.forEach(q => { per[Math.min(N - 1, Math.floor(((q.time - tMin) / span) * N))]++; });
    const pm = Math.max(1, ...per);
    const pts = per.map((n, i) => (i * 110 / (N - 1)).toFixed(1) + ',' + (32 - (n / pm) * 30).toFixed(1)).join(' ');
    const spark = '<svg width="110" height="34" role="img" aria-label="Activity over time"><polyline fill="none" stroke="' + colors.accent + '" stroke-width="1.5" points="' + pts + '"/></svg>';
    charts.innerHTML = '';
    charts.append(chart('Magnitude', hist), chart('Activity', spark));
  }

  // A swarm: a quake with at least 4 others within 100 km and 3 h. O(n^2) on at most 1500 events.
  function findSwarms(list) {
    const R = Math.PI / 180, out = new Set(), n = Math.min(list.length, 1500);
    const near = (a, b) => {
      if (Math.abs(a.time - b.time) > 3 * 36e5) return false;
      let dl = Math.abs(a.lon - b.lon); if (dl > 180) dl = 360 - dl;
      return Math.hypot((a.lat - b.lat) * R, dl * R * Math.cos(((a.lat + b.lat) / 2) * R)) * 6371 <= 100;
    };
    for (let i = 0; i < n; i++) {
      let c = 0;
      for (let j = 0; j < n && c < 4; j++) if (i !== j && near(list[i], list[j])) c++;
      if (c >= 4) out.add(list[i].id);
    }
    return out;
  }

  const ro2 = new ResizeObserver(() => { if (lastBase.length) drawSwarm(lastBase); });
  ro2.observe(swarm);
  function drawSwarm(base) {
    lastBase = base;
    const W = Math.max(200, swarm.clientWidth), H = Math.max(50, swarm.clientHeight || 96), span = Math.max(1, tMax - tMin);
    const X = t => 4 + ((t - tMin) / span) * (W - 8);
    const Y = m => H - 14 - (Math.min(8, Math.max(0, m || 0)) / 8) * (H - 24);
    if (!base.length) { swarm.innerHTML = '<div style="padding:12px;font-size:12px;opacity:.6;">No quakes to plot for these filters.</div>'; return; }
    let h = '<svg width="' + W + '" height="' + H + '" style="display:block;cursor:crosshair;" role="img" aria-label="Magnitude versus time scatter">';
    [2, 4, 6].forEach(m => { h += '<line x1="0" x2="' + W + '" y1="' + Y(m) + '" y2="' + Y(m) + '" stroke="' + colors.grid + '"/><text x="3" y="' + (Y(m) - 2) + '" font-size="9" fill="' + colors.text + '" opacity=".5">M' + m + '</text>'; });
    if (brush) h += '<rect x="' + X(brush[0]) + '" y="0" width="' + Math.max(1, X(brush[1]) - X(brush[0])) + '" height="' + H + '" fill="' + colors.accent + '" opacity=".18"/>';
    base.forEach(q => { h += '<circle cx="' + X(q.time).toFixed(1) + '" cy="' + Y(q.mag).toFixed(1) + '" r="' + (swarmSet.has(q.id) ? 3.5 : 2.5) + '" fill="' + colorOf(q) + '" ' + (swarmSet.has(q.id) ? 'stroke="#ef4444" stroke-width="1.2"' : 'opacity=".75"') + '/>'; });
    const cur = cursor();
    if (cur !== Infinity) h += '<line x1="' + X(cur) + '" x2="' + X(cur) + '" y1="0" y2="' + H + '" stroke="' + colors.text + '" stroke-width="1.5"/>';
    h += '</svg><div style="position:absolute;top:2px;right:8px;font-size:10px;opacity:.75;">' + (swarmSet.size ? swarmSet.size + ' in swarms (red ring) | ' : '') + 'drag to filter' + (brush ? ' | <a href="#" id="swclr" style="color:' + colors.accent + ';">clear</a>' : '') + '</div>';
    swarm.innerHTML = h;
  }
  let drag = null;
  const tAt = e => { const r = swarm.getBoundingClientRect(); const f = Math.min(1, Math.max(0, (e.clientX - r.left - 4) / Math.max(1, r.width - 8))); return tMin + f * Math.max(1, tMax - tMin); };
  swarm.onpointerdown = e => { if (e.target.id === 'swclr') return; drag = { a: tAt(e), x: e.clientX }; swarm.setPointerCapture(e.pointerId); };
  swarm.onpointermove = e => { if (!drag) return; const b = tAt(e); brush = [Math.min(drag.a, b), Math.max(drag.a, b)]; drawSwarm(lastBase); };
  swarm.onpointerup = e => { if (!drag) return; if (Math.abs(e.clientX - drag.x) < 4) brush = null; drag = null; draw(); };
  swarm.onclick = e => { if (e.target.id === 'swclr') { e.preventDefault(); brush = null; draw(); } };

  // --- sonification: the shown window replayed in 12 s; pitch = magnitude, pan = longitude, playhead = the scrub ---
  const LISTEN_MS = 12000;
  function stopListen(redraw) {
    if (!lis) return;
    clearInterval(lis.iv); try { lis.ac.close(); } catch (e) { /* already closed */ }
    lis = null; scrub.value = 1000; if (redraw !== false) draw();
  }
  muteBtn.onclick = () => { save({ muted: !pref.muted }); if (lis) lis.out.gain.value = pref.muted ? 0 : 1; draw(); };
  listenBtn.onclick = () => {
    if (lis) return stopListen();
    stop();
    const inRange = lastBase.filter(q => !brush || (q.time >= brush[0] && q.time <= brush[1]));
    if (!inRange.length) { msg.style.display = 'flex'; msg.textContent = 'Nothing to play for these filters.'; setTimeout(() => { msg.style.display = 'none'; }, 1800); return; }
    const list = inRange.slice().sort((a, b) => (b.mag || 0) - (a.mag || 0)).slice(0, 150).sort((a, b) => a.time - b.time);
    const t0 = brush ? brush[0] : tMin, t1 = brush ? brush[1] : tMax, span = Math.max(1, t1 - t0);
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { msg.style.display = 'flex'; msg.textContent = 'This browser has no Web Audio.'; return; }
    const ac = new AC(), out = ac.createGain(); out.gain.value = pref.muted ? 0 : 1; out.connect(ac.destination);
    const now = ac.currentTime + 0.05;
    list.forEach(q => {
      const at = now + ((q.time - t0) / span) * (LISTEN_MS / 1000);
      const o = ac.createOscillator(), g = ac.createGain(), p = ac.createStereoPanner ? ac.createStereoPanner() : null;
      o.type = 'sine'; o.frequency.value = 220 * Math.pow(2, ((q.mag || 0) - 2) / 3);
      g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.05 + 0.04 * Math.min(6, q.mag || 0), at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
      o.connect(g); if (p) { p.pan.value = Math.max(-1, Math.min(1, (q.lon || 0) / 180)); g.connect(p); p.connect(out); } else g.connect(out);
      o.start(at); o.stop(at + 0.55);
    });
    const started = Date.now();
    const iv = setInterval(() => {
      const f = Math.min(1, (Date.now() - started) / LISTEN_MS);
      scrub.value = Math.round(((t0 + f * span - tMin) / Math.max(1, tMax - tMin)) * 1000); draw();
      if (f >= 1) stopListen();
    }, 100);
    lis = { ac, out, iv }; draw();
  };

  function draw() {
    WINDOWS.forEach(([k]) => { wb[k].style.cssText = btnCss(k === pref.win); });
    colorBtn.style.cssText = btnCss(false); colorBtn.textContent = 'Color: ' + (pref.colorBy === 'depth' ? 'depth' : 'magnitude');
    playBtn.style.cssText = btnCss(!!timer);
    listenBtn.style.cssText = btnCss(!!lis); listenBtn.textContent = lis ? 'Stop' : 'Listen';
    muteBtn.style.cssText = btnCss(false); muteBtn.textContent = pref.muted ? 'Sound off' : 'Sound on';
    magLbl.textContent = 'Min M ' + (+magIn.value).toFixed(1);
    legend.innerHTML = (pref.colorBy === 'depth'
      ? Object.keys(DEPTH_COL).map(k => [k, DEPTH_COL[k]])
      : [['<2.5', magColor(1)], ['4', magColor(4)], ['5', magColor(5)], ['6+', magColor(6)]]
    ).map(([l, c]) => '<span><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:' + c + ';"></span> ' + l + '</span>').join('');

    const cur = cursor();
    const base = all.filter(q => (q.mag || 0) >= pref.minMag && (pref.depth === 'all' || depthClass(q.depth) === pref.depth));
    shown = base.filter(q => q.time <= cur && (!brush || (q.time >= brush[0] && q.time <= brush[1])));
    scrubLbl.textContent = cur === Infinity ? 'Live: all ' + shown.length : new Date(cur).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

    layer.clearLayers();
    shown.forEach(q => {
      const c = colorOf(q);
      L.circle([q.lat, q.lon], { radius: radius(q.mag), color: isSig(q) ? '#fff' : c, fillColor: c, fillOpacity: 0.55, weight: isSig(q) ? 2 : 1 }).on('click', () => showDetail(q)).addTo(layer);
      if (swarmSet.has(q.id)) L.circleMarker([q.lat, q.lon], { radius: 12, color: '#ef4444', weight: 1.5, dashArray: '3 3', fill: false, interactive: false }).addTo(layer);
    });

    side.innerHTML = '';
    if (!shown.length) side.appendChild(el('div', 'padding:16px;font-size:13px;opacity:.6;text-align:center;', 'No earthquakes match these filters.'));
    shown.slice().sort((a, b) => (b.mag || 0) - (a.mag || 0)).slice(0, 150).forEach(q => {
      const row = el('div', 'display:flex;gap:8px;align-items:center;padding:6px 10px;border-bottom:1px solid ' + colors.grid + ';cursor:pointer;' + (q.id === selected ? 'background:' + colors.grid + ';' : ''));
      row.append(el('div', 'min-width:32px;height:32px;border-radius:50%;background:' + colorOf(q) + ';color:#fff;font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center;', q.mag == null ? '?' : q.mag.toFixed(1)));
      const info = el('div', 'min-width:0;');
      info.append(el('div', 'font-size:11px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', (isSig(q) ? '! ' : '') + (q.place || 'Unknown')), el('div', 'font-size:10px;opacity:.6;', (swarmSet.has(q.id) ? 'SWARM | ' : '') + ago(q.time) + ' | ' + Math.round(q.depth) + ' km'));
      row.appendChild(info);
      row.onclick = () => { map.flyTo([q.lat, q.lon], Math.min(8, Math.max(4, Math.round((q.mag || 2) + 2))), { duration: 0.8 }); showDetail(q); };
      side.appendChild(row);
    });

    const top1 = shown.reduce((a, q) => (a && (a.mag || 0) >= (q.mag || 0) ? a : q), null);
    const nSig = shown.filter(isSig).length;
    stats.innerHTML = '<span>' + shown.length + ' / ' + all.length + ' quakes</span>' + (nSig ? '<span style="color:#ef4444;font-weight:700;">' + nSig + ' significant</span>' : '') + (top1 && top1.mag != null ? '<b style="color:' + magColor(top1.mag) + ';">Strongest M ' + top1.mag.toFixed(1) + '</b>' : '');
    drawCharts(base); drawSwarm(base);
  }

  async function load() {
    stop(); msg.style.display = 'flex'; msg.textContent = 'Loading earthquakes...';
    try {
      const feed = WINDOWS.find(w => w[0] === pref.win)[2];
      const res = await ctx.data.http({ url: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/' + feed + '.geojson', cacheSeconds: 60 });
      if (res.status !== 200 || !res.data || !Array.isArray(res.data.features)) throw new Error('USGS feed returned status ' + res.status);
      all = res.data.features.filter(f => f.geometry && f.geometry.coordinates && f.properties).map(f => {
        const [lon, lat, depth] = f.geometry.coordinates, p = f.properties;
        return { id: f.id, lon, lat, depth: depth || 0, mag: p.mag, place: p.place, time: p.time, url: p.url, sig: p.sig || 0, felt: p.felt, tsunami: p.tsunami };
      });
      tMin = Math.min(...all.map(q => q.time)); tMax = Math.max(...all.map(q => q.time));
      if (!all.length) { tMin = Date.now() - 864e5; tMax = Date.now(); }
      swarmSet = findSwarms(all); brush = null;
      scrub.value = 1000; msg.style.display = 'none'; draw();
    } catch (e) {
      msg.style.display = 'flex';
      msg.textContent = 'Could not load earthquakes (' + e.message + '). Pick a window to retry; it will also retry automatically.';
    }
  }

  draw();
  await load();
  const poll = setInterval(() => { if (!timer && +scrub.value >= 1000) load(); }, 60000);
}
