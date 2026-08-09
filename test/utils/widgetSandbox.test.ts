// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { SANDBOX_SRCDOC, SANDBOX_VERSION, frameKey, hash, replFrameKey } from '~/widgets/sandbox'

describe('hash', () => {
  it('is deterministic for the same input', () => {
    expect(hash('export function render(){}')).toBe(hash('export function render(){}'))
  })

  it('differs for different input', () => {
    expect(hash('a')).not.toBe(hash('b'))
  })
})

describe('frameKey', () => {
  it('encodes the theme so light and dark differ for identical code', () => {
    expect(frameKey('CODE', true)).not.toBe(frameKey('CODE', false))
    expect(frameKey('CODE', true).startsWith(`${SANDBOX_VERSION}:d:`)).toBe(true)
    expect(frameKey('CODE', false).startsWith(`${SANDBOX_VERSION}:l:`)).toBe(true)
  })

  it('changes when the code changes', () => {
    expect(frameKey('one', true)).not.toBe(frameKey('two', true))
  })

  it('is stable across theme color changes — a recolor is pushed live, not rebuilt', () => {
    // Colors are intentionally NOT folded into the key: a recolor is delivered to
    // the live iframe via 'theme:update' (ctx.onThemeChange) instead of swapping
    // the element. The key carries only code length + hash + the light/dark flag.
    expect(frameKey('CODE', true)).toBe(frameKey('CODE', true))
    expect(frameKey('CODE', true)).toBe(`${SANDBOX_VERSION}:d:${'CODE'.length}.${hash('CODE')}`)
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

  it('wires the capture channel for Download image (request in, result out)', () => {
    expect(SANDBOX_SRCDOC).toContain("m.type === 'capture:request'") // host asks for a PNG
    expect(SANDBOX_SRCDOC).toContain("type:'capture:result'") // pixels posted back
    expect(SANDBOX_SRCDOC).toContain('html-to-image') // rasterizer pulled from the CDN
    // connect-src 'none' blocks html-to-image's fetch()-based inlining of http(s)
    // media — skip those nodes so a PNG shot does not spam the console.
    expect(SANDBOX_SRCDOC).toContain('captureUrlAllowed')
    expect(SANDBOX_SRCDOC).toContain('filter: captureNodeAllowed')
  })

  it('wires the host-rendered media embed channel', () => {
    expect(SANDBOX_SRCDOC).toContain("type:'embed:request'")
    expect(SANDBOX_SRCDOC).toContain("web: (params) => embedRequest('web', params)")
    expect(SANDBOX_SRCDOC).toContain("camera: (params) => embedRequest('camera', params || {})")
    expect(SANDBOX_SRCDOC).toContain("m.type === 'data:response' || m.type === 'embed:response' || m.type === 'store:response'")
    expect(SANDBOX_SRCDOC).toContain('embed, store, theme: currentTheme')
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

  it('wires ctx.user from the init message, defaulting to null', () => {
    expect(SANDBOX_SRCDOC).toContain("user: (user && typeof user === 'object') ? user : null")
  })

  it('wires the ctx.usage cross-player channel (record/list)', () => {
    expect(SANDBOX_SRCDOC).toContain("type:'usage:request'")
    expect(SANDBOX_SRCDOC).toContain("record: (data) => usageRequest('record', data)")
    expect(SANDBOX_SRCDOC).toContain("list: (opts) => usageRequest('list', opts || {})")
    expect(SANDBOX_SRCDOC).toContain("m.type === 'usage:response'")
  })

  it('forwards CSP violations (a blocked resource load) to the Logs tab with a ctx hint', () => {
    expect(SANDBOX_SRCDOC).toContain("addEventListener('securitypolicyviolation'")
    expect(SANDBOX_SRCDOC).toContain('CSP_HINTS')
    expect(SANDBOX_SRCDOC).toContain('ctx.image(url)')
    expect(SANDBOX_SRCDOC).toContain('ctx.video(url)')
    expect(SANDBOX_SRCDOC).toContain('Blocked by the sandbox security policy')
  })

  it('cleans accidental prose or fenced output before importing widget code', () => {
    expect(SANDBOX_SRCDOC).toContain('function cleanModuleCode')
    expect(SANDBOX_SRCDOC).toContain('hasWidgetExport')
    expect(SANDBOX_SRCDOC).toContain('const moduleCode = cleanModuleCode(code, mode)')
    expect(SANDBOX_SRCDOC).toContain('encodeURIComponent(moduleCode)')
  })

  it('extracts a render module from the sandbox cleaner when prose starts with reference', () => {
    const start = SANDBOX_SRCDOC.indexOf('function hasWidgetExport')
    const end = SANDBOX_SRCDOC.indexOf('async function boot')
    const cleanerSource = SANDBOX_SRCDOC.slice(start, end)
    const raw = [
      "The reference confirms there's no generic instrument-list surface exposed through ctx.data.",
      '',
      '```javascript',
      'export async function render(ctx) {',
      "  ctx.mount.textContent = 'ok'",
      '}',
      '```'
    ].join('\n')
    const fn = new Function('raw', `${cleanerSource}; return cleanModuleCode(raw, 'widget')`)

    expect(fn(raw)).toBe([
      'export async function render(ctx) {',
      "  ctx.mount.textContent = 'ok'",
      '}'
    ].join('\n'))
  })
})

describe('sandbox document — Terminal (mode:"repl")', () => {
  /** The inline module body, which is what actually has to parse in the browser. */
  const body = (() => {
    const m = SANDBOX_SRCDOC.match(/<script type="module">([\s\S]*)<\/script>/)
    if (!m?.[1]) throw new Error('sandbox srcdoc has no module script')
    return m[1]
  })()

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
    const end = body.indexOf('const moduleCode', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    // Comments stripped: the prose above the import legitimately says "import()".
    const prologue = body.slice(start, end).replace(/^\s*\/\/.*$/gm, '')
    expect(prologue).toContain("if (mode === 'repl') { armRepl(buildWidgetCtx(user)); return; }")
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
