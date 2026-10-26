// nexow:mobile-ready
// Meditate — a quiet meditation timer. Choose how long to sit on a dial, pick a bell (singing
// bowl, temple gong, bright chime or woodblock), optional interval bells, a settle-in countdown
// and a soft ambience (rain, waves, warm noise). Every sound is synthesised on the device with
// Web Audio — no files, no network. Each day you sit adds a bead to a 28-bead mala, so the
// streak is something you can see; a week chart, totals and a history you can prune sit below.
//
// STORAGE (ctx.store — one key per session so two devices never clobber each other)
//   s:<id> -> { id, at (start ms), day 'YYYY-MM-DD', secs (seconds sat), plan (planned seconds),
//              done (reached the end), bell, feel (calm|clear|grateful|sleepy|restless|null),
//              logged? (added by hand), sample? (true on the first-run examples) }
//   live   -> the session in progress { id, at, warm, dur, bell, iv, amb, pausedMs, pausedAt }
//             so a reload or a second device picks it up where it was
//   meta   -> { seeded: true }   examples are only ever added once
// ctx.state keeps UI prefs only: min, bell, iv, warm, amb, goal (daily minutes), all.
// Timing never decrements a counter: the session keeps its start timestamp and the paused
// total, so it stays exact across pauses, frame drops, backgrounding and reloads.

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('mdw')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })

  // ───────────────────────── colour ─────────────────────────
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
  let dark = false
  let C = {}
  function applyVars() {
    dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    // Lotus at dusk: a deep rose with an apricot glow, on blush (light) or plum night (dark).
    const ac = dark ? '#f590bf' : '#b0336a'
    const ac2 = dark ? '#ffb38a' : '#e5835a'
    const bg = dark ? mix(bg0, '#2b0f26', 0.3) : mix(bg0, '#fbedf1', 0.82)
    C = {
      bg, tx, ac, ac2,
      sf: dark ? mix(bg, '#ffffff', 0.055) : '#ffffff',
      mu: mix(tx, bg, 0.46),
      track: dark ? mix(bg, tx, 0.12) : mix('#ffffff', '#5a1d40', 0.09),
      s0: dark ? mix(bg0, '#2a0f28', 0.55) : '#fde8ee',
      s1: dark ? mix(bg0, '#160a1e', 0.6) : '#ead8f0'
    }
    const V = {
      '--bg': bg,
      '--sf': C.sf,
      '--sf2': dark ? mix(bg, '#ffffff', 0.1) : mix('#ffffff', ac, 0.07),
      '--tx': tx,
      '--mu': C.mu,
      '--hair': dark ? mix(bg, tx, 0.14) : mix('#ffffff', '#5a1d40', 0.12),
      '--ac': ac, '--ac2': ac2,
      '--ac-soft': dark ? mix(bg, ac, 0.2) : mix('#ffffff', ac, 0.1),
      '--ac-ink': dark ? '#2a0a1e' : '#ffffff',
      '--track': C.track,
      '--ok': dark ? '#7ddcae' : '#13895a',
      '--del': dark ? '#f87171' : '#d42a2a',
      '--shadow': dark ? 'none' : '0 1px 2px rgba(90,20,60,.05), 0 10px 28px rgba(90,20,60,.08)',
      '--border': dark ? `1px solid ${mix(bg, tx, 0.11)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(50,10,35,.3)',
      '--s0': C.s0, '--s1': C.s1
    }
    for (const k in V) app.style.setProperty(k, V[k])
    root.style.background = bg
    app.style.colorScheme = dark ? 'dark' : 'light'
  }

  // ───────────────────────── helpers ─────────────────────────
  const LOC = 'en-US'
  const nf = new Intl.NumberFormat(LOC)
  const nf1 = new Intl.NumberFormat(LOC, { maximumFractionDigits: 1 })
  const pad = (n) => String(n).padStart(2, '0')
  const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
  const midnight = (ms) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }
  const addDays = (ms, n) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime() }
  const fmtTime = new Intl.DateTimeFormat(LOC, { hour: 'numeric', minute: '2-digit' })
  const fmtWk = new Intl.DateTimeFormat(LOC, { weekday: 'short' })
  const fmtMed = new Intl.DateTimeFormat(LOC, { weekday: 'short', month: 'short', day: 'numeric' })
  const fmtLong = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'short', day: 'numeric' })
  const fmtNarrow = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const mmss = (s) => { s = Math.max(0, Math.ceil(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}` }
  const mins = (secs) => { const m = Math.round(secs / 60); return m < 60 ? `${m} min` : (m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`) }
  function dayWord(ms, now) {
    const d = Math.round((midnight(ms) - midnight(now)) / 864e5)
    if (d === 0) return 'Today'
    if (d === -1) return 'Yesterday'
    if (d > -7 && d < 0) return fmtWk.format(ms)
    return fmtMed.format(ms)
  }
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    chev: '<path d="M9 6l6 6-6 6"/>',
    check: '<path d="M5 12.5l4.2 4.2L19 7"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
    pause: '<path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="3.2"/>',
    bell: '<path d="M6 16.5h12l-1.6-2.2V10a4.4 4.4 0 0 0-8.8 0v4.3z"/><path d="M10.2 19a1.9 1.9 0 0 0 3.6 0"/>',
    repeat: '<path d="M17 3.5l3 3-3 3"/><path d="M4 11.5v-1a4 4 0 0 1 4-4h12"/><path d="M7 20.5l-3-3 3-3"/><path d="M20 12.5v1a4 4 0 0 1-4 4H4"/>',
    hourglass: '<path d="M7 3.5h10M7 20.5h10M8 3.5c0 4.5 8 4.5 8 8.5s-8 4-8 8.5M16 3.5c0 4.5-8 4.5-8 8.5s8 4 8 8.5"/>',
    wave: '<path d="M3 9c2.2 0 2.2-2 4.5-2S9.7 9 12 9s2.2-2 4.5-2S18.8 9 21 9"/><path d="M3 15c2.2 0 2.2-2 4.5-2s2.2 2 4.5 2 2.2-2 4.5-2 2.3 2 4.5 2"/>',
    target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
    lotus: '<path d="M12 19.5c-3.2-1.9-4.6-5-4.6-8.1 0-2 .9-4.1 4.6-6.9 3.7 2.8 4.6 4.9 4.6 6.9 0 3.1-1.4 6.2-4.6 8.1z"/><path d="M12 19.5c-4.8.2-8.6-2.8-9.4-7.4 2.2-.4 4.2 0 5.8 1"/><path d="M12 19.5c4.8.2 8.6-2.8 9.4-7.4-2.2-.4-4.2 0-5.8 1"/>',
    note: '<path d="M5 4.5h10l4 4v11H5z"/><path d="M14.5 4.5v4.5h4.5M8.5 13h7M8.5 16.5h5"/>'
  }

  // ───────────────────────── options ─────────────────────────
  const BELLS = [
    { k: 'bowl', n: 'Singing bowl', d: 'Warm and long, with a slow shimmer' },
    { k: 'gong', n: 'Temple gong', d: 'Deep and wide, fades for a long time' },
    { k: 'chime', n: 'Bright chime', d: 'Clear, light and short' },
    { k: 'wood', n: 'Woodblock', d: 'A soft knock — barely a sound' }
  ]
  const BELL = Object.fromEntries(BELLS.map((b) => [b.k, b]))
  const IVS = [0, 60, 120, 180, 300, 600]
  const ivName = (s) => (s ? (s === 60 ? 'Every minute' : `Every ${s / 60} min`) : 'Off')
  const WARMS = [0, 5, 10, 15, 30]
  const warmName = (s) => (s ? `${s} seconds` : 'None')
  const AMBS = [
    { k: 'off', n: 'Silence', d: 'Only the bells' },
    { k: 'rain', n: 'Soft rain', d: 'A light, even patter' },
    { k: 'waves', n: 'Ocean waves', d: 'Slow swells, about one every 12 seconds' },
    { k: 'brown', n: 'Warm noise', d: 'A low, steady hush that masks the room' }
  ]
  const AMB = Object.fromEntries(AMBS.map((a) => [a.k, a]))
  const GOALS = [5, 10, 15, 20, 30, 45, 60]
  const PRESETS = [3, 5, 10, 15, 20, 30, 45]
  const MAXMIN = 90
  const FEELS = [
    { k: 'calm', n: 'Calm' }, { k: 'clear', n: 'Clear' }, { k: 'grateful', n: 'Grateful' },
    { k: 'sleepy', n: 'Sleepy' }, { k: 'restless', n: 'Restless' }
  ]
  const FEEL = Object.fromEntries(FEELS.map((f) => [f.k, f]))
  const CUES = [
    'Let the breath breathe itself.', 'Notice the weight of your body on the seat.',
    'When the mind wanders, gently come back.', 'Soften the jaw, the shoulders, the hands.',
    'Nothing to fix. Just notice.', 'Feel the air, cool in and warm out.',
    'Sounds come and go. Let them.', 'Rest in the space between breaths.',
    'Every return to the breath is the practice.', 'Be here for this one breath.'
  ]

  // ───────────────────────── DOM shell ─────────────────────────
  root.innerHTML = ''
  const app = document.createElement('div')
  app.id = 'md-app'
  app.innerHTML = `
<style>
#root.mdw{overflow:hidden!important;padding:0!important;padding-bottom:0!important;touch-action:manipulation}
#root.mdw>#md-app{overflow:hidden!important;min-height:0}
#md-app{position:relative;display:flex;flex-direction:column;height:100%;min-height:100%;width:100%;max-width:none!important;overflow:hidden!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-size:15px;line-height:1.35;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
#md-app *{box-sizing:border-box}
#root #md-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;min-height:0;font-size:inherit;overflow-wrap:normal;white-space:nowrap;-webkit-tap-highlight-color:transparent}
#root #md-app svg{max-height:none!important}
#root #md-app canvas{max-width:none!important;max-height:none!important}
#root #md-app :is(h1,h2,p,label,li){overflow-wrap:normal}
#md-app .ic{width:20px;height:20px;flex:none}
#md-app .scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom))}
#md-app .hd{display:flex;align-items:flex-end;gap:12px;padding:4px 2px 0}
#md-app .hd .t{flex:1;min-width:0}
#md-app .eyebrow{font-size:13px;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#md-app h1{margin:2px 0 0;font-size:34px;line-height:1.05;font-weight:800;letter-spacing:-.025em;white-space:nowrap}
#root #md-app .goalp{height:44px;padding:0 14px;border-radius:22px;display:flex;align-items:center;gap:6px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);font-size:15px;font-weight:750;flex:none;margin-bottom:1px}
#md-app .goalp .ic{width:17px;height:17px;color:var(--ac)}
#root #md-app :is(.goalp,.cta,.chip,.orow,.opt,.hrow,.more,.clr,.iconbtn,.feel,.ctl,.ghost,.save,.del,.tryex,.logb,.hcta):active{transform:scale(.96)}
#md-app .banner{display:flex;align-items:center;gap:10px;margin-top:12px;padding:10px 10px 10px 14px;border-radius:18px;background:var(--ac-soft);color:var(--tx);font-size:13.5px;font-weight:600;line-height:1.3}
#md-app .banner span{flex:1;min-width:0}
#root #md-app .clr{height:36px;padding:0 14px;border-radius:18px;background:var(--sf);color:var(--ac);font-weight:750;font-size:14px;flex:none}
/* hero: the mala */
#md-app .card{margin-top:14px;background:var(--sf);border-radius:24px;border:var(--border);box-shadow:var(--shadow)}
#md-app .hero{position:relative;padding:14px 14px 16px;border-radius:28px;overflow:hidden;background:radial-gradient(120% 80% at 50% 0%,color-mix(in srgb,var(--ac2) 12%,var(--sf)),var(--sf) 70%)}
#md-app .malaw{position:relative;width:min(100%,290px);aspect-ratio:1;margin:0 auto}
#root #md-app .malaw>svg{position:absolute;inset:0;width:100%;height:100%;max-width:none!important}
#md-app .bead{transform-box:fill-box;transform-origin:center;animation:md-pop .5s cubic-bezier(.3,1.5,.5,1) both}
#md-app .ctr{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;pointer-events:none}
#md-app .ctr .lt{width:28px;height:28px;color:var(--ac)}
#md-app .ctr .big{font-size:64px;font-weight:800;letter-spacing:-.04em;line-height:1;margin-top:2px}
#md-app .ctr .u{font-size:13px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--ac);margin-top:2px}
#md-app .ctr .s{margin-top:8px;font-size:13.5px;font-weight:600;color:var(--mu);max-width:176px!important;line-height:1.3}
#md-app .today{display:flex;align-items:center;gap:12px;margin-top:6px;padding:0 4px}
#md-app .today .tl{flex:1;min-width:0}
#md-app .today small{display:block;font-size:12px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu)}
#md-app .today b{display:block;font-size:17px;font-weight:780;white-space:nowrap}
#md-app .today b i{font-style:normal;color:var(--mu);font-weight:650}
#md-app .bar{height:8px;border-radius:4px;background:var(--track);overflow:hidden;margin-top:7px}
#md-app .bar i{display:block;height:100%;border-radius:4px;background:linear-gradient(90deg,var(--ac),var(--ac2));transition:width .8s cubic-bezier(.2,.8,.2,1)}
#md-app .today .pctb{font-size:22px;font-weight:800;color:var(--ac);flex:none}
#md-app .today .pctb.ok{color:var(--ok)}
#root #md-app .cta.hcta{display:none}
/* begin card + duration dial */
#md-app .go{padding:16px 0 16px}
#md-app .go .gh{display:flex;align-items:baseline;justify-content:space-between;padding:0 16px}
#md-app .go .gh small{font-size:12.5px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu)}
#md-app .go .val{font-size:40px;font-weight:800;letter-spacing:-.03em;line-height:1}
#md-app .go .val i{font-style:normal;font-size:17px;font-weight:700;color:var(--mu);margin-left:4px;letter-spacing:0}
#md-app .rulerw{position:relative;margin-top:10px;height:64px}
#root #md-app .ruler{position:absolute;inset:0;overflow-x:auto;overflow-y:hidden;scroll-snap-type:x mandatory;scrollbar-width:none;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain;max-width:none!important;
  -webkit-mask-image:linear-gradient(90deg,transparent,#000 22%,#000 78%,transparent);mask-image:linear-gradient(90deg,transparent,#000 22%,#000 78%,transparent)}
#md-app .ruler::-webkit-scrollbar{display:none}
#root #md-app .rt{display:flex;align-items:flex-start;height:100%;width:max-content;max-width:none!important;padding:0 calc(50% - 7px)}
#root #md-app .tk{position:relative;flex:none;width:14px;height:100%;scroll-snap-align:center;max-width:none!important}
#md-app .tk::before{content:"";position:absolute;left:6px;top:8px;width:2px;height:14px;border-radius:1px;background:var(--hair)}
#md-app .tk.f::before{height:26px;top:2px;background:var(--mu)}
#md-app .tk span{position:absolute;top:34px;left:7px;transform:translateX(-50%);font-size:12.5px;font-weight:700;color:var(--mu)}
#md-app .needle{position:absolute;left:50%;top:0;width:4px;height:32px;margin-left:-2px;border-radius:2px;background:var(--ac);pointer-events:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--ac) 18%,transparent)}
#md-app .chips{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;padding:2px 16px}
#md-app .chips::-webkit-scrollbar{display:none}
#root #md-app .chip{height:36px;padding:0 13px;border-radius:18px;background:var(--sf2);font-size:14px;font-weight:720;flex:none}
#root #md-app .chip.on{background:var(--ac);color:var(--ac-ink)}
#root #md-app .cta{position:relative;display:flex;align-items:center;justify-content:center;gap:10px;height:56px;border-radius:20px;color:var(--ac-ink);font-size:17px;font-weight:780;
  background:linear-gradient(120deg,var(--ac),var(--ac2));box-shadow:0 10px 24px color-mix(in srgb,var(--ac) 30%,transparent);transition:transform .15s}
#root #md-app .go .cta{width:calc(100% - 32px);margin:14px 16px 0}
#md-app .cta .ic{width:20px;height:20px}
#md-app .recipe{margin:10px 16px 0;text-align:center;font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* options list */
#md-app .opts{padding:4px 0;overflow:hidden}
#root #md-app .opt{display:flex;align-items:center;gap:12px;width:100%;height:56px;padding:0 14px 0 16px;text-align:left}
#md-app .opt+.opt{border-top:1px solid var(--hair)}
#md-app .opt .oi{width:32px;height:32px;border-radius:10px;display:grid;place-items:center;background:var(--ac-soft);color:var(--ac);flex:none}
#md-app .opt .oi .ic{width:18px;height:18px}
#md-app .opt .on{flex:1;min-width:0;font-size:15.5px;font-weight:680}
#md-app .opt .ov{font-size:15px;font-weight:600;color:var(--mu);overflow:hidden;text-overflow:ellipsis;max-width:46%}
#md-app .opt .chv{width:16px;height:16px;color:var(--hair)}
/* sections */
#md-app .sec{display:flex;align-items:center;justify-content:space-between;margin:22px 4px 0}
#md-app .sec h2{margin:0;font-size:20px;font-weight:800;letter-spacing:-.01em}
#root #md-app .logb{height:36px;padding:0 12px 0 9px;border-radius:18px;display:flex;align-items:center;gap:4px;color:var(--ac);background:var(--ac-soft);font-weight:750;font-size:14px}
#md-app .logb .ic{width:17px;height:17px}
#md-app .wk{padding:14px 14px 12px}
#md-app .sec .lg{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:700;color:var(--mu)}
#md-app .sec .lg i{width:16px;border-top:2px dashed var(--ac);opacity:.7}
#root #md-app .wk svg{display:block;width:100%;height:auto}
#md-app .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:10px}
#md-app .st{min-width:0;padding:10px 10px;border-radius:16px;background:var(--sf2)}
#md-app .st b{display:block;font-size:20px;font-weight:800;letter-spacing:-.02em;white-space:nowrap}
#md-app .st small{display:block;font-size:12px;font-weight:650;color:var(--mu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#md-app .hist{margin-top:10px;padding:2px 0;overflow:hidden}
#root #md-app .hrow{display:flex;align-items:center;gap:12px;width:100%;min-height:62px;padding:8px 14px;text-align:left;animation:md-in .4s both}
#md-app .hrow+.hrow{border-top:1px solid var(--hair)}
#md-app .hrow .dot{width:36px;height:36px;border-radius:18px;display:grid;place-items:center;flex:none;background:var(--ac-soft);color:var(--ac)}
#md-app .hrow .dot.part{background:var(--sf2);color:var(--mu)}
#md-app .hrow .dot .ic{width:18px;height:18px}
#md-app .hrow .hm{flex:1;min-width:0}
#md-app .hrow .hm b{display:block;font-size:15.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#md-app .hrow .hm>span{display:flex;align-items:center;min-width:0;font-size:13px;color:var(--mu);font-weight:600;white-space:nowrap}
#md-app .hrow .hm>span>span{min-width:0;overflow:hidden;text-overflow:ellipsis}
#md-app .hrow .hm .tag{flex:none;margin:0 6px 0 0}
#md-app .hrow .hv{font-size:16px;font-weight:800;flex:none}
#md-app .tag{display:inline-block;font-size:11px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;padding:2px 7px;border-radius:8px;background:var(--sf2);color:var(--mu);margin-left:6px;vertical-align:1px}
#md-app .hrow .hm em{font-style:normal;color:var(--ac);font-weight:700}
#root #md-app .more{display:block;width:100%;height:48px;border-top:1px solid var(--hair);color:var(--ac);font-weight:750;font-size:15px}
#md-app .empty{padding:22px 18px;text-align:center}
#md-app .empty .ic{width:34px;height:34px;color:var(--ac)}
#md-app .empty b{display:block;font-size:17px;margin-top:6px}
#md-app .empty p{margin:4px 0 14px;color:var(--mu);font-size:14px;line-height:1.4}
#root #md-app .tryex{height:44px;padding:0 18px;border-radius:22px;background:var(--ac-soft);color:var(--ac);font-weight:750;font-size:15px}
#md-app .foot{margin:18px 8px 4px;text-align:center;font-size:12.5px;color:var(--mu);line-height:1.4}
#md-app .sk{background:linear-gradient(90deg,var(--sf2) 0%,var(--sf) 50%,var(--sf2) 100%);background-size:200% 100%;animation:md-sh 1.2s linear infinite;border-radius:18px}
#md-app .err{margin-top:30px;padding:24px;text-align:center;background:var(--sf);border-radius:24px;border:var(--border);box-shadow:var(--shadow)}
#md-app .err b{display:block;font-size:18px}
#md-app .err p{color:var(--mu);margin:6px 0 16px}
#root #md-app .err .cta{width:100%}
/* the session — full screen */
#md-app .sess{display:none}
#root #md-app .sess{position:absolute;inset:0;z-index:30;max-width:none!important;max-height:none!important;overflow:hidden!important;background:linear-gradient(180deg,var(--s0),var(--s1));opacity:0;transform:scale(1.03);transition:opacity .45s,transform .45s cubic-bezier(.2,.8,.2,1)}
#root #md-app .sess.show{display:flex;flex-direction:column}
#root #md-app .sess.open{opacity:1;transform:none}
#md-app .sui{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;padding:max(16px,env(safe-area-inset-top)) 20px max(22px,env(safe-area-inset-bottom))}
#md-app .stop{width:100%;display:flex;align-items:center;justify-content:space-between;gap:10px;height:44px}
#md-app .stop .lb{font-size:12.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ac);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
#root #md-app .snd{height:34px;padding:0 12px;border-radius:17px;background:color-mix(in srgb,var(--ac) 14%,transparent);color:var(--ac);font-size:13px;font-weight:750;flex:none}
#md-app .stagew{flex:1;min-height:0;width:100%;display:flex;align-items:center;justify-content:center}
#md-app .stage{position:relative;flex:none}
#root #md-app .stage canvas{position:absolute;inset:0;display:block}
#md-app .tm{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;pointer-events:none}
#md-app .tm .ph{font-size:13px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--ac)}
#md-app .tm .clk{font-size:60px;font-weight:300;letter-spacing:-.02em;line-height:1.05;margin-top:4px;white-space:nowrap}
#md-app .tm .of{font-size:14.5px;font-weight:650;color:var(--tx);opacity:.72;margin-top:4px;white-space:nowrap}
#md-app .cue{min-height:44px;max-width:300px;text-align:center;font-size:16px;font-weight:550;line-height:1.4;color:var(--mu);transition:opacity .6s}
#md-app .ctls{display:flex;align-items:flex-end;justify-content:center;gap:28px;margin-top:14px}
#root #md-app .ctl{display:flex;flex-direction:column;align-items:center;gap:6px;font-size:12.5px;font-weight:700;color:var(--mu)}
#md-app .ctl .cb{width:56px;height:56px;border-radius:28px;display:grid;place-items:center;background:color-mix(in srgb,var(--sf) 70%,transparent);color:var(--tx);border:1px solid var(--hair)}
#md-app .ctl.main .cb{width:80px;height:80px;border-radius:40px;border:0;color:var(--ac-ink);background:linear-gradient(135deg,var(--ac),var(--ac2));box-shadow:0 12px 28px color-mix(in srgb,var(--ac) 35%,transparent)}
#md-app .ctl.main .cb .ic{width:30px;height:30px}
#md-app .conf{width:100%;max-width:360px;margin-top:10px;padding:16px;border-radius:24px;background:var(--sf);border:var(--border);box-shadow:var(--shadow);text-align:center;animation:md-in .3s both}
#md-app .conf b{display:block;font-size:18px}
#md-app .conf p{margin:4px 0 12px;color:var(--mu);font-size:14px}
#md-app .conf .row{display:grid;grid-template-columns:1fr 1fr;gap:8px}
#root #md-app .ghost{height:48px;border-radius:16px;background:var(--sf2);font-weight:750;font-size:15px}
#root #md-app .ghost.ac{background:var(--ac);color:var(--ac-ink)}
#root #md-app .ghost.dl{color:var(--del)}
#md-app .dn{flex:1;min-height:0;width:100%;max-width:380px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
#md-app .dn .lot{width:96px;height:96px;border-radius:48px;display:grid;place-items:center;color:var(--ac-ink);background:linear-gradient(135deg,var(--ac),var(--ac2));box-shadow:0 14px 34px color-mix(in srgb,var(--ac) 35%,transparent);animation:md-pop .6s cubic-bezier(.3,1.6,.5,1) both}
#md-app .dn .lot .ic{width:50px;height:50px;stroke-width:1.7}
#md-app .dn h2{margin:18px 0 0;font-size:28px;font-weight:800;letter-spacing:-.02em}
#md-app .dn .sub{margin-top:4px;font-size:16px;color:var(--mu);font-weight:600}
#md-app .dn .stk{display:inline-flex;align-items:center;gap:6px;margin-top:14px;padding:6px 14px;border-radius:16px;background:color-mix(in srgb,var(--ac) 13%,transparent);color:var(--ac);font-weight:800;font-size:14.5px}
#md-app .dn .b7{display:flex;gap:12px;margin-top:16px}
#md-app .dn .b7 div{display:flex;flex-direction:column;align-items:center;gap:5px;font-size:11.5px;font-weight:750;color:var(--mu)}
#md-app .dn .b7 i{display:block;width:20px;height:20px;border-radius:10px;background:var(--track)}
#md-app .dn .b7 i.on{background:radial-gradient(circle at 35% 30%,color-mix(in srgb,#fff 45%,var(--ac2)),var(--ac) 75%)}
#md-app .dn .b7 i.now{box-shadow:0 0 0 2.5px var(--bg),0 0 0 4.5px var(--ac)}
#md-app .dn .q{margin-top:24px;font-size:12.5px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--mu)}
#md-app .feels{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:10px;max-width:300px!important}
#root #md-app .feel{height:40px;padding:0 15px;border-radius:20px;background:color-mix(in srgb,var(--sf) 75%,transparent);border:1px solid var(--hair);font-weight:700;font-size:14.5px}
#root #md-app .feel.on{background:var(--ac);color:var(--ac-ink);border-color:transparent}
#root #md-app .dn .cta{width:100%;margin-top:26px}
/* sheet */
#md-app .layer{position:absolute;inset:0;z-index:20;display:none}
#root #md-app .layer{max-width:none!important;max-height:none!important;overflow:hidden!important}
#md-app .layer.show{display:block}
#md-app .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;transition:opacity .3s}
#md-app .layer.open .scrim{opacity:1}
#root #md-app .panel{position:absolute;left:0;right:0;bottom:0;max-width:none!important;max-height:90%!important;display:flex;flex-direction:column;background:var(--sf);border-radius:26px 26px 0 0;box-shadow:0 -10px 40px rgba(0,0,0,.18);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.8,.2,1);padding-bottom:max(14px,env(safe-area-inset-bottom))}
#root #md-app .layer.open .panel{transform:translateY(0)}
#root #md-app .panel.drag{transition:none}
#md-app .grab{height:24px;display:grid;place-items:center;touch-action:none;flex:none}
#md-app .grab i{width:40px;height:5px;border-radius:3px;background:var(--hair)}
#md-app .sbody{overflow-y:auto;padding:0 18px 4px;overscroll-behavior:contain;min-height:0}
#md-app .shd{display:flex;align-items:center;justify-content:space-between;gap:10px}
#md-app .shd b{font-size:20px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#md-app .sdesc{margin:2px 0 10px;color:var(--mu);font-size:14px}
#root #md-app .iconbtn{width:40px;height:40px;border-radius:20px;display:grid;place-items:center;color:var(--mu);background:var(--sf2);flex:none}
#root #md-app .orow{display:flex;align-items:center;gap:12px;width:100%;min-height:58px;padding:8px 4px;text-align:left;border-radius:14px}
#md-app .orow+.orow{border-top:1px solid var(--hair)}
#md-app .orow .om{flex:1;min-width:0}
#md-app .orow .om b{display:block;font-size:16px;font-weight:700}
#md-app .orow .om span{display:block;font-size:13px;color:var(--mu);font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#md-app .orow .ck{width:26px;height:26px;border-radius:13px;display:grid;place-items:center;border:2px solid var(--hair);color:transparent;flex:none}
#md-app .orow.on .ck{background:var(--ac);border-color:var(--ac);color:var(--ac-ink)}
#md-app .orow .ck .ic{width:15px;height:15px;stroke-width:3}
#md-app .orow .pl{width:30px;height:30px;border-radius:15px;display:grid;place-items:center;background:var(--ac-soft);color:var(--ac);flex:none}
#md-app .orow .pl .ic{width:13px;height:13px}
#md-app .lbl{display:block;margin:14px 2px 8px;font-size:12.5px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}
#md-app .grid{display:flex;flex-wrap:wrap;gap:6px}
#md-app .shero{margin-top:6px;padding:16px;border-radius:20px;background:linear-gradient(120deg,var(--ac),var(--ac2));color:var(--ac-ink)}
#md-app .shero small{display:block;font-size:12.5px;font-weight:750;opacity:.85}
#md-app .shero b{display:block;font-size:30px;font-weight:850;letter-spacing:-.02em}
#md-app .shero span{display:block;font-size:13.5px;font-weight:650;opacity:.9}
#root #md-app .save{display:block;width:100%;height:52px;margin-top:18px;border-radius:18px;background:linear-gradient(120deg,var(--ac),var(--ac2));color:var(--ac-ink);font-weight:800;font-size:16px}
#root #md-app .del{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:48px;margin-top:10px;border-radius:16px;color:var(--del);background:color-mix(in srgb,var(--del) 9%,transparent);font-weight:750;font-size:15px}
#md-app .del .ic{width:18px;height:18px}
/* toast + fx */
#root #md-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));z-index:50;transform:translate(-50%,20px);opacity:0;pointer-events:none;display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px)!important;padding:8px 8px 8px 16px;border-radius:22px;background:#2a1024;color:#fff;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.25);transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .25s;white-space:nowrap}
#root #md-app .toast.on{transform:translate(-50%,0);opacity:1;pointer-events:auto}
#md-app .toast.noact{padding-right:16px}
#md-app .toast span{overflow:hidden;text-overflow:ellipsis}
#root #md-app .toast button{height:34px;padding:0 14px;border-radius:17px;background:rgba(255,255,255,.14);color:#ffb8d6;font-weight:750}
#md-app .toast.noact button{display:none}
#root #md-app canvas.fx{position:absolute;inset:0;width:100%!important;height:100%!important;pointer-events:none;z-index:40}
/* small card */
#md-app.compact .scroll{padding-top:8px}
#md-app.compact h1{font-size:26px}
#md-app.compact .hero{display:flex;align-items:center;gap:12px;padding:10px 12px}
#md-app.compact .malaw{width:150px;flex:none;margin:0}
#md-app.compact .ctr .big{font-size:36px}
#md-app.compact .ctr .lt,#md-app.compact .ctr .s{display:none}
#md-app.compact .ctr .u{font-size:10.5px}
#md-app.compact .hside{flex:1;min-width:0}
#md-app.compact .today{display:block;margin:0;padding:0}
#md-app.compact .today .pctb{display:none}
#root #md-app.compact .cta.hcta{display:flex;width:100%;height:46px;margin-top:12px;font-size:15px}
@keyframes md-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes md-pop{0%{transform:scale(.3);opacity:0}100%{transform:scale(1);opacity:1}}
@keyframes md-sh{from{background-position:200% 0}to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){#md-app *{animation:none!important;transition:none!important}}
</style>
<div class="scroll"></div>
<div class="sess" role="dialog" aria-modal="true" aria-label="Meditation session"><div class="sui"></div></div>
<div class="layer" role="dialog" aria-modal="true" aria-label="Meditate"><div class="scrim"></div><div class="panel"><div class="grab"><i></i></div><div class="sbody"></div></div></div>
<div class="toast" role="status"><span></span><button data-act="undo">Undo</button></div>`
  root.appendChild(app)
  applyVars()

  const scroller = app.querySelector('.scroll')
  const sess = app.querySelector('.sess')
  const sui = app.querySelector('.sui')
  const layer = app.querySelector('.layer')
  const panel = app.querySelector('.panel')
  const sbody = app.querySelector('.sbody')
  const grab = app.querySelector('.grab')
  const toastEl = app.querySelector('.toast')

  let loaded = false
  const sizeCheck = () => { app.classList.toggle('compact', app.clientHeight > 0 && app.clientHeight < 520) }
  sizeCheck()

  // skeleton — painted before the first await
  scroller.innerHTML = `
<div class="hd"><div class="t"><div class="sk" style="width:150px;height:12px;border-radius:6px"></div><div class="sk" style="width:170px;height:34px;border-radius:10px;margin-top:8px"></div></div><div class="sk" style="width:96px;height:44px;border-radius:22px"></div></div>
<div class="sk" style="height:360px;margin-top:14px;border-radius:28px"></div>
<div class="sk" style="height:220px;margin-top:14px;border-radius:24px"></div>`

  // ───────────────────────── state ─────────────────────────
  const sessions = new Map()
  const st = ctx.state || {}
  const P = {
    min: clamp(Math.round(Number(st.min) || 10), 1, MAXMIN),
    bell: BELL[st.bell] ? st.bell : 'bowl',
    iv: IVS.includes(Number(st.iv)) ? Number(st.iv) : 0,
    warm: WARMS.includes(Number(st.warm)) ? Number(st.warm) : 10,
    amb: AMB[st.amb] ? st.amb : 'off',
    goal: GOALS.includes(Number(st.goal)) ? Number(st.goal) : 10
  }
  let showAll = !!st.all
  let seeded = false
  const save = (patch) => { try { ctx.setState?.(patch) } catch {} }

  function toast(msg, undo) {
    toastEl.querySelector('span').textContent = msg
    toastEl.classList.toggle('noact', !undo)
    toastEl._undo = undo || null
    toastEl.classList.add('on')
    clearTimeout(toastEl._t)
    toastEl._t = setTimeout(() => { toastEl.classList.remove('on'); toastEl._undo = null }, undo ? 5000 : 3200)
  }
  cleanups.push(() => clearTimeout(toastEl._t))
  toastEl.querySelector('button').addEventListener('click', () => { const u = toastEl._undo; toastEl._undo = null; toastEl.classList.remove('on'); if (u) u() })

  const put = (s) => Promise.resolve().then(() => ctx.store.put('s:' + s.id, s)).catch(() => toast('Couldn’t save — check your connection'))
  const del = (id) => Promise.resolve().then(() => ctx.store.delete('s:' + id)).catch(() => toast('Couldn’t delete — check your connection'))
  const putLive = () => Promise.resolve().then(() => (live ? ctx.store.put('live', live) : ctx.store.delete('live'))).catch(() => {})

  function sanitize(v) {
    if (!v || typeof v !== 'object' || !v.id) return null
    const at = Number(v.at), secs = Math.round(Number(v.secs))
    if (!isFinite(at) || at <= 0 || !isFinite(secs) || secs < 1 || secs > 86400) return null
    return {
      id: String(v.id).slice(0, 40), at, day: dayKey(at), secs,
      plan: clamp(Math.round(Number(v.plan) || secs), 1, 86400), done: !!v.done,
      bell: BELL[v.bell] ? v.bell : 'bowl', feel: FEEL[v.feel] ? v.feel : null,
      logged: !!v.logged, sample: !!v.sample
    }
  }
  function sanitizeLive(v) {
    if (!v || typeof v !== 'object' || !v.id) return null
    const at = Number(v.at), dur = Math.round(Number(v.dur))
    if (!isFinite(at) || at <= 0 || !isFinite(dur) || dur < 30 || dur > 6 * 3600) return null
    return {
      id: String(v.id).slice(0, 40), at, dur, warm: WARMS.includes(Number(v.warm)) ? Number(v.warm) : 0,
      bell: BELL[v.bell] ? v.bell : 'bowl', iv: IVS.includes(Number(v.iv)) ? Number(v.iv) : 0, amb: AMB[v.amb] ? v.amb : 'off',
      pausedMs: Math.max(0, Number(v.pausedMs) || 0), pausedAt: v.pausedAt == null ? null : Number(v.pausedAt) || null
    }
  }
  const list = () => [...sessions.values()].sort((a, b) => b.at - a.at)
  const hasSamples = () => [...sessions.values()].some((s) => s.sample)

  function samples() {
    const now = Date.now(), t0 = midnight(now)
    // A six-day run that ends yesterday (so today invites you to keep it), plus older days.
    const plan = [[-1, 7.25, 10, 'calm'], [-2, 7.1, 12, 'clear'], [-3, 21.4, 8, 'sleepy'], [-4, 7.5, 15, 'calm'], [-5, 12.6, 6, null], [-6, 7.2, 10, 'grateful'],
      [-8, 7.3, 5, 'restless'], [-9, 22, 10, 'calm'], [-11, 7.4, 20, 'clear'], [-12, 7.1, 10, null], [-15, 18.5, 7, 'calm'], [-16, 7.2, 10, 'grateful'],
      [-17, 7.6, 15, 'clear'], [-20, 7, 10, 'calm'], [-23, 21.2, 5, 'sleepy'], [-24, 7.3, 10, null]]
    return plan.map(([d, h, m, feel], i) => {
      const at = Math.round(addDays(t0, d) + h * 36e5)
      const part = i === 4 || i === 11
      const secs = part ? m * 60 - 140 : m * 60
      return { id: 'ex' + uid() + i, at, day: dayKey(at), secs, plan: m * 60, done: !part, bell: i % 5 === 3 ? 'gong' : 'bowl', feel, logged: false, sample: true }
    })
  }
  function seedExamples() { for (const s of samples()) { sessions.set(s.id, s); put(s) } }

  // ───────────────────────── sound (Web Audio, synthesised) ─────────────────────────
  let actx = null, master = null, noiseW = null, noiseB = null
  function audio() {
    try {
      if (!actx) {
        const AC = window.AudioContext || window.webkitAudioContext
        if (!AC) return null
        actx = new AC()
        const comp = actx.createDynamicsCompressor()
        comp.threshold.value = -14; comp.ratio.value = 3
        master = actx.createGain(); master.gain.value = 0.85
        master.connect(comp); comp.connect(actx.destination)
      }
      if (actx.state === 'suspended' && !ctx.paused) actx.resume().catch(() => {})
      return actx
    } catch { return null }
  }
  cleanups.push(() => { try { actx?.close() } catch {} actx = null })
  const audible = () => !!actx && actx.state === 'running'
  function noise(kind) {
    const a = actx
    if (kind === 'w' && noiseW) return noiseW
    if (kind === 'b' && noiseB) return noiseB
    const len = Math.floor(a.sampleRate * 4), buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0)
    let last = 0
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1
      if (kind === 'w') d[i] = w * 0.5
      else { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.4 }
    }
    // cross-fade the loop seam
    const f = Math.floor(a.sampleRate * 0.05)
    for (let i = 0; i < f; i++) { const t = i / f; d[i] = d[i] * t + d[len - f + i] * (1 - t) }
    if (kind === 'w') noiseW = buf; else noiseB = buf
    return buf
  }
  // Bells: inharmonic partials [ratio, level, decay s]; two detuned voices per partial beat slowly.
  const VOICE = {
    bowl: { f: 196, a: 0.015, beat: 1.3, p: [[1, 1, 11], [2.76, 0.5, 7], [5.4, 0.2, 4.2], [8.93, 0.08, 2.4]] },
    gong: { f: 82, a: 0.06, beat: 0.7, mallet: 260, p: [[1, 1, 14], [1.52, 0.55, 10], [2.31, 0.4, 8], [3.07, 0.24, 5.5], [4.4, 0.12, 3.5]] },
    chime: { f: 1046, a: 0.003, beat: 2.2, p: [[1, 1, 3.8], [2.76, 0.32, 2.2], [5.4, 0.12, 1.2]] },
    wood: { f: 610, a: 0.001, beat: 0, mallet: 1800, p: [[1, 1, 0.22], [2.4, 0.35, 0.12], [3.9, 0.18, 0.07]] }
  }
  function strike(kind, delay = 0, vel = 1) {
    const a = audio()
    if (!a || a.state === 'closed') return
    try {
      const V = VOICE[kind] || VOICE.bowl, t = a.currentTime + 0.03 + delay
      const out = a.createGain(); out.gain.value = vel; out.connect(master)
      const n = V.p.length
      for (const [m, lv, dec] of V.p) {
        for (const det of V.beat ? [0, V.beat] : [0]) {
          const o = a.createOscillator(), g = a.createGain()
          o.type = 'sine'; o.frequency.value = V.f * m + det * Math.sqrt(m)
          const peak = (lv * 0.42) / n / (V.beat ? 2 : 1)
          g.gain.setValueAtTime(0.0001, t)
          g.gain.linearRampToValueAtTime(peak, t + V.a)
          g.gain.exponentialRampToValueAtTime(0.0001, t + dec)
          o.connect(g); g.connect(out); o.start(t); o.stop(t + dec + 0.05)
        }
      }
      if (V.mallet) {
        const s = a.createBufferSource(); s.buffer = noise('w')
        const bp = a.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = V.mallet; bp.Q.value = 1.4
        const g = a.createGain(); const d = kind === 'wood' ? 0.05 : 0.9
        g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(kind === 'wood' ? 0.5 : 0.12, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + d)
        s.connect(bp); bp.connect(g); g.connect(out); s.start(t, Math.random() * 2); s.stop(t + d + 0.05)
      }
    } catch {}
  }
  let amb = null, prevT = 0
  function startAmb(k) {
    stopAmb(0.3)
    if (!k || k === 'off') return
    const a = audio()
    if (!a) return
    try {
      const src = a.createBufferSource(); src.buffer = noise(k === 'rain' ? 'w' : 'b'); src.loop = true
      const f1 = a.createBiquadFilter(), lg = a.createGain(), g = a.createGain()
      let lfo = null, level = 0.2
      if (k === 'rain') { f1.type = 'bandpass'; f1.frequency.value = 2600; f1.Q.value = 0.35; level = 0.12 }
      if (k === 'brown') { f1.type = 'lowpass'; f1.frequency.value = 700; level = 0.26 }
      if (k === 'waves') {
        f1.type = 'lowpass'; f1.frequency.value = 520; level = 0.34; lg.gain.value = 0.55
        lfo = a.createOscillator(); lfo.frequency.value = 1 / 12
        const depth = a.createGain(); depth.gain.value = 0.45
        lfo.connect(depth); depth.connect(lg.gain); lfo.start()
      }
      const t = a.currentTime
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(level, t + 2.5)
      src.connect(f1); f1.connect(lg); lg.connect(g); g.connect(master); src.start()
      amb = { k, src, g, lfo }
    } catch {}
  }
  function stopAmb(fade = 1.4) {
    if (!amb || !actx) { amb = null; return }
    const { src, g, lfo } = amb
    amb = null
    try {
      const t = actx.currentTime
      g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), t); g.gain.linearRampToValueAtTime(0.0001, t + fade)
      src.stop(t + fade + 0.05); lfo?.stop(t + fade + 0.05)
    } catch {}
  }
  cleanups.push(() => { clearTimeout(prevT); stopAmb(0.05) })

  // keep the screen awake while sitting (silently ignored where not allowed)
  let wake = null
  async function wakeOn() { try { if (!wake && navigator.wakeLock) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener?.('release', () => { wake = null }) } } catch { wake = null } }
  function wakeOff() { try { wake?.release?.() } catch {} wake = null }
  cleanups.push(wakeOff)

  // ───────────────────────── one rAF loop (session orb + petals) ─────────────────────────
  const fx = new Set()
  let raf = 0, lastFrame = 0
  function loop(now) {
    lastFrame = performance.now()
    if (orbOn()) drawOrb(Date.now())
    for (const t of [...fx]) {
      let keep = false
      try { keep = t.step(now) } catch { keep = false }
      if (!keep) { fx.delete(t); try { t.end?.() } catch {} }
    }
    raf = (fx.size || orbMoving()) && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  const kick = () => { if (!raf && (fx.size || orbMoving()) && !ctx.paused) raf = requestAnimationFrame(loop) }
  const stopLoop = () => { cancelAnimationFrame(raf); raf = 0 }
  cleanups.push(() => { stopLoop(); for (const t of fx) { try { t.end?.() } catch {} } fx.clear() })

  let fxCanvas = null
  function petals(x, y, n = 70) {
    if (reduced) return
    if (!fxCanvas) { fxCanvas = document.createElement('canvas'); fxCanvas.className = 'fx'; app.appendChild(fxCanvas) }
    const W = app.clientWidth, Hh = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    fxCanvas.width = W * dpr; fxCanvas.height = Hh * dpr
    const g = fxCanvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const pal = [C.ac, C.ac2, mix(C.ac, '#ffffff', 0.45), mix(C.ac2, '#ffffff', 0.5)]
    const ps = Array.from({ length: n }, () => {
      const a = Math.random() * Math.PI * 2, v = 2 + Math.random() * 6
      return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 2.5, r: 5 + Math.random() * 6, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.12, sw: Math.random() * 6, c: pal[(Math.random() * pal.length) | 0], life: 1 }
    })
    let last = 0
    fx.add({
      step(now) {
        const dt = last ? Math.min(2.2, (now - last) / 16.7) : 1; last = now
        g.clearRect(0, 0, W, Hh)
        let alive = 0
        for (const p of ps) {
          if (p.life <= 0) continue
          p.vy += 0.06 * dt; p.vy = Math.min(p.vy, 1.6); p.vx *= 0.975; p.sw += 0.05 * dt
          p.x += (p.vx + Math.sin(p.sw) * 0.6) * dt; p.y += p.vy * dt; p.rot += p.vr * dt; p.life -= 0.0055 * dt
          if (p.y > Hh + 20) p.life = 0
          if (p.life <= 0) continue
          alive++
          g.save(); g.globalAlpha = Math.min(0.9, p.life * 1.4); g.translate(p.x, p.y); g.rotate(p.rot); g.fillStyle = p.c
          g.beginPath(); g.moveTo(0, -p.r); g.quadraticCurveTo(p.r * 0.75, 0, 0, p.r); g.quadraticCurveTo(-p.r * 0.75, 0, 0, -p.r); g.fill()
          g.restore()
        }
        return alive > 0
      },
      end() { g.clearRect(0, 0, W, Hh) }
    })
    kick()
  }

  // ───────────────────────── derived numbers ─────────────────────────
  function byDay() {
    const m = new Map()
    for (const s of sessions.values()) m.set(s.day, (m.get(s.day) || 0) + s.secs)
    return m
  }
  const sat = (secs) => secs >= 60
  function streakInfo(now) {
    const days = byDay()
    let d = midnight(now), n = 0
    const today = sat(days.get(dayKey(d)) || 0)
    if (!today) d = addDays(d, -1)
    while (sat(days.get(dayKey(d)) || 0)) { n++; d = addDays(d, -1) }
    const keys = [...days.keys()].filter((k) => sat(days.get(k))).sort()
    let best = 0, run = 0, prev = null
    for (const k of keys) {
      const t = new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10)).getTime()
      run = prev != null && Math.round((t - prev) / 864e5) === 1 ? run + 1 : 1
      best = Math.max(best, run); prev = t
    }
    return { n, today, best: Math.max(best, n), todaySecs: days.get(dayKey(now)) || 0 }
  }

  // ───────────────────────── home ─────────────────────────
  function malaSVG(now, si) {
    const days = byDay(), N = 28, cx = 150, R = 124, step = (Math.PI * 2) / N
    let beads = ''
    for (let k = N - 1; k >= 0; k--) {
      const ms = addDays(midnight(now), -k), secs = days.get(dayKey(ms)) || 0
      const a = -Math.PI / 2 - k * step, x = cx + R * Math.cos(a), y = cx + R * Math.sin(a)
      const r = k === 0 ? 12.5 : 8.6
      const delay = (N - 1 - k) * 22
      if (sat(secs)) {
        const t = clamp(secs / (P.goal * 60), 0.25, 1)
        beads += `<g class="bead" style="animation-delay:${delay}ms"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="url(#mdb)" opacity="${(0.72 + 0.28 * t).toFixed(2)}"/><circle cx="${(x - r * 0.32).toFixed(1)}" cy="${(y - r * 0.36).toFixed(1)}" r="${(r * 0.28).toFixed(1)}" fill="#fff" opacity=".45"/></g>`
      } else if (k === 0) {
        beads += `<g class="bead" style="animation-delay:${delay}ms"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="var(--sf)" stroke="var(--ac)" stroke-width="2.5" stroke-dasharray="4 3.2"/></g>`
      } else {
        beads += `<g class="bead" style="animation-delay:${delay}ms"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r - 1.5}" fill="var(--track)"/></g>`
      }
    }
    return `<svg viewBox="0 0 300 300" aria-hidden="true"><defs><radialGradient id="mdb" cx="38%" cy="32%" r="75%"><stop offset="0" stop-color="${mix(C.ac2, '#ffffff', 0.3)}"/><stop offset=".55" stop-color="${C.ac2}"/><stop offset="1" stop-color="${C.ac}"/></radialGradient></defs>
<circle cx="150" cy="150" r="${R}" fill="none" stroke="var(--hair)" stroke-width="1.6"/>${beads}</svg>`
  }
  function heroHTML(now) {
    const si = streakInfo(now)
    const tm = Math.round(si.todaySecs / 60), pct = clamp(si.todaySecs / (P.goal * 60), 0, 1)
    let sub
    if (!si.n) sub = 'Your first sit starts it'
    else if (si.today) sub = si.n === 1 ? 'A fresh start — come back tomorrow' : si.n >= si.best ? 'Your best run yet' : `Best: ${si.best} days`
    else sub = 'Sit today to keep it going'
    return `<div class="card hero">
<div class="malaw">${malaSVG(now, si)}<div class="ctr">${ic(I.lotus, 'lt')}<div class="big" data-tw="${si.n}">${si.n}</div><div class="u">day streak</div><div class="s">${esc(sub)}</div></div></div>
<div class="hside"><div class="today"><div class="tl"><small>Today</small><b>${tm} <i>of ${P.goal} min</i></b><div class="bar"><i style="width:${(pct * 100).toFixed(1)}%"></i></div></div><div class="pctb ${pct >= 1 ? 'ok' : ''}">${pct >= 1 ? ic(I.check) : Math.round(pct * 100) + '%'}</div></div>
<button class="cta hcta" data-act="begin">${ic(I.play)}Begin · ${P.min} min</button></div></div>`
  }
  function recipe() {
    const parts = [BELL[P.bell].n]
    if (P.iv) parts.push(`bell ${ivName(P.iv).toLowerCase()}`)
    if (P.warm) parts.push(`${P.warm} s to settle`)
    if (P.amb !== 'off') parts.push(AMB[P.amb].n.toLowerCase())
    return parts.join(' · ')
  }
  function goHTML() {
    let ticks = ''
    for (let m = 1; m <= MAXMIN; m++) ticks += `<div class="tk${m % 5 === 0 || m === 1 ? ' f' : ''}">${m % 5 === 0 || m === 1 ? `<span>${m}</span>` : ''}</div>`
    return `<div class="card go">
<div class="gh"><small>Sit for</small><div class="val"><span data-live="min">${P.min}</span><i>min</i></div></div>
<div class="rulerw"><div class="ruler" aria-label="Session length in minutes"><div class="rt">${ticks}</div></div><div class="needle"></div></div>
<div class="chips">${PRESETS.map((m) => `<button class="chip${m === P.min ? ' on' : ''}" data-min="${m}">${m} min</button>`).join('')}</div>
<button class="cta" data-act="begin">${ic(I.play)}<span data-live="begin">Begin · ${P.min} min</span></button>
<div class="recipe">${esc(recipe())}</div></div>`
  }
  function optsHTML() {
    const row = (k, icon, name, val) => `<button class="opt" data-opt="${k}"><span class="oi">${ic(icon)}</span><span class="on">${name}</span><span class="ov">${esc(val)}</span>${ic(I.chev, 'chv')}</button>`
    return `<div class="card opts">
${row('bell', I.bell, 'Bell', BELL[P.bell].n)}
${row('iv', I.repeat, 'Interval bells', ivName(P.iv))}
${row('warm', I.hourglass, 'Settle in', warmName(P.warm))}
${row('amb', I.wave, 'Ambience', AMB[P.amb].n)}</div>`
  }
  function weekHTML(now) {
    const days = byDay(), Wd = 320, Hc = 128, top = 16, bot = 22, ch = Hc - top - bot
    const vals = []
    for (let k = 6; k >= 0; k--) { const ms = addDays(midnight(now), -k); vals.push({ ms, m: (days.get(dayKey(ms)) || 0) / 60 }) }
    const maxV = Math.max(P.goal * 1.25, ...vals.map((v) => v.m), 1)
    const y = (v) => top + ch - (v / maxV) * ch, bw = 26, gap = (Wd - bw * 7) / 7
    let bars = ''
    vals.forEach((v, i) => {
      const x = gap / 2 + i * (bw + gap), h = Math.max(v.m > 0 ? 4 : 0, ch - (y(v.m) - top))
      const isT = i === 6
      bars += `<rect x="${x.toFixed(1)}" y="${top + ch - 6}" width="${bw}" height="6" rx="3" fill="var(--track)"/>`
      if (h > 0) bars += `<rect x="${x.toFixed(1)}" y="${(top + ch - h).toFixed(1)}" width="${bw}" height="${h.toFixed(1)}" rx="9" fill="url(#mdw)" opacity="${v.m >= P.goal ? 1 : 0.72}"/>`
      if (v.m > 0) bars += `<text paint-order="stroke" stroke="var(--sf)" stroke-width="4" stroke-linejoin="round" x="${(x + bw / 2).toFixed(1)}" y="${(top + ch - h - 5).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="750" fill="var(--mu)">${Math.round(v.m)}</text>`
      bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${Hc - 5}" text-anchor="middle" font-size="12" font-weight="${isT ? 850 : 650}" fill="${isT ? 'var(--ac)' : 'var(--mu)'}">${esc(fmtNarrow.format(v.ms))}</text>`
    })
    const gy = y(P.goal)
    const wk = vals.reduce((a, v) => a + v.m, 0)
    const all = list().reduce((a, s) => a + s.secs, 0)
    return `<div class="sec"><h2>This week</h2><span class="lg"><i></i>Goal ${P.goal} min a day</span></div>
<div class="card wk"><svg viewBox="0 0 ${Wd} ${Hc}" aria-label="Minutes per day, last 7 days"><defs><linearGradient id="mdw" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="${C.ac}"/><stop offset="1" stop-color="${C.ac2}"/></linearGradient></defs>
<line x1="0" x2="${Wd}" y1="${gy.toFixed(1)}" y2="${gy.toFixed(1)}" stroke="var(--ac)" stroke-width="1.4" stroke-dasharray="4 4" opacity=".55"/>${bars}</svg>
<div class="stats"><div class="st"><b>${nf.format(Math.round(wk))} min</b><small>this week</small></div><div class="st"><b>${nf1.format(all / 3600)} h</b><small>all time</small></div><div class="st"><b>${nf.format(sessions.size)}</b><small>sessions</small></div></div></div>`
  }
  function histRow(s, now, i) {
    const ex = s.sample ? '<span class="tag">Example</span>' : ''
    // example rows carry a tag on this line, so they keep it short enough to stay readable at 360 px
    const meta = s.logged ? 'Logged by hand' : s.done ? (s.sample && s.feel ? '' : BELL[s.bell].n) : s.sample ? 'Ended early' : `Ended early · planned ${mins(s.plan)}`
    return `<button class="hrow" data-sess="${esc(s.id)}" style="animation-delay:${Math.min(i, 8) * 35}ms"><span class="dot${s.done ? '' : ' part'}">${ic(s.done ? I.lotus : I.hourglass)}</span><span class="hm"><b>${esc(dayWord(s.at, now))}, ${esc(fmtTime.format(s.at))}</b><span>${ex}<span>${esc(meta)}${s.feel ? `${meta ? ' · ' : ''}<em>${esc(FEEL[s.feel].n)}</em>` : ''}</span></span></span><span class="hv">${esc(mins(s.secs))}</span></button>`
  }
  function histHTML(now) {
    const L = list()
    const head = `<div class="sec"><h2>Sessions</h2><button class="logb" data-act="log">${ic(I.plus)}Log a sit</button></div>`
    if (!L.length) {
      return head + `<div class="card hist"><div class="empty">${ic(I.lotus)}<b>Your first sit starts the mala</b><p>Each day you meditate adds a bead. Begin above, or look around with a few example sessions.</p><button class="tryex" data-act="try-ex">Try an example</button></div></div>`
    }
    const shown = showAll ? L : L.slice(0, 5)
    return head + `<div class="card hist">${shown.map((s, i) => histRow(s, now, i)).join('')}${L.length > 5 ? `<button class="more" data-act="all">${showAll ? 'Show less' : `Show all ${L.length}`}</button>` : ''}</div>`
  }
  function renderAll(first) {
    const now = Date.now()
    const keep = first ? 0 : scroller.scrollTop
    scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtLong.format(now))}</div><h1>Meditate</h1></div><button class="goalp" data-opt="goal" aria-label="Daily goal">${ic(I.target)}${P.goal} min a day</button></div>
${hasSamples() ? '<div class="banner"><span>These are example sessions so you can look around.</span><button class="clr" data-act="clear-ex">Clear</button></div>' : ''}
${heroHTML(now)}${goHTML()}${optsHTML()}${weekHTML(now)}${histHTML(now)}
<div class="foot">Bells and ambience are generated on your phone — nothing is downloaded. Sessions sync with your account.</div>`
    scroller.scrollTop = keep
    bindRuler()
    if (first && !reduced) tweenStreak()
    if (reduced) app.querySelectorAll('.bead').forEach((b) => { b.style.animation = 'none' })
  }
  function tweenStreak() {
    const el = scroller.querySelector('[data-tw]')
    if (!el) return
    const to = +el.dataset.tw
    if (to < 2) return
    const t0 = performance.now()
    const set = (v) => { el.textContent = String(v) }
    set(0)
    fx.add({ step(now) { const p = clamp((now - t0) / 900, 0, 1); set(Math.round(to * (1 - Math.pow(1 - p, 3)))); return p < 1 }, end() { set(to) } })
    kick()
    // headless / throttled frames: land on the true value regardless
    setTimeout(() => set(to), 1100)
  }

  // the duration dial: a snapping ruler, 14 px per minute
  let rulerT = 0
  function bindRuler() {
    const r = scroller.querySelector('.ruler')
    if (!r) return
    r.scrollLeft = (P.min - 1) * 14
    let lastV = P.min
    r.addEventListener('scroll', () => {
      if (!r.isConnected) return
      const v = clamp(Math.round(r.scrollLeft / 14) + 1, 1, MAXMIN)
      if (v === lastV) return
      lastV = v
      setMin(v, false)
    }, { passive: true })
  }
  function setMin(v, scrollIt) {
    P.min = v
    const a = scroller.querySelector('[data-live="min"]'), b = scroller.querySelector('[data-live="begin"]'), h = scroller.querySelector('.hcta')
    if (a) a.textContent = String(v)
    if (b) b.textContent = `Begin · ${v} min`
    if (h) h.lastChild.textContent = `Begin · ${v} min`
    scroller.querySelectorAll('[data-min]').forEach((c) => c.classList.toggle('on', +c.dataset.min === v))
    if (scrollIt) {
      const r = scroller.querySelector('.ruler')
      if (r) { try { r.scrollTo({ left: (v - 1) * 14, behavior: reduced ? 'auto' : 'smooth' }) } catch { r.scrollLeft = (v - 1) * 14 } }
    }
    clearTimeout(rulerT)
    rulerT = setTimeout(() => save({ min: P.min }), 250)
  }
  cleanups.push(() => clearTimeout(rulerT))

  // ───────────────────────── load ─────────────────────────
  async function load() {
    let rows
    try { rows = await ctx.store.list() } catch (e) { showError(e); return }
    sessions.clear()
    seeded = false
    let lv = null
    for (const r of rows || []) {
      const k = String(r?.key || '')
      if (k === 'meta') { seeded = !!r.value?.seeded; continue }
      if (k === 'live') { lv = sanitizeLive(r.value); continue }
      if (!k.startsWith('s:')) continue
      const s = sanitize(r.value)
      if (s) sessions.set(s.id, s)
    }
    if (!seeded && !sessions.size) seedExamples()
    if (!seeded) { seeded = true; Promise.resolve().then(() => ctx.store.put('meta', { seeded: true })).catch(() => {}) }
    loaded = true
    renderAll(true)
    if (lv) restoreLive(lv)
  }
  function showError(e) {
    scroller.innerHTML = `<div class="hd"><div class="t"><div class="eyebrow">${esc(fmtLong.format(Date.now()))}</div><h1>Meditate</h1></div></div>
<div class="err"><b>Couldn’t load your sessions</b><p>${esc(e?.message || 'Something went wrong.')}</p><button class="cta" data-act="retry">Retry</button></div>`
  }

  // ───────────────────────── the session ─────────────────────────
  let live = null, view = null, lastK = 0, rungStart = false, doneRec = null, confirmOpen = false, cue = '', tickT = 0, closeST = 0
  let ripples = []
  const elapsed = (now) => (live ? (live.pausedAt ?? now) - live.at - live.pausedMs : 0)
  const medMs = (now) => Math.max(0, elapsed(now) - live.warm * 1000)
  const inSettle = (now) => live && elapsed(now) < live.warm * 1000
  const orbOn = () => view === 'run' && !!live && sess.classList.contains('show')
  const orbMoving = () => orbOn() && (!live.pausedAt || ripples.length > 0) && !reduced

  function begin() {
    audio()
    const now = Date.now()
    live = { id: uid(), at: now, dur: P.min * 60, warm: P.warm, bell: P.bell, iv: P.iv, amb: P.amb, pausedMs: 0, pausedAt: null }
    putLive()
    rungStart = false; lastK = 0; ripples = []
    cue = live.warm ? 'Settle in. Find a comfortable, upright seat.' : CUES[(Math.random() * CUES.length) | 0]
    startAmb(live.amb)
    wakeOn()
    view = 'run'; confirmOpen = false
    openSess()
    tick()
  }
  function restoreLive(lv) {
    const now = Date.now()
    if (now - lv.at > 12 * 36e5) { live = null; putLive(); return }
    live = lv
    const total = live.warm * 1000 + live.dur * 1000
    if (!live.pausedAt && elapsed(now) >= total) { finish(true, true); return }
    rungStart = elapsed(now) >= live.warm * 1000
    lastK = live.iv ? Math.floor(medMs(now) / (live.iv * 1000)) : 0
    cue = CUES[(Math.random() * CUES.length) | 0]
    view = 'run'; confirmOpen = false
    openSess()
    tick()
  }
  function openSess() {
    clearTimeout(closeST)
    if (layer.classList.contains('show')) closeSheet()
    sess.classList.add('show')
    requestAnimationFrame(() => sess.classList.add('open'))
    setTimeout(() => sess.classList.add('open'), 40)
    paintSess()
    startTick()
  }
  function closeSess() {
    sess.classList.remove('open')
    stopTick()
    clearTimeout(closeST)
    closeST = setTimeout(() => { sess.classList.remove('show'); sui.innerHTML = ''; view = null; doneRec = null }, 460)
    renderAll(false)
  }
  cleanups.push(() => { clearTimeout(closeST); stopTick() })
  function startTick() { stopTick(); if (!ctx.paused && view === 'run') tickT = setInterval(tick, 250); kick() }
  function stopTick() { clearInterval(tickT); tickT = 0 }

  let stageW = 300, cv = null
  function sizeStage() {
    const wrap = sui.querySelector('.stagew'), stage = sui.querySelector('.stage')
    if (!wrap || !stage) return
    stageW = Math.floor(Math.max(200, Math.min(wrap.clientWidth, wrap.clientHeight || 340, 360)))
    stage.style.width = stageW + 'px'; stage.style.height = stageW + 'px'
    cv = stage.querySelector('canvas')
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    cv.width = stageW * dpr; cv.height = stageW * dpr
    cv.style.width = stageW + 'px'; cv.style.height = stageW + 'px'
  }
  function paintSess() {
    if (view === 'done') { paintDone(); return }
    if (!live) return
    const bl = BELL[live.bell].n + (live.iv ? ` · ${ivName(live.iv).toLowerCase()}` : '')
    sui.innerHTML = `<div class="stop"><span class="lb">${esc(bl)}</span><button class="snd" data-act="sound" hidden>Tap for sound</button></div>
<div class="stagew"><div class="stage"><canvas></canvas><div class="tm"><div class="ph" data-s="ph"></div><div class="clk" data-s="clk"></div><div class="of" data-s="of"></div></div></div></div>
<div class="cue" data-s="cue">${esc(cue)}</div>
${confirmOpen ? confirmHTML() : `<div class="ctls"><button class="ctl" data-act="end"><span class="cb">${ic(I.x)}</span>End</button><button class="ctl main" data-act="pp" aria-label="Pause"><span class="cb" data-s="ppi">${ic(live.pausedAt ? I.play : I.pause)}</span><span data-s="ppl">${live.pausedAt ? 'Resume' : 'Pause'}</span></button><button class="ctl" data-act="plus1"><span class="cb">${ic(I.plus)}</span>1 min</button></div>`}`
    sizeStage()
    tick(true)
  }
  function confirmHTML() {
    const s = Math.floor(medMs(Date.now()) / 1000)
    if (s >= 60) return `<div class="conf"><b>End the session?</b><p>You’ve sat for ${esc(mins(s))}. It still counts.</p><div class="row"><button class="ghost" data-act="keep">Keep going</button><button class="ghost ac" data-act="endsave">Save ${esc(mins(s))}</button></div><button class="ghost dl" style="width:100%;margin-top:8px" data-act="discard">Discard</button></div>`
    return `<div class="conf"><b>End the session?</b><p>Sits under a minute aren’t saved.</p><div class="row"><button class="ghost" data-act="keep">Keep going</button><button class="ghost dl" data-act="discard">End</button></div></div>`
  }
  function tick(force) {
    if (!live || view !== 'run') return
    const now = Date.now(), w = live.warm * 1000
    const el = elapsed(now), med = medMs(now)
    if (!live.pausedAt) {
      if (el >= w && !rungStart) {
        rungStart = true; strike(live.bell); ripple(now)
        if (live.warm) { cue = CUES[(Math.random() * CUES.length) | 0]; const c = sui.querySelector('[data-s="cue"]'); if (c) c.textContent = cue }
      }
      if (live.iv && med < live.dur * 1000) {
        const k = Math.floor(med / (live.iv * 1000))
        if (k > lastK) { lastK = k; strike(live.bell, 0, 0.75); ripple(now) }
      }
      if (med >= live.dur * 1000) { finish(true); return }
    }
    const q = (k) => sui.querySelector(`[data-s="${k}"]`)
    const ph = q('ph'), clk = q('clk'), of = q('of')
    if (ph) {
      if (inSettle(now)) { ph.textContent = live.pausedAt ? 'Paused' : 'Settle in'; clk.textContent = mmss((w - el) / 1000); of.textContent = `then ${mins(live.dur)}` }
      else { ph.textContent = live.pausedAt ? 'Paused' : 'Remaining'; clk.textContent = mmss(live.dur - med / 1000); of.textContent = `of ${mins(live.dur)}` }
    }
    const snd = sui.querySelector('.snd')
    if (snd) snd.hidden = audible() || live.pausedAt != null
    if (force || reduced || performance.now() - lastFrame > 400) drawOrb(now)
    kick()
  }
  function ripple(now) { if (!reduced) ripples.push({ t: now }); kick() }
  function drawOrb(now) {
    if (!cv || !live) return
    const g = cv.getContext('2d'), dpr = cv.width / stageW, W = stageW, c = W / 2, R = W * 0.41
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, W, W)
    const settle = inSettle(now)
    const prog = settle ? clamp(elapsed(now) / (live.warm * 1000), 0, 1) : clamp(medMs(now) / (live.dur * 1000), 0, 1)
    const breath = reduced || live.pausedAt ? 0 : Math.sin(((now - live.at) / 1000) * (Math.PI * 2 / 11))
    const orbR = R * (settle ? 0.6 : 0.74) * (1 + 0.05 * breath)
    // glow
    const halo = g.createRadialGradient(c, c, orbR * 0.2, c, c, orbR * 1.35)
    halo.addColorStop(0, rgba(C.ac2, dark ? 0.34 : 0.3)); halo.addColorStop(0.6, rgba(C.ac, dark ? 0.16 : 0.12)); halo.addColorStop(1, rgba(C.ac, 0))
    g.fillStyle = halo; g.beginPath(); g.arc(c, c, orbR * 1.35, 0, Math.PI * 2); g.fill()
    // orb body
    const body = g.createRadialGradient(c - orbR * 0.3, c - orbR * 0.35, orbR * 0.1, c, c, orbR)
    body.addColorStop(0, rgba(mix(C.ac2, '#ffffff', 0.5), dark ? 0.24 : 0.5)); body.addColorStop(1, rgba(C.ac, dark ? 0.1 : 0.12))
    g.fillStyle = body; g.beginPath(); g.arc(c, c, orbR, 0, Math.PI * 2); g.fill()
    // ripples from each bell
    ripples = ripples.filter((r) => now - r.t < 4200)
    for (const r of ripples) {
      const a = (now - r.t) / 4200, e = 1 - Math.pow(1 - a, 2)
      g.strokeStyle = rgba(C.ac, (1 - a) * 0.5); g.lineWidth = 2.4 * (1 - a) + 0.6
      g.beginPath(); g.arc(c, c, orbR + (W / 2 - 2 - orbR) * e, 0, Math.PI * 2); g.stroke()
    }
    // track + progress
    g.lineWidth = 5; g.lineCap = 'round'
    g.strokeStyle = C.track; g.beginPath(); g.arc(c, c, R, 0, Math.PI * 2); g.stroke()
    if (prog > 0.001) {
      const a0 = -Math.PI / 2, a1 = a0 + Math.PI * 2 * prog
      let st = settle ? rgba(C.mu, 0.8) : C.ac
      if (!settle) { const lg = g.createLinearGradient(c, c - R, c, c + R); lg.addColorStop(0, C.ac); lg.addColorStop(1, C.ac2); st = lg }
      g.strokeStyle = st; g.beginPath(); g.arc(c, c, R, a0, a1); g.stroke()
      const bx = c + R * Math.cos(a1), by = c + R * Math.sin(a1)
      g.fillStyle = C.sf; g.beginPath(); g.arc(bx, by, 7, 0, Math.PI * 2); g.fill()
      g.fillStyle = settle ? C.mu : C.ac2; g.beginPath(); g.arc(bx, by, 4.5, 0, Math.PI * 2); g.fill()
    }
    // interval marks
    if (!settle && live.iv) {
      for (let s = live.iv; s < live.dur; s += live.iv) {
        const a = -Math.PI / 2 + (Math.PI * 2 * s) / live.dur
        g.fillStyle = s * 1000 <= medMs(now) ? C.sf : C.mu
        g.beginPath(); g.arc(c + R * Math.cos(a), c + R * Math.sin(a), 2.2, 0, Math.PI * 2); g.fill()
      }
    }
  }
  function pauseToggle() {
    if (!live) return
    const now = Date.now()
    if (live.pausedAt) { live.pausedMs += now - live.pausedAt; live.pausedAt = null; startAmb(live.amb); wakeOn() }
    else { live.pausedAt = now; stopAmb(1); wakeOff() }
    putLive()
    paintSess(); kick()
  }
  function finish(complete, away) {
    if (!live) return
    const now = Date.now()
    const secs = complete ? live.dur : Math.floor(medMs(now) / 1000)
    const before = streakInfo(now)
    const at = live.at + live.warm * 1000
    const rec = sanitize({ id: live.id, at, secs, plan: live.dur, done: complete, bell: live.bell, feel: null })
    const bell = live.bell
    live = null; putLive(); stopAmb(complete ? 4 : 1); wakeOff()
    if (!rec) return
    sessions.set(rec.id, rec); put(rec)
    if (away) { toast(`Your ${mins(rec.secs)} sit finished while you were away`); renderAll(false); return }
    if (complete) { strike(bell, 0, 1); strike(bell, 2.2, 0.8); strike(bell, 4.4, 0.65) }
    const after = streakInfo(now)
    const grew = after.n > before.n
    doneRec = { rec, grew, n: after.n, best: grew && after.n > 1 && after.n > before.best }
    view = 'done'; confirmOpen = false
    stopTick()
    paintSess()
    if (complete) setTimeout(() => { if (view === 'done') petals(app.clientWidth / 2, app.clientHeight * 0.3, after.n % 7 === 0 ? 120 : 70) }, 250)
  }
  function paintDone() {
    const d = doneRec
    if (!d) return
    const s = d.rec, now = Date.now(), days = byDay()
    let b7 = ''
    for (let k = 6; k >= 0; k--) { const ms = addDays(midnight(now), -k); b7 += `<div><i class="${sat(days.get(dayKey(ms)) || 0) ? 'on' : ''}${k === 0 ? ' now' : ''}"></i>${esc(fmtNarrow.format(ms))}</div>` }
    const stk = d.n ? `<div class="stk">${ic(I.lotus)}${d.best ? `New best · ${d.n} days` : d.grew ? `Day ${d.n} of your streak` : `${d.n}-day streak`}</div>` : ''
    sui.innerHTML = `<div class="dn"><div class="lot">${ic(I.lotus)}</div><h2>${s.done ? 'Session complete' : 'Nicely done'}</h2><div class="sub">${esc(mins(s.secs))} of stillness</div>${stk}
<div class="b7">${b7}</div>
<div class="q">How do you feel?</div><div class="feels">${FEELS.map((f) => `<button class="feel${s.feel === f.k ? ' on' : ''}" data-feel="${f.k}">${f.n}</button>`).join('')}</div>
<button class="cta" data-act="done">Done</button></div>`
  }

  // ───────────────────────── sheet (options / session / log) ─────────────────────────
  let mode = null, sid = null, draft = null, closeT = 0
  function openSheet(m, arg) {
    mode = m; sid = null; draft = null
    if (m === 'sess') { if (!sessions.has(arg)) return; sid = arg }
    if (m === 'opt') draft = { k: arg }
    if (m === 'log') draft = { min: P.min, d: 0 }
    paintSheet()
    clearTimeout(closeT)
    layer.classList.add('show')
    panel.style.transform = ''
    requestAnimationFrame(() => layer.classList.add('open'))
    setTimeout(() => layer.classList.add('open'), 40)
  }
  function closeSheet() {
    layer.classList.remove('open')
    panel.style.transform = ''
    clearTimeout(prevT)
    if (!live) stopAmb(0.6)
    clearTimeout(closeT)
    closeT = setTimeout(() => { layer.classList.remove('show'); sbody.innerHTML = ''; mode = null; draft = null }, 340)
  }
  cleanups.push(() => clearTimeout(closeT))
  const close = `<button class="iconbtn" data-s="close" aria-label="Close">${ic(I.x)}</button>`
  function paintSheet() {
    if (mode === 'opt') {
      const k = draft.k
      const def = {
        bell: ['Bell', 'Rung once to begin and three times to end. Tap one to hear it.', BELLS.map((b) => [b.k, b.n, b.d]), P.bell],
        iv: ['Interval bells', 'A single soft bell during the sit, to bring you back.', IVS.map((s) => [s, ivName(s), s ? `A soft strike every ${s / 60 === 1 ? 'minute' : s / 60 + ' minutes'}` : 'Only the start and end bells']), P.iv],
        warm: ['Settle in', 'A quiet countdown before the first bell, to get comfortable.', WARMS.map((s) => [s, warmName(s), s ? 'Then the first bell rings' : 'The bell rings straight away']), P.warm],
        amb: ['Ambience', 'A soft bed of sound under the bells. Tap one to hear it.', AMBS.map((a) => [a.k, a.n, a.d]), P.amb],
        goal: ['Daily goal', 'How long you’d like to sit each day. Any sit of a minute or more keeps the streak.', GOALS.map((m) => [m, `${m} minutes`, m <= 5 ? 'A gentle start' : m <= 15 ? 'A steady daily practice' : m <= 30 ? 'A deeper sit' : 'A long practice']), P.goal]
      }[k]
      if (!def) return
      const playable = k === 'bell' || k === 'amb'
      sbody.innerHTML = `<div class="shd"><b>${def[0]}</b>${close}</div><p class="sdesc">${esc(def[1])}</p>
${def[2].map(([v, n, d]) => `<button class="orow${String(v) === String(def[3]) ? ' on' : ''}" data-pick="${esc(v)}">${playable && v !== 'off' ? `<span class="pl">${ic(I.play)}</span>` : ''}<span class="om"><b>${esc(n)}</b><span>${esc(d)}</span></span><span class="ck">${ic(I.check)}</span></button>`).join('')}`
      return
    }
    if (mode === 'sess') {
      const s = sessions.get(sid)
      if (!s) { closeSheet(); return }
      const now = Date.now()
      sbody.innerHTML = `<div class="shd"><b>${esc(dayWord(s.at, now))}, ${esc(fmtTime.format(s.at))}</b>${close}</div>
<div class="shero"><small>${s.done ? 'Completed' : s.logged ? 'Logged' : 'Ended early'}${s.sample ? ' · example' : ''}</small><b>${esc(mins(s.secs))}</b><span>${s.logged ? 'Added by hand' : `${esc(BELL[s.bell].n)} · planned ${esc(mins(s.plan))}`}</span></div>
<span class="lbl">How did you feel?</span><div class="grid">${FEELS.map((f) => `<button class="chip${s.feel === f.k ? ' on' : ''}" data-sfeel="${f.k}">${f.n}</button>`).join('')}</div>
<button class="del" data-s="delete">${ic(I.trash)}Delete session</button>`
      return
    }
    if (mode === 'log') {
      const now = Date.now()
      const dayOpts = [0, -1, -2, -3, -4, -5, -6].map((d) => [d, d === 0 ? 'Today' : d === -1 ? 'Yesterday' : fmtWk.format(addDays(midnight(now), d))])
      sbody.innerHTML = `<div class="shd"><b>Log a sit</b>${close}</div><p class="sdesc">Meditated somewhere else? Add it so your streak knows.</p>
<span class="lbl">How long</span><div class="grid">${[5, 10, 15, 20, 30, 45, 60].map((m) => `<button class="chip${draft.min === m ? ' on' : ''}" data-lmin="${m}">${m} min</button>`).join('')}</div>
<span class="lbl">When</span><div class="grid">${dayOpts.map(([d, n]) => `<button class="chip${draft.d === d ? ' on' : ''}" data-lday="${d}">${esc(n)}</button>`).join('')}</div>
<button class="save" data-s="save">Add ${esc(mins(draft.min * 60))}</button>`
    }
  }
  function pick(v) {
    const k = draft?.k
    if (k === 'bell' && BELL[v]) { P.bell = v; save({ bell: v }); strike(v) }
    if (k === 'amb' && AMB[v]) {
      P.amb = v; save({ amb: v })
      clearTimeout(prevT)
      if (v === 'off') stopAmb(0.5); else { startAmb(v); prevT = setTimeout(() => stopAmb(1.2), 4500) }
    }
    if (k === 'iv') { P.iv = +v; save({ iv: P.iv }) }
    if (k === 'warm') { P.warm = +v; save({ warm: P.warm }) }
    if (k === 'goal') { P.goal = +v; save({ goal: P.goal }) }
    paintSheet()
    renderAll(false)
    if (k === 'iv' || k === 'warm' || k === 'goal') setTimeout(() => { if (mode === 'opt') closeSheet() }, 220)
  }
  sbody.addEventListener('click', (e) => {
    const b = e.target.closest('button')
    if (!b) return
    if (b.dataset.s === 'close') { closeSheet(); return }
    if (b.dataset.pick != null) { pick(b.dataset.pick); return }
    if (b.dataset.sfeel) {
      const s = sessions.get(sid)
      if (!s) return
      const f = s.feel === b.dataset.sfeel ? null : b.dataset.sfeel
      const ns = { ...s, feel: f }
      sessions.set(s.id, ns); put(ns); paintSheet(); renderAll(false)
      return
    }
    if (b.dataset.s === 'delete') {
      const s = sessions.get(sid)
      if (!s) return
      sessions.delete(s.id); del(s.id); closeSheet(); renderAll(false)
      toast(`Deleted · ${mins(s.secs)}`, () => { sessions.set(s.id, s); put(s); renderAll(false) })
      return
    }
    if (b.dataset.lmin) { draft.min = +b.dataset.lmin; paintSheet(); return }
    if (b.dataset.lday != null) { draft.d = +b.dataset.lday; paintSheet(); return }
    if (b.dataset.s === 'save' && mode === 'log') {
      const now = Date.now()
      let at = draft.d === 0 ? now - draft.min * 6e4 : addDays(midnight(now), draft.d) + 8 * 36e5
      at = Math.max(midnight(addDays(now, draft.d)), at)
      const rec = sanitize({ id: uid(), at, secs: draft.min * 60, plan: draft.min * 60, done: true, bell: P.bell, logged: true })
      if (!rec) return
      sessions.set(rec.id, rec); put(rec); closeSheet(); renderAll(false)
      toast(`Added · ${mins(rec.secs)}`)
    }
  })
  layer.querySelector('.scrim').addEventListener('click', closeSheet)
  // swipe down to dismiss — from the grab bar, or from the sheet body when scrolled to top
  {
    let y0 = 0, dy = 0, dragging = false, t0 = 0
    const start = (e) => {
      if (!e.target.closest('.grab') && sbody.scrollTop > 0) return
      y0 = e.touches[0].clientY; dy = 0; dragging = true; t0 = Date.now()
    }
    const move = (e) => {
      if (!dragging) return
      dy = e.touches[0].clientY - y0
      if (dy <= 0) { panel.style.transform = ''; panel.classList.remove('drag'); return }
      panel.classList.add('drag')
      panel.style.transform = `translateY(${dy}px)`
      if (e.cancelable) e.preventDefault()
    }
    const end = () => {
      if (!dragging) return
      dragging = false
      panel.classList.remove('drag')
      const v = dy / Math.max(1, Date.now() - t0)
      if (dy > 120 || (dy > 40 && v > 0.6)) closeSheet()
      else panel.style.transform = ''
    }
    panel.addEventListener('touchstart', start, { passive: true })
    panel.addEventListener('touchmove', move, { passive: false })
    panel.addEventListener('touchend', end)
    panel.addEventListener('touchcancel', end)
    grab.addEventListener('click', closeSheet)
  }

  // ───────────────────────── home + session clicks ─────────────────────────
  app.addEventListener('click', (e) => {
    if (e.target.closest('.panel')) return
    if (e.target.closest('.sess') && actx?.state !== 'running') audio()
    const b = e.target.closest('button')
    if (!b) return
    const act = b.dataset.act
    if (act === 'retry') { scroller.innerHTML = ''; load().catch(showError); return }
    if (act === 'begin') { begin(); return }
    if (b.dataset.min) { setMin(+b.dataset.min, true); return }
    if (b.dataset.opt) { openSheet('opt', b.dataset.opt); return }
    if (b.dataset.sess) { openSheet('sess', b.dataset.sess); return }
    if (act === 'log') { openSheet('log'); return }
    if (act === 'all') { showAll = !showAll; save({ all: showAll }); renderAll(false); return }
    if (act === 'clear-ex') {
      const ex = [...sessions.values()].filter((s) => s.sample)
      for (const s of ex) { sessions.delete(s.id); del(s.id) }
      renderAll(false)
      toast(`Cleared ${ex.length} examples`, () => { for (const s of ex) { sessions.set(s.id, s); put(s) } renderAll(false) })
      return
    }
    if (act === 'try-ex') { seedExamples(); renderAll(false); scroller.scrollTo?.({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); return }
    // session
    if (act === 'sound') { audio(); if (live && !live.pausedAt) startAmb(live.amb); tick(); return }
    if (act === 'pp') { pauseToggle(); return }
    if (act === 'plus1' && live) { live.dur = Math.min(6 * 3600, live.dur + 60); putLive(); tick(true); return }
    if (act === 'end' && live) { confirmOpen = true; paintSess(); return }
    if (act === 'keep') { confirmOpen = false; paintSess(); return }
    if (act === 'endsave') { finish(false); return }
    if (act === 'discard') { live = null; putLive(); stopAmb(0.8); wakeOff(); view = null; closeSess(); return }
    if (b.dataset.feel && doneRec) {
      const s = sessions.get(doneRec.rec.id)
      if (!s) return
      const ns = { ...s, feel: s.feel === b.dataset.feel ? null : b.dataset.feel }
      sessions.set(ns.id, ns); put(ns); doneRec.rec = ns
      sui.querySelectorAll('[data-feel]').forEach((x) => x.classList.toggle('on', x.dataset.feel === ns.feel))
      return
    }
    if (act === 'done') { closeSess(); return }
  })

  // ───────────────────────── host lifecycle ─────────────────────────
  const offPause = ctx.onPause?.(() => {
    stopTick(); stopLoop(); wakeOff()
    try { if (actx && actx.state === 'running') actx.suspend().catch(() => {}) } catch {}
  })
  const offResume = ctx.onResume?.(() => {
    if (live && view === 'run') {
      try { if (!live.pausedAt) actx?.resume().catch(() => {}) } catch {}
      const now = Date.now()
      // no catch-up bells for time spent away; just carry on (or finish quietly)
      if (!live.pausedAt && medMs(now) >= live.dur * 1000) { finish(true); return }
      if (live.iv) lastK = Math.floor(medMs(now) / (live.iv * 1000))
      if (elapsed(now) >= live.warm * 1000) rungStart = true
      if (!live.pausedAt) wakeOn()
      startTick()
    } else if (loaded && !view) renderAll(false)
    kick()
  })
  cleanups.push(() => { try { offPause?.() } catch {} try { offResume?.() } catch {} })
  const offTheme = ctx.onThemeChange?.(() => {
    applyVars()
    if (loaded) renderAll(false)
    if (view === 'run') drawOrb(Date.now())
  })
  cleanups.push(() => { try { offTheme?.() } catch {} })
  try {
    let lastW = app.clientWidth, lastH = app.clientHeight
    const ro = new ResizeObserver(() => {
      const was = app.classList.contains('compact'); sizeCheck()
      if (view === 'run' && (Math.abs(app.clientWidth - lastW) > 8 || Math.abs(app.clientHeight - lastH) > 8)) { sizeStage(); drawOrb(Date.now()) }
      if (loaded && was !== app.classList.contains('compact')) renderAll(false)
      lastW = app.clientWidth; lastH = app.clientHeight
    })
    ro.observe(app); cleanups.push(() => ro.disconnect())
  } catch {}

  // ───────────────────────── go ─────────────────────────
  await load()
}
