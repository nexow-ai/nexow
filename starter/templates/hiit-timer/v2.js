// nexow:mobile-ready
// HIIT Timer — a work / rest interval timer built for the gym floor. Pick a preset (Tabata,
// 30/30, 40/20, a 45/15 circuit with moves, EMOM, sprints) or dial your own with big +/−
// steppers, see the whole workout as a volt-and-cyan bar strip, then hit Start: the screen
// floods with the colour of the phase, a giant countdown ticks down, 3-2-1 pips and a phase
// horn (optionally a spoken cue) are synthesised on the device with Web Audio, and you can
// pause, skip or go back a step. Finished workouts land in a 7-day chart and a history list.
//
// STORAGE (ctx.store — one key per record so two devices never clobber each other)
//   w:<id> -> { id, at (start ms), name, work, rest, rounds, sets, secs (workout seconds
//              covered), workSecs, roundsDone, roundsTotal, done, sample? }
//   p:<id> -> { id, name, cfg }       presets you saved yourself
//   live   -> { id, at, pausedMs, pausedAt, name, cfg }  the workout in progress, so a reload
//             or a second device picks it up exactly where it is
//   meta   -> { seeded: true }        example workouts are only ever added once
// ctx.state keeps UI prefs only: cfg (the setup on the home screen), pid (chosen preset),
// snd ('beep' | 'voice' | 'off'), all (history expanded).
// Timing never decrements a counter: the workout keeps its start timestamp and the paused
// total, so it is exact across pauses, dropped frames, backgrounding and reloads.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('hx')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })

  // ───────────────────────── colour ─────────────────────────
  const hexRgb = (h) => {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(h || '').trim())
    if (!m) return null
    let s = m[1]
    if (s.length === 3) s = s.split('').map((c) => c + c).join('')
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)]
  }
  const mix = (a, b, t) => {
    const x = hexRgb(a), y = hexRgb(b)
    if (!x || !y) return t < 0.5 ? a : b
    return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')
  }
  const rgba = (h, a) => { const c = hexRgb(h) || [0, 0, 0]; return `rgba(${c[0]},${c[1]},${c[2]},${a})` }
  let dark = false
  let C = {}
  // Phase palette: volt for work, electric cyan for rest, violet for set breaks, amber to get ready.
  const FLOOD = {
    work: { c: '#c6f432', ink: '#152006' },
    rest: { c: '#3fcdfb', ink: '#032538' },
    set: { c: '#ad91ff', ink: '#1b1040' },
    prep: { c: '#ffc247', ink: '#2e1e00' }
  }
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const bg = dark ? mix(bg0, '#0b0e07', 0.55) : mix(bg0, '#eef1e7', 0.9)
    const board = dark ? mix(bg, '#ffffff', 0.05) : '#17191c'
    C = {
      bg, tx, board,
      sf: dark ? mix(bg, '#ffffff', 0.055) : '#ffffff',
      mu: mix(tx, bg, 0.45),
      track: dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#1c2410', 0.08),
      work: dark ? FLOOD.work.c : '#4c7a06',
      rest: dark ? FLOOD.rest.c : '#0476b0',
      set: dark ? FLOOD.set.c : '#6a47d6',
      prep: dark ? FLOOD.prep.c : '#a86d0c'
    }
    const V = {
      '--bg': bg, '--sf': C.sf, '--tx': tx, '--mu': C.mu, '--track': C.track,
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', '#1c2410', 0.05),
      '--hair': dark ? mix(bg, tx, 0.14) : mix('#ffffff', '#1c2410', 0.11),
      '--board': board, '--btx': '#f3f6ec', '--bmu': '#949b8c', '--bhair': dark ? mix(board, '#ffffff', 0.1) : '#2a2d31',
      '--volt': FLOOD.work.c, '--vink': FLOOD.work.ink, '--cyan': FLOOD.rest.c, '--violet': FLOOD.set.c, '--amber': FLOOD.prep.c,
      '--work': C.work, '--rest': C.rest, '--setc': C.set, '--prep': C.prep,
      '--ac-soft': dark ? mix(bg, FLOOD.work.c, 0.16) : mix('#ffffff', '#86c20a', 0.16),
      '--bar1': dark ? '#93cc12' : '#7db40a', '--bar2': FLOOD.work.c,
      '--onring': dark ? 'inset 0 0 0 2px #c6f432' : '0 1px 2px rgba(10,14,4,.14), 0 5px 12px rgba(10,14,4,.16)',
      '--pshadow': dark ? 'none' : '0 1px 2px rgba(20,30,5,.05), 0 4px 12px rgba(20,30,5,.07)',
      '--del': dark ? '#f87171' : '#d42a2a',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(20,30,5,.05), 0 10px 28px rgba(20,30,5,.08)',
      '--bshadow': dark ? 'none' : '0 2px 4px rgba(10,14,4,.12), 0 16px 34px rgba(10,14,4,.22)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.62)' : 'rgba(12,18,4,.34)'
    }
    for (const k in V) app.style.setProperty(k, V[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const pad = (n) => String(n).padStart(2, '0')
  const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
  const midnight = (ms) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }
  const addDays = (ms, n) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime() }
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const fmtWk = new Intl.DateTimeFormat(LOC, { weekday: 'long' })
  const fmtMed = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtLong = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric' })
  const fmtNarrow = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const clock = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}` }
  const sh = (d) => (d < 120 ? `${d}s` : clock(d))
  const plural = (n, w) => `${nf.format(n)} ${w}${n === 1 ? '' : 's'}`
  function dayWord(ms, now) {
    const d = Math.round((midnight(ms) - midnight(now)) / 864e5)
    if (d === 0) return 'Today'
    if (d === -1) return 'Yesterday'
    if (d > -7 && d < 0) return fmtWk.format(ms)
    return fmtMed.format(ms)
  }
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    chev: '<path d="M9 6l6 6-6 6"/>',
    check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    play: '<path d="M8 5.2v13.6l11-6.8z" fill="currentColor" stroke-width="1.6"/>',
    pause: '<path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="3.4"/>',
    next: '<path d="M6 6.5v11l8-5.5z" fill="currentColor" stroke-width="1.4"/><path d="M17.5 6v12" stroke-width="2.6"/>',
    prev: '<path d="M18 6.5v11l-8-5.5z" fill="currentColor" stroke-width="1.4"/><path d="M6.5 6v12" stroke-width="2.6"/>',
    bolt: '<path d="M13.5 2.8L5.5 13.4h5.6l-1 7.8 8.4-11.1h-5.8z" fill="currentColor" stroke-width="1.4"/>',
    speaker: '<path d="M4.5 9.5h3.2l4.6-4v13l-4.6-4H4.5z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/>',
    mute: '<path d="M4.5 9.5h3.2l4.6-4v13l-4.6-4H4.5z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
    list: '<path d="M9 7h11M9 12h11M9 17h11"/><path d="M4.5 7h.01M4.5 12h.01M4.5 17h.01" stroke-width="3"/>',
    save: '<path d="M6 4.5h9.5L19.5 8.5v11h-13.5z"/><path d="M9 4.5v4.5h6"/><path d="M9 19.5v-5.5h6.5v5.5"/>',
    redo: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 4.5v4.5H9"/>'
  }

  // ───────────────────────── workouts ─────────────────────────
  const LIM = { work: [5, 900], rest: [0, 900], setRest: [0, 900], prep: [0, 60], rounds: [1, 30], sets: [1, 10] }
  const BUILTIN = [
    { id: 'tabata', name: 'Tabata', tag: 'The classic', cfg: { prep: 10, work: 20, rest: 10, rounds: 8, sets: 1, setRest: 60, moves: [] } },
    { id: 'circuit', name: 'Circuit 45/15', tag: '6 moves', cfg: { prep: 10, work: 45, rest: 15, rounds: 6, sets: 2, setRest: 60, moves: ['Jump squats', 'Push-ups', 'Mountain climbers', 'Burpees', 'Plank jacks', 'Reverse lunges'] } },
    { id: 'burner', name: 'Burner 40/20', tag: '3 sets', cfg: { prep: 10, work: 40, rest: 20, rounds: 6, sets: 3, setRest: 60, moves: [] } },
    { id: 'thirty', name: '30/30', tag: 'Steady', cfg: { prep: 10, work: 30, rest: 30, rounds: 10, sets: 1, setRest: 60, moves: [] } },
    { id: 'emom', name: 'EMOM 12', tag: 'Beep each minute', cfg: { prep: 10, work: 60, rest: 0, rounds: 12, sets: 1, setRest: 0, moves: [] } },
    { id: 'sprint', name: 'Sprints', tag: '30 on, 90 off', cfg: { prep: 15, work: 30, rest: 90, rounds: 6, sets: 1, setRest: 0, moves: [] } }
  ]
  const MOVE_IDEAS = ['Burpees', 'Jump squats', 'Push-ups', 'Mountain climbers', 'High knees', 'Plank', 'Reverse lunges', 'Kettlebell swings', 'Jumping jacks', 'Sit-ups', 'Skater hops', 'Russian twists']
  const SOUNDS = [
    { k: 'beep', n: 'Beeps', d: '3-2-1 pips and a horn at every switch' },
    { k: 'voice', n: 'Beeps + voice', d: 'Also says “Work”, “Rest” and the next move' },
    { k: 'off', n: 'Silent', d: 'Just the colours and the clock' }
  ]
  const PH = { work: 'Work', rest: 'Rest', set: 'Set break', prep: 'Get ready' }

  function cleanCfg(v) {
    const o = v && typeof v === 'object' ? v : {}
    const n = (k, d) => { const x = Math.round(Number(o[k])); return isFinite(x) ? clamp(x, LIM[k][0], LIM[k][1]) : d }
    const moves = Array.isArray(o.moves) ? o.moves.map((m) => String(m || '').trim().slice(0, 28)).filter(Boolean).slice(0, 12) : []
    return { prep: n('prep', 10), work: n('work', 20), rest: n('rest', 10), rounds: n('rounds', 8), sets: n('sets', 1), setRest: n('setRest', 60), moves }
  }
  const sameCfg = (a, b) => ['prep', 'work', 'rest', 'rounds', 'sets', 'setRest'].every((k) => a[k] === b[k]) && a.moves.join('|') === b.moves.join('|')
  function build(cfg) {
    const segs = []
    if (cfg.prep) segs.push({ t: 'prep', d: cfg.prep })
    const mv = cfg.moves
    for (let s = 0; s < cfg.sets; s++) {
      for (let r = 0; r < cfg.rounds; r++) {
        segs.push({ t: 'work', d: cfg.work, r, s, m: mv.length ? mv[r % mv.length] : '' })
        if (r < cfg.rounds - 1 && cfg.rest) segs.push({ t: 'rest', d: cfg.rest, r, s })
      }
      if (s < cfg.sets - 1) { const d = cfg.setRest || cfg.rest; if (d) segs.push({ t: 'set', d, s }) }
    }
    const cum = [0]
    for (const g of segs) cum.push(cum[cum.length - 1] + g.d)
    return { segs, cum, total: cum[cum.length - 1] }
  }
  function sums(cfg) {
    const b = build(cfg)
    let w = 0
    for (const g of b.segs) if (g.t === 'work') w += g.d
    return { total: b.total, work: w, rest: b.total - w - (cfg.prep || 0) }
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'hx-app'
  app.innerHTML = `
<style>
#root.hx{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.hx>#hx-app{overflow:hidden!important;min-height:0}
#hx-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#hx-app *{box-sizing:border-box}
#root #hx-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
#root #hx-app svg{max-height:none!important}
#root #hx-app canvas{max-width:none!important;max-height:none!important;display:block}
#root #hx-app :is(h1,h2,p,label,li){overflow-wrap:normal}
#hx-app .ic{width:20px;height:20px;flex:none}
#hx-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#hx-app .hd{display:flex;align-items:flex-end;gap:12px;padding:4px 2px 0}
#hx-app .hd .t{flex:1;min-width:0}
#hx-app .eyebrow{font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--work);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hx-app h1{margin:2px 0 0;font-size:34px;line-height:1.05;font-weight:850;letter-spacing:-.03em;white-space:nowrap;display:flex;align-items:center;gap:6px}
#hx-app h1 .ic{width:28px;height:28px;color:var(--work)}
#root #hx-app .sndp{height:44px;padding:0 14px;border-radius:22px;display:flex;align-items:center;gap:7px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:15px;font-weight:750;flex:none;margin-bottom:1px}
#hx-app .sndp .ic{width:19px;height:19px;color:var(--work)}
#root #hx-app :is(.sndp,.pre,.cta,.stp,.tl,.chip,.orow,.hrow,.more,.clr,.iconbtn,.ghost,.save,.del,.tryex,.rbtn,.rc,.mvrow,.savep):active{transform:scale(.96)}
#hx-app .banner{display:flex;align-items:center;gap:10px;margin-top:12px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);font-size:13.5px;font-weight:600;line-height:1.3}
#hx-app .banner span{flex:1;min-width:0}
#root #hx-app .clr{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--work);font-weight:750;font-size:14px;flex:none}
/* preset rail */
#root #hx-app .rail{display:flex;gap:8px;overflow-x:auto;overflow-y:hidden;margin:10px -16px 0;padding:4px 16px 16px;scrollbar-width:none;max-width:none!important;overscroll-behavior-x:contain;scroll-snap-type:x proximity;scroll-padding-inline:16px}
#hx-app .rail::-webkit-scrollbar{display:none}
#root #hx-app .pre{flex:none;width:128px;height:84px;padding:11px 12px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--pshadow);text-align:left;display:flex;flex-direction:column;justify-content:space-between;scroll-snap-align:start;transition:background .2s,color .2s}
#hx-app .pre b{display:block;font-size:15px;font-weight:800;letter-spacing:-.01em;overflow:hidden;text-overflow:ellipsis}
#hx-app .pre small{display:block;font-size:12.5px;font-weight:700;color:var(--mu);overflow:hidden;text-overflow:ellipsis}
#hx-app .pre .bars{display:flex;align-items:flex-end;gap:2px;height:18px}
#hx-app .pre .bars i{display:block;width:5px;border-radius:2px;background:var(--work)}
#hx-app .pre .bars i.r{background:var(--rest);opacity:.75}
#root #hx-app .pre.on{background:var(--board);color:var(--btx);border-color:transparent;box-shadow:var(--onring)}
#hx-app .pre.on small{color:var(--bmu)}
#hx-app .pre.on .bars i{background:var(--volt)}
#hx-app .pre.on .bars i.r{background:var(--cyan)}
#root #hx-app .pre.add{background:transparent;box-shadow:none;border:1.5px dashed var(--hair);color:var(--work);align-items:flex-start}
#hx-app .pre.add .ic{width:22px;height:22px}
/* the board */
#hx-app .board{position:relative;margin-top:0;padding:16px 16px 16px;border-radius:26px;background:var(--board);color:var(--btx);box-shadow:var(--bshadow);border:1px solid var(--bhair);overflow:hidden}
#hx-app .board::before{content:"";position:absolute;inset:-40% -20% auto auto;width:260px;height:260px;border-radius:50%;background:radial-gradient(circle,rgba(198,244,50,.16),transparent 65%);pointer-events:none}
#hx-app .bt{position:relative;display:flex;align-items:center;justify-content:space-between;gap:10px}
#hx-app .bt b{display:flex;align-items:center;gap:6px;min-width:0;font-size:16px;font-weight:800;white-space:nowrap}
#hx-app .bt b .nm{min-width:0;overflow:hidden;text-overflow:ellipsis}
#hx-app .bt .tag{flex:none;font-size:11px;font-weight:850;letter-spacing:.06em;text-transform:uppercase;padding:3px 8px;border-radius:8px;background:rgba(255,255,255,.1);color:var(--bmu)}
#hx-app .bt span.rr{flex:none;font-size:13.5px;font-weight:700;color:var(--bmu);white-space:nowrap}
#hx-app .tot{position:relative;display:flex;align-items:flex-end;justify-content:space-between;gap:10px;margin-top:6px}
#hx-app .tot .big{min-width:0;font-size:min(66px,17vw);font-weight:850;letter-spacing:-.045em;line-height:.95;color:var(--volt);white-space:nowrap}
#hx-app .tot .big.l5{font-size:min(60px,14.2vw)}
#hx-app .tot .big.l7{font-size:min(48px,11.4vw)}
#hx-app .tot .big small{font-size:15px;font-weight:750;letter-spacing:0;color:var(--bmu);margin-left:6px}
#hx-app .tot .brk{flex:none;text-align:right;font-size:13.5px;font-weight:700;color:var(--bmu);line-height:1.5;white-space:nowrap;padding-bottom:4px}
#hx-app .tot .brk i{display:inline-block;width:8px;height:8px;border-radius:3px;margin-right:6px;vertical-align:0}
#hx-app .tot .brk b{color:var(--btx);font-weight:800}
#hx-app .stripw{position:relative;margin-top:14px;height:54px}
#hx-app .mvl{position:relative;margin-top:10px;font-size:13px;font-weight:700;color:var(--bmu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hx-app .mvl em{font-style:normal;color:var(--btx)}
#root #hx-app .cta{position:relative;display:flex;align-items:center;justify-content:center;gap:10px;width:100%;height:58px;margin-top:14px;border-radius:20px;color:var(--vink);font-size:18px;font-weight:850;letter-spacing:-.01em;background:var(--volt);box-shadow:0 10px 26px rgba(198,244,50,.28),inset 0 -3px 0 rgba(0,0,0,.12);transition:transform .15s}
#hx-app .cta .ic{width:22px;height:22px}
/* steppers */
#hx-app .sec{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:22px 4px 0}
#hx-app .sec h2{margin:0;font-size:20px;font-weight:850;letter-spacing:-.015em}
#hx-app .sec .lg{font-size:13px;font-weight:700;color:var(--mu);white-space:nowrap}
#hx-app .tiles{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}
#hx-app .tile{min-width:0;padding:10px 6px 6px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);transition:opacity .2s}
#hx-app .tile.dim{opacity:.5}
#hx-app .tile .tlb{display:flex;align-items:center;gap:6px;padding:0 6px;font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--mu);white-space:nowrap;overflow:hidden}
#hx-app .tile .tlb i{width:8px;height:8px;border-radius:3px;flex:none}
#hx-app .tile .row{display:flex;align-items:center;justify-content:space-between;gap:2px;margin-top:4px}
#hx-app .tile .v{flex:1;min-width:0;text-align:center;font-size:min(25px,6.3vw);font-weight:850;letter-spacing:-.035em;white-space:nowrap}
#hx-app .tile .v.l5{font-size:min(22px,5.2vw)}
#root #hx-app .stp{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:var(--sf2);color:var(--tx);flex:none;transition:transform .12s,background .15s}
#root #hx-app .stp:disabled{opacity:.3}
#hx-app .stp .ic{width:18px;height:18px;stroke-width:2.8}
#root #hx-app .mvrow{display:flex;align-items:center;gap:12px;width:100%;min-height:58px;margin-top:8px;padding:8px 14px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:left}
#hx-app .mvrow .oi{width:34px;height:34px;border-radius:11px;display:grid;place-items:center;background:var(--ac-soft);color:var(--work);flex:none}
#hx-app .mvrow .oi .ic{width:18px;height:18px}
#hx-app .mvrow .om{flex:1;min-width:0}
#hx-app .mvrow .om b{display:block;font-size:15.5px;font-weight:750}
#hx-app .mvrow .om span{display:block;font-size:13px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hx-app .mvrow .chv{width:16px;height:16px;color:var(--mu)}
#root #hx-app .savep{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:48px;margin-top:8px;border-radius:16px;color:var(--work);background:var(--ac-soft);font-weight:800;font-size:15px}
#hx-app .savep .ic{width:18px;height:18px}
/* week + history */
#hx-app .card{margin-top:10px;background:var(--sf);border-radius:22px;border:var(--border);box-shadow:var(--shadow)}
#hx-app .wk{padding:14px 14px 12px}
#root #hx-app .wk svg{display:block;width:100%;height:auto}
#hx-app .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:10px}
#hx-app .st{min-width:0;padding:10px;border-radius:16px;background:var(--sf2)}
#hx-app .st b{display:block;font-size:21px;font-weight:850;letter-spacing:-.02em;white-space:nowrap}
#hx-app .st small{display:block;font-size:12px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hx-app .hist{padding:2px 0;overflow:hidden}
#root #hx-app .hrow{display:flex;align-items:center;gap:12px;width:100%;min-height:64px;padding:8px 14px;text-align:left;animation:hx-in .4s both}
#hx-app .hrow+.hrow{border-top:1px solid var(--hair)}
#hx-app .hrow .dot{width:38px;height:38px;border-radius:13px;display:grid;place-items:center;flex:none;background:var(--ac-soft);color:var(--work)}
#hx-app .hrow .dot.part{background:var(--sf2);color:var(--mu)}
#hx-app .hrow .dot .ic{width:19px;height:19px}
#hx-app .hrow .hm{flex:1;min-width:0}
#hx-app .hrow .hm b{display:block;font-size:15.5px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hx-app .hrow .hm>span{display:block;font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hx-app .hrow .hv{flex:none;text-align:right;font-size:16px;font-weight:850;white-space:nowrap}
#hx-app .hrow .hv small{display:block;margin-top:1px;font-size:12.5px;font-weight:650;color:var(--mu)}
#hx-app .xtag{display:inline-block;font-size:10.5px;font-weight:850;letter-spacing:.05em;text-transform:uppercase;padding:2px 7px;border-radius:8px;background:var(--sf2);color:var(--mu);margin-left:6px;vertical-align:1px}
#root #hx-app .more{display:block;width:100%;height:48px;border-top:1px solid var(--hair);color:var(--work);font-weight:800;font-size:15px}
#hx-app .empty{padding:22px 18px;text-align:center}
#hx-app .empty .ic{width:34px;height:34px;color:var(--work)}
#hx-app .empty b{display:block;font-size:17px;margin-top:6px}
#hx-app .empty p{margin:4px 0 14px;color:var(--mu);font-size:14px;line-height:1.4}
#root #hx-app .tryex{height:44px;padding:0 18px;border-radius:22px;background:var(--ac-soft);color:var(--work);font-weight:800;font-size:15px}
#hx-app .foot{margin:18px 8px 4px;text-align:center;font-size:12.5px;color:var(--mu);line-height:1.4}
#hx-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:hx-sh 1.2s linear infinite;border-radius:18px}
#hx-app .err{margin-top:30px;padding:24px;text-align:center;background:var(--sf);border-radius:24px;border:var(--border);box-shadow:var(--shadow)}
#hx-app .err b{display:block;font-size:18px}
#hx-app .err p{color:var(--mu);margin:6px 0 16px}
/* the run — full screen, flooded with the phase colour */
#hx-app .run{display:none}
#root #hx-app .run{position:absolute;inset:0;z-index:30;max-width:none!important;max-height:none!important;overflow:hidden!important;background:var(--ph,#c6f432);color:var(--ink,#152006);opacity:0;transform:scale(1.04);transition:opacity .35s,transform .35s cubic-bezier(.2,.8,.2,1),background-color .45s,color .45s}
#root #hx-app .run.show{display:flex;flex-direction:column}
#root #hx-app .run.open{opacity:1;transform:none}
#root #hx-app .run.fin{background:var(--bg);color:var(--tx)}
#hx-app .rui{position:relative;flex:1;min-height:0;display:flex;flex-direction:column;padding:max(14px,env(safe-area-inset-top)) 18px max(20px,env(safe-area-inset-bottom))}
#hx-app .rtop{display:flex;align-items:center;justify-content:space-between;gap:10px;height:44px}
#root #hx-app .rbtn{height:40px;padding:0 14px;border-radius:20px;display:flex;align-items:center;gap:6px;background:rgba(0,0,0,.1);font-size:14px;font-weight:800;flex:none}
#hx-app .rbtn .ic{width:17px;height:17px}
#hx-app .rname{flex:1;min-width:0;text-align:center;font-size:14px;font-weight:850;letter-spacing:.06em;text-transform:uppercase;opacity:.72;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hx-app .rmid{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
#hx-app .rph{font-size:30px;font-weight:900;letter-spacing:.14em;text-transform:uppercase;line-height:1}
#hx-app .rmv{margin-top:8px;min-height:24px;font-size:19px;font-weight:750;opacity:.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
#hx-app .rclk{font-size:min(46vw,190px);font-weight:850;letter-spacing:-.06em;line-height:.9;margin-top:6px;white-space:nowrap;transform-origin:center}
#hx-app .rclk.long{font-size:min(30vw,124px);letter-spacing:-.05em;margin-top:18px;margin-bottom:12px}
#hx-app .rclk.hot{animation:hx-hot .6s cubic-bezier(.2,.9,.3,1)}
#hx-app .rfuel{width:min(100%,320px);height:10px;border-radius:5px;background:rgba(0,0,0,.13);overflow:hidden;margin-top:10px}
#hx-app .rfuel i{display:block;height:100%;width:100%;border-radius:5px;background:currentColor;transform-origin:left center}
#hx-app .rmeta{display:flex;gap:8px;margin-top:14px;flex-wrap:wrap;justify-content:center}
#hx-app .rmeta span{height:32px;display:inline-flex;align-items:center;padding:0 13px;border-radius:16px;background:rgba(0,0,0,.1);font-size:14.5px;font-weight:800;white-space:nowrap}
#hx-app .rmeta span:empty{display:none}
#hx-app .rnx{margin-top:12px;text-align:center;font-size:15px;font-weight:750;opacity:.75;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hx-app .rstripw{height:40px;margin-top:12px}
#hx-app .rtimes{display:flex;justify-content:space-between;margin-top:6px;font-size:13px;font-weight:800;opacity:.7}
#hx-app .rctl{display:flex;align-items:center;justify-content:center;gap:26px;margin-top:16px}
#root #hx-app .rc{width:60px;height:60px;border-radius:30px;display:grid;place-items:center;background:rgba(0,0,0,.1)}
#hx-app .rc .ic{width:24px;height:24px}
#root #hx-app .rc.main{width:86px;height:86px;border-radius:43px;background:var(--ink,#152006);color:var(--ph,#c6f432);box-shadow:0 12px 28px rgba(0,0,0,.22)}
#hx-app .rc.main .ic{width:34px;height:34px}
#root #hx-app .rsnd{position:absolute;left:50%;top:max(64px,calc(env(safe-area-inset-top) + 54px));transform:translateX(-50%);height:34px;padding:0 14px;border-radius:17px;background:var(--ink,#152006);color:var(--ph,#c6f432);font-size:13px;font-weight:800;z-index:2}
#hx-app .rpz{position:absolute;inset:0;display:none;align-items:center;justify-content:center;pointer-events:none}
#hx-app .conf{position:absolute;left:16px;right:16px;bottom:max(20px,env(safe-area-inset-bottom));z-index:3;padding:18px;border-radius:24px;background:var(--sf);color:var(--tx);box-shadow:0 18px 50px rgba(0,0,0,.3),0 0 0 100vmax rgba(0,0,0,.22);text-align:center;animation:hx-up .28s cubic-bezier(.2,.8,.2,1) both}
#hx-app .conf b{display:block;font-size:19px;font-weight:850}
#hx-app .conf p{margin:4px 0 14px;color:var(--mu);font-size:14px}
#hx-app .conf .row2{display:grid;grid-template-columns:1fr 1fr;gap:8px}
#root #hx-app .ghost{height:50px;border-radius:16px;background:var(--sf2);font-weight:800;font-size:15px;display:flex;align-items:center;justify-content:center;gap:6px}
#hx-app .ghost .ic{width:18px;height:18px}
#root #hx-app .dn .ghost{height:58px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:17px}
#root #hx-app .ghost.ac{background:var(--volt);color:var(--vink)}
#root #hx-app .ghost.dl{color:var(--del)}
#hx-app .dn{flex:1;min-height:0;width:100%;max-width:420px;margin:0 auto;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
#hx-app .dn .medal{width:104px;height:104px;border-radius:34px;display:grid;place-items:center;color:var(--vink);background:var(--volt);box-shadow:0 16px 40px rgba(198,244,50,.35);transform:rotate(-6deg);animation:hx-pop .6s cubic-bezier(.3,1.6,.5,1) both}
#hx-app .dn .medal .ic{width:54px;height:54px}
#hx-app .dn .medal.part{background:var(--sf2);color:var(--mu);box-shadow:none}
#hx-app .dn h2{margin:20px 0 0;font-size:30px;font-weight:900;letter-spacing:-.03em}
#hx-app .dn .sub{margin-top:4px;font-size:16px;color:var(--mu);font-weight:650}
#hx-app .dn .dg{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;width:100%;margin-top:22px}
#hx-app .dn .dg div{padding:12px 6px;border-radius:18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#hx-app .dn .dg b{display:block;font-size:24px;font-weight:850;letter-spacing:-.03em;white-space:nowrap}
#hx-app .dn .dg small{display:block;font-size:12px;font-weight:700;color:var(--mu)}
#hx-app .dn .wkn{display:inline-flex;align-items:center;gap:6px;margin-top:16px;padding:7px 14px;border-radius:16px;background:var(--ac-soft);color:var(--work);font-weight:850;font-size:14.5px}
#hx-app .dn .wkn .ic{width:16px;height:16px}
#hx-app .dn .row2{display:grid;grid-template-columns:1fr 1.4fr;gap:8px;width:100%;margin-top:26px}
#root #hx-app .dn .cta{margin-top:0}
/* sheet */
#hx-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #hx-app .layer{max-width:none!important;max-height:none!important;overflow:hidden!important}
#hx-app .layer.show{display:block}
#hx-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#hx-app .layer.open .scrim{opacity:1}
#root #hx-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:90%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(14px,env(safe-area-inset-bottom))}
#root #hx-app .layer.open .panel{transform:translateY(0)}
#root #hx-app .panel.drag{transition:none}
#hx-app .grab{height:24px;display:grid;place-items:center;touch-action:none;flex:none}
#hx-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#hx-app .sbody{overflow-y:auto;padding:0 18px 4px;overscroll-behavior:contain;min-height:0}
#hx-app .shd{display:flex;align-items:center;justify-content:space-between;gap:10px}
#hx-app .shd b{font-size:20px;font-weight:850;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hx-app .sdesc{margin:2px 0 10px;color:var(--mu);font-size:14px}
#root #hx-app .iconbtn{width:40px;height:40px;border-radius:20px;display:grid;place-items:center;color:var(--mu);background:var(--sf2);flex:none}
#root #hx-app .orow{display:flex;align-items:center;gap:12px;width:100%;min-height:60px;padding:8px 4px;text-align:left;border-radius:14px}
#hx-app .orow+.orow{border-top:1px solid var(--hair)}
#hx-app .orow .om{flex:1;min-width:0}
#hx-app .orow .om b{display:block;font-size:16px;font-weight:750}
#hx-app .orow .om span{display:block;font-size:13px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hx-app .orow .ck{width:26px;height:26px;border-radius:13px;display:grid;place-items:center;border:2px solid var(--hair);color:transparent;flex:none}
#hx-app .orow.on .ck{background:var(--work);border-color:var(--work);color:var(--sf)}
#hx-app .orow .ck .ic{width:15px;height:15px;stroke-width:3}
#hx-app .lbl{display:block;margin:14px 2px 8px;font-size:12.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#hx-app .grid{display:flex;flex-wrap:wrap;gap:6px}
#root #hx-app .chip{height:38px;padding:0 13px;border-radius:19px;background:var(--sf2);font-size:14px;font-weight:720;flex:none}
#root #hx-app .chip.on{background:var(--board);color:var(--volt)}
#root #hx-app .inp{display:block;width:100%;max-width:none!important;height:50px;padding:0 14px;border-radius:14px;border:1.5px solid var(--hair);background:var(--bg);color:var(--tx);font:inherit;font-size:17px!important;font-weight:650;outline:none;user-select:text;-webkit-user-select:text}
#root #hx-app textarea.inp{height:150px;padding:12px 14px;line-height:1.45;resize:none}
#hx-app .inp:focus{border-color:var(--work)}
#hx-app .shero{margin-top:6px;padding:16px;border-radius:20px;background:var(--board);color:var(--btx);border:1px solid var(--bhair)}
#hx-app .shero small{display:block;font-size:12.5px;font-weight:750;color:var(--bmu)}
#hx-app .shero b{display:block;font-size:32px;font-weight:850;letter-spacing:-.03em;color:var(--volt)}
#hx-app .shero span{display:block;font-size:13.5px;font-weight:650;color:var(--bmu)}
#root #hx-app .save{display:block;width:100%;height:54px;margin-top:18px;border-radius:18px;background:var(--volt);color:var(--vink);font-weight:850;font-size:16px}
#root #hx-app .save:disabled{opacity:.45}
#root #hx-app .del{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:48px;margin-top:10px;border-radius:16px;color:var(--del);background:color-mix(in srgb,var(--del) 9%,transparent);font-weight:800;font-size:15px}
#hx-app .del .ic{width:18px;height:18px}
/* toast + fx */
#root #hx-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:50;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;border-radius:22px;background:#17191c;color:#fff;font-size:14px;font-weight:650;box-shadow:0 10px 30px rgba(0,0,0,.25);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #hx-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#root #hx-app .layer.show~.toast{bottom:auto;top:max(14px,env(safe-area-inset-top));transform:translate(-50%,-20px)}
#root #hx-app .run.show~.toast{bottom:auto;top:calc(max(12px,env(safe-area-inset-top)) + 58px);transform:translate(-50%,-20px)}
#root #hx-app .layer.show~.toast.on,#root #hx-app .run.show~.toast.on{transform:translate(-50%,0)}
#hx-app .toast.noact{padding-right:16px}
#hx-app .toast span{overflow:hidden;text-overflow:ellipsis}
#root #hx-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#c6f432;font-weight:800}
#hx-app .toast.noact button{display:none}
#root #hx-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;pointer-events:none;z-index:40}
/* small card */
#hx-app.compact .scroll{padding-top:8px}
#root #hx-app.compact :is(.eyebrow,.rail,.banner){display:none}
#hx-app.compact h1{font-size:24px}
#hx-app.compact h1 .ic{width:22px;height:22px}
#hx-app.compact .board{margin-top:10px;padding:12px 14px 12px}
#hx-app.compact .tot{margin-top:2px}
#hx-app.compact .tot .big{font-size:44px}
#hx-app.compact .stripw{height:34px;margin-top:8px}
#hx-app.compact .mvl{display:none}
#root #hx-app.compact .cta{height:46px;margin-top:10px;font-size:16px}
#root #hx-app.compact .sndp{height:38px;padding:0 12px;font-size:14px}
#hx-app.compact .rui{padding:8px 14px 10px}
#hx-app.compact .rtop{height:36px}
#root #hx-app.compact .rbtn{height:34px;padding:0 12px;font-size:13px}
#root #hx-app.compact .rsnd{top:9px;height:30px;font-size:12.5px}
#hx-app.compact .rui:has(.rsnd:not([hidden])) .rname{visibility:hidden}
#hx-app.compact .rph{font-size:15px;letter-spacing:.12em}
#hx-app.compact .rmv{margin-top:2px;min-height:0;font-size:14px}
#hx-app.compact .rclk{font-size:76px;margin-top:2px}
#hx-app.compact .rclk.long{font-size:54px;margin:6px 0 4px}
#hx-app.compact .rfuel{height:7px;margin-top:6px}
#hx-app.compact :is(.rmeta,.rnx,.rtimes){display:none}
#hx-app.compact .rstripw{height:20px;margin-top:8px}
#hx-app.compact .rctl{gap:18px;margin-top:8px}
#root #hx-app.compact .rc{width:44px;height:44px}
#root #hx-app.compact .rc.main{width:56px;height:56px}
#hx-app.compact .rc.main .ic{width:26px;height:26px}
#hx-app.compact .dn .medal,#hx-app.compact .dn .wkn{display:none}
#hx-app.compact .dn h2{margin:0;font-size:22px}
#hx-app.compact .dn .sub{font-size:14px}
#hx-app.compact .dn .dg{margin-top:10px}
#hx-app.compact .dn .dg div{padding:8px 4px}
#hx-app.compact .dn .dg b{font-size:19px}
#hx-app.compact .dn .row2{margin-top:10px}
#root #hx-app.compact .dn :is(.ghost,.cta){height:46px;font-size:16px;margin-top:0}
#hx-app.compact .conf{padding:12px;bottom:10px}
#hx-app.compact .conf p{margin:2px 0 8px}
#root #hx-app.compact .conf .ghost{height:44px}
@keyframes hx-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes hx-up{from{opacity:0;transform:translateY(24px)}to{opacity:1;transform:none}}
@keyframes hx-pop{0%{transform:scale(.3) rotate(-30deg);opacity:0}100%{transform:scale(1) rotate(-6deg);opacity:1}}
@keyframes hx-hot{0%{transform:scale(1.14)}100%{transform:scale(1)}}
@keyframes hx-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){#hx-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="run" role="dialog" aria-modal="true" aria-label="Workout"><div class="rui"></div></div>
<div class="layer" role="dialog" aria-modal="true" aria-label="HIIT Timer"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()

  const scroller = app.querySelector('.scroll')
  const runEl = app.querySelector('.run')
  const rui = app.querySelector('.rui')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const grab = app.querySelector('.grab')
  const toastEl = app.querySelector('.toast')

  let loaded = false
  const sizeCheck = () => { app.classList.toggle('compact', app.clientHeight > 0 && app.clientHeight < 520) }
  sizeCheck()

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:150px;height:12px;border-radius:6px"></div><div class="sk" style="width:180px;height:34px;border-radius:10px;margin-top:8px"></div></div><div class="sk" style="width:104px;height:44px;border-radius:22px"></div></div>
<div style="display:flex;gap:8px;margin-top:14px;overflow:hidden">${'<div class="sk" style="flex:none;width:128px;height:84px;border-radius:20px"></div>'.repeat(3)}</div>
<div class="sk" style="height:300px;margin-top:8px;border-radius:26px"></div>
<div class="sk" style="height:200px;margin-top:22px;border-radius:22px"></div>`

  // ───────────────────────── state ─────────────────────────
  const workouts = new Map()
  const customs = new Map()
  const st = ctx.state || {}
  let cfg = cleanCfg(st.cfg || BUILTIN[0].cfg)
  let pid = typeof st.pid === 'string' ? st.pid : 'tabata'
  let snd = SOUNDS.some((s) => s.k === st.snd) ? st.snd : 'beep'
  let lastSnd = snd === 'off' ? 'beep' : snd
  let showAll = !!st.all
  let seeded = false
  const save = (patch) => { try { ctx.setState?.(patch) } catch {} }

  function toast(msg, undo) {
    toastEl.querySelector('span').textContent = msg
    toastEl.classList.toggle('noact', !undo)
    toastEl._undo = undo || null
    toastEl.classList.add('on')
    clearTimeout(toastEl._t)
    toastEl._t = setTimeout(() => { toastEl.classList.remove('on'); toastEl._undo = null }, undo ? 5000 : 3200)
  }
  cleanups.push(() => clearTimeout(toastEl._t))
  toastEl.querySelector('button').addEventListener('click', () => { const u = toastEl._undo; toastEl._undo = null; toastEl.classList.remove('on'); if (u) u() })

  const sput = (k, v) => Promise.resolve().then(() => ctx.store.put(k, v)).catch(() => toast('Couldn’t save — check your connection'))
  const sdel = (k) => Promise.resolve().then(() => ctx.store.delete(k)).catch(() => toast('Couldn’t delete — check your connection'))
  const putLive = () => {
    const snapshot = live ? { ...live, schemaVersion: live.schemaVersion ?? 1, cfg: { ...live.cfg, moves: [...live.cfg.moves] } } : null
    return Promise.resolve().then(() => snapshot ? ctx.store.put('live', snapshot) : ctx.store.delete('live')).catch(() => toast('Couldn’t save this workout. Keep it open and retry.'))
  }

  function cleanW(v) {
    if (!v || typeof v !== 'object' || !v.id) return null
    const at = Number(v.at), secs = Math.round(Number(v.secs))
    if (!isFinite(at) || at <= 0 || !isFinite(secs) || secs < 1 || secs > 6 * 3600) return null
    const n = (x, a, b, d) => { x = Math.round(Number(x)); return isFinite(x) ? clamp(x, a, b) : d }
    const roundsTotal = n(v.roundsTotal, 1, 300, 1)
    return {
      id: String(v.id).slice(0, 40), at, name: String(v.name || 'Workout').slice(0, 40), secs,
      work: n(v.work, 1, 900, 20), rest: n(v.rest, 0, 900, 10), rounds: n(v.rounds, 1, 30, 8), sets: n(v.sets, 1, 10, 1),
      workSecs: n(v.workSecs, 0, secs, 0), roundsDone: n(v.roundsDone, 0, roundsTotal, 0), roundsTotal, done: !!v.done, sample: !!v.sample
    }
  }
  function cleanLive(v) {
    if (!v || typeof v !== 'object' || !v.id) return null
    const at = Number(v.at)
    if (!isFinite(at) || at <= 0) return null
    return { ...v, schemaVersion: v.schemaVersion ?? 1, id: String(v.id).slice(0, 40), at, pausedMs: Math.max(0, Number(v.pausedMs) || 0), pausedAt: v.pausedAt == null ? null : Number(v.pausedAt) || null, name: String(v.name || 'Workout').slice(0, 40), cfg: { ...(v.cfg || {}), ...cleanCfg(v.cfg) } }
  }
  const wlist = () => [...workouts.values()].sort((a, b) => b.at - a.at)
  const hasSamples = () => [...workouts.values()].some((w) => w.sample)
  const allPresets = () => [...BUILTIN, ...[...customs.values()].sort((a, b) => a.at - b.at)]
  const presetOf = (id) => allPresets().find((p) => p.id === id) || null
  const isCustom = () => { const p = presetOf(pid); return !p || !sameCfg(p.cfg, cfg) }
  const cfgName = () => (isCustom() ? `Custom ${cfg.rest ? `${sh(cfg.work)}/${sh(cfg.rest)}` : sh(cfg.work)}` : presetOf(pid).name)

  function samples() {
    const now = Date.now(), t0 = midnight(now)
    const plan = [[-1, 7.3, 'circuit', true], [-2, 18.2, 'tabata', true], [-3, 7.1, 'burner', false], [-5, 12.4, 'thirty', true], [-6, 7.2, 'tabata', true], [-8, 18.6, 'sprint', true], [-9, 7.4, 'circuit', true], [-11, 7.2, 'emom', true]]
    return plan.map(([d, h, id, done], i) => {
      const p = BUILTIN.find((b) => b.id === id), b = build(p.cfg), at = Math.round(addDays(t0, d) + h * 36e5)
      const rt = p.cfg.rounds * p.cfg.sets
      let pos = b.total
      if (!done) pos = b.cum[Math.floor(b.segs.length * 0.62)]
      let ws = 0, rd = 0
      b.segs.forEach((g, k) => { if (g.t !== 'work') return; const o = clamp(pos - b.cum[k], 0, g.d); ws += o; if (o >= g.d) rd++ })
      return cleanW({ id: 'ex' + uid() + i, at, name: p.name, secs: pos, work: p.cfg.work, rest: p.cfg.rest, rounds: p.cfg.rounds, sets: p.cfg.sets, workSecs: ws, roundsDone: rd, roundsTotal: rt, done, sample: true })
    })
  }
  function seedExamples() { for (const w of samples()) { if (!w) continue; workouts.set(w.id, w); sput('w:' + w.id, w) } }

  // ───────────────────────── sound (Web Audio, synthesised) ─────────────────────────
  let actx = null, master = null
  const pending = []
  function audio() {
    try {
      if (!actx) {
        const AC = window.AudioContext || window.webkitAudioContext
        if (!AC) return null
        actx = new AC()
        const comp = actx.createDynamicsCompressor()
        comp.threshold.value = -10; comp.ratio.value = 4
        master = actx.createGain(); master.gain.value = 0.9
        master.connect(comp); comp.connect(actx.destination)
      }
      if (actx.state === 'suspended' && !ctx.paused) actx.resume().catch(() => {})
      return actx
    } catch { return null }
  }
  cleanups.push(() => { try { actx?.close() } catch {} actx = null })
  const audible = () => !!actx && actx.state === 'running'
  function tone(f, at, dur, { type = 'square', vol = 0.22, to = 0 } = {}) {
    const a = actx
    if (!a || a.state === 'closed') return
    try {
      const o = a.createOscillator(), g = a.createGain(), lp = a.createBiquadFilter()
      o.type = type; o.frequency.setValueAtTime(f, at)
      if (to) o.frequency.exponentialRampToValueAtTime(to, at + dur * 0.7)
      lp.type = 'lowpass'; lp.frequency.value = 3800
      g.gain.setValueAtTime(0.0001, at)
      g.gain.linearRampToValueAtTime(vol, at + 0.008)
      g.gain.setValueAtTime(vol, at + Math.max(0.01, dur - 0.05))
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur)
      o.connect(lp); lp.connect(g); g.connect(master); o.start(at); o.stop(at + dur + 0.02)
      pending.push({ o, at })
      if (pending.length > 40) pending.splice(0, pending.length - 40)
    } catch {}
  }
  // the kinds of sound a workout makes; `delay` is seconds from now on the audio clock
  function cue(kind, delay = 0) {
    if (snd === 'off') return
    const a = audio()
    if (!a) return
    const t = a.currentTime + 0.02 + Math.max(0, delay)
    if (kind === 'pip') tone(880, t, 0.11, { vol: 0.16 })
    else if (kind === 'work') { tone(988, t, 0.14, { vol: 0.2 }); tone(1480, t + 0.15, 0.42, { vol: 0.22 }) }
    else if (kind === 'rest' || kind === 'set') { tone(784, t, 0.16, { type: 'triangle', vol: 0.32 }); tone(523, t + 0.17, 0.45, { type: 'triangle', vol: 0.3 }) }
    else if (kind === 'prep') tone(660, t, 0.22, { type: 'triangle', vol: 0.3 })
    else if (kind === 'finish') { [784, 988, 1175, 1568].forEach((f, i) => tone(f, t + i * 0.13, i === 3 ? 0.7 : 0.14, { vol: 0.2 })) }
    else if (kind === 'test') { tone(880, t, 0.11, { vol: 0.16 }); tone(880, t + 0.5, 0.11, { vol: 0.16 }); tone(988, t + 1, 0.14, { vol: 0.2 }); tone(1480, t + 1.15, 0.42, { vol: 0.22 }) }
  }
  function cancelPending() {
    if (!actx) return
    const now = actx.currentTime
    for (let i = pending.length - 1; i >= 0; i--) {
      const p = pending[i]
      if (p.at > now + 0.01) { try { p.o.stop(0) } catch {} pending.splice(i, 1) } else if (p.at < now - 2) pending.splice(i, 1)
    }
  }
  function say(text) {
    if (snd !== 'voice' || !text) return
    try {
      const s = window.speechSynthesis
      if (!s) return
      s.cancel()
      const u = new SpeechSynthesisUtterance(text)
      u.lang = 'en-US'; u.rate = 1.05; u.volume = 1
      s.speak(u)
    } catch {}
  }
  cleanups.push(() => { try { window.speechSynthesis?.cancel() } catch {} })
  const buzz = (p) => { try { navigator.vibrate?.(p) } catch {} }

  // keep the screen awake during a workout (silently ignored where not allowed)
  let wake = null
  async function wakeOn() { try { if (!wake && navigator.wakeLock) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener?.('release', () => { wake = null }) } } catch { wake = null } }
  function wakeOff() { try { wake?.release?.() } catch {} wake = null }
  cleanups.push(wakeOff)

  // ───────────────────────── one rAF loop (run screen + confetti) ─────────────────────────
  const fx = new Set()
  let raf = 0, lastFrame = 0
  function loop(now) {
    lastFrame = performance.now()
    if (runMoving()) drawRun(Date.now())
    for (const t of [...fx]) {
      let keep = false
      try { keep = t.step(now) } catch { keep = false }
      if (!keep) { fx.delete(t); try { t.end?.() } catch {} }
    }
    raf = (fx.size || runMoving()) && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  const kick = () => { if (!raf && (fx.size || runMoving()) && !ctx.paused) raf = requestAnimationFrame(loop) }
  const stopLoop = () => { cancelAnimationFrame(raf); raf = 0 }
  cleanups.push(() => { stopLoop(); for (const t of fx) { try { t.end?.() } catch {} } fx.clear() })

  let fxCanvas = null
  function confetti(n = 140) {
    if (reduced) return
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    const W = app.clientWidth, Hh = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    fxCanvas.width = W * dpr; fxCanvas.height = Hh * dpr
    const g = fxCanvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const pal = [FLOOD.work.c, FLOOD.rest.c, FLOOD.set.c, FLOOD.prep.c, '#ffffff']
    const ps = Array.from({ length: n }, (_, i) => {
      const side = i % 2 ? 1 : -1
      return { x: side > 0 ? W + 10 : -10, y: Hh * (0.45 + Math.random() * 0.25), vx: -side * (4 + Math.random() * 7), vy: -(7 + Math.random() * 8), w: 6 + Math.random() * 6, h: 3 + Math.random() * 4, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, c: pal[(Math.random() * pal.length) | 0], life: 1 }
    })
    let last = 0
    fx.add({
      confetti: true,
      step(now) {
        const dt = last ? Math.min(2.2, (now - last) / 16.7) : 1; last = now
        g.clearRect(0, 0, W, Hh)
        let alive = 0
        for (const p of ps) {
          if (p.life <= 0) continue
          p.vy += 0.28 * dt; p.vx *= 0.985; p.vy = Math.min(p.vy, 6)
          p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt; p.life -= 0.005 * dt
          if (p.y > Hh + 20) p.life = 0
          if (p.life <= 0) continue
          alive++
          g.save(); g.globalAlpha = Math.min(1, p.life * 2); g.translate(p.x, p.y); g.rotate(p.rot); g.fillStyle = p.c
          g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.rot * 1.7)) + 0.6)
          g.restore()
        }
        return alive > 0
      },
      end() { g.clearRect(0, 0, W, Hh) }
    })
    kick()
  }

  // ───────────────────────── the strip (whole workout at a glance) ─────────────────────────
  const HGT = { work: 1, rest: 0.5, set: 0.3, prep: 0.3 }
  function sizeCanvas(cv) {
    const w = Math.max(10, Math.floor(cv.parentElement?.clientWidth || 300)), h = Math.max(10, Math.floor(cv.parentElement?.clientHeight || 50))
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr }
    cv.style.width = w + 'px'; cv.style.height = h + 'px'
    return { w, h, dpr }
  }
  // mode 'home': phase colours on the dark board, bars rise in with `grow` (0..1).
  // mode 'run': ink tones on the flood colour, played part dimmed, a playhead at `pos`.
  function drawStrip(cv, b, { mode = 'home', pos = -1, grow = 1, ink = '#000' } = {}) {
    if (!cv || !b.total) return
    const { w, h, dpr } = sizeCanvas(cv)
    const g = cv.getContext('2d')
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, w, h)
    const n = b.segs.length, gap = n > 80 ? 0.6 : n > 40 ? 1.2 : 2
    const usable = w - gap * (n - 1), k = usable / b.total
    let x = 0
    for (let i = 0; i < n; i++) {
      const s = b.segs[i], sw = Math.max(1, s.d * k)
      const e = clamp(grow * 1.6 - (i / n) * 0.6, 0, 1), eh = 1 - Math.pow(1 - e, 3)
      const bh = Math.max(3, h * HGT[s.t] * eh)
      const r = Math.min(4, sw / 2, bh / 2)
      if (mode === 'home') {
        g.fillStyle = FLOOD[s.t].c
        g.globalAlpha = s.t === 'work' ? 1 : 0.85
      } else {
        const end = b.cum[i + 1], start = b.cum[i]
        g.fillStyle = ink
        g.globalAlpha = (s.t === 'work' ? 0.85 : 0.4) * (pos >= end ? 0.32 : 1)
        if (pos > start && pos < end) {
          // the current block: played part dim, the rest bright
          const px = x + (pos - start) * k
          g.save(); g.beginPath(); g.rect(x, 0, px - x, h); g.clip()
          g.globalAlpha = (s.t === 'work' ? 0.85 : 0.4) * 0.32
          roundRect(g, x, h - bh, sw, bh, r); g.fill(); g.restore()
          g.save(); g.beginPath(); g.rect(px, 0, x + sw - px, h); g.clip()
          g.globalAlpha = s.t === 'work' ? 0.95 : 0.5
          roundRect(g, x, h - bh, sw, bh, r); g.fill(); g.restore()
          x += sw + gap
          continue
        }
      }
      roundRect(g, x, h - bh, sw, bh, r); g.fill()
      x += sw + gap
    }
    g.globalAlpha = 1
    if (mode === 'run' && pos >= 0) {
      const i = segAt(b, pos), px = clamp(pos * k + gap * i, 1.5, w - 1.5)
      g.fillStyle = ink
      g.fillRect(px - 1.5, 0, 3, h)
      g.beginPath(); g.arc(px, 3, 3.5, 0, Math.PI * 2); g.fill()
    }
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath()
    g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r)
    g.lineTo(x + w, y + h); g.lineTo(x, y + h); g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y)
    g.closePath()
  }
  const segAt = (b, pos) => {
    let lo = 0, hi = b.segs.length - 1
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (b.cum[m] <= pos) lo = m; else hi = m - 1 }
    return lo
  }

  // ───────────────────────── derived numbers ─────────────────────────
  function weekNums(now) {
    const from = addDays(midnight(now), -6)
    let n = 0, secs = 0, rounds = 0
    for (const w of workouts.values()) if (w.at >= from) { n++; secs += w.secs; rounds += w.roundsDone }
    return { n, secs, rounds }
  }

  // ───────────────────────── home ─────────────────────────
  function miniBars(c) {
    const n = Math.min(8, c.rounds), out = []
    for (let i = 0; i < n; i++) {
      out.push(`<i style="height:${Math.round(8 + 10 * Math.min(1, c.work / 45))}px"></i>`)
      if (c.rest && i < n - 1) out.push(`<i class="r" style="height:${Math.round(4 + 8 * Math.min(1, c.rest / 60))}px"></i>`)
    }
    return out.join('')
  }
  function railHTML() {
    const cus = isCustom()
    const items = allPresets().map((p) => {
      const c = p.cfg
      const sub = c.rest ? `${c.work < 120 ? c.work : clock(c.work)}/${c.rest < 120 ? c.rest : clock(c.rest)} × ${c.rounds}${c.sets > 1 ? ` × ${c.sets}` : ''}` : `${sh(c.work)} × ${c.rounds}${c.sets > 1 ? ` × ${c.sets}` : ''}`
      return `<button class="pre${!cus && p.id === pid ? ' on' : ''}" data-pre="${esc(p.id)}"><div class="bars">${miniBars(c)}</div><div><b>${esc(p.name)}</b><small>${esc(sub)}</small></div></button>`
    })
    if (cus) items.push(`<button class="pre add" data-act="save-preset">${ic(I.plus)}<div><b>Save this</b><small>as a preset</small></div></button>`)
    return `<div class="rail" aria-label="Presets">${items.join('')}</div>`
  }
  function boardHTML() {
    const s = sums(cfg), cus = isCustom(), tl = clock(s.total)
    const rt = cfg.rounds * cfg.sets
    const mv = cfg.moves.length ? `<div class="mvl">${cfg.moves.slice(0, 6).map((m) => `<em>${esc(m)}</em>`).join(' → ')}${cfg.moves.length > 6 ? ' …' : ''}</div>` : ''
    return `<div class="board">
<div class="bt"><b><span class="nm">${esc(cfgName())}</span>${cus ? '' : `<span class="tag">${esc(presetOf(pid)?.tag || 'Saved')}</span>`}</b><span class="rr">${cfg.sets > 1 ? `${cfg.rounds} × ${cfg.sets} rounds` : plural(rt, 'round')}</span></div>
<div class="tot"><div class="big${tl.length > 5 ? ' l7' : tl.length > 4 ? ' l5' : ''}">${tl}<small>total</small></div><div class="brk"><div><i style="background:var(--volt)"></i>Work <b>${clock(s.work)}</b></div><div><i style="background:var(--cyan)"></i>Rest <b>${clock(s.rest)}</b></div></div></div>
<div class="stripw"><canvas class="hstrip" aria-label="Workout timeline"></canvas></div>${mv}
<button class="cta" data-act="start">${ic(I.play)}Start workout</button></div>`
  }
  function tile(k, label, color, val, canDown, canUp, dim) {
    return `<div class="tile${dim ? ' dim' : ''}"><div class="tlb"><i style="background:${color}"></i>${label}</div><div class="row"><button class="stp" data-step="${k}" data-dir="-1" aria-label="Less ${label}"${canDown ? '' : ' disabled'}>${ic(I.minus)}</button><span class="v${val.length > 4 ? ' l5' : ''}" data-v="${k}">${val}</span><button class="stp" data-step="${k}" data-dir="1" aria-label="More ${label}"${canUp ? '' : ' disabled'}>${ic(I.plus)}</button></div></div>`
  }
  const movesLine = () => (cfg.moves.length ? cfg.moves.join(', ') : 'Optional — name each round, e.g. Burpees')
  function tilesHTML() {
    const t = (k) => clock(cfg[k])
    const lo = (k) => cfg[k] > LIM[k][0], hi = (k) => cfg[k] < LIM[k][1]
    return `<div class="sec"><h2>Intervals</h2><span class="lg">Hold to change fast</span></div>
<div class="tiles">
${tile('work', 'Work', 'var(--volt)', t('work'), lo('work'), hi('work'))}
${tile('rest', 'Rest', 'var(--cyan)', t('rest'), lo('rest'), hi('rest'))}
${tile('rounds', 'Rounds', 'var(--tx)', String(cfg.rounds), lo('rounds'), hi('rounds'))}
${tile('sets', 'Sets', 'var(--tx)', String(cfg.sets), lo('sets'), hi('sets'))}
${tile('setRest', 'Set break', 'var(--violet)', t('setRest'), lo('setRest'), hi('setRest'), cfg.sets < 2)}
${tile('prep', 'Get ready', 'var(--amber)', t('prep'), lo('prep'), hi('prep'))}
</div>
<button class="mvrow" data-act="moves"><span class="oi">${ic(I.list)}</span><span class="om"><b>Moves</b><span data-v="moves">${esc(movesLine())}</span></span>${ic(I.chev, 'chv')}</button>`
  }
  function weekHTML(now) {
    const Wd = 320, Hc = 120, top = 16, bot = 22, ch = Hc - top - bot
    const vals = []
    for (let k = 6; k >= 0; k--) {
      const ms = addDays(midnight(now), -k), key = dayKey(ms)
      let m = 0
      for (const w of workouts.values()) if (dayKey(w.at) === key) m += w.secs / 60
      vals.push({ ms, m })
    }
    const maxV = Math.max(10, ...vals.map((v) => v.m)) * 1.08
    const bw = 26, gap = (Wd - bw * 7) / 7
    let bars = ''
    vals.forEach((v, i) => {
      const x = gap / 2 + i * (bw + gap), hgt = v.m > 0 ? Math.max(6, (v.m / maxV) * ch) : 0
      const isT = i === 6
      bars += `<rect x="${x.toFixed(1)}" y="${top + ch - 6}" width="${bw}" height="6" rx="3" fill="var(--track)"/>`
      if (hgt > 0) {
        bars += `<rect x="${x.toFixed(1)}" y="${(top + ch - hgt).toFixed(1)}" width="${bw}" height="${hgt.toFixed(1)}" rx="8" fill="url(#hxw)"/>`
        bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${(top + ch - hgt - 5).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="800" fill="var(--mu)">${Math.round(v.m)}</text>`
      }
      bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${Hc - 5}" text-anchor="middle" font-size="12" font-weight="${isT ? 900 : 650}" fill="${isT ? 'var(--work)' : 'var(--mu)'}">${esc(fmtNarrow.format(v.ms))}</text>`
    })
    const wn = weekNums(now)
    if (!vals.some((v) => v.m > 0)) bars += `<text x="${Wd / 2}" y="${top + ch / 2}" text-anchor="middle" font-size="13" font-weight="700" fill="var(--mu)">No workouts in the last 7 days</text>`
    return `<div class="sec"><h2>Last 7 days</h2><span class="lg">minutes a day</span></div>
<div class="card wk"><svg viewBox="0 0 ${Wd} ${Hc}" aria-label="Workout minutes per day, last 7 days"><defs><linearGradient id="hxw" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="var(--bar1)"/><stop offset="1" stop-color="var(--bar2)"/></linearGradient></defs>${bars}</svg>
<div class="stats"><div class="st"><b>${nf.format(wn.n)}</b><small>workouts</small></div><div class="st"><b>${nf.format(Math.round(wn.secs / 60))} min</b><small>on the clock</small></div><div class="st"><b>${nf.format(wn.rounds)}</b><small>rounds</small></div></div></div>`
  }
  function histRow(w, now, i) {
    const ex = w.sample ? '<span class="xtag">Example</span>' : ''
    const meta = w.done ? plural(w.roundsTotal, 'round') : `${w.roundsDone}/${w.roundsTotal} rounds`
    return `<button class="hrow" data-w="${esc(w.id)}" style="animation-delay:${Math.min(i, 8) * 35}ms"><span class="dot${w.done ? '' : ' part'}">${ic(I.bolt)}</span><span class="hm"><b>${esc(w.name)}${ex}</b><span>${esc(dayWord(w.at, now))} · ${esc(fmtTime.format(w.at))}</span></span><span class="hv">${clock(w.secs)}<small>${esc(meta)}</small></span></button>`
  }
  function histHTML(now) {
    const L = wlist()
    const head = `<div class="sec"><h2>History</h2>${L.length ? `<span class="lg">${plural(L.length, 'workout')}</span>` : ''}</div>`
    if (!L.length) {
      return head + `<div class="card hist"><div class="empty">${ic(I.bolt)}<b>No workouts yet</b><p>Pick a preset and press Start — finished workouts show up here and in the chart above.</p><button class="tryex" data-act="try-ex">Try an example</button></div></div>`
    }
    const shown = showAll ? L : L.slice(0, 5)
    return head + `<div class="card hist">${shown.map((w, i) => histRow(w, now, i)).join('')}${L.length > 5 ? `<button class="more" data-act="all">${showAll ? 'Show less' : `Show all ${L.length}`}</button>` : ''}</div>`
  }
  const sndLabel = () => (snd === 'off' ? 'Silent' : snd === 'voice' ? 'Voice' : 'Beeps')
  function renderAll(first) {
    const now = Date.now()
    const keep = first ? 0 : scroller.scrollTop
    const railKeep = scroller.querySelector('.rail')?.scrollLeft || 0
    scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtLong.format(now))}</div><h1>${ic(I.bolt)}HIIT Timer</h1></div><button class="sndp" data-act="sound" aria-label="Sound">${ic(snd === 'off' ? I.mute : I.speaker)}${sndLabel()}</button></div>
${hasSamples() ? '<div class="banner"><span>The history below is example workouts so you can look around.</span><button class="clr" data-act="clear-ex">Clear</button></div>' : ''}
${railHTML()}${boardHTML()}${tilesHTML()}${weekHTML(now)}${histHTML(now)}
<div class="foot">Beeps and voice cues are made on your phone — nothing is downloaded. The clock keeps exact time even if you lock the screen.</div>`
    scroller.scrollTop = keep
    const rail = scroller.querySelector('.rail')
    if (rail) {
      if (first) { const on = rail.querySelector('.pre.on'); if (on && on.offsetLeft > rail.clientWidth - 140) rail.scrollLeft = on.offsetLeft - 16 }
      else rail.scrollLeft = railKeep
    }
    paintHomeStrip(first && !reduced)
  }
  let growT = 0
  function paintHomeStrip(animate) {
    const cv = scroller.querySelector('.hstrip')
    if (!cv) return
    const b = build(cfg)
    if (!animate) { drawStrip(cv, b, { mode: 'home' }); return }
    const t0 = performance.now()
    drawStrip(cv, b, { mode: 'home', grow: 0 })
    fx.add({ step(now) { const p = clamp((now - t0) / 700, 0, 1); drawStrip(cv, b, { mode: 'home', grow: p }); return p < 1 }, end() { if (cv.isConnected) drawStrip(cv, b, { mode: 'home' }) } })
    kick()
    // headless / throttled frames: land on the final picture regardless
    clearTimeout(growT); growT = setTimeout(() => { if (cv.isConnected) drawStrip(cv, b, { mode: 'home' }) }, 900)
  }
  cleanups.push(() => clearTimeout(growT))
  // a stepper change patches the page in place (no full re-render while the finger is down)
  function patchHome() {
    const b = scroller.querySelector('.board')
    if (b) {
      const tmp = document.createElement('div'); tmp.innerHTML = boardHTML()
      b.replaceWith(tmp.firstElementChild)
    }
    for (const k of Object.keys(LIM)) {
      const v = scroller.querySelector(`[data-v="${k}"]`)
      if (v) { v.textContent = k === 'rounds' || k === 'sets' ? String(cfg[k]) : clock(cfg[k]); v.classList.toggle('l5', v.textContent.length > 4) }
      scroller.querySelectorAll(`[data-step="${k}"]`).forEach((bt) => { bt.disabled = bt.dataset.dir === '1' ? cfg[k] >= LIM[k][1] : cfg[k] <= LIM[k][0] })
    }
    scroller.querySelector('[data-step="setRest"]')?.closest('.tile')?.classList.toggle('dim', cfg.sets < 2)
    const ml = scroller.querySelector('[data-v="moves"]'); if (ml) ml.textContent = movesLine()
    const rail = scroller.querySelector('.rail')
    if (rail) { const x = rail.scrollLeft, tmp = document.createElement('div'); tmp.innerHTML = railHTML(); const nr = tmp.firstElementChild; rail.replaceWith(nr); nr.scrollLeft = x }
    paintHomeStrip(false)
  }
  let cfgT = 0
  function setCfg(next, persist = true) {
    cfg = cleanCfg(next)
    clearTimeout(cfgT)
    if (persist) save({ cfg: { ...cfg, moves: [...cfg.moves] }, pid })
  }
  cleanups.push(() => clearTimeout(cfgT))
  function stepVal(k, dir) {
    const v = cfg[k]
    let step = 1
    if (k !== 'rounds' && k !== 'sets') step = dir > 0 ? (v < 60 ? 5 : v < 180 ? 15 : 30) : (v <= 60 ? 5 : v <= 180 ? 15 : 30)
    const nv = clamp(v + dir * step, LIM[k][0], LIM[k][1])
    if (nv === v) return false
    setCfg({ ...cfg, [k]: nv })
    patchHome()
    return true
  }

  // ───────────────────────── load ─────────────────────────
  async function load() {
    let rows
    try { rows = await ctx.store.list() } catch (e) { showError(e); return }
    workouts.clear(); customs.clear()
    seeded = false
    let lv = null
    for (const r of rows || []) {
      const k = String(r?.key || '')
      if (k === 'meta') { seeded = !!r.value?.seeded; continue }
      if (k === 'live') { lv = cleanLive(r.value); continue }
      if (k.startsWith('w:')) { const w = cleanW(r.value); if (w) workouts.set(w.id, w); continue }
      if (k.startsWith('p:')) {
        const v = r.value
        if (v && v.id && v.name) customs.set(String(v.id), { id: String(v.id), name: String(v.name).slice(0, 24), tag: 'Saved', at: Number(v.at) || 0, cfg: cleanCfg(v.cfg) })
      }
    }
    if (!seeded && !workouts.size) seedExamples()
    if (!seeded) { seeded = true; Promise.resolve().then(() => ctx.store.put('meta', { seeded: true })).catch(() => {}) }
    loaded = true
    renderAll(true)
    if (lv) restoreLive(lv)
  }
  function showError(e) {
    scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtLong.format(Date.now()))}</div><h1>${ic(I.bolt)}HIIT Timer</h1></div></div>
<div class="err"><b>Couldn’t load your workouts</b><p>${esc(e?.message || 'Something went wrong.')}</p><button class="save" data-act="retry">Retry</button></div>`
  }

  // ───────────────────────── the run ─────────────────────────
  let live = null, B = null, view = null, lastIdx = -1, lastSec = -1, doneRec = null, confirmOpen = false, tickT = 0, closeRT = 0, wasPaused = false
  const scheduled = new Set()
  const elapsedS = (now) => (live ? ((live.pausedAt ?? now) - live.at - live.pausedMs) / 1000 : 0)
  const posAt = (now) => clamp(elapsedS(now), 0, B ? B.total : 0)
  const runMoving = () => view === 'run' && !!live && !live.pausedAt && runEl.classList.contains('show') && !reduced

  function start(again) {
    audio()
    const now = Date.now()
    live = { id: uid(), at: now, pausedMs: 0, pausedAt: null, name: again?.name || cfgName(), cfg: cleanCfg(again?.cfg || cfg) }
    B = build(live.cfg)
    putLive()
    lastIdx = 0; lastSec = -1; scheduled.clear()
    view = 'run'; confirmOpen = false
    openRun()
    const s0 = B.segs[0]
    cue(s0.t); say(s0.t === 'work' ? (s0.m || 'Work') : PH[s0.t]); buzz(60)
    wakeOn()
    tick()
  }
  function restoreLive(lv) {
    const now = Date.now()
    if (now - lv.at > 6 * 36e5) { live = null; putLive(); return }
    live = lv; B = build(live.cfg)
    if (!live.pausedAt && elapsedS(now) >= B.total) { finish(true, true); return }
    lastIdx = segAt(B, posAt(now)); lastSec = -1; scheduled.clear()
    view = 'run'; confirmOpen = false
    openRun()
    if (!live.pausedAt) wakeOn()
    tick()
  }
  function openRun() {
    clearTimeout(closeRT)
    if (layer.classList.contains('show')) closeSheet()
    runEl.classList.remove('fin')
    runEl.classList.add('show')
    requestAnimationFrame(() => runEl.classList.add('open'))
    setTimeout(() => runEl.classList.add('open'), 40)
    paintRun()
    startTick()
  }
  function closeRun() {
    runEl.classList.remove('open')
    for (const t of [...fx]) if (t.confetti) { fx.delete(t); try { t.end() } catch {} }
    stopTick()
    clearTimeout(closeRT)
    closeRT = setTimeout(() => { runEl.classList.remove('show', 'fin'); rui.innerHTML = ''; view = null; doneRec = null }, 380)
    renderAll(false)
  }
  cleanups.push(() => { clearTimeout(closeRT); stopTick() })
  function startTick() { stopTick(); if (!ctx.paused && view === 'run' && live && !live.pausedAt) tickT = setInterval(tick, 250); kick() }
  function stopTick() { clearInterval(tickT); tickT = 0 }

  function paintRun() {
    if (view === 'done') { paintDone(); return }
    if (!live || !B) return
    rui.innerHTML = `<div class="rtop"><button class="rbtn" data-act="end">${ic(I.x)}End</button><span class="rname">${esc(live.name)}</span><button class="rbtn" data-act="rsnd" aria-label="Sound">${ic(snd === 'off' ? I.mute : I.speaker)}</button></div>
<button class="rsnd" data-act="unlock" hidden>Tap for sound</button>
<div class="rmid"><div class="rph" data-r="ph"></div><div class="rmv" data-r="mv"></div><div class="rclk" data-r="clk"></div><div class="rfuel"><i data-r="fuel"></i></div><div class="rmeta"><span data-r="rd"></span><span data-r="st"></span></div><div class="rnx" data-r="nx"></div></div>
<div class="rstripw"><canvas class="rstrip"></canvas></div>
<div class="rtimes"><span data-r="el"></span><span data-r="lf"></span></div>
<div class="rctl"><button class="rc" data-act="prev" aria-label="Back">${ic(I.prev)}</button><button class="rc main" data-act="pp" aria-label="Pause" data-r="pp">${ic(live.pausedAt ? I.play : I.pause)}</button><button class="rc" data-act="next" aria-label="Skip">${ic(I.next)}</button></div>
${confirmOpen ? confirmHTML() : ''}`
    drawRun(Date.now(), true)
  }
  function confirmHTML() {
    const pos = posAt(Date.now()), info = progress(pos)
    if (pos >= 30) return `<div class="conf"><b>End this workout?</b><p>${clock(pos)} done · ${plural(info.roundsDone, 'round')} of ${info.roundsTotal}. It still counts.</p><div class="row2"><button class="ghost" data-act="keep">Keep going</button><button class="ghost ac" data-act="endsave">Save it</button></div><button class="ghost dl" style="width:100%;margin-top:8px" data-act="discard">Discard</button></div>`
    return `<div class="conf"><b>End this workout?</b><p>Workouts under 30 seconds aren’t saved.</p><div class="row2"><button class="ghost" data-act="keep">Keep going</button><button class="ghost dl" data-act="discard">End</button></div></div>`
  }
  function progress(pos) {
    let ws = 0, rd = 0
    B.segs.forEach((g, k) => { if (g.t !== 'work') return; const o = clamp(pos - B.cum[k], 0, g.d); ws += o; if (o >= g.d - 0.01) rd++ })
    return { workSecs: Math.round(ws), roundsDone: rd, roundsTotal: live.cfg.rounds * live.cfg.sets }
  }
  function nextLabel(i) {
    const n = B.segs[i + 1]
    if (!n) return 'Last push — finish strong'
    if (n.t === 'work') return `Next · ${n.m || 'Work'} ${sh(n.d)}`
    return `Next · ${PH[n.t]} ${sh(n.d)}`
  }
  function drawRun(now, full) {
    if (!live || !B || view !== 'run') return
    const pos = posAt(now), i = segAt(B, pos), s = B.segs[i]
    const left = B.cum[i + 1] - pos, frac = clamp(left / s.d, 0, 1)
    const fl = FLOOD[s.t], ph = dark ? mix(fl.c, '#000000', 0.08) : fl.c
    runEl.style.setProperty('--ph', ph); runEl.style.setProperty('--ink', fl.ink)
    const q = (k) => rui.querySelector(`[data-r="${k}"]`)
    const fuel = q('fuel')
    if (fuel) fuel.style.transform = `scaleX(${frac.toFixed(4)})`
    {
      const secs = Math.max(0, Math.ceil(left - 0.001))
      const clk = q('clk')
      if (clk) {
        const txt = secs >= 60 ? clock(secs) : String(secs)
        if (clk.textContent !== txt) {
          clk.textContent = txt
          clk.classList.toggle('long', secs >= 60)
          if (secs <= 3 && secs > 0 && !live.pausedAt && !reduced) { clk.classList.remove('hot'); void clk.offsetWidth; clk.classList.add('hot') }
        }
      }
      const set = (k, v) => { const e = q(k); if (e && e.textContent !== v) e.textContent = v }
      set('ph', live.pausedAt ? 'Paused' : PH[s.t])
      set('mv', s.t === 'work' ? s.m : s.t === 'prep' ? (B.segs[1]?.m ? `First up · ${B.segs[1].m}` : '') : '')
      const c = live.cfg
      set('rd', s.t === 'prep' ? '' : `Round ${Math.min((s.r ?? c.rounds - 1) + 1, c.rounds)} of ${c.rounds}`)
      set('st', c.sets > 1 ? `Set ${Math.min((s.s ?? 0) + 1, c.sets)} of ${c.sets}` : '')
      set('nx', nextLabel(i))
      set('el', `${clock(pos)} elapsed`)
      set('lf', `${clock(B.total - pos)} left`)
    }
    drawStrip(rui.querySelector('.rstrip'), B, { mode: 'run', pos, ink: fl.ink })
  }
  function tick(force) {
    if (!live || !B || view !== 'run') return
    const now = Date.now(), pos = posAt(now), i = segAt(B, pos)
    if (!live.pausedAt) {
      if (elapsedS(now) >= B.total) { finish(true); return }
      // phase change seen by the clock (sound for it was scheduled ahead when we could)
      if (i !== lastIdx) {
        const s = B.segs[i], fresh = pos - B.cum[i] < 1.2
        if (fresh) {
          if (!scheduled.has(lastIdx + ':end')) cue(s.t)
          say(s.t === 'work' ? (s.m || 'Work') : s.t === 'set' ? 'Set break' : PH[s.t])
          buzz(s.t === 'work' ? [80, 60, 80] : 120)
        }
        lastIdx = i
      }
      // schedule the 3-2-1 pips and the switch sound precisely on the audio clock
      if (audible() && snd !== 'off') {
        const end = B.cum[i + 1], seg = B.segs[i]
        const evs = []
        if (seg.d >= 6) for (const k of [3, 2, 1]) evs.push([end - k, `${i}:p${k}`, 'pip'])
        evs.push([end, `${i}:end`, B.segs[i + 1] ? B.segs[i + 1].t : 'finish'])
        for (const [te, key, kind] of evs) {
          const dt = te - pos
          if (dt >= -0.05 && dt < 0.4 && !scheduled.has(key)) { scheduled.add(key); cue(kind, Math.max(0, dt)) }
        }
      }
    }
    const un = rui.querySelector('[data-act="unlock"]')
    if (un) un.hidden = snd === 'off' || audible() || !!live.pausedAt
    if (force || reduced || performance.now() - lastFrame > 300) drawRun(now, true)
    kick()
  }
  function setPos(p) {
    if (!live) return
    const ref = live.pausedAt ?? Date.now()
    live.at = ref - live.pausedMs - p * 1000
    cancelPending(); scheduled.clear()
    lastIdx = segAt(B, p)
    putLive()
    const s = B.segs[lastIdx]
    if (!live.pausedAt) { cue(s.t); say(s.t === 'work' ? (s.m || 'Work') : PH[s.t]) }
    drawRun(Date.now(), true)
  }
  function skip(dir) {
    if (!live || !B) return
    const pos = posAt(Date.now()), i = segAt(B, pos)
    if (dir > 0) {
      if (i >= B.segs.length - 1) { finish(true); return }
      setPos(B.cum[i + 1])
    } else {
      if (pos - B.cum[i] > 2 || i === 0) setPos(B.cum[i])
      else setPos(B.cum[i - 1])
    }
  }
  function pauseToggle() {
    if (!live) return
    const now = Date.now()
    if (live.pausedAt) { live.pausedMs += now - live.pausedAt; live.pausedAt = null; audio(); wakeOn(); scheduled.clear() }
    else { live.pausedAt = now; cancelPending(); scheduled.clear(); wakeOff(); try { window.speechSynthesis?.cancel() } catch {} }
    putLive()
    startTick()
    const pp = rui.querySelector('[data-r="pp"]')
    if (pp) { pp.innerHTML = ic(live.pausedAt ? I.play : I.pause); pp.setAttribute('aria-label', live.pausedAt ? 'Resume' : 'Pause') }
    tick(true)
  }
  function finish(complete, away) {
    if (!live || !B) return
    const now = Date.now()
    const pos = complete ? B.total : posAt(now)
    const info = progress(pos)
    const before = weekNums(now).n
    const c = live.cfg
    const rec = cleanW({ id: live.id, at: live.at, name: live.name, secs: pos, work: c.work, rest: c.rest, rounds: c.rounds, sets: c.sets, workSecs: info.workSecs, roundsDone: info.roundsDone, roundsTotal: info.roundsTotal, done: complete })
    live = null; putLive(); wakeOff()
    if (!complete) cancelPending()
    if (!rec) return
    workouts.set(rec.id, rec); sput('w:' + rec.id, rec)
    if (away) { toast(`Your ${rec.name} workout finished while you were away`); renderAll(false); return }
    if (complete) { if (!scheduled.has(lastIdx + ':end')) cue('finish'); say('Workout complete. Great job!'); buzz([100, 80, 100, 80, 200]) }
    doneRec = { rec, n: before + 1, again: { name: rec.name, cfg: c } }
    view = 'done'; confirmOpen = false
    stopTick()
    runEl.classList.add('fin')
    paintRun()
    if (complete) setTimeout(() => { if (view === 'done') confetti(app.clientWidth < 380 ? 120 : 150) }, 220)
  }
  function paintDone() {
    const d = doneRec
    if (!d) return
    const w = d.rec
    const ord = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]) }
    rui.innerHTML = `<div class="dn"><div class="medal${w.done ? '' : ' part'}">${ic(w.done ? I.check : I.bolt)}</div>
<h2>${w.done ? 'Workout done!' : 'Good effort'}</h2><div class="sub">${esc(w.name)} · ${w.done ? `${plural(w.roundsTotal, 'round')}` : `${w.roundsDone} of ${w.roundsTotal} rounds`}</div>
<div class="dg"><div><b>${clock(w.secs)}</b><small>total time</small></div><div><b>${clock(w.workSecs)}</b><small>hard work</small></div><div><b>${w.roundsDone}</b><small>rounds</small></div></div>
<div class="wkn">${ic(I.bolt)}Your ${ord(d.n)} workout in 7 days</div>
<div class="row2"><button class="ghost" data-act="again">${ic(I.redo)} Again</button><button class="cta" data-act="done">Done</button></div></div>`
  }

  // ───────────────────────── sheet (sound / moves / save preset / preset / history) ─────────────────────────
  let mode = null, sid = null, draft = null, closeT = 0
  function openSheet(m, arg) {
    mode = m; sid = arg || null; draft = null
    if (m === 'moves') draft = { text: cfg.moves.join('\n') }
    if (m === 'save') draft = { name: '' }
    if (m === 'preset') { const p = customs.get(arg); if (!p) return; draft = { name: p.name } }
    if (m === 'hist' && !workouts.has(arg)) return
    paintSheet()
    clearTimeout(closeT)
    layer.classList.add('show')
    panel.style.transform = ''
    requestAnimationFrame(() => layer.classList.add('open'))
    setTimeout(() => layer.classList.add('open'), 40)
  }
  function closeSheet() {
    layer.classList.remove('open')
    panel.style.transform = ''
    try { document.activeElement?.blur?.() } catch {}
    clearTimeout(closeT)
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = ''; mode = null; draft = null }, 340)
  }
  cleanups.push(() => clearTimeout(closeT))
  const xbtn = `<button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button>`
  function paintSheet() {
    if (mode === 'sound') {
      sbody.innerHTML = `<div class="shd"><b>Sound</b>${xbtn}</div><p class="sdesc">Pips count down the last 3 seconds of each interval. Tap an option to hear it.</p>
${SOUNDS.map((s) => `<button class="orow${snd === s.k ? ' on' : ''}" data-snd="${s.k}"><span class="om"><b>${s.n}</b><span>${esc(s.d)}</span></span><span class="ck">${ic(I.check)}</span></button>`).join('')}
<p class="sdesc" style="margin-top:12px">Keep your phone’s ringer on — silent mode can mute web sounds on iPhone.</p>`
      return
    }
    if (mode === 'moves') {
      sbody.innerHTML = `<div class="shd"><b>Moves</b>${xbtn}</div><p class="sdesc">One per line. Each work interval takes the next move, then the list repeats.</p>
<textarea class="inp" data-in="moves" placeholder="Burpees&#10;Jump squats&#10;Push-ups" maxlength="400" enterkeyhint="enter">${esc(draft.text)}</textarea>
<span class="lbl">Quick add</span><div class="grid">${MOVE_IDEAS.map((m) => `<button class="chip" data-addmv="${esc(m)}">${esc(m)}</button>`).join('')}</div>
<button class="save" data-s="save-moves">Save moves</button>${cfg.moves.length ? `<button class="del" data-s="clear-moves">${ic(I.trash)}Remove all moves</button>` : ''}`
      return
    }
    if (mode === 'save' || mode === 'preset') {
      const isNew = mode === 'save'
      const s = sums(cfg)
      sbody.innerHTML = `<div class="shd"><b>${isNew ? 'Save as preset' : 'Saved preset'}</b>${xbtn}</div>
<div class="shero"><small>${isNew ? 'Current setup' : 'Your preset'}</small><b>${clock(isNew ? s.total : sums(customs.get(sid).cfg).total)}</b><span>${esc(shapeOf(isNew ? cfg : customs.get(sid).cfg))}</span></div>
<span class="lbl">Name</span><input class="inp" data-in="name" type="text" maxlength="24" placeholder="e.g. Leg day finisher" value="${esc(draft.name)}" enterkeyhint="done" autocomplete="off">
<button class="save" data-s="${isNew ? 'save-preset' : 'rename'}"${draft.name.trim() ? '' : ' disabled'}>${isNew ? 'Save preset' : 'Save name'}</button>
${isNew ? '' : `<button class="ghost" style="width:100%;margin-top:10px" data-s="update">${ic(I.redo)} Update with current setup</button><button class="del" data-s="del-preset">${ic(I.trash)}Delete preset</button>`}`
      return
    }
    if (mode === 'hist') {
      const w = workouts.get(sid)
      if (!w) { closeSheet(); return }
      const now = Date.now()
      sbody.innerHTML = `<div class="shd"><b>${esc(w.name)}</b>${xbtn}</div>
<div class="shero"><small>${esc(dayWord(w.at, now))}, ${esc(fmtTime.format(w.at))}${w.sample ? ' · example' : ''}</small><b>${clock(w.secs)}</b><span>${w.done ? 'Completed' : 'Ended early'} · ${w.roundsDone} of ${w.roundsTotal} rounds · ${clock(w.workSecs)} of work</span></div>
<button class="save" data-s="redo">Load this setup</button>
<button class="del" data-s="del-w">${ic(I.trash)}Delete workout</button>`
    }
  }
  const shapeOf = (c) => `${sh(c.work)} work · ${c.rest ? sh(c.rest) + ' rest' : 'no rest'} · ${c.rounds} rounds${c.sets > 1 ? ` × ${c.sets} sets` : ''}`
  sbody.addEventListener('input', (e) => {
    const t = e.target
    if (t.dataset?.in === 'name' && draft) { draft.name = t.value; const b = sbody.querySelector('.save'); if (b) b.disabled = !t.value.trim() }
    if (t.dataset?.in === 'moves' && draft) draft.text = t.value
  })
  sbody.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.dataset?.in === 'name') { e.preventDefault(); sbody.querySelector('.save')?.click() }
  })
  sbody.addEventListener('click', (e) => {
    const b = e.target.closest('button')
    if (!b) return
    const s = b.dataset.s
    if (s === 'close') { closeSheet(); return }
    if (b.dataset.snd) {
      snd = b.dataset.snd; save({ snd }); paintSheet(); renderAll(false)
      if (snd !== 'off') { audio(); cue('test'); if (snd === 'voice') setTimeout(() => say('Work'), 1100) }
      return
    }
    if (b.dataset.addmv) {
      const ta = sbody.querySelector('[data-in="moves"]')
      const lines = draft.text.split('\n').map((x) => x.trim()).filter(Boolean)
      if (lines.length < 12) lines.push(b.dataset.addmv)
      draft.text = lines.join('\n')
      if (ta) { ta.value = draft.text; ta.scrollTop = ta.scrollHeight }
      return
    }
    if (s === 'save-moves' || s === 'clear-moves') {
      const moves = s === 'clear-moves' ? [] : draft.text.split('\n').map((x) => x.trim()).filter(Boolean)
      setCfg({ ...cfg, moves }); closeSheet(); renderAll(false)
      toast(moves.length ? `${plural(Math.min(12, moves.length), 'move')} set` : 'Moves removed')
      return
    }
    if (s === 'save-preset') {
      const name = draft.name.trim().slice(0, 24)
      if (!name) return
      const p = { id: 'u' + uid(), name, tag: 'Saved', at: Date.now(), cfg: cleanCfg(cfg) }
      customs.set(p.id, p); pid = p.id
      sput('p:' + p.id, { id: p.id, name: p.name, at: p.at, cfg: p.cfg }); save({ pid, cfg })
      closeSheet(); renderAll(false); toast(`Saved “${name}”`)
      const rail = scroller.querySelector('.rail'); if (rail) rail.scrollLeft = rail.scrollWidth
      return
    }
    if (s === 'rename' || s === 'update') {
      const p = customs.get(sid)
      if (!p) return
      const np = { ...p, name: s === 'rename' ? (draft.name.trim().slice(0, 24) || p.name) : p.name, cfg: s === 'update' ? cleanCfg(cfg) : p.cfg }
      customs.set(np.id, np); sput('p:' + np.id, { id: np.id, name: np.name, at: np.at, cfg: np.cfg })
      if (s === 'update') pid = np.id
      save({ pid, cfg }); closeSheet(); renderAll(false); toast(s === 'update' ? `Updated “${np.name}”` : 'Renamed')
      return
    }
    if (s === 'del-preset') {
      const p = customs.get(sid)
      if (!p) return
      customs.delete(p.id); sdel('p:' + p.id)
      closeSheet(); renderAll(false)
      toast(`Deleted “${p.name}”`, () => { customs.set(p.id, p); sput('p:' + p.id, { id: p.id, name: p.name, at: p.at, cfg: p.cfg }); renderAll(false) })
      return
    }
    if (s === 'redo') {
      const w = workouts.get(sid)
      if (!w) return
      const match = allPresets().find((p) => p.name === w.name)
      if (match) { pid = match.id; setCfg(match.cfg) } else setCfg({ ...cfg, work: w.work, rest: w.rest, rounds: w.rounds, sets: w.sets })
      save({ pid, cfg }); closeSheet(); renderAll(false); scroller.scrollTo?.({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
      return
    }
    if (s === 'del-w') {
      const w = workouts.get(sid)
      if (!w) return
      workouts.delete(w.id); sdel('w:' + w.id); closeSheet(); renderAll(false)
      toast(`Deleted · ${w.name}`, () => { workouts.set(w.id, w); sput('w:' + w.id, w); renderAll(false) })
    }
  })
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  // swipe down to dismiss — from the grab bar, or from the sheet body when scrolled to top
  {
    let y0 = 0, dy = 0, dragging = false, t0 = 0
    const startD = (e) => {
      if (e.target.closest('textarea')) return
      if (!e.target.closest('.grab') && sbody.scrollTop > 0) return
      y0 = e.touches[0].clientY; dy = 0; dragging = true; t0 = Date.now()
    }
    const move = (e) => {
      if (!dragging) return
      dy = e.touches[0].clientY - y0
      if (dy <= 0) { panel.style.transform = ''; panel.classList.remove('drag'); return }
      panel.classList.add('drag')
      panel.style.transform = `translateY(${dy}px)`
      if (e.cancelable) e.preventDefault()
    }
    const end = () => {
      if (!dragging) return
      dragging = false
      panel.classList.remove('drag')
      const v = dy / Math.max(1, Date.now() - t0)
      if (dy > 120 || (dy > 40 && v > 0.6)) closeSheet()
      else panel.style.transform = ''
    }
    panel.addEventListener('touchstart', startD, { passive: true })
    panel.addEventListener('touchmove', move, { passive: false })
    panel.addEventListener('touchend', end)
    panel.addEventListener('touchcancel', end)
    grab.addEventListener('click', closeSheet)
  }

  // ───────────────────────── steppers: tap, or hold to repeat ─────────────────────────
  let holdT = 0, held = false
  const stopHold = () => { clearTimeout(holdT); holdT = 0 }
  cleanups.push(stopHold)
  scroller.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('[data-step]')
    if (!b || b.disabled) return
    held = false
    stopHold()
    const k = b.dataset.step, dir = +b.dataset.dir
    let n = 0
    const rep = () => {
      held = true
      if (!stepVal(k, dir)) { stopHold(); return }
      n++
      holdT = setTimeout(rep, n < 4 ? 260 : 160)
    }
    holdT = setTimeout(rep, 450)
  })
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) scroller.addEventListener(ev, stopHold)
  scroller.addEventListener('scroll', stopHold, { passive: true })

  // ───────────────────────── home + run clicks ─────────────────────────
  app.addEventListener('click', (e) => {
    if (e.target.closest('.panel')) return
    if (e.target.closest('.run') && actx?.state !== 'running' && snd !== 'off') audio()
    const b = e.target.closest('button')
    if (!b) return
    const act = b.dataset.act
    if (b.dataset.step) {
      if (held) { held = false; return }
      stopHold(); stepVal(b.dataset.step, +b.dataset.dir); return
    }
    if (act === 'retry') { scroller.innerHTML = ''; load().catch(showError); return }
    if (act === 'start') { start(); return }
    if (b.dataset.pre) {
      const p = presetOf(b.dataset.pre)
      if (!p) return
      if (customs.has(p.id) && pid === p.id && !isCustom()) { openSheet('preset', p.id); return }
      pid = p.id; setCfg(p.cfg); save({ pid, cfg }); patchHome(); return
    }
    if (act === 'save-preset') { openSheet('save'); return }
    if (act === 'moves') { openSheet('moves'); return }
    if (act === 'sound') { openSheet('sound'); return }
    if (b.dataset.w) { openSheet('hist', b.dataset.w); return }
    if (act === 'all') { showAll = !showAll; save({ all: showAll }); renderAll(false); return }
    if (act === 'clear-ex') {
      const ex = [...workouts.values()].filter((w) => w.sample)
      for (const w of ex) { workouts.delete(w.id); sdel('w:' + w.id) }
      renderAll(false)
      toast(`Cleared ${ex.length} examples`, () => { for (const w of ex) { workouts.set(w.id, w); sput('w:' + w.id, w) } renderAll(false) })
      return
    }
    if (act === 'try-ex') { seedExamples(); renderAll(false); return }
    // run screen
    if (act === 'unlock') { audio(); tick(true); return }
    if (act === 'rsnd') {
      if (snd !== 'off') lastSnd = snd
      snd = snd === 'off' ? lastSnd : 'off'; save({ snd })
      if (snd === 'off') { cancelPending(); try { window.speechSynthesis?.cancel() } catch {} } else { audio(); cue('pip') }
      b.innerHTML = ic(snd === 'off' ? I.mute : I.speaker)
      toast(snd === 'off' ? 'Sound off' : 'Sound on'); tick(true); return
    }
    if (act === 'pp') { pauseToggle(); return }
    if (act === 'next') { skip(1); return }
    if (act === 'prev') { skip(-1); return }
    if (act === 'end' && live) { wasPaused = !!live.pausedAt; if (!live.pausedAt) pauseToggle(); confirmOpen = true; paintRun(); return }
    if (act === 'keep') { confirmOpen = false; paintRun(); if (live?.pausedAt && !wasPaused) pauseToggle(); return }
    if (act === 'endsave') { finish(false); return }
    if (act === 'discard') { live = null; putLive(); cancelPending(); wakeOff(); view = null; closeRun(); return }
    if (act === 'again') { const a = doneRec?.again; closeRun(); if (a) setTimeout(() => start(a), 60); return }
    if (act === 'done') { closeRun(); return }
  })

  // ───────────────────────── host lifecycle ─────────────────────────
  const offPause = ctx.onPause?.(() => {
    stopTick(); stopLoop(); wakeOff(); cancelPending(); scheduled.clear()
    try { if (actx && actx.state === 'running') actx.suspend() } catch {}
  })
  const offResume = ctx.onResume?.(() => {
    if (live && view === 'run') {
      try { if (!live.pausedAt) actx?.resume() } catch {}
      const now = Date.now()
      // the clock kept running while away; no catch-up beeps, just land on the right interval
      if (!live.pausedAt && elapsedS(now) >= B.total) { finish(true); return }
      lastIdx = segAt(B, posAt(now))
      if (!live.pausedAt) wakeOn()
      startTick(); drawRun(now, true)
    } else if (loaded && !view) renderAll(false)
    kick()
  })
  cleanups.push(() => { try { offPause?.() } catch {} try { offResume?.() } catch {} })
  const offTheme = ctx.onThemeChange?.(() => {
    applyVars()
    if (loaded) renderAll(false)
    if (view === 'run') drawRun(Date.now(), true)
  })
  cleanups.push(() => { try { offTheme?.() } catch {} })
  try {
    let lastW = app.clientWidth
    const ro = new ResizeObserver(() => {
      const was = app.classList.contains('compact'); sizeCheck()
      if (loaded && was !== app.classList.contains('compact')) renderAll(false)
      else if (loaded && Math.abs(app.clientWidth - lastW) > 4) paintHomeStrip(false)
      if (view === 'run') drawRun(Date.now(), true)
      lastW = app.clientWidth
    })
    ro.observe(app); cleanups.push(() => ro.disconnect())
  } catch {}

  // ───────────────────────── go ─────────────────────────
  await load()
}
