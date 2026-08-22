export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persisted state ──────────────────────────────────────────────────────
  const saved = ctx.state;
  let currentTopic    = saved.topic    || '';
  let currentWindow   = saved.window   || '7d';
  let currentLang     = saved.lang     || 'all';

  // ── Layout ───────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;background:${colors.background};color:${colors.text};font-family:sans-serif;overflow:hidden;`;

  // toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `display:flex;align-items:center;gap:6px;padding:8px 10px;flex-shrink:0;flex-wrap:wrap;border-bottom:1px solid ${colors.grid};`;

  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.placeholder = 'Search topic…';
  searchInput.value = currentTopic;
  searchInput.style.cssText = `flex:1;min-width:120px;padding:6px 10px;border-radius:6px;border:1px solid ${colors.grid};background:${dark?'#1e1e2e':'#f4f4f8'};color:${colors.text};font-size:13px;outline:none;`;

  // Window selector
  const windowSel = document.createElement('select');
  windowSel.style.cssText = `padding:6px 8px;border-radius:6px;border:1px solid ${colors.grid};background:${dark?'#1e1e2e':'#f4f4f8'};color:${colors.text};font-size:13px;cursor:pointer;`;
  [['24h','24 h'],['3d','3 days'],['7d','7 days'],['30d','30 days']].forEach(([v,l])=>{
    const o = document.createElement('option');
    o.value = v; o.textContent = l;
    if (v === currentWindow) o.selected = true;
    windowSel.appendChild(o);
  });

  // Language selector
  const langSel = document.createElement('select');
  langSel.style.cssText = windowSel.style.cssText;
  [
    ['all','All languages'],['english','English'],['spanish','Spanish'],
    ['french','French'],['german','German'],['arabic','Arabic'],
    ['chinese','Chinese'],['russian','Russian'],['portuguese','Portuguese'],
    ['japanese','Japanese'],['hindi','Hindi'],
  ].forEach(([v,l])=>{
    const o = document.createElement('option');
    o.value = v; o.textContent = l;
    if (v === currentLang) o.selected = true;
    langSel.appendChild(o);
  });

  const searchBtn = document.createElement('button');
  searchBtn.textContent = 'Search';
  searchBtn.style.cssText = `padding:6px 14px;border-radius:6px;border:none;background:${colors.accent};color:#fff;font-size:13px;cursor:pointer;font-weight:600;white-space:nowrap;`;

  toolbar.append(searchInput, windowSel, langSel, searchBtn);

  // main area
  const mainArea = document.createElement('div');
  mainArea.style.cssText = `display:flex;flex:1;min-height:0;overflow:hidden;`;

  const mapContainer = document.createElement('div');
  mapContainer.style.cssText = `flex:1;min-width:0;position:relative;`;

  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `width:100%;height:100%;`;
  mapContainer.appendChild(mapDiv);

  const listPanel = document.createElement('div');
  listPanel.style.cssText = `width:280px;flex-shrink:0;overflow-y:auto;border-left:1px solid ${colors.grid};display:flex;flex-direction:column;`;

  mainArea.append(mapContainer, listPanel);

  // timeline canvas
  const timelineWrap = document.createElement('div');
  timelineWrap.style.cssText = `flex-shrink:0;height:90px;border-top:1px solid ${colors.grid};position:relative;padding:0 10px;`;
  const tlCanvas = document.createElement('canvas');
  tlCanvas.style.cssText = `width:100%;height:100%;cursor:crosshair;`;
  timelineWrap.appendChild(tlCanvas);

  ctx.mount.append(toolbar, mainArea, timelineWrap);

  // status label
  const statusLabel = document.createElement('div');
  statusLabel.style.cssText = `position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);font-size:14px;color:${colors.text};opacity:.7;pointer-events:none;text-align:center;padding:20px;`;
  statusLabel.textContent = 'Enter a topic and press Search';
  mapDiv.style.position = 'relative';
  mapDiv.appendChild(statusLabel);

  // ── Leaflet ───────────────────────────────────────────────────────────────
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);

  const mcLink = document.createElement('link');
  mcLink.rel = 'stylesheet';
  mcLink.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css';
  document.head.appendChild(mcLink);
  const mcLinkD = document.createElement('link');
  mcLinkD.rel = 'stylesheet';
  mcLinkD.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css';
  document.head.appendChild(mcLinkD);

  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
  await import('https://esm.sh/leaflet.markercluster@1');

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  });

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 10], 2);
  L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  ctx.onThemeChange(() => {});

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(mapDiv);
  ctx.onCleanup(() => ro.disconnect());

  // Legend
  const legend = L.control({ position: 'bottomleft' });
  legend.onAdd = () => {
    const d = document.createElement('div');
    d.style.cssText = `background:${dark?'rgba(0,0,0,.7)':'rgba(255,255,255,.85)'};padding:8px 12px;border-radius:8px;font-size:12px;line-height:1.8;color:${colors.text};`;
    d.innerHTML = `<b style="display:block;margin-bottom:4px">Coverage tone</b>
      <span style="color:#e53935">● Negative</span> (&lt; −2)<br>
      <span style="color:#f59e0b">● Neutral</span> (−2 to +2)<br>
      <span style="color:#43a047">● Positive</span> (&gt; +2)`;
    return d;
  };

  // ── Tone helpers ──────────────────────────────────────────────────────────
  function toneColor(t) {
    if (t == null) return '#78909c';
    if (t < -2) return '#e53935';
    if (t > 2)  return '#43a047';
    return '#f59e0b';
  }
  function makeIcon(tone) {
    const c = toneColor(tone);
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='14' height='14'><circle cx='7' cy='7' r='6' fill='${c}' stroke='#fff' stroke-width='1.5'/></svg>`;
    return L.divIcon({ html: svg, className: '', iconSize: [14,14], iconAnchor: [7,7], popupAnchor: [0,-10] });
  }

  // ── Timeline brush state ──────────────────────────────────────────────────
  let tlData    = [];   // [{ date:'YYYY-MM-DD', count, avgTone }]
  let brushStart = null;
  let brushEnd   = null;
  let brushActive = false;
  let isDragging = false, isResizingL = false, isResizingR = false, dragMoved = false;
  let dragX0 = 0, brushX0 = 0, brushX1 = 0;
  let allFeatures = []; // full artgeo + tone merged
  let markerLayer  = null;

  // ── Brush filter helper ───────────────────────────────────────────────────
  function featureInBrush(f) {
    if (!brushActive || brushStart == null || brushEnd == null) return true;
    const raw = f.properties.seendate || '';
    if (!raw) return true;
    const d = raw.slice(0,8); // YYYYMMDD
    return d >= brushStart && d <= brushEnd;
  }

  // ── Render map markers ────────────────────────────────────────────────────
  function renderMarkers() {
    if (markerLayer) { map.removeLayer(markerLayer); markerLayer = null; }
    const visible = allFeatures.filter(featureInBrush);
    if (!visible.length) return;

    const group = L.markerClusterGroup({ maxClusterRadius: 40, disableClusteringAtZoom: 7 });
    visible.forEach(f => {
      const coords = f.geometry && f.geometry.coordinates;
      if (!coords) return;
      const [lng, lat] = coords;
      const p = f.properties || {};
      const tone = p.tone;
      const marker = L.marker([lat, lng], { icon: makeIcon(tone) });
      const img = p.socialimage ? `<img src="${ctx.image(p.socialimage)}" style="width:100%;border-radius:4px;margin-bottom:6px;max-height:100px;object-fit:cover;">` : '';
      const toneStr = tone != null ? `<span style="color:${toneColor(tone)};font-weight:600">${tone > 0?'+':''}${tone.toFixed(1)}</span>` : '—';
      marker.bindPopup(`<div style="width:220px;font-size:12px;font-family:sans-serif">
        ${img}
        <b style="font-size:13px">${p.name||p.title||'Article'}</b><br>
        <span style="color:#888">${p.domain||''}</span><br>
        Tone: ${toneStr}<br>
        <a href="${p.url||p.sourceurl||'#'}" target="_blank" style="color:#4f8ef7">Open article ↗</a>
      </div>`, { maxWidth: 240 });
      group.addLayer(marker);
    });
    map.addLayer(group);
    markerLayer = group;
    renderList(visible);
  }

  // ── Render article list ───────────────────────────────────────────────────
  function renderList(features) {
    listPanel.innerHTML = '';
    if (!features.length) {
      listPanel.innerHTML = `<div style="padding:16px;font-size:13px;opacity:.6">No articles in selection</div>`;
      return;
    }
    const sorted = [...features].sort((a,b) => {
      const da = a.properties.seendate||'', db = b.properties.seendate||'';
      return db.localeCompare(da);
    });
    sorted.forEach(f => {
      const p = f.properties || {};
      const card = document.createElement('div');
      card.style.cssText = `padding:10px 12px;border-bottom:1px solid ${colors.grid};cursor:pointer;display:flex;gap:8px;align-items:flex-start;`;
      card.onmouseover = () => card.style.background = dark?'#1a1a2e':'#f0f4ff';
      card.onmouseout  = () => card.style.background = '';

      const dot = document.createElement('span');
      dot.style.cssText = `width:8px;height:8px;border-radius:50%;background:${toneColor(p.tone)};flex-shrink:0;margin-top:4px;`;

      const info = document.createElement('div');
      info.style.cssText = 'min-width:0;flex:1;';
      const seendate = p.seendate||'';
      let timeStr = '';
      if (seendate.length >= 15) {
        timeStr = `${seendate.slice(0,4)}-${seendate.slice(4,6)}-${seendate.slice(6,8)} ${seendate.slice(9,11)}:${seendate.slice(11,13)}`;
      }
      const toneStr = p.tone != null ? `${p.tone > 0?'+':''}${p.tone.toFixed(1)}` : '';
      info.innerHTML = `
        <div style="font-size:12px;font-weight:600;line-height:1.3;margin-bottom:2px;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical">${p.name||p.title||'Article'}</div>
        <div style="font-size:11px;color:${colors.text};opacity:.6">${p.domain||''}${toneStr?` · Tone ${toneStr}`:''}</div>
        <div style="font-size:10px;opacity:.45">${timeStr}</div>`;

      card.appendChild(dot);
      card.appendChild(info);
      card.onclick = () => window.open(p.url||p.sourceurl||'#', '_blank');
      listPanel.appendChild(card);
    });
  }

  // ── Timeline drawing ──────────────────────────────────────────────────────
  function drawTimeline() {
    const W = tlCanvas.offsetWidth, H = tlCanvas.offsetHeight;
    tlCanvas.width  = W * devicePixelRatio;
    tlCanvas.height = H * devicePixelRatio;
    const g = tlCanvas.getContext('2d');
    g.scale(devicePixelRatio, devicePixelRatio);

    const PAD_L = 36, PAD_R = 10, PAD_T = 14, PAD_B = 22;
    const cW = W - PAD_L - PAD_R, cH = H - PAD_T - PAD_B;
    if (!tlData.length) {
      g.fillStyle = colors.text; g.globalAlpha = .4;
      g.font = '11px sans-serif'; g.textAlign = 'center';
      g.fillText('Volume timeline will appear after search', W/2, H/2);
      g.globalAlpha = 1; return;
    }

    const n = tlData.length;
    const maxCount = Math.max(...tlData.map(d=>d.count), 1);
    const bw = cW / n;

    // brush pixel range
    let bx0 = -1, bx1 = -1;
    if (brushActive && brushStart && brushEnd) {
      const dates = tlData.map(d=>d.date);
      const bi0 = dates.indexOf(brushStart), bi1 = dates.indexOf(brushEnd);
      if (bi0 >= 0 && bi1 >= 0) {
        bx0 = PAD_L + bi0 * bw;
        bx1 = PAD_L + (bi1 + 1) * bw;
      }
    }

    tlData.forEach((d, i) => {
      const x = PAD_L + i * bw;
      const bh = (d.count / maxCount) * cH;
      const y = PAD_T + cH - bh;

      const inBrush = !brushActive || (bx0 < 0) ||
        (PAD_L + i * bw >= bx0 - .5 && PAD_L + (i+1) * bw <= bx1 + .5);

      g.globalAlpha = inBrush ? .9 : .3;
      g.fillStyle = toneColor(d.avgTone);
      g.fillRect(x + 1, y, bw - 2, bh);
      g.globalAlpha = 1;
    });

    // brush overlay
    if (brushActive && bx0 >= 0 && bx1 > bx0) {
      g.fillStyle = 'rgba(79,142,247,.15)';
      g.fillRect(bx0, PAD_T, bx1 - bx0, cH);
      g.strokeStyle = '#4f8ef7';
      g.lineWidth = 1.5;
      g.strokeRect(bx0, PAD_T, bx1 - bx0, cH);
    }

    // x-axis labels
    g.fillStyle = colors.text; g.globalAlpha = .5; g.font = '10px sans-serif'; g.textAlign = 'center';
    const step = Math.max(1, Math.floor(n / 6));
    tlData.forEach((d, i) => {
      if (i % step === 0) g.fillText(d.date.slice(5), PAD_L + i * bw + bw/2, H - 4);
    });

    // y-axis
    g.textAlign = 'right';
    g.fillText(maxCount, PAD_L - 3, PAD_T + 8);
    g.fillText(0, PAD_L - 3, PAD_T + cH);
    g.globalAlpha = 1;
  }

  // ── Timeline brush interaction ────────────────────────────────────────────
  function xToIndex(px) {
    const W = tlCanvas.offsetWidth, PAD_L = 36, PAD_R = 10;
    const cW = W - PAD_L - PAD_R;
    const n = tlData.length;
    const bw = cW / n;
    return Math.min(n - 1, Math.max(0, Math.floor((px - PAD_L) / bw)));
  }
  function indexToX(i) {
    const W = tlCanvas.offsetWidth, PAD_L = 36, PAD_R = 10;
    const cW = W - PAD_L - PAD_R;
    const bw = cW / tlData.length;
    return PAD_L + i * bw;
  }
  function applyBrush() {
    if (!brushActive || brushStart == null || brushEnd == null) return;
    renderMarkers();
  }

  tlCanvas.addEventListener('mousedown', e => {
    if (!tlData.length) return;
    const rect = tlCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    dragX0 = mx;
    dragMoved = false;

    if (brushActive && brushStart && brushEnd) {
      const dates = tlData.map(d=>d.date);
      const bi0 = dates.indexOf(brushStart), bi1 = dates.indexOf(brushEnd);
      if (bi0 >= 0 && bi1 >= 0) {
        brushX0 = indexToX(bi0); brushX1 = indexToX(bi1 + 1);
        const HANDLE = 8;
        if (Math.abs(mx - brushX0) <= HANDLE) { isResizingL = true; return; }
        if (Math.abs(mx - brushX1) <= HANDLE) { isResizingR = true; return; }
        if (mx > brushX0 && mx < brushX1) { isDragging = true; return; }
      }
    }
    // new brush
    brushActive = false;
    const i = xToIndex(mx);
    brushStart = tlData[i].date;
    brushEnd   = tlData[i].date;
    brushActive = true;
    isResizingR = true;
  });

  window.addEventListener('mousemove', e => {
    if (!isDragging && !isResizingL && !isResizingR) return;
    const rect = tlCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    dragMoved = true;

    if (isResizingR) {
      const i = xToIndex(mx);
      const dates = tlData.map(d=>d.date);
      const si = dates.indexOf(brushStart);
      if (i >= si) brushEnd = tlData[i].date;
      else { brushEnd = brushStart; brushStart = tlData[i].date; }
    } else if (isResizingL) {
      const i = xToIndex(mx);
      const dates = tlData.map(d=>d.date);
      const ei = dates.indexOf(brushEnd);
      if (i <= ei) brushStart = tlData[i].date;
      else { brushStart = brushEnd; brushEnd = tlData[i].date; }
    } else if (isDragging) {
      const W = tlCanvas.offsetWidth, PAD_L = 36, PAD_R = 10;
      const cW = W - PAD_L - PAD_R;
      const bw = cW / tlData.length;
      const dx = Math.round((mx - dragX0) / bw);
      if (dx !== 0) {
        const dates = tlData.map(d=>d.date);
        const bi0 = dates.indexOf(brushStart), bi1 = dates.indexOf(brushEnd);
        const nb0 = Math.max(0, Math.min(tlData.length - 1, bi0 + dx));
        const nb1 = Math.max(0, Math.min(tlData.length - 1, bi1 + dx));
        if (nb0 !== bi0 && nb1 !== bi1) {
          brushStart = tlData[nb0].date;
          brushEnd   = tlData[nb1].date;
          dragX0 = mx;
        }
      }
    }
    drawTimeline();
    applyBrush();
  });

  window.addEventListener('mouseup', () => {
    isDragging = false; isResizingL = false; isResizingR = false;
  });

  tlCanvas.addEventListener('dblclick', () => {
    brushActive = false; brushStart = null; brushEnd = null;
    drawTimeline(); renderMarkers();
  });

  // ── Parse GDELT seendate ──────────────────────────────────────────────────
  function parseSeendate(s) {
    if (!s || s.length < 8) return null;
    return `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}`;
  }

  // ── Main search ───────────────────────────────────────────────────────────
  async function doSearch() {
    const topic = searchInput.value.trim();
    if (!topic) return;
    currentTopic  = topic;
    currentWindow = windowSel.value;
    currentLang   = langSel.value;
    ctx.setState({ topic: currentTopic, window: currentWindow, lang: currentLang });

    statusLabel.textContent = 'Searching…';
    statusLabel.style.display = 'block';
    if (markerLayer) { map.removeLayer(markerLayer); markerLayer = null; }
    listPanel.innerHTML = `<div style="padding:16px;font-size:13px;opacity:.6">Loading…</div>`;
    tlData = []; brushActive = false; brushStart = null; brushEnd = null;
    drawTimeline();
    legend.remove();

    // Build query string with language filter
    let q = topic;
    if (currentLang !== 'all') q += ` sourcelang:${currentLang}`;

    const base = 'https://api.gdeltproject.org/api/v2/doc/doc?maxrecords=250&timespan=' + currentWindow;
    const qenc = encodeURIComponent(q);

    // Fetch artlist (tone), artgeo, and timelinevol in sequence (GDELT rate limit: 1 req/5s)
    // Use long cacheSeconds so repeated same-query searches don't trip the limit.
    const CACHE = 3600;

    const artlistRes = await ctx.data.http({ url: `${base}&query=${qenc}&mode=artlist&format=json`, cacheSeconds: CACHE });
    if (artlistRes.status === 429) {
      statusLabel.textContent = 'GDELT is rate-limiting — try again shortly.'; return;
    }
    if (!artlistRes.data || !artlistRes.data.articles) {
      statusLabel.textContent = artlistRes.data == null
        ? `GDELT error: ${artlistRes.text?.slice(0,120)||'unknown'}`
        : 'No articles found.';
      return;
    }

    // Build tone lookup by url
    const toneMap = {};
    (artlistRes.data.articles || []).forEach(a => {
      if (a.url) toneMap[a.url] = parseFloat(a.tone) || 0;
    });

    const geoRes = await ctx.data.http({ url: `${base}&query=${qenc}&mode=artgeo&format=geojson`, cacheSeconds: CACHE });
    if (geoRes.status === 429) {
      statusLabel.textContent = 'GDELT is rate-limiting — try again shortly.'; return;
    }

    // timelinevol
    const volRes = await ctx.data.http({ url: `${base}&query=${qenc}&mode=timelinevol&format=json`, cacheSeconds: CACHE });

    // Process geo features
    allFeatures = [];
    if (geoRes.data && geoRes.data.features) {
      geoRes.data.features.forEach(f => {
        const p = f.properties || {};
        // try to match tone by url or sourceurl
        let tone = null;
        const u = p.url || p.sourceurl;
        if (u && toneMap[u] != null) tone = toneMap[u];
        else tone = 0; // default neutral
        f.properties = { ...p, tone, seendate: p.seendate || '' };
        allFeatures.push(f);
      });
    }

    // Process timeline volume
    if (volRes.data && volRes.data.timeline && volRes.data.timeline[0] && volRes.data.timeline[0].data) {
      const raw = volRes.data.timeline[0].data;
      // aggregate by day
      const dayMap = {};
      raw.forEach(pt => {
        const d = parseSeendate(pt.date || '');
        if (!d) return;
        if (!dayMap[d]) dayMap[d] = { count: 0, toneSum: 0, toneN: 0 };
        dayMap[d].count += (pt.value || 0);
      });
      // compute avg tone per day from features
      allFeatures.forEach(f => {
        const d = parseSeendate(f.properties.seendate || '');
        if (!d || !dayMap[d]) return;
        dayMap[d].toneSum += (f.properties.tone || 0);
        dayMap[d].toneN++;
      });
      tlData = Object.entries(dayMap)
        .sort(([a],[b]) => a.localeCompare(b))
        .map(([date, v]) => ({
          date,
          count: v.count,
          avgTone: v.toneN > 0 ? v.toneSum / v.toneN : 0,
        }));
    } else {
      // fallback: count features per day
      const dayMap = {};
      allFeatures.forEach(f => {
        const d = parseSeendate(f.properties.seendate || '');
        if (!d) return;
        if (!dayMap[d]) dayMap[d] = { count: 0, toneSum: 0, n: 0 };
        dayMap[d].count++;
        dayMap[d].toneSum += (f.properties.tone || 0);
        dayMap[d].n++;
      });
      tlData = Object.entries(dayMap)
        .sort(([a],[b]) => a.localeCompare(b))
        .map(([date, v]) => ({ date, count: v.count, avgTone: v.n ? v.toneSum/v.n : 0 }));
    }

    statusLabel.style.display = 'none';
    legend.addTo(map);
    drawTimeline();
    renderMarkers();

    if (!allFeatures.length) {
      listPanel.innerHTML = `<div style="padding:16px;font-size:13px;opacity:.6">No geocoded articles found. Try broadening the query.</div>`;
    }
  }

  // ── Wire up controls ──────────────────────────────────────────────────────
  searchBtn.addEventListener('click', doSearch);
  searchInput.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });
  windowSel.addEventListener('change', () => {
    currentWindow = windowSel.value;
    ctx.setState({ topic: currentTopic, window: currentWindow, lang: currentLang });
    if (currentTopic) doSearch();
  });
  langSel.addEventListener('change', () => {
    currentLang = langSel.value;
    ctx.setState({ topic: currentTopic, window: currentWindow, lang: currentLang });
    if (currentTopic) doSearch();
  });

  // Initial draw
  drawTimeline();
  const tlRo = new ResizeObserver(drawTimeline);
  tlRo.observe(tlCanvas);
  ctx.onCleanup(() => tlRo.disconnect());

  ctx.onCleanup(() => { legend.remove(); map.remove(); });

  // Auto-search if topic was saved
  if (currentTopic) doSearch();
}
