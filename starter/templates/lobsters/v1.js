// nexow:mobile-ready
// Lobsters — the lobste.rs front page as an editorial, tag-first reader.
//
// DATA   lobste.rs public JSON (keyless) through ctx.data.http only:
//          /hottest.json  /page/N.json           Hottest
//          /newest.json   /newest/page/N.json    Newest
//          /active.json   /active/page/N.json    Active (most discussed right now)
//          /t/<tag>.json  /t/<tag>/page/N.json   one tag's stream
//          /s/<short_id>.json                    story + flat, depth-ordered comment list
//          /tags.json                            tag catalogue (category, description)
// STORAGE ctx.store  saved:<short_id> -> { id, title, url, user, score, comments, tags, at, savedAt }
//                    one key per saved story (tiny, merge-friendly).
//         ctx.state  { feed, tag, view, read:[ids] (capped), hidden:[tags], tip } — UI prefs.
// Links are plain <a target=_blank>; the host intercepts and opens them.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('lbx')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f && f() } catch {} }) })

  const API = 'https://lobste.rs'
  const FEEDS = [
    { id: 'hottest', label: 'Hottest', first: '/hottest.json', page: (n) => `/page/${n}.json` },
    { id: 'newest', label: 'Newest', first: '/newest.json', page: (n) => `/newest/page/${n}.json` },
    { id: 'active', label: 'Active', first: '/active.json', page: (n) => `/active/page/${n}.json` }
  ]
  const PER_PAGE = 25
  const READ_CAP = 300
  const CM_PAGE = 60
  // tag category -> hue (lobste.rs groups its ~120 tags into these)
  const CAT = {
    languages: '#7c4dff', os: '#0284c7', practices: '#059669', tools: '#d97706', platforms: '#2563eb',
    compsci: '#c026d3', genre: '#64748b', format: '#8a7f75', field: '#0d9488', culture: '#e11d48',
    lobsters: '#b4232c', interaction: '#65a30d'
  }
  const RAILS = ['var(--ac)', '#7c4dff', '#0d9488', '#d97706', '#2563eb', '#c026d3']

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

  // ───────────────────────── icons ─────────────────────────
  const I = {
    hash: '<svg viewBox="0 0 24 24" width="21" height="21"><path d="M9.5 3.5 7.5 20.5M16.5 3.5l-2 17M4 9h16.5M3.5 15H20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    bm: '<svg viewBox="0 0 24 24" width="21" height="21"><path class="bmp" d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4-6.5 4v-16a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
    bmFill: '<svg viewBox="0 0 24 24" width="12" height="12"><path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4-6.5 4v-16a1 1 0 0 1 1-1z" fill="currentColor"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" width="21" height="21"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    up: '<svg viewBox="0 0 24 24" width="12" height="12"><path d="M12 5 4.5 17h15z" fill="currentColor"/></svg>',
    bubble: '<svg viewBox="0 0 24 24" width="15" height="15"><path d="M4.5 5.5h15v10.5h-9l-4.5 3.5v-3.5h-1.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
    x: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/></svg>',
    back: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    ext: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    warn: '<svg viewBox="0 0 24 24" width="26" height="26"><path d="M12 8v5m0 3.2v.1M10.3 3.9 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    eyeOff: '<svg viewBox="0 0 24 24" width="15" height="15"><path d="M3 3l18 18M10.6 6.1A9.6 9.6 0 0 1 12 6c5 0 8.5 4.5 9.5 6-.5.8-1.6 2.2-3.1 3.5M6.4 7.6C4.6 8.9 3.2 10.7 2.5 12c1 1.5 4.5 6 9.5 6 1.5 0 2.9-.4 4.1-1M9.9 9.9a3 3 0 0 0 4.2 4.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  }

  // ───────────────────────── shell (paint before any await) ─────────────────────────
  root.innerHTML = `<style>${css()}</style><div id="lbx-app">
  <header class="hd">
    <div class="hd-row">
      <div class="logo" aria-hidden="true"><span>L</span></div>
      <div class="hd-t"><div class="hd-title">Lobsters</div><div class="hd-sub" data-r="sub">Loading the front page…</div></div>
      <button class="ib" data-act="tags" aria-label="Browse tags">${I.hash}<span class="badge" data-r="hidbadge"></span></button>
      <button class="ib" data-act="saved" aria-label="Saved stories">${I.bm}<span class="badge" data-r="badge"></span></button>
      <button class="ib" data-act="refresh" aria-label="Refresh">${I.refresh}</button>
    </div>
    <nav class="feeds" data-r="feeds" role="tablist">
      ${FEEDS.map((f) => `<button class="fd" role="tab" data-feed="${f.id}">${f.label}</button>`).join('')}
      <span class="find" data-r="find"></span>
    </nav>
    <div class="svhead"><button class="back" data-act="back">${I.back}<span>Front page</span></button><div class="svtitle">Saved</div></div>
  </header>
  <main class="scroll" data-r="scroll">
    <div class="rail" data-r="rail"></div>
    <div data-r="top"></div>
    <div data-r="list">${skeleton()}</div>
  </main>
  <div class="layer" data-r="layer" aria-hidden="true">
    <div class="scrim" data-r="scrim"></div>
    <section class="sheet" role="dialog" aria-label="Story" data-r="sheet">
      <div class="sh-top">
        <div class="grab"></div>
        <div class="sh-bar">
          <button class="ib" data-act="close" aria-label="Close">${I.x}</button>
          <div class="sh-cap" data-r="shcap"></div>
          <button class="ib" data-act="save" aria-label="Save story" data-r="savebtn">${I.bm}</button>
        </div>
      </div>
      <div class="sh-scroll" data-r="shscroll"><div data-r="shbody"></div></div>
    </section>
  </div>
  <div class="toast" data-r="toast"></div>
</div>`
  const app = root.querySelector('#lbx-app')
  const $ = (r) => app.querySelector(`[data-r="${r}"]`)
  const scroller = $('scroll'), railEl = $('rail'), topEl = $('top'), listEl = $('list'), sub = $('sub')
  const layer = $('layer'), sheet = $('sheet'), shBody = $('shbody'), shScroll = $('shscroll')
  const pin = (el) => el.addEventListener('scroll', () => { if (el.scrollTop || el.scrollLeft) { el.scrollTop = 0; el.scrollLeft = 0 } })
  pin(app); pin(root); pin(layer)

  let dark = false
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0b0b0d' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e7e7ea' : '#16161a'
    const paper = '#f1f0f3'
    const ac = dark ? '#ff5c66' : '#b8142a'
    const v = {
      '--bg': dark ? mix(bg0, '#2a0a10', 0.18) : mix(bg0, paper, 0.9),
      '--sf': dark ? mix(bg0, '#ffffff', 0.055) : '#ffffff',
      '--sf2': dark ? mix(bg0, '#ffffff', 0.1) : mix(paper, tx, 0.05),
      '--tx': tx,
      '--mu': mix(tx, dark ? bg0 : paper, 0.44),
      '--mu2': mix(tx, dark ? bg0 : paper, 0.62),
      '--hair': dark ? mix(bg0, tx, 0.12) : mix('#ffffff', tx, 0.08),
      '--ac': ac,
      '--ac-ink': dark ? '#22050a' : '#ffffff',
      '--ac-soft': dark ? mix(bg0, ac, 0.16) : mix('#ffffff', ac, 0.09),
      '--shadow': dark ? 'none' : '0 1px 2px rgba(40,10,20,.05), 0 10px 26px rgba(40,10,20,.06)',
      '--border': dark ? `1px solid ${mix(bg0, tx, 0.1)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.62)' : 'rgba(25,8,14,.32)',
      '--sheet': dark ? mix(bg0, '#ffffff', 0.04) : '#fbfafc',
      '--sk': dark ? mix(bg0, tx, 0.08) : mix(paper, tx, 0.06),
      '--sk2': dark ? mix(bg0, tx, 0.14) : mix(paper, '#ffffff', 0.75)
    }
    for (const k in v) app.style.setProperty(k, v[k])
    app.classList.toggle('dark', dark)
  }
  applyVars()
  cleanups.push(ctx.onThemeChange?.(() => { applyVars(); repaintAll() }))

  // ───────────────────────── state ─────────────────────────
  const st = ctx.state || {}
  const ui = {
    feed: FEEDS.some((f) => f.id === st.feed) ? st.feed : 'hottest',
    tag: typeof st.tag === 'string' && /^[a-z0-9_.+-]{1,30}$/i.test(st.tag) ? st.tag : null,
    view: st.view === 'saved' ? 'saved' : 'feed',
    read: new Set(Array.isArray(st.read) ? st.read.slice(-READ_CAP) : []),
    hidden: new Set(Array.isArray(st.hidden) ? st.hidden.filter((t) => typeof t === 'string').slice(0, 60) : []),
    tip: !!st.tip
  }
  const persist = () => {
    try { ctx.setState?.({ feed: ui.feed, tag: ui.tag, view: ui.view, read: [...ui.read].slice(-READ_CAP), hidden: [...ui.hidden], tip: ui.tip }) } catch {}
  }
  const lists = new Map() // key -> { items, page, more, loading, error, loadedAt, token }
  const listKey = () => ui.tag ? 't:' + ui.tag : ui.feed
  const getList = (k = listKey()) => { if (!lists.has(k)) lists.set(k, { items: [], page: 0, more: true, loading: false, error: null, loadedAt: 0, token: 0, scrollY: 0 }); return lists.get(k) }
  let tagInfo = new Map() // tag -> { category, description, is_media }
  let tagsState = 'idle' // idle | loading | ok | error
  let tagsError = ''
  const saved = new Map()
  let savedReady = false, savedError = null
  let alive = true
  cleanups.push(() => { alive = false })

  // ───────────────────────── helpers ─────────────────────────
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const nf = new Intl.NumberFormat('en-US')
  const pf = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 0 })
  const dtf = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const rtf = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' })
  const ts = (s) => { const t = Date.parse(s); return isFinite(t) ? t : Date.now() }
  function ago(t) {
    const s = Math.max(0, (Date.now() - t) / 1000)
    if (s < 60) return 'now'
    if (s < 3600) return `${Math.floor(s / 60)}m`
    if (s < 86400) return `${Math.floor(s / 3600)}h`
    if (s < 86400 * 14) return `${Math.floor(s / 86400)}d`
    return dtf.format(new Date(t))
  }
  function agoLong(t) {
    const s = Math.max(0, (Date.now() - t) / 1000)
    if (s < 45) return 'just now'
    if (s < 3600) return rtf.format(-Math.max(1, Math.round(s / 60)), 'minute')
    if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour')
    return rtf.format(-Math.round(s / 86400), 'day')
  }
  const domain = (u) => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return '' } }
  const safeUrl = (u) => /^https?:\/\//i.test(String(u || '')) ? String(u) : ''
  const catOf = (tag) => tagInfo.get(tag)?.category || ''
  function tagColor(tag) {
    const base = CAT[catOf(tag)] || '#6b7280'
    return dark ? mix(base, '#ffffff', 0.32) : base
  }
  // deep shade of a tag's category, for white-on-color surfaces (banner, active chips) in both themes
  const tagDeep = (tag) => mix(CAT[catOf(tag)] || '#6b7280', '#000000', 0.22)
  const chip = (t, extra = '') => `<span class="tg${tagInfo.get(t)?.is_media ? ' media' : ''}${extra}" data-tag="${esc(t)}" style="--c:${tagColor(t)}">${esc(t)}</span>`
  const visible = (items) => items.filter((s) => !(s.tags || []).some((t) => ui.hidden.has(t) && t !== ui.tag))

  function normStory(s) {
    if (!s || typeof s !== 'object' || !s.short_id || !s.title) return null
    return {
      id: String(s.short_id), title: String(s.title), url: safeUrl(s.url), score: +s.score || 0,
      comments: +s.comment_count || 0, user: String(s.submitter_user?.username || s.submitter_user || ''),
      author: !!s.user_is_author, tags: Array.isArray(s.tags) ? s.tags.map(String) : [], at: ts(s.created_at),
      desc: String(s.description || ''), link: safeUrl(s.comments_url) || `${API}/s/${s.short_id}`
    }
  }

  async function getJSON(path, cacheSeconds) {
    let r
    try { r = await ctx.data.http({ url: API + path, cacheSeconds }) } catch (e) { throw new Error(e?.message || 'Network request failed.') }
    if (!r) throw new Error('No response from lobste.rs.')
    if (r.status === 404) { const e = new Error('lobste.rs has no page here.'); e.code = 404; throw e }
    if (r.status === 429) throw new Error('lobste.rs is rate limiting requests. Try again in a minute.')
    if (r.status >= 500) throw new Error(`lobste.rs is having trouble right now (HTTP\u00a0${r.status}). Give it a moment.`)
    if (r.status < 200 || r.status >= 300) throw new Error(`lobste.rs refused the request (HTTP\u00a0${r.status}).`)
    if (r.data == null) throw new Error('lobste.rs sent an unreadable answer.')
    return r.data
  }

  // sanitize lobste.rs comment / description HTML into a safe fragment
  const ALLOW = new Set(['P', 'BR', 'EM', 'I', 'STRONG', 'B', 'CODE', 'PRE', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'A', 'DEL', 'SUP', 'SUB', 'HR'])
  function cleanHTML(html) {
    const tpl = document.createElement('template')
    tpl.innerHTML = String(html || '')
    const out = document.createElement('div')
    const walk = (src, dst) => {
      for (const n of [...src.childNodes]) {
        if (n.nodeType === 3) { dst.appendChild(document.createTextNode(n.nodeValue)); continue }
        if (n.nodeType !== 1) continue
        let tag = n.tagName
        if (/^H[1-6]$/.test(tag)) tag = 'P'
        if (tag === 'IMG') { const a = safeUrl(n.getAttribute('src')); if (a) { const l = document.createElement('a'); l.href = a; l.target = '_blank'; l.rel = 'noopener'; l.textContent = '[image]'; dst.appendChild(l) } continue }
        if (!ALLOW.has(tag)) { walk(n, dst); continue }
        const el = document.createElement(tag)
        if (tag === 'A') {
          let h = n.getAttribute('href') || ''
          if (h.startsWith('/')) h = API + h
          if (!safeUrl(h)) { walk(n, dst); continue }
          el.href = h; el.target = '_blank'; el.rel = 'noopener nofollow'
        }
        walk(n, el)
        dst.appendChild(el)
      }
    }
    walk(tpl.content, out)
    return out.innerHTML
  }

  // ───────────────────────── toast ─────────────────────────
  const toastEl = $('toast')
  let toastT = 0
  function toast(msg, action) {
    clearTimeout(toastT)
    toastEl.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="tb">${esc(action.label)}</button>` : ''}`
    if (action) toastEl.querySelector('.tb').onclick = () => { action.run(); toastEl.classList.remove('on') }
    toastEl.classList.add('on')
    toastT = setTimeout(() => toastEl.classList.remove('on'), action ? 4200 : 2400)
  }
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── one rAF loop (number tweens), idle when nothing moves ─────────────────────────
  const tweens = new Set()
  let raf = 0
  function loop(t) {
    raf = 0
    for (const tw of tweens) {
      if (!tw.el.isConnected) { tweens.delete(tw); continue }
      if (!tw.t0) tw.t0 = t
      const k = Math.min(1, (t - tw.t0) / tw.dur)
      tw.el.textContent = nf.format(Math.round(tw.to * (1 - Math.pow(1 - k, 3))))
      if (k >= 1) tweens.delete(tw)
    }
    if (tweens.size && !ctx.paused) raf = requestAnimationFrame(loop)
  }
  function tween(el, to) {
    if (reduced || ctx.paused) { el.textContent = nf.format(to); return }
    el.textContent = '0'
    const tw = { el, to, dur: 800, t0: 0 }
    tweens.add(tw)
    // headless / throttled frames: land on the true value regardless
    setTimeout(() => { if (tweens.delete(tw)) el.textContent = nf.format(to) }, 1000)
    if (!raf) raf = requestAnimationFrame(loop)
  }
  function flushTweens() { for (const tw of tweens) tw.el.textContent = nf.format(tw.to); tweens.clear(); if (raf) cancelAnimationFrame(raf); raf = 0 }
  cleanups.push(flushTweens)

  // ───────────────────────── views ─────────────────────────
  function skeleton(n = 7, pulse = true) {
    return (pulse ? `<div class="sk-pulse"><div class="sk p1"></div><div class="sk p2"></div><div class="sk-row3"><div class="sk p3"></div><div class="sk p3"></div><div class="sk p3"></div></div></div>` : '') + `
      <div class="ledger">${Array.from({ length: n }, () => `<div class="sk-row"><div class="sk sv"></div><div class="sk-c"><div class="sk t1"></div><div class="sk t2"></div><div class="sk t3"></div></div></div>`).join('')}</div>`
  }
  const errorView = (title, msg, act = 'retry') => `<div class="state err"><div class="st-ic">${I.warn}</div><div class="st-t">${esc(title)}</div><div class="st-d">${esc(msg)}</div><button class="cta" data-act="${act}">Retry</button></div>`

  function rowHTML(s, i) {
    const read = ui.read.has(s.id)
    const d = domain(s.url)
    return `<div class="row${read ? ' read' : ''}" role="button" tabindex="0" data-open="${esc(s.id)}" style="--i:${i}">
      <div class="vote"><span class="vt">${I.up}</span><b>${nf.format(s.score)}</b></div>
      <div class="mc">
        <div class="ttl">${esc(s.title)}</div>
        <div class="meta">${d ? `<span class="dom">${esc(d)}</span>` : '<span class="dom self">text post</span>'}<span class="by">${esc(s.user)}</span>${s.author ? '<span class="auth">author</span>' : ''}<span class="age">${ago(s.at)}</span></div>
        <div class="tags">${s.tags.map((t) => chip(t)).join('')}</div>
      </div>
      <div class="cmt${s.comments >= 30 ? ' hot' : ''}">${I.bubble}<span>${nf.format(s.comments)}</span>${saved.has(s.id) && ui.view !== 'saved' ? `<span class="svd" aria-label="Saved">${I.bmFill}</span>` : ''}</div>
    </div>`
  }

  // tag rail: tags present in the current list, ranked by frequency
  function renderRail() {
    if (ui.view === 'saved') { railEl.innerHTML = ''; return }
    const L = getList(ui.feed)
    const count = new Map()
    for (const s of visible(L.items)) for (const t of s.tags) count.set(t, (count.get(t) || 0) + 1)
    let tags = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 18)
    if (ui.tag && !tags.some(([t]) => t === ui.tag)) tags.unshift([ui.tag, 0])
    if (!tags.length && !ui.tag) { railEl.innerHTML = ''; return }
    const keep = railEl.querySelector('.rail-in')?.scrollLeft || 0
    railEl.innerHTML = `<div class="rail-in"><button class="rc${ui.tag ? '' : ' on'}" data-tag="">All</button>${tags.map(([t, n]) => `<button class="rc${ui.tag === t ? ' on' : ''}" data-tag="${esc(t)}" style="--c:${tagColor(t)};--cd:${tagDeep(t)}"><i></i>${esc(t)}${n ? `<span>${n}</span>` : ''}</button>`).join('')}<button class="rc alltags" data-act="tags">${I.hash}All tags</button></div>`
    const inner = railEl.querySelector('.rail-in')
    inner.scrollLeft = keep
    if (ui.tag) { const on = inner.querySelector('.rc.on'); if (on && (on.offsetLeft < inner.scrollLeft || on.offsetLeft + on.offsetWidth > inner.scrollLeft + inner.clientWidth)) inner.scrollLeft = on.offsetLeft - 16 }
  }

  // signature card: what the front page is about right now, by tag category
  function pulseHTML(items) {
    const cats = new Map()
    let total = 0, comments = 0
    const tagN = new Map()
    for (const s of items) {
      comments += s.comments
      for (const t of s.tags) {
        const c = catOf(t) || 'other'
        cats.set(c, (cats.get(c) || 0) + 1); total++
        tagN.set(t, (tagN.get(t) || 0) + 1)
      }
    }
    const ranked = [...cats].sort((a, b) => b[1] - a[1])
    const head = ranked.slice(0, 5), rest = ranked.slice(5).reduce((a, [, n]) => a + n, 0)
    const segs = head.map(([c, n]) => ({ c, n, col: c === 'other' ? 'var(--mu2)' : (dark ? mix(CAT[c] || '#6b7280', '#ffffff', 0.32) : CAT[c] || '#6b7280') }))
    if (rest) segs.push({ c: 'more', n: rest, col: 'var(--mu2)' })
    const top = [...tagN].sort((a, b) => b[1] - a[1])[0]
    const busiest = items.reduce((m, s) => (!m || s.comments > m.comments ? s : m), null)
    const label = FEEDS.find((f) => f.id === ui.feed).label
    return `<section class="pulse">
      <div class="pu-hd"><span class="pu-k">${esc(label)} mix</span><span class="pu-n">${tagInfo.size ? `${items.length} stories · by tag category` : `${items.length} stories`}</span></div>
      <div class="bar">${segs.map((g, i) => `<span style="--w:${(g.n / Math.max(1, total) * 100).toFixed(2)}%;--c:${g.col};--i:${i}"></span>`).join('')}</div>
      <div class="lg">${segs.map((g) => `<span><i style="background:${g.col}"></i>${esc(g.c === 'other' ? 'uncategorized' : g.c === 'more' ? 'everything else' : g.c)} <b>${pf.format(g.n / Math.max(1, total))}</b></span>`).join('')}</div>
      <div class="stats">
        <div><b data-tw="${items.length}">${items.length}</b><span>stories</span></div>
        <div><b data-tw="${comments}">${nf.format(comments)}</b><span>comments</span></div>
        ${top ? `<button class="st-tag" data-tag="${esc(top[0])}" style="--c:${tagColor(top[0])}"><b>#${esc(top[0])}</b><span>top tag · ${top[1]}</span></button>` : ''}
      </div>
      ${busiest && busiest.comments ? `<button class="busy" data-open="${esc(busiest.id)}"><span class="bz-k">Loudest thread</span><span class="bz-t">${esc(busiest.title)}</span><span class="bz-n">${I.bubble}${nf.format(busiest.comments)}</span></button>` : ''}
    </section>`
  }
  function tagBannerHTML(tag, n) {
    const info = tagInfo.get(tag)
    const hidden = ui.hidden.has(tag)
    return `<section class="tbn" style="--c:${tagDeep(tag)}">
      <div class="tbn-row"><div class="tbn-h">#${esc(tag)}</div><button class="tbn-x" data-tag="" aria-label="Clear tag">${I.x}</button></div>
      <div class="tbn-d">${info ? esc(info.description || '') : 'Every story filed under this tag, newest first.'}</div>
      <div class="tbn-f">${info?.category ? `<span class="tbn-cat">${esc(info.category)}</span>` : ''}<span class="tbn-n">${n ? `${n} stories` : ''}</span><button class="tbn-hide${hidden ? ' on' : ''}" data-hide="${esc(tag)}">${I.eyeOff}${hidden ? 'Hidden in feeds' : 'Hide in feeds'}</button></div>
    </section>`
  }
  const tipHTML = () => ui.tip ? '' : `<div class="tip"><span>Tap a <b>tag</b> to open its stream, <b>long‑press</b> a story to save it.</span><button class="tip-x" data-act="tip">Got it</button></div>`

  function footHTML(L) {
    if (L.error && L.items.length) return `<div class="more-err">${esc(L.error.message)} <button class="link" data-act="more">Retry</button></div>`
    if (L.loading && L.items.length) return `<div class="more-load"><span class="spin"></span>Loading more…</div>`
    if (L.more && L.items.length) return `<div class="sentinel"></div><button class="more" data-act="more">Load more stories</button>`
    return L.items.length ? `<div class="end">— end of the ${ui.tag ? '#' + esc(ui.tag) : esc(FEEDS.find((x) => x.id === ui.feed).label.toLowerCase())} stream —</div>` : ''
  }

  function renderFeed(animate = true) {
    app.classList.toggle('v-saved', ui.view === 'saved')
    app.classList.toggle('v-tag', !!ui.tag)
    moveInd()
    if (ui.view === 'saved') return renderSaved()
    renderRail()
    const L = getList()
    if (!L.items.length) {
      topEl.innerHTML = ui.tag ? tagBannerHTML(ui.tag, 0) : ''
      if (L.error) listEl.innerHTML = errorView(ui.tag && L.error.code === 404 ? 'Unknown tag' : 'Couldn’t load stories', ui.tag && L.error.code === 404 ? `lobste.rs has no tag named “${ui.tag}”.` : L.error.message)
      else if (!L.loading && L.loadedAt) listEl.innerHTML = `<div class="state"><div class="st-t">Nothing here yet</div><div class="st-d">No stories in this stream right now.</div><button class="cta" data-act="retry">Refresh</button></div>`
      else listEl.innerHTML = skeleton(7, !ui.tag)
      return
    }
    const vis = visible(L.items)
    const hiddenN = L.items.length - vis.length
    topEl.innerHTML = (ui.tag ? tagBannerHTML(ui.tag, L.items.length) : pulseHTML(vis)) + tipHTML()
    if (!animate) topEl.querySelectorAll('.pulse,.tbn,.tip').forEach((n) => n.classList.add('still'))
    if (animate) topEl.querySelectorAll('[data-tw]').forEach((el) => tween(el, +el.dataset.tw))
    const stag = animate && !reduced
    listEl.innerHTML = `<div class="ledger${stag ? ' stag' : ''}">${vis.map((s, i) => rowHTML(s, stag ? Math.min(i, 12) : 0)).join('')}</div>` +
      (hiddenN ? `<button class="hidnote" data-act="tags">${I.eyeOff}${hiddenN} ${hiddenN === 1 ? 'story' : 'stories'} hidden by your tag filters · Manage</button>` : '') + footHTML(L)
    if (!vis.length) listEl.querySelector('.ledger').outerHTML = `<div class="state"><div class="st-t">All hidden</div><div class="st-d">Every story loaded here carries a tag you hid.</div><button class="cta" data-act="tags">Manage tags</button></div>`
    watchSentinel()
  }
  function refreshFoot() {
    listEl.querySelectorAll('.sentinel,.more,.more-load,.more-err,.end').forEach((n) => n.remove())
    listEl.insertAdjacentHTML('beforeend', footHTML(getList()))
    watchSentinel()
  }
  function repaintAll() {
    if (ui.view === 'feed' || ui.view === 'saved') { const y = scroller.scrollTop; renderFeed(false); scroller.scrollTop = y }
    if (sheetMode === 'story' && openStory) paintStory(false)
    if (sheetMode === 'tags') paintTags()
  }

  let io = null
  function watchSentinel() {
    io?.disconnect()
    const s = listEl.querySelector('.sentinel')
    if (!s || typeof IntersectionObserver === 'undefined') return
    io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) loadMore() }, { root: scroller, rootMargin: '500px 0px' })
    io.observe(s)
  }
  cleanups.push(() => io?.disconnect())

  // ───────────────────────── loading ─────────────────────────
  const pathFor = (key, n) => {
    if (key.startsWith('t:')) { const t = encodeURIComponent(key.slice(2)); return n === 1 ? `/t/${t}.json` : `/t/${t}/page/${n}.json` }
    const f = FEEDS.find((x) => x.id === key)
    return n === 1 ? f.first : f.page(n)
  }
  async function loadList(key, { fresh = false, quiet = false } = {}) {
    const L = getList(key)
    const token = ++L.token
    L.error = null
    L.loading = true
    if (!quiet && key === listKey() && ui.view === 'feed' && !L.items.length) renderFeed()
    spinRefresh(true)
    try {
      const data = await getJSON(pathFor(key, 1), fresh ? 15 : 90)
      if (token !== L.token || !alive) return
      if (!Array.isArray(data)) throw new Error('lobste.rs sent an unexpected list.')
      L.items = data.map(normStory).filter(Boolean)
      L.page = 1
      L.more = data.length >= PER_PAGE
      L.loadedAt = Date.now()
      L.loading = false
      if (key === listKey() && ui.view === 'feed') {
        const keep = quiet ? scroller.scrollTop : 0
        renderFeed(!quiet)
        scroller.scrollTop = keep
      } else if (!key.startsWith('t:') && key === ui.feed && ui.view === 'feed') renderRail()
    } catch (e) {
      if (token !== L.token || !alive) return
      L.loading = false
      if (quiet && L.items.length) toast('Couldn’t refresh. Showing the last copy.')
      else { L.error = e; if (key === listKey() && ui.view === 'feed') renderFeed() }
    } finally {
      if (token === L.token) { L.loading = false; spinRefresh(false); updateSub() }
    }
  }
  let moreBusy = false
  async function loadMore() {
    const key = listKey(), L = getList(key)
    if (moreBusy || !L.more || !L.page || ui.view !== 'feed') return
    moreBusy = true
    const token = L.token
    L.error = null; L.loading = true
    refreshFoot()
    try {
      const data = await getJSON(pathFor(key, L.page + 1), 120)
      if (token !== L.token || !alive) return
      if (!Array.isArray(data)) throw new Error('lobste.rs sent an unexpected list.')
      const have = new Set(L.items.map((s) => s.id))
      const add = data.map(normStory).filter((s) => s && !have.has(s.id))
      L.items = L.items.concat(add)
      L.page++
      L.more = data.length >= PER_PAGE && L.page < 12
      L.loading = false
      if (key === listKey() && ui.view === 'feed') {
        const box = listEl.querySelector('.ledger')
        const vis = visible(add)
        if (box) {
          const tmp = document.createElement('div')
          tmp.innerHTML = vis.map((s, j) => rowHTML(s, j)).join('')
          ;[...tmp.children].forEach((n) => { if (!reduced) n.classList.add('in'); box.appendChild(n) })
          refreshFoot()
        } else renderFeed(false)
        renderRail()
      }
    } catch (e) {
      L.loading = false
      if (e.code === 404) { L.more = false } else L.error = e
      if (key === listKey() && ui.view === 'feed') refreshFoot()
      L.error = null
    } finally {
      L.loading = false
      moreBusy = false
      updateSub()
    }
  }
  async function loadTags() {
    if (tagsState === 'loading' || tagsState === 'ok') return
    tagsState = 'loading'
    if (sheetMode === 'tags') paintTags()
    try {
      const data = await getJSON('/tags.json', 86400)
      if (!Array.isArray(data)) throw new Error('lobste.rs sent an unexpected tag list.')
      const m = new Map()
      for (const t of data) if (t && t.tag && t.active !== false) m.set(String(t.tag), { category: String(t.category || ''), description: String(t.description || ''), is_media: !!t.is_media, privileged: !!t.privileged })
      if (!alive) return
      tagInfo = m
      tagsState = 'ok'
      repaintAll()
    } catch (e) {
      tagsState = 'error'; tagsError = e.message
      if (sheetMode === 'tags') paintTags()
    }
  }

  function spinRefresh(on) { app.querySelector('[data-act=refresh]')?.classList.toggle('spin-on', !!on && ui.view === 'feed') }
  function updateSub() {
    const hb = $('hidbadge')
    hb.textContent = ui.hidden.size || ''; hb.classList.toggle('on', ui.hidden.size > 0)
    const b = $('badge')
    b.textContent = saved.size || ''; b.classList.toggle('on', saved.size > 0)
    if (ui.view === 'saved') { sub.textContent = !savedReady ? 'Loading…' : saved.size ? `${saved.size} saved ${saved.size === 1 ? 'story' : 'stories'}` : 'Nothing saved yet'; return }
    const L = getList()
    if (L.loading && !L.items.length) sub.textContent = ui.tag ? `Loading #${ui.tag}…` : 'Loading the front page…'
    else if (L.error && !L.items.length) sub.textContent = 'Couldn’t reach lobste.rs'
    else if (L.loadedAt) { const a = Date.now() - L.loadedAt < 45e3 ? 'just now' : `${ago(L.loadedAt)} ago`; sub.textContent = ui.tag ? `#${ui.tag} · updated ${a}` : `Updated ${a}` }
  }
  let subTimer = 0
  const startSub = () => { clearInterval(subTimer); subTimer = setInterval(() => { if (!ctx.paused) updateSub() }, 30000) }
  startSub()
  cleanups.push(() => clearInterval(subTimer))

  // feed tab indicator
  function moveInd() {
    const nav = $('feeds'), ind = $('find')
    nav.querySelectorAll('.fd').forEach((b) => { const on = b.dataset.feed === ui.feed; b.classList.toggle('on', on); b.setAttribute('aria-selected', on) })
    const on = nav.querySelector('.fd.on')
    if (on) { ind.style.width = on.offsetWidth - 20 + 'px'; ind.style.transform = `translateX(${on.offsetLeft + 10}px)` }
  }
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => moveInd()) : null
  ro?.observe($('feeds'))
  cleanups.push(() => ro?.disconnect())

  // ───────────────────────── saved (ctx.store) ─────────────────────────
  async function loadSaved() {
    savedError = null
    try {
      const rows = await ctx.store.list('saved:')
      saved.clear()
      for (const r of rows || []) if (r && String(r.key).startsWith('saved:') && r.value && r.value.id) saved.set(r.value.id, r.value)
      savedReady = true
    } catch (e) { savedError = e; savedReady = true }
    if (!alive) return
    updateSub()
    if (ui.view === 'saved') renderSaved()
  }
  function renderSaved() {
    railEl.innerHTML = ''
    topEl.innerHTML = ''
    if (!savedReady) { listEl.innerHTML = skeleton(3, false); return }
    if (savedError && !saved.size) { listEl.innerHTML = errorView('Couldn’t open your saved stories', savedError.message || String(savedError), 'saved-retry'); return }
    if (!saved.size) {
      listEl.innerHTML = `<div class="state"><div class="st-ic acc">${I.bm}</div><div class="st-t">Your reading pile is empty</div><div class="st-d">Long-press any story, or tap the bookmark inside one, to keep it here.</div><button class="cta" data-act="back">Browse the front page</button></div>`
      return
    }
    const items = [...saved.values()].sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
    listEl.innerHTML = `<div class="sv-hint">Long-press to remove · ${saved.size} kept</div><div class="ledger${reduced ? '' : ' stag'}">${items.map((s, i) => rowHTML({ ...s, tags: s.tags || [], at: s.at || Date.now(), comments: s.comments || 0, score: s.score || 0 }, Math.min(i, 12))).join('')}</div>`
  }
  async function toggleSave(s) {
    if (!s) return
    const was = saved.get(s.id)
    const rec = { id: s.id, title: s.title, url: s.url, user: s.user, author: !!s.author, score: s.score, comments: s.comments, tags: s.tags.slice(0, 8), at: s.at, link: s.link, savedAt: Date.now() }
    if (was) saved.delete(s.id); else saved.set(s.id, rec)
    afterSave(s.id)
    try {
      if (was) await ctx.store.delete('saved:' + s.id); else await ctx.store.put('saved:' + s.id, rec)
      toast(was ? 'Removed from Saved' : 'Saved for later', { label: 'Undo', run: () => toggleSave(was || rec) })
    } catch (e) {
      if (was) saved.set(s.id, was); else saved.delete(s.id)
      afterSave(s.id)
      toast(`Couldn’t ${was ? 'remove' : 'save'}: ${e?.message || 'storage error'}`)
    }
  }
  function afterSave(id) {
    updateSub()
    const b = $('badge'); b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump')
    if (ui.view === 'saved') renderSaved()
    else listEl.querySelectorAll(`[data-open="${CSS.escape(id)}"]`).forEach((row) => {
      if (!row.classList.contains('row')) return
      const meta = row.querySelector('.cmt'); meta.querySelector('.svd')?.remove()
      if (saved.has(id)) { meta.insertAdjacentHTML('beforeend', `<span class="svd">${I.bmFill}</span>`); row.classList.add('pop'); setTimeout(() => row.classList.remove('pop'), 450) }
    })
    if (openStory?.id === id) paintSaveBtn()
  }
  const findStory = (id) => { for (const L of lists.values()) { const s = L.items.find((x) => x.id === id); if (s) return s } const v = saved.get(id); return v ? { tags: [], ...v } : null }

  // ───────────────────────── sheet: story + comments, or the tag browser ─────────────────────────
  let sheetMode = null // 'story' | 'tags'
  let openStory = null, thread = null // thread: { state, comments, error, shown, folded:Set, desc }
  let tagMode = 'open'
  function openSheet(mode) {
    sheetMode = mode
    app.classList.toggle('sh-story', mode === 'story')
    layer.classList.add('on'); layer.setAttribute('aria-hidden', 'false')
    sheet.style.transform = ''
    shScroll.scrollTop = 0
  }
  function closeSheet() {
    layer.classList.remove('on'); layer.setAttribute('aria-hidden', 'true')
    sheet.style.transform = ''
    sheetMode = null; openStory = null; thread = null
  }
  function paintSaveBtn() { const b = $('savebtn'); b.classList.toggle('on', !!openStory && saved.has(openStory.id)) }

  async function showStory(id) {
    const s = findStory(id)
    if (!s) return
    if (!ui.read.has(id)) { ui.read.add(id); persist(); listEl.querySelectorAll(`.row[data-open="${CSS.escape(id)}"]`).forEach((r) => r.classList.add('read')) }
    openStory = s
    thread = { state: 'loading', comments: [], error: null, shown: CM_PAGE, folded: new Set(), desc: s.desc || '' }
    openSheet('story')
    paintStory(true)
    paintSaveBtn()
    loadThread(s)
  }
  async function loadThread(s) {
    const t = thread
    t.state = 'loading'; t.error = null
    try {
      const d = await getJSON(`/s/${encodeURIComponent(s.id)}.json`, 60)
      if (thread !== t || !alive) return
      const list = Array.isArray(d.comments) ? d.comments : []
      t.comments = list.map((c) => ({ id: String(c.short_id || ''), user: String(c.commenting_user?.username || c.commenting_user || ''), score: +c.score || 0, depth: Math.max(0, +c.depth || 0), at: ts(c.created_at), html: c.is_deleted ? '' : c.is_moderated ? '' : String(c.comment || ''), gone: c.is_deleted ? 'deleted' : c.is_moderated ? 'removed by a moderator' : '', link: safeUrl(c.url) }))
      t.desc = String(d.description || s.desc || '')
      const fresh = normStory(d)
      if (fresh) { s.score = fresh.score; s.comments = fresh.comments }
      t.state = 'ok'
    } catch (e) { if (thread !== t) return; t.state = 'error'; t.error = e }
    if (thread === t && sheetMode === 'story') paintStory(false)
  }
  function paintStory(first) {
    const s = openStory, t = thread
    const d = domain(s.url)
    const L = getList()
    const rank = L.items.findIndex((x) => x.id === s.id)
    $('shcap').textContent = ui.view === 'saved' ? 'Saved story' : `${ui.tag ? '#' + ui.tag : FEEDS.find((f) => f.id === ui.feed).label}${rank >= 0 ? ` · #${rank + 1}` : ''}`
    const y = shScroll.scrollTop
    let cm = ''
    if (t.state === 'loading') cm = Array.from({ length: 4 }, (_, i) => `<div class="sk-cm" style="margin-left:${[0, 14, 28, 0][i]}px"><div class="sk c1"></div><div class="sk c2"></div><div class="sk c3"></div></div>`).join('')
    else if (t.state === 'error') cm = `<div class="cm-err"><b>Couldn’t load the discussion</b><span>${esc(t.error.message)}</span><button class="cta sm" data-act="thread-retry">Retry</button></div>`
    else if (!t.comments.length) cm = `<div class="cm-empty">No comments yet. Be the first on <a href="${esc(s.link)}" target="_blank" rel="noopener">lobste.rs</a>.</div>`
    else cm = commentsHTML(t, s)
    shBody.innerHTML = `<article class="sd">
      <div class="sd-tags">${s.tags.map((x) => chip(x)).join('')}</div>
      <h2 class="sd-ttl">${esc(s.title)}</h2>
      <div class="sd-meta"><span class="sd-sc">${I.up}${nf.format(s.score)}</span><span>by <b>${esc(s.user)}</b>${s.author ? ' <span class="auth">author</span>' : ''}</span><span>${esc(agoLong(s.at))}</span></div>
      ${t.desc ? `<div class="sd-desc rich">${cleanHTML(t.desc)}</div>` : ''}
      <div class="sd-acts">${s.url ? `<a class="cta" href="${esc(s.url)}" target="_blank" rel="noopener"><span class="ct">Read on ${esc(d)}</span>${I.ext}</a>` : ''}<a class="cta ghost" href="${esc(s.link)}" target="_blank" rel="noopener">lobste.rs${s.url ? '' : I.ext}</a></div>
      <div class="cm-h"><span>Discussion</span><b>${nf.format(t.state === 'ok' ? t.comments.length : s.comments)}</b></div>
      <div class="cms">${cm}</div>
    </article>`
    if (!first) shScroll.scrollTop = y
  }
  function commentsHTML(t, s) {
    const out = []
    let hideBelow = -1, shown = 0, i = 0
    const list = t.comments
    for (; i < list.length && shown < t.shown; i++) {
      const c = list[i]
      if (hideBelow >= 0) { if (c.depth > hideBelow) continue; hideBelow = -1 }
      const folded = t.folded.has(c.id)
      let kids = 0
      if (folded) { for (let j = i + 1; j < list.length && list[j].depth > c.depth; j++) kids++; hideBelow = c.depth }
      const dpt = Math.min(c.depth, 5)
      out.push(`<div class="cm${folded ? ' fold' : ''}" style="--d:${dpt};--rc:${RAILS[c.depth % RAILS.length]}">
        <button class="cm-hd" data-fold="${esc(c.id)}"><b>${esc(c.user || '—')}</b>${c.user && c.user === s.user ? '<span class="op">OP</span>' : ''}<span class="cm-sc">${I.up}${nf.format(c.score)}</span><span class="cm-ag">${ago(c.at)}</span>${folded ? `<span class="cm-n">+${kids + 1}</span>` : ''}</button>
        ${folded ? '' : c.gone ? `<div class="cm-gone">Comment ${esc(c.gone)}</div>` : `<div class="cm-b rich">${cleanHTML(c.html)}</div>`}
      </div>`)
      shown++
    }
    const left = list.length - i
    if (left > 0) out.push(`<button class="cm-more" data-act="cm-more">Show ${Math.min(left, CM_PAGE)} more of ${nf.format(left)}</button>`)
    else out.push(`<div class="end">— end of thread —</div>`)
    return out.join('')
  }

  function showTags() {
    openSheet('tags')
    $('shcap').textContent = 'Tags'
    $('savebtn').classList.remove('on')
    paintTags()
    loadTags()
  }
  function paintTags() {
    const y = shScroll.scrollTop
    if (tagsState === 'error') { shBody.innerHTML = errorView('Couldn’t load tags', tagsError, 'tags-retry'); return }
    if (tagsState !== 'ok') { shBody.innerHTML = `<div class="tg-sk">${Array.from({ length: 18 }, (_, i) => `<span class="sk" style="width:${50 + (i * 37) % 60}px"></span>`).join('')}</div>`; return }
    const groups = new Map()
    for (const [t, info] of tagInfo) { const c = info.category || 'other'; if (!groups.has(c)) groups.set(c, []); groups.get(c).push(t) }
    const order = [...groups].sort((a, b) => b[1].length - a[1].length)
    shBody.innerHTML = `<div class="tgs">
      <div class="seg"><button class="sg${tagMode === 'open' ? ' on' : ''}" data-tmode="open">Open a stream</button><button class="sg${tagMode === 'hide' ? ' on' : ''}" data-tmode="hide">Hide tags${ui.hidden.size ? ` · ${ui.hidden.size}` : ''}</button></div>
      <p class="tgs-hint">${tagMode === 'open' ? 'Tap a tag to read only its stories.' : 'Hidden tags disappear from Hottest, Newest and Active. Tap again to bring them back.'}</p>
      ${order.map(([c, ts2]) => `<div class="tgc"><div class="tgc-h"><i style="background:${dark ? mix(CAT[c] || '#6b7280', '#ffffff', 0.32) : CAT[c] || '#6b7280'}"></i>${esc(c)}<span>${ts2.length}</span></div><div class="tgc-l">${ts2.sort().map((t) => `<button class="tb2${ui.hidden.has(t) ? ' off' : ''}${ui.tag === t ? ' cur' : ''}" data-pick="${esc(t)}" style="--c:${tagColor(t)};--cd:${tagDeep(t)}">${ui.hidden.has(t) ? I.eyeOff : ''}${esc(t)}</button>`).join('')}</div></div>`).join('')}
    </div>`
    shScroll.scrollTop = y
  }

  // ───────────────────────── navigation ─────────────────────────
  function setTag(tag) {
    const prev = listKey()
    getList(prev).scrollY = scroller.scrollTop
    ui.tag = tag || null
    ui.view = 'feed'
    persist()
    const L = getList()
    renderFeed(true)
    scroller.scrollTop = 0
    updateSub()
    if (!L.items.length || Date.now() - L.loadedAt > 5 * 60e3) loadList(listKey(), { quiet: !!L.items.length })
  }
  function setFeed(id) {
    if (ui.feed === id && !ui.tag && ui.view === 'feed') { scroller.scrollTo?.({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); return }
    getList(listKey()).scrollY = scroller.scrollTop
    ui.feed = id; ui.tag = null; ui.view = 'feed'
    persist()
    const L = getList()
    renderFeed(true)
    scroller.scrollTop = 0
    updateSub()
    if (!L.items.length || Date.now() - L.loadedAt > 5 * 60e3) loadList(id, { quiet: !!L.items.length })
  }
  function setView(v) {
    ui.view = v
    persist()
    renderFeed(true)
    scroller.scrollTop = v === 'feed' ? getList().scrollY || 0 : 0
    updateSub()
    if (v === 'feed' && !getList().items.length && !getList().loading) loadList(listKey())
  }

  // ───────────────────────── events ─────────────────────────
  let lpFired = false, lpTimer = 0, lpStart = null
  app.addEventListener('pointerdown', (e) => {
    // a long-press that ends without a click (common on iOS) must not swallow the next tap
    lpFired = false
    const row = e.target.closest('.row')
    if (!row || e.target.closest('[data-tag]')) return
    lpStart = { x: e.clientX, y: e.clientY }
    clearTimeout(lpTimer)
    lpTimer = setTimeout(() => {
      lpFired = true
      row.classList.add('lp'); setTimeout(() => row.classList.remove('lp'), 300)
      toggleSave(findStory(row.dataset.open))
    }, 520)
  })
  const lpCancel = () => clearTimeout(lpTimer)
  app.addEventListener('pointermove', (e) => { if (lpStart && Math.hypot(e.clientX - lpStart.x, e.clientY - lpStart.y) > 9) lpCancel() })
  app.addEventListener('pointerup', lpCancel)
  app.addEventListener('pointercancel', lpCancel)
  app.addEventListener('contextmenu', (e) => { if (e.target.closest('.row')) e.preventDefault() })
  cleanups.push(() => clearTimeout(lpTimer))

  app.addEventListener('click', (e) => {
    if (e.target.closest('a[href]')) return // the host opens links
    if (lpFired) { lpFired = false; e.preventDefault(); return }
    const pick = e.target.closest('[data-pick]')
    if (pick) {
      const t = pick.dataset.pick
      if (tagMode === 'hide') {
        if (ui.hidden.has(t)) ui.hidden.delete(t); else ui.hidden.add(t)
        persist(); paintTags(); updateSub()
        if (ui.view === 'feed') { const y = scroller.scrollTop; renderFeed(false); scroller.scrollTop = y }
      } else { closeSheet(); setTag(t) }
      return
    }
    const tm = e.target.closest('[data-tmode]')
    if (tm) { tagMode = tm.dataset.tmode; paintTags(); return }
    const hide = e.target.closest('[data-hide]')
    if (hide) {
      const t = hide.dataset.hide
      if (ui.hidden.has(t)) ui.hidden.delete(t); else ui.hidden.add(t)
      persist(); updateSub(); topEl.innerHTML = tagBannerHTML(t, getList().items.length) + tipHTML()
      toast(ui.hidden.has(t) ? `#${t} is now hidden in Hottest, Newest and Active` : `#${t} is back in your feeds`)
      return
    }
    const tg = e.target.closest('[data-tag]')
    if (tg) {
      const t = tg.dataset.tag
      if (sheetMode) closeSheet()
      if (!t) return setTag(null)
      if (t === ui.tag && tg.classList.contains('rc')) return setTag(null)
      return setTag(t)
    }
    const fd = e.target.closest('[data-feed]')
    if (fd) return setFeed(fd.dataset.feed)
    const fold = e.target.closest('[data-fold]')
    if (fold && thread) { const id = fold.dataset.fold; if (thread.folded.has(id)) thread.folded.delete(id); else thread.folded.add(id); paintStory(false); return }
    const act = e.target.closest('[data-act]')?.dataset.act
    if (act) {
      if (act === 'refresh') { if (ui.view === 'feed') { const b = e.target.closest('.ib'); b.classList.remove('kick'); void b.offsetWidth; b.classList.add('kick'); loadList(listKey(), { fresh: true, quiet: !!getList().items.length }) } return }
      if (act === 'retry') return loadList(listKey(), { fresh: true })
      if (act === 'more') return loadMore()
      if (act === 'saved') return setView(ui.view === 'saved' ? 'feed' : 'saved')
      if (act === 'back') { if (ui.view === 'saved') return setView('feed'); return }
      if (act === 'saved-retry') { savedReady = false; renderSaved(); return loadSaved() }
      if (act === 'tags') return showTags()
      if (act === 'tags-retry') { tagsState = 'idle'; return loadTags() }
      if (act === 'tip') { ui.tip = true; persist(); app.querySelector('.tip')?.remove(); return }
      if (act === 'close') return closeSheet()
      if (act === 'save') { if (openStory) toggleSave(openStory); return }
      if (act === 'thread-retry') { if (openStory) { thread.state = 'loading'; paintStory(false); loadThread(openStory) } return }
      if (act === 'cm-more') { thread.shown += CM_PAGE; paintStory(false); return }
    }
    const op = e.target.closest('[data-open]')
    if (op) return showStory(op.dataset.open)
  })
  app.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.row')) { e.preventDefault(); showStory(e.target.dataset.open) }
    if (e.key === 'Escape' && sheetMode) closeSheet()
  })
  $('scrim').addEventListener('click', closeSheet)

  // swipe the sheet down to dismiss (from the grabber, or from the top of its scroll)
  let drag = null
  sheet.addEventListener('touchstart', (e) => {
    const t = e.touches[0]
    const fromTop = !!e.target.closest('.sh-top')
    if (!fromTop && shScroll.scrollTop > 0) { drag = null; return }
    drag = { y: t.clientY, t: Date.now(), dy: 0, fromTop, on: false }
  }, { passive: true })
  sheet.addEventListener('touchmove', (e) => {
    if (!drag) return
    const dy = e.touches[0].clientY - drag.y
    if (!drag.on) { if (dy > 6 && (drag.fromTop || shScroll.scrollTop <= 0)) { drag.on = true; sheet.classList.add('drag') } else if (dy < -4) { drag = null; return } else return }
    drag.dy = Math.max(0, dy)
    sheet.style.transform = `translateY(${drag.dy}px)`
    if (e.cancelable) e.preventDefault()
  }, { passive: false })
  sheet.addEventListener('touchend', () => {
    if (!drag) return
    const d = drag; drag = null
    sheet.classList.remove('drag')
    if (!d.on) return
    const v = d.dy / Math.max(1, Date.now() - d.t)
    if (d.dy > 120 || v > 0.6) closeSheet(); else sheet.style.transform = ''
  })

  // ───────────────────────── lifecycle ─────────────────────────
  cleanups.push(ctx.onPause?.(() => { clearInterval(subTimer); flushTweens() }))
  cleanups.push(ctx.onResume?.(() => {
    startSub(); updateSub()
    const L = getList()
    if (ui.view === 'feed' && L.loadedAt && Date.now() - L.loadedAt > 10 * 60e3) loadList(listKey(), { quiet: true })
  }))

  // ───────────────────────── boot ─────────────────────────
  renderFeed(true)
  updateSub()
  loadTags()
  loadSaved()
  if (ui.view === 'feed') {
    await loadList(listKey())
    if (ui.tag) loadList(ui.feed, { quiet: true }) // keeps the tag rail meaningful
  } else loadList(ui.feed, { quiet: true })

  // ───────────────────────── styles ─────────────────────────
  function css() {
    return `
#root.lbx{overflow:hidden!important;padding:0!important;padding-bottom:0!important;background:var(--bg,transparent)}
#lbx-app{--f:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;--s:"New York",ui-serif,"Iowan Old Style",Charter,Georgia,serif;
  position:relative;height:100%;min-height:0!important;display:flex;flex-direction:column;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font:15px/1.4 var(--f);font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#lbx-app *{box-sizing:border-box;max-width:none!important}
#lbx-app button{font-family:inherit;color:inherit;border:0;background:none;padding:0;margin:0;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;cursor:pointer;-webkit-user-select:none;user-select:none;text-align:inherit}
#lbx-app svg{max-height:none!important;flex-shrink:0}
#lbx-app a{color:var(--ac)}
/* header */
#lbx-app .hd{flex-shrink:0;padding:12px 16px 0;position:relative;z-index:2}
#lbx-app .hd-row{display:flex;align-items:center;gap:8px;height:48px}
#lbx-app .logo{width:40px;height:40px;border-radius:13px;flex-shrink:0;display:flex;align-items:center;justify-content:center;color:#fff;background:linear-gradient(155deg,color-mix(in srgb,var(--ac) 82%,#ff8a5c),var(--ac) 55%,color-mix(in srgb,var(--ac) 70%,#000));box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 32%,transparent)}
#lbx-app.dark .logo{box-shadow:none;color:#fff}
#lbx-app .logo span{font:700 25px/1 var(--s);transform:translateY(1px)}
#lbx-app .hd-t{flex:1;min-width:0;margin-left:2px}
#lbx-app .hd-title{font:700 23px/1.05 var(--s);letter-spacing:-.02em}
#lbx-app .hd-sub{font-size:12px;color:var(--mu);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#lbx-app .ib{position:relative;width:42px;height:44px;min-width:42px!important;min-height:44px!important;border-radius:14px;display:flex;align-items:center;justify-content:center;color:var(--tx);transition:transform .15s,background .2s}
#lbx-app .ib:active{transform:scale(.9);background:var(--sf2)}
#lbx-app .ib.spin-on svg{animation:lbspin .8s linear infinite}
#lbx-app .ib.kick svg{animation:lbspin .6s cubic-bezier(.3,.7,.3,1)}
#lbx-app .ib.on{color:var(--ac)}#lbx-app .ib.on .bmp{fill:currentColor}
#lbx-app .badge{position:absolute;top:5px;right:2px;min-width:17px;height:17px;padding:0 4px;border-radius:9px;background:var(--ac);color:var(--ac-ink);font-size:10.5px;font-weight:800;line-height:17px;text-align:center;transform:scale(0);transition:transform .25s cubic-bezier(.3,1.6,.5,1)}
#lbx-app [data-r=hidbadge]{background:var(--tx);color:var(--bg)}
#lbx-app .badge.on{transform:scale(1)}
#lbx-app .badge.bump{animation:lbbump .42s}
#lbx-app.v-saved [data-act=saved]{color:var(--ac)}#lbx-app.v-saved [data-act=saved] .bmp{fill:currentColor}
#lbx-app.v-saved [data-act=refresh]{opacity:.35}
#lbx-app .feeds{position:relative;display:flex;gap:4px;margin:6px -6px 0;border-bottom:1px solid var(--hair)}
#lbx-app .fd{position:relative;height:42px!important;min-height:42px!important;padding:0 10px;font:600 16px/1 var(--s)!important;letter-spacing:-.01em;color:var(--mu);white-space:nowrap;transition:color .2s,transform .12s}
#lbx-app .fd.on{color:var(--tx);font-weight:700!important}
#lbx-app .fd:active{transform:scale(.95)}
#lbx-app.v-tag .fd.on{color:var(--mu)}
#lbx-app .find{position:absolute;left:0;bottom:-1px;height:3px;width:0;border-radius:3px 3px 0 0;background:var(--ac);transition:transform .34s cubic-bezier(.3,.9,.3,1),width .34s cubic-bezier(.3,.9,.3,1),opacity .2s}
#lbx-app.v-tag .find{opacity:.25}
#lbx-app .svhead{display:none;align-items:center;gap:8px;height:48px;margin:2px 0 4px}
#lbx-app.v-saved .feeds{display:none}
#lbx-app.v-saved .svhead{display:flex}
#lbx-app .back{display:flex;align-items:center;gap:2px;height:40px!important;padding:0 12px 0 6px;border-radius:12px;background:var(--sf2);font-size:14px!important;font-weight:650;color:var(--ac)}
#lbx-app .back:active{transform:scale(.95)}
#lbx-app .svtitle{font:700 19px/1 var(--s);margin-left:4px}
#lbx-app .scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:0 16px max(24px,env(safe-area-inset-bottom));position:relative}
/* tag rail */
#lbx-app .rail{margin:0 -16px}
#lbx-app .rail-in{display:flex;gap:6px;overflow-x:auto;overflow-y:hidden;padding:12px 16px 10px;scrollbar-width:none;overscroll-behavior-x:contain;touch-action:pan-x pan-y}
#lbx-app .rail-in::-webkit-scrollbar{display:none}
#lbx-app .rc{flex-shrink:0;display:inline-flex;align-items:center;gap:6px;height:34px!important;min-height:34px!important;padding:0 12px;border-radius:999px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:13.5px!important;font-weight:620;white-space:nowrap;color:var(--tx);transition:transform .14s,background .2s,color .2s}
#lbx-app .rc i{width:7px;height:7px;border-radius:50%;background:var(--c)}
#lbx-app .rc span{font-size:11.5px;color:var(--mu);font-weight:700}
#lbx-app .rc:active{transform:scale(.94)}
#lbx-app .rc.on{background:var(--tx);color:var(--bg);box-shadow:none}
#lbx-app .rc.on:not([data-tag=""]){background:var(--cd,var(--c));color:#fff}
#lbx-app .rc.on i{background:#fff}#lbx-app .rc.on span{color:inherit;opacity:.8}
#lbx-app .rc.alltags{color:var(--mu);gap:4px}#lbx-app .rc.alltags svg{width:15px;height:15px}
/* pulse */
#lbx-app .pulse{border-radius:22px;padding:15px 16px 14px;margin:2px 0 12px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:lbin .5s cubic-bezier(.2,.8,.3,1) both}
#lbx-app .pu-hd{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
#lbx-app .pu-k{font:700 17px/1.1 var(--s);letter-spacing:-.01em}
#lbx-app .pu-n{font-size:12px;color:var(--mu);white-space:nowrap}
#lbx-app .bar{display:flex;gap:3px;height:12px;margin:12px 0 9px}
#lbx-app .bar span{width:var(--w);min-width:6px;border-radius:4px;background:var(--c);transform-origin:left;animation:lbgrow .7s cubic-bezier(.2,.8,.3,1) both;animation-delay:calc(var(--i) * 70ms + 120ms)}
#lbx-app .lg{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px;color:var(--mu)}
#lbx-app .lg span{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
#lbx-app .lg i{width:8px;height:8px;border-radius:3px}
#lbx-app .lg b{color:var(--tx);font-weight:700}
#lbx-app .stats{display:flex;gap:8px;margin-top:13px}
#lbx-app .stats>*{flex:0 0 auto;min-width:62px;display:flex;flex-direction:column;justify-content:center;padding:9px 11px;border-radius:14px;background:var(--sf2);height:56px}
#lbx-app .stats b{font-size:19px;font-weight:780;line-height:1;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#lbx-app .stats span{font-size:11px;color:var(--mu);margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#lbx-app .st-tag{flex:1 1 0!important;background:color-mix(in srgb,var(--c) 13%,var(--sf))!important;transition:transform .14s}
#lbx-app .st-tag b{color:var(--c);font-size:clamp(14.5px,4.2vw,16.5px);letter-spacing:-.025em}
#lbx-app .st-tag:active{transform:scale(.96)}
#lbx-app .busy{display:flex;align-items:center;gap:10px;width:100%;margin-top:10px;padding:10px 12px;border-radius:14px;border:1px dashed var(--hair);transition:transform .14s}
#lbx-app .busy:active{transform:scale(.98)}
#lbx-app .bz-k{font-size:10.5px;font-weight:750;text-transform:uppercase;letter-spacing:.07em;color:var(--ac);white-space:nowrap}
#lbx-app .bz-t{flex:1;min-width:0;font-size:13.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#lbx-app .bz-n{display:inline-flex;align-items:center;gap:3px;font-size:12.5px;font-weight:700;color:var(--mu)}
/* tag banner */
#lbx-app .tbn{position:relative;overflow:hidden;border-radius:22px;padding:15px 16px 13px;margin:2px 0 12px;color:#fff;background:linear-gradient(145deg,var(--c),color-mix(in srgb,var(--c) 72%,#000));animation:lbin .45s cubic-bezier(.2,.8,.3,1) both}
#lbx-app .tbn::after{content:"#";position:absolute;right:8px;top:-22px;font:800 130px/1 var(--s);opacity:.12;pointer-events:none}
#lbx-app .tbn-row{display:flex;align-items:center;justify-content:space-between}
#lbx-app .tbn-h{font:700 26px/1.1 var(--s);letter-spacing:-.02em}
#lbx-app .tbn-x{width:36px;height:36px!important;min-height:36px!important;border-radius:12px;background:rgba(255,255,255,.2);display:flex;align-items:center;justify-content:center;position:relative;z-index:1}
#lbx-app .tbn-d{font-size:14px;opacity:.92;margin:6px 0 12px;line-height:1.35}
#lbx-app .tbn-f{display:flex;align-items:center;gap:8px;font-size:12px;opacity:.95;min-width:0}#lbx-app .tbn-n{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
#lbx-app .tbn-cat{padding:3px 8px;border-radius:7px;background:rgba(255,255,255,.2);font-weight:700;text-transform:uppercase;font-size:10.5px;letter-spacing:.06em}
#lbx-app .tbn-hide{margin-left:auto;flex-shrink:0;display:inline-flex;align-items:center;gap:5px;height:32px!important;min-height:32px!important;padding:0 11px;border-radius:10px;background:rgba(255,255,255,.18);font-size:12.5px!important;font-weight:700;white-space:nowrap}
#lbx-app .tbn-hide.on{background:#fff;color:var(--c)}
/* tip */
#lbx-app .tip{display:flex;align-items:center;gap:10px;padding:9px 9px 9px 14px;margin:0 0 12px;border-radius:16px;background:var(--ac-soft);font-size:13px;animation:lbin .5s .2s both}
#lbx-app .tip span{flex:1}#lbx-app .tip b{color:var(--ac)}
#lbx-app .tip-x{height:34px!important;min-height:34px!important;padding:0 12px;border-radius:10px;background:var(--sf);font-size:13px!important;font-weight:700;color:var(--ac);white-space:nowrap}
/* ledger */
#lbx-app .ledger{border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden}
#lbx-app .row{position:relative;display:flex;gap:11px;padding:13px 12px 12px 10px;transition:background .2s,opacity .3s;-webkit-touch-callout:none;cursor:pointer;outline:none}
#lbx-app .row+.row::before{content:"";position:absolute;top:0;left:58px;right:0;height:1px;background:var(--hair)}
#lbx-app .row:active{background:var(--sf2)}
#lbx-app .row.lp{animation:lblp .28s}
#lbx-app .row.pop .svd{animation:lbbump .42s}
#lbx-app .stag>.row,#lbx-app .row.in{animation:lbin .42s cubic-bezier(.2,.8,.3,1) both;animation-delay:calc(var(--i,0) * 30ms)}
#lbx-app .vote{width:38px;flex-shrink:0;display:flex;flex-direction:column;align-items:center;gap:3px;padding-top:2px}
#lbx-app .vt{width:24px;height:20px;border-radius:7px;display:flex;align-items:center;justify-content:center;color:var(--ac);background:var(--ac-soft)}
#lbx-app .vote b{font-size:13.5px;font-weight:780;letter-spacing:-.02em}
#lbx-app .mc{flex:1;min-width:0}
#lbx-app .ttl{font:600 16.5px/1.28 var(--s);letter-spacing:-.008em;overflow-wrap:break-word}
#lbx-app .row.read .ttl{color:var(--mu);font-weight:500}
#lbx-app .row.read .vt{opacity:.5}
#lbx-app .meta{display:flex;flex-wrap:wrap;align-items:center;gap:3px 9px;margin-top:5px;font-size:12.5px;color:var(--mu);min-width:0}
#lbx-app .dom{font-weight:600;color:var(--tx);opacity:.72;max-width:170px!important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#lbx-app .dom.self{font-style:italic;font-weight:500}
#lbx-app .by{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:120px!important}
#lbx-app .auth{font-size:10px;font-weight:750;text-transform:uppercase;letter-spacing:.05em;padding:2px 5px;border-radius:5px;color:var(--ac);background:var(--ac-soft)}
#lbx-app .svd{color:var(--ac);display:inline-flex;margin-top:6px}
#lbx-app .svd svg{width:13px;height:13px}
#lbx-app .tags{display:flex;flex-wrap:wrap;gap:4px;margin-top:7px}
#lbx-app .tg{display:inline-flex;align-items:center;height:22px;padding:0 7px;border-radius:7px;font-size:11.5px;font-weight:650;color:var(--c);background:color-mix(in srgb,var(--c) 12%,transparent);white-space:nowrap;cursor:pointer;transition:transform .12s}
#lbx-app .tg:active{transform:scale(.92)}
#lbx-app .tg.media{background:transparent;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--c) 45%,transparent)}
#lbx-app .cmt{flex-shrink:0;align-self:flex-start;display:flex;flex-direction:column;align-items:center;gap:2px;min-width:34px;padding-top:3px;color:var(--mu);font-size:12px;font-weight:700}
#lbx-app .cmt.hot{color:var(--ac)}
#lbx-app .hidnote{display:flex;align-items:center;justify-content:center;gap:6px;width:100%;height:44px!important;margin-top:10px;font-size:12.5px!important;color:var(--mu);font-weight:600}
#lbx-app .sv-hint{font-size:12.5px;color:var(--mu);margin:12px 2px 10px}
#lbx-app .more{display:flex;align-items:center;justify-content:center;width:100%;height:50px!important;margin-top:12px;border-radius:16px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:14.5px!important;font-weight:700;color:var(--ac)}
#lbx-app .more:active{transform:scale(.97)}
#lbx-app .sentinel{height:1px}
#lbx-app .more-load{display:flex;align-items:center;justify-content:center;gap:10px;height:56px;font-size:13.5px;color:var(--mu)}
#lbx-app .more-err{text-align:center;padding:16px 8px;font-size:13.5px;color:var(--mu)}
#lbx-app .link{color:var(--ac);font-weight:700;font-size:13.5px!important;height:36px!important;padding:0 8px}
#lbx-app .end{text-align:center;color:var(--mu2);font:italic 12.5px/1 var(--s);padding:22px 0 6px}
#lbx-app .spin{width:16px;height:16px;border-radius:50%;border:2.2px solid var(--hair);border-top-color:var(--ac);animation:lbspin .7s linear infinite;display:inline-block}
/* states */
#lbx-app .state{display:flex;flex-direction:column;align-items:center;text-align:center;padding:48px 18px 30px;animation:lbin .4s both}
#lbx-app .st-ic{width:58px;height:58px;border-radius:20px;display:flex;align-items:center;justify-content:center;background:var(--sf2);color:var(--mu);margin-bottom:16px}
#lbx-app .st-ic.acc,#lbx-app .err .st-ic{background:var(--ac-soft);color:var(--ac)}
#lbx-app .st-t{font:700 20px/1.2 var(--s);letter-spacing:-.015em}
#lbx-app .st-d{font-size:14px;color:var(--mu);margin:6px 0 20px;max-width:290px!important;line-height:1.45}
#lbx-app .cta{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:48px!important;min-height:48px!important;padding:0 20px;border-radius:15px;background:var(--ac);color:var(--ac-ink);font-size:15.5px!important;font-weight:720;text-decoration:none;transition:transform .15s;white-space:nowrap}
#lbx-app .cta:active{transform:scale(.96)}
#lbx-app .cta.ghost{background:var(--sf2);color:var(--tx)}
#lbx-app .cta.sm{height:38px!important;min-height:38px!important;padding:0 16px;font-size:14px!important}
/* skeleton */
#lbx-app .sk{border-radius:7px;background:linear-gradient(90deg,var(--sk) 25%,var(--sk2) 50%,var(--sk) 75%);background-size:300% 100%;animation:lbsh 1.3s linear infinite}
#lbx-app .sk-pulse{border-radius:22px;padding:16px;margin:12px 0 12px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#lbx-app .sk-pulse .p1{width:42%;height:16px}#lbx-app .sk-pulse .p2{height:12px;margin:14px 0 16px;border-radius:5px}
#lbx-app .sk-row3{display:flex;gap:8px}#lbx-app .sk-pulse .p3{flex:1;height:56px;border-radius:14px}
#lbx-app .sk-row{display:flex;gap:12px;padding:14px 12px;border-top:1px solid var(--hair)}
#lbx-app .sk-row:first-child{border-top:0}
#lbx-app .sk-row .sv{width:30px;height:34px;border-radius:9px;flex-shrink:0}
#lbx-app .sk-c{flex:1}#lbx-app .sk-row .t1{height:15px;width:92%}#lbx-app .sk-row .t2{height:15px;width:64%;margin-top:7px}#lbx-app .sk-row .t3{height:18px;width:44%;margin-top:11px}
/* sheet */
#lbx-app .layer{position:absolute;inset:0;z-index:20;pointer-events:none}
#lbx-app .layer.on{pointer-events:auto}
#lbx-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#lbx-app .layer.on .scrim{opacity:1}
#lbx-app .sheet{position:absolute;left:0;right:0;bottom:0;top:46px;max-height:none!important;max-width:none!important;overflow:hidden!important;display:flex;flex-direction:column;background:var(--sheet);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .38s cubic-bezier(.2,.85,.25,1)}
#lbx-app.dark .sheet{border-top:1px solid var(--hair)}
#lbx-app .layer.on .sheet{transform:translateY(0)}
#lbx-app .sheet.drag{transition:none}
#lbx-app .sh-top{flex-shrink:0;padding:6px 10px 2px;touch-action:none}
#lbx-app .grab{width:38px;height:5px;border-radius:3px;background:var(--hair);margin:2px auto 4px}
#lbx-app .sh-bar{display:flex;align-items:center;gap:4px}
#lbx-app .sh-cap{flex:1;text-align:center;font-size:13px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#lbx-app [data-r=savebtn]{visibility:hidden}
#lbx-app.sh-story [data-r=savebtn]{visibility:visible}
#lbx-app .sh-scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:4px 20px max(28px,env(safe-area-inset-bottom))}
#lbx-app .sd-tags{display:flex;flex-wrap:wrap;gap:5px}
#lbx-app .sd-ttl{font:700 24px/1.2 var(--s);letter-spacing:-.02em;margin:10px 0 8px;overflow-wrap:break-word}
#lbx-app .sd-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;font-size:13.5px;color:var(--mu)}
#lbx-app .sd-meta b{color:var(--tx);font-weight:650}
#lbx-app .sd-sc{display:inline-flex;align-items:center;gap:4px;color:var(--ac);font-weight:780}
#lbx-app .sd-desc{margin-top:14px;padding:12px 14px;border-radius:16px;background:var(--sf2);font-size:15px}
#lbx-app .sd-acts{display:flex;gap:8px;margin:16px 0 4px}
#lbx-app .sd-acts .cta{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
#lbx-app .sd-acts .cta.ghost{flex:0 0 auto}
#lbx-app .ct{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#lbx-app .cm-h{display:flex;align-items:baseline;gap:8px;margin:22px 0 6px;padding-bottom:8px;border-bottom:1px solid var(--hair);font:700 18px/1 var(--s)}
#lbx-app .cm-h b{font:700 13px/1 var(--f);color:var(--ac)}
#lbx-app .cm{position:relative;margin-left:calc(var(--d) * 13px);padding:9px 0 6px 12px}
#lbx-app .cm::before{content:"";position:absolute;left:0;top:11px;bottom:4px;width:2.5px;border-radius:2px;background:var(--rc);opacity:.55}
#lbx-app .cm-hd{display:flex;align-items:center;gap:7px;width:100%;min-height:32px!important;height:auto!important;font-size:13px!important;color:var(--mu);white-space:nowrap}
#lbx-app .cm-hd b{color:var(--tx);font-weight:700;overflow:hidden;text-overflow:ellipsis}
#lbx-app .op{font-size:9.5px;font-weight:800;padding:2px 5px;border-radius:5px;background:var(--ac);color:var(--ac-ink);letter-spacing:.04em}
#lbx-app .cm-sc{display:inline-flex;align-items:center;gap:2px;font-weight:650}
#lbx-app .cm-sc svg{width:9px;height:9px;opacity:.7}
#lbx-app .cm-n{margin-left:auto;font-weight:750;color:var(--ac);background:var(--ac-soft);padding:2px 8px;border-radius:8px}
#lbx-app .cm.fold{opacity:.75}
#lbx-app .cm-b{font-size:15px;line-height:1.48}
#lbx-app .cm-gone{font-size:13.5px;font-style:italic;color:var(--mu2)}
#lbx-app .rich p{margin:0 0 .6em}#lbx-app .rich p:last-child{margin-bottom:0}
#lbx-app .rich{overflow-wrap:break-word}
#lbx-app .rich p,#lbx-app .rich li{overflow-wrap:break-word}
#lbx-app .rich code{font:13px/1.4 ui-monospace,"SF Mono",Menlo,monospace;background:var(--sf2);padding:1px 4px;border-radius:5px}
#lbx-app .rich pre{overflow-x:auto;padding:10px 12px;border-radius:12px;background:var(--sf2);margin:0 0 .6em}
#lbx-app .rich pre code{background:none;padding:0}
#lbx-app .rich blockquote{margin:0 0 .6em;padding:2px 0 2px 10px;border-left:3px solid var(--hair);color:var(--mu)}
#lbx-app .rich ul,#lbx-app .rich ol{margin:0 0 .6em;padding-left:20px}
#lbx-app .rich a{overflow-wrap:anywhere}
#lbx-app .cm-more{display:block;width:100%;height:46px!important;margin-top:12px;border-radius:14px;background:var(--sf2);font-size:14px!important;font-weight:700;color:var(--ac);text-align:center}
#lbx-app .cm-err b{color:var(--tx);font:700 17px/1.2 var(--s)}#lbx-app .cm-err span{margin-top:-6px;max-width:300px!important}
#lbx-app .cm-err,#lbx-app .cm-empty{display:flex;flex-direction:column;align-items:center;gap:12px;padding:26px 8px;text-align:center;color:var(--mu);font-size:14px}
#lbx-app .sk-cm{padding:12px 0 6px 12px}#lbx-app .sk-cm .c1{width:36%;height:11px}#lbx-app .sk-cm .c2{width:94%;height:13px;margin-top:10px}#lbx-app .sk-cm .c3{width:70%;height:13px;margin-top:6px}
/* tag browser */
#lbx-app .seg{display:flex;padding:3px;border-radius:13px;background:var(--sf2);margin-top:4px}
#lbx-app .sg{flex:1;height:38px!important;min-height:38px!important;border-radius:10px;font-size:14px!important;font-weight:650;color:var(--mu);text-align:center;white-space:nowrap;transition:background .2s,color .2s}
#lbx-app .sg.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.08)}
#lbx-app.dark .sg.on{background:color-mix(in srgb,var(--tx) 14%,transparent)}
#lbx-app .tgs-hint{font-size:13px;color:var(--mu);margin:10px 2px 4px}
#lbx-app .tgc{margin-top:16px}
#lbx-app .tgc-h{display:flex;align-items:center;gap:7px;font-size:11.5px;font-weight:750;text-transform:uppercase;letter-spacing:.07em;color:var(--mu);margin-bottom:8px}
#lbx-app .tgc-h i{width:8px;height:8px;border-radius:3px}
#lbx-app .tgc-h span{color:var(--mu2)}
#lbx-app .tgc-l{display:flex;flex-wrap:wrap;gap:6px}
#lbx-app .tb2{height:36px!important;min-height:36px!important;padding:0 12px;border-radius:11px;font-size:14px!important;font-weight:620;white-space:nowrap;color:var(--c);background:color-mix(in srgb,var(--c) 11%,transparent);transition:transform .12s,opacity .2s}
#lbx-app .tb2:active{transform:scale(.93)}
#lbx-app .tb2.cur{background:var(--cd,var(--c));color:#fff}
#lbx-app .tb2.off{display:inline-flex;align-items:center;gap:5px;background:transparent;box-shadow:inset 0 0 0 1.5px var(--hair);color:var(--mu2)}#lbx-app .tb2.off svg{width:14px;height:14px}
#lbx-app .tg-sk{display:flex;flex-wrap:wrap;gap:6px;padding-top:12px}#lbx-app .tg-sk .sk{height:36px;border-radius:11px}
/* toast */
#lbx-app .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:40;display:flex;align-items:center;gap:10px;min-height:48px;padding:6px 6px 6px 16px;border-radius:16px;background:${'color-mix(in srgb,var(--tx) 92%,var(--bg))'};color:var(--bg);font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transform:translateY(140%);opacity:0;transition:transform .32s cubic-bezier(.2,.9,.3,1.2),opacity .25s;pointer-events:none}
#lbx-app .toast.on{transform:none;opacity:1;pointer-events:auto}
#lbx-app .toast span{flex:1}
#lbx-app .tb{height:36px!important;min-height:36px!important;padding:0 14px;border-radius:11px;font-size:14px!important;font-weight:750;color:var(--bg);background:color-mix(in srgb,var(--bg) 18%,transparent)}
#lbx-app .still,#lbx-app .still .bar span{animation:none!important}
@keyframes lbspin{to{transform:rotate(360deg)}}
@keyframes lbsh{0%{background-position:100% 0}100%{background-position:-200% 0}}
@keyframes lbin{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes lbgrow{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@keyframes lbbump{0%,100%{transform:scale(1)}45%{transform:scale(1.35)}}
@keyframes lblp{0%{transform:scale(1)}40%{transform:scale(.97)}100%{transform:scale(1)}}
@media (prefers-reduced-motion:reduce){#lbx-app *,#lbx-app *::before,#lbx-app *::after{animation-duration:.01ms!important;animation-delay:0ms!important;transition-duration:.01ms!important}}
`
  }
}
