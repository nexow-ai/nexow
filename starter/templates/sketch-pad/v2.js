// nexow:mobile-ready
// Sketch Pad — finger drawing on a sheet of paper: pen (speed/pressure-sensitive), marker,
// highlighter and eraser, 14 colors + a custom one, per-tool brush sizes, mirror mode,
// four paper patterns and a chalkboard surface, undo/redo (buttons, Ctrl/Cmd+Z, two-finger
// tap to undo, three-finger tap to redo), and a gallery of saved sketches.
// Storage: ctx.store 'sketch:<id>' (one saved sketch each: page size, paper and the transparent
// PNG/WebP layer at full resolution — inline when ≤60 KB, else split over 'part:sketch:<id>:<n>'),
// 'draft' (the sheet on the desk, autosaved; same layout, parts under 'part:draft:<n>'). ctx.state: tool, color,
// sizes, paper defaults, mirror, intro / hidden-examples flags. First launch draws an example
// doodle (clearly labelled, "Start fresh" clears it, undoable); the gallery offers 3 examples.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'skp'
  root.innerHTML = ''

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
  const when = (t) => { const d = new Date(t); const today = new Date(); return (d.toDateString() === today.toDateString() ? 'Today' : DAY.format(d)) + ' · ' + TIME.format(d) }
  const uid = () => (crypto?.randomUUID?.() || (Date.now().toString(36) + Math.random().toString(36).slice(2))).replace(/-/g, '').slice(0, 16)
  const svg = (inner, size = 22, extra = '') => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${inner}</svg>`
  const IC = {
    pen: '<path d="M4 20l1.2-4.6L15.6 5a2.2 2.2 0 0 1 3.2 0l.2.2a2.2 2.2 0 0 1 0 3.2L8.6 18.8z"/><path d="M13.6 7l3.4 3.4"/>',
    marker: '<path d="M15.2 2.8l6 6-8.4 8.4-6-6z"/><path d="M6.8 11.2L4.6 16.6 3.4 20.6l4-1.2 5.4-2.2"/><path d="M12.6 5.4l6 6"/>',
    hl: '<path d="M9 13.5l-2 2.5 2 2h3l2-2.2"/><path d="M9 13.5l6.4-9 4.6 3.6-6 8.1"/><path d="M4 21h8"/>',
    eraser: '<path d="M8.5 20H20"/><path d="M5.2 15.8l9.6-10.6a2 2 0 0 1 2.9-.1l2.3 2.3a2 2 0 0 1 0 2.8L11 20H8.6l-3.3-3.3a.7.7 0 0 1-.1-.9z"/><path d="M9.6 11l4.6 4.6"/>',
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
    grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
    save: '<path d="M12 4v10"/><path d="M7.5 9.8L12 14.3l4.5-4.5"/><path d="M5 19.5h14"/>',
    more: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
    trash: '<path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6.5 7l1 12.5h9l1-12.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    mirror: '<path d="M12 3v18" stroke-dasharray="2 2.6"/><path d="M9 7L4 17h5z"/><path d="M15 7l5 10h-5z"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18"/>'
  }
  const TOOLS = [
    { id: 'pen', name: 'Pen', min: 1, max: 24, def: 4 },
    { id: 'marker', name: 'Marker', min: 2, max: 40, def: 10 },
    { id: 'hl', name: 'Highlighter', min: 6, max: 48, def: 20 },
    { id: 'eraser', name: 'Eraser', min: 6, max: 60, def: 22 }
  ]
  const TOOL = Object.fromEntries(TOOLS.map((t) => [t.id, t]))
  const PALETTE = [
    ['#1d1b22', 'Ink'], ['#6b7080', 'Graphite'], ['#ffffff', 'White'], ['#ff5c39', 'Coral'], ['#e11d48', 'Cherry'],
    ['#ff6fb5', 'Bubblegum'], ['#8b5cf6', 'Violet'], ['#4f46e5', 'Indigo'], ['#38bdf8', 'Sky'], ['#14b8a6', 'Teal'],
    ['#22c55e', 'Leaf'], ['#facc15', 'Sun'], ['#fb923c', 'Tangerine'], ['#a16207', 'Cocoa']
  ]
  const PAPERS = [['plain', 'Plain'], ['dots', 'Dots'], ['grid', 'Grid'], ['lines', 'Lines']]
  const TONES = [['paper', 'Paper'], ['chalk', 'Chalkboard']]
  const LIMIT = 60000 // dataURL chars per stored image (ctx.store caps a key at 64 KB)
  const EXPORT_K = 2

  // ── Prefs (ctx.state) ─────────────────────────────────────────────────────
  const S = ctx.state || {}
  const prefs = {
    tool: TOOL[S.tool] ? S.tool : 'pen',
    color: typeof S.color === 'string' ? S.color : '#1d1b22',
    sizes: { pen: 4, marker: 10, hl: 20, eraser: 22, ...(S.sizes && typeof S.sizes === 'object' ? S.sizes : {}) },
    paper: PAPERS.some((p) => p[0] === S.paper) ? S.paper : 'dots',
    tone: S.tone === 'chalk' ? 'chalk' : 'paper',
    mirror: !!S.mirror,
    custom: typeof S.custom === 'string' ? S.custom : null,
    hideEx: !!S.hideEx,
    intro: !!S.intro
  }
  const savePrefs = () => { try { ctx.setState({ tool: prefs.tool, color: prefs.color, sizes: prefs.sizes, paper: prefs.paper, tone: prefs.tone, mirror: prefs.mirror, custom: prefs.custom, hideEx: prefs.hideEx, intro: prefs.intro }) } catch {} }

  // ── Timers & one rAF loop (example replay only) ───────────────────────────
  let alive = true
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const cancel = (t) => { if (t) { clearTimeout(t); timers.delete(t) } }
  let raf = 0
  const ac = new AbortController()
  const on = (el, ev, fn, opts = {}) => el.addEventListener(ev, fn, { ...opts, signal: ac.signal })

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.skp{overflow:hidden!important;padding-bottom:0!important}
#root.skp *{overflow-wrap:normal!important}
#root.skp canvas,#root.skp svg,#root.skp img{max-height:none!important;max-width:none!important}
#root>#skp-app{overflow:hidden!important;min-height:0}
#skp-app{--ac:#ff5c39;--ac2:#ff9b3d;position:relative;display:flex;flex-direction:column;height:100%;width:100%;color:var(--tx);background:var(--desk);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none}
#skp-app.light{--desk:color-mix(in srgb,var(--tbg) 82%,#efe4d2);--card:var(--tbg);--line:rgba(80,55,20,.07);--shadow:0 1px 2px rgba(90,60,20,.06),0 12px 30px -12px rgba(90,60,20,.28);--soft:rgba(90,60,20,.07);--paperc:#fffcf5;--sheetbg:var(--tbg)}
#skp-app.dark{--desk:var(--tbg);--card:color-mix(in srgb,var(--tbg) 90%,#fff);--line:rgba(255,255,255,.08);--shadow:0 0 0 1px rgba(255,255,255,.07);--soft:rgba(255,255,255,.07);--paperc:#f1eadc;--sheetbg:color-mix(in srgb,var(--tbg) 86%,#fff)}
#skp-app .mut{color:color-mix(in srgb,var(--tx) 56%,transparent)}
#skp-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s}
#skp-app button:active{transform:scale(.94)}
#skp-app button:disabled{opacity:.32;pointer-events:none}
#root.skp #skp-app .ib{width:42px;height:44px;min-width:42px;min-height:44px;flex:0 0 42px;border-radius:14px;display:inline-grid;place-items:center;font-size:14px}
#skp-app .top{display:flex;align-items:center;gap:2px;padding:12px 12px 8px 18px;flex:0 0 auto}
#skp-app .brand{flex:1;min-width:0;display:flex;align-items:center;gap:9px}
#skp-app .ttl{min-width:0}
#skp-app .ttl b{position:relative;display:inline-block;font-size:19px;font-weight:850;letter-spacing:-.03em;line-height:1.15;white-space:nowrap}
#skp-app .ttl .squig{position:absolute;left:-1px;right:-2px;bottom:-4px;width:calc(100% + 3px);height:7px;pointer-events:none}
#skp-app .ttl span{display:block;margin-top:5px;font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.3}
#skp-app .ttl span.dirty::before{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--ac);margin:0 5px 1px 0;vertical-align:middle}
#skp-app .gal{position:relative}
#skp-app .gal em{position:absolute;top:4px;right:3px;min-width:17px;height:17px;padding:0 4px;border-radius:9px;background:var(--ac);color:#fff;font-style:normal;font-size:10.5px;font-weight:800;display:grid;place-items:center;box-shadow:0 0 0 2px var(--desk)}
#skp-app .gal em:empty{display:none}
#skp-app .gal.bump em{animation:skp-bump .5s cubic-bezier(.2,.9,.3,1.4)}
#root.skp #skp-app .savebtn{height:40px;min-height:40px;min-width:0;padding:0 13px 0 10px;margin-left:4px;border-radius:14px;display:inline-flex;align-items:center;gap:6px;font-size:15px;font-weight:750;color:#fff;background:linear-gradient(135deg,var(--ac),var(--ac2));box-shadow:0 8px 18px -8px rgba(255,92,57,.85);white-space:nowrap}
#skp-app .savebtn.ok{background:linear-gradient(135deg,#16a34a,#22c55e)}
#skp-app .alert{margin:0 16px 8px;padding:8px 8px 8px 12px;border-radius:14px;display:flex;align-items:center;gap:8px;font-size:13.5px;font-weight:600;background:color-mix(in srgb,#e11d48 12%,var(--card));color:color-mix(in srgb,#e11d48 70%,var(--tx))}
#skp-app .alert span{flex:1;min-width:0}
#root.skp #skp-app .alert button{min-height:34px;height:34px;padding:0 12px;border-radius:10px;background:var(--card);font-size:13.5px;font-weight:750;white-space:nowrap}
#skp-app .desk{position:relative;flex:1 1 auto;min-height:0;display:flex;align-items:center;justify-content:center;padding:2px 16px 10px}
#skp-app .paper{position:relative;flex:0 0 auto;border-radius:22px;overflow:hidden;background-color:var(--pc);box-shadow:0 1px 2px rgba(60,40,10,.10),0 18px 40px -18px rgba(60,40,10,.42),inset 0 0 0 1px rgba(60,40,10,.05);touch-action:none;--u:22px;--pl:rgba(70,55,30,.13);--pc:var(--paperc)}
#skp-app.dark .paper{box-shadow:0 18px 40px -16px rgba(0,0,0,.8),inset 0 0 0 1px rgba(255,255,255,.04)}
.skp-tone-chalk{--pc:#1f2b27!important;--pl:rgba(255,255,255,.075)!important}
.skp-pat-dots{background-image:radial-gradient(circle at center,var(--pl) 1.2px,transparent 1.6px);background-size:var(--u) var(--u);background-position:calc(var(--u)/2) calc(var(--u)/2)}
.skp-pat-grid{background-image:linear-gradient(var(--pl) 1px,transparent 1px),linear-gradient(90deg,var(--pl) 1px,transparent 1px);background-size:var(--u) var(--u);background-position:-1px -1px}
.skp-pat-lines{background-image:linear-gradient(90deg,transparent calc(var(--u)*1.7),rgba(255,92,57,.28) calc(var(--u)*1.7),rgba(255,92,57,.28) calc(var(--u)*1.7 + 1px),transparent calc(var(--u)*1.7 + 1px)),linear-gradient(transparent calc(var(--u) * 1.25 - 1px),var(--pl) calc(var(--u) * 1.25 - 1px));background-size:100% 100%,100% calc(var(--u) * 1.25)}
#skp-app .paper canvas{position:absolute;left:0;top:0;width:100%;height:100%;display:block;touch-action:none}
#skp-app .paper .mline{position:absolute;top:10px;bottom:10px;left:50%;width:0;border-left:1.5px dashed color-mix(in srgb,var(--ac) 55%,transparent);pointer-events:none;opacity:0;transition:opacity .25s}
#skp-app .paper.mirror .mline{opacity:1}
#skp-app .paper.loading::after{content:"";position:absolute;inset:0;background:linear-gradient(100deg,transparent 30%,rgba(255,255,255,.5) 50%,transparent 70%);background-size:220% 100%;animation:skp-sh 1.3s linear infinite}
#skp-app .exn{position:absolute;left:50%;top:12px;transform:translate(-50%,0);display:flex;align-items:center;gap:8px;padding:5px 5px 5px 12px;border-radius:999px;background:color-mix(in srgb,var(--tbg) 88%,transparent);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);box-shadow:0 6px 18px -8px rgba(0,0,0,.35);font-size:13px;font-weight:700;white-space:nowrap;z-index:3;animation:skp-in .45s ease both}
#skp-app .exn i{font-style:normal;font-size:10.5px;font-weight:850;letter-spacing:.07em;text-transform:uppercase;color:var(--ac)}
#root.skp #skp-app .exn button{min-height:32px;height:32px;min-width:0;padding:0 12px;border-radius:999px;font-size:13px;font-weight:750;color:#fff;background:var(--ac);white-space:nowrap}
#skp-app .hint2{position:absolute;left:0;right:0;top:50%;margin-top:-10px;text-align:center;font-size:13px;font-weight:600;pointer-events:none;color:color-mix(in srgb,#5a4630 55%,transparent);transition:opacity .4s}
#skp-app .paper.skp-tone-chalk .hint2{color:rgba(255,255,255,.45)}
#skp-app .bottom{position:relative;flex:0 0 auto;padding:0 12px max(14px,env(safe-area-inset-bottom))}
#skp-app .dock{position:relative;z-index:4;display:flex;align-items:center;gap:2px;padding:6px;border-radius:24px;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow)}
#root.skp #skp-app .tb{flex:1 1 0;min-width:0;height:50px;min-height:50px;border-radius:17px;display:grid;place-items:center;position:relative;font-size:14px}
#skp-app .tb.tool svg{transition:transform .25s cubic-bezier(.2,.9,.3,1.3)}
#skp-app .tb.tool.on{background:var(--soft)}
#skp-app .tb.tool.on svg{transform:translateY(-3px) rotate(-8deg)}
#skp-app .tb.tool::after{content:"";position:absolute;bottom:7px;left:50%;width:14px;height:4px;margin-left:-7px;border-radius:2px;background:var(--ink,var(--tx));transform:scaleX(0);transition:transform .25s}
#skp-app .tb.tool.on::after{transform:scaleX(1)}
#skp-app .tb.tool[data-tool=eraser]::after{background:color-mix(in srgb,var(--tx) 30%,transparent)}
#skp-app .sep{width:1px;height:28px;flex:0 0 1px;background:color-mix(in srgb,var(--tx) 12%,transparent);margin:0 3px}
#skp-app .cdot{width:28px;height:28px;border-radius:50%;background:var(--ink);box-shadow:0 0 0 2.5px var(--card),0 0 0 4.5px color-mix(in srgb,var(--tx) 16%,transparent)}
#skp-app.dark .cdot{box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.34),0 0 0 2.5px var(--card),0 0 0 4.5px rgba(255,255,255,.3)}
#skp-app.dark .tb.tool::after{box-shadow:0 0 0 1px rgba(255,255,255,.4)}
#skp-app .tb.open .cdot{box-shadow:0 0 0 2.5px var(--card),0 0 0 4.5px var(--ac)}
#skp-app .sring{width:30px;height:30px;border-radius:50%;display:grid;place-items:center;border:1.5px dashed color-mix(in srgb,var(--tx) 28%,transparent)}
#skp-app .tb.open .sring{border-color:var(--ac);border-style:solid}
#skp-app .sring i{display:block;border-radius:50%;background:var(--tx);transition:width .2s,height .2s}
#skp-app .tb.open{background:var(--soft)}
#skp-app .tray{position:absolute;left:12px;right:12px;bottom:calc(100% - 4px);z-index:5;padding:12px;border-radius:22px;background:var(--card);border:1px solid var(--line);box-shadow:0 18px 40px -14px rgba(0,0,0,.35);opacity:0;transform:translateY(12px) scale(.98);transform-origin:50% 100%;pointer-events:none;transition:opacity .2s,transform .28s cubic-bezier(.2,.9,.25,1)}
#skp-app .tray.open{opacity:1;transform:none;pointer-events:auto}
#skp-app .tray h4{margin:0 2px 10px;font-size:12px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;display:flex;justify-content:space-between}
#skp-app .sw{display:grid;grid-template-columns:repeat(8,1fr);gap:6px}
#root.skp #skp-app .sw button{min-height:0;min-width:0;height:auto;aspect-ratio:1;border-radius:50%;background:var(--c);box-shadow:inset 0 0 0 1px rgba(0,0,0,.1);position:relative;display:grid;place-items:center;color:#fff}
#skp-app .sw button.on{box-shadow:0 0 0 2.5px var(--card),0 0 0 4.5px var(--c),inset 0 0 0 1px rgba(0,0,0,.1)}
#skp-app .sw button.on.lite{color:#1d1b22;box-shadow:0 0 0 2.5px var(--card),0 0 0 4.5px #c9c2b6,inset 0 0 0 1px rgba(0,0,0,.14)}
#skp-app .sw button svg{opacity:0;transform:scale(.5);transition:all .2s}
#skp-app .sw button.on svg{opacity:1;transform:none}
#skp-app .sw label{position:relative;aspect-ratio:1;border-radius:50%;background:conic-gradient(#ff5c39,#facc15,#22c55e,#38bdf8,#8b5cf6,#ff6fb5,#ff5c39);display:grid;place-items:center;color:#fff;overflow:hidden;cursor:pointer}
#skp-app .sw label.on{box-shadow:0 0 0 2.5px var(--card),0 0 0 4.5px var(--ac)}
#skp-app .sw label span{width:56%;height:56%;border-radius:50%;background:var(--cc,var(--card));display:grid;place-items:center;color:var(--tx)}
#root.skp #skp-app .sw label input{position:absolute;inset:0;opacity:0;width:100%;height:100%;min-height:0;border:0;padding:0;cursor:pointer}
#skp-app .prev{position:relative;height:64px;border-radius:16px;overflow:hidden;margin-bottom:12px;background-color:var(--pc);--pc:var(--paperc);--pl:rgba(70,55,30,.13);--u:16px}
#root.skp #skp-app .prev canvas{position:absolute;inset:0;width:100%;height:100%}
#skp-app .srow{display:flex;align-items:center;gap:12px}
#skp-app .srow b{min-width:34px;text-align:right;font-size:15px;font-weight:800}
#root.skp #skp-app input[type=range]{flex:1;min-width:0;min-height:0;height:36px;margin:0;background:transparent;-webkit-appearance:none;appearance:none;touch-action:pan-x}
#skp-app input[type=range]::-webkit-slider-runnable-track{height:8px;border-radius:4px;background:linear-gradient(90deg,var(--ac) var(--p,30%),color-mix(in srgb,var(--tx) 12%,transparent) var(--p,30%))}
#skp-app input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:28px;height:28px;margin-top:-10px;border-radius:50%;background:#fff;box-shadow:0 2px 8px rgba(0,0,0,.3),0 0 0 1px rgba(0,0,0,.05)}
#skp-app input[type=range]::-moz-range-track{height:8px;border-radius:4px;background:color-mix(in srgb,var(--tx) 12%,transparent)}
#skp-app input[type=range]::-moz-range-thumb{width:28px;height:28px;border:0;border-radius:50%;background:#fff;box-shadow:0 2px 8px rgba(0,0,0,.3)}
#skp-app .pre{display:flex;justify-content:space-between;margin-top:8px}
#root.skp #skp-app .pre button{width:48px;height:44px;min-height:44px;min-width:0;border-radius:14px;display:grid;place-items:center}
#skp-app .pre button.on{background:var(--soft)}
#skp-app .pre i{display:block;border-radius:50%;background:var(--tx)}
#skp-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end;pointer-events:none;visibility:hidden;transition:visibility 0s .38s}
#skp-app .layer.open{pointer-events:auto;visibility:visible;transition:none}
#skp-app .scrim{position:absolute;inset:0;background:rgba(20,12,4,.42);opacity:0;transition:opacity .3s}
#skp-app .layer.open .scrim{opacity:1}
#root.skp #skp-app .sheet{max-width:none!important;max-height:90%!important;width:100%}
#skp-app .sheet{position:relative;display:flex;flex-direction:column;overflow:hidden;background:var(--sheetbg);border-radius:28px 28px 0 0;border-top:1px solid var(--line);box-shadow:0 -12px 40px rgba(0,0,0,.22);transform:translateY(105%);transition:transform .36s cubic-bezier(.2,.9,.25,1)}
#skp-app .layer.open .sheet{transform:translateY(0)}
#skp-app .sheet.drag{transition:none}
#skp-app .grab{flex:0 0 auto;display:flex;justify-content:center;padding:9px 0 6px;touch-action:none}
#skp-app .grab span{width:40px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#skp-app .sbody{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:4px 18px max(22px,env(safe-area-inset-bottom))}
#skp-app .sh{display:flex;align-items:center;gap:10px;margin:2px 0 14px}
#skp-app .sh h3{flex:1;margin:0;font-size:22px;font-weight:850;letter-spacing:-.02em}
#skp-app .sh h3 small{font-size:14px;font-weight:700;margin-left:6px}
#root.skp #skp-app .pill{height:40px;min-height:40px;min-width:0;padding:0 14px 0 10px;border-radius:13px;display:inline-flex;align-items:center;gap:6px;font-size:14.5px;font-weight:750;white-space:nowrap;background:color-mix(in srgb,var(--ac) 14%,transparent);color:color-mix(in srgb,var(--ac) 80%,var(--tx))}
#skp-app .lab{margin:18px 2px 10px;font-size:12px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;display:flex;align-items:center;justify-content:space-between}
#root.skp #skp-app .lab button{min-height:30px;height:30px;min-width:0;padding:0 8px;border-radius:9px;font-size:13px;font-weight:700;letter-spacing:0;text-transform:none;color:color-mix(in srgb,var(--tx) 55%,transparent)}
#skp-app .gg{display:grid;grid-template-columns:1fr 1fr;gap:12px}
#skp-app .gc{position:relative;min-width:0;animation:skp-in .4s ease both;animation-delay:calc(var(--i) * 45ms)}
#root.skp #skp-app .gc .open{display:block;width:100%;min-height:0;height:auto;aspect-ratio:3/4;border-radius:18px;overflow:hidden;position:relative;background-color:var(--pc);--pc:var(--paperc);--pl:rgba(70,55,30,.13);--u:12px;box-shadow:0 1px 2px rgba(60,40,10,.1),0 10px 24px -14px rgba(60,40,10,.5),inset 0 0 0 1px rgba(60,40,10,.06)}
#skp-app .gc .open img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none}
#skp-app .gc.cur .open{box-shadow:0 0 0 3px var(--ac),0 10px 24px -14px rgba(60,40,10,.5)}
#skp-app .gc .tag{position:absolute;left:8px;top:8px;padding:3px 8px;border-radius:999px;font-size:10.5px;font-weight:850;letter-spacing:.06em;text-transform:uppercase;background:rgba(255,255,255,.88);color:#c2410c}
#skp-app .gc .tag.now{background:var(--ac);color:#fff}
#skp-app .gm{display:flex;align-items:center;gap:4px;margin-top:4px;padding-left:4px}
#skp-app .gm span{flex:1;min-width:0;font-size:12.5px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root.skp #skp-app .gm button{width:36px;height:36px;min-height:36px;min-width:36px;border-radius:11px;display:grid;place-items:center;color:color-mix(in srgb,var(--tx) 50%,transparent)}
#skp-app .empty{padding:22px 16px;border-radius:20px;text-align:center;background:var(--soft);font-size:14.5px;line-height:1.45}
#skp-app .empty b{display:block;font-size:16px;margin-bottom:4px}
#skp-app .opts{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
#skp-app .opts.two{grid-template-columns:1fr 1fr}
#root.skp #skp-app .opt{min-height:0;min-width:0;height:auto;display:flex;flex-direction:column;align-items:stretch;gap:6px;padding:0;font-size:13px;font-weight:700;white-space:nowrap}
#skp-app .opt i{display:block;height:56px;border-radius:14px;background-color:var(--pc);--pc:var(--paperc);--pl:rgba(70,55,30,.2);--u:10px;box-shadow:inset 0 0 0 1px rgba(60,40,10,.1)}
#skp-app .opt.on i{box-shadow:0 0 0 2.5px var(--sheetbg),0 0 0 4.5px var(--ac)}
#skp-app .row{display:flex;align-items:center;gap:12px;min-height:56px;padding:6px 6px 6px 12px;border-radius:16px;background:var(--soft);margin-top:18px}
#skp-app .row .rt{flex:1;min-width:0}
#skp-app .row .rt b{display:block;font-size:15.5px}
#skp-app .row .rt span{font-size:13px}
#root.skp #skp-app .tog{width:56px;height:44px;min-width:56px;min-height:44px;display:grid;place-items:center}
#skp-app .tog i{width:50px;height:30px;border-radius:15px;background:color-mix(in srgb,var(--tx) 18%,transparent);position:relative;transition:background .2s}
#skp-app .tog i::after{content:"";position:absolute;left:3px;top:3px;width:24px;height:24px;border-radius:50%;background:#fff;box-shadow:0 2px 5px rgba(0,0,0,.25);transition:transform .25s cubic-bezier(.2,.9,.3,1.3)}
#skp-app .tog.on i{background:var(--ac)}
#skp-app .tog.on i::after{transform:translateX(20px)}
#skp-app .acts{display:flex;flex-direction:column;gap:8px;margin-top:16px}
#root.skp #skp-app .btn{display:flex;align-items:center;justify-content:center;gap:8px;min-height:52px;min-width:0;padding:0 18px;border-radius:16px;font-size:16px;font-weight:750;white-space:nowrap;background:var(--soft)}
#root.skp #skp-app .btn.pri{color:#fff;background:linear-gradient(135deg,var(--ac),var(--ac2));box-shadow:0 10px 24px -12px rgba(255,92,57,.9)}
#root.skp #skp-app .btn.dan{color:#e11d48}
#root.skp #skp-app.dark .btn.dan{color:#fb7185}
#skp-app .tip{margin:16px 4px 0;font-size:13px;line-height:1.45;text-align:center}
#skp-app .cf p{margin:0 0 6px;font-size:15px;line-height:1.45}
#skp-app .toast{position:absolute;left:50%;bottom:calc(max(14px,env(safe-area-inset-bottom)) + 76px);z-index:40;transform:translate(-50%,10px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:10px;padding:8px 8px 8px 16px;min-height:44px;border-radius:16px;background:#1d1b22;color:#fff;font-size:14px;font-weight:650;white-space:nowrap;max-width:calc(100vw - 32px)!important;box-shadow:0 14px 30px -12px rgba(0,0,0,.5);transition:opacity .22s,transform .3s cubic-bezier(.2,.9,.25,1)}
#skp-app.dark .toast{background:#f5f0e8;color:#1d1b22}
#skp-app .toast span{min-width:0;overflow:hidden;text-overflow:ellipsis}
#skp-app .toast.show{opacity:1;transform:translate(-50%,0);pointer-events:auto}
#skp-app .toast.solo{padding-right:16px}
#root.skp #skp-app .toast button{min-height:32px;height:32px;min-width:0;padding:0 12px;border-radius:10px;font-size:14px;font-weight:800;color:var(--ac2);background:rgba(255,255,255,.1);white-space:nowrap}
#skp-app.dark .toast button{background:rgba(0,0,0,.06);color:#c2410c}
#skp-app .fly{position:absolute;z-index:30;pointer-events:none;border-radius:22px;background-color:var(--paperc);box-shadow:0 18px 40px -12px rgba(0,0,0,.4);transition:transform .62s cubic-bezier(.5,0,.2,1),opacity .62s ease-in;transform-origin:0 0}
#skp-app .fly img{width:100%;height:100%;object-fit:contain}
#skp-app .shake{animation:skp-shake .35s ease}
#skp-app.compact .top{padding:8px 10px 6px 14px}
#skp-app.compact .ttl span{display:none}
#skp-app.compact .desk{padding:0 12px 6px}
#skp-app.compact .bottom{padding-bottom:8px}
#skp-app.compact .toast{bottom:66px}
#root.skp #skp-app.compact .tb{height:42px;min-height:42px}
#skp-app.compact .dock{padding:4px;border-radius:20px}
#skp-app.compact .hint2,#skp-app.compact .exn{display:none}
@keyframes skp-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
#skp-app .exn{animation-name:skp-in-c}
@keyframes skp-in-c{from{opacity:0;transform:translate(-50%,-6px)}to{opacity:1;transform:translate(-50%,0)}}
@keyframes skp-sh{from{background-position:120% 0}to{background-position:-120% 0}}
@keyframes skp-bump{0%{transform:scale(.4)}60%{transform:scale(1.35)}100%{transform:scale(1)}}
@keyframes skp-shake{20%,60%{transform:translateX(-5px)}40%,80%{transform:translateX(5px)}}
@media (prefers-reduced-motion:reduce){#skp-app *{animation:none!important;transition:none!important}}
`
  root.appendChild(style)

  const app = document.createElement('div')
  app.id = 'skp-app'
  root.appendChild(app)

  function applyTheme() {
    const c = ctx.theme?.colors || {}
    const dark = !!ctx.theme?.dark
    app.classList.toggle('dark', dark)
    app.classList.toggle('light', !dark)
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
    if (sizePrev) drawPreview()
  }

  // ── Shell (painted before any await) ──────────────────────────────────────
  app.innerHTML = `
<div class="top">
  <div class="brand"><div class="ttl"><b>Sketch Pad<svg class="squig" viewBox="0 0 96 8" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="skp-sq" x1="0" x2="1"><stop offset="0" stop-color="#ff5c39"/><stop offset=".45" stop-color="#facc15"/><stop offset=".75" stop-color="#22c55e"/><stop offset="1" stop-color="#38bdf8"/></linearGradient></defs><path d="M2 5.5C14 1.5 22 7.5 34 4s20-3 32 .5S86 6 94 2.5" fill="none" stroke="url(#skp-sq)" stroke-width="3" stroke-linecap="round"/></svg></b><span class="mut st">Opening your desk…</span></div></div>
  <button class="ib" data-act="undo" aria-label="Undo" disabled>${svg(IC.undo)}</button>
  <button class="ib" data-act="redo" aria-label="Redo" disabled>${svg(IC.redo)}</button>
  <button class="ib gal" data-act="gallery" aria-label="Gallery">${svg(IC.grid)}<em></em></button>
  <button class="savebtn" data-act="save">${svg(IC.save, 19)}<span>Save</span></button>
</div>
<div class="alertslot"></div>
<div class="desk"><div class="paper loading"><canvas class="cv-main"></canvas><canvas class="cv-live"></canvas><div class="mline"></div><div class="hint2" style="opacity:0">Draw with your finger</div></div></div>
<div class="bottom">
  <div class="tray tr-color" aria-hidden="true"></div>
  <div class="tray tr-size" aria-hidden="true"></div>
  <div class="dock">
    ${TOOLS.map((t) => `<button class="tb tool" data-tool="${t.id}" aria-label="${t.name}">${svg(IC[t.id], 24)}</button>`).join('')}
    <div class="sep"></div>
    <button class="tb" data-act="color" aria-label="Color"><span class="cdot"></span></button>
    <button class="tb" data-act="size" aria-label="Brush size"><span class="sring"><i></i></span></button>
    <button class="tb" data-act="more" aria-label="Paper and options">${svg(IC.more, 24)}</button>
  </div>
</div>
<div class="layer ly-gal"><div class="scrim"></div><div class="sheet" role="dialog" aria-label="Gallery"><div class="grab"><span></span></div><div class="sbody"></div></div></div>
<div class="layer ly-more"><div class="scrim"></div><div class="sheet" role="dialog" aria-label="Paper and options"><div class="grab"><span></span></div><div class="sbody"></div></div></div>
<div class="layer ly-cf"><div class="scrim"></div><div class="sheet" role="dialog" aria-label="Unsaved sketch"><div class="grab"><span></span></div><div class="sbody cf"></div></div></div>
<div class="toast" role="status"></div>`

  const $ = (s) => app.querySelector(s)
  const paperEl = $('.paper'), desk = $('.desk'), cvMain = $('.cv-main'), cvLive = $('.cv-live')
  const gMain = cvMain.getContext('2d'), gLive = cvLive.getContext('2d')
  const statusEl = $('.st'), hintEl = $('.hint2'), toastEl = $('.toast')
  const trayColor = $('.tr-color'), traySize = $('.tr-size')
  let sizePrev = null
  applyTheme()
  const offTheme = ctx.onThemeChange?.(() => applyTheme())

  // ── Document model ─────────────────────────────────────────────────────────
  // Strokes are kept in page units (CSS px of the sheet when it was started).
  // stroke = { t: tool, c: color, s: size, m: mirrored, p: [x, y, w, x, y, w, …] }; clear = { t: 'clear' }
  const doc = { page: { w: 0, h: 0 }, ops: [], redo: [], paper: prefs.paper, tone: prefs.tone, id: null, createdAt: 0, example: false, dirty: false, ver: 0 }
  const baseCv = document.createElement('canvas'); const gBase = baseCv.getContext('2d')
  let hasBase = false
  let disp = { w: 0, h: 0, k: 1 } // display size + bitmap px per page unit
  const DPR = Math.min(2, window.devicePixelRatio || 1)
  let sketches = [] // saved gallery records
  let loaded = false, loadErr = null

  function lastClear() { for (let i = doc.ops.length - 1; i >= 0; i--) if (doc.ops[i].t === 'clear') return i; return -1 }
  function hasContent() { const lc = lastClear(); if (lc < 0 && hasBase) return true; for (let i = lc + 1; i < doc.ops.length; i++) if (doc.ops[i].t !== 'clear') return true; return false }

  function resizeBase() { baseCv.width = Math.max(1, Math.round(doc.page.w * EXPORT_K)); baseCv.height = Math.max(1, Math.round(doc.page.h * EXPORT_K)); hasBase = false }

  // ── Brush engine ───────────────────────────────────────────────────────────
  function setupTool(g, st) {
    g.lineCap = 'round'; g.lineJoin = 'round'
    if (st.t === 'eraser') { g.globalCompositeOperation = 'destination-out'; g.strokeStyle = g.fillStyle = '#000'; g.globalAlpha = 1 }
    else { g.globalCompositeOperation = 'source-over'; g.strokeStyle = g.fillStyle = st.c; g.globalAlpha = st.t === 'hl' ? 0.36 : 1 }
  }
  const mid = (p, i, j) => [(p[i * 3] + p[j * 3]) / 2, (p[i * 3 + 1] + p[j * 3 + 1]) / 2]
  // Variable-width pen / eraser: one segment per point, so it can be drawn incrementally.
  function penSeg(g, p, i) {
    const n = p.length / 3
    if (n === 1) { g.beginPath(); g.arc(p[0], p[1], Math.max(0.5, p[2] / 2), 0, Math.PI * 2); g.fill(); return }
    g.beginPath()
    if (i === 0) { const m = mid(p, 0, 1); g.moveTo(p[0], p[1]); g.lineTo(m[0], m[1]); g.lineWidth = p[2] }
    else if (i >= n - 1) { const m = mid(p, n - 2, n - 1); g.moveTo(m[0], m[1]); g.lineTo(p[(n - 1) * 3], p[(n - 1) * 3 + 1]); g.lineWidth = p[(n - 1) * 3 + 2] }
    else { const a = mid(p, i - 1, i), b = mid(p, i, i + 1); g.moveTo(a[0], a[1]); g.quadraticCurveTo(p[i * 3], p[i * 3 + 1], b[0], b[1]); g.lineWidth = p[i * 3 + 2] }
    g.stroke()
  }
  function pathStroke(g, st, w) {
    const p = st.p, n = p.length / 3
    g.lineWidth = w
    g.beginPath(); g.moveTo(p[0], p[1])
    if (n === 1) g.lineTo(p[0] + 0.01, p[1])
    else {
      const m0 = mid(p, 0, 1); g.lineTo(m0[0], m0[1])
      for (let i = 1; i < n - 1; i++) { const b = mid(p, i, i + 1); g.quadraticCurveTo(p[i * 3], p[i * 3 + 1], b[0], b[1]) }
      g.lineTo(p[(n - 1) * 3], p[(n - 1) * 3 + 1])
    }
    g.stroke()
  }
  function strokeWidth(st) { return st.t === 'hl' ? st.s : st.s }
  function drawStroke(g, st, upto) {
    const s = upto != null && upto < st.p.length / 3 ? { ...st, p: st.p.slice(0, Math.max(1, upto) * 3) } : st
    g.save(); setupTool(g, s)
    const pass = () => {
      if (s.t === 'pen' || s.t === 'eraser') { const n = s.p.length / 3; if (n === 1) penSeg(g, s.p, 0); else for (let i = 0; i < n; i++) penSeg(g, s.p, i) }
      else pathStroke(g, s, strokeWidth(s))
    }
    pass()
    if (s.m) { g.translate(doc.page.w, 0); g.scale(-1, 1); pass() }
    g.restore()
  }
  function withPage(g, k, fn) { g.setTransform(k, 0, 0, k, 0, 0); fn(); g.setTransform(1, 0, 0, 1, 0, 0) }
  function paintInto(g, k, opsList = doc.ops, useBase = hasBase) {
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1
    g.clearRect(0, 0, g.canvas.width, g.canvas.height)
    let lc = -1; for (let i = opsList.length - 1; i >= 0; i--) if (opsList[i].t === 'clear') { lc = i; break }
    withPage(g, k, () => {
      if (lc < 0 && useBase) g.drawImage(baseCv, 0, 0, doc.page.w, doc.page.h)
      for (let i = lc + 1; i < opsList.length; i++) if (opsList[i].t !== 'clear') drawStroke(g, opsList[i])
    })
  }
  const replay = () => { if (disp.w) paintInto(gMain, disp.k) }
  function clearLive() { gLive.setTransform(1, 0, 0, 1, 0, 0); gLive.clearRect(0, 0, cvLive.width, cvLive.height) }
  // Keep undo memory bounded: fold the oldest strokes into the base bitmap.
  function bake() {
    if (doc.ops.length <= 120) return
    const chunk = doc.ops.splice(0, 40)
    withPage(gBase, EXPORT_K, () => {
      for (const op of chunk) {
        if (op.t === 'clear') { gBase.setTransform(1, 0, 0, 1, 0, 0); gBase.clearRect(0, 0, baseCv.width, baseCv.height); gBase.setTransform(EXPORT_K, 0, 0, EXPORT_K, 0, 0); hasBase = false }
        else { drawStroke(gBase, op); hasBase = true }
      }
    })
  }

  // ── Layout ────────────────────────────────────────────────────────────────
  function patternClasses(el, paper, tone) {
    el.classList.remove('skp-pat-plain', 'skp-pat-dots', 'skp-pat-grid', 'skp-pat-lines', 'skp-tone-chalk')
    el.classList.add('skp-pat-' + paper); if (tone === 'chalk') el.classList.add('skp-tone-chalk')
  }
  function layout() {
    const r = desk.getBoundingClientRect()
    const cs = getComputedStyle(desk)
    const aw = Math.floor(r.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight))
    const ah = Math.floor(r.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom))
    app.classList.toggle('compact', app.clientHeight < 560)
    if (aw < 40 || ah < 40) return false
    if (!doc.page.w || (!hasContent() && !doc.ops.length && !animating && (Math.abs(doc.page.w - aw) > 1 || Math.abs(doc.page.h - ah) > 1))) {
      doc.page = { w: aw, h: ah }; resizeBase()
    }
    const k = Math.min(aw / doc.page.w, ah / doc.page.h)
    const w = Math.round(doc.page.w * k), h = Math.round(doc.page.h * k)
    paperEl.style.width = w + 'px'; paperEl.style.height = h + 'px'
    paperEl.style.setProperty('--u', Math.max(12, 22 * k).toFixed(2) + 'px') // a shrunken page keeps an airy pattern
    const bw = Math.round(w * DPR), bh = Math.round(h * DPR)
    if (cvMain.width !== bw || cvMain.height !== bh) { cvMain.width = cvLive.width = bw; cvMain.height = cvLive.height = bh }
    disp = { w, h, k: bw / doc.page.w }
    replay()
    return true
  }
  function applyPaper() { patternClasses(paperEl, doc.paper, doc.tone); paperEl.classList.toggle('mirror', prefs.mirror) }
  // Ink is invisible on the chalkboard and white on paper: swap to the one that shows.
  function fitInk() {
    const want = doc.tone === 'chalk' ? (prefs.color === '#1d1b22' ? '#ffffff' : null) : (prefs.color === '#ffffff' ? '#1d1b22' : null)
    if (!want) return
    prefs.color = want; savePrefs(); syncDock()
  }

  // ── Drawing input ─────────────────────────────────────────────────────────
  let cur = null // { st, t0, lastT, w, pid, x, y }
  const pointers = new Map()
  let multi = null
  let lastTwoUndo = 0
  function toPage(e) { const r = cvLive.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * doc.page.w, (e.clientY - r.top) / r.height * doc.page.h] }
  function penWidth(e, x, y, t) {
    const base = cur.st.s
    if (cur.st.t === 'eraser' || cur.st.t !== 'pen') return base
    let target
    if (e.pointerType === 'pen' && e.pressure > 0) target = base * (0.35 + e.pressure * 1.1)
    else {
      const dt = Math.max(1, t - cur.lastT), v = Math.hypot(x - cur.x, y - cur.y) / dt
      target = base * Math.max(0.45, Math.min(1.18, 1.18 - v * 0.38))
    }
    cur.w = cur.w * 0.72 + target * 0.28
    return cur.w
  }
  function addPoint(e, x, y) {
    const st = cur.st, p = st.p
    const n = p.length / 3
    if (n && Math.hypot(x - p[(n - 1) * 3], y - p[(n - 1) * 3 + 1]) < 0.9) return
    const t = e.timeStamp || performance.now()
    const w = n ? penWidth(e, x, y, t) : cur.w
    p.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(w * 100) / 100)
    cur.x = x; cur.y = y; cur.lastT = t
    const m = p.length / 3
    if (st.t === 'pen' || st.t === 'eraser') {
      if (m >= 2) {
        const g = st.t === 'eraser' ? gMain : gLive
        withPage(g, disp.k, () => { g.save(); setupTool(g, st); const seg = () => penSeg(g, p, m === 2 ? 0 : m - 2); seg(); if (st.m) { g.translate(doc.page.w, 0); g.scale(-1, 1); seg() } g.restore() })
      }
    } else { clearLive(); withPage(gLive, disp.k, () => drawStroke(gLive, st)) }
  }
  function eraserRing(x, y) {
    clearLive()
    withPage(gLive, disp.k, () => {
      const ring = (cx) => { gLive.beginPath(); gLive.arc(cx, y, cur.st.s / 2, 0, Math.PI * 2); gLive.lineWidth = 1.2 / (disp.k / DPR); gLive.strokeStyle = doc.tone === 'chalk' ? 'rgba(255,255,255,.6)' : 'rgba(60,40,20,.45)'; gLive.stroke() }
      ring(x); if (cur.st.m) ring(doc.page.w - x)
    })
  }
  function cancelStroke() {
    if (!cur) return
    const wasEraser = cur.st.t === 'eraser'
    cur = null; clearLive(); if (wasEraser) replay()
  }
  function commitStroke() {
    const st = cur.st; cur = null
    if (st.t === 'pen' || st.t === 'eraser') {
      const n = st.p.length / 3
      const g = st.t === 'eraser' ? gMain : gLive
      withPage(g, disp.k, () => { g.save(); setupTool(g, st); const seg = () => penSeg(g, st.p, n === 1 ? 0 : n - 1); seg(); if (st.m) { g.translate(doc.page.w, 0); g.scale(-1, 1); seg() } g.restore() })
    }
    if (st.t !== 'eraser') { gMain.setTransform(1, 0, 0, 1, 0, 0); gMain.globalCompositeOperation = 'source-over'; gMain.globalAlpha = 1; gMain.drawImage(cvLive, 0, 0) }
    clearLive()
    doc.ops.push(st); doc.redo = []
    doc.example = false
    bake(); changed()
  }

  on(paperEl, 'pointerdown', (e) => {
    if (!disp.w || e.target.closest('button')) return
    if (animating) finishAnim()
    if (anyTrayOpen()) { closeTrays(); e.preventDefault(); return }
    try { paperEl.setPointerCapture(e.pointerId) } catch {}
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    e.preventDefault()
    if (pointers.size >= 2) {
      const now = performance.now()
      if (!multi && cur && now - cur.t0 < 260) { cancelStroke(); multi = { t0: now, moved: false, max: pointers.size } }
      else if (!multi && !cur) multi = { t0: now, moved: false, max: pointers.size }
      else if (multi) multi.max = Math.max(multi.max, pointers.size)
      else if (cur) { /* long stroke in progress: ignore the extra finger */ }
      return
    }
    if (multi) return
    const [x, y] = toPage(e)
    const tool = prefs.tool
    cur = { st: { t: tool, c: prefs.color, s: prefs.sizes[tool], m: prefs.mirror, p: [] }, t0: performance.now(), lastT: e.timeStamp || performance.now(), w: tool === 'pen' ? prefs.sizes.pen * 0.85 : prefs.sizes[tool], pid: e.pointerId, x, y }
    addPoint(e, x, y)
    if (tool === 'eraser') eraserRing(x, y)
    hideHint()
  })
  on(paperEl, 'pointermove', (e) => {
    const pt = pointers.get(e.pointerId)
    if (multi && pt) { if (Math.hypot(e.clientX - pt.x, e.clientY - pt.y) > 18) multi.moved = true; return }
    if (!cur || e.pointerId !== cur.pid) return
    e.preventDefault()
    const list = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null
    for (const ev of (list && list.length ? list : [e])) { const [x, y] = toPage(ev); addPoint(ev, x, y) }
    if (cur.st.t === 'eraser') { const [x, y] = toPage(e); eraserRing(x, y) }
  })
  const up = (e) => {
    if (!pointers.has(e.pointerId)) return
    pointers.delete(e.pointerId)
    if (multi) {
      if (!pointers.size) {
        const m = multi; multi = null
        if (!m.moved && performance.now() - m.t0 < 500 && performance.now() - lastTwoUndo > 150) {
          lastTwoUndo = performance.now()
          if (m.max >= 3) doRedo(true); else doUndo(true)
        }
      }
      return
    }
    if (cur && e.pointerId === cur.pid) { if (e.type === 'pointercancel') cancelStroke(); else commitStroke() }
  }
  on(paperEl, 'pointerup', up); on(paperEl, 'pointercancel', up)
  on(paperEl, 'contextmenu', (e) => e.preventDefault())

  // ── History ───────────────────────────────────────────────────────────────
  function doUndo(gesture) {
    if (!doc.ops.length) { if (gesture) toast('Nothing to undo'); return }
    doc.redo.push(doc.ops.pop()); replay(); changed()
    if (gesture) toast('Undo')
  }
  function doRedo(gesture) {
    if (!doc.redo.length) { if (gesture) toast('Nothing to redo'); return }
    doc.ops.push(doc.redo.pop()); replay(); changed()
    if (gesture) toast('Redo')
  }
  function clearPage() {
    if (!hasContent()) { toast('The page is already blank'); return }
    const op = { t: 'clear' }
    doc.ops.push(op); doc.redo = []; replay(); changed()
    toast('Page cleared', 'Undo', () => undoOp(op))
  }
  // A toast's Undo only takes back its own clear: strokes drawn since then stay put.
  function undoOp(op) {
    const i = doc.ops.lastIndexOf(op); if (i < 0) return false
    if (i === doc.ops.length - 1) { doUndo(); return true }
    doc.ops.splice(i, 1); replay(); changed(); return true
  }
  function changed() {
    doc.ver++; doc.dirty = true
    if (doc.example && !hasContent()) doc.example = false
    if (!prefs.intro) { prefs.intro = true; savePrefs() }
    refreshChrome(); scheduleDraft()
  }

  // ── Chrome state ──────────────────────────────────────────────────────────
  function refreshChrome() {
    $('[data-act=undo]').disabled = !doc.ops.length
    $('[data-act=redo]').disabled = !doc.redo.length
    $('.gal em').textContent = sketches.length ? String(sketches.length) : ''
    let s, dirty = false
    if (!loaded) s = loadErr ? 'Gallery offline' : 'Opening your desk…'
    else if (doc.example) s = 'Example doodle'
    else if (doc.id) { s = doc.dirty ? 'Unsaved changes' : 'In your gallery'; dirty = doc.dirty }
    else if (hasContent()) { s = 'Autosaved draft'; dirty = true }
    else s = 'Blank page'
    statusEl.textContent = s; statusEl.classList.toggle('dirty', dirty)
    if (hasContent() || animating) hideHint()
    renderExampleNote()
  }
  function renderExampleNote() {
    let n = paperEl.querySelector('.exn')
    if (doc.example && hasContent()) {
      if (!n) {
        n = document.createElement('div'); n.className = 'exn'
        n.innerHTML = '<i>Example</i><span>Doodle on it, or</span><button data-act="fresh">Start fresh</button>'
        paperEl.appendChild(n)
      }
    } else if (n) n.remove()
  }
  function hideHint() { hintEl.style.opacity = '0' }
  function showHint() { hintEl.style.opacity = !hasContent() && !doc.example ? '1' : '0' }
  function syncDock() {
    app.querySelectorAll('.tb.tool').forEach((b) => b.classList.toggle('on', b.dataset.tool === prefs.tool))
    app.style.setProperty('--ink', prefs.color)
    const s = prefs.sizes[prefs.tool], t = TOOL[prefs.tool]
    const d = 5 + (s - t.min) / (t.max - t.min) * 17
    const i = $('.sring i'); i.style.width = i.style.height = d.toFixed(1) + 'px'
    paperEl.classList.toggle('mirror', prefs.mirror)
  }

  // ── Trays ─────────────────────────────────────────────────────────────────
  const anyTrayOpen = () => trayColor.classList.contains('open') || traySize.classList.contains('open')
  function closeTrays() {
    for (const t of [trayColor, traySize]) { t.classList.remove('open'); t.setAttribute('aria-hidden', 'true') }
    $('[data-act=color]').classList.remove('open'); $('[data-act=size]').classList.remove('open')
  }
  function openTray(which) {
    const t = which === 'color' ? trayColor : traySize
    const was = t.classList.contains('open')
    closeTrays(); if (was) return
    if (which === 'color') renderColorTray(); else renderSizeTray()
    t.classList.add('open'); t.setAttribute('aria-hidden', 'false')
    $(`[data-act=${which}]`).classList.add('open')
  }
  const lite = (hex) => { const h = hex.replace('#', ''); const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16); return (r * 299 + g * 587 + b * 114) / 1000 > 200 }
  function renderColorTray() {
    const name = (PALETTE.find((p) => p[0] === prefs.color) || [0, 'Custom'])[1]
    const isCustom = !PALETTE.some((p) => p[0] === prefs.color)
    trayColor.innerHTML = `<h4><span>Color</span><span class="mut">${esc(name)}</span></h4><div class="sw">
      ${PALETTE.map(([c, n]) => `<button data-color="${c}" aria-label="${n}" class="${c === prefs.color ? 'on' : ''}${lite(c) ? ' lite' : ''}" style="--c:${c}">${svg(IC.check, 16, 'stroke-width="3"')}</button>`).join('')}
      ${prefs.custom && !PALETTE.some((p) => p[0] === prefs.custom) ? `<button data-color="${prefs.custom}" aria-label="Your color" class="${prefs.custom === prefs.color ? 'on' : ''}${lite(prefs.custom) ? ' lite' : ''}" style="--c:${prefs.custom}">${svg(IC.check, 16, 'stroke-width="3"')}</button>` : ''}
      <label class="${isCustom && prefs.custom !== prefs.color ? 'on' : ''}" aria-label="Pick any color"><span>${svg(IC.plus, 14, 'stroke-width="3"')}</span><input type="color" value="${esc(prefs.custom || '#ff5c39')}"></label>
    </div>`
    const inp = trayColor.querySelector('input')
    const setCustom = () => { prefs.custom = inp.value; pickColor(inp.value, true) }
    inp.addEventListener('input', setCustom); inp.addEventListener('change', setCustom)
  }
  function pickColor(c, keepOpen) {
    prefs.color = c
    if (prefs.tool === 'eraser') prefs.tool = 'pen'
    savePrefs(); syncDock()
    trayColor.querySelectorAll('.sw button').forEach((b) => b.classList.toggle('on', b.dataset.color === c))
    const l = trayColor.querySelector('.sw label'); if (l) l.classList.toggle('on', keepOpen && !trayColor.querySelector('.sw button.on'))
    const lab = trayColor.querySelector('h4 .mut'); if (lab) lab.textContent = (PALETTE.find((p) => p[0] === c) || [0, 'Custom'])[1]
    if (!keepOpen) closeTrays()
  }
  const PRESETS = { pen: [2, 4, 7, 12, 20], marker: [4, 8, 14, 22, 34], hl: [10, 16, 24, 34, 46], eraser: [10, 18, 28, 40, 56] }
  function renderSizeTray() {
    const t = TOOL[prefs.tool], s = prefs.sizes[prefs.tool]
    traySize.innerHTML = `<h4><span>${t.name} size</span><span class="mut">${prefs.mirror ? 'Mirror on' : ''}</span></h4>
      <div class="prev skp-pat-${doc.paper}${doc.tone === 'chalk' ? ' skp-tone-chalk' : ''}"><canvas style="height:64px"></canvas></div>
      <div class="srow"><input type="range" min="${t.min}" max="${t.max}" step="1" value="${s}" aria-label="Brush size"><b>${s}</b></div>
      <div class="pre">${PRESETS[prefs.tool].map((v) => `<button data-size="${v}" class="${v === s ? 'on' : ''}" aria-label="Size ${v}"><i style="width:${(4 + (v - t.min) / (t.max - t.min) * 22).toFixed(1)}px;height:${(4 + (v - t.min) / (t.max - t.min) * 22).toFixed(1)}px"></i></button>`).join('')}</div>`
    sizePrev = traySize.querySelector('canvas')
    const r = traySize.querySelector('input')
    const pct = () => r.style.setProperty('--p', ((r.value - t.min) / (t.max - t.min) * 100).toFixed(1) + '%')
    pct()
    r.addEventListener('input', () => { setSize(+r.value); pct() })
    requestAnimationFrame(() => drawPreview()); drawPreview()
  }
  function setSize(v) {
    prefs.sizes[prefs.tool] = v; savePrefs(); syncDock()
    const b = traySize.querySelector('.srow b'); if (b) b.textContent = v
    traySize.querySelectorAll('.pre button').forEach((x) => x.classList.toggle('on', +x.dataset.size === v))
    drawPreview()
  }
  function drawPreview() {
    if (!sizePrev || !sizePrev.isConnected) return
    const w = sizePrev.clientWidth || 300, h = 64
    sizePrev.width = Math.round(w * DPR); sizePrev.height = Math.round(h * DPR)
    const g = sizePrev.getContext('2d')
    g.setTransform(DPR, 0, 0, DPR, 0, 0); g.clearRect(0, 0, w, h)
    const tool = prefs.tool, s = Math.min(prefs.sizes[tool], 46)
    const p = []
    for (let i = 0; i <= 40; i++) { const t = i / 40, x = 24 + t * (w - 48), y = h / 2 + Math.sin(t * Math.PI * 2) * (h / 2 - 8 - s / 3) * 0.8; p.push(x, y, tool === 'pen' ? s * (0.55 + 0.6 * Math.sin(t * Math.PI)) : s) }
    if (tool === 'eraser') {
      g.save(); g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = 'rgba(120,100,80,.35)'; g.setLineDash([4, 5]); g.lineWidth = 1.5
      g.beginPath(); for (let i = 0; i < p.length; i += 3) g[i ? 'lineTo' : 'moveTo'](p[i], p[i + 1]); g.stroke()
      g.setLineDash([]); g.strokeStyle = 'rgba(120,100,80,.6)'; g.beginPath(); g.arc(w / 2, h / 2, s / 2, 0, Math.PI * 2); g.stroke(); g.restore()
      return
    }
    const st = { t: tool, c: prefs.color, s, m: false, p }
    g.save(); setupTool(g, st)
    if (tool === 'pen') for (let i = 0; i < p.length / 3; i++) penSeg(g, p, i); else pathStroke(g, st, s)
    g.restore()
  }

  // ── Sheets ────────────────────────────────────────────────────────────────
  function openLayer(sel) {
    const ly = $(sel); closeTrays()
    ly.classList.add('open')
    const sheet = ly.querySelector('.sheet'); sheet.style.transform = ''
    const sb = ly.querySelector('.sbody'); if (sb) sb.scrollTop = 0
  }
  function closeLayer(sel) { const ly = typeof sel === 'string' ? $(sel) : sel; ly.classList.remove('open'); ly.querySelector('.sheet').style.transform = '' }
  app.querySelectorAll('.layer').forEach((ly) => {
    ly.querySelector('.scrim').addEventListener('click', () => { if (ly.classList.contains('ly-cf')) resolveConfirm('cancel'); else closeLayer(ly) })
    const grab = ly.querySelector('.grab'), sheet = ly.querySelector('.sheet')
    let y0 = null, dy = 0
    grab.addEventListener('pointerdown', (e) => { y0 = e.clientY; dy = 0; sheet.classList.add('drag'); try { grab.setPointerCapture(e.pointerId) } catch {} })
    grab.addEventListener('pointermove', (e) => { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); sheet.style.transform = `translateY(${dy}px)` })
    const end = () => { if (y0 == null) return; y0 = null; sheet.classList.remove('drag'); if (dy > 80) { if (ly.classList.contains('ly-cf')) resolveConfirm('cancel'); else closeLayer(ly) } else sheet.style.transform = '' }
    grab.addEventListener('pointerup', end); grab.addEventListener('pointercancel', end)
  })

  // Gallery
  const exampleThumbs = new Map()
  function exampleThumb(ex) {
    if (exampleThumbs.has(ex.id)) return exampleThumbs.get(ex.id)
    const page = { w: 300, h: 400 }
    const cv = document.createElement('canvas'); cv.width = 300; cv.height = 400
    const g = cv.getContext('2d')
    const keep = doc.page; doc.page = page
    try { withPage(g, 1, () => { for (const op of ex.build(page)) drawStroke(g, op) }) } finally { doc.page = keep }
    let url = ''; try { url = cv.toDataURL('image/png') } catch {}
    exampleThumbs.set(ex.id, url); return url
  }
  function renderGallery() {
    const body = $('.ly-gal .sbody')
    const card = (rec, i, ex) => {
      const isCur = !ex && rec.id === doc.id
      return `<div class="gc${isCur ? ' cur' : ''}" style="--i:${i}">
        <button class="open skp-pat-${esc(rec.paper || 'plain')}${rec.tone === 'chalk' ? ' skp-tone-chalk' : ''}" data-${ex ? 'ex' : 'open'}="${esc(rec.id)}" aria-label="Open ${ex ? esc(rec.title) : 'sketch'}">
          <img alt="" src="${ex ? exampleThumb(rec) : esc(rec.img)}">
          ${ex ? '<span class="tag">Example</span>' : isCur ? '<span class="tag now">On the desk</span>' : ''}
        </button>
        <div class="gm"><span class="mut">${ex ? esc(rec.title) : esc(when(rec.updatedAt || rec.createdAt || Date.now()))}</span>${ex ? '' : `<button data-del="${esc(rec.id)}" aria-label="Delete sketch">${svg(IC.trash, 18)}</button>`}</div>
      </div>`
    }
    const own = sketches.length
      ? `<div class="gg">${sketches.map((r, i) => card(r, i)).join('')}</div>`
      : loadErr ? `<div class="empty"><b>Couldn’t load your sketches</b><span class="mut">Check your connection, then try again.</span><div class="acts"><button class="btn pri" data-act="retry">Retry</button></div></div>`
        : `<div class="empty"><b>Nothing saved yet</b><span class="mut">Tap <b style="display:inline">Save</b> and your sketch lands here, ready to reopen and keep drawing.</span></div>`
    body.innerHTML = `<div class="sh"><h3>Gallery<small class="mut">${sketches.length || ''}</small></h3><button class="pill" data-act="new">${svg(IC.plus, 18)}New sketch</button></div>
      ${own}
      ${prefs.hideEx ? `<div class="lab"><span class="mut">Examples hidden</span><button data-act="showex">Show</button></div>` : `<div class="lab"><span class="mut">Examples to play with</span><button data-act="hideex">Hide</button></div><div class="gg">${EXAMPLES.map((e, i) => card(e, i + sketches.length, true)).join('')}</div>`}`
  }

  // Options sheet
  function renderMore() {
    const body = $('.ly-more .sbody')
    body.innerHTML = `<div class="sh"><h3>Paper</h3></div>
      <div class="opts">${PAPERS.map(([id, n]) => `<button class="opt${doc.paper === id ? ' on' : ''}" data-paper="${id}"><i class="skp-pat-${id}${doc.tone === 'chalk' ? ' skp-tone-chalk' : ''}"></i>${n}</button>`).join('')}</div>
      <div class="lab"><span class="mut">Surface</span></div>
      <div class="opts two">${TONES.map(([id, n]) => `<button class="opt${doc.tone === id ? ' on' : ''}" data-tone="${id}"><i class="skp-pat-${doc.paper}${id === 'chalk' ? ' skp-tone-chalk' : ''}"></i>${n}</button>`).join('')}</div>
      <div class="row"><span style="color:var(--ac)">${svg(IC.mirror, 24)}</span><div class="rt"><b>Mirror drawing</b><span class="mut">Every stroke is reflected left–right</span></div><button class="tog${prefs.mirror ? ' on' : ''}" data-act="mirror" aria-label="Mirror drawing" aria-pressed="${prefs.mirror}"><i></i></button></div>
      <div class="acts"><button class="btn" data-act="new">${svg(IC.plus, 20)}New sketch</button><button class="btn dan" data-act="clear">${svg(IC.trash, 20)}Clear page</button></div>
      <p class="tip mut">Tip: tap with two fingers to undo, three to redo.</p>`
  }

  // Confirm (unsaved work)
  let confirmCb = null
  function askKeep(next) {
    if (!doc.dirty || !hasContent() || doc.example) { next(); return }
    const body = $('.ly-cf .sbody')
    body.innerHTML = `<div class="sh"><h3>${doc.id ? 'Save your changes?' : 'Keep this sketch?'}</h3></div>
      <p class="mut">${doc.id ? 'This sketch has edits that aren’t in your gallery yet.' : 'It isn’t in your gallery yet. Save it before you move on?'}</p>
      <div class="acts"><button class="btn pri" data-cf="save">${svg(IC.save, 20)}${doc.id ? 'Save changes' : 'Save to gallery'}</button><button class="btn dan" data-cf="discard">Don’t save</button><button class="btn" data-cf="cancel">Cancel</button></div>`
    confirmCb = next
    openLayer('.ly-cf')
  }
  async function resolveConfirm(how) {
    const next = confirmCb; confirmCb = null
    closeLayer('.ly-cf')
    if (!next || how === 'cancel') return
    if (how === 'save') { const ok = await save(); if (!ok) return }
    next()
  }

  // ── Open / new / example ──────────────────────────────────────────────────
  function blankDoc(opts = {}) {
    finishAnim(true)
    doc.ops = []; doc.redo = []; doc.id = null; doc.createdAt = 0; doc.example = !!opts.example; doc.dirty = false; doc.ver++
    doc.paper = opts.paper || prefs.paper; doc.tone = opts.tone || prefs.tone
    doc.page = { w: 0, h: 0 }; hasBase = false
    applyPaper(); layout()
    clearLive()
  }
  function newSketch() {
    blankDoc(); refreshChrome(); showHint(); scheduleDraft()
    toast('Fresh page')
  }
  function loadExample(ex, animate) {
    blankDoc({ example: true, paper: ex.paper, tone: ex.tone })
    const ops = ex.build(doc.page)
    if (animate && !reduced) startAnim(ops)
    else { doc.ops = ops; replay() }
    fitInk(); refreshChrome(); showHint()
  }
  function loadImage(url) {
    return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('Image could not be decoded')); im.src = url })
  }
  async function openRecord(rec, asDraft) {
    finishAnim(true)
    let im = null
    if (rec.img) { try { im = await loadImage(rec.img) } catch (e) { toast('That sketch could not be opened'); return false } }
    doc.ops = []; doc.redo = []; doc.paper = rec.paper || 'plain'; doc.tone = rec.tone === 'chalk' ? 'chalk' : 'paper'
    doc.id = asDraft ? (rec.sketchId || null) : rec.id; doc.createdAt = rec.createdAt || 0
    doc.example = !!(asDraft && rec.example); doc.dirty = asDraft ? !!rec.dirty : false
    doc.page = { w: rec.pageW || 300, h: rec.pageH || 400 }; resizeBase()
    if (im) { gBase.setTransform(1, 0, 0, 1, 0, 0); gBase.clearRect(0, 0, baseCv.width, baseCv.height); gBase.drawImage(im, 0, 0, baseCv.width, baseCv.height); hasBase = true }
    applyPaper(); fitInk(); layout(); clearLive(); refreshChrome(); showHint()
    return true
  }

  // Example replay animation (the only rAF loop; idle otherwise)
  let animating = false, anim = null, animFallback = 0
  function startAnim(ops) {
    let total = 0
    const plan = ops.map((op) => { const n = op.p.length / 3, d = 80 + n * 7; const s = total; total += d * 0.82; return { op, n, s, d } })
    const f = Math.min(1, 2600 / Math.max(1, total)) // the whole doodle draws itself in ≤ ~2.6 s
    for (const it of plan) { it.s *= f; it.d *= f }
    total *= f
    anim = { plan, t0: 0, total: total + 200, done: 0 }
    animating = true
    if (!raf && !ctx.paused) raf = requestAnimationFrame(animLoop)
    animFallback = later(() => finishAnim(), anim.total + 1600)
  }
  function animLoop(now) {
    raf = 0
    if (!animating || !anim) return
    if (!anim.t0) anim.t0 = now
    const t = (now - anim.t0) * 1.0
    clearLive()
    withPage(gLive, disp.k, () => {
      while (anim.done < anim.plan.length && t >= anim.plan[anim.done].s + anim.plan[anim.done].d) {
        const it = anim.plan[anim.done]; doc.ops.push(it.op)
        withPage(gMain, disp.k, () => drawStroke(gMain, it.op)); gLive.setTransform(disp.k, 0, 0, disp.k, 0, 0)
        anim.done++
      }
      for (let i = anim.done; i < anim.plan.length; i++) {
        const it = anim.plan[i]; if (t < it.s) break
        drawStroke(gLive, it.op, Math.ceil(((t - it.s) / it.d) * it.n))
      }
    })
    if (anim.done >= anim.plan.length) { finishAnim(); return }
    raf = !ctx.paused ? requestAnimationFrame(animLoop) : 0
  }
  function finishAnim(silent) {
    if (!animating) return
    animating = false
    if (raf) cancelAnimationFrame(raf); raf = 0
    cancel(animFallback)
    if (anim) { for (let i = anim.done; i < anim.plan.length; i++) doc.ops.push(anim.plan[i].op) }
    anim = null
    clearLive()
    if (!silent) { replay(); refreshChrome() }
  }

  // ── Persistence ───────────────────────────────────────────────────────────
  // Full-resolution first: one key when it fits, otherwise the image is split over up to
  // PART_MAX 'part:<key>:<n>' keys (iOS WebViews cannot encode WebP, and a PNG of a phone-size
  // page rarely fits in one 64 KB key). Only a very dense page is scaled down.
  const PART_MAX = 4
  const exportCv = document.createElement('canvas')
  function encode() {
    exportCv.width = Math.max(1, Math.round(doc.page.w * EXPORT_K)); exportCv.height = Math.max(1, Math.round(doc.page.h * EXPORT_K))
    paintInto(exportCv.getContext('2d'), EXPORT_K)
    let src = exportCv
    for (const sc of [1, 0.8, 0.64, 0.5, 0.4]) {
      if (sc !== 1) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(exportCv.width * sc)); c.height = Math.max(1, Math.round(exportCv.height * sc)); const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(exportCv, 0, 0, c.width, c.height); src = c }
      const png = src.toDataURL('image/png'); if (png.length <= LIMIT) return png
      let webp = src.toDataURL('image/webp', 0.9); if (!webp.startsWith('data:image/webp')) webp = ''
      if (webp && webp.length <= LIMIT) return webp
      const small = webp && webp.length < png.length ? webp : png
      if (small.length <= LIMIT * PART_MAX) return small
    }
    throw new Error('This sketch is too detailed to store — try clearing part of it')
  }
  const partsOf = new Map() // store key -> how many part keys it currently has
  async function putImg(key, meta, img) {
    const prev = partsOf.get(key) || 0
    let n = 0, val
    if (img && img.length > LIMIT) {
      n = Math.ceil(img.length / LIMIT)
      const sig = uid().slice(0, 10)
      await Promise.all(Array.from({ length: n }, (_, i) => ctx.store.put(`part:${key}:${i}`, { sig, d: img.slice(i * LIMIT, (i + 1) * LIMIT) })))
      val = { ...meta, img: null, parts: n, sig }
    } else val = { ...meta, img: img || null }
    await ctx.store.put(key, val) // written last: it only points at parts that are all in place
    partsOf.set(key, Math.max(n, prev))
    for (let i = n; i < prev; i++) ctx.store.delete(`part:${key}:${i}`).then(() => { if ((partsOf.get(key) || 0) > n) partsOf.set(key, n) }, () => {})
  }
  async function dropImg(key) {
    await ctx.store.delete(key)
    const n = partsOf.get(key) || 0; partsOf.delete(key)
    for (let i = 0; i < n; i++) ctx.store.delete(`part:${key}:${i}`).catch(() => {})
  }
  let draftT = 0, draftVer = -1, draftQ = Promise.resolve()
  function scheduleDraft() { cancel(draftT); writeDraft() }
  function writeDraft() {
    cancel(draftT); draftT = 0
    draftQ = draftQ.then(async () => { // one write at a time, so parts of two drafts never mix
      if (!loaded || loadErr || draftVer === doc.ver) return
      const ver = doc.ver
      try {
        if (hasContent()) await putImg('draft', { pageW: doc.page.w, pageH: doc.page.h, paper: doc.paper, tone: doc.tone, sketchId: doc.id, createdAt: doc.createdAt, example: doc.example, dirty: doc.dirty, updatedAt: Date.now() }, encode())
        else await putImg('draft', { paper: doc.paper, tone: doc.tone, updatedAt: Date.now() }, null)
        draftVer = ver
      } catch (e) { toast('Couldn’t save this drawing. Keep it open and retry.'); /* the next change retries */ }
    })
    return draftQ
  }
  let saving = false
  async function save() {
    if (saving) return false
    finishAnim()
    closeTrays()
    if (!hasContent()) { toast('Draw something first'); const b = $('.savebtn'); b.classList.remove('shake'); void b.offsetWidth; b.classList.add('shake'); return false }
    saving = true
    const btn = $('.savebtn'); btn.disabled = true
    try {
      const img = encode()
      const now = Date.now()
      const existing = doc.id && sketches.find((s) => s.id === doc.id)
      const id = existing ? doc.id : uid()
      const meta = { id, pageW: doc.page.w, pageH: doc.page.h, paper: doc.paper, tone: doc.tone, createdAt: existing ? (existing.createdAt || now) : now, updatedAt: now }
      await putImg('sketch:' + id, meta, img)
      const rec = { ...meta, img }
      sketches = [rec, ...sketches.filter((s) => s.id !== id)]
      doc.id = id; doc.createdAt = rec.createdAt; doc.dirty = false; doc.example = false; doc.ver++
      if (!prefs.intro) { prefs.intro = true; savePrefs() }
      flyToGallery(img)
      btn.classList.add('ok'); btn.querySelector('span').textContent = 'Saved'; btn.querySelector('svg').outerHTML = svg(IC.check, 19)
      later(() => { btn.classList.remove('ok'); btn.querySelector('span').textContent = 'Save'; btn.querySelector('svg').outerHTML = svg(IC.save, 19) }, 1600)
      toast(existing ? 'Changes saved' : 'Saved to your gallery', 'View', () => { renderGallery(); openLayer('.ly-gal') })
      refreshChrome(); writeDraft()
      return true
    } catch (e) {
      toast(String(e?.message || '').includes('detailed') ? e.message : 'Couldn’t save — check your connection', 'Retry', () => save())
      return false
    } finally { saving = false; btn.disabled = false }
  }
  function flyToGallery(img) {
    if (reduced) { bump(); return }
    const ar = app.getBoundingClientRect(), pr = paperEl.getBoundingClientRect(), gr = $('.gal').getBoundingClientRect()
    const f = document.createElement('div'); f.className = 'fly ' + 'skp-pat-' + doc.paper + (doc.tone === 'chalk' ? ' skp-tone-chalk' : '')
    f.style.cssText = `left:${pr.left - ar.left}px;top:${pr.top - ar.top}px;width:${pr.width}px;height:${pr.height}px;background-color:var(--pc);--pc:var(--paperc);--pl:rgba(70,55,30,.13);--u:${paperEl.style.getPropertyValue('--u')}`
    f.innerHTML = `<img alt="" src="${img}">`
    app.appendChild(f)
    const sc = 30 / pr.width
    void f.offsetWidth
    f.style.transform = `translate(${gr.left + gr.width / 2 - pr.left - 15}px,${gr.top + gr.height / 2 - pr.top - pr.height * sc / 2}px) scale(${sc})`
    f.style.opacity = '0.2'
    later(() => { f.remove(); bump() }, 640)
  }
  function bump() { const g = $('.gal'); g.classList.remove('bump'); void g.offsetWidth; g.classList.add('bump'); refreshChrome() }
  async function deleteSketch(id) {
    const rec = sketches.find((s) => s.id === id); if (!rec) return
    sketches = sketches.filter((s) => s.id !== id)
    const wasCur = doc.id === id
    if (wasCur) { doc.id = null; doc.dirty = true; doc.ver++; scheduleDraft() }
    renderGallery(); refreshChrome()
    try { await dropImg('sketch:' + id) } catch { sketches = [rec, ...sketches].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)); renderGallery(); refreshChrome(); toast('Couldn’t delete — try again'); return }
    toast('Sketch deleted', 'Undo', async () => {
      try { const { img, ...meta } = rec; await putImg('sketch:' + id, meta, img) } catch { toast('Couldn’t restore it'); return }
      sketches = [rec, ...sketches.filter((s) => s.id !== id)].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      if (wasCur && !doc.id) { doc.id = id; doc.ver++; scheduleDraft() }
      renderGallery(); refreshChrome()
    })
  }

  // ── Toast ─────────────────────────────────────────────────────────────────
  let toastT = 0, toastFn = null
  function toast(msg, action, fn) {
    toastFn = fn || null
    toastEl.innerHTML = `<span>${esc(msg)}</span>${action ? `<button data-act="toast">${esc(action)}</button>` : ''}`
    toastEl.classList.toggle('solo', !action)
    toastEl.classList.add('show')
    cancel(toastT); toastT = later(() => { toastEl.classList.remove('show'); toastFn = null }, action ? 4200 : 1600)
  }

  // ── Click routing ─────────────────────────────────────────────────────────
  on(app, 'click', (e) => {
    const b = e.target.closest('button'); if (!b || !app.contains(b)) return
    if (b.dataset.tool) {
      const t = b.dataset.tool
      if (prefs.tool === t) { openTray('size'); return }
      prefs.tool = t; savePrefs(); syncDock(); closeTrays(); return
    }
    if (b.dataset.color) { pickColor(b.dataset.color); return }
    if (b.dataset.size) { setSize(+b.dataset.size); const r = traySize.querySelector('input'); if (r) { r.value = b.dataset.size; r.dispatchEvent(new Event('input')) } return }
    if (b.dataset.open) { const rec = sketches.find((s) => s.id === b.dataset.open); if (!rec) return; if (rec.id === doc.id) { closeLayer('.ly-gal'); return } askKeep(async () => { closeLayer('.ly-gal'); if (await openRecord(rec)) { toast('Opened · keep drawing'); scheduleDraft() } }); return }
    if (b.dataset.ex) { const ex = EXAMPLES.find((x) => x.id === b.dataset.ex); askKeep(() => { closeLayer('.ly-gal'); loadExample(ex, true); scheduleDraft() }); return }
    if (b.dataset.del) { deleteSketch(b.dataset.del); return }
    if (b.dataset.paper) { doc.paper = b.dataset.paper; prefs.paper = doc.paper; savePrefs(); applyPaper(); renderMore(); doc.ver++; if (hasContent()) doc.dirty = true; refreshChrome(); scheduleDraft(); return }
    if (b.dataset.tone) { doc.tone = b.dataset.tone; prefs.tone = doc.tone; savePrefs(); applyPaper(); fitInk(); renderMore(); doc.ver++; if (hasContent()) doc.dirty = true; refreshChrome(); scheduleDraft(); return }
    if (b.dataset.cf) { resolveConfirm(b.dataset.cf); return }
    switch (b.dataset.act) {
      case 'undo': finishAnim(); doUndo(); break
      case 'redo': doRedo(); break
      case 'save': save(); break
      case 'gallery': finishAnim(); renderGallery(); openLayer('.ly-gal'); break
      case 'color': openTray('color'); break
      case 'size': openTray('size'); break
      case 'more': renderMore(); openLayer('.ly-more'); break
      case 'mirror': prefs.mirror = !prefs.mirror; savePrefs(); syncDock(); renderMore(); toast(prefs.mirror ? 'Mirror on — draw one side' : 'Mirror off'); break
      case 'clear': closeLayer('.ly-more'); finishAnim(); clearPage(); break
      case 'new': closeLayer('.ly-more'); askKeep(() => { closeLayer('.ly-gal'); newSketch() }); break
      case 'fresh': {
        finishAnim(); const op = { t: 'clear' }, untouched = doc.ops.length
        doc.ops.push(op); doc.redo = []; doc.example = false; replay(); changed(); showHint()
        toast('Started fresh', 'Undo', () => { const back = doc.ops.length === untouched + 1; if (undoOp(op) && back) { doc.example = true; refreshChrome() } })
        break
      }
      case 'hideex': prefs.hideEx = true; savePrefs(); renderGallery(); break
      case 'showex': prefs.hideEx = false; savePrefs(); renderGallery(); break
      case 'retry': loadAll(); break
      case 'toast': { const f = toastFn; toastFn = null; toastEl.classList.remove('show'); if (f) f(); break }
    }
  })
  on(window, 'keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return
    if (e.target && /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return
    e.preventDefault(); finishAnim(); if (e.shiftKey) doRedo(); else doUndo()
  })

  // ── Examples (hand-drawn look from simple shapes) ─────────────────────────
  function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
  function artist(page, seed, tall = 1.4) {
    const bw = page.w * 0.9, bh = Math.min(page.h * 0.86, bw * tall)
    const ox = (page.w - bw) / 2, oy = (page.h - bh) / 2 + Math.min(18, page.h * 0.03)
    const R = rng(seed), J = (a) => (R() - 0.5) * a
    const ops = []
    const X = (u) => ox + u * bw, Y = (v) => oy + v * bh, L = (r) => r * bw
    const push = (t, c, s, pts, wob = 0.8) => {
      const p = []; const n = pts.length
      pts.forEach(([x, y], i) => { const k = n > 1 ? i / (n - 1) : 0.5; const w = t === 'pen' ? s * (0.5 + 0.55 * Math.sin(Math.PI * Math.min(1, k * 1.15 + 0.04))) : s; p.push(Math.round((x + J(wob)) * 10) / 10, Math.round((y + J(wob)) * 10) / 10, Math.round(w * 100) / 100) })
      ops.push({ t, c, s, m: false, p })
    }
    const line = (u1, v1, u2, v2, n = 10) => Array.from({ length: n + 1 }, (_, i) => [X(u1 + (u2 - u1) * i / n), Y(v1 + (v2 - v1) * i / n)])
    const poly = (pts, n = 6) => { const out = []; for (let i = 0; i < pts.length - 1; i++) { const seg = line(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], n); out.push(...(i ? seg.slice(1) : seg)) } return out }
    const arc = (u, v, r, a0, a1, n = 30, ry = r) => Array.from({ length: n + 1 }, (_, i) => { const a = a0 + (a1 - a0) * i / n; return [X(u) + Math.cos(a) * L(r), Y(v) + Math.sin(a) * L(ry)] })
    const wave = (v, amp, freq, phase, n = 40, u0 = -0.04, u1 = 1.04) => Array.from({ length: n + 1 }, (_, i) => { const u = u0 + (u1 - u0) * i / n; return [X(u), Y(v) + Math.sin(u * freq + phase) * L(amp)] })
    return { ops, push, line, poly, arc, wave, X, Y, L, R }
  }
  const TAU = Math.PI * 2
  const EXAMPLES = [
    {
      id: 'sunny', title: 'Sunny day', paper: 'dots', tone: 'paper',
      build(page) {
        const a = artist(page, 7)
        const { push, line, poly, arc, wave, R } = a
        // sun: a spiral fill, an outline and rays
        const sp = []; for (let i = 0; i <= 70; i++) { const t = i / 70, ang = t * TAU * 3.2, r = 0.012 + t * 0.07; sp.push([a.X(0.76) + Math.cos(ang) * a.L(r), a.Y(0.15) + Math.sin(ang) * a.L(r)]) }
        push('marker', '#facc15', 11, sp)
        push('pen', '#fb923c', 3.2, arc(0.76, 0.15, 0.095, -0.3, TAU - 0.1, 44))
        for (let i = 0; i < 9; i++) { const ang = i / 9 * TAU + 0.2, r0 = 0.125, r1 = 0.17 + (i % 2) * 0.025; push('pen', '#fb923c', 3, [[a.X(0.76) + Math.cos(ang) * a.L(r0), a.Y(0.15) + Math.sin(ang) * a.L(r0)], [a.X(0.76) + Math.cos(ang) * a.L((r0 + r1) / 2), a.Y(0.15) + Math.sin(ang) * a.L((r0 + r1) / 2)], [a.X(0.76) + Math.cos(ang) * a.L(r1), a.Y(0.15) + Math.sin(ang) * a.L(r1)]]) }
        // cloud
        const cloud = (u, v, s) => [...arc(u - 0.07 * s, v, 0.045 * s, Math.PI * 0.55, Math.PI * 1.55, 14), ...arc(u, v - 0.03 * s, 0.06 * s, Math.PI * 1.1, Math.PI * 1.95, 16), ...arc(u + 0.08 * s, v - 0.005 * s, 0.045 * s, Math.PI * 1.3, Math.PI * 2.45, 14), ...line(u + 0.1 * s, v + 0.035 * s, u - 0.08 * s, v + 0.035 * s, 8)]
        push('hl', '#38bdf8', 16, line(0.12, 0.2, 0.33, 0.2, 8))
        push('pen', '#0ea5e9', 3.2, cloud(0.22, 0.19, 1.15))
        push('pen', '#0ea5e9', 2.6, cloud(0.5, 0.09, 0.7))
        // birds
        for (const [u, v, s] of [[0.47, 0.27, 1], [0.56, 0.24, 0.75]]) push('pen', '#1d1b22', 2.4, [...arc(u - 0.025 * s, v, 0.025 * s, Math.PI * 1.15, Math.PI * 1.95, 8), ...arc(u + 0.025 * s, v, 0.025 * s, Math.PI * 1.05, Math.PI * 1.85, 8)])
        // hills + grass
        push('marker', '#84cc16', 7, wave(0.72, 0.03, 7, 0.4))
        push('marker', '#22c55e', 7, wave(0.79, 0.025, 9, 2.1))
        for (let i = 0; i < 4; i++) push('hl', '#22c55e', 26, wave(0.835 + i * 0.045, 0.012, 11, i, 26))
        // house
        push('hl', '#ff5c39', 22, poly([[0.15, 0.555], [0.29, 0.45], [0.43, 0.555]], 6))
        push('pen', '#1d1b22', 3.4, poly([[0.18, 0.555], [0.18, 0.76], [0.4, 0.76], [0.4, 0.555]], 6))
        push('pen', '#1d1b22', 3.4, poly([[0.13, 0.57], [0.29, 0.44], [0.45, 0.57]], 7))
        push('pen', '#1d1b22', 3, poly([[0.35, 0.49], [0.35, 0.43], [0.385, 0.43], [0.385, 0.515]], 3))
        push('marker', '#a16207', 9, line(0.26, 0.755, 0.26, 0.67, 4))
        push('pen', '#1d1b22', 2.8, poly([[0.22, 0.76], [0.22, 0.66], [0.3, 0.66], [0.3, 0.76]], 4))
        push('hl', '#facc15', 18, line(0.335, 0.615, 0.375, 0.615, 3))
        push('pen', '#1d1b22', 2.6, poly([[0.32, 0.59], [0.385, 0.59], [0.385, 0.64], [0.32, 0.64], [0.32, 0.59]], 3))
        push('pen', '#1d1b22', 2, line(0.352, 0.59, 0.352, 0.64, 3))
        // tree
        push('marker', '#a16207', 8, line(0.73, 0.79, 0.735, 0.6, 6))
        const blob = []; for (let i = 0; i <= 60; i++) { const t = i / 60, ang = t * TAU * 1.05, r = 0.085 + Math.sin(ang * 5) * 0.012; blob.push([a.X(0.735) + Math.cos(ang) * a.L(r), a.Y(0.54) + Math.sin(ang) * a.L(r * 0.95)]) }
        push('hl', '#22c55e', 30, arc(0.735, 0.54, 0.04, 0, TAU, 20))
        push('pen', '#15803d', 3.4, blob)
        // flowers + a heart
        for (const [u, v, c] of [[0.52, 0.86, '#ff6fb5'], [0.6, 0.9, '#8b5cf6'], [0.88, 0.85, '#ff6fb5'], [0.1, 0.9, '#facc15']]) { push('pen', '#15803d', 2.2, line(u, v + 0.045, u, v, 3)); push('pen', c, 9 + R() * 3, [[a.X(u), a.Y(v)]]) }
        push('marker', '#ff5c39', 4.5, [...arc(0.57, 0.5, 0.018, Math.PI, TAU, 8), ...arc(0.606, 0.5, 0.018, Math.PI, TAU + 0.6, 8), [a.X(0.59), a.Y(0.545)], ...arc(0.57, 0.5, 0.018, Math.PI * 0.85, Math.PI, 2)])
        return a.ops
      }
    },
    {
      id: 'cat', title: 'Night cat', paper: 'plain', tone: 'chalk',
      build(page) {
        const a = artist(page, 21, 1.25)
        const { push, line, poly, arc, R } = a
        push('marker', '#facc15', 9, [...arc(0.8, 0.13, 0.08, Math.PI * 0.35, Math.PI * 1.65, 30), ...arc(0.84, 0.13, 0.06, Math.PI * 1.55, Math.PI * 0.45, 24)])
        for (let i = 0; i < 7; i++) { const u = 0.1 + R() * 0.6, v = 0.06 + R() * 0.22, s = 0.012 + R() * 0.012; push('pen', '#fde68a', 2.2, line(u - s, v, u + s, v, 2)); push('pen', '#fde68a', 2.2, line(u, v - s, u, v + s, 2)) }
        push('pen', '#ffffff', 4, [...arc(0.5, 0.56, 0.24, Math.PI * 0.05, Math.PI * 0.95, 30, 0.2), ...poly([[0.27, 0.6], [0.28, 0.4], [0.37, 0.47]], 5), ...arc(0.5, 0.56, 0.17, Math.PI * 1.3, Math.PI * 1.7, 14, 0.14), ...poly([[0.63, 0.47], [0.72, 0.4], [0.73, 0.6]], 5)], 1)
        push('hl', '#ff6fb5', 12, poly([[0.3, 0.46], [0.31, 0.53]], 3)); push('hl', '#ff6fb5', 12, poly([[0.7, 0.46], [0.69, 0.53]], 3))
        for (const u of [0.41, 0.59]) { push('marker', '#a3e635', 15, arc(u, 0.6, 0.01, 0, TAU, 10)); push('marker', '#1d1b22', 4, line(u, 0.585, u, 0.615, 2)) }
        push('marker', '#ff6fb5', 8, poly([[0.48, 0.66], [0.52, 0.66], [0.5, 0.68]], 2))
        push('pen', '#ffffff', 2.6, [...arc(0.475, 0.69, 0.025, 0.1, Math.PI * 0.9, 8), ...arc(0.525, 0.69, 0.025, 0.1, Math.PI * 0.9, 8)])
        for (const [d, dy] of [[-1, -0.01], [-1, 0.025], [1, -0.01], [1, 0.025]]) push('pen', '#ffffff', 2, line(0.5 + d * 0.08, 0.67, 0.5 + d * 0.27, 0.66 + dy * 2, 5))
        push('pen', '#ffffff', 4, [...arc(0.5, 0.95, 0.2, Math.PI * 1.08, Math.PI * 1.92, 22, 0.17)])
        push('pen', '#ffffff', 4, [...arc(0.8, 0.86, 0.1, Math.PI * 0.9, Math.PI * 1.9, 20), ...arc(0.88, 0.78, 0.03, Math.PI * 0.6, Math.PI * 1.8, 8)])
        push('hl', '#38bdf8', 18, line(0.1, 0.97, 0.9, 0.97, 10))
        return a.ops
      }
    },
    {
      id: 'rainbow', title: 'Rainbow', paper: 'grid', tone: 'paper',
      build(page) {
        const a = artist(page, 3, 1.1)
        const { push, arc, line } = a
        const cols = ['#e11d48', '#fb923c', '#facc15', '#22c55e', '#38bdf8', '#8b5cf6']
        cols.forEach((c, i) => push('marker', c, 13, arc(0.5, 0.66, 0.4 - i * 0.05, Math.PI * 1.02, Math.PI * 1.98, 40), 0.4))
        const cloud = (u, v, s) => [...arc(u - 0.07 * s, v, 0.045 * s, Math.PI * 0.55, Math.PI * 1.55, 14), ...arc(u, v - 0.03 * s, 0.06 * s, Math.PI * 1.1, Math.PI * 1.95, 16), ...arc(u + 0.08 * s, v - 0.005 * s, 0.045 * s, Math.PI * 1.3, Math.PI * 2.45, 14), ...line(u + 0.1 * s, v + 0.035 * s, u - 0.08 * s, v + 0.035 * s, 8)]
        for (const u of [0.15, 0.85]) { push('hl', '#94a3b8', 30, line(u - 0.07, 0.65, u + 0.07, 0.65, 6)); push('pen', '#475569', 3.4, cloud(u, 0.66, 1.4)) }
        push('pen', '#1d1b22', 3, [...arc(0.5, 0.86, 0.06, 0.2, Math.PI - 0.2, 14)])
        push('pen', '#1d1b22', 3, [[a.X(0.46), a.Y(0.8)]]); push('pen', '#1d1b22', 3, [[a.X(0.54), a.Y(0.8)]])
        push('hl', '#ff6fb5', 14, line(0.4, 0.86, 0.42, 0.86, 1)); push('hl', '#ff6fb5', 14, line(0.58, 0.86, 0.6, 0.86, 1))
        return a.ops
      }
    }
  ]

  // ── Load ──────────────────────────────────────────────────────────────────
  async function loadAll() {
    loadErr = null; loaded = false; refreshChrome()
    $('.alertslot').innerHTML = ''
    let rows
    try { rows = await ctx.store.list() } catch (e) {
      loadErr = String(e?.message || e || 'Network error')
      loaded = true // drawing still works; saving retries on its own
      paperEl.classList.remove('loading')
      $('.alertslot').innerHTML = `<div class="alert"><span>Couldn’t load your gallery. You can keep drawing.</span><button data-act="retry">Retry</button></div>`
      if (!doc.ops.length && !hasBase) { if (!prefs.intro) loadExample(EXAMPLES[0], true); else { blankDoc(); showHint() } }
      refreshChrome(); return
    }
    if (!alive) return
    sketches = []; let draft = null
    const parts = new Map(), recs = []
    for (const r of rows || []) {
      const v = r?.value, key = String(r?.key || ''); if (!v || typeof v !== 'object') continue
      const m = key.match(/^part:(.+):(\d+)$/)
      if (m) { parts.set(m[1] + '#' + m[2], v); partsOf.set(m[1], Math.max(partsOf.get(m[1]) || 0, +m[2] + 1)) }
      else recs.push([key, v, r.updatedAt])
    }
    const joinImg = (key, v) => {
      if (typeof v.img === 'string') return v.img
      if (!(v.parts > 0)) return null
      let s = ''
      for (let i = 0; i < v.parts; i++) { const p = parts.get(key + '#' + i); if (!p || p.sig !== v.sig || typeof p.d !== 'string') return null; s += p.d }
      return s
    }
    for (const [key, v, at] of recs) {
      const { parts: _n, sig: _s, ...rest } = v
      if (key === 'draft') draft = { ...rest, img: joinImg(key, v) }
      else if (key.startsWith('sketch:')) { const img = joinImg(key, v); if (img) sketches.push({ ...rest, img, id: v.id || key.slice(7), updatedAt: v.updatedAt || at || 0 }) }
    }
    sketches.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    loaded = true
    $('.alertslot').innerHTML = ''
    paperEl.classList.remove('loading')
    const busy = (doc.ops.length || hasBase) && !(doc.example && !doc.dirty) && hasContent()
    if (!busy) {
      if (draft && draft.img) await openRecord(draft, true)
      else if (draft && !draft.img) { blankDoc({ paper: draft.paper, tone: draft.tone }); showHint() }
      else if (!prefs.intro) loadExample(EXAMPLES[0], true)
      else { blankDoc(); showHint() }
      draftVer = doc.ver
    } else if (draftVer !== doc.ver) scheduleDraft() // drawn while the gallery was unreachable
    refreshChrome()
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  const ro = new ResizeObserver(() => { if (layout() && !loaded && !booted) boot() })
  ro.observe(desk)
  let booted = false
  function boot() { booted = true; loadAll() }
  syncDock(); applyPaper()
  if (layout()) boot()
  else later(() => { if (!booted) { layout(); boot() } }, 300)

  const offPause = ctx.onPause?.(() => { finishAnim(); if (draftT) writeDraft() })
  const offResume = ctx.onResume?.(() => { layout() })
  ctx.onCleanup(() => {
    alive = false
    if (draftT) { try { writeDraft() } catch {} }
    ro.disconnect(); ac.abort()
    if (raf) cancelAnimationFrame(raf); raf = 0
    for (const t of timers) clearTimeout(t); timers.clear()
    try { offTheme?.() } catch {} try { offPause?.() } catch {} try { offResume?.() } catch {}
  })
}
