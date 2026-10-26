// nexow:mobile-ready
// Tilt Maze 3D — tilt a toy labyrinth to roll a marble into the glowing goal (three.js).
// Drag anywhere to tilt the board (a little joystick appears under your finger), or turn on
// "Tilt phone" to steer with the device's motion sensors where the host allows them.
// 40 hand-seeded mazes that grow from 5x7 to 10x14, with traps (holes) from level 4 that
// sit exactly where an overshoot would carry the marble. Stars against a par time.
// A self-playing demo marble rolls behind the title so the first launch is alive.
//
// STORAGE
//   ctx.store  lvl:<n> -> { stars, ms, falls, at }   one record per cleared level (best kept)
//              stats   -> { wins, falls, ms }        totals, one write per cleared level
//   ctx.state  muted, level (last level opened), hint (drag hint dismissed).
//              `autopilot` (bool) is a harness-only hook: the marble solves the level itself.
// Leaderboard (total stars) through ctx.usage only when it resolves with rows (published).
// One rAF loop: runs while the marble or the board moves, on the title demo (~30 fps) and
// while effects play; idle otherwise, parked when ctx.paused.

export async function render(ctx) {
  const mount = ctx.mount
  mount.classList.add('tm')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })
  // every one-shot timeout goes through later() so cleanup can clear the stragglers
  const timeouts = new Set()
  const later = (fn, ms) => { const id = setTimeout(() => { timeouts.delete(id); fn() }, ms); timeouts.add(id); return id }
  cleanups.push(() => { for (const id of timeouts) clearTimeout(id); timeouts.clear() })
  const LEVELS = 40
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const fmtTime = (ms) => { const s = Math.max(0, ms) / 1000; const m = Math.floor(s / 60); const r = s - m * 60; return `${m}:${r < 10 ? '0' : ''}${r.toFixed(1)}` }
  const NUM = new Intl.NumberFormat('en-US')

  // ───────────────────────── styles + DOM shell (before any await) ─────────────────────────
  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Rounded", "SF Pro Display", Inter, system-ui, sans-serif'
  const style = document.createElement('style')
  style.textContent = `
#root.tm{overflow:hidden!important;padding-bottom:0!important}
#root #tm-root{position:relative;height:100%;min-height:0;width:100%;overflow:hidden!important;font-family:${FONT};color:var(--tx);font-variant-numeric:tabular-nums;-webkit-tap-highlight-color:transparent;-webkit-font-smoothing:antialiased;-webkit-user-select:none;user-select:none;background:var(--bg)}
#root #tm-root *{max-width:none!important;box-sizing:border-box;overflow-wrap:normal!important}
#root #tm-root canvas,#root #tm-root svg{max-height:none!important;max-width:none!important}
#tm-root{--ac:#7c5cff;--ac2:#b06bff;--goal:#19d39b;--ball:#ff5a5f}
#tm-root.light{--bg:radial-gradient(120% 70% at 50% 38%,#ffffff 0%,#f1edff 45%,#ddd4ff 100%);--tx:#1d1640;--mu:#6e6893;--card:#ffffff;--sf2:#f2efff;--line:rgba(124,92,255,.14);--glass:rgba(255,255,255,.72);--sh:0 1px 2px rgba(40,20,120,.06),0 18px 40px -16px rgba(60,30,160,.35)}
#tm-root.dark{--bg:radial-gradient(120% 70% at 50% 38%,#271d5c 0%,#140f33 50%,#09071a 100%);--tx:#f1eeff;--mu:#a59fcc;--card:#1a1438;--sf2:rgba(255,255,255,.06);--line:rgba(255,255,255,.1);--glass:rgba(30,24,66,.66);--sh:0 18px 40px -18px rgba(0,0,0,.7)}
#tm-root button{min-height:0;min-width:0;font:inherit;font-size:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;touch-action:manipulation;white-space:nowrap;transition:transform .14s ease,opacity .25s,background .2s}
#tm-root button:active{transform:scale(.94)}
#tm-root button:focus:not(:focus-visible){outline:none}
#tm-root h1,#tm-root h2,#tm-root h3,#tm-root p{margin:0}
#tm-root .gl{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none}
#tm-root .fx{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:6}
#tm-root .ib{width:44px;height:44px;border-radius:15px;display:grid;place-items:center;background:var(--glass);border:1px solid var(--line);box-shadow:var(--sh);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px)}
#tm-root .ib svg{width:21px;height:21px}
#tm-root .ib.on{background:var(--ac);color:#fff;border-color:transparent}
#tm-root .hud{position:absolute;left:0;right:0;top:0;z-index:4;display:flex;align-items:flex-start;gap:8px;padding:max(12px,env(safe-area-inset-top)) 16px 0;pointer-events:none;transition:opacity .3s,transform .35s cubic-bezier(.2,.8,.2,1)}
#tm-root .hud>*{pointer-events:auto}
#tm-root .hud.hide{opacity:0;transform:translateY(-14px);pointer-events:none}
#tm-root .hud.hide>*{pointer-events:none}
#tm-root .mid{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;padding-top:1px;pointer-events:none}
#tm-root .lvl{font-size:12px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--ac)}
#tm-root.dark .lvl{color:#b9a8ff}
#tm-root .clock{font-size:34px;font-weight:800;letter-spacing:-.03em;line-height:1.05}
#tm-root .par{display:flex;align-items:center;gap:6px;margin-top:2px;font-size:13px;font-weight:700;color:var(--mu)}
#tm-root .par i{display:flex;gap:1px;font-style:normal}
#tm-root .par svg{width:13px;height:13px}
#tm-root .st-on{color:#ffb41f}
#tm-root .st-off{color:var(--line);opacity:1}
#tm-root.dark .st-off{color:rgba(255,255,255,.16)}
#tm-root .dock{position:absolute;left:16px;right:16px;bottom:max(16px,calc(env(safe-area-inset-bottom) + 8px));z-index:4;display:flex;gap:8px;transition:opacity .3s,transform .35s cubic-bezier(.2,.8,.2,1);pointer-events:none}
#tm-root .dock.hide{opacity:0;transform:translateY(14px)}
#tm-root .dock div{flex:1;min-width:0;padding:9px 12px;border-radius:16px;background:var(--glass);border:1px solid var(--line);box-shadow:var(--sh);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px)}
#tm-root .dock span{display:block;font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--mu)}
#tm-root .dock b{display:block;margin-top:1px;font-size:18px;font-weight:800;letter-spacing:-.02em;white-space:nowrap}
#tm-root .dock b.bad{color:#ff5a5f}
#tm-root .hint{position:absolute;left:50%;bottom:max(90px,calc(env(safe-area-inset-bottom) + 80px));z-index:4;transform:translateX(-50%);display:flex;align-items:center;gap:8px;height:42px;padding:0 16px 0 12px;border-radius:21px;background:var(--glass);border:1px solid var(--line);box-shadow:var(--sh);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);font-size:14.5px;font-weight:700;white-space:nowrap;pointer-events:none;transition:opacity .4s,transform .4s}
#tm-root .hint svg{width:20px;height:20px;color:var(--ac)}
#tm-root.dark .hint svg{color:#b9a8ff}
#tm-root .hint.hide{opacity:0;transform:translate(-50%,10px)}
#tm-root .joy{position:absolute;z-index:3;width:108px;height:108px;margin:-54px 0 0 -54px;border-radius:50%;border:2px solid color-mix(in srgb,var(--ac) 45%,transparent);background:color-mix(in srgb,var(--ac) 8%,transparent);pointer-events:none;opacity:0;transition:opacity .2s}
#tm-root .joy.show{opacity:1}
#tm-root .joy b{position:absolute;left:50%;top:50%;width:40px;height:40px;margin:-20px 0 0 -20px;border-radius:50%;background:color-mix(in srgb,var(--ac) 38%,transparent);border:2px solid color-mix(in srgb,var(--ac) 80%,#fff);box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 35%,transparent)}
#tm-root .toast{position:absolute;left:16px;right:16px;top:max(118px,calc(env(safe-area-inset-top) + 106px));z-index:7;margin:0 auto;width:fit-content;padding:11px 16px;border-radius:16px;background:var(--card);border:1px solid var(--line);box-shadow:var(--sh);font-size:14px;font-weight:650;line-height:1.35;text-align:center;opacity:0;transform:translateY(-8px);transition:opacity .25s,transform .25s;pointer-events:none}
#tm-root .toast.show{opacity:1;transform:none}
#tm-root .title{position:absolute;inset:0;z-index:4;display:flex;flex-direction:column;justify-content:space-between;padding:max(26px,calc(env(safe-area-inset-top) + 16px)) 16px max(16px,env(safe-area-inset-bottom));pointer-events:none;transition:opacity .35s}
#tm-root .title.hide{opacity:0}
#tm-root .title.hide *{pointer-events:none!important}
#tm-root.compact .title{padding-top:12px;padding-bottom:10px}
#tm-root.compact .word{font-size:28px}
#tm-root.compact .word sup{font-size:10px;padding:2px 5px}
#tm-root.compact .tag,#tm-root.compact .prog{display:none}
#tm-root.compact .panel{padding:10px;border-radius:22px}
#tm-root.compact .btn{min-height:48px;font-size:16px}
#tm-root .brand{text-align:center}
#tm-root .word{display:inline-flex;align-items:flex-start;gap:6px;font-size:46px;font-weight:900;letter-spacing:-.035em;line-height:1;background:linear-gradient(135deg,var(--ac) 10%,var(--ac2) 55%,#ff6f91);-webkit-background-clip:text;background-clip:text;color:transparent}
#tm-root .word sup{margin-top:3px;padding:3px 7px;border-radius:9px;background:var(--goal);color:#05372a;font-size:13px;font-weight:900;letter-spacing:.04em;-webkit-text-fill-color:#05372a}
#tm-root .tag{margin-top:9px;font-size:15px;font-weight:600;color:var(--mu);line-height:1.4}
#tm-root .panel{pointer-events:auto;padding:16px;border-radius:26px;background:var(--card);border:1px solid var(--line);box-shadow:var(--sh)}
#tm-root .prog{display:flex;align-items:center;gap:12px;margin-bottom:14px}
#tm-root .ring{position:relative;width:52px;height:52px;flex:none}
#tm-root .ring svg{width:52px;height:52px;transform:rotate(-90deg)}
#tm-root .ring b{position:absolute;inset:0;display:grid;place-items:center;font-size:14px;font-weight:800}
#tm-root .prog h3{font-size:17px;font-weight:800;letter-spacing:-.01em}
#tm-root .prog p{margin-top:2px;font-size:13.5px;font-weight:600;color:var(--mu)}
#tm-root .prog p svg{width:13px;height:13px;vertical-align:-1px;color:#ffb41f}
#tm-root .row2{display:flex;gap:10px}
#tm-root .btn{flex:1;min-height:54px;border-radius:18px;display:flex;align-items:center;justify-content:center;gap:8px;font-size:17px;font-weight:800;letter-spacing:-.01em}
#tm-root .btn svg{width:20px;height:20px}
#tm-root .btn.pri{background:linear-gradient(135deg,var(--ac),var(--ac2));color:#fff;box-shadow:0 10px 22px -8px color-mix(in srgb,var(--ac) 70%,transparent)}
#tm-root .btn.sec{flex:0 0 auto;padding:0 18px;background:var(--sf2);color:var(--tx)}
#tm-root .warn{display:flex;align-items:center;gap:10px;margin-bottom:12px;padding:10px 12px;border-radius:14px;background:color-mix(in srgb,#ff5a5f 12%,transparent);font-size:13.5px;font-weight:650;line-height:1.3}
#tm-root .warn span{flex:1}
#tm-root .warn button{min-height:36px;padding:0 12px;border-radius:11px;background:var(--card);font-size:14px;font-weight:800}
#tm-root .scrim{position:absolute;inset:0;z-index:8;background:rgba(10,6,30,.38);opacity:0;pointer-events:none;transition:opacity .3s}
#tm-root .scrim.show{opacity:1;pointer-events:auto}
#tm-root .sheet{position:absolute;left:0;right:0;bottom:0;z-index:9;max-height:86%;display:flex;flex-direction:column;border-radius:28px 28px 0 0;background:var(--card);border:1px solid var(--line);border-bottom:0;box-shadow:0 -20px 50px -20px rgba(20,10,60,.45);transform:translateY(105%);transition:transform .42s cubic-bezier(.2,.85,.25,1);touch-action:pan-y}
#tm-root .sheet.show{transform:translateY(0)}
#tm-root .sheet.drag{transition:none}
#tm-root .grab{flex:none;padding:10px 0 4px;display:grid;place-items:center;touch-action:none}
#tm-root .grab i{width:40px;height:5px;border-radius:3px;background:var(--line)}
#tm-root.dark .grab i{background:rgba(255,255,255,.22)}
#tm-root .sh-head{flex:none;display:flex;align-items:center;gap:10px;padding:4px 16px 12px;touch-action:none}
#tm-root .sh-head h2{flex:1;font-size:22px;font-weight:850;letter-spacing:-.02em}
#tm-root .sh-head .tot{display:flex;align-items:center;gap:5px;height:32px;padding:0 12px;border-radius:16px;background:var(--sf2);font-size:14.5px;font-weight:800}
#tm-root .sh-head .tot svg{width:15px;height:15px;color:#ffb41f}
#tm-root .sh-body{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:0 16px max(20px,calc(env(safe-area-inset-bottom) + 12px))}
#tm-root .grid{display:grid;grid-template-columns:repeat(5,1fr);gap:9px}
#tm-root .cell{position:relative;aspect-ratio:1/1.08;min-height:56px;border-radius:16px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;background:var(--sf2);font-size:19px;font-weight:800;animation:tm-in .38s cubic-bezier(.2,.9,.3,1.2) both}
#tm-root .cell .ms{display:flex;gap:0}
#tm-root .cell .ms svg{width:11px;height:11px}
#tm-root .cell.done{background:color-mix(in srgb,var(--ac) 13%,var(--card))}
#tm-root .cell.cur{background:linear-gradient(135deg,var(--ac),var(--ac2));color:#fff;box-shadow:0 8px 18px -8px color-mix(in srgb,var(--ac) 80%,transparent)}
#tm-root .cell.cur .st-off{color:rgba(255,255,255,.35)}
#tm-root .cell.lock{opacity:.45}
#tm-root .cell.lock svg{width:17px;height:17px}
#tm-root .sec-t{margin:20px 2px 8px;font-size:12.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--mu)}
#tm-root .lb{list-style:none;margin:0;padding:0}
#tm-root .lb li{display:flex;align-items:center;gap:10px;min-height:40px;font-size:15px;font-weight:650;border-bottom:1px solid var(--line)}
#tm-root .lb li i{width:22px;font-style:normal;color:var(--mu);text-align:right;font-weight:800}
#tm-root .lb li span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tm-root .lb li.me{color:var(--ac)}
#tm-root .foot{margin-top:18px;font-size:13px;color:var(--mu);line-height:1.45;text-align:center}
#tm-root .win{position:absolute;left:12px;right:12px;bottom:max(12px,env(safe-area-inset-bottom));z-index:7;padding:18px 16px 16px;border-radius:28px;background:var(--card);border:1px solid var(--line);box-shadow:0 24px 60px -20px rgba(30,10,90,.55);transform:translateY(calc(100% + 40px));transition:transform .5s cubic-bezier(.2,.85,.25,1)}
#tm-root .win.show{transform:none}
#tm-root .win .k{text-align:center;font-size:12.5px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:var(--ac)}
#tm-root.dark .win .k{color:#b9a8ff}
#tm-root .win h2{text-align:center;font-size:26px;font-weight:850;letter-spacing:-.02em;margin-top:2px}
#tm-root .bigstars{display:flex;justify-content:center;gap:6px;margin:10px 0 12px}
#tm-root .bigstars svg{width:46px;height:46px}
#tm-root .bigstars .st-on{animation:tm-pop .5s cubic-bezier(.3,1.7,.5,1) both;filter:drop-shadow(0 4px 10px rgba(255,180,31,.45))}
#tm-root .tiles{display:flex;gap:8px;margin-bottom:12px}
#tm-root .tiles div{flex:1;padding:10px 12px;border-radius:16px;background:var(--sf2)}
#tm-root .tiles span{display:block;font-size:11.5px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu)}
#tm-root .tiles b{display:block;margin-top:2px;font-size:21px;font-weight:800;letter-spacing:-.02em}
#tm-root .badge{display:block;width:fit-content;margin:0 auto 6px;padding:4px 10px;border-radius:10px;background:linear-gradient(90deg,#ffb41f,#ff6f91);color:#fff;font-size:12px;font-weight:900;letter-spacing:.06em;animation:tm-pop .5s .2s cubic-bezier(.3,1.7,.5,1) both}
#tm-root .pause,#tm-root .load{position:absolute;inset:0;z-index:10;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;text-align:center}
#tm-root .pause{display:none;background:color-mix(in srgb,var(--card) 55%,transparent);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}
#tm-root .pause.show{display:flex}
#tm-root .pause h2{font-size:28px;font-weight:850}
#tm-root .pause p,#tm-root .load p{font-size:15px;font-weight:600;color:var(--mu);line-height:1.45;max-width:290px}
#tm-root .load{background:var(--bg)}
#tm-root .skel{width:min(74%,300px);aspect-ratio:5/7;border-radius:26px;background:linear-gradient(100deg,var(--sf2) 30%,color-mix(in srgb,var(--ac) 14%,var(--sf2)) 50%,var(--sf2) 70%);background-size:300% 100%;animation:tm-shim 1.3s linear infinite;border:1px solid var(--line)}
#tm-root .load .btn{flex:none;padding:0 28px}
#tm-root.paused *{animation-play-state:paused!important}
@keyframes tm-in{from{opacity:0;transform:translateY(10px) scale(.92)}to{opacity:1;transform:none}}
@keyframes tm-pop{0%{opacity:0;transform:scale(.3) rotate(-25deg)}100%{opacity:1;transform:none}}
@keyframes tm-shim{0%{background-position:100% 0}100%{background-position:-100% 0}}
@media (prefers-reduced-motion: reduce){#tm-root *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'tm-root'
  mount.replaceChildren(style, app)
  const svg = (p, sw = 2.1) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`
  const IC = {
    grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.8"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.8"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.8"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.8"/>',
    phone: '<rect x="7" y="3" width="10" height="18" rx="2.6"/><path d="M11 17.5h2"/><path d="M3 9.5c0-1.5.6-2.9 1.6-3.9M21 9.5c0-1.5-.6-2.9-1.6-3.9"/>',
    snd: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>',
    mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
    drag: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/><path d="M10 4.5L12 3l2 1.5M10 19.5l2 1.5 2-1.5M4.5 10L3 12l1.5 2M19.5 10l1.5 2-1.5 2"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
    again: '<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/>',
    lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
    next: '<path d="M5 12h13M13 6l6 6-6 6"/>',
    star: '<path d="M12 2.8l2.75 5.6 6.15.9-4.45 4.35 1.05 6.13L12 16.9l-5.5 2.88 1.05-6.13L3.1 9.3l6.15-.9z" fill="currentColor" stroke="none"/>'
  }
  const stars = (n, of = 3) => Array.from({ length: of }, (_, i) => `<span class="${i < n ? 'st-on' : 'st-off'}" style="display:inline-flex">${svg(IC.star)}</span>`).join('')
  app.innerHTML = `
<canvas class="gl" aria-label="Tilt maze board"></canvas>
<canvas class="fx"></canvas>
<div class="joy"><b></b></div>
<div class="hud hide">
  <button class="ib" data-a="levels" aria-label="Levels">${svg(IC.grid)}</button>
  <div class="mid"><div class="lvl">Level 1</div><div class="clock" aria-live="off">0:00.0</div><div class="par"></div></div>
  <button class="ib" data-a="gyro" aria-label="Tilt phone to steer" aria-pressed="false">${svg(IC.phone)}</button>
  <button class="ib" data-a="mute" aria-label="Sound"></button>
</div>
<div class="dock hide"><div><span>Best</span><b data-r="best">—</b></div><div><span>Falls</span><b data-r="falls">0</b></div><div><span>Traps</span><b data-r="traps">0</b></div></div>
<div class="hint hide">${svg(IC.drag)}<span>Drag anywhere to tilt the board</span></div>
<div class="toast" role="status"></div>
<div class="title hide">
  <div class="brand"><div class="word">Tilt Maze<sup>3D</sup></div><p class="tag">Tilt the board, roll the marble,<br>sink it in the glowing hole.</p></div>
  <div class="panel"></div>
</div>
<div class="win" role="dialog" aria-label="Level cleared"></div>
<div class="scrim"></div>
<div class="sheet" role="dialog" aria-label="Levels"><div class="grab"><i></i></div><div class="sh-head"></div><div class="sh-body"></div></div>
<div class="pause" role="button" aria-label="Resume"><h2>Paused</h2><p>Tap anywhere to keep rolling.</p></div>
<div class="load"><div class="skel"></div><p>Setting up the board…</p></div>`
  const $ = (s) => app.querySelector(s)
  const glCanvas = $('.gl'), fxCanvas = $('.fx'), joy = $('.joy'), joyKnob = $('.joy b'), hud = $('.hud'), lvlEl = $('.lvl'), clockEl = $('.clock'), parEl = $('.par')
  const hintEl = $('.hint'), toastEl = $('.toast'), titleEl = $('.title'), panelEl = $('.panel'), winEl = $('.win'), scrim = $('.scrim'), sheet = $('.sheet')
  const dockEl = $('.dock'), dockBest = $('[data-r=best]'), dockFalls = $('[data-r=falls]'), dockTraps = $('[data-r=traps]')
  const sheetHead = $('.sh-head'), sheetBody = $('.sh-body'), pauseEl = $('.pause'), loadEl = $('.load'), muteBtn = $('[data-a=mute]'), gyroBtn = $('[data-a=gyro]')

  // ───────────────────────── theme ─────────────────────────
  const isDark = () => !!ctx.theme?.dark
  const PAL = () => isDark()
    ? { floor: '#1b1640', floor2: '#211a4d', grid: 'rgba(160,140,255,.10)', wall: 0x7b5cff, wallE: 0x3a1fb0, wallEI: 0.55, base: 0x3b2a96, rim: 0x3d2f8a, start: 'rgba(160,140,255,.22)', hole: '#05030d', bg: '#09071a' }
    : { floor: '#fbfaff', floor2: '#f1edff', grid: 'rgba(124,92,255,.10)', wall: 0x8566ff, wallE: 0x2a1080, wallEI: 0.08, base: 0x5b3fe0, rim: 0x6d50f0, start: 'rgba(124,92,255,.16)', hole: '#1b1238', bg: '#ddd4ff' }
  function applyTheme() {
    app.classList.toggle('dark', isDark())
    app.classList.toggle('light', !isDark())
    mount.style.background = PAL().bg
    if (THREE && level) { restyleScene(); draw() }
  }

  // ───────────────────────── persistent data ─────────────────────────
  let best = {}                  // n -> { stars, ms, falls, at }
  let stats = { wins: 0, falls: 0, ms: 0 }
  let storeError = null
  let muted = !!ctx.state?.muted
  let current = Math.min(LEVELS, Math.max(1, Number(ctx.state?.level) || 1))
  let hintSeen = !!ctx.state?.hint
  const autopilot = !!ctx.state?.autopilot
  const unlocked = () => { let u = 1; for (let i = 1; i <= LEVELS; i++) if (best[i]) u = Math.max(u, i + 1); return Math.min(LEVELS, u) }
  const totalStars = () => Object.values(best).reduce((s, b) => s + (b.stars || 0), 0)
  const cleared = () => Object.keys(best).length
  async function loadProgress() {
    storeError = null
    try {
      const rows = await ctx.store.list()
      const next = {}
      for (const r of rows || []) {
        const m = /^lvl:(\d+)$/.exec(r?.key || '')
        if (m && r.value && Number.isFinite(r.value.stars)) next[+m[1]] = { stars: Math.max(1, Math.min(3, r.value.stars)), ms: Number(r.value.ms) || 0, falls: Number(r.value.falls) || 0, at: Number(r.value.at) || 0 }
        if (r?.key === 'stats' && r.value) stats = { wins: Number(r.value.wins) || 0, falls: Number(r.value.falls) || 0, ms: Number(r.value.ms) || 0 }
      }
      best = next
    } catch (e) { storeError = (e && e.message) || 'Storage is not responding.' }
  }
  const renderMute = () => { muteBtn.innerHTML = svg(muted ? IC.mute : IC.snd); muteBtn.setAttribute('aria-pressed', String(muted)); muteBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on') }
  renderMute()

  // ───────────────────────── audio (synthesised, unlocked on first touch) ─────────────────────────
  let actx = null
  function ensureAudio() { if (actx || muted) return; try { const AC = window.AudioContext || window.webkitAudioContext; if (AC) actx = new AC() } catch { actx = null } }
  function tone(freq, dur, type = 'sine', vol = 0.15, slideTo = 0, delay = 0) {
    if (muted || !actx) return
    try {
      if (actx.state === 'suspended') actx.resume()
      const t = actx.currentTime + delay, o = actx.createOscillator(), g = actx.createGain()
      o.type = type; o.frequency.setValueAtTime(freq, t)
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur)
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
      o.connect(g); g.connect(actx.destination); o.start(t); o.stop(t + dur + 0.02)
    } catch {}
  }
  let lastClack = 0
  const sndWall = (v) => { const now = performance.now(); if (now - lastClack < 55) return; lastClack = now; tone(900 + Math.random() * 300, 0.035, 'triangle', Math.min(0.16, 0.03 + v * 0.03)) }
  const sndFall = () => tone(520, 0.5, 'sine', 0.2, 70)
  const sndWin = () => { [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, 0.28, 'triangle', 0.13, 0, i * 0.09)) }
  const sndStar = (i) => tone(880 * Math.pow(2, i * 4 / 12), 0.16, 'sine', 0.12)
  cleanups.push(() => { try { actx?.close() } catch {} })

  // ───────────────────────── mazes (seeded, deterministic per level) ─────────────────────────
  const N = 1, E = 2, S = 4, W = 8
  const DIRS = [[N, 0, -1, S], [E, 1, 0, W], [S, 0, 1, N], [W, -1, 0, E]]
  function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
  function dims(n) { const cols = Math.min(10, 5 + Math.floor((n - 1) / 5)); return { cols, rows: Math.min(14, cols + 2 + (n > 20 ? 1 : 0)) } }
  function buildMaze(n, seed) {
    const { cols, rows } = dims(n)
    const R = rng(seed)
    const cells = new Array(cols * rows).fill(N | E | S | W)
    const seen = new Uint8Array(cols * rows)
    const idx = (c, r) => r * cols + c
    const start = [0, rows - 1]
    const stack = [start]; seen[idx(...start)] = 1
    while (stack.length) {
      const [c, r] = stack[stack.length - 1]
      const opts = DIRS.filter(([, dx, dy]) => { const x = c + dx, y = r + dy; return x >= 0 && y >= 0 && x < cols && y < rows && !seen[idx(x, y)] })
      if (!opts.length) { stack.pop(); continue }
      // a bias toward long straights makes rolling corridors
      const [bit, dx, dy, back] = opts[Math.floor(R() * opts.length)]
      const x = c + dx, y = r + dy
      cells[idx(c, r)] &= ~bit; cells[idx(x, y)] &= ~back; seen[idx(x, y)] = 1
      stack.push([x, y])
    }
    // a few extra openings on bigger boards so it is not a single corridor
    const extra = Math.floor(cols * rows * (n > 8 ? 0.05 : 0.02))
    for (let k = 0; k < extra; k++) {
      const c = 1 + Math.floor(R() * (cols - 2)), r = 1 + Math.floor(R() * (rows - 2))
      const [bit, dx, dy, back] = DIRS[Math.floor(R() * 4)]
      cells[idx(c, r)] &= ~bit; cells[idx(c + dx, r + dy)] &= ~back
    }
    // BFS from the start: the goal is the farthest cell, the path is the solution
    const dist = new Int32Array(cols * rows).fill(-1), prev = new Int32Array(cols * rows).fill(-1)
    const q = [idx(...start)]; dist[q[0]] = 0
    for (let h = 0; h < q.length; h++) {
      const i = q[h], c = i % cols, r = (i / cols) | 0
      for (const [bit, dx, dy] of DIRS) if (!(cells[i] & bit)) { const j = idx(c + dx, r + dy); if (dist[j] < 0) { dist[j] = dist[i] + 1; prev[j] = i; q.push(j) } }
    }
    let goal = 0
    for (let i = 0; i < dist.length; i++) if (dist[i] > dist[goal]) goal = i
    const path = []
    for (let i = goal; i >= 0; i = prev[i]) path.unshift([i % cols, (i / cols) | 0])
    const onPath = new Set(path.map(([c, r]) => idx(c, r)))
    // traps: where an overshoot past a turn carries the marble straight into a side pocket
    const holes = []
    const want = n < 4 ? 0 : Math.min(7, 1 + Math.floor((n - 4) / 3))
    const cand = []
    for (let k = 2; k < path.length - 1; k++) {
      const [c0, r0] = path[k - 1], [c1, r1] = path[k], [c2, r2] = path[k + 1]
      const dx = c1 - c0, dy = r1 - r0
      if (c2 - c1 === dx && r2 - r1 === dy) continue // no turn here
      const d = DIRS.find(([, x, y]) => x === dx && y === dy)
      const tc = c1 + dx, tr = r1 + dy
      if (d && !(cells[idx(c1, r1)] & d[0]) && tc >= 0 && tr >= 0 && tc < cols && tr < rows && !onPath.has(idx(tc, tr))) cand.push([tc, tr])
    }
    for (let k = cand.length - 1; k > 0; k--) { const j = Math.floor(R() * (k + 1)); [cand[k], cand[j]] = [cand[j], cand[k]] }
    // then side pockets just off the route (a branch entrance you can roll into)
    const side = []
    for (let k = 2; k < path.length - 2; k++) {
      const [c1, r1] = path[k]
      for (const [bit, dx, dy] of DIRS) { const tc = c1 + dx, tr = r1 + dy; if (!(cells[idx(c1, r1)] & bit) && !onPath.has(idx(tc, tr))) side.push([tc, tr]) }
    }
    for (let k = side.length - 1; k > 0; k--) { const j = Math.floor(R() * (k + 1)); [side[k], side[j]] = [side[j], side[k]] }
    for (const h of [...cand, ...side]) { if (holes.length >= want) break; if (!holes.some(([a, b]) => Math.abs(a - h[0]) + Math.abs(b - h[1]) < 2)) holes.push(h) }
    const par = Math.round((path.length * 0.72 + 2.2 + holes.length * 0.5) * 1000)
    return { n, cols, rows, cells, start, goal: [goal % cols, (goal / cols) | 0], path, holes, par }
  }
  const starsFor = (ms, par) => (ms <= par ? 3 : ms <= par * 1.6 ? 2 : 1)

  // ───────────────────────── three.js scene ─────────────────────────
  let THREE = null, renderer, scene, camera, board, sun, wallMesh, floorMesh, floorTex, baseMesh, ball, ballShadow, goalRing, goalPulse, holeRims = [], startPad
  let level = null, walls = []  // walls: AABBs in board space {x0,x1,z0,z1}
  const BR = 0.27, WT = 0.14, WH = 0.42, MAXT = 0.24
  let bootTries = 0
  async function boot() {
    loadEl.innerHTML = '<div class="skel"></div><p>Setting up the board…</p>'
    loadEl.style.display = ''
    // a failed dynamic import stays cached for its URL, so a retry asks for a fresh one
    const url = 'https://esm.sh/three@0.160.0' + (bootTries++ ? `?retry=${bootTries}` : '')
    const [three] = await Promise.all([import(url).catch((e) => ({ __err: e })), loadProgress()])
    if (!three || three.__err) {
      loadEl.innerHTML = `<p style="font-size:17px;font-weight:800;color:var(--tx)">The 3D engine didn't load</p><p>Check your connection, then try again.</p><button class="btn pri" data-a="retry">Retry</button>`
      return
    }
    THREE = three
    if (!(Number(ctx.state?.level) > 0)) current = unlocked()
    try { setup() } catch (e) {
      loadEl.innerHTML = `<p style="font-size:17px;font-weight:800;color:var(--tx)">3D isn't available here</p><p>${esc(e?.message || 'WebGL could not start on this device.')}</p><button class="btn pri" data-a="retry">Retry</button>`
      THREE = null
      return
    }
    loadEl.style.display = 'none'
    showTitle()
  }
  function setup() {
    renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, alpha: true, powerPreference: 'high-performance' })
    renderer.setClearColor(0x000000, 0)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    scene = new THREE.Scene()
    scene.add(new THREE.HemisphereLight(0xffffff, 0x6a5aa8, 1.45))
    sun = new THREE.DirectionalLight(0xffffff, 1.9)
    sun.castShadow = true
    sun.shadow.mapSize.set(1024, 1024)
    sun.shadow.bias = -0.0008
    sun.shadow.radius = 3
    scene.add(sun); scene.add(sun.target)
    camera = new THREE.PerspectiveCamera(36, 1, 0.5, 200)
    board = new THREE.Group()
    scene.add(board)
    // the marble: a coral ball with a white band so rolling reads
    const bc = document.createElement('canvas'); bc.width = 256; bc.height = 128
    const g = bc.getContext('2d')
    g.fillStyle = '#ff5a5f'; g.fillRect(0, 0, 256, 128)
    g.fillStyle = '#fff4ef'; g.fillRect(0, 54, 256, 20)
    g.fillStyle = '#ffd166'; for (let i = 0; i < 4; i++) { g.beginPath(); g.arc(32 + i * 64, 28, 9, 0, 7); g.fill(); g.beginPath(); g.arc(64 + i * 64, 100, 9, 0, 7); g.fill() }
    const btex = new THREE.CanvasTexture(bc); btex.colorSpace = THREE.SRGBColorSpace
    ball = new THREE.Mesh(new THREE.SphereGeometry(BR, 32, 20), new THREE.MeshPhysicalMaterial({ map: btex, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.12 }))
    ball.castShadow = true
    // soft contact shadow so the marble sits on the board even in flat light
    const sc = document.createElement('canvas'); sc.width = sc.height = 64
    const sg = sc.getContext('2d'); const gr = sg.createRadialGradient(32, 32, 0, 32, 32, 32)
    gr.addColorStop(0, 'rgba(20,10,60,.45)'); gr.addColorStop(1, 'rgba(20,10,60,0)'); sg.fillStyle = gr; sg.fillRect(0, 0, 64, 64)
    ballShadow = new THREE.Mesh(new THREE.PlaneGeometry(BR * 3, BR * 3), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false }))
    ballShadow.rotation.x = -Math.PI / 2
    resize()
    const ro = new ResizeObserver(() => { resize(); fitCamera(true); draw() })
    ro.observe(app)
    cleanups.push(() => ro.disconnect())
    cleanups.push(() => { cancelAnimationFrame(raf); raf = 0; disposeLevel(); try { ball.geometry.dispose(); ball.material.map.dispose(); ball.material.dispose(); ballShadow.geometry.dispose(); ballShadow.material.map.dispose(); ballShadow.material.dispose() } catch {}; renderer?.dispose() })
  }
  function resize() {
    const w = app.clientWidth || 1, h = app.clientHeight || 1
    app.classList.toggle('compact', h < 560)
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    const d = Math.min(2, window.devicePixelRatio || 1)
    fxCanvas.width = Math.round(w * d); fxCanvas.height = Math.round(h * d)
  }
  const disposables = []
  function disposeLevel() {
    if (!board) return
    for (const o of [...board.children]) board.remove(o)
    for (const d of disposables.splice(0)) { try { d.dispose() } catch {} }
    holeRims = []
  }
  function cellXZ(c, r) { return [c + 0.5 - level.cols / 2, r + 0.5 - level.rows / 2] }
  function loadLevel(lv) {
    disposeLevel()
    level = lv
    const { cols, rows, cells } = lv
    // merge wall segments along each grid line
    walls = []
    for (let r = 0; r <= rows; r++) {
      let run = -1
      for (let c = 0; c <= cols; c++) {
        const has = c < cols && (r < rows ? cells[r * cols + c] & N : cells[(r - 1) * cols + c] & S)
        if (has && run < 0) run = c
        if (!has && run >= 0) { walls.push({ x0: run - cols / 2 - WT / 2, x1: c - cols / 2 + WT / 2, z0: r - rows / 2 - WT / 2, z1: r - rows / 2 + WT / 2 }); run = -1 }
      }
    }
    for (let c = 0; c <= cols; c++) {
      let run = -1
      for (let r = 0; r <= rows; r++) {
        const has = r < rows && (c < cols ? cells[r * cols + c] & W : cells[r * cols + c - 1] & E)
        if (has && run < 0) run = r
        if (!has && run >= 0) { walls.push({ x0: c - cols / 2 - WT / 2, x1: c - cols / 2 + WT / 2, z0: run - rows / 2 - WT / 2, z1: r - rows / 2 + WT / 2 }); run = -1 }
      }
    }
    const P = PAL()
    const box = new THREE.BoxGeometry(1, 1, 1); disposables.push(box)
    const wm = new THREE.MeshStandardMaterial({ color: P.wall, roughness: 0.5, metalness: 0.05, emissive: P.wallE, emissiveIntensity: P.wallEI }); disposables.push(wm)
    wallMesh = new THREE.InstancedMesh(box, wm, walls.length)
    const m4 = new THREE.Matrix4()
    walls.forEach((w, i) => {
      m4.makeScale(w.x1 - w.x0, WH, w.z1 - w.z0)
      m4.setPosition((w.x0 + w.x1) / 2, WH / 2, (w.z0 + w.z1) / 2)
      wallMesh.setMatrixAt(i, m4)
    })
    wallMesh.castShadow = true; wallMesh.receiveShadow = true
    board.add(wallMesh)
    // base slab and a raised rim
    const bm = new THREE.MeshStandardMaterial({ color: P.base, roughness: 0.6 }); disposables.push(bm)
    baseMesh = new THREE.Mesh(box, bm)
    baseMesh.scale.set(cols + 0.7, 0.5, rows + 0.7); baseMesh.position.y = -0.26
    baseMesh.receiveShadow = true
    board.add(baseMesh)
    // floor with its painted details (cells, start pad, holes, goal glow)
    const px = Math.max(48, Math.min(96, Math.floor(1400 / Math.max(cols, rows))))
    const fc = document.createElement('canvas'); fc.width = cols * px; fc.height = rows * px
    floorTex = new THREE.CanvasTexture(fc); floorTex.colorSpace = THREE.SRGBColorSpace; floorTex.anisotropy = 4
    disposables.push(floorTex)
    paintFloor(fc, px)
    const fg = new THREE.PlaneGeometry(cols, rows); disposables.push(fg)
    const fm = new THREE.MeshLambertMaterial({ map: floorTex }); disposables.push(fm)
    floorMesh = new THREE.Mesh(fg, fm)
    floorMesh.rotation.x = -Math.PI / 2; floorMesh.position.y = 0.001
    floorMesh.receiveShadow = true
    board.add(floorMesh)
    // goal ring + pulse, hole rims
    const tg = new THREE.TorusGeometry(0.34, 0.045, 10, 40); disposables.push(tg)
    const gm = new THREE.MeshStandardMaterial({ color: 0x19d39b, emissive: 0x19d39b, emissiveIntensity: 0.9, roughness: 0.3 }); disposables.push(gm)
    goalRing = new THREE.Mesh(tg, gm); goalRing.rotation.x = Math.PI / 2
    const [gx, gz] = cellXZ(...lv.goal); goalRing.position.set(gx, 0.03, gz)
    board.add(goalRing)
    const pg = new THREE.RingGeometry(0.3, 0.36, 40); disposables.push(pg)
    const pm = new THREE.MeshBasicMaterial({ color: 0x19d39b, transparent: true, opacity: 0.6, depthWrite: false }); disposables.push(pm)
    goalPulse = new THREE.Mesh(pg, pm); goalPulse.rotation.x = -Math.PI / 2; goalPulse.position.set(gx, 0.02, gz)
    board.add(goalPulse)
    const rg = new THREE.TorusGeometry(0.33, 0.035, 8, 32); disposables.push(rg)
    const rm = new THREE.MeshStandardMaterial({ color: P.rim, roughness: 0.4 }); disposables.push(rm)
    for (const h of lv.holes) { const t = new THREE.Mesh(rg, rm); t.rotation.x = Math.PI / 2; const [x, z] = cellXZ(...h); t.position.set(x, 0.02, z); board.add(t); holeRims.push(t) }
    board.add(ball); board.add(ballShadow)
    resetBall()
    const span = Math.max(cols, rows) / 2 + 1.5
    Object.assign(sun.shadow.camera, { left: -span, right: span, top: span, bottom: -span, near: 1, far: 40 })
    sun.shadow.camera.updateProjectionMatrix()
    sun.position.set(-3.5, 14, 6); sun.target.position.set(0, 0, 0)
    fitCamera(true)
  }
  function paintFloor(fc, px) {
    const g = fc.getContext('2d'), P = PAL(), lv = level
    g.fillStyle = P.floor; g.fillRect(0, 0, fc.width, fc.height)
    for (let r = 0; r < lv.rows; r++) for (let c = 0; c < lv.cols; c++) if ((r + c) % 2) { g.fillStyle = P.floor2; g.fillRect(c * px, r * px, px, px) }
    g.fillStyle = P.grid
    for (let r = 0; r < lv.rows; r++) for (let c = 0; c < lv.cols; c++) { g.beginPath(); g.arc((c + 0.5) * px, (r + 0.5) * px, px * 0.035, 0, 7); g.fill() }
    const [sc, sr] = lv.start
    g.strokeStyle = P.start; g.lineWidth = px * 0.06; g.setLineDash([px * 0.09, px * 0.07])
    g.beginPath(); g.arc((sc + 0.5) * px, (sr + 0.5) * px, px * 0.34, 0, 7); g.stroke(); g.setLineDash([])
    const [gc, gr] = lv.goal
    let rad = g.createRadialGradient((gc + 0.5) * px, (gr + 0.5) * px, 0, (gc + 0.5) * px, (gr + 0.5) * px, px * 0.75)
    rad.addColorStop(0, 'rgba(25,211,155,.55)'); rad.addColorStop(1, 'rgba(25,211,155,0)')
    g.fillStyle = rad; g.fillRect((gc - 0.5) * px, (gr - 0.5) * px, px * 2, px * 2)
    const hole = (c, r, inner) => {
      const x = (c + 0.5) * px, y = (r + 0.5) * px
      const hg = g.createRadialGradient(x, y - px * 0.08, px * 0.02, x, y, px * 0.33)
      hg.addColorStop(0, inner); hg.addColorStop(0.7, P.hole); hg.addColorStop(1, P.hole)
      g.fillStyle = hg; g.beginPath(); g.arc(x, y, px * 0.33, 0, 7); g.fill()
    }
    hole(gc, gr, '#0a3b30')
    for (const [c, r] of lv.holes) hole(c, r, '#000')
    floorTex.needsUpdate = true
  }
  function restyleScene() {
    if (!wallMesh) return
    const P = PAL()
    wallMesh.material.color.setHex(P.wall); wallMesh.material.emissive.setHex(P.wallE); wallMesh.material.emissiveIntensity = P.wallEI
    baseMesh.material.color.setHex(P.base)
    for (const r of holeRims) r.material.color.setHex(P.rim)
    paintFloor(floorTex.image, floorTex.image.width / level.cols)
  }

  // camera: frame the board in the free band between the HUD and the bottom UI
  let camDist = 20, camDistT = 20, offY = 0, offYT = 0
  const PITCH = 1.13 // radians above the horizon
  function fitCamera(snap) {
    if (!level || !camera) return
    const w = app.clientWidth || 1, h = app.clientHeight || 1
    const titleUp = phase === 'title' || phase === 'demo'
    // the free band is measured from the UI around it (offsets ignore the slide transforms)
    const brand = $('.brand'), mid = $('.mid')
    const topPx = titleUp ? brand.offsetTop + brand.offsetHeight + 10 : Math.max(60, (mid.offsetTop || 12) + mid.offsetHeight + 8)
    const botPx = titleUp ? h - panelEl.offsetTop + 10 : (phase === 'won' ? winEl.offsetHeight + 24 : dockEl.offsetHeight + 34)
    const hx = level.cols / 2 + 0.5, hz = level.rows / 2 + 0.5
    const pts = []
    for (const x of [-hx, hx]) for (const z of [-hz, hz]) for (const y of [-0.55, WH + 0.1]) pts.push(new THREE.Vector3(x * 1.04, y, z * 1.04))
    camera.clearViewOffset()
    const place = (d) => { camera.position.set(0, Math.sin(PITCH) * d, Math.cos(PITCH) * d); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix() }
    const extent = () => { let x0 = 9, x1 = -9, y0 = 9, y1 = -9; for (const p of pts) { const v = p.clone().project(camera); x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y) } return { x0, x1, y0, y1 } }
    const availW = 2 * (1 - 32 / w), availH = 2 * (1 - (topPx + botPx) / h)
    let lo = 4, hi = 120
    for (let k = 0; k < 28; k++) { const mid = (lo + hi) / 2; place(mid); const e = extent(); if (e.x1 - e.x0 <= availW && e.y1 - e.y0 <= availH) hi = mid; else lo = mid }
    place(hi)
    const e = extent()
    const cyPx = (1 - (e.y0 + e.y1) / 2) / 2 * h, band = h - topPx - botPx, bh = (e.y1 - e.y0) / 2 * h
    // while playing, spare height goes below the board: that is where the thumb drags
    const want = phase === 'playing' ? topPx + Math.min(band / 2, bh / 2 + Math.max(6, (band - bh) * 0.3)) : topPx + band / 2
    camDistT = hi; offYT = cyPx - want
    if (snap) { camDist = camDistT; offY = offYT }
    applyCam()
  }
  function applyCam() {
    const w = app.clientWidth || 1, h = app.clientHeight || 1
    camera.position.set(0, Math.sin(PITCH) * camDist, Math.cos(PITCH) * camDist); camera.lookAt(0, 0, 0)
    camera.setViewOffset(w, h, 0, offY, w, h)
  }
  function draw() { if (!renderer || !level) return; renderer.render(scene, camera) }

  // ───────────────────────── game state ─────────────────────────
  let phase = 'loading'   // loading | demo (title) | playing | won
  let bx = 0, bz = 0, vx = 0, vz = 0, by = BR, ballScale = 1
  let tiltX = 0, tiltZ = 0, inX = 0, inZ = 0       // current board tilt and the input target (-1..1)
  let falling = null, sinking = null, popIn = 0
  let run = { acc: 0, since: 0, started: false, falls: 0 }
  let gyro = { on: false, base: null, x: 0, z: 0, got: false }
  let pointer = null
  let autoK = 1
  const elapsed = () => run.acc + (run.since ? performance.now() - run.since : 0)
  function resetBall() {
    const [x, z] = cellXZ(...level.start)
    bx = x; bz = z; vx = vz = 0; by = BR; ballScale = 1; falling = null; sinking = null; autoK = 1
    ball.position.set(bx, by, bz); ball.scale.setScalar(1)
    ballShadow.position.set(bx, 0.006, bz); ballShadow.visible = true
  }
  function showTitle() {
    phase = 'demo'
    winEl.classList.remove('show')
    hud.classList.add('hide'); hintEl.classList.add('hide'); dockEl.classList.add('hide')
    titleEl.classList.remove('hide')
    renderPanel()
    loadLevel(buildMaze(1 + Math.floor(Math.random() * 3), (Math.random() * 1e9) | 0))
    kick()
  }
  function renderPanel() {
    const u = unlocked(), done = cleared(), stars = totalStars()
    const pct = done / LEVELS, C = 2 * Math.PI * 22
    const nextLvl = Math.min(current, u)
    panelEl.innerHTML = `${storeError ? `<div class="warn"><span>Couldn't load your progress. ${esc(storeError)}</span><button data-a="reload">Retry</button></div>` : ''}
<div class="prog"><div class="ring"><svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="22" fill="none" stroke="var(--sf2)" stroke-width="6"/><circle cx="26" cy="26" r="22" fill="none" stroke="url(#tm-g)" stroke-width="6" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - Math.max(0.02, pct))}"/><defs><linearGradient id="tm-g" x1="0" x2="1"><stop offset="0" stop-color="#7c5cff"/><stop offset="1" stop-color="#ff6f91"/></linearGradient></defs></svg><b>${done}</b></div>
<div><h3>${done ? `${done} of ${LEVELS} mazes cleared` : `${LEVELS} mazes to clear`}</h3><p>${done ? `${svg(IC.star)} ${stars} of ${LEVELS * 3} stars · ${NUM.format(stats.falls)} ${stats.falls === 1 ? 'fall' : 'falls'}` : 'Beat the par time for three stars.'}</p></div></div>
<div class="row2"><button class="btn pri" data-a="play">${svg(IC.play)}${done ? `Play level ${nextLvl}` : 'Start rolling'}</button><button class="btn sec" data-a="levels" aria-label="Choose a level">${svg(IC.grid)}</button></div>`
  }
  function startLevel(n) {
    current = Math.max(1, Math.min(LEVELS, n))
    ctx.setState({ level: current })
    ensureAudio()
    closeSheet()
    phase = 'playing'
    titleEl.classList.add('hide'); winEl.classList.remove('show')
    hud.classList.remove('hide')
    hintEl.classList.toggle('hide', hintSeen || autopilot)
    const lv = buildMaze(current, current * 7919 + 1013)
    loadLevel(lv)
    lvlEl.textContent = `Level ${current}`
    stopClock()
    run = { acc: 0, since: 0, started: false, falls: 0 }
    dockEl.classList.remove('hide')
    dockBest.textContent = best[current] ? fmtTime(best[current].ms) : '—'
    dockFalls.textContent = '0'; dockFalls.classList.remove('bad')
    dockTraps.textContent = String(lv.holes.length)
    updateClock()
    popIn = 1
    kick()
  }
  function updateClock() {
    if (!level) return
    const ms = phase === 'won' ? run.final : elapsed()
    clockEl.textContent = fmtTime(ms)
    const s = starsFor(ms, level.par)
    parEl.innerHTML = `<i>${stars(run.started || phase === 'won' ? s : 3)}</i>Par ${fmtTime(level.par).replace(/\.\d$/, '')}`
  }
  let clockTimer = 0
  function startClock() { stopClock(); clockTimer = setInterval(updateClock, 100) }
  function stopClock() { if (clockTimer) clearInterval(clockTimer); clockTimer = 0 }
  cleanups.push(stopClock)
  function beginRun() {
    if (run.started || phase !== 'playing' || sheetOpen || ctx.paused || pauseEl.classList.contains('show')) return
    run.started = true; run.since = performance.now()
    startClock()
    if (!hintSeen && !autopilot) { hintSeen = true; ctx.setState({ hint: true }); later(() => hintEl.classList.add('hide'), 900) }
  }
  function fall() {
    falling = { t: 0 }
    run.falls++
    stats.falls++
    dockFalls.textContent = String(run.falls); dockFalls.classList.add('bad')
    sndFall()
    try { navigator.vibrate?.([10, 40, 10]) } catch {}
    shake = 0.35
  }
  function win() {
    phase = 'won'
    run.final = elapsed(); run.acc = run.final; run.since = 0
    stopClock(); updateClock()
    sinking = { t: 0 }
    dockEl.classList.add('hide'); hintEl.classList.add('hide')
    const n = current, ms = run.final, s = starsFor(ms, level.par)
    const prev = best[n]
    const isBest = !prev || ms < prev.ms
    const rec = { stars: Math.max(s, prev?.stars || 0), ms: isBest ? ms : prev.ms, falls: isBest ? run.falls : prev.falls, at: Date.now() }
    best[n] = rec
    stats = { wins: stats.wins + 1, falls: stats.falls, ms: stats.ms + ms }
    // merge with what is stored (a failed load or another device may hold a better run)
    Promise.resolve().then(() => ctx.store.get(`lvl:${n}`)).catch(() => null).then((old) => {
      const o = old && Number.isFinite(old.stars) && Number(old.ms) > 0 ? old : null
      const keepOld = o && o.ms < rec.ms
      const merged = { stars: Math.max(rec.stars, Math.min(3, o?.stars || 0)), ms: keepOld ? o.ms : rec.ms, falls: keepOld ? Number(o.falls) || 0 : rec.falls, at: rec.at }
      if (best[n] === rec) best[n] = merged
      return ctx.store.put(`lvl:${n}`, merged)
    }).catch(() => toast("Couldn't save this result. It will count once storage is back."))
    Promise.resolve().then(() => ctx.store.put('stats', stats)).catch(() => {})
    Promise.resolve().then(() => ctx.usage?.record?.({ stars: totalStars(), cleared: cleared() })).catch(() => {})
    sndWin()
    try { navigator.vibrate?.(18) } catch {}
    later(() => { if (phase === 'won') { showWin(n, ms, s, isBest && !!prev, rec) ; if (s === 3 || !prev) confetti() } }, reduced ? 0 : 650)
  }
  function showWin(n, ms, s, newBest, rec) {
    const last = n >= LEVELS
    winEl.innerHTML = `${newBest ? '<span class="badge">NEW BEST TIME</span>' : ''}<div class="k">Level ${n} cleared</div><h2>${s === 3 ? 'Flawless roll!' : s === 2 ? 'Nicely done!' : 'Made it!'}</h2>
<div class="bigstars">${Array.from({ length: 3 }, (_, i) => `<span class="${i < s ? 'st-on' : 'st-off'}" style="display:inline-flex;animation-delay:${0.15 + i * 0.18}s">${svg(IC.star)}</span>`).join('')}</div>
<div class="tiles"><div><span>Time</span><b>${fmtTime(ms)}</b></div><div><span>Best</span><b>${fmtTime(rec.ms)}</b></div><div><span>Falls</span><b>${run.falls}</b></div></div>
<div class="row2">${last ? '<button class="btn pri" data-a="levels">All levels</button>' : `<button class="btn pri" data-a="next">Level ${n + 1}${svg(IC.next)}</button>`}<button class="btn sec" data-a="replay" aria-label="Replay">${svg(IC.again)}</button></div>`
    winEl.classList.add('show')
    if (!reduced) for (let i = 0; i < s; i++) later(() => sndStar(i), 200 + i * 180)
    fitCamera(false); kick()
  }
  let toastT = 0
  function toast(msg) { toastEl.textContent = msg; toastEl.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('show'), 3200) }
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── levels sheet ─────────────────────────
  let lbRows = null
  function openSheet() {
    const u = unlocked()
    sheetHead.innerHTML = `<h2>Levels</h2><div class="tot">${svg(IC.star)}${totalStars()} / ${LEVELS * 3}</div>`
    let html = '<div class="grid">'
    for (let i = 1; i <= LEVELS; i++) {
      const b = best[i], lock = i > u
      html += `<button class="cell ${lock ? 'lock' : b ? 'done' : ''} ${i === current && !lock ? 'cur' : ''}" data-l="${i}" ${lock ? 'disabled aria-label="Level ' + i + ' locked"' : 'aria-label="Level ' + i + '"'} style="animation-delay:${Math.min(i, 25) * 12}ms">${lock ? svg(IC.lock) : `${i}<span class="ms">${stars(b?.stars || 0)}</span>`}</button>`
    }
    html += '</div>'
    if (lbRows && lbRows.length) html += `<div class="sec-t">Leaderboard · stars</div><ol class="lb">${lbRows.map((r, i) => `<li class="${r.userId && r.userId === ctx.user?.id ? 'me' : ''}"><i>${i + 1}</i><span>${esc(r.name || r.username || 'Player')}</span><b style="display:flex;align-items:center;gap:3px">${r.data.stars}<span class="st-on" style="display:inline-flex;width:14px;height:14px">${svg(IC.star)}</span></b></li>`).join('')}</ol>`
    html += `<p class="foot">Clear a maze to unlock the next one. Holes appear from level 4.</p>`
    sheetBody.innerHTML = html
    sheet.style.transform = ''
    sheet.classList.add('show'); scrim.classList.add('show')
    if (!sheetOpen && phase === 'playing' && run.since) { run.acc += performance.now() - run.since; run.since = 0; stopClock(); updateClock(); run.held = true }
    sheetOpen = true
    if (pointer) endPointer()
    keys.clear(); if (!gyro.on) { inX = 0; inZ = 0 }
    refreshBoard()
  }
  let sheetOpen = false
  function closeSheet() {
    if (!sheetOpen) return
    sheetOpen = false; sheet.classList.remove('show'); scrim.classList.remove('show'); sheet.style.transform = ''
    if (run.held) { run.held = false; if (phase === 'playing' && !ctx.paused && !pauseEl.classList.contains('show')) { run.since = performance.now(); startClock() } }
    kick()
  }
  async function refreshBoard() {
    try {
      const rows = await ctx.usage?.list?.({ limit: 100 })
      if (!Array.isArray(rows) || !rows.length) return
      const top = rows.filter((r) => Number.isFinite(r?.data?.stars)).sort((a, b) => b.data.stars - a.data.stars).slice(0, 10)
      const changed = JSON.stringify(top.map((r) => [r.userId, r.data.stars])) !== JSON.stringify((lbRows || []).map((r) => [r.userId, r.data.stars]))
      lbRows = top
      if (changed && sheetOpen && top.length) openSheet()
    } catch {}
  }
  // swipe the sheet down to dismiss
  let sd = null
  sheet.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.grab,.sh-head') && sheetBody.scrollTop > 0) return
    if (!e.target.closest('.grab,.sh-head')) return
    sd = { y: e.clientY, dy: 0, id: e.pointerId }; sheet.classList.add('drag')
    try { sheet.setPointerCapture(e.pointerId) } catch {}
  })
  sheet.addEventListener('pointermove', (e) => { if (!sd || e.pointerId !== sd.id) return; sd.dy = Math.max(0, e.clientY - sd.y); sheet.style.transform = `translateY(${sd.dy}px)` })
  const sheetUp = (e) => { if (!sd || e.pointerId !== sd.id) return; sheet.classList.remove('drag'); const far = sd.dy > 90; sd = null; sheet.style.transform = ''; if (far) closeSheet() }
  sheet.addEventListener('pointerup', sheetUp); sheet.addEventListener('pointercancel', sheetUp)
  scrim.addEventListener('click', closeSheet)

  // ───────────────────────── input: drag joystick, keys, gyro ─────────────────────────
  const JOY_R = 54
  function setJoy() {
    if (!pointer) return
    joy.style.left = pointer.x0 + 'px'; joy.style.top = pointer.y0 + 'px'
    joyKnob.style.transform = `translate(${inX * JOY_R * 0.7}px,${inZ * JOY_R * 0.7}px)`
  }
  function endPointer() { pointer = null; joy.classList.remove('show'); if (!gyro.on && !keys.size) { inX = 0; inZ = 0 } kick() }
  glCanvas.addEventListener('pointerdown', (e) => {
    if (phase !== 'playing' || sheetOpen || pauseEl.classList.contains('show') || autopilot) return
    ensureAudio()
    const r = app.getBoundingClientRect()
    pointer = { id: e.pointerId, x0: e.clientX - r.left, y0: e.clientY - r.top }
    try { glCanvas.setPointerCapture(e.pointerId) } catch {}
    if (!gyro.on) { joy.classList.add('show'); setJoy() }
  })
  glCanvas.addEventListener('pointermove', (e) => {
    if (!pointer || e.pointerId !== pointer.id || gyro.on) return
    const r = app.getBoundingClientRect()
    let dx = (e.clientX - r.left - pointer.x0) / JOY_R, dz = (e.clientY - r.top - pointer.y0) / JOY_R
    const m = Math.hypot(dx, dz)
    if (m > 1) { dx /= m; dz /= m }
    inX = dx; inZ = dz
    if (m > 0.12) beginRun()
    setJoy(); kick()
  })
  glCanvas.addEventListener('pointerup', (e) => { if (pointer && e.pointerId === pointer.id) endPointer() })
  glCanvas.addEventListener('pointercancel', (e) => { if (pointer && e.pointerId === pointer.id) endPointer() })
  const keys = new Set()
  const KEYMAP = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1], KeyA: [-1, 0], KeyD: [1, 0], KeyW: [0, -1], KeyS: [0, 1] }
  const fromKeys = () => { let x = 0, z = 0; for (const k of keys) { x += KEYMAP[k][0]; z += KEYMAP[k][1] } const m = Math.hypot(x, z) || 1; inX = x / m; inZ = z / m }
  const onKey = (e) => {
    if (!KEYMAP[e.code] || phase !== 'playing' || autopilot || sheetOpen || pauseEl.classList.contains('show')) return
    e.preventDefault()
    if (e.type === 'keydown') keys.add(e.code); else keys.delete(e.code)
    fromKeys(); if (keys.size) beginRun(); kick()
  }
  window.addEventListener('keydown', onKey); window.addEventListener('keyup', onKey)
  cleanups.push(() => { window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onKey) })
  const onOrient = (e) => {
    if (!gyro.on || e.beta == null || e.gamma == null) return
    gyro.got = true
    if (!gyro.base) gyro.base = { b: e.beta, g: e.gamma }
    const clamp = (v) => Math.max(-1, Math.min(1, v))
    gyro.x = clamp((e.gamma - gyro.base.g) / 22); gyro.z = clamp((e.beta - gyro.base.b) / 22)
    if (Math.hypot(gyro.x, gyro.z) > 0.15) beginRun()
    kick()
  }
  async function toggleGyro() {
    if (gyro.on) { setGyro(false); toast('Back to drag control.'); return }
    try {
      const DOE = window.DeviceOrientationEvent
      if (!DOE) throw new Error('none')
      if (typeof DOE.requestPermission === 'function') { const p = await DOE.requestPermission(); if (p !== 'granted') throw new Error('denied') }
    } catch (err) { toast(err?.message === 'denied' ? 'Motion access was declined. Drag to tilt instead.' : "This device doesn't share motion here. Drag to tilt instead."); return }
    setGyro(true)
    toast('Hold the phone the way you like, then tilt to steer.')
    later(() => { if (gyro.on && !gyro.got) { setGyro(false); toast("No motion data reached the widget here. Drag to tilt instead.") } }, 1600)
  }
  function setGyro(on) {
    gyro = { on, base: null, x: 0, z: 0, got: false }
    gyroBtn.classList.toggle('on', on); gyroBtn.setAttribute('aria-pressed', String(on))
    if (on) window.addEventListener('deviceorientation', onOrient); else window.removeEventListener('deviceorientation', onOrient)
    if (!on) { inX = 0; inZ = 0 }
    kick()
  }
  cleanups.push(() => window.removeEventListener('deviceorientation', onOrient))

  // buttons (one delegated handler)
  app.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a],[data-l]')
    if (pauseEl.classList.contains('show') && !b) { resume(); return }
    if (!b) return
    const a = b.dataset.a
    if (b.dataset.l) { startLevel(Number(b.dataset.l)); return }
    if (a === 'retry') { boot().catch(() => {}); return }
    if (a === 'reload') { loadProgress().then(renderPanel); return }
    if (a === 'play') { startLevel(Math.min(current, unlocked())); return }
    if (a === 'levels') { openSheet(); return }
    if (a === 'next') { startLevel(current + 1); return }
    if (a === 'replay') { startLevel(current); return }
    if (a === 'mute') { muted = !muted; ctx.setState({ muted }); if (!muted) ensureAudio(); renderMute(); return }
    if (a === 'gyro') { toggleGyro(); return }
  })

  // ───────────────────────── physics ─────────────────────────
  const G = 17, FRICTION = 0.9, REST = 0.38, VMAX = 7.5
  function autopilotInput() {
    // follow the solution path: aim for the next cell centre, brake before turns
    const path = level.path
    let k = autoK
    while (k < path.length - 1) { const [x, z] = cellXZ(...path[k]); if (Math.hypot(x - bx, z - bz) < 0.32) k++; else break }
    autoK = k
    const [tx, tz] = cellXZ(...path[k])
    let dx = tx - bx, dz = tz - bz
    const d = Math.hypot(dx, dz) || 1
    let turn = true
    if (k + 1 < path.length) { const [c0, r0] = path[k - 1] || path[k], [c1, r1] = path[k], [c2, r2] = path[k + 1]; turn = !(c2 - c1 === c1 - c0 && r2 - r1 === r1 - r0) }
    const sp = turn ? Math.min(2.6, 0.7 + d * 2.2) : 2.8
    const wx = (dx / d) * sp, wz = (dz / d) * sp
    // lateral centring keeps the marble off the walls
    const ax = Math.abs(dx) > Math.abs(dz)
    let ix = (wx - vx) * 0.55 + (ax ? 0 : dx * 1.4), iz = (wz - vz) * 0.55 + (ax ? dz * 1.4 : 0)
    const m = Math.hypot(ix, iz); if (m > 1) { ix /= m; iz /= m }
    return [ix, iz]
  }
  function step(dt) {
    // input → tilt target
    let tx = inX, tz = inZ
    if (gyro.on) { tx = gyro.x; tz = gyro.z }
    if ((autopilot && phase === 'playing') || phase === 'demo') { [tx, tz] = autopilotInput(); if (phase === 'playing') beginRun() }
    if (phase === 'won' || falling || sinking) { tx = 0; tz = 0 }
    const k = Math.min(1, dt * 12)
    tiltX += (tx - tiltX) * k; tiltZ += (tz - tiltZ) * k
    if (Math.abs(tiltX) < 1e-4) tiltX = 0
    if (Math.abs(tiltZ) < 1e-4) tiltZ = 0
    board.rotation.set(tiltZ * MAXT, 0, -tiltX * MAXT, 'XZY')
    if (popIn > 0) { popIn = Math.max(0, popIn - dt * 3); const s = 1 - popIn; board.scale.setScalar(reduced ? 1 : 0.88 + 0.12 * (1 - Math.pow(1 - s, 3))) } else board.scale.setScalar(1)
    if (falling) {
      falling.t += dt / 0.55
      const [hx, hz] = nearestHole()
      bx += (hx - bx) * Math.min(1, dt * 10); bz += (hz - bz) * Math.min(1, dt * 10)
      by = BR - falling.t * 0.9; ballScale = Math.max(0.05, 1 - falling.t * 0.9)
      ballShadow.visible = false
      if (falling.t >= 1) { resetBall(); ballScale = 0.01; popBall = 1 }
      syncBall(0, 0, dt)
      return
    }
    if (sinking) {
      sinking.t = Math.min(1, sinking.t + dt / 0.5)
      const [gx, gz] = cellXZ(...level.goal)
      bx += (gx - bx) * Math.min(1, dt * 9); bz += (gz - bz) * Math.min(1, dt * 9)
      by = BR - sinking.t * 0.62; ballShadow.visible = sinking.t < 0.3
      syncBall(0, 0, dt)
      if (sinking.t >= 1 && phase === 'demo') { loadLevel(buildMaze(1 + Math.floor(Math.random() * 3), (Math.random() * 1e9) | 0)); popIn = 1 }
      return
    }
    if (popBall > 0) { popBall = Math.max(0, popBall - dt * 4); ballScale = 1 - popBall; ballShadow.visible = true }
    const ax = G * Math.sin(tiltX * MAXT), az = G * Math.sin(tiltZ * MAXT)
    const steps = Math.max(1, Math.ceil((Math.hypot(vx, vz) * dt) / (BR * 0.4)))
    const h = dt / steps
    const ox = bx, oz = bz
    for (let s = 0; s < steps; s++) {
      vx += ax * h; vz += az * h
      const f = Math.max(0, 1 - FRICTION * h); vx *= f; vz *= f
      const sp = Math.hypot(vx, vz); if (sp > VMAX) { vx *= VMAX / sp; vz *= VMAX / sp }
      bx += vx * h; bz += vz * h
      for (const w of walls) {
        const cx = Math.max(w.x0, Math.min(bx, w.x1)), cz = Math.max(w.z0, Math.min(bz, w.z1))
        let dx = bx - cx, dz = bz - cz
        const d2 = dx * dx + dz * dz
        if (d2 >= BR * BR) continue
        let d = Math.sqrt(d2)
        if (d < 1e-6) { // centre inside the wall: push out along the shortest axis
          const px = Math.min(bx - w.x0, w.x1 - bx), pz = Math.min(bz - w.z0, w.z1 - bz)
          if (px < pz) { dx = bx - w.x0 < w.x1 - bx ? -1 : 1; dz = 0 } else { dz = bz - w.z0 < w.z1 - bz ? -1 : 1; dx = 0 }
          d = 0
        } else { dx /= d; dz /= d }
        bx += dx * (BR - d); bz += dz * (BR - d)
        const vn = vx * dx + vz * dz
        if (vn < 0) { vx -= (1 + REST) * vn * dx; vz -= (1 + REST) * vn * dz; if (-vn > 0.9) { sndWall(-vn); if (-vn > 3) try { navigator.vibrate?.(6) } catch {} } }
      }
    }
    syncBall(bx - ox, bz - oz, dt)
    // goal / holes
    const [gx, gz] = cellXZ(...level.goal)
    if (Math.hypot(bx - gx, bz - gz) < 0.24) {
      if (phase === 'playing') win()
      else if (phase === 'demo') sinking = { t: 0 }
      return
    }
    for (const h2 of level.holes) { const [hx, hz] = cellXZ(...h2); if (Math.hypot(bx - hx, bz - hz) < 0.22) { if (phase === 'playing') fall(); else falling = { t: 0 }; return } }
  }
  let popBall = 0, shake = 0
  function nearestHole() { let bst = [bx, bz], bd = 9; for (const h of level.holes) { const [x, z] = cellXZ(...h); const d = Math.hypot(x - bx, z - bz); if (d < bd) { bd = d; bst = [x, z] } } return bst }
  const qTmp = { q: null, axis: null }
  function syncBall(mx, mz, dt) {
    ball.position.set(bx, by, bz)
    ball.scale.setScalar(Math.max(0.01, ballScale))
    ballShadow.position.set(bx + 0.06, 0.006, bz + 0.05)
    ballShadow.scale.setScalar(Math.max(0.01, ballScale))
    const dist = Math.hypot(mx, mz)
    if (dist > 1e-5) {
      if (!qTmp.q) { qTmp.q = new THREE.Quaternion(); qTmp.axis = new THREE.Vector3() }
      qTmp.axis.set(mz / dist, 0, -mx / dist)
      qTmp.q.setFromAxisAngle(qTmp.axis, dist / BR)
      ball.quaternion.premultiply(qTmp.q)
    }
  }

  // ───────────────────────── confetti (2D overlay, driven by the main loop) ─────────────────────────
  let parts = [], fxDirty = false
  function confetti() {
    if (reduced || ctx.paused) return
    const w = app.clientWidth, h = app.clientHeight
    const pal = ['#7c5cff', '#b06bff', '#19d39b', '#ffb41f', '#ff5a5f', '#ffffff']
    for (let i = 0; i < 140; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4, sp = 8.5 * (0.45 + Math.random() * 0.8)
      parts.push({ x: w / 2, y: h * 0.36, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.4, w: 5 + Math.random() * 5, h: 8 + Math.random() * 6, c: pal[i % pal.length], life: 0, max: 80 + Math.random() * 60 })
    }
    kick()
  }
  function stepConfetti(k) {
    const g = fxCanvas.getContext('2d'), dpr = fxCanvas.width / Math.max(1, app.clientWidth)
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, app.clientWidth, app.clientHeight)
    parts = parts.filter((p) => (p.life += k) < p.max)
    for (const p of parts) {
      p.vy += 0.22 * k; p.vx *= Math.pow(0.985, k); p.x += p.vx * k; p.y += p.vy * k; p.r += p.vr * k
      g.globalAlpha = Math.min(1, (p.max - p.life) / 25)
      g.save(); g.translate(p.x, p.y); g.rotate(p.r)
      const s = Math.abs(Math.cos(p.r * 2)); g.fillStyle = p.c; g.fillRect(-p.w / 2, -p.h / 2 * s, p.w, p.h * s + 1)
      g.restore()
    }
  }

  // ───────────────────────── the loop ─────────────────────────
  let raf = 0, lastFrame = 0, skip = false, pulseT = 0
  const settled = () => Math.hypot(vx, vz) < 0.01 && tiltX === 0 && tiltZ === 0 && inX === 0 && inZ === 0
  const busy = () => {
    if (!level || ctx.paused || pauseEl.classList.contains('show')) return false
    if (sheetOpen && phase === 'playing') return false
    if (phase === 'demo') return true
    if (phase === 'playing' && (gyro.on || autopilot || pointer || keys.size || !settled())) return true
    return !!falling || !!sinking || popIn > 0 || popBall > 0 || parts.length > 0 || fxDirty || shake > 0 ||
      Math.abs(camDist - camDistT) > 0.01 || Math.abs(offY - offYT) > 0.5
  }
  function loop(now) {
    const raw = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000))
    lastFrame = now
    skip = phase === 'demo' && !skip && !reduced
    if (!skip) {
      const dt = phase === 'demo' ? Math.min(0.05, raw * 2) : raw
      const sub = Math.ceil(dt / 0.017)
      for (let i = 0; i < sub; i++) step(dt / sub)
      pulseT += dt
      if (goalPulse) { const p = (pulseT % 1.6) / 1.6; goalPulse.scale.setScalar(1 + p * 1.1); goalPulse.material.opacity = reduced ? 0.4 : 0.65 * (1 - p) }
      camDist += (camDistT - camDist) * Math.min(1, dt * 5); offY += (offYT - offY) * Math.min(1, dt * 5)
      if (shake > 0) { shake = Math.max(0, shake - dt); offY += (Math.random() - 0.5) * shake * 18 }
      applyCam()
      draw()
      if (parts.length || fxDirty) { stepConfetti(Math.min(3, dt * 60)); fxDirty = parts.length > 0 }
    }
    raf = busy() ? requestAnimationFrame(loop) : 0
  }
  function kick() {
    if (raf || ctx.paused || !renderer || !level) return
    lastFrame = performance.now()
    raf = requestAnimationFrame(loop)
  }

  // ───────────────────────── lifecycle ─────────────────────────
  function resume() {
    pauseEl.classList.remove('show')
    if (phase === 'playing' && run.started && !run.since && !sheetOpen) { run.since = performance.now(); startClock() }
    if (sheetOpen && phase === 'playing' && run.started) run.held = true
    kick()
  }
  cleanups.push(ctx.onPause(() => {
    app.classList.add('paused')
    cancelAnimationFrame(raf); raf = 0
    if (pointer) { pointer = null; joy.classList.remove('show'); inX = inZ = 0 }
    keys.clear()
    if (phase === 'playing') {
      if (run.since) { run.acc += performance.now() - run.since; run.since = 0 }
      stopClock(); updateClock()
      pauseEl.classList.add('show')
    }
    try { actx?.suspend() } catch {}
  }))
  cleanups.push(ctx.onResume(() => {
    app.classList.remove('paused')
    if (!pauseEl.classList.contains('show')) kick(); else draw()
  }))
  cleanups.push(ctx.onThemeChange(() => applyTheme()))
  if (ctx.paused) app.classList.add('paused')

  applyTheme()
  await boot()
}
