// nexow:mobile-ready
// Dice 3D — a felt dice tray with real three.js dice: D4, D6, D8, D10, D12 and D20.
// Every roll is a small rigid-body simulation (gravity, bounces, friction, spin, dice
// knocking into each other and the tray walls), solved ahead of time at 120 Hz and then
// played back, so the face you see is the face the physics landed on — no faked results.
// Roll with the button, tap the felt, flick across it to throw in that direction, or tap a
// single die to reroll only that one. Sum / keep highest / keep lowest / drop lowest, a
// modifier, one-tap example rolls, saved rolls, history, natural-20 confetti, clack sounds.
//
// STORAGE
//   ctx.store  roll:<id> -> { name, pool:[sides…], mod, keep, at }   one key per saved roll
//              history   -> { items:[{ at, f, t, d:[[sides,value,kept]], m, r }] }  ONE bounded
//                           array (last 60 rolls, a series — never one key per roll)
//   ctx.state  pool, mod, keep, muted, hint (flick hint dismissed)
// One rAF loop: runs during a roll playback, a die drop / removal, the total tween and
// confetti; idle when everything rests; parked when ctx.paused.

export async function render(ctx) {
  const mount = ctx.mount
  mount.classList.add('dz')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const NUM = new Intl.NumberFormat('en-US')
  const TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
  const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const MAX_DICE = 10
  const SIDES = [4, 6, 8, 10, 12, 20]
  // resin colours of the gem set; ink = numbers / pips
  const DIE = {
    4: { body: '#f6a81c', ink: '#4a2600', name: 'D4' },
    6: { body: '#f7f2e8', ink: '#d61f45', name: 'D6' },
    8: { body: '#10b3a3', ink: '#ffffff', name: 'D8' },
    10: { body: '#3d6df2', ink: '#ffffff', name: 'D10' },
    12: { body: '#8a56f0', ink: '#ffffff', name: 'D12' },
    20: { body: '#e3183f', ink: '#ffffff', name: 'D20' }
  }
  const KEEPS = { sum: 'Sum', high: 'Highest', low: 'Lowest', drop: 'Drop low' }
  const EXAMPLES = [
    { id: 'ex-attack', name: 'Attack', pool: [20], mod: 5, keep: 'sum' },
    { id: 'ex-fireball', name: 'Fireball', pool: [6, 6, 6, 6, 6, 6, 6, 6], mod: 0, keep: 'sum' },
    { id: 'ex-adv', name: 'Advantage', pool: [20, 20], mod: 0, keep: 'high' },
    { id: 'ex-stats', name: 'Ability score', pool: [6, 6, 6, 6], mod: 0, keep: 'drop' },
    { id: 'ex-board', name: 'Board game', pool: [6, 6], mod: 0, keep: 'sum' },
    { id: 'ex-sampler', name: 'Full set', pool: [4, 6, 8, 10, 12, 20], mod: 0, keep: 'sum' }
  ]

  // ───────────────────────── persisted UI state ─────────────────────────
  const st0 = ctx.state || {}
  let pool = Array.isArray(st0.pool) ? st0.pool.filter((s) => SIDES.includes(s)).slice(0, MAX_DICE) : [20, 6, 6]
  if (!Array.isArray(st0.pool)) pool = [20, 6, 6]
  let mod = Number.isFinite(st0.mod) ? Math.max(-20, Math.min(20, st0.mod | 0)) : 0
  let keep = KEEPS[st0.keep] ? st0.keep : 'sum'
  let muted = !!st0.muted
  let hintDone = !!st0.hint
  const save = () => { try { ctx.setState({ pool, mod, keep, muted, hint: hintDone }) } catch {} }

  // ───────────────────────── styles + DOM shell (before any await) ─────────────────────────
  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Rounded", "SF Pro Display", Inter, system-ui, sans-serif'
  const style = document.createElement('style')
  style.textContent = `
#root.dz{overflow:hidden!important;padding-bottom:0!important}
#root #dz-root{position:relative;height:100%;min-height:0;width:100%;overflow:hidden!important;font-family:${FONT};color:var(--tx);font-variant-numeric:tabular-nums;-webkit-tap-highlight-color:transparent;-webkit-font-smoothing:antialiased;-webkit-user-select:none;user-select:none;background:var(--felt)}
#root #dz-root *{max-width:none!important;box-sizing:border-box;overflow-wrap:normal!important}
#root #dz-root canvas,#root #dz-root svg{max-height:none!important;max-width:none!important}
#dz-root{--ac:#e3183f;--ac2:#ff5a3c;--gold:#ffb627}
#dz-root.light{--felt:#d3dae4;--tx:#141a2a;--mu:#5c667c;--card:rgba(255,255,255,.9);--sf2:#eef1f6;--line:rgba(20,30,60,.10);--glass:rgba(255,255,255,.62);--sh:0 1px 2px rgba(15,25,60,.06),0 18px 44px -18px rgba(15,25,70,.38);--vig:rgba(40,52,82,.22)}
#dz-root.dark{--felt:#121a2c;--tx:#eef2fb;--mu:#929cb5;--card:rgba(22,29,48,.92);--sf2:rgba(255,255,255,.06);--line:rgba(255,255,255,.1);--glass:rgba(22,29,48,.6);--sh:0 18px 44px -18px rgba(0,0,0,.75);--vig:rgba(0,0,0,.5)}
#dz-root button{min-height:0;min-width:0;font:inherit;font-size:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;touch-action:manipulation;white-space:nowrap;transition:transform .14s ease,opacity .25s,background .2s,box-shadow .2s}
#dz-root button:active{transform:scale(.94)}
#dz-root h1,#dz-root h2,#dz-root h3,#dz-root p{margin:0}
#dz-root .gl{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none}
#dz-root .vig{position:absolute;inset:0;pointer-events:none;background:radial-gradient(130% 80% at 50% 45%,transparent 55%,var(--vig) 100%)}
#dz-root .fx{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:6}
#dz-root .hud{position:absolute;left:0;right:0;top:0;z-index:4;padding:max(12px,env(safe-area-inset-top)) 16px 0;pointer-events:none}
#dz-root .bar{display:flex;align-items:center;gap:8px}
#dz-root .bar>*{pointer-events:auto}
#dz-root .brand{flex:1;display:flex;align-items:center;gap:8px;font-size:15px;font-weight:850;letter-spacing:.14em;text-transform:uppercase;pointer-events:none}
#dz-root .brand i{width:26px;height:26px;border-radius:8px;display:grid;place-items:center;background:linear-gradient(140deg,var(--ac2),var(--ac));box-shadow:0 6px 14px -6px var(--ac)}
#dz-root .brand i svg{width:16px;height:16px;color:#fff}
#dz-root .ib{width:44px;height:44px;border-radius:15px;display:grid;place-items:center;background:var(--glass);border:1px solid var(--line);box-shadow:var(--sh);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px)}
#dz-root .ib svg{width:21px;height:21px}
#dz-root .res{margin-top:6px;text-align:center;pointer-events:none}
#dz-root .tot{font-size:76px;font-weight:900;letter-spacing:-.05em;line-height:.98;transition:transform .35s cubic-bezier(.3,1.6,.5,1),color .3s}
#dz-root .tot.rolling{color:var(--mu);transform:scale(.92)}
#dz-root .tot.pop{animation:dz-pop .5s cubic-bezier(.3,1.7,.5,1)}
#dz-root .tot.crit{background:linear-gradient(135deg,var(--gold),var(--ac2) 60%,var(--ac));-webkit-background-clip:text;background-clip:text;color:transparent}
#dz-root .fx-l{margin:4px auto 0;max-width:340px!important;font-size:14.5px;font-weight:700;line-height:1.3;color:var(--mu);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;text-wrap:balance}
#dz-root .chips{display:flex;flex-wrap:wrap;justify-content:center;gap:5px;margin:9px auto 0;max-width:340px!important;min-height:26px}
#dz-root .ch{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px 0 7px;border-radius:13px;background:var(--glass);border:1px solid var(--line);font-size:14px;font-weight:800;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);animation:dz-in .35s cubic-bezier(.2,.9,.3,1.3) both}
#dz-root .ch i{width:9px;height:9px;border-radius:3px}
#dz-root .ch.off{opacity:.45;text-decoration:line-through}
#dz-root .chips{transition:opacity .2s}
#dz-root .chips.stale{opacity:.3}
#dz-root .ls .n svg{width:20px;height:20px;color:var(--ac)}
#dz-root .ch.mod{padding:0 9px}
#dz-root .badge{display:inline-block;margin-top:8px;padding:4px 11px;border-radius:11px;background:linear-gradient(90deg,var(--gold),var(--ac2));color:#fff;font-size:12.5px;font-weight:900;letter-spacing:.08em;text-transform:uppercase;animation:dz-pop .5s .1s cubic-bezier(.3,1.7,.5,1) both}
#dz-root .badge.sad{background:#5c667c}
#dz-root .shake{animation:dz-shake .45s ease}
#dz-root .hint{position:absolute;left:50%;z-index:4;transform:translateX(-50%);display:flex;align-items:center;gap:8px;height:40px;padding:0 15px 0 11px;border-radius:20px;background:var(--glass);border:1px solid var(--line);box-shadow:var(--sh);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);font-size:14px;font-weight:700;white-space:nowrap;pointer-events:none;transition:opacity .4s,transform .4s}
#dz-root .hint svg{width:19px;height:19px;color:var(--ac)}
#dz-root .hint.hide{opacity:0;transform:translate(-50%,8px)}
#dz-root .dock{position:absolute;left:0;right:0;bottom:0;z-index:4;padding:0 0 max(16px,calc(env(safe-area-inset-bottom) + 8px));pointer-events:none}
#dz-root .dock>*{pointer-events:auto}
#dz-root .pre{display:flex;gap:7px;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none;padding:2px 16px 10px;touch-action:pan-x}
#dz-root .pre::-webkit-scrollbar{display:none}
#dz-root .pre .lab{flex:none;align-self:center;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--mu);padding-right:2px}
#dz-root .pc{flex:none;display:flex;align-items:center;gap:6px;height:36px;padding:0 13px 0 10px;border-radius:18px;background:var(--glass);border:1px solid var(--line);box-shadow:var(--sh);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);font-size:14px;font-weight:750}
#dz-root .pc em{font-style:normal;font-weight:650;color:var(--mu)}
#dz-root .pc svg{width:15px;height:15px;color:var(--ac)}
#dz-root .pc.mine{border-color:color-mix(in srgb,var(--ac) 35%,transparent)}
#dz-root .panel{margin:0 12px;padding:12px;border-radius:26px;background:var(--card);border:1px solid var(--line);box-shadow:var(--sh);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px)}
#dz-root .pool{display:flex;align-items:center;gap:6px;min-height:34px}
#dz-root .pool .lst{flex:1;min-width:0;display:flex;gap:5px;overflow-x:auto;scrollbar-width:none;touch-action:pan-x;-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 18px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 18px),transparent);padding-right:14px}
#dz-root .pool .lst::-webkit-scrollbar{display:none}
#dz-root .pd{flex:none;display:flex;align-items:center;gap:5px;height:32px;padding:0 7px 0 8px;border-radius:11px;background:var(--sf2);font-size:14px;font-weight:800}
#dz-root .pd i{width:10px;height:10px;border-radius:3px}
#dz-root .pd b{font-weight:700;color:var(--mu)}
#dz-root .pd svg{width:12px;height:12px;color:var(--mu);margin-left:1px}
#dz-root .pool .emp{font-size:14px;font-weight:650;color:var(--mu);padding-left:4px}
#dz-root .tx{flex:none;width:36px;height:32px;border-radius:11px;display:grid;place-items:center;color:var(--mu);background:var(--sf2)}
#dz-root .tx svg{width:17px;height:17px}
#dz-root .rack{display:grid;grid-template-columns:repeat(6,1fr);gap:6px;margin-top:10px}
#dz-root .rk{position:relative;height:60px;border-radius:16px;background:var(--sf2);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;font-size:12.5px;font-weight:800;letter-spacing:.02em}
#dz-root .rk svg{width:27px;height:27px;filter:drop-shadow(0 3px 4px rgba(0,0,0,.18))}
#dz-root .rk sup{position:absolute;top:5px;right:6px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--ac);color:#fff;font-size:11px;font-weight:900;line-height:18px;text-align:center}
#dz-root .rk.full{opacity:.4}
#dz-root .row{display:flex;align-items:center;gap:8px;margin-top:10px}
#dz-root .step{flex:none;display:flex;align-items:center;height:54px;border-radius:18px;background:var(--sf2)}
#dz-root .step button{width:40px;height:54px;display:grid;place-items:center;border-radius:18px}
#dz-root .step button svg{width:18px;height:18px}
#dz-root .step b{min-width:34px;text-align:center;font-size:17px;font-weight:850}
#dz-root .keep{flex:none;height:54px;padding:0 12px;border-radius:18px;background:var(--sf2);display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:1px;min-width:86px}
#dz-root .keep span{font-size:10.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--mu)}
#dz-root .keep b{font-size:15px;font-weight:850}
#dz-root .roll{flex:1;min-width:0;height:54px;border-radius:18px;display:flex;align-items:center;justify-content:center;gap:9px;background:linear-gradient(135deg,var(--ac2),var(--ac) 70%);color:#fff;font-size:18px;font-weight:850;letter-spacing:-.01em;box-shadow:0 12px 24px -10px color-mix(in srgb,var(--ac) 80%,transparent)}
#dz-root .roll svg{width:22px;height:22px}
#dz-root .roll[disabled]{opacity:.5}
#dz-root.compact .pre,#dz-root.compact .pool,#dz-root.compact .rack,#dz-root.compact .chips,#dz-root.compact .brand span,#dz-root.compact .hint{display:none}
#dz-root.compact .hud{padding-top:10px}
#dz-root.compact .res{position:absolute;left:66px;right:66px;top:8px;margin:0}
#dz-root.compact .tot{font-size:40px}
#dz-root.compact .fx-l{font-size:12.5px;margin-top:1px;-webkit-line-clamp:1}
#dz-root.compact .badge{display:none}
#dz-root.compact .panel{padding:8px;border-radius:22px}
#dz-root.compact .row{margin-top:0}
#dz-root.compact .step,#dz-root.compact .keep,#dz-root.compact .roll{height:48px}
#dz-root.compact .step button{height:48px}
#dz-root.compact .dock{padding-bottom:max(10px,env(safe-area-inset-bottom))}
#dz-root .scrim{position:absolute;inset:0;z-index:8;background:rgba(8,12,28,.4);opacity:0;pointer-events:none;transition:opacity .3s}
#dz-root .scrim.show{opacity:1;pointer-events:auto}
#root #dz-root .sheet{max-height:88%!important}
#dz-root .sheet{position:absolute;left:0;right:0;bottom:0;z-index:9;display:flex;flex-direction:column;border-radius:28px 28px 0 0;background:var(--card);border:1px solid var(--line);border-bottom:0;box-shadow:0 -20px 50px -20px rgba(10,15,40,.5);transform:translateY(105%);transition:transform .42s cubic-bezier(.2,.85,.25,1);touch-action:pan-y;backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px)}
#dz-root.dark .sheet{background:#161d31}
#dz-root.light .sheet{background:#fbfcfe}
#dz-root .sheet.show{transform:translateY(0)}
#dz-root .sec button.sure{color:#fff;background:var(--ac);padding:0 11px;border-radius:10px}
#dz-root .sheet.drag{transition:none}
#dz-root .grab{flex:none;padding:10px 0 4px;display:grid;place-items:center;touch-action:none}
#dz-root .grab i{width:40px;height:5px;border-radius:3px;background:var(--line)}
#dz-root.dark .grab i{background:rgba(255,255,255,.22)}
#dz-root .sh-head{flex:none;display:flex;align-items:center;gap:10px;padding:4px 16px 10px;touch-action:none}
#dz-root .sh-head h2{flex:1;font-size:23px;font-weight:850;letter-spacing:-.02em}
#dz-root .sh-body{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:0 16px max(22px,calc(env(safe-area-inset-bottom) + 12px))}
#dz-root .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
#dz-root .stats div{padding:10px 12px;border-radius:16px;background:var(--sf2)}
#dz-root .stats span{display:block;font-size:11px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu)}
#dz-root .stats b{display:block;margin-top:2px;font-size:21px;font-weight:850;letter-spacing:-.02em}
#dz-root .sec{display:flex;align-items:center;justify-content:space-between;margin:20px 2px 8px;font-size:12.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--mu)}
#dz-root .sec button{font-size:13.5px;font-weight:750;letter-spacing:0;text-transform:none;color:var(--ac);height:30px}
#dz-root .savef{display:flex;gap:8px}
#dz-root .savef input{flex:1;min-width:0;height:48px;padding:0 14px;border-radius:15px;border:1px solid var(--line);background:var(--sf2);color:var(--tx);font:inherit;font-size:16px;font-weight:600;outline:none}
#dz-root .savef input:focus{border-color:var(--ac)}
#dz-root .savef button{flex:none;height:48px;padding:0 18px;border-radius:15px;background:var(--ac);color:#fff;font-size:15.5px;font-weight:850}
#dz-root .savef-n{margin-top:6px;font-size:13px;font-weight:600;color:var(--mu)}
#dz-root .ls{list-style:none;margin:0;padding:0}
#dz-root .ls li{display:flex;align-items:center;gap:10px;min-height:58px;padding:6px 0;border-bottom:1px solid var(--line);animation:dz-in .35s cubic-bezier(.2,.9,.3,1.2) both}
#dz-root .ls .n{flex:none;width:52px;height:44px;border-radius:14px;display:grid;place-items:center;background:var(--sf2);font-size:20px;font-weight:900;letter-spacing:-.03em}
#dz-root .ls .n.crit{background:linear-gradient(135deg,var(--gold),var(--ac2));color:#fff}
#dz-root .ls .m{flex:1;min-width:0}
#dz-root .ls .m b{display:block;font-size:15.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dz-root .ls .m span{display:block;margin-top:1px;font-size:13px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dz-root .ls .go{flex:none;height:38px;padding:0 14px;border-radius:13px;background:color-mix(in srgb,var(--ac) 14%,transparent);color:var(--ac);font-size:14.5px;font-weight:850}
#dz-root.dark .ls .go{color:#ff7d93}
#dz-root .ls .del{flex:none;width:38px;height:38px;border-radius:13px;display:grid;place-items:center;color:var(--mu)}
#dz-root .ls .del svg{width:17px;height:17px}
#dz-root .ls .tm{flex:none;font-size:12.5px;font-weight:650;color:var(--mu)}
#dz-root .empty{padding:18px 8px;text-align:center;font-size:14px;font-weight:600;color:var(--mu);line-height:1.45}
#dz-root .warn{display:flex;align-items:center;gap:10px;margin:4px 0 6px;padding:10px 12px;border-radius:14px;background:color-mix(in srgb,var(--ac) 12%,transparent);font-size:13.5px;font-weight:650;line-height:1.3}
#dz-root .warn span{flex:1}
#dz-root .warn button{height:36px;padding:0 13px;border-radius:11px;background:var(--card);font-size:14px;font-weight:850}
#dz-root .toast{position:absolute;left:16px;right:16px;top:max(64px,calc(env(safe-area-inset-top) + 52px));z-index:10;margin:0 auto;width:fit-content;padding:11px 16px;border-radius:16px;background:var(--card);border:1px solid var(--line);box-shadow:var(--sh);font-size:14px;font-weight:650;line-height:1.35;text-align:center;opacity:0;transform:translateY(-8px);transition:opacity .25s,transform .25s;pointer-events:none}
#dz-root .toast.show{opacity:1;transform:none}
#dz-root .load{position:absolute;inset:0;z-index:11;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:24px;text-align:center;background:var(--felt)}
#dz-root .load p{font-size:15px;font-weight:600;color:var(--mu);line-height:1.45;max-width:290px}
#dz-root .load h3{font-size:18px;font-weight:850}
#dz-root .load .roll{flex:none;padding:0 30px}
#dz-root .sk{display:flex;gap:14px}
#dz-root .sk i{width:58px;height:58px;border-radius:16px;background:linear-gradient(100deg,var(--sf2) 30%,color-mix(in srgb,var(--ac) 18%,var(--sf2)) 50%,var(--sf2) 70%);background-size:300% 100%;animation:dz-shim 1.3s linear infinite;border:1px solid var(--line);transform:rotate(-8deg)}
#dz-root .sk i:nth-child(2){transform:rotate(12deg) translateY(10px);animation-delay:.15s}
#dz-root .sk i:nth-child(3){transform:rotate(-3deg);animation-delay:.3s}
#dz-root.paused *{animation-play-state:paused!important}
@keyframes dz-in{from{opacity:0;transform:translateY(8px) scale(.9)}to{opacity:1;transform:none}}
@keyframes dz-pop{0%{transform:scale(.6)}60%{transform:scale(1.08)}100%{transform:scale(1)}}
@keyframes dz-shim{0%{background-position:100% 0}100%{background-position:-100% 0}}
@keyframes dz-shake{0%,100%{transform:none}20%{transform:translateX(-7px)}40%{transform:translateX(6px)}60%{transform:translateX(-4px)}80%{transform:translateX(2px)}}
@media (prefers-reduced-motion: reduce){#dz-root *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'dz-root'
  mount.replaceChildren(style, app)
  const svg = (p, sw = 2.1) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`
  const IC = {
    die: '<rect x="4" y="4" width="16" height="16" rx="4"/><circle cx="9" cy="9" r="1.2" fill="currentColor"/><circle cx="15" cy="15" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
    hist: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1"/><path d="M3.5 4.5v4h4"/><path d="M12 8v4.5l3 2"/>',
    snd: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>',
    mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
    minus: '<path d="M6 12h12"/>', plus: '<path d="M12 6v12M6 12h12"/>',
    x: '<path d="M7 7l10 10M17 7L7 17"/>',
    bm: '<path d="M7 4h10v16l-5-3.5L7 20z"/>',
    flick: '<path d="M9 13V6.5a1.5 1.5 0 0 1 3 0V12"/><path d="M12 11.5a1.5 1.5 0 0 1 3 0V13"/><path d="M15 12.5a1.5 1.5 0 0 1 3 0V16a5 5 0 0 1-5 5h-1a5 5 0 0 1-4.2-2.3L6 15.5a1.5 1.5 0 0 1 2.4-1.8L9 14.5"/><path d="M16 3.5l3 -1M19.5 6l2-.5"/>',
    trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/>'
  }
  // die silhouettes for the rack
  const SHAPE = {
    4: '<path d="M12 3.2L21 19.5H3z"/><path d="M12 3.2v16.3" opacity=".55"/>',
    6: '<rect x="4" y="4" width="16" height="16" rx="3.4"/><circle cx="9" cy="9" r="1.4" fill="#d61f45" stroke="none"/><circle cx="15" cy="15" r="1.4" fill="#d61f45" stroke="none"/>',
    8: '<path d="M12 2.5L20.5 12 12 21.5 3.5 12z"/><path d="M3.5 12h17" opacity=".55"/>',
    10: '<path d="M12 2.5L21 10.5 12 21.5 3 10.5z"/><path d="M3 10.5l9 3 9-3M12 13.5v8" opacity=".55"/>',
    12: '<path d="M12 2.6l9 6.5-3.4 10.5H6.4L3 9.1z"/><path d="M12 7l4.3 3.1-1.6 5H9.3l-1.6-5z" opacity=".55"/>',
    20: '<path d="M12 2.5l8.3 4.8v9.4L12 21.5l-8.3-4.8V7.3z"/><path d="M12 7.6l4.4 7.6H7.6zM12 2.5v5.1M3.7 16.7l3.9-1.5M20.3 16.7l-3.9-1.5" opacity=".55"/>'
  }
  const shapeSvg = (s) => `<svg viewBox="0 0 24 24" fill="${DIE[s].body}" stroke="${s === 6 ? '#a9a39a' : 'rgba(255,255,255,.9)'}" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true">${SHAPE[s]}</svg>`
  app.innerHTML = `
<canvas class="gl" aria-label="Dice tray. Tap to roll, flick to throw, tap a die to reroll it."></canvas>
<div class="vig"></div>
<canvas class="fx"></canvas>
<div class="hud">
  <div class="bar">
    <div class="brand"><i>${svg(IC.die, 2)}</i><span>Dice</span></div>
    <button class="ib" data-a="sheet" aria-label="Saved rolls and history">${svg(IC.hist)}</button>
    <button class="ib" data-a="mute" aria-label="Sound"></button>
  </div>
  <div class="res" aria-live="polite"><div class="tot">–</div><div class="fx-l"></div><div class="chips"></div><div class="bdg"></div></div>
</div>
<div class="hint hide">${svg(IC.flick, 1.8)}<span>Flick the felt to throw · tap a die to reroll</span></div>
<div class="dock">
  <div class="pre"></div>
  <div class="panel">
    <div class="pool"><div class="lst"></div><button class="tx" data-a="clear" aria-label="Remove all dice">${svg(IC.trash, 2)}</button></div>
    <div class="rack">${SIDES.map((s) => `<button class="rk" data-add="${s}" aria-label="Add a ${DIE[s].name}">${shapeSvg(s)}<span>${DIE[s].name}</span><sup hidden></sup></button>`).join('')}</div>
    <div class="row">
      <div class="step"><button data-a="mod-" aria-label="Lower modifier">${svg(IC.minus, 2.4)}</button><b class="modv">+0</b><button data-a="mod+" aria-label="Raise modifier">${svg(IC.plus, 2.4)}</button></div>
      <button class="keep" data-a="keep" aria-label="Change how dice are totalled"><span>Keep</span><b>Sum</b></button>
      <button class="roll" data-a="roll">${svg(IC.die, 2.2)}<span>Roll</span></button>
    </div>
  </div>
</div>
<div class="toast" role="status"></div>
<div class="scrim" data-a="close"></div>
<div class="sheet" role="dialog" aria-label="Rolls"><div class="grab"><i></i></div><div class="sh-head"><h2>Rolls</h2><button class="ib" data-a="close" aria-label="Close">${svg(IC.x)}</button></div><div class="sh-body"></div></div>
<div class="load"><div class="sk"><i></i><i></i><i></i></div><p>Warming up the dice…</p></div>`
  const $ = (s) => app.querySelector(s)
  const glCanvas = $('.gl'), fxCanvas = $('.fx'), hud = $('.hud'), dock = $('.dock'), loadEl = $('.load')
  const totEl = $('.tot'), fxlEl = $('.fx-l'), chipsEl = $('.chips'), bdgEl = $('.bdg'), hintEl = $('.hint')
  const preEl = $('.pre'), poolEl = $('.pool .lst'), modEl = $('.modv'), keepEl = $('.keep b'), rollBtn = $('.roll')
  const sheet = $('.sheet'), scrim = $('.scrim'), sheetBody = $('.sh-body'), toastEl = $('.toast')

  function applyTheme() {
    const dark = !!ctx.theme?.dark
    app.classList.toggle('dark', dark); app.classList.toggle('light', !dark)
    if (THREE && renderer) { paintFelt(); lightsForTheme(); if (!playing && dice.some((d) => d.value)) showResult(false); draw() }
  }
  let toastT = 0
  function toast(msg) { toastEl.textContent = msg; toastEl.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('show'), 2600) }
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── store: saved rolls + history ─────────────────────────
  let saved = [] // [{ key, name, pool, mod, keep, at }]
  let history = [] // newest first
  let storeError = ''
  let histLoaded = false // until the stored series has been read, writing it would erase it
  async function loadStore() {
    storeError = ''
    try {
      const rows = await ctx.store.list()
      const s = [], h = []
      for (const r of rows || []) {
        const v = r?.value
        if (!v || typeof v !== 'object') continue
        if (String(r.key).startsWith('roll:') && Array.isArray(v.pool)) s.push({ key: r.key, name: String(v.name || 'Roll').slice(0, 40), pool: v.pool.filter((x) => SIDES.includes(x)).slice(0, MAX_DICE), mod: v.mod | 0, keep: KEEPS[v.keep] ? v.keep : 'sum', at: v.at || 0 })
        else if (r.key === 'history' && Array.isArray(v.items)) h.push(...v.items.filter((x) => x && Number.isFinite(x.t)))
      }
      saved = s.filter((x) => x.pool.length).sort((a, b) => b.at - a.at)
      const seen = new Set(h.map((x) => x.at + ':' + x.t))
      history = h.concat(history.filter((x) => !seen.has(x.at + ':' + x.t))).sort((a, b) => b.at - a.at).slice(0, 60)
      if (!histLoaded) { histLoaded = true; if (pendingHist) persistHistory() }
    } catch (e) { storeError = (e && e.message) || 'Storage is not responding.' }
  }
  let histT = 0, pendingHist = false
  function writeHistory() {
    clearTimeout(histT); histT = 0
    if (!pendingHist || !histLoaded) return
    pendingHist = false
    Promise.resolve().then(() => ctx.store.put('history', { items: history.slice(0, 60) })).catch(() => { pendingHist = true; toast("Couldn't save your history right now.") })
  }
  function persistHistory() {
    pendingHist = true
    clearTimeout(histT)
    if (histLoaded) histT = setTimeout(writeHistory, 600)
  }
  // a roll made just before the widget closes or backgrounds is still written
  cleanups.push(writeHistory)

  // ───────────────────────── sound (synthesised) ─────────────────────────
  let actx = null, noise = null, sndBudget = 0
  function ensureAudio() {
    if (actx || muted) return
    try {
      const AC = window.AudioContext || window.webkitAudioContext
      if (!AC) return
      actx = new AC()
      noise = actx.createBuffer(1, Math.floor(actx.sampleRate * 0.06), actx.sampleRate)
      const d = noise.getChannelData(0)
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3)
    } catch { actx = null }
  }
  function clack(strength, pitch) {
    if (muted || !actx || !noise || sndBudget <= 0) return
    sndBudget--
    try {
      if (actx.state === 'suspended') actx.resume()
      const t = actx.currentTime
      const src = actx.createBufferSource(); src.buffer = noise
      src.playbackRate.value = 0.8 + Math.random() * 0.5
      const bp = actx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = pitch * (0.85 + Math.random() * 0.3); bp.Q.value = 2.2
      const g = actx.createGain(); g.gain.setValueAtTime(Math.min(0.55, 0.08 + strength * 0.05), t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.07)
      src.connect(bp).connect(g).connect(actx.destination); src.start(t); src.stop(t + 0.08)
    } catch {}
  }
  function chime(up) {
    if (muted || !actx) return
    try {
      const t = actx.currentTime
      const notes = up ? [659, 880, 1175, 1568] : [392, 330]
      notes.forEach((f, i) => {
        const o = actx.createOscillator(), g = actx.createGain()
        o.type = 'triangle'; o.frequency.value = f
        g.gain.setValueAtTime(0.0001, t + i * 0.07); g.gain.exponentialRampToValueAtTime(0.16, t + i * 0.07 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.07 + 0.4)
        o.connect(g).connect(actx.destination); o.start(t + i * 0.07); o.stop(t + i * 0.07 + 0.45)
      })
    } catch {}
  }
  cleanups.push(() => { try { actx?.close() } catch {} })

  // ───────────────────────── three.js scene ─────────────────────────
  let THREE = null, renderer = null, scene = null, camera = null, sun = null, hemi = null, felt = null, feltTex = null, envRT = null
  const kinds = {} // sides -> { verts:[V3], faces:[{n, idx, value}], vval:[], geo, tex, R }
  let dice = [] // { sides, mesh, mat, p, q, value, kept, scale, removing }
  const bounds = { x0: -3, x1: 3, z0: -3, z1: 3 }
  let bootTries = 0, hintT = 0
  cleanups.push(() => clearTimeout(hintT))

  async function boot() {
    loadEl.style.display = ''
    loadEl.innerHTML = '<div class="sk"><i></i><i></i><i></i></div><p>Warming up the dice…</p>'
    const url = 'https://esm.sh/three@0.160.0' + (bootTries++ ? `?retry=${bootTries}` : '')
    const [three] = await Promise.all([import(url).catch((e) => ({ __err: e })), loadStore()])
    if (!three || three.__err) {
      loadEl.innerHTML = `<h3>The 3D dice didn't load</h3><p>Check your connection, then try again.</p><button class="roll" data-a="retry">Retry</button>`
      return
    }
    THREE = three
    try { setup() } catch (e) {
      try { renderer?.dispose() } catch {}
      renderer = null; THREE = null
      loadEl.innerHTML = `<h3>3D isn't available here</h3><p>${esc(e?.message || 'WebGL could not start on this device.')}</p><button class="roll" data-a="retry">Retry</button>`
      return
    }
    loadEl.style.display = 'none'
    if (storeError) toast("Saved rolls didn't load. Open Rolls to retry.")
    renderPresets(); renderPool()
    introDrop()
    clearTimeout(hintT)
    if (!hintDone) hintT = setTimeout(() => { if (!hintDone) hintEl.classList.remove('hide') }, 2200)
  }

  function setup() {
    renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, alpha: false, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.05
    scene = new THREE.Scene()
    // a tiny studio for reflections on the resin (built here, no extra import)
    const pm = new THREE.PMREMGenerator(renderer)
    const env = new THREE.Scene()
    const box = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshBasicMaterial({ color: 0x3a3f4f, side: THREE.BackSide }))
    env.add(box)
    const panel = (c, x, y, z, w, h) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0, 0); env.add(m); return m }
    panel(0xffffff, 0, 9.5, 0, 12, 12); panel(0xfff1dc, -9.5, 3, 2, 6, 10); panel(0xdfe9ff, 9.5, 2, -3, 5, 8)
    envRT = pm.fromScene(env, 0.035)
    scene.environment = envRT.texture
    env.traverse((o) => { o.geometry?.dispose(); o.material?.dispose() })
    pm.dispose()
    hemi = new THREE.HemisphereLight(0xffffff, 0x445066, 0.9)
    scene.add(hemi)
    sun = new THREE.DirectionalLight(0xffffff, 2.2)
    sun.castShadow = true
    sun.shadow.mapSize.set(1024, 1024)
    sun.shadow.bias = -0.0006
    sun.shadow.normalBias = 0.02
    sun.shadow.radius = 4
    scene.add(sun); scene.add(sun.target)
    camera = new THREE.PerspectiveCamera(28, 1, 1, 400)
    const fc = document.createElement('canvas'); fc.width = fc.height = 256
    feltTex = new THREE.CanvasTexture(fc); feltTex.colorSpace = THREE.SRGBColorSpace
    feltTex.wrapS = feltTex.wrapT = THREE.RepeatWrapping; feltTex.repeat.set(24, 24); feltTex.anisotropy = 4
    felt = new THREE.Mesh(new THREE.PlaneGeometry(120, 120), new THREE.MeshStandardMaterial({ map: feltTex, roughness: 1, metalness: 0, envMapIntensity: 0.25 }))
    felt.rotation.x = -Math.PI / 2
    felt.receiveShadow = true
    scene.add(felt)
    for (const s of SIDES) kinds[s] = buildKind(s)
    paintFelt(); lightsForTheme()
    resize()
    const ro = new ResizeObserver(() => { resize(); draw() })
    ro.observe(app)
    cleanups.push(() => ro.disconnect())
    cleanups.push(() => {
      cancelAnimationFrame(raf); raf = 0
      for (const d of dice) d.mat.dispose()
      for (const s of SIDES) { kinds[s]?.geo.dispose(); kinds[s]?.tex.dispose() }
      try { felt.geometry.dispose(); felt.material.dispose(); feltTex.dispose(); envRT?.dispose() } catch {}
      renderer?.dispose()
    })
  }
  function paintFelt() {
    const dark = !!ctx.theme?.dark
    const c = feltTex.image, g = c.getContext('2d')
    g.fillStyle = dark ? '#16203a' : '#dbe1ea'; g.fillRect(0, 0, 256, 256)
    // fibres: a seeded speckle so the felt reads as cloth, not a flat fill
    let s = 7
    const r = () => ((s = (s * 16807) % 2147483647) / 2147483647)
    for (let i = 0; i < 2600; i++) {
      const x = r() * 256, y = r() * 256, a = r() * Math.PI, l = 2 + r() * 5
      g.strokeStyle = dark ? `rgba(${r() < 0.5 ? '255,255,255' : '0,0,10'},${0.025 + r() * 0.05})` : `rgba(${r() < 0.5 ? '255,255,255' : '40,52,80'},${0.05 + r() * 0.08})`
      g.lineWidth = 0.8
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke()
    }
    feltTex.needsUpdate = true
    renderer.setClearColor(dark ? 0x121a2c : 0xd3dae4, 1)
  }
  function lightsForTheme() {
    const dark = !!ctx.theme?.dark
    hemi.intensity = dark ? 0.6 : 1.25
    hemi.groundColor.set(dark ? 0x0a1020 : 0x8a94aa)
    sun.intensity = dark ? 2.0 : 2.3
    felt.material.color.set(dark ? 0xa8b4d8 : 0xffffff)
  }

  // ── geometry: convex polyhedra, faces found from the vertex set, values like real dice ──
  function rawVerts(s) {
    const P = (1 + Math.sqrt(5)) / 2, iP = 1 / P
    if (s === 4) return [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]]
    if (s === 6) { const o = []; for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) o.push([x, y, z]); return o }
    if (s === 8) return [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
    if (s === 10) {
      const h = 0.105, c36 = Math.cos(Math.PI / 5), H = h * (1 + c36) / (1 - c36), o = [[0, H, 0], [0, -H, 0]]
      for (let k = 0; k < 5; k++) { const a = k * 2 * Math.PI / 5, b = a + Math.PI / 5; o.push([Math.cos(a), h, Math.sin(a)], [Math.cos(b), -h, Math.sin(b)]) }
      return o
    }
    if (s === 12) {
      const o = []
      for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) o.push([x, y, z])
      for (const a of [-1, 1]) for (const b of [-1, 1]) o.push([0, a * iP, b * P], [a * iP, b * P, 0], [a * P, 0, b * iP])
      return o
    }
    const o = []
    for (const a of [-1, 1]) for (const b of [-1, 1]) o.push([0, a, b * P], [a, b * P, 0], [a * P, 0, b])
    return o
  }
  const SIZE = { 4: 1.12, 6: 0.86, 8: 0.92, 10: 0.92, 12: 0.94, 20: 0.98 }
  function buildKind(s) {
    const V = rawVerts(s).map((a) => new THREE.Vector3(...a))
    const R0 = Math.max(...V.map((v) => v.length()))
    V.forEach((v) => v.multiplyScalar(SIZE[s] / R0))
    const R = SIZE[s]
    // faces: every plane through 3 vertices with all others on one side
    const faces = [], keys = new Set(), eps = 1e-4
    const t1 = new THREE.Vector3(), t2 = new THREE.Vector3()
    for (let i = 0; i < V.length; i++) for (let j = i + 1; j < V.length; j++) for (let k = j + 1; k < V.length; k++) {
      const n = t1.subVectors(V[j], V[i]).cross(t2.subVectors(V[k], V[i])).clone()
      if (n.length() < 1e-6) continue
      n.normalize()
      let d = n.dot(V[i]), pos = 0, neg = 0
      for (const v of V) { const q = n.dot(v) - d; if (q > eps) pos++; else if (q < -eps) neg++ }
      if (pos && neg) continue
      if (pos) { n.negate(); d = -d }
      const key = [n.x, n.y, n.z].map((x) => Math.round(x * 1000)).join(',')
      if (keys.has(key)) continue
      keys.add(key)
      const idx = V.map((v, m) => (Math.abs(n.dot(v) - d) < eps ? m : -1)).filter((m) => m >= 0)
      const c = new THREE.Vector3(); idx.forEach((m) => c.add(V[m])); c.multiplyScalar(1 / idx.length)
      const ref = V[idx[0]].clone().sub(c).normalize()
      const ang = (m) => { const a = V[m].clone().sub(c).normalize(); return Math.atan2(ref.clone().cross(a).dot(n), ref.dot(a)) }
      idx.sort((a, b) => ang(a) - ang(b))
      faces.push({ n, idx, c, value: 0 })
    }
    // values: opposite faces sum to s + 1 (where opposites exist), a D4 numbers its corners
    const vval = []
    if (s === 4) V.forEach((_, i) => { vval[i] = i + 1 })
    else {
      const order = faces.map((f, i) => i).sort((a, b) => (faces[b].n.y - faces[a].n.y) || (faces[b].n.x - faces[a].n.x) || (faces[b].n.z - faces[a].n.z))
      let v = 1
      // spread low and high numbers around the die instead of clustering them
      for (const i of order) {
        if (faces[i].value) continue
        const op = faces.findIndex((f) => f.n.dot(faces[i].n) < -0.999)
        faces[i].value = v
        if (op >= 0) faces[op].value = s + 1 - v
        v++
      }
    }
    // atlas: one cell per face
    const cols = Math.ceil(Math.sqrt(faces.length)), rows = Math.ceil(faces.length / cols), CP = 176
    const cv = document.createElement('canvas'); cv.width = cols * CP; cv.height = rows * CP
    const g = cv.getContext('2d')
    const pos = [], nor = [], uv = []
    faces.forEach((f, fi) => {
      const cx = (fi % cols) * CP + CP / 2, cy = Math.floor(fi / cols) * CP + CP / 2
      let up
      if (s === 10) { const pole = f.idx.reduce((a, m) => (Math.abs(V[m].y) > Math.abs(V[a].y) ? m : a), f.idx[0]); up = V[pole].clone().sub(f.c) }
      else if (s === 6) up = V[f.idx[0]].clone().add(V[f.idx[1]]).multiplyScalar(0.5).sub(f.c)
      else up = V[f.idx[0]].clone().sub(f.c)
      up.addScaledVector(f.n, -up.dot(f.n)).normalize()
      const rt = up.clone().cross(f.n).normalize()
      const p2 = f.idx.map((m) => { const d = V[m].clone().sub(f.c); return [d.dot(rt), d.dot(up)] })
      const ext = Math.max(...p2.map(([x, y]) => Math.max(Math.abs(x), Math.abs(y))))
      const k = (CP / 2) * 0.97 / ext
      const px = p2.map(([x, y]) => [cx + x * k, cy - y * k])
      // draw the face: resin fill, bevelled rim, glyphs
      g.save()
      g.beginPath(); px.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath()
      g.clip()
      const gr = g.createRadialGradient(cx - CP * 0.1, cy - CP * 0.14, CP * 0.05, cx, cy, CP * 0.62)
      gr.addColorStop(0, shade(DIE[s].body, 0.12)); gr.addColorStop(1, shade(DIE[s].body, -0.1))
      g.fillStyle = gr; g.fillRect(cx - CP / 2, cy - CP / 2, CP, CP)
      g.lineJoin = 'round'
      g.strokeStyle = shade(DIE[s].body, -0.32); g.lineWidth = CP * 0.07; g.stroke()
      g.strokeStyle = 'rgba(255,255,255,.28)'; g.lineWidth = CP * 0.025
      g.beginPath(); px.forEach(([x, y], i) => { const ix = cx + (x - cx) * 0.9, iy = cy + (y - cy) * 0.9; i ? g.lineTo(ix, iy) : g.moveTo(ix, iy) }); g.closePath(); g.stroke()
      g.fillStyle = DIE[s].ink
      g.textAlign = 'center'; g.textBaseline = 'middle'
      if (s === 6) pips(g, cx, cy, CP * 0.19, CP * 0.078, f.value, DIE[s].ink)
      else if (s === 4) {
        g.font = `900 ${CP * 0.2}px ${FONT}`
        f.idx.forEach((m, i) => {
          const [vx, vy] = px[i], tx = cx + (vx - cx) * 0.5, ty = cy + (vy - cy) * 0.5
          g.save(); g.translate(tx, ty); g.rotate(Math.atan2(vx - cx, -(vy - cy))); glyph(g, String(vval[m]), 0, 0, DIE[s].ink); g.restore()
        })
      } else {
        const fs = { 8: 0.36, 10: 0.3, 12: 0.38, 20: 0.31 }[s]
        g.font = `900 ${CP * fs * (s === 10 && f.value > 9 ? 0.78 : 1)}px ${FONT}`
        const ty = s === 20 || s === 8 ? cy + CP * 0.06 : s === 10 ? cy - CP * 0.02 : cy
        glyph(g, String(f.value), cx, ty, DIE[s].ink)
        if ((f.value === 6 || f.value === 9) && s >= 8) { g.fillRect(cx - CP * 0.07, ty + CP * fs * 0.48, CP * 0.14, CP * 0.028) }
      }
      g.restore()
      // triangles (fan) with this face's uvs
      const UV = px.map(([x, y]) => [x / cv.width, 1 - y / cv.height])
      for (let i = 1; i < f.idx.length - 1; i++) for (const t of [0, i, i + 1]) {
        const v = V[f.idx[t]]; pos.push(v.x, v.y, v.z); nor.push(f.n.x, f.n.y, f.n.z); uv.push(UV[t][0], UV[t][1])
      }
    })
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8
    return { V, faces, vval, geo, tex, R, I: 0.26 * R * R, rr: R * (s === 4 ? 0.62 : s === 10 ? 0.8 : 0.84) }
  }
  function glyph(g, t, x, y, ink) {
    const light = ink === '#ffffff'
    g.save()
    g.fillStyle = light ? 'rgba(0,0,0,.28)' : 'rgba(255,255,255,.35)'
    g.fillText(t, x, y + 2.5)
    g.fillStyle = ink; g.fillText(t, x, y)
    g.restore()
  }
  function pips(g, cx, cy, sp, r, v, ink) {
    const at = { 1: [[0, 0]], 2: [[-1, -1], [1, 1]], 3: [[-1, -1], [0, 0], [1, 1]], 4: [[-1, -1], [1, -1], [-1, 1], [1, 1]], 5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]], 6: [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]] }[v]
    for (const [x, y] of at) {
      const rr = v === 1 ? r * 1.45 : r
      g.fillStyle = 'rgba(80,50,30,.25)'; g.beginPath(); g.arc(cx + x * sp, cy + y * sp + 2, rr, 0, 7); g.fill()
      const gr = g.createRadialGradient(cx + x * sp - rr * 0.3, cy + y * sp - rr * 0.3, 0, cx + x * sp, cy + y * sp, rr)
      gr.addColorStop(0, shade(ink, 0.15)); gr.addColorStop(1, shade(ink, -0.25))
      g.fillStyle = gr; g.beginPath(); g.arc(cx + x * sp, cy + y * sp, rr, 0, 7); g.fill()
    }
  }
  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16)
    const f = (c) => Math.round(Math.max(0, Math.min(255, amt > 0 ? c + (255 - c) * amt : c * (1 + amt))))
    return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`
  }

  function makeDie(sides) {
    const k = kinds[sides]
    const mat = new THREE.MeshPhysicalMaterial({ map: k.tex, roughness: 0.32, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.12, envMapIntensity: 0.9, transparent: false })
    const mesh = new THREE.Mesh(k.geo, mat)
    mesh.position.set(0, -50, 0)
    mesh.castShadow = true; mesh.receiveShadow = true
    scene.add(mesh)
    return { sides, mesh, mat, p: new THREE.Vector3(), q: new THREE.Quaternion(), value: 0, kept: true, scale: 1, removing: 0 }
  }
  // a die that doesn't count goes matte and dark, like it's been set aside
  function dimDie(d, off) {
    const dark = !!ctx.theme?.dark
    if (off) { d.mat.color.set(dark ? 0x7a84a6 : 0x8a90a0); d.mat.clearcoat = 0; d.mat.envMapIntensity = 0.2; d.mat.roughness = 0.8 }
    else { d.mat.color.setScalar(1); d.mat.clearcoat = 1; d.mat.envMapIntensity = 0.9; d.mat.roughness = 0.32 }
  }
  function dropDie(d) { scene.remove(d.mesh); d.mat.dispose() }

  // ───────────────────────── layout: camera framed on the tray between HUD and dock ─────────
  let W = 1, H = 1, trayTop = 0, trayBot = 1, hintZ = 0
  function resize() {
    W = app.clientWidth || 1; H = app.clientHeight || 1
    app.classList.toggle('compact', H < 560)
    renderer.setSize(W, H, false)
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    fxCanvas.width = Math.round(W * dpr); fxCanvas.height = Math.round(H * dpr)
    const ar = app.getBoundingClientRect()
    trayTop = Math.min(H * 0.45, hudBottom() - ar.top + 6)
    trayBot = Math.max(trayTop + 80, dock.getBoundingClientRect().top - ar.top - 4)
    const trayH = trayBot - trayTop, mid = (trayTop + trayBot) / 2
    const ppu = Math.max(26, Math.min(70, Math.min(W / 6.6, trayH / 4.4)))
    const tanH = Math.tan((camera.fov * Math.PI / 180) / 2)
    const dist = (H / 2) / (tanH * ppu)
    const tilt = 0.2
    camera.aspect = W / H
    camera.position.set(0, dist * Math.cos(tilt), dist * Math.sin(tilt))
    camera.lookAt(0, 0, 0)
    camera.setViewOffset(W, H, 0, H / 2 - mid, W, H)
    camera.updateProjectionMatrix(); camera.updateMatrixWorld()
    // walls from the four tray corners projected on the felt
    const hit = (sx, sy) => {
      const v = new THREE.Vector3((sx / W) * 2 - 1, -(sy / H) * 2 + 1, 0.5).unproject(camera).sub(camera.position).normalize()
      const t = -camera.position.y / v.y
      return camera.position.clone().addScaledVector(v, t)
    }
    const tl = hit(14, trayTop), br = hit(W - 14, trayBot)
    bounds.x1 = Math.min(Math.abs(br.x), Math.abs(tl.x)); bounds.x0 = -bounds.x1
    bounds.z0 = tl.z; bounds.z1 = br.z
    const span = Math.max(bounds.x1 * 2, bounds.z1 - bounds.z0)
    sun.position.set(-span * 0.45, 14, (bounds.z0 + bounds.z1) / 2 + span * 0.35)
    sun.target.position.set(0, 0, (bounds.z0 + bounds.z1) / 2)
    const sc = sun.shadow.camera
    sc.left = -span * 0.9; sc.right = span * 0.9; sc.top = span * 0.9; sc.bottom = -span * 0.9; sc.near = 1; sc.far = 40
    sc.updateProjectionMatrix()
    hintEl.style.top = `${trayBot - 52}px`
    hintZ = hit(W / 2, trayBot - 60).z
    // keep resting dice inside a tray that shrank
    for (const d of dice) {
      const m = kinds[d.sides].R * 0.7
      d.p.x = Math.max(bounds.x0 + m, Math.min(bounds.x1 - m, d.p.x)); d.p.z = Math.max(bounds.z0 + m, Math.min(bounds.z1 - m, d.p.z))
      if (!playing) d.mesh.position.copy(d.p)
    }
  }
  function hudBottom() {
    // the result block's height changes with chips; reserve the tallest it gets
    const r = hud.getBoundingClientRect()
    return app.classList.contains('compact') ? r.top + 60 : r.top + Math.max(r.height, 232)
  }

  // ───────────────────────── physics: solve the whole roll ahead, then play it back ───────
  const DT = 1 / 120, GRAV = 44, REST = 0.42, MU = 0.5, MAXS = 120 * 6, BLEND = 16
  const rnd = (() => {
    const buf = new Uint32Array(64); let i = 64
    return () => { if (i >= 64) { try { crypto.getRandomValues(buf) } catch { for (let k = 0; k < 64; k++) buf[k] = Math.random() * 4294967296 } i = 0 } return buf[i++] / 4294967296 }
  })()
  const rr = (a, b) => a + (b - a) * rnd()
  function randQuat() {
    const u1 = rnd(), u2 = rnd() * Math.PI * 2, u3 = rnd() * Math.PI * 2
    const a = Math.sqrt(1 - u1), b = Math.sqrt(u1)
    return new THREE.Quaternion(a * Math.sin(u2), a * Math.cos(u2), b * Math.sin(u3), b * Math.cos(u3))
  }
  function simulate(bodies) {
    const V3 = THREE.Vector3
    const r = new V3(), vp = new V3(), tmp = new V3(), tn = new V3(), tt = new V3(), N = new V3()
    const events = []
    for (const b of bodies) { b.frames = new Float32Array((MAXS + BLEND + 2) * 7); b.sleep = 0; b.asleep = !!b.fixed; b.wv = kinds[b.die.sides].V.map(() => new V3()); b.lastClack = -1 }
    const planes = [[0, 1, 0, 0], [1, 0, 0, bounds.x0], [-1, 0, 0, -bounds.x1], [0, 0, 1, bounds.z0], [0, 0, -1, -bounds.z1]]
    let n = 0
    const rec = () => { for (const b of bodies) { const o = n * 7; b.frames[o] = b.p.x; b.frames[o + 1] = b.p.y; b.frames[o + 2] = b.p.z; b.frames[o + 3] = b.q.x; b.frames[o + 4] = b.q.y; b.frames[o + 5] = b.q.z; b.frames[o + 6] = b.q.w } n++ }
    rec()
    for (let s = 0; s < MAXS; s++) {
      let awake = 0
      for (const b of bodies) {
        if (b.asleep) continue
        awake++
        const k = kinds[b.die.sides]
        b.v.y -= GRAV * DT
        b.p.addScaledVector(b.v, DT)
        const hx = b.w.x * DT * 0.5, hy = b.w.y * DT * 0.5, hz = b.w.z * DT * 0.5, q = b.q
        const x = q.x, y = q.y, z = q.z, w = q.w
        q.set(x + hx * w + hy * z - hz * y, y + hy * w + hz * x - hx * z, z + hz * w + hx * y - hy * x, w - hx * x - hy * y - hz * z).normalize()
        for (let i = 0; i < k.V.length; i++) b.wv[i].copy(k.V[i]).applyQuaternion(q).add(b.p)
        let floor = false
        for (let pi = 0; pi < planes.length; pi++) {
          const [nx, ny, nz, d] = planes[pi]
          let cnt = 0, px = 0, py = 0, pz = 0, pen = 0
          // every vertex within a hair of the plane is part of the contact patch, so a die
          // lying on a face pushes back through the face centre and doesn't rock forever
          let hit = false
          for (const v of b.wv) { const sd = nx * v.x + ny * v.y + nz * v.z - d; if (sd < 0) hit = true; if (sd < 0.025) { cnt++; px += v.x; py += v.y; pz += v.z; if (-sd > pen) pen = -sd } }
          if (!hit) continue
          if (pi === 0) floor = true
          N.set(nx, ny, nz)
          r.set(px / cnt - b.p.x, py / cnt - b.p.y, pz / cnt - b.p.z)
          vp.crossVectors(b.w, r).add(b.v)
          const vn = vp.dot(N)
          if (vn < 0) {
            const e = vn < -3 ? REST : vn < -1.2 ? REST * 0.45 : 0
            tn.crossVectors(r, N)
            const j = -(1 + e) * vn / (1 + tn.lengthSq() / k.I)
            b.v.addScaledVector(N, j); b.w.addScaledVector(tn, j / k.I)
            vp.crossVectors(b.w, r).add(b.v)
            tt.copy(vp).addScaledVector(N, -vp.dot(N))
            const vt = tt.length()
            if (vt > 1e-5) {
              tt.multiplyScalar(1 / vt); tmp.crossVectors(r, tt)
              const jt = Math.min(vt / (1 + tmp.lengthSq() / k.I), MU * j)
              b.v.addScaledVector(tt, -jt); b.w.addScaledVector(tmp, -jt / k.I)
            }
            if (-vn > 1.6 && s - b.lastClack > 6) { events.push({ t: s * DT, s: -vn, wall: pi > 0, sides: b.die.sides }); b.lastClack = s }
          }
          b.p.addScaledVector(N, pen)
        }
        b.v.multiplyScalar(0.999)
        b.w.multiplyScalar(floor ? 0.978 : 0.997)
        const v2 = b.v.lengthSq(), w2 = b.w.lengthSq()
        if (floor && v2 < 1.2 && w2 < 5) { b.v.multiplyScalar(0.93); b.w.multiplyScalar(0.9) }
        // past ~3 s anything still fidgeting (a die leaning on a neighbour) is calmed down
        if (s > 300) { b.v.multiplyScalar(0.9); b.w.multiplyScalar(0.9) }
        if (s > 400 || ((floor || s > 360) && v2 < 0.06 && w2 < 0.3)) { if (++b.sleep > 10) { b.asleep = true; b.v.set(0, 0, 0); b.w.set(0, 0, 0) } } else b.sleep = 0
      }
      // die vs die: spheres between in- and circumradius
      for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i], c = bodies[j]
        if (a.asleep && c.asleep) continue
        const ia = a.fixed ? 0 : 1, ic = c.fixed ? 0 : 1
        if (!ia && !ic) continue
        const ra = kinds[a.die.sides].rr, rc = kinds[c.die.sides].rr
        tmp.subVectors(c.p, a.p)
        const dist = tmp.length()
        if (dist >= ra + rc || dist < 1e-6) continue
        tmp.multiplyScalar(1 / dist)
        const pen = ra + rc - dist, sum = ia + ic
        a.p.addScaledVector(tmp, -pen * ia / sum); c.p.addScaledVector(tmp, pen * ic / sum)
        const vrel = vp.subVectors(c.v, a.v).dot(tmp)
        if (vrel < 0) {
          const jj = -(1 + 0.35) * vrel / sum
          a.v.addScaledVector(tmp, -jj * ia); c.v.addScaledVector(tmp, jj * ic)
          // a glancing knock also spins: tangential slip turns into a little torque
          tt.copy(vp).addScaledVector(tmp, -vp.dot(tmp)).multiplyScalar(0.25)
          tn.crossVectors(tmp, tt)
          if (ia) a.w.addScaledVector(tn, 1.4); if (ic) c.w.addScaledVector(tn, 1.4)
          if (-vrel > 1.2) events.push({ t: s * DT, s: -vrel, wall: false, sides: 0 })
          if (s < 300 && !c.fixed && c.asleep) { c.asleep = false; c.sleep = 0 }
          if (s < 300 && !a.fixed && a.asleep) { a.asleep = false; a.sleep = 0 }
        }
      }
      rec()
      if (!awake) break
    }
    // settle flat on the face it landed on, then read the value
    const last = n - 1
    const finals = bodies.map((b) => {
      if (b.fixed) return null
      const k = kinds[b.die.sides]
      let best = 0, by = 2
      k.faces.forEach((f, i) => { const y = tmp.copy(f.n).applyQuaternion(b.q).y; if (y < by) { by = y; best = i } })
      const qc = new THREE.Quaternion().setFromUnitVectors(tmp.copy(k.faces[best].n).applyQuaternion(b.q), new V3(0, -1, 0))
      const qf = qc.multiply(b.q.clone()).normalize()
      let miny = 9, topV = 0, topY = -9
      k.V.forEach((v, i) => { const y = tmp.copy(v).applyQuaternion(qf).y; if (y < miny) miny = y; if (y > topY) { topY = y; topV = i } })
      const pf = b.p.clone(); pf.y = -miny
      const m = k.R * 0.6
      pf.x = Math.max(bounds.x0 + m, Math.min(bounds.x1 - m, pf.x)); pf.z = Math.max(bounds.z0 + m, Math.min(bounds.z1 - m, pf.z))
      let value
      if (b.die.sides === 4) value = k.vval[topV]
      else { let tb = 0, ty = -2; k.faces.forEach((f, i) => { const y = tmp.copy(f.n).applyQuaternion(qf).y; if (y > ty) { ty = y; tb = i } }); value = k.faces[tb].value }
      return { pf, qf, q0: b.q.clone(), p0: b.p.clone(), value }
    })
    // how far each resting die reaches across the felt (a D4 lying flat is much wider than
    // its collision sphere), so neighbours end up touching rather than inside each other
    const foot = bodies.map((b, i) => {
      const q = finals[i] ? finals[i].qf : b.q
      let m = 0
      for (const v of kinds[b.die.sides].V) { tmp.copy(v).applyQuaternion(q); m = Math.max(m, Math.hypot(tmp.x, tmp.z)) }
      return m
    })
    // whole die inside the tray, not just its centre (a D8 on its face reaches far out)
    const fit = (f, i) => { const m = Math.max(kinds[bodies[i].die.sides].R * 0.6, foot[i] + 0.06); f.pf.x = Math.max(bounds.x0 + m, Math.min(bounds.x1 - m, f.pf.x)); f.pf.z = Math.max(bounds.z0 + m, Math.min(bounds.z1 - m, f.pf.z)) }
    finals.forEach((f, i) => { if (f) fit(f, i) })
    // a die that came to rest propped on a neighbour lands flat beside it, not inside it
    for (let it = 0; it < 12; it++) for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
      const fa = finals[i], fc = finals[j]
      if (!fa && !fc) continue
      const pa = fa ? fa.pf : bodies[i].p, pc = fc ? fc.pf : bodies[j].p
      const min = Math.max((kinds[bodies[i].die.sides].rr + kinds[bodies[j].die.sides].rr) * 0.92, (foot[i] + foot[j]) * 0.9)
      let dx = pc.x - pa.x, dz = pc.z - pa.z, dd = Math.hypot(dx, dz)
      if (dd >= min) continue
      if (dd < 1e-4) { dx = 1; dz = 0; dd = 1 } else { dx /= dd; dz /= dd }
      const push = min - dd, wa = fa ? (fc ? 0.5 : 1) : 0, wc = fc ? (fa ? 0.5 : 1) : 0
      pa.x -= dx * push * wa; pa.z -= dz * push * wa; pc.x += dx * push * wc; pc.z += dz * push * wc
      if (fa) fit(fa, i); if (fc) fit(fc, j)
    }
    for (let i = 1; i <= BLEND; i++) {
      const e = 1 - Math.pow(1 - i / BLEND, 3)
      bodies.forEach((b, bi) => {
        const f = finals[bi]; const o = n * 7
        if (!f) { for (let c = 0; c < 7; c++) b.frames[o + c] = b.frames[last * 7 + c]; return }
        tmp.lerpVectors(f.p0, f.pf, e); const q = f.q0.clone().slerp(f.qf, e)
        b.frames[o] = tmp.x; b.frames[o + 1] = tmp.y; b.frames[o + 2] = tmp.z; b.frames[o + 3] = q.x; b.frames[o + 4] = q.y; b.frames[o + 5] = q.z; b.frames[o + 6] = q.w
      })
      n++
    }
    return { frames: n, events, finals }
  }

  // ───────────────────────── rolling ─────────────────────────
  let playing = null // { bodies, frames, events, finals, t, ei, record, partial }
  let flickerT = 0
  function startRoll(launch, opts = {}) {
    if (!THREE || !dice.length) { if (!dice.length) toast('Add a die first — tap one below.'); return }
    if (playing) finishRoll()
    const bodies = dice.filter((d) => !d.removing).map((d) => {
      const moving = !opts.only || opts.only === d
      const b = { die: d, p: d.p.clone(), q: d.q.clone(), v: new THREE.Vector3(), w: new THREE.Vector3(), fixed: !moving }
      if (moving) launch(b)
      return b
    })
    const res = simulate(bodies)
    playing = { bodies, ...res, t: 0, ei: 0, record: opts.record !== false, partial: !!opts.only }
    sndBudget = 22
    totEl.classList.add('rolling'); totEl.classList.remove('pop', 'crit')
    if (!opts.only) { chipsEl.classList.add('stale'); for (const d of dice) dimDie(d, false) }
    bdgEl.innerHTML = ''
    if (opts.only) opts.only.kept = true
    kick()
  }
  function rollAll(dirX = 0, dirZ = -1, power = 1, from = null, scatter = false) {
    hideHint()
    const cx = (bounds.x0 + bounds.x1) / 2, cz = (bounds.z0 + bounds.z1) / 2
    startRoll((b) => {
      let sp = rr(8, 12) * power
      if (scatter) {
        // each die is flung across the tray, through the middle, so they mix and spread out
        const a = rnd() * Math.PI * 2, tx = cx - b.p.x, tz = cz - b.p.z, tl = Math.hypot(tx, tz) || 1
        dirX = tx / tl * 0.7 + Math.cos(a) * 0.7; dirZ = tz / tl * 0.7 + Math.sin(a) * 0.7
        const l = Math.hypot(dirX, dirZ) || 1; dirX /= l; dirZ /= l; sp = rr(6, 10)
      }
      const spread = scatter ? 0 : rr(-0.45, 0.45)
      const dx = dirX * Math.cos(spread) - dirZ * Math.sin(spread), dz = dirX * Math.sin(spread) + dirZ * Math.cos(spread)
      if (from) { b.p.x = from.x + rr(-0.6, 0.6); b.p.z = from.z + rr(-0.6, 0.6); clampIn(b.p, b.die.sides) }
      b.p.y = Math.max(b.p.y, kinds[b.die.sides].R) + rr(0.4, 1.4)
      b.v.set(dx * sp, rr(6, 10), dz * sp)
      b.w.set(rr(-22, 22), rr(-14, 14), rr(-22, 22))
      b.q.copy(randQuat())
    })
  }
  function rerollOne(d) {
    hideHint()
    startRoll((b) => {
      b.p.y += 0.3
      b.v.set(rr(-2.5, 2.5), rr(11, 14), rr(-2.5, 2.5))
      b.w.set(rr(-26, 26), rr(-18, 18), rr(-26, 26))
    }, { only: d })
  }
  function clampIn(p, sides) {
    const m = kinds[sides].R
    p.x = Math.max(bounds.x0 + m, Math.min(bounds.x1 - m, p.x)); p.z = Math.max(bounds.z0 + m, Math.min(bounds.z1 - m, p.z))
  }
  function freeSpot(sides, zMax = bounds.z1 - 1) {
    let best = null, bd = -1
    const z1 = Math.max(bounds.z0 + 1.2, zMax)
    for (let i = 0; i < 24; i++) {
      const p = new THREE.Vector3(rr(bounds.x0 + 1, bounds.x1 - 1), 0, rr(bounds.z0 + 1, z1))
      let md = 99
      for (const d of dice) if (!d.removing && d.p.y > -1) md = Math.min(md, Math.hypot(d.p.x - p.x, d.p.z - p.z))
      if (md > bd) { bd = md; best = p }
    }
    return best
  }
  function introDrop() {
    syncDice()
    // until the flick hint has been seen, the dice land above it rather than under it
    const zMax = hintDone || app.classList.contains('compact') ? bounds.z1 - 1 : hintZ - 1.7
    for (const d of dice) { const s = freeSpot(d.sides, zMax); d.p.set(s.x, 0, s.z) }
    startRoll((b) => {
      b.p.y = rr(4, 7)
      b.v.set(rr(-2, 2), rr(-2, 0), zMax < bounds.z1 - 1 ? rr(-2, 0) : rr(-2, 2))
      b.w.set(rr(-12, 12), rr(-12, 12), rr(-12, 12))
      b.q.copy(randQuat())
    }, { record: false })
  }
  // make the 3D dice match the pool: new ones drop in, missing ones shrink away
  function syncDice() {
    const want = pool.slice()
    const live = dice.filter((d) => !d.removing)
    const keepSet = new Set()
    for (const s of want) { const d = live.find((x) => x.sides === s && !keepSet.has(x)); if (d) keepSet.add(d) }
    const fresh = []
    for (const d of live) if (!keepSet.has(d)) { d.removing = 1 }
    const used = new Set(keepSet)
    const ordered = []
    for (const s of want) {
      let d = [...keepSet].find((x) => x.sides === s && used.has(x))
      if (d) { used.delete(d); ordered.push(d) } else { d = makeDie(s); d.p.set(0, -50, 0); d.q.copy(randQuat()); fresh.push(d); ordered.push(d) }
    }
    dice = ordered.concat(dice.filter((d) => d.removing))
    return fresh
  }
  function dropIn(fresh) {
    if (!fresh.length) return
    for (const d of fresh) { const s = freeSpot(d.sides); d.p.set(s.x, 0, s.z) }
    const set = new Set(fresh)
    // only the newcomers move; the dice already on the felt stay put
    const bodies = dice.filter((d) => !d.removing).map((d) => {
      const b = { die: d, p: d.p.clone(), q: d.q.clone(), v: new THREE.Vector3(), w: new THREE.Vector3(), fixed: !set.has(d) }
      if (set.has(d)) { b.p.y = rr(3.2, 4.4); b.v.set(rr(-1.5, 1.5), -3, rr(-1.5, 1.5)); b.w.set(rr(-14, 14), rr(-14, 14), rr(-14, 14)) }
      return b
    })
    if (playing) finishRoll()
    const res = simulate(bodies)
    playing = { bodies, ...res, t: 0, ei: 0, record: false, partial: true, quiet: true }
    sndBudget = 8
    kick()
  }
  function finishRoll() {
    const P = playing; if (!P) return
    playing = null
    P.bodies.forEach((b, i) => {
      const f = P.finals[i]; if (!f) return
      b.die.p.copy(f.pf); b.die.q.copy(f.qf); b.die.value = f.value
      b.die.mesh.position.copy(f.pf); b.die.mesh.quaternion.copy(f.qf)
    })
    totEl.classList.remove('rolling')
    if (P.quiet) { showResult(false); return }
    showResult(true)
    if (P.record) recordRoll(P.partial)
    try { navigator.vibrate?.(12) } catch {}
  }

  // ───────────────────────── results ─────────────────────────
  function compute() {
    const live = dice.filter((d) => !d.removing)
    live.forEach((d) => { d.kept = true })
    if (live.length > 1 && keep !== 'sum') {
      let pick = 0
      live.forEach((d, i) => { const better = keep === 'high' ? d.value > live[pick].value : d.value < live[pick].value; if (better) pick = i })
      if (keep === 'drop') live[pick].kept = false
      else live.forEach((d, i) => { d.kept = i === pick })
    }
    const sum = live.reduce((a, d) => a + (d.kept ? d.value : 0), 0) + mod
    const crit = live.some((d) => d.kept && d.sides === 20 && d.value === 20)
    const fumble = !crit && live.some((d) => d.kept && d.sides === 20 && d.value === 1) && live.filter((d) => d.kept).every((d) => d.sides === 20)
    const maxed = live.length >= 2 && live.every((d) => d.value === d.sides)
    return { live, sum, crit, fumble, maxed }
  }
  function formula(p = pool, m = mod, k = keep) {
    if (!p.length) return 'No dice yet'
    const counts = {}
    p.forEach((s) => { counts[s] = (counts[s] || 0) + 1 })
    const parts = Object.keys(counts).map(Number).sort((a, b) => b - a).map((s) => `${counts[s]}d${s}`)
    let f = parts.join(parts.length > 3 ? '+' : ' + ')
    if (m) f += ` ${m > 0 ? '+' : '−'} ${Math.abs(m)}`
    if (k !== 'sum' && p.length > 1) f += ` · ${k === 'high' ? 'keep highest' : k === 'low' ? 'keep lowest' : 'drop lowest'}`
    return f
  }
  let tween = null, shownTotal = null
  function showResult(animate) {
    const r = compute()
    chipsEl.classList.remove('stale')
    fxlEl.textContent = formula()
    chipsEl.innerHTML = r.live.slice().sort((a, b) => b.sides - a.sides).map((d, i) => `<span class="ch${d.kept ? '' : ' off'}" style="animation-delay:${animate ? i * 40 : 0}ms"><i style="background:${DIE[d.sides].body};${d.sides === 6 ? 'box-shadow:inset 0 0 0 1px #c9c2b6' : ''}"></i>${d.value}</span>`).join('') + (mod ? `<span class="ch mod">${mod > 0 ? '+' : '−'}${Math.abs(mod)}</span>` : '')
    for (const d of r.live) dimDie(d, !d.kept)
    totEl.classList.toggle('crit', r.crit || r.maxed)
    bdgEl.innerHTML = r.crit ? '<span class="badge">Natural 20</span>' : r.maxed ? '<span class="badge">Max roll</span>' : r.fumble ? '<span class="badge sad">Natural 1</span>' : ''
    if (!r.live.length) { totEl.textContent = '–'; chipsEl.innerHTML = ''; bdgEl.innerHTML = ''; fxlEl.textContent = 'Add a die below to roll'; shownTotal = null; draw(); return }
    if (animate && !reduced && shownTotal !== null) { tween = { from: shownTotal, to: r.sum, t0: performance.now() }; kick() } else totEl.textContent = NUM.format(r.sum)
    shownTotal = r.sum
    if (animate) {
      totEl.classList.remove('pop'); void totEl.offsetWidth; totEl.classList.add('pop')
      if (r.crit || r.maxed) { confetti(); chime(true) }
      else if (r.fumble) { const res = $('.res'); res.classList.remove('shake'); void res.offsetWidth; res.classList.add('shake'); chime(false) }
    }
    draw()
  }
  function recordRoll(partial) {
    const r = compute()
    history.unshift({ at: Date.now(), f: formula(), t: r.sum, d: r.live.map((d) => [d.sides, d.value, d.kept ? 1 : 0]), m: mod, r: partial ? 1 : 0 })
    history = history.slice(0, 60)
    persistHistory()
    if (sheet.classList.contains('show')) renderSheet()
  }

  // ───────────────────────── confetti (2D, stops when done) ─────────────────────────
  let parts = []
  function confetti() {
    if (reduced) return
    const cols = ['#ffb627', '#ff5a3c', '#e3183f', '#3d6df2', '#10b3a3', '#8a56f0', '#ffffff']
    for (let i = 0; i < 110; i++) parts.push({ x: W / 2 + rr(-40, 40), y: 120, vx: rr(-6, 6), vy: rr(-9, -2), r: rr(3, 6), c: cols[i % cols.length], a: rr(0, 6.28), va: rr(-0.3, 0.3), life: rr(70, 120) })
    kick()
  }
  function stepFx(dt) {
    const g = fxCanvas.getContext('2d'), dpr = fxCanvas.width / W, k = dt * 60
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H)
    parts = parts.filter((p) => (p.life -= k) > 0 && p.y < H + 20)
    for (const p of parts) {
      p.vy += 0.22 * k; p.vx *= Math.pow(0.99, k); p.x += p.vx * k; p.y += p.vy * k; p.a += p.va * k
      g.save(); g.translate(p.x, p.y); g.rotate(p.a); g.globalAlpha = Math.min(1, p.life / 30); g.fillStyle = p.c; g.fillRect(-p.r, -p.r * 0.45, p.r * 2, p.r * 0.9); g.restore()
    }
  }

  // ───────────────────────── the one loop ─────────────────────────
  let raf = 0, lastT = 0
  function kick() { if (!raf && !ctx.paused && THREE) { lastT = performance.now(); raf = requestAnimationFrame(loop) } }
  function draw() { if (renderer) renderer.render(scene, camera) }
  function loop(now) {
    raf = 0
    const dt = Math.min(0.05, Math.max(0, (now - lastT) / 1000)); lastT = now
    let busy = false
    if (playing) {
      const P = playing
      P.t += reduced ? dt * 3 : dt
      const f = Math.min(P.frames - 1, P.t / DT), i = Math.floor(f), a = f - i, j = Math.min(P.frames - 1, i + 1)
      for (const b of P.bodies) {
        if (b.fixed) continue
        const fr = b.frames, o = i * 7, o2 = j * 7, m = b.die.mesh
        m.position.set(fr[o] + (fr[o2] - fr[o]) * a, fr[o + 1] + (fr[o2 + 1] - fr[o + 1]) * a, fr[o + 2] + (fr[o2 + 2] - fr[o + 2]) * a)
        m.quaternion.set(fr[o + 3] + (fr[o2 + 3] - fr[o + 3]) * a, fr[o + 4] + (fr[o2 + 4] - fr[o + 4]) * a, fr[o + 5] + (fr[o2 + 5] - fr[o + 5]) * a, fr[o + 6] + (fr[o2 + 6] - fr[o + 6]) * a).normalize()
        b.die.p.copy(m.position); b.die.q.copy(m.quaternion)
      }
      while (P.ei < P.events.length && P.events[P.ei].t <= P.t) { const e = P.events[P.ei++]; clack(e.s, e.sides === 0 ? 2900 : e.wall ? 1500 : 2100) }
      if (!P.quiet && now - flickerT > 70) {
        flickerT = now
        const live = dice.filter((d) => !d.removing)
        totEl.textContent = NUM.format(live.reduce((s, d) => s + 1 + Math.floor(rnd() * d.sides), 0) + mod)
      }
      if (P.t >= (P.frames - 1) * DT) finishRoll(); else busy = true
    }
    for (const d of dice) if (d.removing) {
      d.removing += dt * 6
      const s = Math.max(0, 1 - (d.removing - 1))
      d.mesh.scale.setScalar(s); d.mesh.position.y = d.p.y + (1 - s) * 0.6
      if (s <= 0) { dropDie(d); d.dead = true } else busy = true
    }
    if (dice.some((d) => d.dead)) dice = dice.filter((d) => !d.dead)
    if (tween) {
      const e = Math.min(1, (now - tween.t0) / 420)
      totEl.textContent = NUM.format(Math.round(tween.from + (tween.to - tween.from) * (1 - Math.pow(1 - e, 3))))
      if (e >= 1) tween = null; else busy = true
    }
    if (parts.length) { stepFx(dt); busy = busy || parts.length > 0; if (!parts.length) stepFx(0) }
    draw()
    if (busy && !ctx.paused) raf = requestAnimationFrame(loop)
  }

  // ───────────────────────── panel rendering ─────────────────────────
  function renderPool() {
    const live = pool.slice()
    if (!live.length) poolEl.innerHTML = '<span class="emp">Tap a die below to add it</span>'
    else {
      const counts = {}
      live.forEach((s) => { counts[s] = (counts[s] || 0) + 1 })
      poolEl.innerHTML = SIDES.filter((s) => counts[s]).reverse().map((s) => `<button class="pd" data-rm="${s}" aria-label="Remove a ${DIE[s].name}"><i style="background:${DIE[s].body};${s === 6 ? 'box-shadow:inset 0 0 0 1px #c9c2b6' : ''}"></i>${counts[s] > 1 ? `${counts[s]}<b>×</b>` : ''}${DIE[s].name}${svg(IC.x, 2.4)}</button>`).join('')
    }
    app.querySelectorAll('.rk').forEach((b) => {
      const s = Number(b.dataset.add), c = live.filter((x) => x === s).length, sup = b.querySelector('sup')
      sup.hidden = !c; sup.textContent = c
      b.classList.toggle('full', live.length >= MAX_DICE)
    })
    modEl.textContent = `${mod >= 0 ? '+' : '−'}${Math.abs(mod)}`
    keepEl.textContent = KEEPS[keep]
    $('[data-a=clear]').style.visibility = live.length ? '' : 'hidden'
    rollBtn.disabled = !live.length
    $('[data-a=mute]').innerHTML = svg(muted ? IC.mute : IC.snd)
    $('[data-a=mute]').setAttribute('aria-pressed', String(!muted))
  }
  function renderPresets() {
    const mine = saved.slice(0, 8).map((r) => `<button class="pc mine" data-pre="${esc(r.key)}">${svg(IC.bm, 2.2)}${esc(r.name)} <em>${esc(formula(r.pool, r.mod, 'sum'))}</em></button>`).join('')
    preEl.innerHTML = `<span class="lab">${saved.length ? 'Rolls' : 'Try'}</span>${mine}${EXAMPLES.map((r) => `<button class="pc" data-pre="${r.id}">${esc(r.name)} <em>${esc(formula(r.pool, r.mod, 'sum'))}</em></button>`).join('')}`
  }
  function applyPreset(r) {
    if (r.pool.join() !== pool.join()) chipsEl.innerHTML = ''
    pool = r.pool.slice(0, MAX_DICE); mod = r.mod | 0; keep = KEEPS[r.keep] ? r.keep : 'sum'
    save(); renderPool()
    syncDice()
    // newcomers get thrown with the rest instead of dropping first
    for (const d of dice) if (!d.removing && d.p.y < -10) { const s = freeSpot(d.sides); d.p.set(s.x, 0, bounds.z1 - 1); d.p.x = s.x }
    fxlEl.textContent = formula()
    rollAll(0, 0, 1, null, true)
  }
  function changed(fresh) {
    save(); renderPool()
    // a die still falling in has no face yet: the total waits for it to land
    if (fresh && fresh.length) { fxlEl.textContent = formula(); chipsEl.classList.add('stale'); dropIn(fresh) }
    else if (!playing) showResult(false)
    else fxlEl.textContent = formula()
  }

  // ───────────────────────── sheet: saved rolls + history ─────────────────────────
  function renderSheet() {
    const crits = history.filter((h) => h.d?.some((x) => x[0] === 20 && x[1] === 20 && x[2])).length
    const best = history.length ? Math.max(...history.map((h) => h.t)) : null
    const sug = esc(formula())
    const unknown = storeError && !history.length
    sheetBody.innerHTML = `
${storeError ? `<div class="warn"><span>Saved rolls couldn't load: ${esc(storeError)}</span><button data-a="reload">Retry</button></div>` : ''}
<div class="stats"><div><span>Rolls</span><b>${unknown ? '—' : NUM.format(history.length)}</b></div><div><span>Nat 20s</span><b>${unknown ? '—' : NUM.format(crits)}</b></div><div><span>Best total</span><b>${best === null ? '—' : NUM.format(best)}</b></div></div>
<div class="sec">Save this roll</div>
<form class="savef" data-f="save"><input name="n" maxlength="40" placeholder="Name it, e.g. Longsword" enterkeyhint="done" autocomplete="off" aria-label="Roll name"><button type="submit">Save</button></form>
<div class="savef-n">${pool.length ? sug : 'Add dice first, then save the set.'}</div>
<div class="sec">Saved</div>
${saved.length ? `<ul class="ls">${saved.map((r, i) => `<li style="animation-delay:${i * 30}ms"><div class="n">${svg(IC.bm, 2)}</div><div class="m"><b>${esc(r.name)}</b><span>${esc(formula(r.pool, r.mod, r.keep))}</span></div><button class="go" data-pre="${esc(r.key)}">Roll</button><button class="del" data-del="${esc(r.key)}" aria-label="Delete ${esc(r.name)}">${svg(IC.trash, 2)}</button></li>`).join('')}</ul>` : (storeError ? '<div class="empty">Your saved rolls will show here once storage is back.</div>' : '<div class="empty">Your go-to rolls live here — save one above and it shows up as a one-tap chip.</div>')}
<div class="sec">History${history.length ? '<button data-a="clearh">Clear</button>' : ''}</div>
${history.length ? `<ul class="ls">${history.slice(0, 60).map((h, i) => {
      const crit = h.d?.some((x) => x[0] === 20 && x[1] === 20 && x[2])
      const dd = (h.d || []).map((x) => (x[2] ? x[1] : `<s>${x[1]}</s>`)).join(' · ')
      const when = Date.now() - h.at < 864e5 ? TIME.format(h.at) : DAY.format(h.at)
      return `<li style="animation-delay:${Math.min(i, 12) * 25}ms"><div class="n${crit ? ' crit' : ''}">${NUM.format(h.t)}</div><div class="m"><b>${esc(h.f)}${h.r ? ' · reroll' : ''}</b><span>${dd}${h.m ? ` ${h.m > 0 ? '+' : '−'} ${Math.abs(h.m)}` : ''}</span></div><span class="tm">${when}</span></li>`
    }).join('')}</ul>` : (unknown ? '<div class="empty">Past rolls will show here once storage is back.</div>' : '<div class="empty">No rolls yet. Every roll you make lands here with its dice.</div>')}`
  }
  function openSheet() { renderSheet(); sheet.style.transform = ''; sheet.classList.add('show'); scrim.classList.add('show') }
  function closeSheet() { sheet.style.transform = ''; sheet.classList.remove('show'); scrim.classList.remove('show'); const i = sheet.querySelector('input'); if (i) i.blur() }
  // swipe the sheet down to dismiss
  let sd = null
  sheet.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.grab,.sh-head') || e.target.closest('button')) return
    sd = { y: e.clientY, dy: 0, id: e.pointerId }; sheet.classList.add('drag')
    try { sheet.setPointerCapture(e.pointerId) } catch {}
  })
  sheet.addEventListener('pointermove', (e) => { if (!sd || e.pointerId !== sd.id) return; sd.dy = Math.max(0, e.clientY - sd.y); sheet.style.transform = `translateY(${sd.dy}px)` })
  const endDrag = () => { if (!sd) return; sheet.classList.remove('drag'); const dy = sd.dy; sd = null; if (dy > 90) closeSheet(); else sheet.style.transform = '' }
  sheet.addEventListener('pointerup', endDrag); sheet.addEventListener('pointercancel', endDrag)
  sheetBody.addEventListener('submit', async (e) => {
    e.preventDefault()
    if (!pool.length) { toast('Add dice first, then save the set.'); return }
    const inp = sheetBody.querySelector('input[name=n]')
    const name = (inp.value || '').trim().slice(0, 40) || formula(pool, mod, 'sum')
    const key = 'roll:' + (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2))
    const rec = { name, pool: pool.slice(), mod, keep, at: Date.now() }
    try {
      await ctx.store.put(key, rec)
      saved.unshift({ key, ...rec })
      inp.value = ''; inp.blur()
      renderSheet(); renderPresets()
      toast(`Saved “${name}”`)
    } catch { toast("Couldn't save that roll. Try again in a moment.") }
  })

  // ───────────────────────── input ─────────────────────────
  app.addEventListener('pointerdown', () => ensureAudio(), { passive: true })
  app.addEventListener('click', async (e) => {
    const t = e.target.closest('button,[data-a]')
    if (!t) return
    const a = t.dataset.a
    if (t.dataset.add) {
      if (!THREE) return
      if (pool.length >= MAX_DICE) { toast(`Up to ${MAX_DICE} dice at once.`); return }
      pool.push(Number(t.dataset.add))
      const fresh = syncDice()
      changed(fresh)
      return
    }
    if (t.dataset.rm) {
      const s = Number(t.dataset.rm), i = pool.lastIndexOf(s)
      if (i >= 0) pool.splice(i, 1)
      syncDice(); kick(); changed(null)
      return
    }
    if (t.dataset.pre) {
      const r = EXAMPLES.find((x) => x.id === t.dataset.pre) || saved.find((x) => x.key === t.dataset.pre)
      if (r && THREE) { closeSheet(); applyPreset(r) }
      return
    }
    if (t.dataset.del) {
      const key = t.dataset.del
      try { await ctx.store.delete(key); saved = saved.filter((x) => x.key !== key); renderSheet(); renderPresets() } catch { toast("Couldn't delete that roll right now.") }
      return
    }
    if (a === 'roll') { rollAll(0, 0, 1, null, true); return }
    if (a === 'clear') { pool = []; syncDice(); kick(); changed(null); return }
    if (a === 'mod-' || a === 'mod+') { mod = Math.max(-20, Math.min(20, mod + (a === 'mod+' ? 1 : -1))); changed(null); return }
    if (a === 'keep') { const ks = Object.keys(KEEPS); keep = ks[(ks.indexOf(keep) + 1) % ks.length]; changed(null); return }
    if (a === 'mute') { muted = !muted; if (muted) { try { actx?.suspend() } catch {} } else { ensureAudio(); try { actx?.resume() } catch {} }; save(); renderPool(); return }
    if (a === 'sheet') { openSheet(); return }
    if (a === 'close') { closeSheet(); return }
    if (a === 'clearh') {
      if (!t.classList.contains('sure')) { t.classList.add('sure'); t.textContent = 'Clear all?'; return }
      history = []; persistHistory(); renderSheet(); toast('History cleared.'); return
    }
    if (a === 'reload') { await loadStore(); renderSheet(); renderPresets(); if (!storeError) toast('Your rolls are back.'); return }
    if (a === 'retry') { boot().catch(() => {}); return }
  })
  // the felt: tap = roll from there, flick = throw that way, tap a die = reroll it
  let gp = null
  glCanvas.addEventListener('pointerdown', (e) => {
    if (!THREE) return
    gp = { x: e.clientX, y: e.clientY, t: performance.now(), pts: [[e.clientX, e.clientY, performance.now()]], id: e.pointerId }
    try { glCanvas.setPointerCapture(e.pointerId) } catch {}
  })
  glCanvas.addEventListener('pointermove', (e) => { if (!gp || e.pointerId !== gp.id) return; gp.pts.push([e.clientX, e.clientY, performance.now()]); if (gp.pts.length > 6) gp.pts.shift() })
  glCanvas.addEventListener('pointerup', (e) => {
    if (!gp || e.pointerId !== gp.id) return
    const g = gp; gp = null
    const dx = e.clientX - g.x, dy = e.clientY - g.y, dist = Math.hypot(dx, dy)
    const rect = glCanvas.getBoundingClientRect()
    if (dist > 26) {
      const p0 = g.pts[0], dtm = Math.max(16, performance.now() - p0[2])
      const vx = (e.clientX - p0[0]) / dtm, vy = (e.clientY - p0[1]) / dtm, sp = Math.hypot(vx, vy) || 1
      const power = Math.max(0.65, Math.min(1.6, sp / 1.1))
      rollAll(vx / sp, vy / sp, power, floorAt(g.x - rect.left, g.y - rect.top))
      return
    }
    const d = pickDie(e.clientX - rect.left, e.clientY - rect.top)
    if (d) rerollOne(d)
    else rollAll(rr(-0.3, 0.3), -1, 0.9, floorAt(e.clientX - rect.left, e.clientY - rect.top))
  })
  glCanvas.addEventListener('pointercancel', () => { gp = null })
  function ndc(x, y) { return new THREE.Vector2((x / W) * 2 - 1, -(y / H) * 2 + 1) }
  function pickDie(x, y) {
    const rc = new THREE.Raycaster(); rc.setFromCamera(ndc(x, y), camera)
    const hits = rc.intersectObjects(dice.filter((d) => !d.removing).map((d) => d.mesh), false)
    if (!hits.length) return null
    return dice.find((d) => d.mesh === hits[0].object) || null
  }
  function floorAt(x, y) {
    const rc = new THREE.Raycaster(); rc.setFromCamera(ndc(x, y), camera)
    const o = rc.ray.origin, v = rc.ray.direction
    if (Math.abs(v.y) < 1e-4) return null
    const p = o.clone().addScaledVector(v, -o.y / v.y)
    p.x = Math.max(bounds.x0 + 1, Math.min(bounds.x1 - 1, p.x)); p.z = Math.max(bounds.z0 + 1, Math.min(bounds.z1 - 1, p.z))
    return p
  }
  function hideHint() { if (!hintDone) { hintDone = true; save() } hintEl.classList.add('hide') }

  // ───────────────────────── lifecycle ─────────────────────────
  cleanups.push(ctx.onPause(() => {
    app.classList.add('paused')
    cancelAnimationFrame(raf); raf = 0
    gp = null
    writeHistory()
    try { actx?.suspend() } catch {}
  }))
  cleanups.push(ctx.onResume(() => {
    app.classList.remove('paused')
    if (!muted) { try { actx?.resume() } catch {} }
    lastT = performance.now()
    if (playing || tween || parts.length || dice.some((d) => d.removing)) kick(); else draw()
  }))
  cleanups.push(ctx.onThemeChange(() => applyTheme()))
  if (ctx.paused) app.classList.add('paused')

  applyTheme()
  renderPool()
  fxlEl.textContent = formula()
  await boot()
}
