export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    .playground {
      font-family: system-ui, sans-serif;
      background: ${colors.background};
      color: ${colors.text};
      padding: 12px;
      height: 100%;
      overflow-y: auto;
    }
    h1 {
      font-size: 13px;
      font-weight: 700;
      letter-spacing: .08em;
      text-transform: uppercase;
      color: ${colors.accent};
      margin-bottom: 12px;
      opacity: .85;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
      gap: 12px;
    }
    .tile {
      background: ${dark ? 'rgba(255,255,255,.04)' : 'rgba(0,0,0,.03)'};
      border: 1px solid ${dark ? 'rgba(255,255,255,.10)' : 'rgba(0,0,0,.09)'};
      border-radius: 10px;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .tile-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .tile-title {
      font-size: 13px;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .tile-actions {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .btn {
      background: none;
      border: 1px solid ${dark ? 'rgba(255,255,255,.18)' : 'rgba(0,0,0,.18)'};
      color: ${colors.text};
      border-radius: 5px;
      cursor: pointer;
      font-size: 11px;
      padding: 3px 8px;
      line-height: 1.4;
      transition: background .15s;
    }
    .btn:hover { background: ${dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.06)'}; }
    .btn.active {
      background: ${colors.accent};
      border-color: ${colors.accent};
      color: #fff;
    }
    .endpoint {
      font-size: 10px;
      font-family: monospace;
      opacity: .5;
      word-break: break-all;
      line-height: 1.4;
    }
    .content {
      min-height: 60px;
      font-size: 13px;
      line-height: 1.6;
    }
    .content img {
      max-width: 100%;
      border-radius: 6px;
      display: block;
    }
    .content .loading {
      opacity: .45;
      font-style: italic;
      font-size: 12px;
    }
    .content .error {
      color: ${colors.down};
      font-size: 12px;
    }
    .iss-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 4px 10px;
      font-size: 12px;
    }
    .iss-label { opacity: .55; font-size: 11px; }
    .iss-val { font-weight: 600; font-variant-numeric: tabular-nums; }
    .iss-daylight {
      grid-column: 1/-1;
      margin-top: 2px;
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 20px;
      display: inline-block;
      background: ${dark ? 'rgba(255,220,80,.15)' : 'rgba(255,180,0,.15)'};
      color: ${dark ? '#ffd84a' : '#b07700'};
    }
    .raw-box {
      display: none;
      background: ${dark ? 'rgba(0,0,0,.45)' : 'rgba(0,0,0,.06)'};
      border-radius: 6px;
      padding: 8px;
      font-family: monospace;
      font-size: 10px;
      line-height: 1.5;
      overflow: auto;
      max-height: 200px;
      white-space: pre;
      word-break: break-all;
      color: ${dark ? '#a0ffb0' : '#1a5c1a'};
      border: 1px solid ${dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.08)'};
    }
    .raw-box.open { display: block; }
    .xkcd-img { max-height: 160px; object-fit: contain; }
    .quote-text { font-style: italic; font-size: 13px; line-height: 1.6; }
    .quote-author { font-size: 11px; opacity: .55; margin-top: 4px; }
  `;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.className = 'playground';
  ctx.mount.appendChild(root);

  root.innerHTML = `<h1>🔌 Public API Playground</h1><div class="grid" id="grid"></div>`;
  const grid = root.querySelector('#grid');

  // ── tile state ──────────────────────────────────────────────────────────────
  const tiles = [
    { id: 'dog',   emoji: '🐶', title: 'Random Dog Photo',  url: 'https://dog.ceo/api/breeds/image/random' },
    { id: 'xkcd',  emoji: '🎨', title: "Today's XKCD",      url: 'https://xkcd.com/info.0.json' },
    { id: 'fact',  emoji: '🧠', title: 'Random Fact',        url: 'https://uselessfacts.jsph.pl/api/v2/facts/random?language=en' },
    { id: 'iss',   emoji: '🛸', title: 'ISS Right Now',      url: 'https://api.wheretheiss.at/v1/satellites/25544' },
    { id: 'advice',emoji: '💡', title: 'Advice Slip',        url: 'https://api.adviceslip.com/advice' },
    { id: 'quote', emoji: '✨', title: 'Random Quote',       url: 'https://zenquotes.io/api/random' },
  ];

  const state = {};  // id -> { raw, rawOpen }

  function makeTile(t) {
    const div = document.createElement('div');
    div.className = 'tile';
    div.id = `tile-${t.id}`;
    div.innerHTML = `
      <div class="tile-header">
        <div class="tile-title">${t.emoji} ${t.title}</div>
        <div class="tile-actions">
          <button class="btn raw-btn" data-id="${t.id}">{ } Raw</button>
          <button class="btn refresh-btn" data-id="${t.id}">↻</button>
        </div>
      </div>
      <div class="endpoint">${t.url}</div>
      <div class="content" id="content-${t.id}"><span class="loading">Loading…</span></div>
      <pre class="raw-box" id="raw-${t.id}"></pre>
    `;
    grid.appendChild(div);

    div.querySelector('.refresh-btn').addEventListener('click', () => fetchTile(t));
    div.querySelector('.raw-btn').addEventListener('click', () => toggleRaw(t.id));
  }

  function toggleRaw(id) {
    const box = document.getElementById(`raw-${id}`);
    const btn = document.querySelector(`.raw-btn[data-id="${id}"]`);
    const isOpen = box.classList.toggle('open');
    btn.classList.toggle('active', isOpen);
    if (isOpen && state[id]?.raw) {
      box.textContent = JSON.stringify(state[id].raw, null, 2);
    }
  }

  function setContent(id, html) {
    const el = document.getElementById(`content-${id}`);
    if (el) el.innerHTML = html;
  }

  function setRaw(id, data) {
    state[id] = { raw: data };
    const box = document.getElementById(`raw-${id}`);
    if (box && box.classList.contains('open')) {
      box.textContent = JSON.stringify(data, null, 2);
    }
  }

  async function fetchTile(t) {
    setContent(t.id, '<span class="loading">Loading…</span>');
    const res = await ctx.data.http({ url: t.url, cacheSeconds: 0 });
    if (res.status !== 200) {
      setContent(t.id, `<span class="error">Error ${res.status}: ${res.text?.slice(0,80)}</span>`);
      return;
    }
    const d = res.data;
    setRaw(t.id, d);

    if (t.id === 'dog') {
      const imgSrc = ctx.image(d.message);
      setContent(t.id, `<img src="${imgSrc}" alt="dog">`);
    }
    else if (t.id === 'xkcd') {
      const imgSrc = ctx.image(d.img);
      setContent(t.id, `
        <div style="font-weight:600;font-size:13px;margin-bottom:6px">${d.title}</div>
        <img src="${imgSrc}" alt="${d.safe_title}" class="xkcd-img">
        <div style="font-size:11px;opacity:.5;margin-top:5px">#${d.num} — ${d.year}-${String(d.month).padStart(2,'0')}-${String(d.day).padStart(2,'0')}</div>
      `);
    }
    else if (t.id === 'fact') {
      setContent(t.id, `<div>${d.text}</div><div style="font-size:11px;opacity:.45;margin-top:5px">Source: ${d.source_url||'uselessfacts'}</div>`);
    }
    else if (t.id === 'iss') {
      const lat = Number(d.latitude).toFixed(4);
      const lng = Number(d.longitude).toFixed(4);
      const alt = Number(d.altitude).toFixed(1);
      const vel = Number(d.velocity).toFixed(1);
      const vis = d.visibility === 'daylight' ? '☀️ Daylight' : '🌑 Eclipsed';
      setContent(t.id, `
        <div class="iss-grid">
          <div><div class="iss-label">Latitude</div><div class="iss-val">${lat}°</div></div>
          <div><div class="iss-label">Longitude</div><div class="iss-val">${lng}°</div></div>
          <div><div class="iss-label">Altitude</div><div class="iss-val">${alt} km</div></div>
          <div><div class="iss-label">Speed</div><div class="iss-val">${vel} km/h</div></div>
          <div class="iss-daylight">${vis}</div>
        </div>
      `);
    }
    else if (t.id === 'advice') {
      const slip = d.slip || {};
      setContent(t.id, `
        <div style="font-size:13px;line-height:1.6;font-style:italic">"${slip.advice}"</div>
        <div style="font-size:11px;opacity:.45;margin-top:4px">Slip #${slip.id}</div>
      `);
    }
    else if (t.id === 'quote') {
      const q = Array.isArray(d) ? d[0] : d;
      setContent(t.id, `
        <div class="quote-text">"${q.q}"</div>
        <div class="quote-author">— ${q.a}</div>
      `);
    }
  }

  // Build tiles and initial fetches
  tiles.forEach(t => { makeTile(t); fetchTile(t); });

  // ISS auto-refresh every 10s
  const issInterval = setInterval(() => {
    fetchTile(tiles.find(t => t.id === 'iss'));
  }, 10000);
  ctx.onCleanup(() => clearInterval(issInterval));

  ctx.onThemeChange(() => {
    // re-render is simplest; theme changes are rare
    root.remove();
    style.remove();
  });
}
