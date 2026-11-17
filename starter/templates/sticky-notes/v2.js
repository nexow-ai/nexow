// nexow:mobile-ready
// Sticky Notes — a wall of colourful notes you edit in place and rearrange by hand.
//
// STORAGE (ctx.store, merge-friendly: one key per note)
//   note:<id> -> { id, text, color, order, pinned, sample, createdAt, updatedAt }
//     `order` is a fractional number: moving a note writes ONLY that note (midpoint of its
//     new neighbours), so two devices reordering different notes never conflict. Pinned
//     notes always sit first. `sample` marks the example notes seeded on first launch; they
//     lose the flag as soon as you edit them, and "Clear examples" deletes the rest.
// ctx.state (UI prefs only): { filter, cols, hand, seeded }
//
// INTERACTIONS
//   tap a note            -> it widens in place into an editor (text, colour, list, pin, move, delete)
//   tap a [ ] line        -> toggles that checklist item without opening the editor
//   long-press + drag     -> pick the note up, the wall makes room; drop on the bin to delete
//   + button              -> a new note at the top, already in edit mode

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('sn')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  let dead = false
  ctx.onCleanup(() => { dead = true; flushAll(); cleanups.forEach((f) => { try { f() } catch {} }) })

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
  const COLORS = [
    { id: 'yellow', name: 'Yellow', l: '#ffe36e', d: '#e3c95a' },
    { id: 'pink', name: 'Pink', l: '#ffb5cc', d: '#e597b0' },
    { id: 'blue', name: 'Blue', l: '#a9d9ff', d: '#8bbde4' },
    { id: 'green', name: 'Green', l: '#bdeea2', d: '#9fd186' },
    { id: 'orange', name: 'Orange', l: '#ffc68a', d: '#e5a96c' },
    { id: 'lilac', name: 'Lilac', l: '#d8c6ff', d: '#b9a6e6' }
  ]
  const COLOR = Object.fromEntries(COLORS.map((c) => [c.id, c]))
  const colorOf = (id) => COLOR[id] || COLORS[0]

  function applyVars() {
    const dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const ac = dark ? '#f472b6' : '#db2777'
    const wall = dark ? mix(bg0, '#2a2026', 0.55) : mix(bg0, '#efe9df', 0.9)
    const v = {
      '--wall': wall,
      '--dot': dark ? mix(wall, '#ffffff', 0.09) : mix(wall, '#7a6450', 0.16),
      '--sf': dark ? mix(wall, '#ffffff', 0.07) : '#ffffff',
      '--sf2': dark ? mix(wall, '#ffffff', 0.12) : mix(wall, '#ffffff', 0.55),
      '--tx': tx,
      '--mu': mix(tx, wall, 0.45),
      '--hair': dark ? mix(wall, tx, 0.14) : mix(wall, tx, 0.1),
      '--ac': ac,
      '--ac-ink': dark ? '#2a0617' : '#ffffff', // dark pink is too light for white text
      '--ac-soft': dark ? mix(wall, ac, 0.22) : mix('#ffffff', ac, 0.12),
      '--ns': dark ? '0 1px 1px rgba(0,0,0,.4), 0 8px 18px -6px rgba(0,0,0,.55)' : '0 1px 1px rgba(80,55,30,.10), 0 10px 18px -8px rgba(80,55,30,.32)',
      '--card': dark ? `1px solid ${mix(wall, tx, 0.12)}` : '1px solid transparent',
      '--cshadow': dark ? 'none' : '0 1px 2px rgba(60,40,20,.05), 0 6px 18px rgba(60,40,20,.08)',
      '--scrim': dark ? 'rgba(0,0,0,.55)' : 'rgba(40,25,15,.3)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = wall
    // Note colours: soft pastels in light; a touch deeper in dark so they don't glare.
    for (const col of COLORS) {
      const base = dark ? col.d : col.l
      app.style.setProperty(`--n-${col.id}`, base)
      app.style.setProperty(`--n-${col.id}-ink`, mix(base, '#1c1206', 0.8))
      app.style.setProperty(`--n-${col.id}-band`, mix(base, '#000000', 0.05))
    }
  }

  // ───────────────────────── helpers ─────────────────────────
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const nf = new Intl.NumberFormat('en-US')
  const rtf = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' })
  const dfmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const ago = (t) => {
    const s = (Date.now() - t) / 1000
    if (!t || s < 45) return 'just now'
    if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute')
    if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour')
    if (s < 7 * 86400) return rtf.format(-Math.round(s / 86400), 'day')
    return 'on ' + dfmt.format(new Date(t))
  }
  const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return h >>> 0 }
  const tiltOf = (id) => ((hash(id) % 1000) / 1000 - 0.5) * 4.2 // -2.1° .. 2.1°
  const CHECK_RE = /^\s*\[( |x|X)\]\s?(.*)$/
  const plural = (n, w) => `${nf.format(n)} ${w}${n === 1 ? '' : 's'}`
  const buzz = (ms) => { try { navigator.vibrate && navigator.vibrate(ms) } catch {} }

  const IC = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    list: '<path d="M9 7h11M9 12h11M9 17h11"/><path d="M4 6.5l1 1 1.8-2M4 11.5l1 1 1.8-2M4 16.5l1 1 1.8-2"/>',
    pin: '<path d="M14.5 3.5l6 6-2.5 1-3.5 3.5.5 4-1.5 1.5-4-4-4.5 4.5M9 11l-4-4 1.5-1.5 4 .5L14 2.5"/>',
    up: '<path d="M15 18l-6-6 6-6"/>',
    down: '<path d="M9 18l6-6-6-6"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/><path d="M10 11v5M14 11v5"/>'
  }
  const icon = (k, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${IC[k]}</svg>`
  const PIN_HEAD = '<svg class="pinhead" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="10" r="7" fill="var(--ac)"/><circle cx="9.5" cy="7.5" r="2.2" fill="#fff" opacity=".55"/><path d="M12 17v5" stroke="rgba(0,0,0,.35)" stroke-width="1.6" stroke-linecap="round"/></svg>'

  // ───────────────────────── model ─────────────────────────
  let notes = new Map()       // id -> note
  let loaded = false
  let filter = typeof ctx.state?.filter === 'string' ? ctx.state.filter : 'all'
  let cols = ctx.state?.cols === 3 ? 3 : 2
  let hand = ctx.state?.hand !== false
  let query = ''
  let searchOpen = false
  let editing = null          // id of the note being edited
  let compact = false

  const sorted = () => [...notes.values()].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || a.order - b.order || String(a.id).localeCompare(String(b.id)))
  const matches = (n) => (filter === 'all' || n.color === filter) && (!query || n.text.toLowerCase().includes(query.toLowerCase()))
  const visible = () => sorted().filter((n) => matches(n) || n.id === editing)
  const valid = (v) => v && typeof v === 'object' && typeof v.id === 'string' && typeof v.text === 'string'

  const SAMPLES = [
    { text: 'Call Mom on Sunday', color: 'yellow', pinned: true },
    { text: 'Groceries\n[x] Oat milk\n[ ] Lemons\n[ ] Fresh basil\n[x] Sourdough', color: 'pink' },
    { text: 'Long-press a note to move it around. Tap to edit.', color: 'lilac' },
    { text: 'Weekend idea: train to the coast, check times Friday', color: 'blue' },
    { text: 'Dentist\nThu 3:30 PM', color: 'orange' },
    { text: 'Water before coffee', color: 'green' },
    { text: 'Book club\nFinish chapter 7 + bring snacks', color: 'yellow' }
  ]

  // ───────────────────────── storage ─────────────────────────
  const pending = new Map()   // id -> timer for debounced text writes
  function put(n) {
    return Promise.resolve().then(() => ctx.store.put('note:' + n.id, { ...n })).catch(() => toast("Couldn't save. Check your connection."))
  }
  function putSoon(n) {
    clearTimeout(pending.get(n.id))
    // Journal this edit now; the host handles network coalescing.
    if (notes.has(n.id)) put(notes.get(n.id))
  }
  function flush(id) {
    if (!pending.has(id)) return
    clearTimeout(pending.get(id)); pending.delete(id)
    if (notes.has(id)) put(notes.get(id))
  }
  function flushAll() { for (const id of [...pending.keys()]) flush(id) }
  function remove(id) {
    clearTimeout(pending.get(id)); pending.delete(id)
    return Promise.resolve().then(() => ctx.store.delete('note:' + id)).catch(() => toast("Couldn't delete. Check your connection."))
  }

  async function load() {
    loaded = false
    app.classList.add('loading')
    showSkeleton()
    try {
      const rows = await ctx.store.list()
      if (dead) return
      notes = new Map()
      for (const r of rows || []) {
        if (!String(r?.key).startsWith('note:') || !valid(r.value)) continue
        const v = r.value
        notes.set(v.id, {
          ...v, schemaVersion: v.schemaVersion ?? 1,
          id: v.id, text: v.text, color: COLOR[v.color] ? v.color : 'yellow', order: Number.isFinite(v.order) ? v.order : 0,
          pinned: !!v.pinned, sample: !!v.sample, createdAt: v.createdAt || r.updatedAt || Date.now(), updatedAt: v.updatedAt || r.updatedAt || Date.now()
        })
      }
      if (!notes.size && !ctx.state?.seeded) seed(false)
      loaded = true
      app.classList.remove('loading')
      buildWall()
    } catch (e) {
      if (dead) return
      showError(e)
    }
  }
  function seed(announce) {
    const t = Date.now()
    SAMPLES.forEach((s, i) => {
      const n = { id: 'ex' + i + uid(), text: s.text, color: s.color, order: i, pinned: !!s.pinned, sample: true, createdAt: t - (SAMPLES.length - i) * 3.6e6, updatedAt: t - (SAMPLES.length - i) * 3.6e6 }
      notes.set(n.id, n); put(n)
    })
    ctx.setState({ seeded: true })
    if (announce) toast('Examples are back')
  }

  // ───────────────────────── DOM ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'sn-app'
  root.appendChild(app)
  const style = document.createElement('style')
  style.textContent = CSS()
  root.appendChild(style)
  applyVars()

  app.innerHTML = `
<header class="top">
  <div class="ttl"><h1>Sticky Notes</h1><div class="sub" aria-live="polite">&nbsp;</div></div>
  <button class="ib" data-act="search" aria-label="Search notes">${icon('search')}</button>
  <button class="ib" data-act="menu" aria-label="Wall settings">${icon('sliders')}</button>
</header>
<div class="srch" hidden><span class="sico">${icon('search')}</span><input type="search" inputmode="search" enterkeyhint="search" placeholder="Search notes" aria-label="Search notes" autocomplete="off"><button class="ib sm" data-act="clear-search" aria-label="Close search">${icon('close')}</button></div>
<nav class="chips" aria-label="Filter by colour"></nav>
<main class="scroll"><div class="inner"></div></main>
<button class="fab" data-act="new" aria-label="New note"><span class="fab-b"></span><span class="fab-f">${icon('plus')}</span></button>
<div class="bin" aria-hidden="true">${icon('trash')}<span>Drop to delete</span></div>
<div class="toast" role="status" aria-live="polite"><span class="tmsg"></span><button class="tbtn" hidden>Undo</button></div>
<div class="layer" hidden><div class="scrim" data-act="close-sheet"></div><section class="sheet" aria-label="Wall settings"><div class="grab"></div><div class="sheet-in"></div></section></div>`

  const $ = (s) => app.querySelector(s)
  const scroller = $('.scroll'), inner = $('.inner'), sub = $('.sub'), chipsEl = $('.chips')
  const srch = $('.srch'), srchInput = srch.querySelector('input'), fab = $('.fab'), bin = $('.bin')
  const toastEl = $('.toast'), toastMsg = $('.tmsg'), toastBtn = $('.tbtn')
  const layer = $('.layer'), sheet = $('.sheet'), sheetIn = $('.sheet-in')
  let wall = null
  const els = new Map()       // id -> note element

  function showSkeleton() {
    wall = null; els.clear()
    inner.innerHTML = `<div class="wall sk" style="--cols:${cols}">${Array.from({ length: cols * 3 }, (_, i) => `<div class="skn" style="--d:${i * 70}ms"></div>`).join('')}</div>`
    sub.textContent = 'Loading your wall…'
    chipsEl.innerHTML = ''
  }
  function showError(e) {
    wall = null; els.clear()
    sub.textContent = 'Not loaded'
    chipsEl.innerHTML = ''
    inner.innerHTML = `<div class="state"><div class="art err">${stackArt()}</div><h2>Couldn't open your wall</h2><p>${esc(e?.message ? 'The notes didn\'t load (' + e.message + ').' : 'The notes didn\'t load.')} Nothing was lost.</p><button class="btn pri" data-act="retry">Retry</button></div>`
  }
  function stackArt() {
    return `<svg viewBox="0 0 120 96" aria-hidden="true"><g transform="rotate(-8 50 50)"><rect x="18" y="18" width="56" height="56" rx="4" fill="var(--n-blue)"/></g><g transform="rotate(5 70 46)"><rect x="44" y="12" width="56" height="56" rx="4" fill="var(--n-pink)"/></g><g transform="rotate(-2 60 56)"><rect x="30" y="30" width="58" height="58" rx="4" fill="var(--n-yellow)"/><rect x="30" y="30" width="58" height="10" rx="2" fill="var(--n-yellow-band)"/><path d="M40 54h36M40 64h28M40 74h18" stroke="var(--n-yellow-ink)" stroke-width="3" stroke-linecap="round" opacity=".55"/></g></svg>`
  }

  // ───────────────────────── wall ─────────────────────────
  function buildWall() {
    if (!loaded) return
    renderChips()
    renderSub()
    const list = visible()
    const samples = [...notes.values()].filter((n) => n.sample).length
    if (!notes.size) {
      wall = null; els.clear()
      inner.innerHTML = `<div class="state"><div class="art">${stackArt()}</div><h2>A clean wall</h2><p>Jot down anything: ideas, lists, reminders. Tap + to stick your first note.</p><button class="btn pri" data-act="new">New note</button><button class="btn ghost" data-act="examples">Show me examples</button></div>`
      return
    }
    if (!wall) {
      inner.innerHTML = `<div class="banner" hidden></div><div class="wall" role="list"></div><p class="none" hidden></p><div class="foot"></div>`
      wall = inner.querySelector('.wall')
      els.clear()
    }
    wall.style.setProperty('--cols', compact ? 3 : cols)
    const banner = inner.querySelector('.banner')
    banner.hidden = !samples || compact
    if (samples) banner.innerHTML = `<span class="tag">Examples</span><span class="bt">${plural(samples, 'example note')}. Edit one to keep it.</span><button class="lnk" data-act="clear-examples">Clear</button>`
    const none = inner.querySelector('.none')
    none.hidden = list.length > 0
    if (!list.length) none.textContent = query ? `No note mentions “${query}”.` : `No ${colorOf(filter).name.toLowerCase()} notes yet.`
    inner.querySelector('.foot').textContent = list.length > 1 && !compact ? 'Long-press a note to move it' : ''
    // keyed reconcile
    const keep = new Set(list.map((n) => n.id))
    for (const [id, el] of els) if (!keep.has(id)) { el.remove(); els.delete(id) }
    list.forEach((n, i) => {
      let el = els.get(n.id)
      if (!el) { el = document.createElement('div'); el.className = 'note'; el.dataset.id = n.id; el.setAttribute('role', 'listitem'); els.set(n.id, el); if (!reduced) el.classList.add('pop'); el.style.setProperty('--i', String(Math.min(i, 12))) }
      paintNote(el, n)
      if (wall.children[i] !== el) wall.insertBefore(el, wall.children[i] || null)
    })
  }
  const fontSize = (n) => {
    const len = n.text.length + n.text.split('\n').length * 12
    const base = len <= 22 ? 23 : len <= 44 ? 20 : len <= 80 ? 17.5 : len <= 130 ? 16 : 15
    return (compact || cols === 3) ? base * 0.78 : base
  }
  function bodyHtml(n) {
    const lines = n.text.split('\n')
    let out = '', done = 0, total = 0
    lines.forEach((ln, i) => {
      const m = CHECK_RE.exec(ln)
      if (m) {
        total++; const on = m[1] !== ' '; if (on) done++
        out += `<div class="li${on ? ' on' : ''}" data-line="${i}" role="checkbox" aria-checked="${on}" aria-label="${esc(m[2] || 'Item')}"><span class="ck"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="4.5"/>${on ? '<path d="M7.5 12.5l3 3 6-6.5"/>' : ''}</svg></span><span class="lt">${esc(m[2]) || '&nbsp;'}</span></div>`
      } else if (i === 0 && lines.length > 1) out += `<div class="h">${esc(ln) || '&nbsp;'}</div>`
      else out += `<div class="p">${esc(ln) || '&nbsp;'}</div>`
    })
    return { out, done, total }
  }
  function paintNote(el, n) {
    const isEd = n.id === editing
    el.style.setProperty('--nc', `var(--n-${n.color})`)
    el.style.setProperty('--ink', `var(--n-${n.color}-ink)`)
    el.style.setProperty('--band', `var(--n-${n.color}-band)`)
    el.style.setProperty('--tilt', (isEd ? 0 : tiltOf(n.id)).toFixed(2) + 'deg')
    el.style.setProperty('--fs', fontSize(n).toFixed(1) + 'px')
    el.classList.toggle('pinned', !!n.pinned)
    const sig = [isEd, n.text, n.color, n.pinned, n.sample, compact, cols, hand].join('|')
    if (el._sig === sig) return
    const wasEd = el.classList.contains('editing')
    el._sig = sig
    el.classList.toggle('editing', isEd)
    if (isEd) {
      if (wasEd && el.querySelector('textarea')) { updateEditorChrome(el, n); return }
      el.removeAttribute('tabindex'); el.removeAttribute('aria-label')
      el.innerHTML = `${n.pinned ? PIN_HEAD : ''}<textarea class="ta" rows="3" aria-label="Note text" placeholder="Write something…" enterkeyhint="enter" autocapitalize="sentences">${esc(n.text)}</textarea>
<div class="tools"><div class="sw" role="radiogroup" aria-label="Note colour">${COLORS.map((c) => `<button class="swb" data-color="${c.id}" role="radio" aria-label="${c.name}" style="--c:var(--n-${c.id})"></button>`).join('')}</div>
<div class="tb"><button class="tbt" data-act="list" aria-label="Checklist item">${icon('list')}</button><button class="tbt" data-act="pin" aria-label="Pin to top">${icon('pin')}</button><button class="tbt" data-act="earlier" aria-label="Move earlier">${icon('up')}</button><button class="tbt" data-act="later" aria-label="Move later">${icon('down')}</button><button class="tbt" data-act="delete" aria-label="Delete note">${icon('trash')}</button><span class="sp"></span><button class="done" data-act="done">${icon('check')}<span>Done</span></button></div>
<div class="meta"></div></div>`
      const ta = el.querySelector('textarea')
      ta.addEventListener('input', () => {
        const cur = notes.get(n.id); if (!cur) return
        cur.text = ta.value; cur.updatedAt = Date.now(); cur.sample = false
        el.style.setProperty('--fs', fontSize(cur).toFixed(1) + 'px')
        el._sig = [true, cur.text, cur.color, cur.pinned, cur.sample, compact, cols, hand].join('|')
        grow(ta); putSoon(cur); renderSub(); updateBanner()
        const meta = el.querySelector('.meta'); if (meta) meta.textContent = `${colorOf(cur.color).name} · edited just now`
      })
      ta.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeEditor() } })
      updateEditorChrome(el, n)
      requestAnimationFrame(() => grow(ta))
      grow(ta)
    } else {
      const { out, done, total } = bodyHtml(n)
      el.tabIndex = 0
      el.setAttribute('aria-label', `${colorOf(n.color).name} note${n.pinned ? ', pinned' : ''}: ${n.text.replace(/\n/g, ', ').slice(0, 120) || 'empty'}. Tap to edit.`)
      el.innerHTML = `${n.pinned ? PIN_HEAD : ''}<div class="body">${out}</div><div class="nf">${n.sample ? '<span class="ex">Example</span>' : ''}${total ? `<span class="prog${done === total ? ' full' : ''}">${done}/${total}</span>` : ''}</div>`
      requestAnimationFrame(() => fade(el))
    }
  }
  function updateEditorChrome(el, n) {
    el.querySelectorAll('.swb').forEach((b) => { const on = b.dataset.color === n.color; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)) })
    const pinB = el.querySelector('[data-act=pin]'); if (pinB) { pinB.classList.toggle('on', !!n.pinned); pinB.setAttribute('aria-pressed', String(!!n.pinned)); pinB.setAttribute('aria-label', n.pinned ? 'Unpin' : 'Pin to top') }
    const hasPin = !!el.querySelector('.pinhead')
    if (n.pinned && !hasPin) el.insertAdjacentHTML('afterbegin', PIN_HEAD)
    if (!n.pinned && hasPin) el.querySelector('.pinhead').remove()
    const list = visible(), i = list.findIndex((x) => x.id === n.id)
    const grp = list.filter((x) => !!x.pinned === !!n.pinned)
    const gi = grp.findIndex((x) => x.id === n.id)
    el.querySelector('[data-act=earlier]').disabled = gi <= 0 || i < 0
    el.querySelector('[data-act=later]').disabled = gi < 0 || gi >= grp.length - 1
    el.querySelector('.meta').textContent = `${colorOf(n.color).name} · edited ${ago(n.updatedAt)}`
  }
  const grow = (ta) => { ta.style.height = 'auto'; ta.style.height = Math.max(compact ? 70 : 120, ta.scrollHeight) + 'px' }
  const fade = (el) => { const b = el.querySelector('.body'); if (b) b.classList.toggle('clip', b.scrollHeight > b.clientHeight + 2) }
  function updateBanner() {
    const samples = [...notes.values()].filter((n) => n.sample).length
    const banner = inner.querySelector('.banner'); if (!banner) return
    if (!samples) banner.hidden = true
    else banner.querySelector('.bt').textContent = `${plural(samples, 'example note')}. Edit one to keep it.`
  }
  function renderSub() {
    const all = [...notes.values()]
    const pins = all.filter((n) => n.pinned).length
    sub.textContent = !all.length ? 'Nothing on the wall yet' : `${plural(all.length, 'note')}${pins ? ` · ${nf.format(pins)} pinned` : ''}`
  }
  function renderChips() {
    const counts = {}
    for (const n of notes.values()) counts[n.color] = (counts[n.color] || 0) + 1
    if (filter !== 'all' && !counts[filter]) filter = 'all'
    const used = COLORS.filter((c) => counts[c.id])
    chipsEl.hidden = compact || used.length < 2
    chipsEl.innerHTML = `<button class="chip${filter === 'all' ? ' on' : ''}" data-filter="all" aria-pressed="${filter === 'all'}">All <b>${nf.format(notes.size)}</b></button>` +
      used.map((c) => `<button class="chip${filter === c.id ? ' on' : ''}" data-filter="${c.id}" aria-pressed="${filter === c.id}" aria-label="${c.name}, ${counts[c.id]}"><i style="background:var(--n-${c.id})"></i><b>${nf.format(counts[c.id])}</b></button>`).join('')
  }

  // FLIP: animate notes from where they were to where the layout put them.
  function flip(mutate, skip) {
    if (reduced || !wall) { mutate(); return }
    const before = new Map()
    for (const [id, el] of els) if (el !== skip) before.set(id, el.getBoundingClientRect())
    mutate()
    for (const [id, el] of els) {
      if (el === skip) continue
      const a = before.get(id); if (!a || !el.isConnected) continue
      const b = el.getBoundingClientRect()
      const dx = a.left - b.left, dy = a.top - b.top
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue
      el.style.transition = 'none'
      el.style.translate = `${dx}px ${dy}px`
      el.getBoundingClientRect()
      el.style.transition = ''
      el.style.translate = ''
    }
  }

  // ───────────────────────── actions ─────────────────────────
  function openEditor(id, focusEnd = true) {
    if (editing === id) return
    if (editing) commitEditor()
    flip(() => { editing = id; buildWall() })
    fab.classList.add('hide')
    const el = els.get(id)
    const ta = el && el.querySelector('textarea')
    if (ta) {
      try { ta.focus({ preventScroll: true }) } catch { ta.focus() }
      if (focusEnd) { const L = ta.value.length; try { ta.setSelectionRange(L, L) } catch {} }
      setTimeout(() => { if (el.isConnected) el.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' }) }, 260)
    }
  }
  function commitEditor() {
    const id = editing; if (!id) return
    const n = notes.get(id)
    if (n && !n.text.trim()) {
      notes.delete(id); remove(id)
      const el = els.get(id); if (el) { el.remove(); els.delete(id) }
    } else flush(id)
  }
  function closeEditor() {
    if (!editing) return
    const ta = els.get(editing)?.querySelector('textarea')
    commitEditor()
    flip(() => { editing = null; buildWall() })
    if (ta && document.activeElement === ta) ta.blur()
    fab.classList.remove('hide')
  }
  function newNote() {
    if (editing) commitEditor()
    const list = sorted()
    const firstFree = list.find((n) => !n.pinned)
    const order = firstFree ? firstFree.order - 1 : (list.length ? list[list.length - 1].order + 1 : 0)
    const last = list.filter((n) => !n.pinned)[0]
    const pal = COLORS.map((c) => c.id)
    const color = filter !== 'all' ? filter : pal[(pal.indexOf(last?.color) + 1 + pal.length) % pal.length] || 'yellow'
    if (query) { query = ''; srchInput.value = '' }
    const n = { id: uid(), text: '', color, order, pinned: false, sample: false, createdAt: Date.now(), updatedAt: Date.now() }
    notes.set(n.id, n)
    editing = null
    if (!wall) buildWall()
    scroller.scrollTo({ top: 0, behavior: 'auto' })
    openEditor(n.id)
  }
  function setColor(id, color) {
    const n = notes.get(id); if (!n || !COLOR[color]) return
    n.color = color; n.updatedAt = Date.now(); n.sample = false
    put(n); buildWall(); updateBanner()
  }
  function togglePin(id) {
    const n = notes.get(id); if (!n) return
    flip(() => {
      n.pinned = !n.pinned; n.updatedAt = Date.now()
      const grp = sorted().filter((x) => x.id !== id && !!x.pinned === n.pinned)
      n.order = n.pinned ? (grp.length ? grp[grp.length - 1].order + 1 : 0) : (grp.length ? grp[0].order - 1 : 0)
      put(n); buildWall()
    })
    toast(n.pinned ? 'Pinned to the top' : 'Unpinned')
  }
  // Move `id` so it lands at position `to` of the visible list (clamped to its pinned group).
  function moveTo(id, to) {
    const list = visible().filter((n) => n.id !== id)
    const n = notes.get(id); if (!n) return false
    const lo = n.pinned ? 0 : list.filter((x) => x.pinned).length
    const hi = n.pinned ? list.filter((x) => x.pinned).length : list.length
    to = clamp(to, lo, hi)
    const prev = to > lo ? list[to - 1] : null, next = to < hi ? list[to] : null
    let order
    if (prev && next) order = (prev.order + next.order) / 2
    else if (prev) order = prev.order + 1
    else if (next) order = next.order - 1
    else order = 0
    if (prev && next && !(order > prev.order && order < next.order)) {
      // orders collided: renumber this group (rare), then retry
      const grp = sorted().filter((x) => x.id !== id && !!x.pinned === !!n.pinned)
      grp.forEach((x, k) => { x.order = k * 10; put(x) })
      return moveTo(id, to)
    }
    if (order === n.order) return false
    n.order = order; n.updatedAt = Date.now(); put(n)
    return true
  }
  function stepMove(id, dir) {
    const list = visible(), i = list.findIndex((n) => n.id === id)
    if (i < 0) return
    flip(() => { if (moveTo(id, i + dir)) buildWall() })
    const el = els.get(id); if (el) updateEditorChrome(el, notes.get(id))
    setTimeout(() => { const e = els.get(id); if (e?.isConnected) e.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' }) }, 30)
  }
  let lastDeleted = null
  function deleteNote(id, fromDrag) {
    const n = notes.get(id); if (!n) return
    if (editing === id) { editing = null; fab.classList.remove('hide') }
    const el = els.get(id)
    lastDeleted = { ...n }
    notes.delete(id); remove(id)
    const finish = () => { if (el) { el.remove(); els.delete(id) } flip(() => buildWall()); if (!notes.size) buildWall() }
    if (el && !reduced && !fromDrag) {
      el.classList.add('peel')
      setTimeout(finish, 320)
    } else finish()
    buzz(12)
    toast('Note deleted', 'Undo', () => {
      if (!lastDeleted) return
      const back = { ...lastDeleted, updatedAt: Date.now() }
      lastDeleted = null
      notes.set(back.id, back); put(back)
      if (!wall) buildWall(); else flip(() => buildWall())
    })
  }
  function toggleLine(id, line) {
    const n = notes.get(id); if (!n) return
    const lines = n.text.split('\n')
    const m = CHECK_RE.exec(lines[line] || ''); if (!m) return
    const on = m[1] === ' '
    lines[line] = (on ? '[x] ' : '[ ] ') + m[2]
    const before = bodyHtml(n)
    n.text = lines.join('\n'); n.updatedAt = Date.now(); n.sample = false
    put(n); buildWall(); updateBanner()
    const after = bodyHtml(n)
    const el = els.get(id)
    const ck = el?.querySelector(`.li[data-line="${line}"] .ck`)
    if (ck && on && !reduced) { ck.classList.add('bounce') }
    if (el && after.total && after.done === after.total && before.done !== before.total) { celebrate(el); buzz([10, 40, 14]) }
  }
  function insertCheck(ta) {
    const v = ta.value, p = ta.selectionStart ?? v.length
    const ls = v.lastIndexOf('\n', p - 1) + 1
    const le = v.indexOf('\n', p); const lineEnd = le < 0 ? v.length : le
    const line = v.slice(ls, lineEnd)
    let nv, caret
    if (CHECK_RE.test(line)) { const stripped = line.replace(/^\s*\[( |x|X)\]\s?/, ''); nv = v.slice(0, ls) + stripped + v.slice(lineEnd); caret = ls + stripped.length }
    else if (!line.trim()) { nv = v.slice(0, ls) + '[ ] ' + v.slice(lineEnd); caret = ls + 4 }
    else { nv = v.slice(0, lineEnd) + '\n[ ] ' + v.slice(lineEnd); caret = lineEnd + 5 }
    ta.value = nv
    try { ta.focus({ preventScroll: true }); ta.setSelectionRange(caret, caret) } catch {}
    ta.dispatchEvent(new Event('input'))
  }
  // A little stamp + confetti-like dots made of DOM (stops by itself).
  function celebrate(el) {
    if (reduced) return
    const s = document.createElement('div'); s.className = 'stamp'; s.textContent = 'Done!'
    el.appendChild(s)
    const burst = document.createElement('div'); burst.className = 'burst'
    const hues = ['#db2777', '#f59e0b', '#22c55e', '#3b82f6', '#a855f7']
    burst.innerHTML = Array.from({ length: 14 }, (_, k) => { const a = (k / 14) * Math.PI * 2, r = 46 + (k % 3) * 14; return `<i style="--x:${(Math.cos(a) * r).toFixed(1)}px;--y:${(Math.sin(a) * r).toFixed(1)}px;background:${hues[k % hues.length]}"></i>` }).join('')
    el.appendChild(burst)
    setTimeout(() => { s.remove(); burst.remove() }, 1400)
  }

  // ───────────────────────── toast ─────────────────────────
  let toastTimer = 0, toastAct = null
  function toast(msg, btn, act) {
    toastMsg.textContent = msg
    toastBtn.hidden = !btn; if (btn) toastBtn.textContent = btn
    toastAct = act || null
    toastEl.classList.add('show')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { toastEl.classList.remove('show'); toastAct = null }, btn ? 5000 : 2200)
  }
  toastBtn.addEventListener('click', () => { const a = toastAct; toastAct = null; toastEl.classList.remove('show'); clearTimeout(toastTimer); a && a() })

  // ───────────────────────── sheet ─────────────────────────
  function openSheet() {
    const samples = [...notes.values()].filter((n) => n.sample).length
    sheetIn.innerHTML = `<h3>Your wall</h3>
<div class="row"><span>Note size</span><div class="seg" role="radiogroup" aria-label="Note size"><button data-cols="2" role="radio" aria-checked="${cols === 2}" class="${cols === 2 ? 'on' : ''}">Large</button><button data-cols="3" role="radio" aria-checked="${cols === 3}" class="${cols === 3 ? 'on' : ''}">Small</button></div></div>
<div class="row"><span>Writing</span><div class="seg" role="radiogroup" aria-label="Writing style"><button data-hand="1" role="radio" aria-checked="${hand}" class="hand ${hand ? 'on' : ''}">Handwritten</button><button data-hand="0" role="radio" aria-checked="${!hand}" class="${!hand ? 'on' : ''}">Clean</button></div></div>
${samples ? `<button class="btn ghost wide" data-act="clear-examples">Clear ${plural(samples, 'example')}</button>` : `<button class="btn ghost wide" data-act="examples">Add example notes</button>`}
<p class="fine">Notes are saved to your account and sync across your devices.</p>`
    layer.hidden = false
    requestAnimationFrame(() => layer.classList.add('open'))
  }
  function closeSheet() {
    if (layer.hidden) return
    layer.classList.remove('open'); sheet.style.translate = ''
    setTimeout(() => { if (!layer.classList.contains('open')) layer.hidden = true }, reduced ? 0 : 280)
  }
  { // swipe down to dismiss
    let y0 = null, dy = 0
    sheet.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; y0 = e.clientY; dy = 0; sheet.style.transition = 'none' })
    sheet.addEventListener('pointermove', (e) => { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); sheet.style.translate = `0 ${dy}px` })
    const end = () => { if (y0 == null) return; y0 = null; sheet.style.transition = ''; if (dy > 70) closeSheet(); else sheet.style.translate = '' }
    sheet.addEventListener('pointerup', end); sheet.addEventListener('pointercancel', end)
  }

  // ───────────────────────── drag to reorder ─────────────────────────
  const LONG = 380
  let press = null   // { id, el, x0, y0, timer, pid }
  let drag = null    // { id, el, offX, offY, x, y, idx, lo, hi, overBin }
  let raf = 0
  function wallGeom() {
    const r = wall.getBoundingClientRect()
    const c = compact ? 3 : cols
    const gap = parseFloat(getComputedStyle(wall).columnGap) || 12
    const cw = (r.width - gap * (c - 1)) / c
    return { r, c, gap, cw }
  }
  function slotAt(x, y) {
    const { r, c, gap, cw } = wallGeom()
    const col = clamp(Math.floor((x - r.left + gap / 2) / (cw + gap)), 0, c - 1)
    const row = Math.max(0, Math.floor((y - r.top + gap / 2) / (cw + gap)))
    return row * c + col
  }
  function slotPos(i) {
    const { r, c, gap, cw } = wallGeom()
    return { x: r.left + (i % c) * (cw + gap), y: r.top + Math.floor(i / c) * (cw + gap) }
  }
  function startDrag() {
    const p = press; press = null
    if (!p || !wall || !els.get(p.id)) return
    if (editing) { closeEditor() }
    const el = els.get(p.id); const n = notes.get(p.id)
    const list = visible()
    const idx = list.findIndex((x) => x.id === p.id)
    const pins = list.filter((x) => x.pinned).length
    const rect = el.getBoundingClientRect()
    const home = slotPos(idx)
    drag = { id: p.id, el, offX: p.x - home.x, offY: p.y - home.y, x: p.x, y: p.y, idx, lo: n.pinned ? 0 : pins, hi: n.pinned ? pins - 1 : list.length - 1, overBin: false, moved: false }
    void rect
    el.classList.add('lift')
    app.classList.add('dragging')
    bin.classList.add('show')
    buzz(14)
    moveDrag()
    loop()
  }
  function moveDrag() {
    if (!drag) return
    const { el } = drag
    const br = bin.getBoundingClientRect()
    const over = drag.y > br.top - 8 && drag.x > br.left - 12 && drag.x < br.right + 12
    if (over !== drag.overBin) { drag.overBin = over; bin.classList.toggle('hot', over); el.classList.toggle('doomed', over); if (over) buzz(8) }
    if (!over) {
      const target = clamp(slotAt(drag.x, drag.y), drag.lo, drag.hi)
      if (target !== drag.idx) {
        drag.moved = true
        flip(() => {
          const kids = [...wall.children].filter((k) => k !== el)
          wall.insertBefore(el, kids[target] || null)
        }, el)
        drag.idx = target
      }
    }
    const home = slotPos(drag.idx)
    el.style.translate = `${drag.x - drag.offX - home.x}px ${drag.y - drag.offY - home.y}px`
  }
  function loop() {
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(function tick() {
      raf = 0
      if (!drag || ctx.paused) return
      const sr = scroller.getBoundingClientRect(), br = bin.getBoundingClientRect()
      let v = 0
      if (drag.y < sr.top + 56) v = -Math.ceil((sr.top + 56 - drag.y) / 6)
      else if (drag.y > br.top - 64 && drag.y < br.top - 8) v = Math.ceil((drag.y - (br.top - 64)) / 6)
      if (v) { const t0 = scroller.scrollTop; scroller.scrollTop += clamp(v, -14, 14); if (scroller.scrollTop !== t0) moveDrag() }
      raf = requestAnimationFrame(tick)
    })
  }
  function endDrag(cancelled) {
    if (!drag) return
    const d = drag; drag = null
    cancelAnimationFrame(raf); raf = 0
    app.classList.remove('dragging')
    bin.classList.remove('show', 'hot')
    d.el.classList.remove('lift', 'doomed')
    if (!cancelled && d.overBin) { deleteNote(d.id, true); return }
    d.el.style.translate = ''
    if (!cancelled) {
      const list = visible()
      const from = list.findIndex((x) => x.id === d.id)
      if (from !== d.idx) { moveTo(d.id, d.idx) }
    }
    buildWall()
  }
  function onDown(e) {
    if (drag || e.button > 0) return
    const el = e.target.closest('.note'); if (!el || el.classList.contains('editing') || !wall?.contains(el)) return
    press = { id: el.dataset.id, el, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, pid: e.pointerId, ck: e.target.closest('.li'), mouse: e.pointerType === 'mouse' }
    el.classList.add('press')
    press.timer = setTimeout(() => { if (press) { press.el.classList.remove('press'); startDrag() } }, press.mouse ? 9e9 : LONG)
  }
  function onMove(e) {
    if (drag) { drag.x = e.clientX; drag.y = e.clientY; moveDrag(); return }
    if (!press || e.pointerId !== press.pid) return
    press.x = e.clientX; press.y = e.clientY
    const dist = Math.hypot(e.clientX - press.x0, e.clientY - press.y0)
    if (press.mouse && dist > 6) { clearTimeout(press.timer); press.el.classList.remove('press'); startDrag(); return }
    if (!press.mouse && dist > 9) { clearTimeout(press.timer); press.el.classList.remove('press'); press = null }
  }
  function onUp(e) {
    if (drag) { endDrag(e.type === 'pointercancel'); return }
    if (!press || e.pointerId !== press.pid) return
    const p = press; press = null
    clearTimeout(p.timer); p.el.classList.remove('press')
    if (e.type === 'pointercancel') return
    if (p.ck) toggleLine(p.id, Number(p.ck.dataset.line))
    else openEditor(p.id)
  }
  app.addEventListener('pointerdown', onDown)
  window.addEventListener('pointermove', onMove, { passive: true })
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
  const noScroll = (e) => { if (drag) e.preventDefault() }
  app.addEventListener('touchmove', noScroll, { passive: false })
  app.addEventListener('contextmenu', (e) => { if (e.target.closest('.note:not(.editing)')) e.preventDefault() })
  cleanups.push(() => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); window.removeEventListener('pointercancel', onUp); cancelAnimationFrame(raf); clearTimeout(toastTimer); for (const t of pending.values()) clearTimeout(t) })

  // ───────────────────────── events ─────────────────────────
  app.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act],[data-filter],[data-color],[data-cols],[data-hand]')
    if (!t) {
      // tap on the empty wall closes the editor
      if (editing && !e.target.closest('.note.editing') && e.target.closest('.scroll')) closeEditor()
      return
    }
    const ed = editing
    if (!loaded && t.dataset.act !== 'retry') return
    if (t.dataset.filter) {
      if (editing) closeEditor()
      filter = t.dataset.filter; ctx.setState({ filter })
      flip(() => buildWall())
      return
    }
    if (t.dataset.color && ed) { setColor(ed, t.dataset.color); return }
    if (t.dataset.cols) { cols = Number(t.dataset.cols) === 3 ? 3 : 2; ctx.setState({ cols }); sheetIn.querySelectorAll('[data-cols]').forEach((b) => { const on = Number(b.dataset.cols) === cols; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)) }); flip(() => buildWall()); return }
    if (t.dataset.hand) { hand = t.dataset.hand === '1'; ctx.setState({ hand }); app.classList.toggle('clean', !hand); sheetIn.querySelectorAll('[data-hand]').forEach((b) => { const on = (b.dataset.hand === '1') === hand; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)) }); buildWall(); return }
    switch (t.dataset.act) {
      case 'new': closeSheet(); newNote(); break
      case 'done': closeEditor(); break
      case 'delete': if (ed) deleteNote(ed); break
      case 'pin': if (ed) { togglePin(ed); const el = els.get(ed); if (el) updateEditorChrome(el, notes.get(ed)) } break
      case 'earlier': if (ed) stepMove(ed, -1); break
      case 'later': if (ed) stepMove(ed, 1); break
      case 'list': { const ta = els.get(ed)?.querySelector('textarea'); if (ta) insertCheck(ta); break }
      case 'retry': load(); break
      case 'menu': if (editing) closeEditor(); openSheet(); break
      case 'close-sheet': closeSheet(); break
      case 'examples': closeSheet(); seed(true); buildWall(); break
      case 'clear-examples': {
        closeSheet()
        if (editing && notes.get(editing)?.sample) closeEditor()
        const ex = [...notes.values()].filter((n) => n.sample)
        if (!ex.length) break
        flip(() => { for (const n of ex) { notes.delete(n.id); remove(n.id) } buildWall() })
        toast(`Cleared ${plural(ex.length, 'example')}`, 'Undo', () => {
          for (const n of ex) if (!notes.has(n.id)) { notes.set(n.id, n); put(n) }
          flip(() => buildWall())
        })
        break
      }
      case 'search':
        searchOpen = !searchOpen
        srch.hidden = !searchOpen
        t.classList.toggle('on', searchOpen)
        if (searchOpen) { if (editing) closeEditor(); srchInput.focus() } else { query = ''; srchInput.value = ''; flip(() => buildWall()) }
        break
      case 'clear-search':
        searchOpen = false; srch.hidden = true; query = ''; srchInput.value = ''
        $('[data-act=search]').classList.remove('on'); flip(() => buildWall())
        break
    }
  })
  // Pressing a toolbar button must not blur the textarea first (keeps the keyboard up).
  app.addEventListener('mousedown', (e) => { if (e.target.closest('.note.editing .tools button')) e.preventDefault() })
  app.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('note') && !e.target.classList.contains('editing')) { e.preventDefault(); openEditor(e.target.dataset.id) }
    if (e.key === 'Escape' && !layer.hidden) closeSheet()
  })
  let qTimer = 0
  srchInput.addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => { query = srchInput.value.trim(); flip(() => buildWall()) }, 120) })
  cleanups.push(() => clearTimeout(qTimer))

  // ───────────────────────── lifecycle ─────────────────────────
  const applyCompact = () => {
    const h = root.clientHeight || window.innerHeight
    const c = h > 0 && h < 470
    if (c === compact) return
    compact = c
    app.classList.toggle('compact', compact)
    if (loaded) { renderChips(); buildWall() }
  }
  const ro = new ResizeObserver(() => applyCompact())
  ro.observe(root)
  cleanups.push(() => ro.disconnect())
  applyCompact()
  app.classList.toggle('clean', !hand)
  const offTheme = ctx.onThemeChange?.(() => applyVars())
  const offPause = ctx.onPause?.(() => { flushAll(); if (drag) endDrag(true) })
  const offResume = ctx.onResume?.(() => { if (loaded && editing) { const el = els.get(editing); if (el) updateEditorChrome(el, notes.get(editing)) } })
  cleanups.push(() => { offTheme && offTheme(); offPause && offPause(); offResume && offResume() })

  await load()

  // ───────────────────────── styles ─────────────────────────
  function CSS() {
    const A = '#root #sn-app'
    return `
#root.sn{overflow:hidden!important;padding-bottom:0!important}
${A}{position:relative;display:flex;flex-direction:column;height:100%;min-height:0;width:100%;overflow:hidden!important;color:var(--tx);background:var(--wall);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-tap-highlight-color:transparent;--hand:"Noteworthy","Marker Felt","Bradley Hand","Segoe Print","Chalkboard SE",cursive}
${A}.clean{--hand:-apple-system,BlinkMacSystemFont,"SF Pro Rounded",Inter,system-ui,sans-serif}
${A} *{max-width:none!important;box-sizing:border-box}
${A} svg{max-height:none!important}
${A} button{font:inherit;color:inherit;background:none;border:0;margin:0;padding:0;cursor:pointer;overflow-wrap:normal!important;-webkit-user-select:none;user-select:none;min-width:0;min-height:0;font-size:inherit}
${A} button:disabled{opacity:.32;cursor:default}
${A} .ic{width:22px;height:22px;flex:none}
${A} .top{display:flex;align-items:center;gap:6px;padding:12px 12px 6px 16px;flex:none}
${A} .ttl{flex:1;min-width:0}
${A} h1{margin:0;font-size:28px;line-height:1.1;font-weight:800;letter-spacing:-.02em;overflow-wrap:normal!important;white-space:nowrap}
${A} h1::after{content:"";display:inline-block;width:9px;height:9px;margin-left:5px;border-radius:2px;background:var(--ac);transform:rotate(12deg) translateY(-2px)}
${A} .sub{margin-top:3px;font-size:14px;color:var(--mu);font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${A} .ib{width:44px;height:44px;min-height:44px;border-radius:14px;display:grid;place-items:center;color:var(--tx);transition:transform .15s,background .2s}
${A} .ib:active{transform:scale(.92)}
${A} .ib.on{background:var(--ac-soft);color:var(--ac)}
${A} .ib.sm{width:40px;height:40px;min-height:40px}
${A} .srch{display:flex;align-items:center;gap:4px;margin:4px 16px 6px;padding:0 4px 0 12px;height:46px;border-radius:14px;background:var(--sf);border:var(--card);box-shadow:var(--cshadow);flex:none}
${A} .srch[hidden]{display:none}
${A} .sico{color:var(--mu);display:grid}
${A} .sico .ic{width:18px;height:18px}
${A} .srch input{flex:1;min-width:0;height:44px;min-height:44px;border:0;outline:0;background:transparent;color:var(--tx);font-size:16px;-webkit-appearance:none;appearance:none}
${A} .srch input::-webkit-search-cancel-button{display:none}
${A} .chips{display:flex;gap:8px;overflow-x:auto;overflow-y:hidden;padding:4px 16px 8px;flex:none;scrollbar-width:none;overscroll-behavior-x:contain}
${A} .chips::-webkit-scrollbar{display:none}
${A} .chips[hidden]{display:none}
${A} .chip{flex:none;display:inline-flex;align-items:center;gap:7px;height:36px;min-height:36px;padding:0 13px;border-radius:999px;background:var(--sf);border:var(--card);box-shadow:var(--cshadow);font-size:14px;font-weight:600;white-space:nowrap;transition:transform .15s,background .2s,color .2s}
${A} .chip b{font-weight:700;color:var(--mu)}
${A} .chip i{width:16px;height:16px;border-radius:5px;box-shadow:inset 0 0 0 1px rgba(0,0,0,.08);transform:rotate(-6deg)}
${A} .chip.on{background:var(--tx);color:var(--wall)}
${A} .chip.on b{color:inherit;opacity:.7}
${A} .chip:active{transform:scale(.95)}
${A} .scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;background-image:radial-gradient(var(--dot) 1.1px,transparent 1.3px);background-size:18px 18px;background-attachment:local}
${A} .inner{padding:8px 16px max(110px,calc(env(safe-area-inset-bottom) + 100px))}
${A} .banner{display:flex;align-items:center;gap:10px;margin:2px 0 14px;padding:8px 8px 8px 10px;border-radius:16px;background:var(--sf);border:var(--card);box-shadow:var(--cshadow);font-size:13.5px}
${A} .banner[hidden]{display:none}
${A} .tag{flex:none;padding:4px 8px;border-radius:8px;background:var(--ac-soft);color:var(--ac);font-weight:700;font-size:12px;letter-spacing:.02em;text-transform:uppercase}
${A} .bt{flex:1;min-width:0;color:var(--mu);line-height:1.3}
${A} .lnk{flex:none;height:36px;min-height:36px;padding:0 12px;border-radius:10px;font-weight:700;color:var(--ac);font-size:14px}
${A} .lnk:active{background:var(--ac-soft)}
${A} .wall{--cols:2;display:grid;grid-template-columns:repeat(var(--cols),minmax(0,1fr));gap:14px;align-items:start}
${A} .note{position:relative;aspect-ratio:1/1;min-width:0;border-radius:3px 3px 4px 4px;background:linear-gradient(180deg,var(--band) 0 24px,transparent 24px),linear-gradient(160deg,var(--nc),color-mix(in srgb,var(--nc) 93%,#000));background-color:var(--nc);color:var(--ink);box-shadow:var(--ns);rotate:var(--tilt);padding:20px 12px 10px 13px;display:flex;flex-direction:column;cursor:pointer;touch-action:pan-y;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;transition:translate .32s cubic-bezier(.2,.8,.2,1),rotate .3s,scale .2s,box-shadow .2s,opacity .25s;outline:none}
${A} .note::after{content:"";position:absolute;right:0;bottom:0;width:22%;height:22%;background:linear-gradient(135deg,transparent 48%,rgba(0,0,0,.09) 50%,rgba(255,255,255,.35) 56%,transparent 80%);border-bottom-right-radius:4px;pointer-events:none}
${A} .note.editing::after{width:34px;height:34px}
${A} .note:focus-visible{box-shadow:var(--ns),0 0 0 3px var(--ac)}
${A} .note.press{scale:.97}
${A} .note.pop{animation:sn-pop .42s cubic-bezier(.2,.9,.3,1.25) both;animation-delay:calc(var(--i) * 35ms)}
@keyframes sn-pop{from{opacity:0;transform:translateY(10px) scale(.92)}to{opacity:1;transform:none}}
${A} .note.lift{z-index:30;scale:1.08;rotate:calc(var(--tilt) * -1.6);box-shadow:0 22px 40px -12px rgba(0,0,0,.42),0 6px 14px rgba(0,0,0,.14);transition:rotate .2s,scale .2s,box-shadow .2s,opacity .2s;cursor:grabbing}
${A} .note.doomed{opacity:.55;scale:.8}
${A} .note.peel{transform-origin:top left;animation:sn-peel .32s cubic-bezier(.5,0,.8,.4) forwards;pointer-events:none}
@keyframes sn-peel{to{transform:translate(18px,40px) rotate(16deg) scale(.86);opacity:0}}
${A} .pinhead{position:absolute;top:-9px;left:50%;width:22px;height:22px;margin-left:-11px;filter:drop-shadow(0 2px 2px rgba(0,0,0,.25));z-index:2}
${A} .body{flex:1;min-height:0;overflow:hidden;font-family:var(--hand);font-size:var(--fs);line-height:1.22;overflow-wrap:break-word;word-break:break-word}
${A} .body.clip{-webkit-mask-image:linear-gradient(180deg,#000 72%,transparent);mask-image:linear-gradient(180deg,#000 72%,transparent)}
${A} .h{font-weight:700;margin-bottom:3px}
${A}.clean .h{font-weight:750}
${A} .p{min-height:1em}
${A} .li{display:flex;align-items:flex-start;gap:5px;font-size:.86em;line-height:1.25;margin:0 -4px;padding:1px 4px;border-radius:6px}
${A} .li:active{background:rgba(0,0,0,.06)}
${A} .li.on .lt{text-decoration:line-through;text-decoration-thickness:2px;opacity:.55}
${A} .ck{flex:none;display:grid;place-items:center;width:1.25em;height:1.25em;margin:-.02em 0 0 -.12em;position:relative}
${A} .ck svg{width:100%;height:100%;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
${A} .li.on .ck svg rect{fill:currentColor;fill-opacity:.14}
${A} .ck.bounce{animation:sn-bounce .35s cubic-bezier(.3,1.6,.5,1)}
@keyframes sn-bounce{40%{transform:scale(1.35)}}
${A} .nf{display:flex;align-items:center;gap:6px;min-height:0;margin-top:4px}
${A} .nf:empty{display:none}
${A} .ex,${A} .prog{font-size:11px;font-weight:700;letter-spacing:.03em;padding:2px 6px;border-radius:6px;background:rgba(0,0,0,.08);white-space:nowrap}
${A} .ex{text-transform:uppercase}
${A} .prog{margin-left:auto}
${A} .prog.full{background:var(--ink);color:var(--nc)}
${A} .note.editing{grid-column:1/-1;aspect-ratio:auto;cursor:default;padding:22px 12px 10px 14px;-webkit-user-select:text;user-select:text;touch-action:auto;box-shadow:0 18px 36px -14px rgba(0,0,0,.35),0 2px 6px rgba(0,0,0,.08);z-index:5}
${A} .ta{display:block;width:100%;min-height:120px;border:0;outline:0;background:transparent;color:var(--ink);resize:none!important;font-family:var(--hand);font-size:max(18px,var(--fs))!important;line-height:1.3;padding:0;margin:0;overflow:hidden;-webkit-user-select:text;user-select:text}
${A} .ta::placeholder{color:var(--ink);opacity:.45}
${A} .tools{margin-top:8px;border-top:1.5px dashed color-mix(in srgb,var(--ink) 22%,transparent);padding-top:8px}
${A} .sw{display:flex;gap:2px;justify-content:space-between}
${A} .swb{width:44px;height:40px;min-height:40px;display:grid;place-items:center;border-radius:12px}
${A} .swb::before{content:"";width:26px;height:26px;border-radius:7px;background:var(--c);box-shadow:inset 0 0 0 1.5px rgba(0,0,0,.16),0 1px 2px rgba(0,0,0,.12);transition:transform .18s}
${A} .swb.on::before{box-shadow:0 0 0 2.5px var(--nc),0 0 0 4.5px var(--ink);transform:rotate(-8deg) scale(1.05)}
${A} .swb:active::before{transform:scale(.88)}
${A} .tb{display:flex;align-items:center;gap:0;margin-top:4px}
${A} .tbt{width:42px;height:44px;min-height:44px;display:grid;place-items:center;border-radius:12px;color:var(--ink);transition:transform .15s,background .2s}
${A} .tbt:active{transform:scale(.9);background:rgba(0,0,0,.07)}
${A} .tbt.on{background:rgba(0,0,0,.1)}
${A} .tbt[data-act=delete]{color:color-mix(in srgb,var(--ink) 60%,#c2185b)}
${A} .sp{flex:1}
${A} .done{display:inline-flex;align-items:center;gap:6px;height:44px;min-height:44px;padding:0 14px 0 12px;border-radius:14px;background:var(--ink);color:var(--nc);font-weight:700;font-size:15px;white-space:nowrap;transition:transform .15s}
${A} .done .ic{width:18px;height:18px;stroke-width:2.6}
${A} .done:active{transform:scale(.95)}
${A} .meta{margin-top:6px;font-size:12px;font-weight:600;opacity:.6;font-family:-apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif}
${A} .stamp{position:absolute;top:38%;left:50%;padding:4px 12px;border:3px solid var(--ac);color:var(--ac);border-radius:8px;font:800 20px/1 -apple-system,system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;transform:translate(-50%,-50%) rotate(-12deg);animation:sn-stamp 1.4s cubic-bezier(.2,.9,.3,1.2) forwards;pointer-events:none;background:color-mix(in srgb,var(--nc) 70%,transparent)}
@keyframes sn-stamp{0%{opacity:0;transform:translate(-50%,-50%) rotate(-12deg) scale(1.8)}18%{opacity:1;transform:translate(-50%,-50%) rotate(-12deg) scale(1)}75%{opacity:1}100%{opacity:0}}
${A} .burst{position:absolute;left:50%;top:40%;width:0;height:0;pointer-events:none}
${A} .burst i{position:absolute;width:7px;height:7px;border-radius:2px;left:-3.5px;top:-3.5px;animation:sn-burst .8s cubic-bezier(.1,.7,.3,1) forwards}
@keyframes sn-burst{to{transform:translate(var(--x),var(--y)) rotate(200deg);opacity:0}}
${A} .none{margin:28px 8px;text-align:center;color:var(--mu);font-size:15px}
${A} .none[hidden]{display:none}
${A} .foot{margin:22px 0 0;text-align:center;font-size:13px;color:var(--mu);font-weight:500}
${A} .sk .skn{aspect-ratio:1/1;border-radius:4px;background:linear-gradient(100deg,var(--sf2) 30%,var(--sf) 50%,var(--sf2) 70%);background-size:300% 100%;animation:sn-sh 1.3s linear infinite;animation-delay:var(--d);opacity:.9}
@keyframes sn-sh{from{background-position:100% 0}to{background-position:-50% 0}}
${A} .state{display:flex;flex-direction:column;align-items:center;text-align:center;padding:40px 18px 20px;gap:10px}
${A} .art svg{width:150px;height:120px}
${A} .art.err{filter:grayscale(.7);opacity:.75}
${A} .state h2{margin:6px 0 0;font-size:22px;font-weight:800;letter-spacing:-.01em}
${A} .state p{margin:0 0 8px;color:var(--mu);font-size:15px;line-height:1.45;max-width:300px!important}
${A} .btn{height:50px;min-height:50px;padding:0 24px;border-radius:16px;font-weight:700;font-size:16px;white-space:nowrap;transition:transform .15s}
${A} .btn:active{transform:scale(.96)}
${A} .btn.pri{background:var(--ac);color:var(--ac-ink);box-shadow:0 8px 20px -8px var(--ac);min-width:200px}
${A} .btn.ghost{color:var(--ac);background:var(--ac-soft)}
${A} .btn.wide{width:100%;margin-top:6px}
${A} .fab{position:absolute;right:18px;bottom:max(22px,calc(env(safe-area-inset-bottom) + 10px));width:62px;height:62px;min-height:62px;z-index:20;transition:transform .25s cubic-bezier(.2,.9,.3,1.3),opacity .2s}
${A} .fab-b,${A} .fab-f{position:absolute;inset:0;border-radius:6px 6px 18px 6px}
${A} .fab-b{background:var(--n-yellow);transform:rotate(9deg) translate(3px,2px);box-shadow:var(--ns)}
${A} .fab-f{display:grid;place-items:center;background:var(--ac);color:var(--ac-ink);transform:rotate(-4deg);box-shadow:0 12px 24px -10px var(--ac),0 2px 4px rgba(0,0,0,.12)}
${A} .fab-f .ic{width:28px;height:28px;stroke-width:2.6}
${A} .fab:active{transform:scale(.9)}
${A}.loading .fab{display:none}
${A}.loading .top .ib{opacity:.35}
${A} .fab.hide,${A}.dragging .fab{transform:scale(.4);opacity:0;pointer-events:none}
${A} .bin{position:absolute;left:16px;right:16px;bottom:max(18px,calc(env(safe-area-inset-bottom) + 8px));height:60px;border-radius:20px;display:flex;align-items:center;justify-content:center;gap:10px;font-weight:700;font-size:15px;background:var(--sf);color:var(--mu);border:2px dashed var(--hair);z-index:25;transform:translateY(110px);opacity:0;transition:transform .28s cubic-bezier(.2,.9,.3,1.2),opacity .2s,background .2s,color .2s,border-color .2s;pointer-events:none}
${A} .bin.show{transform:none;opacity:1}
${A} .bin.hot{background:#e11d48;color:#fff;border-color:#e11d48;transform:scale(1.03)}
${A} .toast{position:absolute;left:50%;bottom:max(96px,calc(env(safe-area-inset-bottom) + 86px));transform:translate(-50%,16px);opacity:0;z-index:40;display:flex;align-items:center;gap:6px;padding:6px 6px 6px 18px;min-height:46px;border-radius:999px;background:var(--tx);color:var(--wall);font-size:14.5px;font-weight:600;white-space:nowrap;pointer-events:none;transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .3s;box-shadow:0 10px 30px rgba(0,0,0,.22)}
${A} .toast.show{opacity:1;transform:translate(-50%,0);pointer-events:auto}
${A} .tmsg{padding-right:12px}
${A} .tbtn{height:36px;min-height:36px;padding:0 14px;border-radius:999px;background:var(--ac);color:var(--ac-ink);font-weight:700;font-size:14px}
${A} .tbtn[hidden]{display:none}
${A} .layer{position:absolute;inset:0;z-index:50}
${A} .layer[hidden]{display:none}
${A} .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .28s}
${A} .layer.open .scrim{opacity:1}
${A} .sheet{position:absolute;left:0;right:0;bottom:0;max-height:88%;overflow:auto;background:var(--sf);border-radius:24px 24px 0 0;padding:8px 18px max(22px,env(safe-area-inset-bottom));transform:translateY(100%);transition:transform .32s cubic-bezier(.2,.8,.2,1),translate .25s;box-shadow:0 -10px 40px rgba(0,0,0,.18);touch-action:none}
${A} .layer.open .sheet{transform:none}
${A} .grab{width:40px;height:5px;border-radius:3px;background:var(--hair);margin:2px auto 12px}
${A} .sheet h3{margin:0 0 12px;font-size:20px;font-weight:800}
${A} .row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid var(--hair);font-size:16px;font-weight:600}
${A} .seg{display:flex;padding:3px;border-radius:13px;background:var(--sf2);gap:2px}
${A} .seg button{height:38px;min-height:38px;padding:0 14px;border-radius:10px;font-size:14.5px;font-weight:600;color:var(--mu);white-space:nowrap;transition:background .2s,color .2s}
${A} .seg button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
${A} .seg button.hand{font-family:"Noteworthy","Marker Felt","Bradley Hand",cursive;font-size:15.5px}
${A} .fine{margin:12px 0 0;font-size:13px;color:var(--mu);text-align:center}
${A}.compact .top{padding:8px 10px 2px 14px}
${A}.compact h1{font-size:21px}
${A}.compact .sub{font-size:12.5px;margin-top:1px}
${A}.compact .inner{padding:6px 14px 80px}
${A}.compact .wall{gap:10px}
${A}.compact .note{padding:13px 8px 6px 9px}
${A}.compact .fab{width:50px;height:50px;min-height:50px;right:14px;bottom:14px}
${A}.compact .fab-f .ic{width:24px;height:24px}
${A}.compact .ex{display:none}
${A}.compact .state{padding:10px 12px;gap:6px}
${A}.compact .art svg{width:96px;height:76px}
${A}.compact .state h2{font-size:18px}
${A}.compact .state p{font-size:13.5px}
${A}.compact .btn{height:44px;min-height:44px}
@media (prefers-reduced-motion: reduce){${A} *{animation:none!important;transition:none!important}}
`
  }
}
