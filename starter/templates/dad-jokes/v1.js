// nexow:mobile-ready
// Dad Jokes — a random dad joke on a mustard index card, the punchline held back until you
// tap (with a "ba-dum-tss" sticker and an optional synthesised rimshot). Jokes come live
// from the keyless icanhazdadjoke API (https://icanhazdadjoke.com/api) through ctx.data.http:
//   GET https://icanhazdadjoke.com/            → { id, joke, status }      (random, uncached)
//   GET https://icanhazdadjoke.com/j/<id>      → { id, joke, status }      (one joke by id)
//   GET https://icanhazdadjoke.com/search?term=<t>&limit=20&page=<n>     (topic search)
// Rate each joke on the Groan-o-meter, keep the good ones, find jokes by topic, swipe the
// card for the next one. The next joke is prefetched so "Another one" is instant.
// Storage: ctx.store `fav:<id>` → { id, joke, at, r?, sample? } — keepers (one key each).
// ctx.state: { seen: [id] (last 80, avoids repeats), hist: [{ id, joke }] (last 12 told),
//   rates: { id: 1..5 } (last 150), day: { d, n } (heard today), total, sound }.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'dj'
  root.innerHTML = ''

  // ── Constants & helpers ───────────────────────────────────────────────────
  const API = 'https://icanhazdadjoke.com/'
  const HDR = { accept: 'application/json', 'user-agent': 'Nexow Dad Jokes widget (https://nexow.ai)' }
  const SAMPLES = ['D5wAA5o4TCd', 'd21DAXSCljb', 'KJmrOKeNexc']
  const TOPICS = ['cat', 'dog', 'coffee', 'pizza', 'cheese', 'fish', 'science', 'music', 'space', 'skeleton', 'pirate', 'math', 'time', 'bread']
  const GROANS = ['Mild smirk', 'Eye roll', 'Solid groan', 'Facepalm', 'Legendary']
  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const NUM = new Intl.NumberFormat('en-US')
  const AVG = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const pad = (n) => String(n).padStart(2, '0')
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
  const clean = (t) => String(t || '').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim()
  const svg = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const STACHE = '<path fill="currentColor" stroke="none" d="M12 9.6c-1.3-1.7-3.8-2.3-5.6-1C5.2 9.4 4.8 11 3.4 11.2c-.8.1-1.5-.3-2-.9.1 3 2.6 5 5.5 4.7 2.3-.2 4.1-1.7 5.1-3.4 1 1.7 2.8 3.2 5.1 3.4 2.9.3 5.4-1.7 5.5-4.7-.5.6-1.2 1-2 .9-1.4-.2-1.8-1.8-3-2.6-1.8-1.3-4.3-.7-5.6 1z"/>'
  const I = {
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    heart: '<path d="M12 20s-7.5-4.4-7.5-10.1A4.4 4.4 0 0 1 12 7.3a4.4 4.4 0 0 1 7.5 2.6C19.5 15.6 12 20 12 20z"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    next: '<path d="M5 12h13M13 6l6 6-6 6"/>',
    shuffle: '<path d="M4 7h3.5c4 0 5 10 9 10H20M4 17h3.5c1.6 0 2.6-1.5 3.5-3.4M13 10.4c.9-1.9 1.9-3.4 3.5-3.4H20M17.5 4.5 20 7l-2.5 2.5M17.5 14.5 20 17l-2.5 2.5"/>',
    share: '<path d="M12 15V4M8 8l4-4 4 4"/><path d="M6 12v6.5a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V12"/>',
    retry: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
    sound: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M15.5 9.5a3.5 3.5 0 0 1 0 5M18 7a7 7 0 0 1 0 10"/>',
    mute: '<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M16 10l4 4M20 10l-4 4"/>',
    back: '<path d="M10 7 5 12l5 5M5 12h9.5a4.5 4.5 0 0 1 0 9H13"/>',
    clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 2"/>'
  }

  // Split a joke into setup + punchline: "Q? A", or a multi-line dialogue (last line = punch).
  const split = (raw) => {
    const s = clean(raw)
    const lines = s.split('\n').map((l) => l.trim()).filter(Boolean)
    const q = s.search(/\?["”’']?\s/)
    if (q >= 8) {
      let i = q + 1
      while (/["”’']/.test(s[i])) i++
      const setup = s.slice(0, i).trim(), punch = s.slice(i).trim()
      if (punch.length >= 2 && punch.length <= 260) return { setup, punch }
    }
    if (lines.length > 1) return { setup: lines.slice(0, -1).join('\n'), punch: lines[lines.length - 1] }
    return { setup: s, punch: '' }
  }
  const sizeFor = (t) => { const n = t.length; return n < 60 ? 27 : n < 100 ? 24.5 : n < 160 ? 21.5 : n < 240 ? 19 : 17 }

  // ── State ─────────────────────────────────────────────────────────────────
  const st = ctx.state || {}
  let seen = Array.isArray(st.seen) ? st.seen.filter((x) => typeof x === 'string').slice(-80) : []
  let hist = Array.isArray(st.hist) ? st.hist.filter((h) => h && typeof h.id === 'string' && typeof h.joke === 'string').slice(0, 12) : []
  let rates = st.rates && typeof st.rates === 'object' ? { ...st.rates } : {}
  let day = st.day && st.day.d === today() ? { d: st.day.d, n: Number(st.day.n) || 0 } : { d: today(), n: 0 }
  let total = Number(st.total) || 0
  let sound = st.sound === true
  const favs = new Map() // id → { id, joke, at, r, sample }
  let cur = null // { id, joke, setup, punch, revealed, src }
  let stage = 'loading' // loading | joke | error
  let errMsg = ''
  let alive = true
  let busy = false
  let prefetch = null // Promise<joke|null>
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const save = () => {
    const keys = Object.keys(rates)
    if (keys.length > 150) for (const k of keys.slice(0, keys.length - 150)) delete rates[k]
    try { ctx.setState?.({ seen: seen.slice(-80), hist: hist.slice(0, 12), rates, day, total, sound }) } catch { /* UI prefs only */ }
  }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.dj{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important;touch-action:auto}
#root.dj>#dj-app{overflow:hidden!important;min-height:0}
#root.dj *{max-width:none!important;overflow-wrap:normal}
#root.dj svg{max-height:none!important}
#root.dj :where(button){min-width:0;min-height:0;overflow-wrap:normal;font-size:inherit;font-family:inherit}
#root.dj input{min-height:0;font-size:17px!important;max-width:none!important}
#root.dj a{color:inherit}
#dj-app [hidden]{display:none!important}
#dj-app{--mus:#ffc93e;--musDeep:#f0a81c;--tom:#e8553e;--sky:#4f9cc4;--navy:#1d2748;--cardInk:#1d2748;--bub:#fffdf5;--ok:#1f9d6b;
  position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;
  color:var(--tx);background:var(--page);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#dj-app.light{--page:color-mix(in srgb,var(--tbg) 78%,#f8eed6);--card:color-mix(in srgb,var(--tbg) 90%,#fffaf0);--hair:color-mix(in srgb,var(--navy) 11%,transparent);--line:transparent;
  --shadow:0 1px 2px rgba(60,40,10,.06),0 14px 30px -16px rgba(80,50,0,.32);--soft:color-mix(in srgb,var(--navy) 7%,transparent);--mut:color-mix(in srgb,var(--tx) 56%,transparent);--ink:color-mix(in srgb,var(--tx) 70%,var(--navy));--accTx:#975700;--btn:var(--navy);--btnTx:#fff}
#dj-app.dark{--page:color-mix(in srgb,var(--tbg) 80%,#18203a);--card:color-mix(in srgb,var(--tbg) 80%,#28314f);--hair:color-mix(in srgb,#fff 11%,transparent);--line:color-mix(in srgb,#fff 9%,transparent);
  --shadow:none;--mus:#f2bd45;--tom:#f06a52;--sky:#5aa9d1;--bub:#fff8e6;--soft:color-mix(in srgb,#fff 7%,transparent);--mut:color-mix(in srgb,var(--tx) 58%,transparent);--ink:var(--tx);--accTx:#ffcf5c;--btn:var(--mus);--btnTx:#1d2748;--ok:#3fcf94}
#dj-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;-webkit-tap-highlight-color:transparent}
#dj-app .pr{transition:transform .14s ease}
#dj-app .pr:active{transform:scale(.96)}
/* top bar */
#dj-app .top{flex:0 0 auto;display:flex;align-items:center;gap:2px;padding:12px 8px 4px 16px}
#dj-app .logo{flex:0 0 42px;width:42px;height:42px;border-radius:14px;display:grid;place-items:center;background:var(--mus);color:var(--navy);margin-right:10px;transform:rotate(-6deg);box-shadow:0 6px 14px -8px rgba(150,90,0,.6)}
#dj-app.dark .logo{box-shadow:none}
#dj-app .logo.wig{animation:djwig .7s ease}
@keyframes djwig{20%{transform:rotate(-16deg)}45%{transform:rotate(6deg)}70%{transform:rotate(-10deg)}}
#dj-app .ttl{flex:1 1 auto;min-width:0}
#dj-app .kick{font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--accTx);white-space:nowrap}
#dj-app .ttl h1{margin:2px 0 0;font-size:23px;line-height:1.05;font-weight:800;letter-spacing:-.02em;white-space:nowrap;color:var(--ink)}
#dj-app .ib{position:relative;width:44px;height:44px;flex:0 0 44px;border-radius:50%;display:grid;place-items:center;color:var(--ink)}
#dj-app .ib:active{background:var(--soft)}
#dj-app .ib.on{color:var(--accTx)}
#dj-app .bdg{position:absolute;top:3px;right:0;min-width:17px;height:17px;padding:0 4px;border-radius:9px;background:var(--tom);color:#fff;font-size:10.5px;font-weight:800;line-height:17px;text-align:center;box-shadow:0 0 0 2px var(--page)}
#dj-app .bdg.pop{animation:djpop .45s cubic-bezier(.3,1.6,.5,1)}
@keyframes djpop{40%{transform:scale(1.4)}}
/* scroll */
#dj-app .scroll{position:relative;flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:6px 16px max(24px,env(safe-area-inset-bottom))}
#dj-app .card{position:relative;background:var(--card);border-radius:22px;box-shadow:var(--shadow),inset 0 0 0 1px var(--line);margin:0 0 12px;padding:16px 18px}
#dj-app .sh{margin:0 0 10px;font-size:11.5px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--mut);white-space:nowrap}
/* stats */
#dj-app .stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:0 0 16px}
#dj-app .st{display:flex;flex-direction:column;gap:1px;min-width:0;padding:9px 12px 8px;border-radius:16px;background:var(--card);box-shadow:inset 0 0 0 1px var(--hair)}
#dj-app .st b{display:flex;align-items:center;gap:6px;font-size:19px;font-weight:800;line-height:1.15;color:var(--ink);white-space:nowrap}
#dj-app .st b small{font-size:12px;font-weight:700;color:var(--mut)}
#dj-app .st span{font-size:12px;font-weight:650;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dj-app .st i{flex:0 0 auto;width:8px;height:8px;border-radius:2px;transform:rotate(45deg)}
/* stage: a deck of index cards */
#dj-app .stage{position:relative;margin:4px 4px 18px;touch-action:pan-y}
#dj-app .stage::before,#dj-app .stage::after{content:"";position:absolute;inset:6px 4px -6px;border-radius:26px;z-index:0}
#dj-app .stage::before{background:var(--tom);transform:rotate(-3.2deg) translate(-4px,4px)}
#dj-app .stage::after{background:var(--sky);transform:rotate(2.6deg) translate(5px,6px)}
#dj-app .jc{position:relative;z-index:1;min-height:236px;display:flex;flex-direction:column;padding:20px 20px 12px;border-radius:26px;background:var(--mus);color:var(--cardInk);
  box-shadow:0 18px 34px -20px rgba(90,55,0,.55);transition:transform .26s cubic-bezier(.3,.7,.3,1),opacity .26s}
#dj-app.dark .jc{box-shadow:0 18px 40px -18px rgba(0,0,0,.7)}
#dj-app .jc.out{transform:translateX(-118%) rotate(-14deg);opacity:0}
#dj-app .jc.outR{transform:translateX(118%) rotate(14deg);opacity:0}
#dj-app .jc.in{animation:djdeal .38s cubic-bezier(.2,.8,.25,1.15)}
@keyframes djdeal{from{transform:translateY(14px) scale(.94) rotate(2deg);opacity:.2}}
#dj-app .jc.drag{transition:none}
#dj-app .jtag{position:relative;display:flex;align-items:center;gap:8px;min-height:24px;padding-bottom:14px}
#dj-app .jtag::after{content:"";position:absolute;left:-20px;right:-20px;bottom:0;height:2px;background:color-mix(in srgb,var(--tom) 70%,transparent)}
#dj-app .pill{height:24px;padding:0 10px;border-radius:12px;background:var(--navy);color:var(--mus);font-size:10.5px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;line-height:24px;white-space:nowrap}
#dj-app .jtag small{font-size:12.5px;font-weight:700;color:color-mix(in srgb,var(--cardInk) 80%,transparent);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
#dj-app .setup{font-size:var(--fs,24px);margin:14px 0 0;font-weight:800;letter-spacing:-.015em;line-height:1.24;white-space:pre-line;color:var(--cardInk);text-wrap:pretty}
#dj-app .pl{margin-top:16px;flex:1 1 auto;display:flex;flex-direction:column;justify-content:flex-end}
#dj-app .reveal{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:56px;border-radius:18px;border:2px dashed color-mix(in srgb,var(--navy) 42%,transparent)!important;color:var(--navy);font-size:16px;font-weight:800;white-space:nowrap;background:color-mix(in srgb,#fff 22%,transparent)}
#dj-app .reveal .dr{display:flex;gap:3px}
#dj-app .reveal .dr i{width:6px;height:6px;border-radius:3px;background:var(--navy);animation:djdot 1s ease-in-out infinite}
#dj-app .reveal .dr i:nth-child(2){animation-delay:.15s}
#dj-app .reveal .dr i:nth-child(3){animation-delay:.3s}
@keyframes djdot{50%{transform:translateY(-4px);opacity:.45}}
#dj-app .bub{font-size:var(--fs,24px);position:relative;align-self:flex-start;max-width:100%;padding:14px 16px;border-radius:20px 20px 20px 6px;background:var(--bub);color:var(--navy);font-weight:800;line-height:1.28;white-space:pre-line;box-shadow:0 8px 18px -12px rgba(60,30,0,.5);transform-origin:0 100%}
#dj-app .bub.pop{animation:djbub .5s cubic-bezier(.25,1.5,.45,1)}
@keyframes djbub{from{transform:scale(.4);opacity:0}}
#dj-app .badum{position:absolute;right:14px;top:-14px;z-index:3;width:74px;height:74px;border-radius:50%;display:grid;place-items:center;text-align:center;background:var(--tom);color:#fff;font-size:12px;font-weight:900;line-height:1.05;letter-spacing:.02em;text-transform:uppercase;transform:rotate(12deg);box-shadow:0 8px 16px -8px rgba(120,30,10,.7);pointer-events:none}
#dj-app .badum::before{content:"";position:absolute;inset:4px;border-radius:50%;border:1.5px dashed color-mix(in srgb,#fff 60%,transparent)}
#dj-app .badum.pop{animation:djstamp .55s cubic-bezier(.2,1.6,.4,1)}
@keyframes djstamp{from{transform:rotate(-30deg) scale(1.8);opacity:0}}
#dj-app .jact{display:flex;align-items:center;gap:4px;margin:14px -8px 0}
#dj-app .jact .ib{color:var(--navy)}
#dj-app .jact .ib:active{background:color-mix(in srgb,var(--navy) 10%,transparent)}
#dj-app .jact .sp{flex:1 1 auto}
#dj-app .jact .heart.on{color:var(--tom)}
#dj-app .jact .heart.on svg path{fill:currentColor}
#dj-app .jact .heart.bump{animation:djheart .5s cubic-bezier(.3,1.7,.5,1)}
@keyframes djheart{30%{transform:scale(.78)}60%{transform:scale(1.22)}}
#dj-app .jact .nx{display:none!important;width:auto;flex:0 0 auto;padding:0 8px 0 14px;border-radius:22px;gap:4px;display:flex;font-size:14.5px;font-weight:800;white-space:nowrap}
#dj-app .burst{position:absolute;left:50%;top:50%;width:0;height:0;pointer-events:none;z-index:5}
#dj-app .burst i{position:absolute;left:-4px;top:-4px;width:8px;height:8px;border-radius:2px;background:var(--c);animation:djfly .7s cubic-bezier(.2,.7,.3,1) forwards}
@keyframes djfly{from{transform:rotate(var(--a)) translateY(0) scale(1);opacity:1}to{transform:rotate(var(--a)) translateY(var(--d,-40px)) rotate(200deg) scale(.4);opacity:0}}
/* card skeleton + error */
#dj-app .sk{border-radius:10px;background:linear-gradient(90deg,color-mix(in srgb,var(--navy) 10%,transparent) 0%,color-mix(in srgb,var(--navy) 20%,transparent) 50%,color-mix(in srgb,var(--navy) 10%,transparent) 100%);background-size:200% 100%;animation:djsh 1.3s linear infinite}
@keyframes djsh{to{background-position:-200% 0}}
#dj-app .jerr{flex:1 1 auto;display:flex;flex-direction:column;align-items:flex-start;gap:12px;margin-top:14px}
#dj-app .jerr p{margin:0;font-size:16px;line-height:1.45;color:var(--cardInk)}
#dj-app .jerr p b{display:block;font-size:21px;margin-bottom:4px}
#dj-app .jerr .row{display:flex;flex-wrap:wrap;gap:8px}
#dj-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:46px;padding:0 18px;border-radius:23px;background:var(--btn);color:var(--btnTx);font-size:15px;font-weight:800;white-space:nowrap}
#dj-app .jc .btn{background:var(--navy);color:var(--mus)}
#dj-app .btn.ghost{background:var(--soft);color:var(--ink)}
#dj-app .jc .btn.ghost{background:color-mix(in srgb,var(--navy) 10%,transparent);color:var(--navy)}
/* next */
#dj-app .cta{display:flex;align-items:center;gap:12px;margin:0 0 16px}
#dj-app .next{flex:1 1 auto;display:flex;align-items:center;justify-content:center;gap:10px;height:56px;border-radius:28px;background:var(--btn);color:var(--btnTx);font-size:17px;font-weight:800;white-space:nowrap;box-shadow:0 12px 22px -14px rgba(20,25,60,.7)}
#dj-app.dark .next{box-shadow:none}
#dj-app .next[disabled]{opacity:.55}
#dj-app .next svg{transition:transform .4s}
#dj-app .next.spin svg{transform:rotate(180deg)}
#dj-app.nojoke .hint{visibility:hidden}
#dj-app .hint{flex:0 0 auto;font-size:12.5px;line-height:1.3;color:var(--mut);text-align:right;white-space:nowrap}
/* groan-o-meter */
#dj-app .gm-hd{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:12px}
#dj-app .gm-hd .sh{margin:0}
#dj-app .gm-hd b{font-size:15px;font-weight:800;color:var(--ink);white-space:nowrap}
#dj-app .gm-hd b.pop{animation:djpop .4s cubic-bezier(.3,1.6,.5,1)}
#dj-app .gm{display:flex;align-items:flex-end;gap:8px;height:74px}
#dj-app .gm button{flex:1 1 0;position:relative;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:stretch;border-radius:14px;touch-action:manipulation}
#dj-app .gm button i{display:block;border-radius:12px;background:var(--soft);box-shadow:inset 0 0 0 1px var(--hair);transition:background .2s,transform .2s,box-shadow .2s}
#dj-app .gm button:active i{transform:scaleY(.92);transform-origin:bottom}
#dj-app .gm button.on i{background:var(--c);box-shadow:none}
#dj-app .gm button.on.peak i{animation:djbar .45s cubic-bezier(.3,1.6,.5,1);transform-origin:bottom}
@keyframes djbar{40%{transform:scaleY(1.18)}}
#dj-app .card.off .gm,#dj-app .card.off .gm-lb{opacity:.45;pointer-events:none}
#dj-app .gm-lb{display:flex;justify-content:space-between;margin-top:8px;font-size:12px;font-weight:700;color:var(--mut)}
/* topics */
#dj-app .chips{display:flex;flex-wrap:wrap;gap:8px}
#dj-app .chip{height:38px;padding:0 14px;border-radius:19px;font-size:15px;font-weight:700;white-space:nowrap;background:var(--soft);color:var(--ink);box-shadow:inset 0 0 0 1px var(--hair)}
#dj-app .chip.on{background:var(--navy);color:var(--mus);box-shadow:none}
#dj-app.dark .chip.on{background:var(--mus);color:var(--navy)}
/* history + keepers rows */
#dj-app .rows{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
#dj-app .row1{display:flex;align-items:center;gap:6px;padding:4px 0;border-top:1px solid var(--hair)}
#dj-app .row1:first-child{border-top:0}
#dj-app .row1 .rt{flex:1 1 auto;min-width:0;padding:10px 0;text-align:left;font-size:15px;line-height:1.38;color:var(--tx)}
#dj-app .row1 .rt span{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#dj-app .row1 .ib{color:var(--mut)}
#dj-app .row1 .ib.on{color:var(--tom)}
#dj-app .row1 .ib.on svg path{fill:currentColor}
#dj-app .muted{margin:0;font-size:14.5px;line-height:1.45;color:var(--mut)}
#dj-app .credit{margin:4px 4px 0;font-size:12px;line-height:1.5;color:var(--mut);text-align:center}
/* sheet */
#dj-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end;background:rgba(14,18,40,0);transition:background .28s}
#dj-app .layer.in{background:rgba(14,18,40,.44)}
#dj-app .sheet{position:relative;display:flex;flex-direction:column;max-height:92%;min-height:62%;background:var(--page);border-radius:26px 26px 0 0;transform:translateY(100%);transition:transform .32s cubic-bezier(.2,.8,.2,1);box-shadow:0 -10px 40px rgba(0,0,0,.18)}
#dj-app .layer.in .sheet{transform:none}
#dj-app.dark .sheet{box-shadow:inset 0 1px 0 var(--hair),0 -10px 40px rgba(0,0,0,.4)}
#dj-app .sheet.drag{transition:none}
#dj-app .shd{flex:0 0 auto;padding:8px 8px 6px 18px;touch-action:none}
#dj-app .grab{width:40px;height:5px;border-radius:3px;background:var(--hair);margin:0 auto 8px}
#dj-app .shrow{display:flex;align-items:center;gap:4px}
#dj-app .shrow h2{flex:1 1 auto;min-width:0;margin:0;font-size:21px;font-weight:800;letter-spacing:-.015em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--ink)}
#dj-app .sbody{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;padding:4px 16px max(24px,env(safe-area-inset-bottom))}
#dj-app .sform{display:flex;gap:8px;margin:0 0 12px}
#dj-app .sform label{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:8px;height:48px;padding:0 14px;border-radius:16px;background:var(--card);box-shadow:var(--shadow),inset 0 0 0 1px var(--hair);color:var(--mut)}
#dj-app .sform input{flex:1 1 auto;min-width:0;width:100%;height:46px;border:0;outline:0;background:none;color:var(--tx);font-family:inherit}
#dj-app .sform input::placeholder{color:var(--mut)}
#dj-app .sform .btn{height:48px;border-radius:16px}
#dj-app .sres{margin-top:14px}
#dj-app .shead{display:flex;align-items:center;gap:10px;margin:0 2px 10px;min-height:36px}
#dj-app .shead>span{flex:1 1 auto;min-width:0;font-size:14px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dj-app .link{height:36px;padding:0 6px;font-size:14px;font-weight:800;color:var(--accTx);white-space:nowrap}
#dj-app .kl{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
#dj-app .ki{position:relative;padding:14px 8px 8px 16px;border-radius:20px;background:var(--card);box-shadow:var(--shadow),inset 0 0 0 1px var(--line);animation:djin .35s both}
#dj-app .ki .ks{margin:0 8px 0 0;font-size:16px;font-weight:700;line-height:1.38;color:var(--ink);white-space:pre-line}
#dj-app .ki .kp{margin:6px 8px 0 0;font-size:16px;font-weight:800;line-height:1.38;color:var(--accTx);white-space:pre-line}
#dj-app .ki .kf{display:flex;align-items:center;gap:8px;margin-top:4px;min-height:44px}
#dj-app .ki .kf small{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:650;color:var(--mut);white-space:nowrap;overflow:hidden}
#dj-app .ki .ex{height:20px;padding:0 8px;border-radius:10px;background:color-mix(in srgb,var(--mus) 34%,transparent);color:var(--ink);font-size:10.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;line-height:20px}
#dj-app .ki .mini{display:inline-flex;align-items:flex-end;gap:2px;height:12px}
#dj-app .ki .mini i{width:4px;border-radius:2px;background:var(--hair)}
#dj-app .ki .mini i.on{background:var(--musDeep)}
#dj-app .ki .tell{height:36px;padding:0 12px;border-radius:18px;font-size:13.5px;font-weight:800;color:var(--ink);background:var(--soft);white-space:nowrap}
#dj-app .ki .ib{color:var(--mut);width:40px;height:40px;flex-basis:40px}
#dj-app .ki .ib.on{color:var(--tom)}
#dj-app .ki .ib.on svg path{fill:currentColor}
#dj-app .ki.gone{animation:djgone .28s forwards}
@keyframes djgone{to{opacity:0;transform:translateX(-30px)}}
@keyframes djin{from{opacity:0;transform:translateY(8px)}}
#dj-app .empty{padding:20px 6px 8px;text-align:center}
#dj-app .empty .art{width:88px;height:88px;margin:0 auto 8px;border-radius:28px;display:grid;place-items:center;background:var(--mus);color:var(--navy);transform:rotate(-6deg)}
#dj-app .empty .big{font-size:23px;font-weight:800;color:var(--ink);margin:10px 0 6px}
#dj-app .empty p{margin:0 auto 18px;max-width:290px!important;font-size:15px;line-height:1.45;color:var(--mut)}
#dj-app .serr{display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:14px;border-radius:18px;background:color-mix(in srgb,var(--tom) 10%,transparent)}
#dj-app .serr p{margin:0;font-size:15px;line-height:1.45;color:var(--tx)}
#dj-app .ssk{height:96px;border-radius:20px;margin-bottom:10px;background:linear-gradient(90deg,var(--soft) 0%,color-mix(in srgb,var(--mus) 22%,transparent) 50%,var(--soft) 100%);background-size:200% 100%;animation:djsh 1.3s linear infinite}
/* toast */
#dj-app .toast{position:absolute;left:50%;bottom:max(20px,env(safe-area-inset-bottom));z-index:40;transform:translate(-50%,20px);opacity:0;padding:12px 18px;border-radius:16px;background:var(--navy);color:#fff;font-size:14.5px;font-weight:700;white-space:nowrap;pointer-events:none;transition:opacity .25s,transform .25s}
#dj-app.dark .toast{background:var(--mus);color:var(--navy)}
#dj-app .toast.on{opacity:1;transform:translate(-50%,0)}
@media (max-height:520px){
  #dj-app .top{padding-top:8px;padding-bottom:0}
  #dj-app .logo{width:36px;height:36px;flex-basis:36px;border-radius:12px}
  #dj-app .kick{display:none}
  #dj-app .ttl h1{font-size:20px}
  #dj-app .stats,#dj-app .cta,#dj-app .xtra{display:none}
  #dj-app .scroll{padding-top:10px}
  #dj-app .stage{margin:0 2px 14px}
  #dj-app .jc{min-height:0;padding:16px 16px 6px}
  #dj-app .setup{margin-top:10px;font-size:min(var(--fs,24px),21px)}
  #dj-app .bub{font-size:min(var(--fs,24px),20px);padding:10px 14px}
  #dj-app .reveal{min-height:46px}
  #dj-app .pl{margin-top:12px}
  #dj-app .jact{margin-top:6px}
  #dj-app .jact .nx{display:flex!important}
  #dj-app .badum{width:62px;height:62px;font-size:10.5px;top:-8px;right:8px}
}
#dj-app.parked .sk,#dj-app.parked .ssk,#dj-app.parked .reveal .dr i{animation-play-state:paused}
@media (prefers-reduced-motion:reduce){
  #dj-app *{animation:none!important;transition:none!important}
}`
  root.appendChild(style)

  const app = document.createElement('div')
  app.id = 'dj-app'
  root.appendChild(app)

  const applyTheme = () => {
    const t = ctx.theme || {}
    const c = t.colors || {}
    const dark = !!t.dark
    app.classList.toggle('dark', dark)
    app.classList.toggle('light', !dark)
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
  }
  applyTheme()
  const offTheme = ctx.onThemeChange?.(() => applyTheme())

  app.innerHTML = `
<header class="top">
  <div class="logo" data-el="logo" aria-hidden="true">${svg(STACHE, 30)}</div>
  <div class="ttl"><div class="kick">Groan responsibly</div><h1>Dad Jokes</h1></div>
  <button class="ib pr" data-act="sound" aria-label="Rimshot sound"></button>
  <button class="ib pr" data-act="topics" aria-label="Find jokes by topic">${svg(I.search, 22)}</button>
  <button class="ib pr" data-act="keepers" aria-label="Keepers">${svg(I.heart, 23)}<span class="bdg" data-el="bdg" hidden></span></button>
</header>
<div class="scroll" data-el="scroll">
  <div class="stats" data-el="stats"></div>
  <section class="stage" data-el="stage" aria-live="polite"></section>
  <div class="cta"><button class="next pr" data-act="next">${svg(I.shuffle, 22, 2.2)}<span>Another one</span></button><span class="hint">or swipe<br>the card</span></div>
  <section class="card xtra" data-el="meter"></section>
  <section class="card xtra"><h3 class="sh">Jokes about…</h3><div class="chips">${TOPICS.map((t) => `<button class="chip pr" data-topic="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div></section>
  <section class="card xtra" data-el="hist"></section>
  <p class="credit xtra">Jokes from <a href="https://icanhazdadjoke.com" target="_blank" rel="noopener">icanhazdadjoke.com</a> — no account, no tracking, just puns.</p>
</div>
<div class="toast" data-el="toast" role="status"></div>`

  const $ = (n) => app.querySelector(`[data-el="${n}"]`)
  const scrollEl = $('scroll')
  const stageEl = $('stage')

  let toastT = 0
  const toast = (msg) => {
    const t = $('toast')
    t.textContent = msg
    t.classList.add('on')
    clearTimeout(toastT)
    toastT = setTimeout(() => t.classList.remove('on'), 2200)
  }
  // The store resolves false (rather than throwing) when a write did not land: treat both as failure.
  const sput = async (k, v) => { try { if ((await ctx.store.put(k, v)) === false) throw new Error('not saved'); return true } catch { toast("Couldn't save — check your connection"); return false } }
  const sdel = async (k) => { try { if ((await ctx.store.delete(k)) === false) throw new Error('not removed'); return true } catch { toast("Couldn't remove — try again"); return false } }

  const burst = (host, colors, n = 12, dist = 44) => {
    if (reduced || !host) return
    const b = document.createElement('span')
    b.className = 'burst'
    b.innerHTML = Array.from({ length: n }, (_, i) => `<i style="--a:${Math.round((360 / n) * i + Math.random() * 18)}deg;--c:${colors[i % colors.length]};--d:-${Math.round(dist * (0.7 + Math.random() * 0.6))}px"></i>`).join('')
    host.appendChild(b)
    later(() => b.remove(), 800)
  }

  // Tweened counters: ONE shared rAF loop, idle when nothing counts, parked on pause, cancelled
  // on cleanup. A timer also writes the final value, so a throttled rAF never leaves it stale.
  const tweens = new Map() // el → { from, to, t0, fmt }
  let raf = 0
  const finishTweens = () => { for (const [el, tw] of tweens) el.textContent = tw.fmt(tw.to); tweens.clear() }
  const tick = (now) => {
    raf = 0
    if (!alive || ctx.paused) { finishTweens(); return }
    for (const [el, tw] of tweens) {
      const k = Math.min(1, (now - tw.t0) / 500)
      el.textContent = tw.fmt(Math.round(tw.from + (tw.to - tw.from) * (1 - Math.pow(1 - k, 3))))
      if (k >= 1) tweens.delete(el)
    }
    if (tweens.size) raf = requestAnimationFrame(tick)
  }
  const tween = (el, to, fmt = (v) => NUM.format(v)) => {
    if (!el) return
    const from = Number(el.dataset.v || 0)
    el.dataset.v = String(to)
    if (reduced || from === to || ctx.paused) { tweens.delete(el); el.textContent = fmt(to); return }
    tweens.set(el, { from, to, t0: performance.now(), fmt })
    if (!raf) raf = requestAnimationFrame(tick)
    later(() => { if (tweens.get(el)?.to === to) tweens.delete(el); el.textContent = fmt(Number(el.dataset.v)) }, 580)
  }

  // ── Rimshot (synthesised, no network; off by default) ────────────────────
  let actx = null
  const rimshot = () => {
    if (!sound) return
    try {
      const AC = window.AudioContext || window.webkitAudioContext
      if (!AC) return
      actx = actx || new AC()
      if (actx.state === 'suspended') actx.resume()
      const now = actx.currentTime + 0.02
      const drum = (t, f) => {
        const o = actx.createOscillator(), g = actx.createGain()
        o.type = 'sine'
        o.frequency.setValueAtTime(f, t)
        o.frequency.exponentialRampToValueAtTime(f * 0.45, t + 0.16)
        g.gain.setValueAtTime(0.0001, t)
        g.gain.exponentialRampToValueAtTime(0.7, t + 0.005)
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2)
        o.connect(g).connect(actx.destination)
        o.start(t); o.stop(t + 0.22)
      }
      drum(now, 220)
      drum(now + 0.16, 160)
      const len = Math.floor(actx.sampleRate * 0.9)
      const buf = actx.createBuffer(1, len, actx.sampleRate)
      const d = buf.getChannelData(0)
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.2)
      const src = actx.createBufferSource(), hp = actx.createBiquadFilter(), g = actx.createGain()
      src.buffer = buf
      hp.type = 'highpass'; hp.frequency.value = 6500
      g.gain.setValueAtTime(0.32, now + 0.34)
      src.connect(hp).connect(g).connect(actx.destination)
      src.start(now + 0.34)
    } catch { /* sound is a bonus */ }
  }

  // ── Network ───────────────────────────────────────────────────────────────
  const get = async (url, cacheSeconds) => {
    let r
    try {
      r = await ctx.data.http({ url, headers: HDR, cacheSeconds, timeoutMs: 10000 })
    } catch (e) {
      throw new Error(/time/i.test(String(e?.message)) ? 'The joke server took too long to answer' : (e?.message || 'Network unavailable'))
    }
    if (!r || r.status !== 200) {
      const s = r?.status
      throw new Error(s === 429 ? 'Too many jokes too fast — give it a few seconds' : s === 404 ? 'That joke went missing'
      : s ? `The joke server is having a moment (error ${s}) — try again shortly` : 'The joke server didn\'t answer — check your connection')
    }
    let d = r.data
    if (!d && r.text) { try { d = JSON.parse(r.text) } catch {} }
    if (!d || typeof d !== 'object') throw new Error('The joke server sent something unexpected')
    return d
  }
  const asJoke = (d) => (d && typeof d.id === 'string' && typeof d.joke === 'string' && clean(d.joke) ? { id: d.id, joke: clean(d.joke) } : null)
  const fetchRandom = async () => {
    let last = null
    for (let i = 0; i < 3; i++) {
      const j = asJoke(await get(API, 0))
      if (!j) throw new Error('The joke server sent an empty joke')
      last = j
      if (!seen.includes(j.id) && j.id !== cur?.id) return j
    }
    return last
  }
  const startPrefetch = () => {
    if (prefetch || !alive) return
    prefetch = fetchRandom().catch(() => null)
  }

  // ── Rendering ─────────────────────────────────────────────────────────────
  const syncSound = () => {
    const b = app.querySelector('[data-act=sound]')
    b.innerHTML = svg(sound ? I.sound : I.mute, 22)
    b.classList.toggle('on', sound)
    b.setAttribute('aria-pressed', String(sound))
  }
  const renderBadge = (pop) => {
    const b = $('bdg')
    const n = favs.size
    b.hidden = !n
    b.textContent = n > 99 ? '99+' : String(n)
    if (pop && !reduced) { b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop') }
  }
  const avgGroan = () => {
    const v = Object.values(rates).map(Number).filter((x) => x >= 1 && x <= 5)
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0
  }
  const renderStats = () => {
    const el = $('stats')
    if (!el.firstChild) {
      el.innerHTML = `<div class="st"><b><i style="background:var(--mus)"></i><em style="font-style:normal" data-el="sToday">0</em></b><span>heard today</span></div>
        <div class="st"><b><i style="background:var(--sky)"></i><em style="font-style:normal" data-el="sTotal">0</em></b><span>all-time</span></div>
        <div class="st"><b><i style="background:var(--tom)"></i><em style="font-style:normal" data-el="sAvg">–</em></b><span>avg groan</span></div>`
    }
    tween($('sToday'), day.n)
    tween($('sTotal'), total)
    const a = avgGroan()
    $('sAvg').innerHTML = a ? `${AVG.format(a)}<small> /5</small>` : '–'
  }

  const tagFor = (j) => ({ keeper: 'From your keepers', history: 'Told before', topic: 'Topic pick', sample: 'Example' }[j.src] || (day.n ? `Joke #${NUM.format(day.n)} today` : 'Fresh from the archive'))

  const renderStage = (anim) => {
    app.classList.toggle('nojoke', stage !== 'joke')
    if (stage === 'loading') {
      stageEl.innerHTML = `<article class="jc"><div class="jtag"><span class="pill">Warming up</span></div>
        <div class="sk" style="height:26px;width:92%;margin-top:18px"></div><div class="sk" style="height:26px;width:78%;margin-top:10px"></div><div class="sk" style="height:26px;width:52%;margin-top:10px"></div>
        <div class="pl"><div class="sk" style="height:56px;border-radius:18px"></div></div><div class="jact" style="height:44px"></div></article>`
      return
    }
    if (stage === 'error') {
      const canReplay = hist.length || favs.size
      stageEl.innerHTML = `<article class="jc${anim ? ' in' : ''}"><div class="jtag"><span class="pill">${/too many/i.test(errMsg) ? 'Slow down' : /connection|answer|long/i.test(errMsg) ? 'No signal' : 'Hiccup'}</span></div>
        <div class="jerr"><p><b>The joke didn't land.</b>${esc(errMsg)}.</p>
        <div class="row"><button class="btn pr" data-act="retry">${svg(I.retry, 18, 2.2)}Retry</button>${canReplay ? `<button class="btn ghost pr" data-act="replay">${svg(I.back, 18, 2.2)}Retell an old one</button>` : ''}</div></div></article>`
      return
    }
    const j = cur
    const fav = favs.has(j.id)
    const big = sizeFor(j.setup)
    const pbig = Math.min(big, sizeFor(j.punch) + 1)
    const showPunch = !j.punch || j.revealed
    stageEl.innerHTML = `<article class="jc${anim ? ' in' : ''}" data-el="jc">
      <div class="jtag"><span class="pill">${j.punch ? 'Setup' : 'One-liner'}</span><small>${esc(tagFor(j))}</small></div>
      <p class="setup" style="--fs:${big}px">${esc(j.setup)}</p>
      <div class="pl" data-el="pl">${j.punch
        ? (j.revealed ? `<div class="bub" style="--fs:${pbig}px">${esc(j.punch)}</div>` : `<button class="reveal pr" data-act="reveal">Reveal the punchline <span class="dr"><i></i><i></i><i></i></span></button>`)
        : ''}</div>
      <div class="jact">
        <button class="ib pr heart${fav ? ' on' : ''}" data-act="fav" aria-label="${fav ? 'Remove from keepers' : 'Keep this joke'}" aria-pressed="${fav}">${svg(I.heart, 24)}</button>
        <button class="ib pr" data-act="share" aria-label="Share joke">${svg(I.share, 22)}</button>
        <span class="sp"></span>
        <button class="ib pr nx" data-act="next" aria-label="Next joke">Next${svg(I.next, 20, 2.2)}</button>
      </div>
      ${showPunch && j.revealed ? '<div class="badum" aria-hidden="true">ba-dum<br>tss!</div>' : ''}
    </article>`
  }

  const renderMeter = (popBar) => {
    const el = $('meter')
    const r = cur && stage === 'joke' ? Number(rates[cur.id]) || 0 : 0
    const cols = ['#9fd2a8', '#f6d55c', '#f7a440', '#ee7a3c', 'var(--tom)']
    el.classList.toggle('off', !(cur && stage === 'joke'))
    el.innerHTML = `<div class="gm-hd"><h3 class="sh">Groan-o-meter</h3><b data-el="gmlab">${stage !== 'joke' ? 'Waiting for a joke' : r ? esc(GROANS[r - 1]) : (cur?.punch && !cur.revealed ? 'Reveal it first' : 'How bad was it?')}</b></div>
      <div class="gm" role="radiogroup" aria-label="Rate the groan">${GROANS.map((g, i) => `<button data-rate="${i + 1}" role="radio" aria-checked="${r === i + 1}" aria-label="${g}" class="${i < r ? 'on' : ''}${i + 1 === r && popBar ? ' peak' : ''}" style="--c:${cols[i]}"><i style="height:${30 + i * 17}%"></i></button>`).join('')}</div>
      <div class="gm-lb"><span>Chuckle</span><span>Full groan</span></div>`
    if (popBar && r && !reduced) { const b = $('gmlab'); b.classList.add('pop') }
  }

  const renderHist = () => {
    const el = $('hist')
    const rows = hist.filter((h) => h.id !== cur?.id).slice(0, 5)
    el.innerHTML = `<h3 class="sh">Recently told</h3>${rows.length
      ? `<ul class="rows">${rows.map((h) => `<li class="row1"><button class="rt" data-hist="${esc(h.id)}"><span>${esc(h.joke.replace(/\s+/g, ' '))}</span></button><button class="ib pr${favs.has(h.id) ? ' on' : ''}" data-hfav="${esc(h.id)}" aria-label="${favs.has(h.id) ? 'Remove from keepers' : 'Keep'}">${svg(I.heart, 20)}</button></li>`).join('')}</ul>`
      : '<p class="muted">Every joke you hear lands here, so the good ones never get away.</p>'}`
  }

  const renderAll = (anim) => { renderStage(anim); renderMeter(); renderHist(); renderStats() }

  // ── Actions ───────────────────────────────────────────────────────────────
  const show = (j, src, anim = true) => {
    const p = split(j.joke)
    cur = { id: j.id, joke: j.joke, setup: p.setup, punch: p.punch, revealed: false, src }
    stage = 'joke'
    if (!seen.includes(j.id)) {
      seen.push(j.id)
      if (src === 'random' || src === 'topic') {
        if (day.d !== today()) day = { d: today(), n: 0 }
        day.n++
        total++
      }
    }
    hist = [{ id: j.id, joke: j.joke }, ...hist.filter((h) => h.id !== j.id)].slice(0, 12)
    save()
    renderAll(anim)
    if (!p.punch) { const c = cur; later(() => stampBadum(c), 650) }
  }

  // Stamp for the joke that asked for it only: a quick "Another one" must not let the previous
  // joke's delayed stamp (and rimshot) land on the next, still-hidden punchline.
  const stampBadum = (forJoke) => {
    if (!forJoke || forJoke !== cur || stage !== 'joke' || (cur.punch && !cur.revealed)) return
    const jc = stageEl.querySelector('.jc')
    if (!jc || jc.classList.contains('out') || jc.classList.contains('outR') || jc.querySelector('.badum')) return
    const b = document.createElement('div')
    b.className = 'badum pop'
    b.setAttribute('aria-hidden', 'true')
    b.innerHTML = 'ba-dum<br>tss!'
    jc.appendChild(b)
    rimshot()
    const logo = $('logo')
    if (!reduced) { logo.classList.remove('wig'); void logo.offsetWidth; logo.classList.add('wig') }
  }

  const reveal = () => {
    if (!cur || !cur.punch || cur.revealed) return
    cur.revealed = true
    const pl = $('pl')
    const pbig = Math.min(sizeFor(cur.setup), sizeFor(cur.punch) + 1)
    pl.innerHTML = `<div class="bub pop" style="--fs:${pbig}px">${esc(cur.punch)}</div>`
    const c = cur
    later(() => stampBadum(c), 260)
    renderMeter()
  }

  const next = async (dir = 'out') => {
    if (busy) return
    busy = true
    const btn = app.querySelector('.cta .next')
    btn?.classList.toggle('spin')
    btn?.setAttribute('disabled', '')
    const jc = stageEl.querySelector('.jc')
    if (jc && stage === 'joke' && !reduced) { jc.classList.remove('in'); jc.classList.add(dir) }
    const p = prefetch || fetchRandom()
    prefetch = null
    const wait = new Promise((r) => later(r, reduced || stage !== 'joke' ? 0 : 230))
    let shownLoading = false
    const slow = later(() => { if (busy) { stage = 'loading'; shownLoading = true; renderStage() } }, 420)
    try {
      const [j] = await Promise.all([p, wait])
      clearTimeout(slow); timers.delete(slow)
      if (!alive) return
      const got = j || await fetchRandom()
      if (!alive) return
      show(got, 'random', true)
      startPrefetch()
    } catch (e) {
      clearTimeout(slow); timers.delete(slow)
      if (!alive) return
      stage = 'error'
      errMsg = String(e?.message || 'Network unavailable').replace(/\.$/, '')
      renderStage(!shownLoading)
      renderMeter()
    } finally {
      busy = false
      btn?.removeAttribute('disabled')
    }
  }

  const replayOld = () => {
    const pool = [...hist, ...[...favs.values()]].filter((h) => h.id !== cur?.id)
    if (!pool.length) return
    const j = pool[Math.floor(Math.random() * pool.length)]
    show(j, favs.has(j.id) ? 'keeper' : 'history')
  }

  const toggleFav = async (j, btn) => {
    if (!j) return
    const id = j.id
    if (favs.has(id)) {
      const old = favs.get(id)
      favs.delete(id)
      syncFavs(id)
      if (!(await sdel('fav:' + id))) { favs.set(id, old); syncFavs(id) }
      else toast('Removed from keepers')
      return
    }
    const rec = { id, joke: j.joke, at: Date.now() }
    if (rates[id]) rec.r = Number(rates[id])
    favs.set(id, rec)
    syncFavs(id, true)
    if (btn && !reduced) { btn.classList.remove('bump'); void btn.offsetWidth; btn.classList.add('bump'); burst(btn, ['#e8553e', '#ffc93e', '#4f9cc4', '#f7a440']) }
    if (!(await sput('fav:' + id, rec))) { favs.delete(id); syncFavs(id) }
    else if (favs.size === 1) toast('Saved — your first keeper')
  }
  // Update every heart for one joke without re-rendering the card.
  const syncFavs = (id, pop) => {
    const on = favs.has(id)
    if (cur?.id === id) {
      const h = stageEl.querySelector('[data-act=fav]')
      if (h) { h.classList.toggle('on', on); h.setAttribute('aria-pressed', String(on)); h.setAttribute('aria-label', on ? 'Remove from keepers' : 'Keep this joke') }
    }
    app.querySelectorAll(`[data-hfav="${CSS.escape(id)}"],[data-kfav="${CSS.escape(id)}"]`).forEach((b) => { b.classList.toggle('on', on); b.setAttribute('aria-label', on ? 'Remove from keepers' : 'Keep') })
    renderBadge(pop && on)
  }

  const rate = async (n) => {
    if (!cur || stage !== 'joke') return
    if (cur.punch && !cur.revealed) { reveal(); }
    const prev = Number(rates[cur.id]) || 0
    if (prev === n) { delete rates[cur.id] } else { delete rates[cur.id]; rates[cur.id] = n }
    save()
    renderMeter(prev !== n)
    renderStats()
    if (prev !== n && n === 5) { const top = $('meter').querySelector('[data-rate="5"]'); burst(top, ['#e8553e', '#ffc93e', '#f7a440', '#4f9cc4'], 16, 60); toast('Legendary groan. Dad is proud.') }
    const f = favs.get(cur.id)
    if (f) { const rec = { ...f }; if (rates[cur.id]) rec.r = rates[cur.id]; else delete rec.r; favs.set(cur.id, rec); await sput('fav:' + cur.id, rec) }
  }

  const share = async () => {
    if (!cur) return
    const text = cur.punch ? `${cur.setup}\n${cur.punch}` : cur.setup
    try {
      if (navigator.share) { await navigator.share({ text }); return }
    } catch (e) { if (e?.name === 'AbortError') return }
    try { await navigator.clipboard.writeText(text); toast('Copied — go ruin someone\'s day') } catch {
      toast("Couldn't copy on this device")
    }
  }

  // ── Sheets ────────────────────────────────────────────────────────────────
  let sheet = null
  let sheetRaf = 0
  const openSheet = (kind, title) => {
    closeSheet(true)
    const layer = document.createElement('div')
    layer.className = 'layer'
    layer.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="shd"><div class="grab"></div><div class="shrow"><h2>${esc(title)}</h2><button class="ib pr" data-sclose aria-label="Close">${svg(I.x, 22)}</button></div></div>
      <div class="sbody"></div></div>`
    app.appendChild(layer)
    const el = layer.querySelector('.sheet')
    sheet = { kind, layer, el, body: layer.querySelector('.sbody') }
    if (reduced) layer.classList.add('in')
    else sheetRaf = requestAnimationFrame(() => { sheetRaf = 0; layer.classList.add('in') })
    later(() => layer.classList.add('in'), 60) // headless / throttled rAF safety
    layer.addEventListener('click', (ev) => { if (ev.target === layer || ev.target.closest('[data-sclose]')) closeSheet() })
    const hd = layer.querySelector('.shd')
    let y0 = null, dy = 0
    hd.addEventListener('pointerdown', (ev) => { if (ev.target.closest('button')) return; y0 = ev.clientY; dy = 0; el.classList.add('drag'); try { hd.setPointerCapture(ev.pointerId) } catch {} })
    hd.addEventListener('pointermove', (ev) => { if (y0 == null) return; dy = Math.max(0, ev.clientY - y0); el.style.transform = `translateY(${dy}px)` })
    const end = () => { if (y0 == null) return; y0 = null; el.classList.remove('drag'); el.style.transform = ''; if (dy > 90) closeSheet() }
    hd.addEventListener('pointerup', end)
    hd.addEventListener('pointercancel', end)
    return sheet
  }
  const closeSheet = (instant) => {
    if (!sheet) return
    const s = sheet
    sheet = null
    if (instant || reduced) { s.layer.remove(); return }
    s.layer.classList.remove('in')
    later(() => s.layer.remove(), 320)
  }

  const keeperItem = (f) => {
    const p = split(f.joke)
    const r = Number(f.r || rates[f.id]) || 0
    return `<li class="ki" data-kid="${esc(f.id)}"><p class="ks">${esc(p.setup)}</p>${p.punch ? `<p class="kp">${esc(p.punch)}</p>` : ''}
      <div class="kf"><small>${f.sample ? '<span class="ex">Example</span>' : ''}${r ? `<span class="mini" aria-label="Groan ${r} of 5">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= r ? 'on' : ''}" style="height:${4 + i * 1.6}px"></i>`).join('')}</span>${esc(GROANS[r - 1])}` : (f.at && !f.sample ? `Kept ${esc(DATE.format(new Date(f.at)))}` : '')}</small>
      <button class="tell pr" data-tell="${esc(f.id)}">Tell it</button><button class="ib pr on" data-kfav="${esc(f.id)}" aria-label="Remove from keepers">${svg(I.heart, 20)}</button></div></li>`
  }

  const renderKeepers = () => {
    if (!sheet || sheet.kind !== 'keepers') return
    const list = [...favs.values()].sort((a, b) => (b.at || 0) - (a.at || 0))
    const samples = list.filter((f) => f.sample).length
    sheet.layer.querySelector('.shrow h2').textContent = list.length ? `Keepers · ${list.length}` : 'Keepers'
    if (!list.length) {
      sheet.body.innerHTML = `<div class="empty"><div class="art">${svg(STACHE, 58)}</div><div class="big">No keepers yet</div>
        <p>Tap the heart on any joke worth retelling at dinner. They stay here, ready for the next awkward silence.</p>
        <button class="btn pr" data-act="samples">Try three examples</button></div>`
      return
    }
    sheet.body.innerHTML = `${samples ? `<div class="shead"><span>${samples} example${samples > 1 ? 's' : ''} included</span><button class="link" data-act="rmsamples">Remove examples</button></div>` : ''}
      <ul class="kl">${list.map(keeperItem).join('')}</ul>`
  }
  const openKeepers = () => { openSheet('keepers', 'Keepers'); renderKeepers() }

  let sampling = false
  const addSamples = async () => {
    if (sampling) return
    sampling = true
    const btn = sheet?.body.querySelector('[data-act=samples]')
    if (btn) { btn.setAttribute('disabled', ''); btn.textContent = 'Fetching three classics…' }
    let added = 0, failed = 0
    await Promise.all(SAMPLES.map(async (id, i) => {
      try {
        const j = asJoke(await get(API + 'j/' + id, 300))
        if (!j || favs.has(j.id)) return
        const rec = { id: j.id, joke: j.joke, at: Date.now() - i * 1000, sample: true }
        favs.set(j.id, rec)
        if (await sput('fav:' + j.id, rec)) added++
        else favs.delete(j.id)
      } catch { failed++ }
    }))
    sampling = false
    if (!alive) return
    renderBadge(added > 0)
    renderKeepers()
    renderHist()
    if (cur) syncFavs(cur.id)
    if (!added) toast(failed ? "Couldn't reach the joke server — try again" : 'Examples already in your keepers')
  }
  const removeSamples = async () => {
    const ids = [...favs.values()].filter((f) => f.sample).map((f) => f.id)
    for (const id of ids) { if (await sdel('fav:' + id)) favs.delete(id) }
    renderBadge()
    renderKeepers()
    renderHist()
    if (cur) syncFavs(cur.id)
    toast('Examples removed')
  }

  // Topic search sheet
  let topicSeq = 0
  const openTopics = (term) => {
    const s = openSheet('topics', 'Find a joke')
    s.body.innerHTML = `<form class="sform"><label>${svg(I.search, 18)}<input type="search" enterkeyhint="search" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Any word — tacos, socks…" aria-label="Topic"></label><button class="btn pr" type="submit">Find</button></form>
      <div class="chips">${TOPICS.slice(0, 10).map((t) => `<button class="chip pr" data-topic="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>
      <div class="sres" data-el="sres"></div>`
    const input = s.body.querySelector('input')
    s.body.querySelector('form').addEventListener('submit', (ev) => { ev.preventDefault(); const v = input.value.trim(); if (v) { input.blur(); searchTopic(v, 1) } })
    if (term) { input.value = term; searchTopic(term, 1) }
    else s.body.querySelector('[data-el=sres]').innerHTML = '<p class="muted" style="text-align:center;padding:18px 8px">Pick a topic or type any word — the archive has hundreds of groaners.</p>'
  }
  const searchTopic = async (term, page, more) => {
    if (!sheet || sheet.kind !== 'topics') return
    const seq = ++topicSeq
    const res = sheet.body.querySelector('[data-el=sres]')
    const input = sheet.body.querySelector('input')
    if (input && !more) input.value = term
    sheet.body.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.topic === term.toLowerCase()))
    if (!more) res.innerHTML = '<div class="ssk"></div><div class="ssk" style="opacity:.7"></div><div class="ssk" style="opacity:.45"></div>'
    else { const m = res.querySelector('[data-act=more]'); if (m) { m.setAttribute('disabled', ''); m.textContent = 'Loading…' } }
    try {
      const d = await get(`${API}search?term=${encodeURIComponent(term)}&limit=20&page=${page}`, 300)
      if (seq !== topicSeq || !sheet || sheet.kind !== 'topics') return
      const rows = (Array.isArray(d.results) ? d.results : []).map(asJoke).filter(Boolean)
      const totalN = Number(d.total_jokes) || rows.length
      if (!more && !rows.length) {
        res.innerHTML = `<div class="empty"><div class="big" style="font-size:20px">Nothing about “${esc(term)}”</div><p>Even dads have limits. Try a broader word, or one of the topics above.</p></div>`
        return
      }
      const html = rows.map((j) => ({ ...j, at: 0 })).map((j) => {
        const p = split(j.joke)
        const on = favs.has(j.id)
        return `<li class="ki" data-kid="${esc(j.id)}"><p class="ks">${esc(p.setup)}</p>${p.punch ? `<p class="kp">${esc(p.punch)}</p>` : ''}
          <div class="kf"><small></small><button class="tell pr" data-ttell="${esc(j.id)}">Tell it</button><button class="ib pr${on ? ' on' : ''}" data-kfav="${esc(j.id)}" aria-label="${on ? 'Remove from keepers' : 'Keep'}">${svg(I.heart, 20)}</button></div></li>`
      }).join('')
      topicCache = more ? [...topicCache, ...rows] : rows
      const hasMore = Number(d.next_page) > Number(d.current_page) && Number(d.current_page) < Number(d.total_pages)
      if (!more) res.innerHTML = `<div class="shead"><span>${NUM.format(totalN)} joke${totalN === 1 ? '' : 's'} about “${esc(term)}”</span><button class="link" data-act="tpick">Surprise me</button></div><ul class="kl">${html}</ul>`
      else res.querySelector('.kl').insertAdjacentHTML('beforeend', html)
      res.querySelector('[data-act=more]')?.remove()
      if (hasMore) res.insertAdjacentHTML('beforeend', `<div style="text-align:center;margin-top:12px"><button class="btn ghost pr" data-act="more" data-term="${esc(term)}" data-page="${Number(d.current_page) + 1}">More jokes</button></div>`)
    } catch (e) {
      if (seq !== topicSeq || !sheet) return
      const msg = esc(String(e?.message || 'Network unavailable').replace(/\.$/, ''))
      if (more) { const m = res.querySelector('[data-act=more]'); if (m) { m.removeAttribute('disabled'); m.textContent = 'Retry' } toast(String(e?.message || 'Network unavailable')); return }
      res.innerHTML = `<div class="serr"><p><b>Couldn't search.</b> ${msg}.</p><button class="btn pr" data-act="tretry" data-term="${esc(term)}">${svg(I.retry, 18, 2.2)}Retry</button></div>`
    }
  }
  let topicCache = []

  // ── Events ────────────────────────────────────────────────────────────────
  app.addEventListener('click', (ev) => {
    const t = ev.target.closest('button')
    if (!t || !app.contains(t)) return
    const act = t.dataset.act
    if (act === 'next') return next()
    if (act === 'reveal') return reveal()
    if (act === 'retry') { stage = 'loading'; renderStage(); return next() }
    if (act === 'replay') return replayOld()
    if (act === 'fav') return toggleFav(cur, t)
    if (act === 'share') return share()
    if (act === 'keepers') return openKeepers()
    if (act === 'topics') return openTopics()
    if (act === 'samples') return addSamples()
    if (act === 'rmsamples') return removeSamples()
    if (act === 'sound') { sound = !sound; save(); syncSound(); toast(sound ? 'Rimshot on — ba-dum-tss' : 'Rimshot off'); if (sound) rimshot(); return }
    if (act === 'tpick') { const pool = topicCache.filter((j) => j.id !== cur?.id); if (pool.length) { closeSheet(); show(pool[Math.floor(Math.random() * pool.length)], 'topic'); startPrefetch() } return }
    if (act === 'more') return searchTopic(t.dataset.term, Number(t.dataset.page), true)
    if (act === 'tretry') return searchTopic(t.dataset.term, 1)
    if (t.dataset.rate) return rate(Number(t.dataset.rate))
    if (t.dataset.topic) { if (sheet?.kind === 'topics') return searchTopic(t.dataset.topic, 1); return openTopics(t.dataset.topic) }
    if (t.dataset.hist) { const h = hist.find((x) => x.id === t.dataset.hist); if (h) { show(h, favs.has(h.id) ? 'keeper' : 'history'); scrollEl.scrollTo?.({ top: 0, behavior: reduced ? 'auto' : 'smooth' }) } return }
    if (t.dataset.hfav) { const h = hist.find((x) => x.id === t.dataset.hfav); return toggleFav(h, t) }
    if (t.dataset.tell) { const f = favs.get(t.dataset.tell); if (f) { closeSheet(); show(f, 'keeper'); scrollEl.scrollTop = 0 } return }
    if (t.dataset.ttell) { const j = topicCache.find((x) => x.id === t.dataset.ttell); if (j) { closeSheet(); show(j, 'topic'); scrollEl.scrollTop = 0; startPrefetch() } return }
    if (t.dataset.kfav) {
      const id = t.dataset.kfav
      const j = favs.get(id) || topicCache.find((x) => x.id === id) || hist.find((x) => x.id === id)
      if (sheet?.kind === 'keepers' && favs.has(id)) {
        const li = t.closest('.ki')
        if (li && !reduced) { li.classList.add('gone'); later(() => { toggleFav(j).then(() => renderKeepers()) }, 260) } else toggleFav(j).then(() => renderKeepers())
        return
      }
      return toggleFav(j, t)
    }
  })

  // Swipe the card sideways for the next joke (the deck follows the finger).
  let sx = null, sy = 0, dragging = false
  stageEl.addEventListener('touchstart', (ev) => {
    if (ev.touches.length !== 1 || stage !== 'joke' || busy || ev.target.closest('button')) { sx = null; return }
    sx = ev.touches[0].clientX; sy = ev.touches[0].clientY; dragging = false
  }, { passive: true })
  stageEl.addEventListener('touchmove', (ev) => {
    if (sx == null) return
    const dx = ev.touches[0].clientX - sx, dy = ev.touches[0].clientY - sy
    if (!dragging && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.4) dragging = true
    if (!dragging) return
    const jc = stageEl.querySelector('.jc')
    if (jc) { jc.classList.add('drag'); jc.style.transform = `translateX(${dx}px) rotate(${dx / 22}deg)` }
  }, { passive: true })
  const touchEnd = (ev) => {
    if (sx == null) return
    const t = ev.changedTouches[0]
    const dx = t.clientX - sx
    sx = null
    const jc = stageEl.querySelector('.jc')
    if (!jc || !dragging) return
    dragging = false
    jc.classList.remove('drag')
    jc.style.transform = ''
    if (Math.abs(dx) > 80) next(dx > 0 ? 'outR' : 'out')
  }
  stageEl.addEventListener('touchend', touchEnd, { passive: true })
  stageEl.addEventListener('touchcancel', touchEnd, { passive: true })

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  ctx.onPause?.(() => {
    app.classList.add('parked')
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
    finishTweens()
    try { actx?.suspend() } catch {}
  })
  ctx.onResume?.(() => {
    app.classList.remove('parked')
    if (day.d !== today()) { day = { d: today(), n: 0 }; save(); renderStats() }
    if (stage === 'error' && !busy) next()
  })
  ctx.onCleanup?.(() => {
    alive = false
    if (raf) cancelAnimationFrame(raf)
    if (sheetRaf) cancelAnimationFrame(sheetRaf)
    tweens.clear()
    timers.forEach(clearTimeout); timers.clear()
    clearTimeout(toastT)
    try { actx?.close() } catch {}
    try { offTheme?.() } catch {}
  })

  // ── Boot ──────────────────────────────────────────────────────────────────
  syncSound()
  renderStats()
  renderStage() // skeleton before any await
  renderMeter()
  renderHist()
  const storeP = (async () => {
    try {
      const rows = await ctx.store.list()
      for (const r of rows || []) {
        const k = String(r.key || '')
        const v = r.value
        if (k.startsWith('fav:') && v && typeof v.id === 'string' && typeof v.joke === 'string') favs.set(v.id, v)
      }
    } catch { /* keepers unavailable offline; jokes still load */ }
    if (!alive) return
    renderBadge()
    renderHist()
    if (cur) syncFavs(cur.id)
  })()
  const firstP = (async () => {
    try {
      const j = await fetchRandom()
      if (!alive) return
      show(j, 'random', true)
      startPrefetch()
    } catch (e) {
      if (!alive) return
      stage = 'error'
      errMsg = String(e?.message || 'Network unavailable').replace(/\.$/, '')
      await storeP
      if (!alive) return
      renderStage(true)
      renderMeter()
    }
  })()
  await Promise.all([storeP, firstP])
}
