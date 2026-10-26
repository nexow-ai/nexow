// nexow:mobile-ready
// Drum Pad — a pocket groovebox. Eight drum voices synthesized live with Web Audio (no samples,
// no network), a 16-step sequencer with accents, swing, four kits, live recording from the pads,
// tap tempo and an LCD scope. Seven example grooves, "Surprise me", saved beats.
// Storage: ctx.store 'draft' (the beat you are on), 'beat:<id>' (one key per saved beat).
// ctx.state: { sel, tab, d } — selected lane, library tab, compact mirror of the draft for an
// instant first paint.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'dp'
  root.innerHTML = ''

  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const svg = (inner, size = 20, sw = 2.2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    play: '<path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke="none"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" stroke="none"/>',
    minus: '<path d="M5 12h14"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    lib: '<path d="M4 5h4v14H4zM10 5h4v14h-4z"/><path d="M16.5 5.6l3.7-1 3.3 12.8-3.7 1z" transform="translate(-2.4 .6)"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    dice: '<rect x="4" y="4" width="16" height="16" rx="4"/><circle cx="9" cy="9" r="1.2" fill="currentColor"/><circle cx="15" cy="15" r="1.2" fill="currentColor"/><circle cx="15" cy="9" r="1.2" fill="currentColor"/><circle cx="9" cy="15" r="1.2" fill="currentColor"/>',
    trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/>',
    save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
    tap: '<path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V10m0-1.5a1.5 1.5 0 0 1 3 0V11m0-1a1.5 1.5 0 0 1 3 0v4.5a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-2.7L4.6 15a1.5 1.5 0 0 1 2.4-1.8L9 15"/>',
    mute: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9l4 6M21 9l-4 6"/>',
    vol: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/>',
    erase: '<path d="M20 20H9l-5-5 10-10 7 7-6 6"/><path d="M8 11l6 6"/>'
  }

  // ── Instruments, kits, example grooves ───────────────────────────────────
  const TRACKS = [
    { id: 'kick', name: 'Kick', short: 'KCK', c: '#ff5a36', on: '#fff', key: '1' },
    { id: 'snare', name: 'Snare', short: 'SNR', c: '#ffa51f', on: '#3d2400', key: '2' },
    { id: 'clap', name: 'Clap', short: 'CLP', c: '#e9c81a', on: '#3a3000', key: '3' },
    { id: 'hat', name: 'Hi-hat', short: 'CHH', c: '#1fc492', on: '#003a2a', key: '4' },
    { id: 'open', name: 'Open hat', short: 'OHH', c: '#17a8e6', on: '#fff', key: '5' },
    { id: 'tom', name: 'Tom', short: 'TOM', c: '#6673ff', on: '#fff', key: '6' },
    { id: 'rim', name: 'Rim', short: 'RIM', c: '#a65fff', on: '#fff', key: '7' },
    { id: 'bell', name: 'Cowbell', short: 'BEL', c: '#ff4596', on: '#fff', key: '8' }
  ]
  const N = TRACKS.length
  const KEYS = { 1: 0, 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 7: 6, 8: 7, a: 0, s: 1, d: 2, f: 3, g: 4, h: 5, j: 6, k: 7 }
  const KITS = {
    classic: { name: 'Classic', tune: 1, decay: 1, lp: 18000, drive: 0 },
    punchy: { name: 'Punchy', tune: 1.12, decay: 0.72, lp: 16000, drive: 0.28 },
    deep: { name: 'Deep', tune: 0.8, decay: 1.4, lp: 8500, drive: 0.12 },
    lofi: { name: 'Lo-Fi', tune: 0.9, decay: 1.15, lp: 3400, drive: 0.65 }
  }
  const G = (id, name, bpm, swing, kit, rows, note) => ({ id, name, bpm, swing, kit, rows, note })
  const GROOVES = [
    G('boom-bap', 'Boom Bap', 90, 22, 'classic', { kick: 'X......x..x.....', snare: '....X.......X...', clap: '............x...', hat: 'x.x.x.x.x.x.x.xx', rim: '..........x.....' }, 'Lazy swing, head-nod snare'),
    G('house', 'House', 124, 0, 'punchy', { kick: 'X...X...X...X...', clap: '....x.......x...', hat: 'x...x...x...x...', open: '..X...X...X...X.', rim: '.......x.....x..' }, 'Four on the floor, open hats'),
    G('trap', 'Trap', 140, 0, 'deep', { kick: 'X......x..X.....', snare: '........X.......', clap: '........x.......', hat: 'XxxxXxxxXx.xXxx.', open: '...............x', tom: '.............x..' }, 'Half-time snare, rolling hats'),
    G('breakbeat', 'Breakbeat', 132, 8, 'classic', { kick: 'X.x.......xx....', snare: '....X..x.x..X..x', hat: 'x.x.x.x.x.x.x.x.' }, 'Choppy ghost-note break'),
    G('dembow', 'Dembow', 96, 0, 'punchy', { kick: 'X...X...X...X...', snare: '...x..X....x..X.', hat: 'x.x.x.x.x.x.x.x.', rim: '..x.......x.....' }, 'The reggaeton pulse'),
    G('cowbell', 'More Cowbell', 118, 0, 'classic', { kick: 'X...X...X...X...', snare: '....X.......X...', hat: 'xxx.xxx.xxx.xxx.', open: '...x...x...x...x', tom: '..............xx', bell: 'x..x..x...x.x...' }, 'Disco strut, plenty of bell'),
    G('lofi', 'Lo-Fi Sunday', 82, 30, 'lofi', { kick: 'X.....x...x..x..', snare: '....X.......X...', hat: 'x.xxx.x.x.xxx.x.', rim: '..x.......x.....' }, 'Dusty tape, deep swing')
  ]
  const FIRST = GROOVES[0]

  // ── The beat model (rows: 8 strings of 16 chars: '.' off, 'x' hit, 'X' accent) ──────
  const blankSteps = () => TRACKS.map(() => new Array(16).fill(0))
  const toSteps = (rows) => TRACKS.map((t, i) => {
    const r = (Array.isArray(rows) ? rows[i] : rows?.[t.id]) || ''
    return Array.from({ length: 16 }, (_, s) => (r[s] === 'X' ? 2 : r[s] === 'x' ? 1 : 0))
  })
  const toRows = (steps) => steps.map((l) => l.map((v) => (v === 2 ? 'X' : v === 1 ? 'x' : '.')).join(''))
  function fresh(extra = {}) {
    return { name: 'Untitled beat', example: null, bpm: 100, swing: 0, kit: 'classic', master: 0.85, vol: TRACKS.map(() => 0.8), mute: TRACKS.map(() => false), steps: blankSteps(), ...extra }
  }
  const fromGroove = (g, example = true) => fresh({ name: g.name, example: example ? g.id : null, bpm: g.bpm, swing: g.swing, kit: g.kit, steps: toSteps(g.rows) })
  function normalize(o) {
    if (!o || typeof o !== 'object' || !Array.isArray(o.rows)) return null
    const num = (v, a, b, d) => (Number.isFinite(+v) ? clamp(+v, a, b) : d)
    return {
      name: String(o.name || 'Untitled beat').slice(0, 40),
      example: typeof o.example === 'string' ? o.example : null,
      bpm: Math.round(num(o.bpm, 60, 200, 100)),
      swing: Math.round(num(o.swing, 0, 50, 0)),
      kit: KITS[o.kit] ? o.kit : 'classic',
      master: num(o.master, 0, 1, 0.85),
      vol: TRACKS.map((_, i) => num(o.vol?.[i], 0, 1, 0.8)),
      mute: TRACKS.map((_, i) => !!o.mute?.[i]),
      steps: toSteps(o.rows)
    }
  }
  const serialize = (d) => ({ v: 1, name: d.name, example: d.example, bpm: d.bpm, swing: d.swing, kit: d.kit, master: +d.master.toFixed(2), vol: d.vol.map((v) => +v.toFixed(2)), mute: d.mute, rows: toRows(d.steps) })
  const hits = (d) => d.steps.reduce((a, l) => a + l.filter(Boolean).length, 0)

  let D = normalize(ctx.state?.d) || null
  let sel = clamp(Math.round(+ctx.state?.sel || 0), 0, N - 1)
  let tab = ctx.state?.tab === 'mine' ? 'mine' : 'grooves'
  let canWrite = false

  // ── Timers, cleanup ──────────────────────────────────────────────────────
  let alive = true
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const cancel = (t) => { if (t) { clearTimeout(t); timers.delete(t) } }
  const offs = []
  const on = (el, ev, fn, opt) => { el.addEventListener(ev, fn, opt); offs.push(() => el.removeEventListener(ev, fn, opt)) }

  // ── Styles (every rule scoped under #root.dp to beat the injected mobile CSS) ──────
  const style = document.createElement('style')
  style.textContent = `
&{overflow:hidden!important;padding-bottom:0!important;touch-action:manipulation}
& *{max-width:none!important;overflow-wrap:normal!important;box-sizing:border-box}
& canvas,& svg{max-height:none!important}
&>#dp-app{overflow:hidden!important;min-height:0!important}
#dp-app{--acc:#ff5a36;--acc2:#ff2e63;position:relative;display:flex;flex-direction:column;height:100%;width:100%;color:var(--tx);background:var(--page);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
#dp-app.light{--page:color-mix(in srgb,var(--tbg) 86%,#e8e2d6);--body:var(--tbg);--line:rgba(60,40,20,.07);--shadow:0 1px 2px rgba(70,40,10,.06),0 12px 30px -14px rgba(70,40,10,.28);--soft:rgba(60,40,20,.065);--soft2:rgba(60,40,20,.11);--lcd:#c9d3ab;--lcdb:#b5c193;--ink:#1d2812;--dim:rgba(29,40,18,.3);--glow:none;--padf:#fff}
#dp-app.dark{--page:var(--tbg);--body:color-mix(in srgb,var(--tbg) 92%,#fff);--line:rgba(255,255,255,.08);--shadow:none;--soft:rgba(255,255,255,.06);--soft2:rgba(255,255,255,.1);--lcd:#0c1009;--lcdb:#1d2416;--ink:#c6ff45;--dim:rgba(198,255,69,.2);--glow:0 0 8px rgba(198,255,69,.45);--padf:#151515}
& .mut{color:color-mix(in srgb,var(--tx) 56%,transparent)}
& button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-height:0;min-width:0;font-size:inherit;line-height:1.1;white-space:nowrap;touch-action:manipulation;transition:transform .12s ease,background-color .2s,opacity .2s,color .2s}
& button:active{transform:scale(.96)}
& .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
& .top{display:flex;align-items:center;gap:10px;margin-bottom:10px}
& .logo{width:38px;height:38px;flex:0 0 38px;border-radius:12px;display:grid;grid-template-columns:1fr 1fr;gap:3px;padding:7px;background:#17130f}
& .logo i{border-radius:3px}
& .ttl{flex:1;min-width:0}
& .ttl b{display:block;font-size:20px;font-weight:850;letter-spacing:-.03em;line-height:1.1}
& .ttl span{font-size:12.5px}
& .ghost{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:44px;padding:0 14px;border-radius:14px;font-size:15px;font-weight:700;background:var(--body);border:1px solid var(--line);box-shadow:var(--shadow)}
/* LCD */
& .lcd{position:relative;border-radius:20px;padding:11px 14px 10px;margin-bottom:10px;background:var(--lcd);color:var(--ink);box-shadow:inset 0 0 0 1.5px var(--lcdb),inset 0 6px 14px rgba(0,0,0,.12);font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace;overflow:hidden}
#dp-app.light .lcd{box-shadow:inset 0 0 0 1.5px var(--lcdb),inset 0 4px 10px rgba(40,50,10,.18),0 1px 0 rgba(255,255,255,.7)}
& .lcd::after{content:"";position:absolute;inset:0;pointer-events:none;background:repeating-linear-gradient(0deg,transparent 0 2px,rgba(0,0,0,.035) 2px 3px)}
& .l1{display:flex;align-items:center;gap:8px;min-height:24px}
& .bn{flex:1;min-width:0;font-size:14px;font-weight:700;letter-spacing:.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:var(--glow);text-transform:uppercase}
& .exb{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 6px 0 8px;border-radius:7px;font-size:10.5px;font-weight:800;letter-spacing:.08em;color:var(--lcd);background:var(--ink);font-family:inherit}
& .exb{position:relative;z-index:2}
& .exb::before{content:"";position:absolute;inset:-11px -6px}
& .exb[hidden]{display:none}
& .kitn{font-size:10.5px;font-weight:700;letter-spacing:.1em;opacity:.7}
& .l2{display:flex;align-items:flex-end;gap:12px;margin:2px 0 6px}
& .bpm{font-size:40px;font-weight:700;line-height:1;letter-spacing:-.04em;text-shadow:var(--glow)}
& .bpm small{font-size:11px;letter-spacing:.1em;margin-left:3px;font-weight:700}
& .meta{display:flex;flex-direction:column;gap:2px;font-size:10.5px;font-weight:700;letter-spacing:.08em;padding-bottom:3px;white-space:nowrap}
& .scope{flex:1;min-width:0;height:44px;position:relative}
& .scope canvas{position:absolute;inset:0;width:100%!important;height:100%!important;display:block}
& .l3{display:flex;align-items:center;gap:10px}
& .leds{flex:1;display:grid;grid-template-columns:repeat(16,1fr);gap:3px}
& .leds i{height:6px;border-radius:2px;background:var(--dim)}
& .leds i.b{background:color-mix(in srgb,var(--ink) 45%,transparent)}
& .leds i.on{background:var(--ink);box-shadow:var(--glow)}
& .stt{font-size:10.5px;font-weight:800;letter-spacing:.1em;white-space:nowrap;min-width:72px;text-align:right}
/* transport */
& .tr{display:flex;gap:8px;margin-bottom:12px}
& .play{flex:1 1 auto;display:inline-flex;align-items:center;justify-content:center;gap:9px;min-height:54px;border-radius:17px;font-size:17px;font-weight:800;color:#fff;background:linear-gradient(140deg,var(--acc),var(--acc2));box-shadow:0 12px 26px -12px color-mix(in srgb,var(--acc) 85%,transparent)}
& .play.on{background:linear-gradient(140deg,#2b2520,#120f0c);box-shadow:none}
#dp-app.dark .play.on{background:color-mix(in srgb,var(--tbg) 78%,#fff)}
& .bpmg{display:flex;align-items:center;border-radius:17px;background:var(--body);border:1px solid var(--line);box-shadow:var(--shadow);padding:0 4px}
& .bpmg button{width:42px;height:46px;display:grid;place-items:center;border-radius:12px;touch-action:none}
& .bpmg div{min-width:44px;text-align:center;line-height:1}
& .bpmg b{display:block;font-size:19px;font-weight:850;letter-spacing:-.03em}
& .bpmg span{font-size:10px;font-weight:800;letter-spacing:.1em}
& .rec{width:54px;height:54px;flex:0 0 54px;border-radius:17px;display:grid;place-items:center;background:var(--body);border:1px solid var(--line);box-shadow:var(--shadow)}
& .rec i{width:18px;height:18px;border-radius:50%;background:color-mix(in srgb,#ef2b3c 40%,var(--soft2));transition:background-color .2s,box-shadow .2s}
& .rec.on i{background:#ef2b3c;box-shadow:0 0 0 5px rgba(239,43,60,.2)}
& .rec.on.live i{animation:dp-blink 1s steps(2,jump-none) infinite}
/* sequencer body */
& .card{background:var(--body);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:22px;padding:12px;margin-bottom:12px}
& .mx{display:flex;gap:6px}
& .mxl{display:grid;grid-template-rows:repeat(8,15px);row-gap:3px;width:38px;flex:0 0 38px}
& .mxl button{position:relative;z-index:1;height:15px;font-size:9.5px;font-weight:850;letter-spacing:.06em;text-align:left;color:var(--c);border-radius:4px;font-family:ui-monospace,"SF Mono",Menlo,monospace}
#dp-app.light .mxl button{color:color-mix(in srgb,var(--c) 64%,#141414)}
& .mxl button.m{opacity:.35;text-decoration:line-through}
& .mxg{position:relative;flex:1;min-width:0;display:grid;grid-template-columns:repeat(16,1fr);grid-template-rows:repeat(8,15px);gap:3px}
& .mxg i{position:relative;border-radius:4px;background:var(--soft);transition:background-color .15s}
& .mxg i.q{background:var(--soft2)}
& .mxg i.h{background:color-mix(in srgb,var(--c) 58%,transparent)}
& .mxg i.a{background:var(--c);box-shadow:inset 0 0 0 1.5px color-mix(in srgb,#fff 45%,transparent)}
& .mxg i.mm{opacity:.35}
& .ph{position:absolute;top:-3px;bottom:-3px;width:calc((100% - 45px) / 16);left:calc(var(--s) * ((100% - 45px) / 16 + 3px));border-radius:5px;box-shadow:0 0 0 1.5px var(--tx);opacity:0;pointer-events:none;transition:opacity .15s}
& .ph.on{opacity:.55}
& .rs{position:absolute;left:-46px;right:-5px;height:21px;top:calc(var(--r) * 18px - 3px);border-radius:7px;background:color-mix(in srgb,var(--c) 13%,transparent);pointer-events:none;transition:top .2s cubic-bezier(.2,.9,.3,1),background-color .2s}
& .sep{height:1px;background:var(--line);margin:12px -12px 10px}
#dp-app.light .sep{background:rgba(60,40,20,.08)}
& .eh{display:flex;align-items:center;gap:8px;margin-bottom:10px;min-height:36px}
& .en{display:flex;align-items:center;gap:8px;font-size:16px;font-weight:800;letter-spacing:-.01em;flex:0 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
& .en i{width:12px;height:12px;flex:0 0 12px;border-radius:4px;background:var(--c)}
& .ev{flex:1;min-width:60px;display:flex;align-items:center;gap:4px;color:color-mix(in srgb,var(--tx) 50%,transparent)}
& .chip{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:36px;padding:0 11px;border-radius:11px;font-size:13.5px;font-weight:700;background:var(--soft)}
& .chip.on{background:var(--tx);color:var(--body)}
& .chip.ic{width:36px;padding:0}
& .steps{display:grid;grid-template-columns:repeat(8,1fr);gap:6px}
& .st{position:relative;height:46px;border-radius:12px;background:var(--soft);display:flex;align-items:flex-end;justify-content:flex-start;padding:0 0 5px 7px;font-size:10.5px;font-weight:800;color:color-mix(in srgb,var(--tx) 38%,transparent);touch-action:manipulation;transition:background-color .14s,transform .12s}
& .st.q{background:var(--soft2);color:color-mix(in srgb,var(--tx) 62%,transparent)}
& .st.h{background:color-mix(in srgb,var(--c) 62%,var(--body));color:rgba(255,255,255,.92)}
& .st.a{background:var(--c);color:var(--on,#fff);box-shadow:inset 0 0 0 2px color-mix(in srgb,#fff 50%,transparent),0 6px 14px -6px var(--c)}
& .st.a::after{content:"";position:absolute;top:6px;right:6px;width:7px;height:7px;border-radius:50%;background:var(--on,#fff)}
#dp-app.light .st.h{color:color-mix(in srgb,var(--c) 38%,#101010)}
& .st.now{box-shadow:0 0 0 2px var(--tx)}
& .st.a.now{box-shadow:0 0 0 2px var(--tx),inset 0 0 0 2px color-mix(in srgb,#fff 50%,transparent)}
& .st.mm{opacity:.45}
& .st.pop{animation:dp-pop .24s cubic-bezier(.2,.9,.3,1.3)}
/* pads */
& .pads{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:10px;touch-action:none}
& .pad{position:relative;aspect-ratio:1/.9;border-radius:18px;overflow:hidden;display:flex;flex-direction:column;justify-content:flex-end;align-items:flex-start;padding:0 0 9px 10px;text-align:left;touch-action:none;
  background:color-mix(in srgb,var(--c) 15%,var(--padf));box-shadow:inset 0 -4px 0 color-mix(in srgb,var(--c) 40%,transparent),0 1px 2px rgba(0,0,0,.06);transition:transform .08s ease,box-shadow .2s}
#dp-app.dark .pad{background:color-mix(in srgb,var(--c) 13%,var(--padf));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--c) 26%,transparent),inset 0 -4px 0 color-mix(in srgb,var(--c) 35%,transparent)}
& .pad:active{transform:scale(.94)}
& .pad.sel{box-shadow:inset 0 0 0 2.5px var(--c),inset 0 -4px 0 color-mix(in srgb,var(--c) 40%,transparent)}
& .pad b{position:relative;font-size:clamp(12px,3.6vw,14px);white-space:nowrap;font-weight:850;letter-spacing:-.01em;color:color-mix(in srgb,var(--c) 70%,var(--tx))}
& .pad span{position:relative;font-size:10px;font-weight:800;letter-spacing:.08em;color:color-mix(in srgb,var(--c) 50%,var(--tx));opacity:.78;font-family:ui-monospace,"SF Mono",Menlo,monospace}
& .pad em{position:absolute;top:9px;right:9px;width:8px;height:8px;border-radius:50%;background:color-mix(in srgb,var(--c) 25%,transparent);transition:background-color .2s,box-shadow .2s}
& .pad em.on{background:var(--c);box-shadow:0 0 8px var(--c)}
& .pad.m{opacity:.45}
& .pad .gl{position:absolute;inset:0;background:radial-gradient(circle at 50% 60%,#fff 0,var(--c) 45%,var(--c) 100%);opacity:0;pointer-events:none}
& .hint{text-align:center;font-size:12.5px;margin:0 0 14px;min-height:16px}
/* mix */
& h2{margin:0 0 12px;font-size:15px;font-weight:800;letter-spacing:-.01em}
& .seg{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;padding:4px;border-radius:14px;background:var(--soft);margin-bottom:14px}
& .seg button{height:38px;border-radius:10px;font-size:14px;font-weight:750}
& .seg button.on{background:var(--body);box-shadow:0 1px 3px rgba(0,0,0,.12);color:var(--acc)}
#dp-app.dark .seg button.on{background:color-mix(in srgb,var(--body) 84%,#fff);color:#ff7a5c}
& .sl{display:flex;align-items:center;gap:10px;margin-bottom:8px;min-height:40px}
& .sl label{width:64px;flex:0 0 64px;font-size:14px;font-weight:700}
& .sl output{width:66px;flex:0 0 66px;white-space:nowrap;text-align:right;font-size:14px;font-weight:800}
& input[type=range]{flex:1;min-width:0;height:36px!important;min-height:0!important;margin:0;background:none;-webkit-appearance:none;appearance:none;accent-color:var(--acc);touch-action:pan-y}
& input[type=range]::-webkit-slider-runnable-track{height:6px;border-radius:3px;background:linear-gradient(90deg,var(--acc) var(--p,50%),var(--soft2) var(--p,50%))}
& input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:24px;height:24px;margin-top:-9px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.3),0 0 0 1px rgba(0,0,0,.05)}
& .ev input[type=range]{height:32px!important}
& .ev input[type=range]::-webkit-slider-runnable-track{background:linear-gradient(90deg,var(--c) var(--p,50%),var(--soft2) var(--p,50%))}
& .ev input[type=range]::-webkit-slider-thumb{width:20px;height:20px;margin-top:-7px}
& .acts{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px}
& .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:0 14px;border-radius:15px;font-size:15px;font-weight:750;background:var(--soft)}
& .btn.pri{color:#fff;background:linear-gradient(140deg,var(--acc),var(--acc2))}
& .btn.wide{grid-column:1/-1}
& .tapb.flash{background:color-mix(in srgb,var(--acc) 22%,transparent)}
& .note{font-size:12.5px;line-height:1.45;margin:4px 2px 0;text-align:center}
/* sheet */
& .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end;visibility:hidden}
& .layer.open{visibility:visible}
& .scrim{position:absolute;inset:0;background:rgba(10,6,2,.45);opacity:0;transition:opacity .28s}
& .layer.open .scrim{opacity:1}
& .sheet{position:relative;width:100%;max-height:88%!important;display:flex;flex-direction:column;background:var(--body);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -12px 40px rgba(0,0,0,.25);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1)}
#dp-app.dark .sheet{background:color-mix(in srgb,var(--tbg) 86%,#fff)}
& .layer.open .sheet{transform:translateY(0)}
& .sheet.drag{transition:none}
& .grab{display:flex;justify-content:center;padding:8px 0 6px;touch-action:none;cursor:grab}
& .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
& .sh{display:flex;align-items:center;gap:10px;padding:0 16px 10px;touch-action:none}
& .sh b{flex:1;font-size:21px;font-weight:850;letter-spacing:-.02em}
& .sh .chip.ic{width:40px;height:40px;border-radius:50%}
& .sheet .seg{grid-template-columns:1fr 1fr;margin:0 16px 10px}
& .sb{overflow:auto;overscroll-behavior:contain;padding:2px 16px max(18px,env(safe-area-inset-bottom));min-height:200px}
& .row{display:flex;align-items:center;gap:12px;width:100%;min-height:64px;padding:8px;border-radius:16px;text-align:left;animation:dp-in .35s ease both;animation-delay:calc(var(--i) * 35ms)}
& .row:active{background:var(--soft)}
& .row.cur{background:color-mix(in srgb,var(--acc) 10%,transparent)}
& .pv{flex:0 0 auto;border-radius:9px;background:var(--soft);display:block}
& .ri{flex:1;min-width:0}
& .ri b{display:block;font-size:15.5px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
& .ri span{display:block;font-size:12.5px;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
& .rx{flex:0 0 auto;display:flex;align-items:center;gap:6px}
& .rx .chip.del{color:#e5484d}
& .rx .chip.del.arm{background:#e5484d;color:#fff}
& .savebar{display:flex;gap:8px;margin:2px 0 10px}
& .savebar input{flex:1;min-width:0;height:48px;min-height:48px;border-radius:14px;border:1px solid var(--line);background:var(--soft);color:inherit;padding:0 14px;font:inherit;font-size:16px!important;outline:none;-webkit-user-select:text;user-select:text}
#dp-app.light .savebar input{border-color:rgba(60,40,20,.12)}
& .savebar input:focus{border-color:var(--acc)}
& .empty{text-align:center;padding:26px 10px 10px}
& .empty b{display:block;font-size:16px;margin-bottom:4px}
& .empty p{margin:0;font-size:14px;line-height:1.45}
/* toast, states */
& .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;gap:10px;min-height:48px;padding:6px 6px 6px 16px;border-radius:16px;background:#1d1915;color:#fff;font-size:14.5px;font-weight:650;box-shadow:0 14px 34px -10px rgba(0,0,0,.45);transform:translateY(140%);opacity:0;transition:transform .3s cubic-bezier(.2,.9,.3,1),opacity .2s;pointer-events:none}
#dp-app.dark .toast{background:#f2eee8;color:#1a1612}
& .toast.on{transform:none;opacity:1;pointer-events:auto}
& .toast span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
& .toast button{height:36px;padding:0 12px;border-radius:11px;font-weight:800;color:var(--acc);font-size:14.5px}
& .sk{border-radius:20px;background:linear-gradient(90deg,var(--soft),var(--soft2),var(--soft));background-size:200% 100%;animation:dp-sh 1.3s linear infinite;margin-bottom:12px}
& .err{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px;gap:10px}
& .err b{font-size:19px}
& .err p{margin:0 0 6px;font-size:14.5px;line-height:1.45;max-width:300px!important}
& .err .btn{min-width:220px}
@keyframes dp-pop{0%{transform:scale(.86)}100%{transform:scale(1)}}
@keyframes dp-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes dp-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes dp-blink{50%{opacity:.25}}
@media (prefers-reduced-motion:reduce){#dp-app *{animation:none!important;transition:none!important}}
`.replaceAll('&', '#root.dp')
  root.appendChild(style)

  const app = document.createElement('div')
  app.id = 'dp-app'
  root.appendChild(app)
  function applyTheme() {
    const t = ctx.theme || {}
    const c = t.colors || {}
    const dark = !!t.dark
    app.classList.toggle('dark', dark)
    app.classList.toggle('light', !dark)
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#ededed' : '#1a1612'))
  }
  applyTheme()

  // ── Paint first: skeleton (or the mirrored draft) before any await ──────
  function skeleton() {
    app.innerHTML = `<div class="scroll" aria-busy="true">
      <div class="top"><div class="logo">${TRACKS.slice(0, 4).map((t) => `<i style="background:${t.c}"></i>`).join('')}</div><div class="ttl"><b>Drum Pad</b><span class="mut">Warming up the machine…</span></div></div>
      <div class="sk" style="height:104px"></div><div class="sk" style="height:54px"></div>
      <div class="sk" style="height:300px"></div><div class="sk" style="height:170px"></div></div>`
  }

  // ── Audio engine ─────────────────────────────────────────────────────────
  let actx = null, masterG = null, shaper = null, lowpass = null, analyser = null, noise = null, scopeBuf = null
  let trackG = []
  let openChoke = null
  function ensureAudio() {
    if (!actx) {
      const AC = window.AudioContext || window.webkitAudioContext
      if (!AC) { toast('Audio is not available here'); return null }
      try { actx = new AC({ latencyHint: 'interactive' }) } catch { try { actx = new AC() } catch { toast('Audio is not available here'); return null } }
      masterG = actx.createGain()
      shaper = actx.createWaveShaper()
      lowpass = actx.createBiquadFilter(); lowpass.type = 'lowpass'; lowpass.Q.value = 0.5
      const comp = actx.createDynamicsCompressor()
      comp.threshold.value = -10; comp.knee.value = 8; comp.ratio.value = 4; comp.attack.value = 0.003; comp.release.value = 0.12
      analyser = actx.createAnalyser(); analyser.fftSize = 1024; scopeBuf = new Uint8Array(analyser.fftSize)
      masterG.connect(shaper); shaper.connect(lowpass); lowpass.connect(comp); comp.connect(analyser); analyser.connect(actx.destination)
      trackG = TRACKS.map(() => { const g = actx.createGain(); g.connect(masterG); return g })
      const len = Math.floor(actx.sampleRate * 1.2)
      noise = actx.createBuffer(1, len, actx.sampleRate)
      const ch = noise.getChannelData(0)
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1
      applyMix()
      // iOS unlock: a one-sample silent buffer started inside the gesture
      try { const b = actx.createBuffer(1, 1, actx.sampleRate); const s = actx.createBufferSource(); s.buffer = b; s.connect(actx.destination); s.start(0) } catch {}
    }
    if (actx.state !== 'running') actx.resume().catch(() => {})
    return actx
  }
  function driveCurve(a) {
    if (a <= 0) return null
    const k = a * 40, n = 1024, c = new Float32Array(n)
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = ((1 + k) * x) / (1 + k * Math.abs(x)) }
    return c
  }
  function applyMix() {
    if (!actx || !D) return
    const k = KITS[D.kit]
    const t = actx.currentTime
    masterG.gain.setTargetAtTime(D.master * (k.drive > 0.4 ? 0.8 : 1), t, 0.02)
    shaper.curve = driveCurve(k.drive)
    lowpass.frequency.setTargetAtTime(k.lp, t, 0.02)
    trackG.forEach((g, i) => g.gain.setTargetAtTime(D.mute[i] ? 0 : D.vol[i], t, 0.015))
  }
  const env = (g, t, peak, dur) => { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + dur) }
  function gainTo(out) { const g = actx.createGain(); g.connect(out); return g }
  function osc(type, f, t, dur, dest) { const o = actx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t); o.connect(dest); o.start(t); o.stop(t + dur + 0.05); return o }
  function noiseSrc(t, dur, dest) { const s = actx.createBufferSource(); s.buffer = noise; s.connect(dest); s.start(t, Math.random() * 0.6); s.stop(t + dur + 0.05); return s }
  function filt(type, f, q, dest) { const b = actx.createBiquadFilter(); b.type = type; b.frequency.value = f; if (q != null) b.Q.value = q; b.connect(dest); return b }
  function metal(t, dur, vel, out) {
    const g = gainTo(out); env(g, t, 0.32 * vel, dur)
    const hp = filt('highpass', 7200, 0.7, g), bp = filt('bandpass', 10000, 0.8, hp)
    const tu = KITS[D.kit].tune
    for (const r of [2, 3, 4.16, 5.43, 6.79, 8.21]) osc('square', 40 * r * tu, t, dur, bp)
    return g
  }
  function choke(t) { if (openChoke && openChoke.until > t) { try { openChoke.g.gain.cancelScheduledValues(t); openChoke.g.gain.setTargetAtTime(0.0001, t, 0.008) } catch {} openChoke = null } }
  const VOICES = [
    (t, v, out, k) => { // kick
      const g = gainTo(out), d = 0.55 * k.decay
      env(g, t, 1.0 * v, d)
      const o = osc('sine', 165 * k.tune, t, d, g); o.frequency.exponentialRampToValueAtTime(43 * k.tune, t + 0.12 * k.decay)
      const cg = gainTo(out); env(cg, t, 0.35 * v, 0.014); noiseSrc(t, 0.02, filt('highpass', 1800, 0.7, cg))
    },
    (t, v, out, k) => { // snare
      const ng = gainTo(out), d = 0.2 * k.decay
      env(ng, t, 0.62 * v, d); noiseSrc(t, d, filt('highpass', 1100, 0.7, ng))
      const tg = gainTo(out); env(tg, t, 0.5 * v, 0.11 * k.decay)
      const o = osc('triangle', 195 * k.tune, t, 0.12, tg); o.frequency.exponentialRampToValueAtTime(150 * k.tune, t + 0.1)
    },
    (t, v, out, k) => { // clap
      const g = gainTo(out), bp = filt('bandpass', 1150 * k.tune, 0.9, g)
      g.gain.setValueAtTime(0.0001, t)
      for (let i = 0; i < 3; i++) { const s = t + i * 0.011; g.gain.setValueAtTime(0.75 * v, s); g.gain.exponentialRampToValueAtTime(0.08 * v, s + 0.009) }
      const s = t + 0.033; g.gain.setValueAtTime(0.7 * v, s); g.gain.exponentialRampToValueAtTime(0.0001, s + 0.17 * k.decay)
      noiseSrc(t, 0.25 * k.decay, bp)
    },
    (t, v, out, k) => { choke(t); metal(t, 0.055 * k.decay, v, out) }, // closed hat
    (t, v, out, k) => { choke(t); const d = 0.42 * k.decay; openChoke = { g: metal(t, d, v * 0.9, out), until: t + d } }, // open hat
    (t, v, out, k) => { // tom
      const g = gainTo(out), d = 0.42 * k.decay
      env(g, t, 0.85 * v, d)
      const o = osc('sine', 150 * k.tune, t, d, g); o.frequency.exponentialRampToValueAtTime(92 * k.tune, t + 0.22 * k.decay)
      const ng = gainTo(out); env(ng, t, 0.08 * v, 0.03); noiseSrc(t, 0.04, filt('lowpass', 2500, 0.7, ng))
    },
    (t, v, out, k) => { // rim
      const g = gainTo(out); env(g, t, 0.5 * v, 0.035)
      osc('triangle', 1700 * k.tune, t, 0.04, g)
      const ng = gainTo(out); env(ng, t, 0.3 * v, 0.022); noiseSrc(t, 0.03, filt('bandpass', 3200, 1.2, ng))
    },
    (t, v, out, k) => { // cowbell
      const g = gainTo(out), bp = filt('bandpass', 2640 * k.tune, 1.1, g), d = 0.32 * k.decay
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.55 * v, t + 0.002)
      g.gain.exponentialRampToValueAtTime(0.16 * v, t + 0.035); g.gain.exponentialRampToValueAtTime(0.0001, t + d)
      osc('square', 540 * k.tune, t, d, bp); osc('square', 800 * k.tune, t, d, bp)
    }
  ]
  function voice(i, t, v) { try { VOICES[i](t, v, trackG[i], KITS[D.kit]) } catch {} }

  // ── Sequencer (lookahead scheduling on the audio clock, driven by the one rAF loop) ──
  let playing = false, rec = false, absStep = 0, nextTime = 0, playStep = -1
  const LOOK = 0.14
  let vis = [] // { t, step } | { t, i }
  const skip = new Set()
  let scopeUntil = 0
  const stepDur = () => 60 / D.bpm / 4
  function schedule() {
    const now = actx.currentTime
    if (nextTime < now - 0.25) nextTime = now + 0.04 // recovered from a stall: resync, don't burst
    while (nextTime < now + LOOK) {
      const s = absStep % 16, sd = stepDur()
      const t = nextTime + (s % 2 ? sd * D.swing / 100 : 0)
      for (let i = 0; i < N; i++) {
        const v = D.steps[i][s]
        if (!v) continue
        const key = absStep * 16 + i
        if (skip.has(key)) { skip.delete(key); continue }
        if (D.mute[i]) continue
        voice(i, t, v === 2 ? 1 : 0.72)
        vis.push({ t, i })
      }
      vis.push({ t, step: s })
      nextTime += sd; absStep++
    }
    scopeUntil = now + 0.6
  }
  function startPlay() {
    if (!ensureAudio()) return
    playing = true; absStep = 0; skip.clear(); vis = []
    nextTime = actx.currentTime + 0.06
    paintTransport(); kick()
  }
  function stopPlay() {
    playing = false; vis = vis.filter((e) => e.i != null); skip.clear()
    setPlayhead(-1); paintTransport()
  }

  // ── The single rAF loop: scheduler + scheduled visuals + scope; idle when silent ──
  let raf = 0
  function loop() {
    const now = actx ? actx.currentTime : 0
    if (playing && actx) schedule()
    while (vis.length && vis[0].t <= now + 0.008) {
      const e = vis.shift()
      if (e.step != null) { if (playing) setPlayhead(e.step) } else flashPad(e.i)
    }
    drawScope(now < scopeUntil)
    raf = (playing || vis.length || now < scopeUntil) && !ctx.paused && !document.hidden ? requestAnimationFrame(loop) : 0
  }
  function kick() { if (!raf && !ctx.paused && !document.hidden) raf = requestAnimationFrame(loop) }

  // ── Pads ─────────────────────────────────────────────────────────────────
  function hit(i, { select = true } = {}) {
    if (!D) return
    const a = ensureAudio()
    if (select && sel !== i) selectLane(i)
    if (!a) return
    const now = a.currentTime
    voice(i, now + 0.002, 0.9)
    flashPad(i)
    scopeUntil = now + 0.6
    if (navigator.vibrate) try { navigator.vibrate(6) } catch {}
    if (rec && playing) {
      const sd = stepDur()
      const lat = Math.min(0.25, (a.outputLatency || 0) + (a.baseLatency || 0))
      // nearest step to the tap, on the swung grid (odd 16ths are pushed late by the swing)
      const t0 = now - lat
      const tAt = (n) => nextTime + (n - absStep) * sd + (Math.abs(n) % 2 ? (sd * D.swing) / 100 : 0)
      let nr = Math.floor(absStep - (nextTime - t0) / sd)
      for (const c of [nr + 1, nr - 1]) if (Math.abs(tAt(c) - t0) < Math.abs(tAt(nr) - t0)) nr = c
      const s = ((nr % 16) + 16) % 16
      if (nr >= absStep) skip.add(nr * 16 + i)
      if (!D.steps[i][s]) { D.steps[i][s] = 1; edited(); paintCell(i, s, true) }
    }
    kick()
  }
  function flashPad(i) {
    const p = R.pads?.[i]
    if (!p) return
    if (reduced) return
    try {
      p.querySelector('.gl').animate([{ opacity: 0.92 }, { opacity: 0 }], { duration: 300, easing: 'cubic-bezier(.2,.7,.3,1)' })
      p.animate([{ transform: 'scale(.95)' }, { transform: 'scale(1)' }], { duration: 160, easing: 'ease-out' })
    } catch {}
  }

  // ── Persistence ──────────────────────────────────────────────────────────
  let saveT = 0
  function edited({ keepExample = false } = {}) {
    if (!keepExample && D.example) { D.example = null; paintLcd() }
    queueSave()
  }
  function queueSave() {
    cancel(saveT)
    saveT = later(flushSave, 650)
  }
  function flushSave() {
    cancel(saveT); saveT = 0
    if (!D) return
    const s = serialize(D)
    try { ctx.setState({ d: s }) } catch {}
    if (!canWrite) return
    Promise.resolve().then(() => ctx.store.put('draft', s)).catch(() => toast('Couldn’t save — your beat is kept on this screen'))
  }

  // ── Toast with optional Undo ─────────────────────────────────────────────
  let toastT = 0, undoFn = null
  function toast(msg, undo) {
    if (!R.toast) return
    undoFn = undo || null
    R.toast.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button data-act="undo">Undo</button>' : ''}`
    R.toast.classList.add('on')
    cancel(toastT); toastT = later(() => { R.toast.classList.remove('on'); undoFn = null }, undo ? 4500 : 2400)
  }
  const snapshot = () => JSON.parse(JSON.stringify(D))
  function restore(snap) { D = snap; applyMix(); paintAll(); queueSave() }

  // ── App shell ────────────────────────────────────────────────────────────
  const R = {}
  function build() {
    app.innerHTML = `<div class="scroll" data-r="scroll">
  <div class="top">
    <div class="logo" aria-hidden="true">${TRACKS.slice(0, 4).map((t) => `<i style="background:${t.c}"></i>`).join('')}</div>
    <div class="ttl"><b>Drum Pad</b><span class="mut">8 pads · 16 steps</span></div>
    <button class="ghost" data-act="lib" aria-label="Open beats library">${svg(IC.lib, 18)}Beats</button>
  </div>
  <div class="lcd" data-act="lib-lcd">
    <div class="l1"><div class="bn" data-r="bn"></div><button class="exb" data-act="ex-clear" data-r="exb" aria-label="Remove the example beat">EXAMPLE ${svg(IC.x, 11, 3)}</button><div class="kitn" data-r="kitn"></div></div>
    <div class="l2"><div class="bpm" data-r="lbpm"></div><div class="meta"><span data-r="lsw"></span><span data-r="lhits"></span></div><div class="scope"><canvas data-r="scope"></canvas></div></div>
    <div class="l3"><div class="leds" data-r="leds">${Array.from({ length: 16 }, (_, s) => `<i class="${s % 4 ? '' : 'b'}"></i>`).join('')}</div><div class="stt" data-r="stt"></div></div>
  </div>
  <div class="tr">
    <button class="play" data-act="play" data-r="play"></button>
    <div class="bpmg"><button data-hold="-1" aria-label="Slower">${svg(IC.minus, 18, 2.6)}</button><div><b data-r="tbpm"></b><span class="mut">BPM</span></div><button data-hold="1" aria-label="Faster">${svg(IC.plus, 18, 2.6)}</button></div>
    <button class="rec" data-act="rec" data-r="rec" aria-label="Record from the pads"><i></i></button>
  </div>
  <div class="card">
    <div class="mx">
      <div class="mxl" data-r="mxl">${TRACKS.map((t, i) => `<button data-sel="${i}" style="--c:${t.c}">${t.short}</button>`).join('')}</div>
      <div class="mxg" data-r="mxg"><div class="rs" data-r="rs"></div>${TRACKS.map((t, i) => Array.from({ length: 16 }, (_, s) => `<i data-sel="${i}" style="--c:${t.c}" class="${s % 4 ? '' : 'q'}"></i>`).join('')).join('')}<div class="ph" data-r="ph"></div></div>
    </div>
    <div class="sep"></div>
    <div class="eh" data-r="eh">
      <div class="en" data-r="en"></div>
      <div class="ev">${svg(IC.vol, 16)}<input type="range" min="0" max="100" step="1" data-in="vol" aria-label="Lane volume"></div>
      <button class="chip ic" data-act="mute" data-r="mute" aria-label="Mute lane">${svg(IC.mute, 17)}</button>
      <button class="chip ic" data-act="clear-lane" aria-label="Clear lane">${svg(IC.erase, 17)}</button>
    </div>
    <div class="steps" data-r="steps">${Array.from({ length: 16 }, (_, s) => `<button class="st${s % 4 ? '' : ' q'}" data-step="${s}" aria-label="Step ${s + 1}">${s + 1}</button>`).join('')}</div>
  </div>
  <div class="pads" data-r="pads">${TRACKS.map((t, i) => `<button class="pad" data-pad="${i}" style="--c:${t.c}" aria-label="${t.name}"><div class="gl"></div><em></em><b>${t.name}</b><span></span></button>`).join('')}</div>
  <p class="hint mut" data-r="hint"></p>
  <div class="card">
    <h2>Sound</h2>
    <div class="seg" data-r="kits">${Object.entries(KITS).map(([id, k]) => `<button data-kit="${id}">${k.name}</button>`).join('')}</div>
    <div class="sl"><label>Tempo</label><input type="range" min="60" max="200" step="1" data-in="bpm" aria-label="Tempo"><output data-r="obpm"></output></div>
    <div class="sl"><label>Swing</label><input type="range" min="0" max="50" step="1" data-in="swing" aria-label="Swing"><output data-r="osw"></output></div>
    <div class="sl"><label>Volume</label><input type="range" min="0" max="100" step="1" data-in="master" aria-label="Master volume"><output data-r="omas"></output></div>
    <div class="acts">
      <button class="btn tapb" data-act="tap" data-r="tapb">${svg(IC.tap, 19)}Tap tempo</button>
      <button class="btn" data-act="surprise">${svg(IC.dice, 19)}Surprise me</button>
      <button class="btn" data-act="clear-all">${svg(IC.trash, 18)}Clear all</button>
      <button class="btn pri" data-act="save-open">${svg(IC.save, 18)}Save beat</button>
    </div>
  </div>
  <p class="note mut">Sound is made live on your phone — no samples, nothing to download. No sound on iPhone? Turn off silent mode.</p>
</div>
<div class="layer" data-r="layer" aria-hidden="true">
  <div class="scrim" data-act="close"></div>
  <div class="sheet" role="dialog" aria-label="Beats" data-r="sheet">
    <div class="grab" data-r="grab"><span></span></div>
    <div class="sh"><b>Beats</b><button class="chip ic" data-act="close" aria-label="Close">${svg(IC.x, 18)}</button></div>
    <div class="seg" data-r="tabs"><button data-tab="grooves">Grooves</button><button data-tab="mine">My beats</button></div>
    <div class="sb" data-r="sb"></div>
  </div>
</div>
<div class="toast" data-r="toast" role="status"></div>`
    app.querySelectorAll('[data-r]').forEach((el) => { R[el.dataset.r] = el })
    R.pads = [...R.pads.querySelectorAll('.pad')]
    R.steps = [...R.steps.querySelectorAll('.st')]
    R.cells = [...R.mxg.querySelectorAll('i[data-sel]')]
    R.labels = [...R.mxl.querySelectorAll('button')]
    R.leds = [...R.leds.querySelectorAll('i')]
    R.inputs = Object.fromEntries([...app.querySelectorAll('[data-in]')].map((el) => [el.dataset.in, el]))
    R.cv = R.scope
    R.g2 = R.cv.getContext('2d')
    wire()
    sizeScope()
  }

  // ── Painting (incremental: one cell, one lane, or everything) ─────────────
  const setP = (el) => { const p = ((+el.value - +el.min) / (+el.max - +el.min)) * 100; el.style.setProperty('--p', p + '%') }
  function paintLcd() {
    if (!R.bn) return
    R.bn.textContent = D.name
    R.exb.hidden = !D.example
    R.kitn.textContent = KITS[D.kit].name.toUpperCase() + ' KIT'
    R.lbpm.innerHTML = `${D.bpm}<small>BPM</small>`
    R.lsw.textContent = `SWING ${String(D.swing).padStart(2, '0')}%`
    R.lhits.textContent = `${String(hits(D)).padStart(3, '0')} HITS`
    paintStatus()
  }
  function paintStatus() {
    if (!R.stt) return
    R.stt.textContent = playing ? (rec ? '● REC ' : '▶ ') + String(Math.max(playStep, 0) + 1).padStart(2, '0') + '/16' : rec ? '● ARMED' : '■ STOP'
  }
  function paintTransport() {
    R.play.classList.toggle('on', playing)
    R.play.innerHTML = playing ? `${svg(IC.stop, 18)}Stop` : `${svg(IC.play, 18)}Play`
    R.play.setAttribute('aria-label', playing ? 'Stop' : 'Play')
    R.tbpm.textContent = D.bpm
    R.rec.classList.toggle('on', rec)
    R.rec.classList.toggle('live', rec && playing)
    R.rec.setAttribute('aria-pressed', String(rec))
    R.hint.textContent = rec ? (playing ? 'Recording — tap the pads in time, they land on the grid' : 'Rec armed — press Play, then tap the pads') : 'Tap a pad to play it · hold a step for an accent'
    paintStatus()
  }
  function cellClass(i, s) {
    const v = D.steps[i][s]
    return (s % 4 ? '' : 'q') + (v === 2 ? ' a' : v === 1 ? ' h' : '') + (D.mute[i] ? ' mm' : '')
  }
  function paintCell(i, s, pop) {
    R.cells[i * 16 + s].className = cellClass(i, s)
    if (i === sel) paintStep(s, pop)
    paintPadLed(i)
    R.lhits.textContent = `${String(hits(D)).padStart(3, '0')} HITS`
  }
  function paintStep(s, pop) {
    const v = D.steps[sel][s], el = R.steps[s]
    el.className = 'st' + (s % 4 ? '' : ' q') + (v === 2 ? ' a' : v === 1 ? ' h' : '') + (s === playStep ? ' now' : '') + (D.mute[sel] ? ' mm' : '')
    if (pop && !reduced) { void el.offsetWidth; el.classList.add('pop') }
  }
  function paintPadLed(i) {
    const n = D.steps[i].filter(Boolean).length
    R.pads[i].querySelector('em').classList.toggle('on', n > 0)
    R.pads[i].querySelector('span').textContent = D.mute[i] ? 'MUTED' : n ? `${n} HIT${n > 1 ? 'S' : ''}` : 'EMPTY'
    R.pads[i].classList.toggle('m', D.mute[i])
  }
  function paintLane() {
    const t = TRACKS[sel]
    R.eh.style.setProperty('--c', t.c)
    R.steps.forEach((el) => { el.style.setProperty('--c', t.c); el.style.setProperty('--on', t.on) })
    R.en.innerHTML = `<i></i>${esc(t.name)}`
    R.inputs.vol.value = Math.round(D.vol[sel] * 100); setP(R.inputs.vol)
    R.mute.classList.toggle('on', D.mute[sel])
    R.mute.setAttribute('aria-pressed', String(D.mute[sel]))
    R.rs.style.setProperty('--r', sel); R.rs.style.setProperty('--c', t.c)
    R.pads.forEach((p, i) => p.classList.toggle('sel', i === sel))
    R.labels.forEach((b, i) => b.classList.toggle('m', D.mute[i]))
    for (let s = 0; s < 16; s++) paintStep(s)
  }
  function paintMix() {
    R.kits.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.kit === D.kit))
    R.inputs.bpm.value = D.bpm; R.obpm.textContent = D.bpm + ' bpm'
    R.inputs.swing.value = D.swing; R.osw.textContent = D.swing + '%'
    R.inputs.master.value = Math.round(D.master * 100); R.omas.textContent = Math.round(D.master * 100) + '%'
    for (const k of ['bpm', 'swing', 'master']) setP(R.inputs[k])
  }
  function paintAll() {
    for (let i = 0; i < N; i++) { for (let s = 0; s < 16; s++) R.cells[i * 16 + s].className = cellClass(i, s); paintPadLed(i) }
    paintLane(); paintLcd(); paintTransport(); paintMix()
    if (R.layer.classList.contains('open')) paintSheet()
  }
  function setPlayhead(s) {
    const prev = playStep
    playStep = s
    if (prev >= 0) { paintStep(prev); R.leds[prev].classList.remove('on') }
    if (s >= 0) { paintStep(s); R.leds[s].classList.add('on'); R.ph.style.setProperty('--s', s) }
    R.ph.classList.toggle('on', s >= 0)
    paintStatus()
  }
  function selectLane(i) {
    sel = i
    paintLane()
    try { ctx.setState({ sel }) } catch {}
  }

  // ── Scope on the LCD ─────────────────────────────────────────────────────
  let scopeW = 0, scopeH = 0, scopeLive = true
  function sizeScope() {
    const r = R.cv.getBoundingClientRect()
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    scopeW = Math.max(1, Math.round(r.width)); scopeH = Math.max(1, Math.round(r.height))
    R.cv.width = Math.round(scopeW * dpr); R.cv.height = Math.round(scopeH * dpr)
    R.g2.setTransform(dpr, 0, 0, dpr, 0, 0)
    scopeLive = true
    drawScope(false)
  }
  function drawScope(active) {
    const g = R.g2
    if (!g || !scopeW) return
    if (!active && !scopeLive) return // already drew the resting line
    const ink = app.classList.contains('dark') ? '#c6ff45' : '#1d2812'
    g.clearRect(0, 0, scopeW, scopeH)
    g.fillStyle = ink; g.globalAlpha = 0.22
    for (let x = 4; x < scopeW; x += 8) for (let y = 4; y < scopeH; y += 10) g.fillRect(x, y, 1, 1)
    g.globalAlpha = 1
    g.strokeStyle = ink; g.lineWidth = 1.6; g.lineJoin = 'round'
    if (app.classList.contains('dark')) { g.shadowColor = ink; g.shadowBlur = 6 } else g.shadowBlur = 0
    g.beginPath()
    if (active && analyser) {
      analyser.getByteTimeDomainData(scopeBuf)
      const n = 256, stepI = Math.floor(scopeBuf.length / n)
      for (let k = 0; k < n; k++) {
        const v = (scopeBuf[k * stepI] - 128) / 128
        const x = (k / (n - 1)) * scopeW, y = scopeH / 2 - v * (scopeH / 2 - 3) * 1.4
        k ? g.lineTo(x, clamp(y, 1, scopeH - 1)) : g.moveTo(x, y)
      }
    } else {
      // resting state: a soft sine "standby" trace, no animation
      for (let x = 0; x <= scopeW; x += 2) { const y = scopeH / 2 + Math.sin(x / 7) * 2 * Math.sin((x / scopeW) * Math.PI); x ? g.lineTo(x, y) : g.moveTo(x, y) }
    }
    g.stroke(); g.shadowBlur = 0
    scopeLive = !!active
  }

  // ── Library sheet (example grooves + saved beats) ───────────────────────
  let mine = null, mineErr = null, delArm = null
  function previewSVG(steps, w = 88, h = 46) {
    const px = 5, py = 5, cw = (w - px * 2) / 16, ch = (h - py * 2) / 8
    let r = ''
    for (let i = 0; i < N; i++) for (let s = 0; s < 16; s++) {
      const v = steps[i][s]
      r += `<rect x="${(px + s * cw + 0.5).toFixed(1)}" y="${(py + i * ch + 0.5).toFixed(1)}" width="${(cw - 1).toFixed(1)}" height="${(ch - 1).toFixed(1)}" rx="1" fill="${v ? TRACKS[i].c : 'currentColor'}" opacity="${v === 2 ? 1 : v ? 0.7 : 0.07}"/>`
    }
    return `<svg class="pv" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">${r}</svg>`
  }
  async function loadMine() {
    mineErr = null
    try {
      const list = await ctx.store.list()
      mine = (list || []).filter((e) => typeof e?.key === 'string' && e.key.startsWith('beat:') && e.value).map((e) => ({ key: e.key, at: +e.value.at || +e.updatedAt || 0, d: normalize(e.value) })).filter((e) => e.d).sort((a, b) => b.at - a.at)
    } catch (e) { mine = null; mineErr = e?.message || 'Storage is unreachable' }
    if (alive && tab === 'mine') paintSheet()
  }
  function paintSheet() {
    R.tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab))
    if (tab === 'grooves') {
      R.sb.innerHTML = GROOVES.map((g, i) => `<button class="row${D.example === g.id ? ' cur' : ''}" data-groove="${g.id}" style="--i:${i}">${previewSVG(toSteps(g.rows))}<div class="ri"><b>${esc(g.name)}</b><span class="mut">${g.bpm} BPM · ${KITS[g.kit].name}${g.swing ? ` · swing ${g.swing}%` : ''}</span><span class="mut">${esc(g.note)}</span></div></button>`).join('')
      return
    }
    const bar = `<div class="savebar"><input data-r="nm" type="text" inputmode="text" enterkeyhint="done" maxlength="40" autocomplete="off" aria-label="Beat name" value="${esc(defaultName())}"><button class="btn pri" data-act="save">${svg(IC.save, 18)}Save</button></div>`
    if (mineErr) { R.sb.innerHTML = bar + `<div class="empty"><b>Couldn’t load your beats</b><p class="mut">${esc(mineErr)}</p><button class="btn" style="margin-top:12px" data-act="retry-mine">Retry</button></div>`; R.nm = R.sb.querySelector('[data-r=nm]'); return }
    if (!mine) { R.sb.innerHTML = bar + '<div class="sk" style="height:64px"></div><div class="sk" style="height:64px"></div>'; R.nm = R.sb.querySelector('[data-r=nm]'); return }
    R.sb.innerHTML = bar + (mine.length ? mine.map((b, i) => `<div class="row" style="--i:${i}"><button class="ri" data-load="${esc(b.key)}" style="display:flex;align-items:center;gap:12px;text-align:left">${previewSVG(b.d.steps)}<div style="min-width:0"><b>${esc(b.d.name)}</b><span class="mut">${b.d.bpm} BPM · ${KITS[b.d.kit].name}${b.at ? ' · ' + DATE.format(b.at) : ''}</span></div></button><div class="rx"><button class="chip del${delArm === b.key ? ' arm' : ''}" data-del="${esc(b.key)}" aria-label="Delete ${esc(b.d.name)}">${delArm === b.key ? 'Delete?' : svg(IC.trash, 17)}</button></div></div>`).join('')
      : `<div class="empty"><b>No saved beats yet</b><p class="mut">Name the beat you’re on and tap Save. It’ll wait here, ready to load.</p></div>`)
    R.nm = R.sb.querySelector('[data-r=nm]')
  }
  function defaultName() {
    const base = D.name && D.name !== 'Untitled beat' ? D.name : 'My beat'
    const taken = new Set((mine || []).map((b) => b.d.name))
    if (!taken.has(base)) return base
    let n = 2; while (taken.has(`${base} ${n}`)) n++
    return `${base} ${n}`
  }
  function openSheet(t) {
    if (t) tab = t
    delArm = null
    paintSheet()
    R.layer.classList.add('open'); R.layer.setAttribute('aria-hidden', 'false')
    if (tab === 'mine' && !mine) loadMine()
    try { ctx.setState({ tab }) } catch {}
  }
  function closeSheet() {
    R.layer.classList.remove('open'); R.layer.setAttribute('aria-hidden', 'true')
    R.sheet.style.transform = ''
    document.activeElement?.blur?.()
  }
  function loadBeat(d, label) {
    const prev = snapshot()
    D = d; applyMix(); paintAll(); queueSave(); closeSheet()
    toast(`Loaded ${label}`, () => restore(prev))
  }
  async function saveBeat() {
    const name = (R.nm?.value || '').trim().slice(0, 40) || defaultName()
    D.name = name; D.example = null; paintLcd(); queueSave()
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    const val = { ...serialize(D), at: Date.now() }
    try {
      await ctx.store.put('beat:' + id, val)
      if (mine) mine.unshift({ key: 'beat:' + id, at: val.at, d: normalize(val) })
      paintSheet(); toast(`Saved “${name}”`)
    } catch { toast('Couldn’t save — try again in a moment') }
  }
  async function deleteBeat(key) {
    const item = mine?.find((b) => b.key === key)
    if (!item) return
    try {
      await ctx.store.delete(key)
      mine = mine.filter((b) => b.key !== key); delArm = null; paintSheet()
      toast(`Deleted “${item.d.name}”`, async () => {
        try { await ctx.store.put(key, { ...serialize(item.d), at: item.at }); mine = [item, ...mine].sort((a, b) => b.at - a.at); paintSheet() } catch { toast('Couldn’t restore it') }
      })
    } catch { toast('Couldn’t delete — try again') }
  }

  // ── Surprise me: a musical random groove ─────────────────────────────────
  function surprise() {
    const r = Math.random, pick = (a) => a[Math.floor(r() * a.length)]
    const st = blankSteps()
    st[0][0] = 2; for (const s of [6, 8, 10, 11, 14]) if (r() < 0.38) st[0][s] = 1
    if (r() < 0.35) st[0][4] = st[0][12] = 1
    const half = r() < 0.25
    for (const s of half ? [8] : [4, 12]) { st[1][s] = 2; if (r() < 0.6) st[2][s] = 1 }
    for (const s of [7, 9, 13, 15]) if (r() < 0.16) st[1][s] = 1
    const hd = pick([2, 2, 1, 4])
    for (let s = 0; s < 16; s += hd) st[3][s] = s % 4 ? 1 : 2
    if (r() < 0.55) for (const s of [2, 6, 10, 14]) if (r() < 0.6) { st[4][s] = 1; st[3][s] = 0 }
    if (r() < 0.45) { st[5][13] = 1; st[5][14] = r() < 0.5 ? 1 : 0; st[5][15] = 1 }
    for (const s of [3, 10]) if (r() < 0.35) st[6][s] = 1
    if (r() < 0.22) for (const s of [0, 3, 6, 10, 12]) if (r() < 0.7) st[7][s] = 1
    const prev = snapshot()
    const n = (ctx.state?.surp || 0) + 1
    try { ctx.setState({ surp: n }) } catch {}
    D = { ...D, name: `Surprise #${n}`, example: null, steps: st, bpm: half ? pick([136, 140, 144]) : pick([92, 98, 105, 112, 120, 124]), swing: pick([0, 0, 8, 16, 22]), kit: pick(Object.keys(KITS)) }
    applyMix(); paintAll(); queueSave()
    toast(`New groove: ${D.name}`, () => restore(prev))
  }

  // ── Interaction wiring ───────────────────────────────────────────────────
  let taps = []
  let holdT = 0, holdRep = 0, stepPress = null
  function bumpBpm(d) { D.bpm = clamp(D.bpm + d, 60, 200); paintLcd(); paintTransport(); paintMix(); edited({ keepExample: true }) }
  function stopHold() { cancel(holdT); cancel(holdRep); holdT = holdRep = 0 }
  function wire() {
    on(app, 'pointerdown', (e) => {
      const pad = e.target.closest('[data-pad]')
      if (pad) { e.preventDefault(); hit(+pad.dataset.pad); return }
      const hb = e.target.closest('[data-hold]')
      if (hb) {
        e.preventDefault(); const d = +hb.dataset.hold
        bumpBpm(d)
        const rep = () => { bumpBpm(d); holdRep = later(rep, 70) }
        stopHold(); holdT = later(rep, 380)
        return
      }
      const st = e.target.closest('[data-step]')
      if (st) {
        const s = +st.dataset.step
        stepPress = { s, x: e.clientX, y: e.clientY, held: false, id: e.pointerId }
        cancel(holdT)
        holdT = later(() => { // long-press: accent toggle
          if (!stepPress || stepPress.s !== s) return
          stepPress.held = true
          D.steps[sel][s] = D.steps[sel][s] === 2 ? 1 : 2
          edited(); paintCell(sel, s, true)
          if (D.steps[sel][s] === 2 && !D.mute[sel]) previewHit(sel, 1)
          if (navigator.vibrate) try { navigator.vibrate(12) } catch {}
        }, 380)
        return
      }
      if (e.target.closest('[data-r=grab], .sh') && !e.target.closest('button')) startDrag(e)
    })
    on(app, 'pointermove', (e) => {
      if (stepPress && (Math.abs(e.clientX - stepPress.x) > 10 || Math.abs(e.clientY - stepPress.y) > 10)) { stepPress = null; cancel(holdT) }
      if (drag) moveDrag(e)
    })
    const endPress = (e) => {
      // iOS may only let audio start on touchend/pointerup: resume (and unlock) here too
      if (actx && actx.state !== 'running' && e.type === 'pointerup') actx.resume().catch(() => {})
      stopHold()
      if (drag) endDrag(e)
      if (!stepPress) return
      const p = stepPress; stepPress = null
      if (e.type !== 'pointerup' || p.held) return
      const s = p.s
      D.steps[sel][s] = D.steps[sel][s] ? 0 : 1
      edited(); paintCell(sel, s, true)
      if (D.steps[sel][s] && !playing && !D.mute[sel]) previewHit(sel, 0.72)
    }
    on(app, 'pointerup', endPress)
    on(app, 'pointercancel', endPress)
    on(app, 'contextmenu', (e) => { if (e.target.closest('[data-step],[data-pad]')) e.preventDefault() })

    on(app, 'click', (e) => {
      const g = e.target.closest('[data-groove]')
      if (g) { const gr = GROOVES.find((x) => x.id === g.dataset.groove); if (gr) loadBeat(fromGroove(gr), gr.name); return }
      const ld = e.target.closest('[data-load]')
      if (ld) { const b = mine?.find((x) => x.key === ld.dataset.load); if (b) loadBeat(JSON.parse(JSON.stringify(b.d)), `“${b.d.name}”`); return }
      const dl = e.target.closest('[data-del]')
      if (dl) { const k = dl.dataset.del; if (delArm === k) deleteBeat(k); else { delArm = k; paintSheet() } return }
      const tb = e.target.closest('[data-tab]')
      if (tb) { tab = tb.dataset.tab; delArm = null; paintSheet(); if (tab === 'mine' && !mine) loadMine(); try { ctx.setState({ tab }) } catch {} return }
      const kt = e.target.closest('[data-kit]')
      if (kt) { D.kit = kt.dataset.kit; applyMix(); paintMix(); paintLcd(); edited({ keepExample: true }); if (!playing && ensureAudio()) previewHit(0, 0.9); return }
      const sl = e.target.closest('[data-sel]')
      if (sl) { selectLane(+sl.dataset.sel); return }
      const a = e.target.closest('[data-act]')
      if (!a) return
      const act = a.dataset.act
      if (act === 'play') { playing ? stopPlay() : startPlay() }
      else if (act === 'rec') { rec = !rec; ensureAudio(); paintTransport() }
      else if (act === 'lib') openSheet()
      else if (act === 'lib-lcd') { if (!e.target.closest('[data-act=ex-clear]')) openSheet('grooves') }
      else if (act === 'close') closeSheet()
      else if (act === 'ex-clear') { e.stopPropagation(); const prev = snapshot(); D = fresh({ bpm: D.bpm, kit: D.kit, master: D.master }); applyMix(); paintAll(); queueSave(); toast('Example cleared — the grid is yours', () => restore(prev)) }
      else if (act === 'mute') { D.mute[sel] = !D.mute[sel]; applyMix(); for (let s = 0; s < 16; s++) R.cells[sel * 16 + s].className = cellClass(sel, s); paintLane(); paintPadLed(sel); edited({ keepExample: true }) }
      else if (act === 'clear-lane') {
        if (!D.steps[sel].some(Boolean)) { toast(`${TRACKS[sel].name} lane is already empty`); return }
        const prev = snapshot(); D.steps[sel] = new Array(16).fill(0); edited(); paintAll(); toast(`${TRACKS[sel].name} lane cleared`, () => restore(prev))
      }
      else if (act === 'clear-all') {
        if (!hits(D)) { toast('The grid is already empty'); return }
        const prev = snapshot(); D.steps = blankSteps(); edited(); if (D.name.startsWith('Surprise')) D.name = 'Untitled beat'; paintAll(); toast('Grid cleared', () => restore(prev))
      }
      else if (act === 'surprise') surprise()
      else if (act === 'tap') tapTempo()
      else if (act === 'save-open') openSheet('mine')
      else if (act === 'save') saveBeat()
      else if (act === 'retry-mine') { mine = null; mineErr = null; paintSheet(); loadMine() }
      else if (act === 'undo') { const f = undoFn; undoFn = null; R.toast.classList.remove('on'); if (f) f() }
    })
    on(app, 'input', (e) => {
      const k = e.target.dataset?.in
      if (!k) return
      const v = +e.target.value
      setP(e.target)
      if (k === 'vol') { D.vol[sel] = v / 100; applyMix() }
      else if (k === 'bpm') { D.bpm = v; paintLcd(); paintTransport(); R.obpm.textContent = v + ' bpm' }
      else if (k === 'swing') { D.swing = v; paintLcd(); R.osw.textContent = v + '%' }
      else if (k === 'master') { D.master = v / 100; applyMix(); R.omas.textContent = v + '%' }
      edited({ keepExample: true })
    })
    on(app, 'keydown', (e) => { if (e.key === 'Enter' && e.target.dataset?.r === 'nm') { e.preventDefault(); saveBeat() } })
    on(window, 'keydown', (e) => {
      if (!D || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) return
      if (e.key === 'Escape' && R.layer.classList.contains('open')) { closeSheet(); return }
      if (e.key === ' ') { e.preventDefault(); playing ? stopPlay() : startPlay(); return }
      const i = KEYS[e.key.toLowerCase()]
      if (i != null) hit(i)
    })
    on(document, 'visibilitychange', () => { if (document.hidden && playing) stopPlay() })
  }
  function previewHit(i, v) { const a = ensureAudio(); if (!a) return; voice(i, a.currentTime + 0.002, v); flashPad(i); scopeUntil = a.currentTime + 0.5; kick() }
  function tapTempo() {
    const now = performance.now()
    taps = taps.filter((t) => now - t < 2200); taps.push(now)
    R.tapb.classList.add('flash'); later(() => R.tapb?.classList.remove('flash'), 120)
    if (ensureAudio()) previewHit(6, 0.8)
    if (taps.length >= 2) {
      const iv = []; for (let k = 1; k < taps.length; k++) iv.push(taps[k] - taps[k - 1])
      const avg = iv.slice(-4).reduce((a, b) => a + b, 0) / Math.min(4, iv.length)
      D.bpm = clamp(Math.round(60000 / avg), 60, 200)
      paintLcd(); paintTransport(); paintMix(); edited({ keepExample: true })
    }
  }

  // Sheet swipe-down
  let drag = null
  function startDrag(e) { drag = { y: e.clientY, dy: 0 }; R.sheet.classList.add('drag'); try { e.target.setPointerCapture?.(e.pointerId) } catch {} }
  function moveDrag(e) { drag.dy = Math.max(0, e.clientY - drag.y); R.sheet.style.transform = `translateY(${drag.dy}px)` }
  function endDrag() { const d = drag; drag = null; R.sheet.classList.remove('drag'); R.sheet.style.transform = ''; if (d.dy > 90) closeSheet() }

  // ── Lifecycle ────────────────────────────────────────────────────────────
  const unsubs = []
  const sub = (fn, cb) => { try { const u = fn?.(cb); if (typeof u === 'function') unsubs.push(u) } catch {} }
  sub(ctx.onThemeChange, () => { applyTheme(); if (R.cv) { scopeLive = true; drawScope(false) } })
  sub(ctx.onPause, () => {
    stopHold(); stepPress = null
    if (playing) stopPlay()
    if (saveT) flushSave()
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
    try { actx?.suspend() } catch {}
  })
  sub(ctx.onResume, () => { if (R.cv) { scopeLive = true; drawScope(false) } })
  let ro = null
  ctx.onCleanup(() => {
    alive = false
    if (saveT && D) { try { ctx.setState({ d: serialize(D) }) } catch {} if (canWrite) Promise.resolve().then(() => ctx.store.put('draft', serialize(D))).catch(() => {}) }
    if (raf) cancelAnimationFrame(raf); raf = 0
    for (const t of timers) clearTimeout(t); timers.clear()
    offs.forEach((f) => f()); unsubs.forEach((f) => { try { f() } catch {} })
    ro?.disconnect()
    try { actx?.close() } catch {}
    actx = null
  })

  function mountApp() {
    build()
    paintAll()
    if (typeof ResizeObserver === 'function') { ro = new ResizeObserver(() => { if (R.cv) sizeScope() }); ro.observe(R.cv.parentElement) }
  }
  function showError(msg) {
    app.innerHTML = `<div class="err"><div class="logo" style="width:54px;height:54px;flex:0 0 auto;border-radius:16px;padding:10px">${TRACKS.slice(0, 4).map((t) => `<i style="background:${t.c}"></i>`).join('')}</div><b>Couldn’t open your beats</b><p class="mut">${esc(msg)}</p><button class="btn pri" data-act="retry">Retry</button><button class="btn" data-act="offline">Play without saving</button></div>`
    const h = (e) => {
      const a = e.target.closest('[data-act]')?.dataset.act
      if (a === 'retry') { app.removeEventListener('click', h); boot() }
      else if (a === 'offline') { app.removeEventListener('click', h); D = D || fromGroove(FIRST); canWrite = false; mountApp(); toast('Playing offline — beats won’t be saved') }
    }
    app.addEventListener('click', h)
    offs.push(() => app.removeEventListener('click', h))
  }

  // First paint: the mirrored draft at once, or a skeleton
  const mirrored = !!D
  if (mirrored) mountApp(); else skeleton()

  async function boot() {
    if (!mirrored && !R.cv) skeleton()
    let stored
    try { stored = await ctx.store.get('draft') } catch (e) {
      if (!alive) return
      if (mirrored && R.cv) { toast('Offline — changes stay on this screen'); return }
      showError(e?.message ? `${e.message}. Check your connection and try again.` : 'Storage is unreachable right now.')
      return
    }
    if (!alive) return
    canWrite = true
    const fromStore = normalize(stored)
    if (fromStore) D = fromStore
    else if (!D) D = fromGroove(FIRST) // first launch: a live example, clearly marked, removable
    if (R.cv) paintAll(); else mountApp()
    if (!fromStore) queueSave()
  }
  await boot()
}
