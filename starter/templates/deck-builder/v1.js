// nexow:mobile-ready
// Flashcards — build your own decks and review them with spaced repetition (an SM-2 style
// scheduler: Again / Hard / Good / Easy, with the next interval shown on every button).
// Signature look: ruled index cards and a highlighter-lime accent on near-black ink.
//
// DATA: none from the network — everything is local to the user.
//
// STORAGE (ctx.store, one key per record so devices merge cleanly)
//   deck:<id>  -> { id, name, color (0-5), created (ms), sample? }
//   card:<id>  -> { id, deck, front, back, created, reps, ivl (days), ease, lapses, due (ms),
//                   learn (bool, failed and waiting to be relearned), last (ms), sample? }
//   stats      -> { days: { 'YYYY-MM-DD': { r, n, ok } }, sampleDays? }  ONE bounded object (≤ 90 days):
//                 r = cards reviewed (first look in a session), n = of which new, ok = recalled;
//                 sampleDays = the made-up history days the examples added (cleared with them)
//   meta       -> { seeded: true }   example decks are only ever added once automatically
// ctx.state keeps UI prefs only: { newPerDay }.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('dk')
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
  // Deck tab colours (index-card dividers).
  const TABS = [
    { n: 'Coral', l: '#ff6b4a', d: '#ff8a6e' },
    { n: 'Sky', l: '#2f95f0', d: '#5cb0ff' },
    { n: 'Violet', l: '#7a5cf5', d: '#a08bff' },
    { n: 'Amber', l: '#f2a10f', d: '#ffc046' },
    { n: 'Pink', l: '#ec4b93', d: '#ff7cb3' },
    { n: 'Mint', l: '#16b386', d: '#3fd6a8' }
  ]
  let dark = false
  const tabColor = (i) => (TABS[i] || TABS[0])[dark ? 'd' : 'l']
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx0 = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const bg = dark ? mix(bg0, '#12150d', 0.6) : mix(bg0, '#f2f3ec', 0.92)
    const tx = dark ? mix(tx0, '#f1f5e6', 0.3) : mix(tx0, '#15180f', 0.6)
    const hl = dark ? '#c8f250' : '#c6ef3e'
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#ffffff', 0.06) : '#ffffff',
      '--sf2': dark ? mix(bg, '#ffffff', 0.11) : mix('#ffffff', '#5d6b2a', 0.08),
      '--track': dark ? mix(bg, '#ffffff', 0.15) : mix('#ffffff', '#5d6b2a', 0.17),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.46),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#2b3313', 0.12),
      '--hl': hl,
      '--mark': dark ? mix(bg, hl, 0.42) : hl,
      '--hl-ink': '#18210a',
      '--ac': dark ? hl : '#4f7a06',
      '--hl-soft': dark ? mix(bg, hl, 0.16) : mix('#ffffff', hl, 0.3),
      '--ink': dark ? mix(bg, '#ffffff', 0.08) : '#171a12',
      '--ink-tx': '#f3f6ea',
      '--ink-mu': dark ? mix('#f3f6ea', bg, 0.5) : '#9aa38a',
      '--card': dark ? '#1d2019' : '#fffef8',
      '--fan': dark ? '#30352a' : '#fffef8',
      '--pl': dark ? mix(bg, hl, 0.2) : '#171a12',
      '--toast': dark ? mix(bg, '#ffffff', 0.17) : '#171a12',
      '--rule': dark ? 'rgba(150,185,255,.075)' : 'rgba(70,120,210,.14)',
      '--margin': dark ? 'rgba(255,110,110,.22)' : 'rgba(232,80,80,.32)',
      '--again': dark ? '#ff7a6b' : '#e0452f',
      '--hard': dark ? '#ffb547' : '#c77a00',
      '--good': dark ? '#c8f250' : '#4f7a06',
      '--easy': dark ? '#6cc3ff' : '#1f7fd1',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(30,40,10,.05), 0 10px 28px rgba(30,40,10,.08)',
      '--cshadow': dark ? '0 18px 40px rgba(0,0,0,.45)' : '0 2px 4px rgba(30,40,10,.06), 0 22px 44px rgba(30,40,10,.14)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.12)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(20,24,10,.34)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const pf = new Intl.NumberFormat(LOC, { style: 'percent', maximumFractionDigits: 0 })
  const fmtHead = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'short', day: 'numeric' })
  const fmtWd = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const fmtShort = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const MIN = 60000
  const dayStart = (t = Date.now()) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime() }
  const addDays = (t, n) => { const d = new Date(t); d.setDate(d.getDate() + n); return d.getTime() }
  const ymd = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
  const daysBetween = (a, b) => Math.round((dayStart(b) - dayStart(a)) / 86400000)
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    flame: '<path d="M12 21c3.6 0 6-2.4 6-5.6 0-3.4-2.6-5.2-3.4-8.4-1.8 1.3-2.4 3-2.4 4.4-1.3-.8-2-2.2-2-3.9C7.6 9.5 6 12 6 15.4 6 18.6 8.4 21 12 21z"/>',
    check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    paste: '<rect x="6" y="4.5" width="12" height="16" rx="2.5"/><path d="M9.5 4.5V3.5h5v1M9.5 10h5M9.5 14h5"/>',
    spark: '<path d="M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z"/>',
    stack: '<rect x="4" y="8" width="16" height="12" rx="2.5"/><path d="M7 5h10M9 2.5h6"/>',
    retry: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'
  }

  // ───────────────────────── scheduler (SM-2 flavoured) ─────────────────────────
  const GRADES = [
    { k: 'again', label: 'Again' },
    { k: 'hard', label: 'Hard' },
    { k: 'good', label: 'Good' },
    { k: 'easy', label: 'Easy' }
  ]
  function schedule(c, g, now = Date.now()) {
    const ease = c.ease || 2.5
    if (g === 0) {
      return { ...c, learn: true, ivl: 0, ease: Math.max(1.3, ease - 0.2), lapses: (c.lapses || 0) + (c.reps ? 1 : 0), due: now + 10 * MIN, last: now }
    }
    let ivl, e = ease
    if (!c.reps || c.learn) {
      ivl = [0, 1, 2, 4][g]
      if (g === 3) e = ease + 0.15
    } else {
      const base = Math.max(1, c.ivl || 1)
      const hard = Math.max(base + 1, Math.round(base * 1.2))
      const good = Math.max(hard + 1, Math.round(base * ease))
      const easy = Math.max(good + 1, Math.round(base * ease * 1.3))
      ivl = [0, hard, good, easy][g]
      if (g === 1) e = Math.max(1.3, ease - 0.15)
      if (g === 3) e = ease + 0.15
    }
    ivl = Math.min(3650, ivl)
    return { ...c, learn: false, ivl, ease: Math.round(e * 100) / 100, reps: (c.reps || 0) + 1, due: addDays(dayStart(now), ivl), last: now }
  }
  function fmtIvl(d) {
    if (d <= 0) return '10m'
    if (d < 30) return d + 'd'
    if (d < 365) { const m = d / 30; return (m < 10 ? m.toFixed(1).replace(/\.0$/, '') : Math.round(m)) + 'mo' }
    return (d / 365).toFixed(1).replace(/\.0$/, '') + 'y'
  }
  const isNew = (c) => !c.reps && !c.learn
  const isDue = (c, now = Date.now()) => !isNew(c) && (c.learn || c.due <= now)
  function cardStatus(c, now = Date.now()) {
    if (isNew(c)) return { cls: 'new', t: 'New' }
    if (isDue(c, now)) return { cls: 'due', t: 'Due' }
    const d = daysBetween(now, c.due)
    return { cls: c.ivl >= 21 ? 'mat' : 'lrn', t: d <= 1 ? 'Tomorrow' : 'in ' + fmtIvl(d) }
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'dk-app'
  app.innerHTML = `
<style>
#root.dk{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.dk>#dk-app{overflow:hidden!important;min-height:0}
#dk-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#dk-app *{box-sizing:border-box;max-width:none!important}
#dk-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .12s,background-color .2s,opacity .2s}
#dk-app button:active{transform:scale(.96)}
#dk-app button:disabled{opacity:.45;pointer-events:none}
#dk-app p,#dk-app h1,#dk-app h2,#dk-app h3,#dk-app label,#dk-app li{overflow-wrap:normal;margin:0}
#dk-app svg{max-height:none!important}
#dk-app .ic{width:20px;height:20px;flex:none}
#dk-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#dk-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:dk-sh 1.2s linear infinite;border-radius:14px}
@keyframes dk-sh{from{background-position:200% 0}to{background-position:0 0}}
@keyframes dk-in{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
#dk-app .st{animation:dk-in .45s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i,0) * 45ms)}
/* header */
#dk-app .hd{display:flex;align-items:center;gap:10px;padding:4px 2px 0}
#dk-app .hd .t{flex:1;min-width:0}
#dk-app .eyebrow{font-size:12.5px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dk-app h1{margin-top:2px;font-size:34px;line-height:1.08;font-weight:800;letter-spacing:-.03em;white-space:nowrap}
#dk-app h1 mark{color:inherit;background:linear-gradient(176deg,transparent 0 52%,var(--mark) 52% 90%,transparent 90%);padding:0 3px;margin:0 -3px;border-radius:3px}
#dk-app .rbtn{width:44px;height:44px;min-height:44px;border-radius:22px;display:grid;place-items:center;flex:none;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--tx)}
#dk-app .rbtn.hlb{background:var(--hl);color:var(--hl-ink);box-shadow:0 6px 16px color-mix(in srgb,var(--hl) 45%,transparent);border:0}
/* hero */
#dk-app .hero{position:relative;margin-top:14px;padding:18px 18px 16px;border-radius:24px;background:var(--ink);color:var(--ink-tx);border:${'var(--border)'};overflow:hidden}
#dk-app .hero .row{display:flex;gap:10px;align-items:stretch}
#dk-app .hero .l{flex:1;min-width:0}
#dk-app .hero .lab{font-size:12px;font-weight:750;letter-spacing:.09em;text-transform:uppercase;color:var(--ink-mu);white-space:nowrap}
#dk-app .hero .big{margin-top:6px;font-size:58px;line-height:.95;font-weight:800;letter-spacing:-.04em;color:var(--hl)}
#dk-app .hero .big small{font-size:17px;letter-spacing:0;font-weight:700;color:var(--ink-tx);margin-left:6px}
#dk-app .hero .mix{margin-top:8px;font-size:13.5px;font-weight:600;color:var(--ink-mu);white-space:nowrap}
#dk-app .hero .mix b{color:var(--ink-tx);font-weight:750}
#dk-app .hero .done .ck{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:14px;background:var(--hl);color:var(--hl-ink);vertical-align:-4px;margin-left:4px}
#dk-app .hero .done .ck .ic{width:17px;height:17px}
#dk-app .hero .done{margin-top:8px;font-size:22px;font-weight:800;letter-spacing:-.02em;line-height:1.15}
#dk-app .fan{position:relative;width:128px;height:118px;flex:none}
#dk-app .fan .ix{position:absolute;right:4px;top:10px;width:112px;height:80px;border-radius:9px;background:var(--fan);box-shadow:0 8px 18px rgba(0,0,0,.35);transform-origin:80% 110%;overflow:hidden;
  background-image:linear-gradient(90deg,transparent 15px,var(--margin) 15px 16.5px,transparent 16.5px),repeating-linear-gradient(180deg,transparent 0 13px,var(--rule) 13px 14px);background-position:0 0,0 22px}
#dk-app .fan .ix:nth-child(1){transform:rotate(-13deg) translate(-10px,6px);opacity:.82}
#dk-app .fan .ix:nth-child(2){transform:rotate(-5deg) translate(-3px,2px);opacity:.92}
#dk-app .fan .ix:nth-child(3){transform:rotate(5deg)}
#dk-app .fan .ix i{position:absolute;left:0;top:0;right:0;height:5px;background:var(--c)}
#dk-app .fan .ix span{position:absolute;left:22px;right:8px;top:22px;font-size:12.5px;font-weight:750;line-height:1.15;color:var(--tx);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;white-space:normal}
#dk-app .hero .go{margin-top:16px;width:100%;height:54px;min-height:54px;border-radius:17px;background:var(--hl);color:var(--hl-ink);font-size:17px;font-weight:800;display:flex;align-items:center;justify-content:center;gap:8px;letter-spacing:-.01em}
#dk-app .hero .go.soft{background:rgba(255,255,255,.1);color:var(--ink-tx)}
#dk-app .hero .go .ic{width:20px;height:20px}
/* tiles */
#dk-app .tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:12px}
#dk-app .tile{padding:12px 12px 11px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);min-width:0}
#dk-app .tile .v{font-size:24px;font-weight:800;letter-spacing:-.03em;display:flex;align-items:center;gap:4px;white-space:nowrap}
#dk-app .tile .v .ic{width:18px;height:18px;color:#ff7a2e}
#dk-app .tile .k{margin-top:2px;font-size:12px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* forecast */
#dk-app .fc{margin-top:12px;padding:14px 16px 12px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#dk-app .sec{display:flex;align-items:baseline;gap:8px}
#dk-app .sec h2{font-size:17px;font-weight:800;letter-spacing:-.015em;white-space:nowrap}
#dk-app .sec .aside{margin-left:auto;font-size:12.5px;color:var(--mu);font-weight:650;white-space:nowrap}
#dk-app .bars{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:8px;align-items:end;height:96px;margin-top:10px}
#dk-app .bar{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;gap:5px;min-width:0}
#dk-app .bar .n{font-size:11.5px;font-weight:750;color:var(--mu)}
#dk-app .bar .b{width:100%;border-radius:7px 7px 4px 4px;background:var(--track);min-height:4px;transform-origin:50% 100%;animation:dk-grow .6s cubic-bezier(.2,.9,.3,1.1) both;animation-delay:calc(var(--i) * 40ms)}
#dk-app .bar.today .b{background:var(--hl)}
#dk-app .bar.today .n{color:var(--tx)}
#dk-app .bar .d{font-size:11.5px;font-weight:700;color:var(--mu)}
#dk-app .bar.today .d{color:var(--tx)}
@keyframes dk-grow{from{transform:scaleY(0)}to{transform:none}}
/* decks */
#dk-app .dh{display:flex;align-items:center;margin:22px 2px 8px}
#dk-app .dh h2{font-size:20px;font-weight:800;letter-spacing:-.02em}
#dk-app .dh .cnt{margin-left:8px;font-size:13px;font-weight:700;color:var(--mu)}
#dk-app .dh .add{margin-left:auto;height:36px;min-height:36px;padding:0 13px 0 9px;border-radius:18px;background:var(--hl-soft);color:var(--tx);font-size:13.5px;font-weight:750;display:flex;align-items:center;gap:4px}
#dk-app .dh .add .ic{width:17px;height:17px}
#dk-app .banner{display:flex;align-items:center;gap:10px;margin:0 0 12px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--hl-soft);font-size:13.5px;font-weight:600}
#dk-app .banner .ic{width:18px;height:18px;color:var(--ac)}
#dk-app .banner span{flex:1;min-width:0;line-height:1.3}
#dk-app .banner button{height:36px;min-height:36px;padding:0 14px;border-radius:18px;background:var(--sf);font-weight:750;font-size:13.5px;box-shadow:var(--shadow)}
#dk-app .decks{display:flex;flex-direction:column;gap:16px;padding-top:8px}
#dk-app .deck{position:relative;display:block;width:100%;text-align:left;white-space:normal;padding:14px 14px 14px 16px;border-radius:6px 20px 20px 20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#dk-app .deck::before{content:attr(data-tab);position:absolute;left:-1px;top:-15px;height:16px;padding:0 12px;border-radius:9px 9px 0 0;background:var(--c);color:#fff;font-size:10px;font-weight:800;letter-spacing:.08em;line-height:17px;text-transform:uppercase}
#dk-app .deck .top{display:flex;align-items:center;gap:10px}
#dk-app .deck .nm{flex:1;min-width:0}
#dk-app .deck .nm b{display:block;font-size:17.5px;font-weight:800;letter-spacing:-.015em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dk-app .deck .nm span{display:block;margin-top:2px;font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dk-app .deck .due{height:30px;padding:0 11px;border-radius:15px;background:var(--hl);color:var(--hl-ink);font-size:13px;font-weight:800;display:flex;align-items:center;white-space:nowrap;flex:none}
#dk-app .deck .due.ok{background:var(--sf2);color:var(--mu);gap:3px;padding:0 10px}
#dk-app .deck .due.ok .ic{width:15px;height:15px}
#dk-app .deck .pl{width:44px;height:44px;min-height:44px;border-radius:22px;display:grid;place-items:center;background:var(--pl);color:var(--hl);flex:none}
#dk-app .deck .pl .ic{width:17px;height:17px;margin-left:2px}
#dk-app .mbar{display:flex;gap:3px;height:8px;margin-top:12px;border-radius:4px;overflow:hidden}
#dk-app .mbar i{display:block;height:100%;border-radius:2px;transition:flex-grow .5s}
#dk-app .mbar .m{background:var(--c)}
#dk-app .mbar .y{background:color-mix(in srgb,var(--c) 42%,var(--sf))}
#dk-app .mbar .w{background:var(--track)}
#dk-app .lg{display:flex;gap:12px;margin-top:7px;font-size:11.5px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden}
#dk-app .lg span{display:flex;align-items:center;gap:5px}
#dk-app .lg span::before{content:"";width:8px;height:8px;border-radius:2px;background:var(--dot)}
/* empty / error */
#dk-app .empty{margin-top:18px;padding:26px 20px 22px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#dk-app .empty .art{position:relative;width:150px;height:96px;margin:0 auto 14px}
#dk-app .empty .art .ix{position:absolute;inset:0;margin:auto;width:120px;height:78px;border-radius:9px;background:var(--card);box-shadow:var(--cshadow);
  background-image:linear-gradient(90deg,transparent 16px,var(--margin) 16px 17.5px,transparent 17.5px),repeating-linear-gradient(180deg,transparent 0 13px,var(--rule) 13px 14px);background-position:0 0,0 20px}
#dk-app .empty .art .ix:first-child{transform:rotate(-9deg) translate(-14px,4px)}
#dk-app .empty .art .ix:last-child{transform:rotate(6deg) translate(12px,-2px)}
#dk-app .empty h3{font-size:20px;font-weight:800;letter-spacing:-.02em}
#dk-app .empty p{margin-top:6px;color:var(--mu);font-size:14.5px;line-height:1.4}
#dk-app .empty .acts{display:flex;flex-direction:column;gap:10px;margin-top:18px}
#dk-app .pbtn{height:52px;min-height:52px;border-radius:16px;background:var(--hl);color:var(--hl-ink);font-weight:800;font-size:16px;display:flex;align-items:center;justify-content:center;gap:8px;width:100%}
#dk-app .gbtn{height:50px;min-height:50px;border-radius:16px;background:var(--sf2);font-weight:750;font-size:15.5px;display:flex;align-items:center;justify-content:center;gap:8px;width:100%}
#dk-app .dbtn{height:46px;min-height:46px;border-radius:15px;color:var(--again);font-weight:750;font-size:15px;display:flex;align-items:center;justify-content:center;gap:7px;width:100%}
#dk-app .dbtn .ic{width:18px;height:18px}
/* sheet */
#dk-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #dk-app .layer{overflow:hidden}
#dk-app .layer.show{display:block}
#dk-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#dk-app .layer.open .scrim{opacity:1}
#root #dk-app .panel{position:absolute;left:0;right:0;bottom:0;max-height:90%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.2);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(14px,env(safe-area-inset-bottom))}
#dk-app .panel.tall{height:90%}
#root #dk-app .layer.open .panel{transform:translateY(0)}
#root #dk-app .panel.drag{transition:none}
#dk-app .grab{height:24px;display:grid;place-items:center;touch-action:none;flex:none}
#dk-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#dk-app .shead{padding:0 18px 10px;flex:none}
#dk-app .sbody{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:2px 18px 10px}
#dk-app .sh{display:flex;align-items:center;gap:10px}
#dk-app .sh h3{flex:1;min-width:0;font-size:21px;font-weight:800;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dk-app .sh .cdot{width:14px;height:14px;border-radius:5px;background:var(--c);flex:none}
#dk-app .sh .xb{width:40px;height:40px;min-height:40px;border-radius:20px;background:var(--sf2);display:grid;place-items:center;flex:none}
#dk-app .sh .xb .ic{width:18px;height:18px}
#dk-app .fl{display:block;margin:14px 0 6px;font-size:12px;font-weight:750;letter-spacing:.07em;text-transform:uppercase;color:var(--mu)}
#dk-app .inp{display:block;width:100%;min-height:50px;padding:12px 14px;border-radius:15px;border:1.5px solid var(--hair);background:var(--bg);color:var(--tx);font:inherit;font-size:17px!important;outline:0;user-select:text;-webkit-user-select:text;resize:none}
#dk-app .inp:focus{border-color:var(--ac)}
#dk-app textarea.inp{min-height:78px;line-height:1.35}
#dk-app textarea.inp.paste{min-height:170px;font-size:16px!important}
#dk-app .sw{display:flex;gap:10px;flex-wrap:wrap}
#dk-app .sw button{width:44px;height:44px;min-height:44px;border-radius:14px;background:var(--c);display:grid;place-items:center;color:#fff;box-shadow:inset 0 0 0 0 var(--sf)}
#dk-app .sw button .ic{width:20px;height:20px;opacity:0}
#dk-app .sw button.on{box-shadow:0 0 0 3px var(--sf),0 0 0 5px var(--c)}
#dk-app .sw button.on .ic{opacity:1}
#dk-app .acts2{display:flex;gap:10px;margin-top:16px}
#dk-app .acts2>*{flex:1}
#dk-app .hint{margin-top:8px;font-size:13px;color:var(--mu);line-height:1.4}
#dk-app .hint b{color:var(--tx)}
#dk-app .clist{margin-top:6px}
#dk-app .crow{display:flex;align-items:center;gap:12px;width:100%;padding:11px 2px;text-align:left;white-space:normal}
#dk-app .crow + .crow{border-top:1px solid var(--hair)}
#dk-app .crow .tx{flex:1;min-width:0}
#dk-app .crow .f{font-size:15.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dk-app .crow .b{margin-top:1px;font-size:13.5px;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dk-app .pill{height:26px;padding:0 9px;border-radius:13px;font-size:11.5px;font-weight:800;display:inline-flex;align-items:center;white-space:nowrap;flex:none;background:var(--sf2);color:var(--mu)}
#dk-app .pill.new{background:color-mix(in srgb,var(--easy) 15%,transparent);color:var(--easy)}
#dk-app .pill.due{background:var(--hl);color:var(--hl-ink)}
#dk-app .pill.mat{background:color-mix(in srgb,var(--good) 16%,transparent);color:var(--good)}
#dk-app .dacts{display:flex;gap:10px;margin-top:4px}
#dk-app .dacts .pbtn{flex:1.3}
#dk-app .dacts .gbtn{flex:1;height:52px;min-height:52px}
#dk-app .addbox{margin-top:14px;padding:4px 14px 14px;border-radius:20px;background:var(--bg);border:1.5px dashed var(--hair)}
#dk-app .addbox .inp{background:var(--sf)}
#dk-app .addbox .fl{margin-top:10px}
#dk-app .linkb{height:40px;min-height:40px;padding:0 4px;color:var(--ac);font-weight:750;font-size:14px;display:inline-flex;align-items:center;gap:6px}
#dk-app .linkb .ic{width:17px;height:17px}
#dk-app .stp{display:flex;align-items:center;gap:12px;margin-top:4px}
#dk-app .stp button{width:46px;height:46px;min-height:46px;border-radius:23px;background:var(--sf2);font-size:22px;font-weight:700;display:grid;place-items:center}
#dk-app .stp b{min-width:56px;text-align:center;font-size:30px;font-weight:800;letter-spacing:-.03em}
#dk-app .stp span{color:var(--mu);font-size:14px;font-weight:600}
/* review overlay */
#dk-app .rv{position:absolute;inset:0;z-index:18;display:none;flex-direction:column;background:var(--bg);transform:translateY(100%);transition:transform .38s cubic-bezier(.2,.8,.2,1)}
#dk-app .rv.show{display:flex}
#dk-app .rv.open{transform:none}
#dk-app .rtop{display:flex;align-items:center;gap:10px;padding:12px 16px 0;flex:none}
#dk-app .rtop .meta{flex:1;min-width:0;text-align:center}
#dk-app .rtop .meta b{display:block;font-size:15px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dk-app .rtop .meta span{font-size:12.5px;color:var(--mu);font-weight:650}
#dk-app .prog{height:6px;margin:12px 16px 0;border-radius:3px;background:var(--track);overflow:hidden;flex:none}
#dk-app .prog i{display:block;height:100%;width:0;background:var(--hl);border-radius:3px;transition:width .4s cubic-bezier(.2,.8,.2,1)}
#dk-app .stage{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;justify-content:center;padding:14px 18px 6px;perspective:1400px}
#dk-app .flip{position:relative;width:100%;height:100%;max-height:520px!important;cursor:pointer;touch-action:none}
#dk-app .flip .in{position:absolute;inset:0;transform-style:preserve-3d;transition:transform .5s cubic-bezier(.3,.9,.3,1.05)}
#dk-app .flip.on .in{transform:rotateY(180deg)}
#dk-app .face{position:absolute;inset:0;backface-visibility:hidden;-webkit-backface-visibility:hidden;border-radius:18px;background:var(--card);box-shadow:var(--cshadow);border:var(--border);overflow:hidden;display:flex;flex-direction:column;padding:20px 22px 18px 40px;color:${'var(--tx)'}}
#dk-app .face::before{content:"";position:absolute;left:28px;top:0;bottom:0;width:1.5px;background:var(--margin)}
#dk-app .face.back{transform:rotateY(180deg);background-image:repeating-linear-gradient(180deg,transparent 0 33px,var(--rule) 33px 34.5px);background-position:0 60px}
#dk-app .face::after{content:"";position:absolute;left:0;right:0;top:0;height:7px;background:var(--c)}
#dk-app .face .tag{display:flex;align-items:center;gap:7px;font-size:11.5px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#dk-app .face .tag em{font-style:normal;margin-left:auto;letter-spacing:.04em}
#dk-app .face .q{flex:1;display:flex;align-items:center;justify-content:center;text-align:center;font-weight:800;letter-spacing:-.02em;line-height:1.2;white-space:pre-wrap;overflow-wrap:break-word;overflow:hidden;padding:6px 0}
#dk-app .face .q.s0{font-size:34px}#dk-app .face .q.s1{font-size:26px}#dk-app .face .q.s2{font-size:20px;font-weight:700}#dk-app .face .q.s3{font-size:16.5px;font-weight:650;text-align:left}
#dk-app .face .small{font-size:14px;font-weight:650;color:var(--mu);text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:10px}
#dk-app .face .q .hlt{background:linear-gradient(176deg,transparent 0 55%,var(--hl-soft) 55% 92%,transparent 92%)}
#dk-app .stamp{position:absolute;top:84px;padding:6px 12px;border-radius:10px;border:3px solid currentColor;font-size:18px;font-weight:900;letter-spacing:.06em;text-transform:uppercase;opacity:0;transform:rotate(-12deg);z-index:3;pointer-events:none}
#dk-app .stamp.l{right:20px;color:var(--again)}
#dk-app .stamp.r{left:52px;color:var(--good);transform:rotate(12deg)}
#dk-app .tip{text-align:center;font-size:13px;font-weight:650;color:var(--mu);margin-top:12px;white-space:nowrap;flex:none}
#dk-app .rbot{flex:none;padding:8px 16px max(18px,env(safe-area-inset-bottom))}
#dk-app .grades{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
#dk-app .grades button{height:64px;min-height:64px;border-radius:17px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;background:color-mix(in srgb,var(--gc) 14%,var(--sf));color:var(--gc);border:1.5px solid color-mix(in srgb,var(--gc) 30%,transparent)}
#dk-app .grades button b{font-size:16px;font-weight:800;color:var(--tx)}
#dk-app .grades button span{font-size:12.5px;font-weight:800}
#dk-app .grades button.good{background:var(--hl);border-color:var(--hl);--gc:var(--hl-ink)}
#dk-app .grades button.good b,#dk-app .grades button.good span{color:var(--hl-ink)}
#dk-app .showb{height:64px;min-height:64px}
/* summary */
#dk-app .sum{flex:1 1 auto;min-height:0;overflow:auto;padding:10px 18px 18px;display:flex;flex-direction:column;align-items:center;text-align:center}
#dk-app .ring{position:relative;width:170px;height:170px;margin:18px 0 10px;flex:none}
#dk-app .ring svg{width:170px;height:170px;transform:rotate(-90deg)}
#dk-app .ring .c{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center}
#dk-app .ring .c b{font-size:42px;font-weight:800;letter-spacing:-.04em;line-height:1}
#dk-app .ring .c span{font-size:12.5px;font-weight:700;color:var(--mu);margin-top:4px}
#dk-app .sum h2{font-size:26px;font-weight:800;letter-spacing:-.025em}
#dk-app .sum .sub{margin-top:6px;font-size:15px;color:var(--mu);font-weight:600}
#dk-app .gsplit{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;width:100%;margin-top:22px}
#dk-app .gsplit div{padding:12px 4px;border-radius:16px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#dk-app .gsplit b{display:block;font-size:22px;font-weight:800;color:var(--gc)}
#dk-app .gsplit span{font-size:12px;font-weight:700;color:var(--mu)}
#dk-app .nextl{margin-top:16px;font-size:14px;color:var(--mu);font-weight:600}
#dk-app .nextl b{color:var(--tx)}
/* toast + fx */
#dk-app .toast{position:absolute;left:50%;bottom:max(24px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;padding:8px 8px 8px 16px;border-radius:22px;background:var(--toast);color:#f3f6ea;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #dk-app .toast{max-width:calc(100% - 32px)!important}
#dk-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#dk-app .toast span{overflow:hidden;text-overflow:ellipsis;padding:6px 0}
#dk-app .toast button{height:34px;min-height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#c8f250;font-weight:750}
#dk-app .toast button:empty{display:none}
#dk-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#dk-app.compact .scroll{padding:10px 12px 10px;overflow:hidden}
#dk-app.compact h1{font-size:22px}
#dk-app.compact .eyebrow,#dk-app.compact .tiles,#dk-app.compact .fc,#dk-app.compact .dh,#dk-app.compact .banner,#dk-app.compact .decks,#dk-app.compact .empty p{display:none}
#dk-app.compact .hd .rbtn{width:38px;height:38px;min-height:38px}
#dk-app.compact .hero{margin-top:8px;padding:14px 14px 12px;border-radius:20px}
#dk-app.compact .hero .big{font-size:44px}
#dk-app.compact .fan{width:104px;height:92px}
#dk-app.compact .fan .ix{width:92px;height:66px}
#dk-app.compact .hero .go{height:46px;min-height:46px;margin-top:10px}
#dk-app .chips{display:none}
#dk-app.compact .chips{display:flex;gap:8px;margin-top:10px;overflow:hidden}
#dk-app .chips span{color:var(--tx);display:flex;align-items:center;gap:6px;height:30px;padding:0 11px;border-radius:15px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:12.5px;font-weight:750;white-space:nowrap;flex:none}
#dk-app .chips span i{width:8px;height:8px;border-radius:3px;background:var(--c)}
#dk-app .chips span em{font-style:normal;color:var(--ac)}
@media (prefers-reduced-motion:reduce){#dk-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="rv" aria-hidden="true"></div>
<div class="layer" aria-hidden="true"><div class="scrim"></div><div class="panel" aria-modal="true"><div class="grab"><i></i></div><div class="shead"></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button></button></div>`
  root.appendChild(app)
  applyVars()

  const scroller = app.querySelector('.scroll')
  const rv = app.querySelector('.rv')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const shead = app.querySelector('.shead')
  const sbody = app.querySelector('.sbody')
  const grab = app.querySelector('.grab')
  const toastEl = app.querySelector('.toast')

  // focus / scrollIntoView can scroll an overflow:hidden box on iOS — keep the frame pinned
  const pin = (el) => () => { if (el.scrollTop || el.scrollLeft) { el.scrollTop = 0; el.scrollLeft = 0 } }
  const pinRoot = pin(root)
  app.addEventListener('scroll', pin(app)); root.addEventListener('scroll', pinRoot)
  cleanups.push(() => { root.removeEventListener('scroll', pinRoot); root.classList.remove('dk') })
  const sizeCheck = () => { app.classList.toggle('compact', app.clientHeight > 0 && app.clientHeight < 460) }
  sizeCheck()
  try { const ro = new ResizeObserver(sizeCheck); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:150px;height:12px;border-radius:6px"></div><div class="sk" style="width:190px;height:34px;border-radius:10px;margin-top:8px"></div></div><div class="sk" style="width:44px;height:44px;border-radius:50%"></div></div>
<div class="sk" style="height:220px;margin-top:14px;border-radius:24px"></div>
<div class="tiles">${'<div class="sk" style="height:66px;border-radius:20px"></div>'.repeat(3)}</div>
<div class="sk" style="height:150px;margin-top:12px;border-radius:22px"></div>`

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

  function tweenNum(el, from, to, fmt = (v) => nf.format(v)) {
    if (!el) return
    if (reduced || from === to || ctx.paused) { el.textContent = fmt(to); return }
    let t0 = 0
    fxTasks.add({
      step(now) {
        if (!el.isConnected) return false
        t0 = t0 || now
        const k = Math.min(1, (now - t0) / 650), e = 1 - Math.pow(1 - k, 3)
        el.textContent = fmt(Math.round(from + (to - from) * e))
        return k < 1
      },
      end() { if (el.isConnected) el.textContent = fmt(to) }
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
    const pal = ['#c8f250', '#c6ef3e', ...TABS.map((t) => t.l), dark ? '#f3f6ea' : '#171a12']
    const n = big ? 130 : 30
    const parts = []
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * (big ? 2.4 : 3.2)
      const sp = (big ? 10.5 : 5.5) * (0.4 + Math.random() * 0.8)
      // a few confetti are tiny index cards (white with a coloured strip)
      parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.4, w: 5 + Math.random() * 5, h: 7 + Math.random() * 6, c: pal[i % pal.length], card: i % 7 === 0, life: 0, max: big ? 110 + Math.random() * 60 : 46 + Math.random() * 24 })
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
          g.save(); g.translate(p.x, p.y); g.rotate(p.r)
          const sy = Math.abs(Math.cos(p.r * 1.3))
          if (p.card) { g.fillStyle = '#fffef8'; g.fillRect(-7, -5 * sy, 14, 10 * sy); g.fillStyle = p.c; g.fillRect(-7, -5 * sy, 14, 2.4 * sy) }
          else { g.fillStyle = p.c; g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * sy) }
          g.restore()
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
    toastT = setTimeout(() => toastEl.classList.remove('on'), act ? 5000 : 2400)
  }
  toastEl.querySelector('button').addEventListener('click', () => { const a = toastAct; toastAct = null; toastEl.classList.remove('on'); try { a?.() } catch {} })
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── data ─────────────────────────
  const decks = new Map()
  const cards = new Map()
  let stats = { days: {} }
  let loaded = false
  let newPerDay = clamp(Number(ctx.state?.newPerDay) || 15, 0, 200)
  const fail = (what) => () => toast(`Couldn’t ${what} — check your connection`)
  const saveCard = (c) => ctx.store.put('card:' + c.id, c).catch(fail('save the card'))
  const saveDeck = (d) => ctx.store.put('deck:' + d.id, d).catch(fail('save the deck'))
  const dropKey = (k) => ctx.store.delete(k).catch(fail('delete'))
  let statsT = 0
  function saveStats(now = false) {
    clearTimeout(statsT)
    const go = () => {
      const keys = Object.keys(stats.days).sort()
      for (const k of keys.slice(0, Math.max(0, keys.length - 90))) delete stats.days[k]
      ctx.store.put('stats', stats).catch(fail('save your progress'))
    }
    if (now) go(); else statsT = setTimeout(go, 1500)
  }
  cleanups.push(() => { if (statsT) { clearTimeout(statsT); saveStats(true) } })
  const today = () => (stats.days[ymd()] ||= { r: 0, n: 0, ok: 0 })

  function deckCards(id) { return [...cards.values()].filter((c) => c.deck === id) }
  function counts(list, now = Date.now()) {
    let due = 0, fresh = 0, mature = 0, young = 0
    for (const c of list) {
      if (isNew(c)) fresh++
      else { if (isDue(c, now)) due++; if (c.ivl >= 21) mature++; else young++ }
    }
    return { due, fresh, mature, young, total: list.length }
  }
  const newLeft = () => Math.max(0, newPerDay - (stats.days[ymd()]?.n || 0))
  function streak() {
    let s = 0, t = dayStart()
    if (!(stats.days[ymd(t)]?.r > 0)) t = addDays(t, -1)
    while (stats.days[ymd(t)]?.r > 0) { s++; t = addDays(t, -1) }
    return s
  }
  function retention() {
    let r = 0, ok = 0
    for (let i = 0; i < 7; i++) { const d = stats.days[ymd(addDays(dayStart(), -i))]; if (d) { r += d.r; ok += d.ok } }
    return r ? ok / r : null
  }
  // the queue for a deck (or every deck): relearning first, then reviews by due date with a new
  // card slipped in after every three reviews, new cards capped by the daily limit
  function buildQueue(deckId, ahead = false) {
    const now = Date.now()
    const list = deckId ? deckCards(deckId) : [...cards.values()]
    if (ahead) return list.filter((c) => !isNew(c)).sort((a, b) => a.due - b.due).slice(0, 10).map((c) => c.id)
    const learn = list.filter((c) => c.learn).sort((a, b) => a.due - b.due)
    const rev = list.filter((c) => !c.learn && isDue(c, now)).sort((a, b) => a.due - b.due)
    const fresh = list.filter(isNew).sort((a, b) => a.created - b.created).slice(0, newLeft())
    const q = learn.map((c) => c.id)
    let fi = 0
    rev.forEach((c, i) => { q.push(c.id); if (i % 3 === 2 && fi < fresh.length) q.push(fresh[fi++].id) })
    while (fi < fresh.length) q.push(fresh[fi++].id)
    return q
  }

  // ───────────────────────── example decks ─────────────────────────
  const EX = [
    { name: 'World capitals', color: 1, cards: [['Japan', 'Tokyo'], ['Canada', 'Ottawa'], ['Australia', 'Canberra'], ['Brazil', 'Brasília'], ['Kenya', 'Nairobi'], ['Norway', 'Oslo'], ['Peru', 'Lima'], ['Vietnam', 'Hanoi'], ['Morocco', 'Rabat'], ['New Zealand', 'Wellington'], ['Turkey', 'Ankara'], ['Switzerland', 'Bern'], ['South Korea', 'Seoul'], ['Argentina', 'Buenos Aires']] },
    { name: 'Spanish basics', color: 0, cards: [['the kitchen', 'la cocina'], ['to remember', 'recordar'], ['tomorrow', 'mañana'], ['I would like…', 'Me gustaría…'], ['the bill, please', 'la cuenta, por favor'], ['slowly', 'despacio'], ['the key', 'la llave'], ['to wait / to hope', 'esperar'], ['always', 'siempre'], ['Where is the station?', '¿Dónde está la estación?'], ['the weekend', 'el fin de semana'], ['cheap', 'barato']] },
    { name: 'Biology 101', color: 5, cards: [['Mitochondria', 'The organelle that turns nutrients into ATP, the cell’s energy currency.'], ['Osmosis', 'Movement of water across a semi-permeable membrane, from low to high solute concentration.'], ['Ribosome', 'Builds proteins by reading messenger RNA.'], ['Photosynthesis', '6CO₂ + 6H₂O + light → C₆H₁₂O₆ + 6O₂'], ['Homeostasis', 'Keeping a stable internal environment (temperature, pH, glucose).'], ['Allele', 'One of the versions of a gene.'], ['Enzyme', 'A protein that speeds up a chemical reaction without being used up.'], ['Mitosis', 'Cell division that makes two identical daughter cells.'], ['Diffusion', 'Particles spreading from high to low concentration.'], ['Chlorophyll', 'Green pigment that absorbs light for photosynthesis.']] }
  ]
  function sampleSet() {
    const now = Date.now(), t0 = dayStart(now)
    const out = { decks: [], cards: [] }
    // per deck: a believable mix of states — mature, young, due today, relearning and new
    const plans = [
      [[30, 2], [24, 4], [18, -1], [9, 1], [6, 0], [4, 0], [2, -1], [12, 3], [3, 2], [0, 0], [21, 6], [1, 0], 'new', 'new'],
      [[5, 0], [3, 1], [8, 2], [2, 0], 'learn', [4, 5], 'new', 'new', 'new', 'new', 'new', 'new'],
      [[40, 9], [15, 0], [6, 3], [3, 0], [10, 1], 'new', 'new', 'new', 'new', [7, 4]]
    ]
    EX.forEach((ex, di) => {
      const d = { id: 'smp' + di, name: ex.name, color: ex.color, created: now - (30 - di) * 86400000, sample: true }
      out.decks.push(d)
      ex.cards.forEach(([front, back], i) => {
        const p = plans[di][i] || 'new'
        const c = { id: `smp${di}-${i}`, deck: d.id, front, back, created: d.created + i * 1000, reps: 0, ivl: 0, ease: 2.5, lapses: 0, due: now, learn: false, last: 0, sample: true }
        if (p === 'learn') Object.assign(c, { reps: 3, learn: true, lapses: 1, ease: 2.3, due: now - 5 * MIN, last: now - 15 * MIN })
        else if (Array.isArray(p)) { const [ivl, inD] = p; const iv = Math.max(1, ivl); Object.assign(c, { reps: iv >= 20 ? 5 : iv >= 8 ? 4 : iv >= 3 ? 3 : 2, ivl: iv, ease: 2.5, due: addDays(t0, inD), last: addDays(t0, inD - iv) }) }
        out.cards.push(c)
      })
    })
    const days = {}
    const hist = [0, 26, 18, 31, 22, 0, 14, 20]
    hist.forEach((r, i) => { if (r && i) days[ymd(addDays(t0, -i))] = { r, n: Math.round(r * 0.25), ok: Math.round(r * 0.88) } })
    out.stats = { days }
    return out
  }
  async function addSamples(paintNow = true) {
    const s = sampleSet()
    for (const d of s.decks) decks.set(d.id, d)
    for (const c of s.cards) cards.set(c.id, c)
    // keep any real history the user has; examples only fill empty days
    const filled = Object.keys(s.stats.days).filter((k) => !stats.days[k])
    stats = { ...stats, days: { ...s.stats.days, ...stats.days }, sampleDays: [...new Set([...(stats.sampleDays || []), ...filled])] }
    delete stats.sample
    if (paintNow) paint(true)
    try {
      await Promise.all([...s.decks.map((d) => ctx.store.put('deck:' + d.id, d)), ...s.cards.map((c) => ctx.store.put('card:' + c.id, c)), ctx.store.put('stats', stats)])
    } catch { toast('Couldn’t save the examples — check your connection') }
  }
  function clearSamples() {
    const gd = [...decks.values()].filter((d) => d.sample)
    const gc = [...cards.values()].filter((c) => c.sample || gd.some((d) => d.id === c.deck))
    const oldStats = JSON.parse(JSON.stringify(stats))
    for (const d of gd) { decks.delete(d.id); dropKey('deck:' + d.id) }
    for (const c of gc) { cards.delete(c.id); dropKey('card:' + c.id) }
    if (stats.sampleDays?.length) { for (const k of stats.sampleDays) delete stats.days[k]; delete stats.sampleDays; saveStats(true) }
    paint(true)
    toast('Examples cleared', 'Undo', () => {
      for (const d of gd) { decks.set(d.id, d); saveDeck(d) }
      for (const c of gc) { cards.set(c.id, c); saveCard(c) }
      stats = oldStats; saveStats(true); paint(true)
    })
  }

  async function load() {
    try {
      const rows = await ctx.store.list()
      decks.clear(); cards.clear()
      let seeded = false
      for (const { key, value } of rows || []) {
        if (!value || typeof value !== 'object') continue
        if (key.startsWith('deck:')) decks.set(value.id || key.slice(5), { ...value, id: value.id || key.slice(5) })
        else if (key.startsWith('card:')) cards.set(value.id || key.slice(5), { ...value, id: value.id || key.slice(5) })
        else if (key === 'stats' && value.days) stats = value
        else if (key === 'meta' && value.seeded) seeded = true
      }
      for (const [id, c] of cards) if (!decks.has(c.deck)) cards.delete(id)
      loaded = true
      if (!seeded && !decks.size) {
        ctx.store.put('meta', { seeded: true }).catch(() => {})
        await addSamples(false)
      }
      paint(true)
    } catch (e) {
      scroller.innerHTML = `<div class="empty st"><div class="art"><div class="ix"></div><div class="ix"></div></div><h3>Your decks didn’t load</h3><p>${esc(e?.message || 'Something went wrong.')} Your cards are safe — try again in a moment.</p><div class="acts"><button class="pbtn" data-act="retry">${ic(I.retry)} Retry</button></div></div>`
    }
  }

  // ───────────────────────── home ─────────────────────────
  let shown = { due: 0, streak: 0, today: 0 }
  function sizeCls(s) { const n = String(s).length; return n <= 18 ? 's0' : n <= 48 ? 's1' : n <= 120 ? 's2' : 's3' }
  function paint(anim) {
    if (!loaded) return
    const now = Date.now()
    const all = [...cards.values()]
    const q = buildQueue(null)
    const cAll = counts(all, now)
    const nNew = q.filter((id) => isNew(cards.get(id))).length
    const nRev = q.length - nNew
    const st = streak(), td = stats.days[ymd()]?.r || 0, ret = retention()
    const deckList = [...decks.values()].sort((a, b) => a.created - b.created)
    const hasSample = deckList.some((d) => d.sample)
    const fanCards = (q.length ? q.slice(0, 3).map((id) => cards.get(id)) : all.slice(0, 3)).reverse()
    while (fanCards.length && fanCards.length < 3) fanCards.unshift(fanCards[0])
    let i = 0
    const S = () => `class="st" style="--i:${anim ? i++ : 0}"`
    let html = `
<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtHead.format(now))}</div><h1><mark>Flash</mark>cards</h1></div>
<button class="rbtn" data-act="settings" aria-label="Settings">${ic(I.gear)}</button><button class="rbtn hlb" data-act="newdeck" aria-label="New deck">${ic(I.plus)}</button></div>`
    if (!decks.size) {
      html += `<div class="empty st"><div class="art"><div class="ix"></div><div class="ix"></div><div class="ix"></div></div><h3>Make your first deck</h3><p>Write a question on the front, the answer on the back. We’ll bring each card back right before you’d forget it.</p>
<div class="acts"><button class="pbtn" data-act="newdeck">${ic(I.plus)} Create a deck</button><button class="gbtn" data-act="samples">${ic(I.spark)} Try an example</button></div></div>`
      scroller.innerHTML = html
      return
    }
    html += `<div class="hero st" style="--i:${anim ? i++ : 0}"><div class="row"><div class="l">`
    if (q.length) {
      html += `<div class="lab">Due today</div><div class="big"><span data-n="due">${nf.format(anim ? shown.due : q.length)}</span><small>${q.length === 1 ? 'card' : 'cards'}</small></div>
<div class="mix"><b>${nf.format(nRev)}</b> to review · <b>${nf.format(nNew)}</b> new</div>`
    } else {
      const next = all.filter((c) => !isNew(c)).sort((a, b) => a.due - b.due)[0]
      const nd = next ? daysBetween(now, next.due) : 0
      const nCount = next ? all.filter((c) => !isNew(c) && dayStart(c.due) === dayStart(next.due)).length : 0
      html += `<div class="lab">Due today</div><div class="done">All caught up <span class="ck">${ic(I.check)}</span></div>
<div class="mix">${next ? `Next: <b>${plural(nCount, 'card', 'cards')}</b> ${nd <= 1 ? 'tomorrow' : 'on ' + esc(fmtShort.format(next.due))}` : 'Add cards to start learning'}</div>`
    }
    html += `</div><div class="fan" aria-hidden="true">${fanCards.map((c) => `<div class="ix" style="--c:${tabColor(decks.get(c?.deck)?.color)}"><i></i><span>${esc(c?.front || '')}</span></div>`).join('')}</div></div>`
    html += q.length
      ? `<button class="go" data-act="study">${ic(I.play)} Start review</button>`
      : (all.some((c) => !isNew(c)) ? `<button class="go soft" data-act="ahead">${ic(I.arrow)} Study ahead</button>` : `<button class="go soft" data-act="opendeck" data-id="${esc(deckList[0].id)}">${ic(I.plus)} Add cards</button>`)
    html += `<div class="chips">${deckList.slice(0, 4).map((d) => { const k = buildQueue(d.id).length; return `<span style="--c:${tabColor(d.color)}"><i></i>${esc(d.name)}${k ? ` <em>${nf.format(k)}</em>` : ''}</span>` }).join('')}</div></div>`
    html += `<div class="tiles">
<div ${S()}><div class="tile"><div class="v">${st ? ic(I.flame) : ''}<span data-n="streak">${nf.format(anim ? shown.streak : st)}</span></div><div class="k">Day streak</div></div></div>
<div ${S()}><div class="tile"><div class="v"><span data-n="today">${nf.format(anim ? shown.today : td)}</span></div><div class="k">Done today</div></div></div>
<div ${S()}><div class="tile"><div class="v">${ret == null ? '—' : pf.format(ret)}</div><div class="k">7-day recall</div></div></div></div>`
    // 7-day forecast
    const fc = []
    for (let d = 0; d < 7; d++) {
      const s = addDays(dayStart(now), d), e = addDays(s, 1)
      const n = d === 0 ? nRev : all.filter((c) => !isNew(c) && !c.learn && c.due >= s && c.due < e).length
      fc.push({ s, n })
    }
    const mx = Math.max(4, ...fc.map((f) => f.n))
    html += `<div ${S()}><div class="fc"><div class="sec"><h2>Coming up</h2><span class="aside">${cAll.fresh ? `${plural(cAll.fresh, 'new card', 'new cards')} waiting` : 'Reviews per day'}</span></div>
<div class="bars">${fc.map((f, k) => `<div class="bar ${k === 0 ? 'today' : ''}" style="--i:${k}"><span class="n">${f.n || ''}</span><i class="b" style="height:${Math.max(4, Math.round((f.n / mx) * 62))}px"></i><span class="d">${k === 0 ? 'Today' : esc(fmtWd.format(f.s))}</span></div>`).join('')}</div></div></div>`
    html += `<div class="dh"><h2>Decks</h2><span class="cnt">${nf.format(decks.size)}</span><button class="add" data-act="newdeck">${ic(I.plus)} New deck</button></div>`
    if (hasSample) html += `<div class="banner st" style="--i:${anim ? i++ : 0}">${ic(I.spark)}<span>These are example decks — study them, edit them, or clear them.</span><button data-act="clearsamples">Clear</button></div>`
    html += `<div class="decks">${deckList.map((d) => {
      const k = counts(deckCards(d.id), now)
      const tot = Math.max(1, k.total)
      const studyN = buildQueue(d.id).length
      return `<div ${S()}><div class="deck" role="button" tabindex="0" data-act="opendeck" data-id="${esc(d.id)}" data-tab="${esc(d.sample ? 'Example' : TABS[d.color]?.n || 'Deck')}" style="--c:${tabColor(d.color)}">
<div class="top"><div class="nm"><b>${esc(d.name)}</b><span>${plural(k.total, 'card', 'cards')}${k.fresh ? ` · ${nf.format(k.fresh)} new` : ''}</span></div>
${studyN ? `<span class="due">${nf.format(studyN)} to study</span>` : `<span class="due ok">${ic(I.check)}Done</span>`}
${studyN ? `<button class="pl" data-act="studydeck" data-id="${esc(d.id)}" aria-label="Study ${esc(d.name)}">${ic(I.play)}</button>` : ''}</div>
<div class="mbar">${k.total ? `<i class="m" style="flex-grow:${k.mature / tot}"></i><i class="y" style="flex-grow:${k.young / tot}"></i><i class="w" style="flex-grow:${k.fresh / tot}"></i>` : '<i class="w" style="flex-grow:1"></i>'}</div>
<div class="lg"><span style="--dot:var(--c)">${nf.format(k.mature)} mastered</span><span style="--dot:color-mix(in srgb,var(--c) 42%,var(--sf))">${nf.format(k.young)} learning</span><span style="--dot:var(--track)">${nf.format(k.fresh)} new</span></div></div></div>`
    }).join('')}</div>`
    const top = scroller.scrollTop
    scroller.innerHTML = html
    scroller.scrollTop = top
    if (anim) {
      tweenNum(scroller.querySelector('[data-n=due]'), shown.due, q.length)
      tweenNum(scroller.querySelector('[data-n=streak]'), shown.streak, st)
      tweenNum(scroller.querySelector('[data-n=today]'), shown.today, td)
    }
    shown = { due: q.length, streak: st, today: td }
  }

  // ───────────────────────── sheets ─────────────────────────
  let sheet = null, closeT = 0
  function openSheet(kind, headHTML, bodyHTML, tall = false, extra = {}) {
    clearTimeout(closeT)
    sheet = { kind, ...extra }
    shead.innerHTML = headHTML
    sbody.innerHTML = bodyHTML
    sbody.scrollTop = 0
    panel.classList.toggle('tall', tall)
    panel.style.transform = ''
    layer.classList.add('show')
    layer.setAttribute('aria-hidden', 'false')
    requestAnimationFrame(() => layer.classList.add('open'))
    if (reduced || ctx.paused) layer.classList.add('open')
  }
  function closeSheet() {
    if (!layer.classList.contains('show')) return
    sheet = null
    layer.classList.remove('open')
    panel.style.transform = ''
    layer.setAttribute('aria-hidden', 'true')
    try { document.activeElement?.blur?.() } catch {}
    closeT = setTimeout(() => { layer.classList.remove('show'); if (!sheet) { sbody.innerHTML = ''; shead.innerHTML = '' } }, reduced ? 0 : 320)
    paint(false)
  }
  cleanups.push(() => clearTimeout(closeT))
  const head = (title, color) => `<div class="sh">${color != null ? `<i class="cdot" style="--c:${tabColor(color)}"></i>` : ''}<h3>${esc(title)}</h3><button class="xb" data-act="close" aria-label="Close">${ic(I.x)}</button></div>`
  const swatches = (sel) => `<div class="sw">${TABS.map((t, k) => `<button data-color="${k}" class="${k === sel ? 'on' : ''}" style="--c:${tabColor(k)}" aria-label="${t.n}">${ic(I.check)}</button>`).join('')}</div>`

  function openNewDeck() {
    const color = decks.size % TABS.length
    openSheet('newdeck', head('New deck', null), `<label class="fl" for="dk-nm">Name</label><input id="dk-nm" class="inp" data-f="name" maxlength="40" placeholder="e.g. French verbs, Anatomy, AWS" autocomplete="off" enterkeyhint="next">
<label class="fl">Tab color</label>${swatches(color)}
<div class="acts2"><button class="pbtn" data-act="createdeck">${ic(I.plus)} Create deck</button></div>
<p class="hint">Tip — you can paste a whole list of cards right after.</p>`, false, { color })
    setTimeout(() => sbody.querySelector('[data-f=name]')?.focus(), 350)
  }
  function openDeck(id, opts = {}) {
    const d = decks.get(id)
    if (!d) return
    const now = Date.now()
    const list = deckCards(id).sort((a, b) => b.created - a.created)
    const studyN = buildQueue(id).length
    const rows = list.map((c) => { const s = cardStatus(c, now); return `<button class="crow" data-act="editcard" data-id="${esc(c.id)}"><div class="tx"><div class="f">${esc(c.front)}</div><div class="b">${esc(c.back)}</div></div><span class="pill ${s.cls}">${esc(s.t)}</span></button>` }).join('')
    openSheet('deck', head(d.name, d.color), `
<div class="dacts">${studyN ? `<button class="pbtn" data-act="studydeck" data-id="${esc(id)}">${ic(I.play)} Study ${nf.format(studyN)}</button>` : list.some((c) => !isNew(c)) ? `<button class="pbtn" data-act="aheaddeck" data-id="${esc(id)}">${ic(I.arrow)} Study ahead</button>` : ''}<button class="gbtn" data-act="paste" data-id="${esc(id)}">${ic(I.paste)} Paste list</button></div>
<div class="addbox"><label class="fl" for="dk-f">Front</label><textarea id="dk-f" class="inp" data-f="front" rows="2" maxlength="600" placeholder="Question, word or prompt" enterkeyhint="next"></textarea>
<label class="fl" for="dk-b">Back</label><textarea id="dk-b" class="inp" data-f="back" rows="2" maxlength="600" placeholder="Answer" enterkeyhint="done"></textarea>
<div class="acts2"><button class="pbtn" data-act="addcard" data-id="${esc(id)}">${ic(I.plus)} Add card</button></div></div>
<label class="fl">${plural(list.length, 'card', 'cards')}</label>
<div class="clist">${rows || '<p class="hint">No cards yet — add your first one above, or paste a list.</p>'}</div>
<label class="fl">Deck</label><input class="inp" data-f="dname" data-id="${esc(id)}" maxlength="40" value="${esc(d.name)}" aria-label="Deck name">
<div style="margin-top:12px">${swatches(d.color)}</div>
<div style="margin-top:14px"><button class="dbtn" data-act="deldeck" data-id="${esc(id)}">${ic(I.trash)} Delete deck</button></div>`, true, { id })
    if (opts.focus) setTimeout(() => sbody.querySelector('[data-f=front]')?.focus(), 350)
  }
  function openEdit(cid) {
    const c = cards.get(cid)
    if (!c) return
    const d = decks.get(c.deck)
    const s = cardStatus(c)
    const facts = isNew(c) ? 'Not studied yet' : `${plural(c.reps, 'review', 'reviews')} · interval ${fmtIvl(c.ivl || 0)} · ${s.t === 'Due' ? 'due now' : 'next ' + s.t.toLowerCase()}${c.lapses ? ` · forgot ${plural(c.lapses, 'time', 'times')}` : ''}`
    openSheet('edit', head('Edit card', d?.color), `<label class="fl" for="dk-ef">Front</label><textarea id="dk-ef" class="inp" data-f="efront" rows="3" maxlength="600">${esc(c.front)}</textarea>
<label class="fl" for="dk-eb">Back</label><textarea id="dk-eb" class="inp" data-f="eback" rows="3" maxlength="600">${esc(c.back)}</textarea>
<p class="hint">${esc(facts)}</p>
<div class="acts2"><button class="gbtn" data-act="backdeck" data-id="${esc(c.deck)}">Cancel</button><button class="pbtn" data-act="savecard" data-id="${esc(cid)}">${ic(I.check)} Save</button></div>
<div class="acts2"><button class="gbtn" data-act="resetcard" data-id="${esc(cid)}">${ic(I.retry)} Reset progress</button></div>
<div style="margin-top:8px"><button class="dbtn" data-act="delcard" data-id="${esc(cid)}">${ic(I.trash)} Delete card</button></div>`, true, { id: cid })
  }
  const SEP = /\t| [-–—=] | ?[–—] ?|;| :: | : /
  function parseList(text) {
    return String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
      const m = SEP.exec(l)
      if (!m) return null
      const f = l.slice(0, m.index).trim(), b = l.slice(m.index + m[0].length).trim()
      return f && b ? [f.slice(0, 600), b.slice(0, 600)] : null
    }).filter(Boolean)
  }
  function openPaste(id) {
    const d = decks.get(id)
    openSheet('paste', head('Paste a list', d?.color), `<p class="hint">One card per line — front and back separated by a <b>tab</b>, a <b>dash</b> with spaces around it, a <b>semicolon</b> or a <b>colon</b>. Copy straight from a spreadsheet or your notes.</p>
<textarea class="inp paste" data-f="paste" placeholder="${esc('photosynthesis - how plants make sugar from light\nla mesa - the table\n7 × 8 ; 56')}" spellcheck="false"></textarea>
<p class="hint" data-pcount>Nothing detected yet</p>
<div class="acts2"><button class="gbtn" data-act="backdeck" data-id="${esc(id)}">Back</button><button class="pbtn" data-act="importlist" data-id="${esc(id)}" disabled>${ic(I.plus)} Add cards</button></div>`, true, { id })
    setTimeout(() => sbody.querySelector('[data-f=paste]')?.focus(), 350)
  }
  function openSettings() {
    openSheet('settings', head('Settings', null), `<label class="fl">New cards per day</label>
<div class="stp"><button data-act="npd" data-d="-5" aria-label="Fewer">−</button><b data-npd>${nf.format(newPerDay)}</b><button data-act="npd" data-d="5" aria-label="More">+</button><span>across all decks</span></div>
<p class="hint">Reviews are never capped — only how many brand-new cards join each day.</p>
<label class="fl">How it works</label>
<p class="hint">After you flip a card, rate how well you knew it. <b>Again</b> brings it back in 10 minutes, <b>Hard</b>, <b>Good</b> and <b>Easy</b> push it further out — each button shows when you’ll see it next. Swipe right for Good, left for Again.</p>
<div class="acts2"><button class="gbtn" data-act="samples">${ic(I.spark)} Add example decks</button></div>`)
  }

  // ───────────────────────── review session ─────────────────────────
  let ses = null
  let pausedAt = 0
  ctx.onPause?.(() => { cancelAnimationFrame(raf); raf = 0; pausedAt = Date.now(); if (statsT) { clearTimeout(statsT); saveStats(true) } })
  ctx.onResume?.(() => { if (ses && pausedAt) ses.paused += Date.now() - pausedAt; pausedAt = 0; kick(); if (!ses && !sheet) paint(false) })

  function startSession(deckId, ahead = false) {
    const q = buildQueue(deckId, ahead)
    if (!q.length) { toast('Nothing to study right now'); return }
    if (sheet) { sheet = null; layer.classList.remove('open', 'show'); layer.setAttribute('aria-hidden', 'true') }
    ses = { deckId, ahead, queue: q, total: q.length, done: 0, seen: new Set(), res: [0, 0, 0, 0], hist: [], flipped: false, t0: Date.now(), paused: 0 }
    rv.classList.add('show')
    rv.setAttribute('aria-hidden', 'false')
    requestAnimationFrame(() => rv.classList.add('open'))
    if (reduced || ctx.paused) rv.classList.add('open')
    paintCard()
  }
  function endSession() {
    ses = null
    rv.classList.remove('open')
    rv.setAttribute('aria-hidden', 'true')
    setTimeout(() => { if (!ses) { rv.classList.remove('show'); rv.innerHTML = '' } }, reduced ? 0 : 380)
    saveStats(true)
    paint(true)
  }
  function topBar() {
    const d = ses.deckId ? decks.get(ses.deckId) : null
    const left = ses.queue.length
    return `<div class="rtop"><button class="rbtn" data-act="endses" aria-label="Close">${ic(I.x)}</button><div class="meta"><b>${esc(d ? d.name : 'All decks')}${ses.ahead ? ' · ahead' : ''}</b><span>${left ? `${plural(left, 'card', 'cards')} left` : 'Done'}</span></div>
<button class="rbtn" data-act="undo" aria-label="Undo" ${ses.hist.length ? '' : 'disabled'}>${ic(I.undo)}</button></div><div class="prog"><i style="width:${(ses.done / ses.total) * 100}%"></i></div>`
  }
  function paintCard() {
    if (!ses) return
    const id = ses.queue[0]
    const c = cards.get(id)
    if (!c) { ses.queue.shift(); if (ses.queue.length) return paintCard(); return paintSummary() }
    const d = decks.get(c.deck)
    ses.flipped = false
    const now = Date.now()
    const s = cardStatus(c, now)
    const tag = isNew(c) ? 'New' : c.learn ? 'Relearn' : 'Review'
    const ivls = GRADES.map((_, g) => (g === 0 ? 0 : schedule(c, g, now).ivl))
    rv.innerHTML = `${topBar()}
<div class="stage"><div class="flip" data-flip style="--c:${tabColor(d?.color)}"><div class="stamp l">Again</div><div class="stamp r">Good</div><div class="in">
<div class="face front"><div class="tag"><span>${esc(d?.name || '')}</span><em>${esc(tag)}</em></div><div class="q ${sizeCls(c.front)}">${esc(c.front)}</div><div class="small">Tap to flip</div></div>
<div class="face back"><div class="tag"><span>Answer</span><em>${esc(s.cls === 'new' ? 'First time' : `${plural(c.reps, 'review', 'reviews')}`)}</em></div><div class="small" style="margin:0 0 4px">${esc(c.front)}</div><div class="q ${sizeCls(c.back)}"><span class="hlt">${esc(c.back)}</span></div></div>
</div></div><div class="tip" data-tip>Think of the answer, then flip</div></div>
<div class="rbot"><button class="pbtn showb" data-act="flip">Show answer</button></div>`
    rv._ivls = ivls
  }
  function flip(on = !ses.flipped) {
    if (!ses) return
    ses.flipped = on
    const f = rv.querySelector('[data-flip]')
    f?.classList.toggle('on', on)
    const tip = rv.querySelector('[data-tip]')
    if (tip) tip.textContent = on ? 'Swipe right if you knew it, left if not' : 'Think of the answer, then flip'
    const bot = rv.querySelector('.rbot')
    if (on && bot && !bot.querySelector('.grades')) {
      bot.innerHTML = `<div class="grades">${GRADES.map((g, k) => `<button class="${g.k}" data-grade="${k}" style="--gc:var(--${g.k})"><b>${g.label}</b><span>${fmtIvl(rv._ivls[k])}</span></button>`).join('')}</div>`
    }
  }
  function grade(g) {
    if (!ses || !ses.flipped) return
    const id = ses.queue[0]
    const c = cards.get(id)
    if (!c) return
    const now = Date.now()
    const first = !ses.seen.has(id)
    const delta = { r: first ? 1 : 0, n: first && isNew(c) ? 1 : 0, ok: first && g >= 1 ? 1 : 0 }
    ses.hist.push({ id, prev: { ...c }, queue: [...ses.queue], done: ses.done, delta, g, first })
    const nc = schedule(c, g, now)
    cards.set(id, nc)
    saveCard(nc)
    { const t = today(); t.r += delta.r; t.n += delta.n; t.ok += delta.ok; saveStats() }
    ses.seen.add(id)
    if (first) ses.res[g]++
    ses.queue.shift()
    if (g === 0) ses.queue.splice(Math.min(3, ses.queue.length), 0, id)
    else ses.done++
    if (!ses.queue.length) { paintSummary(); return }
    paintCard()
    if (!reduced) { const f = rv.querySelector('[data-flip]'); f?.animate?.([{ transform: 'translateY(26px) scale(.96)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' }) }
  }
  function undo() {
    if (!ses || !ses.hist.length) return
    const h = ses.hist.pop()
    cards.set(h.id, h.prev)
    saveCard(h.prev)
    const t = today(); t.r -= h.delta.r; t.n -= h.delta.n; t.ok -= h.delta.ok; saveStats()
    if (h.first) { ses.seen.delete(h.id); ses.res[h.g]-- }
    ses.queue = h.queue; ses.done = h.done
    paintCard()
    flip(true)
  }
  function paintSummary() {
    const n = ses.seen.size
    const ok = ses.res[1] + ses.res[2] + ses.res[3]
    const pct = n ? ok / n : 0
    const mins = Math.max(1, Math.round((Date.now() - ses.t0 - ses.paused) / 60000))
    const now = Date.now()
    const tm = [...cards.values()].filter((c) => !isNew(c) && !c.learn && dayStart(c.due) === addDays(dayStart(now), 1)).length
    const R = 74, L = 2 * Math.PI * R
    ses.queue = []
    rv.innerHTML = `${topBar()}<div class="sum">
<div class="ring"><svg viewBox="0 0 170 170"><circle cx="85" cy="85" r="${R}" fill="none" stroke="var(--track)" stroke-width="14"/><circle data-arc cx="85" cy="85" r="${R}" fill="none" stroke="var(--hl)" stroke-width="14" stroke-linecap="round" stroke-dasharray="${L}" stroke-dashoffset="${reduced ? L * (1 - pct) : L}" style="transition:stroke-dashoffset 1s cubic-bezier(.2,.8,.2,1)"/></svg><div class="c"><b data-pct>0%</b><span>recalled</span></div></div>
<h2>${pct >= 0.9 ? 'Sharp session!' : pct >= 0.7 ? 'Nicely done' : 'Every rep counts'}</h2>
<p class="sub">${plural(n, 'card', 'cards')} in ${plural(mins, 'minute', 'minutes')}${streak() > 1 ? ` · ${nf.format(streak())}-day streak` : ''}</p>
<div class="gsplit">${GRADES.map((g, k) => `<div style="--gc:var(--${g.k})"><b>${nf.format(ses.res[k])}</b><span>${g.label}</span></div>`).join('')}</div>
<p class="nextl">${tm ? `Tomorrow: <b>${plural(tm, 'card', 'cards')}</b> to review` : 'Nothing due tomorrow — enjoy the break'}</p>
<div style="flex:1"></div>
<div style="width:100%;margin-top:22px"><button class="pbtn" data-act="endses">${ic(I.check)} Done</button></div></div>`
    const arc = rv.querySelector('[data-arc]')
    requestAnimationFrame(() => requestAnimationFrame(() => { if (arc) arc.style.strokeDashoffset = String(L * (1 - pct)) }))
    if (ctx.paused || reduced) arc && (arc.style.strokeDashoffset = String(L * (1 - pct)))
    tweenNum(rv.querySelector('[data-pct]'), 0, Math.round(pct * 100), (v) => v + '%')
    const ar = app.getBoundingClientRect(), rr = rv.querySelector('.ring')?.getBoundingClientRect()
    confetti(ar.width / 2, rr ? rr.top - ar.top + 85 : ar.height * 0.3, true)
  }

  // card gestures: tap flips, horizontal swipe grades once flipped
  let sw = null
  rv.addEventListener('pointerdown', (e) => {
    const f = e.target.closest('[data-flip]')
    if (!f || !ses) return
    sw = { x: e.clientX, y: e.clientY, dx: 0, id: e.pointerId, f, moved: false }
    try { f.setPointerCapture(e.pointerId) } catch {}
  })
  rv.addEventListener('pointermove', (e) => {
    if (!sw || e.pointerId !== sw.id) return
    sw.dx = e.clientX - sw.x
    if (Math.abs(sw.dx) > 8 || Math.abs(e.clientY - sw.y) > 8) sw.moved = true
    if (!ses.flipped || !sw.moved) return
    sw.f.style.transition = 'none'
    sw.f.style.transform = `translateX(${sw.dx}px) rotate(${sw.dx / 22}deg)`
    const k = clamp(Math.abs(sw.dx) / 110, 0, 1)
    sw.f.querySelector('.stamp.l').style.opacity = sw.dx < 0 ? k : 0
    sw.f.querySelector('.stamp.r').style.opacity = sw.dx > 0 ? k : 0
  })
  const swEnd = (e) => {
    if (!sw || e.pointerId !== sw.id) return
    const s = sw; sw = null
    if (!s.moved) { flip(); return }
    if (ses?.flipped && Math.abs(s.dx) > 100) {
      const g = s.dx > 0 ? 2 : 0
      s.f.style.transition = 'transform .22s ease-in, opacity .22s'
      s.f.style.transform = `translateX(${s.dx > 0 ? 520 : -520}px) rotate(${s.dx > 0 ? 18 : -18}deg)`
      s.f.style.opacity = '0'
      setTimeout(() => grade(g), reduced ? 0 : 200)
      return
    }
    s.f.style.transition = 'transform .3s cubic-bezier(.2,1.3,.4,1)'
    s.f.style.transform = ''
    s.f.querySelectorAll('.stamp').forEach((x) => { x.style.opacity = 0 })
  }
  rv.addEventListener('pointerup', swEnd)
  rv.addEventListener('pointercancel', swEnd)

  // ───────────────────────── actions ─────────────────────────
  function createDeck() {
    const name = (sbody.querySelector('[data-f=name]')?.value || '').trim()
    if (!name) { sbody.querySelector('[data-f=name]')?.focus(); toast('Give your deck a name'); return }
    const d = { id: uid(), name: name.slice(0, 40), color: sheet?.color ?? 0, created: Date.now() }
    decks.set(d.id, d)
    saveDeck(d)
    paint(false)
    openDeck(d.id, { focus: true })
    toast(`“${d.name}” created`)
  }
  function addCard(deckId) {
    const fEl = sbody.querySelector('[data-f=front]'), bEl = sbody.querySelector('[data-f=back]')
    const front = (fEl?.value || '').trim(), back = (bEl?.value || '').trim()
    if (!front || !back) { (front ? bEl : fEl)?.focus(); toast(front ? 'Add the answer on the back' : 'Write the front of the card'); return }
    const c = { id: uid(), deck: deckId, front, back, created: Date.now(), reps: 0, ivl: 0, ease: 2.5, lapses: 0, due: Date.now(), learn: false, last: 0 }
    cards.set(c.id, c)
    saveCard(c)
    const n = deckCards(deckId).length
    openDeck(deckId)
    sbody.querySelector('[data-f=front]')?.focus()
    const row = sbody.querySelector(`[data-id="${CSS.escape(c.id)}"]`)
    row?.animate?.([{ background: 'var(--hl-soft)' }, { background: 'transparent' }], { duration: 1200 })
    toast(`Card added · ${plural(n, 'card', 'cards')} in this deck`)
  }
  function deleteDeck(id) {
    const d = decks.get(id)
    if (!d) return
    const gone = deckCards(id)
    decks.delete(id); dropKey('deck:' + id)
    for (const c of gone) { cards.delete(c.id); dropKey('card:' + c.id) }
    closeSheet()
    toast(`Deleted “${d.name.length > 20 ? d.name.slice(0, 19) + '…' : d.name}”`, 'Undo', () => {
      decks.set(d.id, d); saveDeck(d)
      for (const c of gone) { cards.set(c.id, c); saveCard(c) }
      paint(true)
    })
  }
  function deleteCard(id) {
    const c = cards.get(id)
    if (!c) return
    cards.delete(id); dropKey('card:' + id)
    openDeck(c.deck)
    toast('Card deleted', 'Undo', () => { cards.set(c.id, c); saveCard(c); if (sheet?.kind === 'deck' && sheet.id === c.deck) openDeck(c.deck); else paint(false) })
  }

  app.addEventListener('click', (e) => {
    const sc = e.target.closest('[data-color]')
    if (sc && sheet) {
      const k = Number(sc.dataset.color)
      sbody.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('on', b === sc))
      if (sheet.kind === 'newdeck') sheet.color = k
      if (sheet.kind === 'deck') { const d = decks.get(sheet.id); if (d) { d.color = k; saveDeck(d); shead.querySelector('.cdot')?.style.setProperty('--c', tabColor(k)) } }
      return
    }
    const gb = e.target.closest('[data-grade]')
    if (gb) { grade(Number(gb.dataset.grade)); return }
    const a = e.target.closest('[data-act]')
    if (!a) return
    const act = a.dataset.act, id = a.dataset.id
    {
      switch (act) {
        case 'retry': scroller.innerHTML = ''; load(); break
        case 'study': startSession(null); break
        case 'ahead': startSession(null, true); break
        case 'studydeck': startSession(id); break
        case 'aheaddeck': startSession(id, true); break
        case 'opendeck': openDeck(id); break
        case 'newdeck': openNewDeck(); break
        case 'createdeck': createDeck(); break
        case 'settings': openSettings(); break
        case 'close': closeSheet(); break
        case 'samples': {
          closeSheet()
          if ([...decks.values()].some((d) => d.sample)) { toast('The example decks are already here'); break }
          addSamples(true); toast('Example decks added'); break
        }
        case 'clearsamples': clearSamples(); break
        case 'addcard': addCard(id); break
        case 'editcard': openEdit(id); break
        case 'backdeck': openDeck(id); break
        case 'paste': openPaste(id); break
        case 'savecard': {
          const c = cards.get(id)
          const f = (sbody.querySelector('[data-f=efront]')?.value || '').trim(), b = (sbody.querySelector('[data-f=eback]')?.value || '').trim()
          if (!c) break
          if (!f || !b) { toast('Both sides need some text'); break }
          const nc = { ...c, front: f, back: b }
          cards.set(id, nc); saveCard(nc); openDeck(c.deck); toast('Card saved')
          break
        }
        case 'resetcard': {
          const c = cards.get(id)
          if (!c) break
          const nc = { ...c, reps: 0, ivl: 0, ease: 2.5, lapses: 0, learn: false, due: Date.now(), last: 0 }
          cards.set(id, nc); saveCard(nc); openDeck(c.deck); toast('Progress reset — it’s a new card again', 'Undo', () => { cards.set(id, c); saveCard(c); if (sheet?.kind === 'deck') openDeck(c.deck); else paint(false) })
          break
        }
        case 'delcard': deleteCard(id); break
        case 'deldeck': {
          if (a.dataset.sure) { deleteDeck(id); break }
          a.dataset.sure = '1'
          a.innerHTML = `${ic(I.trash)} Tap again to delete ${plural(deckCards(id).length, 'card', 'cards')}`
          setTimeout(() => { if (a.isConnected) { delete a.dataset.sure; a.innerHTML = `${ic(I.trash)} Delete deck` } }, 3500)
          break
        }
        case 'importlist': {
          const items = parseList(sbody.querySelector('[data-f=paste]')?.value)
          if (!items.length) break
          let t = Date.now()
          for (const [front, back] of items) {
            const c = { id: uid(), deck: id, front, back, created: t++, reps: 0, ivl: 0, ease: 2.5, lapses: 0, due: Date.now(), learn: false, last: 0 }
            cards.set(c.id, c); saveCard(c)
          }
          openDeck(id)
          toast(`Added ${plural(items.length, 'card', 'cards')}`)
          const ar = app.getBoundingClientRect(); confetti(ar.width / 2, ar.height * 0.35, false)
          break
        }
        case 'npd': {
          newPerDay = clamp(newPerDay + Number(a.dataset.d), 0, 200)
          ctx.setState?.({ newPerDay })
          const el = sbody.querySelector('[data-npd]'); if (el) el.textContent = nf.format(newPerDay)
          break
        }
        case 'flip': flip(true); break
        case 'undo': undo(); break
        case 'endses': endSession(); break
      }
    }
  })
  // keyboard: enter on a deck card, space flips, 1–4 grade, Escape closes
  app.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches?.('.deck')) e.target.click() })
  const onKey = (e) => {
    if (e.target?.matches?.('input,textarea')) {
      if (e.key === 'Enter' && !e.shiftKey && e.target.dataset.f === 'name') { e.preventDefault(); createDeck() }
      if (e.key === 'Enter' && !e.shiftKey && e.target.dataset.f === 'back') { e.preventDefault(); addCard(e.target.closest('.sbody') && sheet?.id) }
      if (e.key === 'Enter' && !e.shiftKey && e.target.dataset.f === 'front') { e.preventDefault(); sbody.querySelector('[data-f=back]')?.focus() }
      return
    }
    if (ses && rv.classList.contains('show')) {
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!ses.queue.length) endSession(); else flip() }
      else if (/^[1-4]$/.test(e.key)) grade(Number(e.key) - 1)
      else if (e.key === 'Escape') endSession()
      else if ((e.metaKey || e.ctrlKey) && e.key === 'z') undo()
      return
    }
    if (e.key === 'Escape' && layer.classList.contains('show')) closeSheet()
  }
  document.addEventListener('keydown', onKey)
  cleanups.push(() => document.removeEventListener('keydown', onKey))
  app.addEventListener('input', (e) => {
    const f = e.target.dataset?.f
    if (f === 'paste') {
      const n = parseList(e.target.value).length
      const lines = String(e.target.value).split(/\n/).filter((l) => l.trim()).length
      const p = sbody.querySelector('[data-pcount]')
      if (p) p.innerHTML = n ? `<b>${plural(n, 'card', 'cards')}</b> ready${lines > n ? ` · ${nf.format(lines - n)} line${lines - n === 1 ? '' : 's'} without a separator skipped` : ''}` : 'Nothing detected yet'
      const b = sbody.querySelector('[data-act=importlist]')
      if (b) { b.disabled = !n; b.innerHTML = `${ic(I.plus)} Add ${n ? plural(n, 'card', 'cards') : 'cards'}` }
    }
  })
  app.addEventListener('change', (e) => {
    if (e.target.dataset?.f === 'dname') {
      const d = decks.get(e.target.dataset.id), v = e.target.value.trim()
      if (d && v && v !== d.name) { d.name = v.slice(0, 40); saveDeck(d); const h = shead.querySelector('h3'); if (h) h.textContent = d.name }
    }
  })

  // sheet: tap the scrim or swipe down to dismiss
  let scrimDown = false
  const scrim = layer.querySelector('.scrim')
  scrim.addEventListener('pointerdown', () => { scrimDown = true })
  scrim.addEventListener('click', () => { if (scrimDown) closeSheet(); scrimDown = false })
  let drag = null
  function dragStart(e, fromBody) {
    if (fromBody && (sbody.scrollTop > 0 || e.target.closest('input,textarea,button,.sw'))) return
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
    if (d.dy > 110 || (v > 0.6 && d.dy > 30)) closeSheet()
    else panel.style.transform = ''
  }
  grab.addEventListener('pointerdown', (e) => dragStart(e, false))
  shead.addEventListener('pointerdown', (e) => { if (!e.target.closest('button')) dragStart(e, false) })
  sbody.addEventListener('pointerdown', (e) => dragStart(e, true))
  panel.addEventListener('pointermove', dragMove)
  panel.addEventListener('pointerup', dragEnd)
  panel.addEventListener('pointercancel', dragEnd)

  ctx.onThemeChange?.(() => {
    applyVars()
    if (!loaded) return
    paint(false)
    if (sheet?.kind === 'deck') openDeck(sheet.id)
    if (ses && ses.queue.length) { const was = ses.flipped; paintCard(); if (was) flip(true) }
  })

  // midnight rollover: due counts change at the start of a new day
  let dayKey = ymd()
  const tick = () => { if (ymd() !== dayKey) { dayKey = ymd(); if (!ses && !sheet) paint(false) } }
  let tickT = setInterval(tick, 60000)
  ctx.onPause?.(() => { clearInterval(tickT); tickT = 0 })
  ctx.onResume?.(() => { if (!tickT) tickT = setInterval(tick, 60000); tick() })
  cleanups.push(() => clearInterval(tickT))

  // ───────────────────────── go ─────────────────────────
  await load()
}
