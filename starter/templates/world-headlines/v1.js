// nexow:mobile-ready
// World Headlines — a world news desk: pick a country and a topic, read what the press is running.
//
// DATA    GDELT DOC 2.0 API (keyless) through ctx.data.http only:
//           https://api.gdeltproject.org/api/v2/doc/doc?mode=artlist&format=json&query=…
//         GDELT allows one request every 5 s, so every call goes through one gate (5.2 s spacing),
//         a stale call is dropped before it leaves, 429s retry on their own with a countdown,
//         and results are cached in memory for 10 minutes per desk.
// STORAGE ctx.store  saved:<id>  -> { id, url, title, domain, country, lang, img, seen, savedAt }
//                    topic:<id>  -> { id, label, terms:[…], createdAt }   (topics the user follows)
//         ctx.state  { desk, topic, en, sort, view, snap } — UI prefs plus a small snapshot of the
//                    last desk (12 real headlines + stats, timestamped) so a relaunch paints at once.
// Links are plain <a href target=_blank>; the host intercepts them and opens the page.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('wh')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f && f() } catch {} }) })

  const API = 'https://api.gdeltproject.org/api/v2/doc/doc'
  const GAP = 5200
  const TTL = 10 * 60e3
  const AUTO = 15 * 60e3
  const nf = new Intl.NumberFormat('en-US')
  const tf = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
  const df = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' })

  // desks: id, name, GDELT sourcecountry, code, lat, lon
  const DESKS = [
    ['world', 'World', '', '', 18, 12], ['us', 'United States', 'unitedstates', 'US', 39, -98],
    ['gb', 'United Kingdom', 'unitedkingdom', 'GB', 54, -2], ['fr', 'France', 'france', 'FR', 46.6, 2.4],
    ['de', 'Germany', 'germany', 'DE', 51, 10], ['in', 'India', 'india', 'IN', 22, 79],
    ['jp', 'Japan', 'japan', 'JP', 36, 138], ['br', 'Brazil', 'brazil', 'BR', -10, -52],
    ['ng', 'Nigeria', 'nigeria', 'NG', 9, 8], ['au', 'Australia', 'australia', 'AU', -25, 134],
    ['ca', 'Canada', 'canada', 'CA', 56, -100], ['mx', 'Mexico', 'mexico', 'MX', 23, -102],
    ['za', 'South Africa', 'southafrica', 'ZA', -29, 24], ['ke', 'Kenya', 'kenya', 'KE', 0.2, 38],
    ['eg', 'Egypt', 'egypt', 'EG', 26.5, 30], ['il', 'Israel', 'israel', 'IL', 31.4, 35],
    ['tr', 'Turkey', 'turkey', 'TR', 39, 35], ['ua', 'Ukraine', 'ukraine', 'UA', 49, 32],
    ['ru', 'Russia', 'russia', 'RU', 58, 50], ['pl', 'Poland', 'poland', 'PL', 52, 19],
    ['it', 'Italy', 'italy', 'IT', 42.8, 12.5], ['es', 'Spain', 'spain', 'ES', 40, -4],
    ['nl', 'Netherlands', 'netherlands', 'NL', 52.2, 5.3], ['se', 'Sweden', 'sweden', 'SE', 62, 15],
    ['ie', 'Ireland', 'ireland', 'IE', 53, -8], ['cn', 'China', 'china', 'CN', 35, 104],
    ['kr', 'South Korea', 'southkorea', 'KR', 36, 128], ['ph', 'Philippines', 'philippines', 'PH', 12, 122],
    ['sg', 'Singapore', 'singapore', 'SG', 1.35, 103.8], ['id', 'Indonesia', 'indonesia', 'ID', -2, 118],
    ['pk', 'Pakistan', 'pakistan', 'PK', 30, 70], ['ae', 'UAE', 'unitedarabemirates', 'AE', 24, 54],
    ['ar', 'Argentina', 'argentina', 'AR', -34, -64], ['nz', 'New Zealand', 'newzealand', 'NZ', -41, 174]
  ].map(([id, name, q, code, lat, lon]) => ({ id, name, q, code, lat, lon }))
  const RAIL = ['world', 'us', 'gb', 'fr', 'de', 'in', 'jp', 'br', 'ng', 'au']
  const TOPICS = [
    ['top', 'Top', 'Top stories', '(theme:GENERAL_GOVERNMENT OR theme:ELECTION OR theme:ARMEDCONFLICT OR theme:ECON_STOCKMARKET)'],
    ['politics', 'Politics', 'Politics', '(theme:ELECTION OR theme:GENERAL_GOVERNMENT OR theme:LEGISLATION OR theme:DEMOCRACY)'],
    ['business', 'Business', 'Business', '(theme:ECON_STOCKMARKET OR theme:ECON_INFLATION OR theme:ECON_INTEREST_RATES OR theme:ECON_EARNINGSREPORT)'],
    ['tech', 'Tech', 'Technology', '("artificial intelligence" OR cybersecurity OR semiconductor OR smartphone OR startup)'],
    ['science', 'Science', 'Science', '(scientists OR researchers OR astronomers OR NASA OR "new study")'],
    ['climate', 'Climate', 'Climate', '(theme:ENV_CLIMATECHANGE OR "climate change" OR wildfire OR heatwave)'],
    ['health', 'Health', 'Health', '(theme:GENERAL_HEALTH OR theme:MEDICAL OR vaccine OR hospital)'],
    ['sports', 'Sports', 'Sports', '(football OR soccer OR tennis OR cricket OR basketball OR olympic)'],
    ['conflict', 'Conflict', 'Conflict', '(theme:ARMEDCONFLICT OR theme:MILITARY OR ceasefire OR airstrike)']
  ].map(([id, short, label, expr]) => ({ id, short, label, expr }))
  const SUGGEST = ['Elections', 'Space', 'Bitcoin', 'Wildfires', 'Football', 'Vaccines', 'Electric cars', 'Hurricane']
  const GAMES = /(^|\.)(ign\.com|gamerant\.com|thegamer\.com|screenrant\.com|pcgamer\.com|gamespot\.com|dexerto\.com|polygon\.com|kotaku\.com|gamesradar\.com|game8\.co|pockettactics\.com|eurogamer\.net)$/i
  const BLOCK = /(investegate|globenewswire|prnewswire|businesswire|accesswire|einpresswire|marketscreener|openpr|zawya\.com\/en\/press)/i
  // approximate centroids of common GDELT source countries (for the globe hotspots)
  const CENTROIDS = { 'United States': [39, -98], 'United Kingdom': [54, -2], Canada: [56, -100], France: [46.6, 2.4], Germany: [51, 10], India: [22, 79], Japan: [36, 138], Australia: [-25, 134], Brazil: [-10, -52], Nigeria: [9, 8], 'South Africa': [-29, 24], China: [35, 104], Israel: [31.4, 35], Ukraine: [49, 32], Mexico: [23, -102], Italy: [42.8, 12.5], Spain: [40, -4], 'South Korea': [36, 128], Philippines: [12, 122], Kenya: [0.2, 38], Turkey: [39, 35], Pakistan: [30, 70], Singapore: [1.35, 103.8], Ireland: [53, -8], 'New Zealand': [-41, 174], Russia: [58, 50], Argentina: [-34, -64], Egypt: [26.5, 30], Indonesia: [-2, 118], Malaysia: [4, 102], Thailand: [15, 101], Vietnam: [16, 107], Bangladesh: [24, 90], 'Sri Lanka': [7.8, 80.7], Nepal: [28.3, 84], 'United Arab Emirates': [24, 54], 'Saudi Arabia': [24, 45], Qatar: [25.3, 51.2], Iran: [32, 53], Iraq: [33, 44], Lebanon: [33.9, 35.9], Jordan: [31, 36], Poland: [52, 19], Netherlands: [52.2, 5.3], Belgium: [50.6, 4.6], Switzerland: [46.8, 8.2], Austria: [47.5, 14.5], Sweden: [62, 15], Norway: [61, 9], Denmark: [56, 10], Finland: [64, 26], Portugal: [39.5, -8], Greece: [39, 22], Romania: [46, 25], Hungary: [47, 19.5], 'Czech Republic': [49.8, 15.5], Ghana: [7.9, -1], Ethiopia: [9, 39.5], Uganda: [1.4, 32.3], Tanzania: [-6.4, 35], Zimbabwe: [-19, 29.8], Zambia: [-13.5, 27.8], Morocco: [31.8, -7], Algeria: [28, 2.6], Tunisia: [34, 9.5], Colombia: [4.6, -74], Chile: [-35.7, -71.5], Peru: [-9.2, -75], Venezuela: [7, -66], Jamaica: [18.1, -77.3], Taiwan: [23.7, 121], 'Hong Kong': [22.3, 114.2], Cyprus: [35, 33], Malta: [35.9, 14.4], Bahrain: [26, 50.5], Kuwait: [29.3, 47.5], Oman: [21, 57], Afghanistan: [33.9, 67.7], Myanmar: [21.9, 95.9], Cambodia: [12.6, 105], Kazakhstan: [48, 67], Georgia: [42.3, 43.4], Armenia: [40, 45], Serbia: [44, 21], Croatia: [45.1, 15.2], Bulgaria: [42.7, 25.5], Lithuania: [55.2, 23.9], Latvia: [56.9, 24.6], Estonia: [58.6, 25], Iceland: [65, -18], Cameroon: [7.4, 12.4], Senegal: [14.5, -14.5], Rwanda: [-1.9, 29.9], Namibia: [-22.9, 18.5], Botswana: [-22.3, 24.7], Mauritius: [-20.3, 57.6], Sudan: [12.9, 30.2], Somalia: [5.2, 46.2], Libya: [26.3, 17.2], Syria: [34.8, 39], Yemen: [15.6, 48.5], Ecuador: [-1.8, -78.2], Bolivia: [-16.3, -63.6], Uruguay: [-32.5, -55.8], 'Costa Rica': [9.7, -83.8], Panama: [8.5, -80.8], Cuba: [21.5, -77.8], 'Trinidad and Tobago': [10.5, -61.3], Fiji: [-17.7, 178] }
  const LANG = { English: 'EN', French: 'FR', German: 'DE', Spanish: 'ES', Portuguese: 'PT', Italian: 'IT', Japanese: 'JA', Chinese: 'ZH', Russian: 'RU', Arabic: 'AR', Turkish: 'TR', Dutch: 'NL', Polish: 'PL', Ukrainian: 'UK', Korean: 'KO', Hindi: 'HI', Indonesian: 'ID', Swedish: 'SV', Hebrew: 'HE' }

  // ───────────────────────── helpers ─────────────────────────
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return (h >>> 0).toString(36) }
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
  const img = (u) => { try { return u && /^https?:\/\//.test(u) ? ctx.image(u) : '' } catch { return '' } }
  const ago = (t) => {
    const s = Math.max(0, (Date.now() - t) / 1000)
    if (s < 60) return 'just now'
    if (s < 3600) return `${Math.floor(s / 60)} min ago`
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`
    return `${Math.floor(s / 86400)} d ago`
  }
  const agoShort = (t) => {
    const s = Math.max(0, (Date.now() - t) / 1000)
    if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`
    if (s < 86400) return `${Math.floor(s / 3600)}h`
    return `${Math.floor(s / 86400)}d`
  }
  const parseSeen = (s) => {
    const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(String(s || ''))
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : 0
  }
  // GDELT tokenizes titles ("Gov . Smith , 6 . 7 % - rare - earth") — put the punctuation back
  const cleanTitle = (t) => {
    let s = String(t || '').replace(/\s+/g, ' ').trim()
    s = s.replace(/\s+([,.;:!?%)\]»”])/g, '$1').replace(/([(\[«“])\s+/g, '$1')
    s = s.replace(/(\d)\. (\d)/g, '$1.$2').replace(/(\d), (\d{3})\b/g, '$1,$2')
    s = s.replace(/\b([A-Z])\. (?=[A-Z]\.)/g, '$1.').replace(/([$£€¥])\s+(\d)/g, '$1$2')
    s = s.replace(/([\p{L}\d]) - (?=[\p{L}\d])/gu, '$1-').replace(/ - /g, ' – ')
    s = s.replace(/\s+'\s*s\b/g, "'s")
    const parts = s.split(' | ')
    if (parts.length > 1 && parts[0].length >= 24) s = parts[0]
    return s.trim()
  }
  // "Headline – Winnipeg Free Press" on winnipegfreepress.com: drop the outlet's own name
  const dropOutlet = (t, domain) => {
    const m = /^(.{24,}?)\s[–-]\s([^–-]{3,40})$/.exec(t)
    if (!m) return t
    const tail = m[2].toLowerCase().replace(/[^a-z0-9]/g, '')
    const dom = String(domain || '').toLowerCase().replace(/[^a-z0-9]/g, '')
    return tail.length >= 3 && (dom.includes(tail) || dom.includes(tail.replace(/^the/, ''))) ? m[1] : t
  }
  const STOP = new Set('that this with from have after over into about their they will says said amid could would than more what when where which while been were your new news live update updates video watch'.split(' '))
  const toks = (t) => new Set(t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !STOP.has(w)))
  const sim = (a, b) => { let n = 0; for (const w of a) if (b.has(w)) n++; return n / Math.max(1, Math.min(a.size, b.size)) }

  const I = {
    globe: '<path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm-8.5 9h17M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.6-3.8-9S9.4 5.6 12 3z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>',
    bm: '<path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4-6.5 4v-16a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>',
    bmf: '<path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4-6.5 4v-16a1 1 0 0 1 1-1z" fill="currentColor" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>',
    ref: '<path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    back: '<path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
    x: '<path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
    ext: '<path d="M14 5h5v5M19 5l-8 8M18 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>',
    plus: '<path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
    grid: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>',
    tr: '<path d="M4 6h9M8.5 4v2c0 4-2 7-5 8.5M6 10c1 2.5 3 4 6 5M13 20l4-9 4 9M14.5 17h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'
  }
  const svg = (p, s = 20) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true">${p}</svg>`

  // ───────────────────────── state ─────────────────────────
  const st = ctx.state || {}
  const ui = {
    desk: DESKS.some((d) => d.id === st.desk) ? st.desk : 'world',
    topic: typeof st.topic === 'string' ? st.topic : 'top',
    en: st.en !== false,
    sort: st.sort === 'latest' ? 'latest' : 'top',
    view: 'desk'
  }
  const saved = new Map()   // id -> record
  const myTopics = new Map() // id -> { id, label, terms }
  const memo = new Map()    // query key -> { at, res }
  let current = null        // { key, at, items, clusters, stats, span, fromSnap }
  let token = 0, lastCall = 0, refreshing = false
  const persist = (p) => { try { ctx.setState(p) } catch {} }

  // ───────────────────────── shell (paint before any await) ─────────────────────────
  root.innerHTML = `<style>${css()}</style><div id="wh-app">
  <header class="hd">
    <div class="hd-row" data-r="hdrow">
      <div class="brand">
        <div class="mast">World <em>Headlines</em></div>
        <div class="live mono" data-r="live"><i class="dot"></i><span data-r="livetx">Connecting to the wire…</span></div>
      </div>
      <button class="ib" data-act="saved" aria-label="Saved stories">${svg(I.bm, 21)}<span class="badge mono" data-r="badge"></span></button>
      <button class="ib" data-act="refresh" aria-label="Refresh" data-r="refbtn">${svg(I.ref, 20)}</button>
    </div>
    <div class="sv-row" data-r="svrow">
      <button class="back" data-act="back">${svg(I.back, 20)}<span>Headlines</span></button>
      <div class="sv-t">Saved</div>
    </div>
    <div class="rails" data-r="rails">
      <div class="rail" data-r="desks"></div>
      <div class="rail topics" data-r="topics"></div>
    </div>
  </header>
  <main class="scroll" data-r="scroll"><div data-r="body">${skeleton()}</div></main>
  <div class="layer" data-r="layer" aria-hidden="true">
    <div class="scrim" data-act="close"></div>
    <section class="sheet" role="dialog" data-r="sheet">
      <div class="sh-top" data-r="shtop"><div class="grab"></div>
        <button class="ib sh-x" data-act="close" aria-label="Close">${svg(I.x, 19)}</button>
      </div>
      <div class="sh-scroll" data-r="shscroll"><div data-r="shbody"></div></div>
    </section>
  </div>
  <div class="toast" data-r="toast"></div>
</div>`
  const app = root.querySelector('#wh-app')
  const $ = (r) => app.querySelector(`[data-r="${r}"]`)
  const scroller = $('scroll'), body = $('body'), layer = $('layer'), sheet = $('sheet'), shBody = $('shbody'), shScroll = $('shscroll')
  const pin = (el) => el.addEventListener('scroll', () => { if (el.scrollTop || el.scrollLeft) { el.scrollTop = 0; el.scrollLeft = 0 } })
  pin(app); pin(root); pin(layer)

  function applyVars() {
    const dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const paper = '#f4f1ea'
    const ac = dark ? '#8b9bff' : '#2f45d8'
    const base = dark ? mix(bg0, '#1a2050', 0.18) : mix(bg0, paper, 0.85)
    const v = {
      '--bg': base,
      '--sf': dark ? mix(bg0, '#ffffff', 0.055) : '#fffdf9',
      '--sf2': dark ? mix(bg0, '#ffffff', 0.09) : mix(paper, tx, 0.045),
      '--tx': tx,
      '--ink': dark ? mix(tx, '#ffffff', 0.4) : mix(tx, '#0c1033', 0.35),
      '--mu': mix(tx, base, 0.45),
      '--mu2': mix(tx, base, 0.62),
      '--hair': dark ? mix(bg0, tx, 0.12) : mix(paper, tx, 0.1),
      '--ac': ac,
      '--ac-ink': dark ? '#0b0f2e' : '#ffffff',
      '--ac-soft': dark ? mix(bg0, ac, 0.16) : mix('#ffffff', ac, 0.1),
      '--ac-mid': dark ? mix(bg0, ac, 0.42) : mix('#ffffff', ac, 0.32),
      '--red': dark ? '#ff6b6b' : '#e0393e',
      '--sea': dark ? mix(bg0, ac, 0.13) : mix('#ffffff', ac, 0.08),
      '--land': dark ? mix(bg0, tx, 0.32) : mix(paper, '#2a2f52', 0.3),
      '--shadow': dark ? 'none' : '0 1px 2px rgba(20,25,60,.05), 0 10px 26px rgba(20,25,60,.07)',
      '--border': dark ? `1px solid ${mix(bg0, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(15,18,40,.32)',
      '--sheet': dark ? mix(bg0, '#ffffff', 0.04) : '#fbf9f4',
      '--sk': dark ? mix(bg0, tx, 0.08) : mix(paper, tx, 0.07),
      '--sk2': dark ? mix(bg0, tx, 0.14) : mix(paper, '#ffffff', 0.7)
    }
    for (const k in v) app.style.setProperty(k, v[k])
    app.classList.toggle('dark', dark)
  }
  applyVars()
  cleanups.push(ctx.onThemeChange?.(() => { applyVars(); drawGlobe() }))

  // ───────────────────────── tweens (one idle-able rAF loop) ─────────────────────────
  const tweens = new Set()
  let raf = 0
  function loop(t) {
    raf = 0
    for (const tw of tweens) {
      if (!tw.t0) tw.t0 = t
      const k = Math.min(1, (t - tw.t0) / tw.dur)
      tw.step(reduced ? 1 : 1 - Math.pow(1 - k, 3))
      if (k >= 1) tweens.delete(tw)
    }
    raf = tweens.size && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  function animate(step, dur) {
    if (reduced || ctx.paused) { step(1); return }
    tweens.add({ step, dur, t0: 0 })
    if (!raf) raf = requestAnimationFrame(loop)
    setTimeout(() => { for (const tw of tweens) if (tw.step === step) { tweens.delete(tw); step(1) } }, dur + 400)
  }
  cleanups.push(() => cancelAnimationFrame(raf))
  function countUp(el, to) {
    if (!el) return
    const from = Number(el.dataset.v || 0)
    el.dataset.v = to
    if (from === to) { el.textContent = nf.format(to); return }
    animate((e) => { el.textContent = nf.format(Math.round(from + (to - from) * e)) }, 800)
  }

  // ───────────────────────── globe (canvas, drawn on demand) ─────────────────────────
  const LAND = [
    [[-168, 66], [-140, 70], [-110, 72], [-85, 70], [-80, 63], [-62, 60], [-55, 52], [-66, 45], [-70, 42], [-76, 35], [-81, 31], [-80, 25], [-84, 30], [-90, 29], [-97, 26], [-97, 20], [-90, 21], [-87, 15], [-83, 9], [-78, 8], [-85, 11], [-92, 15], [-105, 20], [-112, 29], [-117, 33], [-124, 40], [-124, 48], [-133, 56], [-150, 60], [-165, 62]],
    [[-50, 60], [-42, 60], [-20, 70], [-20, 80], [-40, 83], [-60, 82], [-70, 77], [-55, 68]],
    [[-78, 8], [-72, 12], [-62, 10], [-52, 5], [-35, -5], [-38, -13], [-40, -22], [-48, -26], [-58, -35], [-65, -41], [-68, -52], [-74, -52], [-73, -40], [-71, -30], [-70, -18], [-76, -14], [-81, -5], [-80, 0], [-77, 4]],
    [[-10, 36], [-9, 43], [-2, 44], [-4, 48], [2, 51], [8, 54], [9, 57], [5, 59], [5, 62], [14, 67], [20, 70], [30, 71], [40, 68], [45, 66], [60, 68], [60, 50], [50, 45], [40, 42], [30, 40], [26, 40], [23, 36], [20, 40], [16, 38], [12, 44], [8, 44], [3, 43], [-1, 37]],
    [[-5, 50], [1, 51], [2, 53], [-2, 57], [-3, 59], [-6, 58], [-5, 55], [-3, 54], [-5, 52]],
    [[-17, 21], [-16, 28], [-9, 32], [-5, 36], [10, 37], [11, 33], [20, 31], [32, 31], [34, 28], [39, 20], [43, 12], [51, 12], [48, 4], [40, -3], [39, -10], [40, -16], [35, -24], [32, -29], [27, -34], [20, -35], [18, -30], [15, -26], [12, -17], [13, -8], [9, -1], [9, 4], [4, 6], [-4, 5], [-8, 4], [-13, 8], [-17, 14]],
    [[44, -25], [47, -25], [50, -15], [49, -12], [44, -17]],
    [[26, 40], [36, 36], [35, 32], [34, 28], [43, 13], [52, 16], [57, 19], [59, 22], [56, 27], [62, 25], [67, 24], [73, 20], [77, 8], [80, 15], [87, 21], [92, 22], [98, 16], [98, 8], [104, 1], [103, 8], [106, 10], [109, 12], [108, 21], [117, 23], [122, 30], [121, 37], [124, 40], [129, 35], [130, 43], [140, 48], [141, 53], [135, 55], [143, 59], [156, 59], [163, 62], [180, 66], [180, 71], [140, 72], [113, 74], [100, 78], [80, 73], [70, 73], [60, 70], [60, 50], [50, 45], [40, 42], [30, 40]],
    [[130, 31], [134, 34], [141, 36], [142, 40], [141, 45], [145, 44], [141, 42], [140, 38], [136, 36], [131, 34]],
    [[95, 5], [106, -6], [115, -8], [120, -9], [125, -8], [115, -4], [110, -3], [105, -1], [98, 4]],
    [[109, 2], [117, 7], [119, 1], [116, -4], [110, -3]],
    [[131, -1], [141, -3], [150, -10], [143, -9], [137, -5]],
    [[120, 18], [122, 18], [126, 7], [123, 7], [120, 14]],
    [[114, -22], [122, -18], [130, -12], [137, -12], [142, -11], [146, -19], [153, -26], [150, -37], [141, -38], [135, -35], [129, -32], [115, -35], [113, -26]],
    [[172, -34], [178, -38], [174, -41], [171, -46], [167, -46], [173, -41]],
    [[-24, 64], [-14, 64], [-14, 66], [-22, 66]]
  ]
  const inPoly = (x, y, p) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const [xi, yi] = p[i], [xj, yj] = p[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c } return c }
  const DOTS = []
  for (let lat = -54; lat <= 80; lat += 3.6) {
    const step = 3.6 / Math.max(0.25, Math.cos((lat * Math.PI) / 180))
    for (let lon = -180; lon < 180; lon += step) if (LAND.some((p) => inPoly(lon, lat, p))) DOTS.push([lat, lon])
  }
  const globe = { lat: 18, lon: 12, spots: [], focus: null }
  const R = Math.PI / 180
  function project(lat, lon) {
    const p = lat * R, l = (lon - globe.lon) * R, p0 = globe.lat * R
    const cosc = Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(l)
    return [Math.cos(p) * Math.sin(l), Math.cos(p0) * Math.sin(p) - Math.sin(p0) * Math.cos(p) * Math.cos(l), cosc]
  }
  function drawGlobe() {
    const cv = app.querySelector('[data-r=globe]')
    if (!cv) return
    const size = cv.clientWidth || 112
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    if (cv.width !== Math.round(size * dpr)) { cv.width = Math.round(size * dpr); cv.height = Math.round(size * dpr) }
    const g = cv.getContext('2d')
    if (!g) return
    const cs = getComputedStyle(app)
    const col = (n) => cs.getPropertyValue(n).trim() || '#888'
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, size, size)
    const r = size / 2 - 2, cx = size / 2, cy = size / 2
    const grad = g.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r)
    grad.addColorStop(0, col('--sf')); grad.addColorStop(1, col('--sea'))
    g.fillStyle = grad
    g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill()
    // graticule
    g.strokeStyle = col('--hair'); g.lineWidth = 0.8
    const line = (pts) => { g.beginPath(); let pen = false; for (const [la, lo] of pts) { const [x, y, z] = project(la, lo); if (z < 0) { pen = false; continue } const X = cx + x * r, Y = cy - y * r; if (pen) g.lineTo(X, Y); else { g.moveTo(X, Y); pen = true } } g.stroke() }
    for (let lo = -180; lo < 180; lo += 30) { const pts = []; for (let la = -90; la <= 90; la += 6) pts.push([la, lo]); line(pts) }
    for (let la = -60; la <= 60; la += 30) { const pts = []; for (let lo = -180; lo <= 180; lo += 6) pts.push([la, lo]); line(pts) }
    // land dots
    g.fillStyle = col('--land')
    for (const [la, lo] of DOTS) {
      const [x, y, z] = project(la, lo)
      if (z <= 0.02) continue
      g.globalAlpha = 0.35 + 0.65 * z
      g.beginPath(); g.arc(cx + x * r, cy - y * r, 0.7 + z * 0.75, 0, Math.PI * 2); g.fill()
    }
    g.globalAlpha = 1
    // where the coverage comes from
    const ac = col('--ac')
    const max = Math.max(1, ...globe.spots.map((s) => s.n))
    for (const s of globe.spots) {
      const [x, y, z] = project(s.lat, s.lon)
      if (z <= 0) continue
      const rr = 1.8 + 5.2 * Math.sqrt(s.n / max)
      g.globalAlpha = 0.22 * z; g.fillStyle = ac
      g.beginPath(); g.arc(cx + x * r, cy - y * r, rr + 2.5, 0, Math.PI * 2); g.fill()
      g.globalAlpha = 0.9 * z
      g.beginPath(); g.arc(cx + x * r, cy - y * r, rr * 0.55, 0, Math.PI * 2); g.fill()
    }
    g.globalAlpha = 1
    g.strokeStyle = col('--ac-mid'); g.lineWidth = 1
    g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke()
    // focus pin (DOM ring pulses on top, so the canvas never needs a running loop)
    const ring = app.querySelector('[data-r=ring]')
    if (ring) {
      if (globe.focus) {
        const [x, y, z] = project(globe.focus[0], globe.focus[1])
        ring.style.display = z > 0 ? 'block' : 'none'
        ring.style.left = `${cx + x * r}px`; ring.style.top = `${cy - y * r}px`
      } else ring.style.display = 'none'
    }
  }
  function turnGlobe(lat, lon, instant) {
    lat = Math.max(-40, Math.min(48, lat))
    const fromLat = globe.lat, fromLon = globe.lon
    let dLon = ((lon - fromLon + 540) % 360) - 180
    if (instant) { globe.lat = lat; globe.lon = lon; drawGlobe(); return }
    animate((e) => { globe.lat = fromLat + (lat - fromLat) * e; globe.lon = fromLon + dLon * e; drawGlobe() }, 900)
  }

  // ───────────────────────── query + fetch ─────────────────────────
  const deskOf = (id) => DESKS.find((d) => d.id === id) || DESKS[0]
  const topicOf = (id) => {
    const t = TOPICS.find((x) => x.id === id)
    if (t) return t
    const m = myTopics.get(id)
    if (m) return { id: m.id, short: m.label, label: m.label, expr: termsExpr(m.terms), mine: true }
    return TOPICS[0]
  }
  const termsExpr = (terms) => {
    const t = terms.map((x) => (/\s/.test(x) ? `"${x}"` : x))
    return t.length > 1 ? `(${t.join(' OR ')})` : t[0]
  }
  function buildQuery(span) {
    const d = deskOf(ui.desk), t = topicOf(ui.topic)
    const parts = []
    if (ui.en) parts.push('sourcelang:english')
    if (d.q) parts.push(`sourcecountry:${d.q}`)
    parts.push(t.expr)
    const q = parts.join(' ')
    const url = `${API}?query=${encodeURIComponent(q)}&mode=artlist&format=json&maxrecords=75&timespan=${span}&sort=${ui.sort === 'latest' ? 'datedesc' : 'hybridrel'}`
    return { q, url, key: `${d.id}|${t.id}|${ui.en ? 'en' : 'all'}|${ui.sort}` }
  }

  async function gdelt(url, my, onWait, cacheSeconds = 900) {
    for (let attempt = 0; ; attempt++) {
      const wait = lastCall + GAP - Date.now()
      if (wait > 0) await sleep(wait)
      if (my !== token) return { stale: true }
      lastCall = Date.now()
      let r
      try { r = await ctx.data.http({ url, cacheSeconds: attempt ? 0 : cacheSeconds, timeoutMs: 20000 }) } catch (e) { return { error: e?.message || 'Network request failed.' } }
      if (my !== token) return { stale: true }
      const text = String(r?.text || '')
      const limited = r?.status === 429 || (/limit requests to one every/i.test(text) && !r?.data)
      if (limited) {
        if (attempt >= 3) return { error: 'GDELT is rate-limiting requests right now. Give it a few seconds.', limited: true }
        const delay = [6, 10, 15][attempt]
        for (let s = delay; s > 0; s--) { if (my !== token) return { stale: true }; onWait?.(s); await sleep(1000) }
        continue
      }
      if (!r || r.status < 200 || r.status >= 300) return { error: `GDELT answered ${r?.status || 'nothing'}${text ? ` — ${text.slice(0, 90)}` : ''}.` }
      if (!r.data || typeof r.data !== 'object') {
        if (!text.trim()) return { articles: [] }
        return { error: text.trim().slice(0, 160) }
      }
      return { articles: Array.isArray(r.data.articles) ? r.data.articles : [] }
    }
  }

  function digest(raw) {
    const games = !topicOf(ui.topic).mine
    const seenT = new Set(), items = []
    for (const a of raw) {
      if (!a || !a.url || !a.title) continue
      const domain = String(a.domain || '').replace(/^www\./, '')
      const title = dropOutlet(cleanTitle(a.title), domain)
      if (title.length < 18 || BLOCK.test(domain) || BLOCK.test(a.url) || (games && GAMES.test(domain))) continue
      const id = hash(a.url)
      if (seenT.has(id)) continue
      seenT.add(id)
      const norm = title.toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim()
      items.push({ id, url: a.url, title, norm, domain, country: a.sourcecountry || '', lang: a.language || '', seen: parseSeen(a.seendate), img: a.socialimage || '', tk: toks(title) })
    }
    const clusters = []
    for (const it of items) {
      const c = clusters.find((k) => k.lead.norm === it.norm || (it.tk.size >= 3 && sim(k.lead.tk, it.tk) >= 0.6))
      if (c) { if (!c.more.some((m) => m.domain === it.domain) && c.lead.domain !== it.domain) c.more.push(it)} else clusters.push({ lead: it, more: [] })
    }
    // the lead story: the most widely covered of the first stories, preferring one with a picture
    let best = 0, bs = -1
    clusters.slice(0, 8).forEach((k, i) => { const s = k.more.length * 2 + (k.lead.img ? 1.5 : 0) - i * 0.4; if (s > bs) { bs = s; best = i } })
    if (best) clusters.unshift(clusters.splice(best, 1)[0])
    const outlets = new Set(items.map((i) => i.domain)), countries = new Map()
    for (const i of items) if (i.country) countries.set(i.country, (countries.get(i.country) || 0) + 1)
    const now = Date.now(), hist = new Array(24).fill(0)
    for (const i of items) { const h = Math.floor((now - i.seen) / 3600e3); if (h >= 0 && h < 24) hist[23 - h]++ }
    return { items, clusters, stats: { n: items.length, outlets: outlets.size, countries: countries.size, hist, spots: [...countries].map(([c, n]) => ({ c, n })) } }
  }

  async function load(opts = {}) {
    const my = ++token
    const { key, url } = buildQuery('24h')
    const hit = memo.get(key)
    if (hit && !opts.force && Date.now() - hit.at < TTL) { busy(false); show(hit.res, key, hit.at); return }
    busy(true)
    const cache = opts.manual ? 300 : 900
    if (!current || current.key !== key) { body.innerHTML = skeleton(); setLive('Tuning in…', false) } else setLive('Refreshing…', true)
    const showWait = (s) => { const w = body.querySelector('[data-r=wait]'); if (w) w.textContent = `GDELT is busy — retrying in ${s} s`; setLive(`Busy wire — retry in ${s} s`, false) }
    let res = await gdelt(url, my, showWait, cache)
    if (res.stale) return
    let span = '24h'
    if (!res.error && digest(res.articles).items.length < 6) {
      // a quiet desk: widen to three days rather than show a near-empty page
      const wide = await gdelt(buildQuery('3d').url, my, showWait, cache)
      if (wide.stale) return
      if (!wide.error && wide.articles.length >= res.articles.length) { res = wide; span = '3d' }
    }
    busy(false)
    if (res.error) { fail(res.error, key); return }
    const d = digest(res.articles)
    d.span = span
    memo.set(key, { at: Date.now(), res: d })
    show(d, key, Date.now())
  }

  function busy(on) {
    refreshing = on
    $('refbtn').classList.toggle('spin', on)
  }
  function fail(msg, key) {
    if (current && current.key === key && current.items.length) {
      setLive(`Couldn't refresh · ${ago(current.at)}`, false)
      toast(msg, 'Retry', () => load({ force: true }))
      return
    }
    current = null
    setLive('Off the wire', false)
    body.innerHTML = `<div class="state">
      <div class="st-ic">${svg(I.globe, 30)}</div>
      <div class="st-t">The wire went quiet</div>
      <p class="st-p">${esc(msg)}</p>
      <button class="cta" data-act="retry">${svg(I.ref, 18)}<span>Retry</span></button>
    </div>`
  }

  function show(d, key, at) {
    current = { key, at, ...d }
    if (ui.view !== 'desk') return
    renderDesk(true)
    setLive(null, true)
    // snapshot: real headlines from this fetch, so a relaunch paints instantly (marked with its age)
    const snap = { k: key, at, span: d.span, stats: { ...d.stats, spots: d.stats.spots.slice(0, 40) }, c: d.clusters.slice(0, 12).map((k) => ({ ...pack(k.lead), more: k.more.slice(0, 3).map(pack) })) }
    persist({ snap })
  }
  const pack = (i) => ({ id: i.id, url: i.url, title: i.title, domain: i.domain, country: i.country, lang: i.lang, seen: i.seen, img: i.img })
  function fromSnap(s) {
    const clusters = s.c.map((x) => ({ lead: { ...x, tk: toks(x.title), norm: '' }, more: (x.more || []).map((m) => ({ ...m, tk: toks(m.title) })) }))
    return { key: s.k, at: s.at, span: s.span, clusters, items: clusters.flatMap((k) => [k.lead, ...k.more]), stats: s.stats, fromSnap: true }
  }

  // ───────────────────────── rendering ─────────────────────────
  function setLive(text, fresh) {
    const el = $('livetx'), wrap = $('live')
    if (text == null) {
      const t = current ? current.at : Date.now()
      text = `Live · updated ${ago(t)}`
      fresh = Date.now() - t < AUTO
    }
    el.textContent = text
    wrap.classList.toggle('on', !!fresh)
  }

  function renderRails() {
    const list = RAIL.slice()
    if (!list.includes(ui.desk)) list.splice(1, 0, ui.desk)
    $('desks').innerHTML = list.map((id) => {
      const d = deskOf(id)
      return `<button class="chip desk${d.id === ui.desk ? ' on' : ''}" data-desk="${d.id}">${d.code ? `<b class="cc mono">${d.code}</b>` : svg(I.globe, 15)}<span>${esc(d.id === 'world' ? 'World' : d.name)}</span></button>`
    }).join('') + `<button class="chip more" data-act="desks">${svg(I.grid, 15)}<span>All desks</span></button>`
    const tps = [...TOPICS, ...[...myTopics.values()].sort((a, b) => a.createdAt - b.createdAt).map((m) => topicOf(m.id))]
    $('topics').innerHTML = tps.map((t) => `<button class="tp${t.id === ui.topic ? ' on' : ''}${t.mine ? ' own' : ''}" data-topic="${t.id}">${esc(t.short)}</button>`).join('') + `<button class="tp add" data-act="follow" aria-label="Follow a topic">${svg(I.plus, 15)}<span>Topic</span></button>`
    requestAnimationFrame(() => {
      for (const sel of ['.chip.on', '.tp.on']) {
        const on = app.querySelector(sel), rail = on?.parentElement
        if (on && rail) { const l = on.offsetLeft - 16, r = on.offsetLeft + on.offsetWidth - rail.clientWidth + 16; if (rail.scrollLeft > l) rail.scrollLeft = l; else if (rail.scrollLeft < r) rail.scrollLeft = r }
      }
    })
  }

  function renderDesk(enter) {
    if (!current) return
    const d = deskOf(ui.desk), t = topicOf(ui.topic)
    const { clusters, stats } = current
    if (!clusters.length) {
      body.innerHTML = `${deskCard(d, t, stats)}<div class="state small">
        <div class="st-t">No headlines on this desk</div>
        <p class="st-p">GDELT found nothing for ${esc(t.label.toLowerCase())} ${d.q ? `from ${esc(d.name)} ` : ''}in the last three days${ui.en ? ' in English' : ''}.</p>
        <div class="st-acts">${ui.en ? '<button class="cta" data-act="local">Include local press</button>' : ''}${t.id !== 'top' ? '<button class="ghost" data-topic="top">Back to top stories</button>' : ''}${!ui.en && t.id === 'top' ? '<button class="ghost" data-act="retry">Try again</button>' : ''}</div>
      </div>`
      afterDesk(stats, d)
      return
    }
    const [lead, ...rest] = clusters
    body.innerHTML = `${deskCard(d, t, stats)}
      ${current.span === '3d' ? '<div class="note">A quiet day on this desk — showing the last 3 days.</div>' : ''}
      ${current.fromSnap ? `<div class="note">Headlines from ${esc(ago(current.at))} · refreshing</div>` : ''}
      <div class="sec"><span>Lead story</span></div>
      ${leadCard(lead)}
      <div class="sec"><span>${rest.length ? 'The wire' : ''}</span>
        <div class="seg" role="tablist"><button class="sg${ui.sort === 'top' ? ' on' : ''}" data-sort="top">Top</button><button class="sg${ui.sort === 'latest' ? ' on' : ''}" data-sort="latest">Latest</button></div>
      </div>
      <div class="list">${rest.map((k, i) => row(k, i)).join('')}</div>
      <div class="foot mono">${nf.format(stats.n)} articles indexed by the GDELT Project · titles as published</div>`
    afterDesk(stats, d, enter)
  }
  function afterDesk(stats, d, enter) {
    globe.spots = (stats.spots || []).map((s) => { const c = CENTROIDS[s.c]; return c ? { lat: c[0], lon: c[1], n: s.n } : null }).filter(Boolean)
    globe.focus = d.q ? [d.lat, d.lon] : null
    let lat = d.lat, lon = d.lon
    if (!d.q && globe.spots.length) {
      let x = 0, y = 0, z = 0
      for (const s of globe.spots) { const p = s.lat * R, l = s.lon * R, w = Math.sqrt(s.n); x += Math.cos(p) * Math.cos(l) * w; y += Math.cos(p) * Math.sin(l) * w; z += Math.sin(p) * w }
      if (Math.hypot(x, y) > 0.01) { lon = Math.atan2(y, x) / R; lat = Math.atan2(z, Math.hypot(x, y)) / R }
    }
    drawGlobe()
    turnGlobe(lat, lon, !enter)
    countUp(body.querySelector('[data-n=n]'), stats.n)
    countUp(body.querySelector('[data-n=o]'), stats.outlets)
    countUp(body.querySelector('[data-n=c]'), stats.countries)
    body.querySelectorAll('img[data-img]').forEach(wireImg)
    if (enter && !reduced) body.querySelectorAll('.lead, .row').forEach((el, i) => { el.style.animationDelay = `${Math.min(i, 10) * 35}ms`; el.classList.add('in') })
  }
  function wireImg(im) {
    const done = () => im.classList.add('ok')
    const bad = () => { const box = im.closest('[data-thumb]'); if (box) box.classList.add('noimg'); im.remove() }
    if (im.complete && im.naturalWidth) done(); else if (im.complete && im.src) bad()
    im.addEventListener('load', done, { once: true })
    im.addEventListener('error', bad, { once: true })
  }

  function deskCard(d, t, s) {
    const hist = s.hist || []
    const mx = Math.max(1, ...hist)
    const peak = hist.indexOf(mx)
    return `<section class="desk-card">
      <div class="dc-top">
        <div class="gl"><canvas data-r="globe" width="224" height="224" aria-hidden="true"></canvas><i class="ring" data-r="ring"></i></div>
        <div class="dc-t">
          <div class="kick mono">${d.q ? `${esc(d.code)} desk` : 'World desk'} · ${current?.span === '3d' ? '3 days' : '24 h'}</div>
          <div class="dc-name">${esc(d.q ? d.name : 'The World')}</div>
          <div class="dc-sub">${esc(t.label)} · ${ui.en ? 'English-language press' : 'Local press, all languages'}</div>
        </div>
      </div>
      <div class="stats">
        <div><b class="mono" data-n="n">0</b><span>${s.n === 1 ? 'story' : 'stories'}</span></div>
        <div><b class="mono" data-n="o">0</b><span>outlet${s.outlets === 1 ? '' : 's'}</span></div>
        <div><b class="mono" data-n="c">0</b><span>${s.countries === 1 ? 'country' : 'countries'}</span></div>
      </div>
      <div class="hist" aria-label="Coverage by hour, last 24 hours">${hist.map((v, i) => `<i style="height:${Math.max(6, (v / mx) * 100)}%"${i === peak && v ? ' class="pk"' : ''}></i>`).join('')}</div>
      <div class="hist-ax mono"><span>24 h ago</span><span>when these stories broke</span><span>now</span></div>
    </section>`
  }
  const dateline = (i, cls = '') => `<div class="dl mono ${cls}">${i.country ? `<b>${esc(i.country)}</b><span class="sep">·</span>` : ''}<span class="dom">${esc(i.domain)}</span><span class="sep">·</span><span data-ago="${i.seen}">${agoShort(i.seen)}</span>${i.lang && i.lang !== 'English' ? `<span class="lg">${esc(LANG[i.lang] || i.lang.slice(0, 2).toUpperCase())}</span>` : ''}</div>`
  function leadCard(k) {
    const i = k.lead, src = img(i.img)
    return `<article class="lead" data-open="${i.id}">
      ${src ? `<div class="lead-im" data-thumb><img data-img src="${esc(src)}" alt="" loading="eager" decoding="async" referrerpolicy="no-referrer"><span class="lead-fade"></span></div>` : '<div class="lead-band"></div>'}
      <div class="lead-b">
        ${dateline(i)}
        <h2 class="hl big">${esc(i.title)}</h2>
        ${k.more.length ? `<div class="also"><span class="stack">${k.more.slice(0, 3).map((m) => `<i>${esc(m.domain.slice(0, 1).toUpperCase())}</i>`).join('')}</span>Also on ${esc(k.more.slice(0, 2).map((m) => m.domain).join(', '))}${k.more.length > 2 ? ` +${k.more.length - 2}` : ''}</div>` : ''}
        ${saved.has(i.id) ? `<span class="sv-flag">${svg(I.bmf, 14)}</span>` : ''}
      </div>
    </article>`
  }
  function row(k, idx) {
    const i = k.lead, src = img(i.img)
    return `<article class="row" data-open="${i.id}">
      <div class="row-t">
        ${dateline(i)}
        <h3 class="hl">${esc(i.title)}</h3>
        <div class="row-f">${k.more.length ? `<span class="pill">+${k.more.length} outlet${k.more.length > 1 ? 's' : ''}</span>` : ''}${saved.has(i.id) && ui.view !== 'saved' ? `<span class="sv-mini">${svg(I.bmf, 13)}Saved</span>` : ''}${ui.view === 'saved' && i.savedAt ? `<span class="sv-when">Saved ${esc(ago(i.savedAt))}</span>` : ''}</div>
      </div>
      ${src && idx < 40 ? `<div class="th" data-thumb><img data-img src="${esc(src)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></div>` : ''}
    </article>`
  }

  function renderSaved() {
    const list = [...saved.values()].sort((a, b) => b.savedAt - a.savedAt)
    if (!list.length) {
      body.innerHTML = `<div class="state">
        <div class="st-ic">${svg(I.bm, 28)}</div>
        <div class="st-t">Nothing saved yet</div>
        <p class="st-p">Open a story and tap Save, or press and hold any headline. Saved stories stay here across devices.</p>
        <button class="cta" data-act="back">Browse headlines</button>
      </div>`
      return
    }
    body.innerHTML = `<div class="sec"><span>${list.length} saved ${list.length > 1 ? 'stories' : 'story'}</span></div>
      <div class="list">${list.map((i) => row({ lead: i, more: [] }, 0)).join('')}</div>
      <div class="foot mono">Press and hold a story to remove it</div>`
    body.querySelectorAll('img[data-img]').forEach(wireImg)
  }

  function setView(v) {
    ui.view = v
    app.classList.toggle('saved-view', v === 'saved')
    scroller.scrollTop = 0
    if (v === 'saved') renderSaved()
    else if (current && current.key === buildQuery('24h').key) { renderDesk(false); setLive(null) } else load()
  }
  function updateBadge() {
    const b = $('badge')
    b.textContent = saved.size ? String(saved.size) : ''
    b.classList.toggle('on', saved.size > 0)
  }

  function skeleton() {
    return `<div class="wait mono" data-r="wait"></div><section class="desk-card sk-card"><div class="dc-top"><div class="gl sk round"></div><div class="dc-t"><div class="sk l1"></div><div class="sk l2"></div><div class="sk l3"></div></div></div><div class="sk l4"></div></section>
      <div class="sk lead-sk"></div>
      ${[0, 1, 2, 3].map(() => '<div class="sk-row"><div><div class="sk l5"></div><div class="sk l6"></div><div class="sk l7"></div></div><div class="sk th-sk"></div></div>').join('')}
`
  }

  // ───────────────────────── sheet ─────────────────────────
  let sheetOpen = false, sheetKind = ''
  function openSheet(html, kind) {
    shBody.innerHTML = html
    sheetKind = kind
    shScroll.scrollTop = 0
    layer.classList.add('open'); layer.setAttribute('aria-hidden', 'false')
    sheet.style.transform = ''
    sheetOpen = true
    shBody.querySelectorAll('img[data-img]').forEach(wireImg)
  }
  function closeSheet() {
    if (!sheetOpen) return
    sheetOpen = false
    layer.classList.remove('open'); layer.setAttribute('aria-hidden', 'true')
    sheet.style.transform = ''
    const inp = shBody.querySelector('input'); if (inp) inp.blur()
  }
  // swipe down to dismiss (from the grabber, or anywhere once the sheet is scrolled to the top)
  {
    let y0 = null, dy = 0, t0 = 0
    sheet.addEventListener('touchstart', (e) => {
      if (e.target.closest('input')) return
      const onTop = e.target.closest('[data-r=shtop]')
      if (!onTop && shScroll.scrollTop > 0) return
      y0 = e.touches[0].clientY; dy = 0; t0 = Date.now()
    }, { passive: true })
    sheet.addEventListener('touchmove', (e) => {
      if (y0 == null) return
      dy = e.touches[0].clientY - y0
      if (dy > 0) { sheet.style.transition = 'none'; sheet.style.transform = `translateY(${dy}px)`; if (e.cancelable) e.preventDefault() } else if (dy < -6) { y0 = null; sheet.style.transform = '' }
    }, { passive: false })
    sheet.addEventListener('touchend', () => {
      if (y0 == null) return
      sheet.style.transition = ''
      const v = dy / Math.max(1, Date.now() - t0)
      if (dy > 110 || (dy > 40 && v > 0.6)) closeSheet(); else sheet.style.transform = ''
      y0 = null
    })
  }

  const findItem = (id) => {
    if (current) for (const k of current.clusters) { if (k.lead.id === id) return k; const m = k.more.find((x) => x.id === id); if (m) return { lead: m, more: [] } }
    const s = saved.get(id)
    return s ? { lead: s, more: [] } : null
  }
  function storySheet(k) {
    const i = k.lead, src = img(i.img), isSaved = saved.has(i.id)
    const when = i.seen ? `${df.format(new Date(i.seen))} · ${tf.format(new Date(i.seen))}` : ''
    const foreign = i.lang && i.lang !== 'English'
    openSheet(`<div class="story">
      ${src ? `<div class="st-im" data-thumb><img data-img src="${esc(src)}" alt="" decoding="async" referrerpolicy="no-referrer"></div>` : ''}
      ${dateline(i, 'big')}
      <h2 class="hl huge">${esc(i.title)}</h2>
      <div class="meta mono">${esc(when)}${foreign ? ` · ${esc(i.lang)}` : ''}</div>
      <div class="acts">
        <a class="cta wide" href="${esc(i.url)}" target="_blank" rel="noopener"><span class="cta-t">Read on ${esc(i.domain)}</span>${svg(I.ext, 17)}</a>
        <button class="ghost sq${isSaved ? ' on' : ''}" data-act="save" data-id="${i.id}" aria-label="${isSaved ? 'Remove from saved' : 'Save story'}">${svg(isSaved ? I.bmf : I.bm, 20)}<span>${isSaved ? 'Saved' : 'Save'}</span></button>
      </div>
      ${foreign ? `<a class="ghost wide tr" href="https://translate.google.com/translate?sl=auto&tl=en&u=${encodeURIComponent(i.url)}" target="_blank" rel="noopener">${svg(I.tr, 18)}Read it translated to English</a>` : ''}
      ${k.more.length ? `<div class="sec in-sheet"><span>Also reporting</span></div><div class="also-list">${k.more.map((m) => `<a class="al" href="${esc(m.url)}" target="_blank" rel="noopener">${dateline(m)}<div class="al-t">${esc(m.title)}</div></a>`).join('')}</div>` : ''}
      <p class="fine">Headline and image come from the publisher, indexed by the GDELT Project. Time shown is when GDELT first saw the story.</p>
    </div>`, 'story')
  }
  function desksSheet() {
    const tile = (d) => `<button class="dk${d.id === ui.desk ? ' on' : ''}" data-desk="${d.id}" data-name="${esc(d.name.toLowerCase())}">${d.code ? `<b class="cc mono">${d.code}</b>` : `<b class="cc">${svg(I.globe, 15)}</b>`}<span>${esc(d.name)}</span></button>`
    openSheet(`<div class="pick">
      <h2 class="sh-h">Choose a desk</h2>
      <p class="sh-p">Headlines from news outlets based in that country.</p>
      <div class="seg wide" role="tablist"><button class="sg${ui.en ? ' on' : ''}" data-lang="en">English-language</button><button class="sg${ui.en ? '' : ' on'}" data-lang="all">Local press</button></div>
      <input class="search" type="search" inputmode="search" enterkeyhint="search" placeholder="Search ${DESKS.length - 1} countries" aria-label="Search countries" data-r="dsearch" autocomplete="off">
      <div class="dk-grid" data-r="dgrid">${DESKS.map(tile).join('')}</div>
    </div>`, 'desks')
  }
  function followSheet(err = '') {
    const mine = [...myTopics.values()].sort((a, b) => a.createdAt - b.createdAt)
    openSheet(`<div class="pick">
      <h2 class="sh-h">Follow a topic</h2>
      <p class="sh-p">Words or phrases, separated by commas. Matches headlines and article text worldwide.</p>
      <form class="frm" data-r="ffrm"><input class="search" data-r="fin" type="text" inputmode="text" enterkeyhint="done" maxlength="80" placeholder="e.g. heatwave, drought" aria-label="Topic words" autocomplete="off"><button class="cta" type="submit">Follow</button></form>
      <div class="err" data-r="ferr">${esc(err)}</div>
      <div class="sug">${SUGGEST.filter((s) => ![...myTopics.values()].some((m) => m.label === s)).map((s) => `<button class="tp" data-sug="${esc(s)}">${svg(I.plus, 13)}${esc(s)}</button>`).join('')}</div>
      ${mine.length ? `<div class="sec in-sheet"><span>Your topics</span></div><div class="mine">${mine.map((m) => `<div class="mt"><div><b>${esc(m.label)}</b><small>${esc(m.terms.join(', '))}</small></div><button class="ib sm" data-act="unfollow" data-id="${m.id}" aria-label="Stop following ${esc(m.label)}">${svg(I.x, 16)}</button></div>`).join('')}</div>` : ''}
    </div>`, 'follow')
  }
  async function follow(text) {
    const terms = String(text || '').split(',').map((s) => s.replace(/["()]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 6)
    if (!terms.length) return followSheet('Type a word or two first.')
    if (terms.some((t) => t.replace(/\s/g, '').length < 3)) return followSheet('Each word needs at least 3 letters — GDELT ignores shorter ones.')
    const label = terms[0].replace(/^./, (c) => c.toUpperCase()).slice(0, 22)
    const m = { id: 'u' + hash(terms.join(',').toLowerCase() + Date.now()), label, terms, createdAt: Date.now() }
    myTopics.set(m.id, m)
    try { await ctx.store.put(`topic:${m.id}`, m) } catch (e) { myTopics.delete(m.id); return followSheet(`Couldn't save the topic: ${e?.message || 'storage unavailable'}`) }
    closeSheet()
    pickTopic(m.id)
    toast(`Following “${label}”`)
  }
  async function unfollow(id) {
    const m = myTopics.get(id)
    if (!m) return
    myTopics.delete(id)
    try { await ctx.store.delete(`topic:${id}`) } catch (e) { myTopics.set(id, m); toast(`Couldn't remove: ${e?.message || 'storage unavailable'}`); return }
    if (ui.topic === id) pickTopic('top'); else renderRails()
    followSheet()
    toast(`Stopped following “${m.label}”`, 'Undo', async () => { myTopics.set(id, m); try { await ctx.store.put(`topic:${id}`, m) } catch {} renderRails(); if (sheetKind === 'follow' && sheetOpen) followSheet() })
  }

  // ───────────────────────── save ─────────────────────────
  async function toggleSave(id, quiet) {
    const k = findItem(id)
    if (!k) return
    const i = k.lead
    if (saved.has(id)) {
      const prev = saved.get(id)
      saved.delete(id)
      refreshSavedMarks(id)
      try { await ctx.store.delete(`saved:${id}`) } catch (e) { saved.set(id, prev); refreshSavedMarks(id); toast(`Couldn't remove: ${e?.message || 'storage unavailable'}`); return }
      if (!quiet) toast('Removed from saved', 'Undo', () => toggleSaveRecord(prev))
    } else {
      await toggleSaveRecord({ ...pack(i), savedAt: Date.now() }, quiet)
    }
  }
  async function toggleSaveRecord(rec, quiet) {
    saved.set(rec.id, rec)
    refreshSavedMarks(rec.id)
    try { await ctx.store.put(`saved:${rec.id}`, rec) } catch (e) { saved.delete(rec.id); refreshSavedMarks(rec.id); toast(`Couldn't save: ${e?.message || 'storage unavailable'}`); return }
    if (!quiet) toast('Saved for later', 'Undo', () => toggleSave(rec.id, true))
  }
  function refreshSavedMarks(id) {
    updateBadge()
    const btn = shBody.querySelector(`[data-act=save][data-id="${id}"]`)
    if (btn) {
      const on = saved.has(id)
      btn.classList.toggle('on', on)
      btn.innerHTML = `${svg(on ? I.bmf : I.bm, 20)}<span>${on ? 'Saved' : 'Save'}</span>`
      btn.setAttribute('aria-label', on ? 'Remove from saved' : 'Save story')
      if (on && !reduced) { btn.classList.remove('pop'); void btn.offsetWidth; btn.classList.add('pop') }
    }
    if (ui.view === 'saved') renderSaved()
    else if (current) {
      const el = body.querySelector(`[data-open="${id}"]`)
      if (el) {
        const k = current.clusters.find((c) => c.lead.id === id)
        if (k) { const html = el.classList.contains('lead') ? leadCard(k) : row(k, 0); const t = document.createElement('div'); t.innerHTML = html; const n = t.firstElementChild; el.replaceWith(n); n.querySelectorAll('img[data-img]').forEach(wireImg) }
      }
    }
  }

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0
  function toast(msg, action, fn) {
    const el = $('toast')
    el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="t-act">${esc(action)}</button>` : ''}`
    el.classList.add('on')
    const b = el.querySelector('.t-act')
    if (b) b.onclick = () => { el.classList.remove('on'); fn?.() }
    clearTimeout(toastT)
    toastT = setTimeout(() => el.classList.remove('on'), action ? 4200 : 2400)
  }
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── interactions ─────────────────────────
  function pickDesk(id) {
    if (id === ui.desk && ui.view === 'desk') { closeSheet(); return }
    ui.desk = id
    persist({ desk: id })
    closeSheet()
    renderRails()
    if (ui.view !== 'desk') setView('desk'); else { scroller.scrollTop = 0; load() }
  }
  function pickTopic(id) {
    ui.topic = id
    persist({ topic: id })
    renderRails()
    if (ui.view !== 'desk') setView('desk'); else { scroller.scrollTop = 0; load() }
  }
  let press = null
  app.addEventListener('pointerdown', (e) => {
    if (press) { clearTimeout(press.t); press = null }
    const r = e.target.closest('.row, .lead')
    if (!r) return
    const x = e.clientX, y = e.clientY
    press = { el: r, x, y, fired: false, t: setTimeout(() => { press.fired = true; r.classList.add('held'); setTimeout(() => r.classList.remove('held'), 260); toggleSave(r.dataset.open) }, 560) }
  })
  const cancelPress = (e) => { if (press && (!e || e.type !== 'pointermove' || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8)) { clearTimeout(press.t); if (!press.fired) press = null } }
  app.addEventListener('pointermove', cancelPress)
  app.addEventListener('pointerup', () => {
    if (!press) return
    if (!press.fired) { clearTimeout(press.t); press = null; return }
    const p = press
    setTimeout(() => { if (press === p) press = null }, 400) // the click that may follow a hold is eaten, nothing later
  })
  app.addEventListener('pointercancel', () => cancelPress())
  scroller.addEventListener('scroll', () => cancelPress(), { passive: true })
  app.addEventListener('contextmenu', (e) => { if (e.target.closest('.row, .lead')) e.preventDefault() })

  app.addEventListener('click', (e) => {
    if (press?.fired) { press = null; e.preventDefault(); return }
    const t = e.target.closest('[data-act],[data-desk],[data-topic],[data-sort],[data-lang],[data-sug],[data-open]')
    if (!t) return
    if (t.dataset.desk) return pickDesk(t.dataset.desk)
    if (t.dataset.topic) return pickTopic(t.dataset.topic)
    if (t.dataset.sort) { if (ui.sort !== t.dataset.sort) { ui.sort = t.dataset.sort; persist({ sort: ui.sort }); load() } return }
    if (t.dataset.lang) {
      const en = t.dataset.lang === 'en'
      if (en !== ui.en) { ui.en = en; persist({ en }); shBody.querySelectorAll('[data-lang]').forEach((b) => b.classList.toggle('on', (b.dataset.lang === 'en') === en)); if (ui.view === 'desk') load() }
      return
    }
    if (t.dataset.sug) return follow(t.dataset.sug)
    if (t.dataset.open) { const k = findItem(t.dataset.open); if (k) storySheet(k); return }
    switch (t.dataset.act) {
      case 'close': return closeSheet()
      case 'refresh': if (ui.view === 'saved') setView('desk'); else load({ force: true, manual: true }); return
      case 'retry': return load({ force: true, manual: true })
      case 'saved': return setView(ui.view === 'saved' ? 'desk' : 'saved')
      case 'back': return setView('desk')
      case 'desks': return desksSheet()
      case 'follow': return followSheet()
      case 'unfollow': return unfollow(t.dataset.id)
      case 'save': return toggleSave(t.dataset.id)
      case 'local': ui.en = false; persist({ en: false }); return load()
    }
  })
  app.addEventListener('submit', (e) => { e.preventDefault(); const inp = shBody.querySelector('[data-r=fin]'); follow(inp?.value) })
  app.addEventListener('input', (e) => {
    if (e.target.dataset.r !== 'dsearch') return
    const q = e.target.value.trim().toLowerCase()
    shBody.querySelectorAll('.dk').forEach((b) => { b.style.display = !q || b.dataset.name.includes(q) || b.dataset.desk === q ? '' : 'none' })
  })

  // ───────────────────────── timers (stopped while paused) ─────────────────────────
  let tick = 0, auto = 0
  function startTimers() {
    stopTimers()
    tick = setInterval(() => {
      if (ctx.paused) return
      body.querySelectorAll('[data-ago]').forEach((el) => { el.textContent = agoShort(Number(el.dataset.ago)) })
      if (!refreshing && current && ui.view === 'desk') setLive(null)
    }, 60e3)
    auto = setInterval(() => { if (!ctx.paused && !refreshing && ui.view === 'desk' && !sheetOpen) load({ force: true }) }, AUTO)
  }
  function stopTimers() { clearInterval(tick); clearInterval(auto); tick = auto = 0 }
  cleanups.push(stopTimers)
  cleanups.push(ctx.onPause?.(() => { stopTimers(); cancelAnimationFrame(raf); raf = 0; for (const tw of tweens) tw.step(1); tweens.clear() }))
  cleanups.push(ctx.onResume?.(() => { startTimers(); if (ui.view === 'desk' && current && Date.now() - current.at > TTL) load({ force: true }) }))
  cleanups.push(() => { token++ })
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => drawGlobe()) : null
  if (ro) { ro.observe(scroller); cleanups.push(() => ro.disconnect()) }

  // ───────────────────────── boot ─────────────────────────
  renderRails()
  const snap = st.snap
  if (snap && Array.isArray(snap.c) && snap.c.length) {
    try {
      current = fromSnap(snap)
      if (current.key === buildQuery('24h').key) { renderDesk(false); setLive(`Updated ${ago(current.at)} · refreshing`, false) } else current = null
    } catch { current = null }
  }
  try {
    const rows = await ctx.store.list()
    for (const r of rows || []) {
      const v = r?.value
      if (!v || typeof v !== 'object') continue
      if (r.key.startsWith('saved:') && v.id && v.url) saved.set(v.id, v)
      else if (r.key.startsWith('topic:') && v.id && Array.isArray(v.terms)) myTopics.set(v.id, v)
    }
  } catch (e) {
    setTimeout(() => toast(`Saved stories unavailable: ${e?.message || 'storage error'}`), 400)
  }
  updateBadge()
  if (!TOPICS.some((t) => t.id === ui.topic) && !myTopics.has(ui.topic)) ui.topic = 'top'
  renderRails()
  startTimers()
  if (current?.fromSnap) {
    // keep the snapshot on screen; the refresh replaces it when it lands
    const k = current.key
    const my = ++token
    const { url } = buildQuery('24h')
    busy(true)
    const res = await gdelt(url, my, (s) => setLive(`Busy wire — retry in ${s} s`, false))
    if (res.stale) return
    busy(false)
    if (res.error) { fail(res.error, k); return }
    const d = digest(res.articles)
    if (d.items.length < 6) { current = null; await load({ force: true }); return }
    d.span = '24h'
    memo.set(k, { at: Date.now(), res: d })
    show(d, k, Date.now())
  } else {
    await load()
  }

  // ───────────────────────── styles ─────────────────────────
  function css() {
    return `
#root.wh{overflow:hidden!important;padding-bottom:0!important;position:relative}
#root #wh-app,#root #wh-app *{max-width:none!important;overflow-wrap:normal;box-sizing:border-box}
#root #wh-app canvas,#root #wh-app svg{max-height:none!important}
#wh-app button{min-height:0;min-width:0;font:inherit;font-size:inherit;overflow-wrap:normal;-webkit-tap-highlight-color:transparent}
#root #wh-app .sheet{max-width:none!important;max-height:92%!important}
#wh-app{position:absolute;inset:0;display:flex;flex-direction:column;background:var(--bg);color:var(--tx);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;-webkit-font-smoothing:antialiased;overflow:hidden!important;font-variant-numeric:tabular-nums}
#wh-app .mono{font-family:"SF Mono",ui-monospace,Menlo,"Roboto Mono",monospace;font-variant-numeric:tabular-nums}
#wh-app .hl{font-family:ui-serif,"New York","Iowan Old Style",Charter,Georgia,"Times New Roman",serif;font-weight:600;letter-spacing:-.01em;color:var(--ink);margin:0;overflow-wrap:break-word}
#wh-app button{border:0;background:none;color:inherit;cursor:pointer;padding:0}
#wh-app button:active,#wh-app .row:active,#wh-app .lead:active,#wh-app a.cta:active,#wh-app a.ghost:active,#wh-app a.al:active{transform:scale(.97)}
#wh-app .hd{flex:0 0 auto;padding:12px 16px 0;background:var(--bg);position:relative;z-index:2}
#wh-app .hd::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:1px;background:var(--hair)}
#wh-app .hd-row{display:flex;align-items:center;gap:6px;min-height:48px}
#wh-app .brand{flex:1;min-width:0}
#wh-app .mast{font-family:ui-serif,"New York","Iowan Old Style",Charter,Georgia,serif;font-size:25px;font-weight:700;letter-spacing:-.02em;line-height:1.05;color:var(--ink);white-space:nowrap}
#wh-app .mast em{font-style:italic;font-weight:500;color:var(--ac)}
#wh-app .live{display:flex;align-items:center;gap:8px;font-size:11px;color:var(--mu);margin:4px 0 0;white-space:nowrap;letter-spacing:.02em;min-width:0}
#wh-app .live span{overflow:hidden;text-overflow:ellipsis;min-width:0}
#wh-app .live .dot{width:7px;height:7px;border-radius:50%;background:var(--mu2);flex:0 0 auto;position:relative}
#wh-app .live.on .dot{background:var(--red)}
#wh-app .live.on .dot::after{content:"";position:absolute;inset:-3px;border-radius:50%;border:1.5px solid var(--red);animation:wh-ping 2s ease-out infinite}
@keyframes wh-ping{0%{transform:scale(.6);opacity:.9}100%{transform:scale(1.7);opacity:0}}
#wh-app .ib{width:44px;height:44px;border-radius:14px;display:grid;place-items:center;color:var(--ink);position:relative;flex:0 0 auto}
#wh-app .ib.sm{width:40px;height:40px;border-radius:12px;color:var(--mu)}
#wh-app .ib.spin svg{animation:wh-spin .9s linear infinite}
@keyframes wh-spin{to{transform:rotate(360deg)}}
#wh-app .badge{position:absolute;top:5px;right:4px;min-width:17px;height:17px;padding:0 4px;border-radius:9px;background:var(--ac);color:var(--ac-ink);font-size:10px;font-weight:700;display:none;align-items:center;justify-content:center;line-height:1}
#wh-app .badge.on{display:flex}
#wh-app .sv-row{display:none;align-items:center;gap:8px;min-height:48px;padding-bottom:8px}
#wh-app .back{display:flex;align-items:center;gap:2px;height:44px;padding:0 10px 0 4px;margin-left:-6px;border-radius:12px;color:var(--ac);font-size:16px;font-weight:600}
#wh-app .sv-t{font-family:ui-serif,"New York",Georgia,serif;font-size:22px;font-weight:700;color:var(--ink);margin-left:auto;margin-right:auto;transform:translateX(-40px)}
#wh-app.saved-view .hd-row,#wh-app.saved-view .rails{display:none}
#wh-app.saved-view .sv-row{display:flex}
#wh-app .rails{margin:4px -16px 0}
#wh-app .rail{display:flex;gap:8px;overflow-x:auto;overflow-y:hidden;padding:4px 16px 8px;scrollbar-width:none;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain;touch-action:pan-x}
#wh-app .rail::-webkit-scrollbar{display:none}
#wh-app .chip{flex:0 0 auto;display:flex;align-items:center;gap:7px;height:38px;padding:0 13px 0 7px;border-radius:19px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:14px;font-weight:600;white-space:nowrap;color:var(--tx);transition:background .2s,color .2s}
#wh-app .chip svg{margin-left:4px;color:var(--ac)}
#wh-app .chip .cc{font-size:10.5px;font-weight:700;letter-spacing:.04em;height:24px;min-width:28px;padding:0 5px;border-radius:12px;display:grid;place-items:center;background:var(--ac-soft);color:var(--ac)}
#wh-app .chip.on{background:var(--ac);color:var(--ac-ink)}
#wh-app .chip.on svg{color:var(--ac-ink)}
#wh-app .chip.on .cc{background:rgba(255,255,255,.2);color:var(--ac-ink)}
#wh-app.dark .chip.on .cc{background:rgba(0,0,0,.14)}
#wh-app .chip.more{padding:0 13px 0 6px;color:var(--mu)}
#wh-app .chip.more svg{color:var(--mu)}
#wh-app .topics{gap:4px;padding-top:0;padding-bottom:6px}
#wh-app .tp{flex:0 0 auto;height:36px;padding:0 12px;border-radius:10px;font-size:14px;font-weight:600;color:var(--mu);white-space:nowrap;display:flex;align-items:center;gap:4px;position:relative}
#wh-app .tp.on{color:var(--ink)}
#wh-app .tp.on::after{content:"";position:absolute;left:12px;right:12px;bottom:3px;height:2.5px;border-radius:2px;background:var(--ac)}
#wh-app .tp.own::before{content:"";width:5px;height:5px;border-radius:50%;background:var(--ac);margin-right:2px}
#wh-app .tp.add{color:var(--ac)}
#wh-app .scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:14px 16px max(24px,env(safe-area-inset-bottom))}
#wh-app .desk-card{background:var(--sf);border:var(--border);box-shadow:var(--shadow);border-radius:24px;padding:16px 16px 12px;position:relative;overflow:hidden}
#wh-app .dc-top{display:flex;gap:14px;align-items:center}
#wh-app .gl{flex:0 0 auto;width:104px;height:104px;position:relative}
#wh-app .gl canvas{width:104px!important;height:104px!important;display:block}
#wh-app .ring{position:absolute;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:50%;background:var(--red);box-shadow:0 0 0 2px var(--sf);display:none;pointer-events:none}
#wh-app .ring::after{content:"";position:absolute;inset:-5px;border-radius:50%;border:2px solid var(--red);animation:wh-ping 1.8s ease-out infinite}
#wh-app .dc-t{min-width:0;flex:1}
#wh-app .kick{font-size:10.5px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--ac)}
#wh-app .dc-name{font-family:ui-serif,"New York","Iowan Old Style",Charter,Georgia,serif;font-size:27px;font-weight:700;letter-spacing:-.02em;line-height:1.08;color:var(--ink);margin:4px 0 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wh-app .dc-sub{font-size:13px;color:var(--mu);line-height:1.3}
#wh-app .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:14px 0 12px}
#wh-app .stats>div{background:var(--sf2);border-radius:14px;padding:8px 10px}
#wh-app .stats b{display:block;font-size:19px;font-weight:700;color:var(--ink);line-height:1.15}
#wh-app .stats span{font-size:11.5px;color:var(--mu)}
#wh-app .hist{display:flex;align-items:flex-end;gap:2px;height:34px}
#wh-app .hist i{flex:1;border-radius:2px 2px 1px 1px;background:var(--ac-mid);min-height:2px}
#wh-app .hist i.pk{background:var(--ac)}
#wh-app .hist-ax{display:flex;justify-content:space-between;font-size:9.5px;color:var(--mu2);margin-top:5px;letter-spacing:.02em}
#wh-app .note{margin:12px 2px 0;font-size:12.5px;color:var(--mu);display:flex;align-items:center;gap:6px}
#wh-app .note::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--ac);flex:0 0 auto}
#wh-app .sec{display:flex;align-items:center;justify-content:space-between;margin:22px 2px 10px;min-height:32px}
#wh-app .sec>span{font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--mu)}
#wh-app .sec.in-sheet{margin:22px 0 8px}
#wh-app .seg{display:flex;background:var(--sf2);border-radius:11px;padding:3px;gap:2px}
#wh-app .sg{height:30px;padding:0 13px;border-radius:9px;font-size:13px;font-weight:600;color:var(--mu);white-space:nowrap;transition:background .2s,color .2s}
#wh-app .sg.on{background:var(--sf);color:var(--ink);box-shadow:0 1px 3px rgba(0,0,0,.08)}
#wh-app.dark .sg.on{background:var(--ac-soft);color:var(--ac)}
#wh-app .seg.wide{margin:14px 0 12px}
#wh-app .seg.wide .sg{flex:1;height:38px;font-size:14px}
#wh-app .lead{display:block;background:var(--sf);border:var(--border);box-shadow:var(--shadow);border-radius:24px;overflow:hidden;position:relative;cursor:pointer;transition:transform .15s;-webkit-touch-callout:none;user-select:none}
#wh-app .lead-im{position:relative;aspect-ratio:16/9;background:var(--sf2);overflow:hidden}
#wh-app .lead-im img,#wh-app .th img,#wh-app .st-im img{width:100%;height:100%;object-fit:cover;display:block;opacity:0;transition:opacity .35s}
#wh-app img.ok{opacity:1!important}
#wh-app .lead-im.noimg{display:none}
#wh-app .lead-fade{position:absolute;left:0;right:0;bottom:0;height:40%;background:linear-gradient(transparent,rgba(0,0,0,.18))}
#wh-app .lead-band{height:6px;background:linear-gradient(90deg,var(--ac),var(--ac-mid))}
#wh-app .lead-b{padding:14px 16px 16px;position:relative}
#wh-app .hl.big{font-size:23px;line-height:1.2;margin-top:6px}
#wh-app .also{display:flex;align-items:center;gap:8px;margin-top:12px;font-size:12.5px;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wh-app .stack{display:flex;flex:0 0 auto}
#wh-app .stack i{width:22px;height:22px;border-radius:50%;display:grid;place-items:center;font-style:normal;font-size:10px;font-weight:700;background:var(--ac-soft);color:var(--ac);border:2px solid var(--sf);margin-left:-6px}
#wh-app .stack i:first-child{margin-left:0}
#wh-app .sv-flag{position:absolute;top:14px;right:14px;color:var(--ac)}
#wh-app .dl{display:flex;align-items:center;gap:5px;font-size:10.5px;letter-spacing:.04em;color:var(--mu);white-space:nowrap;overflow:hidden;min-width:0}
#wh-app .dl b{color:var(--ac);font-weight:700;text-transform:uppercase;letter-spacing:.08em;flex:0 0 auto}
#wh-app .dl .dom{overflow:hidden;text-overflow:ellipsis;flex:0 1 auto;min-width:0}
#wh-app .dl .sep{color:var(--mu2)}
#wh-app .dl .lg{margin-left:3px;padding:1px 5px;border-radius:5px;border:1px solid var(--hair);font-size:9.5px;font-weight:700;color:var(--mu)}
#wh-app .dl.big{font-size:11.5px}
#wh-app .list{display:flex;flex-direction:column}
#wh-app .row{display:flex;gap:14px;padding:14px 2px;border-top:1px solid var(--hair);cursor:pointer;transition:transform .15s;-webkit-touch-callout:none;user-select:none;min-height:44px}
#wh-app .row:first-child{border-top:0;padding-top:4px}
#wh-app .row-t{flex:1;min-width:0}
#wh-app .row .hl{font-size:17px;line-height:1.28;margin-top:5px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
#wh-app .row-f{display:flex;gap:8px;margin-top:7px;empty-cells:hide}
#wh-app .row-f:empty{display:none}
#wh-app .pill{font-size:11.5px;font-weight:600;color:var(--ac);background:var(--ac-soft);padding:3px 8px;border-radius:8px}
#wh-app .sv-when{font-size:11.5px;color:var(--mu2)}
#wh-app .sv-mini{display:flex;align-items:center;gap:3px;font-size:11.5px;font-weight:600;color:var(--ac)}
#wh-app .th{flex:0 0 auto;width:78px;height:78px;border-radius:16px;overflow:hidden;background:var(--sf2);margin-top:2px}
#wh-app .th.noimg{display:none}
#wh-app .row.held,#wh-app .lead.held{animation:wh-held .26s ease}
@keyframes wh-held{50%{transform:scale(.95)}}
#wh-app .in{animation:wh-in .45s cubic-bezier(.2,.8,.2,1) both}
@keyframes wh-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
#wh-app .foot{text-align:center;font-size:10.5px;color:var(--mu2);margin:18px 0 6px;letter-spacing:.02em}
#wh-app .state{display:flex;flex-direction:column;align-items:center;text-align:center;padding:56px 18px 24px}
#wh-app .state.small{padding:28px 10px 10px}
#wh-app .st-ic{width:64px;height:64px;border-radius:22px;background:var(--ac-soft);color:var(--ac);display:grid;place-items:center;margin-bottom:16px}
#wh-app .st-t{font-family:ui-serif,"New York",Georgia,serif;font-size:22px;font-weight:700;color:var(--ink)}
#wh-app .st-p{font-size:14.5px;color:var(--mu);margin:8px 0 18px;max-width:300px!important;line-height:1.45}
#wh-app .st-acts{display:flex;flex-wrap:wrap;gap:8px;justify-content:center}
#wh-app .cta{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:0 20px;border-radius:15px;background:var(--ac);color:var(--ac-ink);font-size:16px;font-weight:650;text-decoration:none;white-space:nowrap;transition:transform .15s}
#wh-app .ghost{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:48px;padding:0 16px;border-radius:15px;background:var(--sf2);color:var(--ink);font-size:15px;font-weight:600;text-decoration:none;white-space:nowrap;transition:transform .15s}
#wh-app .ghost.on{background:var(--ac-soft);color:var(--ac)}
#wh-app .ghost.pop svg{animation:wh-pop .4s cubic-bezier(.3,1.6,.5,1)}
@keyframes wh-pop{40%{transform:scale(1.35)}}
#wh-app .wide{width:100%}
#wh-app .sk{background:linear-gradient(90deg,var(--sk) 0%,var(--sk2) 50%,var(--sk) 100%);background-size:200% 100%;animation:wh-sh 1.3s linear infinite;border-radius:8px}
@keyframes wh-sh{from{background-position:100% 0}to{background-position:-100% 0}}
#wh-app .sk.round{border-radius:50%}
#wh-app .sk-card .dc-t{display:flex;flex-direction:column;gap:9px}
#wh-app .l1{height:10px;width:40%}#wh-app .l2{height:24px;width:75%}#wh-app .l3{height:12px;width:60%}
#wh-app .l4{height:52px;margin-top:16px;border-radius:14px}
#wh-app .lead-sk{height:300px;border-radius:24px;margin-top:22px}
#wh-app .sk-row{display:flex;gap:14px;padding:16px 2px;border-top:1px solid var(--hair)}
#wh-app .sk-row>div:first-child{flex:1;display:flex;flex-direction:column;gap:8px}
#wh-app .l5{height:9px;width:45%}#wh-app .l6{height:15px;width:95%}#wh-app .l7{height:15px;width:70%}
#wh-app .th-sk{width:78px;height:78px;border-radius:16px}
#wh-app .wait{text-align:center;font-size:12px;font-weight:600;color:var(--ac);background:var(--ac-soft);border-radius:12px;padding:10px 12px;margin-bottom:12px}
#wh-app .wait:empty{display:none}
#wh-app .layer{position:absolute;inset:0;z-index:20;pointer-events:none;overflow:hidden}
#wh-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .28s}
#wh-app .sheet{position:absolute;left:0;right:0;bottom:0;max-height:92%;display:flex;flex-direction:column;background:var(--sheet);border-radius:26px 26px 0 0;transform:translateY(calc(100% + 64px));transition:transform .34s cubic-bezier(.2,.85,.25,1);box-shadow:0 -10px 40px rgba(0,0,0,.18);will-change:transform}
#wh-app.dark .sheet{border-top:1px solid var(--hair)}
#wh-app .layer.open{pointer-events:auto}
#wh-app .layer.open .scrim{opacity:1}
#wh-app .layer.open .sheet{transform:translateY(0)}
#wh-app .sh-top{flex:0 0 auto;height:30px;position:relative;touch-action:none}
#wh-app .grab{width:40px;height:5px;border-radius:3px;background:var(--hair);margin:9px auto 0}
#wh-app .sh-x{position:absolute;right:8px;top:6px;z-index:2;background:var(--sf2);width:36px;height:36px;border-radius:50%;color:var(--mu)}
#wh-app .sh-scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:6px 18px max(26px,env(safe-area-inset-bottom))}
#wh-app .story .st-im{aspect-ratio:16/9;border-radius:18px;overflow:hidden;background:var(--sf2);margin:16px 0 16px}
#wh-app .story .st-im.noimg{display:none}
#wh-app .story>.dl:first-child{margin-top:18px}
#wh-app .hl.huge{font-size:26px;line-height:1.18;margin-top:8px}
#wh-app .meta{font-size:11.5px;color:var(--mu);margin-top:10px}
#wh-app .acts{display:flex;gap:10px;margin-top:20px}
#wh-app .acts .cta{flex:1;min-width:0;padding:0 16px}
#wh-app .cta-t{min-width:0;overflow:hidden;text-overflow:ellipsis}
#wh-app .cta svg{flex:0 0 auto}
#wh-app .ghost.sq{flex:0 0 auto;padding:0 14px}
#wh-app .ghost.tr{margin-top:10px;font-size:14.5px}
#wh-app .also-list{display:flex;flex-direction:column;gap:8px}
#wh-app .al{display:block;padding:12px 14px;border-radius:16px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-decoration:none;color:inherit}
#wh-app .al-t{font-family:ui-serif,"New York",Georgia,serif;font-size:15.5px;line-height:1.3;margin-top:4px;color:var(--ink)}
#wh-app .fine{font-size:12px;color:var(--mu2);line-height:1.45;margin:22px 0 4px}
#wh-app .sh-h{font-family:ui-serif,"New York",Georgia,serif;font-size:25px;font-weight:700;margin:8px 0 4px;color:var(--ink)}
#wh-app .sh-p{font-size:14px;color:var(--mu);margin:0;line-height:1.4}
#wh-app .search{width:100%;height:48px;border-radius:14px;border:1px solid var(--hair);background:var(--sf);color:var(--tx);padding:0 14px;font-size:16px;outline:none;-webkit-appearance:none;appearance:none}
#wh-app .search:focus{border-color:var(--ac)}
#wh-app .dk-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:12px}
#wh-app .dk{display:flex;align-items:center;gap:8px;height:50px;padding:0 8px;border-radius:15px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:14px;font-weight:600;text-align:left;min-width:0}
#wh-app .dk span{min-width:0;line-height:1.15;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#wh-app .dk .cc{flex:0 0 auto;width:32px;height:28px;border-radius:9px;display:grid;place-items:center;background:var(--ac-soft);color:var(--ac);font-size:11px;font-weight:700;letter-spacing:.03em}
#wh-app .dk.on{background:var(--ac);color:var(--ac-ink)}
#wh-app .dk.on .cc{background:rgba(255,255,255,.2);color:var(--ac-ink)}
#wh-app .frm{display:flex;gap:8px;margin-top:16px}
#wh-app .frm .search{flex:1;min-width:0}
#wh-app .frm .cta{flex:0 0 auto;padding:0 18px}
#wh-app .err{min-height:18px;font-size:13px;color:var(--red);margin:8px 2px 4px}
#wh-app .sug{display:flex;flex-wrap:wrap;gap:8px}
#wh-app .sug .tp{background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--ink);height:38px;border-radius:19px;padding:0 13px 0 10px}
#wh-app .sug .tp svg{color:var(--ac)}
#wh-app .mine{display:flex;flex-direction:column;gap:8px}
#wh-app .mt{display:flex;align-items:center;gap:8px;padding:6px 6px 6px 14px;border-radius:16px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#wh-app .mt>div{flex:1;min-width:0}
#wh-app .mt b{display:block;font-size:15px}
#wh-app .mt small{display:block;font-size:12.5px;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wh-app .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;gap:10px;min-height:48px;padding:6px 8px 6px 16px;border-radius:16px;background:var(--ink);color:var(--bg);font-size:14px;font-weight:550;box-shadow:0 10px 30px rgba(0,0,0,.25);transform:translateY(140%);opacity:0;transition:transform .3s cubic-bezier(.2,.85,.25,1),opacity .3s;pointer-events:none}
#wh-app .toast.on{transform:none;opacity:1;pointer-events:auto}
#wh-app .toast span{flex:1;min-width:0}
#wh-app .t-act{height:36px!important;padding:0 12px!important;border-radius:10px;background:rgba(127,127,127,.22)!important;color:var(--bg)!important;font-weight:700;font-size:14px}
@media (prefers-reduced-motion: reduce){#wh-app *{animation:none!important;transition:none!important}}
`
  }
}
