export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  const TILES = [
    {
      id: 'dog',
      emoji: '🐶',
      title: 'Random Dog Photo',
      url: 'https://dog.ceo/api/breeds/image/random',
      extract: (d) => ({ type: 'image', src: d.message, caption: d.message.split('/').slice(-3, -1).join(' › ') }),
    },
    {
      id: 'xkcd',
      emoji: '📖',
      title: "Today's XKCD",
      url: 'https://xkcd.com/info.0.json',
      extract: (d) => ({ type: 'xkcd', src: d.img, caption: `#${d.num}: ${d.title}`, alt: d.alt }),
    },
    {
      id: 'fact',
      emoji: '🧠',
      title: 'Random Fact',
      url: 'https://uselessfacts.jsph.pl/api/v2/facts/random?language=en',
      extract: (d) => ({ type: 'text', body: d.text }),
    },
    {
      id: 'iss',
      emoji: '🛸',
      title: 'ISS Location Right Now',
      url: 'https://api.wheretheiss.at/v1/satellites/25544',
      extract: (d) => ({
        type: 'iss',
        lat: d.latitude.toFixed(4),
        lng: d.longitude.toFixed(4),
        alt: d.altitude.toFixed(1),
        vel: d.velocity.toFixed(1),
      }),
    },
    {
      id: 'bored',
      emoji: '💡',
      title: 'Something To Do',
      url: 'https://bored-api.appbrewery.com/random',
      extract: (d) => ({ type: 'text', body: d.activity, meta: `${d.type} · ${d.participants} participant${d.participants !== 1 ? 's' : ''}` }),
    },
    {
      id: 'quote',
      emoji: '💬',
      title: 'Random Quote',
      url: 'https://zenquotes.io/api/random',
      extract: (arr) => { const d = Array.isArray(arr) ? arr[0] : arr; return { type: 'quote', body: d.q, author: d.a }; },
    },
  ];

  // ── Styles ──────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    #pg-root {
      font-family: system-ui, sans-serif;
      background: ${colors.background};
      color: ${colors.text};
      padding: 14px;
      min-height: 100%;
    }
    .pg-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
      gap: 14px;
    }
    .pg-tile {
      background: ${dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)'};
      border: 1px solid ${dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)'};
      border-radius: 12px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .pg-tile-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 12px 6px;
    }
    .pg-tile-title {
      font-size: 13px;
      font-weight: 600;
      flex: 1;
    }
    .pg-tile-emoji { font-size: 18px; }
    .pg-endpoint {
      font-size: 9.5px;
      font-family: monospace;
      color: ${colors.accent};
      padding: 0 12px 6px;
      word-break: break-all;
      opacity: 0.8;
    }
    .pg-body {
      flex: 1;
      padding: 8px 12px 10px;
      min-height: 120px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .pg-img {
      max-width: 100%;
      max-height: 180px;
      border-radius: 8px;
      object-fit: cover;
      display: block;
      margin: auto;
    }
    .pg-caption {
      font-size: 11px;
      opacity: 0.55;
      text-align: center;
      margin-top: 6px;
    }
    .pg-text-body {
      font-size: 14px;
      line-height: 1.55;
      text-align: center;
    }
    .pg-meta {
      font-size: 11px;
      opacity: 0.5;
      text-align: center;
      margin-top: 6px;
    }
    .pg-quote-body {
      font-size: 14px;
      line-height: 1.6;
      font-style: italic;
      text-align: center;
    }
    .pg-quote-author {
      font-size: 12px;
      opacity: 0.55;
      text-align: center;
      margin-top: 6px;
    }
    .pg-iss {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      width: 100%;
    }
    .pg-iss-stat {
      background: ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.06)'};
      border-radius: 8px;
      padding: 8px 10px;
      text-align: center;
    }
    .pg-iss-val {
      font-size: 16px;
      font-weight: 700;
      color: ${colors.accent};
    }
    .pg-iss-lbl {
      font-size: 10px;
      opacity: 0.55;
      margin-top: 2px;
    }
    .pg-footer {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px 10px;
      border-top: 1px solid ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.07)'};
    }
    .pg-btn {
      font-size: 11px;
      padding: 4px 10px;
      border-radius: 6px;
      border: 1px solid ${dark ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.2)'};
      background: transparent;
      color: ${colors.text};
      cursor: pointer;
      transition: opacity .15s;
    }
    .pg-btn:hover { opacity: 0.7; }
    .pg-btn-raw {
      font-size: 11px;
      padding: 4px 10px;
      border-radius: 6px;
      border: 1px solid ${colors.accent};
      background: transparent;
      color: ${colors.accent};
      cursor: pointer;
      transition: opacity .15s;
      margin-left: auto;
    }
    .pg-btn-raw:hover { opacity: 0.7; }
    .pg-raw-panel {
      background: ${dark ? '#0d1117' : '#f4f4f4'};
      border-top: 1px solid ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.07)'};
      padding: 10px 12px;
      overflow: auto;
      max-height: 220px;
    }
    .pg-raw-panel pre {
      font-size: 10.5px;
      font-family: monospace;
      line-height: 1.5;
      color: ${dark ? '#a8d8a8' : '#1a4d1a'};
      white-space: pre-wrap;
      word-break: break-all;
    }
    .pg-loading {
      font-size: 13px;
      opacity: 0.5;
    }
    .pg-error {
      font-size: 12px;
      color: ${colors.down};
      text-align: center;
    }
  `;
  document.head.appendChild(style);
  ctx.onCleanup(() => style.remove());

  // ── Root ─────────────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  const root = document.createElement('div');
  root.id = 'pg-root';
  const grid = document.createElement('div');
  grid.className = 'pg-grid';
  root.appendChild(grid);
  ctx.mount.appendChild(root);

  // ── Per-tile state ────────────────────────────────────────────────────────────
  const state = {}; // id -> { raw, extracted, rawOpen }

  function renderTileBody(tile, bodyEl) {
    const s = state[tile.id];
    if (!s) { bodyEl.innerHTML = '<span class="pg-loading">Loading…</span>'; return; }
    if (s.error) { bodyEl.innerHTML = `<span class="pg-error">${s.error}</span>`; return; }
    const ex = s.extracted;
    if (!ex) { bodyEl.innerHTML = '<span class="pg-loading">Loading…</span>'; return; }

    if (ex.type === 'image' || ex.type === 'xkcd') {
      const img = document.createElement('img');
      img.className = 'pg-img';
      img.src = ctx.image(ex.src);
      img.alt = ex.alt || ex.caption || '';
      const wrap = document.createElement('div');
      wrap.style.width = '100%';
      wrap.style.textAlign = 'center';
      wrap.appendChild(img);
      if (ex.caption) {
        const cap = document.createElement('div');
        cap.className = 'pg-caption';
        cap.textContent = ex.caption;
        wrap.appendChild(cap);
      }
      if (ex.alt && ex.type === 'xkcd') {
        const alt = document.createElement('div');
        alt.className = 'pg-caption';
        alt.style.fontSize = '10px';
        alt.style.marginTop = '4px';
        alt.textContent = `"${ex.alt}"`;
        wrap.appendChild(alt);
      }
      bodyEl.innerHTML = '';
      bodyEl.appendChild(wrap);
    } else if (ex.type === 'text') {
      bodyEl.innerHTML = `<div><div class="pg-text-body">${ex.body}</div>${ex.meta ? `<div class="pg-meta">${ex.meta}</div>` : ''}</div>`;
    } else if (ex.type === 'quote') {
      bodyEl.innerHTML = `<div><div class="pg-quote-body">"${ex.body}"</div><div class="pg-quote-author">— ${ex.author}</div></div>`;
    } else if (ex.type === 'iss') {
      bodyEl.innerHTML = `
        <div class="pg-iss">
          <div class="pg-iss-stat"><div class="pg-iss-val">${ex.lat}°</div><div class="pg-iss-lbl">Latitude</div></div>
          <div class="pg-iss-stat"><div class="pg-iss-val">${ex.lng}°</div><div class="pg-iss-lbl">Longitude</div></div>
          <div class="pg-iss-stat"><div class="pg-iss-val">${ex.alt} km</div><div class="pg-iss-lbl">Altitude</div></div>
          <div class="pg-iss-stat"><div class="pg-iss-val">${ex.vel} km/h</div><div class="pg-iss-lbl">Velocity</div></div>
        </div>`;
    }
  }

  function renderRawPanel(tile, rawPanel) {
    const s = state[tile.id];
    if (!s || !s.rawOpen) { rawPanel.style.display = 'none'; return; }
    rawPanel.style.display = 'block';
    rawPanel.innerHTML = `<pre>${JSON.stringify(s.raw, null, 2)}</pre>`;
  }

  async function fetchTile(tile) {
    const tileEl = document.getElementById(`tile-${tile.id}`);
    if (!tileEl) return;
    const bodyEl = tileEl.querySelector('.pg-body');
    const rawPanel = tileEl.querySelector('.pg-raw-panel');
    const rawBtn = tileEl.querySelector('.pg-btn-raw');

    // Show loading
    state[tile.id] = { ...state[tile.id], error: null, extracted: null };
    bodyEl.innerHTML = '<span class="pg-loading">Loading…</span>';

    const res = await ctx.data.http({ url: tile.url, cacheSeconds: 0 });
    if (res.status !== 200) {
      state[tile.id] = { ...state[tile.id], error: `HTTP ${res.status}`, raw: res.data || res.text };
      bodyEl.innerHTML = `<span class="pg-error">HTTP ${res.status}</span>`;
      if (state[tile.id].rawOpen) renderRawPanel(tile, rawPanel);
      return;
    }
    const extracted = tile.extract(res.data);
    state[tile.id] = { ...state[tile.id], raw: res.data, extracted };
    renderTileBody(tile, bodyEl);
    if (state[tile.id].rawOpen) renderRawPanel(tile, rawPanel);
  }

  // ── Build tiles ───────────────────────────────────────────────────────────────
  TILES.forEach((tile) => {
    state[tile.id] = { rawOpen: false };

    const tileEl = document.createElement('div');
    tileEl.className = 'pg-tile';
    tileEl.id = `tile-${tile.id}`;

    // Header
    const header = document.createElement('div');
    header.className = 'pg-tile-header';
    header.innerHTML = `<span class="pg-tile-emoji">${tile.emoji}</span><span class="pg-tile-title">${tile.title}</span>`;
    tileEl.appendChild(header);

    // Endpoint label
    const ep = document.createElement('div');
    ep.className = 'pg-endpoint';
    ep.textContent = tile.url;
    tileEl.appendChild(ep);

    // Body
    const body = document.createElement('div');
    body.className = 'pg-body';
    body.innerHTML = '<span class="pg-loading">Loading…</span>';
    tileEl.appendChild(body);

    // Footer
    const footer = document.createElement('div');
    footer.className = 'pg-footer';

    const refreshBtn = document.createElement('button');
    refreshBtn.className = 'pg-btn';
    refreshBtn.textContent = '↻ Refresh';
    refreshBtn.addEventListener('click', () => fetchTile(tile));

    const rawBtn = document.createElement('button');
    rawBtn.className = 'pg-btn-raw';
    rawBtn.textContent = '{ } Raw';

    footer.appendChild(refreshBtn);
    footer.appendChild(rawBtn);
    tileEl.appendChild(footer);

    // Raw panel
    const rawPanel = document.createElement('div');
    rawPanel.className = 'pg-raw-panel';
    rawPanel.style.display = 'none';
    tileEl.appendChild(rawPanel);

    rawBtn.addEventListener('click', () => {
      state[tile.id].rawOpen = !state[tile.id].rawOpen;
      rawBtn.textContent = state[tile.id].rawOpen ? '{ } Hide' : '{ } Raw';
      renderRawPanel(tile, rawPanel);
    });

    grid.appendChild(tileEl);
  });

  // ── Initial fetch (all in parallel) ──────────────────────────────────────────
  TILES.forEach((tile) => fetchTile(tile));
}
