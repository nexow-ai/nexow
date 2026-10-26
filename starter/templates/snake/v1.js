// nexow:mobile-ready
// Snake: swipe (or arrow keys) to steer, speed ramps up with every apple, golden apples
// that vanish, two modes (Classic walls / Portal wrap-around). Smooth interpolated canvas
// rendering in one rAF loop that idles when nothing moves. Best score per mode, lifetime
// stats and recent runs in ctx.store ('best:classic', 'best:portal', 'stats', 'runs'); mode and
// an unfinished run in ctx.state; leaderboard via ctx.usage when the widget is published.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'snk'
  root.innerHTML = ''

  const NUM = new Intl.NumberFormat('en-US')
  const n = (v) => NUM.format(Math.round(v || 0))
  const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const dur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const svg = (inner, size = 20, sw = 2.2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    pause: '<path d="M9 5v14M15 5v14"/>',
    play: '<path d="M7 5l12 7-12 7z" fill="currentColor"/>',
    crown: '<path d="M3 7l4 4 5-6 5 6 4-4-2 11H5z"/>',
    bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
    swipe: '<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>',
    logo: '<path d="M5 18c0-3 3-3 5-3s5 0 5-3-3-3-5-3-5 0-5-3 3-3 6-3" stroke-width="3.2"/><circle cx="17.5" cy="6" r="1.6" fill="currentColor" stroke="none"/>'
  }

  const COLS = 15; const ROWS = 19
  const BASE = 6.5; const RAMP = 0.26; const MAXS = 16
  const GOLD_MS = 6500
  const MODES = { classic: { label: 'Classic', desc: 'Walls end the run' }, portal: { label: 'Portal', desc: 'Edges wrap around' } }
  const speedOf = (apples) => Math.min(MAXS, BASE + apples * RAMP)
  const multOf = (sp) => sp / BASE

  // ── Styles (scoped + shielded against the injected mobile CSS) ────────────
  const style = document.createElement('style')
  style.textContent = `
#root.snk{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important}
#root.snk *{overflow-wrap:normal}
#root.snk svg,#root.snk canvas{max-height:none!important;max-width:none!important}
#snk-app{--l1:#a3e635;--l2:#2dd4bf;--apple:#ff4d5e;--gold:#fbbf24;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;overflow:clip;color:var(--tx);background:var(--page);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#snk-app.light{--page:color-mix(in srgb,var(--tbg) 86%,#e3edcf);--card:var(--tbg);--line:transparent;--shadow:0 1px 2px rgba(40,70,10,.06),0 10px 26px -12px rgba(40,70,10,.24);--soft:rgba(54,83,20,.075);--ac:#3f6212;--frame:#d5e2bd}
#snk-app.dark{--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 91%,#fff);--line:rgba(255,255,255,.08);--shadow:none;--soft:rgba(255,255,255,.07);--ac:#bef264;--frame:rgba(190,242,100,.14)}
#snk-app .mut{color:color-mix(in srgb,var(--tx) 58%,transparent)}
#snk-app button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s}
#snk-app button:active{transform:scale(.96)}
#snk-app button:disabled{opacity:.42;cursor:default}
#snk-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#snk-app .hdr{display:flex;align-items:center;gap:10px;margin-bottom:10px;min-height:42px}
#snk-app .brand{display:flex;align-items:center;gap:9px;flex:1;min-width:0}
#snk-app .glyph{width:36px;height:36px;flex:0 0 36px;border-radius:12px;display:grid;place-items:center;color:#0b2a12;background:linear-gradient(135deg,var(--l1),var(--l2));box-shadow:0 6px 16px -6px color-mix(in srgb,var(--l2) 75%,transparent)}
#snk-app .brand b{font-size:22px;font-weight:850;letter-spacing:-.035em;white-space:nowrap}
#snk-app .seg{display:flex;padding:3px;border-radius:14px;background:var(--soft);gap:2px}
#root.snk #snk-app .seg button{min-height:36px!important;min-width:0!important;padding:0 13px;border-radius:11px;font-size:14px!important;font-weight:700;white-space:nowrap;color:color-mix(in srgb,var(--tx) 62%,transparent)}
#snk-app .seg button.on{background:var(--card);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#snk-app.dark .seg button.on{background:color-mix(in srgb,var(--tbg) 78%,#fff)}
#snk-app .hud{display:grid;grid-template-columns:1.2fr 1fr 1fr;gap:8px;margin-bottom:10px}
#snk-app [hidden]{display:none!important}
#snk-app .tile{position:relative;min-width:0;border-radius:18px;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);padding:7px 12px;display:flex;flex-direction:column;justify-content:center}
#snk-app .tile span{font-size:11px;font-weight:750;letter-spacing:.07em;text-transform:uppercase;white-space:nowrap}
#snk-app .tile b{font-size:22px;font-weight:850;letter-spacing:-.03em;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#snk-app .tile.sc b{font-size:26px;color:var(--ac)}
#snk-app .spd{display:flex;align-items:flex-end;gap:8px}
#snk-app .gauge{flex:1;display:flex;align-items:flex-end;gap:2px;height:20px;margin-bottom:4px;min-width:0}
#snk-app .gauge i{flex:1;border-radius:3px;background:var(--soft);transition:background .3s}
#snk-app .gauge i.on{background:linear-gradient(180deg,var(--l1),var(--l2))}
#snk-app .gauge i.hot{background:linear-gradient(180deg,#fde047,#fb7185)}
#root.snk #snk-app .pz{display:inline-flex;align-items:center;gap:7px;min-height:42px!important;min-width:0!important;padding:0 16px 0 13px;border-radius:14px;font-size:15px!important;font-weight:750;white-space:nowrap;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow)}
#snk-app .stage{position:relative;display:flex;justify-content:center;touch-action:pan-y;-webkit-user-select:none;user-select:none}
#snk-app .board{position:relative;flex:0 0 auto;border-radius:22px;padding:5px;background:var(--frame);box-shadow:var(--shadow)}
#snk-app.dark .board{box-shadow:0 0 0 1px rgba(190,242,100,.08),0 18px 50px -24px rgba(45,212,191,.35)}
#root.snk #snk-app canvas.bd{display:block;border-radius:17px}
#snk-app .stage.live,#snk-app .stage.live *{touch-action:none}
#snk-app .board.shake{animation:snk-shake .42s ease}
#snk-app .ov{position:absolute;inset:5px;border-radius:17px;display:flex;align-items:center;justify-content:center;pointer-events:none;z-index:3}
#snk-app .ov>div{pointer-events:auto;text-align:center;padding:20px 22px;border-radius:22px;max-width:86%;background:color-mix(in srgb,var(--card) 80%,transparent);backdrop-filter:blur(10px) saturate(1.2);-webkit-backdrop-filter:blur(10px) saturate(1.2);border:1px solid color-mix(in srgb,var(--tx) 8%,transparent);box-shadow:0 20px 40px -18px rgba(0,0,0,.35);animation:snk-in .35s cubic-bezier(.2,.9,.3,1.2) both}
#snk-app .ov h2{margin:0 0 4px;font-size:30px;font-weight:900;letter-spacing:-.045em;line-height:1.05}
#snk-app .ov h2 em{font-style:normal;background:linear-gradient(135deg,#65a30d,#0d9488);-webkit-background-clip:text;background-clip:text;color:transparent}
#snk-app.dark .ov h2 em{background-image:linear-gradient(135deg,var(--l1),var(--l2))}
#snk-app .ov p{margin:0 0 14px;font-size:14.5px;line-height:1.38}
#snk-app .ov .chip{display:inline-flex;align-items:center;gap:6px;margin:0 0 14px;padding:5px 11px;border-radius:999px;font-size:13px;font-weight:750;background:var(--soft);white-space:nowrap}
#snk-app .ov.home{align-items:flex-end;padding-bottom:14px}
#snk-app.compact .ov.home{padding-bottom:8px}
#snk-app .ov.ghost>div{background:transparent;border:0;box-shadow:none;backdrop-filter:none;-webkit-backdrop-filter:none;color:var(--tx)}
#snk-app .swp{display:inline-grid;place-items:center;width:62px;height:62px;border-radius:50%;margin-bottom:8px;color:#0b2a12;background:linear-gradient(135deg,var(--l1),var(--l2));box-shadow:0 0 0 0 color-mix(in srgb,var(--l2) 60%,transparent);animation:snk-pulse 1.6s ease-out infinite}
#snk-app .ov.ghost b{display:block;font-size:17px;font-weight:800;text-shadow:0 1px 10px var(--page)}
#root.snk #snk-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:50px;min-width:44px;padding:0 24px;border-radius:16px;font-size:16px!important;font-weight:780;white-space:nowrap}
#snk-app .btn.pri{color:#0b2a12;background:linear-gradient(135deg,var(--l1),var(--l2));box-shadow:0 10px 24px -10px color-mix(in srgb,var(--l2) 85%,transparent)}
#snk-app .btn.sec{background:var(--soft)}
#snk-app .chip svg,#snk-app button svg,#snk-app h3 svg{flex:none}
#snk-app .row{display:flex;gap:8px;justify-content:center;flex-wrap:wrap}
#snk-app .hint{display:flex;align-items:center;justify-content:center;gap:8px;text-align:center;font-size:13.5px;margin:12px 0 14px;min-height:20px;white-space:nowrap}
#snk-app .hint i{width:6px;height:6px;border-radius:50%;background:var(--ac);flex:0 0 6px;font-style:normal}
#snk-app .card{background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:22px;padding:16px;margin-bottom:12px;animation:snk-up .45s ease both}
#snk-app .card h3{margin:0 0 12px;font-size:15px;font-weight:780;display:flex;align-items:center;gap:8px}
#snk-app .card h3 small{margin-left:auto;font-size:12.5px;font-weight:650}
#snk-app .spark{display:block;width:100%;height:74px;margin:0 0 12px}
#snk-app .stats{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
#snk-app .stats div{background:var(--soft);border-radius:14px;padding:9px 8px;min-width:0}
#snk-app .stats b{display:block;font-size:18px;font-weight:850;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#snk-app .stats span{display:block;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#snk-app .empty{display:flex;gap:12px;align-items:center;padding:4px 0 2px}
#snk-app .empty .dots{display:flex;gap:4px;flex:0 0 auto}
#snk-app .empty .dots i{width:12px;height:12px;border-radius:4px;background:linear-gradient(135deg,var(--l1),var(--l2));opacity:calc(1 - var(--k) * .22)}
#snk-app .empty p{margin:0;font-size:14px;line-height:1.4}
#snk-app .how{display:flex;flex-direction:column;gap:10px}
#snk-app .how div{display:flex;align-items:center;gap:12px;font-size:14px;line-height:1.35}
#snk-app .how i{flex:0 0 30px;width:30px;height:30px;border-radius:10px;display:grid;place-items:center;background:var(--soft);font-style:normal}
#snk-app .dot{width:12px;height:12px;border-radius:50%}
#snk-app .lb{display:flex;flex-direction:column;gap:4px}
#snk-app .lr{display:flex;align-items:center;gap:10px;min-height:44px;padding:4px 8px;border-radius:12px;animation:snk-up .4s ease both;animation-delay:calc(var(--i) * 40ms)}
#snk-app .lr.me{background:color-mix(in srgb,var(--l1) 18%,transparent)}
#snk-app .rk{width:24px;height:24px;flex:0 0 24px;border-radius:50%;display:grid;place-items:center;font-weight:850;font-size:13px}
#snk-app .rk.m0{background:linear-gradient(135deg,#fde68a,#f59e0b);color:#4a2f00}#snk-app .rk.m1{background:linear-gradient(135deg,#e5e7eb,#9ca3af);color:#1f2937}#snk-app .rk.m2{background:linear-gradient(135deg,#fdba74,#c2410c);color:#fff}
#snk-app .av{width:32px;height:32px;border-radius:50%;flex:0 0 32px;display:grid;place-items:center;font-weight:800;font-size:14px;color:#0b2a12;background:linear-gradient(135deg,var(--l1),var(--l2));overflow:hidden}
#snk-app .av img{width:100%;height:100%;object-fit:cover}
#snk-app .nm{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:650;font-size:14.5px}
#snk-app .pts{font-weight:800;white-space:nowrap}
#snk-app .sk{border-radius:16px;background:linear-gradient(90deg,var(--soft),color-mix(in srgb,var(--tx) 10%,transparent),var(--soft));background-size:200% 100%;animation:snk-sh 1.3s linear infinite}
#snk-app .warn{font-size:13px;color:#be123c;text-align:center;margin:-6px 0 12px;line-height:1.5}
#root.snk #snk-app .retry{display:inline-flex;align-items:center;min-height:32px!important;min-width:0!important;padding:0 12px;margin-left:6px;border-radius:10px;font-size:13px!important;font-weight:750;color:var(--tx);background:var(--soft);white-space:nowrap}
#snk-app.dark .warn{color:#fda4af}
#snk-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#snk-app .scrim{position:absolute;inset:0;background:rgba(0,0,0,.42);opacity:0;transition:opacity .28s}
#root.snk #snk-app .sheet{max-width:none!important;max-height:92%!important}
#snk-app .sheet{position:relative;width:100%;overflow:auto;background:var(--card);border-radius:28px 28px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding:0 18px max(18px,env(safe-area-inset-bottom));text-align:center}
#snk-app.dark .sheet{background:color-mix(in srgb,var(--tbg) 86%,#fff)}
#snk-app .layer.open .scrim{opacity:1}
#snk-app .layer.open .sheet{transform:translateY(0)}
#snk-app .sheet.drag{transition:none}
#snk-app .grab{display:flex;justify-content:center;padding:8px 0 10px;touch-action:none}
#snk-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#snk-app .sheet h4{margin:2px 0 0;font-size:14px;font-weight:750;letter-spacing:.08em;text-transform:uppercase}
#snk-app .big{font-size:60px;font-weight:900;letter-spacing:-.05em;line-height:1;margin:6px 0 6px;background:linear-gradient(135deg,#65a30d,#0d9488);-webkit-background-clip:text;background-clip:text;color:transparent}
#snk-app.dark .big{background-image:linear-gradient(135deg,var(--l1),var(--l2))}
#snk-app .badge{display:inline-block;margin:2px 0 14px;padding:5px 12px;border-radius:999px;font-size:13px;font-weight:800;color:#3b1d00;background:linear-gradient(135deg,#fde047,#fb923c)}
#snk-app .sheet .sub{margin:0 0 14px;font-size:14.5px}
#snk-app .sheet .stats{margin-bottom:16px;text-align:left}
#snk-app .acts{display:flex;flex-direction:column;gap:8px}
#snk-app .confetti{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:40}
#snk-app.compact .hdr,#snk-app.compact .below{display:none}
#snk-app.compact .scroll{padding:8px 10px 8px}
#snk-app.compact .hud{margin-bottom:6px}
#snk-app.compact .tile{padding:4px 10px;border-radius:14px}
#snk-app.compact .tile b{font-size:18px}#snk-app.compact .tile.sc b{font-size:20px}
#snk-app.compact .gauge{height:16px}
#snk-app.compact .ov>div{padding:12px 14px;max-width:94%}
#snk-app.compact .ov h2{font-size:22px}#snk-app.compact .ov p{display:none}
#snk-app.compact .ov .chip{margin-bottom:8px}#snk-app.compact .ov .chip .cm{display:none}
#root.snk #snk-app.compact .btn{min-height:44px}
@keyframes snk-in{from{opacity:0;transform:scale(.92)}to{opacity:1;transform:none}}
@keyframes snk-up{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes snk-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes snk-pulse{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--l2) 55%,transparent)}100%{box-shadow:0 0 0 22px transparent}}
@keyframes snk-shake{15%{transform:translate(-6px,2px)}30%{transform:translate(5px,-3px)}45%{transform:translate(-4px,3px)}60%{transform:translate(3px,-1px)}80%{transform:translate(-1px,1px)}}
@media (prefers-reduced-motion:reduce){#snk-app *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'snk-app'
  root.append(style, app)

  // Palette for the canvas, per theme
  let P = {}
  function applyTheme() {
    const dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    app.classList.toggle('dark', dark); app.classList.toggle('light', !dark)
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
    P = dark
      ? { bg: '#0d1511', chk: '#111c16', wall: 'rgba(190,242,100,.32)', portal: 'rgba(45,212,191,.75)', head: [190, 242, 100], tail: [34, 211, 238], glow: 'rgba(163,230,53,.16)', sheen: 'rgba(255,255,255,.26)', eye: '#0b1a10', text: '#f7fee7', dark }
      : { bg: '#eef4e2', chk: '#e6eed6', wall: 'rgba(63,98,18,.28)', portal: 'rgba(13,148,136,.7)', head: [77, 140, 10], tail: [8, 145, 178], glow: 'rgba(77,124,15,.10)', sheen: 'rgba(255,255,255,.42)', eye: '#08210d', text: '#1a2e05', dark }
  }
  applyTheme()

  // ── Shell, painted before any await ──────────────────────────────────────
  app.innerHTML = `
    <div class="scroll" data-r="scroll">
      <div class="hdr">
        <div class="brand"><span class="glyph">${svg(IC.logo, 22)}</span><b>Snake</b></div>
        <button class="pz" data-act="pause" hidden></button>
        <div class="seg" role="tablist" aria-label="Mode" data-r="seg">${Object.entries(MODES).map(([k, m]) => `<button role="tab" data-mode="${k}">${m.label}</button>`).join('')}</div>
      </div>
      <div class="hud">
        <div class="tile sc"><span class="mut">Score</span><b data-r="score">0</b></div>
        <div class="tile"><span class="mut">Best</span><b data-r="best">—</b></div>
        <div class="tile"><span class="mut">Speed</span><div class="spd"><b data-r="mult">×1.0</b><div class="gauge" data-r="gauge">${'<i></i>'.repeat(5)}</div></div></div>
      </div>
      <div class="stage" data-r="stage" aria-label="Snake board: swipe or use the arrow keys to steer">
        <div class="board" data-r="board"><canvas class="bd" data-r="cv"></canvas><div class="ov" data-r="ov"></div></div>
      </div>
      <div class="hint mut" data-r="hint"><i></i><span data-r="hintT">Swipe anywhere on the board to steer.</span></div>
      <div class="below" data-r="below"><div class="card"><div class="sk" style="height:96px"></div></div></div>
    </div>`
  const el = {}
  app.querySelectorAll('[data-r]').forEach((x) => { el[x.dataset.r] = x })
  const cv = el.cv
  const g = cv.getContext('2d')

  // ── State ─────────────────────────────────────────────────────────────────
  let alive = true
  let mode = MODES[ctx.state?.mode] ? ctx.state.mode : 'classic'
  let phase = 'home' // home | ready | play | paused | dying | over
  let G = null // the player's run
  let A = null // attract-mode demo run
  let attractUntil = 0
  const best = { classic: { score: 0, length: 0, at: 0 }, portal: { score: 0, length: 0, at: 0 } }
  let stats = { games: 0, apples: 0, timeMs: 0, longest: 0 }
  let runs = []
  let loaded = false; let storeErr = ''; let loadFailed = false
  const bestDirty = new Set()
  let pend = { games: 0, apples: 0, timeMs: 0, longest: 0, runs: [] }
  let board = { entries: [], enabled: false }
  let sheet = null
  let cell = 20; let W = COLS * 20; let H = ROWS * 20; let dpr = 1
  let shakeUntil = 0; let deathAt = 0
  const parts = []; const floats = []
  let blinkAt = 0

  // ── Timers, tweens and the single rAF loop ────────────────────────────────
  const timers = new Map()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn() }, ms); timers.set(t, fn); return t }
  function flushTimers() { const fns = [...timers.values()]; for (const t of timers.keys()) clearTimeout(t); timers.clear(); fns.forEach((f) => { try { f() } catch {} }) }
  const tweens = new Map()
  function tween(key, from, to, apply, ms = 420) {
    if (reduced || ctx.paused || from === to) { tweens.delete(key); apply(to); return }
    tweens.set(key, { from, to, apply, ms, start: 0 }); kick()
  }
  let confetti = null
  let raf = 0; let last = 0
  const needsFrame = () => phase === 'play' || phase === 'dying' || (phase === 'home' && A && performance.now() < attractUntil) || parts.length || floats.length || tweens.size || confetti
  function loop(now) {
    const dt = last ? Math.min(100, now - last) : 16
    last = now
    for (const [k, t] of tweens) {
      if (!t.start) t.start = now
      const p = Math.min(1, (now - t.start) / t.ms)
      t.apply(t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3)))
      if (p >= 1) tweens.delete(k)
    }
    if (phase === 'play' && G) advance(G, dt, false)
    else if (phase === 'home' && A && now < attractUntil) advance(A, dt, true)
    stepFx(dt)
    draw(now)
    if (confetti) drawConfetti(now)
    raf = needsFrame() && !ctx.paused && alive ? requestAnimationFrame(loop) : 0
  }
  function kick() { if (!raf && !ctx.paused && alive) { last = 0; raf = requestAnimationFrame(loop) } }
  function settle() { for (const t of tweens.values()) t.apply(t.to); tweens.clear(); parts.length = 0; floats.length = 0; stopConfetti(); if (raf) cancelAnimationFrame(raf); raf = 0 }

  // ── Run model ─────────────────────────────────────────────────────────────
  const same = (a, b) => a[0] === b[0] && a[1] === b[1]
  const DIRS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }
  function makeRun(m, demo) {
    const c = [7, 12]
    const r = { mode: m, body: [c.slice(), c.slice(), c.slice()], oldTail: c.slice(), dir: [0, -1], queue: [], food: null, gold: null, apples: 0, score: 0, timeMs: 0, acc: 0, grow: 0, topSpeed: BASE, started: false, dead: false, demo: !!demo }
    if (demo) {
      // the menu card covers the lower board, so the demo lives in the top rows
      const y = 1 + Math.floor(Math.random() * 4); const right = Math.random() < 0.5
      r.body = Array.from({ length: 6 }, (_, i) => [right ? 7 - i : 7 + i, y])
      r.dir = right ? [1, 0] : [-1, 0]; r.oldTail = r.body[5].slice()
    }
    r.food = freeCell(r)
    return r
  }
  const demoRows = () => (app.classList.contains('compact') ? 5 : 7)
  function occupied(r) { const s = new Set(); for (const b of r.body) s.add(b[1] * COLS + b[0]); return s }
  function freeCell(r, avoid) {
    const occ = occupied(r)
    if (r.food) occ.add(r.food[1] * COLS + r.food[0])
    if (avoid) occ.add(avoid[1] * COLS + avoid[0])
    if (r.gold) occ.add(r.gold.y * COLS + r.gold.x)
    const free = []
    const lim = r.demo ? demoRows() * COLS : COLS * ROWS
    for (let i = 0; i < lim; i++) if (!occ.has(i)) free.push(i)
    if (!free.length && r.demo) for (let i = lim; i < COLS * ROWS; i++) if (!occ.has(i)) free.push(i)
    if (!free.length) return null
    const i = free[Math.floor(Math.random() * free.length)]
    return [i % COLS, Math.floor(i / COLS)]
  }
  const stepMs = (r) => 1000 / speedOf(r.apples)
  function nextHead(r, d) {
    let x = r.body[0][0] + d[0]; let y = r.body[0][1] + d[1]
    if (r.mode === 'portal') { x = (x + COLS) % COLS; y = (y + ROWS) % ROWS } else if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return null
    return [x, y]
  }
  function hitsSelf(r, p) {
    const lim = r.grow > 0 ? r.body.length : r.body.length - 1
    for (let i = 0; i < lim; i++) if (same(r.body[i], p)) return true
    return false
  }
  function advance(r, dt, demo) {
    r.acc += dt; if (!demo) r.timeMs += dt
    if (r.gold && r.timeMs > r.gold.until && !demo) { r.gold = null }
    if (demo && r.gold && performance.now() > r.gold.until) r.gold = null
    let step = demo ? 1000 / 9 : stepMs(r)
    let guard = 0
    while (r.acc >= step && !r.dead && guard++ < 4) {
      r.acc -= step
      if (demo) aiSteer(r)
      tick(r, demo)
      step = demo ? 1000 / 9 : stepMs(r)
    }
    if (r.acc > step) r.acc = step
  }
  function tick(r, demo) {
    let d = r.dir
    while (r.queue.length) { const q = r.queue.shift(); if (!(q[0] === -r.dir[0] && q[1] === -r.dir[1]) || r.body.length < 2 || same(r.body[0], r.body[1])) { d = q; break } }
    const p = nextHead(r, d)
    if (!p || hitsSelf(r, p)) { if (demo) { r.dead = true; resetDemo(); return } die(); return }
    r.dir = d
    const n = r.body.length
    r.oldTail = r.body[n - 1].slice()
    r.body.unshift(p)
    if (r.grow > 0) r.grow--; else r.body.pop()
    if (r.food && same(p, r.food)) {
      r.apples++
      const sp = speedOf(r.apples)
      const pts = Math.round(10 * multOf(sp))
      r.score += pts; r.grow += 1
      r.topSpeed = Math.max(r.topSpeed, sp)
      burstAt(p, [255, 77, 94], 14)
      if (!demo) { floatAt(p, '+' + pts); onScore() }
      r.food = freeCell(r)
      if (r.apples % 5 === 0 && !r.gold) {
        const gc = freeCell(r)
        if (gc) r.gold = { x: gc[0], y: gc[1], until: (demo ? performance.now() : r.timeMs) + GOLD_MS }
      }
      if (!demo) saveSnap()
    } else if (r.gold && p[0] === r.gold.x && p[1] === r.gold.y) {
      const pts = Math.round(50 * multOf(speedOf(r.apples)))
      r.score += pts; r.grow += 2; r.gold = null
      burstAt(p, [251, 191, 36], 26)
      if (!demo) { floatAt(p, '+' + pts, true); onScore() }
    }
    if (!demo) paintHint()
  }

  // Attract-mode pilot: greedy toward the apple, never into a pocket smaller than itself
  function reach(r, start) {
    const occ = occupied(r); occ.delete(r.body[r.body.length - 1][1] * COLS + r.body[r.body.length - 1][0])
    const seen = new Set([start[1] * COLS + start[0]]); const q = [start]; let cnt = 0
    while (q.length && cnt < 400) {
      const [x, y] = q.pop(); cnt++
      for (const d of Object.values(DIRS)) {
        let nx = x + d[0]; let ny = y + d[1]
        if (r.mode === 'portal') { nx = (nx + COLS) % COLS; ny = (ny + ROWS) % ROWS } else if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue
        const k = ny * COLS + nx
        if (seen.has(k) || occ.has(k)) continue
        seen.add(k); q.push([nx, ny])
      }
    }
    return cnt
  }
  function dist(r, a, b) {
    let dx = Math.abs(a[0] - b[0]); let dy = Math.abs(a[1] - b[1])
    if (r.mode === 'portal') { dx = Math.min(dx, COLS - dx); dy = Math.min(dy, ROWS - dy) }
    return dx + dy
  }
  function aiSteer(r) {
    const target = r.gold ? [r.gold.x, r.gold.y] : r.food
    let bestD = null; let bestS = -Infinity
    for (const d of Object.values(DIRS)) {
      if (r.body.length > 1 && !same(r.body[0], r.body[1]) && d[0] === -r.dir[0] && d[1] === -r.dir[1]) continue
      const p = nextHead(r, d)
      if (!p || hitsSelf(r, p)) continue
      const room = reach(r, p)
      let s = -(target ? dist(r, p, target) : 0) * 2
      if (room < r.body.length + 2) s -= 500
      s += Math.min(room, 60) * 0.05 + (same(d, r.dir) ? 0.4 : 0)
      if (s > bestS) { bestS = s; bestD = d }
    }
    if (bestD) r.queue = [bestD]
  }
  function resetDemo() {
    if (A) for (const b of A.body) if (Math.random() < 0.5) burstAt(b, P.tail, 2)
    A = makeRun(mode, true); A.started = true
  }

  // ── Effects ───────────────────────────────────────────────────────────────
  function burstAt(p, rgb, count) {
    if (reduced) return
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2; const v = 1.5 + Math.random() * 3.5
      parts.push({ x: p[0] + 0.5, y: p[1] + 0.5, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, decay: 1.6 + Math.random() * 1.4, s: 0.08 + Math.random() * 0.14, c: rgb })
    }
    if (parts.length > 260) parts.splice(0, parts.length - 260)
  }
  function floatAt(p, text, gold) { if (!reduced) floats.push({ x: Math.max(gold ? 2.6 : 1.2, Math.min(COLS - (gold ? 2.6 : 1.2), p[0] + 0.5)), y: Math.max(1.6, p[1] + 0.5), text, life: 1, gold }) }
  function stepFx(dt) {
    const s = dt / 1000
    for (let i = parts.length - 1; i >= 0; i--) {
      const q = parts[i]; q.x += q.vx * s; q.y += q.vy * s; q.vx *= 0.92; q.vy *= 0.92; q.life -= q.decay * s
      if (q.life <= 0) parts.splice(i, 1)
    }
    for (let i = floats.length - 1; i >= 0; i--) { const f = floats[i]; f.y -= 1.6 * s; f.life -= 1.15 * s; if (f.life <= 0) floats.splice(i, 1) }
  }

  // ── Layout & background ───────────────────────────────────────────────────
  const bgc = document.createElement('canvas')
  function layout() {
    const aw = el.stage.clientWidth || 358
    const ah = app.clientHeight || 700
    const compact = ah < 560
    app.classList.toggle('compact', compact)
    const reserve = compact ? 82 : 236
    const c = Math.max(8, Math.min((aw - 10) / COLS, (ah - reserve) / ROWS, 30))
    cell = Math.floor(c * 4) / 4
    W = Math.round(cell * COLS); H = Math.round(cell * ROWS)
    dpr = Math.min(3, window.devicePixelRatio || 1)
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr)
    cv.style.setProperty('width', W + 'px', 'important'); cv.style.setProperty('height', H + 'px', 'important')
    paintBg()
    draw(performance.now())
  }
  function paintBg() {
    bgc.width = cv.width; bgc.height = cv.height
    const b = bgc.getContext('2d'); b.setTransform(dpr, 0, 0, dpr, 0, 0)
    b.fillStyle = P.bg; b.fillRect(0, 0, W, H)
    b.fillStyle = P.chk
    for (let y = 0; y < ROWS; y++) for (let x = (y % 2); x < COLS; x += 2) b.fillRect(x * cell, y * cell, cell, cell)
    if (P.dark) {
      const rg = b.createRadialGradient(W / 2, H * 0.45, 10, W / 2, H / 2, Math.max(W, H) * 0.75)
      rg.addColorStop(0, 'rgba(163,230,53,.05)'); rg.addColorStop(1, 'rgba(0,0,0,.18)')
      b.fillStyle = rg; b.fillRect(0, 0, W, H)
    }
    // Edge treatment tells the mode at a glance: solid wall vs dashed portal
    b.lineWidth = 3
    if (mode === 'portal') { b.setLineDash([cell * 0.5, cell * 0.5]); b.strokeStyle = P.portal } else { b.setLineDash([]); b.strokeStyle = P.wall }
    roundRect(b, 1.5, 1.5, W - 3, H - 3, Math.max(8, cell * 0.72)); b.stroke()
    b.setLineDash([])
  }
  function roundRect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath() }

  // ── Drawing ───────────────────────────────────────────────────────────────
  const mix = (a, b, t) => `rgb(${Math.round(a[0] + (b[0] - a[0]) * t)},${Math.round(a[1] + (b[1] - a[1]) * t)},${Math.round(a[2] + (b[2] - a[2]) * t)})`
  const unwrap = (r, from, to) => {
    let dx = to[0] - from[0]; let dy = to[1] - from[1]
    if (r.mode === 'portal') { if (dx > COLS / 2) dx -= COLS; else if (dx < -COLS / 2) dx += COLS; if (dy > ROWS / 2) dy -= ROWS; else if (dy < -ROWS / 2) dy += ROWS }
    return [from[0] + dx, from[1] + dy]
  }
  function chainOf(r, a) {
    const b = r.body
    if (b.length < 2) return [[b[0][0] + 0.5, b[0][1] + 0.5]]
    const pts = []
    const u0 = unwrap(r, b[1], b[0])
    pts.push([b[1][0] + (u0[0] - b[1][0]) * a, b[1][1] + (u0[1] - b[1][1]) * a])
    let prev = b[1]; pts.push(prev.slice())
    for (let i = 2; i < b.length; i++) { prev = unwrap(r, prev, b[i]); pts.push(prev) }
    const ot = unwrap(r, prev, r.oldTail)
    pts.push([ot[0] + (prev[0] - ot[0]) * a, ot[1] + (prev[1] - ot[1]) * a])
    return pts.map((p) => [p[0] + 0.5, p[1] + 0.5])
  }
  function drawSnake(r, a, now) {
    const pts = chainOf(r, a)
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity
    for (const p of pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]) }
    const offs = []
    for (const ox of r.mode === 'portal' ? [-COLS, 0, COLS] : [0]) for (const oy of r.mode === 'portal' ? [-ROWS, 0, ROWS] : [0]) {
      if (x1 + ox < -1 || x0 + ox > COLS + 1 || y1 + oy < -1 || y0 + oy > ROWS + 1) continue
      offs.push([ox, oy])
    }
    const len = pts.length
    const w0 = 0.78; const w1 = 0.42
    const dead = r.dead
    const flash = dead && phase === 'dying' && Math.floor((now - deathAt) / 110) % 2 === 0
    g.save(); g.lineCap = 'round'; g.lineJoin = 'round'
    for (const [ox, oy] of offs) {
      const X = (p) => (p[0] + ox) * cell; const Y = (p) => (p[1] + oy) * cell
      // glow under the body
      g.beginPath(); g.moveTo(X(pts[0]), Y(pts[0])); for (let i = 1; i < len; i++) g.lineTo(X(pts[i]), Y(pts[i]))
      g.strokeStyle = P.glow; g.lineWidth = cell * (w0 + 0.42); g.stroke()
      const wAt = (k) => { const f = len - 1 - k; return cell * (f < 6 ? w1 + (w0 - w1) * Math.sqrt(f / 6) : w0) }
      // Tail to head, each segment = flat-ended quad + a round joint on its head side, so the
      // next (head-ward) segment covers the joint and colours step cleanly instead of in discs
      for (let i = len - 2; i >= 0; i--) {
        const span = Math.max(1, len - 2)
        const col = flash ? (P.dark ? '#fecdd3' : '#e11d48') : mix(P.head, P.tail, i / span)
        const ax = X(pts[i]); const ay = Y(pts[i]); const bx = X(pts[i + 1]); const by = Y(pts[i + 1])
        const wa = wAt(i); const wb = wAt(i + 1)
        g.fillStyle = flash ? col : mix(P.head, P.tail, Math.min(1, (i + 1) / span))
        if (i === len - 2) { g.beginPath(); g.arc(bx, by, wb / 2, 0, Math.PI * 2); g.fill() }
        const L = Math.hypot(bx - ax, by - ay)
        if (L > 0.01) {
          const nx = -(by - ay) / L; const ny = (bx - ax) / L
          if (!flash) { const lg = g.createLinearGradient(ax, ay, bx, by); lg.addColorStop(0, col); lg.addColorStop(1, mix(P.head, P.tail, Math.min(1, (i + 1) / span))); g.fillStyle = lg }
          g.beginPath(); g.moveTo(ax + nx * wa / 2, ay + ny * wa / 2); g.lineTo(bx + nx * wb / 2, by + ny * wb / 2); g.lineTo(bx - nx * wb / 2, by - ny * wb / 2); g.lineTo(ax - nx * wa / 2, ay - ny * wa / 2); g.closePath(); g.fill()
        }
        g.fillStyle = col; g.beginPath(); g.arc(ax, ay, wa / 2, 0, Math.PI * 2); g.fill()
      }
      // tube sheen
      g.beginPath(); g.moveTo(X(pts[0]) - cell * 0.1, Y(pts[0]) - cell * 0.12); for (let i = 1; i < Math.min(len - 3, 60); i++) g.lineTo(X(pts[i]) - cell * 0.1, Y(pts[i]) - cell * 0.12)
      g.strokeStyle = P.sheen; g.lineWidth = Math.max(1, cell * 0.11); g.stroke()
      drawHead(r, X(pts[0]), Y(pts[0]), now, dead, flash)
    }
    g.restore()
  }
  function drawHead(r, hx, hy, now, dead, flash) {
    const [dx, dy] = r.dir; const px = -dy; const py = dx
    g.fillStyle = flash ? (P.dark ? '#fecdd3' : '#e11d48') : mix(P.head, P.tail, 0)
    g.beginPath(); g.arc(hx, hy, cell * 0.47, 0, Math.PI * 2); g.fill()
    // tongue when an apple is straight ahead
    if (!dead && r.food && !reduced) {
      const ahead = (r.food[0] - r.body[0][0]) * dx + (r.food[1] - r.body[0][1]) * dy
      const side = Math.abs((r.food[0] - r.body[0][0]) * px + (r.food[1] - r.body[0][1]) * py)
      if (ahead > 0 && ahead <= 4 && side === 0 && Math.sin(now / 55) > 0.1) {
        const tx = hx + dx * cell * 0.4; const ty = hy + dy * cell * 0.4
        const ex = tx + dx * cell * 0.32; const ey = ty + dy * cell * 0.32
        g.strokeStyle = '#ff4d5e'; g.lineWidth = Math.max(1.2, cell * 0.07); g.lineCap = 'round'
        g.beginPath(); g.moveTo(tx, ty); g.lineTo(ex, ey)
        g.moveTo(ex, ey); g.lineTo(ex + (dx * 0.12 + px * 0.1) * cell, ey + (dy * 0.12 + py * 0.1) * cell)
        g.moveTo(ex, ey); g.lineTo(ex + (dx * 0.12 - px * 0.1) * cell, ey + (dy * 0.12 - py * 0.1) * cell)
        g.stroke()
      }
    }
    const blink = !dead && (now - blinkAt) % 3600 < 120
    for (const s of [1, -1]) {
      const ex = hx + dx * cell * 0.1 + px * cell * 0.2 * s; const ey = hy + dy * cell * 0.1 + py * cell * 0.2 * s
      if (dead) {
        g.strokeStyle = P.eye; g.lineWidth = Math.max(1.2, cell * 0.07); const k = cell * 0.08
        g.beginPath(); g.moveTo(ex - k, ey - k); g.lineTo(ex + k, ey + k); g.moveTo(ex + k, ey - k); g.lineTo(ex - k, ey + k); g.stroke()
      } else if (blink) {
        g.strokeStyle = P.eye; g.lineWidth = Math.max(1.2, cell * 0.07)
        g.beginPath(); g.moveTo(ex - px * cell * 0.09, ey - py * cell * 0.09); g.lineTo(ex + px * cell * 0.09, ey + py * cell * 0.09); g.stroke()
      } else {
        g.fillStyle = '#fff'; g.beginPath(); g.arc(ex, ey, cell * 0.13, 0, Math.PI * 2); g.fill()
        g.fillStyle = P.eye; g.beginPath(); g.arc(ex + dx * cell * 0.045, ey + dy * cell * 0.045, cell * 0.07, 0, Math.PI * 2); g.fill()
      }
    }
  }
  function drawApple(p, now) {
    const cx = (p[0] + 0.5) * cell; const cy = (p[1] + 0.5) * cell
    const s = reduced ? 1 : 1 + Math.sin(now / 260) * 0.06
    const r = cell * 0.36 * s
    g.fillStyle = 'rgba(0,0,0,.12)'; g.beginPath(); g.ellipse(cx, cy + r * 0.95, r * 0.75, r * 0.22, 0, 0, Math.PI * 2); g.fill()
    const gr = g.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r)
    gr.addColorStop(0, '#ff8a95'); gr.addColorStop(1, '#e8203a')
    g.fillStyle = gr; g.beginPath(); g.arc(cx - r * 0.22, cy, r * 0.82, 0, Math.PI * 2); g.arc(cx + r * 0.22, cy, r * 0.82, 0, Math.PI * 2); g.fill()
    g.strokeStyle = '#6b3f1d'; g.lineWidth = Math.max(1, cell * 0.06); g.lineCap = 'round'
    g.beginPath(); g.moveTo(cx, cy - r * 0.62); g.lineTo(cx + r * 0.1, cy - r * 1.05); g.stroke()
    g.fillStyle = '#22c55e'; g.beginPath(); g.ellipse(cx + r * 0.38, cy - r * 0.95, r * 0.34, r * 0.16, -0.5, 0, Math.PI * 2); g.fill()
    g.fillStyle = 'rgba(255,255,255,.55)'; g.beginPath(); g.ellipse(cx - r * 0.42, cy - r * 0.28, r * 0.16, r * 0.24, -0.5, 0, Math.PI * 2); g.fill()
  }
  function drawGold(gd, left, now) {
    const cx = (gd.x + 0.5) * cell; const cy = (gd.y + 0.5) * cell
    const k = Math.max(0, Math.min(1, left / GOLD_MS))
    const pulse = reduced ? 0 : Math.sin(now / 140) * 0.06
    const r = cell * (0.34 + pulse)
    g.fillStyle = 'rgba(251,191,36,.22)'; g.beginPath(); g.arc(cx, cy, cell * 0.62, 0, Math.PI * 2); g.fill()
    g.strokeStyle = '#f59e0b'; g.lineWidth = Math.max(1.5, cell * 0.09); g.lineCap = 'round'
    g.beginPath(); g.arc(cx, cy, cell * 0.56, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * k); g.stroke()
    const gr = g.createRadialGradient(cx - r * 0.3, cy - r * 0.35, r * 0.1, cx, cy, r)
    gr.addColorStop(0, '#fff7c2'); gr.addColorStop(1, '#f59e0b')
    g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill()
    if (left < 1800 && Math.floor(now / 120) % 2) { g.fillStyle = 'rgba(255,255,255,.45)'; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill() }
  }
  function draw(now) {
    if (!cv.width) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, W, H)
    g.drawImage(bgc, 0, 0, W, H)
    const r = phase === 'home' ? A : G
    if (r) {
      const a = phase === 'play' ? Math.min(1, r.acc / stepMs(r)) : phase === 'home' ? Math.min(1, r.acc / (1000 / 9)) : 1
      if (r.food) drawApple(r.food, now)
      if (r.gold) drawGold(r.gold, phase === 'home' ? r.gold.until - performance.now() : r.gold.until - r.timeMs, now)
      g.save()
      if (now < shakeUntil && !reduced) { const k = (shakeUntil - now) / 420; g.translate((Math.random() - 0.5) * 6 * k, (Math.random() - 0.5) * 6 * k) }
      drawSnake(r, a, now)
      g.restore()
    }
    for (const q of parts) {
      g.globalAlpha = Math.max(0, q.life); g.fillStyle = `rgb(${q.c[0]},${q.c[1]},${q.c[2]})`
      g.beginPath(); g.arc(q.x * cell, q.y * cell, q.s * cell * (0.5 + q.life * 0.5), 0, Math.PI * 2); g.fill()
    }
    g.globalAlpha = 1
    for (const f of floats) {
      g.globalAlpha = Math.min(1, f.life * 1.6)
      g.font = `850 ${Math.round(cell * (f.gold ? 0.95 : 0.78))}px -apple-system,BlinkMacSystemFont,"SF Pro Rounded",Inter,system-ui,sans-serif`
      g.textAlign = 'center'; g.textBaseline = 'middle'
      g.lineWidth = 3; g.strokeStyle = P.bg; g.strokeText(f.text, f.x * cell, f.y * cell - cell * 0.6)
      g.fillStyle = f.gold ? '#d97706' : (P.dark ? '#f7fee7' : '#3f6212'); g.fillText(f.text, f.x * cell, f.y * cell - cell * 0.6)
    }
    g.globalAlpha = 1
  }

  // ── HUD ───────────────────────────────────────────────────────────────────
  let scoreShown = 0; let bestShown = 0
  function paintHud() {
    const s = G && phase !== 'home' ? G.score : 0
    tween('score', scoreShown, s, (v) => { el.score.textContent = n(v) }); scoreShown = s
    const b = Math.max(best[mode].score, phase !== 'home' && G ? G.score : 0)
    tween('best', bestShown, b, (v) => { el.best.textContent = b ? n(v) : '—' }); bestShown = b
    const sp = G && phase !== 'home' ? speedOf(G.apples) : BASE
    const k = (sp - BASE) / (MAXS - BASE)
    el.mult.textContent = '×' + multOf(sp).toFixed(1)
    el.gauge.querySelectorAll('i').forEach((x, i) => { x.className = k >= i / 5 ? (i >= 3 ? 'on hot' : 'on') : ''; x.style.height = 36 + i * 16 + '%' })
    const pz = app.querySelector('[data-act=pause]')
    const running = phase === 'play' || phase === 'paused' || phase === 'ready'
    pz.hidden = !(phase === 'play' || phase === 'paused'); el.seg.hidden = running
    const pk = phase === 'play' ? 'p' : 'r'
    if (pz.dataset.k !== pk) { pz.dataset.k = pk; pz.innerHTML = phase === 'play' ? `${svg(IC.pause, 16, 2.8)}Pause` : `${svg(IC.play, 15)}Resume` }
    el.seg.querySelectorAll('button').forEach((x) => { x.classList.toggle('on', x.dataset.mode === mode); x.setAttribute('aria-selected', x.dataset.mode === mode); x.disabled = phase !== 'home' && phase !== 'over' })
  }
  function onScore() {
    paintHud()
    if (G.score > best[mode].score && best[mode].score > 0 && !G.beatBest) { G.beatBest = true; floatAt(G.body[0], 'New best!', true) }
  }
  let hintKey = ''
  function paintHint() {
    let t
    if (phase === 'play' || phase === 'paused' || phase === 'ready') t = `${n(G.apples)} ${G.apples === 1 ? 'apple' : 'apples'} · length ${n(G.body.length + G.grow)} · ${dur(G.timeMs)}`
    else t = mode === 'portal' ? 'Portal: slip off one edge, come back on the other.' : 'Swipe anywhere on the board to steer.'
    if (t !== hintKey) { hintKey = t; el.hintT.textContent = t }
  }

  // ── Overlays on the board ─────────────────────────────────────────────────
  function paintOverlay() {
    const ov = el.ov
    ov.className = 'ov'
    if (phase === 'home') {
      const b = best[mode].score
      ov.className = 'ov home'
      ov.innerHTML = `<div><h2><em>Snake</em></h2><p class="mut">Swipe to steer. Eat to grow.<br>Every apple makes it faster.</p>
        <div class="chip">${b ? `${svg(IC.crown, 14)}Best ${n(b)}<span class="cm"> · ${MODES[mode].label}</span>` : MODES[mode].desc}</div><br>
        <button class="btn pri" data-act="play">${svg(IC.play, 16)}Play</button></div>`
    } else if (phase === 'ready') {
      ov.className = 'ov ghost'
      ov.innerHTML = `<div><span class="swp">${svg(IC.swipe, 28, 2)}</span><b>${G.started ? 'Swipe to resume' : 'Swipe to start'}</b></div>`
    } else if (phase === 'paused') {
      ov.innerHTML = `<div><h2>Paused</h2><p class="mut">${n(G.score)} pts · length ${n(G.body.length + G.grow)} · ${dur(G.timeMs)}</p>
        <div class="row"><button class="btn pri" data-act="resume">${svg(IC.play, 16)}Resume</button><button class="btn sec" data-act="end">End run</button></div></div>`
    } else ov.innerHTML = ''
  }
  function setPhase(p) { phase = p; el.stage.classList.toggle('live', p === 'ready' || p === 'play' || p === 'dying'); paintOverlay(); paintHud(); paintHint() }

  // ── Flow ──────────────────────────────────────────────────────────────────
  function goHome() {
    closeSheet(true)
    G = null; ctx.setState({ game: null })
    resetDemo(); attractUntil = performance.now() + 45000
    setPhase('home'); kick()
  }
  function startRun() {
    closeSheet(true)
    G = makeRun(mode); G.beatBest = false
    floats.length = 0
    try { el.scroll.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }) } catch {}
    setPhase('ready'); draw(performance.now())
  }
  function go(dir) {
    if (!G) return
    if (phase === 'ready') {
      const d = DIRS[dir]
      if (G.started && d[0] === -G.dir[0] && d[1] === -G.dir[1] && !same(G.body[0], G.body[1])) G.queue = []
      else G.queue = [d]
      G.started = true; G.acc = stepMs(G) * 0.6
      setPhase('play'); kick(); return
    }
    if (phase !== 'play') return
    const d = DIRS[dir]
    const lastD = G.queue.length ? G.queue[G.queue.length - 1] : G.dir
    if (same(d, lastD)) return
    if (d[0] === -lastD[0] && d[1] === -lastD[1] && G.body.length > 1 && !same(G.body[0], G.body[1])) return
    if (G.queue.length < 3) G.queue.push(d)
  }
  function pauseRun() {
    if (phase !== 'play') return
    setPhase('paused'); saveSnap(); draw(performance.now())
  }
  function resumeRun() { if (phase === 'paused') setPhase('ready') }
  function die() {
    G.dead = true; deathAt = performance.now(); shakeUntil = deathAt + 420
    ctx.setState({ game: null })
    for (let i = 0; i < G.body.length; i += 2) burstAt(G.body[i], P.tail, 2)
    burstAt(G.body[0], [255, 77, 94], 18)
    if (!reduced) { el.board.classList.remove('shake'); void el.board.offsetWidth; el.board.classList.add('shake') }
    setPhase('dying')
    later(finishRun, reduced ? 120 : 820)
  }
  function finishRun() {
    if (!alive || !G || phase !== 'dying') return
    const r = G
    const prevBest = best[mode].score
    const record = r.score > prevBest && r.score > 0
    const len = r.body.length + r.grow
    if (record) { best[mode] = { score: r.score, length: len, at: Date.now() }; bestDirty.add(mode) }
    const entry = { s: r.score, m: mode, len, at: Date.now() }
    stats = { games: stats.games + 1, apples: stats.apples + r.apples, timeMs: stats.timeMs + r.timeMs, longest: Math.max(stats.longest, len) }
    runs = [...runs, entry].slice(-30)
    if (!loaded || loadFailed) {
      // records not in hand yet: keep this run as a delta, added to the stored totals once they load
      pend.games++; pend.apples += r.apples; pend.timeMs += r.timeMs; pend.longest = Math.max(pend.longest, len); pend.runs.push(entry)
    }
    persist()
    setPhase('over')
    draw(performance.now())
    paintBelow()
    openSheet(`
      <h4 class="mut">${MODES[mode].label} · run over</h4>
      <div class="big">${n(r.score)}</div>
      ${record ? `<div class="badge">New best${prevBest ? ` · beat ${n(prevBest)}` : ''}!</div>` : `<p class="sub mut">${prevBest ? `Best ${n(prevBest)} · ${r.score >= prevBest * 0.8 ? 'so close!' : 'keep going'}` : 'No apples this time. Grab one to score.'}</p>`}
      <div class="stats">
        <div><b>${n(len)}</b><span class="mut">length</span></div>
        <div><b>${n(r.apples)}</b><span class="mut">apples</span></div>
        <div><b>${dur(r.timeMs)}</b><span class="mut">time</span></div>
        <div><b>×${multOf(r.topSpeed).toFixed(1)}</b><span class="mut">top speed</span></div>
      </div>
      <div class="acts"><button class="btn pri" data-a="again">${svg(IC.play, 16)}Play again</button><button class="btn sec" data-a="home">Back to menu</button></div>`,
    { again: () => startRun(), home: () => goHome() }, () => goHome())
    if (record) burst()
  }
  function saveSnap() {
    if (!G || !G.started || G.dead) return
    ctx.setState({ game: { mode: G.mode, body: G.body, dir: G.dir, food: G.food, gold: G.gold ? { x: G.gold.x, y: G.gold.y, left: Math.max(0, G.gold.until - G.timeMs) } : null, apples: G.apples, score: G.score, timeMs: Math.round(G.timeMs), grow: G.grow, topSpeed: G.topSpeed } })
  }
  function loadSnap(s) {
    if (!s || !MODES[s.mode] || !Array.isArray(s.body) || s.body.length < 1 || s.body.length > COLS * ROWS) return null
    const ok = (p) => Array.isArray(p) && Number.isInteger(p[0]) && Number.isInteger(p[1]) && p[0] >= 0 && p[1] >= 0 && p[0] < COLS && p[1] < ROWS
    if (!s.body.every(ok) || !ok(s.food) || !Array.isArray(s.dir)) return null
    const d = Object.values(DIRS).find((x) => same(x, s.dir)); if (!d) return null
    const r = makeRun(s.mode)
    Object.assign(r, { body: s.body.map((p) => p.slice()), dir: d, food: s.food.slice(), apples: Math.max(0, s.apples | 0), score: Math.max(0, Number(s.score) || 0), timeMs: Math.max(0, Number(s.timeMs) || 0), grow: Math.max(0, s.grow | 0), topSpeed: Number(s.topSpeed) || BASE, started: true })
    r.oldTail = r.body[r.body.length - 1].slice()
    if (s.gold && ok([s.gold.x, s.gold.y]) && s.gold.left > 0) r.gold = { x: s.gold.x, y: s.gold.y, until: r.timeMs + Math.min(GOLD_MS, s.gold.left) }
    return r
  }

  // ── Persistence ───────────────────────────────────────────────────────────
  async function persist() {
    if (!loaded || loadFailed) { await reload(); if (!alive) return; if (loadFailed) { storeErr = "Records are offline, so this run wasn't saved yet."; paintBelow(); return } }
    const jobs = [ctx.store.put('stats', { ...stats, updatedAt: Date.now() }), ctx.store.put('runs', { items: runs })]
    const dirty = [...bestDirty]
    for (const k of dirty) jobs.push(ctx.store.put('best:' + k, best[k]))
    try { await Promise.all(jobs); storeErr = ''; dirty.forEach((k) => bestDirty.delete(k)) } catch (e) { storeErr = `Couldn't save your run: ${e?.message || 'storage error'}` ; if (alive) paintBelow() }
    try {
      const ok = await ctx.usage?.record?.({ classic: best.classic.score, portal: best.portal.score })
      if (ok && alive) loadBoard()
    } catch {}
  }
  async function loadBoard() {
    try {
      const list = await ctx.usage?.list?.({ limit: 100 })
      if (!alive) return
      board = { entries: Array.isArray(list) ? list : [], enabled: Array.isArray(list) && list.length > 0 }
    } catch { board = { entries: [], enabled: false } }
    if (alive) paintBelow()
  }

  // ── Below the board: runs, leaderboard, how to play ───────────────────────
  function sparkline(items) {
    const vals = items.map((x) => x.s)
    const max = Math.max(10, ...vals); const w = 320; const h = 74; const pad = 6
    const xs = (i) => pad + (vals.length === 1 ? (w - pad * 2) / 2 : (i * (w - pad * 2)) / (vals.length - 1))
    const ys = (v) => h - pad - (v / max) * (h - pad * 2 - 8)
    const line = vals.map((v, i) => `${i ? 'L' : 'M'}${xs(i).toFixed(1)},${ys(v).toFixed(1)}`).join('')
    const bi = vals.indexOf(Math.max(...vals))
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="snk-gl" x1="0" x2="1"><stop offset="0" stop-color="#84cc16"/><stop offset="1" stop-color="#14b8a6"/></linearGradient>
      <linearGradient id="snk-ga" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#84cc16" stop-opacity=".28"/><stop offset="1" stop-color="#14b8a6" stop-opacity="0"/></linearGradient></defs>
      ${vals.length > 1 ? `<path d="${line}L${xs(vals.length - 1).toFixed(1)},${h}L${xs(0).toFixed(1)},${h}Z" fill="url(#snk-ga)"/>` : ''}
      <path d="${line}" fill="none" stroke="url(#snk-gl)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
      <circle cx="${xs(bi).toFixed(1)}" cy="${ys(vals[bi]).toFixed(1)}" r="4.5" fill="#fbbf24" stroke="var(--card)" stroke-width="2" vector-effect="non-scaling-stroke"/>
      <circle cx="${xs(vals.length - 1).toFixed(1)}" cy="${ys(vals[vals.length - 1]).toFixed(1)}" r="4" fill="#14b8a6" stroke="var(--card)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`
  }
  function paintBelow() {
    if (!loaded) return
    const mine = runs.filter((r) => r.m === mode).slice(-16)
    const b = best[mode]
    const lastRun = mine[mine.length - 1]
    let html = storeErr ? `<div class="warn">${esc(storeErr)}${loadFailed ? ' <button class="retry" data-act="retry">Retry</button>' : ''}</div>` : ''
    html += `<div class="card"><h3>Your runs<small class="mut">${MODES[mode].label}${lastRun ? ` · last ${DATE.format(new Date(lastRun.at))}` : ''}</small></h3>
      ${mine.length ? sparkline(mine) : `<div class="empty"><div class="dots">${[0, 1, 2, 3].map((k) => `<i style="--k:${k}"></i>`).join('')}</div><p class="mut">No ${MODES[mode].label.toLowerCase()} runs yet. Tap Play and your scores will chart here.</p></div><div style="height:12px"></div>`}
      <div class="stats">
        <div><b>${b.score ? n(b.score) : '—'}</b><span class="mut">best</span></div>
        <div><b>${n(stats.games)}</b><span class="mut">games</span></div>
        <div><b>${n(stats.apples)}</b><span class="mut">apples</span></div>
        <div><b>${stats.longest ? n(stats.longest) : '—'}</b><span class="mut">longest</span></div>
      </div></div>`
    if (board.enabled) {
      const me = ctx.user?.id
      const rows = board.entries.map((e) => ({ ...e, sc: Number(e?.data?.[mode]) })).filter((e) => Number.isFinite(e.sc) && e.sc > 0).sort((a, c) => c.sc - a.sc).slice(0, 10)
      if (rows.length) {
        html += `<div class="card"><h3>${svg(IC.crown, 18)}Leaderboard<small class="mut">${MODES[mode].label}</small></h3><div class="lb">${rows.map((e, i) => {
          const nm = e.name || e.username || 'Player'
          const av = e.avatarUrl ? `<img src="${esc(ctx.image ? ctx.image(e.avatarUrl) : e.avatarUrl)}" alt="" loading="lazy" decoding="async">` : esc(nm.charAt(0).toUpperCase())
          return `<div class="lr${e.userId === me ? ' me' : ''}" style="--i:${i}"><span class="rk${i < 3 ? ' m' + i : ' mut'}">${i + 1}</span><span class="av">${av}</span><span class="nm">${esc(nm)}${e.userId === me ? ' <span class="mut">(you)</span>' : ''}</span><span class="pts">${n(e.sc)}</span></div>`
        }).join('')}</div></div>`
      }
    }
    html += `<div class="card"><h3>How it works</h3><div class="how">
      <div><i><span class="dot" style="background:#ff4d5e"></span></i><span>Apple: <b>+10</b> × speed, and one more segment.</span></div>
      <div><i><span class="dot" style="background:#fbbf24;box-shadow:0 0 0 3px rgba(251,191,36,.3)"></span></i><span>Every 5th bite drops a golden apple: <b>+50</b> × speed. It fades in 6&nbsp;s.</span></div>
      <div><i style="color:var(--ac)">${svg(IC.bolt, 16)}</i><span>Speed climbs with each bite, up to&nbsp;×${multOf(MAXS).toFixed(1)}.</span></div>
    </div></div>`
    el.below.innerHTML = html
  }

  // ── Sheet ─────────────────────────────────────────────────────────────────
  function openSheet(html, actions, onDismiss) {
    closeSheet(true)
    const layer = document.createElement('div'); layer.className = 'layer'
    layer.innerHTML = `<div class="scrim"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"><span></span></div>${html}</div>`
    app.appendChild(layer)
    const panel = layer.querySelector('.sheet')
    void layer.offsetHeight; layer.classList.add('open')
    const s = { layer, panel, onDismiss }
    layer.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]')
      if (b) { actions[b.dataset.a]?.(); return }
      if (e.target.classList.contains('scrim')) closeSheet(false, true)
    })
    let sy = 0; let dy = 0; let drag = false
    panel.addEventListener('pointerdown', (e) => { if (!e.target.closest('.grab')) return; drag = true; sy = e.clientY; dy = 0; panel.classList.add('drag'); try { panel.setPointerCapture(e.pointerId) } catch {} })
    panel.addEventListener('pointermove', (e) => { if (!drag) return; dy = Math.max(0, e.clientY - sy); panel.style.transform = `translateY(${dy}px)` })
    const up = () => { if (!drag) return; drag = false; panel.classList.remove('drag'); if (dy > 80) closeSheet(false, true); else panel.style.transform = '' }
    panel.addEventListener('pointerup', up); panel.addEventListener('pointercancel', up)
    sheet = s
  }
  function closeSheet(instant, dismissed) {
    const s = sheet; if (!s) return
    sheet = null
    s.layer.classList.remove('open'); s.panel.style.transform = ''
    if (instant || reduced) s.layer.remove(); else later(() => s.layer.remove(), 340)
    if (dismissed) s.onDismiss?.()
  }

  // ── Confetti for a new best (canvas, stops on its own) ────────────────────
  function burst() {
    if (reduced || ctx.paused) return
    stopConfetti()
    const c = document.createElement('canvas'); c.className = 'confetti'
    const d = Math.min(2, window.devicePixelRatio || 1)
    const w = app.clientWidth; const h = app.clientHeight
    c.width = w * d; c.height = h * d
    app.appendChild(c)
    const cg = c.getContext('2d'); cg.scale(d, d)
    const cols = ['#a3e635', '#2dd4bf', '#fbbf24', '#ff4d5e', '#22d3ee', '#84cc16']
    const ps = Array.from({ length: 120 }, () => ({ x: w / 2 + (Math.random() - 0.5) * 80, y: h * 0.5, vx: (Math.random() - 0.5) * 13, vy: -Math.random() * 14 - 4, s: 5 + Math.random() * 6, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.35, c: cols[Math.floor(Math.random() * cols.length)] }))
    confetti = { c, cg, ps, t0: 0, w, h }
    kick()
  }
  function drawConfetti(now) {
    const k = confetti
    if (!k.t0) k.t0 = now
    const life = (now - k.t0) / 2400
    k.cg.clearRect(0, 0, k.w, k.h)
    if (life >= 1) { stopConfetti(); return }
    k.cg.globalAlpha = Math.min(1, (1 - life) * 2.5)
    for (const p of k.ps) {
      p.vy += 0.38; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.rot += p.vr
      k.cg.save(); k.cg.translate(p.x, p.y); k.cg.rotate(p.rot); k.cg.fillStyle = p.c; k.cg.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); k.cg.restore()
    }
  }
  function stopConfetti() { if (confetti) { confetti.c.remove(); confetti = null } }

  // ── Input: swipe-and-hold steering on the whole stage, keys ───────────────
  let sw = null
  const dirOf = (dx, dy) => (Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up'))
  el.stage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') || (e.pointerType === 'mouse' && e.button !== 0)) return
    if (phase === 'home') { attractUntil = performance.now() + 45000; kick() }
    sw = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false }
    try { el.stage.setPointerCapture(e.pointerId) } catch {}
  })
  el.stage.addEventListener('pointermove', (e) => {
    if (!sw || e.pointerId !== sw.id) return
    const dx = e.clientX - sw.x; const dy = e.clientY - sw.y
    if (Math.hypot(dx, dy) >= 18) { sw.moved = true; go(dirOf(dx, dy)); sw.x = e.clientX; sw.y = e.clientY }
  })
  const endSwipe = (e) => {
    if (!sw || e.pointerId !== sw.id) return
    if (!sw.moved && e.type === 'pointerup' && phase === 'ready') go(G.started ? Object.keys(DIRS).find((k) => same(DIRS[k], G.dir)) : 'up')
    sw = null
  }
  el.stage.addEventListener('pointerup', endSwipe)
  el.stage.addEventListener('pointercancel', endSwipe)
  el.stage.addEventListener('touchmove', (e) => { if (phase === 'ready' || phase === 'play' || phase === 'dying') e.preventDefault() }, { passive: false })
  const KEYS = { arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right', w: 'up', s: 'down', a: 'left', d: 'right', z: 'up', q: 'left' }
  const onKey = (e) => {
    if (e.target.closest?.('input,textarea,select')) return
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (sheet) { if (e.key === 'Escape') closeSheet(false, true); else if (e.key === 'Enter') startRun(); return }
    const k = String(e.key || '').toLowerCase()
    if (KEYS[k]) {
      e.preventDefault()
      if (phase === 'home') { startRun(); go(KEYS[k]) } else go(KEYS[k])
    } else if (k === ' ' || k === 'p' || k === 'escape') {
      e.preventDefault()
      if (phase === 'play') pauseRun(); else if (phase === 'paused' && k !== 'escape') resumeRun()
    } else if (k === 'enter' && phase === 'home') { e.preventDefault(); startRun() }
  }
  document.addEventListener('keydown', onKey)

  app.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act],[data-mode]'); if (!b || b.disabled) return
    if (b.dataset.mode) {
      if (b.dataset.mode === mode || (phase !== 'home' && phase !== 'over')) return
      mode = b.dataset.mode; ctx.setState({ mode })
      paintBg(); if (phase === 'over') { closeSheet(true) }
      goHome(); paintBelow(); return
    }
    const a = b.dataset.act
    if (a === 'play') startRun()
    else if (a === 'pause') { if (phase === 'play') pauseRun(); else if (phase === 'paused') resumeRun() }
    else if (a === 'resume') resumeRun()
    else if (a === 'retry') { b.disabled = true; b.textContent = 'Loading…'; const had = pend.games; reload().then(() => { if (alive && !loadFailed && had) persist() }) }
    else if (a === 'end') { G.dead = true; deathAt = performance.now() - 1000; setPhase('dying'); finishRun() }
  })

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => layout())
  ro.observe(el.stage); ro.observe(app)
  const offTheme = ctx.onThemeChange?.(() => { applyTheme(); paintBg(); draw(performance.now()) })
  const offPause = ctx.onPause?.(() => {
    if (phase === 'play') { phase = 'paused'; paintOverlay(); paintHud(); saveSnap() }
    settle(); flushTimers(); draw(performance.now())
  })
  const offResume = ctx.onResume?.(() => { layout(); if (phase === 'home') { attractUntil = performance.now() + 45000; kick() } })
  ctx.onCleanup(() => {
    alive = false
    if (phase === 'play' || phase === 'paused' || phase === 'ready') saveSnap()
    if (raf) cancelAnimationFrame(raf); raf = 0
    for (const t of timers.keys()) clearTimeout(t)
    timers.clear(); stopConfetti(); ro.disconnect()
    document.removeEventListener('keydown', onKey)
    offTheme?.(); offPause?.(); offResume?.()
  })

  // ── Start: resume an unfinished run or show the live demo, then load records
  layout()
  const snap = loadSnap(ctx.state?.game)
  if (snap) { mode = snap.mode; G = snap; resetDemo(); paintBg(); setPhase('paused'); draw(performance.now()) } else goHome()
  blinkAt = performance.now()

  let loadP = null
  function reload() { return loadP || (loadP = loadRecords().finally(() => { loadP = null })) }
  async function loadRecords() {
    const [rb1, rb2, rs, rr] = await Promise.allSettled(['best:classic', 'best:portal', 'stats', 'runs'].map((k) => ctx.store.get(k)))
    if (!alive) return
    const num = (v) => Math.max(0, Number(v) || 0)
    for (const [k, res] of [['classic', rb1], ['portal', rb2]]) {
      const v = res.status === 'fulfilled' ? res.value : null
      if (v && typeof v === 'object' && num(v.score) > best[k].score) best[k] = { score: num(v.score), length: num(v.length), at: num(v.at) }
    }
    const failed = [rb1, rb2, rs, rr].find((x) => x.status === 'rejected')
    if (!failed) {
      // stored totals + the runs finished before they arrived
      const sv = rs.value && typeof rs.value === 'object' ? rs.value : {}
      stats = { games: num(sv.games) + pend.games, apples: num(sv.apples) + pend.apples, timeMs: num(sv.timeMs) + pend.timeMs, longest: Math.max(num(sv.longest), pend.longest) }
      const stored = Array.isArray(rr.value?.items) ? rr.value.items.filter((x) => x && Number.isFinite(Number(x.s)) && MODES[x.m]).map((x) => ({ s: num(x.s), m: x.m, len: num(x.len), at: num(x.at) })) : []
      runs = [...stored, ...pend.runs].slice(-30)
      pend = { games: 0, apples: 0, timeMs: 0, longest: 0, runs: [] }
    }
    storeErr = failed ? `Your records couldn't load (${failed.reason?.message || 'storage error'}). You can still play.` : ''
    loadFailed = !!failed
    loaded = true
    bestShown = 0
    if (G) G.beatBest = G.score > best[G.mode].score
    paintBelow(); paintHud(); if (phase === 'home' || phase === 'paused') paintOverlay()
  }
  await reload()
  if (!alive) return
  loadBoard()
}
