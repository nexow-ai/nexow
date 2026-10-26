// nexow:mobile-ready
// Stack — a one-tap 3D stacking arcade game (three.js). A slab slides over the tower; tap to
// drop it. The overhang is sliced off and falls, a perfect drop keeps the full size and, after
// three in a row, grows the slab back a little.
//
// STORAGE
//   ctx.store  best  -> { score, at }                         one write per new best
//              stats -> { played, total, perfects }           one write per finished game
//   ctx.state  muted (sound toggle). `autoplay` (number) is a harness-only test hook: the game
//              plays itself with good timing and misses on purpose at that score.
// World leaderboard: every finished game goes to ctx.scores (the board keeps each player's best,
// all time and this week); the game-over card draws it with ctx.scores.render.
// One rAF loop: it runs while playing, on the title screen (idle rotation, ~30 fps) and while
// something still moves (debris, camera, ripples, confetti); parked when ctx.paused.

export async function render(ctx) {
  const mount = ctx.mount
  mount.classList.add('st')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })

  // ───────────────────────── DOM shell (painted before any await) ─────────────────────────
  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Rounded", "SF Pro Display", Inter, system-ui, sans-serif'
  const style = document.createElement('style')
  style.textContent = `
#root.st{overflow:hidden!important;padding-bottom:0!important}
#root #st-root{position:relative;height:100%;min-height:0;width:100%;overflow:hidden!important;font-family:${FONT};color:#fff;font-variant-numeric:tabular-nums;-webkit-tap-highlight-color:transparent;-webkit-font-smoothing:antialiased;-webkit-user-select:none;user-select:none;touch-action:none;background:var(--bg)}
#root #st-root *{max-width:none!important;box-sizing:border-box}
#root #st-root canvas{max-height:none!important;max-width:none!important}
#st-root button{min-height:0;min-width:0;font:inherit;font-size:inherit;overflow-wrap:normal;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;touch-action:manipulation}
#st-root h1,#st-root h2,#st-root p{margin:0;overflow-wrap:normal}
#st-root .gl{position:absolute;inset:0;width:100%;height:100%;display:block}
#st-root .fx{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:6}
#st-root .hud{position:absolute;left:0;right:0;top:0;z-index:3;display:flex;flex-direction:column;align-items:center;padding-top:max(34px,env(safe-area-inset-top));pointer-events:none;transition:opacity .3s,transform .3s}
#st-root .hud.hide{opacity:0;transform:translateY(-12px)}
#st-root .score{font-size:76px;font-weight:800;letter-spacing:-.04em;line-height:1;text-shadow:0 2px 18px rgba(0,0,0,.18)}
#st-root .score.bump{animation:st-bump .28s cubic-bezier(.3,1.6,.5,1)}
#st-root .chain{margin-top:8px;height:28px;padding:0 12px;border-radius:14px;display:flex;align-items:center;font-size:14px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;background:rgba(255,255,255,.22);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);opacity:0;transform:scale(.8);transition:opacity .2s,transform .25s cubic-bezier(.3,1.6,.5,1)}
#st-root .chain.show{opacity:1;transform:scale(1)}
#st-root .mute{position:absolute;top:max(14px,env(safe-area-inset-top));right:14px;z-index:7;width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:rgba(255,255,255,.18);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);transition:transform .15s}
#st-root .mute:active{transform:scale(.9)}
#st-root .mute svg{width:22px;height:22px}
#st-root .title{position:absolute;inset:0;z-index:4;display:flex;flex-direction:column;align-items:center;justify-content:space-between;padding:max(70px,calc(env(safe-area-inset-top) + 56px)) 24px max(54px,calc(env(safe-area-inset-bottom) + 40px));pointer-events:none;transition:opacity .35s}
#st-root .title.hide{opacity:0}
#st-root .title>div{text-align:center}
#st-root .word{font-size:64px;font-weight:900;letter-spacing:.16em;text-indent:.16em;line-height:1;text-shadow:0 4px 24px rgba(0,0,0,.18)}
#st-root .sub{margin-top:10px;font-size:15px;font-weight:700;letter-spacing:.04em;opacity:.9;text-align:center}
#st-root .tap{font-size:18px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;animation:st-breathe 1.8s ease-in-out infinite}
#st-root .pause{position:absolute;inset:0;z-index:5;display:none;place-items:center;background:rgba(0,0,0,.28);font-size:20px;font-weight:800;text-align:center;line-height:1.4}
#st-root .pause.show{display:grid}
#st-root .card{position:absolute;left:12px;right:12px;bottom:max(12px,env(safe-area-inset-bottom));z-index:5;padding:20px 18px 16px;border-radius:28px;background:var(--card);color:var(--tx);box-shadow:0 20px 50px rgba(0,0,0,.25);transform:translateY(calc(100% + 30px));transition:transform .45s cubic-bezier(.2,.85,.25,1);touch-action:manipulation}
#st-root .card.show{transform:translateY(0)}
#st-root .card .row{display:flex;align-items:stretch;gap:10px}
#st-root .card .big{flex:1;padding:12px 14px;border-radius:20px;background:var(--sf2)}
#st-root .card .big span{display:block;font-size:12.5px;font-weight:700;color:var(--mu);text-transform:uppercase;letter-spacing:.06em}
#st-root .card .big b{display:block;font-size:40px;font-weight:800;letter-spacing:-.03em;line-height:1.1}
#st-root .badge{display:inline-flex;align-items:center;height:26px;padding:0 10px;border-radius:13px;background:linear-gradient(90deg,#f59e0b,#ec4899);color:#fff;font-size:13px;font-weight:800;letter-spacing:.04em;margin-bottom:10px;animation:st-bump .5s cubic-bezier(.3,1.6,.5,1)}
#st-root .meta{margin:12px 2px 14px;font-size:14px;color:var(--mu);font-weight:600}
#st-root .play{width:100%;min-height:56px;border-radius:18px;background:var(--ac);color:#fff;font-size:18px;font-weight:800;letter-spacing:.02em;transition:transform .15s;box-shadow:0 8px 20px color-mix(in srgb,var(--ac) 40%,transparent)}
#st-root .play:active{transform:scale(.97)}
#st-root .lb{margin-top:14px;max-height:min(300px,34vh);overflow:auto;overscroll-behavior:contain;touch-action:pan-y}
#st-root .load{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:22px;z-index:8}
#st-root .load .bar{width:120px;height:6px;border-radius:3px;background:rgba(255,255,255,.25);overflow:hidden}
#st-root .load .bar i{display:block;width:40%;height:100%;border-radius:3px;background:#fff;animation:st-slide 1.1s ease-in-out infinite}
#st-root .load p{font-size:15px;font-weight:600;opacity:.9;text-align:center;max-width:280px;line-height:1.4}
#st-root .load .play{width:auto;padding:0 28px;background:#fff;color:#111;box-shadow:none}
#st-root.paused *{animation-play-state:paused!important}
@keyframes st-bump{0%{transform:scale(1)}40%{transform:scale(1.14)}100%{transform:scale(1)}}
@keyframes st-breathe{0%,100%{opacity:.55}50%{opacity:1}}
@keyframes st-slide{0%{transform:translateX(-110%)}100%{transform:translateX(260%)}}
@media (prefers-reduced-motion: reduce){#st-root *{animation:none!important;transition:none!important}}
`
  const app = document.createElement('div')
  app.id = 'st-root'
  mount.replaceChildren(style, app)
  const SPEAKER = '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/>'
  const WAVES = '<path d="M15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>'
  const MUTED = '<path d="M16 9.5l5 5M21 9.5l-5 5"/>'
  const svg = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`
  app.innerHTML = `
<canvas class="gl" aria-label="Stack game"></canvas>
<canvas class="fx"></canvas>
<div class="hud hide"><div class="score" aria-live="polite">0</div><div class="chain"></div></div>
<div class="title hide"><div><div class="word">STACK</div><p class="sub"></p></div><div class="tap">Tap to play</div></div>
<div class="pause" role="button" aria-label="Resume">Paused<br><small style="font-size:15px;opacity:.85">Tap to resume</small></div>
<div class="card" role="dialog" aria-label="Game over"></div>
<button class="mute" aria-label="Sound"></button>
<div class="load"><div class="word">STACK</div><div class="bar"><i></i></div></div>`
  const $ = (s) => app.querySelector(s)
  const glCanvas = $('.gl'), fxCanvas = $('.fx'), hud = $('.hud'), scoreEl = $('.score'), chainEl = $('.chain')
  const titleEl = $('.title'), subEl = $('.sub'), pauseEl = $('.pause'), card = $('.card'), muteBtn = $('.mute'), loadEl = $('.load')

  // ───────────────────────── theme ─────────────────────────
  let baseHue = Math.floor(Math.random() * 360)
  const hueAt = (i) => (baseHue + i * 5) % 360
  function applyTheme() {
    const dark = !!ctx.theme?.dark
    const v = {
      '--card': dark ? '#17191c' : '#ffffff', '--tx': dark ? '#f2f2f2' : '#111418', '--mu': dark ? '#9aa0a6' : '#6b7280',
      '--sf2': dark ? '#22262a' : '#f2f4f6', '--ac': `hsl(${hueAt(level())} 70% ${dark ? 52 : 46}%)`
    }
    for (const k in v) app.style.setProperty(k, v[k])
    paintBackground()
  }
  function paintBackground() {
    const dark = !!ctx.theme?.dark
    const h = hueAt(level() + 6)
    const top = `hsl(${(h + 25) % 360} ${dark ? 38 : 62}% ${dark ? 22 : 78}%)`
    const bot = `hsl(${h} ${dark ? 42 : 58}% ${dark ? 9 : 52}%)`
    app.style.setProperty('--bg', `linear-gradient(180deg, ${top} 0%, ${bot} 100%)`)
    app.style.background = `linear-gradient(180deg, ${top} 0%, ${bot} 100%)`
    mount.style.background = bot
  }

  // ───────────────────────── persistent data ─────────────────────────
  let best = { score: 0, at: 0 }
  let stats = { played: 0, total: 0, perfects: 0 }
  let muted = !!ctx.state?.muted
  const autoplay = Number(ctx.state?.autoplay) || 0
  const renderMute = () => { muteBtn.innerHTML = svg(SPEAKER + (muted ? MUTED : WAVES)); muteBtn.setAttribute('aria-pressed', String(muted)); muteBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on') }
  renderMute()

  // ───────────────────────── audio (synthesised, unlocked on first tap) ─────────────────────────
  let actx = null
  function ensureAudio() {
    if (actx || muted) return
    try { const AC = window.AudioContext || window.webkitAudioContext; if (AC) actx = new AC() } catch { actx = null }
  }
  function tone(freq, dur, type = 'triangle', vol = 0.18, slideTo = 0) {
    if (muted || !actx) return
    try {
      if (actx.state === 'suspended') actx.resume()
      const t = actx.currentTime
      const o = actx.createOscillator(), g = actx.createGain()
      o.type = type
      o.frequency.setValueAtTime(freq, t)
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur)
      g.gain.setValueAtTime(0.0001, t)
      g.gain.exponentialRampToValueAtTime(vol, t + 0.008)
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
      o.connect(g); g.connect(actx.destination)
      o.start(t); o.stop(t + dur + 0.02)
    } catch {}
  }
  const sndDrop = () => tone(330 + Math.random() * 30, 0.09, 'triangle', 0.14)
  const sndPerfect = (n) => { const f = 523.25 * Math.pow(2, Math.min(n - 1, 14) / 12); tone(f, 0.22, 'sine', 0.2); tone(f * 2, 0.12, 'triangle', 0.05) }
  const sndMiss = () => tone(150, 0.35, 'sine', 0.25, 45)
  cleanups.push(() => { try { actx?.close() } catch {} })
  muteBtn.addEventListener('pointerdown', (e) => e.stopPropagation())
  muteBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    muted = !muted
    ctx.setState({ muted })
    if (!muted) ensureAudio()
    renderMute()
  })

  // ───────────────────────── load three.js + saved data ─────────────────────────
  let THREE
  async function boot() {
    loadEl.innerHTML = '<div class="word">STACK</div><div class="bar"><i></i></div>'
    loadEl.style.display = ''
    try {
      const [three, b, s] = await Promise.all([
        import('https://esm.sh/three@0.160.0'),
        Promise.resolve().then(() => ctx.store.get('best')).catch(() => null),
        Promise.resolve().then(() => ctx.store.get('stats')).catch(() => null)
      ])
      THREE = three
      if (b && Number.isFinite(b.score)) best = { score: b.score, at: Number(b.at) || 0 }
      if (s && typeof s === 'object') stats = { played: Number(s.played) || 0, total: Number(s.total) || 0, perfects: Number(s.perfects) || 0 }
      setup()
      loadEl.style.display = 'none'
    } catch (err) {
      loadEl.innerHTML = `<div class="word">STACK</div><p>Couldn't load the 3D engine. Check your connection and try again.</p><button class="play" data-retry>Retry</button>`
      loadEl.querySelector('[data-retry]').addEventListener('click', boot, { once: true })
    }
  }

  // ───────────────────────── game constants & state ─────────────────────────
  const START = 3          // slab footprint (world units)
  const RANGE = 4.6        // slab travel from the center
  const TOL = 0.12         // perfect tolerance
  const GROW = 0.25        // regrowth after a 3+ perfect chain
  const VIEW_H = 21        // orthographic frustum height at zoom 1
  const MAX_BLOCKS = 140   // meshes kept in the scene (the lowest are dropped)
  const MAX_DEBRIS = 12
  let renderer, scene, camera, world, boxGeo, ringGeo, ringTex
  let stack = []           // { x, z, w, d, y, mesh }
  let cur = null           // moving slab { axis, p, dir, x, z, w, d, y, mesh }
  let debris = []          // { mesh, vx, vy, vz, rx, rz }
  let ripples = []         // { mesh, t, w, d }
  let squash = null        // { mesh, t }
  let phase = 'loading'    // loading | title | playing | over
  let chain = 0, runPerfects = 0, speed = 3.2
  let camY = 0, camTarget = 0, zoom = 1, zoomTarget = 1
  let scoreShown = 0
  let overAt = 0, lastFrame = 0, raf = 0, skip = false
  let autoTarget = 0
  const level = () => Math.max(0, stack.length - 1)

  function colorAt(i, l = 0.6) { return new THREE.Color().setHSL(hueAt(i) / 360, 0.62, l, THREE.SRGBColorSpace) }
  function makeBlock(i, w, d) {
    const m = new THREE.Mesh(boxGeo, new THREE.MeshLambertMaterial({ color: colorAt(i) }))
    m.scale.set(w, 1, d)
    world.add(m)
    return m
  }
  function disposeMesh(m) { if (!m) return; world.remove(m); m.material?.dispose?.() }

  function setup() {
    renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, alpha: true, powerPreference: 'high-performance' })
    renderer.setClearColor(0x000000, 0)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    scene = new THREE.Scene()
    world = new THREE.Group()
    scene.add(world)
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8a9a, 1.9))
    const sun = new THREE.DirectionalLight(0xffffff, 1.9)
    sun.position.set(-4, 10, 7)
    scene.add(sun)
    scene.add(sun.target)
    camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 400)
    boxGeo = new THREE.BoxGeometry(1, 1, 1)
    ringGeo = new THREE.PlaneGeometry(1, 1)
    ringTex = (() => {
      const c = document.createElement('canvas'); c.width = c.height = 256
      const g = c.getContext('2d')
      g.strokeStyle = '#fff'; g.lineWidth = 14
      g.beginPath(); g.roundRect ? g.roundRect(14, 14, 228, 228, 26) : g.rect(14, 14, 228, 228); g.stroke()
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace
      return t
    })()
    resize()
    const ro = new ResizeObserver(() => { resize(); if (!raf) draw() })
    ro.observe(app)
    cleanups.push(() => ro.disconnect())
    cleanups.push(() => {
      cancelAnimationFrame(raf); raf = 0
      resetWorld()
      boxGeo?.dispose(); ringGeo?.dispose(); ringTex?.dispose()
      renderer?.dispose()
    })
    buildDemoTower()
    showTitle()
  }
  function resize() {
    const w = app.clientWidth || 1, h = app.clientHeight || 1
    renderer.setSize(w, h, false)
    const aspect = w / h
    camera.left = -VIEW_H * aspect / 2; camera.right = VIEW_H * aspect / 2
    camera.top = VIEW_H / 2; camera.bottom = -VIEW_H / 2
    camera.updateProjectionMatrix()
    fxCanvas.width = Math.round(w * Math.min(2, window.devicePixelRatio || 1))
    fxCanvas.height = Math.round(h * Math.min(2, window.devicePixelRatio || 1))
  }
  function placeCamera() {
    camera.position.set(14, camY + 12.5, 14)
    camera.lookAt(0, camY, 0)
    if (camera.zoom !== zoom) { camera.zoom = zoom; camera.updateProjectionMatrix() }
  }
  function draw() { if (!renderer) return; placeCamera(); renderer.render(scene, camera) }

  function resetWorld() {
    for (const b of stack) disposeMesh(b.mesh)
    for (const d of debris) disposeMesh(d.mesh)
    for (const r of ripples) disposeMesh(r.mesh)
    if (cur) disposeMesh(cur.mesh)
    stack = []; debris = []; ripples = []; cur = null; squash = null
    if (world) world.rotation.y = 0
  }
  function addBase() {
    const base = new THREE.Mesh(boxGeo, new THREE.MeshLambertMaterial({ color: colorAt(0, 0.5) }))
    base.scale.set(START, 12, START)
    base.position.set(0, 0.5 - 6, 0)
    world.add(base)
    stack.push({ x: 0, z: 0, w: START, d: START, y: 0, mesh: base })
  }
  function buildDemoTower() {
    resetWorld()
    baseHue = Math.floor(Math.random() * 360)
    addBase()
    let w = START, d = START, x = 0, z = 0
    for (let i = 1; i <= 9; i++) {
      if (i % 3 === 0) { if (i % 2) { w -= 0.35; x += 0.17 } else { d -= 0.35; z -= 0.17 } }
      const m = makeBlock(i, w, d)
      m.position.set(x, i, z)
      stack.push({ x, z, w, d, y: i, mesh: m })
    }
    camY = camTarget = 4.2
    zoom = zoomTarget = 0.95
    applyTheme()
  }

  // ───────────────────────── flow ─────────────────────────
  function showTitle() {
    phase = 'title'
    subEl.textContent = best.score ? `Best ${best.score} · ${stats.played} ${stats.played === 1 ? 'game' : 'games'}` : 'Tap to drop the block. Stack as high as you can.'
    titleEl.classList.remove('hide')
    hud.classList.add('hide')
    kick()
  }
  function startGame() {
    ensureAudio()
    resetWorld()
    baseHue = Math.floor(Math.random() * 360)
    addBase()
    chain = 0; runPerfects = 0; speed = 3.2; scoreShown = 0
    scoreEl.textContent = '0'; chainEl.classList.remove('show')
    camTarget = 1.2; zoomTarget = 1
    titleEl.classList.add('hide'); hud.classList.remove('hide'); card.classList.remove('show')
    applyTheme()
    phase = 'playing'
    spawn()
    kick()
  }
  function spawn() {
    const top = stack[stack.length - 1]
    const i = stack.length
    const axis = i % 2 ? 'x' : 'z'
    const m = makeBlock(i, top.w, top.d)
    cur = { axis, p: -RANGE, dir: 1, x: top.x, z: top.z, w: top.w, d: top.d, y: i, mesh: m }
    if (axis === 'x') cur.x = top.x - RANGE; else cur.z = top.z - RANGE
    m.position.set(cur.x, cur.y, cur.z)
    speed = Math.min(7, 3.2 + (i - 1) * 0.07)
    // autoplay: mostly perfect drops, a small offset every third block
    autoTarget = i % 3 === 0 ? 0.22 * (i % 2 ? 1 : -1) : 0
  }
  function drop() {
    if (phase !== 'playing' || !cur) return
    const top = stack[stack.length - 1]
    const ax = cur.axis
    const size = ax === 'x' ? top.w : top.d
    const delta = ax === 'x' ? cur.x - top.x : cur.z - top.z
    const overlap = size - Math.abs(delta)
    if (overlap <= 0) return gameOver()
    let w = cur.w, d = cur.d, x = cur.x, z = cur.z
    const i = cur.y
    if (Math.abs(delta) < TOL) {
      chain++; runPerfects++
      if (ax === 'x') x = top.x; else z = top.z
      if (chain >= 3) {
        // regrow toward the starting footprint, centered on the block below
        if (ax === 'x') w = Math.min(START, w + GROW); else d = Math.min(START, d + GROW)
      }
      sndPerfect(chain)
      try { navigator.vibrate?.(10) } catch {}
      ripple(x, i, z, w, d)
    } else {
      chain = 0
      const cut = Math.abs(delta)
      if (ax === 'x') {
        w = overlap; x = top.x + delta / 2
        addDebris(x + Math.sign(delta) * (overlap / 2 + cut / 2), i, z, cut, d, i, Math.sign(delta), 0)
      } else {
        d = overlap; z = top.z + delta / 2
        addDebris(x, i, z + Math.sign(delta) * (overlap / 2 + cut / 2), w, cut, i, 0, Math.sign(delta))
      }
      sndDrop()
    }
    cur.mesh.scale.set(w, 1, d)
    cur.mesh.position.set(x, i, z)
    stack.push({ x, z, w, d, y: i, mesh: cur.mesh })
    squash = { mesh: cur.mesh, t: 0 }
    cur = null
    if (stack.length > MAX_BLOCKS) { const old = stack.splice(1, 1)[0]; disposeMesh(old.mesh) }
    const s = level()
    scoreEl.textContent = String(s)
    if (!reduced) { scoreEl.classList.remove('bump'); void scoreEl.offsetWidth; scoreEl.classList.add('bump') }
    chainEl.textContent = chain >= 2 ? `Perfect ×${chain}` : 'Perfect'
    chainEl.classList.toggle('show', chain > 0)
    camTarget = i + 1.2
    applyTheme()
    spawn()
  }
  function addDebris(x, y, z, w, d, i, sx, sz) {
    const m = makeBlock(i, w, d)
    m.position.set(x, y, z)
    debris.push({ mesh: m, vx: sx * 1.6, vy: 0.5, vz: sz * 1.6, rx: sz * 2.2, rz: -sx * 2.2 })
    while (debris.length > MAX_DEBRIS) disposeMesh(debris.shift().mesh)
  }
  function ripple(x, y, z, w, d) {
    if (reduced) return
    const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ map: ringTex, transparent: true, depthWrite: false, opacity: 0.9 }))
    m.rotation.x = -Math.PI / 2
    m.position.set(x, y + 0.505, z)
    m.scale.set(w * 1.08, d * 1.08, 1)
    world.add(m)
    ripples.push({ mesh: m, t: 0, w, d })
  }
  function gameOver() {
    phase = 'over'
    overAt = performance.now()
    // the slab falls off whole
    if (cur) { debris.push({ mesh: cur.mesh, vx: 0, vy: 0, vz: 0, rx: cur.axis === 'z' ? 1.5 : 0, rz: cur.axis === 'x' ? -1.5 : 0 }); cur = null }
    sndMiss()
    chainEl.classList.remove('show')
    hud.classList.add('hide')
    const score = level()
    const isBest = score > best.score
    stats = { played: stats.played + 1, total: stats.total + score, perfects: stats.perfects + runPerfects }
    Promise.resolve().then(() => ctx.store.put('stats', stats)).catch(() => {})
    if (isBest) {
      best = { score, at: Date.now() }
      Promise.resolve().then(() => ctx.store.put('best', best)).catch(() => {})
      setTimeout(() => confetti(), 450)
    }
    // frame the whole tower in the upper part of the screen (the card covers the bottom)
    const top = stack[stack.length - 1].y
    const h = top + 5
    zoomTarget = Math.max(0.12, Math.min(1, (VIEW_H * 0.48) / (h * 0.85)))
    camTarget = top / 2 - (VIEW_H / zoomTarget) * 0.17
    showCard(score, isBest)
    leaderboard(score)
    kick()
  }
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  function showCard(score, isBest) {
    const avg = stats.played ? Math.round(stats.total / stats.played) : 0
    card.innerHTML = `${isBest && score > 0 ? '<div class="badge">NEW BEST!</div>' : ''}
<div class="row"><div class="big"><span>Score</span><b>${score}</b></div><div class="big"><span>Best</span><b>${best.score}</b></div></div>
<p class="meta">${runPerfects} perfect ${runPerfects === 1 ? 'drop' : 'drops'} · ${stats.played} ${stats.played === 1 ? 'game' : 'games'} · avg ${avg}</p>
<button class="play" data-again>Play again</button>
<div class="lb" hidden></div>`
    setTimeout(() => card.classList.add('show'), 380)
  }
  let board = null
  async function leaderboard(score) {
    const el = card.querySelector('.lb')
    board?.destroy()
    board = null
    if (!el || !ctx.scores) return
    el.hidden = false
    // Never in the way of the next game: every expected state (signed out, offline, rate
    // limited) resolves, and the board shows it.
    if (score > 0) await Promise.resolve().then(() => ctx.scores.submit(score)).catch(() => null)
    if (phase !== 'over' || !el.isConnected) return
    board = ctx.scores.render(el, { limit: 10 })
  }

  // ───────────────────────── input ─────────────────────────
  app.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return
    if (e.target.closest('.card') || e.target.closest('.mute')) return
    if (phase === 'loading') return
    if (pauseEl.classList.contains('show')) { resume(); return }
    if (phase === 'title') { startGame(); return }
    if (phase === 'playing') { ensureAudio(); drop(); return }
    if (phase === 'over' && performance.now() - overAt > 1000) startGame()
  })
  card.addEventListener('click', (e) => { if (e.target.closest('[data-again]')) startGame() })
  const onKey = (e) => { if ((e.code === 'Space' || e.code === 'Enter') && phase !== 'loading') { e.preventDefault(); if (phase === 'playing') drop(); else if (phase === 'title' || (phase === 'over' && performance.now() - overAt > 1000)) startGame() } }
  window.addEventListener('keydown', onKey)
  cleanups.push(() => window.removeEventListener('keydown', onKey))

  // ───────────────────────── confetti (2D overlay, driven by the main loop) ─────────────────────────
  let parts = []
  function confetti() {
    if (reduced || ctx.paused) return
    const w = app.clientWidth, h = app.clientHeight
    const pal = ['#facc15', '#f472b6', '#38bdf8', '#34d399', '#fb923c', '#ffffff']
    for (let i = 0; i < 150; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2
      const sp = 9 * (0.45 + Math.random() * 0.75)
      parts.push({ x: w / 2, y: h * 0.32, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.4, w: 5 + Math.random() * 5, h: 8 + Math.random() * 6, c: pal[i % pal.length], life: 0, max: 90 + Math.random() * 60 })
    }
    kick()
  }
  function stepConfetti(k) {
    const g = fxCanvas.getContext('2d')
    const dpr = fxCanvas.width / Math.max(1, app.clientWidth)
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, app.clientWidth, app.clientHeight)
    parts = parts.filter((p) => (p.life += k) < p.max)
    for (const p of parts) {
      p.vy += 0.22 * k; p.vx *= Math.pow(0.985, k); p.vy *= Math.pow(0.99, k)
      p.x += p.vx * k; p.y += p.vy * k; p.r += p.vr * k
      g.globalAlpha = Math.min(1, (p.max - p.life) / 25)
      g.save(); g.translate(p.x, p.y); g.rotate(p.r)
      const s = Math.abs(Math.cos(p.r * 2))
      g.fillStyle = p.c
      g.fillRect(-p.w / 2, -p.h / 2 * s, p.w, p.h * s + 1)
      g.restore()
    }
  }

  // ───────────────────────── the loop ─────────────────────────
  const ease = (cur, to, dt, rate) => (Math.abs(to - cur) < 0.001 ? to : cur + (to - cur) * Math.min(1, dt * rate))
  function update(dt) {
    if (phase === 'playing' && cur) {
      cur.p += cur.dir * speed * dt
      if (cur.p > RANGE) { cur.p = RANGE; cur.dir = -1 } else if (cur.p < -RANGE) { cur.p = -RANGE; cur.dir = 1 }
      const top = stack[stack.length - 1]
      if (cur.axis === 'x') cur.x = top.x + cur.p; else cur.z = top.z + cur.p
      cur.mesh.position.set(cur.x, cur.y, cur.z)
      if (autoplay) {
        const off = cur.p - autoTarget
        if (level() >= autoplay) { if (Math.abs(cur.p) > RANGE - 0.05) drop() }
        else if (Math.abs(off) < speed * dt * 0.6) { cur.p = autoTarget; if (cur.axis === 'x') cur.x = top.x + cur.p; else cur.z = top.z + cur.p; drop() }
      }
    }
    if (phase === 'title' && !reduced) world.rotation.y += dt * 0.35
    for (const d of debris) {
      d.vy -= 26 * dt
      d.mesh.position.x += d.vx * dt; d.mesh.position.y += d.vy * dt; d.mesh.position.z += d.vz * dt
      d.mesh.rotation.x += d.rx * dt; d.mesh.rotation.z += d.rz * dt
    }
    const floor = camY - VIEW_H / zoom
    debris = debris.filter((d) => { if (d.mesh.position.y < floor) { disposeMesh(d.mesh); return false } return true })
    ripples = ripples.filter((r) => {
      r.t += dt / 0.55
      const k = 1.08 + r.t * 0.45
      r.mesh.scale.set(r.w * k, r.d * k, 1)
      r.mesh.material.opacity = Math.max(0, 0.9 * (1 - r.t))
      if (r.t >= 1) { disposeMesh(r.mesh); return false }
      return true
    })
    if (squash) {
      squash.t += dt / 0.18
      squash.mesh.scale.y = squash.t >= 1 ? 1 : 0.86 + 0.14 * Math.sin(Math.min(1, squash.t) * Math.PI / 2)
      if (squash.t >= 1) squash = null
    }
    camY = ease(camY, camTarget, dt, phase === 'over' ? 2.6 : 5)
    zoom = ease(zoom, zoomTarget, dt, 2.6)
  }
  const busy = () => phase === 'playing' || phase === 'title' || debris.length > 0 || ripples.length > 0 || !!squash || parts.length > 0 || camY !== camTarget || zoom !== zoomTarget
  function loop(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000))
    lastFrame = now
    // the title screen idles at ~30 fps
    skip = phase === 'title' && !skip
    if (!skip) {
      update(phase === 'title' ? dt * 2 : dt)
      draw()
      if (parts.length || fxDirty) { stepConfetti(Math.min(3, (phase === 'title' ? dt * 2 : dt) * 60)); fxDirty = parts.length > 0 }
    }
    raf = busy() && !ctx.paused ? requestAnimationFrame(loop) : 0
  }
  let fxDirty = false
  function kick() {
    if (raf || ctx.paused || !renderer) return
    lastFrame = performance.now()
    raf = requestAnimationFrame(loop)
  }

  // ───────────────────────── lifecycle ─────────────────────────
  function resume() {
    pauseEl.classList.remove('show')
    kick()
  }
  cleanups.push(ctx.onPause(() => {
    app.classList.add('paused')
    cancelAnimationFrame(raf); raf = 0
    if (phase === 'playing') pauseEl.classList.add('show')
    try { actx?.suspend() } catch {}
  }))
  cleanups.push(ctx.onResume(() => {
    app.classList.remove('paused')
    if (!pauseEl.classList.contains('show')) kick()
    else draw()
  }))
  cleanups.push(ctx.onThemeChange(() => { applyTheme(); if (!raf) draw() }))
  if (ctx.paused) app.classList.add('paused')

  applyTheme()
  await boot()
}
