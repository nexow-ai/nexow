// nexow:mobile-ready
// Space News — the next launch on a live T-minus clock, the launch manifest, and the
// day's spaceflight headlines.
//
// DATA    Both sources are public and keyless, reached through ctx.data.http only:
//           Launch Library 2 (The Space Devs)  /2.3.0/launches/upcoming|previous/
//             15 requests/hour without a key, so every call is cached server side
//             (cacheSeconds) and the widget never polls; a 429 gets its own message.
//           Spaceflight News API v4            /v4/articles/?search=&launch=&offset=
// STORAGE ctx.store  watch:<launchId> -> launch snapshot (countdown keeps working offline)
//                    save:<articleId> -> article snapshot
//                    one key per record, tiny, merge-friendly.
//         ctx.state  { lt: 'up'|'past', topic, read:[ids] (capped), tip } — UI prefs only.
// TIME    Countdowns are computed from the launch's NET timestamp on every tick, never a
//         decrementing counter, so they stay right across pause/background. One 1 s
//         interval, stopped in onPause, restarted in onResume. No rAF loop at all.
// Links are plain <a href target=_blank>; the host intercepts them and opens the page.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('spx')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f && f() } catch {} }) })

  const LL = 'https://ll.thespacedevs.com/2.3.0'
  const SN = 'https://api.spaceflightnewsapi.net/v4'
  const PAGE = 20
  const READ_CAP = 250
  const TOPICS = [
    { id: 'all', label: 'All', q: '' },
    { id: 'starship', label: 'Starship', q: 'starship' },
    { id: 'artemis', label: 'Artemis', q: 'artemis' },
    { id: 'iss', label: 'Space Station', q: 'space station' },
    { id: 'mars', label: 'Mars', q: 'mars' },
    { id: 'moon', label: 'Moon', q: 'moon' },
    { id: 'china', label: 'China', q: 'china' },
    { id: 'esa', label: 'Europe', q: 'esa' },
    { id: 'jwst', label: 'Telescopes', q: 'telescope' }
  ]
  // Launch Library status ids
  const ST = {
    1: { k: 'go', l: 'Go for launch', s: 'Go' },
    2: { k: 'tbd', l: 'Date TBD', s: 'TBD' },
    3: { k: 'ok', l: 'Launch successful', s: 'Success' },
    4: { k: 'fail', l: 'Launch failure', s: 'Failure' },
    5: { k: 'hold', l: 'On hold', s: 'Hold' },
    6: { k: 'fly', l: 'In flight', s: 'In flight' },
    7: { k: 'warn', l: 'Partial failure', s: 'Partial' },
    8: { k: 'tbc', l: 'To be confirmed', s: 'TBC' }
  }
  const PRECISE = new Set(['Second', 'Minute', 'Hour'])

  // ───────────────────────── helpers ─────────────────────────
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const decoder = document.createElement('textarea')
  const decode = (s) => { if (!s || !/&[#a-z0-9]+;/i.test(s)) return s || ''; decoder.innerHTML = s; return decoder.value }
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
  const img = (u) => { if (!u) return ''; try { return ctx.image ? ctx.image(u) : u } catch { return '' } }
  const nf = new Intl.NumberFormat('en-US')
  const fDay = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
  const fTime = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
  const fTimeS = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
  const fMon = new Intl.DateTimeFormat('en-US', { month: 'short' })
  const fMonY = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' })
  const fFull = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  const fShort = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const pad2 = (n) => String(Math.max(0, Math.floor(n))).padStart(2, '0')
  const span = (ms) => {
    const a = Math.abs(ms), m = Math.floor(a / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24)
    if (d >= 2) return `${d}d${h % 24 ? ` ${h % 24}h` : ''}`
    if (h >= 1) return `${h}h${m % 60 ? ` ${m % 60}m` : ''}`
    if (m >= 1) return `${m}m`
    return '<1m'
  }
  const rel = (t) => { const d = t - Date.now(); return d >= 0 ? `in ${span(d)}` : `${span(d)} ago` }
  const ago = (t) => {
    const s = Math.max(0, (Date.now() - t) / 1000)
    if (s < 60) return 'just now'
    if (s < 3600) return `${Math.floor(s / 60)}m ago`
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`
    if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`
    return fShort.format(t)
  }
  const shortLoc = (s) => {
    if (!s) return ''
    const first = String(s).split(',')[0].trim()
    return first.replace(/\s+(Space|Satellite)\s+Launch\s+(Site|Center|Centre)$/i, '').trim() || first
  }
  const netLabel = (l) => {
    const t = l.net
    if (!Number.isFinite(t)) return 'Date TBA'
    switch (l.prec) {
      case 'Second': case 'Minute': case 'Hour': return `${fDay.format(t)} · ${fTime.format(t)}`
      case 'Morning (local)': case 'Afternoon (local)': return `${fDay.format(t)} · ${l.prec.split(' ')[0].toLowerCase()}`
      case 'Day': return fDay.format(t)
      case 'Week': return `Week of ${fShort.format(t)}`
      case 'Month': return fMonY.format(t)
      default:
        if (/Quarter/.test(l.prec)) return `Q${Math.floor(new Date(t).getMonth() / 3) + 1} ${new Date(t).getFullYear()}`
        if (/Half/.test(l.prec)) return `H${new Date(t).getMonth() < 6 ? 1 : 2} ${new Date(t).getFullYear()}`
        if (/Year/.test(l.prec)) return String(new Date(t).getFullYear())
        return fDay.format(t)
    }
  }
  const stOf = (l) => ST[l.sid] || { k: 'tbd', l: l.sname || 'Unknown', s: l.sabbr || '—' }

  const ICON = {
    star: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 3.6l2.5 5.2 5.7.8-4.1 4 1 5.6L12 16.5l-5.1 2.7 1-5.6-4.1-4 5.7-.8z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
    mark: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4-6.5 4v-16a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
    ref: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M20 12a8 8 0 1 1-2.4-5.7M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    out: '<svg viewBox="0 0 24 24" width="17" height="17"><path d="M14 5h5v5M19 5l-8 8M18 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    x: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    back: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    pin: '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="10" r="2.2" fill="currentColor"/></svg>',
    play: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>',
    chev: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    rocket: '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M12 2.8c3 2.2 4.6 5.6 4.6 9.4l-1.6 4.3H9l-1.6-4.3c0-3.8 1.6-7.2 4.6-9.4z" fill="currentColor"/><circle cx="12" cy="10" r="1.7" fill="var(--logo-ink)"/><path d="M8.6 14.3L5.8 17l.6 2.6 2.9-2.1M15.4 14.3l2.8 2.7-.6 2.6-2.9-2.1" fill="currentColor"/><path d="M10.4 18h3.2l-1.6 3.4z" fill="#ffb347"/></svg>'
  }

  // ───────────────────────── shell (paint before any await) ─────────────────────────
  root.innerHTML = `<style>${css()}</style><div id="spx-app">
  <div class="scroll" data-r="scroll">
    <header class="hd">
      <div class="logo" aria-hidden="true">${ICON.rocket}</div>
      <div class="hd-t"><div class="hd-title">Space News</div><div class="hd-sub" data-r="sub">Contacting mission control…</div></div>
      <button class="ib" data-act="saved" aria-label="Saved and watched">${ICON.mark}<span class="badge" data-r="badge"></span></button>
      <button class="ib" data-act="refresh" aria-label="Refresh">${ICON.ref}</button>
    </header>
    <section data-r="hero">${heroSkeleton()}</section>
    <div class="sec-h"><h3>Launches</h3>
      <div class="seg" data-r="lseg" role="tablist"><span class="seg-i"></span><button data-lt="up" role="tab">Upcoming</button><button data-lt="past" role="tab">Recent</button></div>
    </div>
    <div class="strip" data-r="strip">${ticketSkeleton()}</div>
    <div class="sec-h news-h"><h3>Headlines</h3><span class="sec-c" data-r="ncount"></span></div>
    <div class="chips" data-r="chips"></div>
    <div data-r="news">${newsSkeleton()}</div>
    <div data-r="more"></div>
    <footer class="credit">Launch data by The Space Devs (Launch Library 2) · Headlines by the Spaceflight News API</footer>
  </div>
  <div class="layer" data-r="layer" aria-hidden="true">
    <div class="scrim" data-act="close"></div>
    <div class="sheet" role="dialog" aria-modal="true" data-r="sheet">
      <div class="sh-top" data-r="shtop"><div class="grab"></div>
        <div class="sh-bar"><button class="ib sm" data-act="back" data-r="shback" aria-label="Back">${ICON.back}</button><div class="sh-cap" data-r="shcap"></div><button class="ib sm" data-act="close" aria-label="Close">${ICON.x}</button></div>
      </div>
      <div class="sh-scroll" data-r="shscroll"></div>
    </div>
  </div>
  <div class="toast" data-r="toast" role="status"><span data-r="tmsg"></span><button class="tb" data-act="undo" data-r="tundo">Undo</button></div>
</div>`
  const app = root.querySelector('#spx-app')
  const $ = (r) => app.querySelector(`[data-r="${r}"]`)
  const scroller = $('scroll'), heroEl = $('hero'), stripEl = $('strip'), newsEl = $('news'), moreEl = $('more')
  const layer = $('layer'), sheet = $('sheet'), shScroll = $('shscroll'), shTop = $('shtop')
  const pin = (el) => el.addEventListener('scroll', () => { if (el.scrollTop || el.scrollLeft) { el.scrollTop = 0; el.scrollLeft = 0 } })
  pin(app); pin(root); pin(layer)

  function applyVars() {
    const c = ctx.theme?.colors || {}
    const bgIn = hexRgb(c.background) ? c.background : null
    const lum = bgIn ? hexRgb(bgIn).reduce((a, v) => a + v, 0) / 765 : 1
    const dark = ctx.theme?.dark != null ? !!ctx.theme.dark : lum < 0.5
    const bg0 = bgIn || (dark ? '#0a0a0a' : '#ffffff')
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const ac = dark ? '#9d8cff' : '#5a3ff0'
    const v = {
      '--bg': dark ? mix(bg0, '#5b48ff', 0.04) : mix(bg0, '#eef0f8', 0.85),
      '--sf': dark ? mix(bg0, '#cfd3ff', 0.065) : '#ffffff',
      '--sf2': dark ? mix(bg0, '#cfd3ff', 0.11) : mix('#eef0f8', '#1d2350', 0.055),
      '--tx': tx,
      '--mu': mix(tx, dark ? bg0 : '#eef0f8', 0.45),
      '--mu2': mix(tx, dark ? bg0 : '#eef0f8', 0.62),
      '--hair': dark ? mix(bg0, tx, 0.12) : mix('#eef0f8', '#1d2350', 0.09),
      '--ac': ac,
      '--ac-ink': dark ? '#120b33' : '#ffffff',
      '--ac-soft': dark ? mix(bg0, ac, 0.18) : mix('#ffffff', ac, 0.1),
      '--shadow': dark ? 'none' : '0 1px 2px rgba(20,24,70,.05), 0 8px 24px rgba(20,24,70,.07)',
      '--border': dark ? `1px solid ${mix(bg0, tx, 0.1)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.62)' : 'rgba(14,16,48,.32)',
      '--sheet': dark ? mix(bg0, '#cfd3ff', 0.04) : mix(bg0, '#f6f7fc', 0.7),
      '--sk': dark ? mix(bg0, tx, 0.08) : mix('#eef0f8', '#1d2350', 0.06),
      '--sk2': dark ? mix(bg0, tx, 0.14) : mix('#eef0f8', '#ffffff', 0.75),
      '--go': dark ? '#3ddc97' : '#109e63', '--tbc': dark ? '#ffc35a' : '#c47f00', '--tbd': dark ? '#9aa0b8' : '#7a8096',
      '--hold': dark ? '#ff7a7a' : '#d93a3a', '--fly': dark ? '#5fd4ff' : '#0b8fc4'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    app.classList.toggle('dark', dark)
  }
  applyVars()
  cleanups.push(ctx.onThemeChange?.(() => applyVars()))

  // ───────────────────────── state ─────────────────────────
  const st0 = ctx.state || {}
  const ui = {
    lt: st0.lt === 'past' ? 'past' : 'up',
    topic: TOPICS.some((t) => t.id === st0.topic) ? st0.topic : 'all',
    read: new Set(Array.isArray(st0.read) ? st0.read.slice(-READ_CAP) : []),
    tip: !!st0.tip
  }
  const save = (patch) => { try { ctx.setState?.(patch) } catch {} }
  const data = {
    up: null, upErr: null, upAt: 0, upBusy: false,
    past: null, pastErr: null, pastBusy: false,
    news: [], newsErr: null, newsBusy: false, newsNext: null, newsCount: 0, newsAt: 0
  }
  const watch = new Map() // id -> launch snapshot
  const saved = new Map() // id -> article snapshot
  let gen = { up: 0, past: 0, news: 0 }
  let alive = true
  cleanups.push(() => { alive = false })

  // ───────────────────────── network ─────────────────────────
  async function get(url, cacheSeconds, src) {
    let r
    try { r = await ctx.data.http({ url, cacheSeconds, timeoutMs: 15000 }) } catch (e) { throw new Error(e?.message || 'Network request failed.') }
    if (!r) throw new Error('No response from the network.')
    if (r.status === 429) throw new Error(src === 'll' ? 'Launch Library’s free limit of 15 requests an hour is used up. Try again in a few minutes.' : 'The news service is rate limiting requests. Try again in a minute.')
    if (r.status < 200 || r.status >= 300) throw new Error(`${src === 'll' ? 'Launch Library' : 'Spaceflight News'} answered with HTTP ${r.status}.`)
    let d = r.data
    if (d == null && r.text) { try { d = JSON.parse(r.text) } catch {} }
    if (!d || typeof d !== 'object') throw new Error('The response could not be read.')
    return d
  }
  const tidyMission = (m) => { m = String(m || '').trim(); return !m ? 'Mission TBA' : /^unknown payload$/i.test(m) ? 'Undisclosed payload' : m }
  const normL = (r) => {
    const parts = String(r.name || '').split('|').map((s) => s.trim())
    const im = r.image && typeof r.image === 'object' ? r.image : null
    const vids = [...(r.vid_urls || []), ...(r.mission?.vid_urls || [])].map((v) => (typeof v === 'string' ? { url: v } : v)).filter((v) => v && /^https:/.test(v.url || ''))
    const infos = [...(r.info_urls || []), ...(r.mission?.info_urls || [])].map((v) => (typeof v === 'string' ? { url: v } : v)).filter((v) => v && /^https:/.test(v.url || ''))
    return {
      id: r.id, name: r.name || 'Launch',
      rocket: r.rocket?.configuration?.full_name || r.rocket?.configuration?.name || parts[0] || 'Rocket TBA',
      mission: tidyMission(r.mission?.name || parts[1] || ''),
      mtype: r.mission?.type || '', desc: r.mission?.description && r.mission.description !== 'Details TBD.' ? r.mission.description : '',
      orbit: r.mission?.orbit?.name && r.mission.orbit.name !== 'Unknown' ? r.mission.orbit.name : '',
      net: Date.parse(r.net), prec: r.net_precision?.name || 'Hour',
      ws: Date.parse(r.window_start), we: Date.parse(r.window_end),
      sid: r.status?.id, sname: r.status?.name, sabbr: r.status?.abbrev, sdesc: r.status?.description || '',
      lsp: r.launch_service_provider?.name || '', lspA: r.launch_service_provider?.abbrev || '', lspT: r.launch_service_provider?.type?.name || '',
      pad: r.pad?.name || '', loc: r.pad?.location?.name || '', cc: r.pad?.country?.alpha_2_code || r.pad?.location?.country?.alpha_2_code || '',
      img: im?.thumbnail_url || im?.image_url || (typeof r.image === 'string' ? r.image : ''),
      imgL: im?.image_url || (typeof r.image === 'string' ? r.image : ''), credit: im?.credit || '',
      prob: Number.isFinite(r.probability) ? r.probability : null, weather: r.weather_concerns || '',
      fail: r.failreason || '', live: !!r.webcast_live, vids: vids.slice(0, 3), infos: infos.slice(0, 2),
      yearN: r.orbital_launch_attempt_count_year || null
    }
  }
  const normA = (a) => ({
    id: a.id, title: decode(a.title || 'Untitled'), url: /^https?:/.test(a.url || '') ? a.url : '',
    img: a.image_url || '', site: a.news_site || 'News', at: Date.parse(a.published_at),
    sum: decode(String(a.summary || '').replace(/\s*The post [\s\S]*appeared first on[\s\S]*$/i, '').replace(/\s*\[…\]|\s*\[&#8230;\]/g, '…').trim()),
    authors: (a.authors || []).map((x) => x && x.name).filter(Boolean),
    launches: (a.launches || []).map((x) => x && x.launch_id).filter(Boolean)
  })

  async function loadUpcoming(force) {
    const g = ++gen.up
    data.upBusy = true; data.upErr = null
    if (!data.up) { heroEl.innerHTML = heroSkeleton(); if (ui.lt === 'up') stripEl.innerHTML = ticketSkeleton() }
    try {
      const d = await get(`${LL}/launches/upcoming/?limit=12&mode=normal&hide_recent_previous=true`, force ? 300 : 900, 'll')
      if (!alive || g !== gen.up) return
      const rows = (d.results || []).map(normL).filter((l) => Number.isFinite(l.net)).sort((a, b) => a.net - b.net)
      data.up = rows; data.upAt = Date.now()
      // refresh watched snapshots with fresh data
      for (const l of rows) {
        const o = watch.get(l.id)
        if (o && (o.net !== l.net || o.sid !== l.sid || o.prec !== l.prec || o.mission !== l.mission)) { const n = snapL(l); watch.set(l.id, n); putSafe(`watch:${l.id}`, n) }
      }
    } catch (e) { if (g === gen.up) data.upErr = e.message || String(e) }
    if (!alive || g !== gen.up) return
    data.upBusy = false
    paintHero(); if (ui.lt === 'up') paintStrip(); paintSub(); tick()
  }
  async function loadPast(force) {
    const g = ++gen.past
    data.pastBusy = true; data.pastErr = null
    if (!data.past && ui.lt === 'past') stripEl.innerHTML = ticketSkeleton()
    try {
      const d = await get(`${LL}/launches/previous/?limit=12&mode=normal`, force ? 300 : 1800, 'll')
      if (!alive || g !== gen.past) return
      data.past = (d.results || []).map(normL).filter((l) => Number.isFinite(l.net)).sort((a, b) => b.net - a.net)
    } catch (e) { if (g === gen.past) data.pastErr = e.message || String(e) }
    if (!alive || g !== gen.past) return
    data.pastBusy = false
    if (ui.lt === 'past') paintStrip()
  }
  function newsUrl(offset) {
    const t = TOPICS.find((x) => x.id === ui.topic)
    return `${SN}/articles/?limit=${PAGE}&offset=${offset}${t && t.q ? `&search=${encodeURIComponent(t.q)}` : ''}`
  }
  async function loadNews(reset, force) {
    if (data.newsBusy && !reset) return
    const g = ++gen.news
    data.newsBusy = true; data.newsErr = null
    if (reset) { data.news = []; data.newsNext = null; newsEl.innerHTML = newsSkeleton(); moreEl.innerHTML = '' } else paintMore()
    const offset = reset ? 0 : data.news.length
    try {
      const d = await get(newsUrl(offset), force ? 60 : 300, 'sn')
      if (!alive || g !== gen.news) return
      const rows = (d.results || []).map(normA)
      const seen = new Set(data.news.map((a) => a.id))
      const fresh = rows.filter((a) => !seen.has(a.id))
      const start = data.news.length
      data.news = data.news.concat(fresh)
      data.newsNext = d.next || null; data.newsCount = d.count || data.news.length; data.newsAt = Date.now()
      data.newsBusy = false
      if (reset || !start) paintNews(); else appendNews(fresh, start)
    } catch (e) {
      if (g !== gen.news) return
      data.newsBusy = false; data.newsErr = e.message || String(e)
      if (!data.news.length) paintNews()
    }
    if (!alive || g !== gen.news) return
    paintMore(); paintSub()
  }

  // ───────────────────────── store ─────────────────────────
  const snapL = (l) => ({ id: l.id, rocket: l.rocket, mission: l.mission, net: l.net, prec: l.prec, sid: l.sid, sname: l.sname, lsp: l.lsp, lspA: l.lspA, loc: l.loc, pad: l.pad, img: l.img, at: Date.now() })
  const snapA = (a) => ({ id: a.id, title: a.title, url: a.url, img: a.img, site: a.site, at: a.at, sum: String(a.sum || '').slice(0, 1200), authors: a.authors.slice(0, 4), launches: a.launches.slice(0, 8), savedAt: Date.now() })
  async function putSafe(k, v) { try { await ctx.store.put(k, v) } catch (e) { toast(`Couldn't save: ${e?.message || 'storage unavailable'}`) } }
  async function delSafe(k) { try { await ctx.store.delete(k) } catch (e) { toast(`Couldn't remove: ${e?.message || 'storage unavailable'}`) } }
  async function loadStore() {
    try {
      const rows = (await ctx.store.list()) || []
      for (const r of rows) {
        const k = String(r?.key || ''), v = r?.value
        if (!v || typeof v !== 'object') continue
        if (k.startsWith('watch:') && v.id) watch.set(v.id, v)
        else if (k.startsWith('save:') && v.id != null) saved.set(String(v.id), v)
      }
    } catch (e) { toast(`Saved items unavailable: ${e?.message || 'storage error'}`) }
    paintBadge()
  }
  function toggleWatch(l) {
    if (!l) return
    const on = watch.has(l.id)
    if (on) { const prev = watch.get(l.id); watch.delete(l.id); delSafe(`watch:${l.id}`); toast(`Stopped watching ${l.mission}`, () => { watch.set(l.id, prev); putSafe(`watch:${l.id}`, prev); syncMarks() }) }
    else { const s = snapL(l); watch.set(l.id, s); putSafe(`watch:${l.id}`, s); toast(ui.tip ? `Watching ${l.mission}` : `Watching ${l.mission}. Find it under the bookmark.`); if (!ui.tip) { ui.tip = true; save({ tip: true }) } }
    syncMarks(!on ? l.id : null)
  }
  function toggleSave(a) {
    if (!a) return
    const id = String(a.id)
    if (saved.has(id)) { const prev = saved.get(id); saved.delete(id); delSafe(`save:${id}`); toast('Removed from saved', () => { saved.set(id, prev); putSafe(`save:${id}`, prev); syncMarks() }) }
    else { const s = snapA(a); saved.set(id, s); putSafe(`save:${id}`, s); toast('Saved for later') }
    syncMarks()
  }
  function syncMarks(popId) {
    app.querySelectorAll('[data-watch]').forEach((b) => {
      const on = watch.has(b.dataset.watch)
      b.classList.toggle('on', on)
      if (b.dataset.lbl) b.querySelector('i').textContent = on ? 'Watching' : 'Watch'
      if (on && popId === b.dataset.watch && !reduced) { b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop') }
    })
    app.querySelectorAll('[data-save]').forEach((b) => {
      const on = saved.has(b.dataset.save)
      b.classList.toggle('on', on)
      if (b.dataset.lbl) b.querySelector('i').textContent = on ? 'Saved' : 'Save'
    })
    app.querySelectorAll('.tk[data-l]').forEach((t) => t.classList.toggle('w', watch.has(t.dataset.l)))
    paintBadge()
    if (sheetKind() === 'saved') renderSheet()
  }
  function paintBadge() {
    const n = watch.size + saved.size, b = $('badge')
    const was = b.textContent
    b.textContent = n ? String(n) : ''
    b.classList.toggle('on', n > 0)
    if (n && was && was !== String(n) && !reduced) { b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump') }
  }

  // ───────────────────────── painters ─────────────────────────
  function paintSub() {
    const s = $('sub')
    if (data.upErr && !data.up) { s.textContent = 'Launch data unavailable'; return }
    if (!data.up) { s.textContent = 'Contacting mission control…'; return }
    const wk = data.up.filter((l) => l.net - Date.now() < 7 * 864e5).length
    s.textContent = `${wk} launch${wk === 1 ? '' : 'es'} this week${Date.now() - data.upAt > 5 * 6e4 ? ` · ${ago(data.upAt)}` : ''}`
  }
  function heroSkeleton() {
    return `<div class="hero sk-hero"><div class="sk-l" style="width:38%"></div><div class="sk-l big" style="width:70%"></div><div class="sk-l" style="width:52%"></div><div class="cd-sk">${'<i></i>'.repeat(4)}</div><div class="sk-l" style="width:64%"></div></div>`
  }
  function ticketSkeleton() { return Array.from({ length: 3 }, () => `<div class="tk sk-tk"><div class="sk a"></div><div class="sk b"></div><div class="sk c"></div><div class="sk d"></div></div>`).join('') }
  function newsSkeleton() {
    return `<div class="lead sk-lead"><div class="sk img"></div><div class="pad"><div class="sk a"></div><div class="sk b"></div><div class="sk c"></div></div></div>` +
      Array.from({ length: 4 }, () => `<div class="nr sk-nr"><div class="nr-m"><div class="sk a"></div><div class="sk b"></div><div class="sk c"></div></div><div class="sk th"></div></div>`).join('')
  }
  const errBox = (msg, act, small) => `<div class="err${small ? ' sm' : ''}" role="alert"><div class="err-ic">!</div><div class="err-t"><b>${/15 requests|rate limit/i.test(msg) ? 'Mission control is busy' : 'Lost signal'}</b><span>${esc(msg)}</span></div><button class="pill-btn" data-act="${act}">Retry</button></div>`

  function cdUnits(l) {
    return `<div class="cd" data-cd="${esc(l.id)}" aria-live="off">
      <span class="cd-sign">T−</span>
      <div class="u"><b data-u="d">--</b><span>days</span></div><i>:</i>
      <div class="u"><b data-u="h">--</b><span>hrs</span></div><i>:</i>
      <div class="u"><b data-u="m">--</b><span>min</span></div><i>:</i>
      <div class="u"><b data-u="s">--</b><span>sec</span></div>
    </div>`
  }
  const heroL = () => (data.up ? data.up.find((x) => x.net > Date.now() - 3 * 3600e3 && x.sid !== 3 && x.sid !== 4) || data.up[0] || null : null)
  function paintHero() {
    if (!data.up) {
      heroEl.innerHTML = data.upErr ? `<div class="hero hero-err"><div class="stars-css"></div>${errBox(data.upErr, 'retry-up')}</div>` : heroSkeleton()
      return
    }
    const now = Date.now()
    const l = heroL()
    if (!l) { heroEl.innerHTML = `<div class="hero"><div class="h-empty">No launches on the manifest right now. Check back soon.</div></div>`; return }
    const s = stOf(l), precise = PRECISE.has(l.prec)
    const coarse = !precise ? `<div class="net"><span>No earlier than</span><b>${esc(netLabel(l))}</b><em>${l.net > now ? `about ${span(l.net - now)} away` : 'date slipping'}</em></div>` : ''
    heroEl.innerHTML = `<div class="hero" role="button" tabindex="0" data-open-l="${esc(l.id)}">
      <canvas class="stars" data-r="stars"></canvas>
      <div class="neb"></div>
      <svg class="orb" viewBox="0 0 120 120" aria-hidden="true"><defs><radialGradient id="spx-pl" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="#b9a8ff"/><stop offset=".55" stop-color="#5b45d8"/><stop offset="1" stop-color="#1b1452"/></radialGradient></defs>
        <g transform="translate(60 60)"><ellipse rx="54" ry="17" fill="none" stroke="rgba(190,180,255,.28)" stroke-width="1" transform="rotate(-18)"/>
        <circle r="24" fill="url(#spx-pl)"/><path d="M-24 0a24 24 0 0 0 48 0" fill="rgba(0,0,0,.25)" transform="rotate(-18)"/>
        <circle r="2.6" fill="#fff" class="sat-dot">${reduced ? '' : '<animateMotion dur="9s" repeatCount="indefinite" path="M51.4 -16.7 A54 17 -18 1 1 -51.4 16.7 A54 17 -18 1 1 51.4 -16.7"/>'}</circle><circle r="7" fill="rgba(255,255,255,.18)">${reduced ? '' : '<animateMotion dur="9s" repeatCount="indefinite" path="M51.4 -16.7 A54 17 -18 1 1 -51.4 16.7 A54 17 -18 1 1 51.4 -16.7"/>'}</circle></g></svg>
      <div class="h-k"><span class="pill st-${s.k}"><span class="dot"></span>${esc(s.l)}</span>${l.live ? '<span class="pill live"><span class="dot"></span>Live</span>' : ''}<span class="h-lsp">${esc(l.lspA || l.lsp)}</span></div>
      <div class="h-lbl">Next launch</div>
      <div class="h-rocket">${esc(l.rocket)}</div>
      <div class="h-mis">${esc(l.mission)}</div>
      ${precise ? cdUnits(l) : coarse}
      <div class="h-foot"><span class="loc">${ICON.pin}<em>${esc(shortLoc(l.loc) || l.pad || 'Pad TBA')}</em></span><span class="when">${esc(precise ? netLabel(l) : '')}</span></div>
      <div class="h-acts">
        <button class="hb${watch.has(l.id) ? ' on' : ''}" data-act="watch" data-watch="${esc(l.id)}" data-lbl="1">${ICON.star}<i>${watch.has(l.id) ? 'Watching' : 'Watch'}</i></button>
        <span class="hb ghost">Mission details${ICON.chev}</span>
      </div>
    </div>`
    drawStars()
    if (ctx.paused) heroEl.querySelector('svg.orb')?.pauseAnimations?.()
  }
  // Static starfield: drawn once per size, never animated (the twinkle is CSS, compositor-only).
  let starRO = null
  function drawStars() {
    const c = heroEl.querySelector('canvas.stars')
    if (!c) return
    const paint = () => {
      const w = c.clientWidth, h = c.clientHeight
      if (!w || !h) return
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr)
      const g = c.getContext('2d')
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      let seed = 7
      const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
      const n = Math.round((w * h) / 520)
      for (let i = 0; i < n; i++) {
        const x = rnd() * w, y = rnd() * h, r = rnd() < 0.08 ? 1.25 : rnd() * 0.75 + 0.25
        const a = (x > w * 0.5 || y < h * 0.12 ? 0.3 : 0.14) + rnd() * 0.5
        g.fillStyle = rnd() < 0.2 ? `rgba(180,200,255,${a})` : rnd() < 0.1 ? `rgba(255,214,170,${a})` : `rgba(255,255,255,${a})`
        g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill()
      }
      for (let i = 0; i < 3; i++) {
        const x = w * (0.55 + rnd() * 0.42), y = h * (0.04 + rnd() * 0.32)
        const gr = g.createRadialGradient(x, y, 0, x, y, 5)
        gr.addColorStop(0, 'rgba(255,255,255,.95)'); gr.addColorStop(1, 'rgba(255,255,255,0)')
        g.fillStyle = gr; g.fillRect(x - 5, y - 5, 10, 10)
      }
    }
    paint()
    if (starRO) starRO.disconnect()
    if (typeof ResizeObserver === 'function') { starRO = new ResizeObserver(() => paint()); starRO.observe(c) }
  }
  cleanups.push(() => starRO && starRO.disconnect())

  function ticket(l, i, past) {
    const s = stOf(l), t = l.net, precise = PRECISE.has(l.prec)
    const day = precise || l.prec === 'Day' || /local/.test(l.prec)
    return `<div class="tk st-${s.k}${watch.has(l.id) ? ' w' : ''}" role="button" tabindex="0" data-open-l="${esc(l.id)}" data-l="${esc(l.id)}" style="--i:${i}">
      <div class="tk-top"><div class="tk-date">${day ? `<span>${esc(fMon.format(t).toUpperCase())}</span><b>${new Date(t).getDate()}</b>` : `<span>NET</span><b class="sm">${esc(netLabel(l))}</b>`}</div>
        <div class="tk-r"><span class="tk-time">${precise ? esc(fTimeS.format(t)) : day ? 'Time TBA' : ''}</span><span class="tk-star">${ICON.star}</span></div></div>
      <div class="tk-rk">${esc(l.rocket)}</div>
      <div class="tk-ms">${esc(l.mission)}</div>
      <div class="tk-ft"><span class="dot"></span><span class="tk-rel" ${past ? '' : `data-rel="${t}"`}>${past ? esc(s.s) : esc(rel(t))}</span><span class="tk-lsp">${esc(l.lspA || '')}</span></div>
    </div>`
  }
  function paintStrip() {
    const past = ui.lt === 'past'
    const rows = past ? data.past : data.up
    const err = past ? data.pastErr : data.upErr
    stripEl.classList.toggle('pastv', past)
    if (!rows) { stripEl.innerHTML = err ? (past ? errBox(err, 'retry-past', true) : `<div class="strip-empty">The launch manifest appears here once Launch Library answers.</div>`) : ticketSkeleton(); return }
    if (!rows.length) { stripEl.innerHTML = `<div class="strip-empty">Nothing on the manifest.</div>`; return }
    const hid = past ? null : heroL()?.id
    const list = past ? rows : rows.filter((l) => l.id !== hid)
    stripEl.innerHTML = (list.length ? list : rows).map((l, i) => ticket(l, i, past)).join('') + '<div class="tk-end"></div>'
    stripEl.scrollLeft = 0
  }
  function paintSeg() {
    const seg = $('lseg')
    seg.querySelectorAll('[data-lt]').forEach((b) => { b.classList.toggle('on', b.dataset.lt === ui.lt); b.setAttribute('aria-selected', b.dataset.lt === ui.lt) })
    seg.classList.toggle('r', ui.lt === 'past')
  }
  function paintChips() {
    $('chips').innerHTML = TOPICS.map((t) => `<button class="chip${t.id === ui.topic ? ' on' : ''}" data-topic="${t.id}">${esc(t.label)}</button>`).join('')
  }
  const thumb = (a, cls) => `<div class="${cls}${a.img ? '' : ' noimg'}" data-site="${esc((a.site || '?').slice(0, 1))}">${a.img ? `<img src="${esc(img(a.img))}" alt="" loading="lazy" decoding="async">` : ''}</div>`
  function row(a, i) {
    return `<div class="nr${ui.read.has(a.id) ? ' read' : ''}" role="button" tabindex="0" data-open-a="${esc(a.id)}" style="--i:${i % PAGE}">
      <div class="nr-m"><div class="kick"><b>${esc(a.site)}</b><span data-ago="${a.at}">${esc(ago(a.at))}</span>${a.launches.length ? `<span class="lt">${ICON.rocket}</span>` : ''}</div>
        <div class="nr-t">${esc(a.title)}</div></div>
      ${thumb(a, 'th')}
    </div>`
  }
  function lead(a) {
    return `<div class="lead${ui.read.has(a.id) ? ' read' : ''}" role="button" tabindex="0" data-open-a="${esc(a.id)}">
      ${thumb(a, 'lead-img')}
      <div class="pad"><div class="kick"><b>${esc(a.site)}</b><span data-ago="${a.at}">${esc(ago(a.at))}</span></div>
      <div class="lead-t">${esc(a.title)}</div>
      ${a.sum ? `<div class="lead-s">${esc(a.sum)}</div>` : ''}</div>
    </div>`
  }
  function paintNews() {
    const t = TOPICS.find((x) => x.id === ui.topic)
    $('ncount').textContent = data.news.length ? `${nf.format(data.newsCount)} ${t.id === 'all' ? 'stories' : 'on ' + t.label}` : ''
    if (!data.news.length) {
      newsEl.innerHTML = data.newsErr ? errBox(data.newsErr, 'retry-news') : data.newsBusy ? newsSkeleton() : `<div class="empty"><b>No headlines for ${esc(t.label)}</b><span>Try another topic.</span><button class="pill-btn" data-topic="all">Show all news</button></div>`
      return
    }
    newsEl.innerHTML = `${lead(data.news[0])}<div class="rows stag">${data.news.slice(1).map(row).join('')}</div>`
  }
  function appendNews(fresh, start) {
    const box = newsEl.querySelector('.rows')
    if (!box) return paintNews()
    box.insertAdjacentHTML('beforeend', fresh.map((a, i) => row(a, i + start)).join(''))
  }
  function paintMore() {
    if (!data.news.length) { moreEl.innerHTML = ''; return }
    if (data.newsBusy) moreEl.innerHTML = `<div class="more busy"><span class="spin"></span>Loading more headlines…</div>`
    else if (data.newsErr) moreEl.innerHTML = errBox(data.newsErr, 'more', true)
    else if (data.newsNext) moreEl.innerHTML = `<button class="more" data-act="more">More headlines</button>`
    else moreEl.innerHTML = `<div class="more end">You're all caught up.</div>`
  }

  // ───────────────────────── countdown tick ─────────────────────────
  let timer = null, lastMin = 0, refetchedAt = 0
  function tick() {
    const now = Date.now()
    app.querySelectorAll('[data-cd]').forEach((el) => {
      const l = findL(el.dataset.cd)
      if (!l) return
      let d = l.net - now
      const plus = d < 0
      d = Math.abs(d)
      const D = Math.floor(d / 864e5), H = Math.floor(d / 36e5) % 24, M = Math.floor(d / 6e4) % 60, S = Math.floor(d / 1e3) % 60
      const set = (u, v) => { const b = el.querySelector(`[data-u=${u}]`); if (b && b.textContent !== v) { b.textContent = v; if (u === 's' && !reduced) { b.classList.remove('tk1'); void b.offsetWidth; b.classList.add('tk1') } } }
      set('d', pad2(D)); set('h', pad2(H)); set('m', pad2(M)); set('s', pad2(S))
      const sign = el.querySelector('.cd-sign')
      if (sign) sign.textContent = plus ? 'T+' : 'T−'
      el.classList.toggle('plus', plus)
      el.classList.toggle('soon', !plus && d < 36e5)
    })
    if (now - lastMin > 30000) {
      lastMin = now
      app.querySelectorAll('[data-rel]').forEach((e) => { e.textContent = rel(+e.dataset.rel) })
      app.querySelectorAll('[data-ago]').forEach((e) => { e.textContent = ago(+e.dataset.ago) })
      paintSub()
    }
    // the hero launch went past T-0: ask for a status update once (cached, rate-limit safe)
    const h = heroL()
    if (h && now - h.net > 15 * 6e4 && now - refetchedAt > 30 * 6e4 && !data.upBusy) { refetchedAt = now; loadUpcoming(false) }
  }
  function startTimer() { stopTimer(); if (!ctx.paused) timer = setInterval(tick, 1000); tick() }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null } }
  cleanups.push(stopTimer)
  const findL = (id) => (data.up || []).find((l) => l.id === id) || (data.past || []).find((l) => l.id === id) || watch.get(id) || null
  const findA = (id) => data.news.find((a) => String(a.id) === String(id)) || saved.get(String(id)) || sheetArts.get(String(id)) || null

  const smil = (on) => app.querySelectorAll('svg.orb').forEach((v) => { try { on ? v.unpauseAnimations() : v.pauseAnimations() } catch {} })
  cleanups.push(ctx.onPause?.(() => { stopTimer(); app.classList.add('paused'); smil(false) }))
  cleanups.push(ctx.onResume?.(() => {
    app.classList.remove('paused'); smil(true); startTimer()
    if (Date.now() - data.upAt > 20 * 6e4) loadUpcoming(false)
    if (Date.now() - data.newsAt > 30 * 6e4) loadNews(true)
  }))

  // ───────────────────────── sheet ─────────────────────────
  const stack = []
  const sheetArts = new Map()
  const sheetKind = () => (layer.classList.contains('open') && stack.length ? stack[stack.length - 1].k : null)
  function openSheet(entry, push) {
    if (push && layer.classList.contains('open')) stack.push(entry)
    else { stack.length = 0; stack.push(entry) }
    renderSheet()
    shScroll.scrollTop = 0
    layer.classList.add('open'); layer.setAttribute('aria-hidden', 'false')
    sheet.style.transform = ''
  }
  function closeSheet() {
    layer.classList.remove('open'); layer.setAttribute('aria-hidden', 'true')
    sheet.style.transform = ''
    setTimeout(() => { if (!layer.classList.contains('open')) { stack.length = 0; shScroll.innerHTML = '' } }, 360)
  }
  function back() { if (stack.length > 1) { stack.pop(); renderSheet(); shScroll.scrollTop = 0 } else closeSheet() }
  function renderSheet() {
    const e = stack[stack.length - 1]
    if (!e) return
    $('shback').style.visibility = stack.length > 1 ? 'visible' : 'hidden'
    if (e.k === 'l') launchSheet(e.id)
    else if (e.k === 'a') articleSheet(e.id)
    else if (e.k === 'saved') savedSheet()
    tick()
  }
  function fact(k, v) { return v ? `<div class="fact${String(v).length > 22 ? ' wide' : ''}"><span>${esc(k)}</span><b>${esc(v)}</b></div>` : '' }
  function launchSheet(id) {
    const l = findL(id)
    if (!l) { shScroll.innerHTML = `<div class="empty"><b>Launch not found</b><span>It may have left the manifest.</span></div>`; return }
    const s = stOf(l), precise = PRECISE.has(l.prec), full = !!l.lsp && l.vids !== undefined
    $('shcap').textContent = l.lspA || 'Launch'
    const win = Number.isFinite(l.ws) && Number.isFinite(l.we) && l.we > l.ws ? `${fTimeS.format(l.ws)} – ${fTime.format(l.we)} (${span(l.we - l.ws)})` : ''
    shScroll.innerHTML = `<article class="ls">
      <div class="ls-img${l.imgL || l.img ? '' : ' noimg'}">${l.imgL || l.img ? `<img src="${esc(img(l.imgL || l.img))}" alt="" decoding="async">` : ''}<span class="pill st-${s.k}"><span class="dot"></span>${esc(s.l)}</span></div>
      <div class="ls-rk">${esc(l.rocket)}</div>
      <h2 class="ls-ms">${esc(l.mission)}</h2>
      <div class="ls-when">${esc(Number.isFinite(l.net) ? (precise ? `${fFull.format(l.net)} · ${fTime.format(l.net)}` : `NET ${netLabel(l)}`) : 'Date TBA')}</div>
      ${precise && l.sid !== 3 && l.sid !== 4 ? `<div class="ls-cd">${cdUnits(l)}${l.prec === 'Hour' ? '<div class="ls-note">T-0 is accurate to the hour</div>' : ''}</div>` : ''}
      <div class="ls-acts">
        ${l.sid === 3 || l.sid === 4 || l.net < Date.now() - 864e5 ? '' : `<button class="cta${watch.has(l.id) ? ' on' : ''}" data-act="watch" data-watch="${esc(l.id)}" data-lbl="1">${ICON.star}<i>${watch.has(l.id) ? 'Watching' : 'Watch'}</i></button>`}
        ${(l.vids || []).slice(0, 1).map((v) => `<a class="ghost" href="${esc(v.url)}" target="_blank" rel="noopener">${ICON.play}${l.live ? 'Watch live' : 'Webcast'}</a>`).join('')}
      </div>
      ${l.fail ? `<div class="ls-fail">${esc(l.fail)}</div>` : ''}
      ${l.weather ? `<div class="ls-note box">Weather: ${esc(l.weather)}</div>` : ''}
      <div class="facts">
        ${fact('Provider', l.lsp)}${fact('Rocket', l.rocket)}${fact('Pad', l.pad)}${fact('Site', l.loc)}
        ${fact('Orbit', l.orbit)}${fact('Mission type', l.mtype && l.mtype !== 'Unknown' ? l.mtype : '')}
        ${fact('Window', precise ? win : '')}${fact('Weather go', l.prob != null ? `${l.prob}%` : '')}
      </div>
      ${l.desc ? `<p class="ls-desc">${esc(l.desc)}</p>` : ''}
      ${(l.infos || []).length ? `<div class="links">${l.infos.map((v) => `<a href="${esc(v.url)}" target="_blank" rel="noopener">${esc(v.title || v.source || 'Mission page')}${ICON.out}</a>`).join('')}</div>` : ''}
      <div class="sh-h">Coverage</div>
      <div data-r="cov"><div class="nr sk-nr"><div class="nr-m"><div class="sk a"></div><div class="sk b"></div></div><div class="sk th"></div></div></div>
      ${l.credit ? `<div class="credit in">Image: ${esc(l.credit)}</div>` : ''}
      ${full ? '' : '<div class="credit in">Saved snapshot. Fresh details appear once the launch is back on the manifest.</div>'}
    </article>`
    loadCoverage(l.id)
  }
  const covCache = new Map()
  async function loadCoverage(id) {
    const box = () => (sheetKind() === 'l' && stack[stack.length - 1].id === id ? $('cov') : null)
    const paint = () => {
      const b = box(); if (!b) return
      const c = covCache.get(id)
      if (!c) return
      if (c.err) { b.innerHTML = errBox(c.err, 'retry-cov', true); return }
      if (!c.rows.length) { b.innerHTML = `<div class="cov-empty">No articles about this launch yet. They usually arrive around liftoff.</div>`; return }
      b.innerHTML = `<div class="rows">${c.rows.map(row).join('')}</div>`
    }
    if (covCache.has(id) && !covCache.get(id).err) return paint()
    try {
      const d = await get(`${SN}/articles/?limit=8&launch=${encodeURIComponent(id)}`, 600, 'sn')
      const rows = (d.results || []).map(normA)
      rows.forEach((a) => sheetArts.set(String(a.id), a))
      covCache.set(id, { rows })
    } catch (e) { covCache.set(id, { err: e.message || String(e) }) }
    if (alive) paint()
  }
  function articleSheet(id) {
    const a = findA(id)
    if (!a) { shScroll.innerHTML = `<div class="empty"><b>Article not found</b></div>`; return }
    $('shcap').textContent = a.site
    const mentioned = (a.launches || []).map(findL).filter(Boolean)
    const sid = String(a.id)
    shScroll.innerHTML = `<article class="as">
      ${a.img ? `<div class="as-img"><img src="${esc(img(a.img))}" alt="" decoding="async"></div>` : ''}
      <div class="kick"><b>${esc(a.site)}</b><span>${esc(Number.isFinite(a.at) ? `${fDay.format(a.at)} · ${fTimeS.format(a.at)}` : '')}</span></div>
      <h2 class="as-t">${esc(a.title)}</h2>
      ${a.authors && a.authors.length ? `<div class="as-by">By ${esc(a.authors.join(', '))}</div>` : ''}
      ${a.sum ? `<p class="as-s">${esc(a.sum)}</p>` : ''}
      ${mentioned.length ? `<div class="sh-h">Launches in this story</div><div class="mlist">${mentioned.map((l) => `<div class="ml" role="button" tabindex="0" data-open-l="${esc(l.id)}" data-push="1"><span class="dot st-${stOf(l).k}"></span><div><b>${esc(l.mission)}</b><span>${esc(l.rocket)} · ${esc(netLabel(l))}</span></div>${ICON.chev}</div>`).join('')}</div>` : (a.launches || []).length ? `<div class="as-note">${ICON.rocket}<span>Linked to ${a.launches.length} launch${a.launches.length === 1 ? '' : 'es'} in Launch Library</span></div>` : ''}
      <div class="as-acts">
        ${a.url ? `<a class="cta" href="${esc(a.url)}" target="_blank" rel="noopener"><i>Read full story</i>${ICON.out}</a>` : ''}
        <button class="ghost sq${saved.has(sid) ? ' on' : ''}" data-act="save" data-save="${esc(sid)}" data-lbl="1">${ICON.mark}<i>${saved.has(sid) ? 'Saved' : 'Save'}</i></button>
      </div>
    </article>`
    if (!ui.read.has(a.id)) {
      ui.read.add(a.id)
      if (ui.read.size > READ_CAP) ui.read = new Set([...ui.read].slice(-READ_CAP))
      save({ read: [...ui.read] })
      app.querySelectorAll(`[data-open-a="${CSS.escape(String(a.id))}"]`).forEach((e) => e.classList.add('read'))
    }
  }
  function savedSheet() {
    $('shcap').textContent = 'Saved'
    const now = Date.now()
    const ws = [...watch.values()].map((w) => findL(w.id) || w).sort((a, b) => {
      const fa = a.net >= now - 3 * 36e5, fb = b.net >= now - 3 * 36e5
      return fa !== fb ? (fa ? -1 : 1) : fa ? a.net - b.net : b.net - a.net
    })
    const as = [...saved.values()].sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
    if (!ws.length && !as.length) {
      shScroll.innerHTML = `<div class="empty big"><div class="em-ic">${ICON.star}</div><b>Nothing saved yet</b><span>Tap Watch on a launch to keep its countdown here, or save an article to read later.</span><button class="pill-btn" data-act="close">Browse launches</button></div>`
      return
    }
    shScroll.innerHTML = `<div class="sv">
      <h2 class="sv-t">Your mission log</h2>
      ${ws.length ? `<div class="sh-h">Watching<span>${ws.length}</span></div><div class="wl">${ws.map((l) => {
        const s = stOf(l), precise = PRECISE.has(l.prec), fut = l.net > now
        return `<div class="wrow st-${s.k}" role="button" tabindex="0" data-open-l="${esc(l.id)}" data-push="1">
          <div class="w-m"><div class="w-k"><span class="dot"></span>${esc(s.s)} · ${esc(l.lspA || l.lsp || '')}<em>${esc(netLabel(l))}</em></div><b>${esc(l.mission)}</b><span>${esc(l.rocket)}</span>
            ${fut && precise ? `<div class="mini" data-cd="${esc(l.id)}"><span class="cd-sign">T−</span><b data-u="d"></b><i>d</i><b data-u="h"></b><i>h</i><b data-u="m"></b><i>m</i><b data-u="s"></b><i>s</i></div>` : `<span class="w-rel">${esc(rel(l.net))}</span>`}</div>
          <button class="ib sm on" data-act="watch" data-watch="${esc(l.id)}" aria-label="Stop watching">${ICON.star}</button>
        </div>`
      }).join('')}</div>` : ''}
      ${as.length ? `<div class="sh-h">Articles<span>${as.length}</span></div><div class="rows">${as.map((a) => row({ ...a, authors: a.authors || [], launches: a.launches || [] }, 0)).join('')}</div>` : ''}
    </div>`
  }
  // swipe down to dismiss
  let drag = null
  const dStart = (y, fromTop) => { drag = { y0: y, dy: 0, fromTop, t: Date.now() } }
  const dMove = (e) => {
    if (!drag) return
    const y = e.touches[0].clientY, dy = y - drag.y0
    if (!drag.fromTop && shScroll.scrollTop > 0) { drag = null; return }
    if (dy <= 0) { drag.dy = 0; sheet.style.transform = ''; return }
    drag.dy = dy
    if (e.cancelable) e.preventDefault()
    sheet.classList.add('drag'); sheet.style.transform = `translateY(${dy}px)`
  }
  const dEnd = () => {
    if (!drag) return
    const { dy, t } = drag; drag = null
    sheet.classList.remove('drag')
    if (dy > 110 || (dy > 40 && dy / (Date.now() - t) > 0.6)) closeSheet(); else sheet.style.transform = ''
  }
  shTop.addEventListener('touchstart', (e) => dStart(e.touches[0].clientY, true), { passive: true })
  shScroll.addEventListener('touchstart', (e) => { if (shScroll.scrollTop <= 0) dStart(e.touches[0].clientY, false) }, { passive: true })
  sheet.addEventListener('touchmove', dMove, { passive: false })
  sheet.addEventListener('touchend', dEnd); sheet.addEventListener('touchcancel', dEnd)

  // ───────────────────────── toast ─────────────────────────
  let toastT = null, undoFn = null
  function toast(msg, undo) {
    const t = $('toast')
    $('tmsg').textContent = msg
    undoFn = undo || null
    $('tundo').style.display = undo ? '' : 'none'
    t.classList.add('on')
    clearTimeout(toastT)
    toastT = setTimeout(() => { t.classList.remove('on'); undoFn = null }, undo ? 4200 : 2400)
  }
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── events ─────────────────────────
  app.addEventListener('error', (e) => {
    const t = e.target
    if (t && t.tagName === 'IMG') { const p = t.parentElement; t.remove(); if (p) p.classList.add('noimg') }
  }, true)
  app.addEventListener('click', (e) => {
    const t = e.target
    const act = t.closest('[data-act]')
    if (act) {
      const a = act.dataset.act
      if (a === 'watch') { e.stopPropagation(); toggleWatch(findL(act.dataset.watch)); return }
      if (a === 'save') { toggleSave(findA(act.dataset.save)); return }
      if (a === 'close') { closeSheet(); return }
      if (a === 'back') { back(); return }
      if (a === 'undo') { const f = undoFn; undoFn = null; $('toast').classList.remove('on'); if (f) f(); return }
      if (a === 'saved') { openSheet({ k: 'saved' }); return }
      if (a === 'refresh') { refresh(); return }
      if (a === 'retry-up') { loadUpcoming(true); return }
      if (a === 'retry-past') { loadPast(true); return }
      if (a === 'retry-news') { loadNews(true, true); return }
      if (a === 'more') { data.newsErr = null; loadNews(false); return }
      if (a === 'retry-cov') { const e2 = stack[stack.length - 1]; if (e2) { covCache.delete(e2.id); $('cov').innerHTML = '<div class="more busy"><span class="spin"></span>Retrying…</div>'; loadCoverage(e2.id) } return }
    }
    const lt = t.closest('[data-lt]')
    if (lt) { setLt(lt.dataset.lt); return }
    const tp = t.closest('[data-topic]')
    if (tp) { setTopic(tp.dataset.topic, tp); return }
    const ol = t.closest('[data-open-l]')
    if (ol) { openSheet({ k: 'l', id: ol.dataset.openL }, !!ol.dataset.push || ol.closest('.sheet') != null); return }
    const oa = t.closest('[data-open-a]')
    if (oa) { openSheet({ k: 'a', id: oa.dataset.openA }, oa.closest('.sheet') != null); return }
  })
  app.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && layer.classList.contains('open')) { closeSheet(); return }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[role=button]')) { e.preventDefault(); e.target.click() }
  })
  function setLt(v) {
    if (v === ui.lt) return
    ui.lt = v; save({ lt: v }); paintSeg()
    if (v === 'past' && !data.past && !data.pastBusy) { stripEl.innerHTML = ticketSkeleton(); loadPast(false) } else paintStrip()
  }
  function setTopic(id, el) {
    if (!TOPICS.some((t) => t.id === id)) return
    if (id === ui.topic && data.news.length) return
    ui.topic = id; save({ topic: id }); paintChips()
    const c = $('chips').querySelector(`[data-topic="${id}"]`)
    if (c) { const box = $('chips'); box.scrollTo?.({ left: c.offsetLeft - box.clientWidth / 2 + c.offsetWidth / 2, behavior: reduced ? 'auto' : 'smooth' }) }
    const h = app.querySelector('.news-h')
    if (h && h.offsetTop < scroller.scrollTop) scroller.scrollTo({ top: h.offsetTop - 8, behavior: reduced ? 'auto' : 'smooth' })
    loadNews(true)
  }
  let refreshing = false
  async function refresh() {
    if (refreshing) return
    refreshing = true
    const b = app.querySelector('[data-act=refresh]')
    b.classList.add('spin-on')
    await Promise.all([loadUpcoming(true), loadNews(true, true), ui.lt === 'past' ? loadPast(true) : null].filter(Boolean)).catch(() => {})
    b.classList.remove('spin-on')
    refreshing = false
  }
  // auto "more" when the end of the list scrolls into view
  if (typeof IntersectionObserver === 'function') {
    const io = new IntersectionObserver((en) => { if (en.some((x) => x.isIntersecting) && data.newsNext && !data.newsBusy && !data.newsErr && data.news.length && data.news.length < 120) loadNews(false) }, { root: scroller, rootMargin: '0px 0px 320px 0px' })
    io.observe(moreEl)
    cleanups.push(() => io.disconnect())
  }

  // ───────────────────────── boot ─────────────────────────
  paintSeg(); paintChips()
  if (ctx.paused) app.classList.add('paused')
  startTimer()
  await Promise.all([
    loadStore(),
    loadUpcoming(false),
    loadNews(true),
    ui.lt === 'past' ? loadPast(false) : null
  ].filter(Boolean)).catch(() => {})

  // ───────────────────────── styles ─────────────────────────
  function css() {
    return `
#root.spx{overflow:hidden!important;padding:0!important;padding-bottom:0!important;background:var(--bg,transparent)}
#spx-app{--f:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;--d:"SF Pro Display",-apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;--logo-ink:#2a1d8f;
  position:relative;height:100%;min-height:0!important;display:flex;flex-direction:column;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font:15px/1.4 var(--f);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;max-width:none!important;font-variant-numeric:tabular-nums}
#spx-app *{box-sizing:border-box}
#spx-app button{font-family:inherit;color:inherit;border:0;background:none;padding:0;margin:0;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;cursor:pointer;-webkit-user-select:none;user-select:none;text-align:inherit}
#spx-app [role=button]{min-width:0!important;min-height:0!important;cursor:pointer;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;outline:none}
#spx-app svg{max-height:none!important;max-width:none!important;flex-shrink:0}
#spx-app canvas{max-height:none!important;max-width:none!important}
#spx-app a{color:inherit;text-decoration:none}
#spx-app h2,#spx-app h3,#spx-app p{margin:0;overflow-wrap:break-word}
#spx-app.paused *{animation-play-state:paused!important}
#spx-app .scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
/* header */
#spx-app .hd{display:flex;align-items:center;gap:10px;height:48px;margin-bottom:10px}
#spx-app .logo{width:40px;height:40px;border-radius:13px;display:flex;align-items:center;justify-content:center;color:#fff;flex-shrink:0;background:radial-gradient(90% 90% at 30% 20%,#8f7bff,#4b2fe0 60%,#24138a);box-shadow:0 6px 18px rgba(75,47,224,.35)}
#spx-app .logo svg{transform:rotate(38deg)}
#spx-app .hd-t{flex:1;min-width:0}
#spx-app .hd-title{font:780 22px/1.05 var(--d);letter-spacing:-.03em}
#spx-app .hd-sub{font-size:12.5px;color:var(--mu);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#spx-app .ib{position:relative;width:44px;height:44px;min-width:44px!important;min-height:44px!important;border-radius:14px;display:flex;align-items:center;justify-content:center;color:var(--tx);transition:transform .15s,background .2s}
#spx-app .ib:active{transform:scale(.9);background:var(--sf2)}
#spx-app .ib.sm{width:40px;height:40px;min-width:40px!important;min-height:40px!important;border-radius:12px}
#spx-app .ib.on{color:var(--tbc)}
#spx-app .ib.on path{fill:currentColor}
#spx-app .ib.spin-on svg{animation:spxspin .8s linear infinite}
#spx-app .badge{position:absolute;top:4px;right:2px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--ac);color:var(--ac-ink);font-size:10.5px;font-weight:800;line-height:18px;text-align:center;transform:scale(0);transition:transform .25s cubic-bezier(.3,1.6,.5,1)}
#spx-app .badge.on{transform:scale(1)}
#spx-app .badge.bump{animation:spxbump .42s}
/* hero */
#spx-app .hero{position:relative;overflow:hidden;border-radius:26px;padding:16px 18px 14px;color:#f2f0ff;isolation:isolate;
  background:radial-gradient(130% 80% at 85% -10%,#3a2a9e 0%,transparent 55%),radial-gradient(90% 70% at -10% 110%,#16306e 0%,transparent 60%),linear-gradient(170deg,#0f0b2e,#070616 70%);
  box-shadow:0 14px 34px rgba(30,20,110,.28);transition:transform .16s;animation:spxin .5s cubic-bezier(.2,.8,.3,1) both}
#spx-app.dark .hero{box-shadow:0 0 0 1px rgba(160,150,255,.14)}
#spx-app .hero[role=button]:active{transform:scale(.982)}
#spx-app .stars{position:absolute;inset:0;width:100%;height:100%;z-index:-2;opacity:.9}
#spx-app .neb{position:absolute;z-index:-1;right:-30%;top:-40%;width:90%;height:110%;border-radius:50%;background:radial-gradient(closest-side,rgba(157,110,255,.38),rgba(90,63,240,.12) 60%,transparent);filter:blur(6px);pointer-events:none}
#spx-app .orb{position:absolute;right:-12px;top:22px;width:132px;height:132px;z-index:-1;opacity:.95;pointer-events:none}
#spx-app .h-k{display:flex;align-items:center;gap:6px;flex-wrap:wrap;position:relative}
#spx-app .pill{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 10px 0 8px;border-radius:999px;font-size:12px;font-weight:700;white-space:nowrap;background:rgba(255,255,255,.1);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px)}
#spx-app .pill .dot,#spx-app .dot{width:7px;height:7px;border-radius:50%;background:var(--c,#aaa);flex-shrink:0}
#spx-app .st-go{--c:#3ddc97}#spx-app .st-tbc{--c:#ffc35a}#spx-app .st-tbd{--c:#a6abc4}#spx-app .st-hold{--c:#ff7a7a}#spx-app .st-fly{--c:#5fd4ff}#spx-app .st-ok{--c:#3ddc97}#spx-app .st-fail{--c:#ff6b6b}#spx-app .st-warn{--c:#ffc35a}
#spx-app .hero .pill.st-go .dot,#spx-app .pill.live .dot{box-shadow:0 0 0 0 var(--c);animation:spxping 1.8s ease-out infinite}
#spx-app .pill.live{--c:#ff5a6e;color:#ffd3d9}
#spx-app .h-lsp{margin-left:auto;font-size:12px;font-weight:700;letter-spacing:.04em;opacity:.7;white-space:nowrap;max-width:40%;overflow:hidden;text-overflow:ellipsis}
#spx-app .h-lbl{margin-top:16px;font-size:11px;font-weight:750;letter-spacing:.16em;text-transform:uppercase;color:#b7aaff}
#spx-app .h-rocket{font:800 25px/1.08 var(--d);letter-spacing:-.03em;margin-top:4px;max-width:78%;overflow-wrap:break-word}
#spx-app .h-mis{font-size:15px;color:rgba(242,240,255,.72);margin-top:4px;max-width:80%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#spx-app .cd{display:flex;align-items:flex-start;gap:2px;margin:18px 0 4px;position:relative}
#spx-app .cd .cd-sign{font:700 15px/1 var(--d);color:#b7aaff;margin:13px 6px 0 0;width:22px}
#spx-app .cd .u{display:flex;flex-direction:column;align-items:center;min-width:0;flex:1}
#spx-app .cd .u b{display:block;width:100%;text-align:center;font:760 38px/1 var(--d);letter-spacing:-.02em;font-variant-numeric:tabular-nums;padding:8px 0 7px;border-radius:14px;background:linear-gradient(180deg,rgba(255,255,255,.12),rgba(255,255,255,.04));box-shadow:inset 0 0 0 1px rgba(255,255,255,.09);text-shadow:0 0 18px rgba(170,150,255,.45)}
#spx-app .cd .u b.tk1{animation:spxtick .45s cubic-bezier(.2,.8,.3,1)}
#spx-app .cd .u span{font-size:10px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:rgba(242,240,255,.5);margin-top:6px}
#spx-app .cd>i{font:700 26px/1 var(--d);color:rgba(242,240,255,.3);font-style:normal;padding:12px 1px 0}
#spx-app .cd.soon .u b{color:#ffd28a;text-shadow:0 0 20px rgba(255,170,80,.55)}
#spx-app .cd.plus .u b{color:#7ff0c0}
#spx-app .net{display:flex;flex-direction:column;margin:18px 0 6px;padding:12px 14px;border-radius:16px;background:rgba(255,255,255,.07);box-shadow:inset 0 0 0 1px rgba(255,255,255,.08)}
#spx-app .net span{font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#b7aaff}
#spx-app .net b{font:780 26px/1.1 var(--d);letter-spacing:-.02em;margin-top:4px}
#spx-app .net em{font-style:normal;font-size:13px;color:rgba(242,240,255,.6);margin-top:3px}
#spx-app .h-foot{display:flex;justify-content:space-between;gap:10px;margin-top:10px;font-size:13px;color:rgba(242,240,255,.75);white-space:nowrap}
#spx-app .h-foot>span{overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:4px;min-width:0}
#spx-app .h-foot .when{flex-shrink:0}
#spx-app .h-foot em{font-style:normal;overflow:hidden;text-overflow:ellipsis;min-width:0}
#spx-app .h-acts{display:flex;gap:8px;margin-top:14px;padding-top:12px;border-top:1px solid rgba(255,255,255,.1)}
#spx-app .hb{display:inline-flex;align-items:center;gap:6px;height:40px!important;min-height:40px!important;padding:0 14px 0 12px;border-radius:13px;font-size:14px!important;font-weight:700;background:rgba(255,255,255,.12);color:#fff;white-space:nowrap;transition:transform .15s,background .2s}
#spx-app .hb i{font-style:normal}
#spx-app .hb:active{transform:scale(.94)}
#spx-app .hb.on{background:#ffc35a;color:#2a1a00}
#spx-app .hb.on path{fill:currentColor}
#spx-app .hb.ghost{margin-left:auto;background:none;padding-right:2px;color:rgba(242,240,255,.8)}
#spx-app .pop{animation:spxpop .45s cubic-bezier(.3,1.6,.5,1)}
#spx-app .h-empty{padding:30px 6px;text-align:center;color:rgba(242,240,255,.75)}
#spx-app .hero-err{min-height:220px;display:flex;align-items:center}
#spx-app .hero-err .err{background:rgba(255,255,255,.08);color:#f2f0ff;box-shadow:none;width:100%;flex-wrap:wrap;align-items:flex-start}
#spx-app .hero-err .pill-btn{flex:1 0 100%;height:44px!important;min-height:44px!important;text-align:center}
#spx-app .hero-err .err-t span{color:rgba(242,240,255,.7)}
#spx-app .sk-hero{min-height:300px}
#spx-app .sk-hero .sk-l{height:14px;border-radius:7px;margin-top:12px;background:linear-gradient(90deg,rgba(255,255,255,.07),rgba(255,255,255,.16),rgba(255,255,255,.07));background-size:200% 100%;animation:spxsh 1.3s linear infinite}
#spx-app .sk-hero .sk-l.big{height:26px;margin-top:22px}
#spx-app .cd-sk{display:flex;gap:10px;margin:22px 0 14px}
#spx-app .cd-sk i{flex:1;height:58px;border-radius:14px;background:rgba(255,255,255,.08)}
/* section heads */
#spx-app .sec-h{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:24px 2px 10px}
#spx-app .sec-h h3{font:780 20px/1.1 var(--d);letter-spacing:-.025em}
#spx-app .sec-c{font-size:12.5px;color:var(--mu);white-space:nowrap}
#spx-app .seg{position:relative;display:flex;padding:3px;border-radius:12px;background:var(--sf2);border:var(--border)}
#spx-app .seg button{position:relative;z-index:1;width:88px;height:32px!important;min-height:32px!important;border-radius:9px;font-size:13.5px!important;font-weight:700;color:var(--mu);text-align:center;white-space:nowrap;transition:color .2s}
#spx-app .seg button.on{color:var(--tx)}
#spx-app .seg-i{position:absolute;top:3px;left:3px;width:88px;height:32px;border-radius:9px;background:var(--sf);box-shadow:0 1px 2px rgba(0,0,0,.08),0 3px 10px rgba(20,24,70,.08);transition:transform .3s cubic-bezier(.3,.9,.3,1)}
#spx-app.dark .seg-i{background:color-mix(in srgb,var(--tx) 14%,transparent);box-shadow:none}
#spx-app .seg.r .seg-i{transform:translateX(88px)}
/* ticket strip */
#spx-app .strip{display:flex;gap:10px;overflow-x:auto;overflow-y:hidden;margin:0 -16px!important;padding:2px 16px 8px;max-width:none!important;width:auto!important;scroll-snap-type:x mandatory;scroll-padding:0 16px;-webkit-overflow-scrolling:touch;scrollbar-width:none;touch-action:pan-x pan-y;overscroll-behavior-x:contain}
#spx-app .strip::-webkit-scrollbar{display:none}
#spx-app .tk-end{flex:0 0 6px}
#spx-app .tk{position:relative;flex:0 0 172px;width:172px;max-width:none!important;min-height:158px!important;padding:12px 13px 11px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);scroll-snap-align:start;display:flex;flex-direction:column;overflow:hidden;transition:transform .15s;animation:spxin .45s cubic-bezier(.2,.8,.3,1) both;animation-delay:calc(var(--i,0) * 40ms)}
#spx-app .tk::before{content:"";position:absolute;left:0;top:0;right:0;height:3px;background:var(--c);opacity:.85}
#spx-app .tk:active{transform:scale(.96)}
#spx-app .tk-top{display:flex;justify-content:space-between;align-items:flex-start;gap:6px}
#spx-app .tk-date{display:flex;flex-direction:column;line-height:1;min-width:0}
#spx-app .tk-date span{font-size:11px;font-weight:800;letter-spacing:.1em;color:var(--ac)}
#spx-app .tk-date b{font:800 28px/1 var(--d);letter-spacing:-.03em;margin-top:3px}
#spx-app .tk-date b.sm{font-size:16px;margin-top:5px;white-space:nowrap}
#spx-app .tk-r{display:flex;flex-direction:column;align-items:flex-end;gap:4px}
#spx-app .tk-time{font-size:12px;font-weight:650;color:var(--mu);white-space:nowrap}
#spx-app .tk-star{color:var(--tbc);opacity:0;transform:scale(.4);transition:opacity .2s,transform .3s cubic-bezier(.3,1.6,.5,1)}
#spx-app .tk-star svg{width:16px;height:16px}
#spx-app .tk-star path{fill:currentColor}
#spx-app .tk.w .tk-star{opacity:1;transform:none}
#spx-app .tk-rk{font-size:14.5px;font-weight:760;letter-spacing:-.01em;margin-top:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#spx-app .tk-ms{font-size:13px;color:var(--mu);line-height:1.3;margin-top:2px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#spx-app .tk-ft{display:flex;align-items:center;gap:6px;margin-top:auto;padding-top:9px;font-size:12px;font-weight:700;white-space:nowrap}
#spx-app .tk-rel{color:var(--tx);overflow:hidden;text-overflow:ellipsis}
#spx-app .tk-lsp{margin-left:auto;color:var(--mu2);font-weight:700;letter-spacing:.03em;max-width:62px;overflow:hidden;text-overflow:ellipsis}
#spx-app .st-go .tk-rel{color:var(--go)}#spx-app .pastv .st-ok .tk-rel{color:var(--go)}#spx-app .pastv .st-fail .tk-rel{color:var(--hold)}
#spx-app .sk-tk .sk{border-radius:7px;background:var(--sk);animation:spxpulse 1.2s ease-in-out infinite alternate}
#spx-app .sk-tk .a{width:44px;height:30px}#spx-app .sk-tk .b{width:80%;height:14px;margin-top:16px}#spx-app .sk-tk .c{width:60%;height:12px;margin-top:8px}#spx-app .sk-tk .d{width:50%;height:12px;margin-top:auto}
#spx-app .sk-tk::before{display:none}
#spx-app .strip-empty{padding:20px 4px;color:var(--mu)}
#spx-app .strip>.err{flex:1;margin:0;max-width:none!important}
/* chips */
#spx-app .chips{display:flex;gap:8px;overflow-x:auto;margin:0 -16px 12px!important;padding:0 16px 2px;max-width:none!important;width:auto!important;scrollbar-width:none;touch-action:pan-x pan-y}
#spx-app .chips::-webkit-scrollbar{display:none}
#spx-app .chip{flex:0 0 auto;height:36px!important;min-height:36px!important;padding:0 15px;border-radius:999px;font-size:14px!important;font-weight:650;white-space:nowrap;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--tx);transition:transform .14s,background .2s,color .2s}
#spx-app .chip:active{transform:scale(.94)}
#spx-app .chip.on{background:var(--ac);color:var(--ac-ink);box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 32%,transparent)}
/* news */
#spx-app .kick{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--mu);white-space:nowrap;min-width:0}
#spx-app .kick b{color:var(--ac);font-weight:750;overflow:hidden;text-overflow:ellipsis}
#spx-app .kick .lt{color:var(--mu2);display:flex}
#spx-app .kick .lt svg{width:14px;height:14px;transform:rotate(38deg)}
#spx-app .kick .lt circle{fill:var(--sf)}
#spx-app .lead{display:block;border-radius:22px;overflow:hidden;background:var(--sf);border:var(--border);box-shadow:var(--shadow);margin-bottom:10px;transition:transform .15s;animation:spxin .45s cubic-bezier(.2,.8,.3,1) both}
#spx-app .lead:active{transform:scale(.98)}
#spx-app .lead-img{position:relative;aspect-ratio:16/9;background:var(--sk);overflow:hidden}
#spx-app .lead-img img,#spx-app .th img,#spx-app .ls-img img,#spx-app .as-img img{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;object-fit:cover;display:block}
#spx-app .noimg{background:linear-gradient(140deg,#2b1e8c,#0d0b2a)!important}
#spx-app .noimg::after{content:attr(data-site);position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:rgba(255,255,255,.55);font:800 26px/1 var(--d)}
#spx-app .lead .pad{padding:12px 15px 15px}
#spx-app .lead-t{font:760 19px/1.25 var(--d);letter-spacing:-.02em;margin-top:6px;overflow-wrap:break-word}
#spx-app .lead-s{font-size:14px;line-height:1.42;color:var(--mu);margin-top:6px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:break-word}
#spx-app .rows{display:flex;flex-direction:column;gap:8px}
#spx-app .nr{display:flex;gap:12px;align-items:stretch;padding:12px 12px 12px 15px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);transition:transform .15s,opacity .3s}
#spx-app .nr:active{transform:scale(.975)}
#spx-app .stag>.nr{animation:spxin .42s cubic-bezier(.2,.8,.3,1) both;animation-delay:calc(var(--i,0) * 30ms)}
#spx-app .nr-m{flex:1;min-width:0;display:flex;flex-direction:column}
#spx-app .nr-t{font-size:15px;font-weight:680;line-height:1.3;letter-spacing:-.01em;margin-top:4px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:break-word}
#spx-app .th{position:relative;flex:0 0 78px;width:78px;height:78px;border-radius:14px;overflow:hidden;background:var(--sk);align-self:center}
#spx-app .th.noimg::after{font-size:22px}
#spx-app .read .nr-t,#spx-app .read .lead-t{color:var(--mu)}
#spx-app .read .th img,#spx-app .read .lead-img img{opacity:.7}
#spx-app .sk-lead .sk,#spx-app .sk-nr .sk{border-radius:7px;background:var(--sk);animation:spxpulse 1.2s ease-in-out infinite alternate}
#spx-app .sk-lead .img{aspect-ratio:16/9;border-radius:0}
#spx-app .sk-lead .a,#spx-app .sk-nr .a{width:30%;height:11px}
#spx-app .sk-lead .b,#spx-app .sk-nr .b{width:92%;height:15px;margin-top:10px}
#spx-app .sk-lead .c,#spx-app .sk-nr .c{width:66%;height:15px;margin-top:8px}
#spx-app .sk-nr{margin-bottom:8px}
#spx-app .sk-nr .th{animation:spxpulse 1.2s ease-in-out infinite alternate}
#spx-app .more{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:50px!important;min-height:50px!important;margin-top:10px;border-radius:16px;font-size:15px!important;font-weight:700;color:var(--ac);background:var(--ac-soft);text-align:center}
#spx-app .more:active{transform:scale(.97)}
#spx-app .more.busy,#spx-app .more.end{background:none;color:var(--mu);font-weight:600}
#spx-app .spin{width:16px;height:16px;border-radius:50%;border:2px solid var(--hair);border-top-color:var(--ac);animation:spxspin .8s linear infinite}
#spx-app .credit{font-size:11.5px;color:var(--mu2);text-align:center;margin:22px 10px 4px;line-height:1.45}
#spx-app .credit.in{margin:16px 0 0;text-align:left}
/* error / empty */
#spx-app .err{display:flex;align-items:center;gap:12px;padding:14px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);margin:4px 0}
#spx-app .err.sm{padding:12px}
#spx-app .err-ic{width:34px;height:34px;flex-shrink:0;border-radius:11px;display:flex;align-items:center;justify-content:center;font-weight:900;color:#fff;background:var(--hold)}
#spx-app .err-t{flex:1;min-width:0;display:flex;flex-direction:column;font-size:13px;line-height:1.35}
#spx-app .err-t b{font-size:14.5px}
#spx-app .err-t span{color:var(--mu);overflow-wrap:break-word}
#spx-app .pill-btn{flex-shrink:0;height:40px!important;min-height:40px!important;padding:0 16px;border-radius:12px;background:var(--ac);color:var(--ac-ink);font-size:14px!important;font-weight:750;white-space:nowrap}
#spx-app .pill-btn:active{transform:scale(.95)}
#spx-app .empty{display:flex;flex-direction:column;align-items:center;text-align:center;gap:6px;padding:28px 16px;color:var(--mu);font-size:14px}
#spx-app .empty b{color:var(--tx);font-size:16px}
#spx-app .empty .pill-btn{margin-top:10px}
#spx-app .empty.big{padding:40px 22px 30px}
#spx-app .em-ic{width:64px;height:64px;border-radius:22px;display:flex;align-items:center;justify-content:center;color:var(--tbc);background:color-mix(in srgb,var(--tbc) 15%,transparent);margin-bottom:8px}
#spx-app .em-ic svg{width:30px;height:30px}
/* sheet */
#spx-app .layer{position:absolute;inset:0;z-index:30;pointer-events:none;max-width:none!important}
#spx-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#spx-app .layer.open{pointer-events:auto}
#spx-app .layer.open .scrim{opacity:1}
#spx-app .sheet[role=dialog]{position:absolute;left:0;right:0;bottom:0;max-width:none!important;width:100%!important;height:92%;max-height:92%!important;overflow:hidden!important;display:flex;flex-direction:column;border-radius:26px 26px 0 0;background:var(--sheet);box-shadow:0 -10px 40px rgba(0,0,0,.25);transform:translateY(104%);transition:transform .38s cubic-bezier(.2,.9,.25,1)}
#spx-app.dark .sheet[role=dialog]{box-shadow:0 0 0 1px var(--hair)}
#spx-app .layer.open .sheet[role=dialog]{transform:translateY(0)}
#spx-app .sheet.drag{transition:none!important}
#spx-app .sh-top{flex-shrink:0;padding:6px 10px 2px;touch-action:none}
#spx-app .grab{width:40px;height:5px;border-radius:3px;background:var(--hair);margin:2px auto 4px}
#spx-app .sh-bar{display:flex;align-items:center;gap:6px}
#spx-app .sh-cap{flex:1;text-align:center;font-size:14px;font-weight:700;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#spx-app .sh-scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:4px 18px max(28px,env(safe-area-inset-bottom))}
#spx-app .sh-h{display:flex;align-items:center;gap:8px;font:760 17px/1.2 var(--d);letter-spacing:-.02em;margin:24px 0 10px}
#spx-app .sh-h span{font:700 12px/1 var(--f);color:var(--mu);background:var(--sf2);padding:4px 8px;border-radius:8px}
#spx-app .ls-img,#spx-app .as-img{position:relative;height:200px;border-radius:20px;overflow:hidden;background:var(--sk);margin-bottom:14px}
#spx-app .ls-img .pill{position:absolute;left:12px;bottom:12px;color:#fff;background:rgba(10,8,30,.55)}
#spx-app .ls-rk{font-size:13px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;color:var(--ac)}
#spx-app .ls-ms,#spx-app .as-t{font:800 24px/1.18 var(--d);letter-spacing:-.025em;margin-top:4px}
#spx-app .as-t{font-size:22px;margin-top:8px}
#spx-app .ls-when{font-size:14px;color:var(--mu);margin-top:6px}
#spx-app .ls-cd{margin-top:14px;padding:4px 14px 12px;border-radius:20px;color:#f2f0ff;background:radial-gradient(120% 120% at 100% 0%,#33248f,transparent 60%),linear-gradient(170deg,#100c30,#08071a)}
#spx-app .ls-cd .cd{margin-top:10px}
#spx-app .ls-cd .cd .u b{font-size:32px}
#spx-app .ls-note{font-size:12px;color:rgba(242,240,255,.55);margin-top:6px;text-align:center}
#spx-app .ls-note.box{color:var(--mu);text-align:left;margin-top:12px;padding:10px 12px;border-radius:14px;background:var(--sf2);font-size:13px}
#spx-app .ls-fail{margin-top:12px;padding:12px 14px;border-radius:14px;background:color-mix(in srgb,var(--hold) 12%,transparent);color:var(--hold);font-size:14px}
#spx-app .ls-acts,#spx-app .as-acts{display:flex;gap:10px;margin-top:14px}
#spx-app .cta{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:48px!important;min-height:48px!important;padding:0 20px;border-radius:15px;background:var(--ac);color:var(--ac-ink)!important;font-size:15.5px!important;font-weight:750;white-space:nowrap;transition:transform .15s,background .2s;flex:1}
#spx-app .cta i,#spx-app .ghost i{font-style:normal;overflow:hidden;text-overflow:ellipsis}
#spx-app .cta{min-width:0}
#spx-app .cta:active,#spx-app .ghost:active{transform:scale(.96)}
#spx-app .cta.on{background:#ffc35a;color:#2a1a00!important}
#spx-app .cta.on path{fill:currentColor}
#spx-app .ghost{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:48px!important;min-height:48px!important;padding:0 18px;border-radius:15px;background:var(--sf2);color:var(--tx);font-size:15px!important;font-weight:700;white-space:nowrap;flex:1}
#spx-app .ghost.sq{flex:0 0 auto}
#spx-app .ghost.on{color:var(--ac);background:var(--ac-soft)}
#spx-app .ghost.on path{fill:currentColor}
#spx-app .facts{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:16px}
#spx-app .fact.wide{grid-column:1/-1}
#spx-app .fact{padding:10px 12px;border-radius:14px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);min-width:0}
#spx-app .fact span{display:block;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--mu2)}
#spx-app .fact b{display:block;font-size:14px;font-weight:650;margin-top:3px;line-height:1.3;overflow-wrap:break-word}
#spx-app .ls-desc,#spx-app .as-s{font-size:15.5px;line-height:1.55;margin-top:16px;color:var(--tx)}
#spx-app .as-by{font-size:13.5px;color:var(--mu);margin-top:6px}
#spx-app .links{display:flex;flex-direction:column;gap:6px;margin-top:14px}
#spx-app .links a{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:44px;padding:0 14px;border-radius:14px;background:var(--sf2);font-size:14px;font-weight:650;color:var(--ac)}
#spx-app .cov-empty{padding:16px;border-radius:16px;background:var(--sf2);color:var(--mu);font-size:14px;text-align:center}
#spx-app .as-note{display:flex;align-items:center;gap:8px;margin-top:16px;font-size:13px;color:var(--mu)}
#spx-app .as-note svg{transform:rotate(38deg);color:var(--ac)}
#spx-app .as-note circle{fill:var(--sheet)}
#spx-app .mlist{display:flex;flex-direction:column;gap:8px}
#spx-app .ml{display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:16px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#spx-app .ml>div{flex:1;min-width:0;display:flex;flex-direction:column}
#spx-app .ml b{font-size:14.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#spx-app .ml span{font-size:12.5px;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#spx-app .ml>svg{color:var(--mu2)}
#spx-app .sv-t{font:800 26px/1.15 var(--d);letter-spacing:-.03em;margin-top:6px}
#spx-app .wl{display:flex;flex-direction:column;gap:8px}
#spx-app .wrow{display:flex;align-items:center;gap:10px;padding:12px 6px 12px 14px;border-radius:18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#spx-app .w-m{flex:1;min-width:0;display:flex;flex-direction:column}
#spx-app .w-k{display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:700;color:var(--mu);white-space:nowrap;min-width:0}
#spx-app .w-k em{font-style:normal;margin-left:auto;font-weight:600;overflow:hidden;text-overflow:ellipsis}
#spx-app .w-m b{font-size:15px;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#spx-app .w-m>span{font-size:12.5px;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#spx-app .w-cd{flex-shrink:0;text-align:right}
#spx-app .mini{display:flex;align-items:baseline;gap:1px;margin-top:8px;align-self:flex-start;padding:5px 10px;border-radius:10px;background:var(--ac-soft);font-size:15px;font-weight:780;color:var(--ac)}
#spx-app .mini .cd-sign{font-size:11px;margin-right:3px;color:var(--mu)}
#spx-app .mini i{font-style:normal;color:var(--mu2);font-weight:600;margin:0 1px}
#spx-app .mini.soon{color:var(--tbc)}
#spx-app .w-rel{font-size:13px;font-weight:700;color:var(--mu);margin-top:6px}
/* toast */
#spx-app .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:40;display:flex;align-items:center;gap:10px;min-height:48px;padding:6px 6px 6px 16px;border-radius:16px;background:color-mix(in srgb,var(--tx) 92%,var(--bg));color:var(--bg);font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transform:translateY(140%);opacity:0;transition:transform .35s cubic-bezier(.2,.9,.3,1.2),opacity .25s;pointer-events:none;max-width:none!important}
#spx-app .toast.on{transform:none;opacity:1;pointer-events:auto}
#spx-app .toast>span{flex:1;min-width:0}
#spx-app .tb{height:38px!important;min-height:38px!important;padding:0 14px;border-radius:11px;font-size:14px!important;font-weight:800;color:var(--ac);background:color-mix(in srgb,var(--bg) 12%,transparent)}
#spx-app.dark .tb{color:#5a3ff0}
@keyframes spxin{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes spxspin{to{transform:rotate(360deg)}}
@keyframes spxbump{40%{transform:scale(1.35)}}
@keyframes spxpop{0%{transform:scale(1)}40%{transform:scale(1.14)}100%{transform:scale(1)}}
@keyframes spxtick{from{transform:translateY(-4px);opacity:.55}to{transform:none;opacity:1}}
@keyframes spxorb{to{transform:rotate(360deg)}}
@keyframes spxping{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--c) 70%,transparent)}100%{box-shadow:0 0 0 8px transparent}}
@keyframes spxpulse{from{opacity:.55}to{opacity:1}}
@keyframes spxsh{to{background-position:-200% 0}}
@media (prefers-reduced-motion: reduce){#spx-app *{animation:none!important;transition:none!important}}
`
  }
}
