// nexow:mobile-ready
// Daily Prompt — one reflective question a day, written on a page of its own. Answer today's
// question (or ask for another one, up to two swaps a day), keep a streak, catch up on a
// missed day from the month calendar, and browse every answer in a searchable archive with
// theme filters, favorites, a reading sheet and "Surprise me". When a question comes back
// around (the deck cycles), the last answer you gave to it is shown beside the new one.
//
// STORAGE (ctx.store — one key per day, so two devices never clobber each other)
//   a:<YYYY-MM-DD> -> { d: local day, qid: question id, q: question text, cat: theme id,
//                      text: the answer (≤ 4000 chars), at: ms of the last edit,
//                      fav?: true, sample?: true on the first-run examples }
//   meta           -> { seeded: true }   examples are only ever added once
// ctx.state keeps UI prefs and the unsent draft only: tab, cat, fav, swap {d, n}, draft {d, text}.
// Dates are LOCAL calendar days (getFullYear/getMonth/getDate), so DST never shifts a day.
// Nothing touches the network: the question deck is built into the widget.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('dpw')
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
    // Signature: berry ink on warm paper — a letterpress journal, not a dashboard.
    const ac = dark ? '#f291b5' : '#9c2457'
    const ac2 = dark ? '#f7b08f' : '#d0694a'
    const bg = dark ? mix(bg0, '#1d0f17', 0.55) : mix(bg0, '#f5ede3', 0.9)
    const sf = dark ? mix(bg, '#ffffff', 0.055) : '#fffcf7'
    PAL = { ac, ac2, tx, bg }
    const v = {
      '--bg': bg,
      '--sf': sf,
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix(bg, '#9c6a4a', 0.1),
      '--knob': dark ? mix(bg, '#ffffff', 0.2) : sf,
      '--tx': tx,
      '--mu': mix(tx, bg, 0.47),
      '--hair': dark ? mix(bg, tx, 0.14) : mix('#fffcf7', '#5a2a1a', 0.12),
      '--margin': dark ? 'rgba(247,176,143,.28)' : 'rgba(208,105,74,.32)',
      '--rule': dark ? mix(sf, tx, 0.09) : mix('#fffcf7', '#9c2457', 0.11),
      '--ac': ac,
      '--ac2': ac2,
      '--ac-soft': dark ? mix(bg, ac, 0.2) : mix('#fffcf7', ac, 0.1),
      '--ac-ink': dark ? '#2a0c1b' : '#ffffff',
      '--good': dark ? '#7fd9a8' : '#2f7a52',
      '--warn': dark ? '#ff9a8a' : '#c0392b',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(80,30,20,.05), 0 8px 24px rgba(80,30,20,.07)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.62)' : 'rgba(40,14,24,.34)',
      '--ink': dark ? 'linear-gradient(150deg,#3a1229 0%,#6d1f45 52%,#9a4a3c 100%)' : 'linear-gradient(150deg,#5e1033 0%,#9c2457 50%,#d0694a 100%)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y || 2000, (m || 1) - 1, d || 1) }
  const validKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k || '')) && !isNaN(parseKey(k))
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayKey = () => keyOf(new Date())
  const shiftKey = (k, n) => keyOf(addDays(parseKey(k), n))
  const dayNum = (k) => { const d = parseKey(k); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5) }
  const dayOfYear = (k) => { const d = parseKey(k); return Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 1)) / 864e5) + 1 }
  const fmtLong = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric' })
  const fmtFull = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  const fmtMonD = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const fmtMonY = new Intl.DateTimeFormat(LOC, { month: 'long', year: 'numeric' })
  const fmtMon = new Intl.DateTimeFormat(LOC, { month: 'long' })
  const fmtWd = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const fmtWdN = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const words = (s) => (String(s || '').trim().match(/\S+/g) || []).length
  const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`
  const MAXLEN = 4000
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    shuffle: '<path d="M4 7h3.5c2 0 3.2 1 4.3 2.7l1.4 2.2c1.1 1.8 2.3 2.8 4.3 2.8H20M17 12l3 2.7-3 2.8M4 17h3.5c1.4 0 2.4-.5 3.2-1.4M13.3 8.4c.8-.9 1.8-1.4 3.2-1.4H20M17 4.2 20 7l-3 2.8"/>',
    pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    left: '<path d="M15 5l-7 7 7 7"/>',
    right: '<path d="M9 5l7 7-7 7"/>',
    drop: '<path d="M12 3.5c3.4 4.1 5.6 7.2 5.6 10A5.6 5.6 0 0 1 12 19.1a5.6 5.6 0 0 1-5.6-5.6c0-2.8 2.2-5.9 5.6-10z"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6"/>',
    book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5zM4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'
  }

  // ───────────────────────── the deck ─────────────────────────
  const CATS = [
    { id: 'self', label: 'Self' },
    { id: 'thanks', label: 'Gratitude' },
    { id: 'growth', label: 'Growth' },
    { id: 'people', label: 'People' },
    { id: 'memory', label: 'Memory' },
    { id: 'future', label: 'Future' }
  ]
  const CAT = Object.fromEntries(CATS.map((c) => [c.id, c]))
  const DECK_SRC = {
    self: [
      'When did you feel most like yourself this week?',
      'What are you holding onto that you could put down?',
      'What does a good day look like for you, honestly?',
      'What drained your energy today, and what gave some back?',
      'Which of your habits would you defend to anyone?',
      'What are you pretending not to know?',
      'What would you do with a free afternoon and no guilt?',
      'Which compliment do you secretly agree with?',
      'Where in your life do you feel most at ease?',
      'What is a small rule you live by?',
      'What emotion visited you most today?',
      'What do you need more of right now?',
      'What do you want to stop apologizing for?',
      'When did you last surprise yourself?'
    ],
    thanks: [
      'What small thing made today better than expected?',
      'What is something you own that quietly makes life easier?',
      'Which part of your routine are you grateful for?',
      'What did someone do for you recently that they might not remember?',
      'What view or place would you miss if it disappeared?',
      'What comfort did you take for granted today?',
      'Which skill of yours are you glad you learned?',
      'What made you laugh this week?',
      'What is a simple pleasure you never get tired of?',
      'Who made your work or day lighter lately?',
      'What problem did you not have today?',
      'What sound, taste or smell did you enjoy today?',
      'What is going right that you have not noticed out loud?',
      'What would you thank your body for today?'
    ],
    growth: [
      'What’s something you’re learning slowly, and that’s fine?',
      'What mistake taught you the most this year?',
      'What is one thing you would do differently about today?',
      'Which fear got a little smaller recently?',
      'What feedback have you been avoiding?',
      'What would the bravest version of you do this week?',
      'What did you finish, even if it was small?',
      'What is a belief you have changed your mind about?',
      'Where are you playing it too safe?',
      'What is hard right now that will be easy in a year?',
      'What question would you like to get better at answering?',
      'What did you say no to, and was it right?',
      'What would you try if you knew no one was watching?',
      'What progress are you too close to see?'
    ],
    people: [
      'Who would you like to thank, and for what?',
      'Who do you miss right now?',
      'Who made you feel understood recently?',
      'What conversation do you keep postponing?',
      'Who taught you something without trying to?',
      'Which friendship would you like to tend more?',
      'What do the people closest to you not know about your week?',
      'Who could use a message from you today?',
      'What is something kind a stranger did for you once?',
      'Who do you admire, and what exactly is it?',
      'What do you hope people feel after spending time with you?',
      'Whose advice turned out to be right?',
      'Who would you call with good news first?',
      'What is a tradition you share with someone?'
    ],
    memory: [
      'What’s a smell that takes you straight back somewhere?',
      'What did you love doing at ten years old?',
      'What is the best meal you remember, and who was there?',
      'What is a place from childhood you can still walk through in your head?',
      'What song brings back a specific summer?',
      'What is a small moment from this month you want to keep?',
      'What did you believe as a kid that makes you smile now?',
      'What is the kindest thing a teacher ever did for you?',
      'What object from your past would you rescue first?',
      'What was the last time you lost track of time?',
      'What day would you like to live once more, unchanged?',
      'What did a grandparent or elder teach you?',
      'What adventure did you have that nobody believes?',
      'What made home feel like home growing up?'
    ],
    future: [
      'What would make next week feel like a good one?',
      'What are you looking forward to, however small?',
      'What do you want to be true one year from today?',
      'What is one thing you could make easier for future you?',
      'Where would you go if you could leave tomorrow?',
      'What would you like to learn before the year ends?',
      'What do you want more of in the next season of life?',
      'What is a tiny step toward something big you want?',
      'What would you like to be remembered for at work?',
      'What are you saving that you should start using?',
      'What do you hope to say yes to soon?',
      'What would a perfect ordinary Tuesday look like next year?',
      'What will you do this weekend just for you?',
      'What letter would you write to yourself in five years?'
    ]
  }
  const DECK = []
  for (const c of CATS) DECK_SRC[c.id].forEach((q, i) => DECK.push({ id: `${c.id}-${i + 1}`, cat: c.id, q }))
  const QBY = Object.fromEntries(DECK.map((x) => [x.id, x]))
  const N = DECK.length // 84; 37 and 29 are coprime with it, so the deck cycles through every card
  const MAX_SWAPS = 2
  const promptFor = (k, n = 0) => DECK[(((dayNum(k) * 37 + 11 + n * 29) % N) + N) % N]

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'dp-app'
  app.innerHTML = `
<style>
#root.dpw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.dpw>#dp-app{overflow:hidden!important;min-height:0}
#dp-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#dp-app *{box-sizing:border-box}
#dp-app .serif{font-family:"New York","Iowan Old Style","Charter","Georgia",ui-serif,serif}
#root #dp-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s,opacity .2s,background-color .2s;user-select:none;-webkit-user-select:none}
#root #dp-app button[disabled]{cursor:default}
#root #dp-app svg{max-height:none!important;max-width:none!important}
#root #dp-app :is(h1,h2,h3,p,label,li){overflow-wrap:normal}
#root #dp-app :is(.tab,.swap,.save,.ghost,.edit,.day.on,.day.miss,.ent,.chip,.iconbtn,.pill,.cta,.del,.nav,.fav,.surp,.last):not([disabled]):active{transform:scale(.96)}
#dp-app .ic{width:20px;height:20px;flex:none}
#dp-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
/* header */
#dp-app .hd{display:flex;flex-wrap:wrap;align-items:center;gap:2px 10px;padding:4px 2px 0}
#dp-app .hd .eyebrow{flex:1 0 100%}
#dp-app .hd h1{flex:1;min-width:0}
#dp-app .eyebrow{font-size:12.5px;font-weight:750;letter-spacing:.08em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dp-app h1{margin:0;font-size:clamp(26px,7.9vw,31px);line-height:1.08;font-weight:700;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dp-app .streak{flex:none;display:flex;align-items:center;gap:6px;height:34px;padding:0 13px 0 10px;border-radius:17px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:14px;font-weight:750;white-space:nowrap}
@media (max-width:374px){#dp-app .streak{font-size:13px;padding:0 11px 0 9px;gap:5px}}
#dp-app .streak .ic{width:17px;height:17px;color:var(--ac)}
#dp-app .streak.cold .ic{color:var(--mu)}
#dp-app .tabs{position:relative;display:flex;margin-top:14px;padding:4px;border-radius:16px;background:var(--sf2)}
#root #dp-app .tab{position:relative;z-index:1;flex:1;height:36px;border-radius:12px;font-size:14.5px;font-weight:700;color:var(--mu)}
#root #dp-app .tab.on{color:var(--tx)}
#dp-app .tabs .knob{position:absolute;top:4px;bottom:4px;left:4px;width:calc(50% - 4px);border-radius:12px;background:var(--knob);box-shadow:0 1px 4px rgba(60,20,20,.12);transition:transform .32s cubic-bezier(.2,.85,.25,1)}
#dp-app .tabs.r .knob{transform:translateX(100%)}
#dp-app .tab small{margin-left:5px;font-size:12px;font-weight:700;opacity:.7}
/* banner */
#dp-app .banner{display:flex;align-items:center;gap:10px;margin-top:14px;padding:9px 9px 9px 14px;border-radius:18px;background:var(--ac-soft);font-size:13.5px;font-weight:600;animation:dp-in .45s both}
#dp-app .banner span{flex:1;min-width:0;line-height:1.3}
#root #dp-app .ghost{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--ac);font-weight:750;font-size:13.5px;flex:none;box-shadow:var(--shadow)}
/* the question card */
#dp-app .qcard{position:relative;margin-top:14px;padding:18px 18px 16px;border-radius:26px;color:#fff6ee;background:var(--ink);overflow:hidden;box-shadow:0 16px 34px rgba(110,20,60,.28);animation:dp-in .5s both}
#dp-app .qcard::before{content:"";position:absolute;inset:0;background:radial-gradient(120% 80% at 100% 0%,rgba(255,220,190,.22),transparent 55%),repeating-linear-gradient(0deg,rgba(255,255,255,.035) 0 1px,transparent 1px 30px);pointer-events:none}
#dp-app .qcard .mark{position:absolute;right:12px;top:-34px;font-size:170px;line-height:1;opacity:.12;pointer-events:none;font-weight:700}
#dp-app .qtop{position:relative;display:flex;align-items:center;gap:8px}
#dp-app .tag{display:inline-flex;align-items:center;height:24px;padding:0 10px;border-radius:12px;background:rgba(255,255,255,.16);font-size:11.5px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;white-space:nowrap}
#dp-app .qno{margin-left:auto;font-size:12.5px;font-weight:650;opacity:.78;white-space:nowrap;letter-spacing:.02em}
#dp-app .qtext{position:relative;margin:14px 0 0;font-size:clamp(24px,7.2vw,29px);line-height:1.2;font-weight:600;letter-spacing:-.005em;text-wrap:balance;min-height:2.4em}
#dp-app .qtext.flip{animation:dp-flip .42s cubic-bezier(.2,.8,.2,1) both}
#dp-app .qfoot{position:relative;display:flex;align-items:center;gap:10px;margin-top:16px}
#root #dp-app .swap{display:flex;align-items:center;gap:7px;height:40px;padding:0 15px 0 12px;border-radius:20px;background:rgba(255,255,255,.15);color:#fff;font-size:14px;font-weight:700}
#root #dp-app .swap[disabled]{opacity:.45}
#dp-app .swap .ic{width:18px;height:18px}
#dp-app .qfoot .left{font-size:12.5px;font-weight:650;opacity:.75;white-space:nowrap}
#dp-app .done{display:flex;align-items:center;gap:7px;height:32px;padding:0 12px 0 9px;border-radius:16px;background:rgba(255,255,255,.17);font-size:13px;font-weight:750;white-space:nowrap}
#dp-app .done .ic{width:16px;height:16px}
#dp-app .stamp{animation:dp-stamp .55s cubic-bezier(.2,1.5,.4,1) both}
/* writing page */
#dp-app .page{position:relative;margin-top:12px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);overflow:hidden;animation:dp-in .5s .05s both}
#dp-app :is(.page,.sheet-page)>:is(textarea.write,.answer){background-image:linear-gradient(90deg,transparent 44px,var(--margin) 44px 45px,transparent 45px),repeating-linear-gradient(180deg,transparent 0 29px,var(--rule) 29px 30px)!important}
#root #dp-app textarea.write{display:block;width:100%;min-height:210px;margin:0;padding:14px 18px 6px 58px;border:0;outline:0;resize:none;background:transparent;color:var(--tx);font-size:17.5px;line-height:30px;
  background-image:repeating-linear-gradient(180deg,transparent 0 29px,var(--rule) 29px 30px);background-attachment:local;background-position:0 8px;caret-color:var(--ac);-webkit-user-select:text;user-select:text}
#dp-app textarea.write::placeholder{color:var(--mu);opacity:.75;font-style:italic}
#dp-app .pfoot{display:flex;align-items:center;gap:10px;padding:8px 10px 10px 18px;border-top:1px solid var(--hair)}
#dp-app .wc{flex:1;min-width:0;font-size:13px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dp-app .wc b{color:var(--tx);font-weight:750}
#root #dp-app .save{display:flex;align-items:center;gap:7px;height:46px;padding:0 20px 0 16px;border-radius:23px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:15.5px;box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 32%,transparent)}
#root #dp-app .save[disabled]{opacity:.38;box-shadow:none}
#root #dp-app .save .ic{width:18px;height:18px}
#root #dp-app .edit{display:flex;align-items:center;gap:6px;height:40px;padding:0 14px;border-radius:20px;background:var(--ac-soft);color:var(--ac);font-weight:750;font-size:14px}
#dp-app .edit .ic{width:17px;height:17px}
#dp-app .answer{position:relative;padding:16px 18px 12px 58px;font-size:18px;line-height:30px;white-space:pre-wrap;overflow-wrap:anywhere;min-height:120px;
  background-image:repeating-linear-gradient(180deg,transparent 0 29px,var(--rule) 29px 30px);background-position:0 10px}
#dp-app .answer::before{content:"\\201C";position:absolute;left:14px;top:4px;font-size:46px;line-height:1;color:var(--ac);opacity:.55;font-family:Georgia,serif}
#dp-app .serr{padding:0 18px 8px 58px;font-size:13px;font-weight:650;color:var(--warn)}
#dp-app .serr:empty{display:none}
/* last time */
#root #dp-app .last{display:flex;gap:12px;width:100%;margin-top:12px;padding:13px 14px;border-radius:20px;background:var(--ac-soft);text-align:left;white-space:normal;animation:dp-in .5s .1s both}
#dp-app .last .ico{width:34px;height:34px;border-radius:12px;display:grid;place-items:center;background:var(--sf);color:var(--ac);flex:none}
#dp-app .last .ico .ic{width:18px;height:18px}
#dp-app .last .tx{flex:1;min-width:0}
#dp-app .last b{display:block;font-size:12.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--ac)}
#dp-app .last p{margin:3px 0 0;font-size:15px;line-height:1.38;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
/* cards */
#dp-app .card{margin-top:14px;padding:14px 14px 12px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);animation:dp-in .5s .12s both}
#dp-app .ch{display:flex;align-items:center;gap:6px}
#dp-app .ch h3{flex:1;min-width:0;margin:0;font-size:17px;font-weight:750;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dp-app .ch small{font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap}
#root #dp-app .nav{width:36px;height:36px;border-radius:18px;display:grid;place-items:center;background:var(--sf2);color:var(--tx);flex:none}
#root #dp-app .nav[disabled]{opacity:.3}
#dp-app .nav .ic{width:17px;height:17px}
#dp-app .wk{display:grid;grid-template-columns:repeat(7,1fr);margin-top:10px;font-size:11.5px;font-weight:750;color:var(--mu);text-align:center}
#dp-app .grid{display:grid;grid-template-columns:repeat(7,1fr);gap:5px 0;margin-top:4px;justify-items:center}
#root #dp-app .day{position:relative;width:38px;height:38px;border-radius:19px;display:grid;place-items:center;font-size:14px;font-weight:650;color:var(--mu);opacity:.4}
#root #dp-app .day.miss{opacity:1;color:color-mix(in srgb,var(--tx) 78%,var(--bg));box-shadow:inset 0 0 0 1px var(--hair)}
#root #dp-app .day.on{opacity:1;color:var(--ac-ink);background:linear-gradient(150deg,var(--ac),color-mix(in srgb,var(--ac) 55%,var(--ac2)));font-weight:800;animation:dp-pop .4s both}
#root #dp-app .day.on.ex{background:color-mix(in srgb,var(--ac) 42%,var(--sf));color:var(--tx)}
#root #dp-app .day.today{opacity:1;color:var(--ac);box-shadow:inset 0 0 0 2px var(--ac);font-weight:800}
#root #dp-app .day.today.on{color:var(--ac-ink);box-shadow:0 0 0 2px var(--sf),0 0 0 4px var(--ac)}
#dp-app .day.on.fv::after{content:"";position:absolute;top:2px;right:3px;width:7px;height:7px;border-radius:50%;background:var(--ac2);box-shadow:0 0 0 1.5px var(--sf)}
#dp-app .legend{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:10px;font-size:12px;color:var(--mu);font-weight:600}
#dp-app .legend span{display:flex;align-items:center;gap:6px;white-space:nowrap}
#dp-app .legend i{width:10px;height:10px;border-radius:50%;background:var(--ac)}
#dp-app .legend i.m{background:none;box-shadow:inset 0 0 0 1px var(--mu)}
#dp-app .legend i.f{background:var(--ac2)}
#dp-app .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:14px}
#dp-app .st{padding:12px 12px 11px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);min-width:0;animation:dp-in .5s both}
#dp-app .st .k{font-size:11.5px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dp-app .st .v{margin-top:5px;font-size:25px;font-weight:750;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dp-app .st .s{margin-top:2px;font-size:12px;line-height:1.25;font-weight:600;color:var(--mu)}
#dp-app .note{margin:16px 6px 0;font-size:12px;color:var(--mu);text-align:center;line-height:1.4}
/* archive */
#dp-app .sbar{display:flex;align-items:center;gap:8px;margin-top:14px;height:46px;padding:0 6px 0 14px;border-radius:23px;background:var(--sf);border:var(--border);box-shadow:var(--shadow)}
#dp-app .sbar .ic{width:18px;height:18px;color:var(--mu)}
#root #dp-app .sbar input{flex:1;min-width:0;height:44px;min-height:0;border:0;outline:0;background:transparent;color:var(--tx);font-size:16px;padding:0;-webkit-user-select:text;user-select:text}
#dp-app .sbar input::placeholder{color:var(--mu)}
#dp-app .sbar input::-webkit-search-cancel-button{-webkit-appearance:none;appearance:none}
#root #dp-app .sbar .iconbtn{width:34px;height:34px}
#root #dp-app .chips{max-width:none!important;display:flex;gap:7px;overflow-x:auto;scrollbar-width:none;margin:12px -16px -16px;padding:0 16px 18px;touch-action:pan-x pan-y}
#dp-app .chips::-webkit-scrollbar{display:none}
#root #dp-app .chip{flex:none;display:flex;align-items:center;gap:6px;height:36px;padding:0 14px;border-radius:18px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:14px;font-weight:700;color:var(--mu)}
#root #dp-app .chip.on{background:var(--ac);color:var(--ac-ink);box-shadow:none}
#dp-app .chip .ic{width:15px;height:15px}
#dp-app .chip small{font-size:12px;opacity:.7;font-weight:700}
#dp-app .sec{display:flex;align-items:baseline;gap:8px;margin:20px 4px 8px}
#dp-app .sec h3{flex:1;margin:0;font-size:19px;font-weight:700;letter-spacing:-.01em}
#dp-app .sec small{font-size:13px;color:var(--mu);font-weight:600}
#root #dp-app .ent{display:flex;gap:14px;width:100%;margin-top:10px;padding:14px 14px 13px;border-radius:22px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:left;white-space:normal;animation:dp-in .45s both}
#dp-app .ent .dt{flex:none;width:44px;text-align:center;line-height:1.05;padding-top:2px}
#dp-app .ent .dt b{display:block;font-size:24px;font-weight:700;letter-spacing:-.02em;color:var(--ac)}
#dp-app .ent .dt small{display:block;margin-top:3px;font-size:11.5px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;color:var(--mu)}
#dp-app .ent .bd{flex:1;min-width:0}
#dp-app .ent .eq{font-size:16.5px;line-height:1.28;font-weight:600}
#dp-app .ent .ea{margin-top:5px;font-size:14px;line-height:1.4;color:var(--mu);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#dp-app .ent .em{display:flex;align-items:center;gap:8px;margin-top:8px;font-size:12px;font-weight:650;color:var(--mu);white-space:nowrap}
#dp-app .ent .em .ic{width:14px;height:14px;color:var(--ac2)}
#dp-app .mini{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:6px;background:var(--ac-soft);color:var(--ac);font-size:10.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase}
#dp-app .mini.ex{background:var(--sf2);color:var(--mu)}
#dp-app mark{background:color-mix(in srgb,var(--ac2) 32%,transparent);color:inherit;border-radius:3px;padding:0 1px}
#root #dp-app .surp{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:48px;margin-top:14px;border-radius:24px;background:var(--ac-soft);color:var(--ac);font-weight:750;font-size:15px}
#dp-app .surp .ic{width:18px;height:18px}
#dp-app .blank{margin-top:16px;padding:30px 22px 26px;border-radius:26px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center;animation:dp-in .45s both}
#dp-app .blank .art{width:62px;height:62px;margin:0 auto 12px;border-radius:20px;display:grid;place-items:center;background:var(--ac-soft);color:var(--ac)}
#dp-app .blank .art .ic{width:30px;height:30px}
#dp-app .blank b{display:block;font-size:19px;font-weight:700}
#dp-app .blank p{margin:6px auto 16px;max-width:270px;font-size:14px;line-height:1.4;color:var(--mu)}
#root #dp-app .cta{height:46px;padding:0 22px;border-radius:23px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:15px}
/* skeleton + error */
#dp-app .sk{border-radius:22px;background:linear-gradient(90deg,var(--sf2) 25%,color-mix(in srgb,var(--sf2) 40%,var(--sf)) 50%,var(--sf2) 75%);background-size:200% 100%;animation:dp-sh 1.3s linear infinite}
#dp-app .err{margin-top:40px;padding:26px 20px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center}
#dp-app .err b{display:block;font-size:18px;font-weight:750}
#dp-app .err p{margin:6px 0 16px;color:var(--mu);font-size:14px}
/* sheet */
#dp-app .layer{position:absolute;inset:0;z-index:20;display:none;max-width:none!important;max-height:none!important}
#dp-app .layer.show{display:block}
#dp-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#dp-app .layer.open .scrim{opacity:1}
#dp-app .panel{position:absolute;left:0;right:0;bottom:0;max-height:92%;display:flex;flex-direction:column;border-radius:28px 28px 0 0;background:var(--sf);box-shadow:0 -10px 40px rgba(40,10,20,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.85,.25,1);max-width:none!important}
#dp-app .layer.open .panel{transform:translateY(0)}
#dp-app .panel.drag{transition:none}
#dp-app .grab{display:grid;place-items:center;height:22px;flex:none;cursor:grab;touch-action:none}
#dp-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#dp-app .sbody{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 18px max(14px,env(safe-area-inset-bottom))}
#dp-app .shd{display:flex;align-items:center;gap:8px;padding:2px 0 8px;touch-action:none}
#dp-app .shd .dd{flex:1;min-width:0}
#dp-app .shd .dd b{display:block;font-size:17px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dp-app .shd .dd small{display:block;font-size:12.5px;font-weight:600;color:var(--mu);white-space:nowrap}
#root #dp-app .iconbtn{width:40px;height:40px;border-radius:20px;background:var(--sf2);display:grid;place-items:center;color:var(--mu);flex:none}
#root #dp-app .iconbtn[disabled]{opacity:.3}
#root #dp-app .iconbtn.fav.on{color:var(--ac);background:var(--ac-soft)}
#dp-app .iconbtn.fav.on .ic{fill:currentColor}
#dp-app .sq{margin:6px 0 0;font-size:24px;line-height:1.22;font-weight:600;text-wrap:balance}
#dp-app .stag{display:flex;align-items:center;gap:8px;margin-top:10px}
#dp-app .sheet-page{position:relative;margin:14px -4px 0;border-radius:20px;background:var(--bg);overflow:hidden}
#dp-app .sheet-page .answer{min-height:150px}
#dp-app .sheet-page textarea.write{min-height:220px}
#dp-app .sact{position:sticky;bottom:0;z-index:2;display:flex;gap:10px;margin-top:4px;padding:10px 0 4px;background:var(--sf)}
#root #dp-app .del{display:flex;align-items:center;gap:6px;height:50px;padding:0 18px;border-radius:25px;color:var(--warn);background:color-mix(in srgb,var(--warn) 11%,transparent);font-weight:750;font-size:15px}
#root #dp-app .del.arm{background:var(--warn);color:#fff}
#dp-app .del .ic{width:18px;height:18px}
#root #dp-app .sact .save{flex:1;justify-content:center;height:50px}
#root #dp-app .pill{flex:1;height:50px;border-radius:25px;background:var(--sf2);font-weight:750;font-size:15px;display:flex;align-items:center;justify-content:center;gap:7px}
#dp-app .pill .ic{width:18px;height:18px}
/* toast + fx */
#root #dp-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;min-height:50px;border-radius:22px;background:#2a1020;color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.28);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #dp-app.sheet-on .toast{bottom:calc(max(14px,env(safe-area-inset-bottom)) + 76px)}
#root #dp-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#dp-app .toast span{overflow:hidden;text-overflow:ellipsis;padding-right:6px}
#root #dp-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#ffb6cf;font-weight:750}
#dp-app .toast.noact{padding-right:16px}
#dp-app .toast.noact button{display:none}
#root #dp-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card (small embeds) */
#dp-app.compact .scroll{display:flex;flex-direction:column;padding:10px 12px 12px;overflow:hidden}
#dp-app.compact .qcard{flex:1 1 auto;display:flex;flex-direction:column;min-height:0}
#dp-app.compact .qcard>*{flex:none}
#dp-app.compact .qfoot{margin-top:auto;padding-top:10px}
#dp-app.compact .wait{display:flex}
#dp-app .wait{display:none}
#root #dp-app.compact :is(.tabs,.banner,.page,.last,.card,.stats,.note,.swap,.qfoot .left){display:none}
#dp-app.compact h1{font-size:21px}
#dp-app.compact .eyebrow{font-size:11px}
#dp-app.compact .hd{padding:0}
#dp-app.compact .streak{height:32px;font-size:13px}
#dp-app.compact .qcard{margin-top:10px;padding:14px 16px 14px;border-radius:22px}
#dp-app.compact .qtext{font-size:23px;margin-top:10px;min-height:0}
#dp-app .cpeek{position:relative;margin-top:10px;font-size:14px;line-height:1.38;opacity:.9;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#dp-app:not(.compact) .cpeek{display:none}
@keyframes dp-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes dp-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes dp-flip{0%{opacity:0;transform:translateY(14px) rotateX(35deg)}100%{opacity:1;transform:none}}
@keyframes dp-stamp{0%{opacity:0;transform:scale(1.6) rotate(-8deg)}100%{opacity:1;transform:none}}
@keyframes dp-pop{0%{transform:scale(.6);opacity:0}70%{transform:scale(1.08)}100%{transform:none;opacity:1}}
@media (prefers-reduced-motion: reduce){#dp-app *,#dp-app *::before{animation:none!important;transition:none!important}}
</style>
<div class="scroll" role="main"></div>
<div class="layer" aria-hidden="true"><div class="scrim"></div><div class="panel" role="dialog" aria-modal="true" aria-label="Entry"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast noact" role="status" aria-live="polite"><span></span><button type="button">Undo</button></div>`
  root.appendChild(app)
  const scroller = app.querySelector('.scroll')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const grab = app.querySelector('.grab')
  const toastEl = app.querySelector('.toast')
  applyVars()

  // compact layout for small embeds (a dashboard card rather than the full screen)
  const fit = () => { const h = app.clientHeight || root.clientHeight || innerHeight; app.classList.toggle('compact', h > 0 && h < 440) }
  fit()
  let ro = null
  try { ro = new ResizeObserver(fit); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}

  // ───────────────────────── state ─────────────────────────
  const entries = new Map() // d -> entry
  let loaded = false
  const st0 = ctx.state || {}
  let tab = st0.tab === 'archive' ? 'archive' : 'today'
  let fcat = CAT[st0.cat] ? st0.cat : 'all'
  let favOnly = !!st0.fav
  let query = ''
  let monthOff = 0
  let editingToday = false
  let draft = st0.draft && typeof st0.draft.text === 'string' && st0.draft.d === todayKey() ? String(st0.draft.text).slice(0, MAXLEN) : ''
  let swap = st0.swap && st0.swap.d === todayKey() ? Math.max(0, Math.min(MAX_SWAPS, Number(st0.swap.n) || 0)) : 0
  let swapDay = todayKey()
  let flipQ = false
  let justSaved = ''
  const setState = (p) => { try { ctx.setState?.(p) } catch {} }
  let draftT = 0
  const saveDraftSoon = () => { clearTimeout(draftT); setState({ draft: draft ? { ...(ctx.state?.draft || {}), schemaVersion: 1, d: todayKey(), text: draft } : null }) }
  cleanups.push(() => clearTimeout(draftT))

  function sanitize(v, k) {
    if (!v || typeof v !== 'object') return null
    const d = validKey(v.d) ? v.d : k && validKey(k.slice(2)) ? k.slice(2) : null
    if (!d) return null
    const text = String(v.text ?? '').slice(0, MAXLEN)
    if (!text.trim()) return null
    const card = QBY[v.qid]
    const q = String(v.q || card?.q || 'A question').slice(0, 300)
    const cat = CAT[v.cat] ? v.cat : card?.cat || 'self'
    return { d, qid: String(v.qid || ''), q, cat, text, at: Number(v.at) || 0, fav: !!v.fav, sample: !!v.sample }
  }
  const put = async (e) => {
    const { d, qid, q, cat, text, at, fav, sample } = e
    const val = { d, qid, q, cat, text, at }
    if (fav) val.fav = true
    if (sample) val.sample = true
    await ctx.store.put('a:' + d, val)
  }
  const del = (d) => Promise.resolve().then(() => ctx.store.delete('a:' + d)).catch(() => toast('Couldn’t delete — it will reappear on reload'))

  // ───────────────────────── derived ─────────────────────────
  const sorted = () => [...entries.values()].sort((a, b) => (a.d < b.d ? 1 : -1))
  const hasSamples = () => [...entries.values()].some((e) => e.sample)
  function streakInfo() {
    const t = todayKey()
    let k = entries.has(t) ? t : shiftKey(t, -1)
    let cur = 0
    while (entries.has(k)) { cur++; k = shiftKey(k, -1) }
    let best = 0, run = 0, prev = null
    for (const d of [...entries.keys()].sort()) {
      run = prev && shiftKey(prev, 1) === d ? run + 1 : 1
      best = Math.max(best, run); prev = d
    }
    return { cur, best, today: entries.has(t) }
  }
  const totalWords = () => { let n = 0; for (const e of entries.values()) n += words(e.text); return n }
  const todaysCard = () => {
    const t = todayKey(), e = entries.get(t)
    if (e) return QBY[e.qid] || { id: e.qid, cat: e.cat, q: e.q }
    return promptFor(t, swap)
  }
  const lastAnswer = (qid, notD) => sorted().find((e) => e.qid === qid && e.d !== notD && !e.sample) || null

  // ───────────────────────── toast ─────────────────────────
  let toastT = 0, undoFn = null
  function toast(msg, undo) {
    toastEl.querySelector('span').textContent = msg
    undoFn = undo || null
    toastEl.classList.toggle('noact', !undo)
    toastEl.classList.add('on')
    clearTimeout(toastT)
    toastT = setTimeout(() => { toastEl.classList.remove('on'); undoFn = null }, undo ? 5200 : 2600)
  }
  toastEl.querySelector('button').addEventListener('click', () => { const f = undoFn; undoFn = null; toastEl.classList.remove('on'); f?.() })
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── ink burst (one rAF loop, idle when nothing moves) ─────────────────────────
  let fx = null, fxc = null, parts = [], raf = 0
  function loop() {
    const w = fx.width, h = fx.height, dpr = fx._dpr
    fxc.clearRect(0, 0, w, h)
    parts = parts.filter((p) => p.life > 0)
    for (const p of parts) {
      p.vy += 0.16; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.life -= 1; p.r *= 0.992
      fxc.globalAlpha = Math.max(0, Math.min(1, p.life / 34))
      fxc.fillStyle = p.c
      fxc.beginPath()
      if (p.k) { fxc.ellipse(p.x * dpr, p.y * dpr, p.r * dpr * 1.4, p.r * dpr * 0.7, Math.atan2(p.vy, p.vx), 0, Math.PI * 2) }
      else fxc.arc(p.x * dpr, p.y * dpr, p.r * dpr, 0, Math.PI * 2)
      fxc.fill()
    }
    fxc.globalAlpha = 1
    if (!parts.length) { fx.remove(); fx = null; raf = 0; return }
    raf = (ctx.paused ? 0 : requestAnimationFrame(loop))
  }
  function burst(x, y, big) {
    if (reduced) return
    if (!fx) {
      fx = document.createElement('canvas'); fx.className = 'fx'
      const dpr = Math.min(2, devicePixelRatio || 1)
      fx._dpr = dpr; fx.width = app.clientWidth * dpr; fx.height = app.clientHeight * dpr
      app.appendChild(fx); fxc = fx.getContext('2d')
    }
    const cols = [PAL.ac, PAL.ac2, dark ? '#ffe2d0' : '#f2c7a5', PAL.ac]
    const n = big ? 70 : 34
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = (big ? 3 : 2) + Math.random() * (big ? 6 : 4.2)
      parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 3, r: 2 + Math.random() * (big ? 4.5 : 3.4), life: 44 + Math.random() * 30, c: cols[i % cols.length], k: Math.random() < 0.4 })
    }
    if (!raf) raf = requestAnimationFrame(loop)
  }
  cleanups.push(() => { cancelAnimationFrame(raf); raf = 0 })
  const burstFrom = (el, big) => {
    if (!el) return
    const r = el.getBoundingClientRect(), a = app.getBoundingClientRect()
    burst(r.left - a.left + r.width / 2, r.top - a.top + r.height / 2, big)
  }

  // ───────────────────────── render: shell pieces ─────────────────────────
  function header() {
    const s = streakInfo(), t = todayKey()
    const lbl = s.cur ? `${nf.format(s.cur)}-day streak` : 'Start a streak'
    return `<div class="hd"><div class="eyebrow">${esc(fmtLong.format(parseKey(t)))}</div><h1 class="serif">Daily Prompt</h1>
      <div class="streak ${s.cur ? '' : 'cold'}" title="${s.today ? 'Today is answered' : 'Answer today to keep it going'}">${ic(I.drop)}<span>${esc(lbl)}</span></div></div>
      <div class="tabs ${tab === 'archive' ? 'r' : ''}" role="tablist"><i class="knob"></i>
        <button class="tab ${tab === 'today' ? 'on' : ''}" role="tab" aria-selected="${tab === 'today'}" data-tab="today">Today</button>
        <button class="tab ${tab === 'archive' ? 'on' : ''}" role="tab" aria-selected="${tab === 'archive'}" data-tab="archive">Archive<small>${nf.format(entries.size)}</small></button></div>`
  }
  const banner = () => hasSamples()
    ? `<div class="banner"><span>These are example answers, so you can look around.</span><button class="ghost" data-act="clear-ex">Clear examples</button></div>` : ''

  function viewToday() {
    const t = todayKey(), e = entries.get(t), card = todaysCard()
    const editing = !e || editingToday
    const left = MAX_SWAPS - swap
    const prev = lastAnswer(card.id, t)
    const st = streakInfo()
    const cat = CAT[card.cat]?.label || 'Reflect'
    let foot
    if (e && !editingToday) foot = `<span class="done ${justSaved === t ? 'stamp' : ''}">${ic(I.check)}Answered${e.at ? ' · ' + esc(fmtTime.format(new Date(e.at))) : ''}</span>`
    else if (e) foot = `<span class="done">${ic(I.pen)}Editing</span>`
    else foot = `<span class="done wait">${ic(I.pen)}Waiting for your answer</span><button class="swap" data-act="swap" ${left <= 0 ? 'disabled' : ''} aria-label="Another question">${ic(I.shuffle)}Another one</button><span class="left">${left > 0 ? `${left} swap${left === 1 ? '' : 's'} left today` : 'This one’s yours'}</span>`
    const pageHtml = editing
      ? `<div class="page"><textarea class="write serif" data-w="today" maxlength="${MAXLEN}" placeholder="Write a few honest lines…" aria-label="Your answer" enterkeyhint="enter" autocapitalize="sentences">${esc(e && editingToday ? e.text : draft)}</textarea>
          <div class="serr" data-serr="today"></div>
          <div class="pfoot"><span class="wc" data-wc="today">${wcLabel(e && editingToday ? e.text : draft)}</span>
          ${e ? `<button class="edit" data-act="cancel-edit">Cancel</button>` : ''}
          <button class="save" data-act="save-today" ${(e && editingToday ? e.text : draft).trim() ? '' : 'disabled'}>${ic(I.check)}${e ? 'Update' : 'Save'}</button></div></div>`
      : `<div class="page"><div class="answer serif">${esc(e.text)}</div>
          <div class="pfoot"><span class="wc"><b>${plural(words(e.text), 'word', 'words')}</b>${e.sample ? ' · example' : ''}</span>
          <button class="edit" data-act="edit-today">${ic(I.pen)}Edit</button></div></div>`
    const prevHtml = prev ? `<button class="last" data-open="${prev.d}"><span class="ico">${ic(I.clock)}</span><span class="tx"><b>You answered this ${esc(fmtMonD.format(parseKey(prev.d)))}${parseKey(prev.d).getFullYear() !== new Date().getFullYear() ? ', ' + parseKey(prev.d).getFullYear() : ''}</b><p class="serif">${esc(prev.text)}</p></span></button>` : ''
    return `${banner()}
      <div class="qcard"><div class="mark serif" aria-hidden="true">?</div>
        <div class="qtop"><span class="tag">${esc(cat)}</span><span class="qno">No. ${dayOfYear(t)}</span></div>
        <p class="qtext serif ${flipQ ? 'flip' : ''}">${esc(card.q)}</p>
        ${e && !editingToday ? `<p class="cpeek serif">“${esc(e.text)}”</p>` : ''}
        <div class="qfoot">${foot}</div></div>
      ${pageHtml}
      ${prevHtml}
      ${monthCard()}
      <div class="stats">
        <div class="st"><div class="k">Answers</div><div class="v">${nf.format(entries.size)}</div><div class="s">${esc(answeredThisMonth())}</div></div>
        <div class="st"><div class="k">Best run</div><div class="v">${nf.format(st.best)}</div><div class="s">${st.best === 1 ? 'day' : 'days'} in a row</div></div>
        <div class="st"><div class="k">Words</div><div class="v">${compact(totalWords())}</div><div class="s">${entries.size ? `≈ ${nf.format(Math.round(totalWords() / entries.size))} per day` : 'written so far'}</div></div>
      </div>
      <p class="note">One question a day, ${N} in the deck. Answers stay in this widget’s storage.</p>`
  }
  const compact = (n) => (n >= 10000 ? new Intl.NumberFormat(LOC, { notation: 'compact', maximumFractionDigits: 1 }).format(n) : nf.format(n))
  function answeredThisMonth() {
    const t = new Date(), pre = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-`
    let n = 0; for (const k of entries.keys()) if (k.startsWith(pre)) n++
    return `${nf.format(n)} this month`
  }
  function wcLabel(s) {
    const w = words(s)
    return w ? `<b>${plural(w, 'word', 'words')}</b>` : 'Saved as you go'
  }

  function monthCard() {
    const now = new Date()
    const m0 = new Date(now.getFullYear(), now.getMonth() + monthOff, 1)
    const days = new Date(m0.getFullYear(), m0.getMonth() + 1, 0).getDate()
    const lead = m0.getDay()
    const t = todayKey()
    let cells = '', count = 0, elapsed = 0
    for (let i = 0; i < lead; i++) cells += '<span></span>'
    for (let d = 1; d <= days; d++) {
      const k = keyOf(new Date(m0.getFullYear(), m0.getMonth(), d))
      const e = entries.get(k)
      const fut = k > t
      if (!fut) elapsed++
      if (e) count++
      const cls = ['day', e ? 'on' : fut ? '' : 'miss', k === t ? 'today' : '', e?.sample ? 'ex' : '', e?.fav ? 'fv' : ''].join(' ')
      const lab = `${fmtLong.format(parseKey(k))}${e ? ', answered' : fut ? '' : ', not answered'}`
      cells += `<button class="${cls}" data-day="${k}" ${fut ? 'disabled' : ''} aria-label="${esc(lab)}" style="animation-delay:${reduced ? 0 : Math.min(d * 12, 360)}ms">${d}</button>`
    }
    let wk = ''
    for (let i = 0; i < 7; i++) wk += `<span>${esc(fmtWdN.format(new Date(2024, 0, 7 + i)))}</span>`
    const sub = monthOff === 0 ? `${nf.format(count)} of ${nf.format(elapsed)} days` : `${nf.format(count)} answered`
    return `<div class="card"><div class="ch"><button class="nav" data-month="-1" aria-label="Previous month" ${monthOff <= -24 ? 'disabled' : ''}>${ic(I.left)}</button>
        <h3 style="text-align:center">${esc(monthOff === 0 || m0.getFullYear() === now.getFullYear() ? fmtMon.format(m0) : fmtMonY.format(m0))} <small>· ${esc(sub)}</small></h3>
        <button class="nav" data-month="1" aria-label="Next month" ${monthOff >= 0 ? 'disabled' : ''}>${ic(I.right)}</button></div>
      <div class="wk">${wk}</div><div class="grid">${cells}</div>
      <div class="legend"><span><i></i>Answered</span><span><i class="m"></i>Tap to catch up</span><span><i class="f"></i>Favorite</span></div></div>`
  }

  // ───────────────────────── archive ─────────────────────────
  const hl = (s, q) => {
    if (!q) return esc(s)
    const rx = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi')
    return String(s).split(rx).map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part))).join('')
  }
  function snippet(text, q) {
    if (!q) return text
    const i = text.toLowerCase().indexOf(q.toLowerCase())
    if (i < 60) return text
    return '…' + text.slice(Math.max(0, i - 40))
  }
  function filtered() {
    const q = query.trim().toLowerCase()
    return sorted().filter((e) => (fcat === 'all' || e.cat === fcat) && (!favOnly || e.fav) && (!q || e.q.toLowerCase().includes(q) || e.text.toLowerCase().includes(q)))
  }
  function viewArchive() {
    const counts = {}
    for (const e of entries.values()) counts[e.cat] = (counts[e.cat] || 0) + 1
    const chips = [`<button class="chip ${fcat === 'all' && !favOnly ? 'on' : ''}" data-cat="all">All</button>`,
      `<button class="chip ${favOnly ? 'on' : ''}" data-act="fav-only" aria-pressed="${favOnly}">${ic(I.heart)}Favorites</button>`,
      ...CATS.filter((c) => counts[c.id]).map((c) => `<button class="chip ${fcat === c.id ? 'on' : ''}" data-cat="${c.id}">${esc(c.label)}<small>${counts[c.id]}</small></button>`)].join('')
    return `${banner()}
      <div class="sbar">${ic(I.search)}<input type="search" data-q placeholder="Search questions and answers" value="${esc(query)}" enterkeyhint="search" autocomplete="off" aria-label="Search"><button class="iconbtn" data-act="clear-q" aria-label="Clear search" style="${query ? '' : 'visibility:hidden'}">${ic(I.x)}</button></div>
      <div class="chips">${chips}</div>
      <div class="alist">${listHtml()}</div>`
  }
  function listHtml() {
    if (!entries.size) {
      return `<div class="blank"><div class="art">${ic(I.book)}</div><b>Your archive is empty</b><p>Every answer you write lands here, newest first, ready to reread.</p><button class="cta" data-tab="today">Answer today’s question</button></div>`
    }
    const list = filtered()
    if (!list.length) return `<div class="blank"><div class="art">${ic(I.search)}</div><b>Nothing matches</b><p>${query ? `No answer mentions “${esc(query.trim())}”.` : 'No entries in this filter yet.'}</p><button class="cta" data-act="reset-filter">Show everything</button></div>`
    const q = query.trim()
    let out = '', month = '', i = 0
    const byMonth = {}
    for (const e of list) { const m = e.d.slice(0, 7); byMonth[m] = (byMonth[m] || 0) + 1 }
    for (const e of list) {
      const m = e.d.slice(0, 7)
      if (m !== month) { month = m; out += `<div class="sec"><h3 class="serif">${esc(fmtMonY.format(parseKey(m + '-01')))}</h3><small>${plural(byMonth[m], 'answer', 'answers')}</small></div>` }
      const dd = parseKey(e.d)
      out += `<button class="ent" data-open="${e.d}" style="animation-delay:${reduced ? 0 : Math.min(i++ * 40, 400)}ms">
        <span class="dt"><b class="serif">${dd.getDate()}</b><small>${esc(fmtWd.format(dd))}</small></span>
        <span class="bd"><span class="eq serif" style="display:block">${hl(e.q, q)}</span><span class="ea" style="display:-webkit-box">${hl(snippet(e.text, q), q)}</span>
        <span class="em"><span class="mini">${esc(CAT[e.cat]?.label || '')}</span>${e.sample ? '<span class="mini ex">Example</span>' : ''}<span>${plural(words(e.text), 'word', 'words')}</span>${e.fav ? ic(I.heart) : ''}</span></span></button>`
    }
    if (list.length > 1) out += `<button class="surp" data-act="surprise">${ic(I.spark)}Surprise me with an old answer</button>`
    return out
  }

  function skeleton() {
    scroller.innerHTML = `<div class="hd"><div class="eyebrow">${esc(fmtLong.format(new Date()))}</div><h1 class="serif">Daily Prompt</h1></div>
      <div class="sk" style="height:44px;margin-top:14px;border-radius:16px"></div>
      <div class="sk" style="height:190px;margin-top:14px;border-radius:26px"></div>
      <div class="sk" style="height:230px;margin-top:12px;border-radius:24px"></div>`
  }

  function renderAll() {
    const keepScroll = scroller.scrollTop
    const sameTab = scroller.dataset.tab === tab
    scroller.dataset.tab = tab
    scroller.innerHTML = header() + (tab === 'today' ? viewToday() : viewArchive())
    if (sameTab) scroller.scrollTop = keepScroll
    flipQ = false
  }
  const refreshList = () => { const l = scroller.querySelector('.alist'); if (l) l.innerHTML = listHtml(); const c = scroller.querySelector('[data-act=clear-q]'); if (c) c.style.visibility = query ? '' : 'hidden' }

  // ───────────────────────── load + examples ─────────────────────────
  const SAMPLES = [
    [-1, 'What small thing made today better than expected?', 'The barista remembered my order and drew a tiny leaf in the foam. Silly, but it set the tone for the whole morning.', true],
    [-2, 'What’s something you’re learning slowly, and that’s fine?', 'Patience with sourdough. The third loaf was still flat, but it tasted like progress and I ate half of it standing up.'],
    [-3, 'Who would you like to thank, and for what?', 'Maya, for calling on Sunday without needing a reason. I want to be that kind of friend more often.'],
    [-5, 'When did you feel most like yourself this week?', 'Walking home on Thursday with headphones on and no plan. Ten minutes of nothing in particular felt like a reset.'],
    [-6, 'What would make next week feel like a good one?', 'Two early nights, one long run, and finally finishing the chapter I keep reopening.'],
    [-9, 'What’s a smell that takes you straight back somewhere?', 'Sunscreen and pine needles: the campsite by the lake, age nine, completely convinced I had seen a bear.', true],
    [-12, 'What are you holding onto that you could put down?', 'The idea that I have to reply to every message the same day. Nobody asked me to.']
  ]
  async function seedExamples() {
    const t = todayKey(), now = Date.now()
    const list = []
    const todays = new Set(Array.from({ length: MAX_SWAPS + 1 }, (_, n) => promptFor(t, n).id))
    for (const [off, q, text, fav] of SAMPLES) {
      const card = DECK.find((x) => x.q === q)
      if (!card || todays.has(card.id)) continue
      const d = shiftKey(t, off)
      list.push({ d, qid: card.id, q: card.q, cat: card.cat, text, at: now + off * 864e5 + 9 * 36e5, fav: !!fav, sample: true })
    }
    await ctx.store.put('meta', { seeded: true })
    for (const e of list) { entries.set(e.d, e); put(e).catch(() => {}) }
  }
  async function load() {
    skeleton()
    try {
      const rows = await ctx.store.list()
      entries.clear()
      let seeded = false
      for (const r of rows || []) {
        if (r?.key === 'meta') { seeded = !!r.value?.seeded; continue }
        if (!String(r?.key || '').startsWith('a:')) continue
        const e = sanitize(r.value, r.key)
        if (e) entries.set(e.d, e)
      }
      if (!seeded && !entries.size) { try { await seedExamples() } catch {} }
      loaded = true
      renderAll()
    } catch (e) {
      scroller.innerHTML = `<div class="hd"><div class="eyebrow">${esc(fmtLong.format(new Date()))}</div><h1 class="serif">Daily Prompt</h1></div>
        <div class="err" role="alert"><b>Couldn’t open your journal</b><p>${esc(e?.message || 'Storage is not reachable right now.')}</p><button class="cta" data-act="retry">Retry</button></div>`
    }
  }

  // ───────────────────────── actions ─────────────────────────
  async function saveToday(btn) {
    const t = todayKey(), old = entries.get(t)
    const ta = scroller.querySelector('textarea[data-w=today]')
    const text = String(ta?.value || '').slice(0, MAXLEN)
    if (!text.trim()) return
    const card = todaysCard()
    const before = streakInfo().cur
    const e = { d: t, qid: card.id, q: card.q, cat: card.cat, text, at: Date.now(), fav: !!old?.fav, sample: false }
    btn && (btn.disabled = true)
    try { await put(e) } catch {
      const se = scroller.querySelector('[data-serr=today]'); if (se) se.textContent = 'Couldn’t save — your words are kept here, try again.'
      btn && (btn.disabled = false); return
    }
    entries.set(t, e)
    draft = ''; editingToday = false; setState({ draft: null, swap: null })
    justSaved = t
    renderAll()
    scroller.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
    const s = streakInfo().cur
    const milestone = !old && [3, 7, 14, 21, 30, 50, 100, 200, 365].includes(s)
    toast(old ? 'Updated' : s >= 2 && s > before ? `Saved · ${s}-day streak` : `Saved · ${plural(words(text), 'word', 'words')}`)
    setTimeout(() => { burstFrom(scroller.querySelector('.qcard .done'), milestone); justSaved = '' }, 120)
  }

  function doSwap() {
    if (entries.has(todayKey()) || swap >= MAX_SWAPS) return
    swap++; swapDay = todayKey(); flipQ = true
    setState({ swap: { d: swapDay, n: swap } })
    const ta = scroller.querySelector('textarea[data-w=today]')
    if (ta) draft = ta.value
    renderAll()
  }

  async function clearExamples() {
    const ex = [...entries.values()].filter((e) => e.sample)
    ex.forEach((e) => entries.delete(e.d))
    renderAll()
    const gone = Promise.all(ex.map((e) => del(e.d)))
    toast(`Cleared ${plural(ex.length, 'example', 'examples')}`, () => { ex.forEach((e) => entries.set(e.d, e)); renderAll(); gone.then(() => Promise.all(ex.map(put))).catch(() => toast('Couldn’t restore the examples')) })
    await gone
  }

  // ───────────────────────── sheet: read / edit / catch up ─────────────────────────
  let sh = null // { d, mode: 'read'|'edit'|'new', n, text, arm }
  function openSheet(d) {
    if (!validKey(d) || d > todayKey()) return
    if (d === todayKey() && !entries.has(d)) { tab = 'today'; setState({ tab }); renderAll(); setTimeout(() => scroller.querySelector('textarea[data-w=today]')?.focus({ preventScroll: true }), 50); return }
    const e = entries.get(d)
    sh = { d, mode: e ? 'read' : 'new', n: 0, text: '', arm: false }
    paintSheet()
    layer.classList.add('show'); layer.setAttribute('aria-hidden', 'false'); app.classList.add('sheet-on')
    panel.style.transform = ''
    requestAnimationFrame(() => requestAnimationFrame(() => layer.classList.add('open')))
  }
  function closeSheet() {
    if (!sh) return
    sh = null
    layer.classList.remove('open'); layer.setAttribute('aria-hidden', 'true'); app.classList.remove('sheet-on')
    panel.style.transform = ''
    setTimeout(() => { if (!sh) { layer.classList.remove('show'); sbody.innerHTML = '' } }, reduced ? 0 : 340)
  }
  cleanups.push(() => { sh = null })
  function sheetNeighbors(d) {
    const ks = filteredKeysForNav()
    const i = ks.indexOf(d)
    return { newer: i > 0 ? ks[i - 1] : null, older: i >= 0 && i < ks.length - 1 ? ks[i + 1] : null }
  }
  const filteredKeysForNav = () => (tab === 'archive' ? filtered() : sorted()).map((e) => e.d)
  function paintSheet() {
    if (!sh) return
    const e = entries.get(sh.d)
    const dd = parseKey(sh.d)
    const card = e ? (QBY[e.qid] || { id: e.qid, cat: e.cat, q: e.q }) : promptFor(sh.d, sh.n)
    const nb = e ? sheetNeighbors(sh.d) : { newer: null, older: null }
    const ago = Math.round((dayNum(todayKey()) - dayNum(sh.d)))
    const agoTxt = ago === 0 ? 'Today' : ago === 1 ? 'Yesterday' : `${nf.format(ago)} days ago`
    const head = `<div class="shd"><div class="dd"><b>${esc(fmtLong.format(dd))}</b><small>${dd.getFullYear() !== new Date().getFullYear() ? dd.getFullYear() + ' · ' : ''}${esc(agoTxt)}${sh.mode === 'new' ? ' · catching up' : ''}</small></div>
      ${e && sh.mode === 'read' ? `<button class="iconbtn" data-s="newer" aria-label="Newer entry" ${nb.newer ? '' : 'disabled'}>${ic(I.left)}</button><button class="iconbtn" data-s="older" aria-label="Older entry" ${nb.older ? '' : 'disabled'}>${ic(I.right)}</button>` : ''}
      <button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button></div>`
    const tag = `<div class="stag"><span class="mini">${esc(CAT[card.cat]?.label || '')}</span>${e?.sample ? '<span class="mini ex">Example</span>' : ''}</div>`
    let body = ''
    if (sh.mode === 'read') {
      body = `${tag}<p class="sq serif">${esc(card.q)}</p>
        <div class="sheet-page"><div class="answer serif">${esc(e.text)}</div></div>
        <div class="sact"><button class="del ${sh.arm ? 'arm' : ''}" data-s="delete" aria-label="Delete entry">${ic(I.trash)}${sh.arm ? 'Delete?' : ''}</button>
          <button class="iconbtn fav ${e.fav ? 'on' : ''}" data-s="fav" aria-pressed="${e.fav}" aria-label="Favorite" style="width:50px;height:50px;border-radius:25px">${ic(I.heart)}</button>
          <button class="pill" data-s="edit">${ic(I.pen)}Edit</button></div>`
    } else {
      const text = sh.mode === 'edit' && !sh.touched ? e.text : sh.text
      body = `${tag}<p class="sq serif">${esc(card.q)}</p>
        ${sh.mode === 'new' && sh.n < MAX_SWAPS ? `<button class="edit" data-s="swap" style="margin-top:10px">${ic(I.shuffle)}Another question</button>` : ''}
        <div class="sheet-page"><textarea class="write serif" data-w="sheet" maxlength="${MAXLEN}" placeholder="Looking back on that day…" aria-label="Your answer">${esc(text)}</textarea><div class="serr" data-serr="sheet"></div></div>
        <div class="sact"><button class="pill" data-s="${sh.mode === 'edit' ? 'back' : 'close'}">Cancel</button>
          <button class="save" data-s="save" ${text.trim() ? '' : 'disabled'}>${ic(I.check)}${sh.mode === 'edit' ? 'Update' : 'Save'}</button></div>`
    }
    sbody.innerHTML = head + body
  }
  async function sheetSave(btn) {
    if (!sh) return
    const ta = sbody.querySelector('textarea[data-w=sheet]')
    const text = String(ta?.value || '').slice(0, MAXLEN)
    if (!text.trim()) return
    const old = entries.get(sh.d)
    const card = old ? (QBY[old.qid] || { id: old.qid, cat: old.cat, q: old.q }) : promptFor(sh.d, sh.n)
    const e = { d: sh.d, qid: card.id, q: card.q, cat: card.cat, text, at: Date.now(), fav: !!old?.fav, sample: false }
    btn.disabled = true
    try { await put(e) } catch {
      const se = sbody.querySelector('[data-serr=sheet]'); if (se) se.textContent = 'Couldn’t save — try again.'
      btn.disabled = false; return
    }
    entries.set(e.d, e)
    const wasNew = !old
    sh.mode = 'read'; sh.touched = false; sh.arm = false
    paintSheet(); renderAll()
    toast(wasNew ? `Caught up on ${fmtMonD.format(parseKey(e.d))}` : 'Updated')
    if (wasNew) setTimeout(() => burstFrom(sbody.querySelector('.sq') || scroller.querySelector(`.day[data-day="${e.d}"]`), false), 360)
  }

  // ───────────────────────── events ─────────────────────────
  scroller.addEventListener('click', (ev) => {
    const b = ev.target.closest('button')
    if (!b || b.disabled) return
    if (b.dataset.tab) {
      if (tab === b.dataset.tab) return
      const ta = scroller.querySelector('textarea[data-w=today]'); if (ta && !entries.has(todayKey())) draft = ta.value
      tab = b.dataset.tab; setState({ tab }); renderAll(); scroller.scrollTop = 0; return
    }
    if (b.dataset.open) { openSheet(b.dataset.open); return }
    if (b.dataset.day) { openSheet(b.dataset.day); return }
    if (b.dataset.month) { monthOff = Math.max(-24, Math.min(0, monthOff + Number(b.dataset.month))); const c = scroller.querySelector('.card'); if (c) { c.outerHTML = monthCard(); } return }
    if (b.dataset.cat) { fcat = b.dataset.cat; if (fcat === 'all') favOnly = false; setState({ cat: fcat, fav: favOnly }); repaintArchive(); return }
    const a = b.dataset.act
    if (a === 'retry') { load(); return }
    if (a === 'swap') { doSwap(); return }
    if (a === 'save-today') { saveToday(b); return }
    if (a === 'edit-today') { editingToday = true; renderAll(); const ta = scroller.querySelector('textarea[data-w=today]'); if (ta) { ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length) } return }
    if (a === 'cancel-edit') { editingToday = false; renderAll(); return }
    if (a === 'clear-ex') { clearExamples(); return }
    if (a === 'fav-only') { favOnly = !favOnly; if (favOnly) fcat = 'all'; setState({ fav: favOnly, cat: fcat }); repaintArchive(); return }
    if (a === 'clear-q') { query = ''; const i = scroller.querySelector('input[data-q]'); if (i) i.value = ''; refreshList(); return }
    if (a === 'reset-filter') { query = ''; fcat = 'all'; favOnly = false; setState({ cat: 'all', fav: false }); repaintArchive(); return }
    if (a === 'surprise') { const l = filtered(); if (l.length) openSheet(l[Math.floor(Math.random() * l.length)].d); return }
  })
  function repaintArchive() {
    const chips = scroller.querySelector('.chips'), keep = chips?.scrollLeft || 0
    renderAll()
    const c2 = scroller.querySelector('.chips'); if (c2) c2.scrollLeft = keep
  }
  scroller.addEventListener('input', (ev) => {
    const t = ev.target
    if (t.matches?.('textarea[data-w=today]')) {
      const has = !!t.value.trim()
      const sv = scroller.querySelector('[data-act=save-today]'); if (sv) sv.disabled = !has
      const wc = scroller.querySelector('[data-wc=today]'); if (wc) wc.innerHTML = wcLabel(t.value)
      const se = scroller.querySelector('[data-serr=today]'); if (se) se.textContent = ''
      if (!entries.has(todayKey())) { draft = t.value; saveDraftSoon() }
      return
    }
    if (t.matches?.('input[data-q]')) { query = t.value.slice(0, 80); refreshList() }
  })
  scroller.addEventListener('keydown', (ev) => {
    if (ev.target.matches?.('input[data-q]') && ev.key === 'Enter') ev.target.blur()
    if (ev.target.matches?.('textarea[data-w=today]') && ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); saveToday(scroller.querySelector('[data-act=save-today]')) }
  })

  sbody.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button')
    if (!b || b.disabled || !sh) return
    const s = b.dataset.s
    if (s === 'close') { closeSheet(); return }
    if (s === 'newer' || s === 'older') { const nb = sheetNeighbors(sh.d); const d = nb[s]; if (d) { sh = { d, mode: 'read', n: 0, text: '', arm: false }; paintSheet(); sbody.scrollTop = 0 } return }
    if (s === 'edit') { sh.mode = 'edit'; sh.touched = false; sh.arm = false; paintSheet(); const ta = sbody.querySelector('textarea'); ta?.focus({ preventScroll: true }); return }
    if (s === 'back') { sh.mode = 'read'; paintSheet(); return }
    if (s === 'swap') { const ta = sbody.querySelector('textarea'); sh.text = ta?.value || ''; sh.touched = true; sh.n = Math.min(MAX_SWAPS, sh.n + 1); paintSheet(); sbody.querySelector('.sq')?.classList.add('flip'); return }
    if (s === 'save') { sheetSave(b); return }
    if (s === 'fav') {
      const e = entries.get(sh.d); if (!e) return
      const n = { ...e, fav: !e.fav, at: Date.now() }
      entries.set(n.d, n); paintSheet(); renderAll()
      if (n.fav) burstFrom(sbody.querySelector('.fav'), false)
      try { await put(n) } catch { entries.set(e.d, e); paintSheet(); renderAll(); toast('Couldn’t save the favorite') }
      return
    }
    if (s === 'delete') {
      if (!sh.arm) { sh.arm = true; paintSheet(); setTimeout(() => { if (sh && sh.arm) { sh.arm = false; paintSheet() } }, 3200); return }
      const e = entries.get(sh.d); if (!e) { closeSheet(); return }
      entries.delete(e.d); closeSheet(); renderAll(); const gone = del(e.d)
      toast(`Deleted ${fmtMonD.format(parseKey(e.d))}`, () => { entries.set(e.d, e); renderAll(); gone.then(() => put(e)).catch(() => toast('Couldn’t restore it')) })
    }
  })
  sbody.addEventListener('input', (ev) => {
    if (!sh || !ev.target.matches?.('textarea[data-w=sheet]')) return
    sh.text = ev.target.value; sh.touched = true
    const sv = sbody.querySelector('[data-s=save]'); if (sv) sv.disabled = !sh.text.trim()
  })
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  // swipe down to dismiss — from the grab bar or the sheet header
  {
    let y0 = 0, dy = 0, dragging = false, t0 = 0
    const start = (e) => { if (!e.target.closest('.grab,.shd') || e.target.closest('button')) return; y0 = e.touches[0].clientY; dy = 0; dragging = true; t0 = Date.now() }
    const move = (e) => {
      if (!dragging) return
      dy = e.touches[0].clientY - y0
      if (dy <= 0) { panel.style.transform = ''; panel.classList.remove('drag'); return }
      panel.classList.add('drag'); panel.style.transform = `translateY(${dy}px)`
      if (e.cancelable) e.preventDefault()
    }
    const end = () => {
      if (!dragging) return
      dragging = false; panel.classList.remove('drag')
      const v = dy / Math.max(1, Date.now() - t0)
      if (dy > 110 || (dy > 40 && v > 0.6)) closeSheet(); else panel.style.transform = ''
    }
    panel.addEventListener('touchstart', start, { passive: true })
    panel.addEventListener('touchmove', move, { passive: false })
    panel.addEventListener('touchend', end)
    panel.addEventListener('touchcancel', end)
    grab.addEventListener('click', closeSheet)
  }

  // ───────────────────────── day rollover ─────────────────────────
  let tick = 0, lastDay = todayKey()
  const busy = () => document.activeElement?.matches?.('textarea,input') && app.contains(document.activeElement)
  function checkDay() {
    const t = todayKey()
    if (t === lastDay) return
    lastDay = t; swap = 0; draft = ''; editingToday = false; monthOff = 0
    if (loaded && !busy()) renderAll()
  }
  function startTick() { clearInterval(tick); tick = setInterval(() => { if (!ctx.paused) checkDay() }, 60000) }
  startTick()
  cleanups.push(() => clearInterval(tick))
  const offPause = ctx.onPause?.(() => { clearInterval(tick); tick = 0; cancelAnimationFrame(raf); raf = 0; if (fx) { fx.remove(); fx = null; parts = [] } })
  const offResume = ctx.onResume?.(() => { startTick(); checkDay() })
  const offTheme = ctx.onThemeChange?.(() => { applyVars(); if (loaded && !busy()) renderAll() })
  cleanups.push(() => { try { offPause?.() } catch {} try { offResume?.() } catch {} try { offTheme?.() } catch {} })

  // ───────────────────────── go ─────────────────────────
  await load()
}
