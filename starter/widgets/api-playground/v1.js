export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── Styles ── */
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: transparent; }

    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
      gap: 14px;
      padding: 14px;
      height: 100%;
      overflow-y: auto;
    }

    .tile {
      background: ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)'};
      border: 1px solid ${dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)'};
      border-radius: 14px;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-height: 220px;
      position: relative;
      overflow: hidden;
    }

    .tile-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .tile-label {
      font-size: 10px;
      font-weight: 700;
      letter-spacing: .08em;
      text-transform: uppercase;
      color: ${colors.accent};
      opacity: 0.85;
    }

    .refresh-btn {
      background: none;
      border: 1px solid ${dark ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.15)'};
      border-radius: 50%;
      width: 28px; height: 28px;
      cursor: pointer;
      color: ${colors.text};
      display: flex; align-items: center; justify-content: center;
      font-size: 14px;
      flex-shrink: 0;
      transition: transform .3s ease, opacity .2s;
      opacity: 0.65;
    }
    .refresh-btn:hover { opacity: 1; }
    .refresh-btn.spinning { animation: spin .55s linear; }
    @keyframes spin { to { transform: rotate(360deg); } }

    .tile-body {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 8px;
    }

    .tile-text {
      font-size: 14px;
      line-height: 1.55;
      color: ${colors.text};
      text-align: center;
    }

    .tile-sub {
      font-size: 11px;
      color: ${colors.text};
      opacity: 0.5;
      text-align: center;
    }

    .tile-img {
      max-width: 100%;
      max-height: 160px;
      border-radius: 8px;
      object-fit: cover;
    }

    .xkcd-img {
      max-height: 150px;
      max-width: 100%;
      border-radius: 6px;
    }

    .iss-coords {
      font-size: 22px;
      font-weight: 700;
      color: ${colors.text};
      text-align: center;
      line-height: 1.3;
      font-variant-numeric: tabular-nums;
    }

    .iss-detail {
      display: flex;
      gap: 12px;
      justify-content: center;
      flex-wrap: wrap;
    }

    .iss-chip {
      font-size: 11px;
      background: ${dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.07)'};
      border-radius: 20px;
      padding: 3px 10px;
      color: ${colors.text};
      opacity: 0.8;
    }

    .quote-mark {
      font-size: 48px;
      line-height: .7;
      color: ${colors.accent};
      opacity: 0.35;
      font-family: Georgia, serif;
      align-self: flex-start;
    }

    .loading-dot {
      display: inline-block;
      width: 8px; height: 8px;
      border-radius: 50%;
      background: ${colors.accent};
      animation: pulse 1s ease-in-out infinite;
    }
    .loading-dot:nth-child(2) { animation-delay: .2s; }
    .loading-dot:nth-child(3) { animation-delay: .4s; }
    @keyframes pulse { 0%,100%{opacity:.2} 50%{opacity:1} }

    .dots-row { display: flex; gap: 6px; align-items: center; justify-content: center; }

    .advice-icon { font-size: 36px; line-height: 1; }

    .xkcd-title {
      font-size: 12px;
      font-weight: 600;
      color: ${colors.text};
      opacity: 0.7;
      text-align: center;
    }
  `;
  document.head.appendChild(style);

  /* ── Layout ── */
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `background:${colors.background};overflow:hidden;`;
  const grid = document.createElement('div');
  grid.className = 'grid';
  ctx.mount.appendChild(grid);

  /* ── Helper ── */
  function loading(body) {
    body.innerHTML = '<div class="dots-row"><span class="loading-dot"></span><span class="loading-dot"></span><span class="loading-dot"></span></div>';
  }

  function spinBtn(btn, on) {
    if (on) btn.classList.add('spinning');
    else { btn.classList.remove('spinning'); void btn.offsetWidth; }
  }

  function makeTile(label, emoji) {
    const tile = document.createElement('div');
    tile.className = 'tile';

    const header = document.createElement('div');
    header.className = 'tile-header';

    const lbl = document.createElement('span');
    lbl.className = 'tile-label';
    lbl.textContent = `${emoji}  ${label}`;

    const btn = document.createElement('button');
    btn.className = 'refresh-btn';
    btn.title = 'Refresh';
    btn.textContent = '↻';

    header.appendChild(lbl);
    header.appendChild(btn);

    const body = document.createElement('div');
    body.className = 'tile-body';

    tile.appendChild(header);
    tile.appendChild(body);
    grid.appendChild(tile);

    return { tile, body, btn };
  }

  /* ══════════════════════════════════════
     1. DOG PHOTO
  ══════════════════════════════════════ */
  {
    const { body, btn } = makeTile('Random Dog', '🐶');

    async function fetchDog() {
      spinBtn(btn, true);
      loading(body);
      const r = await ctx.data.http({ url: 'https://dog.ceo/api/breeds/image/random', cacheSeconds: 0 });
      spinBtn(btn, false);
      if (r.status !== 200 || !r.data?.message) {
        body.innerHTML = `<span class="tile-text" style="color:${ctx.theme.colors.down}">Failed to load 😔</span>`;
        return;
      }
      const url = r.data.message;
      // extract breed from URL path
      const parts = url.split('/breeds/')[1]?.split('/') || [];
      const breed = parts[0]?.replace(/-/g, ' ') || 'dog';
      body.innerHTML = '';
      const img = document.createElement('img');
      img.className = 'tile-img';
      img.src = ctx.image(url);
      img.alt = breed;
      const sub = document.createElement('div');
      sub.className = 'tile-sub';
      sub.textContent = breed.replace(/\b\w/g, c => c.toUpperCase());
      body.appendChild(img);
      body.appendChild(sub);
    }

    btn.addEventListener('click', fetchDog);
    fetchDog();
  }

  /* ══════════════════════════════════════
     2. TODAY'S XKCD
  ══════════════════════════════════════ */
  {
    const { body, btn } = makeTile("Today's XKCD", '🎨');

    async function fetchXkcd() {
      spinBtn(btn, true);
      loading(body);
      const r = await ctx.data.http({ url: 'https://xkcd.com/info.0.json', cacheSeconds: 3600 });
      spinBtn(btn, false);
      if (r.status !== 200 || !r.data?.img) {
        body.innerHTML = `<span class="tile-text" style="color:${ctx.theme.colors.down}">Failed to load 😔</span>`;
        return;
      }
      const d = r.data;
      body.innerHTML = '';
      const img = document.createElement('img');
      img.className = 'xkcd-img';
      img.src = ctx.image(d.img);
      img.alt = d.alt;
      img.title = d.alt;
      const title = document.createElement('div');
      title.className = 'xkcd-title';
      title.textContent = `#${d.num} — ${d.title}`;
      const sub = document.createElement('div');
      sub.className = 'tile-sub';
      sub.textContent = `${d.month}/${d.day}/${d.year}`;
      body.appendChild(img);
      body.appendChild(title);
      body.appendChild(sub);
    }

    btn.addEventListener('click', fetchXkcd);
    fetchXkcd();
  }

  /* ══════════════════════════════════════
     3. RANDOM FACT
  ══════════════════════════════════════ */
  {
    const { body, btn } = makeTile('Random Fact', '🧠');

    async function fetchFact() {
      spinBtn(btn, true);
      loading(body);
      const r = await ctx.data.http({ url: 'https://uselessfacts.jsph.pl/api/v2/facts/random?language=en', cacheSeconds: 0 });
      spinBtn(btn, false);
      if (r.status !== 200 || !r.data?.text) {
        body.innerHTML = `<span class="tile-text" style="color:${ctx.theme.colors.down}">Failed to load 😔</span>`;
        return;
      }
      body.innerHTML = '';
      const txt = document.createElement('div');
      txt.className = 'tile-text';
      txt.textContent = r.data.text;
      body.appendChild(txt);
    }

    btn.addEventListener('click', fetchFact);
    fetchFact();
  }

  /* ══════════════════════════════════════
     4. ISS LOCATION
  ══════════════════════════════════════ */
  {
    const { body, btn } = makeTile('ISS Right Now', '🛸');
    let issInterval = null;

    async function fetchISS() {
      spinBtn(btn, true);
      loading(body);
      const r = await ctx.data.http({ url: 'https://api.wheretheiss.at/v1/satellites/25544', cacheSeconds: 0 });
      spinBtn(btn, false);
      if (r.status !== 200 || r.data?.latitude == null) {
        body.innerHTML = `<span class="tile-text" style="color:${ctx.theme.colors.down}">Failed to load 😔</span>`;
        return;
      }
      const d = r.data;
      const lat = d.latitude.toFixed(3);
      const lon = d.longitude.toFixed(3);
      const latDir = d.latitude >= 0 ? 'N' : 'S';
      const lonDir = d.longitude >= 0 ? 'E' : 'W';
      body.innerHTML = '';

      const coords = document.createElement('div');
      coords.className = 'iss-coords';
      coords.textContent = `${Math.abs(lat)}° ${latDir}`;
      const coords2 = document.createElement('div');
      coords2.className = 'iss-coords';
      coords2.style.fontSize = '18px';
      coords2.textContent = `${Math.abs(lon)}° ${lonDir}`;

      const detail = document.createElement('div');
      detail.className = 'iss-detail';
      [
        [`${Math.round(d.altitude)} km`, 'Alt'],
        [`${Math.round(d.velocity)} km/h`, 'Speed'],
        [d.visibility, 'Light'],
      ].forEach(([val, label]) => {
        const chip = document.createElement('div');
        chip.className = 'iss-chip';
        chip.textContent = `${label}: ${val}`;
        detail.appendChild(chip);
      });

      const ts = document.createElement('div');
      ts.className = 'tile-sub';
      ts.textContent = `Updated ${new Date().toLocaleTimeString()}`;

      body.appendChild(coords);
      body.appendChild(coords2);
      body.appendChild(detail);
      body.appendChild(ts);
    }

    // auto-refresh ISS every 10s
    issInterval = setInterval(fetchISS, 10000);
    ctx.onCleanup(() => clearInterval(issInterval));
    btn.addEventListener('click', fetchISS);
    fetchISS();
  }

  /* ══════════════════════════════════════
     5. ADVICE (boredom buster)
  ══════════════════════════════════════ */
  {
    const { body, btn } = makeTile('Advice of the Moment', '💡');

    async function fetchAdvice() {
      spinBtn(btn, true);
      loading(body);
      const r = await ctx.data.http({ url: 'https://api.adviceslip.com/advice', cacheSeconds: 0 });
      spinBtn(btn, false);
      if (r.status !== 200 || !r.data?.slip?.advice) {
        body.innerHTML = `<span class="tile-text" style="color:${ctx.theme.colors.down}">Failed to load 😔</span>`;
        return;
      }
      body.innerHTML = '';
      const icon = document.createElement('div');
      icon.className = 'advice-icon';
      icon.textContent = '💡';
      const txt = document.createElement('div');
      txt.className = 'tile-text';
      txt.textContent = `"${r.data.slip.advice}"`;
      const sub = document.createElement('div');
      sub.className = 'tile-sub';
      sub.textContent = `Advice #${r.data.slip.id}`;
      body.appendChild(icon);
      body.appendChild(txt);
      body.appendChild(sub);
    }

    btn.addEventListener('click', fetchAdvice);
    fetchAdvice();
  }

  /* ══════════════════════════════════════
     6. RANDOM QUOTE
  ══════════════════════════════════════ */
  {
    const { body, btn } = makeTile('Random Quote', '✨');

    async function fetchQuote() {
      spinBtn(btn, true);
      loading(body);
      const r = await ctx.data.http({ url: 'https://zenquotes.io/api/random', cacheSeconds: 0 });
      spinBtn(btn, false);
      if (r.status !== 200 || !Array.isArray(r.data) || !r.data[0]?.q) {
        body.innerHTML = `<span class="tile-text" style="color:${ctx.theme.colors.down}">Failed to load 😔</span>`;
        return;
      }
      const { q, a } = r.data[0];
      body.innerHTML = '';
      const qmark = document.createElement('div');
      qmark.className = 'quote-mark';
      qmark.textContent = '"';
      const txt = document.createElement('div');
      txt.className = 'tile-text';
      txt.style.fontStyle = 'italic';
      txt.textContent = q;
      const author = document.createElement('div');
      author.className = 'tile-sub';
      author.textContent = `— ${a}`;
      body.appendChild(qmark);
      body.appendChild(txt);
      body.appendChild(author);
    }

    btn.addEventListener('click', fetchQuote);
    fetchQuote();
  }
}
