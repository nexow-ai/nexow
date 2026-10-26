// nexow:mobile-ready
// Gym Log — log sets in two taps, see the bar loaded with real plates, and catch every PR.
// Today: start from a split (Push / Pull / Legs / Full body), add sets with a weight + reps
// sheet that draws the barbell (or dumbbell / weight stack) as you dial, shows the estimated
// one-rep max live and flags "PR pace" before you even save. A rest timer starts after each set.
// Records: Big 3 total, recent PRs, every lift with its e1RM sparkline and a detail chart.
// History: 12-week volume bars and a month-grouped list of workouts.
//
// PRs: e1RM (Epley: weight × (1 + reps ÷ 30), sets of 1–12 reps) beating every earlier set of
//   that lift, or the heaviest weight ever lifted on it; bodyweight lifts with no added load
//   count most reps. A lift's very first set is a baseline, not a PR.
// STORAGE (ctx.store — one key per workout, so two devices never clobber each other)
//   session:<id> -> { id, d: 'YYYY-MM-DD', t: title, start: ms, end: ms|null,
//                     ex: [{ x: exercise id, s: [{ w: weight, u: 'lb'|'kg', r: reps, at: ms }] }],
//                     at: ms of the last edit, sample?: true on example workouts }
//   ex:<id>      -> { id, name, m: muscle, k: 'barbell'|'dumbbell'|'machine'|'body' } custom lifts
//   settings     -> { unit: 'lb' | 'kg' }
//   meta         -> { seeded: true }   examples are only ever added once
// ctx.state keeps UI prefs only: tab, restEnd (target timestamp of the rest timer).
// Nothing touches the network: every number is computed on the device.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('glw')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  let alive = true
  ctx.onCleanup(() => { alive = false; cleanups.forEach((f) => { try { f() } catch {} }) })

  // ───────────────────────── palette ─────────────────────────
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
  let dark = false
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    // Signature: chalk & iron. Graphite "iron" panels with an electric chalk-lime.
    const lime = '#c6f432'
    const bg = dark ? mix(bg0, '#0d0f0b', 0.6) : mix(bg0, '#eceee6', 0.85)
    const sf = dark ? mix(bg, '#ffffff', 0.05) : '#ffffff'
    const v = {
      '--bg': bg,
      '--sf': sf,
      '--sf2': dark ? mix(bg, '#ffffff', 0.095) : mix('#ffffff', '#5b6150', 0.075),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.47),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#2a3020', 0.1),
      '--lime': lime,
      '--ink': '#162000',
      '--act': dark ? lime : '#4b7400',
      '--iron': dark ? mix(bg, '#ffffff', 0.075) : '#17191c',
      '--well': dark ? mix(bg, '#000000', 0.35) : '#17191c',
      '--pill': dark ? mix(bg, '#ffffff', 0.19) : '#17191c',
      '--iron2': dark ? mix(bg, '#ffffff', 0.13) : '#25282d',
      '--irontx': '#f3f5ee',
      '--ironmu': '#9aa092',
      '--soft': dark ? mix(bg, lime, 0.14) : mix('#ffffff', lime, 0.3),
      '--warn': dark ? '#ff8a6b' : '#d4472a',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(20,24,10,.05), 0 8px 24px rgba(20,24,10,.07)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.1)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.62)' : 'rgba(12,14,8,.36)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const LB = 2.20462262
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y || 2000, (m || 1) - 1, d || 1) }
  const validKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k || ''))
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayKey = () => keyOf(new Date())
  const dayDiff = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 864e5)
  const weekOf = (k) => { const d = parseKey(k); return keyOf(addDays(d, -((d.getDay() + 6) % 7))) }
  const fmtLong = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'short', day: 'numeric' })
  const fmtMed = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtMonD = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const fmtMonth = new Intl.DateTimeFormat(LOC, { month: 'long', year: 'numeric' })
  const fmtWd1 = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const fmtWd = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const nf0 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 0 })
  const nf1 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 1 })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const uid = () => { try { return crypto.randomUUID().slice(0, 12) } catch { return Math.random().toString(36).slice(2, 14) } }
  let unit = 'lb'
  const toKg = (w, u) => (u === 'kg' ? w : w / LB)
  const fromKg = (kg) => (unit === 'kg' ? kg : kg * LB)
  const roundW = (v) => Math.round(v * 2) / 2
  const fmtW = (kg) => nf1.format(roundW(fromKg(kg)))
  const fmtE = (kg) => nf0.format(fromKg(kg))
  const setW = (s) => (s.u === unit ? s.w : roundW(fromKg(toKg(s.w, s.u))))
  const fmtVol = (kg) => { const v = fromKg(kg); return v >= 100000 ? nf1.format(v / 1000) + 'k' : nf0.format(v) }
  const e1rm = (kg, r) => (r >= 1 && r <= 12 && kg > 0 ? (r === 1 ? kg : kg * (1 + r / 30)) : null)
  const ago = (k) => { const n = dayDiff(k, todayKey()); return n <= 0 ? 'today' : n === 1 ? 'yesterday' : n < 14 ? `${n} days ago` : fmtMonD.format(parseKey(k)) }
  const dayLabel = (k) => { const n = dayDiff(k, todayKey()); return n === 0 ? 'Today' : n === 1 ? 'Yesterday' : fmtMed.format(parseKey(k)) }
  const fmtMins = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); return m >= 60 ? `${Math.floor(m / 60)} h ${pad(m % 60)}` : `${m} min` }
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    bar: '<path d="M2.5 12h19M5.5 7.5v9M8.5 5.5v13M15.5 5.5v13M18.5 7.5v9"/>',
    trophy: '<path d="M7.5 4.5h9v4a4.5 4.5 0 0 1-9 0zM7.5 6.5H4.5a3 3 0 0 0 3 4M16.5 6.5h3a3 3 0 0 1-3 4M12 13v3.5M8.5 20h7M9.5 16.5h5V20h-5z"/>',
    timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 1.8M9.5 2.5h5M19 6.5l1.5-1.5"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    chev: '<path d="M9 6l6 6-6 6"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/>',
    bolt: '<path d="M13 3L5 13.5h6L10 21l8-10.5h-6z"/>',
    redo: '<path d="M4 12a8 8 0 1 0 2.3-5.7M4 4.5v4h4"/>'
  }
  const MUSCLE = { chest: ['Chest', '#ff6b5a'], back: ['Back', '#4aa8ff'], legs: ['Legs', '#a98bff'], shoulders: ['Shoulders', '#ffb020'], arms: ['Arms', '#22c7b0'], core: ['Core', '#f472b6'] }
  const KIND = { barbell: 'Barbell', dumbbell: 'Dumbbell', machine: 'Machine', body: 'Bodyweight' }
  const LIB = [
    ['bench', 'Bench press', 'chest', 'barbell'], ['incline-db', 'Incline dumbbell press', 'chest', 'dumbbell'], ['dips', 'Dips', 'chest', 'body'], ['fly', 'Cable fly', 'chest', 'machine'],
    ['squat', 'Back squat', 'legs', 'barbell'], ['front-squat', 'Front squat', 'legs', 'barbell'], ['rdl', 'Romanian deadlift', 'legs', 'barbell'], ['leg-press', 'Leg press', 'legs', 'machine'],
    ['lunge', 'Walking lunge', 'legs', 'dumbbell'], ['leg-curl', 'Leg curl', 'legs', 'machine'], ['calf', 'Calf raise', 'legs', 'machine'], ['hip-thrust', 'Hip thrust', 'legs', 'barbell'],
    ['deadlift', 'Deadlift', 'back', 'barbell'], ['row', 'Barbell row', 'back', 'barbell'], ['pullup', 'Pull-up', 'back', 'body'], ['pulldown', 'Lat pulldown', 'back', 'machine'], ['cable-row', 'Seated cable row', 'back', 'machine'],
    ['ohp', 'Overhead press', 'shoulders', 'barbell'], ['db-press', 'Dumbbell shoulder press', 'shoulders', 'dumbbell'], ['lateral', 'Lateral raise', 'shoulders', 'dumbbell'], ['face-pull', 'Face pull', 'shoulders', 'machine'],
    ['curl', 'Biceps curl', 'arms', 'dumbbell'], ['hammer', 'Hammer curl', 'arms', 'dumbbell'], ['pushdown', 'Triceps pushdown', 'arms', 'machine'], ['skull', 'Skull crusher', 'arms', 'barbell'],
    ['leg-raise', 'Hanging leg raise', 'core', 'body'], ['crunch', 'Cable crunch', 'core', 'machine']
  ].map(([id, name, m, k]) => ({ id, name, m, k }))
  const TPL = [
    { id: 'push', t: 'Push', ex: ['bench', 'ohp', 'incline-db', 'pushdown', 'lateral'] },
    { id: 'pull', t: 'Pull', ex: ['deadlift', 'row', 'pullup', 'pulldown', 'curl'] },
    { id: 'legs', t: 'Legs', ex: ['squat', 'rdl', 'leg-press', 'calf'] },
    { id: 'full', t: 'Full body', ex: ['squat', 'bench', 'row', 'ohp'] }
  ]
  const PLATES = {
    lb: { bar: 45, step: 5, p: [[45, '#2f6fde', 86], [35, '#f2c230', 76], [25, '#2fa84f', 64], [10, '#eef0ea', 48], [5, '#e5383b', 38], [2.5, '#7c828c', 30]] },
    kg: { bar: 20, step: 2.5, p: [[25, '#e5383b', 86], [20, '#2f6fde', 86], [15, '#f2c230', 76], [10, '#2fa84f', 64], [5, '#eef0ea', 48], [2.5, '#2b2d31', 38], [1.25, '#9aa0a8', 30]] }
  }

  // ───────────────────────── data ─────────────────────────
  const sessions = new Map()
  const customEx = new Map()
  let meta = null
  let tab = ['today', 'records', 'history'].includes(ctx.state?.tab) ? ctx.state.tab : 'today'
  let restEnd = Number(ctx.state?.restEnd) || 0
  let selWeek = -1
  let D = null
  const exById = (x) => customEx.get(x) || LIB.find((e) => e.id === x) || { id: x, name: x, m: 'core', k: 'machine' }
  const allEx = () => [...LIB, ...customEx.values()]
  const validSession = (s) => s && typeof s === 'object' && typeof s.id === 'string' && validKey(s.d) && Array.isArray(s.ex)
  const cleanSession = (s) => ({ ...s, t: String(s.t || 'Workout').slice(0, 40), ex: s.ex.filter((e) => e && typeof e.x === 'string').map((e) => ({ x: e.x, s: (Array.isArray(e.s) ? e.s : []).filter((z) => z && isFinite(z.w) && isFinite(z.r) && z.r > 0).map((z) => ({ w: +z.w, u: z.u === 'kg' ? 'kg' : 'lb', r: Math.round(+z.r), at: +z.at || 0 })) })) })

  function derive() {
    const list = [...sessions.values()].sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : (a.start || 0) - (b.start || 0)))
    const ex = new Map(), pr = new Map(), prev = new Map(), prs = []
    for (const s of list) {
      s._vol = 0; s._sets = 0; s._prs = 0
      s.ex.forEach((e, xi) => {
        const k = exById(e.x).k
        let st = ex.get(e.x)
        if (!st) ex.set(e.x, (st = { x: e.x, n: 0, best: 0, bestSet: null, heavy: 0, heavySet: null, reps: 0, series: [], last: null, sessions: 0 }))
        prev.set(s.id + '|' + e.x, st.last)
        let top = 0, topSet = null
        e.s.forEach((z, si) => {
          const kg = toKg(z.w, z.u), body = k === 'body', e1 = body ? null : e1rm(kg, z.r)
          let flag = null
          if (body) { if (st.n && kg > 0 && kg > st.heavy + 0.05) flag = 'heavy'; else if (st.n && z.r > st.reps && kg >= 0) flag = 'reps' }
          else if (st.n && e1 != null && e1 > st.best + 0.05) flag = 'e1'
          else if (st.n && kg > st.heavy + 0.05) flag = 'heavy'
          if (flag) { pr.set(`${s.id}|${xi}|${si}`, flag); s._prs++; prs.push({ sid: s.id, d: s.d, x: e.x, z, flag, e1, kg }) }
          st.n++
          if (z.r > st.reps) st.reps = z.r
          if (e1 != null && e1 > st.best) { st.best = e1; st.bestSet = { ...z, d: s.d } }
          if (kg > st.heavy) { st.heavy = kg; st.heavySet = { ...z, d: s.d } }
          const score = body ? z.r : e1 ?? kg
          if (score > top) { top = score; topSet = z }
          if (kg > 0) s._vol += kg * z.r
          s._sets++
        })
        if (e.s.length) { st.series.push({ d: s.d, sid: s.id, v: top, z: topSet }); st.last = { d: s.d, sid: s.id, s: e.s }; st.sessions++ }
      })
    }
    // 12 training weeks (Monday start) ending this week
    const wk0 = weekOf(todayKey()), weeks = []
    for (let i = 11; i >= 0; i--) { const k = keyOf(addDays(parseKey(wk0), -7 * i)); weeks.push({ k, vol: 0, n: 0, sets: 0 }) }
    const wi = new Map(weeks.map((w, i) => [w.k, i]))
    for (const s of list) { const i = wi.get(weekOf(s.d)); if (i == null || !s._sets) continue; weeks[i].vol += s._vol; weeks[i].n++; weeks[i].sets += s._sets }
    const today = todayKey()
    const active = list.filter((s) => s.d === today && !s.end).pop() || null
    D = { list, ex, pr, prev, prs: prs.reverse(), weeks, active, hasSample: list.some((s) => s.sample) }
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'gl-app'
  app.innerHTML = `
<style>
#root.glw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.glw>#gl-app{overflow:hidden!important;min-height:0}
#gl-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#gl-app *{box-sizing:border-box}
#root #gl-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s,background .2s,color .2s}
#root #gl-app svg{max-height:none!important;max-width:none!important}
#root #gl-app canvas{max-height:none!important;max-width:none!important}
#root #gl-app :is(h1,h2,h3,p,label,li){overflow-wrap:normal}
#root #gl-app button:active{transform:scale(.96)}
#gl-app .ic{width:20px;height:20px;flex:none}
#gl-app .top{flex:none;padding:12px 16px 0}
#gl-app .hd{display:flex;align-items:center;gap:10px}
#gl-app .hd .t{flex:1;min-width:0}
#gl-app .eyebrow{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu);white-space:nowrap;overflow:hidden}
#gl-app .eyebrow .ic{width:17px;height:17px;color:var(--act)}
#gl-app h1{margin:1px 0 0;font-size:clamp(25px,7.6vw,30px);line-height:1.06;font-weight:850;letter-spacing:-.035em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .seg{display:flex;padding:3px;border-radius:13px;background:var(--sf2);flex:none}
#root #gl-app .seg button{height:32px;min-width:40px;padding:0 10px;border-radius:10px;font-size:13.5px;font-weight:750;color:var(--mu)}
#root #gl-app .seg button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 4px rgba(10,14,4,.14)}
#gl-app .tabs{position:relative;display:grid;grid-template-columns:repeat(3,1fr);margin-top:12px;padding:4px;border-radius:16px;background:var(--sf2)}
#gl-app .tabs .pill{position:absolute;top:4px;bottom:4px;left:4px;width:calc((100% - 8px)/3);border-radius:12px;background:var(--pill);transition:transform .32s cubic-bezier(.3,.9,.25,1)}
#root #gl-app .tabs button{position:relative;height:38px;border-radius:12px;font-size:14.5px;font-weight:780;color:var(--mu);z-index:1}
#root #gl-app .tabs button.on{color:var(--irontx)}
#root #gl-app .tabs button:active{transform:none}
#gl-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:4px 16px max(24px,env(safe-area-inset-bottom))}
#gl-app .scroll.rest{padding-bottom:max(96px,calc(72px + env(safe-area-inset-bottom)))}
#gl-app .anim>*{animation:gl-in .45s both}
#gl-app .anim>*:nth-child(2){animation-delay:.05s}#gl-app .anim>*:nth-child(3){animation-delay:.1s}#gl-app .anim>*:nth-child(4){animation-delay:.15s}#gl-app .anim>*:nth-child(5){animation-delay:.2s}#gl-app .anim>*:nth-child(n+6){animation-delay:.25s}
/* banner */
#gl-app .banner{display:flex;align-items:center;gap:10px;margin-top:12px;padding:9px 9px 9px 14px;border-radius:18px;background:var(--soft);font-size:13.5px;font-weight:620;color:var(--tx)}
#gl-app .banner span{flex:1;min-width:0;line-height:1.3;white-space:normal}
#root #gl-app .ghost{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--act);font-weight:780;font-size:13.5px;flex:none;box-shadow:var(--shadow)}
/* iron hero */
#gl-app .iron{position:relative;margin-top:12px;padding:16px 16px 14px;border-radius:26px;background:var(--iron);color:var(--irontx);border:var(--border);overflow:hidden;overflow:clip;box-shadow:${'0 10px 30px rgba(10,14,4,.18)'}}
#gl-app .iron::before{content:"";position:absolute;inset:0;background:repeating-linear-gradient(115deg,transparent 0 14px,rgba(255,255,255,.022) 14px 15px);pointer-events:none}
#gl-app .iron::after{content:"";position:absolute;right:-70px;top:-90px;width:230px;height:230px;border-radius:50%;background:radial-gradient(closest-side,rgba(198,244,50,.2),transparent);pointer-events:none}
#gl-app .iron>*{position:relative;z-index:1}
#gl-app .ih{display:flex;align-items:center;gap:8px}
#gl-app .ih .k{flex:1;min-width:0;font-size:12px;font-weight:850;letter-spacing:.1em;text-transform:uppercase;color:var(--ironmu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .ih .k b{color:var(--lime)}
#gl-app .live{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:13px;background:rgba(198,244,50,.14);color:var(--lime);font-size:12.5px;font-weight:800;white-space:nowrap}
#gl-app .live i{width:7px;height:7px;border-radius:50%;background:var(--lime);animation:gl-pulse 1.6s infinite}
#gl-app .ititle{margin:6px 0 0;font-size:30px;font-weight:880;letter-spacing:-.04em;line-height:1.05;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .isub{margin-top:3px;font-size:13.5px;font-weight:600;color:var(--ironmu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .stats{display:grid;grid-template-columns:1.35fr 1fr 1fr;gap:8px;margin-top:14px}
#gl-app .stats div{padding:10px 10px 9px;border-radius:16px;background:var(--iron2);min-width:0}
#gl-app .stats small{display:block;font-size:10.5px;font-weight:850;letter-spacing:.08em;text-transform:uppercase;color:var(--ironmu);white-space:nowrap}
#gl-app .stats b{display:block;margin-top:2px;font-size:21px;font-weight:850;letter-spacing:-.03em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .stats b em{font-style:normal;font-size:12px;font-weight:750;color:var(--ironmu);margin-left:2px;letter-spacing:0}
#gl-app .stats b.lm{color:var(--lime)}
#gl-app .iact{display:flex;gap:8px;margin-top:12px}
#root #gl-app .lime{flex:1;height:46px;border-radius:15px;background:var(--lime);color:var(--ink);font-weight:850;font-size:15.5px;display:flex;align-items:center;justify-content:center;gap:7px}
#root #gl-app .lime .ic{width:19px;height:19px}
#root #gl-app .dim{height:46px;padding:0 16px;border-radius:15px;background:var(--iron2);color:var(--irontx);font-weight:750;font-size:14.5px}
#gl-app .week{display:grid;grid-template-columns:repeat(7,1fr);gap:6px;margin-top:14px}
#gl-app .week div{display:flex;flex-direction:column;align-items:center;gap:5px;font-size:11px;font-weight:800;color:var(--ironmu)}
#gl-app .week i{display:grid;place-items:center;width:100%;max-width:38px;aspect-ratio:1;border-radius:12px;background:var(--iron2);color:var(--ink);font-style:normal}
#gl-app .week i.on{background:var(--lime);box-shadow:0 0 0 0 rgba(198,244,50,.4)}
#gl-app .week i.td{box-shadow:inset 0 0 0 2px var(--lime)}
#gl-app .week i .ic{width:16px;height:16px}
#gl-app .week div.td{color:var(--lime)}
/* section */
#gl-app .sec{display:flex;align-items:baseline;gap:8px;margin:22px 4px 9px}
#gl-app .sec h3{flex:1;margin:0;font-size:19px;font-weight:850;letter-spacing:-.02em;white-space:nowrap}
#gl-app .sec small{font-size:13px;color:var(--mu);font-weight:620;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* templates */
#gl-app .tpls{display:grid;grid-template-columns:1fr 1fr;gap:10px}
#root #gl-app .tpl{position:relative;display:block;text-align:left;padding:13px 13px 12px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);min-width:0;overflow:hidden;overflow:clip;white-space:normal;min-height:118px}
#gl-app .tpl b{display:block;font-size:19px;font-weight:850;letter-spacing:-.025em}
#gl-app .tpl .dots{display:flex;gap:4px;margin-top:7px}
#gl-app .tpl .dots i{width:8px;height:8px;border-radius:50%}
#gl-app .tpl p{margin:7px 0 0;font-size:12.5px;line-height:1.3;color:var(--mu);font-weight:560;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#gl-app .tpl .when{display:block;margin-top:7px;font-size:11.5px;font-weight:800;color:var(--act);letter-spacing:.02em}
#gl-app .tpl .go{position:absolute;top:11px;right:11px;width:30px;height:30px;border-radius:10px;background:var(--sf2);display:grid;place-items:center;color:var(--tx)}
#gl-app .tpl .go .ic{width:16px;height:16px}
#root #gl-app .wide{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:50px;margin-top:10px;border-radius:18px;border:1.5px dashed color-mix(in srgb,var(--mu) 55%,transparent);color:var(--tx);font-weight:780;font-size:15px}
#root #gl-app .wide .ic{color:var(--act)}
/* exercise card */
#gl-app .exc{margin-top:12px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;overflow:clip}
#gl-app .exh{display:flex;align-items:center;gap:10px;padding:13px 12px 6px 14px}
#gl-app .exh .mdot{width:10px;height:28px;border-radius:5px;flex:none}
#gl-app .exh .nm{flex:1;min-width:0}
#gl-app .exh .nm b{display:block;font-size:17px;font-weight:830;letter-spacing:-.015em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .exh .nm small{display:block;font-size:12.5px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #gl-app .iconbtn{width:36px;height:36px;border-radius:12px;display:grid;place-items:center;color:var(--mu);flex:none}
#root #gl-app .iconbtn .ic{width:18px;height:18px}
#root #gl-app .srow{display:flex;align-items:center;gap:12px;width:100%;min-height:46px;padding:5px 14px;text-align:left}
#gl-app .srow .n{width:26px;height:26px;border-radius:9px;background:var(--sf2);display:grid;place-items:center;font-size:12.5px;font-weight:850;color:var(--mu);flex:none}
#gl-app .srow .n.ok{background:var(--lime);color:var(--ink)}
#gl-app .srow .v{flex:1;min-width:0;font-size:17px;font-weight:820;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .srow .v em{font-style:normal;font-size:12.5px;font-weight:700;color:var(--mu);margin:0 2px;letter-spacing:0}
#gl-app .srow .v .x{color:var(--mu);font-weight:700;margin:0 5px}
#gl-app .srow .e{font-size:12.5px;font-weight:650;color:var(--mu);white-space:nowrap}
#gl-app .prb{display:inline-flex;align-items:center;gap:3px;height:22px;padding:0 8px;border-radius:8px;background:var(--lime);color:var(--ink);font-size:11px;font-weight:880;letter-spacing:.05em;white-space:nowrap;flex:none}
#gl-app .prb .ic{width:12px;height:12px;fill:currentColor;stroke-width:1.5}
#gl-app .prb.sm{height:19px;padding:0 6px;font-size:10px}
#root #gl-app .addset{display:flex;align-items:center;gap:10px;width:calc(100% - 20px);height:46px;margin:4px 10px 10px;padding:0 12px;border-radius:15px;background:var(--sf2);font-weight:780;font-size:14.5px;color:var(--tx)}
#gl-app .addset .ic{width:18px;height:18px;color:var(--act)}
#gl-app .addset span{flex:1;text-align:left}
#gl-app .addset small{font-size:13px;font-weight:650;color:var(--mu)}
#gl-app .exc.fresh{box-shadow:0 0 0 2px var(--lime),var(--shadow)}
#gl-app .srow.new{animation:gl-pop .5s cubic-bezier(.2,1.4,.4,1) both}
/* cards / lists */
#gl-app .card{margin-top:12px;padding:14px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#gl-app .list{margin-top:12px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;overflow:clip}
#root #gl-app .row{display:flex;align-items:center;gap:12px;width:100%;min-height:64px;padding:10px 14px;text-align:left}
#root #gl-app .row+.row{border-top:1px solid var(--hair)}
#gl-app .row .dt{width:44px;height:46px;flex:none;border-radius:14px;background:var(--sf2);display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.05}
#gl-app .row .dt b{font-size:17px;font-weight:850}
#gl-app .row .dt small{font-size:10.5px;color:var(--mu);font-weight:800;text-transform:uppercase;letter-spacing:.04em}
#gl-app .row .mid{flex:1;min-width:0}
#gl-app .row .l1{display:flex;align-items:center;gap:6px;font-size:16px;font-weight:820;letter-spacing:-.015em;white-space:nowrap;overflow:hidden}
#gl-app .row .l1 span{overflow:hidden;text-overflow:ellipsis}
#gl-app .row .l2{display:block;margin-top:2px;font-size:12.5px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .row .rt{flex:none;max-width:46%;text-align:right;line-height:1.2}
#gl-app .row .rt b{display:block;font-size:16px;font-weight:830;white-space:nowrap}
#gl-app .row .rt b em{font-style:normal;font-size:12px;color:var(--mu);font-weight:700;margin-left:2px}
#gl-app .row .rt small{display:block;font-size:12px;color:var(--mu);font-weight:650;white-space:nowrap}
#gl-app .row .spark{flex:none;width:64px;height:28px}
#gl-app .row .spark+.rt{min-width:58px}
@media (max-width:370px){#gl-app .row .spark{width:50px}#gl-app .row .spark+.rt{min-width:54px}}
#gl-app .row .chev{width:16px;height:16px;color:var(--mu)}
#gl-app .mh{padding:12px 14px 2px;font-size:12px;font-weight:850;letter-spacing:.07em;text-transform:uppercase;color:var(--mu);border-top:1px solid var(--hair)}
#gl-app .mh:first-child{border-top:0}
#gl-app .tg{display:inline-block;padding:1px 7px;border-radius:7px;border:1px solid var(--hair);color:var(--mu);font-size:10px;font-weight:850;letter-spacing:.06em;flex:none}
/* big three */
#gl-app .b3{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px}
#root #gl-app .b3 button{display:block;text-align:left;padding:10px 10px 9px;border-radius:16px;background:var(--iron2);min-width:0;white-space:normal}
#gl-app .b3 small{display:block;font-size:10.5px;font-weight:850;letter-spacing:.07em;text-transform:uppercase;color:var(--ironmu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .b3 b{display:block;margin-top:2px;font-size:20px;font-weight:850;letter-spacing:-.03em;white-space:nowrap}
#gl-app .b3 span{display:block;font-size:11.5px;color:var(--ironmu);font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .big{display:flex;align-items:baseline;gap:6px;margin-top:4px;white-space:nowrap}
#gl-app .big b{font-size:clamp(44px,13vw,54px);font-weight:880;letter-spacing:-.05em;line-height:1;color:var(--lime)}
#gl-app .big em{font-style:normal;font-size:18px;font-weight:750;color:var(--ironmu)}
/* chart */
#gl-app .readw{display:flex;align-items:baseline;gap:8px;min-height:34px;white-space:nowrap;overflow:hidden}
#gl-app .readw b{font-size:25px;font-weight:850;letter-spacing:-.03em}
#gl-app .readw b em{font-style:normal;font-size:13.5px;font-weight:700;color:var(--mu);margin-left:3px;letter-spacing:0}
#gl-app .readw span{font-size:13px;font-weight:650;color:var(--mu);overflow:hidden;text-overflow:ellipsis}
#gl-app .chartbox{position:relative;margin-top:6px;height:160px;touch-action:pan-y}
#gl-app .chartbox svg{display:block;width:100%;height:160px;overflow:visible}
#gl-app .bar{transform-box:fill-box;transform-origin:50% 100%}
#gl-app .grow .bar{animation:gl-grow .7s cubic-bezier(.2,.9,.25,1) both}
#gl-app .trio{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px}
#gl-app .trio div{padding:10px 10px 9px;border-radius:16px;background:var(--sf2);min-width:0}
#gl-app .trio small{display:block;font-size:10.5px;font-weight:850;letter-spacing:.07em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#gl-app .trio b{display:block;margin-top:2px;font-size:18px;font-weight:840;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .fine{margin:10px 6px 0;font-size:12px;color:var(--mu);line-height:1.45;white-space:normal}
/* empty */
#gl-app .empty{margin-top:12px;padding:22px 20px 20px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#gl-app .empty h2{margin:6px 0 0;font-size:21px;font-weight:850;letter-spacing:-.02em}
#gl-app .empty p{margin:6px auto 0;max-width:290px;font-size:14px;line-height:1.42;color:var(--mu);white-space:normal}
#gl-app .empty svg.art{display:block;width:200px;height:auto;margin:0 auto}
#root #gl-app .cta{height:46px;margin-top:14px;padding:0 20px;border-radius:23px;background:var(--pill);color:var(--irontx);font-weight:820;font-size:15px}
#root #gl-app .cta.lm{background:var(--lime);color:var(--ink)}
/* skeleton + error */
#gl-app .sk{border-radius:22px;background:linear-gradient(90deg,var(--sf2) 25%,color-mix(in srgb,var(--sf2) 40%,var(--sf)) 50%,var(--sf2) 75%);background-size:200% 100%;animation:gl-sh 1.3s linear infinite}
#gl-app .err{margin-top:40px;padding:26px 20px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#gl-app .err b{display:block;font-size:18px;font-weight:820}
#gl-app .err p{margin:6px 0 0;color:var(--mu);font-size:14px;white-space:normal}
/* rest pill */
#gl-app .restp{position:absolute;left:16px;right:16px;bottom:max(14px,env(safe-area-inset-bottom));z-index:20;display:flex;align-items:center;gap:10px;height:58px;padding:0 8px 0 10px;border-radius:20px;background:var(--iron);color:var(--irontx);box-shadow:0 12px 30px rgba(0,0,0,.28);border:var(--border);transform:translateY(140%);transition:transform .38s cubic-bezier(.2,.9,.25,1)}
#gl-app .restp.on{transform:none}
#gl-app .restp .ring{position:relative;width:40px;height:40px;flex:none}
#gl-app .restp .ring svg{width:40px;height:40px;transform:rotate(-90deg)}
#gl-app .restp .ring .ic{position:absolute;inset:10px;width:20px;height:20px;color:var(--lime)}
#gl-app .restp .lbl{flex:1;min-width:0;line-height:1.15}
#gl-app .restp .lbl small{display:block;font-size:11px;font-weight:850;letter-spacing:.08em;text-transform:uppercase;color:var(--ironmu)}
#gl-app .restp .lbl b{font-size:21px;font-weight:850;letter-spacing:-.02em}
#gl-app .restp.go .lbl b{color:var(--lime)}
#root #gl-app .restp button{height:40px;padding:0 13px;border-radius:13px;background:var(--iron2);font-weight:800;font-size:14px;color:var(--irontx)}
/* toast */
#gl-app .toast{position:absolute;left:50%;bottom:max(84px,calc(70px + env(safe-area-inset-bottom)));z-index:40;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:11px 12px 11px 16px;border-radius:16px;background:var(--tx);color:var(--bg);font-size:14px;font-weight:700;transform:translate(-50%,24px);opacity:0;pointer-events:none;transition:all .3s cubic-bezier(.2,.9,.25,1);white-space:nowrap}
#gl-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#gl-app .toast span{overflow:hidden;text-overflow:ellipsis}
#root #gl-app .toast button{height:32px;padding:0 12px;border-radius:10px;background:color-mix(in srgb,var(--bg) 18%,transparent);color:var(--bg);font-weight:850;font-size:13.5px}
#gl-app .toast.pr{background:var(--lime);color:var(--ink)}
/* sheets */
#gl-app .layer{position:absolute;inset:0;z-index:30;pointer-events:none}
#gl-app .layer.on{pointer-events:auto}
#gl-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#gl-app .layer.show .scrim{opacity:1}
#root #gl-app .sheet{position:absolute;left:0;right:0;bottom:0;display:flex;flex-direction:column;max-height:94%!important;max-width:none!important;width:100%;border-radius:28px 28px 0 0;background:var(--sf);color:var(--tx);border-top:var(--border);box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(104%);transition:transform .36s cubic-bezier(.2,.9,.25,1);overflow:hidden}
#root #gl-app .layer.show .sheet{transform:none}
#gl-app .grab{flex:none;display:flex;justify-content:center;padding:9px 0 3px;touch-action:none}
#gl-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#gl-app .shd{flex:none;display:flex;align-items:center;gap:10px;padding:4px 14px 8px 18px;touch-action:none}
#gl-app .shd .t{flex:1;min-width:0}
#gl-app .shd small{display:block;font-size:12px;font-weight:850;letter-spacing:.07em;text-transform:uppercase;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .shd h2{margin:1px 0 0;font-size:22px;font-weight:860;letter-spacing:-.03em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #gl-app .shd .iconbtn{background:var(--sf2);color:var(--tx)}
#gl-app .sb{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:2px 16px max(18px,env(safe-area-inset-bottom))}
#gl-app .viz{position:relative;height:104px;border-radius:20px;background:var(--well);border:var(--border);overflow:hidden;overflow:clip}
#gl-app .viz svg{position:absolute;left:0;top:0;width:100%;height:104px}
#gl-app .viz .pl{transform-box:fill-box;transform-origin:50% 50%;animation:gl-plate .32s cubic-bezier(.2,1.3,.4,1) both}
#gl-app .load{margin:7px 4px 0;font-size:12.5px;font-weight:650;color:var(--mu);text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .fld{display:flex;align-items:center;gap:10px;margin-top:12px}
#gl-app .fld label{width:62px;flex:none;font-size:12px;font-weight:850;letter-spacing:.07em;text-transform:uppercase;color:var(--mu)}
#gl-app .stp{flex:1;display:flex;align-items:center;gap:8px;min-width:0}
#root #gl-app .stp button{width:52px;height:52px;border-radius:17px;background:var(--sf2);display:grid;place-items:center;flex:none;color:var(--tx)}
#gl-app .stp .num{flex:1;min-width:0;display:flex;align-items:baseline;justify-content:center;gap:3px;cursor:text;height:52px;border-radius:17px;border:1.5px solid var(--hair);padding:0 8px}
#root #gl-app .stp input{width:3ch;max-width:100%!important;min-width:1.2ch;height:48px;min-height:0;border:0;outline:0;background:none;color:var(--tx);text-align:center;font:inherit;font-size:30px!important;font-weight:860;letter-spacing:-.03em;padding:0;-webkit-user-select:text;user-select:text}
#gl-app .stp .num em{font-style:normal;font-size:14px;font-weight:750;color:var(--mu);flex:none}
#gl-app .stp .num:focus-within{border-color:var(--act)}
#gl-app .chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 0 72px}
#gl-app .chips::-webkit-scrollbar{display:none}
#root #gl-app .chip{height:32px;padding:0 11px;border-radius:11px;background:var(--sf2);font-size:13px;font-weight:750;color:var(--tx);flex:none}
#root #gl-app .chip.on{background:var(--iron);color:var(--irontx)}
#gl-app .chip em{font-style:normal;color:var(--mu);font-weight:700;margin-right:4px}
#gl-app .readout{display:flex;align-items:center;gap:10px;margin-top:14px;padding:11px 14px;border-radius:17px;background:var(--sf2);min-height:50px}
#gl-app .readout .l{flex:1;min-width:0;font-size:13px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .readout .l b{font-size:17px;color:var(--tx);font-weight:830;margin-left:4px}
#gl-app .readout.hot{background:var(--soft)}
#gl-app .readout.hot .l b{color:var(--act)}
#root #gl-app .save{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:54px;margin-top:12px;border-radius:18px;background:var(--pill);color:var(--irontx);font-weight:850;font-size:16.5px}
#root #gl-app .save.lm{background:var(--lime);color:var(--ink)}
#root #gl-app .del{display:flex;align-items:center;justify-content:center;gap:7px;width:100%;height:46px;margin-top:8px;border-radius:15px;color:var(--warn);font-weight:780;font-size:14.5px}
#root #gl-app .del .ic{width:18px;height:18px}
#gl-app .srch{display:flex;align-items:center;gap:8px;height:46px;padding:0 12px;border-radius:15px;background:var(--sf2);margin-bottom:6px}
#gl-app .srch .ic{color:var(--mu)}
#root #gl-app .srch input{flex:1;min-width:0;min-height:0;height:44px;border:0;outline:0;background:none;color:var(--tx);font:inherit;font-size:16px!important;-webkit-user-select:text;user-select:text}
#gl-app .pk-h{margin:12px 4px 2px;font-size:12px;font-weight:850;letter-spacing:.07em;text-transform:uppercase;color:var(--mu)}
#root #gl-app .pk{display:flex;align-items:center;gap:12px;width:100%;min-height:50px;padding:6px 4px;text-align:left;border-bottom:1px solid var(--hair)}
#gl-app .pk .mdot{width:9px;height:9px;border-radius:50%;flex:none}
#gl-app .pk b{flex:1;min-width:0;font-size:16px;font-weight:720;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gl-app .pk small{font-size:12.5px;color:var(--mu);font-weight:650;white-space:nowrap}
#gl-app .pk.in b{color:var(--mu)}
#gl-app .pk .ic{width:18px;height:18px;color:var(--act)}
#gl-app .kinds{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0 4px}
#gl-app .fx{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:50}
@keyframes gl-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes gl-pop{0%{opacity:0;transform:scale(.9)}100%{opacity:1;transform:none}}
@keyframes gl-plate{from{transform:scaleY(.2);opacity:0}to{transform:none;opacity:1}}
@keyframes gl-grow{from{transform:scaleY(0)}to{transform:none}}
@keyframes gl-sh{to{background-position:-200% 0}}
@keyframes gl-pulse{0%,100%{opacity:1}50%{opacity:.35}}
@media (prefers-reduced-motion:reduce){#gl-app *{animation-duration:.01ms!important;transition-duration:.01ms!important}}
</style>
<div class="top">
  <div class="hd"><div class="t"><div class="eyebrow">${ic(I.bar)}<span class="dl"></span></div><h1>Gym Log</h1></div>
    <div class="seg" role="group" aria-label="Units"><button data-act="unit" data-u="lb">lb</button><button data-act="unit" data-u="kg">kg</button></div></div>
  <div class="tabs" role="tablist"><span class="pill"></span><button role="tab" data-act="tab" data-t="today">Today</button><button role="tab" data-act="tab" data-t="records">Records</button><button role="tab" data-act="tab" data-t="history">History</button></div>
</div>
<div class="scroll"><div class="view"></div></div>
<div class="restp" aria-live="polite"><div class="ring"><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="17" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="4"/><circle class="rp" cx="20" cy="20" r="17" fill="none" stroke="#c6f432" stroke-width="4" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="0"/></svg>${ic(I.timer)}</div>
  <div class="lbl"><small>Rest</small><b class="rt">1:30</b></div><button data-act="rest-add">+30s</button><button data-act="rest-skip">Skip</button></div>
<div class="toast" role="status"><span></span></div>
<div class="layer"></div>
<canvas class="fx"></canvas>`
  root.appendChild(app)
  applyVars()
  const $ = (s) => app.querySelector(s)
  const lockScroll = () => { if (app.scrollTop || app.scrollLeft) { app.scrollTop = 0; app.scrollLeft = 0 } if (root.scrollTop || root.scrollLeft) { root.scrollTop = 0; root.scrollLeft = 0 } }
  app.addEventListener('scroll', lockScroll); root.addEventListener('scroll', lockScroll)
  cleanups.push(() => { app.removeEventListener('scroll', lockScroll); root.removeEventListener('scroll', lockScroll) })
  const scroller = $('.scroll'), view = $('.view'), layer = $('.layer'), toastEl = $('.toast'), restEl = $('.restp'), fxc = $('.fx')
  $('.dl').textContent = fmtLong.format(new Date())

  // ───────────────────────── fx loop (the ONE rAF loop) ─────────────────────────
  const fx = new Set()
  let raf = 0
  function loop() {
    raf = 0
    for (const j of [...fx]) { let keep = false; try { keep = j.step() } catch {} if (!keep) { fx.delete(j); try { j.end?.() } catch {} } }
    if (fx.size && !ctx.paused && alive) raf = requestAnimationFrame(loop)
  }
  const kick = () => { if (!raf && fx.size && !ctx.paused && alive) raf = requestAnimationFrame(loop) }
  cleanups.push(() => { cancelAnimationFrame(raf); raf = 0; fx.clear() })
  function tween(el, to, fmt) {
    if (!el) return
    const from = Number(el.dataset.v || 0)
    el.dataset.v = String(to)
    if (reduced || from === to) { el.textContent = fmt(to); return }
    const t0 = performance.now()
    el.textContent = fmt(from)
    fx.add({ step() { const k = Math.min(1, (performance.now() - t0) / 700), e = 1 - Math.pow(1 - k, 3); el.textContent = fmt(from + (to - from) * e); return k < 1 }, end() { el.textContent = fmt(to) } })
    kick()
  }
  let parts = []
  function burst(x, y, n = 80) {
    if (reduced) return
    const w = app.clientWidth, h = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    if (fxc.width !== Math.round(w * dpr)) { fxc.width = Math.round(w * dpr); fxc.height = Math.round(h * dpr) }
    const cols = ['#c6f432', '#e9ff9a', dark ? '#ffffff' : '#17191c', '#2f6fde', '#f2c230']
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.2, v = 5 + Math.random() * 9
      parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, s: 5 + Math.random() * 6, c: cols[i % cols.length], life: 1, disc: i % 4 === 0 })
    }
    if ([...fx].some((j) => j.confetti)) return
    const g = fxc.getContext('2d')
    fx.add({
      confetti: true,
      step() {
        g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h)
        for (const p of parts) {
          p.vy += 0.33; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.r += p.vr; p.life -= 0.009
          g.save(); g.globalAlpha = clamp(p.life * 1.6, 0, 1); g.translate(p.x, p.y); g.rotate(p.r); g.fillStyle = p.c
          if (p.disc) { g.beginPath(); g.ellipse(0, 0, p.s * 0.6, p.s * 0.22, 0, 0, Math.PI * 2); g.fill() } else g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2)
          g.restore()
        }
        parts = parts.filter((p) => p.life > 0 && p.y < h + 30)
        if (!parts.length) { g.clearRect(0, 0, w, h); return false }
        return true
      },
      end() { parts = []; g.clearRect(0, 0, fxc.width, fxc.height) }
    })
    kick()
  }

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0, toastAct = null
  function toast(msg, opts = {}) {
    clearTimeout(toastT)
    toastAct = opts.action || null
    toastEl.className = 'toast on' + (opts.pr ? ' pr' : '')
    toastEl.innerHTML = `<span>${esc(msg)}</span>${opts.action ? `<button data-act="toast">${esc(opts.label || 'Undo')}</button>` : ''}`
    toastT = setTimeout(() => { toastEl.classList.remove('on'); toastAct = null }, opts.ms || 3200)
  }
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── store ─────────────────────────
  const safePut = async (k, v) => { try { await ctx.store.put(k, v); return true } catch { toast("Couldn't save — check your connection"); return false } }
  const safeDel = async (k) => { try { await ctx.store.delete(k); return true } catch { toast("Couldn't delete — try again"); return false } }
  const saveSession = (s) => { s.at = Date.now(); sessions.set(s.id, s); return safePut('session:' + s.id, stripSession(s)) }
  const stripSession = (s) => ({ id: s.id, d: s.d, t: s.t, start: s.start || 0, end: s.end || null, ex: s.ex, at: s.at || Date.now(), ...(s.sample ? { sample: true } : {}) })

  // Example workouts: 6 weeks of Push / Pull / Legs, gently progressing, plus a Push in progress today.
  function makeSamples() {
    const P = PLATES[unit].step, kgU = unit === 'kg'
    const r2 = (lb) => (kgU ? Math.round(lb / LB / 2.5) * 2.5 : Math.round(lb / 5) * 5)
    const plan = {
      push: [['bench', 155, 190, 5, 3], ['ohp', 95, 115, 5, 3], ['incline-db', 50, 60, 8, 3], ['pushdown', 50, 65, 12, 3], ['lateral', 15, 20, 12, 3]],
      pull: [['deadlift', 255, 300, 5, 2], ['row', 135, 155, 8, 3], ['pullup', 0, 0, 6, 3], ['pulldown', 120, 140, 10, 3], ['curl', 25, 32.5, 10, 3]],
      legs: [['squat', 205, 250, 5, 3], ['rdl', 165, 195, 8, 3], ['leg-press', 270, 340, 10, 3], ['calf', 140, 170, 12, 3]]
    }
    const order = ['push', 'pull', 'legs'], out = []
    const T = new Date(); let n = 0
    const days = []
    for (let i = 41; i >= 1; i--) { const d = addDays(T, -i); if ([1, 3, 5].includes(d.getDay())) days.push(d) }
    days.forEach((d, idx) => {
      const kind = order[n++ % 3], prog = idx / Math.max(1, days.length), start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 18, 10 + (idx % 4) * 7).getTime()
      const ex = plan[kind].map(([x, a, b, reps, sets], j) => {
        const w = x === 'pullup' ? 0 : r2(a + (b - a) * Math.min(1, prog + (idx % 5 === 4 ? -0.08 : 0)))
        const s = []
        for (let k = 0; k < sets; k++) s.push({ w, u: unit, r: x === 'pullup' ? Math.round(6 + prog * 3) - (k > 1 ? 1 : 0) : reps - (k === sets - 1 && idx % 3 === 1 ? 1 : 0), at: start + (j * 4 + k) * 150000 })
        return { x, s }
      })
      out.push({ id: 'ex-' + keyOf(d), d: keyOf(d), t: kind === 'push' ? 'Push' : kind === 'pull' ? 'Pull' : 'Legs', start, end: start + 62 * 60000, ex, at: Date.now(), sample: true })
    })
    const nk = order[n % 3], start = Date.now() - 34 * 60000
    const tex = plan[nk].map(([x, , b, reps], j) => ({ x, s: [] , _b: b, _r: reps, _j: j }))
    tex[0].s = [0, 1, 2].map((k) => ({ w: tex[0].x === 'pullup' ? 0 : r2(tex[0]._b) + (k === 2 ? P : -P), u: unit, r: tex[0]._r + (tex[0].x === 'pullup' && k === 2 ? 4 : 0), at: start + k * 180000 }))
    tex[1].s = [{ w: tex[1].x === 'pullup' ? 0 : r2(tex[1]._b) - P, u: unit, r: tex[1]._r, at: start + 900000 }]
    out.push({ id: 'ex-now', d: todayKey(), t: nk === 'push' ? 'Push' : nk === 'pull' ? 'Pull' : 'Legs', start, end: null, ex: tex.map(({ x, s }) => ({ x, s })), at: Date.now(), sample: true })
    return out
  }
  async function addSamples() {
    const list = makeSamples()
    for (const s of list) sessions.set(s.id, s)
    derive(); paint(true)
    await Promise.all(list.map((s) => safePut('session:' + s.id, stripSession(s))))
  }

  // ───────────────────────── views ─────────────────────────
  const mColor = (x) => (MUSCLE[exById(x).m] || MUSCLE.core)[1]
  const setLine = (z) => `${nf1.format(setW(z))}<em>${unit}</em><span class="x">×</span>${z.r}`
  const fmtSetFor = (x, z) => (exById(x).k === 'body' ? (toKg(z.w, z.u) <= 0 ? `BW × ${z.r}` : `+${nf1.format(setW(z))} × ${z.r}`) : `${nf1.format(setW(z))} × ${z.r}`)
  const prLabel = (f) => (f === 'reps' ? 'Rep PR' : f === 'heavy' ? 'Heaviest' : 'PR')
  const prBadge = (f, sm) => `<span class="prb${sm ? ' sm' : ''}">${ic(I.star)}${prLabel(f)}</span>`

  function weekStrip(cls = '') {
    const wk = parseKey(weekOf(todayKey())), t = todayKey()
    const done = new Set(D.list.filter((s) => s._sets).map((s) => s.d))
    let h = `<div class="week ${cls}">`
    for (let i = 0; i < 7; i++) {
      const d = addDays(wk, i), k = keyOf(d), on = done.has(k)
      h += `<div class="${k === t ? 'td' : ''}"><i class="${on ? 'on' : ''} ${k === t && !on ? 'td' : ''}">${on ? ic(I.check) : ''}</i>${esc(fmtWd1.format(d))}</div>`
    }
    return h + '</div>'
  }
  const banner = () => (D.hasSample ? `<div class="banner"><span>These are <b>example workouts</b>. Clear them when you're ready to log your own.</span><button class="ghost" data-act="clear-ex">Clear</button></div>` : '')

  function viewToday() {
    const a = D.active, t = todayKey()
    let h = banner()
    if (a) {
      const vol = a._vol, prs = a._prs
      const el = Date.now() - (a.start || Date.now())
      h += `<div class="iron"><div class="ih"><span class="k">In progress · <b>${esc(fmtTime.format(new Date(a.start || Date.now())))}</b></span><span class="live"><i></i><span data-el>${el > 3 * 3600e3 ? 'Started' : fmtMins(el)}</span></span></div>
        <div class="ititle">${esc(a.t)}</div><div class="isub">${a.ex.length} exercise${a.ex.length === 1 ? '' : 's'} · ${a.ex.filter((e) => e.s.length).length} started</div>
        <div class="stats"><div><small>Volume</small><b><span class="tw" data-tw="${fromKg(vol)}">${fmtVol(vol)}</span><em>${unit}</em></b></div><div><small>Sets</small><b>${a._sets}</b></div><div><small>PRs</small><b class="${prs ? 'lm' : ''}">${prs}</b></div></div>
        <div class="iact"><button class="lime" data-act="finish">${ic(I.check)}Finish workout</button><button class="dim" data-act="add-ex" data-sid="${a.id}">${ic(I.plus)}</button></div></div>`
      a.ex.forEach((e, xi) => { h += exCard(a, e, xi) })
      h += `<button class="wide" data-act="add-ex" data-sid="${a.id}">${ic(I.plus)}Add exercise</button>`
      h += `<div class="sec"><h3>This week</h3><small>${weekSummary()}</small></div><div class="card" style="padding:12px 12px 14px;background:var(--iron);color:var(--irontx)">${weekStrip()}</div>`
      return h
    }
    const doneToday = D.list.filter((s) => s.d === t && s._sets)
    const last = [...D.list].reverse().find((s) => s._sets && s.d !== t)
    if (!D.list.length) {
      h += `<div class="empty">${emptyArt()}<h2>Your first lift starts here</h2><p>Pick a split below and log sets as you go. Every lift gets a live PR check.</p><button class="cta lm" data-act="example">Try an example</button></div>`
    } else {
      h += `<div class="iron"><div class="ih"><span class="k">This week</span>${doneToday.length ? `<span class="live">${ic(I.check)}Done today</span>` : ''}</div>
        <div class="ititle">${doneToday.length ? 'Nice work.' : 'Ready to lift?'}</div><div class="isub">${doneToday.length ? `Today: <b style="color:var(--irontx)">${esc(doneToday[doneToday.length - 1].t)}</b> · ${doneToday.reduce((n, s) => n + s._sets, 0)} sets` : last ? `Last: <b style="color:var(--irontx)">${esc(last.t)}</b> · ${ago(last.d)}` : 'Fresh week, fresh numbers.'}</div>
        ${weekStrip()}<div class="stats"><div><small>Volume</small><b>${fmtVol(D.weeks[11].vol)}<em>${unit}</em></b></div><div><small>Workouts</small><b>${D.weeks[11].n}</b></div><div><small>Sets</small><b>${D.weeks[11].sets}</b></div></div></div>`
      doneToday.forEach((s) => { h += `<div class="list">${sessionRow(s)}</div>` })
    }
    h += `<div class="sec"><h3>Start a workout</h3><small>Tap to begin</small></div><div class="tpls">`
    for (const p of TPL) {
      const lastT = [...D.list].reverse().find((s) => s.t === p.t && s._sets)
      h += `<button class="tpl" data-act="start" data-tpl="${p.id}"><b>${esc(p.t)}</b><span class="go">${ic(I.chev)}</span><span class="dots">${[...new Set(p.ex.map((x) => exById(x).m))].map((m) => `<i style="background:${MUSCLE[m][1]}"></i>`).join('')}</span><p>${esc(p.ex.map((x) => exById(x).name).join(' · '))}</p><span class="when">${lastT ? 'Done ' + ago(lastT.d) : p.ex.length + ' lifts'}</span></button>`
    }
    h += `</div><button class="wide" data-act="start" data-tpl="">${ic(I.plus)}Empty workout</button>`
    return h
  }
  function weekSummary() { const w = D.weeks[11]; return `${w.n} workout${w.n === 1 ? '' : 's'} · ${fmtVol(w.vol)} ${unit}` }

  function exCard(s, e, xi) {
    const ex = exById(e.x), st = D.ex.get(e.x), prev = D.prev.get(s.id + '|' + e.x)
    const hint = prev ? `${ago(prev.d)[0].toUpperCase() + ago(prev.d).slice(1)} · ${prev.s.map((z) => fmtSetFor(e.x, z)).slice(0, 3).join(', ')}${prev.s.length > 3 ? '…' : ''}` : `${(MUSCLE[ex.m] || MUSCLE.core)[0]} · ${KIND[ex.k]} · first time`
    let h = `<div class="exc" data-xi="${xi}"><div class="exh"><span class="mdot" style="background:${mColor(e.x)}"></span><div class="nm"><b>${esc(ex.name)}</b><small>${esc(hint)}</small></div>${e.s.length ? '' : `<button class="iconbtn" data-act="rm-ex" data-xi="${xi}" aria-label="Remove ${esc(ex.name)}">${ic(I.x)}</button>`}</div>`
    e.s.forEach((z, si) => {
      const f = D.pr.get(`${s.id}|${xi}|${si}`), e1 = e1rm(toKg(z.w, z.u), z.r)
      h += `<button class="srow" data-act="edit-set" data-sid="${s.id}" data-xi="${xi}" data-si="${si}"><span class="n ok">${si + 1}</span><span class="v">${ex.k === 'body' && toKg(z.w, z.u) <= 0 ? `BW<span class="x">×</span>${z.r}` : setLine(z)}</span>${f ? prBadge(f) : e1 ? `<span class="e">e1RM ${fmtE(e1)}</span>` : ''}</button>`
    })
    const nx = nextGuess(s, xi)
    h += `<button class="addset" data-act="add-set" data-sid="${s.id}" data-xi="${xi}">${ic(I.plus)}<span>Set ${e.s.length + 1}</span><small>${nx ? esc(fmtSetFor(e.x, { w: nx.w, u: unit, r: nx.r })) : ''}</small></button></div>`
    return h
  }
  // Prefill: the last set this session, else the first set from last time, else a sane default.
  function nextGuess(s, xi) {
    const e = s.ex[xi], ex = exById(e.x)
    const z = e.s[e.s.length - 1] || D.prev.get(s.id + '|' + e.x)?.s?.[0]
    if (z) return { w: setW(z), r: z.r }
    const P = PLATES[unit]
    return { w: ex.k === 'barbell' ? P.bar : ex.k === 'body' ? 0 : unit === 'kg' ? 10 : 25, r: ex.k === 'body' ? 8 : 8 }
  }

  function sessionRow(s) {
    const d = parseKey(s.d), mins = s.end && s.start ? Math.round((s.end - s.start) / 60000) : 0
    const names = s.ex.filter((e) => e.s.length).map((e) => exById(e.x).name)
    return `<button class="row" data-act="session" data-sid="${s.id}"><span class="dt"><b>${d.getDate()}</b><small>${esc(fmtWd.format(d))}</small></span><span class="mid"><span class="l1"><span>${esc(s.t)}</span>${s._prs ? prBadge('e1', true).replace('PR<', `${s._prs} PR${s._prs > 1 ? 's' : ''}<`) : ''}${s.sample ? '<span class="tg">EXAMPLE</span>' : ''}</span><span class="l2">${esc(names.slice(0, 3).join(', '))}${names.length > 3 ? ` +${names.length - 3}` : ''}</span></span><span class="rt"><b>${fmtVol(s._vol)}<em>${unit}</em></b><small>${s._sets} sets${mins ? ` · ${mins} min` : ''}</small></span></button>`
  }

  function spark(series) {
    const pts = series.slice(-10)
    if (pts.length < 2) return '<svg class="spark" viewBox="0 0 64 28"></svg>'
    const lo = Math.min(...pts.map((p) => p.v)), hi = Math.max(...pts.map((p) => p.v)), span = hi - lo || 1
    const xy = pts.map((p, i) => [2 + (i * 60) / (pts.length - 1), 24 - ((p.v - lo) / span) * 20])
    const dd = xy.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('')
    const l = xy[xy.length - 1]
    return `<svg class="spark" viewBox="0 0 64 28"><path d="${dd}" fill="none" stroke="var(--act)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${l[0]}" cy="${l[1]}" r="3" fill="var(--act)"/></svg>`
  }
  const recVal = (s) => (exById(s.x).k === 'body' ? `${s.reps}<em>reps</em>` : s.best ? `${fmtE(s.best)}<em>${unit}</em>` : s.heavy ? `${fmtW(s.heavy)}<em>${unit}</em>` : `${s.reps}<em>reps</em>`)
  const agoS = (k) => { const n = dayDiff(k, todayKey()); return n <= 0 ? 'today' : n === 1 ? 'yesterday' : n < 7 ? `${n}d ago` : fmtMonD.format(parseKey(k)) }

  function viewRecords() {
    let h = banner()
    const lifts = [...D.ex.values()].filter((s) => s.n)
    if (!lifts.length) return h + emptyBox('No records yet', 'Log a few sets and your best lifts show up here — with every PR you beat.')
    const B3 = [['squat', 'Squat'], ['bench', 'Bench'], ['deadlift', 'Deadlift']]
    const tot = B3.reduce((a, [x]) => a + (D.ex.get(x)?.best || 0), 0)
    h += `<div class="iron"><div class="ih"><span class="k">Big 3 total · estimated</span><span style="color:var(--lime);display:flex">${ic(I.trophy)}</span></div><div class="big"><b class="tw" data-tw="${Math.round(fromKg(tot))}">${fmtE(tot)}</b><em>${unit}</em></div>
      <div class="b3">${B3.map(([x, n]) => { const s = D.ex.get(x); return `<button data-act="exd" data-x="${x}"><small>${n}</small><b>${s?.best ? fmtE(s.best) : '—'}</b><span>${s?.bestSet ? esc(fmtSetFor(x, s.bestSet)) : 'not logged'}</span></button>` }).join('')}</div></div>`
    if (D.prs.length) {
      h += `<div class="sec"><h3>Recent PRs</h3><small>${D.prs.length} all-time</small></div><div class="list">`
      D.prs.slice(0, 4).forEach((p) => { h += `<button class="row" data-act="exd" data-x="${p.x}"><span class="mid"><span class="l1"><span>${esc(exById(p.x).name)}</span>${prBadge(p.flag, true)}</span><span class="l2">${esc(dayLabel(p.d))}</span></span><span class="rt"><b>${esc(fmtSetFor(p.x, p.z))}</b><small>${p.flag === 'reps' ? 'most reps' : p.e1 ? 'e1RM ' + fmtE(p.e1) : ''}</small></span></button>` })
      h += '</div>'
    }
    h += `<div class="sec"><h3>All lifts</h3><small>best e1RM</small></div><div class="list">`
    lifts.sort((a, b) => (b.last?.d || '').localeCompare(a.last?.d || '')).forEach((s) => {
      const ex = exById(s.x)
      h += `<button class="row" data-act="exd" data-x="${s.x}"><span class="mdot" style="width:9px;height:9px;border-radius:50%;flex:none;background:${mColor(s.x)}"></span><span class="mid"><span class="l1"><span>${esc(ex.name)}</span></span><span class="l2">${s.sessions} session${s.sessions === 1 ? '' : 's'} · ${agoS(s.last.d)}</span></span>${spark(s.series)}<span class="rt"><b>${recVal(s)}</b></span></button>`
    })
    h += `</div><p class="fine">e1RM is an estimated one-rep max: weight × (1 + reps ÷ 30), from sets of 1–12 reps. A PR is a set that beats every earlier set of that lift on e1RM or on weight.</p>`
    return h
  }

  function viewHistory() {
    let h = banner()
    const done = D.list.filter((s) => s._sets)
    if (!done.length) return h + emptyBox('No workouts yet', 'Finished workouts land here, grouped by month, with volume, sets and PRs.')
    const W = D.weeks, i = selWeek >= 0 ? selWeek : 11, w = W[i]
    const n12 = W.reduce((a, x) => a + x.n, 0)
    h += `<div class="card"><div class="readw"><b>${fmtVol(w.vol)}<em>${unit}</em></b><span>${i === 11 ? 'this week' : 'week of ' + fmtMonD.format(parseKey(w.k))} · ${w.n} workout${w.n === 1 ? '' : 's'}</span></div><div class="chartbox grow">${volChart(W, i)}</div>
      <div class="trio"><div><small>Workouts</small><b>${n12}</b></div><div><small>Per week</small><b>${nf1.format(n12 / 12)}</b></div><div><small>Sets</small><b>${nf0.format(W.reduce((a, x) => a + x.sets, 0))}</b></div></div></div>`
    h += `<div class="sec"><h3>Workouts</h3><small>${done.length} logged</small></div><div class="list">`
    let mon = ''
    ;[...done].reverse().forEach((s) => { const m = fmtMonth.format(parseKey(s.d)); if (m !== mon) { mon = m; h += `<div class="mh">${esc(m)}</div>` } h += sessionRow(s) })
    return h + '</div>'
  }
  function volChart(W, sel) {
    const max = Math.max(1, ...W.map((w) => w.vol)), bw = 100 / W.length
    let s = `<svg viewBox="0 0 100 160" preserveAspectRatio="none">`
    for (let g = 1; g <= 3; g++) s += `<line x1="0" x2="100" y1="${140 - g * 40}" y2="${140 - g * 40}" stroke="var(--hair)" stroke-width="1" vector-effect="non-scaling-stroke" stroke-dasharray="3 4"/>`
    W.forEach((w, i) => {
      const hgt = Math.max(w.vol ? 4 : 2, (w.vol / max) * 128)
      s += `<rect class="bar" data-act="wk" data-wi="${i}" x="${i * bw + bw * 0.16}" y="${140 - hgt}" width="${bw * 0.68}" height="${hgt}" rx="1.6" fill="${i === sel ? 'var(--lime)' : dark ? 'rgba(255,255,255,.16)' : '#2a2e33'}" style="animation-delay:${i * 30}ms"/>`
      s += `<rect data-act="wk" data-wi="${i}" x="${i * bw}" y="0" width="${bw}" height="160" fill="transparent"/>`
    })
    s += '</svg>'
    const lab = [0, 4, 8, 11].map((i) => `<span style="position:absolute;bottom:-4px;left:${(i + 0.5) * bw}%;transform:translateX(-50%);font-size:11px;font-weight:750;color:var(--mu);white-space:nowrap">${i === 11 ? 'Now' : esc(fmtMonD.format(parseKey(W[i].k)))}</span>`).join('')
    return s + lab
  }
  const emptyBox = (t, p) => `<div class="empty">${emptyArt()}<h2>${esc(t)}</h2><p>${esc(p)}</p><button class="cta lm" data-act="example">Try an example</button></div>`
  const emptyArt = () => `<svg class="art" viewBox="0 0 200 70" aria-hidden="true"><rect x="8" y="33" width="184" height="5" rx="2.5" fill="var(--mu)" opacity=".5"/><rect x="38" y="8" width="13" height="55" rx="3" fill="#2f6fde"/><rect x="53" y="16" width="10" height="39" rx="3" fill="#2fa84f"/><rect x="149" y="8" width="13" height="55" rx="3" fill="#2f6fde"/><rect x="137" y="16" width="10" height="39" rx="3" fill="#2fa84f"/><rect x="64" y="27" width="5" height="17" rx="1.5" fill="var(--mu)"/><rect x="131" y="27" width="5" height="17" rx="1.5" fill="var(--mu)"/><circle cx="100" cy="35.5" r="9" fill="var(--lime)"/><path d="M96 35.5l3 3 5-6" stroke="#162000" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`

  let lastTab = null
  function paintChrome() {
    app.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.u === unit))
    const ti = ['today', 'records', 'history'].indexOf(tab)
    app.querySelectorAll('.tabs button').forEach((b) => { const on = b.dataset.t === tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false') })
    $('.tabs .pill').style.transform = `translateX(${ti * 100}%)`
  }
  function paint(animate) {
    if (!alive) return
    if (!D) return paintChrome()
    const st = scroller.scrollTop
    paintChrome()
    const anim = animate || lastTab !== tab
    view.className = 'view' + (anim && !reduced ? ' anim' : '')
    view.innerHTML = tab === 'records' ? viewRecords() : tab === 'history' ? viewHistory() : viewToday()
    if (lastTab === tab && !animate) scroller.scrollTop = st
    else scroller.scrollTop = 0
    if (!anim) view.querySelectorAll('.grow').forEach((g) => g.classList.remove('grow'))
    view.querySelectorAll('.tw').forEach((el) => { const v = Number(el.dataset.tw); el.dataset.v = anim ? '0' : String(v); tween(el, v, (n) => (el.closest('.big') ? nf0.format(n) : n >= 100000 ? nf1.format(n / 1000) + 'k' : nf0.format(n))) })
    lastTab = tab
    tick()
  }

  // ───────────────────────── timers: session clock + rest ─────────────────────────
  let iv = 0
  const REST = 90
  function tick() {
    if (!alive) return
    const now = Date.now()
    const a = D?.active
    const elEl = view.querySelector('[data-el]')
    if (a && elEl) { const el = now - (a.start || now); elEl.textContent = el > 3 * 3600e3 ? 'Started' : fmtMins(el) }
    const left = restEnd - now
    const on = restEnd > 0 && left > -2500
    restEl.classList.toggle('on', on)
    scroller.classList.toggle('rest', on)
    if (on) {
      const s = Math.max(0, Math.ceil(left / 1000))
      restEl.classList.toggle('go', s === 0)
      restEl.querySelector('.rt').textContent = s === 0 ? 'Go — next set' : `${Math.floor(s / 60)}:${pad(s % 60)}`
      const tot = Number(ctx.state?.restDur) || REST
      restEl.querySelector('.rp').setAttribute('stroke-dashoffset', String(100 - clamp((left / 1000 / tot) * 100, 0, 100)))
    } else if (restEnd) { restEnd = 0; ctx.setState?.({ restEnd: 0 }) }
    const need = on || !!a
    if (need && !iv && !ctx.paused) iv = setInterval(tick, 500)
    if (!need && iv) { clearInterval(iv); iv = 0 }
  }
  function startRest(sec = REST) { restEnd = Date.now() + sec * 1000; ctx.setState?.({ restEnd, restDur: sec }); tick() }
  cleanups.push(() => { clearInterval(iv); iv = 0 })

  // ───────────────────────── sheets ─────────────────────────
  let closeT = 0, onSheetClose = null
  function openSheet(html, after) {
    clearTimeout(closeT)
    layer.innerHTML = `<div class="scrim" data-act="close"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"><i></i></div>${html}</div>`
    layer.classList.add('on')
    void layer.offsetHeight
    layer.classList.add('show')
    bindDrag(layer.querySelector('.sheet'))
    after?.(layer.querySelector('.sheet'))
  }
  function closeSheet() {
    if (!layer.classList.contains('on')) return
    layer.classList.remove('show')
    const sh = layer.querySelector('.sheet'); if (sh) sh.style.transform = ''
    onSheetClose?.(); onSheetClose = null
    closeT = setTimeout(() => { layer.classList.remove('on'); layer.innerHTML = '' }, 320)
  }
  cleanups.push(() => clearTimeout(closeT))
  function bindDrag(sh) {
    let y0 = null, dy = 0, t0 = 0
    const down = (e) => { if (!e.target.closest('.grab,.shd') || e.target.closest('button')) return; y0 = e.clientY; dy = 0; t0 = performance.now(); sh.style.transition = 'none'; try { sh.setPointerCapture(e.pointerId) } catch {} }
    const move = (e) => { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); sh.style.transform = `translateY(${dy}px)` }
    const up = () => { if (y0 == null) return; y0 = null; sh.style.transition = ''; const v = dy / Math.max(1, performance.now() - t0); if (dy > 100 || v > 0.6) closeSheet(); else sh.style.transform = '' }
    sh.addEventListener('pointerdown', down); sh.addEventListener('pointermove', move); sh.addEventListener('pointerup', up); sh.addEventListener('pointercancel', up)
  }
  const shd = (small, title) => `<div class="shd"><div class="t"><small>${small}</small><h2>${title}</h2></div><button class="iconbtn" data-act="close" aria-label="Close">${ic(I.x)}</button></div>`

  // Set sheet — the signature: the bar is loaded as you dial.
  let SS = null
  function plateSplit(w) {
    const P = PLATES[unit]
    let side = (w - P.bar) / 2
    const out = []
    if (side <= 0) return { out, rest: 0, under: w < P.bar }
    for (const [v, c, h] of P.p) { while (side >= v - 1e-6 && out.length < 12) { out.push([v, c, h]); side -= v } }
    return { out, rest: Math.round(side * 100) / 100, under: false }
  }
  function vizSvg(kind, w, prevN) {
    const W = 340, cy = 52
    let s = `<svg viewBox="0 0 ${W} 104" preserveAspectRatio="xMidYMid meet">`
    if (kind === 'barbell') {
      const { out } = plateSplit(w)
      s += `<rect x="14" y="${cy - 3}" width="${W - 28}" height="6" rx="3" fill="#8b9198"/><rect x="128" y="${cy - 3}" width="84" height="6" fill="url(#kn)"/>`
      s += `<defs><pattern id="kn" width="4" height="6" patternUnits="userSpaceOnUse"><rect width="4" height="6" fill="#7a8087"/><path d="M0 6L4 0" stroke="#a3a9b0" stroke-width="1"/></pattern></defs>`
      s += `<rect x="14" y="${cy - 6}" width="96" height="12" rx="3" fill="#b6bcc3"/><rect x="${W - 110}" y="${cy - 6}" width="96" height="12" rx="3" fill="#b6bcc3"/>`
      s += `<rect x="104" y="${cy - 12}" width="8" height="24" rx="2" fill="#d6dbe0"/><rect x="${W - 112}" y="${cy - 12}" width="8" height="24" rx="2" fill="#d6dbe0"/>`
      let xl = 104, xr = W - 104
      out.forEach(([v, c, h], i) => {
        const pw = h >= 76 ? 16 : h >= 60 ? 13 : h >= 44 ? 10 : 8
        xl -= pw + 1.5
        const fresh = i >= prevN ? ` class="pl" style="animation-delay:${(i - prevN) * 40}ms"` : ''
        const plate = (x) => `<g${fresh}><rect x="${x}" y="${cy - h / 2}" width="${pw}" height="${h}" rx="2.5" fill="${c}" stroke="rgba(0,0,0,.28)" stroke-width="1"/><rect x="${x + 2}" y="${cy - h / 2 + 4}" width="1.6" height="${h - 8}" rx=".8" fill="rgba(255,255,255,.28)"/></g>`
        s += plate(xl) + plate(xr)
        xr += pw + 1.5
      })
    } else if (kind === 'dumbbell') {
      const k = clamp(w / (unit === 'kg' ? 50 : 110), 0.1, 1), hh = 34 + k * 46, hw = 14 + k * 16
      s += `<rect x="120" y="${cy - 4}" width="100" height="8" rx="4" fill="#9aa0a8"/>`
      for (const x of [120 - hw, 220]) s += `<rect class="pl" x="${x}" y="${cy - hh / 2}" width="${hw}" height="${hh}" rx="6" fill="#3a3f46" stroke="#c6f432" stroke-width="1.5"/>`
      s += `<text x="170" y="${cy - 14}" text-anchor="middle" font-size="13" font-weight="800" fill="#9aa092">PER HAND</text>`
    } else if (kind === 'machine') {
      const n = 14, pin = clamp(Math.round((w / (unit === 'kg' ? 150 : 330)) * n), 1, n)
      for (let i = 0; i < n; i++) s += `<rect x="${W / 2 - 60}" y="${10 + i * 6}" width="120" height="5" rx="1.5" fill="${i < pin ? '#c6f432' : '#3a3f46'}" opacity="${i < pin ? 1 : 0.9}"/>`
      s += `<rect x="${W / 2 + 64}" y="${10 + (pin - 1) * 6 - 1}" width="26" height="7" rx="3.5" fill="#e5383b"/><rect x="${W / 2 - 3}" y="4" width="6" height="${pin * 6 + 6}" fill="#8b9198" opacity=".7"/>`
    } else {
      s += `<rect x="70" y="16" width="200" height="8" rx="4" fill="#9aa0a8"/><circle cx="170" cy="40" r="9" fill="#c6f432"/><path d="M150 24v12M190 24v12M170 49v26M170 75l-14 20M170 75l14 20M152 36l18 13 18-13" stroke="#c6f432" stroke-width="5" stroke-linecap="round" fill="none"/>`
    }
    return s + '</svg>'
  }
  function loadText(kind, w) {
    const P = PLATES[unit]
    if (kind === 'barbell') {
      const { out, rest, under } = plateSplit(w)
      if (under) return `Lighter than the ${P.bar} ${unit} bar`
      if (!out.length) return `Empty bar · ${P.bar} ${unit}`
      const g = []; out.forEach(([v]) => { const l = g[g.length - 1]; if (l && l[0] === v) l[1]++; else g.push([v, 1]) })
      return `${P.bar} ${unit} bar + ${g.map(([v, n]) => (n > 1 ? `${n}×${nf1.format(v)}` : nf1.format(v))).join(' + ')} per side${rest > 0 ? ` (+${nf1.format(rest * 2)} ${unit} off-plate)` : ''}`
    }
    if (kind === 'dumbbell') return `${nf1.format(w)} ${unit} in each hand`
    if (kind === 'machine') return `Stack set to ${nf1.format(w)} ${unit}`
    return w > 0 ? `Bodyweight + ${nf1.format(w)} ${unit} added` : 'Bodyweight · add load with +'
  }
  function openSet(sid, xi, si) {
    const s = sessions.get(sid); if (!s) return
    const e = s.ex[xi]; if (!e) return
    const ex = exById(e.x), edit = si != null && e.s[si]
    const g = edit ? { w: setW(e.s[si]), r: e.s[si].r } : nextGuess(s, xi)
    SS = { sid, xi, si: edit ? si : null, w: g.w, r: g.r, kind: ex.k, x: e.x, prevN: 0 }
    const st = D.ex.get(e.x), prev = D.prev.get(sid + '|' + e.x)
    const chipsW = []
    if (prev?.s?.length) { const z = prev.s[0]; chipsW.push([setW(z), z.r, 'Last']) }
    if (st?.bestSet) chipsW.push([setW(st.bestSet), st.bestSet.r, 'Best'])
    if (ex.k === 'barbell') chipsW.push([PLATES[unit].bar, null, 'Bar'])
    const step = PLATES[unit].step
    openSheet(`${shd(`${esc((MUSCLE[ex.m] || MUSCLE.core)[0])} · Set ${edit ? si + 1 : e.s.length + 1}`, esc(ex.name))}
      <div class="sb"><div class="viz"></div><div class="load"></div>
      <div class="fld"><label>${ex.k === 'body' ? 'Added' : 'Weight'}</label><div class="stp"><button data-act="w" data-d="${-step}" aria-label="Less weight">${ic(I.minus)}</button><div class="num"><input class="win" inputmode="decimal" enterkeyhint="done" aria-label="Weight in ${unit}"><em>${unit}</em></div><button data-act="w" data-d="${step}" aria-label="More weight">${ic(I.plus)}</button></div></div>
      <div class="chips">${chipsW.map(([w, r, l]) => `<button class="chip" data-act="wset" data-w="${w}" ${r ? `data-r="${r}"` : ''}><em>${l}</em>${nf1.format(w)}${r ? '×' + r : ''}</button>`).join('')}${[step * 2, step * 4].map((d) => `<button class="chip" data-act="w" data-d="${d}">+${nf1.format(d)}</button>`).join('')}</div>
      <div class="fld"><label>Reps</label><div class="stp"><button data-act="r" data-d="-1" aria-label="Fewer reps">${ic(I.minus)}</button><div class="num"><input class="rin" inputmode="numeric" enterkeyhint="done" aria-label="Reps"></div><button data-act="r" data-d="1" aria-label="More reps">${ic(I.plus)}</button></div></div>
      <div class="chips">${[1, 3, 5, 8, 10, 12].map((r) => `<button class="chip" data-act="rset" data-r="${r}">${r}</button>`).join('')}</div>
      <div class="readout"></div>
      <button class="save" data-act="set-save">${ic(I.check)}${edit ? 'Save changes' : 'Log set'}</button>
      ${edit ? `<button class="del" data-act="set-del">${ic(I.trash)}Delete set</button>` : ''}</div>`, (sh) => {
      const wi = sh.querySelector('.win'), ri = sh.querySelector('.rin')
      wi.value = nf1.format(SS.w).replace(/,/g, ''); ri.value = String(SS.r)
      wi.addEventListener('input', () => { const v = parseFloat(wi.value.replace(',', '.')); if (isFinite(v)) { SS.w = clamp(v, 0, 2000); updSet(false) } })
      ri.addEventListener('input', () => { const v = parseInt(ri.value, 10); if (isFinite(v)) { SS.r = clamp(v, 1, 100); updSet(false) } })
      sh.querySelectorAll('.stp .num').forEach((n) => n.addEventListener('click', () => n.querySelector('input')?.focus()))
      for (const el of [wi, ri]) { el.addEventListener('focus', () => { try { el.select() } catch {} }); el.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') el.blur() }) }
      updSet(true)
    })
    onSheetClose = () => { SS = null }
  }
  function updSet(writeInputs) {
    if (!SS) return
    const sh = layer.querySelector('.sheet'); if (!sh) return
    const n = SS.kind === 'barbell' ? plateSplit(SS.w).out.length : 0
    sh.querySelector('.viz').innerHTML = vizSvg(SS.kind, SS.w, SS.prevN)
    SS.prevN = n
    sh.querySelector('.load').textContent = loadText(SS.kind, SS.w)
    if (writeInputs) { sh.querySelector('.win').value = String(SS.w); sh.querySelector('.rin').value = String(SS.r) }
    for (const el of sh.querySelectorAll('.stp input')) el.style.width = Math.max(1.2, el.value.length * 0.62 + 0.25) + 'em'
    sh.querySelectorAll('[data-act=rset]').forEach((b) => b.classList.toggle('on', Number(b.dataset.r) === SS.r))
    // live PR check against every OTHER set of this lift
    const kg = toKg(SS.w, unit), body = SS.kind === 'body', e1 = body ? null : e1rm(kg, SS.r)
    let best = 0, heavy = 0, reps = 0, n0 = 0
    for (const s of sessions.values()) s.ex.forEach((e, xi) => { if (e.x !== SS.x) return; e.s.forEach((z, si) => { if (s.id === SS.sid && xi === SS.xi && si === SS.si) return; n0++; const k2 = toKg(z.w, z.u), q = e1rm(k2, z.r); if (q != null && q > best) best = q; if (k2 > heavy) heavy = k2; if (z.r > reps) reps = z.r }) })
    const ro = sh.querySelector('.readout'), sv = sh.querySelector('.save')
    let hot = false, txt
    if (body) { const hv = n0 > 0 && kg > 0 && kg > heavy + 0.05; hot = hv || (n0 > 0 && SS.r > reps); txt = hv ? `Heaviest ever <b>+${fmtW(kg)} ${unit}</b>` : hot ? `New rep record <b>${SS.r} reps</b>` : `Most reps <b>${reps || '—'}</b>` }
    else if (!n0) txt = e1 ? `Est. one-rep max <b>${fmtE(e1)} ${unit}</b>` : 'First set — sets your baseline'
    else if (e1 != null && e1 > best + 0.05) { hot = true; txt = `PR pace · e1RM <b>${fmtE(e1)} ${unit}</b> <span style="color:var(--act);font-weight:800">+${nf0.format(Math.max(1, fromKg(e1 - best)))}</span>` }
    else if (kg > heavy + 0.05) { hot = true; txt = `Heaviest ever <b>${fmtW(kg)} ${unit}</b>` }
    else txt = e1 ? `e1RM <b>${fmtE(e1)}</b> · best ${fmtE(best)} ${unit}` : `Best e1RM <b>${fmtE(best)} ${unit}</b>`
    ro.className = 'readout' + (hot ? ' hot' : '')
    ro.innerHTML = `<span class="l">${txt}</span>${hot ? `<span class="prb">${ic(I.bolt)}PR</span>` : ''}`
    sv.classList.toggle('lm', hot)
  }
  async function saveSet() {
    const ss = SS
    if (!ss) return
    const s = sessions.get(ss.sid); if (!s) return closeSheet()
    const e = s.ex[ss.xi]; if (!e) return closeSheet()
    const z = { w: Math.round(ss.w * 100) / 100, u: unit, r: Math.round(ss.r), at: Date.now() }
    const isNew = ss.si == null, xi = ss.xi
    const before = D.prs.length
    if (isNew) e.s.push(z); else e.s[ss.si] = { ...e.s[ss.si], w: z.w, u: z.u, r: z.r }
    closeSheet()
    derive()
    const si = isNew ? e.s.length - 1 : ss.si
    const flag = D.pr.get(`${s.id}|${xi}|${si}`)
    paint(false)
    const card = view.querySelector(`.exc[data-xi="${xi}"]`)
    if (isNew && card) card.querySelectorAll('.srow')[e.s.length - 1]?.classList.add('new')
    if (isNew && flag && D.prs.length > before) {
      const row = card?.querySelectorAll('.srow')[si], r = (row || card)?.getBoundingClientRect(), ar = app.getBoundingClientRect()
      burst(r ? r.right - ar.left - 50 : app.clientWidth / 2, r ? clamp(r.top - ar.top + r.height / 2, 120, app.clientHeight - 80) : app.clientHeight / 2)
      toast(`${prLabel(flag) === 'PR' ? 'New PR' : prLabel(flag)} — ${exById(e.x).name} ${fmtSetFor(e.x, z)}`, { pr: true, ms: 3600 })
    }
    if (isNew) startRest(Number(ctx.state?.restDur) || REST)
    await saveSession(s)
  }
  async function delSet() {
    if (!SS || SS.si == null) return
    const s = sessions.get(SS.sid), xi = SS.xi, si = SS.si
    const z = s.ex[xi].s.splice(si, 1)[0]
    closeSheet(); derive(); paint(false)
    await saveSession(s)
    toast('Set deleted', { action: async () => { s.ex[xi].s.splice(si, 0, z); derive(); paint(false); await saveSession(s) } })
  }

  // Exercise picker
  function openPicker(sid) {
    const s = sessions.get(sid); if (!s) return
    const used = new Set(s.ex.map((e) => e.x))
    const recent = [...D.ex.values()].filter((x) => x.last).sort((a, b) => b.last.d.localeCompare(a.last.d)).slice(0, 5).map((x) => x.x)
    const row = (ex) => `<button class="pk${used.has(ex.id) ? ' in' : ''}" data-act="pick" data-x="${esc(ex.id)}"><span class="mdot" style="background:${(MUSCLE[ex.m] || MUSCLE.core)[1]}"></span><b>${esc(ex.name)}</b><small>${used.has(ex.id) ? 'added' : KIND[ex.k]}</small>${used.has(ex.id) ? ic(I.check) : ic(I.plus)}</button>`
    const body = (q) => {
      q = q.trim().toLowerCase()
      const all = allEx()
      if (q) {
        const hit = all.filter((e) => e.name.toLowerCase().includes(q))
        return hit.map(row).join('') + (hit.some((e) => e.name.toLowerCase() === q) ? '' : `<div class="pk-h">Create a new lift</div><div class="kinds">${Object.entries(KIND).map(([k, l]) => `<button class="chip" data-act="newx" data-k="${k}">+ ${esc(l)}</button>`).join('')}</div>`)
      }
      let h = recent.length ? `<div class="pk-h">Recent</div>${recent.map((x) => row(exById(x))).join('')}` : ''
      for (const m of Object.keys(MUSCLE)) { const l = all.filter((e) => e.m === m); if (l.length) h += `<div class="pk-h">${MUSCLE[m][0]}</div>${l.map(row).join('')}` }
      return h
    }
    openSheet(`${shd(esc(s.t), 'Add exercise')}<div class="sb"><div class="srch">${ic(I.search)}<input class="q" placeholder="Search or name a new lift" enterkeyhint="search" autocomplete="off"></div><div class="pkl">${body('')}</div></div>`, (sh) => {
      const q = sh.querySelector('.q'), pl = sh.querySelector('.pkl')
      q.addEventListener('input', () => { pl.innerHTML = body(q.value) })
    })
    onSheetClose = null
    layer.dataset.sid = sid
  }
  async function pick(x) {
    const s = sessions.get(layer.dataset.sid); if (!s) return
    if (s.ex.some((e) => e.x === x)) return toast('Already in this workout')
    s.ex.push({ x, s: [] })
    closeSheet(); derive(); paint(false)
    setTimeout(() => { const c = view.querySelector(`.exc[data-xi="${s.ex.length - 1}"]`); if (c) { c.classList.add('fresh'); c.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' }); setTimeout(() => c.classList.remove('fresh'), 1400) } }, 40)
    await saveSession(s)
  }
  async function newLift(k) {
    const q = layer.querySelector('.q'); const name = (q?.value || '').trim().slice(0, 40)
    if (!name) return
    const id = 'c-' + uid(), m = k === 'body' ? 'core' : 'arms'
    const ex = { id, name: name[0].toUpperCase() + name.slice(1), m, k }
    customEx.set(id, ex)
    await safePut('ex:' + id, ex)
    pick(id)
  }

  // Exercise detail
  function openEx(x) {
    const st = D.ex.get(x), ex = exById(x)
    if (!st || !st.n) return
    const bodyOnly = ex.k === 'body'
    const ser = st.series.slice(-24)
    const cw = 340, chh = 150
    let chart = ''
    if (ser.length >= 2) {
      const lo = Math.min(...ser.map((p) => p.v)) * 0.96, hi = Math.max(...ser.map((p) => p.v)) * 1.02, span = hi - lo || 1
      const pts = ser.map((p, i) => [8 + (i * (cw - 16)) / (ser.length - 1), 10 + (1 - (p.v - lo) / span) * (chh - 30)])
      let run = 0
      const isPr = ser.map((p) => { const r = p.v > run + 0.05 && run > 0; run = Math.max(run, p.v); return r })
      const dd = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('')
      chart = `<div class="chartbox" style="height:${chh}px" data-ser='${esc(JSON.stringify(ser.map((p, i) => [pts[i][0], pts[i][1], p.d, p.v])))}'><svg viewBox="0 0 ${cw} ${chh}" preserveAspectRatio="none" style="height:${chh}px"><defs><linearGradient id="gla" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#c6f432" stop-opacity=".45"/><stop offset="1" stop-color="#c6f432" stop-opacity="0"/></linearGradient></defs>
        <path d="${dd}L${pts[pts.length - 1][0]} ${chh - 14}L${pts[0][0]} ${chh - 14}Z" fill="url(#gla)"/><path d="${dd}" fill="none" stroke="var(--act)" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
        ${pts.map((p, i) => (isPr[i] ? `<circle cx="${p[0]}" cy="${p[1]}" r="4.5" fill="var(--lime)" stroke="var(--tx)" stroke-width="1.5"/>` : '')).join('')}<line class="cur" x1="0" x2="0" y1="6" y2="${chh - 14}" stroke="var(--mu)" stroke-dasharray="3 3" opacity="0"/></svg>
        <span style="position:absolute;left:0;bottom:-2px;font-size:11px;font-weight:750;color:var(--mu)">${esc(fmtMonD.format(parseKey(ser[0].d)))}</span><span style="position:absolute;right:0;bottom:-2px;font-size:11px;font-weight:750;color:var(--mu)">${esc(fmtMonD.format(parseKey(ser[ser.length - 1].d)))}</span></div>`
    }
    const hist = [...D.list].reverse().filter((s) => s.ex.some((e) => e.x === x && e.s.length)).slice(0, 8)
    const last = ser[ser.length - 1]
    openSheet(`${shd(`${esc((MUSCLE[ex.m] || MUSCLE.core)[0])} · ${KIND[ex.k]}`, esc(ex.name))}<div class="sb">
      <div class="readw ex-read"><b>${bodyOnly ? `${st.reps}<em>reps</em>` : st.bestSet ? `${fmtE(st.best)}<em>${unit}</em>` : `${fmtW(st.heavy)}<em>${unit}</em>`}</b><span>${bodyOnly ? 'most reps in a set' : st.bestSet ? 'best e1RM · ' + esc(fmtSetFor(x, st.bestSet)) + ' on ' + esc(fmtMonD.format(parseKey(st.bestSet.d))) : 'heaviest set'}</span></div>
      ${chart || '<p class="fine">Log this lift in another workout to see the trend.</p>'}
      <div class="trio"><div><small>${bodyOnly ? 'Most added' : 'Heaviest'}</small><b>${st.heavy > 0 ? (bodyOnly ? '+' : '') + fmtW(st.heavy) + ' ' + unit : 'BW'}</b></div><div><small>Sessions</small><b>${st.sessions}</b></div><div><small>Sets</small><b>${st.n}</b></div></div>
      <div class="pk-h" style="margin-top:16px">Recent sessions</div>
      <div class="list" style="box-shadow:none;border:1px solid var(--hair)">${hist.map((s) => { const sets = s.ex.filter((e) => e.x === x).flatMap((e) => e.s); return `<div class="row" style="min-height:54px"><span class="mid"><span class="l1" style="font-size:14.5px"><span>${esc(dayLabel(s.d))}</span></span><span class="l2">${esc(sets.map((z) => fmtSetFor(x, z).replace(' × ', '×')).join('  ·  '))}</span></span></div>` }).join('')}</div>
      <p class="fine">${last ? 'Drag across the chart to read any session.' : ''}</p></div>`, (sh) => {
      const box = sh.querySelector('.chartbox'); if (!box) return
      const data = JSON.parse(box.dataset.ser), rd = sh.querySelector('.ex-read'), cur = box.querySelector('.cur'), keep = rd.innerHTML
      const at = (ev) => { const r = box.getBoundingClientRect(), px = ((ev.clientX - r.left) / r.width) * cw; let b = data[0]; for (const p of data) if (Math.abs(p[0] - px) < Math.abs(b[0] - px)) b = p; cur.setAttribute('x1', b[0]); cur.setAttribute('x2', b[0]); cur.setAttribute('opacity', '1'); rd.innerHTML = `<b>${bodyOnly ? `${b[3]}<em>reps</em>` : `${fmtE(b[3])}<em>${unit}</em>`}</b><span>${esc(dayLabel(b[2]))}</span>` }
      box.addEventListener('pointerdown', (ev) => { at(ev); box.setPointerCapture?.(ev.pointerId) })
      box.addEventListener('pointermove', (ev) => { if (ev.buttons || ev.pointerType === 'touch') at(ev) })
      const end = () => { cur.setAttribute('opacity', '0'); rd.innerHTML = keep }
      box.addEventListener('pointerup', end); box.addEventListener('pointercancel', end)
    })
  }

  // Session detail
  function openSession(sid) {
    const s = sessions.get(sid); if (!s) return
    const mins = s.end && s.start ? Math.round((s.end - s.start) / 60000) : 0
    openSheet(`${shd(`${esc(dayLabel(s.d))}${mins ? ` · ${mins} min` : ''}`, esc(s.t))}<div class="sb">
      <div class="trio" style="margin-top:4px"><div><small>Volume</small><b>${fmtVol(s._vol)} ${unit}</b></div><div><small>Sets</small><b>${s._sets}</b></div><div><small>PRs</small><b style="color:${s._prs ? 'var(--act)' : 'inherit'}">${s._prs}</b></div></div>
      ${s.ex.map((e, xi) => (e.s.length ? `<div class="pk-h" style="margin-top:14px;display:flex;align-items:center;gap:7px"><span style="width:8px;height:8px;border-radius:50%;background:${mColor(e.x)}"></span>${esc(exById(e.x).name)}</div>${e.s.map((z, si) => { const f = D.pr.get(`${s.id}|${xi}|${si}`); return `<button class="srow" style="padding:4px 2px" data-act="edit-set" data-sid="${s.id}" data-xi="${xi}" data-si="${si}"><span class="n">${si + 1}</span><span class="v">${exById(e.x).k === 'body' && toKg(z.w, z.u) <= 0 ? `BW<span class="x">×</span>${z.r}` : setLine(z)}</span>${f ? prBadge(f) : ''}</button>` }).join('')}` : '')).join('')}
      ${s.d === todayKey() && s.end ? `<button class="save" data-act="resume" data-sid="${s.id}" style="margin-top:16px">${ic(I.redo)}Resume workout</button>` : ''}
      <button class="del" data-act="del-session" data-sid="${s.id}">${ic(I.trash)}Delete workout</button></div>`)
  }

  // ───────────────────────── actions ─────────────────────────
  async function startWorkout(tplId) {
    const p = TPL.find((t) => t.id === tplId)
    const s = { id: uid(), d: todayKey(), t: p ? p.t : 'Workout', start: Date.now(), end: null, ex: (p ? p.ex : []).map((x) => ({ x, s: [] })), at: Date.now() }
    sessions.set(s.id, s); tab = 'today'; ctx.setState?.({ tab })
    derive(); paint(true)
    await saveSession(s)
    if (!p) openPicker(s.id)
  }
  async function finish() {
    const a = D.active; if (!a) return
    if (!a._sets) { sessions.delete(a.id); derive(); paint(true); await safeDel('session:' + a.id); return toast('Empty workout discarded') }
    a.ex = a.ex.filter((e) => e.s.length)
    a.end = Date.now(); restEnd = 0; ctx.setState?.({ restEnd: 0 })
    const prs = a._prs, vol = a._vol, sets = a._sets
    derive(); paint(true)
    if (prs) burst(app.clientWidth / 2, 200, 110)
    toast(`${a.t} saved · ${sets} sets · ${fmtVol(vol)} ${unit}${prs ? ` · ${prs} PR${prs > 1 ? 's' : ''}` : ''}`, { pr: !!prs, ms: 4000 })
    await saveSession(a)
  }
  async function clearExamples() {
    const ex = [...sessions.values()].filter((s) => s.sample)
    ex.forEach((s) => sessions.delete(s.id))
    restEnd = 0; ctx.setState?.({ restEnd: 0 })
    derive(); paint(true)
    toast('Examples cleared', { action: async () => { ex.forEach((s) => sessions.set(s.id, s)); derive(); paint(true); await Promise.all(ex.map((s) => safePut('session:' + s.id, stripSession(s)))) } })
    await Promise.all(ex.map((s) => safeDel('session:' + s.id)))
  }

  app.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-act]'); if (!b || !app.contains(b)) return
    const a = b.dataset.act, d = b.dataset
    try {
      if (a === 'tab') { if (tab !== d.t) { tab = d.t; selWeek = -1; ctx.setState?.({ tab }); paint(true) } }
      else if (a === 'unit') { if (unit !== d.u) { unit = d.u; paint(false); await safePut('settings', { unit }) } }
      else if (a === 'close') closeSheet()
      else if (a === 'toast') { const f = toastAct; toastEl.classList.remove('on'); toastAct = null; await f?.() }
      else if (a === 'start') startWorkout(d.tpl)
      else if (a === 'finish') finish()
      else if (a === 'add-ex') openPicker(d.sid)
      else if (a === 'pick') { if (!b.classList.contains('in')) pick(d.x) }
      else if (a === 'newx') newLift(d.k)
      else if (a === 'rm-ex') { const s = D.active; if (s) { s.ex.splice(Number(d.xi), 1); derive(); paint(false); await saveSession(s) } }
      else if (a === 'add-set') openSet(d.sid, Number(d.xi), null)
      else if (a === 'edit-set') { const fromSheet = !!b.closest('.sheet'); if (fromSheet) { closeSheet(); setTimeout(() => openSet(d.sid, Number(d.xi), Number(d.si)), 330) } else openSet(d.sid, Number(d.xi), Number(d.si)) }
      else if (a === 'w') { if (SS) { SS.w = clamp(roundW(SS.w + Number(d.d)), 0, 2000); updSet(true) } }
      else if (a === 'r') { if (SS) { SS.r = clamp(SS.r + Number(d.d), 1, 100); updSet(true) } }
      else if (a === 'wset') { if (SS) { SS.w = Number(d.w); if (d.r) SS.r = Number(d.r); updSet(true) } }
      else if (a === 'rset') { if (SS) { SS.r = Number(d.r); updSet(true) } }
      else if (a === 'set-save') saveSet()
      else if (a === 'set-del') delSet()
      else if (a === 'rest-add') { restEnd = Math.max(Date.now(), restEnd) + 30000; ctx.setState?.({ restEnd, restDur: Math.round((restEnd - Date.now()) / 1000) }); tick() }
      else if (a === 'rest-skip') { restEnd = 0; ctx.setState?.({ restEnd: 0 }); tick() }
      else if (a === 'exd') openEx(d.x)
      else if (a === 'session') openSession(d.sid)
      else if (a === 'wk') { selWeek = Number(d.wi); paint(false) }
      else if (a === 'resume') { const s = sessions.get(d.sid); if (s) { s.end = null; closeSheet(); tab = 'today'; derive(); paint(true); await saveSession(s) } }
      else if (a === 'del-session') {
        const s = sessions.get(d.sid); if (!s) return
        sessions.delete(s.id); closeSheet(); derive(); paint(false)
        toast(`${s.t} deleted`, { action: async () => { sessions.set(s.id, s); derive(); paint(false); await saveSession(s) } })
        await safeDel('session:' + s.id)
      }
      else if (a === 'clear-ex') clearExamples()
      else if (a === 'example') addSamples()
      else if (a === 'retry') load()
    } catch (err) { toast('Something went wrong — try again') }
  })

  // ───────────────────────── lifecycle ─────────────────────────
  const offTheme = ctx.onThemeChange?.(() => { applyVars(); if (D) paint(false) })
  const offPause = ctx.onPause?.(() => { cancelAnimationFrame(raf); raf = 0; clearInterval(iv); iv = 0 })
  const offResume = ctx.onResume?.(() => { kick(); if (D) { derive(); paint(false) } })
  cleanups.push(() => { try { offTheme?.() } catch {} try { offPause?.() } catch {} try { offResume?.() } catch {} })

  async function load() {
    paintChrome()
    view.className = 'view'
    view.innerHTML = `<div class="sk" style="height:250px;margin-top:12px"></div><div class="sk" style="height:150px;margin-top:12px"></div><div class="sk" style="height:150px;margin-top:12px"></div>`
    try {
      const rows = await ctx.store.list()
      if (!alive) return
      sessions.clear(); customEx.clear(); meta = null
      for (const { key, value } of rows || []) {
        if (key.startsWith('session:') && validSession(value)) sessions.set(value.id, cleanSession(value))
        else if (key.startsWith('ex:') && value && value.id && value.name) customEx.set(value.id, { id: String(value.id), name: String(value.name).slice(0, 40), m: MUSCLE[value.m] ? value.m : 'core', k: KIND[value.k] ? value.k : 'machine' })
        else if (key === 'settings' && value) unit = value.unit === 'kg' ? 'kg' : 'lb'
        else if (key === 'meta') meta = value
      }
      if (!rows?.some((r) => r.key === 'settings')) unit = 'lb'
      if (!meta?.seeded && !sessions.size) {
        derive()
        await addSamples()
        safePut('meta', { seeded: true })
        meta = { seeded: true }
        return
      }
      derive(); paint(true)
    } catch (e) {
      if (!alive) return
      view.innerHTML = `<div class="err"><b>Couldn't load your workouts</b><p>${esc(e?.message || 'The storage did not answer.')}</p><button class="cta" data-act="retry">Retry</button></div>`
    }
  }
  await load()
}
