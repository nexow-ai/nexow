// nexow:mobile-ready
// Decision Wheel — a carnival-marquee prize wheel for everyday choices.
// Saved lists (ctx.store 'list:<id>'), weighted slices, five palettes, flick-to-spin or tap
// SPIN, ticking pointer (+ optional click sound), elimination mode, per-list spin history
// (ctx.store 'hist:<id>', one bounded array per list), example lists on first launch that are
// clearly marked and removable in one tap. UI prefs in ctx.state.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'dw'
  root.innerHTML = ''

  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, '').slice(0, 12)
  const TAU = Math.PI * 2
  const mod = (a, m) => ((a % m) + m) % m
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const RTF = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' })
  const TF = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  function ago(t) {
    const s = (Date.now() - t) / 1000
    if (s < 45) return 'just now'
    if (s < 3600) return RTF.format(-Math.round(s / 60), 'minute')
    if (s < 86400) return RTF.format(-Math.round(s / 3600), 'hour')
    if (s < 86400 * 6) return RTF.format(-Math.round(s / 86400), 'day')
    return TF.format(t)
  }
  const svg = (inner, size = 20, sw = 2.2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    sound: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/><path d="M19 6a8.5 8.5 0 0 1 0 12"/>',
    mute: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9l5 6M22 9l-5 6"/>',
    shuffle: '<path d="M3 7h3.5c4 0 6 10 10 10H21"/><path d="M3 17h3.5c1.6 0 2.8-1.6 3.9-3.6M13.6 9.6C14.7 8 15.6 7 17 7h4"/><path d="M18 4l3 3-3 3M18 14l3 3-3 3"/>',
    reset: '<path d="M3 12a9 9 0 1 0 2.6-6.4"/><path d="M3 4v5h5"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/>'
  }

  // ── Palettes (slice colors). Label ink picked per slice by luminance. ─────
  const PALETTES = {
    marquee: { name: 'Marquee', c: ['#ff3d5a', '#ffb627', '#2ec4b6', '#5b5bf0', '#ff7a2f', '#16a87f', '#e84393', '#ffd23f'] },
    sorbet: { name: 'Sorbet', c: ['#ffadad', '#ffd6a5', '#fdffb6', '#caffbf', '#9bf6ff', '#a0c4ff', '#bdb2ff', '#ffc6ff'] },
    neon: { name: 'Neon', c: ['#f72585', '#7209b7', '#4361ee', '#4cc9f0', '#3a0ca3', '#b5179e', '#480ca8', '#4895ef'] },
    lagoon: { name: 'Lagoon', c: ['#05668d', '#028090', '#00a896', '#02c39a', '#0b3d5c', '#3fb8af', '#127475', '#7ad3c4'] },
    ember: { name: 'Ember', c: ['#9d0208', '#d00000', '#dc2f02', '#e85d04', '#f48c06', '#faa307', '#6a040f', '#ffba08'] }
  }
  const PAL_KEYS = Object.keys(PALETTES)
  function inkFor(hex) {
    const n = parseInt(hex.slice(1), 16)
    const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255
    const L = (v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))
    const lum = 0.2126 * L(r) + 0.7152 * L(g) + 0.0722 * L(b)
    return lum > 0.42 ? '#2a1236' : '#ffffff'
  }

  // ── Templates (one-tap new lists) and first-launch examples ──────────────
  const TEMPLATES = [
    { name: "What's for dinner?", pal: 'marquee', items: ['Pizza', 'Sushi', 'Tacos', 'Ramen', 'Burgers', 'Curry', 'Pasta', 'Poke bowl'] },
    { name: 'Who goes first?', pal: 'sorbet', items: ['Alex', 'Sam', 'Jordan', 'Taylor', 'Riley'] },
    { name: 'Weekend plan', pal: 'lagoon', items: ['Hike', 'Movie night', 'Museum', 'Board games', 'Beach day', 'Cook something new'] },
    { name: 'Yes or no?', pal: 'ember', items: ['Yes', 'No', 'Ask again'] },
    { name: 'Workout today', pal: 'neon', items: ['Run', 'Yoga', 'HIIT', 'Swim', 'Bike', 'Rest day'] },
    { name: 'Pick a number', pal: 'marquee', items: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'] }
  ]
  const EXAMPLES = [0, 1, 2]

  // ── Timers & the single rAF loop (spin, drag inertia-free, confetti) ─────
  let alive = true
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const clearLater = (t) => { if (t) { clearTimeout(t); timers.delete(t) } }

  // ── Styles (shielded against the injected mobile CSS) ────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.dw{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important}
#root.dw *{overflow-wrap:normal!important}
#root.dw canvas,#root.dw svg{max-height:none!important;max-width:none!important}
#root.dw #dw-app button{font-size:15px;min-width:0;min-height:0}
#root.dw #dw-app [role=dialog]{max-width:none!important}
#root.dw #dw-app .chips,#root.dw #dw-app .pals{max-width:none!important}
#dw-app{--a1:#ff3d5a;--a2:#ffb627;--plum:#2a1236;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;overflow:clip;color:var(--tx);background:var(--page);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#dw-app.light{--page:color-mix(in srgb,var(--tbg) 88%,#ffe9d6);--card:var(--tbg);--line:transparent;--shadow:0 1px 2px rgba(120,40,30,.06),0 12px 28px -14px rgba(120,40,30,.28);--soft:rgba(120,40,30,.07);--field:rgba(120,40,30,.06)}
#dw-app.dark{--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 91%,#fff);--line:rgba(255,255,255,.08);--shadow:none;--soft:rgba(255,255,255,.07);--field:rgba(255,255,255,.07)}
#dw-app .mut{color:color-mix(in srgb,var(--tx) 58%,transparent)}
#dw-app button{font:inherit;font-size:15px;color:inherit;background:none;border:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s}
#dw-app button:active{transform:scale(.96)}
#dw-app button:disabled{opacity:.4}
#dw-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#dw-app .hd{display:flex;align-items:center;gap:8px;margin-bottom:10px}
#dw-app .ttl{flex:1;min-width:0}
#dw-app .eb{font-size:11.5px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;display:flex;align-items:center;gap:6px}
#dw-app .eb i{width:8px;height:8px;border-radius:50%;background:linear-gradient(135deg,var(--a1),var(--a2));box-shadow:0 0 0 3px color-mix(in srgb,var(--a1) 20%,transparent)}
#dw-app h1{margin:2px 0 0;font-size:24px;font-weight:850;letter-spacing:-.025em;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root.dw #dw-app .ib{width:44px;height:44px;min-height:44px;flex:0 0 44px;border-radius:14px;display:grid;place-items:center;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow)}
#dw-app .ib.on{color:var(--a1)}
#dw-app .chips{display:flex;gap:8px;overflow-x:auto;margin:0 -16px 10px;padding:2px 16px 6px;scroll-padding-inline:16px;scrollbar-width:none;scroll-snap-type:x proximity}
#dw-app .chips::-webkit-scrollbar{display:none}
#root.dw #dw-app .chip{flex:0 0 auto;max-width:270px!important;display:inline-flex;align-items:center;gap:7px;height:40px;min-height:40px;padding:0 14px;border-radius:999px;font-size:14.5px;font-weight:700;white-space:nowrap;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);scroll-snap-align:start}
#dw-app .chip span.n{min-width:0;overflow:hidden;text-overflow:ellipsis}
#dw-app .chip .sw{width:14px;height:14px;flex:0 0 14px;border-radius:50%}
#root.dw #dw-app .chip.act{color:#fff;background:linear-gradient(135deg,var(--a1),color-mix(in srgb,var(--a1) 55%,var(--a2)));border-color:transparent;box-shadow:0 8px 20px -10px var(--a1)}
#dw-app .chip em{font-style:normal;font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;padding:2px 6px;border-radius:6px;background:var(--soft)}
#dw-app .chip.act em{background:rgba(255,255,255,.22)}
#root.dw #dw-app .chip.add{color:var(--a1);border:1.5px dashed color-mix(in srgb,var(--a1) 45%,transparent);background:transparent;box-shadow:none}
#dw-app .exb{display:flex;align-items:center;gap:10px;margin:-2px 0 6px;padding:8px 8px 8px 12px;border-radius:14px;background:color-mix(in srgb,var(--a2) 16%,transparent);font-size:13px;line-height:1.3}
#dw-app .exb span{flex:1;min-width:0}
#root.dw #dw-app .exb button{flex:0 0 auto;height:34px;min-height:34px;padding:0 12px;border-radius:10px;font-size:13px;font-weight:750;background:var(--card);white-space:nowrap}
#dw-app .stage{position:relative;display:flex;justify-content:center;margin:18px 0 4px}
#dw-app .wheel{position:relative;width:var(--S);height:var(--S);flex:0 0 var(--S);touch-action:none;-webkit-user-select:none;user-select:none}
#dw-app .wheel canvas{position:absolute;inset:0;display:block}
#dw-app .wheel::after{content:"";position:absolute;left:8%;right:8%;bottom:-14px;height:24px;border-radius:50%;background:radial-gradient(closest-side,rgba(60,10,30,.28),transparent);z-index:-1}
#dw-app.dark .wheel::after{background:radial-gradient(closest-side,rgba(0,0,0,.6),transparent)}
#dw-app .ptr{position:absolute;left:50%;top:calc(var(--S) * -0.035);width:calc(var(--S) * .13);height:calc(var(--S) * .16);margin-left:calc(var(--S) * -.065);transform-origin:50% 28%;transition:transform .12s cubic-bezier(.3,1.6,.5,1);pointer-events:none;z-index:3;filter:drop-shadow(0 3px 4px rgba(40,0,20,.35))}
#dw-app .ptr.tk{transition:none;transform:rotate(-16deg)}
#root.dw #dw-app .hub{position:absolute;left:50%;top:50%;width:calc(var(--S) * .25);height:calc(var(--S) * .25);min-height:0;transform:translate(-50%,-50%);border-radius:50%;z-index:2;display:grid;place-items:center;color:var(--plum);font-size:calc(var(--S) * .048);font-weight:900;letter-spacing:.08em;
  background:radial-gradient(circle at 35% 30%,#fff7d6,#ffd166 45%,#f4a300);box-shadow:0 0 0 calc(var(--S) * .012) var(--plum),0 0 0 calc(var(--S) * .022) #ffe08a,0 8px 18px rgba(40,0,20,.4),inset 0 -4px 8px rgba(160,70,0,.35)}
#root.dw #dw-app .hub:active{transform:translate(-50%,-50%) scale(.93)}
#dw-app .hub.busy{pointer-events:none}
#dw-app .hub svg{width:40%;height:40%}
#dw-app .res{position:relative;margin:18px 0 12px;min-height:104px;border-radius:22px;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);padding:14px 16px;display:flex;flex-direction:column;justify-content:center;overflow:hidden}
#dw-app .res .eb{font-size:11px}
#dw-app .res .big{margin:4px 0 2px;font-size:30px;font-weight:900;letter-spacing:-.03em;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dw-app .res .big.pop{animation:dw-pop .5s cubic-bezier(.2,1.5,.4,1) both}
#dw-app .res .stripe{position:absolute;left:0;top:0;bottom:0;width:6px;background:var(--rc,var(--a1))}
#dw-app .res .sub{font-size:13.5px}
#dw-app .res .acts{display:flex;gap:8px;margin-top:10px}
#root.dw #dw-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:44px;min-height:44px;padding:0 16px;border-radius:14px;font-size:15px;font-weight:750;white-space:nowrap}
#dw-app .btn.pri{color:#fff;background:linear-gradient(135deg,var(--a1),color-mix(in srgb,var(--a1) 50%,var(--a2)));box-shadow:0 10px 22px -12px var(--a1)}
#dw-app .btn.sec{background:var(--soft)}
#dw-app .btn.grow{flex:1}
#dw-app .btn.dang{color:#e11d48}
#dw-app .row{display:flex;gap:8px;align-items:center;margin-bottom:12px}
#dw-app .seg{flex:1;display:flex;padding:4px;border-radius:15px;background:var(--soft);min-width:0}
#root.dw #dw-app .seg button{flex:1;height:38px;min-height:38px;border-radius:11px;font-size:14px;font-weight:700;white-space:nowrap}
#dw-app .seg button.on{background:var(--card);box-shadow:0 1px 3px rgba(0,0,0,.12);color:var(--a1)}
#dw-app.dark .seg button.on{background:color-mix(in srgb,var(--tbg) 78%,#fff)}
#dw-app .card{background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:22px;padding:16px;margin-bottom:12px}
#dw-app h2{margin:0 0 10px;font-size:15px;font-weight:800;display:flex;align-items:center;gap:8px}
#dw-app h2 .sp{flex:1}
#root.dw #dw-app h2 button{font-size:13px;font-weight:700;height:30px;min-height:30px;padding:0 10px;border-radius:9px;background:var(--soft)}
#dw-app .tally{display:flex;flex-direction:column;gap:8px;margin-bottom:12px}
#dw-app .tr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 10px;align-items:center;font-size:14px;font-weight:650}
#dw-app .tr .nm{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dw-app .tr .ct{font-weight:800}
#dw-app .tr .bar{grid-column:1/-1;height:8px;border-radius:4px;background:var(--soft);overflow:hidden}
#dw-app .tr .bar i{display:block;height:100%;border-radius:4px;width:var(--w);background:var(--c);transform-origin:left;animation:dw-grow .7s cubic-bezier(.2,.9,.3,1) both}
#dw-app .hist{display:flex;flex-direction:column}
#dw-app .hr{display:flex;align-items:center;gap:10px;min-height:40px;border-top:1px solid color-mix(in srgb,var(--tx) 8%,transparent);animation:dw-in .4s ease both;animation-delay:calc(var(--i) * 40ms)}
#dw-app .hr:first-child{border-top:0}
#dw-app .hr .dot{width:12px;height:12px;border-radius:50%;flex:0 0 12px}
#dw-app .hr .nm{flex:1;min-width:0;font-weight:650;font-size:14.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dw-app .hr .tm{font-size:13px;white-space:nowrap}
#dw-app .empty{font-size:14px;line-height:1.45;text-align:center;padding:8px 6px}
#dw-app .zero{text-align:center;padding:26px 8px 8px}
#dw-app .zero h3{margin:14px 0 6px;font-size:22px;font-weight:850;letter-spacing:-.02em}
#dw-app .zero p{margin:0 0 18px;font-size:15px;line-height:1.45}
#dw-app .tpls{display:grid;grid-template-columns:1fr 1fr;gap:8px;text-align:left}
#root.dw #dw-app .tpl{display:flex;flex-direction:column;align-items:flex-start;gap:8px;min-height:76px;padding:12px;border-radius:16px;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);font-size:14.5px;font-weight:750;text-align:left;line-height:1.2;white-space:normal}
#dw-app .sheet .tpl{background:var(--soft);box-shadow:none}
#dw-app .tpl .strip{display:flex;height:8px;width:100%;border-radius:4px;overflow:hidden}
#dw-app .tpl .strip i{flex:1}
#dw-app .tpl small{font-size:12px;font-weight:600}
#dw-app .sk{border-radius:22px;background:linear-gradient(90deg,var(--soft),color-mix(in srgb,var(--tx) 10%,transparent),var(--soft));background-size:200% 100%;animation:dw-sh 1.3s linear infinite}
#dw-app .err{text-align:center;padding:40px 12px}
#dw-app .err b{display:block;font-size:19px;margin-bottom:6px}
#dw-app .err p{margin:0 0 16px;font-size:14.5px}
#dw-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#dw-app .scrim{position:absolute;inset:0;background:rgba(20,0,15,.42);opacity:0;transition:opacity .28s}
#root.dw #dw-app .sheet{max-width:none!important;max-height:92%!important}
#dw-app .sheet{position:relative;width:100%;display:flex;flex-direction:column;background:var(--card);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);overflow:hidden}
#dw-app.dark .sheet{background:color-mix(in srgb,var(--tbg) 86%,#fff)}
#dw-app .layer.open .scrim{opacity:1}
#dw-app .layer.open .sheet{transform:translateY(0)}
#dw-app .sheet.drag{transition:none}
#dw-app .grab{display:flex;justify-content:center;padding:8px 0 4px;touch-action:none;flex:0 0 auto}
#dw-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#dw-app .sbody{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;padding:4px 18px 14px}
#dw-app .sfoot{flex:0 0 auto;display:flex;gap:8px;padding:10px 18px max(16px,env(safe-area-inset-bottom));border-top:1px solid color-mix(in srgb,var(--tx) 8%,transparent)}
#dw-app .sheet h3{margin:4px 0 12px;font-size:21px;font-weight:850;letter-spacing:-.02em}
#dw-app .lbl{display:block;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;margin:14px 0 6px}
#root.dw #dw-app .fld{width:100%;height:48px;min-height:48px;border-radius:14px;border:1.5px solid transparent;background:var(--field);color:inherit;padding:0 14px;font-size:17px;font-weight:650;outline:none}
#dw-app .fld:focus{border-color:color-mix(in srgb,var(--a1) 60%,transparent);background:transparent}
#dw-app .pals{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;padding:2px 0 4px}
#root.dw #dw-app .pal{min-width:0;display:flex;flex-direction:column;align-items:center;gap:6px;padding:8px 2px;white-space:nowrap;border-radius:14px;border:2px solid transparent;background:var(--soft);font-size:12px;font-weight:700}
#dw-app .pal.on{border-color:var(--a1)}
#dw-app .pal .mini{width:min(40px,100%);aspect-ratio:1;border-radius:50%}
#dw-app .opts{display:flex;flex-direction:column;gap:6px}
#dw-app .opt{display:flex;align-items:center;gap:8px;animation:dw-in .3s ease both}
#dw-app .opt .dot{width:14px;height:14px;border-radius:50%;flex:0 0 14px}
#root.dw #dw-app .opt .fld{flex:1;min-width:0;height:44px;min-height:44px;font-size:16px}
#root.dw #dw-app .opt .wt{flex:0 0 46px;width:46px;height:44px;min-height:44px;border-radius:12px;background:var(--soft);font-size:14px;font-weight:800}
#root.dw #dw-app .opt .wt.hi{color:#fff;background:var(--a1)}
#root.dw #dw-app .opt .rm{flex:0 0 40px;width:40px;height:44px;min-height:44px;border-radius:12px;display:grid;place-items:center}
#dw-app .addr{display:flex;gap:8px;margin-top:8px}
#root.dw #dw-app .addr .btn{flex:0 0 auto}
#dw-app .tip{font-size:12.5px;margin-top:8px;line-height:1.4}
#dw-app .toast{position:absolute;left:16px;right:16px;bottom:max(16px,env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;gap:10px;padding:10px 10px 10px 16px;border-radius:16px;background:#2a1236;color:#fff;font-size:14.5px;box-shadow:0 14px 30px -10px rgba(0,0,0,.45);animation:dw-in .3s ease both}
#dw-app .toast span{flex:1;min-width:0}
#root.dw #dw-app .toast button{flex:0 0 auto;height:36px;min-height:36px;padding:0 12px;border-radius:10px;font-weight:800;font-size:14px;color:var(--a2);background:rgba(255,255,255,.1)}
#dw-app .fx{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:40}
#dw-app .sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
#dw-app.compact .scroll{padding:8px 12px 10px;display:flex;flex-direction:column;align-items:center;overflow:hidden}
#dw-app.compact .hd{width:100%;margin-bottom:4px;text-align:center}
#dw-app.compact h1{font-size:17px}
#root.dw #dw-app.compact .eb,#root.dw #dw-app.compact .chips,#root.dw #dw-app.compact .exb,#root.dw #dw-app.compact .row,#root.dw #dw-app.compact .below,#root.dw #dw-app.compact .ib,#root.dw #dw-app .ib.hide{display:none}
#dw-app.compact .stage{margin:4px 0 0}
#dw-app.compact .res{display:none}
#dw-app .cres{display:none}
#dw-app.compact .cres{display:block;margin-top:10px;font-size:15px;font-weight:800;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
@keyframes dw-pop{0%{transform:scale(.6);opacity:0}100%{transform:none;opacity:1}}
@keyframes dw-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes dw-grow{from{transform:scaleX(0)}to{transform:none}}
@keyframes dw-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes dw-shake{20%,60%{transform:translateX(-5px)}40%,80%{transform:translateX(5px)}}
#dw-app .shake{animation:dw-shake .35s ease}
@media (prefers-reduced-motion:reduce){#dw-app *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'dw-app'
  root.append(style, app)
  function applyTheme() {
    const c = ctx.theme?.colors || {}
    const dark = !!ctx.theme?.dark
    app.classList.toggle('dark', dark); app.classList.toggle('light', !dark)
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
  }
  applyTheme()

  // ── Shell (painted before any await): header, chips, wheel skeleton ──────
  app.innerHTML = `
    <div class="scroll" data-r="scroll">
      <div class="hd">
        <div class="ttl"><div class="eb mut"><i></i>Decision Wheel</div><h1 data-r="title">Loading your wheels…</h1></div>
        <button class="ib" data-act="sound" data-r="sound" aria-label="Sound">${svg(IC.sound)}</button>
        <button class="ib hide" data-act="edit" data-r="editb" aria-label="Edit this wheel">${svg(IC.edit)}</button>
      </div>
      <div class="chips" data-r="chips"><div class="sk" style="height:40px;width:150px;border-radius:999px;flex:0 0 auto"></div><div class="sk" style="height:40px;width:120px;border-radius:999px;flex:0 0 auto"></div></div>
      <div data-r="exb"></div>
      <div data-r="main">
        <div class="stage" data-r="stage"><div class="sk" style="width:300px;height:300px;border-radius:50%"></div></div>
      </div>
    </div>
    <div class="sr" aria-live="polite" data-r="live"></div>`
  const el = {}
  const grab = () => app.querySelectorAll('[data-r]').forEach((x) => { el[x.dataset.r] = x })
  grab()

  // ── Data ──────────────────────────────────────────────────────────────────
  let lists = new Map() // id -> list
  const hists = new Map() // id -> [{ l, c, at }]
  let active = typeof ctx.state?.active === 'string' ? ctx.state.active : null
  let sound = ctx.state?.sound !== false
  let elimOn = ctx.state?.elimOn && typeof ctx.state.elimOn === 'object' ? { ...ctx.state.elimOn } : {}
  let outs = ctx.state?.outs && typeof ctx.state.outs === 'object' ? { ...ctx.state.outs } : {}
  let seededFlag = false
  const dirty = new Map() // key -> value awaiting put
  let saveT = 0
  let saveFailed = false
  function queuePut(key, value, now) {
    dirty.set(key, value)
    clearLater(saveT)
    // Authored slices must reach the host before a quick close.
    flush()
  }
  function flush() {
    clearLater(saveT); saveT = 0
    for (const [k, v] of [...dirty]) {
      dirty.delete(k)
      ctx.store.put(k, v).then(() => { if (saveFailed) { saveFailed = false } }).catch(() => {
        if (!dirty.has(k)) dirty.set(k, v)
        if (!saveFailed) { saveFailed = true; toast("Couldn't save — will retry") }
        if (alive) saveT = later(flush, 4000)
      })
    }
  }
  function delKey(key) { dirty.delete(key); ctx.store.delete(key).catch(() => toast("Couldn't delete — check your connection")) }
  const saveList = (l, now) => { l.updatedAt = Date.now(); queuePut('list:' + l.id, strip(l), now) }
  const strip = (l) => ({ name: l.name, items: l.items, pal: l.pal, sample: !!l.sample, createdAt: l.createdAt, updatedAt: l.updatedAt })
  const persistUi = () => { try { ctx.setState({ active, sound, elimOn, outs }) } catch {} }

  function makeList(t, sample) {
    const now = Date.now()
    return { id: uid(), name: t.name, pal: t.pal || 'marquee', sample: !!sample, createdAt: now, updatedAt: now, items: t.items.map((label) => ({ id: uid(), label, w: 1 })) }
  }
  function normList(id, v) {
    if (!v || typeof v !== 'object' || !Array.isArray(v.items)) return null
    const items = v.items.filter((x) => x && typeof x.label === 'string' && x.label.trim()).slice(0, 60)
      .map((x) => ({ id: typeof x.id === 'string' ? x.id : uid(), label: x.label.slice(0, 60), w: clamp(Math.round(Number(x.w) || 1), 1, 3) }))
    return { id, name: String(v.name || 'Untitled wheel').slice(0, 60), items, pal: PALETTES[v.pal] ? v.pal : 'marquee', sample: !!v.sample, createdAt: Number(v.createdAt) || 0, updatedAt: Number(v.updatedAt) || 0 }
  }
  const sorted = () => [...lists.values()].sort((a, b) => (a.createdAt - b.createdAt) || a.id.localeCompare(b.id))
  const cur = () => lists.get(active) || null

  // Slices on the wheel (elimination hides the ones already picked, except the one on show)
  let showing = null // { listId, itemId } — the result currently displayed
  function slices(l) {
    if (!l) return []
    const out = new Set(elimOn[l.id] ? outs[l.id] || [] : [])
    const pal = PALETTES[l.pal].c
    const vis = l.items.filter((it) => !out.has(it.id) || (showing && showing.listId === l.id && showing.itemId === it.id))
    const total = vis.reduce((s, it) => s + it.w, 0) || 1
    const cols = colorize(vis, l.items, pal)
    let a = 0
    return vis.map((it, i) => {
      const s = { it, a0: a, a1: a + (it.w / total) * TAU, color: cols[i], ink: inkFor(cols[i]) }
      a = s.a1
      return s
    })
  }
  // Color per visible item: palette by list position, never two touching slices alike (wrap-around included)
  function colorize(vis, all, pal) {
    const cols = vis.map((it) => pal[all.indexOf(it) % pal.length])
    const n = cols.length
    if (n > 1) for (let i = 1; i < n; i++) {
      let k = pal.indexOf(cols[i]), tries = 0
      while (tries++ < pal.length && (cols[i] === cols[i - 1] || (i === n - 1 && cols[i] === cols[0]))) { k = (k + 1) % pal.length; cols[i] = pal[k] }
    }
    return cols
  }

  // ── Wheel drawing (cached disc bitmap, rotated per frame) ────────────────
  let S = 300, dpr = 1
  let cv = null, g = null, disc = null, segs = []
  let theta = mod(Number(ctx.state?.theta) || -Math.PI / 2 - 0.4, TAU)
  let bulbMode = 'idle' // idle | chase | flash
  let bulbT0 = 0
  function geom() {
    const Ro = S / 2 - 2
    return { Ro, Rd: Ro * 0.86, Rb: Ro * 0.93, hub: S * 0.125 }
  }
  function buildDisc() {
    const l = cur()
    segs = slices(l)
    const { Rd, hub } = geom()
    const D = Math.ceil(Rd * 2 * dpr)
    disc = disc || document.createElement('canvas')
    disc.width = D; disc.height = D
    const d = disc.getContext('2d')
    d.clearRect(0, 0, D, D)
    d.save(); d.translate(D / 2, D / 2); d.scale(dpr, dpr)
    if (!segs.length) {
      d.fillStyle = app.classList.contains('dark') ? '#2a2230' : '#f3e6dc'
      d.beginPath(); d.arc(0, 0, Rd, 0, TAU); d.fill()
      d.fillStyle = app.classList.contains('dark') ? 'rgba(255,255,255,.55)' : 'rgba(42,18,54,.5)'
      d.font = `700 ${Math.round(S * 0.045)}px -apple-system,system-ui,sans-serif`; d.textAlign = 'center'; d.textBaseline = 'middle'
      d.fillText('Add options to spin', 0, Rd * 0.55)
      d.restore(); return
    }
    for (const s of segs) {
      d.beginPath(); d.moveTo(0, 0); d.arc(0, 0, Rd, s.a0, s.a1); d.closePath()
      d.fillStyle = s.color; d.fill()
    }
    // soft inner shading for depth
    const sh = d.createRadialGradient(0, 0, hub, 0, 0, Rd)
    sh.addColorStop(0, 'rgba(0,0,0,.16)'); sh.addColorStop(0.35, 'rgba(0,0,0,0)'); sh.addColorStop(0.9, 'rgba(255,255,255,0)'); sh.addColorStop(1, 'rgba(0,0,0,.12)')
    d.fillStyle = sh; d.beginPath(); d.arc(0, 0, Rd, 0, TAU); d.fill()
    if (segs.length > 1) {
      d.strokeStyle = 'rgba(255,255,255,.85)'; d.lineWidth = Math.max(1.5, S * 0.006)
      for (const s of segs) { d.beginPath(); d.moveTo(0, 0); d.lineTo(Math.cos(s.a0) * Rd, Math.sin(s.a0) * Rd); d.stroke() }
    }
    // labels: radial, read from the rim inward
    const maxW = Rd * 0.86 - hub * 1.2 // start clear of the pointer tip, end clear of the hub ring
    const minFs = clamp(S * 0.031, 9, 12)
    for (const s of segs) {
      const span = s.a1 - s.a0
      const arc = span * Rd * 0.66
      let fs = clamp(arc * 0.42, 10, S * 0.062)
      if (segs.length === 1) fs = S * 0.06
      d.save(); d.rotate((s.a0 + s.a1) / 2)
      const FONT = (z) => `800 ${z}px -apple-system,BlinkMacSystemFont,"SF Pro Rounded",system-ui,sans-serif`
      d.font = FONT(fs)
      let t = s.it.label
      const tw = d.measureText(t).width
      if (tw > maxW) {
        // shrink to fit (glyph widths don't scale linearly), only cut below the floor size
        fs = Math.max(Math.min(fs, minFs), fs * (maxW / tw)); d.font = FONT(fs)
        while (fs > minFs && d.measureText(t).width > maxW) { fs = Math.max(minFs, fs - 0.5); d.font = FONT(fs) }
      }
      if (d.measureText(t).width > maxW) {
        while (t.length > 1 && d.measureText(t.trimEnd() + '…').width > maxW) t = t.slice(0, -1)
        t = t.trimEnd() + '…'
      }
      d.fillStyle = s.ink; d.textAlign = 'right'; d.textBaseline = 'middle'
      if (s.ink === '#ffffff') { d.shadowColor = 'rgba(0,0,0,.25)'; d.shadowBlur = 3 * dpr; d.shadowOffsetY = 1 }
      d.fillText(t, Rd * 0.86, 0)
      d.restore()
    }
    d.restore()
  }
  function draw(now = performance.now()) {
    if (!g) return
    const { Ro, Rd, Rb } = geom()
    const W = cv.width
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.clearRect(0, 0, W, W)
    g.setTransform(dpr, 0, 0, dpr, (S / 2) * dpr, (S / 2) * dpr)
    // bezel
    const bz = g.createLinearGradient(0, -Ro, 0, Ro)
    bz.addColorStop(0, '#4a1f5c'); bz.addColorStop(1, '#1d0a27')
    g.fillStyle = bz; g.beginPath(); g.arc(0, 0, Ro, 0, TAU); g.fill()
    g.strokeStyle = 'rgba(255,214,120,.55)'; g.lineWidth = Math.max(1, S * 0.004)
    g.beginPath(); g.arc(0, 0, Ro - S * 0.006, 0, TAU); g.stroke()
    // bulbs
    const N = 24
    const step = Math.floor((now - bulbT0) / 95)
    for (let i = 0; i < N; i++) {
      const a = (i / N) * TAU - Math.PI / 2
      let lit = 0.85
      if (bulbMode === 'chase') lit = (i + step) % 3 === 0 ? 1 : 0.28
      else if (bulbMode === 'flash') lit = Math.floor((now - bulbT0) / 160) % 2 ? 1 : (i % 2 ? 1 : 0.3)
      const x = Math.cos(a) * Rb, y = Math.sin(a) * Rb, r = S * 0.0135
      if (lit > 0.9) { g.fillStyle = 'rgba(255,214,120,.35)'; g.beginPath(); g.arc(x, y, r * 2.1, 0, TAU); g.fill() }
      g.fillStyle = lit > 0.9 ? '#fff6d8' : `rgba(255,226,160,${lit * 0.75})`
      g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill()
    }
    // disc
    g.save(); g.rotate(theta)
    if (disc) g.drawImage(disc, -Rd, -Rd, Rd * 2, Rd * 2)
    g.restore()
    // inner rim highlight
    g.strokeStyle = 'rgba(0,0,0,.25)'; g.lineWidth = Math.max(1, S * 0.006)
    g.beginPath(); g.arc(0, 0, Rd, 0, TAU); g.stroke()
    // winning slice glow while showing the result
    if (bulbMode === 'flash' && showing) {
      const s = segs.find((x) => x.it.id === showing.itemId)
      if (s) {
        g.save(); g.rotate(theta)
        g.fillStyle = `rgba(255,255,255,${0.12 + 0.12 * Math.sin((now - bulbT0) / 90)})`
        g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, Rd, s.a0, s.a1); g.closePath(); g.fill()
        g.restore()
      }
    }
  }
  const segAt = (th) => {
    const local = mod(-Math.PI / 2 - th, TAU)
    for (let i = 0; i < segs.length; i++) if (local >= segs[i].a0 && local < segs[i].a1) return i
    return segs.length - 1
  }

  // ── Sound (tiny WebAudio clicks; created on the first spin gesture) ──────
  let ac = null
  function audio() {
    if (!sound) return null
    try { ac = ac || new (window.AudioContext || window.webkitAudioContext)(); if (ac.state === 'suspended') ac.resume().catch(() => {}) } catch { ac = null }
    return ac
  }
  function blip(freq, dur, vol = 0.08, type = 'triangle', at = 0) {
    const a = sound && ac; if (!a) return
    try {
      const t = a.currentTime + at, o = a.createOscillator(), gn = a.createGain()
      o.type = type; o.frequency.setValueAtTime(freq, t)
      gn.gain.setValueAtTime(vol, t); gn.gain.exponentialRampToValueAtTime(0.0001, t + dur)
      o.connect(gn).connect(a.destination); o.start(t); o.stop(t + dur + 0.02)
    } catch {}
  }

  // ── Spin & animation loop ────────────────────────────────────────────────
  let spin = null // { from, to, t0, dur, pick }
  let drag = null
  let confetti = null
  let raf = 0
  let lastSeg = -1, lastTick = 0, ptrT = 0
  let safetyT = 0
  function loop(now) {
    raf = 0
    if (spin) {
      const p = Math.min(1, (now - spin.t0) / spin.dur)
      const e = 1 - Math.pow(1 - p, 4)
      theta = spin.from + (spin.to - spin.from) * e
      tickCheck(now)
      if (p >= 1) finishSpin()
    }
    if (bulbMode === 'flash' && now - bulbT0 > 1500) bulbMode = 'idle'
    draw(now)
    if (confetti) drawConfetti(now)
    if ((spin || confetti || bulbMode !== 'idle') && !ctx.paused && alive) raf = requestAnimationFrame(loop)
  }
  const kick = () => { if (!raf && !ctx.paused && alive) raf = requestAnimationFrame(loop) }
  function tickCheck(now) {
    const i = segAt(theta)
    if (i !== lastSeg) {
      lastSeg = i
      if (now - lastTick > 38 && segs.length > 1) {
        lastTick = now
        const ptr = el.ptr
        if (ptr && !reduced) { ptr.classList.add('tk'); clearLater(ptrT); ptrT = later(() => ptr.classList.remove('tk'), 30) }
        blip(1500 + Math.random() * 200, 0.03, 0.05)
      }
    }
  }
  function pickWeighted(list) {
    const pool = segs.filter((s) => !(showing && elimOn[list.id] && s.it.id === showing.itemId))
    const total = pool.reduce((s, x) => s + x.it.w, 0)
    let r = Math.random() * total
    for (const s of pool) { r -= s.it.w; if (r <= 0) return s }
    return pool[pool.length - 1]
  }
  function startSpin(dir = 1, power = 0) {
    const l = cur()
    if (!l || spin || !alive) return
    // elimination: the slice on show leaves the wheel as the next spin begins
    if (showing && elimOn[l.id]) { showing = null; buildDisc() }
    showing = null
    if (segs.length < 2) { nudge(el.stage); return }
    audio()
    const s = pickWeighted(l)
    const span = s.a1 - s.a0
    const target = s.a0 + span * (0.15 + Math.random() * 0.7)
    const thT = mod(-Math.PI / 2 - target, TAU)
    const turns = reduced ? 1 : 4 + Math.floor(Math.random() * 3) + Math.min(3, Math.floor(power / 8))
    const base = turns * TAU + (dir > 0 ? mod(thT - theta, TAU) : mod(theta - thT, TAU))
    const dur = reduced ? 900 : 4200 + Math.random() * 900 + Math.min(1600, power * 60)
    spin = { from: theta, to: theta + dir * base, t0: performance.now(), dur, pick: s.it.id, label: s.it.label, color: s.color }
    lastSeg = segAt(theta)
    bulbMode = 'chase'; bulbT0 = performance.now()
    el.hub?.classList.add('busy')
    paintResult('spinning')
    clearLater(safetyT); safetyT = later(() => { if (spin) finishSpin() }, dur + 700)
    kick()
  }
  function finishSpin(silent) {
    if (!spin) return
    const sp = spin
    spin = null
    clearLater(safetyT)
    theta = mod(sp.to, TAU)
    el.hub?.classList.remove('busy')
    const l = cur()
    if (!l) return
    showing = { listId: l.id, itemId: sp.pick }
    if (elimOn[l.id]) { outs[l.id] = [...new Set([...(outs[l.id] || []), sp.pick])] }
    const h = hists.get(l.id) || []
    h.unshift({ l: sp.label, c: sp.color, at: Date.now() })
    hists.set(l.id, h.slice(0, 40))
    queuePut('hist:' + l.id, { items: hists.get(l.id) })
    persistUi()
    try { ctx.setState({ theta }) } catch {}
    bulbMode = silent ? 'idle' : 'flash'; bulbT0 = performance.now()
    paintResult('won', !silent)
    paintBelow()
    el.live.textContent = `The wheel says: ${sp.label}`
    if (!silent) {
      blip(660, 0.18, 0.09, 'sine'); blip(990, 0.32, 0.09, 'sine', 0.12)
      try { navigator.vibrate?.(18) } catch {}
      burst(sp.color)
    }
    draw()
    kick()
  }

  // ── Confetti (one canvas overlay, stops when the last piece lands) ───────
  function burst(color) {
    if (reduced || !el.stage) return
    const r = el.stage.getBoundingClientRect(), ar = app.getBoundingClientRect()
    let fx = app.querySelector('.fx')
    if (!fx) { fx = document.createElement('canvas'); fx.className = 'fx'; app.appendChild(fx) }
    const w = ar.width, h = ar.height, k = Math.min(2, window.devicePixelRatio || 1)
    fx.width = w * k; fx.height = h * k; fx.style.width = w + 'px'; fx.style.height = h + 'px'
    const pal = [color, '#ffb627', '#ff3d5a', '#2ec4b6', '#fff6d8', '#5b5bf0']
    const cx = r.left - ar.left + r.width / 2, cy = r.top - ar.top + r.height * 0.18
    const parts = []
    for (let i = 0; i < 110; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.2, v = 5 + Math.random() * 9
      parts.push({ x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 2, s: 4 + Math.random() * 5, r: Math.random() * TAU, vr: (Math.random() - 0.5) * 0.4, c: pal[i % pal.length], sq: Math.random() < 0.5 })
    }
    confetti = { fx, g: fx.getContext('2d'), parts, t0: performance.now(), k, w, h, last: performance.now() }
    kick()
  }
  function drawConfetti(now) {
    const c = confetti, gg = c.g
    const dt = Math.min(2.5, (now - c.last) / 16.7); c.last = now
    gg.setTransform(c.k, 0, 0, c.k, 0, 0); gg.clearRect(0, 0, c.w, c.h)
    let live = 0
    for (const p of c.parts) {
      p.vy += 0.32 * dt; p.vx *= Math.pow(0.985, dt); p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt
      if (p.y > c.h + 20) continue
      live++
      gg.save(); gg.translate(p.x, p.y); gg.rotate(p.r); gg.fillStyle = p.c
      if (p.sq) gg.fillRect(-p.s / 2, -p.s / 3, p.s, p.s * 0.66); else { gg.beginPath(); gg.arc(0, 0, p.s / 2.4, 0, TAU); gg.fill() }
      gg.restore()
    }
    if (!live || now - c.t0 > 3500) stopConfetti()
  }
  function stopConfetti() { if (confetti) { confetti.fx.remove(); confetti = null } }

  // ── Layout: size the wheel to the space we have ──────────────────────────
  let compact = false
  function layout() {
    const W = app.clientWidth || 390, H = app.clientHeight || 844
    compact = H < 520
    app.classList.toggle('compact', compact)
    const avail = compact ? Math.min(W - 24, H - 100) : Math.min(W - 32, 380, Math.max(240, H - 360))
    const nS = Math.max(150, Math.floor(avail))
    const nd = Math.min(2.5, window.devicePixelRatio || 1)
    if (cv && (nS !== S || nd !== dpr)) {
      S = nS; dpr = nd
      sizeCanvas()
      buildDisc(); draw()
    } else { S = nS; dpr = nd }
  }
  function sizeCanvas() {
    if (!cv) return
    cv.width = Math.round(S * dpr); cv.height = Math.round(S * dpr)
    cv.style.width = S + 'px'; cv.style.height = S + 'px'
    el.wheel?.style.setProperty('--S', S + 'px')
  }
  const ro = new ResizeObserver(() => layout())
  ro.observe(app)

  // ── Rendering of the main view ───────────────────────────────────────────
  function paintAll() {
    const l = cur()
    paintHeader()
    paintChips()
    paintExamples()
    if (!l) { paintZero(); return }
    el.main.innerHTML = `
      <div class="stage" data-r="stage">
        <div class="wheel" data-r="wheel" style="--S:${S}px">
          <canvas data-r="cv" style="width:${S}px;height:${S}px" aria-hidden="true"></canvas>
          <svg class="ptr" data-r="ptr" viewBox="0 0 40 50" aria-hidden="true"><defs><linearGradient id="dw-pg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffe08a"/><stop offset="1" stop-color="#f4a300"/></linearGradient></defs><path d="M20 48 L4 16 A16 16 0 1 1 36 16 Z" fill="url(#dw-pg)" stroke="#2a1236" stroke-width="3" stroke-linejoin="round"/><circle cx="20" cy="15" r="5" fill="#2a1236"/></svg>
          <button class="hub" data-act="spin" data-r="hub" aria-label="Spin the wheel">SPIN</button>
        </div>
      </div>
      <div class="cres" data-r="cres"></div>
      <div class="res" data-r="res"></div>
      <div class="row">
        <div class="seg" role="tablist" aria-label="Mode">
          <button data-act="mode" data-m="0" role="tab">Classic</button>
          <button data-act="mode" data-m="1" role="tab">Elimination</button>
        </div>
        <button class="ib" data-act="shuffle" aria-label="Shuffle the order">${svg(IC.shuffle)}</button>
      </div>
      <div class="below" data-r="below"></div>`
    grab()
    cv = el.cv; g = cv.getContext('2d')
    sizeCanvas()
    buildDisc()
    lastSeg = segAt(theta)
    draw()
    bindWheel()
    paintMode()
    paintResult(showing && showing.listId === l.id ? 'won' : 'idle')
    paintBelow()
  }
  function paintHeader() {
    const l = cur()
    el.title.textContent = l ? l.name : 'Decision Wheel'
    el.sound.innerHTML = svg(sound ? IC.sound : IC.mute)
    el.sound.classList.toggle('on', sound)
    el.sound.setAttribute('aria-label', sound ? 'Sound on' : 'Sound off')
    el.sound.setAttribute('aria-pressed', String(sound))
    el.editb.classList.toggle('hide', !l)
  }
  function paintChips() {
    const ls = sorted()
    el.chips.innerHTML = ls.map((l) => {
      const p = PALETTES[l.pal].c
      return `<button class="chip${l.id === active ? ' act' : ''}" data-act="pick" data-id="${l.id}"><i class="sw" style="background:conic-gradient(${p[0]} 0 25%,${p[1]} 0 50%,${p[2]} 0 75%,${p[3]} 0)"></i><span class="n">${esc(l.name)}</span>${l.sample ? '<em>Example</em>' : ''}</button>`
    }).join('') + `<button class="chip add" data-act="new">${svg(IC.plus, 16)}New wheel</button>`
    el.chips.querySelector('.act')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
  }
  function paintExamples() {
    const n = sorted().filter((l) => l.sample).length
    el.exb.innerHTML = n ? `<div class="exb"><span>${n === 1 ? 'An example wheel' : `${n} example wheels`} to try. Edit ${n === 1 ? 'it' : 'them'} or start your own.</span><button data-act="clearEx">Remove examples</button></div>` : ''
  }
  function paintZero() {
    cv = null; g = null
    el.main.innerHTML = `<div class="zero">
      <svg width="86" height="86" viewBox="0 0 86 86" aria-hidden="true">${[0, 1, 2, 3, 4, 5].map((i) => { const a0 = (i / 6) * TAU - Math.PI / 2, a1 = ((i + 1) / 6) * TAU - Math.PI / 2, r = 40; return `<path d="M43 43 L${43 + Math.cos(a0) * r} ${43 + Math.sin(a0) * r} A${r} ${r} 0 0 1 ${43 + Math.cos(a1) * r} ${43 + Math.sin(a1) * r} Z" fill="${PALETTES.marquee.c[i]}"/>` }).join('')}<circle cx="43" cy="43" r="11" fill="#ffd166" stroke="#2a1236" stroke-width="3"/></svg>
      <h3>Can't decide? Spin on it.</h3>
      <p class="mut">Pick a ready-made wheel or build your own. Your wheels are saved for next time.</p>
      <div class="tpls">${tplCards()}</div>
      <button class="btn pri" data-act="blank" style="width:100%;margin-top:12px">${svg(IC.plus, 18)}Start a blank wheel</button>
    </div>`
    el.title.textContent = 'Decision Wheel'
  }
  function tplCards() {
    return TEMPLATES.map((t, i) => `<button class="tpl" data-act="tpl" data-i="${i}"><span class="strip">${PALETTES[t.pal].c.slice(0, 6).map((c) => `<i style="background:${c}"></i>`).join('')}</span>${esc(t.name)}<small class="mut">${t.items.length} options</small></button>`).join('')
  }
  function remaining(l) {
    const out = new Set(outs[l.id] || [])
    return l.items.filter((it) => !out.has(it.id))
  }
  function paintMode() {
    const l = cur(); if (!l) return
    app.querySelectorAll('[data-act=mode]').forEach((b) => { const on = (b.dataset.m === '1') === !!elimOn[l.id]; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)) })
  }
  function paintResult(mode, animate) {
    const l = cur(); if (!l || !el.res) return
    const n = l.items.length
    const el1 = !!elimOn[l.id]
    const left = remaining(l).length
    let html = ''
    if (mode === 'spinning') {
      html = `<div class="eb mut">Spinning…</div><div class="big mut">Fingers crossed</div><div class="sub mut">${el1 ? `${left} left in the draw` : `${n} options on the wheel`}</div>`
      el.cres.textContent = 'Spinning…'
      el.res.style.removeProperty('--rc')
    } else if (mode === 'won' && showing) {
      const it = l.items.find((x) => x.id === showing.itemId)
      const s = segs.find((x) => x.it.id === showing.itemId)
      const c = s?.color || 'var(--a1)'
      el.res.style.setProperty('--rc', c)
      const lab = it ? it.label : (hists.get(l.id)?.[0]?.l || '')
      el.cres.innerHTML = `<span style="color:${c === 'var(--a1)' ? '' : c}">●</span> ${esc(lab)}`
      const done = el1 && left < 2
      html = `<i class="stripe"></i><div class="eb mut">${el1 ? (done ? (left ? `Picked · only ${esc(remaining(l)[0].label)} is left` : 'Last one picked') : 'Picked') : 'The wheel says'}</div>
        <div class="big${animate ? ' pop' : ''}">${esc(lab)}</div>
        <div class="acts">${done
          ? `<button class="btn pri grow" data-act="resetElim">${svg(IC.reset, 18)}Put everyone back</button>`
          : `<button class="btn pri grow" data-act="spin">Spin again</button>${el1 ? `<span class="sub mut" style="align-self:center;white-space:nowrap">${left} left</span>` : `<button class="btn sec" data-act="drop" aria-label="Remove ${esc(lab)} from this wheel">${svg(IC.trash, 17)}Remove</button>`}`}</div>`
    } else {
      el.cres.textContent = n < 2 ? 'Add options to spin' : 'Tap SPIN'
      el.res.style.removeProperty('--rc')
      if (n < 2) html = `<div class="eb mut">Almost ready</div><div class="big">Add a few options</div><div class="acts"><button class="btn pri grow" data-act="edit">${svg(IC.edit, 18)}Add options</button></div>`
      else if (el1 && left < 2) html = `<div class="eb mut">Elimination</div><div class="big">${left ? esc(remaining(l)[0].label) + ' is the last one' : 'Everyone has been picked'}</div><div class="acts"><button class="btn pri grow" data-act="resetElim">${svg(IC.reset, 18)}Put everyone back</button></div>`
      else html = `<div class="eb mut">${el1 ? 'Elimination' : 'Ready'}</div><div class="big">Tap SPIN or flick it</div><div class="sub mut">${el1 ? `${left} of ${n} still in the draw — each pick leaves the wheel` : `${n} options${l.items.some((x) => x.w > 1) ? ' · weighted slices' : ''}`}</div>`
    }
    el.res.innerHTML = html
  }
  function paintBelow() {
    const l = cur(); if (!l || !el.below) return
    const h = hists.get(l.id) || []
    const counts = new Map()
    for (const x of h) { const e = counts.get(x.l) || { n: 0, c: x.c }; e.n++; counts.set(x.l, e) }
    const top = [...counts].sort((a, b) => b[1].n - a[1].n).slice(0, 3)
    const mx = top[0]?.[1].n || 1
    el.below.innerHTML = `<div class="card">
      <h2>Recent spins<span class="sp"></span>${h.length ? '<button data-act="clearHist">Clear</button>' : ''}</h2>
      ${h.length ? `${h.length >= 3 ? `<div class="tally">${top.map(([lab, e]) => `<div class="tr"><span class="nm">${esc(lab)}</span><span class="ct">${e.n}<span class="mut" style="font-weight:600"> / ${h.length}</span></span><span class="bar"><i style="--w:${Math.round((e.n / mx) * 100)}%;--c:${e.c}"></i></span></div>`).join('')}</div>` : ''}
        <div class="hist">${h.slice(0, 6).map((x, i) => `<div class="hr" style="--i:${i}"><i class="dot" style="background:${x.c}"></i><span class="nm">${esc(x.l)}</span><span class="tm mut">${ago(x.at)}</span></div>`).join('')}</div>`
        : '<div class="empty mut">Your spins will show up here, with a tally of what comes up most.</div>'}
    </div>`
  }

  // ── Wheel gestures: flick to spin, tap to spin, drag to nudge ────────────
  function bindWheel() {
    const w = el.wheel
    const angAt = (e) => { const r = w.getBoundingClientRect(); return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) }
    w.addEventListener('pointerdown', (e) => {
      if (spin || e.target.closest('.hub')) return
      try { w.setPointerCapture(e.pointerId) } catch {}
      drag = { id: e.pointerId, a: angAt(e), th0: theta, moved: 0, samples: [{ t: performance.now(), th: theta }] }
    })
    w.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return
      const a = angAt(e)
      let da = a - drag.a
      if (da > Math.PI) da -= TAU; else if (da < -Math.PI) da += TAU
      drag.a = a; drag.moved += Math.abs(da)
      theta += da
      const now = performance.now()
      drag.samples.push({ t: now, th: theta }); while (drag.samples.length > 2 && now - drag.samples[0].t > 90) drag.samples.shift()
      tickCheck(now)
      draw(now)
    })
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return
      const d = drag; drag = null
      const now = performance.now(), s0 = d.samples[0]
      const v = s0 && now - s0.t > 5 ? (theta - s0.th) / ((now - s0.t) / 1000) : 0
      if (Math.abs(v) > 3.5) startSpin(v > 0 ? 1 : -1, Math.abs(v))
      else if (d.moved < 0.06 && e.type === 'pointerup') startSpin(1, 0)
      else { try { ctx.setState({ theta: mod(theta, TAU) }) } catch {} }
    }
    w.addEventListener('pointerup', end)
    w.addEventListener('pointercancel', end)
    w.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false })
  }
  function nudge(x) { if (!x) return; x.classList.remove('shake'); void x.offsetWidth; x.classList.add('shake'); later(() => x.classList.remove('shake'), 400) }

  // ── Sheets (swipe-down to dismiss) ───────────────────────────────────────
  let sheet = null
  function openSheet(html, foot, onClose) {
    closeSheet(true)
    stopConfetti()
    const layer = document.createElement('div')
    layer.className = 'layer'
    layer.innerHTML = `<div class="scrim" data-x="1"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"><span></span></div><div class="sbody">${html}</div>${foot ? `<div class="sfoot">${foot}</div>` : ''}</div>`
    app.appendChild(layer)
    const sh = layer.querySelector('.sheet')
    sheet = { layer, sh, onClose }
    void layer.offsetWidth
    layer.classList.add('open')
    layer.querySelector('.scrim').addEventListener('click', () => closeSheet())
    const gr = layer.querySelector('.grab')
    let sy = 0, dy = 0, on = false
    gr.addEventListener('pointerdown', (e) => { on = true; sy = e.clientY; dy = 0; sh.classList.add('drag'); try { gr.setPointerCapture(e.pointerId) } catch {} })
    gr.addEventListener('pointermove', (e) => { if (!on) return; dy = Math.max(0, e.clientY - sy); sh.style.transform = `translateY(${dy}px)` })
    const up = () => { if (!on) return; on = false; sh.classList.remove('drag'); sh.style.transform = ''; if (dy > 90) closeSheet() }
    gr.addEventListener('pointerup', up); gr.addEventListener('pointercancel', up)
    return layer
  }
  function closeSheet(instant) {
    if (!sheet) return
    const s = sheet; sheet = null
    try { s.onClose?.() } catch {}
    if (instant || reduced) { s.layer.remove(); return }
    s.layer.classList.remove('open')
    later(() => s.layer.remove(), 340)
  }

  // ── Editor ───────────────────────────────────────────────────────────────
  function openEditor(l, fresh) {
    if (!l || spin) return
    const before = JSON.stringify(strip(l))
    const layer = openSheet(`
      <h3>${fresh ? 'New wheel' : 'Edit wheel'}</h3>
      <label class="lbl mut" for="dw-name">Question</label>
      <input class="fld" id="dw-name" data-f="name" maxlength="60" enterkeyhint="done" autocomplete="off" placeholder="What should we decide?" value="${esc(l.name)}">
      <span class="lbl mut">Colors</span>
      <div class="pals" data-f="pals"></div>
      <span class="lbl mut" data-f="cnt"></span>
      <div class="opts" data-f="opts"></div>
      <div class="addr"><input class="fld" data-f="add" maxlength="200" enterkeyhint="enter" autocomplete="off" placeholder="Add an option…"><button class="btn pri" data-f="addb" aria-label="Add option">${svg(IC.plus, 18)}Add</button></div>
      <div class="tip mut">Paste several at once, separated by commas. Tap ×1 to make a slice bigger.</div>`,
    `<button class="btn sec dang" data-f="del">${svg(IC.trash, 17)}Delete</button><button class="btn pri grow" data-f="done">Done</button>`,
    () => {
      l.name = (l.name || '').trim() || 'Untitled wheel'
      if (JSON.stringify(strip(l)) !== before) { if (l.sample) l.sample = false; saveList(l, true) }
      if (lists.has(l.id)) { if (showing && !l.items.some((x) => x.id === showing.itemId)) showing = null; paintAll() }
    })
    const q = (f) => layer.querySelector(`[data-f="${f}"]`)
    const pals = q('pals'), opts = q('opts'), add = q('add')
    const live = () => { if (l.id === active && cv) { buildDisc(); draw(); paintHeader(); paintResult(showing ? 'won' : 'idle') } }
    function pPals() {
      pals.innerHTML = PAL_KEYS.map((k) => { const c = PALETTES[k].c; return `<button class="pal${l.pal === k ? ' on' : ''}" data-pal="${k}" aria-pressed="${l.pal === k}"><i class="mini" style="background:conic-gradient(${c.map((x, i) => `${x} ${(i / c.length) * 100}% ${((i + 1) / c.length) * 100}%`).join(',')})"></i>${PALETTES[k].name}</button>` }).join('')
    }
    function pOpts() {
      const cols = colorize(l.items, l.items, PALETTES[l.pal].c)
      q('cnt').textContent = `Options · ${l.items.length}`
      opts.innerHTML = l.items.map((it, i) => `<div class="opt" data-id="${it.id}"><i class="dot" style="background:${cols[i]}"></i><input class="fld" data-o="lab" maxlength="60" value="${esc(it.label)}" aria-label="Option ${i + 1}" autocomplete="off" enterkeyhint="done"><button class="wt${it.w > 1 ? ' hi' : ''}" data-o="w" aria-label="Slice size ${it.w}">×${it.w}</button><button class="rm mut" data-o="rm" aria-label="Remove ${esc(it.label)}">${svg(IC.x, 18)}</button></div>`).join('') || '<div class="empty mut">No options yet — add two or more to spin.</div>'
    }
    pPals(); pOpts()
    q('name').addEventListener('input', (e) => { l.name = e.target.value; if (l.id === active) el.title.textContent = l.name || 'Untitled wheel' })
    q('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add.focus() } })
    pals.addEventListener('click', (e) => { const b = e.target.closest('[data-pal]'); if (!b) return; l.pal = b.dataset.pal; pPals(); pOpts(); live() })
    opts.addEventListener('input', (e) => { const r = e.target.closest('.opt'); const it = r && l.items.find((x) => x.id === r.dataset.id); if (it) { it.label = e.target.value; live() } })
    opts.addEventListener('focusout', (e) => {
      const r = e.target.closest?.('.opt'); const it = r && l.items.find((x) => x.id === r.dataset.id)
      if (it && !it.label.trim()) { l.items = l.items.filter((x) => x !== it); pOpts(); live() }
    })
    opts.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur() } })
    opts.addEventListener('click', (e) => {
      const b = e.target.closest('[data-o]'); if (!b || b.dataset.o === 'lab') return
      const r = b.closest('.opt'); const it = l.items.find((x) => x.id === r.dataset.id); if (!it) return
      if (b.dataset.o === 'w') { it.w = it.w >= 3 ? 1 : it.w + 1; b.textContent = '×' + it.w; b.classList.toggle('hi', it.w > 1); live() }
      else { l.items = l.items.filter((x) => x !== it); if (outs[l.id]) outs[l.id] = outs[l.id].filter((x) => x !== it.id); pOpts(); live() }
    })
    function doAdd() {
      const parts = add.value.split(/[,\n;]/).map((s) => s.trim()).filter(Boolean)
      if (!parts.length) { nudge(add); return }
      const room = 60 - l.items.length
      if (room <= 0) { toast('A wheel holds up to 60 options'); return }
      for (const p of parts.slice(0, room)) l.items.push({ id: uid(), label: p.slice(0, 60), w: 1 })
      add.value = ''
      pOpts(); live()
      opts.lastElementChild?.scrollIntoView?.({ block: 'nearest' })
      add.focus()
    }
    add.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doAdd() } })
    q('addb').addEventListener('click', doAdd)
    q('done').addEventListener('click', () => closeSheet())
    const del = q('del')
    del.addEventListener('click', () => {
      if (!del.dataset.arm) { del.dataset.arm = '1'; del.innerHTML = `${svg(IC.trash, 17)}Tap to confirm`; later(() => { if (del.isConnected) { delete del.dataset.arm; del.innerHTML = `${svg(IC.trash, 17)}Delete` } }, 2600); return }
      const snap = { ...strip(l), id: l.id, items: l.items.map((x) => ({ ...x })) }
      const hs = hists.get(l.id)
      sheet.onClose = null
      closeSheet()
      removeLists([l.id])
      toast(`Deleted “${snap.name}”`, 'Undo', () => {
        lists.set(snap.id, snap); if (hs) { hists.set(snap.id, hs); queuePut('hist:' + snap.id, { items: hs }) }
        active = snap.id; saveList(snap, true); persistUi(); paintAll()
      })
    })
    if (fresh) later(() => { if (add.isConnected) add.focus() }, 360)
  }

  function removeLists(ids) {
    for (const id of ids) { lists.delete(id); hists.delete(id); delKey('list:' + id); delKey('hist:' + id); delete outs[id]; delete elimOn[id] }
    if (!lists.has(active)) { active = sorted()[0]?.id || null; showing = null }
    persistUi(); paintAll()
  }

  function openNew() {
    if (spin) return
    const layer = openSheet(`<h3>New wheel</h3><p class="mut" style="margin:-6px 0 14px;font-size:14.5px">Start from a ready-made wheel or a blank one.</p><div class="tpls">${tplCards()}</div>`,
      `<button class="btn pri grow" data-act="blank">${svg(IC.plus, 18)}Blank wheel</button>`)
    layer.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b) { e.stopPropagation(); handle(b) } })
  }
  function createFrom(t, openEdit) {
    const l = makeList(t, false)
    lists.set(l.id, l); active = l.id; showing = null
    saveList(l, true); persistUi()
    closeSheet(true)
    paintAll()
    if (openEdit) openEditor(l, true)
  }

  // ── Toast ────────────────────────────────────────────────────────────────
  let toastT = 0
  function toast(msg, act, fn) {
    app.querySelector('.toast')?.remove(); clearLater(toastT)
    const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status')
    t.innerHTML = `<span>${esc(msg)}</span>${act ? `<button>${esc(act)}</button>` : ''}`
    if (act) t.querySelector('button').addEventListener('click', () => { t.remove(); clearLater(toastT); fn?.() })
    app.appendChild(t)
    toastT = later(() => t.remove(), act ? 5200 : 2600)
  }

  // ── Actions ──────────────────────────────────────────────────────────────
  function handle(b) {
    const a = b.dataset.act
    const l = cur()
    if (a === 'spin') startSpin(1, 0)
    else if (a === 'pick') {
      if (spin || b.dataset.id === active) return
      active = b.dataset.id; showing = null; persistUi(); paintAll()
    } else if (a === 'new') openNew()
    else if (a === 'tpl') createFrom(TEMPLATES[Number(b.dataset.i)], false)
    else if (a === 'blank') createFrom({ name: 'My wheel', pal: PAL_KEYS[lists.size % PAL_KEYS.length], items: [] }, true)
    else if (a === 'edit') openEditor(l, false)
    else if (a === 'sound') { sound = !sound; if (sound) { audio(); blip(1200, 0.04, 0.06) } persistUi(); paintHeader() }
    else if (a === 'mode' && l && !spin) {
      const on = b.dataset.m === '1'
      if (!!elimOn[l.id] === on) return
      if (on) { elimOn[l.id] = true; outs[l.id] = [] } else { delete elimOn[l.id]; delete outs[l.id] }
      showing = null; persistUi(); buildDisc(); draw(); paintMode(); paintResult('idle')
    } else if (a === 'resetElim' && l) { outs[l.id] = []; showing = null; persistUi(); buildDisc(); draw(); paintResult('idle') }
    else if (a === 'shuffle' && l && !spin) {
      if (l.items.length < 3) { nudge(b); return }
      const it = l.items.slice()
      for (let i = it.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [it[i], it[j]] = [it[j], it[i]] }
      l.items = it; showing = null; saveList(l)
      buildDisc(); draw(); paintResult('idle'); toast('Order shuffled')
    } else if (a === 'drop' && l && showing) {
      const it = l.items.find((x) => x.id === showing.itemId); if (!it) return
      const idx = l.items.indexOf(it)
      l.items = l.items.filter((x) => x !== it); showing = null; if (l.sample) l.sample = false
      saveList(l); buildDisc(); draw(); paintResult('idle'); paintChips(); paintExamples()
      toast(`Removed “${it.label}”`, 'Undo', () => { if (!lists.has(l.id)) return; l.items.splice(Math.min(idx, l.items.length), 0, it); saveList(l); if (l.id === active) { buildDisc(); draw(); paintResult('idle') } })
    } else if (a === 'clearHist' && l) {
      const old = hists.get(l.id) || []
      hists.set(l.id, []); queuePut('hist:' + l.id, { items: [] }); paintBelow()
      toast('History cleared', 'Undo', () => { hists.set(l.id, old); queuePut('hist:' + l.id, { items: old }); if (l.id === active) paintBelow() })
    } else if (a === 'clearEx') {
      const ex = sorted().filter((x) => x.sample)
      const snaps = ex.map((x) => ({ ...x, items: x.items.map((i) => ({ ...i })) }))
      const hsnap = ex.map((x) => [x.id, hists.get(x.id)]).filter(([, h]) => h && h.length)
      removeLists(ex.map((x) => x.id))
      toast(ex.length === 1 ? 'Example removed' : 'Examples removed', 'Undo', () => {
        for (const s of snaps) { lists.set(s.id, s); saveList(s) }
        for (const [id, h] of hsnap) { hists.set(id, h); queuePut('hist:' + id, { items: h }) }
        flush(); if (!cur()) active = snaps[0]?.id || null; persistUi(); paintAll()
      })
    } else if (a === 'retry') boot()
  }
  app.addEventListener('click', (e) => {
    if (sheet && sheet.layer.contains(e.target)) return
    const b = e.target.closest('[data-act]'); if (!b || !app.contains(b)) return
    handle(b)
  })
  const onKey = (e) => {
    if (e.key === 'Escape' && sheet) { closeSheet(); return }
    if (sheet || e.target.closest?.('input,textarea,button')) return
    if ((e.key === ' ' || e.key === 'Enter') && cur()) { e.preventDefault(); startSpin(1, 0) }
  }
  document.addEventListener('keydown', onKey)

  // ── Lifecycle ────────────────────────────────────────────────────────────
  const offTheme = ctx.onThemeChange?.(() => { applyTheme(); buildDisc(); draw() })
  const offPause = ctx.onPause?.(() => {
    if (spin) finishSpin(true)
    stopConfetti(); bulbMode = 'idle'
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
    flush(); draw()
  })
  const offResume = ctx.onResume?.(() => { layout(); draw(); if (dirty.size) flush() })
  ctx.onCleanup(() => {
    alive = false
    if (spin) { spin = null }
    flush()
    if (raf) cancelAnimationFrame(raf)
    for (const t of timers) clearTimeout(t)
    timers.clear()
    stopConfetti()
    ro.disconnect()
    document.removeEventListener('keydown', onKey)
    try { ac?.close() } catch {}
    offTheme?.(); offPause?.(); offResume?.()
  })

  // ── Boot: load lists + histories from ctx.store, seed examples once ─────
  async function boot() {
    el.main.innerHTML = `<div class="stage"><div class="sk" style="width:${S}px;height:${S}px;border-radius:50%"></div></div><div class="sk" style="height:104px;margin-top:18px"></div>`
    let rows
    try { rows = await ctx.store.list() } catch (err) {
      if (!alive) return
      lists = new Map(); active = null
      paintHeader()
      el.chips.innerHTML = ''
      el.main.innerHTML = `<div class="err"><b>Couldn't load your wheels</b><p class="mut">${esc(err?.message || 'Storage is unavailable right now.')}</p><button class="btn pri" data-act="retry">${svg(IC.reset, 18)}Retry</button></div>`
      return
    }
    if (!alive) return
    lists = new Map()
    for (const r of rows || []) {
      const k = String(r?.key || '')
      if (k.startsWith('list:')) { const l = normList(k.slice(5), r.value); if (l) lists.set(l.id, l) }
      else if (k.startsWith('hist:')) { const v = r.value; if (v && Array.isArray(v.items)) hists.set(k.slice(5), v.items.filter((x) => x && typeof x.l === 'string').slice(0, 40).map((x) => ({ l: x.l, c: /^#[0-9a-f]{6}$/i.test(x.c) ? x.c : '#ff3d5a', at: Number(x.at) || Date.now() }))) }
      else if (k === 'seeded') seededFlag = true
    }
    if (!lists.size && !seededFlag) {
      for (const i of EXAMPLES) { const l = makeList(TEMPLATES[i], true); l.createdAt += i; lists.set(l.id, l); saveList(l) }
      queuePut('seeded', { at: Date.now() })
      flush()
      seededFlag = true
    }
    if (!lists.has(active)) active = sorted()[0]?.id || null
    for (const id of Object.keys(outs)) if (!lists.has(id)) delete outs[id]
    if (showing && !lists.has(showing.listId)) showing = null
    persistUi()
    layout()
    paintAll()
  }
  layout()
  await boot()
}
