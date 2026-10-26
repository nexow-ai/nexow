// nexow:mobile-ready
// DeFi TVL — total value locked across DeFi, live from DefiLlama (keyless, via ctx.data.http):
// a scrubbable history of total TVL, chain dominance, ranked chains and protocols, and a
// detail sheet per chain (its own TVL history, drawdown from peak, top protocols there) or
// per protocol (chain split, share of DeFi, mcap/TVL).
// Storage: one ctx.store key per pinned chain/protocol (`pin:c:<chain>` / `pin:p:<id>`).
// ctx.state: UI prefs (tab, range, category), a trimmed last-good payload (stale-while-
// revalidate) and two small TVL snapshots to show "change since your last visit".

const API = 'https://api.llama.fi'

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'dtv'
  root.innerHTML = ''

  // ── Helpers & formats ─────────────────────────────────────────────────────
  const LOC = 'en-US'
  const USDc = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 })
  const USDc1 = new Intl.NumberFormat(LOC, { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 })
  const PCT = new Intl.NumberFormat(LOC, { style: 'percent', maximumFractionDigits: 1, minimumFractionDigits: 1 })
  const PCT0 = new Intl.NumberFormat(LOC, { style: 'percent', maximumFractionDigits: 0 })
  const NUM2 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 2, minimumFractionDigits: 2 })
  const DAY = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  const DAYs = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const MON = new Intl.DateTimeFormat(LOC, { month: 'short', year: 'numeric', timeZone: 'UTC' })
  const REL = new Intl.RelativeTimeFormat(LOC, { numeric: 'auto' })
  const money = (v) => (v == null || !Number.isFinite(v) ? '—' : v >= 1e9 ? USDc.format(v) : USDc1.format(v))
  const signPct = (r) => (r == null || !Number.isFinite(r) ? '—' : (r > 0 ? '+' : r < 0 ? '−' : '') + PCT.format(Math.abs(r)))
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const ago = (t) => {
    const s = Math.round((t - Date.now()) / 1000)
    if (Math.abs(s) < 45) return 'just now'
    if (Math.abs(s) < 3600) return REL.format(Math.round(s / 60), 'minute')
    if (Math.abs(s) < 86400) return REL.format(Math.round(s / 3600), 'hour')
    return REL.format(Math.round(s / 86400), 'day')
  }
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const svg = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const I = {
    drop: '<path d="M12 3.2c3.2 4 6 7.4 6 10.6a6 6 0 0 1-12 0c0-3.2 2.8-6.6 6-10.6z"/><path d="M9.2 14.6a3 3 0 0 0 2.8 2.6"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.8l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/>',
    chev: '<path d="M9 6l6 6-6 6"/>',
    warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.2v.1"/>'
  }
  const hash = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h) }
  const BRAND = {
    Ethereum: '#627EEA', Solana: '#9945FF', BSC: '#F0B90B', Tron: '#EF0027', Base: '#0052FF', Bitcoin: '#F7931A',
    'Hyperliquid L1': '#3CCFB4', Arbitrum: '#28A0F0', Polygon: '#8247E5', Avalanche: '#E84142', Sui: '#4DA2FF',
    'OP Mainnet': '#FF0420', Near: '#00C08B', Aptos: '#2DD8A3', Sonic: '#FF7A1A', Mantle: '#65B3AE', Stellar: '#7D00FF',
    Monad: '#836EF9', Berachain: '#A0522D', Cronos: '#1C4BA0', TON: '#0098EA', Cardano: '#2A71D0', Ink: '#7132F5',
    Plasma: '#2BB673', 'Robinhood Chain': '#C2F23C', Arc: '#4F7CFF'
  }
  const chainColor = (name) => BRAND[name] || `hsl(${hash(name) % 360} 62% 56%)`
  const CAT_HUE = { Lending: 152, 'Liquid Staking': 199, Dexs: 280, Bridge: 32, 'Canonical Bridge': 22, Restaking: 340, 'Liquid Restaking': 320, RWA: 48, CDP: 12, Derivatives: 262, Yield: 170, 'Basis Trading': 230, 'Staking Pool': 210 }
  const catColor = (c) => `hsl(${CAT_HUE[c] ?? hash(c || '') % 360} 60% 52%)`
  const sluggify = (s) => s.toLowerCase().split(' ').join('-').split("'").join('')
  const iconUrl = (kind, key) => {
    const u = kind === 'c' ? `https://icons.llamao.fi/icons/chains/rsz_${encodeURIComponent(key.toLowerCase())}?w=48&h=48` : `https://icons.llamao.fi/icons/protocols/${encodeURIComponent(key)}?w=48&h=48`
    try { return ctx.image ? ctx.image(u) : u } catch { return u }
  }
  const mono = (name) => esc((name.replace(/[^A-Za-z0-9]/g, '')[0] || '?').toUpperCase())
  const ico = (kind, key, name, color, size = 36) => `<span class="ic" style="--c:${color};width:${size}px;height:${size}px"><b>${mono(name)}</b><img alt="" loading="lazy" decoding="async" src="${esc(iconUrl(kind, key))}" onload="this.style.opacity=1" onerror="this.remove()"></span>`

  // ── State ─────────────────────────────────────────────────────────────────
  const st0 = (ctx.state && typeof ctx.state === 'object') ? ctx.state : {}
  const RANGES = [['7D', 7], ['30D', 30], ['90D', 90], ['1Y', 365], ['All', 0]]
  const ui = {
    tab: st0.tab === 'p' ? 'p' : 'c',
    range: RANGES.some((r) => r[0] === st0.range) ? st0.range : '30D',
    cat: typeof st0.cat === 'string' ? st0.cat : 'All',
    more: false,
    hintDone: !!st0.hintDone
  }
  let snap = st0.snap && typeof st0.snap === 'object' ? st0.snap : null
  let base = st0.base && typeof st0.base === 'object' ? st0.base : null
  const saveUi = () => { try { ctx.setState({ tab: ui.tab, range: ui.range, cat: ui.cat, hintDone: ui.hintDone }) } catch {} }

  /** total: [[sec, usd]…] ascending; chains: [{name, tvl, sym}] desc; protos: [{id, name, slug, cat, tvl, mcap, chains:[[name,tvl]…]}] desc */
  let data = null
  let protoErr = null
  let loadErr = null
  let fetchedAt = 0
  let loading = false
  const pins = new Map() // key -> {kind, ref, name}
  const chainHist = new Map() // name -> [[sec, usd]]
  let alive = true

  // Restore the last good payload so a reload paints numbers at once.
  const cache = st0.cache && typeof st0.cache === 'object' ? st0.cache : null
  if (cache && cache.v === 2 && Array.isArray(cache.total) && cache.total.length > 1 && Array.isArray(cache.chains) && cache.chains.length) {
    // Cached values are in $M (kept small); scale back to dollars.
    const M = (v) => (Number(v) || 0) * 1e6
    try {
      data = {
        dc: M(cache.dc),
        total: cache.total.map((p) => [p[0], M(p[1])]),
        chains: cache.chains.map((c) => ({ ...c, tvl: M(c.tvl) })),
        protos: (Array.isArray(cache.protos) ? cache.protos : []).map((p) => ({ ...p, tvl: M(p.tvl), mcap: p.mcap ? M(p.mcap) : null, chains: (p.chains || []).map((x) => [x[0], M(x[1])]) }))
      }
    } catch { data = null }
    fetchedAt = cache.t || 0
  }

  // ── Timers + the one rAF loop (number tweens only; idle when nothing moves) ──
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  const tweens = new Map()
  let raf = 0
  function loop(now) {
    for (const [k, t] of tweens) {
      if (!t.start) t.start = now
      const p = Math.min(1, (now - t.start) / t.dur)
      t.apply(t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3)))
      if (p >= 1) tweens.delete(k)
    }
    raf = tweens.size && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  function tween(key, from, to, apply, dur = 800) {
    if (reduced || ctx.paused || from === to || !Number.isFinite(from)) { tweens.delete(key); apply(to); return }
    tweens.set(key, { from, to, apply, dur, start: 0 })
    if (!raf) raf = requestAnimationFrame(loop)
  }
  function flushTweens() { for (const t of tweens.values()) t.apply(t.to); tweens.clear(); if (raf) cancelAnimationFrame(raf); raf = 0 }

  let poll = 0
  const POLL_MS = 10 * 60 * 1000
  function schedulePoll() { clearTimeout(poll); if (!ctx.paused && alive) poll = setTimeout(() => { if (!ctx.paused) load('poll') }, POLL_MS) }
  let liveTick = 0
  const startTick = () => { clearInterval(liveTick); liveTick = setInterval(() => { if (!ctx.paused && data && !loading) setLive() }, 30000) }
  const offPause = ctx.onPause?.(() => { clearTimeout(poll); clearInterval(liveTick); flushTweens(); app?.classList.add('parked') })
  const offResume = ctx.onResume?.(() => { app?.classList.remove('parked'); startTick(); if (data) setLive(); if (Date.now() - fetchedAt > 5 * 60 * 1000) load('poll'); else schedulePoll() })

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.dtv{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important;touch-action:auto}
#root.dtv *{overflow-wrap:normal}
#root.dtv svg{max-height:none!important;max-width:none!important}
#root.dtv>#dtv-app{overflow:hidden!important;min-height:0}
#dtv-app{--acc:#7357ff;--acc2:#21c7e6;position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;
  color:var(--tx);background:var(--page);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;letter-spacing:-.005em}
#dtv-app.light{--page:color-mix(in srgb,var(--tbg) 93%,#e3ddff);--card:var(--tbg);--line:rgba(60,40,160,.07);--shadow:0 1px 2px rgba(40,20,120,.05),0 10px 28px -12px rgba(50,30,150,.22);--accTx:#5636e8;--soft:color-mix(in srgb,var(--tx) 5%,transparent);--mut:color-mix(in srgb,var(--tx) 56%,transparent);--upc:#0f9f6e;--dnc:#e0435a}
#dtv-app.dark{--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 90%,#b9adff);--line:rgba(255,255,255,.08);--shadow:none;--accTx:#a898ff;--soft:rgba(255,255,255,.06);--mut:color-mix(in srgb,var(--tx) 58%,transparent);--upc:#34d399;--dnc:#fb7185}
#dtv-app .mut{color:var(--mut)}
#dtv-app button{font:inherit;color:inherit;background:none;border:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s;padding:0}
#dtv-app button:active{transform:scale(.96)}
#dtv-app .top{display:flex;align-items:center;gap:10px;padding:12px 16px 8px;flex:0 0 auto}
#dtv-app .logo{width:34px;height:34px;border-radius:12px;display:grid;place-items:center;color:#fff;background:linear-gradient(140deg,var(--acc),var(--acc2));box-shadow:0 6px 16px -6px color-mix(in srgb,var(--acc) 70%,transparent);flex:0 0 auto}
#dtv-app .tt{flex:1;min-width:0}
#dtv-app .tt h1{margin:0;font-size:19px;font-weight:800;letter-spacing:-.02em;line-height:1.1}
#dtv-app .live{display:flex;align-items:center;gap:7px;font-size:12.5px;color:var(--mut);margin-top:2px;white-space:nowrap;min-width:0}
#dtv-app .live .lt{min-width:0;overflow:hidden;text-overflow:ellipsis}
#dtv-app .dot{width:7px;height:7px;border-radius:50%;background:var(--upc);box-shadow:0 0 0 0 color-mix(in srgb,var(--upc) 60%,transparent);animation:dtv-ping 2.4s ease-out infinite;flex:0 0 auto}
#dtv-app .dot.stale{background:#f59e0b;animation:none}
#dtv-app .dot.off{background:var(--dnc);animation:none}
@keyframes dtv-ping{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--upc) 55%,transparent)}70%,100%{box-shadow:0 0 0 7px transparent}}
#root.dtv #dtv-app .ib{width:44px;height:44px;min-width:44px;min-height:44px;border-radius:14px;display:grid;place-items:center;background:var(--soft);color:var(--tx);font-size:15px;flex:0 0 auto}
#dtv-app .ib.spin svg{animation:dtv-rot .9s linear infinite}
@keyframes dtv-rot{to{transform:rotate(360deg)}}
#dtv-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:4px 16px max(24px,env(safe-area-inset-bottom))}
#dtv-app .card{background:var(--card);border-radius:24px;box-shadow:var(--shadow);border:1px solid var(--line);margin-bottom:14px;position:relative}
#dtv-app .hero{padding:18px 18px 12px;overflow:hidden;background:
  radial-gradient(120% 90% at 100% 0%,color-mix(in srgb,var(--acc) 15%,transparent),transparent 60%),
  radial-gradient(90% 80% at 0% 100%,color-mix(in srgb,var(--acc2) 10%,transparent),transparent 60%),var(--card)}
#dtv-app .lbl{font-size:12.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--mut)}
#dtv-app .big{font-size:44px;font-weight:850;letter-spacing:-.04em;line-height:1.05;margin:6px 0 6px;white-space:nowrap}
#dtv-app .sub{display:flex;align-items:center;gap:8px;min-height:26px;font-size:14px;white-space:nowrap}
#dtv-app .chg{display:inline-flex;align-items:center;gap:3px;padding:3px 9px;border-radius:999px;font-weight:750;font-size:13.5px}
#dtv-app .chg.up{color:var(--upc);background:color-mix(in srgb,var(--upc) 13%,transparent)}
#dtv-app .chg.dn{color:var(--dnc);background:color-mix(in srgb,var(--dnc) 13%,transparent)}
#dtv-app .chg.fl{color:var(--mut);background:var(--soft)}
#dtv-app .chart{position:relative;height:150px;margin:10px -6px 0;touch-action:pan-y;-webkit-user-select:none;user-select:none}
#root.dtv #dtv-app .chart,#root.dtv #dtv-app .shb .list{max-width:none!important}
#dtv-app .chart.sm{height:130px}
#dtv-app .chart svg{display:block;width:100%;height:100%;overflow:visible}
#dtv-app .chart .ln{fill:none;stroke-width:2.4;stroke-linejoin:round;stroke-linecap:round}
#dtv-app .chart .ln.draw{stroke-dasharray:var(--len);stroke-dashoffset:var(--len);animation:dtv-draw .9s cubic-bezier(.3,.7,.2,1) forwards}
@keyframes dtv-draw{to{stroke-dashoffset:0}}
#dtv-app .chart .ar{opacity:0;animation:dtv-in .6s .25s ease forwards}
#dtv-app .chart .gl{stroke:var(--tx);stroke-opacity:.08;stroke-dasharray:3 4}
#dtv-app .chart .yl{position:absolute;right:8px;font-size:11px;color:var(--mut);transform:translateY(-120%);pointer-events:none;white-space:nowrap}
#dtv-app .chart .xl{position:absolute;bottom:-18px;font-size:11px;color:var(--mut);white-space:nowrap;pointer-events:none}
#dtv-app .chart .cross{position:absolute;top:0;bottom:0;width:0;border-left:1.5px solid color-mix(in srgb,var(--tx) 30%,transparent);pointer-events:none;opacity:0;transition:opacity .15s}
#dtv-app .chart .knob{position:absolute;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:var(--card);border:3px solid var(--acc);pointer-events:none;opacity:0;transition:opacity .15s;box-shadow:0 2px 8px rgba(0,0,0,.18)}
#dtv-app .chart.scrub .cross,#dtv-app .chart.scrub .knob{opacity:1}
#dtv-app .chart .msg{position:absolute;inset:0;display:grid;place-items:center;font-size:14px;color:var(--mut);text-align:center;padding:0 20px}
#dtv-app .seg{display:flex;gap:4px;padding:4px;border-radius:14px;background:var(--soft);margin-top:26px}
#root.dtv #dtv-app .seg button{flex:1;min-height:34px;min-width:0;border-radius:10px;font-size:13.5px;font-weight:700;color:var(--mut);white-space:nowrap}
#root.dtv #dtv-app .seg button.on{background:var(--card);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#dtv-app.dark .seg button.on{background:color-mix(in srgb,var(--card) 70%,#fff 12%)}
#dtv-app .dom{padding:16px 16px 12px}
#dtv-app .domh{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin-bottom:12px}
#dtv-app .domh h2,#dtv-app .sech h2{margin:0;font-size:17px;font-weight:800;letter-spacing:-.015em}
#dtv-app .bar{display:flex;height:16px;border-radius:8px;overflow:hidden;gap:2px;background:var(--soft)}
#dtv-app .bar i{display:block;height:100%;background:var(--c);transform-origin:left;animation:dtv-grow .7s cubic-bezier(.2,.8,.2,1) both;min-width:3px}
@keyframes dtv-grow{from{transform:scaleX(0)}}
#dtv-app .legend{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}
#root.dtv #dtv-app .lg{display:inline-flex;align-items:center;gap:6px;min-height:32px;min-width:0;padding:0 10px 0 8px;border-radius:999px;background:var(--soft);font-size:13px;font-weight:650;white-space:nowrap}
#dtv-app .lg i{width:9px;height:9px;border-radius:3px;background:var(--c);flex:0 0 auto}
#dtv-app .lg em{font-style:normal;color:var(--mut);font-weight:600}
#dtv-app .tabs{display:flex;gap:4px;padding:4px;border-radius:16px;background:var(--soft);margin:4px 0 12px}
#root.dtv #dtv-app .tabs button{flex:1;min-height:40px;min-width:0;border-radius:12px;font-size:15px;font-weight:750;color:var(--mut);white-space:nowrap}
#root.dtv #dtv-app .tabs button.on{background:var(--card);color:var(--tx);box-shadow:0 1px 3px rgba(0,0,0,.12)}
#dtv-app.dark .tabs button.on{background:color-mix(in srgb,var(--card) 70%,#fff 12%)}
#dtv-app .chips{display:flex;gap:6px;overflow-x:auto;overscroll-behavior-x:contain;margin:0 -16px 10px;padding:0 16px 2px;scrollbar-width:none}
#dtv-app .chips::-webkit-scrollbar{display:none}
#root.dtv #dtv-app .chips{max-width:none!important;width:auto}
#root.dtv #dtv-app .chip{flex:0 0 auto;min-height:36px;min-width:0;padding:0 14px;border-radius:999px;font-size:14px;font-weight:650;white-space:nowrap;background:var(--soft);border:1.5px solid transparent}
#root.dtv #dtv-app .chip.on{background:color-mix(in srgb,var(--acc) 14%,transparent);border-color:color-mix(in srgb,var(--acc) 60%,transparent);color:var(--accTx)}
#dtv-app .list{padding:4px 0}
#root.dtv #dtv-app .row{display:flex;align-items:center;gap:12px;width:100%;min-height:62px;min-width:0;padding:8px 14px;text-align:left;border-radius:18px;font-size:15px}
#dtv-app .row:active{background:var(--soft)}
#dtv-app .row + .row{margin-top:0}
#dtv-app .rk{width:20px;flex:0 0 auto;font-size:13px;font-weight:700;color:var(--mut);text-align:center}
#dtv-app .ic{position:relative;display:grid;place-items:center;flex:0 0 auto;border-radius:50%;background:color-mix(in srgb,var(--c) 22%,var(--card));color:var(--c);overflow:hidden;box-shadow:inset 0 0 0 1px var(--line)}
#dtv-app .ic b{font-size:14px;font-weight:800}
#root.dtv #dtv-app .ic img{position:absolute;inset:0;width:100%;height:100%;max-width:none!important;object-fit:cover;border-radius:50%;background:var(--card);opacity:0;transition:opacity .25s}
#dtv-app .nm{flex:1;min-width:0}
#dtv-app .nm b{display:flex;align-items:center;gap:5px;font-size:15.5px;font-weight:720;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dtv-app .nm b span{overflow:hidden;text-overflow:ellipsis}
#dtv-app .nm small{display:block;font-size:12.5px;color:var(--mut);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dtv-app .sh{display:block;height:4px;border-radius:2px;background:var(--soft);margin-top:7px;overflow:hidden}
#dtv-app .sh i{display:block;height:100%;border-radius:2px;background:var(--c);transform-origin:left;animation:dtv-grow .8s cubic-bezier(.2,.8,.2,1) both}
#dtv-app .vl{text-align:right;flex:0 0 auto;white-space:nowrap;min-width:78px}
#dtv-app .vl b{display:block;font-size:15.5px;font-weight:760}
#dtv-app .vl small{display:block;font-size:12.5px;color:var(--mut);margin-top:2px}
#dtv-app .vl small.up{color:var(--upc)} #dtv-app .vl small.dn{color:var(--dnc)}
#dtv-app .pinmark{color:#f5b301;flex:0 0 auto;display:inline-flex}
#dtv-app .pinmark svg{fill:currentColor}
#dtv-app .stag{opacity:0;animation:dtv-up .45s cubic-bezier(.2,.8,.2,1) forwards}
@keyframes dtv-up{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes dtv-in{to{opacity:1}}
#dtv-app .sech{display:flex;align-items:baseline;justify-content:space-between;gap:10px;padding:2px 4px 6px}
#root.dtv #dtv-app .more{display:flex;align-items:center;justify-content:center;width:100%;min-height:48px;min-width:0;border-radius:16px;font-size:15px;font-weight:700;color:var(--accTx);margin-top:4px}
#dtv-app .hint{display:flex;align-items:center;gap:10px;padding:10px 8px 10px 14px;border-radius:18px;margin-bottom:12px;font-size:13.5px;line-height:1.35;background:color-mix(in srgb,var(--acc) 10%,var(--card));border:1px solid color-mix(in srgb,var(--acc) 22%,transparent)}
#dtv-app .hint p{margin:0;flex:1}
#root.dtv #dtv-app .hint button{width:36px;height:36px;min-width:36px;min-height:36px;border-radius:12px;display:grid;place-items:center;color:var(--mut)}
#dtv-app .foot{text-align:center;font-size:12px;color:var(--mut);padding:10px 0 4px;line-height:1.5}
#dtv-app .banner{display:flex;align-items:center;gap:10px;padding:10px 10px 10px 14px;border-radius:18px;margin-bottom:12px;font-size:13.5px;background:color-mix(in srgb,#f59e0b 13%,var(--card));color:var(--tx)}
#dtv-app .banner p{margin:0;flex:1}
#root.dtv #dtv-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;min-width:44px;padding:0 20px;border-radius:16px;font-size:16px;font-weight:750;white-space:nowrap;background:linear-gradient(135deg,var(--acc),color-mix(in srgb,var(--acc) 70%,var(--acc2)));color:#fff;box-shadow:0 8px 20px -8px color-mix(in srgb,var(--acc) 80%,transparent)}
#root.dtv #dtv-app .btn.sm{min-height:38px;padding:0 14px;font-size:14px;border-radius:12px}
#root.dtv #dtv-app .btn.ghost{background:var(--soft);color:var(--tx);box-shadow:none}
#dtv-app .err{text-align:center;padding:34px 22px 26px}
#dtv-app .err .wi{width:54px;height:54px;border-radius:18px;display:grid;place-items:center;margin:0 auto 12px;color:var(--dnc);background:color-mix(in srgb,var(--dnc) 12%,transparent)}
#dtv-app .err h3{margin:0 0 6px;font-size:17px;font-weight:800}
#dtv-app .err p{margin:0 0 16px;font-size:14px;color:var(--mut);line-height:1.4}
#dtv-app .sk{border-radius:12px;background:linear-gradient(90deg,var(--soft) 0%,color-mix(in srgb,var(--tx) 10%,transparent) 50%,var(--soft) 100%);background-size:200% 100%;animation:dtv-sh 1.3s linear infinite}
@keyframes dtv-sh{from{background-position:200% 0}to{background-position:-200% 0}}
#dtv-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#dtv-app .scrim{position:absolute;inset:0;background:rgba(10,6,30,.42);opacity:0;transition:opacity .28s}
#root.dtv #dtv-app .sheet{max-width:none!important;max-height:92%!important}
#dtv-app .sheet{position:relative;width:100%;overflow:hidden;display:flex;flex-direction:column;background:var(--card);border-radius:28px 28px 0 0;border-top:1px solid var(--line);box-shadow:0 -12px 40px rgba(20,10,60,.22);transform:translateY(105%);transition:transform .36s cubic-bezier(.2,.9,.25,1)}
#dtv-app .layer.open .scrim{opacity:1}
#dtv-app .layer.open .sheet{transform:translateY(0)}
#dtv-app .sheet.drag{transition:none}
#dtv-app .grab{display:flex;justify-content:center;padding:8px 0 2px;touch-action:none}
#dtv-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#dtv-app .shh{display:flex;align-items:center;gap:12px;padding:4px 10px 6px 18px;touch-action:none}
#dtv-app .shh .nm b{font-size:19px;font-weight:800}
#dtv-app .shb{overflow:auto;overscroll-behavior:contain;padding:4px 18px max(22px,env(safe-area-inset-bottom));min-height:0}
#root.dtv #dtv-app .pin{display:inline-flex;align-items:center;gap:6px;min-height:40px;min-width:0;padding:0 12px;border-radius:12px;font-size:14px;font-weight:700;background:var(--soft);white-space:nowrap}
#root.dtv #dtv-app .pin.on{color:#c98a00;background:color-mix(in srgb,#f5b301 16%,transparent)}
#dtv-app .pin.on svg{fill:currentColor}
#dtv-app .pin.pop{animation:dtv-pop .35s ease}
@keyframes dtv-pop{40%{transform:scale(1.14)}}
#dtv-app .stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin:14px 0 4px}
#dtv-app .stat{background:var(--soft);border-radius:14px;padding:9px 6px;text-align:center;min-width:0}
#dtv-app .stat small{display:block;font-size:11.5px;color:var(--mut);font-weight:650}
#dtv-app .stat b{display:block;font-size:14.5px;font-weight:780;margin-top:2px;white-space:nowrap}
#dtv-app .stat b.up{color:var(--upc)} #dtv-app .stat b.dn{color:var(--dnc)}
#dtv-app .kv{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:14px 0}
#dtv-app .kv div{background:var(--soft);border-radius:16px;padding:11px 13px;min-width:0}
#dtv-app .kv small{display:block;font-size:12px;color:var(--mut);font-weight:650}
#dtv-app .kv b{display:block;font-size:17px;font-weight:800;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dtv-app .h3{font-size:14px;font-weight:800;margin:18px 2px 8px;letter-spacing:-.01em}
#dtv-app .cb{display:flex;align-items:center;gap:10px;padding:7px 2px;font-size:14.5px}
#dtv-app .cb .n{width:110px;flex:0 0 auto;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#dtv-app .cb .t{flex:1;height:10px;border-radius:5px;background:var(--soft);overflow:hidden;min-width:0}
#dtv-app .cb .t i{display:block;height:100%;border-radius:5px;background:var(--c);transform-origin:left;animation:dtv-grow .7s cubic-bezier(.2,.8,.2,1) both}
#dtv-app .cb .v{width:62px;text-align:right;flex:0 0 auto;font-weight:700;white-space:nowrap}
#dtv-app .toast{position:absolute;left:50%;bottom:max(20px,env(safe-area-inset-bottom));transform:translate(-50%,30px);opacity:0;z-index:30;padding:11px 16px;border-radius:14px;background:color-mix(in srgb,var(--tx) 92%,transparent);color:var(--tbg);font-size:14px;font-weight:650;white-space:nowrap;transition:transform .3s cubic-bezier(.2,.9,.25,1),opacity .3s;pointer-events:none}
#dtv-app .toast.show{transform:translate(-50%,0);opacity:1}
/* Card size (dashboard tile): hero + dominance only */
#dtv-app.compact .top{padding:10px 14px 4px}
#dtv-app.compact .scroll{padding:2px 12px 12px;overflow:hidden}
#dtv-app.compact .hero{padding:12px 14px 8px;margin-bottom:0;border-radius:20px}
#dtv-app.compact .big{font-size:32px;margin:2px 0 2px}
#dtv-app.compact .chart{height:92px;margin-top:6px}
#dtv-app.compact .seg,#dtv-app.compact .rest,#dtv-app.compact .hint,#dtv-app.compact .xl,#dtv-app.compact .yl,#dtv-app.compact .live .src{display:none}
#dtv-app.compact .cbar{display:block!important;margin-top:10px}
#dtv-app.parked *{animation-play-state:paused!important}
#dtv-app .quiet .stag{animation:none;opacity:1}
#dtv-app .quiet .bar i,#dtv-app .quiet .sh i{animation:none}
@media (prefers-reduced-motion:reduce){#dtv-app *{animation-duration:.01ms!important;animation-delay:0ms!important;transition-duration:.01ms!important}}
`
  document.head.appendChild(style)

  const app = document.createElement('div')
  app.id = 'dtv-app'
  root.appendChild(app)
  function applyTheme() {
    const t = ctx.theme || {}
    const c = t.colors || {}
    const dark = typeof t.dark === 'boolean' ? t.dark : false
    app.classList.toggle('dark', dark)
    app.classList.toggle('light', !dark)
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
  }
  applyTheme()
  const offTheme = ctx.onThemeChange?.(() => { applyTheme(); redrawCharts() })

  app.innerHTML = `
    <div class="top">
      <div class="logo">${svg(I.drop, 20, 2.2)}</div>
      <div class="tt"><h1>DeFi TVL</h1><div class="live"><i class="dot"></i><span class="lt">Connecting…</span></div></div>
      <button class="ib rf" aria-label="Refresh">${svg(I.refresh, 19)}</button>
    </div>
    <div class="scroll"><div class="body"></div></div>
    <div class="toast" role="status" aria-live="polite"></div>`
  const $ = (s, el = app) => el.querySelector(s)
  const scroller = $('.scroll')
  const body = $('.body')
  const liveDot = $('.dot')
  const liveTx = $('.lt')
  const rfBtn = $('.rf')

  // Compact (dashboard card) layout when the mount is short.
  const ro = new ResizeObserver(() => {
    const compact = app.clientHeight > 0 && app.clientHeight < 470
    if (compact !== app.classList.contains('compact')) { app.classList.toggle('compact', compact); redrawCharts() } else redrawCharts(true)
  })
  ro.observe(app)

  let toastT = 0
  function toast(msg) {
    const t = $('.toast'); t.textContent = msg; t.classList.add('show')
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 1900)
  }

  // ── Charts (SVG area + touch scrub) ───────────────────────────────────────
  const charts = new Set()
  let gradSeq = 0
  function downsample(pts, max = 320) {
    if (pts.length <= max) return pts
    const step = pts.length / max
    const out = []
    for (let i = 0; i < max; i++) out.push(pts[Math.floor(i * step)])
    if (out[out.length - 1] !== pts[pts.length - 1]) out.push(pts[pts.length - 1])
    return out
  }
  function sliceRange(pts, label) {
    const days = RANGES.find((r) => r[0] === label)?.[1] ?? 30
    if (!pts?.length) return []
    if (!days) { const i = pts.findIndex((p) => p[1] > 1e6); return pts.slice(Math.max(0, i)) }
    const cut = pts[pts.length - 1][0] - days * 86400
    const out = pts.filter((p) => p[0] >= cut)
    return out.length >= 2 ? out : pts.slice(-2)
  }
  function makeChart(el, { color = 'var(--acc)', color2 = 'var(--acc2)', onScrub } = {}) {
    const id = 'dtvg' + (++gradSeq)
    const c = { el, pts: [], color, color2, onScrub, animate: true }
    el.innerHTML = '<div class="msg"><div class="sk" style="width:100%;height:100%;position:absolute;inset:0;border-radius:16px"></div></div>'
    c.draw = (soft) => {
      const w = el.clientWidth; const h = el.clientHeight
      if (!w || !h) return
      const pts = c.pts
      if (pts.length < 2) { el.innerHTML = `<div class="msg">${c.empty || 'No history yet'}</div>`; return }
      let lo = Infinity; let hi = -Infinity
      for (const p of pts) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1] }
      const span = hi - lo || hi * 0.02 || 1
      lo -= span * 0.12; hi += span * 0.1
      const top = 6; const bot = h - 4
      const t0 = pts[0][0]; const t1 = pts[pts.length - 1][0]
      const X = (t) => ((t - t0) / (t1 - t0 || 1)) * (w - 12) + 6
      const Y = (v) => bot - ((v - lo) / (hi - lo)) * (bot - top)
      c.X = X; c.Y = Y
      let d = ''; let len = 0; let px = 0; let py = 0
      pts.forEach((p, i) => {
        const x = X(p[0]); const y = Y(p[1])
        d += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)
        if (i) len += Math.hypot(x - px, y - py)
        px = x; py = y
      })
      const area = `${d}L${X(t1).toFixed(1)} ${h}L${X(t0).toFixed(1)} ${h}Z`
      const grid = [0.25, 0.6].map((f) => { const v = lo + (hi - lo) * (1 - f); return { y: top + (bot - top) * f, v } })
      const anim = c.animate && !soft && !reduced
      c.animate = false
      const lastX = X(t1); const lastY = Y(pts[pts.length - 1][1])
      el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.color}" stop-opacity=".34"/><stop offset=".65" stop-color="${c.color2}" stop-opacity=".08"/><stop offset="1" stop-color="${c.color2}" stop-opacity="0"/></linearGradient>
        <linearGradient id="${id}l" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${c.color2}"/><stop offset="1" stop-color="${c.color}"/></linearGradient></defs>
        ${grid.map((g) => `<line class="gl" x1="0" x2="${w}" y1="${g.y.toFixed(1)}" y2="${g.y.toFixed(1)}"/>`).join('')}
        <path class="ar" d="${area}" fill="url(#${id})" style="${anim ? '' : 'opacity:1;animation:none'}"/>
        <path class="ln${anim ? ' draw' : ''}" d="${d}" stroke="url(#${id}l)" style="--len:${Math.ceil(len) + 2}"/>
        <circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="3.6" fill="${c.color}"/>
      </svg>
      ${grid.map((g) => `<span class="yl" style="top:${g.y.toFixed(1)}px">${esc(money(g.v))}</span>`).join('')}
      <span class="xl" style="left:6px">${esc(xLabel(t0, t1 - t0))}</span><span class="xl" style="right:6px">${esc(xLabel(t1, t1 - t0))}</span>
      <i class="cross"></i><i class="knob" style="border-color:${c.color}"></i>`
      c.cross = el.querySelector('.cross'); c.knob = el.querySelector('.knob')
    }
    c.set = (pts, opts = {}) => { c.pts = pts || []; if (opts.empty) c.empty = opts.empty; c.animate = opts.animate !== false; c.draw() }
    c.error = (html) => { c.pts = []; el.innerHTML = `<div class="msg">${html}</div>` }
    // Scrub: horizontal drag (vertical pans still scroll the page — touch-action:pan-y).
    let active = false
    const at = (clientX) => {
      if (!c.X || c.pts.length < 2) return
      const r = el.getBoundingClientRect()
      const x = clientX - r.left
      let best = 0; let bd = Infinity
      for (let i = 0; i < c.pts.length; i++) { const dd = Math.abs(c.X(c.pts[i][0]) - x); if (dd < bd) { bd = dd; best = i } }
      const p = c.pts[best]
      const cx = c.X(p[0]); const cy = c.Y(p[1])
      c.cross.style.left = cx + 'px'; c.knob.style.left = cx + 'px'; c.knob.style.top = cy + 'px'
      el.classList.add('scrub')
      c.onScrub?.(p, c.pts[0])
    }
    const end = () => { if (!active) return; active = false; el.classList.remove('scrub'); c.onScrub?.(null) }
    el.addEventListener('pointerdown', (e) => { active = true; at(e.clientX) })
    el.addEventListener('pointermove', (e) => { if (active) at(e.clientX) })
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end); el.addEventListener('pointerleave', end)
    charts.add(c)
    return c
  }
  function sinceFmt(t0, t1) { const a = new Date(t0 * 1000); return a.getUTCFullYear() !== new Date(t1 * 1000).getUTCFullYear() ? DAY.format(a) : DAYs.format(a) }
  function xLabel(t, span) { const d = new Date(t * 1000); return span > 400 * 86400 ? MON.format(d) : span > 200 * 86400 ? DAY.format(d) : DAYs.format(d) }
  function redrawCharts(soft) { for (const c of charts) { if (!c.el.isConnected) { charts.delete(c); continue } if (c.pts.length) c.draw(soft || true) } }

  // ── Data ──────────────────────────────────────────────────────────────────
  async function get(path, opts = {}) {
    let r
    try {
      r = await ctx.data.http({ url: API + path, cacheSeconds: 300, ...opts })
    } catch (e) {
      throw new Error(e?.message || 'Could not reach DefiLlama.')
    }
    if (!r || r.status !== 200) throw new Error(r?.status === 429 ? 'DefiLlama is rate-limiting requests. Try again in a minute.' : `DefiLlama answered ${r?.status ?? 'nothing'}.`)
    if (r.data == null) throw new Error('DefiLlama sent an unexpected response.')
    return r.data
  }
  const SKIP_KEY = /(^|-)(borrowed|staking|pool2|doublecounted|liquidstaking|dcAndLsOverlap|vesting|offers|treasury|ownTokens)$/i
  function parseTotal(raw) {
    if (!Array.isArray(raw)) throw new Error('DefiLlama sent an unexpected history format.')
    return raw.map((p) => [Number(p.date), Number(p.tvl)]).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])).sort((a, b) => a[0] - b[0])
  }
  function parseChains(raw) {
    if (!Array.isArray(raw)) throw new Error('DefiLlama sent an unexpected chain list.')
    return raw.filter((c) => c && c.name && Number(c.tvl) > 0).map((c) => ({ name: String(c.name), tvl: Number(c.tvl), sym: c.tokenSymbol ? String(c.tokenSymbol) : '' })).sort((a, b) => b.tvl - a.tvl)
  }
  function parseProtos(raw) {
    if (!Array.isArray(raw)) throw new Error('DefiLlama sent an unexpected protocol list.')
    const byId = new Map(raw.map((p) => [p.id, p]))
    const kids = new Map()
    for (const p of raw) if (p.parent && byId.has(p.parent)) { if (!kids.has(p.parent)) kids.set(p.parent, []); kids.get(p.parent).push(p) }
    const out = []
    for (const p of raw) {
      if (!p || !p.name || p.deprecated || !(Number(p.tvl) > 0)) continue
      if (p.parent && byId.has(p.parent)) continue // counted inside its parent
      if (p.category === 'CEX' || p.category === 'Chain') continue
      let cat = p.category
      if (!cat && kids.has(p.id)) { const top = [...kids.get(p.id)].sort((a, b) => (b.tvl || 0) - (a.tvl || 0)).find((k) => k.category); cat = top?.category }
      if (cat === 'CEX') continue
      const chains = Object.entries(p.chainTvls || {}).filter(([k, v]) => !SKIP_KEY.test(k) && Number(v) > 0).map(([k, v]) => [k, Number(v)]).sort((a, b) => b[1] - a[1])
      const slug = String(p.id).startsWith('parent#') ? String(p.id).slice(7) : sluggify(p.name)
      out.push({ id: String(p.id), name: String(p.name), slug, cat: cat || 'Other', tvl: Number(p.tvl), mcap: Number(p.mcap) > 0 ? Number(p.mcap) : null, chains: chains.slice(0, 8), n: chains.length })
    }
    out.sort((a, b) => b.tvl - a.tvl)
    return out.slice(0, 120)
  }
  function compactTotal(pts) {
    // Daily for the last year, every 7th day before — keeps the cached slice small.
    if (!pts.length) return []
    // Values in $M: daily for 90 days, every 3rd day to a year, every 14th day before.
    const end = pts[pts.length - 1][0]
    const out = []
    pts.forEach((p, i) => {
      if (p[1] < 1e6) return
      const age = (end - p[0]) / 86400
      if (age <= 90 || (age <= 366 && i % 3 === 0) || i % 14 === 0 || i === pts.length - 1) out.push([p[0], Math.round(p[1] / 1e6)])
    })
    return out
  }
  const dcSum = () => data.dc || data.chains.reduce((s, c) => s + c.tvl, 0)
  function saveCache() {
    if (!data) return
    try {
      ctx.setState({
        cache: { v: 2, t: fetchedAt, dc: Math.round(dcSum() / 1e6), total: compactTotal(data.total), chains: data.chains.slice(0, 40).map((c) => ({ ...c, tvl: Math.round(c.tvl / 1e5) / 10 })), protos: data.protos.slice(0, 30).map((p) => ({ ...p, tvl: Math.round(p.tvl / 1e5) / 10, mcap: p.mcap ? Math.round(p.mcap / 1e6) : null, chains: p.chains.slice(0, 4).map((x) => [x[0], Math.round(x[1] / 1e5) / 10]) })) },
        snap, base
      })
    } catch {}
  }
  function rollSnapshots() {
    const now = Date.now()
    // Snapshot values in $M (1 decimal) — plenty for a % change, small in ctx.state.
    const m = (v) => Math.round(v / 1e5) / 10
    const cur = { t: now, u: 1e6, c: Object.fromEntries(data.chains.slice(0, 40).map((c) => [c.name, m(c.tvl)])), p: Object.fromEntries(data.protos.slice(0, 60).map((p) => [p.id, m(p.tvl)])) }
    if (!data.protos.length && snap?.p) cur.p = snap.p
    if (!snap) snap = cur
    else if (now - snap.t > 12 * 3600 * 1000) { base = snap; snap = cur }
    if (base && now - base.t > 45 * 86400 * 1000) base = null
  }

  async function load(mode = 'user') {
    const silent = mode !== 'user'
    if (loading) return
    loading = true
    rfBtn.classList.add('spin')
    if (!data) paintSkeleton()
    setLive()
    const [hist, chains, protos] = await Promise.allSettled([
      get('/v2/historicalChainTvl'),
      get('/v2/chains'),
      get('/lite/v2/protocols', { timeoutMs: 25000 })
    ])
    if (!alive) return
    loading = false
    rfBtn.classList.remove('spin')
    try {
      if (hist.status === 'rejected') throw hist.reason
      if (chains.status === 'rejected') throw chains.reason
      const total = parseTotal(hist.value)
      const cl = parseChains(chains.value)
      if (!total.length || !cl.length) throw new Error('DefiLlama returned no TVL data right now.')
      let pl = []
      protoErr = null
      try {
        if (protos.status === 'rejected') throw protos.reason
        pl = parseProtos(protos.value)
      } catch (e) { protoErr = e?.message || 'Could not load protocols.'; pl = data?.protos || [] }
      const prevTotal = data?.total?.[data.total.length - 1]?.[1]
      data = { total, chains: cl, protos: pl, dc: cl.reduce((s, c) => s + c.tvl, 0) }
      loadErr = null
      fetchedAt = Date.now()
      rollSnapshots()
      saveCache()
      paint(prevTotal)
      if (mode === 'poll' && prevTotal && Math.abs(prevTotal - total[total.length - 1][1]) > 1) toast('TVL updated')
    } catch (e) {
      loadErr = e?.message || 'Something went wrong.'
      if (data) { paint(); if (!silent) toast('Could not refresh') } else paintError()
    }
    setLive()
    schedulePoll()
  }

  function setLive() {
    if (loading && !data) { liveDot.className = 'dot stale'; liveTx.textContent = 'Loading from DefiLlama…'; return }
    if (loadErr && !data) { liveDot.className = 'dot off'; liveTx.textContent = 'Offline'; return }
    const old = Date.now() - fetchedAt > 30 * 60 * 1000
    liveDot.className = 'dot' + (loadErr || old ? ' stale' : '')
    liveTx.innerHTML = `${loading ? 'Refreshing…' : esc('Updated ' + ago(fetchedAt))}<span class="src"> · DefiLlama</span>`
  }
  startTick()

  // ── Pins (ctx.store) ──────────────────────────────────────────────────────
  async function loadPins() {
    try {
      const rows = await ctx.store.list()
      pins.clear()
      for (const r of rows || []) {
        if (typeof r?.key !== 'string' || !r.key.startsWith('pin:')) continue
        const v = r.value || {}
        if ((v.kind === 'c' || v.kind === 'p') && typeof v.ref === 'string') pins.set(r.key, { kind: v.kind, ref: v.ref, name: String(v.name || v.ref), at: Number(v.at) || 0 })
      }
    } catch { /* pins are a nicety: the live data still renders */ }
  }
  const pinKey = (kind, ref) => `pin:${kind}:${ref}`.slice(0, 200)
  async function togglePin(kind, ref, name, btn) {
    const k = pinKey(kind, ref)
    const had = pins.has(k)
    if (had) pins.delete(k); else pins.set(k, { kind, ref, name, at: Date.now() })
    if (btn) { btn.classList.toggle('on', !had); btn.querySelector('span').textContent = had ? 'Pin' : 'Pinned'; btn.classList.remove('pop'); void btn.offsetWidth; btn.classList.add('pop') }
    paint(undefined, true)
    try {
      if (had) await ctx.store.delete(k); else await ctx.store.put(k, { kind, ref, name, at: Date.now() })
      toast(had ? `${name} unpinned` : `${name} pinned to the top`)
    } catch {
      if (had) pins.set(k, { kind, ref, name, at: Date.now() }); else pins.delete(k)
      if (btn) { btn.classList.toggle('on', had); btn.querySelector('span').textContent = had ? 'Pinned' : 'Pin' }
      paint(undefined, true); toast('Could not save — try again')
    }
  }

  // ── Painting ──────────────────────────────────────────────────────────────
  function paintSkeleton() {
    body.innerHTML = `
      <div class="card hero"><div class="sk" style="width:46%;height:13px"></div><div class="sk" style="width:72%;height:42px;margin:12px 0 10px;border-radius:14px"></div><div class="sk" style="width:38%;height:22px;border-radius:999px"></div><div class="sk" style="height:140px;margin-top:16px;border-radius:16px"></div><div class="sk" style="height:40px;margin-top:20px;border-radius:14px"></div></div>
      <div class="card dom"><div class="sk" style="width:52%;height:16px;margin-bottom:14px"></div><div class="sk" style="height:16px;border-radius:8px"></div><div class="sk" style="width:80%;height:30px;margin-top:12px;border-radius:999px"></div></div>
      ${'<div style="display:flex;gap:12px;align-items:center;padding:10px 14px"><div class="sk" style="width:36px;height:36px;border-radius:50%"></div><div style="flex:1"><div class="sk" style="width:50%;height:14px"></div><div class="sk" style="width:80%;height:5px;margin-top:9px"></div></div><div class="sk" style="width:60px;height:16px"></div></div>'.repeat(4)}`
  }
  function paintError() {
    charts.clear()
    body.innerHTML = `<div class="card err"><div class="wi">${svg(I.warn, 26)}</div><h3>Couldn't load DeFi TVL</h3><p>${esc(loadErr)}</p><button class="btn" data-act="retry">${svg(I.refresh, 18)} Retry</button></div>
      <p class="foot">Data comes live from DefiLlama's public API.</p>`
  }

  let heroChart = null
  let shownTotal = null
  let heroRefs = null
  function paint(prevTotal, quiet) {
    if (!data) return
    body.classList.toggle('quiet', !!quiet)
    const keepScroll = scroller.scrollTop
    charts.clear()
    const total = data.total
    const last = total[total.length - 1]
    const totalNow = last[1]
    const dcTotal = dcSum() || totalNow
    const domN = 6
    const domChains = data.chains.slice(0, domN)
    const otherTvl = Math.max(0, dcTotal - domChains.reduce((s, c) => s + c.tvl, 0))
    const segs = [...domChains.map((c) => ({ name: c.name, v: c.tvl, c: chainColor(c.name) })), { name: 'Others', v: otherTvl, c: 'color-mix(in srgb,var(--tx) 22%,transparent)' }]
    const banner = loadErr ? `<div class="banner">${svg(I.warn, 18)}<p><b>Couldn't refresh.</b> ${esc(fetchedAt && Date.now() - fetchedAt > 60000 ? 'Showing data from ' + ago(fetchedAt) + '.' : 'Showing the last numbers loaded.')}<br><span class="mut" style="font-size:12.5px">${esc(loadErr)}</span></p><button class="btn sm ghost" data-act="retry">Retry</button></div>` : ''
    const hint = !ui.hintDone ? `<div class="hint stag rest"><p>Drag across the chart to read any day. Tap a chain or protocol for its detail — and pin your favorites to the top.</p><button data-act="hint" aria-label="Dismiss">${svg(I.x, 16)}</button></div>` : ''
    body.innerHTML = `${banner}
      <div class="card hero">
        <div class="lbl hl">Total value locked</div>
        <div class="big" aria-live="polite">${esc(money(shownTotal ?? totalNow))}</div>
        <div class="sub"><span class="chg"></span><span class="mut rl"></span></div>
        <div class="chart" role="img" aria-label="Total DeFi TVL history"></div>
        <div class="seg" role="tablist">${RANGES.map(([r]) => `<button role="tab" data-range="${r}" class="${r === ui.range ? 'on' : ''}">${r}</button>`).join('')}</div>
        <div class="cbar" style="display:none"><div class="bar">${segs.map((s) => `<i style="--c:${s.c};flex:${Math.max(s.v, dcTotal * 0.004)}"></i>`).join('')}</div></div>
      </div>
      ${hint}
      <div class="card dom rest">
        <div class="domh"><h2>Where the money sits</h2><span class="mut" style="font-size:13px">${esc(PCT0.format(domChains[0].tvl / dcTotal))} on ${esc(domChains[0].name)}</span></div>
        <div class="bar">${segs.map((s, i) => `<i style="--c:${s.c};flex:${Math.max(s.v, dcTotal * 0.004)};animation-delay:${i * 50}ms"></i>`).join('')}</div>
        <div class="legend">${segs.map((s) => `<button class="lg" ${s.name !== 'Others' ? `data-chain="${esc(s.name)}"` : 'data-act="allchains"'} style="--c:${s.c}"><i></i>${esc(s.name)} <em>${esc(PCT0.format(s.v / dcTotal))}</em></button>`).join('')}</div>
      </div>
      <div class="rest">
        ${pinnedHtml(dcTotal)}
        <div class="tabs" role="tablist"><button role="tab" data-tab="c" class="${ui.tab === 'c' ? 'on' : ''}">Chains</button><button role="tab" data-tab="p" class="${ui.tab === 'p' ? 'on' : ''}">Protocols</button></div>
        <div class="tabbody">${ui.tab === 'c' ? chainsHtml(dcTotal) : protosHtml()}</div>
        <p class="foot">Live from DefiLlama · TVL excludes borrowed and staked governance tokens.<br>Refreshes every 10 minutes while open.</p>
      </div>`
    scroller.scrollTop = keepScroll
    heroRefs = { big: $('.big', body), chg: $('.chg', body), rl: $('.rl', body), hl: $('.hl', body) }
    heroChart = makeChart($('.chart', body), {
      onScrub: (p, first) => {
        if (!p) { setHero(); return }
        heroRefs.big.textContent = money(p[1])
        heroRefs.hl.textContent = DAY.format(new Date(p[0] * 1000))
        setChg(heroRefs.chg, first?.[1] ? p[1] / first[1] - 1 : null)
        heroRefs.rl.textContent = 'since ' + sinceFmt(first[0], p[0])
      }
    })
    setHeroRange(prevTotal, !quiet)
  }
  function setChg(el, r) {
    el.className = 'chg ' + (r == null ? 'fl' : r > 0.0005 ? 'up' : r < -0.0005 ? 'dn' : 'fl')
    el.textContent = (r > 0.0005 ? '▲ ' : r < -0.0005 ? '▼ ' : '') + signPct(r).replace(/^[+−]/, '')
  }
  function setHero() {
    if (!data || !heroRefs) return
    const pts = sliceRange(data.total, ui.range)
    const a = pts[0]?.[1]; const b = pts[pts.length - 1]?.[1]
    heroRefs.hl.textContent = 'Total value locked'
    heroRefs.big.textContent = money(b)
    setChg(heroRefs.chg, a ? b / a - 1 : null)
    heroRefs.rl.textContent = ui.range === 'All' ? 'since ' + MON.format(new Date(pts[0][0] * 1000)) : `past ${RANGES.find((r) => r[0] === ui.range)[1] === 365 ? 'year' : RANGES.find((r) => r[0] === ui.range)[1] + ' days'}`
  }
  function setHeroRange(prevTotal, animate) {
    const pts = sliceRange(data.total, ui.range)
    heroChart.set(downsample(pts), { animate })
    setHero()
    const to = pts[pts.length - 1][1]
    const from = shownTotal == null ? (prevTotal ?? to * 0.94) : shownTotal
    shownTotal = to
    tween('hero', from, to, (v) => { if (heroRefs?.big && !heroChart.el.classList.contains('scrub')) heroRefs.big.textContent = money(v) })
  }

  const deltaVs = (kind, key, now) => {
    const b = base?.[kind]?.[key] * (base?.u || 1)
    if (!b || !now) return null
    return now / b - 1
  }
  const deltaHtml = (r) => r == null || Math.abs(r) < 0.0005 ? '' : `<small class="${r > 0 ? 'up' : 'dn'}">${esc(signPct(r))}</small>`
  const baseLabel = () => base ? `vs ${DAYs.format(new Date(base.t))}` : 'share of DeFi'

  function chainRow(c, i, dcTotal, opts = {}) {
    const share = c.tvl / dcTotal
    const d = deltaVs('c', c.name, c.tvl)
    const pinned = pins.has(pinKey('c', c.name))
    return `<button class="row stag" style="animation-delay:${Math.min(i, 12) * 35}ms" data-chain="${esc(c.name)}">
      ${opts.noRank ? '' : `<span class="rk">${i + 1}</span>`}${ico('c', c.name, c.name, chainColor(c.name))}
      <span class="nm"><b><span>${esc(c.name)}</span>${pinned && !opts.noRank ? `<span class="pinmark">${svg(I.star, 12, 2.4)}</span>` : ''}</b>
        <span class="sh" style="--c:${chainColor(c.name)}"><i style="width:${Math.max(1.5, Math.min(100, share * 100 / (data.chains[0].tvl / dcTotal))).toFixed(1)}%;animation-delay:${Math.min(i, 12) * 35 + 120}ms"></i></span></span>
      <span class="vl"><b>${esc(money(c.tvl))}</b>${d != null ? deltaHtml(d) || `<small>${esc(PCT.format(share))}</small>` : `<small>${esc(PCT.format(share))}</small>`}</span></button>`
  }
  function protoRow(p, i, opts = {}) {
    const share = p.tvl / data.total[data.total.length - 1][1]
    const d = deltaVs('p', p.id, p.tvl)
    const pinned = pins.has(pinKey('p', p.id))
    const sub = `${p.cat} · ${p.n === 1 ? (p.chains[0]?.[0] || '1 chain') : p.n + ' chains'}`
    return `<button class="row stag" style="animation-delay:${Math.min(i, 12) * 35}ms" data-proto="${esc(p.id)}">
      ${opts.noRank ? '' : `<span class="rk">${opts.rank ?? i + 1}</span>`}${ico('p', p.slug, p.name, catColor(p.cat))}
      <span class="nm"><b><span>${esc(p.name)}</span>${pinned && !opts.noRank ? `<span class="pinmark">${svg(I.star, 12, 2.4)}</span>` : ''}</b><small>${esc(sub)}</small></span>
      <span class="vl"><b>${esc(money(p.tvl))}</b>${d != null ? deltaHtml(d) || `<small>${esc(PCT.format(share))}</small>` : `<small>${esc(PCT.format(share))}</small>`}</span></button>`
  }
  function pinnedHtml(dcTotal) {
    if (!pins.size) return ''
    const rows = [...pins.values()].sort((a, b) => a.at - b.at).map((pin, i) => {
      if (pin.kind === 'c') { const c = data.chains.find((x) => x.name === pin.ref); return c ? chainRow(c, i, dcTotal, { noRank: true }) : '' }
      const p = data.protos.find((x) => x.id === pin.ref); return p ? protoRow(p, i, { noRank: true }) : ''
    }).join('')
    if (!rows) return ''
    return `<div class="sech"><h2>Pinned</h2><span class="mut" style="font-size:12.5px">${esc(baseLabel())}</span></div><div class="card list">${rows}</div>`
  }
  function chainsHtml(dcTotal) {
    const n = ui.more ? 40 : 12
    const rows = data.chains.slice(0, n).map((c, i) => chainRow(c, i, dcTotal)).join('')
    return `<div class="sech"><h2>Top chains</h2><span class="mut" style="font-size:12.5px">${esc(baseLabel())}</span></div>
      <div class="card list">${rows}</div>
      ${data.chains.length > 12 ? `<button class="more" data-act="more">${ui.more ? 'Show fewer' : `Show top 40 of ${data.chains.length}`}</button>` : ''}`
  }
  function protoCats() {
    const sums = new Map()
    for (const p of data.protos.slice(0, 100)) sums.set(p.cat, (sums.get(p.cat) || 0) + p.tvl)
    return ['All', ...[...sums].sort((a, b) => b[1] - a[1]).slice(0, 9).map((x) => x[0]).filter((c) => c !== 'Other')]
  }
  function protosHtml() {
    if (!data.protos.length) {
      return `<div class="card err"><div class="wi">${svg(I.warn, 26)}</div><h3>Protocols didn't load</h3><p>${esc(protoErr || 'No protocol data yet.')}</p><button class="btn" data-act="retry">${svg(I.refresh, 18)} Retry</button></div>`
    }
    const cats = protoCats()
    if (!cats.includes(ui.cat)) ui.cat = 'All'
    const list = data.protos.filter((p) => ui.cat === 'All' || p.cat === ui.cat)
    const n = ui.more ? 50 : 15
    const rows = list.slice(0, n).map((p, i) => protoRow(p, i)).join('')
    return `<div class="chips">${cats.map((c) => `<button class="chip${c === ui.cat ? ' on' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}</div>
      ${protoErr ? `<div class="banner">${svg(I.warn, 18)}<p>Protocols may be out of date. ${esc(protoErr)}</p><button class="btn sm ghost" data-act="retry">Retry</button></div>` : ''}
      <div class="sech"><h2>${ui.cat === 'All' ? 'Top protocols' : esc(ui.cat)}</h2><span class="mut" style="font-size:12.5px">${esc(base ? baseLabel() : 'share of DeFi')}</span></div>
      <div class="card list">${rows || '<p class="foot" style="padding:24px">Nothing in this category right now.</p>'}</div>
      ${list.length > 15 ? `<button class="more" data-act="more">${ui.more ? 'Show fewer' : `Show top ${Math.min(50, list.length)}`}</button>` : ''}`
  }
  function repaintTab() {
    const dcTotal = dcSum()
    const tb = $('.tabbody', body)
    if (tb) tb.innerHTML = ui.tab === 'c' ? chainsHtml(dcTotal) : protosHtml()
    body.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === ui.tab))
  }

  // ── Detail sheets ─────────────────────────────────────────────────────────
  let sheet = null
  function openSheet(head, html) {
    if (sheet) sheet.close(true)
    const layer = document.createElement('div')
    layer.className = 'layer'
    layer.innerHTML = `<div class="scrim" data-close></div><div class="sheet" role="dialog" aria-modal="true">
      <div class="grab"><span></span></div><div class="shh">${head}<button class="ib" data-close aria-label="Close">${svg(I.x, 20)}</button></div>
      <div class="shb">${html}</div></div>`
    app.appendChild(layer)
    const panel = layer.querySelector('.sheet')
    void layer.offsetHeight
    layer.classList.add('open')
    const s = { layer, panel, body: layer.querySelector('.shb'), closed: false }
    const onKey = (e) => { if (e.key === 'Escape') s.close() }
    document.addEventListener('keydown', onKey)
    s.close = (instant) => {
      if (s.closed) return
      s.closed = true
      document.removeEventListener('keydown', onKey)
      if (sheet === s) sheet = null
      layer.classList.remove('open')
      panel.style.transform = ''
      if (instant || reduced) layer.remove(); else later(() => layer.remove(), 360)
    }
    layer.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) s.close() })
    let sy = 0; let dy = 0; let dragging = false
    const down = (e) => { if (!e.target.closest('.grab,.shh') || e.target.closest('button')) return; dragging = true; sy = e.clientY; dy = 0; panel.classList.add('drag'); panel.setPointerCapture?.(e.pointerId) }
    const move = (e) => { if (!dragging) return; dy = Math.max(0, e.clientY - sy); panel.style.transform = `translateY(${dy}px)` }
    const up = () => { if (!dragging) return; dragging = false; panel.classList.remove('drag'); if (dy > 90) s.close(); else panel.style.transform = '' }
    panel.addEventListener('pointerdown', down); panel.addEventListener('pointermove', move)
    panel.addEventListener('pointerup', up); panel.addEventListener('pointercancel', up)
    sheet = s
    return s
  }
  const pinBtn = (kind, ref, name) => {
    const on = pins.has(pinKey(kind, ref))
    return `<button class="pin${on ? ' on' : ''}" data-pin="${kind}" data-ref="${esc(ref)}" data-name="${esc(name)}">${svg(I.star, 16, 2.2)}<span>${on ? 'Pinned' : 'Pin'}</span></button>`
  }

  function openChain(name) {
    const c = data.chains.find((x) => x.name === name)
    if (!c) return
    const dcTotal = dcSum()
    const rank = data.chains.indexOf(c) + 1
    const color = chainColor(c.name)
    const top = data.protos.map((p) => ({ p, v: p.chains.find((x) => x[0] === c.name)?.[1] || 0 })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v).slice(0, 6)
    const head = `${ico('c', c.name, c.name, color, 42)}<span class="nm"><b><span>${esc(c.name)}</span></b><small>#${rank} chain${c.sym ? ' · ' + esc(c.sym) : ''}</small></span>${pinBtn('c', c.name, c.name)}`
    const s = openSheet(head, `
      <div class="lbl sl">TVL on ${esc(c.name)}</div>
      <div class="big sb" style="font-size:38px">${esc(money(c.tvl))}</div>
      <div class="sub"><span class="chg sc fl">—</span><span class="mut sr">loading history…</span></div>
      <div class="chart sm"></div>
      <div class="seg">${RANGES.map(([r]) => `<button data-srange="${r}" class="${r === ui.range ? 'on' : ''}">${r}</button>`).join('')}</div>
      <div class="stats"><div class="stat"><small>24h</small><b class="s1">—</b></div><div class="stat"><small>7 days</small><b class="s7">—</b></div><div class="stat"><small>30 days</small><b class="s30">—</b></div><div class="stat"><small>1 year</small><b class="s365">—</b></div></div>
      <div class="kv"><div><small>Share of DeFi</small><b>${esc(PCT.format(c.tvl / dcTotal))}</b></div><div><small>All-time high</small><b class="ath">—</b></div></div>
      ${top.length ? `<div class="h3">Biggest protocols on ${esc(c.name)}</div><div class="list" style="margin:0 -14px">${top.map((x, i) => protoRowOn(x.p, x.v, c.tvl, i)).join('')}</div>` : ''}
    `)
    const refs = { big: $('.sb', s.body), chg: $('.sc', s.body), rl: $('.sr', s.body), hl: $('.sl', s.body) }
    let range = ui.range
    const chart = makeChart($('.chart', s.body), {
      color, color2: color,
      onScrub: (p, first) => {
        if (!p) { setTop(); return }
        refs.big.textContent = money(p[1]); refs.hl.textContent = DAY.format(new Date(p[0] * 1000))
        setChg(refs.chg, first?.[1] ? p[1] / first[1] - 1 : null); refs.rl.textContent = 'since ' + sinceFmt(first[0], p[0])
      }
    })
    let hist = chainHist.get(c.name) || null
    function setTop() {
      refs.hl.textContent = `TVL on ${c.name}`
      if (!hist) return
      const pts = sliceRange(hist, range)
      const a = pts[0]?.[1]; const b = c.tvl || pts[pts.length - 1]?.[1]
      refs.big.textContent = money(b)
      setChg(refs.chg, a ? b / a - 1 : null)
      refs.rl.textContent = range === 'All' ? 'since ' + MON.format(new Date(pts[0][0] * 1000)) : 'past ' + (range === '1Y' ? 'year' : RANGES.find((r) => r[0] === range)[1] + ' days')
    }
    function fill() {
      chart.set(downsample(sliceRange(hist, range)))
      setTop()
      const lastV = hist[hist.length - 1][1]
      const back = (days) => { const t = hist[hist.length - 1][0] - days * 86400; let p = null; for (let i = hist.length - 1; i >= 0; i--) { if (hist[i][0] <= t) { p = hist[i]; break } } return p && p[1] > 0 ? lastV / p[1] - 1 : null }
      for (const dd of [1, 7, 30, 365]) { const el = $('.s' + dd, s.body); const r = back(dd); el.textContent = signPct(r); el.className = 's' + dd + (r == null ? '' : r > 0 ? ' up' : r < 0 ? ' dn' : '') }
      let ath = hist[0]
      for (const p of hist) if (p[1] > ath[1]) ath = p
      const ab = $('.ath', s.body)
      ab.innerHTML = `${esc(money(ath[1]))} <span class="mut" style="font-size:12.5px;font-weight:650">${lastV >= ath[1] * 0.995 ? 'now' : esc(signPct(lastV / ath[1] - 1))}</span>`
      ab.title = DAY.format(new Date(ath[0] * 1000))
    }
    async function fetchHist() {
      chart.el.innerHTML = '<div class="msg"><div class="sk" style="position:absolute;inset:0;border-radius:16px"></div></div>'
      refs.rl.textContent = 'loading history…'
      try {
        const raw = await get('/v2/historicalChainTvl/' + encodeURIComponent(c.name))
        const pts = parseTotal(raw).filter((p) => p[1] >= 0)
        if (pts.length < 2) throw new Error(`No history published for ${c.name}.`)
        hist = pts
        chainHist.set(c.name, pts)
        if (!s.closed) fill()
      } catch (e) {
        if (s.closed) return
        refs.rl.textContent = 'history unavailable'
        chart.error(`<div>${esc(e?.message || 'Could not load history.')}<br><button class="btn sm ghost" data-act="shist" style="margin-top:10px">Retry</button></div>`)
      }
    }
    s.body.addEventListener('click', (e) => {
      const r = e.target.closest('[data-srange]')
      if (r) { range = r.dataset.srange; s.body.querySelectorAll('[data-srange]').forEach((b) => b.classList.toggle('on', b === r)); if (hist) fill(); return }
      if (e.target.closest('[data-act=shist]')) fetchHist()
    })
    if (hist) fill(); else fetchHist()
  }
  function protoRowOn(p, v, chainTvl, i) {
    return `<button class="row stag" style="animation-delay:${i * 35}ms" data-proto="${esc(p.id)}">${ico('p', p.slug, p.name, catColor(p.cat), 34)}
      <span class="nm"><b><span>${esc(p.name)}</span></b><small>${esc(p.cat)}</small></span>
      <span class="vl"><b>${esc(money(v))}</b><small>${p.n > 1 ? esc(p.n + ' chains') : 'Only here'}</small></span></button>`
  }

  function openProto(id) {
    const p = data.protos.find((x) => x.id === id)
    if (!p) return
    const rank = data.protos.indexOf(p) + 1
    const totalNow = data.total[data.total.length - 1][1]
    const chainSum = p.chains.reduce((s, x) => s + x[1], 0)
    const other = Math.max(0, p.tvl - chainSum)
    const rows = p.chains.slice(0, 6)
    const d = deltaVs('p', p.id, p.tvl)
    const head = `${ico('p', p.slug, p.name, catColor(p.cat), 42)}<span class="nm"><b><span>${esc(p.name)}</span></b><small>#${rank} · ${esc(p.cat)}</small></span>${pinBtn('p', p.id, p.name)}`
    const maxV = rows[0]?.[1] || 1
    openSheet(head, `
      <div class="lbl">Total value locked</div>
      <div class="big" style="font-size:38px">${esc(money(p.tvl))}</div>
      <div class="sub">${d != null ? `<span class="chg ${d > 0 ? 'up' : d < 0 ? 'dn' : 'fl'}">${d > 0 ? '▲ ' : d < 0 ? '▼ ' : ''}${esc(signPct(d).replace(/^[+−]/, ''))}</span><span class="mut">since ${esc(DAYs.format(new Date(base.t)))}</span>` : `<span class="mut">${esc(PCT.format(p.tvl / totalNow))} of all DeFi TVL</span>`}</div>
      <div class="kv"><div><small>Share of DeFi</small><b>${esc(PCT.format(p.tvl / totalNow))}</b></div><div><small>Mcap / TVL</small><b>${p.mcap ? esc(NUM2.format(p.mcap / p.tvl)) + '×' : '—'}</b></div>
        <div><small>Market cap</small><b>${p.mcap ? esc(money(p.mcap)) : 'No token'}</b></div><div><small>Deployed on</small><b>${p.n} chain${p.n === 1 ? '' : 's'}</b></div></div>
      ${rows.length ? `<div class="h3">Where its TVL sits</div>
      ${rows.map((x) => `<div class="cb"><span class="n">${esc(x[0])}</span><span class="t" style="--c:${chainColor(x[0])}"><i style="width:${Math.max(2, (x[1] / maxV) * 100).toFixed(1)}%"></i></span><span class="v">${esc(money(x[1]))}</span></div>`).join('')}
      ${p.n > rows.length && other > 0 ? `<div class="cb mut"><span class="n">${p.n - rows.length} more</span><span class="t"></span><span class="v">${esc(money(other))}</span></div>` : ''}` : ''}
      <p class="foot" style="margin-top:14px">Per-chain values exclude borrowed and staked tokens, so they can sum to less than the total.</p>
    `)
  }

  // ── Events ────────────────────────────────────────────────────────────────
  app.addEventListener('click', (e) => {
    const t = e.target
    if (t.closest('.layer') && !t.closest('[data-chain],[data-proto],[data-pin]')) return
    const pin = t.closest('[data-pin]')
    if (pin) { togglePin(pin.dataset.pin, pin.dataset.ref, pin.dataset.name, pin); return }
    const ch = t.closest('[data-chain]')
    if (ch && data) { if (t.closest('.layer')) sheet?.close(true); openChain(ch.dataset.chain); return }
    const pr = t.closest('[data-proto]')
    if (pr && data) { if (t.closest('.layer')) sheet?.close(true); openProto(pr.dataset.proto); return }
    const rg = t.closest('[data-range]')
    if (rg && data) {
      ui.range = rg.dataset.range; saveUi()
      body.querySelectorAll('[data-range]').forEach((b) => b.classList.toggle('on', b === rg))
      heroChart.set(downsample(sliceRange(data.total, ui.range)))
      setHero(); return
    }
    const tb = t.closest('[data-tab]')
    if (tb && data) { if (ui.tab !== tb.dataset.tab) { ui.tab = tb.dataset.tab; ui.more = false; saveUi(); repaintTab() } return }
    const cat = t.closest('[data-cat]')
    if (cat && data) { ui.cat = cat.dataset.cat; ui.more = false; saveUi(); repaintTab(); cat.scrollIntoView?.({ inline: 'nearest', block: 'nearest' }); return }
    const act = t.closest('[data-act]')?.dataset.act
    if (act === 'retry') { load(); return }
    if (act === 'more') { ui.more = !ui.more; repaintTab(); return }
    if (act === 'allchains') { if (ui.tab !== 'c') { ui.tab = 'c'; saveUi(); repaintTab() } $('.tabs', body)?.scrollIntoView?.({ behavior: reduced ? 'auto' : 'smooth', block: 'start' }); return }
    if (act === 'hint') { ui.hintDone = true; saveUi(); const h = $('.hint', body); if (h) h.remove(); return }
  })
  rfBtn.addEventListener('click', () => load())

  ctx.onCleanup?.(() => {
    alive = false
    clearTimeout(poll); clearInterval(liveTick); clearTimeout(toastT)
    for (const t of timers) clearTimeout(t)
    timers.clear()
    if (raf) cancelAnimationFrame(raf)
    ro.disconnect()
    try { offPause?.(); offResume?.(); offTheme?.() } catch {}
    sheet?.close(true)
    style.remove()
  })

  // ── Boot: paint cache (or skeleton) first, then fetch ─────────────────────
  if (data) { paint(); setLive() } else paintSkeleton()
  await loadPins()
  if (data && pins.size) paint(undefined, true)
  await load(data ? 'boot' : 'user')
}
