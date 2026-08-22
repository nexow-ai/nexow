
export async function render(ctx) {
  const C = ctx.theme.colors;

  /* ── persisted hidden tiles ── */
  const hidden = new Set(ctx.state.hidden || []);

  /* ── root styles ── */
  const style = document.createElement('style');
  style.textContent = `
    *{box-sizing:border-box;margin:0;padding:0}
    :root{--bg:${C.background};--text:${C.text};--grid:${C.grid};--accent:${C.accent};--up:${C.up};--down:${C.down}}
    body,html{background:var(--bg);color:var(--text)}
    #root{display:flex;flex-direction:column;height:100%;overflow:hidden;background:var(--bg);color:var(--text);font-family:system-ui,sans-serif}
    #toolbar{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--grid);flex-shrink:0;flex-wrap:wrap}
    #toolbar h1{font-size:13px;font-weight:700;flex:1;min-width:80px}
    .tbtn{font-size:11px;padding:4px 10px;border-radius:6px;border:1px solid var(--grid);background:transparent;color:var(--text);cursor:pointer;white-space:nowrap}
    .tbtn:hover{background:var(--grid)}
    .tbtn.accent{background:var(--accent);color:#fff;border-color:var(--accent)}
    #manage{display:flex;gap:6px;flex-wrap:wrap;padding:6px 12px;border-bottom:1px solid var(--grid);flex-shrink:0}
    .vis-btn{font-size:10px;padding:3px 8px;border-radius:12px;border:1px solid var(--grid);background:transparent;color:var(--text);cursor:pointer;opacity:.6}
    .vis-btn.active{opacity:1;background:var(--accent);color:#fff;border-color:var(--accent)}
    #grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px;padding:12px;overflow-y:auto;flex:1;align-content:start}
    .tile{border:1px solid var(--grid);border-radius:10px;overflow:hidden;background:var(--bg);display:flex;flex-direction:column;min-height:200px;transition:opacity .3s}
    .tile.hidden{display:none}
    .tile-head{display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid var(--grid);flex-shrink:0}
    .tile-head .icon{font-size:16px}
    .tile-head .title{font-size:12px;font-weight:700;flex:1}
    .tile-head .endpoint{font-size:9px;font-family:monospace;opacity:.5;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .tile-actions{display:flex;gap:4px;margin-left:auto;flex-shrink:0}
    .iBtn{font-size:10px;padding:2px 7px;border-radius:5px;border:1px solid var(--grid);background:transparent;color:var(--text);cursor:pointer}
    .iBtn:hover{background:var(--grid)}
    .iBtn.on{background:var(--accent);color:#fff;border-color:var(--accent)}
    .tile-body{flex:1;padding:10px;overflow:hidden;position:relative;min-height:140px}
    /* error/loading states — fixed height so layout never jumps */
    .state-box{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;gap:8px;text-align:center;padding:8px}
    .state-box .msg{font-size:12px;opacity:.7}
    .state-box .err{font-size:11px;color:var(--down);opacity:.9;max-width:220px;word-break:break-word}
    .state-box .retry-btn{font-size:11px;padding:4px 12px;border-radius:6px;border:1px solid var(--down);color:var(--down);background:transparent;cursor:pointer}
    .state-box .retry-btn:hover{background:var(--down);color:#fff}
    .spin{width:20px;height:20px;border:2px solid var(--grid);border-top-color:var(--accent);border-radius:50%;animation:spin .7s linear infinite}
    @keyframes spin{to{transform:rotate(360deg)}}
    .raw-panel{background:#111;color:#7ec8e3;font-size:9px;font-family:monospace;padding:8px;max-height:180px;overflow:auto;border-top:1px solid var(--grid);white-space:pre-wrap;word-break:break-all;flex-shrink:0}
    /* tile content helpers */
    .dog-img{width:100%;height:140px;object-fit:cover;border-radius:6px;display:block}
    .xkcd-img{width:100%;max-height:150px;object-fit:contain;border-radius:4px;display:block}
    .xkcd-alt{font-size:10px;opacity:.6;margin-top:4px;font-style:italic}
    .fact-text{font-size:13px;line-height:1.5}
    .iss-map{width:100%;height:160px;border-radius:6px;overflow:hidden}
    .iss-detail{font-size:11px;margin-top:6px;opacity:.8;line-height:1.7}
    .advice-text{font-size:14px;line-height:1.6;font-style:italic}
    .advice-num{font-size:10px;opacity:.5;margin-top:4px}
    .quote-text{font-size:13px;line-height:1.6;font-style:italic}
    .quote-author{font-size:11px;opacity:.6;margin-top:6px;text-align:right}
    .iss-status{font-size:10px;padding:2px 6px;border-radius:10px;display:inline-block;margin-top:4px}
    .iss-status.day{background:#f6c90344;color:#f6c903}
    .iss-status.night{background:#3a3a6044;color:#9090d0}
  `;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'root';
  ctx.mount.appendChild(root);

  /* ── toolbar ── */
  const toolbar = document.createElement('div');
  toolbar.id = 'toolbar';
  toolbar.innerHTML = `<h1>🌐 API Playground</h1>`;
  root.appendChild(toolbar);

  const surpriseBtn = document.createElement('button');
  surpriseBtn.className = 'tbtn accent';
  surpriseBtn.textContent = '🎲 Surprise me';
  toolbar.appendChild(surpriseBtn);

  /* ── visibility strip ── */
  const manage = document.createElement('div');
  manage.id = 'manage';
  root.appendChild(manage);

  /* ── grid ── */
  const grid = document.createElement('div');
  grid.id = 'grid';
  root.appendChild(grid);

  /* ══════════════════════════════════════════
     TILE DEFINITIONS
  ══════════════════════════════════════════ */
  const TILES = [
    { id:'dog',    icon:'🐶', label:'Random Dog',   endpoint:'https://dog.ceo/api/breeds/image/random' },
    { id:'xkcd',   icon:'🎨', label:'XKCD Comic',   endpoint:'https://xkcd.com/info.0.json' },
    { id:'fact',   icon:'🧠', label:'Random Fact',   endpoint:'https://uselessfacts.jsph.pl/api/v2/facts/random?language=en' },
    { id:'iss',    icon:'🛸', label:'ISS Right Now', endpoint:'https://api.wheretheiss.at/v1/satellites/25544' },
    { id:'advice', icon:'💡', label:'Advice Slip',   endpoint:'https://api.adviceslip.com/advice' },
    { id:'quote',  icon:'✨', label:'Random Quote',  endpoint:'https://zenquotes.io/api/random' },
  ];

  /* ══════════════════════════════════════════
     TILE FACTORY — each tile is self-contained
  ══════════════════════════════════════════ */

  // ISS map state (shared across refreshes of that tile)
  let issMap = null, issMarker = null, issTrack = [];
  let L = null;

  function createTile(def) {
    const wrap = document.createElement('div');
    wrap.className = 'tile' + (hidden.has(def.id) ? ' hidden' : '');
    wrap.dataset.id = def.id;

    /* head */
    const head = document.createElement('div');
    head.className = 'tile-head';
    head.innerHTML = `
      <span class="icon">${def.icon}</span>
      <span class="title">${def.label}</span>
      <span class="endpoint" title="${def.endpoint}">${def.endpoint.replace('https://','')}</span>
      <div class="tile-actions">
        <button class="iBtn raw-btn">{ }</button>
        <button class="iBtn ref-btn">↻</button>
      </div>`;
    wrap.appendChild(head);

    /* body — fixed min-height keeps layout stable */
    const body = document.createElement('div');
    body.className = 'tile-body';
    wrap.appendChild(body);

    /* raw panel (hidden by default) */
    const rawPanel = document.createElement('div');
    rawPanel.className = 'raw-panel';
    rawPanel.style.display = 'none';
    wrap.appendChild(rawPanel);

    /* state */
    let rawData = null;
    let rawOpen = false;
    let retryTimer = null;
    let fetchCount = 0; // guard stale fetches

    const rawBtn = head.querySelector('.raw-btn');
    const refBtn = head.querySelector('.ref-btn');

    rawBtn.addEventListener('click', () => {
      rawOpen = !rawOpen;
      rawBtn.classList.toggle('on', rawOpen);
      rawPanel.style.display = rawOpen ? 'block' : 'none';
    });

    /* ── render states ── */
    function showLoading() {
      body.innerHTML = `<div class="state-box"><div class="spin"></div><div class="msg">Loading…</div></div>`;
    }

    function showError(msg) {
      body.innerHTML = '';
      const box = document.createElement('div');
      box.className = 'state-box';
      box.innerHTML = `
        <div style="font-size:22px">${def.icon}</div>
        <div class="err">⚠ ${msg}</div>
        <button class="retry-btn">Retry</button>`;
      box.querySelector('.retry-btn').addEventListener('click', () => load());
      body.appendChild(box);
    }

    /* ── fetch + render ── */
    async function load() {
      clearTimeout(retryTimer);
      const myCount = ++fetchCount;
      showLoading();

      try {
        let result;
        if (def.id === 'dog')    result = await fetchDog();
        if (def.id === 'xkcd')   result = await fetchXkcd();
        if (def.id === 'fact')   result = await fetchFact();
        if (def.id === 'iss')    result = await fetchIss();
        if (def.id === 'advice') result = await fetchAdvice();
        if (def.id === 'quote')  result = await fetchQuote();

        if (myCount !== fetchCount) return; // stale
        rawData = result.raw;
        rawPanel.textContent = JSON.stringify(rawData, null, 2);

        body.innerHTML = '';
        body.appendChild(result.el);
      } catch(e) {
        if (myCount !== fetchCount) return;
        showError(e.message || 'Request failed');
        // auto-retry after 30s
        retryTimer = setTimeout(() => load(), 30000);
      }
    }

    refBtn.addEventListener('click', () => load());

    /* expose load for surprise-me + ISS auto-poll */
    wrap._load = load;
    wrap._def = def;

    return wrap;
  }

  /* ══════════════════════════════════════════
     FETCHERS — each throws on failure
  ══════════════════════════════════════════ */

  async function safeFetch(url, opts = {}) {
    const res = await ctx.data.http({ url, cacheSeconds: 0, ...opts });
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
    return res;
  }

  /* DOG */
  async function fetchDog() {
    const res = await safeFetch('https://dog.ceo/api/breeds/image/random');
    const d = res.data;
    if (!d || d.status !== 'success') throw new Error('Bad response');
    const el = document.createElement('div');
    const img = document.createElement('img');
    img.className = 'dog-img';
    img.src = ctx.image(d.message);
    img.alt = 'Random dog';
    el.appendChild(img);
    const breed = d.message.split('/breeds/')[1]?.split('/')[0]?.replace(/-/g,' ') || '';
    if (breed) {
      const cap = document.createElement('div');
      cap.style.cssText = 'font-size:11px;opacity:.6;margin-top:5px;text-transform:capitalize';
      cap.textContent = breed;
      el.appendChild(cap);
    }
    return { raw: d, el };
  }

  /* XKCD */
  async function fetchXkcd() {
    const res = await safeFetch('https://xkcd.com/info.0.json');
    const d = res.data;
    if (!d || !d.img) throw new Error('Bad response');
    const el = document.createElement('div');
    const title = document.createElement('div');
    title.style.cssText = 'font-size:12px;font-weight:700;margin-bottom:5px';
    title.textContent = `#${d.num}: ${d.title}`;
    el.appendChild(title);
    const img = document.createElement('img');
    img.className = 'xkcd-img';
    img.src = ctx.image(d.img);
    img.alt = d.alt;
    el.appendChild(img);
    const alt = document.createElement('div');
    alt.className = 'xkcd-alt';
    alt.textContent = d.alt;
    el.appendChild(alt);
    return { raw: d, el };
  }

  /* FACT */
  async function fetchFact() {
    const res = await safeFetch('https://uselessfacts.jsph.pl/api/v2/facts/random?language=en');
    const d = res.data;
    if (!d || !d.text) throw new Error('Bad response');
    const el = document.createElement('div');
    el.className = 'fact-text';
    el.textContent = d.text;
    return { raw: d, el };
  }

  /* ISS */
  async function fetchIss() {
    const res = await safeFetch('https://api.wheretheiss.at/v1/satellites/25544');
    const d = res.data;
    if (!d || d.latitude == null) throw new Error('Bad response');

    const el = document.createElement('div');

    // map container
    const mapDiv = document.createElement('div');
    mapDiv.className = 'iss-map';
    el.appendChild(mapDiv);

    // detail
    const detail = document.createElement('div');
    detail.className = 'iss-detail';
    detail.innerHTML = `
      <b>Lat:</b> ${d.latitude.toFixed(3)}° &nbsp;
      <b>Lon:</b> ${d.longitude.toFixed(3)}°<br>
      <b>Alt:</b> ${d.altitude.toFixed(1)} km &nbsp;
      <b>Speed:</b> ${(d.velocity / 3.6).toFixed(0)} m/s`;
    el.appendChild(detail);

    const badge = document.createElement('div');
    badge.className = 'iss-status ' + (d.visibility === 'daylight' ? 'day' : 'night');
    badge.textContent = d.visibility === 'daylight' ? '☀️ Daylight' : '🌙 Night side';
    el.appendChild(badge);

    // track
    issTrack.push([d.latitude, d.longitude]);
    if (issTrack.length > 30) issTrack.shift();

    // lazy-load Leaflet once
    if (!L) {
      const leafletLink = document.createElement('link');
      leafletLink.rel = 'stylesheet';
      leafletLink.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
      document.head.appendChild(leafletLink);
      L = (await import('https://esm.sh/leaflet@1.9.4')).default;
      L.Icon.Default.mergeOptions({
        iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
        iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
        shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
      });
    }

    // defer map init until el is in DOM
    requestAnimationFrame(() => {
      if (!mapDiv.isConnected) return;
      if (!issMap) {
        issMap = L.map(mapDiv, { maxZoom: ctx.map.maxZoom, zoomControl: false, attributionControl: true })
          .setView([d.latitude, d.longitude], 2);
        L.tileLayer(ctx.map.tileUrl('satellite'), {
          attribution: ctx.map.attributionFor('satellite'),
          maxZoom: ctx.map.maxZoom,
          maxNativeZoom: ctx.map.maxNativeZoomFor('satellite'),
        }).addTo(issMap);
        L.tileLayer(ctx.map.labelsUrl(), {
          maxZoom: ctx.map.maxZoom,
          maxNativeZoom: ctx.map.maxNativeZoomFor('satellite'),
        }).addTo(issMap);

        const issIcon = L.divIcon({ html:'🛸', className:'', iconSize:[24,24], iconAnchor:[12,12] });
        issMarker = L.marker([d.latitude, d.longitude], { icon: issIcon }).addTo(issMap);
        L.polyline(issTrack, { color: '#00e5ff', weight: 2, opacity: 0.7 }).addTo(issMap);
      } else {
        issMap.getContainer().parentElement?.removeChild(issMap.getContainer());
        mapDiv.appendChild(issMap.getContainer());
        issMarker.setLatLng([d.latitude, d.longitude]);
        issMap.setView([d.latitude, d.longitude], issMap.getZoom());
        issMap.eachLayer(l => { if (l instanceof L.Polyline) issMap.removeLayer(l); });
        L.polyline(issTrack, { color: '#00e5ff', weight: 2, opacity: 0.7 }).addTo(issMap);
        setTimeout(() => issMap.invalidateSize(), 50);
      }
    });

    return { raw: d, el };
  }

  /* ADVICE */
  async function fetchAdvice() {
    const res = await safeFetch('https://api.adviceslip.com/advice');
    const d = res.data;
    if (!d || !d.slip) throw new Error('Bad response');
    const el = document.createElement('div');
    const txt = document.createElement('div');
    txt.className = 'advice-text';
    txt.textContent = `"${d.slip.advice}"`;
    const num = document.createElement('div');
    num.className = 'advice-num';
    num.textContent = `slip #${d.slip.id}`;
    el.appendChild(txt);
    el.appendChild(num);
    return { raw: d, el };
  }

  /* QUOTE */
  async function fetchQuote() {
    const res = await safeFetch('https://zenquotes.io/api/random');
    const d = res.data;
    if (!Array.isArray(d) || !d[0]) throw new Error('Bad response');
    const q = d[0];
    const el = document.createElement('div');
    const txt = document.createElement('div');
    txt.className = 'quote-text';
    txt.textContent = `"${q.q}"`;
    const auth = document.createElement('div');
    auth.className = 'quote-author';
    auth.textContent = `— ${q.a}`;
    el.appendChild(txt);
    el.appendChild(auth);
    return { raw: d, el };
  }

  /* ══════════════════════════════════════════
     BUILD TILES + VISIBILITY BUTTONS
  ══════════════════════════════════════════ */
  const tileEls = {};

  TILES.forEach(def => {
    // vis toggle button
    const vb = document.createElement('button');
    vb.className = 'vis-btn' + (hidden.has(def.id) ? '' : ' active');
    vb.textContent = `${def.icon} ${def.label}`;
    vb.dataset.id = def.id;
    vb.addEventListener('click', () => {
      if (hidden.has(def.id)) {
        hidden.delete(def.id);
        vb.classList.add('active');
        tileEls[def.id].classList.remove('hidden');
      } else {
        hidden.add(def.id);
        vb.classList.remove('active');
        tileEls[def.id].classList.add('hidden');
      }
      ctx.setState({ hidden: [...hidden] });
    });
    manage.appendChild(vb);

    // tile
    const tile = createTile(def);
    tileEls[def.id] = tile;
    grid.appendChild(tile);
    tile._load();
  });

  /* ── ISS auto-poll ── */
  const issInterval = setInterval(() => {
    if (!hidden.has('iss')) tileEls['iss']._load();
  }, 10000);
  ctx.onCleanup(() => clearInterval(issInterval));

  /* ── Surprise Me ── */
  surpriseBtn.addEventListener('click', () => {
    const visible = TILES.filter(d => !hidden.has(d.id));
    visible.forEach((def, i) => {
      setTimeout(() => tileEls[def.id]._load(), i * 120);
    });
  });

  /* ── theme changes ── */
  ctx.onThemeChange(t => {
    style.textContent = style.textContent
      .replace(/--bg:[^;]+/, `--bg:${t.colors.background}`)
      .replace(/--text:[^;]+/, `--text:${t.colors.text}`)
      .replace(/--grid:[^;]+/, `--grid:${t.colors.grid}`)
      .replace(/--accent:[^;]+/, `--accent:${t.colors.accent}`)
      .replace(/--up:[^;]+/, `--up:${t.colors.up}`)
      .replace(/--down:[^;]+/, `--down:${t.colors.down}`);
  });

  ctx.onCleanup(() => {
    if (issMap) { issMap.remove(); issMap = null; issMarker = null; issTrack = []; L = null; }
  });
}
