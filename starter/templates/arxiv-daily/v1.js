// nexow:mobile-ready
// arXiv Daily — the newest preprints in the fields you follow, with readable abstracts.
//
// DATA    arXiv API (keyless, Atom XML) through ctx.data.http only:
//           https://export.arxiv.org/api/query?search_query=cat:cs.LG OR cat:…
//             &sortBy=submittedDate&sortOrder=descending&start=N&max_results=25
//         "For you" is ONE OR-query over every followed field; a field chip is its own query;
//         search is `all:<word> AND …` scoped to the current chip. Requests are spaced ≥3 s
//         apart (arXiv's published etiquette) and briefly cached by the host proxy.
// STORAGE ctx.store  paper:<arxiv id>  -> { id, ver, title, authors[], abs, cats[], primary,
//                                           published, updated, comment, journal, doi, savedAt, read }
//                    one key per saved paper (reading list; merge-friendly, ≤ ~6 KB each).
//         ctx.state  { fields[], active, view, seen{scope: iso}, read[], tip } — UI prefs only.
// Links are plain <a href target=_blank>; the host opens them outside the widget.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('axd')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  let alive = true
  ctx.onCleanup(() => { alive = false; cleanups.forEach((f) => { try { f && f() } catch {} }) })

  const API = 'https://export.arxiv.org/api/query'
  const PAGE = 25
  const MAX_FIELDS = 10
  const READ_CAP = 400
  const DEFAULT_FIELDS = ['cs.AI', 'cs.LG', 'cs.CL', 'astro-ph.CO', 'quant-ph']
  // one-tap search ideas, picked from the archives the current scope actually covers
  const SUGGEST = {
    cs: ['LLM agents', 'diffusion', 'reinforcement learning', 'benchmark', 'robustness'],
    stat: ['causal inference', 'Bayesian', 'conformal prediction'],
    math: ['conjecture', 'optimal transport', 'random matrices'],
    'astro-ph': ['dark matter', 'exoplanet', 'JWST', 'gravitational waves'],
    'quant-ph': ['error correction', 'entanglement', 'qubit'],
    hep: ['Higgs', 'dark matter', 'collider'],
    'gr-qc': ['black hole', 'gravitational waves'],
    'cond-mat': ['superconductivity', 'topological', 'graphene'],
    physics: ['turbulence', 'metamaterial', 'laser'],
    'q-bio': ['protein', 'single-cell', 'neural dynamics'],
    'q-fin': ['volatility', 'portfolio', 'market making'],
    econ: ['inflation', 'causal', 'labor market'],
    eess: ['speech', 'beamforming', 'control']
  }
  // short legend names where the official ones would truncate
  const SHORT = { 'cs.AI': 'AI', 'cs.CL': 'Language (NLP)', 'cs.CV': 'Vision', 'cs.CR': 'Security', 'cs.DS': 'Algorithms', 'cs.HC': 'HCI', 'cs.NE': 'Neural & Evolutionary', 'cs.DC': 'Distributed', 'cs.MA': 'Multiagent', 'cs.CY': 'Society', 'stat.ML': 'Stat. ML', 'stat.TH': 'Stat. Theory', 'math.AG': 'Alg. Geometry', 'math.OC': 'Optimization', 'math.AP': 'PDEs', 'math.DG': 'Diff. Geometry', 'astro-ph.HE': 'High-Energy Astro', 'astro-ph.EP': 'Planetary', 'astro-ph.SR': 'Stellar', 'hep-ph': 'HEP Phenomenology', 'hep-th': 'HEP Theory', 'gr-qc': 'Relativity', 'cond-mat.str-el': 'Strongly Correlated', 'cond-mat.supr-con': 'Superconductivity', 'physics.flu-dyn': 'Fluid Dynamics', 'physics.bio-ph': 'Bio Physics', 'q-bio.NC': 'Neuro & Cognition', 'q-bio.QM': 'Quant. Bio', 'q-fin.ST': 'Stat. Finance', 'q-fin.CP': 'Comp. Finance', 'eess.SP': 'Signal Processing', 'eess.SY': 'Systems & Control' }

  // ───────────────────────── taxonomy ─────────────────────────
  const GROUPS = [
    ['Computer Science', 'cs', { 'cs.AI': 'Artificial Intelligence', 'cs.LG': 'Machine Learning', 'cs.CL': 'Computation and Language', 'cs.CV': 'Computer Vision', 'cs.RO': 'Robotics', 'cs.CR': 'Cryptography and Security', 'cs.DS': 'Data Structures and Algorithms', 'cs.HC': 'Human–Computer Interaction', 'cs.IR': 'Information Retrieval', 'cs.NE': 'Neural and Evolutionary Computing', 'cs.SE': 'Software Engineering', 'cs.DC': 'Distributed Computing', 'cs.PL': 'Programming Languages', 'cs.MA': 'Multiagent Systems', 'cs.CY': 'Computers and Society', 'cs.DB': 'Databases', 'cs.NI': 'Networking', 'cs.GT': 'Game Theory' }],
    ['Statistics', 'stat', { 'stat.ML': 'Machine Learning', 'stat.ME': 'Methodology', 'stat.AP': 'Applications', 'stat.TH': 'Statistics Theory' }],
    ['Mathematics', 'math', { 'math.NT': 'Number Theory', 'math.AG': 'Algebraic Geometry', 'math.CO': 'Combinatorics', 'math.PR': 'Probability', 'math.OC': 'Optimization and Control', 'math.AP': 'Analysis of PDEs', 'math.DG': 'Differential Geometry', 'math.NA': 'Numerical Analysis' }],
    ['Astrophysics', 'astro-ph', { 'astro-ph.CO': 'Cosmology', 'astro-ph.GA': 'Galaxies', 'astro-ph.EP': 'Earth and Planetary', 'astro-ph.HE': 'High-Energy Astrophysics', 'astro-ph.SR': 'Solar and Stellar', 'astro-ph.IM': 'Instrumentation' }],
    ['Physics', 'physics', { 'quant-ph': 'Quantum Physics', 'hep-th': 'High-Energy Theory', 'hep-ph': 'High-Energy Phenomenology', 'gr-qc': 'General Relativity', 'cond-mat.mes-hall': 'Mesoscale Physics', 'cond-mat.str-el': 'Strongly Correlated', 'cond-mat.supr-con': 'Superconductivity', 'physics.optics': 'Optics', 'physics.flu-dyn': 'Fluid Dynamics', 'physics.bio-ph': 'Biological Physics' }],
    ['Biology', 'q-bio', { 'q-bio.NC': 'Neurons and Cognition', 'q-bio.QM': 'Quantitative Methods', 'q-bio.GN': 'Genomics', 'q-bio.BM': 'Biomolecules' }],
    ['Finance & Economics', 'q-fin', { 'q-fin.ST': 'Statistical Finance', 'q-fin.CP': 'Computational Finance', 'q-fin.TR': 'Trading', 'econ.EM': 'Econometrics', 'econ.GN': 'General Economics', 'econ.TH': 'Economic Theory' }],
    ['Electrical Engineering', 'eess', { 'eess.SP': 'Signal Processing', 'eess.AS': 'Audio and Speech', 'eess.IV': 'Image and Video', 'eess.SY': 'Systems and Control' }]
  ]
  const NAMES = {}
  GROUPS.forEach((g) => Object.assign(NAMES, g[2]))
  const HUE = { cs: '#4f56d0', stat: '#0c8f80', math: '#2f7d3a', 'astro-ph': '#7b4fd0', 'quant-ph': '#0a78ad', physics: '#c0610f', hep: '#c0610f', 'gr-qc': '#a35a14', 'cond-mat': '#b4701a', nlin: '#b4701a', nucl: '#b4701a', 'q-bio': '#43852a', 'q-fin': '#a87a0c', econ: '#9a5532', eess: '#c2410c', 'math-ph': '#2f7d3a' }
  const archOf = (c) => { const a = String(c || '').split('.')[0]; return a.startsWith('hep-') ? 'hep' : a }
  const shortName = (c) => SHORT[c] || NAMES[c] || c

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
  let isDark = !!ctx.theme?.dark
  // followed fields get their own distinct ink (so cs.AI and cs.LG never share a color); anything
  // else falls back to its archive's hue
  const PAL = ['#4f56d0', '#0c8f80', '#d0731a', '#8a4fd0', '#0a78ad', '#c03a76', '#5f8f1f', '#a87a0c', '#2f6fdf', '#9a5532']
  const hue = (c) => {
    const i = ui.fields.indexOf(c)
    const h = i >= 0 ? PAL[i % PAL.length] : HUE[archOf(c)] || '#6b6f80'
    return isDark ? mix(h, '#ffffff', 0.36) : h
  }

  // ───────────────────────── icons ─────────────────────────
  const I = {
    search: '<svg viewBox="0 0 24 24" width="21" height="21"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M15.5 15.5L20 20" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    mark: '<svg viewBox="0 0 24 24" width="21" height="21"><path class="bm" d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4-6.5 4v-16a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" width="21" height="21"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    back: '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    plus: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    pdf: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M14 3v5h5M9 13h6M9 17h4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    ext: '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    alert: '<svg viewBox="0 0 24 24" width="26" height="26"><path d="M12 3.5l9.5 16.5h-19z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M12 10v4.5M12 17.4v.1" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>'
  }

  // ───────────────────────── shell (painted before any await) ─────────────────────────
  root.innerHTML = `<style>${css()}</style><div id="axd-app">
  <header class="hd">
    <div class="mast">
      <div class="logo" aria-hidden="true">χ</div>
      <div class="mast-t">
        <div class="title">arXiv <i>Daily</i></div>
        <div class="dateline" data-r="dateline"></div>
      </div>
      <button class="ib" data-act="search" aria-label="Search papers">${I.search}</button>
      <button class="ib" data-act="saved" aria-label="Reading list">${I.mark}<span class="badge" data-r="badge"></span></button>
      <button class="ib" data-act="refresh" aria-label="Refresh">${I.refresh}</button>
    </div>
    <div class="srch" data-r="srch">
      <div class="sbox">${I.search}<input data-r="q" type="search" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Search titles and abstracts" aria-label="Search arXiv"></div>
      <button class="txtb" data-act="search-cancel">Cancel</button>
    </div>
    <nav class="rail" data-r="rail" aria-label="Fields"></nav>
    <div class="svhead">
      <button class="back" data-act="back">${I.back}<span>Papers</span></button>
      <div class="svtitle">Reading list</div>
    </div>
  </header>
  <main class="scroll" data-r="scroll"><div data-r="list"></div></main>
  <div class="layer" data-r="layer" aria-hidden="true">
    <div class="scrim" data-act="close"></div>
    <section class="sheet" role="dialog" aria-modal="true" data-r="sheet">
      <div class="sh-top" data-r="shtop">
        <div class="grab"></div>
        <div class="sh-bar">
          <button class="ib" data-act="close" aria-label="Close">${I.close}</button>
          <div class="sh-cap" data-r="shcap"></div>
          <button class="ib" data-act="sheet-save" aria-label="Save to reading list" data-r="shsave">${I.mark}</button>
        </div>
      </div>
      <div class="sh-scroll" data-r="shscroll"><div data-r="shbody"></div></div>
    </section>
  </div>
  <div class="toast" data-r="toast" role="status"></div>
</div>`
  const app = root.querySelector('#axd-app')
  const $ = (r) => app.querySelector(`[data-r="${r}"]`)
  const scroller = $('scroll'), listEl = $('list'), rail = $('rail'), layer = $('layer'), sheet = $('sheet')
  const shBody = $('shbody'), shScroll = $('shscroll'), qInput = $('q'), toastEl = $('toast')
  // overflow:hidden boxes can still be scrolled by focus(): pin them so nothing peeks
  scroller.addEventListener('scroll', () => app.classList.toggle('scrolled', scroller.scrollTop > 4), { passive: true })
  const pin = (el) => el.addEventListener('scroll', () => { if (el.scrollTop || el.scrollLeft) { el.scrollTop = 0; el.scrollLeft = 0 } })
  pin(app); pin(root); pin(layer)

  function applyVars() {
    isDark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : isDark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : isDark ? '#e5e5e5' : '#171717'
    const paper = '#f4f0e8'
    const ac = isDark ? '#f26b5b' : '#b3261e'
    const v = {
      '--bg': isDark ? mix(bg0, '#2a1512', 0.12) : mix(bg0, paper, 0.9),
      '--sf': isDark ? mix(bg0, '#ffffff', 0.055) : '#fffdf9',
      '--sf2': isDark ? mix(bg0, '#ffffff', 0.1) : mix(paper, tx, 0.055),
      '--tx': isDark ? tx : mix(tx, '#2a1d14', 0.35),
      '--mu': mix(tx, isDark ? bg0 : paper, 0.45),
      '--mu2': mix(tx, isDark ? bg0 : paper, 0.62),
      '--hair': isDark ? mix(bg0, tx, 0.13) : mix(paper, '#3a2a1c', 0.12),
      '--ac': ac,
      '--ac-ink': isDark ? '#2a0e0a' : '#ffffff',
      '--ac-soft': isDark ? mix(bg0, ac, 0.16) : mix('#fffdf9', ac, 0.08),
      '--ac-line': isDark ? mix(bg0, ac, 0.42) : mix('#fffdf9', ac, 0.3),
      '--shadow': isDark ? 'none' : '0 1px 2px rgba(70,40,20,.05), 0 6px 20px rgba(70,40,20,.07)',
      '--border': isDark ? `1px solid ${mix(bg0, tx, 0.11)}` : '1px solid rgba(90,60,30,.06)',
      '--scrim': isDark ? 'rgba(0,0,0,.62)' : 'rgba(40,22,10,.32)',
      '--sheet': isDark ? mix(bg0, '#ffffff', 0.04) : '#fbf8f2',
      '--sk': isDark ? mix(bg0, tx, 0.08) : mix(paper, '#3a2a1c', 0.07),
      '--sk2': isDark ? mix(bg0, tx, 0.15) : mix(paper, '#ffffff', 0.75)
    }
    for (const k in v) app.style.setProperty(k, v[k])
    app.classList.toggle('dark', isDark)
  }
  applyVars()
  cleanups.push(ctx.onThemeChange?.(() => { applyVars(); renderRail(); renderView() }))

  // ───────────────────────── state ─────────────────────────
  const st = ctx.state || {}
  const ui = {
    fields: Array.isArray(st.fields) && st.fields.length ? st.fields.filter((f) => typeof f === 'string').slice(0, MAX_FIELDS) : DEFAULT_FIELDS.slice(),
    active: typeof st.active === 'string' ? st.active : 'foryou',
    view: st.view === 'saved' ? 'saved' : 'feed',
    seen: st.seen && typeof st.seen === 'object' ? { ...st.seen } : {},
    read: new Set(Array.isArray(st.read) ? st.read.slice(-READ_CAP) : []),
    tip: !!st.tip,
    query: '',
    searchOpen: false
  }
  if (ui.active !== 'foryou' && !ui.fields.includes(ui.active)) ui.active = 'foryou'
  const persist = () => {
    try { ctx.setState?.({ fields: ui.fields, active: ui.active, view: ui.view, seen: ui.seen, read: [...ui.read].slice(-READ_CAP), tip: ui.tip }) } catch {}
  }
  const feeds = new Map() // key -> { items, ids:Set, total, loading, error, loadedAt, token, done, scrollY, baseline }
  const visited = new Set()
  const saved = new Map()
  let savedReady = false, savedError = null

  // ───────────────────────── helpers ─────────────────────────
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const nf = new Intl.NumberFormat('en-US')
  const dLong = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const dDay = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' })
  const dFull = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  const dTime = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' })
  const rtf = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' })
  const plural = (n, w, p) => `${nf.format(n)} ${n === 1 ? w : (p || w + 's')}`
  const timers = new Set()
  cleanups.push(() => { timers.forEach(clearTimeout); timers.clear() })
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn() }, ms); timers.add(t); return t }
  const delay = (ms) => new Promise((r) => later(r, ms))
  function ago(iso) {
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000)
    if (!isFinite(s)) return ''
    if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`
    const days = Math.round((Date.parse(new Date().toISOString().slice(0, 10)) - Date.parse(dayKey(iso))) / 86400000)
    if (s < 86400 || days <= 0) return `${Math.max(1, Math.floor(s / 3600))}h`
    if (days < 7) return `${days}d`
    return dFull.format(new Date(iso)).replace(/, \d{4}$/, '')
  }
  function agoLong(iso) {
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000)
    if (!isFinite(s)) return ''
    if (s < 3600) return rtf.format(-Math.max(1, Math.floor(s / 60)), 'minute')
    const days = Math.round((Date.parse(new Date().toISOString().slice(0, 10)) - Date.parse(dayKey(iso))) / 86400000)
    if (days <= 0) return rtf.format(-Math.max(1, Math.floor(s / 3600)), 'hour')
    if (days < 30) return rtf.format(-days, 'day')
    return dFull.format(new Date(iso))
  }
  const dayKey = (iso) => String(iso || '').slice(0, 10)
  function dayLabel(k) {
    const today = new Date().toISOString().slice(0, 10)
    const y = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
    if (k === today) return 'Today'
    if (k === y) return 'Yesterday'
    const d = new Date(k + 'T12:00:00Z')
    return isNaN(d) ? 'Earlier' : dDay.format(d)
  }
  const keyOf = (id) => 'paper:' + String(id).replace(/[^A-Za-z0-9._-]/g, '_')
  const absUrl = (p) => `https://arxiv.org/abs/${p.id}`
  const pdfUrl = (p) => `https://arxiv.org/pdf/${p.id}${p.ver ? 'v' + p.ver : ''}`
  const scopeName = (k) => k === 'foryou' ? 'For you' : NAMES[k] || k
  function shortAuthors(list, n = 3) {
    const a = (list || []).map((x) => {
      const parts = String(x).trim().split(/\s+/)
      if (parts.length < 2) return x
      const last = parts.pop()
      return parts.map((p) => /^[A-Za-zÀ-ž]/.test(p) && p.length > 1 && !/\.$/.test(p) ? p[0] + '.' : p).join(' ') + ' ' + last
    })
    if (!a.length) return 'Unknown authors'
    if (a.length <= n) return a.join(', ')
    return `${a.slice(0, n).join(', ')} <span class="more">+${a.length - n}</span>`
  }

  // TeX-lite: arXiv titles/abstracts are full of inline math. Turn the common bits into Unicode
  // (Greek, operators, ^/_ as sup/sub, \mathbb) so they read like prose instead of source.
  const SYM = { alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', varrho: 'ϱ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω', times: '×', cdot: '·', pm: '±', mp: '∓', leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', sim: '∼', simeq: '≃', propto: '∝', infty: '∞', partial: '∂', nabla: '∇', sum: '∑', prod: '∏', int: '∫', to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', leftrightarrow: '↔', mapsto: '↦', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', cup: '∪', cap: '∩', forall: '∀', exists: '∃', ell: 'ℓ', hbar: 'ℏ', circ: '∘', ldots: '…', cdots: '⋯', dots: '…', langle: '⟨', rangle: '⟩', gg: '≫', ll: '≪', star: '⋆', ast: '∗', odot: '⊙', oplus: '⊕', otimes: '⊗', dagger: '†', perp: '⊥', equiv: '≡', lesssim: '≲', gtrsim: '≳', quad: ' ', qquad: ' ', prime: '′', sqrt: '√', log: 'log', ln: 'ln', exp: 'exp', max: 'max', min: 'min', sup: 'sup', inf: 'inf', lim: 'lim', det: 'det', tr: 'tr', mathrm: '', odot2: '' }
  const BB = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', E: '𝔼', P: 'ℙ', F: '𝔽' }
  function math(s) {
    s = s.replace(/\\mathbb\s*\{?\s*([A-Z])\s*\}?/g, (_, c) => BB[c] || c)
    for (let i = 0; i < 3; i++) s = s.replace(/\\(?:mathrm|mathbf|mathit|mathcal|mathsf|mathscr|mathfrak|text|textrm|textbf|textit|operatorname|boldsymbol|bm|emph|hat|tilde|bar|vec|widetilde|widehat|overline)\s*\{([^{}]*)\}/g, '$1')
    s = s.replace(/\\(?:left|right|big|Big|bigg|Bigg|displaystyle|limits)\b/g, '')
    s = s.replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, a, b) => `${a.length > 1 ? '(' + a + ')' : a}/${b.length > 1 ? '(' + b + ')' : b}`)
    s = s.replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)')
    s = s.replace(/\\([A-Za-z]+)/g, (m, n) => n in SYM ? SYM[n] : n)
    s = s.replace(/\\([%&$#_{}|])/g, '$1').replace(/\\[,;!: ]/g, ' ').replace(/\\\\/g, ' ')
    let out = esc(s)
    out = out.replace(/\^\{([^{}]*)\}/g, '<sup>$1</sup>').replace(/\^([A-Za-z0-9+\-*′∗†])/g, '<sup>$1</sup>')
      .replace(/_\{([^{}]*)\}/g, '<sub>$1</sub>').replace(/_([A-Za-z0-9+\-*])/g, '<sub>$1</sub>')
    out = out.replace(/[{}]/g, '').replace(/~/g, ' ')
    return `<span class="tx">${out}</span>`
  }
  const plain = (t) => esc(t.replace(/\\(?:emph|textit|textbf|texttt|textsc)\s*\{([^{}]*)\}/g, '$1').replace(/\\([%&_#$])/g, '$1').replace(/``|''/g, '"').replace(/---/g, '—').replace(/(\w)--(\w)/g, '$1–$2').replace(/~/g, ' '))
  function tex(raw) {
    const s = String(raw || '').replace(/\s+/g, ' ').trim()
    let out = '', i = 0, m
    const re = /\$\$?([^$]+?)\$\$?/g
    while ((m = re.exec(s))) { out += plain(s.slice(i, m.index)); out += math(m[1]); i = re.lastIndex }
    return out + plain(s.slice(i))
  }

  const linkify = (html) => html.replace(/\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:)\]]/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u.replace(/^https?:\/\//, '')}</a>`)

  // ───────────────────────── arXiv API ─────────────────────────
  let lastReq = 0
  async function arxiv(query, start, n) {
    const wait = lastReq + 3100 - Date.now()
    if (wait > 0) await delay(wait)
    lastReq = Date.now()
    const url = `${API}?search_query=${encodeURIComponent(query)}&sortBy=submittedDate&sortOrder=descending&start=${start}&max_results=${n}`
    let r
    try { r = await ctx.data.http({ url, as: 'text', cacheSeconds: 900, timeoutMs: 25000, headers: { Accept: 'application/atom+xml' } }) } catch (e) { throw new Error(e?.message || 'The request to arXiv failed.') }
    if (!r) throw new Error('No response from arXiv.')
    if (r.status === 429 || r.status === 503) throw new Error('arXiv is rate limiting requests right now. Give it a few seconds, then retry.')
    if (r.status < 200 || r.status >= 300) throw new Error(`arXiv answered ${r.status}${r.status >= 500 ? ' — its API is having trouble' : ''}.`)
    const text = typeof r.text === 'string' && r.text ? r.text : typeof r.data === 'string' ? r.data : ''
    return parseFeed(text)
  }
  function parseFeed(text) {
    if (!text || !/<feed[\s>]/.test(text)) throw new Error('arXiv sent an unreadable answer.')
    let doc
    try { doc = new DOMParser().parseFromString(text, 'application/xml') } catch { throw new Error('arXiv sent an unreadable answer.') }
    if (doc.getElementsByTagName('parsererror').length) throw new Error('arXiv sent a malformed feed.')
    const kids = (el, name) => Array.from(el.children).filter((c) => c.localName === name)
    const txt = (el, name) => (kids(el, name)[0]?.textContent || '').replace(/\s+/g, ' ').trim()
    const feed = doc.documentElement
    const total = parseInt(txt(feed, 'totalResults'), 10)
    const items = []
    for (const e of kids(feed, 'entry')) {
      const idUrl = txt(e, 'id')
      if (/api\/errors/.test(idUrl)) throw new Error('arXiv rejected the query: ' + (txt(e, 'summary') || 'invalid search'))
      const m = /abs\/(.+?)(?:v(\d+))?$/.exec(idUrl)
      if (!m) continue
      const cats = kids(e, 'category').map((c) => c.getAttribute('term')).filter(Boolean)
      const primary = kids(e, 'primary_category')[0]?.getAttribute('term') || cats[0] || ''
      items.push({
        id: m[1], ver: m[2] ? +m[2] : 1,
        title: txt(e, 'title'),
        abs: txt(e, 'summary'),
        authors: kids(e, 'author').map((a) => txt(a, 'name')).filter(Boolean),
        published: txt(e, 'published'), updated: txt(e, 'updated'),
        primary, cats: [primary, ...cats.filter((c) => c !== primary)],
        comment: txt(e, 'comment'), journal: txt(e, 'journal_ref'), doi: txt(e, 'doi')
      })
    }
    return { items, total: isFinite(total) ? total : null }
  }
  const catQuery = (fields) => fields.map((f) => 'cat:' + f).join(' OR ')
  function queryFor(key) {
    const scope = key.startsWith('s:') ? key.split('\u0001')[1] : key
    const base = scope === 'foryou' ? catQuery(ui.fields) : 'cat:' + scope
    if (!key.startsWith('s:')) return base
    const q = key.split('\u0001')[2]
    const words = q.replace(/["():\\]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 6)
    const terms = words.length > 1 ? `all:"${words.join(' ')}"` : `all:${words[0] || ''}`
    return `${terms} AND (${base})`
  }
  const curKey = () => ui.query ? `s:\u0001${ui.active}\u0001${ui.query}` : ui.active
  const feedOf = (k) => {
    if (!feeds.has(k)) feeds.set(k, { items: [], ids: new Set(), total: null, loading: false, error: null, loadedAt: 0, token: 0, done: false, scrollY: 0, baseline: null })
    return feeds.get(k)
  }

  async function loadFeed(key, { fresh = false, quiet = false } = {}) {
    const f = feedOf(key)
    if (f.loading && !fresh) return
    const token = ++f.token
    f.loading = true; f.error = null
    if (!quiet || !f.items.length) { f.items = []; f.ids = new Set(); f.done = false }
    if (key === curKey()) { renderView(); spinRefresh(true) }
    const slowT = later(() => { if (alive && f.loading && key === curKey()) app.querySelector('.slow')?.classList.add('on') }, 4500)
    try {
      let res
      try { res = await arxiv(queryFor(key), 0, PAGE) } catch (e) {
        // arXiv sometimes times out on a wide OR query while single categories still answer:
        // rebuild "For you" field by field instead of failing the whole edition.
        if (key !== 'foryou' || ui.fields.length < 2 || !alive || token !== f.token) throw e
        res = await mergeFields(f, token)
      }
      if (!alive || token !== f.token) return
      f.items = res.items; f.ids = new Set(res.items.map((p) => p.id)); f.total = res.total
      f.done = !!res.merged || res.items.length < PAGE || (res.total != null && res.items.length >= res.total)
      f.merged = !!res.merged
      f.loadedAt = Date.now()
      if (!key.startsWith('s:')) markNewBaseline(key, f)
    } catch (e) {
      if (!alive || token !== f.token) return
      f.error = e?.message || String(e)
      if (quiet && f.items.length) toast(f.error)
    } finally {
      clearTimeout(slowT); timers.delete(slowT)
      if (alive && token === f.token) {
        f.loading = false
        if (key === curKey()) { renderView(); spinRefresh(false) }
        renderRail(); updateDateline()
      }
    }
  }
  async function mergeFields(f, token) {
    const per = Math.max(6, Math.ceil(36 / ui.fields.length))
    const byId = new Map()
    let ok = 0, lastErr = null
    for (const field of ui.fields) {
      if (!alive || token !== f.token) break
      try {
        const r = await arxiv('cat:' + field, 0, per)
        ok++
        r.items.forEach((p) => { if (!byId.has(p.id)) byId.set(p.id, p) })
        // progressive: show what we have so far while the other fields arrive
        f.items = [...byId.values()].sort((a, b) => (a.published < b.published ? 1 : -1))
        f.ids = new Set(f.items.map((p) => p.id))
        if (f.items.length && curKey() === 'foryou' && ui.view === 'feed') { markNewBaseline('foryou', f); renderFeed(); renderFooter() }
      } catch (e) { lastErr = e }
    }
    if (!ok) throw lastErr || new Error('arXiv did not answer.')
    return { items: [...byId.values()].sort((a, b) => (a.published < b.published ? 1 : -1)), total: null, merged: true }
  }
  async function loadMore() {
    const key = curKey(), f = feedOf(key)
    if (f.loading || f.more || f.done || !f.items.length) return
    f.more = true; f.moreErr = null; renderFooter()
    const token = f.token
    try {
      const res = await arxiv(queryFor(key), f.items.length, PAGE)
      if (!alive || token !== f.token) return
      const fresh = res.items.filter((p) => !f.ids.has(p.id))
      fresh.forEach((p) => f.ids.add(p.id))
      const from = f.items.length
      f.items = f.items.concat(fresh)
      if (res.total != null) f.total = res.total
      f.done = !fresh.length || res.items.length < PAGE || (f.total != null && f.items.length >= f.total)
      f.more = false
      if (key === curKey()) appendRows(from)
    } catch (e) {
      if (!alive || token !== f.token) return
      f.more = false; f.moreErr = e?.message || String(e)
    }
    if (key === curKey()) renderFooter()
  }

  // "New" = submitted after the newest paper you saw last visit. First visit: everything from the
  // newest submission day counts as new, so the first edition already has something to celebrate.
  function markNewBaseline(key, f) {
    if (f.baseline == null) {
      const top = f.items[0]?.published
      f.baseline = ui.seen[key] || (top ? dayKey(top) + 'T00:00:00Z' : '')
    }
    const top = f.items[0]?.published
    if (top) {
      clearTimeout(f.seenT); timers.delete(f.seenT)
      f.seenT = later(() => { if (alive && (!ui.seen[key] || ui.seen[key] < top)) { ui.seen[key] = top; persist() } }, 2500)
    }
  }
  const isNew = (f, p) => !!(f.baseline != null && p.published && p.published > f.baseline)
  function newCountFor(field) {
    const fy = feeds.get('foryou')
    if (!fy || !fy.items.length || visited.has(field)) return 0
    return fy.items.filter((p) => p.cats.includes(field) && isNew(fy, p)).length
  }

  // ───────────────────────── rendering: header ─────────────────────────
  function renderRail() {
    const chip = (k, label, extra = '') => {
      const on = !ui.query && ui.active === k || ui.query && ui.active === k
      const n = k !== 'foryou' ? newCountFor(k) : 0
      return `<button class="chip${on ? ' on' : ''}" data-chip="${esc(k)}" ${extra}>${k === 'foryou' ? '<span class="spark"></span>' : `<span class="dot" style="background:${hue(k)}"></span>`}<span class="cl">${esc(label)}</span>${n ? `<span class="cn">${n}</span>` : ''}</button>`
    }
    const temp = ui.active !== 'foryou' && !ui.fields.includes(ui.active) ? chip(ui.active, ui.active, `title="${esc(NAMES[ui.active] || ui.active)}"`) : ''
    rail.innerHTML = chip('foryou', 'For you') + temp + ui.fields.map((f) => chip(f, f, `title="${esc(NAMES[f] || f)}"`)).join('') + `<button class="chip add" data-act="fields">${I.plus}<span class="cl">Fields</span></button>`
    const on = rail.querySelector('.chip.on')
    if (on) { const l = on.offsetLeft - 16; if (l < rail.scrollLeft || on.offsetLeft + on.offsetWidth > rail.scrollLeft + rail.clientWidth) rail.scrollTo({ left: Math.max(0, l - 40), behavior: reduced ? 'auto' : 'smooth' }) }
  }
  function updateDateline() {
    const el = $('dateline')
    if (ui.view === 'saved') { el.textContent = `${dLong.format(new Date())} · ${`${saved.size} saved`}`; return }
    const f = feeds.get(curKey())
    let tail = 'Fetching…'
    if (f && f.items.length) {
      const n = f.items.filter((p) => isNew(f, p)).length
      tail = ui.query ? plural(f.total != null ? f.total : f.items.length, 'match', 'matches') : n ? `${n} new` : 'Up to date'
    } else if (f && f.error) tail = 'Not loaded'
    el.textContent = `${dLong.format(new Date())} · ${tail}`
  }
  function updateBadge() {
    const b = $('badge'), n = [...saved.values()].filter((p) => !p.read).length
    b.textContent = n > 99 ? '99+' : n ? String(n) : ''
    b.classList.toggle('on', n > 0)
  }
  function spinRefresh(on) { app.querySelector('[data-act=refresh]')?.classList.toggle('spin-on', !!on) }

  // ───────────────────────── rendering: lists ─────────────────────────
  function skeleton(n = 4) {
    const row = () => `<div class="sk-row"><div class="sk w30"></div><div class="sk h18 w95"></div><div class="sk h18 w70"></div><div class="sk w45"></div><div class="sk w90"></div></div>`
    return `<div class="sk-lead"><div class="sk w30"></div><div class="sk h22 w95"></div><div class="sk h22 w80"></div><div class="sk w90"></div><div class="sk w85"></div><div class="sk w60"></div></div>${Array.from({ length: Math.min(n, 3) }, row).join('')}<div class="slow">arXiv can take a few seconds — still fetching…</div>`
  }
  function stateBox({ icon, title, text, actions }) {
    return `<div class="state">${icon ? `<div class="st-ic">${icon}</div>` : ''}<div class="st-t">${title}</div><div class="st-x">${text}</div><div class="st-a">${actions || ''}</div></div>`
  }
  function tags(p, max = 3) {
    const extra = p.cats.length - 1
    return `<span class="tag" style="--c:${hue(p.primary)}">${esc(p.primary)}</span>${extra > 0 ? `<span class="tagx">+${extra}</span>` : ''}`
  }
  const starBtn = (p) => `<button class="star${saved.has(p.id) ? ' on' : ''}" data-star="${esc(p.id)}" aria-label="${saved.has(p.id) ? 'Remove from' : 'Save to'} reading list">${I.mark}</button>`
  function rowHtml(p, f, i) {
    const nw = f && isNew(f, p)
    return `<article class="pp${ui.read.has(p.id) ? ' rd' : ''}" data-open="${esc(p.id)}" role="button" tabindex="0" style="--i:${Math.min(i, 10)}">
      <div class="pp-top">${tags(p)}${nw ? '<span class="new">New</span>' : ''}<span class="sp"></span><span class="ago">${esc(ago(p.published))}</span>${starBtn(p)}</div>
      <h3 class="pp-t">${tex(p.title)}</h3>
      <div class="pp-a">${shortAuthors(p.authors)}</div>
      <p class="pp-s">${tex(p.abs)}</p>
    </article>`
  }
  function leadHtml(p, f) {
    const nw = isNew(f, p)
    return `<article class="lead" data-open="${esc(p.id)}" role="button" tabindex="0">
      <div class="ld-k"><span>${ui.query ? 'Newest match' : 'Newest'}</span><span class="tag" style="--c:${hue(p.primary)}">${esc(p.primary)}</span>${nw ? '<span class="new">New</span>' : ''}<span class="sp"></span>${starBtn(p)}</div>
      <h2 class="ld-t">${tex(p.title)}</h2>
      <div class="ld-a">${shortAuthors(p.authors, 4)} · <span class="ago">${esc(agoLong(p.published))}</span></div>
      <p class="ld-s">${tex(p.abs)}</p>
      <div class="ld-f"><span class="ld-read">Read abstract</span><a class="pdfb" href="${esc(pdfUrl(p))}" target="_blank" rel="noopener" data-pdf="${esc(p.id)}">${I.pdf}<span>PDF</span></a></div>
    </article>`
  }
  function mixHtml(f) {
    if (ui.query || ui.active !== 'foryou' || ui.fields.length < 2 || f.items.length < 4) return ''
    const counts = new Map(ui.fields.map((x) => [x, 0]))
    f.items.forEach((p) => { const k = ui.fields.includes(p.primary) ? p.primary : p.cats.find((c) => counts.has(c)); if (k) counts.set(k, counts.get(k) + 1) })
    const tot = [...counts.values()].reduce((a, b) => a + b, 0) || 1
    const segs = [...counts].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
    return `<section class="mix" aria-label="Field mix"><div class="mx-h"><span>In this edition</span><span class="mx-n">${plural(f.items.length, 'paper')}</span></div>
      <div class="mx-bar">${segs.map(([k, n]) => `<span style="flex:${n};background:${hue(k)}" title="${esc(k)}"></span>`).join('')}</div>
      <div class="mx-l">${segs.map(([k, n]) => `<button class="mx-i" data-chip="${esc(k)}"><span class="dot" style="background:${hue(k)}"></span><span class="ml">${esc(shortName(k))}</span><b>${Math.round(n / tot * 100)}%</b></button>`).join('')}</div></section>`
  }
  function groupHtml(items, f, from) {
    let html = '', last = from > 1 && items[from - 1] ? dayKey(items[from - 1].published) : null
    for (let i = from; i < items.length; i++) {
      const p = items[i], k = dayKey(p.published)
      if (k !== last && !ui.query) {
        html += `<div class="day" data-day="${esc(k)}"><span>${esc(dayLabel(k))}</span><i></i><span class="dn">${dayCount(items, f, k)}</span></div>`
        last = k
      }
      html += rowHtml(p, f, i - from)
    }
    return html
  }
  function dayCount(items, f, k) {
    const n = items.filter((x, j) => j >= 1 && dayKey(x.published) === k).length
    const open = !f.done && !f.merged && dayKey(items[items.length - 1]?.published) === k
    return open ? n + '+' : String(n)
  }
  function renderFeed() {
    const key = curKey(), f = feedOf(key)
    const banner = ui.query ? `<div class="qban"><div><div class="qb-k">Search in ${esc(scopeName(ui.active))}</div><div class="qb-q">“${esc(ui.query)}”</div></div><button class="txtb" data-act="search-clear">Clear</button></div>` : ''
    if (!f.items.length) {
      if (f.error) {
        listEl.innerHTML = banner + stateBox({ icon: I.alert, title: 'Couldn’t reach arXiv', text: esc(f.error), actions: '<button class="btn pri" data-act="retry">Retry</button>' })
        return
      }
      if (f.loading || !f.loadedAt) { listEl.innerHTML = banner + skeleton(); return }
      listEl.innerHTML = banner + (ui.query
        ? stateBox({ title: 'No matching papers', text: `Nothing recent matches “${esc(ui.query)}” in ${esc(scopeName(ui.active))}. Try a broader word, or search For you.`, actions: `<button class="btn" data-act="search-clear">Clear search</button>${ui.active !== 'foryou' ? '<button class="btn pri" data-act="search-all">Search For you</button>' : ''}` })
        : stateBox({ title: 'No recent papers', text: `arXiv returned nothing for ${esc(scopeName(ui.active))}.`, actions: '<button class="btn pri" data-act="fields">Choose fields</button>' }))
      return
    }
    const tip = !ui.tip && !ui.query && ui.active === 'foryou' ? `<div class="tip"><div><b>Your daily edition.</b> We picked ${ui.fields.length} popular fields to start — tap <b>Fields</b> to follow yours.</div><button class="ib sm" data-act="tip" aria-label="Dismiss">${I.close}</button></div>` : ''
    listEl.innerHTML = banner + tip + leadHtml(f.items[0], f) + mixHtml(f) + `<div data-r="rows">${groupHtml(f.items, f, 1)}</div><div class="foot" data-r="foot"></div>`
    renderFooter()
  }
  function appendRows(from) {
    const f = feedOf(curKey()), rows = app.querySelector('[data-r=rows]')
    if (!rows) return renderFeed()
    rows.insertAdjacentHTML('beforeend', groupHtml(f.items, f, from))
    rows.querySelectorAll('.day[data-day]').forEach((d) => { const n = d.querySelector('.dn'); if (n) n.textContent = dayCount(f.items, f, d.dataset.day) })
  }
  let io = null
  function renderFooter() {
    const foot = app.querySelector('[data-r=foot]')
    if (!foot) return
    const f = feedOf(curKey())
    if (f.more || f.loading) foot.innerHTML = '<div class="spin"></div>'
    else if (f.merged) foot.innerHTML = '<div class="end">The newest from each of your fields · tap a field above for more</div>'
    else if (f.moreErr) foot.innerHTML = `<div class="ferr">${esc(f.moreErr)}</div><button class="btn" data-act="more">Retry</button>`
    else if (f.done) foot.innerHTML = `<div class="end">You’ve reached the end · <a href="https://arxiv.org/list/${esc(ui.active === 'foryou' ? ui.fields[0] : ui.active)}/new" target="_blank" rel="noopener">Browse on arXiv</a></div>`
    else foot.innerHTML = '<button class="btn" data-act="more">Load more papers</button>'
    if (!io && 'IntersectionObserver' in window) {
      io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) loadMore() }, { root: scroller, rootMargin: '0px 0px 400px 0px' })
      cleanups.push(() => io.disconnect())
    }
    if (io) { io.disconnect(); if (!f.done && !f.moreErr) io.observe(foot) }
  }
  function renderSaved() {
    if (!savedReady && !savedError) { listEl.innerHTML = skeleton(3).replace(/<div class="slow">.*?<\/div>/, ''); return }
    if (savedError && !saved.size) { listEl.innerHTML = stateBox({ icon: I.alert, title: 'Couldn’t open your reading list', text: esc(savedError), actions: '<button class="btn pri" data-act="retry-saved">Retry</button>' }); return }
    if (!saved.size) {
      listEl.innerHTML = stateBox({ icon: `<span class="st-mark">${I.mark}</span>`, title: 'Your reading list is empty', text: 'Tap the bookmark on any paper to keep it here — with its abstract, ready offline.', actions: '<button class="btn pri" data-act="back">Browse papers</button>' })
      return
    }
    const list = [...saved.values()].sort((a, b) => (a.read - b.read) || (b.savedAt - a.savedAt))
    const unread = list.filter((p) => !p.read).length
    listEl.innerHTML = `<div class="svsum"><div class="sv-n"><b>${unread}</b> to read</div><div class="sv-x">${list.length - unread ? plural(list.length - unread, 'paper') + ' finished' : 'None finished yet'}</div></div>` +
      list.map((p, i) => `<article class="pp sv${p.read ? ' rd' : ''}" data-open="${esc(p.id)}" role="button" tabindex="0" style="--i:${Math.min(i, 10)}">
        <div class="pp-top">${tags(p)}${p.read ? '<span class="done">Read</span>' : '<span class="unr"></span>'}<span class="sp"></span><span class="ago">saved ${esc(ago(new Date(p.savedAt).toISOString()))}</span>${starBtn(p)}</div>
        <h3 class="pp-t">${tex(p.title)}</h3><div class="pp-a">${shortAuthors(p.authors)}</div></article>`).join('')
  }
  function renderView() {
    app.classList.toggle('v-saved', ui.view === 'saved')
    app.classList.toggle('v-search', ui.searchOpen)
    if (ui.view === 'saved') renderSaved(); else renderFeed()
    updateDateline()
  }

  // ───────────────────────── sheet ─────────────────────────
  let sheetMode = null, cur = null
  function openSheet(mode) {
    sheetMode = mode
    app.classList.toggle('sh-fields', mode === 'fields')
    layer.classList.add('open'); layer.setAttribute('aria-hidden', 'false')
    sheet.style.transform = ''
    shScroll.scrollTop = 0
  }
  function closeSheet() {
    if (!sheetMode) return
    const was = sheetMode
    sheetMode = null; cur = null
    layer.classList.remove('open'); layer.setAttribute('aria-hidden', 'true')
    sheet.style.transform = ''
    if (was === 'fields') applyFields()
  }
  function findPaper(id) {
    for (const f of feeds.values()) { const p = f.items.find((x) => x.id === id); if (p) return p }
    return saved.get(id) || null
  }
  function openPaper(id) {
    const p = findPaper(id)
    if (!p) return
    cur = p
    if (!ui.read.has(p.id)) { ui.read.add(p.id); persist() }
    app.querySelectorAll(`[data-open="${CSS.escape(p.id)}"]`).forEach((el) => el.classList.add('rd'))
    const s = saved.get(p.id)
    if (s && !s.read) { s.read = true; putSaved(s).catch(() => {}); updateBadge() }
    $('shcap').innerHTML = `<span class="mono">arXiv:${esc(p.id)}</span>`
    syncSheetSave()
    const many = p.authors.length > 14
    const auth = (list) => list.map((a) => `<span>${esc(a)}</span>`).join(', ')
    const updated = p.updated && p.updated.slice(0, 10) !== p.published.slice(0, 10)
    shBody.innerHTML = `<article class="rdr">
      <div class="rd-k">${p.cats.map((c, i) => `<span class="tag${i ? ' ghost' : ''}" style="--c:${hue(c)}">${esc(c)}</span>`).slice(0, 4).join('')}${p.cats.length > 4 ? `<span class="tagx">+${p.cats.length - 4}</span>` : ''}</div>
      <h2 class="rd-t">${tex(p.title)}</h2>
      <div class="rd-au" data-r="au">${auth(many ? p.authors.slice(0, 10) : p.authors)}${many ? ` <button class="lnk" data-act="authors">and ${p.authors.length - 10} more</button>` : ''}</div>
      <div class="rd-d">Submitted ${esc(dFull.format(new Date(p.published)))}, ${esc(dTime.format(new Date(p.published)))} · ${esc(agoLong(p.published))}${updated ? `<br>Revised ${esc(dFull.format(new Date(p.updated)))} (v${p.ver})` : ''}</div>
      <div class="rd-cta"><a class="btn pri" href="${esc(pdfUrl(p))}" target="_blank" rel="noopener">${I.pdf}<span>Read PDF</span></a><a class="btn" href="${esc(absUrl(p))}" target="_blank" rel="noopener"><span>arXiv page</span>${I.ext}</a></div>
      <h4 class="rd-h">Abstract</h4>
      <p class="rd-abs">${tex(p.abs)}</p>
      ${p.comment || p.journal || p.doi ? `<dl class="rd-dl">${p.comment ? `<div><dt>Comments</dt><dd>${linkify(tex(p.comment))}</dd></div>` : ''}${p.journal ? `<div><dt>Journal</dt><dd>${esc(p.journal)}</dd></div>` : ''}${p.doi ? `<div><dt>DOI</dt><dd><a href="https://doi.org/${esc(p.doi)}" target="_blank" rel="noopener">${esc(p.doi)}</a></dd></div>` : ''}</dl>` : ''}
      <h4 class="rd-h">Listed in</h4>
      <div class="rd-cats">${p.cats.map((c) => `<button class="rc" data-follow="${esc(c)}"><span class="dot" style="background:${hue(c)}"></span><span class="rc-t"><b>${esc(c)}</b><span>${esc(NAMES[c] || 'arXiv category')}</span></span><span class="rc-s">${ui.fields.includes(c) ? 'Open' : NAMES[c] ? 'Follow' : 'Open'}</span></button>`).join('')}</div>
    </article>`
    openSheet('paper')
  }
  function syncSheetSave() {
    const b = $('shsave')
    if (!b || !cur) return
    const on = saved.has(cur.id)
    b.classList.toggle('on', on)
    b.setAttribute('aria-label', on ? 'Remove from reading list' : 'Save to reading list')
  }

  let draftFields = null, fieldFilter = ''
  function openFields() {
    draftFields = ui.fields.slice(); fieldFilter = ''
    $('shcap').innerHTML = '<span>Fields you follow</span>'
    shBody.innerHTML = `<div class="fs"><div class="sbox fsq">${I.search}<input data-r="fq" type="search" inputmode="search" enterkeyhint="done" autocomplete="off" placeholder="Filter, e.g. quantum or cs.CV" aria-label="Filter fields"></div><div data-r="fl"></div></div><div class="fs-done"><button class="btn pri wide" data-act="close">Done</button></div>`
    renderFieldList()
    const fq = $('fq')
    fq.addEventListener('input', () => { fieldFilter = fq.value.trim().toLowerCase(); renderFieldList() })
    fq.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); fq.blur() } })
    openSheet('fields')
  }
  function renderFieldList() {
    const fl = $('fl')
    if (!fl) return
    const q = fieldFilter
    let html = `<div class="fs-n"><b>${draftFields.length}</b> of ${MAX_FIELDS} followed · they make up <i>For you</i></div>`
    let any = false
    for (const [gName, arch, cats] of GROUPS) {
      const rows = Object.entries(cats).filter(([c, n]) => !q || c.toLowerCase().includes(q) || n.toLowerCase().includes(q) || gName.toLowerCase().includes(q))
      if (!rows.length) continue
      any = true
      html += `<h4 class="fs-g"><span class="dot" style="background:${hue(arch === 'physics' ? 'physics' : arch)}"></span>${esc(gName)}</h4><div class="fs-list">` + rows.map(([c, n]) => {
        const on = draftFields.includes(c)
        return `<button class="fo${on ? ' on' : ''}" data-tog="${esc(c)}" aria-pressed="${on}"><span class="fo-t"><b>${esc(n)}</b><span class="mono">${esc(c)}</span></span><span class="fo-c">${on ? I.check : ''}</span></button>`
      }).join('') + '</div>'
    }
    if (!any) html += `<div class="fs-none">No field matches “${esc(q)}”.</div>`
    fl.innerHTML = html
  }
  function toggleDraft(c, btn) {
    const i = draftFields.indexOf(c)
    if (i >= 0) {
      if (draftFields.length === 1) { toast('Keep at least one field.'); return }
      draftFields.splice(i, 1)
    } else {
      if (draftFields.length >= MAX_FIELDS) { toast(`You can follow up to ${MAX_FIELDS} fields.`); return }
      draftFields.push(c)
    }
    const on = draftFields.includes(c)
    btn.classList.toggle('on', on); btn.setAttribute('aria-pressed', String(on))
    btn.querySelector('.fo-c').innerHTML = on ? I.check : ''
    if (on && !reduced) { btn.classList.remove('pop'); void btn.offsetWidth; btn.classList.add('pop') }
    const n = app.querySelector('.fs-n b'); if (n) n.textContent = String(draftFields.length)
  }
  function applyFields() {
    if (!draftFields) return
    const next = draftFields; draftFields = null
    const changed = next.length !== ui.fields.length || next.some((x, i) => x !== ui.fields[i])
    if (!changed) return
    ui.fields = next
    if (ui.active !== 'foryou' && !ui.fields.includes(ui.active)) ui.active = 'foryou'
    feeds.delete('foryou'); delete ui.seen.foryou
    for (const k of [...feeds.keys()]) if (k.startsWith('s:')) feeds.delete(k)
    ui.tip = true
    persist(); renderRail()
    if (ui.view === 'feed') loadFeed(curKey())
  }
  function follow(c) {
    closeSheet()
    if (!ui.fields.includes(c)) {
      if (ui.fields.length >= MAX_FIELDS) { toast(`You already follow ${MAX_FIELDS} fields — remove one in Fields.`); return }
      if (!NAMES[c]) { setScope(c, true); return }
      ui.fields = ui.fields.concat(c)
      feeds.delete('foryou'); delete ui.seen.foryou
      toast(`Following ${NAMES[c] || c}`)
    }
    setScope(c)
  }

  // ───────────────────────── reading list ─────────────────────────
  async function loadSaved() {
    savedError = null
    try {
      const rows = await ctx.store.list()
      if (!alive) return
      saved.clear()
      for (const r of rows || []) {
        const v = r?.value
        if (String(r?.key || '').startsWith('paper:') && v && v.id && v.title) saved.set(v.id, v)
      }
      savedReady = true
    } catch (e) {
      if (!alive) return
      savedError = e?.message || 'The reading list could not be loaded.'
    }
    updateBadge()
    if (ui.view === 'saved') renderView()
    else syncStars()
  }
  const putSaved = (p) => Promise.resolve().then(() => ctx.store.put(keyOf(p.id), p))
  function slim(p) {
    return { id: p.id, ver: p.ver, title: String(p.title).slice(0, 400), authors: p.authors.slice(0, 60), abs: String(p.abs).slice(0, 3000), cats: p.cats.slice(0, 8), primary: p.primary, published: p.published, updated: p.updated, comment: String(p.comment || '').slice(0, 300), journal: String(p.journal || '').slice(0, 300), doi: p.doi || '', savedAt: Date.now(), read: false }
  }
  async function toggleSave(p, btn) {
    if (!p) return
    if (!savedReady && savedError) { toast('Couldn’t open your reading list. Tap the bookmark icon to retry.'); return }
    if (saved.has(p.id)) {
      const old = saved.get(p.id)
      saved.delete(p.id); syncStars(); updateBadge()
      if (ui.view === 'saved') renderView()
      try { await ctx.store.delete(keyOf(p.id)) } catch (e) { saved.set(p.id, old); syncStars(); updateBadge(); if (ui.view === 'saved') renderView(); toast('Couldn’t remove it: ' + (e?.message || 'store error')); return }
      toast('Removed from reading list', 'Undo', async () => {
        saved.set(old.id, old); syncStars(); updateBadge(); if (ui.view === 'saved') renderView()
        try { await putSaved(old) } catch (e) { saved.delete(old.id); syncStars(); updateBadge(); toast('Couldn’t restore it: ' + (e?.message || 'store error')) }
      })
    } else {
      const rec = slim(p)
      if (ui.read.has(p.id) && sheetMode === 'paper' && cur?.id === p.id) rec.read = false
      saved.set(p.id, rec); syncStars(); updateBadge(); bump(btn)
      try { await putSaved(rec) } catch (e) { saved.delete(p.id); syncStars(); updateBadge(); toast('Couldn’t save it: ' + (e?.message || 'store error')); return }
      toast('Saved to reading list')
    }
  }
  function syncStars() {
    app.querySelectorAll('[data-star]').forEach((b) => {
      const on = saved.has(b.dataset.star)
      b.classList.toggle('on', on)
      b.setAttribute('aria-label', on ? 'Remove from reading list' : 'Save to reading list')
    })
    syncSheetSave()
  }
  function bump(btn) {
    const b = $('badge')
    if (!reduced) { b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump') }
    if (btn && !reduced) { btn.classList.remove('pop'); void btn.offsetWidth; btn.classList.add('pop') }
  }

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0, toastFn = null
  function toast(msg, action, fn) {
    clearTimeout(toastT)
    toastFn = fn || null
    toastEl.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="tb" data-act="toast">${esc(action)}</button>` : ''}`
    toastEl.classList.add('on')
    toastT = setTimeout(() => { toastEl.classList.remove('on'); toastFn = null }, action ? 4500 : 2400)
  }
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── navigation ─────────────────────────
  function saveScroll() { const f = feeds.get(curKey()); if (f && ui.view === 'feed') f.scrollY = scroller.scrollTop }
  function setScope(k, temp) {
    if (!temp && k !== 'foryou' && !ui.fields.includes(k)) return
    saveScroll()
    ui.active = k; ui.query = ''; ui.view = 'feed'
    if (ui.searchOpen) closeSearch(true)
    if (k !== 'foryou') visited.add(k)
    persist(); renderRail()
    const f = feedOf(curKey())
    if (!f.loadedAt && !f.loading || f.error && !f.items.length) loadFeed(curKey())
    else if (f.loadedAt && Date.now() - f.loadedAt > 20 * 60000) loadFeed(curKey(), { quiet: true })
    renderView()
    scroller.scrollTop = f.scrollY || 0
  }
  function showSaved() { saveScroll(); ui.view = 'saved'; persist(); renderView(); scroller.scrollTop = 0; if (!savedReady) loadSaved() }
  function backToFeed() { ui.view = 'feed'; persist(); renderView(); const f = feeds.get(curKey()); scroller.scrollTop = f?.scrollY || 0; if (!f?.loadedAt && !f?.loading) loadFeed(curKey()) }
  function openSearch() {
    if (ui.view === 'saved') { ui.view = 'feed'; persist() }
    ui.searchOpen = true; renderView()
    qInput.value = ui.query
    renderSuggest()
    later(() => { try { qInput.focus({ preventScroll: true }) } catch {} }, 60)
  }
  function closeSearch(silent) {
    ui.searchOpen = false
    qInput.blur()
    if (!silent) { saveScroll(); ui.query = ''; renderRail(); renderView(); scroller.scrollTop = feeds.get(curKey())?.scrollY || 0 }
    else app.classList.remove('v-search')
  }
  function renderSuggest() {
    if (ui.query || feeds.get(curKey())?.loading) return
    if (!app.querySelector('.sugg')) listEl.insertAdjacentHTML('afterbegin', `<div class="sugg"><div class="sg-h">Try a search in ${esc(scopeName(ui.active))}</div><div class="sg-l">${suggestions().map((s) => `<button class="sg" data-sugg="${esc(s)}">${esc(s)}</button>`).join('')}</div></div>`)
  }
  function suggestions() {
    const arch = [...new Set((ui.active === 'foryou' ? ui.fields : [ui.active]).map(archOf))]
    const out = []
    for (let r = 0; out.length < 6 && r < 5; r++) for (const a of arch) { const w = (SUGGEST[a] || [])[r]; if (w && !out.includes(w) && out.length < 6) out.push(w) }
    return out.length ? out : SUGGEST.cs.slice(0, 4)
  }
  function runSearch(q) {
    q = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 80)
    if (!q) return
    saveScroll()
    ui.query = q; qInput.value = q; qInput.blur()
    renderRail()
    const f = feedOf(curKey())
    if (!f.loadedAt || f.error) loadFeed(curKey())
    renderView(); scroller.scrollTop = 0
  }

  // ───────────────────────── events ─────────────────────────
  app.addEventListener('click', (e) => {
    const star = e.target.closest('[data-star]')
    if (star) { e.preventDefault(); e.stopPropagation(); return toggleSave(findPaper(star.dataset.star), star) }
    if (e.target.closest('[data-pdf]')) { const id = e.target.closest('[data-pdf]').dataset.pdf; if (!ui.read.has(id)) { ui.read.add(id); persist() } return }
    if (e.target.closest('a')) return
    const chip = e.target.closest('[data-chip]')
    if (chip) return setScope(chip.dataset.chip)
    const tog = e.target.closest('[data-tog]')
    if (tog) return toggleDraft(tog.dataset.tog, tog)
    const fol = e.target.closest('[data-follow]')
    if (fol) return follow(fol.dataset.follow)
    const sg = e.target.closest('[data-sugg]')
    if (sg) return runSearch(sg.dataset.sugg)
    const a = e.target.closest('[data-act]')
    if (a) {
      const act = a.dataset.act
      if (act === 'refresh') { if (ui.view === 'saved') { loadSaved() } else loadFeed(curKey(), { fresh: true, quiet: !!feedOf(curKey()).items.length }) }
      else if (act === 'retry') loadFeed(curKey(), { fresh: true })
      else if (act === 'retry-saved') { savedError = null; renderView(); loadSaved() }
      else if (act === 'more') { const f = feedOf(curKey()); f.moreErr = null; loadMore() }
      else if (act === 'saved') ui.view === 'saved' ? backToFeed() : showSaved()
      else if (act === 'back') backToFeed()
      else if (act === 'tip') { ui.tip = true; persist(); a.closest('.tip')?.remove() }
      else if (act === 'fields') openFields()
      else if (act === 'close') closeSheet()
      else if (act === 'sheet-save') { if (cur) toggleSave(cur, a) }
      else if (act === 'authors') { const au = $('au'); if (au && cur) au.innerHTML = cur.authors.map((x) => `<span>${esc(x)}</span>`).join(', ') }
      else if (act === 'search') ui.searchOpen ? closeSearch() : openSearch()
      else if (act === 'search-cancel') closeSearch()
      else if (act === 'search-clear') closeSearch()
      else if (act === 'search-all') { const q = ui.query; ui.active = 'foryou'; persist(); runSearch(q) }
      else if (act === 'toast') { const fn = toastFn; toastFn = null; toastEl.classList.remove('on'); fn && fn() }
      return
    }
    const open = e.target.closest('[data-open]')
    if (open) openPaper(open.dataset.open)
  })
  app.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-open]')) { e.preventDefault(); openPaper(e.target.dataset.open) }
  })
  qInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runSearch(qInput.value) } else if (e.key === 'Escape') closeSearch() })
  const onKey = (e) => { if (e.key === 'Escape' && sheetMode) closeSheet() }
  window.addEventListener('keydown', onKey)
  cleanups.push(() => window.removeEventListener('keydown', onKey))

  // swipe the sheet down to dismiss (from the grab bar, or from content scrolled to the top)
  let drag = null
  const dStart = (y, fromTop) => { drag = { y0: y, dy: 0, fromTop, t0: performance.now(), on: false } }
  function dMove(y, ev) {
    if (!drag) return
    const dy = y - drag.y0
    if (!drag.on) {
      if (dy > 6 && (drag.fromTop || shScroll.scrollTop <= 0)) { drag.on = true; sheet.classList.add('drag') }
      else if (dy < -4) { drag = null; return } else return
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
    if (d.dy > 120 || v > 0.6) closeSheet(); else sheet.style.transform = ''
  }
  $('shtop').addEventListener('touchstart', (e) => dStart(e.touches[0].clientY, true), { passive: true })
  shScroll.addEventListener('touchstart', (e) => { if (shScroll.scrollTop <= 0 && !e.target.closest('input')) dStart(e.touches[0].clientY, false) }, { passive: true })
  sheet.addEventListener('touchmove', (e) => dMove(e.touches[0].clientY, e), { passive: false })
  sheet.addEventListener('touchend', dEnd)
  sheet.addEventListener('touchcancel', dEnd)

  // ───────────────────────── lifecycle ─────────────────────────
  let tick = 0
  const startTick = () => { clearInterval(tick); tick = setInterval(() => { if (!ctx.paused) updateDateline() }, 60000) }
  startTick()
  cleanups.push(() => clearInterval(tick))
  cleanups.push(ctx.onPause?.(() => clearInterval(tick)))
  cleanups.push(ctx.onResume?.(() => {
    startTick(); updateDateline()
    const f = feeds.get(curKey())
    if (ui.view === 'feed' && f?.loadedAt && Date.now() - f.loadedAt > 30 * 60000) loadFeed(curKey(), { quiet: true })
  }))

  renderRail()
  renderView()
  updateBadge()
  const savedP = loadSaved()
  const feedP = ui.view === 'feed' ? loadFeed(curKey()) : Promise.resolve()
  await Promise.all([savedP, feedP]).catch(() => {})

  // ───────────────────────── styles ─────────────────────────
  function css() {
    return `
#root.axd{overflow:hidden!important;padding:0!important;padding-bottom:0!important;background:var(--bg,transparent)}
#axd-app{--f:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;--s:ui-serif,"New York","Iowan Old Style","Source Serif Pro",Charter,Georgia,serif;--m:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;
  position:relative;height:100%;min-height:0!important;display:flex;flex-direction:column;overflow:hidden!important;background:var(--bg);color:var(--tx);max-width:none!important;
  font:15px/1.42 var(--f);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;font-variant-numeric:tabular-nums}
#axd-app *{box-sizing:border-box}
#axd-app .mono{font-family:var(--m);letter-spacing:-.01em}
#axd-app button{font-family:inherit;color:inherit;border:0;background:none;padding:0;margin:0;min-width:0;min-height:0;font-size:inherit;line-height:inherit;overflow-wrap:normal;cursor:pointer;-webkit-user-select:none;user-select:none;text-align:inherit}
#axd-app a{color:inherit}
#axd-app svg{max-height:none!important;flex-shrink:0}
#axd-app h2,#axd-app h3,#axd-app h4,#axd-app p{margin:0;overflow-wrap:break-word}
#axd-app .tx{font-family:var(--s);font-style:italic;white-space:normal}
#axd-app sup,#axd-app sub{font-size:.72em;line-height:0}
/* header */
#axd-app .hd{flex-shrink:0;padding:12px 16px 0;position:relative;z-index:2;background:var(--bg);border-bottom:1px solid transparent;transition:border-color .2s}
#axd-app.scrolled .hd{border-bottom-color:var(--hair);box-shadow:0 8px 18px -14px rgba(60,30,10,.35)}
#axd-app.dark.scrolled .hd{box-shadow:none}
#axd-app .mast{display:flex;align-items:center;gap:4px;min-height:52px;padding-bottom:10px;border-bottom:3px double var(--hair)}
#axd-app .logo{width:40px;height:40px;border-radius:12px;background:var(--ac);color:var(--ac-ink);display:flex;align-items:center;justify-content:center;font:italic 600 27px/1 var(--s);flex-shrink:0;margin-right:8px;box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 30%,transparent);padding-bottom:4px}
#axd-app.dark .logo{box-shadow:none}
#axd-app .mast-t{flex:1;min-width:0}
#axd-app .title{font:600 24px/1.05 var(--s);letter-spacing:-.02em;white-space:nowrap}
#axd-app .title i{color:var(--ac);font-weight:500}
#axd-app .dateline{font:600 10.5px/1.2 var(--f);letter-spacing:.08em;text-transform:uppercase;color:var(--mu);margin-top:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#axd-app .ib{position:relative;width:44px;height:44px;min-width:44px!important;min-height:44px!important;border-radius:14px;display:flex;align-items:center;justify-content:center;color:var(--tx);transition:transform .15s,background .2s;flex-shrink:0}
#axd-app .ib.sm{width:36px;height:36px;min-width:36px!important;min-height:36px!important;border-radius:11px;color:var(--mu)}
#axd-app .ib:active{transform:scale(.9);background:var(--sf2)}
#axd-app .ib.spin-on svg{animation:axspin .8s linear infinite}
#axd-app .ib.on,#axd-app.v-saved [data-act=saved],#axd-app.v-search [data-act=search]{color:var(--ac)}
#axd-app .ib.on .bm,#axd-app.v-saved [data-act=saved] .bm{fill:currentColor}
#axd-app.v-saved [data-act=refresh]{opacity:.4}
#axd-app .badge{position:absolute;top:4px;right:2px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--ac);color:var(--ac-ink);font-size:10.5px;font-weight:800;line-height:18px;text-align:center;transform:scale(0);transition:transform .25s cubic-bezier(.3,1.6,.5,1);box-shadow:0 0 0 2px var(--bg)}
#axd-app .badge.on{transform:scale(1)}
#axd-app .badge.bump{animation:axbump .42s}
#axd-app .srch{display:none;align-items:center;gap:8px;margin-top:10px}
#axd-app.v-search .srch{display:flex;animation:axdrop .25s ease-out}
#axd-app .sbox{flex:1;min-width:0;display:flex;align-items:center;gap:8px;height:44px;padding:0 12px;border-radius:14px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--mu)}
#axd-app .sbox input{flex:1;min-width:0;height:42px;min-height:0!important;border:0;outline:0;background:transparent;color:var(--tx);font:16px var(--f)!important;padding:0;-webkit-appearance:none;appearance:none}
#axd-app .sbox input::-webkit-search-cancel-button{display:none}
#axd-app .sbox:focus-within{box-shadow:0 0 0 2px var(--ac-line),var(--shadow)}
#axd-app .txtb{height:44px;min-height:44px!important;padding:0 6px;font-size:15px!important;font-weight:600;color:var(--ac);white-space:nowrap;flex-shrink:0}
#axd-app .rail{display:flex;gap:8px;overflow-x:auto;overflow-y:hidden;margin:10px -16px 0;padding:2px 16px 12px;scrollbar-width:none;-webkit-overflow-scrolling:touch;touch-action:pan-x;max-width:none!important;width:calc(100% + 32px)}
#axd-app .rail::-webkit-scrollbar{display:none}
#axd-app .chip{flex:0 0 auto;display:flex;align-items:center;gap:7px;height:36px!important;min-height:36px!important;padding:0 13px;border-radius:18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font:600 13.5px/1 var(--m)!important;letter-spacing:-.02em;white-space:nowrap;color:var(--tx);transition:transform .14s,background .2s,color .2s;max-width:none!important}
#axd-app .chip:first-child{font-family:var(--f)!important;letter-spacing:0}
#axd-app .chip:active{transform:scale(.94)}
#axd-app .chip.on{background:var(--tx);color:var(--bg);border-color:transparent;box-shadow:none}
#axd-app .chip .dot{width:8px;height:8px;border-radius:50%}
#axd-app .chip .spark{width:9px;height:9px;border-radius:2px;background:var(--ac);transform:rotate(45deg)}
#axd-app .chip .cn{min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--ac);color:var(--ac-ink);font:700 10.5px/18px var(--f);text-align:center}
#axd-app .chip.add{font-family:var(--f)!important;letter-spacing:0;color:var(--ac);background:transparent;border:1.5px dashed var(--ac-line);box-shadow:none;gap:4px}
#axd-app.v-saved .rail,#axd-app.v-saved .srch{display:none}
#axd-app .svhead{display:none;align-items:center;gap:6px;height:48px;margin:8px 0 6px}
#axd-app.v-saved .svhead{display:flex}
#axd-app .back{display:flex;align-items:center;gap:2px;height:40px!important;min-height:40px!important;padding:0 12px 0 6px;border-radius:12px;background:var(--sf2);font-size:14px!important;font-weight:650;color:var(--ac)}
#axd-app .back:active{transform:scale(.95)}
#axd-app .svtitle{font:600 19px var(--s);margin-left:6px}
/* list */
#axd-app .scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:4px 16px max(24px,env(safe-area-inset-bottom))}
#axd-app .tag{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:6px;font:700 11px/1 var(--m);letter-spacing:-.01em;color:var(--c);background:color-mix(in srgb,var(--c) 13%,transparent);white-space:nowrap}
#axd-app .tag.ghost{background:transparent;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--c) 40%,transparent)}
#axd-app .tagx{font:600 11px var(--m);color:var(--mu2);white-space:nowrap}
#axd-app .new{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:5px;background:var(--ac);color:var(--ac-ink);font:800 9.5px/1 var(--f);letter-spacing:.07em;text-transform:uppercase}
#axd-app .sp{flex:1}
#axd-app .ago{font-size:12.5px;color:var(--mu);white-space:nowrap}
#axd-app .star{width:40px;height:40px;min-width:40px!important;min-height:40px!important;margin:-10px -10px -10px -2px;border-radius:12px;display:flex;align-items:center;justify-content:center;color:var(--mu2);transition:transform .15s,color .2s}
#axd-app .star:active{transform:scale(.85)}
#axd-app .star.on{color:var(--ac)}
#axd-app .star.on .bm,#axd-app [data-r=shsave].on .bm{fill:currentColor}
#axd-app [data-r=shsave].on{color:var(--ac)}
#axd-app .pop{animation:axpop .45s cubic-bezier(.3,1.6,.5,1)}
#axd-app .tip{display:flex;align-items:center;gap:8px;padding:10px 6px 10px 14px;margin:2px 0 12px;border-radius:16px;background:var(--ac-soft);border:1px solid var(--ac-line);font-size:13.5px;line-height:1.4;animation:axin .4s both}
#axd-app .tip>div{flex:1;min-width:0}
#axd-app .lead{display:block;position:relative;padding:16px 18px 14px;margin:2px 0 14px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;cursor:pointer;transition:transform .16s;animation:axin .5s cubic-bezier(.2,.8,.3,1) both}
#axd-app .lead::before{content:"";position:absolute;left:0;right:0;top:0;height:4px;background:linear-gradient(90deg,var(--ac),color-mix(in srgb,var(--ac) 40%,#e8a33c))}
#axd-app .lead:active{transform:scale(.98)}
#axd-app .ld-k{display:flex;align-items:center;gap:8px;min-height:24px}
#axd-app .ld-k>span:first-child{font:800 10.5px/1 var(--f);letter-spacing:.12em;text-transform:uppercase;color:var(--ac)}
#axd-app .ld-t{font:600 22px/1.2 var(--s);letter-spacing:-.015em;margin:10px 0 8px;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
#axd-app .ld-a{font-size:13px;color:var(--mu)}
#axd-app .ld-s{margin-top:10px;font-size:14.5px;line-height:1.5;color:color-mix(in srgb,var(--tx) 84%,var(--bg));display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;overflow:hidden}
#axd-app .ld-f{display:flex;align-items:center;justify-content:space-between;margin-top:12px;padding-top:10px;border-top:1px solid var(--hair)}
#axd-app .ld-read{font-weight:650;font-size:14px;color:var(--ac)}
#axd-app .ld-read::after{content:" →"}
#axd-app .pdfb{display:flex;align-items:center;gap:6px;height:40px;padding:0 14px;border-radius:12px;background:var(--sf2);text-decoration:none;font-weight:700;font-size:13px;letter-spacing:.04em;color:var(--tx)}
#axd-app .pdfb:active{transform:scale(.95)}
#axd-app .more{color:var(--mu2);font-weight:600}
#axd-app .mix{margin:0 0 6px;padding:14px 14px 10px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:axin .5s .05s both}
#axd-app .mx-h{display:flex;justify-content:space-between;font:700 10.5px/1 var(--f);letter-spacing:.1em;text-transform:uppercase;color:var(--mu)}
#axd-app .mx-n{letter-spacing:.04em}
#axd-app .mx-bar{display:flex;gap:3px;height:10px;margin:11px 0 8px}
#axd-app .mx-bar span{border-radius:4px;min-width:6px;transform-origin:left;animation:axgrow .7s cubic-bezier(.2,.8,.3,1) both}
#axd-app .mx-l{display:grid;grid-template-columns:1fr 1fr;gap:0 12px}
#axd-app .mx-i{display:flex;align-items:center;gap:6px;min-width:0;height:34px!important;min-height:34px!important;font-size:12.5px!important;color:var(--mu);white-space:nowrap}
#axd-app .mx-i .ml{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
#axd-app .mx-i b{color:var(--tx);font-weight:700}
#axd-app .mx-i .dot,#axd-app .rc .dot,#axd-app .fs-g .dot{width:8px;height:8px;border-radius:50%;flex-shrink:0}
#axd-app .day{display:flex;align-items:center;gap:10px;margin:18px 2px 8px;font:600 15px var(--s);font-style:italic;color:var(--tx)}
#axd-app .day i{flex:1;height:1px;background:var(--hair)}
#axd-app .dn{font:700 11px var(--f);font-style:normal;color:var(--mu);letter-spacing:.04em}
#axd-app .pp{display:block;position:relative;padding:13px 16px 14px;margin-bottom:10px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);cursor:pointer;transition:transform .15s,opacity .3s;animation:axin .45s cubic-bezier(.2,.8,.3,1) both;animation-delay:calc(var(--i,0) * 35ms)}
#axd-app .pp:active{transform:scale(.98)}
#axd-app .pp-top{display:flex;align-items:center;gap:7px;min-height:22px}
#axd-app .pp-t{font:600 17px/1.26 var(--s);letter-spacing:-.01em;margin:8px 0 5px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
#axd-app .pp.rd .pp-t{color:var(--mu)}
#axd-app .pp-a{font-size:12.5px;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#axd-app .pp-s{margin-top:6px;font-size:13.5px;line-height:1.45;color:color-mix(in srgb,var(--tx) 70%,var(--bg));display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#axd-app .pp.sv{padding-bottom:12px}
#axd-app .unr{width:8px;height:8px;border-radius:50%;background:var(--ac)}
#axd-app .done{font:700 10.5px var(--f);letter-spacing:.06em;text-transform:uppercase;color:var(--mu2)}
#axd-app .svsum{display:flex;align-items:baseline;justify-content:space-between;margin:6px 2px 12px}
#axd-app .sv-n{font:500 17px var(--s)}
#axd-app .sv-n b{font:600 30px var(--s);color:var(--ac);margin-right:4px}
#axd-app .sv-x{font-size:13px;color:var(--mu)}
#axd-app .qban{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 8px 10px 14px;margin:2px 0 12px;border-radius:16px;background:var(--sf2)}
#axd-app .qb-k{font:700 10.5px var(--f);letter-spacing:.08em;text-transform:uppercase;color:var(--mu)}
#axd-app .qb-q{font:600 17px var(--s);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#axd-app .qban>div{min-width:0}
#axd-app .sugg{margin:2px 0 14px}
#axd-app .sg-h{font:700 10.5px var(--f);letter-spacing:.08em;text-transform:uppercase;color:var(--mu);margin:0 2px 8px}
#axd-app .sg-l{display:flex;flex-wrap:wrap;gap:8px}
#axd-app .sg{height:36px!important;min-height:36px!important;padding:0 14px;border-radius:18px;background:var(--ac-soft);color:var(--ac);font-size:14px!important;font-weight:600;white-space:nowrap}
#axd-app .sg:active{transform:scale(.95)}
#axd-app .foot{display:flex;flex-direction:column;align-items:center;gap:10px;padding:8px 0 4px;min-height:60px}
#axd-app .end{font-size:12.5px;color:var(--mu);text-align:center}
#axd-app .end a{color:var(--ac);font-weight:600;text-decoration:none}
#axd-app .ferr{font-size:13px;color:var(--mu);text-align:center;max-width:300px}
#axd-app .spin{width:24px;height:24px;border-radius:50%;border:2.5px solid var(--hair);border-top-color:var(--ac);animation:axspin .8s linear infinite;margin:10px}
#axd-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:46px;min-height:46px!important;padding:0 20px;border-radius:15px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:15px!important;font-weight:650;text-decoration:none;color:var(--tx);white-space:nowrap;transition:transform .14s}
#axd-app .btn:active{transform:scale(.96)}
#axd-app .btn.pri{background:var(--ac);color:var(--ac-ink);border-color:transparent;box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 28%,transparent)}
#axd-app.dark .btn.pri{box-shadow:none}
#axd-app .btn.wide{width:100%}
#axd-app .state{display:flex;flex-direction:column;align-items:center;text-align:center;padding:48px 18px 24px;animation:axin .4s both}
#axd-app .st-ic{width:58px;height:58px;border-radius:20px;display:flex;align-items:center;justify-content:center;background:var(--ac-soft);color:var(--ac);margin-bottom:16px}
#axd-app .st-mark svg{width:28px;height:28px}
#axd-app .st-t{font:600 21px/1.2 var(--s)}
#axd-app .st-x{font-size:14px;color:var(--mu);margin-top:8px;max-width:310px;line-height:1.45;overflow-wrap:break-word}
#axd-app .st-a{display:flex;flex-wrap:wrap;justify-content:center;gap:10px;margin-top:20px}
/* skeleton */
#axd-app .sk-lead,#axd-app .sk-row{padding:16px 16px 14px;border-radius:22px;background:var(--sf);border:var(--border);margin-bottom:10px;display:flex;flex-direction:column;gap:9px}
#axd-app .sk-lead{padding:18px;margin-bottom:14px}
#axd-app .sk{height:11px;border-radius:6px;background:linear-gradient(90deg,var(--sk) 0%,var(--sk2) 50%,var(--sk) 100%);background-size:220% 100%;animation:axsh 1.3s ease-in-out infinite}
#axd-app .sk.h18{height:16px}
#axd-app .sk.h22{height:20px}
#axd-app .w30{width:30%}#axd-app .w45{width:45%}#axd-app .w60{width:60%}#axd-app .w70{width:70%}#axd-app .w80{width:80%}#axd-app .w85{width:85%}#axd-app .w90{width:90%}#axd-app .w95{width:95%}
#axd-app .slow{text-align:center;font-size:13px;color:var(--mu);padding:8px;opacity:0;transition:opacity .5s}
#axd-app .slow.on{opacity:1}
/* sheet */
#axd-app .layer{position:absolute;inset:0;z-index:20;pointer-events:none;max-width:none!important}
#axd-app .layer.open{pointer-events:auto}
#axd-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s;max-width:none!important}
#axd-app .layer.open .scrim{opacity:1}
#axd-app .sheet{position:absolute;left:0;right:0;bottom:0;height:92%;width:100%;max-width:none!important;max-height:none!important;overflow:hidden!important;display:flex;flex-direction:column;background:var(--sheet);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .38s cubic-bezier(.2,.85,.25,1)}
#axd-app.dark .sheet{border-top:1px solid var(--hair)}
#axd-app .layer.open .sheet{transform:translateY(0)}
#axd-app .sheet.drag{transition:none}
#axd-app .sh-top{flex-shrink:0;padding:6px 10px 0;touch-action:none}
#axd-app .grab{width:40px;height:5px;border-radius:3px;background:var(--hair);margin:2px auto 4px}
#axd-app .sh-bar{display:flex;align-items:center;gap:6px}
#axd-app .sh-cap{flex:1;min-width:0;text-align:center;font-size:13px;font-weight:600;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#axd-app.sh-fields [data-r=shsave]{visibility:hidden}
#axd-app .sh-scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:4px 20px max(28px,env(safe-area-inset-bottom))}
#axd-app .rdr{animation:axin .35s both}
#axd-app .rd-k{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:6px}
#axd-app .rd-t{font:600 25px/1.2 var(--s);letter-spacing:-.018em;margin:12px 0 10px}
#axd-app .rd-au{font-size:14px;line-height:1.5;color:var(--tx)}
#axd-app .lnk{color:var(--ac);font-weight:650;font-size:14px!important;min-height:0!important}
#axd-app .rd-d{font-size:13px;color:var(--mu);margin-top:8px;line-height:1.5}
#axd-app .rd-cta{display:flex;gap:10px;margin:18px 0 6px}
#axd-app .rd-cta .btn{flex:1;padding:0 12px}
#axd-app .rd-h{font:800 10.5px/1 var(--f);letter-spacing:.12em;text-transform:uppercase;color:var(--ac);margin:22px 0 10px;display:flex;align-items:center;gap:10px}
#axd-app .rd-h::after{content:"";flex:1;height:1px;background:var(--hair)}
#axd-app .rd-abs{font:17px/1.62 var(--s);color:var(--tx);hyphens:auto;-webkit-hyphens:auto}
#axd-app .rd-abs::first-letter{font-size:2.9em;float:left;line-height:.9;margin:4px 8px 0 0;color:var(--ac);font-weight:600}
#axd-app .rd-dl{margin:18px 0 0;padding:4px 14px;border-radius:16px;background:var(--sf2)}
#axd-app .rd-dl>div{display:flex;gap:12px;padding:9px 0;border-bottom:1px solid var(--hair);font-size:13.5px}
#axd-app .rd-dl>div:last-child{border-bottom:0}
#axd-app .rd-dl dt{width:76px;flex-shrink:0;color:var(--mu);font-weight:600}
#axd-app .rd-dl dd{margin:0;flex:1;min-width:0;overflow-wrap:anywhere}
#axd-app .rd-dl a{color:var(--ac);text-decoration:none;font-weight:600}
#axd-app .rd-cats{display:flex;flex-direction:column;gap:8px}
#axd-app .rc{display:flex;align-items:center;gap:12px;width:100%;min-height:56px!important;padding:8px 14px;border-radius:16px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:left;font-size:14px!important}
#axd-app .rc:active{transform:scale(.98)}
#axd-app .rc-t{flex:1;min-width:0;display:flex;flex-direction:column}
#axd-app .rc-t b{font:700 13px var(--m)}
#axd-app .rc-t span{font-size:13px;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#axd-app .rc-s{font-size:13px;font-weight:700;color:var(--ac)}
#axd-app .fs{padding-bottom:76px}
#axd-app .fsq{margin:4px 0 10px;box-shadow:none}
#axd-app .fs-n{font-size:13px;color:var(--mu);margin:0 2px 4px}
#axd-app .fs-n b{color:var(--ac)}
#axd-app .fs-g{display:flex;align-items:center;gap:8px;font:600 16px var(--s);font-style:italic;margin:18px 2px 8px}
#axd-app .fs-list{border-radius:18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden}
#axd-app .fo{display:flex;align-items:center;gap:12px;width:100%;min-height:54px!important;padding:8px 14px;text-align:left;border-bottom:1px solid var(--hair);font-size:15px!important;transition:background .15s}
#axd-app .fo:last-child{border-bottom:0}
#axd-app .fo:active{background:var(--sf2)}
#axd-app .fo-t{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
#axd-app .fo-t b{font-weight:600;font-size:15px}
#axd-app .fo-t .mono{font-size:12px;color:var(--mu)}
#axd-app .fo-c{width:26px;height:26px;border-radius:50%;border:2px solid var(--hair);display:flex;align-items:center;justify-content:center;color:var(--ac-ink);flex-shrink:0;transition:background .2s,border-color .2s}
#axd-app .fo.on .fo-c{background:var(--ac);border-color:var(--ac)}
#axd-app .fo.pop .fo-c{animation:axpop .45s cubic-bezier(.3,1.6,.5,1)}
#axd-app .fs-none{padding:30px 0;text-align:center;color:var(--mu)}
#axd-app .fs-done{display:none}
#axd-app.sh-fields .fs-done{display:block;position:absolute;left:0;right:0;bottom:0;padding:12px 20px max(14px,env(safe-area-inset-bottom));background:linear-gradient(transparent,var(--sheet) 30%)}
/* toast */
#axd-app .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:40;display:flex;align-items:center;gap:10px;min-height:48px;padding:6px 8px 6px 16px;border-radius:16px;background:${'#1d1714'};color:#fff;font-size:14px;box-shadow:0 10px 30px rgba(0,0,0,.25);transform:translateY(140%);opacity:0;transition:transform .3s cubic-bezier(.2,.9,.3,1.2),opacity .25s;pointer-events:none;max-width:none!important}
#axd-app.dark .toast{background:#efe9e2;color:#1a1310}
#axd-app .toast.on{transform:none;opacity:1;pointer-events:auto}
#axd-app .toast>span{flex:1;min-width:0}
#axd-app .tb{height:36px!important;min-height:36px!important;padding:0 12px;border-radius:10px;font-size:14px!important;font-weight:700;color:#ff8a7c;white-space:nowrap}
#axd-app.dark .tb{color:#b3261e}
@keyframes axin{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes axdrop{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
@keyframes axgrow{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@keyframes axsh{0%{background-position:100% 0}100%{background-position:-120% 0}}
@keyframes axspin{to{transform:rotate(360deg)}}
@keyframes axpop{0%{transform:scale(1)}40%{transform:scale(1.3)}100%{transform:scale(1)}}
@keyframes axbump{0%{transform:scale(1)}40%{transform:scale(1.45)}100%{transform:scale(1)}}
@media (prefers-reduced-motion:reduce){#axd-app *{animation-duration:.01ms!important;animation-delay:0ms!important;transition-duration:.01ms!important}}
`.replace(/#axd-app/g, '#axd-app#axd-app')
  }
}
