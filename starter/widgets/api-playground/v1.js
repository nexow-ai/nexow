export async function render(ctx) {
  const { background, text, grid, accent } = ctx.theme.colors;
  const dark = ctx.theme.dark;

  const cardBg = dark ? '#1e1e2e' : '#ffffff';
  const cardBorder = dark ? '#2e2e45' : '#e5e7eb';
  const subText = dark ? '#888' : '#6b7280';
  const btnBg = dark ? '#2a2a40' : '#f3f4f6';
  const btnHover = dark ? '#3a3a55' : '#e5e7eb';

  ctx.mount.style.cssText = `
    background:${background};color:${text};font-family:system-ui,sans-serif;
    overflow:auto;box-sizing:border-box;padding:12px;
  `;

  ctx.mount.innerHTML = `
    <style>
      .pg-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(270px,1fr)); gap:12px; }
      .pg-tile {
        background:${cardBg}; border:1px solid ${cardBorder}; border-radius:14px;
        padding:16px 16px 12px; display:flex; flex-direction:column; gap:8px;
        min-height:200px; box-sizing:border-box; position:relative;
      }
      .pg-label {
        font-size:10px; font-weight:700; letter-spacing:.08em; text-transform:uppercase;
        color:${accent}; display:flex; align-items:center; gap:6px;
      }
      .pg-label .icon { font-size:14px; }
      .pg-body { flex:1; display:flex; flex-direction:column; justify-content:center; }
      .pg-btn {
        align-self:flex-end; background:${btnBg}; border:none; color:${text};
        border-radius:8px; padding:5px 12px; font-size:12px; cursor:pointer;
        transition:background .15s;
      }
      .pg-btn:hover { background:${btnHover}; }
      .pg-loading { color:${subText}; font-size:13px; font-style:italic; }
      .pg-error  { color:#ef4444; font-size:12px; }

      /* Dog tile */
      .dog-img { width:100%; max-height:190px; object-fit:cover; border-radius:8px; display:block; }

      /* XKCD tile */
      .xkcd-wrap { display:flex; flex-direction:column; gap:6px; }
      .xkcd-title { font-size:13px; font-weight:700; }
      .xkcd-img { width:100%; max-height:160px; object-fit:contain; border-radius:6px; }
      .xkcd-alt { font-size:11px; color:${subText}; font-style:italic; line-height:1.4; }

      /* Fact tile */
      .fact-text { font-size:14px; line-height:1.6; }

      /* ISS tile */
      .iss-grid { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
      .iss-item { background:${dark?'#15152a':'#f9fafb'}; border-radius:8px; padding:8px; }
      .iss-val  { font-size:17px; font-weight:700; color:${accent}; }
      .iss-key  { font-size:10px; color:${subText}; text-transform:uppercase; letter-spacing:.06em; }
      .iss-vis  { font-size:12px; color:${subText}; margin-top:2px; }

      /* Advice tile */
      .advice-text { font-size:15px; line-height:1.6; font-style:italic; }
      .advice-num  { font-size:11px; color:${subText}; margin-top:4px; }

      /* Quote tile */
      .quote-text { font-size:14px; line-height:1.6; font-style:italic; }
      .quote-author { font-size:12px; color:${accent}; margin-top:6px; font-weight:600; }
    </style>
    <div class="pg-grid">
      <div class="pg-tile" id="tile-dog">
        <div class="pg-label"><span class="icon">🐶</span> Random Dog</div>
        <div class="pg-body"><p class="pg-loading">Loading…</p></div>
        <button class="pg-btn" id="btn-dog">Refresh</button>
      </div>
      <div class="pg-tile" id="tile-xkcd">
        <div class="pg-label"><span class="icon">📖</span> Today's XKCD</div>
        <div class="pg-body"><p class="pg-loading">Loading…</p></div>
        <button class="pg-btn" id="btn-xkcd">Refresh</button>
      </div>
      <div class="pg-tile" id="tile-fact">
        <div class="pg-label"><span class="icon">🧠</span> Random Fact</div>
        <div class="pg-body"><p class="pg-loading">Loading…</p></div>
        <button class="pg-btn" id="btn-fact">Refresh</button>
      </div>
      <div class="pg-tile" id="tile-iss">
        <div class="pg-label"><span class="icon">🛸</span> ISS Location</div>
        <div class="pg-body"><p class="pg-loading">Loading…</p></div>
        <button class="pg-btn" id="btn-iss">Refresh</button>
      </div>
      <div class="pg-tile" id="tile-advice">
        <div class="pg-label"><span class="icon">💡</span> Something to Do</div>
        <div class="pg-body"><p class="pg-loading">Loading…</p></div>
        <button class="pg-btn" id="btn-advice">Refresh</button>
      </div>
      <div class="pg-tile" id="tile-quote">
        <div class="pg-label"><span class="icon">💬</span> Random Quote</div>
        <div class="pg-body"><p class="pg-loading">Loading…</p></div>
        <button class="pg-btn" id="btn-quote">Refresh</button>
      </div>
    </div>
  `;

  function body(id) {
    return ctx.mount.querySelector(`#${id} .pg-body`);
  }
  function loading(id) {
    body(id).innerHTML = `<p class="pg-loading">Loading…</p>`;
  }
  function err(id, msg) {
    body(id).innerHTML = `<p class="pg-error">⚠ ${msg}</p>`;
  }

  // --- DOG ---
  async function loadDog() {
    loading('tile-dog');
    const res = await ctx.data.http({ url: 'https://dog.ceo/api/breeds/image/random', cacheSeconds: 0 });
    if (res.status !== 200) { err('tile-dog', 'Could not load dog photo'); return; }
    const url = res.data?.message;
    if (!url) { err('tile-dog', 'No image in response'); return; }
    body('tile-dog').innerHTML = `<img class="dog-img" src="${ctx.image(url)}" alt="A good dog" />`;
  }

  // --- XKCD ---
  async function loadXkcd() {
    loading('tile-xkcd');
    const res = await ctx.data.http({ url: 'https://xkcd.com/info.0.json', cacheSeconds: 3600 });
    if (res.status !== 200) { err('tile-xkcd', 'Could not load XKCD'); return; }
    const d = res.data;
    body('tile-xkcd').innerHTML = `
      <div class="xkcd-wrap">
        <div class="xkcd-title">#${d.num}: ${d.safe_title}</div>
        <img class="xkcd-img" src="${ctx.image(d.img)}" alt="${d.safe_title}" />
        <div class="xkcd-alt">${d.alt}</div>
      </div>`;
  }

  // --- FACT ---
  async function loadFact() {
    loading('tile-fact');
    const res = await ctx.data.http({ url: 'https://uselessfacts.jsph.pl/api/v2/facts/random?language=en', cacheSeconds: 0 });
    if (res.status !== 200) { err('tile-fact', 'Could not load fact'); return; }
    const fact = res.data?.text;
    if (!fact) { err('tile-fact', 'No fact returned'); return; }
    body('tile-fact').innerHTML = `<p class="fact-text">${fact}</p>`;
  }

  // --- ISS ---
  async function loadIss() {
    loading('tile-iss');
    const res = await ctx.data.http({ url: 'https://api.wheretheiss.at/v1/satellites/25544', cacheSeconds: 0 });
    if (res.status !== 200) { err('tile-iss', 'Could not load ISS data'); return; }
    const d = res.data;
    const lat = parseFloat(d.latitude).toFixed(3);
    const lng = parseFloat(d.longitude).toFixed(3);
    const alt = parseFloat(d.altitude).toFixed(1);
    const vel = Math.round(parseFloat(d.velocity)).toLocaleString();
    const vis = d.visibility ?? '—';
    const ts = new Date(d.timestamp * 1000).toUTCString().replace(' GMT','') + ' UTC';
    body('tile-iss').innerHTML = `
      <div class="iss-grid">
        <div class="iss-item"><div class="iss-val">${lat}°</div><div class="iss-key">Latitude</div></div>
        <div class="iss-item"><div class="iss-val">${lng}°</div><div class="iss-key">Longitude</div></div>
        <div class="iss-item"><div class="iss-val">${alt} km</div><div class="iss-key">Altitude</div></div>
        <div class="iss-item"><div class="iss-val">${vel}</div><div class="iss-key">km/h</div></div>
      </div>
      <div class="iss-vis">☀ Visibility: <strong>${vis}</strong> · ${ts}</div>`;
  }

  // --- ADVICE (Something to Do) ---
  async function loadAdvice() {
    loading('tile-advice');
    const res = await ctx.data.http({ url: 'https://api.adviceslip.com/advice', cacheSeconds: 0 });
    if (res.status !== 200) { err('tile-advice', 'Could not load advice'); return; }
    const slip = res.data?.slip;
    if (!slip) { err('tile-advice', 'No advice returned'); return; }
    body('tile-advice').innerHTML = `
      <p class="advice-text">"${slip.advice}"</p>
      <p class="advice-num">Advice #${slip.id}</p>`;
  }

  // --- QUOTE ---
  async function loadQuote() {
    loading('tile-quote');
    const res = await ctx.data.http({ url: 'https://zenquotes.io/api/random', cacheSeconds: 0 });
    if (res.status !== 200) { err('tile-quote', 'Could not load quote'); return; }
    const item = Array.isArray(res.data) ? res.data[0] : res.data;
    if (!item?.q) { err('tile-quote', 'No quote returned'); return; }
    body('tile-quote').innerHTML = `
      <p class="quote-text">"${item.q}"</p>
      <p class="quote-author">— ${item.a || 'Unknown'}</p>`;
  }

  // Wire buttons
  ctx.mount.querySelector('#btn-dog').addEventListener('click', loadDog);
  ctx.mount.querySelector('#btn-xkcd').addEventListener('click', loadXkcd);
  ctx.mount.querySelector('#btn-fact').addEventListener('click', loadFact);
  ctx.mount.querySelector('#btn-iss').addEventListener('click', loadIss);
  ctx.mount.querySelector('#btn-advice').addEventListener('click', loadAdvice);
  ctx.mount.querySelector('#btn-quote').addEventListener('click', loadQuote);

  // Initial load — all in parallel
  await Promise.all([loadDog(), loadXkcd(), loadFact(), loadIss(), loadAdvice(), loadQuote()]);
}
