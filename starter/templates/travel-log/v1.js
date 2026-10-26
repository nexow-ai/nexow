// nexow:mobile-ready
// Travel Log — every country you've set foot in, lit up on a night-sky dot map of the world,
// with passport stamps, a continent board, a wishlist and real-world stats.
//
// DATA (network only through ctx.data.http, all keyless)
//   countries  https://cdn.jsdelivr.net/npm/world-countries@5.1.0/countries.json
//              (mledoze/countries — the open dataset REST Countries is built on; REST Countries
//              itself now requires an API key, so the widget reads the same data straight)
//   map        https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-110m.json (Natural Earth)
//   population https://api.worldbank.org/v2/country/all/indicator/SP.POP.TOTL?format=json&mrnev=1
//              (optional; the People tile shows Retry when it is unavailable)
//
// STORAGE (ctx.store, one key per country so two devices never clobber each other)
//   trip:<CCA3> -> { cca3, status ('been' | 'want'), year (number | null), note, added, touched, sample? }
//   meta        -> { seeded: true }   sample trips are only ever added once
// ctx.state keeps UI prefs only: { tab: 'been' | 'want', route: boolean }.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('tl')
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
  // Signature: coral "visited" light on a midnight-navy dot map, sky blue for the wishlist.
  // Stamps are inked per continent, like real passport stamps.
  const INK = { EU: '#4656d4', AS: '#cf3f34', AF: '#c07a10', NA: '#0f8486', SA: '#3a8a35', OC: '#8a46c6', AN: '#557694' }
  let dark = false
  let P = {}
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx0 = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const bg = dark ? mix(bg0, '#0b1124', 0.55) : mix(bg0, '#eef0f7', 0.9)
    const tx = dark ? mix(tx0, '#eef1ff', 0.3) : mix(tx0, '#121933', 0.6)
    const ac = dark ? '#ff6b86' : '#ec3a5c'
    const want = dark ? '#7cc8ff' : '#2a7fd4'
    const sf = dark ? mix(bg, '#ffffff', 0.055) : '#ffffff'
    P = {
      bg, sf, tx, ac, want,
      mapA: dark ? '#0a1229' : '#0e1838', mapB: dark ? '#121d40' : '#1a2858',
      land: 'rgba(176,192,255,.34)', sea: 'rgba(168,186,255,.07)', been: '#ff6582', beenHalo: 'rgba(255,101,130,.26)',
      wantDot: '#82cbff', sel: '#ffffff', route: 'rgba(255,214,222,.62)'
    }
    const v = {
      '--bg': bg,
      '--sf': sf,
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', '#5a66a8', 0.08),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.45),
      '--hair': dark ? mix(bg, tx, 0.14) : mix('#ffffff', '#24305e', 0.12),
      '--ac': ac,
      '--ac-soft': dark ? mix(bg, ac, 0.2) : mix('#ffffff', ac, 0.1),
      '--ac-ink': '#ffffff',
      '--want': want,
      '--want-soft': dark ? mix(bg, want, 0.2) : mix('#ffffff', want, 0.1),
      '--seg': dark ? mix(bg, '#ffffff', 0.17) : '#ffffff',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(20,30,70,.05), 0 10px 26px rgba(20,30,70,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.12)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(12,18,40,.34)',
      '--mapA': P.mapA, '--mapB': P.mapB,
      '--del': dark ? '#f87171' : '#c2410c'
    }
    for (const k in INK) v['--ink-' + k] = dark ? mix(INK[k], '#ffffff', 0.38) : INK[k]
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const nfc = new Intl.NumberFormat(LOC, { notation: 'compact', maximumSignificantDigits: 3 })
  const pct = (v) => (v > 0 && v < 0.1 ? '<0.1' : v < 10 ? v.toFixed(1).replace(/\.0$/, '') : Math.round(v)) + '%'
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const hash = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) } return h >>> 0 }
  const thisYear = () => new Date().getFullYear()
  const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plane: '<path d="M10.5 13.5L4 11l1.2-1.6 7 1L16.6 6c.9-.9 2.4-1 3.1-.3.7.7.6 2.2-.3 3.1l-4.4 4.4 1 7L14.4 21.4 11.9 15"/><path d="M6 18l2.5-2.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
    bookmark: '<path d="M7 4h10v16.5l-5-3.6-5 3.6z"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    back: '<path d="M15 5l-7 7 7 7"/>',
    minus: '<path d="M5 12h14"/>',
    route: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18c6 0 2-12 8-12" stroke-dasharray="2.5 3"/>',
    retry: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>',
    globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.3 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.3-3.8-8.5S9.4 5.9 12 3.5z"/>',
    spark: '<path d="M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z"/>'
  }
  const CONT = [
    { k: 'EU', name: 'Europe' }, { k: 'AS', name: 'Asia' }, { k: 'AF', name: 'Africa' },
    { k: 'NA', name: 'North America', short: 'N. America' }, { k: 'SA', name: 'South America', short: 'S. America' }, { k: 'OC', name: 'Oceania' }
  ]
  const CONT_NAME = Object.fromEntries([...CONT.map((c) => [c.k, c.name]), ['AN', 'Antarctica']])
  const contOf = (region, subregion) => region === 'Europe' ? 'EU' : region === 'Asia' ? 'AS' : region === 'Africa' ? 'AF' : region === 'Oceania' ? 'OC'
    : region === 'Americas' ? (subregion === 'South America' ? 'SA' : 'NA') : 'AN'

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'tl-app'
  app.innerHTML = `
<style>
#root.tl{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.tl>#tl-app{overflow:hidden!important;min-height:0}
#tl-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#tl-app *{box-sizing:border-box}
#tl-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .12s}
#tl-app button:active{transform:scale(.96)}
#tl-app p,#tl-app h1,#tl-app h2,#tl-app h3,#tl-app label,#tl-app li{overflow-wrap:normal}
#tl-app svg{max-height:none!important}
#tl-app .ic{width:20px;height:20px;flex:none}
#tl-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
/* header */
#tl-app .hd{display:flex;align-items:flex-end;gap:12px;padding:6px 2px 0}
#tl-app .hd .t{flex:1;min-width:0}
#tl-app .eyebrow{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:750;letter-spacing:.1em;text-transform:uppercase;color:var(--ac);white-space:nowrap}
#tl-app .eyebrow .ic{width:16px;height:16px}
#tl-app h1{margin:4px 0 0;font-size:36px;line-height:1.02;font-weight:800;letter-spacing:-.03em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app h1 .u{font-size:22px;font-weight:700;letter-spacing:-.01em;color:var(--mu);margin-left:6px}
#tl-app .sub{margin-top:5px;color:var(--mu);font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app .sub b{color:var(--tx);font-weight:750}
#tl-app .addb{width:50px;height:50px;min-height:50px;border-radius:25px;background:var(--ac);color:var(--ac-ink);display:grid;place-items:center;flex:none;box-shadow:0 8px 20px color-mix(in srgb,var(--ac) 38%,transparent)}
#tl-app .addb .ic{width:24px;height:24px}
/* map */
#tl-app .mapc{position:relative;margin:14px 0 0;border-radius:24px;overflow:hidden;background:radial-gradient(120% 90% at 50% 0%,var(--mapB),var(--mapA));box-shadow:${'0 1px 2px rgba(10,16,40,.1),0 14px 34px rgba(10,16,40,.22)'};padding:44px 10px 40px}
#tl-app .mapc::after{content:"";position:absolute;inset:0;border-radius:24px;box-shadow:inset 0 0 0 1px rgba(255,255,255,.07);pointer-events:none}
#tl-app .mapw{position:relative;width:100%;touch-action:pan-y}
#root #tl-app canvas.map{display:block;width:100%!important;max-width:none!important;max-height:none!important}
#tl-app .mtop{position:absolute;left:14px;right:10px;top:10px;min-height:30px;display:flex;align-items:center;gap:8px;z-index:2}
#tl-app .mtitle{flex:1;min-width:0;color:rgba(230,236,255,.9);font-size:12px;font-weight:750;letter-spacing:.1em;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app .smp{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:6px;background:rgba(255,255,255,.14);color:#fff;font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;vertical-align:2px;margin-left:6px}
#tl-app .rtg{height:30px;min-height:30px;padding:0 11px 0 9px;border-radius:15px;display:inline-flex;align-items:center;gap:5px;font-size:12.5px;font-weight:750;color:rgba(230,236,255,.75);background:rgba(255,255,255,.08)}
#tl-app .rtg .ic{width:16px;height:16px}
#tl-app .rtg.on{color:#fff;background:rgba(255,101,130,.28)}
#tl-app .mleg{position:absolute;left:14px;right:14px;bottom:12px;display:flex;align-items:center;gap:14px;color:rgba(230,236,255,.78);font-size:12.5px;font-weight:650;white-space:nowrap;z-index:2;pointer-events:none}
#tl-app .mleg i{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:0}
#tl-app .mleg .hint{margin-left:auto;opacity:.6;font-weight:600;overflow:hidden;text-overflow:ellipsis}
#tl-app .mapc.nomap .hint,#tl-app .mapc.nomap .rtg{display:none}
#tl-app .mmsg{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;color:rgba(230,236,255,.85);font-size:14px;font-weight:600;text-align:center;padding:20px;z-index:3}
#tl-app .mmsg button{height:40px;min-height:40px;padding:0 16px;border-radius:20px;background:rgba(255,255,255,.14);color:#fff;font-weight:750;display:inline-flex;align-items:center;gap:6px}
#tl-app .mmsg .ic{width:18px;height:18px}
#tl-app .mapsk{position:absolute;inset:0;background:linear-gradient(100deg,transparent 30%,rgba(255,255,255,.08) 50%,transparent 70%);background-size:220% 100%;animation:tl-sh 1.4s linear infinite}
/* banner */
#tl-app .banner{display:flex;align-items:center;gap:10px;margin:12px 0 0;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);font-size:13.5px;font-weight:600}
#tl-app .banner .ic{color:var(--ac);width:18px;height:18px}
#tl-app .banner span{flex:1;min-width:0;line-height:1.3}
#tl-app .banner button{height:36px;min-height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--ac);font-weight:750;font-size:13.5px;box-shadow:var(--shadow)}
/* stat tiles */
#tl-app .tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:12px}
#tl-app .tile{min-width:0;padding:12px 12px 11px;border-radius:20px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:left;white-space:normal;display:block}
#tl-app .tile .k{font-size:11.5px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app .tile .v{margin-top:4px;font-size:23px;font-weight:800;letter-spacing:-.03em;line-height:1.05;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app .tile .v small{font-size:14px;font-weight:700;color:var(--mu);letter-spacing:0}
#tl-app .tile .d{margin-top:3px;font-size:12px;font-weight:600;color:var(--mu);line-height:1.25;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#tl-app .tile .rb{display:inline-flex;align-items:center;gap:4px;margin-top:6px;height:28px;min-height:28px;padding:0 10px;border-radius:14px;background:var(--sf2);font-size:12px;font-weight:750;color:var(--ac)}
#tl-app .tile .rb .ic{width:14px;height:14px}
/* section heads */
#tl-app .sh{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin:22px 2px 10px}
#tl-app .sh h2{margin:0;font-size:19px;font-weight:800;letter-spacing:-.015em;white-space:nowrap}
#tl-app .sh span{font-size:13px;font-weight:650;color:var(--mu);white-space:nowrap}
/* continent board */
#tl-app .board{background:var(--sf);border:var(--border);border-radius:22px;box-shadow:var(--shadow);padding:6px 0}
#tl-app .crw{display:block;width:100%;text-align:left;white-space:normal;padding:10px 16px}
#tl-app .crw + .crw{border-top:1px solid var(--hair)}
#tl-app .crw .top{display:flex;align-items:baseline;gap:8px;margin-bottom:7px}
#tl-app .crw .nm{font-size:15px;font-weight:750;white-space:nowrap}
#tl-app .crw .ct{margin-left:auto;font-size:13px;font-weight:700;color:var(--mu);white-space:nowrap}
#tl-app .crw .ct b{color:var(--tx)}
#tl-app .crw .done{font-size:11px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--ac);white-space:nowrap}
#tl-app .sq{display:flex;flex-wrap:wrap;gap:3px}
#tl-app .sq i{width:9px;height:9px;border-radius:2.5px;background:var(--sf2);flex:none}
#tl-app .sq i.b{background:var(--ac)}
#tl-app .sq i.w{background:var(--want-soft);box-shadow:inset 0 0 0 1.5px var(--want)}
#tl-app .sq i.pop{animation:tl-sq .6s cubic-bezier(.2,1.5,.4,1) both}
/* tabs */
#tl-app .tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:4px;margin:22px 0 12px;border-radius:17px;background:var(--sf2)}
#tl-app .tabs button{height:40px;min-height:40px;border-radius:13px;font-size:14px;font-weight:750;color:var(--mu);display:flex;align-items:center;justify-content:center;gap:6px}
#tl-app .tabs button small{font-size:12px;font-weight:800;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:var(--hair);color:var(--mu);display:inline-grid;place-items:center}
#tl-app .tabs button.on{background:var(--seg);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#tl-app .tabs button.on small{background:var(--ac);color:#fff}
#tl-app .tabs button.on[data-tab=want] small{background:var(--want)}
/* stamps */
#tl-app .stamps{display:grid;grid-template-columns:1fr 1fr;gap:12px 12px}
#tl-app .stamp{position:relative;display:block;width:100%;padding:5px;text-align:left;white-space:normal;transform:rotate(var(--r,0deg));
  background:radial-gradient(circle,transparent 2.4px,var(--sf) 2.9px) -5px -5px/10px 10px;filter:drop-shadow(0 1px 1px rgba(20,30,70,.08)) drop-shadow(0 6px 12px rgba(20,30,70,.08))}
#tl-app .stamp:active{transform:rotate(var(--r,0deg)) scale(.96)}
#tl-app .stamp .in{position:relative;overflow:hidden;background:var(--sf);border:1.5px solid color-mix(in srgb,var(--ink) 55%,transparent);border-radius:4px;padding:10px 11px 9px;min-height:104px;display:flex;flex-direction:column}
#tl-app .stamp .fl{font-size:34px;line-height:1;height:38px}
#tl-app .stamp .nm{margin-top:8px;font-size:15px;font-weight:800;letter-spacing:-.01em;line-height:1.15;color:var(--tx);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#tl-app .stamp .yr{margin-top:auto;padding-top:4px;font-size:11.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app .stamp .pm{position:absolute;right:-12px;top:-10px;width:70px;height:70px;border-radius:50%;border:2px solid color-mix(in srgb,var(--ink) 45%,transparent);transform:rotate(-18deg);display:grid;place-items:center;pointer-events:none}
#tl-app .stamp .pm::before{content:"";position:absolute;inset:5px;border-radius:50%;border:1px dashed color-mix(in srgb,var(--ink) 40%,transparent)}
#tl-app .stamp .pm span{font-size:12px;font-weight:900;letter-spacing:.06em;color:color-mix(in srgb,var(--ink) 60%,transparent);margin:6px 8px 0 0}
#tl-app .stamp.smpl .in{border-style:dashed}
#tl-app .snote{display:flex;align-items:center;gap:8px;margin:-2px 2px 12px;font-size:13px;font-weight:600;color:var(--mu)}
#tl-app .snote span{flex:1;min-width:0}
#tl-app .snote button{height:32px;min-height:32px;padding:0 12px;border-radius:16px;background:var(--ac-soft);color:var(--ac);font-size:13px;font-weight:750}
#tl-app .stamp.pop{animation:tl-stamp .55s cubic-bezier(.2,1.4,.4,1) both}
/* wish rows + lists */
#tl-app .card{background:var(--sf);border:var(--border);border-radius:22px;box-shadow:var(--shadow);padding:4px 0}
#tl-app .wr{display:flex;align-items:center;gap:10px;padding:8px 10px 8px 14px}
#tl-app .wr + .wr{border-top:1px solid var(--hair)}
#tl-app .wr .open{flex:1;min-width:0;display:flex;align-items:center;gap:12px;text-align:left;white-space:normal;min-height:48px}
#tl-app .fl2{font-size:28px;line-height:1;width:36px;text-align:center;flex:none}
#tl-app .wr .body{flex:1;min-width:0}
#tl-app .wr .nm{font-size:15.5px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app .wr .sb{font-size:12.5px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app .wr .go{height:36px;min-height:36px;padding:0 12px;border-radius:18px;background:var(--ac-soft);color:var(--ac);font-size:13px;font-weight:800;display:inline-flex;align-items:center;gap:4px;flex:none}
#tl-app .wr .go .ic{width:16px;height:16px}
#tl-app .empty{padding:24px 20px;text-align:center;background:var(--sf);border:var(--border);border-radius:22px;box-shadow:var(--shadow)}
#tl-app .empty b{display:block;font-size:17px;font-weight:800}
#tl-app .empty p{margin:6px 0 16px;color:var(--mu);font-size:14px;line-height:1.4}
#tl-app .empty .row{display:flex;gap:10px;justify-content:center;flex-wrap:wrap}
#tl-app .pbtn{height:46px;min-height:46px;padding:0 20px;border-radius:23px;background:var(--ac);color:var(--ac-ink);font-weight:750;font-size:15px;display:inline-flex;align-items:center;justify-content:center;gap:7px}
#tl-app .pbtn .ic,#tl-app .gbtn .ic{width:18px;height:18px}
#tl-app .gbtn{height:46px;min-height:46px;padding:0 18px;border-radius:23px;background:var(--sf2);font-weight:750;font-size:15px;display:inline-flex;align-items:center;justify-content:center;gap:7px}
#tl-app .credit{margin:22px 0 4px;text-align:center;font-size:11.5px;color:var(--mu);line-height:1.5}
#tl-app .credit span{white-space:nowrap}
#tl-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:tl-sh 1.2s linear infinite;border-radius:14px}
#tl-app .err{padding:24px 20px;text-align:center;background:var(--sf);border:var(--border);border-radius:22px;box-shadow:var(--shadow);margin-top:14px}
#tl-app .err>.ic{width:34px;height:34px;color:var(--ac);margin-bottom:6px}
#tl-app .err b{display:block;font-size:17px}
#tl-app .err p{color:var(--mu);margin:6px 0 16px;font-size:14px;line-height:1.4}
#tl-app .stag>*{animation:tl-in .45s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i,0) * 35ms)}
@keyframes tl-sh{to{background-position:-200% 0}}
@keyframes tl-in{from{opacity:0;transform:translateY(10px)}}
@keyframes tl-stamp{0%{transform:rotate(var(--r,0deg)) scale(1.6);opacity:0}60%{opacity:1}100%{transform:rotate(var(--r,0deg)) scale(1)}}
@keyframes tl-sq{0%{transform:scale(0)}100%{transform:scale(1)}}
/* sheet */
#tl-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #tl-app .layer{max-width:none!important;max-height:none!important;overflow:hidden}
#tl-app .layer.show{display:block}
#tl-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#tl-app .layer.open .scrim{opacity:1}
#root #tl-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:92%!important;overflow:hidden!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -4px 24px rgba(0,0,0,.14);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(16px,env(safe-area-inset-bottom))}
#tl-app .panel.tall{height:92%}
#root #tl-app .layer.open .panel{transform:translateY(0)}
#root #tl-app .panel.drag{transition:none}
#tl-app .grab{flex:none;height:26px;display:grid;place-items:center;touch-action:none;cursor:grab}
#tl-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#tl-app .shead{padding:0 18px 10px;flex:none}
#tl-app .sbody{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 18px 8px}
#tl-app .stitle{display:flex;align-items:center;gap:8px;margin-bottom:12px}
#tl-app .stitle h3{flex:1;margin:0;font-size:21px;font-weight:800;letter-spacing:-.015em;white-space:nowrap}
#tl-app .stitle .x,#tl-app .stitle .bk{width:40px;height:40px;min-height:40px;border-radius:20px;background:var(--sf2);display:grid;place-items:center;color:var(--mu);flex:none}
#tl-app .stitle .bk{width:auto;padding:0 12px 0 6px;display:inline-flex;align-items:center;gap:2px;font-size:14px;font-weight:750;color:var(--tx)}
#tl-app .sfield{display:flex;align-items:center;gap:8px;height:50px;padding:0 6px 0 14px;border-radius:16px;background:var(--bg);border:1.5px solid var(--hair)}
#tl-app .sfield:focus-within{border-color:var(--ac)}
#tl-app .sfield .ic{color:var(--mu)}
#tl-app .sfield input{flex:1;min-width:0;height:46px;min-height:46px;border:0;background:none;color:var(--tx);font:inherit;font-size:17px!important;outline:0;user-select:text;-webkit-user-select:text}
#tl-app .sfield input::-webkit-search-cancel-button{display:none}
#tl-app .sfield button{width:38px;height:38px;min-height:38px;border-radius:19px;display:grid;place-items:center;color:var(--mu)}
#tl-app .chips{display:flex;gap:6px;overflow-x:auto;margin:10px -18px 0;padding:0 18px 2px;scrollbar-width:none}
#tl-app .chips::-webkit-scrollbar{display:none}
#root #tl-app .chips{max-width:none!important}
#tl-app .chips button{flex:none;height:34px;min-height:34px;padding:0 13px;border-radius:17px;background:var(--sf2);font-size:13.5px;font-weight:700;color:var(--mu)}
#tl-app .chips button.on{background:var(--tx);color:var(--sf)}
#tl-app .crow{display:flex;align-items:center;gap:6px;padding:4px 0;content-visibility:auto;contain-intrinsic-size:auto 56px}
#tl-app .crow + .crow{border-top:1px solid var(--hair)}
#tl-app .crow .open{flex:1;min-width:0;display:flex;align-items:center;gap:12px;text-align:left;white-space:normal;min-height:48px}
#tl-app .crow .body{flex:1;min-width:0}
#tl-app .crow .nm{font-size:15.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app .crow .sb{font-size:12.5px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app .tg{width:44px;height:44px;min-height:44px;border-radius:22px;display:grid;place-items:center;color:var(--mu);background:var(--sf2);flex:none}
#tl-app .tg .ic{width:19px;height:19px}
#tl-app .tg.been.on{background:var(--ac);color:#fff}
#tl-app .tg.want.on{background:var(--want);color:#fff}
#tl-app .tg.want.on .ic{fill:currentColor}
#tl-app .tg.bump{animation:tl-bump .4s}
@keyframes tl-bump{40%{transform:scale(1.22)}}
#tl-app .none{padding:30px 10px;text-align:center;color:var(--mu);font-size:14px}
/* country sheet */
#tl-app .chero{display:flex;align-items:center;gap:14px;margin:2px 0 4px}
#tl-app .chero .x{width:40px;height:40px;min-height:40px;border-radius:20px;background:var(--sf2);display:grid;place-items:center;color:var(--mu);flex:none;align-self:flex-start}
#tl-app .stitle .bk + span + .x{display:none}
#tl-app .chero .fl{font-size:58px;line-height:1;flex:none}
#tl-app .chero .t{flex:1;min-width:0}
#tl-app .chero h3{margin:0;font-size:24px;font-weight:800;letter-spacing:-.02em;line-height:1.1}
#tl-app .chero .sb{margin-top:4px;font-size:13.5px;color:var(--mu);font-weight:600;line-height:1.3}
#tl-app .facts{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
#tl-app .facts div{padding:10px 11px;border-radius:14px;background:var(--sf2);min-width:0}
#tl-app .facts small{display:block;font-size:11px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu);white-space:nowrap}
#tl-app .facts b{display:block;margin-top:2px;font-size:15.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tl-app .facts b small{display:inline;font-size:12px;font-weight:700;letter-spacing:0;text-transform:none;color:var(--mu)}
#tl-app .seg{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;padding:4px;margin-top:16px;border-radius:17px;background:var(--sf2)}
#tl-app .seg button{height:44px;min-height:44px;border-radius:13px;font-size:14px;font-weight:750;color:var(--mu);display:flex;align-items:center;justify-content:center;gap:5px}
#tl-app .seg button .ic{width:17px;height:17px}
#tl-app .seg button.on{background:var(--seg);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#tl-app .seg button.on[data-st=been]{background:var(--ac);color:#fff}
#tl-app .seg button.on[data-st=want]{background:var(--want);color:#fff}
#tl-app .lbl{margin:18px 2px 8px;font-size:12px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu)}
#tl-app .yrow{display:flex;align-items:center;gap:10px}
#tl-app .yrow .st{width:46px;height:46px;min-height:46px;border-radius:23px;background:var(--sf2);display:grid;place-items:center;flex:none}
#tl-app .yrow .yv{flex:1;text-align:center;font-size:26px;font-weight:800;letter-spacing:-.02em}
#tl-app .yrow .yv.no{font-size:17px;color:var(--mu);font-weight:700}
#tl-app .yq{display:flex;gap:6px;margin-top:10px;flex-wrap:wrap}
#tl-app .yq button{height:34px;min-height:34px;padding:0 12px;border-radius:17px;background:var(--sf2);font-size:13px;font-weight:700;color:var(--mu)}
#tl-app .yq button.on{background:var(--tx);color:var(--sf)}
#tl-app .note{width:100%;height:48px;min-height:48px;border-radius:14px;border:1.5px solid var(--hair);background:var(--bg);color:var(--tx);padding:0 14px;font:inherit;font-size:16px!important;outline:0;user-select:text;-webkit-user-select:text}
#tl-app .note:focus{border-color:var(--ac)}
#tl-app .sact{display:flex;gap:10px;margin-top:20px}
#tl-app .sact button{flex:1;height:50px;min-height:50px;border-radius:25px}
/* toast + fx */
#tl-app .toast{position:absolute;left:50%;bottom:max(24px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;border-radius:22px;background:#141b36;color:#eef1ff;font-size:14px;font-weight:650;box-shadow:0 10px 30px rgba(0,0,0,.28);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#tl-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#tl-app .layer.show ~ .toast{bottom:auto;top:max(14px,env(safe-area-inset-top));transform:translate(-50%,-20px)}
#tl-app .layer.show ~ .toast.on{transform:translate(-50%,0)}
#tl-app .toast span{overflow:hidden;text-overflow:ellipsis;padding:6px 0}
#tl-app .toast button{height:34px;min-height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#ff9fb1;font-weight:800}
#tl-app .toast button:empty{display:none}
#root #tl-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;pointer-events:none;z-index:25}
/* compact card */
#tl-app.compact .scroll{padding:10px 12px 10px;overflow:hidden}
#tl-app.compact .eyebrow{display:none}
#tl-app.compact h1{font-size:24px;margin:0}
#tl-app.compact h1 .u{font-size:16px}
#tl-app.compact .sub{font-size:12.5px;margin-top:2px}
#tl-app.compact .hd{padding:0;align-items:center}
#tl-app.compact .addb{width:42px;height:42px;min-height:42px}
#tl-app.compact .mapc{margin-top:10px;padding:30px 6px 26px;border-radius:20px}
#tl-app.compact .mtop{top:6px;left:12px}
#tl-app.compact .rtg{display:none}
#tl-app.compact .mleg{bottom:7px;left:12px;font-size:11.5px}
#tl-app.compact .mleg .hint{display:none}
#tl-app.compact .rest{display:none}
@media (prefers-reduced-motion:reduce){#tl-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="layer" aria-hidden="true"><div class="scrim"></div><div class="panel" role="dialog" aria-modal="true"><div class="grab"><i></i></div><div class="shead"></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button></button></div>`
  root.appendChild(app)
  applyVars()

  const scroller = app.querySelector('.scroll')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const shead = app.querySelector('.shead')
  const sbody = app.querySelector('.sbody')
  const grab = app.querySelector('.grab')
  const toastEl = app.querySelector('.toast')

  const sizeCheck = () => {
    const was = app.classList.contains('compact')
    const now = app.clientHeight > 0 && app.clientHeight < 520
    app.classList.toggle('compact', now)
    if (was !== now) scheduleGrid()
  }

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:110px;height:12px;border-radius:6px"></div><div class="sk" style="width:210px;height:36px;border-radius:10px;margin-top:8px"></div><div class="sk" style="width:170px;height:13px;border-radius:6px;margin-top:9px"></div></div><div class="sk" style="width:50px;height:50px;border-radius:50%"></div></div>
<div class="mapc" style="height:250px"><div class="mapsk"></div><div class="mmsg" style="pointer-events:none">${ic(I.globe)}<span>Unfolding the map…</span></div></div>
<div class="tiles">${'<div class="sk" style="height:92px;border-radius:20px"></div>'.repeat(3)}</div>
<div class="sk" style="height:220px;margin-top:22px;border-radius:22px"></div>`

  // ───────────────────────── one rAF loop (map fx + confetti + tweens) ─────────────────────────
  const fxTasks = new Set()
  let raf = 0
  function loop(now) {
    raf = 0
    for (const t of [...fxTasks]) {
      let keep = false
      try { keep = t.step(now) } catch { keep = false }
      if (!keep) { fxTasks.delete(t); try { t.end?.() } catch {} }
    }
    if (fxTasks.size && !ctx.paused) raf = requestAnimationFrame(loop)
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
        const k = Math.min(1, (now - t0) / 700), e = 1 - Math.pow(1 - k, 3)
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
    const pal = ['#ff6582', '#82cbff', '#ffd166', '#ffffff', '#8a7dff', '#4fd1a5']
    const n = big ? 150 : 36
    const parts = []
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * (big ? 2.4 : 3.2)
      const sp = (big ? 10.5 : 5.5) * (0.4 + Math.random() * 0.8)
      parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.4, w: 4 + Math.random() * 5, h: 6 + Math.random() * 6, c: pal[i % pal.length], life: 0, max: big ? 110 + Math.random() * 60 : 48 + Math.random() * 24, round: i % 3 === 0 })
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
          g.fillStyle = p.c
          if (p.round) { g.beginPath(); g.arc(p.x, p.y, p.w / 2, 0, 6.283); g.fill() }
          else { g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 1.3))); g.restore() }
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
    toastT = setTimeout(() => toastEl.classList.remove('on'), act ? 5000 : 2800)
  }
  toastEl.querySelector('button').addEventListener('click', () => { const a = toastAct; toastAct = null; toastEl.classList.remove('on'); try { a?.() } catch {} })
  cleanups.push(() => clearTimeout(toastT))

  // ───────────────────────── model ─────────────────────────
  const URL_COUNTRIES = 'https://cdn.jsdelivr.net/npm/world-countries@5.1.0/countries.json'
  const URL_MAP = 'https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-110m.json'
  const URL_POP = 'https://api.worldbank.org/v2/country/all/indicator/SP.POP.TOTL?format=json&mrnev=1&per_page=400'
  const trips = new Map()      // cca3 -> trip
  let countries = []           // sorted by name
  const byC = new Map()        // cca3 -> country
  const byN = new Map()        // ccn3 -> cca3
  let landTotal = 1
  const pop = { state: 'idle', by: new Map(), world: 0 }
  let mapState = 'loading'     // loading | ok | err
  let mapErr = ''
  let loaded = false
  let tab = ctx.state?.tab === 'want' ? 'want' : 'been'
  let showRoute = ctx.state?.route !== false
  let prevCount = null
  let popStamp = null, popSq = null

  const SAMPLE = [
    ['FRA', 'been', 2015, 'Croissants on the Canal Saint-Martin'], ['ITA', 'been', 2017, ''], ['ESP', 'been', 2016, ''], ['PRT', 'been', 2022, 'Surfed in Ericeira'],
    ['GBR', 'been', 2014, ''], ['USA', 'been', 2018, 'Road trip down Highway 1'], ['MEX', 'been', 2019, ''], ['MAR', 'been', 2021, ''],
    ['JPN', 'been', 2023, 'Cherry blossoms in Kyoto'], ['THA', 'been', 2023, ''], ['PER', 'been', 2024, 'Sunrise over Machu Picchu'], ['ISL', 'been', 2025, ''],
    ['NZL', 'want', null, ''], ['ARG', 'want', null, ''], ['NOR', 'want', null, ''], ['VNM', 'want', null, ''], ['KEN', 'want', null, '']
  ]

  const isUN = (c) => c.un
  function parseCountries(raw) {
    if (!Array.isArray(raw) || raw.length < 100) throw new Error('The country list came back empty.')
    const out = []
    for (const r of raw) {
      if (!r || !r.cca3 || !r.name) continue
      const c = {
        cca3: r.cca3, ccn3: r.ccn3 || '', name: r.name.common || r.cca3, official: r.name.official || '',
        flag: r.flag || '', region: r.region || '', sub: r.subregion || r.region || '',
        cont: contOf(r.region, r.subregion), area: Number(r.area) || 0,
        lat: Array.isArray(r.latlng) ? Number(r.latlng[0]) || 0 : 0, lng: Array.isArray(r.latlng) ? Number(r.latlng[1]) || 0 : 0,
        capital: Array.isArray(r.capital) ? r.capital[0] || '' : '', un: !!r.unMember || r.cca3 === 'VAT' || r.cca3 === 'PSE',
        key: ''
      }
      c.key = norm(c.name + ' ' + c.official + ' ' + c.cca3 + ' ' + (r.altSpellings || []).join(' ') + ' ' + c.capital)
      out.push(c)
    }
    out.sort((a, b) => a.name.localeCompare(b.name, LOC))
    countries = out
    byC.clear(); byN.clear()
    for (const c of out) { byC.set(c.cca3, c); if (c.ccn3) byN.set(c.ccn3, c.cca3) }
    landTotal = out.reduce((s, c) => s + (c.cont === 'AN' ? 0 : c.area), 0) || 1
  }

  async function getJSON(url, cacheSeconds, timeoutMs = 20000) {
    if (!ctx.data?.http) throw new Error('Network access isn’t available here.')
    const r = await ctx.data.http({ url, cacheSeconds, timeoutMs })
    if (!r || r.status < 200 || r.status >= 300) throw new Error(`The data server answered ${r?.status ?? 'nothing'}. Please try again.`)
    let d = r.data
    if (d == null && r.text) { try { d = JSON.parse(r.text) } catch {} }
    if (d == null) throw new Error('The data came back unreadable.')
    return d
  }

  async function save(t) {
    t.touched = Date.now()
    try { await ctx.store.put('trip:' + t.cca3, t) } catch { toast('Couldn’t save — check your connection') }
  }
  async function drop(cca3) {
    try { await ctx.store.delete('trip:' + cca3) } catch { toast('Couldn’t delete — check your connection') }
  }

  const beenList = () => [...trips.values()].filter((t) => t.status === 'been' && byC.has(t.cca3))
  const wantList = () => [...trips.values()].filter((t) => t.status === 'want' && byC.has(t.cca3))
  const hasSamples = () => [...trips.values()].some((t) => t.sample)
  const status = (cca3) => trips.get(cca3)?.status || ''

  function stats() {
    const been = beenList()
    const cs = been.map((t) => byC.get(t.cca3))
    const un = cs.filter(isUN).length
    const conts = new Set(cs.map((c) => c.cont).filter((k) => k !== 'AN'))
    const area = cs.reduce((s, c) => s + (c.cont === 'AN' ? 0 : c.area), 0)
    let people = 0
    if (pop.state === 'ok') for (const c of cs) people += pop.by.get(c.cca3) || 0
    const years = been.map((t) => t.year).filter(Boolean)
    return { n: been.length, un, conts: conts.size, area, landPct: (area / landTotal) * 100, people, first: years.length ? Math.min(...years) : null, want: wantList().length }
  }

  // ───────────────────────── loading ─────────────────────────
  async function load() {
    loaded = false
    let rows = []
    const pc = countries.length ? Promise.resolve(null) : getJSON(URL_COUNTRIES, 604800)
    const pm = topo ? Promise.resolve(null) : getJSON(URL_MAP, 604800)
    pm.catch(() => {})
    try {
      const [raw, list] = await Promise.all([pc, ctx.store.list()])
      if (raw) parseCountries(raw)
      rows = Array.isArray(list) ? list : []
    } catch (e) { showError(e); return }
    trips.clear()
    let seeded = false
    for (const r of rows) {
      if (r?.key === 'meta') { seeded = !!r.value?.seeded; continue }
      const v = r?.value
      if (typeof r?.key === 'string' && r.key.startsWith('trip:') && v && (v.status === 'been' || v.status === 'want')) trips.set(v.cca3 || r.key.slice(5), { ...v, cca3: v.cca3 || r.key.slice(5) })
    }
    if (!seeded && trips.size === 0) {
      seedSamples()
      ctx.store.put('meta', { seeded: true }).catch(() => {})
    } else if (!seeded) ctx.store.put('meta', { seeded: true }).catch(() => {})
    loaded = true
    buildShell()
    paint(true)
    if (!topo) {
      mapState = 'loading'; paintMapMsg()
      pm.then((t) => { if (t) { setTopo(t); mapState = 'ok'; paintMapMsg(); scheduleGrid(true) } })
        .catch((e) => { mapState = 'err'; mapErr = e?.message || 'Network error.'; paintMapMsg() })
    } else { mapState = 'ok'; paintMapMsg(); scheduleGrid(true) }
    loadPop()
  }
  function seedSamples() {
    const now = Date.now()
    SAMPLE.forEach(([cca3, st, year, note], i) => {
      if (!byC.has(cca3) || trips.has(cca3)) return
      const t = { cca3, status: st, year, note, added: now - (SAMPLE.length - i) * 1000, touched: now, sample: true }
      trips.set(cca3, t)
      ctx.store.put('trip:' + cca3, t).catch(() => {})
    })
  }
  async function loadPop() {
    if (pop.state === 'ok' || pop.state === 'loading') return
    pop.state = 'loading'
    if (loaded) paintTiles()
    try {
      const d = await getJSON(URL_POP, 604800, 15000)
      const rows = Array.isArray(d) && Array.isArray(d[1]) ? d[1] : null
      if (!rows) throw new Error('bad')
      pop.by.clear()
      for (const r of rows) {
        const v = Number(r?.value)
        if (!v) continue
        const code = r.countryiso3code === 'XKX' ? 'UNK' : r.countryiso3code
        if (code === 'WLD') pop.world = v
        else if (byC.has(code)) pop.by.set(code, v)
      }
      pop.state = pop.by.size > 50 ? 'ok' : 'err'
    } catch { pop.state = 'err' }
    if (loaded) paintTiles()
  }
  function showError(e) {
    const msg = e?.message || String(e || 'Something went wrong.')
    scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${ic(I.plane)}Travel Log</div><h1>Where to?</h1></div></div>
<div class="err">${ic(I.globe)}<b>Couldn’t load the world</b><p>${esc(msg)}</p><button class="pbtn" data-act="retry">${ic(I.retry)}Retry</button></div>`
  }

  // ───────────────────────── map geometry ─────────────────────────
  // Natural Earth I projection, cropped to the inhabited latitudes.
  const ne = (lng, lat) => {
    const l = lng * Math.PI / 180, p = lat * Math.PI / 180, p2 = p * p, p4 = p2 * p2
    return [l * (0.8707 - 0.131979 * p2 + p4 * (-0.013791 + p4 * (0.003971 * p2 - 0.001529 * p4))),
      p * (1.007226 + p2 * (0.015085 + p4 * (-0.044475 + 0.028874 * p2 - 0.005916 * p4)))]
  }
  const X1 = ne(180, 0)[0], X0 = -X1, Y1 = ne(0, 84)[1], Y0 = ne(0, -57)[1]
  const ASPECT = (Y1 - Y0) / (X1 - X0)
  let topo = null
  let shapes = []              // { cca3, parts: [{ ring: Float64Array, bb }], bb }
  const NAME_FIX = { 'N. Cyprus': 'CYP', 'Somaliland': 'SOM', 'Kosovo': 'UNK' }
  function setTopo(t) {
    const obj = t?.objects?.countries
    if (!obj || !Array.isArray(t.arcs)) throw new Error('Map data unreadable.')
    topo = t
    const [sx, sy] = t.transform?.scale || [1, 1], [tx, ty] = t.transform?.translate || [0, 0]
    const arcs = t.arcs.map((a) => { let x = 0, y = 0; return a.map(([dx, dy]) => { x += dx; y += dy; return ne(x * sx + tx, y * sy + ty) }) })
    const ringOf = (idx) => {
      const pts = []
      idx.forEach((i, n) => {
        const a = i >= 0 ? arcs[i] : arcs[~i].slice().reverse()
        for (let k = n ? 1 : 0; k < a.length; k++) pts.push(a[k])
      })
      const f = new Float64Array(pts.length * 2)
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      pts.forEach(([x, y], k) => { f[k * 2] = x; f[k * 2 + 1] = y; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y })
      return { ring: f, bb: [x0, y0, x1, y1] }
    }
    shapes = []
    for (const g of obj.geometries || []) {
      if (g.id === '010') continue // Antarctica: off the cropped map
      const cca3 = byN.get(String(g.id)) || NAME_FIX[g.properties?.name]
      if (!cca3) continue
      const polys = g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : []
      const parts = []
      for (const poly of polys) for (const r of poly) parts.push(ringOf(r))
      if (!parts.length) continue
      const bb = [Math.min(...parts.map((p) => p.bb[0])), Math.min(...parts.map((p) => p.bb[1])), Math.max(...parts.map((p) => p.bb[2])), Math.max(...parts.map((p) => p.bb[3]))]
      shapes.push({ cca3, parts, bb })
    }
  }
  function inside(shape, x, y) {
    let c = false
    for (const p of shape.parts) {
      const b = p.bb
      if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue
      const r = p.ring, n = r.length / 2
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const yi = r[i * 2 + 1], yj = r[j * 2 + 1]
        if ((yi > y) !== (yj > y) && x < (r[j * 2] - r[i * 2]) * (y - yi) / (yj - yi) + r[i * 2]) c = !c
      }
    }
    return c
  }

  // dot grid in CSS px for the current canvas width
  let grid = null // { W, H, s, rad, cx: Float32Array, cy, owner: Int16Array, sea: [], codes: [], idxOf: Map, cells: Map(cca3 -> [i]), markers: Map(cca3 -> [x,y]) }
  let canvas = null, g2 = null, mapW = null
  let gridT = 0
  function scheduleGrid(now = false) {
    clearTimeout(gridT)
    if (now) { buildGrid(); return }
    gridT = setTimeout(buildGrid, 80)
  }
  cleanups.push(() => clearTimeout(gridT))
  function buildGrid() {
    if (!canvas || !mapW) return
    const W = Math.round(mapW.clientWidth)
    if (!W) return
    const H = Math.round(W * ASPECT)
    canvas.style.height = H + 'px'
    if (!shapes.length) { grid = { W, H, empty: true }; drawMap(); return }
    if (grid && grid.W === W && !grid.empty) { drawMap(); return }
    const cols = Math.round(clamp(W / 4.4, 60, 120))
    const s = W / cols, rowH = s * 0.88
    const rows = Math.floor(H / rowH)
    const cx = [], cy = [], owner = [], codes = [], idxOf = new Map(), cells = new Map()
    shapes.forEach((sh) => { if (!idxOf.has(sh.cca3)) { idxOf.set(sh.cca3, codes.length); codes.push(sh.cca3) } })
    for (let r = 0; r < rows; r++) {
      const off = r % 2 ? s / 2 : 0
      const py = (r + 0.5) * rowH
      const Y = Y1 - (py / H) * (Y1 - Y0)
      for (let c = 0; c < cols; c++) {
        const px = (c + 0.5) * s + off
        if (px > W - s * 0.3) continue
        const X = X0 + (px / W) * (X1 - X0)
        let who = -1
        for (const sh of shapes) {
          const b = sh.bb
          if (X < b[0] || X > b[2] || Y < b[1] || Y > b[3]) continue
          if (inside(sh, X, Y)) { who = idxOf.get(sh.cca3); break }
        }
        cx.push(px); cy.push(py); owner.push(who)
        if (who >= 0) { const k = codes[who]; if (!cells.has(k)) cells.set(k, []); cells.get(k).push(cx.length - 1) }
      }
    }
    const toPx = (lng, lat) => { const [X, Y] = ne(lng, lat); return [(X - X0) / (X1 - X0) * W, (Y1 - Y) / (Y1 - Y0) * H] }
    const markers = new Map()
    for (const c of countries) if (!cells.has(c.cca3) && c.cont !== 'AN') markers.set(c.cca3, toPx(c.lng, c.lat))
    const centers = new Map()
    for (const c of countries) centers.set(c.cca3, toPx(c.lng, c.lat))
    grid = { W, H, s, rad: s * 0.34, cx: Float32Array.from(cx), cy: Float32Array.from(cy), owner: Int16Array.from(owner), codes, cells, markers, centers }
    drawMap()
  }

  let selected = null          // cca3 highlighted while its sheet is open
  const pulses = new Map()     // cca3 -> start time
  let routeK = 1               // draw-on progress of the route
  function routeHops() {
    const v = beenList().filter((t) => t.year).sort((a, b) => a.year - b.year || (a.added || 0) - (b.added || 0))
    return v.slice(-14)
  }
  function drawMap(now = 0) {
    if (!canvas || !grid) return
    const { W, H } = grid
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr) }
    const g = g2
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, W, H)
    if (grid.empty) return
    const { cx, cy, owner, codes, rad } = grid
    // sea + unvisited land
    g.fillStyle = P.sea
    g.beginPath()
    for (let i = 0; i < cx.length; i++) if (owner[i] < 0) { g.moveTo(cx[i] + rad * 0.7, cy[i]); g.arc(cx[i], cy[i], rad * 0.7, 0, 6.283) }
    g.fill()
    const stOf = codes.map((k) => (k === selected ? 'sel' : status(k)))
    g.fillStyle = P.land
    g.beginPath()
    for (let i = 0; i < cx.length; i++) { const o = owner[i]; if (o >= 0 && !stOf[o]) { g.moveTo(cx[i] + rad, cy[i]); g.arc(cx[i], cy[i], rad, 0, 6.283) } }
    g.fill()
    const pulseScale = (k) => {
      const t0 = pulses.get(k)
      if (!t0 || !now) return 1
      const e = clamp((now - t0) / 900, 0, 1)
      return 1 + Math.sin(e * Math.PI) * 0.9
    }
    const layerOf = (want, color, halo) => {
      if (halo) {
        g.fillStyle = halo
        g.beginPath()
        for (let i = 0; i < cx.length; i++) { const o = owner[i]; if (o >= 0 && stOf[o] === want) { const r = rad * 2.1 * pulseScale(codes[o]); g.moveTo(cx[i] + r, cy[i]); g.arc(cx[i], cy[i], r, 0, 6.283) } }
        g.fill()
      }
      g.fillStyle = color
      g.beginPath()
      for (let i = 0; i < cx.length; i++) { const o = owner[i]; if (o >= 0 && stOf[o] === want) { const r = rad * 1.12 * pulseScale(codes[o]); g.moveTo(cx[i] + r, cy[i]); g.arc(cx[i], cy[i], r, 0, 6.283) } }
      g.fill()
    }
    layerOf('want', P.wantDot, null)
    layerOf('been', P.been, P.beenHalo)
    layerOf('sel', P.sel, 'rgba(255,255,255,.22)')
    // tiny countries (no dot of their own at this scale) get a ringed marker
    for (const [k, [x, y]] of grid.markers) {
      const st = k === selected ? 'sel' : status(k)
      if (!st) continue
      const col = st === 'sel' ? P.sel : st === 'been' ? P.been : P.wantDot
      const r = Math.max(2.2, rad * 1.3) * pulseScale(k)
      g.strokeStyle = col; g.lineWidth = 1.2; g.globalAlpha = 0.7
      g.beginPath(); g.arc(x, y, r + 2.6, 0, 6.283); g.stroke()
      g.globalAlpha = 1; g.fillStyle = col
      g.beginPath(); g.arc(x, y, r, 0, 6.283); g.fill()
    }
    // route: your trips in chronological order, drawn as soft arcs
    if (showRoute) {
      const hops = routeHops()
      if (hops.length > 1) {
        const segs = hops.length - 1
        const upto = routeK * segs
        g.strokeStyle = P.route; g.lineWidth = 1.1; g.lineCap = 'round'
        g.setLineDash([2.5, 3.5])
        let head = null
        for (let i = 0; i < segs; i++) {
          const f = clamp(upto - i, 0, 1)
          if (f <= 0) break
          const a = grid.centers.get(hops[i].cca3), b = grid.centers.get(hops[i + 1].cca3)
          if (!a || !b) continue
          const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy)
          if (d < 2) continue
          const mx = (a[0] + b[0]) / 2 + (dy / d) * d * 0.22 * (dx > 0 ? 1 : -1), my = (a[1] + b[1]) / 2 - Math.abs(dx / d) * d * 0.22 - 4
          const q = (t) => [(1 - t) * (1 - t) * a[0] + 2 * (1 - t) * t * mx + t * t * b[0], (1 - t) * (1 - t) * a[1] + 2 * (1 - t) * t * my + t * t * b[1]]
          g.beginPath(); g.moveTo(a[0], a[1])
          const steps = 24
          for (let k = 1; k <= Math.ceil(steps * f); k++) { const p = q(Math.min(f, k / steps)); g.lineTo(p[0], p[1]) }
          g.stroke()
          if (f < 1) head = q(f)
        }
        g.setLineDash([])
        if (head) { g.fillStyle = '#ffffff'; g.beginPath(); g.arc(head[0], head[1], 2.4, 0, 6.283); g.fill() }
        // ring on the latest trip
        const last = grid.centers.get(hops[hops.length - 1].cca3)
        if (last && routeK >= 1) { g.strokeStyle = 'rgba(255,255,255,.85)'; g.lineWidth = 1.4; g.beginPath(); g.arc(last[0], last[1], 5, 0, 6.283); g.stroke() }
      }
    }
    // expanding ring on freshly stamped countries
    if (now) for (const [k, t0] of pulses) {
      const e = clamp((now - t0) / 900, 0, 1)
      const c = grid.centers.get(k)
      if (!c || e >= 1) continue
      g.strokeStyle = `rgba(255,255,255,${0.7 * (1 - e)})`; g.lineWidth = 1.6
      g.beginPath(); g.arc(c[0], c[1], 4 + e * 26, 0, 6.283); g.stroke()
    }
  }
  let mapAnim = null
  function animateMap() {
    if (reduced || ctx.paused) { pulses.clear(); routeK = 1; drawMap(); return }
    if (mapAnim) { kick(); return }
    mapAnim = {
      step(now) {
        for (const [k, t0] of pulses) if (!t0) pulses.set(k, now)
        if (routeK < 1) { mapAnim.r0 = mapAnim.r0 || now; routeK = clamp((now - mapAnim.r0) / 1600, 0, 1) }
        for (const [k, t0] of pulses) if (now - t0 > 900) pulses.delete(k)
        drawMap(now)
        return pulses.size > 0 || routeK < 1
      },
      end() { mapAnim = null; pulses.clear(); routeK = 1; drawMap() }
    }
    fxTasks.add(mapAnim)
    kick()
  }
  function pulse(cca3) { pulses.set(cca3, 0); animateMap() }

  function hitTest(x, y) {
    if (!grid || grid.empty) return null
    let best = null, bd = Infinity
    for (const [k, [mx, my]] of grid.markers) {
      if (!status(k)) continue
      const d = Math.hypot(mx - x, my - y)
      if (d < 14 && d < bd) { bd = d; best = k }
    }
    if (best) return best
    const { cx, cy, owner, codes, s } = grid
    for (let i = 0; i < cx.length; i++) {
      if (owner[i] < 0) continue
      const d = Math.hypot(cx[i] - x, cy[i] - y)
      if (d < bd) { bd = d; best = codes[owner[i]] }
    }
    return bd <= s * 2.2 ? best : null
  }

  // ───────────────────────── paint ─────────────────────────
  let hdEl, mapCard, msgEl, restEl, topEl, legEl
  function buildShell() {
    scroller.innerHTML = `<div class="hd"></div>
<div class="mapc"><div class="mtop"></div><div class="mapw"><canvas class="map" aria-label="World map of the countries you have visited"></canvas></div><div class="mleg"></div><div class="mmsg-slot"></div></div>
<div class="rest"></div>`
    hdEl = scroller.querySelector('.hd')
    mapCard = scroller.querySelector('.mapc')
    topEl = scroller.querySelector('.mtop')
    legEl = scroller.querySelector('.mleg')
    msgEl = scroller.querySelector('.mmsg-slot')
    restEl = scroller.querySelector('.rest')
    canvas = scroller.querySelector('canvas.map')
    mapW = scroller.querySelector('.mapw')
    g2 = canvas.getContext('2d')
    canvas.style.height = Math.round((mapW.clientWidth || 340) * ASPECT) + 'px'
    try { const ro = new ResizeObserver(() => scheduleGrid()); ro.observe(mapW); cleanups.push(() => ro.disconnect()) } catch {}
    // tap a country on the map
    let down = null
    mapW.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() } })
    mapW.addEventListener('pointerup', (e) => {
      if (!down) return
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y)
      down = null
      if (moved > 10) return
      const r = canvas.getBoundingClientRect()
      const k = hitTest(e.clientX - r.left, e.clientY - r.top)
      if (k) openCountry(k)
    })
    mapW.addEventListener('pointercancel', () => { down = null })
  }
  function paintMapMsg() {
    if (!msgEl) return
    mapCard?.classList.toggle('nomap', mapState !== 'ok')
    if (mapState === 'loading') msgEl.innerHTML = `<div class="mapsk"></div><div class="mmsg" style="pointer-events:none">${ic(I.globe)}<span>Unfolding the map…</span></div>`
    else if (mapState === 'err') msgEl.innerHTML = `<div class="mmsg"><span>The world map didn’t load.<br><small style="opacity:.7">${esc(mapErr)}</small></span><button data-act="mapretry">${ic(I.retry)}Retry</button></div>`
    else msgEl.innerHTML = ''
  }
  function paintHeader(animate) {
    const s = stats()
    const from = prevCount == null ? (animate ? 0 : s.n) : prevCount
    prevCount = s.n
    const subBits = s.n
      ? [`<b>${pct(s.un / 1.95)}</b> of the world`, `<b>${s.conts}</b> of 6 continents`]
      : ['Your passport is waiting']
    hdEl.innerHTML = `<div class="t"><div class="eyebrow">${ic(I.plane)}Travel Log</div><h1><span class="n">${nf.format(from)}</span><span class="u">${s.n === 1 ? 'country' : 'countries'}</span></h1><div class="sub">${subBits.join(' · ')}</div></div>
<button class="addb" data-act="add" aria-label="Add a country">${ic(I.plus)}</button>`
    tweenNum(hdEl.querySelector('.n'), from, s.n)
    const smp = hasSamples() ? '<span class="smp">Sample</span>' : ''
    topEl.innerHTML = `<div class="mtitle">Your world${smp}</div>${routeHops().length > 1 ? `<button class="rtg${showRoute ? ' on' : ''}" data-act="route" aria-pressed="${showRoute}">${ic(I.route)}Route</button>` : ''}`
    legEl.innerHTML = `<span><i style="background:${P.been};box-shadow:0 0 0 3px ${P.beenHalo}"></i>${nf.format(s.n)} visited</span><span><i style="background:${P.wantDot}"></i>${nf.format(s.want)} want to go</span><span class="hint">Tap a country</span>`
  }
  function tilesHTML() {
    const s = stats()
    const people = pop.state === 'ok'
      ? `<div class="v">${s.people ? nfc.format(s.people) : '0'}</div><div class="d">${pop.world && s.people ? pct((s.people / pop.world) * 100) + ' of humanity' : 'people live there'}</div>`
      : pop.state === 'err'
        ? `<div class="v">—</div><button class="rb" data-act="popretry">${ic(I.retry)}Retry</button>`
        : '<div class="sk" style="height:24px;width:70%;margin-top:6px;border-radius:8px"></div><div class="sk" style="height:12px;width:90%;margin-top:7px;border-radius:6px"></div>'
    const since = s.first
      ? `<div class="v">${s.first}</div><div class="d">${thisYear() - s.first ? plural(thisYear() - s.first, 'year', 'years') + ' of travel' : 'this year'}</div>`
      : `<div class="v">—</div><div class="d">${s.n ? 'Add years to your stamps' : 'Your first trip'}</div>`
    return `<div class="tile"><div class="k">Land seen</div><div class="v">${pct(s.landPct)}</div><div class="d">${nfc.format(s.area)} km² of Earth</div></div>
<div class="tile"><div class="k">People</div>${people}</div>
<div class="tile"><div class="k">Since</div>${since}</div>`
  }
  function paintTiles() { const el = restEl?.querySelector('.tiles'); if (el) el.innerHTML = tilesHTML() }
  function stampHTML(t, i) {
    const c = byC.get(t.cca3)
    const r = ((hash(t.cca3) % 7) - 3) * 0.55
    return `<button class="stamp${popStamp === t.cca3 ? ' pop' : ''}${t.sample ? ' smpl' : ''}" data-open="${t.cca3}" style="--r:${r.toFixed(2)}deg;--ink:var(--ink-${c.cont});--i:${i}">
<div class="in"><div class="fl">${c.flag}</div><div class="nm">${esc(c.name)}</div><div class="yr">${esc(CONT_NAME[c.cont] || c.region)}</div>
<div class="pm"><span>${t.year ? t.year : '★'}</span></div></div></button>`
  }
  function paint(animate) {
    if (!loaded) return
    sizeCheck()
    paintHeader(animate)
    const s = stats()
    const been = beenList(), want = wantList()
    const banner = hasSamples() ? `<div class="banner">${ic(I.spark)}<span>These are sample trips — explore, then make the map yours.</span><button data-act="clear">Clear</button></div>` : ''
    // continent board — UN members + observers, plus any extra territory you have logged
    const board = CONT.map((ct) => {
      const all = countries.filter((c) => c.cont === ct.k && c.un)
      const extra = been.map((t) => byC.get(t.cca3)).filter((c) => c.cont === ct.k && !c.un)
      const b = all.filter((c) => status(c.cca3) === 'been')
      const sq = all.slice().sort((x, y) => (status(y.cca3) === 'been') - (status(x.cca3) === 'been') || (status(y.cca3) === 'want') - (status(x.cca3) === 'want'))
        .map((c) => { const st = status(c.cca3); return `<i class="${st === 'been' ? 'b' : st === 'want' ? 'w' : ''}${popSq === c.cca3 ? ' pop' : ''}"></i>` }).join('')
      const full = all.length && b.length === all.length
      return `<button class="crw" data-cont="${ct.k}"><div class="top"><span class="nm">${ct.name}</span>${full ? '<span class="done">Complete</span>' : ''}<span class="ct"><b>${b.length}</b> / ${all.length}${extra.length ? ` · +${extra.length}` : ''}</span></div><div class="sq">${sq}</div></button>`
    }).join('')
    let list
    if (tab === 'been') {
      const v = been.slice().sort((a, b) => (b.year || 0) - (a.year || 0) || (b.added || 0) - (a.added || 0))
      const ns = v.filter((t) => t.sample).length
      list = v.length ? `${ns ? `<div class="snote"><span>${ns === v.length ? 'All' : nf.format(ns)} dashed stamps are samples</span><button data-act="clear">Clear samples</button></div>` : ''}<div class="stamps${animate ? ' stag' : ''}">${v.map(stampHTML).join('')}</div>`
        : `<div class="empty"><b>No stamps yet</b><p>Tap a country on the map, or add the places you’ve been from the list.</p><div class="row"><button class="pbtn" data-act="add">${ic(I.plus)}Add a country</button>${!trips.size ? `<button class="gbtn" data-act="example">Try an example</button>` : ''}</div></div>`
    } else {
      const v = want.slice().sort((a, b) => (b.added || 0) - (a.added || 0))
      list = v.length ? `<div class="card${animate ? ' stag' : ''}">${v.map((t, i) => { const c = byC.get(t.cca3); return `<div class="wr" style="--i:${i}"><button class="open" data-open="${t.cca3}"><span class="fl2">${c.flag}</span><div class="body"><div class="nm">${esc(c.name)}</div><div class="sb">${t.sample ? 'Sample · ' : ''}${esc(c.sub)}</div></div></button><button class="go" data-been="${t.cca3}">${ic(I.check)}Been</button></div>` }).join('')}</div>`
        : `<div class="empty"><b>Dream a little</b><p>Bookmark the places you want to see next — they glow blue on your map.</p><div class="row"><button class="pbtn" data-act="add">${ic(I.bookmark)}Add to wishlist</button></div></div>`
    }
    restEl.innerHTML = `${banner}<div class="tiles">${tilesHTML()}</div>
<div class="sh"><h2>Continents</h2><span>${s.conts} of 6 visited</span></div><div class="board">${board}</div>
<div class="tabs"><button data-tab="been" class="${tab === 'been' ? 'on' : ''}">Stamps <small>${been.length}</small></button><button data-tab="want" class="${tab === 'want' ? 'on' : ''}">Want to go <small>${want.length}</small></button></div>
${list}
<div class="credit"><span>Countries: mledoze/countries</span> · <span>Map: Natural Earth (world-atlas)</span><br><span>Population: World Bank${pop.state === 'ok' ? '' : ' (when available)'}</span></div>`
    popStamp = null; popSq = null
    if (grid) drawMap()
  }

  // ───────────────────────── actions ─────────────────────────
  const MILESTONES = [5, 10, 15, 25, 50, 75, 100, 150, 195]
  function celebrate(cca3, before) {
    const after = stats()
    const c = byC.get(cca3)
    const m = MILESTONES.find((v) => before.n < v && after.n >= v)
    const contAll = countries.filter((x) => x.cont === c.cont && x.un)
    const contDone = c.un && contAll.length && contAll.every((x) => status(x.cca3) === 'been')
    const firstInCont = c.cont !== 'AN' && beenList().filter((t) => byC.get(t.cca3).cont === c.cont).length === 1
    const ar = app.getBoundingClientRect(), hr = hdEl?.querySelector('h1')?.getBoundingClientRect()
    const x = hr ? hr.left - ar.left + 60 : ar.width / 2, y = hr ? hr.top - ar.top + 20 : 80
    if (contDone) { confetti(ar.width / 2, ar.height * 0.35, true); toast(`You’ve seen all of ${CONT_NAME[c.cont]}!`) }
    else if (m) { confetti(ar.width / 2, ar.height * 0.35, true); toast(m === 195 ? 'Every country on Earth. Legendary.' : `${m} countries! ${m === 10 ? 'Double digits.' : 'Keep going.'}`) }
    else { confetti(x, y, false); toast(firstInCont ? `First stamp in ${CONT_NAME[c.cont]}!` : `${c.flag} ${c.name} stamped`) }
    try { navigator.vibrate?.(12) } catch {}
  }
  function setStatus(cca3, st, opts = {}) {
    const c = byC.get(cca3)
    if (!c) return
    const prev = trips.get(cca3)
    const before = stats()
    if (!st) {
      if (!prev) return
      trips.delete(cca3)
      drop(cca3)
      if (!opts.quiet) toast(`Removed ${c.name}`, 'Undo', () => { trips.set(cca3, prev); save(prev); afterChange() })
    } else {
      const t = prev ? { ...prev, status: st } : { cca3, status: st, year: null, note: '', added: Date.now() }
      if (st === 'been' && prev?.status !== 'been' && !t.year && opts.year !== undefined) t.year = opts.year
      delete t.sample
      trips.set(cca3, t)
      save(t)
      if (st === 'been' && prev?.status !== 'been') { popStamp = cca3; popSq = cca3; pulse(cca3); celebrate(cca3, before) }
      else if (st === 'want' && prev?.status !== 'want') { pulse(cca3); toast(`${c.flag} ${c.name} added to your wishlist`) }
    }
    afterChange()
  }
  function afterChange() {
    paint(false)
    if (sheet?.kind === 'add') renderAddList()
    if (sheet?.kind === 'country') renderCountry(sheet.cca3)
  }
  function clearSamples() {
    const gone = [...trips.values()].filter((t) => t.sample)
    if (!gone.length) return
    gone.forEach((t) => { trips.delete(t.cca3); drop(t.cca3) })
    prevCount = null
    paint(true)
    toast(`Cleared ${plural(gone.length, 'sample', 'samples')}`, 'Undo', () => { gone.forEach((t) => { trips.set(t.cca3, t); ctx.store.put('trip:' + t.cca3, t).catch(() => {}) }); prevCount = null; paint(true); routeK = 0; animateMap() })
  }
  function tryExample() {
    seedSamples()
    prevCount = null
    paint(true)
    routeK = 0
    animateMap()
    const ar = app.getBoundingClientRect()
    confetti(ar.width / 2, ar.height * 0.3, false)
  }

  // ───────────────────────── sheets ─────────────────────────
  let sheet = null, closeT = 0
  function openSheet(kind, tall = false) {
    clearTimeout(closeT)
    const wasOpen = layer.classList.contains('show') && layer.classList.contains('open')
    sheet = { kind }
    panel.classList.toggle('tall', tall)
    panel.style.transform = ''
    layer.classList.add('show')
    layer.setAttribute('aria-hidden', 'false')
    if (wasOpen || reduced || ctx.paused) layer.classList.add('open')
    else { void panel.offsetHeight; layer.classList.add('open') } // reflow, then transition in
    return sheet
  }
  function closeSheet() {
    if (!layer.classList.contains('show')) return
    sheet = null
    if (selected) { selected = null; drawMap() }
    layer.classList.remove('open')
    panel.style.transform = ''
    layer.setAttribute('aria-hidden', 'true')
    try { document.activeElement?.blur?.() } catch {}
    closeT = setTimeout(() => { layer.classList.remove('show'); if (!sheet) { sbody.innerHTML = ''; shead.innerHTML = '' } }, reduced ? 0 : 320)
  }
  cleanups.push(() => clearTimeout(closeT))

  // add / browse sheet
  let addQ = '', addCont = ''
  function openAdd(cont = '') {
    addCont = cont
    const s = openSheet('add', true)
    s.kind = 'add'
    shead.style.display = ''
    shead.innerHTML = `<div class="stitle"><h3>Where have you been?</h3><button class="x" data-close aria-label="Close">${ic(I.x)}</button></div>
<div class="sfield">${ic(I.search)}<input type="search" data-q placeholder="Search 250 countries" enterkeyhint="search" autocomplete="off" autocorrect="off" spellcheck="false" value="${esc(addQ)}"><button data-qclear aria-label="Clear search" style="visibility:${addQ ? 'visible' : 'hidden'}">${ic(I.x)}</button></div>
<div class="chips"><button data-chip="" class="${!addCont ? 'on' : ''}">All</button>${CONT.map((c) => `<button data-chip="${c.k}" class="${addCont === c.k ? 'on' : ''}">${c.short || c.name}</button>`).join('')}<button data-chip="AN" class="${addCont === 'AN' ? 'on' : ''}">Antarctica</button></div>`
    renderAddList()
    sbody.scrollTop = 0
  }
  function renderAddList(bumpId = '', bumpKind = '') {
    const q = norm(addQ.trim())
    let v = countries
    if (addCont) v = v.filter((c) => c.cont === addCont)
    if (q) v = v.filter((c) => c.key.includes(q)).sort((a, b) => (norm(b.name).startsWith(q)) - (norm(a.name).startsWith(q)))
    const keep = sbody.scrollTop
    sbody.innerHTML = v.length ? v.map((c) => {
      const st = status(c.cca3)
      return `<div class="crow"><button class="open" data-open="${c.cca3}"><span class="fl2">${c.flag}</span><div class="body"><div class="nm">${esc(c.name)}</div><div class="sb">${esc(c.sub)}${c.un ? '' : ' · territory'}</div></div></button>
<button class="tg want${st === 'want' ? ' on' : ''}${bumpId === c.cca3 && bumpKind === 'want' ? ' bump' : ''}" data-want="${c.cca3}" aria-label="Want to go to ${esc(c.name)}" aria-pressed="${st === 'want'}">${ic(I.bookmark)}</button>
<button class="tg been${st === 'been' ? ' on' : ''}${bumpId === c.cca3 && bumpKind === 'been' ? ' bump' : ''}" data-been="${c.cca3}" aria-label="I’ve been to ${esc(c.name)}" aria-pressed="${st === 'been'}">${ic(I.check)}</button></div>`
    }).join('') : `<div class="none">No country matches “${esc(addQ)}”.</div>`
    sbody.scrollTop = keep
  }

  // country sheet
  function openCountry(cca3, from = '') {
    if (!byC.has(cca3)) return
    const s = openSheet('country', false)
    s.kind = 'country'; s.cca3 = cca3; s.from = from
    selected = cca3
    drawMap()
    renderCountry(cca3)
    sbody.scrollTop = 0
  }
  function renderCountry(cca3) {
    const c = byC.get(cca3), t = trips.get(cca3), st = t?.status || ''
    const from = sheet?.from
    shead.style.display = ''
    shead.innerHTML = `${from === 'add' ? `<div class="stitle"><button class="bk" data-back>${ic(I.back)}All countries</button><span style="flex:1"></span></div>` : ''}<div class="chero"><div class="fl">${c.flag}</div><div class="t"><h3>${esc(c.name)}</h3><div class="sb">${esc([c.sub, c.capital].filter(Boolean).join(' · '))}</div></div><button class="x" data-close aria-label="Close">${ic(I.x)}</button></div>`
    const people = pop.by.get(cca3)
    const yr = t?.year || null
    const yrs = [thisYear(), thisYear() - 1, thisYear() - 2, thisYear() - 5, thisYear() - 10]
    sbody.innerHTML = `<div class="facts"><div><small>Area</small><b>${c.area ? nfc.format(c.area) + '<small> km²</small>' : '—'}</b></div><div><small>People</small><b>${people ? nfc.format(people) : pop.state === 'loading' ? '…' : '—'}</b></div><div><small>Status</small><b>${c.un ? 'UN state' : 'Territory'}</b></div></div>
<div class="seg"><button data-st="been" class="${st === 'been' ? 'on' : ''}">${ic(I.check)}Been there</button><button data-st="want" class="${st === 'want' ? 'on' : ''}">${ic(I.bookmark)}Want to go</button><button data-st="" class="${!st ? 'on' : ''}">Not yet</button></div>
${st === 'been' ? `<div class="lbl">First visit</div>
<div class="yrow"><button class="st" data-ystep="-1" aria-label="Earlier year">${ic(I.minus)}</button><div class="yv${yr ? '' : ' no'}">${yr || 'Any year'}</div><button class="st" data-ystep="1" aria-label="Later year">${ic(I.plus)}</button></div>
<div class="yq">${yrs.map((y) => `<button data-yset="${y}" class="${yr === y ? 'on' : ''}">${y}</button>`).join('')}<button data-yset="0" class="${!yr ? 'on' : ''}">Not sure</button></div>
<div class="lbl">A memory</div><input class="note" data-note maxlength="120" placeholder="The best thing you ate, saw or did" value="${esc(t?.note || '')}" enterkeyhint="done">` : ''}
${st === 'want' ? '<p style="margin:16px 2px 0;color:var(--mu);font-size:14px;line-height:1.4">It glows blue on your map. Mark it “Been there” when you make it.</p>' : ''}
<div class="sact"><button class="pbtn" data-close>Done</button></div>`
  }
  function commitNote() {
    const inp = sbody.querySelector('[data-note]')
    if (!inp || sheet?.kind !== 'country') return
    const t = trips.get(sheet.cca3)
    if (!t) return
    const v = inp.value.trim().slice(0, 120)
    if (v === (t.note || '')) return
    t.note = v; delete t.sample
    save(t)
  }

  // ───────────────────────── events ─────────────────────────
  app.addEventListener('click', (e) => {
    const el = e.target.closest('button')
    if (!el || !app.contains(el)) return
    const d = el.dataset
    if (d.act === 'retry') { scroller.innerHTML = '<div class="sk" style="height:300px;margin-top:20px;border-radius:24px"></div>'; load(); return }
    if (!loaded) return
    if (d.act === 'add') { openAdd(); return }
    if (d.act === 'mapretry') {
      mapState = 'loading'; paintMapMsg()
      getJSON(URL_MAP, 604800).then((t) => { setTopo(t); mapState = 'ok'; paintMapMsg(); grid = null; scheduleGrid(true) })
        .catch((er) => { mapState = 'err'; mapErr = er?.message || 'Network error.'; paintMapMsg() })
      return
    }
    if (d.act === 'popretry') { pop.state = 'idle'; loadPop(); return }
    if (d.act === 'route') { showRoute = !showRoute; try { ctx.setState({ route: showRoute }) } catch {} ; paintHeader(false); if (showRoute) { routeK = 0; animateMap() } else drawMap(); return }
    if (d.act === 'clear') { clearSamples(); return }
    if (d.act === 'example') { tryExample(); return }
    if (d.tab) { tab = d.tab; try { ctx.setState({ tab }) } catch {} ; paint(true); return }
    if (d.cont) { openAdd(d.cont); return }
    if (d.close !== undefined) { commitNote(); closeSheet(); return }
    if (d.back !== undefined) { commitNote(); selected = null; drawMap(); const keepQ = addQ; addQ = keepQ; openAdd(addCont); return }
    if (d.qclear !== undefined) { addQ = ''; const inp = shead.querySelector('[data-q]'); inp.value = ''; el.style.visibility = 'hidden'; renderAddList(); try { inp.focus() } catch {} ; return }
    if (d.chip !== undefined) { addCont = d.chip; shead.querySelectorAll('[data-chip]').forEach((b) => b.classList.toggle('on', b.dataset.chip === addCont)); sbody.scrollTop = 0; renderAddList(); return }
    if (d.open) { commitNote(); openCountry(d.open, sheet?.kind === 'add' ? 'add' : ''); return }
    if (d.been) {
      const k = d.been, on = status(k) === 'been'
      setStatus(k, on ? '' : 'been')
      if (sheet?.kind === 'add') renderAddList(k, 'been')
      return
    }
    if (d.want) {
      const k = d.want, on = status(k) === 'want'
      setStatus(k, on ? '' : 'want')
      if (sheet?.kind === 'add') renderAddList(k, 'want')
      return
    }
    if (d.st !== undefined && sheet?.kind === 'country') { commitNote(); setStatus(sheet.cca3, d.st); return }
    if ((d.ystep || d.yset !== undefined) && sheet?.kind === 'country') {
      const t = trips.get(sheet.cca3)
      if (!t) return
      commitNote()
      if (d.yset !== undefined) t.year = Number(d.yset) || null
      else t.year = clamp(t.year ? t.year + Number(d.ystep) : thisYear() + (Number(d.ystep) < 0 ? -1 : 0), 1940, thisYear())
      delete t.sample
      save(t)
      renderCountry(sheet.cca3)
      paint(false)
      return
    }
  })
  app.addEventListener('input', (e) => {
    if (e.target.matches('[data-q]')) {
      addQ = e.target.value
      const b = shead.querySelector('[data-qclear]'); if (b) b.style.visibility = addQ ? 'visible' : 'hidden'
      sbody.scrollTop = 0
      renderAddList()
    }
  })
  app.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return
    if (e.target.matches('[data-q]')) { e.preventDefault(); try { e.target.blur() } catch {} }
    if (e.target.matches('[data-note]')) { e.preventDefault(); commitNote(); try { e.target.blur() } catch {} ; toast('Memory saved') }
  })
  app.addEventListener('focusout', (e) => { if (e.target.matches?.('[data-note]')) commitNote() })

  let scrimDown = false
  const scrim = layer.querySelector('.scrim')
  scrim.addEventListener('pointerdown', () => { scrimDown = true })
  scrim.addEventListener('click', () => { if (scrimDown) { commitNote(); closeSheet() } scrimDown = false })
  // swipe down to dismiss — from the grab bar, or from the sheet body when scrolled to top
  let drag = null
  function dragStart(e, fromBody) {
    if (fromBody && (sbody.scrollTop > 0 || e.target.closest('input,.seg,.yrow,.chips'))) return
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
    if (d.dy > 110 || (v > 0.6 && d.dy > 30)) { commitNote(); closeSheet() }
    else panel.style.transform = ''
  }
  grab.addEventListener('pointerdown', (e) => dragStart(e, false))
  sbody.addEventListener('pointerdown', (e) => dragStart(e, true))
  panel.addEventListener('pointermove', dragMove)
  panel.addEventListener('pointerup', dragEnd)
  panel.addEventListener('pointercancel', dragEnd)
  const onKey = (e) => { if (e.key === 'Escape' && layer.classList.contains('show')) { commitNote(); closeSheet() } }
  document.addEventListener('keydown', onKey)
  cleanups.push(() => document.removeEventListener('keydown', onKey))

  // ───────────────────────── lifecycle ─────────────────────────
  ctx.onThemeChange?.(() => { applyVars(); if (loaded) { paint(false) } })
  ctx.onPause?.(() => { cancelAnimationFrame(raf); raf = 0 })
  ctx.onResume?.(() => { kick(); if (loaded) drawMap() })
  try { const ro = new ResizeObserver(sizeCheck); ro.observe(app); cleanups.push(() => ro.disconnect()) } catch {}
  sizeCheck()

  // ───────────────────────── go ─────────────────────────
  await load()
  if (loaded && hasSamples() && !reduced) { routeK = 0; animateMap() }
}
