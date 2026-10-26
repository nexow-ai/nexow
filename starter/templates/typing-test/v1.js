// nexow:mobile-ready
// Typing Speed — a WPM and accuracy test with a live speed gauge and a history of your runs.
// Two kinds of test: timed Words (15 / 30 / 60 s, 200 common English words) and untimed
// Passages (opening lines of public-domain classics). Live gauge, countdown and accuracy
// while you type; a result card with net and raw WPM, accuracy, consistency, a per-second
// speed line and the keys you missed; a progress chart, personal bests per test kind,
// "keys you miss most" and a tappable history (detail sheet, delete, clear all).
// First launch: example results (clearly marked, hideable, never stored) and a one-tap
// "Watch a demo" that types a 15-second test by itself.
//
// STORAGE
//   ctx.store 'run:<id>' -> { id, t, mode:'words'|'passage', dur, secs, wpm, raw, acc, cons,
//                            ok, bad, keys, src, series:[cumulative wpm per second],
//                            errs:[errors per second], miss:{ char: n } }   one key per test
//   ctx.state { mode, dur, hideEx }   UI prefs only
// Fully local: no network.

const WORDS = ('the be of and a to in he have it that for they with as not on she at by this we you do but from or ' +
  'which one would all will there say who make when can more if no man out other so what time up go about than into ' +
  'could state only new year some take come these know see use get like then first any work now may such give over ' +
  'think most even find day also after way many must look before great back through long where much should well people ' +
  'down own just because good each those feel seem how high too place little world very still nation hand old life ' +
  'tell write become here show house both between need mean call develop under last right move thing general school ' +
  'never same another begin while number part turn real leave might want point form off child few small since against ' +
  'ask late home interest large person end open public follow during present without again hold govern around possible ' +
  'head consider word program problem however lead system set order eye plan run keep face fact group play stand ' +
  'increase early course change help line city put close case force meet once water upon war build hear light unite ' +
  'live every country bring center let side try provide continue name certain power pay result question study woman ' +
  'member until far night always service away report something company week church toward start social room figure ' +
  'nature though young less enough almost read include president nothing yet better big boy cost business value second ' +
  'why clear expect family complete act sense mind experience art next near direct car law industry important girl god ' +
  'several matter usual rather per often kind among white reason action return foot care simple within love human along').split(' ')

const PASSAGES = [
  { src: 'Pride and Prejudice', by: 'Jane Austen', text: 'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.' },
  { src: 'A Tale of Two Cities', by: 'Charles Dickens', text: 'It was the best of times, it was the worst of times, it was the age of wisdom, it was the age of foolishness, it was the epoch of belief, it was the epoch of incredulity.' },
  { src: 'Moby-Dick', by: 'Herman Melville', text: 'Call me Ishmael. Some years ago, never mind how long precisely, having little or no money in my purse, and nothing particular to interest me on shore, I thought I would sail about a little and see the watery part of the world.' },
  { src: 'Walden', by: 'Henry David Thoreau', text: 'I went to the woods because I wished to live deliberately, to front only the essential facts of life, and see if I could not learn what it had to teach, and not, when I came to die, discover that I had not lived.' },
  { src: 'The Gettysburg Address', by: 'Abraham Lincoln', text: 'Four score and seven years ago our fathers brought forth on this continent, a new nation, conceived in Liberty, and dedicated to the proposition that all men are created equal.' },
  { src: "Alice's Adventures in Wonderland", by: 'Lewis Carroll', text: 'Alice was beginning to get very tired of sitting by her sister on the bank, and of having nothing to do: once or twice she had peeped into the book her sister was reading, but it had no pictures or conversations in it.' },
  { src: 'Peter Pan', by: 'J. M. Barrie', text: 'All children, except one, grow up. They soon know that they will grow up, and the way Wendy knew was this.' },
  { src: 'The Great Gatsby', by: 'F. Scott Fitzgerald', text: "In my younger and more vulnerable years my father gave me some advice that I've been turning over in my mind ever since." },
  { src: 'As You Like It', by: 'William Shakespeare', text: "All the world's a stage, and all the men and women merely players; they have their exits and their entrances, and one man in his time plays many parts." },
  { src: 'Anna Karenina', by: 'Leo Tolstoy', text: 'Happy families are all alike; every unhappy family is unhappy in its own way.' },
  { src: 'A Scandal in Bohemia', by: 'Arthur Conan Doyle', text: 'To Sherlock Holmes she is always the woman. I have seldom heard him mention her under any other name.' },
  { src: 'The Metamorphosis', by: 'Franz Kafka', text: 'One morning, when Gregor Samsa woke from troubled dreams, he found himself transformed in his bed into a horrible vermin.' }
]

const DURS = [15, 30, 60]
const PASSAGE_CAP = 300   // an untimed passage still stops after five minutes

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('ty')
  root.innerHTML = ''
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
  let pal = {}
  function applyVars() {
    const dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const ac = dark ? '#e879f9' : '#c026d3'
    const ac2 = dark ? '#fb923c' : '#f97316'
    const err = hexRgb(c.down) ? c.down : dark ? '#f87171' : '#dc2626'
    const bg = dark ? mix(bg0, '#a21caf', 0.045) : mix('#ffffff', '#c026d3', 0.028)
    pal = { ac, ac2, err, tx, dark }
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg0, '#ffffff', 0.06) : '#ffffff',
      '--sf2': dark ? mix(bg0, '#ffffff', 0.105) : mix('#ffffff', '#86198f', 0.06),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.45),
      '--faint': mix(tx, bg, 0.68),
      '--hair': dark ? mix(bg0, tx, 0.13) : mix(bg0, tx, 0.08),
      '--track': dark ? mix(bg0, tx, 0.15) : mix('#ffffff', '#86198f', 0.1),
      '--ac': ac,
      '--ac2': ac2,
      '--acd': dark ? '#a21caf' : ac,
      '--acd2': dark ? '#c2410c' : ac2,
      '--up': dark ? '#4ade80' : '#15803d',
      '--err': err,
      '--ac-soft': dark ? mix(bg0, ac, 0.2) : mix('#ffffff', ac, 0.12),
      '--err-soft': dark ? mix(bg0, err, 0.28) : mix('#ffffff', err, 0.16),
      '--shadow': dark ? 'none' : '0 1px 2px rgba(80,10,80,.05), 0 8px 22px rgba(80,10,80,.07)',
      '--border': dark ? `1px solid ${mix(bg0, tx, 0.12)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.58)' : 'rgba(40,6,40,.3)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── formats ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC, { maximumFractionDigits: 0 })
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const fmtDay = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const fmtFull = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const clock = (s) => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
  const dayStart = (t) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }
  function when(t) {
    const d0 = dayStart(Date.now()), d = dayStart(t)
    const day = d === d0 ? 'Today' : d === d0 - 864e5 || Math.round((d0 - d) / 864e5) === 1 ? 'Yesterday' : fmtDay.format(t)
    return `${day} · ${fmtTime.format(t)}`
  }
  const span = (s) => s >= 60 ? `${Math.floor(s / 60)} min${s % 60 >= 30 ? ' 30 s' : ''}` : `${Math.round(s)} s`
  const totalTime = (s) => s >= 3600 ? `${(s / 3600).toFixed(1)} h` : s >= 60 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`
  const catOf = (r) => r.mode === 'passage' ? 'p' : 'w' + r.dur
  const catLabel = (k) => k === 'p' ? 'Passage' : `Words · ${k.slice(1)} s`
  const keyLabel = (c) => c === ' ' ? 'space' : c

  // ───────────────────────── icons ─────────────────────────
  const svg = (p, w = 2.2) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`
  const I = {
    restart: svg('<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4.5v4h4"/>'),
    shuffle: svg('<path d="M4 7h3.5c4 0 5 10 9 10H20"/><path d="M4 17h3.5c1.6 0 2.7-1.6 3.6-3.4M13 10.4C13.9 8.6 15 7 16.5 7H20"/><path d="M17.5 4.5L20 7l-2.5 2.5M17.5 14.5L20 17l-2.5 2.5"/>'),
    play: svg('<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>', 1.6),
    keys: svg('<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6 9.5h.01M9.5 9.5h.01M13 9.5h.01M16.5 9.5h.01M6.5 13h.01M17.5 13h.01M9 15h6"/>'),
    close: svg('<path d="M6 6l12 12M18 6L6 18"/>', 2.4),
    trash: svg('<path d="M4.5 7h15M10 11v6M14 11v6M6 7l1 12.5h10L18 7M9 7V4.5h6V7"/>'),
    star: '<svg class="ic star" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 3.2l2.7 5.5 6 .9-4.35 4.25 1 6L12 17l-5.35 2.85 1-6L3.3 9.6l6-.9z"/></svg>',
    bolt: svg('<path d="M13 2.5L4.5 13.5H11l-1 8 8.5-11H12z" fill="currentColor" stroke-width="1.4"/>', 1.4)
  }

  // ───────────────────────── DOM shell ─────────────────────────
  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Rounded", "SF Pro Display", Inter, system-ui, sans-serif'
  const MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace'
  const LH = 34
  const style = document.createElement('style')
  style.textContent = `
#root.ty{overflow:hidden!important;padding-bottom:0!important}
#root #ty-app{position:relative;height:100%;min-height:0;width:100%;display:flex;flex-direction:column;overflow:hidden!important;font-family:${FONT};color:var(--tx);background:var(--bg);font-variant-numeric:tabular-nums;-webkit-tap-highlight-color:transparent;-webkit-font-smoothing:antialiased}
#root #ty-app *{max-width:none!important;box-sizing:border-box}
#root #ty-app svg,#root #ty-app canvas{max-height:none!important;max-width:none!important}
#ty-app button{min-height:0;min-width:0;font:inherit;font-size:inherit;overflow-wrap:normal;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;touch-action:manipulation;-webkit-user-select:none;user-select:none}
#ty-app h1,#ty-app h2,#ty-app h3,#ty-app p,#ty-app label{overflow-wrap:normal;margin:0}
#root #ty-app [role=dialog]{max-width:none!important;max-height:90%!important;overflow:hidden}
#ty-app .ic{width:22px;height:22px;display:block;flex:none}
#ty-app .sc{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#ty-app .hd{display:flex;align-items:center;gap:12px;padding:4px 2px 12px}
#ty-app .logo{width:42px;height:42px;border-radius:13px;flex:none;display:grid;place-items:center;color:#fff;background:linear-gradient(135deg,var(--acd),var(--acd2));box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 32%,transparent)}
#ty-app .hd .t{flex:1;min-width:0}
#ty-app h1{font-size:25px;line-height:1.1;font-weight:800;letter-spacing:-.025em;white-space:nowrap}
#ty-app .hd .s{font-size:13.5px;color:var(--mu);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ty-app .hd .s b{color:var(--tx);font-weight:700}
#ty-app .card{background:var(--sf);border:var(--border);box-shadow:var(--shadow);border-radius:24px;padding:14px}
#ty-app .hero{padding:12px 14px 12px;position:relative}
#ty-app .opts{display:flex;gap:8px;align-items:center;transition:opacity .25s}
#ty-app .running .opts,#ty-app .running .foot .demo{opacity:.35;pointer-events:none}
#ty-app .segc{display:flex;padding:3px;border-radius:13px;background:var(--sf2);gap:2px;flex:none}
#ty-app .segc button{height:34px;padding:0 12px;border-radius:10px;font-size:14px;font-weight:700;color:var(--mu);white-space:nowrap;transition:background .2s,color .2s,transform .15s}
#ty-app .segc button:active{transform:scale(.94)}
#ty-app .segc button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#ty-app .segc.d button{padding:0 9px;min-width:38px}
#ty-app .segc.d button.on{color:var(--ac)}
#ty-app .opts .grow{flex:1}
#ty-app .gauge{display:flex;align-items:center;gap:6px;margin:10px 0 6px}
#ty-app .gw{position:relative;width:172px;height:104px;flex:none}
#ty-app .gw svg{width:172px;height:104px;display:block;overflow:visible}
#ty-app .gw .trk{stroke:var(--track)}
#ty-app .gw .val{transition:stroke-dasharray .35s cubic-bezier(.2,.8,.2,1)}
#ty-app .gw .tk{stroke:var(--faint)}
#ty-app .gw text{fill:var(--mu);font-size:9.5px;font-weight:700;font-family:${FONT}}
#ty-app .gw .pb{fill:var(--sf);stroke:var(--ac);stroke-width:2.4}
#ty-app .gnum{position:absolute;left:0;right:0;bottom:2px;text-align:center;line-height:1}
#ty-app .gnum b{display:block;font-size:38px;font-weight:800;letter-spacing:-.04em}
#ty-app .gnum small{display:block;font-size:11px;font-weight:700;letter-spacing:.12em;color:var(--mu);margin-top:2px}
#ty-app .mini{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}
#ty-app .mini > div{display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding:6px 10px;border-radius:12px;background:var(--sf2)}
#ty-app .mini span{font-size:11.5px;font-weight:700;color:var(--mu);text-transform:uppercase;letter-spacing:.05em;white-space:nowrap}
#ty-app .mini b{font-size:18px;font-weight:800;white-space:nowrap;letter-spacing:-.01em}
#ty-app .mini .tm b{color:var(--ac)}
#ty-app .win{position:relative;height:${LH * 3 + 22}px;border-radius:18px;background:var(--bg);border:1px solid var(--hair);overflow:hidden;margin-top:6px;touch-action:manipulation}
#ty-app .win .clip{position:absolute;left:14px;right:12px;top:11px;height:${LH * 3}px;overflow:hidden}
#ty-app .txt{position:relative;font-family:${MONO};font-size:19.5px;line-height:${LH}px;letter-spacing:-.01em;color:var(--faint);transition:transform .22s cubic-bezier(.2,.8,.2,1);white-space:normal;word-break:normal;overflow-wrap:normal}
#ty-app .txt .w{white-space:nowrap}
#ty-app .txt i{font-style:normal;border-radius:3px}
#ty-app .txt i.k{color:var(--tx)}
#ty-app .txt i.x{color:var(--err);background:var(--err-soft)}
#ty-app .txt i.sp.x{box-shadow:inset 0 -2px 0 var(--err)}
#ty-app .caret{position:absolute;left:0;top:0;width:2.5px;height:25px;border-radius:2px;background:var(--ac);box-shadow:0 0 10px color-mix(in srgb,var(--ac) 70%,transparent);transition:transform .09s linear;pointer-events:none}
#ty-app .idle .caret{animation:ty-blink 1.05s steps(1) infinite}
#ty-app .win .bar{position:absolute;left:0;bottom:0;height:3px;width:100%;background:linear-gradient(90deg,var(--ac),var(--ac2));transform-origin:0 50%;transform:scaleX(0);transition:transform .2s linear}
#ty-app .win textarea{position:absolute;inset:0;width:100%;height:100%;opacity:0;z-index:3;resize:none;border:0;padding:0;margin:0;font-size:16px;color:transparent;background:transparent;caret-color:transparent;outline:none;min-height:0}
#ty-app .ov{position:absolute;inset:0;z-index:2;display:grid;place-items:center;pointer-events:none;background:color-mix(in srgb,var(--bg) 52%,transparent);-webkit-backdrop-filter:blur(3.5px);backdrop-filter:blur(3.5px);transition:opacity .25s}
#ty-app .ov span{display:flex;align-items:center;gap:8px;padding:11px 16px;border-radius:999px;background:var(--tx);color:var(--bg);font-size:15px;font-weight:700;box-shadow:0 8px 20px rgba(0,0,0,.18);white-space:nowrap}
#ty-app .ov span .ic{width:20px;height:20px}
#ty-app .win.focus .ov,#ty-app .win.auto .ov{opacity:0}
#ty-app .foot{display:flex;align-items:center;gap:8px;margin-top:10px;min-height:44px}
#ty-app .foot .src{flex:1;min-width:0;font-size:13px;color:var(--mu);line-height:1.3;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
#ty-app .foot .src b{color:var(--tx);font-weight:700}
#ty-app .ib{width:44px;height:44px;border-radius:14px;display:grid;place-items:center;background:var(--sf2);color:var(--tx);flex:none;transition:transform .15s}
#ty-app .ib:active{transform:scale(.9)}
#ty-app .demo{display:flex;align-items:center;gap:6px;height:44px;padding:0 14px 0 12px;border-radius:14px;font-size:14.5px;font-weight:700;color:var(--ac);background:var(--ac-soft);white-space:nowrap;transition:transform .15s}
#ty-app .demo .ic{width:16px;height:16px}
#ty-app .demo:active{transform:scale(.95)}
#ty-app .tag{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:999px;font-size:12px;font-weight:800;letter-spacing:.02em;white-space:nowrap;background:var(--ac-soft);color:var(--ac)}
#ty-app .tag.gold{background:linear-gradient(90deg,var(--acd),var(--acd2));color:#fff}
#ty-app .tag.mu{background:var(--sf2);color:var(--mu)}
#ty-app .tag .ic{width:13px;height:13px}
#ty-app .after{transition:opacity .3s}
#ty-app.typing .after{opacity:.28;pointer-events:none}
#ty-app .res{margin-top:12px;overflow:hidden;position:relative}
#ty-app .res.in{animation:ty-in .5s cubic-bezier(.2,.8,.2,1) both}
#ty-app .rtop{display:flex;align-items:center;gap:8px;justify-content:space-between}
#ty-app .rtop .k{font-size:13px;font-weight:700;color:var(--mu);white-space:nowrap}
#ty-app .big{display:flex;align-items:flex-end;gap:10px;margin:8px 0 2px}
#ty-app .big b{font-size:64px;line-height:.9;font-weight:850;letter-spacing:-.05em;background:linear-gradient(120deg,var(--ac),var(--ac2));-webkit-background-clip:text;background-clip:text;color:transparent}
#ty-app .big span{font-size:15px;font-weight:800;color:var(--mu);padding-bottom:6px;letter-spacing:.08em}
#ty-app .big em{margin-left:auto;font-style:normal;font-size:13.5px;font-weight:700;padding:5px 9px;border-radius:10px;background:var(--sf2);color:var(--mu);white-space:nowrap;margin-bottom:4px}
#ty-app .big em.up{color:var(--up);background:color-mix(in srgb,#22c55e 14%,transparent)}
#ty-app .tri{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:12px 0 10px}
#ty-app .tri div{padding:9px 10px;border-radius:14px;background:var(--sf2);min-width:0}
#ty-app .tri span{display:block;font-size:11px;font-weight:700;color:var(--mu);text-transform:uppercase;letter-spacing:.05em;white-space:nowrap}
#ty-app .tri b{display:block;font-size:20px;font-weight:800;margin-top:2px;white-space:nowrap}
#ty-app .line{display:block;width:100%}
#ty-app .meta{font-size:13px;color:var(--mu);margin-top:4px}
#ty-app .missed{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;align-items:center}
#ty-app .missed > span{font-size:12.5px;color:var(--mu);font-weight:600;margin-right:2px}
#ty-app .kc{display:inline-flex;align-items:center;gap:5px;height:30px;padding:0 9px;border-radius:9px;background:var(--sf);border:1px solid var(--hair);box-shadow:0 2px 0 var(--hair);font-family:${MONO};font-size:14px;font-weight:700;white-space:nowrap}
#ty-app .kc.ok{font-family:${FONT};font-size:13.5px;color:var(--ac)}
#ty-app .kc small{font-family:${FONT};font-size:11.5px;color:var(--err);font-weight:800}
#ty-app .btns{display:flex;gap:8px;margin-top:14px}
#ty-app .btn{flex:1;display:flex;align-items:center;justify-content:center;gap:8px;min-height:50px;border-radius:16px;font-size:16px;font-weight:750;transition:transform .15s,opacity .2s;white-space:nowrap}
#ty-app .btn:active{transform:scale(.97)}
#ty-app .btn.pri{background:linear-gradient(120deg,var(--acd),color-mix(in srgb,var(--acd) 65%,var(--acd2)));color:#fff;box-shadow:0 8px 18px color-mix(in srgb,var(--ac) 28%,transparent)}
#ty-app .btn.sec{background:var(--sf2);color:var(--tx)}
#ty-app .btn.danger{background:color-mix(in srgb,var(--err) 13%,transparent);color:var(--err)}
#ty-app .btn .ic{width:19px;height:19px}
#ty-app .h2{display:flex;align-items:center;justify-content:space-between;margin:20px 4px 8px;min-height:32px}
#ty-app .h2 h2{font-size:13px;font-weight:800;color:var(--mu);text-transform:uppercase;letter-spacing:.07em}
#ty-app .h2 button{font-size:14px;font-weight:700;color:var(--ac);height:32px;padding:0 4px}
#ty-app .exb{display:flex;align-items:center;gap:10px;padding:10px 10px 10px 12px;border-radius:16px;background:var(--ac-soft);margin-bottom:12px}
#ty-app .exb p{flex:1;min-width:0;font-size:13.5px;line-height:1.35;color:var(--tx)}
#ty-app .exb p b{color:var(--ac)}
#ty-app .exb button{flex:none;height:36px;padding:0 12px;border-radius:11px;background:var(--sf);font-size:14px;font-weight:700;color:var(--ac);white-space:nowrap}
#ty-app .tiles{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px}
#ty-app .tile{padding:10px 12px;border-radius:16px;background:var(--sf2);min-width:0}
#ty-app .tile span{display:block;font-size:11.5px;font-weight:700;color:var(--mu);text-transform:uppercase;letter-spacing:.05em;white-space:nowrap}
#ty-app .tile b{display:flex;align-items:baseline;gap:4px;font-size:23px;font-weight:800;margin-top:2px;white-space:nowrap;letter-spacing:-.02em}
#ty-app .tile b small{font-size:12.5px;font-weight:700;color:var(--mu);letter-spacing:0}
#ty-app .tile em{display:block;font-style:normal;font-size:12px;color:var(--mu);margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ty-app .chart{position:relative}
#ty-app .lg{display:flex;justify-content:space-between;font-size:11.5px;color:var(--mu);font-weight:600;margin-top:2px;padding:0 2px}
#ty-app .pbs{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:10px}
#ty-app .pbs div{padding:8px 6px;border-radius:13px;border:1px solid var(--hair);text-align:center;min-width:0}
#ty-app .pbs span{display:block;font-size:11px;font-weight:700;color:var(--mu);white-space:nowrap}
#ty-app .pbs b{display:block;font-size:18px;font-weight:800;margin-top:1px;white-space:nowrap}
#ty-app .pbs b.no{color:var(--faint)}
#ty-app .list{display:flex;flex-direction:column;gap:8px}
#ty-app .row{display:flex;align-items:center;gap:12px;width:100%;text-align:left;padding:10px 14px 10px 10px;min-height:64px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);transition:transform .15s}
#ty-app .row:active{transform:scale(.975)}
#ty-app .row.in{animation:ty-in .45s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i) * 40ms)}
#ty-app .badge{width:44px;height:44px;border-radius:14px;flex:none;display:grid;place-items:center;font-size:13px;font-weight:800;color:var(--ac);background:var(--ac-soft);font-family:${MONO};letter-spacing:-.03em}
#ty-app .badge.p{color:var(--ac2);background:color-mix(in srgb,var(--ac2) 14%,transparent)}
#ty-app .row .mid{flex:1;min-width:0}
#ty-app .row .nm{display:flex;align-items:center;gap:6px;font-size:15.5px;font-weight:700;white-space:nowrap;overflow:hidden}
#ty-app .row .nm > span{overflow:hidden;text-overflow:ellipsis}
#ty-app .row .nm .star{width:15px;height:15px;color:var(--ac2)}
#ty-app .row .sub{font-size:12.5px;color:var(--mu);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ty-app .row .sub .tag{height:18px;font-size:10.5px;padding:0 6px;margin-right:4px;vertical-align:1px}
#ty-app .row .r{text-align:right;flex:none}
#ty-app .row .r b{display:block;font-size:20px;font-weight:800;letter-spacing:-.02em;white-space:nowrap}
#ty-app .row .r b small{font-size:11px;color:var(--mu);font-weight:700;margin-left:2px}
#ty-app .row .r span{display:block;font-size:12.5px;color:var(--mu);font-weight:600;white-space:nowrap}
#ty-app .more{width:100%;min-height:46px;border-radius:16px;font-size:15px;font-weight:700;color:var(--ac);margin-top:4px}
#ty-app .sk{border-radius:20px;background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:ty-sh 1.3s linear infinite}
#ty-app .errc{text-align:center;padding:22px 16px}
#ty-app .errc b{display:block;font-size:17px;margin-bottom:4px}
#ty-app .errc p{font-size:14px;color:var(--mu);margin-bottom:14px;line-height:1.4}
#ty-app .errc .btn{display:inline-flex;flex:none;padding:0 28px;margin:0 auto}
@media (max-width:379px){
  #ty-app .opts{gap:6px}
  #ty-app .segc button{padding:0 9px;font-size:13.5px}
  #ty-app .segc.d button{padding:0 6px;min-width:32px}
  #ty-app .gw{width:158px;height:96px}
  #ty-app .gw svg{width:158px;height:96px}
  #ty-app .gnum b{font-size:35px}
  #ty-app .mini > div{padding:6px 8px}
  #ty-app .mini span{font-size:10.5px;letter-spacing:.03em}
  #ty-app .mini b{font-size:17px}
  #ty-app .tri span{font-size:10px;letter-spacing:.02em}
  #ty-app .tri div{padding:9px 8px}
}
#ty-app .empty{text-align:center;padding:18px 12px;color:var(--mu);font-size:14.5px;line-height:1.4}
#ty-app .layer{position:absolute;inset:0;z-index:20;display:none}
#ty-app .layer.show{display:block}
#ty-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#ty-app .layer.open .scrim{opacity:1}
#ty-app .panel{position:absolute;left:0;right:0;bottom:0;display:flex;flex-direction:column;background:var(--bg);border-radius:26px 26px 0 0;transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.85,.25,1);box-shadow:0 -10px 40px rgba(0,0,0,.18)}
#ty-app .layer.open .panel{transform:translateY(0)}
#ty-app .panel.drag{transition:none}
#ty-app .grab{flex:none;padding:8px 16px 0;touch-action:none}
#ty-app .grab::before{content:"";display:block;width:40px;height:5px;border-radius:3px;background:var(--track);margin:0 auto 6px}
#ty-app .shd{display:flex;align-items:center;gap:12px;min-height:48px}
#ty-app .shd .t{flex:1;min-width:0}
#ty-app .shd h2{font-size:20px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ty-app .shd .s{font-size:13px;color:var(--mu);margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ty-app .sbody{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:6px 16px max(20px,env(safe-area-inset-bottom))}
#ty-app .sbody .q{font-family:${MONO};font-size:14px;line-height:1.5;color:var(--mu);padding:10px 12px;border-radius:14px;background:var(--sf2);margin-top:10px}
#ty-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;padding:11px 16px;border-radius:14px;background:var(--tx);color:var(--bg);font-size:14.5px;font-weight:650;white-space:nowrap;transition:opacity .25s,transform .25s;pointer-events:none}
#ty-app .toast.show{opacity:1;transform:translate(-50%,0)}
#ty-app canvas.fx{position:absolute;inset:0;width:100%;height:100%;z-index:25;pointer-events:none}
#ty-app.paused *{animation-play-state:paused!important}
@keyframes ty-blink{0%,55%{opacity:1}56%,100%{opacity:0}}
@keyframes ty-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes ty-sh{from{background-position:200% 0}to{background-position:0 0}}
@keyframes ty-pop{0%{transform:scale(.6);opacity:0}60%{transform:scale(1.12);opacity:1}100%{transform:scale(1)}}
#ty-app .pop{animation:ty-pop .5s cubic-bezier(.3,1.5,.5,1) both}
@media (prefers-reduced-motion: reduce){#ty-app *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'ty-app'
  app.appendChild(style)
  root.appendChild(app)
  applyVars()

  // ───────────────────────── state ─────────────────────────
  let mode = ctx.state?.mode === 'passage' ? 'passage' : 'words'
  let dur = DURS.includes(ctx.state?.dur) ? ctx.state.dur : 30
  let hideEx = !!ctx.state?.hideEx
  let runs = []            // real runs, ascending by t
  let loadState = 'loading'  // loading | ok | error
  let loadErr = ''
  let lastResult = null    // { rec, prevBest, demo, saved }
  let showAll = false

  let target = ''
  let passage = null
  let typed = ''
  let phase = 'ready'      // ready | run | paused | done
  let segStart = 0, elBefore = 0
  let keys = []            // [ms since start, ok 0/1, target char]
  let okKeys = 0, badKeys = 0
  let limit = dur          // seconds; null = untimed passage
  let tick = 0
  let demo = null          // { timer, i, steps }
  let spans = []

  const persist = (p) => { try { ctx.setState(p) } catch {} }

  // ───────────────────────── example data (never stored) ─────────────────────────
  const EXAMPLES = (() => {
    let s = 7
    const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647 }
    const out = []
    const now = Date.now()
    const plan = [[12, 'w30'], [11, 'w15'], [10, 'w30'], [9, 'p'], [8, 'w30'], [7, 'w60'], [6, 'w30'], [5, 'w15'], [4, 'w30'], [3, 'p'], [3, 'w30'], [2, 'w60'], [1, 'w30'], [1, 'w15'], [0, 'w30']]
    plan.forEach(([d, k], i) => {
      const base = 41 + i * 1.55 + (rnd() - 0.5) * 6 + (k === 'w15' ? 4 : k === 'w60' ? -3 : k === 'p' ? -5 : 0)
      const wpm = Math.round(base)
      const acc = Math.round((91 + rnd() * 6 + i * 0.12) * 10) / 10
      const secs = k === 'p' ? 24 + Math.round(rnd() * 12) : Number(k.slice(1))
      const series = []
      for (let t = 1; t <= Math.min(secs, 60); t++) series.push(Math.max(8, Math.round(wpm + (rnd() - 0.5) * 10 * (4 / (t + 2)) + (t < 3 ? -8 : 0))))
      const errs = series.map(() => (rnd() < 0.18 ? 1 : 0))
      const okc = Math.round(wpm * 5 * secs / 60)
      const pas = PASSAGES[(i * 5) % PASSAGES.length]
      const t = dayStart(now) - d * 864e5 + (8 + Math.floor(rnd() * 12)) * 36e5 + Math.floor(rnd() * 59) * 6e4
      out.push({
        id: 'ex' + i, ex: true, t: Math.min(t, now - (plan.length - i) * 6e4), mode: k === 'p' ? 'passage' : 'words', dur: k === 'p' ? null : Number(k.slice(1)), secs,
        wpm, raw: Math.round(wpm * (1 + (100 - acc) / 70)), acc, cons: Math.round(72 + rnd() * 18), ok: okc, bad: Math.round(okc * (100 - acc) / 100),
        src: k === 'p' ? pas.src : null, series, errs,
        miss: { e: Math.round(rnd() * 3), r: Math.round(rnd() * 2), ' ': Math.round(rnd() * 3), o: Math.round(rnd() * 2), t: 1, y: Math.round(rnd() * 2) }
      })
    })
    return out.sort((a, b) => a.t - b.t)
  })()
  const showingEx = () => loadState === 'ok' && !runs.length && !hideEx
  const shown = () => (showingEx() ? EXAMPLES : runs)

  const bestOf = (k, list = runs) => list.reduce((b, r) => (catOf(r) === k && r.wpm > b ? r.wpm : b), 0)

  // ───────────────────────── layout ─────────────────────────
  const sc = document.createElement('div')
  sc.className = 'sc'
  app.appendChild(sc)
  sc.innerHTML = `
<header class="hd">
  <div class="logo">${I.keys}</div>
  <div class="t"><h1>Typing Speed</h1><div class="s" data-sub>&nbsp;</div></div>
</header>
<section class="card hero" data-hero>
  <div class="opts">
    <div class="segc" data-modes><button data-mode="words">Words</button><button data-mode="passage">Passage</button></div>
    <div class="grow"></div>
    <div class="segc d" data-durs>${DURS.map((d) => `<button data-dur="${d}">${d}s</button>`).join('')}</div>
  </div>
  <div class="gauge">
    <div class="gw" data-gauge></div>
    <div class="mini">
      <div class="tm"><span data-tml>Time</span><b data-time>0:30</b></div>
      <div><span>Accuracy</span><b data-acc>–</b></div>
      <div><span>Best</span><b data-best>–</b></div>
    </div>
  </div>
  <div class="win idle" data-win>
    <div class="clip"><div class="txt" data-txt></div></div>
    <div class="ov"><span data-ovt>${I.keys}Tap here and start typing</span></div>
    <div class="bar" data-bar></div>
    <textarea data-ta aria-label="Type the text shown" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" inputmode="text" rows="1"></textarea>
  </div>
  <div class="foot">
    <div class="src" data-src></div>
    <button class="demo" data-act="demo">${I.play}Watch a demo</button>
    <button class="ib" data-act="restart" aria-label="Restart this text">${I.restart}</button>
    <button class="ib" data-act="new" aria-label="New text">${I.shuffle}</button>
  </div>
</section>
<div class="after">
  <div data-res></div>
  <div data-prog></div>
  <div data-hist></div>
</div>`
  const $ = (s) => sc.querySelector(s)
  const hero = $('[data-hero]'), win = $('[data-win]'), txt = $('[data-txt]'), ta = $('[data-ta]')
  const resEl = $('[data-res]'), progEl = $('[data-prog]'), histEl = $('[data-hist]')
  const caret = document.createElement('div')
  caret.className = 'caret'

  // sheet + toast + confetti layers
  const layer = document.createElement('div')
  layer.className = 'layer'
  layer.innerHTML = '<div class="scrim"></div><div class="panel" role="dialog" aria-modal="true"><div class="grab"></div><div class="sbody"></div></div>'
  app.appendChild(layer)
  const panel = layer.querySelector('.panel'), sbody = layer.querySelector('.sbody'), grab = layer.querySelector('.grab')
  const toastEl = document.createElement('div')
  toastEl.className = 'toast'
  app.appendChild(toastEl)
  let toastT = 0
  function toast(m) {
    toastEl.textContent = m
    toastEl.classList.add('show')
    clearTimeout(toastT)
    toastT = setTimeout(() => toastEl.classList.remove('show'), 2600)
  }
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── gauge ─────────────────────────
  const GR = 63, GCX = 86, GCY = 90
  const pt = (f, r = GR) => { const a = Math.PI * (1 - f); return [GCX + r * Math.cos(a), GCY - r * Math.sin(a)] }
  let gaugeMax = 120
  function drawGauge() {
    const pb = bestOf(catKey())
    gaugeMax = Math.max(120, Math.ceil(Math.max(pb, liveWpm()) / 40) * 40)
    const [x0, y0] = pt(0), [x1, y1] = pt(1)
    const arc = `M${x0} ${y0} A${GR} ${GR} 0 0 1 ${x1} ${y1}`
    let ticks = ''
    for (let i = 0; i <= 8; i++) {
      const f = i / 8
      const [a, b] = pt(f, GR - 10), [c, d] = pt(f, GR - (i % 2 ? 13 : 16))
      if (i > 0 && i < 8) ticks += `<line class="tk" x1="${a.toFixed(1)}" y1="${b.toFixed(1)}" x2="${c.toFixed(1)}" y2="${d.toFixed(1)}" stroke-width="${i % 2 ? 1.4 : 2}" stroke-linecap="round"/>`
      if (i % 2 === 0) {
        // the two ends sit under the arc's round caps; the rest ride outside the arc
        const [lx, ly] = i === 0 || i === 8 ? [pt(f)[0], GCY + 13] : pt(f, GR + 13.5)
        ticks += `<text x="${lx.toFixed(1)}" y="${(ly + 3.5).toFixed(1)}" text-anchor="middle">${gaugeMax * f}</text>`
      }
    }
    const pbm = pb ? (() => { const [px, py] = pt(Math.min(1, pb / gaugeMax)); return `<circle class="pb" cx="${px}" cy="${py}" r="5"/>` })() : ''
    $('[data-gauge]').innerHTML = `<svg viewBox="0 0 172 104" aria-hidden="true" style="overflow:visible">
<defs><linearGradient id="ty-g" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="${pal.ac}"/><stop offset="1" stop-color="${pal.ac2}"/></linearGradient></defs>
<path class="trk" d="${arc}" fill="none" stroke-width="10" stroke-linecap="round"/>
<path class="val" data-val d="${arc}" fill="none" stroke="url(#ty-g)" stroke-width="10" stroke-linecap="round" pathLength="100" stroke-dasharray="0 100"/>
${ticks}${pbm}</svg><div class="gnum"><b data-wpm>0</b><small>WPM</small></div>`
    setGauge(phase === 'done' && lastResult ? lastResult.rec.wpm : liveWpm())
  }
  function setGauge(w) {
    const v = $('[data-val]'), n = $('[data-wpm]')
    if (!v || !n) return
    const f = Math.max(0, Math.min(1, w / gaugeMax)) * 100
    v.setAttribute('stroke-dasharray', `${f < 0.5 ? 0 : f.toFixed(2)} 200`)
    v.style.opacity = f < 0.5 ? '0' : '1'
    n.textContent = nf.format(Math.round(w))
  }

  // ───────────────────────── text engine ─────────────────────────
  const catKey = () => (mode === 'passage' ? 'p' : 'w' + (limit || dur))
  function wordRun(n, last = '') {
    const out = []
    for (let i = 0; i < n; i++) {
      let w
      do { w = WORDS[Math.floor(Math.random() * WORDS.length)] } while (w === (out[i - 1] || last))
      out.push(w)
    }
    return out.join(' ')
  }
  function newText(keepSame) {
    stopDemo()
    if (!keepSame || !target) {
      if (mode === 'passage') {
        let i
        do { i = Math.floor(Math.random() * PASSAGES.length) } while (PASSAGES.length > 1 && passage && PASSAGES[i] === passage)
        passage = PASSAGES[i]
        target = passage.text
      } else {
        passage = null
        target = wordRun(70)
      }
    }
    limit = mode === 'passage' ? null : dur
    typed = ''
    keys = []; okKeys = 0; badKeys = 0
    phase = 'ready'; elBefore = 0; segStart = 0
    stopTick()
    ta.value = ''
    buildText()
    syncHero()
  }
  function buildText() {
    let h = '', i = 0
    for (const w of target.split(' ')) {
      if (i > 0) { h += `<i class="sp"> </i>`; i++ }
      h += '<span class="w">'
      for (const ch of w) { h += `<i>${esc(ch)}</i>`; i++ }
      h += '</span>'
    }
    txt.innerHTML = h
    txt.appendChild(caret)
    spans = [...txt.querySelectorAll('i')]
    txt.style.transform = 'translateY(0)'
    placeCaret()
  }
  function extendWords() {
    const more = ' ' + wordRun(40, target.slice(target.lastIndexOf(' ') + 1))
    const start = target.length
    target += more
    let h = ''
    const parts = more.slice(1).split(' ')
    parts.forEach((w) => { h += `<i class="sp"> </i><span class="w">${[...w].map((c) => `<i>${esc(c)}</i>`).join('')}</span>` })
    caret.insertAdjacentHTML('beforebegin', h)
    spans = [...txt.querySelectorAll('i')]
    return start
  }
  let lastOff = 0
  function placeCaret() {
    const n = typed.length
    const s = spans[Math.min(n, spans.length - 1)]
    if (!s) return
    let x = s.offsetLeft, y = s.offsetTop
    if (n >= spans.length) x += s.offsetWidth
    const h = 25
    caret.style.transform = `translate(${x - 1}px,${y + (s.offsetHeight - h) / 2}px)`
    const lineTop = Math.round(y / LH) * LH
    const off = Math.max(0, lineTop - LH)
    if (off !== lastOff) { lastOff = off; txt.style.transform = `translateY(${-off}px)` }
  }
  function paint(lo, hi) {
    for (let i = lo; i < hi && i < spans.length; i++) {
      const c = i < typed.length ? (typed[i] === target[i] ? 'k' : 'x') : ''
      const base = target[i] === ' ' ? 'sp' : ''
      spans[i].className = c ? (base ? base + ' ' + c : c) : base
    }
  }
  const norm = (v) => v.replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/ /g, ' ').replace(/[\r\n\t]/g, '')
  const now = () => Date.now()
  const elapsed = (t = now()) => elBefore + (phase === 'run' ? Math.max(0, t - segStart) : 0)
  const correctNow = () => { let c = 0; for (let i = 0; i < typed.length; i++) if (typed[i] === target[i]) c++; return c }
  function liveWpm() {
    if (phase !== 'run' && phase !== 'paused') return 0
    const e = elapsed()
    if (e < 1000) return 0
    return (correctNow() / 5) / (e / 60000)
  }

  function applyTyped(v, t) {
    if (phase === 'done') return
    if (v.length > target.length) v = v.slice(0, target.length)
    if (v === typed) return
    if (phase === 'ready') { phase = 'run'; segStart = t; elBefore = 0; startTick(); syncHero() }
    else if (phase === 'paused') { phase = 'run'; segStart = t; startTick(); syncHero() }
    const old = typed
    let lo = 0
    while (lo < old.length && lo < v.length && old[lo] === v[lo]) lo++
    const e = elapsed(t)
    for (let i = lo; i < v.length; i++) {
      const ok = v[i] === target[i] ? 1 : 0
      keys.push([e, ok, target[i]])
      if (ok) okKeys++; else badKeys++
    }
    typed = v
    paint(lo, Math.max(old.length, v.length) + 1)
    if (mode === 'words' && target.length - typed.length < 90) extendWords()
    placeCaret()
    updateLive()
    if (mode === 'passage' && typed.length >= target.length) finish(t)
  }
  function onInput() {
    if (demo) { stopDemo(); newText(true) }
    if (phase === 'done') { ta.value = ''; return }
    const v = norm(ta.value)
    applyTyped(v, now())
    if (ta.value !== typed && phase !== 'done') ta.value = typed
  }
  ta.addEventListener('input', onInput)
  // a hardware-keyboard space typed after the clock ran out must not scroll the page away
  let doneAt = 0
  const onDocKey = (e) => { if (phase === 'done' && (e.key === ' ' || e.key === 'Spacebar') && !e.target.closest?.('button,input,textarea')) e.preventDefault() }
  document.addEventListener('keydown', onDocKey)
  cleanups.push(() => document.removeEventListener('keydown', onDocKey))
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); return }
    if (e.key === 'Escape') { e.preventDefault(); newText(true) }
  })
  // keep the caret at the end: no editing in the middle of the text
  const toEnd = () => { try { const n = ta.value.length; if (ta.selectionStart !== n || ta.selectionEnd !== n) ta.setSelectionRange(n, n) } catch {} }
  ta.addEventListener('select', toEnd)
  ta.addEventListener('click', toEnd)
  ta.addEventListener('focus', () => {
    if (demo) { stopDemo(); newText(true) }
    if (phase === 'done') newText(false)
    win.classList.add('focus'); toEnd(); syncHero()
    sc.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
  })
  ta.addEventListener('blur', () => {
    win.classList.remove('focus')
    if (phase === 'run' && !demo) pauseRun()
    syncHero()
  })

  function pauseRun() {
    if (phase !== 'run') return
    elBefore = elapsed()
    phase = 'paused'
    stopTick()
    updateLive()
  }
  function startTick() { stopTick(); tick = setInterval(onTick, 100) }
  function stopTick() { if (tick) clearInterval(tick); tick = 0 }
  cleanups.push(stopTick)
  function onTick() {
    if (phase !== 'run') return
    const e = elapsed()
    const cap = (limit ?? PASSAGE_CAP) * 1000
    if (e >= cap) { finish(segStart + (cap - elBefore)); return }
    updateLive()
  }
  function updateLive() {
    const e = elapsed()
    const sTime = $('[data-time]')
    if (limit) sTime.textContent = clock(limit - e / 1000)
    else sTime.textContent = clock(Math.floor(e / 1000))
    $('[data-acc]').textContent = okKeys + badKeys ? `${Math.round((okKeys / (okKeys + badKeys)) * 100)}%` : '–'
    const f = limit ? Math.min(1, e / (limit * 1000)) : typed.length / Math.max(1, target.length)
    $('[data-bar]').style.transform = `scaleX(${f.toFixed(4)})`
    setGauge(liveWpm())
  }

  function finish(tEnd) {
    if (phase !== 'run' && phase !== 'paused') return
    const e = Math.max(1, phase === 'run' ? elBefore + Math.max(0, tEnd - segStart) : elBefore)
    stopTick()
    $('[data-time]').textContent = limit ? '0:00' : clock(Math.floor(e / 1000))
    $('[data-bar]').style.transform = `scaleX(${limit ? 1 : typed.length / Math.max(1, target.length)})`
    const wasDemo = !!demo
    stopDemo(true)
    phase = 'done'
    doneAt = Date.now()
    const secs = limit ? limit : Math.round(e / 100) / 10
    const minutes = (limit ? limit * 1000 : e) / 60000
    const correct = correctNow()
    if (typed.length < 5 || minutes * 60 < 2) {
      toast('Too short to count. Try again!')
      newText(true)
      return
    }
    const nSec = Math.max(1, Math.ceil(minutes * 60))
    const okBy = new Array(nSec).fill(0), allBy = new Array(nSec).fill(0), errs = new Array(nSec).fill(0)
    const miss = {}
    for (const [ms, ok, ch] of keys) {
      const s = Math.min(nSec - 1, Math.floor(ms / 1000))
      allBy[s]++
      if (ok) okBy[s]++; else { errs[s]++; miss[ch] = (miss[ch] || 0) + 1 }
    }
    const series = []
    let cum = 0
    for (let s = 0; s < nSec; s++) { cum += okBy[s]; series.push(Math.round((cum / 5) / ((s + 1) / 60))) }
    const rawPer = allBy.map((n) => n * 12).slice(0, Math.max(1, nSec - (limit ? 0 : 1)))
    const mean = rawPer.reduce((a, b) => a + b, 0) / rawPer.length
    const sd = Math.sqrt(rawPer.reduce((a, b) => a + (b - mean) ** 2, 0) / rawPer.length)
    const cons = mean ? Math.max(0, Math.min(100, Math.round(100 * (1 - sd / mean / 1.2)))) : 0
    const rec = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), t: Date.now(), mode, dur: limit || null, secs,
      wpm: Math.round(correct / 5 / minutes), raw: Math.round((okKeys + badKeys) / 5 / minutes),
      acc: okKeys + badKeys ? Math.round((okKeys / (okKeys + badKeys)) * 1000) / 10 : 0, cons,
      ok: okKeys, bad: badKeys, keys: okKeys + badKeys, src: passage ? passage.src : null,
      series: series.slice(0, 300), errs: errs.slice(0, 300), miss
    }
    const prevBest = bestOf(catOf(rec))
    const prevCount = runs.filter((r) => catOf(r) === catOf(rec)).length
    lastResult = { rec, prevBest, prevCount, demo: wasDemo }
    try { ta.blur() } catch {}
    if (!wasDemo) {
      runs.push(rec)
      Promise.resolve().then(() => ctx.store.put('run:' + rec.id, rec)).catch(() => toast("Couldn't save this result."))
    }
    syncHero()
    setGauge(rec.wpm)
    renderResult(true)
    renderData()
    if (!wasDemo && prevCount && rec.wpm > prevBest) setTimeout(() => burst(), 260)
    setTimeout(() => { const c = resEl.firstElementChild; if (c) try { sc.scrollTo({ top: Math.max(0, c.offsetTop - sc.offsetTop - 64), behavior: reduced ? 'auto' : 'smooth' }) } catch {} }, 60)
  }

  // ───────────────────────── demo ─────────────────────────
  function startDemo() {
    try { ta.blur() } catch {}
    mode = 'words'
    persist({ mode })
    newText(false)
    limit = 15
    const steps = []
    let cur = ''
    let mistakes = 0
    const T = target.slice(0, 120)
    for (let i = 0; i < T.length; i++) {
      if ((i === 17 || i === 51 || i === 88) && mistakes < 3) {
        const wrong = T[i] === 'e' ? 'r' : 'e'
        steps.push(cur + wrong); steps.push(cur + wrong); steps.push(cur)
        mistakes++
      }
      cur += T[i]
      steps.push(cur)
    }
    demo = { i: 0, steps, timer: 0 }
    win.classList.add('auto')
    hero.querySelector('[data-ovt]').innerHTML = `${I.keys}Tap here and start typing`
    syncHero()
    const step = () => {
      if (!demo || ctx.paused) return
      const v = demo.steps[demo.i++]
      if (v == null) return
      applyTyped(v, now())
      if (!demo) return
      const ch = v[v.length - 1]
      demo.timer = setTimeout(step, ch === ' ' ? 230 : 120 + ((demo.i * 37) % 70))
    }
    demo.timer = setTimeout(step, 350)
  }
  function stopDemo(keep) {
    if (!demo) return
    clearTimeout(demo.timer)
    demo = null
    win.classList.remove('auto')
    if (!keep) { phase = 'ready'; stopTick() }
  }
  cleanups.push(() => { if (demo) clearTimeout(demo.timer) })

  // ───────────────────────── hero sync ─────────────────────────
  function syncHero() {
    hero.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode))
    const durs = hero.querySelector('[data-durs]')
    durs.style.visibility = mode === 'words' ? 'visible' : 'hidden'
    durs.querySelectorAll('[data-dur]').forEach((b) => b.classList.toggle('on', Number(b.dataset.dur) === (limit || dur)))
    const active = phase === 'run' || phase === 'paused'
    hero.classList.toggle('running', active || !!demo)
    app.classList.toggle('typing', (phase === 'run' && !demo) || (!!demo && phase !== 'done'))
    win.classList.toggle('idle', phase !== 'run')
    $('[data-tml]').textContent = limit ? 'Time left' : 'Time'
    if (phase === 'ready') {
      $('[data-time]').textContent = limit ? clock(limit) : '0:00'
      $('[data-acc]').textContent = '–'
      $('[data-bar]').style.transform = 'scaleX(0)'
    }
    const pb = bestOf(catKey())
    $('[data-best]').textContent = pb ? `${pb}` : '–'
    $('[data-ovt]').innerHTML = phase === 'paused' ? `${I.keys}Paused · tap to keep going` : phase === 'done' ? `${I.restart}Tap to type again` : `${I.keys}Tap here and start typing`
    const src = $('[data-src]')
    if (demo) src.innerHTML = '<span class="tag">Demo</span> Typing by itself · tap to take over'
    else if (passage) src.innerHTML = `<b>${esc(passage.src)}</b><br>${esc(passage.by)}`
    else src.innerHTML = `<b>${limit || dur}-second test</b><br>200 common English words`
    const showDemo = !runs.length && phase === 'ready' && !demo
    hero.querySelector('.demo').style.display = showDemo ? '' : 'none'
    if (showDemo) src.style.display = 'none'; else src.style.display = ''
    const sub = $('[data-sub]')
    const all = runs.length
    const today = runs.filter((r) => dayStart(r.t) === dayStart(Date.now())).length
    sub.innerHTML = loadState === 'loading' ? 'Loading your results…'
      : pb ? `Best <b>${pb} wpm</b> · ${esc(catLabel(catKey()))}${today ? ` · ${today} today` : ''}`
        : all ? `No ${esc(catLabel(catKey()).toLowerCase())} result yet` : 'How fast do you really type?'
    drawGauge()
  }

  hero.addEventListener('click', (e) => {
    const m = e.target.closest('[data-mode]'), d = e.target.closest('[data-dur]'), a = e.target.closest('[data-act]')
    if (m && m.dataset.mode !== mode) { mode = m.dataset.mode; persist({ mode }); lastResult = null; renderResult(); newText(false) }
    else if (d && Number(d.dataset.dur) !== (limit || dur)) { dur = Number(d.dataset.dur); persist({ dur }); lastResult = null; renderResult(); newText(true) }
    else if (a?.dataset.act === 'restart') { newText(true); focusTa() }
    else if (a?.dataset.act === 'new') { newText(false); focusTa() }
    else if (a?.dataset.act === 'demo') startDemo()
  })
  const focusTa = () => { try { ta.focus({ preventScroll: true }) } catch {} }

  // ───────────────────────── charts ─────────────────────────
  function lineSvg(vals, w, h, opts = {}) {
    if (!vals.length) return ''
    const pad = { l: 26, r: 8, t: 10, b: 6 }
    const min = opts.zero ? 0 : Math.max(0, Math.floor((Math.min(...vals) - 5) / 10) * 10)
    const stepV = Math.max(10, Math.ceil((Math.max(...vals) + 4 - min) / 3 / 10) * 10)
    const max = min + stepV * 3
    const X = (i) => pad.l + (vals.length === 1 ? (w - pad.l - pad.r) / 2 : (i * (w - pad.l - pad.r)) / (vals.length - 1))
    const Y = (v) => pad.t + (1 - (v - min) / (max - min || 1)) * (h - pad.t - pad.b)
    let grid = ''
    const steps = 3
    for (let i = 0; i <= steps; i++) {
      const v = min + ((max - min) * i) / steps
      grid += `<line x1="${pad.l}" x2="${w - pad.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--hair)" stroke-width="1"/><text x="${pad.l - 6}" y="${Y(v) + 3.5}" text-anchor="end" font-size="10" font-weight="600" fill="var(--mu)">${Math.round(v)}</text>`
    }
    const pts = vals.map((v, i) => [X(i), Y(v)])
    let d = `M${pts[0][0]} ${pts[0][1]}`
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]
      const cx = (x0 + x1) / 2
      d += ` C${cx} ${y0} ${cx} ${y1} ${x1} ${y1}`
    }
    const area = `${d} L${pts[pts.length - 1][0]} ${h - pad.b} L${pts[0][0]} ${h - pad.b} Z`
    const gid = 'ty-a' + Math.random().toString(36).slice(2, 7)
    let marks = ''
    if (opts.errs) opts.errs.forEach((n, i) => { if (n && i < pts.length) marks += `<g transform="translate(${pts[i][0]} ${h - pad.b - 5})" stroke="var(--err)" stroke-width="1.8" stroke-linecap="round"><path d="M-3 -3L3 3M3 -3L-3 3"/></g>` })
    if (opts.dots) pts.forEach(([x, y], i) => { const hi = opts.hi === i; marks += `<circle cx="${x}" cy="${y}" r="${hi ? 5 : 3}" fill="${hi ? 'var(--ac2)' : 'var(--sf)'}" stroke="${hi ? 'var(--sf)' : 'var(--ac)'}" stroke-width="${hi ? 2 : 2}"/>` })
    return `<svg class="line" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">
<defs><linearGradient id="${gid}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--ac)" stop-opacity=".26"/><stop offset="1" stop-color="var(--ac)" stop-opacity="0"/></linearGradient>
<linearGradient id="${gid}s" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="var(--ac)"/><stop offset="1" stop-color="var(--ac2)"/></linearGradient></defs>
${grid}<path d="${area}" fill="url(#${gid})"/><path d="${d}" fill="none" stroke="url(#${gid}s)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>${marks}</svg>`
  }
  const innerW = (el) => Math.max(200, (el?.clientWidth || sc.clientWidth - 32) - 28)

  // ───────────────────────── result card ─────────────────────────
  function statsBlock(r) {
    return `<div class="tri"><div><span>Accuracy</span><b>${r.acc}%</b></div><div><span>Raw</span><b>${r.raw}</b></div><div><span>Consistency</span><b>${r.cons}%</b></div></div>`
  }
  function missBlock(miss, label) {
    const top = Object.entries(miss || {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 6)
    if (!top.length) return `<div class="missed"><span>${label}</span><span class="kc ok">None, clean run</span></div>`
    return `<div class="missed"><span>${label}</span>${top.map(([c, n]) => `<span class="kc">${esc(keyLabel(c))}<small>×${n}</small></span>`).join('')}</div>`
  }
  function renderResult(fresh) {
    if (!lastResult) { resEl.innerHTML = ''; return }
    const { rec: r, prevBest, prevCount, demo: d } = lastResult
    const pb = !d && prevCount && r.wpm > prevBest
    const first = !d && !prevCount
    const recent = runs.filter((x) => x !== r).slice(-10)
    const avg = recent.length ? recent.reduce((a, x) => a + x.wpm, 0) / recent.length : 0
    const delta = avg ? Math.round(r.wpm - avg) : 0
    const tag = d ? '<span class="tag mu">Demo · not saved</span>' : pb ? `<span class="tag gold pop">${I.bolt}New best!</span>` : first ? '<span class="tag">First result</span>' : '<span class="tag mu">Result</span>'
    resEl.innerHTML = `<section class="card res${fresh ? ' in' : ''}">
  <div class="rtop">${tag}<span class="k">${esc(r.mode === 'passage' ? r.src : catLabel(catOf(r)))}</span></div>
  <div class="big"><b data-tw>${fresh && !reduced ? 0 : r.wpm}</b><span>WPM</span>${avg && !d ? `<em class="${delta > 0 ? 'up' : ''}">${delta > 0 ? '+' : delta < 0 ? '−' : '±'}${Math.abs(delta)} vs avg</em>` : ''}</div>
  ${statsBlock(r)}
  <div data-rl></div>
  <div class="meta">${nf.format(r.ok)} correct keystrokes · ${nf.format(r.bad)} errors · ${span(r.secs)}${pb && prevBest ? ` · previous best ${prevBest}` : ''}</div>
  ${missBlock(r.miss, 'Missed')}
  <div class="btns">${d ? `<button class="btn pri" data-r="go">${I.keys}Your turn</button>` : `<button class="btn sec" data-r="again">${I.restart}Same text</button><button class="btn pri" data-r="next">Next test</button>`}</div>
</section>`
    const rl = resEl.querySelector('[data-rl]')
    rl.innerHTML = lineSvg(r.series, innerW(resEl.firstElementChild), 96, { errs: r.errs, zero: true })
    if (fresh && !reduced) tweenNum(resEl.querySelector('[data-tw]'), r.wpm)
  }
  resEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-r]')
    if (!b) return
    const k = b.dataset.r
    if (k === 'again') newText(true)
    else newText(false)
    focusTa()
  })

  // ───────────────────────── progress + history ─────────────────────────
  function renderData() {
    if (loadState === 'loading') {
      progEl.innerHTML = `<div class="h2"><h2>Progress</h2></div><div class="sk" style="height:250px"></div>`
      histEl.innerHTML = `<div class="h2"><h2>History</h2></div><div class="list">${'<div class="sk" style="height:64px"></div>'.repeat(3)}</div>`
      return
    }
    if (loadState === 'error') {
      progEl.innerHTML = `<div class="h2"><h2>Progress</h2></div><div class="card errc"><b>Couldn't load your results</b><p>${esc(loadErr || 'Something went wrong.')} Your new tests still work.</p><button class="btn pri" data-retry>Try again</button></div>`
      histEl.innerHTML = ''
      return
    }
    const list = shown()
    const ex = showingEx()
    if (!list.length) {
      progEl.innerHTML = `<div class="h2"><h2>Progress</h2></div><div class="card empty">Your speed chart, personal bests and the keys you miss most show up here after your first test.</div>`
      histEl.innerHTML = ''
      return
    }
    const last = list.slice(-30)
    const best = list.reduce((b, r) => (r.wpm > b.wpm ? r : b), list[0])
    const hiIdx = last.indexOf(best)
    const ten = list.slice(-10)
    const avg10 = Math.round(ten.reduce((a, r) => a + r.wpm, 0) / ten.length)
    const prev10 = list.slice(-20, -10)
    const avgPrev = prev10.length ? prev10.reduce((a, r) => a + r.wpm, 0) / prev10.length : 0
    const accAvg = Math.round((ten.reduce((a, r) => a + r.acc, 0) / ten.length) * 10) / 10
    const secs = list.reduce((a, r) => a + (r.secs || 0), 0)
    const miss = {}
    list.slice(-20).forEach((r) => { for (const k in r.miss || {}) miss[k] = (miss[k] || 0) + r.miss[k] })
    const cats = ['w15', 'w30', 'w60', 'p']
    const trend = avgPrev ? Math.round(avg10 - avgPrev) : 0
    progEl.innerHTML = `<div class="h2"><h2>Progress</h2>${ex ? '<span class="tag">Example</span>' : ''}</div>
<section class="card">
  ${ex ? `<div class="exb"><p><b>Example results</b> so you can see how it looks. Your first test replaces them.</p><button data-hide>Hide</button></div>` : ''}
  <div class="chart" data-chart></div>
  <div class="lg"><span>${esc(fmtDay.format(last[0].t))}</span><span>last ${last.length} tests</span><span>${esc(fmtDay.format(last[last.length - 1].t))}</span></div>
  <div class="tiles">
    <div class="tile"><span>Top speed</span><b>${best.wpm}<small>wpm</small></b><em>${esc(best.mode === 'passage' ? 'Passage' : catLabel(catOf(best)))}</em></div>
    <div class="tile"><span>Last 10 avg</span><b>${avg10}<small>wpm</small></b><em>${trend ? `${trend > 0 ? '▲' : '▼'} ${Math.abs(trend)} vs the 10 before` : `${ten.length} test${ten.length > 1 ? 's' : ''}`}</em></div>
    <div class="tile"><span>Accuracy</span><b>${accAvg}<small>%</small></b><em>average, last 10</em></div>
    <div class="tile"><span>Practice</span><b>${list.length}<small>tests</small></b><em>${totalTime(secs)} of typing</em></div>
  </div>
  <div class="pbs">${cats.map((k) => { const b = bestOf(k, list); return `<div><span>${k === 'p' ? 'Passage' : k.slice(1) + ' s'}</span><b class="${b ? '' : 'no'}">${b || '–'}</b></div>` }).join('')}</div>
  ${missBlock(miss, 'Keys you miss most')}
</section>`
    const ch = progEl.querySelector('[data-chart]')
    ch.innerHTML = lineSvg(last.map((r) => r.wpm), innerW(progEl.querySelector('.card')), 132, { dots: last.length <= 30, hi: hiIdx })

    const rows = [...list].reverse()
    const cap = showAll ? rows.length : 8
    const bests = {}
    list.forEach((r) => { const k = catOf(r); if (!bests[k] || r.wpm > bests[k].wpm) bests[k] = r })
    histEl.innerHTML = `<div class="h2"><h2>History</h2>${ex ? '' : `<button data-clear>Clear</button>`}</div>
<div class="list">${rows.slice(0, cap).map((r, i) => {
      const isPb = bests[catOf(r)] === r
      return `<button class="row in" style="--i:${Math.min(i, 8)}" data-id="${esc(r.id)}">
  <div class="badge ${r.mode === 'passage' ? 'p' : ''}">${r.mode === 'passage' ? 'Aa' : r.dur + 's'}</div>
  <div class="mid"><div class="nm"><span>${esc(r.mode === 'passage' ? r.src : catLabel(catOf(r)))}</span>${isPb ? I.star : ''}</div>
  <div class="sub">${ex ? '<span class="tag">Example</span>' : ''}${esc(when(r.t))}</div></div>
  <div class="r"><b>${r.wpm}<small>wpm</small></b><span>${r.acc}% acc</span></div>
</button>`
    }).join('')}</div>${rows.length > cap ? `<button class="more" data-more>Show all ${rows.length}</button>` : ''}`
  }
  app.addEventListener('click', (e) => {
    if (e.target.closest('[data-hide]')) { hideEx = true; persist({ hideEx }); renderData(); return }
    if (e.target.closest('[data-retry]')) { load(); return }
    if (e.target.closest('[data-more]')) { showAll = true; renderData(); return }
    if (e.target.closest('[data-clear]')) { confirmClear(); return }
    const row = e.target.closest('.row[data-id]')
    if (row) { const r = shown().find((x) => x.id === row.dataset.id); if (r) openDetail(r) }
  })

  // ───────────────────────── sheets ─────────────────────────
  let closeT = 0, scrimDown = false
  function openSheet(html, bind) {
    clearTimeout(closeT)
    sbody.innerHTML = html
    sbody.scrollTop = 0
    panel.style.transform = ''
    layer.classList.add('show')
    void layer.offsetWidth
    layer.classList.add('open')
    bind?.(sbody)
  }
  function closeSheet() {
    if (!layer.classList.contains('show')) return
    layer.classList.remove('open')
    panel.style.transform = ''
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = '' }, reduced ? 0 : 340)
  }
  cleanups.push(() => clearTimeout(closeT))
  const scrim = layer.querySelector('.scrim')
  scrim.addEventListener('pointerdown', () => { scrimDown = true })
  scrim.addEventListener('click', () => { if (scrimDown) closeSheet(); scrimDown = false })
  let drag = null
  function dragStart(e, fromBody) {
    if (fromBody && sbody.scrollTop > 0) return
    drag = { y: e.clientY, dy: 0, t: performance.now(), id: e.pointerId, fromBody, active: !fromBody }
    if (!fromBody) { panel.classList.add('drag'); try { grab.setPointerCapture(e.pointerId) } catch {} }
  }
  function dragMove(e) {
    if (!drag || e.pointerId !== drag.id) return
    drag.dy = Math.max(0, e.clientY - drag.y)
    if (drag.fromBody && !drag.active) {
      if (drag.dy > 12 && sbody.scrollTop <= 0) { drag.active = true; panel.classList.add('drag'); drag.y = e.clientY; drag.dy = 0 } else return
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
  sbody.addEventListener('pointerdown', (e) => dragStart(e, true))
  panel.addEventListener('pointermove', dragMove)
  panel.addEventListener('pointerup', dragEnd)
  panel.addEventListener('pointercancel', dragEnd)
  const closeBtn = `<button class="ib" data-close aria-label="Close">${I.close}</button>`
  sbody.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeSheet() })

  function openDetail(r) {
    const p = r.mode === 'passage' ? PASSAGES.find((x) => x.src === r.src) : null
    const isPb = bestOf(catOf(r), shown()) === r.wpm
    openSheet(`<div class="shd"><div class="t"><h2>${r.wpm} wpm${isPb ? ' · best' : ''}</h2><div class="s">${esc(r.mode === 'passage' ? r.src : catLabel(catOf(r)))} · ${esc(fmtFull.format(r.t))}</div></div>${closeBtn}</div>
${r.ex ? '<div class="exb" style="margin:8px 0 0"><p><b>Example result</b>, not one of yours.</p></div>' : ''}
${statsBlock(r)}
<div data-dl></div>
<div class="meta">${nf.format(r.ok)} correct keystrokes · ${nf.format(r.bad)} errors · ${span(r.secs)}</div>
${missBlock(r.miss, 'Missed')}
${p ? `<div class="q">${esc(p.text)}<br><span style="font-family:${FONT};font-size:12.5px">— ${esc(p.by)}</span></div>` : ''}
${r.ex ? '' : `<div class="btns"><button class="btn danger" data-del>${I.trash}Delete result</button></div>`}`, (b) => {
      b.querySelector('[data-dl]').innerHTML = lineSvg(r.series || [], Math.max(200, sbody.clientWidth - 32), 110, { errs: r.errs, zero: true })
      b.querySelector('[data-del]')?.addEventListener('click', async () => {
        try {
          await ctx.store.delete('run:' + r.id)
          runs = runs.filter((x) => x !== r)
          if (lastResult?.rec === r) { lastResult = null; renderResult() }
          closeSheet(); renderData(); syncHero(); toast('Result deleted')
        } catch { toast("Couldn't delete. Try again.") }
      })
    })
  }
  function confirmClear() {
    openSheet(`<div class="shd"><div class="t"><h2>Clear history?</h2><div class="s">${runs.length} result${runs.length === 1 ? '' : 's'} and your personal bests</div></div>${closeBtn}</div>
<p style="font-size:15px;color:var(--mu);line-height:1.4;margin:8px 0 4px">This deletes every saved test on all your devices. It can't be undone.</p>
<div class="btns"><button class="btn sec" data-close>Cancel</button><button class="btn danger" data-wipe>${I.trash}Delete all</button></div>`, (b) => {
      b.querySelector('[data-wipe]').addEventListener('click', async () => {
        const all = [...runs]
        const res = await Promise.allSettled(all.map((r) => ctx.store.delete('run:' + r.id)))
        const failed = new Set(all.filter((_, i) => res[i].status === 'rejected'))
        runs = runs.filter((r) => failed.has(r))
        lastResult = null
        renderResult(); closeSheet(); renderData(); syncHero()
        toast(failed.size ? "Some results couldn't be deleted." : 'History cleared')
      })
    })
  }

  // ───────────────────────── animation (one rAF loop, idle when nothing moves) ─────────────────────────
  const tweens = new Set()
  let parts = []
  let raf = 0
  let fx = null
  function kick() { if (!raf && !ctx.paused) raf = requestAnimationFrame(loop) }
  function loop(ts) {
    raf = 0
    for (const tw of tweens) {
      if (!tw.t0) tw.t0 = ts
      const k = Math.min(1, (ts - tw.t0) / tw.d)
      tw.el.textContent = nf.format(Math.round(tw.to * (1 - Math.pow(1 - k, 3))))
      if (k >= 1) tweens.delete(tw)
    }
    if (parts.length && fx) {
      const c = fx.getContext('2d')
      const W = fx.width, H = fx.height, dpr = fx._dpr
      c.clearRect(0, 0, W, H)
      parts = parts.filter((p) => p.life > 0)
      for (const p of parts) {
        p.vy += 0.16; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr; p.life -= 1
        c.save(); c.globalAlpha = Math.min(1, p.life / 30); c.translate(p.x * dpr, p.y * dpr); c.rotate(p.r)
        c.fillStyle = p.c; c.fillRect(-p.s * dpr / 2, -p.s * dpr / 4, p.s * dpr, p.s * dpr / 2); c.restore()
      }
      if (!parts.length) { fx.remove(); fx = null }
    }
    if (tweens.size || parts.length) raf = requestAnimationFrame(loop)
  }
  cleanups.push(() => { if (raf) cancelAnimationFrame(raf); raf = 0 })
  function tweenNum(el, to) { if (!el) return; tweens.add({ el, to, d: 700, t0: 0 }); kick() }
  function burst() {
    if (reduced) return
    const r = app.getBoundingClientRect()
    if (!fx) {
      fx = document.createElement('canvas')
      fx.className = 'fx'
      fx._dpr = Math.min(2, window.devicePixelRatio || 1)
      fx.width = r.width * fx._dpr; fx.height = r.height * fx._dpr
      app.appendChild(fx)
    }
    const big = resEl.querySelector('.big b')?.getBoundingClientRect()
    const ox = big ? big.left - r.left + big.width / 2 : r.width / 2, oy = big ? big.top - r.top + big.height / 2 : r.height / 3
    const cols = [pal.ac, pal.ac2, '#facc15', '#a78bfa', '#38bdf8']
    for (let i = 0; i < 90; i++) {
      const a = Math.random() * Math.PI * 2, v = 3 + Math.random() * 6
      parts.push({ x: ox, y: oy, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 4, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, s: 6 + Math.random() * 6, c: cols[i % cols.length], life: 70 + Math.random() * 40 })
    }
    kick()
  }

  // ───────────────────────── lifecycle ─────────────────────────
  const offPause = ctx.onPause?.(() => {
    app.classList.add('paused')
    if (demo) { stopDemo(); newText(true) }
    else pauseRun()
    try { ta.blur() } catch {}
    syncHero()
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
  })
  const offResume = ctx.onResume?.(() => { app.classList.remove('paused'); kick() })
  const offTheme = ctx.onThemeChange?.(() => { applyVars(); drawGauge(); renderResult(); renderData() })
  cleanups.push(() => { try { offPause?.() } catch {} try { offResume?.() } catch {} try { offTheme?.() } catch {} })
  let roT = 0, lastW = 0
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const w = sc.clientWidth
    if (!w || w === lastW) return
    lastW = w
    clearTimeout(roT)
    roT = setTimeout(() => { placeCaret(); renderResult(); renderData() }, 120)
  }) : null
  ro?.observe(sc)
  cleanups.push(() => { ro?.disconnect(); clearTimeout(roT) })

  // ───────────────────────── load ─────────────────────────
  const valid = (v) => v && typeof v === 'object' && Number.isFinite(v.wpm) && Number.isFinite(v.t) && (v.mode === 'words' || v.mode === 'passage')
  async function load() {
    loadState = 'loading'
    renderData(); syncHero()
    try {
      const rows = await ctx.store.list()
      runs = (rows || []).filter((r) => String(r.key).startsWith('run:') && valid(r.value)).map((r) => ({
        ...r.value, id: String(r.key).slice(4), acc: Number(r.value.acc) || 0, raw: Number(r.value.raw) || 0, cons: Number(r.value.cons) || 0,
        ok: Number(r.value.ok) || 0, bad: Number(r.value.bad) || 0, secs: Number(r.value.secs) || 0,
        series: Array.isArray(r.value.series) ? r.value.series : [], errs: Array.isArray(r.value.errs) ? r.value.errs : []
      }))
      if (lastResult && !lastResult.demo && !runs.some((x) => x.id === lastResult.rec.id)) runs.push(lastResult.rec)
      runs.sort((a, b) => a.t - b.t)
      loadState = 'ok'
    } catch (e) {
      loadState = 'error'
      loadErr = String(e?.message || e || '')
    }
    renderData(); syncHero()
  }

  newText(false)
  await load()
}
