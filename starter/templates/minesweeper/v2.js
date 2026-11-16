// nexow:mobile-ready
// Minesweeper — tap to reveal, long-press to flag (or flip the bottom dock to Flag mode),
// tap a number to chord, 3 board sizes, the first tap is always safe (and opens an area).
// Game in progress in ctx.state.game (timer kept as elapsed + run start, frozen off-view),
// records per level in ctx.store ('stats:easy' | 'stats:medium' | 'stats:hard'),
// best times via ctx.usage when the widget is published (solo otherwise).

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'msw'
  root.innerHTML = ''

  const NUM = new Intl.NumberFormat('en-US')
  const PCT = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 0 })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const LEVELS = {
    easy: { name: 'Easy', w: 9, h: 9, m: 10 },
    medium: { name: 'Medium', w: 10, h: 14, m: 22 },
    hard: { name: 'Hard', w: 12, h: 18, m: 42 }
  }
  const LONG = 340
  const svg = (inner, size = 20, sw = 2.2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    mine: '<circle cx="12" cy="12" r="5.6" fill="currentColor" stroke="none"/><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M5.5 18.5l2.1-2.1M16.4 7.6l2.1-2.1"/>',
    flag: '<path d="M6 21V4" /><path d="M6 4.5c3.5-2 6.5 2 11 0v8.5c-4.5 2-7.5-2-11 0" fill="currentColor"/>',
    clock: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9.5 2.5h5"/>',
    dig: '<path d="M12 3v9"/><path d="M8.5 8.5L12 12l3.5-3.5"/><path d="M4 15.5c2.2 0 2.2 2 4 2s2-2 4-2 2.2 2 4 2 2-2 4-2"/><path d="M4 20c2.2 0 2.2-1.6 4-1.6s2 1.6 4 1.6 2.2-1.6 4-1.6 2 1.6 4 1.6"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
    redo: '<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v5h-5"/>',
    trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7M10 17h4"/>',
    boom: '<path d="M12 2.5l1.8 5.1 5-2.3-2.4 4.9 5.1 1.8-5.1 1.8 2.4 4.9-5-2.3L12 21.5l-1.8-5.1-5 2.3 2.4-4.9-5.1-1.8 5.1-1.8-2.4-4.9 5 2.3z" fill="currentColor" stroke-width="1.4"/>',
    crown: '<path d="M3 7l4 4 5-6 5 6 4-4-2 11H5z"/>'
  }
  const fmtClock = (ms) => { const s = Math.floor(ms / 1000); return s >= 3600 ? '59:59' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
  const fmtTime = (ms) => {
    if (!Number.isFinite(ms) || ms <= 0) return '—'
    const t = Math.round(ms / 100) / 10
    if (t < 60) return `${t.toFixed(1)}s`
    const m = Math.floor(t / 60); const s = t - m * 60
    return `${m}:${s.toFixed(1).padStart(4, '0')}`
  }

  // ── Timers & the single rAF loop (confetti only), idle otherwise ──────────
  let alive = true
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const clearLater = (t) => { clearTimeout(t); timers.delete(t) }
  let raf = 0
  let confetti = null
  function loop(now) {
    raf = 0
    if (confetti && !ctx.paused) drawConfetti(now)
    if (confetti && !ctx.paused) raf = requestAnimationFrame(loop)
  }
  const kick = () => { if (!raf && !ctx.paused && alive) raf = requestAnimationFrame(loop) }

  // ── Styles (shielded against the injected mobile stylesheet) ──────────────
  const style = document.createElement('style')
  style.textContent = `
#root.msw{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important}
#root.msw *{overflow-wrap:normal!important}
#root.msw svg,#root.msw canvas{max-height:none!important;max-width:none!important}
#root.msw #msw-app .bd,#root.msw #msw-app .bd *{max-width:none!important}
#msw-app{--ac:#2f6bff;--ac2:#00b8d9;--fl:#ff5a4e;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;overflow:clip;color:var(--tx);background:var(--page);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#msw-app.light{--page:color-mix(in srgb,var(--tbg) 86%,#dfe8ff);--card:var(--tbg);--line:transparent;--shadow:0 1px 2px rgba(20,40,110,.06),0 12px 28px -12px rgba(20,40,110,.24);--soft:rgba(30,60,160,.07);
  --gut:#d5def3;--cv1:#5d8eff;--cv2:#2f6bff;--cv1b:#6c99ff;--cv2b:#3c76ff;--op:#f6f8fd;--opb:#eef2fa;--n1:#2f6bff;--n2:#0f9d58;--n3:#f0453a;--n4:#7c3aed;--n5:#c2410c;--n6:#0891b2;--n7:#1e293b;--n8:#64748b}
#msw-app.dark{--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 91%,#fff);--line:rgba(255,255,255,.08);--shadow:none;--soft:rgba(255,255,255,.07);
  --gut:color-mix(in srgb,var(--tbg) 86%,#2f6bff);--cv1:#4672e6;--cv2:#2a4fc0;--cv1b:#4f7bee;--cv2b:#3058c9;--op:#161d2b;--opb:#1a2232;--n1:#7aa2ff;--n2:#4ade80;--n3:#ff7a70;--n4:#c4a1ff;--n5:#fdba74;--n6:#5eead4;--n7:#e2e8f0;--n8:#94a3b8}
#msw-app .mut{color:color-mix(in srgb,var(--tx) 58%,transparent)}
#msw-app button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s;overflow-wrap:normal}
#msw-app button:active{transform:scale(.96)}
#msw-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px 16px}
#msw-app .hud{position:relative;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:10px;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:24px;padding:10px 14px 14px;overflow:hidden}
#msw-app .ct{display:flex;align-items:center;gap:8px;min-width:0}
#msw-app .ct.r{justify-content:flex-end}
#msw-app .ct i{display:grid;place-items:center;width:34px;height:34px;flex:0 0 34px;border-radius:12px;background:var(--soft)}
#msw-app .ct.l i{color:var(--fl);background:color-mix(in srgb,var(--fl) 13%,transparent)}
#msw-app .ct.r i{color:var(--ac);background:color-mix(in srgb,var(--ac) 12%,transparent)}
#msw-app .ct b{display:block;font-size:24px;font-weight:850;letter-spacing:-.03em;line-height:1.05;white-space:nowrap}
#msw-app .ct small{display:block;font-size:10.5px;font-weight:750;letter-spacing:.07em;text-transform:uppercase;white-space:nowrap}
#root.msw #msw-app .orb{width:58px;height:58px;min-width:58px;min-height:58px;border-radius:50%;display:grid;place-items:center;color:#fff;background:radial-gradient(circle at 32% 28%,#8fb3ff,var(--ac) 55%,#1f4fd6);box-shadow:0 10px 24px -8px color-mix(in srgb,var(--ac) 75%,transparent),inset 0 -3px 0 rgba(0,0,0,.14)}
#root.msw #msw-app .orb.won{background:radial-gradient(circle at 32% 28%,#fde68a,#f59e0b 60%,#c2410c);box-shadow:0 10px 24px -8px rgba(245,158,11,.75),inset 0 -3px 0 rgba(0,0,0,.14)}
#root.msw #msw-app .orb.lost{background:radial-gradient(circle at 32% 28%,#ffb3ad,var(--fl) 58%,#c81e1e);box-shadow:0 10px 24px -8px color-mix(in srgb,var(--fl) 75%,transparent),inset 0 -3px 0 rgba(0,0,0,.14)}
#msw-app .orb.pulse{animation:msw-orb 1.8s ease-in-out infinite}
#msw-app .prog{position:absolute;left:0;right:0;bottom:0;height:4px;background:var(--soft)}
#msw-app .prog span{display:block;height:100%;width:0;border-radius:0 3px 3px 0;background:linear-gradient(90deg,var(--ac2),var(--ac));transition:width .35s ease}
#msw-app .lv{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:10px 0 12px;padding:4px;border-radius:18px;background:var(--soft)}
#root.msw #msw-app .lv button{min-height:46px;min-width:0;border-radius:14px;font-size:14.5px;font-weight:750;line-height:1.1;display:flex;flex-direction:column;align-items:center;justify-content:center;white-space:nowrap}
#msw-app .lv button span{font-size:11px;font-weight:650;margin-top:2px;color:color-mix(in srgb,var(--tx) 52%,transparent)}
#msw-app .lv button.on{background:var(--card);box-shadow:0 1px 2px rgba(0,0,0,.08),0 4px 12px -4px rgba(20,40,110,.22);color:var(--ac)}
#msw-app.dark .lv button.on{background:color-mix(in srgb,var(--tbg) 80%,#fff);color:#9dbbff;box-shadow:none}
#msw-app .stage{display:flex;justify-content:center;margin-bottom:12px}
#msw-app .bd{position:relative;display:grid;gap:var(--gp);padding:var(--gp);border-radius:20px;background:var(--gut);grid-template-columns:repeat(var(--w),var(--cs));grid-auto-rows:var(--cs);touch-action:manipulation;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
#msw-app .bd.shake{animation:msw-shake .42s ease}
#msw-app .c{position:relative;width:var(--cs);height:var(--cs);border-radius:calc(var(--cs) * .22);display:grid;place-items:center;font-weight:850;font-size:calc(var(--cs) * .56);line-height:1;contain:layout style}
#msw-app .c.k{background:linear-gradient(160deg,var(--cv1),var(--cv2));box-shadow:inset 0 1.5px 0 rgba(255,255,255,.28),inset 0 -2px 0 rgba(0,0,0,.14);transition:transform .12s ease,filter .12s}
#msw-app .c.k.alt{background:linear-gradient(160deg,var(--cv1b),var(--cv2b))}
#msw-app .c.k.in{animation:msw-in .42s cubic-bezier(.2,.9,.3,1.2) both;animation-delay:var(--d,0ms)}
#msw-app .c.k.hold{transform:scale(.88);filter:brightness(1.12)}
#msw-app .c.k.hold::after{content:'';position:absolute;inset:-4px;border-radius:inherit;border:3px solid var(--fl);box-shadow:0 0 0 3px color-mix(in srgb,var(--fl) 25%,transparent);animation:msw-ring ${LONG}ms linear both}
#msw-app .c.k.peek{filter:brightness(1.35)}
#msw-app .c.f{color:var(--fl)}
#msw-app .c.f svg{filter:drop-shadow(0 1px 0 rgba(0,0,0,.22));color:#fff}
#msw-app .c.f .fg{display:grid;place-items:center;width:78%;height:78%;border-radius:30%;background:var(--fl);box-shadow:0 2px 6px -1px rgba(0,0,0,.25)}
#msw-app .c.f.pop .fg{animation:msw-flag .3s cubic-bezier(.2,.9,.3,1.4) both}
#msw-app .c.o{background:var(--op);animation:msw-open .26s ease-out both;animation-delay:var(--d,0ms)}
#msw-app .c.o.alt{background:var(--opb)}
#msw-app .c.o.st{animation:none}
#msw-app .c.o.n1{color:var(--n1)}#msw-app .c.o.n2{color:var(--n2)}#msw-app .c.o.n3{color:var(--n3)}#msw-app .c.o.n4{color:var(--n4)}
#msw-app .c.o.n5{color:var(--n5)}#msw-app .c.o.n6{color:var(--n6)}#msw-app .c.o.n7{color:var(--n7)}#msw-app .c.o.n8{color:var(--n8)}
#msw-app .c.o.nb{animation-name:msw-num}
#msw-app .c.mi{background:color-mix(in srgb,var(--fl) 16%,var(--op));color:color-mix(in srgb,var(--fl) 55%,#3b0a0a);animation:msw-mine .34s cubic-bezier(.2,.9,.3,1.3) both;animation-delay:var(--d,0ms)}
#msw-app.dark .c.mi{color:#ffb4ac}
#msw-app .c.mi.st{animation:none}
#msw-app .c.x{background:radial-gradient(circle,#ffd166,var(--fl) 60%,#d21f1f);color:#fff;z-index:2;animation:msw-boom .5s cubic-bezier(.2,.9,.3,1.4) both}
#msw-app .c.x.st{animation:none}
#msw-app .c.wf{background:var(--opb);color:color-mix(in srgb,var(--tx) 45%,transparent)}
#msw-app .c.wf::after{content:'';position:absolute;left:18%;right:18%;top:50%;height:2.5px;border-radius:2px;background:var(--fl);transform:rotate(-40deg)}
#msw-app .c.wn{animation:msw-wave .6s ease both!important;animation-delay:var(--d,0ms)!important}
#msw-app .tip{display:block;text-align:center;line-height:1.4;font-size:13.5px;min-height:20px;margin:-2px 0 12px;text-wrap:balance}
#msw-app .tip b{color:var(--ac)}
#msw-app.dark .tip b{color:#9dbbff}
#msw-app .card{background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:22px;padding:16px;margin-bottom:12px;animation:msw-up .4s ease both}
#msw-app h2{margin:0 0 12px;font-size:15px;font-weight:780;display:flex;align-items:center;gap:8px;letter-spacing:-.01em}
#msw-app h2 em{font-style:normal;margin-left:auto;font-size:12px;font-weight:700}
#msw-app .best{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;margin-bottom:12px}
#msw-app .best .big{font-size:38px;font-weight:900;letter-spacing:-.04em;line-height:1;background:linear-gradient(135deg,var(--ac2),var(--ac));-webkit-background-clip:text;background-clip:text;color:transparent;white-space:nowrap}
#msw-app .best .big.none{background:none;color:color-mix(in srgb,var(--tx) 30%,transparent)}
#msw-app .best small{display:block;font-size:12px;margin-top:4px}
#msw-app .bars{display:flex;align-items:flex-end;gap:4px;height:46px;flex:0 1 150px;min-width:0}
#msw-app .bars i{flex:1;min-width:4px;border-radius:4px 4px 2px 2px;background:color-mix(in srgb,var(--ac) 30%,transparent);height:var(--h);animation:msw-bar .5s ease both;animation-delay:calc(var(--i) * 40ms);transform-origin:bottom}
#msw-app .bars i.pb{background:linear-gradient(180deg,var(--ac2),var(--ac))}
#msw-app .kp{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
#msw-app .kp div{background:var(--soft);border-radius:14px;padding:10px;min-width:0}
#msw-app .kp b{display:block;font-size:18px;font-weight:850;letter-spacing:-.02em;white-space:nowrap}
#msw-app .kp span{font-size:11.5px;white-space:nowrap}
#msw-app .how{display:flex;flex-direction:column;gap:10px}
#msw-app .how div{display:flex;align-items:center;gap:12px;font-size:14px;line-height:1.35}
#msw-app .how i{flex:0 0 36px;width:36px;height:36px;border-radius:12px;display:grid;place-items:center;font-style:normal;font-weight:850;font-size:17px}
#msw-app .how .h1{background:linear-gradient(160deg,var(--cv1),var(--cv2));color:#fff}
#msw-app .how .h2{background:var(--fl);color:#fff}
#msw-app .how .h3{background:var(--op);color:var(--n2);border:1px solid color-mix(in srgb,var(--tx) 10%,transparent)}
#msw-app .lb{display:flex;flex-direction:column;gap:4px}
#msw-app .lr{display:flex;align-items:center;gap:10px;min-height:44px;padding:4px 8px;border-radius:12px;animation:msw-up .4s ease both;animation-delay:calc(var(--i) * 40ms)}
#msw-app .lr.me{background:color-mix(in srgb,var(--ac) 12%,transparent)}
#msw-app .rk{width:24px;height:24px;flex:0 0 24px;border-radius:50%;display:grid;place-items:center;font-weight:850;font-size:13px}
#msw-app .rk.m0{background:linear-gradient(135deg,#fde68a,#f59e0b);color:#4a2f00}#msw-app .rk.m1{background:linear-gradient(135deg,#e5e7eb,#9ca3af);color:#1f2937}#msw-app .rk.m2{background:linear-gradient(135deg,#fdba74,#c2410c);color:#fff}
#msw-app .av{width:32px;height:32px;border-radius:50%;flex:0 0 32px;display:grid;place-items:center;font-weight:800;font-size:14px;color:#fff;background:linear-gradient(135deg,var(--ac2),var(--ac));overflow:hidden}
#msw-app .av img{width:100%;height:100%;object-fit:cover}
#msw-app .nm{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:650;font-size:14.5px}
#msw-app .pts{font-weight:800;white-space:nowrap}
#msw-app .dock{flex:0 0 auto;padding:8px 16px max(14px,env(safe-area-inset-bottom));background:var(--page);box-shadow:0 -1px 0 var(--line)}
#msw-app .tg{position:relative;display:grid;grid-template-columns:1fr 1fr;padding:5px;border-radius:22px;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow)}
#msw-app .tg .kn{position:absolute;top:5px;bottom:5px;left:5px;width:calc(50% - 5px);border-radius:17px;background:linear-gradient(135deg,var(--ac2),var(--ac));box-shadow:0 8px 18px -8px color-mix(in srgb,var(--ac) 80%,transparent);transition:transform .3s cubic-bezier(.2,.9,.25,1.1),background .3s}
#msw-app .tg.fl .kn{transform:translateX(100%);background:linear-gradient(135deg,#ff8a5c,var(--fl));box-shadow:0 8px 18px -8px color-mix(in srgb,var(--fl) 80%,transparent)}
#root.msw #msw-app .tg button{position:relative;z-index:1;min-height:50px;min-width:0;border-radius:17px;display:flex;align-items:center;justify-content:center;gap:8px;font-size:16px;font-weight:780;white-space:nowrap}
#root.msw #msw-app .tg button:active{transform:none}
#msw-app .tg button.on{color:#fff}
#msw-app .dk{text-align:center;font-size:12px;margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#msw-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#msw-app .scrim{position:absolute;inset:0;background:rgba(5,12,35,.42);opacity:0;transition:opacity .28s}
#root.msw #msw-app .sheet{max-width:none!important;max-height:92%!important;width:100%!important}
#msw-app .sheet{position:relative;overflow:auto;background:var(--card);border-radius:28px 28px 0 0;border-top:1px solid var(--line);box-shadow:0 -12px 40px rgba(0,0,0,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding:0 18px max(18px,env(safe-area-inset-bottom));text-align:center}
#msw-app.dark .sheet{background:color-mix(in srgb,var(--tbg) 86%,#fff)}
#msw-app .layer.open .scrim{opacity:1}
#msw-app .layer.open .sheet{transform:translateY(0)}
#msw-app .sheet.drag{transition:none}
#msw-app .grab{display:flex;justify-content:center;padding:8px 0 10px;touch-action:none}
#msw-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#msw-app .sheet .ico{width:64px;height:64px;margin:4px auto 8px;border-radius:22px;display:grid;place-items:center;color:#fff}
#msw-app .sheet .ico.w{background:linear-gradient(135deg,#fbbf24,#f97316);box-shadow:0 12px 26px -10px rgba(249,115,22,.8)}
#msw-app .sheet .ico.l{background:linear-gradient(135deg,#ff8a5c,var(--fl));box-shadow:0 12px 26px -10px color-mix(in srgb,var(--fl) 80%,transparent)}
#msw-app .sheet .ico.q{background:linear-gradient(135deg,var(--ac2),var(--ac))}
#msw-app .sheet h3{margin:0 0 4px;font-size:23px;font-weight:850;letter-spacing:-.02em}
#msw-app .sheet p{margin:0 0 14px;font-size:15px;line-height:1.4;text-wrap:balance}
#msw-app .sheet .tm{font-size:50px;font-weight:900;letter-spacing:-.04em;line-height:1;margin:6px 0 6px;background:linear-gradient(135deg,var(--ac2),var(--ac));-webkit-background-clip:text;background-clip:text;color:transparent}
#msw-app .badge{display:inline-block;margin:2px 0 12px;padding:5px 12px;border-radius:999px;font-size:13px;font-weight:800;color:#fff;background:linear-gradient(135deg,#f59e0b,#f97316)}
#msw-app .srow{display:flex;justify-content:center;gap:8px;margin:2px 0 16px}
#msw-app .srow div{flex:1;max-width:120px;background:var(--soft);border-radius:14px;padding:9px 6px}
#msw-app .srow b{display:block;font-size:17px;font-weight:850}
#msw-app .srow span{font-size:11.5px}
#msw-app .acts{display:flex;flex-direction:column;gap:8px;margin-top:4px}
#root.msw #msw-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:50px;min-width:44px;padding:0 22px;border-radius:16px;font-size:16px;font-weight:750;white-space:nowrap}
#msw-app .btn.pri{color:#fff;background:linear-gradient(135deg,var(--ac2),var(--ac));box-shadow:0 10px 24px -10px color-mix(in srgb,var(--ac) 80%,transparent)}
#msw-app .btn.sec{background:var(--soft)}
#msw-app .confetti{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:40}
#msw-app .sk{border-radius:22px;background:linear-gradient(90deg,var(--soft),color-mix(in srgb,var(--tx) 10%,transparent),var(--soft));background-size:200% 100%;animation:msw-sh 1.3s linear infinite}
#msw-app.cmp .scroll{padding:8px 12px 12px}
#msw-app.cmp .hud{padding:6px 10px 9px;border-radius:18px;margin-bottom:8px}
#root.msw #msw-app.cmp .orb{width:42px;height:42px;min-width:42px;min-height:42px}
#msw-app.cmp .ct b{font-size:19px}
#msw-app.cmp .ct i{width:28px;height:28px;flex-basis:28px;border-radius:10px}
#msw-app.cmp .lv,#msw-app.cmp .dock,#msw-app.cmp .tip{display:none}
#msw-app.cmp .bd{border-radius:12px}
#msw-app.cmp .c .fg{border-radius:25%}
#msw-app.cmp .c svg{width:70%;height:70%}
@keyframes msw-in{from{transform:scale(.4);opacity:0}to{transform:none;opacity:1}}
@keyframes msw-open{0%{transform:scale(.7);opacity:.2}100%{transform:none;opacity:1}}
@keyframes msw-num{0%{transform:scale(.4);opacity:0}60%{transform:scale(1.14);opacity:1}100%{transform:none}}
@keyframes msw-flag{0%{transform:scale(.2) rotate(-25deg)}100%{transform:none}}
@keyframes msw-mine{0%{transform:scale(.3);opacity:0}100%{transform:none;opacity:1}}
@keyframes msw-boom{0%{transform:scale(.6)}45%{transform:scale(1.35)}100%{transform:scale(1)}}
@keyframes msw-wave{0%,100%{transform:none}40%{transform:translateY(-5px) scale(1.06)}}
@keyframes msw-ring{from{opacity:.5;transform:scale(1.35)}to{opacity:1;transform:scale(1)}}
@keyframes msw-shake{20%,60%{transform:translateX(-6px)}40%,80%{transform:translateX(6px)}}
@keyframes msw-orb{0%,100%{transform:scale(1)}50%{transform:scale(1.06)}}
@keyframes msw-up{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes msw-bar{from{transform:scaleY(0)}to{transform:none}}
@keyframes msw-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){#msw-app *,#msw-app *::after{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'msw-app'
  root.append(style, app)
  function applyTheme() {
    const c = ctx.theme?.colors || {}
    const dark = !!ctx.theme?.dark
    app.className = dark ? 'dark' : 'light'
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
  }
  applyTheme()
  const offTheme = ctx.onThemeChange?.(() => applyTheme())

  // ── Shell (painted before any await) ──────────────────────────────────────
  app.innerHTML = `
    <div class="scroll" data-r="scroll">
      <div class="hud" data-r="hud">
        <div class="ct l"><i>${svg(IC.flag, 18)}</i><div><b data-r="left">10</b><small class="mut">Mines left</small></div></div>
        <button class="orb" data-act="orb" data-r="orb" aria-label="New game">${svg(IC.play, 24)}</button>
        <div class="ct r"><div style="text-align:right"><b data-r="clock">0:00</b><small class="mut">Time</small></div><i>${svg(IC.clock, 18)}</i></div>
        <div class="prog" aria-hidden="true"><span data-r="prog"></span></div>
      </div>
      <div class="lv" role="tablist" data-r="lv">${Object.entries(LEVELS).map(([k, L]) => `<button role="tab" data-lv="${k}">${L.name}<span>${L.w}×${L.h} · ${L.m}</span></button>`).join('')}</div>
      <div class="stage" data-r="stage"><div class="bd" data-r="bd" role="grid" aria-label="Minefield"></div></div>
      <div class="tip mut" data-r="tip" aria-live="polite"></div>
      <div data-r="side"><div class="card"><div class="sk" style="height:120px"></div></div></div>
    </div>
    <div class="dock">
      <div class="tg" data-r="tg" role="radiogroup" aria-label="Tap action"><span class="kn"></span>
        <button data-mode="dig" role="radio">${svg(IC.dig, 20)}Reveal</button>
        <button data-mode="flag" role="radio">${svg(IC.flag, 19)}Flag</button>
      </div>
      <div class="dk mut" data-r="dk">Long-press a tile to flag it</div>
    </div>`
  const el = {}
  app.querySelectorAll('[data-r]').forEach((x) => { el[x.dataset.r] = x })

  // ── State ─────────────────────────────────────────────────────────────────
  const st0 = ctx.state || {}
  let level = LEVELS[st0.level] ? st0.level : 'easy'
  let mode = st0.mode === 'flag' ? 'flag' : 'dig'
  let W = 9; let H = 9; let M = 10
  let mines = null // Uint8Array, null until the first reveal
  let adj = null // Int8Array neighbour counts
  let open = null // Uint8Array 0/1
  let flag = null // Uint8Array 0/1
  let status = 'ready' // ready | play | won | lost
  let boom = -1
  let acc = 0 // elapsed ms banked
  let runStart = 0 // Date.now() when the clock last (re)started, 0 when stopped
  let cells = []
  let sheet = null
  let tick = 0
  let stats = { easy: null, medium: null, hard: null }
  let statsReady = false
  let board = { entries: [], enabled: false }
  let saveT = 0

  const N = () => W * H
  const emptyStats = () => ({ played: 0, won: 0, streak: 0, bestStreak: 0, bestMs: 0, times: [] })
  const S = () => stats[level] || (stats[level] = emptyStats())
  const elapsed = () => acc + (runStart ? Date.now() - runStart : 0)
  function neighbours(i) {
    const r = Math.floor(i / W); const c = i % W; const out = []
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue
      const nr = r + dr; const nc = c + dc
      if (nr >= 0 && nr < H && nc >= 0 && nc < W) out.push(nr * W + nc)
    }
    return out
  }
  function computeAdj() {
    adj = new Int8Array(N())
    for (let i = 0; i < N(); i++) { if (mines[i]) { adj[i] = -1; continue } let k = 0; for (const j of neighbours(i)) k += mines[j]; adj[i] = k }
  }
  function layMines(safe) {
    // first tap safe: the tapped cell and its neighbours are kept clear (falls back to the cell alone on tiny boards)
    const ban = new Set([safe, ...neighbours(safe)])
    let pool = []; for (let i = 0; i < N(); i++) if (!ban.has(i)) pool.push(i)
    if (pool.length < M) { pool = []; for (let i = 0; i < N(); i++) if (i !== safe) pool.push(i) }
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]] }
    mines = new Uint8Array(N()); for (let k = 0; k < M; k++) mines[pool[k]] = 1
    computeAdj()
  }

  // ── Persistence of the game in progress (ctx.state) ───────────────────────
  const bits = (a) => (a ? Array.from(a).join('') : '')
  const unbits = (s, n) => { if (typeof s !== 'string' || s.length !== n || /[^01]/.test(s)) return null; const a = new Uint8Array(n); for (let i = 0; i < n; i++) a[i] = s.charCodeAt(i) - 48; return a }
  function saveGame(now) {
    if (saveT) { clearLater(saveT); saveT = 0 }
    const write = () => {
      saveT = 0
      try {
        ctx.setState({
          level, mode,
          game: { level, w: W, h: H, m: M, status, boom, ms: Math.round(elapsed()), mines: mines ? bits(mines) : null, open: bits(open), flag: bits(flag) }
        })
      } catch {}
    }
    // Each move reaches the host journal immediately; elapsed time is still derived.
    write()
  }
  function restore() {
    const g = st0.game
    if (!g || g.level !== level || !LEVELS[g.level]) return false
    const L = LEVELS[g.level]
    if (g.w !== L.w || g.h !== L.h || g.m !== L.m) return false
    W = L.w; H = L.h; M = L.m
    const o = unbits(g.open, N()); const f = unbits(g.flag, N())
    if (!o || !f) return false
    const mm = g.mines ? unbits(g.mines, N()) : null
    if (g.mines && (!mm || mm.reduce((a, b) => a + b, 0) !== M)) return false
    mines = mm; open = o; flag = f
    if (mines) computeAdj()
    status = ['ready', 'play', 'won', 'lost'].includes(g.status) ? g.status : 'ready'
    if (!mines) status = 'ready'
    boom = Number.isInteger(g.boom) ? g.boom : -1
    acc = Math.max(0, Math.min(3599e3, Number(g.ms) || 0)); runStart = 0
    return true
  }

  // ── Board DOM ─────────────────────────────────────────────────────────────
  function layout() {
    const ah = app.clientHeight || 800
    const compact = ah < 520
    app.classList.toggle('cmp', compact)
    const avail = Math.max(compact ? 160 : 240, (el.stage.clientWidth || 358))
    const gp = compact ? 2 : W >= 12 ? 3 : 4
    let cs = Math.max(22, Math.min(46, Math.floor((avail - gp * (W + 1)) / W)))
    if (compact) {
      // small card: the whole board fits under the HUD
      const room = ah - (el.hud.offsetHeight || 60) - 32
      cs = Math.max(10, Math.min(cs, Math.floor((room - gp * (H + 1)) / H)))
    }
    el.bd.style.setProperty('--w', W)
    el.bd.style.setProperty('--gp', gp + 'px')
    el.bd.style.setProperty('--cs', cs + 'px')
  }
  function buildBoard(intro) {
    el.bd.textContent = ''
    layout()
    cells = []
    const frag = document.createDocumentFragment()
    const cx = (W - 1) / 2; const cy = (H - 1) / 2
    for (let i = 0; i < N(); i++) {
      const d = document.createElement('div')
      d.className = 'c'
      d.dataset.i = i
      d.setAttribute('role', 'gridcell')
      const r = Math.floor(i / W); const c = i % W
      if ((r + c) % 2) d.classList.add('alt')
      if (intro && !reduced) d.style.setProperty('--d', Math.round(Math.hypot(r - cy, c - cx) * 34) + 'ms')
      cells.push(d); frag.appendChild(d)
    }
    el.bd.appendChild(frag)
    for (let i = 0; i < N(); i++) paintCell(i, intro ? 'in' : 'st')
  }
  const FLAG_HTML = `<span class="fg">${svg(IC.flag, 16, 2.4)}</span>`
  const MINE_HTML = svg(IC.mine, 18, 2.2)
  function paintCell(i, anim, delay) {
    const d = cells[i]; if (!d) return
    const alt = d.classList.contains('alt')
    let cls = 'c' + (alt ? ' alt' : '')
    let html = ''
    let label = 'Hidden'
    if (open[i]) {
      if (mines && mines[i]) { cls += ' x'; html = svg(IC.mine, 20, 2.2); label = 'Mine' }
      else {
        const k = adj ? adj[i] : 0
        cls += ' o' + (k ? ' n' + k + ' nb' : '')
        html = k ? String(k) : ''
        label = k ? `${k}` : 'Empty'
      }
    } else if (status === 'lost' && mines?.[i] && !flag[i]) { cls += ' mi'; html = MINE_HTML; label = 'Mine' }
    else if (status === 'lost' && flag[i] && !mines?.[i]) { cls += ' wf'; html = svg(IC.flag, 16, 2.2); label = 'Wrong flag' }
    else if (flag[i] || (status === 'won' && mines?.[i])) { cls += ' k f'; html = FLAG_HTML; label = 'Flagged' }
    else { cls += ' k' }
    if (anim === 'st') cls += ' st'
    else if (anim) cls += ' ' + anim
    if (d.className !== cls) d.className = cls
    if (delay != null) d.style.setProperty('--d', delay + 'ms')
    if (d.innerHTML !== html) d.innerHTML = html
    d.setAttribute('aria-label', label)
  }

  // ── HUD ───────────────────────────────────────────────────────────────────
  function flagsUsed() { let k = 0; if (flag) for (let i = 0; i < flag.length; i++) k += flag[i]; return k }
  function openedSafe() { let k = 0; if (open && mines) for (let i = 0; i < open.length; i++) if (open[i] && !mines[i]) k++; return k }
  function paintHud() {
    const left = status === 'won' ? 0 : M - flagsUsed()
    el.left.textContent = NUM.format(left)
    el.clock.textContent = fmtClock(elapsed())
    const p = status === 'won' ? 1 : openedSafe() / (N() - M)
    el.prog.style.width = (p * 100).toFixed(1) + '%'
    el.orb.className = 'orb' + (status === 'won' ? ' won' : status === 'lost' ? ' lost' : status === 'ready' ? ' pulse' : '')
    el.orb.innerHTML = svg(status === 'won' ? IC.trophy : status === 'lost' ? IC.boom : status === 'ready' ? IC.play : IC.redo, 26)
    el.orb.setAttribute('aria-label', status === 'ready' ? 'Shuffle a new board' : 'New game')
    el.lv.querySelectorAll('[data-lv]').forEach((b) => { const on = b.dataset.lv === level; b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false') })
    el.tg.classList.toggle('fl', mode === 'flag')
    el.tg.querySelectorAll('[data-mode]').forEach((b) => { const on = b.dataset.mode === mode; b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false') })
    el.dk.textContent = mode === 'flag' ? 'Tap flags · long-press reveals' : 'Tap reveals · long-press flags'
    paintTip()
  }
  let tipOverride = ''
  function paintTip() {
    if (tipOverride) { el.tip.innerHTML = tipOverride; return }
    let t = ''
    if (status === 'ready') t = 'Tap any tile to start — <b>the first one is always safe</b>.'
    else if (status === 'play') {
      const left = N() - M - openedSafe()
      t = left <= 5 ? `Only <b>${left}</b> safe ${left === 1 ? 'tile' : 'tiles'} left — careful!` : 'Tip: tap a fully flagged number to clear around it.'
    } else if (status === 'won') t = `<b>Cleared</b> in ${fmtTime(elapsed())}. Tap the trophy for a new board.`
    else t = 'Boom. Tap the orb or pick a size to go again.'
    el.tip.innerHTML = t
  }
  function flashTip(html, ms = 1800) {
    tipOverride = html; paintTip()
    later(() => { tipOverride = ''; paintTip() }, ms)
  }

  // ── Clock: banked elapsed + run start, frozen off-view ────────────────────
  function startClock() {
    if (status !== 'play' || ctx.paused) return
    if (!runStart) runStart = Date.now()
    if (!tick) tick = setInterval(() => { if (!ctx.paused) el.clock.textContent = fmtClock(elapsed()) }, 250)
  }
  function stopClock() {
    if (runStart) { acc += Date.now() - runStart; runStart = 0 }
    if (tick) { clearInterval(tick); tick = 0 }
    el.clock.textContent = fmtClock(elapsed())
  }

  // ── Game flow ─────────────────────────────────────────────────────────────
  function newGame(lv, intro = true) {
    closeSheet(true)
    if (lv && LEVELS[lv]) level = lv
    const L = LEVELS[level]
    W = L.w; H = L.h; M = L.m
    stopClock()
    mines = null; adj = null; open = new Uint8Array(N()); flag = new Uint8Array(N())
    status = 'ready'; boom = -1; acc = 0; runStart = 0; tipOverride = ''
    stopConfetti()
    buildBoard(intro)
    paintHud(); paintSide(); saveGame(true)
  }

  function reveal(i) {
    if (status === 'won' || status === 'lost' || open[i] || flag[i]) return
    if (!mines) { layMines(i); status = 'play'; startClock() }
    if (mines[i]) { lose(i); return }
    // flood fill, staggered by ring distance from the tap
    const q = [[i, 0]]; const seen = new Set([i]); const out = []
    while (q.length) {
      const [j, depth] = q.shift()
      if (open[j] || flag[j]) continue
      open[j] = 1; out.push([j, depth])
      if (adj[j] === 0) for (const k of neighbours(j)) if (!seen.has(k) && !open[k] && !mines[k]) { seen.add(k); q.push([k, depth + 1]) }
    }
    for (const [j, depth] of out) paintCell(j, '', reduced ? 0 : Math.min(depth * 22, 520))
    if (out.length > 1) buzz(8)
    afterMove()
  }
  function chord(i) {
    if (!open[i] || !adj || adj[i] <= 0) return
    const nb = neighbours(i)
    const f = nb.reduce((a, j) => a + flag[j], 0)
    const hidden = nb.filter((j) => !open[j] && !flag[j])
    if (!hidden.length) return
    if (f !== adj[i]) {
      // not enough flags: peek at the hidden neighbours
      hidden.forEach((j) => cells[j].classList.add('peek'))
      later(() => hidden.forEach((j) => cells[j]?.classList.remove('peek')), 220)
      if (f < adj[i]) flashTip(`This <b>${adj[i]}</b> needs ${adj[i] - f} more ${adj[i] - f === 1 ? 'flag' : 'flags'} around it.`)
      return
    }
    for (const j of hidden) { if (mines[j]) { lose(j); return } }
    for (const j of hidden) { if (!open[j]) revealQuiet(j) }
    afterMove()
  }
  function revealQuiet(i) {
    const q = [[i, 0]]; const seen = new Set([i])
    while (q.length) {
      const [j, depth] = q.shift()
      if (open[j] || flag[j]) continue
      open[j] = 1; paintCell(j, '', reduced ? 0 : Math.min(depth * 22, 400))
      if (adj[j] === 0) for (const k of neighbours(j)) if (!seen.has(k) && !open[k] && !mines[k]) { seen.add(k); q.push([k, depth + 1]) }
    }
  }
  function toggleFlag(i) {
    if (status === 'won' || status === 'lost' || open[i]) return
    if (!flag[i] && flagsUsed() >= M) { flashTip(`All <b>${M}</b> flags are out — remove one first.`); nudge(); return }
    flag[i] = flag[i] ? 0 : 1
    paintCell(i, flag[i] ? 'pop' : '')
    buzz(flag[i] ? 14 : 6)
    paintHud(); saveGame()
  }
  function afterMove() {
    if (status === 'play' && openedSafe() === N() - M) { win(); return }
    paintHud(); saveGame()
  }
  function win() {
    stopClock()
    status = 'won'
    const ms = Math.max(100, Math.round(acc))
    const s = S()
    const isBest = !s.bestMs || ms < s.bestMs
    s.played++; s.won++; s.streak++; s.bestStreak = Math.max(s.bestStreak, s.streak)
    if (isBest) s.bestMs = ms
    s.times = [...(s.times || []), ms].slice(-12)
    saveStats(level)
    const cx = (W - 1) / 2; const cy = (H - 1) / 2
    for (let i = 0; i < N(); i++) {
      if (!open[i]) paintCell(i, flag[i] ? 'wn' : 'pop', null)
      const r = Math.floor(i / W); const c = i % W
      if (!reduced) { cells[i].style.setProperty('--d', Math.round(Math.hypot(r - cy, c - cx) * 40) + 'ms'); cells[i].classList.add('wn') }
    }
    paintHud(); paintSide(); saveGame(true)
    buzz([20, 40, 30])
    burst()
    recordBest()
    later(() => winSheet(ms, isBest, s), reduced ? 200 : 900)
  }
  function lose(i) {
    stopClock()
    status = 'lost'; boom = i; open[i] = 1
    const s = S(); s.played++; s.streak = 0
    saveStats(level)
    const br = Math.floor(i / W); const bc = i % W
    paintCell(i, '')
    for (let j = 0; j < N(); j++) {
      if (j === i) continue
      if ((mines[j] && !flag[j]) || (flag[j] && !mines[j])) {
        const d = reduced ? 0 : 120 + Math.round(Math.hypot(Math.floor(j / W) - br, j % W - bc) * 45)
        paintCell(j, '', d)
      }
    }
    if (!reduced) { el.bd.classList.remove('shake'); void el.bd.offsetWidth; el.bd.classList.add('shake') }
    buzz([60, 30, 90])
    paintHud(); paintSide(); saveGame(true)
    later(() => loseSheet(s), reduced ? 200 : 1300)
  }
  let nudgeAt = 0
  function nudge() {
    const now = Date.now(); if (now - nudgeAt < 400 || reduced) return; nudgeAt = now
    el.bd.classList.remove('shake'); void el.bd.offsetWidth; el.bd.classList.add('shake')
  }
  const buzz = (p) => { try { navigator.vibrate?.(p) } catch {} }

  // ── Sheets ────────────────────────────────────────────────────────────────
  function winSheet(ms, isBest, s) {
    if (status !== 'won') return
    openSheet(`
      <div class="ico w">${svg(IC.trophy, 32)}</div>
      <h3>Field cleared!</h3>
      <div class="tm">${fmtTime(ms)}</div>
      ${isBest ? `<div class="badge">${s.won > 1 ? 'New best time' : 'First win on ' + esc(LEVELS[level].name)}</div>` : `<p class="mut">Best on ${esc(LEVELS[level].name)}: ${fmtTime(s.bestMs)}</p>`}
      <div class="srow"><div><b>${NUM.format(s.streak)}</b><span class="mut">streak</span></div><div><b>${PCT.format(s.won / Math.max(1, s.played))}</b><span class="mut">win rate</span></div><div><b>${NUM.format(s.won)}</b><span class="mut">wins</span></div></div>
      <div class="acts"><button class="btn pri" data-a="again">${svg(IC.redo, 18)}Play again</button>${level !== 'hard' ? `<button class="btn sec" data-a="up">Try ${esc(LEVELS[level === 'easy' ? 'medium' : 'hard'].name)}</button>` : ''}</div>`,
    { again: () => newGame(), up: () => newGame(level === 'easy' ? 'medium' : 'hard') })
  }
  function loseSheet(s) {
    if (status !== 'lost') return
    const pct = openedSafe() / (N() - M)
    openSheet(`
      <div class="ico l">${svg(IC.boom, 32)}</div>
      <h3>Boom!</h3>
      <p class="mut">You cleared ${PCT.format(pct)} of the field in ${fmtTime(elapsed())}.${s.bestMs ? ` Best: ${fmtTime(s.bestMs)}.` : ''}</p>
      <div class="acts"><button class="btn pri" data-a="again">${svg(IC.redo, 18)}Try again</button><button class="btn sec" data-a="look">Look at the board</button></div>`,
    { again: () => newGame(), look: () => closeSheet() })
  }
  function confirmSwitch(next, label) {
    openSheet(`
      <div class="ico q">${svg(IC.redo, 30)}</div>
      <h3>Abandon this board?</h3>
      <p class="mut">Your current game (${fmtClock(elapsed())}) will count as a loss.</p>
      <div class="acts"><button class="btn pri" data-a="go">${esc(label)}</button><button class="btn sec" data-a="keep">Keep playing</button></div>`,
    { go: () => { const s = S(); s.played++; s.streak = 0; saveStats(level); newGame(next) }, keep: () => closeSheet() })
  }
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
    if (dismissed) s.onDismiss?.()
    s.layer.classList.remove('open'); s.panel.style.transform = ''
    if (instant || reduced) s.layer.remove(); else later(() => s.layer.remove(), 340)
  }

  // ── Confetti (canvas, stops on its own) ───────────────────────────────────
  function burst() {
    if (reduced || ctx.paused) return
    stopConfetti()
    const cv = document.createElement('canvas'); cv.className = 'confetti'
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const Wd = app.clientWidth; const Hd = app.clientHeight
    cv.width = Wd * dpr; cv.height = Hd * dpr
    cv.style.width = Wd + 'px'; cv.style.height = Hd + 'px'
    app.appendChild(cv)
    const g = cv.getContext('2d'); g.scale(dpr, dpr)
    const cols = ['#2f6bff', '#00b8d9', '#ff5a4e', '#fbbf24', '#22c55e', '#a78bfa']
    const parts = Array.from({ length: 120 }, (_, k) => ({
      x: k % 2 ? Wd * 0.15 : Wd * 0.85, y: Hd * 0.32, vx: (k % 2 ? 1 : -1) * (2 + Math.random() * 7), vy: -Math.random() * 12 - 3,
      s: 5 + Math.random() * 6, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.35, c: cols[k % cols.length]
    }))
    confetti = { cv, g, parts, t0: 0, W: Wd, H: Hd }
    kick()
  }
  function drawConfetti(now) {
    const k = confetti
    if (!k.t0) k.t0 = now
    const life = (now - k.t0) / 2600
    k.g.clearRect(0, 0, k.W, k.H)
    if (life >= 1) { stopConfetti(); return }
    k.g.globalAlpha = Math.min(1, (1 - life) * 2.5)
    for (const p of k.parts) {
      p.vy += 0.34; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.rot += p.vr
      k.g.save(); k.g.translate(p.x, p.y); k.g.rotate(p.rot); k.g.fillStyle = p.c
      k.g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); k.g.restore()
    }
  }
  function stopConfetti() { if (confetti) { confetti.cv.remove(); confetti = null } }

  // ── Records (ctx.store, one key per level) & leaderboard (ctx.usage) ───────
  function cleanStats(v) {
    const s = emptyStats()
    if (!v || typeof v !== 'object') return s
    for (const k of ['played', 'won', 'streak', 'bestStreak', 'bestMs']) s[k] = Math.max(0, Math.round(Number(v[k]) || 0))
    s.times = Array.isArray(v.times) ? v.times.map(Number).filter((x) => Number.isFinite(x) && x > 0).slice(-12) : []
    s.won = Math.min(s.won, s.played)
    return s
  }
  const pending = new Set()
  let statsT = 0
  function saveStats(lv) {
    pending.add(lv)
    if (statsT) clearLater(statsT)
    statsT = later(flushStats, 400)
  }
  function flushStats() {
    statsT = 0
    for (const lv of pending) {
      const v = stats[lv]; if (!v) continue
      ctx.store.put('stats:' + lv, { ...v, updatedAt: Date.now() }).catch(() => { if (alive) flashTip('Could not save your record — it will retry on the next game.', 2600) })
    }
    pending.clear()
  }
  function paintSide() {
    if (!statsReady) return
    const s = S()
    const L = LEVELS[level]
    let html = ''
    if (!s.played) {
      html += `<div class="card"><h2>How to play<em class="mut">${esc(L.name)} · ${L.m} mines</em></h2><div class="how">
        <div><i class="h1">${svg(IC.dig, 18)}</i><span><b>Tap</b> a tile to reveal it. Numbers count the mines touching that tile.</span></div>
        <div><i class="h2">${svg(IC.flag, 17)}</i><span><b>Long-press</b> (or switch to Flag) to mark a tile you know is a mine.</span></div>
        <div><i class="h3">2</i><span><b>Tap a number</b> once its mines are flagged to clear all around it.</span></div>
      </div></div>`
    } else {
      const times = s.times || []
      const mx = Math.max(...times, 1)
      const bars = times.length ? `<div class="bars" aria-label="Recent winning times">${times.map((t, k) => `<i class="${t === s.bestMs ? 'pb' : ''}" style="--h:${Math.max(10, Math.round(t / mx * 100))}%;--i:${k}"></i>`).join('')}</div>` : ''
      html += `<div class="card"><h2>${esc(L.name)} records<em class="mut">${L.w}×${L.h} · ${L.m} mines</em></h2>
        <div class="best"><div><div class="big${s.bestMs ? '' : ' none'}">${fmtTime(s.bestMs)}</div><small class="mut">${s.bestMs ? 'best time' : 'no win yet — clear a board to set one'}</small></div>${bars}</div>
        <div class="kp"><div><b>${PCT.format(s.won / Math.max(1, s.played))}</b><span class="mut">win rate</span></div><div><b>${NUM.format(s.streak)}</b><span class="mut">streak · best ${NUM.format(s.bestStreak)}</span></div><div><b>${NUM.format(s.played)}</b><span class="mut">played</span></div></div></div>`
    }
    if (board.enabled) {
      const me = ctx.user?.id
      const rows = board.entries.filter((e) => e.t[level] > 0).sort((a, b) => a.t[level] - b.t[level]).slice(0, 10)
      if (rows.length) {
        html += `<div class="card"><h2>${svg(IC.crown, 18)}Fastest on ${esc(L.name)}</h2><div class="lb">${rows.map((e, i) => {
          const nm = e.name || e.username || 'Player'
          const av = e.avatarUrl ? `<img src="${esc(ctx.image ? ctx.image(e.avatarUrl) : e.avatarUrl)}" alt="" loading="lazy" decoding="async">` : esc(nm.charAt(0).toUpperCase())
          return `<div class="lr${e.userId === me ? ' me' : ''}" style="--i:${i}"><span class="rk${i < 3 ? ' m' + i : ' mut'}">${i + 1}</span><span class="av">${av}</span><span class="nm">${esc(nm)}${e.userId === me ? ' <span class="mut">(you)</span>' : ''}</span><span class="pts">${fmtTime(e.t[level])}</span></div>`
        }).join('')}</div></div>`
      }
    }
    el.side.innerHTML = html
  }
  async function loadBoard() {
    try {
      const list = await ctx.usage?.list?.({ limit: 100 })
      if (!alive) return
      const entries = (Array.isArray(list) ? list : []).map((e) => ({
        ...e, t: Object.fromEntries(Object.keys(LEVELS).map((k) => [k, Number(e?.data?.[k]) || 0]))
      })).filter((e) => Object.values(e.t).some((x) => x > 0))
      board = { entries, enabled: entries.length > 0 }
    } catch { board = { entries: [], enabled: false } }
    paintSide()
  }
  async function recordBest() {
    try {
      const data = {}
      for (const k of Object.keys(LEVELS)) if (stats[k]?.bestMs) data[k] = stats[k].bestMs
      const ok = await ctx.usage?.record?.(data)
      if (ok && alive) loadBoard()
    } catch {}
  }

  // ── Input: tap, long-press, chord, right-click ────────────────────────────
  let press = null
  const cellAt = (t) => { const c = t?.closest?.('.c'); return c && el.bd.contains(c) ? Number(c.dataset.i) : -1 }
  function primary(i) { if (status === 'ready') reveal(i); else if (mode === 'flag' && !open[i]) toggleFlag(i); else if (open[i]) chord(i); else reveal(i) }
  function secondary(i) { if (open[i]) chord(i); else if (mode === 'flag') reveal(i); else toggleFlag(i) }
  el.bd.addEventListener('pointerdown', (e) => {
    if (sheet || (e.pointerType === 'mouse' && e.button !== 0)) return
    const i = cellAt(e.target); if (i < 0) return
    if (status === 'won' || status === 'lost') return
    if (press) clearLater(press.t)
    press = { i, x: e.clientX, y: e.clientY, id: e.pointerId, fired: false, t: 0 }
    if (!open[i]) {
      cells[i].classList.add('hold')
      press.t = later(() => {
        if (!press || press.i !== i) return
        press.fired = true
        cells[i]?.classList.remove('hold')
        secondary(i)
      }, LONG)
    }
  })
  el.bd.addEventListener('pointermove', (e) => {
    if (!press || e.pointerId !== press.id) return
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) cancelPress()
  })
  function cancelPress() { if (!press) return; clearLater(press.t); cells[press.i]?.classList.remove('hold'); press = null }
  el.bd.addEventListener('pointerup', (e) => {
    if (!press || e.pointerId !== press.id) return
    const p = press; press = null
    clearLater(p.t); cells[p.i]?.classList.remove('hold')
    if (!p.fired) primary(p.i)
  })
  el.bd.addEventListener('pointercancel', cancelPress)
  el.bd.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') cancelPress() })
  el.bd.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    if (press?.fired) return
    const i = cellAt(e.target); if (i < 0 || sheet) return
    cancelPress()
    if (status !== 'won' && status !== 'lost') secondary(i)
  })

  app.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act],[data-lv],[data-mode]'); if (!b || b.closest('.layer')) return
    if (b.dataset.mode) { mode = b.dataset.mode; paintHud(); saveGame(); buzz(5); return }
    if (b.dataset.lv) {
      const lv = b.dataset.lv
      if (lv === level && status !== 'won' && status !== 'lost') return
      if (status === 'play') confirmSwitch(lv, `Switch to ${LEVELS[lv].name}`)
      else newGame(lv)
      return
    }
    if (b.dataset.act === 'orb') {
      if (status === 'play') confirmSwitch(level, 'New board')
      else newGame()
    }
  })
  const onKey = (e) => { if (sheet && e.key === 'Escape') closeSheet(false, true); else if (e.key === 'f' && !e.metaKey && !e.ctrlKey) { mode = mode === 'flag' ? 'dig' : 'flag'; paintHud(); saveGame() } }
  document.addEventListener('keydown', onKey)

  // ── Pause / resume / cleanup ──────────────────────────────────────────────
  const offPause = ctx.onPause?.(() => {
    cancelPress(); stopClock(); saveGame(true); stopConfetti()
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
    if (statsT) { clearLater(statsT); flushStats() }
  })
  const offResume = ctx.onResume?.(() => { layout(); startClock() })
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => layout()) : null
  ro?.observe(el.stage); ro?.observe(app)
  ctx.onCleanup(() => {
    if (status === 'play') { stopClock(); saveGame(true) }
    alive = false
    if (statsT) { clearLater(statsT); flushStats() }
    if (raf) cancelAnimationFrame(raf)
    if (tick) clearInterval(tick)
    for (const t of timers) clearTimeout(t)
    timers.clear()
    stopConfetti()
    ro?.disconnect()
    document.removeEventListener('keydown', onKey)
    offTheme?.(); offPause?.(); offResume?.()
  })

  // ── Start: restore the board (ctx.state), then the records (ctx.store) ────
  if (restore()) {
    buildBoard(false)
    paintHud()
    if (status === 'play') startClock()
    if (status === 'play' && openedSafe() > 0) flashTip('Welcome back — your board and clock were kept.', 2600)
  } else newGame(level, true)

  try {
    const list = await Promise.all(Object.keys(LEVELS).map((k) => ctx.store.get('stats:' + k).catch(() => null)))
    if (!alive) return
    Object.keys(LEVELS).forEach((k, idx) => { stats[k] = cleanStats(list[idx]) })
  } catch {
    Object.keys(LEVELS).forEach((k) => { stats[k] = stats[k] || emptyStats() })
  }
  statsReady = true
  paintSide()
  if (status === 'won' || status === 'lost') paintHud()
  loadBoard()
}
