
export async function render(ctx) {
  // ── Theme ────────────────────────────────────────────────────────────────
  const th = ctx.theme.colors;

  // ── Persistent state ────────────────────────────────────────────────────
  const DEFAULT_TOPIC = 'climate change';
  const savedTopic    = ctx.state.topic    || DEFAULT_TOPIC;
  const savedWindow   = ctx.state.window   || '3d';
  const savedLang     = ctx.state.lang     || 'all';

  const isDefault = !ctx.state.topic; // true on first ever load

  // ── Layout shell ────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;background:${th.background};color:${th.text};font-family:sans-serif;overflow:hidden;`;

  // toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `display:flex;gap:6px;padding:8px;flex-shrink:0;flex-wrap:wrap;align-items:center;background:${th.background};border-bottom:1px solid ${th.grid};`;

  const input = document.createElement('input');
  input.type = 'text';
  input.value = savedTopic;
  input.placeholder = 'Search topic…';
  input.style.cssText = `flex:1;min-width:120px;padding:6px 10px;border-radius:6px;border:1px solid ${th.grid};background:${th.background};color:${th.text};font-size:14px;`;

  const windowSel = document.createElement('select');
  windowSel.style.cssText = `padding:6px 8px;border-radius:6px;border:1px solid ${th.grid};background:${th.background};color:${th.text};font-size:13px;`;
  [['24h','24 h'],['3d','3 days'],['7d','7 days'],['30d','30 days']].forEach(([v,l])=>{
    const o = document.createElement('option'); o.value=v; o.textContent=l;
    if(v===savedWindow) o.selected=true;
    windowSel.appendChild(o);
  });

  const langSel = document.createElement('select');
  langSel.style.cssText = `padding:6px 8px;border-radius:6px;border:1px solid ${th.grid};background:${th.background};color:${th.text};font-size:13px;`;
  [['all','All langs'],['english','English'],['spanish','Spanish'],['french','French'],['german','German'],
   ['arabic','Arabic'],['chinese','Chinese'],['russian','Russian'],['portuguese','Portuguese'],
   ['japanese','Japanese'],['hindi','Hindi']].forEach(([v,l])=>{
    const o = document.createElement('option'); o.value=v; o.textContent=l;
    if(v===savedLang) o.selected=true;
    langSel.appendChild(o);
  });

  const searchBtn = document.createElement('button');
  searchBtn.textContent = 'Search';
  searchBtn.style.cssText = `padding:6px 14px;border-radius:6px;border:none;background:${th.accent};color:#fff;font-size:13px;cursor:pointer;font-weight:600;`;

  toolbar.append(input, windowSel, langSel, searchBtn);

  // default-topic notice (shown on first load, auto-dismissed after search)
  const notice = document.createElement('div');
  notice.style.cssText = `padding:4px 10px;font-size:11px;color:${th.text};opacity:0.6;background:${th.grid};text-align:center;flex-shrink:0;display:none;`;
  notice.textContent = `Showing default topic: "${DEFAULT_TOPIC}" — search anything to switch`;

  // body row (map + list)
  const body = document.createElement('div');
  body.style.cssText = `display:flex;flex:1;overflow:hidden;min-height:0;`;

  const mapWrap = document.createElement('div');
  mapWrap.style.cssText = `flex:1;position:relative;`;

  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `width:100%;height:100%;`;
  mapWrap.appendChild(mapDiv);

  const listPane = document.createElement('div');
  listPane.style.cssText = `width:300px;flex-shrink:0;overflow-y:auto;border-left:1px solid ${th.grid};display:flex;flex-direction:column;`;

  const listStatus = document.createElement('div');
  listStatus.style.cssText = `padding:10px;font-size:12px;color:${th.text};opacity:0.6;flex-shrink:0;`;

  const listItems = document.createElement('div');
  listItems.style.cssText = `flex:1;overflow-y:auto;`;

  listPane.append(listStatus, listItems);
  body.append(mapWrap, listPane);

  // timeline
  const timelineWrap = document.createElement('div');
  timelineWrap.style.cssText = `height:90px;flex-shrink:0;border-top:1px solid ${th.grid};padding:6px 10px 4px;position:relative;`;
  const timelineCanvas = document.createElement('canvas');
  timelineCanvas.style.cssText = `width:100%;height:100%;display:block;`;
  timelineWrap.appendChild(timelineCanvas);

  ctx.mount.append(toolbar, notice, body, timelineWrap);

  // ── Leaflet ──────────────────────────────────────────────────────────────
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);

  const mcLink = document.createElement('link');
  mcLink.rel='stylesheet'; mcLink.href='https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css';
  document.head.appendChild(mcLink);
  const mcLink2 = document.createElement('link');
  mcLink2.rel='stylesheet'; mcLink2.href='https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css';
  document.head.appendChild(mcLink2);

  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
  const MCG = (await import('https://esm.sh/leaflet.markercluster@1')).default;

  L.Icon.Default.mergeOptions({
    iconUrl:'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl:'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl:'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png'
  });

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 10], 2);
  L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom
  }).addTo(map);

  ctx.onThemeChange(() => {});

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(mapWrap);
  ctx.onCleanup(() => ro.disconnect());

  // tone legend
  const legendDiv = document.createElement('div');
  legendDiv.style.cssText = `position:absolute;bottom:10px;left:10px;z-index:1000;background:${th.background}cc;border:1px solid ${th.grid};border-radius:6px;padding:6px 10px;font-size:11px;line-height:1.8;pointer-events:none;`;
  legendDiv.innerHTML = `
    <div style="font-weight:700;margin-bottom:2px;">Tone</div>
    <div><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#4caf50;margin-right:5px;"></span>Positive (&gt; +2)</div>
    <div><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#ff9800;margin-right:5px;"></span>Neutral (−2 to +2)</div>
    <div><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#e53935;margin-right:5px;"></span>Negative (&lt; −2)</div>`;
  mapWrap.appendChild(legendDiv);
  legendDiv.style.display = 'none';

  // ── State ────────────────────────────────────────────────────────────────
  let allArticles = [];   // enriched from artlist
  let geoFeatures = [];   // from geojson
  let volData     = [];   // [{date, count, avgTone}]
  let brushStart  = null;
  let brushEnd    = null;
  let isDragging  = false;
  let dragMode    = null; // 'new'|'left'|'right'|'move'
  let dragAnchor  = 0;
  let brushAnchorStart = null;
  let brushAnchorEnd   = null;
  let clusterGroup = null;

  // ── Helpers ──────────────────────────────────────────────────────────────
  function toneColor(tone, alpha=1) {
    if (tone === null || tone === undefined || isNaN(tone)) return `rgba(150,150,150,${alpha})`;
    if (tone > 2)  return `rgba(76,175,80,${alpha})`;
    if (tone < -2) return `rgba(229,57,53,${alpha})`;
    return `rgba(255,152,0,${alpha})`;
  }

  function windowToGdelt(w) {
    return { '24h':'1', '3d':'3', '7d':'7', '30d':'30' }[w] || '3';
  }

  function gdeltDateToISO(s) {
    // YYYYMMDDHHMMSS
    if (!s || s.length < 8) return null;
    return `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}`;
  }

  function fmtTime(s) {
    if (!s) return '';
    const d = new Date(`${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}T${s.slice(8,10)||'00'}:${s.slice(10,12)||'00'}:00Z`);
    return isNaN(d) ? '' : d.toLocaleDateString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
  }

  function articleInBrush(a) {
    if (!brushStart || !brushEnd) return true;
    const d = gdeltDateToISO(a.seendate);
    if (!d) return true;
    return d >= brushStart && d <= brushEnd;
  }

  // ── Volume timeline ──────────────────────────────────────────────────────
  function drawTimeline() {
    const canvas = timelineCanvas;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.offsetWidth, H = canvas.offsetHeight;
    if (!W || !H) return;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    if (!volData.length) return;

    const padL=32, padR=10, padT=6, padB=20;
    const cw = W - padL - padR;
    const ch = H - padT - padB;
    const maxCount = Math.max(...volData.map(d=>d.count), 1);
    const n = volData.length;
    const barW = Math.max(1, cw/n - 1);

    // axis
    g.fillStyle = th.text + '55';
    g.font = `10px sans-serif`;
    g.textAlign = 'right';
    g.fillText(maxCount, padL-3, padT+8);
    g.fillText('0', padL-3, padT+ch);

    volData.forEach((d,i) => {
      const x = padL + i*(cw/n);
      const bh = (d.count/maxCount)*ch;
      const y  = padT + ch - bh;
      const inBrush = !brushStart || (d.date >= brushStart && d.date <= brushEnd);
      const baseColor = toneColor(d.avgTone, inBrush ? 0.85 : 0.25);
      g.fillStyle = baseColor;
      g.fillRect(x, y, barW, bh);

      // date labels (sparse)
      if (i === 0 || i === n-1 || (n<=14) || i % Math.ceil(n/7) === 0) {
        g.fillStyle = th.text + '88';
        g.font = '9px sans-serif';
        g.textAlign = 'center';
        g.fillText(d.date.slice(5), x + barW/2, padT+ch+padB-3);
      }
    });

    // brush overlay
    if (brushStart && brushEnd) {
      const i0 = volData.findIndex(d=>d.date>=brushStart);
      const i1 = volData.findIndex(d=>d.date>brushEnd);
      const x0 = padL + (i0<0?0:i0)*(cw/n);
      const x1 = padL + (i1<0?n:i1)*(cw/n);
      g.fillStyle = th.accent + '33';
      g.fillRect(x0, padT, x1-x0, ch);
      g.strokeStyle = th.accent;
      g.lineWidth = 1.5;
      g.strokeRect(x0, padT, x1-x0, ch);
    }

    // store layout for hit-testing
    canvas._layout = { padL, padR, padT, padB, cw, ch, n, W, H };
  }

  function canvasXToDate(x) {
    const l = timelineCanvas._layout;
    if (!l || !volData.length) return null;
    const idx = Math.floor((x - l.padL) / (l.cw / l.n));
    const i = Math.max(0, Math.min(l.n-1, idx));
    return volData[i]?.date || null;
  }

  timelineCanvas.addEventListener('mousedown', e => {
    const rect = timelineCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const l = timelineCanvas._layout;
    if (!l || !volData.length) return;
    isDragging = true;

    if (brushStart && brushEnd) {
      const i0 = volData.findIndex(d=>d.date>=brushStart);
      const i1 = volData.findIndex(d=>d.date>brushEnd);
      const x0 = l.padL + (i0<0?0:i0)*(l.cw/l.n);
      const x1 = l.padL + (i1<0?l.n:i1)*(l.cw/l.n);
      if (Math.abs(x-x0) < 8) { dragMode='left'; dragAnchor=x; brushAnchorStart=brushStart; brushAnchorEnd=brushEnd; return; }
      if (Math.abs(x-x1) < 8) { dragMode='right'; dragAnchor=x; brushAnchorStart=brushStart; brushAnchorEnd=brushEnd; return; }
      if (x>x0 && x<x1) { dragMode='move'; dragAnchor=x; brushAnchorStart=brushStart; brushAnchorEnd=brushEnd; return; }
    }
    dragMode='new';
    const d = canvasXToDate(x);
    brushStart=d; brushEnd=d;
    drawTimeline();
  });

  window.addEventListener('mousemove', e => {
    if (!isDragging || !volData.length) return;
    const rect = timelineCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const d = canvasXToDate(x);
    if (!d) return;
    const l = timelineCanvas._layout;

    if (dragMode==='new') {
      const anchor = brushStart; // set on mousedown
      brushStart = d < anchor ? d : anchor;
      brushEnd   = d < anchor ? anchor : d;
    } else if (dragMode==='left') {
      brushStart = d < brushAnchorEnd ? d : brushAnchorEnd;
      brushEnd   = d < brushAnchorEnd ? brushAnchorEnd : d;
    } else if (dragMode==='right') {
      brushEnd   = d > brushAnchorStart ? d : brushAnchorStart;
      brushStart = d > brushAnchorStart ? brushAnchorStart : d;
    } else if (dragMode==='move') {
      const dx = e.clientX - rect.left - dragAnchor;
      const daysPerPx = (l.cw/l.n);
      const idxShift = Math.round(dx/daysPerPx);
      if (idxShift === 0) return;
      const i0 = volData.findIndex(d=>d.date>=brushAnchorStart);
      const i1 = volData.findIndex(d=>d.date>brushAnchorEnd);
      const ni0 = Math.max(0, i0+idxShift);
      const ni1 = Math.min(l.n, i1+idxShift);
      brushStart = volData[ni0]?.date || brushAnchorStart;
      brushEnd   = volData[Math.max(0,ni1-1)]?.date || brushAnchorEnd;
    }
    drawTimeline();
    renderFiltered();
  });

  window.addEventListener('mouseup', () => {
    if (isDragging) { isDragging=false; dragMode=null; renderFiltered(); }
  });

  timelineCanvas.addEventListener('dblclick', () => {
    brushStart=null; brushEnd=null; drawTimeline(); renderFiltered();
  });

  // ── Map rendering ────────────────────────────────────────────────────────
  function renderFiltered() {
    if (clusterGroup) map.removeLayer(clusterGroup);

    const filtered = allArticles.filter(a => articleInBrush(a));

    clusterGroup = L.markerClusterGroup({
      maxClusterRadius: 50,
      iconCreateFunction: cluster => {
        const children = cluster.getAllChildMarkers();
        const tones = children.map(m=>m._tone).filter(t=>t!=null);
        const avg = tones.length ? tones.reduce((a,b)=>a+b,0)/tones.length : null;
        const color = toneColor(avg);
        const size = Math.min(44, 28 + Math.sqrt(children.length)*2);
        return L.divIcon({
          html:`<div style="width:${size}px;height:${size}px;border-radius:50%;background:${color};border:2px solid #fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:12px;color:#fff;box-shadow:0 1px 4px #0006;">${children.length}</div>`,
          className:'', iconSize:[size,size], iconAnchor:[size/2,size/2]
        });
      }
    });

    // build a lookup by URL for tone
    const toneByUrl = {};
    filtered.forEach(a => { if (a.url) toneByUrl[a.url] = a.tone; });

    geoFeatures.forEach(f => {
      const lat = parseFloat(f.lat||f.latitude);
      const lng = parseFloat(f.lon||f.longitude||f.lng);
      if (isNaN(lat)||isNaN(lng)) return;

      // match tone from artlist
      const tone = toneByUrl[f.url] ?? f.tone ?? null;
      const color = toneColor(tone);
      const radius = 9;
      const marker = L.circleMarker([lat,lng],{
        radius, color:'#fff', weight:1.5,
        fillColor:color, fillOpacity:0.85
      });
      marker._tone = tone;

      const img = f.socialimage || f.image || '';
      const toneStr = tone != null ? (tone > 0 ? `+${tone.toFixed(1)}` : tone.toFixed(1)) : 'n/a';
      marker.bindPopup(`
        <div style="min-width:220px;max-width:260px;">
          ${img ? `<img src="${ctx.image(img)}" style="width:100%;height:100px;object-fit:cover;border-radius:4px;margin-bottom:6px;">` : ''}
          <div style="font-weight:700;font-size:13px;line-height:1.3;margin-bottom:4px;">${f.title||'No title'}</div>
          <div style="font-size:11px;color:#888;margin-bottom:4px;">${f.domain||''} · ${fmtTime(f.seendate||f.publishdate)}</div>
          <div style="font-size:11px;margin-bottom:6px;">Tone: <b style="color:${color};">${toneStr}</b></div>
          <a href="${f.url}" target="_blank" style="font-size:12px;color:${th.accent};">Read article →</a>
        </div>`);
      clusterGroup.addLayer(marker);
    });

    map.addLayer(clusterGroup);

    // list
    renderList(filtered);
  }

  function renderList(articles) {
    listItems.innerHTML = '';
    const shown = articles.slice(0,200);
    listStatus.textContent = articles.length === 0
      ? 'No articles in this range.'
      : `${articles.length} article${articles.length!==1?'s':''} ${brushStart?'in selection':'total'}`;

    shown.forEach(a => {
      const tone = a.tone;
      const color = toneColor(tone);
      const div = document.createElement('div');
      div.style.cssText = `padding:8px 10px;border-bottom:1px solid ${th.grid};cursor:pointer;display:flex;gap:8px;align-items:flex-start;`;
      div.addEventListener('click',()=>window.open(a.url,'_blank'));

      const dot = document.createElement('div');
      dot.style.cssText = `width:9px;height:9px;border-radius:50%;background:${color};margin-top:4px;flex-shrink:0;`;

      const info = document.createElement('div');
      info.style.cssText = `flex:1;min-width:0;`;
      const toneStr = tone!=null?(tone>0?`+${tone.toFixed(1)}`:tone.toFixed(1)):'';
      info.innerHTML = `
        <div style="font-size:12px;font-weight:600;line-height:1.3;margin-bottom:2px;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;">${a.title||'Untitled'}</div>
        <div style="font-size:10px;color:${th.text}88;">${a.domain||''} · ${fmtTime(a.seendate)} ${toneStr?`· <span style="color:${color};font-weight:600;">${toneStr}</span>`:''}</div>`;
      div.append(dot, info);
      listItems.appendChild(div);
    });
  }

  // ── GDELT fetch ──────────────────────────────────────────────────────────
  async function doSearch(topic, win, lang) {
    // show loading
    listStatus.textContent = 'Loading…';
    listItems.innerHTML = '';
    legendDiv.style.display = 'none';
    if (clusterGroup) { map.removeLayer(clusterGroup); clusterGroup=null; }

    const days = windowToGdelt(win);
    const langQuery = (lang && lang !== 'all') ? `${topic} sourcelang:${lang}` : topic;
    const enc = encodeURIComponent(langQuery);
    const base = `https://api.gdeltproject.org/api/v2/geo/geo?query=${enc}&mode=artlist&timespan=${days}d&maxrecords=250&format=json`;
    const volUrl = `https://api.gdeltproject.org/api/v2/geo/geo?query=${enc}&mode=timelinevol&timespan=${days}d&format=json`;

    let geoRes, volRes;
    try {
      [geoRes, volRes] = await Promise.all([
        ctx.data.http({ url: base, cacheSeconds: 3600 }),
        ctx.data.http({ url: volUrl, cacheSeconds: 3600 })
      ]);
    } catch(e) {
      listStatus.textContent = `Network error: ${e.message}`;
      return;
    }

    // ── geo / artlist parse ──
    if (geoRes.status !== 200) {
      listStatus.textContent = `GDELT error (HTTP ${geoRes.status}) — try a different query.`;
      return;
    }
    const geoText = geoRes.text || '';
    if (geoText.trimStart().startsWith('<')) {
      listStatus.textContent = 'GDELT returned an error page — try a broader query or different language.';
      return;
    }
    let geoData;
    try { geoData = typeof geoRes.data === 'object' ? geoRes.data : JSON.parse(geoText); }
    catch { listStatus.textContent = 'Could not parse GDELT response — try again.'; return; }

    const features = geoData?.features || [];
    // flatten properties
    geoFeatures = features.map(f => ({...(f.properties||{}), lat:f.geometry?.coordinates?.[1], lon:f.geometry?.coordinates?.[0]}));
    allArticles = geoFeatures;

    if (!allArticles.length) {
      listStatus.textContent = `No results found for "${topic}" — try a broader query.`;
      drawTimeline();
      return;
    }

    // ── volume timeline parse ──
    volData = [];
    if (volRes.status === 200) {
      const vt = volRes.text || '';
      if (!vt.trimStart().startsWith('<')) {
        try {
          const vd = typeof volRes.data==='object' ? volRes.data : JSON.parse(vt);
          // GDELT timelinevol returns { timeline: [{date, value}] } or similar
          const tl = vd?.timeline?.[0]?.data || vd?.data || [];
          // group by day
          const byDay = {};
          tl.forEach(pt => {
            const date = pt.date ? pt.date.slice(0,10) : null;
            if (!date) return;
            if (!byDay[date]) byDay[date] = { count:0, toneSum:0, toneN:0 };
            byDay[date].count += (pt.value||1);
          });
          // match tone from articles
          allArticles.forEach(a => {
            const d = gdeltDateToISO(a.seendate||a.publishdate);
            if (d && byDay[d] && a.tone != null) {
              byDay[d].toneSum += a.tone;
              byDay[d].toneN++;
            }
          });
          volData = Object.entries(byDay).sort((a,b)=>a[0]<b[0]?-1:1)
            .map(([date,v])=>({ date, count:v.count, avgTone: v.toneN?v.toneSum/v.toneN:null }));
        } catch {}
      }
    }

    // fallback: build vol from articles themselves
    if (!volData.length) {
      const byDay = {};
      allArticles.forEach(a => {
        const d = gdeltDateToISO(a.seendate||a.publishdate);
        if (!d) return;
        if (!byDay[d]) byDay[d] = { count:0, toneSum:0, toneN:0 };
        byDay[d].count++;
        if (a.tone != null) { byDay[d].toneSum += a.tone; byDay[d].toneN++; }
      });
      volData = Object.entries(byDay).sort((a,b)=>a[0]<b[0]?-1:1)
        .map(([date,v])=>({ date, count:v.count, avgTone:v.toneN?v.toneSum/v.toneN:null }));
    }

    brushStart=null; brushEnd=null;
    legendDiv.style.display = 'block';
    drawTimeline();
    renderFiltered();
  }

  // ── Search wiring ────────────────────────────────────────────────────────
  let currentTopic = savedTopic;
  let currentWindow = savedWindow;
  let currentLang = savedLang;

  function triggerSearch() {
    const topic = input.value.trim();
    if (!topic) return;
    currentTopic = topic;
    currentWindow = windowSel.value;
    currentLang = langSel.value;
    ctx.setState({ topic: currentTopic, window: currentWindow, lang: currentLang });
    notice.style.display = 'none';
    doSearch(currentTopic, currentWindow, currentLang);
  }

  searchBtn.addEventListener('click', triggerSearch);
  input.addEventListener('keydown', e => { if (e.key==='Enter') triggerSearch(); });
  windowSel.addEventListener('change', () => {
    currentWindow = windowSel.value;
    ctx.setState({ window: currentWindow });
    doSearch(currentTopic, currentWindow, currentLang);
  });
  langSel.addEventListener('change', () => {
    currentLang = langSel.value;
    ctx.setState({ lang: currentLang });
    doSearch(currentTopic, currentWindow, currentLang);
  });

  // ── Auto-search on load ──────────────────────────────────────────────────
  if (isDefault) {
    notice.style.display = 'block';
  }
  // Always auto-search — either the saved topic or the default
  doSearch(savedTopic, savedWindow, savedLang);
}
