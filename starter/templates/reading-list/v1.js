// nexow:mobile-ready
// Reading List — your books in three shelves (Up next · Reading · Finished), real covers and
// search from Open Library, page-by-page progress, star ratings and a yearly goal drawn as a
// little bookshelf of the spines you finished.
//
// DATA (network only through ctx.data.http, keyless Open Library)
//   search   https://openlibrary.org/search.json?q=…&fields=…&limit=20
//   trending https://openlibrary.org/trending/weekly.json?limit=12&fields=…
//   about    https://openlibrary.org<work key>.json   (description, lazily in the book sheet)
//   covers   https://covers.openlibrary.org/b/id/<cover_i>-M.jpg through ctx.image()
//
// STORAGE (ctx.store, one key per book so two devices never clobber each other)
//   book:<id>   -> { id, ol ('/works/OL…W' | null), title, author, year, pages, cover (cover_i | null),
//                    shelf ('want' | 'reading' | 'done'), page, rating (0-5), added, started, finished,
//                    touched (ms), sample? }   id = the Open Library work id when there is one
//   goal:<YYYY> -> { target }   books to finish that year (default 12)
//   meta        -> { seeded: true }   sample books are only ever added once
// ctx.state keeps UI prefs only: { tab }.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('rl')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn() }, ms); timers.add(t); return t }
  cleanups.push(() => { timers.forEach(clearTimeout); timers.clear() })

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
  // Signature: claret ink on warm paper, gilt for stars. Spines get bookbinding cloth colours.
  const CLOTH = ['#7d1d34', '#1f3a5f', '#2f5d46', '#b07a2a', '#4b4f63', '#5b2a5e', '#1d5e63', '#9a4325', '#3d3a2f', '#8a5a44']
  let dark = false
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx0 = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const bg = dark ? mix(bg0, '#2b1a14', 0.32) : mix(bg0, '#f3ebdd', 0.85)
    const tx = dark ? mix(tx0, '#f6e9dc', 0.35) : mix(tx0, '#2a1a14', 0.55)
    const ac = dark ? '#f07f97' : '#9b2242'
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#ffffff', 0.055) : '#fffcf7',
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#fffcf7', '#b98d62', 0.13),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.45),
      '--hair': dark ? mix(bg, tx, 0.14) : mix('#fffcf7', '#5a3b22', 0.14),
      '--ac': ac,
      '--seg': dark ? mix(bg, '#ffffff', 0.17) : '#fffcf7',
      '--ac-soft': dark ? mix(bg, ac, 0.2) : mix('#fffcf7', ac, 0.1),
      '--ac-ink': dark ? '#2a0b13' : '#fff7f2',
      '--gold': dark ? '#f2c25a' : '#c68a1c',
      '--ok': dark ? '#6fd3a0' : '#2f7d55',
      '--del': dark ? '#f87171' : '#c2410c',
      '--wood': dark ? '#5b3a26' : '#b98d62',
      '--wood2': dark ? '#3b2416' : '#8c6340',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(70,40,20,.06), 0 10px 26px rgba(70,40,20,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.12)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.58)' : 'rgba(40,20,10,.32)',
      '--cvsh': dark ? '0 6px 16px rgba(0,0,0,.5)' : '0 2px 3px rgba(60,30,10,.12), 0 8px 18px rgba(60,30,10,.18)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const fmtDate = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const fmtDateY = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric', year: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const hash = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) } return h >>> 0 }
  const year = () => new Date().getFullYear()
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    book: '<path d="M5 4.5h10.5a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h10.5"/>',
    open: '<path d="M3 5.5c3-1 6-1 9 1.2 3-2.2 6-2.2 9-1.2V19c-3-1-6-1-9 1.2C9 18 6 18 3 19z"/><path d="M12 6.7v13.5"/>',
    flame: '<path d="M12 21c3.6 0 6-2.4 6-5.6 0-3.4-2.6-5.2-3.4-8.4-1.8 1.3-2.4 3-2.4 4.4-1.3-.8-2-2.2-2-3.9C7.6 9.5 6 12 6 15.4 6 18.6 8.4 21 12 21z"/>',
    trend: '<path d="M4 16l5.5-5.5 4 4L20 8"/><path d="M15 8h5v5"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    minus: '<path d="M5 12h14"/>',
    star: '<path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/>',
    spark: '<path d="M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z"/>',
    retry: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>'
  }
  const SHELF = { want: 'Up next', reading: 'Reading', done: 'Finished' }
  const coverUrl = (id, size = 'M') => (id ? ctx.image(`https://covers.openlibrary.org/b/id/${id}-${size}.jpg`) : '')

  // A cover: generated cloth jacket underneath (title set in serif), the real image on top.
  function coverHTML(b, cls = '', size = 'M') {
    const h = hash(b.title + '|' + b.author)
    const c1 = CLOTH[h % CLOTH.length], c2 = mix(c1, '#000000', 0.32)
    const url = coverUrl(b.cover, size)
    return `<div class="cv ${cls}" style="--c1:${c1};--c2:${c2}">
<div class="jk"><span class="jt">${esc(b.title)}</span><span class="ja">${esc((b.author || '').split(',')[0])}</span></div>
${url ? `<img src="${esc(url)}" alt="" loading="lazy" decoding="async" draggable="false">` : ''}<i class="gl"></i>${b.sample ? '<em class="smp">Sample</em>' : ''}</div>`
  }
  const stars = (n, cls = '') => `<span class="stars ${cls}" aria-label="${n} of 5 stars">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= n ? 'on' : ''}">${ic(I.star)}</i>`).join('')}</span>`

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'rl-app'
  const SERIF = 'ui-serif,"New York","Iowan Old Style",Charter,Georgia,serif'
  app.innerHTML = `
<style>
#root.rl{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.rl>#rl-app{overflow:hidden!important;min-height:0}
#rl-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#rl-app *{box-sizing:border-box}
#rl-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .12s}
#rl-app button:active{transform:scale(.96)}
#rl-app p,#rl-app h1,#rl-app h2,#rl-app h3,#rl-app label{overflow-wrap:normal}
#rl-app svg{max-height:none!important}
#rl-app .ic{width:20px;height:20px;flex:none}
#rl-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#rl-app .serif{font-family:${SERIF}}
/* header */
#rl-app .hd{display:flex;align-items:flex-end;gap:12px;padding:6px 2px 2px}
#rl-app .hd .t{flex:1;min-width:0}
#rl-app .eyebrow{font-size:12.5px;font-weight:700;letter-spacing:.09em;text-transform:uppercase;color:var(--ac);white-space:nowrap}
#rl-app h1{margin:3px 0 0;font-family:${SERIF};font-size:34px;line-height:1.05;font-weight:700;letter-spacing:-.015em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#rl-app .sub{margin-top:5px;color:var(--mu);font-size:14px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#rl-app .sbtn{width:48px;height:48px;min-height:48px;border-radius:24px;background:var(--ac);color:var(--ac-ink);display:grid;place-items:center;flex:none;box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 35%,transparent)}
#rl-app .sbtn .ic{width:22px;height:22px}
/* sample banner */
#rl-app .banner{display:flex;align-items:center;gap:10px;margin:14px 0 0;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);color:var(--tx);font-size:13.5px;font-weight:600}
#rl-app .banner .ic{color:var(--ac);width:18px;height:18px}
#rl-app .banner span{flex:1;min-width:0;line-height:1.3}
#rl-app .banner button{height:36px;min-height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--ac);font-weight:750;font-size:13.5px;box-shadow:var(--shadow)}
/* goal + spine shelf */
#rl-app .goal{margin:14px 0 0;padding:14px 16px 0;background:var(--sf);border:var(--border);border-radius:22px;box-shadow:var(--shadow);overflow:hidden;width:100%;text-align:left;display:block;white-space:normal}
#rl-app .goal{cursor:pointer;transition:transform .15s}
#rl-app .goal:active{transform:scale(.985)}
#rl-app .sp{cursor:pointer;min-width:0!important;min-height:0!important}
#rl-app .goal .row{display:flex;align-items:baseline;gap:8px}
#rl-app .goal .big{font-family:${SERIF};font-size:30px;font-weight:700;letter-spacing:-.02em;line-height:1}
#rl-app .goal .of{font-size:15px;color:var(--mu);font-weight:600}
#rl-app .goal .yr{margin-left:auto;font-size:12px;font-weight:750;letter-spacing:.07em;text-transform:uppercase;color:var(--mu)}
#rl-app .goal .pace{margin-top:4px;font-size:13.5px;font-weight:600;color:var(--mu);display:flex;align-items:center;gap:6px}
#rl-app .goal .pace b{color:var(--ac);font-weight:750}
#rl-app .goal .pace.win b{color:var(--ok)}
#rl-app .shelf{position:relative;display:flex;align-items:flex-end;gap:3px;height:104px;margin:10px 0 0;padding:0 2px}
#rl-app .shelf::after{content:"";position:absolute;left:-16px;right:-16px;bottom:0;height:9px;background:linear-gradient(180deg,var(--wood),var(--wood2));box-shadow:0 -1px 0 rgba(255,255,255,.12) inset}
#rl-app .sp{position:relative;flex:none;margin-bottom:9px;border-radius:3px 3px 1px 1px;background:linear-gradient(90deg,var(--c2) 0%,var(--c1) 30%,var(--c1) 70%,var(--c2) 100%);box-shadow:inset 0 0 0 1px rgba(0,0,0,.12);transform-origin:50% 100%}
#rl-app .sp::before,#rl-app .sp::after{content:"";position:absolute;left:3px;right:3px;height:2px;background:rgba(242,205,120,.75);border-radius:1px}
#rl-app .sp::before{top:9px}#rl-app .sp::after{bottom:10px}
#rl-app .sp.tilt{transform:rotate(-7deg) translateX(3px);margin-left:6px}
#rl-app .sp.ghost{background:none;box-shadow:none;border:1.5px dashed var(--hair);border-bottom:0}
#rl-app .sp.ghost::before,#rl-app .sp.ghost::after{display:none}
#rl-app .sp.pop{animation:rl-pop .7s cubic-bezier(.2,1.4,.4,1) both}
#rl-app .shelf .more{margin:0 0 18px 6px;font-size:13px;font-weight:750;color:var(--mu);white-space:nowrap}
#rl-app .shelf .lone{position:absolute;left:50%;top:8px;transform:translateX(-50%);padding:0;font-size:13px;color:var(--mu);font-weight:650;white-space:nowrap;pointer-events:none}
/* tabs */
#rl-app .tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;padding:4px;margin:18px 0 14px;border-radius:17px;background:var(--sf2);position:sticky;top:0;z-index:3}
#rl-app .tabs button{height:40px;min-height:40px;border-radius:13px;font-size:14px;font-weight:700;color:var(--mu);display:flex;align-items:center;justify-content:center;gap:6px}
#rl-app .tabs button small{font-size:12px;font-weight:750;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:var(--hair);color:var(--mu);display:inline-grid;place-items:center}
#rl-app .tabs button.on{background:var(--seg);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#rl-app .tabs button.on small{background:var(--ac);color:var(--ac-ink)}
/* covers */
#rl-app .cv{position:relative;flex:none;border-radius:4px 7px 7px 4px;overflow:hidden;background:linear-gradient(150deg,var(--c1),var(--c2));box-shadow:var(--cvsh);color:#fbf1df}
#rl-app .cv .jk{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:space-between;padding:12% 10% 10% 14%;border-left:3px solid rgba(0,0,0,.18);white-space:normal;text-align:left}
#rl-app .cv .jt{font-family:${SERIF};font-weight:700;font-size:var(--jt,13px);line-height:1.12;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
#rl-app .cv .ja{font-size:var(--ja,9px);font-weight:650;letter-spacing:.06em;text-transform:uppercase;opacity:.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#rl-app .cv img{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;object-fit:cover;opacity:0;transition:opacity .35s}
#rl-app .cv img.ok{opacity:1}
#rl-app .cv .gl{position:absolute;inset:0;background:linear-gradient(90deg,rgba(0,0,0,.22) 0,rgba(255,255,255,.18) 3px,rgba(255,255,255,0) 9px,rgba(0,0,0,0) 85%,rgba(0,0,0,.08));pointer-events:none}
#rl-app .cv .smp{position:absolute;left:6px;top:6px;padding:2px 6px;border-radius:6px;background:rgba(20,10,5,.62);color:#fff;font-style:normal;font-size:9.5px;font-weight:750;letter-spacing:.04em;text-transform:uppercase;backdrop-filter:blur(4px)}
#rl-app .cv.s-xs{width:44px;height:66px;--jt:7px;--ja:5px}
#rl-app .cv.s-xs .smp,#rl-app .cv.s-sm .smp{display:none}
#rl-app .cv.s-md:has(.smp) .jk,#rl-app .cv.s-lg:has(.smp) .jk,#rl-app .cv.s-grid:has(.smp) .jk{padding-top:30px}
#rl-app .cv.s-sm{width:52px;height:78px;--jt:8px;--ja:5.5px}
#rl-app .cv.s-md{width:84px;height:126px;--jt:12px;--ja:7.5px}
#rl-app .cv.s-lg{width:128px;height:192px;--jt:17px;--ja:10px}
#rl-app .cv.s-grid{width:100%;aspect-ratio:2/3;height:auto;--jt:13px;--ja:8px}
/* reading cards */
#rl-app .list{display:flex;flex-direction:column;gap:12px}
#rl-app .rd{display:flex;align-items:flex-start;gap:14px;padding:14px;background:var(--sf);border:var(--border);border-radius:22px;box-shadow:var(--shadow)}
#rl-app .rd .body{flex:1;min-width:0;display:flex;flex-direction:column}
#rl-app .rd .open{text-align:left;white-space:normal;display:block;width:100%}
#rl-app .ttl{font-family:${SERIF};font-size:18px;font-weight:700;line-height:1.18;letter-spacing:-.005em;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#rl-app .au{margin-top:3px;color:var(--mu);font-size:13.5px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#rl-app .bar{position:relative;height:7px;border-radius:4px;background:var(--sf2);margin:12px 0 7px;overflow:hidden}
#rl-app .bar i{position:absolute;left:0;top:0;bottom:0;border-radius:4px;background:linear-gradient(90deg,color-mix(in srgb,var(--ac) 70%,var(--gold)),var(--ac));transition:width .6s cubic-bezier(.2,.8,.2,1)}
#rl-app .pg{display:flex;align-items:baseline;gap:6px;font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap}
#rl-app .pg b{font-family:${SERIF};font-size:19px;color:var(--tx);font-weight:700}
#rl-app .pg .r{margin-left:auto}
#rl-app .acts{display:flex;gap:8px;margin-top:10px}
#rl-app .acts .chip{flex:1 1 0;min-width:0;justify-content:center;padding:0 8px}
#rl-app .chip{height:38px;min-height:38px;padding:0 12px;border-radius:19px;background:var(--sf2);font-size:13.5px;font-weight:700;display:inline-flex;align-items:center;gap:5px}
#rl-app .chip .ic{width:16px;height:16px}
#rl-app .chip.ac{background:var(--ac-soft);color:var(--ac)}
#rl-app .chip.okc{background:color-mix(in srgb,var(--ok) 14%,transparent);color:var(--ok)}
/* up next grid */
#rl-app .grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px 12px}
#rl-app .gi{display:flex;flex-direction:column;align-items:stretch;text-align:left;white-space:normal;min-width:0}
#rl-app .gi .gt{margin-top:8px;font-family:${SERIF};font-size:14px;font-weight:700;line-height:1.2;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#rl-app .gi .ga{margin-top:2px;font-size:12px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#rl-app .gi.addt .cv{background:none;box-shadow:none;border:1.5px dashed color-mix(in srgb,var(--ac) 45%,transparent);display:grid;place-items:center;color:var(--ac)}
#rl-app .gi.addt .cv .ic{width:28px;height:28px}
/* finished list */
#rl-app .yh{display:flex;align-items:baseline;gap:8px;margin:6px 2px 10px}
#rl-app .yh b{font-family:${SERIF};font-size:21px;font-weight:700}
#rl-app .yh span{color:var(--mu);font-size:13px;font-weight:600}
#rl-app .yh + .card{margin-bottom:18px}
#rl-app .card{background:var(--sf);border:var(--border);border-radius:22px;box-shadow:var(--shadow);padding:4px 0}
#rl-app .fr{display:flex;align-items:center;gap:13px;width:100%;padding:10px 14px;text-align:left;white-space:normal}
#rl-app .fr + .fr{border-top:1px solid var(--hair)}
#rl-app .fr .body{flex:1;min-width:0}
#rl-app .fr .ttl{font-size:16px;-webkit-line-clamp:1}
#rl-app .fr .meta{display:flex;align-items:center;gap:8px;margin-top:5px;font-size:12.5px;color:var(--mu);font-weight:600;white-space:nowrap}
#rl-app .stars{display:inline-flex;gap:1px;color:color-mix(in srgb,var(--mu) 34%,transparent)}
#rl-app .stars i{display:inline-flex}
#rl-app .stars .ic{width:14px;height:14px;fill:currentColor;stroke-width:1.4}
#rl-app .stars i.on{color:var(--gold)}
/* empty / error / skeleton */
#rl-app .empty{padding:24px 20px 22px;text-align:center;background:var(--sf);border:var(--border);border-radius:22px;box-shadow:var(--shadow)}
#rl-app .empty .art{width:56px;height:56px;margin:0 auto 10px;border-radius:18px;display:grid;place-items:center;background:var(--ac-soft);color:var(--ac)}
#rl-app .empty .art .ic{width:28px;height:28px}
#rl-app .empty b{display:block;font-family:${SERIF};font-size:19px}
#rl-app .empty p{margin:6px auto 16px;color:var(--mu);font-size:14px;max-width:270px!important}
#rl-app .empty .btns{display:flex;flex-wrap:wrap;justify-content:center;gap:8px}
#rl-app .pbtn{height:46px;min-height:46px;padding:0 20px;border-radius:23px;background:var(--ac);color:var(--ac-ink);font-weight:750;font-size:15px;display:inline-flex;align-items:center;gap:7px}
#rl-app .pbtn .ic{width:18px;height:18px}
#rl-app .gbtn{height:46px;min-height:46px;padding:0 18px;border-radius:23px;background:var(--sf2);font-weight:700;font-size:15px;display:inline-flex;align-items:center;gap:7px}
#rl-app .gbtn .ic{width:18px;height:18px}
#rl-app .mini{display:flex;justify-content:center;gap:12px;margin:4px 0 16px}
#rl-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:rl-sh 1.2s linear infinite;border-radius:14px}
#rl-app .err{padding:22px;text-align:center;background:var(--sf);border:var(--border);border-radius:22px;box-shadow:var(--shadow)}
#rl-app .err b{display:block;font-size:17px}
#rl-app .err p{color:var(--mu);margin:6px 0 14px;font-size:14px}
#rl-app .stag>*{animation:rl-in .45s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i,0) * 40ms)}
@keyframes rl-sh{to{background-position:-200% 0}}
@keyframes rl-in{from{opacity:0;transform:translateY(10px)}}
@keyframes rl-pop{0%{transform:translateY(-40px) scale(.9);opacity:0}100%{transform:none;opacity:1}}
/* sheet */
#rl-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #rl-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#rl-app .layer.show{display:block}
#rl-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#rl-app .layer.open .scrim{opacity:1}
#rl-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:90%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(16px,env(safe-area-inset-bottom))}
#rl-app .panel.tall{height:90%}
#rl-app .layer.open .panel{transform:translateY(0)}
#rl-app .panel.drag{transition:none}
#rl-app .grab{height:24px;display:grid;place-items:center;touch-action:none;flex:none}
#rl-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#rl-app .sbody{flex:1 1 auto;min-height:0;overflow-y:auto;padding:0 18px 6px;overscroll-behavior:contain}
#rl-app .lbl{margin:18px 2px 8px;font-size:12px;font-weight:750;letter-spacing:.07em;text-transform:uppercase;color:var(--mu);display:flex;align-items:center;gap:6px}
#rl-app .lbl .ic{width:15px;height:15px}
#rl-app .seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:4px;padding:4px;border-radius:16px;background:var(--sf2)}
#rl-app .seg button{height:42px;min-height:42px;border-radius:12px;font-size:14px;font-weight:700;color:var(--mu)}
#rl-app .seg button.on{background:var(--seg);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#rl-app .seg button.on.done{color:var(--ok)}
/* book sheet */
#rl-app .bk{display:flex;gap:16px;align-items:flex-end;padding-top:4px}
#rl-app .bk .t{flex:1;min-width:0;padding-bottom:4px}
#rl-app .bk .ttl{font-size:23px;-webkit-line-clamp:4;line-height:1.15}
#rl-app .bk .au{font-size:14.5px;white-space:normal}
#rl-app .bk .facts{margin-top:8px;font-size:13px;color:var(--mu);font-weight:600}
#rl-app .prog{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px}
#rl-app .prog input[type=range]{flex:1 1 100%;width:100%;min-width:0;height:36px;min-height:36px;margin:0;background:none;-webkit-appearance:none;appearance:none;touch-action:pan-y}
#rl-app .prog input[type=range]::-webkit-slider-runnable-track{height:8px;border-radius:4px;background:linear-gradient(90deg,var(--ac) var(--p,0%),var(--sf2) var(--p,0%))}
#rl-app .prog input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:26px;height:26px;margin-top:-9px;border-radius:50%;background:var(--sf);border:2px solid var(--ac);box-shadow:0 2px 6px rgba(0,0,0,.2)}
#rl-app .num{display:flex;align-items:center;gap:6px;font-size:14px;color:var(--mu);font-weight:600;white-space:nowrap}
#rl-app .num input{width:76px;height:44px;min-height:44px;border-radius:12px;border:1.5px solid var(--hair);background:var(--bg);color:var(--tx);text-align:center;font:inherit;font-size:17px!important;font-weight:700;outline:0;user-select:text;-webkit-user-select:text}
#rl-app .num input:focus{border-color:var(--ac)}
#rl-app .rate{display:flex;gap:4px}
#rl-app .rate button{width:48px;height:48px;min-height:48px;border-radius:14px;display:grid;place-items:center;color:color-mix(in srgb,var(--mu) 38%,transparent)}
#rl-app .rate button .ic{width:32px;height:32px;fill:currentColor;stroke-width:1.2}
#rl-app .rate button.on{color:var(--gold)}
#rl-app .rate button.bump{animation:rl-bump .35s}
@keyframes rl-bump{50%{transform:scale(1.25)}}
#rl-app .about{font-size:14.5px;line-height:1.5;color:var(--tx);white-space:pre-line;user-select:text;-webkit-user-select:text}
#rl-app .about.clip{display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;overflow:hidden}
#rl-app .link{color:var(--ac);font-weight:700;font-size:14px;height:36px;min-height:36px}
#rl-app .sact{display:flex;gap:10px;margin-top:22px}
#rl-app .sact .pbtn,#rl-app .sact .gbtn{flex:1;justify-content:center;height:50px;min-height:50px;border-radius:25px}
#rl-app .delb{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;height:46px;min-height:46px;margin-top:12px;color:var(--del);font-weight:700;font-size:14.5px}
#rl-app .delb .ic{width:18px;height:18px}
#rl-app .stack{display:flex;flex-direction:column;gap:10px;margin-top:20px}
#rl-app .stack button{justify-content:center;width:100%;height:50px;min-height:50px;border-radius:25px}
/* search sheet */
#rl-app .sfield{display:flex;align-items:center;gap:8px;height:50px;padding:0 6px 0 14px;border-radius:16px;background:var(--bg);border:1.5px solid var(--hair);flex:none}
#rl-app .sfield:focus-within{border-color:var(--ac)}
#rl-app .sfield .ic{color:var(--mu)}
#rl-app .sfield input::-webkit-search-cancel-button,#rl-app .sfield input::-webkit-search-decoration{-webkit-appearance:none;appearance:none;display:none}
#rl-app .sfield input{flex:1;min-width:0;height:46px;min-height:46px;border:0;background:none;color:var(--tx);font:inherit;font-size:17px!important;outline:0;user-select:text;-webkit-user-select:text}
#rl-app .sfield button{width:38px;height:38px;min-height:38px;border-radius:19px;display:grid;place-items:center;color:var(--mu)}
#rl-app .shead{padding:0 18px 10px;flex:none}
#rl-app .tries{display:flex;flex-wrap:wrap;gap:8px}
#rl-app .tries button{height:36px;min-height:36px;padding:0 13px;border-radius:18px;background:var(--sf2);font-size:13.5px;font-weight:650}
#rl-app .res{display:flex;align-items:center;gap:12px;padding:9px 0}
#rl-app .res + .res{border-top:1px solid var(--hair)}
#rl-app .res .open{flex:1;min-width:0;display:flex;align-items:center;gap:12px;text-align:left;white-space:normal}
#rl-app .res .body{flex:1;min-width:0}
#rl-app .res .ttl{font-size:16px}
#rl-app .res .au{font-size:13px}
#rl-app .res .facts{margin-top:3px;font-size:12px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#rl-app .res .add{width:44px;height:44px;min-height:44px;border-radius:22px;display:grid;place-items:center;background:var(--ac-soft);color:var(--ac);flex:none}
#rl-app .res .have{height:32px;padding:0 10px;border-radius:16px;display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:750;color:var(--ok);background:color-mix(in srgb,var(--ok) 13%,transparent);flex:none}
#rl-app .res .have .ic{width:14px;height:14px}
#rl-app .sbody .empty .gbtn,#rl-app .sbody .err .gbtn{background:var(--sf);border:1.5px solid var(--hair)}
#rl-app .credit{margin:16px 0 4px;text-align:center;font-size:11.5px;color:var(--mu)}
/* toast + fx */
#rl-app .toast{position:absolute;left:50%;bottom:max(24px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;border-radius:22px;background:#24160f;color:#fff6ee;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#rl-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#rl-app .toast span{overflow:hidden;text-overflow:ellipsis;padding:6px 0}
#rl-app .toast button{height:34px;min-height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#ffb3c2;font-weight:750}
#rl-app .toast button:empty{display:none}
#rl-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#rl-app.compact .scroll{padding:10px 12px 10px}
#rl-app.compact h1{font-size:22px}
#rl-app.compact .eyebrow,#rl-app.compact .banner,#rl-app.compact .tabs,#rl-app.compact .shelf,#rl-app.compact .sub{display:none}
#rl-app.compact .hd{padding:0;align-items:center}
#rl-app.compact .sbtn{width:40px;height:40px;min-height:40px}
#rl-app.compact .goal{margin-top:10px;padding:10px 14px 12px;border-radius:18px}
#rl-app.compact .goal .big{font-size:22px}
#rl-app.compact .pane{margin-top:10px}
#rl-app.compact .rd{padding:10px;gap:12px;border-radius:18px}
#rl-app.compact .rd .cv{width:60px;height:90px}
#rl-app.compact .rd .acts{display:none}
#rl-app.compact .rd + .rd{display:none}
#rl-app.compact .cv .smp{left:4px;top:4px;padding:1px 4px;font-size:8px}
#rl-app.compact .grid,#rl-app.compact .card,#rl-app.compact .yh{display:none}
@media (prefers-reduced-motion:reduce){#rl-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="layer" aria-hidden="true"><div class="scrim"></div><div class="panel" role="dialog" aria-modal="true"><div class="grab"><i></i></div><div class="shead"></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button></button></div>`
  root.appendChild(app)
  applyVars()
  ctx.onThemeChange?.(() => { applyVars(); if (loaded) paint(false) })

  const scroller = app.querySelector('.scroll')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const shead = app.querySelector('.shead')
  const sbody = app.querySelector('.sbody')
  const grab = app.querySelector('.grab')
  const toastEl = app.querySelector('.toast')

  const sizeCheck = () => { app.classList.toggle('compact', app.clientHeight > 0 && app.clientHeight < 520) }
  sizeCheck()
  try { const ro = new ResizeObserver(sizeCheck); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}

  // real covers fade in over the generated jacket; a missing one leaves the jacket visible
  app.addEventListener('load', (e) => { if (e.target.tagName === 'IMG') { if (e.target.naturalWidth > 2) e.target.classList.add('ok'); else e.target.remove() } }, true)
  app.addEventListener('error', (e) => { if (e.target.tagName === 'IMG') e.target.remove() }, true)

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:110px;height:12px;border-radius:6px"></div><div class="sk" style="width:200px;height:34px;border-radius:10px;margin-top:8px"></div><div class="sk" style="width:150px;height:12px;border-radius:6px;margin-top:9px"></div></div><div class="sk" style="width:48px;height:48px;border-radius:50%"></div></div>
<div class="sk" style="height:168px;margin:14px 0 18px;border-radius:22px"></div>
<div class="sk" style="height:48px;margin-bottom:14px;border-radius:17px"></div>
<div class="list">${'<div class="sk" style="height:154px;border-radius:22px"></div>'.repeat(2)}</div>`

  // ───────────────────────── one rAF loop (confetti + tweens) ─────────────────────────
  const fxTasks = new Set()
  let raf = 0
  function loop(now) {
    for (const t of [...fxTasks]) {
      let keep = false
      try { keep = t.step(now) } catch { keep = false }
      if (!keep) { fxTasks.delete(t); try { t.end?.() } catch {} }
    }
    raf = fxTasks.size && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  const kick = () => { if (!raf && fxTasks.size && !ctx.paused) raf = requestAnimationFrame(loop) }
  const stopFx = () => { cancelAnimationFrame(raf); raf = 0; for (const t of fxTasks) { try { t.end?.() } catch {} } fxTasks.clear() }
  cleanups.push(stopFx)
  ctx.onPause?.(() => { cancelAnimationFrame(raf); raf = 0 })
  ctx.onResume?.(() => kick())

  function tweenNum(el, from, to) {
    if (!el) return
    if (reduced || from === to || ctx.paused) { el.textContent = nf.format(to); return }
    let t0 = 0
    fxTasks.add({
      step(now) {
        if (!el.isConnected) return false
        t0 = t0 || now
        const k = Math.min(1, (now - t0) / 650), e = 1 - Math.pow(1 - k, 3)
        el.textContent = nf.format(Math.round(from + (to - from) * e))
        return k < 1
      },
      end() { if (el.isConnected) el.textContent = nf.format(to) }
    })
    kick()
  }

  let fxCanvas = null
  function confetti(x, y, big) {
    if (reduced || ctx.paused) return
    const w = app.clientWidth, h = app.clientHeight
    if (!w || !h) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    fxCanvas.width = w * dpr; fxCanvas.height = h * dpr
    const g = fxCanvas.getContext('2d')
    const pal = [dark ? '#f07f97' : '#9b2242', dark ? '#f2c25a' : '#d39b2a', '#2f5d46', '#1f3a5f', dark ? '#fbe3c4' : '#e7c9a0', '#9a4325']
    const n = big ? 140 : 34
    const parts = []
    for (let i = 0; i < n; i++) {
      const a = big ? -Math.PI / 2 + (Math.random() - 0.5) * 2.3 : -Math.PI / 2 + (Math.random() - 0.5) * 3.4
      const sp = (big ? 10 : 5.5) * (0.4 + Math.random() * 0.8)
      parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.4, w: 4 + Math.random() * 5, h: 7 + Math.random() * 6, c: pal[i % pal.length], life: 0, max: big ? 110 + Math.random() * 60 : 50 + Math.random() * 24 })
    }
    let last = 0
    fxTasks.add({
      step(now) {
        const dt = last ? Math.min(2.5, (now - last) / 16.7) : 1
        last = now
        g.setTransform(dpr, 0, 0, dpr, 0, 0)
        g.clearRect(0, 0, w, h)
        let alive = 0
        for (const p of parts) {
          p.life += dt
          if (p.life > p.max) continue
          alive++
          p.vy += 0.2 * dt; p.vx *= Math.pow(0.985, dt); p.vy *= Math.pow(0.99, dt)
          p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt
          g.globalAlpha = Math.max(0, 1 - Math.pow(p.life / p.max, 3))
          g.fillStyle = p.c
          g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 1.3))); g.restore()
        }
        return alive > 0
      },
      end() { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, fxCanvas.width, fxCanvas.height) }
    })
    kick()
  }

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0, toastAct = null
  function toast(msg, actLabel = '', act = null) {
    toastEl.querySelector('span').textContent = msg
    toastEl.querySelector('button').textContent = actLabel
    toastAct = act
    toastEl.classList.add('on')
    clearTimeout(toastT)
    toastT = setTimeout(() => toastEl.classList.remove('on'), act ? 5000 : 2600)
  }
  toastEl.querySelector('button').addEventListener('click', () => { const a = toastAct; toastAct = null; toastEl.classList.remove('on'); try { a?.() } catch {} })
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── model ─────────────────────────
  const books = new Map()
  const goals = new Map()   // year -> target
  let loaded = false
  let tab = ['want', 'reading', 'done'].includes(ctx.state?.tab) ? ctx.state.tab : 'reading'
  let shownDone = 0
  let popId = null

  const goalOf = (y) => goals.get(y) || 12
  const byShelf = (s) => [...books.values()].filter((b) => b.shelf === s)
  const sorted = (s) => {
    const l = byShelf(s)
    if (s === 'reading') return l.sort((a, b) => (b.touched || 0) - (a.touched || 0))
    if (s === 'want') return l.sort((a, b) => (b.added || 0) - (a.added || 0))
    return l.sort((a, b) => (b.finished || 0) - (a.finished || 0))
  }
  const doneIn = (y) => byShelf('done').filter((b) => b.finished && new Date(b.finished).getFullYear() === y).sort((a, b) => a.finished - b.finished)
  const hasSamples = () => [...books.values()].some((b) => b.sample)

  async function save(b) {
    b.touched = Date.now()
    books.set(b.id, b)
    try { await ctx.store.put('book:' + b.id, b) } catch { toast('Couldn’t save — check your connection') }
  }
  async function drop(id) {
    books.delete(id)
    try { await ctx.store.delete('book:' + id) } catch { toast('Couldn’t delete — check your connection') }
  }

  const D = 864e5
  function samples() {
    const now = Date.now(), y = year()
    const startY = new Date(y, 0, 1).getTime()
    const span = Math.max(D * 20, now - startY)
    const at = (f) => Math.round(startY + span * f)
    const mk = (o) => ({ rating: 0, page: 0, started: null, finished: null, added: now - 3 * D, sample: true, ...o, id: o.ol.split('/').pop(), touched: now })
    return [
      mk({ ol: '/works/OL21745884W', title: 'Project Hail Mary', author: 'Andy Weir', year: 2021, pages: 496, cover: 11200092, shelf: 'reading', page: 212, started: now - 6 * D, touched: now }),
      mk({ ol: '/works/OL20965973W', title: 'The Midnight Library', author: 'Matt Haig', year: 2020, pages: 304, cover: 10313767, shelf: 'reading', page: 41, started: now - 2 * D, touched: now - D }),
      mk({ ol: '/works/OL893414W', title: 'Dune', author: 'Frank Herbert', year: 1965, pages: 608, cover: 11481354, shelf: 'want', added: now - 1 * D }),
      mk({ ol: '/works/OL18012166W', title: 'Circe', author: 'Madeline Miller', year: 2018, pages: 404, cover: 8739376, shelf: 'want', added: now - 2 * D }),
      mk({ ol: '/works/OL20883297W', title: 'Klara and the Sun', author: 'Kazuo Ishiguro', year: 2019, pages: 334, cover: 10648686, shelf: 'want', added: now - 4 * D }),
      mk({ ol: '/works/OL20893680W', title: 'Piranesi', author: 'Susanna Clarke', year: 2020, pages: 272, cover: 10226290, shelf: 'want', added: now - 5 * D }),
      mk({ ol: '/works/OL17930368W', title: 'Atomic Habits', author: 'James Clear', year: 2016, pages: 322, cover: 12539702, shelf: 'want', added: now - 8 * D }),
      mk({ ol: '/works/OL27482W', title: 'The Hobbit', author: 'J.R.R. Tolkien', year: 1937, pages: 310, cover: 14627509, shelf: 'want', added: now - 9 * D }),
      mk({ ol: '/works/OL17091839W', title: 'The Martian', author: 'Andy Weir', year: 2011, pages: 407, cover: 11447888, shelf: 'done', rating: 5, finished: at(0.05) }),
      mk({ ol: '/works/OL40873W', title: 'The Road', author: 'Cormac McCarthy', year: 2006, pages: 256, cover: 198120, shelf: 'done', rating: 4, finished: at(0.14) }),
      mk({ ol: '/works/OL18139176W', title: 'Educated', author: 'Tara Westover', year: 2018, pages: 384, cover: 8314077, shelf: 'done', rating: 4, finished: at(0.24) }),
      mk({ ol: '/works/OL18203673W', title: 'The Seven Husbands of Evelyn Hugo', author: 'Taylor Jenkins Reid', year: 2017, pages: 400, cover: 8354226, shelf: 'done', rating: 4, finished: at(0.35) }),
      mk({ ol: '/works/OL1168083W', title: 'Nineteen Eighty-Four', author: 'George Orwell', year: 1949, pages: 318, cover: 9267242, shelf: 'done', rating: 5, finished: at(0.46) }),
      mk({ ol: '/works/OL17202418W', title: 'Station Eleven', author: 'Emily St. John Mandel', year: 2014, pages: 352, cover: 7369961, shelf: 'done', rating: 4, finished: at(0.57) }),
      mk({ ol: '/works/OL20150260W', title: 'Normal People', author: 'Sally Rooney', year: 2018, pages: 304, cover: 8794265, shelf: 'done', rating: 3, finished: at(0.68) }),
      mk({ ol: '/works/OL25344431W', title: 'Lessons in Chemistry', author: 'Bonnie Garmus', year: 2022, pages: 464, cover: 12725772, shelf: 'done', rating: 4, finished: at(0.8) }),
      mk({ ol: '/works/OL26004554W', title: 'Tomorrow, and Tomorrow, and Tomorrow', author: 'Gabrielle Zevin', year: 2022, pages: 460, cover: 12859975, shelf: 'done', rating: 5, finished: at(0.93) }),
      mk({ ol: '/works/OL82563W', title: 'Harry Potter and the Philosopher’s Stone', author: 'J. K. Rowling', year: 1997, pages: 302, cover: 15155833, shelf: 'done', rating: 4, finished: new Date(y - 1, 10, 14).getTime() })
    ]
  }

  async function load() {
    let rows
    try { rows = await ctx.store.list() } catch (e) { showError(e); return }
    books.clear(); goals.clear()
    let seeded = false
    for (const r of rows || []) {
      const k = String(r?.key || ''), v = r?.value
      if (k === 'meta' && v?.seeded) seeded = true
      else if (k.startsWith('book:') && v && v.id && v.title) books.set(v.id, v)
      else if (k.startsWith('goal:') && v && Number(v.target) > 0) goals.set(Number(k.slice(5)), Number(v.target))
    }
    if (!seeded && !books.size) {
      for (const b of samples()) books.set(b.id, b)
      Promise.all([ctx.store.put('meta', { seeded: true }), ...[...books.values()].map((b) => ctx.store.put('book:' + b.id, b))]).catch(() => {})
    } else if (!seeded) ctx.store.put('meta', { seeded: true }).catch(() => {})
    loaded = true
    paint(true)
  }

  function showError(e) {
    scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">Reading list</div><h1>Your books</h1></div></div>
<div class="err" style="margin-top:24px"><b>Your shelves didn’t load</b><p>${esc(e?.message || 'Something went wrong while reading your saved books.')}</p><button class="pbtn" data-act="reload">${ic(I.retry)}Retry</button></div>`
  }

  // ───────────────────────── main view ─────────────────────────
  function paceHTML(done, target) {
    const y = year(), now = new Date()
    const start = new Date(y, 0, 1), end = new Date(y + 1, 0, 1)
    const expected = target * ((now - start) / (end - start))
    if (done >= target) return `<div class="pace win">${ic(I.spark)}<b>Goal reached</b> · ${plural(done - target, 'book', 'books')} over</div>`
    const left = target - done
    if (!done) return `<div class="pace">${ic(I.open)}<b>Your shelf starts here</b> · ${left} to go</div>`
    const diff = done - expected
    const tail = diff >= 0.5 ? `<b>Ahead of pace</b>` : diff > -1 ? `<b>On track</b>` : `<b>${plural(Math.ceil(-diff), 'book', 'books')} behind</b>`
    return `<div class="pace">${ic(I.flame)}${tail} · ${left} to go</div>`
  }

  function shelfHTML(done, target) {
    const w = Math.max(220, (app.clientWidth || 360) - 68)
    const empty = !done.length
    const ghostW = 17
    const widths = done.map((b) => clamp(Math.round(13 + (Number(b.pages) || 300) / 60), 15, 26))
    const ghosts = Math.max(0, target - done.length)
    // only keep room for a "+N" counter when everything will not fit
    const total = widths.reduce((s, x) => s + x + 3, 0) + ghosts * (ghostW + 3)
    const room = total <= w ? w : w - 40
    const spines = []
    let used = 0
    done.forEach((b, i) => {
      const sw = widths[i]
      if (used + sw + 3 > room || spines.length < i) return
      used += sw + 3
      const sh = 66 + (hash(b.id + b.title) % 26)
      const c1 = CLOTH[hash(b.title + '|' + b.author) % CLOTH.length]
      spines.push(`<span class="sp${b.id === popId ? ' pop' : ''}" data-open="${esc(b.id)}" role="button" aria-label="${esc(b.title)}" style="width:${sw}px;height:${sh}px;--c1:${c1};--c2:${mix(c1, '#000000', 0.35)}"></span>`)
    })
    let ghostHTML = '', g = 0
    while (g < ghosts && used + ghostW + 3 <= room) { ghostHTML += `<span class="sp ghost" style="width:${ghostW}px;height:${(empty ? 34 : 68) + ((g * 7) % (empty ? 14 : 16))}px"></span>`; used += ghostW + 3; g++ }
    const more = done.length - spines.length + (ghosts - g)
    return `<div class="shelf">${spines.join('')}${ghostHTML}${more > 0 ? `<span class="more">+${more}</span>` : ''}${empty ? '<span class="lone">Every book you finish lands on this shelf</span>' : ''}</div>`
  }

  function emptyHTML(kind) {
    if (kind === 'reading') {
      const nx = sorted('want').slice(0, 3)
      return `<div class="empty"><div class="art">${ic(I.open)}</div><b>Nothing on the go</b><p>${nx.length ? 'Pick your next read and track it page by page.' : 'Find a book and start tracking it page by page.'}</p>
${nx.length ? `<div class="mini">${nx.map((b) => `<button data-start="${esc(b.id)}" aria-label="Start ${esc(b.title)}">${coverHTML(b, 's-sm')}</button>`).join('')}</div>` : ''}
<div class="btns"><button class="pbtn" data-act="search">${ic(I.search)}Find a book</button></div></div>`
    }
    if (kind === 'want') return `<div class="empty"><div class="art">${ic(I.book)}</div><b>Your next great read</b><p>Search millions of books on Open Library, or browse what people are reading this week.</p>
<div class="btns"><button class="pbtn" data-act="search">${ic(I.search)}Search books</button><button class="gbtn" data-act="trending">${ic(I.trend)}Trending</button></div></div>`
    return `<div class="empty"><div class="art">${ic(I.star)}</div><b>No finished books yet</b><p>Books you finish land here with your rating — and on your shelf for the year.</p>
<div class="btns"><button class="gbtn" data-act="search">${ic(I.plus)}Add one you’ve read</button></div></div>`
  }

  function readingCard(b, i) {
    const pages = Number(b.pages) || 0
    const pct = pages ? clamp(Math.round((b.page / pages) * 100), 0, 100) : 0
    const left = pages ? Math.max(0, pages - (b.page || 0)) : 0
    return `<div class="rd" style="--i:${i}">
<button data-open="${esc(b.id)}" aria-label="Open ${esc(b.title)}">${coverHTML(b, 's-md')}</button>
<div class="body"><button class="open" data-open="${esc(b.id)}"><div class="ttl">${esc(b.title)}</div><div class="au">${esc(b.author || 'Unknown author')}</div></button>
<div class="bar"><i style="width:${pct}%"></i></div>
<div class="pg">${pages ? `<b>${pct}%</b><span>p. ${nf.format(b.page || 0)}</span><span class="r">${left ? `${nf.format(left)} left` : 'Last page!'}</span>` : `<span>p. ${nf.format(b.page || 0)}</span><span class="r">Add the page count</span>`}</div>
<div class="acts"><button class="chip ac" data-plus="${esc(b.id)}">${ic(I.plus)}10 pages</button><button class="chip okc" data-finish="${esc(b.id)}">${ic(I.check)}Finished</button></div></div></div>`
  }

  function paneHTML() {
    if (tab === 'reading') {
      const l = sorted('reading')
      return l.length ? `<div class="list${animate ? ' stag' : ''}">${l.map(readingCard).join('')}</div>` : emptyHTML('reading')
    }
    if (tab === 'want') {
      const l = sorted('want')
      if (!l.length) return emptyHTML('want')
      return `<div class="grid${animate ? ' stag' : ''}"><button class="gi addt" data-act="search" style="--i:0"><div class="cv s-grid">${ic(I.plus)}</div><div class="gt">Add a book</div><div class="ga">Search Open Library</div></button>
${l.map((b, i) => `<button class="gi" data-open="${esc(b.id)}" style="--i:${i + 1}">${coverHTML(b, 's-grid')}<div class="gt">${esc(b.title)}</div><div class="ga">${esc(b.author || '')}</div></button>`).join('')}</div>`
    }
    const l = sorted('done')
    if (!l.length) return emptyHTML('done')
    const groups = new Map()
    for (const b of l) { const y = b.finished ? new Date(b.finished).getFullYear() : 0; if (!groups.has(y)) groups.set(y, []); groups.get(y).push(b) }
    let h = ''
    for (const [y, list] of groups) {
      const pg = list.reduce((s, b) => s + (Number(b.pages) || 0), 0)
      h += `<div class="yh"><b>${y || 'Earlier'}</b><span>${plural(list.length, 'book', 'books')}${pg ? ' · ' + nf.format(pg) + ' pages' : ''}</span></div>
<div class="card${animate ? ' stag' : ''}">${list.map((b, i) => `<button class="fr" data-open="${esc(b.id)}" style="--i:${i}">${coverHTML(b, 's-xs')}<div class="body"><div class="ttl">${esc(b.title)}</div><div class="au">${esc(b.author || '')}</div><div class="meta">${stars(b.rating || 0)}${b.finished ? `<span>${(y === year() ? fmtDate : fmtDateY).format(new Date(b.finished))}</span>` : ''}</div></div></button>`).join('')}</div>`
    }
    return h
  }

  let animate = true, firstPaint = true
  function paint(anim) {
    animate = anim && !reduced
    const y = year()
    const target = goalOf(y)
    const done = doneIn(y)
    const cR = byShelf('reading').length, cW = byShelf('want').length, cD = byShelf('done').length
    const st = scroller.scrollTop
    const subBits = []
    if (cR) subBits.push(`${cR} reading`)
    if (cW) subBits.push(`${cW} up next`)
    if (cD || cR || cW) subBits.push(`${plural(cD, 'book', 'books')} read`)
    else subBits.push('Add a book to get started')
    scroller.innerHTML = `
<div class="hd"><div class="t"><div class="eyebrow">Reading list</div><h1>Your books</h1><div class="sub">${subBits.join(' · ')}</div></div>
<button class="sbtn" data-act="search" aria-label="Search books">${ic(I.search)}</button></div>
${hasSamples() ? `<div class="banner">${ic(I.spark)}<span>These are sample books — tap around, then make it yours.</span><button data-act="clear">Clear</button></div>` : ''}
<div class="goal" data-act="goal" role="button" tabindex="0" aria-label="Reading goal">
<div class="row"><span class="big" data-n>${nf.format(shownDone)}</span><span class="of">of ${nf.format(target)} books</span><span class="yr">${y} goal</span></div>
${paceHTML(done.length, target)}
${shelfHTML(done, target)}</div>
<div class="tabs" role="tablist">${['reading', 'want', 'done'].map((s) => `<button role="tab" data-tab="${s}" class="${tab === s ? 'on' : ''}" aria-selected="${tab === s}">${SHELF[s]}<small>${s === 'reading' ? cR : s === 'want' ? cW : cD}</small></button>`).join('')}</div>
<div class="pane">${paneHTML()}</div>`
    if (!anim) scroller.scrollTop = st
    const from = shownDone
    shownDone = done.length
    tweenNum(scroller.querySelector('[data-n]'), firstPaint ? 0 : from, done.length)
    firstPaint = false
    popId = null
  }

  // ───────────────────────── actions ─────────────────────────
  function setTab(s) {
    if (tab === s) return
    tab = s
    try { ctx.setState({ tab: s }) } catch {}
    const tabsEl = scroller.querySelector('.tabs')
    paint(true)
    // keep the tabs where they were instead of jumping back to the top
    const t = scroller.querySelector('.tabs')
    if (tabsEl && t) scroller.scrollTop = Math.min(scroller.scrollTop, t.offsetTop - 8)
  }
  function addPages(id, n) {
    const b = books.get(id)
    if (!b) return
    const pages = Number(b.pages) || 0
    const next = pages ? Math.min(pages, (b.page || 0) + n) : (b.page || 0) + n
    if (pages && next >= pages) { finish(id); return }
    save({ ...b, page: next })
    paint(false)
  }
  function finish(id, fromEl) {
    const b = books.get(id)
    if (!b) return
    const y = year()
    const before = doneIn(y).length
    const nb = { ...b, shelf: 'done', page: Number(b.pages) || b.page || 0, finished: Date.now(), started: b.started || Date.now() }
    save(nb)
    popId = id
    paint(false)
    const goalHit = before < goalOf(y) && before + 1 >= goalOf(y)
    const sp = scroller.querySelector(`.sp[data-open="${CSS.escape(id)}"]`)
    const r = (sp || fromEl)?.getBoundingClientRect?.(), ar = app.getBoundingClientRect()
    confetti(r ? r.left - ar.left + r.width / 2 : ar.width / 2, r ? r.top - ar.top : ar.height * 0.3, goalHit)
    if (goalHit) toast(`${y} goal reached — ${goalOf(y)} books!`)
    later(() => openRate(id), reduced ? 0 : 650)
  }
  function moveTo(id, shelf) {
    const b = books.get(id)
    if (!b || b.shelf === shelf) return
    if (shelf === 'done') { closeSheet(); finish(id); return }
    const nb = { ...b, shelf }
    if (shelf === 'reading') { nb.started = Date.now(); if ((Number(b.pages) || 0) && b.page >= b.pages) nb.page = 0; nb.finished = null }
    if (shelf === 'want') { nb.finished = null; nb.page = 0 }
    save(nb)
    paint(false)
  }
  function removeBook(id) {
    const b = books.get(id)
    if (!b) return
    drop(id)
    closeSheet()
    paint(false)
    toast(`Removed “${b.title.length > 22 ? b.title.slice(0, 21) + '…' : b.title}”`, 'Undo', () => { save(b); paint(false) })
  }
  function clearSamples() {
    const gone = [...books.values()].filter((b) => b.sample)
    for (const b of gone) drop(b.id)
    paint(true)
    toast('Samples cleared', 'Undo', () => { for (const b of gone) save(b); paint(true) })
  }
  function addFromDoc(d, shelf) {
    const b = docToBook(d)
    if (books.has(b.id)) { toast(`Already on ${SHELF[books.get(b.id).shelf]}`); return books.get(b.id) }
    const nb = { ...b, shelf, added: Date.now(), started: shelf === 'reading' ? Date.now() : null, finished: shelf === 'done' ? Date.now() : null, page: shelf === 'done' ? b.pages || 0 : 0, rating: 0 }
    save(nb)
    paint(false)
    return nb
  }

  scroller.addEventListener('click', (e) => {
    const el = e.target.closest('[data-tab],[data-plus],[data-finish],[data-start],[data-open],[data-act]')
    if (!el) return
    const d = el.dataset
    if (d.tab) return setTab(d.tab)
    if (d.plus) return addPages(d.plus, 10)
    if (d.finish) return finish(d.finish, el)
    if (d.start) { moveTo(d.start, 'reading'); return }
    if (d.open) return openBook(d.open)
    if (d.act === 'search') return openSearch('')
    if (d.act === 'trending') return openSearch('')
    if (d.act === 'goal') return openGoal()
    if (d.act === 'clear') return clearSamples()
    if (d.act === 'reload') { scroller.innerHTML = '<div class="sk" style="height:200px;margin-top:20px;border-radius:22px"></div>'; load() }
  })

  scroller.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.goal')) { e.preventDefault(); openGoal() } })

  // ───────────────────────── Open Library ─────────────────────────
  const FIELDS = 'key,title,author_name,first_publish_year,cover_i,number_of_pages_median,edition_count'
  async function ol(url, cacheSeconds) {
    if (!ctx.data?.http) throw new Error('Network access isn’t available here.')
    const r = await ctx.data.http({ url, cacheSeconds })
    if (!r || r.status < 200 || r.status >= 300) throw new Error(r?.status ? `Open Library answered ${r.status}. Try again in a moment.` : 'No answer from Open Library.')
    if (!r.data) throw new Error('Open Library sent something unexpected.')
    return r.data
  }
  function docToBook(d) {
    const ol = String(d.key || '')
    const id = ol.startsWith('/works/') ? ol.slice(7) : 'm' + uid()
    return { id, ol: ol || null, title: String(d.title || 'Untitled').slice(0, 200), author: (d.author_name || []).slice(0, 2).join(', ').slice(0, 120), year: d.first_publish_year || null, pages: d.number_of_pages_median || null, cover: d.cover_i || null }
  }

  // ───────────────────────── sheets ─────────────────────────
  let sheet = null, closeT = 0
  function openSheet(kind, headHTML, bodyHTML, tall = false) {
    clearTimeout(closeT)
    sheet = { kind }
    shead.innerHTML = headHTML
    shead.style.display = headHTML ? '' : 'none'
    sbody.innerHTML = bodyHTML
    sbody.scrollTop = 0
    panel.classList.toggle('tall', tall)
    panel.style.transform = ''
    layer.classList.add('show')
    layer.setAttribute('aria-hidden', 'false')
    void layer.offsetHeight // commit the closed position so the slide-up transitions
    layer.classList.add('open')
  }
  function closeSheet() {
    if (!layer.classList.contains('show')) return
    const was = sheet
    sheet = null
    searchTok++
    layer.classList.remove('open')
    panel.style.transform = ''
    layer.setAttribute('aria-hidden', 'true')
    try { document.activeElement?.blur?.() } catch {}
    closeT = setTimeout(() => { layer.classList.remove('show'); if (!sheet) { sbody.innerHTML = ''; shead.innerHTML = '' } }, reduced ? 0 : 320)
    if (was?.kind === 'book' && was.dirty) paint(false)
  }
  cleanups.push(() => clearTimeout(closeT))

  // book sheet — a book in the library, or a search result preview (doc)
  const aboutCache = new Map()
  function openBook(id, doc = null) {
    const b = id ? books.get(id) : docToBook(doc)
    if (!b) return
    const inLib = !!(id && books.has(id))
    const pages = Number(b.pages) || 0
    const facts = [b.year, pages ? `${nf.format(pages)} pages` : '', inLib && b.added ? `added ${fmtDate.format(new Date(b.added))}` : ''].filter(Boolean).join(' · ')
    let body = `<div class="bk">${coverHTML(b, 's-lg', 'L')}<div class="t"><div class="ttl">${esc(b.title)}</div><div class="au">${esc(b.author || 'Unknown author')}</div><div class="facts">${esc(facts)}</div>${inLib && b.shelf === 'done' && b.rating ? `<div style="margin-top:8px">${stars(b.rating)}</div>` : ''}</div></div>`
    if (inLib) {
      body += `<div class="lbl">Shelf</div><div class="seg" data-shelfseg>${['want', 'reading', 'done'].map((s) => `<button data-shelf="${s}" class="${b.shelf === s ? 'on' : ''} ${s}">${SHELF[s]}</button>`).join('')}</div>`
      if (b.shelf === 'reading') {
        const pct = pages ? Math.round(((b.page || 0) / pages) * 100) : 0
        body += `<div class="lbl">Progress <span data-pct style="margin-left:auto;color:var(--ac)">${pages ? pct + '%' : ''}</span></div>
<div class="prog">${pages ? `<input type="range" min="0" max="${pages}" step="1" value="${b.page || 0}" style="--p:${pct}%" data-range aria-label="Current page">` : ''}
<div class="num"><span>p.</span><input data-page type="number" inputmode="numeric" min="0" value="${b.page || 0}" aria-label="Current page"><span>of</span><input data-pages type="number" inputmode="numeric" min="1" value="${pages || ''}" placeholder="?" aria-label="Total pages"></div></div>`
      }
      if (b.shelf === 'done') body += `<div class="lbl">Your rating</div><div class="rate" data-rate>${[1, 2, 3, 4, 5].map((i) => `<button data-star="${i}" class="${i <= (b.rating || 0) ? 'on' : ''}" aria-label="${i} star${i > 1 ? 's' : ''}">${ic(I.star)}</button>`).join('')}</div>`
    }
    body += b.ol ? `<div class="lbl">About this book</div><div data-about>${aboutCache.has(b.ol) ? aboutHTML(aboutCache.get(b.ol)) : '<div class="sk" style="height:14px;margin:6px 0"></div><div class="sk" style="height:14px;margin:6px 0"></div><div class="sk" style="height:14px;width:60%;margin:6px 0"></div>'}</div>` : ''
    if (inLib) body += `<button class="delb" data-del>${ic(I.trash)}Remove from my books</button>`
    else body += `<div class="stack"><button class="pbtn" data-addas="want">${ic(I.plus)}Add to Up next</button><div class="sact" style="margin-top:0"><button class="gbtn" data-addas="reading">${ic(I.open)}Reading now</button><button class="gbtn" data-addas="done">${ic(I.check)}Already read</button></div></div>`
    openSheet('book', '', body, false)
    sheet.id = b.id; sheet.doc = doc; sheet.back = doc ? lastSearch : null
    if (b.ol && !aboutCache.has(b.ol)) loadAbout(b.ol)
  }
  function aboutHTML(a) {
    if (a.err) return `<div class="about" style="color:var(--mu)">Couldn’t load the description. <button class="link" data-about-retry>Retry</button></div>`
    if (!a.text) return `<div class="about" style="color:var(--mu)">Open Library has no description for this one yet.</div>`
    const long = a.text.length > 320
    return `<div class="about${long ? ' clip' : ''}">${esc(a.text)}</div>${long ? '<button class="link" data-more>Read more</button>' : ''}`
  }
  async function loadAbout(key) {
    const tok = sheet
    let a
    try {
      const d = await ol(`https://openlibrary.org${key}.json`, 86400)
      let t = typeof d.description === 'string' ? d.description : d.description?.value || ''
      t = t.replace(/\r/g, '').replace(/\(\[source\]\[\d+\]\)[\s\S]*$/, '').replace(/-{3,}[\s\S]*$/, '').replace(/\[([^\]]+)\]\[\d+\]/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim()
      a = { text: t.slice(0, 2400) }
      aboutCache.set(key, a)
    } catch (e) { a = { err: true } }
    if (sheet !== tok || !sheet) return
    const el = sbody.querySelector('[data-about]')
    if (el) el.innerHTML = aboutHTML(a)
  }

  function openRate(id) {
    const b = books.get(id)
    if (!b || sheet) return
    openSheet('rate', '', `<div style="text-align:center;padding:4px 0 6px">
<div style="display:flex;justify-content:center;margin-bottom:14px">${coverHTML(b, 's-md')}</div>
<div class="eyebrow" style="color:var(--ok)">Finished · ${fmtDate.format(new Date())}</div>
<div class="ttl" style="font-size:22px;margin:6px auto 2px;max-width:290px!important">${esc(b.title)}</div>
<div class="au">${esc(b.author || '')}</div>
<div class="lbl" style="justify-content:center;margin-top:20px">How was it?</div>
<div class="rate" data-rate style="justify-content:center">${[1, 2, 3, 4, 5].map((i) => `<button data-star="${i}" aria-label="${i} star${i > 1 ? 's' : ''}">${ic(I.star)}</button>`).join('')}</div>
<button class="link" data-close style="margin-top:12px">Maybe later</button></div>`)
    sheet.id = id
  }

  function openGoal() {
    const y = year()
    let t = goalOf(y)
    const done = doneIn(y).length
    const body = () => `<div style="text-align:center;padding:6px 0 4px"><div class="eyebrow">${y} reading goal</div>
<div style="display:flex;align-items:center;justify-content:center;gap:18px;margin:16px 0 6px">
<button class="gbtn" data-gstep="-1" style="width:52px;padding:0;justify-content:center" aria-label="Fewer">${ic(I.minus)}</button>
<div style="min-width:110px"><div class="serif" style="font-size:54px;font-weight:700;line-height:1" data-gv>${t}</div><div style="color:var(--mu);font-weight:600;font-size:14px;margin-top:4px">books this year</div></div>
<button class="gbtn" data-gstep="1" style="width:52px;padding:0;justify-content:center" aria-label="More">${ic(I.plus)}</button></div>
<div style="color:var(--mu);font-size:13.5px;font-weight:600" data-gp>${goalPace(t, done)}</div>
<div class="tries" style="justify-content:center;margin-top:16px">${[6, 12, 24, 52].map((n) => `<button data-gset="${n}">${n === 52 ? '52 · one a week' : n === 12 ? '12 · one a month' : n}</button>`).join('')}</div>
<div class="sact"><button class="pbtn" data-gsave style="justify-content:center">Save goal</button></div></div>`
    openSheet('goal', '', body())
    sheet.t = t
  }
  function goalPace(t, done) {
    const left = Math.max(0, t - done)
    if (!left) return `You’ve already read ${plural(done, 'book', 'books')} — goal met.`
    const now = new Date(), end = new Date(now.getFullYear() + 1, 0, 1)
    const weeks = Math.max(1, (end - now) / (7 * D))
    return `${plural(left, 'book', 'books')} to go · about ${(left / weeks * 4.345).toFixed(1).replace(/\.0$/, '')} a month`
  }

  // search sheet
  let searchTok = 0, debT = 0, lastSearch = '', trendCache = null
  cleanups.push(() => clearTimeout(debT))
  const TRIES = ['Ursula K. Le Guin', 'Murakami', 'Sapiens', 'Agatha Christie', 'Brandon Sanderson']
  function openSearch(q) {
    openSheet('search', `<div class="sfield">${ic(I.search)}<input data-q type="search" inputmode="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Title, author or ISBN" value="${esc(q)}" aria-label="Search books"><button data-qclear aria-label="Clear" style="${q ? '' : 'visibility:hidden'}">${ic(I.x)}</button></div>`, '<div data-results></div>', true)
    const inp = shead.querySelector('[data-q]')
    if (q) runSearch(q); else showIdle()
    later(() => { if (sheet?.kind === 'search' && !q) try { inp.focus({ preventScroll: true }) } catch {} }, 360)
  }
  const resultsEl = () => sbody.querySelector('[data-results]')
  const skRows = (n) => Array.from({ length: n }, () => `<div class="res"><div class="sk" style="width:52px;height:78px;border-radius:6px;flex:none"></div><div style="flex:1"><div class="sk" style="height:15px;width:70%"></div><div class="sk" style="height:12px;width:45%;margin-top:8px"></div><div class="sk" style="height:11px;width:30%;margin-top:8px"></div></div></div>`).join('')
  function resRow(d) {
    const b = docToBook(d)
    const have = books.get(b.id)
    const facts = [b.year, b.pages ? `${nf.format(b.pages)} pages` : '', d.edition_count > 1 ? `${nf.format(d.edition_count)} editions` : ''].filter(Boolean).join(' · ')
    return `<div class="res"><button class="open" data-pick="${esc(d.key)}">${coverHTML(b, 's-sm')}<div class="body"><div class="ttl">${esc(b.title)}</div><div class="au">${esc(b.author || 'Unknown author')}</div><div class="facts">${esc(facts)}</div></div></button>
${have ? `<span class="have">${ic(I.check)}${SHELF[have.shelf]}</span>` : `<button class="add" data-quick="${esc(d.key)}" aria-label="Add ${esc(b.title)} to Up next">${ic(I.plus)}</button>`}</div>`
  }
  let docs = new Map()
  function remember(list) { for (const d of list) if (d?.key) docs.set(d.key, d) }
  async function showIdle() {
    const tok = ++searchTok
    lastSearch = ''
    const el = resultsEl()
    if (!el) return
    const head = `<div class="lbl" style="margin-top:4px">Try</div><div class="tries">${TRIES.map((t) => `<button data-try="${esc(t)}">${esc(t)}</button>`).join('')}</div>
<div class="lbl">${ic(I.trend)}Trending on Open Library this week</div>`
    if (trendCache) { el.innerHTML = head + trendCache.map(resRow).join('') + credit(); return }
    el.innerHTML = head + skRows(5)
    try {
      const d = await ol(`https://openlibrary.org/trending/weekly.json?limit=12&fields=${FIELDS}`, 3600)
      const list = (d.works || []).filter((w) => w && w.key && w.title).slice(0, 12)
      remember(list)
      trendCache = list
      if (tok !== searchTok) return
      resultsEl().innerHTML = head + (list.length ? list.map(resRow).join('') : '<div class="about" style="color:var(--mu);padding:8px 0">Nothing trending right now — try a search.</div>') + credit()
    } catch (e) {
      if (tok !== searchTok || !resultsEl()) return
      resultsEl().innerHTML = head + errBox(e, 'trend')
    }
  }
  const credit = () => '<div class="credit">Book data and covers from Open Library</div>'
  const errBox = (e, what) => `<div class="err" style="box-shadow:none;background:var(--bg);margin-top:4px"><b>Couldn’t reach Open Library</b><p>${esc(e?.message || 'Check your connection and try again.')}</p><button class="pbtn" data-retry="${what}">${ic(I.retry)}Retry</button></div>`
  async function runSearch(q) {
    q = q.trim()
    const tok = ++searchTok
    lastSearch = q
    const el = resultsEl()
    if (!el) return
    el.innerHTML = `<div class="lbl" style="margin-top:4px">Searching…</div>` + skRows(6)
    try {
      const d = await ol(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=20&fields=${FIELDS}`, 900)
      if (tok !== searchTok || !resultsEl()) return
      const list = (d.docs || []).filter((w) => w && w.key && w.title)
      remember(list)
      const n = Number(d.numFound) || list.length
      resultsEl().innerHTML = list.length
        ? `<div class="lbl" style="margin-top:4px">${n > list.length ? `Top ${list.length} of ${nf.format(n)} results` : plural(list.length, 'result', 'results')}</div>${list.map(resRow).join('')}${credit()}`
        : `<div class="empty" style="box-shadow:none;background:var(--bg);margin-top:6px"><div class="art">${ic(I.search)}</div><b>No books found</b><p>Nothing on Open Library matches “${esc(q)}”. Check the spelling, or add it by hand.</p><div class="btns"><button class="gbtn" data-manual>${ic(I.plus)}Add “${esc(q.length > 24 ? q.slice(0, 23) + '…' : q)}”</button></div></div>`
    } catch (e) {
      if (tok !== searchTok || !resultsEl()) return
      resultsEl().innerHTML = errBox(e, 'search')
    }
  }

  shead.addEventListener('input', (e) => {
    if (!e.target.matches('[data-q]')) return
    const q = e.target.value
    shead.querySelector('[data-qclear]').style.visibility = q ? '' : 'hidden'
    clearTimeout(debT)
    if (q.trim().length < 2) { if (lastSearch) showIdle(); return }
    debT = setTimeout(() => runSearch(q), 450)
  })
  shead.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-q]')) { e.preventDefault(); clearTimeout(debT); const q = e.target.value; if (q.trim().length >= 1) runSearch(q); try { e.target.blur() } catch {} }
  })
  shead.addEventListener('click', (e) => {
    if (e.target.closest('[data-qclear]')) { const inp = shead.querySelector('[data-q]'); inp.value = ''; e.target.closest('[data-qclear]').style.visibility = 'hidden'; showIdle(); try { inp.focus() } catch {} }
  })

  sbody.addEventListener('input', (e) => {
    if (sheet?.kind !== 'book') return
    const b = books.get(sheet.id)
    if (!b) return
    const pages = Number(b.pages) || 0
    if (e.target.matches('[data-range]')) {
      const v = Number(e.target.value) || 0
      e.target.style.setProperty('--p', `${pages ? (v / pages) * 100 : 0}%`)
      const pi = sbody.querySelector('[data-page]'); if (pi) pi.value = v
      const pc = sbody.querySelector('[data-pct]'); if (pc) pc.textContent = pages ? Math.round((v / pages) * 100) + '%' : ''
    }
  })
  sbody.addEventListener('change', (e) => {
    if (sheet?.kind !== 'book') return
    const b = books.get(sheet.id)
    if (!b) return
    if (e.target.matches('[data-range],[data-page]')) {
      const pages = Number(b.pages) || 0
      let v = Math.max(0, Math.round(Number(e.target.value) || 0))
      if (pages) v = Math.min(pages, v)
      if (pages && v >= pages && b.page < pages) { closeSheet(); finish(b.id); return }
      save({ ...b, page: v }); sheet.dirty = true
      const r = sbody.querySelector('[data-range]'); if (r) { r.value = v; r.style.setProperty('--p', `${pages ? (v / pages) * 100 : 0}%`) }
      const pi = sbody.querySelector('[data-page]'); if (pi) pi.value = v
    }
    if (e.target.matches('[data-pages]')) {
      const n = Math.round(Number(e.target.value) || 0)
      if (n > 0 && n < 20000) { save({ ...b, pages: n, page: Math.min(b.page || 0, n) }); sheet.dirty = true; openBook(b.id); sheet.dirty = true }
    }
  })

  sbody.addEventListener('click', (e) => {
    const el = e.target.closest('button')
    if (!el || !sheet) return
    const d = el.dataset
    // search results
    if (d.try) { const inp = shead.querySelector('[data-q]'); if (inp) { inp.value = d.try; shead.querySelector('[data-qclear]').style.visibility = '' } runSearch(d.try); return }
    if (d.retry) { if (d.retry === 'trend') showIdle(); else runSearch(lastSearch); return }
    if (d.quick) {
      const doc = docs.get(d.quick); if (!doc) return
      addFromDoc(doc, 'want')
      el.outerHTML = `<span class="have">${ic(I.check)}Up next</span>`
      toast(`Added to Up next`)
      return
    }
    if (d.pick) { const doc = docs.get(d.pick); if (!doc) return; const id = docToBook(doc).id; if (books.has(id)) openBook(id); else openBook(null, doc); return }
    if (d.manual) {
      const q = lastSearch
      const b = { id: 'm' + uid(), ol: null, title: q.slice(0, 200), author: '', year: null, pages: null, cover: null, shelf: 'want', page: 0, rating: 0, added: Date.now(), started: null, finished: null }
      save(b); paint(false); closeSheet(); toast(`Added “${q.length > 22 ? q.slice(0, 21) + '…' : q}” to Up next`)
      return
    }
    // book sheet
    if (d.addas && sheet.doc) {
      const nb = addFromDoc(sheet.doc, d.addas)
      if (d.addas === 'done') { closeSheet(); popId = nb.id; paint(false); later(() => openRate(nb.id), 380); return }
      setTab(d.addas)
      closeSheet()
      toast(`Added to ${SHELF[d.addas]}`)
      return
    }
    if (d.shelf) { moveTo(sheet.id, d.shelf); if (d.shelf !== 'done') openBook(sheet.id); return }
    if (d.star) {
      const b = books.get(sheet.id); if (!b) return
      const n = Number(d.star)
      save({ ...b, rating: n === b.rating && sheet.kind === 'book' ? 0 : n })
      sbody.querySelectorAll('[data-star]').forEach((s) => { s.classList.toggle('on', Number(s.dataset.star) <= (books.get(sheet.id).rating || 0)); s.classList.remove('bump') })
      void el.offsetWidth; el.classList.add('bump')
      if (sheet.kind === 'rate') { const r = el.getBoundingClientRect(), ar = app.getBoundingClientRect(); if (n === 5) confetti(r.left - ar.left + r.width / 2, r.top - ar.top, false); later(() => { if (sheet?.kind === 'rate') { closeSheet(); paint(false) } }, 420) }
      else sheet.dirty = true
      return
    }
    if (d.more !== undefined) { sbody.querySelector('.about')?.classList.remove('clip'); el.remove(); return }
    if (d.aboutRetry !== undefined) { const b = books.get(sheet.id) || (sheet.doc && docToBook(sheet.doc)); if (b?.ol) { aboutCache.delete(b.ol); sbody.querySelector('[data-about]').innerHTML = '<div class="sk" style="height:14px;margin:6px 0"></div><div class="sk" style="height:14px;width:60%;margin:6px 0"></div>'; loadAbout(b.ol) } return }
    if (d.del !== undefined) { removeBook(sheet.id); return }
    if (d.close !== undefined) { closeSheet(); paint(false); return }
    // goal sheet
    if (d.gstep || d.gset) {
      sheet.t = clamp(d.gset ? Number(d.gset) : sheet.t + Number(d.gstep), 1, 365)
      sbody.querySelector('[data-gv]').textContent = sheet.t
      sbody.querySelector('[data-gp]').textContent = goalPace(sheet.t, doneIn(year()).length)
      return
    }
    if (d.gsave !== undefined) {
      const y = year(), t = sheet.t
      goals.set(y, t)
      ctx.store.put('goal:' + y, { target: t }).catch(() => toast('Couldn’t save the goal — check your connection'))
      closeSheet(); paint(false)
      if (doneIn(y).length >= t) { const r = scroller.querySelector('.goal')?.getBoundingClientRect(), ar = app.getBoundingClientRect(); confetti(ar.width / 2, r ? r.top - ar.top + 40 : 120, true) }
    }
  })

  let scrimDown = false
  const scrim = layer.querySelector('.scrim')
  scrim.addEventListener('pointerdown', () => { scrimDown = true })
  scrim.addEventListener('click', () => { if (scrimDown) { const k = sheet?.kind; closeSheet(); if (k === 'rate') paint(false) } scrimDown = false })
  // swipe down to dismiss — from the grab bar, or from the sheet body when scrolled to top
  let drag = null
  function dragStart(e, fromBody) {
    if (fromBody && (sbody.scrollTop > 0 || e.target.closest('input,.seg,.rate,button'))) return
    drag = { y: e.clientY, dy: 0, t: performance.now(), id: e.pointerId, fromBody, active: !fromBody }
    if (!fromBody) { panel.classList.add('drag'); try { grab.setPointerCapture(e.pointerId) } catch {} }
  }
  function dragMove(e) {
    if (!drag || e.pointerId !== drag.id) return
    drag.dy = Math.max(0, e.clientY - drag.y)
    if (drag.fromBody && !drag.active) {
      if (drag.dy > 12) { drag.active = true; panel.classList.add('drag'); drag.y = e.clientY; drag.dy = 0 } else return
    }
    panel.style.transform = `translateY(${drag.dy}px)`
  }
  function dragEnd() {
    if (!drag) return
    const d = drag; drag = null
    panel.classList.remove('drag')
    if (!d.active) return
    const v = d.dy / Math.max(1, performance.now() - d.t)
    if (d.dy > 110 || (v > 0.6 && d.dy > 30)) { const k = sheet?.kind; closeSheet(); if (k === 'rate') paint(false) }
    else panel.style.transform = ''
  }
  grab.addEventListener('pointerdown', (e) => dragStart(e, false))
  sbody.addEventListener('pointerdown', (e) => dragStart(e, true))
  panel.addEventListener('pointermove', dragMove)
  panel.addEventListener('pointerup', dragEnd)
  panel.addEventListener('pointercancel', dragEnd)
  const onKey = (e) => { if (e.key === 'Escape' && layer.classList.contains('show')) closeSheet() }
  document.addEventListener('keydown', onKey)
  cleanups.push(() => document.removeEventListener('keydown', onKey))

  // ───────────────────────── go ─────────────────────────
  await load()
}
