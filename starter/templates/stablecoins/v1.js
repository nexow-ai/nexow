// nexow:mobile-ready
// Stablecoin Supply — how many on-chain dollars exist, who issues them, and how that split moves
// over time. Live from DefiLlama's stablecoin dashboard (keyless, via ctx.data.http):
//   · the total supply with 1D / 7D / 30D change and a "dominance ribbon" of the issuers,
//   · a stacked chart of the top issuers over time (Supply in $ or Share in %, 90D · 1Y · 3Y · All)
//     that you scrub with a finger — the legend under it reads out every band at that day,
//   · the biggest 30-day mints and burns, a peg check (who trades off $1), where supply lives by chain,
//   · the full ranked list (filter by backing), a detail sheet per coin with its own supply curve,
//     and a personal watchlist.
//
// DATA   GET https://stablecoins.llama.fi/stablecoins?includePrices=true
//          { peggedAssets: [{ id, name, symbol, pegType, pegMechanism, price, circulating{<peg>},
//            circulatingPrevDay|Week|Month{<peg>}, chainCirculating{ <chain>: { current{<peg>} } } }] }
//        GET https://stablecoins.llama.fi/stablecoincharts/all             (total, daily, every peg)
//        GET https://stablecoins.llama.fi/stablecoincharts/all?stablecoin=<id>   (one coin, daily)
//        GET https://stablecoins.llama.fi/stablecoinchains                  (current supply per chain)
//        Each row: { date: unix s (00:00 UTC), totalCirculatingUSD: { <peg>: usd } }.
//
// STORAGE ctx.store — one key per watched coin (merge-friendly): watch:<id> -> { id, sym, at }
//         ctx.state — UI prefs: view ('supply'|'share'), range ('90'|'365'|'1095'|'all'), filter;
//                     plus a small bounded offline cache: cache { at, coins[≤16], total[≤110 weekly] }.
//
// Nothing invented is shown as live: on a failed network the widget shows the last real snapshot
// it saved (labelled "Offline") or an error with Retry; the optional sample preview is generated
// on the device and carries a permanent "Sample data — not live" banner.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('scx')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  let alive = true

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
  const rgba = (h, a) => { const c = hexRgb(h) || [128, 128, 128]; return `rgba(${c[0]},${c[1]},${c[2]},${a})` }
  let dark = false
  let P = {}
  // Brand-inspired issuer colours; the UI chrome uses a raspberry accent that sits outside them.
  const BRAND = { USDT: '#22a07a', USDC: '#2f74d0', USDS: '#e8743b', DAI: '#efb33a', USDE: '#8e5bd6', USD1: '#c9a227', PYUSD: '#3b5bdb', USDG: '#1b9fb4', RLUSD: '#5c6ac4', BUIDL: '#4a4a58', FDUSD: '#18a058', USDD: '#c0392b', TUSD: '#2b6cb0', FRAX: '#555b66' }
  const CYCLE = ['#1b9fb4', '#d9628b', '#7a9a2e', '#b26ad8', '#d38b2a', '#3d8bd9', '#c95d4a', '#4f9f84', '#8a7fd1', '#b09a3a']
  const hashN = (s) => { let h = 7; for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h }
  const baseColor = (sym) => BRAND[String(sym).toUpperCase()] || CYCLE[hashN(sym) % CYCLE.length]
  const coinColor = (sym) => (dark ? mix(baseColor(sym), '#ffffff', 0.16) : baseColor(sym))

  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const up = hexRgb(c.up) ? c.up : dark ? '#22c55e' : '#16a34a'
    const dn = hexRgb(c.down) ? c.down : dark ? '#ef4444' : '#dc2626'
    const ac = dark ? '#ff7fab' : '#c8285f'
    const bg = dark ? mix(bg0, '#130b10', 0.62) : mix(bg0, '#f6f1ee', 0.9)
    const sf = dark ? mix(bg, '#ffffff', 0.05) : '#ffffff'
    P = {
      ac, tx, bg, sf, up, dn,
      // muted ink stays ≥ 4.5:1 on cards in both themes (12px labels use it)
      mu: mix(tx, bg, dark ? 0.4 : 0.42),
      hair: dark ? mix(bg, tx, 0.13) : mix('#ffffff', '#3a1426', 0.09),
      grid: dark ? mix(bg, tx, 0.1) : mix('#ffffff', '#3a1426', 0.075),
      other: dark ? mix(bg, tx, 0.3) : mix('#ffffff', '#3a1426', 0.2)
    }
    const v = {
      '--bg': bg, '--sf': sf, '--tx': tx, '--mu': P.mu, '--hair': P.hair, '--ac': ac, '--up': up, '--dn': dn,
      '--sf2': dark ? mix(bg, '#ffffff', 0.09) : mix('#ffffff', ac, 0.055),
      '--ac-soft': dark ? mix(bg, ac, 0.2) : mix('#ffffff', ac, 0.1),
      '--ac-ink': dark ? '#2a0715' : '#ffffff',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(58,20,38,.05), 0 10px 28px rgba(58,20,38,.075)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.1)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.62)' : 'rgba(40,12,26,.32)',
      '--other': P.other,
      '--shim': dark ? 'rgba(255,255,255,.06)' : 'rgba(58,20,38,.06)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const DAY = 86400
  const F = (o) => new Intl.DateTimeFormat(LOC, { timeZone: 'UTC', ...o })
  const fMDY = F({ month: 'short', day: 'numeric', year: 'numeric' })
  const fMD = F({ month: 'short', day: 'numeric' })
  const fMon = F({ month: 'short' })
  const cmp4 = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD', notation: 'compact', maximumSignificantDigits: 4 })
  const cmp3 = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD', notation: 'compact', maximumSignificantDigits: 3 })
  const px4 = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD', minimumFractionDigits: 4, maximumFractionDigits: 4 })
  const money = (v) => (Math.abs(v) >= 1e11 ? cmp4 : cmp3).format(v || 0)
  const pctF = (v, d = 1) => `${(v * 100).toFixed(d)}%`
  const sPct = (v, d = 1) => (v == null || !isFinite(v) ? '—' : Math.abs(v) < 0.5 * Math.pow(10, -d - 2) ? `${(0).toFixed(d)}%` : `${v > 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(d)}%`)
  const sMoney = (v) => (v == null || !isFinite(v) ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : '±'}${money(Math.abs(v))}`)
  const tone = (v) => (v > 0.0005 ? 'up' : v < -0.0005 ? 'dn' : 'flat')
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const num = (v) => { const n = +v; return isFinite(n) ? n : 0 }
  const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); if (m < 1) return 'just now'; if (m < 60) return `${m} min ago`; const h = Math.round(m / 60); if (h < 36) return `${h} h ago`; return `${Math.round(h / 24)} days ago` }
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5M4 13a8 8 0 0 0 14.6 4.5"/><path d="M5 3v4h4M19 21v-4h-4"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    star: '<path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/>',
    wifi: '<path d="M4 9.5a12 12 0 0 1 16 0M7 13a7.5 7.5 0 0 1 10 0M10.2 16.4a3 3 0 0 1 3.6 0"/><path d="M3 3l18 18"/>',
    flask: '<path d="M9.5 3.5h5M10.5 3.5v5.2L5.4 18a2 2 0 0 0 1.8 2.9h9.6a2 2 0 0 0 1.8-2.9l-5.1-9.3V3.5"/><path d="M7.6 14.5h8.8"/>',
    shield: '<path d="M12 3l7 3v5.5c0 4.4-3 8-7 9.5-4-1.5-7-5.1-7-9.5V6z"/><path d="M8.8 12.2l2.2 2.2 4.4-4.6"/>',
    alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4.4M12 17.2v.1"/>',
    chev: '<path d="M9 6l6 6-6 6"/>'
  }
  const MECH = { 'fiat-backed': 'Fiat-backed', 'crypto-backed': 'Crypto-backed', algorithmic: 'Algorithmic' }
  const PEGN = (p) => String(p || '').replace(/^pegged/, '') || 'USD'

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'sc-app'
  app.innerHTML = `
<style>
#root.scx{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.scx>#sc-app{overflow:hidden!important;min-height:0}
#sc-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#sc-app *{box-sizing:border-box}
#sc-app [hidden]{display:none!important}
#root #sc-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent;transition:transform .14s,background-color .2s,color .2s}
#root #sc-app svg,#root #sc-app canvas{max-height:none!important;max-width:none!important}
#root #sc-app :is(h1,h2,h3,p,label,li){overflow-wrap:normal}
#root #sc-app :is(.ib,.seg button,.chip,.cta,.ghost,.row,.mv,.more,.wbtn):active{transform:scale(.96)}
#sc-app .ic{width:20px;height:20px;flex:none}
#sc-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#sc-app .hd{display:flex;align-items:center;gap:10px;padding:2px 2px 0}
#sc-app .hd .t{flex:1;min-width:0}
#sc-app .eyebrow{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden;padding:3px 0 3px 3px;margin:-3px 0 -3px -3px}
#sc-app .eyebrow .dot{width:7px;height:7px;border-radius:50%;background:var(--up);box-shadow:0 0 0 3px color-mix(in srgb,var(--up) 22%,transparent);animation:sc-pulse 2.4s ease-in-out infinite}
#sc-app .eyebrow .dot.off{background:var(--mu);box-shadow:none;animation:none}
#sc-app h1{margin:2px 0 0;font-size:clamp(24px,7.4vw,30px);line-height:1.06;font-weight:850;letter-spacing:-.03em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root #sc-app .ib{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:var(--sf);color:var(--tx);box-shadow:var(--shadow);border:var(--border);flex:none}
#sc-app .ib.spin .ic{animation:sc-spin .8s linear infinite}
#sc-app .card{background:var(--sf);border-radius:22px;box-shadow:var(--shadow);border:var(--border);padding:16px;margin-top:12px;animation:sc-in .5s cubic-bezier(.2,.8,.2,1) both}
#sc-app.calm .card{animation:none}
#sc-app .card:nth-of-type(2){animation-delay:.05s}#sc-app .card:nth-of-type(3){animation-delay:.1s}#sc-app .card:nth-of-type(4){animation-delay:.15s}#sc-app .card:nth-of-type(5){animation-delay:.2s}
#sc-app .ct{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin:0 0 10px}
#sc-app .ct h2{margin:0;font-size:17px;font-weight:800;letter-spacing:-.015em;white-space:nowrap}
#sc-app .ct small{color:var(--mu);font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sc-app .lbl{font-size:12.5px;font-weight:700;color:var(--mu);letter-spacing:.01em}
/* hero */
#sc-app .hero{padding:18px 16px 16px;position:relative;overflow:hidden}
#sc-app .hero .big{font-size:clamp(40px,12.4vw,52px);font-weight:850;letter-spacing:-.045em;line-height:1;margin:6px 0 2px;white-space:nowrap}
#sc-app .hero .big .u{font-size:.5em;letter-spacing:-.02em;color:var(--mu);font-weight:750;margin-left:4px}
#sc-app .chg{display:flex;gap:6px;margin:12px 0 14px}
#sc-app .chg .c{flex:1;min-width:0;background:var(--sf2);border-radius:14px;padding:8px 10px}
#sc-app .chg .c b{display:block;font-size:15px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sc-app .chg .c span{font-size:11.5px;font-weight:700;color:var(--mu);white-space:nowrap}
#sc-app .up{color:var(--up)}#sc-app .dn{color:var(--dn)}#sc-app .flat{color:var(--mu)}
#sc-app .ribbon{display:flex;height:16px;border-radius:9px;overflow:hidden;gap:2px;background:var(--sf2)}
#sc-app .ribbon i{display:block;height:100%;flex:none;width:0;transition:width .9s cubic-bezier(.2,.8,.2,1)}
#sc-app .ribbon i:first-child{border-radius:9px 0 0 9px}#sc-app .ribbon i:last-child{border-radius:0 9px 9px 0}
#sc-app .rleg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px 8px;margin-top:12px}
#sc-app .rleg div{display:flex;align-items:center;gap:5px;min-width:0;font-size:clamp(12px,3.5vw,13px);font-weight:700;white-space:nowrap}
#sc-app .rleg div span{overflow:hidden;text-overflow:ellipsis}
#sc-app .rleg div em{font-style:normal;color:var(--mu);font-weight:650;margin-left:auto}
#sc-app .sw{width:10px;height:10px;border-radius:3px;flex:none}
/* segmented */
#sc-app .ctrls{display:flex;margin-bottom:12px}
#sc-app .ct .seg{margin:-4px 0}
#sc-app .seg.wide{flex:1}
#root #sc-app .seg.wide button{flex:1}
#sc-app .ct:has(.seg){align-items:center}
#sc-app .seg{display:flex;background:var(--sf2);border-radius:13px;padding:3px;gap:2px;flex:none}
#root #sc-app .seg button{height:34px;padding:0 11px;border-radius:10px;font-size:13.5px;font-weight:750;color:var(--mu)}
#root #sc-app .seg button[aria-pressed=true]{background:var(--sf);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#sc-app .rd{display:flex;justify-content:space-between;align-items:flex-end;gap:10px;min-height:44px;margin-bottom:6px}
#sc-app .rd .d{font-size:12.5px;font-weight:700;color:var(--mu);white-space:nowrap}
#sc-app .rd .v{font-size:22px;font-weight:850;letter-spacing:-.03em;white-space:nowrap}
#sc-app .rd .r{text-align:right;font-size:13px;font-weight:750;white-space:nowrap}
#sc-app .rd .r small{display:block;color:var(--mu);font-weight:650;font-size:11.5px}
#sc-app .cbox{position:relative;height:216px;margin:0 -4px;touch-action:pan-y}
#root #sc-app .cbox canvas{position:absolute;inset:0;width:100%!important;height:100%!important;display:block}
#sc-app .cmsg{position:absolute;inset:0;display:grid;place-items:center;text-align:center;font-size:13.5px;font-weight:650;color:var(--mu);padding:20px;pointer-events:none}
#sc-app .cmsg.act{pointer-events:auto}
#sc-app .leg{display:grid;grid-template-columns:1fr 1fr;gap:4px 14px;margin-top:10px}
#sc-app .leg div{display:flex;align-items:center;gap:7px;min-width:0;height:26px;font-size:13.5px;font-weight:700;white-space:nowrap}
#sc-app .leg div span{overflow:hidden;text-overflow:ellipsis}
#sc-app .leg div b{margin-left:auto;font-weight:800}
#sc-app .leg div em{font-style:normal;color:var(--mu);font-weight:650;font-size:12px;width:44px;text-align:right}
#sc-app .note{font-size:12.5px;color:var(--mu);font-weight:600;margin-top:10px;display:flex;align-items:center;gap:8px}
/* movers */
#sc-app .mvs{display:flex;flex-direction:column;gap:2px}
#root #sc-app .mv{display:grid;grid-template-columns:62px 1fr 74px;align-items:center;gap:8px;width:100%;height:36px;text-align:left;border-radius:10px}
#sc-app .mv .s{font-size:13.5px;font-weight:800;overflow:hidden;text-overflow:ellipsis}
#sc-app .mv .tr{position:relative;height:100%}
#sc-app .mv .tr:before{content:"";position:absolute;left:50%;top:6px;bottom:6px;width:1px;background:var(--hair)}
#sc-app .mv .tr i{position:absolute;top:50%;height:14px;margin-top:-7px;border-radius:5px;width:0;transition:width .8s cubic-bezier(.2,.8,.2,1)}
#sc-app .mv .tr i.p{left:50%;background:var(--up);border-radius:0 5px 5px 0}
#sc-app .mv .tr i.n{right:50%;background:var(--dn);border-radius:5px 0 0 5px}
#sc-app .mv .a{text-align:right;font-size:13.5px;font-weight:800}
#sc-app .axis{display:flex;justify-content:space-between;font-size:11.5px;font-weight:700;color:var(--mu);padding:4px 74px 0 70px}
/* peg check */
#sc-app .peg{display:flex;align-items:center;gap:12px}
#sc-app .peg .badge{width:48px;height:48px;border-radius:16px;display:grid;place-items:center;flex:none;background:color-mix(in srgb,var(--up) 14%,transparent);color:var(--up)}
#sc-app .peg .badge.w{background:color-mix(in srgb,#e8a33b 18%,transparent);color:#d18a1c}
#sc-app .peg .badge .ic{width:26px;height:26px}
#sc-app .peg b{font-size:16px;font-weight:800;display:block}
#sc-app .peg span{font-size:13px;color:var(--mu);font-weight:600}
#sc-app .offs{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}
#root #sc-app .chip{height:34px;padding:0 12px;border-radius:17px;background:var(--sf2);font-size:13px;font-weight:750;display:inline-flex;align-items:center;gap:6px}
#root #sc-app .chip[aria-pressed=true]{background:var(--tx);color:var(--bg)}
#sc-app .chip .dn{font-weight:800}
/* chains */
#sc-app .chs{display:flex;flex-direction:column;gap:9px}
#sc-app .ch{display:grid;grid-template-columns:112px 1fr 64px;align-items:center;gap:10px;font-size:13.5px;font-weight:700}
#sc-app .ch .n{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#sc-app .ch .b{height:10px;border-radius:5px;background:var(--sf2);overflow:hidden}
#sc-app .ch .b i{display:block;height:100%;width:0;border-radius:5px;background:var(--ac);transition:width .9s cubic-bezier(.2,.8,.2,1)}
#sc-app .ch .v{text-align:right;font-weight:800;white-space:nowrap}
/* list */
#root #sc-app .filters{max-width:none!important}
#sc-app .filters{display:flex;gap:6px;overflow-x:auto;margin:0 -16px 6px;padding:0 16px 4px;scrollbar-width:none;touch-action:pan-x pan-y}
#sc-app .filters::-webkit-scrollbar{display:none}
#sc-app .filters .chip{flex:none}
#sc-app .list{display:flex;flex-direction:column}
#root #sc-app .row{display:flex;align-items:center;gap:11px;width:100%;min-height:60px;padding:8px 2px;text-align:left;border-radius:0;border-bottom:1px solid var(--hair)}
#root #sc-app .row:last-child{border-bottom:0}
#sc-app .rk{width:20px;font-size:12px;font-weight:750;color:var(--mu);text-align:center;flex:none}
#sc-app .mono{width:38px;height:38px;border-radius:13px;display:grid;place-items:center;color:#fff;font-size:12.5px;font-weight:850;letter-spacing:-.02em;flex:none;text-shadow:0 1px 1px rgba(0,0,0,.18)}
#sc-app .row .nm{flex:1;min-width:0}
#sc-app .row .nm b{display:flex;align-items:center;gap:5px;font-size:15px;font-weight:800;white-space:nowrap;overflow:hidden}
#sc-app .row .nm b .ic{width:14px;height:14px;color:var(--ac);fill:var(--ac)}
#sc-app .row .nm span{display:block;font-size:12.5px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sc-app .row .vl{text-align:right;flex:none}
#sc-app .row .vl b{display:block;font-size:15px;font-weight:800;white-space:nowrap}
#sc-app .row .vl span{font-size:12.5px;font-weight:750;white-space:nowrap}
#sc-app .row .nm b .op{display:inline-block;flex:none;font-size:11px;font-weight:800;padding:1px 6px;border-radius:6px;background:color-mix(in srgb,#e8a33b 20%,transparent);color:#c27a10;margin-left:2px}
#root #sc-app .more{width:100%;height:46px;border-radius:14px;background:var(--sf2);font-weight:750;font-size:14.5px;margin-top:8px}
#sc-app .foot{text-align:center;color:var(--mu);font-size:12px;font-weight:600;margin:18px 8px 4px;line-height:1.5;white-space:normal}
/* banners / states */
#sc-app .banner{display:flex;align-items:center;gap:10px;margin-top:12px;padding:10px 10px 10px 14px;border-radius:16px;background:var(--ac-soft);font-size:13px;font-weight:650;white-space:normal}
#sc-app .banner span{flex:1;min-width:0}
#root #sc-app .ghost{height:36px;padding:0 12px;border-radius:12px;background:var(--sf);font-weight:800;font-size:13.5px;color:var(--ac);flex:none}
#root #sc-app .cta{height:48px;padding:0 20px;border-radius:15px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:15.5px}
#root #sc-app .cta.alt{background:var(--sf2);color:var(--tx)}
#sc-app .err{text-align:center;padding:28px 18px 22px}
#sc-app .err .ic{width:34px;height:34px;color:var(--ac)}
#sc-app .err h3{margin:10px 0 6px;font-size:18px;font-weight:800}
#sc-app .err p{margin:0 auto 18px;color:var(--mu);font-size:14px;max-width:290px;white-space:normal}
#sc-app .acts{display:flex;flex-direction:column;gap:8px;align-items:stretch;max-width:300px;margin:0 auto}
#sc-app .sk{border-radius:12px;background:linear-gradient(90deg,var(--shim) 0,color-mix(in srgb,var(--shim) 40%,transparent) 50%,var(--shim) 100%);background-size:200% 100%;animation:sc-shim 1.3s linear infinite}
/* sheet */
#sc-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .28s;z-index:20}
#sc-app .scrim.on{opacity:1}
#root #sc-app .sheet{position:absolute;left:0;right:0;bottom:0;z-index:21;max-width:none!important;max-height:88%!important;overflow:hidden!important;display:flex;flex-direction:column;background:var(--bg);border-radius:26px 26px 0 0;transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.85,.25,1);box-shadow:0 -10px 40px rgba(0,0,0,.2)}
#root #sc-app .sheet.on{transform:none}
#sc-app .sheet .grab{flex:none;padding:8px 16px 4px;touch-action:none}
#sc-app .sheet .grab:before{content:"";display:block;width:40px;height:5px;border-radius:3px;background:var(--hair);margin:0 auto 10px}
#sc-app .sheet .sh{display:flex;align-items:center;gap:12px}
#sc-app .sheet .sh .nm{flex:1;min-width:0}
#sc-app .sheet .sh .nm b{display:block;font-size:20px;font-weight:850;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sc-app .sheet .sh .nm span{font-size:13px;color:var(--mu);font-weight:650}
#sc-app .sheet .sb{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:6px 16px max(24px,env(safe-area-inset-bottom))}
#sc-app .sheet .card{animation:none}
#sc-app .kv{display:grid;grid-template-columns:1fr 1fr;gap:8px}
#sc-app .kv div{background:var(--sf);border:var(--border);box-shadow:var(--shadow);border-radius:16px;padding:10px 12px;min-width:0}
#sc-app .kv div b{display:block;font-size:16px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#sc-app .kv div b small{font-size:12.5px;font-weight:750}
#sc-app .kv div span{font-size:12px;font-weight:700;color:var(--mu)}
#sc-app .spark{position:relative;height:130px}
#root #sc-app .spark canvas{position:absolute;inset:0;width:100%!important;height:100%!important}
#root #sc-app .wbtn{width:100%;height:50px;border-radius:16px;background:var(--ac);color:var(--ac-ink);font-weight:800;font-size:15.5px;display:flex;align-items:center;justify-content:center;gap:8px;margin-top:14px}
#root #sc-app .wbtn.on{background:var(--sf2);color:var(--tx)}
#sc-app .wbtn .ic{fill:currentColor}
#sc-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));transform:translate(-50%,30px);opacity:0;z-index:30;background:var(--tx);color:var(--bg);font-size:13.5px;font-weight:700;padding:10px 16px;border-radius:14px;transition:transform .3s,opacity .3s;pointer-events:none;white-space:nowrap;max-width:calc(100% - 32px)!important;overflow:hidden;text-overflow:ellipsis}
#sc-app .toast.on{transform:translate(-50%,0);opacity:1}
#sc-app.sheet-open .toast{bottom:calc(max(24px,env(safe-area-inset-bottom)) + 76px)}
@keyframes sc-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes sc-shim{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes sc-spin{to{transform:rotate(360deg)}}
@keyframes sc-pulse{0%,100%{opacity:1}50%{opacity:.45}}
@media (prefers-reduced-motion:reduce){#sc-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll" id="sc-scroll"></div>
<div class="scrim" hidden></div>
<div class="sheet" role="dialog" aria-modal="true" aria-label="Stablecoin details" hidden><div class="grab"></div><div class="sb"></div></div>
<div class="toast" role="status"></div>`
  root.appendChild(app)
  const scroll = app.querySelector('.scroll')
  const scrim = app.querySelector('.scrim')
  const sheet = app.querySelector('.sheet')
  const toastEl = app.querySelector('.toast')
  applyVars()

  // ───────────────────────── one animation loop (idle when nothing moves) ─────────────────────────
  const tasks = new Set()
  let raf = 0
  const ease = (k) => 1 - Math.pow(1 - k, 3)
  function tick(now) {
    for (const t of [...tasks]) {
      const k = clamp((now - t.t0) / t.dur, 0, 1)
      try { t.fn(ease(k)) } catch {}
      if (k >= 1) tasks.delete(t)
    }
    raf = tasks.size && !ctx.paused && alive ? requestAnimationFrame(tick) : 0
  }
  function animate(dur, fn) {
    if (reduced || ctx.paused || document.hidden) { fn(1); return }
    const t = { t0: performance.now(), dur, fn }
    tasks.add(t)
    // headless / throttled frames: always land on the final value
    const safety = setTimeout(() => { safeties.delete(safety); if (tasks.has(t)) { tasks.delete(t); try { fn(1) } catch {} } }, dur + 300)
    safeties.add(safety)
    if (!raf) raf = requestAnimationFrame(tick)
  }
  const safeties = new Set()
  function flushTasks() {
    for (const t of [...tasks]) { tasks.delete(t); try { t.fn(1) } catch {} }
    for (const s of safeties) clearTimeout(s)
    safeties.clear()
    if (raf) cancelAnimationFrame(raf); raf = 0
  }

  let toastT = 0
  function toast(msg) {
    toastEl.textContent = msg
    toastEl.classList.add('on')
    clearTimeout(toastT)
    toastT = setTimeout(() => toastEl.classList.remove('on'), 2400)
  }

  // ───────────────────────── state ─────────────────────────
  const API = 'https://stablecoins.llama.fi'
  const URL_LIST = API + '/stablecoins?includePrices=true'
  const URL_TOTAL = API + '/stablecoincharts/all'
  const URL_CHAINS = API + '/stablecoinchains'
  const urlCoin = (id) => `${API}/stablecoincharts/all?stablecoin=${encodeURIComponent(id)}`
  const ST = ctx.state && typeof ctx.state === 'object' ? ctx.state : {}
  const prefs = {
    view: ST.view === 'share' ? 'share' : 'supply',
    range: ['90', '365', '1095', 'all'].includes(ST.range) ? ST.range : '365',
    filter: ['all', 'fiat-backed', 'crypto-backed', 'algorithmic', 'watch'].includes(ST.filter) ? ST.filter : 'all'
  }
  const save = (p) => { try { ctx.setState?.(p) } catch {} }
  let mode = 'loading' // loading | live | offline | sample | error
  let errMsg = ''
  let offlineAt = 0
  let offHero = null // { sum, c1, c7, c30 } from the snapshot: the cache keeps only 16 coins
  let updatedAt = 0
  let coins = []      // ranked by USD supply
  let total = []      // [[ts, usd]] ascending
  let totalState = 'idle'
  let stack = null    // { keys:[{id,sym,color}], vals: Float64Array[] aligned to total }
  let stackState = 'idle'
  let chains = []
  let shown = 25
  let scrubI = -1
  let reveal = 1
  const watch = new Map()
  const coinHist = new Map() // id -> [[ts, usd]] | 'loading' | Error
  let lastAttempt = 0
  let loadSeq = 0

  // ───────────────────────── network ─────────────────────────
  async function get(url, opt = {}) {
    const res = await ctx.data.http({ url, cacheSeconds: opt.cache ?? 900, timeoutMs: opt.timeout ?? 15000 })
    if (!res) throw new Error('No response from DefiLlama.')
    if (res.status < 200 || res.status >= 300) throw new Error(res.status === 429 ? 'DefiLlama is rate-limiting requests. Try again in a minute.' : `DefiLlama answered with status ${res.status}.`)
    let d = res.data
    if (d == null && res.text) { try { d = JSON.parse(res.text) } catch {} }
    if (d == null) throw new Error('DefiLlama sent a response the app could not read.')
    return d
  }
  const errText = (e) => String(e?.message || e || 'Unknown error').slice(0, 160)

  function parseList(d) {
    const arr = Array.isArray(d?.peggedAssets) ? d.peggedAssets : []
    const out = []
    for (const a of arr) {
      const peg = a.pegType || 'peggedUSD'
      const units = num(a.circulating?.[peg])
      let price = +a.price
      const priced = isFinite(price) && price > 0
      if (!priced) price = peg === 'peggedUSD' ? 1 : NaN
      if (!(units > 1) || !isFinite(price)) continue
      const prev = (o) => { const u = num(o?.[peg]); return u > 0 ? u : null }
      const p1 = prev(a.circulatingPrevDay), p7 = prev(a.circulatingPrevWeek), p30 = prev(a.circulatingPrevMonth)
      const ch = []
      for (const [n, v] of Object.entries(a.chainCirculating || {})) { const u = num(v?.current?.[peg]); if (u > 0) ch.push([n, u * price]) }
      ch.sort((x, y) => y[1] - x[1])
      let mech = String(a.pegMechanism || '').toLowerCase().replace('crytpo', 'crypto')
      if (!MECH[mech]) mech = 'other'
      out.push({
        id: String(a.id), name: String(a.name || a.symbol || '?'), sym: String(a.symbol || '?'), mech, peg,
        price: priced ? +a.price : null, usd: units * price,
        d1: p1 ? units / p1 - 1 : null, d7: p7 ? units / p7 - 1 : null, d30: p30 ? units / p30 - 1 : null,
        a30: p30 ? (units - p30) * price : null, a1: p1 ? (units - p1) * price : 0, a7: p7 ? (units - p7) * price : 0,
        chains: ch.slice(0, 6), nChains: ch.length
      })
    }
    out.sort((x, y) => y.usd - x.usd)
    return out
  }
  function seriesFrom(arr) {
    const out = []
    for (const r of Array.isArray(arr) ? arr : []) {
      const ts = +r.date
      const o = r.totalCirculatingUSD || {}
      let s = 0
      for (const k in o) s += num(o[k])
      if (ts > 0 && s > 0) out.push([ts, s])
    }
    out.sort((a, b) => a[0] - b[0])
    return out
  }

  async function load(manual) {
    const seq = ++loadSeq
    lastAttempt = Date.now()
    setSpin(true)
    if (mode !== 'live' && mode !== 'offline') { mode = 'loading'; paint() }
    const [rl, rt, rc] = await Promise.allSettled([
      get(URL_LIST, { cache: manual ? 60 : 900 }),
      get(URL_TOTAL, { cache: manual ? 300 : 1800, timeout: 20000 }),
      get(URL_CHAINS, { cache: manual ? 300 : 1800 })
    ])
    if (!alive || seq !== loadSeq) return
    setSpin(false)
    const wasLive = mode === 'live' && coins.length > 0
    const list = rl.status === 'fulfilled' ? parseList(rl.value) : []
    if (list.length) {
      coins = list
      mode = 'live'
      updatedAt = Date.now()
      const oldTotal = total, oldStack = stackState === 'ok' ? stack : null
      if (rt.status === 'fulfilled') { total = seriesFrom(rt.value); totalState = total.length > 1 ? 'ok' : 'error' } else if (!total.length) totalState = 'error'
      // DefiLlama's daily total lags the live list by a few hours: today's point is the live sum,
      // so the chart's "Latest" and the headline never disagree.
      const sumNow = coins.reduce((s, c) => s + c.usd, 0)
      if (totalState === 'ok' && Date.now() / 1000 - total[total.length - 1][0] < 2 * DAY) total[total.length - 1] = [total[total.length - 1][0], sumNow]
      if (rc.status === 'fulfilled') {
        chains = (Array.isArray(rc.value) ? rc.value : []).map((c) => { let s = 0; for (const k in c?.totalCirculatingUSD || {}) s += num(c.totalCirculatingUSD[k]); return [String(c?.name || '?'), s] }).filter((c) => c[1] > 0).sort((a, b) => b[1] - a[1])
      }
      // A refresh keeps the issuer bands on screen (re-aligned to the new days) while they reload.
      stack = oldStack && totalState === 'ok' ? realign(oldStack, oldTotal, total) : null
      stackState = stack ? 'ok' : 'idle'
      writeCache()
      paint(!wasLive || manual)
      if (totalState === 'ok') loadStack(seq, !!stack)
    } else {
      errMsg = rl.status === 'fulfilled' ? 'DefiLlama returned no stablecoins right now.' : errText(rl.reason)
      // Already showing live numbers: keep them rather than dropping to the smaller offline snapshot.
      if (wasLive) { if (manual) toast(`Couldn’t refresh · last update ${ago(updatedAt)}`); return }
      fallback()
    }
  }
  function realign(st, oldT, newT) {
    const at = new Map(oldT.map(([t], i) => [t, i]))
    const vals = st.vals.map((a) => {
      const b = new Float64Array(newT.length)
      for (let i = 0; i < newT.length; i++) { const j = at.get(newT[i][0]); b[i] = j != null ? a[j] : i ? b[i - 1] : 0 }
      return b
    })
    return { keys: st.keys, vals }
  }
  function fallback() {
    const c = ST.cache
    if (c && Array.isArray(c.coins) && c.coins.length && mode !== 'sample') {
      coins = c.coins.map((r) => ({ id: r[0], name: r[1], sym: r[2], mech: r[3], peg: r[4], usd: r[5], d1: r[6], d7: r[7], d30: r[8], price: r[9], a30: r[10], a1: 0, a7: 0, chains: [], nChains: 0 }))
      total = Array.isArray(c.total) ? c.total : []
      totalState = total.length > 1 ? 'ok' : 'error'
      stack = null; stackState = 'offline'; chains = []
      mode = 'offline'; offlineAt = c.at || 0
      const h = Array.isArray(c.hero) ? c.hero : null
      offHero = h ? { sum: num(h[0]), c1: h[1], c7: h[2], c30: h[3] } : null
      paint(true)
    } else if (mode !== 'sample') { mode = 'error'; paint() }
  }
  function writeCache() {
    const step = 7
    const tail = total.slice(-760)
    const wk = tail.filter((_, i) => i % step === 0 || i === tail.length - 1).slice(-110)
    const r = (v, d = 4) => (v == null ? null : +(+v).toFixed(d))
    const H = heroStats()
    ST.cache = { at: Date.now(), hero: [Math.round(H.sum), r(H.c1, 6), r(H.c7, 6), r(H.c30, 6)], coins: coins.slice(0, 16).map((c) => [c.id, c.name, c.sym, c.mech, c.peg, Math.round(c.usd), r(c.d1), r(c.d7), r(c.d30), r(c.price, 5), c.a30 == null ? null : Math.round(c.a30)]), total: wk.map(([t, v]) => [t, Math.round(v)]) }
    save({ cache: ST.cache })
  }

  // Top issuers (USD-pegged, so their history sums cleanly) for the stacked chart.
  async function loadStack(seq, quiet) {
    const top = coins.filter((c) => c.peg === 'peggedUSD').slice(0, 5)
    if (!top.length) return
    if (!quiet) { stackState = 'loading'; paintChart() }
    const res = await Promise.allSettled(top.map((c) => get(urlCoin(c.id), { cache: 3600, timeout: 20000 })))
    if (!alive || seq !== loadSeq) return
    if (res.some((r) => r.status !== 'fulfilled')) { if (!quiet) { stackState = 'error'; paintChart() } return }
    const idx = new Map(total.map(([t], i) => [t, i]))
    const vals = res.map((r) => {
      const s = seriesFrom(r.value)
      const a = new Float64Array(total.length)
      for (const [t, v] of s) { const i = idx.get(t); if (i != null) a[i] = v }
      // carry forward isolated gaps after launch
      let started = false
      for (let i = 0; i < a.length; i++) { if (a[i] > 0) started = true; else if (started && i > 0) a[i] = a[i - 1] }
      return a
    })
    // the coin's live figure for today keeps the last point honest (matches the list and headline)
    const last = total.length - 1
    if (last >= 0 && Date.now() / 1000 - total[last][0] < 2 * DAY) top.forEach((c, j) => { vals[j][last] = c.usd })
    const had = stackState === 'ok' && !!stack
    stack = { keys: top.map((c) => ({ id: c.id, sym: c.sym })), vals }
    stackState = 'ok'
    if (scrubbing) return
    paintChart(!had)
  }

  // ───────────────────────── sample preview (on-device, always bannered) ─────────────────────────
  function sampleData() {
    let s = 11
    const rnd = () => { s = (s * 9301 + 49297) % 233280; return s / 233280 }
    const end = Math.floor(Date.now() / 1000 / DAY) * DAY
    const n = 1500
    const defs = [['USDT', 'Tether', 'fiat-backed', 0.6, 1], ['USDC', 'USD Coin', 'fiat-backed', 0.27, 0.6], ['USDS', 'Sky Dollar', 'crypto-backed', 0.025, 0.15], ['DAI', 'Dai', 'crypto-backed', 0.03, 1.2], ['USDe', 'Ethena USDe', 'crypto-backed', 0.02, 0.1]]
    const tot = []; const vals = defs.map(() => new Float64Array(n))
    for (let i = 0; i < n; i++) {
      const k = i / (n - 1)
      const T = 1.2e11 + 1.6e11 * Math.pow(k, 1.6) + Math.sin(i / 40) * 4e9
      tot.push([end - (n - 1 - i) * DAY, T])
      defs.forEach((d, j) => {
        const born = d[4] < 1 ? 1 - d[4] : 0
        // a late issuer ramps in over ~6 weeks instead of appearing as a vertical cliff
        const w = k < born ? 0 : d[3] * Math.min(1, (k - born) * n / 45) * (1 + 0.08 * Math.sin(i / 90 + j)) * (j === 3 ? 1.6 - k : 1)
        vals[j][i] = Math.max(0, T * w)
      })
    }
    const list = defs.map((d, j) => ({ id: 's' + j, name: d[1], sym: d[0], mech: d[2], peg: 'peggedUSD', usd: vals[j][n - 1], price: 1 + (rnd() - 0.5) * 0.002, d1: (rnd() - 0.45) * 0.01, d7: (rnd() - 0.4) * 0.04, d30: (rnd() - 0.4) * 0.1, a1: 0, a7: 0, chains: [['Ethereum', vals[j][n - 1] * 0.55], ['Tron', vals[j][n - 1] * 0.25], ['Solana', vals[j][n - 1] * 0.1]], nChains: 3 }))
    list.forEach((c) => { c.a30 = c.usd * c.d30 / (1 + c.d30); c.a7 = c.usd * c.d7 / (1 + c.d7); c.a1 = c.usd * c.d1 / (1 + c.d1) })
    const rest = Math.max(3e9, tot[n - 1][1] - list.reduce((a, c) => a + c.usd, 0))
    // the long tail is split thin (each below the smallest charted issuer) so the five charted
    // issuers stay the top five everywhere, and the coins still add up to the chart's total
    const NATO = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliet', 'Kilo', 'Lima', 'Mike', 'Oscar', 'Papa', 'Romeo', 'Sierra', 'Tango', 'Victor', 'Zulu']
    const cap = 0.8 * Math.min(...list.map((c) => c.usd))
    let left = rest
    NATO.forEach((w, j) => {
      if (left < 5e7) return
      const usd = j === NATO.length - 1 ? left : Math.min(cap, left * 0.2)
      left -= usd
      const nm = `${w} ${['Dollar', 'USD', 'Cash'][j % 3]}`
      list.push({ id: 'x' + j, name: nm, sym: w.slice(0, 3).toUpperCase() + 'D', mech: j === 2 ? 'algorithmic' : j % 2 ? 'fiat-backed' : 'crypto-backed', peg: 'peggedUSD', usd, price: j === 2 ? 0.982 : 1 + ((j % 5) - 2) * 0.0004, d1: 0.001 * ((j % 5) - 2), d7: 0.012 * (2 - (j % 5)), d30: 0.05 - 0.02 * (j % 6), a1: 0, a7: 0, a30: usd * (0.05 - 0.02 * (j % 6)), chains: [['Ethereum', usd * 0.7]], nChains: 1 })
    })
    coins = list.sort((a, b) => b.usd - a.usd)
    total = tot; totalState = 'ok'
    // bands in today's size order, like the live chart, so they line up with the ribbon above
    const ord = defs.map((_, j) => j).sort((a, b) => vals[b][n - 1] - vals[a][n - 1])
    stack = { keys: ord.map((j) => ({ id: 's' + j, sym: defs[j][0] })), vals: ord.map((j) => vals[j]) }; stackState = 'ok'
    chains = [['Ethereum', 1.6e11], ['Tron', 7.5e10], ['Solana', 1.4e10], ['BSC', 1.1e10], ['Arbitrum', 5e9]]
    updatedAt = Date.now()
  }

  // ───────────────────────── watchlist (ctx.store) ─────────────────────────
  async function loadWatch() {
    try {
      const rows = await ctx.store.list()
      for (const r of Array.isArray(rows) ? rows : []) {
        if (typeof r?.key === 'string' && r.key.startsWith('watch:') && r.value) watch.set(r.key.slice(6), r.value)
      }
      if (mode === 'live' || mode === 'offline' || mode === 'sample') paintList()
    } catch { /* watchlist is optional; live data still shows */ }
  }
  const sampleWatch = new Set() // stars set during the sample preview: on-device only, never saved
  async function toggleWatch(c) {
    const on = watch.has(c.id)
    if (on) watch.delete(c.id); else watch.set(c.id, { id: c.id, sym: c.sym, at: Date.now() })
    paintList(); paintSheetWatch(c)
    if (mode === 'sample') {
      if (on) sampleWatch.delete(c.id); else sampleWatch.add(c.id)
      toast(on ? `${c.sym} removed · preview only` : `Watching ${c.sym} · preview only`)
      return
    }
    try {
      if (on) await ctx.store.delete('watch:' + c.id)
      else await ctx.store.put('watch:' + c.id, { id: c.id, sym: c.sym, at: Date.now() })
      toast(on ? `${c.sym} removed from your watchlist` : `Watching ${c.sym}`)
    } catch (e) {
      if (on) watch.set(c.id, { id: c.id, sym: c.sym, at: Date.now() }); else watch.delete(c.id)
      paintList(); paintSheetWatch(c)
      toast('Couldn’t save — check your connection')
    }
  }

  // ───────────────────────── painting ─────────────────────────
  let spinning = false
  function setSpin(on) { spinning = on; const b = app.querySelector('[data-act=refresh]'); if (b) b.classList.toggle('spin', on) }
  const header = () => {
    const eb = mode === 'sample' ? 'Sample preview' : mode === 'offline' ? 'Offline' : mode === 'live' ? 'Live · DefiLlama' : mode === 'loading' ? 'Loading · DefiLlama' : 'DefiLlama'
    return `<div class="hd"><div class="t"><div class="eyebrow"><span class="dot ${mode === 'live' ? '' : 'off'}"></span>${eb}</div><h1>Stablecoin Supply</h1></div>
<button class="ib ${spinning ? 'spin' : ''}" data-act="refresh" aria-label="Refresh">${ic(I.refresh)}</button></div>`
  }
  function skeleton() {
    scroll.innerHTML = header() + `<div class="card hero" aria-busy="true"><div class="sk" style="height:13px;width:90px"></div><div class="sk" style="height:46px;width:70%;margin-top:12px;border-radius:14px"></div>
<div class="chg">${'<div class="c sk" style="height:48px"></div>'.repeat(3)}</div><div class="sk" style="height:16px;border-radius:9px"></div>
<div class="rleg">${'<div class="sk" style="height:14px"></div>'.repeat(6)}</div></div>
<div class="card"><div class="sk" style="height:18px;width:140px"></div><div class="sk" style="height:216px;margin-top:14px;border-radius:16px"></div></div>`
  }
  function errorView() {
    scroll.innerHTML = header() + `<div class="card err">${ic(I.wifi)}<h3>Couldn’t reach DefiLlama</h3><p>${esc(errMsg || 'The stablecoin data did not load.')}</p>
<div class="acts"><button class="cta" data-act="retry">Retry</button><button class="cta alt" data-act="sample">Preview with sample data</button></div></div>`
  }

  // Headline total and its 1D / 7D / 30D change. Offline, the full-market figures come from the
  // snapshot (16 cached coins would understate the total); an old snapshot without them shows "—".
  function heroStats() {
    if (mode === 'offline') return offHero || { sum: coins.reduce((s, c) => s + c.usd, 0), c1: null, c7: null, c30: null }
    const sum = coins.reduce((s, c) => s + c.usd, 0)
    const back = (k) => coins.reduce((s, c) => s + (c.usd - (c[k] || 0)), 0)
    const ch = (a) => (a > 0 ? sum / a - 1 : null)
    return { sum, c1: ch(back('a1')), c7: ch(back('a7')), c30: ch(back('a30')) }
  }
  function paint(fresh) {
    if (!alive) return
    if (mode === 'loading') return skeleton()
    if (mode === 'error') return errorView()
    // a background refresh or theme swap repaints in place: no card fade-in, no count-up
    app.classList.toggle('calm', !fresh)
    const H = heroStats()
    const sumNow = H.sum
    const banner = mode === 'sample'
      ? `<div class="banner">${ic(I.flask)}<span><b>Sample data — not live.</b> Generated on your device to preview the app.</span><button class="ghost" data-act="exit-sample">Go live</button></div>`
      : mode === 'offline'
        ? `<div class="banner">${ic(I.wifi)}<span>Offline — showing the snapshot saved ${esc(ago(offlineAt))}.</span><button class="ghost" data-act="retry">Retry</button></div>`
        : ''
    const top = coins.slice(0, 5)
    const rest = Math.max(0, sumNow - top.reduce((s, c) => s + c.usd, 0))
    const segs = top.map((c) => ({ sym: c.sym, v: c.usd, col: coinColor(c.sym) })).concat([{ sym: 'Others', v: rest, col: P.other }])
    const chip = (lbl, v) => `<div class="c"><b class="${v == null ? 'flat' : tone(v)}">${sPct(v, 2)}</b><span>${lbl}</span></div>`
    scroll.innerHTML = header() + banner + `
<section class="card hero"><div class="lbl">Total stablecoin supply</div>
<div class="big" data-big>${money(sumNow)}</div>
<div class="chg">${chip('24 hours', H.c1)}${chip('7 days', H.c7)}${chip('30 days', H.c30)}</div>
<div class="ribbon" role="img" aria-label="Market share by issuer">${segs.map((s) => `<i style="background:${s.col}" data-w="${(s.v / sumNow * 100).toFixed(2)}"></i>`).join('')}</div>
<div class="rleg">${segs.map((s) => `<div><i class="sw" style="background:${s.col}"></i><span>${esc(s.sym)}</span><em>${pctF(s.v / sumNow, s.v / sumNow < 0.1 ? 1 : 0)}</em></div>`).join('')}</div></section>
<section class="card chartcard"><div class="ct"><h2>Over time</h2><div class="seg" role="group" aria-label="View">${[['supply', 'Supply'], ['share', 'Share']].map(([k, l]) => `<button data-view="${k}" aria-pressed="${prefs.view === k}">${l}</button>`).join('')}</div></div>
<div class="ctrls"><div class="seg wide" role="group" aria-label="Range">${[['90', '90D'], ['365', '1Y'], ['1095', '3Y'], ['all', 'All']].map(([k, l]) => `<button data-range="${k}" aria-pressed="${prefs.range === k}">${l}</button>`).join('')}</div></div>
<div class="rd" data-rd></div>
<div class="cbox"><canvas aria-label="Stablecoin supply chart"></canvas><div class="cmsg" hidden></div></div>
<div class="leg" data-leg></div><div data-cnote></div></section>
${moversCard()}${pegCard()}${chainsCard(sumNow)}
<section class="card listcard"><div class="ct"><h2>All stablecoins</h2><small>${coins.length} tracked</small></div>
<div class="filters" data-filters></div><div class="list" data-list></div></section>
<div class="foot">Data: DefiLlama stablecoins · supply in US dollars at market price${updatedAt && mode === 'live' ? ` · updated ${esc(ago(updatedAt))}` : ''}.<br>Tap any coin for its own curve and chains.</div>`
    // hero number + bars
    const big = app.querySelector('[data-big]')
    const from = fresh && !reduced ? sumNow * 0.94 : sumNow
    animate(fresh ? 800 : 1, (k) => { big.textContent = money(from + (sumNow - from) * k) })
    if (!fresh) growBars()
    else { requestAnimationFrame(() => setTimeout(growBars, 30)); setTimeout(growBars, 120) }
    paintChart(fresh)
    paintList()
  }
  function growBars() {
    app.querySelectorAll('[data-w]').forEach((el) => { el.style.width = `calc(${el.dataset.w}% - 2px)` })
    app.querySelectorAll('[data-bw]').forEach((el) => { el.style.width = el.dataset.bw + '%' })
  }

  function moversCard() {
    const pool = coins.filter((c) => c.usd > 1e8 && c.a30 != null && isFinite(c.a30))
    if (pool.length < 3) return ''
    const ups = pool.filter((c) => c.a30 > 0).sort((a, b) => b.a30 - a.a30).slice(0, 4)
    const dns = pool.filter((c) => c.a30 < 0).sort((a, b) => a.a30 - b.a30).slice(0, 3)
    const rows = ups.concat(dns.reverse())
    if (!rows.length) return ''
    const max = Math.max(...rows.map((c) => Math.abs(c.a30)))
    return `<section class="card"><div class="ct"><h2>Minted &amp; burned</h2><small>last 30 days</small></div><div class="mvs">${rows.map((c) => `<button class="mv" data-coin="${esc(c.id)}"><span class="s">${esc(c.sym)}</span><span class="tr"><i class="${c.a30 > 0 ? 'p' : 'n'}" data-bw="${(Math.abs(c.a30) / max * 50).toFixed(2)}"></i></span><span class="a ${c.a30 > 0 ? 'up' : 'dn'}">${sMoney(c.a30)}</span></button>`).join('')}</div>
<div class="axis"><span>Burned</span><span>Minted</span></div></section>`
  }
  function pegCard() {
    const pool = coins.filter((c) => c.peg === 'peggedUSD' && c.price != null).slice(0, 50)
    if (pool.length < 5) return ''
    const off = pool.filter((c) => Math.abs(c.price - 1) >= 0.005).sort((a, b) => Math.abs(b.price - 1) - Math.abs(a.price - 1))
    const ok = pool.length - off.length
    return `<section class="card"><div class="ct"><h2>Peg check</h2><small>top ${pool.length} dollar coins</small></div>
<div class="peg"><div class="badge ${off.length ? 'w' : ''}">${ic(off.length ? I.alert : I.shield)}</div><div><b>${ok} of ${pool.length} within ±0.5% of $1</b><span>${off.length ? `${off.length} trading off peg right now` : 'Every major dollar coin is holding its peg.'}</span></div></div>
${off.length ? `<div class="offs">${off.slice(0, 6).map((c) => `<button class="chip" data-coin="${esc(c.id)}">${esc(c.sym)} <span class="${c.price < 1 ? 'dn' : 'up'}">${px4.format(c.price)}</span></button>`).join('')}</div>` : ''}</section>`
  }
  function chainsCard(sumNow) {
    if (!chains.length) return ''
    const top = chains.slice(0, 7)
    const all = chains.reduce((s, c) => s + c[1], 0) || sumNow
    const max = top[0][1]
    return `<section class="card"><div class="ct"><h2>Where it lives</h2><small>${chains.length} chains</small></div><div class="chs">${top.map(([n, v]) => `<div class="ch"><span class="n">${esc(n)}</span><span class="b"><i data-bw="${(v / max * 100).toFixed(2)}"></i></span><span class="v">${money(v)}</span></div>`).join('')}</div>
<div class="note">${esc(top[0][0])} holds ${pctF(top[0][1] / all, 0)} of all stablecoins.</div></section>`
  }

  function paintList() {
    const fl = app.querySelector('[data-filters]'), li = app.querySelector('[data-list]')
    if (!fl || !li) return
    // count only watched coins present in this list (a delisted or off-snapshot coin is not "watching")
    const wn = coins.reduce((s, c) => s + (watch.has(c.id) ? 1 : 0), 0)
    if (prefs.filter === 'watch' && !wn) prefs.filter = 'all'
    const F = [['all', 'All'], ...(wn ? [['watch', `★ Watching ${wn}`]] : []), ['fiat-backed', 'Fiat-backed'], ['crypto-backed', 'Crypto-backed'], ['algorithmic', 'Algorithmic']]
    fl.innerHTML = F.map(([k, l]) => `<button class="chip" data-filter="${k}" aria-pressed="${prefs.filter === k}">${esc(l)}</button>`).join('')
    const rankOf = new Map(coins.map((c, i) => [c.id, i + 1]))
    const rows = coins.filter((c) => prefs.filter === 'all' || (prefs.filter === 'watch' ? watch.has(c.id) : c.mech === prefs.filter))
    if (!rows.length) { li.innerHTML = `<div class="note" style="justify-content:center;padding:18px 0">No coins in this group right now.</div>`; return }
    li.innerHTML = rows.slice(0, shown).map((c) => {
      const offPeg = c.peg === 'peggedUSD' && c.price != null && Math.abs(c.price - 1) >= 0.005
      const sub = `${MECH[c.mech] || 'Other'}${c.peg !== 'peggedUSD' ? ` · ${PEGN(c.peg)} peg` : ''}`
      return `<button class="row" data-coin="${esc(c.id)}"><span class="rk">${rankOf.get(c.id)}</span>${mono(c)}<span class="nm"><b>${esc(c.sym)}${watch.has(c.id) ? ic(I.star) : ''}${offPeg ? `<span class="op">${px4.format(c.price)}</span>` : ''}</b><span>${esc(c.name)} · ${sub}</span></span><span class="vl"><b>${money(c.usd)}</b><span class="${tone(c.d7)}">${sPct(c.d7)} 7d</span></span></button>`
    }).join('') + (rows.length > shown ? `<button class="more" data-act="more">Show ${Math.min(25, rows.length - shown)} more</button>` : '')
  }
  const monoTxt = (sym) => { const s = String(sym).replace(/[^A-Za-z0-9]/g, ''); if (s.length <= 4) return s || '?'; const r = s.replace(/usd/i, ''); return r.length >= 1 && r.length <= 3 ? r : s.slice(0, 3) }
  const mono = (c, size) => { const s = monoTxt(c.sym); return `<span class="mono" style="background:${coinColor(c.sym)};${size ? `width:${size}px;height:${size}px;border-radius:${size / 3}px;font-size:${size / 3.2}px` : ''}${s.length > 3 ? ';font-size:10.5px' : ''}">${esc(s)}</span>` }

  // ───────────────────────── stacked chart ─────────────────────────
  let view = null // computed window for drawing + scrub
  function windowData() {
    if (totalState !== 'ok' || total.length < 2) return null
    const lastT = total[total.length - 1][0]
    // DefiLlama's per-issuer coverage is patchy before ~2020, so "All" starts once supply passes $5B.
    let i0 = prefs.range === 'all' ? total.findIndex((r) => r[1] >= 5e9) : total.findIndex((r) => r[0] >= lastT - (+prefs.range) * DAY)
    if (i0 < 0 || i0 > total.length - 2) i0 = 0
    const n = total.length - i0
    const step = Math.max(1, Math.ceil(n / 180))
    const idx = []
    for (let i = total.length - 1; i >= i0; i -= step) idx.push(i)
    idx.reverse()
    const hasStack = stackState === 'ok' && stack
    const bands = hasStack ? stack.keys.map((k, j) => ({ sym: k.sym, id: k.id, col: coinColor(k.sym), v: idx.map((i) => stack.vals[j][i]) })) : []
    const tot = idx.map((i) => total[i][1])
    if (hasStack) bands.push({ sym: 'Others', id: '', col: P.other, v: tot.map((t, x) => Math.max(0, t - bands.reduce((s, b) => s + b.v[x], 0))) })
    else bands.push({ sym: 'Total', id: '', col: P.ac, v: tot })
    return { ts: idx.map((i) => total[i][0]), tot, bands, hasStack }
  }
  const nice = (m) => { const e = Math.pow(10, Math.floor(Math.log10(m))); const f = m / e; return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((x) => f <= x) || 10) * e }

  function paintChart(fresh) {
    const card = app.querySelector('.chartcard')
    if (!card) return
    view = windowData()
    const msg = card.querySelector('.cmsg')
    const note = card.querySelector('[data-cnote]')
    msg.hidden = true; msg.classList.remove('act')
    if (!view) {
      msg.hidden = false
      msg.innerHTML = totalState === 'error' ? `<div>Couldn’t load the supply history.<br><button class="ghost" style="margin-top:12px" data-act="retry">Retry</button></div>` : 'Loading history…'
      if (totalState === 'error') msg.classList.add('act')
      card.querySelector('[data-rd]').innerHTML = ''
      card.querySelector('[data-leg]').innerHTML = ''
      drawChart()
      return
    }
    note.innerHTML = stackState === 'loading' ? `<div class="note"><span class="sk" style="width:14px;height:14px;border-radius:7px"></span>Loading the issuer breakdown…</div>`
      : stackState === 'error' ? `<div class="note">Issuer breakdown unavailable. <button class="ghost" data-act="retry-stack">Retry</button></div>`
        : stackState === 'offline' ? `<div class="note">Offline snapshot — issuer breakdown returns when you’re back online.</div>` : ''
    if (!view.hasStack && prefs.view === 'share') { msg.hidden = false; msg.textContent = stackState === 'loading' ? 'Loading market share…' : 'Market share needs the issuer breakdown.' }
    scrubI = -1
    readout()
    if (fresh && !reduced) { reveal = 0; animate(750, (k) => { reveal = k; drawChart() }) } else { reveal = 1; drawChart() }
  }
  function readout() {
    const card = app.querySelector('.chartcard')
    if (!card || !view) return
    const i = scrubI >= 0 ? scrubI : view.ts.length - 1
    const t = view.tot[i]
    const first = view.tot[0]
    const share = prefs.view === 'share' && view.hasStack
    const dLbl = scrubI >= 0 ? esc(fMDY.format(new Date(view.ts[i] * 1000))) : 'Latest · ' + esc(fMD.format(new Date(view.ts[i] * 1000)))
    const since = `<small>since ${esc(fMDY.format(new Date(view.ts[0] * 1000)))}</small>`
    if (share) {
      // Share view: read out the leader's dominance and how many points it gained or lost.
      const L = view.bands[0], s1 = L.v[i] / (t || 1), s0 = L.v[0] / (first || 1), dp = (s1 - s0) * 100
      card.querySelector('[data-rd]').innerHTML = `<div><div class="d">${dLbl}</div><div class="v">${esc(L.sym)} ${pctF(s1)}</div></div>
<div class="r"><span class="${tone(dp / 100)}">${dp > 0.05 ? '+' : dp < -0.05 ? '−' : ''}${Math.abs(dp).toFixed(1)} pts</span>${since}</div>`
    } else {
      card.querySelector('[data-rd]').innerHTML = `<div><div class="d">${dLbl}</div><div class="v">${money(t)}</div></div>
<div class="r"><span class="${tone(t / first - 1)}">${sMoney(t - first)} · ${sPct(t / first - 1)}</span>${since}</div>`
    }
    const order = view.bands.slice()
    card.querySelector('[data-leg]').innerHTML = order.map((bd) => `<div${bd.id ? ` data-coin="${esc(bd.id)}"` : ''}><i class="sw" style="background:${bd.col}"></i><span>${esc(bd.sym)}</span><b>${share ? pctF(bd.v[i] / (t || 1)) : money(bd.v[i])}</b></div>`).join('')
  }
  function drawChart() {
    const card = app.querySelector('.chartcard')
    if (!card) return
    const cv = card.querySelector('canvas')
    const box = cv.parentElement
    const W = box.clientWidth, H = box.clientHeight
    if (!W || !H) return
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr) }
    const g = cv.getContext('2d')
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, W, H)
    const padL = 4, padR = 46, padT = 6, padB = 22
    const cw = W - padL - padR, ch = H - padT - padB
    if (!view) {
      g.strokeStyle = P.grid; g.lineWidth = 1
      for (let k = 0; k <= 3; k++) { const y = padT + ch * k / 3; g.beginPath(); g.moveTo(padL, y + 0.5); g.lineTo(padL + cw, y + 0.5); g.stroke() }
      return
    }
    const share = prefs.view === 'share' && view.hasStack
    const n = view.ts.length
    let max = 1, steps = 4
    if (!share) {
      // pick the 3–6 step grid that hugs the data best (a fixed 4-step grid left a quarter empty)
      const top = Math.max(...view.tot) * 1.03
      max = Infinity
      for (const s of [3, 4, 5, 6]) { const st = nice(top / s), k = Math.max(2, Math.ceil(top / st)); if (st * k < max - 1e-6) { max = st * k; steps = k } }
    }
    const X = (i) => padL + (n === 1 ? cw : cw * i / (n - 1))
    const Y = (v) => padT + ch - ch * clamp(v / max, 0, 1)
    // grid + y labels
    g.font = '600 10.5px -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif'
    g.textBaseline = 'middle'; g.textAlign = 'left'
    for (let k = 0; k <= steps; k++) {
      const v = max * k / steps, y = Math.round(Y(v)) + 0.5
      g.strokeStyle = P.grid; g.lineWidth = 1; g.beginPath(); g.moveTo(padL, y); g.lineTo(padL + cw, y); g.stroke()
      g.fillStyle = P.mu
      g.fillText(share ? `${Math.round(v * 100)}%` : v === 0 ? '$0' : money(v).replace(/\.\d+(?=[KMBT])/, ''), padL + cw + 6, y)
    }
    // x labels
    g.textBaseline = 'alphabetic'
    // ticks sit on real calendar boundaries (Jan 1 / month starts) so the spacing tells the truth
    const t0 = view.ts[0], t1 = view.ts[n - 1]
    const spanDays = (t1 - t0) / DAY
    const XT = (t) => padL + (t1 > t0 ? cw * (t - t0) / (t1 - t0) : cw)
    const tk = []
    if (spanDays <= 120) {
      for (let k = 0; k < 4; k++) { const i = Math.round((n - 1) * (k + 0.5) / 4); tk.push([X(i), fMD.format(new Date(view.ts[i] * 1000))]) }
    } else if (spanDays <= 800) {
      const d0 = new Date(t0 * 1000), d1 = new Date(t1 * 1000)
      const m0 = d0.getUTCFullYear() * 12 + d0.getUTCMonth() + 1, m1 = d1.getUTCFullYear() * 12 + d1.getUTCMonth()
      const stepM = Math.max(1, Math.ceil((m1 - m0 + 1) / 4))
      const mk = (m) => { const d = new Date(Date.UTC(Math.floor(m / 12), m % 12, 1)); return [XT(d.getTime() / 1000), `${fMon.format(d)} ’${String(d.getUTCFullYear()).slice(2)}`] }
      // start on the month offset that keeps the most labels clear of the edges
      let best = []
      for (let o = 0; o < stepM; o++) {
        const row = []
        for (let m = m0 + o; m <= m1; m += stepM) { const t = mk(m); if (t[0] > padL + 24 && t[0] < padL + cw - 24) row.push(t) }
        if (row.length > best.length) best = row
      }
      tk.push(...best)
    } else {
      const y0 = new Date(t0 * 1000).getUTCFullYear() + 1, y1 = new Date(t1 * 1000).getUTCFullYear()
      const stepY = Math.max(1, Math.ceil((y1 - y0 + 1) / 4))
      for (let y = y0; y <= y1; y += stepY) tk.push([XT(Date.UTC(y, 0, 1) / 1000), String(y)])
    }
    g.fillStyle = P.mu; g.textAlign = 'center'
    for (const [x, lbl] of tk) {
      const hw = g.measureText(lbl).width / 2
      if (x - hw < padL - 2 || x + hw > padL + cw + 2) continue
      g.fillText(lbl, x, H - 6)
      g.fillRect(Math.round(x), padT + ch, 1, 4)
    }
    // stacked bands
    g.save()
    g.beginPath(); g.rect(padL, 0, cw * reveal + 1, H); g.clip()
    const base = new Float64Array(n)
    const denom = view.tot.map((t) => t || 1)
    view.bands.forEach((bd) => {
      const lo = Float64Array.from(base)
      for (let i = 0; i < n; i++) base[i] += share ? bd.v[i] / denom[i] : bd.v[i]
      g.beginPath()
      for (let i = 0; i < n; i++) { const x = X(i), y = Y(base[i]); i ? g.lineTo(x, y) : g.moveTo(x, y) }
      for (let i = n - 1; i >= 0; i--) g.lineTo(X(i), Y(lo[i]))
      g.closePath()
      if (view.hasStack) { g.fillStyle = rgba(bd.col, dark ? 0.86 : 0.9); g.fill() }
      else {
        const gr = g.createLinearGradient(0, padT, 0, padT + ch)
        gr.addColorStop(0, rgba(bd.col, 0.32)); gr.addColorStop(1, rgba(bd.col, 0.02))
        g.fillStyle = gr; g.fill()
      }
      g.beginPath()
      for (let i = 0; i < n; i++) { const x = X(i), y = Y(base[i]); i ? g.lineTo(x, y) : g.moveTo(x, y) }
      g.strokeStyle = view.hasStack ? rgba(P.sf, 0.9) : bd.col; g.lineWidth = view.hasStack ? 1 : 2.2; g.lineJoin = 'round'; g.stroke()
    })
    g.restore()
    // scrub
    if (scrubI >= 0) {
      const x = Math.round(X(scrubI)) + 0.5
      g.strokeStyle = P.tx; g.lineWidth = 1.2; g.setLineDash([3, 3])
      g.beginPath(); g.moveTo(x, padT); g.lineTo(x, padT + ch); g.stroke(); g.setLineDash([])
      let acc = 0
      view.bands.forEach((bd) => {
        acc += share ? bd.v[scrubI] / denom[scrubI] : bd.v[scrubI]
        g.beginPath(); g.arc(x, Y(acc), 3.6, 0, Math.PI * 2)
        g.fillStyle = P.sf; g.fill(); g.lineWidth = 2; g.strokeStyle = bd.col; g.stroke()
      })
    }
  }
  // scrub with a finger (horizontal); vertical swipes still scroll the page (touch-action: pan-y)
  let scrubbing = false
  function scrubAt(e) {
    if (!view) return
    const cv = app.querySelector('.cbox canvas'); const r = cv.getBoundingClientRect()
    const cw = r.width - 4 - 46
    const i = clamp(Math.round((e.clientX - r.left - 4) / cw * (view.ts.length - 1)), 0, view.ts.length - 1)
    if (i !== scrubI) { scrubI = i; drawChart(); readout() }
  }
  const onDown = (e) => { if (!e.target.closest?.('.cbox canvas') || !view) return; scrubbing = true; try { e.target.setPointerCapture(e.pointerId) } catch {} scrubAt(e) }
  const onMove = (e) => { if (scrubbing) scrubAt(e) }
  const onUp = () => { if (!scrubbing) return; scrubbing = false; paintChart(false) }
  app.addEventListener('pointerdown', onDown)
  app.addEventListener('pointermove', onMove)
  app.addEventListener('pointerup', onUp)
  app.addEventListener('pointercancel', onUp)

  // ───────────────────────── coin sheet ─────────────────────────
  let sheetCoin = null
  function openSheet(id) {
    const c = coins.find((x) => x.id === id)
    if (!c) return
    sheetCoin = c
    const sumNow = heroStats().sum
    const rank = coins.indexOf(c) + 1
    const offPeg = c.peg === 'peggedUSD' && c.price != null && Math.abs(c.price - 1) >= 0.005
    sheet.querySelector('.grab').innerHTML = `<div class="sh">${mono(c, 46)}<div class="nm"><b>${esc(c.name)}</b><span>${esc(c.sym)} · #${rank} · ${esc(MECH[c.mech] || 'Other')}</span></div><button class="ib" data-act="close" aria-label="Close">${ic(I.x)}</button></div>`
    const chs = c.chains.length ? `<div class="card"><div class="ct"><h2>Top chains</h2><small>${c.nChains} chain${c.nChains === 1 ? '' : 's'}</small></div><div class="chs">${c.chains.map(([n, v]) => `<div class="ch"><span class="n">${esc(n)}</span><span class="b"><i style="background:${coinColor(c.sym)}" data-bw="${(v / c.chains[0][1] * 100).toFixed(2)}"></i></span><span class="v">${money(v)}</span></div>`).join('')}</div></div>` : ''
    sheet.querySelector('.sb').innerHTML = `
<div class="kv"><div><b>${money(c.usd)}</b><span>Supply</span></div><div><b>${pctF(c.usd / (sumNow || 1), c.usd / sumNow < 0.01 ? 2 : 1)}</b><span>Of all stablecoins</span></div>
<div><b class="${tone(c.d7)}">${sPct(c.d7, 2)}</b><span>7-day change</span></div><div><b class="${tone(c.d30)}">${sPct(c.d30, 2)} <small>${sMoney(c.a30)}</small></b><span>30-day change</span></div>
<div><b class="${offPeg ? 'dn' : ''}">${c.price != null ? px4.format(c.price) : '—'}</b><span>${c.peg === 'peggedUSD' ? (offPeg ? 'Off its $1 peg' : 'Price · on peg') : `Price · ${esc(PEGN(c.peg))} peg`}</span></div><div><b class="${tone(c.d1)}">${sPct(c.d1, 2)}</b><span>24-hour change</span></div></div>
<div class="card"><div class="ct"><h2>Supply, 1 year</h2><small data-sp></small></div><div class="spark"><canvas aria-label="${esc(c.sym)} supply chart"></canvas><div class="cmsg" hidden></div></div></div>
${chs}
<button class="wbtn ${watch.has(c.id) ? 'on' : ''}" data-act="watch">${ic(I.star)}<span>${watch.has(c.id) ? 'Watching' : 'Add to watchlist'}</span></button>`
    sheet.hidden = false; scrim.hidden = false
    sheet.style.transform = ''
    app.classList.add('sheet-open')
    requestAnimationFrame(() => { sheet.classList.add('on'); scrim.classList.add('on') })
    setTimeout(() => { sheet.classList.add('on'); scrim.classList.add('on'); growBars(); drawSpark() }, 40)
    loadCoin(c)
  }
  function paintSheetWatch(c) {
    if (!sheetCoin || sheetCoin.id !== c.id) return
    const b = sheet.querySelector('[data-act=watch]'); if (!b) return
    b.classList.toggle('on', watch.has(c.id))
    b.querySelector('span').textContent = watch.has(c.id) ? 'Watching' : 'Add to watchlist'
  }
  function closeSheet() {
    if (!sheetCoin) return
    sheetCoin = null
    app.classList.remove('sheet-open')
    sheet.classList.remove('on'); scrim.classList.remove('on')
    sheet.style.transform = ''
    setTimeout(() => { if (!sheetCoin) { sheet.hidden = true; scrim.hidden = true } }, 340)
  }
  async function loadCoin(c) {
    if (mode === 'sample') {
      const j = stack?.keys.findIndex((k) => k.id === c.id) ?? -1
      coinHist.set(c.id, j >= 0 ? total.map(([t], i) => [t, stack.vals[j][i]]) : total.map(([t, v], i) => [t, c.usd * (0.7 + 0.3 * i / total.length)]))
      drawSpark(); return
    }
    const h = coinHist.get(c.id)
    if (Array.isArray(h)) { drawSpark(); return }
    if (h === 'loading') return
    coinHist.set(c.id, 'loading'); drawSpark()
    try {
      const d = await get(urlCoin(c.id), { cache: 3600, timeout: 20000 })
      coinHist.set(c.id, seriesFrom(d))
    } catch (e) { coinHist.set(c.id, e instanceof Error ? e : new Error(String(e))) }
    if (alive && sheetCoin?.id === c.id) drawSpark()
  }
  function drawSpark() {
    const c = sheetCoin
    if (!c) return
    const box = sheet.querySelector('.spark'); if (!box) return
    const cv = box.querySelector('canvas'), msg = box.querySelector('.cmsg')
    const h = coinHist.get(c.id)
    msg.hidden = true; msg.classList.remove('act')
    const W = box.clientWidth, H = box.clientHeight
    if (!W) return
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr)
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H)
    if (!Array.isArray(h)) {
      msg.hidden = false
      if (h instanceof Error) { msg.classList.add('act'); msg.innerHTML = `<div>Couldn’t load this coin’s history.<br><button class="ghost" style="margin-top:10px" data-act="retry-coin">Retry</button></div>` }
      else msg.innerHTML = '<span class="sk" style="display:block;width:100%;height:100%;position:absolute;inset:0;border-radius:14px"></span>'
      return
    }
    const lastT = h.length ? h[h.length - 1][0] : 0
    const pts = h.filter((r) => r[0] >= lastT - 365 * DAY)
    if (pts.length < 2) { msg.hidden = false; msg.textContent = 'Not enough history yet.'; return }
    const vs = pts.map((r) => r[1]); const mn = Math.min(...vs), mx = Math.max(...vs)
    const lo = mn - (mx - mn) * 0.12, hi = mx + (mx - mn) * 0.08 || mx * 1.01
    const X = (i) => 2 + (W - 4) * i / (pts.length - 1)
    const Y = (v) => 8 + (H - 30) * (1 - (v - lo) / ((hi - lo) || 1))
    const col = coinColor(c.sym)
    g.beginPath(); pts.forEach((r, i) => (i ? g.lineTo(X(i), Y(r[1])) : g.moveTo(X(i), Y(r[1]))))
    g.lineTo(X(pts.length - 1), H - 22); g.lineTo(X(0), H - 22); g.closePath()
    const gr = g.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, rgba(col, 0.3)); gr.addColorStop(1, rgba(col, 0)); g.fillStyle = gr; g.fill()
    g.beginPath(); pts.forEach((r, i) => (i ? g.lineTo(X(i), Y(r[1])) : g.moveTo(X(i), Y(r[1])))); g.strokeStyle = col; g.lineWidth = 2.2; g.lineJoin = 'round'; g.stroke()
    const li = pts.length - 1
    g.beginPath(); g.arc(X(li) - 2, Y(pts[li][1]), 4, 0, Math.PI * 2); g.fillStyle = col; g.fill()
    g.font = '600 10.5px -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif'; g.fillStyle = P.mu; g.textBaseline = 'alphabetic'
    g.textAlign = 'left'; g.fillText(fMDY.format(new Date(pts[0][0] * 1000)), 2, H - 5)
    g.textAlign = 'right'; g.fillText(`Low ${money(mn)} · High ${money(mx)}`, W - 2, H - 5)
    const chg = pts[li][1] / pts[0][1] - 1
    const sp = sheet.querySelector('[data-sp]'); if (sp) sp.innerHTML = `<span class="${tone(chg)}">${sPct(chg)}</span>`
  }
  // swipe the sheet header down to dismiss
  const grab = sheet.querySelector('.grab')
  let drag = null
  grab.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; drag = { y: e.clientY, dy: 0 }; sheet.style.transition = 'none'; try { grab.setPointerCapture(e.pointerId) } catch {} })
  grab.addEventListener('pointermove', (e) => { if (!drag) return; drag.dy = Math.max(0, e.clientY - drag.y); sheet.style.transform = `translateY(${drag.dy}px)` })
  const endDrag = () => { if (!drag) return; const dy = drag.dy; drag = null; sheet.style.transition = ''; if (dy > 90) closeSheet(); else sheet.style.transform = '' }
  grab.addEventListener('pointerup', endDrag); grab.addEventListener('pointercancel', endDrag)
  scrim.addEventListener('click', closeSheet)

  // ───────────────────────── events ─────────────────────────
  app.addEventListener('click', (e) => {
    const t = e.target.closest('button,[data-coin]')
    if (!t || !app.contains(t)) return
    const act = t.dataset.act
    if (act === 'refresh' || act === 'retry') { if (mode === 'sample') { for (const id of sampleWatch) watch.delete(id); sampleWatch.clear(); mode = 'loading'; paint() } load(true); return }
    if (act === 'sample') { sampleData(); mode = 'sample'; paint(true); return }
    if (act === 'exit-sample') { for (const id of sampleWatch) watch.delete(id); sampleWatch.clear(); coins = []; total = []; stack = null; chains = []; totalState = 'idle'; stackState = 'idle'; mode = 'loading'; paint(); load(true); return }
    if (act === 'retry-stack') { loadStack(loadSeq); return }
    if (act === 'retry-coin') { if (sheetCoin) { coinHist.delete(sheetCoin.id); loadCoin(sheetCoin) } return }
    if (act === 'more') { shown += 25; paintList(); return }
    if (act === 'close') { closeSheet(); return }
    if (act === 'watch') { if (sheetCoin) toggleWatch(sheetCoin); return }
    if (t.dataset.view) { if (prefs.view !== t.dataset.view) { prefs.view = t.dataset.view; save({ view: prefs.view }); t.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === t)); paintChart(true) } return }
    if (t.dataset.range) { if (prefs.range !== t.dataset.range) { prefs.range = t.dataset.range; save({ range: prefs.range }); t.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === t)); paintChart(true) } return }
    if (t.dataset.filter) { prefs.filter = t.dataset.filter; shown = 25; save({ filter: prefs.filter }); paintList(); return }
    if (t.dataset.coin) { openSheet(t.dataset.coin) }
  })

  // ───────────────────────── lifecycle ─────────────────────────
  let ro = null
  try {
    ro = new ResizeObserver(() => { drawChart(); if (sheetCoin) drawSpark() })
    ro.observe(app)
  } catch {}
  const offTheme = ctx.onThemeChange?.(() => {
    applyVars()
    if (mode === 'live' || mode === 'offline' || mode === 'sample') { const y = scroll.scrollTop; paint(false); scroll.scrollTop = y; growBars() }
    if (sheetCoin) { const id = sheetCoin.id; sheetCoin = null; openSheet(id) }
  })
  let poll = 0
  const startPoll = () => { clearInterval(poll); poll = setInterval(() => { if (!ctx.paused && mode !== 'sample' && Date.now() - lastAttempt > 14 * 60e3) load(false) }, 60e3) }
  const offPause = ctx.onPause?.(() => { clearInterval(poll); flushTasks() })
  const offResume = ctx.onResume?.(() => { startPoll(); if (mode !== 'sample' && Date.now() - lastAttempt > 10 * 60e3) load(false) })
  startPoll()
  ctx.onCleanup(() => {
    alive = false
    clearInterval(poll); clearTimeout(toastT); flushTasks()
    try { ro?.disconnect() } catch {}
    for (const f of [offTheme, offPause, offResume]) { try { typeof f === 'function' && f() } catch {} }
    cleanups.forEach((f) => { try { f() } catch {} })
    app.removeEventListener('pointerdown', onDown); app.removeEventListener('pointermove', onMove)
    app.removeEventListener('pointerup', onUp); app.removeEventListener('pointercancel', onUp)
  })

  skeleton()
  loadWatch()
  await load(false)
}
