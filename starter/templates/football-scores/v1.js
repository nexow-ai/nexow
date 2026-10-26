// nexow:mobile-ready
// Football Scores — the day's matches across the major leagues, read live from ESPN's public
// site API (keyless, through ctx.data.http). A floodlit "spotlight" match on a mowed-pitch card,
// a 7-day date strip, a league picker with live counts, match sheets with a goal/card timeline
// and mirrored stats, and league tables with qualification zones. Follow teams to pin them.
// Storage: one ctx.store key per followed team (`team:<espnId>` → { id, name, abbr, logo, color, at }).
// UI prefs (league, view, table league, tip dismissed) in ctx.state. Nothing is invented: every
// score comes from ESPN through ctx.data; loading, error and Retry states everywhere.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'fb'
  root.innerHTML = ''

  // ── Constants & formats ───────────────────────────────────────────────────
  const LOC = 'en-US'
  const SITE = 'https://site.api.espn.com/apis/site/v2/sports/soccer'
  const STAND = 'https://site.api.espn.com/apis/v2/sports/soccer'
  const LEAGUES = [
    { id: 'eng.1', name: 'Premier League', short: 'Premier League', cc: 'ENG', hue: '#6d28d9' },
    { id: 'uefa.champions', name: 'Champions League', short: 'UCL', cc: 'UCL', hue: '#1e3a8a' },
    { id: 'esp.1', name: 'LaLiga', short: 'LaLiga', cc: 'ESP', hue: '#e11d48' },
    { id: 'ita.1', name: 'Serie A', short: 'Serie A', cc: 'ITA', hue: '#0369a1' },
    { id: 'ger.1', name: 'Bundesliga', short: 'Bundesliga', cc: 'GER', hue: '#dc2626' },
    { id: 'fra.1', name: 'Ligue 1', short: 'Ligue 1', cc: 'FRA', hue: '#1d4ed8' },
    { id: 'uefa.europa', name: 'Europa League', short: 'UEL', cc: 'UEL', hue: '#ea580c' },
    { id: 'usa.1', name: 'MLS', short: 'MLS', cc: 'USA', hue: '#0f766e' },
    { id: 'ned.1', name: 'Eredivisie', short: 'Eredivisie', cc: 'NED', hue: '#f97316' },
    { id: 'por.1', name: 'Liga Portugal', short: 'Portugal', cc: 'POR', hue: '#15803d' }
  ]
  const LG = Object.fromEntries(LEAGUES.map((l, i) => [l.id, { ...l, i }]))
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
  const dateOf = (k) => new Date(+k.slice(0, 4), +k.slice(4, 6) - 1, +k.slice(6, 8), 12)
  const addDays = (k, n) => { const d = dateOf(k); d.setDate(d.getDate() + n); return keyOf(d) }
  const diffDays = (a, b) => Math.round((dateOf(a) - dateOf(b)) / 864e5)
  const todayKey = () => keyOf(new Date())
  const TIME = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const WD = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const DAYLONG = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'short', day: 'numeric' })
  const DAYMED = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const dayLabel = (k, long) => {
    const d = diffDays(k, todayKey())
    if (d === 0) return 'Today'
    if (d === -1) return 'Yesterday'
    if (d === 1) return 'Tomorrow'
    return (long ? DAYLONG : DAYMED).format(dateOf(k))
  }
  const timeParts = (date) => {
    const parts = TIME.formatToParts(date)
    const main = parts.filter((p) => p.type !== 'dayPeriod').map((p) => p.value).join('').trim()
    const ap = parts.find((p) => p.type === 'dayPeriod')?.value || ''
    return { main, ap }
  }
  const svg = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const I = {
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.85L12 16.9l-5.25 2.75 1-5.85L3.5 9.7l5.9-.9z"/>',
    chev: '<path d="M9 6l6 6-6 6"/>',
    left: '<path d="M15 6l-6 6 6 6"/>',
    pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
    tv: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M8 3l4 3 4-3"/>',
    ball: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.6l3.6 2.6-1.4 4.3H9.8l-1.4-4.3z"/><path d="M12 3.5v4.1M15.6 10.2l4.1-1.3M14.2 14.5l2.5 3.5M9.8 14.5l-2.5 3.5M8.4 10.2l-4.1-1.3"/>',
    whistle: '<circle cx="9" cy="14" r="5"/><path d="M12.5 10.5L21 6v4l-6 2.2"/>'
  }

  // ── State ─────────────────────────────────────────────────────────────────
  const st = ctx.state || {}
  let view = st.view === 'table' ? 'table' : 'scores'
  let league = st.league === 'all' || LG[st.league] ? st.league : 'all'
  let tableLg = LG[st.tableLg] ? st.tableLg : 'eng.1'
  let tipDone = !!st.tipDone
  let day = todayKey()
  const boards = new Map() // `${lg}|${day}` -> { st, ev:[], err, at }
  const inflight = new Map()
  const tables = new Map() // lg -> { st, groups, err, at }
  const meta = new Map() // lg -> { logo, logoDark, cal:Set(dayKey) }
  const favs = new Map() // teamId -> { id, name, abbr, logo, color, at }
  const prevScore = new Map()
  const flash = new Set()
  let alive = true
  let busy = 0
  let lastAt = 0
  let lastKey = ''
  const savePrefs = () => { try { ctx.setState({ view, league, tableLg, tipDone }) } catch {} }

  // ── Timers (no rAF loop needed: CSS does the motion) ─────────────────────
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const clearLater = (t) => { if (t) { clearTimeout(t); timers.delete(t) } }
  let pollT = 0
  let tickT = 0

  // ── Colors ────────────────────────────────────────────────────────────────
  const hex = (h) => { const m = /^#?([0-9a-f]{6})$/i.exec(String(h || '').replace(/^##/, '#')); return m ? '#' + m[1].toLowerCase() : null }
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  const lum = (h) => { const [r, g, b] = rgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  const mix = (h, w, t) => { const a = rgb(h); const b = rgb(w); return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, '0')).join('') }
  const hashHue = (s) => { let h = 0; for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) % 360; return `hsl(${h} 58% 44%)` }
  // A team colour that stays visible on the current card surface.
  const teamCol = (c, alt, id) => {
    let h = hex(c)
    const a = hex(alt)
    if (!h) return hashHue(id)
    const L = lum(h)
    if (isDark()) { if (L < 0.06) h = a && lum(a) > 0.08 ? a : mix(h, '#ffffff', 0.45) }
    else if (L > 0.72) h = a && lum(a) < 0.6 ? a : mix(h, '#000000', 0.35)
    return h
  }
  // Text that stays readable on a team colour (hsl() fallbacks are mid-tone → white).
  const inkOn = (c) => { const h = hex(c); return h && lum(h) > 0.4 ? '#0b1a10' : '#fff' }
  const isDark = () => { const t = ctx.theme || {}; return t.dark != null ? !!t.dark : false }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.fb{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important;touch-action:auto}
#root.fb>#fb-app{overflow:hidden!important;overflow:clip!important;min-height:0}
#root.fb *{max-width:none!important;overflow-wrap:normal}
#root.fb svg{max-height:none!important}
#root.fb button{min-width:0;min-height:0;overflow-wrap:normal;font-size:inherit}
#root.fb #fb-app img{max-width:none!important}
#fb-app{--lime:#c8f53a;--pitch:#0d3a24;--live:#ff3b30;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;
  color:var(--tx);background:var(--page);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#fb-app.light{--page:color-mix(in srgb,var(--tbg) 90%,#d9e4cf);--card:var(--tbg);--line:transparent;--hair:color-mix(in srgb,var(--tx) 7%,transparent);--shadow:0 1px 2px rgba(20,48,26,.06),0 10px 26px -12px rgba(20,48,26,.26);
  --acc:#0b7a3e;--accTx:#0a6b36;--selBg:#0e2f1f;--selTx:#d4ff4a;--soft:color-mix(in srgb,var(--tx) 5%,transparent);--sk:color-mix(in srgb,var(--tx) 7%,transparent)}
#fb-app.dark{--page:color-mix(in srgb,var(--tbg) 94%,#3c6b3a);--card:color-mix(in srgb,var(--tbg) 90%,#9ad19a);--line:rgba(255,255,255,.08);--hair:rgba(255,255,255,.07);--shadow:none;
  --acc:#c8f53a;--accTx:#c8f53a;--selBg:#c8f53a;--selTx:#0b1a10;--soft:rgba(255,255,255,.07);--sk:rgba(255,255,255,.08)}
#fb-app .mut{color:color-mix(in srgb,var(--tx) 55%,transparent)}
#fb-app button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s}
#fb-app button:active{transform:scale(.96)}
#root.fb #fb-app .ib{width:44px;height:44px;min-height:44px;border-radius:14px;display:grid;place-items:center;color:var(--tx);flex:0 0 44px}
#fb-app .ib:active{background:var(--soft)}
#fb-app .spin svg{animation:fb-spin .9s linear infinite}
@keyframes fb-spin{to{transform:rotate(360deg)}}
/* header */
#fb-app .top{display:flex;align-items:center;gap:8px;padding:12px 10px 6px 18px;flex:0 0 auto}
#fb-app .top .t{flex:1;min-width:0}
#fb-app .eye{display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:700;letter-spacing:.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:color-mix(in srgb,var(--tx) 58%,transparent)}
#fb-app h1{margin:1px 0 0;font-size:28px;font-weight:850;letter-spacing:-.035em;line-height:1.08}
#fb-app .lv{display:inline-flex;align-items:center;gap:5px;color:var(--live);font-weight:800}
#fb-app .dot{width:7px;height:7px;border-radius:50%;background:var(--live);flex:0 0 7px;box-shadow:0 0 0 0 color-mix(in srgb,var(--live) 60%,transparent);animation:fb-pulse 1.6s ease-out infinite}
@keyframes fb-pulse{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--live) 55%,transparent)}100%{box-shadow:0 0 0 7px transparent}}
#fb-app .seg{display:flex;background:var(--soft);border-radius:13px;padding:3px;flex:0 0 auto}
#root.fb #fb-app .seg button{height:36px;min-height:36px;padding:0 12px;border-radius:10px;font-size:14px;font-weight:700;white-space:nowrap;color:color-mix(in srgb,var(--tx) 62%,transparent)}
#fb-app .seg button.on{background:var(--card);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#fb-app.dark .seg button.on{background:color-mix(in srgb,var(--tbg) 70%,#fff 14%)}
/* date strip */
#fb-app .days{display:flex;gap:4px;padding:4px 16px 8px;flex:0 0 auto}
#root.fb #fb-app .day{flex:1 1 0;min-width:0;height:56px;min-height:56px;border-radius:16px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;position:relative;font-size:12px}
#fb-app .day .w{font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;opacity:.6;white-space:nowrap}
#fb-app .day .n{font-size:18px;font-weight:800;letter-spacing:-.02em}
#fb-app .day.today .w{opacity:1;color:var(--accTx)}
#fb-app .day.on{background:var(--selBg);color:var(--selTx)}
#fb-app .day.on .w{opacity:.85;color:inherit}
#fb-app .day i{position:absolute;bottom:6px;width:4px;height:4px;border-radius:50%;background:currentColor;opacity:.45}
#fb-app .day.on i{opacity:.9}
/* league chips */
#fb-app .chips{display:flex;gap:7px;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none;padding:2px 16px 10px;flex:0 0 auto;touch-action:pan-x}
#fb-app .chips::-webkit-scrollbar{display:none}
#root.fb #fb-app .chip{flex:0 0 auto;height:40px;min-height:40px;padding:0 13px 0 7px;border-radius:999px;display:inline-flex;align-items:center;gap:7px;font-size:14px;font-weight:700;white-space:nowrap;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow)}
#fb-app.light .chip{box-shadow:0 1px 2px rgba(20,48,26,.07),0 3px 10px -6px rgba(20,48,26,.25)}
#root.fb #fb-app .chip.all{padding:0 14px}
#root.fb #fb-app .chip.on{background:var(--selBg);color:var(--selTx);border-color:transparent}
#fb-app .chip .c{font-size:12px;font-weight:800;min-width:20px;height:20px;padding:0 6px;border-radius:10px;display:inline-grid;place-items:center;background:var(--soft)}
#fb-app .chip.on .c{background:color-mix(in srgb,var(--selTx) 18%,transparent)}
#fb-app .chip .c.l{background:var(--live);color:#fff}
#fb-app .lgl{width:26px;height:26px;flex:0 0 26px;border-radius:50%;display:grid;place-items:center;background:#fff;overflow:hidden}
#fb-app .lgl img{width:20px;height:20px;object-fit:contain}
#fb-app .lgl b{font-size:8.5px;font-weight:900;color:#fff;letter-spacing:.02em}
/* scroll */
#fb-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:2px 16px max(24px,env(safe-area-inset-bottom))}
#fb-app .card{background:var(--card);border-radius:22px;box-shadow:var(--shadow);border:1px solid var(--line);margin-bottom:14px;overflow:hidden}
#fb-app .anim>*{animation:fb-in .42s cubic-bezier(.2,.9,.25,1) both}
#fb-app .anim>*:nth-child(2){animation-delay:.05s}#fb-app .anim>*:nth-child(3){animation-delay:.1s}#fb-app .anim>*:nth-child(4){animation-delay:.15s}#fb-app .anim>*:nth-child(n+5){animation-delay:.2s}
@keyframes fb-in{from{opacity:0;transform:translateY(10px)}}
/* spotlight */
#root.fb #fb-app .hero{display:block;width:100%;text-align:left;position:relative;border-radius:26px;overflow:hidden;color:#f2f8ee;margin-bottom:14px;padding:14px 16px 16px;
  background:radial-gradient(120% 90% at 0% 0%,color-mix(in srgb,var(--h) 55%,transparent),transparent 58%),radial-gradient(120% 90% at 100% 0%,color-mix(in srgb,var(--a) 55%,transparent),transparent 58%),
  repeating-linear-gradient(90deg,rgba(255,255,255,.035) 0 34px,transparent 34px 68px),linear-gradient(170deg,#124a2d,#0a2c1a 70%);box-shadow:0 14px 34px -14px rgba(6,40,20,.55)}
#fb-app.dark .hero{box-shadow:none;border:1px solid rgba(255,255,255,.07)}
#fb-app .hero::before{content:"";position:absolute;left:50%;top:50%;width:150px;height:150px;margin:-75px 0 0 -75px;border:2px solid rgba(255,255,255,.07);border-radius:50%;pointer-events:none}
#fb-app .hero::after{content:"";position:absolute;left:50%;top:0;bottom:0;border-left:2px solid rgba(255,255,255,.07);pointer-events:none}
#fb-app .hero>*{position:relative;z-index:1}
#fb-app .hh{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:rgba(242,248,238,.72)}
#fb-app .hh .lgn{display:flex;align-items:center;gap:7px;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
#fb-app .hh .lgl{width:22px;height:22px;flex:0 0 22px}#fb-app .hh .lgl img{width:16px;height:16px}
#fb-app .pill{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 10px;border-radius:12px;font-size:12px;font-weight:800;letter-spacing:.03em;white-space:nowrap;background:rgba(255,255,255,.12);color:#fff;text-transform:none}
#fb-app .pill.lvp{background:var(--live)}
#fb-app .pill.lvp .dot{background:#fff;animation:none;box-shadow:none}
#fb-app .hb{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:6px;margin:14px 0 10px}
#fb-app .ht{display:flex;flex-direction:column;align-items:center;gap:8px;min-width:0;text-align:center}
#fb-app .ht .nm{font-size:14.5px;font-weight:750;line-height:1.15;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#fb-app .coin{width:62px;height:62px;border-radius:50%;background:rgba(255,255,255,.94);display:grid;place-items:center;box-shadow:0 0 0 4px color-mix(in srgb,var(--c) 55%,transparent),0 8px 18px -6px rgba(0,0,0,.5)}
#fb-app .coin img{width:44px;height:44px;object-fit:contain}
#fb-app .hs{font-size:50px;font-weight:850;letter-spacing:-.04em;line-height:1;display:flex;align-items:center;gap:8px;padding:0 4px}
#fb-app .hs .dash{font-size:30px;opacity:.45;font-weight:700}
#fb-app .hs.pre{font-size:30px;letter-spacing:-.02em;flex-direction:column;gap:2px}
#fb-app .hs.pre small{font-size:12px;font-weight:700;letter-spacing:.04em;opacity:.7;text-transform:uppercase}
#fb-app .hs .w{color:var(--lime)}
#fb-app .hf{display:grid;grid-template-columns:1fr 1fr;gap:12px;font-size:12.5px;color:rgba(242,248,238,.78);line-height:1.45}
#fb-app .hf div:last-child{text-align:right}
#fb-app .hf b{color:#fff;font-weight:700}
#fb-app .hm{margin-top:10px;font-size:12.5px;color:rgba(242,248,238,.7);display:flex;align-items:center;gap:6px;justify-content:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* league card head */
#root.fb #fb-app .lh{display:flex;align-items:center;gap:10px;width:100%;padding:12px 10px 8px 14px;text-align:left;min-height:48px}
#fb-app .lh .tt{flex:1;min-width:0;font-size:15.5px;font-weight:800;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fb-app .lh .ct{font-size:12.5px;font-weight:700;white-space:nowrap}
#fb-app .lh svg{opacity:.4}
#fb-app .sh{padding:12px 16px 6px;font-size:12px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:color-mix(in srgb,var(--tx) 52%,transparent);display:flex;align-items:center;gap:7px}
/* match row */
#root.fb #fb-app .m{display:grid;grid-template-columns:4px 54px 1fr;align-items:center;width:100%;text-align:left;padding:9px 14px 9px 12px;gap:0;min-height:62px;border-top:1px solid var(--hair);position:relative}
#fb-app .m:active{background:var(--soft);transform:none}
#fb-app .m .bar{width:4px;height:34px;border-radius:2px;background:linear-gradient(var(--h) 50%,var(--a) 50%)}
#fb-app .m .st{display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:13px;font-weight:750;line-height:1.15;white-space:nowrap}
#fb-app .m .st small{font-size:10.5px;font-weight:700;opacity:.55;letter-spacing:.03em}
#fb-app .m .st.lvc{color:var(--live)}
#fb-app .m .st.ft{color:color-mix(in srgb,var(--tx) 50%,transparent);font-size:12px;letter-spacing:.03em}
#fb-app .m .st.pp{color:#d97706;font-size:11.5px}
#fb-app .m .tm{display:flex;flex-direction:column;gap:5px;min-width:0}
#fb-app .ln{display:flex;align-items:center;gap:9px;min-width:0;font-size:15px;font-weight:600}
#fb-app .ln .nm{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fb-app .ln.lose{color:color-mix(in srgb,var(--tx) 52%,transparent)}
#fb-app .ln.win{font-weight:800}
#fb-app .ln .sc{font-size:16px;font-weight:800;min-width:18px;text-align:right}
#fb-app .ln .so{font-size:11px;font-weight:700;opacity:.6;margin-right:-4px}
#fb-app .ln .fs{color:#eab308;display:inline-flex;margin-left:-4px}
#fb-app .cr{width:22px;height:22px;flex:0 0 22px;object-fit:contain}
#fb-app.dark .crw{background:rgba(255,255,255,.92);border-radius:50%;padding:2px;width:24px;height:24px;flex:0 0 24px;display:grid;place-items:center}
#fb-app.dark .crw .cr{width:18px;height:18px;flex-basis:18px}
#fb-app .mono{width:22px;height:22px;flex:0 0 22px;border-radius:50%;display:grid;place-items:center;font-size:8px;font-weight:900;color:#fff;letter-spacing:.02em}
#fb-app .m.lvr{background:linear-gradient(90deg,color-mix(in srgb,var(--live) 7%,transparent),transparent 60%)}
#fb-app .m.goal{animation:fb-goal 2.4s ease-out}
@keyframes fb-goal{0%,30%{background:color-mix(in srgb,var(--lime) 45%,transparent)}100%{background:transparent}}
#fb-app .hero.goal{animation:fb-hgoal 2.4s ease-out}
@keyframes fb-hgoal{0%,35%{box-shadow:0 0 0 4px var(--lime),0 0 40px 6px color-mix(in srgb,var(--lime) 60%,transparent)}100%{box-shadow:0 0 0 0 transparent}}
/* empty / error / tips */
#fb-app .empty{padding:26px 20px 22px;text-align:center}
#fb-app .empty .art{width:88px;height:62px;margin:0 auto 12px;border-radius:12px;border:2.5px solid color-mix(in srgb,var(--acc) 55%,transparent);position:relative}
#fb-app .empty .art::before{content:"";position:absolute;left:50%;top:0;bottom:0;border-left:2.5px solid color-mix(in srgb,var(--acc) 55%,transparent)}
#fb-app .empty .art::after{content:"";position:absolute;left:50%;top:50%;width:20px;height:20px;margin:-10px 0 0 -10px;border-radius:50%;border:2.5px solid color-mix(in srgb,var(--acc) 55%,transparent)}
#fb-app .empty h3{margin:0 0 5px;font-size:18px;font-weight:800;letter-spacing:-.02em}
#fb-app .empty p{margin:0 auto 14px;font-size:14px;line-height:1.45;max-width:290px!important}
#root.fb #fb-app .btn{height:46px;min-height:46px;padding:0 18px;border-radius:15px;font-size:15px;font-weight:750;background:var(--selBg);color:var(--selTx);display:inline-flex;align-items:center;gap:8px;white-space:nowrap}
#root.fb #fb-app .btn.ghost{background:var(--soft);color:var(--tx)}
#fb-app .row2{display:flex;gap:8px;justify-content:center;flex-wrap:wrap}
#fb-app .warn{display:flex;align-items:center;gap:10px;padding:10px 12px 10px 14px;font-size:13.5px;font-weight:600;border-radius:16px;background:color-mix(in srgb,#f59e0b 13%,var(--card));margin-bottom:12px}
#fb-app .warn span{flex:1;min-width:0}
#root.fb #fb-app .warn button{height:34px;min-height:34px;padding:0 12px;border-radius:11px;background:var(--card);font-size:13.5px;font-weight:750;white-space:nowrap}
#fb-app .tip{display:flex;align-items:center;gap:12px;padding:12px 8px 12px 14px;border-radius:18px;margin-bottom:14px;background:color-mix(in srgb,var(--acc) 10%,var(--card));font-size:13.5px;line-height:1.4}
#fb-app .tip .ic{width:34px;height:34px;flex:0 0 34px;border-radius:11px;display:grid;place-items:center;background:var(--selBg);color:var(--selTx)}
#fb-app .tip span{flex:1;min-width:0}
#fb-app .foot{text-align:center;font-size:12px;padding:4px 0 10px;line-height:1.5}
/* skeleton */
#fb-app .sk{background:var(--sk);border-radius:8px;position:relative;overflow:hidden}
#fb-app .sk::after{content:"";position:absolute;inset:0;transform:translateX(-100%);background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--card) 60%,transparent),transparent);animation:fb-sh 1.3s infinite}
@keyframes fb-sh{to{transform:translateX(100%)}}
#fb-app .skh{height:210px;border-radius:26px;margin-bottom:14px}
#fb-app .skr{display:flex;align-items:center;gap:12px;padding:14px;border-top:1px solid var(--hair)}
/* table */
#fb-app .tb{width:100%}
#fb-app .tr{display:grid;grid-template-columns:4px 26px 28px 1fr 28px 38px 38px;align-items:center;gap:0;padding:0 12px 0 0;min-height:44px;border-top:1px solid var(--hair);font-size:14px;width:100%;text-align:left}
#root.fb #fb-app button.tr{min-height:44px}
#fb-app .tr.hd{min-height:30px;font-size:11.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:color-mix(in srgb,var(--tx) 48%,transparent);border-top:0}
#fb-app .tr .z{width:4px;height:100%;min-height:44px}
#fb-app .tr .rk{text-align:center;font-weight:750;font-size:13px}
#fb-app .tr .nm{font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0 6px 0 2px;display:flex;align-items:center;gap:4px;min-width:0}
#fb-app .tr .nm span{overflow:hidden;text-overflow:ellipsis}
#fb-app .tr .n{text-align:right;font-size:13.5px}
#fb-app .tr .pts{text-align:right;font-weight:850;font-size:14.5px}
#fb-app .tr.fv{background:color-mix(in srgb,#eab308 11%,transparent)}
#fb-app .tr .crs{display:grid;place-items:center}
#fb-app .gt{padding:13px 16px 6px;font-size:15px;font-weight:800;display:flex;justify-content:space-between;align-items:center}
#fb-app .lgd{display:flex;flex-wrap:wrap;gap:6px 14px;padding:10px 16px 14px;font-size:12px;font-weight:600;border-top:1px solid var(--hair)}
#fb-app .lgd span{display:inline-flex;align-items:center;gap:6px}
#fb-app .lgd i{width:10px;height:10px;border-radius:3px}
/* sheet */
#fb-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end;pointer-events:none}
#fb-app .layer.open{pointer-events:auto}
#fb-app .scrim{position:absolute;inset:0;background:rgba(4,14,8,.45);opacity:0;transition:opacity .3s}
#fb-app .layer.open .scrim{opacity:1}
#root.fb #fb-app .sheet{max-width:none!important;max-height:93%!important}
#fb-app .sheet{position:relative;width:100%;overflow:hidden;display:flex;flex-direction:column;background:var(--card);border-radius:28px 28px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.25);transform:translateY(105%);transition:transform .36s cubic-bezier(.2,.9,.25,1)}
#fb-app.dark .sheet{background:color-mix(in srgb,var(--tbg) 88%,#9ad19a)}
#fb-app .layer.open .sheet{transform:translateY(0)}
#fb-app .sheet.drag{transition:none}
#fb-app .shb{overflow:auto;overscroll-behavior:contain;padding:0 16px max(20px,env(safe-area-inset-bottom));flex:1 1 auto;min-height:0}
#fb-app .dh{position:relative;margin:0 -16px;padding:8px 16px 18px;color:#f2f8ee;touch-action:none;
  background:radial-gradient(110% 120% at 0% 0%,color-mix(in srgb,var(--h) 62%,transparent),transparent 62%),radial-gradient(110% 120% at 100% 0%,color-mix(in srgb,var(--a) 62%,transparent),transparent 62%),repeating-linear-gradient(90deg,rgba(255,255,255,.035) 0 34px,transparent 34px 68px),linear-gradient(170deg,#124a2d,#0a2c1a 75%)}
#fb-app .grab{display:flex;justify-content:center;padding:2px 0 6px}
#fb-app .grab span{width:38px;height:5px;border-radius:3px;background:rgba(255,255,255,.35)}
#root.fb #fb-app .dh .ib{position:absolute;right:8px;top:6px;color:#fff;background:rgba(255,255,255,.1);width:38px;height:38px;min-height:38px;border-radius:50%}
#fb-app .dh .hb{margin:10px 0 6px}
#fb-app .dh .ht .nm{white-space:normal;text-overflow:clip;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:normal}
#fb-app .dh .hh{padding-right:46px}
#fb-app .dh .scorers{display:grid;grid-template-columns:1fr 1fr;gap:14px;font-size:12.5px;line-height:1.5;color:rgba(242,248,238,.82)}
#fb-app .dh .scorers div:last-child{text-align:right}
#fb-app .sec{margin-top:18px}
#fb-app .sec h4{margin:0 0 10px;font-size:12px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:color-mix(in srgb,var(--tx) 52%,transparent)}
#fb-app .fol{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:14px}
#root.fb #fb-app .fb{height:48px;min-height:48px;border-radius:15px;background:var(--soft);display:flex;align-items:center;justify-content:center;gap:8px;font-size:14px;font-weight:750;padding:0 10px;white-space:nowrap;overflow:hidden}
#fb-app .fb .t{overflow:hidden;text-overflow:ellipsis;min-width:0}
#fb-app .fb.on{background:color-mix(in srgb,#eab308 18%,var(--card));color:color-mix(in srgb,#a16207 70%,var(--tx))}
#fb-app.dark .fb.on{color:#fde047}
#fb-app .fb.on svg{fill:currentColor}
#fb-app .tl{position:relative;padding:2px 0}
#fb-app .tl::before{content:"";position:absolute;left:50%;top:0;bottom:0;border-left:2px solid var(--hair)}
#fb-app .ti{display:grid;grid-template-columns:1fr 46px 1fr;align-items:center;min-height:38px;position:relative;font-size:13.5px}
#fb-app .ti .mn{justify-self:center;font-size:12px;font-weight:800;height:24px;min-width:38px;padding:0 6px;border-radius:12px;display:grid;place-items:center;background:var(--card);border:1.5px solid var(--hair);z-index:1}
#fb-app .ti .ev{display:flex;align-items:center;gap:7px;min-width:0;line-height:1.25}
#fb-app .ti .l{justify-content:flex-end;text-align:right;padding-right:8px}
#fb-app .ti .r{padding-left:8px}
#fb-app .ti .ev b{font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fb-app .ti .ev em{font-style:normal;font-size:11.5px;opacity:.6;white-space:nowrap}
#fb-app .ti.g .mn{background:var(--selBg);color:var(--selTx);border-color:transparent}
#fb-app .card-i{width:10px;height:14px;border-radius:2px;flex:0 0 10px;display:inline-block}
#fb-app .ti.brk{min-height:30px}
#fb-app .ti.brk .mn{background:var(--soft);border-color:transparent;font-size:11px;letter-spacing:.04em}
#fb-app .sr{margin-bottom:12px}
#fb-app .sr .lab{display:flex;justify-content:space-between;font-size:13.5px;font-weight:700;margin-bottom:6px}
#fb-app .sr .lab span:nth-child(2){font-weight:600;color:color-mix(in srgb,var(--tx) 55%,transparent);font-size:12.5px}
#fb-app .sr .bars{display:grid;grid-template-columns:1fr 1fr;gap:4px}
#fb-app .sr .bars i{height:8px;border-radius:4px;background:var(--soft);display:flex;overflow:hidden}
#fb-app .sr .bars i:first-child{justify-content:flex-end}
#fb-app .sr .bars s{display:block;height:100%;border-radius:4px;transition:width .6s cubic-bezier(.2,.9,.25,1)}
#fb-app .poss{display:flex;height:30px;border-radius:12px;overflow:hidden;font-size:13px;font-weight:800;color:#fff;margin-bottom:14px}
#fb-app .poss span{display:flex;align-items:center;padding:0 10px;min-width:48px}
#fb-app .poss span:last-child{justify-content:flex-end}
#fb-app .info{display:flex;flex-direction:column;gap:2px;background:var(--soft);border-radius:16px;padding:6px 14px}
#fb-app .info div{display:flex;align-items:center;gap:10px;min-height:38px;font-size:14px}
#fb-app .info div svg{opacity:.55;flex:0 0 auto}
#fb-app .info div span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#fb-app .recap{font-size:14.5px;line-height:1.5;background:var(--soft);border-radius:16px;padding:12px 14px}
#fb-app .recap b{display:block;font-size:15.5px;margin-bottom:4px;letter-spacing:-.01em}
#fb-app .form{display:flex;gap:4px}
#fb-app .form i{width:20px;height:20px;border-radius:6px;font-size:10.5px;font-weight:850;font-style:normal;display:grid;place-items:center;color:#fff}
#fb-app .fr{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:40px;font-size:14px;font-weight:650}
#fb-app .fr .nm{display:flex;align-items:center;gap:8px;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#fb-app .cd{text-align:center;font-size:13px;font-weight:700;color:rgba(242,248,238,.85);margin-top:4px}
/* toast */
#fb-app .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;gap:10px;padding:8px 8px 8px 16px;border-radius:16px;background:#0f1f15;color:#eaf6e4;font-size:14px;font-weight:600;box-shadow:0 12px 30px -10px rgba(0,0,0,.45);transform:translateY(140%);opacity:0;transition:transform .3s cubic-bezier(.2,.9,.25,1),opacity .3s;pointer-events:none}
#fb-app.dark .toast{background:#e9f5e1;color:#0f1f15}
#fb-app .toast.on{transform:none;opacity:1;pointer-events:auto}
#fb-app .toast span{flex:1;min-width:0}
#root.fb #fb-app .toast button{height:36px;min-height:36px;padding:0 12px;border-radius:11px;font-size:14px;font-weight:800;color:var(--lime);white-space:nowrap}
#fb-app.dark .toast button{color:#0b7a3e}
#fb-app .toast button:empty{display:none}
#fb-app.pz *,#fb-app.pz *::before,#fb-app.pz *::after{animation-play-state:paused!important}
@media (max-height:520px){#fb-app .days{display:none!important}#fb-app .top{padding-top:8px;padding-bottom:4px}#fb-app h1{font-size:22px}
  #root.fb #fb-app .seg button{height:32px;min-height:32px}#fb-app .chips{padding-bottom:8px}#root.fb #fb-app .chip{height:36px;min-height:36px}
  #root.fb #fb-app .hero{padding:10px 14px 12px}#fb-app .hero .hb{margin:8px 0 6px}#fb-app .hero .coin{width:50px;height:50px}#fb-app .hero .coin img{width:36px;height:36px}#fb-app .hero .hs:not(.pre){font-size:42px}}
@media (prefers-reduced-motion:reduce){#fb-app *,#fb-app *::before,#fb-app *::after{animation:none!important;transition:none!important}}
`
  root.appendChild(style)

  const app = document.createElement('div')
  app.id = 'fb-app'
  root.appendChild(app)
  function applyTheme() {
    const t = ctx.theme || {}; const c = t.colors || {}
    const dark = isDark()
    app.classList.toggle('dark', dark); app.classList.toggle('light', !dark)
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
  }
  applyTheme()

  app.innerHTML = `
    <div class="top"><div class="t"><div class="eye" data-r="eye">Loading matches…</div><h1 data-r="h1">Matchday</h1></div>
      <div class="seg" role="tablist"><button data-view="scores" role="tab">Scores</button><button data-view="table" role="tab">Table</button></div>
      <button class="ib" data-act="refresh" aria-label="Refresh">${svg(I.refresh, 21)}</button></div>
    <div class="days" data-r="days"></div>
    <div class="chips" data-r="chips"></div>
    <div class="scroll" data-r="scroll"><div data-r="body"></div></div>
    <div class="toast" role="status" aria-live="polite"><span></span><button data-act="toast"></button></div>`
  const $ = (r) => app.querySelector(`[data-r="${r}"]`)
  const elEye = $('eye'); const elH1 = $('h1'); const elDays = $('days'); const elChips = $('chips'); const elScroll = $('scroll'); const elBody = $('body')
  const toastEl = app.querySelector('.toast')

  // ── Images (crests through ctx.image, monogram fallback) ─────────────────
  const imgUrl = (u, w = 96) => {
    if (!u) return ''
    let src = u
    try { const p = new URL(u); if (p.hostname === 'a.espncdn.com' && p.pathname.startsWith('/i/')) src = `https://a.espncdn.com/combiner/i?img=${encodeURIComponent(p.pathname)}&w=${w}&h=${w}` } catch {}
    try { return ctx.image ? ctx.image(src) : src } catch { return src }
  }
  const mono = (abbr, color, size = 22) => `<span class="mono" style="background:${esc(color)};width:${size}px;height:${size}px;flex-basis:${size}px">${esc(String(abbr || '?').slice(0, 3))}</span>`
  const crest = (t, size = 22) => {
    const col = teamCol(t.color, t.alt, t.id)
    if (!t.logo) return mono(t.abbr, col, size)
    return `<span class="crw"><img class="cr" alt="" loading="lazy" decoding="async" src="${esc(imgUrl(t.logo, 64))}" data-mono="${esc(t.abbr)}" data-col="${esc(col)}"></span>`
  }
  const lgLogo = (id) => {
    const m = meta.get(id); const l = LG[id]
    const u = m && (m.logo || m.logoDark)
    return `<span class="lgl" style="${u ? '' : `background:${l.hue}`}">${u ? `<img alt="" src="${esc(imgUrl(u, 64))}" data-lg="${esc(l.cc)}" data-col="${l.hue}">` : `<b>${esc(l.cc)}</b>`}</span>`
  }
  app.addEventListener('error', (e) => {
    const im = e.target
    if (!(im instanceof HTMLImageElement)) return
    const wrap = im.closest('.crw') || im
    if (im.dataset.lg) { const box = im.parentElement; box.style.background = im.dataset.col; box.innerHTML = `<b>${esc(im.dataset.lg)}</b>`; return }
    if (im.closest('.coin')) { im.replaceWith(Object.assign(document.createElement('b'), { textContent: im.dataset.mono || '?', style: 'font-size:18px;font-weight:900;color:#0a2c1a' })); return }
    const tmp = document.createElement('span'); tmp.innerHTML = mono(im.dataset.mono, im.dataset.col || '#64748b')
    wrap.replaceWith(tmp.firstChild)
  }, true)

  // ── Normalise ESPN payloads ───────────────────────────────────────────────
  const statMap = (arr) => { const o = {}; for (const s of arr || []) o[s.name] = Number(s.displayValue); return o }
  function team(c) {
    const t = c?.team || {}
    return {
      id: String(t.id || ''), name: t.displayName || t.name || 'TBD', short: t.shortDisplayName || t.displayName || 'TBD', abbr: t.abbreviation || (t.shortDisplayName || '?').slice(0, 3).toUpperCase(),
      logo: t.logo || t.logos?.[0]?.href || '', color: t.color, alt: t.alternateColor,
      score: c?.score != null && c.score !== '' ? Number(c.score) : null, so: c?.shootoutScore != null ? Number(c.shootoutScore) : null,
      winner: !!c?.winner, form: typeof c?.form === 'string' ? c.form : '', record: c?.records?.[0]?.summary || '', stats: statMap(c?.statistics)
    }
  }
  function norm(ev, lg) {
    const c = ev.competitions?.[0] || {}
    const s = c.status || ev.status || {}
    const ty = s.type || {}
    const comps = c.competitors || []
    const home = team(comps.find((x) => x.homeAway === 'home') || comps[0])
    const away = team(comps.find((x) => x.homeAway === 'away') || comps[1])
    const name = String(ty.name || '')
    let state = ty.state || 'pre'
    let cell = ''
    if (/POSTPONED|CANCEL|ABANDON|SUSPEND|DELAY/.test(name)) { state = 'off'; cell = /POSTPONED/.test(name) ? 'PPD' : /CANCEL/.test(name) ? 'Canc.' : /ABANDON/.test(name) ? 'Aband.' : /SUSPEND/.test(name) ? 'Susp.' : 'Delay' }
    else if (state === 'in') cell = /HALFTIME/.test(name) ? 'HT' : /SHOOTOUT/.test(name) ? 'Pens' : (s.displayClock && s.displayClock !== "0'" ? s.displayClock : ty.shortDetail || 'Live')
    else if (state === 'post') cell = ty.shortDetail || 'FT'
    const evs = []
    for (const d of c.details || []) {
      const side = String(d.team?.id) === home.id ? 'h' : String(d.team?.id) === away.id ? 'a' : ''
      if (!side) continue
      const kind = d.scoringPlay ? (d.ownGoal ? 'og' : d.penaltyKick ? 'pen' : 'goal') : d.redCard ? 'red' : d.yellowCard ? 'yel' : ''
      if (!kind || d.shootout) continue
      const who = d.athletesInvolved?.[0]
      evs.push({ side, kind, min: d.clock?.displayValue || '', v: Number(d.clock?.value) || 0, who: who?.shortName || who?.displayName || '' })
    }
    evs.sort((a, b) => a.v - b.v)
    const hl = (c.headlines || [])[0]
    return {
      id: String(ev.id), lg, date: new Date(ev.date || c.date), state, cell, detail: ty.detail || ty.description || '', home, away, evs,
      venue: c.venue?.fullName || ev.venue?.fullName || '', city: [c.venue?.address?.city, c.venue?.address?.country].filter(Boolean).join(', '),
      tv: (c.broadcasts || []).flatMap((b) => b.names || []).slice(0, 3).join(', '), note: (c.notes || [])[0]?.headline || '',
      recap: hl ? { t: hl.shortLinkText || '', d: hl.description || '' } : null, att: c.attendance || 0
    }
  }

  // ── Network ───────────────────────────────────────────────────────────────
  const bkey = (lg, d) => `${lg}|${d}`
  async function get(url, cacheSeconds) {
    if (!ctx.data?.http) throw new Error('Live data is not available here.')
    const r = await ctx.data.http({ url, cacheSeconds, timeoutMs: 12000 })
    if (!r || r.status < 200 || r.status >= 300) throw new Error(r?.status ? `ESPN answered ${r.status}${r.status >= 500 ? ' — try again in a moment' : ''}.` : 'No answer from ESPN.')
    let data = r.data
    if (!data && r.text) { try { data = JSON.parse(r.text) } catch {} }
    if (!data || typeof data !== 'object') throw new Error('ESPN sent something unreadable.')
    return data
  }
  function fetchBoard(lg, d, force) {
    const k = bkey(lg, d)
    const cur = boards.get(k)
    if (!force && cur && cur.st === 'ok' && Date.now() - cur.at < 60000) return Promise.resolve()
    if (inflight.has(k)) return inflight.get(k)
    if (!cur || cur.st !== 'ok') boards.set(k, { st: 'loading', ev: cur?.ev || [], err: '', at: 0 })
    const isToday = d === todayKey()
    const liveish = cur?.ev?.some((e) => e.state === 'in')
    const p = get(`${SITE}/${lg}/scoreboard?dates=${d}`, liveish ? 15 : isToday ? 45 : diffDays(d, todayKey()) < 0 ? 900 : 300)
      .then((data) => {
        const L = data.leagues?.[0] || {}
        const m = meta.get(lg) || { cal: new Set() }
        for (const lo of L.logos || []) { if (lo.rel?.includes('dark')) m.logoDark = lo.href; else if (!m.logo) m.logo = lo.href }
        if (Array.isArray(L.calendar) && L.calendar.length && typeof L.calendar[0] === 'string') m.cal = new Set(L.calendar.map((s) => s.slice(0, 10).replace(/-/g, '')))
        meta.set(lg, m)
        const ev = (data.events || []).map((e) => norm(e, lg)).filter((e) => e.id)
        ev.sort((a, b) => a.date - b.date)
        for (const e of ev) {
          const sc = `${e.home.score}-${e.away.score}`
          const was = prevScore.get(e.id)
          if (was != null && was !== sc && e.state === 'in') { flash.add(e.id); later(() => { flash.delete(e.id) }, 2600) }
          prevScore.set(e.id, sc)
        }
        boards.set(k, { st: 'ok', ev, err: '', at: Date.now() })
        lastAt = Date.now()
      })
      .catch((err) => {
        const prev = boards.get(k)
        boards.set(k, { st: prev?.ev?.length ? 'stale' : 'err', ev: prev?.ev || [], err: err?.message || 'Could not load.', at: prev?.at || 0 })
      })
      .finally(() => { inflight.delete(k); queueRender() })
    inflight.set(k, p)
    return p
  }
  async function loadDay(d, force) {
    busy++; paintBusy()
    try { await Promise.all(LEAGUES.map((l) => fetchBoard(l.id, d, force))) } finally { busy--; paintBusy(); schedulePoll() }
  }
  function fetchTable(lg, force) {
    const cur = tables.get(lg)
    if (!force && cur && (cur.st === 'ok' || cur.st === 'loading') && Date.now() - (cur.at || Date.now()) < 600000) return Promise.resolve()
    tables.set(lg, { st: 'loading', groups: cur?.groups || null, err: '', at: 0 })
    busy++; paintBusy()
    return get(`${STAND}/${lg}/standings`, 600).then((data) => {
      const kids = data.children?.length ? data.children : data.standings ? [{ name: data.name, standings: data.standings }] : []
      const groups = kids.map((ch) => {
        const rows = (ch.standings?.entries || []).map((en) => {
          const s = {}; for (const x of en.stats || []) s[x.name] = x.displayValue ?? x.value
          const t = en.team || {}
          const lgo = (t.logos || []).find((l) => !l.rel?.includes('dark'))?.href || t.logos?.[0]?.href || ''
          return {
            id: String(t.id || ''), name: t.shortDisplayName || t.displayName || '', abbr: t.abbreviation || '', logo: lgo, color: t.color, alt: t.alternateColor,
            rank: Number(s.rank) || 0, gp: s.gamesPlayed ?? '', w: s.wins ?? '', d: s.ties ?? '', l: s.losses ?? '', gd: s.pointDifferential ?? '', pts: s.points ?? '',
            note: en.note ? { color: hex(en.note.color) || '#94a3b8', desc: en.note.description || '' } : null
          }
        }).sort((a, b) => (a.rank || 99) - (b.rank || 99))
        return { name: ch.name || ch.abbreviation || '', rows }
      }).filter((g) => g.rows.length)
      tables.set(lg, { st: 'ok', groups, err: '', at: Date.now() })
    }).catch((err) => {
      const prev = tables.get(lg)
      tables.set(lg, { st: prev?.groups ? 'stale' : 'err', groups: prev?.groups || null, err: err?.message || 'Could not load the table.', at: 0 })
    }).finally(() => { busy--; paintBusy(); queueRender() })
  }
  function paintBusy() { app.querySelector('[data-act=refresh]')?.classList.toggle('spin', busy > 0) }

  // Live polling: only while today is on screen and a game is live or about to start.
  function schedulePoll() {
    clearLater(pollT); pollT = 0
    if (!alive || ctx.paused || day !== todayKey()) return
    const soon = Date.now() + 10 * 60000
    const hot = LEAGUES.filter((l) => (boards.get(bkey(l.id, day))?.ev || []).some((e) => e.state === 'in' || (e.state === 'pre' && e.date.getTime() < soon)))
    if (!hot.length) return
    pollT = later(async () => {
      pollT = 0
      busy++; paintBusy()
      try { await Promise.all(hot.map((l) => fetchBoard(l.id, day, true))) } finally { busy--; paintBusy(); schedulePoll() }
    }, 30000)
  }
  // Minute-level re-render for "kicks off in …" and "updated … ago".
  function scheduleTick() { clearLater(tickT); if (alive && !ctx.paused) tickT = later(() => { queueRender(); scheduleTick() }, 60000) }

  // ── Followed teams (ctx.store) ────────────────────────────────────────────
  async function loadFavs() {
    try {
      const rows = await ctx.store.list()
      for (const r of rows || []) {
        const k = r?.key || ''; const v = r?.value
        if (k.startsWith('team:') && v && v.id) favs.set(String(v.id), v)
      }
    } catch { toast('Couldn’t load your followed teams') }
  }
  async function toggleFav(t, undoable = true) {
    const id = String(t.id)
    if (favs.has(id)) {
      const old = favs.get(id)
      favs.delete(id); queueRender(); refreshSheet()
      try { await ctx.store.delete(`team:${id}`) } catch { favs.set(id, old); queueRender(); refreshSheet(); toast('Couldn’t save — try again'); return }
      if (undoable) toast(`Unfollowed ${old.name}`, 'Undo', () => toggleFav(old, false))
    } else {
      const v = { id, name: t.name, abbr: t.abbr, logo: t.logo || '', color: hex(t.color) || '', at: Date.now() }
      favs.set(id, v); queueRender(); refreshSheet()
      if (!tipDone) { tipDone = true; savePrefs() }
      try { await ctx.store.put(`team:${id}`, v) } catch { favs.delete(id); queueRender(); refreshSheet(); toast('Couldn’t save — try again'); return }
      if (undoable) toast(`Following ${v.name} — pinned to the top`)
    }
  }

  // ── Toast ─────────────────────────────────────────────────────────────────
  let toastT = 0; let toastFn = null
  function toast(msg, act = '', fn = null) {
    toastEl.querySelector('span').textContent = msg
    toastEl.querySelector('button').textContent = act
    toastFn = fn
    toastEl.classList.add('on')
    clearLater(toastT); toastT = later(() => toastEl.classList.remove('on'), act ? 4200 : 2600)
  }

  // ── Render helpers ────────────────────────────────────────────────────────
  let renderQ = false
  function queueRender() { if (renderQ || !alive) return; renderQ = true; Promise.resolve().then(() => { renderQ = false; if (alive) renderAll() }) }
  const isFav = (e) => favs.has(e.home.id) || favs.has(e.away.id)
  const dayBoards = (d = day) => LEAGUES.map((l) => ({ l, b: boards.get(bkey(l.id, d)) }))
  const allEvents = (d = day) => dayBoards(d).flatMap(({ b }) => b?.ev || [])
  const liveCount = (evs) => evs.filter((e) => e.state === 'in').length
  const sideCls = (e, s) => {
    if (e.state !== 'post' && e.state !== 'in') return ''
    const me = e[s]; const ot = e[s === 'home' ? 'away' : 'home']
    if (e.state === 'in' || me.score == null || ot.score == null) return ''
    if (me.winner || me.score > ot.score || (me.score === ot.score && me.so != null && ot.so != null && me.so > ot.so)) return 'win'
    if (ot.winner || ot.score > me.score || (me.so != null && ot.so != null && ot.so > me.so)) return 'lose'
    return ''
  }
  function statusCell(e) {
    if (e.state === 'in') return `<span class="st lvc">${e.cell === 'HT' ? 'HT' : esc(e.cell)}<small style="opacity:1">${e.cell === 'HT' ? 'Half' : 'Live'}</small></span>`
    if (e.state === 'post') return `<span class="st ft">${esc(e.cell)}</span>`
    if (e.state === 'off') return `<span class="st pp">${esc(e.cell)}</span>`
    const { main, ap } = timeParts(e.date)
    return `<span class="st">${esc(main)}<small>${esc(ap)}</small></span>`
  }
  function line(e, s) {
    const t = e[s]
    const showScore = e.state === 'in' || e.state === 'post'
    return `<span class="ln ${sideCls(e, s)}">${crest(t)}<span class="nm">${esc(t.short)}</span>${favs.has(t.id) ? `<span class="fs">${svg(I.star, 13, 2.2).replace('fill="none"', 'fill="currentColor"')}</span>` : ''}${showScore && t.so != null ? `<span class="so">(${t.so})</span>` : ''}<b class="sc">${showScore && t.score != null ? t.score : ''}</b></span>`
  }
  function row(e) {
    const h = teamCol(e.home.color, e.home.alt, e.home.id); const a = teamCol(e.away.color, e.away.alt, e.away.id)
    return `<button class="m${e.state === 'in' ? ' lvr' : ''}${flash.has(e.id) ? ' goal' : ''}" data-ev="${esc(e.lg)}|${esc(e.id)}" style="--h:${h};--a:${a}" aria-label="${esc(`${e.home.name} vs ${e.away.name}`)}">
      <span class="bar"></span>${statusCell(e)}<span class="tm">${line(e, 'home')}${line(e, 'away')}</span></button>`
  }
  const order = (a, b) => (isFav(b) - isFav(a)) || ((b.state === 'in') - (a.state === 'in')) || (a.date - b.date)
  const scorerList = (e, side) => {
    const goals = e.evs.filter((x) => x.side === side && x.kind !== 'yel' && x.kind !== 'red')
    const by = new Map()
    for (const g of goals) { const k = g.who || 'Goal'; if (!by.has(k)) by.set(k, []); by.get(k).push(g.min + (g.kind === 'pen' ? ' pen' : g.kind === 'og' ? ' og' : '')) }
    return [...by].map(([w, ms]) => `<b>${esc(w)}</b> ${esc(ms.join(', '))}`).join('<br>')
  }
  function countdown(date) {
    const ms = date - Date.now()
    if (ms <= 0) return 'Kick-off any moment'
    const m = Math.round(ms / 60000)
    if (m < 60) return `Kicks off in ${m} min`
    const h = Math.floor(m / 60)
    if (h < 24) return `Kicks off in ${h}h ${pad(m % 60)}m`
    return `Kick-off ${DAYMED.format(date)}`
  }
  function heroScore(e) {
    if (e.state === 'pre' || e.state === 'off') {
      const { main, ap } = timeParts(e.date)
      return `<div class="hs pre"><span>${esc(main)}<span style="font-size:15px;opacity:.7;margin-left:3px">${esc(ap)}</span></span><small>${e.state === 'off' ? esc(e.cell) : diffDays(keyOf(e.date), todayKey()) === 0 ? 'Kick-off' : esc(WD.format(e.date))}</small></div>`
    }
    const h = e.home.score ?? 0; const a = e.away.score ?? 0
    const hw = sideCls(e, 'home') === 'win'; const aw = sideCls(e, 'away') === 'win'
    return `<div class="hs"><span class="${hw ? 'w' : ''}">${h}</span><span class="dash">–</span><span class="${aw ? 'w' : ''}">${a}</span></div>`
  }
  const coin = (t) => `<span class="coin" style="--c:${teamCol(t.color, t.alt, t.id)}">${t.logo ? `<img alt="" src="${esc(imgUrl(t.logo, 112))}" data-mono="${esc(t.abbr)}">` : `<b style="font-size:18px;font-weight:900;color:#0a2c1a">${esc(t.abbr)}</b>`}</span>`
  function statusPill(e) {
    if (e.state === 'in') return `<span class="pill lvp"><span class="dot"></span>${e.cell === 'HT' ? 'Half-time' : `Live · ${esc(e.cell)}`}</span>`
    if (e.state === 'post') return `<span class="pill">${esc(e.cell === 'FT' ? 'Full time' : e.cell)}</span>`
    if (e.state === 'off') return `<span class="pill" style="background:#d97706">${esc(e.detail || e.cell)}</span>`
    return `<span class="pill">${diffDays(keyOf(e.date), todayKey()) === 0 ? 'Up next' : esc(dayLabel(keyOf(e.date)))}</span>`
  }
  const favStar = (t) => favs.has(t.id) ? `<span style="color:#facc15;display:inline-flex;vertical-align:-1px;margin-right:4px">${svg(I.star, 13, 2.2).replace('fill="none"', 'fill="currentColor"')}</span>` : ''
  function hero(e) {
    const h = teamCol(e.home.color, e.home.alt, e.home.id); const a = teamCol(e.away.color, e.away.alt, e.away.id)
    const showSc = (e.state === 'in' || e.state === 'post') && e.evs.some((x) => x.kind !== 'yel' && x.kind !== 'red')
    const metaLine = e.state === 'pre' ? `${svg(I.whistle, 14)}<span>${esc(countdown(e.date))}${e.venue ? ' · ' + esc(e.venue) : ''}</span>` : e.venue ? `${svg(I.pin, 14)}<span>${esc(e.venue)}</span>` : ''
    return `<button class="hero${flash.has(e.id) ? ' goal' : ''}" data-ev="${esc(e.lg)}|${esc(e.id)}" style="--h:${h};--a:${a}">
      <div class="hh"><span class="lgn">${lgLogo(e.lg)}${esc(LG[e.lg].name)}</span>${statusPill(e)}</div>
      <div class="hb"><div class="ht">${coin(e.home)}<span class="nm">${favStar(e.home)}${esc(e.home.short)}</span></div>${heroScore(e)}<div class="ht">${coin(e.away)}<span class="nm">${favStar(e.away)}${esc(e.away.short)}</span></div></div>
      ${showSc ? `<div class="hf"><div>${scorerList(e, 'h')}</div><div>${scorerList(e, 'a')}</div></div>` : ''}
      ${metaLine && !showSc ? `<div class="hm">${metaLine}</div>` : ''}</button>`
  }
  function pickSpotlight(evs) {
    let best = null; let bs = -1e9
    const now = Date.now()
    for (const e of evs) {
      if (e.state === 'off') continue
      let s = 0
      if (e.state === 'in') s += 1000
      if (isFav(e)) s += 600
      if (e.state === 'pre') s += 300 - Math.min(299, Math.abs(e.date - now) / 3600000 * 10)
      if (e.state === 'post') s += 200 - Math.min(199, (now - e.date) / 3600000 * 6) + (e.home.score ?? 0) + (e.away.score ?? 0)
      s -= LG[e.lg].i * 12
      if (s > bs) { bs = s; best = e }
    }
    return best
  }
  const skel = (n = 3) => `<div class="card">${'<div class="skr"><div class="sk" style="width:40px;height:28px"></div><div style="flex:1;display:grid;gap:8px"><div class="sk" style="height:12px;width:70%"></div><div class="sk" style="height:12px;width:52%"></div></div></div>'.repeat(n)}</div>`
  const errorCard = (title, msg, act) => `<div class="card empty"><div class="art" style="border-color:#f59e0b"></div><h3>${esc(title)}</h3><p class="mut">${esc(msg)}</p><button class="btn" data-act="${act}">${svg(I.refresh, 18)}Retry</button></div>`

  // ── Header / strip / chips ────────────────────────────────────────────────
  function renderHead() {
    app.querySelectorAll('.seg button').forEach((b) => { const on = b.dataset.view === view; b.classList.toggle('on', on); b.setAttribute('aria-selected', on) })
    if (view === 'table') {
      elH1.textContent = 'Standings'
      const t = tables.get(tableLg)
      elEye.innerHTML = `${esc(LG[tableLg].name)}${t?.groups?.length > 1 ? ` · ${t.groups.length} groups` : ''}`
      return
    }
    elH1.textContent = 'Matchday'
    const evs = league === 'all' ? allEvents() : boards.get(bkey(league, day))?.ev || []
    const lc = liveCount(evs)
    const dbs = dayBoards().filter(({ l }) => league === 'all' || l.id === league)
    const loading = !dbs.some(({ b }) => b && (b.st === 'ok' || b.st === 'stale'))
    elEye.innerHTML = `<span>${esc(dayLabel(day, true))}</span>${loading ? '' : `<span>·</span>${lc ? `<span class="lv"><span class="dot"></span>${lc} live</span>` : `<span>${evs.length} ${evs.length === 1 ? 'game' : 'games'}</span>`}`}`
  }
  function renderDays() {
    if (view === 'table') { elDays.style.display = 'none'; return }
    elDays.style.display = ''
    const t = todayKey()
    const anchor = Math.abs(diffDays(day, t)) <= 3 ? t : day
    const cal = league !== 'all' ? meta.get(league)?.cal : null
    let h = ''
    for (let i = -3; i <= 3; i++) {
      const k = addDays(anchor, i)
      const d = dateOf(k)
      h += `<button class="day${k === day ? ' on' : ''}${k === t ? ' today' : ''}" data-day="${k}" aria-label="${esc(DAYLONG.format(d))}"><span class="w">${k === t ? 'Today' : esc(WD.format(d))}</span><span class="n">${d.getDate()}</span>${cal && cal.has(k) ? '<i></i>' : ''}</button>`
    }
    elDays.innerHTML = h
  }
  function renderChips() {
    const keep = elChips.scrollLeft
    let h = ''
    if (view === 'scores') {
      const all = allEvents(); const lc = liveCount(all)
      h += `<button class="chip all${league === 'all' ? ' on' : ''}" data-lg="all">All${all.length ? ` <span class="c${lc ? ' l' : ''}">${lc || all.length}</span>` : ''}</button>`
    }
    for (const l of LEAGUES) {
      const sel = view === 'table' ? tableLg === l.id : league === l.id
      let badge = ''
      if (view === 'scores') {
        const b = boards.get(bkey(l.id, day)); const n = b?.ev?.length || 0; const lc = liveCount(b?.ev || [])
        if (n) badge = ` <span class="c${lc ? ' l' : ''}">${lc || n}</span>`
      }
      h += `<button class="chip${sel ? ' on' : ''}" data-lg="${l.id}">${lgLogo(l.id)}${esc(l.short)}${badge}</button>`
    }
    elChips.innerHTML = h
    elChips.scrollLeft = keep
  }

  // ── Scores body ───────────────────────────────────────────────────────────
  function scoresBody() {
    const now = todayKey()
    const foot = `<div class="foot mut">Scores from ESPN · times in your time zone${lastAt ? ` · updated ${esc(TIME.format(new Date(lastAt)))}` : ''}</div>`
    if (league === 'all') {
      const db = dayBoards()
      const evs = db.flatMap(({ b }) => b?.ev || [])
      const pending = db.filter(({ b }) => !b || b.st === 'loading').length
      const failed = db.filter(({ b }) => b && b.st === 'err')
      const stale = db.filter(({ b }) => b && b.st === 'stale')
      if (!evs.length && pending) return `<div class="sk skh"></div>${skel(3)}${skel(2)}`
      if (!evs.length && failed.length === LEAGUES.length) return errorCard('Scores didn’t load', failed[0].b.err || 'ESPN could not be reached.', 'retry')
      let h = ''
      if (failed.length || stale.length) {
        const bad = [...failed, ...stale]; const verb = stale.length ? 'didn’t refresh' : 'didn’t load'
        const who = bad.length <= 2 ? bad.map(({ l }) => esc(l.name)).join(' and ') : `${bad.length} leagues`
        h += `<div class="warn">${svg(I.refresh, 18)}<span>${who} ${verb}</span><button data-act="retry">Retry</button></div>`
      }
      if (!evs.length) {
        return h + `<div class="card empty"><div class="art"></div><h3>A quiet ${diffDays(day, now) === 0 ? 'day' : esc(WD.format(dateOf(day)))}</h3><p class="mut">No games in the top leagues ${diffDays(day, now) === 0 ? 'today' : 'on ' + esc(DAYMED.format(dateOf(day)))}.</p>
          <div class="row2"><button class="btn ghost" data-day="${addDays(day, -1)}">${svg(I.left, 18)}${esc(dayLabel(addDays(day, -1)))}</button><button class="btn" data-day="${addDays(day, 1)}">${esc(dayLabel(addDays(day, 1)))}${svg(I.chev, 18)}</button></div></div>${foot}`
      }
      const spot = pickSpotlight(evs)
      h += spot ? hero(spot) : ''
      if (!tipDone && !favs.size) h += `<div class="tip"><span class="ic">${svg(I.star, 18)}</span><span><b>Follow your club.</b> Open any match and tap Follow — its games jump to the top.</span><button class="ib" data-act="tip" aria-label="Dismiss">${svg(I.x, 18)}</button></div>`
      const groups = db.filter(({ b }) => b?.ev?.length).map(({ l, b }) => ({ l, ev: b.ev.filter((e) => e !== spot).sort(order) }))
      groups.sort((a, b) => (b.ev.some(isFav) - a.ev.some(isFav)) || ((liveCount(b.ev) > 0) - (liveCount(a.ev) > 0)) || (a.l.i - b.l.i))
      for (const g of groups) {
        const all = boards.get(bkey(g.l.id, day)).ev; const lc = liveCount(all)
        h += `<div class="card"><button class="lh" data-lg="${g.l.id}">${lgLogo(g.l.id)}<span class="tt">${esc(g.l.name)}</span><span class="ct ${lc ? 'lv' : 'mut'}">${lc ? `<span class="dot"></span>${lc} live` : `${all.length} ${all.length === 1 ? 'game' : 'games'}`}</span>${svg(I.chev, 18)}</button>${g.ev.map(row).join('')}</div>`
      }
      if (pending) h += skel(2)
      return h + foot
    }
    // one league
    const b = boards.get(bkey(league, day))
    if (!b || (b.st === 'loading' && !b.ev.length)) return `<div class="sk skh"></div>${skel(4)}`
    if (b.st === 'err') return errorCard(`${LG[league].name} didn’t load`, b.err, 'retry')
    let h = b.st === 'stale' ? `<div class="warn">${svg(I.refresh, 18)}<span>Couldn’t refresh — showing earlier scores</span><button data-act="retry">Retry</button></div>` : ''
    if (!b.ev.length) {
      const cal = [...(meta.get(league)?.cal || [])].sort()
      const next = cal.find((k) => k > day); const prev = [...cal].reverse().find((k) => k < day)
      h += `<div class="card empty"><div class="art"></div><h3>No ${esc(LG[league].name)} games</h3><p class="mut">${diffDays(day, now) === 0 ? 'Nothing on today' : 'Nothing on ' + esc(DAYMED.format(dateOf(day)))}${next ? `. Next matchday: ${esc(DAYLONG.format(dateOf(next)))}.` : '.'}</p>
        <div class="row2">${prev ? `<button class="btn ghost" data-day="${prev}">${svg(I.left, 18)}Last matchday</button>` : `<button class="btn ghost" data-day="${addDays(day, -1)}">${svg(I.left, 18)}${esc(dayLabel(addDays(day, -1)))}</button>`}${next ? `<button class="btn" data-day="${next}">Next matchday${svg(I.chev, 18)}</button>` : `<button class="btn" data-day="${addDays(day, 1)}">${esc(dayLabel(addDays(day, 1)))}${svg(I.chev, 18)}</button>`}</div></div>`
      return h + `<div class="foot mut">Scores from ESPN</div>`
    }
    const spot = pickSpotlight(b.ev)
    h += spot ? hero(spot) : ''
    const rest = b.ev.filter((e) => e !== spot)
    const sec = [['Live', rest.filter((e) => e.state === 'in')], ['Upcoming', rest.filter((e) => e.state === 'pre' || e.state === 'off')], ['Full time', rest.filter((e) => e.state === 'post')]]
    for (const [name, list] of sec) {
      if (!list.length) continue
      list.sort(order)
      h += `<div class="card"><div class="sh">${name === 'Live' ? '<span class="dot"></span>' : ''}${name}</div>${list.map(row).join('')}</div>`
    }
    return h + foot
  }

  // ── Table body ────────────────────────────────────────────────────────────
  function tableBody() {
    const t = tables.get(tableLg)
    if (!t || (t.st === 'loading' && !t.groups)) return `<div class="card">${'<div class="skr"><div class="sk" style="width:20px;height:14px"></div><div class="sk" style="width:24px;height:24px;border-radius:50%"></div><div class="sk" style="flex:1;height:13px"></div><div class="sk" style="width:60px;height:13px"></div></div>'.repeat(10)}</div>`
    if (t.st === 'err') return errorCard('The table didn’t load', t.err, 'retry')
    if (!t.groups?.length) return `<div class="card empty"><div class="art"></div><h3>No table yet</h3><p class="mut">ESPN has no standings for ${esc(LG[tableLg].name)} right now.</p></div>`
    let h = t.st === 'stale' ? `<div class="warn">${svg(I.refresh, 18)}<span>Couldn’t refresh the table</span><button data-act="retry">Retry</button></div>` : ''
    const zones = new Map()
    for (const g of t.groups) {
      h += `<div class="card">${t.groups.length > 1 ? `<div class="gt"><span>${esc(g.name)}</span></div>` : ''}<div class="tb">
        <div class="tr hd"><span></span><span class="rk">#</span><span></span><span class="nm">Team</span><span class="n">P</span><span class="n">GD</span><span class="pts">Pts</span></div>`
      for (const r of g.rows) {
        if (r.note?.desc) zones.set(r.note.desc, r.note.color)
        const gd = String(r.gd)
        h += `<button class="tr${favs.has(r.id) ? ' fv' : ''}" data-team="${esc(r.id)}" aria-label="${esc(`${r.name}, ${r.pts} points`)}"><span class="z" style="background:${r.note ? r.note.color : 'transparent'}"></span><span class="rk">${esc(r.rank || '')}</span><span class="crs">${crest(r)}</span><span class="nm"><span>${esc(r.name)}</span>${favs.has(r.id) ? `<span class="fs" style="color:#eab308;display:inline-flex">${svg(I.star, 12, 2.2).replace('fill="none"', 'fill="currentColor"')}</span>` : ''}</span><span class="n mut">${esc(r.gp)}</span><span class="n">${esc(gd)}</span><span class="pts">${esc(r.pts)}</span></button>`
      }
      h += '</div></div>'
    }
    if (zones.size) h = h.replace(/<\/div><\/div>$/, `</div><div class="lgd">${[...zones].map(([d, c]) => `<span><i style="background:${c}"></i>${esc(d)}</span>`).join('')}</div></div>`)
    return h + `<div class="foot mut">Tap a team to follow it · standings from ESPN</div>`
  }

  function renderAll() {
    renderHead(); renderDays(); renderChips()
    const k = `${view}|${view === 'table' ? tableLg : league + '|' + day}`
    const fresh = k !== lastKey
    const html = view === 'table' ? tableBody() : scoresBody()
    const isSkel = /^<div class="(sk skh|card"><div class="skr)/.test(html)
    if (elBody.__html !== html) {
      const fromSkel = elBody.__skel && !isSkel
      elBody.innerHTML = html; elBody.__html = html; elBody.__skel = isSkel
      elBody.className = (fresh || fromSkel) && !reduced ? 'anim' : ''
    }
    if (fresh) { lastKey = k; elScroll.scrollTop = 0 }
  }

  // ── Match sheet ───────────────────────────────────────────────────────────
  let sheet = null
  function findEvent(ref) {
    const [lg, id] = ref.split('|')
    for (const [k, b] of boards) if (k.startsWith(lg + '|')) { const e = b.ev.find((x) => x.id === id); if (e) return e }
    return null
  }
  function statRows(e) {
    const H = e.home.stats; const A = e.away.stats
    const keys = [['totalShots', 'Shots'], ['shotsOnTarget', 'On target'], ['wonCorners', 'Corners'], ['foulsCommitted', 'Fouls']]
    const hc = teamCol(e.home.color, e.home.alt, e.home.id); const ac = teamCol(e.away.color, e.away.alt, e.away.id)
    let h = ''
    const ph = H.possessionPct; const pa = A.possessionPct
    if (Number.isFinite(ph) && Number.isFinite(pa) && ph + pa > 0) {
      h += `<div class="sr"><div class="lab"><span>${Math.round(ph)}%</span><span>Possession</span><span>${Math.round(pa)}%</span></div></div><div class="poss" style="margin-top:-6px"><span style="width:${ph}%;background:${hc};color:${inkOn(hc)}">${esc(e.home.abbr)}</span><span style="width:${pa}%;background:${ac};color:${inkOn(ac)}">${esc(e.away.abbr)}</span></div>`
    }
    for (const [k, lab] of keys) {
      const a = H[k]; const b = A[k]
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue
      const m = Math.max(a, b, 1)
      h += `<div class="sr"><div class="lab"><span>${a}</span><span>${lab}</span><span>${b}</span></div><div class="bars"><i><s style="width:${(a / m) * 100}%;background:${hc}"></s></i><i><s style="width:${(b / m) * 100}%;background:${ac}"></s></i></div></div>`
    }
    return h
  }
  function timeline(e) {
    if (!e.evs.length) return ''
    const icon = (x) => x.kind === 'yel' ? '<span class="card-i" style="background:#facc15"></span>' : x.kind === 'red' ? '<span class="card-i" style="background:#ef4444"></span>' : `<span style="color:var(--accTx);display:inline-flex">${svg(I.ball, 16, 1.7)}</span>`
    const tag = (x) => x.kind === 'pen' ? '<em>pen</em>' : x.kind === 'og' ? '<em>own goal</em>' : ''
    let h = ''; let ht = false
    for (const x of e.evs) {
      if (!ht && x.v > 2700 && !/^45'\+/.test(x.min)) { ht = true; h += '<div class="ti brk"><span></span><span class="mn">HT</span><span></span></div>' }
      const ev = (side) => side === 'l' ? `<span class="ev l">${tag(x)}<b>${esc(x.who)}</b>${icon(x)}</span>` : `<span class="ev r">${icon(x)}<b>${esc(x.who)}</b>${tag(x)}</span>`
      const g = x.kind !== 'yel' && x.kind !== 'red'
      h += `<div class="ti${g ? ' g' : ''}">${x.side === 'h' ? ev('l') : '<span></span>'}<span class="mn">${esc(x.min)}</span>${x.side === 'a' ? ev('r') : '<span></span>'}</div>`
    }
    if (e.state === 'post') h += '<div class="ti brk"><span></span><span class="mn">FT</span><span></span></div>'
    return `<div class="sec"><h4>Timeline</h4><div class="tl">${h}</div></div>`
  }
  function formPills(f) {
    if (!f) return '<span class="mut" style="font-size:13px">—</span>'
    const col = { W: '#16a34a', D: '#94a3b8', L: '#ef4444' }
    return `<span class="form">${[...f.slice(-5)].map((c) => `<i style="background:${col[c] || '#94a3b8'}">${esc(c)}</i>`).join('')}</span>`
  }
  function sheetHTML(e) {
    const h = teamCol(e.home.color, e.home.alt, e.home.id); const a = teamCol(e.away.color, e.away.alt, e.away.id)
    const showSc = (e.state === 'in' || e.state === 'post') && e.evs.some((x) => x.kind !== 'yel' && x.kind !== 'red')
    const fb = (t) => `<button class="fb${favs.has(t.id) ? ' on' : ''}" data-fav="${esc(t.id)}">${svg(I.star, 18)}<span class="t">${favs.has(t.id) ? 'Following' : 'Follow'} ${esc(t.abbr)}</span></button>`
    const stats = statRows(e)
    const pre = e.state === 'pre' || e.state === 'off'
    return `<div class="dh" style="--h:${h};--a:${a}"><div class="grab"><span></span></div><button class="ib" data-close aria-label="Close">${svg(I.x, 18)}</button>
        <div class="hh"><span class="lgn">${lgLogo(e.lg)}${esc(LG[e.lg].name)}</span>${statusPill(e)}</div>
        <div class="hb"><div class="ht">${coin(e.home)}<span class="nm">${esc(e.home.name)}</span></div>${heroScore(e)}<div class="ht">${coin(e.away)}<span class="nm">${esc(e.away.name)}</span></div></div>
        ${showSc ? `<div class="scorers"><div>${scorerList(e, 'h')}</div><div>${scorerList(e, 'a')}</div></div>` : ''}
        ${e.state === 'pre' ? `<div class="cd">${esc(countdown(e.date))}</div>` : ''}</div>
      <div class="fol">${fb(e.home)}${fb(e.away)}</div>
      ${e.recap && (e.recap.t || e.recap.d) ? `<div class="sec"><h4>Recap</h4><div class="recap">${e.recap.t ? `<b>${esc(e.recap.t)}</b>` : ''}${esc(e.recap.d)}</div></div>` : ''}
      ${timeline(e)}
      ${stats ? `<div class="sec"><h4>Match stats</h4>${stats}</div>` : ''}
      ${pre || !e.evs.length ? `<div class="sec"><h4>Form</h4><div class="info">
        <div class="fr"><span class="nm">${crest(e.home)}${esc(e.home.short)}${e.home.record ? ` <span class="mut" style="font-weight:600">${esc(e.home.record)}</span>` : ''}</span>${formPills(e.home.form)}</div>
        <div class="fr"><span class="nm">${crest(e.away)}${esc(e.away.short)}${e.away.record ? ` <span class="mut" style="font-weight:600">${esc(e.away.record)}</span>` : ''}</span>${formPills(e.away.form)}</div></div></div>` : ''}
      <div class="sec"><h4>Match info</h4><div class="info">
        <div>${svg(I.whistle, 18)}<span>${esc(DAYLONG.format(e.date))} · ${esc(TIME.format(e.date))}</span></div>
        ${e.venue ? `<div>${svg(I.pin, 18)}<span>${esc(e.venue)}${e.city ? ` · ${esc(e.city)}` : ''}</span></div>` : ''}
        ${e.tv ? `<div>${svg(I.tv, 18)}<span>${esc(e.tv)}</span></div>` : ''}
        ${e.att ? `<div>${svg(I.ball, 18, 1.7)}<span>${new Intl.NumberFormat(LOC).format(e.att)} in attendance</span></div>` : ''}
      </div></div>
      <div class="foot mut" style="padding-top:14px">Match data from ESPN</div>`
  }
  function openMatch(ref) {
    const e = findEvent(ref)
    if (!e) return
    if (sheet) sheet.close(true)
    const layer = document.createElement('div')
    layer.className = 'layer'
    layer.innerHTML = `<div class="scrim" data-close></div><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(`${e.home.name} vs ${e.away.name}`)}"><div class="shb">${sheetHTML(e)}</div></div>`
    app.appendChild(layer)
    const panel = layer.querySelector('.sheet')
    void layer.offsetHeight
    layer.classList.add('open')
    const s = { layer, panel, ref, body: layer.querySelector('.shb'), closed: false }
    s.close = (instant) => {
      if (s.closed) return
      s.closed = true
      if (sheet === s) sheet = null
      layer.classList.remove('open')
      panel.style.transform = ''
      if (instant || reduced) layer.remove(); else later(() => layer.remove(), 360)
    }
    layer.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-close]')) return s.close()
      const f = ev.target.closest('[data-fav]')
      if (f) { const cur = findEvent(s.ref); const t = cur && [cur.home, cur.away].find((x) => x.id === f.dataset.fav); if (t) toggleFav(t) }
    })
    // Swipe down to dismiss — from the header, or anywhere once the sheet is scrolled to the top.
    let sy = 0; let dy = 0; let dragging = false; let armed = false
    panel.addEventListener('pointerdown', (ev) => { if (ev.target.closest('button')) return; armed = !!ev.target.closest('.dh') || s.body.scrollTop <= 0; sy = ev.clientY; dy = 0; dragging = false })
    panel.addEventListener('pointermove', (ev) => {
      if (!armed) return
      const d = ev.clientY - sy
      if (!dragging) { if (d > 8 && (ev.target.closest('.dh') || s.body.scrollTop <= 0)) { dragging = true; panel.classList.add('drag'); panel.setPointerCapture?.(ev.pointerId) } else if (d < -4) armed = false; else return }
      dy = Math.max(0, d); panel.style.transform = `translateY(${dy}px)`
    })
    const up = () => { armed = false; if (!dragging) return; dragging = false; panel.classList.remove('drag'); if (dy > 100) s.close(); else panel.style.transform = '' }
    panel.addEventListener('pointerup', up); panel.addEventListener('pointercancel', up)
    sheet = s
  }
  function refreshSheet() {
    if (!sheet || sheet.closed) return
    const e = findEvent(sheet.ref)
    if (!e) return
    const top = sheet.body.scrollTop
    sheet.body.innerHTML = sheetHTML(e)
    sheet.body.scrollTop = top
  }

  // ── Events ────────────────────────────────────────────────────────────────
  app.addEventListener('click', (ev) => {
    const t = ev.target
    if (t.closest('.layer')) return
    const b = t.closest('button')
    if (!b) return
    if (b.dataset.view) {
      if (b.dataset.view === view) return
      view = b.dataset.view
      if (view === 'table') { if (league !== 'all') tableLg = league; fetchTable(tableLg) }
      else if (LG[tableLg] && league !== 'all') league = tableLg
      savePrefs(); renderAll(); centerChip(); return
    }
    if (b.dataset.day) { day = b.dataset.day; renderAll(); loadDay(day); return }
    if (b.dataset.lg) {
      const id = b.dataset.lg
      if (view === 'table') { if (id === 'all' || id === tableLg) return; tableLg = id; fetchTable(tableLg) }
      else { if (id === league) { elScroll.scrollTo?.({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); return } league = id }
      savePrefs(); renderAll(); centerChip(); return
    }
    if (b.dataset.ev) { openMatch(b.dataset.ev); return }
    if (b.dataset.team) {
      const tb = tables.get(tableLg)
      const r = tb?.groups?.flatMap((g) => g.rows).find((x) => x.id === b.dataset.team)
      if (r) toggleFav(r)
      return
    }
    const act = b.dataset.act
    if (act === 'refresh' || act === 'retry') {
      if (view === 'table') fetchTable(tableLg, true)
      else loadDay(day, true)
      queueRender()
    } else if (act === 'tip') { tipDone = true; savePrefs(); queueRender() }
    else if (act === 'toast') { const f = toastFn; toastFn = null; toastEl.classList.remove('on'); f?.() }
  })
  function centerChip() {
    const on = elChips.querySelector('.chip.on')
    if (!on) return
    const target = on.offsetLeft - (elChips.clientWidth - on.offsetWidth) / 2
    elChips.scrollTo?.({ left: Math.max(0, target), behavior: reduced ? 'auto' : 'smooth' })
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  ctx.onThemeChange?.(() => { applyTheme(); elBody.__html = ''; renderAll(); refreshSheet() })
  ctx.onPause?.(() => { app.classList.add('pz'); clearLater(pollT); pollT = 0; clearLater(tickT); tickT = 0 })
  ctx.onResume?.(() => {
    app.classList.remove('pz')
    const t = todayKey()
    if (view === 'scores') loadDay(day, day === t)
    else fetchTable(tableLg)
    scheduleTick(); queueRender()
  })
  ctx.onCleanup?.(() => {
    alive = false
    for (const t of timers) clearTimeout(t)
    timers.clear()
    sheet?.close(true)
  })

  // ── Boot: skeleton first, then live data ──────────────────────────────────
  renderAll()
  centerChip()
  const favP = loadFavs().then(() => queueRender())
  const work = [loadDay(day)]
  if (view === 'table') work.push(fetchTable(tableLg))
  scheduleTick()
  await Promise.allSettled([favP, ...work])
  renderAll()
}
