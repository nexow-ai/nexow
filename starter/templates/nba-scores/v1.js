// nexow:mobile-ready
// NBA Scores — tonight's slate on a courtside jumbotron. Live scores, quarter clocks and win
// probability for every game of the day, a date strip to move between game days, a game sheet
// (line score, game-flow chart you can scrub, top performers, team stats, box score, recent
// plays; matchup predictor and form before tip-off), conference standings with play-in lines,
// and teams you follow pinned to the top.
//
// DATA   ESPN public site API (keyless, through ctx.data.http):
//        scoreboard  https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard[?dates=YYYYMMDD]
//                    { day:{date}, leagues:[{season, calendar:[iso…]}], events:[{ id, date, status, competitions:[{ competitors, situation, headlines, broadcasts, venue }] }] }
//        summary     …/nba/summary?event=<id>   { plays, winprobability, leaders, boxscore:{teams, players}, predictor, lastFiveGames, gameInfo }
//        standings   https://site.api.espn.com/apis/v2/sports/basketball/nba/standings   { children:[{ name, standings:{ entries:[{ team, stats }] } }] }
//        Polls gently: every 20 s while a game on the shown day is live, 60 s near tip-off, 5 min otherwise.
//
// STORAGE ctx.store — one key per followed team (merge-friendly): team:<espnId> -> { id, abbr, at }
//        ctx.state — UI prefs + a small offline cache: tab, conf, hint, cache { at, day, games ≤ 16 }
//
// Nothing invented is shown as live: on network failure the last real slate is shown labelled
// "Offline", or an error with Retry; the optional sample slate carries a permanent banner.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('nbx')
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
  const lum = (h) => { const c = hexRgb(h) || [128, 128, 128]; const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]) }
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
  let dark = false
  let P = {}
  const JUMBO = '#10162a'
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    // Signature: hardwood "court orange" on warm paper, with a navy jumbotron hero in both themes.
    const ac = dark ? '#ff8a45' : '#dc550c'
    const bg = dark ? mix(bg0, '#0b0d14', 0.6) : mix(bg0, '#f4f0ea', 0.9)
    const sf = dark ? mix(bg, '#ffffff', 0.05) : '#ffffff'
    P = { ac, tx, bg, sf, mu: mix(tx, bg, 0.47), live: dark ? '#ff5a5f' : '#e5323b', hair: dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#2a1a0a', 0.09) }
    const v = {
      '--bg': bg, '--sf': sf, '--sf2': dark ? mix(bg, '#ffffff', 0.09) : mix('#ffffff', '#c26b2b', 0.07), '--tx': tx, '--mu': P.mu, '--hair': P.hair,
      '--ac': ac, '--ac-soft': dark ? mix(bg, ac, 0.2) : mix('#ffffff', ac, 0.11), '--ac-ink': dark ? '#2a1203' : '#ffffff', '--live': P.live,
      '--shadow': dark ? 'none' : '0 1px 2px rgba(60,35,10,.05), 0 10px 26px rgba(60,35,10,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.1)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.62)' : 'rgba(30,18,8,.36)', '--jb': JUMBO
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }
  // Team colour that stays readable on a given surface (ESPN gives a primary + an alternate).
  function tcol(t, on) {
    const cands = [t?.color, t?.alt, TEAMS[t?.abbr]?.[1]].filter((x) => hexRgb(x)).map((x) => '#' + String(x).replace('#', ''))
    for (const x of cands) if (contrast(x, on) >= 2.1) return x
    return cands.length ? mix(cands[0], lum(on) > 0.4 ? '#000000' : '#ffffff', 0.45) : P.ac
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const pad = (n) => String(n).padStart(2, '0')
  const keyDate = (k) => new Date(Date.UTC(+k.slice(0, 4), +k.slice(4, 6) - 1, +k.slice(6, 8), 12))
  const dateKey = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`
  const addDays = (k, n) => { const d = keyDate(k); d.setUTCDate(d.getUTCDate() + n); return dateKey(d) }
  const fU = (o) => new Intl.DateTimeFormat(LOC, { timeZone: 'UTC', ...o })
  const fWd = fU({ weekday: 'short' }), fD = fU({ day: 'numeric' }), fLong = fU({ weekday: 'short', month: 'short', day: 'numeric' }), fMon = fU({ month: 'short' })
  const fTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const fDT = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  const nf = new Intl.NumberFormat(LOC)
  const pct = new Intl.NumberFormat(LOC, { style: 'percent', maximumFractionDigits: 0 })
  const ago = (ms) => { const s = Math.round((Date.now() - ms) / 1000); if (s < 15) return 'just now'; if (s < 60) return `${s}s ago`; const m = Math.round(s / 60); if (m < 60) return `${m} min ago`; const h = Math.round(m / 60); return h < 36 ? `${h} h ago` : `${Math.round(h / 24)} days ago` }
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5M4 13a8 8 0 0 0 14.6 4.5"/><path d="M5 3v4h4M19 21v-4h-4"/>',
    star: '<path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    chev: '<path d="M9 6l6 6-6 6"/>',
    wifi: '<path d="M4 9.5a12 12 0 0 1 16 0M7 13a7.5 7.5 0 0 1 10 0M10.2 16.4a3 3 0 0 1 3.6 0"/><path d="M3 3l18 18"/>',
    flask: '<path d="M9.5 3.5h5M10.5 3.5v5.2L5.4 18a2 2 0 0 0 1.8 2.9h9.6a2 2 0 0 0 1.8-2.9l-5.1-9.3V3.5"/><path d="M7.6 14.5h8.8"/>',
    tv: '<rect x="3" y="5" width="18" height="12" rx="2.5"/><path d="M8 21h8"/>',
    pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>'
  }
  const imgUrl = (u) => { if (!u) return ''; try { return typeof ctx.image === 'function' ? ctx.image(u) : u } catch { return '' } }
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  cleanups.push(() => timers.forEach(clearTimeout))

  // abbr -> [ESPN id, primary colour, nickname] — only a fallback for monograms and the team picker.
  const TEAMS = {
    ATL: [1, '#c8102e', 'Hawks'], BOS: [2, '#008348', 'Celtics'], NO: [3, '#0a2240', 'Pelicans'], CHI: [4, '#ce1141', 'Bulls'], CLE: [5, '#860038', 'Cavaliers'],
    DAL: [6, '#0064b1', 'Mavericks'], DEN: [7, '#0e2240', 'Nuggets'], DET: [8, '#1d428a', 'Pistons'], GS: [9, '#fdb927', 'Warriors'], HOU: [10, '#ce0e2d', 'Rockets'],
    IND: [11, '#0c2340', 'Pacers'], LAC: [12, '#c8102e', 'Clippers'], LAL: [13, '#552583', 'Lakers'], MIA: [14, '#98002e', 'Heat'], MIL: [15, '#00471b', 'Bucks'],
    MIN: [16, '#266092', 'Timberwolves'], BKN: [17, '#444444', 'Nets'], NY: [18, '#1d428a', 'Knicks'], ORL: [19, '#0150b5', 'Magic'], PHI: [20, '#1d428a', '76ers'],
    PHX: [21, '#29127a', 'Suns'], POR: [22, '#e03a3e', 'Trail Blazers'], SAC: [23, '#5a2d81', 'Kings'], SA: [24, '#8a9399', 'Spurs'], OKC: [25, '#007ac1', 'Thunder'],
    UTAH: [26, '#4e008e', 'Jazz'], WSH: [27, '#e31837', 'Wizards'], TOR: [28, '#d91244', 'Raptors'], MEM: [29, '#5d76a9', 'Grizzlies'], CHA: [30, '#008ca8', 'Hornets']
  }
  const ABBR_BY_ID = Object.fromEntries(Object.entries(TEAMS).map(([a, v]) => [String(v[0]), a]))
  const logoSrc = (abbr, onDark) => abbr ? `https://a.espncdn.com/i/teamlogos/nba/500${onDark ? '-dark' : ''}/scoreboard/${String(abbr).toLowerCase()}.png` : ''
  const logo = (t, cls = '', onDark = dark) => {
    const a = t?.abbr || ''
    const col = hexRgb(t?.color) ? '#' + String(t.color).replace('#', '') : TEAMS[a]?.[1] || '#888888'
    const u = imgUrl(logoSrc(a, onDark))
    return `<span class="lg ${cls}" style="--tc:${col}"><b>${esc(a.slice(0, 3))}</b>${u ? `<img alt="" src="${esc(u)}" decoding="async">` : ''}</span>`
  }

  // ───────────────────────── state ─────────────────────────
  const st0 = ctx.state || {}
  const S = {
    tab: st0.tab === 'standings' ? 'standings' : 'scores', conf: st0.conf === 'west' ? 'west' : 'east', hint: st0.hint !== false,
    today: null, day: null, games: [], mode: 'loading', err: '', season: '', calendar: new Set(), updatedAt: 0, offlineAt: 0,
    standings: null, stErr: '', stLoading: false, follow: new Map(), sums: new Map(), inflight: false, nextAt: 0, failMsg: ''
  }
  const saveState = (p) => { try { ctx.setState(p) } catch {} }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'nba-app'
  app.innerHTML = `
<style>
#root.nbx{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.nbx>#nba-app{overflow:hidden!important;overflow:clip!important;min-height:0}
#nba-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;overflow:clip!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#nba-app *{box-sizing:border-box}
#root #nba-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;text-align:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s,background-color .2s,color .2s,box-shadow .2s}
#root #nba-app svg,#root #nba-app canvas{max-height:none!important;max-width:none!important}
#root #nba-app :is(h1,h2,h3,h4,p,label,li){overflow-wrap:normal}
#root #nba-app :is(.ib,.seg button,.dp,.gm,.hero,.cta,.ghost,.pk,.sr,.tg button):active{transform:scale(.965)}
#nba-app .ic{width:20px;height:20px;flex:none}
#nba-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#nba-app .hd{display:flex;align-items:center;gap:8px;padding:2px 2px 0}
#nba-app .hd .t{flex:1;min-width:0}
#nba-app .eyebrow{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden}
#nba-app .eyebrow .ball{width:13px;height:13px;flex:none}
#nba-app h1{margin:2px 0 0;font-size:clamp(25px,7.6vw,31px);line-height:1.05;font-weight:850;letter-spacing:-.03em;white-space:nowrap}
#nba-app .upd{display:flex;align-items:center;gap:6px;margin-top:3px;font-size:12.5px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nba-app .dot{width:7px;height:7px;border-radius:50%;background:var(--live);flex:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--live) 22%,transparent);animation:nb-pulse 1.8s ease-in-out infinite}
#nba-app .upd .dot{margin-left:3px}
#nba-app .dot.off{background:var(--mu);box-shadow:none;animation:none}
#root #nba-app .ib{position:relative;width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:var(--sf);color:var(--tx);box-shadow:var(--shadow);border:var(--border);flex:none}
#nba-app .ib.spin .ic{animation:nb-spin .8s linear infinite}
#nba-app .ib.on{color:var(--ac)}
#nba-app .ib.on .ic{fill:currentColor}
#nba-app .seg{display:flex;gap:4px;padding:4px;margin-top:12px;border-radius:16px;background:var(--sf2)}
#root #nba-app .seg button{flex:1;height:38px;border-radius:12px;font-size:14.5px;font-weight:750;color:var(--mu);text-align:center}
#root #nba-app .seg button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#nba-app .seg.sm{margin-top:0;padding:3px;border-radius:13px}
#root #nba-app .seg.sm button{height:32px;font-size:13.5px;border-radius:10px}
/* date strip */
#nba-app .dates{display:flex;gap:6px;margin:12px -16px 0;padding:2px 16px 4px;overflow-x:auto;scrollbar-width:none;scroll-snap-type:x proximity;touch-action:pan-x pan-y}
#nba-app .dates::-webkit-scrollbar{display:none}
#root #nba-app :is(.dates,.picks,.bx){max-width:none!important}
#root #nba-app .dp{position:relative;flex:none;width:52px;height:60px;border-radius:18px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);scroll-snap-align:center;text-align:center}
#nba-app .dp small{font-size:11px;font-weight:750;color:var(--mu);text-transform:uppercase;letter-spacing:.04em}
#nba-app .dp b{font-size:19px;font-weight:850;letter-spacing:-.02em;line-height:1}
#nba-app .dp i{position:absolute;bottom:6px;width:4px;height:4px;border-radius:2px;background:var(--ac);opacity:.75}
#root #nba-app .dp.on{background:var(--ac);color:var(--ac-ink);box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 32%,transparent)}
#nba-app .dp.on small{color:inherit;opacity:.85}
#nba-app .dp.on i{background:var(--ac-ink)}
#nba-app .dp.today:not(.on) b{color:var(--ac)}
/* jumbotron */
#root #nba-app .hero{position:relative;display:block;width:100%;margin-top:12px;padding:14px 14px 12px;border-radius:26px;background:radial-gradient(120% 90% at 0% 0%,color-mix(in srgb,var(--ca) 42%,transparent),transparent 60%),radial-gradient(120% 90% at 100% 0%,color-mix(in srgb,var(--ch) 42%,transparent),transparent 60%),linear-gradient(170deg,#18203a,var(--jb) 70%);color:#f3f5fb;overflow:hidden;box-shadow:0 14px 34px rgba(16,22,42,.28);white-space:normal;animation:nb-in .5s both}
#nba-app .hero .court{position:absolute;inset:0;width:100%;height:100%;opacity:.13;pointer-events:none}
#nba-app .hero .top{position:relative;display:flex;align-items:center;gap:8px;font-size:11.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:rgba(243,245,251,.62)}
#nba-app .hero .top .lab{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#nba-app .pill{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 10px;border-radius:12px;background:rgba(255,255,255,.1);font-size:12px;font-weight:800;letter-spacing:.02em;text-transform:none;color:#fff;white-space:nowrap;flex:none}
#nba-app .pill.live{background:color-mix(in srgb,var(--live) 85%,#000)}
#nba-app .pill.live .dot{background:#fff;box-shadow:0 0 0 3px rgba(255,255,255,.25)}
#nba-app .hero .mt{position:relative;display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:6px;margin-top:10px}
#nba-app .hero .sd{display:flex;flex-direction:column;align-items:center;min-width:0;gap:5px}
#nba-app .hero .sd .nm{font-size:15px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
#nba-app .hero .sd .rc{font-size:12px;font-weight:650;color:rgba(243,245,251,.55)}
#nba-app .hero .sc{display:flex;align-items:center;gap:8px;font-size:clamp(44px,13.5vw,56px);font-weight:850;letter-spacing:-.04em;line-height:1}
#nba-app .hero .sc em{font-style:normal;font-size:22px;color:rgba(243,245,251,.35);font-weight:700}
#nba-app .hero .sc .lose{color:rgba(243,245,251,.5)}
#nba-app .hero .tip{display:flex;flex-direction:column;align-items:center;gap:2px;text-align:center}
#nba-app .hero .tip b{font-size:30px;font-weight:850;letter-spacing:-.03em;line-height:1}
#nba-app .hero .tip small{font-size:12px;font-weight:700;color:rgba(243,245,251,.6)}
#nba-app .hero .flow{position:relative;margin-top:10px;height:62px}
#nba-app .hero .wp{position:relative;margin-top:10px}
#nba-app .wpbar{display:flex;height:8px;border-radius:4px;overflow:hidden;background:rgba(127,127,127,.25);gap:2px}
#nba-app .wpbar i{display:block;height:100%;transition:flex-grow .8s cubic-bezier(.3,1,.4,1)}
#nba-app .wpl{display:flex;justify-content:space-between;margin-top:5px;font-size:12px;font-weight:750;white-space:nowrap}
#nba-app .hero .wpl{color:rgba(243,245,251,.75)}
#nba-app .hero .lp{position:relative;margin-top:9px;padding-top:9px;border-top:1px solid rgba(255,255,255,.1);font-size:13px;font-weight:600;color:rgba(243,245,251,.78);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nba-app .hero .lp b{color:#fff;font-weight:800}
/* logos */
#nba-app .lg{position:relative;display:inline-grid;place-items:center;width:28px;height:28px;border-radius:50%;flex:none;background:color-mix(in srgb,var(--tc) 20%,transparent)}
#nba-app .lg b{font-size:9px;font-weight:850;letter-spacing:.02em;color:var(--tc);filter:saturate(1.2)}
#nba-app .lg img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;opacity:0;transition:opacity .3s}
#nba-app .lg img.ok{opacity:1}
#nba-app .lg:has(img.ok){background:none}
#nba-app .lg:has(img.ok) b{visibility:hidden}
#nba-app .lg.xl{width:64px;height:64px}
#nba-app .lg.xl b{font-size:17px}
#nba-app .lg.l{width:44px;height:44px}
#nba-app .lg.l b{font-size:13px}
#nba-app .lg.s{width:22px;height:22px}
#nba-app .lg.s b{font-size:7.5px}
#nba-app .hero .lg b{color:#fff}
/* game list */
#nba-app .sh{display:flex;align-items:center;gap:8px;margin:18px 4px 8px;font-size:13px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--mu)}
#nba-app .sh .n{display:inline-grid;place-items:center;min-width:22px;height:20px;padding:0 6px;border-radius:10px;background:var(--sf2);font-size:11.5px;letter-spacing:0;color:var(--tx)}
#nba-app .sh.live{color:var(--live)}
#root #nba-app .gm{position:relative;display:grid;grid-template-columns:minmax(0,1fr) 78px;width:100%;margin-top:8px;padding:0;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;animation:nb-in .45s both;animation-delay:calc(var(--i,0)*35ms)}
#nba-app .gm .tms{padding:10px 10px 10px 12px;display:flex;flex-direction:column;gap:6px;min-width:0}
#nba-app .tm{display:flex;align-items:center;gap:9px;min-width:0;height:30px}
#nba-app .tm .nm{flex:1;min-width:0;display:flex;align-items:baseline;gap:6px;white-space:nowrap;overflow:hidden}
#nba-app .tm .nm b{font-size:16px;font-weight:800;letter-spacing:-.01em;overflow:hidden;text-overflow:ellipsis}
#nba-app .tm .nm small{font-size:12px;font-weight:650;color:var(--mu)}
#nba-app .tm .fv{width:13px;height:13px;color:var(--ac);fill:currentColor;flex:none}
#nba-app .tm .s{min-width:38px;text-align:right;font-size:21px;font-weight:850;letter-spacing:-.02em;border-radius:8px;padding:0 3px}
#nba-app .tm.lose .s,#nba-app .tm.lose .nm b{color:var(--mu)}
#nba-app .tm.lose .nm b{font-weight:700}
#nba-app .tm .s.bump{animation:nb-bump 1.1s ease-out}
#nba-app .gm .st{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;border-left:1px solid var(--hair);padding:0 6px;text-align:center;min-width:0}
#nba-app .gm .st b{font-size:13.5px;font-weight:800;white-space:nowrap}
#nba-app .gm .st small{font-size:11px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
#nba-app .gm.live .st b{color:var(--live)}
#nba-app .gm .pr{position:absolute;left:0;bottom:0;height:3px;background:var(--live);border-radius:0 2px 2px 0;transition:width .8s}
#nba-app .gm.fav{box-shadow:var(--shadow),inset 3px 0 0 var(--ac)}
#nba-app .gm .lpx{grid-column:1/-1;margin:0 12px 10px;padding:7px 10px;border-radius:12px;background:var(--sf2);font-size:12.5px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nba-app .gm .lpx b{color:var(--tx);font-weight:750}
/* cards & misc */
#nba-app .card{margin-top:12px;padding:14px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:nb-in .45s both}
#nba-app .ch{display:flex;align-items:center;gap:10px;min-height:30px}
#nba-app .ch h3{flex:1;min-width:0;margin:0;font-size:16.5px;font-weight:800;letter-spacing:-.012em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nba-app .ch small{font-size:12.5px;font-weight:650;color:var(--mu);white-space:nowrap}
#nba-app .hint{margin:3px 0 0;font-size:13px;color:var(--mu);font-weight:550;line-height:1.4}
#nba-app .picks{display:flex;gap:8px;margin:10px -14px 0;padding:2px 14px 4px;overflow-x:auto;scrollbar-width:none;touch-action:pan-x pan-y}
#nba-app .picks::-webkit-scrollbar{display:none}
#root #nba-app .pk{position:relative;flex:none;width:62px;height:72px;border-radius:18px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;background:var(--sf2);text-align:center}
#nba-app .pk small{font-size:11.5px;font-weight:800;max-width:100%;padding:0 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#nba-app .pk.wide small{font-size:11px}
#nba-app .pk.on{background:var(--ac-soft);box-shadow:inset 0 0 0 2px var(--ac)}
#nba-app .pk .ic{position:absolute;top:5px;right:5px;width:13px;height:13px;color:var(--ac);fill:currentColor;opacity:0;transform:scale(.4);transition:opacity .2s,transform .3s cubic-bezier(.3,1.6,.5,1)}
#nba-app .pk.on .ic{opacity:1;transform:none}
#root #nba-app .ghost{height:34px;padding:0 13px;border-radius:17px;background:var(--sf2);color:var(--ac);font-weight:750;font-size:13.5px;flex:none}
#root #nba-app .cta{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:48px;padding:0 20px;border-radius:24px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:15.5px;box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 30%,transparent)}
#root #nba-app .cta.alt{background:var(--sf2);color:var(--ac);box-shadow:none}
#nba-app .banner{display:flex;align-items:center;gap:10px;margin-top:12px;padding:8px 8px 8px 13px;border-radius:18px;background:var(--ac-soft);font-size:13.5px;font-weight:650;animation:nb-in .4s both}
#nba-app .banner .ic{color:var(--ac);width:18px;height:18px}
#nba-app .banner span{flex:1;min-width:0;line-height:1.3}
#nba-app .empty{margin-top:14px;padding:26px 18px 20px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center;animation:nb-in .45s both}
#nba-app .empty h3{margin:10px 0 4px;font-size:18px;font-weight:800;letter-spacing:-.01em}
#nba-app .empty p{margin:0 auto 14px;max-width:290px;font-size:14px;color:var(--mu);font-weight:550;line-height:1.4}
#nba-app .empty .acts{display:flex;flex-direction:column;gap:8px;align-items:stretch}
#nba-app .bigball{width:58px;height:58px;margin:0 auto;display:block;color:var(--ac)}
#nba-app .sk{border-radius:22px;background:linear-gradient(90deg,var(--sf) 0%,var(--sf2) 45%,var(--sf) 90%);background-size:220% 100%;animation:nb-sh 1.3s linear infinite;border:var(--border)}
/* standings */
#nba-app .tbl{margin-top:10px}
#nba-app .tr{display:grid;grid-template-columns:20px 26px minmax(0,1fr) 46px 44px 34px 38px;align-items:center;gap:6px;width:100%}
#nba-app .th{padding:0 8px 6px;font-size:11px;font-weight:800;letter-spacing:.05em;color:var(--mu);text-transform:uppercase}
#nba-app .th span,#nba-app .sr .c{text-align:right;white-space:nowrap}
#root #nba-app .sr{height:48px;padding:0 8px;border-radius:14px;animation:nb-in .4s both;animation-delay:calc(var(--i,0)*18ms)}
#root #nba-app .sr:nth-child(odd){background:color-mix(in srgb,var(--sf2) 55%,transparent)}
#nba-app .sr .sd{font-size:13px;font-weight:800;color:var(--mu);text-align:center}
#nba-app .sr .tn{display:flex;align-items:center;gap:5px;min-width:0;font-size:15px;font-weight:750;white-space:nowrap;overflow:hidden}
#nba-app .sr .tn span{overflow:hidden;text-overflow:ellipsis}
#nba-app .sr .tn .ic{width:12px;height:12px;color:var(--ac);fill:currentColor}
#nba-app .sr .c{font-size:14px;font-weight:650}
#nba-app .sr .c.w{font-weight:800}
#nba-app .sr .c.up{color:${'#'}1f9d55}
#nba-app .sr .c.dn{color:var(--live)}
#root #nba-app .sr.fav{background:var(--ac-soft)}
#nba-app .cut{display:flex;align-items:center;gap:8px;margin:5px 8px;font-size:10.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ac)}
#nba-app .cut::after{content:"";flex:1;border-top:1.5px dashed color-mix(in srgb,var(--ac) 45%,transparent)}
#nba-app .cut.mu{color:var(--mu)}
#nba-app .cut.mu::after{border-color:var(--hair)}
@media (max-height:460px){#nba-app .eyebrow,#nba-app .dates{display:none}#nba-app h1{font-size:22px}#nba-app .upd{margin-top:1px}#nba-app .seg{margin-top:8px}#root #nba-app .seg button{height:32px}#root #nba-app .hero{margin-top:10px}}
@media (max-width:370px){#nba-app .tr{grid-template-columns:20px 26px minmax(0,1fr) 46px 32px 36px}#nba-app .tr .pc{display:none}}
/* sheet */
#nba-app .layer{position:absolute;inset:0;z-index:20;display:none;max-width:none!important;max-height:none!important}
#nba-app .layer.show{display:block}
#nba-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#nba-app .layer.open .scrim{opacity:1}
#root #nba-app .panel{position:absolute;left:0;right:0;bottom:0;height:92%;display:flex;flex-direction:column;border-radius:28px 28px 0 0;background:var(--bg);box-shadow:0 -10px 40px rgba(30,18,8,.25);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.85,.25,1);max-width:none!important;max-height:none!important;overflow:hidden}
#root #nba-app .layer.open .panel{transform:translateY(0)}
#root #nba-app .panel.drag{transition:none}
#nba-app .grab{position:absolute;top:0;left:0;right:0;z-index:3;display:grid;place-items:center;height:26px;touch-action:none}
#nba-app .grab i{width:40px;height:5px;border-radius:3px;background:rgba(150,150,160,.55)}
#nba-app .grab.plain i{background:var(--hair)}
#nba-app .sbody{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 16px max(24px,env(safe-area-inset-bottom))}
#root #nba-app .sx{position:absolute;top:12px;right:12px;z-index:4;width:36px;height:36px;border-radius:18px;display:grid;place-items:center;background:rgba(16,22,42,.5);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);box-shadow:0 0 0 1px rgba(255,255,255,.14);color:#fff}
#root #nba-app .sx.plain{background:var(--sf2);color:var(--tx)}
#root #nba-app .shero{max-width:none!important;margin:0 -16px;padding:26px 16px 16px;background:radial-gradient(110% 100% at 0% 0%,color-mix(in srgb,var(--ca) 45%,transparent),transparent 62%),radial-gradient(110% 100% at 100% 0%,color-mix(in srgb,var(--ch) 45%,transparent),transparent 62%),linear-gradient(170deg,#18203a,var(--jb));color:#f3f5fb}
#nba-app .shero .mt{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:6px}
#nba-app .shero .sd{display:flex;flex-direction:column;align-items:center;gap:5px;min-width:0}
#nba-app .shero .sd .nm{font-size:14.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
#nba-app .shero .sd .rc{font-size:12px;font-weight:650;color:rgba(243,245,251,.55)}
#nba-app .shero .mid{display:flex;flex-direction:column;align-items:center;gap:6px}
#nba-app .shero .sc{display:flex;gap:10px;align-items:center;font-size:44px;font-weight:850;letter-spacing:-.04em;line-height:1}
#nba-app .shero .sc .lose{color:rgba(243,245,251,.5)}
#nba-app .shero .sc em{font-style:normal;font-size:20px;color:rgba(243,245,251,.35)}
#nba-app .shero .meta{display:flex;justify-content:center;gap:12px;margin-top:12px;font-size:12px;font-weight:650;color:rgba(243,245,251,.6);flex-wrap:wrap}
#nba-app .shero .meta span{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
#nba-app .shero .meta .ic{width:14px;height:14px}
#nba-app .tg{display:flex;justify-content:center;gap:8px;margin-top:12px}
#root #nba-app .tg button{display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 13px;border-radius:17px;background:rgba(255,255,255,.1);font-size:13px;font-weight:750;color:#fff}
#root #nba-app .tg button.on{background:#fff;color:#141a2c}
#nba-app .tg .ic{width:14px;height:14px}
#nba-app .tg button.on .ic{fill:${'#'}e5701f;color:#e5701f}
#nba-app .ls{display:grid;align-items:center;row-gap:8px;margin-top:8px;font-size:14px}
#nba-app .ls .h{font-size:11px;font-weight:800;color:var(--mu);text-align:center}
#nba-app .ls .q{text-align:center;font-weight:650;color:var(--mu)}
#nba-app .ls .tt{text-align:center;font-weight:850;font-size:15.5px}
#nba-app .ls .tn{display:flex;align-items:center;gap:7px;font-weight:800;white-space:nowrap}
#nba-app .fbox{position:relative;margin-top:8px;height:150px;touch-action:pan-y}
#nba-app .fbox svg{display:block;width:100%;height:100%}
#nba-app .fbox text{font-family:inherit;font-size:10.5px;font-weight:750}
#nba-app .tip2{position:absolute;top:2px;transform:translateX(-50%);padding:4px 8px;border-radius:9px;background:var(--tx);color:var(--bg);font-size:11.5px;font-weight:800;white-space:nowrap;pointer-events:none;opacity:0;transition:opacity .15s}
#nba-app .tip2.on{opacity:1}
#nba-app .ldr{display:grid;grid-template-columns:minmax(0,1fr) 46px minmax(0,1fr);align-items:center;gap:6px;padding:9px 0;border-top:1px solid var(--hair)}
#nba-app .ldr:first-of-type{border-top:0}
#nba-app .ldr .cat{text-align:center;font-size:11px;font-weight:800;letter-spacing:.06em;color:var(--mu)}
#nba-app .pl{display:flex;align-items:center;gap:8px;min-width:0}
#nba-app .pl.r{flex-direction:row-reverse;text-align:right}
#nba-app .pl .hs{position:relative;width:38px;height:38px;border-radius:50%;flex:none;overflow:hidden;background:color-mix(in srgb,var(--tc) 22%,var(--sf2))}
#nba-app .pl .hs img{position:absolute;left:50%;bottom:0;width:150%;transform:translateX(-50%);opacity:0;transition:opacity .3s}
#nba-app .pl .hs img.ok{opacity:1}
#nba-app .pl .tx{min-width:0}
#nba-app .pl .tx b{display:block;font-size:20px;font-weight:850;letter-spacing:-.02em;line-height:1.05}
#nba-app .pl .tx span{display:block;font-size:12.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nba-app .pl .tx small{display:block;font-size:11px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nba-app .cmp{padding:8px 0;border-top:1px solid var(--hair)}
#nba-app .cmp:first-of-type{border-top:0}
#nba-app .cmp .r{display:flex;justify-content:space-between;align-items:baseline;font-size:14px;font-weight:800}
#nba-app .cmp .r span{font-size:12px;font-weight:700;color:var(--mu)}
#nba-app .cmp .r b.dim{color:var(--mu);font-weight:650}
#nba-app .cmp .bars{display:flex;gap:4px;margin-top:5px;height:6px}
#nba-app .cmp .bars i{display:block;height:100%;border-radius:3px;flex-basis:0;transition:flex-grow .6s}
#nba-app .bx{margin:10px -14px 0;overflow-x:auto;touch-action:pan-x pan-y;scrollbar-width:none}
#nba-app .bx::-webkit-scrollbar{display:none}
#root #nba-app .bx table{display:table!important;width:max-content;min-width:100%;max-width:none!important;border-collapse:separate;border-spacing:0;font-size:13.5px}
#nba-app .bx th,#nba-app .bx td{padding:7px 7px;text-align:right;white-space:nowrap;border-bottom:1px solid var(--hair)}
#nba-app .bx th{font-size:11px;font-weight:800;color:var(--mu);background:var(--sf)}
#nba-app .bx td{font-weight:600}
#nba-app .bx td.p{font-weight:850}
#nba-app .bx .nm{position:sticky;left:0;z-index:1;text-align:left;background:var(--sf);padding-left:14px;max-width:132px!important;overflow:hidden;text-overflow:ellipsis}
#nba-app .bx td.nm b{font-weight:750}
#nba-app .bx td.nm small{margin-left:4px;font-size:11px;font-weight:700;color:var(--mu)}
#nba-app .bx tr.dnp td{color:var(--mu)}
#nba-app .bx tr.gap td{border-bottom:2px solid var(--hair)}
#nba-app .plays .p{display:flex;gap:10px;padding:8px 0;border-top:1px solid var(--hair);font-size:13.5px;font-weight:600;line-height:1.35}
#nba-app .plays .p:first-child{border-top:0}
#nba-app .plays .p small{flex:none;width:58px;font-size:11.5px;font-weight:750;color:var(--mu);padding-top:1px}
#nba-app .plays .p span{flex:1;min-width:0}
#nba-app .plays .p b{flex:none;font-weight:850}
#nba-app .form{display:flex;gap:4px}
#nba-app .form i{display:grid;place-items:center;width:24px;height:24px;border-radius:7px;font-style:normal;font-size:11px;font-weight:850;background:var(--sf2);color:var(--mu)}
#nba-app .form i.w{background:color-mix(in srgb,${'#'}1f9d55 18%,var(--sf));color:${'#'}1f9d55}
#nba-app .form i.l{background:color-mix(in srgb,var(--live) 14%,var(--sf));color:var(--live)}
#nba-app .frow{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 0;border-top:1px solid var(--hair)}
#nba-app .frow:first-of-type{border-top:0}
#nba-app .frow .tn{display:flex;align-items:center;gap:8px;font-weight:800;white-space:nowrap}
#nba-app .tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:10px}
#nba-app .tile{padding:10px 11px;border-radius:16px;background:var(--sf2);min-width:0}
#nba-app .tile small{display:block;font-size:11px;font-weight:750;color:var(--mu);text-transform:uppercase;letter-spacing:.03em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nba-app .tile b{display:block;margin-top:3px;font-size:19px;font-weight:850;letter-spacing:-.02em}
#nba-app .sbody.settled :is(.card,.empty,.gm){animation:none}
#nba-app .note{margin-top:12px;font-size:12px;color:var(--mu);font-weight:600;text-align:center}
#nba-app .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;gap:10px;padding:10px 10px 10px 15px;border-radius:18px;background:var(--tx);color:var(--bg);font-size:14px;font-weight:700;box-shadow:0 10px 30px rgba(0,0,0,.25);transform:translateY(140%);opacity:0;transition:transform .32s cubic-bezier(.2,.9,.3,1.2),opacity .2s;max-width:none!important}
#nba-app .toast.on{transform:none;opacity:1}
#nba-app .toast span{flex:1;min-width:0}
#root #nba-app .toast button{height:34px;padding:0 13px;border-radius:17px;background:color-mix(in srgb,var(--bg) 18%,transparent);color:var(--bg);font-weight:800}
@keyframes nb-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes nb-pulse{50%{opacity:.35}}
@keyframes nb-spin{to{transform:rotate(360deg)}}
@keyframes nb-sh{from{background-position:120% 0}to{background-position:-120% 0}}
@keyframes nb-bump{0%{background:color-mix(in srgb,var(--ac) 40%,transparent);transform:scale(1.18)}35%{transform:scale(1)}100%{background:transparent}}
@media (prefers-reduced-motion:reduce){#nba-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"><div class="hdw"></div><div class="body"></div></div>
<div class="layer" role="dialog" aria-modal="true" aria-label="Details"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><button class="sx" data-act="close" aria-label="Close">${ic(I.x)}</button><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="toast">Retry</button></div>`
  root.appendChild(app)
  const scroll = app.querySelector('.scroll'), hdw = app.querySelector('.hdw'), body = app.querySelector('.body')
  const layer = app.querySelector('.layer'), panel = app.querySelector('.panel'), sbody = app.querySelector('.sbody'), grab = app.querySelector('.grab'), sx = app.querySelector('.sx')
  const toastEl = app.querySelector('.toast')
  applyVars()
  // logos / headshots fade in; a broken one is removed so the monogram shows
  app.addEventListener('load', (e) => { if (e.target.tagName === 'IMG') e.target.classList.add('ok') }, true)
  app.addEventListener('error', (e) => { if (e.target.tagName === 'IMG') e.target.remove() }, true)
  const BALL = (cls = 'ball') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="color-mix(in srgb,currentColor 16%,transparent)"/><path d="M2.5 12h19M12 2.5v19M5.3 5.3c3.2 3.2 3.2 10.2 0 13.4M18.7 5.3c-3.2 3.2-3.2 10.2 0 13.4"/></svg>`
  const COURT = '<svg class="court" viewBox="0 0 360 200" preserveAspectRatio="xMidYMid slice" fill="none" stroke="#fff" stroke-width="1.4" aria-hidden="true"><path d="M180 0v200"/><circle cx="180" cy="100" r="34"/><circle cx="180" cy="100" r="10"/><path d="M0 62h58v76H0M360 62h-58v76h58"/><path d="M58 76a24 24 0 0 1 0 48M302 76a24 24 0 0 0 0 48"/><path d="M0 14h20a120 120 0 0 1 0 172H0M360 14h-20a120 120 0 0 0 0 172h20"/></svg>'

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0, toastFn = null
  function toast(msg, fn = null, label = 'Retry') {
    toastEl.querySelector('span').textContent = msg
    const b = toastEl.querySelector('button'); b.style.display = fn ? '' : 'none'; b.textContent = label
    toastFn = fn; toastEl.classList.add('on')
    clearTimeout(toastT); toastT = later(() => toastEl.classList.remove('on'), fn ? 5000 : 2600)
  }

  // ───────────────────────── normalisation ─────────────────────────
  const parseClock = (s) => { s = String(s ?? ''); if (s.includes(':')) { const [m, x] = s.split(':'); return (+m || 0) * 60 + (+x || 0) } return +s || 0 }
  const perLen = (p) => (p <= 4 ? 720 : 300)
  const perStart = (p) => (p <= 4 ? (p - 1) * 720 : 2880 + (p - 5) * 300)
  const elapsed = (p, clock) => perStart(p) + perLen(p) - clamp(parseClock(clock), 0, perLen(p))
  const qName = (p) => (p <= 4 ? `Q${p}` : p === 5 ? 'OT' : `${p - 4}OT`)
  function side(x) {
    const t = x?.team || {}
    const rec = (x?.records || []).find((r) => r.type === 'total' || r.name === 'overall')
    return {
      id: String(t.id ?? ''), abbr: t.abbreviation || '', name: t.shortDisplayName || t.name || t.abbreviation || '', full: t.displayName || '',
      color: t.color, alt: t.alternateColor, score: x?.score != null && x.score !== '' ? +x.score : null, rec: rec?.summary || '',
      ls: (x?.linescores || []).map((l) => +l.value || 0), win: !!x?.winner
    }
  }
  function normGame(e) {
    const c = e?.competitions?.[0] || {}
    const s = e?.status || c.status || {}, ty = s.type || {}
    const cs = c.competitors || []
    const home = side(cs.find((x) => x.homeAway === 'home') || cs[0]), away = side(cs.find((x) => x.homeAway === 'away') || cs[1])
    if ((ty.state || 'pre') === 'pre') { home.score = null; away.score = null }
    const lp = c.situation?.lastPlay
    const TVS = { 'NBA League Pass': 'League Pass', 'Prime Video': 'Prime', 'Peacock': 'Peacock' }
    const tv = [...new Set((c.broadcasts || []).flatMap((b) => b.names || []))].slice(0, 2).map((n) => TVS[n] || n)
    const tvN = [...new Set((c.broadcasts || []).filter((b) => /national/i.test(b.market)).flatMap((b) => b.names || []))].map((n) => TVS[n] || n)
    return {
      id: String(e.id), t: Date.parse(e.date) || 0, state: ty.state || 'pre', done: !!ty.completed, name: ty.name || '', detail: ty.shortDetail || ty.detail || '',
      period: +s.period || 0, clock: s.displayClock || '', home, away,
      lp: lp?.text || '', lpTeam: lp?.team?.id ? String(lp.team.id) : '', prob: lp?.probability?.homeWinPercentage ?? null,
      hl: c.headlines?.[0]?.shortLinkText || '', tv, tvN, venue: c.venue?.fullName || '', city: c.venue?.address?.city || '', note: c.notes?.[0]?.headline || ''
    }
  }
  const isLive = (g) => g.state === 'in'
  const isHalf = (g) => /HALFTIME/.test(g.name) || /half/i.test(g.detail)
  function statusText(g) {
    if (g.state === 'pre') {
      if (/POSTPONED|CANCELED|SUSPENDED/.test(g.name)) return [g.detail || 'Postponed', '']
      return [g.t ? fTime.format(new Date(g.t)) : 'TBD', (g.tvN || g.tv)[0] || '']
    }
    if (g.state === 'in') {
      if (isHalf(g)) return ['Half', (g.tvN || g.tv)[0] || '']
      const cs = parseClock(g.clock)
      if (cs <= 0 && g.period) return [`End ${qName(g.period)}`, (g.tvN || g.tv)[0] || '']
      return [`${qName(g.period)} ${g.clock}`, (g.tvN || g.tv)[0] || '']
    }
    if (!g.done) return [g.detail || 'Postponed', '']
    return [g.period > 4 ? `Final/${g.period > 5 ? g.period - 4 : ''}OT` : 'Final', '']
  }
  const progress = (g) => (g.state === 'post' ? 1 : g.state !== 'in' ? 0 : clamp(elapsed(g.period, g.clock) / Math.max(2880, perStart(g.period) + perLen(g.period)), 0, 1))

  function normSummary(d, g) {
    const out = { at: Date.now(), pts: [], plays: [], prob: null, leaders: {}, stats: {}, box: {}, pred: null, last5: {}, att: d?.gameInfo?.attendance || 0, season: false }
    const plays = Array.isArray(d?.plays) ? d.plays : []
    let ph = 0, pa = 0
    out.pts.push([0, 0, 0])
    for (const p of plays) {
      const hs = +p.homeScore, as = +p.awayScore, per = +p.period?.number || 1
      if (!Number.isFinite(hs) || !Number.isFinite(as)) continue
      if (hs !== ph || as !== pa) { out.pts.push([elapsed(per, p.clock?.displayValue), hs, as]); ph = hs; pa = as }
    }
    if (isLive(g) && out.pts.length > 1) out.pts.push([elapsed(g.period, g.clock), ph, pa])
    out.plays = plays.slice(-8).reverse().filter((p) => p.text && !/^End of/.test(p.text) || p.scoringPlay).slice(0, 6).map((p) => ({ q: qName(+p.period?.number || 1), c: p.clock?.displayValue || '', tx: p.text || '', h: +p.homeScore, a: +p.awayScore, sc: !!p.scoringPlay, team: String(p.team?.id || '') }))
    const wp = Array.isArray(d?.winprobability) ? d.winprobability : []
    if (wp.length) out.prob = +wp[wp.length - 1].homeWinPercentage
    for (const L of d?.leaders || []) {
      const id = String(L.team?.id || '')
      out.leaders[id] = (L.leaders || []).slice(0, 3).map((c) => { const x = c.leaders?.[0]; if (!x) return null; if (/PerGame/.test(c.name)) out.season = true; return { cat: /assist/i.test(c.name) ? 'AST' : /rebound/i.test(c.name) ? 'REB' : 'PTS', v: x.displayValue, name: x.athlete?.shortName || x.athlete?.displayName || '', sub: x.summary || '', head: x.athlete?.headshot?.href || '' } }).filter(Boolean)
    }
    for (const T of d?.boxscore?.teams || []) { const id = String(T.team?.id || ''); out.stats[id] = Object.fromEntries((T.statistics || []).map((s) => [s.name, s.displayValue])) }
    for (const T of d?.boxscore?.players || []) {
      const id = String(T.team?.id || ''), s0 = T.statistics?.[0]
      if (!s0) continue
      out.box[id] = { labels: s0.labels || s0.names || [], rows: (s0.athletes || []).map((a) => ({ name: a.athlete?.shortName || a.athlete?.displayName || '', pos: a.athlete?.position?.abbreviation || '', starter: !!a.starter, dnp: !!a.didNotPlay || !(a.stats || []).length, reason: a.reason || '', stats: a.stats || [] })) }
    }
    if (d?.predictor?.homeTeam) out.pred = { home: +d.predictor.homeTeam.gameProjection, away: +d.predictor.awayTeam?.gameProjection }
    for (const L of d?.lastFiveGames || []) out.last5[String(L.team?.id || '')] = (L.events || []).slice(0, 5).map((e) => ({ r: e.gameResult || '', opp: e.opponent?.abbreviation || '', at: e.atVs || 'vs', score: e.score || '' }))
    return out
  }
  function normStandings(d) {
    const confs = {}
    for (const ch of d?.children || []) {
      const k = /west/i.test(ch.name || ch.abbreviation) ? 'west' : 'east'
      const rows = (ch.standings?.entries || []).map((e) => {
        const m = Object.fromEntries((e.stats || []).map((s) => [s.name, s.displayValue ?? s.summary ?? s.value]))
        const t = e.team || {}
        return { id: String(t.id), abbr: t.abbreviation || '', name: t.shortDisplayName || t.name || '', loc: t.location || '', full: t.displayName || '', seed: +m.playoffSeed || 99, w: +m.wins || 0, l: +m.losses || 0, pct: m.winPercent || '', gb: m.gamesBehind || '-', strk: m.streak || '', l10: m['Last Ten Games'] || '', home: m.Home || '', road: m.Road || '', vconf: m['vs. Conf.'] || '', vdiv: m['vs. Div.'] || '', ppg: m.avgPointsFor || '', opp: m.avgPointsAgainst || '', diff: m.differential || '' }
      }).sort((a, b) => a.seed - b.seed || b.w - a.w)
      confs[k] = rows
    }
    if (!confs.east?.length && !confs.west?.length) throw new Error('Standings are not published yet.')
    return confs
  }
  const teamInfo = (id) => {
    for (const g of S.games) for (const t of [g.home, g.away]) if (t.id === id) return t
    for (const k of ['east', 'west']) { const r = S.standings?.[k]?.find((x) => x.id === id); if (r) return { id, abbr: r.abbr, name: r.name, color: TEAMS[r.abbr]?.[1] } }
    const a = ABBR_BY_ID[id]; return a ? { id, abbr: a, name: TEAMS[a][2], color: TEAMS[a][1] } : { id, abbr: '', name: '' }
  }

  // ───────────────────────── data ─────────────────────────
  const BASE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba'
  async function get(url, cacheSeconds) {
    const r = await ctx.data.http({ url, cacheSeconds })
    if (!r || r.status < 200 || r.status >= 300) throw new Error(r?.status ? `ESPN answered ${r.status}. Try again in a moment.` : 'No answer from ESPN.')
    let d = r.data
    if (!d && r.text) { try { d = JSON.parse(r.text) } catch {} }
    if (!d || typeof d !== 'object') throw new Error('ESPN sent something unexpected.')
    return d
  }
  let seq = 0
  async function loadDay(key, { silent = false } = {}) {
    if (S.mode === 'sample') return
    const my = ++seq
    S.inflight = true; spin(true)
    const live = S.games.some(isLive) && key === S.day
    try {
      const d = await get(key ? `${BASE}/scoreboard?dates=${key}` : `${BASE}/scoreboard`, live ? 10 : 60)
      if (!alive || my !== seq) return
      const lg = d.leagues?.[0]
      if (lg?.season?.displayName) S.season = `${lg.season.displayName}${lg.season.type?.name && !/Regular/i.test(lg.season.type.name) ? ' ' + lg.season.type.name : ''}`
      if (Array.isArray(lg?.calendar) && lg.calendar.length) S.calendar = new Set(lg.calendar.map((x) => (typeof x === 'string' ? x : x?.startDate || '')).filter(Boolean).map((iso) => iso.slice(0, 10).replace(/-/g, '')))
      const dayKey = d.day?.date ? d.day.date.replace(/-/g, '') : key
      if (!key) S.today = dayKey
      const prev = new Map(S.games.map((g) => [g.id, g]))
      const games = (d.events || []).map(normGame).sort(order)
      const bumps = new Set()
      if (S.day === dayKey) for (const g of games) { const o = prev.get(g.id); if (o) { if (o.home.score !== g.home.score) bumps.add(g.id + ':h'); if (o.away.score !== g.away.score) bumps.add(g.id + ':a') } }
      S.day = dayKey || S.day || S.today; S.games = games; S.updatedAt = Date.now(); S.offlineAt = 0; S.mode = games.length ? 'ok' : 'empty'; S.err = ''
      if (S.day === S.today) saveState({ cache: { at: S.updatedAt, day: S.day, today: S.today, season: S.season, games: games.slice(0, 16) } })
      schedule()
      paint(bumps)
      const f = featured()
      if (f && (isLive(f) || !S.sums.has(f.id))) loadSummary(f.id, true)
    } catch (err) {
      if (!alive || my !== seq) return
      const msg = String(err?.message || err || 'Network error')
      if (S.games.length && (!key || key === S.day)) { if (!silent) toast("Couldn't refresh scores", () => loadDay(S.day)); S.failMsg = msg; schedule(true); paintHead() }
      else {
        const c = ctx.state?.cache || st0.cache
        if (c?.games?.length && (!key || key === c.day)) { S.games = c.games; S.day = c.day; S.today = S.today || c.today || c.day; S.season = S.season || c.season || ''; S.offlineAt = c.at; S.mode = 'ok'; schedule(true); paint() }
        else { S.mode = 'error'; S.err = msg; S.day = key || S.day; paint() }
      }
    } finally { if (my === seq) { S.inflight = false; spin(false) } }
  }
  async function loadStandings(force = false) {
    if (S.stLoading || (S.standings && !force)) return
    S.stLoading = true; S.stErr = ''
    if (S.tab === 'standings') paint()
    try { const d = await get('https://site.api.espn.com/apis/v2/sports/basketball/nba/standings', 600); if (!alive) return; S.standings = normStandings(d) }
    catch (err) { S.stErr = String(err?.message || err) }
    finally { S.stLoading = false; if (alive) { if (S.tab === 'standings') paint(); else if (S.hint && S.mode === 'ok') paintBody() } }
  }
  const sumWait = new Map(), sumErr = new Map()
  function loadSummary(id, quiet = false) {
    if (S.mode === 'sample') return Promise.resolve(null)
    if (sumWait.has(id)) return sumWait.get(id)
    const g = S.games.find((x) => x.id === id)
    const p = (async () => {
      try {
        const d = await get(`${BASE}/summary?event=${id}`, g && isLive(g) ? 15 : 120)
        if (!alive) return null
        const s = normSummary(d, g || { state: 'post' })
        sumErr.delete(id)
        S.sums.set(id, s)
        if (S.sums.size > 24) S.sums.delete(S.sums.keys().next().value)
        return s
      } catch (err) { sumErr.set(id, String(err?.message || err)); if (!quiet) throw err; return null }
      finally { sumWait.delete(id); if (alive) { if (featured()?.id === id && S.tab === 'scores') paintHero(); if (openId === id) paintSheet() } }
    })()
    sumWait.set(id, p)
    return p
  }
  const order = (a, b) => { const r = (g) => (g.state === 'in' ? 0 : g.state === 'pre' ? 1 : 2); return r(a) - r(b) || (r(a) === 2 ? b.t - a.t : a.t - b.t) || a.id.localeCompare(b.id) }

  // ───────────────────────── follow (ctx.store) ─────────────────────────
  async function loadFollow() {
    try {
      const rows = await ctx.store.list()
      for (const r of rows || []) { const v = r?.value; if (String(r?.key || '').startsWith('team:') && v?.id) S.follow.set(String(v.id), v) }
    } catch {}
  }
  async function toggleFollow(id) {
    const t = teamInfo(id)
    const was = S.follow.get(id)
    if (was) S.follow.delete(id); else S.follow.set(id, { id, abbr: t.abbr, at: Date.now() })
    paint(); if (openId) paintSheet()
    try { if (was) await ctx.store.delete('team:' + id); else await ctx.store.put('team:' + id, S.follow.get(id)) }
    catch { if (was) S.follow.set(id, was); else S.follow.delete(id); paint(); if (openId) paintSheet(); toast("Couldn't save — check your connection") }
  }
  const favGame = (g) => S.follow.has(g.home.id) || S.follow.has(g.away.id)

  // ───────────────────────── sample slate (clearly labelled) ─────────────────────────
  function sampleSlate() {
    const now = Date.now(), mk = (id, a, h, state, as, hs, period, clock, extra = {}) => {
      const tm = (ab, sc, rec) => ({ id: String(TEAMS[ab][0]), abbr: ab, name: TEAMS[ab][2], full: TEAMS[ab][2], color: TEAMS[ab][1].slice(1), alt: '', score: sc, rec, ls: [], win: false })
      const g = { id: 's' + id, t: now + (extra.dt || 0), state, done: state === 'post', name: '', detail: '', period, clock, home: tm(h, hs, extra.hr || '3-1'), away: tm(a, as, extra.ar || '2-2'), lp: extra.lp || '', lpTeam: '', prob: extra.prob ?? null, hl: extra.hl || '', tv: extra.tv || [], venue: '', city: '', note: '' }
      if (state === 'post') { g.home.win = hs > as; g.away.win = as > hs }
      if (state === 'pre') { g.home.score = null; g.away.score = null }
      return g
    }
    return [
      mk(1, 'BOS', 'NY', 'in', 88, 91, 4, '3:42', { lp: 'Jalen Brunson makes 18-foot pullup jump shot', prob: 0.71, tv: ['ESPN'] }),
      mk(2, 'DEN', 'LAL', 'in', 61, 54, 3, '8:15', { lp: 'Nikola Jokic defensive rebound', prob: 0.31 }),
      Object.assign(mk(3, 'PHX', 'GS', 'in', 47, 47, 2, '0.0', { prob: 0.52 }), { name: 'STATUS_HALFTIME' }),
      mk(4, 'MIA', 'MIL', 'pre', null, null, 0, '', { dt: 2.5 * 3600e3, tv: ['NBA TV'] }),
      mk(5, 'OKC', 'MIN', 'pre', null, null, 0, '', { dt: 4 * 3600e3 }),
      mk(6, 'CLE', 'ATL', 'post', 118, 109, 4, '0.0', { hl: 'Sample recap — not a real game' }),
      mk(7, 'SA', 'HOU', 'post', 104, 111, 5, '0.0')
    ]
  }
  function sampleSummary(g) {
    let s = 7 + +g.id.slice(1), h = 0, a = 0
    const rnd = () => { s = (s * 9301 + 49297) % 233280; return s / 233280 }
    const end = g.state === 'post' ? (g.period > 4 ? 3180 : 2880) : elapsed(g.period, g.clock)
    const pts = [[0, 0, 0]]
    const target = [g.home.score || 0, g.away.score || 0]
    for (let t = 0; t < end; t += 22 + rnd() * 26) {
      const f = t / end
      if (rnd() < 0.5) h += rnd() < 0.3 ? 3 : 2; else a += rnd() < 0.3 ? 3 : 2
      const hh = Math.round(h * 0.5 + target[0] * f * 0.5), aa = Math.round(a * 0.5 + target[1] * f * 0.5)
      pts.push([Math.round(t), Math.min(hh, target[0]), Math.min(aa, target[1])])
    }
    pts.push([end, target[0], target[1]])
    return { at: Date.now(), pts, plays: [], prob: g.prob, leaders: {}, stats: {}, box: {}, pred: null, last5: {}, att: 0, sample: true }
  }

  // ───────────────────────── painting ─────────────────────────
  let openId = null, openKind = null
  function featured() {
    const gs = S.games
    if (!gs.length) return null
    const fav = gs.filter(favGame)
    if (fav.length) return fav.find(isLive) || fav.find((g) => g.state === 'pre') || fav[0]
    const live = gs.filter(isLive)
    if (live.length) return live.slice().sort((x, y) => Math.abs(x.home.score - x.away.score) - Math.abs(y.home.score - y.away.score) || y.period - x.period)[0]
    const pre = gs.filter((g) => g.state === 'pre' && !/POSTPONED|CANCELED/.test(g.name))
    if (pre.length && (S.day >= (S.today || ''))) return pre[0]
    const fin = gs.filter((g) => g.state === 'post' && g.done)
    return fin.slice().sort((x, y) => (y.period > 4) - (x.period > 4) || Math.abs(x.home.score - x.away.score) - Math.abs(y.home.score - y.away.score))[0] || gs[0]
  }
  function spin(on) { const b = hdw.querySelector('[data-act=refresh]'); if (b) b.classList.toggle('spin', !!on) }
  function updHtml() {
    const live = S.games.filter(isLive).length
    let upd
    if (S.mode === 'sample') upd = '<span class="dot off"></span>Sample slate — not live'
    else if (S.offlineAt) upd = `<span class="dot off"></span>Offline · saved ${esc(ago(S.offlineAt))}`
    else if (S.tab === 'scores' && live && S.day === S.today) upd = `<span class="dot"></span>${live} live · updated ${esc(ago(S.updatedAt))}`
    else if (S.updatedAt) upd = `<span class="dot off"></span>Updated ${esc(ago(S.updatedAt))}`
    else upd = 'Loading the slate…'
    return upd
  }
  function paintHead() {
    const upd = updHtml()
    hdw.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${BALL()}NBA${S.season ? ' · ' + esc(S.season) : ''}</div><h1>${S.tab === 'scores' ? 'Scores' : 'Standings'}</h1><div class="upd">${upd}</div></div>
      <button class="ib ${S.follow.size ? 'on' : ''}" data-act="teams" aria-label="Your teams">${ic(I.star)}</button>
      <button class="ib ${S.inflight ? 'spin' : ''}" data-act="refresh" aria-label="Refresh">${ic(I.refresh)}</button></div>
      <div class="seg" role="tablist"><button class="${S.tab === 'scores' ? 'on' : ''}" data-tab="scores" role="tab">Scores</button><button class="${S.tab === 'standings' ? 'on' : ''}" data-tab="standings" role="tab">Standings</button></div>`
  }
  function paint(bumps) { paintHead(); paintBody(bumps) }
  let lastSig = '', centerStrip = true, pickerTouched = false
  function paintBody(bumps) {
    if (S.tab === 'standings') { lastSig = ''; body.innerHTML = standingsHtml(); return }
    const sig = [S.mode, S.day, S.games.map((g) => g.id + g.state).join(','), [...S.follow.keys()].join(','), S.hint, dark, !!S.standings].join('|')
    if (bumps && sig === lastSig) { patchScores(bumps); return }
    lastSig = sig
    const keep = body.querySelector('.dates')?.scrollLeft, keepP = body.querySelector('.picks')?.scrollLeft
    body.innerHTML = scoresHtml()
    const strip = body.querySelector('.dates'), picks = body.querySelector('.picks')
    if (picks && keepP) picks.scrollLeft = keepP
    if (strip) { const on = strip.querySelector('.dp.on'); if (on && (centerStrip || keep == null)) { strip.scrollLeft = on.offsetLeft - strip.clientWidth / 2 + on.offsetWidth / 2; centerStrip = false } else if (keep != null) strip.scrollLeft = keep }
    drawFlows()
  }
  function dateStrip() {
    const center = S.today || S.day
    if (!center) return '<div class="dates">' + Array.from({ length: 7 }, () => '<div class="dp sk" style="box-shadow:none"></div>').join('') + '</div>'
    let lo = addDays(center, -7), hi = addDays(center, 7)
    if (S.day && S.day < lo) lo = S.day
    if (S.day && S.day > hi) hi = S.day
    const out = []
    for (let k = lo; k <= hi; k = addDays(k, 1)) {
      const d = keyDate(k), td = k === S.today
      const lab = td ? 'Today' : k === addDays(S.today || '', -1) ? 'Yest' : k === addDays(S.today || '', 1) ? 'Tmrw' : fWd.format(d)
      out.push(`<button class="dp ${k === S.day ? 'on' : ''} ${td ? 'today' : ''}" data-day="${k}" aria-label="${esc(fLong.format(d))}"><small>${lab}</small><b>${fD.format(d)}</b>${S.calendar.has(k) && k !== S.day ? '<i></i>' : ''}</button>`)
      if (out.length > 60) break
    }
    return `<div class="dates">${out.join('')}</div>`
  }
  function scoresHtml() {
    let h = ''
    if (S.mode === 'sample') h += `<div class="banner">${ic(I.flask)}<span>Sample games — invented scores, not live</span><button class="ghost" data-act="exit-sample">Go live</button></div>`
    else if (S.offlineAt) h += `<div class="banner">${ic(I.wifi)}<span>Offline — last real scores, saved ${esc(ago(S.offlineAt))}</span><button class="ghost" data-act="retry">Retry</button></div>`
    if (S.mode !== 'sample' && (S.today || S.mode !== 'error')) h += dateStrip()
    if (S.mode === 'loading') return h + `<div class="sk" style="height:236px;margin-top:12px;border-radius:26px"></div>` + [0, 1, 2, 3].map(() => '<div class="sk" style="height:98px;margin-top:8px"></div>').join('')
    if (S.mode === 'error') return h + `<div class="empty">${BALL('bigball')}<h3>Can't reach the scores</h3><p>${esc(S.err)}</p><div class="acts"><button class="cta" data-act="retry">${ic(I.refresh)}Retry</button><button class="cta alt" data-act="sample">Preview with sample games</button></div></div>`
    if (S.mode === 'empty') {
      const nxt = [...S.calendar].filter((k) => k > S.day).sort()[0], prv = [...S.calendar].filter((k) => k < S.day).sort().pop()
      return h + `<div class="empty" style="color:var(--ac)">${BALL('bigball')}<h3 style="color:var(--tx)">No games ${S.day === S.today ? 'today' : 'on ' + esc(fLong.format(keyDate(S.day)))}</h3><p>${nxt ? `Next tip-off: ${esc(fLong.format(keyDate(nxt)))}.` : 'The schedule has no more games this season.'}</p><div class="acts">${nxt ? `<button class="cta" data-day="${nxt}" data-jump="1">Jump to ${esc(fLong.format(keyDate(nxt)))}</button>` : ''}${prv ? `<button class="cta alt" data-day="${prv}" data-jump="1">Last game day</button>` : ''}</div></div>`
    }
    const f = featured()
    h += `<div class="herow">${heroHtml(f)}</div>`
    if (S.hint && (!S.follow.size || pickerTouched) && S.mode !== 'sample') h += pickerCard()
    const rest = S.games.filter((g) => g !== f)
    const groups = [['live', 'Live', rest.filter(isLive)], ['pre', 'Coming up', rest.filter((g) => g.state === 'pre')], ['post', 'Final', rest.filter((g) => g.state === 'post')]]
    let i = 0
    for (const [k, lab, gs] of groups) {
      if (!gs.length) continue
      const fav = gs.filter(favGame), oth = gs.filter((g) => !favGame(g))
      h += `<div class="sh ${k === 'live' ? 'live' : ''}">${k === 'live' ? '<span class="dot"></span>' : ''}${lab}<span class="n">${gs.length}</span></div>`
      h += [...fav, ...oth].map((g) => rowHtml(g, i++)).join('')
    }
    h += `<div class="note">Scores from ESPN · times in your time zone</div>`
    return h
  }
  function pickerCard() {
    const list = S.standings ? [...(S.standings.east || []), ...(S.standings.west || [])].sort((a, b) => (a.full || a.name).localeCompare(b.full || b.name)).map((r) => ({ id: r.id, abbr: r.abbr })) : Object.entries(TEAMS).sort((a, b) => a[1][2].localeCompare(b[1][2])).map(([a, v]) => ({ id: String(v[0]), abbr: a }))
    return `<div class="card pickc"><div class="ch"><h3>Follow your team</h3><button class="ghost" data-act="hint-off">${S.follow.size ? 'Done' : 'Not now'}</button></div><p class="hint">Their games jump to the top and the jumbotron.</p>
      <div class="picks">${list.map((t) => `<button class="pk ${S.follow.has(t.id) ? 'on' : ''}" data-follow="${t.id}">${ic(I.star)}${logo({ abbr: t.abbr, color: TEAMS[t.abbr]?.[1] }, 'l')}<small>${esc(t.abbr)}</small></button>`).join('')}</div></div>`
  }
  function heroHtml(g) {
    if (!g) return ''
    const ca = tcol(g.away, JUMBO), ch = tcol(g.home, JUMBO)
    const [s1, s2] = statusText(g)
    const label = favGame(g) ? 'Your team' : isLive(g) ? (S.games.filter(isLive).length > 1 ? 'Closest game' : 'Live now') : g.state === 'pre' ? 'Up next' : 'Game of the night'
    const until = g.t - Date.now(), soon = g.state === 'pre' && until > 0 && until < 20 * 3600e3
    const pill = isLive(g) ? `<span class="pill live"><span class="dot"></span>${esc(s1)}</span>` : `<span class="pill">${esc(soon ? `in ${until >= 3600e3 ? Math.floor(until / 3600e3) + 'h ' : ''}${Math.floor((until % 3600e3) / 60e3)}m` : g.state === 'pre' ? fLong.format(new Date(g.t)) : s1)}</span>`
    const sd = (t) => `<div class="sd">${logo(t, 'xl', true)}<div class="nm">${esc(t.name)}</div><div class="rc">${esc(t.rec || '')}</div></div>`
    const sum = S.mode === 'sample' ? sampleSummary(g) : S.sums.get(g.id)
    let mid
    if (g.state === 'pre') mid = `<div class="tip"><small>${esc(S.day === S.today ? 'Tip-off' : fLong.format(new Date(g.t)))}</small><b>${esc(s1)}</b><small>${esc(g.tv.join(' · ') || g.venue || '')}</small></div>`
    else { const aw = g.state === 'post' && g.home.win, hw = g.state === 'post' && g.away.win; mid = `<div class="sc"><span class="${aw ? 'lose' : ''}" data-tw="a">${g.away.score ?? 0}</span><em>–</em><span class="${hw ? 'lose' : ''}" data-tw="h">${g.home.score ?? 0}</span></div>` }
    let extra = ''
    if (g.state !== 'pre') extra += `<div class="flow" data-flow="${g.id}" data-on="jumbo"></div>`
    const prob = isLive(g) ? (g.prob ?? sum?.prob) : g.state === 'pre' && sum?.pred ? sum.pred.home / 100 : null
    if (prob != null && Number.isFinite(prob)) {
      const ph = clamp(prob, 0, 1)
      extra += `<div class="wp"><div class="wpbar"><i style="flex-grow:${1 - ph};background:${ca}"></i><i style="flex-grow:${ph};background:${ch}"></i></div><div class="wpl"><span>${esc(g.away.abbr)} ${pct.format(1 - ph)}</span><span>${g.state === 'pre' ? 'ESPN predictor' : 'Win probability'}</span><span>${pct.format(ph)} ${esc(g.home.abbr)}</span></div></div>`
    }
    if (isLive(g) && g.lp) extra += `<div class="lp"><b>Last play</b> · ${esc(g.lp)}</div>`
    else if (g.state === 'post' && g.hl) extra += `<div class="lp">${esc(g.hl)}</div>`
    return `<button class="hero" data-g="${g.id}" style="--ca:${ca};--ch:${ch}">${COURT}<div class="top"><span class="lab">${esc(label)}${g.note ? ' · ' + esc(g.note) : ''}</span>${pill}</div>
      <div class="mt">${sd(g.away)}${mid}${sd(g.home)}</div>${extra}</button>`
  }
  function paintHero() {
    const w = body.querySelector('.herow'); if (!w) return
    const f = featured(); if (!f || w.firstElementChild?.dataset.g !== f.id) { w.innerHTML = heroHtml(f); drawFlows(); return }
    const h = w.querySelector('.hero')
    // keep the logo <img>s, rebuild only the moving parts
    const tmp = document.createElement('div'); tmp.innerHTML = heroHtml(f)
    const n = tmp.firstElementChild
    h.querySelector('.top').replaceWith(n.querySelector('.top'))
    for (const sel of ['.wp', '.lp']) { const o = h.querySelector(sel), x = n.querySelector(sel); if (o && x) o.replaceWith(x); else if (o) o.remove(); else if (x) h.appendChild(x) }
    const oldMid = h.querySelector('.mt > :nth-child(2)'), newMid = n.querySelector('.mt > :nth-child(2)')
    if (oldMid && newMid) {
      const ta = oldMid.querySelectorAll('[data-tw]'), na = newMid.querySelectorAll('[data-tw]')
      if (ta.length === 2 && na.length === 2) na.forEach((x, i) => { tween(ta[i], +x.textContent); ta[i].className = x.className })
      else oldMid.replaceWith(newMid)
    }
    drawFlows()
  }
  // one rAF loop for score tweens; idle when nothing moves, parked while paused
  const tweens = new Map(); let raf = 0
  function tween(el, to) {
    const from = +el.textContent || 0
    if (from === to || reduced || ctx.paused) { el.textContent = to; return }
    tweens.set(el, { from, to, t0: performance.now() })
    if (!raf) raf = requestAnimationFrame(step)
  }
  function step(now) {
    raf = 0
    if (ctx.paused) { tweens.forEach((v, el) => { el.textContent = v.to }); tweens.clear(); return }
    tweens.forEach((v, el) => { const k = clamp((now - v.t0) / 700, 0, 1), e = 1 - (1 - k) ** 3; el.textContent = Math.round(v.from + (v.to - v.from) * e); if (k >= 1) tweens.delete(el) })
    if (tweens.size) raf = requestAnimationFrame(step)
  }
  cleanups.push(() => cancelAnimationFrame(raf))
  function rowHtml(g, i) {
    const [s1, s2] = statusText(g)
    const done = g.state === 'post' && g.done
    const tm = (t, k) => {
      const lose = done && !t.win
      return `<span class="tm ${lose ? 'lose' : ''}">${logo(t)}<span class="nm"><b>${esc(t.name)}</b><small>${esc(t.rec)}</small></span>${S.follow.has(t.id) ? ic(I.star, 'fv') : ''}<span class="s" data-s="${g.id}:${k}">${t.score ?? ''}</span></span>`
    }
    const lp = isLive(g) && g.lp ? `<span class="lpx">${esc(g.lp)}</span>` : ''
    return `<button class="gm ${isLive(g) ? 'live' : ''} ${favGame(g) ? 'fav' : ''}" data-g="${g.id}" style="--i:${Math.min(i, 12)}"><span class="tms">${tm(g.away, 'a')}${tm(g.home, 'h')}</span><span class="st"><b data-st="${g.id}">${esc(s1)}</b>${s2 ? `<small>${esc(s2)}</small>` : ''}</span>${lp}${isLive(g) ? `<span class="pr" data-pr="${g.id}" style="width:${(progress(g) * 100).toFixed(1)}%"></span>` : ''}</button>`
  }
  function patchScores(bumps) {
    for (const g of S.games) {
      for (const k of ['a', 'h']) {
        const el = body.querySelector(`.gm [data-s="${g.id}:${k}"]`); if (!el) continue
        const v = (k === 'a' ? g.away : g.home).score ?? ''
        if (String(el.textContent) !== String(v)) el.textContent = v
        if (bumps.has(g.id + ':' + k)) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump') }
      }
      const st = body.querySelector(`[data-st="${g.id}"]`); if (st) st.textContent = statusText(g)[0]
      const pr = body.querySelector(`[data-pr="${g.id}"]`); if (pr) pr.style.width = (progress(g) * 100).toFixed(1) + '%'
      const row = body.querySelector(`.gm[data-g="${g.id}"]`), lp = row?.querySelector('.lpx'); if (lp && g.lp) lp.textContent = g.lp
    }
    paintHero()
  }

  // ───────────────────────── game-flow chart ─────────────────────────
  function flowSvg(pts, g, w, h, onDark, big) {
    const total = Math.max(2880, g.period > 4 ? perStart(g.period) + perLen(g.period) : 2880, pts.length ? pts[pts.length - 1][0] : 0)
    const maxM = Math.max(10, Math.ceil(Math.max(...pts.map((p) => Math.abs(p[1] - p[2]))) / 5) * 5)
    const padT = big ? 16 : 4, padB = big ? 18 : 4, x = (t) => (t / total) * w, mid = padT + (h - padT - padB) / 2, y = (m) => mid - (m / maxM) * ((h - padT - padB) / 2)
    const bg = onDark ? JUMBO : P.sf
    const ch = tcol(g.home, bg), ca = tcol(g.away, bg)
    let d = `M0 ${mid}`, prevY = mid
    for (const p of pts) { const yy = y(p[1] - p[2]); d += `L${x(p[0]).toFixed(1)} ${prevY.toFixed(1)}L${x(p[0]).toFixed(1)} ${yy.toFixed(1)}`; prevY = yy }
    const xe = x(pts[pts.length - 1][0])
    const area = `${d}L${xe.toFixed(1)} ${mid}Z`
    const grid = onDark ? 'rgba(255,255,255,.14)' : P.hair, lab = onDark ? 'rgba(243,245,251,.5)' : P.mu
    const uid = 'f' + g.id + (big ? 'b' : 's')
    let q = ''
    const per = Math.max(4, g.period)
    for (let p = 2; p <= per; p++) q += `<line x1="${x(perStart(p)).toFixed(1)}" x2="${x(perStart(p)).toFixed(1)}" y1="${padT}" y2="${h - padB}" stroke="${grid}" stroke-dasharray="2 3"/>`
    if (big) for (let p = 1; p <= per; p++) q += `<text x="${x(perStart(p) + perLen(p) / 2).toFixed(1)}" y="${h - 4}" text-anchor="middle" fill="${lab}">${qName(p)}</text>`
    const tags = big ? `<text x="4" y="11" fill="${ch}">${esc(g.home.abbr)} lead</text><text x="4" y="${h - padB - 4}" fill="${ca}">${esc(g.away.abbr)} lead</text><text x="${w - 4}" y="11" text-anchor="end" fill="${lab}">+${maxM}</text>` : ''
    return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-label="Game flow">
      <defs><clipPath id="${uid}u"><rect x="0" y="0" width="${w}" height="${mid}"/></clipPath><clipPath id="${uid}d"><rect x="0" y="${mid}" width="${w}" height="${h - mid}"/></clipPath>
      <linearGradient id="${uid}gu" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${ch}" stop-opacity=".55"/><stop offset="1" stop-color="${ch}" stop-opacity=".08"/></linearGradient>
      <linearGradient id="${uid}gd" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="${ca}" stop-opacity=".55"/><stop offset="1" stop-color="${ca}" stop-opacity=".08"/></linearGradient></defs>
      ${q}<line x1="0" x2="${w}" y1="${mid}" y2="${mid}" stroke="${grid}"/>
      <path d="${area}" fill="url(#${uid}gu)" clip-path="url(#${uid}u)"/><path d="${area}" fill="url(#${uid}gd)" clip-path="url(#${uid}d)"/>
      <path d="${d}" fill="none" stroke="${ch}" stroke-width="${big ? 2 : 1.6}" stroke-linejoin="round" clip-path="url(#${uid}u)"/><path d="${d}" fill="none" stroke="${ca}" stroke-width="${big ? 2 : 1.6}" stroke-linejoin="round" clip-path="url(#${uid}d)"/>
      ${isLive(g) ? `<circle cx="${xe.toFixed(1)}" cy="${prevY.toFixed(1)}" r="3.5" fill="${prevY < mid ? ch : prevY > mid ? ca : lab}"/>` : ''}${tags}
      <line class="cur" x1="0" x2="0" y1="${padT}" y2="${h - padB}" stroke="${onDark ? '#fff' : P.tx}" stroke-width="1.2" opacity="0"/></svg>`
  }
  function drawFlows(scope = app) {
    for (const el of scope.querySelectorAll('[data-flow]')) {
      const id = el.dataset.flow, g = S.games.find((x) => x.id === id); if (!g) continue
      const s = S.mode === 'sample' ? sampleSummary(g) : S.sums.get(id)
      const w = Math.round(el.clientWidth), h = Math.round(el.clientHeight)
      if (!s && (sumErr.has(id) || S.offlineAt)) { (el.dataset.big ? el.closest('.card') : el)?.remove(); continue }
      if (!s || s.pts.length < 3 || !w) { el.innerHTML = s && !s.sample && s.pts.length < 3 ? '' : `<div class="sk" style="height:100%;border-radius:12px;opacity:${el.dataset.on === 'jumbo' ? 0.12 : 1}"></div>`; continue }
      el.innerHTML = flowSvg(s.pts, g, w, h, el.dataset.on === 'jumbo', el.dataset.big === '1') + (el.dataset.big === '1' ? '<div class="tip2"></div>' : '')
    }
  }
  function wireScrub() {
    const box = sbody.querySelector('.fbox'); if (!box) return
    const g = S.games.find((x) => x.id === openId), s = S.mode === 'sample' ? sampleSummary(g) : S.sums.get(openId)
    if (!g || !s) return
    let down = false
    const show = (e) => {
      const svg = box.querySelector('svg'), tip = box.querySelector('.tip2'); if (!svg || !tip) return
      const r = box.getBoundingClientRect(), w = r.width
      const total = Math.max(2880, g.period > 4 ? perStart(g.period) + perLen(g.period) : 2880, s.pts[s.pts.length - 1][0])
      const t = Math.min(clamp((e.clientX - r.left) / w, 0, 1) * total, s.pts[s.pts.length - 1][0])
      let p = s.pts[0]; for (const q of s.pts) { if (q[0] <= t) p = q; else break }
      const per = clamp(t >= 2880 ? 5 + Math.floor((t - 2880) / 300) : 1 + Math.floor(t / 720), 1, Math.max(4, g.period))
      const left = Math.max(0, perStart(per) + perLen(per) - t), cl = `${Math.floor(left / 60)}:${pad(Math.floor(left % 60))}`
      const cur = svg.querySelector('.cur'); const xx = (t / total) * w; cur.setAttribute('x1', xx); cur.setAttribute('x2', xx); cur.setAttribute('opacity', '.7')
      tip.textContent = `${qName(per)} ${cl} · ${g.away.abbr} ${p[2]}–${p[1]} ${g.home.abbr}`
      tip.style.left = clamp(xx, 70, w - 70) + 'px'; tip.classList.add('on')
    }
    const hide = () => { down = false; const tip = box.querySelector('.tip2'), cur = box.querySelector('.cur'); tip?.classList.remove('on'); cur?.setAttribute('opacity', '0') }
    box.addEventListener('pointerdown', (e) => { down = true; show(e) })
    box.addEventListener('pointermove', (e) => { if (down || e.pointerType === 'mouse') show(e) })
    box.addEventListener('pointerup', () => later(hide, 900)); box.addEventListener('pointercancel', hide); box.addEventListener('pointerleave', () => { if (!down) hide() })
  }

  // ───────────────────────── standings ─────────────────────────
  function standingsHtml() {
    let h = ''
    if (S.mode === 'sample') h += `<div class="banner">${ic(I.flask)}<span>Sample mode — standings need a live connection</span><button class="ghost" data-act="exit-sample">Go live</button></div>`
    if (!S.standings && (S.stLoading || !S.stErr)) return h + `<div class="sk" style="height:44px;margin-top:12px;border-radius:16px"></div>` + Array.from({ length: 8 }, () => '<div class="sk" style="height:44px;margin-top:6px;border-radius:14px"></div>').join('')
    if (!S.standings) return h + `<div class="empty">${BALL('bigball')}<h3>Standings unavailable</h3><p>${esc(S.stErr)}</p><div class="acts"><button class="cta" data-act="retry-st">${ic(I.refresh)}Retry</button></div></div>`
    const rows = S.standings[S.conf] || []
    h += `<div class="card" style="padding:12px 10px 10px"><div class="seg sm"><button class="${S.conf === 'east' ? 'on' : ''}" data-conf="east">East</button><button class="${S.conf === 'west' ? 'on' : ''}" data-conf="west">West</button></div>
      <div class="tbl"><div class="tr th" style="margin-top:6px"><span style="text-align:center">#</span><span></span><span style="text-align:left">Team</span><span>W-L</span><span class="pc">Pct</span><span>GB</span><span>Strk</span></div>`
    rows.forEach((r, i) => {
      if (i === 6) h += `<div class="cut">Play-in</div>`
      if (i === 10) h += `<div class="cut mu">Lottery</div>`
      const sk = /^W/.test(r.strk) ? 'up' : /^L/.test(r.strk) ? 'dn' : ''
      h += `<button class="tr sr ${S.follow.has(r.id) ? 'fav' : ''}" data-team="${r.id}" style="--i:${i}"><span class="sd">${r.seed < 99 ? r.seed : '–'}</span>${logo(r, 's')}<span class="tn"><span>${esc(r.name)}</span>${S.follow.has(r.id) ? ic(I.star) : ''}</span><span class="c w">${r.w}-${r.l}</span><span class="c pc">${esc(r.pct)}</span><span class="c">${esc(r.gb)}</span><span class="c ${sk}">${esc(r.strk || '–')}</span></button>`
    })
    h += `</div></div><div class="note">Top 6 make the playoffs · 7–10 go to the play-in · Tap a team for splits</div>`
    return h
  }

  // ───────────────────────── sheets ─────────────────────────
  let closeT = 0
  function openSheet(kind, id) {
    openKind = kind; openId = id
    clearTimeout(closeT); timers.delete(closeT)
    layer.classList.add('show'); panel.style.transform = ''
    sbody.scrollTop = 0
    paintSheet()
    later(() => layer.classList.add('open'), 30)
    if (kind === 'game' && S.mode !== 'sample') loadSummary(id).catch(() => paintSheet())
  }
  function closeSheet() {
    layer.classList.remove('open'); panel.style.transform = ''
    openId = null; openKind = null
    closeT = later(() => { layer.classList.remove('show'); sbody.innerHTML = ''; sbody.dataset.k = '' }, 340)
  }
  function paintSheet() {
    if (!openKind) return
    const keep = sbody.scrollTop, again = sbody.dataset.k === openKind + ':' + openId
    const keepBx = again ? sbody.querySelector('.bx')?.scrollLeft : 0
    sbody.classList.toggle('settled', again); sbody.dataset.k = openKind + ':' + openId
    const plain = openKind === 'teams'
    grab.classList.toggle('plain', plain); sx.classList.toggle('plain', plain)
    sbody.innerHTML = openKind === 'game' ? gameSheet(openId) : openKind === 'team' ? teamSheet(openId) : teamsSheet()
    sbody.scrollTop = keep
    const bx = sbody.querySelector('.bx'); if (bx && keepBx) bx.scrollLeft = keepBx
    drawFlows(sbody); wireScrub()
  }
  function gameSheet(id) {
    const g = S.games.find((x) => x.id === id); if (!g) return '<div class="empty">Game not found.</div>'
    const ca = tcol(g.away, JUMBO), chh = tcol(g.home, JUMBO), [s1] = statusText(g)
    const sum = S.mode === 'sample' ? sampleSummary(g) : S.sums.get(id)
    const loading = !sum && S.mode !== 'sample' && !sumErr.has(id)
    const done = g.state === 'post' && g.done
    const sd = (t) => `<div class="sd">${logo(t, 'xl', true)}<div class="nm">${esc(t.name)}</div><div class="rc">${esc(t.rec)}</div></div>`
    const mid = g.state === 'pre' ? `<div class="mid"><span class="pill">${esc(fDT.format(new Date(g.t)))}</span></div>` : `<div class="mid"><div class="sc"><span class="${done && !g.away.win ? 'lose' : ''}">${g.away.score ?? 0}</span><em>–</em><span class="${done && !g.home.win ? 'lose' : ''}">${g.home.score ?? 0}</span></div><span class="pill ${isLive(g) ? 'live' : ''}">${isLive(g) ? '<span class="dot"></span>' : ''}${esc(s1)}</span></div>`
    const meta = [g.venue ? `<span>${ic(I.pin)}${esc(g.venue)}${g.city ? ', ' + esc(g.city) : ''}</span>` : '', g.tv.length ? `<span>${ic(I.tv)}${esc(g.tv.join(' · '))}</span>` : '', sum?.att ? `<span>${nf.format(sum.att)} fans</span>` : ''].join('')
    const fb = (t) => `<button class="${S.follow.has(t.id) ? 'on' : ''}" data-follow="${t.id}">${ic(I.star)}${esc(t.abbr)}</button>`
    let h = `<div class="shero" style="--ca:${ca};--ch:${chh}"><div class="mt">${sd(g.away)}${mid}${sd(g.home)}</div>${meta ? `<div class="meta">${meta}</div>` : ''}${S.mode === 'sample' ? '' : `<div class="tg">${fb(g.away)}${fb(g.home)}</div>`}</div>`
    if (S.mode === 'sample') h += `<div class="banner">${ic(I.flask)}<span>Sample game — box scores need a live connection</span></div>`
    if (g.state !== 'pre') {
      const n = Math.max(4, g.home.ls.length, g.away.ls.length)
      const cols = `grid-template-columns:minmax(64px,1fr) repeat(${n},minmax(0,30px)) 40px`
      const row = (t) => `<span class="tn">${logo(t, 's')}${esc(t.abbr)}</span>${Array.from({ length: n }, (_, i) => `<span class="q">${t.ls[i] ?? (i < g.period ? '' : '–')}</span>`).join('')}<span class="tt">${t.score ?? 0}</span>`
      if (g.home.ls.length || g.away.ls.length) h += `<div class="card"><div class="ch"><h3>Line score</h3></div><div class="ls" style="${cols}"><span></span>${Array.from({ length: n }, (_, i) => `<span class="h">${i < 4 ? i + 1 : qName(i + 1)}</span>`).join('')}<span class="h">T</span>${row(g.away)}${row(g.home)}</div></div>`
      h += `<div class="card"><div class="ch"><h3>Game flow</h3><small>${sum?.pts?.length > 2 ? 'Drag to replay' : ''}</small></div><div class="fbox" data-flow="${g.id}" data-big="1"></div></div>`
    }
    if (loading) return h + '<div class="sk" style="height:160px;margin-top:12px"></div><div class="sk" style="height:220px;margin-top:12px"></div>'
    if (!sum) return h + `<div class="empty"><h3>Details didn't load</h3><p>${esc(sumErr.get(id) || 'Network error')}</p><div class="acts"><button class="cta" data-act="retry-sum">${ic(I.refresh)}Retry</button></div></div>`
    const teams = [g.away, g.home]
    if (g.state === 'pre') {
      if (sum.pred && Number.isFinite(sum.pred.home)) {
        const ph = clamp(sum.pred.home / 100, 0, 1), ca2 = tcol(g.away, P.sf), ch2 = tcol(g.home, P.sf)
        h += `<div class="card"><div class="ch"><h3>Matchup predictor</h3><small>ESPN BPI</small></div><div class="wpbar" style="margin-top:10px;height:10px;border-radius:5px"><i style="flex-grow:${1 - ph};background:${ca2}"></i><i style="flex-grow:${ph};background:${ch2}"></i></div><div class="wpl"><span>${esc(g.away.abbr)} ${pct.format(1 - ph)}</span><span>${pct.format(ph)} ${esc(g.home.abbr)}</span></div></div>`
      }
      if (teams.some((t) => sum.last5[t.id]?.length)) h += `<div class="card"><div class="ch"><h3>Recent form</h3><small>Last 5</small></div>${teams.map((t) => `<div class="frow"><span class="tn">${logo(t, 's')}${esc(t.name)}</span><span class="form">${(sum.last5[t.id] || []).map((e) => `<i class="${e.r === 'W' ? 'w' : e.r === 'L' ? 'l' : ''}" title="${esc(e.at + ' ' + e.opp + ' ' + e.score)}">${esc(e.r || '·')}</i>`).join('')}</span></div>`).join('')}</div>`
    }
    if (isLive(g) && sum.plays.length) h += `<div class="card"><div class="ch"><h3>Recent plays</h3><small>Live</small></div><div class="plays">${sum.plays.map((p) => `<div class="p"><small>${esc(p.q)} ${esc(p.c)}</small><span>${esc(p.tx)}</span><b>${p.a}–${p.h}</b></div>`).join('')}</div></div>`
    if (teams.some((t) => sum.leaders[t.id]?.length)) {
      const cats = ['PTS', 'REB', 'AST']
      const pl = (t, c, r) => { const x = (sum.leaders[t.id] || []).find((l) => l.cat === c); if (!x) return '<span></span>'; const hu = imgUrl(x.head); return `<div class="pl ${r ? 'r' : ''}" style="--tc:${tcol(t, P.sf)}"><span class="hs">${hu ? `<img alt="" src="${esc(hu)}" decoding="async">` : ''}</span><span class="tx"><b>${esc(x.v)}</b><span>${esc(x.name)}</span>${x.sub ? `<small>${esc(x.sub)}</small>` : ''}</span></div>` }
      h += `<div class="card"><div class="ch"><h3>${sum.season ? 'Season leaders' : 'Top performers'}</h3><small>${esc(g.away.abbr)} · ${esc(g.home.abbr)}</small></div>${cats.map((c) => `<div class="ldr">${pl(g.away, c, false)}<span class="cat">${sum.season ? c + '/G' : c}</span>${pl(g.home, c, true)}</div>`).join('')}</div>`
    }
    const A = sum.stats[g.away.id], H = sum.stats[g.home.id]
    if (A && H) {
      const defs = g.state === 'pre'
        ? [['avgPoints', 'Points per game'], ['avgPointsAgainst', 'Points allowed', 1], ['fieldGoalPct', 'Field goal %'], ['threePointFieldGoalPct', '3-point %'], ['avgRebounds', 'Rebounds'], ['avgAssists', 'Assists'], ['avgTotalTurnovers', 'Turnovers', 1]]
        : [['fieldGoalPct', 'Field goal %'], ['threePointFieldGoalPct', '3-point %'], ['freeThrowPct', 'Free throw %'], ['totalRebounds', 'Rebounds'], ['assists', 'Assists'], ['totalTurnovers', 'Turnovers', 1], ['steals', 'Steals'], ['blocks', 'Blocks'], ['pointsInPaint', 'Points in the paint'], ['fastBreakPoints', 'Fast-break points'], ['largestLead', 'Largest lead']]
      const ca2 = tcol(g.away, P.sf), ch2 = tcol(g.home, P.sf)
      const rows = defs.filter(([k]) => A[k] != null && H[k] != null).map(([k, lab, low]) => {
        const a = parseFloat(A[k]) || 0, b = parseFloat(H[k]) || 0, aw = low ? a < b : a > b, bw = low ? b < a : b > a
        const sfx = /Pct$/.test(k) && !/%/.test(A[k]) ? '%' : ''
        return `<div class="cmp"><div class="r"><b class="${aw || a === b ? '' : 'dim'}">${esc(A[k])}${sfx}</b><span>${lab}</span><b class="${bw || a === b ? '' : 'dim'}">${esc(H[k])}${sfx}</b></div><div class="bars"><i style="flex-grow:${a || 0.001};background:${ca2};opacity:${aw ? 1 : 0.4}"></i><i style="flex-grow:${b || 0.001};background:${ch2};opacity:${bw ? 1 : 0.4}"></i></div></div>`
      }).join('')
      if (rows) h += `<div class="card"><div class="ch"><h3>${g.state === 'pre' ? 'Season averages' : 'Team stats'}</h3><small>${esc(g.away.abbr)} · ${esc(g.home.abbr)}</small></div>${rows}</div>`
    }
    const bxTeam = sheetBox && sum.box[sheetBox] ? sheetBox : sum.box[g.away.id] ? g.away.id : g.home.id
    const B = sum.box[bxTeam]
    if (B && B.rows.length) {
      const want = ['MIN', 'PTS', 'REB', 'AST', 'FG', '3PT', 'FT', 'STL', 'BLK', 'TO', '+/-']
      const idx = want.map((w) => B.labels.indexOf(w)).map((i, j) => [want[j], i]).filter((x) => x[1] >= 0)
      const starters = B.rows.filter((r) => r.starter), bench = B.rows.filter((r) => !r.starter)
      const tr = (r, last) => `<tr class="${r.dnp ? 'dnp' : ''} ${last ? 'gap' : ''}"><td class="nm"><b>${esc(r.name)}</b><small>${esc(r.pos)}</small></td>${r.dnp ? `<td colspan="${idx.length}" style="text-align:left">${esc(r.reason ? r.reason.toLowerCase().replace(/^./, (c) => c.toUpperCase()) : 'Did not play')}</td>` : idx.map(([lab, i]) => `<td class="${lab === 'PTS' ? 'p' : ''}">${esc(r.stats[i] ?? '')}</td>`).join('')}</tr>`
      h += `<div class="card"><div class="ch"><h3>Box score</h3><div class="seg sm" style="flex:none;width:132px">${teams.map((t) => `<button class="${t.id === bxTeam ? 'on' : ''}" data-box="${t.id}">${esc(t.abbr)}</button>`).join('')}</div></div>
        <div class="bx"><table><thead><tr><th class="nm">${starters.length ? 'Starters' : 'Player'}</th>${idx.map(([l]) => `<th>${l}</th>`).join('')}</tr></thead><tbody>${starters.map((r, i) => tr(r, i === starters.length - 1 && bench.length)).join('')}${bench.map((r) => tr(r)).join('')}</tbody></table></div></div>`
    }
    h += `<div class="note">Data: ESPN${sum.at ? ' · ' + esc(ago(sum.at)) : ''}</div>`
    return h
  }
  let sheetBox = null
  function teamSheet(id) {
    const r = [...(S.standings?.east || []), ...(S.standings?.west || [])].find((x) => x.id === id)
    if (!r) return '<div class="empty">Team not found.</div>'
    const conf = S.standings.east?.includes(r) ? 'East' : 'West'
    const col = tcol({ abbr: r.abbr, color: TEAMS[r.abbr]?.[1] }, JUMBO)
    const ord = (n) => n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th')
    const today = S.games.find((g) => g.home.id === id || g.away.id === id)
    const tile = (k, v) => `<div class="tile"><small>${k}</small><b>${esc(v || '–')}</b></div>`
    let h = `<div class="shero" style="--ca:${col};--ch:${col};text-align:center">${logo({ abbr: r.abbr, color: TEAMS[r.abbr]?.[1] }, 'xl', true)}<div style="margin-top:8px;font-size:22px;font-weight:850;letter-spacing:-.02em">${esc(r.full || r.name)}</div>
      <div style="margin-top:2px;font-size:13.5px;font-weight:700;color:rgba(243,245,251,.65)">${r.seed < 99 ? ord(r.seed) + ' in the ' + conf : conf} · ${r.w}-${r.l}</div>
      <div class="tg"><button class="${S.follow.has(id) ? 'on' : ''}" data-follow="${id}">${ic(I.star)}${S.follow.has(id) ? 'Following' : 'Follow'}</button></div></div>`
    h += `<div class="card"><div class="ch"><h3>Season splits</h3></div><div class="tiles">${tile('Home', r.home)}${tile('Road', r.road)}${tile('vs Conf', r.vconf)}${tile('vs Div', r.vdiv)}${tile('Last 10', r.l10)}${tile('Streak', r.strk)}${tile('PPG', r.ppg)}${tile('Opp PPG', r.opp)}${tile('Diff', r.diff && +r.diff > 0 && !/^\+/.test(r.diff) ? '+' + r.diff : r.diff)}</div></div>`
    if (today) h += `<div class="sh">${S.day === S.today ? 'Today' : esc(fLong.format(keyDate(S.day)))}</div>${rowHtml(today, 0)}`
    return h
  }
  function teamsSheet() {
    const list = Object.entries(TEAMS).sort((a, b) => a[1][2].localeCompare(b[1][2]))
    return `<div style="padding:26px 0 0"><div class="ch"><h3 style="font-size:21px">Your teams</h3></div><p class="hint">Followed teams are pinned to the top of the slate and take over the jumbotron when they play.</p>
      <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:14px">${list.map(([a, v]) => { const id = String(v[0]); return `<button class="pk wide ${S.follow.has(id) ? 'on' : ''}" style="width:auto" data-follow="${id}">${ic(I.star)}${logo({ abbr: a, color: v[1] }, 'l')}<small>${esc(v[2])}</small></button>` }).join('')}</div></div>`
  }
  {
    // swipe down to dismiss (from the handle, or from the top of the scrolled sheet)
    // Touch: the browser would claim a pull at the top of the sheet for scrolling (and cancel the
    // pointer), so touch events decide: pulling down while at the top drags the sheet, anything
    // else scrolls. Mouse uses pointer events.
    let y0 = null, dy = 0, dragging = false
    const begin = (y, target) => { if (target.closest('.fbox,.bx,.sx')) return; if (target.closest('.grab') || sbody.scrollTop <= 0) { y0 = y; dy = 0; dragging = false } }
    const move = (y) => { if (y0 == null) return false; const d = y - y0; if (!dragging && (d < -4 || (d > 0 && sbody.scrollTop > 0))) { y0 = null; return false } if (d > 6) dragging = true; if (!dragging) return false; dy = Math.max(0, d); panel.classList.add('drag'); panel.style.transform = `translateY(${dy}px)`; return true }
    const end = () => { if (y0 == null) return; panel.classList.remove('drag'); if (dragging && dy > 90) closeSheet(); else panel.style.transform = ''; y0 = null; dragging = false }
    panel.addEventListener('touchstart', (e) => { if (e.touches.length === 1) begin(e.touches[0].clientY, e.target); else y0 = null }, { passive: true })
    panel.addEventListener('touchmove', (e) => { if (move(e.touches[0].clientY) && e.cancelable) e.preventDefault() }, { passive: false })
    panel.addEventListener('touchend', end); panel.addEventListener('touchcancel', end)
    panel.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') begin(e.clientY, e.target) })
    panel.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') move(e.clientY) })
    panel.addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse') end() })
    layer.querySelector('.scrim').addEventListener('click', closeSheet)
  }

  // ───────────────────────── events ─────────────────────────
  app.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return
    const act = b.dataset.act
    if (b.dataset.follow) { e.stopPropagation(); if (b.closest('.pickc')) pickerTouched = true; toggleFollow(b.dataset.follow); return }
    if (b.dataset.tab) { if (S.tab !== b.dataset.tab) { S.tab = b.dataset.tab; saveState({ tab: S.tab }); scroll.scrollTop = 0; paint(); if (S.tab === 'standings') loadStandings() } return }
    if (b.dataset.conf) { S.conf = b.dataset.conf; saveState({ conf: S.conf }); paintBody(); return }
    if (b.dataset.day) { if (b.dataset.day !== S.day) { S.day = b.dataset.day; S.games = []; S.mode = 'loading'; S.offlineAt = 0; if (b.dataset.jump) centerStrip = true; paint(); loadDay(S.day) } return }
    if (b.dataset.g) { openSheet('game', b.dataset.g); return }
    if (b.dataset.team) { openSheet('team', b.dataset.team); return }
    if (b.dataset.box) { sheetBox = b.dataset.box; paintSheet(); const bx = sbody.querySelector('.bx'); if (bx) bx.scrollLeft = 0; return }
    if (act === 'close') { closeSheet(); return }
    if (act === 'teams') { openSheet('teams', null); return }
    if (act === 'refresh') { if (S.tab === 'standings') { loadStandings(true) } if (S.mode !== 'sample') loadDay(S.day && S.day !== S.today ? S.day : null); return }
    if (act === 'retry') { if (S.mode === 'error') { S.mode = 'loading'; paint() } loadDay(S.day && S.day !== S.today ? S.day : null); return }
    if (act === 'retry-st') { loadStandings(true); return }
    if (act === 'retry-sum') { if (openId) { sumErr.delete(openId); paintSheet(); loadSummary(openId).catch(() => paintSheet()) } return }
    if (act === 'sample') { S.mode = 'sample'; S.games = sampleSlate().sort(order); S.offlineAt = 0; S.tab = 'scores'; paint(); return }
    if (act === 'exit-sample') { S.mode = 'loading'; S.games = []; paint(); loadDay(null); return }
    if (act === 'hint-off') { S.hint = false; saveState({ hint: false }); paintBody(); return }
    if (act === 'toast') { toastEl.classList.remove('on'); const f = toastFn; toastFn = null; if (f) f(); return }
  })

  // ───────────────────────── polling (one interval, parked while paused) ─────────────────────────
  let iv = 0
  function schedule(failed = false) {
    const live = S.games.some(isLive)
    const soon = S.games.some((g) => g.state === 'pre' && g.t - Date.now() < 30 * 60e3)
    const isToday = S.day === S.today
    const base = live ? 20e3 : soon && isToday ? 60e3 : isToday ? 300e3 : 0
    S.nextAt = base ? Date.now() + (failed ? Math.max(base, 45e3) : base) : 0
  }
  function tick() {
    if (!alive || ctx.paused) return
    paintHeadAgo()
    if (S.mode === 'sample' || S.mode === 'error') return
    if (S.nextAt && Date.now() >= S.nextAt && !S.inflight) { S.nextAt = 0; loadDay(S.day === S.today ? null : S.day, { silent: true }) }
    if (openKind === 'game' && openId) { const g = S.games.find((x) => x.id === openId), s = S.sums.get(openId); if (g && isLive(g) && (!s || Date.now() - s.at > 30e3)) loadSummary(openId, true) }
  }
  function paintHeadAgo() { const u = hdw.querySelector('.upd'), x = updHtml(); if (u && u.innerHTML !== x) u.innerHTML = x }
  const start = () => { if (!iv) iv = setInterval(tick, 5000) }
  const stop = () => { clearInterval(iv); iv = 0 }
  ctx.onPause?.(() => { stop() })
  ctx.onResume?.(() => { start(); if (S.mode === 'ok' && S.day === S.today && Date.now() - S.updatedAt > 30e3) loadDay(null, { silent: true }) })
  cleanups.push(stop)
  ctx.onThemeChange?.(() => { applyVars(); lastSig = ''; paint(); if (openKind) paintSheet() })
  let lastW = 0
  const ro = new ResizeObserver(() => { const w = app.clientWidth; if (Math.abs(w - lastW) > 2) { lastW = w; drawFlows() } })
  ro.observe(app); cleanups.push(() => ro.disconnect())

  // ───────────────────────── boot ─────────────────────────
  paint()
  if (!ctx.paused) start()
  loadFollow().then(() => { if (alive && S.follow.size) paint() })
  loadStandings()
  await loadDay(null)
}
