// nexow:mobile-ready
// Blocks: a falling-block line clearer for the phone. Tap the board to rotate, swipe to slide,
// drag down to soft drop, flick down to hard drop, flick up (or tap Hold) to hold. 7-bag
// randomizer, SRS rotation with wall kicks, ghost piece, lock delay, 3-piece preview, levels
// every 10 lines with a board tint per level, combos, back-to-back, T-spins and all clears.
// A self-playing demo runs behind the title so the first launch is alive. One rAF loop that
// idles when nothing moves. ctx.store: 'best', 'stats', 'runs' (one bounded array). ctx.state:
// start level + an unfinished game (resumed paused). Leaderboard via ctx.usage when published.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'blk'
  root.innerHTML = ''

  const NUM = new Intl.NumberFormat('en-US')
  const n = (v) => NUM.format(Math.round(v || 0))
  const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const dur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const svg = (inner, size = 20, sw = 2.3) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    pause: '<path d="M9 5v14M15 5v14"/>',
    play: '<path d="M7 5l12 7-12 7z" fill="currentColor"/>',
    left: '<path d="M15 5l-7 7 7 7"/>',
    right: '<path d="M9 5l7 7-7 7"/>',
    down: '<path d="M12 4v13M6.5 12l5.5 5.5 5.5-5.5"/>',
    rot: '<path d="M19.5 12.5a7.5 7.5 0 1 1-2.2-5.6"/><path d="M19.5 4v5h-5"/>',
    drop: '<path d="M12 3v10M7.5 9l4.5 4.5L16.5 9"/><path d="M5 19.5h14" stroke-width="3"/>',
    crown: '<path d="M3 7l4 4 5-6 5 6 4-4-2 11H5z"/>',
    tap: '<circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="7.5" opacity=".45"/>',
    swipe: '<path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4"/>',
    up: '<path d="M12 20V6M6.5 11.5L12 6l5.5 5.5"/>',
    logo: '<rect x="3" y="11" width="6" height="6" rx="1.6" fill="currentColor" stroke="none"/><rect x="9" y="11" width="6" height="6" rx="1.6" fill="currentColor" stroke="none"/><rect x="15" y="11" width="6" height="6" rx="1.6" fill="currentColor" stroke="none"/><rect x="9" y="5" width="6" height="6" rx="1.6" fill="currentColor" stroke="none" opacity=".72"/>'
  }

  // ── Rules ─────────────────────────────────────────────────────────────────
  const COLS = 10; const ROWS = 20; const HID = 2; const TOT = ROWS + HID
  const TYPES = ['I', 'J', 'L', 'O', 'S', 'T', 'Z']
  const BASE = { I: [[0, 1], [1, 1], [2, 1], [3, 1]], J: [[0, 0], [0, 1], [1, 1], [2, 1]], L: [[2, 0], [0, 1], [1, 1], [2, 1]], O: [[0, 0], [1, 0], [0, 1], [1, 1]], S: [[1, 0], [2, 0], [0, 1], [1, 1]], T: [[1, 0], [0, 1], [1, 1], [2, 1]], Z: [[0, 0], [1, 0], [1, 1], [2, 1]] }
  const SIZE = { I: 4, O: 2, J: 3, L: 3, S: 3, T: 3, Z: 3 }
  const SHP = {}
  for (const t of TYPES) { const r = [BASE[t]]; for (let i = 1; i < 4; i++) r.push(r[i - 1].map(([x, y]) => [SIZE[t] - 1 - y, x])); SHP[t] = r }
  const KJ = { '01': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]], '10': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]], '12': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]], '21': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]], '23': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]], '32': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]], '30': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]], '03': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]] }
  const KI = { '01': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]], '10': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]], '12': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]], '21': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]], '23': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]], '32': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]], '30': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]], '03': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]] }
  const COL = { I: ['#22d3ee', '#cffafe', '#0e7490'], J: ['#4f7cff', '#dbe4ff', '#2343b8'], L: ['#ff9640', '#ffe2c4', '#c2560c'], O: ['#facc15', '#fef9c3', '#b48300'], S: ['#34d399', '#d1fae5', '#05875c'], T: ['#b46cff', '#f0e2ff', '#6d28d9'], Z: ['#ff5a7a', '#ffe0e7', '#c0193f'], X: ['#7b8299', '#d5d9e4', '#454b5e'] }
  const RGB = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
  const LOCK_MS = 500; const MAX_RESETS = 15
  const LINE_PTS = [0, 100, 300, 500, 800]; const TSPIN_PTS = [400, 800, 1200, 1600]
  const STARTS = [1, 5, 10]
  const gravityMs = (lv) => Math.max(55, 1000 * Math.pow(0.85, lv - 1))
  const CLEAR_MS = reduced ? 120 : 330

  // ── Styles (scoped + shielded against the injected mobile CSS) ────────────
  const style = document.createElement('style')
  style.textContent = `
#root.blk{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important}
#root.blk *{overflow-wrap:normal!important}
#root.blk svg,#root.blk canvas{max-height:none!important;max-width:none!important}
#blk-app{--c1:#ff5a7a;--c2:#ff9a5c;--cy:#22d3ee;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;overflow:clip;color:var(--tx);background:var(--page);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#blk-app.light{--page:color-mix(in srgb,var(--tbg) 90%,#ffe1e6);--card:var(--tbg);--line:transparent;--shadow:0 1px 2px rgba(80,20,40,.06),0 10px 26px -14px rgba(80,20,50,.28);--soft:rgba(90,30,60,.07);--ac:#e11d48}
#blk-app.dark{--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 91%,#fff);--line:rgba(255,255,255,.08);--shadow:none;--soft:rgba(255,255,255,.07);--ac:#ff7a93}
#blk-app .mut{color:color-mix(in srgb,var(--tx) 58%,transparent)}
#blk-app [hidden]{display:none!important}
#blk-app button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .12s ease,background .2s,opacity .2s,color .2s}
#blk-app button:active{transform:scale(.95)}
#blk-app button:disabled{opacity:.4;cursor:default}
#blk-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#blk-app .hdr{display:flex;align-items:center;gap:10px;height:44px;margin-bottom:10px}
#blk-app .brand{display:flex;align-items:center;gap:9px;flex:1;min-width:0}
#blk-app .glyph{width:36px;height:36px;flex:0 0 36px;border-radius:12px;display:grid;place-items:center;color:#fff;background:linear-gradient(135deg,var(--c1),var(--c2));box-shadow:0 6px 16px -6px color-mix(in srgb,var(--c1) 80%,transparent)}
#blk-app .brand b{font-size:22px;font-weight:850;letter-spacing:-.035em;white-space:nowrap}
#root.blk #blk-app .pz{display:inline-flex;align-items:center;gap:7px;min-height:40px!important;min-width:0!important;padding:0 15px 0 12px;border-radius:14px;font-size:15px!important;font-weight:750;white-space:nowrap;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow)}
#blk-app .bchip{display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 12px;border-radius:999px;font-size:14px;font-weight:750;white-space:nowrap;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow)}
#blk-app .bchip svg{color:#f59e0b}
#blk-app .stage{display:flex;justify-content:center;gap:10px;touch-action:pan-y;-webkit-user-select:none;user-select:none}
#blk-app .board{position:relative;flex:0 0 auto;border-radius:20px;padding:5px;background:linear-gradient(160deg,#272c52,#141731);box-shadow:0 1px 0 rgba(255,255,255,.5) inset,0 18px 40px -18px rgba(40,20,80,.55),0 2px 6px rgba(20,10,40,.18)}
#blk-app.dark .board{background:linear-gradient(160deg,#1a1d38,#0d0f22);box-shadow:0 0 0 1px rgba(255,255,255,.07),0 20px 60px -26px rgba(255,90,122,.35)}
#blk-app .board.bump{animation:blk-bump .16s ease-out}
#root.blk #blk-app canvas.bd{display:block;border-radius:15px}
#blk-app .stage.live .board,#blk-app .stage.live canvas.bd{touch-action:none}
#blk-app .ov{position:absolute;inset:5px;border-radius:15px;display:flex;align-items:center;justify-content:center;pointer-events:none;z-index:3;color:#f4f5ff}
#blk-app .ov>div{pointer-events:auto;text-align:center;padding:18px 16px;border-radius:20px;width:calc(100% - 24px);background:rgba(13,15,34,.66);backdrop-filter:blur(12px) saturate(1.3);-webkit-backdrop-filter:blur(12px) saturate(1.3);border:1px solid rgba(255,255,255,.1);box-shadow:0 20px 40px -18px rgba(0,0,0,.6);animation:blk-in .35s cubic-bezier(.2,.9,.3,1.2) both}
#blk-app .ov.home{align-items:flex-start;padding-top:14px}
#blk-app .ov h2{margin:0 0 4px;font-size:34px;font-weight:900;letter-spacing:-.05em;line-height:1.05}
#blk-app .ov h2 em{font-style:normal;background:linear-gradient(120deg,#ff7a93,#ffb27a 55%,#67e8f9);-webkit-background-clip:text;background-clip:text;color:transparent}
#blk-app .ov p{margin:0 0 12px;font-size:14px;line-height:1.38;color:rgba(235,238,255,.72)}
#blk-app .ov .lvl{display:flex;align-items:center;justify-content:center;gap:8px;margin:0 0 14px;font-size:12px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;color:rgba(235,238,255,.6)}
#blk-app .ov .lvl div{display:flex;padding:3px;border-radius:12px;background:rgba(255,255,255,.08);gap:2px}
#root.blk #blk-app .ov .lvl button{min-height:32px!important;min-width:40px!important;padding:0 10px;border-radius:9px;font-size:14px!important;font-weight:800;color:rgba(235,238,255,.62)}
#root.blk #blk-app .ov .lvl button.on{background:rgba(255,255,255,.94);color:#1a1d38}
#blk-app .ov .count{font-size:84px;font-weight:900;letter-spacing:-.05em;line-height:1;text-shadow:0 6px 30px rgba(255,90,122,.6);animation:blk-pop .38s cubic-bezier(.2,.9,.3,1.3) both}
#blk-app .ov.ghost>div{background:transparent;border:0;box-shadow:none;backdrop-filter:none;-webkit-backdrop-filter:none}
#root.blk #blk-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:50px;min-width:44px;padding:0 24px;border-radius:16px;font-size:16px!important;font-weight:780;white-space:nowrap}
#blk-app .btn.pri{color:#fff;background:linear-gradient(135deg,var(--c1),var(--c2));box-shadow:0 10px 24px -10px color-mix(in srgb,var(--c1) 90%,transparent)}
#blk-app .btn.sec{background:var(--soft)}
#blk-app .ov .btn.sec{background:rgba(255,255,255,.1);color:#f4f5ff}
#blk-app .row{display:flex;gap:8px;justify-content:center;flex-wrap:wrap}
#blk-app .rail{display:flex;flex-direction:column;gap:8px;flex:0 0 auto}
#blk-app .tile{position:relative;min-width:0;border-radius:18px;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);padding:8px 8px 9px;display:flex;flex-direction:column;align-items:center;text-align:center}
#root.blk #blk-app button.tile{min-height:0!important;min-width:0!important;font-size:inherit!important}
#blk-app .lab{font-size:10.5px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;white-space:nowrap}
#root.blk #blk-app .rail canvas{display:block;margin-top:4px}
#blk-app .tile.hold.used canvas{opacity:.32}
#blk-app .tile.sc b{display:block;margin-top:2px;font-size:var(--scf,18px);font-weight:850;letter-spacing:-.03em;white-space:nowrap;color:var(--ac)}
#blk-app .tile.sc b.pop{animation:blk-pop .3s ease}
#blk-app .ring{position:relative;width:56px;height:56px;margin:4px 0 2px}
#blk-app .ring svg{display:block;transform:rotate(-90deg)}
#blk-app .ring b{position:absolute;inset:0;display:grid;place-items:center;font-size:21px;font-weight:900;letter-spacing:-.04em}
#blk-app .ring circle.p{transition:stroke-dashoffset .5s cubic-bezier(.3,.8,.3,1)}
#blk-app .tile small{font-size:11.5px;font-weight:650;white-space:nowrap}
#blk-app .pad{display:grid;grid-template-columns:1fr 1fr 1fr 1.25fr 1fr;gap:8px;margin-top:12px;touch-action:none}
#root.blk #blk-app .pad button{min-height:54px!important;min-width:0!important;border-radius:17px;display:grid;place-items:center;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);color:var(--tx)}
#root.blk #blk-app .pad button.rot{color:#fff;border-color:transparent;background:linear-gradient(135deg,var(--c1),var(--c2));box-shadow:0 10px 22px -12px color-mix(in srgb,var(--c1) 90%,transparent)}
#root.blk #blk-app .pad button.held{transform:scale(.94);background:color-mix(in srgb,var(--card) 80%,var(--c1))}
#blk-app .pad button.rot.held{filter:brightness(1.08)}
#blk-app .card{background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:22px;padding:16px;margin-top:12px;animation:blk-up .45s ease both}
#blk-app .card h3{margin:0 0 12px;font-size:15px;font-weight:780;display:flex;align-items:center;gap:8px}
#blk-app .card h3 small{margin-left:auto;font-size:12.5px;font-weight:650}
#blk-app .bars{display:block;width:100%;height:84px;margin:0 0 12px}
#blk-app .stats{display:grid;grid-template-columns:1.3fr .9fr 1.15fr 1.05fr;gap:6px}
#blk-app .stats div{background:var(--soft);border-radius:14px;padding:9px 7px 9px 9px;min-width:0}
#blk-app .stats b{display:block;font-size:clamp(14px,4.3vw,17px);font-weight:850;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#blk-app .stats span{display:block;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#blk-app .empty{display:flex;gap:14px;align-items:center;padding:2px 0 14px}
#blk-app .empty .mini{flex:0 0 auto;display:grid;grid-template-columns:repeat(3,12px);gap:3px}
#blk-app .empty .mini i{width:12px;height:12px;border-radius:3.5px}
#blk-app .empty p{margin:0;font-size:14px;line-height:1.4}
#blk-app .how{display:flex;flex-direction:column;gap:10px}
#blk-app .how div{display:flex;align-items:center;gap:12px;font-size:14px;line-height:1.35}
#blk-app .how i{flex:0 0 32px;width:32px;height:32px;border-radius:10px;display:grid;place-items:center;background:var(--soft);font-style:normal;color:var(--ac)}
#blk-app .lb{display:flex;flex-direction:column;gap:4px}
#blk-app .lr{display:flex;align-items:center;gap:10px;min-height:44px;padding:4px 8px;border-radius:12px;animation:blk-up .4s ease both;animation-delay:calc(var(--i) * 40ms)}
#blk-app .lr.me{background:color-mix(in srgb,var(--c1) 14%,transparent)}
#blk-app .rk{width:24px;height:24px;flex:0 0 24px;border-radius:50%;display:grid;place-items:center;font-weight:850;font-size:13px}
#blk-app .rk.m0{background:linear-gradient(135deg,#fde68a,#f59e0b);color:#4a2f00}#blk-app .rk.m1{background:linear-gradient(135deg,#e5e7eb,#9ca3af);color:#1f2937}#blk-app .rk.m2{background:linear-gradient(135deg,#fdba74,#c2410c);color:#fff}
#blk-app .av{width:32px;height:32px;border-radius:50%;flex:0 0 32px;display:grid;place-items:center;font-weight:800;font-size:14px;color:#fff;background:linear-gradient(135deg,var(--c1),var(--c2));overflow:hidden}
#blk-app .av img{width:100%;height:100%;object-fit:cover}
#blk-app .nm{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:650;font-size:14.5px}
#blk-app .pts{font-weight:800;white-space:nowrap}
#blk-app .sk{border-radius:16px;background:linear-gradient(90deg,var(--soft),color-mix(in srgb,var(--tx) 10%,transparent),var(--soft));background-size:200% 100%;animation:blk-sh 1.3s linear infinite}
#blk-app .warn{display:flex;align-items:center;gap:10px;font-size:13.5px;line-height:1.35;color:#be123c;background:color-mix(in srgb,#f43f5e 10%,var(--card));border-radius:16px;padding:10px 10px 10px 14px;margin-top:12px}
#blk-app.dark .warn{color:#fda4af}
#blk-app .warn span{flex:1}
#root.blk #blk-app .warn button{min-height:38px!important;padding:0 14px;border-radius:12px;font-size:14px!important;font-weight:750;background:var(--card);white-space:nowrap}
#blk-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#blk-app .scrim{position:absolute;inset:0;background:rgba(10,8,25,.45);opacity:0;transition:opacity .28s}
#root.blk #blk-app .sheet{max-width:none!important;max-height:92%!important}
#blk-app .sheet{position:relative;width:100%;overflow:auto;background:var(--card);border-radius:28px 28px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding:0 18px max(18px,env(safe-area-inset-bottom));text-align:center}
#blk-app.dark .sheet{background:color-mix(in srgb,var(--tbg) 86%,#fff)}
#blk-app .layer.open .scrim{opacity:1}
#blk-app .layer.open .sheet{transform:translateY(0)}
#blk-app .sheet.drag{transition:none}
#blk-app .grab{display:flex;justify-content:center;padding:8px 0 10px;touch-action:none}
#blk-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#blk-app .sheet h4{margin:2px 0 0;font-size:13px;font-weight:780;letter-spacing:.09em;text-transform:uppercase}
#blk-app .big{font-size:60px;font-weight:900;letter-spacing:-.05em;line-height:1;margin:6px 0 8px;background:linear-gradient(120deg,#f43f5e,#fb923c);-webkit-background-clip:text;background-clip:text;color:transparent}
#blk-app.dark .big{background-image:linear-gradient(120deg,#ff7a93,#ffb27a 60%,#67e8f9)}
#blk-app .badge{display:inline-block;margin:2px 0 14px;padding:5px 12px;border-radius:999px;font-size:13px;font-weight:800;color:#3b1d00;background:linear-gradient(135deg,#fde047,#fb923c)}
#blk-app .sheet .sub{margin:0 0 14px;font-size:14.5px}
#blk-app .sheet .stats{margin-bottom:16px;text-align:left}
#blk-app .acts{display:flex;flex-direction:column;gap:8px}
#blk-app .confetti{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:40}
#blk-app.compact .hdr,#blk-app.compact .below,#blk-app.compact .pad,#blk-app.compact .tile.lv{display:none}
#blk-app.compact .scroll{padding:8px 10px}
#blk-app.compact .rail{gap:6px}
#blk-app.compact .tile{padding:5px 6px 6px;border-radius:14px}
#blk-app.compact .ov>div{padding:10px 8px;width:calc(100% - 12px)}
#blk-app.compact .ov h2{font-size:22px}
#blk-app.compact .ov p,#blk-app.compact .ov .lvl{display:none}
#root.blk #blk-app.compact .btn{min-height:40px;padding:0 16px;font-size:15px!important}
#blk-app.compact .ov.home{padding-top:6px}
@keyframes blk-in{from{opacity:0;transform:scale(.92)}to{opacity:1;transform:none}}
@keyframes blk-up{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes blk-pop{0%{transform:scale(.6);opacity:0}60%{transform:scale(1.12);opacity:1}100%{transform:none}}
@keyframes blk-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes blk-bump{40%{transform:translateY(3px)}100%{transform:none}}
@media (prefers-reduced-motion:reduce){#blk-app *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'blk-app'
  root.append(style, app)

  function applyTheme() {
    const dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    app.classList.toggle('dark', dark); app.classList.toggle('light', !dark)
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
  }
  applyTheme()

  // ── Shell, painted before any await ──────────────────────────────────────
  const ringC = 2 * Math.PI * 23
  app.innerHTML = `
    <div class="scroll" data-r="scroll">
      <div class="hdr">
        <div class="brand"><span class="glyph">${svg(IC.logo, 22)}</span><b>Blocks</b></div>
        <span class="bchip" data-r="bchip" hidden></span>
        <button class="pz" data-act="pause" hidden></button>
      </div>
      <div class="stage" data-r="stage">
        <div class="board" data-r="board" aria-label="Blocks board: tap to rotate, swipe to move, flick down to drop, flick up to hold"><canvas class="bd" data-r="cv"></canvas><div class="ov" data-r="ov"></div></div>
        <div class="rail" data-r="rail">
          <button class="tile hold" data-act="hold" aria-label="Hold piece"><span class="lab mut">Hold</span><canvas data-r="hc"></canvas></button>
          <div class="tile next"><span class="lab mut">Next</span><canvas data-r="nc"></canvas></div>
          <div class="tile sc"><span class="lab mut" data-r="sclab">Score</span><b data-r="score">0</b></div>
          <div class="tile lv"><span class="lab mut">Level</span>
            <div class="ring"><svg width="56" height="56" viewBox="0 0 56 56"><defs><linearGradient id="blk-rg" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#ff5a7a"/><stop offset="1" stop-color="#22d3ee"/></linearGradient></defs>
              <circle cx="28" cy="28" r="23" fill="none" stroke="var(--soft)" stroke-width="6"/>
              <circle class="p" data-r="ring" cx="28" cy="28" r="23" fill="none" stroke="url(#blk-rg)" stroke-width="6" stroke-linecap="round" stroke-dasharray="${ringC.toFixed(2)}" stroke-dashoffset="${ringC.toFixed(2)}"/></svg><b data-r="lv">1</b></div>
            <small class="mut" data-r="ln">0 lines</small></div>
        </div>
      </div>
      <div class="pad" data-r="pad">
        <button data-k="left" aria-label="Move left">${svg(IC.left, 24, 2.8)}</button>
        <button data-k="right" aria-label="Move right">${svg(IC.right, 24, 2.8)}</button>
        <button data-k="down" aria-label="Soft drop">${svg(IC.down, 24, 2.6)}</button>
        <button data-k="rot" class="rot" aria-label="Rotate">${svg(IC.rot, 25, 2.6)}</button>
        <button data-k="drop" aria-label="Hard drop">${svg(IC.drop, 24, 2.6)}</button>
      </div>
      <div class="below" data-r="below"><div class="card"><div class="sk" style="height:84px;margin-bottom:12px"></div><div class="sk" style="height:52px"></div></div></div>
    </div>`
  const el = {}
  app.querySelectorAll('[data-r]').forEach((x) => { el[x.dataset.r] = x })
  const cv = el.cv; const g = cv.getContext('2d')
  const bgc = document.createElement('canvas')

  // ── State ─────────────────────────────────────────────────────────────────
  let alive = true
  let startLv = STARTS.includes(ctx.state?.start) ? ctx.state.start : 1
  let phase = 'home' // home | count | play | paused | dying | over
  let G = null // the player's game
  let A = null // the attract-mode demo
  let attractUntil = 0
  let best = { score: 0, lines: 0, level: 0, at: 0 }
  let stats = { games: 0, lines: 0, quads: 0, tspins: 0, timeMs: 0, topLevel: 0 }
  let runs = []
  let loaded = false; let storeErr = ''; let loadErr = ''
  const unloaded = new Set(['best', 'stats', 'runs']) // store keys not read yet (never overwritten blind)
  const num = (v) => Math.max(0, Number(v) || 0)
  const cleanRuns = (items) => items.filter((x) => x && Number.isFinite(Number(x.s))).map((x) => ({ s: num(x.s), l: num(x.l), lv: num(x.lv), at: num(x.at) }))
  let board = { entries: [], enabled: false }
  let sheet = null
  let cell = 26; let W = 260; let H = 520; let dpr = 1; let railW = 78
  let bgLevel = 0
  let shakeUntil = 0; let shakeAmp = 0
  const parts = []; const floats = []; const trails = []
  let spr = {}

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
  const demoLive = () => phase === 'home' && A && performance.now() < attractUntil
  const needsFrame = () => phase === 'play' || phase === 'dying' || demoLive() || parts.length || floats.length || trails.length || tweens.size || confetti || (G && G.clearing)
  function loop(now) {
    const dt = last ? Math.min(80, now - last) : 16
    last = now
    for (const [k, t] of tweens) {
      if (!t.start) t.start = now
      const p = Math.min(1, (now - t.start) / t.ms)
      t.apply(t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3)))
      if (p >= 1) tweens.delete(k)
    }
    if ((phase === 'play' || phase === 'dying') && G) {
      if (phase === 'play' && window.__blocksAutopilot) drive(G, dt, 60)
      step(G, dt)
    } else if (demoLive()) { drive(A, dt, 85); step(A, dt) }
    stepFx(dt)
    draw(now)
    if (confetti) drawConfetti(now)
    raf = needsFrame() && !ctx.paused && alive ? requestAnimationFrame(loop) : 0
  }
  function kick() { if (!raf && !ctx.paused && alive) { last = 0; raf = requestAnimationFrame(loop) } }
  function settle() { for (const t of tweens.values()) t.apply(t.to); tweens.clear(); parts.length = 0; floats.length = 0; trails.length = 0; stopConfetti(); if (raf) cancelAnimationFrame(raf); raf = 0 }

  // ── Engine ────────────────────────────────────────────────────────────────
  const emptyBoard = () => Array.from({ length: TOT }, () => Array(COLS).fill(0))
  function fits(b, t, r, x, y) {
    for (const [cx, cy] of SHP[t][r]) {
      const X = x + cx; const Y = y + cy
      if (X < 0 || X >= COLS || Y >= TOT) return false
      if (Y >= 0 && b[Y][X]) return false
    }
    return true
  }
  function fillQueue(gm) {
    while (gm.queue.length < 4) {
      if (!gm.bag.length) { const b = TYPES.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]] } gm.bag.push(...b) }
      gm.queue.push(gm.bag.shift())
    }
  }
  function newGame(start, demo) {
    const gm = { board: emptyBoard(), bag: [], queue: [], cur: null, hold: null, holdUsed: false, score: 0, lines: 0, level: start, start, timeMs: 0, combo: -1, b2b: false, quads: 0, tspins: 0, pieces: 0, sid: 0, acc: 0, lockMs: 0, resets: 0, lowest: 0, lastRot: false, clearing: null, over: false, topT: 0, demo, soft: false, plan: null, aiT: 0, beatBest: false }
    fillQueue(gm); spawn(gm); return gm
  }
  function spawn(gm, t) {
    t = t || gm.queue.shift(); fillQueue(gm)
    const x = t === 'O' ? 4 : 3
    gm.cur = { t, r: 0, x, y: 1 }; gm.sid++
    gm.acc = 0; gm.lockMs = 0; gm.resets = 0; gm.lowest = 1; gm.lastRot = false
    if (!fits(gm.board, t, 0, x, 1)) { topOut(gm); return false }
    if (fits(gm.board, t, 0, x, 2)) { gm.cur.y = 2; gm.lowest = 2 }
    if (!gm.demo) paintMinis()
    return true
  }
  const grounded = (gm) => !fits(gm.board, gm.cur.t, gm.cur.r, gm.cur.x, gm.cur.y + 1)
  function touched(gm) { if (grounded(gm) && gm.resets < MAX_RESETS) { gm.lockMs = 0; gm.resets++ } }
  const busy = (gm) => !gm || !gm.cur || gm.clearing || gm.over
  function move(gm, dx) {
    if (busy(gm)) return false
    const c = gm.cur
    if (!fits(gm.board, c.t, c.r, c.x + dx, c.y)) return false
    c.x += dx; gm.lastRot = false; touched(gm); return true
  }
  function rotate(gm, dir) {
    if (busy(gm)) return false
    const c = gm.cur
    if (c.t === 'O') return true
    const nr = (c.r + dir + 4) % 4
    for (const [kx, ky] of (c.t === 'I' ? KI : KJ)['' + c.r + nr]) {
      if (fits(gm.board, c.t, nr, c.x + kx, c.y - ky)) {
        c.r = nr; c.x += kx; c.y -= ky; gm.lastRot = true
        if (c.y > gm.lowest) { gm.lowest = c.y; gm.resets = 0 }
        touched(gm); return true
      }
    }
    return false
  }
  function softStep(gm) {
    if (busy(gm)) return false
    const c = gm.cur
    if (!fits(gm.board, c.t, c.r, c.x, c.y + 1)) return false
    c.y++; gm.acc = 0; gm.lastRot = false; if (!gm.demo) gm.score += 1
    if (c.y > gm.lowest) { gm.lowest = c.y; gm.resets = 0; gm.lockMs = 0 }
    return true
  }
  const ghostY = (gm) => { const c = gm.cur; let y = c.y; while (fits(gm.board, c.t, c.r, c.x, y + 1)) y++; return y }
  function hardDrop(gm) {
    if (busy(gm)) return
    const c = gm.cur; const y0 = c.y; const y1 = ghostY(gm)
    if (y1 > y0) gm.lastRot = false
    c.y = y1
    if (!gm.demo) gm.score += 2 * (y1 - y0)
    if (y1 - y0 > 1 && !reduced) {
      const xs = SHP[c.t][c.r].map(([cx]) => c.x + cx)
      const top = Math.min(...SHP[c.t][c.r].map(([, cy]) => cy))
      trails.push({ x0: Math.min(...xs), x1: Math.max(...xs) + 1, y0: y0 + top - HID, y1: y1 + top - HID, c: COL[c.t][0], life: 1 })
    }
    if (!gm.demo && !reduced) { el.board.classList.remove('bump'); void el.board.offsetWidth; el.board.classList.add('bump') }
    lock(gm)
  }
  function hold(gm) {
    if (busy(gm) || gm.holdUsed) return false
    const t = gm.cur.t
    const h = gm.hold
    gm.hold = t
    spawn(gm, h || undefined)
    gm.holdUsed = true
    if (!gm.demo) paintMinis()
    return true
  }
  function isTSpin(gm) {
    const c = gm.cur
    if (c.t !== 'T' || !gm.lastRot) return false
    let k = 0
    for (const [dx, dy] of [[0, 0], [2, 0], [0, 2], [2, 2]]) {
      const X = c.x + dx; const Y = c.y + dy
      if (X < 0 || X >= COLS || Y >= TOT || (Y >= 0 && gm.board[Y][X])) k++
    }
    return k >= 3
  }
  function lock(gm) {
    const c = gm.cur
    const tspin = isTSpin(gm)
    let hidden = true
    const cells = SHP[c.t][c.r].map(([cx, cy]) => [c.x + cx, c.y + cy])
    for (const [X, Y] of cells) { if (Y >= 0) gm.board[Y][X] = c.t; if (Y >= HID) hidden = false }
    gm.cur = null; gm.pieces++; gm.holdUsed = false
    if (hidden) { topOut(gm); return }
    const full = []
    for (let y = 0; y < TOT; y++) if (gm.board[y].every(Boolean)) full.push(y)
    const k = full.length
    const lv = gm.level
    let pts = tspin ? TSPIN_PTS[k] * lv : LINE_PTS[k] * lv
    let label = tspin ? (k ? `T-spin ${['', 'single', 'double', 'triple'][k]}` : 'T-spin') : ['', '', 'Double', 'Triple', 'Quad!'][k]
    let b2bHit = false
    if (k) {
      const hard = k === 4 || tspin
      if (hard && gm.b2b) { pts = Math.round(pts * 1.5); b2bHit = true }
      gm.b2b = hard
      gm.combo++
      if (gm.combo > 0) pts += 50 * gm.combo * lv
      const left = gm.board.filter((row, y) => !full.includes(y))
      const allClear = left.every((row) => row.every((v) => !v))
      if (allClear) { pts += 2000 * lv; label = 'All clear!' }
      gm.lines += k
      if (k === 4) gm.quads++
      if (tspin) gm.tspins++
      gm.clearing = { rows: full, t: 0, dur: gm.demo ? CLEAR_MS * 0.8 : CLEAR_MS }
    } else {
      gm.combo = -1
      if (tspin) gm.tspins++
    }
    gm.score += pts
    const prevLv = gm.level
    gm.level = gm.start + Math.floor(gm.lines / 10)
    onLock(gm, { k, pts, label, tspin, b2b: b2bHit, rows: full, cells, leveled: gm.level > prevLv })
    if (!k) { spawn(gm); if (!gm.demo && !gm.over) saveSnap() }
  }
  function finishClear(gm) {
    const rows = gm.clearing.rows
    gm.board = [...rows.map(() => Array(COLS).fill(0)), ...gm.board.filter((row, y) => !rows.includes(y))]
    gm.clearing = null
    spawn(gm)
    if (!gm.demo && !gm.over) saveSnap()
  }
  function topOut(gm) {
    gm.over = true; gm.topT = 0
    if (gm.demo) return
    die()
  }
  function step(gm, dt) {
    if (gm.over) { gm.topT += dt; if (gm.demo && gm.topT > 1400) resetDemo(); return }
    if (gm.clearing) { gm.clearing.t += dt; if (gm.clearing.t >= gm.clearing.dur) finishClear(gm); return }
    if (!gm.cur) return
    if (!gm.demo) gm.timeMs += dt
    const iv = gm.soft ? Math.min(gravityMs(gm.level), 34) : gravityMs(gm.level)
    gm.acc += dt
    const c = gm.cur
    let guard = 0
    while (gm.acc >= iv && guard++ < 22) {
      gm.acc -= iv
      if (fits(gm.board, c.t, c.r, c.x, c.y + 1)) {
        c.y++; gm.lastRot = false
        if (gm.soft && !gm.demo) gm.score += 1
        if (c.y > gm.lowest) { gm.lowest = c.y; gm.resets = 0; gm.lockMs = 0 }
      } else { gm.acc = 0; break }
    }
    if (grounded(gm)) { gm.lockMs += dt; if (gm.lockMs >= LOCK_MS) lock(gm) } else gm.lockMs = 0
    if (!gm.demo && gm.soft) paintHud()
  }

  // ── Auto-player (the title-screen demo) ──────────────────────────────────
  function evalPlace(b, t, r, x, y) {
    const bb = b.map((row) => row.slice())
    let hiddenHit = 0
    for (const [cx, cy] of SHP[t][r]) { const Y = y + cy; if (Y >= 0) bb[Y][x + cx] = t; if (Y < HID + 1) hiddenHit++ }
    let lines = 0
    const keep = bb.filter((row) => { const f = row.every(Boolean); if (f) lines++; return !f })
    while (keep.length < TOT) keep.unshift(Array(COLS).fill(0))
    let agg = 0; let holes = 0; let bump = 0; let prev = -1
    for (let x2 = 0; x2 < COLS; x2++) {
      let h = 0; let seen = false
      for (let y2 = 0; y2 < TOT; y2++) {
        if (keep[y2][x2]) { if (!seen) { h = TOT - y2; seen = true } } else if (seen) holes++
      }
      agg += h; if (prev >= 0) bump += Math.abs(h - prev); prev = h
    }
    return -0.51 * agg + 0.76 * lines * (lines > 1 ? 1.3 : 1) - 0.36 * holes * 2 - 0.18 * bump - hiddenHit * 20
  }
  function plan(gm) {
    const c = gm.cur; let bestP = null
    const nr = c.t === 'O' ? 1 : 4
    let p = { ...c }
    for (let rr = 0; rr < nr; rr++) {
      if (rr) {
        let ok = false
        for (const [kx, ky] of (c.t === 'I' ? KI : KJ)['' + p.r + (p.r + 1) % 4]) {
          if (fits(gm.board, c.t, (p.r + 1) % 4, p.x + kx, p.y - ky)) { p = { ...p, r: (p.r + 1) % 4, x: p.x + kx, y: p.y - ky }; ok = true; break }
        }
        if (!ok) break
      }
      const xs = [p.x]
      for (const d of [-1, 1]) { let x = p.x; while (fits(gm.board, c.t, p.r, x + d, p.y)) { x += d; xs.push(x) } }
      for (const x of xs) {
        let y = p.y; while (fits(gm.board, c.t, p.r, x, y + 1)) y++
        const sc = evalPlace(gm.board, c.t, p.r, x, y) + (gm.demo ? Math.random() * 0.05 : 0)
        if (!bestP || sc > bestP.sc) bestP = { r: p.r, x, sc }
      }
    }
    return bestP
  }
  function drive(gm, dt, speed) {
    if (busy(gm)) return
    if (!gm.plan || gm.plan.sid !== gm.sid) { const p = plan(gm); gm.plan = p ? { ...p, sid: gm.sid } : { sid: gm.sid, r: gm.cur.r, x: gm.cur.x }; gm.aiT = 0 }
    gm.aiT += dt
    if (gm.aiT < speed) return
    gm.aiT = 0
    const p = gm.plan; const c = gm.cur
    if (c.r !== p.r) { if (!rotate(gm, 1)) p.r = c.r } else if (c.x < p.x) { if (!move(gm, 1)) p.x = c.x } else if (c.x > p.x) { if (!move(gm, -1)) p.x = c.x } else hardDrop(gm)
  }
  function resetDemo() { A = newGame(1, true); A.aiT = -400 }

  // ── Effects ───────────────────────────────────────────────────────────────
  function burst(x, y, rgb, count, power = 1) {
    if (reduced) return
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2; const v = (1.5 + Math.random() * 4) * power
      parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 2, life: 1, decay: 1.4 + Math.random() * 1.3, s: 0.07 + Math.random() * 0.13, c: rgb })
    }
    kick()
  }
  function floatText(text, x, y, big, color) { if (floats.length > 6) floats.shift(); floats.push({ text, x, y, life: 1, big, color }); kick() }
  function stepFx(dt) {
    const s = dt / 1000
    for (let i = parts.length - 1; i >= 0; i--) { const q = parts[i]; q.vy += 9 * s; q.x += q.vx * s; q.y += q.vy * s; q.life -= q.decay * s; if (q.life <= 0) parts.splice(i, 1) }
    for (let i = floats.length - 1; i >= 0; i--) { const f = floats[i]; f.y -= 1.3 * s; f.life -= s / (f.big ? 1.3 : 0.95); if (f.life <= 0) floats.splice(i, 1) }
    for (let i = trails.length - 1; i >= 0; i--) { const t = trails[i]; t.life -= s / 0.22; if (t.life <= 0) trails.splice(i, 1) }
  }
  function onLock(gm, ev) {
    if (gm.demo) {
      if (ev.k) for (const y of ev.rows) for (let x = 0; x < COLS; x += 2) burst(x + 0.5, y - HID + 0.5, RGB(COL[gm.board[y][x]][0]), 2, 0.8)
      return
    }
    if (ev.k) {
      for (const y of ev.rows) for (let x = 0; x < COLS; x++) burst(x + 0.5, y - HID + 0.5, RGB(COL[gm.board[y][x]][0]), ev.k >= 4 ? 4 : 2, ev.k >= 4 ? 1.4 : 1)
      const cy = ev.rows.reduce((a, b) => a + b, 0) / ev.rows.length - HID
      if (ev.label) floatText(ev.b2b ? `${ev.label} ×1.5` : ev.label, COLS / 2, cy - 0.6, true, ev.k >= 4 || ev.tspin ? '#ffd166' : '#ffffff')
      floatText('+' + n(ev.pts), COLS / 2, cy + 0.9, false, '#a5f3fc')
      if (gm.combo > 0) floatText(`Combo ×${gm.combo}`, COLS / 2, cy + 2.2, false, '#ff9ab0')
      if (ev.k >= 4 || ev.label === 'All clear!') { shakeUntil = performance.now() + 360; shakeAmp = 5 }
      try { navigator.vibrate?.(ev.k >= 4 ? 28 : 12) } catch {}
    } else if (ev.tspin) floatText('T-spin', COLS / 2, Math.max(...ev.cells.map((c) => c[1])) - HID - 1.5, true, '#d8b4fe')
    if (ev.leveled) {
      paintBg(gm.level)
      later(() => floatText(`Level ${gm.level}`, COLS / 2, ROWS * 0.36, true, '#67e8f9'), 260)
      later(() => { for (let i = 0; i < 4; i++) burst(1 + Math.random() * 8, 3 + Math.random() * 8, [103, 232, 249], 8, 0.9) }, 260)
    }
    if (gm.score > best.score && best.score > 0 && !gm.beatBest) { gm.beatBest = true; later(() => floatText('New best!', COLS / 2, 3, true, '#ffd166'), 420) }
    paintHud()
  }

  // ── Layout and sprites ────────────────────────────────────────────────────
  function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath() }
  function makeSprites() {
    const s = Math.max(8, Math.round(cell * dpr))
    spr = {}
    for (const [t, [base, light, deep]] of Object.entries(COL)) {
      const c = document.createElement('canvas'); c.width = c.height = s
      const x = c.getContext('2d')
      const p = Math.max(1, s * 0.045); const r = s * 0.22
      const lg = x.createLinearGradient(0, 0, s * 0.35, s)
      lg.addColorStop(0, light); lg.addColorStop(0.28, base); lg.addColorStop(1, deep)
      x.fillStyle = lg; rr(x, p, p, s - 2 * p, s - 2 * p, r); x.fill()
      // inner face
      const ig = x.createLinearGradient(0, s * 0.2, 0, s * 0.85)
      ig.addColorStop(0, 'rgba(255,255,255,.16)'); ig.addColorStop(1, 'rgba(255,255,255,0)')
      x.fillStyle = ig; rr(x, s * 0.2, s * 0.2, s * 0.6, s * 0.6, r * 0.6); x.fill()
      // glossy top
      x.fillStyle = 'rgba(255,255,255,.42)'; rr(x, s * 0.16, s * 0.11, s * 0.5, s * 0.12, s * 0.06); x.fill()
      x.lineWidth = Math.max(1, s * 0.035); x.strokeStyle = 'rgba(255,255,255,.28)'; rr(x, p + x.lineWidth / 2, p + x.lineWidth / 2, s - 2 * p - x.lineWidth, s - 2 * p - x.lineWidth, r); x.stroke()
      spr[t] = c
    }
  }
  function paintBg(level) {
    bgLevel = level
    bgc.width = cv.width; bgc.height = cv.height
    const b = bgc.getContext('2d'); b.setTransform(dpr, 0, 0, dpr, 0, 0)
    const hue = (232 + (level - 1) * 27) % 360
    const lg = b.createLinearGradient(0, 0, W * 0.4, H)
    lg.addColorStop(0, `hsl(${hue} 46% 15%)`); lg.addColorStop(1, `hsl(${(hue + 30) % 360} 52% 8%)`)
    b.fillStyle = lg; b.fillRect(0, 0, W, H)
    const rg = b.createRadialGradient(W * 0.5, H * 0.15, 4, W * 0.5, H * 0.3, H * 0.75)
    rg.addColorStop(0, `hsla(${(hue + 320) % 360} 90% 65% / .13)`); rg.addColorStop(1, 'rgba(0,0,0,0)')
    b.fillStyle = rg; b.fillRect(0, 0, W, H)
    b.strokeStyle = 'rgba(255,255,255,.045)'; b.lineWidth = 1
    b.beginPath()
    for (let x = 1; x < COLS; x++) { b.moveTo(Math.round(x * cell) + 0.5, 0); b.lineTo(Math.round(x * cell) + 0.5, H) }
    for (let y = 1; y < ROWS; y++) { b.moveTo(0, Math.round(y * cell) + 0.5); b.lineTo(W, Math.round(y * cell) + 0.5) }
    b.stroke()
    b.fillStyle = 'rgba(255,255,255,.12)'
    for (let x = 1; x < COLS; x++) for (let y = 1; y < ROWS; y++) b.fillRect(x * cell - 1, y * cell - 1, 2, 2)
  }
  function layout() {
    const ah = app.clientHeight || 760
    const compact = ah < 560
    app.classList.toggle('compact', compact)
    const aw = (el.scroll.clientWidth || 390) - (compact ? 20 : 32)
    railW = compact ? 66 : (aw < 340 ? 70 : 78)
    const reserve = compact ? 26 : 12 + 54 + 10 + 66 + 24
    const c = Math.max(8, Math.min((aw - railW - 10 - 10) / COLS, (ah - reserve) / ROWS, 34))
    cell = Math.floor(c)
    W = cell * COLS; H = cell * ROWS
    dpr = Math.min(3, window.devicePixelRatio || 1)
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr)
    cv.style.setProperty('width', W + 'px', 'important'); cv.style.setProperty('height', H + 'px', 'important')
    el.rail.style.width = railW + 'px'
    el.rail.style.height = (H + 10) + 'px'
    const inner = railW - 18
    const sizeMini = (cnv, w, h) => { cnv.width = Math.round(w * dpr); cnv.height = Math.round(h * dpr); cnv.style.setProperty('width', w + 'px', 'important'); cnv.style.setProperty('height', h + 'px', 'important') }
    sizeMini(el.hc, inner, compact ? 30 : 40)
    sizeMini(el.nc, inner, 20)
    const tiles = [...el.rail.children].filter((t) => t.offsetParent !== null)
    const used = tiles.reduce((a, t) => a + t.offsetHeight, 0) + (tiles.length - 1) * (compact ? 6 : 8)
    sizeMini(el.nc, inner, Math.max(compact ? 70 : 110, 20 + (H + 10) - used))
    makeSprites()
    paintBg((phase === 'home' ? A : G)?.level || 1)
    paintMinis(); paintHud()
    draw(performance.now())
  }

  // ── Drawing ───────────────────────────────────────────────────────────────
  function drawCell(sp, x, y, a, sc) {
    if (a !== 1) g.globalAlpha = a
    const s = cell * sc; const o = (cell - s) / 2
    g.drawImage(sp, x * cell + o, y * cell + o, s, s)
    if (a !== 1) g.globalAlpha = 1
  }
  function draw(now) {
    if (!cv.width) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, W, H)
    g.drawImage(bgc, 0, 0, W, H)
    const r = phase === 'home' ? A : G
    if (!r) return
    if (r.level !== bgLevel) paintBg(r.level)
    g.save()
    if (now < shakeUntil && !reduced) { const k = (shakeUntil - now) / 360; g.translate((Math.random() - 0.5) * shakeAmp * k, (Math.random() - 0.5) * shakeAmp * k) }
    const fade = r.demo ? 0.82 : 1
    const grey = r.over ? Math.floor(r.topT / 26) : 0
    const clr = r.clearing
    const cp = clr ? Math.min(1, clr.t / clr.dur) : 0
    const q = clr ? Math.max(0, (cp - 0.3) / 0.7) : 0
    for (let y = HID; y < TOT; y++) {
      const isClr = clr && clr.rows.includes(y)
      const gy = TOT - 1 - y < grey
      for (let x = 0; x < COLS; x++) {
        const v = r.board[y][x]; if (!v) continue
        if (isClr) drawCell(spr[v], x, y - HID, fade * (1 - q), 1 - q * 0.7)
        else drawCell(gy ? spr.X : spr[v], x, y - HID, fade, 1)
      }
      if (isClr) {
        const a = cp < 0.3 ? cp / 0.3 : 1 - q
        g.fillStyle = `rgba(255,255,255,${(a * 0.75).toFixed(3)})`
        g.fillRect(0, (y - HID) * cell + cell * (0.5 - 0.5 * (1 - q * 0.8)), W, cell * (1 - q * 0.8))
      }
    }
    for (const t of trails) {
      const tg = g.createLinearGradient(0, t.y0 * cell, 0, t.y1 * cell)
      tg.addColorStop(0, 'rgba(255,255,255,0)'); tg.addColorStop(1, t.c)
      g.globalAlpha = 0.38 * t.life * fade; g.fillStyle = tg
      g.fillRect(t.x0 * cell + cell * 0.12, t.y0 * cell, (t.x1 - t.x0) * cell - cell * 0.24, (t.y1 - t.y0) * cell)
      g.globalAlpha = 1
    }
    const c = r.cur
    if (c && !clr && !r.over) {
      const gyy = ghostY(r)
      const cells = SHP[c.t][c.r]
      if (gyy !== c.y) {
        g.lineWidth = Math.max(1.5, cell * 0.07)
        for (const [cx, cy] of cells) {
          const Y = gyy + cy - HID; if (Y < 0) continue
          const X = c.x + cx
          g.globalAlpha = 0.16 * fade; g.fillStyle = COL[c.t][0]; rr(g, X * cell + 2, Y * cell + 2, cell - 4, cell - 4, cell * 0.2); g.fill()
          g.globalAlpha = 0.75 * fade; g.strokeStyle = COL[c.t][0]; rr(g, X * cell + 2.5, Y * cell + 2.5, cell - 5, cell - 5, cell * 0.2); g.stroke()
        }
        g.globalAlpha = 1
      }
      const glow = r.lockMs > 0 && !r.demo ? (r.lockMs / LOCK_MS) : 0
      for (const [cx, cy] of cells) {
        const Y = c.y + cy - HID; if (Y < 0) continue
        drawCell(spr[c.t], c.x + cx, Y, fade, 1)
        if (glow > 0) { g.globalAlpha = glow * 0.3; g.fillStyle = '#fff'; rr(g, (c.x + cx) * cell + 2, Y * cell + 2, cell - 4, cell - 4, cell * 0.2); g.fill(); g.globalAlpha = 1 }
      }
    }
    if (r.over && grey >= ROWS && !r.demo) {
      g.fillStyle = 'rgba(8,8,20,.35)'; g.fillRect(0, 0, W, H)
    }
    for (const p of parts) {
      g.globalAlpha = Math.max(0, p.life); g.fillStyle = `rgb(${p.c[0]},${p.c[1]},${p.c[2]})`
      const s = p.s * cell * (0.6 + p.life * 0.6)
      g.fillRect(p.x * cell - s / 2, p.y * cell - s / 2, s, s)
    }
    g.globalAlpha = 1
    g.textAlign = 'center'; g.textBaseline = 'middle'
    for (const f of floats) {
      const k = 1 - f.life
      const sc = f.big ? (k < 0.15 ? 0.7 + k * 2.4 : 1.06 - Math.min(0.06, (k - 0.15))) : 1
      g.globalAlpha = Math.min(1, f.life * 2)
      g.font = `900 ${Math.round(cell * (f.big ? 1.05 : 0.72) * sc)}px -apple-system,BlinkMacSystemFont,"SF Pro Rounded",Inter,system-ui,sans-serif`
      g.lineWidth = Math.max(3, cell * 0.16); g.lineJoin = 'round'; g.strokeStyle = 'rgba(10,10,30,.75)'
      g.strokeText(f.text, f.x * cell, f.y * cell); g.fillStyle = f.color || '#fff'; g.fillText(f.text, f.x * cell, f.y * cell)
    }
    g.globalAlpha = 1
    g.restore()
  }
  function drawMini(cnv, t, cs, cx, cy, alpha) {
    const c = cnv.getContext('2d')
    const cells = SHP[t][0]
    const xs = cells.map((p) => p[0]); const ys = cells.map((p) => p[1])
    const w = (Math.max(...xs) - Math.min(...xs) + 1) * cs; const h = (Math.max(...ys) - Math.min(...ys) + 1) * cs
    c.globalAlpha = alpha
    for (const [x, y] of cells) c.drawImage(spr[t], cx - w / 2 + (x - Math.min(...xs)) * cs, cy - h / 2 + (y - Math.min(...ys)) * cs, cs, cs)
    c.globalAlpha = 1
  }
  function paintMinis() {
    if (!spr.I) return
    const r = phase === 'home' ? A : G
    const hc = el.hc; const nc = el.nc
    const hw = hc.width / dpr; const hh = hc.height / dpr
    const hx = hc.getContext('2d'); hx.setTransform(dpr, 0, 0, dpr, 0, 0); hx.clearRect(0, 0, hw, hh)
    const nx = nc.getContext('2d'); nx.setTransform(dpr, 0, 0, dpr, 0, 0); const nw = nc.width / dpr; const nh = nc.height / dpr; nx.clearRect(0, 0, nw, nh)
    if (!r) return
    const compact = app.classList.contains('compact')
    const base = Math.min(compact ? 11 : 14, Math.floor((hw - 4) / 4))
    if (r.hold) drawMini(hc, r.hold, base, hw / 2, hh / 2, 1)
    el.hc.closest('.tile').classList.toggle('used', !!r.holdUsed)
    const cnt = nh > 200 ? 4 : 3
    const q = r.queue.slice(0, cnt)
    const step = nh / cnt
    q.forEach((t, i) => drawMini(nc, t, i ? Math.round(base * 0.82) : base, nw / 2, step * (i + 0.5) - (i ? 0 : step * 0.04), i ? 0.8 : 1))
  }

  // ── HUD ───────────────────────────────────────────────────────────────────
  let scoreShown = 0
  function paintHud() {
    const r = phase === 'home' ? null : G
    const s = r ? r.score : best.score
    const lab = r ? 'Score' : 'Best'
    if (el.sclab.textContent !== lab) el.sclab.textContent = lab
    if (s !== scoreShown) {
      const from = scoreShown; scoreShown = s
      const big = s - from > 99
      tween('score', from, s, (v) => { el.score.textContent = !r && !s && v === s ? '—' : n(v) }, big ? 520 : 160)
      if (big && !reduced) { el.score.classList.remove('pop'); void el.score.offsetWidth; el.score.classList.add('pop') }
    } else if (!tweens.has('score')) el.score.textContent = n(s)
    if (!r && !s && !tweens.has('score')) el.score.textContent = '—'
    // fit the number to the rail: ~0.6em per tabular digit at this weight
    const len = n(s).length
    el.score.style.setProperty('--scf', Math.max(12, Math.min(19, Math.floor((railW - 14) / (len * 0.6)))) + 'px')
    const lv = r ? r.level : startLv; const ln = r ? r.lines : 0
    el.lv.textContent = lv
    el.ln.textContent = `${n(ln)} ${ln === 1 ? 'line' : 'lines'}`
    el.ring.style.strokeDashoffset = (ringC * (1 - (ln % 10) / 10)).toFixed(2)
    const running = phase === 'play' || phase === 'paused' || phase === 'count'
    const pz = app.querySelector('[data-act=pause]')
    pz.hidden = !(phase === 'play' || phase === 'paused')
    const pk = phase === 'play' ? 'p' : 'r'
    if (pz.dataset.k !== pk) { pz.dataset.k = pk; pz.innerHTML = phase === 'play' ? `${svg(IC.pause, 16, 2.8)}Pause` : `${svg(IC.play, 15)}Resume` }
    el.bchip.hidden = running || phase === 'home' || !best.score
    if (!el.bchip.hidden) el.bchip.innerHTML = `${svg(IC.crown, 15)}Best ${n(best.score)}`
    el.pad.querySelectorAll('button').forEach((b) => { b.disabled = phase !== 'play' })
  }

  // ── Overlays on the board ─────────────────────────────────────────────────
  function paintOverlay(countN) {
    const ov = el.ov
    ov.className = 'ov'
    if (phase === 'home') {
      ov.className = 'ov home'
      ov.innerHTML = `<div><h2><em>Blocks</em></h2><p>Stack, spin, clear lines.<br>Every 10 lines the board speeds up.</p>
        <div class="lvl">Start<div>${STARTS.map((l) => `<button data-start="${l}" class="${l === startLv ? 'on' : ''}" aria-pressed="${l === startLv}">${l}</button>`).join('')}</div></div>
        <button class="btn pri" data-act="play">${svg(IC.play, 16)}Play</button></div>`
    } else if (phase === 'count') {
      ov.className = 'ov ghost'
      ov.innerHTML = `<div><div class="count" key="${countN}">${countN}</div></div>`
    } else if (phase === 'paused') {
      ov.innerHTML = `<div><h2>Paused</h2><p>${n(G.score)} pts · ${n(G.lines)} ${G.lines === 1 ? 'line' : 'lines'}<br>level ${G.level} · ${dur(G.timeMs)}</p>
        <div class="row"><button class="btn pri" data-act="resume">${svg(IC.play, 16)}Resume</button><button class="btn sec" data-act="end">End game</button></div></div>`
    } else ov.innerHTML = ''
  }
  function setPhase(p, countN) { phase = p; el.stage.classList.toggle('live', p === 'play' || p === 'count'); paintOverlay(countN); paintHud(); paintMinis() }

  // ── Flow ──────────────────────────────────────────────────────────────────
  function goHome() {
    closeSheet(true); stopRepeat()
    G = null; ctx.setState({ game: null })
    if (!A || A.over) resetDemo()
    attractUntil = performance.now() + 60000
    setPhase('home'); kick()
  }
  function startRun() {
    closeSheet(true)
    G = newGame(startLv, false)
    floats.length = 0; trails.length = 0; scoreShown = 0
    paintBg(G.level)
    try { el.scroll.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }) } catch {}
    countdown()
  }
  function countdown() {
    let k = reduced ? 1 : 3
    setPhase('count', k); draw(performance.now())
    const tick = () => {
      if (!alive || phase !== 'count') return
      k--
      if (k <= 0) { setPhase('play'); kick(); return }
      paintOverlay(k); later(tick, 420)
    }
    later(tick, 420)
  }
  function pauseRun() {
    if (phase !== 'play') return
    stopRepeat(); if (G) G.soft = false
    setPhase('paused'); saveSnap(); draw(performance.now())
  }
  function resumeRun() { if (phase === 'paused') countdown() }
  function die() {
    stopRepeat()
    ctx.setState({ game: null })
    shakeUntil = performance.now() + 360; shakeAmp = 6
    try { navigator.vibrate?.([20, 40, 30]) } catch {}
    setPhase('dying'); kick()
    later(finishRun, reduced ? 150 : 1000)
  }
  function finishRun() {
    if (!alive || !G || phase !== 'dying') return
    const r = G
    const prevBest = best.score
    const higher = r.score > prevBest && r.score > 0
    if (higher) best = { score: r.score, lines: r.lines, level: r.level, at: Date.now() }
    const record = higher && !unloaded.has('best') // no "new best" claim while the saved best is unknown
    stats = { games: stats.games + 1, lines: stats.lines + r.lines, quads: stats.quads + r.quads, tspins: stats.tspins + r.tspins, timeMs: stats.timeMs + r.timeMs, topLevel: Math.max(stats.topLevel, r.level) }
    runs = [...runs, { s: r.score, l: r.lines, lv: r.level, at: Date.now() }].slice(-30)
    persist(record)
    setPhase('over')
    paintBelow()
    openSheet(`
      <h4 class="mut">Game over · level ${r.level}</h4>
      <div class="big">${n(r.score)}</div>
      ${record ? `<div class="badge">New best${prevBest ? ` · beat ${n(prevBest)}` : ''}!</div>` : `<p class="sub mut">${prevBest ? `Best ${n(prevBest)} · ${r.score >= prevBest * 0.8 ? 'so close!' : 'one more?'}` : r.score ? 'Your saved scores are offline. This game is added once they\'re back.' : 'Clear a line to put points on the board.'}</p>`}
      <div class="stats">
        <div><b>${n(r.lines)}</b><span class="mut">${r.lines === 1 ? 'line' : 'lines'}</span></div>
        <div><b>${n(r.quads)}</b><span class="mut">${r.quads === 1 ? 'quad' : 'quads'}</span></div>
        <div><b>${n(r.pieces)}</b><span class="mut">${r.pieces === 1 ? 'piece' : 'pieces'}</span></div>
        <div><b>${dur(r.timeMs)}</b><span class="mut">time</span></div>
      </div>
      <div class="acts"><button class="btn pri" data-a="again">${svg(IC.play, 16)}Play again</button><button class="btn sec" data-a="home">Back to menu</button></div>`,
    { again: () => startRun(), home: () => goHome() }, () => goHome())
    if (record) celebrate()
  }
  function saveSnap() {
    if (!G || G.over || G.demo) return
    if (G.clearing) return
    ctx.setState({ game: { b: G.board.map((row) => row.map((v) => v || '.').join('')).join('/'), cur: G.cur, q: G.queue, bag: G.bag, hold: G.hold, hu: G.holdUsed, score: G.score, lines: G.lines, level: G.level, start: G.start, timeMs: Math.round(G.timeMs), combo: G.combo, b2b: G.b2b, quads: G.quads, tspins: G.tspins, pieces: G.pieces } })
  }
  function loadSnap(s) {
    try {
      if (!s || typeof s.b !== 'string' || !s.cur) return null
      const rows = s.b.split('/')
      if (rows.length !== TOT || rows.some((r) => r.length !== COLS || /[^.IJLOSTZ]/.test(r))) return null
      const okT = (t) => TYPES.includes(t)
      if (!okT(s.cur.t) || ![0, 1, 2, 3].includes(s.cur.r) || !Array.isArray(s.q) || !s.q.every(okT) || !Array.isArray(s.bag) || !s.bag.every(okT)) return null
      if (s.hold && !okT(s.hold)) return null
      const gm = newGame(STARTS.includes(s.start) ? s.start : 1, false)
      const num = (v) => Math.max(0, Number(v) || 0)
      Object.assign(gm, { board: rows.map((r) => [...r].map((ch) => (ch === '.' ? 0 : ch))), cur: { t: s.cur.t, r: s.cur.r, x: s.cur.x | 0, y: s.cur.y | 0 }, queue: s.q.slice(0, 7), bag: s.bag.slice(0, 7), hold: s.hold || null, holdUsed: !!s.hu, score: num(s.score), lines: num(s.lines), timeMs: num(s.timeMs), combo: Number.isInteger(s.combo) ? s.combo : -1, b2b: !!s.b2b, quads: num(s.quads), tspins: num(s.tspins), pieces: num(s.pieces) })
      gm.level = gm.start + Math.floor(gm.lines / 10)
      fillQueue(gm)
      if (!fits(gm.board, gm.cur.t, gm.cur.r, gm.cur.x, gm.cur.y)) return null
      gm.lowest = gm.cur.y
      return gm
    } catch { return null }
  }

  // ── Persistence ───────────────────────────────────────────────────────────
  // A key that failed to load is merged with what the store holds before it is written, so a
  // game played offline never overwrites the saved best, stats or history with a fresh slate.
  async function mergeUnloaded() {
    for (const k of [...unloaded]) {
      const v = await ctx.store.get(k)
      if (v && typeof v === 'object') {
        if (k === 'best') { const s = num(v.score); if (s > best.score) best = { score: s, lines: num(v.lines), level: num(v.level), at: num(v.at) } }
        if (k === 'stats') stats = { games: stats.games + num(v.games), lines: stats.lines + num(v.lines), quads: stats.quads + num(v.quads), tspins: stats.tspins + num(v.tspins), timeMs: stats.timeMs + num(v.timeMs), topLevel: Math.max(stats.topLevel, num(v.topLevel)) }
        if (k === 'runs' && Array.isArray(v.items)) runs = [...cleanRuns(v.items), ...runs].sort((a, b) => a.at - b.at).slice(-30)
      }
      unloaded.delete(k)
    }
    if (!unloaded.size) loadErr = ''
  }
  async function persist() {
    try {
      await mergeUnloaded()
      await Promise.all([ctx.store.put('stats', { ...stats, updatedAt: Date.now() }), ctx.store.put('runs', { items: runs }), ctx.store.put('best', best)])
      storeErr = ''
    } catch (e) { storeErr = `Couldn't save this game: ${e?.message || 'storage error'}` }
    if (alive) paintBelow()
    try {
      const ok = await ctx.usage?.record?.({ score: best.score, lines: best.lines, level: best.level })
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
  async function loadRecords() {
    loadErr = ''
    const keys = [...unloaded]
    const res = await Promise.allSettled(keys.map((k) => ctx.store.get(k)))
    if (!alive) return
    res.forEach((x, i) => {
      if (x.status !== 'fulfilled') return
      const k = keys[i]; const v = x.value
      unloaded.delete(k)
      if (!v || typeof v !== 'object') return
      // merge (not replace): a game may have finished on this screen while the key was missing
      if (k === 'best' && num(v.score) > best.score) best = { score: num(v.score), lines: num(v.lines), level: num(v.level), at: num(v.at) }
      if (k === 'stats') stats = { games: stats.games + num(v.games), lines: stats.lines + num(v.lines), quads: stats.quads + num(v.quads), tspins: stats.tspins + num(v.tspins), timeMs: stats.timeMs + num(v.timeMs), topLevel: Math.max(stats.topLevel, num(v.topLevel)) }
      if (k === 'runs' && Array.isArray(v.items)) runs = [...cleanRuns(v.items), ...runs].sort((a, b) => a.at - b.at).slice(-30)
    })
    const failed = res.find((x) => x.status === 'rejected')
    if (failed) loadErr = `Your scores couldn't load (${failed.reason?.message || 'storage error'}). You can still play.`
    loaded = true
    if (G) G.beatBest = G.score > best.score
    paintBelow(); paintHud()
  }

  // ── Below the board: games chart, leaderboard, how to play ────────────────
  function barsSvg(items) {
    const w = 320; const h = 84; const gap = 4
    const max = Math.max(100, ...items.map((x) => x.s))
    const bw = (w - gap * (items.length - 1)) / Math.max(items.length, 8)
    const bi = items.reduce((bi2, x, i) => (x.s > items[bi2].s ? i : bi2), 0)
    return `<svg class="bars" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="blk-bg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#ff7a93"/><stop offset="1" stop-color="#ffb27a"/></linearGradient>
      <linearGradient id="blk-bb" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fde047"/><stop offset="1" stop-color="#f59e0b"/></linearGradient></defs>
      ${items.map((x, i) => {
        const bh = Math.max(4, (x.s / max) * (h - 6))
        return `<rect x="${(i * (bw + gap)).toFixed(1)}" y="${(h - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="${Math.min(6, bw / 3).toFixed(1)}" fill="url(#${i === bi ? 'blk-bb' : 'blk-bg'})" opacity="${i === items.length - 1 || i === bi ? 1 : 0.55}"/>`
      }).join('')}</svg>`
  }
  function paintBelow() {
    if (!loaded) return
    const recent = runs.slice(-14)
    const lastRun = runs[runs.length - 1]
    let html = ''
    if (loadErr) html += `<div class="warn"><span>${esc(loadErr)}</span><button data-act="retry">Retry</button></div>`
    else if (storeErr) html += `<div class="warn"><span>${esc(storeErr)}</span><button data-act="resave">Retry</button></div>`
    html += `<div class="card"><h3>Your games<small class="mut">${lastRun ? `last ${DATE.format(new Date(lastRun.at))}` : ''}</small></h3>
      ${recent.length ? barsSvg(recent) : `<div class="empty"><div class="mini">${['T', 'T', 'T', 'S', 'T', 'Z', 'L', 'I', 'O'].map((t, i) => `<i style="background:${[1, 3, 4, 5].includes(i) || i > 5 ? COL[t][0] : 'transparent'}"></i>`).join('')}</div><p class="mut">${unloaded.size ? 'Your saved games will show here once they load.' : 'No games yet. Press Play and your scores will stack up here.'}</p></div>`}
      <div class="stats"${unloaded.size && !runs.length ? ' hidden' : ''}>
        <div><b>${best.score ? n(best.score) : '—'}</b><span class="mut">best</span></div>
        <div><b>${n(stats.games)}</b><span class="mut">${stats.games === 1 ? 'game' : 'games'}</span></div>
        <div><b>${n(stats.lines)}</b><span class="mut">lines</span></div>
        <div><b>${stats.topLevel ? n(stats.topLevel) : '—'}</b><span class="mut">top level</span></div>
      </div></div>`
    if (board.enabled) {
      const me = ctx.user?.id
      const rows = board.entries.map((e) => ({ ...e, sc: Number(e?.data?.score) })).filter((e) => Number.isFinite(e.sc) && e.sc > 0).sort((a, c) => c.sc - a.sc).slice(0, 10)
      if (rows.length) {
        html += `<div class="card"><h3>${svg(IC.crown, 18)}Leaderboard<small class="mut">best score</small></h3><div class="lb">${rows.map((e, i) => {
          const nm = e.name || e.username || 'Player'
          const av = e.avatarUrl ? `<img src="${esc(ctx.image ? ctx.image(e.avatarUrl) : e.avatarUrl)}" alt="" loading="lazy" decoding="async">` : esc(nm.charAt(0).toUpperCase())
          return `<div class="lr${e.userId === me ? ' me' : ''}" style="--i:${i}"><span class="rk${i < 3 ? ' m' + i : ' mut'}">${i + 1}</span><span class="av">${av}</span><span class="nm">${esc(nm)}${e.userId === me ? ' <span class="mut">(you)</span>' : ''}</span><span class="pts">${n(e.sc)}</span></div>`
        }).join('')}</div></div>`
      }
    }
    html += `<div class="card"><h3>How to play</h3><div class="how">
      <div><i>${svg(IC.tap, 18)}</i><span><b>Tap</b> the board to rotate.</span></div>
      <div><i>${svg(IC.swipe, 18)}</i><span><b>Swipe</b> left or right to slide the piece.</span></div>
      <div><i>${svg(IC.down, 18)}</i><span><b>Drag down</b> to soft drop, <b>flick down</b> to slam it.</span></div>
      <div><i>${svg(IC.up, 18)}</i><span><b>Flick up</b> or tap Hold to save a piece for later.</span></div>
      <div><i>${svg(IC.crown, 17)}</i><span>Quads, T-spins, combos and back-to-backs score big. 10 lines = next level.</span></div>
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
    sheet = { layer, panel, onDismiss }
  }
  function closeSheet(instant, dismissed) {
    const s = sheet; if (!s) return
    sheet = null
    s.layer.classList.remove('open'); s.panel.style.transform = ''
    if (instant || reduced) s.layer.remove(); else later(() => s.layer.remove(), 340)
    if (dismissed) s.onDismiss?.()
  }

  // ── Confetti for a new best (canvas, stops on its own) ────────────────────
  function celebrate() {
    if (reduced || ctx.paused) return
    stopConfetti()
    const c = document.createElement('canvas'); c.className = 'confetti'
    const d = Math.min(2, window.devicePixelRatio || 1)
    const w = app.clientWidth; const h = app.clientHeight
    c.width = w * d; c.height = h * d
    c.style.setProperty('width', w + 'px', 'important'); c.style.setProperty('height', h + 'px', 'important')
    app.appendChild(c)
    const cg = c.getContext('2d'); cg.scale(d, d)
    const cols = Object.values(COL).slice(0, 7).map((x) => x[0])
    const ps = Array.from({ length: 110 }, () => ({ x: w / 2 + (Math.random() - 0.5) * 90, y: h * 0.48, vx: (Math.random() - 0.5) * 13, vy: -Math.random() * 14 - 4, s: 6 + Math.random() * 5, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, c: cols[Math.floor(Math.random() * cols.length)] }))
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
      k.cg.save(); k.cg.translate(p.x, p.y); k.cg.rotate(p.rot); k.cg.fillStyle = p.c; rr(k.cg, -p.s / 2, -p.s / 2, p.s, p.s, p.s * 0.25); k.cg.fill(); k.cg.restore()
    }
  }
  function stopConfetti() { if (confetti) { confetti.c.remove(); confetti = null } }

  // ── Input: gestures on the board ──────────────────────────────────────────
  const live = () => phase === 'play' && G && !G.over
  const act = {
    left: () => move(G, -1),
    right: () => move(G, 1),
    down: () => softStep(G),
    rot: () => rotate(G, 1),
    ccw: () => rotate(G, -1),
    drop: () => hardDrop(G),
    hold: () => hold(G)
  }
  function doAct(k) { if (!live()) return false; const ok = act[k](); if (k === 'down' || k === 'drop') paintHud(); kick(); return ok }
  let gs = null
  el.board.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') || (e.pointerType === 'mouse' && e.button !== 0)) return
    if (phase === 'home') { attractUntil = performance.now() + 60000; kick(); return }
    if (!live()) return
    gs = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId, cx: 0, cy: 0, axis: null, hist: [[performance.now(), e.clientY]] }
    try { el.board.setPointerCapture(e.pointerId) } catch {}
  })
  el.board.addEventListener('pointermove', (e) => {
    if (!gs || e.pointerId !== gs.id || !live()) return
    const dx = e.clientX - gs.x; const dy = e.clientY - gs.y
    const now = performance.now()
    gs.hist.push([now, e.clientY]); if (gs.hist.length > 6) gs.hist.shift()
    if (!gs.axis && Math.hypot(dx, dy) > 10) gs.axis = Math.abs(dx) > Math.abs(dy) * 0.9 ? 'h' : (dy > 0 ? 'v' : 'up')
    const unit = cell * 0.92
    if (gs.axis === 'h') {
      const want = Math.trunc(dx / unit)
      while (gs.cx < want) { gs.cx++; doAct('right') }
      while (gs.cx > want) { gs.cx--; doAct('left') }
    } else if (gs.axis === 'v') {
      const want = Math.trunc(dy / unit)
      while (gs.cy < want) { gs.cy++; doAct('down') }
    }
  })
  const endGesture = (e) => {
    if (!gs || e.pointerId !== gs.id) return
    const s = gs; gs = null
    if (e.type !== 'pointerup' || !live()) return
    const dx = e.clientX - s.x; const dy = e.clientY - s.y
    const now = performance.now()
    const h0 = s.hist.find((p) => now - p[0] < 110) || s.hist[0]
    const vy = (e.clientY - h0[1]) / Math.max(16, now - h0[0])
    if (!s.axis && Math.hypot(dx, dy) < 12 && now - s.t < 350) { doAct('rot'); return }
    if (s.axis === 'v' && dy > 26 && vy > 0.75) { doAct('drop'); return }
    if (s.axis === 'up' && dy < -36) doAct('hold')
  }
  el.board.addEventListener('pointerup', endGesture)
  el.board.addEventListener('pointercancel', endGesture)
  el.stage.addEventListener('touchmove', (e) => { if (phase === 'play' || phase === 'count') e.preventDefault() }, { passive: false })

  // ── Input: the button pad (press-and-hold repeats) ────────────────────────
  let rep = null
  function stopRepeat() {
    if (!rep) return
    clearTimeout(rep.t); clearInterval(rep.iv); rep.b.classList.remove('held')
    if (rep.k === 'down' && G) G.soft = false
    rep = null
  }
  el.pad.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('button[data-k]'); if (!b || b.disabled) return
    e.preventDefault()
    stopRepeat()
    const k = b.dataset.k
    b.classList.add('held')
    rep = { b, k, t: 0, iv: 0 }
    if (k === 'down') { if (G) G.soft = true; doAct('down'); return }
    doAct(k)
    if (k === 'left' || k === 'right') rep.t = setTimeout(() => { if (rep && rep.b === b) rep.iv = setInterval(() => { if (!live()) { stopRepeat(); return } doAct(k) }, 48) }, 165)
  })
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) el.pad.addEventListener(ev, () => stopRepeat())
  el.pad.addEventListener('click', (e) => { const b = e.target.closest('button[data-k]'); if (b && e.detail === 0) doAct(b.dataset.k) })

  // ── Input: keyboard ───────────────────────────────────────────────────────
  const onKey = (e) => {
    if (e.target.closest?.('input,textarea,select')) return
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (sheet) { if (e.key === 'Escape') closeSheet(false, true); else if (e.key === 'Enter') startRun(); return }
    const k = String(e.key || '').toLowerCase()
    const map = { arrowleft: 'left', arrowright: 'right', arrowdown: 'down', arrowup: 'rot', x: 'rot', z: 'ccw', ' ': 'drop', c: 'hold', shift: 'hold' }
    if (phase === 'play' && map[k]) { e.preventDefault(); doAct(map[k]); return }
    if (k === 'p' || k === 'escape') { e.preventDefault(); if (phase === 'play') pauseRun(); else if (phase === 'paused' && k === 'p') resumeRun(); return }
    if (k === 'enter' || (k === ' ' && phase !== 'play')) {
      if (phase === 'home') { e.preventDefault(); startRun() } else if (phase === 'paused') { e.preventDefault(); resumeRun() }
    }
  }
  document.addEventListener('keydown', onKey)

  app.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act],[data-start]'); if (!b || b.disabled) return
    if (b.dataset.start) {
      startLv = Number(b.dataset.start); ctx.setState({ start: startLv })
      el.ov.querySelectorAll('[data-start]').forEach((x) => { const on = Number(x.dataset.start) === startLv; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on) })
      paintHud(); return
    }
    const a = b.dataset.act
    if (a === 'play') startRun()
    else if (a === 'pause') { if (phase === 'play') pauseRun(); else if (phase === 'paused') resumeRun() }
    else if (a === 'resume') resumeRun()
    else if (a === 'hold') doAct('hold')
    else if (a === 'end') { if (G) { G.over = true; G.topT = 9999; ctx.setState({ game: null }); setPhase('dying'); finishRun(); draw(performance.now()) } }
    else if (a === 'retry') { el.below.innerHTML = '<div class="card"><div class="sk" style="height:84px;margin-bottom:12px"></div><div class="sk" style="height:52px"></div></div>'; loadRecords().catch(() => {}) }
    else if (a === 'resave') persist(false)
  })

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => layout())
  ro.observe(el.scroll); ro.observe(app)
  const offTheme = ctx.onThemeChange?.(() => { applyTheme(); draw(performance.now()) })
  const offPause = ctx.onPause?.(() => {
    stopRepeat(); gs = null
    if (G && G.clearing) finishClear(G)
    if (phase === 'play' || phase === 'count') { phase = 'paused'; el.stage.classList.remove('live'); paintOverlay(); paintHud(); saveSnap() }
    settle(); flushTimers(); draw(performance.now())
  })
  const offResume = ctx.onResume?.(() => { layout(); if (phase === 'home') { attractUntil = performance.now() + 60000; kick() } })
  ctx.onCleanup(() => {
    alive = false
    if (phase === 'play' || phase === 'paused' || phase === 'count') saveSnap()
    if (raf) cancelAnimationFrame(raf); raf = 0
    for (const t of timers.keys()) clearTimeout(t)
    timers.clear(); stopRepeat(); stopConfetti(); ro.disconnect()
    document.removeEventListener('keydown', onKey)
    offTheme?.(); offPause?.(); offResume?.()
  })

  // ── Start: resume an unfinished game or show the live demo, then load scores
  resetDemo()
  // warm the demo so the title screen opens on a board already in play
  for (let i = 0; i < 260 && !A.over; i++) { drive(A, 90, 85); step(A, 90) }
  if (A.over) resetDemo()
  parts.length = 0; floats.length = 0; trails.length = 0
  layout()
  const snap = loadSnap(ctx.state?.game)
  if (snap) { G = snap; startLv = snap.start; scoreShown = snap.score; el.score.textContent = n(snap.score); setPhase('paused'); paintBg(G.level); draw(performance.now()) } else goHome()

  try { await loadRecords() } catch (e) { loadErr = `Your scores couldn't load (${e?.message || 'storage error'}).`; loaded = true; paintBelow() }
  loadBoard()
}
