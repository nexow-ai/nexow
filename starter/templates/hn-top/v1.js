// nexow:mobile-ready
// Hacker News — Top / New / Best / Ask / Show front pages with threaded discussions.
//
// DATA   Hacker News Firebase API (keyless) through ctx.data.http only:
//          /v0/<feed>stories.json   -> up to 500 ids, ranked
//          /v0/item/<id>.json       -> one story or comment
//        Stories load 20 at a time (bounded concurrency); comment threads load lazily:
//        the first top-level comments + their direct replies, then "Show N replies" on demand.
// STORAGE ctx.store  saved:<id> -> { id, title, url, by, score, descendants, time, type, savedAt }
//                    one key per saved story (merge-friendly, tiny).
//         ctx.state  { feed, view, read:[ids] (capped), tip } — UI prefs only.
// Links are plain <a href target=_blank>; the host intercepts them and opens the page.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('hnx')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })

  const API = 'https://hacker-news.firebaseio.com/v0'
  const FEEDS = [
    { id: 'top', label: 'Top', path: 'topstories' },
    { id: 'new', label: 'New', path: 'newstories' },
    { id: 'best', label: 'Best', path: 'beststories' },
    { id: 'ask', label: 'Ask', path: 'askstories' },
    { id: 'show', label: 'Show', path: 'showstories' }
  ]
  const PAGE = 20
  const READ_CAP = 300
  const RAILS = ['var(--ac)', '#e3a21a', '#22a39a', '#6d6fd6', '#d1468f', '#4f9de0']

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

  // ───────────────────────── shell (paint before any await) ─────────────────────────
  root.innerHTML = `<style>${css()}</style><div id="hnx-app">
  <header class="hd">
    <div class="hd-row">
      <div class="logo" aria-hidden="true"><span>&gt;_</span></div>
      <div class="hd-t">
        <div class="hd-title">Hacker News</div>
        <div class="hd-sub mono" data-r="sub">Loading the front page…</div>
      </div>
      <button class="ib" data-act="saved" aria-label="Saved stories">
        <svg viewBox="0 0 24 24" width="22" height="22"><path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4-6.5 4v-16a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>
        <span class="badge mono" data-r="badge"></span>
      </button>
      <button class="ib" data-act="refresh" aria-label="Refresh">
        <svg viewBox="0 0 24 24" width="21" height="21"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
    </div>
    <nav class="tabs" data-r="tabs" role="tablist">
      <span class="tind" data-r="tind"></span>
      ${FEEDS.map((f) => `<button class="tab" role="tab" data-feed="${f.id}">${f.label}</button>`).join('')}
    </nav>
    <div class="svhead" data-r="svhead">
      <button class="back" data-act="back" aria-label="Back to stories">
        <svg viewBox="0 0 24 24" width="20" height="20"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <span>Stories</span>
      </button>
      <div class="svtitle">Saved</div>
    </div>
  </header>
  <main class="scroll" data-r="scroll">
    <div class="ptr" data-r="ptr"><svg viewBox="0 0 24 24" width="18" height="18"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
    <div data-r="list">${skeleton()}</div>
  </main>
  <div class="layer" data-r="layer" aria-hidden="true">
    <div class="scrim" data-r="scrim"></div>
    <section class="sheet" role="dialog" aria-label="Discussion" data-r="sheet">
      <div class="sh-top" data-r="shtop">
        <div class="grab"></div>
        <div class="sh-bar">
          <button class="ib" data-act="close" aria-label="Close"><svg viewBox="0 0 24 24" width="20" height="20"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button>
          <div class="sh-cap mono" data-r="shcap"></div>
          <button class="ib" data-act="save" aria-label="Save story" data-r="savebtn"><svg viewBox="0 0 24 24" width="21" height="21"><path class="bm" d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4-6.5 4v-16a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg></button>
        </div>
      </div>
      <div class="sh-scroll" data-r="shscroll"><div data-r="thread"></div></div>
    </section>
  </div>
  <div class="toast" data-r="toast"></div>
</div>`
  const app = root.querySelector('#hnx-app')
  const $ = (r) => app.querySelector(`[data-r="${r}"]`)
  const scroller = $('scroll'), listEl = $('list'), sub = $('sub'), layer = $('layer'), sheet = $('sheet')
  const threadEl = $('thread'), shScroll = $('shscroll'), hdEl = app.querySelector('.hd')
  scroller.addEventListener('scroll', () => hdEl.classList.toggle('sc', scroller.scrollTop > 4), { passive: true })
  // overflow:hidden boxes can still be scrolled by scrollIntoView/focus: pin them so the sheet never peeks
  const pin = (el) => el.addEventListener('scroll', () => { if (el.scrollTop || el.scrollLeft) { el.scrollTop = 0; el.scrollLeft = 0 } })
  pin(app); pin(root); pin(sheet); pin(layer)

  function applyVars() {
    const dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const ac = dark ? '#ff7a3d' : '#e5501b'
    const v = {
      '--bg': dark ? mix(bg0, '#ff6a2a', 0.025) : mix(bg0, '#f6efe6', 0.75),
      '--sf': dark ? mix(bg0, '#ffffff', 0.06) : '#ffffff',
      '--sf2': dark ? mix(bg0, '#ffffff', 0.1) : mix('#f6efe6', tx, 0.05),
      '--tx': tx,
      '--mu': mix(tx, dark ? bg0 : '#f6efe6', 0.38),
      '--mu2': mix(tx, dark ? bg0 : '#f6efe6', 0.5),
      '--hair': dark ? mix(bg0, tx, 0.13) : mix('#f6efe6', tx, 0.09),
      '--ac': ac,
      '--ac-ink': dark ? '#1a0b03' : '#ffffff',
      '--ac-soft': dark ? mix(bg0, ac, 0.17) : mix('#ffffff', ac, 0.11),
      '--ac-line': dark ? mix(bg0, ac, 0.4) : mix('#ffffff', ac, 0.3),
      '--shadow': dark ? 'none' : '0 1px 2px rgba(60,30,10,.05), 0 8px 22px rgba(60,30,10,.07)',
      '--border': dark ? `1px solid ${mix(bg0, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(40,20,5,.3)',
      '--sheet': dark ? mix(bg0, '#ffffff', 0.035) : mix(bg0, '#fbf8f4', 0.6),
      '--sk': dark ? mix(bg0, tx, 0.08) : mix('#f6efe6', tx, 0.07),
      '--sk2': dark ? mix(bg0, tx, 0.14) : mix('#f6efe6', '#ffffff', 0.7)
    }
    for (const k in v) app.style.setProperty(k, v[k])
    app.classList.toggle('dark', dark)
  }
  applyVars()
  cleanups.push(ctx.onThemeChange?.(() => applyVars()))

  // ───────────────────────── state ─────────────────────────
  const st = ctx.state || {}
  const ui = {
    feed: FEEDS.some((f) => f.id === st.feed) ? st.feed : 'top',
    view: st.view === 'saved' ? 'saved' : 'feed',
    read: new Set(Array.isArray(st.read) ? st.read.slice(-READ_CAP) : []),
    tip: !!st.tip
  }
  const persist = () => {
    try { ctx.setState?.({ feed: ui.feed, view: ui.view, read: [...ui.read].slice(-READ_CAP), tip: ui.tip }) } catch {}
  }
  const feeds = {} // id -> { ids, items, loadedAt, loading, error, more, token, scrollY }
  FEEDS.forEach((f) => { feeds[f.id] = { ids: null, items: [], loadedAt: 0, loading: false, error: null, more: false, token: 0, scrollY: 0 } })
  const saved = new Map() // id -> record
  let savedReady = false, savedError = null
  let alive = true
  cleanups.push(() => { alive = false })

  // ───────────────────────── helpers ─────────────────────────
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const nf = new Intl.NumberFormat('en-US')
  const nfc = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
  const rtf = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' })
  const dtf = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  const now = () => Date.now() / 1000
  function ago(t) {
    const s = Math.max(0, now() - t)
    if (s < 60) return 'now'
    if (s < 3600) return `${Math.floor(s / 60)}m`
    if (s < 86400) return `${Math.floor(s / 3600)}h`
    if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`
    return dtf.format(new Date(t * 1000))
  }
  function agoLong(t) {
    const s = Math.max(0, now() - t)
    if (s < 60) return 'just now'
    if (s < 3600) return rtf.format(-Math.floor(s / 60), 'minute')
    if (s < 86400) return rtf.format(-Math.floor(s / 3600), 'hour')
    if (s < 86400 * 30) return rtf.format(-Math.floor(s / 86400), 'day')
    return dtf.format(new Date(t * 1000))
  }
  const heroAge = (t) => { const a = ago(t); return a === 'now' ? 'just now' : /^\d+[mhd]$/.test(a) ? `${a} ago` : a }
  const domain = (u) => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return '' } }
  const hnUrl = (id) => `https://news.ycombinator.com/item?id=${id}`
  const kindOf = (it) => /^Ask HN/i.test(it.title || '') ? 'Ask HN' : /^Show HN/i.test(it.title || '') ? 'Show HN' : /^Tell HN/i.test(it.title || '') ? 'Tell HN' : it.type === 'job' ? 'Job' : ''
  const cleanTitle = (t) => String(t || '').replace(/^(Ask|Show|Tell) HN:\s*/i, '')
  const heatOf = (it) => {
    const h = Math.max(0, now() - (it.time || now())) / 3600
    return Math.max(0, (it.score || 1) - 1) / Math.pow(h + 2, 1.5)
  }

  async function getJSON(path, cacheSeconds) {
    let r
    try { r = await ctx.data.http({ url: API + path, cacheSeconds }) } catch (e) { throw new Error(e?.message || 'Network request failed.') }
    if (!r) throw new Error('No response from Hacker News.')
    if (r.status === 429) throw new Error('Hacker News is rate limiting requests. Try again in a minute.')
    if (r.status < 200 || r.status >= 300) throw new Error(`Hacker News answered ${r.status}.`)
    if (r.data === undefined || (r.data === null && r.text && r.text.trim() !== 'null')) throw new Error('Hacker News sent an unreadable answer.')
    return r.data
  }
  const itemMemo = new Map()
  function getItem(id, fresh) {
    const m = itemMemo.get(id)
    if (!fresh && m && Date.now() - m.t < 5 * 60000) return m.p
    const p = getJSON(`/item/${id}.json`, fresh ? 20 : 120).catch((e) => { if (itemMemo.get(id)?.p === p) itemMemo.delete(id); throw e })
    itemMemo.set(id, { p, t: Date.now() })
    if (itemMemo.size > 3000) itemMemo.delete(itemMemo.keys().next().value)
    return p
  }
  async function pool(list, n, fn) {
    const out = new Array(list.length)
    let i = 0
    await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
      while (i < list.length) { const k = i++; try { out[k] = await fn(list[k]) } catch (e) { out[k] = { __err: e } } }
    }))
    return out
  }

  // toast
  const toastEl = $('toast')
  let toastT = 0
  function toast(msg, action) {
    clearTimeout(toastT)
    toastEl.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="tb">${esc(action.label)}</button>` : ''}`
    if (action) toastEl.querySelector('.tb').onclick = () => { action.run(); hideToast() }
    toastEl.classList.add('on')
    toastT = setTimeout(hideToast, action ? 4200 : 2400)
  }
  function hideToast() { toastEl.classList.remove('on') }
  cleanups.push(() => clearTimeout(toastT))

  // one rAF loop for number tweens; idle when nothing moves, parked while paused
  const tweens = new Set()
  let raf = 0
  function loop(t) {
    raf = 0
    for (const tw of tweens) {
      if (!tw.el.isConnected) { tweens.delete(tw); continue }
      if (!tw.t0) tw.t0 = t
      const k = Math.min(1, (t - tw.t0) / tw.dur)
      const e = 1 - Math.pow(1 - k, 3)
      tw.el.textContent = nf.format(Math.round(tw.from + (tw.to - tw.from) * e))
      if (k >= 1) tweens.delete(tw)
    }
    if (tweens.size && !ctx.paused) raf = requestAnimationFrame(loop)
  }
  function tween(el, to, from = 0, dur = 900) {
    if (reduced || ctx.paused) { el.textContent = nf.format(to); return }
    el.textContent = nf.format(from)
    tweens.add({ el, from, to, dur, t0: 0 })
    if (!raf) raf = requestAnimationFrame(loop)
  }
  function flushTweens() { for (const tw of tweens) tw.el.textContent = nf.format(tw.to); tweens.clear() }
  cleanups.push(() => { if (raf) cancelAnimationFrame(raf); raf = 0; tweens.clear() })

  // ───────────────────────── views ─────────────────────────
  function skeleton(n = 6) {
    return `<div class="sk-hero"><div class="sk l1"></div><div class="sk l2"></div><div class="sk l3"></div><div class="sk l4"></div></div>` +
      Array.from({ length: n }, () => `<div class="sk-row"><div class="sk sc"></div><div class="sk-c"><div class="sk t1"></div><div class="sk t2"></div><div class="sk t3"></div></div></div>`).join('')
  }
  function errorView(msg, act = 'retry') {
    return `<div class="state err"><div class="st-ic"><svg viewBox="0 0 24 24" width="26" height="26"><path d="M12 8v5m0 3.2v.1M10.3 3.9 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
      <div class="st-t">Couldn’t load stories</div><div class="st-d">${esc(msg)}</div><button class="cta" data-act="${act}">Retry</button></div>`
  }
  function heatBar(it, max) {
    const k = max > 0 ? Math.min(1, heatOf(it) / max) : 0
    return `<span class="heat" style="--k:${(0.08 + k * 0.92).toFixed(3)}"></span>`
  }
  function metaLine(it) {
    const d = domain(it.url)
    const kind = kindOf(it)
    return `<div class="meta">${kind ? `<span class="kind">${esc(kind)}</span>` : ''}${d ? `<span class="dom">${esc(d)}</span>` : ''}<span class="by">${esc(it.by || '')}</span></div>`
  }
  function rowHTML(it, rank, max, i) {
    const read = ui.read.has(it.id)
    const isSaved = saved.has(it.id)
    const c = it.descendants || 0
    return `<button class="row${read ? ' read' : ''}" data-id="${it.id}" style="--i:${i}">
      <div class="lc">${rank ? `<span class="rk mono">${rank}</span>` : ''}<span class="pts mono">${nfc.format(it.score || 0)}</span>${heatBar(it, max)}</div>
      <div class="mc">
        <div class="ttl">${esc(cleanTitle(it.title))}</div>
        ${metaLine(it)}
        <div class="foot mono"><span>${ago(it.time)}</span><span class="dot">·</span><span class="cc"><svg viewBox="0 0 24 24" width="13" height="13"><path d="M4 5h16v11H9l-5 4z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/></svg>${nf.format(c)}</span>${isSaved ? '<span class="sv-dot" aria-label="Saved"><svg viewBox="0 0 24 24" width="12" height="12"><path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4-6.5 4v-16a1 1 0 0 1 1-1z" fill="currentColor"/></svg></span>' : ''}</div>
      </div>
    </button>`
  }
  function heroHTML(it, feedLabel) {
    const d = domain(it.url)
    const kind = kindOf(it)
    return `<button class="hero" data-id="${it.id}">
      <div class="h-top mono"><span class="h-rank">#1</span><span>${esc(feedLabel)}</span><span class="h-sep"></span><span>${heroAge(it.time)}</span></div>
      <div class="h-ttl">${esc(cleanTitle(it.title))}</div>
      <div class="h-meta">${kind ? `<span class="kind">${esc(kind)}</span>` : ''}${d ? `<span class="dom">${esc(d)}</span>` : ''}<span>by ${esc(it.by || '')}</span></div>
      <div class="h-stats">
        <div><b class="mono" data-tw="${it.score || 0}">${nf.format(it.score || 0)}</b><span>points</span></div>
        <div><b class="mono" data-tw="${it.descendants || 0}">${nf.format(it.descendants || 0)}</b><span>comments</span></div>
        <div class="h-go">Open thread<svg viewBox="0 0 24 24" width="16" height="16"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
      </div>
    </button>`
  }
  const tipHTML = () => ui.tip ? '' : `<div class="tip"><svg viewBox="0 0 24 24" width="18" height="18"><path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4-6.5 4v-16a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg><span>Long-press any story to save it for later.</span><button class="tip-x" data-act="tip" aria-label="Dismiss tip">Got it</button></div>`

  function renderFeed(animate = true) {
    const f = feeds[ui.feed]
    const def = FEEDS.find((x) => x.id === ui.feed)
    if (!f.items.length) {
      if (f.error) listEl.innerHTML = errorView(f.error.message || String(f.error))
      else if (f.ids && !f.ids.length) listEl.innerHTML = `<div class="state"><div class="st-t">Nothing here right now</div><div class="st-d">This list is empty on Hacker News at the moment.</div><button class="cta" data-act="retry">Refresh</button></div>`
      else listEl.innerHTML = skeleton()
      return
    }
    const max = Math.max(...f.items.map(heatOf), 0.0001)
    const heroOn = ui.feed !== 'new'
    const rows = f.items.map((it, i) => (heroOn && i === 0) ? '' : rowHTML(it, i + 1, max, animate ? Math.min(i, 12) : 0)).join('')
    listEl.innerHTML = (heroOn ? heroHTML(f.items[0], def.label) : '') + tipHTML() +
      `<div class="rows${animate && !reduced ? ' stag' : ''}">${rows}</div>` + footHTML(f)
    if (animate) listEl.querySelectorAll('[data-tw]').forEach((el) => tween(el, +el.dataset.tw))
    watchSentinel()
  }
  function footHTML(f) {
    if (f.error) return `<div class="more-err">${esc(f.error.message)} <button class="link" data-act="more">Retry</button></div>`
    if (f.loading) return `<div class="more-load"><span class="spin"></span>Loading more…</div>`
    if (f.ids && f.items.length < f.ids.length) return `<div class="sentinel" data-r="sent"></div><button class="more" data-act="more">Load ${Math.min(PAGE, f.ids.length - f.items.length)} more <span class="mono">· ${f.items.length}/${f.ids.length}</span></button>`
    return `<div class="end mono">— end of ${esc(FEEDS.find((x) => x.id === ui.feed).label)} —</div>`
  }
  function refreshFoot() {
    const f = feeds[ui.feed]
    const old = listEl.querySelectorAll('.sentinel,.more,.more-load,.more-err,.end')
    old.forEach((n) => n.remove())
    listEl.insertAdjacentHTML('beforeend', footHTML(f))
    watchSentinel()
  }
  function appendRows(from) {
    const f = feeds[ui.feed]
    const box = listEl.querySelector('.rows')
    if (!box) return renderFeed(false)
    const max = Math.max(...f.items.map(heatOf), 0.0001)
    const heroOn = ui.feed !== 'new'
    const html = f.items.slice(from).map((it, j) => (heroOn && from + j === 0) ? '' : rowHTML(it, from + j + 1, max, j)).join('')
    const tmp = document.createElement('div')
    tmp.innerHTML = html
    ;[...tmp.children].forEach((n) => { if (!reduced) n.classList.add('in'); box.appendChild(n) })
    refreshFoot()
  }

  let io = null
  function watchSentinel() {
    io?.disconnect()
    const s = listEl.querySelector('.sentinel')
    if (!s || typeof IntersectionObserver === 'undefined') return
    io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) loadMore() }, { root: scroller, rootMargin: '400px 0px' })
    io.observe(s)
  }
  cleanups.push(() => io?.disconnect())

  // ───────────────────────── loading ─────────────────────────
  async function loadFeed(id, { fresh = false, quiet = false } = {}) {
    const f = feeds[id]
    const token = ++f.token
    f.error = null
    f.loading = true
    if (!quiet && ui.view === 'feed' && ui.feed === id && !f.items.length) listEl.innerHTML = skeleton()
    spinRefresh(true)
    try {
      const def = FEEDS.find((x) => x.id === id)
      const ids = await getJSON(`/${def.path}.json`, fresh ? 15 : 60)
      if (!Array.isArray(ids)) throw new Error('Hacker News sent an unexpected list.')
      const first = ids.slice(0, PAGE)
      const got = await pool(first, 10, (x) => getItem(x, fresh))
      if (token !== f.token || !alive) return
      const items = got.filter((x) => x && !x.__err && !x.deleted && !x.dead && x.title)
      if (!items.length && first.length) throw (got.find((x) => x?.__err)?.__err || new Error('No stories could be loaded.'))
      f.ids = ids
      f.items = items
      f.loadedAt = Date.now()
      f.loading = false
      if (ui.view === 'feed' && ui.feed === id) {
        const keep = quiet ? scroller.scrollTop : 0
        renderFeed(!quiet)
        if (quiet) scroller.scrollTop = keep
      }
    } catch (e) {
      if (token !== f.token || !alive) return
      f.loading = false
      if (quiet && f.items.length) toast('Couldn’t refresh. Showing the last copy.')
      else { f.error = e; if (ui.view === 'feed' && ui.feed === id) renderFeed() }
    } finally {
      if (token === f.token) { f.loading = false; spinRefresh(false); updateSub() }
    }
  }
  let moreBusy = false
  async function loadMore() {
    const f = feeds[ui.feed]
    if (moreBusy || !f.ids || f.items.length >= f.ids.length || ui.view !== 'feed') return
    moreBusy = true
    const id = ui.feed, token = f.token
    f.error = null
    f.loading = true
    refreshFoot()
    try {
      // the next PAGE ids after the last one shown (ids already skipped as dead are passed too)
      const lastId = f.items[f.items.length - 1]?.id
      const at = Math.max(f.items.length, f.ids.indexOf(lastId) + 1)
      const next = f.ids.slice(at, at + PAGE)
      const got = await pool(next, 10, (x) => getItem(x))
      if (token !== f.token || !alive) return
      const items = got.filter((x) => x && !x.__err && !x.deleted && !x.dead && x.title)
      if (!items.length && next.length) throw (got.find((x) => x?.__err)?.__err || new Error('No more stories could be loaded.'))
      const from = f.items.length
      f.items = f.items.concat(items)
      if (!items.length) f.ids = f.ids.slice(0, at)
      f.loading = false
      if (ui.feed === id && ui.view === 'feed') appendRows(from)
    } catch (e) {
      if (token !== f.token || !alive) return
      f.loading = false
      f.error = e
      if (ui.feed === id && ui.view === 'feed') refreshFoot()
      f.error = null // the inline retry handles it; the list itself stays
    } finally {
      if (token === f.token) f.loading = false
      moreBusy = false
      updateSub()
    }
  }

  function spinRefresh(on) { app.querySelector('[data-act=refresh]')?.classList.toggle('spin-on', on && ui.view === 'feed') }
  function updateSub() {
    if (ui.view === 'saved') { sub.textContent = !savedReady ? 'Loading…' : saved.size ? `${saved.size} saved ${saved.size === 1 ? 'story' : 'stories'}` : 'Nothing saved yet'; return }
    const f = feeds[ui.feed]
    if (f.loading && !f.items.length) { sub.textContent = 'Loading the front page…'; return }
    if (!f.loadedAt) { sub.textContent = f.error ? 'Couldn’t reach Hacker News' : 'Loading…'; return }
    const m = Math.floor((Date.now() - f.loadedAt) / 60000)
    sub.textContent = m < 1 ? 'Updated just now' : m < 60 ? `Updated ${m} min ago` : `Updated ${Math.floor(m / 60)} h ago`
  }

  // ───────────────────────── tabs & views ─────────────────────────
  const tabsEl = $('tabs'), tind = $('tind')
  function placeInd() {
    const b = tabsEl.querySelector(`[data-feed="${ui.feed}"]`)
    if (!b) return
    tind.style.width = b.offsetWidth + 'px'
    tind.style.transform = `translateX(${b.offsetLeft}px)`
    tabsEl.querySelectorAll('.tab').forEach((t) => { t.classList.toggle('on', t === b); t.setAttribute('aria-selected', t === b ? 'true' : 'false') })
  }
  function setFeed(id) {
    if (ui.view === 'feed' && ui.feed === id) { scroller.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); return }
    feeds[ui.feed].scrollY = scroller.scrollTop
    ui.feed = id
    ui.view = 'feed'
    persist()
    applyView()
    const f = feeds[id]
    if (!f.items.length || Date.now() - f.loadedAt > 5 * 60000) {
      if (f.items.length) { renderFeed(false); scroller.scrollTop = f.scrollY }
      loadFeed(id, { quiet: !!f.items.length })
    } else { renderFeed(false); scroller.scrollTop = f.scrollY }
    updateSub()
  }
  function applyView() {
    app.classList.toggle('v-saved', ui.view === 'saved')
    placeInd()
  }
  function showSaved() {
    feeds[ui.feed].scrollY = scroller.scrollTop
    ui.view = 'saved'
    persist()
    applyView()
    renderSaved()
    scroller.scrollTop = 0
    updateSub()
  }
  function backToFeed() {
    ui.view = 'feed'
    persist()
    applyView()
    const f = feeds[ui.feed]
    renderFeed(false)
    scroller.scrollTop = f.scrollY
    if (!f.items.length && !f.loading) loadFeed(ui.feed)
    updateSub()
  }
  function renderSaved() {
    if (!savedReady) { listEl.innerHTML = savedError ? errorView(savedError, 'retry-saved').replace('Couldn’t load stories', 'Couldn’t open your saved stories') : skeleton(4); return }
    const arr = [...saved.values()].sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
    if (!arr.length) {
      listEl.innerHTML = `<div class="state empty"><div class="st-ic acc"><svg viewBox="0 0 24 24" width="28" height="28"><path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4-6.5 4v-16a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg></div>
        <div class="st-t">Your reading pile is empty</div><div class="st-d">Long-press a story, or tap the bookmark inside a thread, to keep it here for later.</div>
        <button class="cta" data-act="back">Browse top stories</button></div>`
      return
    }
    const max = Math.max(...arr.map(heatOf), 0.0001)
    listEl.innerHTML = `<div class="sv-hint">Long-press a story to remove it.</div><div class="rows${reduced ? '' : ' stag'}">${arr.map((it, i) => rowHTML(it, 0, max, Math.min(i, 12))).join('')}</div>`
  }
  function updateBadge() {
    const b = $('badge')
    const n = saved.size
    b.textContent = n ? (n > 99 ? '99+' : String(n)) : ''
    b.classList.toggle('on', n > 0)
  }

  // ───────────────────────── saving ─────────────────────────
  async function loadSaved() {
    savedError = null
    try {
      const rows = await ctx.store.list()
      saved.clear()
      for (const r of rows || []) {
        if (!r || typeof r.key !== 'string' || !r.key.startsWith('saved:')) continue
        const v = r.value
        if (v && v.id) saved.set(v.id, v)
      }
      savedReady = true
    } catch (e) {
      savedError = e?.message || 'Storage is unavailable.'
    }
    updateBadge()
    if (ui.view === 'saved') { renderSaved(); updateSub() }
  }
  async function toggleSave(it, el) {
    if (!it) return
    const was = saved.has(it.id)
    const rec = { id: it.id, title: it.title, url: it.url || '', by: it.by || '', score: it.score || 0, descendants: it.descendants || 0, time: it.time || 0, type: it.type || 'story', savedAt: Date.now() }
    if (was) saved.delete(it.id); else saved.set(it.id, rec)
    updateBadge()
    syncSaveBtn()
    syncRowMark(it.id)
    const b = $('badge'); b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump')
    if (el && !reduced) { el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop') }
    try {
      if (was) await ctx.store.delete(`saved:${it.id}`)
      else await ctx.store.put(`saved:${it.id}`, rec)
      if (!ui.tip) { ui.tip = true; persist(); app.querySelector('.tip')?.remove() }
      toast(was ? 'Removed from Saved' : 'Saved for later', { label: 'Undo', run: () => toggleSave(was ? rec : it) })
    } catch (e) {
      if (was) saved.set(it.id, rec); else saved.delete(it.id)
      updateBadge(); syncSaveBtn(); syncRowMark(it.id)
      toast(`Couldn’t ${was ? 'remove' : 'save'}: ${e?.message || 'storage error'}`)
    }
    if (ui.view === 'saved' && !layer.classList.contains('on')) renderSaved()
    updateSub()
  }
  function syncRowMark(id) {
    listEl.querySelectorAll(`.row[data-id="${id}"] .foot`).forEach((foot) => {
      const has = foot.querySelector('.sv-dot')
      if (saved.has(id) && !has) foot.insertAdjacentHTML('beforeend', '<span class="sv-dot" aria-label="Saved"><svg viewBox="0 0 24 24" width="12" height="12"><path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4-6.5 4v-16a1 1 0 0 1 1-1z" fill="currentColor"/></svg></span>')
      if (!saved.has(id) && has) has.remove()
    })
  }
  function findItem(id) {
    for (const f of Object.values(feeds)) { const it = f.items.find((x) => x.id === id); if (it) return it }
    return saved.get(id) || null
  }

  // ───────────────────────── thread sheet ─────────────────────────
  let cur = null // { id, story, token }
  let threadToken = 0
  function syncSaveBtn() {
    const b = $('savebtn')
    const on = !!(cur && saved.has(cur.id))
    b.classList.toggle('on', on)
    b.setAttribute('aria-label', on ? 'Remove from Saved' : 'Save story')
  }
  function openThread(id) {
    const it = findItem(id)
    cur = { id, story: it }
    const token = ++threadToken
    ui.read.add(id); persist()
    listEl.querySelectorAll(`.row[data-id="${id}"]`).forEach((r) => r.classList.add('read'))
    layer.classList.add('on')
    layer.setAttribute('aria-hidden', 'false')
    sheet.style.transform = ''
    shScroll.scrollTop = 0
    syncSaveBtn()
    paintThreadHead(it, true)
    getItem(id, true).then((fresh) => {
      if (token !== threadToken || !alive) return
      if (!fresh || fresh.deleted) { threadEl.querySelector('[data-r=cm]').innerHTML = `<div class="cm-empty">This story is no longer available.</div>`; return }
      cur.story = fresh
      paintThreadHead(fresh, false)
      loadComments(fresh, token)
    }).catch((e) => {
      if (token !== threadToken) return
      const box = threadEl.querySelector('[data-r=cm]')
      if (box) box.innerHTML = `<div class="cm-err"><span>${esc(e.message)}</span><button class="cta sm" data-act="thread-retry">Retry</button></div>`
    })
  }
  function closeThread() {
    threadToken++
    cur = null
    layer.classList.remove('on')
    layer.setAttribute('aria-hidden', 'true')
    sheet.style.transform = ''
    if (ui.view === 'saved') renderSaved()
  }
  function paintThreadHead(it, pending) {
    if (!it) { $('shcap').textContent = ''; threadEl.innerHTML = `<div class="th-sk">${skeleton(2)}</div><div data-r="cm"></div>`; return }
    const d = domain(it.url)
    const kind = kindOf(it)
    $('shcap').textContent = `${nf.format(it.score || 0)} pts · ${ago(it.time)}`
    const keep = threadEl.querySelector('[data-r=cm]')
    threadEl.innerHTML = `<article class="th">
      <div class="th-kick mono">${kind ? `<span class="kind">${esc(kind)}</span>` : ''}${d ? `<span>${esc(d)}</span>` : ''}</div>
      <h2 class="th-ttl">${esc(cleanTitle(it.title))}</h2>
      <div class="th-meta">by <b>${esc(it.by || '')}</b> · ${esc(agoLong(it.time))}</div>
      <div class="th-stats">
        <div class="st"><b class="mono">${nf.format(it.score || 0)}</b><span>points</span></div>
        <div class="st"><b class="mono">${nf.format(it.descendants || 0)}</b><span>comments</span></div>
        <div class="st"><b class="mono">${it.kids ? nf.format(it.kids.length) : '–'}</b><span>threads</span></div>
      </div>
      ${it.text ? `<div class="th-text rich" data-r="optext"></div>` : ''}
      <div class="th-acts">
        ${/^https?:\/\//i.test(it.url || '') ? `<a class="cta wide" href="${esc(it.url)}" target="_blank" rel="noopener">Read article<svg viewBox="0 0 24 24" width="17" height="17"><path d="M14 5h5v5M19 5l-8 8M18 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></a>` : ''}
        <a class="ghost" href="${hnUrl(it.id)}" target="_blank" rel="noopener">View on HN</a>
      </div>
    </article>
    <div class="cm-h2"><span>Discussion</span><span class="mono">${nf.format(it.descendants || 0)}</span></div>`
    if (it.text) richInto(threadEl.querySelector('[data-r=optext]'), it.text)
    if (pending || !keep) {
      const box = document.createElement('div')
      box.dataset.r = 'cm'
      box.innerHTML = cmSkeleton()
      threadEl.appendChild(box)
    } else threadEl.appendChild(keep)
  }
  const cmSkeleton = () => Array.from({ length: 4 }, (_, i) => `<div class="cm-sk" style="margin-left:${i === 1 ? 16 : 0}px"><div class="sk a"></div><div class="sk b"></div><div class="sk c"></div></div>`).join('')

  // HN HTML -> safe DOM (whitelisted tags only, http(s) links only)
  function richInto(el, html) {
    if (!el) return
    let doc
    try { doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html') } catch { el.textContent = html; return }
    const ok = { P: 'p', I: 'i', EM: 'em', B: 'b', STRONG: 'strong', PRE: 'pre', CODE: 'code', BR: 'br' }
    const walk = (src, dst) => {
      for (const n of src.childNodes) {
        if (n.nodeType === 3) { dst.appendChild(document.createTextNode(n.nodeValue)); continue }
        if (n.nodeType !== 1) continue
        if (n.tagName === 'A') {
          const href = n.getAttribute('href') || ''
          if (/^https?:\/\//i.test(href)) {
            const a = document.createElement('a')
            a.href = href; a.target = '_blank'; a.rel = 'noopener nofollow'
            walk(n, a); dst.appendChild(a)
          } else walk(n, dst)
          continue
        }
        const tag = ok[n.tagName]
        if (!tag) { walk(n, dst); continue }
        const e = document.createElement(tag)
        walk(n, e); dst.appendChild(e)
      }
    }
    el.textContent = ''
    walk(doc.body.firstChild || doc.body, el)
    // HN puts the first paragraph bare, then <p>…: wrap leading inline nodes so spacing matches
    const lead = []
    for (const n of [...el.childNodes]) { if (n.nodeType === 1 && (n.tagName === 'P' || n.tagName === 'PRE')) break; lead.push(n) }
    if (lead.length) { const p = document.createElement('p'); lead.forEach((n) => p.appendChild(n)); el.insertBefore(p, el.firstChild) }
  }

  const TOP_BATCH = 12
  async function loadComments(story, token) {
    const box = threadEl.querySelector('[data-r=cm]')
    if (!box) return
    const kids = story.kids || []
    if (!kids.length) { box.innerHTML = `<div class="cm-empty"><b>No comments yet.</b><span>Be the first on Hacker News.</span></div>`; return }
    box.innerHTML = ''
    box._kids = kids
    box._at = 0
    await moreTop(box, story, token, true)
  }
  async function moreTop(box, story, token, first) {
    const next = box._kids.slice(box._at, box._at + TOP_BATCH)
    box.querySelector('.cm-moretop')?.remove()
    const ph = document.createElement('div')
    ph.className = 'cm-ph'
    ph.innerHTML = first ? cmSkeleton() : '<div class="more-load"><span class="spin"></span>Loading comments…</div>'
    box.appendChild(ph)
    const got = await pool(next, 8, (x) => getItem(x))
    if (token !== threadToken || !alive) return
    ph.remove()
    const fails = got.filter((x) => x?.__err)
    if (fails.length === next.length && next.length) {
      box.insertAdjacentHTML('beforeend', `<div class="cm-err"><span>${esc(fails[0].__err.message)}</span><button class="cta sm" data-act="cm-retry">Retry</button></div>`)
      box._retry = () => { box.querySelector('.cm-err')?.remove(); moreTop(box, story, token, first) }
      return
    }
    box._at += next.length
    const frag = document.createDocumentFragment()
    const nodes = []
    got.forEach((c, i) => { if (c && !c.__err) { const n = commentNode(c, 0, story.by, first ? i : 0); if (n) { frag.appendChild(n); nodes.push([n, c]) } } })
    box.appendChild(frag)
    if (box._at < box._kids.length) {
      box.insertAdjacentHTML('beforeend', `<button class="cm-moretop" data-act="more-top">More comments <span class="mono">· ${box._kids.length - box._at} left</span></button>`)
      box._more = () => moreTop(box, story, token, false)
    }
    if (!box.children.length) box.innerHTML = `<div class="cm-empty"><b>All comments were removed.</b></div>`
    // auto-open the direct replies of the first few threads so the discussion reads at once
    if (first) for (const [n, c] of nodes.slice(0, 4)) if (c.kids?.length) expand(n, c, story.by, token, 3)
  }
  function commentNode(c, depth, op, i) {
    if (c.deleted && !c.kids?.length) return null
    if (c.dead) return null
    const el = document.createElement('div')
    el.className = 'cm'
    el.style.setProperty('--rail', RAILS[depth % RAILS.length])
    el.style.setProperty('--i', i)
    el.dataset.id = c.id
    const n = c.kids?.length || 0
    el.innerHTML = `<button class="cm-hd" data-act="fold"><span class="au">${esc(c.by || '[deleted]')}</span>${c.by && c.by === op ? '<span class="op mono">OP</span>' : ''}<span class="age mono">${ago(c.time)}</span><span class="fold mono" aria-hidden="true"></span></button>
      <div class="cm-bd rich"></div>
      <div class="cm-kids"></div>
      ${n ? `<button class="cm-rep" data-act="replies"><span class="ln"></span>${n} ${n === 1 ? 'reply' : 'replies'}</button>` : ''}`
    if (c.deleted) el.querySelector('.cm-bd').innerHTML = '<p class="gone">[deleted]</p>'
    else richInto(el.querySelector('.cm-bd'), c.text || '')
    el._c = c
    el._depth = depth
    el._op = op
    return el
  }
  async function expand(el, c, op, token, limit = 0) {
    const btn = el.querySelector(':scope > .cm-rep')
    const kidsBox = el.querySelector(':scope > .cm-kids')
    if (!btn || el._loading) return
    el._loading = true
    const all = c.kids || []
    const at = el._at || 0
    const slice = all.slice(at, limit ? at + limit : all.length)
    btn.innerHTML = '<span class="spin sm"></span>Loading replies…'
    const got = await pool(slice, 8, (x) => getItem(x))
    el._loading = false
    if (token !== threadToken || !alive) return
    const fails = got.filter((x) => x?.__err)
    if (fails.length === slice.length && slice.length) {
      btn.innerHTML = `<span class="ln"></span>Couldn’t load · tap to retry`
      return
    }
    el._at = at + slice.length
    got.forEach((k, i) => { if (k && !k.__err) { const n = commentNode(k, el._depth + 1, op, i); if (n) { if (!reduced) n.classList.add('in'); kidsBox.appendChild(n) } } })
    const left = all.length - el._at
    if (left > 0) btn.innerHTML = `<span class="ln"></span>${left} more ${left === 1 ? 'reply' : 'replies'}`
    else btn.remove()
  }
  function fold(el) {
    const on = el.classList.toggle('folded')
    const f = el.querySelector(':scope > .cm-hd .fold')
    if (on) {
      const hidden = el.querySelectorAll('.cm').length
      const more = (el._c?.kids?.length || 0)
      f.textContent = hidden ? `+${hidden}` : more ? `+${more}` : '+'
    } else f.textContent = ''
  }

  // ───────────────────────── events ─────────────────────────
  let press = null
  function startPress(e) {
    const row = e.target.closest('.row,.hero')
    if (!row) return
    press = { row, x: e.clientX, y: e.clientY, fired: false, t: setTimeout(() => {
      if (!press) return
      press.fired = true
      row.classList.add('lp')
      setTimeout(() => row.classList.remove('lp'), 260)
      toggleSave(findItem(+row.dataset.id), row)
    }, 480) }
  }
  function cancelPress() { if (press) { clearTimeout(press.t); if (!press.fired) press = null } }
  app.addEventListener('pointerdown', startPress)
  app.addEventListener('pointermove', (e) => { if (press && !press.fired && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 9) cancelPress() })
  app.addEventListener('pointerup', () => { if (press && !press.fired) cancelPress() })
  app.addEventListener('pointercancel', cancelPress)
  app.addEventListener('contextmenu', (e) => { if (e.target.closest('.row,.hero')) e.preventDefault() })
  cleanups.push(() => { if (press) clearTimeout(press.t) })

  app.addEventListener('click', (e) => {
    const rowEl = e.target.closest('.row,.hero')
    if (rowEl && press?.fired) { press = null; e.preventDefault(); return }
    press = null
    const tab = e.target.closest('.tab')
    if (tab) return setFeed(tab.dataset.feed)
    if (rowEl) return openThread(+rowEl.dataset.id)
    const a = e.target.closest('[data-act]')
    if (!a) return
    const act = a.dataset.act
    if (act === 'refresh') { if (ui.view === 'saved') { loadSaved() } else { a.classList.remove('kick'); void a.offsetWidth; a.classList.add('kick'); loadFeed(ui.feed, { fresh: true, quiet: !!feeds[ui.feed].items.length }) } }
    else if (act === 'retry') loadFeed(ui.feed, { fresh: true })
    else if (act === 'retry-saved') { listEl.innerHTML = skeleton(4); loadSaved() }
    else if (act === 'more') loadMore()
    else if (act === 'saved') ui.view === 'saved' ? backToFeed() : showSaved()
    else if (act === 'back') backToFeed()
    else if (act === 'tip') { ui.tip = true; persist(); a.closest('.tip')?.remove() }
    else if (act === 'close') closeThread()
    else if (act === 'save') { if (cur?.story) toggleSave(cur.story, a) }
    else if (act === 'thread-retry') { if (cur) openThread(cur.id) }
    else if (act === 'more-top') { const box = a.closest('[data-r=cm]'); box?._more?.() }
    else if (act === 'cm-retry') { const box = a.closest('[data-r=cm]'); box?._retry?.() }
    else if (act === 'fold') fold(a.closest('.cm'))
    else if (act === 'replies') { const el = a.closest('.cm'); expand(el, el._c, el._op, threadToken) }
  })
  $('scrim').addEventListener('click', closeThread)
  const onKey = (e) => { if (e.key === 'Escape' && cur) closeThread() }
  window.addEventListener('keydown', onKey)
  cleanups.push(() => window.removeEventListener('keydown', onKey))

  // swipe the sheet down to dismiss (from its top bar, or from the thread when scrolled to top)
  let drag = null
  function dStart(y, fromTop) { drag = { y0: y, dy: 0, fromTop, t0: performance.now(), on: false } }
  function dMove(y, ev) {
    if (!drag) return
    const dy = y - drag.y0
    if (!drag.on) {
      if (dy > 6 && (drag.fromTop || shScroll.scrollTop <= 0)) { drag.on = true; sheet.classList.add('drag') }
      else if (dy < -4) { drag = null; return }
      else return
    }
    drag.dy = Math.max(0, dy)
    sheet.style.transform = `translateY(${drag.dy}px)`
    if (ev?.cancelable) ev.preventDefault()
  }
  function dEnd() {
    if (!drag) return
    const d = drag; drag = null
    sheet.classList.remove('drag')
    if (!d.on) return
    const v = d.dy / Math.max(1, performance.now() - d.t0)
    if (d.dy > 120 || v > 0.6) closeThread()
    else sheet.style.transform = ''
  }
  const shTop = $('shtop')
  shTop.addEventListener('touchstart', (e) => dStart(e.touches[0].clientY, true), { passive: true })
  shScroll.addEventListener('touchstart', (e) => { if (shScroll.scrollTop <= 0) dStart(e.touches[0].clientY, false) }, { passive: true })
  sheet.addEventListener('touchmove', (e) => dMove(e.touches[0].clientY, e), { passive: false })
  sheet.addEventListener('touchend', dEnd)
  sheet.addEventListener('touchcancel', dEnd)

  // pull to refresh on the story list
  const ptr = $('ptr')
  let pull = null
  scroller.addEventListener('touchstart', (e) => { if (scroller.scrollTop <= 0 && ui.view === 'feed') pull = { y0: e.touches[0].clientY, d: 0 } }, { passive: true })
  scroller.addEventListener('touchmove', (e) => {
    if (!pull) return
    const d = e.touches[0].clientY - pull.y0
    if (d < 0 || scroller.scrollTop > 0) { pull = null; ptr.style.cssText = ''; return }
    pull.d = Math.min(110, d * 0.5)
    ptr.style.opacity = String(Math.min(1, pull.d / 60))
    ptr.style.transform = `translateY(${pull.d - 40}px) rotate(${pull.d * 4}deg)`
    ptr.classList.toggle('arm', pull.d > 62)
  }, { passive: true })
  scroller.addEventListener('touchend', () => {
    if (!pull) return
    const go = pull.d > 62
    pull = null
    ptr.classList.remove('arm')
    if (go) {
      ptr.classList.add('busy')
      ptr.style.transform = 'translateY(18px)'
      loadFeed(ui.feed, { fresh: true, quiet: !!feeds[ui.feed].items.length }).finally(() => { ptr.classList.remove('busy'); ptr.style.cssText = '' })
    } else ptr.style.cssText = ''
  })

  // ───────────────────────── lifecycle ─────────────────────────
  let subTimer = 0
  const startTimer = () => { clearInterval(subTimer); subTimer = setInterval(updateSub, 30000) }
  startTimer()
  cleanups.push(() => clearInterval(subTimer))
  cleanups.push(ctx.onPause?.(() => { clearInterval(subTimer); flushTweens(); if (raf) { cancelAnimationFrame(raf); raf = 0 } }))
  cleanups.push(ctx.onResume?.(() => {
    startTimer(); updateSub()
    const f = feeds[ui.feed]
    if (ui.view === 'feed' && f.loadedAt && Date.now() - f.loadedAt > 5 * 60000) loadFeed(ui.feed, { fresh: true, quiet: true })
  }))
  const onResize = () => placeInd()
  window.addEventListener('resize', onResize)
  cleanups.push(() => window.removeEventListener('resize', onResize))

  applyView()
  requestAnimationFrame(placeInd)
  setTimeout(placeInd, 120)
  if (ui.view === 'saved') renderSaved()
  updateSub()
  const savedP = loadSaved()
  const feedP = loadFeed(ui.feed)
  await Promise.all([savedP, feedP]).catch(() => {})

  // ───────────────────────── styles ─────────────────────────
  function css() {
    return `
#root.hnx{overflow:hidden!important;padding:0!important;padding-bottom:0!important}
#hnx-app{--f:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;--m:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;
  position:relative;height:100%;min-height:0!important;display:flex;flex-direction:column;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font:15px/1.4 var(--f);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;max-width:none!important}
#hnx-app *{box-sizing:border-box}
#hnx-app .mono{font-family:var(--m);font-variant-numeric:tabular-nums;letter-spacing:-.01em}
#hnx-app button{font-family:inherit;color:inherit;border:0;background:none;padding:0;margin:0;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;cursor:pointer;-webkit-user-select:none;user-select:none}
#hnx-app svg{max-height:none!important;flex-shrink:0}
#hnx-app .hd{flex-shrink:0;padding:12px 16px 0;position:relative;z-index:2;background:var(--bg);box-shadow:0 1px 0 transparent;transition:box-shadow .2s}
#hnx-app .hd.sc{box-shadow:0 1px 0 var(--hair)}
#hnx-app .hd-row{display:flex;align-items:center;gap:10px;height:48px}
#hnx-app .logo{width:38px;height:38px;border-radius:12px;background:var(--ac);color:var(--ac-ink);display:flex;align-items:center;justify-content:center;font:800 15px/1 var(--m);letter-spacing:-.06em;box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 35%,transparent);flex-shrink:0}
#hnx-app .logo span{transform:translateY(-1px)}
#hnx-app .hd-t{flex:1;min-width:0}
#hnx-app .hd-title{font-size:21px;font-weight:750;letter-spacing:-.025em;line-height:1.1}
#hnx-app .hd-sub{font-size:12px;font-family:var(--f)!important;letter-spacing:0!important;color:var(--mu);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hnx-app .ib{position:relative;width:44px;height:44px;min-width:44px!important;min-height:44px!important;border-radius:14px;display:flex;align-items:center;justify-content:center;color:var(--tx);transition:transform .15s,background .2s}
#hnx-app .ib:active{transform:scale(.9);background:var(--sf2)}
#hnx-app .ib.spin-on svg{animation:hnspin .8s linear infinite}
#hnx-app .ib.kick svg{animation:hnspin .6s cubic-bezier(.3,.7,.3,1)}
#hnx-app .badge{position:absolute;top:5px;right:3px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--ac);color:var(--ac-ink);font-size:10.5px;font-weight:800;line-height:18px;text-align:center;transform:scale(0);transition:transform .25s cubic-bezier(.3,1.6,.5,1)}
#hnx-app .badge.on{transform:scale(1)}
#hnx-app .badge.bump{animation:hnbump .42s}
#hnx-app.v-saved [data-act=saved]{color:var(--ac)}
#hnx-app.v-saved [data-act=saved] path{fill:currentColor}
#hnx-app .tabs{position:relative;display:flex;gap:2px;margin:10px 0 6px;padding:3px;border-radius:14px;background:var(--sf2);border:var(--border);transition:opacity .25s,transform .25s}
#hnx-app .tab{flex:1;position:relative;z-index:1;height:36px!important;min-height:36px!important;border-radius:11px;font-size:14px!important;font-weight:650;color:var(--mu);white-space:nowrap;transition:color .2s,transform .12s}
#hnx-app .tab.on{color:var(--tx)}
#hnx-app .tab:active{transform:scale(.95)}
#hnx-app .tind{position:absolute;z-index:0;top:3px;left:0;height:36px;border-radius:11px;background:var(--sf);box-shadow:0 1px 2px rgba(0,0,0,.08),0 3px 10px rgba(0,0,0,.06);transition:transform .32s cubic-bezier(.3,.9,.3,1),width .32s cubic-bezier(.3,.9,.3,1)}
#hnx-app.dark .tind{background:color-mix(in srgb,var(--tx) 14%,transparent);box-shadow:none}
#hnx-app .tind::after{content:"";position:absolute;left:50%;bottom:3px;width:14px;height:3px;margin-left:-7px;border-radius:2px;background:var(--ac)}
#hnx-app .svhead{display:none;align-items:center;gap:6px;height:48px;margin:6px 0 2px}
#hnx-app.v-saved .tabs{display:none}
#hnx-app.v-saved .svhead{display:flex}
#hnx-app .back{display:flex;align-items:center;gap:2px;height:40px!important;padding:0 12px 0 6px;border-radius:12px;background:var(--sf2);font-size:14px!important;font-weight:650;color:var(--ac)}
#hnx-app .back:active{transform:scale(.95)}
#hnx-app .svtitle{font-size:17px;font-weight:750;margin-left:6px}
#hnx-app .scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:4px 16px max(24px,env(safe-area-inset-bottom));position:relative}
#hnx-app .ptr{position:absolute;left:50%;top:0;width:36px;height:36px;margin-left:-18px;border-radius:50%;background:var(--sf);box-shadow:0 4px 14px rgba(0,0,0,.15);border:var(--border);display:flex;align-items:center;justify-content:center;color:var(--mu);opacity:0;transform:translateY(-40px);z-index:3;pointer-events:none}
#hnx-app .ptr.arm{color:var(--ac)}
#hnx-app .ptr.busy{opacity:1;color:var(--ac);transition:transform .2s}
#hnx-app .ptr.busy svg{animation:hnspin .8s linear infinite}
/* hero */
#hnx-app .hero{display:block;width:100%;text-align:left;position:relative;overflow:hidden;border-radius:24px;padding:16px 18px 16px;margin:4px 0 12px;color:var(--ac-ink);
  background:radial-gradient(120% 90% at 100% 0%,color-mix(in srgb,#ffd27a 55%,transparent),transparent 55%),linear-gradient(150deg,color-mix(in srgb,var(--ac) 94%,#7a1d00),color-mix(in srgb,var(--ac) 66%,#7a1d00));
  box-shadow:0 10px 30px color-mix(in srgb,var(--ac) 30%,transparent);transition:transform .16s;animation:hnin .5s cubic-bezier(.2,.8,.3,1) both}
#hnx-app.dark .hero{color:#fff;background:radial-gradient(120% 90% at 100% 0%,color-mix(in srgb,#ffb35c 40%,transparent),transparent 55%),linear-gradient(150deg,color-mix(in srgb,var(--ac) 80%,#000),color-mix(in srgb,var(--ac) 45%,#1a0600));box-shadow:none}
#hnx-app .hero::after{content:">_";position:absolute;right:10px;top:34px;font:800 92px/1 var(--m);letter-spacing:-.1em;opacity:.08;pointer-events:none}
#hnx-app .hero:active{transform:scale(.975)}
#hnx-app .hero{-webkit-touch-callout:none}
#hnx-app .h-top{display:flex;align-items:center;gap:8px;font-size:11.5px;font-weight:600;opacity:.9;text-transform:uppercase;letter-spacing:.06em}
#hnx-app .h-rank{background:rgba(255,255,255,.22);border-radius:7px;padding:3px 7px;font-weight:800}
#hnx-app .h-sep{flex:1}
#hnx-app .h-ttl{font-size:21px;font-weight:760;line-height:1.22;letter-spacing:-.02em;margin:12px 0 8px;overflow-wrap:break-word;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
#hnx-app .h-meta{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;font-size:13px;opacity:.88}
#hnx-app .hero .kind,#hnx-app .hero .dom{background:rgba(255,255,255,.2);color:inherit}
#hnx-app .h-stats{display:flex;align-items:flex-end;gap:20px;margin-top:14px;padding-top:12px;border-top:1px solid rgba(255,255,255,.22)}
#hnx-app .h-stats>div{display:flex;flex-direction:column}
#hnx-app .h-stats b{font-size:22px;font-weight:800;line-height:1}
#hnx-app .h-stats span{font-size:11.5px;opacity:.92;margin-top:4px}
#hnx-app .h-stats .h-go{margin-left:auto;flex-direction:row;align-items:center;gap:2px;font-size:13px;font-weight:700;background:rgba(255,255,255,.2);border-radius:999px;padding:7px 8px 7px 12px}
/* rows */
#hnx-app .rows{display:flex;flex-direction:column;gap:8px}
#hnx-app .row{display:flex;gap:12px;width:100%;text-align:left;padding:13px 14px 12px 10px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);transition:transform .15s,opacity .3s,background .2s;-webkit-touch-callout:none}
#hnx-app .row:active{transform:scale(.975)}
#hnx-app .row.lp,#hnx-app .hero.lp{animation:hnlp .26s}
#hnx-app .row.pop .sv-dot{animation:hnbump .4s}
#hnx-app .stag>.row,#hnx-app .row.in{animation:hnin .42s cubic-bezier(.2,.8,.3,1) both;animation-delay:calc(var(--i,0) * 32ms)}
#hnx-app .lc{width:42px;flex-shrink:0;display:flex;flex-direction:column;align-items:center;padding-top:1px}
#hnx-app .rk{font-size:10.5px;color:var(--mu2);font-weight:600}
#hnx-app .pts{font-size:15.5px;font-weight:800;color:var(--ac);margin-top:3px;line-height:1}
#hnx-app .heat{position:relative;display:block;width:26px;height:4px;border-radius:2px;background:var(--hair);margin-top:7px;overflow:hidden}
#hnx-app .heat::after{content:"";position:absolute;inset:0;width:calc(var(--k) * 100%);border-radius:2px;background:linear-gradient(90deg,#f2b33d,var(--ac))}
#hnx-app .mc{flex:1;min-width:0}
#hnx-app .ttl{font-size:15.5px;font-weight:640;line-height:1.3;letter-spacing:-.012em;overflow-wrap:break-word}
#hnx-app .row.read .ttl{color:var(--mu);font-weight:560}
#hnx-app .row.read .pts{opacity:.55}
#hnx-app .meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin-top:6px;font-size:12.5px;color:var(--mu);min-width:0}
#hnx-app .kind{font:700 10.5px/1 var(--m);text-transform:uppercase;letter-spacing:.04em;padding:4px 6px;border-radius:6px;background:var(--ac-soft);color:var(--ac)}
#hnx-app .dom{font:600 11.5px/1 var(--m);padding:4px 7px;border-radius:6px;background:var(--sf2);color:var(--mu);max-width:190px!important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hnx-app .by{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hnx-app .foot{display:flex;align-items:center;gap:6px;margin-top:7px;font-size:11.5px;color:var(--mu2)}
#hnx-app .cc{display:inline-flex;align-items:center;gap:4px;color:var(--mu)}
#hnx-app .sv-dot{margin-left:auto;color:var(--ac);display:inline-flex}
#hnx-app .tip{display:flex;align-items:center;gap:10px;padding:10px 10px 10px 14px;margin:0 0 10px;border-radius:16px;background:var(--ac-soft);color:var(--ac);font-size:13.5px;font-weight:600;animation:hnin .5s .15s both}
#hnx-app .tip span{flex:1;color:var(--tx);font-weight:550}
#hnx-app .tip-x{height:34px!important;min-height:34px!important;padding:0 12px;border-radius:10px;background:var(--sf);font-size:13px!important;font-weight:700;color:var(--ac);white-space:nowrap}
#hnx-app .sv-hint{font-size:12.5px;color:var(--mu);margin:4px 2px 10px}
#hnx-app .more{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;height:50px!important;margin-top:12px;border-radius:16px;background:var(--sf2);font-size:14.5px!important;font-weight:700;color:var(--ac)}
#hnx-app .more span{color:var(--mu);font-weight:500;font-size:12px}
#hnx-app .more:active{transform:scale(.97)}
#hnx-app .sentinel{height:1px}
#hnx-app .more-load{display:flex;align-items:center;justify-content:center;gap:10px;height:56px;font-size:13.5px;color:var(--mu)}
#hnx-app .more-err{text-align:center;padding:16px 8px;font-size:13.5px;color:var(--mu)}
#hnx-app .link{color:var(--ac);font-weight:700;font-size:13.5px!important;height:36px!important;padding:0 8px}
#hnx-app .end{text-align:center;color:var(--mu2);font-size:11.5px;padding:22px 0 6px}
#hnx-app .spin{width:16px;height:16px;border-radius:50%;border:2.2px solid var(--hair);border-top-color:var(--ac);animation:hnspin .7s linear infinite;flex-shrink:0;display:inline-block}
#hnx-app .spin.sm{width:12px;height:12px;border-width:2px}
/* states */
#hnx-app .state{display:flex;flex-direction:column;align-items:center;text-align:center;padding:56px 18px 30px;animation:hnin .4s both}
#hnx-app .st-ic{width:58px;height:58px;border-radius:20px;display:flex;align-items:center;justify-content:center;background:var(--sf2);color:var(--mu);margin-bottom:16px}
#hnx-app .st-ic.acc{background:var(--ac-soft);color:var(--ac)}
#hnx-app .err .st-ic{color:var(--ac);background:var(--ac-soft)}
#hnx-app .st-t{font-size:18px;font-weight:750;letter-spacing:-.015em}
#hnx-app .st-d{font-size:14px;color:var(--mu);margin:6px 0 20px;max-width:290px!important;line-height:1.45}
#hnx-app .cta{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:48px!important;min-height:48px!important;padding:0 22px;border-radius:15px;background:var(--ac);color:var(--ac-ink);font-size:15.5px!important;font-weight:750;text-decoration:none;box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 30%,transparent);transition:transform .15s}
#hnx-app .cta:active{transform:scale(.96)}
#hnx-app .cta.sm{height:40px!important;min-height:40px!important;padding:0 16px;font-size:14px!important}
#hnx-app.dark .cta{box-shadow:none}
/* skeleton */
#hnx-app .sk{border-radius:7px;background:linear-gradient(90deg,var(--sk) 25%,var(--sk2) 50%,var(--sk) 75%);background-size:300% 100%;animation:hnsh 1.3s linear infinite}
#hnx-app .sk-hero{border-radius:24px;padding:18px;margin:4px 0 12px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#hnx-app .sk-hero .l1{width:40%;height:12px}#hnx-app .sk-hero .l2{width:92%;height:20px;margin-top:16px}#hnx-app .sk-hero .l3{width:70%;height:20px;margin-top:8px}#hnx-app .sk-hero .l4{width:55%;height:26px;margin-top:22px}
#hnx-app .sk-row{display:flex;gap:12px;padding:14px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);margin-bottom:8px}
#hnx-app .sk-row .sc{width:34px;height:34px;border-radius:10px;flex-shrink:0}
#hnx-app .sk-c{flex:1}#hnx-app .sk-row .t1{height:14px;width:90%}#hnx-app .sk-row .t2{height:14px;width:62%;margin-top:7px}#hnx-app .sk-row .t3{height:10px;width:38%;margin-top:11px}
/* sheet */
#hnx-app .layer{position:absolute;inset:0;z-index:20;pointer-events:none;max-width:none!important}
#hnx-app .layer.on{pointer-events:auto}
#hnx-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#hnx-app .layer.on .scrim{opacity:1}
#hnx-app .sheet{position:absolute;left:0;right:0;bottom:0;top:max(44px,env(safe-area-inset-top));width:100%;max-width:none!important;max-height:none!important;display:flex;flex-direction:column;background:var(--sheet);border-radius:26px 26px 0 0;box-shadow:0 -12px 40px rgba(0,0,0,.18);transform:translateY(104%);transition:transform .42s cubic-bezier(.2,.9,.25,1);overflow:hidden!important}
#hnx-app.dark .sheet{border-top:1px solid var(--hair)}
#hnx-app .layer.on .sheet{transform:translateY(0)}
#hnx-app .sheet.drag{transition:none}
#hnx-app .sh-top{flex-shrink:0;padding:6px 8px 0;touch-action:none}
#hnx-app .grab{width:40px;height:5px;border-radius:3px;background:var(--hair);margin:2px auto 2px}
#hnx-app .sh-bar{display:flex;align-items:center;gap:6px}
#hnx-app .sh-cap{flex:1;text-align:center;font-size:12px;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#hnx-app [data-act=save].on{color:var(--ac)}
#hnx-app [data-act=save].on .bm{fill:currentColor}
#hnx-app [data-act=save].pop svg{animation:hnbump .42s}
#hnx-app .sh-scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:2px 18px max(28px,env(safe-area-inset-bottom))}
#hnx-app .th{padding:4px 0 16px}
#hnx-app .th-kick{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--mu);min-height:20px}
#hnx-app .th-ttl{font-size:23px;font-weight:780;line-height:1.22;letter-spacing:-.022em;margin:8px 0 6px;overflow-wrap:break-word}
#hnx-app .th-meta{font-size:13.5px;color:var(--mu)}
#hnx-app .th-meta b{color:var(--tx);font-weight:650}
#hnx-app .th-stats{display:flex;gap:8px;margin:16px 0 14px}
#hnx-app .th-stats .st{flex:1;padding:10px 12px;border-radius:16px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);display:flex;flex-direction:column}
#hnx-app .th-stats b{font-size:19px;font-weight:800;color:var(--tx);line-height:1.1}
#hnx-app .th-stats .st:first-child b{color:var(--ac)}
#hnx-app .th-stats span{font-size:11.5px;color:var(--mu);margin-top:2px}
#hnx-app .th-text{font-size:15px;line-height:1.5;padding:14px 16px;border-radius:18px;background:var(--sf);border:var(--border);margin-bottom:14px}
#hnx-app .th-acts{display:flex;gap:10px;align-items:center}
#hnx-app .cta.wide{flex:1}
#hnx-app .ghost{display:inline-flex;align-items:center;justify-content:center;height:48px;padding:0 16px;border-radius:15px;background:var(--sf2);color:var(--tx);font-size:14.5px;font-weight:700;text-decoration:none;white-space:nowrap;flex-shrink:0}
#hnx-app .ghost:active{transform:scale(.96)}
#hnx-app .cm-h2{display:flex;align-items:baseline;gap:8px;padding:14px 0 8px;border-top:1px solid var(--hair);font-size:15px;font-weight:750}
#hnx-app .cm-h2 .mono{font-size:12.5px;color:var(--ac);font-weight:700}
#hnx-app .rich{overflow-wrap:break-word;word-break:break-word}
#hnx-app .rich p{margin:0 0 .6em}#hnx-app .rich p:last-child{margin-bottom:0}
#hnx-app .rich a{color:var(--ac);text-decoration:none;font-weight:550;word-break:break-all}
#hnx-app .rich i,#hnx-app .rich em{color:color-mix(in srgb,var(--tx) 82%,transparent)}
#hnx-app .rich pre{margin:.4em 0 .7em;padding:10px 12px;border-radius:12px;background:var(--sf2);overflow-x:auto;max-width:100%!important;font:12.5px/1.45 var(--m);white-space:pre}
#hnx-app .rich code{font-family:var(--m);font-size:.9em}
#hnx-app .gone{color:var(--mu2);font-style:italic}
#hnx-app .cm{position:relative;padding:8px 0 2px 13px;margin-top:4px}
#hnx-app .cm::before{content:"";position:absolute;left:0;top:10px;bottom:2px;width:2.5px;border-radius:2px;background:var(--rail);opacity:.75}
#hnx-app [data-r=cm]>.cm{padding-left:0;margin-top:6px;padding-top:12px;border-top:1px solid var(--hair)}
#hnx-app [data-r=cm]>.cm:first-child{border-top:0;padding-top:4px}
#hnx-app [data-r=cm]>.cm::before{display:none}
#hnx-app .cm.in,#hnx-app [data-r=cm]>.cm{animation:hnin .38s cubic-bezier(.2,.8,.3,1) both;animation-delay:calc(var(--i,0) * 30ms)}
#hnx-app .cm-hd{display:flex;align-items:center;gap:8px;width:100%;height:30px!important;min-height:30px!important;text-align:left;font-size:13px!important}
#hnx-app .au{font-weight:720;color:var(--tx);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:170px!important}
#hnx-app .op{font-size:9.5px;font-weight:800;padding:3px 5px;border-radius:5px;background:var(--ac);color:var(--ac-ink)}
#hnx-app .age{font-size:11.5px;color:var(--mu2)}
#hnx-app .fold{margin-left:auto;font-size:11px;font-weight:700;color:var(--ac);padding:3px 7px;border-radius:7px}
#hnx-app .folded>.cm-hd .fold{background:var(--ac-soft)}
#hnx-app .fold:empty::before{content:"–";color:var(--mu2)}
#hnx-app .cm-bd{font-size:14.5px;line-height:1.5;color:var(--tx);padding-bottom:4px}
#hnx-app .folded>.cm-bd,#hnx-app .folded>.cm-kids,#hnx-app .folded>.cm-rep{display:none}
#hnx-app .folded>.cm-hd .au{color:var(--mu)}
#hnx-app .cm-rep{display:flex;align-items:center;gap:8px;height:34px!important;min-height:34px!important;font-size:13px!important;font-weight:700;color:var(--ac);padding-right:10px}
#hnx-app .cm-rep .ln{width:14px;height:2px;border-radius:1px;background:currentColor;opacity:.6}
#hnx-app .cm-moretop{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;height:48px!important;margin-top:14px;border-radius:15px;background:var(--sf2);font-size:14.5px!important;font-weight:700;color:var(--ac)}
#hnx-app .cm-moretop span{color:var(--mu);font-weight:500;font-size:12px}
#hnx-app .cm-empty{display:flex;flex-direction:column;gap:4px;align-items:center;padding:30px 10px;color:var(--mu);font-size:14px;text-align:center}
#hnx-app .cm-empty b{color:var(--tx);font-size:15px}
#hnx-app .cm-err{display:flex;flex-direction:column;align-items:center;gap:12px;padding:24px 10px;color:var(--mu);font-size:14px;text-align:center}
#hnx-app .cm-sk{padding:12px 0}
#hnx-app .cm-sk .a{width:30%;height:11px}#hnx-app .cm-sk .b{width:95%;height:12px;margin-top:10px}#hnx-app .cm-sk .c{width:72%;height:12px;margin-top:7px}
#hnx-app .th-sk{padding-top:10px}
/* toast */
#hnx-app .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:40;display:flex;align-items:center;gap:10px;min-height:48px;padding:6px 6px 6px 16px;border-radius:16px;background:color-mix(in srgb,var(--tx) 92%,var(--bg));color:var(--bg);font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transform:translateY(140%);opacity:0;transition:transform .35s cubic-bezier(.2,.9,.3,1.2),opacity .25s;pointer-events:none;max-width:none!important}
#hnx-app.dark .toast{background:color-mix(in srgb,var(--tx) 15%,var(--bg));color:var(--tx);border:1px solid var(--hair);box-shadow:0 10px 30px rgba(0,0,0,.5)}
#hnx-app.dark .tb{background:color-mix(in srgb,var(--tx) 10%,transparent)}
#hnx-app .toast.on{transform:none;opacity:1;pointer-events:auto}
#hnx-app .toast span{flex:1}
#hnx-app .tb{height:38px!important;min-height:38px!important;padding:0 14px;border-radius:11px;font-size:14px!important;font-weight:800;color:var(--ac);background:color-mix(in srgb,var(--bg) 12%,transparent)}
@keyframes hnspin{to{transform:rotate(360deg)}}
@keyframes hnsh{0%{background-position:100% 0}100%{background-position:-50% 0}}
@keyframes hnin{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes hnbump{40%{transform:scale(1.35)}}
@keyframes hnlp{50%{transform:scale(.95)}}
@media (prefers-reduced-motion:reduce){#hnx-app *,#hnx-app *::before,#hnx-app *::after{animation:none!important;transition-duration:.01ms!important}}
`
  }
}
