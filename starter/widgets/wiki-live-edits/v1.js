// Live Wikipedia edit bubbles: polls MediaWiki recentchanges (EventStreams SSE can't be read from the sandbox).
const WIKIS = ['en', 'de', 'fr', 'es', 'ja', 'ru', 'it', 'zh', 'pt', 'ar'];
const HOSTS = Object.fromEntries(WIKIS.map(l => [l, l + '.wikipedia.org']));
HOSTS.wikidata = 'www.wikidata.org'; HOSTS.commons = 'commons.wikimedia.org';
const KEYS = Object.keys(HOSTS);
const MAX = 90, POLL = 4000;

export async function render(ctx) {
  const c = ctx.theme.colors;
  ctx.mount.innerHTML = '';
  const root = document.createElement('div');
  root.style.cssText = `position:relative;width:100%;height:100%;min-height:240px;overflow:hidden;background:${c.background};color:${c.text};font:12px system-ui`;
  const cv = document.createElement('canvas');
  cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
  const bar = document.createElement('div');
  bar.style.cssText = 'position:absolute;left:8px;right:8px;top:6px;display:flex;flex-wrap:wrap;gap:4px 10px;pointer-events:none';
  const status = document.createElement('div');
  status.style.cssText = 'position:absolute;left:8px;right:8px;bottom:6px;opacity:.8';
  status.textContent = 'Loading edits…';
  bar.innerHTML = KEYS.map((k, i) => `<span style="color:${hue(i)}">● ${k}</span>`).join('');
  root.append(cv, bar, status); ctx.mount.appendChild(root);
  const g = cv.getContext('2d');
  let W = 0, H = 0, dpr = 1;
  const fit = () => { dpr = devicePixelRatio || 1; W = root.clientWidth; H = root.clientHeight; cv.width = W * dpr; cv.height = H * dpr; };
  fit();
  const ro = new ResizeObserver(fit); ro.observe(root);

  const bubbles = [], queue = [], seen = new Set();
  let total = 0, lastOk = 0, err = '', timer = 0, raf = 0, drip = 0, first = true;

  function add(e) {
    if (bubbles.length >= MAX) bubbles.shift();
    const d = Math.abs(e.newlen - (e.oldlen ?? 0));
    bubbles.push({ x: 20 + Math.random() * Math.max(1, W - 40), y: H + 20, r: 5 + Math.min(40, Math.sqrt(d) * 1.6),
      vy: 0.4 + Math.random() * 0.6, ph: Math.random() * 6, col: hue(KEYS.indexOf(e.wiki)), life: 0, neg: e.newlen < (e.oldlen ?? 0), t: e.title });
    total++;
  }
  async function poll() {
    if (ctx.paused) return;
    const rs = await Promise.allSettled(KEYS.map(k => ctx.data.http({ url: `https://${HOSTS[k]}/w/api.php?action=query&list=recentchanges&rcprop=title|ids|sizes|timestamp&rclimit=${first ? 5 : 15}&rctype=edit|new&format=json&origin=*`, cacheSeconds: 1 })
      .then(r => ({ k, rows: r.data?.query?.recentchanges || [] }))));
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
    first = false;
    if (ok) { lastOk = Date.now(); err = ''; }
  }
  function loop() {
    if (!ctx.paused && !document.hidden) {
      drip += 1;
      const rate = Math.max(1, Math.ceil(queue.length / 60));
      if (drip % 4 === 0) for (let i = 0; i < rate && queue.length; i++) add(queue.shift());
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      for (let i = bubbles.length - 1; i >= 0; i--) {
        const b = bubbles[i];
        b.y -= b.vy; b.life += 1; b.x += Math.sin(b.life / 40 + b.ph) * 0.3;
        if (b.y < -b.r) { bubbles.splice(i, 1); continue; }
        const a = Math.max(0, Math.min(1, b.y / (H * 0.8)));
        g.globalAlpha = Math.min(1, b.life / 15) * Math.min(0.85, a);
        g.fillStyle = b.col; g.beginPath(); g.arc(b.x, b.y, b.r, 0, 7); g.fill();
        g.lineWidth = 1.5; g.strokeStyle = b.neg ? c.down : c.up; g.stroke();
        if (b.r > 22) { g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = '10px system-ui'; g.fillText(b.t.slice(0, 14), b.x, b.y + 3); }
      }
      g.globalAlpha = 1;
      const age = lastOk ? Math.round((Date.now() - lastOk) / 1000) : null;
      status.textContent = err && !lastOk ? 'Error: ' + err : `${total} edits · ${bubbles.length}/${MAX} bubbles · updated ${age ?? '–'}s ago${err ? ' · retrying' : ''} · size = bytes changed, red ring = removal`;
    }
    raf = requestAnimationFrame(loop);
  }
  const start = () => { clearInterval(timer); poll(); timer = setInterval(poll, POLL); };
  ctx.onPause(() => clearInterval(timer));
  ctx.onResume(start);
  ctx.onCleanup(() => { clearInterval(timer); cancelAnimationFrame(raf); ro.disconnect(); });
  raf = requestAnimationFrame(loop);
  start();
}
function hue(i) { return `hsl(${Math.round(i * 360 / 12)},70%,55%)`; }
