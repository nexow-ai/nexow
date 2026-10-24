// nexow:mobile-ready
// Breakout — slide a finger to steer a glossy paddle, tap to launch, smash spectrum bricks.
// Eight hand-built levels (then endless generated sectors), tough and steel bricks, gold
// bricks, falling power-ups (wide, multi-ball, slow, laser, fireball, extra life, shrink),
// combos, particles and synthesised sounds. One rAF loop with a fixed 120 Hz physics step
// that idles when nothing moves. An attract-mode demo plays behind the title.
// Storage (ctx.store): 'best' { score, level, at }, 'stats' (games, bricks, levels, caught),
// 'runs' { items: last 40 runs }. ctx.state: { muted, run } (an unfinished game to continue).
// Leaderboard via ctx.usage only when the widget is published.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'bk'
  root.innerHTML = ''
  const NUM = new Intl.NumberFormat('en-US')
  const n = (v) => NUM.format(Math.round(v || 0))
  const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const svg = (inner, size = 20, sw = 2.2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    stats: '<path d="M5 20V11M12 20V5M19 20v-6"/>', pause: '<path d="M8 5v14M16 5v14"/>', play: '<path d="M7 5l12 7-12 7z" fill="currentColor"/>',
    snd: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>',
    mute: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9l5 6M22 9l-5 6"/>',
    again: '<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/>', swipe: '<path d="M4 12h16"/><path d="M8 8l-4 4 4 4M16 8l4 4-4 4"/>'
  }
  // Power-ups: the letter on the capsule, its colour, how long it lasts (s), its draw weight.
  const POW = {
    W: { name: 'Wide paddle', tip: 'A longer paddle for 12 s', c: '#14b8a6', d: 12, w: 18 },
    M: { name: 'Multi-ball', tip: 'Every ball splits into three', c: '#8b5cf6', d: 0, w: 16 },
    S: { name: 'Slow-mo', tip: 'Balls slow down for 10 s', c: '#3b82f6', d: 10, w: 14 },
    L: { name: 'Lasers', tip: 'Twin cannons fire for 10 s', c: '#ef4444', d: 10, w: 12 },
    F: { name: 'Fireball', tip: 'Balls burn through bricks for 7 s', c: '#f97316', d: 7, w: 9 },
    '+': { name: 'Extra life', tip: 'One more paddle (max 5)', c: '#ec4899', d: 0, w: 5 },
    N: { name: 'Shrink', tip: 'A shorter paddle for 10 s. Dodge it!', c: '#64748b', d: 10, w: 7 }
  }
  const POW_KEYS = Object.keys(POW)
  const SPECTRUM = ['#ff4d6d', '#ff7a3d', '#ffbf2e', '#7ccf45', '#1fc6a6', '#36a2ff', '#7a5cff', '#d14dff']
  // Hand-built levels: '.' empty, 1-3 hit points, S steel, G gold, P power brick (always drops).
  const LEVELS = [
    { name: 'Warm-up', shift: 0, rows: ['1111111111', '1111111111', '1P11111P11', '1111111111', '1111111111'] },
    { name: 'Pyramid', shift: 1, rows: ['....11....', '...1111...', '..11P111..', '.11111111.', '1111111111', '2222222222'] },
    { name: 'Checkers', shift: 3, rows: ['1.1.1.1.1.', '.1.1.1.1.1', '2.2.P.2.2.', '.2.2.2.2.2', '1.1.1.1.1.', '.1.1.1.1.1', '2.2.2.2.P.'] },
    { name: 'Fortress', shift: 5, rows: ['2222222222', 'S11111111S', 'S1GP11PG1S', 'S11111111S', 'SSSS..SSSS', '1111111111'] },
    { name: 'Heart', shift: 0, rows: ['.11....11.', '1111..1111', '1111P11111', '1111111111', '.111G1111.', '..111111..', '...1P11...', '....11....'] },
    { name: 'Diamond', shift: 6, rows: ['....22....', '...2112...', '..21PP12..', '.21111112.', '2111GG1112', '.21111112.', '..211112..', '...2112...', '....22....'] },
    { name: 'Stripes', shift: 2, rows: ['3333333333', '1111111111', '..........', '2222P22222', '1111111111', '..........', 'S3S3SS3S3S'] },
    { name: 'Invader', shift: 4, rows: ['..2....2..', '...2..2...', '..222222..', '.22G22G22.', '2222222222', '2.2P22P2.2', '2.2....2.2', '...22.22..'] }
  ]
  function levelDef(i) {
    if (i < LEVELS.length) return LEVELS[i]
    // Endless sectors: a seeded, mirrored pattern that gets tougher.
    let seed = (i * 9301 + 49297) % 233280
    const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280
    const k = i - LEVELS.length
    const rowsN = Math.min(10, 6 + Math.floor(k / 2))
    const rows = []
    for (let r = 0; r < rowsN; r++) {
      let half = ''
      for (let c = 0; c < 5; c++) {
        const x = rnd(), tS = 0.16 + Math.min(0.1, 0.03 + k * 0.01), tP = tS + 0.05, tG = tP + 0.02
        let ch = x < 0.16 ? '.' : x < tS ? 'S' : x < tP ? 'P' : x < tG ? 'G' : String(1 + Math.min(2, Math.floor(rnd() * (1.4 + k * 0.25))))
        if (r === rowsN - 1 && ch === 'S') ch = '1'
        half += ch
      }
      rows.push(half + half.split('').reverse().join(''))
    }
    if (!rows.join('').match(/[123GP]/)) rows[rows.length - 1] = '1111111111'
    return { name: `Sector ${i + 1}`, shift: i % 8, rows }
  }
  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.bk{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important}
#root.bk *{overflow-wrap:normal}
#root.bk canvas,#root.bk svg{max-width:none!important;max-height:none!important}
#root.bk button{min-width:0;overflow-wrap:normal}
#bk-app{--m1:#ff2e88;--m2:#7a3cff;position:relative;height:100%;width:100%;display:flex;flex-direction:column;overflow:hidden;overflow:clip;background:var(--bg);color:var(--tx);
  padding:max(10px,env(safe-area-inset-top)) 12px max(14px,env(safe-area-inset-bottom));
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none}
#bk-app.light{--bg:#f3f0ff;--tx:#1d1640;--card:#ffffff;--soft:rgba(48,28,120,.06);--line:rgba(60,40,140,.1);--mut:rgba(29,22,64,.56);--shadow:0 1px 2px rgba(40,20,110,.06),0 10px 28px -14px rgba(60,30,160,.35);--sheet:#fbfaff}
#bk-app.dark{--bg:#07060f;--tx:#efeaff;--card:#141026;--soft:rgba(255,255,255,.06);--line:rgba(255,255,255,.09);--mut:rgba(239,234,255,.55);--shadow:0 12px 30px -16px rgba(0,0,0,.8);--sheet:#120f22}
#bk-app button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;transition:transform .14s ease,background .2s,opacity .25s}
#bk-app button:active{transform:scale(.95)}
#bk-app .hud{display:flex;align-items:center;gap:8px;padding:0 4px 10px;flex:0 0 auto;min-width:0}
#bk-app .sc{min-width:0;display:flex;flex-direction:column;line-height:1}
#bk-app .sc span{font-size:11px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--mut);white-space:nowrap}
#bk-app .sc b{font-size:30px;font-weight:900;letter-spacing:-.04em;margin-top:3px;white-space:nowrap}
#bk-app .sc b.bump{animation:bk-bump .22s cubic-bezier(.2,.9,.3,1.5)}
#bk-app .sc b[data-l=l]{font-size:25px;margin-top:6px}#bk-app .sc b[data-l=xl]{font-size:21px;margin-top:9px}#bk-app .meta{flex:0 0 auto;display:flex;flex-direction:column;align-items:flex-start;gap:7px;align-self:flex-end;margin:0 0 3px 4px}
#bk-app .lv{display:inline-flex;align-items:center;height:24px;padding:0 9px;border-radius:8px;font-size:12.5px;font-weight:850;letter-spacing:.02em;white-space:nowrap;color:#fff;background:linear-gradient(135deg,var(--m1),var(--m2));box-shadow:0 6px 14px -8px var(--m1)}
#bk-app .lives{display:flex;gap:3px;padding-left:1px}
#bk-app .lives i{width:14px;height:5px;border-radius:3px;background:linear-gradient(90deg,var(--m1),var(--m2));transition:opacity .3s,transform .3s}
#bk-app .lives i.off{opacity:.15;transform:scaleX(.6)}
#bk-app .sp{flex:1}
#root.bk #bk-app .ib{flex:0 0 auto;width:44px;height:44px;min-height:0;border-radius:14px;display:grid;place-items:center;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);font-size:15px}
#bk-app .gone{display:none!important}
#bk-app .stage{position:relative;flex:1 1 auto;min-height:0;border-radius:26px;overflow:hidden;overflow:clip;border:1px solid var(--line);box-shadow:var(--shadow);background:var(--card);touch-action:none}
#bk-app canvas.cv{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none}
#bk-app .fx{position:absolute;left:10px;right:10px;bottom:10px;display:flex;gap:6px;justify-content:center;pointer-events:none;z-index:3}
#bk-app .fx div{position:relative;display:flex;align-items:center;gap:5px;height:24px;padding:0 9px 0 4px;border-radius:12px;background:var(--fxbg);font-size:11.5px;font-weight:800;white-space:nowrap;overflow:hidden;color:var(--tx);border:1px solid var(--line)}
#bk-app.light{--fxbg:rgba(255,255,255,.85)}#bk-app.dark{--fxbg:rgba(20,16,38,.85)}
#bk-app .fx em{display:grid;place-items:center;width:17px;height:17px;border-radius:6px;color:#fff;font-style:normal;font-size:11px;font-weight:900}
#bk-app .fx s{position:absolute;left:0;bottom:0;height:2px;background:currentColor;opacity:.5;text-decoration:none}
#bk-app .banner{position:absolute;left:16px;right:16px;top:50%;transform:translateY(-50%);text-align:center;pointer-events:none;z-index:4}
#bk-app .banner small{display:block;font-size:12px;font-weight:850;letter-spacing:.16em;text-transform:uppercase;color:var(--m1)}
#bk-app .banner b{display:block;font-size:40px;font-weight:950;letter-spacing:-.04em;line-height:1.05;margin-top:4px}
#bk-app .banner p{margin:8px 0 0;font-size:15px;font-weight:700;color:var(--mut)}
#bk-app .banner.in{animation:bk-ban 1.7s ease both}
#bk-app .banner.stay{animation:bk-in .35s ease both}
#bk-app .hint{position:absolute;left:0;right:0;bottom:22px;display:flex;justify-content:center;pointer-events:none;z-index:3;transition:opacity .3s}
#bk-app .hint span{display:inline-flex;align-items:center;gap:7px;padding:7px 13px;border-radius:999px;background:var(--fxbg);border:1px solid var(--line);font-size:13.5px;font-weight:750;white-space:nowrap;color:var(--mut)}
#bk-app .hint svg{color:var(--m1)}
#bk-app .hint.off{opacity:0}
#bk-app .title{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;padding:0 12px 12px;z-index:5;pointer-events:none;transition:opacity .35s,transform .35s}
#bk-app .title.out{opacity:0;transform:translateY(16px)}
#bk-app .title>*{pointer-events:auto}
#bk-app .logo{display:flex;flex-direction:column;align-items:center;gap:5px;margin:auto 0;padding-top:18%;pointer-events:none}
#bk-app .logo .lt{display:flex;gap:5px}
#bk-app .logo .lt i{display:grid;place-items:center;width:40px;height:44px;border-radius:10px;font-style:normal;font-size:27px;font-weight:950;color:#fff;letter-spacing:0;text-shadow:0 2px 0 rgba(0,0,0,.18);
  box-shadow:inset 0 3px 0 rgba(255,255,255,.45),inset 0 -4px 0 rgba(0,0,0,.18),0 10px 18px -10px rgba(40,10,90,.7);animation:bk-tile .7s cubic-bezier(.2,.9,.3,1.4) both}
#bk-app .chip{margin-top:12px;display:inline-flex;align-items:center;gap:7px;padding:6px 12px;border-radius:999px;background:var(--fxbg);border:1px solid var(--line);font-size:12px;font-weight:850;letter-spacing:.08em;text-transform:uppercase;color:var(--mut)}
#bk-app .chip i{width:7px;height:7px;border-radius:50%;background:var(--m1);box-shadow:0 0 0 3px color-mix(in srgb,var(--m1) 30%,transparent);animation:bk-blink 1.4s ease infinite}
#bk-app .dock{width:100%;border-radius:22px;background:var(--fxbg);border:1px solid var(--line);box-shadow:var(--shadow);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);padding:10px}
#bk-app .kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-bottom:10px}
#bk-app .kpi{border-radius:14px;background:var(--soft);padding:8px 10px;min-width:0}
#bk-app .kpi span{display:block;font-size:10.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--mut);white-space:nowrap}
#bk-app .kpi b{display:block;font-size:21px;font-weight:900;letter-spacing:-.03em;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#bk-app .kpi b em{font-style:normal;font-size:12.5px;font-weight:750;color:var(--mut);margin-left:4px;letter-spacing:0}
#bk-app .sk{display:inline-block;height:18px;width:48px;border-radius:7px;vertical-align:middle;background:linear-gradient(90deg,var(--soft),color-mix(in srgb,var(--tx) 12%,transparent),var(--soft));background-size:200% 100%;animation:bk-sh 1.2s linear infinite}
#bk-app .row2{display:flex;gap:8px}
#root.bk #bk-app .btn{display:flex;flex:1;align-items:center;justify-content:center;gap:8px;min-height:52px;padding:0 16px;border-radius:16px;font-size:17px;font-weight:850;white-space:nowrap}
#bk-app .btn.pri{color:#fff;background:linear-gradient(135deg,var(--m1),var(--m2));box-shadow:inset 0 2px 0 rgba(255,255,255,.28),inset 0 -3px 0 rgba(40,0,90,.25),0 12px 24px -12px var(--m1)}
#bk-app .btn.sec{background:var(--soft);border:1px solid var(--line)}
#bk-app .btn svg{flex:0 0 auto}
#root.bk #bk-app .row2 .btn{padding:0 10px;gap:6px}
#bk-app .row2 .btn.pri{flex:1.4}
#bk-app .btn small{font-size:13px;font-weight:750;opacity:.8}
#bk-app .toast{position:absolute;left:50%;top:14px;transform:translateX(-50%);padding:7px 14px;border-radius:999px;background:linear-gradient(135deg,var(--m1),var(--m2));color:#fff;font-weight:800;font-size:14px;white-space:nowrap;pointer-events:none;z-index:6;animation:bk-toast 1.9s ease both}
#bk-app .toast.err{pointer-events:auto;left:10px;right:10px;transform:none;display:flex;align-items:center;justify-content:space-between;gap:10px;white-space:normal;border-radius:16px;background:#c0263d;animation:bk-in .3s ease both;padding:6px 6px 6px 14px}
#root.bk #bk-app .toast.err button{min-height:34px;padding:0 12px;border-radius:999px;background:rgba(255,255,255,.22);font-size:14px;font-weight:800}
#bk-app .veil{position:absolute;inset:0;z-index:8;display:grid;place-items:center;background:rgba(10,6,30,.4);backdrop-filter:blur(5px);-webkit-backdrop-filter:blur(5px);animation:bk-fade .25s ease both}
#bk-app .pcard{width:min(320px,calc(100% - 32px));border-radius:26px;background:var(--sheet);border:1px solid var(--line);box-shadow:var(--shadow);padding:22px 16px 16px;text-align:center;animation:bk-in .3s cubic-bezier(.2,.9,.3,1.2) both}
#bk-app .pcard h3{margin:0 0 4px;font-size:24px;font-weight:900;letter-spacing:-.02em}
#bk-app .pcard p{margin:0 0 16px;font-size:15px;color:var(--mut)}
#bk-app .acts{display:flex;flex-direction:column;gap:8px}
#bk-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#bk-app .scrim{position:absolute;inset:0;background:rgba(10,6,30,.38);opacity:0;transition:opacity .3s}
#root.bk #bk-app .sheet{max-width:none!important;max-height:90%!important;width:100%!important}
#bk-app .sheet{position:relative;overflow:auto;overscroll-behavior:contain;background:var(--sheet);border-radius:28px 28px 0 0;border-top:1px solid var(--line);box-shadow:0 -12px 40px rgba(20,0,60,.25);transform:translateY(105%);transition:transform .36s cubic-bezier(.2,.9,.25,1);padding:0 16px max(20px,env(safe-area-inset-bottom))}
#bk-app .layer.open .scrim{opacity:1}
#bk-app .layer.open .sheet{transform:translateY(0)}
#bk-app .sheet.drag{transition:none}
#bk-app .grab{display:flex;justify-content:center;padding:9px 0 8px;touch-action:none;position:sticky;top:0;background:inherit;z-index:2}
#bk-app .grab span{width:40px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#bk-app .ov{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;padding:4px 2px 14px}
#bk-app .ov span{font-size:12px;font-weight:850;letter-spacing:.1em;text-transform:uppercase;color:var(--mut)}
#bk-app .ov b{display:block;font-size:58px;font-weight:950;letter-spacing:-.05em;line-height:1;margin:4px 0 6px;background:linear-gradient(135deg,var(--m1),var(--m2));-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;padding-right:4px}
#bk-app .ov div div{font-size:14.5px;font-weight:650;color:var(--mut)}
#bk-app .ov .lvbig{text-align:center;flex:0 0 auto;padding:10px 14px;border-radius:18px;background:var(--soft)}
#bk-app .ov .lvbig strong{display:block;font-size:30px;font-weight:950;letter-spacing:-.03em}
#bk-app .ov .badge,#bk-app .badge{display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:900;letter-spacing:.05em;text-transform:uppercase;color:#fff;background:linear-gradient(135deg,var(--m1),var(--m2));animation:bk-in .4s .25s ease both}
#bk-app .card{border-radius:20px;background:var(--soft);padding:12px 12px 10px;margin-bottom:12px}
#bk-app .card h4{margin:0 0 8px;font-size:12px;font-weight:850;letter-spacing:.08em;text-transform:uppercase;color:var(--mut);display:flex;justify-content:space-between;gap:8px}
#bk-app .card h4 em{font-style:normal;letter-spacing:0;text-transform:none;font-weight:700}
#bk-app .bars{display:block;width:100%;height:70px}
#bk-app .grid4{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:12px}
#bk-app .grid4 .kpi{animation:bk-in .4s ease both;animation-delay:calc(var(--i) * 45ms)}#bk-app .grid4 .kpi small{display:block;margin-top:1px;font-size:12.5px;font-weight:700;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#bk-app .grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-bottom:12px}
#bk-app .pw{display:flex;align-items:center;gap:10px;min-height:40px;padding:3px 2px}
#bk-app .pw em{flex:0 0 34px;height:18px;border-radius:9px;display:grid;place-items:center;color:#fff;font-style:normal;font-size:12px;font-weight:900;box-shadow:inset 0 2px 0 rgba(255,255,255,.35),inset 0 -2px 0 rgba(0,0,0,.18)}
#bk-app .pw div{flex:1;min-width:0;font-size:14.5px;font-weight:750;line-height:1.2}
#bk-app .pw div small{display:block;font-size:12.5px;font-weight:600;color:var(--mut)}
#bk-app .pw b{font-size:15px;font-weight:900}
#bk-app .sh{display:flex;align-items:center;justify-content:space-between;margin:4px 2px 12px}
#bk-app .sh h3{margin:0;font-size:22px;font-weight:900;letter-spacing:-.02em}
#bk-app .lr{display:flex;align-items:center;gap:10px;min-height:44px;padding:4px 6px;border-radius:12px}
#bk-app .lr.me{background:color-mix(in srgb,var(--m1) 14%,transparent)}
#bk-app .rk{width:24px;flex:0 0 24px;text-align:center;font-weight:900;font-size:14px;color:var(--mut)}
#bk-app .nm{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:700;font-size:15px}
#bk-app .pts{font-weight:900}
#root.bk #bk-app .lnk{display:block;margin:8px auto 0;min-height:44px;padding:0 14px;font-size:14px;font-weight:750;color:var(--mut)}
#bk-app .confirm{display:flex;gap:8px;margin-top:6px}
#bk-app .btn.danger{color:#fff;background:#e5484d}
#bk-app .note{text-align:center;font-size:14.5px;color:var(--mut);margin:10px 0 4px}
@keyframes bk-bump{0%{transform:scale(1)}40%{transform:scale(1.14)}100%{transform:scale(1)}}@keyframes bk-toast{0%{opacity:0;transform:translate(-50%,-6px)}12%,80%{opacity:1;transform:translate(-50%,0)}100%{opacity:0;transform:translate(-50%,-6px)}}@keyframes bk-in{from{opacity:0;transform:translateY(10px) scale(.98)}to{opacity:1;transform:none}}@keyframes bk-ban{0%{opacity:0;transform:translateY(-40%) scale(.9)}14%,78%{opacity:1;transform:translateY(-50%) scale(1)}100%{opacity:0;transform:translateY(-58%) scale(1.02)}}@keyframes bk-fade{from{opacity:0}to{opacity:1}}@keyframes bk-blink{0%,100%{opacity:1}50%{opacity:.35}}@keyframes bk-sh{from{background-position:200% 0}to{background-position:-200% 0}}@keyframes bk-tile{from{opacity:0;transform:translateY(-26px) rotate(-12deg) scale(.6)}to{opacity:1;transform:none}}
@media (max-height:560px){#bk-app .logo{padding-top:12%}#bk-app .logo .lt i{width:30px;height:33px;font-size:20px;border-radius:8px}#bk-app .kpis{display:none}#bk-app .dock{padding:8px;border-radius:18px}#root.bk #bk-app .btn{min-height:44px;font-size:16px}#bk-app .sc b{font-size:24px}#bk-app .hud{padding-bottom:8px}}
@media (max-height:380px){#bk-app .logo{display:none}#bk-app .title{justify-content:flex-end}#bk-app .row2 .btn.sec{display:none}#bk-app .hint{bottom:12px}}
@media (prefers-reduced-motion:reduce){#bk-app *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'bk-app'
  root.append(style, app)
  app.innerHTML = `
    <div class="hud">
      <div class="sc"><span data-r="scL">Best</span><b data-r="scV"><i class="sk"></i></b></div>
      <div class="meta"><div class="lv gone" data-r="lv">Lv 1</div><div class="lives gone" data-r="lives"></div></div>
      <div class="sp"></div>
      <button class="ib" data-act="sound" aria-label="Sound"></button>
      <button class="ib" data-act="stats" aria-label="Your stats">${svg(IC.stats, 20, 2.6)}</button>
      <button class="ib gone" data-act="pause" aria-label="Pause">${svg(IC.pause, 20, 2.8)}</button>
    </div>
    <div class="stage" data-r="stage">
      <canvas class="cv" data-r="cv" aria-label="Breakout. Slide your finger to move the paddle, tap to launch the ball."></canvas>
      <div class="fx" data-r="fx"></div>
      <div class="hint off" data-r="hint"><span>${svg(IC.swipe, 16, 2.4)}Slide to aim · tap to launch</span></div>
      <div class="title" data-r="title">
        <div class="logo" aria-label="Breakout"><div class="lt" data-r="l1"></div><div class="lt" data-r="l2"></div><div class="chip"><i></i>Demo</div></div>
        <div class="dock">
          <div class="kpis">
            <div class="kpi"><span>Games</span><b data-r="dGames"><i class="sk"></i></b></div>
            <div class="kpi"><span>Top level</span><b data-r="dLv"><i class="sk"></i></b></div>
            <div class="kpi"><span>Bricks</span><b data-r="dBricks"><i class="sk"></i></b></div>
          </div>
          <div class="row2" data-r="startRow"></div>
        </div>
      </div>
    </div>`
  const el = {}
  app.querySelectorAll('[data-r]').forEach((x) => { el[x.dataset.r] = x })
  const btn = (a) => app.querySelector(`[data-act=${a}]`)
  const g = el.cv.getContext('2d')
  const tile = (s, off) => [...s].map((ch, i) => `<i style="background:linear-gradient(160deg,${SPECTRUM[(i + off) % 8]},${SPECTRUM[(i + off + 1) % 8]});animation-delay:${(i + off) * 55}ms">${ch}</i>`).join('')
  el.l1.innerHTML = tile('BREAK', 0); el.l2.innerHTML = tile('OUT', 5)
  // ── Lifecycle bookkeeping ─────────────────────────────────────────────────
  let alive = true
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const clearTimers = () => { timers.forEach(clearTimeout); timers.clear() }
  // ── Theme ─────────────────────────────────────────────────────────────────
  let dark = !!ctx.theme?.dark
  function applyTheme() {
    dark = !!ctx.theme?.dark
    app.classList.toggle('dark', dark); app.classList.toggle('light', !dark)
    bricksDirty = true
    draw()
  }
  const hex = (h) => { const v = parseInt(h.slice(1), 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255] }
  const shade = (h, t) => { const c = hex(h); const f = (x) => Math.round(t < 0 ? x * (1 + t) : x + (255 - x) * t).toString(16).padStart(2, '0'); return `#${f(c[0])}${f(c[1])}${f(c[2])}` }
  const rgba = (h, a) => { const c = hex(h); return `rgba(${c[0]},${c[1]},${c[2]},${a})` }
  // ── World (360 units wide; height follows the screen) ─────────────────────
  const WW = 360, COLS = 10, SIDE = 12, GAP = 4
  const BW = (WW - SIDE * 2 - GAP * (COLS - 1)) / COLS
  let W = 360, H = 600, dpr = 1, k = 1, WH = 600
  let BH = 16, TOP = 50, PY = 540
  const rand = (a, b) => a + Math.random() * (b - a)
  const S = {
    mode: 'demo', // demo | play | clear | over | paused
    lv: 0, score: 0, lives: 3, combo: 0, bestCombo: 0, runBricks: 0, runCaught: 0,
    grid: [], left: 0, balls: [], caps: [], bolts: [], parts: [], pops: [],
    px: WW / 2, ptx: WW / 2, pw: 64, pwT: 64, eff: {}, speed: 290, fireT: 0,
    shake: 0, flash: 0, flashC: '#ff2e88', t: 0, idle: 0, demoLaunch: 0, aim: 0
  }
  function layout() {
    BH = Math.max(12, Math.min(20, WH * 0.027))
    TOP = Math.max(26, Math.min(84, WH * 0.1))
    PY = WH - Math.max(30, Math.min(84, WH * 0.11))
  }
  const brickX = (c) => SIDE + c * (BW + GAP)
  const brickY = (r) => TOP + r * (BH + GAP)
  function buildGrid(def, saved) {
    const rows = def.rows
    S.grid = rows.map((row, r) => [...row].map((ch, c) => {
      const s = saved ? saved[r]?.[c] : ch
      if (!s || s === '.') return null
      const orig = ch === '.' ? s : ch
      const kind = s === 'S' ? 'steel' : s === 'G' ? 'gold' : s === 'P' ? 'pow' : 'n'
      const hp = kind === 'n' ? Number(s) || 1 : kind === 'steel' ? Infinity : 1
      const max = /[123]/.test(orig) ? Number(orig) : hp
      return { r, c, kind, hp, max, col: SPECTRUM[(r + def.shift) % 8], hitT: 0 }
    }))
    S.left = S.grid.flat().filter((b) => b && b.kind !== 'steel').length
    bricksDirty = true
  }
  const encodeGrid = () => S.grid.map((row) => row.map((b) => !b ? '.' : b.kind === 'steel' ? 'S' : b.kind === 'gold' ? 'G' : b.kind === 'pow' ? 'P' : String(b.hp)).join(''))
  const baseSpeed = () => (365 + Math.min(10, S.lv) * 14) * Math.max(1, Math.min(1.4, WH / 560))
  function newBall(stuck = true) {
    return { x: S.px, y: PY - 5 - 6, vx: 0, vy: 0, r: 6, stuck, off: rand(-10, 10), trail: [] }
  }
  function setupLevel(i, saved) {
    S.lv = i
    buildGrid(levelDef(i), saved)
    S.balls = [newBall(true)]; S.caps = []; S.bolts = []; S.eff = {}; S.pwT = 64; S.combo = 0
    S.speed = baseSpeed(); S.ptx = S.px
  }
  const hasMove = () => S.balls.some((b) => !b.stuck)
  // ── Canvas sizing ─────────────────────────────────────────────────────────
  function resize() {
    const r = el.stage.getBoundingClientRect()
    W = Math.max(160, r.width || 360); H = Math.max(160, r.height || 600)
    dpr = Math.min(2, window.devicePixelRatio || 1)
    el.cv.width = Math.round(W * dpr); el.cv.height = Math.round(H * dpr)
    k = W / WW; WH = H / k
    layout()
    for (const b of S.balls) if (b.stuck) b.y = PY - 5 - b.r
    bricksDirty = true
    draw()
  }
  // ── Static layer (field + bricks), redrawn only when a brick changes ──────
  const layer = document.createElement('canvas')
  const lg = layer.getContext('2d')
  let bricksDirty = true
  function rr(c, x, y, w, h, r) {
    c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath()
  }
  function paintLayer() {
    bricksDirty = false
    if (layer.width !== el.cv.width || layer.height !== el.cv.height) { layer.width = el.cv.width; layer.height = el.cv.height }
    const c = lg
    c.setTransform(dpr * k, 0, 0, dpr * k, 0, 0)
    const bg = c.createLinearGradient(0, 0, 0, WH)
    if (dark) { bg.addColorStop(0, '#130f2a'); bg.addColorStop(1, '#08060f') } else { bg.addColorStop(0, '#ffffff'); bg.addColorStop(1, '#f1ecff') }
    c.fillStyle = bg; c.fillRect(0, 0, WW, WH)
    // soft glow from the bottom and a faint dot grid
    const gl = c.createRadialGradient(WW / 2, WH + 40, 10, WW / 2, WH + 40, WH * 0.75)
    gl.addColorStop(0, dark ? 'rgba(122,60,255,.28)' : 'rgba(255,46,136,.10)'); gl.addColorStop(1, 'rgba(0,0,0,0)')
    c.fillStyle = gl; c.fillRect(0, 0, WW, WH)
    c.fillStyle = dark ? 'rgba(255,255,255,.05)' : 'rgba(70,40,160,.07)'
    for (let y = 14; y < WH; y += 18) for (let x = 9; x < WW; x += 18) c.fillRect(x, y, 1.4, 1.4)
    for (const row of S.grid) for (const b of row) if (b) paintBrick(c, b)
  }
  function paintBrick(c, b) {
    const x = brickX(b.c), y = brickY(b.r), w = BW, h = BH, rad = Math.min(5, h * 0.3)
    let base = b.col
    if (b.kind === 'steel') base = dark ? '#5d6680' : '#a9b2c6'
    else if (b.kind === 'gold') base = '#ffbf1f'
    else if (b.max > 1) base = shade(b.col, b.max === 3 ? -0.32 : -0.18)
    if (dark && b.kind !== 'steel') { c.fillStyle = rgba(b.kind === 'gold' ? '#ffbf1f' : b.col, 0.16); rr(c, x - 2.5, y - 2.5, w + 5, h + 5, rad + 2); c.fill() }
    const gr = c.createLinearGradient(0, y, 0, y + h)
    gr.addColorStop(0, shade(base, 0.38)); gr.addColorStop(0.5, base); gr.addColorStop(1, shade(base, -0.22))
    c.fillStyle = gr; rr(c, x, y, w, h, rad); c.fill()
    c.fillStyle = 'rgba(255,255,255,.5)'; rr(c, x + 2.5, y + 1.6, w - 5, Math.max(1.6, h * 0.16), 1.5); c.fill()
    c.fillStyle = 'rgba(0,0,0,.14)'; c.fillRect(x + 3, y + h - 2, w - 6, 1.2)
    if (b.kind === 'steel') {
      c.save(); rr(c, x, y, w, h, rad); c.clip()
      c.strokeStyle = dark ? 'rgba(255,255,255,.12)' : 'rgba(255,255,255,.45)'; c.lineWidth = 2
      for (let i = -h; i < w; i += 7) { c.beginPath(); c.moveTo(x + i, y + h); c.lineTo(x + i + h, y); c.stroke() }
      c.restore()
      c.fillStyle = dark ? 'rgba(255,255,255,.35)' : 'rgba(60,70,95,.5)'
      for (const dx of [4, w - 4]) { c.beginPath(); c.arc(x + dx, y + h / 2, 1.3, 0, 7); c.fill() }
    } else if (b.kind === 'gold') {
      c.fillStyle = '#fff8d6'; star(c, x + w / 2, y + h / 2, h * 0.32)
    } else if (b.kind === 'pow') {
      c.fillStyle = 'rgba(255,255,255,.92)'; rr(c, x + w / 2 - 7, y + h / 2 - 3.2, 14, 6.4, 3.2); c.fill()
      c.fillStyle = b.col; c.beginPath(); c.arc(x + w / 2, y + h / 2, 1.6, 0, 7); c.fill()
    } else if (b.max > 1) {
      c.fillStyle = 'rgba(255,255,255,.55)'
      for (let i = 0; i < b.hp; i++) { c.beginPath(); c.arc(x + w / 2 + (i - (b.hp - 1) / 2) * 5, y + h / 2 + 0.5, 1.3, 0, 7); c.fill() }
      if (b.hp < b.max) {
        c.strokeStyle = 'rgba(255,255,255,.7)'; c.lineWidth = 1; c.beginPath()
        const sx = x + w * (0.25 + ((b.c * 7) % 5) * 0.08)
        c.moveTo(sx, y + 1); c.lineTo(sx + 3, y + h * 0.45); c.lineTo(sx - 1, y + h * 0.65); c.lineTo(sx + 2, y + h - 1)
        if (b.max - b.hp > 1) { c.moveTo(x + w * 0.7, y + h - 1); c.lineTo(x + w * 0.64, y + h * 0.5); c.lineTo(x + w * 0.76, y + 2) }
        c.stroke()
      }
    }
  }
  function star(c, cx, cy, r) {
    c.beginPath()
    for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5, rr2 = i % 2 ? r * 0.45 : r; c.lineTo(cx + Math.cos(a) * rr2, cy + Math.sin(a) * rr2) }
    c.closePath(); c.fill()
  }
  // ── Sound (Web Audio, created on the first tap) ───────────────────────────
  let muted = !!ctx.state?.muted
  let ac = null
  function audio() {
    if (muted || S.mode === 'demo') return null
    try {
      if (!ac) { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null; ac = new AC() }
      if (ac.state === 'suspended') ac.resume().catch(() => {})
      return ac
    } catch { return null }
  }
  function tone(type, f0, f1, dur, vol, delay = 0) {
    const a = audio(); if (!a) return
    const t = a.currentTime + delay
    const o = a.createOscillator(), v = a.createGain()
    o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur)
    v.gain.setValueAtTime(0.0001, t); v.gain.exponentialRampToValueAtTime(vol, t + 0.008); v.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    o.connect(v).connect(a.destination); o.start(t); o.stop(t + dur + 0.02)
  }
  let lastBrickSfx = 0
  const sfx = {
    paddle: () => tone('triangle', 330, 300, 0.08, 0.1),
    wall: () => tone('sine', 220, 200, 0.05, 0.05),
    brick: (combo) => { const now = performance.now(); if (now - lastBrickSfx < 30) return; lastBrickSfx = now; const f = 523 * Math.pow(2, Math.min(14, combo) / 12); tone('square', f, f * 1.02, 0.07, 0.05); tone('sine', f * 2, f * 2, 0.09, 0.04) },
    steel: () => tone('square', 1400, 1100, 0.04, 0.035),
    power: () => [0, 4, 7, 12].forEach((s, i) => tone('triangle', 660 * Math.pow(2, s / 12), 660 * Math.pow(2, s / 12), 0.1, 0.07, i * 0.05)),
    bad: () => tone('sawtooth', 300, 120, 0.25, 0.05),
    laser: () => tone('square', 1800, 600, 0.06, 0.02),
    lose: () => { tone('triangle', 440, 110, 0.5, 0.1); tone('sine', 220, 70, 0.6, 0.06, 0.05) },
    clear: () => [0, 4, 7, 12, 16].forEach((s, i) => tone('triangle', 523 * Math.pow(2, s / 12), 523 * Math.pow(2, s / 12), 0.22, 0.08, i * 0.08))
  }
  function paintSound() {
    const b = btn('sound')
    b.innerHTML = svg(muted ? IC.mute : IC.snd, 20)
    b.setAttribute('aria-label', muted ? 'Turn sound on' : 'Mute sound')
    b.setAttribute('aria-pressed', String(!muted))
  }
  paintSound()
  // ── Physics (fixed 120 Hz step) ───────────────────────────────────────────
  const DT = 1 / 120
  const slowMul = () => (S.eff.S > 0 ? 0.66 : 1)
  function setSpeed(b, s) { const m = Math.hypot(b.vx, b.vy) || 1; b.vx = (b.vx / m) * s; b.vy = (b.vy / m) * s }
  function launch(b) {
    if (!b.stuck) return
    b.stuck = false
    const a = (b.off / (S.pw / 2)) * 0.5 + rand(-0.12, 0.12)
    b.vx = Math.sin(a) * S.speed; b.vy = -Math.cos(a) * S.speed
    S.hintOff = true; el.hint.classList.add('off')
  }
  function step(dt) {
    S.t += dt
    if (S.mode === 'demo') S.idle += dt
    const live = S.mode === 'play' || S.mode === 'demo'
    // timed effects
    for (const key in S.eff) { if (live && hasMove()) S.eff[key] -= dt; if (S.eff[key] <= 0) delete S.eff[key] }
    S.pwT = S.eff.W > 0 ? 100 : S.eff.N > 0 ? 44 : 64
    S.pw += (S.pwT - S.pw) * Math.min(1, dt * 10)
    // paddle
    if (S.mode === 'demo' || (window.__bkAutopilot === true && S.mode === 'play')) autopilot(dt)
    else if (S.mode === 'play' && (keys.l || keys.r)) S.ptx = S.px + ((keys.r ? 1 : 0) - (keys.l ? 1 : 0)) * 520 * dt * 4
    const half = S.pw / 2
    S.ptx = Math.max(half + 2, Math.min(WW - half - 2, S.ptx))
    if (live) S.px += (S.ptx - S.px) * Math.min(1, dt * 28)
    if (live) {
      // balls
      const sp = S.speed * slowMul()
      for (let i = S.balls.length - 1; i >= 0; i--) {
        const b = S.balls[i]
        if (!b) continue
        if (b.stuck) { b.x = S.px + b.off; b.y = PY - 5 - b.r; continue }
        setSpeed(b, sp)
        const steps = Math.max(1, Math.ceil((sp * dt) / 3))
        const h = dt / steps
        for (let s = 0; s < steps; s++) { if (moveBall(b, h)) break }
        if (b.y - b.r > WH + 4) S.balls.splice(i, 1)
        if (!reduced && S.t - (b.tt || 0) > 1 / 60) { b.tt = S.t; b.trail.push(b.x, b.y); if (b.trail.length > 16) b.trail.splice(0, 2) }
      }
      if (!S.balls.length) ballLost()
      // capsules
      for (let i = S.caps.length - 1; i >= 0; i--) {
        const p = S.caps[i]
        p.y += 120 * dt; p.t += dt
        if (p.y + 6 > PY - 5 && p.y - 6 < PY + 5 && Math.abs(p.x - S.px) < S.pw / 2 + 11) { S.caps.splice(i, 1); catchPow(p); continue }
        if (p.y > WH + 20) S.caps.splice(i, 1)
      }
      // lasers
      if (S.eff.L > 0 && hasMove()) {
        S.fireT -= dt
        if (S.fireT <= 0) { S.fireT = 0.34; for (const dx of [-S.pw / 2 + 6, S.pw / 2 - 6]) S.bolts.push({ x: S.px + dx, y: PY - 8 }); sfx.laser() }
      }
      for (let i = S.bolts.length - 1; i >= 0; i--) {
        const z = S.bolts[i]; if (!z) continue
        z.y -= 640 * dt
        const br = brickAt(z.x, z.y)
        if (br) { S.bolts.splice(i, 1); hitBrick(br, null); continue }
        if (z.y < -10) S.bolts.splice(i, 1)
      }
    }
    // particles & pops
    for (let i = S.parts.length - 1; i >= 0; i--) {
      const q = S.parts[i]; q.t += dt
      if (q.t >= q.life) { S.parts.splice(i, 1); continue }
      q.vy += (q.g ?? 520) * dt; q.x += q.vx * dt; q.y += q.vy * dt; q.a = (q.a || 0) + (q.va || 0) * dt
    }
    for (let i = S.pops.length - 1; i >= 0; i--) { const q = S.pops[i]; q.t += dt; q.y -= 34 * dt; if (q.t > 0.8) S.pops.splice(i, 1) }
    for (const row of S.grid) for (const b of row) if (b && b.hitT > 0) b.hitT = Math.max(0, b.hitT - dt)
    S.shake = Math.max(0, S.shake - dt * 3.2); S.flash = Math.max(0, S.flash - dt * 2.4)
  }
  // Moves one ball one sub-step; returns true when it should stop sub-stepping.
  function moveBall(b, h) {
    b.x += b.vx * h; b.y += b.vy * h
    if (b.x < b.r) { b.x = b.r; b.vx = Math.abs(b.vx); sfx.wall() }
    else if (b.x > WW - b.r) { b.x = WW - b.r; b.vx = -Math.abs(b.vx); sfx.wall() }
    if (b.y < b.r) { b.y = b.r; b.vy = Math.abs(b.vy); sfx.wall() }
    // paddle
    const half = S.pw / 2
    if (b.vy > 0 && b.y + b.r >= PY - 5 && b.y - b.r <= PY + 5 && b.x > S.px - half - b.r && b.x < S.px + half + b.r) {
      const rel = Math.max(-1, Math.min(1, (b.x - S.px) / (half + b.r * 0.5)))
      const a = rel * 1.08
      S.speed = Math.min(baseSpeed() + 180, S.speed + 6)
      const sp = S.speed * slowMul()
      b.vx = Math.sin(a) * sp; b.vy = -Math.cos(a) * sp
      b.y = PY - 5 - b.r
      if (S.combo >= 6) pop(S.px, PY - 18, `${S.combo} combo`, '#7a3cff')
      S.combo = 0; sfx.paddle()
      return true
    }
    // bricks near the ball
    const c0 = Math.max(0, Math.floor((b.x - b.r - SIDE) / (BW + GAP))), c1 = Math.min(COLS - 1, Math.floor((b.x + b.r - SIDE) / (BW + GAP)))
    const r0 = Math.max(0, Math.floor((b.y - b.r - TOP) / (BH + GAP))), r1 = Math.min(S.grid.length - 1, Math.floor((b.y + b.r - TOP) / (BH + GAP)))
    const fire = S.eff.F > 0
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const br = S.grid[r]?.[c]; if (!br) continue
      const x = brickX(c), y = brickY(r)
      const cx = Math.max(x, Math.min(b.x, x + BW)), cy = Math.max(y, Math.min(b.y, y + BH))
      const dx = b.x - cx, dy = b.y - cy
      if (dx * dx + dy * dy > b.r * b.r) continue
      if (fire && br.kind !== 'steel') { hitBrick(br, b, true); continue }
      // reflect on the axis of least penetration
      const ox = Math.min(b.x + b.r - x, x + BW - (b.x - b.r)), oy = Math.min(b.y + b.r - y, y + BH - (b.y - b.r))
      if (ox < oy) { b.vx = b.x < x + BW / 2 ? -Math.abs(b.vx) : Math.abs(b.vx); b.x = b.x < x + BW / 2 ? x - b.r : x + BW + b.r }
      else { b.vy = b.y < y + BH / 2 ? -Math.abs(b.vy) : Math.abs(b.vy); b.y = b.y < y + BH / 2 ? y - b.r : y + BH + b.r }
      // never let the ball get stuck travelling almost flat
      const sp = Math.hypot(b.vx, b.vy)
      if (Math.abs(b.vy) < sp * 0.26) { b.vy = Math.sign(b.vy || 1) * sp * 0.26; b.vx = Math.sign(b.vx || 1) * Math.sqrt(sp * sp - b.vy * b.vy) }
      hitBrick(br, b)
      return true
    }
    return false
  }
  function brickAt(x, y) {
    const c = Math.floor((x - SIDE) / (BW + GAP)), r = Math.floor((y - TOP) / (BH + GAP))
    const br = S.grid[r]?.[c]
    if (!br) return null
    const bx = brickX(c), by = brickY(r)
    return x >= bx && x <= bx + BW && y >= by && y <= by + BH ? br : null
  }
  function hitBrick(br, ball, burn) {
    if (br.kind === 'steel') { br.hitT = 0.15; sfx.steel(); spark(ball ? ball.x : brickX(br.c) + BW / 2, ball ? ball.y : brickY(br.r) + BH, '#cfd6e6', 4); return }
    br.hp = burn ? 0 : br.hp - 1
    const x = brickX(br.c) + BW / 2, y = brickY(br.r) + BH / 2
    S.combo++; if (S.combo > S.bestCombo) S.bestCombo = S.combo
    const mult = Math.min(4, 1 + Math.floor(S.combo / 5))
    if (br.hp > 0) {
      br.hitT = 0.15; bricksDirty = true; addScore(5 * mult, x, y, null); sfx.brick(S.combo)
      spark(x, y + BH / 2, br.col, 5)
      return
    }
    S.grid[br.r][br.c] = null; bricksDirty = true
    S.left--; S.runBricks++
    const pts = (br.kind === 'gold' ? 50 : 10 * br.max) * mult
    addScore(pts, x, y, mult > 1 ? `+${pts} ×${mult}` : `+${pts}`)
    sfx.brick(S.combo)
    shatter(br)
    if (br.kind === 'pow' || br.kind === 'gold' || (S.mode === 'play' && Math.random() < 0.11)) dropPow(x, y, br.kind === 'gold' ? goodPow() : null)
    if (S.left <= 0) levelClear()
  }
  function goodPow() { const g = ['W', 'M', 'S', 'L', 'F']; return g[Math.floor(Math.random() * g.length)] }
  function dropPow(x, y, forced) {
    if (S.caps.length >= 4) return
    let t = forced
    if (!t) {
      const total = POW_KEYS.reduce((a, kk) => a + POW[kk].w, 0)
      let x0 = Math.random() * total
      t = POW_KEYS.find((kk) => (x0 -= POW[kk].w) < 0) || 'W'
      if (t === '+' && S.lives >= 5) t = 'M'
    }
    S.caps.push({ x, y, type: t, t: 0 })
  }
  function catchPow(p) {
    const P = POW[p.type]
    S.runCaught++
    if (S.mode === 'play') { pending.caughtBy[p.type] = (pending.caughtBy[p.type] || 0) + 1 }
    if (p.type === 'M') {
      const add = []
      for (const b of S.balls) {
        if (S.balls.length + add.length >= 6) break
        if (b.stuck) launch(b)
        for (const da of [-0.45, 0.45]) {
          if (S.balls.length + add.length >= 6) break
          const a = Math.atan2(b.vx, -b.vy) + da
          add.push({ x: b.x, y: b.y, vx: Math.sin(a) * S.speed, vy: -Math.abs(Math.cos(a) * S.speed), r: b.r, stuck: false, off: 0, trail: [] })
        }
      }
      S.balls.push(...add)
    } else if (p.type === '+') { S.lives = Math.min(5, S.lives + 1); paintLives() }
    else {
      if (p.type === 'W') delete S.eff.N
      if (p.type === 'N') delete S.eff.W
      S.eff[p.type] = P.d
    }
    if (S.mode === 'play') {
      if (p.type === 'N') sfx.bad(); else sfx.power()
      toast(P.name)
    }
    ring(S.px, PY, P.c, true)
  }
  function addScore(v, x, y, label) {
    if (S.mode !== 'play') { if (label) pop(x, y, label, null); return }
    S.score += v
    if (label) pop(x, y, label, null)
    scoreDirty = true
  }
  function pop(x, y, text, col) { if (S.pops.length < 14) S.pops.push({ x, y, text, col, t: 0 }) }
  function spark(x, y, col, nn) { if (reduced) return; for (let i = 0; i < nn; i++) S.parts.push({ k: 'dot', x, y, vx: rand(-90, 90), vy: rand(-120, 20), life: rand(0.25, 0.45), t: 0, r: rand(1, 2), c: col, g: 300 }) }
  function ring(x, y, col, follow) { S.parts.push({ k: 'ring', x, y, vx: 0, vy: 0, g: 0, life: 0.45, t: 0, c: col, follow }) }
  function shatter(br) {
    if (reduced) return
    const x = brickX(br.c), y = brickY(br.r)
    const col = br.kind === 'gold' ? '#ffbf1f' : br.col
    const cnt = S.parts.length > 220 ? 3 : 8
    for (let i = 0; i < cnt; i++) S.parts.push({ k: 'shard', x: x + rand(2, BW - 2), y: y + rand(2, BH - 2), vx: rand(-110, 110), vy: rand(-170, 30), a: rand(0, 6), va: rand(-12, 12), life: rand(0.5, 0.85), t: 0, r: rand(2, 3.6), c: i % 3 ? col : shade(col, 0.5) })
  }
  function autopilot(dt) {
    // Follow the ball that will reach the paddle first, aiming a little off-centre.
    let tgt = null, best = Infinity
    for (const b of S.balls) {
      if (b.stuck) continue
      const eta = b.vy > 0 ? (PY - b.y) / b.vy : 3 + (PY - b.y) / 300
      if (eta < best) { best = eta; tgt = b }
    }
    if (!tgt) {
      const cap = S.caps.find((p) => POW[p.type] && p.type !== 'N')
      S.ptx = cap ? cap.x : WW / 2 + Math.sin(S.t * 0.8) * 40
      S.demoLaunch += dt
      if (S.demoLaunch > 0.7) { S.demoLaunch = 0; S.balls.forEach(launch) }
      return
    }
    const good = best > 0.9 && S.caps.find((p) => p.type !== 'N' && p.y > PY - 260 && p.y < PY)
    if (good) { S.ptx = good.x; return }
    if (S.t - (S.aimAt || 0) > 1.2) { S.aimAt = S.t; S.aim = rand(-0.55, 0.55) }
    let px = tgt.x
    if (tgt.vy > 0) { // predict the landing x with wall bounces
      const tt = (PY - tgt.y) / tgt.vy
      let x = tgt.x + tgt.vx * tt
      const span = WW - 2 * tgt.r
      x -= tgt.r; x = ((x % (2 * span)) + 2 * span) % (2 * span); x = x > span ? 2 * span - x : x; px = x + tgt.r
    }
    S.ptx = px - S.aim * S.pw * 0.4
  }
  // ── Game flow ─────────────────────────────────────────────────────────────
  let scoreDirty = false
  const keys = {}
  function ballLost() {
    if (S.mode === 'demo') { S.balls = [newBall(true)]; return }
    if (S.mode !== 'play') return
    S.lives--; paintLives()
    S.flash = 1; S.flashC = '#ff2e60'; S.shake = 0.8
    sfx.lose()
    try { navigator.vibrate?.(30) } catch {}
    S.caps = []; S.bolts = []; S.eff = {}; S.combo = 0
    if (S.lives <= 0) {
      setMode('over')
      clearRun()
      later(showOver, reduced ? 60 : 650)
      return
    }
    S.speed = Math.max(baseSpeed(), S.speed - 40)
    S.balls = [newBall(true)]
    S.hintOff = false; el.hint.classList.remove('off')
    saveRun()
  }
  function levelClear() {
    if (S.mode === 'demo') { later(() => { if (S.mode === 'demo') { setupLevel(S.lv + 1 >= 4 ? 0 : S.lv + 1) } }, 900); return }
    if (S.mode !== 'play') return
    const bonus = 250 + S.lives * 100 + S.lv * 50
    S.score += bonus; scoreDirty = true
    pending.levels++
    S.mode = 'clear'; setMode('clear')
    S.balls = []; S.caps = []; S.bolts = []
    sfx.clear(); confetti()
    banner(`Level ${S.lv + 1} cleared`, levelDef(S.lv).name, `+${n(bonus)} bonus`, 'in')
    later(() => {
      if (S.mode !== 'clear') return
      setupLevel(S.lv + 1)
      S.mode = 'play'; setMode('play')
      el.hint.classList.remove('off')
      introBanner()
      saveRun()
      kick()
    }, reduced ? 900 : 1900)
  }
  function confetti() {
    if (reduced) return
    for (let i = 0; i < 80; i++) S.parts.push({ k: 'shard', x: rand(0, WW), y: rand(-40, -5), vx: rand(-50, 50), vy: rand(30, 200), a: rand(0, 6), va: rand(-10, 10), life: rand(1.6, 2.6), t: 0, r: rand(2.4, 4.4), c: SPECTRUM[i % 8], g: 160 })
  }
  function banner(small, big, p, cls) {
    el.stage.querySelectorAll('.banner').forEach((b) => b.remove())
    const b = document.createElement('div'); b.className = `banner ${cls}`
    b.innerHTML = `<small>${esc(small)}</small><b>${esc(big)}</b>${p ? `<p>${esc(p)}</p>` : ''}`
    el.stage.appendChild(b)
    if (cls === 'in') later(() => b.remove(), 1800)
    return b
  }
  function introBanner() { banner(`Level ${S.lv + 1}`, levelDef(S.lv).name, '', 'in') }
  function startGame(fromSave) {
    closeSheet(true); closeVeil()
    S.parts = []; S.pops = []
    const run = fromSave ? validRun(ctx.state?.run) : null
    S.score = run ? run.score : 0; S.lives = run ? run.lives : 3
    S.bestCombo = 0; S.runBricks = 0; S.runCaught = 0
    setupLevel(run ? run.lv : 0, run ? run.cells : null)
    S.px = S.ptx = WW / 2
    S.mode = 'play'; setMode('play')
    S.hintOff = false; el.hint.classList.remove('off')
    paintLives(); scoreDirty = true
    introBanner()
    saveRun()
    audio()
    kick()
  }
  function validRun(r) {
    if (!r || typeof r !== 'object') return null
    const lv = Number(r.lv), score = Number(r.score), lives = Number(r.lives)
    if (!Number.isInteger(lv) || lv < 0 || lv > 999 || !Number.isFinite(score) || !(lives >= 1 && lives <= 5)) return null
    const def = levelDef(lv)
    const cells = Array.isArray(r.cells) && r.cells.length === def.rows.length && r.cells.every((s, i) => typeof s === 'string' && s.length === def.rows[i].length) ? r.cells : null
    if (cells && !cells.join('').match(/[123GP]/)) return null
    return { lv, score, lives, cells }
  }
  function saveRun() {
    if (S.mode !== 'play' && S.mode !== 'paused') return
    try { ctx.setState({ ...(ctx.state || {}), run: { lv: S.lv, score: S.score, lives: S.lives, cells: encodeGrid(), at: Date.now() } }) } catch {}
  }
  function clearRun() { try { const st = { ...(ctx.state || {}) }; delete st.run; ctx.setState({ ...st, run: null }) } catch {} }
  function setMode(mode) {
    S.mode = mode
    const inGame = mode === 'play' || mode === 'clear' || mode === 'paused' || mode === 'over'
    el.title.classList.toggle('out', mode !== 'demo')
    el.lv.classList.toggle('gone', !inGame); el.lives.classList.toggle('gone', !inGame)
    btn('stats').classList.toggle('gone', mode === 'play' || mode === 'clear' || mode === 'paused')
    btn('pause').classList.toggle('gone', !(mode === 'play' || mode === 'clear'))
    if (mode !== 'play') el.hint.classList.add('off')
    if (mode === 'demo') { el.fx.innerHTML = ''; fxHTML = '' }
    app.dataset.mode = mode
    paintHud()
  }
  function paintHud() {
    const inGame = S.mode !== 'demo'
    el.scL.textContent = inGame ? 'Score' : 'Best'
    if (inGame) el.scV.textContent = n(S.score)
    else if (loaded || failed) el.scV.textContent = failed && !loaded ? '—' : n(data.best.score)
    const len = el.scV.textContent.length; el.scV.dataset.l = len > 8 ? 'xl' : len > 6 ? 'l' : '' // long scores step down a size
    el.lv.textContent = `Lv ${S.lv + 1}`
  }
  function paintLives() {
    el.lives.innerHTML = Array.from({ length: Math.max(3, S.lives) }, (_, i) => `<i class="${i < S.lives ? '' : 'off'}"></i>`).join('')
    el.lives.setAttribute('aria-label', `${S.lives} lives`)
  }
  let fxAt = 0, fxHTML = ''
  function paintFx() {
    const on = Object.keys(S.eff).filter((kk) => S.eff[kk] > 0)
    const html = on.map((kk) => `<div style="color:${POW[kk].c}"><em style="background:${POW[kk].c}">${kk === 'N' ? '−' : kk}</em><span style="color:var(--tx)">${Math.ceil(S.eff[kk])}s</span><s style="width:${((S.eff[kk] / POW[kk].d) * 100).toFixed(0)}%"></s></div>`).join('')
    if (html !== fxHTML) { fxHTML = html; el.fx.innerHTML = html }
  }
  function pauseGame() {
    if (S.mode !== 'play') return
    S.mode = 'paused'; setMode('paused'); stopLoop(); draw()
    saveRun()
    openVeil()
  }
  let veil = null
  function openVeil() {
    closeVeil()
    veil = document.createElement('div'); veil.className = 'veil'
    veil.innerHTML = `<div class="pcard" role="dialog" aria-modal="true" aria-label="Paused"><h3>Paused</h3><p>Level ${S.lv + 1} · ${n(S.score)} points · ${S.lives} ${S.lives === 1 ? 'life' : 'lives'}</p>
      <div class="acts"><button class="btn pri" data-v="go">${svg(IC.play, 18)}Resume</button><button class="btn sec" data-v="quit">End game</button></div></div>`
    veil.addEventListener('pointerdown', (e) => e.stopPropagation())
    veil.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]'); if (!b) return
      if (b.dataset.v === 'go') resumeGame()
      else { closeVeil(); clearRun(); S.balls = []; S.caps = []; S.bolts = []; setMode('over'); draw(); showOver() }
    })
    el.stage.appendChild(veil)
  }
  function closeVeil() { veil?.remove(); veil = null }
  function resumeGame() {
    if (S.mode !== 'paused') return
    closeVeil(); setMode('play')
    kick()
  }
  function toDemo() {
    closeVeil()
    el.stage.querySelectorAll('.banner').forEach((b) => b.remove())
    S.score = 0; S.parts = []; S.pops = []
    setupLevel(0); S.idle = 0
    S.mode = 'demo'; setMode('demo')
    paintStart()
    kick()
  }
  // ── Saved data (best, stats, runs) ────────────────────────────────────────
  const blankStats = () => ({ games: 0, bricks: 0, levels: 0, caught: 0, caughtBy: {}, topLevel: 0, since: Date.now() })
  let data = { best: { score: 0, level: 0, at: 0 }, stats: blankStats(), runs: [] }
  let loaded = false, loading = false, failed = false, dirty = false
  const pending = { levels: 0, caughtBy: {} }
  const unsaved = { games: 0, bricks: 0, levels: 0, caught: 0, caughtBy: {}, runs: [], best: null, topLevel: 0 }
  async function load() {
    if (loading) return
    loading = true; hideErr()
    try {
      const [b, s, r] = await Promise.all([ctx.store.get('best'), ctx.store.get('stats'), ctx.store.get('runs')])
      if (!alive) return
      data.best = { score: Math.max(0, Number(b?.score) || 0), level: Number(b?.level) || 0, at: Number(b?.at) || 0 }
      const st = blankStats()
      if (s && typeof s === 'object') {
        for (const kk of ['games', 'bricks', 'levels', 'caught', 'topLevel']) st[kk] = Number(s[kk]) || 0
        st.since = Number(s.since) || st.since
        for (const kk of POW_KEYS) if (Number(s.caughtBy?.[kk])) st.caughtBy[kk] = Number(s.caughtBy[kk])
      }
      data.stats = st
      data.runs = Array.isArray(r?.items) ? r.items.filter((x) => Number.isFinite(x?.s)).slice(-40) : []
      loaded = true; failed = false
      if (unsaved.games) {
        for (const kk of ['games', 'bricks', 'levels', 'caught']) st[kk] += unsaved[kk]
        st.topLevel = Math.max(st.topLevel, unsaved.topLevel)
        for (const kk in unsaved.caughtBy) st.caughtBy[kk] = (st.caughtBy[kk] || 0) + unsaved.caughtBy[kk]
        data.runs = [...data.runs, ...unsaved.runs].slice(-40)
        if (unsaved.best && unsaved.best.score > data.best.score) data.best = unsaved.best
        Object.assign(unsaved, { games: 0, bricks: 0, levels: 0, caught: 0, caughtBy: {}, runs: [], best: null, topLevel: 0 })
        persist()
      }
    } catch {
      failed = true
      if (alive) showErr("Couldn't load your scores.")
    } finally { loading = false; if (alive) { paintStart(); paintHud() } }
  }
  async function persist() {
    if (!loaded) return
    dirty = false
    try {
      const now = Date.now()
      await Promise.all([ctx.store.put('best', { ...data.best, updatedAt: now }), ctx.store.put('stats', { ...data.stats, updatedAt: now }), ctx.store.put('runs', { items: data.runs.slice(-40) })])
    } catch { dirty = true; if (alive) showErr("Couldn't save your score.", () => persist()) }
  }
  function recordRun() {
    const lvReached = S.lv + 1
    const run = { s: S.score, lv: lvReached, b: S.runBricks, at: Date.now() }
    const isBest = S.score > 0 && S.score > data.best.score
    const st = data.stats
    st.games++; st.bricks += S.runBricks; st.levels += pending.levels; st.caught += S.runCaught
    st.topLevel = Math.max(st.topLevel, lvReached)
    for (const kk in pending.caughtBy) st.caughtBy[kk] = (st.caughtBy[kk] || 0) + pending.caughtBy[kk]
    data.runs = [...data.runs, run].slice(-40)
    if (isBest) data.best = { score: S.score, level: lvReached, at: run.at }
    if (!loaded) {
      unsaved.games++; unsaved.bricks += S.runBricks; unsaved.levels += pending.levels; unsaved.caught += S.runCaught
      unsaved.topLevel = Math.max(unsaved.topLevel, lvReached); unsaved.runs.push(run)
      for (const kk in pending.caughtBy) unsaved.caughtBy[kk] = (unsaved.caughtBy[kk] || 0) + pending.caughtBy[kk]
      if (isBest) unsaved.best = { ...data.best }
      load()
    } else persist()
    pending.levels = 0; pending.caughtBy = {}
    if (isBest) recordUsage()
    return { isBest, lvReached }
  }
  // ── Leaderboard (only when published) ─────────────────────────────────────
  let board = []
  async function loadBoard() {
    try {
      const list = await ctx.usage?.list?.({ limit: 100 })
      if (!alive) return
      board = (Array.isArray(list) ? list : []).map((e) => ({ ...e, score: Number(e?.data?.score), level: Number(e?.data?.level) || 0 }))
        .filter((e) => Number.isFinite(e.score) && e.score > 0).sort((a, b) => b.score - a.score).slice(0, 10)
    } catch { board = [] }
  }
  async function recordUsage() {
    try { const ok = await ctx.usage?.record?.({ score: data.best.score, level: data.best.level }); if (ok && alive) loadBoard() } catch {}
  }
  // ── Title dock ────────────────────────────────────────────────────────────
  function paintStart() {
    const nn = (v) => (failed && !loaded ? '—' : n(v))
    if (loaded || failed) {
      el.dGames.textContent = nn(data.stats.games)
      el.dLv.innerHTML = data.stats.topLevel ? `${n(data.stats.topLevel)}<em>${esc(levelDef(data.stats.topLevel - 1).name)}</em>` : (failed && !loaded ? '—' : '<em style="margin:0">Not yet</em>')
      el.dBricks.textContent = nn(data.stats.bricks)
    }
    const run = validRun(ctx.state?.run)
    el.startRow.innerHTML = run
      ? `<button class="btn pri" data-s="cont">${svg(IC.play, 18)}Continue<small>Lv ${run.lv + 1}</small></button><button class="btn sec" data-s="new">New game</button>`
      : `<button class="btn pri" data-s="new">${svg(IC.play, 18)}Play</button>`
  }
  el.startRow.addEventListener('click', (e) => {
    const b = e.target.closest('[data-s]'); if (!b) return
    startGame(b.dataset.s === 'cont')
  })
  // ── Toasts & errors ───────────────────────────────────────────────────────
  function toast(text) {
    el.stage.querySelectorAll('.toast:not(.err)').forEach((t) => t.remove())
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = text
    el.stage.appendChild(t); later(() => t.remove(), 2000)
  }
  function showErr(msg, retry) {
    hideErr()
    const t = document.createElement('div'); t.className = 'toast err'
    t.innerHTML = `<span>${esc(msg)}</span><button data-act="retry">Retry</button>`
    t.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); hideErr(); (retry || load)() })
    t.addEventListener('pointerdown', (e) => e.stopPropagation())
    el.stage.appendChild(t)
  }
  function hideErr() { el.stage.querySelector('.toast.err')?.remove() }
  // ── Sheets (game over, stats) with swipe-down dismiss ─────────────────────
  let sheet = null
  function openSheet(html, actions = {}, onDismiss) {
    closeSheet(true)
    const lay = document.createElement('div'); lay.className = 'layer'
    lay.innerHTML = `<div class="scrim"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"><span></span></div>${html}</div>`
    lay.addEventListener('pointerdown', (e) => e.stopPropagation())
    app.appendChild(lay)
    const panel = lay.querySelector('.sheet')
    void lay.offsetHeight; lay.classList.add('open')
    const s = { layer: lay, panel, onDismiss }
    sheet = s
    lay.querySelector('.scrim').addEventListener('click', () => closeSheet())
    panel.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]'); if (!b) return
      const fn = actions[b.dataset.a]; if (fn) fn(b)
    })
    let d = null
    panel.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button') || panel.scrollTop > 0) return
      d = { y: e.clientY, id: e.pointerId, dy: 0 }
    })
    panel.addEventListener('pointermove', (e) => {
      if (!d || e.pointerId !== d.id) return
      d.dy = Math.max(0, e.clientY - d.y)
      if (d.dy > 6) { panel.classList.add('drag'); panel.style.transform = `translateY(${d.dy}px)`; try { panel.setPointerCapture(e.pointerId) } catch {} }
    })
    const end = () => {
      if (!d) return
      panel.classList.remove('drag'); panel.style.transform = ''
      if (d.dy > 90) closeSheet()
      d = null
    }
    panel.addEventListener('pointerup', end); panel.addEventListener('pointercancel', end)
    return s
  }
  function closeSheet(silent) {
    const s = sheet; if (!s) return
    sheet = null
    s.layer.classList.remove('open')
    later(() => s.layer.remove(), reduced ? 0 : 340)
    if (!silent && s.onDismiss) s.onDismiss()
  }
  function bars(items, best) {
    const list = items.slice(-24), h = 70
    if (!list.length) return ''
    const max = Math.max(100, ...list.map((x) => x.s))
    const bw = 100 / Math.max(list.length, 12)
    const rects = list.map((x, i) => {
      const bh = Math.max(2.5, (x.s / max) * (h - 6))
      const top = x.s === best && best > 0, last = i === list.length - 1
      const fill = top ? 'url(#bkg)' : last ? 'var(--tx)' : 'color-mix(in srgb,var(--tx) 22%,transparent)'
      return `<rect x="${(i * bw + bw * 0.16).toFixed(2)}" y="${(h - bh).toFixed(2)}" width="${(bw * 0.68).toFixed(2)}" height="${bh.toFixed(2)}" rx="${Math.min(3, bw * 0.3).toFixed(2)}" fill="${fill}"/>`
    }).join('')
    return `<svg class="bars" viewBox="0 0 100 ${h}" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="bkg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff2e88"/><stop offset="1" stop-color="#7a3cff"/></linearGradient></defs>${rects}</svg>`
  }
  const capHTML = (kk) => `<em style="background:linear-gradient(180deg,${shade(POW[kk].c, 0.25)},${POW[kk].c})">${kk === 'N' ? '−' : kk}</em>`
  function showOver() {
    if (!alive || S.mode !== 'over') return
    const runBricks = S.runBricks, bestCombo = S.bestCombo, caught = S.runCaught
    const { isBest, lvReached } = recordRun()
    paintStart()
    const prev = data.runs.slice(-21, -1)
    const avg = prev.length ? prev.reduce((a, x) => a + x.s, 0) / prev.length : 0
    const line = isBest ? '<span class="badge">New best</span>' : `Best ${n(data.best.score)}${prev.length >= 3 ? ` · avg ${n(avg)}` : ''}`
    const lock = Date.now() + 500
    openSheet(`
      <div class="ov"><div><span>Game over</span><b>${n(S.score)}</b><div>${line}</div></div>
        <div class="lvbig"><span>Level</span><strong>${lvReached}</strong></div></div>
      <div class="grid3">
        <div class="kpi"><span>Bricks</span><b>${n(runBricks)}</b></div>
        <div class="kpi"><span>Top combo</span><b>${n(bestCombo)}</b></div>
        <div class="kpi"><span>Power-ups</span><b>${n(caught)}</b></div>
      </div>
      ${data.runs.length > 1 ? `<div class="card"><h4>Recent games<em>${n(data.runs.length)} saved</em></h4>${bars(data.runs, data.best.score)}</div>` : ''}
      <div class="acts"><button class="btn pri" data-a="again">${svg(IC.again, 20, 2.6)}Play again</button>
      <button class="btn sec" data-a="stats">${svg(IC.stats, 19, 2.6)}Your stats</button></div>`,
    { again: () => { if (Date.now() >= lock) startGame(false) }, stats: () => openStats(true) }, () => toDemo())
    if (isBest && S.score >= 200) { confetti(); kick() }
  }
  async function openStats(fromOver) {
    const render = () => {
      const st = data.stats
      const last20 = data.runs.slice(-20)
      const avg = last20.length ? last20.reduce((a, x) => a + x.s, 0) / last20.length : 0
      const kp = [['Best', n(data.best.score), data.best.at ? `Lv ${data.best.level} · ${DATE.format(data.best.at)}` : 'No games yet'], ['Games', n(st.games), st.games ? `since ${DATE.format(st.since)}` : 'Tap Play to start'],
        ['Bricks broken', n(st.bricks), st.games ? `${n(st.bricks / st.games)} per game` : ''], ['Levels cleared', n(st.levels), st.topLevel ? `reached Lv ${st.topLevel}` : '']]
      const me = ctx.user?.id
      return `
      <div class="sh"><h3>Your stats</h3></div>
      <div class="grid4">${kp.map(([kk, v, s], i) => `<div class="kpi" style="--i:${i}"><span>${kk}</span><b>${v}</b><small>${s ? esc(s) : '&nbsp;'}</small></div>`).join('')}</div>
      <div class="card"><h4>Scores<em>${data.runs.length ? `last ${Math.min(24, data.runs.length)} · avg ${n(avg)}` : ''}</em></h4>${data.runs.length ? bars(data.runs, data.best.score) : '<p class="note" style="text-align:left;margin:4px 0 8px">No games yet. Your scores will chart here.</p>'}</div>
      <div class="card"><h4>Power-ups<em>catch them with the paddle</em></h4>${POW_KEYS.map((kk) => `<div class="pw">${capHTML(kk)}<div>${POW[kk].name}<small>${POW[kk].tip}</small></div><b>${n(st.caughtBy[kk] || 0)}</b></div>`).join('')}</div>
      ${board.length ? `<div class="card"><h4>Leaderboard</h4>${board.map((e, i) => `<div class="lr${e.userId === me ? ' me' : ''}"><span class="rk">${i + 1}</span><span class="nm">${esc(e.name || e.username || 'Player')}</span><span class="pts">${n(e.score)}</span></div>`).join('')}</div>` : ''}
      <div class="acts"><button class="btn pri" data-a="again">${svg(IC.play, 18)}${fromOver ? 'Play again' : 'Play'}</button></div>
      ${st.games ? '<div data-r="reset"><button class="lnk" data-a="reset">Reset stats</button></div>' : ''}`
    }
    const s = openSheet(render(), {
      again: () => startGame(false),
      reset: () => {
        s.panel.querySelector('[data-r=reset]').innerHTML = '<p class="note">Erase your best score, stats and game history?</p><div class="confirm"><button class="btn sec" data-a="keep">Keep</button><button class="btn danger" data-a="wipe">Reset</button></div>'
      },
      keep: () => { s.panel.querySelector('[data-r=reset]').innerHTML = '<button class="lnk" data-a="reset">Reset stats</button>' },
      wipe: () => {
        data = { best: { score: 0, level: 0, at: 0 }, stats: blankStats(), runs: [] }
        paintStart(); paintHud(); s.panel.innerHTML = `<div class="grab"><span></span></div>${render()}`
        if (loaded) persist()
      }
    }, () => { if (fromOver) toDemo() })
    if (!board.length) { await loadBoard(); if (alive && sheet === s && board.length) s.panel.innerHTML = `<div class="grab"><span></span></div>${render()}` }
  }
  // ── Drawing ───────────────────────────────────────────────────────────────
  function draw() {
    if (!el.cv.width) return
    if (bricksDirty) paintLayer()
    const c = g
    c.setTransform(1, 0, 0, 1, 0, 0)
    let sx = 0, sy = 0
    if (S.shake > 0 && !reduced) { sx = rand(-1, 1) * S.shake * 5 * dpr; sy = rand(-1, 1) * S.shake * 5 * dpr }
    c.clearRect(0, 0, el.cv.width, el.cv.height)
    c.drawImage(layer, sx, sy)
    c.setTransform(dpr * k, 0, 0, dpr * k, sx, sy)
    // brick hit flashes
    for (const row of S.grid) for (const b of row) if (b && b.hitT > 0) { c.fillStyle = `rgba(255,255,255,${b.hitT * 4})`; rr(c, brickX(b.c), brickY(b.r), BW, BH, 4); c.fill() }
    // track hint under the paddle
    if (S.mode === 'play' || S.mode === 'paused') {
      c.strokeStyle = dark ? 'rgba(255,255,255,.07)' : 'rgba(70,40,160,.08)'; c.lineWidth = 2; c.setLineDash([2, 6])
      c.beginPath(); c.moveTo(18, PY + 18); c.lineTo(WW - 18, PY + 18); c.stroke(); c.setLineDash([])
    }
    // capsules
    for (const p of S.caps) {
      const P = POW[p.type]; const w = 26, h = 12
      c.save(); c.translate(p.x, p.y)
      if (dark) { c.fillStyle = rgba(P.c, 0.25); rr(c, -w / 2 - 3, -h / 2 - 3, w + 6, h + 6, 9); c.fill() }
      const gr = c.createLinearGradient(0, -h / 2, 0, h / 2); gr.addColorStop(0, shade(P.c, 0.35)); gr.addColorStop(1, shade(P.c, -0.15))
      c.fillStyle = gr; rr(c, -w / 2, -h / 2, w, h, h / 2); c.fill()
      const sh = ((p.t * 1.4) % 1.6) - 0.3
      if (sh < 1) { c.fillStyle = 'rgba(255,255,255,.45)'; c.fillRect(-w / 2 + sh * w, -h / 2 + 1, 3, h - 2) }
      c.fillStyle = '#fff'; c.font = '900 9px -apple-system,system-ui,sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'
      c.fillText(p.type === 'N' ? '−' : p.type, 0, 0.5)
      c.restore()
    }
    // laser bolts
    if (S.bolts.length) { c.fillStyle = '#ff5d5d'; for (const z of S.bolts) { rr(c, z.x - 1.5, z.y - 7, 3, 12, 1.5); c.fill() } }
    // paddle
    if (S.mode !== 'over' || S.balls.length) {
      const w = S.pw, x = S.px - w / 2, y = PY - 5, h = 10, hot = S.eff.F > 0
      if (dark) {
        const R = w * 0.85
        c.save(); c.translate(S.px, PY); c.scale(1, 0.38)
        const gl = c.createRadialGradient(0, 0, 2, 0, 0, R); gl.addColorStop(0, hot ? 'rgba(255,130,40,.34)' : 'rgba(255,46,136,.32)'); gl.addColorStop(1, 'rgba(255,46,136,0)')
        c.fillStyle = gl; c.beginPath(); c.arc(0, 0, R, 0, 7); c.fill(); c.restore()
      }
      if (S.eff.L > 0) { c.fillStyle = '#ef4444'; for (const dx of [6, w - 6]) { rr(c, x + dx - 3, y - 5, 6, 8, 2); c.fill() } }
      const gr = c.createLinearGradient(x, 0, x + w, 0)
      gr.addColorStop(0, hot ? '#ffb020' : '#ff2e88'); gr.addColorStop(1, hot ? '#ff4d1f' : '#7a3cff')
      c.fillStyle = gr; rr(c, x, y, w, h, 5); c.fill()
      c.fillStyle = 'rgba(255,255,255,.55)'; rr(c, x + 5, y + 1.6, w - 10, 2.2, 1.1); c.fill()
      c.fillStyle = 'rgba(255,255,255,.85)'; c.fillRect(x + w / 2 - 0.75, y + 4.5, 1.5, 3)
    }
    // balls with trails
    const fire = S.eff.F > 0
    for (const b of S.balls) {
      const tr = b.trail
      for (let i = 0; i < tr.length; i += 2) {
        const a = (i + 2) / (tr.length + 2)
        c.fillStyle = fire ? `rgba(255,${120 + a * 80 | 0},40,${a * 0.5})` : dark ? `rgba(255,90,170,${a * 0.38})` : `rgba(255,46,136,${a * 0.28})`
        c.beginPath(); c.arc(tr[i], tr[i + 1], b.r * (0.4 + a * 0.55), 0, 7); c.fill()
      }
      if (dark || fire) { const gl = c.createRadialGradient(b.x, b.y, 1, b.x, b.y, b.r * 3); gl.addColorStop(0, fire ? 'rgba(255,150,40,.55)' : 'rgba(255,255,255,.4)'); gl.addColorStop(1, 'rgba(255,255,255,0)'); c.fillStyle = gl; c.beginPath(); c.arc(b.x, b.y, b.r * 3, 0, 7); c.fill() }
      const gr = c.createRadialGradient(b.x - b.r * 0.35, b.y - b.r * 0.4, 0.5, b.x, b.y, b.r)
      if (fire) { gr.addColorStop(0, '#fff7c2'); gr.addColorStop(1, '#ff6a1f') }
      else if (dark) { gr.addColorStop(0, '#ffffff'); gr.addColorStop(1, '#d9ccff') }
      else { gr.addColorStop(0, '#6b5bd6'); gr.addColorStop(1, '#22184f') }
      c.fillStyle = gr; c.beginPath(); c.arc(b.x, b.y, b.r, 0, 7); c.fill()
      if (!dark && !fire) { c.fillStyle = 'rgba(255,255,255,.75)'; c.beginPath(); c.arc(b.x - b.r * 0.35, b.y - b.r * 0.38, b.r * 0.28, 0, 7); c.fill() }
    }
    // particles
    for (const q of S.parts) {
      const a = 1 - q.t / q.life
      if (q.k === 'ring') { c.strokeStyle = rgba(q.c, a * 0.8); c.lineWidth = 2.5; c.beginPath(); c.ellipse(q.follow ? S.px : q.x, q.y, 14 + (1 - a) * 40, 6 + (1 - a) * 14, 0, 0, 7); c.stroke(); continue }
      c.globalAlpha = Math.min(1, a * 1.4); c.fillStyle = q.c
      if (q.k === 'shard') { c.save(); c.translate(q.x, q.y); c.rotate(q.a); c.fillRect(-q.r, -q.r * 0.6, q.r * 2, q.r * 1.2); c.restore() }
      else { c.beginPath(); c.arc(q.x, q.y, q.r, 0, 7); c.fill() }
    }
    c.globalAlpha = 1
    // score pops
    if (S.pops.length) {
      c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = '850 11px -apple-system,system-ui,sans-serif'
      c.lineJoin = 'round'; c.lineWidth = 3; c.strokeStyle = dark ? '#0d0a1c' : '#ffffff'
      for (const q of S.pops) {
        c.globalAlpha = Math.max(0, 1 - q.t / 0.8)
        c.strokeText(q.text, q.x, q.y) // halo keeps the label readable over any brick
        c.fillStyle = q.col || (dark ? '#fff' : '#2a1d5c'); c.fillText(q.text, q.x, q.y)
      }
      c.globalAlpha = 1
    }
    // red vignette when a ball is lost
    if (S.flash > 0) {
      c.setTransform(1, 0, 0, 1, 0, 0)
      const v = c.createRadialGradient(el.cv.width / 2, el.cv.height / 2, el.cv.height * 0.25, el.cv.width / 2, el.cv.height / 2, el.cv.height * 0.75)
      v.addColorStop(0, 'rgba(255,0,60,0)'); v.addColorStop(1, `rgba(255,0,60,${S.flash * 0.35})`)
      c.fillStyle = v; c.fillRect(0, 0, el.cv.width, el.cv.height)
    }
  }
  // ── Single rAF loop ───────────────────────────────────────────────────────
  let raf = 0, last = 0, acc = 0
  function wantsLoop() {
    if (!alive || ctx.paused || document.hidden) return false
    if (S.mode === 'play' || S.mode === 'clear') return true
    if (S.mode === 'demo') return S.idle < 75
    return S.parts.length > 0 || S.flash > 0.01
  }
  function loop(now) {
    raf = 0
    const dt = last ? Math.min(0.05, (now - last) / 1000) : DT
    last = now
    acc += dt
    let steps = 0
    while (acc >= DT && steps < 8) { step(DT); acc -= DT; steps++ }
    if (acc > DT) acc = 0
    draw()
    if (scoreDirty) { scoreDirty = false; paintHud(); el.scV.classList.remove('bump'); void el.scV.offsetWidth; el.scV.classList.add('bump') }
    if (now - fxAt > 120 && S.mode !== 'demo') { fxAt = now; paintFx() }
    if (wantsLoop()) raf = requestAnimationFrame(loop)
  }
  function kick() { if (!raf && wantsLoop()) { last = 0; acc = 0; raf = requestAnimationFrame(loop) } }
  function stopLoop() { if (raf) cancelAnimationFrame(raf); raf = 0 }
  // ── Input: slide anywhere on the stage, tap to launch ─────────────────────
  let touch = null
  const worldX = (clientX) => { const r = el.stage.getBoundingClientRect(); return (clientX - r.left) / k }
  el.stage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button, .layer, .veil, .toast.err, .dock')) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    S.idle = 0
    if (S.mode === 'demo') { startGame(true); return }
    if (S.mode !== 'play' && S.mode !== 'clear') return
    touch = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: performance.now(), moved: 0, px0: S.ptx }
    try { el.stage.setPointerCapture(e.pointerId) } catch {}
    // Relative drag: the paddle follows the finger's movement, so the thumb never has to cover it.
  })
  el.stage.addEventListener('pointermove', (e) => {
    if (!touch && e.pointerType === 'mouse' && S.mode === 'play') { S.ptx = worldX(e.clientX); return }
    if (!touch || e.pointerId !== touch.id) return
    const dx = (e.clientX - touch.x0) / k
    touch.moved = Math.max(touch.moved, Math.abs(e.clientX - touch.x0) + Math.abs(e.clientY - touch.y0))
    S.ptx = touch.px0 + dx * 1.15
  })
  const endTouch = (e) => {
    if (!touch || e.pointerId !== touch.id) return
    const quick = touch.moved < 10 && performance.now() - touch.t0 < 400
    touch = null
    if (quick && S.mode === 'play') S.balls.forEach(launch)
  }
  el.stage.addEventListener('pointerup', endTouch)
  el.stage.addEventListener('pointercancel', (e) => { if (touch && e.pointerId === touch.id) touch = null })
  app.querySelector('.hud').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return
    const a = b.dataset.act
    if (a === 'sound') { muted = !muted; try { ctx.setState({ ...(ctx.state || {}), muted }) } catch {}; paintSound(); if (!muted && S.mode !== 'demo') sfx.paddle() }
    else if (a === 'stats') openStats(false)
    else if (a === 'pause') pauseGame()
  })
  const onKey = (e) => {
    if (e.target?.closest?.('input,textarea')) return
    const down = e.type === 'keydown'
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'a' || e.key === 'd') {
      keys[e.key === 'ArrowLeft' || e.key === 'a' ? 'l' : 'r'] = down; e.preventDefault()
      return
    }
    if (!down) return
    if (e.code === 'Space') {
      e.preventDefault()
      if (sheet) return
      if (veil) resumeGame()
      else if (S.mode === 'demo') startGame(true)
      else if (S.mode === 'play') { if (S.balls.some((b) => b.stuck)) S.balls.forEach(launch); else pauseGame() }
    } else if (e.key === 'Escape' || e.key === 'p') { if (sheet) closeSheet(); else if (S.mode === 'play') pauseGame(); else if (veil) resumeGame() }
  }
  window.addEventListener('keydown', onKey); window.addEventListener('keyup', onKey)
  const onVis = () => { if (document.hidden) { pauseGame(); stopLoop() } else { S.idle = 0; kick() } }
  document.addEventListener('visibilitychange', onVis)
  // ── Host lifecycle ────────────────────────────────────────────────────────
  const offTheme = ctx.onThemeChange?.(() => applyTheme())
  const offPause = ctx.onPause?.(() => {
    pauseGame(); stopLoop()
    try { ac?.suspend?.() } catch {}
    if (dirty) persist()
  })
  const offResume = ctx.onResume?.(() => { S.idle = 0; resize(); kick() })
  let ro = null
  try { ro = new ResizeObserver(() => resize()); ro.observe(el.stage) } catch { window.addEventListener('resize', resize) }
  ctx.onCleanup(() => {
    alive = false
    if (S.mode === 'play') saveRun()
    stopLoop(); clearTimers()
    window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onKey)
    window.removeEventListener('resize', resize)
    document.removeEventListener('visibilitychange', onVis)
    try { ro?.disconnect() } catch {}
    try { offTheme?.(); offPause?.(); offResume?.() } catch {}
    try { ac?.close?.() } catch {}
  })
  // ── Start: the attract demo plays right away, scores load behind it ───────
  applyTheme()
  resize()
  setupLevel(0)
  S.mode = 'demo'; setMode('demo')
  paintStart()
  // pre-roll the demo so the first frame already shows bricks breaking
  S.balls.forEach(launch)
  for (let i = 0; i < 900; i++) step(DT)
  S.idle = 0
  draw(); kick()
  load()
  loadBoard()
}
