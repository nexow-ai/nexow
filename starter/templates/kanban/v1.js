// nexow:mobile-ready
// Kanban — a three-column board (To do / Doing / Done) with draggable cards and labels.
//
// STORAGE (ctx.store, one key per item so two devices merge cleanly)
//   card:<id>   -> { id, title, note, col:'todo'|'doing'|'done', order:number, labels:[labelId],
//                    due:'YYYY-MM-DD'|null, createdAt:ms, doneAt:ms|null, sample?:true }
//   label:<id>  -> { id, name, color, order }
//   board       -> { name, wip }      board name and the Doing column's WIP limit (0 = off)
// Order inside a column is a fractional number (a drop lands between its two neighbours, so
// only the moved card is written). A column is renumbered only when two orders get too close.
// ctx.state keeps UI prefs only: { col } the column in view, { filter } the label filter.
// Example cards carry sample:true and can be removed in one tap from the banner or the menu.
// Dragging: long-press a card (or grab its handle) and move it — onto another column, between
// cards, or onto a column tab at the top. Edges page to the next column while you hold there.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('kb')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })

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
  const COLS = [
    { id: 'todo', name: 'To do', light: '#0284c7', dark: '#38bdf8', empty: 'Nothing queued. Add the next thing.' },
    { id: 'doing', name: 'Doing', light: '#d97706', dark: '#fbbf24', empty: 'Drag a card here when you start it.' },
    { id: 'done', name: 'Done', light: '#059669', dark: '#34d399', empty: 'Finished cards land here.' }
  ]
  const COL_IDS = COLS.map((c) => c.id)
  function applyVars() {
    const dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const ac = dark ? '#e879f9' : '#c026d3'
    const bg = dark ? mix(bg0, '#a21caf', 0.045) : mix(bg0, '#a21caf', 0.03)
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg0, '#ffffff', 0.075) : '#ffffff',
      '--sf2': dark ? mix(bg0, '#ffffff', 0.12) : mix(bg0, '#701a75', 0.055),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.46),
      '--hair': dark ? mix(bg0, tx, 0.14) : mix(bg0, tx, 0.09),
      '--track': dark ? mix(bg0, tx, 0.16) : mix(bg0, tx, 0.1),
      '--ac': ac,
      '--ac2': dark ? '#a78bfa' : '#7c3aed',
      // filled buttons carry white text: keep their gradient deep in both themes (contrast)
      '--g1': '#7c3aed',
      '--g2': dark ? '#a21caf' : '#c026d3',
      '--grip': dark ? mix(bg0, tx, 0.32) : mix('#ffffff', tx, 0.28),
      '--ac-soft': dark ? mix(bg0, ac, 0.2) : mix('#ffffff', ac, 0.12),
      '--tac': dark ? '#a21caf' : '#f0abfc',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(60,10,70,.06), 0 4px 14px rgba(60,10,70,.07)',
      '--lift': dark ? '0 18px 40px rgba(0,0,0,.6)' : '0 18px 40px rgba(60,10,70,.22)',
      '--border': dark ? `1px solid ${mix(bg0, tx, 0.13)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.58)' : 'rgba(40,10,45,.34)',
      '--red': dark ? '#f87171' : '#dc2626',
      '--amber': dark ? '#fbbf24' : '#b45309'
    }
    for (const col of COLS) {
      const cc = dark ? col.dark : col.light
      v[`--c-${col.id}`] = cc
      v[`--t-${col.id}`] = dark ? mix(bg0, cc, 0.09) : mix(bg0, cc, 0.07)
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── constants & helpers ─────────────────────────
  const LOC = 'en-US'
  const LABEL_COLORS = ['#ec4899', '#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6']
  const DEFAULT_LABELS = [
    { name: 'Feature', color: '#3b82f6' }, { name: 'Bug', color: '#ef4444' }, { name: 'Design', color: '#ec4899' },
    { name: 'Research', color: '#14b8a6' }, { name: 'Marketing', color: '#eab308' }, { name: 'Urgent', color: '#f97316' }
  ]
  const WIP_CHOICES = [0, 2, 3, 5]
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1) }
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayD = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()) }
  const fmtHead = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric' })
  const fmtShort = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const fmtWd = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const nf = new Intl.NumberFormat(LOC)
  const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`
  const colName = (id) => COLS.find((c) => c.id === id)?.name || id
  const nextCol = (id) => COL_IDS[COL_IDS.indexOf(id) + 1] || null
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    more: '<circle cx="5.5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
    arrow: '<path d="M5 12h13M13 6.5l5.5 5.5-5.5 5.5"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    cal: '<rect x="4" y="5.5" width="16" height="14.5" rx="3"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
    x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    note: '<path d="M6 7h12M6 12h12M6 17h7"/>',
    trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12.5h8L17 7"/>',
    tag: '<path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1.4 1.4 0 0 1 0 2l-6.2 6.2a1.4 1.4 0 0 1-2 0z"/><circle cx="8" cy="8" r="1.4"/>'
  }
  const ic = (k, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[k]}</svg>`
  const GRIP = '<svg viewBox="0 0 12 18" aria-hidden="true"><g fill="currentColor"><circle cx="3" cy="3" r="1.5"/><circle cx="9" cy="3" r="1.5"/><circle cx="3" cy="9" r="1.5"/><circle cx="9" cy="9" r="1.5"/><circle cx="3" cy="15" r="1.5"/><circle cx="9" cy="15" r="1.5"/></g></svg>'
  const buzz = (ms) => { try { navigator.vibrate?.(ms) } catch {} }

  // ───────────────────────── model ─────────────────────────
  const cards = new Map()
  const labels = new Map()
  let board = { name: 'My board', wip: 3 }
  let filter = typeof ctx.state?.filter === 'string' ? ctx.state.filter : null
  let viewCol = Math.max(0, Math.min(2, Number(ctx.state?.col) || 0))
  let loaded = false
  let compact = false

  const inCol = (col) => [...cards.values()].filter((c) => c.col === col).sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
  const visible = (c) => !filter || (c.labels || []).includes(filter)
  const sortedLabels = () => [...labels.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const hasSample = () => [...cards.values()].some((c) => c.sample)
  function between(a, b) {
    if (a == null && b == null) return 1000
    if (a == null) return b - 1000
    if (b == null) return a + 1000
    return (a + b) / 2
  }

  // ───────────────────────── storage ─────────────────────────
  const saveErr = () => toast("Couldn't save. Check your connection.")
  const put = (k, v) => Promise.resolve().then(() => ctx.store.put(k, v)).catch(saveErr)
  const del = (k) => Promise.resolve().then(() => ctx.store.delete(k)).catch(saveErr)
  const saveCard = (c) => put('card:' + c.id, { ...c })
  const saveLabel = (l) => put('label:' + l.id, { ...l })
  const saveBoard = () => put('board', { ...board })
  function renumber(col) {
    inCol(col).forEach((c, i) => { c.order = (i + 1) * 1000; saveCard(c) })
  }
  function ensureLabels() {
    if (labels.size) return
    DEFAULT_LABELS.forEach((d, i) => { const l = { id: uid() + i, name: d.name, color: d.color, order: i }; labels.set(l.id, l); saveLabel(l) })
  }

  // ───────────────────────── DOM shell ─────────────────────────
  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Rounded", "SF Pro Display", Inter, system-ui, sans-serif'
  const style = document.createElement('style')
  style.textContent = `
#root.kb{overflow:hidden!important;padding-bottom:0!important}
#root #kb-root{position:relative;height:100%;min-height:0;width:100%;display:flex;flex-direction:column;overflow:hidden!important;font-family:${FONT};color:var(--tx);background:var(--bg);font-variant-numeric:tabular-nums;-webkit-tap-highlight-color:transparent;-webkit-font-smoothing:antialiased;letter-spacing:-.01em}
#root #kb-root *{max-width:none!important;box-sizing:border-box}
#root #kb-root svg,#root #kb-root canvas{max-height:none!important;max-width:none!important}
#kb-root button{min-height:0;min-width:0;font:inherit;font-size:inherit;overflow-wrap:normal;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;touch-action:manipulation;-webkit-user-select:none;user-select:none}
#kb-root h1,#kb-root h2,#kb-root h3,#kb-root p,#kb-root label{overflow-wrap:normal;margin:0}
#kb-root input,#kb-root textarea{font:inherit;font-size:16px;color:var(--tx);min-height:0}
#root #kb-root [role=dialog]{max-width:none!important;max-height:92%!important;overflow:hidden}
#kb-root .ic{width:22px;height:22px;display:block;flex:none}
#kb-root .top{flex:none;padding:12px 16px 0}
#kb-root .hd{display:flex;align-items:flex-start;gap:10px;padding-top:4px}
#kb-root .hd .t{flex:1;min-width:0}
#kb-root .eyebrow{font-size:13px;font-weight:600;color:var(--mu);text-transform:uppercase;letter-spacing:.06em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#kb-root h1{font-size:30px;line-height:1.12;font-weight:800;letter-spacing:-.03em;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#kb-root .sub{display:flex;align-items:center;gap:10px;margin-top:8px;font-size:14px;color:var(--mu);font-weight:500}
#kb-root .sub b{color:var(--tx);font-weight:700}
#kb-root .sub span{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#kb-root .meter{flex:none;width:64px;height:6px;border-radius:3px;background:var(--track);overflow:hidden}
#kb-root .meter i{display:block;height:100%;border-radius:3px;background:linear-gradient(90deg,var(--ac2),var(--ac));transition:width .6s cubic-bezier(.2,.8,.2,1)}
#kb-root .iconbtn{width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--tx);flex:none;transition:transform .15s}
#kb-root .iconbtn:active{transform:scale(.9)}
#kb-root .tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;margin-top:14px;padding:4px;border-radius:20px;background:var(--sf2)}
#kb-root .tab{position:relative;display:flex;flex-direction:column;align-items:flex-start;gap:1px;padding:8px 10px 8px 12px;border-radius:16px;min-height:56px;text-align:left;transition:background .2s,box-shadow .2s,transform .18s cubic-bezier(.3,1.5,.5,1)}
#kb-root .tab .nm{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:700;color:var(--mu);white-space:nowrap}
#kb-root .tab .nm i{width:8px;height:8px;border-radius:50%;background:var(--c);flex:none}
#kb-root .tab .ct{font-size:22px;font-weight:800;letter-spacing:-.02em;line-height:1.1;display:flex;align-items:baseline;gap:4px}
#kb-root .tab .ct small{font-size:12px;font-weight:700;color:var(--mu)}
#kb-root .tab .ct small.over{color:var(--red)}
#kb-root .tab.on{background:var(--sf);box-shadow:var(--shadow);border:var(--border)}
#kb-root .tab.on .nm{color:var(--c)}
#kb-root .tab.bump .ct{animation:kb-bump .45s cubic-bezier(.3,1.6,.5,1)}
#kb-root.dragging .tab{outline:1.5px dashed color-mix(in srgb,var(--c) 60%,transparent);outline-offset:-3px}
#kb-root.dragging .tab.over{background:color-mix(in srgb,var(--c) 18%,var(--sf));outline-style:solid;transform:scale(1.05)}
#kb-root .chips{display:flex;gap:6px;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none;margin:10px -16px 0;padding:0 16px 2px}
#kb-root .chips::-webkit-scrollbar{display:none}
#kb-root .chip{flex:none;display:flex;align-items:center;gap:6px;height:34px;padding:0 13px;border-radius:17px;font-size:13.5px;font-weight:650;background:var(--sf);border:1px solid var(--hair);color:var(--tx);white-space:nowrap;transition:transform .15s,background .2s}
#kb-root .chip:active{transform:scale(.94)}
#kb-root .chip i{width:8px;height:8px;border-radius:50%;background:var(--l)}
#kb-root .chip.on{background:var(--tx);color:var(--bg);border-color:var(--tx)}
#kb-root .chip.on i{box-shadow:0 0 0 2px var(--bg)}
#kb-root .banner{display:flex;align-items:center;gap:10px;margin-top:10px;padding:8px 8px 8px 14px;border-radius:16px;background:var(--ac-soft);color:var(--tx);font-size:13.5px;font-weight:600}
#kb-root .banner span{flex:1;min-width:0}
#kb-root .banner span em{font-style:normal;color:var(--mu);font-weight:500}
#kb-root .banner button{height:34px;padding:0 12px;border-radius:12px;background:var(--sf);color:var(--ac);font-weight:700;font-size:13.5px;white-space:nowrap;box-shadow:var(--shadow)}
#kb-root .board{flex:1;min-height:0;display:flex;gap:12px;overflow-x:auto;overflow-y:hidden;scroll-snap-type:x mandatory;scroll-padding:0 16px;overscroll-behavior-x:contain;scrollbar-width:none;padding:12px 16px 0;-webkit-overflow-scrolling:touch}
#kb-root .board::-webkit-scrollbar{display:none}
#kb-root .board::after{content:"";flex:0 0 4px}
#kb-root .col{flex:0 0 calc(100% - 40px);min-width:0;display:flex;flex-direction:column;scroll-snap-align:start;border-radius:24px 24px 0 0;background:var(--t);border:var(--border);border-bottom:0;transition:box-shadow .2s}
#kb-root .col.over{box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--c) 55%,transparent)}
#kb-root .ch{flex:none;display:flex;align-items:center;gap:8px;padding:10px 8px 6px 16px;min-height:52px}
#kb-root .ch .dot{width:10px;height:10px;border-radius:50%;background:var(--c);box-shadow:0 0 0 4px color-mix(in srgb,var(--c) 20%,transparent)}
#kb-root .ch h2{font-size:16px;font-weight:800;margin-left:4px}
#kb-root .ch .n{font-size:13px;font-weight:700;color:var(--mu);padding:2px 8px;border-radius:9px;background:color-mix(in srgb,var(--c) 12%,transparent)}
#kb-root .ch .n.over{color:#fff;background:var(--red)}
#kb-root .ch .sp{flex:1}
#kb-root .ch .add{width:40px;height:40px;border-radius:14px;display:grid;place-items:center;color:var(--c);transition:transform .15s,background .2s}
#kb-root .ch .add:active{transform:scale(.88);background:color-mix(in srgb,var(--c) 14%,transparent)}
#kb-root .list{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;padding:4px 10px max(96px,calc(84px + env(safe-area-inset-bottom)));display:flex;flex-direction:column;gap:8px;-webkit-overflow-scrolling:touch}
#kb-root .card{position:relative;flex:none;padding:12px 40px 11px 14px;border-radius:18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);-webkit-touch-callout:none;-webkit-user-select:none;user-select:none;cursor:pointer;transition:transform .16s cubic-bezier(.2,.8,.2,1),opacity .2s,box-shadow .2s}
#kb-root .card:active,#kb-root .card.press{transform:scale(.97)}
#kb-root .card.in{animation:kb-in .42s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i) * 40ms)}
#kb-root .card.hold{transform:scale(1.02);box-shadow:var(--lift);transition:transform .25s,box-shadow .25s}
#kb-root .card.gone{display:none}
#kb-root .card.leave{animation:kb-leave .28s cubic-bezier(.5,0,.7,.4) forwards}
#kb-root .lbls{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:7px}
#kb-root .lb{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:7px;font-size:11.5px;font-weight:750;letter-spacing:.01em;background:color-mix(in srgb,var(--l) 16%,transparent);color:color-mix(in srgb,var(--l) 72%,var(--tx));white-space:nowrap}
#kb-root .tt{font-size:15.5px;font-weight:650;line-height:1.3;overflow-wrap:anywhere}
#kb-root .nt{font-size:13.5px;color:var(--mu);line-height:1.35;margin-top:3px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
#kb-root .ft{display:flex;align-items:center;gap:8px;margin-top:9px;min-height:34px}
#kb-root .due{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px 0 6px;border-radius:8px;font-size:12.5px;font-weight:700;color:var(--mu);background:var(--sf2);white-space:nowrap}
#kb-root .due .ic{width:14px;height:14px}
#kb-root .due.od{color:var(--red);background:color-mix(in srgb,var(--red) 12%,transparent)}
#kb-root .due.td{color:var(--amber);background:color-mix(in srgb,var(--amber) 14%,transparent)}
#kb-root .ft .nti{color:var(--mu);display:flex}
#kb-root .ft .nti .ic{width:16px;height:16px}
#kb-root .ft .sp{flex:1}
#kb-root .adv{display:inline-flex;align-items:center;gap:5px;height:34px;padding:0 12px 0 9px;margin-right:-30px;border-radius:12px;font-size:13.5px;font-weight:750;color:color-mix(in srgb,var(--nc) 80%,var(--tx));background:color-mix(in srgb,var(--nc) 13%,transparent);white-space:nowrap;transition:transform .15s}
#kb-root .adv .ic{width:17px;height:17px;stroke-width:2.5}
#kb-root .adv:active{transform:scale(.85)}
#kb-root .grip{position:absolute;top:4px;right:2px;width:36px;height:40px;display:grid;place-items:center;color:var(--grip);touch-action:none;cursor:grab}
#kb-root .grip svg{width:10px;height:16px}
#kb-root .card.dn .tt{color:var(--mu);text-decoration:line-through;text-decoration-color:color-mix(in srgb,var(--mu) 55%,transparent);text-decoration-thickness:1.5px}
#kb-root .card.dn .ok{margin-right:-28px;width:24px;height:24px;flex:none;border-radius:50%;display:grid;place-items:center;background:var(--c-done);color:#fff}
#kb-root .card.dn .ok .ic{width:14px;height:14px;stroke-width:3}
#kb-root .card.ghost{position:absolute;left:0;top:0;z-index:30;pointer-events:none;margin:0;box-shadow:var(--lift);transition:none;will-change:transform}
#kb-root .card.ghost.settle{transition:transform .2s cubic-bezier(.2,.8,.2,1),box-shadow .2s}
#kb-root .ph{flex:none;border-radius:18px;border:2px dashed color-mix(in srgb,var(--c) 50%,transparent);background:color-mix(in srgb,var(--c) 7%,transparent)}
#kb-root .hint{flex:none;display:flex;align-items:center;justify-content:center;text-align:center;min-height:96px;padding:14px 18px;border-radius:18px;border:1.5px dashed color-mix(in srgb,var(--c) 38%,transparent);color:var(--mu);font-size:14px;line-height:1.35}
#kb-root .list.has-ph .hint{display:none}
#kb-root .fab{position:absolute;right:18px;bottom:max(20px,calc(env(safe-area-inset-bottom) + 8px));z-index:15;width:60px;height:60px;border-radius:22px;display:grid;place-items:center;color:#fff;background:linear-gradient(135deg,var(--g1),var(--g2));box-shadow:0 10px 26px color-mix(in srgb,var(--ac) 42%,transparent);transition:transform .18s cubic-bezier(.3,1.5,.5,1),opacity .2s}
#kb-root .fab .ic{width:28px;height:28px;stroke-width:2.6}
#kb-root .fab:active{transform:scale(.9)}
#kb-root.dragging .fab{opacity:0;transform:scale(.6);pointer-events:none}
#kb-root .sk{border-radius:18px;background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:kb-sh 1.3s linear infinite}
#kb-root.paused *{animation-play-state:paused!important}
#kb-root .empty{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:8px 16px max(24px,env(safe-area-inset-bottom));text-align:center;display:flex;flex-direction:column;align-items:center}
#kb-root .empty h2{font-size:23px;font-weight:800;letter-spacing:-.02em;margin:12px 0 6px}
#kb-root .empty p{color:var(--mu);font-size:15px;line-height:1.42;margin:0 8px 20px}
#kb-root .hero{width:250px;height:156px;display:block;margin:14px auto 0;flex:none}
#kb-root .hero .mv{animation:kb-hop 4.8s cubic-bezier(.6,0,.3,1) infinite}
#kb-root .btn{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:52px;border-radius:16px;font-size:16px;font-weight:700;transition:transform .15s,opacity .2s;white-space:nowrap}
#kb-root .btn:active{transform:scale(.97)}
#kb-root .btn.pri{background:linear-gradient(135deg,var(--g1),var(--g2));color:#fff;box-shadow:0 8px 20px color-mix(in srgb,var(--ac) 30%,transparent)}
#kb-root .btn.sec2{background:var(--sf2);color:var(--tx)}
#kb-root .btn.danger{background:color-mix(in srgb,var(--red) 12%,transparent);color:var(--red)}
#kb-root .btn[disabled]{opacity:.45;pointer-events:none}
#kb-root .err{flex:1;padding:60px 24px;text-align:center}
#kb-root .err h2{font-size:20px;margin-top:12px;font-weight:800}
#kb-root .err p{color:var(--mu);margin:8px 0 20px;font-size:15px}
#kb-root .layer{position:absolute;inset:0;z-index:40;display:none}
#kb-root .layer.show{display:block}
#kb-root .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#kb-root .layer.open .scrim{opacity:1}
#kb-root .panel{position:absolute;left:0;right:0;bottom:0;max-height:92%;display:flex;flex-direction:column;background:var(--bg);border-radius:26px 26px 0 0;transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.85,.25,1);box-shadow:0 -10px 40px rgba(0,0,0,.2)}
#kb-root .layer.open .panel{transform:translateY(0)}
#kb-root .panel.drag{transition:none}
#kb-root .grab{flex:none;padding:8px 16px 2px;touch-action:none;cursor:grab}
#kb-root .grab::before{content:"";display:block;width:40px;height:5px;border-radius:3px;background:var(--track);margin:0 auto 6px}
#kb-root .shead{display:flex;align-items:center;gap:10px;min-height:46px}
#kb-root .shead h2{flex:1;min-width:0;font-size:20px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#kb-root .sbody{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 16px max(20px,env(safe-area-inset-bottom))}
#kb-root .fld{margin-top:14px}
#kb-root .fld>label,#kb-root .fl{display:flex;align-items:center;justify-content:space-between;font-size:12.5px;font-weight:750;color:var(--mu);margin:0 2px 8px;text-transform:uppercase;letter-spacing:.06em}
#kb-root .inp{display:block;width:100%;border-radius:14px;border:1.5px solid var(--hair);background:var(--sf);padding:12px 14px;outline:none;line-height:1.35;transition:border-color .2s}
#kb-root .inp:focus{border-color:var(--ac)}
#kb-root .inp.big{font-size:18px;font-weight:650}
#kb-root textarea.inp{resize:none;min-height:76px}
#kb-root .seg{display:grid;grid-template-columns:repeat(var(--n,3),1fr);gap:4px;padding:4px;border-radius:16px;background:var(--sf2)}
#kb-root .seg button{height:40px;border-radius:12px;font-size:14.5px;font-weight:700;color:var(--mu);white-space:nowrap;display:flex;align-items:center;justify-content:center;gap:6px;transition:background .2s,color .2s}
#kb-root .seg button i{width:8px;height:8px;border-radius:50%;background:var(--c)}
#kb-root .seg button.on{background:var(--sf);color:var(--tx);box-shadow:var(--shadow)}
#kb-root .lgrid{display:flex;flex-wrap:wrap;gap:6px}
#kb-root .lchip{display:inline-flex;align-items:center;gap:6px;height:36px;padding:0 13px;border-radius:12px;font-size:14px;font-weight:700;white-space:nowrap;background:var(--sf);border:1.5px solid var(--hair);color:var(--tx);transition:transform .15s,background .2s,border-color .2s}
#kb-root .lchip i{width:9px;height:9px;border-radius:50%;background:var(--l)}
#kb-root .lchip.on{background:color-mix(in srgb,var(--l) 16%,var(--sf));border-color:var(--l);color:color-mix(in srgb,var(--l) 70%,var(--tx))}
#kb-root .lchip:active,#kb-root .sw:active,#kb-root .qchip:active{transform:scale(.92)}
#kb-root .lchip.newl{border-style:dashed;color:var(--mu)}
#kb-root .lchip .ic{width:16px;height:16px}
#kb-root .newrow{display:none;margin-top:10px;padding:12px;border-radius:16px;background:var(--sf2)}
#kb-root .newrow.show{display:block}
#kb-root .newrow .row2{display:flex;gap:8px;margin-top:10px;align-items:center}
#kb-root .newrow .inp{padding:10px 12px}
#kb-root .sw{width:32px;height:32px;border-radius:50%;flex:none;background:var(--sw);transition:transform .15s}
#kb-root .sw.on{box-shadow:0 0 0 3px var(--sf2),0 0 0 5px var(--sw)}
#kb-root .newrow .okb{margin-left:auto;height:36px;padding:0 14px;border-radius:12px;background:var(--g2);color:#fff;font-weight:700;font-size:14px}
#kb-root .quick{display:flex;flex-wrap:wrap;gap:6px}
#kb-root .qchip{display:inline-flex;align-items:center;height:36px;padding:0 13px;border-radius:12px;font-size:14px;font-weight:650;background:var(--sf);border:1.5px solid var(--hair);white-space:nowrap;transition:transform .15s}
#kb-root .qchip.on{border-color:var(--ac);color:var(--ac);background:var(--ac-soft)}
#kb-root .datebox{position:relative;overflow:hidden}
#kb-root .datebox input{position:absolute;inset:0;opacity:0;width:100%;height:100%;font-size:16px}
#kb-root .acts{display:grid;grid-template-columns:auto 1fr;gap:10px;margin-top:20px}
#kb-root .acts.one{grid-template-columns:1fr}
#kb-root .acts .btn.danger{width:56px;padding:0}
#kb-root .meta{margin-top:12px;font-size:12.5px;color:var(--mu);text-align:center}
#kb-root .mrow{display:flex;align-items:center;gap:10px;min-height:48px;padding:6px 6px 6px 14px;border-radius:14px;background:var(--sf);border:var(--border);margin-bottom:6px}
#kb-root .mrow i{width:10px;height:10px;border-radius:50%;background:var(--l);flex:none}
#kb-root .mrow span{flex:1;min-width:0;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#kb-root .mrow small{color:var(--mu);font-size:13px}
#kb-root .mrow button{width:36px;height:36px;border-radius:12px;display:grid;place-items:center;color:var(--mu)}
#kb-root .mrow button .ic{width:18px;height:18px}
#kb-root .toast{position:absolute;left:16px;right:16px;bottom:max(92px,calc(env(safe-area-inset-bottom) + 80px));z-index:50;display:flex;align-items:center;gap:12px;padding:8px 8px 8px 16px;min-height:50px;border-radius:16px;background:var(--tx);color:var(--bg);font-size:14.5px;font-weight:600;transform:translateY(16px);opacity:0;pointer-events:none;transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .3s;box-shadow:0 10px 30px rgba(0,0,0,.22)}
#kb-root .toast.show{opacity:1;transform:none;pointer-events:auto}
#kb-root .toast span{flex:1;min-width:0}
#kb-root .toast button{height:34px;padding:0 14px;border-radius:11px;font-weight:800;color:var(--tac);background:color-mix(in srgb,var(--tac) 14%,transparent);white-space:nowrap}
#kb-root .toast button:empty{display:none}
#kb-root canvas.fx{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:45}
/* compact card (small embeds): three columns side by side */
#kb-root.compact .top{padding:10px 12px 0}
#kb-root.compact .hd{padding-top:0;align-items:center}
#kb-root.compact .eyebrow,#kb-root.compact .tabs,#kb-root.compact .chips,#kb-root.compact .banner,#kb-root.compact .fab,#kb-root.compact .ch .add,#kb-root.compact .nt,#kb-root.compact .ft,#kb-root.compact .adv,#kb-root.compact .grip,#kb-root.compact .card.dn .ok{display:none}
#kb-root.compact h1{font-size:19px}
#kb-root.compact .sub{margin-top:2px;font-size:12.5px}
#kb-root.compact .iconbtn{width:36px;height:36px}
#kb-root.compact .board{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;padding:8px 8px 0;overflow:hidden;scroll-snap-type:none}
#kb-root.compact .board::after{display:none}
#kb-root.compact .board.is-empty{display:flex;padding:0}
#kb-root.compact .empty .btn{min-height:46px}
#kb-root.compact #kb-first{display:none}
#kb-root.compact .col{border-radius:16px 16px 0 0;min-height:0}
#kb-root.compact .ch{padding:7px 6px 4px 9px;min-height:30px;gap:5px}
#kb-root.compact .ch .dot{width:7px;height:7px;box-shadow:none}
#kb-root.compact .ch h2{font-size:12.5px;margin-left:0;white-space:nowrap}
#kb-root.compact .ch .n{font-size:11px;padding:1px 6px}
#kb-root.compact .list{padding:2px 5px 10px;gap:5px}
#kb-root.compact .card{padding:7px 8px;border-radius:11px}
#kb-root.compact .tt{font-size:12.5px;line-height:1.25;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#kb-root.compact .lbls{gap:3px;margin-bottom:4px}
#kb-root.compact .lb{width:16px;height:5px;padding:0;font-size:0;border-radius:3px;background:var(--l)}
#kb-root.compact .hint{min-height:44px;padding:6px;font-size:11.5px;border-radius:11px}
#kb-root.compact .hero{width:190px;height:110px;margin-top:0}
#kb-root.compact .empty h2{font-size:18px;margin:6px 0 4px}
#kb-root.compact .empty p{display:none}
@keyframes kb-in{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
@keyframes kb-leave{to{opacity:0;transform:translateX(60%) rotate(4deg)}}
@keyframes kb-bump{0%{transform:scale(1)}40%{transform:scale(1.28)}100%{transform:scale(1)}}
@keyframes kb-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes kb-hop{0%,12%{transform:translate(0,0)}22%,45%{transform:translate(80px,0)}55%,80%{transform:translate(160px,0)}90%,100%{transform:translate(0,0);opacity:1}86%{opacity:0}}
@media (prefers-reduced-motion: reduce){#kb-root *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'kb-root'
  root.replaceChildren(style, app)
  app.innerHTML = `
<div class="top" id="kb-top"></div>
<div class="board" id="kb-board"></div>
<button class="fab" id="kb-fab" aria-label="Add a card">${ic('plus')}</button>
<div class="layer" id="kb-layer"><div class="scrim"></div><div class="panel" role="dialog" aria-modal="true"><div class="grab"></div><div class="sbody"></div></div></div>
<div class="toast" role="status" aria-live="polite"><span></span><button></button></div>`
  applyVars()
  const top = app.querySelector('#kb-top')
  const boardEl = app.querySelector('#kb-board')
  const fab = app.querySelector('#kb-fab')
  const layer = app.querySelector('#kb-layer')
  const panel = layer.querySelector('.panel')
  const grab = panel.querySelector('.grab')
  const sbody = panel.querySelector('.sbody')
  const toastEl = app.querySelector('.toast')
  cleanups.push(ctx.onThemeChange?.(() => applyVars()) || (() => {}))

  // skeleton — painted before the first await
  fab.style.display = 'none'
  top.innerHTML = `<div class="hd"><div class="t"><div class="sk" style="width:160px;height:13px;border-radius:7px"></div><div class="sk" style="width:180px;height:32px;border-radius:10px;margin-top:8px"></div></div></div>
<div class="sk" style="height:64px;margin-top:16px;border-radius:20px"></div>`
  boardEl.innerHTML = `<div class="col" style="--t:var(--sf2)"><div class="ch"><div class="sk" style="width:90px;height:16px;border-radius:8px"></div></div><div class="list">${'<div class="sk" style="height:84px;flex:none"></div>'.repeat(3)}</div></div><div class="col" style="--t:var(--sf2)"></div>`

  // ───────────────────────── animation (one rAF loop) ─────────────────────────
  const tasks = new Set()
  let raf = 0
  function loop(now) {
    raf = 0
    for (const t of [...tasks]) {
      let keep = false
      try { keep = t.step(now) } catch { keep = false }
      if (!keep) { tasks.delete(t); try { t.end?.() } catch {} }
    }
    if (tasks.size && !ctx.paused) raf = requestAnimationFrame(loop)
  }
  function kick() { if (!raf && tasks.size && !ctx.paused) raf = requestAnimationFrame(loop) }
  function stopAll() {
    cancelAnimationFrame(raf); raf = 0
    for (const t of tasks) { try { t.end?.() } catch {} }
    tasks.clear()
  }
  cleanups.push(stopAll)

  let fxCanvas = null
  function burst(x, y, big) {
    if (reduced || ctx.paused) return
    const w = app.clientWidth, h = app.clientHeight
    if (!w || !h) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    fxCanvas.width = w * dpr; fxCanvas.height = h * dpr
    const g = fxCanvas.getContext('2d')
    const cs = getComputedStyle(app)
    const pal = [cs.getPropertyValue('--c-done').trim(), cs.getPropertyValue('--ac').trim(), cs.getPropertyValue('--ac2').trim(), '#facc15', '#38bdf8']
    const parts = []
    const n = big ? 150 : 46
    for (let i = 0; i < n; i++) {
      const a = big ? -Math.PI / 2 + (Math.random() - 0.5) * 2.6 : Math.random() * Math.PI * 2
      const sp = (big ? 9 : 4.5) * (0.4 + Math.random() * 0.8)
      parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - (big ? 0 : 1.5), r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.4, s: big ? 5 + Math.random() * 5 : 3 + Math.random() * 4, c: pal[i % pal.length], life: 0, max: (big ? 100 : 46) + Math.random() * 40, sq: i % 3 === 0 })
    }
    let last = 0
    tasks.add({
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
          p.vy += (big ? 0.22 : 0.16) * dt; p.vx *= Math.pow(0.975, dt); p.vy *= Math.pow(0.985, dt)
          p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt
          g.globalAlpha = Math.min(1, (p.max - p.life) / 20)
          g.fillStyle = p.c
          if (p.sq) { g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.fillRect(-p.s / 2, -p.s * 0.35, p.s, p.s * 0.7 * Math.abs(Math.cos(p.r * 2)) + 1); g.restore() }
          else { g.beginPath(); g.arc(p.x, p.y, p.s / 2, 0, 6.283); g.fill() }
        }
        return alive > 0
      },
      end() { if (fxCanvas) { fxCanvas.remove(); fxCanvas = null } }
    })
    kick()
  }

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0, toastAct = null
  const toastMsg = toastEl.querySelector('span'), toastBtn = toastEl.querySelector('button')
  function toast(msg, action) {
    toastMsg.textContent = msg
    toastBtn.textContent = action ? action.label : ''
    toastAct = action?.run || null
    toastEl.classList.add('show')
    clearTimeout(toastT)
    toastT = setTimeout(hideToast, action ? 4200 : 2400)
  }
  function hideToast() { clearTimeout(toastT); toastEl.classList.remove('show'); toastAct = null }
  toastBtn.addEventListener('click', () => { const f = toastAct; hideToast(); if (f) f() })
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── rendering ─────────────────────────
  let lastCounts = null
  function dueChip(c) {
    if (!c.due) return ''
    const d = parseKey(c.due), t = todayD()
    const diff = Math.round((d - t) / 864e5)
    const open = c.col !== 'done'
    let txt = fmtShort.format(d), cls = ''
    if (diff === 0) { txt = 'Today'; cls = open ? 'td' : '' }
    else if (diff === 1) txt = 'Tomorrow'
    else if (diff === -1) { txt = 'Yesterday'; cls = open ? 'od' : '' }
    else if (diff > 1 && diff < 7) txt = fmtWd.format(d)
    else if (diff < 0) cls = open ? 'od' : ''
    const aria = diff < 0 && open ? `Overdue, was due ${fmtShort.format(d)}` : `Due ${fmtShort.format(d)}`
    return `<span class="due ${cls}" aria-label="${aria}">${ic('cal')}${txt}</span>`
  }
  function cardHTML(c, i, anim) {
    const nc = nextCol(c.col)
    const lbs = (c.labels || []).map((id) => labels.get(id)).filter(Boolean)
    const done = c.col === 'done'
    return `<div class="card${done ? ' dn' : ''}${anim ? ' in' : ''}" data-id="${c.id}" style="--i:${Math.min(i, 8)}${nc ? `;--nc:var(--c-${nc})` : ''}" role="button" tabindex="0" aria-label="${esc(c.title)}">
${lbs.length ? `<div class="lbls">${lbs.map((l) => `<span class="lb" style="--l:${l.color}">${esc(l.name)}</span>`).join('')}</div>` : ''}<div class="tt">${esc(c.title)}</div>${c.note ? `<div class="nt">${esc(c.note)}</div>` : ''}
<div class="ft">${dueChip(c)}<span class="sp"></span>${nc ? `<button class="adv" data-adv aria-label="Move to ${colName(nc)}">${ic(nc === 'done' ? 'check' : 'arrow')}<span>${nc === 'done' ? 'Done' : 'Start'}</span></button>` : `<span class="ok" aria-hidden="true">${ic('check')}</span>`}</div>
<div class="grip" aria-hidden="true">${GRIP}</div></div>`
  }
  function counts() { const o = { todo: 0, doing: 0, done: 0 }; for (const c of cards.values()) o[c.col] = (o[c.col] || 0) + 1; return o }

  function renderTop() {
    const n = counts(), total = n.todo + n.doing + n.done
    const pct = total ? Math.round((n.done / total) * 100) : 0
    const wip = board.wip || 0
    const weekAgo = Date.now() - 7 * 864e5
    const doneWeek = [...cards.values()].filter((c) => c.col === 'done' && (c.doneAt || 0) >= weekAgo).length
    const subTxt = compact
      ? `<span><b>${nf.format(n.done)}</b> of ${nf.format(total)} done</span>`
      : `<span><b>${nf.format(n.done)}</b> of ${nf.format(total)} done${doneWeek ? ` · ${nf.format(doneWeek)} this week` : ''}</span>`
    const labs = sortedLabels().filter((l) => [...cards.values()].some((c) => (c.labels || []).includes(l.id)))
    if (filter && !labs.some((l) => l.id === filter)) { filter = null; ctx.setState?.({ filter: null }) }
    top.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtHead.format(new Date()))}</div><h1>${esc(board.name || 'My board')}</h1>
<div class="sub">${subTxt}<div class="meter" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Board progress"><i style="width:${pct}%"></i></div></div></div>
<button class="iconbtn" id="kb-menu" aria-label="Board options">${ic('more')}</button></div>
<div class="tabs" role="tablist">${COLS.map((c, i) => {
      const over = c.id === 'doing' && wip && n.doing > wip
      const bump = lastCounts && lastCounts[c.id] !== n[c.id]
      return `<button class="tab${i === viewCol ? ' on' : ''}${bump ? ' bump' : ''}" role="tab" aria-selected="${i === viewCol}" data-tab="${i}" data-col="${c.id}" style="--c:var(--c-${c.id})"><span class="nm"><i></i>${c.name}</span><span class="ct">${nf.format(n[c.id])}${c.id === 'doing' && wip ? `<small class="${over ? 'over' : ''}">/ ${wip}</small>` : ''}</span></button>`
    }).join('')}</div>
${labs.length ? `<div class="chips" id="kb-chips"><button class="chip${filter ? '' : ' on'}" data-filter="">All</button>${labs.map((l) => `<button class="chip${filter === l.id ? ' on' : ''}" data-filter="${l.id}" style="--l:${l.color}"><i></i>${esc(l.name)}</button>`).join('')}</div>` : ''}
${hasSample() ? `<div class="banner"><span>Example board <em>· make it yours, or start fresh</em></span><button id="kb-clear-sample">Clear example</button></div>` : ''}`
    lastCounts = n
  }

  function buildColumns() {
    boardEl.innerHTML = COLS.map((c) => `<section class="col" data-col="${c.id}" style="--c:var(--c-${c.id});--t:var(--t-${c.id})" aria-label="${c.name}">
<div class="ch"><span class="dot"></span><h2>${c.name}</h2><span class="n" data-n></span><span class="sp"></span><button class="add" data-add="${c.id}" aria-label="Add a card to ${c.name}">${ic('plus')}</button></div>
<div class="list" data-list="${c.id}"></div></section>`).join('')
  }
  function renderLists(anim = false) {
    if (!boardEl.querySelector('.col[data-col]')) buildColumns()
    const wip = board.wip || 0
    for (const col of COLS) {
      const colEl = boardEl.querySelector(`.col[data-col="${col.id}"]`)
      const list = colEl.querySelector('.list')
      const all = inCol(col.id)
      const shown = all.filter(visible)
      const nEl = colEl.querySelector('[data-n]')
      const over = col.id === 'doing' && wip && all.length > wip
      nEl.textContent = col.id === 'doing' && wip && !compact ? `${nf.format(all.length)} / ${wip}` : nf.format(all.length)
      nEl.classList.toggle('over', !!over)
      const st = list.scrollTop
      list.innerHTML = shown.map((c, i) => cardHTML(c, i, anim)).join('') +
        (shown.length ? '' : `<div class="hint">${filter && all.length ? 'No cards with this label here.' : esc(col.empty)}</div>`)
      list.scrollTop = st
    }
  }
  function renderEmpty() {
    fab.style.display = 'none'
    boardEl.classList.add('is-empty')
    top.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtHead.format(new Date()))}</div><h1>${esc(board.name || 'My board')}</h1></div><button class="iconbtn" id="kb-menu" aria-label="Board options">${ic('more')}</button></div>`
    const colsSvg = COLS.map((c, i) => `<rect x="${8 + i * 80}" y="10" width="74" height="138" rx="14" fill="var(--t-${c.id})"/><circle cx="${22 + i * 80}" cy="26" r="4" fill="var(--c-${c.id})"/><rect x="${30 + i * 80}" y="22.5" width="${i === 1 ? 30 : 26}" height="7" rx="3.5" fill="var(--track)"/>`).join('')
    boardEl.innerHTML = `<div class="empty">
<svg class="hero" viewBox="0 0 250 156" aria-hidden="true">${colsSvg}
<rect x="14" y="80" width="62" height="30" rx="8" fill="var(--sf)" stroke="var(--hair)"/><rect x="20" y="87" width="16" height="5" rx="2.5" fill="#ec4899"/><rect x="20" y="97" width="42" height="5" rx="2.5" fill="var(--track)"/>
<rect x="94" y="44" width="62" height="30" rx="8" fill="var(--sf)" stroke="var(--hair)"/><rect x="100" y="51" width="16" height="5" rx="2.5" fill="#3b82f6"/><rect x="100" y="61" width="36" height="5" rx="2.5" fill="var(--track)"/>
<rect x="174" y="44" width="62" height="30" rx="8" fill="var(--sf)" stroke="var(--hair)"/><rect x="180" y="51" width="16" height="5" rx="2.5" fill="#14b8a6"/><rect x="180" y="61" width="40" height="5" rx="2.5" fill="var(--track)"/>
<g class="mv"><rect x="14" y="44" width="62" height="30" rx="8" fill="var(--sf)" stroke="var(--ac)" stroke-width="1.5"/><rect x="20" y="51" width="16" height="5" rx="2.5" fill="var(--ac)"/><rect x="20" y="61" width="44" height="5" rx="2.5" fill="var(--track)"/></g></svg>
<h2>Move work forward</h2>
<p>Three columns, cards you drag between them, and labels to sort it all out. Start with an example or add your own card.</p>
<button class="btn pri" id="kb-example">Try an example board</button>
<button class="btn sec2" id="kb-first" style="margin-top:10px">Add your first card</button></div>`
  }
  function renderError(e) {
    fab.style.display = 'none'
    boardEl.classList.add('is-empty')
    top.innerHTML = ''
    boardEl.innerHTML = `<div class="err"><svg viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="var(--mu)" stroke-width="2" stroke-linecap="round" style="margin:0 auto;display:block"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.01"/></svg><h2>Couldn't load your board</h2><p>Check your connection, then try again.</p><button class="btn pri" id="kb-retry">Retry</button></div>`
  }
  function renderAll(anim = false) {
    if (!loaded) return
    if (!cards.size) { lastCounts = null; return renderEmpty() }
    fab.style.display = ''
    boardEl.classList.remove('is-empty')
    if (!boardEl.querySelector('.col[data-col]')) { buildColumns(); anim = true; setTimeout(() => scrollToCol(viewCol, false), 0) }
    renderTop()
    renderLists(anim)
    setTimeout(() => top.querySelectorAll('.tab.bump').forEach((t) => t.classList.remove('bump')), 500)
  }

  // ───────────────────────── column paging ─────────────────────────
  const colStep = () => { const c = boardEl.querySelector('.col'); return c ? c.offsetWidth + 12 : boardEl.clientWidth }
  function scrollToCol(i, smooth = true) {
    if (compact) return
    i = Math.max(0, Math.min(2, i))
    try { boardEl.scrollTo({ left: i * colStep(), behavior: smooth && !reduced ? 'smooth' : 'auto' }) } catch { boardEl.scrollLeft = i * colStep() }
    setView(i)
  }
  function setView(i) {
    if (i === viewCol) return
    viewCol = i
    ctx.setState?.({ col: i })
    top.querySelectorAll('.tab').forEach((t) => { const on = Number(t.dataset.tab) === i; t.classList.toggle('on', on); t.setAttribute('aria-selected', String(on)) })
  }
  let scT = 0
  boardEl.addEventListener('scroll', () => {
    if (compact || !boardEl.querySelector('.col[data-col]')) return
    clearTimeout(scT)
    scT = setTimeout(() => { if (!drag?.active) setView(Math.round(boardEl.scrollLeft / colStep())) }, 60)
  }, { passive: true })
  cleanups.push(() => clearTimeout(scT))

  // ───────────────────────── compact detection ─────────────────────────
  function measure() {
    const h = app.clientHeight, w = app.clientWidth
    const c = h > 0 && (h < 560 || w < 300)
    if (c !== compact) { compact = c; app.classList.toggle('compact', c); if (loaded) { renderAll(); if (!c) scrollToCol(viewCol, false) } }
  }
  let ro = null
  try { ro = new ResizeObserver(measure); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}
  measure()

  // ───────────────────────── moving cards ─────────────────────────
  function moveCard(c, col, order, how) {
    const prev = { col: c.col, order: c.order, doneAt: c.doneAt }
    const changedCol = c.col !== col
    c.col = col; c.order = order
    if (changedCol) c.doneAt = col === 'done' ? Date.now() : null
    saveCard(c)
    renderAll()
    if (!changedCol) return
    const undo = () => { c.col = prev.col; c.order = prev.order; c.doneAt = prev.doneAt; saveCard(c); renderAll() }
    const n = counts()
    if (col === 'done') {
      buzz(14)
      const el = boardEl.querySelector(`.card[data-id="${c.id}"]`) || top.querySelector('.tab[data-col="done"]')
      const r = el?.getBoundingClientRect(), ar = app.getBoundingClientRect()
      const all = n.todo === 0 && n.doing === 0
      if (all) burst(app.clientWidth / 2, app.clientHeight * 0.32, true)
      else if (r) burst(r.left - ar.left + r.width / 2, r.top - ar.top + Math.min(r.height / 2, 40), false)
      toast(all ? 'Board cleared. Everything is done!' : how === 'tab' ? 'Moved to Done. Nice work!' : 'Done. Nice work!', { label: 'Undo', run: undo })
    } else if (col === 'doing' && board.wip && n.doing > board.wip) {
      toast(`Doing is over its limit of ${board.wip}. Finish one first?`, { label: 'Undo', run: undo })
    } else {
      toast(`Moved to ${colName(col)}`, { label: 'Undo', run: undo })
    }
  }
  function advance(c, el) {
    const nc = nextCol(c.col)
    if (!nc || el?.classList.contains('leave')) return
    const first = inCol(nc)[0]
    const order = first ? first.order - 1000 : 1000
    if (el && !reduced) {
      el.classList.add('leave')
      setTimeout(() => moveCard(c, nc, order), 260)
    } else moveCard(c, nc, order)
  }

  // ───────────────────────── drag & drop ─────────────────────────
  let drag = null      // active or pending drag
  let suppressClick = 0
  const LONG = 300
  function pointFrom(e) { return { x: e.clientX, y: e.clientY } }
  boardEl.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || drag) return
    const el = e.target.closest('.card')
    if (!el || e.target.closest('.adv')) return
    const c = cards.get(el.dataset.id)
    if (!c) return
    const viaGrip = !!e.target.closest('.grip') || e.pointerType === 'mouse'
    const p = pointFrom(e)
    drag = { el, c, x0: p.x, y0: p.y, x: p.x, y: p.y, pid: e.pointerId, active: false, viaGrip, timer: 0 }
    if (e.target.closest('.grip')) { e.preventDefault(); startDrag() }
    else if (e.pointerType !== 'mouse') { el.classList.add('press'); drag.timer = setTimeout(startDrag, LONG) }
  })
  function cancelPending() { if (drag && !drag.active) { clearTimeout(drag.timer); drag.el.classList.remove('press'); drag = null } }
  function startDrag() {
    if (!drag || drag.active) return
    const { el } = drag
    clearTimeout(drag.timer)
    el.classList.remove('press')
    const r = el.getBoundingClientRect(), ar = app.getBoundingClientRect()
    const ghost = el.cloneNode(true)
    ghost.classList.remove('in', 'press')
    ghost.classList.add('ghost')
    ghost.style.width = r.width + 'px'
    drag.offX = drag.x - r.left; drag.offY = drag.y - r.top
    drag.ar = ar
    const ph = document.createElement('div')
    ph.className = 'ph'
    ph.style.height = r.height + 'px'
    el.before(ph)
    el.classList.add('gone')
    el.parentElement.classList.add('has-ph')
    app.appendChild(ghost)
    drag.ghost = ghost; drag.ph = ph; drag.active = true; drag.tab = null; drag.edge = 0
    app.classList.add('dragging')
    hideToast()
    buzz(10)
    placeGhost(1.04)
    tasks.add(autoScroll); kick()
  }
  function placeGhost(s = 1.04) {
    const { ghost, x, y, offX, offY, ar } = drag
    ghost.style.transformOrigin = `${offX}px ${offY}px`
    ghost.style.transform = `translate(${x - offX - ar.left}px,${y - offY - ar.top}px) rotate(${reduced ? 0 : drag.tab ? -4 : 2.2}deg) scale(${drag.tab ? 0.5 : s})`
    ghost.style.opacity = drag.tab ? '.9' : ''
  }
  function flipLists(lists, mutate) {
    if (reduced) { mutate(); return }
    const els = []
    for (const l of lists) if (l) els.push(...l.querySelectorAll('.card:not(.gone),.ph,.hint'))
    const before = new Map(els.map((e) => [e, e.getBoundingClientRect().top]))
    mutate()
    for (const [e, t] of before) {
      if (!e.isConnected || e === drag?.ph) continue
      const d = t - e.getBoundingClientRect().top
      if (Math.abs(d) < 1) continue
      e.style.transition = 'none'
      e.style.transform = `translateY(${d}px)`
      void e.offsetHeight
      e.style.transition = 'transform .2s cubic-bezier(.2,.8,.2,1)'
      e.style.transform = ''
      setTimeout(() => { e.style.transition = ''; e.style.transform = '' }, 230)
    }
  }
  function nextCardOf(node) {
    let n = node.nextElementSibling
    while (n && !(n.classList.contains('card') && !n.classList.contains('gone'))) n = n.nextElementSibling
    return n
  }
  function updateTarget() {
    const { x, y } = drag
    const under = document.elementFromPoint(x, y)
    const tab = under?.closest?.('.tab[data-col]')
    top.querySelectorAll('.tab.over').forEach((t) => { if (t !== tab) t.classList.remove('over') })
    boardEl.querySelectorAll('.col.over').forEach((c) => c.classList.remove('over'))
    if (tab) { tab.classList.add('over'); drag.tab = tab.dataset.col; return }
    drag.tab = null
    let colEl = under?.closest?.('.col[data-col]')
    if (!colEl && compact) {
      // between compact columns: nearest column by x
      let best = null, bd = 1e9
      for (const c of boardEl.querySelectorAll('.col[data-col]')) { const r = c.getBoundingClientRect(); const d = Math.abs((r.left + r.right) / 2 - x); if (d < bd) { bd = d; best = c } }
      if (best && y > best.getBoundingClientRect().top) colEl = best
    }
    if (colEl && !compact && colEl.dataset.col !== COL_IDS[viewCol]) {
      // the peeking neighbour sits under the paging edge: keep targeting the column in view there
      const br = boardEl.getBoundingClientRect()
      if (x > br.right - 64 || x < br.left + 64) colEl = boardEl.querySelector(`.col[data-col="${COL_IDS[viewCol]}"]`)
    }
    if (!colEl) return
    colEl.classList.add('over')
    const list = colEl.querySelector('.list')
    let before = null
    for (const c of list.querySelectorAll('.card:not(.gone)')) {
      const r = c.getBoundingClientRect()
      if (y < r.top + r.height / 2) { before = c; break }
    }
    const ph = drag.ph
    if (ph.parentElement === list && nextCardOf(ph) === before) return
    const old = ph.parentElement
    flipLists([old, list], () => {
      list.insertBefore(ph, before || list.querySelector('.hint'))
      old.classList.toggle('has-ph', !!old.querySelector('.ph'))
      list.classList.add('has-ph')
    })
  }
  function edgeCheck(now) {
    if (compact) return
    const br = boardEl.getBoundingClientRect()
    const { x, y } = drag
    if (y < br.top) { drag.edge = 0; return }
    const dir = x < br.left + 26 ? -1 : x > br.right - 26 ? 1 : 0
    if (!dir) { drag.edge = 0; return }
    if (!drag.edge || drag.edgeDir !== dir) { drag.edge = now; drag.edgeDir = dir; return }
    if (now - drag.edge > 420) {
      const target = Math.max(0, Math.min(2, viewCol + dir))
      drag.edge = now + 700
      if (target !== viewCol) { scrollToCol(target); setTimeout(() => { if (drag?.active) updateTarget() }, 380) }
    }
  }
  const autoScroll = {
    step(now) {
      if (!drag?.active) return false
      edgeCheck(now)
      const list = drag.ph?.parentElement
      if (list && !drag.tab) {
        const r = list.getBoundingClientRect()
        const zone = 56
        let v = 0
        if (drag.y < r.top + zone && drag.y > r.top - 20) v = -((r.top + zone - drag.y) / zone) * 12
        else if (drag.y > r.bottom - zone - 40) v = ((drag.y - (r.bottom - zone - 40)) / zone) * 12
        if (v) { const s0 = list.scrollTop; list.scrollTop += v; if (list.scrollTop !== s0) updateTarget() }
      }
      return true
    }
  }
  function onMove(e) {
    if (!drag || e.pointerId !== drag.pid) return
    const p = pointFrom(e)
    drag.x = p.x; drag.y = p.y
    if (!drag.active) {
      if (Math.hypot(p.x - drag.x0, p.y - drag.y0) > (drag.viaGrip ? 4 : 9)) {
        if (e.pointerType === 'mouse') startDrag()
        else cancelPending()
      }
      return
    }
    e.preventDefault()
    updateTarget()
    placeGhost()
    if (!raf) edgeCheck(performance.now())
  }
  function finishDrag(commit) {
    if (!drag) return
    if (!drag.active) { cancelPending(); return }
    const d = drag
    drag = null
    tasks.delete(autoScroll)
    suppressClick = performance.now()
    app.classList.remove('dragging')
    top.querySelectorAll('.tab.over').forEach((t) => t.classList.remove('over'))
    boardEl.querySelectorAll('.col.over').forEach((c) => c.classList.remove('over'))
    const c = d.c
    let col = c.col, order = c.order, how = 'drop'
    if (commit && d.tab) {
      col = d.tab; how = 'tab'
      if (col !== c.col) { const first = inCol(col)[0]; order = first ? first.order - 1000 : 1000 }
    } else if (commit && d.ph.isConnected) {
      const list = d.ph.parentElement
      col = list.dataset.list
      const prevEl = (() => { let n = d.ph.previousElementSibling; while (n && !(n.classList.contains('card') && !n.classList.contains('gone'))) n = n.previousElementSibling; return n })()
      const nextEl = nextCardOf(d.ph)
      const pc = prevEl ? cards.get(prevEl.dataset.id) : null
      const nx = nextEl ? cards.get(nextEl.dataset.id) : null
      const samePlace = col === c.col && d.el.parentElement === list && (d.ph.nextElementSibling === d.el)
      if (!samePlace) {
        order = between(pc?.order ?? null, nx?.order ?? null)
        if (pc && nx && Math.abs(nx.order - pc.order) < 1e-6) { c.col = col; c.order = order; renumber(col); order = c.order }
      }
    }
    const changed = col !== c.col || order !== c.order
    const land = () => { d.ghost.remove(); d.ph.remove(); d.el.classList.remove('gone'); if (changed) moveCard(c, col, order, how); else renderAll() }
    if (reduced || how === 'tab' || !d.ph.isConnected) { land(); return }
    const pr = d.ph.getBoundingClientRect(), ar = d.ar
    d.ghost.classList.add('settle')
    d.ghost.style.transform = `translate(${pr.left - ar.left}px,${pr.top - ar.top}px) rotate(0deg) scale(1)`
    setTimeout(land, 200)
  }
  window.addEventListener('pointermove', onMove, { passive: false })
  const onUp = (e) => { if (drag && e.pointerId === drag.pid) finishDrag(true) }
  const onCancel = (e) => { if (drag && e.pointerId === drag.pid) finishDrag(drag.active) }
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onCancel)
  // Once a drag is live the finger must not scroll the page or the column underneath.
  const blockTouch = (e) => { if (drag?.active || (drag && drag.viaGrip)) e.preventDefault() }
  app.addEventListener('touchmove', blockTouch, { passive: false })
  boardEl.addEventListener('contextmenu', (e) => { if (e.target.closest('.card')) e.preventDefault() })
  const listScroll = (e) => { if (drag && !drag.active && e.target !== boardEl) cancelPending() }
  boardEl.addEventListener('scroll', listScroll, { capture: true, passive: true })
  cleanups.push(() => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    if (drag) { clearTimeout(drag.timer); drag.ghost?.remove() }
  })

  // ───────────────────────── sheets ─────────────────────────
  let sheetOpen = false, closeT = 0
  function openSheet(html, after) {
    clearTimeout(closeT)
    hideToast()
    sbody.innerHTML = html
    sbody.scrollTop = 0
    layer.classList.add('show')
    void layer.offsetHeight
    layer.classList.add('open')
    sheetOpen = true
    after?.()
  }
  function closeSheet() {
    if (!sheetOpen) return
    sheetOpen = false
    try { document.activeElement?.blur?.() } catch {}
    layer.classList.remove('open')
    panel.style.transform = ''
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = '' }, 340)
  }
  cleanups.push(() => clearTimeout(closeT))
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  let sd = null
  grab.addEventListener('pointerdown', (e) => { sd = { y: e.clientY, dy: 0, pid: e.pointerId }; panel.classList.add('drag'); try { grab.setPointerCapture(e.pointerId) } catch {} })
  grab.addEventListener('pointermove', (e) => { if (!sd || e.pointerId !== sd.pid) return; sd.dy = Math.max(0, e.clientY - sd.y); panel.style.transform = `translateY(${sd.dy}px)` })
  const endSd = () => { if (!sd) return; panel.classList.remove('drag'); const close = sd.dy > 90; sd = null; if (close) closeSheet(); else panel.style.transform = '' }
  grab.addEventListener('pointerup', endSd)
  grab.addEventListener('pointercancel', endSd)

  // card editor
  let draft = null
  function dueQuick() {
    const t = todayD()
    const toWeekStart = (8 - t.getDay()) % 7 || 7
    return [['', 'No date'], [keyOf(t), 'Today'], [keyOf(addDays(t, 1)), 'Tomorrow'], [keyOf(addDays(t, toWeekStart)), 'Next week']]
  }
  function editorHTML() {
    const isNew = !draft.id
    const q = dueQuick()
    const custom = draft.due && !q.some(([k]) => k === draft.due)
    return `<div class="shead"><h2>${isNew ? 'New card' : 'Edit card'}</h2><button class="iconbtn" data-close aria-label="Close">${ic('x')}</button></div>
<div class="fld"><input class="inp big" id="kb-title" maxlength="140" placeholder="What needs doing?" value="${esc(draft.title)}" enterkeyhint="done" autocomplete="off"></div>
<div class="fld"><textarea class="inp" id="kb-note" maxlength="1000" placeholder="Add details (optional)">${esc(draft.note)}</textarea></div>
<div class="fld"><div class="fl">Column</div><div class="seg" id="kb-colseg">${COLS.map((c) => `<button data-setcol="${c.id}" class="${draft.col === c.id ? 'on' : ''}" style="--c:var(--c-${c.id})"><i></i>${c.name}</button>`).join('')}</div></div>
<div class="fld"><div class="fl">Labels</div><div class="lgrid" id="kb-lgrid">${labelChips()}</div>
<div class="newrow" id="kb-newrow"><input class="inp" id="kb-lname" maxlength="24" placeholder="Label name" autocomplete="off"><div class="row2">${LABEL_COLORS.map((c, i) => `<button class="sw${i === 6 ? ' on' : ''}" data-sw="${c}" style="--sw:${c}" aria-label="Color ${i + 1}"></button>`).join('')}</div><div class="row2"><button class="okb" id="kb-laddok">Add label</button></div></div></div>
<div class="fld"><div class="fl">Due</div><div class="quick" id="kb-due">${q.map(([k, l]) => `<button class="qchip${(draft.due || '') === k ? ' on' : ''}" data-due="${k}">${l}</button>`).join('')}<label class="qchip datebox${custom ? ' on' : ''}">${custom ? esc(fmtShort.format(parseKey(draft.due))) : 'Pick a date'}<input type="date" id="kb-date" value="${custom ? draft.due : ''}" aria-label="Pick a due date"></label></div></div>
<div class="acts${isNew ? ' one' : ''}">${isNew ? '' : `<button class="btn danger" id="kb-del" aria-label="Delete card">${ic('trash')}</button>`}<button class="btn pri" id="kb-save">${isNew ? 'Add card' : 'Save'}</button></div>
${!isNew ? `<div class="meta">Created ${esc(fmtShort.format(new Date(draft.createdAt)))}${draft.doneAt ? ` · done ${esc(fmtShort.format(new Date(draft.doneAt)))}` : ''}</div>` : ''}`
  }
  function labelChips() {
    return sortedLabels().map((l) => `<button class="lchip${draft.labels.includes(l.id) ? ' on' : ''}" data-lab="${l.id}" style="--l:${l.color}" aria-pressed="${draft.labels.includes(l.id)}"><i></i>${esc(l.name)}</button>`).join('') +
      `<button class="lchip newl" id="kb-newl">${ic('plus')}New label</button>`
  }
  function openEditor(c, col) {
    ensureLabels()
    draft = c ? { ...c, labels: [...(c.labels || [])], note: c.note || '' } : { id: null, title: '', note: '', col: col || COL_IDS[viewCol] || 'todo', labels: filter ? [filter] : [], due: null }
    openSheet(editorHTML(), () => { if (!c) setTimeout(() => { try { sbody.querySelector('#kb-title')?.focus({ preventScroll: true }) } catch {} }, 360) })
  }
  function readDraftInputs() {
    const t = sbody.querySelector('#kb-title'), n = sbody.querySelector('#kb-note')
    if (t) draft.title = t.value
    if (n) draft.note = n.value
  }
  function saveDraft() {
    readDraftInputs()
    const title = draft.title.trim().replace(/\s+/g, ' ')
    if (!title) { const t = sbody.querySelector('#kb-title'); t?.focus(); t?.animate?.([{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }], { duration: 260 }); return }
    const note = draft.note.trim()
    if (!draft.id) {
      const first = inCol(draft.col)[0]
      const c = { id: uid(), title, note, col: draft.col, order: first ? first.order - 1000 : 1000, labels: draft.labels.filter((id) => labels.has(id)), due: draft.due || null, createdAt: Date.now(), doneAt: draft.col === 'done' ? Date.now() : null }
      cards.set(c.id, c)
      saveCard(c)
      closeSheet()
      if (filter && !visible(c)) { filter = null; ctx.setState?.({ filter: null }) }
      renderAll()
      scrollToCol(COL_IDS.indexOf(c.col))
      const el = boardEl.querySelector(`.card[data-id="${c.id}"]`)
      if (el && !reduced) { el.classList.add('in'); el.style.setProperty('--i', 0); el.closest('.list').scrollTop = 0 }
      toast(`Added to ${colName(c.col)}`)
    } else {
      const c = cards.get(draft.id)
      if (!c) { closeSheet(); return }
      const colChanged = c.col !== draft.col
      Object.assign(c, { title, note, labels: draft.labels.filter((id) => labels.has(id)), due: draft.due || null })
      closeSheet()
      if (colChanged) { const first = inCol(draft.col)[0]; moveCard(c, draft.col, first ? first.order - 1000 : 1000) }
      else { saveCard(c); renderAll() }
    }
  }
  function deleteCard(c) {
    const copy = { ...c }
    cards.delete(c.id)
    del('card:' + c.id)
    closeSheet()
    renderAll()
    toast('Card deleted', { label: 'Undo', run: () => { cards.set(copy.id, copy); saveCard(copy); renderAll() } })
  }

  // board menu
  function menuHTML() {
    const n = counts()
    const usage = (id) => [...cards.values()].filter((c) => (c.labels || []).includes(id)).length
    return `<div class="shead"><h2>Board</h2><button class="iconbtn" data-close aria-label="Close">${ic('x')}</button></div>
<div class="fld"><div class="fl">Name</div><input class="inp" id="kb-bname" maxlength="40" value="${esc(board.name)}" placeholder="My board" autocomplete="off" enterkeyhint="done"></div>
<div class="fld"><div class="fl">Limit for Doing</div><div class="seg" style="--n:4" id="kb-wip">${WIP_CHOICES.map((w) => `<button data-wip="${w}" class="${(board.wip || 0) === w ? 'on' : ''}">${w ? nf.format(w) : 'Off'}</button>`).join('')}</div></div>
${labels.size ? `<div class="fld"><div class="fl">Labels</div>${sortedLabels().map((l) => `<div class="mrow" style="--l:${l.color}"><i></i><span>${esc(l.name)}</span><small>${plural(usage(l.id), 'card', 'cards')}</small><button data-dellab="${l.id}" aria-label="Delete label ${esc(l.name)}">${ic('trash')}</button></div>`).join('')}</div>` : ''}
<div class="fld" style="display:grid;gap:8px;margin-top:18px">
${n.done ? `<button class="btn sec2" id="kb-cleardone">Clear ${plural(n.done, 'done card', 'done cards')}</button>` : ''}
${hasSample() ? `<button class="btn danger" id="kb-clear-sample2">Remove example cards</button>` : ''}
<button class="btn pri" id="kb-bsave">Done</button></div>`
  }
  function openMenu() { openSheet(menuHTML()) }
  function saveMenu() {
    const v = (sbody.querySelector('#kb-bname')?.value || '').trim().replace(/\s+/g, ' ')
    const name = v || 'My board'
    if (name !== board.name) { board.name = name; saveBoard() }
    closeSheet()
    renderAll()
    if (!cards.size) renderEmpty()
  }
  function clearSample() {
    const gone = [...cards.values()].filter((c) => c.sample)
    gone.forEach((c) => { cards.delete(c.id); del('card:' + c.id) })
    closeSheet()
    filter = null; ctx.setState?.({ filter: null })
    boardEl.innerHTML = ''
    renderAll()
    toast('Example removed', { label: 'Undo', run: () => { gone.forEach((c) => { cards.set(c.id, c); saveCard(c) }); boardEl.innerHTML = ''; renderAll() } })
  }
  function clearDone() {
    const gone = inCol('done')
    gone.forEach((c) => { cards.delete(c.id); del('card:' + c.id) })
    closeSheet()
    if (!cards.size) boardEl.innerHTML = ''
    renderAll()
    toast(`Cleared ${plural(gone.length, 'card', 'cards')}`, { label: 'Undo', run: () => { gone.forEach((c) => { cards.set(c.id, c); saveCard(c) }); boardEl.innerHTML = ''; renderAll() } })
  }

  // example board
  function seedExample() {
    ensureLabels()
    const L = Object.fromEntries(sortedLabels().map((l) => [l.name, l.id]))
    const t = todayD(), now = Date.now()
    const d = (n) => keyOf(addDays(t, n))
    const rows = [
      ['todo', 'Fix login redirect on Safari', 'Users land on a blank page after the magic link.', ['Bug', 'Urgent'], d(0)],
      ['todo', 'Write the launch announcement', 'Short and friendly. Link to the changelog.', ['Marketing'], d(3)],
      ['todo', 'Interview three beta users', '', ['Research'], d(6)],
      ['todo', 'Export data as CSV', '', ['Feature'], null],
      ['doing', 'Onboarding screens v2', 'Final pass on empty states and copy.', ['Design', 'Feature'], d(1)],
      ['doing', 'Pricing page copy', '', ['Marketing'], d(-1)],
      ['doing', 'Dark mode polish', 'Check contrast on every chart.', ['Design'], null],
      ['done', 'Set up product analytics', '', ['Feature'], null],
      ['done', 'Weekly metrics review', '', ['Research'], null],
      ['done', 'App icon refresh', '', ['Design'], null]
    ]
    const ord = { todo: 0, doing: 0, done: 0 }
    rows.forEach(([col, title, note, labs, due], i) => {
      ord[col] += 1000
      const c = { id: uid() + i, title, note, col, order: ord[col], labels: labs.map((n) => L[n]).filter(Boolean), due, createdAt: now - (12 - i) * 36e5 * 7, doneAt: col === 'done' ? now - (i - 6) * 864e5 : null, sample: true }
      cards.set(c.id, c); saveCard(c)
    })
    boardEl.innerHTML = ''
    viewCol = 0; ctx.setState?.({ col: 0 })
    renderAll(true)
    toast('Long-press a card to drag it')
  }

  // ───────────────────────── events ─────────────────────────
  top.addEventListener('click', (e) => {
    const t = e.target
    if (t.closest('#kb-menu')) return openMenu()
    const tab = t.closest('.tab')
    if (tab) return scrollToCol(Number(tab.dataset.tab))
    const ch = t.closest('[data-filter]')
    if (ch) { filter = ch.dataset.filter || null; ctx.setState?.({ filter }); renderTop(); renderLists(); return }
    if (t.closest('#kb-clear-sample')) return clearSample()
  })
  boardEl.addEventListener('click', (e) => {
    const t = e.target
    if (performance.now() - suppressClick < 350) return
    if (t.closest('#kb-example')) return seedExample()
    if (t.closest('#kb-first')) return openEditor(null, 'todo')
    if (t.closest('#kb-retry')) return load()
    const add = t.closest('[data-add]')
    if (add) return openEditor(null, add.dataset.add)
    const el = t.closest('.card')
    if (!el) return
    const c = cards.get(el.dataset.id)
    if (!c) return
    if (t.closest('[data-adv]')) { buzz(8); return advance(c, el) }
    if (compact && c.col !== 'done') return advance(c, el)
    openEditor(c)
  })
  boardEl.addEventListener('keydown', (e) => {
    const el = e.target.classList?.contains('card') ? e.target : null
    if (!el || (e.key !== 'Enter' && e.key !== ' ')) return
    e.preventDefault()
    const c = cards.get(el.dataset.id)
    if (c) openEditor(c)
  })
  fab.addEventListener('click', () => openEditor(null, COL_IDS[viewCol]))

  sbody.addEventListener('click', (e) => {
    const t = e.target
    if (t.closest('[data-close]')) return closeSheet()
    // menu
    const w = t.closest('[data-wip]')
    if (w) { board.wip = Number(w.dataset.wip); saveBoard(); sbody.querySelectorAll('[data-wip]').forEach((b) => b.classList.toggle('on', b === w)); renderAll(); return }
    const dl = t.closest('[data-dellab]')
    if (dl) {
      const l = labels.get(dl.dataset.dellab)
      if (!l) return
      labels.delete(l.id); del('label:' + l.id)
      for (const c of cards.values()) if ((c.labels || []).includes(l.id)) { c.labels = c.labels.filter((x) => x !== l.id); saveCard(c) }
      if (filter === l.id) { filter = null; ctx.setState?.({ filter: null }) }
      const v = sbody.querySelector('#kb-bname')?.value
      sbody.innerHTML = menuHTML()
      if (v != null) sbody.querySelector('#kb-bname').value = v
      renderAll()
      return
    }
    if (t.closest('#kb-bsave')) return saveMenu()
    if (t.closest('#kb-cleardone')) return clearDone()
    if (t.closest('#kb-clear-sample2')) return clearSample()
    if (!draft) return
    // editor
    const sc = t.closest('[data-setcol]')
    if (sc) { draft.col = sc.dataset.setcol; sbody.querySelectorAll('[data-setcol]').forEach((b) => b.classList.toggle('on', b === sc)); return }
    const lb = t.closest('[data-lab]')
    if (lb) {
      const id = lb.dataset.lab
      draft.labels = draft.labels.includes(id) ? draft.labels.filter((x) => x !== id) : [...draft.labels, id]
      lb.classList.toggle('on', draft.labels.includes(id)); lb.setAttribute('aria-pressed', String(draft.labels.includes(id)))
      return
    }
    if (t.closest('#kb-newl')) { const r = sbody.querySelector('#kb-newrow'); r.classList.toggle('show'); if (r.classList.contains('show')) setTimeout(() => sbody.querySelector('#kb-lname')?.focus(), 50); return }
    const sw = t.closest('[data-sw]')
    if (sw) { sbody.querySelectorAll('[data-sw]').forEach((b) => b.classList.toggle('on', b === sw)); return }
    if (t.closest('#kb-laddok')) return addLabel()
    const dq = t.closest('[data-due]')
    if (dq) { draft.due = dq.dataset.due || null; refreshDue(); return }
    if (t.closest('#kb-save')) return saveDraft()
    if (t.closest('#kb-del')) { const c = cards.get(draft.id); if (c) deleteCard(c); return }
  })
  function refreshDue() {
    readDraftInputs()
    const box = sbody.querySelector('#kb-due')
    if (!box) return
    const q = dueQuick()
    const custom = draft.due && !q.some(([k]) => k === draft.due)
    box.querySelectorAll('[data-due]').forEach((b) => b.classList.toggle('on', (draft.due || '') === b.dataset.due))
    const lab = box.querySelector('.datebox')
    lab.classList.toggle('on', !!custom)
    lab.firstChild.textContent = custom ? fmtShort.format(parseKey(draft.due)) : 'Pick a date'
  }
  function addLabel() {
    const inp = sbody.querySelector('#kb-lname')
    const name = (inp?.value || '').trim().replace(/\s+/g, ' ')
    if (!name) { inp?.focus(); return }
    const existing = sortedLabels().find((l) => l.name.toLowerCase() === name.toLowerCase())
    let l = existing
    if (!l) {
      const color = sbody.querySelector('[data-sw].on')?.dataset.sw || LABEL_COLORS[6]
      l = { id: uid(), name, color, order: labels.size ? Math.max(...[...labels.values()].map((x) => x.order ?? 0)) + 1 : 0 }
      labels.set(l.id, l); saveLabel(l)
    }
    readDraftInputs()
    if (!draft.labels.includes(l.id)) draft.labels.push(l.id)
    sbody.querySelector('#kb-lgrid').innerHTML = labelChips()
    sbody.querySelector('#kb-newrow').classList.remove('show')
    inp.value = ''
  }
  sbody.addEventListener('change', (e) => {
    if (e.target.id === 'kb-date' && draft) { draft.due = e.target.value || null; refreshDue() }
  })
  sbody.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return
    if (e.target.id === 'kb-title') { e.preventDefault(); saveDraft() }
    else if (e.target.id === 'kb-lname') { e.preventDefault(); addLabel() }
    else if (e.target.id === 'kb-bname') { e.preventDefault(); saveMenu() }
  })
  const onKey = (e) => { if (e.key === 'Escape') { if (drag?.active) finishDrag(false); else closeSheet() } }
  document.addEventListener('keydown', onKey)
  cleanups.push(() => document.removeEventListener('keydown', onKey))
  layer.addEventListener('transitionend', () => { if (!sheetOpen) draft = null })

  // ───────────────────────── lifecycle ─────────────────────────
  cleanups.push(ctx.onPause?.(() => {
    app.classList.add('paused')
    if (drag) finishDrag(false)
    stopAll()
  }) || (() => {}))
  cleanups.push(ctx.onResume?.(() => {
    app.classList.remove('paused')
    // Another device may have moved cards while we were away: refresh quietly.
    if (!sheetOpen && !drag) load(true)
  }) || (() => {}))
  if (ctx.paused) app.classList.add('paused')

  // ───────────────────────── load ─────────────────────────
  let loading = false
  async function load(quiet = false) {
    if (loading) return
    loading = true
    if (!quiet && loaded) { loaded = false; boardEl.innerHTML = '<div class="col" style="--t:var(--sf2)"><div class="list" style="padding-top:16px">' + '<div class="sk" style="height:84px;flex:none"></div>'.repeat(3) + '</div></div>' }
    try {
      const rows = await ctx.store.list()
      const nc = new Map(), nl = new Map()
      let nb = null
      for (const r of rows || []) {
        const k = String(r?.key || ''), v = r?.value
        if (!v || typeof v !== 'object') continue
        if (k.startsWith('card:') && typeof v.title === 'string') {
          const col = COL_IDS.includes(v.col) ? v.col : 'todo'
          nc.set(v.id || k.slice(5), { ...v, id: v.id || k.slice(5), col, order: Number.isFinite(v.order) ? v.order : 0, labels: Array.isArray(v.labels) ? v.labels : [], note: v.note || '', createdAt: v.createdAt || r.updatedAt || Date.now() })
        } else if (k.startsWith('label:') && v.name) nl.set(v.id || k.slice(6), { ...v, id: v.id || k.slice(6) })
        else if (k === 'board') nb = v
      }
      if (quiet && drag) return
      cards.clear(); nc.forEach((v, k) => cards.set(k, v))
      labels.clear(); nl.forEach((v, k) => labels.set(k, v))
      if (nb) board = { name: typeof nb.name === 'string' && nb.name ? nb.name : 'My board', wip: WIP_CHOICES.includes(Number(nb.wip)) ? Number(nb.wip) : 3 }
      loaded = true
      if (!quiet) boardEl.innerHTML = ''
      renderAll(!quiet)
    } catch (e) {
      if (!quiet) { loaded = false; renderError(e) }
    } finally { loading = false }
  }
  await load()
}
