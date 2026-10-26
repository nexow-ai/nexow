// nexow:mobile-ready
// Memory Match — flip emoji cards to find the pairs. Three board sizes (3×4, 4×4, 5×6),
// four emoji decks, a clock that starts on the first flip, moves, combos, 1–3 stars.
// Storage: ctx.store 'best:<size>' (best time / fewest moves / games per size),
// 'hist' (one bounded array of the last 30 games). ctx.state: size, deck, game in progress.
// Leaderboard (fastest time per size) via ctx.usage, only when the widget is published.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'mm'
  root.innerHTML = ''

  const NUM = new Intl.NumberFormat('en-US')
  const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const n = (v) => NUM.format(Math.round(v || 0))
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const FLIP = reduced ? 0 : 420
  const MISS_HOLD = 760

  const SIZES = {
    easy: { cols: 3, rows: 4, label: 'Easy', dims: '3×4' },
    medium: { cols: 4, rows: 4, label: 'Medium', dims: '4×4' },
    hard: { cols: 5, rows: 6, label: 'Hard', dims: '5×6' }
  }
  const SIZE_IDS = Object.keys(SIZES)
  const DECKS = {
    animals: { name: 'Animals', e: ['🦊', '🐼', '🐸', '🐙', '🦁', '🐨', '🐯', '🐵', '🦄', '🐧', '🐢', '🦋', '🐳', '🦉', '🐝'] },
    food: { name: 'Snacks', e: ['🍓', '🍕', '🍩', '🥑', '🍔', '🌮', '🍉', '🍒', '🧁', '🍋', '🥨', '🍪', '🍇', '🥐', '🍿'] },
    space: { name: 'Space', e: ['🚀', '🪐', '🌙', '⭐', '☄️', '🛸', '👽', '🌍', '🌞', '🔭', '🛰️', '🌈', '⚡', '🌋', '❄️'] },
    sports: { name: 'Sports', e: ['⚽', '🏀', '🏈', '⚾', '🎾', '🏐', '🏓', '🎳', '⛳', '🥊', '🏆', '🛹', '🎯', '🏄', '🚴'] }
  }
  const DECK_IDS = Object.keys(DECKS)
  const pairsOf = (s) => (SIZES[s].cols * SIZES[s].rows) / 2

  const svg = (inner, size = 20, extra = '') => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${inner}</svg>`
  const IC = {
    clock: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2"/><path d="M10 2h4"/>',
    tap: '<path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V10"/><path d="M12 9.5a1.5 1.5 0 0 1 3 0V11"/><path d="M15 10.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-.5a6 6 0 0 1-4.6-2.2L4.5 16a1.6 1.6 0 0 1 2.4-2.1L9 15.5"/>',
    pairs: '<rect x="3" y="5" width="10" height="14" rx="2"/><path d="M15 7.5l3.4.9a2 2 0 0 1 1.4 2.4l-2.3 8.6a2 2 0 0 1-2.4 1.4L13 20.3"/>',
    redo: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/>',
    crown: '<path d="M3 7l4 4 5-6 5 6 4-4-2 11H5z"/>',
    trophy: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>'
  }
  const STAR = '<path d="M12 2.8l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 16.8l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>'
  const stars = (k, size = 16) => [1, 2, 3].map((i) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" class="st${i <= k ? ' on' : ''}" aria-hidden="true">${STAR}</svg>`).join('')
  const starsFor = (moves, pairs) => (moves <= Math.ceil(pairs * 1.5) ? 3 : moves <= Math.ceil(pairs * 2.2) ? 2 : 1)
  const fmt = (ms, tenths) => {
    const t = Math.max(0, ms || 0)
    const m = Math.floor(t / 60000); const s = Math.floor((t % 60000) / 1000)
    return `${m}:${String(s).padStart(2, '0')}${tenths ? '.' + Math.floor((t % 1000) / 100) : ''}`
  }
  function shuffle(a) {
    const r = new Uint32Array(a.length)
    try { crypto.getRandomValues(r) } catch { for (let i = 0; i < r.length; i++) r[i] = Math.floor(Math.random() * 2 ** 32) }
    for (let i = a.length - 1; i > 0; i--) { const j = r[i] % (i + 1); [a[i], a[j]] = [a[j], a[i]] }
    return a
  }

  // ── Timers & one rAF loop (particles + confetti), idle otherwise ─────────
  let alive = true
  const timers = new Map()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn() }, ms); timers.set(t, fn); return t }
  function flushTimers() { const fns = [...timers.values()]; for (const t of timers.keys()) clearTimeout(t); timers.clear(); fns.forEach((f) => { try { f() } catch {} }) }
  let fx = null // { cv, g, W, H, parts: [] }
  let raf = 0
  function loop() {
    drawFx()
    raf = fx && fx.parts.length && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  const kick = () => { if (!raf && !ctx.paused) raf = requestAnimationFrame(loop) }

  // ── Styles ───────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.mm{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important}
#root.mm *{overflow-wrap:normal}
#root.mm svg,#root.mm canvas{max-height:none!important;max-width:none!important}
#mm-app{--c1:#22d3ee;--c2:#0891b2;--c3:#0e7490;--sun:#fbbf24;--sun2:#f59e0b;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;overflow:clip;color:var(--tx);background:var(--page);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#mm-app.light{--page:color-mix(in srgb,var(--tbg) 88%,#cffafe);--card:var(--tbg);--line:transparent;--shadow:0 1px 2px rgba(8,51,68,.06),0 10px 26px -12px rgba(8,51,68,.25);--felt:color-mix(in srgb,var(--tbg) 70%,#a5f3fc);--face:#ffffff;--faceok:#cff7fd;--soft:rgba(8,51,68,.06);--ink:#0e7490}
#mm-app.dark{--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 91%,#fff);--line:rgba(255,255,255,.08);--shadow:none;--felt:color-mix(in srgb,var(--tbg) 86%,#22d3ee);--face:color-mix(in srgb,var(--tbg) 80%,#fff);--faceok:color-mix(in srgb,var(--tbg) 72%,#22d3ee);--soft:rgba(255,255,255,.07);--ink:#67e8f9}
#mm-app .mut{color:color-mix(in srgb,var(--tx) 58%,transparent)}
#mm-app button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s}
#mm-app button:active{transform:scale(.96)}
#mm-app .scroll{position:relative;flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom));display:flex;flex-direction:column}
#mm-app .scroll>*{flex:0 0 auto}
#mm-app .hd{display:flex;align-items:center;gap:12px;margin-bottom:12px;order:1}
#mm-app .logo{position:relative;width:44px;height:44px;flex:0 0 44px}
#mm-app .logo i{position:absolute;top:4px;width:26px;height:36px;border-radius:8px;box-shadow:0 4px 12px -4px rgba(8,51,68,.45)}
#mm-app .logo i:first-child{left:2px;transform:rotate(-12deg);background:linear-gradient(150deg,var(--c1),var(--c3))}
#mm-app .logo i:last-child{left:16px;transform:rotate(9deg);background:var(--face);display:grid;place-items:center;font-size:17px;font-style:normal;border:1px solid color-mix(in srgb,var(--c2) 30%,transparent)}
#mm-app .ttl{flex:1;min-width:0}
#mm-app .ttl b{display:block;font-size:21px;font-weight:850;letter-spacing:-.03em;line-height:1.1;white-space:nowrap}
#mm-app .ttl b em{font-style:normal;color:var(--ink)}
#mm-app .ttl span{font-size:13px;white-space:nowrap}
#root.mm #mm-app .ib{width:44px;height:44px;min-width:44px;min-height:44px;flex:0 0 44px;border-radius:14px;display:grid;place-items:center;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);font-size:20px}
#mm-app .hud{order:2;display:grid;grid-template-columns:1fr 1fr 1fr;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:20px;padding:10px 4px 0;margin-bottom:10px;overflow:hidden;position:relative}
#mm-app .hud>div:not(.bar){display:flex;flex-direction:column;align-items:center;min-width:0;padding-bottom:9px}
#mm-app .hud>div+div:not(.bar){border-left:1px solid var(--soft)}
#mm-app .hud span{display:flex;align-items:center;gap:5px;font-size:11.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;white-space:nowrap}
#mm-app .hud b{font-size:23px;font-weight:850;letter-spacing:-.03em;line-height:1.2;white-space:nowrap}
#mm-app .hud b.run{color:var(--ink)}
#mm-app .bar{grid-column:1/-1;height:5px;background:var(--soft);margin:0 -4px}
#mm-app .bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,var(--c1),var(--sun));border-radius:0 3px 3px 0;transition:width .5s cubic-bezier(.2,.9,.3,1)}
#mm-app .combo{position:absolute;left:50%;top:-13px;margin-left:-44px;width:88px;text-align:center;z-index:3;white-space:nowrap;font-size:13px;font-weight:850;color:#4a2f00;background:linear-gradient(135deg,#fde68a,var(--sun2));padding:3px 9px;border-radius:999px;pointer-events:none;animation:mm-float 1.1s ease-out forwards}
#mm-app .ctl{order:3;display:flex;gap:8px;margin-bottom:12px}
#mm-app .seg{flex:1;display:grid;grid-template-columns:repeat(3,1fr);gap:3px;padding:3px;border-radius:15px;background:var(--soft);min-width:0}
#root.mm #mm-app .seg button{min-height:40px;min-width:0;border-radius:12px;font-size:14px;font-weight:700;white-space:nowrap;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.1}
#root.mm #mm-app .seg button small{font-size:11px;font-weight:650;opacity:.6}
#mm-app .seg button.on{background:var(--card);box-shadow:0 1px 2px rgba(0,0,0,.08),0 4px 12px -6px rgba(8,51,68,.35);color:var(--ink)}
#mm-app.dark .seg button.on{background:color-mix(in srgb,var(--tbg) 78%,#fff);box-shadow:none}
#root.mm #mm-app .deckb{flex:0 0 auto;min-height:46px;min-width:0;padding:0 12px 0 8px;border-radius:15px;display:flex;align-items:center;gap:6px;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);font-size:14px;font-weight:700;white-space:nowrap}
#mm-app .deckb .em{font-size:22px;line-height:1}
#mm-app .stage{order:4;display:flex;justify-content:center}
#mm-app .felt{position:relative;padding:var(--pad);border-radius:24px;background:var(--felt);box-shadow:inset 0 1px 0 rgba(255,255,255,.25)}
#mm-app .grid{display:grid;grid-template-columns:repeat(var(--cols),var(--cw));grid-auto-rows:var(--ch);gap:var(--gap)}
#root.mm #mm-app .cd{position:relative;display:block;width:var(--cw);height:var(--ch);min-width:0!important;min-height:0!important;max-width:none!important;padding:0;border-radius:var(--r);perspective:700px;font-size:calc(var(--cw) * .5);touch-action:manipulation}
#mm-app .cd:active{transform:none}
#mm-app .cd .in{position:absolute;inset:0;transform-style:preserve-3d;transition:transform ${FLIP}ms cubic-bezier(.3,1.35,.5,1)}
#mm-app .cd:active .in{transform:scale(.95)}
#mm-app .cd.up .in{transform:rotateY(180deg)}
#mm-app .cd.up:active .in{transform:rotateY(180deg)}
#mm-app .cd .bk,#mm-app .cd .fc{position:absolute;inset:0;border-radius:var(--r);backface-visibility:hidden;-webkit-backface-visibility:hidden;overflow:hidden}
#mm-app .cd .bk{background:radial-gradient(circle at 30% 18%,rgba(255,255,255,.35),transparent 42%),radial-gradient(rgba(255,255,255,.16) 1.2px,transparent 1.6px) 0 0/9px 9px,linear-gradient(150deg,var(--c1),var(--c2) 55%,var(--c3));box-shadow:0 2px 0 rgba(8,51,68,.18),0 8px 16px -10px rgba(8,51,68,.6)}
#mm-app .cd .bk::after{content:"";position:absolute;inset:4px;border-radius:calc(var(--r) - 4px);border:1.5px solid rgba(255,255,255,.38)}
#mm-app .cd .bk svg{position:absolute;left:50%;top:50%;width:38%;height:38%;transform:translate(-50%,-50%);fill:var(--sun);stroke:none;filter:drop-shadow(0 2px 3px rgba(8,51,68,.35))}
#mm-app .cd .fc{transform:rotateY(180deg);background:var(--face);display:grid;place-items:center;line-height:1;box-shadow:0 2px 0 rgba(8,51,68,.08),0 8px 16px -12px rgba(8,51,68,.5);border:1px solid color-mix(in srgb,var(--c2) 18%,transparent)}
#mm-app .cd.ok .fc,#mm-app .cd.done .fc{background:var(--faceok);border-color:color-mix(in srgb,var(--c1) 55%,transparent)}
#mm-app .cd.ok .fc span{animation:mm-pop .5s cubic-bezier(.2,.9,.3,1.3) both}
#mm-app .cd.done .fc span{opacity:.9}
#mm-app .cd.ok .fc::after,#mm-app .cd.done .fc::after{content:"";position:absolute;right:4px;top:4px;width:clamp(11px,calc(var(--cw) * .22),17px);height:clamp(11px,calc(var(--cw) * .22),17px);border-radius:50%;background:var(--c2) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 12.5l4 4 8-9'/%3E%3C/svg%3E") center/72% no-repeat;opacity:0;transform:scale(.4);transition:opacity .25s .35s,transform .3s .35s cubic-bezier(.2,.9,.3,1.4)}
#mm-app .cd.done .fc::after{opacity:1;transform:none}
#mm-app .cd.no{animation:mm-shake .38s ease}
#mm-app .cd.no .fc{border-color:#fb7185;box-shadow:0 0 0 2px rgba(251,113,133,.45)}
#mm-app .cd.deal{animation:mm-deal .46s cubic-bezier(.2,.9,.3,1.15) both;animation-delay:calc(var(--i) * 26ms)}
#mm-app .hint{order:5;display:flex;align-items:center;justify-content:center;gap:6px;text-align:center;font-size:13.5px;margin:12px 0 14px;min-height:20px}
#mm-app .side{order:6}
#mm-app .card{background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:22px;padding:16px;margin-bottom:12px}
#mm-app h2{margin:0 0 12px;font-size:15px;font-weight:750;display:flex;align-items:center;gap:8px}
#mm-app h2 .mut{margin-left:auto;font-size:12.5px;font-weight:600}
#mm-app .recs{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
#mm-app .rc{border-radius:16px;padding:10px;background:var(--soft);min-width:0;position:relative}
#mm-app .rc.cur{background:color-mix(in srgb,var(--c1) 16%,transparent);box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--c2) 45%,transparent)}
#mm-app .rc small{display:block;font-size:11.5px;font-weight:750;letter-spacing:.04em;text-transform:uppercase;white-space:nowrap}
#mm-app .rc b{display:block;font-size:20px;font-weight:850;letter-spacing:-.02em;margin:3px 0 1px;white-space:nowrap}
#mm-app .rc span{display:block;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#mm-app .st{fill:color-mix(in srgb,var(--tx) 16%,transparent);stroke:none;flex:0 0 auto}
#mm-app .st.on{fill:var(--sun)}
#mm-app .sts{display:inline-flex;gap:1px;vertical-align:-3px}
#mm-app .hr{display:flex;align-items:center;gap:10px;min-height:46px;padding:4px 2px;border-top:1px solid var(--soft);animation:mm-in .4s ease both;animation-delay:calc(var(--i) * 40ms)}
#mm-app .hr:first-of-type{border-top:0}
#mm-app .hr .em{width:36px;height:36px;flex:0 0 36px;border-radius:11px;display:grid;place-items:center;font-size:20px;background:var(--soft)}
#mm-app .hr .tx{flex:1;min-width:0}
#mm-app .hr .tx b{display:block;font-size:14.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#mm-app .hr .tx span{font-size:12.5px}
#mm-app .hr .tm{text-align:right;white-space:nowrap}
#mm-app .hr .tm b{display:block;font-size:15px;font-weight:800}
#mm-app .hr .tm span{font-size:12.5px}
#mm-app .empty{display:flex;align-items:flex-start;gap:12px;font-size:14px;line-height:1.4}
#mm-app .empty .em{font-size:28px}
#mm-app .lb{display:flex;flex-direction:column;gap:4px}
#mm-app .lr{display:flex;align-items:center;gap:10px;min-height:44px;padding:4px 8px;border-radius:12px;animation:mm-in .4s ease both;animation-delay:calc(var(--i) * 40ms)}
#mm-app .lr.me{background:color-mix(in srgb,var(--c1) 16%,transparent)}
#mm-app .rk{width:24px;height:24px;flex:0 0 24px;border-radius:50%;display:grid;place-items:center;font-weight:850;font-size:13px}
#mm-app .rk.m0{background:linear-gradient(135deg,#fde68a,#f59e0b);color:#4a2f00}#mm-app .rk.m1{background:linear-gradient(135deg,#e5e7eb,#9ca3af);color:#1f2937}#mm-app .rk.m2{background:linear-gradient(135deg,#fdba74,#c2410c);color:#fff}
#mm-app .av{width:32px;height:32px;border-radius:50%;flex:0 0 32px;display:grid;place-items:center;font-weight:800;font-size:14px;color:#fff;background:linear-gradient(135deg,var(--c1),var(--c3));overflow:hidden}
#mm-app .av img{width:100%;height:100%;object-fit:cover}
#mm-app .nm{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:650;font-size:14.5px}
#mm-app .pts{font-weight:800;white-space:nowrap}
#root.mm #mm-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:50px;min-width:44px;padding:0 22px;border-radius:16px;font-size:16px;font-weight:750;white-space:nowrap}
#mm-app .btn.pri{color:#fff;background:linear-gradient(135deg,var(--c2),var(--c3));box-shadow:0 10px 24px -10px rgba(8,145,178,.85)}
#mm-app .btn.sec{background:var(--soft)}
#root.mm #mm-app .btn.sm{min-height:44px;padding:0 16px;font-size:14.5px}
#mm-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#mm-app .scrim{position:absolute;inset:0;background:rgba(2,20,28,.42);opacity:0;transition:opacity .28s}
#root.mm #mm-app .sheet{max-width:none!important;max-height:92%!important}
#mm-app .sheet{position:relative;width:100%;overflow:auto;background:var(--card);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding:0 18px max(18px,env(safe-area-inset-bottom));text-align:center}
#mm-app.dark .sheet{background:color-mix(in srgb,var(--tbg) 86%,#fff)}
#mm-app .layer.open .scrim{opacity:1}
#mm-app .layer.open .sheet{transform:translateY(0)}
#mm-app .sheet.drag{transition:none}
#mm-app .grab{display:flex;justify-content:center;padding:8px 0 10px;touch-action:none}
#mm-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#mm-app .sheet h3{margin:4px 0 6px;font-size:23px;font-weight:850;letter-spacing:-.02em}
#mm-app .sheet p{margin:0 0 14px;font-size:15px;line-height:1.4}
#mm-app .big{font-size:56px;font-weight:900;letter-spacing:-.04em;line-height:1;margin:6px 0 6px;background:linear-gradient(135deg,var(--c2),var(--c3));-webkit-background-clip:text;background-clip:text;color:transparent}
#mm-app.dark .big{background-image:linear-gradient(135deg,#a5f3fc,var(--c1))}
#mm-app .bigst{display:flex;justify-content:center;gap:4px;margin:4px 0 8px}
#mm-app .bigst .st{animation:mm-star .5s cubic-bezier(.2,.9,.3,1.4) both}
#mm-app .bigst .st:nth-child(2){animation-delay:.12s}#mm-app .bigst .st:nth-child(3){animation-delay:.24s}
#mm-app .badge{display:inline-block;margin:2px 0 12px;padding:5px 12px;border-radius:999px;font-size:13px;font-weight:800;color:#4a2f00;background:linear-gradient(135deg,#fde68a,var(--sun2))}
#mm-app .stats3{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:6px 0 16px}
#mm-app .stats3 div{background:var(--soft);border-radius:14px;padding:10px 6px;min-width:0}
#mm-app .stats3 b{display:block;font-size:18px;font-weight:850;white-space:nowrap}
#mm-app .stats3 span{font-size:12px;white-space:nowrap}
#mm-app .acts{display:flex;flex-direction:column;gap:8px;margin-top:6px}
#mm-app .decks{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:8px 0 14px;text-align:left}
#root.mm #mm-app .dk{min-height:0;min-width:0;border-radius:18px;padding:12px;background:var(--soft);display:flex;flex-direction:column;gap:8px;font-size:15px;white-space:nowrap}
#mm-app .dk.on{background:color-mix(in srgb,var(--c1) 18%,transparent);box-shadow:inset 0 0 0 2px var(--c2)}
#mm-app .dk .row{display:grid;grid-template-columns:repeat(4,1fr);font-size:24px;line-height:1.15;text-align:center}
#mm-app .dk b{font-weight:750}
#mm-app .fxc{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:40}
#mm-app .sk{border-radius:16px;background:linear-gradient(90deg,var(--soft),color-mix(in srgb,var(--tx) 10%,transparent),var(--soft));background-size:200% 100%;animation:mm-sh 1.3s linear infinite}
#mm-app.compact .hd{display:none}
#mm-app.compact .hud{margin-bottom:10px;padding-top:0;border-radius:16px}
#mm-app.compact .hud>div:not(.bar){flex-direction:row;justify-content:center;gap:7px;padding:8px 0 7px}
#mm-app.compact .hud b{font-size:18px}
#mm-app.compact .hud span{font-size:0;gap:0}
#mm-app.compact .hud span svg{width:16px;height:16px}
#mm-app.compact .ctl{order:7;margin-top:4px}
#mm-app.compact .hint{margin:8px 0 10px}
@keyframes mm-pop{0%{transform:scale(1)}40%{transform:scale(1.32) rotate(-6deg)}100%{transform:scale(1)}}
@keyframes mm-shake{20%,60%{transform:translateX(-4px)}40%,80%{transform:translateX(4px)}}
@keyframes mm-deal{from{opacity:0;transform:translateY(-14px) scale(.6) rotate(-8deg)}to{opacity:1;transform:none}}
@keyframes mm-float{0%{transform:translateY(8px);opacity:0}20%{opacity:1;transform:translateY(0)}75%{opacity:1}100%{transform:translateY(-14px);opacity:0}}
@keyframes mm-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes mm-star{from{transform:scale(0) rotate(-40deg)}to{transform:none}}
@keyframes mm-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){#mm-app *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'mm-app'
  root.append(style, app)
  function applyTheme() {
    const c = ctx.theme?.colors || {}
    const dark = !!ctx.theme?.dark
    app.classList.toggle('dark', dark); app.classList.toggle('light', !dark)
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
  }
  applyTheme()
  const offTheme = ctx.onThemeChange?.(() => applyTheme())

  // ── Shell, painted before any await ──────────────────────────────────────
  app.innerHTML = `
    <div class="scroll" data-r="scroll">
      <div class="hd"><div class="logo" aria-hidden="true"><i></i><i data-r="logoEm">🦊</i></div>
        <div class="ttl"><b>Memory <em>Match</em></b><span class="mut" data-r="sub"></span></div>
        <button class="ib" data-act="new" aria-label="New game">${svg(IC.redo, 20)}</button></div>
      <div class="hud" data-r="hud">
        <div><span class="mut">${svg(IC.clock, 13)}Time</span><b data-r="time">0:00</b></div>
        <div><span class="mut">${svg(IC.tap, 13)}Moves</span><b data-r="moves">0</b></div>
        <div><span class="mut">${svg(IC.pairs, 13)}Pairs</span><b data-r="pairs">0/0</b></div>
        <div class="bar"><i data-r="bar"></i></div>
      </div>
      <div class="ctl">
        <div class="seg" role="radiogroup" aria-label="Board size">${SIZE_IDS.map((s) => `<button role="radio" data-size="${s}">${SIZES[s].label}<small>${SIZES[s].dims}</small></button>`).join('')}</div>
        <button class="deckb" data-act="deck" aria-label="Choose a deck"><span class="em" data-r="deckEm"></span><span data-r="deckNm"></span></button>
      </div>
      <div class="stage" data-r="stage"><div class="felt" data-r="felt"><div class="grid" data-r="grid" role="group" aria-label="Memory cards"></div></div></div>
      <div class="hint mut" data-r="hint" aria-live="polite"></div>
      <div class="side" data-r="side"><div class="card"><div class="sk" style="height:18px;width:40%;margin-bottom:12px"></div><div class="sk" style="height:84px"></div></div></div>
    </div>`
  const el = {}
  app.querySelectorAll('[data-r]').forEach((x) => { el[x.dataset.r] = x })

  // ── State ────────────────────────────────────────────────────────────────
  let size = SIZES[ctx.state?.size] ? ctx.state.size : 'medium'
  let deck = DECKS[ctx.state?.deck] ? ctx.state.deck : 'animals'
  let cards = [] // emoji per slot
  let matched = new Set()
  let open = [] // indices face-up, unmatched
  let moves = 0; let combo = 0; let bestCombo = 0
  let acc = 0; let runSince = 0; let started = false; let won = false
  let missTimer = 0
  let cardEls = []
  let best = {} // size -> { time, moves, games, stars }
  let hist = []
  let storeOk = null // null loading, true, false
  let loadP = null
  let board = { entries: [] }
  let sheet = null
  let tick = 0

  const elapsed = () => acc + (runSince ? Date.now() - runSince : 0)
  function startClock() { if (runSince || won || ctx.paused) return; runSince = Date.now(); el.time.classList.add('run'); ensureTick() }
  function stopClock() { if (runSince) { acc += Date.now() - runSince; runSince = 0 } el.time.classList.remove('run'); if (tick) { clearInterval(tick); tick = 0 } }
  function ensureTick() { if (!tick && runSince) tick = setInterval(paintTime, 250) }
  function paintTime() { el.time.textContent = fmt(elapsed()) }

  function saveGame() {
    ctx.setState({ size, deck, game: won || (!started && moves === 0) ? null : { size, deck, cards, matched: [...matched], moves, elapsed: elapsed(), bestCombo } })
  }

  // ── Layout: cards fit the width and the visible height ───────────────────
  function layout() {
    const S = SIZES[size]
    const H = app.clientHeight || 760
    const W = (el.stage.clientWidth || 358)
    app.classList.toggle('compact', H < 560)
    const pad = S.cols >= 5 ? 8 : 10
    const gap = S.cols >= 5 ? 7 : 9
    const top = el.felt.offsetTop || 220
    const avail = Math.max(140, H - top - (H < 560 ? 22 : 52))
    const cwW = (W - pad * 2 - gap * (S.cols - 1)) / S.cols
    const chH = (avail - pad * 2 - gap * (S.rows - 1)) / S.rows
    const ratio = H < 560 ? 0.95 : 0.8
    let cw = Math.min(cwW, chH * ratio, 132)
    cw = Math.max(30, Math.floor(cw))
    const ch = Math.floor(cw / ratio)
    const f = el.felt.style
    f.setProperty('--cols', S.cols); f.setProperty('--cw', cw + 'px'); f.setProperty('--ch', ch + 'px')
    f.setProperty('--gap', gap + 'px'); f.setProperty('--pad', pad + 'px'); f.setProperty('--r', Math.round(Math.min(16, cw * 0.18)) + 'px')
  }
  const ro = new ResizeObserver(() => layout())
  ro.observe(app)

  // ── Board ────────────────────────────────────────────────────────────────
  function buildGrid(deal) {
    el.grid.textContent = ''
    cardEls = cards.map((e, i) => {
      const b = document.createElement('button')
      b.className = 'cd' + (matched.has(i) ? ' up done' : '') + (deal && !reduced ? ' deal' : '')
      b.style.setProperty('--i', i)
      b.dataset.i = i
      b.setAttribute('aria-label', matched.has(i) ? `Card ${i + 1}, matched ${e}` : `Card ${i + 1}, face down`)
      b.innerHTML = `<span class="in"><span class="bk"><svg viewBox="0 0 24 24">${STAR}</svg></span><span class="fc"><span>${e}</span></span></span>`
      el.grid.appendChild(b)
      return b
    })
    if (deal && !reduced) later(() => cardEls.forEach((c) => c.classList.remove('deal')), 520 + cards.length * 26)
  }
  function paintControls() {
    el.grid.closest('.felt').style.setProperty('--cols', SIZES[size].cols)
    app.querySelectorAll('[data-size]').forEach((b) => { const on = b.dataset.size === size; b.classList.toggle('on', on); b.setAttribute('aria-checked', on) })
    el.deckEm.textContent = DECKS[deck].e[0]; el.deckNm.textContent = DECKS[deck].name
    el.logoEm.textContent = DECKS[deck].e[0]
    el.sub.textContent = `${DECKS[deck].name} deck · ${SIZES[size].label} ${SIZES[size].dims}`
  }
  function paintHud() {
    const total = pairsOf(size); const got = matched.size / 2
    el.moves.textContent = n(moves)
    el.pairs.textContent = `${got}/${total}`
    el.bar.style.width = (got / total * 100) + '%'
    paintTime()
  }
  function setHint(t) { el.hint.innerHTML = t }
  function idleHint() {
    if (won) setHint(`Cleared in ${fmt(elapsed(), true)} · <b>${n(moves)}</b>&nbsp;moves`)
    else if (!started) setHint(moves > 0 ? 'Game paused — flip a card to resume the clock.' : 'Tap any card. The clock starts on your first flip.')
    else setHint('Find every pair. Fewer moves earns more stars.')
  }

  function newGame(opts = {}) {
    closeSheet(true)
    if (opts.size) size = opts.size
    if (opts.deck) deck = opts.deck
    if (missTimer) { clearTimeout(missTimer); timers.delete(missTimer); missTimer = 0 }
    stopClock()
    const pairs = pairsOf(size)
    const pick = shuffle([...DECKS[deck].e]).slice(0, pairs)
    cards = shuffle([...pick, ...pick])
    matched = new Set(); open = []; moves = 0; combo = 0; bestCombo = 0
    acc = 0; runSince = 0; started = false; won = false
    paintControls(); layout(); buildGrid(true); paintHud(); idleHint(); paintSide()
    saveGame()
  }

  function flip(i) {
    if (!alive || sheet || won || matched.has(i) || open.includes(i)) return
    // a third tap during a miss: flip the two back now and continue
    if (open.length === 2) resolveMiss()
    if (!started) { started = true; startClock(); idleHint() }
    if (!runSince) startClock()
    open.push(i)
    const c = cardEls[i]
    c.classList.add('up'); c.classList.remove('no')
    c.setAttribute('aria-label', `Card ${i + 1}, ${cards[i]}`)
    if (open.length < 2) return
    moves++
    const [a, b] = open
    if (cards[a] === cards[b]) {
      matched.add(a); matched.add(b); open = []
      combo++; bestCombo = Math.max(bestCombo, combo)
      for (const k of [a, b]) { cardEls[k].classList.add('ok'); cardEls[k].setAttribute('aria-label', `Card ${k + 1}, matched ${cards[k]}`) }
      later(() => { for (const k of [a, b]) cardEls[k]?.classList.add('done') }, 520)
      later(() => { burstAt(cardEls[a]); burstAt(cardEls[b]) }, Math.max(0, FLIP - 160))
      if (combo >= 2) showCombo(combo)
      paintHud()
      if (matched.size === cards.length) { win(); return }
    } else {
      combo = 0
      later(() => { if (open.length === 2) for (const k of open) cardEls[k]?.classList.add('no') }, FLIP)
      missTimer = later(() => { missTimer = 0; resolveMiss() }, FLIP + MISS_HOLD)
      paintHud()
    }
    saveGame()
  }
  function resolveMiss() {
    if (missTimer) { clearTimeout(missTimer); timers.delete(missTimer); missTimer = 0 }
    for (const k of open) { const c = cardEls[k]; if (!c) continue; c.classList.remove('up', 'no'); c.setAttribute('aria-label', `Card ${k + 1}, face down`) }
    open = []
  }
  function showCombo(k) {
    if (reduced) return
    el.felt.querySelector('.combo')?.remove()
    const t = document.createElement('div'); t.className = 'combo'; t.textContent = `Combo ×${k}`
    el.felt.appendChild(t)
    const rm = () => t.remove(); t.addEventListener('animationend', rm); later(rm, 1300)
  }

  // ── Win ──────────────────────────────────────────────────────────────────
  function win() {
    stopClock(); won = true
    const time = elapsed(); const pairs = pairsOf(size); const st = starsFor(moves, pairs)
    const prevB = best[size] || null
    const isTime = !prevB || !prevB.time || time < prevB.time
    const isMoves = !prevB || !prevB.moves || moves < prevB.moves
    best[size] = {
      time: isTime ? time : prevB.time, moves: isMoves ? moves : prevB.moves,
      stars: Math.max(st, prevB?.stars || 0), games: (prevB?.games || 0) + 1, updatedAt: Date.now()
    }
    hist = [...hist, { size, deck, time, moves, stars: st, at: Date.now() }].slice(-30)
    saveGame(); paintHud(); idleHint()
    persistWin()
    const acc100 = Math.round((pairs / moves) * 100)
    const next = size === 'easy' ? 'medium' : size === 'medium' ? 'hard' : null
    later(() => {
      if (!alive || !won) return
      openSheet(`
        <h3>${st === 3 ? 'Flawless memory!' : st === 2 ? 'Nicely done!' : 'Board cleared!'}</h3>
        <div class="bigst">${stars(st, 34)}</div>
        <div class="big">${fmt(time, true)}</div>
        ${isTime && prevB?.time ? `<div class="badge">New best time · ${fmt(prevB.time - time, true)} faster</div>` : isTime ? '<div class="badge">First record set</div>' : isMoves ? '<div class="badge">Fewest moves yet</div>' : `<p class="mut">Best ${SIZES[size].label.toLowerCase()} time: ${fmt(prevB.time, true)}</p>`}
        <div class="stats3"><div><b>${n(moves)}</b><span class="mut">moves</span></div><div><b>${acc100}%</b><span class="mut">accuracy</span></div><div><b>×${bestCombo}</b><span class="mut">best combo</span></div></div>
        <div class="acts"><button class="btn pri" data-a="again">${svg(IC.redo, 18)}Play again</button>
        ${next ? `<button class="btn sec" data-a="next">Try ${SIZES[next].label} ${SIZES[next].dims}</button>` : '<button class="btn sec" data-a="deck">Switch deck</button>'}</div>`,
      { again: () => newGame(), next: () => newGame({ size: next }), deck: () => openDeckSheet() })
      if (isTime || st === 3) confetti()
    }, FLIP + 380)
  }
  async function persistWin() {
    const sz = size
    paintSide()
    // never overwrite stored records with a partial picture: wait for the first load
    if (storeOk === null && loadP) { try { await loadP } catch {} }
    if (!alive) return
    try {
      if (storeOk === false) throw new Error('records are offline')
      await Promise.all([ctx.store.put('best:' + sz, best[sz]), ctx.store.put('hist', { items: hist })])
    } catch (err) { setHint(`Couldn't save this result: ${esc(err?.message || 'storage error')}`) }
    try {
      // usage.record upserts the whole row: keep the other sizes already on the board
      const mine = board.entries.find((e) => ctx.user?.id && e.userId === ctx.user.id)?.data || {}
      const payload = {}
      for (const s of SIZE_IDS) {
        const v = [best[s]?.time, Number(mine[s])].filter((x) => Number.isFinite(x) && x > 0)
        if (v.length) payload[s] = Math.round(Math.min(...v))
      }
      const ok = await ctx.usage?.record?.(payload)
      if (ok && alive) loadBoard()
    } catch {}
  }

  // ── Side panel: records, recent games, leaderboard ───────────────────────
  function paintSide() {
    if (storeOk === null) return
    if (storeOk === false) {
      el.side.innerHTML = `<div class="card"><h2>Your records</h2><div class="empty"><span class="em">⚠️</span><div><div>Records couldn't be loaded. Your game still works.</div><button class="btn sec sm" data-act="retry" style="margin-top:8px">Retry</button></div></div></div>`
      return
    }
    const recs = SIZE_IDS.map((s) => {
      const b = best[s]
      return `<div class="rc${s === size ? ' cur' : ''}"><small class="mut">${SIZES[s].label}</small><b>${b?.time ? fmt(b.time) : '—'}</b>
        <span class="mut">${b?.moves ? `${n(b.moves)} moves` : 'no win yet'}</span><span class="sts">${stars(b?.stars || 0, 13)}</span></div>`
    }).join('')
    const recent = hist.slice(-5).reverse()
    const today = new Date().toDateString()
    const histHtml = recent.length ? recent.map((h, i) => {
      const d = new Date(h.at)
      const when = d.toDateString() === today ? 'Today' : DAY.format(d)
      const dk = DECKS[h.deck] || DECKS.animals
      return `<div class="hr" style="--i:${i}"><span class="em">${dk.e[0]}</span><div class="tx"><b>${SIZES[h.size]?.label || ''} · ${esc(dk.name)}</b><span class="mut">${when} · <span class="sts">${stars(h.stars, 12)}</span></span></div>
        <div class="tm"><b>${fmt(h.time, true)}</b><span class="mut">${n(h.moves)} moves</span></div></div>`
    }).join('') : `<div class="empty"><span class="em">🃏</span><div class="mut">No games yet. Clear your first board to start a streak of records.</div></div>`
    const total = hist.length
    let lb = ''
    const rows = board.entries.filter((e) => Number.isFinite(e.data?.[size]) && e.data[size] > 0).sort((a, b) => a.data[size] - b.data[size]).slice(0, 10)
    if (rows.length) {
      const me = ctx.user?.id
      lb = `<div class="card"><h2>${svg(IC.crown, 18)}Fastest · ${SIZES[size].label}<span class="mut">${SIZES[size].dims}</span></h2><div class="lb">${rows.map((e, i) => {
        const nm = e.name || e.username || 'Player'
        const av = e.avatarUrl ? `<img src="${esc(ctx.image ? ctx.image(e.avatarUrl) : e.avatarUrl)}" alt="" loading="lazy" decoding="async">` : esc(nm.charAt(0).toUpperCase())
        return `<div class="lr${e.userId === me ? ' me' : ''}" style="--i:${i}"><span class="rk${i < 3 ? ' m' + i : ' mut'}">${i + 1}</span><span class="av">${av}</span><span class="nm">${esc(nm)}${e.userId === me ? ' <span class="mut">(you)</span>' : ''}</span><span class="pts">${fmt(e.data[size], true)}</span></div>`
      }).join('')}</div></div>`
    }
    el.side.innerHTML = `${lb}<div class="card"><h2>${svg(IC.trophy, 18)}Your records</h2><div class="recs">${recs}</div></div>
      <div class="card"><h2>Recent games${total ? `<span class="mut">${n(total)} played</span>` : ''}</h2>${histHtml}</div>`
  }
  async function loadStore() {
    storeOk = null
    try {
      const list = await ctx.store.list()
      if (!alive) return
      const b = {}; let h = []
      for (const r of Array.isArray(list) ? list : []) {
        const k = String(r?.key || ''); const v = r?.value
        if (k.startsWith('best:') && SIZES[k.slice(5)] && v && typeof v === 'object') {
          b[k.slice(5)] = { time: Number(v.time) || 0, moves: Number(v.moves) || 0, stars: Math.min(3, Number(v.stars) || 0), games: Number(v.games) || 0 }
        } else if (k === 'hist' && Array.isArray(v?.items)) {
          h = v.items.filter((x) => x && SIZES[x.size] && Number.isFinite(x.time) && Number.isFinite(x.moves)).slice(-30)
        }
      }
      // games won while the records were loading are merged in, not dropped
      const sessionWins = hist.filter((x) => !h.some((y) => y.at === x.at))
      h = [...h, ...sessionWins].sort((a, b) => (a.at || 0) - (b.at || 0)).slice(-30)
      for (const x of sessionWins) if (b[x.size]) b[x.size].games += 1
      // a win recorded in the history but whose best key was lost still counts
      for (const x of h) {
        const cur = b[x.size] || { time: 0, moves: 0, stars: 0, games: 0 }
        if (!cur.time || x.time < cur.time) cur.time = x.time
        if (!cur.moves || x.moves < cur.moves) cur.moves = x.moves
        cur.stars = Math.max(cur.stars, x.stars || 0)
        b[x.size] = cur
      }
      for (const s of SIZE_IDS) if (b[s]) b[s].games = Math.max(b[s].games, h.filter((x) => x.size === s).length)
      best = b; hist = h
      storeOk = true
    } catch { storeOk = false }
    paintSide()
  }
  async function loadBoard() {
    try {
      const list = await ctx.usage?.list?.({ limit: 200 })
      if (!alive) return
      board = { entries: Array.isArray(list) ? list.filter((e) => e && e.data && typeof e.data === 'object') : [] }
    } catch { board = { entries: [] } }
    paintSide()
  }

  // ── Sheets ───────────────────────────────────────────────────────────────
  function openSheet(html, actions, onDismiss) {
    closeSheet(true)
    const layer = document.createElement('div'); layer.className = 'layer'
    layer.innerHTML = `<div class="scrim"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"><span></span></div>${html}</div>`
    app.appendChild(layer)
    const panel = layer.querySelector('.sheet')
    void layer.offsetHeight; layer.classList.add('open')
    sheet = { layer, panel, onDismiss }
    layer.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]')
      if (b) { actions[b.dataset.a]?.(b); return }
      if (e.target.classList.contains('scrim')) closeSheet(false, true)
    })
    let sy = 0; let dy = 0; let drag = false
    panel.addEventListener('pointerdown', (e) => { if (!e.target.closest('.grab')) return; drag = true; sy = e.clientY; dy = 0; panel.classList.add('drag'); try { panel.setPointerCapture(e.pointerId) } catch {} })
    panel.addEventListener('pointermove', (e) => { if (!drag) return; dy = Math.max(0, e.clientY - sy); panel.style.transform = `translateY(${dy}px)` })
    const up = () => { if (!drag) return; drag = false; panel.classList.remove('drag'); if (dy > 80) closeSheet(false, true); else panel.style.transform = '' }
    panel.addEventListener('pointerup', up); panel.addEventListener('pointercancel', up)
  }
  function closeSheet(instant, dismissed) {
    const s = sheet; if (!s) return
    sheet = null
    if (dismissed) s.onDismiss?.()
    s.layer.classList.remove('open'); s.panel.style.transform = ''
    if (instant || reduced) s.layer.remove(); else later(() => s.layer.remove(), 340)
  }
  // a restored game (started is false until the next flip) still counts as in progress
  const inProgress = () => !won && (moves > 0 || matched.size > 0)
  function confirmThen(title, body, go) {
    if (!inProgress()) { go(); return }
    const wasRunning = !!runSince
    stopClock()
    const resume = () => { if (wasRunning) startClock() }
    openSheet(`<h3>${title}</h3><p class="mut">${body}</p>
      <div class="acts"><button class="btn pri" data-a="go">Start new game</button><button class="btn sec" data-a="keep">Keep playing</button></div>`,
    { go: () => go(), keep: () => { closeSheet(); resume() } }, resume)
  }
  function openDeckSheet() {
    const note = inProgress() ? '<p class="mut">Picking a deck deals a new board.</p>' : '<p class="mut">Each game draws its pairs from the deck at random.</p>'
    const wasRunning = !!runSince
    if (inProgress()) stopClock()
    const resume = () => { if (wasRunning && !won) startClock() }
    openSheet(`<h3>Choose a deck</h3>${note}<div class="decks">${DECK_IDS.map((d) => `<button class="dk${d === deck ? ' on' : ''}" data-a="pick" data-d="${d}"><span class="row">${DECKS[d].e.slice(0, 8).map((x) => `<span>${x}</span>`).join('')}</span><b>${DECKS[d].name}</b></button>`).join('')}</div>`,
    { pick: (b) => { const d = b.dataset.d; if (d === deck && inProgress()) { closeSheet(); resume(); return } newGame({ deck: d }) } }, resume)
  }

  // ── Particles + confetti (one canvas, stops on its own) ──────────────────
  function ensureFx() {
    if (fx) return fx
    const cv = document.createElement('canvas'); cv.className = 'fxc'
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const W = app.clientWidth; const H = app.clientHeight
    cv.width = W * dpr; cv.height = H * dpr
    app.appendChild(cv)
    const g = cv.getContext('2d'); g.scale(dpr, dpr)
    fx = { cv, g, W, H, parts: [] }
    return fx
  }
  function burstAt(c) {
    if (reduced || ctx.paused || !c || !alive) return
    const f = ensureFx(); const r = c.getBoundingClientRect(); const a = app.getBoundingClientRect()
    const x = r.left - a.left + r.width / 2; const y = r.top - a.top + r.height / 2
    const cols = ['#22d3ee', '#fbbf24', '#ffffff', '#67e8f9', '#f59e0b']
    for (let k = 0; k < 14; k++) {
      const ang = (k / 14) * Math.PI * 2 + Math.random() * 0.4; const sp = 2.2 + Math.random() * 3.2
      f.parts.push({ x, y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, g: 0.05, s: 2.5 + Math.random() * 2.5, life: 0, max: 34 + Math.random() * 14, c: cols[k % cols.length], kind: 'dot' })
    }
    kick()
  }
  function confetti() {
    if (reduced || ctx.paused || !alive) return
    const f = ensureFx()
    const cols = ['#22d3ee', '#0891b2', '#fbbf24', '#f59e0b', '#fb7185', '#a3e635']
    for (let k = 0; k < 110; k++) {
      f.parts.push({ x: f.W / 2 + (Math.random() - 0.5) * 80, y: f.H * 0.38, vx: (Math.random() - 0.5) * 13, vy: -Math.random() * 12 - 4, g: 0.36, s: 5 + Math.random() * 6, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.35, life: 0, max: 140, c: cols[k % cols.length], kind: 'rect' })
    }
    kick()
  }
  function drawFx() {
    if (!fx) return
    const { g, W, H } = fx
    g.clearRect(0, 0, W, H)
    fx.parts = fx.parts.filter((p) => p.life < p.max && p.y < H + 20)
    for (const p of fx.parts) {
      p.life++; p.vy += p.g; p.vx *= 0.985; p.x += p.vx; p.y += p.vy
      g.globalAlpha = Math.max(0, Math.min(1, (1 - p.life / p.max) * 2))
      g.fillStyle = p.c
      if (p.kind === 'dot') { g.beginPath(); g.arc(p.x, p.y, p.s * (1 - p.life / p.max * 0.5), 0, Math.PI * 2); g.fill() } else {
        p.rot += p.vr; g.save(); g.translate(p.x, p.y); g.rotate(p.rot); g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); g.restore()
      }
    }
    g.globalAlpha = 1
    if (!fx.parts.length) stopFx()
  }
  function stopFx() { if (fx) { fx.cv.remove(); fx = null } }

  // ── Input ────────────────────────────────────────────────────────────────
  app.addEventListener('click', (e) => {
    const c = e.target.closest('.cd')
    if (c && el.grid.contains(c)) { flip(Number(c.dataset.i)); return }
    const sz = e.target.closest('[data-size]')
    if (sz) {
      const s = sz.dataset.size; if (s === size && !won) return
      confirmThen('Change board size?', `Switching to ${SIZES[s].label} ${SIZES[s].dims} ends this game (${n(moves)} moves, ${fmt(elapsed())}).`, () => newGame({ size: s }))
      return
    }
    const b = e.target.closest('[data-act]'); if (!b) return
    const a = b.dataset.act
    if (a === 'new') confirmThen('Start over?', `You'll lose this board: ${matched.size / 2} of ${pairsOf(size)} pairs found in ${fmt(elapsed())}.`, () => newGame())
    else if (a === 'deck') openDeckSheet()
    else if (a === 'retry') { el.side.innerHTML = '<div class="card"><div class="sk" style="height:84px"></div></div>'; loadStore() }
  })
  const onKey = (e) => { if (sheet && e.key === 'Escape') closeSheet(false, true) }
  document.addEventListener('keydown', onKey)

  // ── Pause / resume / cleanup ─────────────────────────────────────────────
  let pausedRunning = false
  const offPause = ctx.onPause?.(() => {
    pausedRunning = !!runSince
    stopClock()
    flushTimers()
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
    stopFx()
    saveGame()
  })
  const offResume = ctx.onResume?.(() => {
    layout()
    if (pausedRunning && !won && !sheet) startClock()
    pausedRunning = false
    paintHud()
  })
  ctx.onCleanup(() => {
    alive = false
    saveGame()
    stopClock()
    if (raf) cancelAnimationFrame(raf)
    for (const t of timers.keys()) clearTimeout(t)
    timers.clear()
    stopFx()
    ro.disconnect()
    document.removeEventListener('keydown', onKey)
    offTheme?.(); offPause?.(); offResume?.()
  })

  // ── Start: resume a game in progress (ctx.state) or deal a fresh board ───
  const g = ctx.state?.game
  const validGame = (x) => {
    if (!x || !SIZES[x.size] || !DECKS[x.deck] || !Array.isArray(x.cards)) return false
    if (x.cards.length !== SIZES[x.size].cols * SIZES[x.size].rows) return false
    const cnt = new Map(); for (const e of x.cards) { if (typeof e !== 'string' || !e) return false; cnt.set(e, (cnt.get(e) || 0) + 1) }
    if ([...cnt.values()].some((v) => v !== 2)) return false
    if (!Array.isArray(x.matched) || x.matched.some((i) => !Number.isInteger(i) || i < 0 || i >= x.cards.length)) return false
    return x.matched.length < x.cards.length
  }
  if (validGame(g)) {
    size = g.size; deck = g.deck; cards = g.cards.slice()
    matched = new Set(g.matched)
    // only complete pairs count as matched
    for (const i of [...matched]) if (cards.filter((e, k) => e === cards[i] && matched.has(k)).length !== 2) matched.delete(i)
    moves = Math.max(0, Number(g.moves) || 0); acc = Math.max(0, Number(g.elapsed) || 0); bestCombo = Number(g.bestCombo) || 0
    started = false
    paintControls(); layout(); buildGrid(false); paintHud(); idleHint()
    if (moves > 0) setHint(`Welcome back — ${matched.size / 2} of ${pairsOf(size)} pairs found. Flip a card to resume the clock.`)
  } else newGame()
  // layout once the shell is in the DOM for real measurements
  later(() => { if (alive) layout() }, 0)

  loadP = loadStore()
  await loadP
  if (!alive) return
  loadBoard()
}
