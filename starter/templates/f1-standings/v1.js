// nexow:mobile-ready
// F1 Standings — the current Formula 1 season from the Jolpica Ergast mirror (keyless, read
// through ctx.data.http): a broadcast-style "next Grand Prix" card with five start lights that
// come on as lights-out approaches and a live countdown, the drivers' timing tower (leader /
// interval gaps, title-fight maths), the constructors' table, the season calendar with winners,
// a driver sheet (round-by-round finishes + points build-up) and full race results.
// Storage: ctx.store `follow` → { driverId, code, at } (the driver you follow).
// ctx.state: UI prefs (tab, gap mode, schedule open) and `snap`, the last good snapshot used as
// an offline fallback. The countdown keeps the race start timestamp, never a decrementing counter.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'f1s'
  root.innerHTML = ''

  // ── Constants & helpers ───────────────────────────────────────────────────
  const LOC = 'en-US'
  const API = 'https://api.jolpi.ca/ergast/f1'
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const NUM = new Intl.NumberFormat(LOC)
  const ord = (n) => { const s = ['th', 'st', 'nd', 'rd']; const v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]) }
  const DAY = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const WDT = new Intl.DateTimeFormat(LOC, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
  const WDD = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const TIME = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const pad = (n) => String(n).padStart(2, '0')
  const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60e3); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : DAY.format(new Date(ms)) }
  const range = (a, b) => { const A = new Date(a); const B = new Date(b); return A.getMonth() === B.getMonth() ? `${DAY.format(A)}–${B.getDate()}` : `${DAY.format(A)} – ${DAY.format(B)}` }
  const svg = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const I = {
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.85L12 16.9l-5.25 2.75 1-5.85L3.5 9.7l5.9-.9z"/>',
    chev: '<path d="M6 9l6 6 6-6"/>',
    right: '<path d="M9 6l6 6-6 6"/>',
    flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
    cloud: '<path d="M7 18h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.2 4.4 4.4 0 0 0 7 18z"/><path d="M4 4l16 16"/>',
    up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    down: '<path d="M12 5v14M6 13l6 6 6-6"/>'
  }
  // Team colours (a fixed palette — not official brand assets); unknown teams get a hashed hue.
  const TEAM = { mercedes: '#00c2a8', ferrari: '#e8102e', mclaren: '#ff8000', red_bull: '#3a6fd8', rb: '#6c8cff', racing_bulls: '#6c8cff', alpine: '#ff5fa8', haas: '#9aa1a8', audi: '#d0102f', sauber: '#3ccf5a', kick_sauber: '#3ccf5a', williams: '#29a8ff', aston_martin: '#1f9a6c', cadillac: '#c9a24a' }
  const teamColor = (id) => { if (TEAM[id]) return TEAM[id]; let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h} 62% 50%)` }
  const cleanTeam = (n) => String(n || '').replace(/\s+F1 Team$/i, '').replace(/^RB$/, 'Racing Bulls')
  const shortGP = (n) => String(n || '').replace(/\s+Grand Prix\b/i, ' GP')
  const RACE_PTS = 25
  const SPRINT_PTS = 8
  const SESS = [['FirstPractice', 'Practice 1', 60], ['SecondPractice', 'Practice 2', 60], ['ThirdPractice', 'Practice 3', 60], ['SprintQualifying', 'Sprint Qualifying', 45], ['Sprint', 'Sprint', 60], ['Qualifying', 'Qualifying', 60]]

  // ── State ─────────────────────────────────────────────────────────────────
  const st = ctx.state || {}
  let tab = ['drivers', 'teams', 'calendar'].includes(st.tab) ? st.tab : 'drivers'
  let gapMode = st.gap === 'int' ? 'int' : 'lead'
  let schedOpen = !!st.sched
  let D = null // drivers { season, round, rows }
  let T = null // teams { rows }
  let S = null // schedule { season, races }
  let L = null // last race podium { round, name, rows }
  let W = null // round → winner
  let teamOf = {} // driverId → current constructorId
  let wState = 'idle'
  let follow = null
  let stale = false
  let snapAt = 0
  let lastFetch = 0
  let loading = false
  let errMsg = ''
  let alive = true
  const secErr = {}
  const detailCache = new Map()
  const resultCache = new Map()
  // The snapshot keeps sessions as [key, t, tbc] so the whole season stays a few KB.
  const LBL = Object.fromEntries([...SESS.map(([k, l, d]) => [k, [l, d]]), ['Race', ['Grand Prix', 120]]])
  const packS = (x) => x && { season: x.season, races: x.races.map(({ sessions, ...r }) => ({ ...r, ss: sessions.map((q) => [q.key, q.t, q.tbc ? 1 : 0]) })) }
  const unpackS = (x) => x && { season: x.season, races: (x.races || []).map(({ ss, ...r }) => ({ ...r, sessions: (ss || []).filter((q) => LBL[q[0]]).map(([key, t, tbc]) => ({ key, t, tbc: !!tbc, label: LBL[key][0], dur: LBL[key][1] })) })) }
  try {
    if (st.snap && st.snap.D) { D = st.snap.D; T = st.snap.T || null; S = unpackS(st.snap.S) || null; L = st.snap.L || null; teamOf = st.snap.teamOf || {}; snapAt = st.snap.at || 0; stale = true }
  } catch { D = T = S = L = null; stale = false }
  const savePrefs = () => { try { ctx.setState({ tab, gap: gapMode, sched: schedOpen, snap: ctx.state?.snap }) } catch {} }

  // ── Timers + the one rAF loop (number tweens only; idle when nothing moves) ─
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn() }, ms); timers.add(t); return t }
  const tweens = new Map()
  let raf = 0
  function loop(now) {
    for (const [k, t] of tweens) {
      if (!t.start) t.start = now
      const p = Math.min(1, (now - t.start) / t.dur)
      t.apply(t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3)))
      if (p >= 1) tweens.delete(k)
    }
    raf = tweens.size && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  function tween(key, from, to, apply, dur = 700) {
    if (reduced || ctx.paused || from === to) { tweens.delete(key); apply(to); return }
    tweens.set(key, { from, to, apply, dur, start: 0 })
    if (!raf) raf = requestAnimationFrame(loop)
  }
  function flushTweens() { for (const t of tweens.values()) t.apply(t.to); tweens.clear(); if (raf) cancelAnimationFrame(raf); raf = 0 }
  let tick = 0
  const startTick = () => { if (!tick && !ctx.paused) tick = setInterval(paintClock, 1000) }
  const stopTick = () => { if (tick) clearInterval(tick); tick = 0 }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.f1s{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important;touch-action:auto}
#root.f1s>#f1-app{overflow:hidden!important;min-height:0}
#root.f1s *{max-width:none!important;overflow-wrap:normal}
#root.f1s svg{max-height:none!important}
#root.f1s button{min-width:0;min-height:0;overflow-wrap:normal;font-size:inherit;font-family:inherit}
/* the reset above outranks plain #f1-app .x rules: restore their sizes */
#root.f1s #f1-app .row{min-height:52px}#root.f1s #f1-app .rnd{min-height:58px}#root.f1s #f1-app .fol{min-height:64px}#root.f1s #f1-app .nxs{min-height:44px}
#root.f1s #f1-app .btn{font-size:15px}#root.f1s #f1-app .fbtn{font-size:15.5px}#root.f1s #f1-app .chipbtn{font-size:13.5px}#root.f1s #f1-app .fol.ghost .chipbtn{font-size:13px}
#f1-app{--btn:#7c3aed;--acc:#7c3aed;--acc2:#a855f7;--red:#ff2a2a;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;
  color:var(--tx);background:var(--page);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#f1-app.light{--page:color-mix(in srgb,var(--tbg) 93%,#d9d2ee);--card:var(--tbg);--line:transparent;--hair:color-mix(in srgb,var(--tx) 7%,transparent);--shadow:0 1px 2px rgba(30,16,70,.06),0 10px 26px -12px rgba(30,16,70,.24);--accTx:#6d28d9;--soft:color-mix(in srgb,var(--tx) 5%,transparent);--mut:color-mix(in srgb,var(--tx) 54%,transparent)}
#f1-app.dark{--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 90%,#9b8cff);--line:color-mix(in srgb,#fff 9%,transparent);--hair:color-mix(in srgb,#fff 7%,transparent);--shadow:none;--acc:#a78bfa;--acc2:#c4b5fd;--accTx:#c4b5fd;--soft:color-mix(in srgb,#fff 6%,transparent);--mut:color-mix(in srgb,var(--tx) 56%,transparent)}
#f1-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;-webkit-tap-highlight-color:transparent}
#f1-app .pr{transition:transform .14s ease}
#f1-app .pr:active{transform:scale(.96)}
#f1-app .top{flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:12px 12px 8px 16px}
#f1-app .brand{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:1px}
#f1-app .brand b{font-size:21px;font-weight:900;letter-spacing:-.02em;line-height:1.1;font-style:italic;white-space:nowrap}
#f1-app .brand b i{color:var(--accTx)}
#f1-app .brand small{font-size:12.5px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#f1-app .ib{width:44px;height:44px;flex:0 0 44px;border-radius:50%;display:grid;place-items:center;color:var(--mut)}
#f1-app .ib.spin svg{animation:f1spin .9s linear infinite}
@keyframes f1spin{to{transform:rotate(360deg)}}
#f1-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:0 16px max(24px,env(safe-area-inset-bottom))}
#f1-app .prog{display:flex;gap:3px;margin:8px 0 12px;height:6px}
#f1-app .prog i{flex:1 1 0;border-radius:3px;background:var(--soft);position:relative}
#f1-app.light .prog i{background:color-mix(in srgb,var(--tx) 9%,transparent)}
#f1-app .prog i.d{background:color-mix(in srgb,var(--acc) 70%,transparent)}
#f1-app .prog i.n{background:var(--red);animation:f1pulse 1.6s ease-in-out infinite}
#f1-app .prog i.s::after{content:"";position:absolute;left:50%;top:-5px;width:3px;height:3px;margin-left:-1.5px;border-radius:50%;background:var(--mut)}
@keyframes f1pulse{50%{opacity:.35}}
/* hero: broadcast card, dark in both themes */
#f1-app .hero{position:relative;border-radius:24px;overflow:hidden;color:#f5f3ff;padding:16px 16px 14px;
  background:radial-gradient(120% 90% at 100% 0%,rgba(124,58,237,.42),transparent 60%),linear-gradient(160deg,#17131f 0%,#0b0a10 70%);box-shadow:0 14px 34px -16px rgba(40,10,90,.6)}
#f1-app.dark .hero{border:1px solid rgba(255,255,255,.08)}
#f1-app .hero::before{content:"";position:absolute;right:-30px;top:-30px;width:170px;height:170px;opacity:.07;transform:rotate(-12deg);
  background:conic-gradient(#fff 25%,transparent 0 50%,#fff 0 75%,transparent 0) 0 0/28px 28px;-webkit-mask:radial-gradient(circle at 70% 30%,#000 30%,transparent 72%);mask:radial-gradient(circle at 70% 30%,#000 30%,transparent 72%)}
#f1-app .hero::after{content:"";position:absolute;left:0;right:0;bottom:0;height:3px;background:linear-gradient(90deg,var(--red),#a855f7 60%,transparent)}
#f1-app .hk{position:relative;display:flex;align-items:center;gap:8px;font-size:11.5px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:rgba(245,243,255,.62)}
#f1-app .hk .rd{padding:3px 7px;border-radius:7px;background:rgba(255,255,255,.1);color:#fff;letter-spacing:.06em}
#f1-app .hk .sp{padding:3px 7px;border-radius:7px;background:#a855f7;color:#fff;letter-spacing:.06em}
#f1-app .hn{position:relative;margin:10px 0 2px;font-size:25px;line-height:1.08;font-weight:900;letter-spacing:-.02em;font-style:italic}
#f1-app .hc{position:relative;font-size:13.5px;color:rgba(245,243,255,.68);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#f1-app .lights{position:relative;display:flex;gap:7px;margin:14px 0 10px}
#f1-app .lt{flex:1 1 0;height:34px;border-radius:9px;background:#1d1a24;border:1px solid rgba(255,255,255,.06);display:flex;flex-direction:column;justify-content:space-evenly;align-items:center;padding:3px 0}
#f1-app .lt i{width:12px;height:12px;border-radius:50%;background:#2f2a37;transition:background .5s,box-shadow .5s}
#f1-app .lt.on i{background:var(--red);box-shadow:0 0 10px 2px rgba(255,42,42,.7)}
#f1-app .lt.go i{background:#25d366;box-shadow:0 0 10px 2px rgba(37,211,102,.6)}
#f1-app .cd{position:relative;display:flex;align-items:flex-end;gap:12px}
#f1-app .cd .u{display:flex;flex-direction:column;align-items:flex-start}
#f1-app .cd .u b{font-size:34px;line-height:1;font-weight:900;letter-spacing:-.03em;font-style:italic;min-width:1.2em}
#f1-app .cd .u:first-child b{min-width:0}
#f1-app .cd .u span{font-size:10.5px;letter-spacing:.14em;font-weight:800;color:rgba(245,243,255,.5);margin-top:4px}
#f1-app .cd .when{margin-left:auto;text-align:right;font-size:12.5px;color:rgba(245,243,255,.7);line-height:1.35;white-space:nowrap}
#f1-app .cd .when b{display:block;color:#fff;font-size:14px}
#f1-app .live{position:relative;font-size:30px;font-weight:900;font-style:italic;letter-spacing:-.02em;color:#25d366}
#f1-app .nxs{position:relative;margin-top:12px;display:flex;align-items:center;gap:10px;width:100%;min-height:44px;padding:8px 10px 8px 12px;border-radius:14px;background:rgba(255,255,255,.07);text-align:left}
#f1-app .nxs .t{flex:1 1 auto;min-width:0;font-size:13px;color:rgba(245,243,255,.72);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#f1-app .nxs .t b{color:#fff}
#f1-app .nxs svg{flex:0 0 auto;transition:transform .25s;color:rgba(245,243,255,.6)}
#f1-app .nxs.open svg{transform:rotate(180deg)}
#f1-app .wk{position:relative;display:grid;grid-template-rows:0fr;transition:grid-template-rows .3s ease}
#f1-app .wk.open{grid-template-rows:1fr}
#f1-app .wk>div{overflow:hidden}
#f1-app .ss{display:flex;align-items:center;gap:10px;padding:9px 4px 0;font-size:13.5px}
#f1-app .ss .dot{width:8px;height:8px;border-radius:50%;flex:0 0 8px;background:rgba(255,255,255,.22)}
#f1-app .ss.done{opacity:.45}
#f1-app .ss.next .dot{background:var(--red);box-shadow:0 0 8px rgba(255,42,42,.8)}
#f1-app .ss.race .n{font-weight:800}
#f1-app .ss .n{flex:1 1 auto;color:#fff}
#f1-app .ss .w{color:rgba(245,243,255,.66);white-space:nowrap}
/* cards */
#f1-app .card{background:var(--card);border-radius:22px;box-shadow:var(--shadow);border:1px solid var(--line);margin-top:12px}
#f1-app .fol{display:flex;align-items:center;gap:12px;padding:12px 14px;width:100%;text-align:left;min-height:64px}
#f1-app .fol .num{width:46px;height:46px;flex:0 0 46px;border-radius:14px;display:grid;place-items:center;font-weight:900;font-style:italic;font-size:19px;color:#fff;background:linear-gradient(150deg,var(--c),color-mix(in srgb,var(--c) 55%,#000))}
#f1-app .fol .m{flex:1 1 auto;min-width:0}
#f1-app .fol .m b{display:block;font-size:15.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#f1-app .fol .m span{font-size:12.5px;color:var(--mut);white-space:nowrap}
#f1-app .fol .p{text-align:right;white-space:nowrap}
#f1-app .fol .p b{display:block;font-size:22px;font-weight:900;font-style:italic;letter-spacing:-.02em}
#f1-app .fol .p span{font-size:12px;color:var(--mut)}
#f1-app .fol.ghost .num{background:var(--soft);color:var(--accTx)}
#f1-app .fol.ghost .m span{white-space:normal;display:block;line-height:1.3}
#f1-app .fol.ghost .num{width:40px;height:40px;flex-basis:40px;border-radius:12px}
#f1-app .fol.ghost .chipbtn{padding:0 12px;font-size:13px}
#f1-app .chipbtn{flex:0 0 auto;height:40px;padding:0 14px;border-radius:12px;background:var(--btn);color:#fff;font-size:13.5px;font-weight:800;white-space:nowrap}
#f1-app .pod{padding:14px 14px 12px}
#f1-app .sh{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin-bottom:10px}
#f1-app .sh b{font-size:12px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:var(--mut)}
#f1-app .sh span{font-size:13px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#f1-app .steps{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;align-items:end}
#f1-app .step{display:flex;flex-direction:column;align-items:center;gap:6px;min-width:0}
#f1-app .step .cd2{font-size:16px;font-weight:900;font-style:italic;letter-spacing:.02em}
#f1-app .step .tm{font-size:11px;color:var(--mut);white-space:nowrap}
#f1-app .step .blk{width:100%;border-radius:12px 12px 6px 6px;display:grid;place-items:center;color:#fff;font-weight:900;font-style:italic;font-size:22px;
  background:linear-gradient(180deg,var(--c),color-mix(in srgb,var(--c) 60%,#000));transform-origin:bottom;animation:f1rise .7s cubic-bezier(.2,.9,.25,1.2) both}
#f1-app .step:nth-child(1) .blk{height:56px;animation-delay:.12s}
#f1-app .step:nth-child(2) .blk{height:78px}
#f1-app .step:nth-child(3) .blk{height:42px;animation-delay:.22s}
@keyframes f1rise{from{transform:scaleY(.05);opacity:0}}
/* segmented tabs */
#f1-app .seg{position:sticky;top:0;z-index:5;margin:14px -16px 0;padding:8px 16px;background:color-mix(in srgb,var(--page) 86%,transparent);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px)}
#f1-app .seg>div{display:flex;padding:4px;border-radius:15px;background:var(--soft);position:relative}
#f1-app.light .seg>div{background:color-mix(in srgb,var(--tx) 7%,transparent)}
#f1-app .seg button{flex:1 1 0;height:38px;border-radius:11px;font-size:14px;font-weight:700;color:var(--mut);position:relative;z-index:1;white-space:nowrap;transition:color .2s}
#f1-app .seg button.on{color:var(--tx)}
#f1-app .seg .pill{position:absolute;top:4px;bottom:4px;left:4px;border-radius:11px;background:var(--card);box-shadow:0 1px 3px rgba(0,0,0,.12);transition:transform .32s cubic-bezier(.2,.9,.25,1)}
#f1-app.dark .seg .pill{background:color-mix(in srgb,var(--tbg) 78%,#9b8cff)}
#f1-app .meta{display:flex;align-items:center;gap:10px;margin:6px 2px 8px}
#f1-app .meta .tf{flex:1 1 auto;min-width:0;font-size:12.5px;color:var(--mut);line-height:1.35}
#f1-app .meta .tf b{color:var(--tx)}
#f1-app .mini{display:flex;flex:0 0 auto;padding:3px;border-radius:11px;background:var(--soft)}
#f1-app.light .mini{background:color-mix(in srgb,var(--tx) 7%,transparent)}
#f1-app .mini button{height:30px;padding:0 10px;border-radius:8px;font-size:12px;font-weight:800;color:var(--mut);white-space:nowrap}
#f1-app .mini button.on{background:var(--card);color:var(--tx);box-shadow:0 1px 2px rgba(0,0,0,.12)}
/* timing tower */
#f1-app .tower{padding:6px 0;overflow:hidden}
#f1-app .row{display:flex;align-items:center;gap:10px;width:100%;min-height:52px;padding:6px 12px 6px 10px;text-align:left;position:relative;animation:f1in .45s cubic-bezier(.2,.9,.25,1) both}
#f1-app .row+.row::before{content:"";position:absolute;left:58px;right:12px;top:0;height:1px;background:var(--hair)}
@keyframes f1in{from{opacity:0;transform:translateY(8px)}}
#f1-app .row .ps{width:28px;flex:0 0 28px;text-align:center;font-size:16px;font-weight:900;font-style:italic}
#f1-app .row .ps.p1{color:var(--accTx)}
#f1-app .row .bar{width:4px;flex:0 0 4px;height:30px;border-radius:2px;background:var(--c)}
#f1-app .row .who{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:3px}
#f1-app .row .who b{font-size:15px;font-weight:800;letter-spacing:.03em;display:flex;align-items:center;gap:6px;white-space:nowrap}
#f1-app .row .who b small{font-size:12.5px;font-weight:600;letter-spacing:0;color:var(--mut);overflow:hidden;text-overflow:ellipsis}
@media (max-width:374px){#f1-app .row .who b small .ln{display:none}}
#f1-app .row .who .tk{height:4px;border-radius:2px;background:var(--soft);overflow:hidden}
#f1-app.light .row .who .tk{background:color-mix(in srgb,var(--tx) 7%,transparent)}
#f1-app .row .who .tk i{display:block;height:100%;border-radius:2px;background:color-mix(in srgb,var(--c) 80%,transparent);transform-origin:left;animation:f1grow .8s cubic-bezier(.2,.9,.25,1) both}
@keyframes f1grow{from{transform:scaleX(0)}}
#f1-app .row .pt{flex:0 0 auto;text-align:right;min-width:84px}
#f1-app .row .pt b{display:block;font-size:15.5px;font-weight:800}
#f1-app .row .pt span{font-size:11.5px;color:var(--mut);white-space:nowrap}
#f1-app .row .tt{width:6px;height:6px;border-radius:50%;background:var(--acc2);flex:0 0 6px}
#f1-app .row.me{background:color-mix(in srgb,var(--acc) 9%,transparent)}
#f1-app .row .fs{color:#f5b301;display:inline-flex}
#f1-app .tagline{font-size:11.5px;color:var(--mut);text-align:center;margin:14px 10px 2px;line-height:1.45}
/* teams */
#f1-app .team{padding:12px 14px;position:relative;animation:f1in .45s cubic-bezier(.2,.9,.25,1) both}
#f1-app .team+.team::before{content:"";position:absolute;left:14px;right:14px;top:0;height:1px;background:var(--hair)}
#f1-app .team .l1{display:flex;align-items:center;gap:10px}
#f1-app .team .l1 .ps{width:22px;font-weight:900;font-style:italic;font-size:15px;text-align:center}
#f1-app .team .l1 .sw{width:12px;height:12px;border-radius:4px;background:var(--c);flex:0 0 12px}
#f1-app .team .l1 b{flex:1 1 auto;font-size:15px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#f1-app .team .l1 .pt{font-size:15.5px;font-weight:800;white-space:nowrap}
#f1-app .team .stk{display:flex;height:10px;margin:8px 0 6px 32px;border-radius:5px;overflow:hidden;background:var(--soft)}
#f1-app.light .team .stk{background:color-mix(in srgb,var(--tx) 6%,transparent)}
#f1-app .team .stk i{height:100%;background:var(--c);transform-origin:left;animation:f1grow .8s cubic-bezier(.2,.9,.25,1) both}
#f1-app .team .stk i+i{opacity:.55;border-left:2px solid var(--card)}
#f1-app .team .drv{margin-left:32px;font-size:12.5px;color:var(--mut);display:flex;gap:14px;white-space:nowrap}
#f1-app .team .drv b{color:var(--tx);font-weight:800}
/* calendar */
#f1-app .rnd{display:flex;align-items:center;gap:12px;width:100%;min-height:58px;padding:8px 12px;text-align:left;position:relative;animation:f1in .45s cubic-bezier(.2,.9,.25,1) both}
#f1-app .rnd+.rnd::before{content:"";position:absolute;left:62px;right:12px;top:0;height:1px;background:var(--hair)}
#f1-app .rnd .rn{width:38px;flex:0 0 38px;height:38px;border-radius:12px;display:grid;place-items:center;font-size:13px;font-weight:900;font-style:italic;background:var(--soft);color:var(--mut)}
#f1-app.light .rnd .rn{background:color-mix(in srgb,var(--tx) 6%,transparent)}
#f1-app .rnd.done .rn{background:color-mix(in srgb,var(--acc) 14%,transparent);color:var(--accTx)}
#f1-app .rnd.next{background:color-mix(in srgb,var(--red) 7%,transparent)}
#f1-app .rnd.next .rn{background:var(--red);color:#fff}
#f1-app .rnd .rm{flex:1 1 auto;min-width:0}
#f1-app .rnd .rm b{display:flex;align-items:center;gap:6px;font-size:15px;font-weight:800;white-space:nowrap}
#f1-app .rnd .rm b .nm{overflow:hidden;text-overflow:ellipsis;min-width:0}
#f1-app .rnd .rm b em{flex:0 0 auto;font-style:normal;font-size:10.5px;font-weight:800;letter-spacing:.06em;padding:2px 6px;border-radius:6px;background:color-mix(in srgb,var(--acc2) 18%,transparent);color:var(--accTx)}
#f1-app .rnd .rm>span{display:block;font-size:12.5px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#f1-app .rnd .wn{flex:0 0 auto;display:flex;align-items:center;gap:6px;font-size:14px;font-weight:800;white-space:nowrap}
#f1-app .rnd .wn i{width:4px;height:18px;border-radius:2px;background:var(--c)}
#f1-app .rnd .wn small{font-size:12px;color:var(--mut);font-weight:600}
#f1-app .rnd .go{color:var(--mut);display:inline-flex}
/* skeleton / states */
#f1-app .sk{display:block;border-radius:8px;background:linear-gradient(90deg,var(--soft) 0%,color-mix(in srgb,var(--tx) 11%,transparent) 50%,var(--soft) 100%) 0 0/200% 100%;animation:f1sh 1.3s linear infinite}
#f1-app .hero .sk{background:linear-gradient(90deg,rgba(255,255,255,.06),rgba(255,255,255,.14),rgba(255,255,255,.06)) 0 0/200% 100%}
@keyframes f1sh{to{background-position:-200% 0}}
#f1-app .err{padding:28px 20px;text-align:center}
#f1-app .err .ring{width:64px;height:64px;margin:0 auto 12px;border-radius:50%;display:grid;place-items:center;color:var(--down);background:color-mix(in srgb,var(--down) 12%,transparent)}
#f1-app .err h3{margin:0 0 6px;font-size:17px;font-weight:800}
#f1-app .err p{margin:0 0 16px;font-size:14px;color:var(--mut);line-height:1.4}
#f1-app .hero .err h3{color:#fff}
#f1-app .hero .err p{color:rgba(245,243,255,.7)}
#f1-app .btn{height:46px;padding:0 22px;border-radius:14px;background:var(--btn);color:#fff;font-weight:800;font-size:15px;white-space:nowrap}
#f1-app .btn.alt{background:var(--soft);color:var(--tx)}
#f1-app .inl{display:flex;align-items:center;gap:10px;padding:14px;font-size:13.5px;color:var(--mut)}
#f1-app .inl span{flex:1 1 auto}
#f1-app .inl button{flex:0 0 auto;height:36px;padding:0 14px;border-radius:11px;background:var(--soft);color:var(--tx);font-weight:800;font-size:13px}
#f1-app .banner{display:flex;align-items:center;gap:10px;padding:10px 12px;margin:0 0 10px;border-radius:14px;font-size:13px;background:color-mix(in srgb,#f59e0b 14%,transparent);color:var(--tx)}
#f1-app .banner span{flex:1 1 auto;line-height:1.35}
#f1-app .banner button{height:34px;padding:0 12px;border-radius:10px;background:var(--card);font-weight:800;font-size:13px;white-space:nowrap}
#f1-app .empty{padding:30px 22px;text-align:center;color:var(--mut);font-size:14px;line-height:1.45}
#f1-app .empty h3{color:var(--tx);margin:0 0 6px;font-size:17px}
/* sheets */
#f1-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#f1-app .scrim{position:absolute;inset:0;background:rgba(12,6,30,.46);opacity:0;transition:opacity .28s}
#root.f1s #f1-app .sheet{max-width:none!important;max-height:90%!important}
#f1-app .sheet{position:relative;width:100%;overflow:hidden;display:flex;flex-direction:column;background:var(--card);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.25);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding-bottom:max(14px,env(safe-area-inset-bottom))}
#f1-app .layer.open .scrim{opacity:1}
#f1-app .layer.open .sheet{transform:translateY(0)}
#f1-app .sheet.drag{transition:none}
#f1-app .grab{display:flex;justify-content:center;padding:8px 0 2px;touch-action:none}
#f1-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#f1-app .shh{display:flex;align-items:center;gap:12px;padding:4px 8px 8px 18px;touch-action:none}
#f1-app .shh .bn{width:52px;height:52px;flex:0 0 52px;border-radius:16px;display:grid;place-items:center;font-size:22px;font-weight:900;font-style:italic;color:#fff;background:linear-gradient(150deg,var(--c),color-mix(in srgb,var(--c) 55%,#000))}
#f1-app .shh .tt2{flex:1 1 auto;min-width:0}
#f1-app .shh h3{margin:0;font-size:19px;font-weight:900;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#f1-app .shh.wrap h3{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;line-height:1.15}
#f1-app .shh p{margin:2px 0 0;font-size:13px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#f1-app .shb{overflow:auto;overscroll-behavior:contain;padding:4px 16px 4px;min-height:0;flex:1 1 auto}
#f1-app .stats{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
#f1-app .stat{padding:10px 6px;border-radius:14px;background:var(--soft);text-align:center}
#f1-app .stat b{display:block;font-size:19px;font-weight:900;font-style:italic}
#f1-app .stat span{font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;font-weight:800;color:var(--mut)}
#f1-app .ch{margin-top:14px}
#f1-app .ch h4{margin:0 0 6px;font-size:12px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:var(--mut);display:flex;justify-content:space-between;gap:8px}
#f1-app .ch h4 span{letter-spacing:0;text-transform:none;font-weight:700;color:var(--tx);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#f1-app .ch svg{display:block;width:100%;touch-action:pan-y}
#f1-app .fbtn{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:50px;margin:16px 0 4px;border-radius:15px;background:var(--btn);color:#fff;font-weight:800;font-size:15.5px}
#f1-app .fbtn.on{background:var(--soft);color:var(--tx)}
#f1-app .fbtn.on svg{color:#f5b301;fill:#f5b301}
#f1-app .rr{display:flex;align-items:center;gap:10px;min-height:46px;padding:4px 2px;position:relative}
#f1-app .rr+.rr::before{content:"";position:absolute;left:40px;right:0;top:0;height:1px;background:var(--hair)}
#f1-app .rr .ps{width:28px;text-align:center;font-weight:900;font-style:italic;font-size:15px;flex:0 0 28px}
#f1-app .rr .bar{width:4px;height:26px;border-radius:2px;background:var(--c);flex:0 0 4px}
#f1-app .rr .who{flex:1 1 auto;min-width:0}
#f1-app .rr .who b{display:block;font-size:14.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#f1-app .rr .who span{font-size:12px;color:var(--mut);white-space:nowrap}
#f1-app .rr .gd{font-size:11.5px;font-weight:800;display:inline-flex;align-items:center;gap:1px;white-space:nowrap;width:34px;justify-content:flex-end}
#f1-app .rr .gd.u{color:var(--up)}
#f1-app .rr .gd.d{color:var(--down)}
#f1-app .rr .tm{text-align:right;font-size:13px;white-space:nowrap;min-width:78px}
#f1-app .rr .tm small{display:block;font-size:11.5px;color:var(--mut)}
#f1-app .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:30;display:flex;justify-content:center;pointer-events:none}
#f1-app .toast div{padding:11px 16px;border-radius:14px;background:#17131f;color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.3);transform:translateY(20px);opacity:0;transition:all .3s cubic-bezier(.2,.9,.25,1)}
#f1-app .toast.on div{transform:none;opacity:1}
#f1-app .pop{animation:f1pop .45s cubic-bezier(.2,.9,.25,1.4)}
@keyframes f1pop{40%{transform:scale(1.25)}}
#f1-app .still *{animation:none!important}
@media (prefers-reduced-motion:reduce){#f1-app *{animation:none!important;transition:none!important}}
`
  root.appendChild(style)
  const app = document.createElement('div')
  app.id = 'f1-app'
  root.appendChild(app)
  app.innerHTML = `
    <div class="top"><div class="brand"><b>F1 <i>Standings</i></b><small data-r="sub">Loading the season…</small></div>
      <button class="ib pr" data-act="refresh" aria-label="Refresh">${svg(I.refresh, 21)}</button></div>
    <div class="scroll" data-r="scroll">
      <div data-r="banner"></div>
      <div class="prog" data-r="prog"></div>
      <div data-r="hero"></div>
      <div data-r="follow"></div>
      <div data-r="podium"></div>
      <div class="seg"><div data-r="seg"><span class="pill" data-r="pill"></span>
        <button data-tab="drivers">Drivers</button><button data-tab="teams">Teams</button><button data-tab="calendar">Calendar</button></div></div>
      <div data-r="panel"></div>
    </div>
    <div class="toast" data-r="toast"><div></div></div>`
  const $ = (r) => app.querySelector(`[data-r="${r}"]`)

  function applyTheme() {
    const t = ctx.theme || {}
    const c = t.colors || {}
    const dark = !!t.dark
    app.classList.toggle('dark', dark)
    app.classList.toggle('light', !dark)
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
    app.style.setProperty('--up', c.up || (dark ? '#22c55e' : '#16a34a'))
    app.style.setProperty('--down', c.down || (dark ? '#ef4444' : '#dc2626'))
  }
  applyTheme()

  let toastT = 0
  function toast(msg) {
    const el = $('toast')
    el.firstElementChild.textContent = msg
    el.classList.add('on')
    if (toastT) { clearTimeout(toastT); timers.delete(toastT) }
    toastT = later(() => el.classList.remove('on'), 2400)
  }

  // ── Data ──────────────────────────────────────────────────────────────────
  async function get(path, cacheSeconds = 300) {
    let r
    try {
      r = await ctx.data.http({ url: `${API}/${path}`, cacheSeconds, timeoutMs: 15000 })
    } catch (e) {
      throw new Error(e?.message ? `Couldn't reach the F1 data service (${e.message})` : "Couldn't reach the F1 data service")
    }
    if (!r || r.status === 429) throw new Error('The F1 data service is rate-limiting requests. Try again in a minute.')
    if (r.status < 200 || r.status >= 300) throw new Error(r.status >= 500 ? `The F1 data service is having trouble right now (error ${r.status}). It's usually back within minutes.` : `The F1 data service couldn't answer this request (error ${r.status}).`)
    let d = r.data
    if (!d && r.text) { try { d = JSON.parse(r.text) } catch {} }
    if (!d || !d.MRData) throw new Error('The F1 data service sent an unexpected answer.')
    return d.MRData
  }
  const at = (o) => (o && o.date ? { t: Date.parse(`${o.date}T${o.time || '12:00:00Z'}`), tbc: !o.time } : null)
  function parseDrivers(m, teamOf = {}) {
    const sl = m.StandingsTable?.StandingsLists?.[0]
    if (!sl) return { season: m.StandingsTable?.season || '', round: 0, rows: [] }
    return {
      season: sl.season, round: Number(sl.round) || 0,
      rows: (sl.DriverStandings || []).map((x, i) => {
        const d = x.Driver || {}; const cs = x.Constructors || []
        const c = cs.find((k) => k.constructorId === teamOf[d.driverId]) || cs[0] || {}
        return { pos: Number(x.position) || i + 1, pts: Number(x.points) || 0, wins: Number(x.wins) || 0, id: d.driverId, code: d.code || String(d.familyName || '???').slice(0, 3).toUpperCase(), num: d.permanentNumber || '', first: d.givenName || '', last: d.familyName || '', nat: d.nationality || '', team: c.constructorId || '', teamName: cleanTeam(c.name) }
      })
    }
  }
  function parseTeams(m) {
    const sl = m.StandingsTable?.StandingsLists?.[0]
    return { rows: (sl?.ConstructorStandings || []).map((x, i) => ({ pos: Number(x.position) || i + 1, pts: Number(x.points) || 0, wins: Number(x.wins) || 0, id: x.Constructor?.constructorId || '', name: cleanTeam(x.Constructor?.name) })) }
  }
  function parseSchedule(m) {
    const t = m.RaceTable || {}
    return {
      season: t.season,
      races: (t.Races || []).map((r) => {
        const race = at(r) || { t: NaN, tbc: true }
        const sessions = SESS.map(([k, label, dur]) => { const a = at(r[k]); return a ? { key: k, label, t: a.t, tbc: a.tbc, dur } : null }).filter(Boolean)
        sessions.push({ key: 'Race', label: 'Grand Prix', t: race.t, tbc: race.tbc, dur: 120 })
        sessions.sort((a, b) => a.t - b.t)
        const loc = r.Circuit?.Location || {}
        return { round: Number(r.round), name: r.raceName, circuit: r.Circuit?.circuitName || '', locality: loc.locality || '', country: loc.country || '', t: race.t, tbc: race.tbc, sprint: !!r.Sprint, sessions }
      }).sort((a, b) => a.round - b.round)
    }
  }
  function parseResults(m) {
    const r = m.RaceTable?.Races?.[0]
    if (!r) return null
    return {
      round: Number(r.round), name: r.raceName,
      rows: (r.Results || []).map((x) => ({ pos: Number(x.position), posText: x.positionText, code: x.Driver?.code || String(x.Driver?.familyName || '').slice(0, 3).toUpperCase(), id: x.Driver?.driverId, name: `${x.Driver?.givenName || ''} ${x.Driver?.familyName || ''}`.trim(), team: x.Constructor?.constructorId || '', teamName: cleanTeam(x.Constructor?.name), grid: Number(x.grid) || 0, pts: Number(x.points) || 0, status: x.status || '', time: x.Time?.time || '' }))
    }
  }

  async function load(force) {
    if (loading) return
    loading = true
    paintTop()
    const had = !!D && !stale
    const [dr, tr, sr] = await Promise.allSettled([get('current/driverStandings.json', force ? 60 : 300), get('current/constructorStandings.json', force ? 60 : 300), get('current.json', 3600)])
    if (!alive) return
    let ok = false
    if (dr.status === 'fulfilled') { D = parseDrivers(dr.value, teamOf); ok = true; delete secErr.D } else secErr.D = dr.reason?.message
    if (tr.status === 'fulfilled') { T = parseTeams(tr.value); delete secErr.T } else secErr.T = tr.reason?.message
    if (sr.status === 'fulfilled') { S = parseSchedule(sr.value); delete secErr.S } else secErr.S = sr.reason?.message
    if (ok) {
      stale = false
      lastFetch = Date.now()
      try {
        const full = parseResults(await get('current/last/results.json?limit=40', force ? 60 : 600))
        L = full ? { round: full.round, name: full.name, rows: full.rows.slice(0, 3) } : null
        delete secErr.L
        // A driver who changed teams mid-season lists several constructors: the last race says which is current.
        const fresh = {}; for (const r of full?.rows || []) if (r.id) fresh[r.id] = r.team
        if (Object.keys(fresh).length && Object.keys(fresh).some((k) => fresh[k] !== teamOf[k])) { teamOf = fresh; D = parseDrivers(dr.value, teamOf) }
      } catch (e) { secErr.L = e.message }
      if (!alive) return
      snapAt = Date.now()
      try { ctx.setState({ tab, gap: gapMode, sched: schedOpen, snap: { at: snapAt, D, T, S: packS(S), L, teamOf } }) } catch {}
      if (W && force) { W = null; wState = 'idle' }
    } else {
      errMsg = dr.reason?.message || 'Something went wrong.'
    }
    loading = false
    if (!alive) return
    if (force) toast(ok ? (had ? 'Standings up to date' : 'Back online — standings updated') : "Still can't reach the F1 data service")
    paintAll()
  }
  async function loadWinners(force) {
    if (wState === 'loading') return
    wState = 'loading'
    if (tab === 'calendar') paintPanel(false)
    try {
      const m = await get('current/results/1.json?limit=100', force ? 60 : 900)
      W = new Map((m.RaceTable?.Races || []).map((r) => { const x = r.Results?.[0] || {}; return [Number(r.round), { code: x.Driver?.code || '', id: x.Driver?.driverId, team: x.Constructor?.constructorId || '', time: x.Time?.time || '' }] }))
      wState = 'ok'
    } catch (e) { wState = 'error'; secErr.W = e.message }
    if (alive && tab === 'calendar') paintPanel(false)
  }
  async function loadFollow() {
    try { const v = await ctx.store.get('follow'); if (v && v.driverId) follow = v } catch {}
  }

  // ── Derived ───────────────────────────────────────────────────────────────
  const now = () => Date.now()
  function nextRace() {
    if (!S?.races?.length) return null
    const n = now()
    return S.races.find((r) => Number.isFinite(r.t) && r.t + 2 * 3600e3 > n) || null
  }
  function remaining() {
    if (!S?.races?.length || !D) return null
    const left = S.races.filter((r) => r.round > D.round)
    const sprints = left.filter((r) => r.sprint).length
    return { races: left.length, sprints, max: left.length * RACE_PTS + sprints * SPRINT_PTS }
  }
  function contenders() {
    const rem = remaining()
    if (!rem || !D?.rows?.length) return null
    const lead = D.rows[0].pts
    return D.rows.filter((r) => r.pts + rem.max >= lead && (rem.max > 0 || r.pts === lead))
  }
  const driverById = (id) => D?.rows?.find((r) => r.id === id) || null
  function lightsFor(ms) {
    if (ms <= 0) return 6
    const h = ms / 3600e3
    return h <= 1 ? 5 : h <= 3 ? 4 : h <= 24 ? 3 : h <= 72 ? 2 : h <= 168 ? 1 : 0
  }

  // ── Painting ──────────────────────────────────────────────────────────────
  function paintTop() {
    const b = app.querySelector('[data-act=refresh]')
    b.classList.toggle('spin', loading)
    const sub = $('sub')
    if (!D && loading) { sub.textContent = 'Loading the season…'; return }
    if (!D) { sub.textContent = 'Formula 1 · live standings'; return }
    const total = S?.races?.length || 0
    sub.textContent = `${D.season || S?.season || ''} season · ${D.round ? `after round ${D.round}${total ? ` of ${total}` : ''}` : 'not started yet'}`
  }
  function paintBanner() {
    $('banner').innerHTML = stale && D ? `<div class="banner">${svg(I.cloud, 18)}<span>Offline — showing the standings saved ${esc(ago(snapAt))}.</span><button class="pr" data-act="refresh">Retry</button></div>` : ''
  }
  function paintProg() {
    const el = $('prog')
    if (!S?.races?.length) { el.innerHTML = ''; el.style.display = 'none'; return }
    el.style.display = ''
    const nx = nextRace()
    el.innerHTML = S.races.map((r) => `<i class="${r.round <= (D?.round || 0) ? 'd' : ''} ${nx && nx.round === r.round ? 'n' : ''} ${r.sprint ? 's' : ''}" title="R${r.round} ${esc(r.name)}"></i>`).join('')
  }
  function heroSkeleton() {
    return `<div class="hero"><div class="hk"><span class="sk" style="width:80px;height:20px"></span></div>
      <div style="margin:12px 0 6px"><span class="sk" style="width:72%;height:26px"></span></div><span class="sk" style="width:50%;height:15px"></span>
      <div class="lights">${'<div class="lt"><i></i><i></i></div>'.repeat(5)}</div><span class="sk" style="width:64%;height:36px"></span></div>`
  }
  let heroRace = 0
  function paintHero() {
    const el = $('hero')
    if (!S) {
      if (secErr.S && !loading) el.innerHTML = `<div class="hero"><div class="err" style="padding:14px 6px"><h3>Calendar unavailable</h3><p>${esc(secErr.S)}</p><button class="btn pr" data-act="refresh">Retry</button></div></div>`
      else el.innerHTML = heroSkeleton()
      stopTick(); return
    }
    const nx = nextRace()
    if (!nx) {
      stopTick()
      const champ = D?.rows?.[0]
      const last = S.races[S.races.length - 1]
      el.innerHTML = `<div class="hero"><div class="hk"><span class="rd">${esc(S.season || '')}</span> Season complete</div>
        <div class="hn">${champ && (D.round >= (last?.round || 0)) ? `${esc(champ.first)} ${esc(champ.last)}` : 'Chequered flag'}</div>
        <div class="hc">${champ && (D.round >= (last?.round || 0)) ? `World Champion · ${NUM.format(champ.pts)} pts · ${champ.wins} wins` : 'Final standings will appear once the results are in.'}</div>
        <div class="lights">${'<div class="lt go"><i></i><i></i></div>'.repeat(5)}</div></div>`
      return
    }
    heroRace = nx.round
    const n = now()
    const nextS = nx.sessions.find((s) => s.t + s.dur * 60e3 > n)
    const first = nx.sessions[0]?.t || nx.t
    el.innerHTML = `<div class="hero">
      <div class="hk"><span class="rd">Round ${nx.round}</span>${nx.sprint ? '<span class="sp">Sprint</span>' : ''}<span>${esc(range(first, nx.t))}</span></div>
      <div class="hn">${esc(nx.name)}</div>
      <div class="hc">${esc(nx.circuit)} · ${esc([nx.locality, nx.country].filter(Boolean).join(', '))}</div>
      <div class="lights" data-r="lights" role="img" aria-label="Start lights">${'<div class="lt"><i></i><i></i></div>'.repeat(5)}</div>
      <div data-r="clock"></div>
      <button class="nxs pr ${schedOpen ? 'open' : ''}" data-act="sched" aria-expanded="${schedOpen}">
        <span class="t" data-r="nxs">${nextS ? nextLabel(nextS, n) : ''}</span>${svg(I.chev, 18)}</button>
      <div class="wk ${schedOpen ? 'open' : ''}" data-r="wk"><div>${nx.sessions.map((s) => `<div class="ss ${s.t + s.dur * 60e3 <= n ? 'done' : ''} ${nextS === s ? 'next' : ''} ${s.key === 'Race' ? 'race' : ''}"><span class="dot"></span><span class="n">${esc(s.label)}</span><span class="w">${s.tbc ? `${esc(WDD.format(new Date(s.t)))} · TBC` : esc(WDT.format(new Date(s.t)))}</span></div>`).join('')}<div style="height:4px"></div></div></div>
    </div>`
    paintClock(true)
    startTick()
  }
  function nextLabel(s, n) {
    if (s.t <= n) return `<b>${esc(s.label)}</b> is on now`
    return `Next: <b>${esc(s.label)}</b> · ${esc(WDT.format(new Date(s.t)))}`
  }
  let lastLights = -1
  function paintClock(force) {
    const nx = nextRace()
    if (!nx || nx.round !== heroRace) { paintProg(); paintHero(); return }
    const clock = $('clock')
    if (!clock) return
    const n = now()
    const ms = nx.t - n
    const lights = lightsFor(ms)
    if (lights !== lastLights || force) {
      lastLights = lights
      const L5 = $('lights')
      if (L5) [...L5.children].forEach((x, i) => { x.classList.toggle('on', lights <= 5 && i < lights); x.classList.toggle('go', lights === 6) })
    }
    if (ms <= 0) {
      if (!clock.querySelector('.live')) clock.innerHTML = '<div class="live">Lights out — race on</div>'
    } else {
      const d = Math.floor(ms / 864e5); const h = Math.floor(ms / 3600e3) % 24; const m = Math.floor(ms / 60e3) % 60; const s = Math.floor(ms / 1000) % 60
      if (!clock.querySelector('.cd')) {
        clock.innerHTML = `<div class="cd"><div class="u"><b data-u="d"></b><span data-u="dl">DAYS</span></div><div class="u"><b data-u="h"></b><span>HRS</span></div><div class="u"><b data-u="m"></b><span>MIN</span></div><div class="u"><b data-u="s"></b><span>SEC</span></div>
          <div class="when"><b>${nx.tbc ? 'Time TBC' : esc(TIME.format(new Date(nx.t)))}</b>${esc(WDD.format(new Date(nx.t)))}</div></div>`
      }
      const set = (k, v) => { const e = clock.querySelector(`[data-u="${k}"]`); if (e && e.textContent !== v) e.textContent = v }
      set('d', String(d)); set('dl', d === 1 ? 'DAY' : 'DAYS'); set('h', pad(h)); set('m', pad(m)); set('s', pad(s))
    }
    const nxs = $('nxs')
    if (nxs) { const ns = nx.sessions.find((x) => x.t + x.dur * 60e3 > n); const html = ns ? nextLabel(ns, n) : ''; if (nxs.innerHTML !== html) nxs.innerHTML = html }
  }
  let shownFollowPts = null
  function paintFollow() {
    const el = $('follow')
    if (!D?.rows?.length) { el.innerHTML = ''; return }
    const me = follow && driverById(follow.driverId)
    if (!me) {
      const lead = D.rows[0]
      el.innerHTML = `<div class="card"><div class="fol ghost"><span class="num">${svg(I.star, 22)}</span><span class="m"><b>Follow a driver</b><span>Pin one to the top</span></span>
        <button class="chipbtn pr" data-act="follow" data-id="${esc(lead.id)}">Follow ${esc(lead.code)}</button></div></div>`
      return
    }
    const lead = D.rows[0]
    const ahead = D.rows[me.pos - 2]
    const gap = me.pos === 1 ? (D.rows[1] ? `+${NUM.format(me.pts - D.rows[1].pts)} over ${D.rows[1].code}` : 'Leader') : `−${NUM.format(lead.pts - me.pts)} to ${lead.code}${ahead && ahead !== lead ? ` · −${NUM.format(ahead.pts - me.pts)} to P${ahead.pos}` : ''}`
    el.innerHTML = `<div class="card"><button class="fol pr" data-drv="${esc(me.id)}" style="--c:${teamColor(me.team)}">
      <span class="num">${esc(me.num || me.code.slice(0, 2))}</span>
      <span class="m"><b>${esc(me.first)} ${esc(me.last)}</b><span>${esc(gap)}</span></span>
      <span class="p"><b>${ord(me.pos)}</b><span data-r="fpts">${NUM.format(me.pts)} pts</span></span></button></div>`
    const fp = $('fpts')
    const from = shownFollowPts == null ? 0 : shownFollowPts
    tween('fpts', from, me.pts, (v) => { if (fp.isConnected) fp.textContent = `${NUM.format(Math.round(v))} pts` })
    shownFollowPts = me.pts
  }
  function paintPodium() {
    const el = $('podium')
    if (!L?.rows?.length) {
      el.innerHTML = secErr.L && D ? `<div class="card"><div class="inl"><span>Last race podium unavailable.</span><button class="pr" data-act="refresh">Retry</button></div></div>` : ''
      return
    }
    const [p1, p2, p3] = L.rows
    const step = (r, n) => r ? `<div class="step" style="--c:${teamColor(r.team)}"><span class="cd2">${esc(r.code)}</span><span class="tm">${esc(n === 1 ? r.time || r.teamName : r.time ? r.time : r.status)}</span><div class="blk">${n}</div></div>` : '<div class="step"></div>'
    el.innerHTML = `<div class="card pod"><div class="sh"><b>Last race</b><span>R${L.round} · ${esc(shortGP(L.name))}</span></div>
      <div class="steps">${step(p2, 2)}${step(p1, 1)}${step(p3, 3)}</div></div>`
  }
  function paintSeg() {
    app.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab))
    const seg = $('seg'); const pill = $('pill')
    const idx = ['drivers', 'teams', 'calendar'].indexOf(tab)
    const w = (seg.clientWidth - 8) / 3
    pill.style.width = `${w}px`
    pill.style.transform = `translateX(${idx * w}px)`
  }
  function towerSkeleton(n = 8) {
    return `<div class="card tower">${Array.from({ length: n }, () => `<div class="row" style="animation:none"><span class="ps"><span class="sk" style="width:18px;height:16px;margin:auto"></span></span><span class="bar" style="background:var(--soft)"></span><span class="who"><span class="sk" style="width:60%;height:14px"></span><span class="sk" style="width:90%;height:4px"></span></span><span class="pt"><span class="sk" style="width:44px;height:16px;margin-left:auto"></span></span></div>`).join('')}</div>`
  }
  function panelError(msg) {
    return `<div class="card err"><div class="ring">${svg(I.cloud, 28)}</div><h3>Couldn't load</h3><p>${esc(msg)}</p><button class="btn pr" data-act="refresh">Retry</button></div>`
  }
  function paintPanel(animate = true) {
    const el = $('panel')
    el.classList.toggle('still', !animate)
    if (tab === 'drivers') el.innerHTML = driversHTML()
    else if (tab === 'teams') el.innerHTML = teamsHTML()
    else el.innerHTML = calendarHTML()
  }
  function driversHTML() {
    if (!D) return secErr.D && !loading ? panelError(secErr.D) : towerSkeleton()
    if (!D.rows.length) {
      const first = S?.races?.[0]
      return `<div class="card empty"><h3>No standings yet</h3>The ${esc(D.season || S?.season || '')} season hasn't scored any points${first ? ` — it starts with the ${esc(first.name)} on ${esc(WDD.format(new Date(first.t)))}` : ''}.</div>`
    }
    const rem = remaining(); const con = contenders()
    const cset = new Set((con || []).map((r) => r.id))
    const lead = D.rows[0].pts || 1
    let math = ''
    if (rem && con) {
      math = rem.max > 0
        ? `<b>${rem.races} race${rem.races === 1 ? '' : 's'}${rem.sprints ? ` + ${rem.sprints} sprint${rem.sprints === 1 ? '' : 's'}` : ''} left</b> · ${NUM.format(rem.max)} pts max · <b>${con.length}</b> can still win the title`
        : `<b>${esc(D.rows[0].first)} ${esc(D.rows[0].last)}</b> is World Champion`
    }
    if (rem && con && con.length === 1 && rem.max > 0) math = `<b>${esc(D.rows[0].code)} has clinched the title</b> · ${rem.races} race${rem.races === 1 ? '' : 's'} still to run`
    const rows = D.rows.map((r, i) => {
      const prev = D.rows[i - 1]
      const gap = i === 0 ? 'Leader' : gapMode === 'lead' ? `−${NUM.format(D.rows[0].pts - r.pts)}` : `−${NUM.format(prev.pts - r.pts)}`
      const me = follow && follow.driverId === r.id
      return `<button class="row pr ${me ? 'me' : ''}" data-drv="${esc(r.id)}" style="--c:${teamColor(r.team)};animation-delay:${Math.min(i, 14) * 28}ms">
        <span class="ps ${i === 0 ? 'p1' : ''}">${r.pos}</span><span class="bar"></span>
        <span class="who"><b>${esc(r.code)}${me ? `<span class="fs">${svg(I.star, 13, 2.4)}</span>` : ''}<small><span class="ln">${esc(r.last)} · </span>${esc(r.teamName)}</small></b><span class="tk"><i style="width:${Math.max(1.5, (r.pts / lead) * 100)}%"></i></span></span>
        <span class="tt" style="${cset.has(r.id) && rem?.max > 0 && con.length > 1 ? '' : 'visibility:hidden'}"></span>
        <span class="pt"><b>${NUM.format(r.pts)}</b><span>${gap}${r.wins ? ` · ${r.wins}W` : ''}</span></span></button>`
    }).join('')
    return `<div class="meta"><span class="tf">${math}</span><span class="mini"><button class="${gapMode === 'lead' ? 'on' : ''}" data-gap="lead">Leader</button><button class="${gapMode === 'int' ? 'on' : ''}" data-gap="int">Interval</button></span></div>
      <div class="card tower">${rows}</div>
      <div class="tagline">${con && con.length > 1 && rem?.max > 0 ? '<span style="color:var(--accTx)">●</span> still mathematically in the title fight · ' : ''}Tap a driver for their season</div>`
  }
  function teamsHTML() {
    if (!T) return secErr.T && !loading ? panelError(secErr.T) : towerSkeleton(6)
    if (!T.rows.length) return `<div class="card empty"><h3>No constructor points yet</h3>The table fills in after the first race.</div>`
    const max = T.rows[0].pts || 1
    const byTeam = new Map()
    for (const r of D?.rows || []) { if (!byTeam.has(r.team)) byTeam.set(r.team, []); byTeam.get(r.team).push(r) }
    return `<div class="card" style="padding:4px 0">${T.rows.map((t, i) => {
      const ds = (byTeam.get(t.id) || []).sort((a, b) => b.pts - a.pts)
      const scale = t.pts / max
      const sum = ds.reduce((s, d) => s + d.pts, 0) || 1
      const segs = t.pts > 0 ? (ds.length ? ds.filter((d) => d.pts > 0).map((d) => `<i style="width:${(d.pts / sum) * scale * 100}%;animation-delay:${i * 40}ms"></i>`).join('') : `<i style="width:${scale * 100}%"></i>`) : ''
      return `<div class="team" style="--c:${teamColor(t.id)};animation-delay:${i * 35}ms"><div class="l1"><span class="ps">${t.pos}</span><span class="sw"></span><b>${esc(t.name)}</b><span class="pt">${NUM.format(t.pts)} pts</span></div>
        <div class="stk">${segs}</div>
        <div class="drv">${ds.slice(0, 3).map((d) => `<span><b>${esc(d.code)}</b> ${NUM.format(d.pts)}</span>`).join('')}${t.wins ? `<span>${t.wins} win${t.wins === 1 ? '' : 's'}</span>` : ''}</div></div>`
    }).join('')}</div><div class="tagline">Bars split each team's points between its drivers</div>`
  }
  function calendarHTML() {
    if (!S) return secErr.S && !loading ? panelError(secErr.S) : towerSkeleton(7)
    if (!S.races.length) return `<div class="card empty"><h3>No calendar published</h3>The season schedule isn't out yet.</div>`
    if (wState === 'idle') later(() => loadWinners(false), 0)
    const nx = nextRace(); const done = D?.round || 0; const n = now()
    const head = wState === 'error' ? `<div class="card"><div class="inl"><span>Winners unavailable — ${esc(secErr.W || '')}</span><button class="pr" data-act="winners">Retry</button></div></div>` : ''
    return `${head}<div class="card" style="padding:4px 0">${S.races.map((r, i) => {
      const isDone = r.round <= done
      const isNext = nx && nx.round === r.round
      const w = W?.get(r.round)
      const first = r.sessions[0]?.t || r.t
      let right = ''
      if (isDone) right = w ? `<span class="wn" style="--c:${teamColor(w.team)}"><i></i>${esc(w.code)}</span><span class="go">${svg(I.right, 16)}</span>` : wState === 'loading' ? '<span class="sk" style="width:46px;height:16px"></span>' : `<span class="go">${svg(I.right, 16)}</span>`
      else if (isNext) right = `<span class="wn"><small>${r.t > n ? (r.t - n >= 864e5 ? `in ${Math.floor((r.t - n) / 864e5)}d ${Math.floor((r.t - n) / 3600e3) % 24}h` : `in ${Math.max(1, Math.floor((r.t - n) / 3600e3))}h`) : 'Live'}</small></span>`
      else if (r.t + 2 * 3600e3 < n) right = '<span class="wn"><small>Results pending</small></span>'
      const tag = isDone ? 'button' : 'div'
      return `<${tag} class="rnd ${isDone ? 'pr done' : ''} ${isNext ? 'next' : ''}" ${isDone ? `data-race="${r.round}"` : ''} style="animation-delay:${Math.min(i, 14) * 25}ms">
        <span class="rn">R${r.round}</span><span class="rm"><b><span class="nm">${esc(shortGP(r.name))}</span>${r.sprint ? '<em>SPRINT</em>' : ''}</b><span>${esc(range(first, r.t))} · ${esc(r.locality || r.circuit)}</span></span>${right}</${tag}>`
    }).join('')}</div><div class="tagline">Times shown in your time zone · Tap a finished round for the full result</div>`
  }
  function paintAll() {
    paintTop(); paintBanner(); paintProg(); paintHero(); paintFollow(); paintPodium(); paintSeg(); paintPanel()
    if (!D && !S && errMsg && !loading) {
      $('hero').innerHTML = ''; $('follow').innerHTML = ''; $('podium').innerHTML = ''
      $('panel').innerHTML = `<div class="card err" style="margin-top:8px"><div class="ring">${svg(I.flag, 28)}</div><h3>No signal from the pit wall</h3><p>${esc(errMsg)}</p><button class="btn pr" data-act="refresh">Retry</button></div>`
      app.querySelector('.seg').style.display = 'none'
    } else app.querySelector('.seg').style.display = ''
  }

  // ── Bottom sheets ─────────────────────────────────────────────────────────
  let sheet = null
  function openSheet(head, body, label, wrap) {
    if (sheet) sheet.close(true)
    const layer = document.createElement('div')
    layer.className = 'layer'
    layer.innerHTML = `<div class="scrim" data-close></div><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(label)}">
      <div class="grab"><span></span></div><div class="shh${wrap ? ' wrap' : ''}">${head}<button class="ib" data-close aria-label="Close">${svg(I.x, 20)}</button></div>
      <div class="shb">${body}</div></div>`
    app.appendChild(layer)
    const panel = layer.querySelector('.sheet')
    void layer.offsetHeight
    layer.classList.add('open')
    const s = { layer, panel, body: layer.querySelector('.shb'), closed: false }
    const onKey = (e) => { if (e.key === 'Escape') s.close() }
    document.addEventListener('keydown', onKey)
    s.close = (instant) => {
      if (s.closed) return
      s.closed = true
      document.removeEventListener('keydown', onKey)
      if (sheet === s) sheet = null
      layer.classList.remove('open')
      panel.style.transform = ''
      if (instant || reduced) layer.remove(); else later(() => layer.remove(), 340)
    }
    layer.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) s.close() })
    let sy = 0; let dy = 0; let dragging = false
    const down = (e) => { if (!e.target.closest('.grab,.shh') || e.target.closest('button')) return; dragging = true; sy = e.clientY; dy = 0; panel.classList.add('drag'); panel.setPointerCapture?.(e.pointerId) }
    const move = (e) => { if (!dragging) return; dy = Math.max(0, e.clientY - sy); panel.style.transform = `translateY(${dy}px)` }
    const up = () => { if (!dragging) return; dragging = false; panel.classList.remove('drag'); if (dy > 90) s.close(); else panel.style.transform = '' }
    panel.addEventListener('pointerdown', down); panel.addEventListener('pointermove', move)
    panel.addEventListener('pointerup', up); panel.addEventListener('pointercancel', up)
    sheet = s
    return s
  }

  async function openDriver(id) {
    const d = driverById(id)
    if (!d) return
    const c = teamColor(d.team)
    const head = `<span class="bn" style="--c:${c}">${esc(d.num || d.code)}</span><span class="tt2"><h3>${esc(d.first)} ${esc(d.last)}</h3><p>${esc(d.teamName)} · ${esc(d.nat)}</p></span>`
    const s = openSheet(head, '<div data-r="dbody"></div>', `${d.first} ${d.last}`)
    s.panel.style.setProperty('--c', c)
    const bodyEl = s.body.querySelector('[data-r=dbody]')
    const isF = () => follow && follow.driverId === id
    const fbtn = () => `<button class="fbtn pr ${isF() ? 'on' : ''}" data-act="follow" data-id="${esc(id)}">${svg(I.star, 19)}${isF() ? 'Following' : `Follow ${esc(d.code)}`}</button>`
    const statsHTML = (x) => `<div class="stats"><div class="stat"><b>${ord(d.pos)}</b><span>Place</span></div><div class="stat"><b>${NUM.format(d.pts)}</b><span>Points</span></div><div class="stat"><b>${d.wins}</b><span>${d.wins === 1 ? 'Win' : 'Wins'}</span></div><div class="stat"><b>${x ? x.podiums : '–'}</b><span>${x && x.podiums === 1 ? 'Podium' : 'Podiums'}</span></div></div>`
    const paint = (state, x, msg) => {
      if (s.closed) return
      let inner = ''
      if (state === 'loading') inner = `<div class="ch"><h4>Finishing positions</h4><span class="sk" style="height:120px;border-radius:14px"></span></div><div class="ch"><h4>Points build-up</h4><span class="sk" style="height:110px;border-radius:14px"></span></div>`
      else if (state === 'error') inner = `<div class="err" style="padding:20px 6px"><h3>Season details unavailable</h3><p>${esc(msg)}</p><button class="btn pr" data-act="dretry">Retry</button></div>`
      else if (!x.races.length) inner = '<div class="empty">No race results yet this season.</div>'
      else inner = `<div class="ch"><h4>Finishes <span data-r="tip">${esc(tipText(x, x.races[x.races.length - 1]))}</span></h4><div data-r="bars">${barsSVG(x, c)}</div></div>
        <div class="ch"><h4>Points build-up <span>${x.sprintPts ? `${NUM.format(x.sprintPts)} from sprints` : ''}</span></h4>${lineSVG(x, c)}</div>
        <div class="stats" style="margin-top:12px"><div class="stat"><b>${x.best ? 'P' + x.best : '–'}</b><span>Best</span></div><div class="stat"><b>${x.avg ? x.avg.toFixed(1) : '–'}</b><span>Avg</span></div><div class="stat"><b>${x.dnf}</b><span>DNF</span></div><div class="stat"><b>${x.gained > 0 ? '+' : ''}${x.gained}</b><span>Gained</span></div></div>`
      bodyEl.innerHTML = statsHTML(x) + inner + fbtn()
      if (state === 'ok' && x.races.length) wireBars(s, x)
    }
    s.refreshFollow = () => { const b = s.body.querySelector('.fbtn'); if (b) b.outerHTML = fbtn() }
    const run = async () => {
      if (detailCache.has(id)) { paint('ok', detailCache.get(id)); return }
      paint('loading')
      try {
        const [rm, sm] = await Promise.all([get(`current/drivers/${encodeURIComponent(id)}/results.json?limit=100`, 600), get(`current/drivers/${encodeURIComponent(id)}/sprint.json?limit=100`, 600).catch(() => null)])
        const sprint = new Map((sm?.RaceTable?.Races || []).map((r) => [Number(r.round), Number(r.SprintResults?.[0]?.points) || 0]))
        const races = (rm.RaceTable?.Races || []).map((r) => {
          const x = r.Results?.[0] || {}
          const classified = /^\d+$/.test(x.positionText || '')
          return { round: Number(r.round), name: r.raceName, pos: classified ? Number(x.position) : null, grid: Number(x.grid) || 0, pts: Number(x.points) || 0, status: x.status || '', sp: sprint.get(Number(r.round)) || 0 }
        }).sort((a, b) => a.round - b.round)
        const cl = races.filter((r) => r.pos)
        const x = {
          races, podiums: races.filter((r) => r.pos && r.pos <= 3).length, dnf: races.length - cl.length,
          best: cl.length ? Math.min(...cl.map((r) => r.pos)) : 0, avg: cl.length ? cl.reduce((a, r) => a + r.pos, 0) / cl.length : 0,
          gained: cl.reduce((a, r) => a + (r.grid ? r.grid - r.pos : 0), 0), sprintPts: [...sprint.values()].reduce((a, b) => a + b, 0),
          total: (S?.races?.length || races.length)
        }
        detailCache.set(id, x)
        paint('ok', x)
      } catch (e) { paint('error', null, e.message) }
    }
    s.retry = run
    run()
  }
  const tipText = (x, r) => r ? `R${r.round} ${shortGP(r.name)} · ${r.pos ? 'P' + r.pos : r.status || 'DNF'}${r.pts + r.sp ? ` · ${r.pts + r.sp} pts` : ''}` : ''
  function chartW() { return Math.max(260, (sheet?.body?.clientWidth || app.clientWidth) - 32) }
  function barsSVG(x, c) {
    const W = chartW(); const H = 120; const n = Math.max(x.total, x.races.length); const bw = W / n
    const by = new Map(x.races.map((r) => [r.round, r]))
    let out = ''
    for (let i = 0; i < n; i++) {
      const r = by.get(i + 1); const cx = i * bw + bw / 2; const w = Math.max(3, bw * 0.62)
      if (!r) { out += `<rect x="${cx - w / 2}" y="${H - 20}" width="${w}" height="2" rx="1" fill="currentColor" opacity=".15"/>`; continue }
      if (!r.pos) { out += `<g data-i="${i + 1}"><path d="M${cx - 4} ${H - 30}l8 8M${cx + 4} ${H - 30}l-8 8" stroke="var(--down)" stroke-width="2.2" stroke-linecap="round"/></g>`; continue }
      const h = Math.max(6, ((21 - Math.min(20, r.pos)) / 20) * (H - 24))
      const fill = r.pos === 1 ? 'var(--acc)' : c
      out += `<rect data-i="${i + 1}" x="${cx - w / 2}" y="${H - 18 - h}" width="${w}" height="${h}" rx="${Math.min(3, w / 2)}" fill="${fill}" opacity="${r.pos <= 3 ? 1 : 0.42}"/>`
    }
    const lbl = [1, Math.ceil(n / 2), n].map((k, j) => `<text x="${j === 0 ? 0 : j === 2 ? W : (k - 0.5) * bw}" y="${H - 3}" font-size="10" text-anchor="${['start', 'middle', 'end'][j]}" fill="currentColor" opacity=".5">R${k}</text>`).join('')
    return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" style="color:var(--tx)">${out}<line x1="0" x2="${W}" y1="${H - 17.5}" y2="${H - 17.5}" stroke="currentColor" opacity=".12"/>${lbl}<rect data-r="cur" x="0" y="0" width="${bw}" height="${H - 16}" rx="4" fill="currentColor" opacity="0"/></svg>`
  }
  function lineSVG(x, c) {
    const W = chartW(); const H = 110; const n = Math.max(x.total, x.races.length); const bw = W / n
    let cum = 0; const pts = [[0, 0]]
    for (const r of x.races) { cum += r.pts + r.sp; pts.push([r.round, cum]) }
    const max = Math.max(1, cum)
    const X = (k) => (k === 0 ? 2 : (k - 0.5) * bw); const Y = (v) => H - 8 - (v / max) * (H - 26)
    const d = pts.map(([k, v], i) => `${i ? 'L' : 'M'}${X(k).toFixed(1)} ${Y(v).toFixed(1)}`).join('')
    const lx = X(pts[pts.length - 1][0]); const ly = Y(cum)
    const gid = 'g' + Math.random().toString(36).slice(2, 7)
    return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" style="color:var(--tx)"><defs><linearGradient id="${gid}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${c}" stop-opacity=".35"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs>
      <path d="${d}L${lx.toFixed(1)} ${H - 8}L2 ${H - 8}Z" fill="url(#${gid})"/><path d="${d}" fill="none" stroke="${c}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${lx}" cy="${ly}" r="4.5" fill="${c}" stroke="var(--card)" stroke-width="2"/>
      <text x="${Math.min(lx, W - 4)}" y="${Math.max(12, ly - 10)}" font-size="12" font-weight="800" text-anchor="end" fill="currentColor">${NUM.format(cum)} pts</text></svg>`
  }
  function wireBars(s, x) {
    const host = s.body.querySelector('[data-r=bars]')
    const svgEl = host?.querySelector('svg')
    if (!svgEl) return
    const n = Math.max(x.total, x.races.length)
    const by = new Map(x.races.map((r) => [r.round, r]))
    const pick = (e) => {
      const b = svgEl.getBoundingClientRect()
      const k = Math.min(n, Math.max(1, Math.floor(((e.clientX - b.left) / b.width) * n) + 1))
      const tip = s.body.querySelector('[data-r=tip]')
      const r = by.get(k)
      tip.textContent = r ? tipText(x, r) : `R${k} · ${S?.races?.find((q) => q.round === k) ? shortGP(S.races.find((q) => q.round === k).name) + ' · upcoming' : 'upcoming'}`
      const cur = svgEl.querySelector('[data-r=cur]')
      cur.setAttribute('x', String((k - 1) * (b.width / n) * (svgEl.viewBox.baseVal.width / b.width)))
      cur.setAttribute('opacity', '.08')
    }
    let on = false
    svgEl.addEventListener('pointerdown', (e) => { on = true; pick(e) })
    svgEl.addEventListener('pointermove', (e) => { if (on) pick(e) })
    const off = () => { on = false }
    svgEl.addEventListener('pointerup', off); svgEl.addEventListener('pointercancel', off); svgEl.addEventListener('pointerleave', off)
  }

  async function openRace(round) {
    const race = S?.races?.find((r) => r.round === round)
    const head = `<span class="bn" style="--c:#7c3aed">R${round}</span><span class="tt2"><h3>${esc(race ? race.name : `Round ${round}`)}</h3><p>${esc(race ? `${race.circuit} · ${WDD.format(new Date(race.t))}` : '')}</p></span>`
    const s = openSheet(head, '<div data-r="rbody"></div>', race ? race.name : `Round ${round}`, true)
    const el = s.body.querySelector('[data-r=rbody]')
    const paint = (state, res, msg) => {
      if (s.closed) return
      if (state === 'loading') { el.innerHTML = Array.from({ length: 8 }, () => '<div class="rr"><span class="sk" style="width:100%;height:30px"></span></div>').join(''); return }
      if (state === 'error') { el.innerHTML = `<div class="err" style="padding:20px 6px"><h3>Result unavailable</h3><p>${esc(msg)}</p><button class="btn pr" data-act="rretry">Retry</button></div>`; return }
      if (!res || !res.rows.length) { el.innerHTML = '<div class="empty">No classified results for this round yet.</div>'; return }
      el.innerHTML = res.rows.map((r) => {
        const g = r.pos && r.grid ? r.grid - r.pos : 0
        const gd = r.grid === 0 ? '<span class="gd">PIT</span>' : g ? `<span class="gd ${g > 0 ? 'u' : 'd'}">${svg(g > 0 ? I.up : I.down, 11, 3)}${Math.abs(g)}</span>` : '<span class="gd"></span>'
        const classified = /^\d+$/.test(r.posText)
        return `<div class="rr" style="--c:${teamColor(r.team)}"><span class="ps">${classified ? r.pos : esc(r.posText === 'R' ? 'DNF' : r.posText)}</span><span class="bar"></span>
          <span class="who"><b>${esc(r.name)}</b><span>${esc(r.teamName)}${r.grid ? ` · started P${r.grid}` : ' · pit lane start'}</span></span>${gd}
          <span class="tm">${esc(r.time || r.status)}<small>${r.pts ? `+${r.pts} pt${r.pts === 1 ? '' : 's'}` : ''}</small></span></div>`
      }).join('') + '<div class="tagline">Arrows show places gained from the grid</div>'
    }
    const run = async () => {
      if (resultCache.has(round)) { paint('ok', resultCache.get(round)); return }
      paint('loading')
      try { const res = parseResults(await get(`current/${round}/results.json?limit=100`, 3600)); resultCache.set(round, res); paint('ok', res) } catch (e) { paint('error', null, e.message) }
    }
    s.retry = run
    run()
  }

  // ── Follow ────────────────────────────────────────────────────────────────
  async function toggleFollow(id) {
    const d = driverById(id)
    if (!d) return
    const prev = follow
    if (follow && follow.driverId === id) {
      follow = null
      toast(`Unfollowed ${d.code}`)
      ctx.store.delete('follow').catch(() => { follow = prev; toast("Couldn't save — try again"); paintFollow(); if (tab === 'drivers') paintPanel(false); sheet?.refreshFollow?.() })
    } else {
      follow = { driverId: id, code: d.code, at: Date.now() }
      shownFollowPts = null
      toast(`Following ${d.first} ${d.last}`)
      ctx.store.put('follow', follow).then((ok) => { if (ok === false) throw new Error('not saved') }).catch(() => { follow = prev; toast("Couldn't save — try again"); paintFollow(); if (tab === 'drivers') paintPanel(false); sheet?.refreshFollow?.() })
    }
    paintFollow(); if (tab === 'drivers') paintPanel(false)
    sheet?.refreshFollow?.()
    const n = app.querySelector('.fol .num'); if (n && !reduced) { n.classList.remove('pop'); void n.offsetWidth; n.classList.add('pop') }
  }

  // ── Events ────────────────────────────────────────────────────────────────
  app.addEventListener('click', (e) => {
    const t = e.target.closest('button')
    if (!t || !app.contains(t)) return
    if (t.dataset.tab && t.dataset.tab !== tab) {
      tab = t.dataset.tab; savePrefs(); paintSeg(); paintPanel()
      const seg = app.querySelector('.seg'); const sc = $('scroll')
      if (sc.scrollTop > seg.offsetTop) sc.scrollTop = seg.offsetTop
      return
    }
    if (t.dataset.gap) { if (gapMode !== t.dataset.gap) { gapMode = t.dataset.gap; savePrefs(); paintPanel(false) } return }
    if (t.dataset.drv) { openDriver(t.dataset.drv); return }
    if (t.dataset.race) { openRace(Number(t.dataset.race)); return }
    const act = t.dataset.act
    if (act === 'refresh') { if (!loading) { if (!D) { paintAll() } load(true) } }
    else if (act === 'follow') toggleFollow(t.dataset.id)
    else if (act === 'sched') { schedOpen = !schedOpen; savePrefs(); t.classList.toggle('open', schedOpen); t.setAttribute('aria-expanded', String(schedOpen)); $('wk')?.classList.toggle('open', schedOpen) }
    else if (act === 'winners') loadWinners(true)
    else if (act === 'dretry' || act === 'rretry') sheet?.retry?.()
  })

  let ro = null
  if (typeof ResizeObserver === 'function') { ro = new ResizeObserver(() => paintSeg()); ro.observe(app) }

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  const offTheme = ctx.onThemeChange?.(() => applyTheme())
  const offPause = ctx.onPause?.(() => { stopTick(); flushTweens() })
  const offResume = ctx.onResume?.(() => {
    if (!alive) return
    paintProg(); paintHero()
    if (Date.now() - lastFetch > 10 * 60e3) load(false)
  })
  ctx.onCleanup(() => {
    alive = false
    stopTick()
    if (raf) cancelAnimationFrame(raf)
    raf = 0
    tweens.clear()
    for (const t of timers) clearTimeout(t)
    timers.clear()
    ro?.disconnect()
    sheet?.close(true)
    offTheme?.(); offPause?.(); offResume?.()
  })

  // ── Boot ──────────────────────────────────────────────────────────────────
  // Skeletons (or the saved snapshot) are on screen before the first await.
  loading = true
  paintAll()
  loading = false
  await loadFollow()
  if (!alive) return
  await load(false)
}
