// nexow:mobile-ready
// Word of the Day — one remarkable English word a day, picked from a built-in list of 270
// words (the pick is the same for everyone on a given date). Its definitions, phonetics,
// examples, synonyms and pronunciation recordings come live from the keyless Free Dictionary
// API (https://api.dictionaryapi.dev/api/v2/entries/en/<word>, Wiktionary data, CC BY-SA)
// through ctx.data.http, falling back to Wiktionary's keyless definition API when it is down;
// recordings play through ctx.audio, with the device voice as fallback.
// Look up any word, tap a synonym to follow it, keep favourites, practise them in a quick quiz,
// and keep a daily streak.
// Storage: ctx.store `fav:<word>` → { w, e (slim entry), at, sample? } — favourite words;
//          ctx.store `seen:<YYYY-MM-DD>` → { w, at } — days you opened the word (streak dots).
// ctx.state: { cache: { word: slimEntry } (last 10 lookups, offline copy), recent: [word],
//          best (best practice round) }.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'wd'
  root.innerHTML = ''

  // ── Constants & helpers ───────────────────────────────────────────────────
  const LOC = 'en-US'
  const API = 'https://api.dictionaryapi.dev/api/v2/entries/en/'
  const WIKT = 'https://en.wiktionary.org/api/rest_v1/page/definition/'
  const BACK_DAYS = 27
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const LONG = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'short', day: 'numeric' })
  const FULL = new Intl.DateTimeFormat(LOC, { weekday: 'long', month: 'long', day: 'numeric' })
  const DOW = new Intl.DateTimeFormat(LOC, { weekday: 'narrow' })
  const MD = new Intl.DateTimeFormat(LOC, { month: 'short', day: 'numeric' })
  const pad = (n) => String(n).padStart(2, '0')
  const dayAt = (off) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + off); return d }
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const dayNum = (d) => Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5)
  const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '…' : s }
  const norm = (w) => String(w || '').trim().toLowerCase().replace(/\s+/g, ' ')
  const svg = (inner, size = 20, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const I = {
    left: '<path d="M15 6l-6 6 6 6"/>',
    right: '<path d="M9 6l6 6-6 6"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    heart: '<path d="M12 20s-7.5-4.4-7.5-10.1A4.4 4.4 0 0 1 12 7.3a4.4 4.4 0 0 1 7.5 2.6C19.5 15.6 12 20 12 20z"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    flame: '<path d="M12 21c-3.6 0-6-2.5-6-5.8 0-3.9 3.4-5.6 3.9-9.7 2.7 1.7 4.2 4 4.4 6.3.8-.7 1.3-1.7 1.4-2.9 1.6 1.6 2.3 3.6 2.3 5.6 0 3.8-2.6 6.5-6 6.5z"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/>',
    retry: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
    ext: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    cards: '<rect x="3.5" y="6.5" width="13" height="14" rx="2.5"/><path d="M8 3.5h10a2.5 2.5 0 0 1 2.5 2.5v11"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    cloud: '<path d="M7 18h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.2 4.4 4.4 0 0 0 7 18z"/><path d="M4 4l16 16"/>'
  }

  // The daily pick: a fixed, seeded shuffle of the list, indexed by the local calendar day.
  const WORDS = ('serendipity petrichor ephemeral mellifluous halcyon luminous ebullient sanguine quixotic laconic ineffable nefarious pernicious ubiquitous wanderlust eloquent ethereal solitude epiphany cacophony euphoria nostalgia labyrinth zenith nadir panacea paradigm plethora quintessential resilience sagacious tenacious vicarious whimsical zealous ameliorate anachronism benevolent cajole candor capricious cogent conundrum debacle demure diaphanous dichotomy effervescent enigma esoteric euphemism exuberant fastidious felicity fortuitous gregarious hubris idiosyncrasy immutable impetuous incandescent indelible insidious intrepid juxtapose kaleidoscope languid lethargic loquacious magnanimous malleable meticulous myriad nebulous nonchalant oblivion obsequious opulent palpable paragon penchant perfunctory perspicacious placid poignant pragmatic precocious proclivity profound propensity quandary querulous raconteur rapport reticent reverie sanctuary scintillating sedentary sequester solace sophistry spurious stoic sublime surreptitious taciturn tantamount temerity tenuous tranquil transient trepidation truculent umbrage unequivocal vacillate venerable verbose vestige vex vivacious voracious wistful zephyr aplomb apricity bucolic cathartic clandestine coalesce cognizant convivial crepuscular dalliance dulcet ebb elixir emollient ennui ephemera equanimity erudite evanescent exquisite facetious fecund forlorn gossamer harbinger heuristic iconoclast imbroglio inure irreverent jubilant kismet lagniappe lassitude limerence lithe lucid maelstrom melancholy mercurial miasma moxie nascent nimble nuance oeuvre onomatopoeia orotund palimpsest panoply paucity peregrinate peripatetic petulant phlegmatic plucky pristine quaint quell quiescent quip rambunctious rapturous recalcitrant redolent resplendent ruminate salient sartorial scrumptious serene sibilant sonorous spry susurrus svelte syzygy tacit talisman tryst umbra uncanny vagary verdant verisimilitude vignette virtuoso wane winsome woebegone yearn zest ambrosia aurora blithe brouhaha cadence calamity chimera cherish clemency cornucopia dauntless defenestration dexterity effulgent embrace epitome ethos fable flabbergast frolic glimmer guile hullabaloo incognito inkling jovial keen lullaby marvel meander mirth nebula nostrum oasis odyssey panache paradox quagmire quintessence radiant riddle saunter shenanigan smithereens solstice tempest thrive trinket utopia vortex wherewithal whimsy wonder').split(' ')
  const ORDER = (() => {
    let s = 0x5eed1e5
    const rnd = () => { s |= 0; s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
    const a = WORDS.slice()
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] }
    return a
  })()
  const wordFor = (off) => ORDER[((dayNum(dayAt(off)) % ORDER.length) + ORDER.length) % ORDER.length]
  const SAMPLES = ['petrichor', 'halcyon', 'sonorous']

  // ── State ─────────────────────────────────────────────────────────────────
  const st = ctx.state || {}
  const cache = new Map(Object.entries(st.cache && typeof st.cache === 'object' ? st.cache : {}))
  let recent = Array.isArray(st.recent) ? st.recent.filter((w) => typeof w === 'string').slice(0, 8) : []
  let best = Number(st.best) || 0
  const favs = new Map() // word → { w, e, at, sample }
  const seen = new Map() // YYYY-MM-DD → { w, at }
  let off = 0 // 0 = today
  let pageOff = 0 // the strip shows days pageOff-6 … pageOff
  let hero = { w: wordFor(0), e: null, err: '', loading: true, stale: false }
  let alive = true
  let reqSeq = 0
  const timers = new Set()
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.wd{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important;touch-action:auto}
#root.wd>#wd-app{overflow:hidden!important;min-height:0}
#root.wd *{max-width:none!important;overflow-wrap:normal}
#root.wd svg{max-height:none!important}
#root.wd :where(button){min-width:0;min-height:0;overflow-wrap:normal;font-size:inherit;font-family:inherit}
#wd-app [hidden]{display:none!important}
#root.wd input{min-height:0;font-size:17px!important;max-width:none!important}
#root.wd a{color:inherit;text-decoration:none}
#wd-app{--plum:#5b2a86;--acc:#6d33a8;--accTx:#5f2a96;--hl:#ffc93c;--hlA:.62;--ok:#0f9f6e;--bad:#d9465f;
  --serif:"New York",ui-serif,"Iowan Old Style","Charter","Source Serif Pro",Georgia,"Times New Roman",serif;
  --mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace;
  position:relative;display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;
  color:var(--tx);background:var(--page);-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#wd-app.light{--page:color-mix(in srgb,var(--tbg) 88%,#ece4f6);--card:color-mix(in srgb,var(--tbg) 96%,#faf6ff);--hair:color-mix(in srgb,var(--tx) 10%,transparent);--line:transparent;
  --shadow:0 1px 2px rgba(50,20,80,.05),0 14px 30px -16px rgba(60,20,100,.28);--soft:color-mix(in srgb,var(--acc) 8%,transparent);--mut:color-mix(in srgb,var(--tx) 55%,transparent);--ink:color-mix(in srgb,var(--tx) 90%,#2a1040)}
#wd-app.dark{--page:color-mix(in srgb,var(--tbg) 88%,#2a1840);--card:color-mix(in srgb,var(--tbg) 82%,#3c2a55);--hair:color-mix(in srgb,#fff 10%,transparent);--line:color-mix(in srgb,#fff 9%,transparent);
  --shadow:none;--acc:#b78cff;--accTx:#c9a8ff;--plum:#3b1d5c;--hl:#ffb938;--hlA:.34;--hlW:#8b5cf6;--hlWA:.62;--ok:#34d399;--bad:#fb7185;--soft:color-mix(in srgb,var(--acc) 12%,transparent);--mut:color-mix(in srgb,var(--tx) 58%,transparent);--ink:var(--tx)}
#wd-app button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;-webkit-tap-highlight-color:transparent}
#wd-app .pr{transition:transform .14s ease}
#wd-app .pr:active{transform:scale(.96)}
/* top bar */
#wd-app .top{flex:0 0 auto;display:flex;align-items:center;gap:2px;padding:12px 8px 0 16px}
#wd-app .ttl{flex:1 1 auto;min-width:0}
#wd-app .kick{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--accTx);white-space:nowrap}
#wd-app .kick i{width:7px;height:7px;border-radius:2px;background:var(--hl);transform:rotate(45deg)}
#wd-app .ttl h1{margin:3px 0 0;font-size:22px;line-height:1.1;font-weight:750;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--ink)}
#wd-app .ib{position:relative;width:44px;height:44px;flex:0 0 44px;border-radius:50%;display:grid;place-items:center;color:var(--ink)}
#wd-app .ib:active{background:var(--soft)}
#wd-app .ib .bdg{position:absolute;top:3px;right:0;min-width:17px;height:17px;padding:0 4px;border-radius:9px;background:var(--acc);color:#fff;font-size:10.5px;font-weight:800;line-height:17px;text-align:center;box-shadow:0 0 0 2px var(--page)}
#wd-app.dark .ib .bdg{color:#1d0d33}
#wd-app .bdg.pop,#wd-app .stk.pop{animation:wdpop .45s cubic-bezier(.3,1.6,.5,1)}
#wd-app .stk{flex:0 0 auto;display:flex;align-items:center;gap:3px;height:30px;padding:0 10px 0 7px;margin-right:2px;border-radius:15px;background:color-mix(in srgb,var(--hl) 26%,transparent);color:color-mix(in srgb,var(--tx) 82%,#7a4b00);font-size:13.5px;font-weight:800;white-space:nowrap}
#wd-app.dark .stk{color:#ffd27a}
#wd-app .stk svg{color:#f08a00}
@keyframes wdpop{40%{transform:scale(1.35)}}
/* strip */
#wd-app .strip{flex:0 0 auto;display:flex;align-items:center;gap:2px;padding:10px 6px 10px 6px}
#wd-app .strip .ib{width:32px;flex-basis:32px;height:58px;border-radius:14px;color:var(--mut)}
#wd-app .strip .ib[disabled]{opacity:.22;pointer-events:none}
#wd-app .days{flex:1 1 auto;min-width:0;display:flex;gap:5px}
#wd-app .dc{position:relative;flex:1 1 0;min-width:0;height:58px;border-radius:16px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;background:var(--card);box-shadow:inset 0 0 0 1px var(--hair);color:var(--mut);transition:background .2s,color .2s,transform .14s}
#wd-app .dc small{font-size:10.5px;font-weight:750;letter-spacing:.06em}
#wd-app .dc b{font-family:var(--serif);font-size:22px;font-weight:700;line-height:1;color:var(--ink);text-transform:lowercase}
#wd-app .dc em{position:absolute;bottom:6px;width:5px;height:5px;border-radius:3px;background:var(--acc);opacity:0}
#wd-app .dc.seen em{opacity:.85}
#wd-app .dc.td small{color:var(--accTx)}
#wd-app .dc.td::after{content:"";position:absolute;top:-3px;left:50%;width:14px;height:4px;margin-left:-7px;border-radius:2px;background:var(--hl)}
#wd-app .dc.on small{color:color-mix(in srgb,#fff 72%,transparent)}
#wd-app .dc.on{background:var(--plum);box-shadow:none;color:color-mix(in srgb,#fff 70%,transparent)}
#wd-app .dc.on b{color:#fff}
#wd-app .dc.on em{background:var(--hl)}
#wd-app .dc:active{transform:scale(.94)}
/* scroll */
#wd-app .scroll{position:relative;flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:2px 16px max(24px,env(safe-area-inset-bottom))}
#wd-app .card{position:relative;background:var(--card);border-radius:24px;box-shadow:var(--shadow),inset 0 0 0 1px var(--line);margin:0 0 12px;padding:18px}
/* hero */
#wd-app .hero{padding:20px 18px 18px;overflow:hidden;overflow:clip}
#wd-app .hero::before{content:"";position:absolute;right:-60px;top:-70px;width:200px;height:200px;border-radius:50%;background:radial-gradient(closest-side,color-mix(in srgb,var(--acc) 16%,transparent),transparent);pointer-events:none}
#wd-app .hk{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:650;color:var(--mut);white-space:nowrap}
#wd-app .hk .tag{height:22px;padding:0 9px;border-radius:11px;background:var(--soft);color:var(--accTx);font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;line-height:22px}
#wd-app .wrow{display:flex;align-items:flex-start;gap:8px;margin-top:10px}
#wd-app .word{flex:1 1 auto;min-width:0;margin:0;font-family:var(--serif);font-weight:700;letter-spacing:-.025em;line-height:1.02;color:var(--ink);white-space:nowrap}
#wd-app .hl{position:relative;display:inline-block;z-index:0;padding:0 2px}
#wd-app .hl svg{position:absolute;left:-3%;bottom:-2%;width:106%;height:46%;z-index:-1;color:var(--hlW,var(--hl));opacity:var(--hlWA,var(--hlA));clip-path:inset(0 100% 0 0);transition:clip-path .7s cubic-bezier(.6,.05,.3,1) .15s}
#wd-app .hl.in svg{clip-path:inset(0 0 0 0)}
#wd-app .fav{flex:0 0 48px;width:48px;height:48px;border-radius:50%;display:grid;place-items:center;color:var(--mut);box-shadow:inset 0 0 0 1px var(--hair);position:relative;margin-top:4px}
#wd-app .fav.on{color:#fff;background:#e5476b;box-shadow:none}
#wd-app .fav.on svg path{fill:currentColor}
#wd-app .fav.bump{animation:wdheart .5s cubic-bezier(.3,1.7,.5,1)}
@keyframes wdheart{30%{transform:scale(.8)}60%{transform:scale(1.18)}}
#wd-app .burst{position:absolute;left:50%;top:50%;width:0;height:0;pointer-events:none}
#wd-app .burst i{position:absolute;left:-3px;top:-3px;width:6px;height:6px;border-radius:3px;background:var(--c);animation:wdfly .6s cubic-bezier(.2,.7,.3,1) forwards}
@keyframes wdfly{from{transform:rotate(var(--a)) translateY(0) scale(1);opacity:1}to{transform:rotate(var(--a)) translateY(-34px) scale(.3);opacity:0}}
#wd-app .say{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:14px}
#wd-app .ph{font-family:var(--mono);font-size:15px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;max-width:100%!important}
#wd-app .ph.vo{font-family:inherit;font-size:13.5px}
#wd-app .play{display:flex;align-items:center;gap:9px;height:44px;padding:0 16px 0 6px;border-radius:22px;background:var(--plum);color:#fff;font-size:14.5px;font-weight:700;white-space:nowrap}
#wd-app .play .disc{width:32px;height:32px;border-radius:50%;background:color-mix(in srgb,#fff 18%,transparent);display:flex;align-items:center;justify-content:center;gap:2px}
#wd-app .play .disc span{width:3px;height:12px;border-radius:2px;background:#fff;transform-origin:center}
#wd-app .play .disc span:nth-child(2){height:18px}
#wd-app .play .disc span:nth-child(3){height:9px}
#wd-app .play .disc span:nth-child(4){height:15px}
#wd-app .play.on .disc span{animation:wdbar .7s ease-in-out infinite alternate}
#wd-app .play.on .disc span:nth-child(2){animation-delay:-.2s}
#wd-app .play.on .disc span:nth-child(3){animation-delay:-.45s}
#wd-app .play.on .disc span:nth-child(4){animation-delay:-.1s}
@keyframes wdbar{from{transform:scaleY(.35)}to{transform:scaleY(1.1)}}
#wd-app .acc{display:flex;gap:4px}
#wd-app .acc button{height:30px;padding:0 10px;border-radius:15px;font-size:12px;font-weight:800;letter-spacing:.06em;color:var(--mut);box-shadow:inset 0 0 0 1px var(--hair);white-space:nowrap}
#wd-app .acc button.on{background:var(--soft);color:var(--accTx);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--acc) 35%,transparent)}
#wd-app .pos{display:flex;gap:6px;margin-top:16px;overflow-x:auto;scrollbar-width:none}
#wd-app .pos::-webkit-scrollbar{display:none}
#wd-app .pos button{flex:0 0 auto;height:34px;padding:0 14px;border-radius:17px;font-size:14px;font-weight:700;font-style:italic;font-family:var(--serif);white-space:nowrap;color:var(--mut);box-shadow:inset 0 0 0 1px var(--hair)}
#wd-app .pos button.on{background:var(--ink);color:var(--card);box-shadow:none}
/* definitions */
#wd-app .defs{list-style:none;margin:16px 0 0;padding:0;display:flex;flex-direction:column;gap:14px;counter-reset:d}
#wd-app .defs li{position:relative;padding-left:34px;font-size:16.5px;line-height:1.45;color:var(--tx);counter-increment:d;animation:wdin .4s both}
#wd-app .defs li::before{content:counter(d);position:absolute;left:0;top:1px;width:24px;height:24px;border-radius:8px;background:var(--soft);color:var(--accTx);font-size:12.5px;font-weight:800;display:grid;place-items:center}
#wd-app .defs .ex{display:block;margin-top:6px;padding-left:12px;border-left:3px solid color-mix(in srgb,var(--hl) 75%,transparent);font-family:var(--serif);font-style:italic;font-size:15.5px;color:var(--mut)}
#wd-app .defs .ex mark{background:none;color:var(--ink);font-weight:700}
#wd-app .more{margin-top:12px;height:36px;padding:0 4px;font-size:14px;font-weight:700;color:var(--accTx)}
@keyframes wdin{from{opacity:0;transform:translateY(6px)}}
/* sections */
#wd-app .sh{margin:0 0 10px;font-size:11.5px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--mut);white-space:nowrap}
#wd-app .chips{display:flex;flex-wrap:wrap;gap:8px}
#wd-app .chip{height:38px;padding:0 14px;border-radius:19px;font-size:15px;font-weight:600;white-space:nowrap;background:var(--soft);color:var(--ink)}
#wd-app .chip.ant{background:none;box-shadow:inset 0 0 0 1px var(--hair);color:var(--mut)}
#wd-app .chip.sm{height:34px;font-size:14px}
#wd-app .orig{margin:0;font-family:var(--serif);font-size:15.5px;line-height:1.5;color:var(--tx)}
/* practice teaser */
#wd-app .tease{display:flex;align-items:center;gap:14px;width:100%;text-align:left;background:linear-gradient(135deg,var(--plum),color-mix(in srgb,var(--plum) 70%,#c2410c));color:#fff;box-shadow:var(--shadow)}
#wd-app .tease .tic{flex:0 0 48px;width:48px;height:48px;border-radius:16px;display:grid;place-items:center;background:color-mix(in srgb,#fff 16%,transparent)}
#wd-app .tease b{display:block;font-size:16.5px;font-weight:750}
#wd-app .tease span{display:block;margin-top:2px;font-size:13.5px;opacity:.82;line-height:1.35}
#wd-app .tease .go{margin-left:auto;flex:0 0 auto;opacity:.8}
#wd-app .credit{margin:4px 4px 0;font-size:12px;line-height:1.5;color:var(--mut);text-align:center}
#wd-app .credit a{text-decoration:underline;text-underline-offset:2px}
/* states */
#wd-app .sk{border-radius:10px;background:linear-gradient(90deg,var(--soft) 0%,color-mix(in srgb,var(--acc) 16%,transparent) 50%,var(--soft) 100%);background-size:200% 100%;animation:wdsh 1.3s linear infinite}
@keyframes wdsh{to{background-position:-200% 0}}
#wd-app .err{display:flex;flex-direction:column;align-items:flex-start;gap:12px;margin-top:16px;padding:14px;border-radius:18px;background:color-mix(in srgb,var(--bad) 9%,transparent)}
#wd-app .err p{margin:0;font-size:15px;line-height:1.45;color:var(--tx)}
#wd-app .err p b{display:block;margin-bottom:2px}
#wd-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:44px;padding:0 18px;border-radius:22px;background:var(--acc);color:#fff;font-size:15px;font-weight:750;white-space:nowrap}
#wd-app.dark .btn{color:#1d0d33}
#wd-app .btn.ghost{background:var(--soft);color:var(--accTx)}
#wd-app .ban{display:flex;align-items:center;gap:8px;margin-top:14px;padding:8px 12px;border-radius:14px;background:var(--soft);font-size:13px;color:var(--mut)}
/* sheet */
#wd-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end;background:rgba(18,6,32,0);transition:background .28s}
#wd-app .layer.in{background:rgba(18,6,32,.42)}
#wd-app .sheet{position:relative;display:flex;flex-direction:column;max-height:92%;min-height:58%;background:var(--page);border-radius:26px 26px 0 0;transform:translateY(100%);transition:transform .32s cubic-bezier(.2,.8,.2,1);box-shadow:0 -10px 40px rgba(0,0,0,.18)}
#wd-app .layer.in .sheet{transform:none}
#wd-app .sheet.drag{transition:none}
#wd-app .shd{flex:0 0 auto;padding:8px 8px 6px 16px;touch-action:none}
#wd-app .grab{width:40px;height:5px;border-radius:3px;background:var(--hair);margin:0 auto 8px}
#wd-app .shrow{display:flex;align-items:center;gap:4px}
#wd-app .shrow h2{flex:1 1 auto;min-width:0;margin:0;font-size:20px;font-weight:750;letter-spacing:-.015em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#wd-app .sbody{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;padding:4px 16px max(24px,env(safe-area-inset-bottom))}
#wd-app .sform{display:flex;gap:8px;margin:0 0 14px}
#wd-app .sform label{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:8px;height:48px;padding:0 14px;border-radius:16px;background:var(--card);box-shadow:var(--shadow),inset 0 0 0 1px var(--hair);color:var(--mut)}
#wd-app .sform input{flex:1 1 auto;min-width:0;width:100%;height:46px;border:0;outline:0;background:none;color:var(--tx);font-family:inherit}
#wd-app .sform input::placeholder{color:var(--mut)}
#wd-app .sform .btn{height:48px;border-radius:16px}
#wd-app .sword{font-size:40px}
#wd-app .empty{padding:18px 4px;text-align:center}
#wd-app .empty .big{font-family:var(--serif);font-size:24px;font-weight:700;color:var(--ink);margin:6px 0}
#wd-app .empty p{margin:0 auto 16px;max-width:290px!important;font-size:15px;line-height:1.45;color:var(--mut)}
#wd-app .empty .chips{justify-content:center}
/* favourites */
#wd-app .fl{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
#wd-app .fi{display:flex;align-items:center;gap:6px;padding:12px 6px 12px 16px;border-radius:20px;background:var(--card);box-shadow:var(--shadow),inset 0 0 0 1px var(--line);animation:wdin .35s both}
#wd-app .fi .fx{flex:1 1 auto;min-width:0;text-align:left;overflow:hidden}
#wd-app .fi .fw{display:flex;align-items:baseline;gap:8px;white-space:nowrap}
#wd-app .fi .fw b{flex:0 0 auto;max-width:100%!important;font-family:var(--serif);font-size:21px;font-weight:700;color:var(--ink);overflow:hidden;text-overflow:ellipsis}
#wd-app .fi .fw i{flex:0 100 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;font-family:var(--serif);font-size:13.5px;color:var(--accTx)}
#wd-app .fi .fw em{flex:0 0 auto;font-style:normal;height:19px;padding:0 7px;border-radius:10px;background:color-mix(in srgb,var(--hl) 30%,transparent);font-size:10.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;line-height:19px;color:var(--tx)}
#wd-app .fi .fd{margin-top:3px;font-size:14px;line-height:1.35;color:var(--mut);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#wd-app .fi .ib{color:var(--mut)}
#wd-app .fi .ib.p{color:var(--accTx)}
#wd-app .fhead{display:flex;align-items:center;gap:10px;margin:0 0 12px}
#wd-app .fhead>span{flex:1 1 auto;min-width:0;font-size:14px;color:var(--mut);white-space:nowrap}
#wd-app .link{height:36px;padding:0 6px;font-size:14px;font-weight:700;color:var(--accTx);white-space:nowrap}
/* quiz */
#wd-app .qz .qprog{display:flex;gap:6px;margin:2px 0 16px}
#wd-app .qz .qprog i{flex:1 1 0;height:6px;border-radius:3px;background:var(--hair)}
#wd-app .qz .qprog i.ok{background:var(--ok)}
#wd-app .qz .qprog i.no{background:var(--bad)}
#wd-app .qz .qprog i.cur{background:var(--acc)}
#wd-app .qcard{padding:22px 20px}
#wd-app .qcard .qk{font-size:11.5px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--mut)}
#wd-app .qcard .qd{margin:10px 0 0;font-family:var(--serif);font-size:20px;line-height:1.4;color:var(--ink)}
#wd-app .qcard .qd .blank{display:inline-block;width:64px;border-bottom:2px solid var(--acc);vertical-align:baseline}
#wd-app .opts{display:flex;flex-direction:column;gap:10px;margin-top:14px}
#wd-app .opt{display:flex;align-items:center;gap:12px;min-height:56px;padding:0 18px;border-radius:18px;background:var(--card);box-shadow:var(--shadow),inset 0 0 0 1px var(--hair);font-family:var(--serif);font-size:20px;font-weight:700;color:var(--ink);text-align:left;transition:background .2s,color .2s,transform .14s}
#wd-app .opt span{flex:1 1 auto}
#wd-app .opt.ok{background:color-mix(in srgb,var(--ok) 16%,var(--card));box-shadow:inset 0 0 0 2px var(--ok)}
#wd-app .opt.no{background:color-mix(in srgb,var(--bad) 14%,var(--card));box-shadow:inset 0 0 0 2px var(--bad);animation:wdshake .35s}
#wd-app .opt.dim{opacity:.5}
#wd-app .opt svg{color:var(--ok)}
@keyframes wdshake{25%{transform:translateX(-6px)}75%{transform:translateX(6px)}}
#wd-app .qend{text-align:center;padding:16px 8px}
#wd-app .qend .score{font-family:var(--serif);font-size:64px;font-weight:700;line-height:1;color:var(--ink)}
#wd-app .qend .score small{font-size:28px;color:var(--mut)}
#wd-app .qend p{margin:10px 0 18px;font-size:15.5px;color:var(--mut)}
#wd-app .qend .row{display:flex;gap:10px;justify-content:center}
/* toast */
#wd-app .toast{position:absolute;left:50%;bottom:max(20px,env(safe-area-inset-bottom));z-index:40;transform:translate(-50%,20px);opacity:0;padding:12px 18px;border-radius:16px;background:var(--ink);color:var(--page);font-size:14.5px;font-weight:650;white-space:nowrap;pointer-events:none;transition:opacity .25s,transform .25s}
#wd-app .toast.on{opacity:1;transform:translate(-50%,0)}
@media (max-height:460px){
  #wd-app .strip{display:none}
  #wd-app .top{padding-top:10px}
  #wd-app .scroll{padding-top:10px}
  #wd-app .hero{padding:16px}
}
@media (prefers-reduced-motion:reduce){
  #wd-app *,#wd-app *::before{animation:none!important;transition:none!important}
  #wd-app .hl svg{clip-path:none}
}`
  root.appendChild(style)

  const app = document.createElement('div')
  app.id = 'wd-app'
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
  <div class="ttl"><div class="kick"><i></i>Word of the Day</div><h1 data-el="date"></h1></div>
  <div data-el="stk"></div>
  <button class="ib pr" data-act="search" aria-label="Look up a word">${svg(I.search, 22)}</button>
  <button class="ib pr" data-act="favs" aria-label="Favourite words">${svg(I.heart, 22)}<span data-el="badge"></span></button>
</header>
<nav class="strip" aria-label="Previous days">
  <button class="ib pr" data-act="older" aria-label="Older words">${svg(I.left, 20)}</button>
  <div class="days" data-el="days"></div>
  <button class="ib pr" data-act="newer" aria-label="Newer words">${svg(I.right, 20)}</button>
</nav>
<main class="scroll" data-el="scroll"></main>
<div class="toast" data-el="toast" role="status"></div>`
  const $ = (k) => app.querySelector(`[data-el="${k}"]`)
  const scrollEl = $('scroll')

  // ── Entry parsing ─────────────────────────────────────────────────────────
  // Slim form: { w, ph, au: [{ u, l }], m: [{ p, d: [{ t, ex }], syn, ant }], o, src }
  const slim = (list, asked) => {
    if (!Array.isArray(list) || !list.length) return null
    const first = list[0] || {}
    const out = { w: String(first.word || asked), ph: '', au: [], m: [], o: '', src: '' }
    const seenAu = new Set()
    const byPos = new Map()
    for (const en of list) {
      if (!out.ph && en.phonetic) out.ph = String(en.phonetic)
      if (!out.o && en.origin) out.o = clip(en.origin, 400)
      if (!out.src && Array.isArray(en.sourceUrls) && en.sourceUrls[0]) out.src = String(en.sourceUrls[0])
      for (const p of en.phonetics || []) {
        if (!out.ph && p.text) out.ph = String(p.text)
        const u = p.audio && String(p.audio)
        if (u && /^https:\/\//.test(u) && !seenAu.has(u)) {
          seenAu.add(u)
          const m = u.match(/-(us|uk|au|ca|nz|ie|in|sco)\.(mp3|ogg|wav)/i)
          out.au.push({ u, l: m ? m[1].toUpperCase() : 'Audio' })
        }
      }
      for (const mm of en.meanings || []) {
        const p = String(mm.partOfSpeech || 'word')
        let g = byPos.get(p)
        if (!g) { g = { p, d: [], syn: [], ant: [] }; byPos.set(p, g) }
        for (const d of mm.definitions || []) {
          if (g.d.length < 8 && d.definition) g.d.push({ t: clip(d.definition, 360), ex: d.example ? clip(d.example, 240) : '' })
          for (const s of d.synonyms || []) if (!g.syn.includes(s)) g.syn.push(s)
          for (const s of d.antonyms || []) if (!g.ant.includes(s)) g.ant.push(s)
        }
        for (const s of mm.synonyms || []) if (!g.syn.includes(s)) g.syn.push(s)
        for (const s of mm.antonyms || []) if (!g.ant.includes(s)) g.ant.push(s)
      }
    }
    const rank = { US: 0, UK: 1, AU: 2, CA: 3 }
    out.au.sort((a, b) => (rank[a.l] ?? 9) - (rank[b.l] ?? 9))
    out.au = out.au.slice(0, 3)
    out.m = [...byPos.values()].filter((g) => g.d.length).map((g) => ({ ...g, syn: g.syn.slice(0, 10), ant: g.ant.slice(0, 6) }))
    return out.m.length ? out : null
  }

  const remember = (e) => {
    const k = norm(e.w)
    cache.delete(k)
    cache.set(k, e)
    while (cache.size > 10) cache.delete(cache.keys().next().value)
    try { ctx.setState?.({ cache: Object.fromEntries(cache) }) } catch {}
  }

  class LookupError extends Error { constructor(msg, kind) { super(msg); this.kind = kind } }
  // Free Dictionary first (phonetics, recordings, synonyms, origin). Its origin goes down from
  // time to time (Cloudflare 5xx on every uncached word), so a 5xx, a timeout or a "no entry"
  // falls back to Wiktionary's own keyless definition API — same source text, no recordings
  // (the device voice speaks the word instead).
  let fdDownAt = 0 // last time the Free Dictionary answered 5xx: skip the polite retry for a while
  const fdLookup = async (k) => {
    let r = null
    const tries = Date.now() - fdDownAt < 120000 ? 1 : 2
    for (let attempt = 0; attempt < tries; attempt++) {
      try { r = await ctx.data.http({ url: API + encodeURIComponent(k), cacheSeconds: 86400, timeoutMs: 9000 }) } catch { r = null }
      if (r && r.status < 500) break
      fdDownAt = Date.now()
      if (attempt + 1 < tries) await new Promise((z) => setTimeout(z, 600))
      if (!alive) return { kind: 'net' }
    }
    if (!r) return { kind: 'net', msg: 'The dictionary isn’t answering right now.' }
    if (r.status === 404 || (r.data && !Array.isArray(r.data) && r.data.title)) return { kind: 'missing' }
    if (r.status < 200 || r.status >= 300) return { kind: 'net', msg: 'The dictionary isn’t answering right now.' }
    let data = r.data
    if (!data && r.text) { try { data = JSON.parse(r.text) } catch {} }
    const e = slim(data, k)
    return e ? { e } : { kind: 'missing' }
  }
  const strip = (html) => {
    try { return (new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim() } catch { return String(html || '').replace(/<[^>]*>/g, '').trim() }
  }
  const wkLookup = async (k) => {
    const auP = wkAudio(k)
    let r = null
    try { r = await ctx.data.http({ url: WIKT + encodeURIComponent(k.replace(/ /g, '_')), cacheSeconds: 86400, timeoutMs: 9000 }) } catch { return { kind: 'net' } }
    if (!r) return { kind: 'net' }
    if (r.status === 404) return { kind: 'missing' }
    if (r.status < 200 || r.status >= 300) return { kind: 'net', msg: 'The dictionary isn’t answering right now.' }
    let data = r.data
    if (!data && r.text) { try { data = JSON.parse(r.text) } catch {} }
    const list = Array.isArray(data?.en) ? data.en : []
    const byPos = new Map()
    for (const sec of list) {
      const p = String(sec.partOfSpeech || 'word').toLowerCase()
      let g = byPos.get(p)
      if (!g) { g = { p, d: [], syn: [], ant: [] }; byPos.set(p, g) }
      for (const d of sec.definitions || []) {
        const t = strip(d.definition)
        if (!t || g.d.length >= 8) continue
        const ex = Array.isArray(d.parsedExamples) && d.parsedExamples[0]?.example ? strip(d.parsedExamples[0].example) : Array.isArray(d.examples) && d.examples[0] ? strip(d.examples[0]) : ''
        g.d.push({ t: clip(t, 360), ex: ex && !/example for this sense|^\(/i.test(ex) ? clip(ex, 240) : '' })
      }
    }
    const formOf = /^(alternative|obsolete|archaic|plural|misspelling|eye dialect|nonstandard)\b.*\bof\b/i
    for (const g of byPos.values()) g.d.sort((a, b) => formOf.test(a.t) - formOf.test(b.t))
    const m = [...byPos.values()].filter((g) => g.d.length)
    if (!m.length) return { kind: 'missing' }
    return { e: { w: k, ph: '', au: await auP, m, o: '', src: 'https://en.wiktionary.org/wiki/' + encodeURIComponent(k.replace(/ /g, '_')), via: 'wikt' } }
  }
  // Wiktionary's pronunciation recordings live on Commons (en-us-<word>.ogg …). The keyless
  // MediaWiki API lists a page's files; Commons serves an mp3 transcode of each .ogg, which
  // every WebView can play (iOS cannot play Ogg).
  const wkAudio = async (k) => {
    try {
      const t = encodeURIComponent(k.replace(/ /g, '_'))
      const r = await ctx.data.http({ url: `https://en.wiktionary.org/w/api.php?action=query&format=json&generator=images&titles=${t}&gimlimit=50&prop=imageinfo&iiprop=url`, cacheSeconds: 86400, timeoutMs: 8000 })
      let data = r?.data
      if (!data && r?.text) { try { data = JSON.parse(r.text) } catch {} }
      const pages = Object.values(data?.query?.pages || {})
      const out = []
      for (const p of pages) {
        const title = String(p?.title || '')
        const url = String(p?.imageinfo?.[0]?.url || '').split('?')[0]
        const m = title.match(/^File:en-(us|uk|gb|au|ca|nz|ie)-(.+)\.(ogg|oga|mp3|wav)$/i)
        if (!m || !/^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\//.test(url)) continue
        if (norm(m[2].replace(/_/g, ' ')).replace(/[^a-z ]/g, '') !== k.replace(/[^a-z ]/g, '')) continue
        const name = url.split('/').pop()
        const u = /\.mp3$/i.test(url) ? url : url.replace('/commons/', '/commons/transcoded/') + '/' + name + '.mp3'
        const l = m[1].toUpperCase() === 'GB' ? 'UK' : m[1].toUpperCase()
        if (!out.some((a) => a.l === l)) out.push({ u, l })
      }
      const rank = { US: 0, UK: 1, AU: 2, CA: 3 }
      return out.sort((a, b) => (rank[a.l] ?? 9) - (rank[b.l] ?? 9)).slice(0, 3)
    } catch { return [] }
  }
  const lookup = async (word, keep = true) => {
    const k = norm(word)
    let res = await fdLookup(k)
    if (!res.e && alive) {
      const alt = await wkLookup(k)
      if (alt.e) res = alt
      else if (res.kind === 'missing' && alt.kind === 'net') res = { kind: 'missing' }
      else if (res.kind === 'net' && alt.kind === 'missing') res = { kind: 'missing' }
    }
    if (!res.e) {
      if (res.kind === 'missing') throw new LookupError(`No definition found for “${word}”.`, 'missing')
      throw new LookupError(res.msg || 'The dictionary did not answer. Check your connection.', 'net')
    }
    if (keep) remember(res.e)
    return res.e
  }

  // ── Store ─────────────────────────────────────────────────────────────────
  let toastT = 0
  const toast = (msg) => {
    const t = $('toast')
    t.textContent = msg
    t.classList.add('on')
    clearTimeout(toastT)
    toastT = setTimeout(() => t.classList.remove('on'), 2200)
  }
  const sput = async (k, v) => { try { await ctx.store.put(k, v); return true } catch { toast("Couldn't save — check your connection"); return false } }
  const sdel = async (k) => { try { await ctx.store.delete(k); return true } catch { toast("Couldn't remove — try again"); return false } }

  const streak = () => {
    let n = 0
    for (let i = 0; i > -400; i--) {
      if (seen.has(keyOf(dayAt(i)))) n++
      else if (i === 0) continue // today not opened yet doesn't break yesterday's streak
      else break
    }
    return n
  }

  const markSeen = async () => {
    const k = keyOf(dayAt(0))
    if (seen.has(k)) return
    const v = { w: wordFor(0), at: Date.now() }
    seen.set(k, v)
    renderTop(true)
    renderStrip()
    await sput('seen:' + k, v)
  }

  // ── Audio ─────────────────────────────────────────────────────────────────
  let player = null
  let playingBtn = null
  let accentPick = 0
  const stopAudio = () => {
    try { player?.pause() } catch {}
    try { window.speechSynthesis?.cancel() } catch {}
    playingBtn?.classList.remove('on')
    playingBtn = null
  }
  const speak = (word, btn) => {
    const s = window.speechSynthesis
    if (!s || typeof SpeechSynthesisUtterance === 'undefined') { toast('No voice available on this device'); btn.classList.remove('on'); playingBtn = null; return }
    try {
      s.cancel()
      const u = new SpeechSynthesisUtterance(word)
      u.lang = 'en-US'
      u.rate = 0.85
      u.onend = u.onerror = () => { if (playingBtn === btn) { btn.classList.remove('on'); playingBtn = null } }
      s.speak(u)
      later(() => { if (playingBtn === btn && !s.speaking) { btn.classList.remove('on'); playingBtn = null } }, 4000)
    } catch { btn.classList.remove('on'); playingBtn = null }
  }
  const play = (e, btn, idx) => {
    if (playingBtn === btn) { stopAudio(); return }
    stopAudio()
    playingBtn = btn
    btn.classList.add('on')
    const a = e.au[idx] || e.au[0]
    if (!a || typeof ctx.audio !== 'function') { speak(e.w, btn); return }
    try {
      if (!player) { player = document.createElement('audio'); player.preload = 'auto'; player.crossOrigin = 'anonymous' }
      player.onended = () => { if (playingBtn === btn) { btn.classList.remove('on'); playingBtn = null } }
      player.onerror = () => { if (playingBtn === btn) speak(e.w, btn) }
      player.src = ctx.audio(a.u)
      const p = player.play()
      if (p && p.catch) p.catch(() => { if (playingBtn === btn) speak(e.w, btn) })
    } catch { speak(e.w, btn) }
  }

  // ── Renderers ─────────────────────────────────────────────────────────────
  const burst = (host) => {
    if (reduced) return
    const b = document.createElement('span')
    b.className = 'burst'
    const cols = ['#e5476b', '#ffc93c', '#b78cff', '#ff8a4c']
    b.innerHTML = Array.from({ length: 10 }, (_, i) => `<i style="--a:${i * 36}deg;--c:${cols[i % 4]}"></i>`).join('')
    host.appendChild(b)
    later(() => b.remove(), 700)
  }

  const renderTop = (pop) => {
    const d = dayAt(off)
    $('date').textContent = off === 0 ? LONG.format(d) : off === -1 ? 'Yesterday · ' + MD.format(d) : LONG.format(d)
    const n = streak()
    $('stk').innerHTML = n >= 1 ? `<div class="stk${pop ? ' pop' : ''}" title="Daily streak">${svg(I.flame, 16, 2.2)}${n}</div>` : ''
    const c = favs.size
    $('badge').innerHTML = c ? `<span class="bdg${pop === 'fav' ? ' pop' : ''}">${c}</span>` : ''
  }

  const renderStrip = () => {
    let h = ''
    for (let i = pageOff - 6; i <= pageOff; i++) {
      const d = dayAt(i)
      const w = wordFor(i)
      h += `<button class="dc${i === off ? ' on' : ''}${i === 0 ? ' td' : ''}${seen.has(keyOf(d)) ? ' seen' : ''}" data-day="${i}" aria-label="${esc(FULL.format(d))}"><small>${esc(DOW.format(d))}</small><b>${esc(w[0])}</b><em></em></button>`
    }
    $('days').innerHTML = h
    app.querySelector('[data-act=older]').disabled = pageOff - 6 <= -BACK_DAYS
    app.querySelector('[data-act=newer]').disabled = pageOff >= 0
  }

  const markEx = (ex, w) => {
    const s = esc(ex)
    const stem = esc(w).slice(0, Math.max(3, w.length - 2))
    try { return s.replace(new RegExp(`\\b(${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\w*)`, 'gi'), '<mark>$1</mark>') } catch { return s }
  }

  // Shared body: pronunciation, part-of-speech tabs, definitions, synonyms, origin.
  const posSel = new WeakMap()
  const expanded = new WeakSet()
  const sayRow = (e) => {
    const ac = e.au.length > 1 ? `<div class="acc">${e.au.map((a, i) => `<button class="pr${i === accentPick % e.au.length ? ' on' : ''}" data-accent="${i}">${esc(a.l)}</button>`).join('')}</div>` : ''
    return `<div class="say">
      <button class="play pr" data-act="play" aria-label="Hear “${esc(e.w)}”"><span class="disc"><span></span><span></span><span></span><span></span></span>Listen</button>
      ${ac}${e.ph ? `<span class="ph">${esc(e.ph)}</span>` : e.au.length ? '' : '<span class="ph vo">read by your device’s voice</span>'}
    </div>`
  }
  const meaningHtml = (e) => {
    const pi = Math.min(posSel.get(e) || 0, e.m.length - 1)
    const g = e.m[pi]
    const all = expanded.has(g)
    const ds = all ? g.d : g.d.slice(0, 3)
    const tabs = e.m.length > 1 ? `<div class="pos" role="tablist">${e.m.map((m, i) => `<button class="pr${i === pi ? ' on' : ''}" data-pos="${i}" role="tab" aria-selected="${i === pi}">${esc(m.p)}</button>`).join('')}</div>` : `<div class="pos"><button class="on" tabindex="-1">${esc(g.p)}</button></div>`
    const defs = `<ol class="defs">${ds.map((d, i) => `<li style="animation-delay:${i * 50}ms">${esc(d.t)}${d.ex ? `<span class="ex">“${markEx(d.ex, e.w)}”</span>` : ''}</li>`).join('')}</ol>`
    const more = g.d.length > 3 ? `<button class="more pr" data-act="more">${all ? 'Show fewer' : `Show all ${g.d.length} meanings`}</button>` : ''
    return tabs + defs + more
  }
  const credit = (e) => `${e.via === 'wikt' ? `Definitions${e.au.length ? ' and recordings' : ''}: Wiktionary · CC BY-SA` : 'Definitions and recordings: Wiktionary via the Free Dictionary API · CC BY-SA'}${e.src ? ` · <a href="${esc(e.src)}" target="_blank" rel="noopener">source</a>` : ''}`
  const relatedHtml = (e, inSheet) => {
    const syn = [], ant = []
    for (const g of e.m) { for (const s of g.syn) if (!syn.includes(s)) syn.push(s); for (const s of g.ant) if (!ant.includes(s)) ant.push(s) }
    let h = ''
    if (syn.length || ant.length) {
      h += `<section class="card"><div class="sh">Related words</div><div class="chips">${syn.slice(0, 10).map((s) => `<button class="chip pr" data-look="${esc(s)}">${esc(s)}</button>`).join('')}${ant.slice(0, 5).map((s) => `<button class="chip ant pr" data-look="${esc(s)}">≠ ${esc(s)}</button>`).join('')}</div></section>`
    }
    if (e.o) h += `<section class="card"><div class="sh">Origin</div><p class="orig">${esc(e.o)}</p></section>`
    if (!inSheet) return h
    return h + `<p class="credit">${credit(e)}</p>`
  }

  const heartBtn = (w) => `<button class="fav pr${favs.has(norm(w)) ? ' on' : ''}" data-act="fav" aria-pressed="${favs.has(norm(w))}" aria-label="Favourite">${svg(I.heart, 22)}</button>`

  const fitWord = (el, max, min) => {
    if (!el) return
    el.style.fontSize = max + 'px'
    const avail = el.clientWidth
    const need = el.scrollWidth
    if (avail > 0 && need > avail) el.style.fontSize = Math.max(min, Math.floor(max * avail / need)) + 'px'
  }

  const renderHero = () => {
    const h = hero
    const d = dayAt(off)
    const tag = off === 0 ? 'Today' : `${Math.abs(off)} day${off === -1 ? '' : 's'} ago`
    let body = ''
    if (h.loading && !h.e) {
      body = `<div class="say"><div class="sk" style="width:128px;height:44px;border-radius:22px"></div><div class="sk" style="width:110px;height:16px"></div></div>
        <div class="sk" style="width:90px;height:34px;border-radius:17px;margin-top:16px"></div>
        <div class="sk" style="width:100%;height:16px;margin-top:18px"></div><div class="sk" style="width:86%;height:16px;margin-top:9px"></div>
        <div class="sk" style="width:94%;height:16px;margin-top:18px"></div><div class="sk" style="width:62%;height:16px;margin-top:9px"></div>`
    } else if (h.e) {
      body = sayRow(h.e) + meaningHtml(h.e) + (h.stale ? `<div class="ban">${svg(I.cloud, 16)}<span>Saved copy — the dictionary is offline.</span><button class="link" data-act="retry">Retry</button></div>` : '')
    } else {
      body = `<div class="err"><p><b>Definition unavailable</b>${esc(h.err || 'The dictionary did not answer.')} You can still hear the word.</p><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn pr" data-act="retry">${svg(I.retry, 18)}Retry</button><button class="btn ghost pr" data-act="speak">Hear it</button></div></div>`
    }
    scrollEl.innerHTML = `
<article class="card hero" data-hero>
  <div class="hk"><span class="tag">${esc(tag)}</span>${esc(MD.format(d))}</div>
  <div class="wrow"><h2 class="word" data-el="word"><span class="hl">${esc(h.w)}<svg viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true"><path fill="currentColor" d="M2 7 C 20 3, 40 6, 60 4 S 92 3, 99 5 L 98 16 C 80 19, 60 15, 40 17 S 10 19, 1 17 Z"/></svg></span></h2>${heartBtn(h.w)}</div>
  ${body}
</article>
${h.e ? relatedHtml(h.e, false) : ''}
<button class="card tease pr" data-act="quiz"><span class="tic">${svg(I.cards, 24)}</span><span><b>Practice</b><span>${favs.size >= 1 ? `Quiz yourself on ${favs.size} favourite${favs.size > 1 ? 's' : ''} and recent words` : 'Match definitions to words — 5 quick rounds'}</span></span><span class="go">${svg(I.right, 22)}</span></button>
<p class="credit">A new word every day from a list of ${WORDS.length}.<br>${h.e ? credit(h.e) : 'Definitions: Wiktionary · CC BY-SA'}</p>`
    const wEl = $('word')
    fitWord(wEl, 58, 30)
    const hl = wEl.querySelector('.hl')
    if (reduced) hl.classList.add('in')
    else requestAnimationFrame(() => requestAnimationFrame(() => hl.classList.add('in')))
  }

  const loadHero = async (force) => {
    const w = wordFor(off)
    const seq = ++reqSeq
    const cached = cache.get(norm(w))
    hero = { w, e: cached || null, err: '', loading: true, stale: false }
    if (!force && cached) { hero.loading = false; renderHero(); if (off === 0) markSeen(); return }
    renderHero()
    try {
      const e = await lookup(w)
      if (!alive || seq !== reqSeq) return
      hero = { w, e, err: '', loading: false, stale: false }
      if (off === 0) markSeen()
    } catch (err) {
      if (!alive || seq !== reqSeq) return
      hero = { w, e: cached || null, err: err.message, loading: false, stale: !!cached }
      if (cached && off === 0) markSeen()
    }
    renderHero()
  }

  const goDay = (i) => {
    if (i > 0 || i < -BACK_DAYS) return
    off = i
    posSel.delete(hero.e)
    stopAudio()
    renderTop()
    renderStrip()
    scrollEl.scrollTop = 0
    loadHero()
  }

  // ── Favourites ────────────────────────────────────────────────────────────
  const toggleFav = async (e, w, btn) => {
    const k = norm(w)
    if (favs.has(k)) {
      const old = favs.get(k)
      favs.delete(k)
      syncFavUi(k)
      if (!(await sdel('fav:' + k))) { favs.set(k, old); syncFavUi(k) }
      return
    }
    let entry = e || cache.get(k)
    if (!entry) { toast('Load the definition first'); return }
    const rec = { w: entry.w, e: entry, at: Date.now() }
    favs.set(k, rec)
    syncFavUi(k, true)
    if (btn) { btn.classList.remove('bump'); void btn.offsetWidth; btn.classList.add('bump'); burst(btn) }
    if (!(await sput('fav:' + k, rec))) { favs.delete(k); syncFavUi(k) }
  }
  const syncFavUi = (k, pop) => {
    app.querySelectorAll('[data-act=fav]').forEach((b) => {
      const w = b.closest('[data-word]')?.getAttribute('data-word') || hero.w
      if (norm(w) !== k) return
      b.classList.toggle('on', favs.has(k)); b.setAttribute('aria-pressed', favs.has(k))
    })
    renderTop(pop ? 'fav' : false)
    const t = app.querySelector('[data-act=quiz] span span')
    if (t) t.textContent = favs.size >= 1 ? `Quiz yourself on ${favs.size} favourite${favs.size > 1 ? 's' : ''} and recent words` : 'Match definitions to words — 5 quick rounds'
    if (sheet && sheet.kind === 'favs') renderFavs()
  }

  // ── Sheets ────────────────────────────────────────────────────────────────
  let sheet = null // { kind, layer, el, body, stack }
  const openSheet = (kind, title) => {
    closeSheet(true)
    const layer = document.createElement('div')
    layer.className = 'layer'
    layer.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="shd"><div class="grab"></div><div class="shrow"><button class="ib pr" data-sback hidden aria-label="Back">${svg(I.left, 22)}</button><h2>${esc(title)}</h2><button class="ib pr" data-sclose aria-label="Close">${svg(I.x, 22)}</button></div></div>
      <div class="sbody"></div></div>`
    app.appendChild(layer)
    const el = layer.querySelector('.sheet')
    sheet = { kind, layer, el, body: layer.querySelector('.sbody'), stack: [] }
    requestAnimationFrame(() => layer.classList.add('in'))
    if (reduced) layer.classList.add('in')
    layer.addEventListener('click', (ev) => { if (ev.target === layer) closeSheet() })
    // swipe down to dismiss (on the header)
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
    stopAudio()
    if (instant || reduced) { s.layer.remove(); return }
    s.layer.classList.remove('in')
    later(() => s.layer.remove(), 320)
  }
  const setSheetTitle = (t) => { if (sheet) sheet.layer.querySelector('.shrow h2').textContent = t }

  // Look-up sheet: search field + a word view, with a back stack for followed synonyms.
  let lookSeq = 0
  const openLookup = (word) => {
    const s = openSheet('look', 'Look up')
    s.body.innerHTML = `<form class="sform" data-el="sform"><label>${svg(I.search, 18)}<input type="search" enterkeyhint="search" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Any English word" aria-label="Word to look up"></label><button class="btn pr" type="submit">Go</button></form><div data-el="lres"></div>`
    const input = s.body.querySelector('input')
    s.body.querySelector('form').addEventListener('submit', (ev) => { ev.preventDefault(); const v = input.value.trim(); if (v) { input.blur(); showWord(v, true) } })
    if (word) { input.value = word; showWord(word, false) } else { renderLookEmpty(); later(() => { try { input.focus({ preventScroll: true }) } catch {} }, 350) }
  }
  const renderLookEmpty = () => {
    const r = sheet?.body.querySelector('[data-el=lres]')
    if (!r) return
    const sug = recent.length ? recent : ['luminous', 'quixotic', 'zephyr', 'gossamer', 'apricity']
    r.innerHTML = `<div class="empty"><div class="big">Curious about a word?</div><p>Type any English word, or tap one below.</p><div class="sh" style="text-align:center">${recent.length ? 'Recent' : 'Try one'}</div><div class="chips">${sug.map((w) => `<button class="chip sm pr" data-look="${esc(w)}">${esc(w)}</button>`).join('')}</div></div>`
  }
  const showWord = async (word, fromInput) => {
    if (!sheet || sheet.kind !== 'look') return
    const k = norm(word)
    if (!k) return
    const input = sheet.body.querySelector('input')
    if (input) input.value = word
    if (!fromInput && sheet.cur && sheet.cur !== k) sheet.stack.push(sheet.cur)
    if (fromInput) sheet.stack = []
    sheet.cur = k
    sheet.layer.querySelector('[data-sback]').hidden = !sheet.stack.length
    const r = sheet.body.querySelector('[data-el=lres]')
    const seq = ++lookSeq
    const cached = cache.get(k) || favs.get(k)?.e
    const paint = (e, err, loading) => {
      if (!sheet || seq !== lookSeq) return
      if (loading) {
        r.innerHTML = `<article class="card" data-word="${esc(word)}"><div class="sk" style="width:60%;height:40px"></div><div class="sk" style="width:128px;height:44px;border-radius:22px;margin-top:16px"></div><div class="sk" style="width:100%;height:16px;margin-top:20px"></div><div class="sk" style="width:80%;height:16px;margin-top:9px"></div></article>`
        return
      }
      if (!e) {
        const missing = err?.kind === 'missing'
        r.innerHTML = `<div class="empty"><div class="big">${missing ? 'Not in the dictionary' : 'Dictionary unavailable'}</div><p>${esc(err?.message || '')}${missing ? ' Check the spelling, or try the base form (run, not running).' : ''}</p>${missing ? '' : `<button class="btn pr" data-retry-look="${esc(word)}">${svg(I.retry, 18)}Retry</button>`}</div>`
        return
      }
      r.innerHTML = `<article class="card" data-word="${esc(e.w)}"><div class="wrow" style="margin-top:0"><h2 class="word sword"><span class="hl in">${esc(e.w)}<svg viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true"><path fill="currentColor" d="M2 7 C 20 3, 40 6, 60 4 S 92 3, 99 5 L 98 16 C 80 19, 60 15, 40 17 S 10 19, 1 17 Z"/></svg></span></h2>${heartBtn(e.w)}</div>${sayRow(e)}<div data-mean>${meaningHtml(e)}</div></article>${relatedHtml(e, true)}`
      sheet.entry = e
      fitWord(r.querySelector('.word'), 40, 24)
    }
    if (cached) paint(cached)
    else paint(null, null, true)
    sheet.body.scrollTop = 0
    try {
      const e = cached || (await lookup(word))
      if (seq !== lookSeq) return
      if (!cached) paint(e)
      recent = [norm(e.w), ...recent.filter((w) => w !== norm(e.w))].slice(0, 8)
      try { ctx.setState?.({ recent }) } catch {}
    } catch (err) {
      paint(null, err)
    }
  }

  // Favourites sheet.
  const openFavs = () => { openSheet('favs', 'Favourites'); renderFavs() }
  const renderFavs = () => {
    if (!sheet || sheet.kind !== 'favs') return
    const list = [...favs.values()].sort((a, b) => b.at - a.at)
    const hasSample = list.some((f) => f.sample)
    setSheetTitle(list.length ? `Favourites · ${list.length}` : 'Favourites')
    if (!list.length) {
      sheet.body.innerHTML = `<div class="empty"><div style="color:#e5476b">${svg(I.heart, 40, 1.8)}</div><div class="big">Keep the words you love</div><p>Tap the heart on any word to save it here, then practise them in a quick quiz.</p><button class="btn pr" data-act="samples">${svg(I.spark, 18)}Try three examples</button></div>`
      return
    }
    const ns = list.filter((f) => f.sample).length
    sheet.body.innerHTML = `<div class="fhead"><span>${hasSample ? `${ns} sample${ns > 1 ? 's' : ''} · <button class="link pr" data-act="clearsamples">Remove</button>` : 'Newest first'}</span><button class="btn ghost pr" data-act="quiz" style="height:40px">${svg(I.cards, 18)}Practice</button></div>
      <ul class="fl">${list.map((f, i) => {
        const g = f.e?.m?.[0]
        return `<li class="fi" data-word="${esc(f.w)}" style="animation-delay:${Math.min(i, 8) * 40}ms"><button class="fx" data-open="${esc(f.w)}"><span class="fw"><b>${esc(f.w)}</b>${g ? `<i>${esc(g.p)}</i>` : ''}${f.sample ? '<em>Sample</em>' : ''}</span><span class="fd">${esc(g?.d?.[0]?.t || '')}</span></button><button class="ib p pr" data-fplay="${esc(f.w)}" aria-label="Hear ${esc(f.w)}"><span class="play" style="background:none;padding:0;height:auto;color:inherit"><span class="disc" style="background:var(--soft)"><span style="background:currentColor"></span><span style="background:currentColor"></span><span style="background:currentColor"></span><span style="background:currentColor"></span></span></span></button><button class="ib pr" data-unfav="${esc(f.w)}" aria-label="Remove ${esc(f.w)}">${svg(I.x, 20)}</button></li>`
      }).join('')}</ul>`
  }
  const addSamples = async (btn) => {
    btn.disabled = true
    btn.innerHTML = 'Adding…'
    let added = 0, failed = 0
    const t0 = Date.now()
    // look the three up together (the fallback path can take a second each)
    const got = await Promise.all(SAMPLES.map((w) => (cache.get(w) ? Promise.resolve(cache.get(w)) : lookup(w)).catch(() => null)))
    for (let i = 0; i < SAMPLES.length; i++) {
      const e = got[i], k = norm(SAMPLES[i])
      if (!e) { failed++; continue }
      const rec = { w: e.w, e, at: t0 - i, sample: true }
      favs.set(k, rec)
      if (await sput('fav:' + k, rec)) added++
      else { favs.delete(k); failed++ }
    }
    if (!alive) return
    if (!added) toast("Couldn't reach the dictionary — try again")
    else if (failed) toast(`Added ${added} of ${SAMPLES.length} — dictionary was slow`)
    syncFavUi('', true)
    renderFavs()
  }
  const clearSamples = async () => {
    for (const [k, f] of [...favs]) if (f.sample) { favs.delete(k); await sdel('fav:' + k) }
    syncFavUi('')
    renderFavs()
  }

  // Practice quiz.
  let quiz = null
  // The clue: the first sense that reads on its own (not "plural of …", not "this scent").
  const clueOf = (e) => {
    const formOf = /^(alternative|obsolete|archaic|plural|misspelling|eye dialect|nonstandard|present participle|simple past|third-person)\b.*\bof\b/i
    const w = norm(e.w)
    const self = w.slice(0, Math.max(3, w.length - 2))
    for (const g of e.m) for (const d of g.d.slice(0, 3)) if (d.t.length >= 14 && !formOf.test(d.t) && !/\b(this|these|such|the above)\b/i.test(d.t) && !d.t.toLowerCase().includes(self)) return { p: g.p, t: d.t }
    return { p: e.m[0].p, t: e.m[0].d[0].t }
  }
  const ROUNDS = 5
  const extra = new Map() // past-day words fetched for the quiz this session
  const openQuiz = async () => {
    const pool = new Map()
    for (const f of favs.values()) if (f.e?.m?.length) pool.set(norm(f.w), f.e)
    for (const [k, e] of cache) if (!pool.has(k) && e?.m?.length) pool.set(k, e)
    for (const [k, e] of extra) if (pool.size < ROUNDS && !pool.has(k)) pool.set(k, e)
    const s = openSheet('quiz', 'Practice')
    s.body.classList.add('qz')
    quiz = null
    if (pool.size < ROUNDS) {
      // Top the round up with the words of the past days (real definitions, looked up now).
      s.body.innerHTML = `<div class="qprog">${'<i></i>'.repeat(ROUNDS)}</div><div class="card qcard"><div class="sk" style="width:46%;height:12px"></div><div class="sk" style="width:100%;height:20px;margin-top:16px"></div><div class="sk" style="width:70%;height:20px;margin-top:10px"></div></div><div class="opts">${'<div class="sk" style="height:56px;border-radius:18px"></div>'.repeat(3)}</div>`
      const cands = []
      for (let i = -1; i >= -BACK_DAYS && cands.length < ROUNDS - pool.size + 2; i--) { const w = wordFor(i); if (!pool.has(w) && !cands.includes(w)) cands.push(w) }
      const got = await Promise.all(cands.map((w) => lookup(w, false).catch(() => null)))
      if (!alive || sheet !== s) return
      for (const e of got) if (e) { extra.set(norm(e.w), e); if (pool.size < ROUNDS && !pool.has(norm(e.w))) pool.set(norm(e.w), e) }
    }
    if (pool.size < 2) {
      s.body.innerHTML = `<div class="empty"><div class="big">Not enough words yet</div><p>The dictionary isn’t answering, and a quiz needs at least two words. Save a few favourites, or try again in a moment.</p><button class="btn pr" data-act="quiz">${svg(I.retry, 18)}Try again</button></div>`
      return
    }
    const items = [...pool.values()].sort(() => Math.random() - 0.5).slice(0, ROUNDS)
    const qs = items.map((e) => {
      const c = clueOf(e)
      const ans = norm(e.w)
      const shuf = (a) => a.filter((w) => w !== ans).sort(() => Math.random() - 0.5)
      const opts = [ans, ...new Set([...shuf([...pool.keys()]), ...shuf(WORDS)])].slice(0, 3)
      return { e, p: c.p, d: c.t, opts: opts.sort(() => Math.random() - 0.5), pick: null }
    })
    quiz = { qs, i: 0, score: 0 }
    renderQuiz()
  }
  const blankOut = (text, w) => {
    const s = esc(text)
    const stem = esc(w).slice(0, Math.max(3, w.length - 2)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    try { return s.replace(new RegExp(`\\b${stem}\\w*`, 'gi'), '<span class="blank"></span>') } catch { return s }
  }
  const renderQuiz = () => {
    if (!sheet || sheet.kind !== 'quiz' || !quiz) return
    const { qs, i } = quiz
    const prog = `<div class="qprog">${qs.map((q, j) => `<i class="${q.pick == null ? (j === i ? 'cur' : '') : q.pick === norm(q.e.w) ? 'ok' : 'no'}"></i>`).join('')}</div>`
    if (i >= qs.length) {
      const sc = quiz.score
      const nb = sc > best
      if (nb) { best = sc; try { ctx.setState?.({ best }) } catch {} }
      const msg = sc === qs.length ? 'Flawless. Your vocabulary is showing.' : sc >= qs.length - 1 ? 'So close to perfect.' : sc >= 2 ? 'Nice work — keep collecting words.' : 'Every expert started here. Go again?'
      sheet.body.innerHTML = prog + `<div class="qend"><div class="score">${sc}<small> / ${qs.length}</small></div><p>${esc(msg)}${nb && sc >= 2 ? ' New best!' : best ? ` Best: ${best}` : ''}</p><div class="row"><button class="btn pr" data-act="quiz">Play again</button><button class="btn ghost pr" data-sclose>Done</button></div></div>`
      if (sc === qs.length) burst(sheet.body.querySelector('.score'))
      return
    }
    const q = qs[i]
    const ans = norm(q.e.w)
    sheet.body.innerHTML = prog + `<div class="card qcard"><div class="qk">Which word means… · <i style="text-transform:none;letter-spacing:0;font-family:var(--serif)">${esc(q.p)}</i></div><p class="qd">${blankOut(q.d, q.e.w)}</p></div>
      <div class="opts">${q.opts.map((o) => {
        const cls = q.pick == null ? '' : o === ans ? ' ok' : o === q.pick ? ' no' : ' dim'
        return `<button class="opt pr${cls}" data-opt="${esc(o)}"${q.pick != null ? ' disabled' : ''}><span>${esc(o)}</span>${q.pick != null && o === ans ? svg(I.check, 22, 2.6) : ''}</button>`
      }).join('')}</div>
      ${q.pick != null ? `<div style="display:flex;justify-content:flex-end;margin-top:14px"><button class="btn pr" data-act="qnext">${i + 1 < qs.length ? 'Next' : 'See score'}${svg(I.right, 18)}</button></div>` : ''}`
  }
  const answer = (o) => {
    const q = quiz?.qs[quiz.i]
    if (!q || q.pick != null) return
    q.pick = o
    if (o === norm(q.e.w)) quiz.score++
    renderQuiz()
  }

  // ── Events ────────────────────────────────────────────────────────────────
  app.addEventListener('click', (ev) => {
    const t = ev.target.closest('button,a')
    if (!t || !app.contains(t)) return
    if (t.tagName === 'A') return
    const act = t.getAttribute('data-act')
    if (t.hasAttribute('data-day')) return goDay(+t.getAttribute('data-day'))
    if (t.hasAttribute('data-sclose')) return closeSheet()
    if (t.hasAttribute('data-sback')) {
      if (!sheet?.stack.length) return
      const w = sheet.stack.pop(); sheet.cur = null
      sheet.layer.querySelector('[data-sback]').hidden = !sheet.stack.length
      showWord(w, false)
      return
    }
    if (t.hasAttribute('data-look')) {
      const w = t.getAttribute('data-look')
      if (sheet && sheet.kind === 'look') showWord(w, false)
      else openLookup(w)
      return
    }
    if (t.hasAttribute('data-retry-look')) { const w = t.getAttribute('data-retry-look'); if (sheet) { sheet.cur = null; showWord(w, true) } return }
    if (t.hasAttribute('data-open')) { const w = t.getAttribute('data-open'); const f = favs.get(norm(w)); if (f?.e) remember(f.e); openLookup(w); return }
    if (t.hasAttribute('data-unfav')) { const w = t.getAttribute('data-unfav'); toggleFav(null, w); return }
    if (t.hasAttribute('data-fplay')) { const f = favs.get(norm(t.getAttribute('data-fplay'))); if (f?.e) play(f.e, t.querySelector('.play'), 0); return }
    if (t.hasAttribute('data-opt')) return answer(t.getAttribute('data-opt'))
    if (t.hasAttribute('data-accent')) {
      accentPick = +t.getAttribute('data-accent')
      const box = t.closest('.acc'); box.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === t))
      const scope = t.closest('[data-word],[data-hero]')
      const e = scope?.hasAttribute('data-hero') ? hero.e : sheet?.entry
      const pb = t.closest('.say').querySelector('.play')
      if (e) { if (playingBtn === pb) stopAudio(); play(e, pb, accentPick) }
      return
    }
    if (t.hasAttribute('data-pos')) {
      const scope = t.closest('[data-word],[data-hero]')
      const e = scope?.hasAttribute('data-hero') ? hero.e : sheet?.entry
      if (!e) return
      posSel.set(e, +t.getAttribute('data-pos'))
      if (scope.hasAttribute('data-hero')) { const y = scrollEl.scrollTop; renderHero(); scrollEl.scrollTop = y }
      else { const m = scope.querySelector('[data-mean]'); if (m) m.innerHTML = meaningHtml(e) }
      return
    }
    switch (act) {
      case 'search': return openLookup()
      case 'favs': return openFavs()
      case 'quiz': return openQuiz()
      case 'qnext': if (quiz) { quiz.i++; renderQuiz(); if (sheet) sheet.body.scrollTop = 0 } return
      case 'older': pageOff = Math.max(-BACK_DAYS + 6, pageOff - 7); return renderStrip()
      case 'newer': pageOff = Math.min(0, pageOff + 7); return renderStrip()
      case 'retry': return loadHero(true)
      case 'speak': return speak(hero.w, t)
      case 'samples': return addSamples(t)
      case 'clearsamples': return clearSamples()
      case 'play': {
        const scope = t.closest('[data-word],[data-hero]')
        const e = scope?.hasAttribute('data-hero') ? hero.e : sheet?.entry
        if (e) play(e, t, Math.min(accentPick, Math.max(0, e.au.length - 1)))
        return
      }
      case 'more': {
        const scope = t.closest('[data-word],[data-hero]')
        const e = scope?.hasAttribute('data-hero') ? hero.e : sheet?.entry
        if (!e) return
        const g = e.m[Math.min(posSel.get(e) || 0, e.m.length - 1)]
        if (expanded.has(g)) expanded.delete(g); else expanded.add(g)
        if (scope.hasAttribute('data-hero')) { const y = scrollEl.scrollTop; renderHero(); scrollEl.scrollTop = y }
        else { const m = scope.querySelector('[data-mean]'); if (m) m.innerHTML = meaningHtml(e) }
        return
      }
      case 'fav': {
        const scope = t.closest('[data-word],[data-hero]')
        if (scope?.hasAttribute('data-hero')) return toggleFav(hero.e, hero.w, t)
        return toggleFav(sheet?.entry, scope?.getAttribute('data-word') || '', t)
      }
    }
  })

  // Sideways swipe on the hero steps through days.
  let sx = null, sy = 0
  scrollEl.addEventListener('touchstart', (ev) => { if (ev.touches.length !== 1 || !ev.target.closest('[data-hero]')) { sx = null; return } sx = ev.touches[0].clientX; sy = ev.touches[0].clientY }, { passive: true })
  scrollEl.addEventListener('touchend', (ev) => {
    if (sx == null) return
    const t = ev.changedTouches[0]
    const dx = t.clientX - sx, dy = t.clientY - sy
    sx = null
    if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.6) {
      const n = off + (dx > 0 ? -1 : 1)
      if (n <= 0 && n >= -BACK_DAYS) { if (n < pageOff - 6 || n > pageOff) pageOff = Math.max(-BACK_DAYS + 6, Math.min(0, n + 3)); goDay(n) }
    }
  }, { passive: true })

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  ctx.onPause?.(() => { stopAudio() })
  ctx.onResume?.(() => {
    // the date may have rolled over while the app was in the background
    if (off === 0 && hero.w !== wordFor(0)) { renderTop(); renderStrip(); loadHero() }
  })
  ctx.onCleanup?.(() => {
    alive = false
    timers.forEach(clearTimeout); timers.clear()
    clearTimeout(toastT)
    stopAudio()
    try { if (player) { player.removeAttribute('src'); player.load() } } catch {}
    try { offTheme?.() } catch {}
  })

  // ── Boot ──────────────────────────────────────────────────────────────────
  renderTop()
  renderStrip()
  renderHero() // skeleton before any await
  const storeP = (async () => {
    try {
      const rows = await ctx.store.list()
      for (const r of rows || []) {
        const k = String(r.key || '')
        if (k.startsWith('fav:') && r.value && r.value.w) favs.set(k.slice(4), r.value)
        else if (k.startsWith('seen:') && r.value) seen.set(k.slice(5), r.value)
      }
    } catch { /* favourites unavailable offline; the word still loads */ }
    if (!alive) return
    renderTop()
    renderStrip()
    syncFavUi(norm(hero.w))
  })()
  await Promise.all([storeP, loadHero()])
}
