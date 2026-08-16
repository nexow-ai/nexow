
// Tile definitions — six tiles, each fully self-contained
// OLD tiles (uselessfacts, adviceslip) are GONE.
// Replacements: catfact, bored-api, opentdb trivia

const TILES_DEF = [
  {
    id: 'dog',
    title: '🐶 Random Dog',
    endpoint: 'https://dog.ceo/api/breeds/image/random',
    fetch: async (http) => {
      const r = await http({ url: 'https://dog.ceo/api/breeds/image/random', cacheSeconds: 0 });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const d = r.data;
      return { raw: d, render: { type: 'image', url: d.message, caption: d.message.split('/breeds/')[1]?.split('/')[0]?.replace(/-/g, ' ') || 'dog' } };
    }
  },
  {
    id: 'xkcd',
    title: '🎨 Today\'s XKCD',
    endpoint: 'https://xkcd.com/info.0.json',
    fetch: async (http) => {
      const r = await http({ url: 'https://xkcd.com/info.0.json', cacheSeconds: 0 });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const d = r.data;
      return { raw: d, render: { type: 'xkcd', img: d.img, title: d.title, alt: d.alt, num: d.num } };
    }
  },
  {
    id: 'catfact',
    title: '🐱 Cat Fact',
    endpoint: 'https://catfact.ninja/fact',
    fetch: async (http) => {
      const r = await http({ url: 'https://catfact.ninja/fact', cacheSeconds: 0 });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const d = r.data;
      return { raw: d, render: { type: 'text', text: d.fact } };
    }
  },
  {
    id: 'iss',
    title: '🛸 ISS Right Now',
    endpoint: 'https://api.wheretheiss.at/v1/satellites/25544',
    fetch: async (http) => {
      const r = await http({ url: 'https://api.wheretheiss.at/v1/satellites/25544', cacheSeconds: 0 });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const d = r.data;
      return { raw: d, render: { type: 'iss', lat: d.latitude, lng: d.longitude, alt: d.altitude, speed: d.velocity, daylight: d.daylight } };
    }
  },
  {
    id: 'bored',
    title: '💡 Activity Idea',
    endpoint: 'https://bored-api.appbrewery.com/random',
    fetch: async (http) => {
      const r = await http({ url: 'https://bored-api.appbrewery.com/random', cacheSeconds: 0 });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const d = r.data;
      return { raw: d, render: { type: 'activity', activity: d.activity, type_: d.type, participants: d.participants, kidFriendly: d.kidFriendly } };
    }
  },
  {
    id: 'trivia',
    title: '🧠 Trivia',
    endpoint: 'https://opentdb.com/api.php?amount=1&category=9&difficulty=easy&type=multiple',
    fetch: async (http) => {
      const r = await http({ url: 'https://opentdb.com/api.php?amount=1&category=9&difficulty=easy&type=multiple', cacheSeconds: 0 });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      const d = r.data;
      const q = d.results[0];
      // HTML-unescape
      const unescape = s => { const t = document.createElement('textarea'); t.innerHTML = s; return t.value; };
      const question = unescape(q.question);
      const correct = unescape(q.correct_answer);
      const all = [correct, ...q.incorrect_answers.map(unescape)].sort(() => Math.random() - 0.5);
      return { raw: d, render: { type: 'trivia', question, correct, answers: all, category: unescape(q.category) } };
    }
  }
];

export async function render(ctx) {
  const { background, text, grid, accent } = ctx.theme.colors;
  const dark = ctx.theme.dark;

  // Persisted hidden tile IDs
  let hidden = new Set(ctx.state.hidden || []);

  // ISS track history
  let issTrack = [];

  // Per-tile state: { raw, render, error, loading, retryTimer, showRaw, answered }
  const tileState = {};
  TILES_DEF.forEach(t => {
    tileState[t.id] = { raw: null, render: null, error: null, loading: true, showRaw: false, answered: null };
  });

  // ── Build DOM ──────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${background};color:${text};overflow-y:auto;height:100%;box-sizing:border-box;padding:12px;`;

  // Top bar
  const topBar = document.createElement('div');
  topBar.style.cssText = `display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;flex-wrap:wrap;gap:8px;`;

  const heading = document.createElement('div');
  heading.style.cssText = `font-size:15px;font-weight:700;letter-spacing:.3px;`;
  heading.textContent = '🌐 API Playground';

  const rightButtons = document.createElement('div');
  rightButtons.style.cssText = `display:flex;gap:8px;align-items:center;`;

  const surpriseBtn = document.createElement('button');
  surpriseBtn.textContent = '✨ Surprise Me';
  surpriseBtn.style.cssText = btnStyle(accent);

  const manageBtn = document.createElement('button');
  manageBtn.textContent = '👁 Manage Tiles';
  manageBtn.style.cssText = btnStyle(dark ? '#444' : '#ddd', dark ? '#fff' : '#333');

  rightButtons.appendChild(surpriseBtn);
  rightButtons.appendChild(manageBtn);
  topBar.appendChild(heading);
  topBar.appendChild(rightButtons);
  ctx.mount.appendChild(topBar);

  // Manage panel (hidden by default)
  const managePanel = document.createElement('div');
  managePanel.style.cssText = `display:none;flex-wrap:wrap;gap:8px;margin-bottom:12px;padding:10px;border-radius:10px;background:${dark?'#1a1a2e':'#f0f0f5'};`;
  TILES_DEF.forEach(t => {
    const pill = document.createElement('button');
    pill.dataset.id = t.id;
    pill.style.cssText = pillStyle(!hidden.has(t.id), accent, dark);
    pill.textContent = t.title;
    pill.onclick = () => {
      if (hidden.has(t.id)) hidden.delete(t.id);
      else hidden.add(t.id);
      ctx.setState({ hidden: [...hidden] });
      pill.style.cssText = pillStyle(!hidden.has(t.id), accent, dark);
      updateGrid();
    };
    managePanel.appendChild(pill);
  });
  ctx.mount.appendChild(managePanel);

  manageBtn.onclick = () => {
    managePanel.style.display = managePanel.style.display === 'none' ? 'flex' : 'none';
  };

  // Grid
  const grid_ = document.createElement('div');
  grid_.style.cssText = `display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px;`;
  ctx.mount.appendChild(grid_);

  // Build tile cards
  const tileEls = {}; // id -> { card, contentArea, rawArea, endpointEl }
  TILES_DEF.forEach(t => {
    const card = document.createElement('div');
    card.dataset.tileid = t.id;
    card.style.cssText = cardStyle(dark);

    // Header row
    const header = document.createElement('div');
    header.style.cssText = `display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;`;

    const titleEl = document.createElement('div');
    titleEl.style.cssText = `font-size:13px;font-weight:700;`;
    titleEl.textContent = t.title;

    const btnRow = document.createElement('div');
    btnRow.style.cssText = `display:flex;gap:5px;`;

    const refreshBtn = document.createElement('button');
    refreshBtn.title = 'Refresh';
    refreshBtn.textContent = '↻';
    refreshBtn.style.cssText = iconBtnStyle(dark);

    const rawBtn = document.createElement('button');
    rawBtn.title = 'Raw JSON';
    rawBtn.textContent = '{ }';
    rawBtn.style.cssText = iconBtnStyle(dark);

    btnRow.appendChild(refreshBtn);
    btnRow.appendChild(rawBtn);
    header.appendChild(titleEl);
    header.appendChild(btnRow);
    card.appendChild(header);

    // Endpoint label
    const endpointEl = document.createElement('div');
    endpointEl.style.cssText = `font-size:10px;font-family:monospace;color:${dark?'#888':'#999'};margin-bottom:8px;word-break:break-all;`;
    endpointEl.textContent = t.endpoint;
    card.appendChild(endpointEl);

    // Content area — fixed min-height so layout never jumps
    const contentArea = document.createElement('div');
    contentArea.style.cssText = `min-height:160px;display:flex;flex-direction:column;justify-content:center;`;
    card.appendChild(contentArea);

    // Raw JSON area
    const rawArea = document.createElement('div');
    rawArea.style.cssText = `display:none;margin-top:8px;background:${dark?'#0d1117':'#f6f8fa'};border-radius:7px;padding:8px;max-height:200px;overflow-y:auto;`;
    card.appendChild(rawArea);

    grid_.appendChild(card);
    tileEls[t.id] = { card, contentArea, rawArea, endpointEl, refreshBtn, rawBtn };

    refreshBtn.onclick = () => loadTile(t.id);
    rawBtn.onclick = () => {
      tileState[t.id].showRaw = !tileState[t.id].showRaw;
      rawBtn.style.cssText = iconBtnStyle(dark, tileState[t.id].showRaw ? accent : null);
      renderTileContent(t.id);
    };
  });

  function updateGrid() {
    TILES_DEF.forEach(t => {
      const el = tileEls[t.id]?.card;
      if (!el) return;
      el.style.display = hidden.has(t.id) ? 'none' : '';
    });
  }

  // ── Render tile content ────────────────────────────────────────────────────
  function renderTileContent(id) {
    const s = tileState[id];
    const { contentArea, rawArea, rawBtn } = tileEls[id];

    // Raw panel
    if (s.showRaw && s.raw) {
      rawArea.style.display = 'block';
      rawArea.innerHTML = `<pre style="margin:0;font-size:10px;font-family:monospace;white-space:pre-wrap;color:${dark?'#7ee787':'#1f6feb'}">${syntaxHL(JSON.stringify(s.raw, null, 2), dark)}</pre>`;
    } else {
      rawArea.style.display = 'none';
    }
    rawBtn.style.cssText = iconBtnStyle(dark, s.showRaw && s.raw ? accent : null);

    if (s.loading) {
      contentArea.innerHTML = `<div style="text-align:center;color:${dark?'#666':'#bbb'};font-size:22px;animation:spin 1s linear infinite">⟳</div>`;
      injectSpin();
      return;
    }
    if (s.error) {
      contentArea.innerHTML = `
        <div style="text-align:center;padding:12px;">
          <div style="font-size:28px;margin-bottom:8px;">⚠️</div>
          <div style="font-size:12px;color:${dark?'#e57373':'#c62828'};margin-bottom:10px;">${s.error}</div>
          <button onclick="this.closest('[data-tileid]') && window.__playground_retry && window.__playground_retry('${id}')"
            style="${btnStyle(accent)}font-size:11px;padding:4px 10px;">Retry</button>
        </div>`;
      return;
    }
    if (!s.render) return;

    const r = s.render;
    contentArea.innerHTML = '';

    if (r.type === 'image') {
      const img = document.createElement('img');
      img.src = ctx.image(r.url);
      img.style.cssText = `width:100%;border-radius:8px;object-fit:cover;max-height:200px;`;
      img.alt = r.caption;
      const cap = document.createElement('div');
      cap.style.cssText = `font-size:11px;text-align:center;margin-top:5px;color:${dark?'#aaa':'#666'};text-transform:capitalize;`;
      cap.textContent = r.caption;
      contentArea.appendChild(img);
      contentArea.appendChild(cap);
    } else if (r.type === 'xkcd') {
      const img = document.createElement('img');
      img.src = ctx.image(r.img);
      img.style.cssText = `width:100%;border-radius:6px;object-fit:contain;max-height:180px;`;
      img.alt = r.alt;
      const title = document.createElement('div');
      title.style.cssText = `font-size:12px;font-weight:600;margin-top:5px;`;
      title.textContent = `#${r.num}: ${r.title}`;
      const alt = document.createElement('div');
      alt.style.cssText = `font-size:10px;color:${dark?'#aaa':'#666'};margin-top:3px;font-style:italic;`;
      alt.textContent = r.alt;
      contentArea.appendChild(img);
      contentArea.appendChild(title);
      contentArea.appendChild(alt);
    } else if (r.type === 'text') {
      const p = document.createElement('div');
      p.style.cssText = `font-size:14px;line-height:1.6;padding:8px 4px;`;
      p.textContent = r.text;
      contentArea.appendChild(p);
    } else if (r.type === 'iss') {
      // Map container
      const mapDiv = document.createElement('div');
      mapDiv.style.cssText = `width:100%;height:180px;border-radius:8px;overflow:hidden;`;
      contentArea.appendChild(mapDiv);
      const meta = document.createElement('div');
      meta.style.cssText = `font-size:11px;color:${dark?'#aaa':'#555'};margin-top:5px;display:flex;gap:10px;flex-wrap:wrap;`;
      meta.innerHTML = `<span>📍 ${r.lat.toFixed(3)}°, ${r.lng.toFixed(3)}°</span><span>🏔 ${r.alt.toFixed(1)} km</span><span>🚀 ${(r.speed/3600).toFixed(2)} km/s</span><span>${r.daylight==='1'?'☀️ Day':'🌙 Night'}</span>`;
      contentArea.appendChild(meta);
      // Build map async
      buildISSMap(mapDiv, r.lat, r.lng);
    } else if (r.type === 'activity') {
      const act = document.createElement('div');
      act.style.cssText = `font-size:15px;font-weight:600;line-height:1.5;padding:6px 4px 4px;`;
      act.textContent = r.activity;
      const tags = document.createElement('div');
      tags.style.cssText = `display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;`;
      [[r.type_, '🏷'], [`${r.participants} person${r.participants!==1?'s':''}`, '👥'], [r.kidFriendly ? 'Kid-friendly' : 'Adults', r.kidFriendly ? '✅' : '🔞']].forEach(([label, icon]) => {
        const tag = document.createElement('span');
        tag.style.cssText = `font-size:11px;padding:2px 7px;border-radius:10px;background:${dark?'#2a2a3a':'#e8e8f0'};`;
        tag.textContent = `${icon} ${label}`;
        tags.appendChild(tag);
      });
      contentArea.appendChild(act);
      contentArea.appendChild(tags);
    } else if (r.type === 'trivia') {
      const cat = document.createElement('div');
      cat.style.cssText = `font-size:10px;color:${accent};font-weight:600;margin-bottom:6px;text-transform:uppercase;letter-spacing:.5px;`;
      cat.textContent = r.category;
      const q = document.createElement('div');
      q.style.cssText = `font-size:13px;font-weight:600;line-height:1.5;margin-bottom:10px;`;
      q.textContent = r.question;
      const answerGrid = document.createElement('div');
      answerGrid.style.cssText = `display:grid;grid-template-columns:1fr 1fr;gap:5px;`;

      const answered = tileState[id].answered;
      r.answers.forEach(a => {
        const btn = document.createElement('button');
        btn.textContent = a;
        const isCorrect = a === r.correct;
        let bg = dark ? '#1e1e2e' : '#f0f0f8';
        let col = text;
        if (answered !== null) {
          if (isCorrect) { bg = dark ? '#1a3a1a' : '#d4edda'; col = dark ? '#7ee787' : '#155724'; }
          else if (a === answered && !isCorrect) { bg = dark ? '#3a1a1a' : '#f8d7da'; col = dark ? '#f87171' : '#721c24'; }
        }
        btn.style.cssText = `background:${bg};color:${col};border:1px solid ${dark?'#333':'#ddd'};border-radius:6px;padding:5px 6px;font-size:11px;cursor:${answered!==null?'default':'pointer'};text-align:left;line-height:1.3;`;
        if (answered === null) {
          btn.onclick = () => {
            tileState[id].answered = a;
            renderTileContent(id);
          };
        }
        answerGrid.appendChild(btn);
      });

      contentArea.appendChild(cat);
      contentArea.appendChild(q);
      contentArea.appendChild(answerGrid);

      if (answered !== null) {
        const verdict = document.createElement('div');
        verdict.style.cssText = `margin-top:8px;font-size:12px;font-weight:600;color:${answered===r.correct?(dark?'#7ee787':'#155724'):(dark?'#f87171':'#721c24')};`;
        verdict.textContent = answered === r.correct ? '✅ Correct!' : `❌ Correct: ${r.correct}`;
        contentArea.appendChild(verdict);
      }
    }
  }

  // ── ISS map ────────────────────────────────────────────────────────────────
  let leafletLoaded = null;
  let issMap = null;
  let issMarker = null;
  let issPolyline = null;

  async function buildISSMap(container, lat, lng) {
    if (!leafletLoaded) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
      document.head.appendChild(link);
      leafletLoaded = import('https://esm.sh/leaflet@1.9.4').then(m => m.default);
    }
    const L = await leafletLoaded;
    L.Icon.Default.mergeOptions({
      iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
      iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
      shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png'
    });

    if (!issMap) {
      issMap = L.map(container, { maxZoom: ctx.map.maxZoom, zoomControl: false, attributionControl: true });
      L.tileLayer(ctx.map.tileUrl('satellite'), {
        attribution: ctx.map.attributionFor('satellite'),
        maxZoom: ctx.map.maxZoom,
        maxNativeZoom: ctx.map.maxNativeZoomFor('satellite')
      }).addTo(issMap);
      L.tileLayer(ctx.map.labelsUrl(), {
        maxZoom: ctx.map.maxZoom,
        maxNativeZoom: ctx.map.maxNativeZoomFor('satellite')
      }).addTo(issMap);

      const issIcon = L.divIcon({ html: '🛸', className: '', iconSize: [24, 24], iconAnchor: [12, 12] });
      issMarker = L.marker([lat, lng], { icon: issIcon }).addTo(issMap);
      issPolyline = L.polyline([[lat, lng]], { color: accent, weight: 2, opacity: 0.8 }).addTo(issMap);
      issMap.setView([lat, lng], 2);
    } else {
      issMarker.setLatLng([lat, lng]);
      const pts = issPolyline.getLatLngs();
      issTrack.push([lat, lng]);
      if (issTrack.length > 30) issTrack.shift();
      issPolyline.setLatLngs(issTrack);
      issMap.panTo([lat, lng], { animate: true, duration: 1 });
    }
    if (issTrack.length === 0) issTrack.push([lat, lng]);
  }

  // ── Load a tile ────────────────────────────────────────────────────────────
  const fetchSeq = {}; // id -> seq number to discard stale
  let retryTimers = {};

  window.__playground_retry = (id) => loadTile(id);

  async function loadTile(id) {
    const def = TILES_DEF.find(t => t.id === id);
    if (!def) return;

    // Clear any pending retry
    if (retryTimers[id]) { clearTimeout(retryTimers[id]); delete retryTimers[id]; }

    const seq = (fetchSeq[id] || 0) + 1;
    fetchSeq[id] = seq;

    tileState[id].loading = true;
    tileState[id].error = null;
    tileState[id].answered = null;
    renderTileContent(id);

    try {
      const result = await def.fetch(ctx.data.http.bind(ctx.data));
      if (fetchSeq[id] !== seq) return; // stale
      tileState[id].raw = result.raw;
      tileState[id].render = result.render;
      tileState[id].loading = false;
      tileState[id].error = null;
    } catch (e) {
      if (fetchSeq[id] !== seq) return;
      tileState[id].loading = false;
      tileState[id].error = e.message || 'Unknown error';
      // Auto-retry after 30s
      retryTimers[id] = setTimeout(() => loadTile(id), 30000);
    }
    renderTileContent(id);
  }

  // ── Surprise Me ───────────────────────────────────────────────────────────
  surpriseBtn.onclick = () => {
    const visible = TILES_DEF.filter(t => !hidden.has(t.id));
    visible.forEach((t, i) => {
      setTimeout(() => loadTile(t.id), i * 120);
    });
  };

  // ── Initial load ──────────────────────────────────────────────────────────
  TILES_DEF.forEach((t, i) => {
    setTimeout(() => loadTile(t.id), i * 80);
  });

  // ISS auto-refresh every 10s
  const issTimer = setInterval(() => {
    if (!hidden.has('iss')) loadTile('iss');
  }, 10000);

  updateGrid();

  ctx.onCleanup(() => {
    clearInterval(issTimer);
    Object.values(retryTimers).forEach(clearTimeout);
    if (issMap) { issMap.remove(); issMap = null; issMarker = null; issPolyline = null; }
    delete window.__playground_retry;
  });

  // ── Helpers ────────────────────────────────────────────────────────────────
  function btnStyle(bg, col) {
    return `background:${bg};color:${col||'#fff'};border:none;border-radius:8px;padding:6px 12px;cursor:pointer;font-size:12px;font-weight:600;`;
  }
  function iconBtnStyle(dark, active) {
    return `background:${active||'transparent'};color:${active?'#fff':(dark?'#aaa':'#777')};border:1px solid ${dark?'#333':'#ddd'};border-radius:6px;padding:2px 7px;cursor:pointer;font-size:11px;font-family:monospace;`;
  }
  function cardStyle(dark) {
    return `background:${dark?'#1a1a2e':'#fff'};border:1px solid ${dark?'#2a2a3e':'#e5e5ef'};border-radius:12px;padding:12px;display:flex;flex-direction:column;`;
  }
  function pillStyle(active, accent, dark) {
    return `background:${active?accent:(dark?'#2a2a3a':'#e0e0ea')};color:${active?'#fff':(dark?'#aaa':'#555')};border:none;border-radius:20px;padding:5px 12px;cursor:pointer;font-size:12px;font-weight:${active?600:400};`;
  }
  function injectSpin() {
    if (!document.getElementById('_pg_spin')) {
      const s = document.createElement('style');
      s.id = '_pg_spin';
      s.textContent = '@keyframes spin{to{transform:rotate(360deg)}}';
      document.head.appendChild(s);
    }
  }
  function syntaxHL(json, dark) {
    return json
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g, (m) => {
        let cls = dark ? '#79c0ff' : '#005cc5';
        if (/^"/.test(m)) cls = /:$/.test(m) ? (dark ? '#ff7b72' : '#d73a49') : (dark ? '#a5d6ff' : '#032f62');
        else if (/true|false/.test(m)) cls = dark ? '#56d364' : '#22863a';
        else if (/null/.test(m)) cls = dark ? '#ffa657' : '#e36209';
        return `<span style="color:${cls}">${m}</span>`;
      });
  }
}
