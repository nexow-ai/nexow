// Live Wikipedia edit bubbles: polls MediaWiki recentchanges (EventStreams SSE can't be read from the sandbox). Click a bubble for details, pause, edits/min, backoff reconnect.
const WIKIS = ['en', 'de', 'fr', 'es', 'ja', 'ru', 'it', 'zh', 'pt', 'ar'];
const HOSTS = Object.fromEntries(WIKIS.map(l => [l, l + '.wikipedia.org']));
HOSTS.wikidata = 'www.wikidata.org'; HOSTS.commons = 'commons.wikimedia.org';
const KEYS = Object.keys(HOSTS);
const MAX = 90, POLL = 4000, MAXBACK = 60000;

export async function render(ctx) {
  const c = ctx.theme.colors;
  ctx.mount.innerHTML = '';
  const root = document.createElement('div');
  root.style.cssText = `position:relative;width:100%;height:100%;min-height:260px;overflow:hidden;background:${c.background};color:${c.text};font:12px system-ui`;
  const cv = document.createElement('canvas');
  cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;cursor:pointer';
  const bar = document.createElement('div');
  bar.style.cssText = 'position:absolute;left:8px;right:8px;top:6px;display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;pointer-events:none';
  bar.innerHTML = KEYS.map((k, i) => `<span style="color:${hue(i)}">● ${k}</span>`).join('');
  const rate = document.createElement('b');
  rate.style.cssText = 'margin-left:auto;font-size:13px';
  const btn = document.createElement('button');
  btn.style.cssText = `pointer-events:auto;min-height:44px;min-width:70px;padding:0 12px;font-size:14px;border-radius:8px;border:1px solid ${c.grid};background:${c.background};color:${c.text};cursor:pointer`;
  btn.textContent = 'Pause';
  bar.append(rate, btn);
  const info = document.createElement('div');
  info.style.cssText = `position:absolute;left:8px;right:8px;bottom:28px;display:none;padding:8px 10px;border-radius:8px;background:${c.background};border:1px solid ${c.grid};box-shadow:0 2px 8px #0005`;
  const status = document.createElement('div');
  status.style.cssText = 'position:absolute;left:8px;right:8px;bottom:6px;opacity:.85';
  status.textContent = 'Loading edits…';
  root.append(cv, bar, info, status); ctx.mount.appendChild(root);
  const g = cv.getContext('2d');
  let W = 0, H = 0, dpr = 1;
  const fit = () => { dpr = devicePixelRatio || 1; W = root.clientWidth; H = root.clientHeight; cv.width = W * dpr; cv.height = H * dpr; };
  fit();
  const ro = new ResizeObserver(fit); ro.observe(root);

  const bubbles = [], queue = [], seen = new Set(), stamps = [];
  let total = 0, lastOk = 0, err = '', timer = 0, raf = 0, drip = 0, first = true;
  let paused = !!ctx.state.userPaused, fails = 0, nextAt = 0, polling = false, sel = null;
  const setPaused = p => { paused = p; ctx.setState({ userPaused: p }); btn.textContent = p ? 'Resume' : 'Pause'; btn.setAttribute('aria-pressed', p); };
  setPaused(paused);
  btn.onclick = () => setPaused(!paused);

  const esc = s => String(s ?? '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
  function add(e) {
    if (bubbles.length >= MAX) bubbles.shift();
    const d = Math.abs(e.newlen - (e.oldlen ?? 0));
    bubbles.push({ x: 20 + Math.random() * Math.max(1, W - 40), y: H + 20, r: 5 + Math.min(40, Math.sqrt(d) * 1.6),
      vy: 0.4 + Math.random() * 0.6, ph: Math.random() * 6, col: hue(KEYS.indexOf(e.wiki)), life: 0, neg: e.newlen < (e.oldlen ?? 0), t: e.title, user: e.user, wiki: e.wiki, d: e.newlen - (e.oldlen ?? 0) });
    total++; stamps.push(Date.now());
  }
  cv.addEventListener('click', ev => {
    const rc = cv.getBoundingClientRect(), x = ev.clientX - rc.left, y = ev.clientY - rc.top;
    let best = null, bd = 1e9;
    for (const b of bubbles) { const dd = Math.hypot(b.x - x, b.y - y); if (dd <= b.r + 8 && dd < bd) { best = b; bd = dd; } }
    if (!best) { sel = null; info.style.display = 'none'; return; }
    sel = best;
    const url = `https://${HOSTS[best.wiki]}/wiki/${encodeURIComponent(best.t.replace(/ /g, '_'))}`;
    info.style.display = 'block';
    info.innerHTML = `<div><b>${esc(best.t)}</b> <span style="opacity:.7">(${esc(best.wiki)})</span></div><div>Editor: ${esc(best.user || 'unknown')} · ${best.d > 0 ? '+' : ''}${best.d} bytes</div><div style="opacity:.7;word-break:break-all">${esc(url)}</div>`;
  });

  async function poll() {
    if (polling || ctx.paused || paused) return;
    polling = true;
    const rs = await Promise.allSettled(KEYS.map(k => ctx.data.http({ url: `https://${HOSTS[k]}/w/api.php?action=query&list=recentchanges&rcprop=title|ids|sizes|timestamp|user&rclimit=${first ? 5 : 15}&rctype=edit|new&format=json&origin=*`, cacheSeconds: 1 })
      .then(r => { if (r.status >= 400) throw new Error('HTTP ' + r.status); return { k, rows: r.data?.query?.recentchanges || [] }; })));
    let ok = 0;
    for (const r of rs) {
      if (r.status !== 'fulfilled') { err = String(r.reason?.message || r.reason); continue; }
      ok++;
      for (const e of r.value.rows) {
        const id = r.value.k + e.rcid;
        if (seen.has(id)) continue;
        seen.add(id);
        if (queue.length < 200) queue.push({ ...e, wiki: r.value.k });
      }
    }
    if (seen.size > 4000) { const a = [...seen].slice(-1500); seen.clear(); a.forEach(x => seen.add(x)); }
    first = false; polling = false;
    if (ok > KEYS.length / 3) { lastOk = Date.now(); err = ''; fails = 0; nextAt = 0; }
    else { fails++; nextAt = Date.now() + Math.min(MAXBACK, POLL * 2 ** fails); }
  }
  function tick() {
    if (!ctx.paused && !paused && Date.now() >= nextAt) poll();
  }
  function loop() {
    if (!ctx.paused && !document.hidden) {
      if (!paused) {
        drip += 1;
        const n = Math.max(1, Math.ceil(queue.length / 60));
        if (drip % 4 === 0) for (let i = 0; i < n && queue.length; i++) add(queue.shift());
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      for (let i = bubbles.length - 1; i >= 0; i--) {
        const b = bubbles[i];
        if (!paused) { b.y -= b.vy; b.life += 1; b.x += Math.sin(b.life / 40 + b.ph) * 0.3; }
        if (b.y < -b.r) { if (sel === b) { sel = null; } bubbles.splice(i, 1); continue; }
        const a = Math.max(0, Math.min(1, b.y / (H * 0.8)));
        g.globalAlpha = Math.min(1, b.life / 15) * Math.min(0.85, a);
        g.fillStyle = b.col; g.beginPath(); g.arc(b.x, b.y, b.r, 0, 7); g.fill();
        g.lineWidth = b === sel ? 3 : 1.5; g.strokeStyle = b.neg ? c.down : c.up; g.stroke();
        if (b.r > 22) { g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = '10px system-ui'; g.fillText(b.t.slice(0, 14), b.x, b.y + 3); }
      }
      g.globalAlpha = 1;
      const now = Date.now();
      while (stamps.length && now - stamps[0] > 60000) stamps.shift();
      rate.textContent = `${stamps.length} edits/min`;
      const age = lastOk ? Math.round((now - lastOk) / 1000) : null;
      let s;
      if (fails > 0) s = `⚠ Connection lost${err ? ' (' + err + ')' : ''} — reconnecting in ${Math.max(0, Math.ceil((nextAt - now) / 1000))}s (attempt ${fails})`;
      else s = `${paused ? '⏸ Paused · ' : ''}${total} edits · ${bubbles.length}/${MAX} bubbles · updated ${age ?? '–'}s ago · size = bytes, red ring = removal`;
      status.textContent = s;
    }
    raf = requestAnimationFrame(loop);
  }
  const start = () => { clearInterval(timer); tick(); timer = setInterval(tick, 1000 * 1 > 0 ? POLL : POLL); };
  ctx.onPause(() => clearInterval(timer));
  ctx.onResume(start);
  ctx.onCleanup(() => { clearInterval(timer); cancelAnimationFrame(raf); ro.disconnect(); });
  raf = requestAnimationFrame(loop);
  start();
}
function hue(i) { return `hsl(${Math.round(i * 360 / 12)},70%,55%)`; }
