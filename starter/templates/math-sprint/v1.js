// nexow:mobile-ready
// Math Sprint — 60-second mental maths sprints across ten levels, from sums to 10 up to
// two-digit multiplication. A custom keypad (no system keyboard), answers check themselves,
// hit a level's target to unlock the next one, earn up to three stars per level.
// Storage: ctx.store 'sprint:<id>' = one finished sprint (score, misses, per-answer times).
// ctx.state: { lv, sample, run } — selected level, sample preview toggle, paused sprint.
// Leaderboard via ctx.usage only when the widget is published (private: solo bests).

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'ms'
  root.innerHTML = ''

  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const NUM = new Intl.NumberFormat('en-US')
  const PCT = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 0 })
  const TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
  const DAYF = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const secs = (ms) => (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s'
  const DUR = 60000
  const svg = (inner, size = 20, fill = false) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="${fill ? 'currentColor' : 'none'}" stroke="${fill ? 'none' : 'currentColor'}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    back: '<path d="M21 5H9l-6 7 6 7h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z"/><path d="M17 9l-5 6M12 9l5 6"/>',
    skip: '<path d="M5 5l7 7-7 7"/><path d="M13 5l7 7-7 7"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    star: '<path d="M12 2.8l2.75 5.8 6.3.75-4.65 4.35 1.2 6.25L12 16.9 6.4 19.95l1.2-6.25L2.95 9.35l6.3-.75z"/>',
    flame: '<path d="M12 22c4.2 0 7-2.9 7-6.8 0-3.3-2.1-5.4-3.6-7.2-.4 1.9-1.3 3.1-2.4 3.6.3-3.4-1.1-6.5-4-8.6-.2 3.4-1.9 5.6-3.4 7.6C4.6 12.1 5 13.6 5 15.2 5 19.1 7.8 22 12 22z"/>',
    play: '<path d="M7 4.5v15l12.5-7.5z"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
    redo: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/>',
    pause: '<path d="M8 5v14M16 5v14"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2"/>'
  }
  const star = (on, size = 14) => `<i class="st${on ? ' on' : ''}">${svg(IC.star, size, true)}</i>`

  // ── Levels ──────────────────────────────────────────────────────────────────
  const ri = (a, b) => a + Math.floor(Math.random() * (b - a + 1))
  const coin = () => Math.random() < 0.5
  const add = (a, b) => ({ q: `${a} + ${b}`, a: a + b, op: '+' })
  const sub = (a, b) => ({ q: `${a} − ${b}`, a: a - b, op: '−' })
  const mul = (a, b) => (coin() ? { q: `${a} × ${b}`, a: a * b, op: '×' } : { q: `${b} × ${a}`, a: a * b, op: '×' })
  const div = (d, n) => ({ q: `${d * n} ÷ ${d}`, a: n, op: '÷' })
  const LEVELS = [
    { name: 'Warm-up', tag: 'Sums to 10', target: 22, gen: () => { const a = ri(1, 9); return add(a, ri(1, 10 - a)) } },
    { name: 'Teens', tag: 'Sums to 20', target: 18, gen: () => { const a = ri(3, 15); return add(a, ri(2, 20 - a)) } },
    { name: 'Take away', tag: 'Minus within 20', target: 17, gen: () => { const a = ri(6, 20); return sub(a, ri(1, a - 1)) } },
    { name: 'Plus & minus', tag: 'Up to 60', target: 14, gen: () => (coin() ? add(ri(12, 48), ri(3, 19)) : sub(ri(22, 60), ri(3, 19))) },
    { name: 'Tables 2–5', tag: '× 2 to 5', target: 17, gen: () => mul(ri(2, 5), ri(2, 10)) },
    { name: 'Tables 6–9', tag: '× 6 to 9', target: 14, gen: () => mul(ri(6, 9), ri(2, 10)) },
    { name: 'Divide', tag: '÷ up to 90', target: 13, gen: () => div(ri(2, 9), ri(2, 10)) },
    { name: 'All four', tag: 'Every operation', target: 12, gen: () => LEVELS[[3, 4, 5, 6][ri(0, 3)]].gen() },
    { name: 'Double digits', tag: '2-digit ±, × 11–12', target: 10, gen: () => { const k = ri(0, 2); if (k === 0) return add(ri(23, 79), ri(14, 69)); if (k === 1) { const a = ri(40, 99); return sub(a, ri(12, a - 10)) } return mul(ri(11, 12), ri(2, 12)) } },
    { name: 'Grandmaster', tag: 'Big ×, squares', target: 9, gen: () => { const k = ri(0, 3); if (k === 0) return mul(ri(12, 49), ri(3, 9)); if (k === 1) { const n = ri(11, 20); return { q: `${n}²`, a: n * n, op: '×' } } if (k === 2) return div(ri(6, 12), ri(6, 12)); return add(ri(120, 480), ri(35, 99)) } }
  ]
  const starsAt = (lv) => { const t = LEVELS[lv].target; return [t, Math.ceil(t * 1.35), Math.ceil(t * 1.7)] }
  const starsFor = (lv, score) => starsAt(lv).filter((s) => score >= s).length

  // ── Timers & the single rAF loop (clock fuse during a sprint, tweens, confetti) ──
  let alive = true
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const unlater = (t) => { if (t) { clearTimeout(t); timers.delete(t) } }
  const tweens = new Map()
  let confetti = null
  let raf = 0
  function loop(now) {
    if (run && run.phase === 'go') paintClock()
    for (const [k, t] of tweens) {
      if (!t.start) t.start = now
      const p = Math.min(1, (now - t.start) / t.dur)
      t.apply(t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3)))
      if (p >= 1) tweens.delete(k)
    }
    if (confetti) drawConfetti(now)
    raf = alive && !ctx.paused && (tweens.size || confetti || (run && run.phase === 'go')) ? requestAnimationFrame(loop) : 0
  }
  const kick = () => { if (!raf && alive && !ctx.paused) raf = requestAnimationFrame(loop) }
  function tween(key, from, to, apply, dur = 700) {
    if (reduced || ctx.paused || from === to) { tweens.delete(key); apply(to); return }
    apply(from); tweens.set(key, { from, to, apply, dur, start: 0 }); kick()
  }

  // ── Styles ──────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.ms{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important}
#root.ms *{overflow-wrap:normal;max-width:none!important}
#root.ms svg,#root.ms canvas{max-height:none!important;max-width:none!important}
#ms-app{--ink:#1f45f5;--inkb:#1f45f5;--ink2:#4f7bff;--hi:#ffd43b;--ok:#12b76a;--bad:#f04438;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;color:var(--tx);background-color:var(--page);
  background-image:linear-gradient(var(--gridc) 1px,transparent 1px),linear-gradient(90deg,var(--gridc) 1px,transparent 1px);background-size:22px 22px;background-position:-1px -1px;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#ms-app.light{--page:color-mix(in srgb,var(--tbg) 93%,#e3e9ff);--gridc:rgba(31,69,245,.055);--card:var(--tbg);--line:rgba(31,69,245,.07);--shadow:0 1px 2px rgba(20,32,94,.05),0 10px 28px -14px rgba(20,32,94,.28);--soft:rgba(31,69,245,.07);--key:var(--tbg);--keysh:0 1px 0 rgba(20,32,94,.10),0 6px 14px -10px rgba(20,32,94,.35)}
#ms-app.dark{--page:color-mix(in srgb,var(--tbg) 90%,#14206b);--gridc:rgba(140,165,255,.05);--card:color-mix(in srgb,var(--tbg) 88%,#3a4a9a);--line:rgba(255,255,255,.08);--shadow:none;--soft:rgba(140,165,255,.10);--key:color-mix(in srgb,var(--tbg) 84%,#4a5aa8);--keysh:inset 0 1px 0 rgba(255,255,255,.06);--ink:#6f8fff;--inkb:#3256f0;--ink2:#93acff}
#ms-app .mut{color:color-mix(in srgb,var(--tx) 56%,transparent)}
#ms-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .12s ease,background .2s,opacity .2s,box-shadow .2s}
#ms-app button:active{transform:scale(.96)}
#ms-app .sc{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#ms-app .hd{display:flex;align-items:center;gap:11px;margin:2px 0 14px}
#ms-app .logo{flex:0 0 42px;width:42px;height:42px;border-radius:13px;background:var(--inkb);color:#fff;display:grid;grid-template-columns:1fr 1fr;place-items:center;padding:6px;box-shadow:0 8px 18px -8px color-mix(in srgb,var(--ink) 80%,transparent);font-weight:900;font-size:13px;line-height:1}
#ms-app .logo span:nth-child(2){color:var(--hi)}
#ms-app .ttl{flex:1;min-width:0}
#ms-app .ttl b{display:block;font-size:22px;font-weight:850;letter-spacing:-.03em;line-height:1.1}
#ms-app .ttl span{font-size:13px}
#root.ms #ms-app .chip{display:inline-flex;align-items:center;gap:5px;min-height:34px;min-width:0;padding:0 12px;border-radius:999px;font-size:13.5px;font-weight:750;white-space:nowrap;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow)}
#ms-app .chip.hot{color:#e8590c}
#ms-app .chip.hot svg{color:#fd7e14}
#ms-app .banner{display:flex;align-items:center;gap:10px;padding:10px 10px 10px 14px;margin-bottom:12px;border-radius:16px;background:color-mix(in srgb,var(--hi) 30%,var(--card));border:1px solid color-mix(in srgb,var(--hi) 60%,transparent);font-size:13.5px;line-height:1.3}
#ms-app .banner p{margin:0;flex:1;min-width:0}
#root.ms #ms-app .banner button{flex:0 0 auto;min-height:36px;min-width:0;padding:0 13px;border-radius:11px;font-size:13.5px;font-weight:750;background:var(--card);white-space:nowrap}
#ms-app .hero{position:relative;overflow:hidden;border-radius:24px;padding:16px 16px 14px;color:#fff;margin-bottom:12px;
  background:linear-gradient(rgba(255,255,255,.07) 1px,transparent 1px) 0 0/18px 18px,linear-gradient(90deg,rgba(255,255,255,.07) 1px,transparent 1px) 0 0/18px 18px,linear-gradient(150deg,#1636e0,#3f6dff 70%,#5b8cff);
  box-shadow:0 18px 36px -18px rgba(22,54,224,.7)}
#ms-app.dark .hero{background:linear-gradient(rgba(255,255,255,.06) 1px,transparent 1px) 0 0/18px 18px,linear-gradient(90deg,rgba(255,255,255,.06) 1px,transparent 1px) 0 0/18px 18px,linear-gradient(150deg,#1129b8,#2f57e8 70%,#4572f5);box-shadow:none;border:1px solid rgba(255,255,255,.1)}
#ms-app .hl{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:650}
#ms-app .lvp{padding:4px 9px;border-radius:8px;background:rgba(255,255,255,.18);font-size:12px;font-weight:850;letter-spacing:.06em;text-transform:uppercase;white-space:nowrap}
#ms-app .hl .nm{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ms-app .hl .sts{display:flex;gap:2px}
#ms-app .st{display:inline-flex;color:color-mix(in srgb,currentColor 28%,transparent);font-style:normal}
#ms-app .st.on{color:var(--hi)}
#ms-app .hero .st{color:rgba(255,255,255,.28)}
#ms-app .hero .st.on{color:var(--hi)}
#ms-app .tick{height:64px;overflow:hidden;margin:12px 0 10px;-webkit-mask:linear-gradient(transparent,#000 18%,#000 82%,transparent);mask:linear-gradient(transparent,#000 18%,#000 82%,transparent)}
#ms-app .tk{animation:ms-tick 10s cubic-bezier(.7,0,.25,1) infinite}
#ms-app .tk div{height:64px;display:flex;align-items:center;gap:12px;font-size:42px;font-weight:850;letter-spacing:-.03em;white-space:nowrap}
#ms-app .tk mark{background:var(--hi);color:#14205e;border-radius:10px;padding:0 10px;line-height:1.12;box-shadow:0 6px 14px -8px rgba(0,0,0,.5)}
#ms-app .tk .eq{opacity:.65;font-weight:700}
@keyframes ms-tick{0%,20%{transform:translateY(0)}25%,45%{transform:translateY(-64px)}50%,70%{transform:translateY(-128px)}75%,95%{transform:translateY(-192px)}100%{transform:translateY(-256px)}}
#ms-app .hm{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:12px}
#ms-app .hm div{background:rgba(255,255,255,.13);border-radius:14px;padding:8px 10px;min-width:0}
#ms-app .hm b{display:block;font-size:20px;font-weight:850;letter-spacing:-.02em;line-height:1.15;white-space:nowrap}
#ms-app .hm span{font-size:11.5px;font-weight:650;opacity:.78;white-space:nowrap}
#root.ms #ms-app .go{display:flex;width:100%;align-items:center;justify-content:center;gap:9px;min-height:54px;border-radius:17px;background:var(--hi);color:#14205e;font-size:17px;font-weight:850;letter-spacing:-.01em;white-space:nowrap;box-shadow:0 10px 22px -12px rgba(0,0,0,.6),inset 0 -2px 0 rgba(0,0,0,.08)}
#root.ms #ms-app .ghost{display:block;width:100%;min-height:44px;margin-top:6px;border-radius:14px;color:#fff;font-size:14.5px;font-weight:700;background:rgba(255,255,255,.12)}
#ms-app .card{background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:22px;padding:14px 14px 15px;margin-bottom:12px;animation:ms-in .45s ease both;animation-delay:calc(var(--i,0) * 60ms)}
#ms-app h2{margin:0 0 11px;font-size:15.5px;font-weight:800;display:flex;align-items:baseline;gap:8px;letter-spacing:-.01em}
#ms-app h2 .mut{margin-left:auto;font-size:12.5px;font-weight:650}
#ms-app .lvg{display:grid;grid-template-columns:repeat(5,1fr);gap:7px}
#root.ms #ms-app .lt{position:relative;min-height:58px;min-width:0;border-radius:15px;background:var(--soft);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;font-size:19px;font-weight:850;white-space:nowrap}
#ms-app .lt .sts{display:flex;gap:1px}
#ms-app .lt .st{color:color-mix(in srgb,var(--tx) 18%,transparent)}
#ms-app .lt .st.on{color:#f5b400}
#root.ms #ms-app .lt.sel{background:var(--inkb);color:#fff;box-shadow:0 8px 16px -8px color-mix(in srgb,var(--ink) 90%,transparent)}
#ms-app .lt.sel .st{color:rgba(255,255,255,.3)}
#ms-app .lt.sel .st.on{color:var(--hi)}
#root.ms #ms-app .lt.lock{color:color-mix(in srgb,var(--tx) 32%,transparent);background:transparent;border:1.5px dashed color-mix(in srgb,var(--tx) 14%,transparent)}
#ms-app .lt.lock svg{opacity:.7}
#ms-app .lvname{margin-top:10px;font-size:13px;text-align:center}
#ms-app .how{display:grid;gap:10px}
#ms-app .how div{display:flex;gap:12px;align-items:flex-start;font-size:14.5px;line-height:1.35}
#ms-app .how i{flex:0 0 28px;height:28px;border-radius:9px;display:grid;place-items:center;font-style:normal;font-weight:850;font-size:14px;color:var(--ink);background:var(--soft)}
#ms-app .how b{display:block;font-size:15px}
#ms-app .bars{position:relative;display:flex;align-items:flex-end;justify-content:flex-end;gap:5px;height:118px;padding-top:16px}
#ms-app .bars .b{flex:0 0 calc((100% - 55px) / 12);min-width:0;position:relative;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center}
#ms-app .bars .b i{display:block;width:100%;border-radius:7px 7px 3px 3px;background:color-mix(in srgb,var(--ink) 30%,transparent);transform-origin:bottom;animation:ms-grow .6s cubic-bezier(.2,.9,.3,1) both;animation-delay:calc(var(--i) * 35ms)}
#ms-app .bars .b.hit i{background:var(--ink)}
#ms-app .bars .b.top i{background:linear-gradient(var(--hi),#f5b400)}
#ms-app .bars .b span{font-size:10.5px;font-weight:750;margin-bottom:3px;white-space:nowrap}
#ms-app .tline{position:absolute;left:0;right:0;border-top:1.5px dashed color-mix(in srgb,var(--bad) 70%,transparent);pointer-events:none}
#ms-app .tline em{position:absolute;left:0;top:-17px;font-style:normal;font-size:10.5px;font-weight:800;color:var(--bad);background:var(--card);padding:0 4px;border-radius:4px}
#ms-app .cap{display:flex;justify-content:space-between;font-size:12px;margin-top:8px}
#ms-app .facts{display:flex;flex-wrap:wrap;gap:7px}
#ms-app .fact{display:inline-flex;align-items:baseline;gap:7px;padding:8px 11px;border-radius:12px;background:var(--soft);font-size:15px;font-weight:800;white-space:nowrap}
#ms-app .fact small{font-size:12px;font-weight:700;color:color-mix(in srgb,var(--tx) 55%,transparent)}
#ms-app .fact.m small{color:var(--bad)}
#root.ms #ms-app .sbtn{display:flex;width:100%;align-items:center;justify-content:center;gap:8px;min-height:46px;margin-top:12px;border-radius:14px;font-size:15px;font-weight:750;background:color-mix(in srgb,var(--ink) 12%,transparent);color:var(--ink);white-space:nowrap}
#ms-app .grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
#ms-app .grid3 div{background:var(--soft);border-radius:14px;padding:10px;min-width:0}
#ms-app .grid3 b{display:block;font-size:19px;font-weight:850;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ms-app .grid3 span{font-size:11.5px;font-weight:600;white-space:nowrap}
#ms-app .rows{display:flex;flex-direction:column}
#root.ms #ms-app .row{display:flex;align-items:center;gap:11px;width:100%;min-height:54px;padding:6px 2px;text-align:left;border-radius:0;font-size:15px;animation:ms-in .4s ease both;animation-delay:calc(var(--i) * 40ms)}
#ms-app .row+.row{border-top:1px solid var(--line)}
#ms-app .row .lb{flex:0 0 34px;height:34px;border-radius:11px;display:grid;place-items:center;font-weight:850;font-size:15px;background:var(--soft);color:var(--ink)}
#ms-app .row .lb.hit{background:var(--inkb);color:#fff}
#ms-app .row .mid{flex:1;min-width:0}
#ms-app .row .mid b{display:block;font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ms-app .row .mid span{font-size:12.5px;white-space:nowrap}
#ms-app .row .rs{text-align:right;white-space:nowrap}
#ms-app .row .rs b{display:block;font-size:19px;font-weight:850}
#ms-app .row .rs .sts{display:flex;justify-content:flex-end;gap:1px}
#ms-app .row .st{color:color-mix(in srgb,var(--tx) 16%,transparent)}
#ms-app .row .st.on{color:#f5b400}
#ms-app .tagS{font-size:10.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;padding:2px 6px;border-radius:6px;background:color-mix(in srgb,var(--hi) 45%,transparent);color:color-mix(in srgb,var(--tx) 85%,transparent);margin-left:5px;vertical-align:2px}
#root.ms #ms-app .more{display:block;width:100%;min-height:42px;margin-top:4px;border-radius:12px;font-size:14px;font-weight:700;color:var(--ink)}
#root.ms #ms-app .foot{display:block;margin:6px auto 0;min-height:44px;padding:0 16px;font-size:13.5px;font-weight:650;color:color-mix(in srgb,var(--tx) 50%,transparent)}
#ms-app .sk{border-radius:22px;background:linear-gradient(90deg,var(--soft),color-mix(in srgb,var(--tx) 9%,transparent),var(--soft));background-size:200% 100%;animation:ms-sh 1.3s linear infinite;margin-bottom:12px}
#ms-app .err{margin:40px 8px;text-align:center}
#ms-app .err b{display:block;font-size:19px;margin-bottom:6px}
#ms-app .err p{margin:0 0 16px;font-size:14.5px}
#root.ms #ms-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:50px;min-width:44px;padding:0 22px;border-radius:16px;font-size:16px;font-weight:800;white-space:nowrap}
#ms-app .btn.pri{background:var(--inkb);color:#fff;box-shadow:0 10px 22px -12px color-mix(in srgb,var(--ink) 90%,transparent)}
#ms-app .btn.hi{background:var(--hi);color:#14205e}
#ms-app .btn.sec{background:var(--soft)}
#ms-app .btn.dng{background:color-mix(in srgb,var(--bad) 14%,transparent);color:var(--bad)}
/* play */
#ms-app .play{position:absolute;inset:0;z-index:10;display:flex;flex-direction:column;background-color:var(--page);background-image:inherit;background-size:22px 22px;padding:10px 14px max(14px,env(safe-area-inset-bottom));animation:ms-up .32s cubic-bezier(.2,.9,.25,1) both}
#ms-app .pt{display:flex;align-items:center;gap:10px}
#root.ms #ms-app .ib{flex:0 0 44px;width:44px;height:44px;min-height:44px;min-width:44px;border-radius:14px;display:grid;place-items:center;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow)}
#ms-app .pt .pl{flex:1;min-width:0;font-size:14px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ms-app .pt .pl small{display:block;font-size:12px;font-weight:650}
#ms-app .psc{position:relative;text-align:right;min-width:64px}
#ms-app .psc b{display:block;font-size:30px;font-weight:900;letter-spacing:-.04em;line-height:1;color:var(--ink)}
#ms-app .psc span{font-size:11px;font-weight:750;letter-spacing:.06em;text-transform:uppercase}
#ms-app .plus{position:absolute;right:0;top:-6px;font-weight:900;font-size:16px;color:var(--ok);pointer-events:none;animation:ms-float .7s ease-out forwards}
#ms-app .fuse{display:flex;align-items:center;gap:10px;margin:12px 0 4px}
#ms-app .fz{position:relative;flex:1;height:12px;border-radius:6px;background:var(--soft)}
#ms-app .fz .fill{position:absolute;inset:0;border-radius:6px;overflow:hidden}
#ms-app .fz .bar,#ms-app .fz .spw{position:absolute;inset:0;will-change:transform}
#ms-app .fz .bar{background:linear-gradient(90deg,var(--ink),var(--ink2));border-radius:6px}
#ms-app .fz .spw i{position:absolute;right:-7px;top:50%;width:14px;height:14px;margin-top:-7px;border-radius:50%;background:var(--hi);box-shadow:0 0 0 4px color-mix(in srgb,var(--hi) 35%,transparent),0 0 14px 2px var(--hi)}
#ms-app .fuse b{flex:0 0 44px;text-align:right;font-size:22px;font-weight:900;letter-spacing:-.03em}
#ms-app .play.late .fz .bar{background:linear-gradient(90deg,#f04438,#fd7e14)}
#ms-app .play.late .fuse b{color:var(--bad);animation:ms-pulse 1s ease infinite}
#ms-app .goal{display:flex;align-items:center;gap:12px;margin:14px 2px 0}
#ms-app .gm{position:relative;flex:1;height:6px;border-radius:3px;background:var(--soft)}
#ms-app .gf{position:absolute;left:0;top:0;bottom:0;border-radius:3px;background:linear-gradient(90deg,#f5b400,var(--hi));transition:width .3s ease}
#ms-app .gm i{position:absolute;top:50%;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;display:grid;place-items:center;background:var(--card);border:1px solid var(--line);color:color-mix(in srgb,var(--tx) 22%,transparent);transition:color .2s,transform .2s;font-style:normal}
#ms-app .gm i:last-child{margin-left:-21px}
#ms-app .gm i.on{color:#f5b400;transform:scale(1.15)}
#ms-app .goal span{flex:0 0 auto;font-size:12.5px;font-weight:750;white-space:nowrap;color:color-mix(in srgb,var(--tx) 60%,transparent);min-width:92px;text-align:right}
#ms-app .stage{position:relative;flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px}
#ms-app .combo{position:absolute;top:4px;left:50%;margin-left:-60px;width:120px;justify-content:center;height:28px;display:flex;align-items:center;gap:5px;padding:0 11px;border-radius:999px;font-size:13px;font-weight:850;color:#e8590c;background:color-mix(in srgb,#fd7e14 15%,transparent);opacity:0;transform:scale(.8);transition:opacity .2s,transform .2s}
#ms-app .combo.on{opacity:1;transform:none}
#ms-app .combo.pop{animation:ms-pop .35s ease}
#ms-app .qc{position:relative;width:100%;border-radius:26px;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);padding:22px 12px 20px;text-align:center}
#ms-app .qc.ok{animation:ms-ok .32s ease}
#ms-app .qt{display:block;font-size:clamp(44px,15vw,64px);font-weight:900;letter-spacing:-.04em;line-height:1.05;white-space:nowrap}
#ms-app .qt.in{animation:ms-qin .22s cubic-bezier(.2,.9,.3,1.2) both}
#ms-app .ans{display:inline-flex;align-items:center;justify-content:center;gap:4px;margin-top:12px;min-width:120px;height:62px;padding:0 18px;border-radius:16px;background:color-mix(in srgb,var(--hi) 30%,transparent);border-bottom:3px solid var(--hi);font-size:40px;font-weight:900;letter-spacing:-.02em}
#ms-app .ans .eq{opacity:.4;margin-right:6px;font-weight:700}
#ms-app .ans .ph{opacity:.25}
#ms-app .ans .car{width:3px;height:36px;border-radius:2px;background:var(--ink);animation:ms-blink 1s steps(1) infinite}
#ms-app .ans.bad{background:color-mix(in srgb,var(--bad) 16%,transparent);border-bottom-color:var(--bad);color:var(--bad);animation:ms-shake .32s ease}
#ms-app .trail{width:100%;display:flex;flex-direction:column;align-items:center;gap:3px;min-height:72px}
#ms-app .trail div{font-size:15px;font-weight:700;white-space:nowrap;display:flex;gap:8px;align-items:center;animation:ms-in .25s ease both}
#ms-app .trail div:nth-child(2){opacity:.6}#ms-app .trail div:nth-child(3){opacity:.32}
#ms-app .trail .tm{font-size:12.5px;font-weight:750;padding:1px 7px;border-radius:7px;background:var(--soft)}
#ms-app .trail .ok{color:var(--ok)}#ms-app .trail .sk2{color:color-mix(in srgb,var(--tx) 45%,transparent)}
#ms-app .ov{position:absolute;inset:0;z-index:3;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;text-align:center;border-radius:26px;background:color-mix(in srgb,var(--page) 80%,transparent);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}
#ms-app .ov .cnt{font-size:110px;font-weight:900;letter-spacing:-.06em;line-height:1;color:var(--ink);animation:ms-cnt .6s ease both}
#ms-app .ov h3{margin:0;font-size:26px;font-weight:900;letter-spacing:-.02em}
#ms-app .ov p{margin:0;font-size:15px}
#ms-app .ov .stamp{font-size:64px;font-weight:900;letter-spacing:-.04em;color:var(--bad);transform:rotate(-8deg);border:5px solid var(--bad);border-radius:18px;padding:0 18px;animation:ms-stamp .4s cubic-bezier(.2,.9,.3,1.3) both}
#ms-app .pad{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:10px;touch-action:manipulation}
#root.ms #ms-app .k{min-height:clamp(54px,8.2dvh,70px);min-width:0;border-radius:18px;background:var(--key);box-shadow:var(--keysh);border:1px solid var(--line);font-size:28px;font-weight:800;display:flex;align-items:center;justify-content:center;transition:transform .08s,background .12s}
#ms-app .k.dn{transform:scale(.94);background:color-mix(in srgb,var(--ink) 16%,var(--key))}
#root.ms #ms-app .k.fn{font-size:13px;font-weight:800;flex-direction:column;gap:2px;color:color-mix(in srgb,var(--tx) 62%,transparent)}
#ms-app .k:disabled{opacity:.45}
/* sheets */
#ms-app .layer{position:absolute;inset:0;z-index:30;display:flex;flex-direction:column;justify-content:flex-end}
#ms-app .scrim{position:absolute;inset:0;background:rgba(8,14,40,.45);opacity:0;transition:opacity .28s}
#root.ms #ms-app .sheet{max-height:93%!important}
#ms-app .sheet{position:relative;width:100%;overflow:auto;overscroll-behavior:contain;background:var(--card);border-radius:28px 28px 0 0;border-top:1px solid var(--line);box-shadow:0 -12px 40px rgba(8,14,40,.25);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding:0 18px max(18px,env(safe-area-inset-bottom))}
#ms-app.dark .sheet{background:color-mix(in srgb,var(--tbg) 84%,#3a4a9a)}
#ms-app .layer.open .scrim{opacity:1}
#ms-app .layer.open .sheet{transform:none}
#ms-app .sheet.drag{transition:none}
#ms-app .grab{display:flex;justify-content:center;padding:9px 0 8px;touch-action:none}
#ms-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 20%,transparent)}
#ms-app .rh{text-align:center}
#ms-app .rh small{font-size:13px;font-weight:650}
#ms-app .rh h3{margin:2px 0 0;font-size:24px;font-weight:900;letter-spacing:-.025em}
#ms-app .big{font-size:92px;font-weight:900;letter-spacing:-.06em;line-height:.95;margin-top:8px;color:var(--ink)}
#ms-app .bigc{font-size:14px;font-weight:650;margin-top:2px}
#ms-app .rst{display:flex;justify-content:center;gap:6px;margin:12px 0 4px}
#ms-app .rst .st{color:color-mix(in srgb,var(--tx) 13%,transparent)}
#ms-app .rst .st.on{color:#f5b400;animation:ms-star .5s cubic-bezier(.2,.9,.3,1.4) both;animation-delay:calc(var(--i) * 160ms + 200ms)}
#ms-app .nx{text-align:center;font-size:13.5px;margin:4px 0 14px}
#ms-app .nx b{color:var(--ink)}
#ms-app .badge{display:inline-flex;align-items:center;gap:6px;padding:5px 12px;border-radius:999px;font-size:13px;font-weight:850;background:var(--hi);color:#14205e;margin-top:8px}
#ms-app .pace{display:flex;align-items:flex-end;gap:2px;height:64px;margin:12px 0 4px}
#ms-app .pace i{flex:1;min-width:0;border-radius:3px 3px 1px 1px;background:var(--ink);animation:ms-grow .5s ease both;animation-delay:calc(var(--i) * 18ms);transform-origin:bottom}
#ms-app .pace i.f{background:var(--ok)}#ms-app .pace i.s{background:#fd9a3e}#ms-app .pace i.m{background:var(--bad)}#ms-app .pace i.sk{background:color-mix(in srgb,var(--tx) 22%,transparent)}
#ms-app .legend{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11.5px;font-weight:650;margin-bottom:14px}
#ms-app .legend span{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
#ms-app .legend i{width:9px;height:9px;border-radius:3px;display:inline-block}
#ms-app .sec-t{font-size:13px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;margin:16px 0 8px;color:color-mix(in srgb,var(--tx) 55%,transparent)}
#ms-app .acts{display:flex;flex-direction:column;gap:8px;margin-top:18px}
#ms-app .acts .btn{width:100%}
#ms-app .cf p{margin:4px 0 16px;font-size:15px;line-height:1.4;text-align:center}
#ms-app .lbr{display:flex;align-items:center;gap:10px;min-height:44px}
#ms-app .lbr .rk{flex:0 0 24px;font-weight:850;text-align:center}
#ms-app .lbr .av{flex:0 0 30px;height:30px;border-radius:50%;background:var(--inkb);color:#fff;display:grid;place-items:center;font-weight:800;font-size:13px;overflow:hidden}
#ms-app .lbr .av img{width:100%;height:100%;object-fit:cover}
#ms-app .lbr .nm{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:650}
#ms-app .lbr.me{background:var(--soft);border-radius:12px;padding:0 6px}
#ms-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:60;transform:translate(-50%,20px);opacity:0;padding:11px 16px;border-radius:14px;background:#14205e;color:#fff;font-size:14px;font-weight:650;white-space:nowrap;box-shadow:0 10px 30px rgba(0,0,0,.25);transition:opacity .25s,transform .25s;pointer-events:none}
#ms-app .toast.on{opacity:1;transform:translate(-50%,0)}
#ms-app .confetti{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:50}
@keyframes ms-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes ms-up{from{opacity:0;transform:translateY(24px)}to{opacity:1;transform:none}}
@keyframes ms-grow{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@keyframes ms-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes ms-float{0%{transform:translateY(4px);opacity:0}20%{opacity:1}100%{transform:translateY(-22px);opacity:0}}
@keyframes ms-shake{20%,60%{transform:translateX(-7px)}40%,80%{transform:translateX(7px)}}
@keyframes ms-ok{40%{transform:scale(1.03);box-shadow:0 0 0 4px color-mix(in srgb,var(--ok) 35%,transparent)}}
@keyframes ms-qin{from{opacity:0;transform:translateY(10px) scale(.96)}to{opacity:1;transform:none}}
@keyframes ms-pop{50%{transform:scale(1.18)}}
@keyframes ms-blink{50%{opacity:0}}
@keyframes ms-pulse{50%{transform:scale(1.12)}}
@keyframes ms-cnt{from{opacity:0;transform:scale(1.6)}to{opacity:1;transform:none}}
@keyframes ms-stamp{from{opacity:0;transform:rotate(-8deg) scale(1.8)}to{opacity:1;transform:rotate(-8deg) scale(1)}}
@keyframes ms-star{from{transform:scale(0) rotate(-40deg)}to{transform:none}}
#ms-app.parked,#ms-app.parked *{animation-play-state:paused!important}
@media (prefers-reduced-motion:reduce){#ms-app *{animation:none!important;transition:none!important}}
`
  root.appendChild(style)
  const app = document.createElement('div')
  app.id = 'ms-app'
  root.appendChild(app)

  function applyTheme() {
    const c = ctx.theme?.colors || {}
    const bg = c.background || '#ffffff'
    let dark = ctx.theme?.dark
    if (typeof dark !== 'boolean') { const m = /^#?([0-9a-f]{6})$/i.exec(bg.trim()); dark = m ? parseInt(m[1].slice(0, 2), 16) * 0.3 + parseInt(m[1].slice(2, 4), 16) * 0.59 + parseInt(m[1].slice(4), 16) * 0.11 < 128 : false }
    app.style.setProperty('--tbg', bg)
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
    app.classList.toggle('dark', dark)
    app.classList.toggle('light', !dark)
  }
  applyTheme()
  if (ctx.paused) app.classList.add('parked')
  const offTheme = ctx.onThemeChange?.(() => applyTheme())

  // Skeleton before the first await.
  const scroll = document.createElement('div')
  scroll.className = 'sc'
  app.appendChild(scroll)
  scroll.innerHTML = `<div class="hd"><div class="logo"><span>+</span><span>×</span><span>−</span><span>÷</span></div><div class="ttl"><b>Math Sprint</b><span class="mut">Loading your sprints…</span></div></div>
<div class="sk" style="height:268px"></div><div class="sk" style="height:170px"></div><div class="sk" style="height:150px"></div>`

  // ── Data ─────────────────────────────────────────────────────────────────────
  let sprints = [] // real sprints from ctx.store, newest first
  let sampleCache = null
  let board = [] // ctx.usage entries
  let showAll = false
  let lv = Number.isInteger(ctx.state?.lv) ? ctx.state.lv : null
  let run = null

  const isSample = () => !!ctx.state?.sample
  function samples() {
    if (sampleCache) return sampleCache
    let s = 7
    const rnd = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646 }
    const T = new Date(); T.setHours(0, 0, 0, 0)
    const plan = [[0, 17], [0, 21], [0, 24], [1, 16], [1, 19], [2, 15], [1, 20], [2, 18], [3, 12], [3, 15], [4, 14], [4, 18], [3, 16], [5, 11], [5, 13], [4, 21], [5, 15]]
    const out = plan.map(([l, score], i) => {
      const day = Math.max(0, 13 - Math.round(i * 0.8))
      const t = T.getTime() - day * 864e5 + (8 + Math.floor(rnd() * 12)) * 36e5 + Math.floor(rnd() * 59) * 6e4
      const miss = Math.floor(rnd() * 3), skip = rnd() < 0.3 ? 1 : 0
      const items = []
      const per = DUR / (score + skip + 0.6)
      for (let k = 0; k < score + skip; k++) {
        const g = LEVELS[l].gen()
        const slowFact = /7 × 8|8 × 7|6 × 9|9 × 6|7 × 6|8 × 6|56 ÷ 7|13 − 7|15 − 8/.test(g.q)
        items.push({ q: g.q, a: g.a, op: g.op, ms: Math.round(per * (0.55 + rnd() * 0.9) * (slowFact ? 1.9 : 1)), m: k < miss ? 1 : 0, s: k === score + skip - 1 && skip ? 1 : 0 })
      }
      return { id: 'sample-' + i, t, lv: l, score, miss, skip, streak: Math.max(4, score - 3 - miss * 2), items, sample: true }
    })
    sampleCache = out.sort((a, b) => b.t - a.t)
    return sampleCache
  }
  const all = () => (isSample() ? [...sprints, ...samples()].sort((a, b) => b.t - a.t) : sprints)

  function derive(realOnly = false) {
    const list = realOnly ? sprints : all()
    const best = LEVELS.map(() => 0), count = LEVELS.map(() => 0)
    for (const r of list) { if (r.lv >= 0 && r.lv < LEVELS.length) { best[r.lv] = Math.max(best[r.lv], r.score); count[r.lv]++ } }
    const unlocked = LEVELS.map((_, i) => i === 0 || best[i - 1] >= LEVELS[i - 1].target || count[i] > 0)
    let top = 0
    unlocked.forEach((u, i) => { if (u) top = i })
    const days = new Set(list.map((r) => dayKey(r.t)))
    let streak = 0
    const d = new Date(); d.setHours(12, 0, 0, 0)
    if (!days.has(dayKey(d.getTime()))) d.setDate(d.getDate() - 1)
    while (days.has(dayKey(d.getTime()))) { streak++; d.setDate(d.getDate() - 1) }
    let solved = 0, tries = 0, ms = 0
    for (const r of list) { solved += r.score; tries += r.score + r.miss; for (const it of r.items || []) if (!it.s) ms += it.ms }
    return { list, best, count, unlocked, top, streak, solved, acc: tries ? solved / tries : 0, avg: solved ? ms / solved : 0, starsTotal: best.reduce((a, b, i) => a + starsFor(i, b), 0) }
  }
  const dayKey = (t) => { const d = new Date(t); return d.getFullYear() * 1e4 + (d.getMonth() + 1) * 100 + d.getDate() }
  function when(t) {
    const today = dayKey(Date.now()), k = dayKey(t)
    const y = new Date(); y.setDate(y.getDate() - 1)
    if (k === today) return 'Today, ' + TIME.format(t)
    if (k === dayKey(y.getTime())) return 'Yesterday, ' + TIME.format(t)
    return DAYF.format(t)
  }
  // Facts that cost the most time recently (misses weigh in), for the "Tricky facts" drill.
  function tricky(list, lvOnly = null) {
    const agg = new Map()
    for (const r of list.slice(0, 40)) {
      if (lvOnly !== null && r.lv !== lvOnly) continue
      for (const it of r.items || []) {
        const g = agg.get(it.q) || { q: it.q, a: it.a, op: it.op, ms: 0, n: 0, m: 0, k: 0 }
        g.ms += it.s ? 9000 : it.ms; g.n++; g.m += it.m || 0; g.k += it.s ? 1 : 0
        agg.set(it.q, g)
      }
    }
    return [...agg.values()].map((g) => ({ ...g, avg: g.ms / g.n, w: g.ms / g.n + g.m * 1600 })).filter((g) => g.avg > 2200 || g.m || g.k).sort((a, b) => b.w - a.w).slice(0, 6)
  }

  async function load() {
    try {
      const rows = await ctx.store.list()
      sprints = (rows || []).filter((r) => r && typeof r.key === 'string' && r.key.startsWith('sprint:') && r.value && Number.isInteger(r.value.lv)).map((r) => r.value).sort((a, b) => b.t - a.t)
      return true
    } catch (e) {
      scroll.innerHTML = `<div class="hd"><div class="logo"><span>+</span><span>×</span><span>−</span><span>÷</span></div><div class="ttl"><b>Math Sprint</b><span class="mut">Offline</span></div></div>
<div class="card err"><b>Couldn't load your sprints</b><p class="mut">${esc(e?.message || 'Something went wrong.')}</p><button class="btn pri" data-act="retry">${svg(IC.redo, 18)} Retry</button></div>`
      return false
    }
  }
  async function loadBoard() {
    try { const l = await ctx.usage?.list?.({ limit: 200 }); board = Array.isArray(l) ? l : [] } catch { board = [] }
  }

  // ── Home ─────────────────────────────────────────────────────────────────────
  function renderHome() {
    const D = derive()
    if (lv === null || lv < 0 || lv >= LEVELS.length) lv = D.top
    if (!D.unlocked[lv]) lv = D.top
    const L = LEVELS[lv]
    const first = !D.list.length
    const mine = D.list.filter((r) => r.lv === lv)
    const st = starsFor(lv, D.best[lv])
    const ticker = []
    const seen = new Set()
    while (ticker.length < 4) { const g = L.gen(); if (!seen.has(g.q) || seen.size > 30) { seen.add(g.q); ticker.push(g) } }
    ticker.push(ticker[0])
    const nextGoal = D.best[lv] >= L.target ? (st < 3 ? `${starsAt(lv)[st]} for ${st + 1} stars` : 'All stars earned') : `${L.target} to unlock ${lv + 1 < LEVELS.length ? 'Level ' + (lv + 2) : 'the crown'}`
    let h = `<div class="hd"><div class="logo"><span>+</span><span>×</span><span>−</span><span>÷</span></div><div class="ttl"><b>Math Sprint</b><span class="mut">60 seconds. No calculator.</span></div>
${D.streak ? `<span class="chip hot">${svg(IC.flame, 15, true)} ${D.streak} day${D.streak > 1 ? 's' : ''}</span>` : `<span class="chip">${svg(IC.target, 15)} ${D.starsTotal}/30</span>`}</div>`
    if (isSample()) h += `<div class="banner"><p><b>Sample progress.</b> These sprints are examples to show the app — your own replace them.</p><button data-act="unsample">Remove</button></div>`
    h += `<section class="hero"><div class="hl"><span class="lvp">Level ${lv + 1}</span><span class="nm">${esc(L.name)} · ${esc(L.tag)}</span><span class="sts">${[0, 1, 2].map((i) => star(i < st, 15)).join('')}</span></div>
<div class="tick"><div class="tk">${ticker.map((g) => `<div><span>${esc(g.q)}</span><span class="eq">=</span><mark>${g.a}</mark></div>`).join('')}</div></div>
<div class="hm"><div><b data-tw="best">${D.best[lv] || '—'}</b><span>Best</span></div><div><b>${L.target}</b><span>Target</span></div><div><b>${mine.length}</b><span>Sprints</span></div></div>
<button class="go" data-act="start">${svg(IC.play, 18, true)} Start 60-second sprint</button>
${first ? `<button class="ghost" data-act="sample">Preview with sample progress</button>` : `<div class="lvname" style="color:rgba(255,255,255,.8);margin-top:9px">${esc(nextGoal)}</div>`}</section>`
    const nUnl = D.unlocked.filter(Boolean).length
    h += `<section class="card" style="--i:1"><h2>Levels <span class="mut">${nUnl} of ${LEVELS.length} unlocked</span></h2><div class="lvg">${LEVELS.map((x, i) => {
      if (!D.unlocked[i]) return `<button class="lt lock" data-lv="${i}" aria-label="Level ${i + 1} locked">${svg(IC.lock, 18)}</button>`
      const s = starsFor(i, D.best[i])
      return `<button class="lt${i === lv ? ' sel' : ''}" data-lv="${i}" aria-label="Level ${i + 1}, ${s} stars">${i + 1}<span class="sts">${[0, 1, 2].map((k) => star(k < s, 9)).join('')}</span></button>`
    }).join('')}</div></section>`
    if (first) {
      h += `<section class="card" style="--i:2"><h2>How a sprint works</h2><div class="how">
<div><i>1</i><span><b>60 seconds on the clock</b><span class="mut">Answer as many as you can before the fuse burns out.</span></span></div>
<div><i>2</i><span><b>Just type the answer</b><span class="mut">It checks itself — no Enter key. Wrong digits shake and clear.</span></span></div>
<div><i>3</i><span><b>Hit the target, unlock the next level</b><span class="mut">Ten levels, from sums to 10 up to squares and big times tables.</span></span></div></div></section>`
    } else {
      const last = mine.slice(0, 12).reverse()
      const maxY = Math.max(L.target * 1.25, ...last.map((r) => r.score), 1)
      const bestIdx = last.reduce((bi, r, i) => (r.score > (last[bi]?.score ?? -1) ? i : bi), -1)
      h += `<section class="card" style="--i:2"><h2>Level ${lv + 1} sprints <span class="mut">target ${L.target}</span></h2>`
      if (last.length) {
        h += `<div class="bars"><div class="tline" style="bottom:${(L.target / maxY) * 100 * 0.86}%"><em>${L.target}</em></div>${last.map((r, i) => `<div class="b${r.score >= L.target ? ' hit' : ''}${i === bestIdx ? ' top' : ''}" style="--i:${i}"><span>${r.score}</span><i style="height:${Math.max(4, (r.score / maxY) * 86)}%"></i></div>`).join('')}</div>
<div class="cap mut"><span>${esc(when(last[0].t).split(',')[0])}</span><span>Latest</span></div></section>`
      } else h += `<p class="mut" style="margin:0;font-size:14.5px;line-height:1.4">No sprints on this level yet. Your scores will chart here against the target line.</p></section>`
      const tf = tricky(D.list, lv)
      if (tf.length) {
        h += `<section class="card" style="--i:3"><h2>Tricky facts <span class="mut">Level ${lv + 1}, slowest lately</span></h2><div class="facts">${tf.map((f) => `<span class="fact${f.m || f.k ? ' m' : ''}">${esc(f.q)} = ${f.a}<small>${f.m ? f.m + ' miss' + (f.m > 1 ? 'es' : '') : f.k ? 'skipped' : secs(f.avg)}</small></span>`).join('')}</div>
<button class="sbtn" data-act="drill">${svg(IC.bolt, 17, true)} Drill these in a sprint</button></section>`
      }
      h += `<section class="card" style="--i:4"><h2>All-time</h2><div class="grid3"><div><b>${NUM.format(D.list.length)}</b><span class="mut">Sprints</span></div><div><b>${NUM.format(D.solved)}</b><span class="mut">Solved</span></div><div><b>${D.avg ? (D.avg / 1000).toFixed(1) + 's' : '—'}</b><span class="mut">Per answer</span></div><div><b>${PCT.format(D.acc)}</b><span class="mut">Accuracy</span></div><div><b>${D.starsTotal}<small style="font-size:13px" class="mut">/30</small></b><span class="mut">Stars</span></div><div><b>${Math.max(0, ...D.list.map((r) => r.streak || 0))}</b><span class="mut">Best streak</span></div></div></section>`
      const rows = D.list.slice(0, showAll ? 40 : 6)
      h += `<section class="card" style="--i:5"><h2>Recent sprints</h2><div class="rows">${rows.map((r, i) => {
        const s = starsFor(r.lv, r.score)
        return `<button class="row" data-sprint="${esc(r.id)}" style="--i:${i}"><span class="lb${r.score >= LEVELS[r.lv].target ? ' hit' : ''}">${r.lv + 1}</span><span class="mid"><b>${esc(LEVELS[r.lv].name)}${r.drill ? '<span class="tagS">Drill</span>' : ''}${r.sample ? '<span class="tagS">Sample</span>' : ''}</b><span class="mut">${esc(when(r.t))} · ${PCT.format(r.score / Math.max(1, r.score + r.miss))} accuracy</span></span><span class="rs"><b>${r.score}</b><span class="sts">${[0, 1, 2].map((k) => star(k < s, 10)).join('')}</span></span></button>`
      }).join('')}</div>${D.list.length > 6 ? `<button class="more" data-act="more">${showAll ? 'Show less' : `Show all ${Math.min(40, D.list.length)}`}</button>` : ''}</section>`
    }
    const lb = leaderboard(lv)
    if (lb.length) {
      h += `<section class="card" style="--i:6"><h2>Leaderboard <span class="mut">Level ${lv + 1}</span></h2>${lb.map((e, i) => `<div class="lbr${e.userId === ctx.user?.id ? ' me' : ''}"><span class="rk">${i + 1}</span><span class="av">${e.avatarUrl ? `<img src="${esc(ctx.image ? ctx.image(e.avatarUrl) : e.avatarUrl)}" alt="" loading="lazy">` : esc((e.name || e.username || '?')[0].toUpperCase())}</span><span class="nm">${esc(e.name || e.username || 'Player')}</span><b>${e.score}</b></div>`).join('')}</section>`
    }
    if (sprints.length) h += `<button class="foot" data-act="reset">Reset progress</button>`
    const top = scroll.scrollTop
    scroll.innerHTML = h
    scroll.scrollTop = top
  }
  function leaderboard(l) {
    const by = new Map()
    for (const e of board) {
      const d = e?.data
      const sc = Array.isArray(d?.bests) ? d.bests[l] : null
      if (typeof sc !== 'number' || sc <= 0) continue
      const k = e.userId || e.username
      if (!by.has(k) || by.get(k).score < sc) by.set(k, { ...e, score: sc })
    }
    return [...by.values()].sort((a, b) => b.score - a.score).slice(0, 5)
  }

  scroll.addEventListener('click', async (e) => {
    const t = e.target.closest('button')
    if (!t || !scroll.contains(t)) return
    const act = t.dataset.act
    if (t.dataset.lv !== undefined) {
      const i = Number(t.dataset.lv)
      const D = derive()
      if (!D.unlocked[i]) { const p = LEVELS[i - 1]; toast(`Score ${p.target} on Level ${i} to unlock`); return }
      lv = i; ctx.setState({ lv }); renderHome(); return
    }
    if (t.dataset.sprint) { const r = all().find((x) => x.id === t.dataset.sprint); if (r) openResult(r, null); return }
    if ((act === 'start' || act === 'drill') && isSample()) { const R = derive(true); if (!R.unlocked[lv]) { lv = R.top; ctx.setState({ lv }); toast(`Sample levels are a preview — starting at Level ${lv + 1}`) } }
    if (act === 'start') startSprint(lv, null)
    else if (act === 'drill') { const tf = tricky(all(), lv); startSprint(lv, tf.length ? tf : null) }
    else if (act === 'sample') { ctx.setState({ sample: true }); lv = samples()[0].lv; ctx.setState({ lv }); renderHome(); toast('Sample progress loaded') }
    else if (act === 'unsample') { ctx.setState({ sample: false }); lv = null; renderHome(); toast('Sample removed') }
    else if (act === 'more') { showAll = !showAll; renderHome() }
    else if (act === 'reset') confirmReset()
    else if (act === 'retry') { scroll.innerHTML = `<div class="sk" style="height:268px;margin-top:56px"></div><div class="sk" style="height:170px"></div>`; if (await load()) renderHome() }
  })

  // ── Sprint ───────────────────────────────────────────────────────────────────
  let playEl = null, tickId = 0, endT = 0
  const $ = (s) => playEl?.querySelector(s)
  function nextQ() {
    const recent = run.items.slice(-3).map((x) => x.q).concat(run.cur ? [run.cur.q] : [])
    let g
    for (let tries = 0; tries < 12; tries++) {
      g = run.focus && run.focus.length && Math.random() < 0.55 ? { ...run.focus[ri(0, run.focus.length - 1)] } : LEVELS[run.lv].gen()
      if (!recent.includes(g.q)) break
    }
    run.cur = { q: g.q, a: g.a, op: g.op, t0: Date.now(), m: 0 }
    run.typed = ''
  }
  function startSprint(l, focus, resume = null) {
    closeLayer(true)
    if (resume) {
      run = { ...resume, typed: '', phase: 'paused', cur: { ...resume.cur, t0: Date.now() } }
    } else {
      run = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), lv: l, focus: focus ? focus.map((f) => ({ q: f.q, a: f.a, op: f.op })) : null, left: DUR, score: 0, miss: 0, skip: 0, streak: 0, best: 0, items: [], cur: null, typed: '', phase: 'count' }
      nextQ()
    }
    playEl = document.createElement('div')
    playEl.className = 'play'
    const L = LEVELS[run.lv]
    playEl.innerHTML = `<div class="pt"><button class="ib" data-p="quit" aria-label="Quit sprint">${svg(IC.x, 20)}</button><div class="pl">Level ${run.lv + 1} · ${esc(L.name)}${run.focus ? ' · Drill' : ''}<small class="mut">Target ${L.target} · best ${derive().best[run.lv] || '—'}</small></div><div class="psc"><b data-score>${run.score}</b><span class="mut">solved</span></div></div>
<div class="fuse"><div class="fz"><div class="fill"><div class="bar"></div></div><div class="spw"><i></i></div></div><b data-secs>60</b></div>
<div class="goal"><div class="gm"><div class="gf" data-gf></div>${starsAt(run.lv).map((v, i) => `<i style="left:${(v / starsAt(run.lv)[2]) * 100}%" data-gs="${i}">${svg(IC.star, 12, true)}</i>`).join('')}</div><span data-goal></span></div>
<div class="stage"><div class="combo">${svg(IC.flame, 14, true)} <span data-combo></span></div><div class="qc"><span class="qt in" data-q></span><div class="ans" data-ans></div></div><div class="trail" data-trail></div></div>
<div class="pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => `<button class="k" data-k="${d}">${d}</button>`).join('')}<button class="k fn" data-k="skip" aria-label="Skip">${svg(IC.skip, 20)}Skip</button><button class="k" data-k="0">0</button><button class="k fn" data-k="del" aria-label="Delete">${svg(IC.back, 22)}</button></div>`
    app.appendChild(playEl)
    bindPad()
    paintQ(); paintAns(); paintTrail(); paintClock(); paintGoal()
    if (resume) showPausedOverlay()
    else countIn()
  }
  function countIn() {
    run.phase = 'count'
    const stage = $('.stage')
    let n = 3
    const ov = document.createElement('div')
    ov.className = 'ov'
    stage.appendChild(ov)
    const step = () => {
      if (!run || run.phase !== 'count') return
      if (n === 0) { ov.remove(); go(); return }
      ov.innerHTML = `<div class="cnt">${n}</div>`
      n--
      run.countT = later(step, reduced ? 350 : 650)
    }
    step()
  }
  function go() {
    run.phase = 'go'
    run.endAt = Date.now() + run.left
    run.cur.t0 = Date.now() - (run.cur.el || 0); run.cur.el = 0
    unlater(endT); endT = later(timeUp, run.left)
    clearInterval(tickId); tickId = setInterval(paintClock, 250)
    paintAns(); paintClock(); kick()
  }
  function remaining() { return run.phase === 'go' ? Math.max(0, run.endAt - Date.now()) : run.left }
  function paintClock() {
    if (!run || !playEl) return
    const left = remaining(), f = left / DUR
    const pct = (f - 1) * 100
    const bar = $('.fz .bar'), sp = $('.fz .spw')
    if (bar) bar.style.transform = `translateX(${pct}%)`
    if (sp) sp.style.transform = `translateX(${pct}%)`
    const s = Math.ceil(left / 1000)
    const el = $('[data-secs]')
    if (el && el.textContent !== String(s)) el.textContent = s
    playEl.classList.toggle('late', run.phase === 'go' && left <= 10000)
  }
  function paintGoal() {
    const at = starsAt(run.lv), f = $('[data-gf]'), lab = $('[data-goal]')
    if (!f) return
    f.style.width = Math.min(100, (run.score / at[2]) * 100) + '%'
    at.forEach((v, i) => $(`[data-gs="${i}"]`)?.classList.toggle('on', run.score >= v))
    const s = at.filter((v) => run.score >= v).length
    lab.textContent = s === 0 ? `${at[0] - run.score} to target` : s < 3 ? `${at[s] - run.score} to ${s + 1} stars` : 'All three stars!'
  }
  function paintQ() { const q = $('[data-q]'); if (!q) return; q.textContent = run.cur.q; q.classList.remove('in'); void q.offsetWidth; q.classList.add('in') }
  function paintAns(bad = '') {
    const a = $('[data-ans]'); if (!a) return
    const len = String(run.cur.a).length
    a.classList.toggle('bad', !!bad)
    if (bad) { a.innerHTML = `<span class="eq">=</span>${esc(bad)}`; return }
    a.innerHTML = `<span class="eq">=</span>${esc(run.typed)}${run.phase === 'go' ? '<span class="car"></span>' : ''}${run.typed ? '' : `<span class="ph">${'?'.repeat(Math.min(len, 3))}</span>`}`
  }
  function paintTrail() {
    const t = $('[data-trail]'); if (!t) return
    t.innerHTML = run.items.slice(-3).reverse().map((it) => `<div>${it.s ? `<span class="sk2">${esc(it.q)} = ${it.a}</span><span class="tm">skipped</span>` : `<span class="ok">✓</span><span>${esc(it.q)} = ${it.a}</span><span class="tm">${secs(it.ms)}</span>`}</div>`).join('')
  }
  function paintCombo(pop) {
    const c = $('.combo'); if (!c) return
    c.classList.toggle('on', run.streak >= 3)
    $('[data-combo]').textContent = `${run.streak} in a row`
    if (pop) { c.classList.remove('pop'); void c.offsetWidth; c.classList.add('pop') }
  }
  let badT = 0
  function press(k) {
    if (!run || run.phase !== 'go') return
    if (k === 'del') { run.typed = run.typed.slice(0, -1); paintAns(); return }
    if (k === 'skip') {
      const now = Date.now()
      run.items.push({ q: run.cur.q, a: run.cur.a, op: run.cur.op, ms: now - run.cur.t0, m: run.cur.m, s: 1 })
      run.skip++; run.streak = 0
      nextQ(); paintQ(); paintAns(); paintTrail(); paintCombo(false); snapshot(); return
    }
    if (run.typed.length >= 5) return
    unlater(badT)
    run.typed += k
    const ans = String(run.cur.a)
    if (run.typed === ans) {
      const now = Date.now()
      run.items.push({ q: run.cur.q, a: run.cur.a, op: run.cur.op, ms: now - run.cur.t0, m: run.cur.m, s: 0 })
      run.score++; run.streak++; run.best = Math.max(run.best, run.streak)
      const sc = $('[data-score]'); sc.textContent = run.score; paintGoal()
      const plus = document.createElement('span'); plus.className = 'plus'; plus.textContent = '+1'; $('.psc').appendChild(plus); later(() => plus.remove(), 700)
      const qc = $('.qc'); qc.classList.remove('ok'); void qc.offsetWidth; qc.classList.add('ok')
      nextQ(); paintQ(); paintAns(); paintTrail(); paintCombo(run.streak % 5 === 0 && run.streak >= 5); snapshot()
    } else if (run.typed.length >= ans.length || !ans.startsWith(run.typed)) {
      const bad = run.typed
      run.cur.m++; run.miss++; run.streak = 0; run.typed = ''
      try { navigator.vibrate?.(18) } catch {}
      paintAns(bad); paintCombo(false)
      badT = later(() => { if (run && run.phase === 'go') paintAns() }, 380)
    } else paintAns()
  }
  function bindPad() {
    const pad = $('.pad')
    let lastDown = 0
    const flash = (b) => { b.classList.add('dn'); later(() => b.classList.remove('dn'), 110) }
    pad.addEventListener('pointerdown', (e) => {
      const b = e.target.closest('[data-k]'); if (!b) return
      e.preventDefault(); lastDown = Date.now(); flash(b); press(b.dataset.k)
    })
    pad.addEventListener('click', (e) => {
      const b = e.target.closest('[data-k]'); if (!b) return
      if (Date.now() - lastDown < 600) return // already handled on pointerdown
      flash(b); press(b.dataset.k)
    })
    playEl.querySelector('[data-p="quit"]').addEventListener('click', () => {
      if (!run) return
      if (run.phase === 'go' && run.items.length) { pauseSprint(); return }
      quitSprint()
    })
  }
  function snapshot() {
    if (!run) return
    const { id, lv: l, focus, score, miss, skip, streak, best, items, cur } = run
    ctx.setState({ run: { id, lv: l, focus, left: remaining(), score, miss, skip, streak, best, items, cur: { q: cur.q, a: cur.a, op: cur.op, m: cur.m, el: run.phase === 'go' ? Date.now() - cur.t0 : cur.el || 0 } } })
  }
  function pauseSprint() {
    if (!run) return
    if (run.phase === 'count') { unlater(run.countT); run.phase = 'paused'; run.left = DUR; $('.ov')?.remove(); showPausedOverlay(); return }
    if (run.phase !== 'go') return
    run.left = remaining(); run.cur.el = Date.now() - run.cur.t0; run.phase = 'paused'
    unlater(endT); clearInterval(tickId); tickId = 0
    paintClock(); paintAns(); snapshot(); showPausedOverlay()
  }
  function showPausedOverlay() {
    $('.ov')?.remove()
    const ov = document.createElement('div')
    ov.className = 'ov'
    ov.innerHTML = `<h3>Paused</h3><p class="mut">${Math.ceil(run.left / 1000)} seconds left · ${run.score} solved</p><button class="btn pri" data-p="resume">${svg(IC.play, 17, true)} Resume</button><button class="btn sec" data-p="end" style="min-height:44px">Quit sprint</button>`
    $('.stage').appendChild(ov)
    ov.querySelector('[data-p="resume"]').addEventListener('click', () => {
      ov.remove()
      if (run.items.length || run.left < DUR) go(); else countIn()
    })
    ov.querySelector('[data-p="end"]').addEventListener('click', () => quitSprint())
  }
  function stopClock() { unlater(endT); endT = 0; clearInterval(tickId); tickId = 0; unlater(run?.countT) }
  function quitSprint() {
    stopClock(); run = null; ctx.setState({ run: null })
    if (playEl) { playEl.remove(); playEl = null }
    renderHome()
  }
  function timeUp() {
    if (!run || run.phase !== 'go') return
    run.phase = 'done'; run.left = 0
    stopClock(); paintClock(); paintAns()
    const ov = document.createElement('div'); ov.className = 'ov'; ov.innerHTML = `<div class="stamp">Time!</div>`
    $('.stage').appendChild(ov)
    try { navigator.vibrate?.([30, 40, 30]) } catch {}
    later(finish, reduced ? 300 : 900)
  }
  async function finish() {
    if (!run) return
    const before = derive()
    const r = { id: run.id, t: Date.now(), lv: run.lv, score: run.score, miss: run.miss, skip: run.skip, streak: run.best, items: run.items.slice(0, 120) }
    if (run.focus) r.drill = true
    run = null
    ctx.setState({ run: null })
    sprints = [r, ...sprints.filter((x) => x.id !== r.id)]
    let wasSample = false
    if (isSample()) { wasSample = true; ctx.setState({ sample: false }) }
    const after = derive()
    const info = { prevBest: before.best[r.lv], newBest: r.score > before.best[r.lv] && r.score > 0, unlockedNext: r.lv + 1 < LEVELS.length && !before.unlocked[r.lv + 1] && after.unlocked[r.lv + 1], starsBefore: starsFor(r.lv, before.best[r.lv]) }
    if (playEl) { playEl.remove(); playEl = null }
    renderHome()
    openResult(r, info)
    if (wasSample) later(() => toast('Sample cleared — this sprint is all yours'), 1400)
    try { await ctx.store.put('sprint:' + r.id, r) } catch (e) { toast("Couldn't save this sprint — " + (e?.message || 'offline')) }
    try { const R = derive(true); const ok = await ctx.usage?.record?.({ bests: R.best, stars: R.starsTotal, level: R.top + 1, score: Math.max(...R.best) }); if (ok) { await loadBoard(); if (!playEl) renderHome() } } catch {}
  }

  // Keyboard (hardware keys on tablets / desktop preview).
  const onKey = (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
    if (playEl && run) {
      if (/^[0-9]$/.test(e.key)) { e.preventDefault(); press(e.key) }
      else if (e.key === 'Backspace') { e.preventDefault(); press('del') }
      else if (e.key === 'Tab' || e.key === 'ArrowRight') { e.preventDefault(); press('skip') }
      else if (e.key === 'Escape') { e.preventDefault(); if (run.phase === 'go') pauseSprint() }
    } else if (e.key === 'Escape' && layer) closeLayer()
  }
  window.addEventListener('keydown', onKey)

  // ── Sheets ───────────────────────────────────────────────────────────────────
  let layer = null
  function openSheet(html, bind) {
    closeLayer(true)
    const l = document.createElement('div')
    l.className = 'layer'
    l.innerHTML = `<div class="scrim"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"><span></span></div>${html}</div>`
    app.appendChild(l)
    layer = l
    const sh = l.querySelector('.sheet')
    l.querySelector('.scrim').addEventListener('click', () => closeLayer())
    // swipe down to dismiss (from the grabber, or anywhere while the sheet is scrolled to top)
    let y0 = null, dy = 0
    sh.addEventListener('pointerdown', (e) => { if (e.target.closest('button') && !e.target.closest('.grab')) return; if (sh.scrollTop > 0 && !e.target.closest('.grab')) return; y0 = e.clientY; dy = 0 })
    sh.addEventListener('pointermove', (e) => { if (y0 === null) return; dy = Math.max(0, e.clientY - y0); if (dy > 4) { sh.classList.add('drag'); sh.style.transform = `translateY(${dy}px)` } })
    const end = () => { if (y0 === null) return; y0 = null; sh.classList.remove('drag'); sh.style.transform = ''; if (dy > 90) closeLayer() }
    sh.addEventListener('pointerup', end); sh.addEventListener('pointercancel', end)
    void l.offsetWidth
    l.classList.add('open')
    bind?.(sh)
    return sh
  }
  function closeLayer(now = false) {
    if (!layer) return
    const l = layer
    layer = null
    stopConfetti()
    if (now || reduced) { l.remove(); return }
    l.classList.remove('open')
    later(() => l.remove(), 340)
  }

  function openResult(r, info) {
    const L = LEVELS[r.lv]
    const s = starsFor(r.lv, r.score)
    const sAt = starsAt(r.lv)
    const live = !!info
    let title = 'Sprint complete'
    if (live && info.unlockedNext) title = `Level ${r.lv + 2} unlocked!`
    else if (live && info.newBest && info.prevBest) title = 'New personal best!'
    else if (live && r.score >= L.target) title = 'Target smashed'
    else if (live && r.score >= L.target * 0.75) title = 'So close'
    else if (!live) title = when(r.t)
    const items = r.items || []
    const maxMs = Math.min(8000, Math.max(3000, ...items.filter((x) => !x.s).map((x) => x.ms)))
    const answered = items.filter((x) => !x.s)
    const avg = answered.length ? answered.reduce((a, b) => a + b.ms, 0) / answered.length : 0
    const seenQ = new Set()
    const slow = [...items].sort((a, b) => (b.s ? 9e9 : b.ms + b.m * 1600) - (a.s ? 9e9 : a.ms + a.m * 1600)).filter((x) => !seenQ.has(x.q) && seenQ.add(x.q)).slice(0, 4)
    const toNext = s < 3 ? sAt[s] - r.score : 0
    const html = `<div class="rh"><small class="mut">Level ${r.lv + 1} · ${esc(L.name)}${r.drill ? ' · Drill' : ''}${r.sample ? ' · Sample' : ''}</small><h3>${esc(title)}</h3>
<div class="big" data-big>${live ? 0 : r.score}</div><div class="bigc mut">correct in 60 seconds${r.miss ? ` · ${r.miss} miss${r.miss > 1 ? 'es' : ''}` : ''}</div>
${live && info.newBest && info.prevBest ? `<span class="badge">${svg(IC.bolt, 14, true)} +${r.score - info.prevBest} on your old best</span>` : ''}
<div class="rst">${[0, 1, 2].map((i) => `<span style="--i:${i}">${star(i < s, 34)}</span>`).join('')}</div></div>
<div class="nx mut">${s >= 3 ? 'Three stars — this level is mastered.' : r.score >= L.target ? `<b>${toNext}</b> more for ${s + 1} stars` : `<b>${L.target - r.score}</b> more to hit the target of ${L.target}`}</div>
<div class="grid3"><div><b>${PCT.format(r.score / Math.max(1, r.score + r.miss))}</b><span class="mut">Accuracy</span></div><div><b>${avg ? (avg / 1000).toFixed(1) + 's' : '—'}</b><span class="mut">Per answer</span></div><div><b>${r.streak || 0}</b><span class="mut">Best streak</span></div></div>
${items.length ? `<div class="sec-t">Every answer</div><div class="pace">${items.map((it, i) => `<i class="${it.s ? 'sk' : it.m ? 'm' : it.ms < 1500 ? 'f' : it.ms > 4000 ? 's' : ''}" style="--i:${i};height:${it.s ? 100 : Math.max(8, Math.min(1, it.ms / maxMs) * 100)}%"></i>`).join('')}</div>
<div class="legend mut"><span><i style="background:var(--ok)"></i>Under 1.5 s</span><span><i style="background:var(--ink)"></i>Steady</span><span><i style="background:#fd9a3e"></i>Over 4 s</span><span><i style="background:var(--bad)"></i>Missed first</span><span><i style="background:color-mix(in srgb,var(--tx) 22%,transparent)"></i>Skipped</span></div>
<div class="sec-t" style="margin-top:4px">Took the longest</div><div class="facts">${slow.map((f) => `<span class="fact${f.m || f.s ? ' m' : ''}">${esc(f.q)} = ${f.a}<small>${f.s ? 'skipped' : secs(f.ms)}</small></span>`).join('')}</div>` : ''}
<div class="acts">${live && info.unlockedNext ? `<button class="btn hi" data-r="next">Try Level ${r.lv + 2} ${svg(IC.skip, 17)}</button><button class="btn pri" data-r="again">${svg(IC.redo, 17)} Sprint again</button>` : `<button class="btn pri" data-r="again">${svg(IC.redo, 17)} ${live ? 'Sprint again' : `Sprint Level ${r.lv + 1}`}</button>`}
${slow.length >= 2 ? `<button class="btn sec" data-r="drill">${svg(IC.bolt, 16, true)} Drill the slow ones</button>` : ''}
${!live && !r.sample ? `<button class="btn dng" data-r="del" style="min-height:46px">${svg(IC.trash, 16)} Delete this sprint</button>` : `<button class="btn sec" data-r="done">Done</button>`}</div>`
    openSheet(html, (sh) => {
      if (live) {
        const big = sh.querySelector('[data-big]')
        tween('big', 0, r.score, (v) => { big.textContent = Math.round(v) }, 900)
        if ((info.newBest && info.prevBest) || info.unlockedNext || (s === 3 && info.starsBefore < 3)) later(() => burst(), 250)
      }
      sh.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-r]'); if (!b) return
        const a = b.dataset.r
        if (a === 'again') startSprint(r.lv, null)
        else if (a === 'next') { lv = r.lv + 1; ctx.setState({ lv }); renderHome(); startSprint(lv, null) }
        else if (a === 'drill') startSprint(r.lv, slow.filter((x) => x && x.q))
        else if (a === 'done') closeLayer()
        else if (a === 'del') {
          try { await ctx.store.delete('sprint:' + r.id); sprints = sprints.filter((x) => x.id !== r.id); closeLayer(); renderHome(); toast('Sprint deleted') } catch (err) { toast("Couldn't delete — " + (err?.message || 'offline')) }
        }
      })
    })
  }
  function confirmReset() {
    openSheet(`<div class="cf"><h3 style="margin:4px 0 0;text-align:center;font-size:22px;font-weight:900">Reset all progress?</h3><p class="mut">This deletes ${sprints.length} sprint${sprints.length > 1 ? 's' : ''}, your bests and stars, and locks the levels again. It can't be undone.</p>
<div class="acts" style="margin-top:0"><button class="btn dng" data-c="yes">${svg(IC.trash, 17)} Delete everything</button><button class="btn sec" data-c="no">Keep my progress</button></div></div>`, (sh) => {
      sh.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-c]'); if (!b) return
        if (b.dataset.c === 'no') { closeLayer(); return }
        b.disabled = true
        try {
          await Promise.all(sprints.map((r) => ctx.store.delete('sprint:' + r.id)))
          sprints = []; lv = 0; ctx.setState({ lv: 0, sample: false }); closeLayer(); renderHome(); scroll.scrollTop = 0; toast('Progress reset')
        } catch (err) { b.disabled = false; toast("Couldn't reset — " + (err?.message || 'offline')) }
      })
    })
  }

  // ── Toast & confetti ─────────────────────────────────────────────────────────
  let toastEl = null, toastT = 0
  function toast(msg) {
    if (!toastEl) { toastEl = document.createElement('div'); toastEl.className = 'toast'; toastEl.setAttribute('role', 'status'); app.appendChild(toastEl) }
    toastEl.textContent = msg
    void toastEl.offsetWidth
    toastEl.classList.add('on')
    unlater(toastT); toastT = later(() => toastEl?.classList.remove('on'), 2400)
  }
  function burst() {
    if (reduced || ctx.paused) return
    stopConfetti()
    const cv = document.createElement('canvas'); cv.className = 'confetti'
    app.appendChild(cv)
    const w = app.clientWidth, h = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    cv.width = w * dpr; cv.height = h * dpr
    const g = cv.getContext('2d'); g.scale(dpr, dpr)
    const cols = ['#1f45f5', '#ffd43b', '#12b76a', '#4f7bff', '#fd7e14', '#ff6b9a']
    const glyph = ['+', '×', '−', '÷', '=']
    const parts = Array.from({ length: 90 }, (_, i) => ({ x: w / 2 + (Math.random() - 0.5) * 60, y: h * 0.42, vx: (Math.random() - 0.5) * 9, vy: -6 - Math.random() * 9, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, c: cols[i % cols.length], s: 5 + Math.random() * 6, gl: i % 4 === 0 ? glyph[i % 5] : null }))
    confetti = { cv, g, parts, t0: 0, w, h }
    kick()
  }
  function drawConfetti(now) {
    const c = confetti
    if (!c.t0) c.t0 = now
    const g = c.g
    g.clearRect(0, 0, c.w, c.h)
    for (const p of c.parts) {
      p.vy += 0.32; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr
      g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.fillStyle = p.c
      if (p.gl) { g.font = `900 ${p.s * 2.4}px system-ui`; g.fillText(p.gl, -p.s, p.s) } else g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2)
      g.restore()
    }
    if (now - c.t0 > 2600) stopConfetti()
  }
  function stopConfetti() { if (confetti) { confetti.cv.remove(); confetti = null } }

  // ── Lifecycle ───────────────────────────────────────────────────────────────
  const offPause = ctx.onPause?.(() => {
    if (run && (run.phase === 'go' || run.phase === 'count')) pauseSprint()
    stopConfetti()
    app.classList.add('parked')
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
  })
  const offResume = ctx.onResume?.(() => { app.classList.remove('parked'); if (tweens.size) kick() })
  ctx.onCleanup(() => {
    alive = false
    if (run && run.phase === 'go') { run.left = remaining(); snapshot() }
    clearInterval(tickId)
    for (const t of timers) clearTimeout(t)
    timers.clear()
    if (raf) cancelAnimationFrame(raf)
    raf = 0
    window.removeEventListener('keydown', onKey)
    try { offTheme?.(); offPause?.(); offResume?.() } catch {}
  })

  // ── Boot ─────────────────────────────────────────────────────────────────────
  const ok = await load()
  if (!alive || !ok) return
  renderHome()
  const saved = ctx.state?.run
  if (saved && Number.isInteger(saved.lv) && saved.cur && saved.left > 500 && LEVELS[saved.lv]) startSprint(saved.lv, saved.focus, { ...saved, items: Array.isArray(saved.items) ? saved.items : [] })
  loadBoard().then(() => { if (alive && board.length && !playEl) renderHome() })
}
