// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { SANDBOX_SRCDOC, SANDBOX_VERSION, frameKey, hash, isMobileReady, replFrameKey, sandboxCsp, sandboxSrcdoc } from '~/widgets/sandbox'
import { WIDGET_DESIGN_PROMPT } from '~/codegen/widgetDesign'

describe('hash', () => {
  it('is deterministic for the same input', () => {
    expect(hash('export function render(){}')).toBe(hash('export function render(){}'))
  })

  it('differs for different input', () => {
    expect(hash('a')).not.toBe(hash('b'))
  })
})

/** The inline bridge body — a CLASSIC script since sandbox-v28. */
function srcdocBody(): string {
  const m = SANDBOX_SRCDOC.match(/<script>([\s\S]*?)<\/script>/)
  if (!m?.[1]) throw new Error('sandbox srcdoc has no classic script')
  return m[1]
}

describe('frameKey', () => {
  const one = (code: string) => [{ path: 'index.js', code }]

  it('encodes the theme so light and dark differ for identical code', () => {
    expect(frameKey(one('CODE'), true)).not.toBe(frameKey(one('CODE'), false))
    expect(frameKey(one('CODE'), true).startsWith(`${SANDBOX_VERSION}:d:`)).toBe(true)
    expect(frameKey(one('CODE'), false).startsWith(`${SANDBOX_VERSION}:l:`)).toBe(true)
  })

  it('changes when the code changes', () => {
    expect(frameKey(one('one'), true)).not.toBe(frameKey(one('two'), true))
  })

  it('is stable across theme color changes — a recolor is pushed live, not rebuilt', () => {
    // Colors are intentionally NOT folded into the key: a recolor is delivered to
    // the live iframe via 'theme:update' (ctx.onThemeChange) instead of swapping
    // the element. The key carries only code length + hash + the light/dark flag.
    expect(frameKey(one('CODE'), true)).toBe(frameKey(one('CODE'), true))
    expect(frameKey(one('CODE'), true)).toBe(`${SANDBOX_VERSION}:d:${'CODE'.length}.${hash('CODE')}`)
  })

  it('changes when a NON-ENTRY file changes — otherwise the frame runs stale code', () => {
    // The whole reason the key takes a tree: editing lib/utils.js used to leave the
    // running iframe on the previous build with nothing on screen to say so.
    const a = [{ path: 'index.js', code: 'E' }, { path: 'lib/u.js', code: 'A' }]
    const b = [{ path: 'index.js', code: 'E' }, { path: 'lib/u.js', code: 'B' }]
    expect(frameKey(a, true)).not.toBe(frameKey(b, true))
  })

  it('ignores documentation — a README update must not reboot a running widget', () => {
    // `.md` never reaches the document (linkWidgetFiles skips it), so two trees that
    // differ only in their docs produce byte-identical frames. The builder now updates
    // the README on every build; keying on it would throw away the widget's boot, its
    // data subscriptions and its in-memory state each time.
    const bare = one('CODE')
    const documented = [...bare, { path: 'README.md', code: '# Widget' }]
    const rewritten = [...bare, { path: 'README.md', code: '# Widget\n\nNow with prose.' }]
    expect(frameKey(documented, true)).toBe(frameKey(bare, true))
    expect(frameKey(rewritten, true)).toBe(frameKey(documented, true))
  })

  it('still changes when code changes in a documented widget', () => {
    const a = [{ path: 'index.js', code: 'E' }, { path: 'README.md', code: '# W' }]
    const b = [{ path: 'index.js', code: 'F' }, { path: 'README.md', code: '# W' }]
    expect(frameKey(a, true)).not.toBe(frameKey(b, true))
  })

  it('keeps a one-file widget on its pre-repo identity, modulo the version prefix', () => {
    // canonicalTree of a lone index.js IS the bare source, so an existing widget's
    // frame identity does not churn just because repos landed.
    expect(frameKey(one('CODE'), true).endsWith(`${'CODE'.length}.${hash('CODE')}`)).toBe(true)
  })
})

describe('SANDBOX_SRCDOC', () => {
  it('is a self-contained HTML document with the host bridge handshake', () => {
    expect(SANDBOX_SRCDOC).toContain('<!doctype html>')
    expect(SANDBOX_SRCDOC).toContain("type:'ready'") // iframe announces itself
    expect(SANDBOX_SRCDOC).toContain("m.type === 'init'") // boots on init
    expect(SANDBOX_SRCDOC).toContain('sandbox') // references the sandbox concept in comments
  })

  it('intercepts anchor clicks and reports them as site:open', () => {
    // Bubble phase + defaultPrevented bail is what keeps a widget's own
    // <a href="#" onclick> tab UI working — assert both, they are the contract.
    expect(SANDBOX_SRCDOC).toContain("type:'site:open'")
    expect(SANDBOX_SRCDOC).toContain('a[href], area[href]')
    expect(SANDBOX_SRCDOC).toContain('e.defaultPrevented')
    expect(SANDBOX_SRCDOC).toContain('data-nexow-no-embed')
    expect(SANDBOX_SRCDOC).toContain("getAttribute('href')")
    expect(SANDBOX_SRCDOC).toContain("addEventListener('auxclick'")
    // Never capture phase — that would preventDefault before the widget's own
    // handler ran.
    expect(SANDBOX_SRCDOC).not.toContain("addEventListener('click', nexowReportSiteOpen, true)")
  })

  it('cancels form submissions, which this frame can only ever fail', () => {
    // No allow-forms on the iframe, so a submit is blocked by the browser with
    // nothing but a console line — an <input> inside a <form> fires one
    // IMPLICITLY on Enter, and the user's typed entry disappears. Capture phase
    // is required here (the opposite of the anchor handler above): the default
    // must be cancelled before the browser acts on it. preventDefault only —
    // stopPropagation would kill the widget's own submit handler, which is the
    // thing that actually saves the entry.
    expect(SANDBOX_SRCDOC).toContain("document.addEventListener('submit', (e) => { e.preventDefault(); }, true)")
    expect(SANDBOX_SRCDOC).not.toContain("addEventListener('submit', (e) => { e.stopPropagation")
  })

  it('exposes the spreadsheet reads on ctx.data (Google Sheets)', () => {
    expect(SANDBOX_SRCDOC).toContain("sheet: (params) => request('sheet', params)")
    expect(SANDBOX_SRCDOC).toContain("sheetTabs: (params) => request('sheetTabs', params)")
  })

  it('exposes the calendar and mail reads on ctx.data (Google Fast Connectors)', () => {
    for (const m of ['calendar', 'calendarBusy', 'mail', 'mailThread', 'chats', 'chatMessages']) {
      expect(SANDBOX_SRCDOC).toContain(`${m}: (params) => request('${m}', params)`)
    }
  })

  it('closes its inline module script tag', () => {
    expect(SANDBOX_SRCDOC).toContain('</script></body></html>')
  })

  it('wires the persisted-state channel (setState + state:set + ctx.state)', () => {
    expect(SANDBOX_SRCDOC).toContain("type:'state:set'") // setState forwards to host
    expect(SANDBOX_SRCDOC).toContain('function setState') // exposed on ctx
    expect(SANDBOX_SRCDOC).toContain('state: widgetState') // seeded into render ctx
  })

  it('wires the live-theme channel (theme:update handler + onThemeChange on ctx)', () => {
    expect(SANDBOX_SRCDOC).toContain("m.type === 'theme:update'") // applies a pushed theme
    expect(SANDBOX_SRCDOC).toContain('onThemeChange') // exposed on the render ctx
    expect(SANDBOX_SRCDOC).toContain('theme: currentTheme') // ctx.theme is the live object
  })

  it('themes unstyled elements and mirrors ctx.theme into --nexow-* CSS variables', () => {
    // Zero-specificity base styles, so native controls never render with browser defaults
    // but any style the widget sets still wins.
    expect(SANDBOX_SRCDOC).toContain(':where(button,input,select,textarea)')
    expect(SANDBOX_SRCDOC).toContain('accent-color:var(--nexow-accent)')
    // setTheme (boot + theme:update) writes the palette onto <html>.
    expect(SANDBOX_SRCDOC).toContain('applyThemeVars(currentTheme)')
    expect(SANDBOX_SRCDOC).toContain("accent: '--nexow-accent'")
  })

  it('documents every nx-* class the frame defines in the design prompt (no drift)', () => {
    const defined = new Set([...SANDBOX_SRCDOC.matchAll(/:where\(\.(nx-[a-z]+)/g)].map(m => m[1]!))
    expect(defined.size).toBeGreaterThan(10)
    for (const cls of defined) expect(WIDGET_DESIGN_PROMPT, cls).toContain(cls)
  })

  it('every inline script in the document parses (a syntax error here blanks EVERY widget)', () => {
    // The sandbox script is one big template literal, so an edit that is fine as TypeScript can
    // still emit JavaScript that does not parse — and nothing else in the suite would notice.
    const scripts = [...SANDBOX_SRCDOC.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)]
    expect(scripts.length).toBeGreaterThan(0)
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (body: string) => unknown
    for (const [, attrs, body] of scripts) {
      // Module scripts may await at the top level; a function body is the closest parse.
      const parse = /type="module"/.test(attrs ?? '') ? () => new AsyncFunction(body!) : () => new Function(body!)
      expect(parse).not.toThrow()
    }
  })

  it('wires the off-screen channel: data:pause/data:resume drive ctx.paused and ctx.onPause/onResume', () => {
    // The host already pauses an off-screen widget's data and animation frames; the widget's
    // OWN timers are the widget's to stop, so it has to be told (and able to ask).
    expect(SANDBOX_SRCDOC).toContain('onPause')
    expect(SANDBOX_SRCDOC).toContain('get paused()')
    expect(SANDBOX_SRCDOC).toMatch(/data:pause'\)\{[^}]*screenPaused = true/)
    expect(SANDBOX_SRCDOC).toMatch(/data:resume'\)\{ screenPaused = false/)
    // Registered callbacks reset with the module, like onResume's.
    expect(SANDBOX_SRCDOC).toContain('pauseCbs = []')
    // A re-boot keeps screenPaused (a pause may already have landed) and tells the
    // fresh callbacks, so the flag and the widget agree after render.
    expect(SANDBOX_SRCDOC).toContain('function replayPause()')
    expect(SANDBOX_SRCDOC).toContain('finally { replayPause();')
  })

  it('wires the held channel: frame:hold parks frames, timers and sound without telling the widget', () => {
    expect(SANDBOX_SRCDOC).toContain("m.type === 'frame:hold'){ setFrameHeld(true); }")
    expect(SANDBOX_SRCDOC).toContain("m.type === 'frame:release'){ setFrameHeld(false); }")
    // Held is not paused: ctx.paused and the onPause/onResume callbacks are untouched,
    // so the release triggers no refetch.
    const held = SANDBOX_SRCDOC.slice(SANDBOX_SRCDOC.indexOf('setFrameHeld = function'))
    expect(held.slice(0, held.indexOf('};'))).not.toMatch(/screenPaused|pauseCbs|resumeCbs/)
    // Animation frames park while either flag is up.
    expect(SANDBOX_SRCDOC).toContain('if (rafPaused || rafHeld) {')
    expect(SANDBOX_SRCDOC).toContain('HELD_INTERVAL_MS')
    expect(SANDBOX_SRCDOC).toContain('HTMLMediaElement.prototype.play = function()')
    // A scrollIntoView/focus inside the frame would scroll the host page to it.
    expect(SANDBOX_SRCDOC).toContain('Element.prototype.scrollIntoView = function()')
    expect(SANDBOX_SRCDOC).toContain('HTMLElement.prototype.focus = function()')
  })

  it('wires the capture channel for Download image (request in, result out)', () => {
    expect(SANDBOX_SRCDOC).toContain("m.type === 'capture:request'") // host asks for a PNG
    expect(SANDBOX_SRCDOC).toContain("type:'capture:result'") // pixels posted back
    expect(SANDBOX_SRCDOC).toContain('html-to-image') // rasterizer pulled from the CDN
    // connect-src 'none' blocks html-to-image's fetch()-based inlining of http(s)
    // media — skip those nodes so a PNG shot does not spam the console.
    expect(SANDBOX_SRCDOC).toContain('captureUrlAllowed')
    expect(SANDBOX_SRCDOC).toContain('filter: captureNodeAllowed')
  })

  it('adds responsive touch safeguards only for mobile embeds', () => {
    const desktop = sandboxSrcdoc()
    const mobile = sandboxSrcdoc({ fillRootChild: true })

    expect(desktop).not.toContain('-webkit-overflow-scrolling:touch')
    expect(desktop).not.toContain('min-height:44px')
    expect(mobile).toContain('-webkit-overflow-scrolling:touch')
    expect(mobile).toContain(':where(#root) :where(table){display:block')
    expect(mobile).toContain(':where(#root>:only-child){min-height:100%}')
    expect(mobile).not.toContain('#root>*:first-child{min-height:100%')
    // 16px stays FORCED on text fields (iOS focus zoom) — but no longer on buttons.
    expect(mobile).toContain('#root select,#root textarea{font-size:max(16px,1em)}')
    expect(mobile).toContain('min-height:44px')
    expect(mobile).toContain('max-height:calc(100dvh - 24px)')
  })

  // These rules used to ship and broke well-built widgets in the iOS app (grey Leaflet maps,
  // canvas circles drawn as ellipses, crushed scroll strips, inflated chips, mid-word wraps,
  // narrowed bottom sheets, a second scroller). They were removed deliberately.
  it('no longer ships the destructive mobile rescue rules', () => {
    const mobile = sandboxSrcdoc({ fillRootChild: true })

    expect(mobile).not.toContain('#root *{max-width:100%')
    expect(mobile).not.toMatch(/#root canvas,#root svg\{max-height/)
    expect(mobile).not.toContain('max-width:calc(100vw - 24px)')
    expect(mobile).not.toContain('max-width:calc(100vw - 16px)')
    expect(mobile).not.toContain('min-width:44px')
    expect(mobile).not.toContain('overflow-wrap:anywhere')
    expect(mobile).not.toContain('overflow:visible!important')
    expect(mobile).not.toContain('overflow:auto!important')
    expect(mobile).not.toMatch(/button[^{}]*\{[^}]*font-size/)
    // Map libraries are excluded from the descendant rules.
    expect(mobile).toContain('.leaflet-container *')
    // The canvas height cap survives only for a lone canvas with no inline height.
    expect(mobile).toContain('canvas:only-child:not([style*="height"])')
  })

  it('skips the rescue stylesheet for a widget that declares // nexow:mobile-ready', () => {
    const plain = sandboxSrcdoc()
    const ready = sandboxSrcdoc({
      fillRootChild: true,
      entryCode: '// A trading ladder\n// nexow:mobile-ready\nexport function render(ctx) {}\n'
    })
    const notReady = sandboxSrcdoc({ fillRootChild: true, entryCode: 'export function render(ctx) {}\n' })

    expect(ready).toBe(plain)
    expect(ready).not.toContain('-webkit-overflow-scrolling:touch')
    expect(notReady).toContain('-webkit-overflow-scrolling:touch')
    // Idempotent either way: building twice gives the same document.
    expect(sandboxSrcdoc({ fillRootChild: true, entryCode: 'x' })).toBe(notReady)
  })

  it('recognises the mobile-ready directive only as its own line near the top', () => {
    expect(isMobileReady('// nexow:mobile-ready\nexport function render(){}')).toBe(true)
    expect(isMobileReady('  //nexow:mobile-ready  \r\nexport function render(){}')).toBe(true)
    expect(isMobileReady(`${'// pad\n'.repeat(19)}// nexow:mobile-ready\n`)).toBe(true)
    // Past the first 20 lines, inside other text, or absent: not ready.
    expect(isMobileReady(`${'// pad\n'.repeat(20)}// nexow:mobile-ready\n`)).toBe(false)
    expect(isMobileReady("const s = '// nexow:mobile-ready'\n")).toBe(false)
    expect(isMobileReady('// nexow:mobile-ready-ish\n')).toBe(false)
    expect(isMobileReady('')).toBe(false)
    expect(isMobileReady(undefined)).toBe(false)
  })

  it('wires the host-rendered media embed channel', () => {
    expect(SANDBOX_SRCDOC).toContain("type:'embed:request'")
    expect(SANDBOX_SRCDOC).toContain("web: (params) => embedRequest('web', params)")
    expect(SANDBOX_SRCDOC).toContain("camera: (params) => embedRequest('camera', params || {})")
    expect(SANDBOX_SRCDOC).toContain("m.type === 'data:response' || m.type === 'embed:response' || m.type === 'store:response'")
    // The durability acknowledgment is additive beside the unchanged storage API.
    expect(SANDBOX_SRCDOC).toContain('embed, store, persistence, theme: currentTheme')
  })

  it('wires the durable ctx.store key/value channel', () => {
    expect(SANDBOX_SRCDOC).toContain("type:'store:request'")
    expect(SANDBOX_SRCDOC).toContain("put: (key, value) => storeRequest('put', key, value)")
    expect(SANDBOX_SRCDOC).toContain("list: () => storeRequest('list')")
    expect(SANDBOX_SRCDOC).toContain("delete: (key) => storeRequest('delete', key)")
  })

  it('wires ctx.image() to the same-origin image proxy, seeded from the init appOrigin', () => {
    expect(SANDBOX_SRCDOC).toContain("function ctxImage(url){ return appOrigin + '/api/connections/image?u='")
    expect(SANDBOX_SRCDOC).toContain("appOrigin = typeof m.appOrigin === 'string' ? m.appOrigin : ''")
    expect(SANDBOX_SRCDOC).toContain('image: ctxImage')
  })

  it('wires ctx.video() to the same-origin video proxy, seeded from the init appOrigin', () => {
    expect(SANDBOX_SRCDOC).toContain("function ctxVideo(url){ return appOrigin + '/api/connections/video?u='")
    expect(SANDBOX_SRCDOC).toContain('video: ctxVideo')
  })

  it('wires ctx.data.customApi through the existing data:request RPC (no new message type)', () => {
    expect(SANDBOX_SRCDOC).toContain("customApi: (params) => request('customApi', params)")
  })

  it('wires ctx.map to a {z}/{x}/{y} tile URL template on the same-origin tile proxy', () => {
    expect(SANDBOX_SRCDOC).toContain("return appOrigin + '/api/maps/tile?z={z}&x={x}&y={y}&style='")
    expect(SANDBOX_SRCDOC).toContain('tileUrl: ctxMapTileUrl')
    expect(SANDBOX_SRCDOC).toMatch(/image: ctxImage, video: ctxVideo, audio: ctxAudio, map,/)
  })

  it('asks for retina tiles only when the widget passes scale: 2', () => {
    // Absent means 1 — a widget that never asks must not silently start requesting
    // (and separately caching, and paying for) 2x tiles.
    expect(SANDBOX_SRCDOC).toContain("var scale = opts && Number(opts.scale) === 2 ? '&scale=2' : '';")
  })

  it('exposes the tile source maxZoom so a map is not capped at Leaflet\'s default 18', () => {
    // Street level is 20-22. Leaflet defaults to 18 and silently stops zooming, which
    // reads as "the map cannot go closer" rather than "you did not set maxZoom".
    expect(SANDBOX_SRCDOC).toContain('maxZoom: 22')
  })

  it('builds ctx.map.streetViewUrl() as a plain same-origin <img> URL, not an RPC', () => {
    expect(SANDBOX_SRCDOC).toContain("return appOrigin + '/api/maps/streetview?' + q;")
    expect(SANDBOX_SRCDOC).toContain('streetViewUrl: ctxStreetViewUrl')
  })

  it('omits heading entirely unless the widget chose one', () => {
    // Sending 0 means due north, which points most panoramas at a wall; omitting it
    // lets the provider aim the camera AT the requested coordinate.
    expect(SANDBOX_SRCDOC).toContain("if (p.heading !== undefined && p.heading !== null) q += '&heading='")
  })

  it('routes geocode/streetViewAt through the existing data:request RPC (no new message type)', () => {
    expect(SANDBOX_SRCDOC).toContain("geocode: (q) => request('mapGeocode', { q: q })")
    expect(SANDBOX_SRCDOC).toContain("reverseGeocode: (lat, lng) => request('mapGeocode', { lat: lat, lng: lng })")
    expect(SANDBOX_SRCDOC).toContain("streetViewAt: (p) => request('mapStreetViewAt', p || {})")
  })

  it('folds the live theme into ctx.map.tileUrl() as a dark=1 flag, not a style id', () => {
    // The sandbox never learns the upstream dark-variant ids (e.g. 'streets-v2-dark')
    // — it only knows currentTheme.dark, and the tile proxy resolves the actual
    // upstream style server-side (see DARK_STYLE_VARIANT in mapTileAccess.ts).
    expect(SANDBOX_SRCDOC).toContain("(currentTheme.dark ? '&dark=1' : '')")
  })

  it('allows media-src in the sandbox CSP, using the same origins as img-src', () => {
    const cspMatch = SANDBOX_SRCDOC.match(/content="([^"]*)"/)
    expect(cspMatch).not.toBeNull()
    const csp = cspMatch![1]!
    expect(csp).toContain('media-src')
    expect(csp).toContain('esm.sh')
  })

  it('keeps connect-src \'none\' in the STATIC doc, where there is no app origin to allow', () => {
    // sandboxSrcdoc() is the runtime path and widens this to the app's own origin;
    // the static export has no window/runtimeConfig to read one from, so it must fall
    // back closed rather than emitting a dangling `connect-src` with no source list
    // (which CSP treats as "allow nothing" only by accident of parsing).
    const csp = SANDBOX_SRCDOC.match(/content="([^"]*)"/)![1]!
    expect(csp).toContain("connect-src 'none'")
  })

  it('never allows a wildcard or arbitrary host in connect-src', () => {
    // The point of widening connect-src was same-origin asset reads (canvas textures,
    // html-to-image inlining), NOT giving widget code the open internet — arbitrary
    // endpoints still go through ctx.data.http() on the host.
    const csp = SANDBOX_SRCDOC.match(/content="([^"]*)"/)![1]!
    const connect = csp.split(';').find((d) => d.trim().startsWith('connect-src'))!
    expect(connect).not.toContain('*')
    expect(connect).not.toContain('https:')
  })

  it('exposes ctx.audio through the same streaming route as ctx.video', () => {
    // Audio was unreachable until 2026-08-09: the stream proxy took three video types
    // and 415'd every audio one, while the CSP hint told authors to use ctx.video().
    // One route serves both — an <audio> and a <video> make the identical ranged GET —
    // so this is a named alias, not a second proxy.
    expect(SANDBOX_SRCDOC).toContain('function ctxAudio(url){ return ctxVideo(url); }')
    expect(SANDBOX_SRCDOC).toContain('audio: ctxAudio')
  })

  it('points the media-src violation hint at ctx.audio for sound, not just ctx.video', () => {
    // The hint is the ONLY feedback an author gets for a silently-blocked <audio>, and
    // naming a wrapper that rejects audio is what made the gap invisible.
    const hint = SANDBOX_SRCDOC.match(/'media-src': '([^']*)'/)![1]!
    expect(hint).toContain('ctx.audio(url)')
  })

  it('exposes ctx.data.asset for binary files and revokes the object URL on teardown', () => {
    // The only path for bytes: the media proxies demand an image/media content-type,
    // and ctx.data.http() decodes UTF-8, which corrupts a .glb/.wasm silently.
    expect(SANDBOX_SRCDOC).toContain("as: 'binary'")
    expect(SANDBOX_SRCDOC).toContain('URL.createObjectURL')
    // A widget that re-renders on a tick would otherwise leak one object URL per load.
    expect(SANDBOX_SRCDOC).toContain('URL.revokeObjectURL(url)')
  })

  it('allows blob: in connect-src so a loader can read what ctx.data.asset returns', () => {
    // GLTFLoader/instantiateStreaming/decodeAudioData all fetch() the URL they are
    // given, so without this the asset arrives and is then unreadable. It grants no
    // reach: a blob: URL is minted in this document from data the widget already holds.
    // The static doc still falls back closed — there is no app origin to allow there.
    expect(SANDBOX_SRCDOC.match(/content="([^"]*)"/)![1]!).toContain("connect-src 'none'")
    const connect = sandboxCsp(' https://app.example', ' https://app.example')
      .split(';').find((d) => d.trim().startsWith('connect-src'))!
    expect(connect).toContain('blob:')
    // Token-wise, so `https://esm.sh` is not mistaken for the bare `https:` scheme
    // wildcard — the thing that would actually hand widget code the open internet.
    const sources = connect.trim().split(/\s+/).slice(1)
    expect(sources).not.toContain('*')
    expect(sources).not.toContain('https:')
    expect(sources).toContain('blob:')
  })

  it('wires ctx.user from the init message, defaulting to null', () => {
    expect(SANDBOX_SRCDOC).toContain("user: (user && typeof user === 'object') ? user : null")
  })

  it('wires the ctx.scores leaderboard channel (submit/board) onto ctx', () => {
    expect(SANDBOX_SRCDOC).toContain("type:'scores:request'")
    expect(SANDBOX_SRCDOC).toContain("scoresRequest('submit', { score })")
    expect(SANDBOX_SRCDOC).toContain("scoresRequest('board', { period, limit })")
    expect(SANDBOX_SRCDOC).toContain("m.type === 'scores:response'")
    expect(SANDBOX_SRCDOC).toContain('usage, scores, api,')
    // render() escapes everything it draws from the board and never uses inline handlers.
    expect(SANDBOX_SRCDOC).toContain("scoresEsc(e.name || T.player)")
    expect(SANDBOX_SRCDOC).not.toContain('onerror=')
  })

  it('wires the ctx.usage cross-player channel (record/list)', () => {
    expect(SANDBOX_SRCDOC).toContain("type:'usage:request'")
    expect(SANDBOX_SRCDOC).toContain("record: (data) => usageRequest('record', data)")
    expect(SANDBOX_SRCDOC).toContain("list: (opts) => usageRequest('list', opts || {})")
    expect(SANDBOX_SRCDOC).toContain("m.type === 'usage:response'")
  })

  it('wires member realtime: ctx.realtime.publish through the app RPC, presence as a roster push (v38)', () => {
    expect(SANDBOX_SRCDOC).toContain("appRpc('realtime:publish'")
    expect(SANDBOX_SRCDOC).toContain("m.type === 'realtime:response'") // ok/false/reject envelope
    expect(SANDBOX_SRCDOC).toContain("type:'realtime:presence'") // first roster handler
    expect(SANDBOX_SRCDOC).toContain("type:'realtime:unpresence'") // last one gone
    expect(SANDBOX_SRCDOC).toContain("m.type === 'realtime:roster'")
    expect(SANDBOX_SRCDOC).toContain('realtime = { subscribe: realtimeSubscribe, publish: realtimePublish, presence: realtimePresence }')
    // The presence registry resets with the module, like the subscribe one, so a
    // fresh document re-announces its first handler.
    expect(SANDBOX_SRCDOC).toContain('presenceHandlers.clear(); presenceLast.clear();')
  })

  it('forwards CSP violations (a blocked resource load) to the Logs tab with a ctx hint', () => {
    expect(SANDBOX_SRCDOC).toContain("addEventListener('securitypolicyviolation'")
    expect(SANDBOX_SRCDOC).toContain('CSP_HINTS')
    expect(SANDBOX_SRCDOC).toContain('ctx.image(url)')
    expect(SANDBOX_SRCDOC).toContain('ctx.video(url)')
    expect(SANDBOX_SRCDOC).toContain('Blocked by the sandbox security policy')
  })

  it('forwards keydown snapshots (including physical code) and swallows app chords', () => {
    // Focus lives in this document, so the parent never sees the real event.
    // The snapshot has to carry `code` — Shift rewrites e.key on many layouts —
    // and nexowIsAppShortcut is what preventDefaults the default table so the
    // widget does not also type the letter / zoom glyph.
    expect(SANDBOX_SRCDOC).toContain("type:'keydown'")
    expect(SANDBOX_SRCDOC).toContain('code: e.code')
    expect(SANDBOX_SRCDOC).toContain('function nexowIsAppShortcut')
    expect(SANDBOX_SRCDOC).toContain('if (nexowIsAppShortcut(e)) e.preventDefault()')
  })

  it('receives module URLs, never raw source — the cleaner lives host-side now', () => {
    // cleanModuleCode/hasWidgetExport were ~25 lines of doubly-escaped regex inside this
    // template literal. Stripping prose is a HOST concern (app/codegen/sanitize.ts) and
    // happens per file before linking, so the document no longer parses model text.
    expect(SANDBOX_SRCDOC).not.toContain('function cleanModuleCode')
    expect(SANDBOX_SRCDOC).not.toContain('function hasWidgetExport')
    expect(SANDBOX_SRCDOC).toContain('await import(m.entryUrl)')
  })

  it('is a CLASSIC script wrapped in an IIFE, not a module', () => {
    // Load-bearing: an import map may only be registered before the first module load,
    // and a module script has already triggered one by the time init arrives. Firefox
    // rejects a late map outright; Chrome hides the bug. See ~/widgets/moduleGraph.
    expect(SANDBOX_SRCDOC).not.toContain('<script type="module">')
    expect(SANDBOX_SRCDOC).toContain('<script>')
    expect(SANDBOX_SRCDOC).toContain("'use strict'")
  })

  it('keeps the bridge internals out of global scope', () => {
    // The IIFE is what stops widget code and the Terminal REPL reaching `pending`,
    // `subs` or buildWidgetCtx. A bare classic script would publish all of them.
    const body = srcdocBody()
    const iifeOpen = body.indexOf('(function(){')
    expect(iifeOpen).toBeGreaterThanOrEqual(0)
    expect(body.trimEnd().endsWith('})();')).toBe(true)
    // Nothing of substance may sit before the wrapper opens.
    expect(body.slice(0, iifeOpen).replace(/\/\*[\s\S]*?\*\/|\s+/g, '')).toBe('')
  })

  it('installs the import map before the first import, and only once', () => {
    expect(SANDBOX_SRCDOC).toContain('installImportMap')
    expect(SANDBOX_SRCDOC).toContain('importMapInstalled')
    const install = SANDBOX_SRCDOC.indexOf('if (m.imports) installImportMap(m.imports)')
    const imp = SANDBOX_SRCDOC.indexOf('await import(m.entryUrl)')
    expect(install).toBeGreaterThan(0)
    expect(install).toBeLessThan(imp)
  })

  it('refuses a capture before boot, so nothing loads a module ahead of the map', () => {
    expect(SANDBOX_SRCDOC).toContain('capture requested before the widget booted')
  })
})

describe('sandbox document — Terminal (mode:"repl")', () => {
  /** The inline module body, which is what actually has to parse in the browser. */
  const body = srcdocBody()

  it('is syntactically valid after interpolating the REPL runtime', () => {
    // Compiled as an async function: the body uses top-level await and dynamic
    // import(), but no static import/export, so this is a faithful parse check.
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
    expect(() => new AsyncFunction(body)).not.toThrow()
  })

  it('boots a repl frame without ever importing the widget module', () => {
    // THE invariant: a terminal must not become a second live instance of the
    // widget. Slice from boot() to the module import and prove the repl branch
    // returns first.
    const start = body.indexOf('async function boot(')
    const end = body.indexOf('if (m.linkError)', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    // Comments stripped: the prose above the import legitimately says "import()".
    const prologue = body.slice(start, end).replace(/^\s*\/\/.*$/gm, '')
    expect(prologue).toContain("if (mode === 'repl') { armRepl(buildWidgetCtx(user)); replayPause(); return; }")
    expect(prologue).not.toContain('import(')
  })

  it('builds ctx through one shared builder so repl and widget cannot drift', () => {
    expect(body).toContain('function buildWidgetCtx(user)')
    expect(body.match(/mount: root, data, embed, store/g)).toHaveLength(1)
  })

  it('handles eval:request and replies with eval:result', () => {
    expect(body).toContain("else if (m.type === 'eval:request'){ runEval(m.reqId, m.source); }")
    expect(body).toContain("type:'eval:result'")
  })

  it('evaluates through indirect eval so the bridge internals stay unreachable', () => {
    expect(body).toContain('(0, eval)')
    expect(body).not.toContain('(0,eval)')
  })

  it('publishes ctx as a non-writable global', () => {
    expect(body).toContain("Object.defineProperty(globalThis, 'ctx'")
    expect(body).toContain('writable: false')
  })

  it('accepts messages only from the host frame', () => {
    expect(body).toContain('if (e.source !== parent) return')
  })

  it('routes console formatting through the inspector', () => {
    expect(body).toContain("function fmt(a){ return typeof a === 'string' ? a : inspect(a); }")
  })
})

describe('replFrameKey', () => {
  it('changes when the session is restarted', () => {
    expect(replFrameKey('w1', 0)).not.toBe(replFrameKey('w1', 1))
  })

  it('changes when the widget changes, so scratch globals never carry over', () => {
    expect(replFrameKey('w1', 0)).not.toBe(replFrameKey('w2', 0))
  })

  it('is versioned with the sandbox, and carries no widget code', () => {
    expect(replFrameKey('w1', 0)).toBe(`${SANDBOX_VERSION}:repl:w1:0`)
  })
})
