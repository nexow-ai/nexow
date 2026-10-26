// nexow:mobile-ready
// Cube Dash 3D — a three-lane endless runner (three.js). A coral cube races down a neon track
// toward a striped sun: swipe left / right to switch lanes, swipe up to jump the low bars, grab
// the gems. Speed ramps up the longer you last and the track changes colour every zone.
//
// STORAGE
//   ctx.store  best  -> { score, at }                                    one write per new best
//              stats -> { played, meters, gems, topSpeed }               one write per finished run
//              runs  -> { items: [{ s, m, g, at }] }  (last 20 runs)     one write per finished run
//   ctx.state  muted (sound toggle).
// A demo run (autopilot) plays behind the title so the first launch is alive before any tap.
// `window.__cdAuto = true` is a harness-only hook: the autopilot also steers during a real run.
// Leaderboard through ctx.usage only when it resolves with rows (published widget).
// One rAF loop: runs on the title (demo), while playing and while something still moves
// (debris, shake, confetti); idle on the settled game-over card; parked when ctx.paused.

export async function render(ctx) {
  const mount = ctx.mount
  mount.classList.add('cd')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })
  const nf = new Intl.NumberFormat('en-US')
  const fmt = (n) => nf.format(Math.round(n))

  // ───────────────────────── DOM shell (painted before any await) ─────────────────────────
  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Rounded", "SF Pro Display", Inter, system-ui, sans-serif'
  const style = document.createElement('style')
  style.textContent = `
#root.cd{overflow:hidden!important;padding-bottom:0!important;touch-action:none}
#root #cd-root{position:relative;height:100%;min-height:0!important;width:100%;overflow:hidden!important;font-family:${FONT};color:var(--tx);font-variant-numeric:tabular-nums;-webkit-tap-highlight-color:transparent;-webkit-font-smoothing:antialiased;-webkit-user-select:none;user-select:none;touch-action:none;background:var(--sky)}
#root #cd-root *{max-width:none!important;box-sizing:border-box}
#root #cd-root canvas{max-height:none!important;max-width:none!important}
#cd-root button{min-height:0;min-width:0;font:inherit;font-size:inherit;overflow-wrap:normal;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;touch-action:manipulation}
#cd-root h1,#cd-root h2,#cd-root h3,#cd-root p,#cd-root li{margin:0;overflow-wrap:normal}
#cd-root .gl{position:absolute;inset:0;width:100%;height:100%;display:block}
#cd-root .fx{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:4}
#cd-root .hud{position:absolute;left:0;right:0;top:0;z-index:3;display:grid;grid-template-columns:1fr auto 1fr;align-items:start;padding:max(14px,env(safe-area-inset-top)) 14px 0;pointer-events:none;transition:opacity .3s,transform .3s}
#cd-root .hud.hide{opacity:0;transform:translateY(-14px)}
#cd-root .gems{justify-self:start;height:36px;padding:0 12px 0 9px;border-radius:18px;display:flex;align-items:center;gap:6px;font-size:16px;font-weight:800;white-space:nowrap;background:var(--glass);color:var(--hudtx);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);margin-top:4px}
#cd-root .gems svg{width:18px;height:18px}
#cd-root .gems.bump{animation:cd-bump .3s cubic-bezier(.3,1.6,.5,1)}
#cd-root .mid{display:flex;flex-direction:column;align-items:center;padding-top:6px}
#cd-root .score{font-size:58px;font-weight:900;letter-spacing:-.04em;line-height:1;color:var(--hudtx);text-shadow:0 2px 16px var(--shadowtx);font-style:italic}
#cd-root .speed{margin-top:6px;height:24px;padding:0 10px;border-radius:12px;display:flex;align-items:center;gap:5px;font-size:13px;font-weight:800;letter-spacing:.04em;white-space:nowrap;background:var(--glass);color:var(--hudtx);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}
#cd-root .speed i{display:block;width:44px;height:5px;border-radius:3px;background:var(--track);overflow:hidden;font-style:normal}
#cd-root .speed i b{display:block;height:100%;width:0;border-radius:3px;background:linear-gradient(90deg,#ffb020,var(--ac));transition:width .4s}
#cd-root .mute{position:absolute;top:max(14px,env(safe-area-inset-top));right:14px;z-index:7;width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:var(--glass);color:var(--hudtx);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);transition:transform .15s}
#cd-root .mute:active{transform:scale(.9)}
#cd-root .mute svg{width:22px;height:22px}
#cd-root .toast{position:absolute;left:50%;top:30%;z-index:4;transform:translate(-50%,-50%) scale(.6);opacity:0;pointer-events:none;text-align:center;white-space:nowrap}
#cd-root .toast b{display:block;font-size:44px;font-weight:900;font-style:italic;letter-spacing:-.02em;color:#fff;text-shadow:0 3px 0 var(--zc),0 8px 26px rgba(0,0,0,.25)}
#cd-root .toast span{display:inline-block;margin-top:6px;height:28px;line-height:28px;padding:0 14px;border-radius:14px;background:var(--zc);font-size:13px;font-weight:800;letter-spacing:.16em;text-transform:uppercase;color:#fff;box-shadow:0 6px 16px rgba(0,0,0,.18)}
#cd-root .toast.show{animation:cd-toast 1.5s cubic-bezier(.2,.8,.2,1) forwards}
#cd-root .coach{position:absolute;left:0;right:0;bottom:max(34px,calc(env(safe-area-inset-bottom) + 22px));z-index:3;display:flex;justify-content:center;gap:10px;pointer-events:none;transition:opacity .4s}
#cd-root .coach.hide{opacity:0}
#cd-root .pill{height:36px;padding:0 12px;border-radius:18px;display:flex;align-items:center;gap:6px;font-size:13px;font-weight:700;white-space:nowrap;background:var(--glass);color:var(--hudtx);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}
#cd-root .pill svg{width:18px;height:18px;flex:none}
#cd-root .title{position:absolute;inset:0;z-index:4;display:flex;flex-direction:column;align-items:center;justify-content:space-between;padding:max(64px,calc(env(safe-area-inset-top) + 52px)) 12px max(30px,calc(env(safe-area-inset-bottom) + 22px));pointer-events:none;transition:opacity .35s,transform .35s}
#cd-root .title.hide{opacity:0;transform:scale(1.04)}
#cd-root .title .top{text-align:center}
#cd-root .word{font-size:clamp(40px,10.5vh,76px);font-weight:900;font-style:italic;letter-spacing:-.03em;line-height:.86;text-transform:uppercase;color:var(--wordtx);transform:skewX(-6deg);text-shadow:0 .06em 0 var(--ac),0 .14em .3em var(--shadowtx)}
#cd-root .word span{display:block}
#cd-root .word span+span{color:var(--ac);text-shadow:0 .06em 0 var(--ac2),0 .14em .3em var(--shadowtx)}
#cd-root .sub{margin-top:clamp(10px,2.2vh,18px);font-size:15px;font-weight:700;color:var(--hudtx);text-align:center;line-height:1.35;text-shadow:0 1px 10px var(--subsh)}
#cd-root .sub b{color:var(--ac)}
#cd-root .note{margin-top:12px;display:inline-flex;align-items:center;gap:8px;height:44px;padding:0 5px 0 14px;border-radius:22px;background:var(--card);box-shadow:0 6px 18px rgba(0,0,0,.18);font-size:13px;font-weight:700;color:var(--cardtx);pointer-events:auto;white-space:nowrap}
#cd-root .note button{height:34px;padding:0 14px;border-radius:17px;background:var(--ac);color:#fff;font-size:13px;font-weight:800}
#cd-root .bottom{display:flex;flex-direction:column;align-items:center;gap:14px}
#cd-root .hints{display:flex;gap:6px;flex-wrap:nowrap;justify-content:center;max-width:100%!important}
#cd-root .go{height:56px;padding:0 34px;border-radius:28px;display:flex;align-items:center;gap:10px;font-size:18px;font-weight:900;letter-spacing:.06em;text-transform:uppercase;font-style:italic;background:var(--ac);color:#fff;box-shadow:0 10px 26px var(--acsh),inset 0 -3px 0 rgba(0,0,0,.14);animation:cd-breathe 1.8s ease-in-out infinite}
#cd-root .go svg{width:20px;height:20px}
#cd-root .demo{position:absolute;top:max(18px,calc(env(safe-area-inset-top) + 6px));left:14px;z-index:5;height:26px;padding:0 10px;border-radius:13px;display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;background:var(--glass);color:var(--hudtx);pointer-events:none;transition:opacity .3s}
#cd-root .demo i{width:7px;height:7px;border-radius:50%;background:var(--ac);animation:cd-blink 1.2s ease-in-out infinite}
#cd-root .demo.hide{opacity:0}
#cd-root .pause{position:absolute;inset:0;z-index:5;display:none;place-items:center;background:rgba(10,6,24,.42);text-align:center;line-height:1.35;backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
#cd-root .pause>div{padding:18px 30px;border-radius:24px;background:var(--card);color:var(--cardtx);box-shadow:var(--cardsh);border:1px solid var(--hair);font-size:24px;font-weight:900;font-style:italic}
#cd-root .pause small{display:block;margin-top:2px;font-size:15px;font-weight:700;font-style:normal;color:var(--mu)}
#cd-root .pause.show{display:grid}
#cd-root .card{position:absolute;left:12px;right:12px;bottom:max(12px,env(safe-area-inset-bottom));z-index:5;padding:18px 16px 16px;border-radius:28px;background:var(--card);color:var(--cardtx);box-shadow:var(--cardsh);border:1px solid var(--hair);transform:translateY(calc(100% + 30px));transition:transform .45s cubic-bezier(.2,.85,.25,1);touch-action:manipulation;max-height:calc(100% - 90px)!important;overflow:auto}
#cd-root .card.show{transform:translateY(0)}
#cd-root .card .grab{width:38px;height:5px;border-radius:3px;background:var(--hair);margin:-6px auto 12px}
#cd-root .card .hd{display:flex;align-items:center;justify-content:space-between;margin:0 2px 10px}
#cd-root .card h2{font-size:22px;font-weight:900;font-style:italic;letter-spacing:-.01em}
#cd-root .badge{display:inline-flex;align-items:center;height:26px;padding:0 10px;border-radius:13px;background:linear-gradient(90deg,#ffb020,var(--ac));color:#fff;font-size:12.5px;font-weight:900;letter-spacing:.06em;white-space:nowrap;animation:cd-bump .5s cubic-bezier(.3,1.6,.5,1)}
#cd-root .row{display:flex;gap:10px}
#cd-root .big{flex:1;padding:12px 14px;border-radius:20px;background:var(--sf2);min-width:0}
#cd-root .big span{display:block;font-size:12px;font-weight:800;color:var(--mu);text-transform:uppercase;letter-spacing:.08em}
#cd-root .big b{display:block;font-size:36px;font-weight:900;letter-spacing:-.03em;line-height:1.1;white-space:nowrap}
#cd-root .big.hi b{color:var(--ac)}
#cd-root .facts{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:10px 0 12px}
#cd-root .facts div{padding:9px 10px;border-radius:16px;background:var(--sf2);min-width:0}
#cd-root .facts span{display:block;font-size:11.5px;font-weight:700;color:var(--mu);white-space:nowrap}
#cd-root .facts b{display:block;font-size:17px;font-weight:800;white-space:nowrap}
#cd-root .runs{margin:0 2px 14px}
#cd-root .runs h3{display:flex;justify-content:space-between;font-size:12px;font-weight:800;color:var(--mu);text-transform:uppercase;letter-spacing:.08em;margin-bottom:8px}
#cd-root .runs h3 em{font-style:normal;text-transform:none;letter-spacing:0;font-weight:700}
#cd-root .bars{display:flex;align-items:flex-end;gap:5px;height:46px}
#cd-root .bars i{flex:1;min-width:0;border-radius:5px 5px 3px 3px;background:var(--bar);transform-origin:bottom;animation:cd-grow .5s cubic-bezier(.2,.9,.3,1.2) both}
#cd-root .bars i.best{background:linear-gradient(180deg,#ffb020,var(--ac))}
#cd-root .bars i.now{background:var(--ac)}
#cd-root .play{width:100%;min-height:56px;border-radius:18px;background:var(--ac);color:#fff;font-size:18px;font-weight:900;font-style:italic;letter-spacing:.03em;transition:transform .15s;box-shadow:0 8px 20px var(--acsh),inset 0 -3px 0 rgba(0,0,0,.14)}
#cd-root .play:active,#cd-root .go:active{transform:scale(.96)}
#cd-root .lb{margin-top:14px}
#cd-root .lb h3{font-size:12px;font-weight:800;color:var(--mu);text-transform:uppercase;letter-spacing:.08em;margin:0 2px 6px}
#cd-root .lb ol{list-style:none;margin:0;padding:0;max-height:150px;overflow:auto}
#cd-root .lb li{display:flex;align-items:center;gap:10px;min-height:32px;font-size:15px;font-weight:600}
#cd-root .lb li i{width:22px;font-style:normal;color:var(--mu);text-align:right}
#cd-root .lb li span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#cd-root .lb li.me{color:var(--ac)}
#cd-root .load{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:22px;z-index:8;padding:24px;text-align:center}
#cd-root .load .bar{width:120px;height:6px;border-radius:3px;background:var(--glass);overflow:hidden}
#cd-root .load .bar i{display:block;width:40%;height:100%;border-radius:3px;background:var(--ac);animation:cd-slide 1.1s ease-in-out infinite}
#cd-root .load p{font-size:15px;font-weight:600;color:var(--hudtx);max-width:280px;line-height:1.4}
#cd-root .load .play{width:auto;padding:0 28px}
#cd-root.paused *{animation-play-state:paused!important}
@media (max-height:520px){#cd-root .hints{display:none}#cd-root .title{padding-top:28px;padding-bottom:18px}#cd-root .go{height:48px;font-size:16px}#cd-root .sub{font-size:13.5px}#cd-root .demo{display:none}}
@keyframes cd-bump{0%{transform:scale(1)}40%{transform:scale(1.18)}100%{transform:scale(1)}}
@keyframes cd-breathe{0%,100%{transform:scale(1)}50%{transform:scale(1.04)}}
@keyframes cd-blink{0%,100%{opacity:.35}50%{opacity:1}}
@keyframes cd-slide{0%{transform:translateX(-110%)}100%{transform:translateX(260%)}}
@keyframes cd-grow{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@keyframes cd-toast{0%{opacity:0;transform:translate(-50%,-50%) scale(.6)}18%{opacity:1;transform:translate(-50%,-50%) scale(1.06)}30%{transform:translate(-50%,-50%) scale(1)}78%{opacity:1;transform:translate(-50%,-56%) scale(1)}100%{opacity:0;transform:translate(-50%,-70%) scale(.96)}}
@media (prefers-reduced-motion: reduce){#cd-root *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'cd-root'
  mount.replaceChildren(style, app)
  const svg = (p, sw = 2) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`
  const GEM = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l8 9.5-8 9.5-8-9.5z" fill="#ffc53d"/><path d="M12 2.5l8 9.5H4z" fill="#ffe08a"/><path d="M12 2.5l3.2 9.5H8.8z" fill="#fff4cc"/></svg>'
  const SPEAKER = '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/>'
  const WAVES = '<path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>'
  const MUTED = '<path d="M16 9.5l5 5M21 9.5l-5 5"/>'
  const LR = '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M3 12h18"/>'
  const UP = '<path d="M7 10l5-5 5 5M12 5v14"/>'
  const PLAY = '<path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none"/>'
  app.innerHTML = `
<canvas class="gl" aria-label="Cube Dash game"></canvas>
<canvas class="fx"></canvas>
<div class="hud hide"><div class="gems">${GEM}<span>0</span></div><div class="mid"><div class="score" aria-live="polite">0</div><div class="speed"><span>×1.0</span><i><b></b></i></div></div><div></div></div>
<div class="toast"><b></b><span></span></div>
<div class="coach hide"><div class="pill">${svg(LR)}Swipe to dodge</div><div class="pill">${svg(UP)}Swipe up to jump</div></div>
<div class="demo hide"><i></i>Demo</div>
<div class="title hide"><div class="top"><h1 class="word"><span>Cube</span><span>Dash</span></h1><p class="sub"></p><div class="slot"></div></div>
  <div class="bottom"><div class="hints"><div class="pill">${svg(LR)}Swipe to dodge</div><div class="pill">${svg(UP)}Swipe up to jump</div></div><div class="go">${svg(PLAY)}Tap to play</div></div></div>
<div class="pause" role="button" aria-label="Resume"><div>Paused<small>Tap to resume</small></div></div>
<div class="card" role="dialog" aria-label="Run over"></div>
<button class="mute" aria-label="Sound"></button>
<div class="load"><h1 class="word"><span>Cube</span><span>Dash</span></h1><div class="bar"><i></i></div></div>`
  const $ = (s) => app.querySelector(s)
  const glCanvas = $('.gl'), fxCanvas = $('.fx'), hud = $('.hud'), scoreEl = $('.score'), gemsEl = $('.gems'), gemsTx = $('.gems span')
  const speedTx = $('.speed span'), speedBar = $('.speed i b'), toastEl = $('.toast'), coachEl = $('.coach'), demoEl = $('.demo')
  const titleEl = $('.title'), subEl = $('.sub'), slotEl = $('.slot'), pauseEl = $('.pause'), card = $('.card'), muteBtn = $('.mute'), loadEl = $('.load')

  // ───────────────────────── palette ─────────────────────────
  const CORAL = '#ff4d6d'
  const ZONES = [
    { name: 'Violet Run', c: '#7c5cff' }, { name: 'Teal Rush', c: '#12b5a6' }, { name: 'Amber Drive', c: '#f59e0b' },
    { name: 'Blue Hour', c: '#3b82f6' }, { name: 'Magenta Mile', c: '#d946ef' }, { name: 'Lime Line', c: '#65c11a' }
  ]
  const ZONE_LEN = 600
  const isDark = () => !!ctx.theme?.dark
  function pal() {
    const d = isDark()
    return d ? {
      skyTop: '#06041a', skyMid: '#1c0b3a', horizon: '#40124f', ground: '#0c0820', grid: '#6d28d9', track: '#120b29', dash: '#ff4d6d',
      tower: '#120c2b', towerLine: '#8b5cf6', skyline: '#26103f', sunA: '#ffd25c', sunB: '#ff3d7f', blockEm: 0.42, edge: '#ffffff', edgeOp: 0.7, hemi: [0xb7a6ff, 0x2a1240, 1.25]
    } : {
      skyTop: '#9fb0ff', skyMid: '#d9c8ff', horizon: '#ffe3d3', ground: '#f6e8f1', grid: '#e6c6da', track: '#fffafc', dash: '#ffb3c1',
      tower: '#f3e3f2', towerLine: '#e3bfd8', skyline: '#f4cfd6', sunA: '#ffd28a', sunB: '#ff8fab', blockEm: 0.08, edge: '#ffffff', edgeOp: 0.85, hemi: [0xffffff, 0xf0c8d8, 1.75]
    }
  }
  function applyCss() {
    const d = isDark(), p = pal()
    const v = {
      '--tx': d ? '#f4f1ff' : '#1d1530', '--hudtx': d ? '#ffffff' : '#2a1640', '--wordtx': d ? '#ffffff' : '#2a1640', '--subsh': d ? 'rgba(20,6,40,.9)' : 'rgba(255,255,255,.8)', '--shadowtx': d ? 'rgba(0,0,0,.45)' : 'rgba(120,60,120,.22)',
      '--glass': d ? 'rgba(255,255,255,.12)' : 'rgba(255,255,255,.62)', '--track': d ? 'rgba(255,255,255,.18)' : 'rgba(42,22,64,.12)',
      '--card': d ? '#151024' : '#ffffff', '--cardtx': d ? '#f4f1ff' : '#1d1530', '--mu': d ? '#a79fc0' : '#76698c', '--sf2': d ? '#201a33' : '#f6f1fa',
      '--hair': d ? 'rgba(255,255,255,.1)' : 'rgba(42,22,64,.08)', '--cardsh': d ? '0 20px 50px rgba(0,0,0,.5)' : '0 20px 50px rgba(90,40,90,.22)',
      '--bar': d ? '#2e2648' : '#ece3f3', '--ac': CORAL, '--ac2': d ? '#b3264a' : '#c7365a', '--acsh': 'rgba(255,77,109,.38)', '--zc': zoneColor()
    }
    for (const k in v) app.style.setProperty(k, v[k])
    paintSky(p)
  }
  let horizonFrac = 0.4
  function paintSky(p = pal()) {
    const h = Math.round(horizonFrac * 1000) / 10
    const sky = `linear-gradient(180deg, ${p.skyTop} 0%, ${p.skyMid} ${Math.max(5, h * 0.62)}%, ${p.horizon} ${h}%, ${p.ground} ${Math.min(100, h + 0.5)}%, ${p.ground} 100%)`
    app.style.setProperty('--sky', sky)
    app.style.background = sky
    mount.style.background = p.ground
  }

  // ───────────────────────── persistent data ─────────────────────────
  let best = { score: 0, at: 0 }
  let stats = { played: 0, meters: 0, gems: 0, topSpeed: 1 }
  let runs = []
  let storeOk = true
  let muted = !!ctx.state?.muted
  const renderMute = () => { muteBtn.innerHTML = svg(SPEAKER + (muted ? MUTED : WAVES)); muteBtn.setAttribute('aria-pressed', String(muted)); muteBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on') }
  renderMute()
  const put = (k, v) => { Promise.resolve().then(() => ctx.store.put(k, v)).catch(() => {}) }
  async function loadSaved() {
    try {
      const [b, s, r] = await Promise.all([ctx.store.get('best'), ctx.store.get('stats'), ctx.store.get('runs')])
      if (b && Number.isFinite(b.score)) best = { score: b.score, at: Number(b.at) || 0 }
      if (s && typeof s === 'object') stats = { played: Number(s.played) || 0, meters: Number(s.meters) || 0, gems: Number(s.gems) || 0, topSpeed: Number(s.topSpeed) || 1 }
      if (r && Array.isArray(r.items)) runs = r.items.filter((x) => x && Number.isFinite(x.s)).slice(-20)
      storeOk = true
    } catch { storeOk = false }
  }

  // ───────────────────────── audio (synthesised, unlocked on first tap) ─────────────────────────
  let actx = null
  function ensureAudio() {
    if (actx || muted) return
    try { const AC = window.AudioContext || window.webkitAudioContext; if (AC) actx = new AC() } catch { actx = null }
  }
  function tone(freq, dur, type = 'triangle', vol = 0.16, slideTo = 0, delay = 0) {
    if (muted || !actx) return
    try {
      if (actx.state === 'suspended') actx.resume()
      const t = actx.currentTime + delay
      const o = actx.createOscillator(), g = actx.createGain()
      o.type = type
      o.frequency.setValueAtTime(freq, t)
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur)
      g.gain.setValueAtTime(0.0001, t)
      g.gain.exponentialRampToValueAtTime(vol, t + 0.008)
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
      o.connect(g); g.connect(actx.destination)
      o.start(t); o.stop(t + dur + 0.02)
    } catch {}
  }
  const sndLane = () => tone(520, 0.07, 'sine', 0.07, 760)
  const sndJump = () => tone(300, 0.18, 'square', 0.045, 620)
  let gemStreak = 0, gemStreakAt = 0
  const sndGem = () => { const f = 880 * Math.pow(2, Math.min(gemStreak, 10) / 12); tone(f, 0.12, 'sine', 0.13); tone(f * 1.5, 0.1, 'triangle', 0.04, 0, 0.04) }
  const sndCrash = () => { tone(180, 0.4, 'sawtooth', 0.12, 40); tone(90, 0.5, 'sine', 0.22, 30) }
  const sndZone = () => { tone(660, 0.12, 'triangle', 0.1); tone(880, 0.14, 'triangle', 0.1, 0, 0.1); tone(1320, 0.22, 'sine', 0.08, 0, 0.2) }
  cleanups.push(() => { try { actx?.close() } catch {} })
  muteBtn.addEventListener('pointerdown', (e) => e.stopPropagation())
  muteBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    muted = !muted
    try { ctx.setState({ muted }) } catch {}
    if (!muted) ensureAudio()
    renderMute()
  })

  // ───────────────────────── world constants & state ─────────────────────────
  const LANE = 1.9
  const SPAWN_Z = -105
  const BLOCK = 1.5, BAR_H = 0.5
  const GRAV = 34, JUMP_V = 10.5
  const BASE_SPEED = 13, MAX_SPEED = 38
  const FOV = 66
  let THREE, renderer, scene, camera, fog
  let geo = {}, mats = {}, tex = {}
  let player, playerEdges, shadow, sun, skyline
  const trail = []
  let towers = []
  let obs = []                 // { kind: 'block'|'bar'|'gem', lane, z, y, mesh, zone }
  const pool = { block: [], bar: [], gem: [] }
  let debris = []
  let sparks = []
  let phase = 'loading'        // loading | title | playing | over
  let lane = 1, px = 0, py = 0, vy = 0, rollZ = 0, rollTarget = 0, spinX = 0, spinTarget = 0, onGround = true
  let speed = BASE_SPEED, runT = 0, dist = 0, nextAt = 40, gems = 0, alive = true, topMul = 1
  let zone = 0, shake = 0, crashAt = 0, overAt = 0, demoResetAt = 0
  let camX = 0, camDist = 8.6
  let lastFrame = 0, raf = 0
  let coachUntil = 0
  const zoneColor = () => ZONES[zone % ZONES.length].c
  const laneX = (l) => (l - 1) * LANE
  const score = () => Math.floor(dist) + gems * 20

  // ───────────────────────── textures (canvas) ─────────────────────────
  function canvasTex(w, h, paint, repeat) {
    const c = document.createElement('canvas'); c.width = w; c.height = h
    paint(c.getContext('2d'), w, h)
    const t = new THREE.CanvasTexture(c)
    t.colorSpace = THREE.SRGBColorSpace
    if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]) }
    t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy())
    t.userData.paint = paint
    return t
  }
  function repaint(t) { const c = t.image; t.userData.paint(c.getContext('2d'), c.width, c.height); t.needsUpdate = true }
  const paintGround = (g, w, h) => {
    const p = pal()
    g.fillStyle = p.ground; g.fillRect(0, 0, w, h)
    g.strokeStyle = p.grid; g.globalAlpha = isDark() ? 0.85 : 1; g.lineWidth = isDark() ? 3 : 2
    g.beginPath(); g.moveTo(0, 1); g.lineTo(w, 1); g.moveTo(1, 0); g.lineTo(1, h); g.stroke()
    g.globalAlpha = 1
  }
  const paintTrack = (g, w, h) => {
    const p = pal(), d = isDark()
    g.fillStyle = p.track; g.fillRect(0, 0, w, h)
    // subtle zone tint
    g.globalAlpha = d ? 0.16 : 0.07; g.fillStyle = zoneColor(); g.fillRect(0, 0, w, h); g.globalAlpha = 1
    // rails
    g.fillStyle = CORAL; g.fillRect(0, 0, w * 0.035, h); g.fillRect(w * 0.965, 0, w * 0.035, h)
    g.fillStyle = d ? 'rgba(255,255,255,.25)' : 'rgba(255,255,255,.7)'; g.fillRect(w * 0.035, 0, w * 0.01, h); g.fillRect(w * 0.955, 0, w * 0.01, h)
    // lane dashes (zone colour)
    g.fillStyle = zoneColor(); g.globalAlpha = d ? 0.9 : 0.55
    for (const u of [1 / 3, 2 / 3]) { const x = Math.round(w * (0.045 + u * 0.91)); g.fillRect(x - 3, h * 0.08, 6, h * 0.42) }
    g.globalAlpha = 1
    // cross ticks
    g.fillStyle = d ? 'rgba(255,255,255,.05)' : 'rgba(120,60,120,.05)'; g.fillRect(0, h * 0.75, w, 3)
  }
  const paintSun = (g, w, h) => {
    const p = pal()
    g.clearRect(0, 0, w, h)
    const gr = g.createLinearGradient(0, 0, 0, h)
    gr.addColorStop(0, p.sunA); gr.addColorStop(1, p.sunB)
    g.fillStyle = gr; g.beginPath(); g.arc(w / 2, h / 2, w / 2 - 2, 0, Math.PI * 2); g.fill()
    g.globalCompositeOperation = 'destination-out'
    for (let i = 0; i < 8; i++) { const y = h * (0.34 + i * 0.075), t = 4 + i * 3.6; g.fillRect(0, y, w, t) }
    g.globalCompositeOperation = 'source-over'
  }
  const paintSkyline = (g, w, h) => {
    const p = pal()
    g.clearRect(0, 0, w, h)
    g.fillStyle = p.skyline
    let x = 0, s = 7
    const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647 }
    while (x < w) { const bw = 14 + rnd() * 40, bh = h * (0.18 + rnd() * 0.7); const mid = Math.abs(x + bw / 2 - w / 2) < w * 0.07; if (!mid) g.fillRect(x, h - bh, bw, bh); x += bw + rnd() * 6 }
    if (isDark()) { g.fillStyle = 'rgba(255,210,120,.55)'; for (let i = 0; i < 90; i++) g.fillRect(rnd() * w, h * (0.35 + rnd() * 0.6), 2, 2) }
  }
  const paintShadow = (g, w, h) => {
    g.clearRect(0, 0, w, h)
    const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2)
    gr.addColorStop(0, 'rgba(0,0,0,.42)'); gr.addColorStop(1, 'rgba(0,0,0,0)')
    g.fillStyle = gr; g.fillRect(0, 0, w, h)
  }

  // ───────────────────────── setup ─────────────────────────
  function setup() {
    renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, alpha: true, powerPreference: 'high-performance' })
    renderer.setClearColor(0x000000, 0)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    scene = new THREE.Scene()
    const p = pal()
    fog = new THREE.Fog(p.horizon, 28, 98)
    scene.fog = fog
    const hemi = new THREE.HemisphereLight(...p.hemi)
    scene.add(hemi); mats.hemi = hemi
    const sunL = new THREE.DirectionalLight(0xffffff, 1.5)
    sunL.position.set(4, 9, 7); scene.add(sunL); scene.add(sunL.target); mats.dir = sunL
    camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 400)

    geo.box = new THREE.BoxGeometry(1, 1, 1)
    geo.edges = new THREE.EdgesGeometry(geo.box)
    geo.gem = new THREE.OctahedronGeometry(0.36, 0)
    geo.plane = new THREE.PlaneGeometry(1, 1)
    geo.mini = new THREE.BoxGeometry(0.3, 0.3, 0.3)

    tex.ground = canvasTex(128, 128, paintGround, [160 / 3.8, 260 / 3.8])
    tex.track = canvasTex(256, 256, paintTrack, [1, 260 / 6])
    tex.sun = canvasTex(512, 512, paintSun)
    tex.skyline = canvasTex(1024, 128, paintSkyline)
    tex.shadow = canvasTex(128, 128, paintShadow)

    const ground = new THREE.Mesh(geo.plane, new THREE.MeshLambertMaterial({ map: tex.ground }))
    ground.rotation.x = -Math.PI / 2; ground.scale.set(160, 260, 1); ground.position.set(0, -0.01, -110)
    scene.add(ground)
    const track = new THREE.Mesh(geo.plane, new THREE.MeshLambertMaterial({ map: tex.track }))
    track.rotation.x = -Math.PI / 2; track.scale.set(LANE * 3 + 0.6, 260, 1); track.position.set(0, 0, -110)
    scene.add(track); mats.ground = ground.material; mats.track = track.material

    sun = new THREE.Mesh(geo.plane, new THREE.MeshBasicMaterial({ map: tex.sun, transparent: true, fog: false, depthWrite: false }))
    sun.scale.set(70, 70, 1); sun.position.set(0, 13, -175); sun.renderOrder = -2
    scene.add(sun)
    skyline = new THREE.Mesh(geo.plane, new THREE.MeshBasicMaterial({ map: tex.skyline, transparent: true, fog: false, depthWrite: false }))
    skyline.scale.set(420, 26, 1); skyline.position.set(0, 9, -168); skyline.renderOrder = -1
    scene.add(skyline)

    // player: coral cube with white edges, blob shadow, floor trail
    mats.player = new THREE.MeshStandardMaterial({ color: CORAL, roughness: 0.35, metalness: 0.05, emissive: CORAL, emissiveIntensity: 0.22 })
    player = new THREE.Mesh(geo.box, mats.player)
    playerEdges = new THREE.LineSegments(geo.edges, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 }))
    player.add(playerEdges)
    player.scale.setScalar(0.9)
    scene.add(player)
    shadow = new THREE.Mesh(geo.plane, new THREE.MeshBasicMaterial({ map: tex.shadow, transparent: true, depthWrite: false }))
    shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.02
    scene.add(shadow)
    mats.trail = new THREE.MeshBasicMaterial({ color: CORAL, transparent: true, depthWrite: false, opacity: 0.4 })
    for (let i = 0; i < 16; i++) {
      const m = new THREE.Mesh(geo.plane, mats.trail.clone())
      m.rotation.x = -Math.PI / 2; m.position.set(0, 0.015, 0.52 + i * 0.2)
      scene.add(m); trail.push({ mesh: m, x: 0 })
    }

    // side towers (recycled), neon edges in dark mode
    mats.tower = new THREE.MeshLambertMaterial({ color: p.tower })
    mats.towerLine = new THREE.LineBasicMaterial({ color: p.towerLine, transparent: true, opacity: 0.8 })
    let s = 11
    const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647 }
    for (let side = -1; side <= 1; side += 2) {
      for (let i = 0; i < 22; i++) {
        const w = 1.6 + rnd() * 2.6, h = 1.5 + rnd() * 9, d = 2 + rnd() * 3
        const m = new THREE.Mesh(geo.box, mats.tower)
        m.scale.set(w, h, d)
        m.position.set(side * (LANE * 1.5 + 2.6 + rnd() * 6 + w / 2), h / 2, 8 - i * 7.6 - rnd() * 2)
        m.add(new THREE.LineSegments(geo.edges, mats.towerLine))
        scene.add(m); towers.push(m)
      }
    }

    // obstacle materials per zone (lazy)
    mats.edge = new THREE.LineBasicMaterial({ color: p.edge, transparent: true, opacity: p.edgeOp })
    mats.gem = new THREE.MeshStandardMaterial({ color: '#ffc53d', emissive: '#ffb020', emissiveIntensity: 0.55, roughness: 0.2, metalness: 0.3, flatShading: true })
    mats.zone = {}
    mats.debris = new THREE.MeshStandardMaterial({ color: CORAL, emissive: CORAL, emissiveIntensity: 0.3, roughness: 0.4, transparent: true })

    resize()
    const ro = new ResizeObserver(() => { resize(); if (!raf) draw() })
    ro.observe(app)
    cleanups.push(() => ro.disconnect())
    cleanups.push(() => {
      cancelAnimationFrame(raf); raf = 0
      try {
        scene.traverse((o) => { if (o.material) { (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose?.()) } })
        Object.values(geo).forEach((g) => g.dispose?.())
        Object.values(tex).forEach((t) => t.dispose?.())
        Object.values(mats.zone).forEach((z) => { z.block.dispose(); z.bar.dispose() })
        renderer.dispose()
      } catch {}
    })
  }
  function zoneMats(z) {
    const k = z % ZONES.length
    if (!mats.zone[k]) {
      const c = new THREE.Color(ZONES[k].c)
      const em = pal().blockEm
      mats.zone[k] = {
        block: new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: em, roughness: 0.45, metalness: 0.05 }),
        bar: new THREE.MeshStandardMaterial({ color: '#ffb020', emissive: '#ff9500', emissiveIntensity: em + 0.1, roughness: 0.4 })
      }
    }
    return mats.zone[k]
  }
  function retheme() {
    if (!renderer) return
    const p = pal()
    fog.color.set(p.horizon)
    mats.hemi.color.set(p.hemi[0]); mats.hemi.groundColor.set(p.hemi[1]); mats.hemi.intensity = p.hemi[2]
    mats.tower.color.set(p.tower); mats.towerLine.color.set(p.towerLine)
    mats.edge.color.set(p.edge); mats.edge.opacity = p.edgeOp
    for (const k in mats.zone) { mats.zone[k].block.emissiveIntensity = p.blockEm; mats.zone[k].bar.emissiveIntensity = p.blockEm + 0.1 }
    for (const t of Object.values(tex)) repaint(t)
    for (const tr of trail) tr.mesh.material.blending = isDark() ? THREE.AdditiveBlending : THREE.NormalBlending
  }
  function resize() {
    const w = app.clientWidth || 1, h = app.clientHeight || 1
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    // keep the three lanes (plus a margin) in view at the player's depth, whatever the aspect
    const halfW = LANE * 1.5 + 0.95
    camDist = Math.max(6.4, Math.min(11, halfW / (Math.tan((FOV * Math.PI) / 360) * camera.aspect)))
    camera.updateProjectionMatrix()
    placeCamera(0)
    camera.updateMatrixWorld()
    // horizon height on screen → the CSS sky gradient meets the fog exactly there
    const v = new THREE.Vector3(0, camera.position.y, -2000).project(camera)
    horizonFrac = Math.max(0.05, Math.min(0.9, (1 - v.y) / 2))
    paintSky()
    fxCanvas.width = Math.round(w * dpr); fxCanvas.height = Math.round(h * dpr)
  }
  function placeCamera(dt) {
    camX += (px * 0.42 - camX) * Math.min(1, dt * 6)
    let sx = 0, sy = 0
    if (shake > 0 && !reduced) { sx = (Math.random() - 0.5) * shake * 0.6; sy = (Math.random() - 0.5) * shake * 0.6 }
    const camY = 3.1 + camDist * 0.13
    camera.position.set(camX + sx, camY + sy, camDist)
    camera.lookAt(camX * 0.5, 1.75, -10)
  }
  function draw() { if (!renderer) return; renderer.render(scene, camera) }

  // ───────────────────────── obstacles ─────────────────────────
  function take(kind, z) {
    let mesh = pool[kind].pop()
    const zm = zoneMats(z)
    if (!mesh) {
      if (kind === 'gem') mesh = new THREE.Mesh(geo.gem, mats.gem)
      else { mesh = new THREE.Mesh(geo.box, zm.block); mesh.add(new THREE.LineSegments(geo.edges, mats.edge)) }
      scene.add(mesh)
    }
    mesh.visible = true
    if (kind === 'block') { mesh.material = zm.block; mesh.scale.set(BLOCK, BLOCK, BLOCK) }
    if (kind === 'bar') { mesh.material = zm.bar; mesh.scale.set(LANE * 0.94, BAR_H, 0.42) }
    if (kind === 'gem') mesh.scale.setScalar(1)
    return mesh
  }
  function release(o) { o.mesh.visible = false; pool[o.kind].push(o.mesh) }
  function add(kind, l, z, y = 0) {
    const mesh = take(kind, zone)
    const o = { kind, lane: l, z, y, mesh, spin: Math.random() * 6 }
    place(o)
    obs.push(o)
    return o
  }
  function place(o) {
    const x = laneX(o.lane)
    if (o.kind === 'block') o.mesh.position.set(x, BLOCK / 2, o.z)
    else if (o.kind === 'bar') o.mesh.position.set(x, BAR_H / 2, o.z)
    else o.mesh.position.set(x, 0.75 + o.y, o.z)
  }
  function clearObs() { for (const o of obs) release(o); obs = [] }
  const rl = () => Math.floor(Math.random() * 3)
  function gemLine(l, z, n = 4, arcOver = false) {
    for (let i = 0; i < n; i++) {
      const y = arcOver ? Math.sin((i / (n - 1)) * Math.PI) * 1.3 : 0
      add('gem', l, z - i * 2.4, y)
    }
  }
  function spawnPattern(z) {
    const d = phase === 'title' ? 900 : dist
    const roll = Math.random()
    const allowBar = d > 220, allowMix = d > 480, allowZig = d > 760
    let kind = 'one'
    if (allowZig && roll > 0.82) kind = 'zig'
    else if (allowMix && roll > 0.66) kind = 'mix'
    else if (allowBar && roll > 0.5) kind = 'bar'
    else if (roll > (d > 120 ? 0.22 : 0.6)) kind = 'two'
    if (kind === 'one') {
      const a = rl(); add('block', a, z)
      if (Math.random() < 0.55) gemLine((a + 1 + Math.floor(Math.random() * 2)) % 3, z + 2.4)
    } else if (kind === 'two') {
      const free = rl()
      for (let l = 0; l < 3; l++) if (l !== free) add('block', l, z)
      if (Math.random() < 0.6) gemLine(free, z + 3.6, 3)
    } else if (kind === 'bar') {
      for (let l = 0; l < 3; l++) add('bar', l, z)
      if (Math.random() < 0.7) gemLine(rl(), z + 3.6, 4, true)
    } else if (kind === 'mix') {
      const a = rl()
      for (let l = 0; l < 3; l++) add(l === a ? 'block' : 'bar', l, z)
    } else {
      const a = rl(), b = (a + 1 + Math.floor(Math.random() * 2)) % 3
      add('block', a, z); add('block', b, z - 7)
      gemLine(3 - a - b, z + 1, 4)
    }
  }

  // ───────────────────────── flow ─────────────────────────
  function resetRun(demo) {
    clearObs()
    for (const d of debris) { scene.remove(d.mesh); d.mesh.material.dispose() }
    debris = []
    lane = 1; px = 0; py = 0; vy = 0; rollZ = rollTarget = 0; spinX = spinTarget = 0; onGround = true
    speed = BASE_SPEED; runT = 0; dist = 0; nextAt = demo ? 18 : 42; gems = 0; alive = true; topMul = 1; gemStreak = 0
    setZone(0, false)
    player.visible = true; shadow.visible = true; player.rotation.set(0, 0, 0)
    for (const t of trail) { t.x = 0; t.mesh.visible = true }
    // pre-fill the demo so the title screen is busy from the first frame
    if (demo) { for (let z = -24; z > SPAWN_Z; z -= 18) spawnPattern(z) }
  }
  function setZone(z, announce) {
    if (z === zone && !announce) { applyCss(); return }
    zone = z
    applyCss()
    if (tex.track) repaint(tex.track)
    if (announce) {
      toastEl.querySelector('b').textContent = `Zone ${z + 1}`
      toastEl.querySelector('span').textContent = ZONES[z % ZONES.length].name
      toastEl.classList.remove('show'); void toastEl.offsetWidth; toastEl.classList.add('show')
      sndZone()
      try { navigator.vibrate?.([12, 40, 12]) } catch {}
    }
  }
  function titleSub() {
    if (best.score) {
      const n = stats.played
      return `Best <b>${fmt(best.score)}</b> · ${fmt(n)} ${n === 1 ? 'run' : 'runs'} · ${fmt(stats.gems)} gems`
    }
    return 'Dodge the blocks, jump the bars,<br>grab the gems. It only gets faster.'
  }
  function showTitle() {
    phase = 'title'
    resetRun(true)
    subEl.innerHTML = titleSub()
    slotEl.innerHTML = storeOk ? '' : '<div class="note">Saved scores unavailable <button data-retry-store>Retry</button></div>'
    titleEl.classList.remove('hide'); demoEl.classList.remove('hide')
    hud.classList.add('hide'); card.classList.remove('show'); coachEl.classList.add('hide')
    kick()
  }
  function startGame() {
    ensureAudio()
    resetRun(false)
    phase = 'playing'
    titleEl.classList.add('hide'); demoEl.classList.add('hide'); card.classList.remove('show')
    hud.classList.remove('hide')
    scoreEl.textContent = '0'; gemsTx.textContent = '0'
    coachUntil = performance.now() + 4200
    coachEl.classList.toggle('hide', stats.played > 4)
    updateHud(true)
    kick()
  }
  let lastHud = -1
  function updateHud(force) {
    const s = score()
    if (s !== lastHud || force) { lastHud = s; scoreEl.textContent = fmt(s) }
    const mul = speed / BASE_SPEED
    speedTx.textContent = `×${mul.toFixed(1)}`
    speedBar.style.width = `${Math.round(((speed - BASE_SPEED) / (MAX_SPEED - BASE_SPEED)) * 100)}%`
  }
  function steer(dir) {
    if (!alive) return
    const nl = Math.max(0, Math.min(2, lane + dir))
    if (nl === lane) { shake = Math.max(shake, 0.12); return }
    lane = nl
    rollTarget -= dir * (Math.PI / 2)
    if (phase === 'playing') { sndLane(); hideCoach() }
  }
  function jump() {
    if (!alive || !onGround) return
    vy = JUMP_V; onGround = false
    spinTarget -= Math.PI / 2
    if (phase === 'playing') { sndJump(); hideCoach() }
  }
  function hideCoach() { if (coachUntil) { coachUntil = 0; coachEl.classList.add('hide') } }
  function crash() {
    alive = false
    crashAt = performance.now()
    shake = 1
    player.visible = false; shadow.visible = false
    for (const t of trail) t.mesh.visible = false
    burst(px, py + 0.45, 0)
    if (phase === 'playing') {
      sndCrash()
      try { navigator.vibrate?.(60) } catch {}
      gameOver()
    } else demoResetAt = crashAt + 1100
  }
  function burst(x, y, z) {
    const n = reduced ? 8 : 18
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(geo.mini, mats.debris.clone())
      m.position.set(x + (Math.random() - 0.5) * 0.7, y + (Math.random() - 0.5) * 0.7, z + (Math.random() - 0.5) * 0.7)
      scene.add(m)
      const a = Math.random() * Math.PI * 2
      debris.push({ mesh: m, vx: Math.cos(a) * (2 + Math.random() * 4), vy: 3 + Math.random() * 7, vz: Math.sin(a) * 3 + 3 + Math.random() * 4, rx: (Math.random() - 0.5) * 12, rz: (Math.random() - 0.5) * 12, t: 0 })
    }
  }
  function gameOver() {
    phase = 'over'
    overAt = performance.now()
    hud.classList.add('hide'); coachEl.classList.add('hide')
    const s = score()
    const isBest = s > best.score
    const meters = Math.floor(dist)
    topMul = Math.max(topMul, speed / BASE_SPEED)
    stats = { played: stats.played + 1, meters: stats.meters + meters, gems: stats.gems + gems, topSpeed: Math.max(stats.topSpeed, Math.round(topMul * 10) / 10) }
    runs = [...runs, { s, m: meters, g: gems, at: Date.now() }].slice(-20)
    put('stats', stats); put('runs', { items: runs })
    const prevBest = best.score
    if (isBest) { best = { score: s, at: Date.now() }; put('best', best); setTimeout(() => confetti(), 520) }
    showCard(s, meters, isBest, prevBest)
    leaderboard()
  }
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  function showCard(s, meters, isBest, prevBest) {
    const recent = runs.slice(-12)
    const max = Math.max(1, ...recent.map((r) => r.s))
    const avg = recent.length ? recent.reduce((a, r) => a + r.s, 0) / recent.length : 0
    const bestIdx = recent.reduce((bi, r, i) => (r.s > recent[bi].s ? i : bi), 0)
    const bars = recent.map((r, i) => `<i class="${i === recent.length - 1 ? 'now' : i === bestIdx ? 'best' : ''}" style="height:${Math.max(8, Math.round((r.s / max) * 100))}%;animation-delay:${i * 30}ms"></i>`).join('')
    const head = isBest && s > 0 ? (prevBest ? `+${fmt(s - prevBest)} on your best` : 'First record set') : (best.score - s > 0 ? `${fmt(best.score - s)} short of your best` : 'Run over')
    card.innerHTML = `<div class="grab"></div>
<div class="hd"><h2>${isBest && s > 0 ? 'New best!' : 'Crashed!'}</h2>${isBest && s > 0 ? '<span class="badge">RECORD</span>' : `<span style="font-size:13px;font-weight:700;color:var(--mu)">${esc(head)}</span>`}</div>
<div class="row"><div class="big hi"><span>Score</span><b>${fmt(s)}</b></div><div class="big"><span>Best</span><b>${fmt(best.score)}</b></div></div>
<div class="facts"><div><span>Distance</span><b>${fmt(meters)} m</b></div><div><span>Gems</span><b>${fmt(gems)}</b></div><div><span>Top speed</span><b>×${topMul.toFixed(1)}</b></div></div>
${recent.length > 1 ? `<div class="runs"><h3>Recent runs <em>avg ${fmt(avg)}</em></h3><div class="bars">${bars}</div></div>` : ''}
<button class="play" data-again>Run again</button>
<div class="lb" hidden></div>`
    setTimeout(() => { if (phase === 'over') card.classList.add('show') }, 560)
  }
  async function leaderboard() {
    try {
      if (best.score > 0) await ctx.usage?.record?.({ score: best.score })
      const rows = await ctx.usage?.list?.({ limit: 100 })
      if (!Array.isArray(rows) || !rows.length || phase !== 'over') return
      const top = rows.filter((r) => Number.isFinite(r?.data?.score)).sort((a, b) => b.data.score - a.data.score).slice(0, 10)
      if (!top.length) return
      const el = card.querySelector('.lb')
      if (!el) return
      el.innerHTML = `<h3>Leaderboard</h3><ol>${top.map((r, i) => `<li class="${r.userId && r.userId === ctx.user?.id ? 'me' : ''}"><i>${i + 1}</i><span>${esc(r.name || r.username || 'Player')}</span><b>${fmt(r.data.score)}</b></li>`).join('')}</ol>`
      el.hidden = false
    } catch {}
  }

  // ───────────────────────── input ─────────────────────────
  let gest = null
  app.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return
    if (e.target.closest('.card') || e.target.closest('.mute') || e.target.closest('.note')) return
    if (phase === 'loading') return
    if (pauseEl.classList.contains('show')) { resume(); return }
    if (phase === 'title') { startGame(); return }
    if (phase === 'over') { if (performance.now() - overAt > 1100) startGame(); return }
    ensureAudio()
    gest = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), used: false }
  })
  app.addEventListener('pointermove', (e) => {
    if (!gest || e.pointerId !== gest.id || phase !== 'playing') return
    const dx = e.clientX - gest.x, dy = e.clientY - gest.y
    const TH = 26
    if (Math.abs(dx) > TH && Math.abs(dx) > Math.abs(dy) * 0.9) { steer(dx > 0 ? 1 : -1); gest.x = e.clientX; gest.y = e.clientY; gest.used = true }
    else if (dy < -TH && -dy > Math.abs(dx)) { jump(); gest.x = e.clientX; gest.y = e.clientY; gest.used = true }
  })
  const endGesture = (e) => {
    if (!gest || e.pointerId !== gest.id) return
    const g = gest; gest = null
    if (g.used || phase !== 'playing' || performance.now() - g.t > 320) return
    // a plain tap: sides switch lanes, the middle jumps
    const r = app.getBoundingClientRect(), fx = (e.clientX - r.left) / r.width
    if (fx < 0.33) steer(-1); else if (fx > 0.67) steer(1); else jump()
  }
  app.addEventListener('pointerup', endGesture)
  app.addEventListener('pointercancel', () => { gest = null })
  card.addEventListener('click', (e) => { if (e.target.closest('[data-again]')) startGame() })
  slotEl.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-retry-store]')) return
    e.stopPropagation()
    slotEl.innerHTML = '<div class="note">Loading…</div>'
    await loadSaved()
    subEl.innerHTML = titleSub()
    slotEl.innerHTML = storeOk ? '' : '<div class="note">Still unavailable <button data-retry-store>Retry</button></div>'
  })
  slotEl.addEventListener('pointerdown', (e) => { if (e.target.closest('.note')) e.stopPropagation() })
  const onKey = (e) => {
    if (phase === 'loading') return
    const k = e.code
    if (phase === 'playing') {
      if (k === 'ArrowLeft' || k === 'KeyA') { e.preventDefault(); steer(-1) }
      else if (k === 'ArrowRight' || k === 'KeyD') { e.preventDefault(); steer(1) }
      else if (k === 'ArrowUp' || k === 'KeyW' || k === 'Space') { e.preventDefault(); jump() }
    } else if ((k === 'Space' || k === 'Enter') && (phase === 'title' || (phase === 'over' && performance.now() - overAt > 1100))) { e.preventDefault(); startGame() }
  }
  window.addEventListener('keydown', onKey)
  cleanups.push(() => window.removeEventListener('keydown', onKey))

  // ───────────────────────── autopilot (demo + harness hook) ─────────────────────────
  function autopilot() {
    const look = speed * 0.62 + 4
    const danger = [Infinity, Infinity, Infinity]
    let barAhead = Infinity
    for (const o of obs) {
      const ahead = -o.z
      if (ahead < -0.8 || ahead > look + 10) continue
      if (o.kind === 'block') danger[o.lane] = Math.min(danger[o.lane], ahead)
      if (o.kind === 'bar' && o.lane === lane && ahead > 0) barAhead = Math.min(barAhead, ahead)
    }
    if (barAhead < speed * 0.2 + 1.3 && barAhead > 0.6 && onGround) jump()
    if (danger[lane] < look) {
      let bestL = lane, bestD = danger[lane]
      for (const l of [lane - 1, lane + 1, lane - 2, lane + 2]) {
        if (l < 0 || l > 2) continue
        // a two-lane move must pass a clear middle lane
        if (Math.abs(l - lane) === 2 && danger[1] < speed * 0.3 + 1.5) continue
        if (danger[l] > bestD + 0.5) { bestD = danger[l]; bestL = l }
      }
      if (bestL !== lane && Math.abs(px - laneX(lane)) < 0.5) steer(Math.sign(bestL - lane))
    }
  }

  // ───────────────────────── confetti (2D overlay, driven by the main loop) ─────────────────────────
  let parts = []
  let fxDirty = false
  function confetti() {
    if (reduced || ctx.paused) return
    const w = app.clientWidth, h = app.clientHeight
    const cols = ['#ffc53d', CORAL, '#7c5cff', '#12b5a6', '#ffffff', '#ff9500']
    for (let i = 0; i < 140; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2
      const sp = 9 * (0.45 + Math.random() * 0.75)
      parts.push({ x: w / 2, y: h * 0.3, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.4, w: 5 + Math.random() * 5, h: 8 + Math.random() * 6, c: cols[i % cols.length], life: 0, max: 90 + Math.random() * 60, sq: i % 3 === 0 })
    }
    kick()
  }
  function stepConfetti(k) {
    const g = fxCanvas.getContext('2d')
    const dpr = fxCanvas.width / Math.max(1, app.clientWidth)
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, app.clientWidth, app.clientHeight)
    parts = parts.filter((p) => (p.life += k) < p.max)
    for (const p of parts) {
      p.vy += 0.22 * k; p.vx *= Math.pow(0.985, k); p.vy *= Math.pow(0.99, k)
      p.x += p.vx * k; p.y += p.vy * k; p.r += p.vr * k
      g.globalAlpha = Math.min(1, (p.max - p.life) / 25)
      g.save(); g.translate(p.x, p.y); g.rotate(p.r)
      g.fillStyle = p.c
      if (p.sq) g.fillRect(-4, -4, 8, 8)
      else { const s = Math.abs(Math.cos(p.r * 2)); g.fillRect(-p.w / 2, (-p.h / 2) * s, p.w, p.h * s + 1) }
      g.restore()
    }
    g.globalAlpha = 1
  }

  // ───────────────────────── simulation ─────────────────────────
  const approach = (cur, to, dt, rate) => (Math.abs(to - cur) < 0.0005 ? to : cur + (to - cur) * Math.min(1, dt * rate))
  function step(dt) {
    const moving = phase === 'title' || (phase === 'playing' && alive)
    if (moving && alive) {
      if (phase === 'playing') {
        runT += dt
        speed = BASE_SPEED + (MAX_SPEED - BASE_SPEED) * (1 - Math.exp(-runT / 65))
        topMul = Math.max(topMul, speed / BASE_SPEED)
      } else speed = 15
      if (phase === 'title' || window.__cdAuto) autopilot()
    } else speed = approach(speed, 0, dt, 5)
    const dz = speed * dt
    if (alive || speed > 0.05) {
      dist += alive ? dz : 0
      // scroll the world toward the camera
      for (const o of obs) { o.z += dz; o.mesh.position.z = o.z }
      for (const t of towers) { t.position.z += dz; if (t.position.z > 10) t.position.z -= 22 * 7.6 }
      tex.ground.offset.y = (tex.ground.offset.y + dz / 3.8) % 1
      tex.track.offset.y = (tex.track.offset.y + dz / 6) % 1
      if (alive && dist >= nextAt) {
        spawnPattern(SPAWN_Z)
        const gapT = Math.max(0.6, 1.05 - runT * 0.004) + Math.random() * 0.25
        nextAt = dist + Math.max(15, speed * gapT)
      }
    }
    // zone changes
    if (phase === 'playing' && alive) { const z = Math.floor(dist / ZONE_LEN); if (z !== zone) setZone(z, true) }
    // player
    const tx = laneX(lane)
    px = approach(px, tx, dt, 16)
    if (!onGround) { vy -= GRAV * dt; py += vy * dt; if (py <= 0) { py = 0; vy = 0; onGround = true; squashT = 0 } }
    rollZ = approach(rollZ, rollTarget, dt, 16)
    spinX = approach(spinX, spinTarget, dt, onGround ? 18 : 7)
    if (player.visible) {
      let sq = 1
      if (squashT < 1) { squashT += dt / 0.16; sq = 0.84 + 0.16 * Math.min(1, squashT) }
      player.position.set(px, 0.45 * sq + py, 0)
      player.scale.set(0.9 * (2 - sq), 0.9 * sq, 0.9 * (2 - sq))
      player.rotation.set(spinX, 0, rollZ)
      shadow.position.x = px
      const sh = Math.max(0.35, 1 - py / 2.4)
      shadow.scale.set(1.5 * sh, 1.5 * sh, 1); shadow.material.opacity = sh
      // trail: delayed copies of the lateral position
      for (let i = trail.length - 1; i > 0; i--) trail[i].x = trail[i - 1].x
      trail[0].x = px
      for (let i = 0; i < trail.length; i++) {
        const t = trail[i], f = 1 - i / trail.length
        t.mesh.position.x = t.x
        t.mesh.scale.set(0.72 * f + 0.06, 0.2, 1)
        t.mesh.material.opacity = (isDark() ? 0.5 : 0.3) * f * f * Math.min(1, speed / 14)
      }
    }
    // collisions + recycling
    if (alive) {
      const pz = 0, half = 0.42
      for (const o of obs) {
        if (o.kind === 'gem') {
          if (o.hit) continue
          o.spin += dt * 3.5
          o.mesh.rotation.y = o.spin
          o.mesh.position.y = 0.75 + o.y + Math.sin(o.spin * 1.3) * 0.08
          if (Math.abs(o.z - pz) < 0.75 && Math.abs(laneX(o.lane) - px) < 0.85 && Math.abs(o.mesh.position.y - (py + 0.45)) < 1.0) collect(o)
          continue
        }
        const dx = Math.abs(laneX(o.lane) - px)
        if (o.kind === 'block') {
          if (Math.abs(o.z - pz) < BLOCK / 2 + half - 0.06 && dx < BLOCK / 2 + half - 0.08 && py < BLOCK - 0.05) { crash(); break }
        } else if (Math.abs(o.z - pz) < 0.21 + half - 0.04 && dx < (LANE * 0.94) / 2 + half - 0.12 && py < BAR_H - 0.04) { crash(); break }
      }
    }
    // collected gems pop
    for (const o of obs) if (o.hit) { o.hitT += dt / 0.22; o.mesh.scale.setScalar(Math.max(0.01, 1 + o.hitT * 0.6 - o.hitT * o.hitT * 1.4)); o.mesh.position.y += dt * 5; if (o.hitT >= 1) o.dead = true }
    if (obs.some((o) => o.z > 9 || o.dead)) { obs = obs.filter((o) => { if (o.z > 9 || o.dead) { release(o); return false } return true }) }
    // debris
    for (const d of debris) {
      d.t += dt
      d.vy -= 22 * dt
      d.mesh.position.x += d.vx * dt; d.mesh.position.y += d.vy * dt; d.mesh.position.z += (d.vz + speed * 0.4) * dt
      if (d.mesh.position.y < 0.15) { d.mesh.position.y = 0.15; d.vy = Math.abs(d.vy) * 0.35; d.vx *= 0.7; d.vz *= 0.7 }
      d.mesh.rotation.x += d.rx * dt; d.mesh.rotation.z += d.rz * dt
      d.mesh.material.opacity = Math.max(0, 1 - Math.max(0, d.t - 0.9) / 0.6)
    }
    if (debris.some((d) => d.t > 1.5)) debris = debris.filter((d) => { if (d.t > 1.5) { scene.remove(d.mesh); d.mesh.material.dispose(); return false } return true })
    shake = Math.max(0, shake - dt * 2.6)
    // demo: respawn after a crash
    if (phase === 'title' && !alive && performance.now() > demoResetAt) resetRun(true)
    if (phase === 'playing') {
      updateHud(false)
      if (coachUntil && performance.now() > coachUntil) hideCoach()
      if (gemStreak && performance.now() - gemStreakAt > 1500) gemStreak = 0
    }
  }
  let squashT = 1
  function collect(o) {
    o.hit = true; o.hitT = 0
    if (phase !== 'playing') return
    gems++; gemStreak++; gemStreakAt = performance.now()
    gemsTx.textContent = fmt(gems)
    if (!reduced) { gemsEl.classList.remove('bump'); void gemsEl.offsetWidth; gemsEl.classList.add('bump') }
    sndGem()
  }

  // ───────────────────────── the loop ─────────────────────────
  const busy = () => phase === 'playing' || phase === 'title' || debris.length > 0 || shake > 0 || parts.length > 0 || speed > 0.05 || fxDirty
  function loop(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000))
    lastFrame = now
    // fixed sub-steps so fast blocks never tunnel through the cube
    const n = Math.ceil(dt / (1 / 120))
    for (let i = 0; i < n; i++) step(dt / n)
    placeCamera(dt)
    draw()
    if (parts.length || fxDirty) { stepConfetti(Math.min(3, dt * 60)); fxDirty = parts.length > 0 }
    raf = busy() && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  function kick() {
    if (raf || ctx.paused || !renderer) return
    lastFrame = performance.now()
    raf = requestAnimationFrame(loop)
  }

  // ───────────────────────── lifecycle ─────────────────────────
  function resume() {
    pauseEl.classList.remove('show')
    kick()
  }
  cleanups.push(ctx.onPause(() => {
    app.classList.add('paused')
    cancelAnimationFrame(raf); raf = 0
    if (phase === 'playing' && alive) pauseEl.classList.add('show')
    try { actx?.suspend() } catch {}
  }))
  cleanups.push(ctx.onResume(() => {
    app.classList.remove('paused')
    if (!pauseEl.classList.contains('show')) kick()
    else draw()
  }))
  cleanups.push(ctx.onThemeChange(() => { applyCss(); retheme(); if (!raf) draw() }))
  if (ctx.paused) app.classList.add('paused')

  // ───────────────────────── boot ─────────────────────────
  async function boot() {
    loadEl.innerHTML = '<h1 class="word"><span>Cube</span><span>Dash</span></h1><div class="bar"><i></i></div>'
    loadEl.style.display = ''
    try {
      const [three] = await Promise.all([import('https://esm.sh/three@0.160.0'), loadSaved()])
      THREE = three
      if (!renderer) { setup(); retheme() }
      loadEl.style.display = 'none'
      showTitle()
    } catch (err) {
      loadEl.innerHTML = `<h1 class="word"><span>Cube</span><span>Dash</span></h1><p>Couldn't load the 3D engine. Check your connection and try again.</p><button class="play" data-retry>Retry</button>`
      loadEl.querySelector('[data-retry]').addEventListener('click', (e) => { e.stopPropagation(); boot() }, { once: true })
    }
  }
  applyCss()
  await boot()
}
