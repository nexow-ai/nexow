// nexow:mobile-ready
// Water — glasses today inside a segmented goal ring filled with live liquid, a pace line
// for the time of day, a timeline of today's sips and a 7-day history with streaks.
//
// STORAGE (ctx.store — one key per day, so a day's log is one small record)
//   day:<YYYY-MM-DD> -> { d, goalMl, sips: [{ id, t (ms), ml, sample? }] }   (≤ 80 sips/day)
//   settings         -> { goal (glasses, 4–16), glassMl, unit: 'oz' | 'ml' }
//   meta             -> { seeded: true }   example days are only ever added once
// Day records keep the goal that applied that day, so changing the goal never rewrites history.
// Example sips carry sample:true and are removed in one tap (banner). ctx.state keeps UI only
// (sel = selected history day). Days are LOCAL calendar days (getFullYear/getMonth/getDate).

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('wa')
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
  const rgba = (h, a) => { const c = hexRgb(h) || [0, 0, 0]; return `rgba(${c[0]},${c[1]},${c[2]},${a})` }
  // Signature accent: tide blue → lagoon aqua.
  let dark = false
  let P = {}
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const ac = dark ? '#3fb4ff' : '#0b74d9'
    const aq = dark ? '#4ee6dc' : '#18c3d8'
    const bg = dark ? mix(bg0, '#0b3050', 0.2) : mix(bg0, '#d6f0fb', 0.62)
    P = {
      bg, tx, ac, aq,
      sf: dark ? mix(bg, '#ffffff', 0.055) : '#ffffff',
      sf2: dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', ac, 0.07),
      mu: mix(tx, bg, 0.46),
      hair: dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#0b3a66', 0.1),
      top: dark ? '#4fd2ff' : '#5cd6f6',
      deep: dark ? '#1f5fe0' : '#0f63d6',
      glass: dark ? mix(bg, '#ffffff', 0.08) : mix('#ffffff', ac, 0.06),
      ok: dark ? '#5eead4' : '#0d9488'
    }
    const v = {
      '--bg': bg, '--sf': P.sf, '--sf2': P.sf2, '--tx': tx, '--mu': P.mu, '--hair': P.hair,
      '--ac': ac, '--aq': aq, '--ok': P.ok,
      '--ac-soft': dark ? mix(bg, ac, 0.22) : mix('#ffffff', ac, 0.12),
      '--ac-ink': dark ? '#04213d' : '#ffffff',
      '--del': dark ? '#f87171' : '#dc2626',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(10,60,110,.05), 0 10px 28px rgba(10,60,110,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--toast': dark ? '#22303f' : '#0f1a26',
      '--scrim': dark ? 'rgba(0,0,0,.55)' : 'rgba(6,30,60,.32)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC, { maximumFractionDigits: 1 })
  const nf0 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 0 })
  const pad = (n) => String(n).padStart(2, '0')
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const parseKey = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1) }
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
  const todayD = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()) }
  const fmtLong = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric' })
  const fmtMed = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtNarrow = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const OZ = 29.5735
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    gear: '<path d="M12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6z"/><path d="M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.6-2-3.4-2.4 1a7.5 7.5 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.5A7.5 7.5 0 0 0 7 6.5l-2.4-1-2 3.4 2 1.6a7.6 7.6 0 0 0 0 3l-2 1.6 2 3.4 2.4-1a7.5 7.5 0 0 0 2.6 1.5l.4 2.5h4l.4-2.5a7.5 7.5 0 0 0 2.6-1.5l2.4 1 2-3.4z"/>',
    drop: '<path d="M12 3.2c3.6 4.4 6 7.7 6 10.8a6 6 0 0 1-12 0c0-3.1 2.4-6.4 6-10.8z"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    flame: '<path d="M12 3c.5 3-2.5 4.6-2.5 8a2.5 2.5 0 0 0 5 0c0-1-.4-1.8-.9-2.6 2.4 1.2 4.4 3.6 4.4 6.6a6 6 0 0 1-12 0c0-5 4.5-7.6 6-12z"/>',
    glass: '<path d="M5.5 4h13l-1.6 15.2a2 2 0 0 1-2 1.8H9.1a2 2 0 0 1-2-1.8z"/><path d="M6.6 9.5c1.8-.9 3.6.9 5.4 0s3.6.9 5.4 0"/>',
    bottle: '<path d="M10 2.5h4v3l1.6 2.2c.6.8.9 1.7.9 2.7V19a2.5 2.5 0 0 1-2.5 2.5h-4A2.5 2.5 0 0 1 7.5 19v-8.6c0-1 .3-1.9.9-2.7L10 5.5z"/><path d="M7.6 12.5h8.8"/>',
    cup: '<path d="M6.5 8h11l-1.2 10.5a2 2 0 0 1-2 1.8H9.7a2 2 0 0 1-2-1.8z"/><path d="M7.2 12h9.6"/>'
  }

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'wa-app'
  app.innerHTML = `
<style>
#root.wa{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.wa>#wa-app{overflow:hidden!important;min-height:0}
#wa-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#wa-app *{box-sizing:border-box}
#wa-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s ease}
#wa-app button:active{transform:scale(.96)}
#wa-app svg{max-height:none!important}
#wa-app .ic{width:20px;height:20px;flex:none}
#wa-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#wa-app .card{background:var(--sf);border:var(--border);border-radius:24px;box-shadow:var(--shadow)}
/* header */
#wa-app .hd{display:flex;align-items:center;gap:12px;padding:4px 2px 0}
#wa-app .hd .t{flex:1;min-width:0}
#wa-app .eyebrow{font-size:13px;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wa-app h1{margin:2px 0 0;font-size:34px;line-height:1.05;font-weight:800;letter-spacing:-.025em;white-space:nowrap}
#wa-app .ib{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:var(--sf);border:var(--border);box-shadow:var(--shadow);color:var(--mu);flex:none}
#wa-app .streak{display:flex;align-items:center;gap:5px;height:34px;padding:0 12px 0 9px;border-radius:17px;background:var(--ac-soft);color:var(--ac);font-weight:800;font-size:14px;white-space:nowrap;flex:none}
#wa-app .streak .ic{width:17px;height:17px}
#wa-app .streak.off{background:var(--sf2);color:var(--mu)}
/* banner */
#wa-app .banner{display:flex;align-items:center;gap:10px;margin:14px 0 0;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);color:var(--tx);font-size:13.5px;font-weight:600;animation:wa-in .4s both}
#wa-app .banner span{flex:1;min-width:0;line-height:1.3}
#wa-app .banner button{height:34px;padding:0 14px;border-radius:17px;background:var(--sf);color:var(--ac);font-weight:750;font-size:13.5px;flex:none}
/* hero */
#wa-app .hero{margin-top:14px;padding:18px 16px 16px;display:flex;flex-direction:column;align-items:center;position:relative;overflow:hidden}
#wa-app .vessel{position:relative;width:var(--vs);height:var(--vs);flex:none;max-width:none!important}
#wa-app .vessel svg.ring{position:absolute;inset:0;width:100%;height:100%;max-width:none!important;max-height:none!important;overflow:visible}
#wa-app .vessel canvas{position:absolute;max-width:none!important;max-height:none!important;border-radius:50%}
#wa-app .vessel .lab{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none;line-height:1}
#wa-app .lab b{font-size:64px;font-weight:800;letter-spacing:-.04em;transition:color .4s}
#wa-app .lab .of{margin-top:6px;font-size:15px;font-weight:700;opacity:.85}
#wa-app .lab .vol{margin-top:6px;font-size:13px;font-weight:650;opacity:.7}
#wa-app .lab.wet{color:#ffffff;clip-path:inset(100% 0 0 0);-webkit-clip-path:inset(100% 0 0 0)}
#wa-app .lab.wet .of,#wa-app .lab.wet .vol{opacity:1}
#wa-app .lab.wet b,#wa-app .lab.wet span{text-shadow:0 1px 2px rgba(0,36,100,.38),0 0 14px rgba(0,40,110,.3)}
#wa-app .seg{transition:opacity .4s}
#wa-app .extra{position:absolute;right:-8px;top:-2px;z-index:2;box-shadow:0 0 0 3px var(--sf);height:26px;padding:0 9px;border-radius:13px;background:var(--ok);color:#fff;font-size:12.5px;font-weight:800;display:none;align-items:center;white-space:nowrap}
#wa-app .extra.on{display:flex;animation:wa-pop .5s}
#wa-app .pace{margin-top:14px;font-size:14.5px;font-weight:650;color:var(--mu);text-align:center;min-height:20px}
#wa-app .pace em{font-style:normal;color:var(--ac)}
#wa-app .pace.done em{color:var(--ok)}
#wa-app .adds{display:grid;grid-template-columns:auto 1fr auto;gap:10px;width:100%;margin-top:14px}
#wa-app .add{height:56px;padding:0 14px;border-radius:28px;background:linear-gradient(135deg,var(--aq),var(--ac));color:#fff;font-weight:800;font-size:17px!important;display:flex;align-items:center;justify-content:center;gap:8px;box-shadow:0 8px 20px ${'rgba(11,116,217,.28)'};position:relative;overflow:hidden}
#wa-app .add small{font-weight:650;opacity:.85;font-size:14px}
#wa-app .add.tight small{display:none}
#wa-app .add .ic{width:22px;height:22px}
#wa-app .sz{width:56px;height:56px;border-radius:28px;background:var(--sf2);color:var(--ac);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;font-size:11px!important;font-weight:750;line-height:1}
#wa-app .sz .ic{width:21px;height:21px}
#wa-app .undo{display:flex;align-items:center;justify-content:center;gap:6px;margin-top:10px;height:36px;padding:0 14px;border-radius:18px;color:var(--mu);font-size:13.5px!important;font-weight:700}
#wa-app .undo .ic{width:16px;height:16px}
#wa-app .undo[disabled]{opacity:0;pointer-events:none}
/* sections */
#wa-app .sec{display:flex;align-items:baseline;justify-content:space-between;margin:22px 4px 10px;gap:10px}
#wa-app .sec h2{margin:0;font-size:19px;font-weight:800;letter-spacing:-.01em;white-space:nowrap}
#wa-app .sec span{font-size:13.5px;color:var(--mu);font-weight:600;white-space:nowrap}
/* timeline + sips */
#wa-app .today{padding:16px 16px 8px}
#wa-app .tl{position:relative;height:52px;margin:2px 4px 0}
#wa-app .tl .track{position:absolute;left:0;right:0;top:39px;height:6px;border-radius:3px;background:var(--sf2)}
#wa-app .tl .past{position:absolute;left:0;top:39px;height:6px;border-radius:3px;background:var(--ac-soft)}
#wa-app .tl .now{position:absolute;top:33px;width:2px;height:18px;margin-left:-1px;border-radius:1px;background:var(--ac)}
#wa-app .tl .dr{position:absolute;top:13px;width:18px;height:22px;margin-left:-9px;color:var(--ac);animation:wa-drop .5s cubic-bezier(.3,1.4,.5,1) both}
#wa-app .tl .dr svg{width:18px;height:22px;display:block}
#wa-app .tl .dr.s{color:var(--aq)}
#wa-app .tl .dr.up{top:0}
#wa-app .tl .dr.big svg{transform:scale(1.18);transform-origin:50% 100%}
#wa-app .tlx{display:flex;justify-content:space-between;margin:4px 4px 6px;font-size:11.5px;color:var(--mu);font-weight:650}
#wa-app .sips{list-style:none;margin:6px 0 0;padding:0}
#wa-app .sip{display:flex;align-items:center;gap:12px;min-height:52px;border-top:1px solid var(--hair);animation:wa-in .35s both}
#wa-app .sip .bub{width:34px;height:34px;border-radius:17px;display:grid;place-items:center;background:var(--ac-soft);color:var(--ac);flex:none}
#wa-app .sip .bub .ic{width:18px;height:18px}
#wa-app .sip .tx{flex:1;min-width:0}
#wa-app .sip .tx b{display:block;font-size:15px;font-weight:700}
#wa-app .sip .tx small{display:block;font-size:12.5px;color:var(--mu);font-weight:600;margin-top:1px}
#wa-app .sip .rm{width:44px;height:44px;display:grid;place-items:center;color:var(--mu);border-radius:22px;flex:none}
#wa-app .sip .rm .ic{width:17px;height:17px}
#wa-app .sip .tag{font-size:11px;font-weight:750;color:var(--ac);background:var(--ac-soft);border-radius:8px;padding:2px 7px;margin-left:6px;vertical-align:1px}
#wa-app .more{width:100%;height:44px;border-top:1px solid var(--hair);color:var(--ac);font-weight:750;font-size:14px}
#wa-app .none{padding:14px 4px 12px;color:var(--mu);font-size:14px;font-weight:600;text-align:center;border-top:1px solid var(--hair);margin-top:6px}
/* history */
#wa-app .hist{padding:16px 14px 14px}
#wa-app .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:14px}
#wa-app .st{padding:10px 10px 9px;border-radius:16px;background:var(--sf2);min-width:0}
#wa-app .st b{display:block;font-size:20px;font-weight:800;letter-spacing:-.02em;white-space:nowrap}
#wa-app .st small{display:block;font-size:11.5px;font-weight:700;color:var(--mu);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wa-app .bars{position:relative;display:grid;grid-template-columns:repeat(7,1fr);gap:8px;height:150px;padding-top:6px}
#wa-app .goalln{position:absolute;left:-2px;right:-2px;height:0;border-top:2px dashed var(--ac-soft);pointer-events:none;z-index:0}
#wa-app .goalln span{position:absolute;right:0;top:-19px;font-size:10.5px;font-weight:750;color:var(--mu);letter-spacing:.03em}
#wa-app .bd{position:relative;z-index:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:6px;min-width:0;height:100%;border-radius:14px;padding:0}
#wa-app .bd .col{position:relative;width:100%;max-width:34px!important;flex:1 1 auto;display:flex;align-items:flex-end}
#wa-app .bd .col i{display:block;width:100%;border-radius:10px 10px 8px 8px;background:var(--ac-soft);transition:height .6s cubic-bezier(.2,.8,.2,1);min-height:4px}
#wa-app .bd.met .col i{background:linear-gradient(180deg,var(--aq),var(--ac))}
#wa-app .bd .n{font-size:11.5px;font-weight:800;color:var(--mu);height:14px;line-height:14px}
#wa-app .bd.met .n{color:var(--ac)}
#wa-app .bd .w{font-size:12px;font-weight:750;color:var(--mu);width:26px;height:26px;line-height:26px;border-radius:13px;text-align:center}
#wa-app .bd.today .w{background:var(--ac);color:var(--ac-ink)}
#wa-app .bd.sel .col i{box-shadow:0 0 0 2.5px var(--sf),0 0 0 4.5px var(--ac)}
#wa-app .dayinfo{margin-top:12px;padding:10px 12px;border-radius:14px;background:var(--sf2);font-size:13.5px;font-weight:650;color:var(--mu);text-align:center;min-height:40px}
#wa-app .dayinfo b{color:var(--tx)}
#wa-app .dayinfo .met{color:var(--ok)}
/* skeleton */
#wa-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:wa-sh 1.3s linear infinite;border-radius:12px}
/* error */
#wa-app .err{margin:40px 8px;padding:26px 20px;text-align:center}
#wa-app .err b{display:block;font-size:18px;font-weight:800;margin:10px 0 6px}
#wa-app .err p{margin:0 0 16px;color:var(--mu);font-size:14px}
#wa-app .err button{height:48px;padding:0 26px;border-radius:24px;background:var(--ac);color:var(--ac-ink);font-weight:800}
#wa-app .err .ic{width:34px;height:34px;color:var(--ac)}
/* sheet */
#wa-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #wa-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#wa-app .layer.show{display:block}
#wa-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#wa-app .layer.open .scrim{opacity:1}
#wa-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:90%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(16px,env(safe-area-inset-bottom))}
#wa-app .layer.open .panel{transform:translateY(0)}
#wa-app .panel.drag{transition:none}
#wa-app .grab{height:26px;display:grid;place-items:center;touch-action:none;flex:none}
#wa-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#wa-app .sbody{overflow-y:auto;padding:0 18px 4px;overscroll-behavior:contain}
#wa-app .shd{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;touch-action:none}
#wa-app .shd b{font-size:20px;font-weight:800}
#wa-app .lbl{margin:18px 2px 8px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#wa-app .stepper{display:flex;align-items:center;gap:10px;padding:8px;border-radius:20px;background:var(--sf2)}
#wa-app .stepper button{width:48px;height:48px;border-radius:24px;background:var(--sf);color:var(--ac);display:grid;place-items:center;box-shadow:0 1px 3px rgba(0,0,0,.08)}
#wa-app .stepper button[disabled]{opacity:.35}
#wa-app .stepper .v{flex:1;text-align:center;line-height:1.1}
#wa-app .stepper .v b{display:block;font-size:26px;font-weight:800;letter-spacing:-.02em}
#wa-app .stepper .v small{font-size:13px;color:var(--mu);font-weight:650}
#wa-app .segc{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:6px;padding:4px;border-radius:16px;background:var(--sf2)}
#wa-app .segc button{height:42px;border-radius:12px;font-size:14px!important;font-weight:700;color:var(--mu)}
#wa-app .segc button.on{background:var(--sf);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#wa-app .sact{display:flex;gap:10px;margin-top:22px}
#wa-app .sact .del{height:50px;padding:0 18px;border-radius:25px;color:var(--del);background:${'rgba(220,38,38,.1)'};font-weight:750}
#wa-app .sact .save{flex:1;height:50px;border-radius:25px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:16px!important}
#wa-app .sinfo{margin-top:12px;font-size:12.5px;color:var(--mu);text-align:center;line-height:1.4}
/* toast + fx */
#wa-app .toast{position:absolute;left:50%;bottom:max(24px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;border-radius:22px;background:var(--toast);color:#fff;border:var(--border);font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#wa-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#wa-app .toast.nobtn{padding-right:16px}
#wa-app .toast.nobtn button{display:none}
#wa-app .toast span{overflow:hidden;text-overflow:ellipsis}
#wa-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#7dd3fc;font-weight:750}
#wa-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#wa-app.compact .scroll{padding:10px 12px 10px;overflow:hidden}
#wa-app.compact .hd,#wa-app.compact .banner,#wa-app.compact .sec,#wa-app.compact .today,#wa-app.compact .hist,#wa-app.compact .undo,#wa-app.compact .pace{display:none}
#wa-app.compact .hero{margin:0;padding:12px;display:grid;grid-template-columns:auto 1fr;gap:4px 14px;align-items:center;align-content:center;height:100%}
#wa-app.compact .vessel{grid-row:1 / span 3}
#wa-app.compact .lab b{font-size:38px}
#wa-app.compact .lab .of{font-size:12px;margin-top:3px}
#wa-app.compact .lab .vol{display:none}
#wa-app.compact .cside{display:flex}
#wa-app .cside{display:none;flex-direction:column;min-width:0;gap:2px}
#wa-app .cside .eyebrow{font-size:11.5px}
#wa-app .cside .big{font-size:22px;font-weight:800;letter-spacing:-.02em;white-space:nowrap}
#wa-app .cside .cp{font-size:12.5px;color:var(--mu);font-weight:650;line-height:1.35}
#wa-app.compact .adds{grid-template-columns:1fr auto;margin-top:6px;gap:8px}
#wa-app.compact .adds .sz.s{display:none}
#wa-app.compact .add{height:48px;font-size:15px!important}
#wa-app.compact .add small{display:none}
#wa-app.compact .sz{width:48px;height:48px}
#wa-app .mini{display:none;grid-template-columns:repeat(7,1fr);gap:4px;margin-top:6px}
#wa-app.compact .mini{display:grid}
#wa-app .mini i{height:22px;border-radius:6px;background:var(--sf2);position:relative;overflow:hidden}
#wa-app .mini i u{position:absolute;left:0;right:0;bottom:0;background:linear-gradient(180deg,var(--aq),var(--ac));text-decoration:none}
#wa-app.compact .extra{top:-6px;right:-10px;height:22px;font-size:11.5px;padding:0 7px}
@keyframes wa-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes wa-pop{0%{transform:scale(.6)}60%{transform:scale(1.12)}100%{transform:scale(1)}}
@keyframes wa-drop{from{opacity:0;transform:translateY(-14px)}to{opacity:1;transform:none}}
@keyframes wa-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes wa-bump{0%{transform:scale(1)}35%{transform:scale(1.035)}100%{transform:scale(1)}}
#wa-app .vessel.bump{animation:wa-bump .45s cubic-bezier(.3,1.4,.5,1)}
@media (prefers-reduced-motion:reduce){#wa-app *{animation:none!important;transition:none!important}}
</style>
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="wa-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color:var(--aq)"/><stop offset="1" style="stop-color:var(--ac)"/></linearGradient></defs></svg>
<div class="scroll"></div>
<canvas class="fx" aria-hidden="true"></canvas>
<div class="layer" role="dialog" aria-modal="true" aria-label="Water settings"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()

  const scroller = app.querySelector('.scroll')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const grab = app.querySelector('.grab')
  const toastEl = app.querySelector('.toast')
  const fx = app.querySelector('canvas.fx')

  let compact = false
  const sizeCheck = () => {
    const c = app.clientHeight > 0 && app.clientHeight < 560
    if (c !== compact) { compact = c; app.classList.toggle('compact', c); if (loaded) renderAll(false) }
  }

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:150px;height:12px;border-radius:6px"></div><div class="sk" style="width:120px;height:34px;border-radius:10px;margin-top:8px"></div></div><div class="sk" style="width:44px;height:44px;border-radius:50%"></div></div>
<div class="card hero"><div class="sk" style="width:240px;height:240px;border-radius:50%"></div><div class="sk" style="width:180px;height:14px;margin-top:16px"></div><div class="sk" style="width:100%;height:56px;border-radius:28px;margin-top:14px"></div></div>
<div class="sk" style="height:190px;margin-top:22px;border-radius:24px"></div>`

  // ───────────────────────── state ─────────────────────────
  const days = new Map() // 'YYYY-MM-DD' -> { d, goalMl, sips: [] }
  let settings = { goal: 8, glassMl: 8 * OZ, unit: 'oz' }
  let loaded = false
  let showAll = false
  let sel = typeof ctx.state?.sel === 'string' ? ctx.state.sel : null
  let todayKey = keyOf(todayD())
  const goalMl = () => settings.goal * settings.glassMl
  const dayMl = (k) => (days.get(k)?.sips || []).reduce((s, x) => s + (Number(x.ml) || 0), 0)
  const dayGoal = (k) => (k === todayKey ? goalMl() : days.get(k)?.goalMl || goalMl())
  const hasSamples = () => { for (const r of days.values()) if (r.sips.some((s) => s.sample)) return true; return false }
  const vol = (ml, withUnit = true) => {
    if (settings.unit === 'ml') {
      if (ml >= 1000) return `${nf.format(Math.round(ml / 100) / 10)}${withUnit ? ' L' : ''}`
      return `${nf0.format(Math.round(ml / 5) * 5)}${withUnit ? ' ml' : ''}`
    }
    return `${nf0.format(Math.round(ml / OZ))}${withUnit ? ' oz' : ''}`
  }
  const glassesOf = (ml) => ml / settings.glassMl
  const gfmt = (g) => { const r = Math.round(g * 2) / 2; return Number.isInteger(r) ? nf0.format(r) : nf.format(r) }
  const sizes = () => [
    { id: 's', name: 'Half', ml: settings.glassMl / 2, icon: I.cup },
    { id: 'g', name: 'Glass', ml: settings.glassMl, icon: I.glass },
    { id: 'b', name: 'Bottle', ml: settings.glassMl * 2, icon: I.bottle }
  ]
  const kindOf = (ml) => {
    const r = ml / settings.glassMl
    if (Math.abs(r - 0.5) < 0.05) return { n: 'Half glass', i: I.cup }
    if (Math.abs(r - 1) < 0.05) return { n: 'Glass', i: I.glass }
    if (Math.abs(r - 2) < 0.05) return { n: 'Bottle', i: I.bottle }
    return { n: r > 1.4 ? 'Bottle' : r < 0.75 ? 'Small cup' : 'Glass', i: r > 1.4 ? I.bottle : r < 0.75 ? I.cup : I.glass }
  }

  // ───────────────────────── persistence ─────────────────────────
  let saveWarned = 0
  async function saveDay(k) {
    const r = days.get(k)
    try {
      if (!r || !r.sips.length) await ctx.store.delete('day:' + k)
      else await ctx.store.put('day:' + k, { d: k, goalMl: r.goalMl, sips: r.sips.slice(-80) })
    } catch (e) {
      if (Date.now() - saveWarned > 8000) { saveWarned = Date.now(); toast('Couldn’t save — it’ll stay on this screen for now', null) }
    }
  }
  async function saveSettings() {
    try { await ctx.store.put('settings', { ...settings }) } catch { toast('Couldn’t save your settings', null) }
  }

  function seedExamples() {
    const now = Date.now()
    const t0 = todayD().getTime()
    const g = settings.glassMl
    const mk = (t, ml) => ({ id: uid(), t, ml, sample: true })
    // today: three drinks spread over the last hours, never before 6 AM
    const todays = [[-4.6, g], [-2.9, g / 2], [-1.6, g], [-0.4, g]]
      .map(([h, ml], i) => mk(Math.max(t0 + (i + 1) * 6e4, now + h * 36e5), ml))
      .filter((s) => s.t <= now)
    days.set(todayKey, { d: todayKey, goalMl: goalMl(), sips: todays.sort((a, b) => a.t - b.t) })
    const plan = [8, 9, 6, 8, 5, 10] // glasses per past day (yesterday first)
    plan.forEach((n, i) => {
      const d = addDays(todayD(), -(i + 1))
      const k = keyOf(d)
      const sips = []
      for (let j = 0; j < n; j++) sips.push(mk(d.getTime() + (7.5 + j * (13.5 / n)) * 36e5, g))
      days.set(k, { d: k, goalMl: goalMl(), sips })
    })
  }

  async function load() {
    const rows = await ctx.store.list()
    days.clear()
    let meta = null
    for (const { key, value } of rows || []) {
      if (key === 'settings' && value) {
        const u = value.unit === 'ml' ? 'ml' : 'oz'
        settings = { goal: clamp(Math.round(Number(value.goal) || 8), 4, 16), glassMl: clamp(Number(value.glassMl) || 8 * OZ, 100, 1000), unit: u }
      } else if (key === 'meta') meta = value
      else if (key.startsWith('day:') && value && Array.isArray(value.sips)) {
        const k = key.slice(4)
        if (!/^\d{4}-\d\d-\d\d$/.test(k)) continue
        days.set(k, { d: k, goalMl: Number(value.goalMl) || 0, sips: value.sips.filter((s) => s && Number(s.ml) > 0 && Number(s.t) > 0).sort((a, b) => a.t - b.t) })
      }
    }
    if (!meta?.seeded) {
      seedExamples()
      try {
        await ctx.store.put('meta', { seeded: true })
        await Promise.all([...days.keys()].map(saveDay))
      } catch {}
    }
  }

  // ───────────────────────── one rAF loop (liquid + splash) ─────────────────────────
  // The loop only runs while something moves (slosh after a drink, the level / number
  // tweens, the splash) and stops itself; it is parked while ctx.paused.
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

  // liquid state
  const L = { level: 0, target: 0, amp: 0, phase: 0, bubbles: [], t: 0 }
  let lc = null, lctx = null, lsize = 0, ldpr = 1
  let numShown = 0, numEls = [], wetEl = null, dryEl = null
  function drawLiquid() {
    if (!lctx) return
    const S = lsize, r = S / 2
    lctx.setTransform(ldpr, 0, 0, ldpr, 0, 0)
    lctx.clearRect(0, 0, S, S)
    lctx.save()
    lctx.beginPath(); lctx.arc(r, r, r, 0, Math.PI * 2); lctx.clip()
    lctx.fillStyle = P.glass; lctx.fillRect(0, 0, S, S)
    const lv = clamp(L.level, 0, 1)
    if (lv > 0.001) {
      const y0 = S - lv * S
      const amp = (2.2 + L.amp * 9) * (lv > 0.98 ? 0.4 : 1)
      const wave = (k, a, sp, off) => {
        lctx.beginPath()
        lctx.moveTo(0, S)
        for (let x = 0; x <= S; x += 4) lctx.lineTo(x, y0 + Math.sin(x / S * Math.PI * 2 * k + L.phase * sp + off) * a)
        lctx.lineTo(S, S); lctx.closePath()
      }
      wave(1.3, amp * 0.8, 1.4, 2.1)
      lctx.fillStyle = rgba(P.top, dark ? 0.35 : 0.42); lctx.fill()
      wave(1, amp, 1, 0)
      const g = lctx.createLinearGradient(0, y0 - amp, 0, S)
      g.addColorStop(0, P.top); g.addColorStop(1, P.deep)
      lctx.fillStyle = g; lctx.fill()
      // shine
      lctx.globalAlpha = 0.18
      lctx.fillStyle = '#ffffff'
      const sy = Math.max(y0 + amp + r * 0.3, r * 0.55)
      if (sy < S - r * 0.45) { lctx.beginPath(); lctx.ellipse(r * 0.52, sy, r * 0.065, r * 0.19, -0.4, 0, Math.PI * 2); lctx.fill() }
      lctx.globalAlpha = 1
      for (const b of L.bubbles) {
        if (b.y < y0) continue
        lctx.globalAlpha = Math.min(1, b.life) * 0.55
        lctx.strokeStyle = '#ffffff'; lctx.lineWidth = 1.4
        lctx.beginPath(); lctx.arc(b.x, b.y, b.r, 0, Math.PI * 2); lctx.stroke()
      }
      lctx.globalAlpha = 1
    }
    lctx.restore()
    if (wetEl) {
      // the white copy of the label shows only below the waterline (23px = canvas inset)
      const top = lv > 0.001 ? 23 + S - lv * S : 9999
      const v = `inset(${top.toFixed(1)}px 0 0 0)`
      wetEl.style.clipPath = v; wetEl.style.webkitClipPath = v
      if (dryEl) {
        // the dark copy shows only above it, so the two never stack into a muddy grey
        const d = `inset(0 0 ${Math.max(0, lsize + 46 - top).toFixed(1)}px 0)`
        dryEl.style.clipPath = d; dryEl.style.webkitClipPath = d
      }
    }
  }
  function setNum(v) { numShown = v; const t = gfmt(v); for (const e of numEls) e.textContent = t }
  let liquidTask = null
  function animateTo(level, num, splash) {
    L.target = level
    if (reduced || !lctx) { L.level = level; drawLiquid(); setNum(num); return }
    const from = L.level, nFrom = numShown, t0 = performance.now()
    if (splash) {
      L.amp = Math.min(1, L.amp + 0.9)
      const S = lsize
      for (let i = 0; i < 9; i++) L.bubbles.push({ x: S * (0.25 + Math.random() * 0.5), y: S - 6 - Math.random() * 20, r: 1.5 + Math.random() * 3.5, v: 25 + Math.random() * 45, life: 1 })
    }
    if (liquidTask) fxTasks.delete(liquidTask)
    let last = t0
    liquidTask = {
      step(now) {
        const dt = Math.min(0.05, (now - last) / 1000); last = now
        const p = clamp((now - t0) / 900, 0, 1)
        const e = 1 - Math.pow(1 - p, 3)
        L.level = from + (level - from) * e
        setNum(nFrom + (num - nFrom) * e)
        L.amp *= Math.pow(0.32, dt)
        L.phase += dt * (2.2 + L.amp * 4)
        for (const b of L.bubbles) { b.y -= b.v * dt; b.x += Math.sin(now / 200 + b.r) * 0.3; b.life -= dt * 0.7 }
        L.bubbles = L.bubbles.filter((b) => b.life > 0)
        drawLiquid()
        return p < 1 || L.amp > 0.03 || L.bubbles.length > 0
      },
      end() { L.level = level; L.amp = 0; L.bubbles = []; setNum(num); drawLiquid(); liquidTask = null }
    }
    fxTasks.add(liquidTask)
    kick()
  }

  // splash particles when the goal is reached
  function celebrate() {
    if (reduced) return
    const vEl = app.querySelector('.vessel')
    if (!vEl) return
    const ab = app.getBoundingClientRect(), vb = vEl.getBoundingClientRect()
    const W = ab.width, H = ab.height, dpr = Math.min(2, window.devicePixelRatio || 1)
    fx.width = W * dpr; fx.height = H * dpr
    const c = fx.getContext('2d')
    const cx = vb.left - ab.left + vb.width / 2, cy = vb.top - ab.top + vb.height / 2
    const cols = [P.top, P.ac, P.aq, '#ffffff', P.deep]
    const ps = []
    for (let i = 0; i < 70; i++) {
      const a = Math.random() * Math.PI * 2, sp = 180 + Math.random() * 380
      ps.push({ x: cx + Math.cos(a) * vb.width * 0.38, y: cy + Math.sin(a) * vb.width * 0.38, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 160, r: 2.5 + Math.random() * 4.5, c: cols[i % cols.length], life: 1 })
    }
    let last = performance.now()
    fxTasks.add({
      step(now) {
        const dt = Math.min(0.04, (now - last) / 1000); last = now
        c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H)
        let alive = 0
        for (const p of ps) {
          if (p.life <= 0) continue
          p.vy += 720 * dt; p.vx *= 0.985; p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt * 0.75
          if (p.life <= 0 || p.y > H + 20) { p.life = 0; continue }
          alive++
          c.globalAlpha = Math.min(1, p.life * 1.4)
          c.fillStyle = p.c
          // droplet: circle with a small tail in the direction of travel
          const ang = Math.atan2(p.vy, p.vx)
          c.beginPath(); c.arc(p.x, p.y, p.r, ang - Math.PI / 2, ang + Math.PI / 2)
          c.lineTo(p.x - Math.cos(ang) * p.r * 2.4, p.y - Math.sin(ang) * p.r * 2.4); c.closePath(); c.fill()
        }
        c.globalAlpha = 1
        return alive > 0
      },
      end() { c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, fx.width, fx.height) }
    })
    kick()
  }

  // ───────────────────────── toast ─────────────────────────
  let toastTimer = 0, undoFn = null
  function toast(msg, undo) {
    toastEl.querySelector('span').textContent = msg
    undoFn = undo || null
    toastEl.classList.toggle('nobtn', !undo)
    toastEl.classList.add('on')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { toastEl.classList.remove('on'); undoFn = null }, undo ? 4200 : 2600)
  }
  cleanups.push(() => clearTimeout(toastTimer))
  toastEl.querySelector('button').addEventListener('click', () => {
    const f = undoFn; undoFn = null; toastEl.classList.remove('on'); clearTimeout(toastTimer)
    if (f) f()
  })

  // ───────────────────────── derived numbers ─────────────────────────
  function streakInfo() {
    // consecutive days that met their goal, ending today (or yesterday while today is open)
    let n = 0
    let d = todayD()
    if (dayMl(todayKey) < dayGoal(todayKey)) d = addDays(d, -1)
    for (let i = 0; i < 400; i++) {
      const k = keyOf(d)
      if (dayMl(k) >= dayGoal(k) && dayMl(k) > 0) { n++; d = addDays(d, -1) } else break
    }
    return n
  }
  function paceInfo() {
    const ml = dayMl(todayKey), goal = goalMl()
    const have = glassesOf(ml), want = settings.goal
    if (ml >= goal) return { done: true, html: `<em>Goal reached</em> · ${ml > goal * 1.05 ? `${gfmt(have - want)} extra, nice` : 'nicely done'}` }
    const n = new Date(), h = n.getHours() + n.getMinutes() / 60
    const left = gfmt(want - have)
    if (h < 7) return { html: `Fresh day · <em>${left} ${want - have > 1 ? 'glasses' : 'glass'}</em> to go` }
    const expected = want * clamp((h - 7) / 15, 0, 1)
    const diff = have - expected
    if (h >= 22) return { html: `<em>${left} to go</em> · a last glass before bed?` }
    if (diff >= 0.75) return { html: `<em>Ahead of pace</em> by ${gfmt(diff)} · ${left} to go` }
    if (diff > -0.75) return { html: `<em>Right on pace</em> · ${left} to go` }
    return { html: `<em>${gfmt(-diff)} behind pace</em> · time for a glass` }
  }

  // ───────────────────────── render ─────────────────────────
  function ringSvg(S, have) {
    const n = settings.goal, r = S / 2 - 9, cx = S / 2, gap = n > 10 ? 3.2 : 4.2
    const seg = 360 / n
    const pt = (a) => { const t = (a - 90) * Math.PI / 180; return [cx + r * Math.cos(t), cx + r * Math.sin(t)] }
    const arc = (a0, a1) => { const [x0, y0] = pt(a0), [x1, y1] = pt(a1); return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}` }
    let out = ''
    for (let i = 0; i < n; i++) {
      const a0 = i * seg + gap / 2, a1 = (i + 1) * seg - gap / 2
      out += `<path d="${arc(a0, a1)}" style="stroke:var(--ac-soft)" stroke-width="12" stroke-linecap="round" fill="none"/>`
      const f = clamp(have - i, 0, 1)
      if (f > 0.02) out += `<path class="seg" d="${arc(a0, a0 + (a1 - a0) * f)}" stroke="url(#wa-grad)" stroke-width="12" stroke-linecap="round" fill="none"/>`
    }
    return `<svg class="ring" viewBox="0 0 ${S} ${S}" aria-hidden="true">${out}</svg>`
  }

  function renderAll(fresh = true) {
    if (!loaded) return
    const tk = todayKey
    const ml = dayMl(tk), goal = goalMl(), have = glassesOf(ml)
    const pace = paceInfo()
    const streak = streakInfo()
    ctx.glance?.set({ template: 'progress', title: 'Water', value: Math.round(have * 10) / 10, goal: settings.goal, unit: 'glasses', label: `${vol(ml, false)} / ${vol(goal)}`, style: 'ring', accent: 'blue', staleAfter: 86400 }).catch(() => {})
    const t = todayD()
    const sips = days.get(tk)?.sips || []
    const W = Math.max(280, scroller.clientWidth - 32)
    const S = compact ? Math.min(150, Math.max(110, app.clientHeight - 44)) : Math.min(252, W - 70)
    const inner = S - 46
    const sz = sizes()

    // timeline (6 AM → midnight)
    const tlStart = 6, tlEnd = 24
    const nowH = new Date().getHours() + new Date().getMinutes() / 60
    const tpos = (ms) => { const d = new Date(ms); const h = d.getHours() + d.getMinutes() / 60; return clamp((h - tlStart) / (tlEnd - tlStart), 0, 1) * 100 }
    let lastPos = -99, lastLane = 1
    const drops = sips.map((s) => { const x = tpos(s.t); const lane = x - lastPos < 3.6 ? 1 - lastLane : 0; lastPos = x; lastLane = lane; return `<i class="dr${lane ? ' up' : ''}${s.ml < settings.glassMl * 0.75 ? ' s' : ''}${s.ml > settings.glassMl * 1.4 ? ' big' : ''}" style="left:${x.toFixed(2)}%">${I.drop.replace('<path', '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor"').replace('/>', '/></svg>')}</i>` }).join('')
    const nowPct = clamp((nowH - tlStart) / (tlEnd - tlStart), 0, 1) * 100

    const list = [...sips].reverse()
    const shown = showAll ? list : list.slice(0, 4)
    const sipRows = shown.map((s) => {
      const k = kindOf(s.ml)
      return `<li class="sip" data-id="${esc(s.id)}"><span class="bub">${ic(k.i)}</span><span class="tx"><b>${esc(k.n)} · ${vol(s.ml)}${s.sample ? '<span class="tag">Example</span>' : ''}</b><small>${fmtTime.format(new Date(s.t))}</small></span><button class="rm" data-act="rm" data-id="${esc(s.id)}" aria-label="Remove this drink">${ic(I.x)}</button></li>`
    }).join('')

    // history
    const hist = []
    for (let i = 6; i >= 0; i--) { const d = addDays(t, -i); const k = keyOf(d); hist.push({ k, d, ml: dayMl(k), goal: dayGoal(k) }) }
    const maxR = Math.max(1.25, ...hist.map((h) => h.ml / (h.goal || 1)))
    const scale = Math.min(maxR, 1.6)
    if (sel && !hist.some((h) => h.k === sel)) sel = null
    const bars = hist.map((h) => {
      const r = h.ml / (h.goal || 1)
      const met = h.ml > 0 && r >= 1
      const g = glassesOf(h.ml)
      return `<button class="bd${met ? ' met' : ''}${h.k === tk ? ' today' : ''}${h.k === sel ? ' sel' : ''}" data-act="day" data-k="${h.k}" aria-label="${esc(fmtMed.format(h.d))}: ${gfmt(g)} glasses"><span class="n">${h.ml > 0 ? gfmt(g) : ''}</span><span class="col"><i style="height:${(clamp(r / scale, 0, 1) * 100).toFixed(1)}%"></i></span><span class="w">${fmtNarrow.format(h.d)}</span></button>`
    }).join('')
    const goalPct = 1 / scale
    const done7 = hist.filter((h) => h.ml > 0 && h.ml >= h.goal).length
    const logged = hist.filter((h) => h.ml > 0)
    const avg = logged.length ? logged.reduce((s, h) => s + glassesOf(h.ml), 0) / logged.length : 0
    const selH = hist.find((h) => h.k === sel)
    const info = selH
      ? `<b>${esc(fmtMed.format(selH.d))}</b> · <span class="${selH.ml >= selH.goal && selH.ml > 0 ? 'met' : ''}">${gfmt(glassesOf(selH.ml))} of ${gfmt(glassesOf(selH.goal))} glasses</span> · ${vol(selH.ml)}`
      : 'Dashed line = your goal · tap a day for its total'

    const extra = have >= settings.goal + 0.5 ? `+${gfmt(have - settings.goal)}` : ''

    scroller.innerHTML = `
<div class="hd">
  <div class="t"><div class="eyebrow">${esc(fmtLong.format(t))}</div><h1>Water</h1></div>
  <span class="streak${streak ? '' : ' off'}" aria-label="${streak}-day streak">${ic(I.flame)}${nf0.format(streak)}</span>
  <button class="ib" data-act="settings" aria-label="Settings">${ic(I.gear)}</button>
</div>
${hasSamples() ? `<div class="banner"><span>Example drinks to show you around. Clear them to start your own log.</span><button data-act="clear-ex">Clear</button></div>` : ''}
<div class="card hero">
  <div class="vessel" style="--vs:${S}px">
    ${ringSvg(S, have)}
    <canvas width="${Math.round(inner * Math.min(2, window.devicePixelRatio || 1))}" height="${Math.round(inner * Math.min(2, window.devicePixelRatio || 1))}" style="left:23px;top:23px;width:${inner}px;height:${inner}px"></canvas>
    ${['dry', 'wet'].map((c) => `<div class="lab ${c}"${c === 'wet' ? ' aria-hidden="true"' : ''}><b>${gfmt(numShown)}</b><span class="of">of ${nf0.format(settings.goal)} glasses</span><span class="vol">${vol(ml, false)} / ${vol(goal)}</span></div>`).join('')}
    <span class="extra${extra ? ' on' : ''}">${extra}</span>
  </div>
  <div class="cside"><div class="eyebrow">Water · today</div><div class="big">${vol(ml)}</div><div class="cp">${ml >= goal ? 'Goal reached' : `${vol(Math.max(0, goal - ml))} to go`}${streak ? `<br>${streak}-day streak` : ''}</div>
    <div class="adds"><button class="add" data-act="add" data-ml="${sz[1].ml}" aria-label="Add a glass, ${vol(sz[1].ml)}">${ic(I.plus)}Glass<small>${vol(sz[1].ml)}</small></button><button class="sz" data-act="add" data-ml="${sz[2].ml}" aria-label="Add a bottle, ${vol(sz[2].ml)}">${ic(I.bottle)}${vol(sz[2].ml)}</button></div>
    <div class="mini">${hist.map((h) => `<i><u style="height:${(clamp(h.ml / (h.goal || 1), 0, 1) * 100).toFixed(0)}%"></u></i>`).join('')}</div>
  </div>
  <div class="pace${pace.done ? ' done' : ''}">${pace.html}</div>
  <div class="adds full">
    <button class="sz s" data-act="add" data-ml="${sz[0].ml}" aria-label="Add half a glass, ${vol(sz[0].ml)}">${ic(sz[0].icon)}${vol(sz[0].ml)}</button>
    <button class="add" data-act="add" data-ml="${sz[1].ml}" aria-label="Add a glass, ${vol(sz[1].ml)}">${ic(I.plus)}Add a glass<small>${vol(sz[1].ml)}</small></button>
    <button class="sz" data-act="add" data-ml="${sz[2].ml}" aria-label="Add a bottle, ${vol(sz[2].ml)}">${ic(sz[2].icon)}${vol(sz[2].ml)}</button>
  </div>
  <button class="undo" data-act="undo-last" ${sips.length ? '' : 'disabled'}>${ic(I.undo)}Remove last drink</button>
</div>
<div class="sec"><h2>Today</h2><span>${sips.length ? `${sips.length} ${sips.length === 1 ? 'drink' : 'drinks'} · ${vol(ml)}` : 'Nothing yet'}</span></div>
<div class="card today">
  <div class="tl"><div class="track"></div><div class="past" style="width:${nowPct.toFixed(2)}%"></div>${drops}<div class="now" style="left:${nowPct.toFixed(2)}%"></div></div>
  <div class="tlx"><span>6 AM</span><span>Noon</span><span>6 PM</span><span>12 AM</span></div>
  ${sips.length ? `<ul class="sips">${sipRows}</ul>${list.length > 4 ? `<button class="more" data-act="more">${showAll ? 'Show less' : `Show all ${list.length}`}</button>` : ''}` : `<div class="none">Your first glass of the day lands here.</div>`}
</div>
<div class="sec"><h2>Last 7 days</h2><span>${done7} of 7 on goal</span></div>
<div class="card hist">
  <div class="stats">
    <div class="st"><b>${nf0.format(streak)}</b><small>Day streak</small></div>
    <div class="st"><b>${gfmt(avg)}</b><small>Avg glasses</small></div>
    <div class="st"><b>${vol(hist.reduce((s, h) => s + h.ml, 0))}</b><small>This week</small></div>
  </div>
  <div class="bars"><div class="goalln" style="bottom:${(32 + 92 * goalPct).toFixed(1)}px"></div>${bars}</div>
  <div class="dayinfo">${info}</div>
</div>`
    // compact layout: the full-width add row is replaced by the side column's
    app.querySelector('.adds.full').style.display = compact ? 'none' : ''
    // narrow phones / ml labels: drop the volume suffix rather than clip the label
    for (const b of app.querySelectorAll('.add')) if (b.offsetWidth && b.scrollWidth > b.clientWidth + 1) b.classList.add('tight')
    numEls = [...app.querySelectorAll('.lab b')]
    wetEl = app.querySelector('.lab.wet')
    dryEl = app.querySelector('.lab.dry')
    lc = app.querySelector('.vessel canvas')
    lsize = inner
    ldpr = Math.min(2, window.devicePixelRatio || 1)
    lctx = lc.getContext('2d')
    if (fresh === 'drink') return
    if (fresh) { L.level = 0; numShown = 0; animateTo(clamp(ml / goal, 0, 1), have, false) }
    else { L.level = L.target = clamp(ml / goal, 0, 1); setNum(have); drawLiquid() }
  }

  // ───────────────────────── actions ─────────────────────────
  function ensureToday() {
    if (!days.has(todayKey)) days.set(todayKey, { d: todayKey, goalMl: goalMl(), sips: [] })
    const r = days.get(todayKey); r.goalMl = goalMl(); return r
  }
  function afterChange(splash, wasMet) {
    const ml = dayMl(todayKey), goal = goalMl()
    const prevLevel = L.level, prevNum = numShown
    renderAll('drink')
    L.level = prevLevel; numShown = prevNum
    setNum(prevNum)
    drawLiquid()
    animateTo(clamp(ml / goal, 0, 1), glassesOf(ml), splash)
    if (splash) { const v = app.querySelector('.vessel'); v?.classList.remove('bump'); void v?.offsetWidth; v?.classList.add('bump') }
    const met = ml >= goal
    if (met && !wasMet) {
      const s = streakInfo()
      setTimeout(celebrate, 350)
      return s > 1 ? `Goal reached · ${s}-day streak` : 'Goal reached — well done'
    }
    return null
  }
  function addDrink(ml) {
    const wasMet = dayMl(todayKey) >= goalMl()
    const r = ensureToday()
    const sip = { id: uid(), t: Date.now(), ml }
    r.sips.push(sip)
    if (r.sips.length > 80) r.sips.splice(0, r.sips.length - 80)
    saveDay(todayKey)
    const msg = afterChange(true, wasMet)
    const k = todayKey
    toast(msg || `+${vol(ml)} · ${gfmt(glassesOf(dayMl(k)))} of ${nf0.format(settings.goal)}`, () => {
      const d = days.get(k); if (!d) return
      d.sips = d.sips.filter((x) => x.id !== sip.id)
      saveDay(k); if (k === todayKey) afterChange(false, true)
    })
  }
  function removeDrink(id) {
    const r = days.get(todayKey); if (!r) return
    const i = r.sips.findIndex((x) => x.id === id); if (i < 0) return
    const [sip] = r.sips.splice(i, 1)
    saveDay(todayKey)
    afterChange(false, true)
    const k = todayKey
    toast(`Removed ${vol(sip.ml)}`, () => {
      const d = days.get(k) || { d: k, goalMl: goalMl(), sips: [] }
      days.set(k, d)
      const wasMet = dayMl(k) >= goalMl()
      d.sips.push(sip); d.sips.sort((a, b) => a.t - b.t)
      saveDay(k); if (k === todayKey) afterChange(false, wasMet)
    })
  }
  async function clearExamples() {
    const snap = new Map([...days].map(([k, r]) => [k, { ...r, sips: [...r.sips] }]))
    const touched = []
    for (const [k, r] of days) {
      if (!r.sips.some((s) => s.sample)) continue
      r.sips = r.sips.filter((s) => !s.sample)
      touched.push(k)
      if (!r.sips.length) days.delete(k)
    }
    sel = null; ctx.setState?.({ sel: null })
    renderAll(true)
    await Promise.all(touched.map(saveDay))
    toast('Examples cleared', async () => {
      for (const k of touched) { const r = snap.get(k); if (r) days.set(k, r) }
      renderAll(true)
      await Promise.all(touched.map(saveDay))
    })
  }

  scroller.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]')
    if (!b) return
    const act = b.dataset.act
    if (act === 'retry') { boot(); return }
    if (!loaded) return
    if (act === 'add') addDrink(Number(b.dataset.ml) || settings.glassMl)
    else if (act === 'rm') removeDrink(b.dataset.id)
    else if (act === 'undo-last') { const s = days.get(todayKey)?.sips; if (s?.length) removeDrink(s[s.length - 1].id) }
    else if (act === 'more') { showAll = !showAll; renderAll(false) }
    else if (act === 'day') { sel = sel === b.dataset.k ? null : b.dataset.k; ctx.setState?.({ sel }); renderAll(false) }
    else if (act === 'settings') openSheet()
    else if (act === 'clear-ex') clearExamples()
  })

  // ───────────────────────── settings sheet ─────────────────────────
  let draft = null
  const GL = { oz: [6, 8, 12, 16].map((v) => v * OZ), ml: [200, 250, 330, 500] }
  function sheetHtml() {
    const opts = GL[draft.unit]
    const near = opts.reduce((b, v) => (Math.abs(v - draft.glassMl) < Math.abs(b - draft.glassMl) ? v : b), opts[0])
    const vf = (ml) => draft.unit === 'ml' ? `${nf0.format(ml)} ml` : `${nf0.format(Math.round(ml / OZ))} oz`
    const total = draft.goal * draft.glassMl
    const tot = draft.unit === 'ml' ? `${nf.format(Math.round(total / 100) / 10)} L` : `${nf0.format(Math.round(total / OZ))} fl oz`
    return `
<div class="shd"><b>Your daily goal</b><button class="ib" data-sact="close" aria-label="Close" style="box-shadow:none;background:var(--sf2)">${ic(I.x)}</button></div>
<div class="lbl">Glasses a day</div>
<div class="stepper"><button data-sact="dec" aria-label="Fewer glasses" ${draft.goal <= 4 ? 'disabled' : ''}>${ic(I.minus)}</button><div class="v"><b>${draft.goal}</b><small>${tot} a day</small></div><button data-sact="inc" aria-label="More glasses" ${draft.goal >= 16 ? 'disabled' : ''}>${ic(I.plus)}</button></div>
<div class="lbl">Glass size</div>
<div class="segc">${opts.map((v) => `<button data-sact="glass" data-v="${v}" class="${Math.abs(v - near) < 0.5 ? 'on' : ''}">${vf(v)}</button>`).join('')}</div>
<div class="lbl">Units</div>
<div class="segc"><button data-sact="unit" data-v="oz" class="${draft.unit === 'oz' ? 'on' : ''}">Fluid ounces</button><button data-sact="unit" data-v="ml" class="${draft.unit === 'ml' ? 'on' : ''}">Milliliters</button></div>
<div class="sact">${(days.get(todayKey)?.sips.length || 0) ? '<button class="del" data-sact="reset">Reset today</button>' : ''}<button class="save" data-sact="save">Save</button></div>
<div class="sinfo">A common target is around 8 glasses, more on hot or active days.<br>Past days keep the goal they had.</div>`
  }
  function openSheet() {
    draft = { ...settings }
    toastEl.classList.remove('on'); clearTimeout(toastTimer); undoFn = null
    sbody.innerHTML = sheetHtml()
    layer.classList.add('show')
    void layer.offsetWidth
    layer.classList.add('open')
  }
  function closeSheet() {
    layer.classList.remove('open')
    panel.style.transform = ''
    setTimeout(() => { if (!layer.classList.contains('open')) layer.classList.remove('show') }, reduced ? 0 : 340)
  }
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  sbody.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sact]'); if (!b) return
    const a = b.dataset.sact
    if (a === 'close') return closeSheet()
    if (a === 'dec') draft.goal = Math.max(4, draft.goal - 1)
    else if (a === 'inc') draft.goal = Math.min(16, draft.goal + 1)
    else if (a === 'glass') draft.glassMl = Number(b.dataset.v)
    else if (a === 'unit') {
      if (draft.unit === b.dataset.v) return
      draft.unit = b.dataset.v
      const opts = GL[draft.unit]
      draft.glassMl = opts.reduce((best, v) => (Math.abs(v - draft.glassMl) < Math.abs(best - draft.glassMl) ? v : best), opts[0])
    } else if (a === 'save') {
      const wasMet = dayMl(todayKey) >= goalMl()
      settings = { ...draft }
      if (days.has(todayKey)) { days.get(todayKey).goalMl = goalMl(); saveDay(todayKey) }
      saveSettings()
      closeSheet()
      const msg = afterChange(false, wasMet)
      toast(msg || `Goal: ${settings.goal} glasses · ${vol(goalMl())}`, null)
      return
    } else if (a === 'reset') {
      const r = days.get(todayKey); if (!r) return
      const snap = [...r.sips]
      r.sips = []
      saveDay(todayKey)
      closeSheet()
      afterChange(false, true)
      const k = todayKey
      toast('Today reset', () => { const d = days.get(k) || { d: k, goalMl: goalMl(), sips: [] }; d.sips = snap; days.set(k, d); saveDay(k); if (k === todayKey) afterChange(false, true) })
      return
    }
    sbody.innerHTML = sheetHtml()
  })
  // swipe down to dismiss (grab bar and sheet header)
  {
    let y0 = null, dy = 0, t0 = 0
    const start = (e) => {
      if (!e.target.closest('.grab, .shd') || e.target.closest('button')) return
      y0 = e.touches ? e.touches[0].clientY : e.clientY; dy = 0; t0 = Date.now(); panel.classList.add('drag')
    }
    const move = (e) => {
      if (y0 == null) return
      dy = Math.max(0, (e.touches ? e.touches[0].clientY : e.clientY) - y0)
      panel.style.transform = `translateY(${dy}px)`
      if (e.cancelable) e.preventDefault()
    }
    const end = () => {
      if (y0 == null) return
      panel.classList.remove('drag')
      const fast = dy > 40 && Date.now() - t0 < 250
      y0 = null
      if (dy > 110 || fast) closeSheet(); else panel.style.transform = ''
    }
    panel.addEventListener('touchstart', start, { passive: true })
    panel.addEventListener('touchmove', move, { passive: false })
    panel.addEventListener('touchend', end)
    panel.addEventListener('touchcancel', end)
    panel.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') start(e) })
    const pm = (e) => { if (e.pointerType === 'mouse') move(e) }
    const pu = (e) => { if (e.pointerType === 'mouse') end() }
    window.addEventListener('pointermove', pm); window.addEventListener('pointerup', pu)
    cleanups.push(() => { window.removeEventListener('pointermove', pm); window.removeEventListener('pointerup', pu) })
  }

  // ───────────────────────── clock: midnight rollover + pace ─────────────────────────
  let tick = 0
  const startTick = () => {
    clearInterval(tick)
    tick = setInterval(() => {
      if (ctx.paused || !loaded) return
      const k = keyOf(todayD())
      if (k !== todayKey) { todayKey = k; showAll = false; renderAll(true); return }
      const pe = app.querySelector('.pace')
      if (pe) { const p = paceInfo(); pe.innerHTML = p.html; pe.classList.toggle('done', !!p.done) }
    }, 60000)
  }
  cleanups.push(() => clearInterval(tick))
  cleanups.push(ctx.onPause?.(() => { clearInterval(tick); tick = 0; cancelAnimationFrame(raf); raf = 0 }) || (() => {}))
  cleanups.push(ctx.onResume?.(() => {
    startTick()
    const k = keyOf(todayD())
    if (loaded && k !== todayKey) { todayKey = k; renderAll(true) } else if (loaded) { renderAll(false) }
    kick()
  }) || (() => {}))
  cleanups.push(ctx.onThemeChange?.(() => { applyVars(); if (loaded) renderAll(false) }) || (() => {}))

  try { const ro = new ResizeObserver(() => sizeCheck()); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}

  // ───────────────────────── boot ─────────────────────────
  async function boot() {
    loaded = false
    try {
      await load()
      loaded = true
      compact = app.clientHeight > 0 && app.clientHeight < 560
      app.classList.toggle('compact', compact)
      renderAll(true)
      startTick()
    } catch (e) {
      scroller.innerHTML = `<div class="card err">${ic(I.drop)}<b>Couldn’t load your water log</b><p>${esc(e?.message || 'Something went wrong.')}</p><button data-act="retry">Try again</button></div>`
    }
  }
  sizeCheck()
  await boot()
}
