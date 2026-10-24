// nexow:mobile-ready
// Crypto Heatmap — the top coins as a squarified treemap, each tile sized by market cap
// (or a balanced √cap, or 24h volume) and colored by its 1h / 24h / 7d change. A market
// mood card (cap-weighted move, breadth), biggest movers, starred coins with 7-day trends,
// and a coin sheet with a scrubbable 7-day chart. Live data: CoinGecko's public markets
// endpoint through ctx.data.http (keyless), refreshed every minute while visible.
// Storage: one ctx.store key per starred coin (`star:<coinId>`); display prefs in ctx.state.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('chm')
  root.innerHTML = ''

  // ── Constants & formats ───────────────────────────────────────────────────
  const LOC = 'en-US'
  const TFS = ['1h', '24h', '7d']
  const TF_LIMIT = { '1h': 2, '24h': 8, '7d': 15 } // |change| at which a tile reaches full color
  const TF_LABEL = { '1h': '1 hour', '24h': '24 hours', '7d': '7 days' }
  const SIZES = [['cap', 'Market cap'], ['balanced', 'Balanced'], ['volume', 'Volume']]
  const SIZE_HINT = {
    cap: 'Tile area is proportional to market cap — the honest view, where Bitcoin dominates.',
    balanced: 'Area follows the square root of market cap, so smaller coins stay readable.',
    volume: 'Area follows 24-hour trading volume — where the action is right now.'
  }
  const COUNTS = [25, 50, 100]
  const CURS = ['usd', 'eur', 'gbp', 'jpy']
  const REFRESH_MS = 60000
  const STABLE_SYMS = new Set('usdt usdc dai usds usde usd1 usdg pyusd rlusd usyc usdy buidl usdf usdd fdusd tusd usdp gusd frax lusd susde susds eurc eurt xaut paxg figr_heloc eursafo usdtb usdx usd0 bfusd'.split(' '))
  const STABLE_NAME = /\b(usd\w*|dollar|euro?|treasury|fund|gold|heloc|yield|wrapped|staked|bridged)\b/i
  const reduced = (() => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const MINUS = '−'

  const st = ctx.state || {}
  const prefs = {
    tf: TFS.includes(st.tf) ? st.tf : '24h',
    size: SIZES.some(([k]) => k === st.size) ? st.size : 'balanced',
    count: COUNTS.includes(st.count) ? st.count : 50,
    cur: CURS.includes(st.cur) ? st.cur : 'usd',
    hideStables: st.hideStables !== false
  }
  const savePrefs = () => { try { ctx.setState({ ...prefs }) } catch {} }

  const NF = new Map()
  const nf = (key, opts) => { let f = NF.get(key); if (!f) { f = new Intl.NumberFormat(LOC, opts); NF.set(key, f) } return f }
  const CUR = () => prefs.cur.toUpperCase()
  function fmtPrice(v) {
    if (v == null || !Number.isFinite(v)) return '—'
    const a = Math.abs(v); const c = CUR()
    if (a >= 1000) return nf(c + 'p0', { style: 'currency', currency: c, maximumFractionDigits: 0 }).format(v)
    if (a >= 1) return nf(c + 'p2', { style: 'currency', currency: c, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v)
    if (a >= 0.01) return nf(c + 'p4', { style: 'currency', currency: c, minimumFractionDigits: 4, maximumFractionDigits: 4 }).format(v)
    return nf(c + 'ps', { style: 'currency', currency: c, maximumSignificantDigits: 3 }).format(v)
  }
  // narrow rows: sub-cent prices use the crypto subscript-zero form ($0.0₅35) so they fit
  const SUB = '₀₁₂₃₄₅₆₇₈₉'
  function fmtPriceShort(v) {
    if (v == null || !Number.isFinite(v) || Math.abs(v) >= 1) return fmtPrice(v)
    if (v > 0 && v < 0.001) {
      const zeros = -Math.floor(Math.log10(v)) - 1 // zero digits right after "0."
      const sig = Math.min(99, Math.round(v * Math.pow(10, zeros + 2)))
      const digits = String(sig).padStart(2, '0').replace(/0+$/, '') || '0'
      const sym = nf(CUR() + 'p0', { style: 'currency', currency: CUR(), maximumFractionDigits: 0 }).format(0).replace(/0/g, '').trim()
      return `${sym}0.0${String(zeros).split('').map((d) => SUB[d]).join('')}${digits}`
    }
    return nf(CUR() + 'p3', { style: 'currency', currency: CUR(), maximumSignificantDigits: 3 }).format(v)
  }
  const fmtBig = (v) => (v == null || !Number.isFinite(v) ? '—' : nf(CUR() + 'cmp', { style: 'currency', currency: CUR(), notation: 'compact', maximumFractionDigits: 2 }).format(v))
  const fmtNum = (v) => (v == null || !Number.isFinite(v) ? '—' : nf('ncmp', { notation: 'compact', maximumFractionDigits: 2 }).format(v))
  function fmtPct(v, digits) {
    if (v == null || !Number.isFinite(v)) return '—'
    const a = Math.abs(v); const d = digits ?? (a >= 10 ? 1 : 2)
    const s = a.toFixed(d)
    if (Number(s) === 0) return (0).toFixed(d) + '%'
    return (v > 0 ? '+' : MINUS) + s + '%'
  }
  const TIME_FMT = new Intl.DateTimeFormat(LOC, { weekday: 'short', hour: 'numeric' })
  const CLOCK = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const ago = (t) => {
    const s = Math.max(0, Math.round((Date.now() - t) / 1000))
    if (s < 45) return 'just now'
    const m = Math.round(s / 60)
    if (m < 60) return m + ' min ago'
    const h = Math.round(m / 60)
    return h + ' hr ago'
  }
  const small = (u) => (typeof u === 'string' ? u.replace('/large/', '/small/') : '')
  const img = (u, cls) => (u ? `<img class="${cls}" alt="" loading="lazy" decoding="async" src="${esc(ctx.image(u))}">` : `<span class="${cls}"></span>`)

  const svg = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    refresh: '<path d="M20 11a8 8 0 0 0-14.3-4.9L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16M20 20v-4h-4"/>',
    sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
    alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.5v.01"/>'
  }

  // ── Theme ─────────────────────────────────────────────────────────────────
  const normCx = document.createElement('canvas').getContext('2d')
  function toRgb(c, fb) {
    try { normCx.fillStyle = '#000'; normCx.fillStyle = c || fb } catch { return toRgb(fb, '#000') }
    const h = String(normCx.fillStyle)
    if (h[0] === '#') return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]
    const m = h.match(/\d+(\.\d+)?/g)
    return m ? m.slice(0, 3).map(Number) : [0, 0, 0]
  }
  const mixRgb = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t))
  const css = (c) => `rgb(${c[0]},${c[1]},${c[2]})`
  let P = {}
  function computePalette() {
    const th = ctx.theme || {}; const c = th.colors || {}
    const dark = !!th.dark
    const bg = toRgb(c.background, dark ? '#0a0a0a' : '#ffffff')
    const fg = toRgb(c.text, dark ? '#e5e5e5' : '#171717')
    const up = toRgb(c.up, dark ? '#22c55e' : '#16a34a')
    const down = toRgb(c.down, dark ? '#ef4444' : '#dc2626')
    const acc = dark ? [151, 125, 255] : [108, 76, 245]
    const neutral = dark ? mixRgb(bg, [72, 75, 92], 0.8) : [96, 100, 118]
    P = {
      dark, bg, fg, acc, neutral,
      up: dark ? mixRgb(up, [0, 0, 0], 0.22) : mixRgb(up, [0, 60, 30], 0.08),
      down: dark ? mixRgb(down, [0, 0, 0], 0.2) : down,
      upText: up, downText: down
    }
    const app = appEl
    if (!app) return
    const s = app.style
    s.setProperty('--bg', css(bg))
    s.setProperty('--fg', css(fg))
    s.setProperty('--muted', css(mixRgb(fg, bg, 0.45)))
    s.setProperty('--faint', css(mixRgb(fg, bg, 0.7)))
    s.setProperty('--card', css(dark ? mixRgb(bg, [36, 32, 54], 0.6) : mixRgb(bg, [240, 238, 248], 0.9)))
    s.setProperty('--card2', css(dark ? mixRgb(bg, [52, 48, 74], 0.62) : mixRgb(bg, [228, 225, 240], 0.9)))
    s.setProperty('--hair', dark ? 'rgba(255,255,255,.08)' : 'rgba(20,16,40,.06)')
    s.setProperty('--acc', css(acc))
    s.setProperty('--acc-soft', `rgba(${acc.join(',')},${dark ? 0.2 : 0.12})`)
    s.setProperty('--up', css(up))
    s.setProperty('--down', css(down))
    s.setProperty('--tile-n', css(neutral))
    s.setProperty('--sheet', css(dark ? mixRgb(bg, [30, 27, 44], 0.75) : bg))
    app.classList.toggle('dark', dark)
  }
  function tileColor(ch) {
    if (ch == null || !Number.isFinite(ch)) return css(P.neutral)
    let t = Math.min(1, Math.abs(ch) / TF_LIMIT[prefs.tf])
    t = Math.pow(t, 0.8)
    if (Math.abs(ch) >= 0.05) t = 0.3 + 0.7 * t
    return css(mixRgb(P.neutral, ch >= 0 ? P.up : P.down, t))
  }
  const textTone = (v) => (v == null || !Number.isFinite(v) || Math.abs(v) < 0.005 ? 'var(--muted)' : v > 0 ? 'var(--up)' : 'var(--down)')

  // ── Styles (scoped; shielded against the injected mobile CSS) ──────────────
  const style = document.createElement('style')
  style.textContent = `
#root.chm{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:auto}
#root #ch-app{position:relative;height:100%!important;min-height:0!important;width:100%;max-width:none!important;overflow:hidden!important;display:flex;flex-direction:column;
  background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;line-height:1.25}
#ch-app *{box-sizing:border-box}
#ch-app [hidden]{display:none!important}
#ch-app h1,#ch-app h2,#ch-app p,#ch-app button{overflow-wrap:normal!important;margin:0}
#ch-app button{font-family:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;min-width:0;-webkit-tap-highlight-color:transparent}
#ch-app .scroll{position:relative;flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#ch-app .top{display:flex;align-items:center;gap:10px;margin-bottom:12px}
#ch-app .ttl{flex:1;min-width:0;display:flex;align-items:center;gap:10px}
#ch-app .mark{flex:0 0 34px;width:34px;height:34px;border-radius:11px;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1.3fr 1fr;gap:2px;padding:5px;background:var(--acc-soft)}
#ch-app .mark i{border-radius:3px;background:var(--acc)}#ch-app .mark i:nth-child(1){grid-row:span 2}#ch-app .mark i:nth-child(2){opacity:.55}#ch-app .mark i:nth-child(3){opacity:.3}
#ch-app h1{font-size:21px;font-weight:750;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ch-app .sub{font-size:12.5px;color:var(--muted);margin-top:2px;white-space:nowrap;display:flex;align-items:center;gap:7px;padding-left:1px}
#ch-app .sub [data-sub]{min-width:0;overflow:hidden;text-overflow:ellipsis}
#ch-app .live{width:7px;height:7px;border-radius:50%;background:var(--up);flex:0 0 7px;box-shadow:0 0 0 0 var(--up);animation:chm-pulse 2.4s ease-out infinite}
#ch-app .live.off{background:var(--faint);animation:none}
#ch-app.paused .live,#ch-app.paused .ring circle.p{animation-play-state:paused!important}
#ch-app .ib{position:relative;width:44px!important;height:44px;min-height:44px;min-width:44px;border-radius:14px;display:grid;place-items:center;background:var(--card);border:1px solid var(--hair);font-size:14px!important;transition:transform .15s}
#ch-app .ib:active{transform:scale(.92)}
#ch-app .ib svg.ic,#ch-app .ib>svg:not(.ring){position:relative}
#ch-app .ib svg.ring{position:absolute;inset:0;width:44px;height:44px;max-height:none!important;transform:rotate(-90deg)}
#ch-app .ring circle{fill:none;stroke-width:2.2}
#ch-app .ring circle.t{stroke:transparent}
#ch-app .ring circle.p{stroke:var(--acc);stroke-linecap:round;stroke-dasharray:119.4 140;stroke-dashoffset:122;opacity:.75}
#ch-app .ring.run circle.p{animation:chm-ring ${REFRESH_MS}ms linear forwards}
#ch-app .refresh.spin svg.ic{animation:chm-spin .8s linear infinite}
#ch-app .banner{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:16px;background:var(--acc-soft);font-size:13px;margin-bottom:12px}
#ch-app .banner[hidden]{display:none}
#ch-app .banner span{flex:1;min-width:0}
#ch-app .banner button{font-size:13px!important;font-weight:650;color:var(--acc);min-height:32px!important;padding:0 6px;white-space:nowrap}
#ch-app .pulse{display:flex;gap:14px;padding:14px 16px;border-radius:22px;background:var(--card);border:1px solid var(--hair);margin-bottom:12px;min-height:94px}
#ch-app:not(.dark) .pulse,#ch-app:not(.dark) .card{box-shadow:0 1px 2px rgba(30,20,70,.04),0 8px 24px -12px rgba(60,40,140,.18)}
#ch-app .mood{flex:1.15;min-width:0}
#ch-app .lbl{font-size:11px;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);white-space:nowrap}
#ch-app .big{font-size:30px;font-weight:780;letter-spacing:-.03em;margin-top:4px;white-space:nowrap}
#ch-app .word{font-size:13.5px;font-weight:700;margin-top:1px;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ch-app .capl{font-size:12px;font-weight:550;color:var(--muted);margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ch-app .breadth{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:7px;padding-left:14px;border-left:1px solid var(--hair)}
#ch-app .bcount{display:flex;justify-content:space-between;font-size:13px;font-weight:650;white-space:nowrap}
#ch-app .bar{height:8px;border-radius:5px;display:flex;gap:2px;overflow:hidden;background:var(--card2)}
#ch-app .bar i{display:block;height:100%;border-radius:4px;transition:width .6s cubic-bezier(.2,.8,.2,1)}
#ch-app .bmeta{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ch-app .bmeta b{color:var(--fg);font-weight:650}
#ch-app .ctrls{display:flex;align-items:center;gap:10px;margin-bottom:10px}
#ch-app .seg{display:flex;padding:3px;border-radius:14px;background:var(--card);border:1px solid var(--hair);position:relative}
#ch-app .seg button{position:relative;z-index:1;height:36px;min-height:36px!important;padding:0 13px;border-radius:11px;font-size:14px!important;font-weight:650;color:var(--muted);white-space:nowrap;transition:color .2s,background .2s}
#ch-app .seg button[aria-pressed="true"]{background:var(--acc);color:#fff;box-shadow:0 4px 12px -4px rgba(${P.acc || '108,76,245'},.6)}
#ch-app .seg.wide{display:flex}#ch-app .seg.wide button{flex:1;padding:0 6px}
#ch-app .legend{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
#ch-app .lgbar{height:7px;border-radius:4px}
#ch-app .lgl{display:flex;justify-content:space-between;font-size:10.5px;color:var(--muted);font-weight:600}
#ch-app .map{position:relative;width:100%;border-radius:20px;overflow:hidden;background:var(--card2);touch-action:pan-y;user-select:none;-webkit-user-select:none;contain:layout paint}
#ch-app .tile{position:absolute;overflow:hidden;border-radius:5px;color:#fff;cursor:pointer;
  transition:left .45s cubic-bezier(.2,.8,.2,1),top .45s cubic-bezier(.2,.8,.2,1),width .45s cubic-bezier(.2,.8,.2,1),height .45s cubic-bezier(.2,.8,.2,1),background-color .4s ease,opacity .3s}
#root #ch-app .tile{max-width:none!important;min-width:0!important;min-height:0!important}
#ch-app .tile.nt{transition:none}
#ch-app .tile:focus-visible{outline:2px solid var(--fg);outline-offset:-2px}
#ch-app .tile.in{animation:chm-in .5s cubic-bezier(.2,.8,.2,1) both}
#ch-app .tile:active .tl{transform:scale(.94)}
#ch-app .tile::after{content:"";position:absolute;inset:0;border-radius:inherit;background:linear-gradient(160deg,rgba(255,255,255,.14),rgba(255,255,255,0) 45%,rgba(0,0,0,.08));pointer-events:none}
#ch-app .tile.fl-up::before,#ch-app .tile.fl-dn::before{content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;animation:chm-flash 1.1s ease-out both}
#ch-app .tile.fl-up::before{box-shadow:inset 0 0 0 2px rgba(255,255,255,.95);background:rgba(255,255,255,.18)}
#ch-app .tile.fl-dn::before{box-shadow:inset 0 0 0 2px rgba(0,0,0,.35);background:rgba(0,0,0,.14)}
#ch-app .tl{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;padding:2px;text-align:center;transition:transform .15s;text-shadow:0 1px 2px rgba(0,0,0,.18)}
#ch-app .tl .lg{width:var(--lg);height:var(--lg);border-radius:50%;margin-bottom:4px;background:rgba(255,255,255,.9);box-shadow:0 2px 6px rgba(0,0,0,.18);object-fit:cover;max-width:none!important}
#ch-app .tl .sy{font-weight:800;letter-spacing:-.01em;line-height:1.05;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
#ch-app .tl .pc{font-weight:650;opacity:.95;line-height:1.1;white-space:nowrap}
#ch-app .tl .pr{font-weight:550;opacity:.82;line-height:1.15;white-space:nowrap;margin-top:1px}
#ch-app .tile .st{position:absolute;top:4px;right:4px;width:13px;height:13px;color:#fff;opacity:.95;filter:drop-shadow(0 1px 1px rgba(0,0,0,.25))}
#ch-app .tile .st svg{display:block;fill:currentColor}
#ch-app .sk{position:absolute;border-radius:5px;background:var(--card);overflow:hidden}
#ch-app .sk::after,#ch-app .skl::after{content:"";position:absolute;inset:0;background:linear-gradient(100deg,transparent 20%,rgba(255,255,255,${0.5}) 50%,transparent 80%);transform:translateX(-100%);animation:chm-shim 1.4s ease-in-out infinite}
#ch-app.dark .sk::after,#ch-app.dark .skl::after{background:linear-gradient(100deg,transparent 20%,rgba(255,255,255,.06) 50%,transparent 80%)}
#ch-app .skl{position:relative;overflow:hidden;border-radius:8px;background:var(--card2)}
#ch-app .state{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;text-align:center}
#ch-app .state .ico{width:52px;height:52px;border-radius:18px;display:grid;place-items:center;background:var(--acc-soft);color:var(--acc)}
#ch-app .state h2{font-size:17px;font-weight:700}
#ch-app .state p{font-size:14px;color:var(--muted);max-width:280px;line-height:1.4}
#ch-app .pri{height:48px;min-height:48px!important;padding:0 22px;border-radius:16px;background:var(--acc)!important;color:#fff!important;font-size:16px!important;font-weight:700;white-space:nowrap;box-shadow:0 8px 20px -10px rgba(108,76,245,.8);transition:transform .15s}
#ch-app .pri:active{transform:scale(.96)}
#ch-app .sec{margin-top:22px}
#ch-app .sh{display:flex;align-items:baseline;justify-content:space-between;margin:0 2px 10px}
#ch-app h2.t{font-size:18px;font-weight:740;letter-spacing:-.015em}
#ch-app .sh .m{font-size:12.5px;color:var(--muted);font-weight:600}
#ch-app .cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}
#ch-app .card{border-radius:22px;background:var(--card);border:1px solid var(--hair);padding:5px}
#ch-app .colh{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;padding:8px 8px 4px}
#ch-app .colh i{width:8px;height:8px;border-radius:3px}
#ch-app .row{display:flex;align-items:center;gap:7px;min-height:46px;padding:4px 7px;border-radius:14px;cursor:pointer;transition:background .15s,transform .15s}
#ch-app .row:active{transform:scale(.97);background:var(--card2)}
#ch-app .row .rl{width:22px;height:22px;flex:0 0 22px;border-radius:50%;background:var(--card2);object-fit:cover;max-width:none!important}
#ch-app .row .rs{flex:1;min-width:0;font-size:14px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ch-app .row .rs small{display:block;font-size:11.5px;font-weight:550;color:var(--muted);overflow:hidden;text-overflow:ellipsis}
#ch-app .pill{font-size:12.5px;font-weight:700;padding:4px 7px;border-radius:9px;white-space:nowrap}
#ch-app .movers .pill{padding:0;background:none!important;font-size:13px}
#ch-app .movers .row{gap:6px;padding:4px 6px}
#ch-app .movers .row .rs small{text-overflow:clip}
#ch-app .mine .row{padding:6px 10px;min-height:58px}
#ch-app .mine .row .rl{width:32px;height:32px;flex-basis:32px}
#ch-app .mine .spk{width:70px;height:28px;flex:0 0 70px;max-height:none!important}
#ch-app .mine .rv{text-align:right;min-width:84px}
#ch-app .mine .rv b{display:block;font-size:14.5px;font-weight:700;white-space:nowrap}
#ch-app .mine .rv span{font-size:12.5px;font-weight:650;white-space:nowrap}
#ch-app .empty{padding:18px 16px 16px;text-align:center}
#ch-app .empty .stars{display:flex;justify-content:center;gap:6px;margin-bottom:10px;color:var(--acc)}
#ch-app .empty .stars svg{fill:var(--acc-soft)}
#ch-app .empty p{font-size:14px;color:var(--muted);line-height:1.4;margin:0 auto 14px;max-width:290px}
#ch-app .foot{margin-top:22px;font-size:12px;color:var(--faint);text-align:center;line-height:1.5;padding:0 12px}
#ch-app .scrim{position:absolute;inset:0;background:rgba(8,6,20,.42);opacity:0;pointer-events:none;transition:opacity .3s;z-index:20}
#ch-app .scrim.show{opacity:1;pointer-events:auto}
#root #ch-app .sheet{position:absolute;left:0;right:0;bottom:0;z-index:21;max-width:none!important;width:100%;max-height:90%!important;display:flex;flex-direction:column;background:var(--sheet);border-radius:26px 26px 0 0;
  box-shadow:0 -12px 40px -12px rgba(0,0,0,.35);transform:translateY(105%);transition:transform .38s cubic-bezier(.2,.85,.25,1);overflow:hidden!important;visibility:hidden}
#ch-app.dark .sheet{border-top:1px solid var(--hair)}
#root #ch-app .sheet.show{transform:translateY(0);visibility:visible}
#ch-app .sheet.drag{transition:none}
#ch-app .grab{flex:0 0 auto;padding:8px 18px 4px;touch-action:none;cursor:grab}
#ch-app .handle{width:38px;height:5px;border-radius:3px;background:var(--faint);opacity:.6;margin:0 auto 10px}
#ch-app .sbody{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:4px 18px max(22px,env(safe-area-inset-bottom))}
#ch-app .shd{display:flex;align-items:center;gap:12px}
#ch-app .shd .cl{width:44px;height:44px;flex:0 0 44px;border-radius:50%;background:var(--card2);object-fit:cover;max-width:none!important}
#ch-app .shd .nm{flex:1;min-width:0}
#ch-app .shd .nm b{display:block;font-size:19px;font-weight:750;letter-spacing:-.015em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ch-app .shd .nm span{font-size:13px;color:var(--muted);font-weight:600}
#ch-app .ib.on{color:var(--acc);background:var(--acc-soft);border-color:transparent}
#ch-app .ib.on svg{fill:var(--acc)}
#ch-app .ib.pop{animation:chm-pop .45s cubic-bezier(.3,1.6,.5,1)}
#ch-app .px{display:flex;align-items:baseline;gap:10px;margin:16px 0 10px;flex-wrap:wrap}
#ch-app .px b{font-size:32px;font-weight:780;letter-spacing:-.03em;white-space:nowrap}
#ch-app .chips{display:flex;gap:8px}
#ch-app .chip{flex:1;border-radius:14px;padding:8px 10px;background:var(--card);border:1px solid var(--hair)}
#ch-app .chip.cur{border-color:var(--acc);box-shadow:0 0 0 1px var(--acc) inset}
#ch-app .chip small{display:block;font-size:11px;font-weight:650;color:var(--muted);text-transform:uppercase;letter-spacing:.05em}
#ch-app .chip span{font-size:15px;font-weight:720;white-space:nowrap}
#ch-app .chart{position:relative;height:150px;margin:16px 0 6px;touch-action:none;border-radius:16px;background:var(--card);border:1px solid var(--hair);overflow:hidden}
#ch-app .chart svg{position:absolute;inset:10px 0 18px;width:100%;height:calc(100% - 28px);max-height:none!important;overflow:visible}
#ch-app .chart .cap{position:absolute;left:10px;bottom:3px;font-size:10.5px;color:var(--muted);font-weight:600}
#ch-app .chart .cap.r{left:auto;right:10px}
#ch-app .chart .hint{position:absolute;left:10px;top:7px;font-size:11.5px;color:var(--muted);font-weight:600;white-space:nowrap}
#ch-app .chart .vl{position:absolute;top:0;bottom:0;width:1px;background:var(--fg);opacity:.25;display:none;pointer-events:none}
#ch-app .chart .dot{position:absolute;width:11px;height:11px;margin:-5.5px 0 0 -5.5px;border-radius:50%;border:2.5px solid var(--sheet);display:none;pointer-events:none}
#ch-app .chart.scrub .vl,#ch-app .chart.scrub .dot{display:block}
#ch-app .rng{margin:16px 2px 4px}
#ch-app .rng .rb{position:relative;height:6px;border-radius:3px;margin:8px 0 6px;background:linear-gradient(90deg,var(--down),var(--tile-n),var(--up));opacity:.85}
#ch-app .rng .rb i{position:absolute;top:50%;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:var(--sheet);border:3px solid var(--fg)}
#ch-app .rng .rl2{display:flex;justify-content:space-between;font-size:12.5px;color:var(--muted);font-weight:600}
#ch-app .grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:16px}
#ch-app .grid div{border-radius:14px;padding:10px 12px;background:var(--card);border:1px solid var(--hair);min-width:0}
#ch-app .grid small{display:block;font-size:11.5px;color:var(--muted);font-weight:600;margin-bottom:2px}
#ch-app .grid b{font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block}
#ch-app .grid em{font-style:normal;font-size:12px;font-weight:650}
#ch-app .src{margin-top:14px;font-size:12px;color:var(--faint);text-align:center}
#ch-app .opt{margin-top:18px}
#ch-app .opt .lbl{margin:0 2px 8px}
#ch-app .opt p.h{font-size:13px;color:var(--muted);margin:8px 2px 0;line-height:1.4}
#ch-app .sw{display:flex;align-items:center;gap:12px;width:100%;min-height:56px!important;padding:8px 14px;border-radius:16px;background:var(--card);border:1px solid var(--hair);text-align:left;font-size:15px!important}
#ch-app .sw span{flex:1;min-width:0;font-weight:650}
#ch-app .sw span small{display:block;font-size:12.5px;font-weight:500;color:var(--muted);margin-top:2px}
#ch-app .sw i{flex:0 0 46px;width:46px;height:28px;border-radius:14px;background:var(--card2);position:relative;transition:background .2s}
#ch-app .sw i::after{content:"";position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .25s cubic-bezier(.3,1.4,.5,1)}
#ch-app .sw[aria-checked="true"] i{background:var(--acc)}
#ch-app .sw[aria-checked="true"] i::after{transform:translateX(18px)}
#ch-app .toast{position:absolute;left:50%;bottom:max(20px,env(safe-area-inset-bottom));z-index:30;transform:translate(-50%,20px);opacity:0;pointer-events:none;max-width:calc(100% - 32px)!important;padding:11px 16px;border-radius:14px;background:var(--fg);color:var(--bg);font-size:14px;font-weight:600;transition:opacity .25s,transform .25s;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ch-app .toast.show{opacity:1;transform:translate(-50%,0)}
#ch-app.compact .scroll{display:flex;flex-direction:column;overflow:hidden;padding:10px 12px 12px}
#ch-app.compact .top{margin-bottom:8px}
#ch-app.compact .mark{flex-basis:28px;width:28px;height:28px;border-radius:9px;padding:4px}
#ch-app.compact h1{font-size:17px}
#ch-app.compact .ib.opt-b,#ch-app.compact .pulse,#ch-app.compact .ctrls,#ch-app.compact .sec,#ch-app.compact .foot,#ch-app.compact .banner{display:none}
#ch-app.compact .map{flex:1;border-radius:16px}
#ch-app .tfb{display:none;font-size:12px;font-weight:700;color:var(--acc);background:var(--acc-soft);padding:3px 7px;border-radius:8px}
#ch-app.compact .tfb{display:inline}
@keyframes chm-in{from{opacity:0;transform:scale(.86)}to{opacity:1;transform:none}}
@keyframes chm-flash{0%{opacity:1}100%{opacity:0}}
@keyframes chm-shim{to{transform:translateX(100%)}}
@keyframes chm-spin{to{transform:rotate(360deg)}}
@keyframes chm-ring{to{stroke-dashoffset:0}}
@keyframes chm-pop{0%{transform:scale(1)}40%{transform:scale(1.25)}100%{transform:scale(1)}}
@keyframes chm-pulse{0%{box-shadow:0 0 0 0 rgba(34,197,94,.55)}70%,100%{box-shadow:0 0 0 5px rgba(34,197,94,0)}}
@media (prefers-reduced-motion: reduce){#ch-app *,#ch-app *::before,#ch-app *::after{animation-duration:.001ms!important;animation-iteration-count:1!important;transition-duration:.001ms!important}}
`
  root.appendChild(style)

  const appEl = document.createElement('div')
  appEl.id = 'ch-app'
  root.appendChild(appEl)
  computePalette()

  appEl.innerHTML = `
<div class="scroll" data-scroll>
  <header class="top">
    <div class="ttl">
      <div class="mark" aria-hidden="true"><i></i><i></i><i></i></div>
      <div style="min-width:0">
        <h1>Crypto Heatmap</h1>
        <div class="sub"><span class="live off" data-live></span><span data-sub>Connecting to CoinGecko…</span><span class="tfb" data-tfb></span></div>
      </div>
    </div>
    <button class="ib refresh" data-act="refresh" aria-label="Refresh now">
      <svg class="ring run" viewBox="0 0 44 44" aria-hidden="true"><circle class="t" cx="22" cy="22" r="19"/><circle class="p" cx="22" cy="22" r="19"/></svg>
      ${svg(IC.refresh, 19).replace('<svg', '<svg class="ic"')}
    </button>
    <button class="ib opt-b" data-act="opts" aria-label="Display options">${svg(IC.sliders, 20)}</button>
  </header>
  <div class="banner" data-banner hidden></div>
  <section class="pulse" data-pulse aria-live="polite"></section>
  <div class="ctrls">
    <div class="seg" data-seg="tf" role="group" aria-label="Color by change over">${TFS.map((t) => `<button data-tf="${t}" aria-pressed="${t === prefs.tf}">${t}</button>`).join('')}</div>
    <div class="legend" data-legend></div>
  </div>
  <div class="map" data-map role="group" aria-label="Coins heatmap"></div>
  <section class="sec movers" data-movers></section>
  <section class="sec mine" data-mine></section>
  <p class="foot">Live prices from CoinGecko's public API, refreshed every minute while open.<br>Market data, not investment advice.</p>
</div>
<div class="scrim" data-scrim></div>
<div class="sheet" role="dialog" aria-modal="true" aria-label="Details" data-sheet>
  <div class="grab" data-grab><div class="handle"></div><div data-shead></div></div>
  <div class="sbody" data-sbody></div>
</div>
<div class="toast" role="status" data-toast></div>`

  // broken logos: hide them (delegated — no inline handlers, which a strict CSP would block)
  appEl.addEventListener('error', (ev) => { const t = ev.target; if (t && t.tagName === 'IMG') { if (t.classList.contains('lg')) t.remove(); else t.style.visibility = 'hidden' } }, true)
  const $ = (s) => appEl.querySelector(s)
  const scrollEl = $('[data-scroll]'); const mapEl = $('[data-map]'); const pulseEl = $('[data-pulse]')
  const moversEl = $('[data-movers]'); const mineEl = $('[data-mine]'); const bannerEl = $('[data-banner]')
  const subEl = $('[data-sub]'); const liveEl = $('[data-live]'); const tfbEl = $('[data-tfb]'); const legendEl = $('[data-legend]')
  const sheetEl = $('[data-sheet]'); const scrimEl = $('[data-scrim]'); const sheadEl = $('[data-shead]'); const sbodyEl = $('[data-sbody]')
  const toastEl = $('[data-toast]'); const refreshBtn = $('[data-act=refresh]'); const ringEl = refreshBtn.querySelector('.ring')

  // ── Runtime state ─────────────────────────────────────────────────────────
  let alive = true
  let coins = [] // normalized rows, rank order
  let byId = new Map()
  let status = 'loading' // loading | ready | empty | error
  let errMsg = ''
  let lastOk = 0
  let lastTry = 0
  let fetching = false
  let fetchSeq = 0
  let stars = new Map() // id -> record
  let firstPaint = true
  const prevPrice = new Map()
  const tileEls = new Map()
  let sheet = null // { kind: 'coin'|'opts', id }

  // timers + one rAF loop for number tweens
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  let tick = 0
  const tweens = new Map()
  let raf = 0
  function loop(now) {
    for (const [k, t] of tweens) {
      if (!t.start) t.start = now
      const p = Math.min(1, (now - t.start) / t.dur)
      t.apply(t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3)))
      if (p >= 1) tweens.delete(k)
    }
    raf = tweens.size && !ctx.paused && alive ? requestAnimationFrame(loop) : 0
  }
  function tween(key, from, to, apply, dur = 700) {
    if (reduced || ctx.paused || !Number.isFinite(from) || from === to) { tweens.delete(key); apply(to); return }
    tweens.set(key, { from, to, apply, dur, start: 0 })
    if (!raf) raf = requestAnimationFrame(loop)
  }
  function flushTweens() { for (const t of tweens.values()) t.apply(t.to); tweens.clear(); if (raf) cancelAnimationFrame(raf); raf = 0 }

  let toastT = 0
  function toast(msg) {
    toastEl.textContent = msg; toastEl.classList.add('show')
    clearTimeout(toastT); timers.delete(toastT)
    toastT = later(() => toastEl.classList.remove('show'), 2600)
  }

  // ── Data ──────────────────────────────────────────────────────────────────
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  function normalize(r) {
    if (!r || typeof r !== 'object' || !r.id) return null
    const cap = num(r.market_cap)
    if (!cap || cap <= 0) return null
    const sym = String(r.symbol || '').toUpperCase()
    const name = String(r.name || sym)
    const c7 = num(r.price_change_percentage_7d_in_currency)
    const price = num(r.current_price)
    const stable = STABLE_SYMS.has(sym.toLowerCase()) || ((STABLE_NAME.test(name) || /usd|eur/i.test(sym)) && Math.abs(c7 ?? 0) < 6 && (price == null || price < 5 || /gold|wrapped|staked|bridged/i.test(name)))
    const spark = Array.isArray(r.sparkline_in_7d?.price) ? r.sparkline_in_7d.price.filter((v) => Number.isFinite(v)) : []
    return {
      id: String(r.id), sym, name, img: typeof r.image === 'string' ? r.image : '', price, cap,
      vol: num(r.total_volume), rank: num(r.market_cap_rank),
      ch: { '1h': num(r.price_change_percentage_1h_in_currency), '24h': num(r.price_change_percentage_24h_in_currency) ?? num(r.price_change_percentage_24h), '7d': c7 },
      hi: num(r.high_24h), lo: num(r.low_24h), ath: num(r.ath), athPct: num(r.ath_change_percentage),
      circ: num(r.circulating_supply), max: num(r.max_supply), spark,
      updated: Date.parse(r.last_updated) || Date.now(), stable
    }
  }
  const perPage = () => (prefs.count === 100 ? 150 : 100)
  const marketsUrl = () => `https://api.coingecko.com/api/v3/coins/markets?vs_currency=${prefs.cur}&order=market_cap_desc&per_page=${perPage()}&page=1&sparkline=true&price_change_percentage=1h%2C24h%2C7d`
  let fetchedFor = ''

  async function load() {
    if (fetching || !alive) return
    fetching = true; lastTry = Date.now()
    const seq = ++fetchSeq
    const key = prefs.cur + ':' + perPage()
    refreshBtn.classList.add('spin')
    try {
      const r = await ctx.data.http({ url: marketsUrl(), cacheSeconds: 55, timeoutMs: 15000 })
      if (!alive || seq !== fetchSeq) return
      const code = Number(r?.status) || 0
      if (code === 429) throw new Error("CoinGecko's free API is busy right now (rate limit). Give it a minute, then retry.")
      if (code < 200 || code >= 300) throw new Error(`CoinGecko answered with HTTP ${code || 'error'}. Try again in a moment.`)
      let rows = r.data
      if (!Array.isArray(rows) && typeof r.text === 'string') { try { rows = JSON.parse(r.text) } catch {} }
      if (!Array.isArray(rows)) throw new Error('CoinGecko sent a response this widget could not read.')
      const next = rows.map(normalize).filter(Boolean).sort((a, b) => b.cap - a.cap)
      for (const c of coins) prevPrice.set(c.id, c.price)
      if (fetchedFor !== key) prevPrice.clear()
      coins = next; byId = new Map(next.map((c) => [c.id, c])); fetchedFor = key
      lastOk = Date.now(); errMsg = ''
      status = next.length ? 'ready' : 'empty'
      restartRing()
    } catch (e) {
      if (!alive || seq !== fetchSeq) return
      const m = String(e?.message || e || 'Unknown error')
      errMsg = /CoinGecko/.test(m) ? m : `Couldn't reach CoinGecko (${m.replace(/^[A-Z](?=[a-z])/, (ch) => ch.toLowerCase()).replace(/\.$/, '')}).`
      if (!coins.length) status = 'error'
    } finally {
      if (seq === fetchSeq) { fetching = false; refreshBtn.classList.remove('spin') }
      if (alive && seq === fetchSeq) paint()
    }
  }
  function restartRing() {
    ringEl.classList.remove('run'); void ringEl.getBoundingClientRect(); ringEl.classList.add('run')
  }
  function reload(resetData) {
    fetchSeq++; fetching = false
    if (resetData) { coins = []; byId = new Map(); status = 'loading'; tileEls.forEach((el) => el.remove()); tileEls.clear(); firstPaint = true; paint() }
    load()
  }

  async function loadStars() {
    try {
      const rows = await ctx.store.list()
      if (!alive) return
      stars = new Map()
      for (const r of rows || []) {
        if (typeof r?.key === 'string' && r.key.startsWith('star:') && r.value && typeof r.value === 'object') stars.set(r.key.slice(5), r.value)
      }
    } catch (e) {
      if (alive) toast("Couldn't load your starred coins")
    }
  }
  async function setStar(c, on) {
    const key = 'star:' + c.id
    const prev = stars.get(c.id)
    if (on) stars.set(c.id, { id: c.id, symbol: c.sym, name: c.name, starredAt: Date.now() })
    else stars.delete(c.id)
    try {
      if (on) await ctx.store.put(key, stars.get(c.id))
      else await ctx.store.delete(key)
    } catch {
      if (!alive) return
      if (on) stars.delete(c.id); else if (prev) stars.set(c.id, prev)
      toast("Couldn't save — check your connection")
    }
    if (alive) { paintMine(); paintMapTiles(); if (sheet?.kind === 'coin' && sheet.id === c.id) paintSheet() }
  }
  async function seedStars() {
    const ids = ['bitcoin', 'ethereum', 'solana'].filter((id) => byId.has(id))
    const pick = ids.length ? ids : visible().slice(0, 3).map((c) => c.id)
    for (const id of pick) { const c = byId.get(id); if (c && !stars.has(id)) await setStar(c, true) }
    if (pick.length) toast(`Starred ${pick.map((id) => byId.get(id)?.sym).filter(Boolean).join(', ')}`)
  }

  const visible = () => coins.filter((c) => !(prefs.hideStables && c.stable)).slice(0, prefs.count)
  const chOf = (c) => c.ch[prefs.tf]

  // ── Treemap ───────────────────────────────────────────────────────────────
  function squarify(values, x, y, w, h) {
    const out = new Array(values.length)
    const total = values.reduce((s, v) => s + v, 0)
    if (!total || w <= 0 || h <= 0) return out.fill({ x, y, w: 0, h: 0 })
    const scale = (w * h) / total
    const areas = values.map((v) => v * scale)
    const worst = (s, mx, mn, side) => Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn))
    let i = 0
    while (i < areas.length) {
      const side = Math.min(w, h)
      let s = areas[i]; let mx = s; let mn = s; let j = i + 1
      let cur = worst(s, mx, mn, side)
      while (j < areas.length) {
        const a = areas[j]; const s2 = s + a
        const w2 = worst(s2, Math.max(mx, a), Math.min(mn, a), side)
        if (w2 > cur) break
        s = s2; mx = Math.max(mx, a); mn = Math.min(mn, a); cur = w2; j++
      }
      if (w >= h) {
        const cw = s / h; let yy = y
        for (let k = i; k < j; k++) { const hh = areas[k] / cw; out[k] = { x, y: yy, w: cw, h: hh }; yy += hh }
        x += cw; w -= cw
      } else {
        const rh = s / w; let xx = x
        for (let k = i; k < j; k++) { const ww = areas[k] / rh; out[k] = { x: xx, y, w: ww, h: rh }; xx += ww }
        y += rh; h -= rh
      }
      i = j
    }
    return out
  }
  function sizeVal(c) {
    if (prefs.size === 'cap') return c.cap
    if (prefs.size === 'volume') return Math.max(c.vol || 0, c.cap * 1e-4)
    return Math.sqrt(c.cap)
  }
  function fitMapHeight() {
    const compact = appEl.classList.contains('compact')
    if (compact) { mapEl.style.height = ''; return }
    const avail = scrollEl.clientHeight - mapEl.offsetTop - 46
    mapEl.style.height = Math.round(clamp(avail, 330, 640)) + 'px'
  }
  function tileInner(c, w, h) {
    const ch = chOf(c)
    if (w < 26 || h < 17) return ''
    const sym = c.sym.length > 8 ? c.sym.slice(0, 7) + '…' : c.sym
    const len = Math.max(2.4, sym.length)
    let fs = Math.min(w / 4, h / 3.1, (w * 0.86) / (0.66 * len))
    fs = clamp(fs, 8.5, 32)
    if (w < 38 || h < 30) return `<div class="tl"><b class="sy" style="font-size:${Math.min(fs, 12).toFixed(1)}px">${esc(sym)}</b></div>`
    if (w < 50 || h < 36) return `<div class="tl"><b class="sy" style="font-size:${Math.min(fs, 11.5).toFixed(1)}px">${esc(sym)}</b><span class="pc" style="font-size:9px">${fmtPct(ch, Math.abs(ch ?? 0) >= 10 ? 0 : 1)}</span></div>`
    const pfs = clamp(fs * 0.58, 9.5, 17)
    const big = w >= 96 && h >= 84
    const logo = w >= 104 && h >= 120 && c.img
    const lg = clamp(Math.min(w, h) * 0.2, 22, 40)
    return `<div class="tl">${logo ? `<img class="lg" style="--lg:${lg.toFixed(0)}px" alt="" decoding="async" src="${esc(ctx.image(small(c.img)))}">` : ''}<b class="sy" style="font-size:${fs.toFixed(1)}px">${esc(sym)}</b><span class="pc" style="font-size:${pfs.toFixed(1)}px">${fmtPct(ch, Math.abs(ch ?? 0) >= 10 || w < 64 ? 1 : 2)}</span>${big ? `<span class="pr" style="font-size:${(pfs * 0.86).toFixed(1)}px">${esc(fmtPrice(c.price))}</span>` : ''}</div>`
  }
  let mapW = 0; let mapH = 0
  function paintMapTiles() {
    if (status !== 'ready') return
    const list = visible()
    const W = mapEl.clientWidth; const H = mapEl.clientHeight
    if (!W || !H) return
    mapW = W; mapH = H
    const order = list.map((c, i) => [i, sizeVal(c)]).sort((a, b) => b[1] - a[1])
    const rects = squarify(order.map((o) => o[1]), 0, 0, W, H)
    const keep = new Set()
    const created = []
    order.forEach(([idx], k) => {
      const c = list[idx]; const r = rects[k]
      keep.add(c.id)
      let el = tileEls.get(c.id)
      const isNew = !el
      if (isNew) {
        el = document.createElement('div')
        el.className = 'tile nt'
        el.dataset.id = c.id
        el.setAttribute('role', 'button')
        el.tabIndex = 0
        mapEl.appendChild(el)
        tileEls.set(c.id, el)
        created.push([el, k])
      }
      const x0 = Math.round(r.x); const y0 = Math.round(r.y)
      const x1 = Math.round(r.x + r.w); const y1 = Math.round(r.y + r.h)
      const g = 1
      const w = Math.max(0, x1 - x0 - 2 * g); const h = Math.max(0, y1 - y0 - 2 * g)
      el.style.left = x0 + g + 'px'; el.style.top = y0 + g + 'px'
      el.style.width = w + 'px'; el.style.height = h + 'px'
      el.style.borderRadius = Math.max(1, Math.min(5, Math.min(w, h) / 6)).toFixed(1) + 'px'
      el.style.backgroundColor = tileColor(chOf(c))
      const sig = `${w}x${h}|${prefs.tf}|${c.price}|${chOf(c)}|${prefs.cur}`
      if (el.dataset.sig !== sig) { el.innerHTML = tileInner(c, w, h); el.dataset.sig = sig }
      const starred = stars.has(c.id)
      let stEl = el.querySelector(':scope > .st')
      if (starred && !stEl && w >= 34 && h >= 30) { stEl = document.createElement('i'); stEl.className = 'st'; stEl.innerHTML = svg(IC.star, 13, 1.5); el.appendChild(stEl) } else if ((!starred || w < 34 || h < 30) && stEl) stEl.remove()
      el.setAttribute('aria-label', `${c.name}, ${fmtPct(chOf(c))} over ${TF_LABEL[prefs.tf]}, ${fmtPrice(c.price)}`)
      const pp = prevPrice.get(c.id)
      if (!isNew && pp != null && c.price != null && pp !== c.price && !reduced) {
        el.classList.remove('fl-up', 'fl-dn'); void el.offsetWidth
        el.classList.add(c.price > pp ? 'fl-up' : 'fl-dn')
      }
    })
    prevPrice.clear()
    for (const [id, el] of tileEls) if (!keep.has(id)) { el.remove(); tileEls.delete(id) }
    for (const s of mapEl.querySelectorAll(':scope > .sk, :scope > .state')) s.remove()
    if (created.length) {
      void mapEl.offsetWidth
      for (const [el, k] of created) {
        el.classList.remove('nt')
        if (!reduced) { el.style.animationDelay = (firstPaint ? Math.min(k, 40) * 14 : 0) + 'ms'; el.classList.add('in') }
      }
      later(() => { for (const [el] of created) { el.classList.remove('in'); el.style.animationDelay = '' } }, 1300)
    }
    firstPaint = false
  }
  function paintMapState() {
    for (const el of tileEls.values()) el.remove()
    tileEls.clear(); firstPaint = true
    mapEl.innerHTML = ''
    if (status === 'loading') {
      const W = mapEl.clientWidth || 358; const H = mapEl.clientHeight || 420
      const vals = [34, 20, 14, 11, 9, 8, 7, 6, 5, 5, 4, 4, 3, 3, 3, 2, 2, 2, 2, 2, 1.5, 1.5, 1.5, 1, 1, 1, 1, 1]
      const rects = squarify(vals, 0, 0, W, H)
      mapEl.innerHTML = rects.map((r) => `<div class="sk" style="left:${Math.round(r.x) + 1}px;top:${Math.round(r.y) + 1}px;width:${Math.max(0, Math.round(r.w) - 2)}px;height:${Math.max(0, Math.round(r.h) - 2)}px"></div>`).join('')
      return
    }
    const isErr = status === 'error'
    mapEl.innerHTML = `<div class="state"><div class="ico">${svg(isErr ? IC.alert : IC.refresh, 26)}</div><h2>${isErr ? 'Market data is unavailable' : 'No coins came back'}</h2><p>${esc(isErr ? errMsg : 'CoinGecko returned an empty list for this view. It usually fills again within a minute.')}</p><button class="pri" data-act="retry">Retry</button></div>`
  }

  // ── Panels ────────────────────────────────────────────────────────────────
  function moodWord(avg, upShare) {
    const lim = TF_LIMIT[prefs.tf]
    const r = avg / lim
    if (r <= -0.6) return 'Capitulation'
    if (r <= -0.22) return 'Risk-off'
    if (r <= -0.05) return upShare < 0.35 ? 'Broad red' : 'Leaning red'
    if (r < 0.05) return 'Flat & quiet'
    if (r < 0.22) return upShare > 0.65 ? 'Broad green' : 'Leaning green'
    if (r < 0.6) return 'Risk-on'
    return 'Euphoria'
  }
  let shownAvg = NaN
  function paintPulse() {
    if (status === 'loading' && !coins.length) {
      pulseEl.innerHTML = `<div class="mood"><div class="skl" style="height:11px;width:60%"></div><div class="skl" style="height:30px;width:72%;margin-top:9px"></div><div class="skl" style="height:12px;width:45%;margin-top:9px"></div></div><div class="breadth"><div class="skl" style="height:13px"></div><div class="skl" style="height:8px"></div><div class="skl" style="height:12px;width:80%"></div></div>`
      pulseEl.hidden = false; return
    }
    if (status !== 'ready') { pulseEl.hidden = true; return }
    pulseEl.hidden = false
    const list = visible()
    let wsum = 0; let csum = 0; let up = 0; let dn = 0; let best = null; let worst = null
    for (const c of list) {
      const v = chOf(c); if (v == null) continue
      wsum += c.cap; csum += c.cap * v
      if (v > 0.005) up++; else if (v < -0.005) dn++
      if (!best || v > chOf(best)) best = c
      if (!worst || v < chOf(worst)) worst = c
    }
    const avg = wsum ? csum / wsum : 0
    const total = list.reduce((s, c) => s + c.cap, 0)
    const n = up + dn || 1
    const flat = list.length - up - dn
    pulseEl.innerHTML = `
<div class="mood">
  <div class="lbl">Market mood · ${prefs.tf}</div>
  <div class="big" data-avg style="color:${textTone(avg)}">${fmtPct(avg)}</div>
  <div class="word">${esc(moodWord(avg, up / n))}</div>
  <div class="capl">${esc(fmtBig(total))} total cap</div>
</div>
<div class="breadth">
  <div class="bcount"><span style="color:var(--up)">${up} up</span>${flat ? `<span style="color:var(--muted)">${flat} flat</span>` : ''}<span style="color:var(--down)">${dn} down</span></div>
  <div class="bar"><i style="width:${(up / list.length) * 100}%;background:var(--up)"></i>${flat ? `<i style="width:${(flat / list.length) * 100}%;background:var(--tile-n)"></i>` : ''}<i style="flex:1;background:var(--down)"></i></div>
  <div class="bmeta">${best ? `Best <b>${esc(best.sym)}</b> <span style="color:${textTone(chOf(best))}">${fmtPct(chOf(best), 1)}</span>` : ''}</div>
  <div class="bmeta">${worst ? `Worst <b>${esc(worst.sym)}</b> <span style="color:${textTone(chOf(worst))}">${fmtPct(chOf(worst), 1)}</span>` : ''}</div>
</div>`
    const avgEl = pulseEl.querySelector('[data-avg]')
    const from = Number.isFinite(shownAvg) ? shownAvg : 0
    tween('avg', from, avg, (v) => { shownAvg = v; if (avgEl.isConnected) avgEl.textContent = fmtPct(v) }, 800)
  }
  function paintLegend() {
    const lim = TF_LIMIT[prefs.tf]
    const stops = [-1, -0.5, -0.15, 0, 0.15, 0.5, 1].map((f) => `${tileColor(f * lim)} ${((f + 1) / 2) * 100}%`)
    legendEl.innerHTML = `<div class="lgbar" style="background:linear-gradient(90deg,${stops.join(',')})"></div><div class="lgl"><span>${MINUS}${lim}%</span><span>0</span><span>+${lim}%</span></div>`
    for (const b of appEl.querySelectorAll('[data-tf]')) b.setAttribute('aria-pressed', String(b.dataset.tf === prefs.tf))
    tfbEl.textContent = prefs.tf
  }
  function rowHtml(c) {
    const v = chOf(c)
    return `<div class="row" data-id="${esc(c.id)}" role="button" tabindex="0" aria-label="${esc(c.name)} ${fmtPct(v)}">${img(small(c.img), 'rl')}<div class="rs">${esc(c.sym)}<small>${esc(fmtPriceShort(c.price))}</small></div><span class="pill" style="color:${textTone(v)};background:${v == null ? 'var(--card2)' : `color-mix(in srgb, ${v >= 0 ? 'var(--up)' : 'var(--down)'} 14%, transparent)`}">${fmtPct(v, 1)}</span></div>`
  }
  function paintMovers() {
    if (status === 'loading' && !coins.length) {
      moversEl.hidden = false
      moversEl.innerHTML = `<div class="sh"><div class="skl" style="height:18px;width:150px"></div></div><div class="cols">${[0, 1].map(() => `<div class="card" style="padding:12px">${[0, 1, 2, 3].map(() => '<div class="skl" style="height:30px;margin:6px 0"></div>').join('')}</div>`).join('')}</div>`
      return
    }
    if (status !== 'ready') { moversEl.hidden = true; return }
    moversEl.hidden = false
    const list = visible().filter((c) => chOf(c) != null)
    const sorted = [...list].sort((a, b) => chOf(b) - chOf(a))
    const g = sorted.slice(0, 5)
    const l = sorted.slice(-5).reverse()
    moversEl.innerHTML = `<div class="sh"><h2 class="t">Biggest movers</h2><span class="m">${esc(TF_LABEL[prefs.tf])}</span></div>
<div class="cols"><div class="card"><div class="colh" style="color:var(--up)"><i style="background:var(--up)"></i>Gainers</div>${g.map(rowHtml).join('')}</div>
<div class="card"><div class="colh" style="color:var(--down)"><i style="background:var(--down)"></i>Losers</div>${l.map(rowHtml).join('')}</div></div>`
  }
  function sparkPath(arr, w, h, pad = 1) {
    if (!arr || arr.length < 2) return ''
    let mn = Infinity; let mx = -Infinity
    for (const v of arr) { if (v < mn) mn = v; if (v > mx) mx = v }
    const span = mx - mn || 1
    const step = Math.max(1, Math.floor(arr.length / 60))
    const pts = []
    for (let i = 0; i < arr.length; i += step) pts.push(i)
    if (pts[pts.length - 1] !== arr.length - 1) pts.push(arr.length - 1)
    return pts.map((i, k) => `${k ? 'L' : 'M'}${((i / (arr.length - 1)) * w).toFixed(1)},${(pad + (1 - (arr[i] - mn) / span) * (h - 2 * pad)).toFixed(1)}`).join('')
  }
  function paintMine() {
    if (status !== 'ready') { mineEl.hidden = true; return }
    mineEl.hidden = false
    const ids = [...stars.values()].sort((a, b) => (a.starredAt || 0) - (b.starredAt || 0)).map((s) => s.id)
    if (!ids.length) {
      mineEl.innerHTML = `<div class="sh"><h2 class="t">Your coins</h2></div><div class="card empty"><div class="stars">${svg(IC.star, 22, 1.8)}${svg(IC.star, 28, 1.8)}${svg(IC.star, 22, 1.8)}</div><p>Star coins from their detail sheet to keep them here with a 7-day trend — and marked on the map.</p><button class="pri" data-act="seed">Star BTC, ETH &amp; SOL</button></div>`
      return
    }
    const rows = ids.map((id) => {
      const c = byId.get(id); const s = stars.get(id)
      if (!c) return `<div class="row" style="cursor:default"><span class="rl"></span><div class="rs">${esc(s?.symbol || id)}<small>Outside the top ${perPage()} right now</small></div><button class="ib" style="width:40px!important;height:40px;min-height:40px" data-unstar="${esc(id)}" aria-label="Remove star">${svg(IC.x, 16)}</button></div>`
      const v7 = c.ch['7d']; const v = chOf(c)
      const col = v7 == null ? 'var(--muted)' : v7 >= 0 ? 'var(--up)' : 'var(--down)'
      return `<div class="row" data-id="${esc(c.id)}" role="button" tabindex="0">${img(small(c.img), 'rl')}<div class="rs">${esc(c.name)}<small>${esc(c.sym)} · #${c.rank ?? '—'}</small></div><svg class="spk" viewBox="0 0 70 28" preserveAspectRatio="none" aria-hidden="true"><path d="${sparkPath(c.spark, 70, 28, 2)}" fill="none" stroke="${col}" stroke-width="1.8" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg><div class="rv"><b>${esc(fmtPrice(c.price))}</b><span style="color:${textTone(v)}">${fmtPct(v)}</span></div></div>`
    })
    mineEl.innerHTML = `<div class="sh"><h2 class="t">Your coins</h2><span class="m">${ids.length} starred · 7d trend</span></div><div class="card">${rows.join('')}</div>`
  }
  function paintHeader() {
    const live = status === 'ready' && !errMsg
    liveEl.classList.toggle('off', !live)
    const n = visible().length
    if (status === 'loading' && !coins.length) subEl.textContent = 'Loading CoinGecko…'
    else if (status === 'error') subEl.textContent = 'Offline'
    else if (errMsg && lastOk) subEl.textContent = `Top ${n || prefs.count} · last update ${CLOCK.format(new Date(lastOk))}`
    else subEl.textContent = `Top ${n || prefs.count} · ${lastOk ? 'updated ' + ago(lastOk) : 'CoinGecko'}`
    if (errMsg && coins.length) {
      bannerEl.hidden = false
      bannerEl.innerHTML = `${svg(IC.alert, 18)}<span>Couldn't refresh — showing prices from ${esc(CLOCK.format(new Date(lastOk)))}.</span><button data-act="retry">Retry</button>`
    } else bannerEl.hidden = true
  }
  function paint() {
    if (!alive) return
    appEl.classList.toggle('compact', root.clientHeight > 0 && root.clientHeight < 480)
    paintHeader(); paintLegend(); paintPulse(); paintMovers(); paintMine()
    fitMapHeight()
    if (status === 'ready') paintMapTiles(); else paintMapState()
    if (sheet?.kind === 'coin' && !scrubbing) paintSheet()
  }

  // ── Sheet ─────────────────────────────────────────────────────────────────
  let scrubbing = false
  function openSheet(kind, id) {
    sheet = { kind, id }
    paintSheet()
    sbodyEl.scrollTop = 0
    sheetEl.setAttribute('aria-label', kind === 'opts' ? 'Display options' : (byId.get(id)?.name || 'Coin'))
    scrimEl.classList.add('show')
    sheetEl.style.transform = ''
    sheetEl.classList.add('show')
  }
  function closeSheet() {
    if (!sheet) return
    sheet = null; scrubbing = false
    sheetEl.classList.remove('show', 'drag'); sheetEl.style.transform = ''
    scrimEl.classList.remove('show')
  }
  function segHtml(name, items, cur) {
    return `<div class="seg wide" role="group">${items.map(([v, l]) => `<button data-${name}="${v}" aria-pressed="${String(v) === String(cur)}">${esc(l)}</button>`).join('')}</div>`
  }
  function paintSheet() {
    if (!sheet) return
    if (sheet.kind === 'opts') {
      sheadEl.innerHTML = `<div class="shd"><div class="nm"><b>Display</b><span>How the map is drawn</span></div><button class="ib" data-act="close" aria-label="Close">${svg(IC.x, 18)}</button></div>`
      sbodyEl.innerHTML = `
<div class="opt"><div class="lbl">Size tiles by</div>${segHtml('size', SIZES, prefs.size)}<p class="h">${esc(SIZE_HINT[prefs.size])}</p></div>
<div class="opt"><div class="lbl">Color by change over</div>${segHtml('tf', TFS.map((t) => [t, TF_LABEL[t]]), prefs.tf)}</div>
<div class="opt"><div class="lbl">Coins on the map</div>${segHtml('count', COUNTS.map((n) => [n, 'Top ' + n]), prefs.count)}</div>
<div class="opt"><div class="lbl">Currency</div>${segHtml('cur', CURS.map((c) => [c, c.toUpperCase()]), prefs.cur)}</div>
<div class="opt"><button class="sw" role="switch" aria-checked="${prefs.hideStables}" data-act="stables"><span>Hide stablecoins &amp; pegged tokens<small>Dollar, euro and gold-pegged tokens barely move and crowd the map.</small></span><i></i></button></div>
<p class="src">Data: CoinGecko public API · no key, no account</p>`
      return
    }
    const c = byId.get(sheet.id)
    if (!c) { closeSheet(); return }
    const on = stars.has(c.id)
    sheadEl.innerHTML = `<div class="shd">${img(c.img, 'cl')}<div class="nm"><b>${esc(c.name)}</b><span>#${c.rank ?? '—'} · ${esc(c.sym)}${c.stable ? ' · pegged' : ''}</span></div><button class="ib${on ? ' on' : ''}" data-act="star" aria-pressed="${on}" aria-label="${on ? 'Unstar' : 'Star'} ${esc(c.name)}">${svg(IC.star, 20)}</button><button class="ib" data-act="close" aria-label="Close">${svg(IC.x, 18)}</button></div>`
    const v = chOf(c)
    const s = c.spark
    const s7 = s.length > 1 ? (s[s.length - 1] - s[0]) / s[0] * 100 : c.ch['7d']
    const col = s7 == null ? 'var(--muted)' : s7 >= 0 ? 'var(--up)' : 'var(--down)'
    let mn = Infinity; let mx = -Infinity
    for (const x of s) { if (x < mn) mn = x; if (x > mx) mx = x }
    const rngPos = c.hi != null && c.lo != null && c.hi > c.lo && c.price != null ? clamp((c.price - c.lo) / (c.hi - c.lo), 0, 1) : null
    const supply = c.circ != null ? `${fmtNum(c.circ)} ${esc(c.sym)}` : '—'
    const maxS = c.max != null ? `${fmtNum(c.max)} ${esc(c.sym)}` : 'No hard cap'
    sbodyEl.innerHTML = `
<div class="px"><b>${esc(fmtPrice(c.price))}</b><span class="pill" style="font-size:14px;color:${textTone(v)};background:color-mix(in srgb, ${v != null && v < 0 ? 'var(--down)' : 'var(--up)'} 14%, transparent)">${fmtPct(v)} · ${prefs.tf}</span></div>
<div class="chips">${TFS.map((t) => `<div class="chip${t === prefs.tf ? ' cur' : ''}"><small>${t}</small><span style="color:${textTone(c.ch[t])}">${fmtPct(c.ch[t])}</span></div>`).join('')}</div>
${s.length > 1 ? `<div class="chart" data-chart><span class="hint" data-hint>7 days · drag to explore</span>
<svg viewBox="0 0 300 100" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="chm-g" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".28"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
<path d="${sparkPath(s, 300, 100, 4)}L300,100L0,100Z" fill="url(#chm-g)"/><path d="${sparkPath(s, 300, 100, 4)}" fill="none" stroke="${col}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>
<span class="cap">Low ${esc(fmtPrice(mn))}</span><span class="cap r">High ${esc(fmtPrice(mx))}</span><i class="vl" data-vl></i><i class="dot" data-dot style="background:${col}"></i></div>` : ''}
${rngPos != null ? `<div class="rng"><div class="lbl">24h range</div><div class="rb"><i style="left:${(rngPos * 100).toFixed(1)}%"></i></div><div class="rl2"><span>${esc(fmtPrice(c.lo))}</span><span>${esc(fmtPrice(c.hi))}</span></div></div>` : ''}
<div class="grid">
  <div><small>Market cap</small><b>${esc(fmtBig(c.cap))}</b></div>
  <div><small>24h volume</small><b>${esc(fmtBig(c.vol))}</b></div>
  <div><small>Circulating</small><b>${supply}</b></div>
  <div><small>Max supply</small><b>${maxS}</b></div>
  <div><small>All-time high</small><b>${esc(fmtPrice(c.ath))}</b></div>
  <div><small>From ATH</small><b style="color:${textTone(c.athPct)}">${fmtPct(c.athPct, 1)}</b></div>
</div>
<p class="src">CoinGecko · ${esc(CUR())} · updated ${esc(ago(c.updated))}</p>`
    const chart = sbodyEl.querySelector('[data-chart]')
    if (chart) bindScrub(chart, c)
  }
  function bindScrub(chart, c) {
    const s = c.spark; const n = s.length
    let mn = Infinity; let mx = -Infinity
    for (const x of s) { if (x < mn) mn = x; if (x > mx) mx = x }
    const span = mx - mn || 1
    const hint = chart.querySelector('[data-hint]'); const vl = chart.querySelector('[data-vl]'); const dot = chart.querySelector('[data-dot]')
    const hintText = hint.textContent
    const stepMs = (7 * 864e5) / Math.max(1, n - 1)
    const at = (ev) => {
      const r = chart.getBoundingClientRect()
      const f = clamp((ev.clientX - r.left) / r.width, 0, 1)
      const i = Math.round(f * (n - 1))
      const x = (i / (n - 1)) * r.width
      const svgTop = 10; const svgH = r.height - 28
      const y = svgTop + (4 / 100) * svgH + (1 - (s[i] - mn) / span) * ((92 / 100) * svgH)
      vl.style.left = x + 'px'; dot.style.left = x + 'px'; dot.style.top = y + 'px'
      const t = new Date(c.updated - (n - 1 - i) * stepMs)
      const d = s[0] ? ((s[i] - s[0]) / s[0]) * 100 : null
      hint.innerHTML = `<b style="color:var(--fg)">${esc(fmtPrice(s[i]))}</b> · ${esc(TIME_FMT.format(t))} · <span style="color:${textTone(d)}">${fmtPct(d)}</span>`
    }
    chart.addEventListener('pointerdown', (ev) => { scrubbing = true; chart.classList.add('scrub'); try { chart.setPointerCapture(ev.pointerId) } catch {} at(ev) })
    chart.addEventListener('pointermove', (ev) => { if (scrubbing) at(ev) })
    const end = () => { if (!scrubbing) return; scrubbing = false; chart.classList.remove('scrub'); hint.textContent = hintText }
    chart.addEventListener('pointerup', end); chart.addEventListener('pointercancel', end)
  }
  // swipe down to dismiss (grab area only, so the sheet's own scroll is never fought)
  const grabEl = $('[data-grab]')
  let drag = null
  grabEl.addEventListener('pointerdown', (ev) => {
    if (!sheet || ev.target.closest('button')) return
    drag = { y: ev.clientY, t: performance.now(), dy: 0 }
    sheetEl.classList.add('drag')
    try { grabEl.setPointerCapture(ev.pointerId) } catch {}
  })
  grabEl.addEventListener('pointermove', (ev) => {
    if (!drag) return
    drag.dy = Math.max(0, ev.clientY - drag.y)
    sheetEl.style.transform = `translateY(${drag.dy}px)`
  })
  const endDrag = () => {
    if (!drag) return
    const v = drag.dy / Math.max(1, performance.now() - drag.t)
    const shouldClose = drag.dy > 110 || (v > 0.6 && drag.dy > 30)
    drag = null
    sheetEl.classList.remove('drag'); sheetEl.style.transform = ''
    if (shouldClose) closeSheet()
  }
  grabEl.addEventListener('pointerup', endDrag); grabEl.addEventListener('pointercancel', endDrag)

  // ── Events ────────────────────────────────────────────────────────────────
  function setPref(k, v) {
    if (prefs[k] === v) return
    const needFetch = (k === 'cur') || (k === 'count' && (v === 100) !== (prefs.count === 100))
    prefs[k] = v
    savePrefs()
    if (k === 'cur') { reload(true); if (sheet?.kind === 'opts') paintSheet(); return }
    paint()
    if (sheet?.kind === 'opts') paintSheet()
    if (needFetch) reload(false)
  }
  appEl.addEventListener('click', (ev) => {
    const t = ev.target
    const act = t.closest('[data-act]')?.dataset.act
    if (act === 'refresh') { if (!fetching) { load(); toast('Refreshing prices…') } return }
    if (act === 'retry') { errMsg = ''; if (!coins.length) { status = 'loading'; paint() } load(); return }
    if (act === 'opts') { openSheet('opts'); return }
    if (act === 'close') { closeSheet(); return }
    if (act === 'seed') { seedStars(); return }
    if (act === 'stables') { setPref('hideStables', !prefs.hideStables); return }
    if (act === 'star') {
      const c = byId.get(sheet?.id); if (!c) return
      const on = !stars.has(c.id)
      setStar(c, on)
      const b = t.closest('[data-act=star]'); b.classList.remove('pop'); void b.offsetWidth; if (on) b.classList.add('pop')
      toast(on ? `${c.sym} starred` : `${c.sym} removed from your coins`)
      return
    }
    const un = t.closest('[data-unstar]')
    if (un) { const id = un.dataset.unstar; stars.delete(id); ctx.store.delete('star:' + id).catch(() => toast("Couldn't save — check your connection")); paintMine(); return }
    const tf = t.closest('[data-tf]'); if (tf) { setPref('tf', tf.dataset.tf); return }
    const sz = t.closest('[data-size]'); if (sz) { setPref('size', sz.dataset.size); return }
    const cn = t.closest('[data-count]'); if (cn) { setPref('count', Number(cn.dataset.count)); return }
    const cu = t.closest('[data-cur]'); if (cu) { setPref('cur', cu.dataset.cur); return }
    if (t === scrimEl) { closeSheet(); return }
    const item = t.closest('[data-id]')
    if (item && byId.has(item.dataset.id)) openSheet('coin', item.dataset.id)
  })
  appEl.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && sheet) { closeSheet(); return }
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches?.('.row[data-id],.tile[data-id]')) { ev.preventDefault(); openSheet('coin', ev.target.dataset.id) }
  })

  // relayout on size changes (rotation, card ↔ fullscreen)
  let lastSize = ''
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const k = root.clientWidth + 'x' + root.clientHeight
    if (k === lastSize) return
    lastSize = k
    paint()
  }) : null
  ro?.observe(root)

  // auto refresh: one 5 s heartbeat that updates "updated … ago" and refetches when due
  function startTick() {
    stopTick()
    tick = setInterval(() => {
      if (!alive || ctx.paused) return
      if (status === 'ready') paintHeader()
      if (!fetching && Date.now() - Math.max(lastOk, lastTry) >= REFRESH_MS) load()
    }, 5000)
  }
  function stopTick() { if (tick) clearInterval(tick); tick = 0 }

  const offPause = ctx.onPause?.(() => { stopTick(); flushTweens(); appEl.classList.add('paused') })
  const offResume = ctx.onResume?.(() => {
    appEl.classList.remove('paused')
    startTick()
    if (Date.now() - lastOk >= REFRESH_MS) { restartRing(); load() } else paintHeader()
  })
  const offTheme = ctx.onThemeChange?.(() => { computePalette(); for (const el of tileEls.values()) el.dataset.sig = ''; paint() })
  ctx.onCleanup?.(() => {
    alive = false
    stopTick(); flushTweens()
    for (const t of timers) clearTimeout(t)
    timers.clear()
    ro?.disconnect()
    try { offPause?.(); offResume?.(); offTheme?.() } catch {}
  })

  // ── Boot: skeleton first, then stars + market data in parallel ─────────────
  paint()
  if (ctx.paused) appEl.classList.add('paused')
  startTick()
  await Promise.all([loadStars(), load()])
  if (alive) paint()
}
