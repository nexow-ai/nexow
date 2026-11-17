// nexow:mobile-ready
// Dreams — a dream journal. Catch a dream in the morning (title, what happened, how it felt,
// a lucid flag, tags), watch your recurring themes float up as a bubble cloud, see which of the
// last 30 nights you remembered, and find any dream again with full-text and #tag search.
//
// STORAGE (ctx.store — one key per dream, so two devices never clobber each other)
//   d:<id> -> { id, d: the MORNING you woke up (local YYYY-MM-DD), title, text, tags: string[],
//              tone: 0..5 (0 = not set), lucid: bool, at: ms of the last edit, c: ms created,
//              sample?: true on the first-run examples }
//   meta   -> { seeded: true }   examples are only ever added once
// ctx.state keeps UI prefs and the unsent draft only: filter, tag, draft.
// Dates are LOCAL calendar days built with getFullYear/getMonth/getDate (DST safe).
// Nothing touches the network: every number is computed on the device.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('drw')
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
  let dark = false
  let PAL = {}
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    // Signature: deep lagoon teal for the dreaming mind, orchid pink for lucid dreams.
    const ac = dark ? '#5ad8d0' : '#0a8a91'
    const lu = dark ? '#ff86c8' : '#d23f8c'
    const bg = dark ? mix(bg0, '#04242a', 0.42) : mix(bg0, '#dff1ef', 0.64)
    const sf = dark ? mix(bg, '#ffffff', 0.055) : '#ffffff'
    PAL = { ac, lu, tx, bg, sf }
    const v = {
      '--bg': bg,
      '--sf': sf,
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', ac, 0.07),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.47),
      '--hair': dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#08343a', 0.1),
      '--ac': ac,
      '--lu': lu,
      '--ac-soft': dark ? mix(bg, ac, 0.18) : mix('#ffffff', ac, 0.1),
      '--lu-soft': dark ? mix(bg, lu, 0.2) : mix('#ffffff', lu, 0.1),
      '--ac-ink': dark ? '#03262a' : '#ffffff',
      '--bad': dark ? '#ff8a8a' : '#c8344a',
      '--mark': dark ? 'rgba(90,216,208,.3)' : 'rgba(10,138,145,.18)',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(6,52,58,.05), 0 8px 26px rgba(6,52,58,.075)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(4,30,36,.34)',
      '--deep': dark ? 'linear-gradient(165deg,#031b21 0%,#073a44 52%,#0c5e63 100%)' : 'linear-gradient(165deg,#05313a 0%,#0a5562 52%,#138483 100%)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y || 2000, (m || 1) - 1, d || 1) }
  const validKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k || '')) && !isNaN(parseKey(k))
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayKey = () => keyOf(new Date())
  const shiftKey = (k, n) => keyOf(addDays(parseKey(k), n))
  const dayDiff = (a, b) => Math.round((parseKey(a) - parseKey(b)) / 864e5)
  const fmtLong = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric' })
  const fmtMed = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtWd = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const fmtWdLong = new Intl.DateTimeFormat(LOC, { weekday: 'long' })
  const fmtMonth = new Intl.DateTimeFormat(LOC, { month: 'long', year: 'numeric' })
  const fmtMonthOnly = new Intl.DateTimeFormat(LOC, { month: 'long' })
  const pct = new Intl.NumberFormat(LOC, { style: 'percent', maximumFractionDigits: 0 })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => { try { return crypto.randomUUID() } catch { return Date.now().toString(36) + Math.random().toString(36).slice(2, 10) } }
  const plural = (n, w, p = w + 's') => `${n} ${n === 1 ? w : p}`
  const relDay = (k) => {
    const n = dayDiff(today, k)
    return n === 0 ? 'Last night' : n === 1 ? 'The night before' : n < 7 ? `${n} nights ago` : ''
  }
  // How it felt: 0 = not set. Fixed hues read well on both themes.
  const TONES = [
    null,
    { n: 'Blissful', c: '#eaa823' },
    { n: 'Peaceful', c: '#25b49c' },
    { n: 'Strange', c: '#8a7af2' },
    { n: 'Anxious', c: '#ec8337' },
    { n: 'Nightmare', c: '#e0456a' }
  ]
  const toneColor = (t) => TONES[t]?.c || 'var(--mu)'
  const DEFAULT_TAGS = ['flying', 'water', 'falling', 'chase', 'family', 'house', 'school', 'friends', 'animals', 'late', 'lost', 'teeth']
  const normTag = (s) => String(s || '').toLowerCase().replace(/^#+/, '').replace(/[,#]/g, ' ').trim().replace(/\s+/g, ' ').slice(0, 24)
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    spark: '<path d="M12 3c.6 4.6 2.4 6.4 7 7-4.6.6-6.4 2.4-7 7-.6-4.6-2.4-6.4-7-7 4.6-.6 6.4-2.4 7-7z" fill="currentColor" stroke="none"/>',
    cloud: '<path d="M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.1 4.5 4.5 0 0 0 7 18z"/>',
    tag: '<path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1 1 0 0 1 0 1.4l-6.6 6.6a1 1 0 0 1-1.4 0z"/><circle cx="8" cy="8" r="1.3" fill="currentColor"/>',
    flame: '<path d="M12 21c-3.6 0-6-2.4-6-5.6 0-3.4 2.6-5.1 3.4-8.4 2 1.3 2.9 3 3 4.6.9-.7 1.5-1.9 1.6-3.3 2.4 1.9 4 4.3 4 7.1 0 3.2-2.4 5.6-6 5.6z"/>'
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'dr-app'
  app.innerHTML = `
<style>
#root.drw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.drw>#dr-app{overflow:hidden!important;min-height:0}
#dr-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#dr-app *{box-sizing:border-box}
#root #dr-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s;user-select:none;-webkit-user-select:none}
#root #dr-app svg{max-height:none!important;max-width:none!important}
#root #dr-app :is(h1,h2,h3,h4,label,li){overflow-wrap:normal}
#root #dr-app p{overflow-wrap:break-word}
#root #dr-app :is(.new,.cta,.ghost,.pill,.fc,.tn,.sw,.save,.del,.edit,.iconbtn,.chip,.sug,.st,.more,.clr):active{transform:scale(.96)}
#root #dr-app .dc:active{transform:scale(.985)}
#dr-app.paused *{animation-play-state:paused!important}
#dr-app .ic{width:20px;height:20px;flex:none}
#dr-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#dr-app .hd{display:flex;align-items:flex-end;gap:12px;padding:4px 2px 0}
#dr-app .hd .t{flex:1;min-width:0}
#dr-app .eyebrow{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden}
#dr-app .eyebrow .ic{width:15px;height:15px}
#dr-app h1{margin:2px 0 0;font-size:32px;line-height:1.08;font-weight:800;letter-spacing:-.025em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dr-app .sub{margin-top:5px;color:var(--mu);font-size:14px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dr-app .sub b{color:var(--ac);font-weight:750}
#dr-app .sub b.l{color:var(--lu)}
#root #dr-app .new{width:48px;height:48px;border-radius:24px;flex:none;display:grid;place-items:center;background:var(--ac);color:var(--ac-ink);box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 40%,transparent);margin-bottom:2px}
#dr-app .new .ic{width:24px;height:24px}
/* banner + nudge */
#dr-app .banner{display:flex;align-items:center;gap:10px;margin-top:14px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);font-size:13.5px;font-weight:600;animation:dr-in .45s both}
#dr-app .banner span{flex:1;min-width:0;line-height:1.3}
#root #dr-app .ghost{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--ac);font-weight:750;font-size:13.5px;flex:none;box-shadow:var(--shadow)}
#dr-app .nudge{display:flex;align-items:center;gap:12px;margin-top:14px;padding:12px 12px 12px 14px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:dr-in .45s both}
#dr-app .nudge .ico{width:38px;height:38px;border-radius:13px;display:grid;place-items:center;background:var(--ac-soft);color:var(--ac);flex:none}
#dr-app .nudge .tx{flex:1;min-width:0}
#dr-app .nudge b{display:block;font-size:15px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dr-app .nudge small{display:block;font-size:12.5px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #dr-app .pill{height:40px;padding:0 16px;border-radius:20px;background:var(--ac);color:var(--ac-ink);font-weight:750;font-size:14px;flex:none}
/* hero: the dream cloud */
#dr-app .hero{position:relative;margin-top:14px;padding:14px 14px 14px;border-radius:26px;color:#fff;overflow:hidden;background:var(--deep);border:var(--border);box-shadow:0 16px 36px rgba(4,60,66,.3);animation:dr-in .5s both}
#dr-app .hero .glow{position:absolute;right:-80px;top:-90px;width:250px;height:250px;border-radius:50%;background:radial-gradient(circle,rgba(255,134,200,.2),rgba(255,134,200,0) 66%);pointer-events:none}
#dr-app .hero .glow2{position:absolute;left:-90px;bottom:-110px;width:260px;height:260px;border-radius:50%;background:radial-gradient(circle,rgba(120,240,225,.22),rgba(120,240,225,0) 66%);pointer-events:none}
#dr-app .hero .top{position:relative;display:flex;align-items:center;gap:8px;padding:0 4px}
#dr-app .hero .lab{flex:1;min-width:0;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;opacity:.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dr-app .hero .lab2{font-size:12px;font-weight:650;opacity:.7;white-space:nowrap}
#dr-app .cloud{position:relative;display:block;width:100%;height:auto;margin-top:2px;overflow:visible}
#dr-app .cloud .bub{cursor:pointer;transform-box:fill-box;transform-origin:center;animation:dr-float 6s ease-in-out infinite}
#dr-app .cloud .bub circle{transition:fill .2s}
#dr-app .cloud .bub.on circle.b{fill:rgba(255,255,255,.34);stroke:#fff}
#dr-app .cloud text{font-family:inherit;pointer-events:none}
#dr-app .cloud .pop{animation:dr-pop .6s cubic-bezier(.2,1.4,.4,1) both}
#dr-app .ph{position:relative;display:grid;place-items:center;height:118px;margin:4px 0 2px;border-radius:18px;border:1.5px dashed rgba(255,255,255,.22);font-size:13.5px;font-weight:600;opacity:.8;text-align:center;padding:0 24px}
#dr-app .nights{position:relative;margin-top:10px;padding:0 4px}
#dr-app .nights .row{display:grid;grid-template-columns:repeat(30,1fr);gap:3px;align-items:center}
#dr-app .nights i{display:block;aspect-ratio:1;border-radius:50%;background:rgba(255,255,255,.13)}
#dr-app .nights i.y{background:rgba(255,255,255,.82)}
#dr-app .nights i.l{background:#ff9fd2;box-shadow:0 0 8px rgba(255,140,200,.85)}
#dr-app .nights i.t{outline:1.5px solid rgba(255,255,255,.7);outline-offset:1.5px}
#dr-app .nights .cap{display:flex;justify-content:space-between;gap:8px;margin-top:7px;font-size:11.5px;font-weight:650;opacity:.72;white-space:nowrap}
#dr-app .hstats{position:relative;display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px}
#dr-app .hs{padding:9px 10px 8px;border-radius:16px;background:rgba(255,255,255,.1);min-width:0}
#dr-app .hs b{display:block;font-size:22px;font-weight:850;letter-spacing:-.025em;line-height:1.05;white-space:nowrap}
#dr-app .hs b small{font-size:13px;font-weight:700;opacity:.7;margin-left:3px;letter-spacing:0}
#dr-app .hs span{display:flex;align-items:center;gap:4px;margin-top:3px;font-size:11.5px;font-weight:700;opacity:.75;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dr-app .hs span .ic{width:12px;height:12px}
#dr-app .hs.lu span{color:#ffb3dc;opacity:1}
/* search + filters */
#root #dr-app .ctl{position:sticky;top:-12px;z-index:6;max-width:none!important;margin:16px -16px 0;padding:10px 16px 8px;background:transparent;transition:background .2s,box-shadow .2s}
#root #dr-app .ctl.stuck{background:var(--bg);box-shadow:0 8px 14px -12px rgba(0,0,0,.35)}
#dr-app .sbox{position:relative;display:flex;align-items:center;height:48px;border-radius:16px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);padding:0 6px 0 14px;gap:8px}
#dr-app .sbox .ic{color:var(--mu);width:19px;height:19px}
#root #dr-app .sbox input{flex:1;min-width:0;height:44px;min-height:0;border:0;outline:0;background:none;color:var(--tx);font:inherit;font-size:16px;padding:0;-webkit-appearance:none;appearance:none}
#dr-app .sbox input::placeholder{color:var(--mu)}
#dr-app .sbox input::-webkit-search-cancel-button{display:none}
#root #dr-app .clr{width:36px;height:36px;border-radius:18px;display:grid;place-items:center;color:var(--mu);background:var(--sf2);flex:none}
#dr-app .clr .ic{width:16px;height:16px}
#root #dr-app .fchips{max-width:none!important;display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;margin:10px -16px 0;padding:0 16px 2px;touch-action:pan-x pan-y}
#dr-app .fchips::-webkit-scrollbar{display:none}
#root #dr-app .fc{flex:none;display:flex;align-items:center;gap:6px;height:36px;padding:0 13px;border-radius:18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:13.5px;font-weight:700;color:var(--mu)}
#dr-app .fc i{width:8px;height:8px;border-radius:50%;flex:none}
#dr-app .fc .ic{width:14px;height:14px}
#root #dr-app .fc.on{background:var(--tx);color:var(--bg);box-shadow:none}
#root #dr-app .fc.lu.on{background:var(--lu);color:#fff}
#root #dr-app .fc.tg{background:var(--ac);color:var(--ac-ink);box-shadow:none}
#dr-app .rc{margin:12px 4px 0;font-size:13px;color:var(--mu);font-weight:600}
/* feed */
#dr-app .mh{display:flex;align-items:baseline;gap:8px;margin:20px 4px 8px}
#dr-app .mh h3{flex:1;margin:0;font-size:19px;font-weight:800;letter-spacing:-.015em}
#dr-app .mh small{font-size:13px;color:var(--mu);font-weight:600}
#dr-app .mh:first-child{margin-top:12px}
#dr-app .dc{position:relative;display:block;width:100%;margin-top:10px;padding:13px 14px 13px 18px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:left;cursor:pointer;overflow:hidden;transition:transform .14s}
#dr-app .dc::before{content:"";position:absolute;left:0;top:14px;bottom:14px;width:4px;border-radius:0 4px 4px 0;background:var(--tc)}
#dr-app .dc.in{animation:dr-in .45s both}
#dr-app .dc.lucid{background:linear-gradient(var(--sf),var(--sf)) padding-box,linear-gradient(120deg,var(--lu),#7fe6df 55%,var(--lu)) border-box;border:1.5px solid transparent}
#dr-app .dc .dt{display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:700;color:var(--mu);white-space:nowrap;overflow:hidden}
#dr-app .dc .dt .rel{color:var(--ac)}
#dr-app .badge{display:inline-flex;align-items:center;gap:3px;height:20px;padding:0 7px;border-radius:10px;font-size:11px;font-weight:800;letter-spacing:.03em;flex:none}
#dr-app .badge .ic{width:11px;height:11px}
#dr-app .badge.lu{background:var(--lu-soft);color:var(--lu)}
#dr-app .badge.ex{background:var(--ac-soft);color:var(--ac)}
#dr-app .badge.tb{background:color-mix(in srgb,var(--tc) 15%,transparent);color:var(--tc)}
#dr-app .dc .dd{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
#dr-app .tgs span.tone{display:inline-flex;align-items:center;gap:5px;background:color-mix(in srgb,var(--tc) 14%,transparent);color:color-mix(in srgb,var(--tc) 80%,var(--tx))}
#dr-app .tgs span.tone i{width:7px;height:7px;border-radius:50%;background:var(--tc)}
#dr-app .tgs span.ex{background:var(--ac-soft);color:var(--ac);font-weight:800}
#dr-app .dc h4{margin:5px 0 0;font-size:17px;font-weight:800;letter-spacing:-.01em;line-height:1.22;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
#dr-app .dc p{margin:4px 0 0;font-size:14.5px;line-height:1.42;color:color-mix(in srgb,var(--tx) 78%,var(--bg));display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
#dr-app mark{background:var(--mark);color:inherit;border-radius:4px;padding:0 1px}
#dr-app .tgs{display:flex;flex-wrap:wrap;gap:5px;margin-top:9px}
#dr-app .tgs span{height:24px;line-height:24px;padding:0 9px;border-radius:12px;background:var(--sf2);font-size:12.5px;font-weight:650;color:var(--mu);white-space:nowrap}
#dr-app .tgs span.hit{background:var(--ac-soft);color:var(--ac)}
#root #dr-app .more{display:flex;align-items:center;justify-content:center;width:100%;height:48px;margin-top:10px;border-radius:18px;background:var(--sf2);color:var(--ac);font-weight:750;font-size:14px}
#dr-app .none{margin-top:16px;padding:26px 20px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#dr-app .none .ic{width:30px;height:30px;color:var(--ac);margin-bottom:6px}
#dr-app .none b{display:block;font-size:17px;font-weight:800}
#dr-app .none p{margin:5px 0 14px;color:var(--mu);font-size:14px}
/* patterns */
#dr-app .card{margin-top:16px;padding:14px 14px 12px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:dr-in .5s both}
#dr-app .card h3{margin:0 0 10px;font-size:17px;font-weight:800;letter-spacing:-.01em}
#dr-app .mixbar{display:flex;height:14px;border-radius:7px;overflow:hidden;gap:2px}
#dr-app .mixbar i{display:block;height:100%;transform-origin:left;animation:dr-bar .8s cubic-bezier(.2,.8,.2,1) both}
#dr-app .legend{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:9px;font-size:12.5px;color:var(--mu);font-weight:650}
#dr-app .legend span{display:flex;align-items:center;gap:6px;white-space:nowrap}
#dr-app .legend i{width:9px;height:9px;border-radius:50%}
#dr-app .ins{display:flex;align-items:center;gap:12px;padding:9px 0 7px}
#dr-app .ins:first-of-type{margin-top:6px}
#dr-app .ins+.ins{border-top:1px solid var(--hair)}
#dr-app .ins .ico{width:36px;height:36px;border-radius:12px;display:grid;place-items:center;flex:none;background:var(--ac-soft);color:var(--ac)}
#dr-app .ins .ico.l{background:var(--lu-soft);color:var(--lu)}
#dr-app .ins .ico .ic{width:18px;height:18px}
#dr-app .ins .tx{flex:1;min-width:0}
#dr-app .ins b{display:block;font-size:14.5px;font-weight:700;line-height:1.25;overflow-wrap:break-word}
#dr-app .ins small{display:block;font-size:12.5px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dr-app .note{margin:16px 6px 0;font-size:12px;color:var(--mu);text-align:center;line-height:1.4}
/* empty */
#dr-app .empty{position:relative;margin-top:14px;padding:24px 20px 20px;border-radius:26px;color:#fff;background:var(--deep);border:var(--border);overflow:hidden;text-align:center;animation:dr-in .5s both}
#dr-app .empty .art{position:relative;width:150px;height:96px;margin:0 auto 8px}
#dr-app .empty .art svg{width:150px;height:96px;display:block}
#dr-app .empty .art .bub{transform-box:fill-box;transform-origin:center;animation:dr-float 5s ease-in-out infinite}
#dr-app .empty h2{position:relative;margin:0;font-size:22px;font-weight:800;letter-spacing:-.015em}
#dr-app .empty p{position:relative;margin:6px auto 0;max-width:300px;font-size:14px;line-height:1.42;opacity:.84}
#dr-app .empty .acts{position:relative;display:flex;gap:10px;justify-content:center;margin-top:16px;flex-wrap:wrap}
#root #dr-app .cta{height:46px;padding:0 20px;border-radius:23px;background:#fff;color:#05414a;font-weight:800;font-size:15px}
#root #dr-app .cta.alt{background:rgba(255,255,255,.15);color:#fff}
/* skeleton + error */
#dr-app .sk{background:linear-gradient(90deg,var(--sf2) 25%,color-mix(in srgb,var(--sf2) 40%,var(--sf)) 50%,var(--sf2) 75%);background-size:200% 100%;animation:dr-sh 1.3s linear infinite}
#dr-app .err{margin-top:40px;padding:26px 20px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#dr-app .err b{display:block;font-size:18px;font-weight:800}
#dr-app .err p{margin:6px 0 16px;color:var(--mu);font-size:14px}
#root #dr-app .err button{height:46px;padding:0 24px;border-radius:23px;background:var(--ac);color:var(--ac-ink);font-weight:800}
/* sheet */
#root #dr-app .layer{position:absolute;inset:0;z-index:20;display:none;max-width:none!important;max-height:none!important;overflow:hidden!important}
#root #dr-app .layer.show{display:block}
#dr-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#dr-app .layer.open .scrim{opacity:1}
#dr-app .panel{position:absolute;left:0;right:0;bottom:0;max-height:94%;display:flex;flex-direction:column;border-radius:28px 28px 0 0;background:var(--sf);box-shadow:0 -10px 40px rgba(2,30,36,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.85,.25,1);max-width:none!important}
#dr-app .layer.open .panel{transform:translateY(0)}
#dr-app .panel.drag{transition:none}
#dr-app .grab{display:grid;place-items:center;height:22px;flex:none;cursor:grab;touch-action:none}
#dr-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#dr-app .sbody{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 18px}
#dr-app .shd{display:flex;align-items:center;gap:10px;padding:2px 0 6px}
#dr-app .shd b{flex:1;font-size:20px;font-weight:800;letter-spacing:-.015em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #dr-app .iconbtn{width:40px;height:40px;border-radius:20px;background:var(--sf2);display:grid;place-items:center;color:var(--mu);flex:none}
#dr-app .lbl{display:block;margin:14px 2px 7px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#root #dr-app .chips{max-width:none!important;display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;margin:0 -18px;padding:0 18px 2px;touch-action:pan-x}
#dr-app .chips::-webkit-scrollbar{display:none}
#root #dr-app .chip{position:relative;flex:none;min-width:52px;height:56px;padding:0 8px;border-radius:17px;background:var(--sf2);display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.1}
#dr-app .chip small{font-size:11.5px;font-weight:700;color:var(--mu)}
#dr-app .chip b{font-size:18px;font-weight:800}
#dr-app .chip.has::after{content:"";position:absolute;bottom:6px;width:5px;height:5px;border-radius:50%;background:var(--ac)}
#root #dr-app .chip.on{background:var(--ac);color:var(--ac-ink)}
#dr-app .chip.on small{color:inherit;opacity:.85}
#dr-app .chip.on.has::after{background:var(--ac-ink)}
#root #dr-app .tin{display:block;width:100%;height:50px;min-height:0;margin-top:14px;padding:0 14px;border-radius:16px;border:1.5px solid transparent;background:var(--sf2);color:var(--tx);font:inherit;font-size:18px;font-weight:750;outline:0;-webkit-appearance:none;appearance:none}
#root #dr-app .txa{display:block;width:100%;min-height:150px;max-height:340px;margin-top:8px;padding:12px 14px;border-radius:16px;border:1.5px solid transparent;background:var(--sf2);color:var(--tx);font:inherit;font-size:17px;line-height:1.45;outline:0;resize:none;-webkit-appearance:none;appearance:none}
#root #dr-app :is(.tin,.txa):focus{border-color:var(--ac);background:var(--sf)}
#dr-app :is(.tin,.txa)::placeholder{color:var(--mu);font-weight:500}
#dr-app .cnt{margin-top:4px;text-align:right;font-size:11.5px;color:var(--mu);font-weight:600}
#dr-app .tones{display:grid;grid-template-columns:repeat(5,1fr);gap:6px}
#root #dr-app .tn{height:58px;border-radius:16px;background:var(--sf2);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:0 2px;font-size:clamp(10.5px,3vw,11.5px);font-weight:700;letter-spacing:-.015em;color:var(--mu);overflow:hidden}
#dr-app .tn i{width:14px;height:14px;border-radius:50%;background:var(--tc);transition:transform .2s}
#root #dr-app .tn.on{background:color-mix(in srgb,var(--tc) 16%,var(--sf));color:var(--tx);box-shadow:inset 0 0 0 1.5px var(--tc)}
#dr-app .tn.on i{transform:scale(1.25)}
#root #dr-app .sw{display:flex;align-items:center;gap:12px;width:100%;min-height:62px;margin-top:14px;padding:10px 12px 10px 14px;border-radius:18px;background:var(--sf2);text-align:left}
#dr-app .sw .ico{width:36px;height:36px;border-radius:12px;display:grid;place-items:center;background:var(--lu-soft);color:var(--lu);flex:none;transition:transform .3s}
#dr-app .sw .tx{flex:1;min-width:0}
#dr-app .sw b{display:block;font-size:15.5px;font-weight:750}
#dr-app .sw small{display:block;font-size:12.5px;color:var(--mu);font-weight:550;white-space:normal}
#dr-app .sw .tg{position:relative;width:51px;height:31px;border-radius:16px;background:var(--hair);flex:none;transition:background .2s}
#dr-app .sw .tg::after{content:"";position:absolute;left:2px;top:2px;width:27px;height:27px;border-radius:50%;background:#fff;box-shadow:0 2px 5px rgba(0,0,0,.2);transition:transform .22s cubic-bezier(.3,1.4,.5,1)}
#root #dr-app .sw.on{background:linear-gradient(120deg,var(--lu-soft),var(--ac-soft))}
#dr-app .sw.on .tg{background:var(--lu)}
#dr-app .sw.on .tg::after{transform:translateX(20px)}
#dr-app .sw.on .ico{transform:rotate(90deg) scale(1.1)}
#dr-app .tagbox{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-height:50px;padding:7px 8px;border-radius:16px;background:var(--sf2)}
#root #dr-app .tagbox input{flex:1 1 110px;min-width:100px;height:36px;min-height:0;border:0;outline:0;background:none;color:var(--tx);font:inherit;font-size:16px;padding:0 6px;-webkit-appearance:none;appearance:none}
#root #dr-app .tsel{display:flex;align-items:center;gap:4px;height:36px;padding:0 6px 0 12px;border-radius:18px;background:var(--ac);color:var(--ac-ink);font-size:14px;font-weight:700}
#dr-app .tsel .ic{width:14px;height:14px;opacity:.8}
#dr-app .sugs{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
#root #dr-app .sug{height:36px;padding:0 12px;border-radius:18px;background:var(--sf);box-shadow:inset 0 0 0 1.5px var(--hair);font-size:14px;font-weight:650;color:var(--mu)}
#dr-app .serr{min-height:18px;margin-top:10px;font-size:13px;color:var(--bad);text-align:center;font-weight:650}
#root #dr-app .sact{max-width:none!important;position:sticky;bottom:0;z-index:2;display:flex;gap:10px;margin:2px -18px 0;padding:8px 18px max(16px,env(safe-area-inset-bottom));background:var(--sf)}
#dr-app .sact::before{content:"";position:absolute;left:0;right:0;top:-18px;height:18px;background:linear-gradient(to top,var(--sf),transparent);pointer-events:none}
#root #dr-app .del{height:52px;padding:0 18px;border-radius:26px;color:var(--bad);background:color-mix(in srgb,var(--bad) 11%,transparent);font-weight:750;font-size:15px;display:flex;align-items:center;gap:6px}
#root #dr-app .edit{flex:1;height:52px;border-radius:26px;background:var(--sf2);color:var(--tx);font-weight:800;font-size:16px;display:flex;align-items:center;justify-content:center;gap:8px}
#root #dr-app .save{flex:1;height:52px;border-radius:26px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:16.5px;display:flex;align-items:center;justify-content:center;gap:8px}
/* reader */
#dr-app .rmeta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:2px;font-size:13px;font-weight:700;color:var(--mu)}
#dr-app .rd h2{margin:10px 0 0;font-size:25px;font-weight:850;letter-spacing:-.02em;line-height:1.15}
#dr-app .rd .body{margin-top:10px;font-size:17px;line-height:1.55;white-space:pre-wrap;overflow-wrap:break-word;user-select:text;-webkit-user-select:text}
#dr-app .rd .tgs span{height:30px;line-height:30px;padding:0 12px;font-size:13.5px}
#dr-app .rd .meta2{margin:14px 0 6px;font-size:12px;color:var(--mu);font-weight:600}
/* toast + fx */
#root #dr-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:50px;border-radius:22px;background:#062e35;color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.28);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #dr-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#dr-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:6px}
#root #dr-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#8ff0e8;font-weight:750}
#dr-app .toast.noact{padding-right:16px}
#dr-app .toast.noact button{display:none}
#root #dr-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#dr-app.compact .scroll{padding:10px 12px 12px;overflow:hidden}
#root #dr-app.compact :is(.banner,.nudge,.ctl,.feed,.card,.note,.sub,.nights,.rc){display:none}
#dr-app.compact h1{font-size:22px}
#dr-app.compact .eyebrow{font-size:11px}
#root #dr-app.compact .new{width:40px;height:40px}
#dr-app.compact .hd{padding:0}
#dr-app.compact .hero{margin-top:10px;padding:10px 10px 10px;border-radius:22px}
#dr-app.compact .hstats{margin-top:6px}
#dr-app.compact .hs{padding:7px 9px 6px}
#dr-app.compact .hs b{font-size:19px}
#dr-app.compact .empty{margin-top:10px;padding:14px}
#dr-app.compact .empty .art{display:none}
#dr-app.compact .empty p{font-size:13px}
@keyframes dr-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes dr-bar{from{transform:scaleX(0)}to{transform:none}}
@keyframes dr-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes dr-float{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}
@keyframes dr-pop{from{transform:scale(.2);opacity:0}to{transform:none;opacity:1}}
@media (prefers-reduced-motion:reduce){#dr-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="layer" role="dialog" aria-modal="true" aria-label="Dream"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()

  const scroller = app.querySelector('.scroll')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const grab = app.querySelector('.grab')
  const toastEl = app.querySelector('.toast')

  const sizeCheck = () => { app.classList.toggle('compact', app.clientHeight > 0 && app.clientHeight < 520) }
  sizeCheck()
  let lastW = app.clientWidth
  try {
    const ro = new ResizeObserver(() => {
      const was = app.classList.contains('compact'); sizeCheck()
      if (!loaded) return
      if (was !== app.classList.contains('compact') || Math.abs(app.clientWidth - lastW) > 2) { lastW = app.clientWidth; renderAll(false) }
    })
    ro.observe(app); cleanups.push(() => ro.disconnect())
  } catch {}

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:110px;height:12px;border-radius:6px"></div><div class="sk" style="width:170px;height:32px;border-radius:10px;margin-top:8px"></div><div class="sk" style="width:200px;height:12px;border-radius:6px;margin-top:9px"></div></div><div class="sk" style="width:48px;height:48px;border-radius:50%"></div></div>
<div class="sk" style="height:300px;margin-top:14px;border-radius:26px"></div>
<div class="sk" style="height:48px;margin-top:26px;border-radius:16px"></div>
${'<div class="sk" style="height:128px;margin-top:12px;border-radius:22px"></div>'.repeat(3)}`

  // ───────────────────────── one rAF loop (tweens + sparkle burst) ─────────────────────────
  const fx = new Set()
  let raf = 0
  function loop(now) {
    for (const t of [...fx]) {
      let keep = false
      try { keep = t.step(now) } catch { keep = false }
      if (!keep) { fx.delete(t); try { t.end?.() } catch {} }
    }
    raf = fx.size && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  const kick = () => { if (!raf && fx.size && !ctx.paused) raf = requestAnimationFrame(loop) }
  const stopFx = () => { cancelAnimationFrame(raf); raf = 0; for (const t of fx) { try { t.end?.() } catch {} } fx.clear() }
  cleanups.push(() => stopFx())

  function tweenNum(el, to) {
    if (!el) return
    if (reduced || to <= 1) { el.firstChild.nodeValue = String(to); return }
    let t0 = 0
    const set = (v) => { el.firstChild.nodeValue = String(Math.round(v)) }
    const tk = { step(now) { if (!t0) t0 = now; const p = Math.min(1, (now - t0) / 750); set(to * (1 - Math.pow(1 - p, 3))); return p < 1 }, end() { set(to) } }
    set(0); fx.add(tk); kick()
    // headless / backgrounded frames may never fire: land on the true value regardless
    setTimeout(() => { if (fx.has(tk)) { fx.delete(tk); set(to) } }, 1100)
  }
  let fxCanvas = null
  function sparkle(x, y, lucid, small) {
    if (reduced) return
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    const W = app.clientWidth, H = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    fxCanvas.width = W * dpr; fxCanvas.height = H * dpr
    const g = fxCanvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const pal = lucid ? ['#ff86c8', '#ffffff', '#8ff0e8', '#ffc2e4', PAL.lu] : ['#8ff0e8', '#ffffff', PAL.ac, '#c9fbf6']
    const ps = Array.from({ length: small ? 16 : lucid ? 54 : 34 }, () => {
      const a = Math.random() * Math.PI * 2, v = 1 + Math.random() * (small ? 2.6 : lucid ? 6.5 : 5)
      return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 1.5, r: 2.5 + Math.random() * 4.5, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.2, c: pal[(Math.random() * pal.length) | 0], life: 1 }
    })
    // a four-point twinkle, like the lucid mark
    const tw = (r) => { g.beginPath(); for (let i = 0; i < 8; i++) { const rr = i % 2 ? r * 0.28 : r, a = (i / 8) * Math.PI * 2; g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr) } g.closePath(); g.fill() }
    let last = 0
    fx.add({
      step(now) {
        const dt = last ? Math.min(2.5, (now - last) / 16.7) : 1; last = now
        g.clearRect(0, 0, W, H)
        let alive = 0
        for (const p of ps) {
          p.vy += 0.06 * dt; p.vx *= 0.975; p.vy *= 0.985; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt; p.life -= (small ? 0.025 : 0.013) * dt
          if (p.life <= 0 || p.y > H + 20) continue
          alive++
          g.save(); g.globalAlpha = Math.min(1, p.life * 1.5); g.fillStyle = p.c; g.translate(p.x, p.y); g.rotate(p.rot); tw(p.r); g.restore()
        }
        return alive > 0
      },
      end() { g.clearRect(0, 0, W, H) }
    })
    kick()
  }

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0, undoFn = null
  function toast(msg, undo) {
    toastEl.querySelector('span').textContent = msg
    undoFn = undo || null
    toastEl.classList.toggle('noact', !undo)
    toastEl.classList.add('on')
    clearTimeout(toastT)
    toastT = setTimeout(() => { toastEl.classList.remove('on'); undoFn = null }, undo ? 5000 : 2600)
  }
  toastEl.querySelector('button').addEventListener('click', () => { const f = undoFn; undoFn = null; toastEl.classList.remove('on'); if (f) f() })
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── data ─────────────────────────
  const dreams = new Map()
  let loaded = false
  let today = todayKey()
  const FILTERS = ['all', 'lucid', 't1', 't2', 't3', 't4', 't5']
  let filter = FILTERS.includes(ctx.state?.filter) ? ctx.state.filter : 'all'
  let tagF = typeof ctx.state?.tag === 'string' ? normTag(ctx.state.tag) : ''
  let query = ''
  let limit = 30

  function sanitize(v) {
    if (!v || typeof v !== 'object' || !validKey(v.d)) return null
    const id = String(v.id || '').slice(0, 64)
    if (!id) return null
    const title = String(v.title || '').trim().slice(0, 120)
    const text = String(v.text || '').slice(0, 8000)
    if (!title && !text.trim()) return null
    const tags = [...new Set((Array.isArray(v.tags) ? v.tags : []).map(normTag).filter(Boolean))].slice(0, 10)
    const tone = Math.max(0, Math.min(5, Math.round(Number(v.tone) || 0)))
    return { ...v, schemaVersion: v.schemaVersion ?? 1, id, d: v.d, title, text, tags, tone, lucid: !!v.lucid, at: Number(v.at) || 0, c: Number(v.c) || Number(v.at) || 0, ...(v.sample ? { sample: true } : {}) }
  }
  async function put(r) {
    try { await ctx.store.put('d:' + r.id, r) } catch { toast('Couldn’t save — check your connection') }
  }
  async function del(id) {
    try { await ctx.store.delete('d:' + id) } catch { toast('Couldn’t delete — try again') }
  }

  // Example dreams: a believable three weeks, marked as examples and removable in one tap.
  function examples() {
    const E = [
      [0, 'The library with no ceiling', 'I was in a library whose shelves kept going up into the clouds. The clock on the wall had no hands and that’s when it clicked: I’m dreaming. I jumped and just floated up past the shelves, reading spines that rearranged themselves every time I looked back. Woke up right as I reached the top.', ['library', 'flying', 'sky'], 3, true],
      [1, 'Late for an exam I never studied for', 'Back in high school, running down a hallway that kept getting longer. The exam was in a room I’d never seen, and the paper was blank except for my name spelled wrong.', ['school', 'late', 'exam'], 4, false],
      [3, 'Swimming with whales in the bay', 'Calm, green water and a pod of whales moving under me like slow clouds. I could hear them humming through my chest. No fear at all, just warm.', ['water', 'ocean', 'animals'], 2, false],
      [5, 'Grandma’s kitchen, but bigger', 'Her kitchen had a dozen extra rooms, all smelling like cinnamon. She was making pancakes and talking about a trip we never took. Everyone from the family was there.', ['family', 'house', 'childhood'], 1, false],
      [6, 'Teeth like chalk', 'Looking in a bathroom mirror and my teeth started crumbling when I smiled. I kept trying to put them back and nobody around me noticed.', ['teeth', 'mirror'], 4, false],
      [8, 'Train through a flooded city', 'A night train gliding over streets covered in still water. Street lamps glowing under the surface. The conductor was my old math teacher.', ['water', 'train', 'city'], 3, false],
      [10, 'Chased through an empty mall', 'Something I never saw was following me through a mall after closing time. Every escalator went down, never up. I hid in a store full of mannequins.', ['chase', 'dark', 'lost'], 5, false],
      [12, 'Breathing underwater', 'Sinking in a lake and realized I could breathe. Asked myself if it was a dream, pinched my nose and still breathed. Lucid for a long stretch: swam down to a glowing city.', ['water', 'flying', 'city'], 1, true],
      [14, 'The house with an extra door', 'My apartment had a door I’d never noticed. Behind it, a staircase to a garden on the roof with a fox sleeping in the grass.', ['house', 'door', 'animals'], 3, false],
      [17, 'Flying over the old neighborhood', 'Lifting off from my childhood street and gliding over rooftops at sunset. I could see my old school and the park. Pure joy.', ['flying', 'childhood', 'sky'], 1, false]
    ]
    const now = Date.now()
    return E.map(([ago, title, text, tags, tone, lucid], i) => ({ id: 'ex' + i, d: shiftKey(today, -ago), title, text, tags, tone, lucid, at: now - ago * 864e5, c: now - ago * 864e5, sample: true }))
  }
  function seedExamples() {
    for (const r of examples()) { if (!dreams.has(r.id)) { dreams.set(r.id, r); put(r) } }
  }

  async function load() {
    loaded = false
    try {
      const rows = await ctx.store.list()
      dreams.clear()
      let seeded = false
      for (const r of rows || []) {
        const k = String(r?.key || '')
        if (k === 'meta') { seeded = !!r.value?.seeded; continue }
        if (k.startsWith('d:')) { const d = sanitize(r.value); if (d) dreams.set(d.id, d) }
      }
      if (!seeded) {
        if (!dreams.size) seedExamples()
        ctx.store.put('meta', { seeded: true }).catch(() => {})
      }
      loaded = true
      renderAll(true)
    } catch (e) {
      scroller.innerHTML = `<div class="err" role="alert"><b>Couldn’t open your dream journal</b><p>${esc(e?.message || 'Storage is not reachable right now.')}</p><button data-act="retry">Retry</button></div>`
    }
  }

  // ───────────────────────── derived ─────────────────────────
  const sorted = () => [...dreams.values()].sort((a, b) => (a.d === b.d ? b.c - a.c : a.d < b.d ? 1 : -1))
  const hasSamples = () => [...dreams.values()].some((d) => d.sample)
  const nightsSet = () => { const s = new Map(); for (const d of dreams.values()) s.set(d.d, (s.get(d.d) || false) || d.lucid); return s }
  function streak() {
    const s = nightsSet()
    let k = s.has(today) ? today : shiftKey(today, -1), n = 0
    while (s.has(k) && n < 3650) { n++; k = shiftKey(k, -1) }
    return n
  }
  function tagCounts(list = [...dreams.values()]) {
    const m = new Map()
    for (const d of list) for (const t of d.tags) m.set(t, (m.get(t) || 0) + 1)
    return [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  }
  function stats() {
    const all = [...dreams.values()]
    const lucid = all.filter((d) => d.lucid).length
    const ym = today.slice(0, 7)
    const month = all.filter((d) => d.d.slice(0, 7) === ym)
    const s = nightsSet()
    const last30 = Array.from({ length: 30 }, (_, i) => shiftKey(today, i - 29))
    const recalled = last30.filter((k) => s.has(k)).length
    return { total: all.length, lucid, month: month.length, monthLucid: month.filter((d) => d.lucid).length, last30, s, recalled, streak: streak() }
  }

  // ───────────────────────── search ─────────────────────────
  const terms = () => query.toLowerCase().split(/\s+/).map((t) => t.trim()).filter(Boolean)
  function matches(d, ts) {
    if (filter === 'lucid' && !d.lucid) return false
    if (filter[0] === 't' && d.tone !== Number(filter.slice(1))) return false
    if (tagF && !d.tags.includes(tagF)) return false
    if (!ts.length) return true
    const hay = (d.title + '\n' + d.text).toLowerCase()
    return ts.every((t) => t[0] === '#' ? (t.length < 2 || d.tags.some((g) => g.startsWith(t.slice(1)))) : (hay.includes(t) || d.tags.some((g) => g.includes(t))))
  }
  // escape + wrap every occurrence of the plain search terms in <mark>
  function hl(str, ts) {
    const words = ts.filter((t) => t[0] !== '#' && t.length > 0)
    if (!words.length || !str) return esc(str)
    const low = str.toLowerCase(), ranges = []
    for (const w of words) { let i = low.indexOf(w); while (i >= 0 && ranges.length < 60) { ranges.push([i, i + w.length]); i = low.indexOf(w, i + w.length) } }
    if (!ranges.length) return esc(str)
    ranges.sort((a, b) => a[0] - b[0])
    const merged = [ranges[0]]
    for (const r of ranges.slice(1)) { const l = merged[merged.length - 1]; if (r[0] <= l[1]) l[1] = Math.max(l[1], r[1]); else merged.push(r) }
    let out = '', p = 0
    for (const [a, b] of merged) { out += esc(str.slice(p, a)) + '<mark>' + esc(str.slice(a, b)) + '</mark>'; p = b }
    return out + esc(str.slice(p))
  }
  function excerpt(text, ts) {
    const t = String(text || '').replace(/\s+/g, ' ').trim()
    const words = ts.filter((x) => x[0] !== '#')
    if (words.length) {
      const low = t.toLowerCase()
      const i = Math.min(...words.map((w) => { const j = low.indexOf(w); return j < 0 ? Infinity : j }))
      if (Number.isFinite(i) && i > 70) { const s = t.lastIndexOf(' ', i - 40); return '…' + t.slice(s > 0 ? s + 1 : i - 40) }
    }
    return t
  }

  // ───────────────────────── pieces ─────────────────────────
  // Recurring themes as a packed bubble cloud: the biggest bubble is your most dreamt tag.
  function packBubbles(items, W, H) {
    if (!items.length) return []
    const max = items[0][1]
    const wts = items.map(([, n]) => 0.55 + 0.45 * Math.sqrt(n / max))
    const s0 = Math.min(40, Math.sqrt((0.5 * W * H) / (Math.PI * wts.reduce((a, w) => a + w * w, 0))))
    // a bubble is never smaller than its word needs
    const minR = items.map(([tag]) => Math.ceil(Math.min(tag.length, 11) * 10.5 * 0.29 + 7))
    // Greedy, biggest first: each bubble takes the free grid point closest to the center.
    const place = (k) => {
      const out = []
      for (const [i, [tag, n]] of items.entries()) {
        const r = Math.max(15, minR[i], Math.round(s0 * k * wts[i]))
        let best = null, bd = Infinity
        for (let y = r + 3; y <= H - r - 3; y += 3) for (let x = r + 3; x <= W - r - 3; x += 3) {
          const dx = (x - W / 2) / W, dy = (y - H / 2) / H, dd = dx * dx + dy * dy * 1.6
          if (dd >= bd) continue
          if (out.every((o) => (o.x - x) ** 2 + (o.y - y) ** 2 >= (o.r + r + 5) ** 2)) { best = { x, y }; bd = dd }
        }
        if (!best) continue // a long word that won't fit yields to the next theme
        out.push({ tag, n, r, x: best.x, y: best.y })
      }
      return out
    }
    // shrink the whole cloud a little at a time until every theme fits
    let res = []
    for (let k = 1; k >= 0.62; k -= 0.06) { const o = place(k); if (o.length > res.length) res = o; if (o.length === items.length) break }
    return res
  }
  let packMemo = { k: '', v: [] }
  const lucidTags = () => { const s = new Set(); for (const d of dreams.values()) if (d.lucid) d.tags.forEach((t) => s.add(t)); return s }
  function cloudSvg(W, H, anim) {
    const items = tagCounts().slice(0, 11)
    const pk = W + 'x' + H + JSON.stringify(items)
    if (packMemo.k !== pk) packMemo = { k: pk, v: packBubbles(items, W, H) }
    const bubs = packMemo.v
    const lt = lucidTags()
    return `<svg class="cloud" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" style="width:100%;height:auto" role="group" aria-label="Recurring themes">
<defs><radialGradient id="drbg" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="#9ff5ec" stop-opacity=".95"/><stop offset="1" stop-color="#2bb6ae" stop-opacity=".85"/></radialGradient></defs>
${bubs.map((b, i) => {
  // the font shrinks to fit the word before the word is ever cut
  const fs = Math.max(10.5, Math.min(15, b.r * 0.4, (b.r * 1.8) / (Math.max(3, b.tag.length) * 0.56)))
  const maxCh = Math.max(3, Math.floor((b.r * 1.8) / (fs * 0.56)))
  const label = b.tag.length > maxCh ? b.tag.slice(0, maxCh - 1) + '…' : b.tag
  const first = i === 0, on = tagF === b.tag
  const showN = b.r >= 25 && b.n > 1
  return `<g class="bub${on ? ' on' : ''}" data-tag="${esc(b.tag)}" role="button" aria-label="${esc(b.tag)}, ${plural(b.n, 'dream')}" style="animation-delay:${(-i * 0.73).toFixed(2)}s;animation-duration:${(5 + (i % 4) * 0.8).toFixed(1)}s"><g class="${anim ? 'pop' : ''}" style="animation-delay:${anim ? i * 55 : 0}ms;transform-box:fill-box;transform-origin:center">
<circle class="b" cx="${b.x.toFixed(1)}" cy="${b.y.toFixed(1)}" r="${b.r}" fill="${first ? 'url(#drbg)' : 'rgba(255,255,255,.12)'}" stroke="${first ? 'rgba(255,255,255,.7)' : 'rgba(255,255,255,.26)'}" stroke-width="1.2"/>
${lt.has(b.tag) ? `<circle cx="${(b.x + b.r * 0.7).toFixed(1)}" cy="${(b.y - b.r * 0.7).toFixed(1)}" r="3.6" fill="#ff9fd2" stroke="#fff" stroke-width="1"/>` : ''}
<text x="${b.x.toFixed(1)}" y="${(b.y + (showN ? -2 : fs * 0.36)).toFixed(1)}" text-anchor="middle" font-size="${fs.toFixed(1)}" font-weight="750" fill="${first ? '#053a40' : '#fff'}">${esc(label)}</text>
${showN ? `<text x="${b.x.toFixed(1)}" y="${(b.y + fs * 0.95).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" fill="${first ? '#0a5a60' : 'rgba(255,255,255,.7)'}">×${b.n}</text>` : ''}
</g></g>`
}).join('')}
</svg>`
  }
  function heroHtml(st, anim) {
    const W = Math.round(Math.max(260, Math.min(560, (scroller.clientWidth || 358) - 32 - 28)))
    const H = app.classList.contains('compact') ? 118 : 168
    const hasTags = [...dreams.values()].some((d) => d.tags.length)
    const lp = st.total ? pct.format(st.lucid / st.total) : '—'
    return `<div class="hero"><div class="glow"></div><div class="glow2"></div>
<div class="top"><span class="lab">Recurring themes</span><span class="lab2">${tagF ? 'Tap again to clear' : 'Tap one to filter'}</span></div>
${hasTags ? cloudSvg(W, H, anim) : `<div class="ph">Tag your dreams and your recurring themes will float up here</div>`}
<div class="nights"><div class="row" aria-label="Last 30 nights">${st.last30.map((k) => `<i class="${st.s.has(k) ? (st.s.get(k) ? 'l' : 'y') : ''}${k === today ? ' t' : ''}" title="${esc(fmtMed.format(parseKey(k)))}"></i>`).join('')}</div>
<div class="cap"><span>Last 30 nights</span><span>${st.recalled} remembered</span></div></div>
<div class="hstats">
<div class="hs"><b data-tw="${st.total}">${st.total}</b><span>${ic(I.cloud)}${st.total === 1 ? 'Dream' : 'Dreams'}</span></div>
<div class="hs lu"><b data-tw="${st.lucid}">${st.lucid}${st.total ? `<small>${lp}</small>` : ''}</b><span>${ic(I.spark)}Lucid</span></div>
<div class="hs"><b data-tw="${st.streak}">${st.streak}</b><span>${ic(I.flame)}Streak</span></div>
</div></div>`
  }
  function ctlHtml() {
    const fs = [['all', 'All'], ['lucid', 'Lucid'], ...TONES.slice(1).map((t, i) => ['t' + (i + 1), t.n])]
    return `<div class="ctl"><div class="sbox">${ic(I.search)}<input type="search" inputmode="search" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Search dreams, or #tag" aria-label="Search dreams" value="${esc(query)}"><button class="clr" data-act="clear-q" aria-label="Clear search" style="${query ? '' : 'display:none'}">${ic(I.x)}</button></div>
<div class="fchips">${tagF ? `<button class="fc tg" data-act="clear-tag" aria-label="Remove tag filter">#${esc(tagF)}${ic(I.x)}</button>` : ''}${fs.map(([k, n]) => `<button class="fc${k === 'lucid' ? ' lu' : ''}${filter === k ? ' on' : ''}" data-f="${k}">${k === 'lucid' ? ic(I.spark) : k[0] === 't' ? `<i style="background:${toneColor(Number(k.slice(1)))}"></i>` : ''}${n}</button>`).join('')}</div></div>`
  }
  function cardHtml(d, ts, i, anim) {
    const tc = toneColor(d.tone), rel = relDay(d.d)
    const tagHits = new Set(ts.filter((t) => t[0] === '#').map((t) => t.slice(1)))
    const ex = excerpt(d.text, ts)
    return `<article class="dc${d.lucid ? ' lucid' : ''}${anim ? ' in' : ''}" data-open="${esc(d.id)}" style="--tc:${tc};${anim ? `animation-delay:${Math.min(i, 8) * 40}ms` : ''}" tabindex="0">
<div class="dt"><span class="dd">${esc(fmtMed.format(parseKey(d.d)))}${rel ? ` <span class="rel">· ${rel}</span>` : ''}</span>${d.lucid ? `<span class="badge lu">${ic(I.spark)}LUCID</span>` : ''}</div>
<h4>${hl(d.title || 'Untitled dream', ts)}</h4>
${ex ? `<p>${hl(ex, ts)}</p>` : ''}
${d.tags.length || d.tone || d.sample ? `<div class="tgs">${d.sample ? '<span class="ex">Example</span>' : ''}${d.tone ? `<span class="tone"><i></i>${esc(TONES[d.tone].n)}</span>` : ''}${d.tags.map((t) => `<span class="${t === tagF || [...tagHits].some((h) => h && t.startsWith(h)) || ts.some((w) => w[0] !== '#' && t.includes(w)) ? 'hit' : ''}">#${esc(t)}</span>`).join('')}</div>` : ''}
</article>`
  }
  function feedHtml(anim) {
    const ts = terms()
    const list = sorted().filter((d) => matches(d, ts))
    const active = ts.length || filter !== 'all' || tagF
    if (!list.length) {
      const what = ts.length ? `“${esc(query.trim())}”` : tagF ? `#${esc(tagF)}` : filter === 'lucid' ? 'lucid dreams' : TONES[Number(filter.slice(1))]?.n.toLowerCase() + ' dreams'
      return `<div class="none">${ic(I.search)}<b>No dreams match</b><p>Nothing for ${what} yet.</p><button class="pill" data-act="reset">Show all dreams</button></div>`
    }
    let out = active ? `<div class="rc">${plural(list.length, 'dream')} found</div>` : ''
    let month = '', i = 0
    const shown = list.slice(0, limit)
    const counts = new Map()
    for (const d of list) counts.set(d.d.slice(0, 7), (counts.get(d.d.slice(0, 7)) || 0) + 1)
    for (const d of shown) {
      const m = d.d.slice(0, 7)
      if (m !== month) {
        month = m
        const dt = parseKey(m + '-01')
        out += `<div class="mh"><h3>${esc(dt.getFullYear() === parseKey(today).getFullYear() ? fmtMonthOnly.format(dt) : fmtMonth.format(dt))}</h3><small>${plural(counts.get(m), 'dream')}</small></div>`
      }
      out += cardHtml(d, ts, i++, anim)
    }
    if (list.length > shown.length) out += `<button class="more" data-act="more">Show ${Math.min(30, list.length - shown.length)} more</button>`
    return out
  }
  function patternsHtml() {
    const all = [...dreams.values()]
    if (all.length < 3) return ''
    const tc = [0, 0, 0, 0, 0, 0]
    for (const d of all) tc[d.tone]++
    const rated = tc.slice(1).reduce((a, b) => a + b, 0)
    const top = tagCounts().slice(0, 3)
    const wd = [0, 0, 0, 0, 0, 0, 0]
    for (const k of nightsSet().keys()) wd[parseKey(k).getDay()]++
    const bestWd = wd.indexOf(Math.max(...wd))
    const lucid = all.filter((d) => d.lucid).sort((a, b) => (a.d < b.d ? 1 : -1))
    const words = all.reduce((a, d) => a + (d.text.trim() ? d.text.trim().split(/\s+/).length : 0), 0)
    const ins = []
    if (top.length) ins.push(['', ic(I.tag), `#${esc(top[0][0])} is your top theme`, `In ${plural(top[0][1], 'dream')}${top.length > 1 ? ` · then ${top.slice(1).map(([t]) => '#' + esc(t)).join(', ')}` : ''}`])
    if (lucid.length) ins.push(['l', ic(I.spark), `${plural(lucid.length, 'lucid dream')} · ${pct.format(lucid.length / all.length)}`, `Latest: ${esc(lucid[0].title || 'Untitled')} · ${esc(fmtMed.format(parseKey(lucid[0].d)))}`])
    else ins.push(['l', ic(I.spark), 'No lucid dream yet', 'Flag one when you knew you were dreaming'])
    // only name a weekday once there is enough data and a clear winner
    const nNights = wd.reduce((x, y) => x + y, 0)
    const wordsTx = `${words.toLocaleString(LOC)} ${words === 1 ? 'word' : 'words'} written so far`
    const wdName = (i) => fmtWdLong.format(new Date(2026, 0, 4 + i)) + 's'
    const tops = wd.map((v, i) => [v, i]).filter(([v]) => v === wd[bestWd]).map(([, i]) => i)
    if (nNights >= 5 && tops.length <= 2) ins.push(['', ic(I.moon), `You remember most on ${tops.map(wdName).join(' & ')}`, wordsTx])
    else ins.push(['', ic(I.moon), wordsTx, 'Your best weekday shows up soon'])
    return `<div class="card"><h3>Patterns</h3>
${rated ? `<div class="mixbar">${TONES.slice(1).map((t, i) => tc[i + 1] ? `<i style="flex:${tc[i + 1]};background:${t.c};animation-delay:${i * 60}ms"></i>` : '').join('')}</div>
<div class="legend">${TONES.slice(1).map((t, i) => tc[i + 1] ? `<span><i style="background:${t.c}"></i>${t.n} ${pct.format(tc[i + 1] / rated)}</span>` : '').join('')}</div>` : ''}
${ins.map(([c, i, b, s]) => `<div class="ins"><div class="ico ${c}">${i}</div><div class="tx"><b>${b}</b><small>${s}</small></div></div>`).join('')}
</div>`
  }

  // ───────────────────────── render ─────────────────────────
  function renderAll(anim) {
    today = todayKey()
    const keepTop = scroller.scrollTop
    const st = stats()
    const sub = st.total
      ? `<b>${st.month}</b> this month${st.monthLucid ? ` · <b class="l">${st.monthLucid}</b> lucid` : ''}`
      : 'Write it down before it fades'
    let html = `<div class="hd"><div class="t"><div class="eyebrow">${ic(I.moon)}${esc(fmtLong.format(new Date()))}</div><h1>Dreams</h1><div class="sub">${sub}</div></div><button class="new" data-act="new" aria-label="New dream">${ic(I.plus)}</button></div>`
    if (!dreams.size) {
      html += `<div class="empty"><div class="art"><svg viewBox="0 0 150 96" aria-hidden="true">
<g class="bub" style="animation-delay:-1s"><circle cx="52" cy="52" r="30" fill="rgba(143,240,232,.9)"/></g>
<g class="bub" style="animation-delay:-2.4s"><circle cx="100" cy="40" r="20" fill="rgba(255,255,255,.18)" stroke="rgba(255,255,255,.4)"/></g>
<g class="bub" style="animation-delay:-3.3s"><circle cx="112" cy="76" r="11" fill="rgba(255,159,210,.85)"/></g>
<g class="bub" style="animation-delay:-.4s"><circle cx="20" cy="22" r="7" fill="rgba(255,255,255,.3)"/></g>
<path d="M58 34a14 14 0 1 0 12 20 11 11 0 0 1-12-20z" fill="#05414a" opacity=".85"/></svg></div>
<h2>Catch your dreams before they fade</h2><p>Jot down what you remember right after waking. Tag the themes, flag the lucid ones, and find any dream again with search.</p>
<div class="acts"><button class="cta" data-act="new">Write last night’s dream</button><button class="cta alt" data-act="examples">Try an example</button></div></div>`
      html += `<div class="note">Your dreams stay in this widget’s private storage.</div>`
      scroller.innerHTML = html
      return
    }
    if (hasSamples()) html += `<div class="banner"><span>These are example dreams to show you around.</span><button class="ghost" data-act="clear-ex">Clear examples</button></div>`
    else if (!st.s.has(today) && new Date().getHours() < 14) html += `<div class="nudge"><div class="ico">${ic(I.cloud)}</div><div class="tx"><b>Remember anything from last night?</b><small>Even one image is worth keeping</small></div><button class="pill" data-act="new">Write</button></div>`
    html += heroHtml(st, anim)
    html += ctlHtml()
    html += `<div class="feed">${feedHtml(anim)}</div>`
    if (!terms().length && filter === 'all' && !tagF) html += patternsHtml()
    html += `<div class="note">${plural(st.total, 'dream')} · saved in this widget’s private storage</div>`
    scroller.innerHTML = html
    if (anim) scroller.querySelectorAll('.hs b[data-tw]').forEach((b) => tweenNum(b, Number(b.dataset.tw)))
    if (!anim) scroller.scrollTop = keepTop
    bindSearch()
  }
  function renderFeed(anim = false) {
    const f = scroller.querySelector('.feed'); if (!f) return
    f.innerHTML = feedHtml(anim)
    const pc = scroller.querySelector('.card'); const active = terms().length || filter !== 'all' || tagF
    if (pc && active) pc.remove()
    else if (!pc && !active) { const h = patternsHtml(); if (h) f.insertAdjacentHTML('afterend', h) }
  }
  function renderCtl() {
    const c = scroller.querySelector('.ctl'); if (!c) return
    const focused = document.activeElement === c.querySelector('input')
    const sl = c.querySelector('.fchips')?.scrollLeft || 0
    c.outerHTML = ctlHtml()
    const n = scroller.querySelector('.ctl'); const fc = n.querySelector('.fchips'); if (fc) fc.scrollLeft = sl
    bindSearch()
    if (focused) n.querySelector('input')?.focus()
  }
  function refreshHeroSel() {
    scroller.querySelectorAll('.cloud .bub').forEach((g) => g.classList.toggle('on', g.dataset.tag === tagF))
    const l2 = scroller.querySelector('.hero .lab2'); if (l2) l2.textContent = tagF ? 'Tap again to clear' : 'Tap one to filter'
  }
  function scrollToFeed() {
    const c = scroller.querySelector('.ctl'); if (!c) return
    const top = c.offsetTop - 2
    if (scroller.scrollTop < top - 4) { try { scroller.scrollTo({ top, behavior: reduced ? 'auto' : 'smooth' }) } catch { scroller.scrollTop = top } }
  }
  let qT = 0
  function bindSearch() {
    const inp = scroller.querySelector('.ctl input'); if (!inp) return
    inp.addEventListener('input', () => {
      query = inp.value.slice(0, 80)
      const clr = scroller.querySelector('.ctl .clr'); if (clr) clr.style.display = query ? '' : 'none'
      clearTimeout(qT); qT = setTimeout(() => { limit = 30; renderFeed(false) }, 120)
    })
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur() })
  }
  cleanups.push(() => clearTimeout(qT))
  // a light shadow under the search bar once it sticks
  scroller.addEventListener('scroll', () => {
    const c = scroller.querySelector('.ctl'); if (!c) return
    c.classList.toggle('stuck', scroller.scrollTop > c.offsetTop - 14)
  }, { passive: true })

  // ───────────────────────── page actions ─────────────────────────
  function setFilter(f) { filter = f; limit = 30; ctx.setState?.({ filter }); renderCtl(); renderFeed(true) }
  function setTag(t) { tagF = t; limit = 30; ctx.setState?.({ tag: t }); refreshHeroSel(); renderCtl(); renderFeed(true) }
  scroller.addEventListener('click', (e) => {
    const bub = e.target.closest('.bub[data-tag]')
    if (bub) { const t = bub.dataset.tag; setTag(tagF === t ? '' : t); if (tagF) scrollToFeed(); return }
    const card = e.target.closest('[data-open]')
    if (card) { openReader(card.dataset.open); return }
    const b = e.target.closest('button'); if (!b) return
    if (b.dataset.f) { setFilter(filter === b.dataset.f && b.dataset.f !== 'all' ? 'all' : b.dataset.f); return }
    const a = b.dataset.act
    if (a === 'new') openCompose(null, b)
    else if (a === 'retry') { scroller.innerHTML = '<div class="sk" style="height:300px;margin-top:14px;border-radius:26px"></div>'; load() }
    else if (a === 'examples') { seedExamples(); renderAll(true) }
    else if (a === 'clear-ex') {
      const ex = [...dreams.values()].filter((d) => d.sample)
      ex.forEach((d) => { dreams.delete(d.id); del(d.id) })
      tagF = ''; filter = 'all'; query = ''; ctx.setState?.({ tag: '', filter: 'all' })
      renderAll(true)
      toast(`Cleared ${plural(ex.length, 'example')}`, () => { ex.forEach((d) => { dreams.set(d.id, d); put(d) }); renderAll(true) })
    } else if (a === 'clear-q') { query = ''; renderCtl(); renderFeed(false); scroller.querySelector('.ctl input')?.focus() }
    else if (a === 'clear-tag') setTag('')
    else if (a === 'reset') { query = ''; filter = 'all'; tagF = ''; ctx.setState?.({ filter, tag: '' }); refreshHeroSel(); renderCtl(); renderFeed(true) }
    else if (a === 'more') { limit += 30; renderFeed(false) }
  })
  scroller.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-open]')) { e.preventDefault(); openReader(e.target.dataset.open) } })

  // ───────────────────────── sheet ─────────────────────────
  let mode = null // 'read' | 'edit'
  let draft = null, editing = null, readId = null
  let closeT = 0
  function showSheet() {
    clearTimeout(closeT)
    clearTimeout(toastT); toastEl.classList.remove('on'); undoFn = null
    layer.classList.add('show')
    panel.style.transform = ''
    void layer.offsetHeight
    layer.classList.add('open')
  }
  function closeSheet() {
    if (!mode) return
    const wasEdit = mode === 'edit' && !editing
    if (wasEdit) saveDraftState(true)
    mode = null; draft = null; editing = null; readId = null
    layer.classList.remove('open')
    panel.style.transform = ''
    document.activeElement?.blur?.()
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = '' }, reduced ? 0 : 340)
  }
  cleanups.push(() => clearTimeout(closeT))

  function openReader(id) {
    const d = dreams.get(id); if (!d) return
    mode = 'read'; readId = id
    const rel = relDay(d.d)
    const tc = toneColor(d.tone)
    sbody.innerHTML = `<div class="rd" style="--tc:${tc}">
<div class="shd"><b>${esc(fmtLong.format(parseKey(d.d)))}</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
<div class="rmeta">${rel ? `<span>${rel}</span>` : ''}${d.lucid ? `<span class="badge lu">${ic(I.spark)}LUCID</span>` : ''}${d.tone ? `<span class="badge tb">${esc(TONES[d.tone].n)}</span>` : ''}${d.sample ? '<span class="badge ex">EXAMPLE</span>' : ''}</div>
<h2>${esc(d.title || 'Untitled dream')}</h2>
${d.text.trim() ? `<div class="body">${esc(d.text.trim())}</div>` : ''}
${d.tags.length ? `<div class="tgs" style="margin-top:14px">${d.tags.map((t) => `<span>#${esc(t)}</span>`).join('')}</div>` : ''}
<div class="meta2">${d.text.trim() ? plural(d.text.trim().split(/\s+/).length, 'word') + ' · ' : ''}${d.at ? 'Edited ' + esc(fmtMed.format(new Date(d.at))) : ''}</div>
<div class="sact"><button class="del" data-s="delete">${ic(I.trash)}Delete</button><button class="edit" data-s="edit">${ic(I.edit)}Edit</button></div></div>`
    sbody.scrollTop = 0
    layer.setAttribute('aria-label', d.title || 'Dream')
    showSheet()
  }

  const blankDraft = () => ({ d: today, title: '', text: '', tags: [], tone: 0, lucid: false })
  function openCompose(d, from) {
    mode = 'edit'
    if (d) { editing = d.id; draft = { d: d.d, title: d.title, text: d.text, tags: [...d.tags], tone: d.tone, lucid: d.lucid } }
    else {
      editing = null
      const s = ctx.state?.draft
      draft = s && typeof s === 'object' ? { d: validKey(s.d) && dayDiff(today, s.d) >= 0 && dayDiff(today, s.d) < 14 ? s.d : today, title: String(s.title ?? '').slice(0, 120), text: String(s.text ?? '').slice(0, 8000), tags: Array.isArray(s.tags) ? [...new Set(s.tags.map(normTag).filter(Boolean))].slice(0, 10) : [], tone: Math.max(0, Math.min(5, Math.round(Number(s.tone) || 0))), lucid: !!s.lucid } : blankDraft()
    }
    paintCompose()
    layer.setAttribute('aria-label', editing ? 'Edit dream' : 'New dream')
    showSheet()
  }
  function suggestions() {
    const have = new Set(draft.tags)
    const out = []
    for (const [t] of tagCounts()) { if (!have.has(t)) out.push(t); if (out.length >= 8) break }
    for (const t of DEFAULT_TAGS) { if (out.length >= 10) break; if (!have.has(t) && !out.includes(t)) out.push(t) }
    return out
  }
  function paintTags() {
    const box = sbody.querySelector('.tagbox'); if (!box) return
    const inp = box.querySelector('input')
    box.querySelectorAll('.tsel').forEach((x) => x.remove())
    inp.insertAdjacentHTML('beforebegin', draft.tags.map((t) => `<button class="tsel" data-rmtag="${esc(t)}" aria-label="Remove ${esc(t)}">#${esc(t)}${ic(I.x)}</button>`).join(''))
    const sg = sbody.querySelector('.sugs')
    if (sg) sg.innerHTML = draft.tags.length >= 10 ? '' : suggestions().map((t) => `<button class="sug" data-addtag="${esc(t)}">+ ${esc(t)}</button>`).join('')
  }
  function paintCompose() {
    const chips = Array.from({ length: 14 }, (_, i) => shiftKey(today, -i))
    const has = nightsSet()
    sbody.innerHTML = `
<div class="shd"><b>${editing ? 'Edit dream' : 'New dream'}</b><button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>
<span class="lbl" style="margin-top:6px">Which night</span>
<div class="chips">${chips.map((k, i) => `<button class="chip${k === draft.d ? ' on' : ''}${has.has(k) ? ' has' : ''}" data-day="${k}" aria-label="Night before ${esc(fmtLong.format(parseKey(k)))}"><small>${i === 0 ? 'Last night' : esc(fmtWd.format(parseKey(k)))}</small><b>${parseKey(k).getDate()}</b></button>`).join('')}</div>
<input class="tin" type="text" maxlength="120" enterkeyhint="next" autocomplete="off" placeholder="Give it a title (optional)" aria-label="Title" value="${esc(draft.title)}">
<textarea class="txa" maxlength="8000" placeholder="What happened? Start anywhere: a place, a face, a feeling…" aria-label="What happened">${esc(draft.text)}</textarea>
<div class="cnt"></div>
<span class="lbl">How did it feel?</span>
<div class="tones">${TONES.slice(1).map((t, i) => `<button class="tn${draft.tone === i + 1 ? ' on' : ''}" data-tone="${i + 1}" style="--tc:${t.c}"><i></i>${t.n}</button>`).join('')}</div>
<button class="sw${draft.lucid ? ' on' : ''}" data-s="lucid" role="switch" aria-checked="${draft.lucid}"><span class="ico">${ic(I.spark)}</span><span class="tx"><b>Lucid dream</b><small>I knew I was dreaming</small></span><span class="tg"></span></button>
<span class="lbl">Tags</span>
<div class="tagbox"><input type="text" enterkeyhint="done" autocomplete="off" autocorrect="off" autocapitalize="none" maxlength="24" placeholder="${draft.tags.length ? 'Add another' : 'Add a tag'}" aria-label="Add a tag"></div>
<div class="sugs"></div>
<div class="serr"></div>
<div class="sact">${editing ? `<button class="del" data-s="delete">${ic(I.trash)}Delete</button>` : ''}<button class="save" data-s="save">${editing ? 'Save changes' : 'Save dream'}</button></div>`
    sbody.scrollTop = 0
    const onChip = sbody.querySelector('.chip.on'); if (onChip) onChip.parentElement.scrollLeft = Math.max(0, onChip.offsetLeft - 18)
    paintTags()
    const ta = sbody.querySelector('.txa'), ti = sbody.querySelector('.tin'), tagIn = sbody.querySelector('.tagbox input')
    const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(340, Math.max(150, ta.scrollHeight + 3)) + 'px' }
    const count = () => { const n = ta.value.trim() ? ta.value.trim().split(/\s+/).length : 0; sbody.querySelector('.cnt').textContent = n ? plural(n, 'word') : '' }
    grow(); count()
    ta.addEventListener('input', () => { draft.text = ta.value; grow(); count(); sbody.querySelector('.serr').textContent = ''; saveDraftState() })
    ti.addEventListener('input', () => { draft.title = ti.value; sbody.querySelector('.serr').textContent = ''; saveDraftState() })
    ti.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ta.focus() } })
    const addTag = (raw) => {
      const parts = String(raw).split(',').map(normTag).filter(Boolean)
      let added = false
      for (const t of parts) if (!draft.tags.includes(t) && draft.tags.length < 10) { draft.tags.push(t); added = true }
      if (added) { paintTags(); saveDraftState() }
      return added
    }
    tagIn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); if (tagIn.value.trim()) { addTag(tagIn.value); tagIn.value = '' } else tagIn.blur() }
      else if (e.key === 'Backspace' && !tagIn.value && draft.tags.length) { draft.tags.pop(); paintTags(); saveDraftState() }
    })
    tagIn.addEventListener('input', () => { if (tagIn.value.includes(',')) { addTag(tagIn.value); tagIn.value = '' } })
    tagIn.addEventListener('blur', () => { if (tagIn.value.trim()) { addTag(tagIn.value); tagIn.value = '' } })
  }
  let dsT = 0
  function saveDraftState(now) {
    if (editing || !draft) return
    clearTimeout(dsT)
    const write = (dr) => { const empty = !dr || (!dr.title.trim() && !dr.text.trim() && !dr.tags.length); ctx.setState?.({ draft: empty ? null : { ...dr } }) }
    // Persist every authored input before an unmount can cancel its timer.
    write({ ...draft, schemaVersion: draft.schemaVersion ?? 1, tags: [...draft.tags] })
  }
  cleanups.push(() => clearTimeout(dsT))

  sbody.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || !mode) return
    const s = b.dataset.s
    if (s === 'close') { closeSheet(); return }
    if (mode === 'read') {
      const d = dreams.get(readId); if (!d) { closeSheet(); return }
      if (s === 'edit') { mode = null; openCompose(d); return }
      if (s === 'delete') { removeDream(d); return }
      return
    }
    if (b.dataset.day) {
      draft.d = b.dataset.day
      const keep = sbody.querySelector('.chips')?.scrollLeft || 0
      sbody.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.day === draft.d))
      const c = sbody.querySelector('.chips'); if (c) c.scrollLeft = keep
      saveDraftState(); return
    }
    if (b.dataset.tone) { const t = Number(b.dataset.tone); draft.tone = draft.tone === t ? 0 : t; sbody.querySelectorAll('.tn').forEach((x) => x.classList.toggle('on', Number(x.dataset.tone) === draft.tone)); saveDraftState(); return }
    if (b.dataset.addtag) { const t = normTag(b.dataset.addtag); if (t && !draft.tags.includes(t) && draft.tags.length < 10) { draft.tags.push(t); paintTags(); saveDraftState() } return }
    if (b.dataset.rmtag) { draft.tags = draft.tags.filter((t) => t !== b.dataset.rmtag); paintTags(); saveDraftState(); return }
    if (s === 'lucid') {
      draft.lucid = !draft.lucid
      b.classList.toggle('on', draft.lucid); b.setAttribute('aria-checked', String(draft.lucid))
      if (draft.lucid) { const r = b.querySelector('.ico').getBoundingClientRect(), ar = app.getBoundingClientRect(); sparkleSmall(r.left - ar.left + r.width / 2, r.top - ar.top + r.height / 2) }
      saveDraftState(); return
    }
    if (s === 'delete' && editing) { const d = dreams.get(editing); if (d) removeDream(d); return }
    if (s === 'save') saveDream()
  })
  function sparkleSmall(x, y) { sparkle(x, y, true, true) }
  function removeDream(d) {
    dreams.delete(d.id); del(d.id); closeSheet(); renderAll(false)
    toast(`Deleted “${(d.title || 'Untitled dream').slice(0, 28)}”`, () => { dreams.set(d.id, d); put(d); renderAll(false) })
  }
  function saveDream() {
    const tagIn = sbody.querySelector('.tagbox input')
    if (tagIn && tagIn.value.trim()) { for (const t of tagIn.value.split(',').map(normTag).filter(Boolean)) if (!draft.tags.includes(t) && draft.tags.length < 10) draft.tags.push(t); tagIn.value = '' }
    const text = draft.text.replace(/\s+$/, '')
    let title = draft.title.trim()
    if (!title && !text.trim()) { sbody.querySelector('.serr').textContent = 'Write a few words first. Even one image counts.'; sbody.querySelector('.txa')?.focus(); return }
    if (!title) { const first = text.trim().split(/(?<=[.!?])\s|\n/)[0].trim(); title = first.length > 52 ? first.slice(0, 50).replace(/\s+\S*$/, '') + '…' : first }
    const prev = editing ? dreams.get(editing) : null
    const now = Date.now()
    const r = sanitize({ id: prev ? prev.id : uid(), d: draft.d, title, text, tags: draft.tags, tone: draft.tone, lucid: draft.lucid, at: now, c: prev ? prev.c : now })
    if (!r) return
    const wasEditing = !!editing
    const beforeStreak = streak()
    dreams.set(r.id, r); put(r)
    if (!wasEditing) ctx.setState?.({ draft: null })
    mode = null; draft = null; editing = null
    layer.classList.remove('open'); document.activeElement?.blur?.()
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = '' }, reduced ? 0 : 340)
    if (!wasEditing) { query = ''; filter = 'all'; tagF = ''; ctx.setState?.({ filter, tag: '' }) }
    renderAll(!wasEditing)
    const st = streak()
    toast(wasEditing ? 'Changes saved' : r.lucid ? 'Lucid dream saved' : st >= 2 && st > beforeStreak ? `Saved · ${st}-night streak` : 'Dream saved')
    if (!wasEditing) {
      const ar = app.getBoundingClientRect()
      const card = scroller.querySelector(`[data-open="${CSS.escape(r.id)}"]`)
      const hero = scroller.querySelector('.hero')
      const tgt = hero || card
      const rr = tgt ? tgt.getBoundingClientRect() : null
      setTimeout(() => sparkle(rr ? rr.left - ar.left + rr.width / 2 : ar.width / 2, rr ? rr.top - ar.top + Math.min(rr.height / 2, 110) : 160, r.lucid), 260)
    }
  }
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  // swipe down to dismiss — from the grab bar or the sheet header
  {
    let y0 = 0, dy = 0, dragging = false, t0 = 0
    const start = (e) => {
      if (!e.target.closest('.grab,.shd')) return
      y0 = e.touches[0].clientY; dy = 0; dragging = true; t0 = Date.now()
    }
    const move = (e) => {
      if (!dragging) return
      dy = e.touches[0].clientY - y0
      if (dy <= 0) { panel.style.transform = ''; panel.classList.remove('drag'); return }
      panel.classList.add('drag')
      panel.style.transform = `translateY(${dy}px)`
      if (e.cancelable) e.preventDefault()
    }
    const end = () => {
      if (!dragging) return
      dragging = false
      panel.classList.remove('drag')
      const v = dy / Math.max(1, Date.now() - t0)
      if (dy > 110 || (dy > 40 && v > 0.6)) closeSheet()
      else panel.style.transform = ''
    }
    panel.addEventListener('touchstart', start, { passive: true })
    panel.addEventListener('touchmove', move, { passive: false })
    panel.addEventListener('touchend', end)
    panel.addEventListener('touchcancel', end)
    grab.addEventListener('click', closeSheet)
  }

  // ───────────────────────── day rollover, pause, theme ─────────────────────────
  let tick = 0, lastDay = ''
  function startTick() {
    clearInterval(tick)
    lastDay = todayKey()
    tick = setInterval(() => { if (ctx.paused) return; const k = todayKey(); if (k !== lastDay) { lastDay = k; if (!mode && loaded) renderAll(false) } }, 60000)
  }
  startTick()
  cleanups.push(() => clearInterval(tick))
  const offPause = ctx.onPause?.(() => { clearInterval(tick); tick = 0; cancelAnimationFrame(raf); raf = 0; app.classList.add('paused'); saveDraftState(true) })
  const offResume = ctx.onResume?.(() => { app.classList.remove('paused'); const changed = todayKey() !== lastDay; startTick(); if (loaded && changed && !mode) renderAll(false); kick() })
  const offTheme = ctx.onThemeChange?.(() => { applyVars(); if (loaded && !mode) renderAll(false) })
  cleanups.push(() => { try { offPause?.() } catch {} try { offResume?.() } catch {} try { offTheme?.() } catch {} })
  if (ctx.paused) app.classList.add('paused')

  // ───────────────────────── go ─────────────────────────
  await load()
}
