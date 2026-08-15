
export async function render(ctx) {
  // ── Persist state ────────────────────────────────────────────────────────
  let currentTopic    = ctx.state.topic    || '';
  let currentWindow   = ctx.state.window   || '3d';
  let currentLang     = ctx.state.lang     || 'all';
  let brushStart      = null;
  let brushEnd        = null;
  let allArticles     = [];
  let timelineData    = [];
  let articleToneMap  = {};   // url -> tone
  let L, markerClusterGroup;

  const WINDOWS = { '24h': 1, '3d': 3, '7d': 7, '30d': 30 };
  const LANGS = [
    ['all','All'],['English','English'],['Spanish','Spanish'],['French','French'],
    ['German','German'],['Arabic','Arabic'],['Chinese','Chinese'],['Russian','Russian'],
    ['Portuguese','Portuguese'],['Japanese','Japanese'],['Hindi','Hindi'],
  ];

  const C = ctx.theme.colors;

  // ── Root layout ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;font-family:sans-serif;background:${C.background};color:${C.text};overflow:hidden`;

  // Top bar
  const topBar = document.createElement('div');
  topBar.style.cssText = `display:flex;gap:6px;padding:8px;flex-shrink:0;flex-wrap:wrap;align-items:center;border-bottom:1px solid ${C.grid}`;

  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'Search topic…';
  input.value = currentTopic;
  input.style.cssText = `flex:1;min-width:120px;padding:6px 10px;border-radius:6px;border:1px solid ${C.grid};background:${C.background};color:${C.text};font-size:13px`;

  const windowSel = document.createElement('select');
  windowSel.style.cssText = `padding:6px 8px;border-radius:6px;border:1px solid ${C.grid};background:${C.background};color:${C.text};font-size:13px`;
  [['24h','24 h'],['3d','3 days'],['7d','7 days'],['30d','30 days']].forEach(([v,l])=>{
    const o = document.createElement('option'); o.value=v; o.textContent=l;
    if(v===currentWindow) o.selected=true;
    windowSel.appendChild(o);
  });

  const langSel = document.createElement('select');
  langSel.style.cssText = `padding:6px 8px;border-radius:6px;border:1px solid ${C.grid};background:${C.background};color:${C.text};font-size:13px`;
  LANGS.forEach(([v,l])=>{
    const o = document.createElement('option'); o.value=v; o.textContent=l;
    if(v===currentLang) o.selected=true;
    langSel.appendChild(o);
  });

  const searchBtn = document.createElement('button');
  searchBtn.textContent = 'Search';
  searchBtn.style.cssText = `padding:6px 14px;border-radius:6px;border:none;background:${C.accent};color:#fff;font-size:13px;cursor:pointer`;

  const statusEl = document.createElement('span');
  statusEl.style.cssText = `font-size:12px;color:${C.text};opacity:0.7;white-space:nowrap`;

  topBar.append(input, windowSel, langSel, searchBtn, statusEl);

  // Main area: map + list
  const mainArea = document.createElement('div');
  mainArea.style.cssText = `display:flex;flex:1;overflow:hidden;min-height:0`;

  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `flex:1;min-width:0;position:relative`;

  const listDiv = document.createElement('div');
  listDiv.style.cssText = `width:300px;overflow-y:auto;border-left:1px solid ${C.grid};background:${C.background}`;

  mainArea.append(mapDiv, listDiv);

  // Timeline canvas
  const timelineWrap = document.createElement('div');
  timelineWrap.style.cssText = `flex-shrink:0;height:80px;border-top:1px solid ${C.grid};position:relative;background:${C.background}`;
  const tlCanvas = document.createElement('canvas');
  tlCanvas.style.cssText = `width:100%;height:100%;display:block;cursor:crosshair`;
  timelineWrap.appendChild(tlCanvas);

  const brushResetHint = document.createElement('div');
  brushResetHint.textContent = 'Double-click to reset';
  brushResetHint.style.cssText = `position:absolute;right:8px;bottom:4px;font-size:10px;color:${C.text};opacity:0.4;pointer-events:none`;
  timelineWrap.appendChild(brushResetHint);

  ctx.mount.append(topBar, mainArea, timelineWrap);

  // ── Tone helpers ─────────────────────────────────────────────────────────
  function toneColor(tone) {
    if (tone === null || tone === undefined || isNaN(tone)) return '#888';
    if (tone < -2) return '#e05252';
    if (tone >  2) return '#52b052';
    return '#d4a017';
  }
  function toneBand(tone) {
    if (tone === null || tone === undefined || isNaN(tone)) return 'Neutral';
    if (tone < -2) return 'Negative';
    if (tone >  2) return 'Positive';
    return 'Neutral';
  }

  // ── Leaflet + clustering ──────────────────────────────────────────────────
  const leafletCSS = document.createElement('link');
  leafletCSS.rel = 'stylesheet';
  leafletCSS.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(leafletCSS);

  const mcCSS1 = document.createElement('link');
  mcCSS1.rel = 'stylesheet';
  mcCSS1.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css';
  document.head.appendChild(mcCSS1);

  const mcCSS2 = document.createElement('link');
  mcCSS2.rel = 'stylesheet';
  mcCSS2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css';
  document.head.appendChild(mcCSS2);

  L = (await import('https://esm.sh/leaflet@1.9.4')).default;
  await import('https://esm.sh/leaflet.markercluster@1');

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  });

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
  L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  ctx.onThemeChange(() => {});

  // Legend
  const legend = L.control({ position: 'bottomleft' });
  legend.onAdd = () => {
    const d = L.DomUtil.create('div');
    d.style.cssText = `background:rgba(0,0,0,0.65);padding:8px 10px;border-radius:6px;font-size:12px;color:#fff;line-height:1.6`;
    d.innerHTML = `<b style="display:block;margin-bottom:4px">Tone</b>
      <span style="color:#e05252">●</span> Negative (&lt;−2)<br>
      <span style="color:#d4a017">●</span> Neutral (−2 to +2)<br>
      <span style="color:#52b052">●</span> Positive (&gt;+2)`;
    return d;
  };
  legend.addTo(map);

  // Cluster group (re-created each search)
  let clusterLayer = null;

  function buildMarkers(articles) {
    if (clusterLayer) { map.removeLayer(clusterLayer); clusterLayer = null; }
    if (!articles.length) return;

    clusterLayer = L.markerClusterGroup({
      maxClusterRadius: 50,
      iconCreateFunction(cluster) {
        const children = cluster.getAllChildMarkers();
        const avg = children.reduce((s, m) => s + (m._tone || 0), 0) / children.length;
        const col = toneColor(avg);
        const n = cluster.getChildCount();
        const size = n > 100 ? 44 : n > 20 ? 36 : 28;
        return L.divIcon({
          html: `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${col};opacity:0.85;display:flex;align-items:center;justify-content:center;color:#fff;font-size:11px;font-weight:bold;border:2px solid #fff">${n}</div>`,
          className: '',
          iconSize: [size, size],
          iconAnchor: [size/2, size/2],
        });
      }
    });

    articles.forEach(art => {
      if (!art.lat || !art.lng) return;
      const tone = articleToneMap[art.url] ?? null;
      const col  = toneColor(tone);
      const icon = L.divIcon({
        html: `<div style="width:12px;height:12px;border-radius:50%;background:${col};border:1.5px solid #fff;opacity:0.9"></div>`,
        className: '', iconSize: [12,12], iconAnchor: [6,6],
      });
      const marker = L.marker([art.lat, art.lng], { icon });
      marker._tone = tone;
      const toneStr = tone !== null ? `${tone > 0 ? '+' : ''}${tone.toFixed(1)}` : 'n/a';
      const img = art.image ? `<img src="${ctx.image(art.image)}" style="width:100%;height:70px;object-fit:cover;border-radius:4px;margin-bottom:4px">` : '';
      marker.bindPopup(`
        <div style="max-width:220px;font-family:sans-serif">
          ${img}
          <div style="font-size:12px;font-weight:bold;line-height:1.3;margin-bottom:4px">${art.title}</div>
          <div style="font-size:11px;opacity:0.7">${art.domain} · ${art.time}</div>
          <div style="font-size:11px;margin-top:3px">Tone: <span style="color:${col};font-weight:bold">${toneStr}</span> (${toneBand(tone)})</div>
          <a href="${art.url}" target="_blank" style="font-size:11px;color:#4a9eff;display:block;margin-top:4px">Read article ↗</a>
        </div>`);
      clusterLayer.addLayer(marker);
    });

    map.addLayer(clusterLayer);
  }

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(mapDiv);
  ctx.onCleanup(() => ro.disconnect());

  // ── List panel ────────────────────────────────────────────────────────────
  function renderList(articles) {
    listDiv.innerHTML = '';
    if (!articles.length) {
      const m = document.createElement('div');
      m.style.cssText = `padding:20px;text-align:center;opacity:0.5;font-size:13px`;
      m.textContent = 'No articles in range';
      listDiv.appendChild(m);
      return;
    }
    articles.forEach(art => {
      const tone = articleToneMap[art.url] ?? null;
      const col  = toneColor(tone);
      const toneStr = tone !== null ? `${tone > 0?'+':''}${tone.toFixed(1)}` : '–';
      const el = document.createElement('a');
      el.href = art.url; el.target = '_blank';
      el.style.cssText = `display:flex;gap:8px;padding:8px;border-bottom:1px solid ${C.grid};text-decoration:none;color:${C.text};align-items:flex-start;transition:background 0.15s`;
      el.onmouseenter = () => el.style.background = C.grid;
      el.onmouseleave = () => el.style.background = 'transparent';

      const dot = document.createElement('span');
      dot.style.cssText = `flex-shrink:0;width:10px;height:10px;border-radius:50%;background:${col};margin-top:4px`;

      const body = document.createElement('div');
      body.style.cssText = `flex:1;min-width:0`;

      const headline = document.createElement('div');
      headline.style.cssText = `font-size:12px;font-weight:600;line-height:1.3;margin-bottom:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis`;
      headline.textContent = art.title;

      const meta = document.createElement('div');
      meta.style.cssText = `font-size:11px;opacity:0.6`;
      meta.textContent = `${art.domain} · ${art.time} · Tone: ${toneStr}`;

      body.append(headline, meta);
      el.append(dot, body);
      listDiv.appendChild(el);
    });
  }

  // ── Timeline (brush) ──────────────────────────────────────────────────────
  let isDragging = false, dragMode = null, dragStartX = 0, dragBrushStartInit = null, dragBrushEndInit = null;

  function drawTimeline() {
    const dpr = window.devicePixelRatio || 1;
    const W   = timelineWrap.clientWidth;
    const H   = timelineWrap.clientHeight;
    tlCanvas.width  = W * dpr;
    tlCanvas.height = H * dpr;
    tlCanvas.style.width  = W + 'px';
    tlCanvas.style.height = H + 'px';
    const g = tlCanvas.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0, 0, W, H);
    if (!timelineData.length) return;

    const PAD = { l: 36, r: 10, t: 10, b: 22 };
    const cw = W - PAD.l - PAD.r;
    const ch = H - PAD.t - PAD.b;
    const n  = timelineData.length;
    const barW = Math.max(2, cw / n - 2);
    const maxVal = Math.max(1, ...timelineData.map(d => d.count));

    timelineData.forEach((d, i) => {
      const x   = PAD.l + (i / n) * cw;
      const bh  = (d.count / maxVal) * ch;
      const y   = PAD.t + ch - bh;
      const inBrush = !brushStart || (d.dateStr >= brushStart && d.dateStr <= brushEnd);
      const col = inBrush ? (d.avgTone !== null ? toneColor(d.avgTone) : C.accent) : C.grid;
      g.globalAlpha = inBrush ? 0.85 : 0.35;
      g.fillStyle = col;
      g.fillRect(x, y, barW, bh);
    });
    g.globalAlpha = 1;

    // Brush overlay
    if (brushStart && brushEnd) {
      const bxs = brushStart <= brushEnd ? brushStart : brushEnd;
      const bxe = brushStart <= brushEnd ? brushEnd   : brushStart;
      const idx1 = timelineData.findIndex(d => d.dateStr >= bxs);
      const idx2 = [...timelineData].reverse().findIndex(d => d.dateStr <= bxe);
      const xi1 = idx1 < 0 ? 0        : PAD.l + (idx1 / n) * cw;
      const xi2 = idx2 < 0 ? PAD.l+cw : PAD.l + ((n-1-idx2) / n) * cw + barW + 2;
      g.fillStyle = 'rgba(74,158,255,0.12)';
      g.fillRect(xi1, PAD.t, xi2-xi1, ch);
      g.strokeStyle = 'rgba(74,158,255,0.7)';
      g.lineWidth = 1.5;
      g.strokeRect(xi1, PAD.t, xi2-xi1, ch);
    }

    // X-axis labels
    g.fillStyle = C.text;
    g.globalAlpha = 0.55;
    g.font = '10px sans-serif';
    g.textAlign = 'center';
    const step = Math.max(1, Math.floor(n / 7));
    timelineData.forEach((d, i) => {
      if (i % step === 0) {
        const x = PAD.l + (i / n) * cw + barW / 2;
        g.fillText(d.label, x, H - 4);
      }
    });

    // Y-axis label
    g.textAlign = 'left';
    g.font = '9px sans-serif';
    g.fillText(maxVal, PAD.l - 34, PAD.t + 10);
    g.fillText(0,      PAD.l - 12, PAD.t + ch + 1);
    g.globalAlpha = 1;
  }

  function xToDateStr(px) {
    const W   = timelineWrap.clientWidth;
    const PAD = { l: 36, r: 10 };
    const cw  = W - PAD.l - PAD.r;
    const n   = timelineData.length;
    const frac = Math.max(0, Math.min(1, (px - PAD.l) / cw));
    const idx  = Math.min(n - 1, Math.floor(frac * n));
    return timelineData[idx]?.dateStr || null;
  }

  tlCanvas.addEventListener('mousedown', e => {
    if (!timelineData.length) return;
    const rect = tlCanvas.getBoundingClientRect();
    const px   = e.clientX - rect.left;
    isDragging = true;
    dragStartX = px;
    if (brushStart && brushEnd) {
      const W   = timelineWrap.clientWidth;
      const PAD = { l: 36, r: 10 };
      const cw  = W - PAD.l - PAD.r;
      const n   = timelineData.length;
      const bxs = brushStart <= brushEnd ? brushStart : brushEnd;
      const bxe = brushStart <= brushEnd ? brushEnd   : brushStart;
      const idx1 = timelineData.findIndex(d => d.dateStr >= bxs);
      const idx2 = [...timelineData].reverse().findIndex(d => d.dateStr <= bxe);
      const xi1  = idx1 < 0 ? PAD.l      : PAD.l + (idx1 / n) * cw;
      const xi2  = idx2 < 0 ? PAD.l + cw : PAD.l + ((n-1-idx2) / n) * cw + 2;
      if (Math.abs(px - xi1) < 8)       { dragMode = 'left';  }
      else if (Math.abs(px - xi2) < 8)  { dragMode = 'right'; }
      else if (px > xi1 && px < xi2)    { dragMode = 'move'; dragBrushStartInit = brushStart; dragBrushEndInit = brushEnd; }
      else                              { dragMode = 'new'; brushStart = null; brushEnd = null; }
    } else {
      dragMode = 'new';
    }
  });

  window.addEventListener('mousemove', e => {
    if (!isDragging || !timelineData.length) return;
    const rect = tlCanvas.getBoundingClientRect();
    const px   = e.clientX - rect.left;
    const ds   = xToDateStr(px);
    const ds0  = xToDateStr(dragStartX);
    if (dragMode === 'new')  { brushStart = ds0; brushEnd = ds; }
    if (dragMode === 'left')  { brushStart = ds; }
    if (dragMode === 'right') { brushEnd   = ds; }
    if (dragMode === 'move') {
      const W   = timelineWrap.clientWidth;
      const PAD = { l: 36, r: 10 };
      const cw  = W - PAD.l - PAD.r;
      const n   = timelineData.length;
      const dpx = px - dragStartX;
      const dFrac = dpx / cw;
      const dIdx  = Math.round(dFrac * n);
      const i0 = timelineData.findIndex(d => d.dateStr === dragBrushStartInit);
      const i1 = timelineData.findIndex(d => d.dateStr === dragBrushEndInit);
      const ni0 = Math.max(0, Math.min(n-1, i0 + dIdx));
      const ni1 = Math.max(0, Math.min(n-1, i1 + dIdx));
      brushStart = timelineData[ni0]?.dateStr;
      brushEnd   = timelineData[ni1]?.dateStr;
    }
    applyBrushFilter();
    drawTimeline();
  });

  window.addEventListener('mouseup', () => { isDragging = false; dragMode = null; });

  tlCanvas.addEventListener('dblclick', () => {
    brushStart = null; brushEnd = null;
    applyBrushFilter();
    drawTimeline();
  });

  function applyBrushFilter() {
    if (!brushStart && !brushEnd) {
      buildMarkers(allArticles);
      renderList(allArticles);
      return;
    }
    const lo = brushStart <= brushEnd ? brushStart : brushEnd;
    const hi = brushStart <= brushEnd ? brushEnd   : brushStart;
    const filtered = allArticles.filter(a => a.dateStr >= lo && a.dateStr <= hi);
    buildMarkers(filtered);
    renderList(filtered);
  }

  // ── GDELT fetch ───────────────────────────────────────────────────────────
  function gdeltQuery(topic, lang) {
    let q = topic.trim();
    if (lang && lang !== 'all') q += ` sourcelang:${lang}`;
    return q;
  }

  function windowToTimespan(w) {
    return { '24h': '1', '3d': '3', '7d': '7', '30d': '30' }[w] || '3';
  }

  async function fetchArticles(topic, win, lang) {
    const q  = encodeURIComponent(gdeltQuery(topic, lang));
    const ts = windowToTimespan(win);
    const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${q}&mode=artlist&maxrecords=250&timespan=${ts}d&format=json&sort=DateDesc`;
    const res = await ctx.data.http({ url, cacheSeconds: 3600 });

    if (res.status !== 200) {
      throw new Error(`GDELT returned HTTP ${res.status}`);
    }

    // Detect HTML error page
    const raw = res.text || '';
    if (raw.trimStart().startsWith('<')) {
      throw new Error('GDELT returned an error page — try a broader query or different language');
    }

    const data = res.data;
    if (!data || !data.articles || !Array.isArray(data.articles)) {
      return [];   // genuine empty result
    }

    return data.articles.map(a => {
      const d = a.seendate || '';
      // seendate: YYYYMMDDTHHMMSSZ
      const dateStr = d.length >= 8 ? `${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}` : '';
      const timeStr = d.length >= 15
        ? `${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)} ${d.slice(9,11)}:${d.slice(11,13)}`
        : dateStr;
      return {
        url:    a.url    || '',
        title:  a.title  || '(no title)',
        domain: a.domain || '',
        image:  a.socialimage || '',
        lat:    a.socialimage ? null : null,  // geo comes from geocode below
        lng:    null,
        dateStr,
        time: timeStr,
        country: a.sourcecountry || '',
        _geo: a.extrasxml
          ? null
          : { lat: parseFloat(a.geocode?.lat) || null, lng: parseFloat(a.geocode?.lon) || null },
      };
    }).filter(a => a.url);
  }

  async function fetchGeo(topic, win, lang) {
    const q  = encodeURIComponent(gdeltQuery(topic, lang));
    const ts = windowToTimespan(win);
    const url = `https://api.gdeltproject.org/api/v2/geo/geo?query=${q}&mode=pointdata&timespan=${ts}d&format=json`;
    const res = await ctx.data.http({ url, cacheSeconds: 3600 });
    if (res.status !== 200) return {};
    const raw = res.text || '';
    if (raw.trimStart().startsWith('<')) return {};
    const data = res.data;
    if (!data || !data.features) return {};

    // Build url->geo map
    const map_ = {};
    (data.features || []).forEach(f => {
      const props = f.properties || {};
      const coords = f.geometry?.coordinates;
      if (coords && props.url) {
        map_[props.url] = { lat: coords[1], lng: coords[0], tone: parseFloat(props.tone) || null };
      }
    });
    return map_;
  }

  async function fetchTimeline(topic, win, lang) {
    const q  = encodeURIComponent(gdeltQuery(topic, lang));
    const ts = windowToTimespan(win);
    const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${q}&mode=timelinevol&timespan=${ts}d&format=json`;
    const res = await ctx.data.http({ url, cacheSeconds: 3600 });
    if (res.status !== 200) return [];
    const raw = res.text || '';
    if (raw.trimStart().startsWith('<')) return [];
    const data = res.data;
    if (!data || !data.timeline || !Array.isArray(data.timeline)) return [];

    const series = data.timeline[0]?.data || [];
    return series.map(pt => {
      const d = pt.date || '';
      const dateStr = d.length >= 8 ? `${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}` : d;
      const label   = d.length >= 8 ? `${d.slice(4,6)}/${d.slice(6,8)}` : d;
      return { dateStr, label, count: pt.value || 0, avgTone: null };
    });
  }

  async function fetchTimelineTone(topic, win, lang) {
    const q  = encodeURIComponent(gdeltQuery(topic, lang));
    const ts = windowToTimespan(win);
    const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${q}&mode=timelinetone&timespan=${ts}d&format=json`;
    const res = await ctx.data.http({ url, cacheSeconds: 3600 });
    if (res.status !== 200) return {};
    const raw = res.text || '';
    if (raw.trimStart().startsWith('<')) return {};
    const data = res.data;
    if (!data || !data.timeline) return {};
    const avgs = {};
    (data.timeline || []).forEach(series => {
      (series.data || []).forEach(pt => {
        const d = pt.date || '';
        const dateStr = d.length >= 8 ? `${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}` : d;
        avgs[dateStr] = (avgs[dateStr] || 0) + (pt.value || 0);
      });
    });
    return avgs;
  }

  // ── Main search flow ──────────────────────────────────────────────────────
  async function doSearch() {
    const topic = input.value.trim();
    if (!topic) { statusEl.textContent = 'Enter a topic'; return; }
    currentTopic  = topic;
    currentWindow = windowSel.value;
    currentLang   = langSel.value;
    ctx.setState({ topic: currentTopic, window: currentWindow, lang: currentLang });

    brushStart = null; brushEnd = null;
    allArticles = [];
    timelineData = [];
    articleToneMap = {};
    if (clusterLayer) { map.removeLayer(clusterLayer); clusterLayer = null; }
    listDiv.innerHTML = '';
    statusEl.textContent = 'Searching…';
    drawTimeline();

    try {
      // Parallel fetches: artlist + geo + timelinevol + timelinetone
      const [rawArticles, geoMap, tlVol, tlTone] = await Promise.all([
        fetchArticles(topic, currentWindow, currentLang),
        fetchGeo(topic, currentWindow, currentLang),
        fetchTimeline(topic, currentWindow, currentLang),
        fetchTimelineTone(topic, currentWindow, currentLang),
      ]);

      // No results at all
      if (rawArticles.length === 0 && Object.keys(geoMap).length === 0) {
        statusEl.textContent = `No results found for "${topic}" — try a broader query`;
        renderList([]);
        drawTimeline();
        return;
      }

      // Merge geo data into articles
      allArticles = rawArticles.map(a => {
        const geo = geoMap[a.url];
        return {
          ...a,
          lat: geo?.lat ?? null,
          lng: geo?.lng ?? null,
        };
      });

      // Build tone map from geo features
      Object.entries(geoMap).forEach(([url, g]) => {
        if (g.tone !== null && g.tone !== undefined) articleToneMap[url] = g.tone;
      });

      // Merge tone into timeline
      timelineData = tlVol.map(pt => ({
        ...pt,
        avgTone: tlTone[pt.dateStr] !== undefined ? tlTone[pt.dateStr] : null,
      }));

      const withGeo = allArticles.filter(a => a.lat && a.lng);
      statusEl.textContent = `${rawArticles.length} articles · ${withGeo.length} mapped`;

      buildMarkers(allArticles);
      renderList(allArticles);
      drawTimeline();

      if (withGeo.length > 0) {
        const bounds = withGeo.map(a => [a.lat, a.lng]);
        try { map.fitBounds(bounds, { padding: [30, 30], maxZoom: 6 }); } catch(_) {}
      }

    } catch (err) {
      statusEl.textContent = '';
      // Clear stale state
      renderList([]);
      drawTimeline();
      // Show error prominently
      const errEl = document.createElement('div');
      errEl.style.cssText = `padding:16px;font-size:13px;color:#e05252;background:rgba(224,82,82,0.1);border-radius:6px;margin:12px`;
      errEl.textContent = `⚠ ${err.message || 'Unexpected error — please try again'}`;
      listDiv.innerHTML = '';
      listDiv.appendChild(errEl);
    }
  }

  searchBtn.addEventListener('click', doSearch);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });
  windowSel.addEventListener('change', () => { if (currentTopic) doSearch(); });
  langSel.addEventListener('change',   () => { if (currentTopic) doSearch(); });

  // resize → redraw timeline
  const tlRo = new ResizeObserver(() => drawTimeline());
  tlRo.observe(timelineWrap);
  ctx.onCleanup(() => tlRo.disconnect());

  ctx.onCleanup(() => { map.remove(); });

  // Auto-search on load if topic saved
  if (currentTopic) {
    setTimeout(doSearch, 100);
  } else {
    statusEl.textContent = 'Enter a topic and press Search';
  }
}
