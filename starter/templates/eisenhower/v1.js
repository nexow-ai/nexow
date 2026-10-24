// nexow:mobile-ready
// Priority Matrix — an Eisenhower board: four squares on a dot-grid page, urgency across,
// importance down. Add a task into a square, long-press and drag it to another one, tick it off.
//
// STORAGE (ctx.store, one key per task so two devices merge instead of overwriting)
//   task:<id> -> { id, text, q:1|2|3|4, order:number, createdAt:ms, doneAt:ms|null, sample?:true }
//                q1 Do first (urgent + important)   q2 Schedule (important, not urgent)
//                q3 Delegate (urgent, not important) q4 Drop (neither)
//   meta      -> { seeded:true }   set once the first-launch examples were written
// Order inside a square is fractional (a drop lands between its two neighbours, so only the
// moved task is written). Done tasks stay in a Done list (restorable) and are pruned after 60 days.
// ctx.state (UI prefs only): { addQ } the square the composer adds into.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('pm')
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
  const Q = [null,
    { id: 1, name: 'Do first', short: 'Do', axis: 'Urgent · Important', tag: 'Nothing on fire', ax2: 'Urgent + important', tip: 'Do it today, ideally first thing.', hint: 'Deadlines, crises, today’s must-dos', light: '#e5484d', dark: '#ff6b6b' },
    { id: 2, name: 'Schedule', short: 'Plan', axis: 'Important · Not urgent', tag: 'Plan ahead', ax2: 'Important', tip: 'Give it a time slot before it turns urgent.', hint: 'Goals, health, learning — the work that compounds', light: '#2f6fde', dark: '#7aa9ff' },
    { id: 3, name: 'Delegate', short: 'Delegate', axis: 'Urgent · Not important', tag: 'Hand it off', ax2: 'Urgent', tip: 'Who else could do this? Hand it off or batch it.', hint: 'Interruptions, errands, other people’s asks', light: '#c27400', dark: '#f5b544' },
    { id: 4, name: 'Drop', short: 'Drop', axis: 'Not urgent · Not important', tag: 'Let it go', ax2: 'Neither', tip: 'Let it go, or only do it when everything else is done.', hint: 'Busywork and time sinks', light: '#6b7280', dark: '#a1a1aa' }
  ]
  let colors = {}
  function applyVars() {
    const dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const bg = dark ? mix(bg0, '#1c2030', 0.35) : mix(bg0, '#f3efe6', 0.85)
    const ink = dark ? '#f4f3ef' : '#16181d'
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#ffffff', 0.06) : '#ffffff',
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix(bg, '#16181d', 0.05),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.45),
      '--fa': mix(tx, bg, 0.62),
      '--hair': dark ? mix(bg, tx, 0.14) : mix(bg, tx, 0.1),
      '--dot': dark ? mix(bg, tx, 0.16) : mix(bg, tx, 0.13),
      '--ink': ink,
      '--on-ink': dark ? '#16181d' : '#ffffff',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(40,30,10,.05), 0 6px 18px rgba(40,30,10,.07)',
      '--lift': dark ? '0 18px 44px rgba(0,0,0,.65)' : '0 18px 40px rgba(30,25,10,.24)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.12)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(25,20,10,.32)'
    }
    for (let i = 1; i <= 4; i++) {
      const qc = dark ? Q[i].dark : Q[i].light
      colors[i] = qc
      v[`--q${i}`] = qc
      v[`--q${i}t`] = dark ? mix(bg, qc, 0.13) : mix('#ffffff', qc, 0.075)
      v[`--q${i}b`] = dark ? mix(bg, qc, 0.3) : mix('#ffffff', qc, 0.22)
      v[`--q${i}i`] = dark ? mix(qc, '#ffffff', 0.25) : mix(qc, '#000000', 0.22)
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const pf = new Intl.NumberFormat(LOC, { style: 'percent', maximumFractionDigits: 0 })
  const fmtHead = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric' })
  const fmtDay = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'short', day: 'numeric' })
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  const dayStart = (t = Date.now()) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }
  const buzz = (ms) => { try { navigator.vibrate?.(ms) } catch {} }
  // short UI timeouts (animations, sheet close) are tracked so an unmount never runs them late
  const timers = new Set()
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); fn() }, ms); timers.add(id); return id }
  cleanups.push(() => { timers.forEach(clearTimeout); timers.clear() })
  const I = {
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    more: '<circle cx="5.5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
    trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12.5h8L17 7"/>',
    undo: '<path d="M9 7L4.5 11.5 9 16"/><path d="M5 11.5h9.5a5 5 0 0 1 0 10H12"/>',
    chev: '<path d="M9 6l6 6-6 6"/>',
    spark: '<path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z"/><path d="M18.5 16l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>'
  }
  const ic = (k, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[k]}</svg>`

  // ───────────────────────── model ─────────────────────────
  const tasks = new Map()
  let addQ = [1, 2, 3, 4].includes(Number(ctx.state?.addQ)) ? Number(ctx.state.addQ) : 1
  let loaded = false
  let compact = false
  const openIn = (q) => [...tasks.values()].filter((t) => !t.doneAt && t.q === q).sort((a, b) => a.order - b.order || b.createdAt - a.createdAt)
  const openAll = () => [...tasks.values()].filter((t) => !t.doneAt)
  const doneAll = () => [...tasks.values()].filter((t) => t.doneAt).sort((a, b) => b.doneAt - a.doneAt)
  const doneToday = () => doneAll().filter((t) => t.doneAt >= dayStart()).length
  const hasSample = () => [...tasks.values()].some((t) => t.sample)
  const between = (a, b) => (a == null && b == null ? 1000 : a == null ? b - 1000 : b == null ? a + 1000 : (a + b) / 2)
  const topOrder = (q) => { const f = openIn(q)[0]; return f ? f.order - 1000 : 1000 }

  // ───────────────────────── storage ─────────────────────────
  const saveErr = () => toast('Couldn’t save. Check your connection.')
  const put = (k, v) => Promise.resolve().then(() => ctx.store.put(k, v)).then((ok) => { if (ok === false) saveErr() }).catch(saveErr)
  const del = (k) => Promise.resolve().then(() => ctx.store.delete(k)).catch(saveErr)
  const saveTask = (t) => put('task:' + t.id, { ...t })

  const SAMPLES = [
    [1, 'Submit the tax return — due Friday'], [1, 'Fix the checkout bug customers hit'], [1, 'Call the vet about Milo'],
    [2, 'Plan next quarter’s goals'], [2, 'Book the annual check-up'], [2, 'Read 20 pages of Deep Work'], [2, 'Start the Spanish course'],
    [3, 'Reply to the vendor survey'], [3, 'Pick up the dry cleaning'], [3, 'Book a room for the offsite'],
    [4, 'Reorganize the bookmarks bar'], [4, 'Check the news again']
  ]
  function addSamples() {
    const now = Date.now()
    const made = []
    SAMPLES.forEach(([q, text], i) => {
      const t = { id: 'ex' + uid() + i, text, q, order: (i + 1) * 1000, createdAt: now - (SAMPLES.length - i) * 6e4, doneAt: null, sample: true }
      tasks.set(t.id, t); saveTask(t); made.push(t)
    })
    const d = { id: 'ex' + uid() + 'd', text: 'Answer Dana’s email', q: 1, order: 0, createdAt: now - 36e5, doneAt: now - 20 * 6e4, sample: true }
    tasks.set(d.id, d); saveTask(d)
    return made
  }

  // ───────────────────────── DOM shell ─────────────────────────
  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Rounded", "SF Pro Display", Inter, system-ui, sans-serif'
  const style = document.createElement('style')
  style.textContent = `
#root.pm{overflow:hidden!important;padding-bottom:0!important}
#root #pm-root{position:relative;height:100%;min-height:0;width:100%;display:flex;flex-direction:column;overflow:hidden!important;font-family:${FONT};color:var(--tx);background:var(--bg);font-variant-numeric:tabular-nums;-webkit-tap-highlight-color:transparent;-webkit-font-smoothing:antialiased;letter-spacing:-.01em}
#root #pm-root *{max-width:none!important;box-sizing:border-box}
#root #pm-root svg,#root #pm-root canvas{max-height:none!important;max-width:none!important}
#pm-root button{min-height:0;min-width:0;font:inherit;font-size:inherit;overflow-wrap:normal;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;touch-action:manipulation;-webkit-user-select:none;user-select:none}
#pm-root h1,#pm-root h2,#pm-root h3,#pm-root p,#pm-root label{overflow-wrap:normal;margin:0}
#pm-root input,#pm-root textarea{font:inherit;font-size:16px;color:var(--tx);min-height:0}
#root #pm-root [role=dialog]{max-width:none!important;max-height:92%!important;overflow:hidden}
#pm-root .ic{width:22px;height:22px;display:block;flex:none}
#pm-root .top{flex:none;padding:12px 16px 0}
#pm-root .hd{display:flex;align-items:center;gap:10px;padding-top:2px}
#pm-root .hd .t{flex:1;min-width:0}
#pm-root .eyebrow{font-size:13px;font-weight:650;color:var(--mu);letter-spacing:.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#pm-root h1{font-size:clamp(22px,7.1vw,29px);line-height:1.1;font-weight:820;letter-spacing:-.035em;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--ink)}
#pm-root .donep{flex:none;display:flex;align-items:center;gap:6px;height:40px;padding:0 14px 0 10px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:14px;font-weight:750;white-space:nowrap;transition:transform .18s cubic-bezier(.3,1.6,.5,1),background .2s,box-shadow .2s}
#pm-root .donep .ck{width:22px;height:22px;border-radius:50%;display:grid;place-items:center;background:var(--ink);color:var(--on-ink)}
#pm-root .donep .ck .ic{width:14px;height:14px;stroke-width:3}
#pm-root .donep:active{transform:scale(.94)}
#pm-root .donep.over{transform:scale(1.12);box-shadow:0 0 0 3px var(--ink),var(--lift)}
#pm-root .donep.bump{animation:pm-bump .5s cubic-bezier(.3,1.6,.5,1)}
@keyframes pm-bump{40%{transform:scale(1.18)}}
#pm-root .iconbtn{width:40px;height:40px;border-radius:50%;display:grid;place-items:center;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--tx);flex:none;transition:transform .15s}
#pm-root .iconbtn:active{transform:scale(.9)}
#pm-root .bal{margin-top:12px;display:flex;flex-direction:column;gap:7px}
#pm-root .bar{display:flex;gap:3px;height:8px;border-radius:4px;overflow:hidden;background:var(--sf2)}
#pm-root .bar i{display:block;height:100%;border-radius:2px;transition:flex-grow .6s cubic-bezier(.2,.8,.2,1);flex:0 0 auto}
#pm-root .bal .cap{display:flex;gap:12px;font-size:13px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden}
#pm-root .bal .cap b{color:var(--tx);font-weight:750}
#pm-root .bal .cap span.r{margin-left:auto}
#pm-root .banner{margin-top:10px;display:flex;align-items:center;gap:10px;padding:8px 8px 8px 12px;border-radius:16px;background:var(--sf);border:1px dashed var(--hair);font-size:13px;color:var(--mu);line-height:1.3}
#pm-root .banner .ic{color:var(--q3);width:20px;height:20px}
#pm-root .banner span{flex:1;min-width:0}
#pm-root .banner b{color:var(--tx);font-weight:700}
#pm-root .banner button{flex:none;height:34px;padding:0 12px;border-radius:12px;background:var(--sf2);font-weight:700;font-size:13px;color:var(--tx);white-space:nowrap}
#pm-root .banner button.go{background:var(--ink);color:var(--on-ink)}
#pm-root .board{flex:1;min-height:0;display:grid;grid-template-columns:18px 1fr 1fr;grid-template-rows:auto 1fr 1fr;gap:8px 8px;padding:10px 16px 10px 10px;background-image:radial-gradient(var(--dot) 1px,transparent 1.2px);background-size:14px 14px;background-position:-3px -3px}
#pm-root .ax{font-size:11px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:var(--fa);white-space:nowrap;display:flex;align-items:center;gap:6px}
#pm-root .ax.c{justify-content:center;padding:0 0 1px}
#pm-root .ax.c::before,#pm-root .ax.c::after{content:"";flex:1;height:1px;background:var(--hair)}
#pm-root .ax.r{writing-mode:vertical-rl;transform:rotate(180deg);justify-content:center}
#pm-root .ax.r::before,#pm-root .ax.r::after{content:"";flex:1;width:1px;background:var(--hair)}
#pm-root .quad{position:relative;min-height:0;min-width:0;display:flex;flex-direction:column;border-radius:22px;background:var(--qt);border:1px solid var(--qb);box-shadow:var(--shadow);overflow:hidden;transition:transform .2s cubic-bezier(.3,1.5,.5,1),box-shadow .2s,border-color .2s}
#pm-root .quad.over{transform:scale(1.025);border-color:var(--qc);box-shadow:0 0 0 2px var(--qc),var(--lift)}
#pm-root .quad.pulse{animation:pm-pulse .55s cubic-bezier(.3,1.6,.5,1)}
@keyframes pm-pulse{35%{transform:scale(1.03)}}
#pm-root .qh{flex:none;display:flex;align-items:center;gap:8px;padding:11px 10px 6px 12px;text-align:left;width:100%}
#pm-root .qh .n{flex:none;width:22px;height:22px;border-radius:8px;display:grid;place-items:center;background:var(--qc);color:var(--on-ink);font-size:12px;font-weight:850}
#pm-root .qh .nm{flex:1;min-width:0;font-size:15px;font-weight:800;color:var(--qi);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:-.02em}
#pm-root .qh .ct{flex:none;font-size:15px;font-weight:800;color:var(--qi);opacity:.75}
#pm-root .qh:active .nm{opacity:.6}
#pm-root .list{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:2px 6px 8px;display:flex;flex-direction:column;gap:5px;scrollbar-width:none}
#pm-root .list::-webkit-scrollbar{display:none}
#pm-root .list.fade{-webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 26px),transparent);mask-image:linear-gradient(to bottom,#000 calc(100% - 26px),transparent)}
#pm-root .list.fade.end{-webkit-mask-image:none;mask-image:none}
#pm-root .task{position:relative;flex:none;display:flex;align-items:flex-start;gap:2px;min-height:40px;padding:3px 8px 3px 0;border-radius:13px;background:var(--sf);border:var(--border);box-shadow:${'0 1px 1.5px rgba(30,25,10,.06)'};transition:transform .18s,opacity .25s;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;cursor:grab}
#pm-root .task.in{animation:pm-in .42s cubic-bezier(.2,.9,.25,1.15) both;animation-delay:calc(var(--i,0) * 32ms)}
@keyframes pm-in{from{opacity:0;transform:translateY(8px) scale(.96)}}
#pm-root .task.press{transform:scale(.97)}
#pm-root .task.gone{opacity:.25}
#pm-root .task.ins::before{content:"";position:absolute;left:6px;right:6px;top:-4px;height:3px;border-radius:2px;background:var(--qc)}
#pm-root .list.ins-end::after{content:"";flex:none;height:3px;border-radius:2px;margin:0 6px;background:var(--qc)}
#pm-root .chk{flex:none;width:34px;height:34px;display:grid;place-items:center}
#pm-root .chk i{width:20px;height:20px;border-radius:50%;border:2px solid var(--qc);display:grid;place-items:center;color:var(--on-ink);transition:background .2s,transform .25s cubic-bezier(.3,1.8,.5,1)}
#pm-root .chk .ic{width:13px;height:13px;stroke-width:3.2;opacity:0;transform:scale(.4);transition:opacity .15s,transform .25s cubic-bezier(.3,1.8,.5,1)}
#pm-root .task.ex .chk i{border-style:dashed}
#pm-root .task.done .chk i{background:var(--qc);transform:scale(1.12)}
#pm-root .task.done .chk .ic{opacity:1;transform:scale(1)}
#pm-root .task.done .tt{color:var(--fa);text-decoration:line-through;text-decoration-color:var(--qc)}
#pm-root .task.out{transition:opacity .28s,transform .28s,height .3s .1s,min-height .3s .1s,padding .3s .1s,margin .3s .1s;opacity:0;transform:translateX(18px) scale(.96)}
#pm-root .tt{flex:1;min-width:0;padding:0;margin:6px 0 5px;font-size:14px;line-height:1.28;font-weight:520;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:break-word;transition:color .2s}
#pm-root .empty{flex:1;display:flex;flex-direction:column;justify-content:center;gap:4px;padding:4px 8px 10px;font-size:13px;line-height:1.35;color:var(--qi);opacity:.62;font-weight:550}
#pm-root .empty small{font-size:12px;font-weight:700;letter-spacing:.02em;opacity:.8}
#pm-root .more{flex:none;font-size:12.5px;font-weight:750;color:var(--qi);opacity:.8;padding:4px 8px;text-align:left;white-space:nowrap}
#pm-root .composer{flex:none;padding:8px 16px max(14px,env(safe-area-inset-bottom));display:flex;flex-direction:column;gap:8px;background:linear-gradient(to bottom,transparent,var(--bg) 14px)}
#pm-root .qseg{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;padding:3px;border-radius:14px;background:var(--sf2)}
#pm-root .qseg button{height:32px;border-radius:11px;display:flex;align-items:center;justify-content:center;gap:5px;font-size:13px;font-weight:700;color:var(--mu);white-space:nowrap;transition:background .2s,color .2s,transform .15s}
#pm-root .qseg button i{width:8px;height:8px;border-radius:3px;background:var(--qc);flex:none}
#pm-root .qseg button.on{background:var(--sf);color:var(--qi);box-shadow:var(--shadow)}
#pm-root .qseg button:active{transform:scale(.95)}
#pm-root .addrow{display:flex;gap:8px;margin:0}
#pm-root .addrow input{flex:1;min-width:0;height:48px;border-radius:16px;border:1px solid var(--hair);background:var(--sf);padding:0 14px;outline:none;box-shadow:var(--shadow);transition:border-color .2s,box-shadow .2s}
#pm-root .addrow input:focus{border-color:var(--qc)}
#pm-root .addrow input::placeholder{color:var(--fa)}
#pm-root .addbtn{flex:none;width:48px;height:48px;border-radius:16px;display:grid;place-items:center;background:var(--qc);color:var(--on-ink);transition:transform .15s,background .25s}
#pm-root .addbtn .ic{width:24px;height:24px;stroke-width:2.6}
#pm-root .addbtn:active{transform:scale(.9)}
#pm-root .toast{position:absolute;left:16px;right:16px;bottom:calc(118px + env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;gap:10px;min-height:46px;padding:6px 6px 6px 16px;border-radius:16px;background:var(--ink);color:var(--on-ink);font-size:14px;font-weight:600;box-shadow:var(--lift);opacity:0;transform:translateY(12px) scale(.98);pointer-events:none;transition:opacity .22s,transform .3s cubic-bezier(.2,.9,.3,1.2)}
#pm-root.compact .toast{bottom:10px}
#pm-root .toast.show{opacity:1;transform:none;pointer-events:auto}
#pm-root .toast span{flex:1;min-width:0}
#pm-root .toast button{flex:none;height:34px;padding:0 12px;border-radius:11px;font-weight:800;color:var(--on-ink);background:color-mix(in srgb,var(--on-ink) 14%,transparent)}
#pm-root .toast button:empty{display:none}
#pm-root .ghost{position:absolute;left:0;top:0;z-index:40;pointer-events:none;box-shadow:var(--lift);border-color:var(--qc);transition:none;cursor:grabbing;opacity:.97}
#pm-root.dragging .list{overflow:hidden}
#pm-root .fx{position:absolute;inset:0;z-index:35;pointer-events:none;width:100%;height:100%}
#pm-root .sk{flex:1;min-height:0;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:8px;padding:16px}
#pm-root .sk i,#pm-root .skl{display:block;border-radius:22px;background:linear-gradient(100deg,var(--sf2) 30%,var(--sf) 50%,var(--sf2) 70%);background-size:300% 100%;animation:pm-sh 1.3s linear infinite}
#pm-root .skl{height:14px;border-radius:7px;width:40%;margin:16px 16px 0}
@keyframes pm-sh{from{background-position:100% 0}to{background-position:0 0}}
#pm-root .err{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;text-align:center}
#pm-root .err h2{font-size:20px;font-weight:800;color:var(--ink)}
#pm-root .err p{font-size:14px;color:var(--mu);max-width:280px!important;line-height:1.4}
#pm-root .btn{height:48px;padding:0 20px;border-radius:16px;font-weight:750;font-size:16px;display:flex;align-items:center;justify-content:center;gap:8px;white-space:nowrap;transition:transform .15s}
#pm-root .btn:active{transform:scale(.96)}
#pm-root .btn.pri{background:var(--ink);color:var(--on-ink)}
#pm-root .btn.sec{background:var(--sf2);color:var(--tx)}
#pm-root .btn.danger{background:color-mix(in srgb,var(--q1) 12%,transparent);color:var(--q1i)}
#pm-root .layer{position:absolute;inset:0;z-index:50;display:none}
#pm-root .layer.show{display:block}
#pm-root .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#pm-root .layer.open .scrim{opacity:1}
#pm-root .panel{position:absolute;left:0;right:0;bottom:0;max-height:90%;display:flex;flex-direction:column;background:var(--bg);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1)}
#pm-root .layer.open .panel{transform:none}
#pm-root .panel.drag{transition:none}
#pm-root .grab{flex:none;padding:8px 0 4px;touch-action:none;cursor:grab;display:flex;justify-content:center}
#pm-root .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#pm-root .sbody{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:4px 16px max(22px,env(safe-area-inset-bottom))}
#pm-root .shead{display:flex;align-items:center;gap:10px;margin:4px 0 14px}
#pm-root .shead h2{flex:1;min-width:0;font-size:22px;font-weight:820;letter-spacing:-.03em;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#pm-root .shead .n{flex:none;width:30px;height:30px;border-radius:10px;display:grid;place-items:center;background:var(--qc);color:var(--on-ink);font-weight:850;font-size:15px}
#pm-root .fl{font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--mu);margin:16px 0 8px}
#pm-root textarea.inp{width:100%;min-height:84px;resize:none;border-radius:16px;border:1px solid var(--hair);background:var(--sf);padding:12px 14px;outline:none;line-height:1.4;font-size:17px;font-weight:550}
#pm-root textarea.inp:focus{border-color:var(--ink)}
#pm-root .pick{display:grid;grid-template-columns:1fr 1fr;gap:8px}
#pm-root .pick .axl{font-size:11px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--fa);text-align:center}
#pm-root .pick button{position:relative;min-height:74px;border-radius:18px;padding:10px 12px;text-align:left;display:flex;flex-direction:column;gap:2px;background:var(--qt);border:2px solid transparent;transition:transform .15s,border-color .2s}
#pm-root .pick button b{font-size:15px;font-weight:800;color:var(--qi)}
#pm-root .pick button small{font-size:12px;color:var(--mu);font-weight:550;line-height:1.3}
#pm-root .pick button.on{border-color:var(--qc)}
#pm-root .pick button.on::after{content:"";position:absolute;top:10px;right:10px;width:10px;height:10px;border-radius:50%;background:var(--qc)}
#pm-root .pick button:active{transform:scale(.96)}
#pm-root .acts{display:grid;grid-template-columns:48px 1fr 1.3fr;gap:8px;margin-top:20px}
#pm-root .acts .btn{padding:0 10px}
#pm-root .meta{margin-top:12px;font-size:13px;color:var(--fa);text-align:center}
#pm-root .tip{display:flex;gap:10px;align-items:flex-start;padding:12px 14px;border-radius:16px;background:var(--qt);color:var(--qi);font-size:14px;font-weight:600;line-height:1.35;margin-bottom:12px}
#pm-root .tip .ic{width:20px;height:20px;flex:none;color:var(--qc)}
#pm-root .srows{display:flex;flex-direction:column;gap:6px}
#pm-root .srows .task{min-height:48px;padding:5px 10px 5px 2px;align-items:center;cursor:default}
#pm-root .srows .tt{-webkit-line-clamp:4;font-size:15px}
#pm-root .srows .go{flex:none;color:var(--fa)}
#pm-root .srows .go .ic{width:18px;height:18px}
#pm-root .sadd{display:flex;gap:8px;margin-top:12px}
#pm-root .sadd input{flex:1;min-width:0;height:48px;border-radius:16px;border:1px solid var(--hair);background:var(--sf);padding:0 14px;outline:none}
#pm-root .sadd input:focus{border-color:var(--qc)}
#pm-root .dgrp{font-size:13px;font-weight:750;color:var(--mu);margin:16px 0 6px}
#pm-root .drow{display:flex;align-items:center;gap:10px;min-height:48px;padding:4px 4px 4px 12px;border-radius:14px;background:var(--sf);border:var(--border);margin-bottom:6px}
#pm-root .drow i{flex:none;width:9px;height:9px;border-radius:3px;background:var(--qc)}
#pm-root .drow span{flex:1;min-width:0;font-size:15px;color:var(--mu);text-decoration:line-through;text-decoration-color:var(--hair);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#pm-root .drow small{flex:none;font-size:12.5px;color:var(--fa);font-weight:600}
#pm-root .drow button{flex:none;width:40px;height:40px;border-radius:12px;display:grid;place-items:center;color:var(--mu)}
#pm-root .drow button .ic{width:19px;height:19px}
#pm-root .drow button:active{background:var(--sf2)}
#pm-root .snone{padding:28px 10px;text-align:center;color:var(--mu);font-size:15px;line-height:1.45}
#pm-root .guide{display:grid;grid-template-columns:1fr 1fr;gap:8px}
#pm-root .guide div{border-radius:18px;padding:12px;background:var(--qt);display:flex;flex-direction:column;gap:3px}
#pm-root .guide b{font-size:15px;font-weight:800;color:var(--qi)}
#pm-root .guide em{font-style:normal;font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--qc)}
#pm-root .guide small{font-size:13px;color:var(--mu);line-height:1.35}
#pm-root .mbtns{display:grid;gap:8px;margin-top:18px}
#pm-root.compact .top{padding:10px 12px 0}
#pm-root.compact h1{font-size:19px}
#pm-root.compact .eyebrow,#pm-root.compact .bal,#pm-root.compact .banner,#pm-root.compact .composer,#pm-root.compact .ax{display:none}
#pm-root.compact .donep{height:32px;font-size:13px;padding:0 10px 0 6px}
#pm-root.compact .donep .ck{width:20px;height:20px}
#pm-root.compact .iconbtn{width:32px;height:32px}
#pm-root.compact .iconbtn .ic{width:18px;height:18px}
#pm-root.compact .board{grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;padding:8px 12px 12px;gap:6px}
#pm-root.compact .quad{border-radius:18px}
#pm-root.compact .qh{padding:8px 8px 3px 10px;gap:6px}
#pm-root.compact .qh .n{width:18px;height:18px;border-radius:6px;font-size:11px}
#pm-root.compact .qh .nm,#pm-root.compact .qh .ct{font-size:13px}
#pm-root.compact .list{padding:0 5px 5px;gap:3px;overflow:hidden}
#pm-root.compact .task{min-height:0;padding:0 6px 0 0;border-radius:10px}
#pm-root.compact .chk{width:26px;height:26px}
#pm-root.compact .chk i{width:15px;height:15px}
#pm-root.compact .tt{display:block;font-size:12px;margin:6px 0 5px;white-space:nowrap;text-overflow:ellipsis}
#pm-root.compact .empty{font-size:11.5px;padding:0 6px 6px}
#pm-root.compact .empty small{display:none}
@media (prefers-reduced-motion:reduce){#pm-root *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'pm-root'
  root.replaceChildren(style, app)
  applyVars()
  cleanups.push(ctx.onThemeChange?.(() => applyVars()) || (() => {}))

  // skeleton before the first await
  app.innerHTML = `<div class="skl"></div><div class="skl" style="width:62%;height:26px;margin-top:8px"></div><div class="sk"><i></i><i></i><i></i><i></i></div>`

  // ───────────────────────── one loop for tweens + particles ─────────────────────────
  const jobs = new Set()
  let raf = 0
  function frame(now) {
    raf = 0
    if (ctx.paused) return
    for (const j of [...jobs]) { let alive = false; try { alive = j.step(now) } catch {} if (!alive) jobs.delete(j) }
    if (jobs.size) raf = requestAnimationFrame(frame)
  }
  const kick = () => { if (!raf && jobs.size && !ctx.paused) raf = requestAnimationFrame(frame) }
  cleanups.push(ctx.onPause?.(() => { if (raf) cancelAnimationFrame(raf); raf = 0 }) || (() => {}))
  cleanups.push(ctx.onResume?.(() => { renderAll(); kick(); refresh() }) || (() => {}))
  cleanups.push(() => { if (raf) cancelAnimationFrame(raf); raf = 0; jobs.clear() })

  function tweenNum(el, to) {
    if (!el) return
    const from = Number(el.dataset.v ?? to)
    el.dataset.v = to
    if (reduced || from === to) { el.textContent = nf.format(to); return }
    const t0 = performance.now(), dur = 420
    el.textContent = nf.format(from)
    jobs.add({ step(now) { const k = Math.min(1, (now - t0) / dur); const e = 1 - Math.pow(1 - k, 3); el.textContent = nf.format(Math.round(from + (to - from) * e)); return k < 1 } })
    kick()
  }

  // particles (one canvas; the loop idles when none are left)
  let fx = null, fxc = null, parts = []
  function ensureFx() {
    if (fx && fx.isConnected) return true
    fx = document.createElement('canvas'); fx.className = 'fx'
    app.appendChild(fx)
    fxc = fx.getContext('2d')
    return !!fxc
  }
  const fxJob = {
    step(now) {
      if (!fx || !fxc) return false
      const r = app.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1)
      const W = Math.round(r.width * dpr), H = Math.round(r.height * dpr)
      if (fx.width !== W || fx.height !== H) { fx.width = W; fx.height = H }
      fxc.setTransform(dpr, 0, 0, dpr, 0, 0)
      fxc.clearRect(0, 0, r.width, r.height)
      const dt = Math.min(32, now - (fxJob.last || now)) / 16.7
      fxJob.last = now
      parts = parts.filter((p) => (p.life -= dt) > 0)
      for (const p of parts) {
        p.vy += p.g * dt; p.vx *= 0.985; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt
        fxc.globalAlpha = Math.min(1, p.life / 22)
        fxc.fillStyle = p.c
        fxc.save(); fxc.translate(p.x, p.y); fxc.rotate(p.rot)
        if (p.sq) fxc.fillRect(-p.s, -p.s * 0.5, p.s * 2, p.s); else { fxc.beginPath(); fxc.arc(0, 0, p.s, 0, 6.283); fxc.fill() }
        fxc.restore()
      }
      fxc.globalAlpha = 1
      if (!parts.length) { fxc.clearRect(0, 0, r.width, r.height); fxJob.last = 0; return false }
      return true
    }
  }
  function burst(x, y, color, n = 14) {
    if (reduced || !ensureFx()) return
    const ar = app.getBoundingClientRect()
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 6.283 + Math.random() * 0.4, v = 2 + Math.random() * 2.6
      parts.push({ x: x - ar.left, y: y - ar.top, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 1, g: 0.12, life: 26 + Math.random() * 14, s: 1.6 + Math.random() * 2, c: i % 3 ? color : colors[2 + (i % 2)], rot: 0, vr: 0, sq: false })
    }
    jobs.add(fxJob); kick()
  }
  function confetti() {
    if (reduced || !ensureFx()) return
    const r = app.getBoundingClientRect()
    for (let i = 0; i < 90; i++) {
      parts.push({ x: r.width * (0.15 + Math.random() * 0.7), y: r.height * 0.35, vx: (Math.random() - 0.5) * 9, vy: -6 - Math.random() * 7, g: 0.22, life: 70 + Math.random() * 40, s: 3 + Math.random() * 3, c: colors[1 + (i % 4)], rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, sq: true })
    }
    jobs.add(fxJob); kick()
  }

  // ───────────────────────── toast ─────────────────────────
  let toastEl = null, toastT = 0, toastAct = null
  function toast(msg, action) {
    if (!toastEl || !toastEl.isConnected) return
    toastEl.querySelector('span').textContent = msg
    toastEl.querySelector('button').textContent = action ? action.label : ''
    toastAct = action?.run || null
    toastEl.classList.add('show')
    clearTimeout(toastT)
    toastT = setTimeout(hideToast, action ? 4500 : 2400)
  }
  function hideToast() { clearTimeout(toastT); toastEl?.classList.remove('show'); toastAct = null }
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── layout ─────────────────────────
  let boardEl, balEl, bannerEl, donePill, inputEl, segEl, addBtn, layer, panel, sbody, grab
  function buildShell() {
    app.innerHTML = `
<div class="top">
  <div class="hd"><div class="t"><div class="eyebrow" id="pm-date"></div><h1>Priority Matrix</h1></div>
    <button class="donep" id="pm-done" aria-label="Done list"><span class="ck">${ic('check')}</span><span><b id="pm-donen" data-v="0">0</b> done</span></button>
    <button class="iconbtn" id="pm-menu" aria-label="Menu">${ic('more')}</button></div>
  <div class="bal" id="pm-bal"></div>
  <div id="pm-banner"></div>
</div>
<div class="board" id="pm-board"></div>
<div class="composer">
  <div class="qseg" id="pm-seg" role="radiogroup" aria-label="Add into">${[1, 2, 3, 4].map((i) => `<button role="radio" data-addq="${i}" style="--qc:var(--q${i});--qi:var(--q${i}i)"><i></i>${Q[i].short}</button>`).join('')}</div>
  <form class="addrow" id="pm-form"><input id="pm-input" maxlength="140" autocomplete="off" enterkeyhint="done" aria-label="New task"><button class="addbtn" id="pm-add" type="submit" aria-label="Add task">${ic('plus')}</button></form>
</div>
<div class="toast" role="status" aria-live="polite"><span></span><button type="button"></button></div>
<div class="layer" id="pm-layer"><div class="scrim"></div><div class="panel" role="dialog" aria-modal="true"><div class="grab"><i></i></div><div class="sbody"></div></div></div>`
    boardEl = app.querySelector('#pm-board')
    balEl = app.querySelector('#pm-bal')
    bannerEl = app.querySelector('#pm-banner')
    donePill = app.querySelector('#pm-done')
    inputEl = app.querySelector('#pm-input')
    segEl = app.querySelector('#pm-seg')
    addBtn = app.querySelector('#pm-add')
    toastEl = app.querySelector('.toast')
    layer = app.querySelector('#pm-layer')
    panel = layer.querySelector('.panel')
    sbody = layer.querySelector('.sbody')
    grab = layer.querySelector('.grab')
    toastEl.querySelector('button').addEventListener('click', () => { const f = toastAct; hideToast(); if (f) f() })
    app.querySelector('#pm-form').addEventListener('submit', (e) => { e.preventDefault(); addFromComposer() })
    bindSheet()
    bindDrag()
    fx = null
    syncComposer()
  }
  function syncComposer() {
    segEl.querySelectorAll('[data-addq]').forEach((b) => { const on = Number(b.dataset.addq) === addQ; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)) })
    const comp = app.querySelector('.composer')
    comp.style.setProperty('--qc', `var(--q${addQ})`)
    inputEl.placeholder = `Add to ${Q[addQ].name}…`
  }

  // ───────────────────────── rendering ─────────────────────────
  let firstPaint = true
  function taskHTML(t, i, animate) {
    return `<div class="task${t.sample ? ' ex' : ''}${animate ? ' in' : ''}" data-id="${esc(t.id)}" style="--i:${i}"><button class="chk" data-chk aria-label="Mark “${esc(t.text)}” done"><i>${ic('check')}</i></button><div class="tt">${esc(t.text)}</div></div>`
  }
  function quadHTML(q, animate) {
    const list = openIn(q)
    const cap = compact ? 2 : 99
    const shown = list.slice(0, cap)
    const rest = list.length - shown.length
    const body = list.length
      ? shown.map((t, i) => taskHTML(t, i + q, animate)).join('') + (rest > 0 ? `<button class="more" data-quad="${q}">+${nf.format(rest)} more</button>` : '')
      : `<div class="empty"><small>${Q[q].tag}</small>${esc(Q[q].hint)}</div>`
    return `<div class="quad" data-q="${q}" style="--qc:var(--q${q});--qt:var(--q${q}t);--qb:var(--q${q}b);--qi:var(--q${q}i)">
<button class="qh" data-quad="${q}" aria-label="${esc(Q[q].name)}, ${plural(list.length, 'task', 'tasks')}"><span class="n">${q}</span><span class="nm">${esc(Q[q].name)}</span><span class="ct" data-ct="${q}">${nf.format(list.length)}</span></button>
<div class="list" data-list="${q}">${body}</div></div>`
  }
  function renderBoard(animate = false) {
    const keep = {}
    boardEl.querySelectorAll('.list').forEach((l) => { keep[l.dataset.list] = l.scrollTop })
    boardEl.innerHTML = compact
      ? [1, 2, 3, 4].map((q) => quadHTML(q, animate)).join('')
      : `<div></div><div class="ax c">Urgent</div><div class="ax c">Not urgent</div>
<div class="ax r">Important</div>${quadHTML(1, animate)}${quadHTML(2, animate)}
<div class="ax r">Not important</div>${quadHTML(3, animate)}${quadHTML(4, animate)}`
    boardEl.querySelectorAll('.list').forEach((l) => { if (keep[l.dataset.list]) l.scrollTop = keep[l.dataset.list]; fadeList(l) })
  }
  // a square with more tasks than fit fades out at the bottom, so it reads as scrollable
  function fadeList(l) {
    if (compact) { l.classList.remove('fade', 'end'); return }
    const over = l.scrollHeight > l.clientHeight + 2
    l.classList.toggle('fade', over)
    l.classList.toggle('end', over && l.scrollTop + l.clientHeight >= l.scrollHeight - 4)
  }
  function renderTop() {
    app.querySelector('#pm-date').textContent = fmtHead.format(new Date())
    tweenNum(app.querySelector('#pm-donen'), doneToday())
    const open = openAll()
    const n = [0, 1, 2, 3, 4].map((q) => open.filter((t) => t.q === q).length)
    const tot = open.length
    const imp = n[1] + n[2], urg = n[1] + n[3]
    balEl.innerHTML = tot
      ? `<div class="bar" aria-hidden="true">${[1, 2, 3, 4].map((q) => `<i style="flex-grow:${n[q]};background:var(--q${q})"></i>`).join('')}</div>
<div class="cap"><span><b>${nf.format(tot)}</b> open</span><span><b>${pf.format(imp / tot)}</b> important</span><span class="r"><b>${pf.format(urg / tot)}</b> urgent</span></div>`
      : `<div class="bar" aria-hidden="true"></div><div class="cap"><span>No open tasks</span></div>`
    if (hasSample()) bannerEl.innerHTML = `<div class="banner">${ic('spark')}<span><b>Examples.</b> Hold a task, drag it to another square.</span><button id="pm-clear-ex">Clear</button></div>`
    else if (!tot && !doneAll().length) bannerEl.innerHTML = `<div class="banner">${ic('spark')}<span><b>All clear.</b> Add a task below.</span><button class="go" id="pm-try">Try an example</button></div>`
    else bannerEl.innerHTML = ''
  }
  function renderAll(animate = false) {
    if (!loaded) return
    renderTop()
    renderBoard(animate)
  }
  function pulseQuad(q) {
    const el = boardEl.querySelector(`.quad[data-q="${q}"]`)
    if (!el || reduced) return
    el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse')
  }
  function bumpDone() { if (reduced) return; donePill.classList.remove('bump'); void donePill.offsetWidth; donePill.classList.add('bump') }

  // compact card mode
  let ro = null
  function checkSize() {
    const h = app.clientHeight, w = app.clientWidth
    if (!h) return
    // an on-screen keyboard shrinks the WebView: never collapse to the card while typing
    const typing = app.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)
    const c = typing ? compact : (h < 480 || w < 300)
    if (c !== compact) { compact = c; app.classList.toggle('compact', c); if (loaded) renderAll() }
    else if (loaded && boardEl) boardEl.querySelectorAll('.list').forEach(fadeList)
  }

  // ───────────────────────── actions ─────────────────────────
  function addTask(text, q) {
    const clean = String(text || '').trim().replace(/\s+/g, ' ').slice(0, 140)
    if (!clean) return null
    const t = { id: uid(), text: clean, q, order: topOrder(q), createdAt: Date.now(), doneAt: null }
    tasks.set(t.id, t)
    saveTask(t)
    return t
  }
  function addFromComposer() {
    const v = inputEl.value
    if (!v.trim()) { inputEl.focus(); return }
    const t = addTask(v, addQ)
    inputEl.value = ''
    hideToast()
    renderTop(); renderBoard()
    const el = boardEl.querySelector(`.task[data-id="${t.id}"]`)
    if (el) { el.classList.add('in'); el.style.setProperty('--i', 0); el.closest('.list').scrollTop = 0 }
    pulseQuad(t.q)
    buzz(8)
  }
  function completeTask(t, el) {
    if (!t || t.doneAt) return
    const q1Before = openIn(1).length
    t.doneAt = Date.now()
    saveTask(t)
    buzz(12)
    const finish = () => {
      renderTop(); renderBoard()
      bumpDone()
      if (t.q === 1 && q1Before > 0 && openIn(1).length === 0) { confetti(); toast('Do first is clear. Nice work.') }
      else toast('Done', { label: 'Undo', run: () => { t.doneAt = null; saveTask(t); renderAll() } })
    }
    if (el && !reduced) {
      el.classList.add('done')
      const c = el.querySelector('.chk i')?.getBoundingClientRect()
      if (c) burst(c.left + c.width / 2, c.top + c.height / 2, colors[t.q])
      later(() => { el.style.height = el.offsetHeight + 'px'; void el.offsetHeight; el.classList.add('out'); el.style.height = '0px'; el.style.minHeight = '0px'; el.style.paddingTop = '0px'; el.style.paddingBottom = '0px'; el.style.marginBottom = '-5px' }, 320)
      later(finish, 720)
    } else finish()
  }
  function moveTask(t, q, order) {
    const fromQ = t.q
    const prev = { q: t.q, order: t.order }
    t.q = q; t.order = order
    saveTask(t)
    renderTop(); renderBoard()
    if (fromQ !== q) {
      pulseQuad(q)
      toast(`Moved to ${Q[q].name}`, { label: 'Undo', run: () => { t.q = prev.q; t.order = prev.order; saveTask(t); renderAll() } })
    }
  }
  function deleteTask(t) {
    const copy = { ...t }
    tasks.delete(t.id)
    del('task:' + t.id)
    renderAll()
    toast('Task deleted', { label: 'Undo', run: () => { tasks.set(copy.id, copy); saveTask(copy); renderAll() } })
  }
  function clearExamples() {
    const gone = [...tasks.values()].filter((t) => t.sample)
    gone.forEach((t) => { tasks.delete(t.id); del('task:' + t.id) })
    renderAll(true)
    toast('Examples cleared', { label: 'Undo', run: () => { gone.forEach((t) => { tasks.set(t.id, t); saveTask(t) }); renderAll(true) } })
  }
  function tryExample() { addSamples(); renderAll(true) }

  // ───────────────────────── clicks ─────────────────────────
  let suppressClick = 0
  app.addEventListener('click', (e) => {
    const t = e.target
    if (performance.now() - suppressClick < 350) { e.preventDefault(); return }
    if (t.closest('#pm-retry')) { load(); return }
    if (!loaded) return
    if (t.closest('[data-close]')) { closeSheet(); return }
    if (t.closest('.panel')) { sheetClick(e); return }
    const seg = t.closest('[data-addq]')
    if (seg) { addQ = Number(seg.dataset.addq); ctx.setState?.({ addQ }); syncComposer(); return }
    if (t.closest('#pm-clear-ex')) { clearExamples(); return }
    if (t.closest('#pm-try')) { tryExample(); return }
    if (t.closest('#pm-done')) { openDone(); return }
    if (t.closest('#pm-menu')) { openMenu(); return }
    const chk = t.closest('[data-chk]')
    if (chk) { const el = chk.closest('.task'); completeTask(tasks.get(el?.dataset.id), el); return }
    const quad = t.closest('[data-quad]')
    if (quad) { openQuad(Number(quad.dataset.quad)); return }
    const row = t.closest('.task')
    if (row) { const tk = tasks.get(row.dataset.id); if (tk) openEditor(tk); return }
    if (compact && t.closest('.quad')) openQuad(Number(t.closest('.quad').dataset.q))
  })

  // ───────────────────────── drag between squares ─────────────────────────
  let drag = null
  const LONG = 260
  function bindDrag() {
    boardEl.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || drag || compact) return
      const el = e.target.closest('.task')
      if (!el || e.target.closest('[data-chk]')) return
      const t = tasks.get(el.dataset.id)
      if (!t) return
      drag = { el, t, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, pid: e.pointerId, active: false, mouse: e.pointerType === 'mouse', timer: 0 }
      el.classList.add('press')
      if (!drag.mouse) drag.timer = setTimeout(startDrag, LONG)
    })
    boardEl.addEventListener('contextmenu', (e) => { if (e.target.closest('.task')) e.preventDefault() })
    boardEl.addEventListener('scroll', (e) => { if (drag && !drag.active) cancelPending(); if (e.target.classList?.contains('list')) fadeList(e.target) }, { capture: true, passive: true })
  }
  function cancelPending() { if (drag && !drag.active) { clearTimeout(drag.timer); drag.el.classList.remove('press'); drag = null } }
  function startDrag() {
    if (!drag || drag.active) return
    const { el, t } = drag
    clearTimeout(drag.timer)
    el.classList.remove('press')
    const r = el.getBoundingClientRect(), ar = app.getBoundingClientRect()
    const ghost = el.cloneNode(true)
    ghost.classList.remove('in', 'press')
    ghost.classList.add('ghost')
    ghost.style.width = r.width + 'px'
    ghost.style.setProperty('--qc', `var(--q${t.q})`)
    app.appendChild(ghost)
    el.classList.add('gone')
    Object.assign(drag, { ghost, active: true, offX: drag.x - r.left, offY: drag.y - r.top, ar, target: null, before: undefined })
    app.classList.add('dragging')
    hideToast()
    buzz(10)
    placeGhost()
  }
  function placeGhost() {
    const { ghost, x, y, offX, offY, ar } = drag
    const sc = drag.target === 'done' ? 0.6 : 1.05
    ghost.style.transformOrigin = `${offX}px ${offY}px`
    ghost.style.transform = `translate(${x - offX - ar.left}px,${y - offY - ar.top}px) rotate(${reduced ? 0 : -2.5}deg) scale(${sc})`
  }
  function clearMarks() {
    boardEl.querySelectorAll('.quad.over').forEach((n) => n.classList.remove('over'))
    boardEl.querySelectorAll('.task.ins').forEach((n) => n.classList.remove('ins'))
    boardEl.querySelectorAll('.list.ins-end').forEach((n) => n.classList.remove('ins-end'))
    donePill.classList.remove('over')
  }
  function updateTarget() {
    const { x, y } = drag
    const under = document.elementFromPoint(x, y)
    clearMarks()
    if (under?.closest?.('#pm-done')) { drag.target = 'done'; donePill.classList.add('over'); drag.ghost.style.setProperty('--qc', 'var(--ink)'); drag.ghost.style.borderColor = 'var(--ink)'; return }
    let qEl = under?.closest?.('.quad[data-q]')
    if (!qEl) {
      // in a gutter or on an axis label: the nearest square
      let best = null, bd = 1e9
      for (const n of boardEl.querySelectorAll('.quad[data-q]')) { const r = n.getBoundingClientRect(); const dx = Math.max(r.left - x, 0, x - r.right), dy = Math.max(r.top - y, 0, y - r.bottom); const d = Math.hypot(dx, dy); if (d < bd) { bd = d; best = n } }
      if (bd < 40) qEl = best
    }
    if (!qEl) { drag.target = null; return }
    const q = Number(qEl.dataset.q)
    drag.target = q
    qEl.classList.add('over')
    qEl.style.setProperty('--qc', `var(--q${q})`)
    ghostColor(q)
    const list = qEl.querySelector('.list')
    let before = null
    for (const n of list.querySelectorAll('.task:not(.gone)')) { const r = n.getBoundingClientRect(); if (y < r.top + r.height / 2) { before = n; break } }
    drag.before = before ? before.dataset.id : null
    if (before) before.classList.add('ins'); else if (list.querySelector('.task:not(.gone)')) list.classList.add('ins-end')
    // edge auto-scroll inside the square
    const lr = list.getBoundingClientRect()
    if (y < lr.top + 30) list.scrollTop -= 10
    else if (y > lr.bottom - 30) list.scrollTop += 10
  }
  function ghostColor(q) { drag.ghost.style.setProperty('--qc', `var(--q${q})`); drag.ghost.style.borderColor = `var(--q${q})` }
  function onMove(e) {
    if (!drag || e.pointerId !== drag.pid) return
    drag.x = e.clientX; drag.y = e.clientY
    if (!drag.active) {
      const d = Math.hypot(drag.x - drag.x0, drag.y - drag.y0)
      if (d > (drag.mouse ? 5 : 9)) { if (drag.mouse) startDrag(); else cancelPending() }
      if (!drag?.active) return
    }
    e.preventDefault()
    updateTarget()
    placeGhost()
  }
  function finishDrag(commit) {
    if (!drag) return
    if (!drag.active) { cancelPending(); return }
    const d = drag
    drag = null
    suppressClick = performance.now()
    app.classList.remove('dragging')
    clearMarks()
    const t = d.t
    const land = () => { d.ghost.remove(); d.el.classList.remove('gone') }
    if (!commit || d.target == null) { land(); return }
    if (d.target === 'done') { land(); completeTask(t, null); return }
    const q = d.target
    const list = openIn(q).filter((x) => x.id !== t.id)
    let order
    if (d.before) {
      const i = list.findIndex((x) => x.id === d.before)
      order = between(i > 0 ? list[i - 1].order : null, list[i]?.order ?? null)
    } else order = between(list.length ? list[list.length - 1].order : null, null)
    if (q === t.q && order === t.order) { land(); return }
    land()
    moveTask(t, q, order)
    if (!reduced) { const el = boardEl.querySelector(`.task[data-id="${t.id}"]`); el?.classList.add('in') }
  }
  const onUp = (e) => { if (drag && e.pointerId === drag.pid) finishDrag(true) }
  const onCancel = (e) => { if (drag && e.pointerId === drag.pid) finishDrag(false) }
  const blockTouch = (e) => { if (drag?.active) e.preventDefault() }
  window.addEventListener('pointermove', onMove, { passive: false })
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onCancel)
  app.addEventListener('touchmove', blockTouch, { passive: false })
  cleanups.push(() => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    app.removeEventListener('touchmove', blockTouch)
    if (drag) { clearTimeout(drag.timer); drag.ghost?.remove() }
  })

  // ───────────────────────── sheets ─────────────────────────
  let sheetOpen = false, closeT = 0, sheetKind = null, draft = null
  function openSheet(kind, html, after) {
    clearTimeout(closeT)
    hideToast()
    sheetKind = kind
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
    closeT = later(() => { layer.classList.remove('show'); sbody.innerHTML = ''; sheetKind = null }, 340)
  }
  cleanups.push(() => clearTimeout(closeT))
  function bindSheet() {
    layer.querySelector('.scrim').addEventListener('click', closeSheet)
    let sd = null
    grab.addEventListener('pointerdown', (e) => { sd = { y: e.clientY, dy: 0, pid: e.pointerId }; panel.classList.add('drag'); try { grab.setPointerCapture(e.pointerId) } catch {} })
    grab.addEventListener('pointermove', (e) => { if (!sd || e.pointerId !== sd.pid) return; sd.dy = Math.max(0, e.clientY - sd.y); panel.style.transform = `translateY(${sd.dy}px)` })
    const endSd = () => { if (!sd) return; panel.classList.remove('drag'); const close = sd.dy > 90; sd = null; if (close) closeSheet(); else panel.style.transform = '' }
    grab.addEventListener('pointerup', endSd)
    grab.addEventListener('pointercancel', endSd)
    sbody.addEventListener('submit', (e) => {
      e.preventDefault()
      if (e.target.id === 'pm-sadd') {
        const inp = sbody.querySelector('#pm-sinput')
        const q = Number(e.target.dataset.q)
        if (addTask(inp.value, q)) { inp.value = ''; renderAll(); refreshQuad(q); pulseQuad(q) }
      }
    })
  }
  const qVars = (q) => `--qc:var(--q${q});--qt:var(--q${q}t);--qi:var(--q${q}i)`
  function pickHTML(sel) {
    return `<div class="pick"><div class="axl">Urgent</div><div class="axl">Not urgent</div>${[1, 2, 3, 4].map((q) => `<button data-pick="${q}" class="${sel === q ? 'on' : ''}" style="${qVars(q)}" aria-pressed="${sel === q}"><b>${Q[q].name}</b><small>${Q[q].axis}</small></button>`).join('')}</div>`
  }
  function openEditor(t) {
    draft = { id: t.id, q: t.q }
    const html = `<div class="shead"><h2>Edit task</h2><button class="iconbtn" data-close aria-label="Close">${ic('x')}</button></div>
<textarea class="inp" id="pm-etext" maxlength="140" aria-label="Task" enterkeyhint="done">${esc(t.text)}</textarea>
<div class="fl">Where does it belong?</div>${pickHTML(t.q)}
<div class="acts"><button class="btn danger" id="pm-edel" aria-label="Delete task">${ic('trash')}</button><button class="btn sec" id="pm-edone">${ic('check')}Done</button><button class="btn pri" id="pm-esave">Save</button></div>
<div class="meta">${t.sample ? 'Example task · ' : ''}Added ${esc(fmtDay.format(new Date(t.createdAt)))}</div>`
    openSheet('edit', html)
  }
  function saveEditor() {
    const t = tasks.get(draft?.id)
    if (!t) { closeSheet(); return }
    const ta = sbody.querySelector('#pm-etext')
    const text = (ta?.value || '').trim().replace(/\s+/g, ' ')
    if (!text) { ta?.focus(); ta?.animate?.([{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }], { duration: 260 }); return }
    const moved = draft.q !== t.q
    t.text = text
    closeSheet()
    if (moved) moveTask(t, draft.q, topOrder(draft.q))
    else { saveTask(t); renderAll() }
  }
  function quadRowsHTML(q) {
    const list = openIn(q)
    return list.length
      ? `<div class="srows">${list.map((t) => `<div class="task${t.sample ? ' ex' : ''}" data-id="${esc(t.id)}" style="${qVars(q)}"><button class="chk" data-schk aria-label="Mark “${esc(t.text)}” done"><i>${ic('check')}</i></button><div class="tt" data-sedit>${esc(t.text)}</div><button class="go" data-sedit aria-label="Edit">${ic('chev')}</button></div>`).join('')}</div>`
      : `<div class="snone">Nothing here yet.<br>${esc(Q[q].hint)}.</div>`
  }
  function openQuad(q) {
    const html = `<div style="${qVars(q)}"><div class="shead"><span class="n">${q}</span><h2>${esc(Q[q].name)}</h2><button class="iconbtn" data-close aria-label="Close">${ic('x')}</button></div>
<div class="tip">${ic('spark')}<span><b>${esc(Q[q].axis)}.</b> ${esc(Q[q].tip)}</span></div>
<div id="pm-qrows">${quadRowsHTML(q)}</div>
<form class="sadd" id="pm-sadd" data-q="${q}"><input id="pm-sinput" maxlength="140" autocomplete="off" enterkeyhint="done" placeholder="Add to ${esc(Q[q].name)}…" aria-label="New task"><button class="addbtn" type="submit" aria-label="Add task">${ic('plus')}</button></form></div>`
    openSheet('quad:' + q, html)
  }
  function refreshQuad(q) { const n = sbody.querySelector('#pm-qrows'); if (n) n.innerHTML = quadRowsHTML(q) }
  function doneHTML() {
    const list = doneAll()
    if (!list.length) return `<div class="snone">Nothing finished yet.<br>Tick a task, or drag it onto the Done button.</div>`
    const today = dayStart(), yest = today - 864e5
    let out = '', last = ''
    for (const t of list) {
      const g = t.doneAt >= today ? 'Today' : t.doneAt >= yest ? 'Yesterday' : fmtDay.format(new Date(t.doneAt))
      if (g !== last) { out += `<div class="dgrp">${esc(g)}</div>`; last = g }
      out += `<div class="drow" style="--qc:var(--q${t.q})"><i></i><span>${esc(t.text)}</span><small>${esc(fmtTime.format(new Date(t.doneAt)))}</small><button data-restore="${esc(t.id)}" aria-label="Put “${esc(t.text)}” back">${ic('undo')}</button></div>`
    }
    return out + `<div class="mbtns"><button class="btn sec" id="pm-cleardone">Clear the done list</button></div>`
  }
  function openDone() {
    openSheet('done', `<div class="shead"><h2>Done</h2><button class="iconbtn" data-close aria-label="Close">${ic('x')}</button></div><div id="pm-dlist">${doneHTML()}</div>`)
  }
  function openMenu() {
    const html = `<div class="shead"><h2>How it works</h2><button class="iconbtn" data-close aria-label="Close">${ic('x')}</button></div>
<div class="guide">${[1, 2, 3, 4].map((q) => `<div style="${qVars(q)}"><em>${esc(Q[q].ax2)}</em><b>${esc(Q[q].name)}</b><small>${esc(Q[q].tip)}</small></div>`).join('')}</div>
<div class="fl">Tips</div><div class="tip" style="${qVars(2)}">${ic('spark')}<span>Long-press a task to drag it to another square, or onto the Done button. Tap a square’s title to see everything in it.</span></div>
<div class="mbtns">${hasSample() ? '<button class="btn danger" id="pm-mclear-ex">Remove example tasks</button>' : !openAll().length ? '<button class="btn sec" id="pm-mtry">Add example tasks</button>' : ''}<button class="btn pri" data-close>Got it</button></div>`
    openSheet('menu', html)
  }
  function sheetClick(e) {
    const t = e.target
    const pk = t.closest('[data-pick]')
    if (pk && draft) { draft.q = Number(pk.dataset.pick); sbody.querySelectorAll('[data-pick]').forEach((b) => { const on = Number(b.dataset.pick) === draft.q; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)) }); return }
    if (t.closest('#pm-esave')) { saveEditor(); return }
    if (t.closest('#pm-edel')) { const tk = tasks.get(draft?.id); closeSheet(); if (tk) deleteTask(tk); return }
    if (t.closest('#pm-edone')) { const tk = tasks.get(draft?.id); closeSheet(); if (tk) later(() => completeTask(tk, boardEl.querySelector(`.task[data-id="${tk.id}"]`)), 260); return }
    const sc = t.closest('[data-schk]')
    if (sc) {
      const row = sc.closest('.task'), tk = tasks.get(row?.dataset.id)
      if (!tk || tk.doneAt) return
      row.classList.add('done')
      const r = sc.getBoundingClientRect(); burst(r.left + r.width / 2, r.top + r.height / 2, colors[tk.q])
      tk.doneAt = Date.now(); saveTask(tk); buzz(12)
      later(() => { renderAll(); bumpDone(); if (sheetKind === 'quad:' + tk.q) refreshQuad(tk.q) }, 450)
      return
    }
    const se = t.closest('[data-sedit]')
    if (se) { const tk = tasks.get(se.closest('.task')?.dataset.id); if (tk) openEditor(tk); return }
    const rs = t.closest('[data-restore]')
    if (rs) {
      const tk = tasks.get(rs.dataset.restore)
      if (tk) { tk.doneAt = null; tk.order = topOrder(tk.q); saveTask(tk); renderAll(); sbody.querySelector('#pm-dlist').innerHTML = doneHTML(); toast(`Back in ${Q[tk.q].name}`) }
      return
    }
    if (t.closest('#pm-cleardone')) {
      const gone = doneAll()
      gone.forEach((x) => { tasks.delete(x.id); del('task:' + x.id) })
      closeSheet(); renderAll()
      toast(`Cleared ${plural(gone.length, 'task', 'tasks')}`, { label: 'Undo', run: () => { gone.forEach((x) => { tasks.set(x.id, x); saveTask(x) }); renderAll() } })
      return
    }
    if (t.closest('#pm-mclear-ex')) { closeSheet(); clearExamples(); return }
    if (t.closest('#pm-mtry')) { closeSheet(); tryExample() }
  }
  const onKey = (e) => { if (e.key === 'Escape' && sheetOpen) closeSheet() }
  window.addEventListener('keydown', onKey)
  cleanups.push(() => window.removeEventListener('keydown', onKey))

  // ───────────────────────── load ─────────────────────────
  let midnightT = 0
  function scheduleMidnight() {
    clearTimeout(midnightT)
    const ms = dayStart() + 864e5 + 2000 - Date.now()
    midnightT = setTimeout(() => { if (!ctx.paused) renderAll(); scheduleMidnight() }, Math.min(ms, 6 * 36e5))
  }
  cleanups.push(ctx.onPause?.(() => clearTimeout(midnightT)) || (() => {}))
  cleanups.push(ctx.onResume?.(() => scheduleMidnight()) || (() => {}))
  cleanups.push(() => clearTimeout(midnightT))

  async function load() {
    loaded = false
    app.innerHTML = `<div class="skl"></div><div class="skl" style="width:62%;height:26px;margin-top:8px"></div><div class="sk"><i></i><i></i><i></i><i></i></div>`
    let rows
    try {
      rows = await ctx.store.list()
      if (!Array.isArray(rows)) rows = []
    } catch (err) {
      app.innerHTML = `<div class="err"><h2>Couldn’t load your matrix</h2><p>${esc(err?.message || 'Something went wrong.')} Your tasks are safe — try again.</p><button class="btn pri" id="pm-retry">Retry</button></div>`
      return
    }
    const seeded = ingest(rows)
    if (!seeded) {
      if (!tasks.size) addSamples()
      put('meta', { seeded: true })
    }
    loaded = true
    buildShell()
    checkSize()
    renderAll(true)
    scheduleMidnight()
  }
  function ingest(rows) {
    tasks.clear()
    let seeded = false
    const cutoff = Date.now() - 60 * 864e5
    for (const r of rows) {
      const k = String(r?.key || '')
      const v = r?.value
      if (k === 'meta') { seeded = !!v?.seeded; continue }
      if (!k.startsWith('task:') || !v || typeof v !== 'object' || typeof v.text !== 'string') continue
      const t = { id: String(v.id || k.slice(5)), text: v.text, q: [1, 2, 3, 4].includes(Number(v.q)) ? Number(v.q) : 2, order: Number.isFinite(Number(v.order)) ? Number(v.order) : 0, createdAt: Number(v.createdAt) || Date.now(), doneAt: v.doneAt ? Number(v.doneAt) : null }
      if (v.sample) t.sample = true
      if (t.doneAt && t.doneAt < cutoff) { del(k); continue }
      tasks.set(t.id, t)
    }
    return seeded
  }
  let refreshing = false
  function refresh() {
    if (!loaded || refreshing) return
    refreshing = true
    Promise.resolve().then(() => ctx.store.list()).then((rows) => {
      refreshing = false
      if (!Array.isArray(rows) || drag || !loaded) return
      ingest(rows)
      renderAll()
      if (sheetKind?.startsWith('quad:')) refreshQuad(Number(sheetKind.slice(5)))
      else if (sheetKind === 'done') { const n = sbody.querySelector('#pm-dlist'); if (n) n.innerHTML = doneHTML() }
    }).catch(() => { refreshing = false })
  }
  try {
    ro = new ResizeObserver(() => checkSize())
    ro.observe(app)
    cleanups.push(() => ro.disconnect())
  } catch {}
  await load()
}
