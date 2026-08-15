
export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── tile definitions ──────────────────────────────────────────────────────
  const TILES = [
    {
      id: 'dog',
      title: '🐶 Random Dog',
      url: 'https://dog.ceo/api/breeds/image/random',
      fetch: async () => {
        const r = await ctx.data.http({ url: 'https://dog.ceo/api/breeds/image/random', cacheSeconds: 0 });
        return { raw: r.data, content: { type: 'image', src: r.data.message } };
      },
    },
    {
      id: 'xkcd',
      title: '📖 Today\'s XKCD',
      url: 'https://xkcd.com/info.0.json',
      fetch: async () => {
        const r = await ctx.data.http({ url: 'https://xkcd.com/info.0.json', cacheSeconds: 0 });
        return { raw: r.data, content: { type: 'xkcd', img: r.data.img, title: r.data.title, alt: r.data.alt, num: r.data.num } };
      },
    },
    {
      id: 'fact',
      title: '🧠 Random Fact',
      url: 'https://uselessfacts.jsph.pl/api/v2/facts/random?language=en',
      fetch: async () => {
        const r = await ctx.data.http({ url: 'https://uselessfacts.jsph.pl/api/v2/facts/random?language=en', cacheSeconds: 0 });
        return { raw: r.data, content: { type: 'text', text: r.data.text } };
      },
    },
    {
      id: 'iss',
      title: '🛸 ISS Location',
      url: 'https://api.wheretheiss.at/v1/satellites/25544',
      fetch: async () => {
        const r = await ctx.data.http({ url: 'https://api.wheretheiss.at/v1/satellites/25544', cacheSeconds: 0 });
        return { raw: r.data, content: { type: 'iss', lat: r.data.latitude, lng: r.data.longitude, alt: r.data.altitude, vel: r.data.velocity } };
      },
    },
    {
      id: 'bored',
      title: '💡 Something To Do',
      url: 'https://www.boredapi.com/api/activity',
      fetch: async () => {
        const r = await ctx.data.http({ url: 'https://www.boredapi.com/api/activity', cacheSeconds: 0 });
        return { raw: r.data, content: { type: 'text', text: r.data.activity, sub: `Type: ${r.data.type} · Participants: ${r.data.participants}` } };
      },
    },
    {
      id: 'quote',
      title: '💬 Random Quote',
      url: 'https://zenquotes.io/api/random',
      fetch: async () => {
        const r = await ctx.data.http({ url: 'https://zenquotes.io/api/random', cacheSeconds: 0 });
        const q = Array.isArray(r.data) ? r.data[0] : r.data;
        return { raw: r.data, content: { type: 'quote', text: q.q, author: q.a } };
      },
    },
  ];

  // ── state ─────────────────────────────────────────────────────────────────
  const tileState = {}; // id -> { raw, content, loading, error, showRaw }
  TILES.forEach(t => { tileState[t.id] = { loading: true, showRaw: false }; });

  // load hidden prefs from ctx.state
  let hidden = new Set(Array.isArray(ctx.state.hidden) ? ctx.state.hidden : []);

  // ── styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    .pg-wrap {
      width: 100%; height: 100%; overflow-y: auto; overflow-x: hidden;
      padding: 12px; font-family: system-ui, sans-serif;
      background: ${colors.background}; color: ${colors.text};
    }
    .pg-topbar {
      display: flex; align-items: center; justify-content: space-between;
      margin-bottom: 12px; flex-wrap: wrap; gap: 8px;
    }
    .pg-heading { font-size: 15px; font-weight: 700; letter-spacing: .02em; opacity: .9; }
    .pg-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .btn-surprise {
      padding: 6px 14px; border-radius: 20px; border: none; cursor: pointer;
      font-size: 13px; font-weight: 600;
      background: ${colors.accent}; color: #fff;
      transition: opacity .15s, transform .1s;
    }
    .btn-surprise:hover { opacity: .85; }
    .btn-surprise:active { transform: scale(.96); }
    .hide-label { font-size: 12px; opacity: .6; }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
      gap: 12px;
    }
    .tile {
      border-radius: 12px; overflow: hidden;
      border: 1px solid ${dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.08)'};
      background: ${dark ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.02)'};
      display: flex; flex-direction: column;
      transition: opacity .3s, transform .3s;
    }
    .tile.loading { opacity: .6; }
    .tile-header {
      padding: 10px 12px 6px; display: flex; align-items: center; justify-content: space-between;
    }
    .tile-title { font-size: 13px; font-weight: 700; }
    .tile-hide {
      background: none; border: none; cursor: pointer; opacity: .4; font-size: 15px;
      line-height: 1; padding: 2px 4px; border-radius: 4px; color: ${colors.text};
      transition: opacity .15s;
    }
    .tile-hide:hover { opacity: .8; }
    .tile-url {
      padding: 0 12px 6px; font-size: 10px; font-family: monospace;
      opacity: .45; word-break: break-all; line-height: 1.4;
    }
    .tile-body {
      flex: 1; padding: 10px 12px; min-height: 130px;
      display: flex; align-items: center; justify-content: center;
    }
    .tile-body img {
      max-width: 100%; max-height: 160px; border-radius: 8px; object-fit: cover;
      display: block; margin: auto;
    }
    .tile-text { font-size: 14px; line-height: 1.55; text-align: center; }
    .tile-sub { font-size: 11px; opacity: .5; margin-top: 6px; text-align: center; }
    .tile-quote-text { font-size: 14px; line-height: 1.6; font-style: italic; text-align: center; }
    .tile-quote-author { font-size: 12px; opacity: .55; margin-top: 6px; text-align: right; }
    .iss-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 10px; }
    .iss-item label { font-size: 10px; opacity: .5; display: block; }
    .iss-item span { font-size: 15px; font-weight: 600; font-family: monospace; }
    .tile-footer {
      padding: 8px 12px; display: flex; gap: 6px; align-items: center;
      border-top: 1px solid ${dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.06)'};
    }
    .btn-refresh, .btn-raw {
      padding: 4px 10px; border-radius: 20px; border: 1px solid ${dark ? 'rgba(255,255,255,.2)' : 'rgba(0,0,0,.15)'};
      cursor: pointer; font-size: 11px; font-weight: 600; background: none; color: ${colors.text};
      transition: background .15s;
    }
    .btn-refresh:hover, .btn-raw:hover {
      background: ${dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.07)'};
    }
    .btn-raw.active {
      background: ${colors.accent}22; border-color: ${colors.accent}; color: ${colors.accent};
    }
    .raw-panel {
      border-top: 1px solid ${dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.06)'};
      max-height: 180px; overflow-y: auto; padding: 8px 12px;
      font-size: 10px; font-family: monospace; line-height: 1.5;
      background: ${dark ? 'rgba(0,0,0,.3)' : 'rgba(0,0,0,.04)'};
      white-space: pre-wrap; word-break: break-all; color: ${colors.text}; opacity: .85;
    }
    .loading-spin {
      width: 28px; height: 28px; border-radius: 50%;
      border: 3px solid ${dark ? 'rgba(255,255,255,.15)' : 'rgba(0,0,0,.1)'};
      border-top-color: ${colors.accent}; animation: spin .7s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .error-msg { font-size: 12px; color: #f66; text-align: center; }
    .hidden-tiles {
      margin-top: 12px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
    }
    .hidden-badge {
      padding: 4px 10px; border-radius: 20px; font-size: 11px; cursor: pointer; font-weight: 500;
      border: 1px dashed ${dark ? 'rgba(255,255,255,.3)' : 'rgba(0,0,0,.2)'};
      background: none; color: ${colors.text}; opacity: .6;
      transition: opacity .15s;
    }
    .hidden-badge:hover { opacity: 1; }
    .hidden-label { font-size: 11px; opacity: .4; }
    .xkcd-wrap { display: flex; flex-direction: column; align-items: center; gap: 6px; }
    .xkcd-title { font-size: 12px; font-weight: 600; opacity: .7; }
    .xkcd-alt { font-size: 11px; opacity: .45; text-align: center; font-style: italic; line-height: 1.4; }
  `;
  document.head.appendChild(style);

  // ── DOM ───────────────────────────────────────────────────────────────────
  const wrap = document.createElement('div');
  wrap.className = 'pg-wrap';
  ctx.mount.appendChild(wrap);

  const topbar = document.createElement('div');
  topbar.className = 'pg-topbar';
  wrap.appendChild(topbar);

  const heading = document.createElement('div');
  heading.className = 'pg-heading';
  heading.textContent = '✦ API Playground';
  topbar.appendChild(heading);

  const actions = document.createElement('div');
  actions.className = 'pg-actions';
  topbar.appendChild(actions);

  const surpriseBtn = document.createElement('button');
  surpriseBtn.className = 'btn-surprise';
  surpriseBtn.textContent = '⚡ Surprise me';
  actions.appendChild(surpriseBtn);

  const grid = document.createElement('div');
  grid.className = 'grid';
  wrap.appendChild(grid);

  const hiddenBar = document.createElement('div');
  hiddenBar.className = 'hidden-tiles';
  wrap.appendChild(hiddenBar);

  // ── tile card builders ────────────────────────────────────────────────────
  const tileEls = {}; // id -> { card, body, rawPanel, rawBtn, refreshBtn }

  function buildContentHTML(content) {
    if (!content) return `<div class="error-msg">No data</div>`;
    if (content.type === 'image') {
      return `<img src="${ctx.image(content.src)}" alt="dog" />`;
    }
    if (content.type === 'xkcd') {
      return `<div class="xkcd-wrap">
        <div class="xkcd-title">#${content.num} — ${content.title}</div>
        <img src="${ctx.image(content.img)}" alt="${content.title}" />
        <div class="xkcd-alt">${content.alt}</div>
      </div>`;
    }
    if (content.type === 'text') {
      return `<div>
        <div class="tile-text">${content.text}</div>
        ${content.sub ? `<div class="tile-sub">${content.sub}</div>` : ''}
      </div>`;
    }
    if (content.type === 'iss') {
      return `<div class="iss-grid">
        <div class="iss-item"><label>Latitude</label><span>${Number(content.lat).toFixed(4)}°</span></div>
        <div class="iss-item"><label>Longitude</label><span>${Number(content.lng).toFixed(4)}°</span></div>
        <div class="iss-item"><label>Altitude</label><span>${Number(content.alt).toFixed(1)} km</span></div>
        <div class="iss-item"><label>Velocity</label><span>${Number(content.vel).toFixed(0)} km/h</span></div>
      </div>`;
    }
    if (content.type === 'quote') {
      return `<div>
        <div class="tile-quote-text">"${content.text}"</div>
        <div class="tile-quote-author">— ${content.author}</div>
      </div>`;
    }
    return `<div class="error-msg">Unknown type</div>`;
  }

  function renderTileContent(id) {
    const els = tileEls[id];
    const st = tileState[id];
    if (!els) return;

    if (st.loading) {
      els.body.innerHTML = `<div class="loading-spin"></div>`;
    } else if (st.error) {
      els.body.innerHTML = `<div class="error-msg">⚠ ${st.error}</div>`;
    } else {
      els.body.innerHTML = buildContentHTML(st.content);
    }

    // raw panel
    if (st.showRaw && st.raw) {
      els.rawPanel.textContent = JSON.stringify(st.raw, null, 2);
      els.rawPanel.style.display = 'block';
      els.rawBtn.classList.add('active');
      els.rawBtn.textContent = '{ } Hide';
    } else {
      els.rawPanel.style.display = 'none';
      els.rawBtn.classList.remove('active');
      els.rawBtn.textContent = '{ } Raw';
    }

    // loading class on card
    els.card.classList.toggle('loading', !!st.loading);
  }

  function createTileEl(t) {
    const card = document.createElement('div');
    card.className = 'tile';

    const header = document.createElement('div');
    header.className = 'tile-header';

    const title = document.createElement('div');
    title.className = 'tile-title';
    title.textContent = t.title;

    const hideBtn = document.createElement('button');
    hideBtn.className = 'tile-hide';
    hideBtn.title = 'Hide this tile';
    hideBtn.textContent = '✕';
    hideBtn.addEventListener('click', () => hideTile(t.id));

    header.appendChild(title);
    header.appendChild(hideBtn);

    const urlEl = document.createElement('div');
    urlEl.className = 'tile-url';
    urlEl.textContent = t.url;

    const body = document.createElement('div');
    body.className = 'tile-body';
    body.innerHTML = `<div class="loading-spin"></div>`;

    const footer = document.createElement('div');
    footer.className = 'tile-footer';

    const refreshBtn = document.createElement('button');
    refreshBtn.className = 'btn-refresh';
    refreshBtn.textContent = '↺ Refresh';
    refreshBtn.addEventListener('click', () => loadTile(t.id));

    const rawBtn = document.createElement('button');
    rawBtn.className = 'btn-raw';
    rawBtn.textContent = '{ } Raw';
    rawBtn.addEventListener('click', () => {
      tileState[t.id].showRaw = !tileState[t.id].showRaw;
      renderTileContent(t.id);
    });

    footer.appendChild(refreshBtn);
    footer.appendChild(rawBtn);

    const rawPanel = document.createElement('div');
    rawPanel.className = 'raw-panel';
    rawPanel.style.display = 'none';

    card.appendChild(header);
    card.appendChild(urlEl);
    card.appendChild(body);
    card.appendChild(footer);
    card.appendChild(rawPanel);

    tileEls[t.id] = { card, body, rawPanel, rawBtn, refreshBtn };
    return card;
  }

  // ── build grid ────────────────────────────────────────────────────────────
  function rebuildGrid() {
    grid.innerHTML = '';
    TILES.forEach(t => {
      if (!hidden.has(t.id)) {
        grid.appendChild(tileEls[t.id].card);
      }
    });
    rebuildHiddenBar();
  }

  function rebuildHiddenBar() {
    hiddenBar.innerHTML = '';
    const hiddenTiles = TILES.filter(t => hidden.has(t.id));
    if (hiddenTiles.length === 0) return;
    const lbl = document.createElement('span');
    lbl.className = 'hidden-label';
    lbl.textContent = 'Hidden:';
    hiddenBar.appendChild(lbl);
    hiddenTiles.forEach(t => {
      const btn = document.createElement('button');
      btn.className = 'hidden-badge';
      btn.textContent = `${t.title} +`;
      btn.title = 'Show this tile';
      btn.addEventListener('click', () => showTile(t.id));
      hiddenBar.appendChild(btn);
    });
  }

  function hideTile(id) {
    hidden.add(id);
    ctx.setState({ hidden: [...hidden] });
    rebuildGrid();
  }

  function showTile(id) {
    hidden.delete(id);
    ctx.setState({ hidden: [...hidden] });
    rebuildGrid();
  }

  // ── data loading ──────────────────────────────────────────────────────────
  async function loadTile(id) {
    const t = TILES.find(x => x.id === id);
    tileState[id].loading = true;
    tileState[id].error = null;
    renderTileContent(id);
    try {
      const result = await t.fetch();
      tileState[id].raw = result.raw;
      tileState[id].content = result.content;
      tileState[id].loading = false;
    } catch (e) {
      tileState[id].loading = false;
      tileState[id].error = e.message || 'Failed to load';
    }
    renderTileContent(id);
  }

  async function surpriseAll() {
    surpriseBtn.disabled = true;
    surpriseBtn.textContent = '…';
    const visible = TILES.filter(t => !hidden.has(t.id));
    for (let i = 0; i < visible.length; i++) {
      loadTile(visible[i].id);
      await new Promise(r => setTimeout(r, 120));
    }
    surpriseBtn.disabled = false;
    surpriseBtn.textContent = '⚡ Surprise me';
  }

  surpriseBtn.addEventListener('click', surpriseAll);

  // ── init ──────────────────────────────────────────────────────────────────
  // build all tile elements first
  TILES.forEach(t => createTileEl(t));
  rebuildGrid();

  // load all in parallel with stagger
  TILES.forEach((t, i) => {
    setTimeout(() => loadTile(t.id), i * 80);
  });

  ctx.onCleanup(() => {
    style.remove();
  });
}
