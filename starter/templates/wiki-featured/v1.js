// nexow:mobile-ready
// Wikipedia Today — the day's English Wikipedia front page as a daily paper: the featured
// article (drop cap, full summary in a reader sheet), the picture of the day (full-screen
// viewer with credit and licence), In the news, yesterday's most-read articles with a 5-day
// views sparkline and "surging" badges, On this day, and a Did-you-know card you can shuffle.
// Step back through the last 30 days' editions. Data: the keyless Wikimedia feed API
// (https://en.wikipedia.org/api/rest_v1/feed/featured/YYYY/MM/DD) read through ctx.data.http;
// images go through ctx.image.
// Storage: ctx.store `save:<title>` → { t, d, x, th, u, at } — articles the reader bookmarked.
// ctx.state: { mrAll } UI pref and `snap`, a slim copy of the last good edition used as an
// offline fallback (~18 KB).

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'wt'
  root.innerHTML = ''

  // ── Constants & helpers ───────────────────────────────────────────────────
  const LOC = 'en-US'
  const API = 'https://en.wikipedia.org/api/rest_v1/feed/featured/'
  const MAX_BACK = 30
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const COMPACT = new Intl.NumberFormat(LOC, { notation: 'compact', maximumFractionDigits: 1 })
  const NUM = new Intl.NumberFormat(LOC)
  const LONG = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric' })
  const KICK = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  const SHORT = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const DOW = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const pad = (n) => String(n).padStart(2, '0')
  const dayAt = (off) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + off); return d }
  const ymd = (d) => `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`
  const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60e3); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : SHORT.format(new Date(ms)) }
  const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '…' : s }
  const svg = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const I = {
    left: '<path d="M15 6l-6 6 6 6"/>',
    right: '<path d="M9 6l6 6-6 6"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
    mark: '<path d="M6.5 3.5h11v17l-5.5-4-5.5 4z"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    ext: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    up: '<path d="M7 17L17 7M9 7h8v8"/>',
    shuffle: '<path d="M4 7h3.5c4.5 0 4.5 10 9 10H20M4 17h3.5c1.6 0 2.6-1.3 3.4-3M20 7h-3.5c-1.6 0-2.6 1.3-3.4 3M17 4l3 3-3 3M17 14l3 3-3 3"/>',
    cloud: '<path d="M7 18h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.2 4.4 4.4 0 0 0 7 18z"/><path d="M4 4l16 16"/>'
  }
  // Wikimedia serves fixed thumbnail steps (330, 500, 960, 1280…): ask for `px` (one of
  // those) when the original is at least that big, so a 330px feed thumb isn't blown up
  // into a blurry 390px-wide hero. Never above the original.
  const thumbAt = (th, px) => {
    if (!th || !th.s || !th.w || th.w === px) return th?.s || ''
    if (th.w < px && !(th.o >= px)) return th.s
    return th.s.replace(/\/(\d+)px-([^/?]+)(\?|$)/, (m, w, rest, q) => `/${px}px-${rest}${q}`)
  }
  const img = (u) => { try { return u ? ctx.image(u) : '' } catch { return '' } }

  // ── State ─────────────────────────────────────────────────────────────────
  const st = ctx.state || {}
  let mrAll = !!st.mrAll
  let off = 0 // 0 = today, -1 = yesterday …
  let ed = null // the edition on screen (parsed)
  let edOff = null
  let stale = false
  let loading = false
  let errMsg = ''
  let fetchedAt = 0
  let alive = true
  let dykI = 0
  const cache = new Map() // ymd → { ed, at }
  const saved = new Map() // key → record
  let snap = st.snap && st.snap.ed ? st.snap : null

  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn() }, ms); timers.add(t); return t }
  let poll = 0
  const startPoll = () => { if (!poll && !ctx.paused) poll = setInterval(() => { if (off === 0 && Date.now() - fetchedAt > 20 * 60e3) load(true) }, 5 * 60e3) }
  const stopPoll = () => { if (poll) clearInterval(poll); poll = 0 }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.wt{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important;touch-action:auto}
#root.wt>#wt-app{overflow:hidden!important;min-height:0}
#root.wt *{max-width:none!important;overflow-wrap:normal}
#root.wt svg{max-height:none!important}
#root.wt button{min-width:0;min-height:0;overflow-wrap:normal;font-size:inherit;font-family:inherit}
#root.wt a{color:inherit;text-decoration:none}
#root.wt a.btn{color:var(--page)}
#wt-app{--acc:#2c4bd1;--accTx:#2441c0;--warm:#c2410c;--serif:"New York",ui-serif,"Iowan Old Style","Charter","Source Serif Pro",Georgia,"Times New Roman",serif;
  position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;
  color:var(--tx);background:var(--page);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#wt-app.light{--page:color-mix(in srgb,var(--tbg) 90%,#efe6d3);--card:color-mix(in srgb,var(--tbg) 97%,#f7f1e3);--line:transparent;--hair:color-mix(in srgb,var(--tx) 11%,transparent);--shadow:0 1px 2px rgba(60,40,10,.05),0 12px 28px -14px rgba(60,40,10,.22);--soft:color-mix(in srgb,var(--tx) 5%,transparent);--mut:color-mix(in srgb,var(--tx) 56%,transparent);--ink:color-mix(in srgb,var(--tx) 88%,#2a1c06)}
#wt-app.dark{--page:color-mix(in srgb,var(--tbg) 96%,#3a2f1c);--card:color-mix(in srgb,var(--tbg) 90%,#a59a86);--line:color-mix(in srgb,#fff 9%,transparent);--hair:color-mix(in srgb,#fff 10%,transparent);--shadow:none;--acc:#8ea2ff;--accTx:#a9b8ff;--warm:#fb923c;--soft:color-mix(in srgb,#fff 6%,transparent);--mut:color-mix(in srgb,var(--tx) 58%,transparent);--ink:var(--tx)}
#wt-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;-webkit-tap-highlight-color:transparent}
#wt-app .pr{transition:transform .14s ease}
#wt-app .pr:active{transform:scale(.97)}
/* masthead */
#wt-app .mast{flex:0 0 auto;padding:12px 8px 0 16px}
#wt-app .mrow{display:flex;align-items:center;gap:4px}
#wt-app .mtitle{flex:1 1 auto;min-width:0}
#wt-app .kick{font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wt-app .mtitle h1{margin:2px 0 0;font-family:var(--serif);font-size:29px;line-height:1.05;font-weight:700;letter-spacing:-.015em;white-space:nowrap;color:var(--ink)}
#wt-app .mtitle h1 i{font-style:italic;font-weight:500;color:var(--accTx)}
#wt-app .ib{position:relative;width:44px;height:44px;flex:0 0 44px;border-radius:50%;display:grid;place-items:center;color:var(--mut)}
#wt-app .ib:active{background:var(--soft)}
#wt-app .ib.spin svg{animation:wtspin .9s linear infinite}
#wt-app .ib .bdg{position:absolute;top:6px;right:5px;min-width:17px;height:17px;padding:0 4px;border-radius:9px;background:var(--acc);color:#fff;font-size:10.5px;font-weight:800;line-height:17px;text-align:center;box-shadow:0 0 0 2px var(--page)}
#wt-app .ib .bdg.pop{animation:wtpop .4s cubic-bezier(.3,1.6,.5,1)}
@keyframes wtspin{to{transform:rotate(360deg)}}
@keyframes wtpop{40%{transform:scale(1.45)}}
#wt-app .rule{height:4px;margin:10px 8px 0 0;border-top:2px solid var(--ink);border-bottom:1px solid var(--ink);opacity:.85}
/* day strip */
#wt-app .days{display:flex;align-items:stretch;gap:2px;padding:8px 8px 8px 0}
#wt-app .days .ib{width:36px;flex-basis:36px;height:52px;border-radius:14px}
#wt-app .days .ib[disabled]{opacity:.25;pointer-events:none}
#wt-app .dl{flex:1 1 auto;min-width:0;display:flex;gap:4px;justify-content:space-between}
#wt-app .dc{flex:1 1 0;min-width:0;height:52px;border-radius:14px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;color:var(--mut);transition:background .2s,color .2s}
#wt-app .dc small{font-size:10.5px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
#wt-app .dc b{font-family:var(--serif);font-size:19px;font-weight:600;line-height:1;color:var(--tx)}
#wt-app .dc.on{background:var(--ink);color:color-mix(in srgb,var(--page) 75%,transparent)}
#wt-app .dc.on b{color:var(--page)}
#wt-app .dc.td:not(.on) small,#wt-app .dc.td:not(.on) b{color:var(--accTx)}
#wt-app .dc.td::after{content:"";width:4px;height:4px;border-radius:2px;background:currentColor;margin-top:1px}
#wt-app .dc.td:not(.on)::after{background:var(--acc)}
/* scroll + section nav */
#wt-app .scroll{position:relative;flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:0 16px max(24px,env(safe-area-inset-bottom));scroll-behavior:auto}
#wt-app .nav{position:sticky;top:0;z-index:3;margin:0 -16px;padding:6px 16px 8px;display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;background:linear-gradient(var(--page) 78%,transparent)}
#wt-app .nav::-webkit-scrollbar{display:none}
#wt-app .nav button{flex:0 0 auto;height:34px;padding:0 13px;border-radius:17px;font-size:13.5px;font-weight:650;white-space:nowrap;color:var(--mut);box-shadow:inset 0 0 0 1px var(--hair);transition:background .2s,color .2s,box-shadow .2s}
#wt-app .nav button.on{background:var(--acc);color:#fff;box-shadow:none}
#wt-app.dark .nav button.on{color:#0d1230}
/* banner */
#wt-app .ban{display:flex;align-items:center;gap:10px;margin:2px 0 12px;padding:10px 10px 10px 14px;border-radius:16px;background:color-mix(in srgb,var(--warm) 12%,transparent);color:var(--tx);font-size:13.5px;line-height:1.35}
#wt-app .ban svg{flex:0 0 auto;color:var(--warm)}
#wt-app .ban span{flex:1 1 auto;min-width:0}
#wt-app .ban button{flex:0 0 auto;height:36px;padding:0 14px;border-radius:18px;background:var(--warm);color:#fff;font-weight:700;font-size:13.5px}
/* sections */
#wt-app .sec{margin:4px 0 22px;scroll-margin-top:50px}
#wt-app .sh{display:flex;align-items:baseline;gap:8px;margin:0 2px 10px}
#wt-app .sh h2{margin:0;font-size:11.5px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--accTx);white-space:nowrap}
#wt-app .sh .sub{flex:0 1 auto;min-width:0;font-size:12.5px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wt-app .sh::after{content:"";flex:1 1 auto;height:1px;background:var(--hair);align-self:center}
#wt-app .card{background:var(--card);border-radius:22px;box-shadow:var(--shadow),inset 0 0 0 1px var(--line);overflow:hidden}
#wt-app .rise{animation:wtup .55s cubic-bezier(.2,.8,.25,1) both;animation-delay:calc(var(--i,0) * 70ms)}
@keyframes wtup{from{opacity:0;transform:translateY(14px)}}
/* image placeholders */
#wt-app .ph{position:relative;overflow:hidden;background:color-mix(in srgb,var(--tx) 7%,var(--card))}
#wt-app .ph img{display:block;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .45s ease}
#wt-app .ph img.ok{opacity:1}
#wt-app .ph.noimg img{display:none}
#wt-app .ph.noimg::after{content:"W";position:absolute;inset:0;display:grid;place-items:center;font-family:var(--serif);font-size:28px;font-weight:700;color:color-mix(in srgb,var(--tx) 22%,transparent)}
/* featured article */
#wt-app .tfa .ph{aspect-ratio:var(--ar,1.6)}
#wt-app .tfa .bd{padding:14px 16px 6px}
#wt-app .tfa h3{margin:0;font-family:var(--serif);font-size:27px;line-height:1.1;font-weight:700;letter-spacing:-.01em;color:var(--ink)}
#wt-app .tfa .ds{margin:6px 0 0;font-family:var(--serif);font-style:italic;font-size:15.5px;line-height:1.35;color:var(--mut)}
#wt-app .tfa .ex{margin:12px 0 0;font-family:var(--serif);font-size:16.5px;line-height:1.5;color:var(--tx);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:6;overflow:hidden}
#wt-app .dropcap::first-letter{float:left;font-family:var(--serif);font-weight:700;font-size:3.35em;line-height:.82;margin:.06em .08em 0 0;color:var(--accTx)}
#wt-app .acts{display:flex;align-items:center;gap:8px;padding:10px 12px 14px 16px}
#wt-app .btn{height:44px;padding:0 18px;border-radius:22px;display:inline-flex;align-items:center;gap:8px;font-size:15px;font-weight:700;white-space:nowrap;background:var(--ink);color:var(--page)}
#wt-app .btn.ghost{background:var(--soft);color:var(--tx)}
#wt-app .acts .sp{flex:1 1 auto}
#wt-app .sv{width:44px;height:44px;border-radius:50%;display:grid;place-items:center;color:var(--mut);background:var(--soft)}
#wt-app .sv.on{color:var(--acc);background:color-mix(in srgb,var(--acc) 14%,transparent)}
#wt-app .sv.on svg{fill:currentColor}
#wt-app .sv.bump{animation:wtbump .45s cubic-bezier(.3,1.6,.5,1)}
@keyframes wtbump{40%{transform:scale(1.25)}}
/* picture of the day */
#wt-app .potd{position:relative;display:block;width:100%;text-align:left}
#wt-app .potd .ph{aspect-ratio:var(--ar,1.5);max-height:420px}
#wt-app .potd .zoom{position:absolute;top:12px;right:12px;width:36px;height:36px;border-radius:50%;display:grid;place-items:center;background:rgba(0,0,0,.42);color:#fff;-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}
#wt-app .cap{padding:12px 16px 14px}
#wt-app .cap p{margin:0;font-family:var(--serif);font-size:16px;line-height:1.4;color:var(--tx)}
#wt-app .cap small{display:block;margin-top:6px;font-size:12.5px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* news */
#wt-app .news{padding:4px 0}
#wt-app .ni{display:flex;gap:12px;align-items:flex-start;width:100%;text-align:left;padding:12px 14px 12px 16px;position:relative}
#wt-app .ni+.ni::before{content:"";position:absolute;left:16px;right:14px;top:0;height:1px;background:var(--hair)}
#wt-app .ni .no{flex:0 0 auto;width:20px;font-family:var(--serif);font-size:24px;font-weight:700;line-height:1;color:var(--accTx);padding-top:1px}
#wt-app .ni .tx{flex:1 1 auto;min-width:0}
#wt-app .ni .tx p{margin:0;font-size:15px;line-height:1.42;color:var(--tx)}
#wt-app .ni .tx p strong{font-weight:700;color:var(--ink)}
#wt-app .ni .tx strong .ln,#wt-app .ni .tx .ln strong{text-decoration:underline;text-decoration-color:color-mix(in srgb,var(--acc) 45%,transparent);text-underline-offset:2px;text-decoration-thickness:1.5px}
#wt-app .ni .tx small{display:block;margin-top:5px;font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--mut)}
#wt-app .ni .ph{flex:0 0 64px;width:64px;height:64px;border-radius:14px}
/* most read */
#wt-app .mr{padding:4px 0}
#wt-app .mi{display:flex;align-items:center;gap:12px;width:100%;text-align:left;padding:10px 14px 10px 14px;position:relative}
#wt-app .mi+.mi::before{content:"";position:absolute;left:58px;right:14px;top:0;height:1px;background:var(--hair)}
#wt-app .mi .rk{flex:0 0 32px;font-family:var(--serif);font-size:26px;font-weight:700;line-height:1;text-align:center;color:color-mix(in srgb,var(--tx) 30%,transparent)}
#wt-app .mi:nth-child(-n+3) .rk{color:var(--ink)}
#wt-app.dark .mi:nth-child(n+4) .rk{color:color-mix(in srgb,var(--tx) 42%,transparent)}
#wt-app .mi .ph{flex:0 0 46px;width:46px;height:46px;border-radius:12px}
#wt-app .mi .tx{flex:1 1 auto;min-width:0}
#wt-app .mi .tx b{display:block;font-size:15px;font-weight:700;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wt-app .mi .tx small{display:block;margin-top:2px;font-size:12.5px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wt-app .mi .vw{flex:0 0 auto;display:flex;flex-direction:column;align-items:flex-end;gap:3px}
#wt-app .mi .vw b{font-size:13.5px;font-weight:750;white-space:nowrap}
#wt-app .mi .vw svg{display:block}
#wt-app .hot{display:inline-flex;align-items:center;gap:2px;height:18px;padding:0 6px;border-radius:9px;font-size:11px;font-weight:800;white-space:nowrap;color:var(--warm);background:color-mix(in srgb,var(--warm) 13%,transparent)}
#wt-app .more{display:block;width:calc(100% - 28px);margin:2px 14px 12px;height:44px;border-radius:14px;font-size:14.5px;font-weight:700;color:var(--accTx);background:color-mix(in srgb,var(--acc) 9%,transparent)}
/* on this day */
#wt-app .otd{padding:6px 0}
#wt-app .oi{display:grid;grid-template-columns:62px 1fr;gap:0 12px;width:100%;text-align:left;padding:10px 14px 10px 14px;position:relative}
#wt-app .oi::before{content:"";position:absolute;left:83px;top:0;bottom:0;width:2px;background:color-mix(in srgb,var(--acc) 18%,transparent)}
#wt-app .oi:first-child::before{top:18px}
#wt-app .oi:last-child::before{bottom:calc(100% - 18px)}
#wt-app .oi::after{content:"";position:absolute;left:79px;top:14px;width:10px;height:10px;border-radius:50%;background:var(--card);box-shadow:inset 0 0 0 2.5px var(--acc)}
#wt-app .oi .yr{text-align:right;padding-top:2px}
#wt-app .oi .yr b{display:block;font-family:var(--serif);font-size:19px;font-weight:700;line-height:1;color:var(--ink)}
#wt-app .oi .yr small{display:block;margin-top:4px;font-size:11px;font-weight:600;color:var(--mut);white-space:nowrap}
#wt-app .oi p{margin:0 0 0 14px;font-size:14.5px;line-height:1.42}
/* did you know */
#wt-app .dyk{position:relative;padding:18px 18px 14px;background:linear-gradient(150deg,color-mix(in srgb,var(--acc) 16%,var(--card)),var(--card) 70%)}
#wt-app .dyk .q{position:absolute;right:14px;top:-6px;font-family:var(--serif);font-size:92px;line-height:1;color:color-mix(in srgb,var(--acc) 22%,transparent);pointer-events:none}
#wt-app .dyk p{position:relative;margin:0;padding-right:30px;font-family:var(--serif);font-size:19px;line-height:1.38;color:var(--ink);transition:opacity .25s,transform .25s}
#wt-app .dyk p.out{opacity:0;transform:translateY(6px)}
#wt-app .dyk .row{display:flex;align-items:center;justify-content:space-between;margin-top:12px}
#wt-app .dyk .row small{font-size:12.5px;color:var(--mut)}
#wt-app .foot{margin:6px 4px 0;font-size:12px;line-height:1.5;color:var(--mut);text-align:center}
/* skeleton */
#wt-app .sk{border-radius:12px;background:linear-gradient(90deg,var(--soft) 25%,color-mix(in srgb,var(--tx) 10%,transparent) 37%,var(--soft) 63%);background-size:400% 100%;animation:wtsh 1.3s ease infinite}
@keyframes wtsh{0%{background-position:100% 0}100%{background-position:0 0}}
#wt-app .err{display:flex;flex-direction:column;align-items:center;text-align:center;gap:10px;padding:46px 22px}
#wt-app .err .ico{width:62px;height:62px;border-radius:50%;display:grid;place-items:center;background:color-mix(in srgb,var(--warm) 13%,transparent);color:var(--warm)}
#wt-app .err h3{margin:4px 0 0;font-family:var(--serif);font-size:22px}
#wt-app .err p{margin:0;font-size:14.5px;line-height:1.45;color:var(--mut);max-width:290px!important}
/* layers: reader sheet, saved sheet, picture viewer */
#root.wt .layer,#root.wt .viewer{max-height:none!important;max-width:none!important;overflow:hidden!important}
#wt-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#wt-app .scrim{position:absolute;inset:0;background:rgba(10,8,4,.42);opacity:0;transition:opacity .28s}
#wt-app .layer.open .scrim{opacity:1}
#wt-app .sheet{position:relative;max-height:calc(100% - 44px);display:flex;flex-direction:column;background:var(--card);border-radius:26px 26px 0 0;transform:translateY(102%);transition:transform .34s cubic-bezier(.2,.85,.25,1);box-shadow:0 -10px 40px -10px rgba(0,0,0,.35)}
#wt-app.dark .sheet{background:color-mix(in srgb,var(--tbg) 86%,#a59a86);box-shadow:inset 0 1px 0 var(--line)}
#wt-app .layer.open .sheet{transform:none}
#wt-app .sheet.drag{transition:none}
#wt-app .grab{flex:0 0 auto;position:relative;touch-action:none}
#wt-app .grab .hd{position:absolute;top:8px;left:50%;width:40px;height:5px;margin-left:-20px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent);z-index:2}
#wt-app .grab .ph{height:200px;border-radius:26px 26px 0 0}
#wt-app .grab .ph::before{content:"";position:absolute;inset:0;z-index:1;background:linear-gradient(rgba(0,0,0,.28),transparent 34%)}
#wt-app .grab .ph+.hd,#wt-app .grab .hd.lt{background:rgba(255,255,255,.75)}
#wt-app .grab .cls{position:absolute;top:10px;right:10px;z-index:2;width:36px;height:36px;border-radius:50%;display:grid;place-items:center;background:var(--soft);color:var(--tx)}
#wt-app .grab .ph~.cls{background:rgba(0,0,0,.4);color:#fff}
#wt-app .grab .pad{height:28px}
#wt-app .sbody{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;padding:16px 20px max(20px,env(safe-area-inset-bottom))}
#wt-app .sbody h3{margin:0;font-family:var(--serif);font-size:28px;line-height:1.1;font-weight:700;color:var(--ink);padding-right:30px}
#wt-app .sbody .ds{margin:6px 0 0;font-family:var(--serif);font-style:italic;font-size:15.5px;color:var(--mut)}
#wt-app .sbody .ex{margin:14px 0 0;font-family:var(--serif);font-size:17px;line-height:1.55}
#wt-app .stat{margin:16px 0 0;padding:12px 14px;border-radius:16px;background:var(--soft)}
#wt-app .stat .top{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
#wt-app .stat .top b{font-size:20px;font-weight:800}
#wt-app .stat .top small{font-size:12.5px;color:var(--mut)}
#wt-app .stat .bars{display:flex;align-items:flex-end;gap:6px;height:64px;margin-top:10px}
#wt-app .stat .bars div{flex:1 1 0;display:flex;flex-direction:column;align-items:center;gap:4px;height:100%;justify-content:flex-end}
#wt-app .stat .bars i{display:block;width:100%;border-radius:6px 6px 3px 3px;background:color-mix(in srgb,var(--acc) 35%,transparent);transform-origin:bottom;animation:wtgrow .6s cubic-bezier(.2,.8,.25,1) both}
#wt-app .stat .bars div:last-child i{background:var(--acc)}
#wt-app .stat .bars small{font-size:10.5px;color:var(--mut);font-weight:600}
@keyframes wtgrow{from{transform:scaleY(.04)}}
#wt-app .rel{margin:16px 0 0}
#wt-app .rel h4{margin:0 0 8px;font-size:11.5px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:var(--mut)}
#wt-app .rel .chips{display:flex;flex-wrap:wrap;gap:6px}
#wt-app .rel .chips button{height:36px;padding:0 13px;border-radius:18px;font-size:14px;font-weight:600;background:var(--soft);white-space:nowrap;max-width:100%!important;overflow:hidden;text-overflow:ellipsis}
#wt-app .sacts{display:flex;gap:8px;margin-top:18px}
#wt-app .sacts .btn{flex:1 1 auto;justify-content:center}
#wt-app .lic{margin:14px 0 0;font-size:12px;line-height:1.45;color:var(--mut)}
#wt-app .sl{display:flex;align-items:center;gap:12px;padding:10px 0}
#wt-app .sl+.sl{border-top:1px solid var(--hair)}
#wt-app .sl .open{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:12px;text-align:left}
#wt-app .sl .ph{flex:0 0 52px;width:52px;height:52px;border-radius:13px}
#wt-app .sl .tx{min-width:0}
#wt-app .sl .tx b{display:block;font-family:var(--serif);font-size:17px;font-weight:700;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wt-app .sl .tx small{display:block;margin-top:2px;font-size:12.5px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wt-app .sl .rm{flex:0 0 40px;width:40px;height:40px;border-radius:50%;display:grid;place-items:center;color:var(--mut)}
#wt-app .empty{padding:20px 6px 26px;text-align:center}
#wt-app .empty .ico{width:58px;height:58px;margin:0 auto 10px;border-radius:50%;display:grid;place-items:center;color:var(--acc);background:color-mix(in srgb,var(--acc) 12%,transparent)}
#wt-app .empty b{display:block;font-family:var(--serif);font-size:20px}
#wt-app .empty p{margin:6px auto 14px;font-size:14px;line-height:1.45;color:var(--mut);max-width:270px!important}
#wt-app .viewer{position:absolute;inset:0;z-index:30;background:#000;color:#fff;display:flex;flex-direction:column;opacity:0;transition:opacity .25s;touch-action:none}
#wt-app .viewer.open{opacity:1}
#wt-app .viewer .stage{flex:1 1 auto;min-height:0;display:grid;place-items:center;overflow:hidden}
#wt-app .viewer .stage img{max-width:100%!important;max-height:100%!important;object-fit:contain;transition:transform .3s cubic-bezier(.2,.85,.25,1),opacity .4s}
#wt-app .viewer .vcap{flex:0 0 auto;padding:14px 18px max(18px,env(safe-area-inset-bottom));background:linear-gradient(transparent,rgba(0,0,0,.6));transition:opacity .25s}
#wt-app .viewer.bare .vcap,#wt-app .viewer.bare .vx{opacity:0}
#wt-app .viewer .vcap p{margin:0;font-family:var(--serif);font-size:16px;line-height:1.4}
#wt-app .viewer .vcap small{display:block;margin-top:6px;font-size:12.5px;color:rgba(255,255,255,.66)}
#wt-app .viewer .vx{position:absolute;top:max(12px,env(safe-area-inset-top));right:12px;width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:rgba(255,255,255,.14);color:#fff;transition:opacity .25s}
#wt-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:40;transform:translate(-50%,20px);opacity:0;pointer-events:none;padding:11px 18px;border-radius:22px;background:var(--ink);color:var(--page);font-size:14px;font-weight:650;white-space:nowrap;transition:opacity .25s,transform .25s}
#wt-app .toast.on{opacity:1;transform:translate(-50%,0)}
/* short card (home-screen tile): keep the masthead, drop the day strip and section bar —
   a sideways swipe still changes the day */
@media (max-height:480px){#wt-app .days,#wt-app .nav{display:none}#wt-app .rule{margin-bottom:12px}#wt-app .mtitle h1{font-size:25px}}
@media (prefers-reduced-motion:reduce){#wt-app *,#wt-app *::before,#wt-app *::after{animation:none!important;transition:none!important}}
`
  root.appendChild(style)

  const app = document.createElement('div')
  app.id = 'wt-app'
  root.appendChild(app)
  app.innerHTML = `
<header class="mast">
  <div class="mrow">
    <div class="mtitle"><div class="kick" data-r="kick"></div><h1>Wikipedia <i>Today</i></h1></div>
    <button class="ib pr" data-act="saved" aria-label="Saved articles">${svg(I.mark, 21)}<span class="bdg" data-r="bdg" hidden></span></button>
    <button class="ib pr" data-act="refresh" aria-label="Refresh">${svg(I.refresh, 20)}</button>
  </div>
  <div class="rule"></div>
  <div class="days" data-r="days"></div>
</header>
<div class="scroll" data-r="scroll"></div>
<div class="toast" data-r="toast" role="status"></div>`
  const $ = (r) => app.querySelector(`[data-r="${r}"]`)
  const scroller = $('scroll')

  function applyTheme() {
    const th = ctx.theme || {}
    const c = th.colors || {}
    const dark = !!th.dark
    app.classList.toggle('dark', dark)
    app.classList.toggle('light', !dark)
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#ececec' : '#1a1a1a'))
  }
  applyTheme()

  // Images fade in once loaded; a broken one leaves a quiet monogram tile.
  app.addEventListener('load', (e) => { if (e.target.tagName === 'IMG') e.target.classList.add('ok') }, true)
  app.addEventListener('error', (e) => {
    const t = e.target
    if (t.tagName !== 'IMG') return
    const fb = t.getAttribute('data-fb')
    if (fb) { t.removeAttribute('data-fb'); t.src = fb; return }
    t.closest('.ph')?.classList.add('noimg')
  }, true)
  const ph = (th, px, cls = '', extra = '') => {
    const src = thumbAt(th, px)
    const u = img(src)
    const fb = th && th.s && src !== th.s ? img(th.s) : ''
    return `<div class="ph ${cls}${u ? '' : ' noimg'}" ${extra}>${u ? `<img src="${esc(u)}"${fb ? ` data-fb="${esc(fb)}"` : ''} alt="" decoding="async" loading="lazy">` : ''}</div>`
  }

  let toastT = 0
  function toast(msg) {
    const t = $('toast')
    t.textContent = msg
    t.classList.add('on')
    clearTimeout(toastT)
    timers.delete(toastT)
    toastT = later(() => t.classList.remove('on'), 2200)
  }

  // ── Feed parsing (into a slim shape that also serves as the offline snapshot) ─
  const noUtm = (u) => String(u || '').replace(/\?utm_[^#]*$/, '')
  const summ = (p, xMax = 1400) => {
    if (!p || typeof p !== 'object') return null
    const key = String(p.title || p.titles?.canonical || '')
    if (!key) return null
    return {
      k: key,
      t: p.normalizedtitle || p.titles?.normalized || key.replace(/_/g, ' '),
      d: String(p.description || ''),
      x: clip(p.extract, xMax),
      th: p.thumbnail?.source ? { s: noUtm(p.thumbnail.source), w: p.thumbnail.width || 0, h: p.thumbnail.height || 0, o: p.originalimage?.width || 0 } : null,
      u: p.content_urls?.mobile?.page || p.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(key)}`,
      v: p.views || 0,
      vh: Array.isArray(p.view_history) ? p.view_history.slice(-5).map((h) => [String(h.date || '').slice(0, 10), h.views || 0]) : null
    }
  }
  const linkKey = (a) => {
    const h = a.getAttribute('href') || ''
    const m = h.match(/^\.\/(.+)$/) || h.match(/\/wiki\/(.+)$/)
    let k = m ? m[1].split('#')[0] : (a.getAttribute('title') || '')
    try { k = decodeURIComponent(k) } catch {}
    return k.replace(/ /g, '_')
  }
  // Story HTML → plain segments [text, flags(1 bold, 2 italic), linkIndex]: never re-injected as HTML.
  function storySegs(html, links) {
    const date = (String(html).match(/<!--\s*([A-Z][a-z]{2,8}\.? \d{1,2})\s*-->/) || [])[1] || ''
    const segs = []
    try {
      const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html')
      const walk = (n, f, li) => {
        for (const c of n.childNodes) {
          if (c.nodeType === 3) { if (c.data) segs.push([c.data, f, li]) } else if (c.nodeType === 1) {
            let nf = f
            let nl = li
            if (c.tagName === 'B' || c.tagName === 'STRONG') nf |= 1
            if (c.tagName === 'I' || c.tagName === 'EM') nf |= 2
            if (c.tagName === 'A') { const k = linkKey(c); nl = links.findIndex((l) => l.k === k || l.k.toLowerCase() === k.toLowerCase()) }
            walk(c, nf, nl)
          }
        }
      }
      walk(doc.body.firstChild, 0, -1)
    } catch { segs.push([String(html).replace(/<[^>]*>/g, ''), 0, -1]) }
    const merged = []
    for (const s of segs) { const p = merged[merged.length - 1]; if (p && p[1] === s[1] && p[2] === s[2]) p[0] += s[0]; else merged.push([...s]) }
    return { date, segs: merged }
  }
  function parseFeed(j, slim = false) {
    const xl = slim ? 320 : 1400
    const ed = { tfa: summ(j.tfa, slim ? 900 : 2400), image: null, news: [], mr: null, otd: [], dyk: [] }
    const im = j.image
    if (im && im.thumbnail?.source) {
      ed.image = {
        th: { s: noUtm(im.thumbnail.source), w: im.thumbnail.width || 0, h: im.thumbnail.height || 0 },
        full: noUtm(im.image?.source || im.thumbnail.source),
        fw: im.image?.width || 0,
        fh: im.image?.height || 0,
        cap: clip(im.description?.text || String(im.title || '').replace(/^File:|\.\w+$/g, ''), 400),
        by: clip(im.artist?.text || '', 80),
        lic: im.license?.type || '',
        page: im.file_page || ''
      }
    }
    for (const n of (j.news || []).slice(0, 6)) {
      const links = (n.links || []).slice(0, slim ? 3 : 6).map((p) => summ(p, xl)).filter(Boolean)
      const s = storySegs(n.story || '', links)
      if (s.segs.length) ed.news.push({ ...s, links })
    }
    const arts = j.mostread?.articles || []
    if (arts.length) ed.mr = { date: String(j.mostread.date || '').slice(0, 10), items: arts.slice(0, 10).map((p) => summ(p, xl)).filter(Boolean) }
    for (const e of (j.onthisday || []).slice(0, slim ? 5 : 8)) {
      if (!e || !e.text) continue
      ed.otd.push({ y: e.year, x: String(e.text), p: (e.pages || []).slice(0, slim ? 1 : 3).map((p) => summ(p, xl)).filter(Boolean) })
    }
    ed.dyk = (j.dyk || []).map((d) => String(d.text || '').replace(/^\.\.\.\s*/, '… ')).filter(Boolean).slice(0, 10)
    return ed
  }
  const slimEd = (e) => ({
    ...e,
    tfa: e.tfa && { ...e.tfa, x: clip(e.tfa.x, 700) },
    news: e.news.slice(0, 5).map((n) => ({ ...n, links: n.links.slice(0, 3).map((l) => ({ ...l, x: clip(l.x, 220) })) })),
    mr: e.mr && { ...e.mr, items: e.mr.items.map((l) => ({ ...l, x: clip(l.x, 200) })) },
    otd: e.otd.slice(0, 5).map((o) => ({ ...o, p: o.p.slice(0, 1).map((l) => ({ ...l, x: clip(l.x, 200) })) })),
    dyk: e.dyk.slice(0, 6)
  })
  const hasContent = (e) => !!(e && (e.tfa || e.image || e.news.length || (e.mr && e.mr.items.length) || e.otd.length))

  // ── Network ───────────────────────────────────────────────────────────────
  let seq = 0
  async function rawDay(o) {
    const res = await ctx.data.http({ url: API + ymd(dayAt(o)), cacheSeconds: o >= 0 ? 900 : 21600, timeoutMs: 15000 })
    if (!res || res.status !== 200) {
      const s = res ? res.status : 0
      const e = new Error(s === 404 ? 'This edition isn’t published yet.' : s === 429 ? 'Wikipedia is rate-limiting requests. Try again in a minute.' : s >= 500 ? `Wikipedia’s servers didn’t answer (${s}).` : `Unexpected answer from Wikipedia (${s || 'no response'}).`)
      e.status = s
      throw e
    }
    let j = res.data
    if (!j && res.text) { try { j = JSON.parse(res.text) } catch {} }
    if (!j || typeof j !== 'object') throw new Error('Wikipedia sent something we couldn’t read.')
    return j
  }
  async function fetchDay(o) {
    const key = ymd(dayAt(o))
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < (o === 0 ? 15 * 60e3 : 6 * 3600e3)) return hit
    const parsed = parseFeed(await rawDay(o))
    // The feed runs on UTC. West of UTC in the evening, the local date's edition has no
    // In the news / Did you know yet (those live on the current UTC day); east of UTC in
    // the morning, it has no most-read list yet. Borrow the missing parts next door.
    if (o === 0) {
      const jobs = []
      if (!parsed.news.length && !parsed.dyk.length) jobs.push(rawDay(1).then((j) => { const p = parseFeed(j); parsed.news = p.news; parsed.dyk = p.dyk }))
      if (!parsed.mr) jobs.push(rawDay(-1).then((j) => { parsed.mr = parseFeed(j).mr }))
      await Promise.all(jobs.map((p) => p.catch(() => {})))
    }
    if (!hasContent(parsed)) throw new Error('This edition is empty.')
    const out = { ed: parsed, at: Date.now() }
    cache.set(key, out)
    return out
  }

  async function load(quiet = false) {
    const my = ++seq
    const o = off
    loading = true
    errMsg = ''
    paintHead()
    if (!quiet && (!ed || edOff !== o)) paintSkeleton()
    try {
      const r = await fetchDay(o)
      if (!alive || my !== seq) return
      const changed = edOff !== o
      ed = r.ed; edOff = o; stale = false; fetchedAt = r.at
      if (changed) dykI = 0
      if (o === 0) {
        snap = { ymd: ymd(dayAt(0)), at: r.at, ed: slimEd(r.ed) }
        try { ctx.setState({ mrAll, snap }) } catch {}
      }
      loading = false
      paint(changed)
    } catch (e) {
      if (!alive || my !== seq) return
      loading = false
      errMsg = (e && e.message) || 'Couldn’t reach Wikipedia.'
      if (ed && edOff === o) { stale = true; paint(false); toast('Couldn’t refresh — showing what you had') } else if (o === 0 && snap) {
        ed = snap.ed; edOff = 0; stale = true; fetchedAt = snap.at
        paint(true)
      } else paintError()
    }
    paintHead()
  }

  // ── Header: date kicker + 7-day strip ─────────────────────────────────────
  function paintHead() {
    const d = dayAt(off)
    $('kick').textContent = KICK.format(d)
    const rb = app.querySelector('[data-act=refresh]')
    rb.classList.toggle('spin', loading)
    const start = Math.min(-6, Math.max(-MAX_BACK, off - 3))
    const end = Math.min(0, start + 6)
    let h = `<button class="ib pr" data-act="prev" aria-label="Previous day" ${off <= -MAX_BACK ? 'disabled' : ''}>${svg(I.left, 20)}</button><div class="dl">`
    for (let i = end - 6; i <= end; i++) {
      const dd = dayAt(i)
      h += `<button class="dc pr${i === off ? ' on' : ''}${i === 0 ? ' td' : ''}" data-day="${i}" aria-label="${esc(LONG.format(dd))}"><small>${esc(DOW.format(dd))}</small><b>${dd.getDate()}</b></button>`
    }
    h += `</div><button class="ib pr" data-act="next" aria-label="Next day" ${off >= 0 ? 'disabled' : ''}>${svg(I.right, 20)}</button>`
    $('days').innerHTML = h
    paintBadge()
  }
  function paintBadge(pop = false) {
    const b = $('bdg')
    b.hidden = !saved.size
    b.textContent = saved.size > 99 ? '99+' : String(saved.size)
    if (pop && !reduced) { b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop') }
  }

  function paintSkeleton() {
    scroller.innerHTML = `
<div class="nav" aria-hidden="true">${['Featured', 'Picture', 'In the news', 'Most read', 'On this day'].map((n) => `<button disabled>${n}</button>`).join('')}</div>
<div class="sec"><div class="sh"><h2>Featured article</h2></div>
<div class="card"><div class="sk" style="aspect-ratio:1.6;border-radius:0"></div><div style="padding:16px">
<div class="sk" style="height:28px;width:78%"></div><div class="sk" style="height:16px;width:52%;margin-top:10px"></div>
<div class="sk" style="height:14px;margin-top:18px"></div><div class="sk" style="height:14px;margin-top:9px"></div><div class="sk" style="height:14px;width:86%;margin-top:9px"></div><div class="sk" style="height:14px;width:64%;margin-top:9px"></div>
<div class="sk" style="height:44px;width:130px;border-radius:22px;margin-top:18px"></div></div></div></div>
<div class="sec"><div class="sh"><h2>Picture of the day</h2></div><div class="card"><div class="sk" style="aspect-ratio:1.5;border-radius:0"></div></div></div>`
  }

  function paintError() {
    scroller.innerHTML = `<div class="err">
<div class="ico">${svg(I.cloud, 28)}</div>
<h3>${off === 0 ? 'Today’s edition didn’t load' : 'This edition didn’t load'}</h3>
<p>${esc(errMsg)}</p>
<button class="btn pr" data-act="retry">${svg(I.refresh, 18)} Retry</button>
${off !== 0 ? '<button class="btn ghost pr" data-act="today">Back to today</button>' : ''}
</div>`
  }

  // ── Front page ────────────────────────────────────────────────────────────
  const isSaved = (k) => saved.has(k)
  const markBtn = (k, cls = 'sv') => `<button class="${cls} pr${isSaved(k) ? ' on' : ''}" data-save="${esc(k)}" aria-label="${isSaved(k) ? 'Remove bookmark' : 'Bookmark'}" aria-pressed="${isSaved(k)}">${svg(I.mark, 20)}</button>`
  const yearsAgo = (y) => { const n = dayAt(off).getFullYear() - y; return n > 0 ? `${NUM.format(n)} yr${n === 1 ? '' : 's'} ago` : '' }
  function spark(vh, w = 54, h = 18) {
    if (!vh || vh.length < 2) return ''
    const vals = vh.map((x) => x[1])
    const mx = Math.max(1, ...vals)
    const bw = (w - (vals.length - 1) * 3) / vals.length
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">${vals.map((v, i) => { const bh = Math.max(2, (v / mx) * h); return `<rect x="${(i * (bw + 3)).toFixed(1)}" y="${(h - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="1.5" fill="var(--acc)" opacity="${i === vals.length - 1 ? 1 : 0.32}"/>` }).join('')}</svg>`
  }
  const surge = (vh) => {
    if (!vh || vh.length < 3) return 0
    const last = vh[vh.length - 1][1]
    const base = Math.max(1, Math.min(...vh.slice(0, -2).map((x) => x[1])))
    const r = last / base
    return r >= 8 ? Math.round(r) : 0
  }
  function storyHTML(n) {
    return n.segs.map(([t, f, li]) => {
      let s = esc(t)
      if (f & 2) s = `<i>${s}</i>`
      if (f & 1) s = `<strong>${s}</strong>`
      if (li >= 0) s = `<span class="ln">${s}</span>`
      return s
    }).join('')
  }
  const leadOf = (n) => {
    const b = n.segs.find((s) => s[1] & 1 && s[2] >= 0)
    const i = b ? b[2] : n.links.length ? 0 : -1
    return i
  }
  const storyThumb = (n) => { const li = leadOf(n); const a = n.links[li]; if (a && a.th) return a.th; const o = n.links.find((l) => l.th); return o ? o.th : null }

  function paint(fresh) {
    if (!ed) return paintSkeleton()
    const secs = []
    const anim = fresh && !reduced
    const r = (i) => anim ? ` rise" style="--i:${i}` : ''
    let i = 0
    let h = ''
    if (stale) {
      const sd = edOff === 0 && snap ? new Date(String(snap.ymd).replace(/\//g, '-') + 'T12:00:00') : null
      const when = sd && !isNaN(sd) ? `the edition of ${SHORT.format(sd)}` : 'the last copy you loaded'
      h += `<div class="ban" role="status">${svg(I.cloud, 20)}<span><b>Saved copy.</b> Showing ${esc(when)}. ${esc(errMsg)}</span><button class="pr" data-act="retry">Retry</button></div>`
    }
    if (ed.tfa) {
      const t = ed.tfa
      const ar = t.th && t.th.w && t.th.h ? Math.min(1.9, Math.max(1.45, t.th.w / t.th.h)) : 1.6
      secs.push(['tfa', 'Featured'])
      h += `<section class="sec" data-sec="tfa"><div class="sh"><h2>Featured article</h2></div>
<article class="card tfa${r(i++)}">
${t.th ? `<button style="display:block;width:100%" data-open="tfa" aria-label="Read ${esc(t.t)}">${ph(t.th, 960, '', `style="--ar:${ar.toFixed(3)}"`)}</button>` : ''}
<div class="bd"><button style="display:block;text-align:left;width:100%" data-open="tfa"><h3>${esc(t.t)}</h3>${t.d ? `<p class="ds">${esc(t.d)}</p>` : ''}<p class="ex dropcap">${esc(t.x)}</p></button></div>
<div class="acts"><button class="btn pr" data-open="tfa">Read the summary</button><span class="sp"></span>${markBtn(t.k)}</div>
</article></section>`
    }
    if (ed.image) {
      const p = ed.image
      const ar = p.th.w && p.th.h ? Math.min(1.9, Math.max(0.8, p.th.w / p.th.h)) : 1.5
      secs.push(['pic', 'Picture'])
      h += `<section class="sec" data-sec="pic"><div class="sh"><h2>Picture of the day</h2></div>
<div class="card${r(i++)}"><button class="potd" data-act="viewer" aria-label="View the picture full screen">${ph(p.th, 960, '', `style="--ar:${ar.toFixed(3)}"`)}<span class="zoom">${svg(I.expand, 17)}</span></button>
<div class="cap"><p>${esc(p.cap)}</p><small>${p.by ? `Photo: ${esc(p.by)}` : 'Wikimedia Commons'}${p.lic ? ` · ${esc(p.lic)}` : ''}</small></div></div></section>`
    }
    if (ed.news.length) {
      secs.push(['news', 'In the news'])
      h += `<section class="sec" data-sec="news"><div class="sh"><h2>In the news</h2></div><div class="card news${r(i++)}">`
      ed.news.forEach((n, ni) => {
        const th = storyThumb(n)
        h += `<button class="ni pr" data-news="${ni}"><span class="no">${ni + 1}</span><span class="tx"><p>${storyHTML(n)}</p>${n.date ? `<small>${esc(n.date)}</small>` : ''}</span>${th ? ph(th, 330) : ''}</button>`
      })
      h += '</div></section>'
    }
    if (ed.mr && ed.mr.items.length) {
      secs.push(['mr', 'Most read'])
      const md = ed.mr.date ? new Date(ed.mr.date + 'T12:00:00') : null
      const items = mrAll ? ed.mr.items : ed.mr.items.slice(0, 5)
      h += `<section class="sec" data-sec="mr"><div class="sh"><h2>Most read</h2>${md && !isNaN(md) ? `<span class="sub">${esc(SHORT.format(md))}</span>` : ''}</div><div class="card mr${r(i++)}">`
      items.forEach((a, ai) => {
        const sg = surge(a.vh)
        h += `<button class="mi pr" data-mr="${ai}"><span class="rk">${ai + 1}</span>${ph(a.th, 330)}<span class="tx"><b>${esc(a.t)}</b><small>${sg ? `<span class="hot">${svg(I.up, 11, 3)}${sg > 999 ? '999+' : sg}×</span> ` : ''}${esc(a.d || 'Wikipedia article')}</small></span><span class="vw"><b>${a.v ? COMPACT.format(a.v) : ''}</b>${spark(a.vh)}</span></button>`
      })
      if (ed.mr.items.length > 5) h += `<button class="more pr" data-act="mrall">${mrAll ? 'Show top 5' : `Show all ${ed.mr.items.length}`}</button>`
      h += '</div></section>'
    }
    if (ed.otd.length) {
      secs.push(['otd', 'On this day'])
      h += `<section class="sec" data-sec="otd"><div class="sh"><h2>On this day</h2><span class="sub">${esc(LONG.format(dayAt(off)).replace(/^\w+, /, ''))}</span></div><div class="card otd${r(i++)}">`
      ed.otd.forEach((e, ei) => {
        h += `<button class="oi pr" data-otd="${ei}"><span class="yr"><b>${esc(e.y)}</b><small>${esc(yearsAgo(e.y))}</small></span><p>${esc(e.x)}</p></button>`
      })
      h += '</div></section>'
    }
    if (ed.dyk.length) {
      secs.push(['dyk', 'Did you know'])
      h += `<section class="sec" data-sec="dyk"><div class="sh"><h2>Did you know</h2></div><div class="card dyk${r(i++)}"><span class="q">“</span><p data-r="dyk">${esc(ed.dyk[dykI % ed.dyk.length])}</p>
<div class="row"><small data-r="dykn">${dykI % ed.dyk.length + 1} of ${ed.dyk.length}</small>${ed.dyk.length > 1 ? `<button class="btn ghost pr" data-act="dyk">${svg(I.shuffle, 18)} Another</button>` : ''}</div></div></section>`
    }
    h += `<p class="foot">Text and images from Wikipedia and Wikimedia Commons, CC BY-SA.<br>${stale ? 'Saved copy' : 'Updated'} ${esc(ago(fetchedAt || Date.now()))}</p>`
    const nav = `<nav class="nav" data-r="nav">${secs.map(([id, n], k) => `<button class="${k === 0 ? 'on' : ''}" data-go="${id}">${esc(n)}</button>`).join('')}</nav>`
    const keep = fresh ? 0 : scroller.scrollTop
    scroller.innerHTML = nav + h
    scroller.scrollTop = keep
    spy()
  }

  // Section nav follows the scroll; tapping a chip jumps to its section.
  let spyQueued = false
  function spy() {
    spyQueued = false
    const nav = $('nav')
    if (!nav) return
    const secs = [...scroller.querySelectorAll('[data-sec]')]
    const y = scroller.scrollTop + 64
    let cur = secs[0]?.dataset.sec
    for (const s of secs) if (s.offsetTop <= y) cur = s.dataset.sec
    if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4 && secs.length) cur = secs[secs.length - 1].dataset.sec
    for (const b of nav.children) {
      const on = b.dataset.go === cur
      if (on && !b.classList.contains('on')) {
        const l = b.offsetLeft - 16
        const rr = l + b.offsetWidth + 32
        if (l < nav.scrollLeft) nav.scrollLeft = l
        else if (rr > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = rr - nav.clientWidth
      }
      b.classList.toggle('on', on)
    }
  }
  const onScroll = () => { if (!spyQueued) { spyQueued = true; later(spy, 60) } }
  scroller.addEventListener('scroll', onScroll, { passive: true })

  // ── Layers: reader sheet, saved list, picture viewer ──────────────────────
  let layer = null
  function closeLayer(now = false) {
    const l = layer
    if (!l) return
    layer = null
    l.classList.remove('open')
    if (now || reduced) l.remove(); else later(() => l.remove(), 340)
  }
  function openSheet(inner, grabInner) {
    closeLayer(true)
    const l = document.createElement('div')
    l.className = 'layer'
    l.setAttribute('role', 'dialog')
    l.setAttribute('aria-modal', 'true')
    l.innerHTML = `<div class="scrim" data-close></div><div class="sheet"><div class="grab">${grabInner}</div><div class="sbody">${inner}</div></div>`
    app.appendChild(l)
    layer = l
    void l.offsetWidth
    requestAnimationFrame(() => l.classList.add('open'))
    later(() => l.classList.add('open'), 30)
    dragToClose(l.querySelector('.sheet'), l.querySelector('.grab'), l.querySelector('.sbody'))
    return l
  }
  function dragToClose(sheet, handle, body) {
    let y0 = 0
    let dy = 0
    let on = false
    let fromBody = false
    const down = (e, b) => {
      if (b && body.scrollTop > 0) return
      on = true; fromBody = b; y0 = e.touches ? e.touches[0].clientY : e.clientY; dy = 0
    }
    const move = (e) => {
      if (!on) return
      dy = (e.touches ? e.touches[0].clientY : e.clientY) - y0
      if (fromBody && (dy < 0 || body.scrollTop > 0)) { on = false; sheet.style.transform = ''; sheet.classList.remove('drag'); return }
      if (dy > 0) { sheet.classList.add('drag'); sheet.style.transform = `translateY(${dy}px)`; if (fromBody && e.cancelable) e.preventDefault() }
    }
    const up = () => {
      if (!on) return
      on = false
      sheet.classList.remove('drag')
      sheet.style.transform = ''
      if (dy > 110) closeLayer()
    }
    handle.addEventListener('pointerdown', (e) => { down(e, false); handle.setPointerCapture?.(e.pointerId) })
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
    body.addEventListener('touchstart', (e) => down(e, true), { passive: true })
    body.addEventListener('touchmove', move, { passive: false })
    body.addEventListener('touchend', up)
  }

  let sheetItem = null
  function openArticle(a, opts = {}) {
    if (!a) return
    sheetItem = a
    const cap = a.th ? ph(a.th, 960) : ''
    let extra = ''
    if (a.vh && a.vh.length > 1) {
      const mx = Math.max(1, ...a.vh.map((x) => x[1]))
      const sg = surge(a.vh)
      extra += `<div class="stat"><div class="top"><b>${NUM.format(a.v || a.vh[a.vh.length - 1][1])} views</b><small>${sg ? `${sg}× its usual traffic` : 'last 5 days'}</small></div><div class="bars">${a.vh.map(([d, v], k) => { const dd = new Date(d + 'T12:00:00'); return `<div><i style="height:${Math.max(3, (v / mx) * 100).toFixed(1)}%;animation-delay:${k * 60}ms"></i><small>${isNaN(dd) ? '' : esc(DOW.format(dd))}</small></div>` }).join('')}</div></div>`
    }
    if (opts.rel && opts.rel.length) {
      extra += `<div class="rel"><h4>${esc(opts.relTitle || 'Related')}</h4><div class="chips">${opts.rel.map((l, k) => `<button class="pr" data-rel="${k}">${esc(l.t)}</button>`).join('')}</div></div>`
    }
    const inner = `<h3>${esc(a.t)}</h3>${a.d ? `<p class="ds">${esc(a.d)}</p>` : ''}<p class="ex dropcap">${esc(a.x || 'No summary available for this article.')}</p>${extra}
<div class="sacts"><a class="btn pr" href="${esc(a.u)}" target="_blank" rel="noopener" data-nexow-open="tab">${svg(I.ext, 18)} Open on Wikipedia</a>${markBtn(a.k)}</div>`
    const grab = `${cap}<span class="hd"></span>${cap ? '' : '<div class="pad"></div>'}<button class="cls pr" data-close aria-label="Close">${svg(I.x, 18)}</button>`
    const l = openSheet(inner, grab)
    l._rel = opts.rel || null
  }

  function openSaved() {
    const list = [...saved.values()].sort((a, b) => (b.at || 0) - (a.at || 0))
    const inner = list.length
      ? `<h3 style="font-size:24px">Saved articles</h3><p class="ds">${list.length} bookmarked · kept on all your devices</p><div style="margin-top:8px" data-r="slist">${list.map((a) => `<div class="sl"><button class="open pr" data-sopen="${esc(a.k)}">${ph(a.th, 330)}<span class="tx"><b>${esc(a.t)}</b><small>${esc(a.d || 'Wikipedia article')}</small></span></button><button class="rm pr" data-save="${esc(a.k)}" aria-label="Remove ${esc(a.t)}">${svg(I.x, 18)}</button></div>`).join('')}</div>`
      : `<div class="empty"><div class="ico">${svg(I.mark, 26)}</div><b>Nothing saved yet</b><p>Tap the bookmark on any article to keep it here for later.</p>${ed && ed.tfa ? `<button class="btn pr" data-act="savetfa">Save today’s featured article</button>` : ''}</div>`
    openSheet(inner, `<span class="hd"></span><div class="pad"></div><button class="cls pr" data-close aria-label="Close">${svg(I.x, 18)}</button>`)
  }

  let viewer = null
  function openViewer() {
    const p = ed && ed.image
    if (!p) return
    closeViewer(true)
    const v = document.createElement('div')
    v.className = 'viewer'
    v.setAttribute('role', 'dialog')
    v.setAttribute('aria-label', 'Picture of the day')
    // Prefer a 1280px step for the screen; fall back to the feed thumbnail on error.
    const big = img(p.th.w >= 960 ? p.th.s.replace(/\/(\d+)px-/, (m, w) => (p.fw > 1280 ? '/1280px-' : m)) : p.th.s)
    v.innerHTML = `<div class="stage"><img src="${esc(big)}" alt="${esc(p.cap)}"></div><button class="vx" data-vclose aria-label="Close">${svg(I.x, 20)}</button>
<div class="vcap"><p>${esc(p.cap)}</p><small>${p.by ? `${esc(p.by)} · ` : ''}${esc(p.lic || 'Wikimedia Commons')}${p.page ? ` · <a href="${esc(p.page)}" target="_blank" rel="noopener" data-nexow-open="tab" style="text-decoration:underline">File page</a>` : ''}</small></div>`
    const im = v.querySelector('img')
    im.addEventListener('error', () => { const s = img(p.th.s); if (im.src !== s) im.src = s }, { once: true })
    app.appendChild(v)
    viewer = v
    later(() => v.classList.add('open'), 20)
    let y0 = null
    let dy = 0
    let moved = false
    v.addEventListener('pointerdown', (e) => { y0 = e.clientY; dy = 0; moved = false })
    v.addEventListener('pointermove', (e) => { if (y0 == null) return; dy = e.clientY - y0; if (Math.abs(dy) > 8) moved = true; if (dy > 0) { im.style.transition = 'none'; im.style.transform = `translateY(${dy}px) scale(${1 - Math.min(dy, 400) / 1600})`; v.style.background = `rgba(0,0,0,${1 - Math.min(dy, 300) / 400})` } })
    const end = (e) => {
      if (y0 == null) return
      y0 = null
      im.style.transition = ''
      if (dy > 120) return closeViewer()
      im.style.transform = ''
      v.style.background = ''
      if (!moved && e.type === 'pointerup' && !e.target.closest('[data-vclose],a')) v.classList.toggle('bare')
    }
    v.addEventListener('pointerup', end)
    v.addEventListener('pointercancel', end)
  }
  function closeViewer(now = false) {
    const v = viewer
    if (!v) return
    viewer = null
    v.classList.remove('open')
    if (now || reduced) v.remove(); else later(() => v.remove(), 260)
  }

  // ── Saved articles (ctx.store, one key per article) ───────────────────────
  async function loadSaved() {
    try {
      const rows = await ctx.store.list()
      if (!alive) return
      for (const r of rows || []) {
        if (!r || typeof r.key !== 'string' || !r.key.startsWith('save:')) continue
        const v = r.value
        if (v && typeof v === 'object' && v.k && v.t) saved.set(v.k, v)
      }
    } catch { /* bookmarks are optional — the paper still reads fine without them */ }
  }
  async function toggleSave(k, a) {
    const was = saved.has(k)
    const btns = () => app.querySelectorAll(`[data-save="${CSS.escape(k)}"]`)
    const rec = was ? saved.get(k) : a && { k: a.k, t: a.t, d: clip(a.d, 160), x: clip(a.x, 1200), th: a.th, u: a.u, at: Date.now() }
    if (!rec) return
    if (was) saved.delete(k); else saved.set(k, rec)
    syncSaveBtns(k, !was, true)
    paintBadge(!was)
    try {
      const key = 'save:' + k.slice(0, 200)
      if (was) await ctx.store.delete(key); else await ctx.store.put(key, rec)
      if (!alive) return
      toast(was ? 'Removed from saved' : 'Saved for later')
    } catch {
      if (!alive) return
      if (was) saved.set(k, rec); else saved.delete(k)
      syncSaveBtns(k, was, false)
      paintBadge()
      toast('Couldn’t sync — check your connection')
    }
    if (layer && layer.querySelector('[data-r=slist]') && was) {
      for (const b of btns()) if (b.classList.contains('rm')) { const row = b.closest('.sl'); row.style.transition = 'opacity .2s'; row.style.opacity = '0'; later(() => { row.remove(); if (!saved.size && layer) openSaved() }, 200) }
    }
  }
  function syncSaveBtns(k, on, bump) {
    for (const b of app.querySelectorAll(`[data-save="${CSS.escape(k)}"]`)) {
      if (b.classList.contains('rm')) continue
      b.classList.toggle('on', on)
      b.setAttribute('aria-pressed', String(on))
      b.setAttribute('aria-label', on ? 'Remove bookmark' : 'Bookmark')
      if (bump && on && !reduced) { b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump') }
    }
  }
  const findArticle = (k) => {
    if (sheetItem && sheetItem.k === k) return sheetItem
    if (!ed) return saved.get(k) || null
    const pool = [ed.tfa, ...(ed.mr?.items || []), ...ed.news.flatMap((n) => n.links), ...ed.otd.flatMap((o) => o.p)]
    return pool.find((x) => x && x.k === k) || saved.get(k) || null
  }

  // ── Events ────────────────────────────────────────────────────────────────
  function go(o) {
    o = Math.max(-MAX_BACK, Math.min(0, o))
    if (o === off && ed && edOff === o) return
    off = o
    scroller.scrollTop = 0
    load()
  }
  app.addEventListener('click', (e) => {
    const t = e.target.closest('button,[data-close],a')
    if (!t || !app.contains(t)) return
    if (t.tagName === 'A') return // the host opens links
    if (t.hasAttribute('data-close')) return closeLayer()
    if (t.hasAttribute('data-vclose')) return closeViewer()
    const d = t.dataset
    if (d.save != null) { e.stopPropagation(); return toggleSave(d.save, findArticle(d.save)) }
    if (d.day != null) return go(+d.day)
    if (d.go) { const s = scroller.querySelector(`[data-sec="${d.go}"]`); if (s) scroller.scrollTo({ top: Math.max(0, s.offsetTop - 50), behavior: reduced ? 'auto' : 'smooth' }); return }
    if (d.open === 'tfa' && ed?.tfa) return openArticle(ed.tfa)
    if (d.news != null && ed) {
      const n = ed.news[+d.news]
      if (!n) return
      const li = leadOf(n)
      const lead = n.links[li >= 0 ? li : 0]
      return openArticle(lead, { rel: n.links.filter((l) => l !== lead), relTitle: 'Also in this story' })
    }
    if (d.mr != null && ed?.mr) return openArticle(ed.mr.items[+d.mr])
    if (d.otd != null && ed) {
      const o = ed.otd[+d.otd]
      if (!o) return
      if (!o.p.length) return toast('No article linked to this event')
      return openArticle(o.p[0], { rel: o.p.slice(1), relTitle: `Also from ${o.y}` })
    }
    if (d.rel != null && layer?._rel) { const a = layer._rel[+d.rel]; const rest = layer._rel; return openArticle(a, { rel: rest.filter((x) => x !== a), relTitle: 'Also in this story' }) }
    if (d.sopen != null) { const a = saved.get(d.sopen); return openArticle(a) }
    switch (d.act) {
      case 'refresh': cache.delete(ymd(dayAt(off))); return load(!!ed)
      case 'retry': cache.delete(ymd(dayAt(off))); return load()
      case 'today': return go(0)
      case 'prev': return go(off - 1)
      case 'next': return go(off + 1)
      case 'saved': return openSaved()
      case 'savetfa': if (ed?.tfa) { closeLayer(true); toggleSave(ed.tfa.k, ed.tfa) } return
      case 'viewer': return openViewer()
      case 'mrall': {
        mrAll = !mrAll
        try { ctx.setState({ mrAll, snap }) } catch {}
        paint(false)
        if (!mrAll) { const s = scroller.querySelector('[data-sec="mr"]'); if (s && s.offsetTop < scroller.scrollTop) scroller.scrollTop = s.offsetTop - 50 }
        return
      }
      case 'dyk': {
        if (!ed || ed.dyk.length < 2) return
        dykI = (dykI + 1) % ed.dyk.length
        const p = $('dyk')
        const n = $('dykn')
        const swap = () => { p.textContent = ed.dyk[dykI]; n.textContent = `${dykI + 1} of ${ed.dyk.length}`; p.classList.remove('out') }
        if (reduced) return swap()
        p.classList.add('out')
        later(swap, 200)
      }
    }
  })
  // Horizontal swipe on the paper steps through days (vertical scroll untouched).
  let sw = null
  scroller.addEventListener('touchstart', (e) => { if (e.touches.length !== 1 || e.target.closest('.nav')) { sw = null; return } const t = e.touches[0]; sw = { x: t.clientX, y: t.clientY, t: Date.now() } }, { passive: true })
  scroller.addEventListener('touchend', (e) => {
    if (!sw || layer || viewer) return
    const t = e.changedTouches[0]
    const dx = t.clientX - sw.x
    const dy = t.clientY - sw.y
    const fast = Date.now() - sw.t < 450
    sw = null
    if (fast && Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 2) go(off + (dx > 0 ? -1 : 1))
  }, { passive: true })
  const onKey = (e) => { if (e.key === 'Escape') { if (viewer) closeViewer(); else closeLayer() } }
  document.addEventListener('keydown', onKey)

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  const offTheme = ctx.onThemeChange?.(() => applyTheme())
  const offPause = ctx.onPause?.(() => stopPoll())
  const offResume = ctx.onResume?.(() => {
    startPoll()
    // A new day may have started while the screen was away.
    if (off === 0 && (Date.now() - fetchedAt > 20 * 60e3 || (snap && snap.ymd !== ymd(dayAt(0))))) load(true)
  })
  ctx.onCleanup(() => {
    alive = false
    stopPoll()
    for (const t of timers) clearTimeout(t)
    timers.clear()
    clearTimeout(toastT)
    scroller.removeEventListener('scroll', onScroll)
    document.removeEventListener('keydown', onKey)
    try { offTheme?.(); offPause?.(); offResume?.() } catch {}
  })

  // ── Boot: skeleton first, then saved bookmarks and today's edition in parallel ─
  paintHead()
  if (snap && snap.ymd === ymd(dayAt(0))) { ed = snap.ed; edOff = 0; fetchedAt = snap.at; paint(true) } else paintSkeleton()
  startPoll()
  await Promise.all([loadSaved().then(() => { if (alive) { paintBadge(); if (ed) for (const k of saved.keys()) syncSaveBtns(k, true, false) } }), load(!!ed)])
}
