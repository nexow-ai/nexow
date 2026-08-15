
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Layout ────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;overflow:hidden;background:${colors.background};color:${colors.text};font-family:system-ui,sans-serif;`;

  // Toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `display:flex;gap:8px;padding:8px;flex-shrink:0;flex-wrap:wrap;align-items:center;border-bottom:1px solid ${colors.grid};`;

  const input = document.createElement('input');
  input.placeholder = 'Search topic…';
  input.value = ctx.state.query || 'climate';
  input.style.cssText = `flex:1;min-width:140px;padding:6px 10px;border-radius:6px;border:1px solid ${colors.grid};background:${dark?'#1e1e2e':'#f5f5f5'};color:${colors.text};font-size:13px;outline:none;`;

  const spans = [
    { label: '24 h', val: '24h' },
    { label: '3 d',  val: '3d'  },
    { label: '7 d',  val: '7d'  },
  ];
  const timeBtns = spans.map(s => {
    const b = document.createElement('button');
    b.textContent = s.label;
    b.dataset.val = s.val;
    b.style.cssText = `padding:5px 11px;border-radius:6px;border:1px solid ${colors.grid};cursor:pointer;font-size:12px;background:${colors.background};color:${colors.text};`;
    return b;
  });

  const searchBtn = document.createElement('button');
  searchBtn.textContent = '🔍 Search';
  searchBtn.style.cssText = `padding:5px 13px;border-radius:6px;border:none;background:${colors.accent};color:#fff;cursor:pointer;font-size:13px;font-weight:600;`;

  const statusEl = document.createElement('span');
  statusEl.style.cssText = `font-size:11px;color:${colors.grid};margin-left:4px;`;

  toolbar.append(input, ...timeBtns, searchBtn, statusEl);

  // Middle: map + list
  const middle = document.createElement('div');
  middle.style.cssText = `display:flex;flex:1;overflow:hidden;min-height:0;`;

  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `flex:1;min-width:0;position:relative;`;

  const listPanel = document.createElement('div');
  listPanel.style.cssText = `width:300px;flex-shrink:0;overflow-y:auto;border-left:1px solid ${colors.grid};padding:8px;display:flex;flex-direction:column;gap:6px;`;

  middle.append(mapDiv, listPanel);

  // Timeline bar: fixed height
  const timelineWrap = document.createElement('div');
  timelineWrap.style.cssText = `flex-shrink:0;height:90px;border-top:1px solid ${colors.grid};padding:4px 8px 2px;position:relative;`;
  const timelineCanvas = document.createElement('canvas');
  timelineCanvas.style.cssText = `width:100%;height:100%;display:block;cursor:crosshair;`;
  timelineWrap.appendChild(timelineCanvas);

  ctx.mount.append(toolbar, middle, timelineWrap);

  // ── State ─────────────────────────────────────────────────────────────────
  let activeSpan = ctx.state.timespan || '7d';
  let allArticles = [];          // from artlist
  let timelineBins = [];         // [{date, count}] from timelinevol
  let brushStart = null;         // Date
  let brushEnd   = null;         // Date
  let isDragging = false;
  let dragStartX = 0;
  let markers    = null;
  let geoLayer   = null;
  let map        = null;
  let mc         = null;         // marker cluster group

  // ── Time-span buttons ─────────────────────────────────────────────────────
  function setSpan(v) {
    activeSpan = v;
    timeBtns.forEach(b => {
      b.style.background = b.dataset.val === v ? colors.accent : colors.background;
      b.style.color      = b.dataset.val === v ? '#fff' : colors.text;
    });
    ctx.setState({ timespan: v });
  }
  setSpan(activeSpan);
  timeBtns.forEach(b => b.addEventListener('click', () => setSpan(b.dataset.val)));

  // ── Leaflet ───────────────────────────────────────────────────────────────
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);

  const mcMod = await import('https://esm.sh/leaflet.markercluster@1');
  const mcCssBase = document.createElement('link');
  mcCssBase.rel = 'stylesheet';
  mcCssBase.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css';
  document.head.appendChild(mcCssBase);
  const mcCssDef = document.createElement('link');
  mcCssDef.rel = 'stylesheet';
  mcCssDef.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css';
  document.head.appendChild(mcCssDef);

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  });

  map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 10], 2);
  const tiles = L.tileLayer(ctx.map.tileUrl(), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl()));
  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(mapDiv);
  ctx.onCleanup(() => ro.disconnect());

  // ── Parse helpers ─────────────────────────────────────────────────────────
  function parseSeendate(s) {
    // YYYYMMDDTHHMMSSZ
    if (!s) return null;
    const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
    if (!m) return null;
    return new Date(Date.UTC(+m[1],+m[2]-1,+m[3],+m[4],+m[5],+m[6]));
  }

  function fmtDate(d) {
    if (!d) return '';
    return d.toLocaleDateString(undefined, { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
  }

  // ── Timeline chart ────────────────────────────────────────────────────────
  // brush state in [0,1] fractions
  let brushL = 0;
  let brushR = 1;
  let brushActive = false;
  let brushDragMode = null; // 'new' | 'left' | 'right' | 'move'
  let brushDragAnchorFrac = 0;
  let brushDragAnchorL = 0;
  let brushDragAnchorR = 1;

  function drawTimeline() {
    const canvas = timelineCanvas;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.offsetWidth;
    const H = canvas.offsetHeight;
    if (!W || !H) return;
    if (canvas.width !== W * dpr || canvas.height !== H * dpr) {
      canvas.width  = W * dpr;
      canvas.height = H * dpr;
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    g.clearRect(0, 0, W, H);

    if (!timelineBins.length) {
      g.fillStyle = colors.grid;
      g.font = '11px system-ui';
      g.textAlign = 'center';
      g.fillText('No timeline data', W / 2, H / 2 + 4);
      return;
    }

    const pad = { l: 36, r: 8, t: 6, b: 18 };
    const cw = W - pad.l - pad.r;
    const ch = H - pad.t - pad.b;

    const maxCount = Math.max(...timelineBins.map(b => b.count), 1);

    // Brush selection background
    const bx1 = pad.l + brushL * cw;
    const bx2 = pad.l + brushR * cw;
    g.fillStyle = dark ? 'rgba(120,160,255,0.15)' : 'rgba(60,100,220,0.10)';
    g.fillRect(bx1, pad.t, bx2 - bx1, ch);

    // Bars
    const n = timelineBins.length;
    const barW = Math.max(1, cw / n - 1);

    timelineBins.forEach((bin, i) => {
      const x = pad.l + (i / n) * cw;
      const bh = (bin.count / maxCount) * ch;
      const inBrush = (i / n) >= brushL && ((i + 1) / n) <= brushR + 0.001;
      g.fillStyle = inBrush
        ? (dark ? '#7ba7f7' : '#3d6fd8')
        : (dark ? '#44557a' : '#b0c4ef');
      g.fillRect(x, pad.t + ch - bh, barW, bh);
    });

    // Brush handles
    g.fillStyle = dark ? 'rgba(120,160,255,0.7)' : 'rgba(60,100,220,0.6)';
    g.fillRect(bx1 - 2, pad.t, 3, ch);
    g.fillRect(bx2 - 1, pad.t, 3, ch);

    // X-axis labels
    g.fillStyle = colors.text;
    g.font = '9px system-ui';
    g.textAlign = 'center';
    const labelStep = Math.max(1, Math.floor(n / 7));
    timelineBins.forEach((bin, i) => {
      if (i % labelStep === 0 || i === n - 1) {
        const x = pad.l + ((i + 0.5) / n) * cw;
        const d = bin.date;
        const label = `${d.getUTCMonth()+1}/${d.getUTCDate()}`;
        g.fillText(label, x, H - pad.b + 11);
      }
    });

    // Y-axis max
    g.textAlign = 'right';
    g.font = '9px system-ui';
    g.fillStyle = colors.grid;
    g.fillText(maxCount, pad.l - 2, pad.t + 8);

    // Brush range label
    if (brushL > 0 || brushR < 1) {
      const n = timelineBins.length;
      const li = Math.round(brushL * n);
      const ri = Math.min(n - 1, Math.round(brushR * n) - 1);
      const from = timelineBins[li]?.date;
      const to   = timelineBins[ri]?.date;
      if (from && to) {
        g.textAlign = 'center';
        g.font = '9px system-ui';
        g.fillStyle = colors.accent;
        const fmt = d => `${d.getUTCMonth()+1}/${d.getUTCDate()}`;
        g.fillText(`${fmt(from)} – ${fmt(to)}`, W / 2, pad.t - 1);
      }
    }
  }

  function xToFrac(clientX) {
    const rect = timelineCanvas.getBoundingClientRect();
    const dpr = 1;
    const W = rect.width;
    const pad = { l: 36, r: 8 };
    const cw = W - pad.l - pad.r;
    const x = clientX - rect.left - pad.l;
    return Math.max(0, Math.min(1, x / cw));
  }

  timelineCanvas.addEventListener('mousedown', e => {
    const frac = xToFrac(e.clientX);
    const HANDLE = 0.02;
    brushDragAnchorFrac = frac;
    brushDragAnchorL = brushL;
    brushDragAnchorR = brushR;
    if (Math.abs(frac - brushL) < HANDLE) {
      brushDragMode = 'left';
    } else if (Math.abs(frac - brushR) < HANDLE) {
      brushDragMode = 'right';
    } else if (frac > brushL && frac < brushR) {
      brushDragMode = 'move';
    } else {
      brushDragMode = 'new';
      brushL = frac;
      brushR = frac;
    }
    isDragging = true;
    e.preventDefault();
  });

  window.addEventListener('mousemove', e => {
    if (!isDragging) return;
    const frac = xToFrac(e.clientX);
    const delta = frac - brushDragAnchorFrac;
    if (brushDragMode === 'new') {
      brushL = Math.min(frac, brushDragAnchorFrac);
      brushR = Math.max(frac, brushDragAnchorFrac);
    } else if (brushDragMode === 'left') {
      brushL = Math.max(0, Math.min(frac, brushR - 0.01));
    } else if (brushDragMode === 'right') {
      brushR = Math.min(1, Math.max(frac, brushL + 0.01));
    } else if (brushDragMode === 'move') {
      const w = brushDragAnchorR - brushDragAnchorL;
      brushL = Math.max(0, Math.min(brushDragAnchorL + delta, 1 - w));
      brushR = brushL + w;
    }
    drawTimeline();
    applyBrushFilter();
  });

  window.addEventListener('mouseup', () => {
    if (isDragging) {
      isDragging = false;
      applyBrushFilter();
    }
  });

  // double-click to reset brush
  timelineCanvas.addEventListener('dblclick', () => {
    brushL = 0; brushR = 1;
    drawTimeline();
    applyBrushFilter();
  });

  // resize timeline canvas
  const roTimeline = new ResizeObserver(() => drawTimeline());
  roTimeline.observe(timelineWrap);
  ctx.onCleanup(() => roTimeline.disconnect());

  // ── Brush filtering ───────────────────────────────────────────────────────
  function brushDateRange() {
    if (!timelineBins.length) return null;
    const n = timelineBins.length;
    const li = Math.round(brushL * n);
    const ri = Math.min(n, Math.round(brushR * n));
    const from = timelineBins[Math.min(li, n-1)]?.date;
    const to   = timelineBins[Math.min(ri, n-1)]?.date;
    // to = start of that day + 1 day
    const toEnd = to ? new Date(to.getTime() + 86400000) : null;
    return { from, toEnd };
  }

  function applyBrushFilter() {
    const range = brushDateRange();
    let filtered = allArticles;
    if (range && range.from && range.toEnd && (brushL > 0 || brushR < 1)) {
      filtered = allArticles.filter(a => {
        const d = parseSeendate(a.seendate);
        return d && d >= range.from && d < range.toEnd;
      });
    }
    updateMapAndList(filtered);
  }

  // ── Map + list rendering ──────────────────────────────────────────────────
  function updateMapAndList(articles) {
    // Clear previous
    if (mc) map.removeLayer(mc);

    mc = L.markerClusterGroup({ maxClusterRadius: 50 });

    articles.forEach(a => {
      if (!a._lat || !a._lng) return;
      const marker = L.marker([a._lat, a._lng]);
      const imgHtml = a.socialimage
        ? `<img src="${ctx.image(a.socialimage)}" style="width:100%;border-radius:4px;margin-bottom:4px;max-height:90px;object-fit:cover;" onerror="this.style.display='none'">`
        : '';
      marker.bindPopup(`
        <div style="width:220px;font-family:system-ui;font-size:12px;">
          ${imgHtml}
          <b style="font-size:12px;line-height:1.3">${a.title || '(no title)'}</b><br>
          <span style="color:#888;font-size:10px;">${a.domain || ''} · ${fmtDate(parseSeendate(a.seendate))}</span><br>
          <a href="${a.url}" target="_blank" style="color:#4a90e2;font-size:11px;word-break:break-all;">Open article ↗</a>
        </div>`);
      mc.addLayer(marker);
    });

    map.addLayer(mc);

    // List panel
    listPanel.innerHTML = '';
    if (!articles.length) {
      const msg = document.createElement('div');
      msg.style.cssText = `color:${colors.grid};font-size:12px;padding:12px;text-align:center;`;
      msg.textContent = 'No articles in selection.';
      listPanel.appendChild(msg);
      return;
    }

    const sorted = [...articles].sort((a, b) => {
      const da = parseSeendate(a.seendate), db = parseSeendate(b.seendate);
      return (db || 0) - (da || 0);
    });

    sorted.forEach(a => {
      const card = document.createElement('a');
      card.href = a.url;
      card.target = '_blank';
      card.style.cssText = `display:flex;gap:6px;align-items:flex-start;text-decoration:none;color:${colors.text};padding:5px 4px;border-radius:6px;border:1px solid transparent;transition:border .15s;cursor:pointer;`;
      card.addEventListener('mouseenter', () => card.style.borderColor = colors.grid);
      card.addEventListener('mouseleave', () => card.style.borderColor = 'transparent');

      if (a.socialimage) {
        const img = document.createElement('img');
        img.src = ctx.image(a.socialimage);
        img.style.cssText = `width:56px;height:40px;object-fit:cover;border-radius:4px;flex-shrink:0;`;
        img.onerror = () => img.style.display = 'none';
        card.appendChild(img);
      }

      const txt = document.createElement('div');
      txt.style.cssText = `flex:1;min-width:0;`;
      const headline = document.createElement('div');
      headline.textContent = a.title || '(no title)';
      headline.style.cssText = `font-size:12px;font-weight:600;line-height:1.3;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;`;
      const meta = document.createElement('div');
      meta.textContent = `${a.domain || '—'} · ${fmtDate(parseSeendate(a.seendate))}`;
      meta.style.cssText = `font-size:10px;color:${colors.grid};margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`;
      txt.append(headline, meta);
      card.appendChild(txt);
      listPanel.appendChild(card);
    });
  }

  // ── Parse timelinevol ─────────────────────────────────────────────────────
  function parseTimeline(data) {
    // { timeline: [{ series: [{date, value}] }] } or similar shapes
    if (!data) return [];
    // Typical shape: data.timeline[0].data = [{date:"YYYYMMDDHHMMSS", value:N}]
    let rows = [];
    if (data.timeline && data.timeline[0] && data.timeline[0].data) {
      rows = data.timeline[0].data;
    } else if (Array.isArray(data.data)) {
      rows = data.data;
    }
    // Group by date (day)
    const byDay = new Map();
    rows.forEach(r => {
      if (!r.date) return;
      const ds = String(r.date).replace(/T.*/, '');
      const y = +ds.slice(0,4), mo = +ds.slice(4,6)-1, d = +ds.slice(6,8);
      const key = `${y}-${String(mo+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
      byDay.set(key, (byDay.get(key) || 0) + (r.value || 0));
    });
    return Array.from(byDay.entries())
      .sort(([a],[b]) => a.localeCompare(b))
      .map(([k, count]) => {
        const [y,mo,d] = k.split('-').map(Number);
        return { date: new Date(Date.UTC(y,mo-1,d)), count };
      });
  }

  // ── Main fetch ────────────────────────────────────────────────────────────
  async function doSearch() {
    const q = input.value.trim();
    if (!q) return;
    ctx.setState({ query: q, timespan: activeSpan });

    statusEl.textContent = 'Loading…';
    listPanel.innerHTML = `<div style="color:${colors.grid};font-size:12px;padding:12px;text-align:center;">Fetching articles…</div>`;
    timelineBins = [];
    allArticles  = [];
    brushL = 0; brushR = 1;
    drawTimeline();

    const base = 'https://api.gdeltproject.org/api/v2/doc/doc';
    const qe   = encodeURIComponent(q);
    const span = activeSpan;

    // Fetch artlist and timelinevol in parallel
    const [artRes, volRes] = await Promise.all([
      ctx.data.http({ url: `${base}?query=${qe}&mode=artlist&format=json&maxrecords=250&timespan=${span}&sort=DateDesc`, cacheSeconds: 3600 }),
      ctx.data.http({ url: `${base}?query=${qe}&mode=timelinevol&format=json&timespan=${span}`, cacheSeconds: 3600 }),
    ]);

    // ── Rate limit / error handling ───────────────────────────────────────
    if (artRes.status === 429 || volRes.status === 429) {
      statusEl.textContent = '⚠ Rate-limited';
      listPanel.innerHTML = `<div style="color:${colors.text};font-size:12px;padding:12px;">GDELT is rate-limiting — try again in a few seconds.</div>`;
      return;
    }
    if (artRes.status !== 200 || artRes.data == null) {
      statusEl.textContent = '⚠ Error';
      listPanel.innerHTML = `<div style="color:${colors.text};font-size:12px;padding:12px;">GDELT returned an unexpected response: ${artRes.text?.slice(0,200) || artRes.status}</div>`;
      return;
    }

    // ── Timeline ──────────────────────────────────────────────────────────
    if (volRes.status === 200 && volRes.data) {
      timelineBins = parseTimeline(volRes.data);
    }
    drawTimeline();

    // ── Articles ──────────────────────────────────────────────────────────
    const raw = artRes.data.articles || [];
    if (!raw.length) {
      statusEl.textContent = '0 articles';
      listPanel.innerHTML = `<div style="color:${colors.grid};font-size:12px;padding:12px;text-align:center;">No articles found for "${q}".</div>`;
      return;
    }

    // Geocode: GDELT artlist doesn't include lat/lng, so we attach from GeoJSON
    // Fetch artgeo to get coordinates
    const geoRes = await ctx.data.http({
      url: `${base}?query=${qe}&mode=artgeo&format=geojson&timespan=${span}&maxrecords=250`,
      cacheSeconds: 3600,
    });

    // Build a coordinate lookup by URL (artgeo features have url in properties)
    const coordByUrl = new Map();
    if (geoRes.status === 200 && geoRes.data?.features) {
      geoRes.data.features.forEach(f => {
        const url = f.properties?.url || f.properties?.name;
        const coords = f.geometry?.coordinates;
        if (url && coords) {
          coordByUrl.set(url, { lng: coords[0], lat: coords[1] });
        }
      });
    }

    // Also use country centroids as fallback from artlist sourcecountry
    const countryCentroids = {
      US:[38,-97], GB:[55,-3], DE:[51,10], FR:[46,2], RU:[62,98], CN:[35,105],
      IN:[20,77], AU:[-27,133], BR:[-15,-47], CA:[60,-95], JP:[37,138],
      ZA:[-30,25], NG:[9,8], EG:[27,30], MX:[24,-102], AR:[-34,-64],
      SA:[24,45], TR:[39,35], KR:[37,128], ID:[-5,120], PK:[30,70],
      UA:[49,32], PL:[52,20], IT:[43,12], ES:[40,-4], NL:[52,5],
      SE:[60,18], NO:[60,10], FI:[64,26], DK:[56,10], CH:[47,8],
      AT:[47,14], BE:[50,4], PT:[39,-8], CZ:[50,16], HU:[47,19],
      RO:[46,25], GR:[39,22], BG:[43,25], HR:[45,16], SK:[49,19],
      IL:[31,35], IR:[33,53], IQ:[33,44], SY:[35,38], AF:[34,67],
      PH:[13,122], VN:[16,108], TH:[15,101], MY:[4,110], SG:[1,104],
      NZ:[-42,172], ZW:[-20,30], KE:[-1,38], ET:[9,40], GH:[8,-1],
      TZ:[-6,35], DZ:[28,3], MA:[32,-5], TN:[34,9], LY:[27,18],
    };

    allArticles = raw.map(a => {
      const coord = coordByUrl.get(a.url);
      if (coord) {
        return { ...a, _lat: coord.lat, _lng: coord.lng };
      }
      const cc = (a.sourcecountry || '').toUpperCase().slice(0,2);
      const fallback = countryCentroids[cc];
      if (fallback) return { ...a, _lat: fallback[0], _lng: fallback[1] };
      return { ...a, _lat: null, _lng: null };
    });

    const located = allArticles.filter(a => a._lat != null).length;
    statusEl.textContent = `${raw.length} articles · ${located} mapped`;

    applyBrushFilter();
  }

  // ── Trigger search ────────────────────────────────────────────────────────
  searchBtn.addEventListener('click', doSearch);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });

  // Initial load
  doSearch();
}
