
export async function render(ctx) {
  // ── constants ──────────────────────────────────────────────────────────────
  const DEFAULT_TOPIC = 'climate change';
  const WINDOWS = [
    { label: '24 h', days: 1 },
    { label: '3 days', days: 3 },
    { label: '7 days', days: 7 },
    { label: '30 days', days: 30 },
  ];
  const LANGUAGES = [
    { label: 'All',        code: '' },
    { label: 'English',    code: 'English' },
    { label: 'Spanish',    code: 'Spanish' },
    { label: 'French',     code: 'French' },
    { label: 'German',     code: 'German' },
    { label: 'Arabic',     code: 'Arabic' },
    { label: 'Chinese',    code: 'Chinese' },
    { label: 'Russian',    code: 'Russian' },
    { label: 'Portuguese', code: 'Portuguese' },
    { label: 'Japanese',   code: 'Japanese' },
    { label: 'Hindi',      code: 'Hindi' },
  ];
  const TONE_COLORS = { neg: '#e05252', neu: '#f0a500', pos: '#4caf6e' };
  const CACHE_SECS  = 3600;
  const RETRY_DELAY = 12000; // ms to wait before retrying after 429
  const STAGGER_MS  = 2500;  // gap between artlist and timelinevol calls

  // ── persisted state ────────────────────────────────────────────────────────
  const saved        = ctx.state || {};
  let currentTopic   = saved.topic    || '';
  let currentDays    = saved.days     || 3;
  let currentLang    = saved.lang     || 'English';
  let isDefaultTopic = !saved.topic;

  // ── theme ──────────────────────────────────────────────────────────────────
  const C = ctx.theme.colors;
  const dark = ctx.theme.dark;

  // ── root layout ───────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    background:${C.background}; color:${C.text}; font-family:sans-serif;
    box-sizing:border-box;
  `;

  // toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `
    display:flex; align-items:center; gap:6px; padding:8px 10px;
    flex-shrink:0; flex-wrap:wrap;
    border-bottom:1px solid ${C.grid};
  `;

  const searchInput = document.createElement('input');
  searchInput.placeholder = 'Search topic…';
  searchInput.value = currentTopic || DEFAULT_TOPIC;
  searchInput.style.cssText = `
    flex:1; min-width:140px; padding:5px 9px; border-radius:6px;
    border:1px solid ${C.grid}; background:${dark ? '#1e1e2e' : '#f5f5f5'};
    color:${C.text}; font-size:13px;
  `;

  const searchBtn = document.createElement('button');
  searchBtn.textContent = 'Search';
  searchBtn.style.cssText = `
    padding:5px 14px; border-radius:6px; border:none; cursor:pointer;
    background:${C.accent}; color:#fff; font-size:13px; font-weight:600;
    flex-shrink:0;
  `;

  // window selector
  const winSel = document.createElement('select');
  winSel.style.cssText = `
    padding:5px 7px; border-radius:6px; border:1px solid ${C.grid};
    background:${dark ? '#1e1e2e' : '#f5f5f5'}; color:${C.text}; font-size:13px;
  `;
  WINDOWS.forEach(w => {
    const o = document.createElement('option');
    o.value = w.days; o.textContent = w.label;
    if (w.days === currentDays) o.selected = true;
    winSel.appendChild(o);
  });

  // language selector
  const langSel = document.createElement('select');
  langSel.style.cssText = winSel.style.cssText;
  LANGUAGES.forEach(l => {
    const o = document.createElement('option');
    o.value = l.code; o.textContent = l.label;
    if (l.code === currentLang) o.selected = true;
    langSel.appendChild(o);
  });

  toolbar.append(searchInput, winSel, langSel, searchBtn);

  // status/notice bar
  const noticeBanner = document.createElement('div');
  noticeBanner.style.cssText = `
    padding:4px 12px; font-size:12px; flex-shrink:0; min-height:22px;
    background:${dark ? '#2a2a3a' : '#eef2ff'}; color:${C.text};
    border-bottom:1px solid ${C.grid}; display:none;
  `;

  function showNotice(msg, color) {
    noticeBanner.textContent = msg;
    noticeBanner.style.display = msg ? 'block' : 'none';
    noticeBanner.style.color = color || C.text;
  }

  // body row
  const body = document.createElement('div');
  body.style.cssText = `
    display:flex; flex:1; overflow:hidden; min-height:0;
  `;

  // map + timeline column
  const mapCol = document.createElement('div');
  mapCol.style.cssText = `
    display:flex; flex-direction:column; flex:1 1 0; min-width:0;
  `;

  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = 'flex:1; min-height:0;';

  const timelineDiv = document.createElement('div');
  timelineDiv.style.cssText = `
    height:90px; flex-shrink:0; padding:4px 10px 6px;
    border-top:1px solid ${C.grid}; background:${dark ? '#12121c' : '#f7f7fa'};
    position:relative; user-select:none;
  `;

  mapCol.append(mapDiv, timelineDiv);

  // article list
  const listPanel = document.createElement('div');
  listPanel.style.cssText = `
    width:300px; flex-shrink:0; overflow-y:auto; border-left:1px solid ${C.grid};
    padding:8px 6px; display:flex; flex-direction:column; gap:6px;
  `;

  body.append(mapCol, listPanel);
  ctx.mount.append(toolbar, noticeBanner, body);

  // ── Leaflet + cluster ─────────────────────────────────────────────────────
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);

  const mcLink1 = document.createElement('link');
  mcLink1.rel = 'stylesheet';
  mcLink1.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css';
  document.head.appendChild(mcLink1);

  const mcLink2 = document.createElement('link');
  mcLink2.rel = 'stylesheet';
  mcLink2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css';
  document.head.appendChild(mcLink2);

  const L  = (await import('https://esm.sh/leaflet@1.9.4')).default;
  await import('https://esm.sh/leaflet.markercluster@1');

  L.Icon.Default.mergeOptions({
    iconUrl:       'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl:     'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  });

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
  L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // tone legend
  const legend = L.control({ position: 'bottomleft' });
  legend.onAdd = () => {
    const d = document.createElement('div');
    d.style.cssText = `
      background:${dark ? 'rgba(20,20,30,0.88)' : 'rgba(255,255,255,0.9)'};
      padding:6px 10px; border-radius:8px; font-size:12px; line-height:1.8;
      color:${C.text}; box-shadow:0 1px 5px rgba(0,0,0,.3);
    `;
    d.innerHTML = `
      <b style="font-size:11px;letter-spacing:.05em">TONE</b><br>
      <span style="color:${TONE_COLORS.pos}">●</span> Positive (&gt; +2)<br>
      <span style="color:${TONE_COLORS.neu}">●</span> Neutral (−2 to +2)<br>
      <span style="color:${TONE_COLORS.neg}">●</span> Negative (&lt; −2)
    `;
    return d;
  };
  legend.addTo(map);

  let markerCluster = null;

  function toneColor(tone) {
    if (tone == null) return TONE_COLORS.neu;
    if (tone > 2)  return TONE_COLORS.pos;
    if (tone < -2) return TONE_COLORS.neg;
    return TONE_COLORS.neu;
  }

  function makeCircleIcon(color) {
    return L.divIcon({
      className: '',
      html: `<div style="width:12px;height:12px;border-radius:50%;background:${color};border:1.5px solid rgba(0,0,0,.35);box-shadow:0 1px 3px rgba(0,0,0,.4)"></div>`,
      iconSize: [12, 12], iconAnchor: [6, 6],
    });
  }

  // ── timeline state ─────────────────────────────────────────────────────────
  let volumeData  = [];   // [{ date, count, avgTone }]
  let brushStart  = null;
  let brushEnd    = null;
  let brushing    = false;
  let brushAnchor = null;
  let brushMode   = null; // 'new'|'drag'|'left'|'right'
  let brushDragX  = null;
  let brushDragS  = null;
  let brushDragE  = null;
  const tlCanvas  = document.createElement('canvas');
  tlCanvas.style.cssText = 'width:100%;height:100%;display:block;cursor:crosshair;';
  timelineDiv.appendChild(tlCanvas);

  function drawTimeline(highlight) {
    const dpr = window.devicePixelRatio || 1;
    const W   = timelineDiv.clientWidth - 20;
    const H   = timelineDiv.clientHeight - 10;
    tlCanvas.width  = W * dpr;
    tlCanvas.height = H * dpr;
    tlCanvas.style.width  = W + 'px';
    tlCanvas.style.height = H + 'px';
    const g = tlCanvas.getContext('2d');
    g.scale(dpr, dpr);

    if (!volumeData.length) {
      g.fillStyle = C.text + '55';
      g.font = '11px sans-serif';
      g.textAlign = 'center';
      g.fillText('No volume data', W / 2, H / 2);
      return;
    }

    const n    = volumeData.length;
    const max  = Math.max(...volumeData.map(d => d.count), 1);
    const bw   = Math.max(2, Math.floor(W / n) - 2);
    const gap  = (W - bw * n) / (n + 1);

    const dateToX = (date) => {
      const i = volumeData.findIndex(d => d.date === date);
      if (i < 0) return null;
      return gap + i * (bw + gap) + bw / 2;
    };

    // brush fill
    if (brushStart && brushEnd) {
      const si = volumeData.findIndex(d => d.date >= brushStart);
      const ei = volumeData.findIndex(d => d.date > brushEnd);
      const x1 = gap + (si < 0 ? 0 : si) * (bw + gap);
      const x2 = gap + ((ei < 0 ? n : ei) - 1) * (bw + gap) + bw;
      g.fillStyle = dark ? 'rgba(100,150,255,0.15)' : 'rgba(60,100,220,0.1)';
      g.fillRect(x1, 0, x2 - x1, H - 14);
    }

    volumeData.forEach((d, i) => {
      const x  = gap + i * (bw + gap);
      const bh = Math.max(2, Math.round((d.count / max) * (H - 18)));
      const inBrush = !brushStart || !brushEnd ||
        (d.date >= brushStart && d.date <= brushEnd);
      const col = inBrush ? toneColor(d.avgTone) : (dark ? '#333' : '#ccc');
      g.fillStyle = col;
      g.fillRect(x, H - 14 - bh, bw, bh);
    });

    // brush handles
    if (brushStart && brushEnd) {
      const si = volumeData.findIndex(d => d.date >= brushStart);
      const ei = volumeData.findIndex(d => d.date > brushEnd);
      const x1 = gap + (si < 0 ? 0 : si) * (bw + gap);
      const x2 = gap + ((ei < 0 ? n : ei) - 1) * (bw + gap) + bw;
      g.strokeStyle = dark ? '#6699ff' : '#3355cc';
      g.lineWidth = 1.5;
      g.strokeRect(x1, 0, x2 - x1, H - 14);
      [x1, x2].forEach(hx => {
        g.fillStyle = dark ? '#6699ff' : '#3355cc';
        g.fillRect(hx - 3, 0, 6, H - 14);
      });
    }

    // axis labels
    g.fillStyle = C.text + '99';
    g.font = '10px sans-serif';
    g.textAlign = 'center';
    const step = Math.ceil(n / 8);
    volumeData.forEach((d, i) => {
      if (i % step !== 0) return;
      const x = gap + i * (bw + gap) + bw / 2;
      g.fillText(d.date.slice(5), x, H);
    });
  }

  function xToDate(px) {
    const W   = timelineDiv.clientWidth - 20;
    const n   = volumeData.length;
    const bw  = Math.max(2, Math.floor(W / n) - 2);
    const gap = (W - bw * n) / (n + 1);
    let best = 0, bestDist = Infinity;
    volumeData.forEach((d, i) => {
      const cx = gap + i * (bw + gap) + bw / 2;
      const dist = Math.abs(cx - px);
      if (dist < bestDist) { bestDist = dist; best = i; }
    });
    return volumeData[best]?.date || null;
  }

  function brushHitTest(px) {
    if (!brushStart || !brushEnd || !volumeData.length) return 'new';
    const W   = timelineDiv.clientWidth - 20;
    const n   = volumeData.length;
    const bw  = Math.max(2, Math.floor(W / n) - 2);
    const gap = (W - bw * n) / (n + 1);
    const si  = volumeData.findIndex(d => d.date >= brushStart);
    const ei  = volumeData.findIndex(d => d.date > brushEnd);
    const x1  = gap + (si < 0 ? 0 : si) * (bw + gap);
    const x2  = gap + ((ei < 0 ? n : ei) - 1) * (bw + gap) + bw;
    if (Math.abs(px - x1) <= 6) return 'left';
    if (Math.abs(px - x2) <= 6) return 'right';
    if (px > x1 && px < x2) return 'drag';
    return 'new';
  }

  tlCanvas.addEventListener('mousedown', e => {
    if (!volumeData.length) return;
    brushing = true;
    const rect = tlCanvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    brushMode = brushHitTest(px);
    if (brushMode === 'new') {
      brushAnchor = xToDate(px);
      brushStart  = brushAnchor;
      brushEnd    = brushAnchor;
    } else if (brushMode === 'drag') {
      brushDragX = px;
      brushDragS = brushStart;
      brushDragE = brushEnd;
    } else {
      brushAnchor = px;
    }
    drawTimeline();
  });

  window.addEventListener('mousemove', e => {
    if (!brushing || !volumeData.length) return;
    const rect = tlCanvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    if (brushMode === 'new') {
      const d = xToDate(px);
      brushStart = d < brushAnchor ? d : brushAnchor;
      brushEnd   = d < brushAnchor ? brushAnchor : d;
    } else if (brushMode === 'drag') {
      const delta = px - brushDragX;
      const n   = volumeData.length;
      const bw  = Math.max(2, Math.floor((timelineDiv.clientWidth - 20) / n) - 2);
      const gap = ((timelineDiv.clientWidth - 20) - bw * n) / (n + 1);
      const step = bw + gap;
      const iDelta = Math.round(delta / step);
      const si = volumeData.findIndex(d => d.date === brushDragS);
      const ei = volumeData.findIndex(d => d.date === brushDragE);
      const ns = Math.max(0, Math.min(n - 1, si + iDelta));
      const ne = Math.max(0, Math.min(n - 1, ei + iDelta));
      brushStart = volumeData[ns].date;
      brushEnd   = volumeData[ne].date;
    } else if (brushMode === 'left') {
      const d = xToDate(px);
      brushStart = d < brushEnd ? d : brushEnd;
    } else if (brushMode === 'right') {
      const d = xToDate(px);
      brushEnd = d > brushStart ? d : brushStart;
    }
    drawTimeline();
    applyBrush();
  });

  window.addEventListener('mouseup', () => {
    if (!brushing) return;
    brushing = false;
    applyBrush();
  });

  tlCanvas.addEventListener('dblclick', () => {
    brushStart = null; brushEnd = null;
    drawTimeline();
    applyBrush();
  });

  ctx.onCleanup(() => {
    window.removeEventListener('mousemove', () => {});
    window.removeEventListener('mouseup',   () => {});
  });

  // ── data state ────────────────────────────────────────────────────────────
  let allArticles  = [];  // { url, title, domain, seendate, lat, lng, tone, img }
  let retryTimer   = null;
  let searchSeq    = 0;   // incremented per search; stale results ignored

  ctx.onCleanup(() => { if (retryTimer) clearTimeout(retryTimer); });

  function applyBrush() {
    const filtered = brushStart && brushEnd
      ? allArticles.filter(a => {
          const d = a.seendate ? a.seendate.slice(0, 10) : null;
          return d && d >= brushStart && d <= brushEnd;
        })
      : allArticles;
    renderMap(filtered);
    renderList(filtered);
  }

  function toneLabel(t) {
    if (t == null) return '—';
    return (t > 0 ? '+' : '') + t.toFixed(1);
  }

  function renderMap(articles) {
    if (markerCluster) {
      map.removeLayer(markerCluster);
      markerCluster = null;
    }
    markerCluster = L.markerClusterGroup({
      maxClusterRadius: 40,
      iconCreateFunction(cluster) {
        const children = cluster.getAllChildMarkers();
        const avgTone  = children.reduce((s, m) => s + (m.options._tone || 0), 0) / (children.length || 1);
        const col      = toneColor(avgTone);
        const n        = children.length;
        const size     = n > 100 ? 44 : n > 20 ? 36 : 28;
        return L.divIcon({
          className: '',
          html: `<div style="width:${size}px;height:${size}px;border-radius:50%;
            background:${col};border:2px solid rgba(0,0,0,.3);
            display:flex;align-items:center;justify-content:center;
            color:#fff;font-weight:700;font-size:${size < 36 ? 11 : 13}px;
            box-shadow:0 2px 6px rgba(0,0,0,.4)">${n}</div>`,
          iconSize: [size, size], iconAnchor: [size / 2, size / 2],
        });
      },
    });
    articles.forEach(a => {
      if (a.lat == null || a.lng == null) return;
      const col    = toneColor(a.tone);
      const marker = L.marker([a.lat, a.lng], {
        icon: makeCircleIcon(col),
        _tone: a.tone,
      });
      const imgHtml = a.img
        ? `<img src="${ctx.image(a.img)}" style="width:100%;height:80px;object-fit:cover;border-radius:4px;margin-bottom:4px">`
        : '';
      marker.bindPopup(`
        <div style="max-width:240px;font-family:sans-serif;font-size:12px">
          ${imgHtml}
          <b style="font-size:13px">${a.title || '(no title)'}</b><br>
          <span style="color:#888">${a.domain || ''}</span>
          <span style="float:right;color:${col};font-weight:700">Tone: ${toneLabel(a.tone)}</span><br>
          <span style="color:#aaa">${a.seendate ? a.seendate.slice(0, 16).replace('T', ' ') : ''}</span><br>
          <a href="${a.url}" target="_blank" style="color:${ctx.theme.colors.accent}">Read →</a>
        </div>
      `);
      markerCluster.addLayer(marker);
    });
    map.addLayer(markerCluster);
  }

  function renderList(articles) {
    listPanel.innerHTML = '';
    const count = document.createElement('div');
    count.style.cssText = `font-size:11px;color:${C.text}88;padding:2px 4px;flex-shrink:0`;
    count.textContent = `${articles.length} article${articles.length !== 1 ? 's' : ''}`;
    listPanel.appendChild(count);

    if (!articles.length) {
      const empty = document.createElement('div');
      empty.style.cssText = `color:${C.text}66;font-size:12px;padding:10px 4px;`;
      empty.textContent = 'No articles in this range.';
      listPanel.appendChild(empty);
      return;
    }

    [...articles]
      .sort((a, b) => (b.seendate || '').localeCompare(a.seendate || ''))
      .forEach(a => {
        const card = document.createElement('a');
        card.href = a.url;
        card.target = '_blank';
        card.style.cssText = `
          display:flex;gap:7px;padding:6px;border-radius:7px;text-decoration:none;
          background:${dark ? '#1a1a2a' : '#f4f4f8'};
          border:1px solid ${C.grid}; color:${C.text};
          align-items:flex-start; flex-shrink:0;
        `;
        const col = toneColor(a.tone);
        const thumb = document.createElement('div');
        thumb.style.cssText = 'width:54px;height:40px;flex-shrink:0;border-radius:4px;overflow:hidden;background:#333;';
        if (a.img) {
          const img = document.createElement('img');
          img.src = ctx.image(a.img);
          img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
          thumb.appendChild(img);
        }
        const text = document.createElement('div');
        text.style.cssText = 'flex:1;min-width:0;';
        text.innerHTML = `
          <div style="font-size:12px;font-weight:600;line-height:1.3;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;">${a.title || '(no title)'}</div>
          <div style="font-size:10px;color:${C.text}88;margin-top:2px;">${a.domain || ''} &nbsp;·&nbsp; <span style="color:${col};font-weight:700">${toneLabel(a.tone)}</span></div>
          <div style="font-size:10px;color:${C.text}66;">${a.seendate ? a.seendate.slice(0, 16).replace('T', ' ') : ''}</div>
        `;
        card.append(thumb, text);
        listPanel.appendChild(card);
      });
  }

  // ── GDELT fetch helpers ───────────────────────────────────────────────────
  function gdeltQuery(topic, lang) {
    let q = topic.trim();
    if (lang) q += ` sourcelang:${lang}`;
    return encodeURIComponent(q);
  }

  function dateRange(days) {
    const now   = new Date();
    const start = new Date(now - days * 86400000);
    const fmt   = d => d.toISOString().slice(0, 10).replace(/-/g, '');
    return { startdt: fmt(start), enddt: fmt(now) };
  }

  // Returns { ok, rateLimited, errorPage, data } — NEVER throws
  async function gdeltFetch(url) {
    try {
      const r = await ctx.data.http({ url, cacheSeconds: CACHE_SECS });
      // check for HTML error page
      if (typeof r.text === 'string' && r.text.trimStart().startsWith('<')) {
        return { ok: false, rateLimited: false, errorPage: true, data: null };
      }
      if (r.status === 429) {
        return { ok: false, rateLimited: true, errorPage: false, data: null };
      }
      if (r.status !== 200 || !r.data) {
        return { ok: false, rateLimited: false, errorPage: false, data: null };
      }
      return { ok: true, rateLimited: false, errorPage: false, data: r.data };
    } catch (e) {
      return { ok: false, rateLimited: false, errorPage: false, data: null };
    }
  }

  // ── main search ───────────────────────────────────────────────────────────
  async function doSearch(topic, days, lang, seq) {
    const q = gdeltQuery(topic, lang);
    const { startdt, enddt } = dateRange(days);

    const artUrl = `https://api.gdeltproject.org/api/v2/geo/geo?query=${q}&startdatetime=${startdt}000000&enddatetime=${enddt}235959&maxrecords=250&format=json`;

    showNotice('Loading articles…', C.text + '99');

    // ── step 1: article geo list ──────────────────────────────────────────
    const artRes = await gdeltFetch(artUrl);

    if (seq !== searchSeq) return; // stale search

    if (artRes.rateLimited) {
      showNotice('⏳ GDELT rate-limited — retrying in 12 s…', '#f0a500');
      retryTimer = setTimeout(() => doSearch(topic, days, lang, seq), RETRY_DELAY);
      return;
    }
    if (artRes.errorPage) {
      showNotice('⚠ GDELT returned an error page — try a broader query or different language.', '#e05252');
      return;
    }
    if (!artRes.ok || !artRes.data) {
      showNotice('⚠ Could not reach GDELT. Check your connection.', '#e05252');
      return;
    }

    // parse articles
    const features = artRes.data.features || [];
    allArticles = features.map(f => {
      const p = f.properties || {};
      return {
        url:      p.url      || '',
        title:    p.name     || p.title || '',
        domain:   p.domain   || '',
        seendate: p.seendate || '',
        lat:      f.geometry?.coordinates?.[1] ?? null,
        lng:      f.geometry?.coordinates?.[0] ?? null,
        tone:     p.tone != null ? parseFloat(p.tone) : null,
        img:      p.socialimage || p.img || '',
      };
    });

    const articleCount = allArticles.length;

    if (articleCount === 0) {
      showNotice(`No results for "${topic}" — try a broader query or different language.`, '#f0a500');
      renderMap([]);
      renderList([]);
      drawTimeline();
      // still fetch timeline (staggered) to confirm
    } else {
      showNotice(
        isDefaultTopic
          ? `Showing default topic: ${topic} — search anything to switch`
          : '',
        C.text + '88'
      );
      brushStart = null;
      brushEnd   = null;
      renderMap(allArticles);
      renderList(allArticles);
    }

    // ── step 2: timeline volume (staggered to avoid 429) ─────────────────
    await new Promise(r => setTimeout(r, STAGGER_MS));
    if (seq !== searchSeq) return;

    const volUrl = `https://api.gdeltproject.org/api/v2/doc/doc?query=${q}&startdatetime=${startdt}000000&enddatetime=${enddt}235959&mode=timelinevol&format=json`;
    const volRes = await gdeltFetch(volUrl);

    if (seq !== searchSeq) return;

    if (volRes.rateLimited) {
      showNotice('⏳ GDELT rate-limited on timeline — showing articles only.', '#f0a500');
      drawTimeline();
      return;
    }
    if (!volRes.ok || !volRes.data) {
      drawTimeline();
      return;
    }

    // parse timeline
    const tl = volRes.data.timeline?.[0]?.data || [];
    // build per-day avgTone from articles
    const toneByDay = {};
    const countByDay = {};
    allArticles.forEach(a => {
      const d = a.seendate ? a.seendate.slice(0, 8) : null;
      if (!d) return;
      toneByDay[d]  = (toneByDay[d]  || 0) + (a.tone || 0);
      countByDay[d] = (countByDay[d] || 0) + 1;
    });

    volumeData = tl.map(pt => {
      const raw  = pt.date || '';          // e.g. "20240501"
      const date = raw.length === 8
        ? `${raw.slice(0,4)}-${raw.slice(4,6)}-${raw.slice(6,8)}`
        : raw.slice(0, 10);
      const c    = countByDay[raw] || 0;
      const avg  = c ? toneByDay[raw] / c : null;
      return { date, count: Math.round(pt.value || 0), avgTone: avg };
    });

    drawTimeline();

    if (articleCount === 0) {
      showNotice(`No results for "${topic}" — try a broader query or different language.`, '#f0a500');
    } else if (isDefaultTopic) {
      showNotice(`Showing default topic: ${topic} — search anything to switch`, C.text + '88');
    } else {
      showNotice('', C.text);
    }
  }

  // ── event wiring ──────────────────────────────────────────────────────────
  function triggerSearch() {
    const topic = searchInput.value.trim() || DEFAULT_TOPIC;
    const days  = parseInt(winSel.value, 10);
    const lang  = langSel.value;
    const wasDefault = isDefaultTopic;
    isDefaultTopic = false;
    currentTopic = topic; currentDays = days; currentLang = lang;
    ctx.setState({ topic, days, lang });
    allArticles = []; volumeData = [];
    brushStart = null; brushEnd = null;
    renderMap([]); renderList([]); drawTimeline();
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    searchSeq++;
    doSearch(topic, days, lang, searchSeq);
  }

  searchBtn.addEventListener('click', triggerSearch);
  searchInput.addEventListener('keydown', e => { if (e.key === 'Enter') triggerSearch(); });
  winSel.addEventListener('change', triggerSearch);
  langSel.addEventListener('change', triggerSearch);

  // ── initial load ──────────────────────────────────────────────────────────
  const initTopic = currentTopic || DEFAULT_TOPIC;
  searchInput.value = initTopic;
  showNotice('Loading…', C.text + '99');
  searchSeq++;
  doSearch(initTopic, currentDays, currentLang, searchSeq);
}
