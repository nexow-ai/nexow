// nexow:mobile-ready
// Today's Tasks — a focused todo list for the day: priorities, swipe right to finish,
// swipe left for Tomorrow / Delete, unfinished tasks carry over to the next day.
//
// STORAGE (ctx.store, one key per task so two devices never clobber each other)
//   task:<id> -> { id, text, p (0 none · 1 low · 2 medium · 3 high), day:'YYYY-MM-DD',
//                  done, doneAt (ms|null), doneDay ('YYYY-MM-DD'|null), created (ms),
//                  from ('YYYY-MM-DD'|null: the day it was first planned for, set on carry),
//                  cd ('YYYY-MM-DD'|null: the day it was last carried), sample? }
//   meta      -> { seeded: true }   examples are only ever added once
// Carry-over: on open (and at local midnight) every unfinished task planned for a past day is
// moved to today (day = today, from = first day, cd = today). Finished tasks are kept
// until the user explicitly deletes them. ctx.state keeps UI prefs only
// (doneOpen, nextOpen, carryHide = the day the carry banner was dismissed, prio = composer prio).
// Dates are LOCAL days, built with getFullYear/getMonth/getDate (DST safe).

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('td')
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
  // Signature accent: cobalt ink. Priorities: rose / amber / lagoon.
  const PRI = {
    3: { name: 'High', light: '#e11d48', dark: '#fb7185' },
    2: { name: 'Medium', light: '#d97706', dark: '#fbbf24' },
    1: { name: 'Low', light: '#0891b2', dark: '#22d3ee' },
    0: { name: 'None', light: '#64748b', dark: '#94a3b8' }
  }
  let dark = false
  const pc = (p) => (dark ? PRI[p]?.dark : PRI[p]?.light) || PRI[0].light
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const ac = dark ? '#7b93ff' : '#2b4fe0'
    const bg = dark ? mix(bg0, '#1e2a6b', 0.16) : mix(bg0, '#dfe6ff', 0.55)
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg, '#ffffff', 0.06) : '#ffffff',
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', ac, 0.06),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.48),
      '--hair': dark ? mix(bg, tx, 0.12) : mix('#ffffff', '#1e2a6b', 0.09),
      '--ac': ac,
      '--ac2': dark ? '#a78bfa' : '#6d4aff',
      '--ac-soft': dark ? mix(bg, ac, 0.22) : mix('#ffffff', ac, 0.11),
      '--ac-ink': dark ? '#0b1030' : '#ffffff',
      '--ok': dark ? '#34d399' : '#059669',
      '--del': dark ? '#f87171' : '#dc2626',
      '--tom': dark ? '#fbbf24' : '#d97706',
      '--p3': pc(3), '--p2': pc(2), '--p1': pc(1), '--p0': pc(0),
      '--shadow': dark ? 'none' : '0 1px 2px rgba(20,30,90,.05), 0 8px 24px rgba(20,30,90,.07)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.55)' : 'rgba(12,18,60,.3)',
      '--bn': dark ? mix(bg, ac, 0.22) : '#ffffff',
      '--bnpill': dark ? mix(bg, '#ffffff', 0.06) : mix('#ffffff', ac, 0.11)
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1) }
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayD = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()) }
  const dayDiff = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 864e5)
  const fmtWeekday = new Intl.DateTimeFormat(LOC, { weekday: 'long' })
  const fmtShortDay = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const fmtShort = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const fmtMonthDay = new Intl.DateTimeFormat(LOC, { month: 'long', day: 'numeric' })
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    flag: '<path d="M5 21V4.5"/><path d="M5 4.5h11.5l-2.2 4 2.2 4H5"/>',
    carry: '<path d="M4 12a8 8 0 0 1 14-5.3"/><path d="M18.5 3v4h-4"/><path d="M20 12a8 8 0 0 1-14 5.3"/><path d="M5.5 21v-4h4"/>',
    sun: '<path d="M12 8a4 4 0 1 1 0 8 4 4 0 1 1 0-8z"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
    arrow: '<path d="M5 12h13M13 6l6 6-6 6"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    chev: '<path d="M8 10l4 4 4-4"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    spark: '<path d="M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z"/>'
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'td-app'
  app.innerHTML = `
<style>
#root.td{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.td>#td-app{overflow:hidden!important;min-height:0}
#td-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#td-app *{box-sizing:border-box}
#td-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent}
#td-app svg{max-height:none!important}
#td-app .ic{width:20px;height:20px;flex:none}
#td-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px 20px}
/* header */
#td-app .hd{display:flex;align-items:center;gap:14px;padding:4px 2px 0}
#td-app .hd .t{flex:1;min-width:0}
#td-app .eyebrow{font-size:13px;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--ac);white-space:nowrap}
#td-app h1{margin:2px 0 0;font-size:34px;line-height:1.05;font-weight:800;letter-spacing:-.025em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#td-app .sub{margin-top:5px;color:var(--mu);font-size:14px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#td-app .ring{position:relative;width:78px;height:78px;flex:none}
#td-app .ring svg{width:78px;height:78px;transform:rotate(-90deg);display:block}
#td-app .ring .tr{stroke:var(--ac-soft)}
#td-app .ring .bar{stroke:url(#td-grad);transition:stroke-dashoffset .7s cubic-bezier(.2,.8,.2,1)}
#td-app .ring .lab{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1}
#td-app .ring b{font-size:21px;font-weight:800;letter-spacing:-.02em}
#td-app .ring.long b{font-size:17px}
#td-app .ring small{font-size:11px;color:var(--mu);font-weight:650;margin-top:3px}
#td-app .ring.full .bar{stroke:var(--ok)}
/* week strip */
#td-app .week{display:grid;grid-template-columns:repeat(7,1fr);gap:6px;margin:16px 0 4px;padding:12px 12px 10px;background:var(--sf);border:var(--border);border-radius:20px;box-shadow:var(--shadow)}
#td-app .wd{display:flex;flex-direction:column;align-items:center;gap:5px;min-width:0}
#td-app .wd .col{width:100%;max-width:26px!important;height:38px;border-radius:8px;background:var(--sf2);position:relative;overflow:hidden}
#td-app .wd .col i{position:absolute;left:0;right:0;bottom:0;border-radius:8px;background:linear-gradient(180deg,var(--ac2),var(--ac));transition:height .6s cubic-bezier(.2,.8,.2,1)}
#td-app .wd span{font-size:11px;font-weight:650;color:var(--mu);white-space:nowrap}
#td-app .wd em{font-style:normal;font-size:11px;font-weight:700;color:var(--mu);height:13px;line-height:13px;white-space:nowrap}
#td-app .wd.now span{color:var(--ac)}
#td-app .wd.now em{color:var(--tx)}
/* banners */
#td-app .banner{display:flex;align-items:center;gap:10px;margin-top:12px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--bn);border:var(--border);box-shadow:var(--shadow);color:var(--tx);font-size:14px;font-weight:550;animation:td-in .45s both}
#td-app .banner .ic{color:var(--ac);width:18px;height:18px}
#td-app .banner .bt{flex:1;min-width:0;line-height:1.3}
#td-app .banner .bt small{display:block;color:var(--mu);font-size:12.5px;font-weight:500;margin-top:1px}
#td-app .pill{height:36px;padding:0 14px;border-radius:18px;background:var(--bnpill);color:var(--ac);font-size:13.5px;font-weight:700;flex:none}
#td-app .pill:active,#td-app .iconbtn:active,#td-app .pf:active,#td-app .add:active,#td-app .cta:active,#td-app .sug:active,#td-app .sec:active{transform:scale(.95)}
#td-app .iconbtn{width:36px;height:36px;border-radius:18px;display:grid;place-items:center;color:var(--mu)}
/* sections */
#td-app .sec{display:flex;align-items:center;gap:8px;width:100%;margin:20px 0 8px;padding:4px 4px;height:32px;font-size:13px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu);text-align:left}
#td-app .sec .n{display:inline-grid;place-items:center;min-width:22px;height:20px;padding:0 6px;border-radius:10px;background:var(--sf2);color:var(--tx);font-size:12px;letter-spacing:0}
#td-app .sec .grow{flex:1}
#td-app .sec .ic{width:18px;height:18px;transition:transform .25s}
#td-app .sec.closed .ic{transform:rotate(-90deg)}
#td-app .sec.static{cursor:default}
#td-app .sec.static:active{transform:none}
/* rows */
#td-app .list{display:flex;flex-direction:column;gap:8px}
#td-app .row{position:relative;border-radius:20px;overflow:hidden;background:var(--sf2);touch-action:pan-y;transition:max-height .32s ease,opacity .3s,margin .32s;max-height:200px!important}
#td-app .row.enter{animation:td-in .42s cubic-bezier(.2,.8,.2,1) both}
#td-app .row.gone{max-height:0!important;opacity:0;margin-top:-8px}
#td-app .under{position:absolute;inset:0;display:flex;align-items:stretch;justify-content:space-between;visibility:hidden}
#td-app .row.sw .under{visibility:visible}
#td-app .row.done .under .l{background:var(--ac)}
#td-app .under .l{display:flex;align-items:center;gap:8px;padding-left:20px;color:#fff;font-weight:750;font-size:14px;background:var(--ok);flex:1;opacity:0}
#td-app .under .r{display:flex;position:absolute;right:0;top:0;bottom:0}
#td-app .under .r button{width:82px;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;color:#fff;font-size:12.5px;font-weight:700}
#td-app .under .r .tm{background:var(--tom)}
#td-app .under .r .dl{background:var(--del)}
#td-app .under .ic{width:19px;height:19px}
#td-app .face{position:relative;display:flex;align-items:center;gap:12px;min-height:62px;padding:10px 12px 10px 14px;background:var(--sf);border:var(--border);border-radius:20px;box-shadow:var(--shadow);will-change:transform}
#td-app .face.snap{transition:transform .28s cubic-bezier(.2,.8,.2,1)}
#td-app .face::before{content:"";position:absolute;left:0;top:14px;bottom:14px;width:4px;border-radius:0 4px 4px 0;background:var(--pcol);opacity:.95}
#td-app .ck{position:relative;width:44px;height:44px;margin:-6px -4px -6px -8px;flex:none;display:grid;place-items:center;border-radius:22px}
#td-app .ck i{width:26px;height:26px;border-radius:50%;border:2.4px solid var(--pcol);display:grid;place-items:center;transition:background .2s,border-color .2s,transform .2s}
#td-app .ck i svg{width:16px;height:16px;color:#fff;opacity:0;transform:scale(.4);transition:opacity .15s,transform .25s cubic-bezier(.3,1.6,.5,1)}
#td-app .ck:active i{transform:scale(.88)}
#td-app .row.done .ck i,#td-app .row.checking .ck i{background:var(--ok);border-color:var(--ok)}
#td-app .row.done .ck i svg,#td-app .row.checking .ck i svg{opacity:1;transform:scale(1)}
#td-app .row.checking .ck i{animation:td-pop .45s cubic-bezier(.3,1.6,.5,1)}
#td-app .body{flex:1;min-width:0;cursor:pointer}
#td-app .tx{font-size:16px;font-weight:600;line-height:1.3;overflow-wrap:break-word;word-break:break-word;
  background-image:linear-gradient(currentColor,currentColor);background-repeat:no-repeat;background-position:0 55%;background-size:0 1.6px;transition:background-size .35s ease,color .3s;display:inline}
#td-app .row.done .tx,#td-app .row.checking .tx{background-size:100% 1.6px;color:var(--mu)}
#td-app .meta{display:flex;flex-wrap:wrap;gap:6px;margin-top:5px}
#td-app .tag{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 8px;border-radius:11px;font-size:12px;font-weight:700;white-space:nowrap;background:var(--sf2);color:var(--mu)}
#td-app .tag .ic{width:13px;height:13px}
#td-app .tag.pr{color:var(--pcol);background:color-mix(in srgb,var(--pcol) 14%,transparent)}
#td-app .tag.cy{color:var(--ac);background:var(--ac-soft)}
#td-app .tag.ex{color:var(--ac2);background:color-mix(in srgb,var(--ac2) 13%,transparent)}
#td-app .row.done .face::before{opacity:.25}
#td-app .row.done .face{box-shadow:none;background:color-mix(in srgb,var(--sf) 62%,var(--bg))}
#td-app .when{font-size:12px;color:var(--mu);font-weight:600;white-space:nowrap}
/* all clear + empty */
#td-app .clear{margin-top:14px;padding:18px;border-radius:22px;text-align:center;background:linear-gradient(135deg,color-mix(in srgb,var(--ok) 16%,var(--sf)),var(--sf));border:var(--border);box-shadow:var(--shadow);animation:td-in .5s both}
#td-app .clear b{display:block;font-size:20px;font-weight:800;letter-spacing:-.01em}
#td-app .clear span{display:block;margin-top:4px;color:var(--mu);font-size:14px}
#td-app .empty{margin-top:18px;padding:26px 20px 20px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center;animation:td-in .5s both}
#td-app .empty svg.art{width:120px;height:92px;display:block;margin:0 auto 10px}
#td-app .empty h2{margin:0;font-size:21px;font-weight:800;letter-spacing:-.01em}
#td-app .empty p{margin:6px 0 16px;color:var(--mu);font-size:14.5px}
#td-app .cta{height:48px;padding:0 22px;border-radius:24px;background:var(--ac);color:var(--ac-ink);font-weight:750;font-size:16px;display:inline-flex;align-items:center;gap:8px;box-shadow:0 6px 18px color-mix(in srgb,var(--ac) 35%,transparent)}
#td-app .sugs{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:16px}
#td-app .sug{height:36px;padding:0 14px;border-radius:18px;background:var(--sf2);font-size:14px;font-weight:600;display:inline-flex;align-items:center;gap:6px}
#td-app .sug .ic{width:15px;height:15px;color:var(--ac)}
#td-app .hint{margin:14px 4px 0;text-align:center;font-size:12.5px;color:var(--mu)}
/* composer */
#td-app .composer{flex:none;display:flex;align-items:center;gap:8px;padding:10px 12px max(12px,env(safe-area-inset-bottom));background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border-top:1px solid var(--hair)}
#td-app .field{flex:1;min-width:0;display:flex;align-items:center;gap:4px;height:50px;padding:0 6px 0 4px;border-radius:25px;background:var(--sf);border:1.5px solid var(--hair);transition:border-color .2s,box-shadow .2s}
#td-app .field:focus-within{border-color:var(--ac);box-shadow:0 0 0 4px var(--ac-soft)}
#td-app .pf{height:40px;padding:0 10px 0 9px;border-radius:20px;display:flex;align-items:center;gap:5px;color:var(--pcol);background:color-mix(in srgb,var(--pcol) 13%,transparent);font-size:13px;font-weight:750;flex:none;transition:background .2s,color .2s}
#td-app .pf .ic{width:16px;height:16px}
#td-app .in{flex:1;min-width:0;height:44px;min-height:0;border:0;outline:0;background:transparent;color:var(--tx);font:inherit;font-size:16px!important;font-weight:550;padding:0 6px;user-select:text;-webkit-user-select:text}
#td-app .in::placeholder{color:var(--mu);opacity:.85}
#td-app .add{width:50px;height:50px;border-radius:25px;flex:none;display:grid;place-items:center;background:var(--ac);color:var(--ac-ink);box-shadow:0 6px 16px color-mix(in srgb,var(--ac) 38%,transparent);transition:opacity .2s,transform .15s}
#td-app .add[disabled]{opacity:.45;box-shadow:none}
#td-app .add .ic{width:24px;height:24px}
/* skeleton / error */
#td-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:td-sh 1.2s linear infinite;border-radius:18px}
#td-app .err{margin-top:30px;padding:24px;text-align:center;background:var(--sf);border-radius:22px;border:var(--border);box-shadow:var(--shadow)}
#td-app .err b{display:block;font-size:18px}
#td-app .err p{color:var(--mu);margin:6px 0 16px}
/* sheet */
#td-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #td-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#td-app .layer.show{display:block}
#td-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#td-app .layer.open .scrim{opacity:1}
#td-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:88%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(16px,env(safe-area-inset-bottom))}
#td-app .layer.open .panel{transform:translateY(0)}
#td-app .panel.drag{transition:none}
#td-app .grab{height:26px;display:grid;place-items:center;touch-action:none;flex:none}
#td-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#td-app .sbody{overflow-y:auto;padding:0 18px 4px;overscroll-behavior:contain}
#td-app .shd{touch-action:none;display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}
#td-app .shd b{font-size:19px;font-weight:800}
#td-app textarea.ed{width:100%;min-height:84px;max-height:180px;resize:none;border:1.5px solid var(--hair);border-radius:16px;padding:12px 14px;background:var(--bg);color:var(--tx);font:inherit;font-size:17px!important;font-weight:600;outline:0;user-select:text;-webkit-user-select:text}
#td-app textarea.ed:focus{border-color:var(--ac)}
#td-app .lbl{margin:16px 2px 8px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#td-app .seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:6px;padding:4px;border-radius:16px;background:var(--sf2)}
#td-app .seg button{height:42px;border-radius:12px;font-size:14px;font-weight:700;color:var(--mu);display:flex;align-items:center;justify-content:center;gap:6px}
#td-app .seg button .dot{width:9px;height:9px;border-radius:50%;background:var(--pcol)}
#td-app .seg button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#td-app .sact{display:flex;gap:10px;margin-top:20px}
#td-app .sact .del{height:50px;padding:0 18px;border-radius:25px;color:var(--del);background:color-mix(in srgb,var(--del) 11%,transparent);font-weight:750;display:flex;align-items:center;gap:6px}
#td-app .sact .save{flex:1;height:50px;border-radius:25px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:16px}
#td-app .sinfo{margin-top:12px;font-size:12.5px;color:var(--mu);text-align:center}
/* toast + fx */
#td-app .toast{position:absolute;left:50%;bottom:calc(84px + env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;border-radius:22px;background:${'#16181f'};color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#td-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#td-app .toast span{overflow:hidden;text-overflow:ellipsis}
#td-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#9fb3ff;font-weight:750}
#td-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#td-app.compact .scroll{padding:10px 12px 10px}
#td-app.compact .week,#td-app.compact .banner,#td-app.compact .hint,#td-app.compact .sec.next{display:none}
#td-app.compact h1{font-size:22px}
#td-app.compact .eyebrow{font-size:11px}
#td-app.compact .sub{display:none}
#td-app.compact .ring,#td-app.compact .ring svg{width:52px;height:52px}
#td-app.compact .ring b{font-size:15px}
#td-app.compact .ring small{display:none}
#td-app.compact .hd{padding:0}
#td-app.compact .sec{margin:10px 0 6px}
#td-app.compact .sec.static{display:none}
#td-app.compact .list.todo{margin-top:12px}
#td-app.compact .face{min-height:52px;padding:7px 10px 7px 12px}
#td-app.compact .meta{display:none}
#td-app.compact .toast{bottom:calc(72px + env(safe-area-inset-bottom))}
#td-app.compact .composer{padding:8px 10px 10px}
#td-app.compact .field{height:44px}
#td-app.compact .add{width:44px;height:44px}
#td-app.compact .empty{margin-top:10px;padding:14px}
#td-app.compact .empty svg.art,#td-app.compact .sugs,#td-app.compact .empty p{display:none}
@keyframes td-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes td-pop{0%{transform:scale(1)}40%{transform:scale(1.28)}100%{transform:scale(1)}}
@keyframes td-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){#td-app *{animation:none!important;transition:none!important}}
</style>
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="td-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="var(--ac2)"/><stop offset="1" stop-color="var(--ac)"/></linearGradient></defs></svg>
<div class="scroll"></div>
<div class="composer">
  <div class="field">
    <button class="pf" data-act="prio" aria-label="Priority">${ic(I.flag)}<span>None</span></button>
    <input class="in" type="text" inputmode="text" enterkeyhint="done" autocomplete="off" autocapitalize="sentences" maxlength="200" placeholder="Add a task…" aria-label="New task">
  </div>
  <button class="add" data-act="add" aria-label="Add task" disabled>${ic(I.plus)}</button>
</div>
<div class="layer" role="dialog" aria-modal="true" aria-label="Edit task"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()
  cleanups.push(ctx.onThemeChange?.(() => { applyVars(); paintPrio(); renderAll(false) }) || (() => {}))

  const scroller = app.querySelector('.scroll')
  const input = app.querySelector('.in')
  const addBtn = app.querySelector('.add')
  const pfBtn = app.querySelector('.pf')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const grab = app.querySelector('.grab')
  const toastEl = app.querySelector('.toast')

  // compact layout for small dashboard cards
  const sizeCheck = () => { app.classList.toggle('compact', app.clientHeight > 0 && app.clientHeight < 520) }
  sizeCheck()
  try { const ro = new ResizeObserver(sizeCheck); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}

  // skeleton — painted before the first await
  const SKELETON = `
<div class="hd"><div class="t"><div class="sk" style="width:90px;height:12px;border-radius:6px"></div><div class="sk" style="width:170px;height:34px;border-radius:10px;margin-top:8px"></div><div class="sk" style="width:130px;height:12px;border-radius:6px;margin-top:9px"></div></div><div class="sk" style="width:78px;height:78px;border-radius:50%"></div></div>
<div class="sk" style="height:82px;margin:16px 0 22px;border-radius:20px"></div>
<div class="list">${'<div class="sk" style="height:62px;border-radius:20px"></div>'.repeat(4)}</div>`
  scroller.innerHTML = SKELETON

  // ───────────────────────── one rAF loop (confetti) ─────────────────────────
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
  let fxCanvas = null
  function confetti(x, y, big) {
    if (reduced || ctx.paused) return
    const w = app.clientWidth, h = app.clientHeight
    if (!w || !h) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    fxCanvas.width = w * dpr; fxCanvas.height = h * dpr
    const g = fxCanvas.getContext('2d')
    const pal = [pc(3), pc(2), pc(1), dark ? '#7b93ff' : '#2b4fe0', dark ? '#a78bfa' : '#6d4aff', dark ? '#34d399' : '#10b981']
    const n = big ? 150 : 26
    const parts = []
    for (let i = 0; i < n; i++) {
      const a = big ? -Math.PI / 2 + (Math.random() - 0.5) * 2.2 : Math.random() * Math.PI * 2
      const sp = (big ? 10 : 4.2) * (0.4 + Math.random() * 0.8)
      parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - (big ? 0 : 1.5), r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.4, w: big ? 5 + Math.random() * 5 : 3 + Math.random() * 3, h: big ? 8 + Math.random() * 6 : 3 + Math.random() * 3, c: pal[i % pal.length], life: 0, max: big ? 100 + Math.random() * 60 : 34 + Math.random() * 18, round: !big })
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
          p.vy += (big ? 0.22 : 0.16) * dt; p.vx *= Math.pow(0.985, dt); p.vy *= Math.pow(0.99, dt)
          p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt
          g.globalAlpha = Math.max(0, 1 - Math.pow(p.life / p.max, 3))
          g.fillStyle = p.c
          if (p.round) { g.beginPath(); g.arc(p.x, p.y, p.w / 2 + 1, 0, 6.283); g.fill() }
          else { g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 1.3))); g.restore() }
        }
        return alive > 0
      },
      end() { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, fxCanvas.width, fxCanvas.height) }
    })
    kick()
  }

  // ───────────────────────── model ─────────────────────────
  const tasks = new Map()   // id -> task
  let today = keyOf(todayD())
  let loaded = false
  let firstPaint = true
  let doneOpen = ctx.state?.doneOpen !== false
  let nextOpen = !!ctx.state?.nextOpen
  let composerP = [0, 1, 2, 3].includes(ctx.state?.prio) ? ctx.state.prio : 0
  const pending = new Set()   // ids animating out — skip in lists until re-render

  async function save(t) {
    tasks.set(t.id, t)
    try { await ctx.store.put('task:' + t.id, t); return true } catch { toast('Couldn’t save — your draft is kept. Try again.'); return false }
  }
  async function remove(id) {
    tasks.delete(id)
    try { await ctx.store.delete('task:' + id) } catch { toast('Couldn’t delete — check your connection') }
  }

  const SAMPLES = () => {
    const tm = keyOf(addDays(parseKey(today), 1))
    const now = Date.now(), H = 36e5
    const s = [
      { text: 'Send the project update to Maya', p: 3 },
      { text: 'Book a dentist appointment', p: 2, from: keyOf(addDays(parseKey(today), -2)), cd: today },
      { text: 'Draft slides for Thursday’s review', p: 3 },
      { text: '30-minute walk at lunch', p: 1 },
      { text: 'Pick up groceries for dinner', p: 0 },
      { text: 'Morning stretch', p: 1, done: true, doneAt: now - 2 * H },
      { text: 'Water the plants', p: 0, done: true, doneAt: now - 1 * H },
      { text: 'Call Mom back', p: 2, day: tm }
    ]
    // a few finished tasks on the previous days so the week strip has a story
    const past = [[1, 4], [2, 6], [3, 3], [4, 5], [5, 2], [6, 4]]
    for (const [d, n] of past) for (let i = 0; i < n; i++) {
      const k = keyOf(addDays(parseKey(today), -d))
      s.push({ text: 'Earlier task', p: 0, day: k, done: true, doneAt: now - d * 864e5, doneDay: k, hidden: true })
    }
    return s.map((o, i) => ({
      id: 'ex' + i + '-' + uid(), text: o.text, p: o.p, day: o.day || today, done: !!o.done, doneAt: o.doneAt || null,
      doneDay: o.done ? (o.doneDay || today) : null, created: now - (40 - i) * 60000, from: o.from || null, cd: o.cd || null, sample: true, ...(o.hidden ? { hidden: true } : {})
    }))
  }

  async function load() {
    scroller.querySelector('.err')?.remove()
    let rows
    try { rows = await ctx.store.list() } catch (e) { showError(e); return }
    tasks.clear()
    let seeded = false
    for (const r of rows || []) {
      if (r.key === 'meta') { seeded = !!r.value?.seeded; continue }
      if (!String(r.key).startsWith('task:') || !r.value || typeof r.value !== 'object') continue
      const t = r.value
      if (!t.id) t.id = String(r.key).slice(5)
      if (typeof t.text !== 'string') continue
      tasks.set(t.id, t)
    }
    if (!seeded && tasks.size === 0) {
      seeded = true
      const ex = SAMPLES()
      for (const t of ex) tasks.set(t.id, t)
      Promise.all([ctx.store.put('meta', { seeded: true }), ...ex.map((t) => ctx.store.put('task:' + t.id, t))]).catch(() => {})
    } else if (!seeded) {
      ctx.store.put('meta', { seeded: true }).catch(() => {})
    }
    loaded = true
    rollover(true)
  }

  // Carry unfinished tasks over to today without discarding completed history.
  function rollover(initial) {
    today = keyOf(todayD())
    const writes = []
    for (const t of tasks.values()) {
      if (!t.done && t.day < today) {
        t.from = t.from || t.day
        t.day = today
        t.cd = today
        writes.push(t)
      }
    }
    for (const t of writes) ctx.store.put('task:' + t.id, t).catch(() => {})
    renderAll(initial)
    scheduleMidnight()
  }

  let midT = 0
  function scheduleMidnight() {
    clearTimeout(midT)
    if (ctx.paused) return
    const next = addDays(todayD(), 1).getTime() + 1500
    midT = setTimeout(() => rollover(false), Math.min(next - Date.now(), 6 * 36e5))
  }
  cleanups.push(() => clearTimeout(midT))
  cleanups.push(ctx.onPause?.(() => { clearTimeout(midT); stopFx() }) || (() => {}))
  cleanups.push(ctx.onResume?.(() => { if (!loaded) return; if (keyOf(todayD()) !== today) rollover(false); else scheduleMidnight() }) || (() => {}))

  function showError(e) {
    scroller.innerHTML = `<div class="err"><b>Couldn’t load your tasks</b><p>${esc(e?.message || 'Something went wrong.')} Your tasks are safe — try again.</p><button class="cta" data-act="retry">Retry</button></div>`
  }

  // ───────────────────────── views ─────────────────────────
  const byOrder = (a, b) => (b.p - a.p) || (a.created - b.created)
  function lists() {
    const all = [...tasks.values()].filter((t) => !t.hidden)
    const todo = all.filter((t) => !t.done && t.day <= today).sort(byOrder)
    const done = all.filter((t) => t.done && t.doneDay === today).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0))
    const next = all.filter((t) => !t.done && t.day > today).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : byOrder(a, b)))
    return { todo, done, next, all }
  }
  const carryLabel = (t) => {
    if (!t.from || t.from >= today) return ''
    const n = dayDiff(t.from, today)
    return n === 1 ? 'from yesterday' : n < 7 ? `since ${fmtShortDay.format(parseKey(t.from))}` : `since ${fmtShort.format(parseKey(t.from))}`
  }
  function rowHTML(t, i, enter) {
    const cl = carryLabel(t)
    const meta = []
    if (t.p) meta.push(`<span class="tag pr">${ic(I.flag)}${PRI[t.p].name}</span>`)
    if (cl && !t.done) meta.push(`<span class="tag cy">${ic(I.carry)}${cl}</span>`)
    if (t.done && t.doneAt) meta.push(`<span class="when">Done ${fmtTime.format(new Date(t.doneAt))}</span>`)
    if (!t.done && t.day > today) meta.push(`<span class="when">${t.day === keyOf(addDays(parseKey(today), 1)) ? 'Tomorrow' : fmtShortDay.format(parseKey(t.day))}</span>`)
    if (t.sample && !t.done) meta.push('<span class="tag ex">Example</span>')
    return `<div class="row${t.done ? ' done' : ''}${enter ? ' enter' : ''}" data-id="${esc(t.id)}" style="--pcol:${pc(t.p || 0)};${enter ? `animation-delay:${Math.min(i, 8) * 45}ms` : ''}">
  <div class="under"><div class="l">${t.done ? `${ic(I.carry)}Reopen` : `${ic(I.check)}Done`}</div><div class="r"><button class="tm" data-act="tomorrow" tabindex="-1">${ic(t.day > today ? I.sun : I.arrow)}${t.day > today ? 'Today' : 'Tomorrow'}</button><button class="dl" data-act="delete" tabindex="-1">${ic(I.trash)}Delete</button></div></div>
  <div class="face"><button class="ck" data-act="check" aria-label="${t.done ? 'Mark as not done' : 'Complete'}: ${esc(t.text)}"><i>${ic(I.check)}</i></button><div class="body" data-act="edit"><span class="tx">${esc(t.text)}</span>${meta.length ? `<div class="meta">${meta.join('')}</div>` : ''}</div></div>
</div>`
  }

  const R = 33, CIRC = 2 * Math.PI * R
  function headerHTML(nDone, nTotal) {
    const d = parseKey(today)
    const left = nTotal - nDone
    const sub = nTotal === 0 ? 'Nothing planned yet' : left === 0 ? 'Everything’s done' : `${plural(left, 'task', 'tasks')} to go`
    return `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtWeekday.format(d))}</div><h1>Today</h1><div class="sub">${esc(fmtMonthDay.format(d))} · <span class="subl">${esc(sub)}</span></div></div>
<div class="ring${nTotal && !left ? ' full' : ''}${String(nDone).length + String(nTotal).length > 3 ? ' long' : ''}" role="img" aria-label="${nDone} of ${nTotal} done"><svg viewBox="0 0 78 78"><circle class="tr" cx="39" cy="39" r="${R}" fill="none" stroke-width="8"/><circle class="bar" cx="39" cy="39" r="${R}" fill="none" stroke-width="8" stroke-linecap="round" stroke-dasharray="${CIRC.toFixed(2)}" stroke-dashoffset="${CIRC.toFixed(2)}"/></svg><div class="lab"><b>${nDone}/${nTotal}</b><small>done</small></div></div></div>`
  }
  function weekHTML() {
    const days = []
    for (let i = 6; i >= 0; i--) days.push(keyOf(addDays(parseKey(today), -i)))
    const counts = days.map((k) => [...tasks.values()].filter((t) => t.done && t.doneDay === k).length)
    const max = Math.max(4, ...counts)
    return `<div class="week" aria-label="Tasks finished in the last 7 days">${days.map((k, i) => `<div class="wd${k === today ? ' now' : ''}"><em>${counts[i] ? counts[i] : ''}</em><div class="col"><i data-h="${Math.round((counts[i] / max) * 100)}" style="height:0%"></i></div><span>${esc(fmtShortDay.format(parseKey(k)))}</span></div>`).join('')}</div>`
  }

  function renderAll(enter) {
    if (!loaded) return
    const { todo, done, next, all } = lists()
    const nTotal = todo.length + done.length, nDone = done.length
    ctx.glance?.set(nTotal ? { template: 'list', title: `Today · ${nDone}/${nTotal} done`, accent: 'blue', items: (todo.length ? todo : done).slice(0, 5).map((t) => ({ label: t.text, state: t.done ? 'done' : t.p === 3 ? 'warn' : 'neutral' })) } : { template: 'metric', title: 'Today', value: 'All clear', subtitle: 'Nothing planned for today' }).catch(() => {})
    const prevTop = scroller.scrollTop
    let h = headerHTML(nDone, nTotal) + weekHTML()
    const carried = todo.filter((t) => t.cd === today && t.from && t.from < today)
    const hasSamples = all.some((t) => t.sample)
    if (hasSamples) {
      h += `<div class="banner">${ic(I.spark)}<div class="bt">Example tasks to play with<small>Swipe one right to finish it, left for more.</small></div><button class="pill" data-act="clear-ex">Clear</button></div>`
    } else if (carried.length && ctx.state?.carryHide !== today) {
      h += `<div class="banner">${ic(I.carry)}<div class="bt">${plural(carried.length, 'task', 'tasks')} carried over<small>Still on your plate from before today.</small></div><button class="pill" data-act="drop-carry">Let go</button><button class="iconbtn" data-act="hide-carry" aria-label="Dismiss">${ic(I.x)}</button></div>`
    }
    if (!nTotal && !next.length) {
      h += `<div class="empty"><svg class="art" viewBox="0 0 120 92" aria-hidden="true"><rect x="22" y="8" width="76" height="80" rx="14" fill="var(--sf2)"/><rect x="34" y="26" width="14" height="14" rx="7" fill="none" stroke="var(--ac)" stroke-width="3"/><rect x="56" y="30" width="30" height="6" rx="3" fill="var(--hair)"/><rect x="34" y="50" width="14" height="14" rx="7" fill="var(--ac)"/><path d="M37.5 57l3 3 5-5.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/><rect x="56" y="54" width="22" height="6" rx="3" fill="var(--hair)"/><circle cx="98" cy="14" r="5" fill="var(--ac2)" opacity=".7"/><circle cx="16" cy="70" r="4" fill="var(--p2)" opacity=".7"/></svg>
<h2>A fresh page</h2><p>What would make today a good day?<br>Add a task below, or start from an example.</p><button class="cta" data-act="example">${ic(I.spark)}Try an example</button>
<div class="sugs">${['Reply to emails', 'Plan tomorrow', '20-minute workout', 'Tidy the desk'].map((s) => `<button class="sug" data-act="sug" data-t="${esc(s)}">${ic(I.plus)}${esc(s)}</button>`).join('')}</div></div>`
    } else {
      if (todo.length) {
        h += `<div class="sec static"><span>To do</span><span class="n">${todo.length}</span><span class="grow"></span></div><div class="list todo">${todo.map((t, i) => rowHTML(t, i, enter)).join('')}</div>`
      } else if (nTotal) {
        h += `<div class="clear"><b>All clear</b><span>${plural(nDone, 'task', 'tasks')} done today. Enjoy the rest of it.</span></div>`
      } else {
        h += `<div class="clear"><b>Nothing for today</b><span>Add a task below or pull one in from tomorrow.</span></div>`
      }
      if (done.length) {
        h += `<button class="sec done-h${doneOpen ? '' : ' closed'}" data-act="toggle-done" aria-expanded="${doneOpen}"><span>Done</span><span class="n">${done.length}</span><span class="grow"></span>${ic(I.chev)}</button>`
        if (doneOpen) h += `<div class="list">${done.map((t, i) => rowHTML(t, i + todo.length, enter)).join('')}</div>`
      }
      if (next.length) {
        h += `<button class="sec next${nextOpen ? '' : ' closed'}" data-act="toggle-next" aria-expanded="${nextOpen}"><span>Coming up</span><span class="n">${next.length}</span><span class="grow"></span>${ic(I.chev)}</button>`
        if (nextOpen) h += `<div class="list">${next.map((t, i) => rowHTML(t, i, enter)).join('')}</div>`
      }
      if (todo.length && !ctx.state?.coached && !hasSamples) h += '<div class="hint">Swipe right to finish · swipe left for Tomorrow or Delete</div>'
    }
    scroller.innerHTML = h
    scroller.scrollTop = prevTop
    // tween the ring and the week bars after paint
    const bar = scroller.querySelector('.ring .bar')
    const frac = nTotal ? nDone / nTotal : 0
    const setBars = () => {
      if (bar) { bar.style.strokeDashoffset = String(CIRC * (1 - frac)); bar.style.opacity = frac > 0 ? '1' : '0' }
      scroller.querySelectorAll('.wd .col i').forEach((el) => { el.style.height = el.dataset.h + '%' })
    }
    if (firstPaint || reduced) {
      if (bar) bar.style.transition = 'none'
      scroller.querySelectorAll('.wd .col i').forEach((el) => { el.style.transition = 'none' })
      if (reduced || !firstPaint) setBars()
      else {
        // first paint: grow from zero once
        requestAnimationFrame(() => { if (bar) bar.style.transition = ''; scroller.querySelectorAll('.wd .col i').forEach((el) => { el.style.transition = '' }); requestAnimationFrame(setBars) })
        setTimeout(setBars, 350) // headless / throttled rAF fallback
      }
    } else {
      // keep the previous offset so CSS transition animates to the new one
      if (bar && lastFrac != null) { bar.style.transition = 'none'; bar.style.strokeDashoffset = String(CIRC * (1 - lastFrac)); void bar.getBoundingClientRect(); bar.style.transition = '' }
      scroller.querySelectorAll('.wd .col i').forEach((el) => { el.style.transition = 'none'; el.style.height = el.dataset.h + '%' })
      setBars()
    }
    lastFrac = frac
    firstPaint = false
  }
  let lastFrac = null

  // ───────────────────────── actions ─────────────────────────
  function rowOf(id) { return scroller.querySelector(`.row[data-id="${CSS.escape(id)}"]`) }
  function animateOut(id, then, dir = 0) {
    const row = rowOf(id)
    pending.add(id)
    if (!row || reduced) { pending.delete(id); then(); return }
    const face = row.querySelector('.face')
    if (dir) { face.classList.add('snap'); face.style.transform = `translateX(${dir * 110}%)` }
    setTimeout(() => { row.style.maxHeight = row.offsetHeight + 'px'; void row.offsetHeight; row.classList.add('gone') }, dir ? 160 : 0)
    setTimeout(() => { pending.delete(id); then() }, dir ? 460 : 320)
  }

  let celebrateLock = false
  async function complete(id, viaSwipe) {
    const t = tasks.get(id)
    if (!t || t.done) return
    const row = rowOf(id)
    if (!viaSwipe && row) {
      row.classList.add('checking')
      const r = row.querySelector('.ck').getBoundingClientRect(), a = app.getBoundingClientRect()
      confetti(r.left - a.left + r.width / 2, r.top - a.top + r.height / 2, false)
    }
    const nt = { ...t, done: true, doneAt: Date.now(), doneDay: today }
    tasks.set(id, nt)
    coach()
    const finish = () => {
      renderAll(false)
      const { todo, done } = lists()
      if (!todo.length && done.length && !celebrateLock) {
        celebrateLock = true
        confetti(app.clientWidth / 2, app.clientHeight * 0.32, true)
        setTimeout(() => { celebrateLock = false }, 2500)
      }
    }
    if (viaSwipe) animateOut(id, finish, 1)
    else setTimeout(() => animateOut(id, finish), reduced ? 0 : 380)
    try { await ctx.store.put('task:' + id, nt) } catch { toast('Couldn’t save — check your connection') }
  }
  async function uncomplete(id) {
    const t = tasks.get(id)
    if (!t) return
    await save({ ...t, done: false, doneAt: null, doneDay: null, day: t.day > today ? t.day : today })
    renderAll(false)
  }
  async function toTomorrow(id) {
    const t = tasks.get(id)
    if (!t) return
    const back = t.day > today
    const nt = { ...t, day: back ? today : keyOf(addDays(parseKey(today), 1)), cd: null }
    coach()
    animateOut(id, () => renderAll(false), back ? 0 : -1)
    await save(nt)
    toast(back ? 'Moved to today' : 'Moved to tomorrow', () => save(t).then(() => renderAll(false)))
  }
  async function del(id) {
    const t = tasks.get(id)
    if (!t) return
    coach()
    animateOut(id, () => renderAll(false), -1)
    await remove(id)
    toast('Task deleted', () => save(t).then(() => renderAll(false)))
  }
  async function addTask(text, p) {
    text = String(text || '').replace(/\s+/g, ' ').trim()
    if (!text) return
    // trailing "!", "!!", "!!!" set the priority
    const m = /\s*(!{1,3})$/.exec(text)
    if (m && text.length > m[0].length) { p = m[1].length; text = text.slice(0, -m[0].length).trim() }
    const t = { id: uid(), text: text.slice(0, 200), p, day: today, done: false, doneAt: null, doneDay: null, created: Date.now(), from: null, cd: null }
    tasks.set(t.id, t)
    renderAll(false)
    const row = rowOf(t.id)
    if (row) { row.classList.add('enter'); row.scrollIntoView?.({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' }) }
    const saved = await save(t)
    if (!saved) { tasks.delete(t.id); renderAll(false) }
    return saved
  }
  function coach() { if (!ctx.state?.coached) { try { ctx.setState({ coached: true }) } catch {} } }

  // composer
  function paintPrio() {
    pfBtn.style.setProperty('--pcol', pc(composerP))
    pfBtn.querySelector('span').textContent = composerP ? PRI[composerP].name : 'Priority'
    pfBtn.setAttribute('aria-label', `Priority: ${PRI[composerP].name}. Tap to change`)
  }
  paintPrio()
  const savedComposer = ctx.state?.composerDraft
  input.value = typeof savedComposer === 'string' ? savedComposer : typeof savedComposer?.text === 'string' ? savedComposer.text : ''
  let submitting = false
  const saveComposer = () => ctx.setState({ composerDraft: { ...(ctx.state?.composerDraft && typeof ctx.state.composerDraft === 'object' ? ctx.state.composerDraft : {}), schemaVersion: 1, text: input.value } })
  const syncAdd = () => { addBtn.disabled = submitting || !input.value.trim() }
  input.addEventListener('input', () => { saveComposer(); syncAdd() })
  syncAdd()
  async function submit() {
    if (submitting) return
    const v = input.value
    if (!v.trim()) { input.focus(); return }
    if (!loaded) { toast('Your list isn’t loaded yet — tap Retry first'); return }
    submitting = true; syncAdd()
    try {
      const saved = await addTask(v, composerP)
      if (saved && input.value === v) { input.value = ''; ctx.setState({ composerDraft: null }) }
    } finally { submitting = false; syncAdd() }
  }
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit() } })
  addBtn.addEventListener('click', () => { submit(); input.focus() })
  pfBtn.addEventListener('click', () => {
    composerP = [0, 3, 2, 1][([0, 3, 2, 1].indexOf(composerP) + 1) % 4]
    paintPrio()
    try { ctx.setState({ prio: composerP }) } catch {}
  })

  // toast with undo
  let toastT = 0, undoFn = null
  function toast(msg, undo) {
    clearTimeout(toastT)
    toastEl.querySelector('span').textContent = msg
    undoFn = undo || null
    toastEl.querySelector('button').style.display = undo ? '' : 'none'
    toastEl.classList.add('on')
    toastT = setTimeout(() => { toastEl.classList.remove('on'); undoFn = null }, undo ? 4500 : 2600)
  }
  toastEl.querySelector('button').addEventListener('click', () => {
    const f = undoFn; undoFn = null
    clearTimeout(toastT); toastEl.classList.remove('on')
    try { f?.() } catch {}
  })
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── swipe on rows ─────────────────────────
  const REVEAL = 164
  let sw = null, openRow = null
  function hideUnder(row) { setTimeout(() => { if (row !== openRow && !(sw && sw.row === row)) row.classList.remove('sw') }, 300) }
  function closeOpen(except) {
    if (openRow && openRow !== except) {
      const f = openRow.querySelector('.face')
      if (f) { f.classList.add('snap'); f.style.transform = '' }
      const r = openRow
      openRow = null
      hideUnder(r)
    }
  }
  scroller.addEventListener('pointerdown', (e) => {
    const row = e.target.closest('.row')
    if (!row || e.target.closest('.under button')) return
    if (openRow && openRow !== row) closeOpen()
    const face = row.querySelector('.face')
    const base = openRow === row ? -REVEAL : 0
    sw = { row, face, id: row.dataset.id, x: e.clientX, y: e.clientY, dx: 0, base, mode: null, pid: e.pointerId, t: performance.now() }
  })
  scroller.addEventListener('pointermove', (e) => {
    if (!sw || e.pointerId !== sw.pid) return
    const dx = e.clientX - sw.x, dy = e.clientY - sw.y
    if (!sw.mode) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
      sw.mode = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'h' : 'v'
      if (sw.mode === 'h') { sw.face.classList.remove('snap'); sw.row.classList.add('sw'); try { sw.row.setPointerCapture(e.pointerId) } catch {} }
    }
    if (sw.mode !== 'h') return
    let x = sw.base + dx
    if (x < -REVEAL) x = -REVEAL - (-REVEAL - x) * 0.25
    sw.dx = x
    sw.face.style.transform = `translateX(${x}px)`
    const l = sw.row.querySelector('.under .l'), r = sw.row.querySelector('.under .r')
    const w = sw.row.clientWidth
    l.style.opacity = x > 0 ? String(Math.min(1, x / 60)) : '0'
    l.style.filter = x > w * 0.32 ? 'none' : 'saturate(.55)'
    r.style.visibility = x < 0 ? 'visible' : 'hidden'
  })
  const swEnd = (e) => {
    if (!sw || (e && e.pointerId !== sw.pid)) return
    const s = sw; sw = null
    if (s.mode !== 'h') return
    s.face.classList.add('snap')
    const w = s.row.clientWidth
    const v = (s.dx - s.base) / Math.max(1, performance.now() - s.t)
    const t = tasks.get(s.id)
    if (s.dx > w * 0.32 || (v > 0.8 && s.dx > 50)) {
      if (t && !t.done) { openRow = null; complete(s.id, true); return }
      if (t && t.done) { s.face.style.transform = ''; hideUnder(s.row); uncomplete(s.id); return }
    }
    if (s.dx < -REVEAL * 0.45 || (v < -0.6 && s.dx < -30)) { s.face.style.transform = `translateX(${-REVEAL}px)`; openRow = s.row }
    else { s.face.style.transform = ''; if (openRow === s.row) openRow = null; hideUnder(s.row) }
    s.row.dataset.swiped = '1'
    setTimeout(() => { delete s.row.dataset.swiped }, 60)
  }
  scroller.addEventListener('pointerup', swEnd)
  scroller.addEventListener('pointercancel', swEnd)
  scroller.addEventListener('scroll', () => { if (openRow && !sw) closeOpen() }, { passive: true })

  // ───────────────────────── clicks ─────────────────────────
  scroller.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]')
    const row = e.target.closest('.row')
    if (row?.dataset.swiped) return
    if (!b) { closeOpen(); return }
    const act = b.dataset.act
    const id = row?.dataset.id
    if (openRow && row !== openRow) { closeOpen(); if (act === 'check' || act === 'edit') return }
    if (act === 'retry') { scroller.innerHTML = SKELETON; load(); return }
    if (act === 'check' && id) { const t = tasks.get(id); if (t?.done) uncomplete(id); else complete(id, false); return }
    if (act === 'edit' && id) { if (openRow === row) { closeOpen(); return } openEditor(id); return }
    if (act === 'tomorrow' && id) { openRow = null; toTomorrow(id); return }
    if (act === 'delete' && id) { openRow = null; del(id); return }
    if (act === 'toggle-done') { doneOpen = !doneOpen; try { ctx.setState({ doneOpen }) } catch {} renderAll(false); return }
    if (act === 'toggle-next') { nextOpen = !nextOpen; try { ctx.setState({ nextOpen }) } catch {} renderAll(false); return }
    if (act === 'hide-carry') { try { ctx.setState({ carryHide: today }) } catch {} renderAll(false); return }
    if (act === 'drop-carry') {
      const gone = [...tasks.values()].filter((t) => !t.done && t.cd === today && t.from && t.from < today)
      if (!gone.length || !await confirmBulk('Delete carried tasks?', `This deletes ${plural(gone.length, 'carried task', 'carried tasks')}. You can undo this action.`, 'Delete tasks')) return
      for (const t of gone) await remove(t.id)
      renderAll(false)
      toast(`Let go of ${plural(gone.length, 'task', 'tasks')}`, async () => { for (const t of gone) await save(t); renderAll(false) })
      return
    }
    if (act === 'clear-ex') {
      const ex = [...tasks.values()].filter((t) => t.sample)
      if (!ex.length || !await confirmBulk('Delete example tasks?', 'This removes only the example tasks.', 'Delete examples')) return
      for (const t of ex) tasks.delete(t.id)
      firstPaint = true
      renderAll(true)
      Promise.all(ex.map((t) => ctx.store.delete('task:' + t.id))).catch(() => toast('Couldn’t clear — check your connection'))
      return
    }
    if (act === 'example') {
      const ex = SAMPLES()
      for (const t of ex) tasks.set(t.id, t)
      firstPaint = true
      renderAll(true)
      Promise.all(ex.map((t) => ctx.store.put('task:' + t.id, t))).catch(() => toast('Couldn’t save — check your connection'))
      return
    }
    if (act === 'sug') { addTask(b.dataset.t, 0); return }
  })

  // ───────────────────────── edit sheet ─────────────────────────
  let editId = null, closeT = 0, sheetP = 0, sheetDay = today, confirmPending = null
  function confirmBulk(title, message, label) {
    closeSheet()
    clearTimeout(closeT)
    editId = null
    return new Promise((resolve) => {
      confirmPending = resolve
      sbody.innerHTML = `<div class="shd"><b>${esc(title)}</b><button class="iconbtn" data-close aria-label="Close">${ic(I.x)}</button></div>
<p>${esc(message)}</p><div class="sact"><button class="save" data-confirm="cancel">Cancel</button><button class="del" data-confirm="approve">${esc(label)}</button></div>`
      layer.setAttribute('aria-label', title)
      panel.style.transform = ''
      layer.classList.add('show')
      void layer.offsetWidth
      layer.classList.add('open')
      sbody.querySelector('[data-confirm="cancel"]')?.focus()
    })
  }
  function openEditor(id) {
    const t = tasks.get(id)
    if (!t) return
    editId = id; sheetP = t.p || 0; sheetDay = t.day > today ? 'tomorrow' : 'today'
    layer.setAttribute('aria-label', 'Edit task')
    clearTimeout(closeT)
    const created = t.created ? fmtShort.format(new Date(t.created)) : ''
    const cl = carryLabel(t)
    sbody.innerHTML = `<div class="shd"><b>${t.done ? 'Finished task' : 'Edit task'}</b><button class="iconbtn" data-close aria-label="Close">${ic(I.x)}</button></div>
<textarea class="ed" rows="3" maxlength="200" aria-label="Task">${esc(t.text)}</textarea>
<div class="lbl">Priority</div>
<div class="seg pseg">${[3, 2, 1, 0].map((p) => `<button data-p="${p}" style="--pcol:${pc(p)}" class="${p === sheetP ? 'on' : ''}"><span class="dot"></span>${PRI[p].name}</button>`).join('')}</div>
${t.done ? '' : `<div class="lbl">When</div><div class="seg dseg"><button data-d="today" class="${sheetDay === 'today' ? 'on' : ''}">${ic(I.sun)}Today</button><button data-d="tomorrow" class="${sheetDay === 'tomorrow' ? 'on' : ''}">${ic(I.arrow)}Tomorrow</button></div>`}
<div class="sact"><button class="del" data-sact="delete">${ic(I.trash)}Delete</button><button class="save" data-sact="save">Save</button></div>
<div class="sinfo">${[created && `Added ${created}`, cl && `carried over ${cl}`, t.sample && 'example task'].filter(Boolean).join(' · ')}</div>`
    panel.style.transform = ''
    layer.classList.add('show')
    void layer.offsetWidth
    layer.classList.add('open')
  }
  function closeSheet() {
    const resolve = confirmPending
    confirmPending = null
    resolve?.(false)
    if (!layer.classList.contains('show')) return
    layer.classList.remove('open')
    panel.style.transform = ''
    editId = null
    try { document.activeElement?.blur?.() } catch {}
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = '' }, reduced ? 0 : 340)
  }
  cleanups.push(() => { confirmPending?.(false); confirmPending = null; clearTimeout(closeT) })
  sbody.addEventListener('click', async (e) => {
    const decision = e.target.closest('[data-confirm]')
    if (decision) {
      const resolve = confirmPending
      confirmPending = null
      closeSheet()
      resolve?.(decision.dataset.confirm === 'approve')
      return
    }
    if (e.target.closest('[data-close]')) { closeSheet(); return }
    const pb = e.target.closest('.pseg button')
    if (pb) { sheetP = Number(pb.dataset.p); sbody.querySelectorAll('.pseg button').forEach((x) => x.classList.toggle('on', x === pb)); return }
    const db = e.target.closest('.dseg button')
    if (db) { sheetDay = db.dataset.d; sbody.querySelectorAll('.dseg button').forEach((x) => x.classList.toggle('on', x === db)); return }
    const a = e.target.closest('[data-sact]')?.dataset.sact
    if (!a || !editId) return
    const id = editId, t = tasks.get(id)
    if (!t) { closeSheet(); return }
    if (a === 'delete') { closeSheet(); setTimeout(() => del(id), reduced ? 0 : 200); return }
    const text = sbody.querySelector('.ed').value.replace(/\s+/g, ' ').trim()
    if (!text) { sbody.querySelector('.ed').focus(); return }
    const day = t.done ? t.day : sheetDay === 'tomorrow' ? keyOf(addDays(parseKey(today), 1)) : (t.day > today ? today : t.day)
    const nt = { ...t, text: text.slice(0, 200), p: sheetP, day }
    if (nt.text !== t.text) delete nt.sample
    closeSheet()
    await save(nt)
    renderAll(false)
  })
  sbody.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('textarea') && !e.shiftKey && !e.isComposing) { e.preventDefault(); sbody.querySelector('[data-sact=save]')?.click() } })
  let scrimDown = false
  const scrim = layer.querySelector('.scrim')
  scrim.addEventListener('pointerdown', () => { scrimDown = true })
  scrim.addEventListener('click', () => { if (scrimDown) closeSheet(); scrimDown = false })
  // swipe down to dismiss — from the grab bar, or from the sheet body when scrolled to top
  let drag = null
  function dragStart(e, fromBody) {
    if (fromBody && (sbody.scrollTop > 0 || e.target.closest('textarea,.seg,button'))) return
    if (fromBody && e.target.closest('.shd')) { panel.classList.add('drag'); try { sbody.setPointerCapture(e.pointerId) } catch {} drag = { y: e.clientY, dy: 0, t: performance.now(), id: e.pointerId, fromBody, active: true }; return }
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
  sbody.addEventListener('pointerdown', (e) => dragStart(e, true))
  panel.addEventListener('pointermove', dragMove)
  panel.addEventListener('pointerup', dragEnd)
  panel.addEventListener('pointercancel', dragEnd)
  const onKey = (e) => { if (e.key === 'Escape') { if (layer.classList.contains('show')) closeSheet(); else closeOpen() } }
  document.addEventListener('keydown', onKey)
  cleanups.push(() => document.removeEventListener('keydown', onKey))

  // ───────────────────────── go ─────────────────────────
  await load()
}
