// nexow:mobile-ready
// Connect Four — "Night Arcade" edition. You (coral) against a minimax AI (gold) with three
// levels: Chill (shallow and forgiving), Sharp (alpha-beta, 6 plies) and Ruthless (iterative
// deepening alpha-beta under a time budget). Discs fall behind the board face with a little
// bounce, the winning four light up, hints and undo are there when you need them.
// ctx.state: { lv, game, nextFirst, coached }
// ctx.store: 'game' (durable copy of the game in progress), 'stats:<level>', 'recent'
// ctx.usage: wins per level; a small leaderboard only when the widget is published.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'c4'
  root.innerHTML = ''

  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const NUM = new Intl.NumberFormat('en-US')
  const PCT = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 0 })
  const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const LEVELS = ['chill', 'sharp', 'ruthless']
  const LV = {
    chill: { label: 'Chill', hue: '#10b981', blurb: 'Forgiving — it misses things' },
    sharp: { label: 'Sharp', hue: '#3b82f6', blurb: 'Looks six moves ahead' },
    ruthless: { label: 'Ruthless', hue: '#d946ef', blurb: 'Deep search, no mercy' }
  }
  const HINTS = 3
  const COLS = 7
  const ROWS = 6
  const svg = (inner, size = 20) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    bulb: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    restart: '<path d="M3 12a9 9 0 1 0 2.6-6.4"/><path d="M3 4v5h5"/>',
    flag: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
    trophy: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>',
    chip: '<rect x="5" y="5" width="14" height="14" rx="3"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
    down: '<path d="M12 5v13M6 12l6 6 6-6"/>'
  }
  const plural = (k, one, many) => `${NUM.format(k)} ${k === 1 ? one : many}`

  // ── Engine: windows, win test, evaluation, negamax with alpha-beta ────────
  // Cell index i = r * 7 + c, with r = 0 the BOTTOM row. 1 = you, 2 = the AI.
  const WINDOWS = []
  const CELLWIN = Array.from({ length: 42 }, () => [])
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
      const er = r + dr * 3; const ec = c + dc * 3
      if (er < 0 || er >= ROWS || ec < 0 || ec >= COLS) continue
      const w = [0, 1, 2, 3].map((k) => (r + dr * k) * COLS + c + dc * k)
      WINDOWS.push(w); for (const i of w) CELLWIN[i].push(w)
    }
  }
  const ORDER = [3, 2, 4, 1, 5, 0, 6]
  const WIN = 100000
  const isWin = (b, i) => { const p = b[i]; for (const w of CELLWIN[i]) if (b[w[0]] === p && b[w[1]] === p && b[w[2]] === p && b[w[3]] === p) return true; return false }
  const winCells = (b, i) => { const p = b[i]; const out = new Set(); for (const w of CELLWIN[i]) if (w.every((k) => b[k] === p)) w.forEach((k) => out.add(k)); return [...out] }
  function evaluate(b, p) {
    let s = 0
    for (let k = 0; k < WINDOWS.length; k++) {
      const w = WINDOWS[k]; let m = 0; let o = 0
      for (let j = 0; j < 4; j++) { const v = b[w[j]]; if (v === p) m++; else if (v) o++ }
      if (m && o) continue
      if (m === 3) s += 40; else if (m === 2) s += 6; else if (o === 3) s -= 48; else if (o === 2) s -= 6
    }
    for (let r = 0; r < ROWS; r++) { const v = b[r * COLS + 3]; if (v === p) s += 5; else if (v) s -= 5 }
    return s
  }
  const TIMEOUT = { timeout: true }
  // Scores every legal move for `me`, deepening one ply per macrotask so the UI keeps breathing.
  async function analyse(cells, me, maxDepth, ms, exact) {
    const b = Uint8Array.from(cells); const h = heights(cells)
    const legal = ORDER.filter((c) => h[c] < ROWS)
    if (!legal.length) return []
    for (const c of legal) { const i = h[c] * COLS + c; b[i] = me; const w = isWin(b, i); b[i] = 0; if (w) return [{ c, v: WIN }] }
    const deadline = performance.now() + ms
    let nodes = 0
    const neg = (p, depth, alpha, beta, ply) => {
      if ((++nodes & 1023) === 0 && performance.now() > deadline) throw TIMEOUT
      let any = false
      for (let k = 0; k < 7; k++) { const c = ORDER[k]; if (h[c] >= ROWS) continue; any = true; const i = h[c] * COLS + c; b[i] = p; const w = isWin(b, i); b[i] = 0; if (w) return WIN - ply }
      if (!any) return 0
      if (depth <= 0) return evaluate(b, p)
      let best = -Infinity
      for (let k = 0; k < 7; k++) {
        const c = ORDER[k]; if (h[c] >= ROWS) continue
        const i = h[c] * COLS + c; b[i] = p; h[c]++
        const v = -neg(3 - p, depth - 1, -beta, -alpha, ply + 1)
        h[c]--; b[i] = 0
        if (v > best) best = v
        if (v > alpha) alpha = v
        if (alpha >= beta) break
      }
      return best
    }
    let scored = legal.map((c) => ({ c, v: 0 }))
    for (let d = 1; d <= maxDepth; d++) {
      const next = []
      try {
        let alpha = -Infinity
        for (const m of scored) {
          const i = h[m.c] * COLS + m.c; b[i] = me; h[m.c]++
          const v = -neg(3 - me, d - 1, -Infinity, exact ? Infinity : -alpha + 1, 1)
          h[m.c]--; b[i] = 0
          next.push({ c: m.c, v }); if (v > alpha) alpha = v
        }
      } catch (e) {
        if (e !== TIMEOUT) throw e
        b.set(cells); const h2 = heights(cells); for (let c = 0; c < 7; c++) h[c] = h2[c]
        break
      }
      scored = next.sort((x, y) => y.v - x.v || Math.abs(x.c - 3) - Math.abs(y.c - 3))
      if (scored[0].v >= WIN - 50 || performance.now() > deadline - 4) break
      if (scored.length > 1 && scored.slice(1).every((m) => m.v <= -WIN + 50)) break
      await new Promise((r) => setTimeout(r, 0))
      if (!alive) return scored
    }
    return scored
  }
  const heights = (cells) => { const h = new Array(7).fill(0); for (let c = 0; c < 7; c++) { let r = 0; while (r < ROWS && cells[r * COLS + c]) r++; h[c] = r } return h }
  const threatCol = (cells, p) => { const h = heights(cells); const b = Uint8Array.from(cells); for (const c of ORDER) { if (h[c] >= ROWS) continue; const i = h[c] * COLS + c; b[i] = p; const w = isWin(b, i); b[i] = 0; if (w) return c } return -1 }
  async function aiMove(cells, lv) {
    const legal = ORDER.filter((c) => heights(cells)[c] < ROWS)
    if (cells.every((v) => !v)) return lv === 'chill' && Math.random() < 0.5 ? [2, 3, 4][Math.floor(Math.random() * 3)] : 3
    if (lv === 'chill') {
      const win = threatCol(cells, 2); if (win >= 0) return win
      const block = threatCol(cells, 1); if (block >= 0 && Math.random() < 0.7) return block
      if (Math.random() < 0.42) return legal[Math.floor(Math.random() * legal.length)]
      return (await analyse(cells, 2, 2, 120))[0].c
    }
    if (lv === 'sharp') {
      const s = await analyse(cells, 2, 6, 260, true)
      if (s.length > 1 && Math.random() < 0.12 && s[1].v > -WIN + 50 && s[0].v - s[1].v < 40 && s[0].v < WIN - 50) return s[1].c
      return s[0].c
    }
    return (await analyse(cells, 2, 16, 700))[0].c
  }

  // ── Timers & the one rAF loop (drops, win glow, confetti, tweens; idle otherwise) ──
  let alive = true
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  let raf = 0
  let drop = null
  let winFx = null
  let confetti = null
  const tweens = []
  function loop(now) {
    if (drop && now >= drop.t0 + drop.dur) finishDrop()
    stepTweens(now)
    draw(now)
    if (confetti) drawConfetti(now)
    const busy = drop || (winFx && now < winFx.t0 + winFx.dur) || confetti || tweens.length
    raf = busy && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  const kick = () => { if (!raf && !ctx.paused && alive) raf = requestAnimationFrame(loop) }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.c4{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important}
#root.c4 *{overflow-wrap:normal}
#root.c4 svg,#root.c4 canvas{max-height:none!important;max-width:none!important}
#c4-app{--vio:#5b2bff;--vio2:#8b5cff;--you:#ff4d6d;--ai:#ffbe2e;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;overflow:clip;color:var(--tx);background:var(--page);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#c4-app.light{--page:color-mix(in srgb,var(--tbg) 82%,#e9e4ff);--card:var(--tbg);--line:rgba(50,30,120,.08);--shadow:0 1px 2px rgba(40,20,110,.06),0 12px 30px -16px rgba(40,20,110,.32);--soft:rgba(91,43,255,.07);--well:#efeaff}
#c4-app.dark{--vio:#6a3dff;--page:color-mix(in srgb,var(--tbg) 92%,#2a1670);--card:color-mix(in srgb,var(--tbg) 86%,#3b2590);--line:rgba(190,170,255,.12);--shadow:none;--soft:rgba(150,120,255,.1);--well:color-mix(in srgb,var(--tbg) 70%,#1a0f45)}
#c4-app .mut{color:color-mix(in srgb,var(--tx) 56%,transparent)}
#c4-app button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s,box-shadow .2s}
#c4-app button:active{transform:scale(.96)}
#c4-app button:disabled{opacity:.38;cursor:default}
#c4-app button:disabled:active{transform:none}
#c4-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#c4-app .play{display:flex;flex-direction:column;gap:10px}
#c4-app .hd{display:flex;align-items:center;gap:11px;min-height:44px}
#c4-app .logo{width:40px;height:40px;flex:0 0 40px;border-radius:13px;display:grid;grid-template-columns:1fr 1fr;gap:3px;padding:7px;background:linear-gradient(150deg,var(--vio2),var(--vio));box-shadow:0 8px 18px -8px color-mix(in srgb,var(--vio) 85%,transparent)}
#c4-app .logo i{border-radius:50%;background:rgba(255,255,255,.22)}
#c4-app .logo i.y{background:var(--you)}#c4-app .logo i.a{background:var(--ai)}
#c4-app .ttl{flex:1;min-width:0;display:flex;flex-direction:column}
#c4-app .ttl b{font-size:22px;font-weight:850;letter-spacing:-.03em;line-height:1.1}
#c4-app .ttl span{font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root.c4 #c4-app .ib{width:44px;height:44px;min-width:44px;min-height:44px;flex:0 0 44px;border-radius:14px;display:grid;place-items:center;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);font-size:15px}
#c4-app .seg{position:relative;display:grid;grid-template-columns:repeat(3,1fr);padding:4px;border-radius:16px;background:var(--soft)}
#c4-app .seg .pill{position:absolute;top:4px;bottom:4px;left:4px;width:calc((100% - 8px) / 3);border-radius:12px;background:var(--card);box-shadow:var(--shadow);border:1px solid var(--line);transform:translateX(calc(var(--k) * 100%));transition:transform .32s cubic-bezier(.3,.9,.3,1.05)}
#root.c4 #c4-app .seg button{position:relative;z-index:1;min-height:38px;min-width:0;font-size:14.5px;font-weight:700;border-radius:12px;display:flex;align-items:center;justify-content:center;gap:7px;white-space:nowrap}
#c4-app .seg button .dt{width:7px;height:7px;border-radius:50%;background:var(--h)}
#c4-app .seg button[aria-pressed=false]{color:color-mix(in srgb,var(--tx) 60%,transparent)}
#c4-app .vs{position:relative;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:6px;padding:6px;border-radius:20px;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow)}
#c4-app .vs .side{position:relative;display:flex;align-items:center;gap:8px;padding:8px 9px;border-radius:15px;min-width:0;transition:background .3s}
#c4-app .vs .side.r{flex-direction:row-reverse;text-align:right}
#c4-app .vs .side.on.y{background:color-mix(in srgb,var(--you) 13%,transparent)}
#c4-app .vs .side.on.a{background:color-mix(in srgb,var(--ai) 17%,transparent)}
#c4-app .disc{width:30px;height:30px;flex:0 0 30px;border-radius:50%;box-shadow:inset 0 -3px 0 rgba(0,0,0,.18),inset 0 2px 0 rgba(255,255,255,.35)}
#c4-app .disc.y{background:radial-gradient(circle at 36% 32%,#ff98a8,var(--you) 55%,#d62649)}
#c4-app .disc.a{background:radial-gradient(circle at 36% 32%,#ffe28f,var(--ai) 55%,#e08e00)}
#c4-app .vs .side.on .disc{animation:c4bob 1.1s ease-in-out infinite}
#c4-app .vs .nm{display:flex;flex-direction:column;min-width:0}
#c4-app .vs .nm b{font-size:15.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#c4-app .vs .nm span{font-size:12px;font-weight:650;white-space:nowrap;min-height:15px}
#c4-app .vs .sc{font-size:23px;font-weight:850;letter-spacing:-.03em;margin-left:auto}
#c4-app .vs .side.r .sc{margin-left:0;margin-right:auto}
#c4-app .vs .nm .lvd{display:inline-block;width:7px;height:7px;min-height:0;border-radius:50%;background:var(--h);margin-right:5px;vertical-align:1px}
#c4-app.compact .vs .nm span{display:none}
#c4-app .vs .mid{font-size:11px;font-weight:850;letter-spacing:.12em;color:color-mix(in srgb,var(--tx) 40%,transparent)}
#c4-app .dots i{display:inline-block;width:4px;height:4px;margin-left:2px;border-radius:50%;background:currentColor;animation:c4dot 1s infinite}
#c4-app .dots i:nth-child(2){animation-delay:.15s}#c4-app .dots i:nth-child(3){animation-delay:.3s}
#c4-app .stage{position:relative;align-self:center;touch-action:pan-y}
#root.c4 #c4-board{display:block;max-width:none!important;max-height:none!important;cursor:pointer}
#c4-app .coach{position:absolute;left:0;right:0;top:0;display:flex;align-items:center;justify-content:center;pointer-events:none;transition:opacity .3s}
#c4-app .coach .arw{color:var(--you);display:grid;place-items:center;animation:c4arw 1.1s ease-in-out infinite}
#c4-app .msg{min-height:22px;text-align:center;font-size:14.5px;font-weight:700;letter-spacing:-.01em;padding:0 6px}
#c4-app .msg.win{color:var(--you)}#c4-app.dark .msg.win,#c4-app.dark .coach .arw{color:#ff7a90}
#c4-app .tools{display:flex;gap:8px}
#root.c4 #c4-app .tl{flex:1 1 auto;min-height:50px;min-width:0;border-radius:16px;display:flex;align-items:center;justify-content:center;gap:6px;padding:0 6px;font-size:14.5px;font-weight:750;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);white-space:nowrap}
#c4-app .tl svg{flex:0 0 auto}
#c4-app .tl em{font-style:normal;font-size:12px;font-weight:800;min-width:20px;height:20px;padding:0 6px;border-radius:10px;display:inline-grid;place-items:center;background:var(--soft);color:var(--vio2)}
#c4-app.light .tl em{color:var(--vio)}
#root.c4 #c4-app .tl.pri{background:linear-gradient(150deg,var(--vio2),var(--vio));color:#fff;border-color:transparent;box-shadow:0 10px 22px -10px color-mix(in srgb,var(--vio) 90%,transparent)}
#c4-app .tl.glow{animation:c4glow 1.6s ease-in-out infinite}
#c4-app .cardx{margin-top:8px;border-radius:22px;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);padding:16px}
#c4-app .cardx h4{margin:0 0 12px;font-size:13px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;display:flex;align-items:center;gap:8px;color:color-mix(in srgb,var(--tx) 60%,transparent)}
#c4-app .cardx h4 .lvb{margin-left:auto;text-transform:none;letter-spacing:0;font-size:12.5px;display:inline-flex;align-items:center;gap:6px;color:var(--tx)}
#c4-app .cardx h4 .lvb i{width:7px;height:7px;border-radius:50%;background:var(--h)}
#c4-app .tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
#c4-app .tile{border-radius:16px;background:var(--soft);padding:10px 8px;text-align:center}
#c4-app .tile b{display:block;font-size:24px;font-weight:850;letter-spacing:-.03em;line-height:1.1}
#c4-app .tile span{font-size:12px;font-weight:650}
#c4-app .bar{display:flex;height:10px;border-radius:5px;overflow:hidden;margin:14px 0 8px;background:var(--soft)}
#c4-app .bar i{display:block;height:100%;transition:width .6s cubic-bezier(.2,.9,.25,1)}
#c4-app .bar .w{background:var(--you)}#c4-app .bar .d{background:color-mix(in srgb,var(--tx) 30%,transparent)}#c4-app .bar .l{background:var(--ai)}
#c4-app .legend{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 12px;font-size:12.5px;font-weight:650;white-space:nowrap}
#c4-app .legend i{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:1px}
#c4-app .empty{text-align:center;padding:10px 6px 4px;font-size:14px;line-height:1.45}
#c4-app .empty b{display:block;font-size:15.5px;margin-bottom:2px;color:var(--tx)}
#c4-app .rec{display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid var(--line);animation:c4in .4s both}
#c4-app .rec:first-of-type{border-top:0;padding-top:2px}
#c4-app .mini{display:grid;grid-template-columns:repeat(7,7px);gap:2px;padding:4px;border-radius:7px;background:linear-gradient(150deg,var(--vio2),var(--vio));flex:0 0 auto}
#c4-app .mini i{width:7px;height:7px;border-radius:50%;background:var(--well)}
#c4-app .mini i.y{background:var(--you)}#c4-app .mini i.a{background:var(--ai)}#c4-app .mini i.k{box-shadow:0 0 0 1.5px #fff}
#c4-app .rec .tx{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
#c4-app .rec .tx b{font-size:15px;font-weight:800}
#c4-app .rec .tx span{font-size:12.5px;line-height:1.35}
#c4-app .chip{font-size:12px;font-weight:800;padding:4px 9px;border-radius:999px;white-space:nowrap}
#c4-app .chip.win{background:color-mix(in srgb,var(--you) 15%,transparent);color:var(--you)}
#c4-app .chip.loss,#c4-app .chip.resign{background:color-mix(in srgb,var(--ai) 20%,transparent);color:#b67400}
#c4-app.dark .chip.loss,#c4-app.dark .chip.resign{color:var(--ai)}
#c4-app .chip.draw{background:var(--soft)}
#c4-app .lb{display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid var(--line);font-size:14.5px}
#c4-app .lb:first-of-type{border-top:0}
#c4-app .lb .rk{width:22px;font-weight:850;color:color-mix(in srgb,var(--tx) 45%,transparent)}
#c4-app .lb .who{flex:1;min-width:0;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:inherit;text-decoration:none}
#c4-app .lb .me{color:var(--vio2)}
#c4-app .lb .lw{min-width:42px;display:inline-flex;align-items:center;justify-content:flex-end;gap:5px;font-weight:800}
#c4-app .lb .lw i{width:7px;height:7px;border-radius:50%;background:var(--h)}
#c4-app .lb .lw.z{opacity:.4}
#c4-app .sk{height:64px;border-radius:16px;background:linear-gradient(90deg,var(--soft) 0%,color-mix(in srgb,var(--soft) 40%,transparent) 50%,var(--soft) 100%);background-size:200% 100%;animation:c4sh 1.2s linear infinite}
#c4-app .err{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:14px}
#root.c4 #c4-app .err button{min-height:40px;padding:0 14px;border-radius:12px;background:var(--soft);font-weight:750;font-size:14px}
#c4-app .foot{text-align:center;font-size:12px;margin:16px 0 4px}
#c4-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#c4-app .scrim{position:absolute;inset:0;background:rgba(10,5,30,.4);opacity:0;transition:opacity .3s}
#root.c4 #c4-app .sheet{max-width:none!important;max-height:92%!important}
#c4-app .sheet{position:relative;width:100%;overflow:auto;background:var(--card);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding:0 18px max(18px,env(safe-area-inset-bottom));text-align:center}
#c4-app .layer.open .scrim{opacity:1}
#c4-app .layer.open .sheet{transform:translateY(0)}
#c4-app .sheet.drag{transition:none}
#c4-app .grab{display:flex;justify-content:center;padding:10px 0 6px;touch-action:none;cursor:grab}
#c4-app .grab span{width:40px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#c4-app .sheet .big{width:66px;height:66px;margin:8px auto 8px;border-radius:50%;display:grid;place-items:center;animation:c4pop .5s cubic-bezier(.2,1.4,.4,1) both}
#c4-app .sheet .big.y{background:radial-gradient(circle at 36% 32%,#ff98a8,var(--you) 55%,#d62649);color:#fff}
#c4-app .sheet .big.a{background:radial-gradient(circle at 36% 32%,#ffe28f,var(--ai) 55%,#e08e00);color:#5a3a00}
#c4-app .sheet .big.d{background:var(--soft);color:var(--vio2)}
#c4-app .sheet h3{margin:2px 0 4px;font-size:25px;font-weight:850;letter-spacing:-.025em}
#c4-app .sheet p{margin:0 0 14px;font-size:14.5px;line-height:1.4}
#c4-app .sheet .row3{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:4px 0 16px}
#c4-app .sheet .row3 div{border-radius:14px;background:var(--soft);padding:9px 4px}
#c4-app .sheet .row3 b{display:block;font-size:19px;font-weight:850}
#c4-app .sheet .row3 span{font-size:12px;font-weight:650}
#c4-app .sheet .acts{display:flex;flex-direction:column;gap:8px}
#root.c4 #c4-app .sheet .acts button{min-height:52px;border-radius:16px;font-size:16px;font-weight:800;width:100%}
#root.c4 #c4-app .sheet .acts .go{background:linear-gradient(150deg,var(--vio2),var(--vio));color:#fff;box-shadow:0 10px 24px -10px color-mix(in srgb,var(--vio) 90%,transparent)}
#root.c4 #c4-app .sheet .acts .alt{background:var(--soft)}
#root.c4 #c4-app .sheet .acts .warn{background:color-mix(in srgb,var(--ai) 22%,transparent)}
#c4-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;background:color-mix(in srgb,var(--tx) 88%,transparent);color:var(--tbg);font-size:14px;font-weight:700;padding:10px 16px;border-radius:14px;white-space:nowrap;transition:transform .3s,opacity .3s}
#c4-app .toast.on{opacity:1;transform:translate(-50%,0)}
#root.c4 #c4-fx{position:absolute;inset:0;z-index:25;pointer-events:none;max-width:none!important;max-height:none!important}
#c4-app.compact .scroll{overflow:hidden;padding:12px;display:grid;align-content:center}
#c4-app.compact .play{display:grid;grid-template-columns:auto 1fr;grid-template-rows:1fr auto auto;column-gap:12px;row-gap:8px;grid-template-areas:"stage vs" "stage msg" "stage tools";align-items:center}
#c4-app.compact .hd,#c4-app.compact .seg,#c4-app.compact .more,#c4-app.compact .coach{display:none}
#c4-app.compact .stage{grid-area:stage}
#c4-app.compact .vs{grid-area:vs;grid-template-columns:1fr;padding:4px;gap:2px;align-self:end}
#c4-app.compact .vs .mid{display:none}
#c4-app.compact .vs .side,#c4-app.compact .vs .side.r{flex-direction:row;text-align:left;padding:6px 8px;gap:8px}
#c4-app.compact .vs .side.r .sc{margin-left:auto;margin-right:0}
#c4-app.compact .disc{width:20px;height:20px;flex-basis:20px}
#c4-app.compact .vs .nm b{font-size:13.5px}#c4-app.compact .vs .nm span{font-size:11px}
#c4-app.compact .vs .sc{font-size:17px}
#c4-app.compact .msg{grid-area:msg;font-size:12.5px;text-align:left;padding:0 2px;min-height:0}
#c4-app.compact .tools{grid-area:tools;gap:4px}
#root.c4 #c4-app.compact .tl{flex:1 1 0;min-height:36px;border-radius:11px;font-size:0;gap:0;padding:0}
#c4-app.compact .tl em{display:none}
#c4-app.compact .tl svg{width:18px;height:18px}
@keyframes c4bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}
@keyframes c4dot{0%,100%{opacity:.25}50%{opacity:1}}
@keyframes c4arw{0%,100%{transform:translateY(-3px);opacity:.55}50%{transform:translateY(4px);opacity:1}}
@keyframes c4glow{0%,100%{box-shadow:0 0 0 0 color-mix(in srgb,var(--vio) 0%,transparent)}50%{box-shadow:0 0 0 5px color-mix(in srgb,var(--vio) 22%,transparent)}}
@keyframes c4in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes c4pop{from{opacity:0;transform:scale(.4)}to{opacity:1;transform:scale(1)}}
@keyframes c4sh{from{background-position:200% 0}to{background-position:0 0}}
@media (prefers-reduced-motion:reduce){#c4-app *{animation:none!important;transition:none!important}}
`
  root.appendChild(style)

  const app = document.createElement('div')
  app.id = 'c4-app'
  root.appendChild(app)
  app.innerHTML = `
<div class="scroll">
  <div class="play">
    <div class="hd">
      <div class="logo" aria-hidden="true"><i class="y"></i><i class="a"></i><i class="a"></i><i class="y"></i></div>
      <div class="ttl"><b>Connect Four</b><span class="mut" data-r="sub"></span></div>
      <button class="ib" data-act="new" aria-label="New game">${svg(IC.plus, 20)}</button>
    </div>
    <div class="seg" role="group" aria-label="AI level" data-r="seg"><div class="pill"></div>
      ${LEVELS.map((l) => `<button data-lv="${l}" aria-pressed="false" style="--h:${LV[l].hue}"><span class="dt"></span>${LV[l].label}</button>`).join('')}
    </div>
    <div class="vs" data-r="vs">
      <div class="side y" data-r="sy"><span class="disc y"></span><span class="nm"><b data-r="you"></b><span class="mut" data-r="yst"></span></span><span class="sc" data-r="ysc">0</span></div>
      <div class="mid">VS</div>
      <div class="side a r" data-r="sa"><span class="disc a"></span><span class="nm"><b data-r="ainm">AI</b><span class="mut" data-r="ast"></span></span><span class="sc" data-r="asc">0</span></div>
    </div>
    <div class="stage" data-r="stage">
      <canvas id="c4-board" aria-label="Connect Four board" role="img"></canvas>
      <div class="coach" data-r="coach"><span class="arw">${svg(IC.down, 22)}</span></div>
    </div>
    <div class="msg" data-r="msg" aria-live="polite"></div>
    <div class="tools">
      <button class="tl" data-act="undo" aria-label="Undo">${svg(IC.undo, 19)}<span>Undo</span></button>
      <button class="tl" data-act="hint" aria-label="Hint">${svg(IC.bulb, 19)}<span>Hint</span><em data-r="hints">3</em></button>
      <button class="tl" data-act="new" data-r="newbtn" aria-label="New game">${svg(IC.restart, 19)}<span data-r="newlbl">New game</span></button>
    </div>
  </div>
  <div class="more">
    <div class="cardx" data-r="stats"><div class="sk"></div></div>
    <div class="cardx" data-r="recent"><div class="sk"></div></div>
    <div class="cardx" data-r="board" hidden></div>
    <div class="foot mut">Discs fall straight down · four in a row wins — across, up or diagonal.</div>
  </div>
</div>
<canvas id="c4-fx" aria-hidden="true"></canvas>
<div class="toast" data-r="toast"></div>`
  const el = {}
  app.querySelectorAll('[data-r]').forEach((n) => { el[n.dataset.r] = n })
  const cv = app.querySelector('#c4-board')
  const g = cv.getContext('2d')
  const fx = app.querySelector('#c4-fx')
  const fg = fx.getContext('2d')
  const scrollEl = app.querySelector('.scroll')

  // ── Theme & layout ────────────────────────────────────────────────────────
  let compact = false
  let dark = !!ctx.theme?.dark
  function applyTheme() {
    const c = ctx.theme?.colors || {}
    dark = !!ctx.theme?.dark
    app.className = (dark ? 'dark' : 'light') + (compact ? ' compact' : '')
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
    draw(performance.now())
  }
  let S_ = 48; let PAD = 6; let LANE = 48; let BW = 0; let BH = 0; let CH = 0; let dpr = 1
  function layout() {
    const W = app.clientWidth || 390; const H = app.clientHeight || 844
    const wasCompact = compact
    compact = H < 560 && W >= 300
    if (compact !== wasCompact) applyTheme()
    let s
    if (compact) {
      const sw = ((W - 24) * 0.62) / 7.28; const sh = (H - 24) / (6.28 + 0.62)
      s = Math.min(sw, sh)
    } else {
      const sw = (Math.min(W, 640) - 32) / 7.28
      const sh = (H - 12 - 24 - 54 - 56 - 74 - 32 - 60 - 20) / (6.28 + 0.95)
      s = Math.max(30, Math.min(sw, sh, 68))
    }
    S_ = s; PAD = s * 0.14; LANE = compact ? s * 0.62 : s * 0.95
    BW = 7 * s + 2 * PAD; BH = 6 * s + 2 * PAD; CH = LANE + BH + s * 0.22
    dpr = Math.min(3, window.devicePixelRatio || 1)
    cv.width = Math.round(BW * dpr); cv.height = Math.round(CH * dpr)
    cv.style.width = BW + 'px'; cv.style.height = CH + 'px'
    el.coach.style.height = LANE + 'px'
    const fw = app.clientWidth; const fh = app.clientHeight
    if (fx.width !== Math.round(fw * dpr) || fx.height !== Math.round(fh * dpr)) { fx.width = Math.round(fw * dpr); fx.height = Math.round(fh * dpr); fx.style.width = fw + 'px'; fx.style.height = fh + 'px' }
    draw(performance.now())
  }
  const ro = new ResizeObserver(() => layout())
  ro.observe(app)

  // ── Game model ────────────────────────────────────────────────────────────
  const S = ctx.state || {}
  let lv = LEVELS.includes(S.lv) ? S.lv : 'sharp'
  let nextFirst = S.nextFirst === 'a' ? 'a' : 'p'
  let coached = !!S.coached
  let game = null
  let cells = new Array(42).fill(0)
  let hover = -1
  let aim = 3
  let hintCol = -1
  let hintWins = false
  let thinking = false
  let token = 0
  let sheet = null
  let resultDue = false
  const pending = [] // results finished before the record loaded: merged once it does
  const stats = {}
  let recent = []
  let storeErr = ''
  let storeReady = false
  let lbRows = null

  const whoAt = (gm, k) => ((k % 2 === 0) === (gm.first === 'p') ? 1 : 2)
  const turnOf = (gm) => whoAt(gm, gm.moves.length)
  function replay(gm) {
    const b = new Array(42).fill(0); const h = new Array(7).fill(0)
    gm.moves.forEach((c, k) => { if (h[c] < ROWS) { b[h[c] * COLS + c] = whoAt(gm, k); h[c]++ } })
    return b
  }
  function sanitize(x) {
    if (!x || typeof x !== 'object' || !Array.isArray(x.moves)) return null
    const moves = x.moves.filter((c) => Number.isInteger(c) && c >= 0 && c < 7).slice(0, 42)
    const gm = { lv: LEVELS.includes(x.lv) ? x.lv : lv, first: x.first === 'a' ? 'a' : 'p', moves, undos: x.undos | 0, hints: Math.min(HINTS, x.hints | 0), status: ['play', 'win', 'loss', 'draw', 'resign'].includes(x.status) ? x.status : 'play', line: Array.isArray(x.line) ? x.line.filter(Number.isInteger) : [], at: Number(x.at) || 0, start: Number(x.start) || Date.now() }
    return gm
  }
  const pack = (gm) => ({ ...gm, moves: gm.moves.slice(), line: gm.line.slice() })
  let storeT = 0
  function save(now) {
    if (!game) return
    game.at = Date.now()
    ctx.setState({ lv, game: pack(game), nextFirst, coached })
    clearTimeout(storeT)
    const put = () => ctx.store.put('game', pack(game)).catch(() => {})
    if (now) put(); else storeT = setTimeout(put, 700)
  }
  function startNew(first) {
    token++; thinking = false; hover = -1; hintCol = -1; drop = null; winFx = null; resultDue = false
    game = { lv, first: first || nextFirst, moves: [], undos: 0, hints: 0, status: 'play', line: [], at: Date.now(), start: Date.now() }
    nextFirst = game.first === 'p' ? 'a' : 'p'
    cells = new Array(42).fill(0)
    save(true); paintAll(); draw(performance.now())
    if (turnOf(game) === 2) scheduleAI()
  }

  // ── Moves, drops, AI turns ────────────────────────────────────────────────
  const canPlay = () => game && game.status === 'play' && turnOf(game) === 1 && !drop && !thinking && !sheet
  function play(c, who) {
    const h = heights(cells)
    if (h[c] >= ROWS) return false
    const r = h[c]; const i = r * COLS + c
    cells[i] = who; game.moves.push(c); hintCol = -1
    let res = null
    if (isWin(cells, i)) { res = who === 1 ? 'win' : 'loss'; game.line = winCells(cells, i) } else if (game.moves.length >= 42) res = 'draw'
    if (res) game.status = res
    save(false)
    if (res) endGame(res)
    const fall = (ROWS - r)
    const dur = reduced ? 0 : 210 + fall * 42
    drop = { i, c, r, who, t0: performance.now(), dur, res, tk: token }
    drop.timer = later(finishDrop, dur + 40)
    try { navigator.vibrate?.(who === 1 ? 8 : 0) } catch {}
    paintAll(); kick()
    return true
  }
  function finishDrop() {
    if (!drop) return
    const d = drop; drop = null
    clearTimeout(d.timer); timers.delete(d.timer)
    draw(performance.now())
    if (d.tk !== token) return
    if (d.res) {
      winFx = { t0: performance.now(), dur: reduced ? 0 : 1300, who: d.who }
      if (d.res === 'win') burst()
      kick(); paintAll()
      resultDue = true
      later(() => { if (resultDue && game && game.status !== 'play' && !sheet) resultSheet() }, reduced ? 200 : 1150)
      return
    }
    paintAll()
    if (turnOf(game) === 2) scheduleAI()
  }
  function scheduleAI() {
    if (!game || game.status !== 'play' || thinking || ctx.paused) return
    thinking = true; paintAll()
    const tk = token; const t0 = performance.now()
    const minThink = { chill: 380, sharp: 520, ruthless: 620 }[game.lv]
    later(async () => {
      let col = -1
      try { col = await aiMove(cells.slice(), game.lv) } catch { col = ORDER.find((c) => heights(cells)[c] < ROWS) }
      if (tk !== token || !alive) return
      later(() => {
        if (tk !== token || !game || game.status !== 'play') return
        thinking = false
        if (ctx.paused) { paintAll(); return }
        play(col, 2)
      }, Math.max(0, minThink - (performance.now() - t0)))
    }, 50)
  }
  function playerMove(c) {
    if (!canPlay() || c < 0) return
    if (heights(cells)[c] >= ROWS) { toast('That column is full'); return }
    if (!coached) { coached = true }
    hover = -1; aim = c
    play(c, 1)
  }
  function undo() {
    if (!game || game.status !== 'play' || drop || sheet) return
    if (thinking) { token++; thinking = false }
    let k = game.moves.length
    while (k > 0 && whoAt(game, k - 1) === 2) k--
    if (k === 0) return
    k--
    game.moves.length = k; game.undos++; hintCol = -1
    cells = replay(game)
    save(false); paintAll(); draw(performance.now())
    if (turnOf(game) === 2) scheduleAI()
  }
  async function hint() {
    if (!canPlay()) return
    if (game.hints >= HINTS) { toast('No hints left this game'); return }
    game.hints++; thinking = true; paintAll()
    const tk = token
    let s = []
    try { s = await analyse(cells.slice(), 1, 12, 380) } catch {}
    if (tk !== token) return
    thinking = false
    hintCol = s[0]?.c ?? -1
    hintWins = (s[0]?.v ?? 0) >= WIN - 50
    save(false); paintAll(); draw(performance.now())
  }

  // ── Results, stats, recent games, leaderboard ─────────────────────────────
  function applyResult(st, res, yourMoves) {
    if (res === 'win') { st.w++; st.streak++; st.best = Math.max(st.best, st.streak); if (!st.fastest || yourMoves < st.fastest) st.fastest = yourMoves } else if (res === 'draw') st.d++
    else { st.l++; st.streak = 0 }
  }
  function statOf(l) { return stats[l] || (stats[l] = { w: 0, l: 0, d: 0, streak: 0, best: 0, fastest: 0 }) }
  let lastResult = null
  function endGame(res) {
    const st = statOf(game.lv)
    const yourMoves = game.moves.filter((_, k) => whoAt(game, k) === 1).length
    const prev = { ...st }
    const item = { lv: game.lv, res, first: game.first, moves: game.moves.slice(), line: game.line.slice(), at: Date.now(), undos: game.undos }
    applyResult(st, res, yourMoves)
    recent.unshift(item)
    recent = recent.slice(0, 12)
    lastResult = { res, yourMoves, lv: game.lv, prev, newBest: res === 'win' && st.fastest === yourMoves && prev.fastest !== yourMoves }
    if (storeReady) {
      ctx.store.put('stats:' + game.lv, st).catch(() => {})
      ctx.store.put('recent', { items: recent }).catch(() => {})
      recordUsage()
    } else pending.push({ lv: game.lv, res, yourMoves, item })
    save(true)
    paintMore(true)
  }
  async function recordUsage() {
    try {
      const wins = {}; for (const l of LEVELS) wins[l] = statOf(l).w
      const best = Math.max(...LEVELS.map((l) => statOf(l).best))
      const ok = await ctx.usage?.record?.({ wins, best })
      if (ok) loadBoard()
    } catch {}
  }
  async function loadBoard() {
    try {
      const list = await ctx.usage?.list?.({ limit: 100 })
      if (!alive || !Array.isArray(list) || !list.length) return
      lbRows = list.map((r) => ({ ...r, wins: r?.data?.wins || {} }))
        .filter((r) => LEVELS.some((l) => Number(r.wins[l]) > 0))
        .sort((a, b) => (b.wins.ruthless | 0) - (a.wins.ruthless | 0) || (b.wins.sharp | 0) - (a.wins.sharp | 0) || (b.wins.chill | 0) - (a.wins.chill | 0))
        .slice(0, 8)
      paintBoard()
    } catch {}
  }
  function paintBoard() {
    if (!lbRows || !lbRows.length) { el.board.hidden = true; return }
    el.board.hidden = false
    el.board.innerHTML = `<h4>${svg(IC.trophy, 16)} Leaderboard<span class="lvb mut">Wins by level</span></h4>` + lbRows.map((r, k) => {
      const me = ctx.user && r.userId === ctx.user.id
      const nm = esc(r.name || r.username || 'Player')
      const who = r.username ? `<a class="who${me ? ' me' : ''}" href="/${esc(r.username)}">${nm}</a>` : `<span class="who${me ? ' me' : ''}">${nm}</span>`
      return `<div class="lb"><span class="rk">${k + 1}</span>${who}${['ruthless', 'sharp', 'chill'].map((l) => `<span class="lw${r.wins[l] | 0 ? '' : ' z'}" style="--h:${LV[l].hue}" title="${LV[l].label}"><i></i>${NUM.format(r.wins[l] | 0)}</span>`).join('')}</div>`
    }).join('')
  }
  function miniBoard(item) {
    const gm = { first: item.first, moves: item.moves || [] }
    const b = replay(gm); const line = new Set(item.line || [])
    let out = ''
    for (let r = ROWS - 1; r >= 0; r--) for (let c = 0; c < COLS; c++) { const i = r * COLS + c; const v = b[i]; out += `<i class="${v === 1 ? 'y' : v === 2 ? 'a' : ''}${line.has(i) ? ' k' : ''}"></i>` }
    return `<div class="mini" aria-hidden="true">${out}</div>`
  }
  const RES = { win: 'You won', loss: 'AI won', draw: 'Draw', resign: 'Resigned' }
  function paintMore(animate) {
    if (!storeReady) {
      el.stats.innerHTML = storeErr ? `<div class="err"><span class="mut">Couldn’t load your record.</span><button data-act="retry">Retry</button></div>` : '<div class="sk"></div>'
      el.recent.innerHTML = storeErr ? '' : '<div class="sk"></div>'
      el.recent.hidden = !!storeErr
      return
    }
    el.recent.hidden = false
    const st = statOf(lv); const n = st.w + st.l + st.d
    const tile = (k, v, label) => `<div class="tile"><b data-tw="${k}" data-to="${v}">${NUM.format(v)}</b><span class="mut">${label}</span></div>`
    el.stats.innerHTML = `<h4>Your record<span class="lvb" style="--h:${LV[lv].hue}"><i></i>${LV[lv].label}</span></h4>
      <div class="tiles">${tile('w', st.w, 'Wins')}${tile('l', st.l, 'Losses')}${tile('d', st.d, 'Draws')}${tile('s', st.streak, 'Streak')}</div>
      ${n ? `<div class="bar"><i class="w" style="width:${(st.w / n) * 100}%"></i><i class="d" style="width:${(st.d / n) * 100}%"></i><i class="l" style="width:${(st.l / n) * 100}%"></i></div>
      <div class="legend mut"><span><i style="background:var(--you)"></i>${PCT.format(st.w / n)} won</span><span>Best streak ${NUM.format(st.best)}</span><span>${st.fastest ? `Fastest: ${plural(st.fastest, 'move', 'moves')}` : 'No win yet'}</span></div>`
      : `<div class="empty mut" style="padding-top:14px"><b>No ${LV[lv].label} games yet</b>${LV[lv].blurb}. Finish a game and your record lands here.</div>`}`
    if (animate && !reduced && lastResult) {
      const p = lastResult.prev; const from = { w: p.w, l: p.l, d: p.d, s: p.streak }
      el.stats.querySelectorAll('[data-tw]').forEach((n2) => { const a = from[n2.dataset.tw]; const b = Number(n2.dataset.to); if (a !== b && lastResult.lv === lv) { n2.textContent = NUM.format(a); tweens.push({ n: n2, a, b, t0: performance.now() + 900, dur: 700 }) } })
      kick()
    }
    if (!recent.length) {
      el.recent.innerHTML = `<h4>Recent games</h4><div class="empty mut"><b>Your first game is on the board</b>Drop a disc to start — each finished game shows up here with its final position.</div>`
    } else {
      el.recent.innerHTML = '<h4>Recent games</h4>' + recent.slice(0, 8).map((it, k) => {
        const yours = (it.moves || []).filter((_, j) => ((j % 2 === 0) === (it.first === 'p'))).length
        return `<div class="rec" style="animation-delay:${k * 45}ms">${miniBoard(it)}<div class="tx"><b>${RES[it.res] || 'Game'}</b><span class="mut">${LV[it.lv]?.label || ''} · ${plural(yours, 'move', 'moves')}${it.first === 'a' ? ' · AI first' : ''} · ${DAY.format(new Date(it.at))}</span></div><span class="chip ${esc(it.res)}">${it.res === 'win' ? 'W' : it.res === 'draw' ? 'D' : 'L'}</span></div>`
      }).join('')
    }
  }
  function stepTweens(now) {
    for (let k = tweens.length - 1; k >= 0; k--) {
      const t = tweens[k]; const p = Math.min(1, Math.max(0, (now - t.t0) / t.dur))
      t.n.textContent = NUM.format(Math.round(t.a + (t.b - t.a) * (1 - Math.pow(1 - p, 3))))
      if (p >= 1) tweens.splice(k, 1)
    }
  }

  // ── Painting the DOM chrome ───────────────────────────────────────────────
  function paintAll() {
    const k = LEVELS.indexOf(lv)
    el.seg.querySelector('.pill').style.setProperty('--k', k)
    el.seg.querySelectorAll('[data-lv]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lv === lv)))
    const gl = game?.lv || lv
    const st = statOf(gl)
    el.you.textContent = !compact && ctx.user?.name ? ctx.user.name.split(/\s+/)[0].slice(0, 12) : 'You'
    el.ainm.textContent = compact ? 'AI' : 'The AI'
    el.ysc.textContent = NUM.format(st.w); el.asc.textContent = NUM.format(st.l)
    const over = !game || game.status !== 'play'
    const yourTurn = !over && turnOf(game) === 1
    el.sy.classList.toggle('on', yourTurn && !drop)
    el.sa.classList.toggle('on', !over && (thinking || (drop && drop.who === 1)))
    el.yst.textContent = over ? (game?.status === 'win' ? 'Winner' : '') : yourTurn && !drop ? 'Your move' : ''
    el.ast.innerHTML = over && game?.status === 'loss' ? 'Winner' : thinking && !(hintCol < 0 && turnOf(game) === 1) ? 'Thinking<span class="dots"><i></i><i></i><i></i></span>' : `<span class="lvd" style="--h:${LV[gl].hue}"></span>${LV[gl].label}`
    const n = game ? game.moves.length : 0
    el.sub.textContent = !game ? 'Four in a row wins' : over ? `${RES[game.status]} · ${LV[gl].label}` : `Move ${NUM.format(n + 1)} · ${game.first === 'p' ? 'you started' : 'the AI started'}`
    let msg = ''; let cls = 'msg'
    if (!game) msg = ''
    else if (game.status === 'win') { msg = 'Four in a row — you win!'; cls += ' win' } else if (game.status === 'loss') msg = 'The AI connected four.'
    else if (game.status === 'draw') msg = 'Board full — it’s a draw.'
    else if (game.status === 'resign') msg = 'You resigned this one.'
    else if (thinking && hintCol < 0 && turnOf(game) === 1) msg = 'Looking for your best move…'
    else if (thinking) msg = `${LV[gl].label} AI is thinking…`
    else if (hintCol >= 0) msg = hintWins ? `Column ${hintCol + 1} wins it — go!` : `Try column ${hintCol + 1} — it’s your strongest move.`
    else if (yourTurn && !drop) msg = !coached && n === 0 ? 'Tap a column to drop your disc' : (threatCol(cells, 2) >= 0 ? 'Careful — the AI threatens four!' : 'Your move')
    el.msg.className = cls; el.msg.textContent = msg
    el.coach.style.opacity = !coached && yourTurn && n === 0 ? '1' : '0'
    const canUndo = game && game.status === 'play' && !drop && game.moves.some((_, j) => whoAt(game, j) === 1)
    app.querySelector('[data-act="undo"]').disabled = !canUndo
    const hb = app.querySelector('[data-act="hint"]'); hb.disabled = !canPlay() || game.hints >= HINTS
    el.hints.textContent = String(Math.max(0, HINTS - (game?.hints || 0)))
    el.newbtn.classList.toggle('pri', over); el.newbtn.classList.toggle('glow', over && !sheet)
    el.newlbl.textContent = over ? 'Play again' : 'New game'
    cv.setAttribute('aria-label', `Connect Four board, ${msg || 'ready'}`)
  }

  // ── Canvas: board, discs, drop, win glow ──────────────────────────────────
  const center = (r, c) => [PAD + c * S_ + S_ / 2, LANE + PAD + (ROWS - 1 - r) * S_ + S_ / 2]
  const COLORS = {
    1: ['#ff9aaa', '#ff4d6d', '#d0213f', '#a3122d'],
    2: ['#ffe596', '#ffbe2e', '#e08e00', '#a86400']
  }
  function disc(x, y, R, who, alpha = 1) {
    const [hi, mid, lo, rim] = COLORS[who]
    g.globalAlpha = alpha
    const gr = g.createRadialGradient(x - R * 0.35, y - R * 0.4, R * 0.1, x, y, R)
    gr.addColorStop(0, hi); gr.addColorStop(0.5, mid); gr.addColorStop(1, lo)
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, R, 0, Math.PI * 2); g.fill()
    g.strokeStyle = rim; g.lineWidth = Math.max(1, R * 0.07); g.beginPath(); g.arc(x, y, R * 0.68, 0, Math.PI * 2); g.globalAlpha = alpha * 0.45; g.stroke()
    g.globalAlpha = alpha * 0.5; g.strokeStyle = '#fff'; g.lineWidth = Math.max(1, R * 0.06); g.beginPath(); g.arc(x, y, R * 0.68, Math.PI * 1.08, Math.PI * 1.62); g.stroke()
    g.globalAlpha = 1
  }
  function aimRing(x, y, lr) {
    g.fillStyle = dark ? 'rgba(255,77,109,.16)' : 'rgba(255,77,109,.13)'; g.strokeStyle = dark ? 'rgba(255,122,144,.85)' : 'rgba(255,77,109,.62)'; g.lineWidth = 2; g.setLineDash([4, 4])
    g.beginPath(); g.arc(x, y, lr - 1, 0, Math.PI * 2); g.fill(); g.stroke(); g.setLineDash([])
  }
  function rr(x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath() }
  function draw(now) {
    if (!BW) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, BW, CH)
    const R = S_ * 0.39; const HR = S_ * 0.41; const br = S_ * 0.34
    // well (visible through the holes)
    g.fillStyle = dark ? '#120b30' : '#ebe5ff'
    rr(0, LANE, BW, BH, br); g.fill()
    // settled discs (the one in flight is drawn by the drop below)
    for (let i = 0; i < 42; i++) {
      const v = cells[i]; if (!v || (drop && drop.i === i)) continue
      const [x, y] = center((i / COLS) | 0, i % COLS); disc(x, y, R, v)
    }
    if (drop) {
      const [x, y1] = center(drop.r, drop.c); const y0 = LANE * 0.5
      const t = drop.dur ? Math.min(1, Math.max(0, (now - drop.t0) / drop.dur)) : 1
      let y
      if (t < 0.74) { const q = t / 0.74; y = y0 + (y1 - y0) * q * q } else { const q = (t - 0.74) / 0.26; y = y1 - Math.sin(q * Math.PI) * S_ * 0.16 * (1 - q * 0.3) }
      g.save(); rr(0, 0, BW, LANE + BH, br); g.clip(); disc(x, y, R, drop.who); g.restore()
    }
    // board face with holes
    const face = g.createLinearGradient(0, LANE, BW * 0.4, LANE + BH)
    if (dark) { face.addColorStop(0, '#7c4dff'); face.addColorStop(1, '#4519d6') } else { face.addColorStop(0, '#7a4bff'); face.addColorStop(1, '#4b1fe0') }
    g.save()
    g.shadowColor = dark ? 'rgba(0,0,0,.5)' : 'rgba(60,20,170,.32)'; g.shadowBlur = S_ * 0.35; g.shadowOffsetY = S_ * 0.12
    rr(0, LANE, BW, BH, br)
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) { const [x, y] = center(r, c); g.moveTo(x + HR, y); g.arc(x, y, HR, 0, Math.PI * 2, true) }
    g.fillStyle = face; g.fill('evenodd')
    g.restore()
    // hole rims: a soft inner shadow at the top, a highlight at the bottom
    g.lineWidth = Math.max(1, S_ * 0.05)
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const [x, y] = center(r, c)
      g.strokeStyle = 'rgba(20,0,80,.35)'; g.beginPath(); g.arc(x, y, HR - g.lineWidth / 2, Math.PI * 1.05, Math.PI * 1.95); g.stroke()
      g.strokeStyle = 'rgba(255,255,255,.22)'; g.beginPath(); g.arc(x, y, HR - g.lineWidth / 2, Math.PI * 0.15, Math.PI * 0.85); g.stroke()
    }
    // top edge sheen
    g.strokeStyle = 'rgba(255,255,255,.28)'; g.lineWidth = 1.2
    g.beginPath(); g.moveTo(br, LANE + 0.8); g.lineTo(BW - br, LANE + 0.8); g.stroke()
    // hint column
    if (hintCol >= 0 && game?.status === 'play') {
      const x = PAD + hintCol * S_
      g.save(); g.setLineDash([S_ * 0.12, S_ * 0.1]); g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = 2
      rr(x + 2, LANE + PAD * 0.5, S_ - 4, BH - PAD, S_ * 0.4); g.stroke(); g.restore()
    }
    // preview disc in the lane
    const lc = hintCol >= 0 && hover < 0 ? hintCol : hover
    if (game && game.status === 'play' && turnOf(game) === 1 && !drop && !thinking && lc >= 0 && heights(cells)[lc] < ROWS) {
      const [x] = center(0, lc); disc(x, LANE * 0.5, Math.min(R * 0.92, LANE * 0.46), 1, hover >= 0 ? 0.95 : 0.55)
    } else if (game && game.status === 'play' && turnOf(game) === 1 && !drop && !thinking && coached && hover < 0 && !sheet) {
      const c = heights(cells)[aim] < ROWS ? aim : ORDER.find((k) => heights(cells)[k] < ROWS)
      if (c != null) {
        const [x] = center(0, c); const lr = Math.min(R * 0.92, LANE * 0.44)
        aimRing(x, LANE * 0.5, lr)
      }
    } else if (game && game.status === 'play' && game.moves.length === 0 && !coached && turnOf(game) === 1 && !compact) {
      const [x] = center(0, 3); aimRing(x, LANE * 0.5, Math.min(R * 0.92, LANE * 0.44))
    }
    // winning four
    if (game && game.line?.length && game.status !== 'play' && !drop) {
      const t = winFx && winFx.dur ? Math.min(1, (now - winFx.t0) / winFx.dur) : 1
      const pts = game.line.map((i) => center((i / COLS) | 0, i % COLS)).sort((a, b) => a[0] - b[0] || a[1] - b[1])
      g.save()
      g.lineCap = 'round'; g.strokeStyle = 'rgba(255,255,255,.95)'; g.lineWidth = S_ * 0.11
      g.shadowColor = 'rgba(255,255,255,.8)'; g.shadowBlur = S_ * 0.3
      const p = Math.min(1, t * 1.6)
      const [ax, ay] = pts[0]; const [bx, by] = pts[pts.length - 1]
      g.beginPath(); g.moveTo(ax, ay); g.lineTo(ax + (bx - ax) * p, ay + (by - ay) * p); g.stroke()
      g.lineWidth = S_ * 0.06
      pts.forEach(([x, y], k) => { const q = Math.min(1, Math.max(0, t * 2 - k * 0.15)); if (q <= 0) return; g.globalAlpha = q; g.beginPath(); g.arc(x, y, R * (1.02 + 0.18 * (1 - q)), 0, Math.PI * 2); g.stroke() })
      g.restore()
    }
  }

  // ── Confetti (own overlay canvas, same rAF loop, stops when done) ─────────
  function burst() {
    if (reduced) return
    const W = app.clientWidth; const r = cv.getBoundingClientRect(); const ar = app.getBoundingClientRect()
    const ox = r.left - ar.left + r.width / 2; const oy = r.top - ar.top + r.height * 0.45
    const cols = ['#ff4d6d', '#ffbe2e', '#8b5cff', '#ffffff', '#22d3ee']
    const parts = Array.from({ length: 120 }, () => {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.25; const v = 380 + Math.random() * 520
      return { x: ox + (Math.random() - 0.5) * 60, y: oy, vx: Math.cos(a) * v, vy: Math.sin(a) * v, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 12, w: 5 + Math.random() * 5, h: 8 + Math.random() * 8, c: cols[(Math.random() * cols.length) | 0], round: Math.random() < 0.3 }
    })
    confetti = { parts, t0: performance.now(), last: performance.now(), W }
    kick()
  }
  function drawConfetti(now) {
    const c = confetti; const dt = Math.min(0.05, (now - c.last) / 1000); c.last = now
    fg.setTransform(dpr, 0, 0, dpr, 0, 0); fg.clearRect(0, 0, fx.width, fx.height)
    const age = (now - c.t0) / 1000
    for (const p of c.parts) {
      p.vy += 980 * dt; p.vx *= 0.99; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt
      fg.save(); fg.globalAlpha = Math.max(0, 1 - Math.max(0, age - 1.6) / 0.8); fg.translate(p.x, p.y); fg.rotate(p.rot); fg.fillStyle = p.c
      if (p.round) { fg.beginPath(); fg.arc(0, 0, p.w * 0.6, 0, Math.PI * 2); fg.fill() } else fg.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.rot)))
      fg.restore()
    }
    if (age > 2.4) stopConfetti()
  }
  function stopConfetti() { confetti = null; fg.setTransform(1, 0, 0, 1, 0, 0); fg.clearRect(0, 0, fx.width, fx.height) }

  // ── Sheets & toast ────────────────────────────────────────────────────────
  function openSheet(html, onAct) {
    closeSheet(true)
    const layer = document.createElement('div'); layer.className = 'layer'
    layer.innerHTML = `<div class="scrim"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"><span></span></div>${html}</div>`
    app.appendChild(layer)
    const panel = layer.querySelector('.sheet')
    void layer.offsetHeight; layer.classList.add('open')
    sheet = { layer, panel }
    layer.querySelector('.scrim').addEventListener('click', () => closeSheet())
    panel.addEventListener('click', (e) => { const b = e.target.closest('[data-s]'); if (b) onAct(b.dataset.s) })
    const grab = layer.querySelector('.grab'); let y0 = null; let dy = 0
    grab.addEventListener('pointerdown', (e) => { y0 = e.clientY; dy = 0; panel.classList.add('drag'); grab.setPointerCapture?.(e.pointerId) })
    grab.addEventListener('pointermove', (e) => { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); panel.style.transform = `translateY(${dy}px)` })
    const end = () => { if (y0 == null) return; y0 = null; panel.classList.remove('drag'); if (dy > 70) closeSheet(); else panel.style.transform = '' }
    grab.addEventListener('pointerup', end); grab.addEventListener('pointercancel', end)
    paintAll()
  }
  function closeSheet(instant) {
    if (!sheet) return
    const s = sheet; sheet = null
    s.layer.classList.remove('open'); s.panel.style.transform = ''
    if (instant || reduced) s.layer.remove(); else later(() => s.layer.remove(), 340)
    paintAll()
  }
  function resultSheet() {
    resultDue = false
    const r = lastResult || { res: game.status, yourMoves: 0, lv: game.lv }
    const st = statOf(r.lv)
    const title = { win: 'You win!', loss: 'The AI wins', draw: 'It’s a draw', resign: 'Resigned' }[r.res]
    const sub = r.res === 'win' ? `Four in a row in ${plural(r.yourMoves, 'move', 'moves')} on ${LV[r.lv].label}.${r.newBest ? ' Your fastest win yet.' : ''}`
      : r.res === 'loss' ? `${LV[r.lv].label} found the winning line. Run it back — you know its trick now.` : `Forty-two discs and nobody blinked.`
    const up = r.res === 'win' && r.lv !== 'ruthless' ? LEVELS[LEVELS.indexOf(r.lv) + 1] : null
    openSheet(`<div class="big ${r.res === 'win' ? 'y' : r.res === 'loss' ? 'a' : 'd'}">${svg(r.res === 'win' ? IC.trophy : r.res === 'loss' ? IC.chip : IC.restart, 30)}</div>
      <h3>${title}</h3><p class="mut">${sub}</p>
      <div class="row3"><div><b>${NUM.format(st.w)}–${NUM.format(st.l)}</b><span class="mut">Record</span></div><div><b>${NUM.format(st.streak)}</b><span class="mut">Streak</span></div><div><b>${NUM.format(st.best)}</b><span class="mut">Best streak</span></div></div>
      <div class="acts"><button class="go" data-s="again">Rematch${nextFirst === 'a' ? ' · AI starts' : ' · you start'}</button>
      ${up ? `<button class="alt" data-s="up">Try ${LV[up].label}</button>` : ''}<button class="alt" data-s="look">See the board</button></div>`, (a) => {
      if (a === 'again') { closeSheet(); startNew() } else if (a === 'up') { closeSheet(); setLevel(up, true) } else closeSheet()
    })
  }
  const midGame = () => game && game.status === 'play' && game.moves.some((_, j) => whoAt(game, j) === 1)
  function confirmResign(then, label) {
    openSheet(`<h3 style="margin-top:8px">Resign this game?</h3><p class="mut">A game left unfinished counts as a loss on ${LV[game.lv].label}.</p>
      <div class="acts"><button class="warn" data-s="ok">${esc(label)}</button><button class="alt" data-s="no">Keep playing</button></div>`, (a) => {
      closeSheet()
      if (a !== 'ok') return
      token++; thinking = false
      game.status = 'resign'; endGame('resign'); then()
    })
  }
  function newGame() {
    if (sheet) return
    if (midGame()) confirmResign(() => startNew(), 'Resign & start over')
    else if (game && game.status === 'play' && game.moves.length) startNew(game.first)
    else startNew()
  }
  function setLevel(l, force) {
    if (!LV[l]) return
    if (l === lv && !force) return
    const go = () => { lv = l; paintAll(); paintMore(false); startNew() }
    if (!force && midGame()) { confirmResign(go, `Resign & play ${LV[l].label}`); return }
    if (game && game.status === 'play' && !force) { lv = l; game.lv = l; save(false); paintAll(); paintMore(false); if (thinking) { token++; thinking = false; scheduleAI() } return }
    go()
  }
  let toastT = 0
  function toast(t) { el.toast.textContent = t; el.toast.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => el.toast.classList.remove('on'), 1700) }

  // ── Input: board pointer, buttons, keyboard ───────────────────────────────
  const colAt = (clientX) => { const r = cv.getBoundingClientRect(); return Math.max(0, Math.min(6, Math.floor((clientX - r.left - PAD) / S_))) }
  let pid = null
  cv.addEventListener('pointerdown', (e) => { if (!canPlay()) return; pid = e.pointerId; hover = colAt(e.clientX); draw(performance.now()) })
  cv.addEventListener('pointermove', (e) => {
    if (pid === e.pointerId || (e.pointerType === 'mouse' && canPlay())) { const c = colAt(e.clientX); if (c !== hover) { hover = c; draw(performance.now()) } }
  })
  cv.addEventListener('pointerup', (e) => { if (pid !== e.pointerId) return; pid = null; const c = colAt(e.clientX); playerMove(c) })
  cv.addEventListener('pointercancel', () => { pid = null; hover = -1; draw(performance.now()) })
  cv.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && pid == null) { hover = -1; draw(performance.now()) } })
  el.seg.addEventListener('click', (e) => { const b = e.target.closest('[data-lv]'); if (b) setLevel(b.dataset.lv) })
  app.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b || b.closest('.layer')) return
    const a = b.dataset.act
    if (a === 'undo') undo()
    else if (a === 'hint') hint()
    else if (a === 'new') { if (game && game.status !== 'play') { closeSheet(true); startNew() } else newGame() }
    else if (a === 'retry') boot(true)
  })
  const onKey = (e) => {
    if (e.target.closest?.('input,textarea') || e.metaKey || e.ctrlKey || e.altKey) return
    if (sheet) { if (e.key === 'Escape') closeSheet(); return }
    const k = e.key
    if (/^[1-7]$/.test(k)) { e.preventDefault(); playerMove(Number(k) - 1); return }
    if (k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); hover = hover < 0 ? 3 : Math.max(0, Math.min(6, hover + (k === 'ArrowLeft' ? -1 : 1))); draw(performance.now()); return }
    if ((k === 'Enter' || k === ' ' || k === 'ArrowDown') && hover >= 0) { e.preventDefault(); playerMove(hover); return }
    if (k === 'u' || k === 'U') undo()
    else if (k === 'h' || k === 'H') hint()
    else if (k === 'n' || k === 'N') newGame()
  }
  document.addEventListener('keydown', onKey)

  // ── Pause / resume / theme / cleanup ──────────────────────────────────────
  const offTheme = ctx.onThemeChange?.(() => applyTheme())
  const offPause = ctx.onPause?.(() => {
    if (drop) finishDrop()
    if (thinking) { token++; thinking = false }
    stopConfetti(); if (raf) { cancelAnimationFrame(raf); raf = 0 }
    for (const t of timers) clearTimeout(t)
    timers.clear(); clearTimeout(toastT); el.toast.classList.remove('on')
    app.querySelectorAll('.layer:not(.open)').forEach((n) => n.remove())
    save(true); paintAll()
  })
  const offResume = ctx.onResume?.(() => {
    layout(); paintAll()
    if (resultDue && !sheet && game && game.status !== 'play') later(() => { if (resultDue && !sheet) resultSheet() }, 300)
    else if (game && game.status === 'play' && turnOf(game) === 2 && !drop && !sheet) scheduleAI()
  })
  ctx.onCleanup(() => {
    if (game) save(true)
    alive = false
    if (raf) cancelAnimationFrame(raf)
    clearTimeout(storeT); clearTimeout(toastT)
    for (const t of timers) clearTimeout(t)
    timers.clear(); ro.disconnect()
    document.removeEventListener('keydown', onKey)
    offTheme?.(); offPause?.(); offResume?.()
  })

  // ── Boot: resume from ctx.state at once, reconcile with the durable copy ──
  applyTheme()
  layout()
  const fromState = sanitize(S.game)
  if (fromState) { game = fromState; lv = LEVELS.includes(S.lv) ? S.lv : game.lv; cells = replay(game) }
  paintAll(); paintMore(false); draw(performance.now())

  async function boot(retry) {
    storeErr = ''; if (retry) paintMore(false)
    try {
      const rows = await ctx.store.list()
      if (!alive) return
      let durable = null
      for (const l of LEVELS) delete stats[l]
      recent = []
      for (const r of rows || []) {
        const k = String(r?.key || '')
        if (k.startsWith('stats:') && LV[k.slice(6)] && r.value && typeof r.value === 'object') stats[k.slice(6)] = { ...statOf(k.slice(6)), ...r.value }
        else if (k === 'recent' && Array.isArray(r.value?.items)) recent = r.value.items.filter((x) => x && Array.isArray(x.moves) && LV[x.lv]).slice(0, 12)
        else if (k === 'game') durable = sanitize(r.value)
      }
      storeReady = true
      if (pending.length) {
        const touched = new Set()
        for (const p of pending.splice(0)) { applyResult(statOf(p.lv), p.res, p.yourMoves); recent.unshift(p.item); touched.add(p.lv) }
        recent = recent.slice(0, 12)
        for (const l of touched) ctx.store.put('stats:' + l, statOf(l)).catch(() => {})
        ctx.store.put('recent', { items: recent }).catch(() => {})
        recordUsage()
      }
      // the durable copy wins only when clearly newer (another device, or a dropped state write)
      if (durable && (!game || durable.at > game.at + 1000)) { game = durable; cells = replay(game); token++; thinking = false }
    } catch (err) {
      storeErr = err?.message || 'storage error'
    }
    if (!game) startNew()
    else { paintAll(); draw(performance.now()); if (game.status === 'play' && turnOf(game) === 2) scheduleAI() }
    paintMore(false)
    if (!retry) loadBoard()
  }
  await boot(false)
}
