// nexow:mobile-ready
// Sudoku — ink-on-paper edition. Three levels from a local generator (every puzzle has exactly
// one solution, graded by a human-style solver), pencil notes, undo, 3 hints per game, a timer
// that survives pauses, and one saved game per level so you always pick up where you left off.
// ctx.state: { level, games: { easy|medium|hard: game }, coached }
// ctx.store: 'game:<level>' (durable copy of the game in progress), 'stats:<level>', 'recent'
// ctx.usage: best time per level, a small leaderboard only when the widget is published.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'sdk'
  root.innerHTML = ''

  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const NUM = new Intl.NumberFormat('en-US')
  const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const LEVELS = ['easy', 'medium', 'hard']
  const LV = {
    easy: { label: 'Easy', target: 38, hue: '#14b8a6' },
    medium: { label: 'Medium', target: 31, hue: '#f59e0b' },
    hard: { label: 'Hard', target: 22, hue: '#f43f5e' }
  }
  const HINTS = 3
  const HIST = 60
  const svg = (inner, size = 20) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    erase: '<path d="M20 20H9l-5-5a2 2 0 0 1 0-2.8l8.2-8.2a2 2 0 0 1 2.8 0l5 5a2 2 0 0 1 0 2.8L13 19"/><path d="M8.5 9.5l6 6"/>',
    pencil: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    bulb: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/>',
    pause: '<path d="M9 5v14M15 5v14"/>',
    play: '<path d="M8 5l11 7-11 7z" fill="currentColor"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    chev: '<path d="M9 6l6 6-6 6"/>',
    restart: '<path d="M3 12a9 9 0 1 0 2.6-6.4"/><path d="M3 4v5h5"/>',
    trophy: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>'
  }
  const fmt = (ms) => {
    const s = Math.max(0, Math.floor((ms || 0) / 1000)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
  }
  const plural = (k, one, many) => `${NUM.format(k)} ${k === 1 ? one : many}`

  // ── Sudoku engine: geometry, counting solver, generator, grader ───────────
  const ROW = (i) => (i / 9) | 0
  const COL = (i) => i % 9
  const BOX = (i) => ((ROW(i) / 3) | 0) * 3 + ((COL(i) / 3) | 0)
  const UNITS = []
  for (let k = 0; k < 9; k++) {
    UNITS.push(Array.from({ length: 9 }, (_, j) => k * 9 + j))
    UNITS.push(Array.from({ length: 9 }, (_, j) => j * 9 + k))
    const r0 = ((k / 3) | 0) * 3; const c0 = (k % 3) * 3
    UNITS.push(Array.from({ length: 9 }, (_, j) => (r0 + ((j / 3) | 0)) * 9 + c0 + (j % 3)))
  }
  const PEERS = Array.from({ length: 81 }, (_, i) => {
    const out = []
    for (let k = 0; k < 81; k++) if (k !== i && (ROW(k) === ROW(i) || COL(k) === COL(i) || BOX(k) === BOX(i))) out.push(k)
    return out
  })
  const popc = (m) => { let c = 0; while (m) { m &= m - 1; c++ } return c }
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] } return a }

  // Counts solutions up to `limit` (MRV backtracking on bitmasks). `rand` shuffles digit order,
  // which turns the same routine into a random full-grid generator.
  function solve(grid, limit, rand) {
    const a = grid.slice(); const rows = new Array(9).fill(0); const cols = new Array(9).fill(0); const boxes = new Array(9).fill(0)
    for (let i = 0; i < 81; i++) {
      const v = a[i]; if (!v) continue
      const b = 1 << v
      if ((rows[ROW(i)] | cols[COL(i)] | boxes[BOX(i)]) & b) return { count: 0, sol: null }
      rows[ROW(i)] |= b; cols[COL(i)] |= b; boxes[BOX(i)] |= b
    }
    let count = 0; let sol = null; let steps = 0
    const rec = () => {
      if (++steps > 400000) { count = limit; return } // pathological guard
      let best = -1; let bestM = 0; let bestC = 10
      for (let i = 0; i < 81; i++) {
        if (a[i]) continue
        const m = ~(rows[ROW(i)] | cols[COL(i)] | boxes[BOX(i)]) & 0x3fe
        const c = popc(m)
        if (!c) return
        if (c < bestC) { best = i; bestM = m; bestC = c; if (c === 1) break }
      }
      if (best < 0) { count++; if (!sol) sol = a.slice(); return }
      const ds = []; for (let d = 1; d <= 9; d++) if (bestM & (1 << d)) ds.push(d)
      if (rand) shuffle(ds)
      const r = ROW(best); const c = COL(best); const bx = BOX(best)
      for (const d of ds) {
        const b = 1 << d
        a[best] = d; rows[r] |= b; cols[c] |= b; boxes[bx] |= b
        rec()
        a[best] = 0; rows[r] &= ~b; cols[c] &= ~b; boxes[bx] &= ~b
        if (count >= limit) return
      }
    }
    rec()
    return { count, sol }
  }

  // How far naked + hidden singles alone get you: easy and medium must be solvable this way,
  // hard must not be (it needs pencil work).
  function singlesSolvable(grid) {
    const a = grid.slice()
    const cand = (i) => { let m = 0x3fe; for (const p of PEERS[i]) if (a[p]) m &= ~(1 << a[p]); return m }
    for (let guard = 0; guard < 81; guard++) {
      let progress = false
      for (let i = 0; i < 81; i++) {
        if (a[i]) continue
        const m = cand(i)
        if (!m) return false
        if (popc(m) === 1) { a[i] = 31 - Math.clz32(m); progress = true }
      }
      if (!progress) {
        outer: for (const u of UNITS) {
          for (let d = 1; d <= 9; d++) {
            let spot = -1; let n = 0; let has = false
            for (const i of u) { if (a[i] === d) { has = true; break } if (!a[i] && cand(i) & (1 << d)) { spot = i; n++ } }
            if (!has && n === 1) { a[spot] = d; progress = true; break outer }
          }
        }
      }
      if (!a.includes(0)) return true
      if (!progress) return false
    }
    return !a.includes(0)
  }

  function generate(level) {
    const target = LV[level].target
    let fallback = null
    for (let attempt = 0; attempt < 14; attempt++) {
      const full = solve(new Array(81).fill(0), 1, true).sol
      const puz = full.slice()
      let clues = 81
      const order = shuffle(Array.from({ length: 41 }, (_, i) => i))
      for (const i of order) {
        if (clues <= target) break
        const j = 80 - i
        const vi = puz[i]; const vj = puz[j]
        puz[i] = 0; puz[j] = 0
        if (solve(puz, 2).count !== 1) { puz[i] = vi; puz[j] = vj } else clues -= i === j ? 1 : 2
      }
      const easyish = singlesSolvable(puz)
      const pack = { puz, sol: full, clues }
      if (level === 'hard' ? !easyish : easyish && clues <= target + 4) return pack
      if (!fallback || (level === 'hard' ? clues < fallback.clues : easyish)) fallback = pack
    }
    return fallback
  }

  // ── Timers & the one rAF loop (confetti only, idle otherwise) ─────────────
  let alive = true
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  let confetti = null
  let raf = 0
  function loop(now) {
    if (confetti) drawConfetti(now)
    raf = confetti && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  const kick = () => { if (!raf && !ctx.paused) raf = requestAnimationFrame(loop) }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.sdk{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important}
#root.sdk *{overflow-wrap:normal}
#root.sdk svg,#root.sdk canvas{max-height:none!important;max-width:none!important}
#sdk-app{--ink:#2747e8;--ink2:#5a7bff;--sun:#ffb020;--bad:#e5484d;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;overflow:clip;color:var(--tx);background:var(--page);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#sdk-app.light{--page:color-mix(in srgb,var(--tbg) 80%,#efe7d6);--card:color-mix(in srgb,var(--tbg) 97%,#f5efe2);--line:rgba(60,45,20,.08);--shadow:0 1px 2px rgba(60,45,20,.06),0 12px 28px -14px rgba(60,45,20,.28);
  --grid:#1f2a55;--hair:color-mix(in srgb,#1f2a55 20%,#fffdf8);--cell:#fffdf8;--given:#1b2140;--soft:rgba(39,71,232,.07);--peer:rgba(39,71,232,.075);--same:rgba(39,71,232,.17);--selbg:rgba(39,71,232,.26)}
#sdk-app.dark{--ink:#7d97ff;--ink2:#a9b9ff;--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 91%,#8ea2ff);--line:rgba(255,255,255,.08);--shadow:none;
  --grid:color-mix(in srgb,var(--tbg) 40%,#7d97ff);--hair:color-mix(in srgb,var(--tbg) 72%,#7d97ff);--cell:color-mix(in srgb,var(--tbg) 93%,#8ea2ff);--given:#e8ebff;--soft:rgba(125,151,255,.1);--peer:rgba(125,151,255,.09);--same:rgba(125,151,255,.2);--selbg:rgba(125,151,255,.34)}
#sdk-app .mut{color:color-mix(in srgb,var(--tx) 56%,transparent)}
#sdk-app button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s}
#sdk-app button:active{transform:scale(.96)}
#sdk-app button:disabled{opacity:.4}
#sdk-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#sdk-app .play{display:flex;flex-direction:column;gap:10px}
#sdk-app .hd{display:flex;align-items:center;gap:10px;min-height:44px}
#sdk-app .logo{width:40px;height:40px;flex:0 0 40px;border-radius:13px;display:grid;grid-template-columns:repeat(3,1fr);gap:2px;padding:7px;background:var(--ink);box-shadow:0 8px 18px -8px color-mix(in srgb,var(--ink) 80%,transparent)}
#sdk-app .logo i{border-radius:2px;background:rgba(255,255,255,.35)}
#sdk-app .logo i.on{background:#fff}
#sdk-app .logo i.su{background:var(--sun)}
#sdk-app .ttl{flex:1;min-width:0;display:flex;flex-direction:column}
#sdk-app .ttl b{font-size:22px;font-weight:850;letter-spacing:-.03em;line-height:1.1}
#sdk-app .ttl span{font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root.sdk #sdk-app .ib{width:44px;height:44px;min-width:44px;min-height:44px;flex:0 0 44px;border-radius:14px;display:grid;place-items:center;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);font-size:15px}
#sdk-app .seg{position:relative;display:grid;grid-template-columns:repeat(3,1fr);padding:4px;border-radius:16px;background:var(--soft)}
#sdk-app .seg .pill{position:absolute;top:4px;bottom:4px;left:4px;width:calc((100% - 8px) / 3);border-radius:12px;background:var(--card);box-shadow:var(--shadow);border:1px solid var(--line);transform:translateX(calc(var(--k) * 100%));transition:transform .32s cubic-bezier(.3,.9,.3,1.05)}
#root.sdk #sdk-app .seg button{position:relative;z-index:1;min-height:38px;min-width:0;font-size:14.5px;font-weight:700;border-radius:12px;display:flex;align-items:center;justify-content:center;gap:7px;white-space:nowrap}
#sdk-app .seg button .dt{width:7px;height:7px;border-radius:50%;background:var(--h)}
#sdk-app .seg button .rs{width:6px;height:6px;border-radius:50%;background:var(--ink);opacity:.8}
#sdk-app .seg button[aria-pressed=false]{color:color-mix(in srgb,var(--tx) 62%,transparent)}
#sdk-app .status{display:flex;align-items:center;gap:12px;font-size:13.5px;font-weight:650;min-height:24px;padding:0 2px}
#sdk-app:not(.compact) .status .lv{display:none}
#sdk-app .status .lv{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
#sdk-app .status .lv i{width:8px;height:8px;border-radius:50%;background:var(--h)}
#sdk-app .status .sp{flex:1}
#sdk-app .status .ms{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
#sdk-app .status .ms.hot{color:var(--bad)}
#sdk-app .status .tm{font-size:17px;font-weight:800;letter-spacing:-.01em;white-space:nowrap;min-width:52px;text-align:right}
#sdk-app .stage{display:flex;justify-content:center}
#sdk-app .board{position:relative;width:var(--size);height:var(--size);flex:0 0 var(--size);display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);gap:2.5px;padding:2.5px;border-radius:18px;background:var(--grid);box-shadow:var(--shadow);touch-action:manipulation;-webkit-user-select:none;user-select:none}
#sdk-app .bx{display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);gap:1px;background:var(--hair);overflow:hidden}
#sdk-app .bx:nth-child(1){border-top-left-radius:15.5px}#sdk-app .bx:nth-child(3){border-top-right-radius:15.5px}#sdk-app .bx:nth-child(7){border-bottom-left-radius:15.5px}#sdk-app .bx:nth-child(9){border-bottom-right-radius:15.5px}
#sdk-app .c{position:relative;display:grid;place-items:center;background:var(--cell);font-size:calc(var(--size) * .066);font-weight:560;color:var(--ink);line-height:1;cursor:pointer;overflow:hidden}
#sdk-app .c::before{content:"";position:absolute;inset:0;background:transparent;transition:background .16s}
#sdk-app .c.peer::before{background:var(--peer)}
#sdk-app .c.same::before{background:var(--same)}
#sdk-app .c.sel::before{background:var(--selbg)}
#sdk-app .c>b{position:relative;font-weight:inherit}
#sdk-app .c.g{color:var(--given);font-weight:720}
#sdk-app .c.bad{color:var(--bad)}
#sdk-app .c.bad::before{background:color-mix(in srgb,var(--bad) 16%,transparent)}
#sdk-app .c.clash>b{text-decoration:underline 2px color-mix(in srgb,var(--bad) 70%,transparent);text-underline-offset:3px}
#sdk-app .c.hi::after{content:"";position:absolute;right:12%;top:12%;width:calc(var(--size) * .011);height:calc(var(--size) * .011);min-width:4px;min-height:4px;border-radius:50%;background:var(--sun)}
#sdk-app .c.pop>b{animation:sdk-pop .28s cubic-bezier(.2,.9,.3,1.3)}
#sdk-app .c.shk>b{animation:sdk-shk .34s ease}
#sdk-app .c.wave::before{animation:sdk-wave .62s ease both;animation-delay:var(--d,0ms)}
#sdk-app .nt{position:absolute;inset:6%;display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr)}
#sdk-app .nt i{font-style:normal;display:grid;place-items:center;font-size:calc(var(--size) * .031);font-weight:700;color:color-mix(in srgb,var(--tx) 52%,transparent);line-height:1;border-radius:4px}
#sdk-app .nt i.m{color:#fff;background:var(--ink)}
#sdk-app .board.hid .c>b,#sdk-app .board.hid .nt{visibility:hidden}
#sdk-app .board.hid .c::before{background:transparent!important}
#sdk-app .veil{position:absolute;inset:0;border-radius:18px;z-index:3;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;text-align:center;background:color-mix(in srgb,var(--page) 55%,transparent);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);animation:sdk-fade .25s ease both}
#sdk-app .veil b{font-size:20px;font-weight:850}
#sdk-app .veil small{font-size:13.5px}
#root.sdk #sdk-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:50px;min-width:44px;padding:0 22px;border-radius:16px;font-size:16px;font-weight:750;white-space:nowrap}
#sdk-app .btn.pri{color:#fff;background:var(--ink);box-shadow:0 12px 24px -12px color-mix(in srgb,var(--ink) 90%,transparent)}
#sdk-app.dark .btn.pri{color:#0b1030}
#sdk-app .btn.sec{background:var(--soft)}
#sdk-app .tools{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
#root.sdk #sdk-app .tl{position:relative;min-height:56px;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;border-radius:16px;font-size:12.5px;font-weight:700;white-space:nowrap;color:color-mix(in srgb,var(--tx) 78%,transparent)}
#sdk-app .tl em{position:absolute;top:5px;right:calc(50% - 22px);min-width:18px;height:18px;padding:0 5px;border-radius:9px;font-style:normal;font-size:11px;font-weight:850;display:grid;place-items:center;background:var(--sun);color:#3a2600}
#sdk-app .tl.on{color:var(--ink);background:var(--soft)}
#sdk-app .tl .sw{font-size:9.5px;font-weight:850;letter-spacing:.05em;padding:2px 5px;border-radius:6px;background:color-mix(in srgb,var(--tx) 10%,transparent);position:absolute;top:4px;left:calc(50% + 13px);line-height:1}
#sdk-app .tl.on .sw{background:var(--ink);color:#fff}
#sdk-app.dark .tl.on .sw{color:#0b1030}
#sdk-app .pad{display:grid;grid-template-columns:repeat(9,1fr);gap:5px}
#root.sdk #sdk-app .pk{position:relative;min-height:60px;min-width:0;padding:0;border-radius:14px;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;color:var(--ink);font-size:27px;font-weight:600;line-height:1}
#sdk-app .pk small{font-size:10.5px;font-weight:750;color:color-mix(in srgb,var(--tx) 45%,transparent)}
#sdk-app .pk.nm{color:color-mix(in srgb,var(--tx) 70%,transparent);font-size:21px}
#sdk-app .pk.dn{opacity:.32;box-shadow:none}
#sdk-app .pk.dn small{color:var(--ink)}
#sdk-app .coach{font-size:13px;text-align:center;line-height:1.35;min-height:0;transition:opacity .3s}
#sdk-app .coach:empty{display:none}
#sdk-app .side{margin-top:16px;display:flex;flex-direction:column;gap:12px}
#sdk-app .card{background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:22px;padding:16px;animation:sdk-in .4s ease both}
#sdk-app h2{margin:0 0 12px;font-size:15px;font-weight:780;display:flex;align-items:center;gap:8px}
#sdk-app h2 .mut{margin-left:auto;font-size:12.5px;font-weight:650}
#sdk-app .lvs{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
#sdk-app .lvs>div{border-radius:15px;padding:10px 10px 9px;background:var(--soft);min-width:0;position:relative;overflow:hidden}
#sdk-app .lvs>div::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--h)}
#sdk-app .lvs span{display:block;font-size:12px;font-weight:700}
#sdk-app .lvs b{display:block;font-size:20px;font-weight:850;letter-spacing:-.02em;margin:3px 0 1px;white-space:nowrap}
#sdk-app .lvs small{display:block;font-size:11.5px;white-space:nowrap;line-height:1.35}
#sdk-app .rl{display:flex;flex-direction:column}
#sdk-app .rr{display:flex;align-items:center;gap:10px;min-height:44px;border-top:1px solid var(--line);animation:sdk-in .4s ease both;animation-delay:calc(var(--i) * 45ms)}
#sdk-app.light .rr{border-top-color:rgba(60,45,20,.07)}
#sdk-app .rr:first-child{border-top:0}
#sdk-app .tag{font-size:11.5px;font-weight:800;padding:3px 8px;border-radius:8px;color:var(--h);background:color-mix(in srgb,var(--h) 14%,transparent);white-space:nowrap}
#sdk-app .rr .w{flex:1;min-width:0;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sdk-app .rr b{font-size:15px;font-weight:800;white-space:nowrap}
#sdk-app .star{color:var(--sun);display:inline-flex}
#sdk-app .empty{display:flex;gap:12px;align-items:center;font-size:14px;line-height:1.4}
#sdk-app .empty .gl{flex:0 0 46px;height:46px;border-radius:14px;display:grid;place-items:center;background:var(--soft);color:var(--ink)}
#sdk-app .lr{display:flex;align-items:center;gap:10px;min-height:44px;padding:0 8px;border-radius:12px}
#sdk-app .lr .nm{flex:1;min-width:0;font-weight:650;font-size:14.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sdk-app .lr.me{background:var(--soft)}
#sdk-app .rk{width:24px;height:24px;flex:0 0 24px;border-radius:50%;display:grid;place-items:center;font-weight:850;font-size:12.5px;background:var(--soft)}
#sdk-app .rk.m0{background:var(--sun);color:#3a2600}
#sdk-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#sdk-app .scrim{position:absolute;inset:0;background:rgba(10,14,40,.42);opacity:0;transition:opacity .28s}
#root.sdk #sdk-app .sheet{max-width:none!important;max-height:92%!important}
#sdk-app .sheet{position:relative;width:100%;overflow:auto;background:var(--card);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding:0 18px max(18px,env(safe-area-inset-bottom))}
#sdk-app.light .sheet{background:#fffdf8}
#sdk-app .layer.open .scrim{opacity:1}
#sdk-app .layer.open .sheet{transform:translateY(0)}
#sdk-app .sheet.drag{transition:none}
#sdk-app .grab{display:flex;justify-content:center;padding:8px 0 10px;touch-action:none}
#sdk-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#sdk-app .sheet h3{margin:4px 0 4px;font-size:23px;font-weight:850;letter-spacing:-.02em}
#sdk-app .sheet p{margin:0 0 14px;font-size:14.5px;line-height:1.4}
#sdk-app .sheet .ctr{text-align:center}
#root.sdk #sdk-app .opt{width:100%;display:flex;align-items:center;gap:12px;min-height:64px;padding:10px 14px;border-radius:18px;background:var(--soft);margin-bottom:8px;text-align:left;font-size:16px}
#sdk-app .opt .dt{width:12px;height:12px;flex:0 0 12px;border-radius:50%;background:var(--h);box-shadow:0 0 0 4px color-mix(in srgb,var(--h) 22%,transparent)}
#sdk-app .opt .tx{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
#sdk-app .opt .tx b{font-size:16px;font-weight:780}
#sdk-app .opt .tx small{font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sdk-app .acts{display:flex;flex-direction:column;gap:8px;margin-top:8px}
#sdk-app .big{font-size:54px;font-weight:900;letter-spacing:-.04em;line-height:1;margin:8px 0 6px;color:var(--ink)}
#sdk-app .badge{display:inline-flex;align-items:center;gap:6px;margin:4px 0 12px;padding:5px 12px;border-radius:999px;font-size:13px;font-weight:800;color:#3a2600;background:var(--sun)}
#sdk-app .facts{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:6px 0 14px}
#sdk-app .facts div{background:var(--soft);border-radius:14px;padding:10px 6px}
#sdk-app .facts b{display:block;font-size:18px;font-weight:850}
#sdk-app .facts span{font-size:11.5px}
#sdk-app .confetti{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:40}
#sdk-app .sk{border-radius:18px;background:linear-gradient(90deg,var(--soft),color-mix(in srgb,var(--tx) 9%,transparent),var(--soft));background-size:200% 100%;animation:sdk-sh 1.3s linear infinite}
#sdk-app .toast{position:absolute;left:50%;bottom:calc(max(24px,env(safe-area-inset-bottom)) + 4px);transform:translate(-50%,20px);opacity:0;z-index:30;padding:10px 16px;border-radius:14px;font-size:14px;font-weight:650;white-space:nowrap;background:var(--given);color:var(--cell);transition:opacity .25s,transform .25s;pointer-events:none}
#sdk-app .toast.on{opacity:1;transform:translate(-50%,0)}
#sdk-app .err{font-size:14px;line-height:1.4}
#sdk-app .err .btn{margin-top:10px;min-height:44px}
#sdk-app .gen{position:absolute;inset:0;display:grid;place-items:center;z-index:2;font-size:14px;font-weight:650}
#sdk-app .gen span{padding:9px 14px;border-radius:12px;background:var(--card);box-shadow:var(--shadow)}
/* Compact (a short card): board on the left, a 3×3 pad and tools on the right */
#sdk-app.compact .scroll{overflow:hidden;padding:12px;display:grid;align-content:center}
#sdk-app.compact .play{display:grid;grid-template-columns:var(--size) 1fr;grid-template-rows:auto 1fr auto;column-gap:12px;row-gap:8px;grid-template-areas:"stage status" "stage pad" "stage tools"}
#sdk-app.compact .hd,#sdk-app.compact .seg,#sdk-app.compact .coach,#sdk-app.compact .side,#sdk-app.compact .status .mk{display:none}
#sdk-app.compact .stage{grid-area:stage}
#sdk-app.compact .status{grid-area:status;flex-wrap:wrap;gap:4px 8px;font-size:12.5px}
#sdk-app.compact .status .tm{font-size:15px;min-width:0}
#sdk-app.compact .pad{grid-area:pad;grid-template-columns:repeat(3,1fr);gap:4px;align-content:center}
#root.sdk #sdk-app.compact .pk{min-height:0;height:calc((var(--size) - 96px) / 3);font-size:19px;border-radius:10px}
#sdk-app.compact .pk small{display:none}
#sdk-app.compact .tools{grid-area:tools;gap:4px}
#root.sdk #sdk-app.compact .tl{min-height:34px;border-radius:10px;font-size:0;gap:0}
#sdk-app.compact .tl em,#sdk-app.compact .tl .sw{display:none}
#sdk-app.compact .tl.on{background:var(--ink);color:#fff}
#sdk-app.compact .tl svg{width:17px;height:17px}
@keyframes sdk-pop{0%{transform:scale(.4);opacity:0}60%{transform:scale(1.18);opacity:1}100%{transform:scale(1)}}
@keyframes sdk-shk{20%,60%{transform:translateX(-4px)}40%,80%{transform:translateX(4px)}}
@keyframes sdk-wave{0%{background:transparent}35%{background:color-mix(in srgb,var(--ink) 34%,transparent)}100%{background:transparent}}
@keyframes sdk-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes sdk-fade{from{opacity:0}to{opacity:1}}
@keyframes sdk-sh{from{background-position:200% 0}to{background-position:-200% 0}}
#sdk-app .nudge{animation:sdk-shk .34s ease}
@media (prefers-reduced-motion:reduce){#sdk-app *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'sdk-app'
  root.append(style, app)
  let compact = false
  function applyTheme() {
    const c = ctx.theme?.colors || {}
    app.className = (ctx.theme?.dark ? 'dark' : 'light') + (compact ? ' compact' : '')
    app.style.setProperty('--tbg', c.background || (ctx.theme?.dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (ctx.theme?.dark ? '#e5e5e5' : '#171717'))
  }
  applyTheme()
  const offTheme = ctx.onThemeChange?.(() => applyTheme())

  // ── Shell, painted before any await ───────────────────────────────────────
  const logo = [1, 0, 1, 0, 2, 0, 1, 0, 1].map((k) => `<i class="${k === 1 ? 'on' : k === 2 ? 'su' : ''}"></i>`).join('')
  app.innerHTML = `
    <div class="scroll" data-r="scroll">
      <div class="play">
        <header class="hd"><div class="logo" aria-hidden="true">${logo}</div>
          <div class="ttl"><b>Sudoku</b><span class="mut" data-r="sub">Getting a puzzle ready…</span></div>
          <button class="ib" data-act="pause" aria-label="Pause">${svg(IC.pause, 18)}</button>
          <button class="ib" data-act="new" aria-label="New puzzle">${svg(IC.plus, 20)}</button></header>
        <div class="seg" data-r="seg" role="group" aria-label="Level"><div class="pill" data-r="pill"></div>
          ${LEVELS.map((l) => `<button data-lv="${l}" aria-pressed="false" style="--h:${LV[l].hue}"><span class="dt"></span>${LV[l].label}</button>`).join('')}</div>
        <div class="status"><span class="lv" data-r="lv"><i></i><span></span></span><span class="mut mk" data-r="left"></span><span class="sp"></span>
          <span class="ms mut" data-r="mis"></span><span class="tm" data-r="time">00:00</span></div>
        <div class="stage" data-r="stage"><div class="board" data-r="board" role="grid" aria-label="Sudoku board"></div></div>
        <div class="tools">
          <button class="tl" data-act="undo" aria-label="Undo">${svg(IC.undo)}Undo</button>
          <button class="tl" data-act="erase" aria-label="Erase">${svg(IC.erase)}Erase</button>
          <button class="tl" data-act="notes" aria-label="Notes" aria-pressed="false">${svg(IC.pencil)}Notes<span class="sw" data-r="sw">OFF</span></button>
          <button class="tl" data-act="hint" aria-label="Hint">${svg(IC.bulb)}Hint<em data-r="hints">${HINTS}</em></button>
        </div>
        <div class="pad" data-r="pad">${Array.from({ length: 9 }, (_, k) => `<button class="pk" data-d="${k + 1}" aria-label="${k + 1}">${k + 1}<small>9</small></button>`).join('')}</div>
        <div class="coach mut" data-r="coach"></div>
      </div>
      <div class="side" data-r="side"><div class="card"><div class="sk" style="height:86px"></div></div></div>
    </div>
    <div class="toast" data-r="toast"></div>`
  const el = {}
  app.querySelectorAll('[data-r]').forEach((x) => { el[x.dataset.r] = x })
  const cellEls = new Array(81)
  for (let b = 0; b < 9; b++) {
    const bx = document.createElement('div'); bx.className = 'bx'
    const r0 = ((b / 3) | 0) * 3; const c0 = (b % 3) * 3
    for (let j = 0; j < 9; j++) {
      const i = (r0 + ((j / 3) | 0)) * 9 + c0 + (j % 3)
      const c = document.createElement('div'); c.className = 'c'; c.dataset.i = i; c.setAttribute('role', 'gridcell')
      cellEls[i] = c; bx.appendChild(c)
    }
    el.board.appendChild(bx)
  }
  const padKeys = [...el.pad.querySelectorAll('.pk')]
  const showGen = (on) => {
    el.board.querySelector('.gen')?.remove()
    if (!on) return
    const g = document.createElement('div'); g.className = 'gen'; g.innerHTML = '<span class="mut">Building a puzzle with one solution…</span>'
    el.board.appendChild(g)
    cellEls.forEach((c) => { c.className = 'c'; c.innerHTML = '' })
  }

  function layout() {
    const W = app.clientWidth || 390; const H = app.clientHeight || 844
    const wasCompact = compact
    compact = H < 560 && W >= 300
    if (compact !== wasCompact) applyTheme()
    let size
    if (compact) size = Math.max(150, Math.min(H - 24, (W - 24) * 0.64))
    else size = Math.max(232, Math.min((el.stage.clientWidth || W - 32), 480, H - 336))
    app.style.setProperty('--size', Math.floor(size) + 'px')
  }
  layout()
  const ro = new ResizeObserver(() => layout())
  ro.observe(app)

  // ── Game model ────────────────────────────────────────────────────────────
  // game: { id, lv, puz, sol, val (81-char strings), notes:[81 bitmasks], ms, mis, hints, hi:[idx], hist, sel, done, at }
  const S = ctx.state || {}
  let level = LEVELS.includes(S.level) ? S.level : 'easy'
  const games = {}
  let game = null
  let notesMode = false
  let stats = {}
  let recent = []
  let board = { entries: [], enabled: false }
  let sheet = null
  let userPaused = false
  let runSince = 0 // Date.now() when the clock last started, 0 when stopped
  let tick = 0
  let coached = !!S.coached

  const valid81 = (s) => typeof s === 'string' && /^[0-9]{81}$/.test(s)
  function sanitize(g, lv) {
    if (!g || typeof g !== 'object' || !valid81(g.puz) || !valid81(g.sol) || !valid81(g.val) || g.sol.includes('0')) return null
    for (let i = 0; i < 81; i++) if (g.puz[i] !== '0' && (g.puz[i] !== g.sol[i] || g.val[i] !== g.puz[i])) return null
    const notes = Array.isArray(g.notes) && g.notes.length === 81 ? g.notes.map((m) => (Number.isInteger(m) ? m & 0x3fe : 0)) : new Array(81).fill(0)
    return {
      id: String(g.id || Date.now()), lv, puz: g.puz, sol: g.sol, val: g.val.split('').map(Number), notes,
      ms: Math.max(0, Number(g.ms) || 0), mis: Math.max(0, g.mis | 0), hints: Math.min(HINTS, Math.max(0, Number.isInteger(g.hints) ? g.hints : HINTS)),
      hi: Array.isArray(g.hi) ? g.hi.filter((i) => Number.isInteger(i) && i >= 0 && i < 81) : [],
      hist: Array.isArray(g.hist) ? g.hist.slice(-HIST).filter(Array.isArray) : [],
      sel: Number.isInteger(g.sel) && g.sel >= 0 && g.sel < 81 ? g.sel : -1, done: !!g.done, at: Number(g.at) || 0
    }
  }
  const pack = (g) => g && ({ id: g.id, puz: g.puz, sol: g.sol, val: g.val.join(''), notes: g.notes, ms: elapsedOf(g), mis: g.mis, hints: g.hints, hi: g.hi, hist: g.hist, sel: g.sel, done: g.done, at: g.at })
  function freshGame(lv) {
    const p = generate(lv)
    const puz = p.puz.join('')
    const sel = pickStartCell(p.puz)
    return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), lv, puz, sol: p.sol.join(''), val: p.puz.slice(), notes: new Array(81).fill(0), ms: 0, mis: 0, hints: HINTS, hi: [], hist: [], sel, done: false, at: Date.now() }
  }
  function pickStartCell(vals) {
    const order = [40, 30, 50, 31, 49, 39, 41, 22, 58, 32, 48]
    for (const i of order) if (!vals[i]) return i
    return vals.findIndex((v) => !v)
  }
  const given = (i) => game.puz[i] !== '0'
  const correct = (i) => game.val[i] === Number(game.sol[i])
  const leftCount = () => game.val.reduce((n, v, i) => n + (v === Number(game.sol[i]) ? 0 : 1), 0)

  // ── Clock: target-free elapsed time, accumulated whenever it stops ────────
  function elapsedOf(g) { return g.ms + (g === game && runSince ? Date.now() - runSince : 0) }
  const shouldRun = () => game && !game.done && !userPaused && !sheet && !ctx.paused && alive
  function syncClock() {
    const run = shouldRun()
    if (run && !runSince) runSince = Date.now()
    if (!run && runSince) { if (game) game.ms += Date.now() - runSince; runSince = 0 }
    if (run && !tick) tick = setInterval(paintTime, 1000)
    if (!run && tick) { clearInterval(tick); tick = 0 }
    paintTime()
  }
  function paintTime() { if (game) el.time.textContent = fmt(elapsedOf(game)) }

  // ── Persistence: ctx.state right away, a durable ctx.store copy debounced ──
  let storeT = 0
  const dirty = new Set()
  function save(now) {
    if (!game) return
    game.at = Date.now()
    games[level] = game
    const packed = {}
    for (const l of LEVELS) if (games[l]) packed[l] = pack(games[l])
    ctx.setState({ level, games: packed, coached })
    dirty.add(level)
    if (now) flushStore(); else { clearTimeout(storeT); storeT = setTimeout(flushStore, 1500) }
  }
  function flushStore() {
    clearTimeout(storeT); storeT = 0
    for (const l of dirty) {
      const g = games[l]; if (!g) continue
      ctx.store.put('game:' + l, pack(g)).catch(() => {})
    }
    dirty.clear()
  }

  // ── Painting ──────────────────────────────────────────────────────────────
  function paintBoard() {
    if (!game) return
    const sel = game.sel
    const sv = sel >= 0 ? game.val[sel] : 0
    const hiSet = new Set(game.hi)
    for (let i = 0; i < 81; i++) {
      const c = cellEls[i]; const v = game.val[i]
      let cls = 'c'
      if (given(i)) cls += ' g'
      else if (v && !correct(i)) { cls += ' bad' }
      if (hiSet.has(i) && correct(i) && !given(i)) cls += ' hi'
      if (i === sel) cls += ' sel'
      else if (sv && v === sv) cls += ' same'
      else if (sel >= 0 && (ROW(i) === ROW(sel) || COL(i) === COL(sel) || BOX(i) === BOX(sel))) cls += ' peer'
      if (v && !given(i) && !correct(i) && PEERS[i].some((p) => game.val[p] === v)) cls += ' clash'
      const keep = c.className.match(/ (pop|shk|wave)/g)
      c.className = cls + (keep ? keep.join('') : '')
      let html = ''
      if (v) html = `<b>${v}</b>`
      else if (game.notes[i]) {
        html = '<div class="nt">'
        for (let d = 1; d <= 9; d++) html += `<i${sv === d && game.notes[i] & (1 << d) ? ' class="m"' : ''}>${game.notes[i] & (1 << d) ? d : ''}</i>`
        html += '</div>'
      }
      if (c._h !== html) { c.innerHTML = html; c._h = html }
      c.setAttribute('aria-label', `Row ${ROW(i) + 1}, column ${COL(i) + 1}${v ? ', ' + v : ', empty'}`)
    }
  }
  function paintPad() {
    const counts = new Array(10).fill(0)
    if (game) game.val.forEach((v, i) => { if (v && v === Number(game.sol[i])) counts[v]++ })
    padKeys.forEach((k, j) => {
      const d = j + 1; const left = 9 - counts[d]
      k.classList.toggle('dn', !!game && left === 0)
      k.classList.toggle('nm', notesMode)
      k.querySelector('small').textContent = left === 0 ? '✓' : left
    })
  }
  function paintBar() {
    const lvBtns = el.seg.querySelectorAll('button')
    lvBtns.forEach((b, k) => {
      b.setAttribute('aria-pressed', String(LEVELS[k] === level))
      const g = games[LEVELS[k]]
      b.querySelector('.rs')?.remove()
      if (g && !g.done && LEVELS[k] !== level && g.val.some((v, i) => v && g.puz[i] === '0')) b.insertAdjacentHTML('beforeend', '<span class="rs" title="Game in progress"></span>')
    })
    el.pill.style.setProperty('--k', LEVELS.indexOf(level))
    el.lv.style.setProperty('--h', LV[level].hue)
    el.lv.querySelector('span').textContent = LV[level].label
    if (!game) return
    const left = leftCount()
    el.left.textContent = game.done ? 'Solved' : `${NUM.format(left)} to go`
    el.mis.innerHTML = `${svg(IC.x, 13)}${plural(game.mis, 'mistake', 'mistakes')}`
    el.mis.classList.toggle('hot', game.mis > 0)
    el.hints.textContent = game.hints
    el.hints.style.display = game.hints ? '' : 'none'
    const st = stats[level]
    el.sub.textContent = game.done ? 'Solved — start the next one' : st?.bestMs ? `${LV[level].label} · best ${fmt(st.bestMs)}` : `${LV[level].label} · ${81 - game.puz.split('').filter((ch) => ch === '0').length} clues`
    const nb = app.querySelector('[data-act=notes]')
    nb.classList.toggle('on', notesMode); nb.setAttribute('aria-pressed', String(notesMode)); el.sw.textContent = notesMode ? 'ON' : 'OFF'
    app.querySelector('[data-act=undo]').disabled = !game.hist.length || game.done
    app.querySelector('[data-act=hint]').disabled = !game.hints || game.done
    app.querySelector('[data-act=pause]').innerHTML = svg(userPaused ? IC.play : IC.pause, 18)
    app.querySelector('[data-act=pause]').setAttribute('aria-label', userPaused ? 'Resume' : 'Pause')
  }
  function paintVeil() {
    el.board.querySelector('.veil')?.remove()
    el.board.classList.toggle('hid', !!game && userPaused && !game.done)
    if (!game || !userPaused || game.done) return
    const v = document.createElement('div'); v.className = 'veil'
    v.innerHTML = `<b>Paused</b><small class="mut">${esc(LV[level].label)} · ${fmt(elapsedOf(game))} · ${NUM.format(leftCount())} to go</small><button class="btn pri" data-act="resume">${svg(IC.play, 16)}Resume</button>`
    el.board.appendChild(v)
  }
  function paintCoach() {
    el.coach.textContent = !coached && game && !game.done ? 'Tap a cell, then a number. Turn on Notes to pencil in candidates.' : ''
  }
  function paintAll() { paintBoard(); paintPad(); paintBar(); paintVeil(); paintCoach(); paintTime() }
  function flash(i, cls) {
    const c = cellEls[i]; c.classList.remove(cls); void c.offsetWidth; c.classList.add(cls)
    const delay = cls === 'wave' ? parseFloat(c.style.getPropertyValue('--d')) || 0 : 0
    later(() => c.classList.remove(cls), 700 + delay)
  }
  let toastT = 0
  function toast(msg) {
    el.toast.textContent = msg; el.toast.classList.add('on')
    clearTimeout(toastT); toastT = setTimeout(() => el.toast.classList.remove('on'), 1700)
  }
  function nudge(node) { if (reduced) return; node.classList.remove('nudge'); void node.offsetWidth; node.classList.add('nudge'); later(() => node.classList.remove('nudge'), 400) }

  // ── Moves ─────────────────────────────────────────────────────────────────
  const editable = (i) => i >= 0 && !given(i) && !correct(i)
  function pushHist(changes) {
    if (!changes.length) return
    game.hist.push(changes)
    if (game.hist.length > HIST) game.hist.splice(0, game.hist.length - HIST)
  }
  function select(i) {
    if (!game || game.done || userPaused) return
    game.sel = i
    paintBoard(); save()
  }
  function input(d) {
    if (!game || game.done) return
    if (userPaused) { toast('Resume to keep playing'); return }
    const i = game.sel
    if (i < 0) { toast('Pick a cell first'); nudge(el.board); return }
    if (given(i) || correct(i)) { flash(i, 'shk'); return }
    if (notesMode) {
      if (game.val[i]) { toast('Erase the number to add notes'); return }
      pushHist([[i, 0, game.notes[i]]])
      game.notes[i] ^= 1 << d
      paintBoard(); paintBar(); save(); return
    }
    if (game.val[i] === d) return
    const changes = [[i, game.val[i], game.notes[i]]]
    game.val[i] = d; game.notes[i] = 0
    if (!coached) { coached = true; paintCoach() }
    if (d === Number(game.sol[i])) {
      for (const p of PEERS[i]) if (game.notes[p] & (1 << d)) { changes.push([p, game.val[p], game.notes[p]]); game.notes[p] &= ~(1 << d) }
      pushHist(changes)
      paintAll(); flash(i, 'pop')
      celebrateUnits(i)
      if (leftCount() === 0) { win(); return }
    } else {
      pushHist(changes)
      game.mis++
      paintAll(); flash(i, 'shk')
    }
    save()
  }
  function celebrateUnits(i) {
    if (reduced) return
    for (const u of UNITS) {
      if (!u.includes(i) || !u.every((k) => correct(k))) continue
      u.forEach((k) => {
        const dist = Math.abs(ROW(k) - ROW(i)) + Math.abs(COL(k) - COL(i))
        cellEls[k].style.setProperty('--d', dist * 45 + 'ms'); flash(k, 'wave')
      })
    }
  }
  function erase() {
    if (!game || game.done || userPaused) return
    const i = game.sel
    if (!editable(i) || (!game.val[i] && !game.notes[i])) { if (i >= 0) flash(i, 'shk'); return }
    pushHist([[i, game.val[i], game.notes[i]]])
    game.val[i] = 0; game.notes[i] = 0
    paintAll(); save()
  }
  function undo() {
    if (!game || game.done || userPaused) return
    const ch = game.hist.pop()
    if (!ch) { toast('Nothing to undo'); return }
    const hiSet = new Set(game.hi)
    for (const [i, v, m] of ch) { if (hiSet.has(i)) continue; game.val[i] = v; game.notes[i] = m }
    game.sel = ch[0][0]
    paintAll(); flash(ch[0][0], 'pop'); save()
  }
  function hint() {
    if (!game || game.done || userPaused) return
    if (!game.hints) { toast('No hints left in this game'); return }
    let i = game.sel
    if (!editable(i)) {
      // the empty cell with the fewest candidates — the most "logical" next move
      let best = -1; let bestC = 10
      for (let k = 0; k < 81; k++) {
        if (!editable(k)) continue
        let m = 0x3fe; for (const p of PEERS[k]) if (game.val[p] && correct(p)) m &= ~(1 << game.val[p])
        const c = popc(m); if (c < bestC) { best = k; bestC = c }
      }
      i = best
    }
    if (i < 0) return
    const d = Number(game.sol[i])
    game.val[i] = d; game.notes[i] = 0; game.hints--; game.hi.push(i); game.sel = i
    for (const p of PEERS[i]) game.notes[p] &= ~(1 << d)
    paintAll(); flash(i, 'pop'); celebrateUnits(i)
    if (leftCount() === 0) { win(); return }
    save()
  }
  function setNotes(on) { notesMode = on; paintPad(); paintBar() }
  function togglePause(force) {
    if (!game || game.done) return
    userPaused = typeof force === 'boolean' ? force : !userPaused
    syncClock(); paintAll(); save()
  }

  // ── Starting, switching and finishing games ───────────────────────────────
  let genT = 0
  function startNew(lv) {
    closeSheet(true)
    syncClockOff()
    if (lv !== level) { if (game) games[level] = game; level = lv; if (board.enabled) paintSide() }
    game = null; userPaused = false; notesMode = false
    showGen(true); paintBar()
    el.sub.textContent = 'Building a puzzle with one solution…'
    clearTimeout(genT)
    genT = setTimeout(() => {
      if (!alive) return
      game = freshGame(lv)
      games[lv] = game
      showGen(false); paintAll(); syncClock(); save(true)
    }, 40)
  }
  function syncClockOff() { if (runSince && game) { game.ms += Date.now() - runSince; runSince = 0 } }
  function switchLevel(lv) {
    if (lv === level || !game) { if (!game && lv !== level) startNew(lv); return }
    syncClockOff(); games[level] = game
    level = lv
    if (board.enabled) paintSide()
    const g = games[lv]
    if (g && !g.done) { game = g; userPaused = false; notesMode = false; paintAll(); syncClock(); save(); toast(g.val.some((v, i) => v && g.puz[i] === '0') ? `${LV[lv].label} game resumed` : `${LV[lv].label} puzzle`) }
    else startNew(lv)
  }
  function restart() {
    if (!game) return
    closeSheet(true)
    game.val = game.puz.split('').map(Number); game.notes = new Array(81).fill(0)
    game.ms = 0; runSince = 0; game.mis = 0; game.hints = HINTS; game.hi = []; game.hist = []; game.done = false
    game.sel = pickStartCell(game.val)
    userPaused = false; paintAll(); syncClock(); save(true)
    toast('Puzzle restarted')
  }
  async function win() {
    syncClockOff()
    game.done = true; game.sel = -1
    const ms = game.ms; const lv = level
    paintAll(); syncClock(); save(true)
    if (!reduced) {
      for (let i = 0; i < 81; i++) { cellEls[i].style.setProperty('--d', (ROW(i) + COL(i)) * 38 + 'ms'); flash(i, 'wave') }
    }
    const mis = game.mis; const hintsUsed = game.hi.length
    // Stats are read-modify-write: when the first load failed, re-read before writing so a
    // solve never overwrites a record we could not see. If that read fails too, keep it local.
    let canWrite = !sideErr
    if (sideErr) {
      try {
        const [a, b] = await Promise.all([ctx.store.get('stats:' + lv), ctx.store.get('recent')])
        if (a && typeof a === 'object') stats[lv] = a
        if (Array.isArray(b?.items)) recent = b.items.filter((x) => x && Number.isFinite(x.ms)).slice(0, 12)
        canWrite = true
      } catch {}
      if (!alive) return
    }
    const prev = stats[lv] || { solved: 0, bestMs: 0, totalMs: 0, perfect: 0 }
    const isBest = !prev.bestMs || ms < prev.bestMs
    const perfect = mis === 0 && hintsUsed === 0
    const st = { solved: (prev.solved || 0) + 1, bestMs: isBest ? ms : prev.bestMs, totalMs: (prev.totalMs || 0) + ms, perfect: (prev.perfect || 0) + (perfect ? 1 : 0), at: Date.now() }
    stats[lv] = st
    recent = [{ lv, ms, m: mis, h: hintsUsed, at: Date.now() }, ...recent].slice(0, 12)
    if (canWrite) {
      ctx.store.put('stats:' + lv, st).catch(() => {})
      ctx.store.put('recent', { items: recent }).catch(() => {})
    }
    if (!sideErr) paintSide()
    paintBar()
    later(() => {
      burst()
      const nextLv = lv === 'easy' ? 'medium' : lv === 'medium' ? 'hard' : null
      openSheet(`<div class="ctr">
        <h3>Solved!</h3>
        <div class="big">${fmt(ms)}</div>
        ${isBest && st.solved > 1 ? `<div class="badge">${svg(IC.trophy, 15)}New ${esc(LV[lv].label)} best</div>` : isBest ? `<div class="badge">${svg(IC.trophy, 15)}Your first ${esc(LV[lv].label)} solve</div>` : `<p class="mut">${esc(LV[lv].label)} best: ${fmt(st.bestMs)}</p>`}
        <div class="facts"><div><b>${NUM.format(mis)}</b><span class="mut">${mis === 1 ? 'mistake' : 'mistakes'}</span></div><div><b>${NUM.format(hintsUsed)}</b><span class="mut">${hintsUsed === 1 ? 'hint' : 'hints'}</span></div><div><b>${NUM.format(st.solved)}</b><span class="mut">${esc(LV[lv].label)} solved</span></div></div>
        ${perfect ? '<p class="mut">Perfect game — no mistakes, no hints.</p>' : ''}
        <div class="acts"><button class="btn pri" data-a="again">Next ${esc(LV[lv].label)} puzzle</button>
        ${nextLv ? `<button class="btn sec" data-a="up">Try ${esc(LV[nextLv].label)}</button>` : ''}</div></div>`,
      { again: () => startNew(lv), up: () => startNew(nextLv) })
    }, reduced ? 0 : 900)
    try {
      const rec = {}
      for (const l of LEVELS) if (stats[l]?.bestMs) rec[l] = stats[l].bestMs
      const ok = await ctx.usage?.record?.(rec)
      if (ok && alive) loadBoard()
    } catch {}
  }

  // ── Sheets (swipe down to dismiss) ────────────────────────────────────────
  function openSheet(html, actions, onDismiss) {
    closeSheet(true)
    const layer = document.createElement('div'); layer.className = 'layer'
    layer.innerHTML = `<div class="scrim"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"><span></span></div>${html}</div>`
    app.appendChild(layer)
    const panel = layer.querySelector('.sheet')
    void layer.offsetHeight; layer.classList.add('open')
    sheet = { layer, panel, onDismiss }
    syncClock()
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
    syncClock()
  }
  function newSheet() {
    const inProg = game && !game.done && game.val.some((v, i) => v && game.puz[i] === '0')
    const rows = LEVELS.map((l) => {
      const st = stats[l]
      const g = games[l]
      const busy = g && !g.done && g.val.some((v, i) => v && g.puz[i] === '0')
      const sub = [st?.bestMs ? `Best ${fmt(st.bestMs)}` : 'No solves yet', st?.solved ? plural(st.solved, 'solve', 'solves') : '', busy ? 'replaces current game' : ''].filter(Boolean).join(' · ')
      return `<button class="opt" data-a="lv" data-lv="${l}" style="--h:${LV[l].hue}"><span class="dt"></span><span class="tx"><b>${LV[l].label}</b><small class="mut">${esc(sub)}</small></span>${svg(IC.chev, 18)}</button>`
    }).join('')
    openSheet(`<h3>New puzzle</h3><p class="mut">Every puzzle is generated on your device and has exactly one solution.</p>${rows}
      <div class="acts">${inProg ? `<button class="btn sec" data-a="restart">${svg(IC.restart, 17)}Restart this puzzle</button>` : ''}</div>`,
    { lv: (b) => startNew(b.dataset.lv), restart: () => restart() })
  }

  // ── Confetti (canvas, stops on its own) ───────────────────────────────────
  function burst() {
    if (reduced || ctx.paused) return
    stopConfetti()
    const cv = document.createElement('canvas'); cv.className = 'confetti'
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const W = app.clientWidth; const H = app.clientHeight
    cv.width = W * dpr; cv.height = H * dpr
    cv.style.width = W + 'px'; cv.style.height = H + 'px'
    app.appendChild(cv)
    const g = cv.getContext('2d'); g.scale(dpr, dpr)
    const cols = ['#2747e8', '#5a7bff', '#ffb020', '#14b8a6', '#f43f5e', '#ffffff']
    const parts = Array.from({ length: 120 }, () => ({
      x: W / 2 + (Math.random() - 0.5) * 80, y: H * 0.38, vx: (Math.random() - 0.5) * 13, vy: -Math.random() * 13 - 4,
      s: 5 + Math.random() * 6, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.35, c: cols[Math.floor(Math.random() * cols.length)], sq: Math.random() < 0.5
    }))
    confetti = { cv, g, parts, t0: 0, W, H }
    kick()
  }
  function drawConfetti(now) {
    const k = confetti
    if (!k.t0) k.t0 = now
    const life = (now - k.t0) / 2400
    k.g.clearRect(0, 0, k.W, k.H)
    if (life >= 1) { stopConfetti(); return }
    k.g.globalAlpha = Math.min(1, (1 - life) * 2.5)
    for (const p of k.parts) {
      p.vy += 0.38; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.rot += p.vr
      k.g.save(); k.g.translate(p.x, p.y); k.g.rotate(p.rot); k.g.fillStyle = p.c
      if (p.sq) k.g.fillRect(-p.s / 2, -p.s / 2, p.s * 0.8, p.s * 0.8); else k.g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2)
      k.g.restore()
    }
  }
  function stopConfetti() { if (confetti) { confetti.cv.remove(); confetti = null } }

  // ── Side: personal records, recent solves, optional leaderboard ───────────
  let sideErr = null
  function paintSide() {
    if (sideErr) {
      el.side.innerHTML = `<div class="card err"><h2>Your record</h2><div class="mut">Couldn't load your stats: ${esc(sideErr)}. Your puzzle still works.</div><button class="btn sec" data-act="retry">Retry</button></div>`
      return
    }
    const lvCards = LEVELS.map((l) => {
      const st = stats[l]
      const avg = st?.solved ? st.totalMs / st.solved : 0
      return `<div style="--h:${LV[l].hue}"><span>${LV[l].label}</span><b>${st?.bestMs ? fmt(st.bestMs) : '—'}</b>${st?.solved ? `<small class="mut">${plural(st.solved, 'solve', 'solves')}</small><small class="mut">avg ${fmt(avg)}</small>` : '<small class="mut">best time</small><small class="mut">&nbsp;</small>'}</div>`
    }).join('')
    const total = LEVELS.reduce((n, l) => n + (stats[l]?.solved || 0), 0)
    let html = `<div class="card"><h2>Your record<span class="mut">${total ? plural(total, 'puzzle', 'puzzles') + ' solved' : ''}</span></h2><div class="lvs">${lvCards}</div></div>`
    if (recent.length) {
      html += `<div class="card"><h2>Recent solves</h2><div class="rl">${recent.slice(0, 6).map((r, k) => {
        const lv = LV[r.lv] ? r.lv : 'easy'
        const perfect = !r.m && !r.h
        const when = sameDay(r.at) ? 'Today' : DAY.format(new Date(r.at))
        const what = perfect ? 'Perfect' : [r.m ? plural(r.m, 'mistake', 'mistakes') : '', r.h ? plural(r.h, 'hint', 'hints') : ''].filter(Boolean).join(', ')
        return `<div class="rr" style="--i:${k};--h:${LV[lv].hue}"><span class="tag">${LV[lv].label}</span><span class="w mut">${esc(when)} · ${esc(what)}</span>${perfect ? `<span class="star">${svg('<path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z" fill="currentColor" stroke="none"/>', 15)}</span>` : ''}<b>${fmt(r.ms)}</b></div>`
      }).join('')}</div></div>`
    } else {
      html += `<div class="card"><div class="empty"><span class="gl">${svg(IC.trophy, 22)}</span><span class="mut">Finish a puzzle to start your record. An Easy one takes most people 5–10 minutes.</span></div></div>`
    }
    if (board.enabled) {
      const me = ctx.user?.id
      const rows = board.entries.filter((e) => e.ms[level]).sort((a, b) => a.ms[level] - b.ms[level]).slice(0, 10)
      if (rows.length) {
        html += `<div class="card"><h2>${svg(IC.trophy, 17)}Fastest ${esc(LV[level].label)}</h2>${rows.map((e, k) => `<div class="lr${e.userId === me ? ' me' : ''}"><span class="rk${k === 0 ? ' m0' : ''}">${k + 1}</span><span class="nm">${esc(e.name || e.username || 'Player')}${e.userId === me ? ' <span class="mut">(you)</span>' : ''}</span><b>${fmt(e.ms[level])}</b></div>`).join('')}</div>`
      }
    }
    el.side.innerHTML = html
  }
  const sameDay = (t) => { const a = new Date(t); const b = new Date(); return a.toDateString() === b.toDateString() }
  async function loadBoard() {
    try {
      const list = await ctx.usage?.list?.({ limit: 100 })
      if (!alive) return
      const entries = (Array.isArray(list) ? list : []).map((e) => {
        const ms = {}
        for (const l of LEVELS) { const v = Number(e?.data?.[l]); if (Number.isFinite(v) && v > 0) ms[l] = v }
        return { ...e, ms }
      }).filter((e) => Object.keys(e.ms).length)
      board = { entries, enabled: entries.length > 0 }
    } catch { board = { entries: [], enabled: false } }
    paintSide()
  }
  async function loadStore() {
    sideErr = null
    el.side.innerHTML = '<div class="card"><div class="sk" style="height:86px"></div></div>'
    try {
      const rows = await ctx.store.list()
      if (!alive) return null
      const savedGames = {}
      for (const r of rows || []) {
        const k = String(r?.key || '')
        if (k.startsWith('stats:') && LV[k.slice(6)] && r.value && typeof r.value === 'object') stats[k.slice(6)] = r.value
        else if (k === 'recent' && Array.isArray(r.value?.items)) recent = r.value.items.filter((x) => x && Number.isFinite(x.ms)).slice(0, 12)
        else if (k.startsWith('game:') && LV[k.slice(5)]) savedGames[k.slice(5)] = r.value
      }
      paintSide()
      return savedGames
    } catch (err) {
      sideErr = err?.message || 'storage error'
      paintSide()
      return null
    }
  }

  // ── Input: cells, pad, tools, keyboard ────────────────────────────────────
  el.board.addEventListener('click', (e) => {
    if (e.target.closest('[data-act]')) return
    const c = e.target.closest('.c'); if (!c) return
    select(Number(c.dataset.i))
  })
  el.pad.addEventListener('click', (e) => { const k = e.target.closest('.pk'); if (k) input(Number(k.dataset.d)) })
  el.seg.addEventListener('click', (e) => { const b = e.target.closest('[data-lv]'); if (b) switchLevel(b.dataset.lv) })
  app.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b || b.closest('.layer')) return
    const a = b.dataset.act
    if (a === 'undo') undo()
    else if (a === 'erase') erase()
    else if (a === 'notes') setNotes(!notesMode)
    else if (a === 'hint') hint()
    else if (a === 'pause') togglePause()
    else if (a === 'resume') togglePause(false)
    else if (a === 'new') newSheet()
    else if (a === 'retry') boot(true)
  })
  const onKey = (e) => {
    if (e.target.closest?.('input,textarea') || e.metaKey || e.ctrlKey || e.altKey) return
    if (sheet) { if (e.key === 'Escape') closeSheet(false, true); return }
    if (!game) return
    const k = e.key
    if (/^[1-9]$/.test(k)) { e.preventDefault(); input(Number(k)); return }
    if (k === 'Backspace' || k === 'Delete' || k === '0') { e.preventDefault(); erase(); return }
    if (k === 'n' || k === 'N') { setNotes(!notesMode); return }
    if (k === 'u' || k === 'U') { undo(); return }
    if (k === ' ') { e.preventDefault(); togglePause(); return }
    const mv = { ArrowUp: -9, ArrowDown: 9, ArrowLeft: -1, ArrowRight: 1 }[k]
    if (mv) {
      e.preventDefault()
      const s = game.sel < 0 ? 40 : game.sel
      let r = ROW(s); let c = COL(s)
      if (mv === -9) r = (r + 8) % 9; else if (mv === 9) r = (r + 1) % 9; else if (mv === -1) c = (c + 8) % 9; else c = (c + 1) % 9
      select(r * 9 + c)
    }
  }
  document.addEventListener('keydown', onKey)

  // ── Pause / resume / cleanup ──────────────────────────────────────────────
  const offPause = ctx.onPause?.(() => {
    if (game && !game.done && !sheet) userPaused = true // come back to a covered board, clock stopped
    syncClock(); paintAll(); stopConfetti(); if (raf) { cancelAnimationFrame(raf); raf = 0 }
    save(true)
  })
  const offResume = ctx.onResume?.(() => { layout(); syncClock() })
  ctx.onCleanup(() => {
    syncClockOff(); if (game) save(true)
    alive = false
    if (raf) cancelAnimationFrame(raf)
    if (tick) clearInterval(tick)
    clearTimeout(storeT); clearTimeout(genT); clearTimeout(toastT)
    for (const t of timers) clearTimeout(t)
    timers.clear(); stopConfetti(); ro.disconnect()
    document.removeEventListener('keydown', onKey)
    offTheme?.(); offPause?.(); offResume?.()
  })

  // ── Boot: resume from ctx.state at once, reconcile with the durable copy ──
  for (const l of LEVELS) { const g = sanitize(S.games?.[l], l); if (g) games[l] = g }
  if (games[level] && !games[level].done) { game = games[level]; paintAll(); syncClock() } else { showGen(true); paintBar() }

  async function boot(retry) {
    const saved = await loadStore()
    if (!alive) return
    if (saved) {
      let changed = false
      for (const l of LEVELS) {
        const g = sanitize(saved[l], l)
        // the durable copy wins only when it is clearly newer (another device, or a dropped state write)
        if (g && (!games[l] || g.at > games[l].at + 1000)) {
          if (games[l] === game && game) syncClockOff()
          games[l] = g; changed = true
        }
      }
      if (changed && games[level] && !games[level].done) { game = games[level]; showGen(false); paintAll(); syncClock() }
    }
    if (!game || game.done) { if (!retry || !game) startNew(level) }
    else paintBar()
    if (!retry) loadBoard()
  }
  await boot(false)
}
