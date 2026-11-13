// SANDBOX_SRCDOC, part 2 of 5: ctx.scores — the leaderboard RPC with its short read cache,
// and the ready-made themed board ctx.scores.render() draws in the frame.
//
// The template literal below is emitted VERBATIM into the iframe: keep it byte-for-byte,
// and escape any backtick or `${` the emitted code itself needs.

export const BRIDGE_SCORES_SRC = `// ctx.scores — the world leaderboard of a mini-game (0174): ctx.scores.submit,
// ctx.scores.board, ctx.scores.top, ctx.scores.me and ctx.scores.render. The host names the
// game (the widget's lineage) and answers two methods, 'submit' and 'board'; the
// widget only ever hands over a number. top() and me() are two views of one
// board read, so calling both costs one round trip (a short reuse window), and a
// submit drops what was cached so the next read shows the new score.
function scoresRequest(method, params){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq; pending.set(reqId, { resolve, reject });
    parent.postMessage({ __nexow:true, type:'scores:request', reqId, method, params }, '*');
  });
}
const scoreBoards = new Map();
function scoresPeriod(o){ return (o && o.period === 'week') ? 'week' : 'all'; }
function scoresLimit(n){ n = Math.round(Number(n)); return Number.isFinite(n) ? Math.min(Math.max(n, 1), 50) : 10; }
function scoresBoard(opts){
  const period = scoresPeriod(opts), limit = scoresLimit(opts && opts.limit != null ? opts.limit : 10);
  const key = period + ':' + limit, hit = scoreBoards.get(key), now = Date.now();
  if (hit && now - hit.at < 1500) return hit.p;
  const p = scoresRequest('board', { period, limit }).catch((e) => { scoreBoards.delete(key); throw e; });
  scoreBoards.set(key, { at: now, p });
  return p;
}
function scoresSubmit(score){
  scoreBoards.clear();
  return scoresRequest('submit', { score }).then((r) => { scoreBoards.clear(); return r; });
}
const SCORE_TEXT = {
  en: { title:'Leaderboard', all:'All time', week:'This week', you:'You are #{rank} of {total}', unranked:'Play a game to get on the board', best:'Best', empty:'No scores yet. Be the first!', signedOut:'Sign in to join the world leaderboard', stale:'Offline: showing the last leaderboard', off:'Leaderboard unavailable right now', player:'Player' },
  es: { title:'Clasificación', all:'Siempre', week:'Esta semana', you:'Eres el n.º {rank} de {total}', unranked:'Juega una partida para entrar en la clasificación', best:'Récord', empty:'Aún no hay puntuaciones. ¡Sé el primero!', signedOut:'Inicia sesión para entrar en la clasificación mundial', stale:'Sin conexión: última clasificación cargada', off:'Clasificación no disponible ahora', player:'Jugador' }
};
function scoresLang(){ try { return String(navigator.language || 'en').toLowerCase().indexOf('es') === 0 ? 'es' : 'en'; } catch(e){ return 'en'; } }
function scoresEsc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]); }
// A ready-made board in the app's colours: tabs (all time / this week), the top
// N with avatar, name, @handle and score, then the viewer's own place. Returns
// { refresh, setPeriod, destroy }; call refresh() after a submit to redraw.
function scoresRender(el, opts){
  opts = opts || {};
  if (!el || typeof el.appendChild !== 'function') throw new Error('ctx.scores.render: pass an element');
  const lang = scoresLang(), T = Object.assign({}, SCORE_TEXT[lang], opts.labels || {});
  const nf = (() => { try { return new Intl.NumberFormat(lang); } catch(e){ return { format: String }; } })();
  const fmt = typeof opts.format === 'function' ? opts.format : (n) => nf.format(n);
  const limit = scoresLimit(opts.limit != null ? opts.limit : 10);
  let period = scoresPeriod(opts), alive = true, seq = 0;
  const box = document.createElement('div'); box.className = 'nx-scores';
  const style = document.createElement('style');
  function css(){
    const c = (currentTheme && currentTheme.colors) || {}, dark = !!(currentTheme && currentTheme.dark);
    const tx = c.text || (dark ? '#e5e5e5' : '#171717'), ac = c.accent || (dark ? '#3b82f6' : '#2563eb'), ln = c.grid || (dark ? '#262626' : '#e5e5e5');
    style.textContent = '.nx-scores{--nx-tx:' + tx + ';--nx-ac:' + ac + ';--nx-ln:' + ln + ';color:var(--nx-tx);font:15px/1.35 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-variant-numeric:tabular-nums;text-align:left;padding:12px;box-sizing:border-box}'
      + '.nx-scores .nx-h{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 8px}'
      + '.nx-scores .nx-t{font-size:12.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;opacity:.65;margin:0}'
      + '.nx-scores .nx-tabs{display:inline-flex;gap:2px;padding:2px;border-radius:999px;background:color-mix(in srgb,var(--nx-tx) 8%,transparent)}'
      + '.nx-scores .nx-tab{all:unset;cursor:pointer;font-size:12px;font-weight:700;padding:5px 10px;border-radius:999px;opacity:.7}'
      + '.nx-scores .nx-tab[aria-selected=true]{background:var(--nx-ac);color:#fff;opacity:1}'
      + '.nx-scores ol{list-style:none;margin:0;padding:0}'
      + '.nx-scores li{display:flex;align-items:center;gap:10px;min-height:38px;padding:3px 6px;border-radius:12px}'
      + '.nx-scores li.me{background:color-mix(in srgb,var(--nx-ac) 14%,transparent);color:var(--nx-ac)}'
      + '.nx-scores .nx-r{width:26px;text-align:right;font-weight:800;opacity:.6;flex:none}'
      + '.nx-scores .nx-a{position:relative;width:28px;height:28px;border-radius:50%;flex:none;display:grid;place-items:center;font-size:11px;font-weight:800;color:#fff;background:var(--nx-ac);overflow:hidden}'
      + '.nx-scores .nx-a img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}'
      + '.nx-scores .nx-n{flex:1;min-width:0;display:flex;flex-direction:column;line-height:1.15}'
      + '.nx-scores .nx-n b,.nx-scores .nx-n small{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
      + '.nx-scores .nx-n b{font-size:14.5px;font-weight:700}'
      + '.nx-scores .nx-n small{font-size:12px;opacity:.6}'
      + '.nx-scores .nx-s{font-weight:800;font-size:15px}'
      + '.nx-scores .nx-me{margin-top:8px;padding:9px 12px;border-radius:12px;border:1px solid var(--nx-ln);font-size:13.5px;font-weight:600;display:flex;justify-content:space-between;gap:8px}'
      + '.nx-scores .nx-note{font-size:13px;opacity:.65;padding:6px 2px;margin:0}';
  }
  css();
  const onTheme = () => css();
  themeCbs.push(onTheme);
  el.appendChild(style); el.appendChild(box);
  function initials(n){ const p = String(n || '?').trim().split(/\\s+/); return ((p[0] || '?')[0] + (p[1] ? p[1][0] : '')).toUpperCase(); }
  function row(e){
    return '<li class="' + (e.me ? 'me' : '') + '"><span class="nx-r">' + scoresEsc(nf.format(e.rank)) + '</span>'
      + '<span class="nx-a">' + scoresEsc(initials(e.name)) + (e.avatar ? '<img alt="" src="' + scoresEsc(e.avatar) + '">' : '') + '</span>'
      + '<span class="nx-n"><b>' + scoresEsc(e.name || T.player) + '</b>' + (e.handle ? '<small>@' + scoresEsc(e.handle) + '</small>' : '') + '</span>'
      + '<span class="nx-s">' + scoresEsc(fmt(e.score)) + '</span></li>';
  }
  function draw(b){
    const head = '<div class="nx-h"><p class="nx-t">' + scoresEsc(opts.title || T.title) + '</p>' + (opts.tabs === false ? '' : '<div class="nx-tabs" role="tablist"><button class="nx-tab" role="tab" data-p="all" aria-selected="' + (period === 'all') + '">' + scoresEsc(T.all) + '</button><button class="nx-tab" role="tab" data-p="week" aria-selected="' + (period === 'week') + '">' + scoresEsc(T.week) + '</button></div>') + '</div>';
    if (!b || b.available === false){ box.innerHTML = head + '<p class="nx-note">' + scoresEsc(T.off) + '</p>'; return; }
    let html = head;
    if (b.stale) html += '<p class="nx-note">' + scoresEsc(T.stale) + '</p>';
    html += b.top && b.top.length ? '<ol>' + b.top.map(row).join('') + '</ol>' : '<p class="nx-note">' + scoresEsc(T.empty) + '</p>';
    const me = b.me;
    if (!me) html += '<div class="nx-me">' + scoresEsc(T.signedOut) + '</div>';
    else if (me.rank == null) html += '<div class="nx-me">' + scoresEsc(T.unranked) + '</div>';
    else html += '<div class="nx-me"><span>' + scoresEsc(T.you.replace('{rank}', nf.format(me.rank)).replace('{total}', nf.format(me.total))) + '</span><span>' + scoresEsc(T.best) + ' <b>' + scoresEsc(fmt(me.best)) + '</b></span></div>';
    box.innerHTML = html;
    // A blocked or broken avatar falls back to the initials under it.
    box.querySelectorAll('.nx-a img').forEach((img) => img.addEventListener('error', () => img.remove()));
  }
  box.addEventListener('click', (ev) => {
    const t = ev.target && ev.target.closest ? ev.target.closest('[data-p]') : null;
    if (t) handle.setPeriod(t.getAttribute('data-p'));
  });
  function refresh(){
    if (!alive) return Promise.resolve(null);
    const mine = ++seq;
    return scoresBoard({ period, limit }).then(
      (b) => { if (alive && mine === seq) draw(b); return b; },
      () => { if (alive && mine === seq) draw(null); return null; }
    );
  }
  const handle = {
    refresh,
    setPeriod(p){ period = p === 'week' ? 'week' : 'all'; return refresh(); },
    destroy(){
      if (!alive) return;
      alive = false;
      const i = themeCbs.indexOf(onTheme); if (i >= 0) themeCbs.splice(i, 1);
      const j = cleanups.indexOf(handle.destroy); if (j >= 0) cleanups.splice(j, 1);
      try { style.remove(); box.remove(); } catch(e){}
    }
  };
  cleanups.push(handle.destroy);
  refresh();
  return handle;
}
const scores = {
  submit: (score) => scoresSubmit(score),
  board: (opts) => scoresBoard(opts || {}),
  top: (limit, opts) => {
    if (limit && typeof limit === 'object'){ opts = limit; limit = limit.limit; }
    return scoresBoard(Object.assign({}, opts || {}, { limit: limit != null ? limit : 10 })).then((b) => (b && Array.isArray(b.top)) ? b.top : []);
  },
  me: (opts) => scoresBoard(opts || {}).then((b) => (b && b.me) ? b.me : null),
  render: (el, opts) => scoresRender(el, opts)
};
`
