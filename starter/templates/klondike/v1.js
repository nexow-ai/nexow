// nexow:mobile-ready
// Solitaire — Klondike on a claret card-room felt. Draw 1 or Draw 3, drag a card (or a run)
// anywhere, or just tap it and it goes to the best spot. Unlimited undo, hints, auto-flip,
// Windows-style scoring, an Auto-finish button once every card is revealed, and the classic
// bouncing-cards cascade when you win.
// ctx.state: { game, draw, coached }  (the deal in progress, so a reload resumes instantly)
// ctx.store: 'game' (durable copy of the deal in progress, written cold), 'stats:d1', 'stats:d3',
//            'recent' (last 20 finished games)
// ctx.usage: wins / best time per mode — a leaderboard shows only when the widget is published.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'kld'
  root.innerHTML = ''

  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const NUM = new Intl.NumberFormat('en-US')
  const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const svg = (inner, size = 20) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    bulb: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
    trophy: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>',
    recycle: '<path d="M3 12a9 9 0 0 1 15.4-6.4L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.4 6.4L3 16"/><path d="M3 21v-5h5"/>',
    restart: '<path d="M3 12a9 9 0 1 0 2.6-6.4"/><path d="M3 4v5h5"/>',
    chev: '<path d="M9 6l6 6-6 6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>'
  }
  const SUIT = [
    // spade, heart, club, diamond — 0/2 black, 1/3 red
    'M12 2C9 6 3.5 9.5 3.5 13.6c0 2.7 2.1 4.6 4.6 4.6 1.4 0 2.6-.6 3.3-1.5-.3 1.9-1.1 3.4-2.6 4.8h6.4c-1.5-1.4-2.3-2.9-2.6-4.8.7.9 1.9 1.5 3.3 1.5 2.5 0 4.6-1.9 4.6-4.6C20.5 9.5 15 6 12 2z',
    'M12 21.2s-7.6-4.7-9.7-9.5C.8 8.1 3 4.4 6.7 4.4c2.2 0 3.7 1.2 5.3 3.2 1.6-2 3.1-3.2 5.3-3.2 3.7 0 5.9 3.7 4.4 7.3-2.1 4.8-9.7 9.5-9.7 9.5z',
    'M12 2.4a4.4 4.4 0 0 0-4.1 6A4.4 4.4 0 1 0 10.8 16c-.3 2-1.1 3.6-2.6 5.1h7.6c-1.5-1.5-2.3-3.1-2.6-5.1a4.4 4.4 0 1 0 2.9-7.6 4.4 4.4 0 0 0-4.1-6z',
    'M12 1.8l8.2 10.2L12 22.2 3.8 12z'
  ]
  const RANKS = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']
  const SUIT_NAME = ['spades', 'hearts', 'clubs', 'diamonds']
  const suitOf = (c) => (c / 13) | 0
  const rankOf = (c) => (c % 13) + 1
  const red = (c) => suitOf(c) % 2 === 1
  const name = (c) => `${RANKS[rankOf(c)]}${['♠', '♥', '♣', '♦'][suitOf(c)]}︎`
  const suitSvg = (s, cls) => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${SUIT[s]}" fill="currentColor"/></svg>`
  const fmt = (ms) => {
    const s = Math.max(0, Math.floor((ms || 0) / 1000)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`
  }
  const plural = (k, one, many) => `${NUM.format(k)} ${k === 1 ? one : many}`

  // ── Timers & the single rAF loop (win cascade only, idle otherwise) ──────
  let alive = true
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  let raf = 0
  let cascade = null
  function loop(now) {
    if (cascade) stepCascade(now)
    raf = cascade && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  const kick = () => { if (!raf && !ctx.paused && alive) raf = requestAnimationFrame(loop) }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.kld{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important}
#root.kld *{overflow-wrap:normal}
#root.kld svg,#root.kld canvas{max-height:none!important;max-width:none!important}
#kld-app{--cl:#9e1f4a;--cl2:#c23a66;--gold:#e2ad4f;--gold2:#f5cf86;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;overflow:clip;color:var(--tx);background:var(--page);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#kld-app.light{--page:color-mix(in srgb,var(--tbg) 78%,#f1e6dc);--card:color-mix(in srgb,var(--tbg) 96%,#f7ece4);--line:rgba(80,20,40,.09);--shadow:0 1px 2px rgba(80,20,40,.07),0 12px 28px -14px rgba(80,20,40,.32);
  --felt1:#b02a57;--felt2:#7a1838;--felt3:#5c0f29;--soft:rgba(158,31,74,.08);--pri:var(--cl);--pritx:#fff;--face:#fffdf9;--fred:#d02944;--fblk:#1d1a24;--fline:rgba(40,10,20,.14)}
#kld-app.dark{--cl:#e2537f;--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 90%,#e2537f);--line:rgba(255,255,255,.08);--shadow:none;
  --felt1:#4f1730;--felt2:#2e0b1b;--felt3:#1d0610;--soft:rgba(226,83,127,.11);--pri:var(--gold);--pritx:#2c1500;--face:#efe8dd;--fred:#c4243f;--fblk:#1f1b22;--fline:rgba(0,0,0,.25)}
#kld-app .mut{color:color-mix(in srgb,var(--tx) 56%,transparent)}
#kld-app button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s}
#kld-app button:active{transform:scale(.96)}
#kld-app button:disabled{opacity:.38}
#kld-app .top{flex:0 0 auto;padding:12px 16px 8px;display:flex;flex-direction:column;gap:10px}
#kld-app .hd{display:flex;align-items:center;gap:11px;min-height:44px}
#kld-app .logo{position:relative;width:40px;height:40px;flex:0 0 40px}
#kld-app .logo i{position:absolute;left:11px;top:5px;width:20px;height:28px;border-radius:5px;background:var(--face);border:1px solid var(--fline);box-shadow:0 2px 5px rgba(60,10,30,.25);transform-origin:50% 120%}
#kld-app .logo i:nth-child(1){transform:rotate(-20deg);background:linear-gradient(150deg,var(--cl2),var(--cl))}
#kld-app .logo i:nth-child(2){transform:rotate(0deg);background:linear-gradient(150deg,#f3c574,#d99a33)}
#kld-app .logo i:nth-child(3){transform:rotate(20deg);display:grid;place-items:center;color:var(--fred)}
#kld-app .logo i svg{width:12px;height:12px}
#kld-app .ttl{flex:1;min-width:0;display:flex;flex-direction:column}
#kld-app .ttl b{font-size:22px;font-weight:850;letter-spacing:-.03em;line-height:1.1}
#kld-app .ttl span{font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root.kld #kld-app .ib{width:44px;height:44px;min-width:44px;min-height:44px;flex:0 0 44px;border-radius:14px;display:grid;place-items:center;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);font-size:15px;color:var(--cl)}
#kld-app .meters{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
#kld-app .meters div{display:flex;align-items:baseline;justify-content:center;gap:6px;padding:7px 8px;border-radius:13px;background:var(--soft);white-space:nowrap;min-width:0}
#kld-app .meters span{font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em}
#kld-app .meters b{font-size:17px;font-weight:820;letter-spacing:-.01em}
#kld-app .meters b.bump{animation:kld-bump .4s ease}
#kld-app .felt{position:relative;flex:1 1 auto;min-height:0;margin:0 6px;border-radius:24px;overflow:hidden;touch-action:none;-webkit-user-select:none;user-select:none;
  background:radial-gradient(120% 70% at 50% 0%,var(--felt1),var(--felt2) 62%,var(--felt3));box-shadow:inset 0 0 0 1px rgba(255,255,255,.06),inset 0 -30px 60px -30px rgba(0,0,0,.35)}
#kld-app .felt::before{content:"";position:absolute;inset:0;opacity:.07;pointer-events:none;
  background:repeating-linear-gradient(45deg,#fff 0 1px,transparent 1px 9px),repeating-linear-gradient(-45deg,#fff 0 1px,transparent 1px 9px)}
#kld-app.light .felt{box-shadow:0 18px 36px -20px rgba(92,15,41,.6),inset 0 0 0 1px rgba(255,255,255,.08)}
#kld-app .tbl{position:absolute;inset:10px 7px;z-index:1}
#kld-app .mark{position:absolute;left:50%;bottom:22px;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:6px;color:var(--gold2);opacity:.2;pointer-events:none;white-space:nowrap}
#kld-app .mark .ring{display:flex;align-items:center;gap:10px;padding:9px 20px;border:1.5px solid currentColor;border-radius:999px;font-size:12px;font-weight:800;letter-spacing:.32em;text-indent:.32em}
#kld-app .mark .ring svg{width:13px;height:13px}
#kld-app.compact .mark{display:none}
#kld-app .mark{transition:opacity .25s}
#kld-app .felt.tst .mark{opacity:0}
#kld-app .slot{position:absolute;left:0;top:0;width:var(--cw);height:var(--ch);border-radius:calc(var(--cw) * .13);border:1.5px solid rgba(255,255,255,.17);background:rgba(0,0,0,.13);display:grid;place-items:center;color:rgba(255,255,255,.24);font-weight:800;font-size:calc(var(--cw) * .36);transition:box-shadow .15s,border-color .15s}
#kld-app .slot svg{width:calc(var(--cw) * .42);height:calc(var(--cw) * .42)}
#kld-app .slot.stk{cursor:pointer}
#kld-app .slot.tgt{border-color:var(--gold2);box-shadow:0 0 0 3px color-mix(in srgb,var(--gold) 45%,transparent)}
#kld-app .slot.hint{border-color:var(--gold2);color:var(--gold2);box-shadow:0 0 0 3px var(--gold2),0 0 18px 2px color-mix(in srgb,var(--gold) 70%,transparent);animation:kld-glow 1s ease-in-out 2}
#kld-app .cd{position:absolute;left:0;top:0;width:var(--cw);height:var(--ch);perspective:600px;transition:transform .26s cubic-bezier(.25,.8,.3,1);will-change:transform;cursor:pointer}
#kld-app .cd.ins{transition:none}
#kld-app .cd .in{position:absolute;inset:0;transform-style:preserve-3d;transition:transform .3s ease;transform:rotateY(180deg)}
#kld-app .cd.up .in{transform:none}
#kld-app .cd .fc,#kld-app .cd .bk{position:absolute;inset:0;border-radius:calc(var(--cw) * .13);backface-visibility:hidden;-webkit-backface-visibility:hidden}
#kld-app .cd .fc{background:var(--face);border:1px solid var(--fline);box-shadow:0 1px 2px rgba(20,0,10,.28),0 3px 8px -4px rgba(20,0,10,.35);color:var(--fblk);overflow:hidden}
#kld-app .cd.r .fc{color:var(--fred)}
#kld-app .cd .bk{transform:rotateY(180deg);border:1px solid rgba(0,0,0,.25);box-shadow:0 1px 2px rgba(20,0,10,.3),inset 0 0 0 calc(var(--cw) * .06) var(--face),inset 0 0 0 calc(var(--cw) * .085) rgba(226,173,79,.8);
  background:repeating-linear-gradient(45deg,rgba(245,207,134,.32) 0 1px,transparent 1px 6px),repeating-linear-gradient(-45deg,rgba(245,207,134,.32) 0 1px,transparent 1px 6px),radial-gradient(circle at 50% 50%,#d64a77,#8d1840 75%)}
#kld-app .cd .bk::after{content:"";position:absolute;left:50%;top:50%;width:calc(var(--cw) * .3);height:calc(var(--cw) * .3);transform:translate(-50%,-50%) rotate(45deg);border:1.5px solid rgba(245,207,134,.9);border-radius:3px;background:rgba(141,24,64,.7)}
#kld-app .cd .rk{position:absolute;left:calc(var(--cw) * .07);top:calc(var(--cw) * .03);font-size:calc(var(--cw) * .36);font-weight:800;letter-spacing:-.06em;line-height:1.05}
#kld-app .cd .s1{position:absolute;right:calc(var(--cw) * .07);top:calc(var(--cw) * .08);width:calc(var(--cw) * .3);height:calc(var(--cw) * .3)}
#kld-app .cd .s2{position:absolute;left:50%;top:60%;width:calc(var(--cw) * .58);height:calc(var(--cw) * .58);transform:translate(-50%,-50%)}
#kld-app .cd .ct{position:absolute;left:14%;right:14%;top:34%;bottom:9%;border-radius:calc(var(--cw) * .08);display:grid;place-items:center;
  background:linear-gradient(160deg,color-mix(in srgb,currentColor 12%,transparent),color-mix(in srgb,var(--gold) 26%,transparent));border:1px solid color-mix(in srgb,currentColor 22%,transparent)}
#kld-app .cd .ct b{font-family:Georgia,"Times New Roman",serif;font-size:calc(var(--cw) * .46);font-weight:700;line-height:1}
#kld-app .cd .ct svg{position:absolute;right:6%;bottom:5%;width:calc(var(--cw) * .2);height:calc(var(--cw) * .2)}
#kld-app .cd.drag{transition:none;z-index:400!important}
#kld-app .cd.drag .fc{box-shadow:0 14px 26px -8px rgba(10,0,5,.6)}
#kld-app .cd.lift .fc{box-shadow:0 10px 20px -8px rgba(10,0,5,.55)}
#kld-app .cd.hint .fc{box-shadow:0 0 0 3px var(--gold2),0 0 18px 2px color-mix(in srgb,var(--gold) 70%,transparent);animation:kld-glow 1s ease-in-out 2}
#kld-app .cd.tgt .fc{box-shadow:0 0 0 3px var(--gold2)}
#kld-app .cd.shk .in{animation:kld-shk .32s ease}
#kld-app .cd.land .fc{animation:kld-land .45s ease}
#kld-app .cnt{position:absolute;left:0;top:0;z-index:90;min-width:22px;height:20px;padding:0 6px;border-radius:10px;display:grid;place-items:center;font-size:11.5px;font-weight:850;background:var(--gold);color:#3a1d00;box-shadow:0 2px 6px rgba(0,0,0,.3);pointer-events:none;transition:opacity .2s}
#kld-app .fx{position:absolute;inset:0;pointer-events:none;z-index:500}
#kld-app .plus{position:absolute;font-size:15px;font-weight:900;color:var(--gold2);text-shadow:0 1px 4px rgba(0,0,0,.5);animation:kld-plus .9s ease-out both;white-space:nowrap}
#kld-app .dock{flex:0 0 auto;display:grid;grid-template-columns:repeat(4,1fr);gap:8px;padding:10px 16px max(16px,env(safe-area-inset-bottom))}
#root.kld #kld-app .tl{position:relative;min-height:58px;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;border-radius:17px;font-size:12.5px;font-weight:720;white-space:nowrap;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);color:color-mix(in srgb,var(--tx) 80%,transparent)}
#kld-app .tl svg{color:var(--cl)}
#root.kld #kld-app .tl.go{background:var(--pri);color:var(--pritx);border-color:transparent;animation:kld-pulse 1.6s ease-in-out infinite}
#kld-app .tl.go svg{color:currentColor}
#kld-app .dock .tl[data-act=auto]:not(.go){opacity:.6}
#kld-app .tl em{position:absolute;top:6px;right:calc(50% - 25px);min-width:18px;height:18px;padding:0 5px;border-radius:9px;font-style:normal;font-size:11px;font-weight:850;display:grid;place-items:center;background:var(--soft);color:var(--cl)}
#kld-app .toast{position:absolute;left:50%;bottom:calc(84px + max(16px,env(safe-area-inset-bottom)));transform:translate(-50%,10px);opacity:0;z-index:600;width:max-content;max-width:calc(100% - 32px)!important;padding:10px 16px;border-radius:14px;font-size:14px;font-weight:650;text-align:center;background:#1c0d14;color:#fbe9ef;box-shadow:0 10px 30px -10px rgba(0,0,0,.5);transition:opacity .25s,transform .25s;pointer-events:none}
#kld-app.dark .toast{background:#f6e7ec;color:#2a0d18}
#kld-app .toast.on{opacity:1;transform:translate(-50%,0)}
#kld-app .cv{position:absolute;inset:0;width:100%;height:100%;z-index:550;pointer-events:auto}
#kld-app .layer{position:absolute;inset:0;z-index:700;display:flex;flex-direction:column;justify-content:flex-end}
#kld-app .scrim{position:absolute;inset:0;background:rgba(30,5,15,.45);opacity:0;transition:opacity .28s}
#root.kld #kld-app .sheet{max-width:none!important;max-height:90%!important}
#kld-app .sheet{position:relative;width:100%;overflow:auto;overscroll-behavior:contain;background:var(--card);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding:0 18px max(18px,env(safe-area-inset-bottom))}
#kld-app.light .sheet{background:#fffcfa}
#kld-app .layer.open .scrim{opacity:1}
#kld-app .layer.open .sheet{transform:translateY(0)}
#kld-app .sheet.drag{transition:none}
#kld-app .grab{display:flex;justify-content:center;padding:8px 0 10px;touch-action:none}
#kld-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#kld-app .sheet h3{margin:4px 0 4px;font-size:23px;font-weight:850;letter-spacing:-.02em}
#kld-app .sheet p{margin:0 0 14px;font-size:14.5px;line-height:1.4}
#kld-app .ctr{text-align:center}
#root.kld #kld-app .opt{width:100%;display:flex;align-items:center;gap:12px;min-height:66px;padding:10px 14px;border-radius:18px;background:var(--soft);margin-bottom:8px;text-align:left;font-size:16px}
#kld-app .opt .fan{position:relative;width:38px;height:36px;flex:0 0 38px}
#kld-app .opt .fan i{position:absolute;top:3px;width:20px;height:28px;border-radius:4px;background:var(--face);border:1px solid var(--fline);box-shadow:0 1px 3px rgba(0,0,0,.2)}
#kld-app .opt .fan i.b{background:linear-gradient(150deg,var(--cl2),var(--cl))}
#kld-app .opt .tx{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
#kld-app .opt .tx b{font-size:16px;font-weight:780}
#kld-app .opt .tx small{font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#kld-app .opt .ck{width:24px;height:24px;border-radius:50%;flex:0 0 24px;display:grid;place-items:center;color:var(--pritx);background:var(--pri);font-size:13px;font-weight:900}
#root.kld #kld-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:52px;min-width:44px;padding:0 22px;border-radius:16px;font-size:16px;font-weight:760;white-space:nowrap;width:100%}
#kld-app .btn.pri{color:var(--pritx);background:var(--pri);box-shadow:0 12px 24px -12px color-mix(in srgb,var(--pri) 90%,transparent)}
#kld-app .btn.sec{background:var(--soft)}
#kld-app .acts{display:flex;flex-direction:column;gap:8px;margin-top:8px}
#kld-app .big{font-size:54px;font-weight:900;letter-spacing:-.04em;line-height:1;margin:6px 0 6px;color:var(--cl)}
#kld-app .badge{display:inline-flex;align-items:center;gap:6px;margin:4px 4px 12px;padding:5px 12px;border-radius:999px;font-size:13px;font-weight:800;color:#3a1d00;background:var(--gold)}
#kld-app .facts{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:6px 0 14px}
#kld-app .facts div{background:var(--soft);border-radius:14px;padding:10px 6px;min-width:0}
#kld-app .facts b{display:block;font-size:19px;font-weight:850;white-space:nowrap}
#kld-app .facts span{font-size:11.5px;white-space:nowrap}
#kld-app .seg{position:relative;display:grid;grid-template-columns:1fr 1fr;padding:4px;border-radius:16px;background:var(--soft);margin:2px 0 14px}
#kld-app .seg .pill{position:absolute;top:4px;bottom:4px;left:4px;width:calc((100% - 8px) / 2);border-radius:12px;background:var(--card);box-shadow:var(--shadow);border:1px solid var(--line);transform:translateX(calc(var(--k) * 100%));transition:transform .3s cubic-bezier(.3,.9,.3,1.05)}
#kld-app.light .seg .pill{background:#fff}
#root.kld #kld-app .seg button{position:relative;z-index:1;min-height:38px;min-width:0;font-size:14.5px;font-weight:720;border-radius:12px;white-space:nowrap}
#kld-app .seg button[aria-pressed=false]{color:color-mix(in srgb,var(--tx) 60%,transparent)}
#kld-app .sgrid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:14px}
#kld-app .sgrid div{background:var(--soft);border-radius:15px;padding:11px 10px 10px;min-width:0}
#kld-app .sgrid span{display:block;font-size:11.5px;font-weight:700;white-space:nowrap}
#kld-app .sgrid b{display:block;font-size:21px;font-weight:850;letter-spacing:-.02em;margin-top:3px;white-space:nowrap}
#kld-app h4{margin:4px 0 8px;font-size:14.5px;font-weight:780;display:flex;align-items:center;gap:8px}
#kld-app .rr{display:flex;align-items:center;gap:10px;min-height:44px;border-top:1px solid var(--line);animation:kld-in .35s ease both;animation-delay:calc(var(--i) * 40ms)}
#kld-app h4+.rr{border-top:0}
#kld-app .rr .tag{font-size:11.5px;font-weight:800;padding:3px 8px;border-radius:8px;color:var(--cl);background:var(--soft);white-space:nowrap}
#kld-app .rr .w{flex:1;min-width:0;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#kld-app .rr b{font-size:15px;font-weight:800;white-space:nowrap}
#kld-app .rr .rkn{width:24px;height:24px;flex:0 0 24px;border-radius:50%;display:grid;place-items:center;font-weight:850;font-size:12.5px;background:var(--soft)}
#kld-app .rr .rkn.m0{background:var(--gold);color:#3a1d00}
#root.kld #kld-app .rr.me{max-width:none!important;background:var(--soft);border-radius:12px;padding:0 8px;margin:0 -8px;border-top-color:transparent}
#kld-app .rr.me+.rr{border-top-color:transparent}
#kld-app .warn{display:flex;align-items:center;gap:10px;padding:6px 6px 6px 12px;border-radius:14px;background:color-mix(in srgb,#e5484d 12%,transparent);font-size:13px;font-weight:600;line-height:1.3}
#kld-app .warn span{flex:1;min-width:0}
#root.kld #kld-app .warn button{min-height:36px;min-width:0;padding:0 12px;border-radius:10px;font-size:13.5px;font-weight:800;background:var(--card);border:1px solid var(--line);white-space:nowrap;display:flex;align-items:center;gap:6px;color:var(--cl)}
#kld-app.compact .warn{display:none}
#kld-app .empty{font-size:14px;line-height:1.4;padding:6px 0 10px}
#kld-app .err{font-size:13.5px;line-height:1.4;padding:8px 0}
#kld-app .err .btn{margin-top:8px;min-height:44px}
#kld-app [hidden]{display:none!important}
/* Compact (a short dashboard card): no header text or dock, a slim bar with the essentials */
#kld-app .mini{display:none}
#kld-app.compact .top{padding:6px 8px 6px;gap:0}
#kld-app.compact .hd,#kld-app.compact .meters,#kld-app.compact .dock{display:none}
#kld-app.compact .mini{display:flex;align-items:center;gap:6px;min-height:34px}
#kld-app.compact .mini .st{flex:1;min-width:0;display:flex;gap:10px;font-size:12.5px;font-weight:700;white-space:nowrap;overflow:hidden}
#kld-app.compact .mini .st b{font-weight:850}
#kld-app.compact .mini .nm{font-weight:850;font-size:14px;color:var(--cl);letter-spacing:-.02em}
#root.kld #kld-app.compact .mini button{min-height:32px;height:32px;min-width:32px;width:32px;flex:0 0 32px;border-radius:10px;display:grid;place-items:center;background:var(--soft);color:var(--cl);padding:0;font-size:12px}
#kld-app.compact .mini button svg{width:17px;height:17px}
#root.kld #kld-app.compact .mini button.go{width:auto;padding:0 10px;background:var(--pri);color:var(--pritx);font-weight:800;gap:4px;display:flex}
#kld-app.compact .felt{margin:0 6px 6px;border-radius:18px}
#kld-app.compact .tbl{inset:7px 6px}
#kld-app.compact .toast{bottom:14px;font-size:13px;padding:8px 12px}
@keyframes kld-shk{20%,60%{transform:translateX(-4px)}40%,80%{transform:translateX(4px)}}
@keyframes kld-glow{50%{box-shadow:0 0 0 3px var(--gold2),0 0 26px 6px color-mix(in srgb,var(--gold) 80%,transparent)}}
@keyframes kld-land{0%{filter:brightness(1.25)}100%{filter:none}}
@keyframes kld-plus{0%{opacity:0;transform:translate(-50%,4px) scale(.8)}20%{opacity:1;transform:translate(-50%,-6px) scale(1.06)}100%{opacity:0;transform:translate(-50%,-34px)}}
@keyframes kld-bump{40%{transform:scale(1.18);color:var(--cl)}}
@keyframes kld-pulse{50%{box-shadow:0 0 0 6px color-mix(in srgb,var(--pri) 25%,transparent)}}
@keyframes kld-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){#kld-app .cd,#kld-app .cd .in{transition-duration:.01s!important}#kld-app *{animation-duration:.01s!important;animation-iteration-count:1!important}}
`
  root.appendChild(style)

  const app = document.createElement('div')
  app.id = 'kld-app'
  root.appendChild(app)
  let compact = false
  function applyTheme() {
    const c = ctx.theme?.colors || {}
    app.className = (ctx.theme?.dark ? 'dark' : 'light') + (compact ? ' compact' : '')
    app.style.setProperty('--tbg', c.background || (ctx.theme?.dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (ctx.theme?.dark ? '#e5e5e5' : '#171717'))
  }
  applyTheme()
  const offTheme = ctx.onThemeChange?.(() => applyTheme())

  // ── Static frame (painted before any await) ───────────────────────────────
  app.innerHTML = `
<div class="top">
  <div class="hd">
    <div class="logo" aria-hidden="true"><i></i><i></i><i>${suitSvg(1, '')}</i></div>
    <div class="ttl"><b>Solitaire</b><span class="mut" data-sub>Klondike</span></div>
    <button class="ib" data-act="stats" aria-label="Statistics">${svg(IC.trophy, 21)}</button>
  </div>
  <div class="meters">
    <div><span class="mut">Score</span><b data-m="score">0</b></div>
    <div><span class="mut">Moves</span><b data-m="moves">0</b></div>
    <div><span class="mut">Time</span><b data-m="time">0:00</b></div>
  </div>
  <div class="warn" hidden><span>Couldn't load your saved game and stats.</span><button data-act="retry">${svg(IC.restart, 15)}Retry</button></div>
  <div class="mini">
    <span class="nm">Solitaire</span>
    <div class="st"><span class="mut">Moves <b data-m="moves">0</b></span><span class="mut"><b data-m="time">0:00</b></span></div>
    <button data-act="auto" class="go" hidden aria-label="Auto-finish">${svg(IC.bolt, 15)}Finish</button>
    <button data-act="undo" aria-label="Undo">${svg(IC.undo)}</button>
    <button data-act="new" aria-label="New game">${svg(IC.plus)}</button>
  </div>
</div>
<div class="felt"><div class="mark" aria-hidden="true"><div class="ring">${suitSvg(0, '')}KLONDIKE${suitSvg(1, '')}</div></div><div class="tbl" aria-label="Solitaire table"></div></div>
<div class="dock">
  <button class="tl" data-act="undo">${svg(IC.undo, 21)}Undo</button>
  <button class="tl" data-act="hint">${svg(IC.bulb, 21)}Hint</button>
  <button class="tl" data-act="auto">${svg(IC.bolt, 21)}<span data-autol>Auto</span></button>
  <button class="tl" data-act="new">${svg(IC.plus, 21)}New</button>
</div>
<div class="toast" role="status" aria-live="polite"></div>`
  const $ = (s) => app.querySelector(s)
  const $$ = (s) => [...app.querySelectorAll(s)]
  const felt = $('.felt')
  const tbl = $('.tbl')
  const toastEl = $('.toast')
  const fx = document.createElement('div'); fx.className = 'fx'


  let toastT = 0
  function toast(msg, ms = 2200) {
    toastEl.textContent = msg; toastEl.classList.add('on'); felt.classList.add('tst')
    clearTimeout(toastT); toastT = setTimeout(() => { toastEl.classList.remove('on'); felt.classList.remove('tst') }, ms)
  }

  // ── Deal engine ───────────────────────────────────────────────────────────
  function rng(seed) {
    let a = seed >>> 0
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  }
  function deal(seed, draw) {
    const r = rng(seed)
    const deck = Array.from({ length: 52 }, (_, i) => i)
    for (let i = 51; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]] }
    const t = [[], [], [], [], [], [], []]
    let k = 0
    for (let row = 0; row < 7; row++) for (let col = row; col < 7; col++) t[col].push(deck[k++])
    return {
      v: 1, seed, draw, stock: deck.slice(k).reverse(), waste: [], f: [[], [], [], []], t, td: [0, 1, 2, 3, 4, 5, 6],
      moves: 0, score: 0, ms: 0, run: 0, passes: 0, counted: false, done: false, at: Date.now()
    }
  }
  function sanitize(g) {
    try {
      if (!g || g.v !== 1 || !Array.isArray(g.t) || g.t.length !== 7 || !Array.isArray(g.f) || g.f.length !== 4) return null
      const all = [...g.stock, ...g.waste, ...g.f.flat(), ...g.t.flat()]
      if (all.length !== 52 || new Set(all).size !== 52 || all.some((c) => !Number.isInteger(c) || c < 0 || c > 51)) return null
      if (!Array.isArray(g.td) || g.td.length !== 7 || g.td.some((n, i) => n < 0 || n > g.t[i].length)) return null
      return { ...g, draw: g.draw === 3 ? 3 : 1, run: 0, moves: g.moves | 0, score: g.score | 0, ms: Math.max(0, +g.ms || 0) }
    } catch { return null }
  }
  const clone = (g) => ({ ...g, stock: g.stock.slice(), waste: g.waste.slice(), f: g.f.map((p) => p.slice()), t: g.t.map((p) => p.slice()), td: g.td.slice() })

  // ── Rules ─────────────────────────────────────────────────────────────────
  const top = (p) => p[p.length - 1]
  function canFound(c, fi) {
    const p = game.f[fi]
    if (!p.length) return rankOf(c) === 1
    const tc = top(p)
    return suitOf(tc) === suitOf(c) && rankOf(c) === rankOf(tc) + 1
  }
  function canTab(c, ti) {
    const p = game.t[ti]
    if (!p.length) return rankOf(c) === 13
    if (game.td[ti] >= p.length) return false
    const tc = top(p)
    return red(tc) !== red(c) && rankOf(c) === rankOf(tc) - 1
  }
  // where a card lives: { kind: 'stock'|'waste'|'f'|'t', i, idx }
  function locate(c) {
    let idx = game.stock.indexOf(c); if (idx >= 0) return { kind: 'stock', i: 0, idx }
    idx = game.waste.indexOf(c); if (idx >= 0) return { kind: 'waste', i: 0, idx }
    for (let i = 0; i < 4; i++) { idx = game.f[i].indexOf(c); if (idx >= 0) return { kind: 'f', i, idx } }
    for (let i = 0; i < 7; i++) { idx = game.t[i].indexOf(c); if (idx >= 0) return { kind: 't', i, idx } }
    return null
  }
  const pileOf = (loc) => loc.kind === 'stock' ? game.stock : loc.kind === 'waste' ? game.waste : loc.kind === 'f' ? game.f[loc.i] : game.t[loc.i]
  // the cards that travel when you pick `c` up (a face-up run in the tableau, else just the top)
  function grabbable(c) {
    const loc = locate(c); if (!loc) return null
    const p = pileOf(loc)
    if (loc.kind === 'stock') return null
    if (loc.kind === 't') { if (loc.idx < game.td[loc.i]) return null; return { loc, cards: p.slice(loc.idx) } }
    if (loc.idx !== p.length - 1) return null
    return { loc, cards: [c] }
  }

  // ── Game state, history, persistence ──────────────────────────────────────
  const S = ctx.state || {}
  let drawMode = S.draw === 3 ? 3 : 1
  let game = null
  let hist = []
  let busy = false // during deal / auto-finish
  let stats = { d1: null, d3: null }
  let recent = []
  let storeOk = true
  let storeT = 0

  const blankStats = () => ({ played: 0, won: 0, bestMs: 0, bestMoves: 0, bestScore: 0, streak: 0, bestStreak: 0 })
  // Stats are only written once the saved copy has loaded: a change made before that (slow or
  // failed load) is queued and replayed onto the real numbers, never written over them.
  let statsReady = false
  let pend = []
  let needRecord = false
  function editStats(k, fn) {
    const st = stats[k] || blankStats(); fn(st); stats[k] = st
    if (statsReady) ctx.store?.put('stats:' + k, st).catch(() => {})
    else pend.push({ k, fn })
  }
  function addRecent(item) {
    recent = [item, ...recent].slice(0, 20)
    if (statsReady) ctx.store?.put('recent', { items: recent }).catch(() => {})
    else pend.push({ k: 'recent', item })
  }
  // one usage row per player, so it always carries both modes (a Draw 3 win must not erase Draw 1)
  function recordUsage() {
    if (!statsReady) { needRecord = true; return }
    needRecord = false
    const row = {}
    for (const d of [1, 3]) { const st = stats['d' + d]; if (st?.won) { row['wins' + d] = st.won; row['best' + d] = st.bestMs; row['moves' + d] = st.bestMoves } }
    try { Promise.resolve(ctx.usage?.record?.(row)).catch(() => {}) } catch {}
  }
  const elapsed = () => game ? game.ms + (game.run ? Date.now() - game.run : 0) : 0
  function startClock() { if (game && !game.done && !game.run && !ctx.paused && game.counted) game.run = Date.now(); syncTick() }
  function stopClock() { if (game && game.run) { game.ms += Date.now() - game.run; game.run = 0 } syncTick() }
  let tick = 0
  function syncTick() {
    const want = game && game.run && !ctx.paused
    if (want && !tick) tick = setInterval(paintMeters, 1000)
    if (!want && tick) { clearInterval(tick); tick = 0 }
  }
  function saveState() {
    if (!game) return
    const g = { ...game, ms: elapsed(), run: 0, at: Date.now() }
    try { ctx.setState({ game: g, draw: drawMode }) } catch {}
  }
  function saveStore(now) {
    clearTimeout(storeT)
    const go = () => {
      if (!game || !alive && !now) return
      const g = { ...game, ms: elapsed(), run: 0, at: Date.now() }
      ctx.store?.put('game', g).catch(() => {})
    }
    if (now) go(); else storeT = setTimeout(go, 5000)
  }
  const persist = () => { saveState(); saveStore(false) }

  function snapshot() {
    hist.push(JSON.stringify({ stock: game.stock, waste: game.waste, f: game.f, t: game.t, td: game.td, score: game.score, moves: game.moves, passes: game.passes }))
    if (hist.length > 300) hist.shift()
  }
  function undo() {
    if (busy || !game || game.done) return
    const h = hist.pop()
    if (!h) { toast('Nothing to undo'); return }
    const s = JSON.parse(h)
    Object.assign(game, s, { moves: game.moves + 1 })
    paint(true); persist(); paintDock()
  }

  // ── DOM: slots + 52 cards, created once ──────────────────────────────────
  const cardEl = []
  const slotEl = { stock: null, waste: null, f: [], t: [] }
  let cnt = null
  function buildTable() {
    tbl.innerHTML = ''
    const mk = (cls, inner = '') => { const d = document.createElement('div'); d.className = 'slot ' + cls; d.innerHTML = inner; tbl.appendChild(d); return d }
    slotEl.stock = mk('stk', svg(IC.recycle, 20)); slotEl.stock.dataset.slot = 'stock'
    slotEl.waste = mk('wst'); slotEl.waste.dataset.slot = 'waste'
    for (let i = 0; i < 4; i++) { slotEl.f[i] = mk('fnd', 'A'); slotEl.f[i].dataset.slot = 'f' + i }
    for (let i = 0; i < 7; i++) { slotEl.t[i] = mk('tab', 'K'); slotEl.t[i].dataset.slot = 't' + i }
    const frag = document.createDocumentFragment()
    for (let c = 0; c < 52; c++) {
      const el = document.createElement('div')
      const r = rankOf(c); const s = suitOf(c)
      el.className = 'cd ins' + (red(c) ? ' r' : '')
      el.dataset.c = c
      el.setAttribute('aria-label', `${RANKS[r] === 'A' ? 'Ace' : RANKS[r] === 'J' ? 'Jack' : RANKS[r] === 'Q' ? 'Queen' : RANKS[r] === 'K' ? 'King' : RANKS[r]} of ${SUIT_NAME[s]}`)
      const center = r > 10
        ? `<div class="ct"><b>${RANKS[r]}</b>${suitSvg(s, '')}</div>`
        : suitSvg(s, 's2')
      el.innerHTML = `<div class="in"><div class="fc"><span class="rk">${RANKS[r]}</span>${suitSvg(s, 's1')}${center}</div><div class="bk"></div></div>`
      frag.appendChild(el); cardEl[c] = el
    }
    tbl.appendChild(frag)
    cnt = document.createElement('div'); cnt.className = 'cnt'; tbl.appendChild(cnt)
    tbl.appendChild(fx)
  }

  // ── Layout ────────────────────────────────────────────────────────────────
  let L = { W: 0, H: 0, cw: 40, ch: 57, gap: 6, x0: 0, ty: 70 }
  function measure() {
    const W = tbl.clientWidth; const H = tbl.clientHeight
    if (!W || !H) return false
    const H0 = app.clientHeight; const W0 = app.clientWidth
    const nc = H0 < 560 && W0 >= 280
    if (nc !== compact) { compact = nc; applyTheme(); return measure() }
    const gap = Math.max(3.5, Math.min(8, W * 0.012))
    let cw = (W - 6 * gap) / 7
    let ch = cw * 1.4
    const maxCh = compact ? (H - gap * 1.6) / 2.45 : H * 0.24
    if (ch > maxCh) { ch = maxCh; cw = ch / 1.4 }
    const x0 = (W - (7 * cw + 6 * gap)) / 2
    L = { W, H, cw, ch, gap, x0, ty: ch + gap * (compact ? 1.4 : 2.2) }
    app.style.setProperty('--cw', cw.toFixed(2) + 'px')
    app.style.setProperty('--ch', ch.toFixed(2) + 'px')
    return true
  }
  const colX = (i) => L.x0 + i * (L.cw + L.gap)
  // vertical fan of one tableau column, squeezed to fit the table height
  function fan(i) {
    const p = game.t[i]; const nd = game.td[i]; const nu = p.length - nd
    let dOff = L.ch * 0.14; let uOff = L.ch * (compact ? 0.24 : 0.32)
    const avail = L.H - L.ty - 2
    const need = () => L.ch + nd * dOff + Math.max(0, nu - 1) * uOff - (nu ? 0 : dOff)
    if (need() > avail && nu > 1) uOff = Math.max(L.ch * 0.15, (avail - L.ch - nd * dOff) / (nu - 1))
    if (need() > avail && nd > 0) dOff = Math.max(L.ch * 0.05, (avail - L.ch - Math.max(0, nu - 1) * uOff) / nd)
    const ys = []; let y = L.ty
    for (let k = 0; k < p.length; k++) { ys.push(y); y += k < nd ? dOff : uOff }
    return ys
  }
  function positions() {
    const pos = new Array(52)
    const { cw, ch } = L
    game.stock.forEach((c, k) => { pos[c] = { x: colX(0) - Math.min(k, 6) * 0, y: 0, up: false, z: 10 + k } })
    const w = game.waste; const show = game.draw === 3 ? 3 : 1
    w.forEach((c, k) => {
      const fromTop = w.length - 1 - k
      const slot = fromTop < show ? (Math.min(show, w.length) - 1 - fromTop) : 0
      pos[c] = { x: colX(1) + slot * cw * 0.34, y: 0, up: true, z: 10 + k }
    })
    game.f.forEach((p, i) => p.forEach((c, k) => { pos[c] = { x: colX(3 + i), y: 0, up: true, z: 10 + k } }))
    game.t.forEach((p, i) => { const ys = fan(i); p.forEach((c, k) => { pos[c] = { x: colX(i), y: ys[k], up: k >= game.td[i], z: 20 + k } }) })
    return pos
  }
  let lastPos = null
  function paint(animate, lift = []) {
    if (!game || !L.W) return
    const pos = positions(); lastPos = pos
    const liftSet = new Set(lift)
    for (let c = 0; c < 52; c++) {
      const el = cardEl[c]; const p = pos[c]
      el.classList.toggle('ins', !animate)
      el.style.transform = `translate3d(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px,0)`
      el.classList.toggle('up', p.up)
      el.style.zIndex = liftSet.has(c) ? 300 + lift.indexOf(c) : p.z
      if (liftSet.has(c)) {
        el.classList.add('lift')
        later(() => { el.style.zIndex = lastPos?.[c]?.z ?? 10; el.classList.remove('lift') }, 300)
      }
    }
    paintSlots()
    slotEl.stock.style.color = game.stock.length || !game.waste.length ? '' : 'rgba(255,255,255,.55)'
    cnt.style.transform = `translate3d(${(colX(0) + L.cw - 16).toFixed(1)}px,${(-6).toFixed(1)}px,0)`
    cnt.textContent = game.stock.length
    cnt.style.opacity = game.stock.length ? '1' : '0'
    paintMeters(); paintDock()
  }
  function paintSlots() {
    const put = (el, x, y) => { el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)` }
    put(slotEl.stock, colX(0), 0); put(slotEl.waste, colX(1), 0)
    slotEl.waste.style.visibility = 'hidden'
    slotEl.f.forEach((el, i) => put(el, colX(3 + i), 0))
    slotEl.t.forEach((el, i) => put(el, colX(i), L.ty))
    if (!game) for (let c = 0; c < 52; c++) cardEl[c].style.transform = `translate3d(${colX(0).toFixed(1)}px,0,0)`
  }
  let lastScore = 0
  function paintMeters() {
    if (!game) return
    $$('[data-m=time]').forEach((e) => { e.textContent = fmt(elapsed()) })
    $$('[data-m=moves]').forEach((e) => { e.textContent = NUM.format(game.moves) })
    const sc = $('[data-m=score]')
    if (sc.textContent !== NUM.format(game.score)) {
      sc.textContent = NUM.format(game.score)
      if (game.score > lastScore) { sc.classList.remove('bump'); void sc.offsetWidth; sc.classList.add('bump') }
      lastScore = game.score
    }
    $('[data-sub]').textContent = `Draw ${game.draw} · Deal #${String(game.seed % 100000).padStart(5, '0')}`
  }
  const allUp = () => game.td.every((n) => n === 0)
  const canAuto = () => game && !game.done && game.stock.length === 0 && game.waste.length === 0 && allUp() && game.f.some((p) => p.length < 13)
  function paintDock() {
    if (!game) return
    const ok = canAuto()
    $$('[data-act=auto]').forEach((b) => {
      b.classList.toggle('go', ok)
      if (b.closest('.mini')) b.hidden = !ok
      else b.disabled = game.done
    })
    const al = $('[data-autol]'); if (al) al.textContent = ok ? 'Finish' : 'Auto'
    $$('[data-act=undo]').forEach((b) => { b.disabled = !hist.length || game.done || busy })
  }

  // ── Moves ─────────────────────────────────────────────────────────────────
  function floatPlus(n, c) {
    if (!n || !lastPos?.[c]) return
    const p = lastPos[c]; const el = document.createElement('div')
    el.className = 'plus'; el.textContent = (n > 0 ? '+' : '') + n
    el.style.left = (p.x + L.cw / 2) + 'px'; el.style.top = (p.y + 4) + 'px'
    fx.appendChild(el); later(() => el.remove(), 950)
  }
  function begin() {
    if (game.counted) return
    game.counted = true
    editStats('d' + game.draw, (st) => { st.played++ })
    startClock()
  }
  // move `cards` (starting at loc) to dest {kind:'f'|'t', i}
  function doMove(cards, loc, dest) {
    snapshot()
    const src = pileOf(loc)
    src.splice(src.length - cards.length, cards.length)
    const target = dest.kind === 'f' ? game.f[dest.i] : game.t[dest.i]
    target.push(...cards)
    let pts = 0
    if (dest.kind === 'f') pts += 10
    if (loc.kind === 'waste' && dest.kind === 't') pts += 5
    if (loc.kind === 'f' && dest.kind === 't') pts -= 15
    let flipped = null
    if (loc.kind === 't' && game.td[loc.i] > 0 && game.td[loc.i] >= src.length) { game.td[loc.i] = src.length - 1; flipped = top(src); pts += 5 }
    game.score = Math.max(0, game.score + pts)
    game.moves++
    begin()
    paint(true, cards)
    if (dest.kind === 'f') { const el = cardEl[cards[0]]; el.classList.remove('land'); void el.offsetWidth; el.classList.add('land') }
    if (pts > 0 && !busy) floatPlus(pts, flipped ?? cards[0])
    clearHint()
    persist()
    if (game.f.every((p) => p.length === 13)) later(win, 380)
    else if (canAuto() && !autoNoted) { autoNoted = true; toast('Every card is revealed. Tap Finish!') }
  }
  let autoNoted = false
  function drawStock() {
    if (busy || !game || game.done) return
    if (!game.stock.length) {
      if (!game.waste.length) return
      snapshot()
      game.stock = game.waste.slice().reverse(); game.waste = []
      game.passes++
      game.score = Math.max(0, game.score - (game.draw === 1 ? 100 : 20))
      game.moves++
      begin(); paint(true); persist(); clearHint()
      return
    }
    snapshot()
    const n = Math.min(game.draw, game.stock.length)
    const drawn = []
    for (let k = 0; k < n; k++) { const c = game.stock.pop(); game.waste.push(c); drawn.push(c) }
    game.moves++
    begin(); paint(true, drawn); persist(); clearHint()
  }
  // the best destination for a picked-up run: home first (single card), then a tableau column
  function bestDest(g) {
    const c = g.cards[0]
    if (g.cards.length === 1 && g.loc.kind !== 'f') for (let i = 0; i < 4; i++) if (canFound(c, i)) return { kind: 'f', i }
    const opts = []
    for (let i = 0; i < 7; i++) {
      if (g.loc.kind === 't' && g.loc.i === i) continue
      if (!canTab(c, i)) continue
      const empty = !game.t[i].length
      // a king already at the bottom of its column gains nothing from an empty column
      if (empty && g.loc.kind === 't' && g.loc.idx === 0) continue
      opts.push({ i, score: empty ? 1 : 2 })
    }
    opts.sort((a, b) => b.score - a.score || a.i - b.i)
    if (opts.length) return { kind: 't', i: opts[0].i }
    return null
  }
  function tapCard(c) {
    if (busy || !game || game.done) return
    const loc = locate(c)
    if (!loc) return
    if (loc.kind === 'stock') { drawStock(); return }
    const g = grabbable(c)
    // a tap on a home pile never pulls a card back down (-15): that takes a deliberate drag
    if (!g || loc.kind === 'f') { shake(c); return }
    const d = bestDest(g)
    if (!d) { shake(c); return }
    doMove(g.cards, g.loc, d)
  }
  function shake(c) {
    const el = cardEl[c]; el.classList.remove('shk'); void el.offsetWidth; el.classList.add('shk')
    later(() => el.classList.remove('shk'), 360)
  }

  // ── Hints ─────────────────────────────────────────────────────────────────
  let hintEls = []
  function clearHint() { hintEls.forEach((e) => e.classList.remove('hint')); hintEls = [] }
  function findMove() {
    const cands = []
    const wt = top(game.waste)
    // 1. anything that can go home
    for (let i = 0; i < 7; i++) { const p = game.t[i]; if (p.length && game.td[i] < p.length) { const c = top(p); for (let f = 0; f < 4; f++) if (canFound(c, f)) cands.push({ w: 9 + (game.td[i] && p.length - 1 === game.td[i] ? 2 : 0), c, dest: { kind: 'f', i: f } }) } }
    if (wt != null) for (let f = 0; f < 4; f++) if (canFound(wt, f)) cands.push({ w: 8, c: wt, dest: { kind: 'f', i: f } })
    // 2. tableau runs that reveal a face-down card (or free a column)
    for (let i = 0; i < 7; i++) {
      const p = game.t[i]; if (!p.length || game.td[i] >= p.length) continue
      const c = p[game.td[i]]
      for (let j = 0; j < 7; j++) {
        if (j === i || !canTab(c, j)) continue
        if (!game.t[j].length && game.td[i] === 0) continue
        cands.push({ w: game.td[i] ? 7 + Math.min(game.td[i], 6) * 0.1 : (game.t[j].length ? 3 : 0), c, dest: { kind: 't', i: j } })
      }
    }
    // 3. waste onto the tableau
    if (wt != null) for (let j = 0; j < 7; j++) if (canTab(wt, j)) cands.push({ w: game.t[j].length ? 6 : 5, c: wt, dest: { kind: 't', i: j } })
    cands.sort((a, b) => b.w - a.w)
    return cands.find((m) => m.w > 0) || null
  }
  function hint() {
    if (busy || !game || game.done) return
    clearHint()
    const m = findMove()
    if (m) {
      const g = grabbable(m.c)
      hintEls = g.cards.map((c) => cardEl[c])
      const tp = m.dest.kind === 'f' ? top(game.f[m.dest.i]) : top(game.t[m.dest.i])
      hintEls.push(tp != null ? cardEl[tp] : (m.dest.kind === 'f' ? slotEl.f[m.dest.i] : slotEl.t[m.dest.i]))
      hintEls.forEach((e) => e.classList.add('hint'))
      const where = m.dest.kind === 'f' ? 'home' : tp != null ? `onto ${name(tp)}` : 'to the empty column'
      toast(`Move ${name(m.c)} ${where}`)
      later(clearHint, 2200)
    } else if (game.stock.length || game.waste.length > 0) {
      hintEls = [game.stock.length ? cardEl[top(game.stock)] : slotEl.stock]
      hintEls.forEach((e) => e.classList.add('hint'))
      toast(game.stock.length ? 'Draw from the stock' : 'Turn the waste back over')
      later(clearHint, 2200)
    } else toast('No moves left. Try a new deal.', 2600)
  }

  // ── Drag & drop (one pointer, the table never scrolls) ───────────────────
  let drag = null
  function pileRect(kind, i) {
    if (kind === 'f') return { x: colX(3 + i), y: 0, w: L.cw, h: L.ch }
    const p = game.t[i]; const ys = fan(i)
    const bottom = p.length ? ys[p.length - 1] + L.ch : L.ty + L.ch
    return { x: colX(i) - L.gap / 2, y: L.ty, w: L.cw + L.gap, h: Math.max(bottom - L.ty, L.ch) + L.ch * 0.6 }
  }
  function dropTarget(px, py) {
    if (!drag) return null
    const c = drag.cards[0]
    const cx = px - drag.dx + L.cw / 2; const cy = py - drag.dy + L.ch * 0.3
    let best = null; let bestD = Infinity
    const consider = (kind, i) => {
      const r = pileRect(kind, i)
      const inX = cx >= r.x - L.cw * 0.25 && cx <= r.x + r.w + L.cw * 0.25
      const inY = cy >= r.y - L.ch * 0.5 && cy <= r.y + r.h
      if (!inX || !inY) return
      const ok = kind === 'f' ? drag.cards.length === 1 && canFound(c, i) : canTab(c, i)
      if (!ok) return
      const d = Math.abs(cx - (r.x + r.w / 2))
      if (d < bestD) { bestD = d; best = { kind, i } }
    }
    for (let i = 0; i < 4; i++) if (drag.loc.kind !== 'f' || drag.loc.i !== i) consider('f', i)
    for (let i = 0; i < 7; i++) if (drag.loc.kind !== 't' || drag.loc.i !== i) consider('t', i)
    return best
  }
  let tgtEl = null
  function markTarget(d) {
    const el = !d ? null : (() => { const p = d.kind === 'f' ? game.f[d.i] : game.t[d.i]; return p.length ? cardEl[top(p)] : (d.kind === 'f' ? slotEl.f[d.i] : slotEl.t[d.i]) })()
    if (el === tgtEl) return
    tgtEl?.classList.remove('tgt'); tgtEl = el; tgtEl?.classList.add('tgt')
  }
  const local = (e) => { const r = tbl.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
  function onDown(e) {
    if (busy || !game || game.done || drag || (e.button != null && e.button > 0)) return
    const el = e.target.closest?.('.cd, .slot')
    if (!el) return
    if (el.classList.contains('slot')) { if (el.dataset.slot === 'stock') drawStock(); return }
    const c = +el.dataset.c
    const { x, y } = local(e)
    const g = grabbable(c)
    const p = lastPos[c]
    drag = { id: e.pointerId, c, sx: x, sy: y, moved: false, cards: g?.cards || [], loc: g?.loc, dx: x - p.x, dy: y - p.y, can: !!g }
    try { tbl.setPointerCapture(e.pointerId) } catch {}
  }
  function onMove(e) {
    if (!drag || e.pointerId !== drag.id) return
    const { x, y } = local(e)
    if (!drag.moved && Math.hypot(x - drag.sx, y - drag.sy) < 7) return
    if (!drag.can) return
    if (!drag.moved) { drag.moved = true; clearHint(); drag.cards.forEach((c, k) => { cardEl[c].classList.add('drag'); cardEl[c].style.zIndex = 400 + k }) }
    const base = lastPos[drag.c]
    drag.cards.forEach((c) => {
      const p = lastPos[c]
      cardEl[c].style.transform = `translate3d(${(x - drag.dx + (p.x - base.x)).toFixed(1)}px,${(y - drag.dy + (p.y - base.y)).toFixed(1)}px,0) scale(1.04)`
    })
    markTarget(dropTarget(x, y))
  }
  function onUp(e) {
    if (!drag || e.pointerId !== drag.id) return
    const d = drag; drag = null
    try { tbl.releasePointerCapture(e.pointerId) } catch {}
    markTarget(null)
    if (!d.moved) { tapCard(d.c); return }
    const { x, y } = local(e)
    drag = d; const dest = e.type === 'pointercancel' ? null : dropTarget(x, y); drag = null
    d.cards.forEach((c) => cardEl[c].classList.remove('drag'))
    if (dest) doMove(d.cards, d.loc, dest)
    else { paint(true, d.cards) }
  }
  tbl.addEventListener('pointerdown', onDown)
  tbl.addEventListener('pointermove', onMove)
  tbl.addEventListener('pointerup', onUp)
  tbl.addEventListener('pointercancel', onUp)
  tbl.addEventListener('contextmenu', (e) => e.preventDefault())

  // ── Auto-finish ───────────────────────────────────────────────────────────
  function autoFinish() {
    if (busy || !canAuto()) { if (game && !game.done && !canAuto()) toast('Reveal every card first: stock and columns'); return }
    busy = true; clearHint(); paintDock()
    const step = () => {
      if (!alive) return
      let best = null
      for (let i = 0; i < 7; i++) {
        const p = game.t[i]; if (!p.length) continue
        const c = top(p)
        for (let f = 0; f < 4; f++) if (canFound(c, f) && (!best || rankOf(c) < rankOf(best.c))) best = { c, i, f }
      }
      if (!best) { busy = false; paintDock(); if (game.f.every((p) => p.length === 13)) win(); return }
      busy = false
      doMove([best.c], { kind: 't', i: best.i, idx: game.t[best.i].length - 1 }, { kind: 'f', i: best.f })
      busy = true
      if (game.f.every((p) => p.length === 13)) { busy = false; return }
      later(step, reduced ? 20 : 85)
    }
    step()
  }

  // ── Win: the bouncing-cards cascade, then the results sheet ─────────────
  let cv = null
  function win() {
    // a win scheduled by the last move is void if that move was undone in the meantime
    if (!game || game.done || !game.f.every((p) => p.length === 13)) return
    stopClock()
    game.done = true
    const ms = game.ms; const k = 'd' + game.draw; const mv = game.moves; const sc = game.score
    const prev = stats[k] || blankStats()
    const firstWin = !prev.won
    const newTime = !prev.bestMs || ms < prev.bestMs
    const newMoves = !prev.bestMoves || mv < prev.bestMoves
    editStats(k, (st) => {
      st.won++; st.streak++; st.bestStreak = Math.max(st.bestStreak, st.streak)
      if (!st.bestMs || ms < st.bestMs) st.bestMs = ms
      if (!st.bestMoves || mv < st.bestMoves) st.bestMoves = mv
      st.bestScore = Math.max(st.bestScore || 0, sc)
    })
    addRecent({ d: game.draw, ms, m: mv, s: sc, at: Date.now() })
    ctx.store?.put('game', { ...game }).catch(() => {})
    saveState(); paintDock(); paintMeters()
    recordUsage()
    const result = { ms, moves: mv, score: sc, newTime: newTime && !firstWin, newMoves: newMoves && !firstWin, firstWin, streak: stats[k].streak, draw: game.draw }
    if (reduced) { openWin(result); return }
    startCascade(() => openWin(result))
  }
  const suitPaths = SUIT.map((d) => { try { return new Path2D(d) } catch { return null } })
  function startCascade(done) {
    const rect = felt.getBoundingClientRect(); const ar = app.getBoundingClientRect()
    cv = document.createElement('canvas'); cv.className = 'cv'
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    cv.width = Math.round(rect.width * dpr); cv.height = Math.round(rect.height * dpr)
    cv.style.cssText = `left:${rect.left - ar.left}px;top:${rect.top - ar.top}px;width:${rect.width}px;height:${rect.height}px;border-radius:${compact ? 18 : 24}px`
    app.appendChild(cv)
    const g = cv.getContext('2d'); g.scale(dpr, dpr)
    const tr = tbl.getBoundingClientRect()
    const ox = tr.left - rect.left; const oy = tr.top - rect.top
    const queue = []
    for (let r = 12; r >= 0; r--) for (let f = 0; f < 4; f++) { const c = game.f[f][r]; if (c != null) queue.push({ c, x: ox + colX(3 + f), y: oy }) }
    const finish = () => { if (!cascade) return; cascade = null; cv?.removeEventListener('pointerdown', finish); cv?.remove(); cv = null; done() }
    cascade = { g, queue, live: [], w: rect.width, h: rect.height, last: 0, spawnAcc: 0, end: performance.now() + 6500, finish }
    cv.addEventListener('pointerdown', finish)
    later(finish, 6800) // never depend on rAF to reach the results
    kick()
  }
  function drawMiniCard(g, c, x, y) {
    const w = L.cw; const h = L.ch; const r = w * 0.13
    const dark = !!ctx.theme?.dark
    g.fillStyle = dark ? '#efe8dd' : '#fffdf9'
    g.strokeStyle = 'rgba(40,10,20,.35)'; g.lineWidth = 1
    g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); g.fill(); g.stroke()
    const col = red(c) ? '#d02944' : '#1d1a24'
    g.fillStyle = col
    g.font = `800 ${Math.round(w * 0.36)}px -apple-system,system-ui,sans-serif`; g.textBaseline = 'top'
    g.fillText(RANKS[rankOf(c)], x + w * 0.07, y + w * 0.05)
    const p = suitPaths[suitOf(c)]
    if (p) { g.save(); const s = (w * 0.56) / 24; g.translate(x + w / 2 - 12 * s, y + h * 0.6 - 12 * s); g.scale(s, s); g.fill(p); g.restore() }
  }
  function stepCascade(now) {
    const k = cascade
    const dt = Math.min(48, k.last ? now - k.last : 16) / 16.67; k.last = now
    k.spawnAcc += dt
    if (k.queue.length && (k.spawnAcc > 9 || !k.live.length)) {
      k.spawnAcc = 0
      const q = k.queue.shift()
      const dir = Math.random() < 0.5 ? -1 : 1
      k.live.push({ ...q, vx: dir * (2.2 + Math.random() * 4), vy: -(Math.random() * 6) })
    }
    for (const b of k.live) {
      b.vy += 0.42 * dt; b.x += b.vx * dt; b.y += b.vy * dt
      if (b.y + L.ch > k.h) { b.y = k.h - L.ch; b.vy = -b.vy * 0.78; if (Math.abs(b.vy) < 1.2) b.vy = -6 }
      drawMiniCard(k.g, b.c, b.x, b.y)
    }
    k.live = k.live.filter((b) => b.x > -L.cw - 4 && b.x < k.w + 4)
    if ((!k.queue.length && !k.live.length) || now > k.end) k.finish()
  }

  // ── Sheets ────────────────────────────────────────────────────────────────
  let sheet = null
  function openSheet(html, onClick) {
    closeSheet(true)
    const layer = document.createElement('div')
    layer.className = 'layer'
    layer.innerHTML = `<div class="scrim"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"><span></span></div>${html}</div>`
    app.appendChild(layer)
    const sh = layer.querySelector('.sheet')
    sheet = { layer, sh }
    void layer.offsetWidth // commit the closed position so the slide-up transitions (no extra rAF)
    later(() => layer.classList.add('open'), 16)
    layer.querySelector('.scrim').addEventListener('click', () => closeSheet())
    sh.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) onClick(b) })
    // swipe down on the handle to dismiss
    const grab = layer.querySelector('.grab'); let y0 = null; let dy = 0
    grab.addEventListener('pointerdown', (e) => { y0 = e.clientY; dy = 0; sh.classList.add('drag'); try { grab.setPointerCapture(e.pointerId) } catch {} })
    grab.addEventListener('pointermove', (e) => { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); sh.style.transform = `translateY(${dy}px)` })
    const end = () => { if (y0 == null) return; y0 = null; sh.classList.remove('drag'); sh.style.transform = ''; if (dy > 70) closeSheet() }
    grab.addEventListener('pointerup', end); grab.addEventListener('pointercancel', end)
    return sh
  }
  function closeSheet(instant) {
    if (!sheet) return
    const { layer } = sheet; sheet = null
    if (instant) { layer.remove(); return }
    layer.classList.remove('open'); later(() => layer.remove(), 340)
  }

  function openWin(r) {
    const badges = []
    if (r.firstWin) badges.push('First win')
    if (r.newTime) badges.push('New best time')
    if (r.newMoves) badges.push('Fewest moves')
    if (r.streak >= 2) badges.push(`${r.streak} wins in a row`)
    openSheet(`<div class="ctr">
      <h3>You won!</h3>
      <p class="mut">Draw ${r.draw} · all 52 cards home</p>
      <div class="big">${fmt(r.ms)}</div>
      <div>${badges.map((b) => `<span class="badge">${svg(IC.trophy, 14)}${esc(b)}</span>`).join('')}</div>
      <div class="facts"><div><b>${NUM.format(r.moves)}</b><span class="mut">moves</span></div><div><b>${NUM.format(r.score)}</b><span class="mut">score</span></div><div><b>${NUM.format(stats['d' + r.draw]?.won || 1)}</b><span class="mut">wins</span></div></div>
      <div class="acts"><button class="btn pri" data-a="deal">${svg(IC.plus, 18)}Deal again</button><button class="btn sec" data-a="stats">${svg(IC.trophy, 18)}Statistics</button></div>
    </div>`, (b) => {
      if (b.dataset.a === 'deal') { closeSheet(); newGame(game.draw) }
      if (b.dataset.a === 'stats') openStats(r.draw)
    })
  }

  function openNew() {
    if (busy) return
    const inPlay = game && game.counted && !game.done
    const fanHtml = (n) => `<span class="fan">${n === 1 ? '<i class="b" style="left:4px"></i><i style="left:14px"></i>' : '<i style="left:2px"></i><i style="left:9px"></i><i style="left:16px"></i>'}</span>`
    const opt = (d, t, s) => `<button class="opt" data-a="d${d}">${fanHtml(d)}<span class="tx"><b>${t}</b><small class="mut">${s}</small></span>${(game?.draw || drawMode) === d ? '<span class="ck">✓︎</span>' : ''}</button>`
    openSheet(`<h3>New game</h3>
      <p class="mut">${inPlay ? 'Leaving this deal counts as a loss and resets your streak.' : 'Pick how many cards you turn from the stock.'}</p>
      ${opt(1, 'Draw 1', 'Relaxed: one card at a time')}
      ${opt(3, 'Draw 3', 'Classic challenge: three at a time')}
      ${game && game.moves ? `<button class="opt" data-a="restart"><span class="fan" style="display:grid;place-items:center;color:var(--cl)">${svg(IC.restart, 22)}</span><span class="tx"><b>Restart this deal</b><small class="mut">Same cards, from the top</small></span></button>` : ''}
      <div class="acts"><button class="btn sec" data-a="close">Keep playing</button></div>`, (b) => {
      const a = b.dataset.a
      if (a === 'close') closeSheet()
      if (a === 'd1' || a === 'd3') { closeSheet(); newGame(a === 'd3' ? 3 : 1) }
      if (a === 'restart') { closeSheet(); newGame(game.draw, game.seed) }
    })
  }

  let lbCache = null
  function statsHtml(d) {
    const st = stats['d' + d] || blankStats()
    const rate = st.played ? Math.round((st.won / st.played) * 100) : 0
    const rows = recent.filter((x) => x.d === d).slice(0, 6)
    const lb = (lbCache || []).map((u) => ({ u, ms: u.data?.['best' + d] })).filter((x) => x.ms > 0).sort((a, b) => a.ms - b.ms).slice(0, 8)
    return `<h3>Statistics</h3>
      <div class="seg" style="--k:${d === 3 ? 1 : 0}"><span class="pill"></span><button data-a="s1" aria-pressed="${d === 1}">Draw 1</button><button data-a="s3" aria-pressed="${d === 3}">Draw 3</button></div>
      <div class="sgrid">
        <div><span class="mut">Won</span><b>${NUM.format(st.won)}</b></div>
        <div><span class="mut">Win rate</span><b>${st.played ? rate + '%' : '–'}</b></div>
        <div><span class="mut">Played</span><b>${NUM.format(st.played)}</b></div>
        <div><span class="mut">Best time</span><b>${st.bestMs ? fmt(st.bestMs) : '–'}</b></div>
        <div><span class="mut">Fewest moves</span><b>${st.bestMoves ? NUM.format(st.bestMoves) : '–'}</b></div>
        <div><span class="mut">Streak</span><b>${NUM.format(st.streak)}<small class="mut" style="font-size:12px;font-weight:700"> / ${NUM.format(st.bestStreak)}</small></b></div>
      </div>
      <h4>Recent wins</h4>
      ${rows.length ? rows.map((x, i) => `<div class="rr" style="--i:${i}"><span class="tag">${DAY.format(x.at)}</span><span class="w mut">${plural(x.m, 'move', 'moves')} · ${NUM.format(x.s)} pts</span><b>${fmt(x.ms)}</b></div>`).join('') : `<div class="empty mut">${storeOk ? 'No wins yet in Draw ' + d + '. Your first one will land here.' : ''}</div>`}
      ${!storeOk ? `<div class="err">Couldn't load your saved stats.<button class="btn sec" data-a="retry">${svg(IC.restart, 17)}Retry</button></div>` : ''}
      ${lb.length ? `<h4 style="margin-top:12px">Fastest players</h4>${lb.map((x, i) => `<div class="rr${x.u.userId === ctx.user?.id ? ' me' : ''}" style="--i:${i}"><span class="rkn${i === 0 ? ' m0' : ''}">${i + 1}</span><span class="w">${esc(x.u.name || x.u.username || 'Player')}</span><b>${fmt(x.ms)}</b></div>`).join('')}` : ''}
      <div class="acts"><button class="btn sec" data-a="close">Done</button></div>`
  }
  function openStats(d = game?.draw || drawMode) {
    let cur = d
    const sh = openSheet(statsHtml(cur), (b) => {
      const a = b.dataset.a
      if (a === 'close') closeSheet()
      if (a === 's1' || a === 's3') { cur = a === 's3' ? 3 : 1; sh.innerHTML = '<div class="grab"><span></span></div>' + statsHtml(cur) }
      if (a === 'retry') loadStore().then(() => { if (sheet?.sh === sh) sh.innerHTML = '<div class="grab"><span></span></div>' + statsHtml(cur) })
    })
    if (lbCache == null) {
      Promise.resolve(ctx.usage?.list?.({ limit: 50 })).then((rows) => {
        lbCache = Array.isArray(rows) ? rows : []
        if (lbCache.length && sheet?.sh === sh) sh.innerHTML = '<div class="grab"><span></span></div>' + statsHtml(cur)
      }).catch(() => { lbCache = [] })
    }
  }

  // ── New game / deal animation ─────────────────────────────────────────────
  function newGame(draw, seed) {
    if (busy) return
    // abandoning a started deal resets the streak
    if (game && game.counted && !game.done) {
      editStats('d' + game.draw, (st) => { st.streak = 0 })
    }
    stopClock()
    drawMode = draw
    game = deal(seed ?? (Math.floor(Math.random() * 2 ** 31) >>> 0), draw)
    hist = []; autoNoted = false; lastScore = 0; clearHint()
    persist()
    dealIn()
  }
  function dealIn() {
    if (!L.W) { paint(false); return }
    busy = true
    // start every card on the stock, then fly them out one by one
    const sx = colX(0)
    for (let c = 0; c < 52; c++) { const el = cardEl[c]; el.classList.add('ins'); el.classList.remove('up'); el.style.transform = `translate3d(${sx}px,0,0)`; el.style.zIndex = 10 }
    void tbl.offsetWidth
    const pos = positions(); lastPos = pos
    const order = []
    for (let row = 0; row < 7; row++) for (let col = row; col < 7; col++) order.push(game.t[col][row])
    const gapMs = reduced ? 0 : 34
    order.forEach((c, k) => {
      later(() => {
        const el = cardEl[c]; const p = pos[c]
        el.classList.remove('ins'); el.style.zIndex = 100 + k
        el.style.transform = `translate3d(${p.x}px,${p.y}px,0)`
        if (p.up) later(() => el.classList.add('up'), 180)
      }, k * gapMs)
    })
    later(() => { busy = false; paint(true) }, order.length * gapMs + 420)
    paintMeters(); paintDock()
  }

  // ── Buttons ───────────────────────────────────────────────────────────────
  app.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b || b.closest('.sheet')) return
    const a = b.dataset.act
    if (a === 'undo') undo()
    if (a === 'hint') hint()
    if (a === 'auto') autoFinish()
    if (a === 'new') openNew()
    if (a === 'stats') openStats()
    if (a === 'retry') retryStore()
  })
  function onKey(e) {
    if (e.target?.closest?.('input,textarea')) return
    if ((e.key === 'z' && (e.metaKey || e.ctrlKey)) || e.key === 'u') { e.preventDefault(); undo() }
    else if (e.key === 'h') hint()
    else if (e.key === ' ' && !sheet) { e.preventDefault(); drawStock() }
    else if (e.key === 'Escape') closeSheet()
  }
  document.addEventListener('keydown', onKey)

  // ── Resize ────────────────────────────────────────────────────────────────
  let rzT = 0
  const ro = new ResizeObserver(() => {
    cancelAnimationFrame(rzT)
    rzT = requestAnimationFrame(() => { if (measure() && game && !busy) paint(false) })
  })
  ro.observe(felt)

  // ── Pause / resume / cleanup ──────────────────────────────────────────────
  const offPause = ctx.onPause?.(() => {
    stopClock(); saveState(); saveStore(true)
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
    if (cascade) cascade.finish()
  })
  const offResume = ctx.onResume?.(() => { startClock(); paintMeters() })
  ctx.onCleanup(() => {
    if (game) { stopClock(); saveState(); saveStore(true) }
    alive = false
    if (raf) cancelAnimationFrame(raf)
    cancelAnimationFrame(rzT)
    if (tick) clearInterval(tick)
    clearTimeout(storeT); clearTimeout(toastT)
    for (const t of timers) clearTimeout(t)
    timers.clear(); ro.disconnect()
    document.removeEventListener('keydown', onKey)
    offTheme?.(); offPause?.(); offResume?.()
  })

  // ── Boot: resume from ctx.state at once, reconcile with the durable copy ─
  async function loadStore() {
    try {
      const rows = await ctx.store?.list?.()
      storeOk = true
      let saved = null
      stats = { d1: null, d3: null }; recent = []
      for (const r of rows || []) {
        if (r.key === 'stats:d1' || r.key === 'stats:d3') stats[r.key.slice(6)] = { ...blankStats(), ...(r.value || {}) }
        else if (r.key === 'recent') recent = Array.isArray(r.value?.items) ? r.value.items.slice(0, 20) : []
        else if (r.key === 'game') saved = sanitize(r.value)
      }
      // replay what happened before the load landed onto the real numbers, then write them once
      const touched = new Set()
      for (const op of pend) {
        if (op.k === 'recent') recent = [op.item, ...recent].slice(0, 20)
        else { const st = stats[op.k] || blankStats(); op.fn(st); stats[op.k] = st }
        touched.add(op.k)
      }
      pend = []
      statsReady = true
      for (const k of touched) ctx.store?.put(k === 'recent' ? 'recent' : 'stats:' + k, k === 'recent' ? { items: recent } : stats[k]).catch(() => {})
      if (needRecord) recordUsage()
      return saved
    } catch (err) {
      storeOk = false
      return null
    }
  }

  async function retryStore() {
    const b = $('.warn button'); b.disabled = true
    const saved = await loadStore()
    if (!alive) return
    b.disabled = false
    $('.warn').hidden = storeOk
    if (!storeOk) { toast('Still offline. Your game keeps going.'); return }
    if (saved && !saved.done && game && !game.counted) { game = saved; hist = []; paint(false); startClock() }
    toast('Stats loaded')
  }

  buildTable()
  if (measure()) paintSlots()
  const resumed = sanitize(S.game)
  if (resumed && !resumed.done) { game = resumed; paint(false); startClock() }

  const saved = await loadStore()
  if (!alive) return
  if (saved && !saved.done && (!game || saved.at > (game.at || 0) + 1000)) { stopClock(); game = saved; hist = []; paint(false); startClock() }
  if (!game) {
    game = deal(Math.floor(Math.random() * 2 ** 31) >>> 0, drawMode)
    persist()
    if (!measure()) later(() => { measure(); dealIn() }, 60)
    else dealIn()
    if (!S.coached && storeOk) later(() => { toast('Tap a card to move it, or drag it', 3600); try { ctx.setState({ coached: true }) } catch {} }, 1700)
  }
  $('.warn').hidden = storeOk
}
