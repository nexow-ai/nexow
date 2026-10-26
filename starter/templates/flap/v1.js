// nexow:mobile-ready
// Flap — tap to fly a little amber bird between mint columns. Canvas game with a sky that
// turns from day to golden hour to night as you score, parallax hills, feather puffs,
// medals (10 / 25 / 50 / 100), synthesised sounds with a mute toggle, pause on leave.
// A demo flight plays behind the title until you tap. Storage (ctx.store): 'best',
// 'stats' (flights, pipes, medals), 'runs' (last 40 scores). ctx.state: { muted }.
// Leaderboard via ctx.usage only when the widget is published.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'flp'
  root.innerHTML = ''

  const NUM = new Intl.NumberFormat('en-US')
  const n = (v) => NUM.format(Math.round(v || 0))
  const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const svg = (inner, size = 20, sw = 2.2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    crown: '<path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z"/>',
    stats: '<path d="M5 20V11M12 20V5M19 20v-6"/>',
    pause: '<path d="M8 5v14M16 5v14"/>',
    play: '<path d="M7 5l12 7-12 7z" fill="currentColor"/>',
    snd: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>',
    mute: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9l5 6M22 9l-5 6"/>',
    tap: '<path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V11"/><path d="M12 10.5V9.5a1.5 1.5 0 0 1 3 0v2a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-.6a6 6 0 0 1-4.7-2.3L4 15.3a1.5 1.5 0 0 1 2.3-1.9L9 16"/>',
    again: '<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z" fill="currentColor" stroke="none"/>'
  }
  const MEDALS = [
    { id: 'plat', name: 'Platinum', at: 100, c: 'linear-gradient(140deg,#f5f7ff,#b9c6e8 45%,#7f8fc0)', f: '#2d3a66' },
    { id: 'gold', name: 'Gold', at: 50, c: 'linear-gradient(140deg,#fff1a8,#ffc533 45%,#d98a00)', f: '#5a3600' },
    { id: 'silver', name: 'Silver', at: 25, c: 'linear-gradient(140deg,#ffffff,#d5dae3 45%,#9aa3b2)', f: '#3b4250' },
    { id: 'bronze', name: 'Bronze', at: 10, c: 'linear-gradient(140deg,#ffd9b0,#e3934f 45%,#a85a22)', f: '#4a2408' }
  ]
  const medalFor = (s) => MEDALS.find((m) => s >= m.at) || null
  const nextMedal = (s) => [...MEDALS].reverse().find((m) => s < m.at) || null

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.flp{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important}
#root.flp *{overflow-wrap:normal}
#root.flp canvas,#root.flp svg{max-width:none!important;max-height:none!important}
#flp-app{--a1:#ffc23a;--a2:#ff8a1f;--ink:#3a2200;--mint:#2fd39a;position:relative;height:100%;width:100%;overflow:hidden;overflow:clip;color:var(--tx);background:#7cc9ee;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none}
#flp-app.dark{background:#0d1440}
#flp-app.light{--card:rgba(255,255,255,.9);--cardS:var(--tbg);--line:rgba(255,255,255,.7);--shadow:0 1px 2px rgba(20,60,90,.08),0 14px 34px -12px rgba(20,60,90,.35);--soft:rgba(16,42,67,.07);--mtx:#16324a}
#flp-app.dark{--card:rgba(20,24,52,.82);--cardS:color-mix(in srgb,var(--tbg) 88%,#3b4a9a);--line:rgba(255,255,255,.1);--shadow:0 14px 34px -14px rgba(0,0,0,.6);--soft:rgba(255,255,255,.08);--mtx:#eef0ff}
#flp-app .mut{opacity:.62}
#flp-app canvas.world{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none}
#flp-app button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .25s}
#flp-app button:active{transform:scale(.94)}
#flp-app .hud{position:absolute;left:0;right:0;top:0;display:flex;align-items:center;gap:8px;padding:max(12px,env(safe-area-inset-top)) 16px 0;pointer-events:none;z-index:5}
#flp-app .hud>*{pointer-events:auto}
#flp-app .pill{display:inline-flex;align-items:center;gap:6px;height:40px;padding:0 14px 0 10px;border-radius:999px;background:var(--card);color:var(--mtx);border:1px solid var(--line);box-shadow:var(--shadow);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);font-weight:800;font-size:15px;white-space:nowrap;transition:opacity .3s,transform .3s}
#flp-app .pill svg{color:#f5a300}
#flp-app .pill small{font-size:11px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;opacity:.55}
#flp-app .sp{flex:1}
#root.flp #flp-app .ib{width:44px;height:44px;min-width:0;min-height:0;border-radius:50%;display:grid;place-items:center;background:var(--card);color:var(--mtx);border:1px solid var(--line);box-shadow:var(--shadow);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);font-size:15px}
#flp-app .hide{opacity:0!important;pointer-events:none!important;transform:scale(.9)}
#flp-app .gone{display:none!important}
#flp-app .score{position:absolute;left:0;right:0;top:calc(max(12px,env(safe-area-inset-top)) + 54px);text-align:center;font-size:76px;font-weight:850;font-variant-numeric:normal;letter-spacing:-.04em;line-height:1;color:#fff;pointer-events:none;z-index:4;
  filter:drop-shadow(3px 0 0 #3a2200) drop-shadow(-3px 0 0 #3a2200) drop-shadow(0 3px 0 #3a2200) drop-shadow(0 -3px 0 #3a2200) drop-shadow(0 5px 0 #3a2200);transition:opacity .3s}
#flp-app .score.bump{animation:flp-bump .26s cubic-bezier(.2,.9,.3,1.4)}
#flp-app .toast{position:absolute;left:50%;top:calc(max(12px,env(safe-area-inset-top)) + 146px);transform:translateX(-50%);padding:7px 14px;border-radius:999px;background:rgba(16,28,58,.58);color:#fff;font-weight:750;font-size:14px;white-space:nowrap;pointer-events:none;z-index:6;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);animation:flp-toast 2.2s ease both}
#flp-app .toast.err{pointer-events:auto;left:16px;right:16px;transform:none;top:calc(max(12px,env(safe-area-inset-top)) + 56px);display:flex;align-items:center;justify-content:space-between;gap:10px;white-space:normal;border-radius:18px;background:rgba(160,32,36,.9);animation:flp-in .35s ease both;padding:6px 6px 6px 14px}
#root.flp #flp-app .toast.err button{min-height:34px;min-width:0;padding:0 12px;border-radius:999px;background:rgba(255,255,255,.22);font-size:14px;font-weight:800}
#flp-app .title{position:absolute;left:16px;right:16px;top:14%;display:flex;flex-direction:column;align-items:center;pointer-events:none;z-index:3;transition:opacity .35s,transform .35s}
#flp-app .logo{font-size:84px;font-weight:950;letter-spacing:-.05em;line-height:.9;color:#fff;
  filter:drop-shadow(3px 0 0 #3a2200) drop-shadow(-3px 0 0 #3a2200) drop-shadow(0 3px 0 #3a2200) drop-shadow(0 -3px 0 #3a2200) drop-shadow(0 6px 0 #3a2200) drop-shadow(0 14px 18px rgba(58,34,0,.3));background:linear-gradient(180deg,#fff6c7 0%,#ffd04a 38%,#ff9a1f 100%);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;padding:0 8px 8px}
#flp-app .chip{margin-top:10px;display:inline-flex;align-items:center;gap:7px;padding:6px 12px;border-radius:999px;background:rgba(10,20,44,.4);color:#fff;font-size:12.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px)}
#flp-app .chip .cue2{display:none;margin-left:-2px}
#flp-app .chip i{width:7px;height:7px;border-radius:50%;background:#ff5a4f;box-shadow:0 0 0 3px rgba(255,90,79,.3);animation:flp-blink 1.4s ease infinite}
#flp-app .tapcue{margin-top:22px;display:flex;flex-direction:column;align-items:center;gap:8px;color:#fff;font-weight:800;font-size:18px}
#flp-app .tapcue span{padding:8px 16px;border-radius:999px;background:rgba(16,28,58,.5);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);white-space:nowrap}
#flp-app .tapcue svg{width:40px;height:40px;animation:flp-tap 1.2s ease-in-out infinite;filter:drop-shadow(0 3px 6px rgba(0,0,0,.25))}
#flp-app .title.out{opacity:0;transform:translateY(-14px)}
#flp-app .dock{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:5;border-radius:24px;background:var(--card);color:var(--mtx);border:1px solid var(--line);box-shadow:var(--shadow);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);padding:12px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;transition:opacity .35s,transform .35s cubic-bezier(.2,.9,.25,1)}
#flp-app .dock.out{opacity:0;transform:translateY(24px);pointer-events:none}
#flp-app .kpi{border-radius:16px;background:var(--soft);padding:9px 10px;min-width:0}
#flp-app .kpi span{display:block;font-size:11px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;opacity:.55;white-space:nowrap}
#flp-app .kpi b{display:flex;align-items:center;gap:6px;font-size:22px;font-weight:900;letter-spacing:-.03em;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#flp-app .kpi b em{font-style:normal;font-size:14px;font-weight:800;opacity:.8}
#flp-app .md{display:inline-grid;place-items:center;width:22px;height:22px;flex:0 0 22px;border-radius:50%;box-shadow:inset 0 -2px 0 rgba(0,0,0,.18),0 2px 5px rgba(0,0,0,.18)}
#flp-app .md svg{width:60%;height:60%}
#flp-app .md.lg{width:84px;height:84px;flex:0 0 84px;box-shadow:inset 0 -5px 0 rgba(0,0,0,.16),inset 0 3px 0 rgba(255,255,255,.55),0 10px 26px -8px rgba(0,0,0,.45)}
#flp-app .md.none{background:var(--soft);box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--mtx) 14%,transparent);color:color-mix(in srgb,var(--mtx) 35%,transparent)}
#flp-app .sk{display:inline-block;height:20px;width:56px;border-radius:8px;background:linear-gradient(90deg,var(--soft),color-mix(in srgb,var(--mtx) 14%,transparent),var(--soft));background-size:200% 100%;animation:flp-sh 1.2s linear infinite}
#flp-app .veil{position:absolute;inset:0;z-index:8;display:grid;place-items:center;background:rgba(8,14,40,.38);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);animation:flp-fade .25s ease both}
#flp-app .pcard{width:min(320px,calc(100% - 32px));border-radius:26px;background:var(--cardS);color:var(--mtx);border:1px solid var(--line);box-shadow:var(--shadow);padding:22px 18px 18px;text-align:center;animation:flp-in .3s cubic-bezier(.2,.9,.3,1.2) both}
#flp-app .pcard h3{margin:0 0 4px;font-size:24px;font-weight:900;letter-spacing:-.02em}
#flp-app .pcard p{margin:0 0 16px;font-size:15px}
#root.flp #flp-app .btn{display:flex;width:100%;align-items:center;justify-content:center;gap:8px;min-height:52px;min-width:0;padding:0 20px;border-radius:18px;font-size:17px;font-weight:850;white-space:nowrap}
#flp-app .btn.pri{color:var(--ink);background:linear-gradient(180deg,#ffd15a,#ff9d24);box-shadow:inset 0 -4px 0 rgba(160,70,0,.35),inset 0 2px 0 rgba(255,255,255,.55),0 12px 24px -12px rgba(255,138,31,.9)}
#flp-app .btn.pri:active{box-shadow:inset 0 -1px 0 rgba(160,70,0,.35),0 6px 14px -8px rgba(255,138,31,.9)}
#flp-app .btn.sec{background:var(--soft)}
#flp-app .acts{display:flex;flex-direction:column;gap:8px;margin-top:4px}
#flp-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#flp-app .scrim{position:absolute;inset:0;background:rgba(6,12,34,.36);opacity:0;transition:opacity .3s}
#root.flp #flp-app .sheet{max-width:none!important;max-height:90%!important;width:100%!important}
#flp-app .sheet{position:relative;overflow:auto;overscroll-behavior:contain;background:var(--cardS);color:var(--mtx);border-radius:28px 28px 0 0;border-top:1px solid var(--line);box-shadow:0 -12px 40px rgba(0,0,0,.25);transform:translateY(105%);transition:transform .36s cubic-bezier(.2,.9,.25,1);padding:0 16px max(20px,env(safe-area-inset-bottom))}
#flp-app .layer.open .scrim{opacity:1}
#flp-app .layer.open .sheet{transform:translateY(0)}
#flp-app .sheet.drag{transition:none}
#flp-app .grab{display:flex;justify-content:center;padding:9px 0 8px;touch-action:none;position:sticky;top:0;background:inherit;z-index:2}
#flp-app .grab span{width:40px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--mtx) 22%,transparent)}
#flp-app .ov{display:flex;align-items:center;gap:16px;padding:6px 2px 14px}
#flp-app .ov .md.lg{animation:flp-medal .6s .1s cubic-bezier(.2,.9,.3,1.5) both}
#flp-app .ov .num{flex:1;min-width:0}
#flp-app .ov .num span{font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;opacity:.55}
#flp-app .ov .num b{display:block;font-size:56px;font-weight:950;letter-spacing:-.05em;line-height:1;margin:2px 0 4px}
#flp-app .ov .num div{font-size:14.5px;font-weight:650}
#flp-app .badge{display:inline-block;padding:4px 10px;border-radius:999px;font-size:12.5px;font-weight:900;letter-spacing:.04em;text-transform:uppercase;color:var(--ink);background:linear-gradient(135deg,#ffe066,#ff9d24);animation:flp-in .4s .3s ease both}
#flp-app .card{border-radius:20px;background:var(--soft);padding:12px 12px 10px;margin-bottom:12px}
#flp-app .card h4{margin:0 0 8px;font-size:12px;font-weight:850;letter-spacing:.08em;text-transform:uppercase;opacity:.6;display:flex;justify-content:space-between}
#flp-app .card h4 em{font-style:normal;letter-spacing:0;text-transform:none;font-weight:700}
#flp-app .bars{display:block;width:100%;height:64px}
#flp-app .bars.tall{height:96px}
#flp-app .prog{height:10px;border-radius:5px;background:color-mix(in srgb,var(--mtx) 10%,transparent);overflow:hidden;margin-top:8px}
#flp-app .prog i{display:block;height:100%;border-radius:5px;background:linear-gradient(90deg,#ffd15a,#ff8a1f);transform-origin:left;animation:flp-grow .8s .2s cubic-bezier(.2,.9,.3,1) both}
#flp-app .grid4{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:12px}
#flp-app .grid4 .kpi{background:var(--soft);animation:flp-in .4s ease both;animation-delay:calc(var(--i) * 45ms)}
#flp-app .mrow{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
#flp-app .mrow div{display:flex;flex-direction:column;align-items:center;gap:3px;font-size:13px;font-weight:750;padding:4px 0;min-width:0}
#flp-app .mrow .md{width:38px;height:38px;flex:0 0 38px}
#flp-app .mrow b{font-size:16px;font-weight:900}
#flp-app .mrow span,#flp-app .mrow small{white-space:nowrap;line-height:1.1}
#flp-app .mrow small{font-size:11px;font-weight:700}
#flp-app .mrow .off .md{filter:grayscale(1);opacity:.35}
#flp-app .sh{display:flex;align-items:center;justify-content:space-between;margin:4px 2px 12px}
#flp-app .sh h3{margin:0;font-size:22px;font-weight:900;letter-spacing:-.02em}
#flp-app .lr{display:flex;align-items:center;gap:10px;min-height:44px;padding:4px 6px;border-radius:12px}
#flp-app .lr.me{background:color-mix(in srgb,var(--a1) 22%,transparent)}
#flp-app.dark .lr.me{background:rgba(255,194,58,.13);box-shadow:inset 0 0 0 1px rgba(255,194,58,.32)}
#flp-app .rk{width:24px;flex:0 0 24px;text-align:center;font-weight:900;font-size:14px;opacity:.7}
#flp-app .nm{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:700;font-size:15px}
#flp-app .pts{font-weight:900}
#root.flp #flp-app .lnk{display:block;margin:6px auto 0;min-height:44px;min-width:0;padding:0 14px;font-size:14px;font-weight:750;opacity:.65}
#flp-app .confirm{display:flex;gap:8px;margin-top:6px}
#flp-app .confirm .btn{flex:1}
#flp-app .btn.danger{color:#fff;background:#e5484d}
@keyframes flp-bump{0%{transform:scale(1)}40%{transform:scale(1.18)}100%{transform:scale(1)}}
@keyframes flp-toast{0%{opacity:0;transform:translate(-50%,8px)}12%,80%{opacity:1;transform:translate(-50%,0)}100%{opacity:0;transform:translate(-50%,-6px)}}
@keyframes flp-in{from{opacity:0;transform:translateY(10px) scale(.98)}to{opacity:1;transform:none}}
@keyframes flp-fade{from{opacity:0}to{opacity:1}}
@keyframes flp-tap{0%,100%{transform:translateY(0) scale(1)}45%{transform:translateY(6px) scale(.9)}}
@keyframes flp-blink{0%,100%{opacity:1}50%{opacity:.35}}
@keyframes flp-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes flp-medal{from{transform:scale(.2) rotate(-40deg);opacity:0}to{transform:none;opacity:1}}
@keyframes flp-grow{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@media (max-height:520px){#flp-app .title{top:14%}#flp-app .tapcue{display:none}#flp-app .chip .cue2{display:inline}#flp-app .logo{font-size:56px;filter:drop-shadow(2px 0 0 #3a2200) drop-shadow(-2px 0 0 #3a2200) drop-shadow(0 2px 0 #3a2200) drop-shadow(0 -2px 0 #3a2200) drop-shadow(0 4px 0 #3a2200)}#flp-app .tapcue{margin-top:10px;font-size:16px}#flp-app .tapcue svg{width:30px;height:30px}#flp-app .chip{margin-top:6px}#flp-app .score{font-size:54px;top:calc(max(12px,env(safe-area-inset-top)) + 44px)}#flp-app .dock{bottom:12px;padding:8px;border-radius:20px}#flp-app .kpi{padding:6px 9px}#flp-app .kpi b{font-size:18px}}
@media (max-height:360px){#flp-app .title{top:22%}}
@media (prefers-reduced-motion:reduce){#flp-app *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'flp-app'
  root.append(style, app)
  app.innerHTML = `
    <canvas class="world" data-r="cv" aria-label="Flap game. Tap anywhere or press space to flap."></canvas>
    <div class="hud">
      <div class="pill" data-r="bestPill">${svg(IC.crown, 18)}<small>Best</small><span data-r="bestV"><i class="sk" style="width:28px;height:16px"></i></span></div>
      <div class="sp"></div>
      <button class="ib" data-act="sound" aria-label="Sound">${svg(IC.snd, 20)}</button>
      <button class="ib" data-act="stats" aria-label="Your stats">${svg(IC.stats, 20, 2.6)}</button>
      <button class="ib gone" data-act="pause" aria-label="Pause">${svg(IC.pause, 20, 2.8)}</button>
    </div>
    <div class="score hide" data-r="score" aria-live="polite">0</div>
    <div class="title" data-r="title">
      <div class="logo">Flap</div>
      <div class="chip"><i></i>Demo flight<span class="cue2">· Tap to fly</span></div>
      <div class="tapcue">${svg(IC.tap, 40, 1.8)}<span>Tap anywhere to fly</span></div>
    </div>
    <div class="dock" data-r="dock">
      <div class="kpi"><span>Best</span><b data-r="dBest"><i class="sk"></i></b></div>
      <div class="kpi"><span>Flights</span><b data-r="dGames"><i class="sk"></i></b></div>
      <div class="kpi"><span>Top medal</span><b data-r="dMedal"><i class="sk"></i></b></div>
    </div>`
  const el = {}
  app.querySelectorAll('[data-r]').forEach((x) => { el[x.dataset.r] = x })
  const btn = (a) => app.querySelector(`[data-act=${a}]`)
  const g = el.cv.getContext('2d')

  // ── Lifecycle bookkeeping ─────────────────────────────────────────────────
  let alive = true
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const clearTimers = () => { timers.forEach(clearTimeout); timers.clear() }

  // ── Theme & palettes ──────────────────────────────────────────────────────
  const hex = (h) => { const v = parseInt(h.slice(1), 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255] }
  const P = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' && v[0] === '#' ? hex(v) : v]))
  const LIGHT = [
    P({ name: 'Clear skies', top: '#4fb9ee', bot: '#c8f0ff', glow: '#fff6c8', orb: '#fff3a6', far: '#9fd6ea', near: '#6fca9c', nearHi: '#8ddcb0', pipe: '#33d39a', pipeHi: '#8af0c6', pipeLo: '#159a68', ground: '#f3dca2', groundLo: '#e2c27f', grass: '#58c95b', grassLo: '#3fae47', cloud: '#ffffff', cloudA: 0.92, stars: 0, moon: 0 }),
    P({ name: 'Golden hour', top: '#6f63d8', bot: '#ffb58a', glow: '#ffd7a0', orb: '#ffcf6e', far: '#c391c4', near: '#8c6fae', nearHi: '#a688c2', pipe: '#2fc9a3', pipeHi: '#8debd2', pipeLo: '#16876f', ground: '#f0c191', groundLo: '#d9a06b', grass: '#56b57e', grassLo: '#3f9665', cloud: '#ffd9c9', cloudA: 0.8, stars: 0.25, moon: 0 }),
    P({ name: 'Starlight', top: '#0b1340', bot: '#2c3c80', glow: '#9fb0ff', orb: '#f3f1ff', far: '#25306c', near: '#1a2558', nearHi: '#24316c', pipe: '#22c4a6', pipeHi: '#72e8d2', pipeLo: '#0e7a69', ground: '#3b3558', groundLo: '#2c2745', grass: '#2b8f74', grassLo: '#1f735d', cloud: '#b8c3ff', cloudA: 0.16, stars: 1, moon: 1 }),
    P({ name: 'First light', top: '#7aa9ff', bot: '#ffd3df', glow: '#ffe6ef', orb: '#fff0c4', far: '#c7b6e2', near: '#8ccfab', nearHi: '#a5dcbe', pipe: '#36d0a0', pipeHi: '#93efcf', pipeLo: '#18966d', ground: '#f4d8b0', groundLo: '#e2bf8e', grass: '#5ec46a', grassLo: '#45a853', cloud: '#ffffff', cloudA: 0.85, stars: 0.12, moon: 0 })
  ]
  const DARK = [
    P({ name: 'Midnight', top: '#070b26', bot: '#1d2a66', glow: '#8fa2ff', orb: '#eef0ff', far: '#1b2560', near: '#131c49', nearHi: '#1c275c', pipe: '#22c4a6', pipeHi: '#6ee6cf', pipeLo: '#0d6f60', ground: '#2c2848', groundLo: '#211d38', grass: '#258a70', grassLo: '#1b6d58', cloud: '#a8b4ff', cloudA: 0.12, stars: 1, moon: 1 }),
    P({ name: 'Aurora', top: '#04161c', bot: '#0d4f53', glow: '#5cf2c4', orb: '#e6fff6', far: '#0d3a40', near: '#0a2b31', nearHi: '#103a40', pipe: '#3ad8b0', pipeHi: '#9af7dc', pipeLo: '#117a63', ground: '#20323a', groundLo: '#16252b', grass: '#2a9a7a', grassLo: '#1d7a60', cloud: '#7af7d0', cloudA: 0.12, stars: 0.85, moon: 1 }),
    P({ name: 'Nebula', top: '#12082c', bot: '#47206e', glow: '#ff8fe1', orb: '#ffe9fb', far: '#341a5a', near: '#271446', nearHi: '#331b58', pipe: '#2fd0b0', pipeHi: '#8ff2db', pipeLo: '#137566', ground: '#33244c', groundLo: '#251a39', grass: '#2b8f78', grassLo: '#1f725f', cloud: '#e3a8ff', cloudA: 0.12, stars: 1, moon: 1 }),
    P({ name: 'Deep blue', top: '#03142e', bot: '#103f74', glow: '#7fc8ff', orb: '#eaf6ff', far: '#0e305a', near: '#0a2445', nearHi: '#103058', pipe: '#28caa8', pipeHi: '#7aead2', pipeLo: '#0e735f', ground: '#22304a', groundLo: '#172238', grass: '#268e74', grassLo: '#1b705b', cloud: '#9fd0ff', cloudA: 0.12, stars: 0.9, moon: 1 })
  ]
  let dark = !!ctx.theme?.dark
  function applyTheme() {
    const c = ctx.theme?.colors || {}
    dark = !!ctx.theme?.dark
    app.classList.toggle('dark', dark); app.classList.toggle('light', !dark)
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
    draw()
  }
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
  const rgb = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`
  function palAt(pos) {
    const set = dark ? DARK : LIGHT
    const L = set.length
    const i = ((Math.floor(pos) % L) + L) % L, j = (i + 1) % L, t = pos - Math.floor(pos)
    const a = set[i], b = set[j], out = {}
    for (const k in a) out[k] = Array.isArray(a[k]) ? mix(a[k], b[k], t) : typeof a[k] === 'number' ? a[k] + (b[k] - a[k]) * t : a[k]
    return out
  }

  // ── World (game units: the world is 640 units tall whatever the screen) ───
  const WH = 640, GROUND = 72, GY = WH - GROUND
  const R = 14, HIT = 11.5, PW = 66, LIP = 24, LIPX = 5
  const GRAV = 1500, FLAP = -430, MAXF = 720
  let W = 390, H = 844, dpr = 1, u = 1, WW = 300, demoLo = 0
  const S = {
    mode: 'demo', // demo | play | dying | over | paused
    by: 300, vy: 0, rot: 0, wing: 0, bx: 100,
    pipes: [], score: 0, speed: 150, dist: 0, nextAt: 0, lastGap: 300,
    far: 0, near: 0, ground: 0, clouds: [], stars: [], parts: [],
    pal: 0, palTarget: 0, flash: 0, shake: 0, t: 0, idle: 0, lastPhase: 0, hover: 0
  }
  const rand = (a, b) => a + Math.random() * (b - a)
  function seedSky() {
    S.clouds = Array.from({ length: 6 }, (_, i) => ({ x: i * 120 + rand(0, 80), y: rand(60, 260), s: rand(0.7, 1.35), v: rand(0.18, 0.3) }))
    S.stars = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random() * 0.62, r: rand(0.6, 1.8), p: rand(0, 6.28) }))
  }
  seedSky()
  const gapFor = (s) => Math.max(132, 172 - s * 0.9)
  const speedFor = (s) => Math.min(196, 150 + s * 1.15)
  function resetWorld(mode) {
    S.mode = mode
    S.bx = Math.max(78, Math.min(WW * 0.3, 160))
    S.by = WH * 0.44; S.vy = 0; S.rot = 0
    S.pipes = []; S.score = 0; S.speed = 150; S.dist = 0
    S.nextAt = mode === 'demo' ? WW * 0.55 : WW + 40
    S.lastGap = WH * 0.44; S.flash = 0; S.shake = 0; S.lastPhase = 0; S.hover = 0
  }
  function spawnPipe() {
    const gap = S.mode === 'demo' ? 178 : gapFor(S.score)
    const hi = GY - 64 - gap / 2, v = S.lastGap + rand(-150, 150)
    // the demo keeps its gaps below the title block so the bird never flies behind the logo
    const y = S.mode === 'demo' ? Math.min(hi, Math.max(86 + gap / 2, WH * 0.56, demoLo, v)) : Math.max(86 + gap / 2, Math.min(hi, v))
    S.lastGap = y
    S.pipes.push({ x: WW + 10, y, gap, passed: false })
  }

  // ── Canvas sizing ─────────────────────────────────────────────────────────
  function resize() {
    const r = app.getBoundingClientRect()
    W = Math.max(200, r.width || 390); H = Math.max(200, r.height || 844)
    dpr = Math.min(2, window.devicePixelRatio || 1)
    el.cv.width = Math.round(W * dpr); el.cv.height = Math.round(H * dpr)
    u = H / WH; WW = W / u
    S.bx = Math.max(78, Math.min(WW * 0.3, 160))
    demoLo = (el.title.offsetTop + el.title.offsetHeight) / u + 75
    draw()
  }

  // ── Single rAF loop with a fixed 120 Hz physics step ──────────────────────
  let raf = 0, last = 0, acc = 0
  const DT = 1 / 120
  function wantsLoop() {
    if (!alive || ctx.paused || document.hidden) return false
    if (S.mode === 'play' || S.mode === 'dying') return true
    if (S.mode === 'demo') return S.idle < 60
    return S.parts.length > 0 || S.flash > 0.01
  }
  function loop(now) {
    raf = 0
    const dt = last ? Math.min(0.05, (now - last) / 1000) : DT
    last = now
    acc += dt
    let steps = 0
    while (acc >= DT && steps < 8) { step(DT); acc -= DT; steps++ }
    draw()
    if (wantsLoop()) raf = requestAnimationFrame(loop)
  }
  function kick() { if (!raf && wantsLoop()) { last = 0; acc = 0; raf = requestAnimationFrame(loop) } }
  function stopLoop() { if (raf) cancelAnimationFrame(raf); raf = 0 }

  function flapNow() {
    S.vy = FLAP; S.wing = 0
    for (let i = 0; i < 3; i++) S.parts.push({ k: 'puff', x: S.bx - 10, y: S.by + 6, vx: rand(-90, -40), vy: rand(-20, 60), life: 0.45, t: 0, r: rand(2.5, 4.5) })
  }
  function autopilot() {
    const nx = S.pipes.find((p) => p.x + PW > S.bx - R)
    const target = nx ? nx.y + 16 : WH * (S.mode === 'demo' ? 0.6 : 0.44)
    if (S.by > target && S.vy > -40) flapNow()
  }
  function step(dt) {
    S.t += dt
    S.pal += (S.palTarget - S.pal) * Math.min(1, dt * 0.9)
    if (S.mode === 'demo') { S.idle += dt; S.palTarget = Math.floor(S.t / 11) }
    const moving = S.mode === 'demo' || S.mode === 'play'
    // parallax
    if (moving) {
      const v = S.speed * dt
      S.far += v * 0.12; S.near += v * 0.38; S.ground += v; S.dist += v
      for (const c of S.clouds) { c.x -= v * c.v; if (c.x < -120) { c.x = WW + rand(20, 120); c.y = rand(60, 260); c.s = rand(0.7, 1.35) } }
      for (const p of S.pipes) p.x -= v
      while (S.pipes.length && S.pipes[0].x < -PW - 20) S.pipes.shift()
      S.nextAt -= v
      if (S.nextAt <= 0) { spawnPipe(); S.nextAt += 212 }
    }
    // bird
    if (S.mode === 'demo' || S.mode === 'play' || S.mode === 'dying') {
      if (S.mode === 'demo' || (S.mode === 'play' && window.__flapAutopilot === true)) autopilot()
      if (S.mode === 'play' && S.hover > 0) { S.hover -= dt; S.vy = Math.min(S.vy, 0) }
      S.vy = Math.min(MAXF, S.vy + GRAV * dt)
      S.by += S.vy * dt
      if (S.by < R) { S.by = R; S.vy = Math.max(0, S.vy) }
      const tr = S.vy < 0 ? -0.42 : Math.min(1.45, -0.42 + (S.vy / 520) * 1.9)
      S.rot += (tr - S.rot) * Math.min(1, dt * (S.vy < 0 ? 18 : 6))
      S.wing += dt * (S.vy < 0 ? 26 : 12)
    }
    if (S.mode === 'play') {
      // scoring
      for (const p of S.pipes) {
        if (!p.passed && p.x + PW / 2 < S.bx) {
          p.passed = true; S.score++
          S.speed = speedFor(S.score)
          onPoint()
        }
      }
      // collisions
      if (S.by + HIT >= GY) { S.by = GY - HIT; crash(true); return }
      for (const p of S.pipes) {
        const top = p.y - p.gap / 2, bot = p.y + p.gap / 2
        if (hitRect(p.x, 0, PW, top - LIP) || hitRect(p.x - LIPX, top - LIP, PW + LIPX * 2, LIP) ||
            hitRect(p.x - LIPX, bot, PW + LIPX * 2, LIP) || hitRect(p.x, bot + LIP, PW, GY - bot - LIP)) { crash(false); break }
      }
    } else if (S.mode === 'demo') {
      if (S.by + R >= GY) { S.by = GY - R; flapNow() }
    } else if (S.mode === 'dying') {
      if (S.by + R >= GY) { S.by = GY - R; S.vy = 0; setMode('over'); S.rot = 1.45; later(showOver, reduced ? 50 : 420) }
    }
    // particles
    for (const q of S.parts) {
      q.t += dt
      q.x += q.vx * dt; q.y += q.vy * dt
      if (q.k === 'conf') { q.vy += 520 * dt; q.vx *= 0.995; q.a += q.va * dt }
      else if (q.k === 'feather') { q.vy += 260 * dt; q.vx *= 0.98; q.a += q.va * dt }
      else q.vx *= 0.96
    }
    S.parts = S.parts.filter((q) => q.t < q.life && q.y < WH + 40)
    S.flash = Math.max(0, S.flash - dt * 3)
    S.shake = Math.max(0, S.shake - dt * 2.4)
  }
  function hitRect(x, y, w, h) {
    if (h <= 0) return false
    const cx = Math.max(x, Math.min(S.bx, x + w)), cy = Math.max(y, Math.min(S.by, y + h))
    const dx = S.bx - cx, dy = S.by - cy
    return dx * dx + dy * dy < HIT * HIT
  }

  // ── Drawing ───────────────────────────────────────────────────────────────
  function hillPath(off, base, amp, f1, f2, ph) {
    g.beginPath(); g.moveTo(0, WH)
    for (let x = 0; x <= WW + 12; x += 12) {
      const wx = x + off
      const y = base - (Math.sin(wx * f1 + ph) * amp + Math.sin(wx * f2 + ph * 2.3) * amp * 0.45)
      g.lineTo(x, y)
    }
    g.lineTo(WW + 12, WH); g.closePath()
  }
  function roundRect(x, y, w, h, r) {
    r = Math.min(r, w / 2, Math.abs(h) / 2)
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath()
  }
  function drawPipe(p, pal) {
    const top = p.y - p.gap / 2, bot = p.y + p.gap / 2
    const body = g.createLinearGradient(p.x, 0, p.x + PW, 0)
    body.addColorStop(0, rgb(pal.pipeLo)); body.addColorStop(0.18, rgb(pal.pipe)); body.addColorStop(0.42, rgb(pal.pipeHi)); body.addColorStop(0.62, rgb(pal.pipe)); body.addColorStop(1, rgb(pal.pipeLo))
    const lip = g.createLinearGradient(p.x - LIPX, 0, p.x + PW + LIPX, 0)
    lip.addColorStop(0, rgb(pal.pipeLo)); lip.addColorStop(0.2, rgb(pal.pipe)); lip.addColorStop(0.42, rgb(pal.pipeHi)); lip.addColorStop(0.65, rgb(pal.pipe)); lip.addColorStop(1, rgb(pal.pipeLo))
    const edge = rgb(mix(pal.pipeLo, [0, 30, 20], 0.35))
    g.lineWidth = 2.2; g.strokeStyle = edge
    // top column
    roundRect(p.x, -20, PW, top - LIP + 24, 6); g.fillStyle = body; g.fill(); g.stroke()
    roundRect(p.x - LIPX, top - LIP, PW + LIPX * 2, LIP, 9); g.fillStyle = lip; g.fill(); g.stroke()
    // bottom column
    roundRect(p.x, bot + LIP - 4, PW, GY - bot - LIP + 10, 6); g.fillStyle = body; g.fill(); g.stroke()
    roundRect(p.x - LIPX, bot, PW + LIPX * 2, LIP, 9); g.fillStyle = lip; g.fill(); g.stroke()
    // rim shine
    g.fillStyle = 'rgba(255,255,255,.28)'
    roundRect(p.x - LIPX + 6, top - LIP + 4, PW * 0.34, 5, 2.5); g.fill()
    roundRect(p.x - LIPX + 6, bot + 4, PW * 0.34, 5, 2.5); g.fill()
  }
  function drawBird() {
    g.save()
    g.translate(S.bx, S.by); g.rotate(S.rot)
    // shadow-ish outline
    g.fillStyle = '#3a2200'
    g.beginPath(); g.ellipse(0, 0, R + 2.2, R + 1.4, 0, 0, Math.PI * 2); g.fill()
    const body = g.createRadialGradient(-5, -6, 2, 0, 0, R + 2)
    body.addColorStop(0, '#fff2a8'); body.addColorStop(0.45, '#ffc93a'); body.addColorStop(1, '#ff9416')
    g.fillStyle = body
    g.beginPath(); g.ellipse(0, 0, R, R - 1, 0, 0, Math.PI * 2); g.fill()
    // belly
    g.fillStyle = 'rgba(255,248,214,.85)'
    g.beginPath(); g.ellipse(2, 6, 8.5, 5.4, -0.15, 0, Math.PI * 2); g.fill()
    // cheek
    g.fillStyle = 'rgba(255,112,112,.55)'
    g.beginPath(); g.ellipse(6.5, 3, 3.2, 2.2, 0, 0, Math.PI * 2); g.fill()
    // beak
    g.fillStyle = '#ff6a2b'; g.strokeStyle = '#3a2200'; g.lineWidth = 1.8; g.lineJoin = 'round'
    g.beginPath(); g.moveTo(10, -3.5); g.quadraticCurveTo(21, -1.5, 20, 1.5); g.quadraticCurveTo(15, 4.5, 10, 3.5); g.closePath(); g.fill(); g.stroke()
    // eye
    g.fillStyle = '#fff'; g.beginPath(); g.ellipse(5.5, -5, 5.2, 5.6, 0, 0, Math.PI * 2); g.fill()
    g.lineWidth = 1.6; g.stroke()
    const dead = S.mode === 'dying' || S.mode === 'over'
    if (dead) {
      g.strokeStyle = '#3a2200'; g.lineWidth = 1.8
      g.beginPath(); g.moveTo(4, -7.3); g.lineTo(8.6, -2.7); g.moveTo(8.6, -7.3); g.lineTo(4, -2.7); g.stroke()
    } else {
      g.fillStyle = '#22160a'; g.beginPath(); g.arc(7, -4.6, 2.5, 0, Math.PI * 2); g.fill()
      g.fillStyle = '#fff'; g.beginPath(); g.arc(7.8, -5.6, 0.9, 0, Math.PI * 2); g.fill()
    }
    // wing
    const flapA = dead ? 0.6 : Math.sin(S.wing) * 0.75
    g.save(); g.translate(-4, 1); g.rotate(flapA)
    g.fillStyle = '#ffe17a'; g.strokeStyle = '#3a2200'; g.lineWidth = 1.8
    g.beginPath(); g.ellipse(-3, 0, 8, 5, -0.25, 0, Math.PI * 2); g.fill(); g.stroke()
    g.restore()
    // tuft
    g.strokeStyle = '#ff9416'; g.lineWidth = 2.4; g.lineCap = 'round'
    g.beginPath(); g.moveTo(-1, -R + 1); g.quadraticCurveTo(-3, -R - 6, 2, -R - 7); g.stroke()
    g.restore()
  }
  function draw() {
    if (!g) return
    const pal = palAt(S.pal)
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, W, H)
    const sh = S.shake > 0 && !reduced ? S.shake * 7 : 0
    g.setTransform(dpr * u, 0, 0, dpr * u, sh ? rand(-sh, sh) * dpr : 0, sh ? rand(-sh, sh) * dpr : 0)
    // sky
    const sky = g.createLinearGradient(0, 0, 0, GY)
    sky.addColorStop(0, rgb(pal.top)); sky.addColorStop(1, rgb(pal.bot))
    g.fillStyle = sky; g.fillRect(-20, -20, WW + 40, WH + 40)
    // stars
    if (pal.stars > 0.02) {
      for (const s of S.stars) {
        const a = pal.stars * (0.55 + 0.45 * Math.sin(S.t * 2 + s.p))
        g.fillStyle = `rgba(255,255,255,${a.toFixed(3)})`
        g.beginPath(); g.arc(s.x * WW, s.y * GY, s.r, 0, Math.PI * 2); g.fill()
      }
    }
    // sun / moon with glow
    const ox = WW * 0.76, oy = 128
    const glow = g.createRadialGradient(ox, oy, 4, ox, oy, 150)
    glow.addColorStop(0, rgb(pal.glow, 0.55)); glow.addColorStop(1, rgb(pal.glow, 0))
    g.fillStyle = glow; g.fillRect(ox - 150, oy - 150, 300, 300)
    g.fillStyle = rgb(pal.orb)
    if (pal.moon > 0.5) {
      // crescent: the disc minus an offset disc (clip, so the glow behind stays intact)
      g.save(); g.beginPath(); g.rect(ox - 60, oy - 60, 120, 120); g.arc(ox + 15, oy - 10, 29, 0, Math.PI * 2); g.clip('evenodd')
      g.beginPath(); g.arc(ox, oy, 32, 0, Math.PI * 2); g.fill(); g.restore()
    } else { g.beginPath(); g.arc(ox, oy, 34, 0, Math.PI * 2); g.fill() }
    // clouds
    g.fillStyle = rgb(pal.cloud, pal.cloudA)
    for (const c of S.clouds) {
      const s = c.s
      g.beginPath()
      g.arc(c.x, c.y, 22 * s, 0, Math.PI * 2); g.arc(c.x + 24 * s, c.y - 10 * s, 26 * s, 0, Math.PI * 2)
      g.arc(c.x + 52 * s, c.y, 20 * s, 0, Math.PI * 2); g.rect(c.x, c.y, 52 * s, 20 * s)
      g.fill()
    }
    // hills
    hillPath(S.far, GY - 120, 34, 0.006, 0.017, 1.1); g.fillStyle = rgb(pal.far); g.fill()
    hillPath(S.near, GY - 44, 22, 0.011, 0.029, 2.4)
    const hg = g.createLinearGradient(0, GY - 90, 0, GY)
    hg.addColorStop(0, rgb(pal.nearHi)); hg.addColorStop(1, rgb(pal.near))
    g.fillStyle = hg; g.fill()
    // pipes
    for (const p of S.pipes) drawPipe(p, pal)
    // ground
    g.fillStyle = rgb(pal.ground); g.fillRect(-20, GY, WW + 40, GROUND + 30)
    g.fillStyle = rgb(pal.grass); g.fillRect(-20, GY, WW + 40, 16)
    g.fillStyle = rgb(pal.grassLo)
    const off = S.ground % 28
    g.beginPath()
    for (let x = -off - 28; x < WW + 28; x += 28) { g.moveTo(x, GY + 16); g.lineTo(x + 14, GY); g.lineTo(x + 24, GY); g.lineTo(x + 10, GY + 16) }
    g.fill()
    g.fillStyle = 'rgba(0,0,0,.14)'; g.fillRect(-20, GY + 16, WW + 40, 3)
    g.fillStyle = rgb(pal.groundLo)
    const off2 = S.ground % 46
    for (let x = -off2; x < WW + 46; x += 46) { g.beginPath(); g.ellipse(x, GY + 40, 9, 3.2, 0, 0, Math.PI * 2); g.fill() }
    g.fillStyle = 'rgba(255,255,255,.22)'; g.fillRect(-20, GY - 1.5, WW + 40, 2)
    // particles behind bird
    for (const q of S.parts) {
      const k = 1 - q.t / q.life
      if (q.k === 'puff') { g.fillStyle = `rgba(255,255,255,${(0.75 * k).toFixed(3)})`; g.beginPath(); g.arc(q.x, q.y, q.r * (1.3 - k * 0.3), 0, Math.PI * 2); g.fill() }
      else if (q.k === 'ring') { g.strokeStyle = `rgba(255,255,255,${(0.9 * k).toFixed(3)})`; g.lineWidth = 3 * k + 0.5; g.beginPath(); g.arc(q.x, q.y, 10 + (1 - k) * 34, 0, Math.PI * 2); g.stroke() }
    }
    drawBird()
    for (const q of S.parts) {
      if (q.k !== 'feather' && q.k !== 'conf') continue
      const k = Math.min(1, (q.life - q.t) / 0.4)
      g.save(); g.translate(q.x, q.y); g.rotate(q.a); g.globalAlpha = k
      g.fillStyle = q.c
      if (q.k === 'feather') { g.beginPath(); g.ellipse(0, 0, q.r * 1.8, q.r * 0.7, 0, 0, Math.PI * 2); g.fill() }
      else g.fillRect(-q.r, -q.r * 0.45, q.r * 2, q.r * 0.9)
      g.restore()
    }
    g.globalAlpha = 1
    if (S.flash > 0) { g.fillStyle = `rgba(255,255,255,${(S.flash * 0.7).toFixed(3)})`; g.fillRect(-20, -20, WW + 40, WH + 40) }
  }

  // ── Sound (Web Audio, created on the first tap) ───────────────────────────
  let muted = !!ctx.state?.muted
  let ac = null
  function audio() {
    if (muted) return null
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
    v.gain.setValueAtTime(0.0001, t); v.gain.exponentialRampToValueAtTime(vol, t + 0.012); v.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    o.connect(v).connect(a.destination); o.start(t); o.stop(t + dur + 0.02)
  }
  const sfx = {
    flap: () => tone('triangle', 520, 880, 0.09, 0.08),
    point: (s) => { const b = 660 * Math.pow(2, ((s % 5) * 2) / 12); tone('sine', b, b, 0.12, 0.12); tone('sine', b * 1.5, b * 1.5, 0.16, 0.08, 0.06) },
    hit: () => { tone('square', 180, 50, 0.22, 0.12); tone('sawtooth', 90, 40, 0.3, 0.06, 0.03) },
    best: () => [0, 4, 7, 12].forEach((s, i) => tone('triangle', 523 * Math.pow(2, s / 12), 523 * Math.pow(2, s / 12), 0.22, 0.09, i * 0.09))
  }
  function paintSound() {
    const b = btn('sound')
    b.innerHTML = svg(muted ? IC.mute : IC.snd, 20)
    b.setAttribute('aria-label', muted ? 'Turn sound on' : 'Mute sound')
    b.setAttribute('aria-pressed', String(!muted))
  }
  paintSound()

  // ── Saved data (best, stats, runs) ────────────────────────────────────────
  const blankStats = () => ({ games: 0, pipes: 0, medals: { bronze: 0, silver: 0, gold: 0, plat: 0 }, since: Date.now() })
  let data = { best: { score: 0, at: 0 }, stats: blankStats(), runs: [] }
  let loaded = false, loading = false, dirty = false, failed = false
  const pending = { games: 0, pipes: 0, medals: {}, runs: [], best: null }
  async function load() {
    if (loading) return
    loading = true; hideErr()
    try {
      const [b, s, r] = await Promise.all([ctx.store.get('best'), ctx.store.get('stats'), ctx.store.get('runs')])
      if (!alive) return
      data.best = { score: Math.max(0, Number(b?.score) || 0), at: Number(b?.at) || 0 }
      const st = blankStats()
      if (s && typeof s === 'object') {
        st.games = Number(s.games) || 0; st.pipes = Number(s.pipes) || 0; st.since = Number(s.since) || st.since
        for (const k in st.medals) st.medals[k] = Number(s.medals?.[k]) || 0
      }
      data.stats = st
      data.runs = Array.isArray(r?.items) ? r.items.filter((x) => Number.isFinite(x?.s)).slice(-40) : []
      loaded = true; failed = false
      // fold in anything played while the store was unreachable
      if (pending.games) {
        st.games += pending.games; st.pipes += pending.pipes
        for (const k in pending.medals) st.medals[k] += pending.medals[k]
        data.runs = [...data.runs, ...pending.runs].slice(-40)
        if (pending.best && pending.best.score > data.best.score) data.best = pending.best
        Object.assign(pending, { games: 0, pipes: 0, medals: {}, runs: [], best: null })
        dirty = true; persist()
      }
    } catch (e) {
      failed = true
      if (alive) showErr("Couldn't load your scores.")
    } finally { loading = false; if (alive) paintScores() }
  }
  async function persist() {
    if (!loaded) return
    dirty = false
    const snap = { best: { ...data.best, updatedAt: Date.now() }, stats: { ...data.stats, updatedAt: Date.now() }, runs: { items: data.runs.slice(-40) } }
    try {
      await Promise.all([ctx.store.put('best', snap.best), ctx.store.put('stats', snap.stats), ctx.store.put('runs', snap.runs)])
    } catch { dirty = true; if (alive) showErr("Couldn't save your score.", () => persist()) }
  }
  function recordRun(score) {
    const run = { s: score, at: Date.now() }
    const m = medalFor(score)
    const isBest = score > 0 && score > data.best.score
    data.stats.games++; data.stats.pipes += score
    if (m) data.stats.medals[m.id] = (data.stats.medals[m.id] || 0) + 1
    data.runs = [...data.runs, run].slice(-40)
    if (isBest) data.best = { score, at: run.at }
    if (!loaded) {
      pending.games++; pending.pipes += score; pending.runs.push(run)
      if (m) pending.medals[m.id] = (pending.medals[m.id] || 0) + 1
      if (isBest) pending.best = { ...data.best }
      load()
    } else persist()
    if (isBest) recordUsage()
    return { isBest, medal: m }
  }

  // ── Leaderboard (only when published) ─────────────────────────────────────
  let board = []
  async function loadBoard() {
    try {
      const list = await ctx.usage?.list?.({ limit: 100 })
      if (!alive) return
      board = (Array.isArray(list) ? list : []).map((e) => ({ ...e, score: Number(e?.data?.score) }))
        .filter((e) => Number.isFinite(e.score) && e.score > 0).sort((a, b) => b.score - a.score).slice(0, 10)
    } catch { board = [] }
  }
  async function recordUsage() {
    try { const ok = await ctx.usage?.record?.({ score: data.best.score }); if (ok && alive) loadBoard() } catch {}
  }

  // ── HUD painting ──────────────────────────────────────────────────────────
  const medalHTML = (m, cls = '') => m
    ? `<i class="md ${cls}" style="background:${m.c};color:${m.f}" title="${m.name}">${svg(IC.star, 24)}</i>`
    : `<i class="md none ${cls}">${svg(IC.star, 24)}</i>`
  function topMedal() {
    const ms = data.stats.medals
    return MEDALS.find((m) => ms[m.id] > 0) || null
  }
  function paintScores() {
    if (!loaded && loading) return
    const nn = (v) => (failed && !loaded && !v ? '—' : n(v))
    el.bestV.textContent = nn(data.best.score)
    el.dBest.textContent = nn(data.best.score)
    el.dGames.textContent = nn(data.stats.games)
    const tm = topMedal()
    el.dMedal.innerHTML = tm ? `${medalHTML(tm)}<em>${tm.name}</em>` : `<em class="mut">${failed && !loaded ? '—' : 'None yet'}</em>`
  }
  function setMode(mode) {
    S.mode = mode
    const playing = mode === 'play' || mode === 'dying' || mode === 'paused'
    el.title.classList.toggle('out', mode !== 'demo')
    el.dock.classList.toggle('out', mode !== 'demo')
    el.score.classList.toggle('hide', !(playing || mode === 'over'))
    btn('stats').classList.toggle('gone', playing)
    btn('pause').classList.toggle('gone', !(mode === 'play'))
    app.dataset.mode = mode
  }
  function paintLive() { el.score.textContent = n(S.score) }
  function onPoint() {
    paintLive()
    el.score.classList.remove('bump'); void el.score.offsetWidth; el.score.classList.add('bump')
    S.parts.push({ k: 'ring', x: S.bx, y: S.by, vx: 0, vy: 0, life: 0.45, t: 0 })
    sfx.point(S.score)
    if (S.score > 0 && S.score === data.best.score + 1 && data.best.score > 0) toast('New best!')
    const m = MEDALS.find((x) => x.at === S.score)
    if (m) toast(`${m.name} medal unlocked`)
    const phase = Math.floor(S.score / 20)
    if (phase !== S.lastPhase) {
      S.lastPhase = phase; S.palTarget = Math.round(S.palTarget) + 1
      const set = dark ? DARK : LIGHT
      if (!m) toast(set[(((S.palTarget) % set.length) + set.length) % set.length].name)
    }
  }
  function toast(text) {
    app.querySelectorAll('.toast:not(.err)').forEach((t) => t.remove())
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = text
    app.appendChild(t); later(() => t.remove(), 2300)
  }
  function showErr(msg, retry) {
    hideErr()
    const t = document.createElement('div'); t.className = 'toast err'; t.dataset.r = 'err'
    t.innerHTML = `<span>${esc(msg)}</span><button data-act="retry">Retry</button>`
    t.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); hideErr(); (retry || load)() })
    t.addEventListener('pointerdown', (e) => e.stopPropagation())
    app.appendChild(t)
  }
  function hideErr() { app.querySelector('.toast.err')?.remove() }

  // ── Game flow ─────────────────────────────────────────────────────────────
  let overLock = 0
  function startRun() {
    closeSheet(true); closeVeil()
    resetWorld('play')
    S.palTarget = Math.round(S.pal)
    S.parts = S.parts.filter((q) => q.k === 'conf')
    setMode('play'); paintLive()
    flapNow(); sfx.flap()
    kick()
  }
  function crash(ground) {
    S.mode = 'dying'
    S.flash = 1; S.shake = 1
    if (!ground) S.vy = Math.min(S.vy, -120)
    else S.vy = 0
    const cols = ['#ffd04a', '#ff9416', '#fff2a8']
    for (let i = 0; i < 12; i++) S.parts.push({ k: 'feather', x: S.bx, y: S.by, vx: rand(-160, 160), vy: rand(-260, 40), a: rand(0, 6), va: rand(-8, 8), life: rand(0.8, 1.3), t: 0, r: rand(2.6, 4.2), c: cols[i % 3] })
    sfx.hit()
    try { navigator.vibrate?.(18) } catch {}
    setMode('dying')
    if (ground) { setMode('over'); later(showOver, reduced ? 50 : 520) }
  }
  function confetti() {
    if (reduced) return
    const cols = ['#ffd04a', '#ff8a1f', '#33d39a', '#5ec8f2', '#ff6fae', '#ffffff']
    for (let i = 0; i < 90; i++) S.parts.push({ k: 'conf', x: rand(0, WW), y: rand(-60, -10), vx: rand(-60, 60), vy: rand(40, 220), a: rand(0, 6), va: rand(-10, 10), life: rand(1.8, 2.8), t: 0, r: rand(3, 5.5), c: cols[i % cols.length] })
    kick()
  }
  function bars(items, best, h = 64) {
    const list = items.slice(-24)
    if (!list.length) return ''
    const max = Math.max(10, ...list.map((x) => x.s))
    const bw = 100 / Math.max(list.length, 12)
    const rects = list.map((x, i) => {
      const bh = Math.max(2.5, (x.s / max) * (h - 6))
      const isTop = x.s === best && best > 0
      const isLast = i === list.length - 1
      const fill = isTop ? 'url(#flpg)' : isLast ? 'var(--mtx)' : 'color-mix(in srgb,var(--mtx) 26%,transparent)'
      return `<rect x="${(i * bw + bw * 0.16).toFixed(2)}" y="${(h - bh).toFixed(2)}" width="${(bw * 0.68).toFixed(2)}" height="${bh.toFixed(2)}" rx="${Math.min(3, bw * 0.3).toFixed(2)}" fill="${fill}"/>`
    }).join('')
    return `<svg class="bars${h > 70 ? ' tall' : ''}" viewBox="0 0 100 ${h}" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="flpg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd15a"/><stop offset="1" stop-color="#ff8a1f"/></linearGradient></defs>${rects}</svg>`
  }
  function showOver() {
    if (!alive || S.mode !== 'over') return
    const score = S.score
    const { isBest, medal } = recordRun(score)
    paintScores()
    overLock = Date.now() + 550
    const nm = nextMedal(score)
    const prev = data.runs.slice(-21, -1)
    const avg = prev.length ? prev.reduce((a, x) => a + x.s, 0) / prev.length : 0
    const line = isBest ? `<span class="badge">New best</span>`
      : `Best ${n(data.best.score)}${prev.length >= 3 ? ` · avg ${n(avg)}` : ''}`
    openSheet(`
      <div class="ov">${medalHTML(medal, 'lg')}
        <div class="num"><span>${medal ? `${medal.name} medal` : 'Score'}</span><b>${n(score)}</b><div>${line}</div></div></div>
      ${nm ? `<div class="card"><h4>Next: ${nm.name}<em>${n(score)} / ${n(nm.at)}</em></h4><div class="prog"><i style="width:${Math.max(3, (score / nm.at) * 100).toFixed(1)}%"></i></div></div>` : ''}
      ${data.runs.length > 1 ? `<div class="card"><h4>Recent flights<em>${n(data.runs.length)} saved</em></h4>${bars(data.runs, data.best.score)}</div>` : ''}
      <div class="acts"><button class="btn pri" data-a="again">${svg(IC.again, 20, 2.6)}Fly again</button>
      <button class="btn sec" data-a="stats">${svg(IC.stats, 19, 2.6)}Your stats</button></div>`,
    { again: () => { if (Date.now() >= overLock) startRun() }, stats: () => openStats() }, () => toDemo())
    if (isBest && score >= 3) { confetti(); sfx.best() }
  }
  function toDemo() {
    closeVeil()
    resetWorld('demo'); S.idle = 0; S.palTarget = S.pal
    S.t = Math.round(S.pal) * 11
    setMode('demo'); kick()
  }
  function pauseGame() {
    if (S.mode !== 'play') return
    S.mode = 'paused'; setMode('paused'); stopLoop(); draw()
    openVeil()
  }
  let veil = null
  function openVeil() {
    closeVeil()
    veil = document.createElement('div'); veil.className = 'veil'
    veil.innerHTML = `<div class="pcard" role="dialog" aria-modal="true" aria-label="Paused"><h3>Paused</h3><p class="mut">Score ${n(S.score)} · Best ${n(data.best.score)}</p>
      <div class="acts"><button class="btn pri" data-v="go">${svg(IC.play, 18)}Resume</button><button class="btn sec" data-v="quit">End flight</button></div></div>`
    veil.addEventListener('pointerdown', (e) => e.stopPropagation())
    veil.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]'); if (!b) return
      if (b.dataset.v === 'go') resumeGame()
      else { closeVeil(); setMode('over'); S.vy = 0; showOver() }
    })
    app.appendChild(veil)
  }
  function closeVeil() { veil?.remove(); veil = null }
  function resumeGame() {
    if (S.mode !== 'paused') return
    closeVeil(); setMode('play')
    S.vy = FLAP * 0.7; S.hover = 0.35
    kick()
  }

  // ── Sheets (game over, stats) with swipe-down dismiss ─────────────────────
  let sheet = null
  function openSheet(html, actions = {}, onDismiss) {
    closeSheet(true)
    const layer = document.createElement('div'); layer.className = 'layer'
    layer.innerHTML = `<div class="scrim"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"><span></span></div>${html}</div>`
    layer.addEventListener('pointerdown', (e) => e.stopPropagation())
    app.appendChild(layer)
    const panel = layer.querySelector('.sheet')
    void layer.offsetHeight; layer.classList.add('open')
    const s = { layer, panel, onDismiss }
    sheet = s
    layer.querySelector('.scrim').addEventListener('click', () => closeSheet())
    panel.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]'); if (!b) return
      const fn = actions[b.dataset.a]; if (fn) fn(b)
    })
    // swipe down to dismiss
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
  async function openStats() {
    const wasOver = S.mode === 'over'
    const render = () => {
      const st = data.stats
      const last20 = data.runs.slice(-20)
      const avg = last20.length ? last20.reduce((a, x) => a + x.s, 0) / last20.length : 0
      const kp = [['Best', n(data.best.score), data.best.at ? DATE.format(data.best.at) : ''], ['Flights', n(st.games), ''], ['Pipes cleared', n(st.pipes), ''], ['Average', last20.length ? n(avg) : '—', last20.length ? `last ${last20.length}` : '']]
      const me = ctx.user?.id
      return `
      <div class="sh"><h3>Your stats</h3></div>
      <div class="grid4">${kp.map(([k, v, s], i) => `<div class="kpi" style="--i:${i}"><span>${k}</span><b>${v}${s ? `<em class="mut">${esc(s)}</em>` : ''}</b></div>`).join('')}</div>
      <div class="card"><h4>Medals</h4><div class="mrow">${[...MEDALS].reverse().map((m) => `<div class="${st.medals[m.id] ? '' : 'off'}">${medalHTML(m)}<b>${n(st.medals[m.id])}</b><span>${m.name}</span><small class="mut">${m.at}+ pipes</small></div>`).join('')}</div></div>
      <div class="card"><h4>Flights<em>${data.runs.length ? `last ${Math.min(24, data.runs.length)}` : ''}</em></h4>${data.runs.length ? bars(data.runs, data.best.score, 96) : '<p class="mut" style="margin:4px 0 8px;font-size:14.5px">No flights yet. Tap the sky to take off.</p>'}</div>
      ${board.length ? `<div class="card"><h4>Leaderboard</h4>${board.map((e, i) => `<div class="lr${e.userId === me ? ' me' : ''}"><span class="rk">${i + 1}</span><span class="nm">${esc(e.name || e.username || 'Player')}</span><span class="pts">${n(e.score)}</span></div>`).join('')}</div>` : ''}
      <div class="acts"><button class="btn pri" data-a="again">${svg(IC.play, 18)}${wasOver ? 'Fly again' : 'Fly'}</button></div>
      ${st.games ? `<div data-r="reset"><button class="lnk" data-a="reset">Reset stats</button></div>` : ''}`
    }
    const s = openSheet(render(), {
      again: () => startRun(),
      reset: () => {
        const box = s.panel.querySelector('[data-r=reset]')
        box.innerHTML = `<p class="mut" style="text-align:center;font-size:14.5px;margin:10px 0 2px">Erase your best, medals and flight history?</p><div class="confirm"><button class="btn sec" data-a="keep">Keep</button><button class="btn danger" data-a="wipe">Reset</button></div>`
      },
      keep: () => { s.panel.querySelector('[data-r=reset]').innerHTML = '<button class="lnk" data-a="reset">Reset stats</button>' },
      wipe: async () => {
        data = { best: { score: 0, at: 0 }, stats: blankStats(), runs: [] }
        paintScores(); s.panel.innerHTML = `<div class="grab"><span></span></div>${render()}`
        if (loaded) persist()
      }
    }, () => { if (wasOver) toDemo() })
    if (!board.length) { await loadBoard(); if (alive && sheet === s && board.length) s.panel.innerHTML = `<div class="grab"><span></span></div>${render()}` }
  }

  // ── Input ─────────────────────────────────────────────────────────────────
  function tap() {
    S.idle = 0
    if (sheet || veil) return
    if (S.mode === 'demo') { startRun(); return }
    if (S.mode === 'play') { flapNow(); sfx.flap(); return }
    if (S.mode === 'over' && Date.now() >= overLock && !sheet) { startRun() }
  }
  app.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button, .layer, .veil, .toast.err')) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    tap()
  })
  app.querySelector('.hud').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return
    const a = b.dataset.act
    if (a === 'sound') { muted = !muted; try { ctx.setState({ ...(ctx.state || {}), muted }) } catch {}; paintSound(); if (!muted) sfx.point(0) }
    else if (a === 'stats') openStats()
    else if (a === 'pause') pauseGame()
  })
  const onKey = (e) => {
    if (e.target?.closest?.('input,textarea')) return
    if (e.code === 'Space' || e.key === 'ArrowUp' || e.key === 'w') { e.preventDefault(); if (sheet) return; if (veil) { resumeGame(); return } tap() }
    else if (e.key === 'Escape' || e.key === 'p') { if (sheet) closeSheet(); else if (S.mode === 'play') pauseGame(); else if (veil) resumeGame() }
  }
  window.addEventListener('keydown', onKey)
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
  try { ro = new ResizeObserver(() => resize()); ro.observe(app) } catch { window.addEventListener('resize', resize) }
  ctx.onCleanup(() => {
    alive = false
    stopLoop(); clearTimers()
    window.removeEventListener('keydown', onKey)
    window.removeEventListener('resize', resize)
    document.removeEventListener('visibilitychange', onVis)
    try { ro?.disconnect() } catch {}
    try { offTheme?.(); offPause?.(); offResume?.() } catch {}
    try { ac?.close?.() } catch {}
  })

  // ── Start: demo flight right away, scores load behind it ──────────────────
  applyTheme()
  resize()
  resetWorld('demo')
  // pre-roll the demo so the first frame already shows columns in flight
  for (let i = 0; i < 520; i++) step(DT)
  setMode('demo')
  draw(); kick()
  load()
  loadBoard()
}
