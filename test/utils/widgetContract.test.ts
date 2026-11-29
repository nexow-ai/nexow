// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  WIDGET_CONTRACT_PROMPT,
  buildSimpleWebEmbedCode,
  buildGenerationPrompt,
  buildRepairPrompt,
  lintWidgetCode,
  detectUnthemedStyling,
  WIDGET_STARTER_TEMPLATE,
  simpleWebEmbedRequest
} from '~/codegen/widgetPrompt'
import { widgetTheme, widgetColorsFor } from '~/widgets/theme'
import type { ThemeDef } from '~/composables/settings/useAppearance'
import { ALLOWED_MAP_STYLES } from '~/../server/utils/mapTileAccess'

const SEP = '\n\n---\n\n'

describe('WIDGET_CONTRACT_PROMPT', () => {
  it('states that any source is reachable through ctx — no curated host allowlist', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('VISUALIZE DATA OR MEDIA FROM ANY SOURCE')
    expect(WIDGET_CONTRACT_PROMPT).toContain('not a curated list, literally any public https endpoint')
    expect(WIDGET_CONTRACT_PROMPT).toContain('it works for any public image URL, not a fixed set of hosts')
    expect(WIDGET_CONTRACT_PROMPT).toContain('an in-widget MAP with your own drawing layers -> ctx.map.tileUrl()')
  })

  it('documents the persisted-state API so generated widgets restore selections', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.state')
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.setState')
  })

  it('requires phone-width and touch-accessible widget layouts', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('MOBILE AND TOUCH LAYOUTS')
    expect(WIDGET_CONTRACT_PROMPT).toContain('phone width')
    expect(WIDGET_CONTRACT_PROMPT).toContain('44px')
    expect(WIDGET_CONTRACT_PROMPT).toContain('16px+ input text')
    expect(WIDGET_CONTRACT_PROMPT).toContain('hover-only interactions')
    expect(WIDGET_CONTRACT_PROMPT).toContain('horizontally scrollable region')
  })

  it('documents the host-rendered media embed API', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.embed.media')
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.embed.web')
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.embed.camera')
    expect(WIDGET_CONTRACT_PROMPT).toContain('Do not first try to parse/import a video from the page')
    expect(WIDGET_CONTRACT_PROMPT).toContain('own camera, webcam, device camera')
    expect(WIDGET_CONTRACT_PROMPT).toContain('ajoute cette page web')
    expect(WIDGET_CONTRACT_PROMPT).toContain('host error message as-is')
    expect(WIDGET_CONTRACT_PROMPT).toContain('do not hard-code or explain a fixed platform whitelist')
    expect(WIDGET_CONTRACT_PROMPT).toContain('Never render a black placeholder')
  })

  it('documents ctx.image, ctx.user, and ctx.usage', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.image(url)')
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.user')
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.usage.record')
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.usage.list')
  })

  it('documents ctx.video, when to prefer it over ctx.embed.media, and the crossOrigin requirement', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.video(url)')
    expect(WIDGET_CONTRACT_PROMPT).toContain("crossOrigin = 'anonymous'")
    expect(WIDGET_CONTRACT_PROMPT).toContain('tainted-canvas')
    expect(WIDGET_CONTRACT_PROMPT).toContain('HLS/DASH')
  })

  it('documents ctx.data.customApi and how it differs from ctx.data.http', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.data.customApi(')
    expect(WIDGET_CONTRACT_PROMPT).toContain('CUSTOM API CONNECTIONS')
    expect(WIDGET_CONTRACT_PROMPT).toContain("provider: 'custom_api'")
    expect(WIDGET_CONTRACT_PROMPT).toContain('never pass your own')
  })

  it('documents ctx.data.scrape, that it throws (unlike ctx.data.http), and the no-polling rule', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.data.scrape(')
    expect(WIDGET_CONTRACT_PROMPT).toContain('SCRAPING VENUES')
    expect(WIDGET_CONTRACT_PROMPT).toContain('scrape (ctx.data.scrape)')
    expect(WIDGET_CONTRACT_PROMPT).toContain('THROWS on failure')
    expect(WIDGET_CONTRACT_PROMPT).toContain('do not poll a scrape on an interval')
  })

  it('documents ctx.map, the Leaflet CDN path, and the icon/attribution gotchas', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.map.tileUrl(style)')
    expect(WIDGET_CONTRACT_PROMPT).toContain('esm.sh/leaflet@1.9.4')
    expect(WIDGET_CONTRACT_PROMPT).toContain('L.Icon.Default.mergeOptions')
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.map.attribution')
    expect(WIDGET_CONTRACT_PROMPT).toContain('leaflet-draw')
  })

  it('spells out every allowed ctx.map style id — the server-side allow-list is otherwise undiscoverable to the model', () => {
    // Regression guard: nothing else ever surfaced ALLOWED_MAP_STYLES to the model,
    // so "earth view"/"satellite" requests had no way to discover 'satellite' exists
    // — the model could only guess, and a wrong guess 400s every tile silently.
    for (const style of ALLOWED_MAP_STYLES) {
      expect(WIDGET_CONTRACT_PROMPT).toContain(`'${style}'`)
    }
    expect(WIDGET_CONTRACT_PROMPT).toContain('every other id 400s server-side')
  })

  // CHANGED 2026-08-08: this used to assert the prompt says "there is no
  // 3D/rotating-globe rendering path". That claim was FALSE and had to go — a
  // globe.gl/three.js globe works, because textures load as <img> through
  // ctx.image() (the missing piece was a CORS header on the image proxy, not a
  // rendering limitation). The prompt now documents the globe recipe and steers
  // "satellite view of a place" at the flat map, which is a different judgement
  // than "3D is impossible".
  it('offers a real 3D globe path, and still steers "satellite view" at the flat map', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('3D / GLOBE / EARTH VIEW is supported')
    expect(WIDGET_CONTRACT_PROMPT).toContain('globe.gl')
    expect(WIDGET_CONTRACT_PROMPT).toContain('"earth view"')
    expect(WIDGET_CONTRACT_PROMPT).not.toContain('there is no 3D/rotating-globe rendering path')
  })

  it('names hybrid as the style for seeing a specific place, not bare satellite', () => {
    // The transcript's unanswered ask was "activate the full google maps so I can
    // see even the street". Bare 'satellite' has no labels, so at high zoom the
    // viewer cannot tell which street they are looking at.
    expect(WIDGET_CONTRACT_PROMPT).toContain("'hybrid'")
    expect(WIDGET_CONTRACT_PROMPT).toContain('THE DEFAULT CHOICE whenever the user wants to see a specific place')
  })

  it('tells the model to stack the label overlay and cap native zoom on imagery', () => {
    // Aerial imagery no longer necessarily comes from Google — it refuses satellite
    // tiles outright for EEA-billed projects, so those styles fall back to a keyless
    // provider whose tiles are BARE and only photographed to zoom 20. Both facts are
    // invisible from inside the widget, and getting either wrong is a map that
    // renders but cannot be read: unlabelled imagery, or grey "Map data not yet
    // available" placeholders at the zoom a precise location actually opens at.
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.map.labelsUrl()')
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.map.maxNativeZoomFor(')
    expect(WIDGET_CONTRACT_PROMPT).toContain('AERIAL IMAGERY')
  })

  it('tells the model never to claim Google Maps is unavailable', () => {
    // The single most damaging line in the real transcript was "there's no Google
    // Maps connector available and its tiles need a key the sandbox can't attach"
    // — false, and it ended the conversation.
    expect(WIDGET_CONTRACT_PROMPT).toContain('ctx.map serves real Google Maps Platform tiles')
    expect(WIDGET_CONTRACT_PROMPT).toContain('NEVER tell the user that Google Maps is unavailable')
  })

  it('tells the model to verify a data claim instead of asserting a limit from memory', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('CHECK BEFORE YOU CLAIM A LIMIT')
    expect(WIDGET_CONTRACT_PROMPT).toContain('Hand-curated sample data is the LAST rung')
  })

  it('surfaces wikidata as the general-purpose "map every X" source', () => {
    // The gap that made the original request unanswerable: no venue covered
    // structured world facts, so a hand-typed list was the only available answer.
    expect(WIDGET_CONTRACT_PROMPT).toContain('wikidata')
    expect(WIDGET_CONTRACT_PROMPT).toContain('map/list/chart every X')
  })

  it('documents that map tiles are theme-aware and how to repaint an already-mounted map', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('ALREADY light/dark themed')
    expect(WIDGET_CONTRACT_PROMPT).toContain('tiles.setUrl(ctx.map.tileUrl())')
  })

  // CHANGED 2026-08-08: the warning used to be "do not fetch() the tile URL", which
  // was about the CSP. That reason is gone (same-origin fetches are allowed now), but
  // the tile URL still must not be passed through anything — it is a TEMPLATE with
  // literal {z}/{x}/{y} tokens, and ctx.image() percent-encodes them before Leaflet
  // can substitute them. That is the mistake a real build actually shipped.
  it('warns against wrapping the tile template and confirms the map is interactive by default', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('NEVER wrap it in `ctx.image(...)`')
    expect(WIDGET_CONTRACT_PROMPT).toContain('interactive out of the box')
  })

  it('mandates a single requestAnimationFrame re-arm per frame and cites the double-re-arm freeze', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('ANIMATION LOOPS (requestAnimationFrame')
    expect(WIDGET_CONTRACT_PROMPT).toContain('EXACTLY ONCE per frame')
    expect(WIDGET_CONTRACT_PROMPT).toContain('the ONLY re-arm, always the last line')
    expect(WIDGET_CONTRACT_PROMPT).toContain('NEVER call requestAnimationFrame from an early-return branch')
    expect(WIDGET_CONTRACT_PROMPT).toContain('raf = requestAnimationFrame(loop); return }')
    expect(WIDGET_CONTRACT_PROMPT).toContain('2^n')
    expect(WIDGET_CONTRACT_PROMPT).toContain('cancelAnimationFrame it in ctx.onCleanup')
  })

  it('mandates visible loading, empty/connect, and error states — never a blank mount', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('DATA STATES (loading / empty / error — MANDATORY)')
    expect(WIDGET_CONTRACT_PROMPT).toContain('ALL THREE data states')
    expect(WIDGET_CONTRACT_PROMPT).toContain('BEFORE the first \`await\`')
    expect(WIDGET_CONTRACT_PROMPT).toContain('"Connect <venue>" prompt')
    expect(WIDGET_CONTRACT_PROMPT).toContain("render the error's message text in ctx.mount")
    expect(WIDGET_CONTRACT_PROMPT).toContain('a skipped paint is a blank widget')
  })

  it('recommends a charting library per chart type and forbids library-owned network calls', () => {
    expect(WIDGET_CONTRACT_PROMPT).toContain('lightweight-charts')
    expect(WIDGET_CONTRACT_PROMPT).toContain('esm.sh/chart.js')
    expect(WIDGET_CONTRACT_PROMPT).toContain('esm.sh/echarts')
    expect(WIDGET_CONTRACT_PROMPT).toContain('esm.sh/d3')
    expect(WIDGET_CONTRACT_PROMPT).toContain('the library renders; ctx fetches')
    expect(WIDGET_CONTRACT_PROMPT).toContain('registerMap()')
  })

  it('builds deterministic host-side web embeds for explicit web page requests', () => {
    const req = simpleWebEmbedRequest('create a Forex Factory Calendar widget')
    expect(req).toEqual({
      url: 'https://www.forexfactory.com/calendar',
      title: 'Forex Factory Calendar',
      force: true
    })
    expect(buildSimpleWebEmbedCode(req!)).toContain('ctx.embed.web')
    expect(buildSimpleWebEmbedCode(req!)).toContain('https://www.forexfactory.com/calendar')

    expect(simpleWebEmbedRequest('embed https://www.netflix.com/')).toMatchObject({
      url: 'https://www.netflix.com/',
      title: 'netflix.com',
      force: true
    })
    expect(simpleWebEmbedRequest('embed https://example.com/dashboard')).toMatchObject({
      url: 'https://example.com/dashboard',
      title: 'example.com',
      force: true
    })
  })
})

describe('widgetTheme', () => {
  it('returns a dark palette when dark', () => {
    const t = widgetTheme(true)
    expect(t.dark).toBe(true)
    expect(t.colors.background).toBe('#0a0a0a')
    expect(t.colors).toHaveProperty('up')
    expect(t.colors).toHaveProperty('down')
  })

  it('returns a light palette when not dark', () => {
    const t = widgetTheme(false)
    expect(t.dark).toBe(false)
    expect(t.colors.background).toBe('#ffffff')
  })

  it('applies overrides over the mode default, ignoring empty fields', () => {
    const t = widgetTheme(true, { up: '#00ff00', background: '', accent: undefined })
    expect(t.colors.up).toBe('#00ff00') // override wins
    expect(t.colors.background).toBe('#0a0a0a') // empty string ignored -> default
    expect(t.colors.accent).toBe('#3b82f6') // undefined ignored -> default
  })
})

describe('buildGenerationPrompt', () => {
  it('returns just the new request when nothing else is provided', () => {
    expect(buildGenerationPrompt({ prompt: 'a gauge' })).toBe('New request:\na gauge')
  })

  it('renders a capability card per provider (symbols, intervals, capabilities)', () => {
    const out = buildGenerationPrompt({
      prompt: 'p',
      providers: [
        {
          id: 'alpaca',
          name: 'Alpaca',
          connected: true,
          description: 'US equities and crypto.',
          requiresKey: true,
          capabilities: { data: true, account: true, trading: true },
          environments: ['demo', 'live'],
          multiAccount: false,
          spec: {
            symbolFormat: 'plain ticker for equities, BASE/QUOTE for crypto',
            symbolExamples: ['AAPL', 'BTC/USD'],
            intervals: ['1m', '1h', '1d']
          }
        },
        { id: 'oanda', name: 'OANDA', connected: false }
      ]
    })
    expect(out).toContain('Data providers available to this user')
    expect(out).toContain('### alpaca (Alpaca) — CONNECTED')
    expect(out).toContain('symbols: AAPL, BTC/USD (plain ticker for equities, BASE/QUOTE for crypto)')
    expect(out).toContain('intervals: 1m, 1h, 1d')
    expect(out).toContain('can: data, account, trading')
    // A bare card (no spec) still renders and shows the not-connected state.
    expect(out).toContain('### oanda (OANDA) — not connected')
  })

  it('lists reference docs the model can pull via get_venue_doc', () => {
    const out = buildGenerationPrompt({
      prompt: 'an order ticket',
      docIndex: [{ id: 'oanda', name: 'OANDA', paths: ['oanda/OANDA.md', 'oanda/v20/endpoints/Order.md'] }]
    })
    expect(out).toContain('Available reference docs')
    expect(out).toContain('get_venue_doc')
    expect(out).toContain('## oanda (OANDA)')
    expect(out).toContain('- oanda/v20/endpoints/Order.md')
  })

  it('omits the doc index when no venue has any doc paths', () => {
    const out = buildGenerationPrompt({
      prompt: 'p',
      docIndex: [{ id: 'oanda', name: 'OANDA', paths: [] }]
    })
    expect(out).not.toContain('Available reference docs')
    expect(out).toBe('New request:\np')
  })

  it('attaches connected-venue briefs as a separate authoritative section', () => {
    const out = buildGenerationPrompt({
      prompt: 'p',
      providers: [{ id: 'oanda', name: 'OANDA', connected: true, brief: 'Use EUR_USD.' }]
    })
    expect(out).toContain('Connected venue notes (authoritative')
    expect(out).toContain('## oanda (OANDA)\nUse EUR_USD.')
  })

  it('numbers prior prompts oldest-first', () => {
    const out = buildGenerationPrompt({
      prompt: 'p',
      history: [{ prompt: 'first' }, { prompt: 'second' }]
    })
    expect(out).toContain('Earlier prompts for this widget (most recent last):')
    expect(out).toContain('1. first')
    expect(out).toContain('2. second')
  })

  it('includes the previous code with modify instructions', () => {
    const out = buildGenerationPrompt({ prompt: 'p', previousCode: 'export function render(){}' })
    expect(out).toContain('Here is the current widget code.')
    expect(out).toContain('export function render(){}')
  })

  it('orders sections providers → history → previousCode → request, separated by ---', () => {
    const out = buildGenerationPrompt({
      prompt: 'final',
      providers: [{ id: 'oanda', name: 'OANDA', connected: true }],
      history: [{ prompt: 'older' }],
      previousCode: 'CODE'
    })
    const sections = out.split(SEP)
    expect(sections).toHaveLength(4)
    expect(sections[0]).toContain('Data providers')
    expect(sections[1]).toContain('Earlier prompts')
    expect(sections[2]).toContain('CODE')
    expect(sections[3]).toBe('New request:\nfinal')
  })

  it('omits empty sections (no providers/history/previousCode)', () => {
    const out = buildGenerationPrompt({ prompt: 'p', providers: [], history: [] })
    expect(out.split(SEP)).toHaveLength(1)
  })
})

describe('lintWidgetCode', () => {
  const providers = [
    { id: 'binance', name: 'Binance', connected: true },
    { id: 'oanda', name: 'OANDA', connected: false }
  ]

  // Snippets include a render export so these cases isolate the provider lint.
  const r = (body: string) => `export async function render(ctx){ ${body} }`

  it('passes code that targets a known provider', () => {
    expect(lintWidgetCode(r("ctx.data.history({ symbol: 'BTCUSDT', provider: 'binance' })"), providers)).toEqual([])
  })

  it('allows a known-but-not-connected provider (graceful "Connect X")', () => {
    expect(lintWidgetCode(r("ctx.data.history({ provider: 'oanda' })"), providers)).toEqual([])
  })

  it('flags a provider with no adapter and lists the available ids', () => {
    const issues = lintWidgetCode(r("ctx.data.history({ provider: 'coinbase' })"), providers)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("'coinbase'")
    expect(issues[0]).toContain('binance, oanda')
  })

  it('no-ops without providers or without any provider reference', () => {
    expect(lintWidgetCode(r("ctx.data.history({ provider: 'coinbase' })"), [])).toEqual([])
    expect(lintWidgetCode(r("ctx.data.history({ symbol: 'BTCUSDT' })"), providers)).toEqual([])
  })

  it('flags code with no render export (the most common hard-fail)', () => {
    const issues = lintWidgetCode("ctx.data.history({ provider: 'binance' })", providers)
    expect(issues.some((i) => i.includes('render'))).toBe(true)
  })

  it('accepts every export form of render', () => {
    expect(lintWidgetCode('export function render(ctx){}', providers)).toEqual([])
    expect(lintWidgetCode('export const render = (ctx) => {}', providers)).toEqual([])
    expect(lintWidgetCode('const render = (ctx) => {}; export { render }', providers)).toEqual([])
  })

  it('flags prose that would be imported as widget JavaScript', () => {
    const issues = lintWidgetCode([
      "I don't have enough account context.",
      'export async function render(ctx) { ctx.mount.textContent = "OANDA Instruments" }'
    ].join('\n'), providers)

    expect(issues.some((i) => i.includes('not valid JavaScript'))).toBe(true)
    expect(issues.some((i) => i.includes("identifier 'don'"))).toBe(true)
  })

  it('flags invalid JavaScript inside an exported render function', () => {
    const issues = lintWidgetCode("export async function render(ctx) { ctx.mount.textContent = 'We don't'; }", providers)

    expect(issues.some((i) => i.includes('not valid JavaScript'))).toBe(true)
  })

  // The parse lint feeds the module to a SCRIPT parser after blanking its imports. The
  // old line-anchored regex only saw a single-line `import … from`, so the shapes a
  // multi-file widget is wired with parsed as garbage and a working tree was reported as
  // "not valid JavaScript" — red chip, bogus finding in the next turn's context.
  it('accepts the import shapes a multi-file widget is wired with', () => {
    const lib = { path: 'lib/x.js', code: 'export const x = 1\nexport function fmt(v){ return String(v) }' }
    const entries = [
      "import {\n  x,\n  fmt\n} from './lib/x.js'\nexport async function render(ctx){ ctx.mount.textContent = fmt(x) }",
      "import { x } from './lib/x.js';\nexport { fmt } from './lib/x.js'\nexport async function render(ctx){ ctx.mount.textContent = String(x) }",
      "export * from './lib/x.js'\nimport * as lib from './lib/x.js'\nexport async function render(ctx){ ctx.mount.textContent = lib.fmt(lib.x) }",
      "import './lib/x.js'\nexport async function render(ctx){ ctx.mount.textContent = 'side effect' }"
    ]
    for (const code of entries) {
      const files = [{ path: 'index.js', code }, lib]
      expect(lintWidgetCode(code, providers, files).filter((i) => i.includes('not valid JavaScript'))).toEqual([])
    }
  })

  it('still parses a dynamic CDN import and still catches a real parse error next to an import', () => {
    const ok = "export async function render(ctx){ const { createChart } = await import('https://esm.sh/lightweight-charts@4'); createChart(ctx.mount) }"
    expect(lintWidgetCode(ok, providers).filter((i) => i.includes('not valid JavaScript'))).toEqual([])
    const bad = "import { x } from './lib/x.js'\nexport async function render(ctx) { ctx.mount.textContent = 'We don't'; }"
    expect(lintWidgetCode(bad, providers).some((i) => i.includes('not valid JavaScript'))).toBe(true)
  })

  it('reports a cross-file import with no file behind it, in the words the runtime would use', () => {
    const code = "import { x } from './lib/sunMoon.js'\nexport async function render(ctx){ ctx.mount.textContent = x }"
    const issues = lintWidgetCode(code, providers, [{ path: 'index.js', code }, { path: 'lib/other.js', code: 'export const y = 1' }])
    expect(issues.some((i) => i.includes('there is no lib/sunMoon.js'))).toBe(true)
  })

  it('flags a raw external image src and points the fix at ctx.image()', () => {
    const issues = lintWidgetCode(r('img.src = "https://photos.example.com/cat.jpg"'), providers)
    expect(issues.some((i) => i.includes('ctx.image'))).toBe(true)
  })

  it('does not flag an image src already routed through ctx.image()', () => {
    const issues = lintWidgetCode(r('img.src = ctx.image(url)'), providers)
    expect(issues.some((i) => i.includes('ctx.image'))).toBe(false)
  })

  it('flags a raw external video src and points the fix at ctx.video()', () => {
    const issues = lintWidgetCode(r('videoEl.src = "https://cdn.example.com/clip.mp4"'), providers)
    expect(issues.some((i) => i.includes('ctx.video'))).toBe(true)
  })

  it('does not flag a video src already routed through ctx.video()', () => {
    const issues = lintWidgetCode(r('videoEl.src = ctx.video(url)'), providers)
    expect(issues.some((i) => i.includes('ctx.video'))).toBe(false)
  })

  it('flags a direct fetch() and points the fix at every ctx escape hatch, including maps', () => {
    // A model that reaches for fetch() could have been after venue data, a public
    // API, an image, a video, OR a map tile (the exact bug that shipped a blank
    // map — see ctx.map.tileUrl() in widgetPrompt.ts) — the repair message must
    // name all of them, not just the two that existed when this check was added.
    const issues = lintWidgetCode(r('const res = await fetch(ctx.map.tileUrl())'), providers)
    expect(issues.some((i) => i.includes('fetch()'))).toBe(true)
    const issue = issues.find((i) => i.includes('fetch()'))!
    expect(issue).toContain('ctx.data.http')
    expect(issue).toContain('ctx.image(url)')
    expect(issue).toContain('ctx.video(url)')
    expect(issue).toContain('ctx.map.tileUrl()')
    expect(issue).toContain('L.tileLayer()')
  })

  it('flags a hard-coded tile host and points the fix at ctx.map.tileUrl()', () => {
    const issues = lintWidgetCode(r("L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png').addTo(map)"), providers)
    expect(issues.some((i) => i.includes('ctx.map.tileUrl()'))).toBe(true)
  })

  it('does not flag the blessed ctx.map.tileUrl() tile layer', () => {
    const issues = lintWidgetCode(r('L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution }).addTo(map)'), providers)
    expect(issues.some((i) => i.includes('L.tileLayer(...) or registerMap') || i.includes('img-src CSP has no allowance'))).toBe(false)
  })

  // CHANGED 2026-08-08: a vector map is no longer structurally impossible. It was,
  // while connect-src was 'none' (the library fetches its style JSON and every tile
  // itself); now that connect-src allows our own origin, MapLibre renders fine over
  // ctx.map's raster tiles — which is how a widget offers a TILTED/rotated view that
  // Leaflet cannot do. What is still broken, and still flagged, is a FOREIGN style URL.
  it('flags a vector map pointed at a third-party style host', () => {
    const issues = lintWidgetCode(r("new mapboxgl.Map({ container: el, style: 'mapbox://styles/mapbox/streets-v12' })"), providers)
    expect(issues.some((i) => i.includes('third-party style'))).toBe(true)
  })

  it('does not flag a vector map built on an inline style over our own tiles', () => {
    const code = r("new maplibregl.Map({ container: el, style: { version: 8, sources: { base: { type: 'raster', tiles: [ctx.map.tileUrl('hybrid')] } }, layers: [] }, pitch: 60 })")
    expect(lintWidgetCode(code, providers).some((i) => i.includes('third-party style'))).toBe(false)
  })

  it('flags a Leaflet map built without its stylesheet — the blank-box failure', () => {
    // Mounts, pans and zooms perfectly while rendering nothing. Cost a full billed
    // repair round in a real build, misdiagnosed as a tile problem.
    const issues = lintWidgetCode(r("const map = L.map(div).setView([0,0], 2)"), providers)
    expect(issues.some((i) => i.includes('leaflet.css'))).toBe(true)
  })

  it('flags browser storage in any frontend file and points at ctx.store', () => {
    const files = [
      { path: 'index.js', code: "import { best } from './lib/save.js'\nexport async function render(ctx){ ctx.root.textContent = best() }" },
      { path: 'lib/save.js', code: "export function best(){ try { return Number(localStorage.getItem('best')) } catch { return 0 } }" }
    ]
    const issues = lintWidgetCode(files[0]!.code, providers, files)
    const finding = issues.find((i) => i.includes('localStorage'))
    expect(finding).toContain('ctx.store')
    expect(lintWidgetCode(r("await ctx.store.put('best', 3)"), providers).some((i) => i.includes('localStorage'))).toBe(false)
  })

  it('flags a tile template wrapped in ctx.image() — the workaround a model invents', () => {
    const issues = lintWidgetCode(r("L.tileLayer(ctx.image('https://a.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png'))"), providers)
    expect(issues.some((i) => i.includes('percent-encodes'))).toBe(true)
  })
})

describe('buildRepairPrompt', () => {
  it('lists the issues and restates the original request', () => {
    const out = buildRepairPrompt('a BTC chart', ["Code targets provider 'coinbase'…"])
    expect(out).toContain("Code targets provider 'coinbase'")
    expect(out).toContain('a BTC chart')
    expect(out).toContain('Fix ONLY these problems')
  })
})

// The parse lint blanks static imports before handing the module to a script parser. It
// must remove ONLY real declarations: importsOf reports the first string literal after an
// `import`/`export` keyword at brace depth 0, which for `export function render(){…}` is a
// literal in a LATER statement — stripping from the keyword to there swallowed the whole
// function and made ordinary widgets report "not valid JavaScript".
describe('lintWidgetCode — the import-stripping pass never eats real code', () => {
  const providers: never[] = []

  it('leaves a widget whose exported render is followed by a string literal alone', () => {
    const code = [
      'export async function render(ctx) {',
      "  ctx.mount.textContent = 'hi'",
      '}',
      "const COLORS = ['#fff', '#000']"
    ].join('\n')
    expect(lintWidgetCode(code, providers).filter((i) => i.includes('not valid JavaScript'))).toEqual([])
  })

  it('leaves an arrow-export widget followed by a `from` identifier alone', () => {
    const code = "export const render = async (ctx) => { ctx.mount.textContent = 'x' }\nconst from = 'y'\n"
    expect(lintWidgetCode(code, providers).filter((i) => i.includes('not valid JavaScript'))).toEqual([])
  })

  it('still strips the declarations it is there for', () => {
    const code = [
      "import { a } from './lib/a.js'",
      "import * as ns from './lib/b.js'",
      "export { c } from './lib/c.js'",
      "export * from './lib/d.js'",
      "import './lib/side.js'",
      'export async function render(ctx) {',
      "  ctx.mount.textContent = String(a) + ns.x + '#fff'",
      '}'
    ].join('\n')
    const files = [
      { path: 'index.js', code },
      { path: 'lib/a.js', code: 'export const a = 1' },
      { path: 'lib/b.js', code: 'export const x = 2' },
      { path: 'lib/c.js', code: 'export const c = 3' },
      { path: 'lib/d.js', code: 'export const d = 4' },
      { path: 'lib/side.js', code: 'globalThis.side = 1' }
    ]
    expect(lintWidgetCode(code, providers, files)).toEqual([])
  })
})

// A helper file is part of the widget: what it does has to reach the same checks, or the
// verifier reports a build clean while the sandbox blocks it at runtime.
describe('lintWidgetCode — the whole tree is inspected, not just the entry', () => {
  const entry = "import { load } from './lib/net.js'\nexport async function render(ctx){ ctx.mount.textContent = await load() }"

  it('flags a raw fetch() that lives in a helper module', () => {
    const files = [
      { path: 'index.js', code: entry },
      { path: 'lib/net.js', code: "export async function load(){ const r = await fetch('https://api.example.com/v1'); return r.text() }" }
    ]
    const issues = lintWidgetCode(entry, [], files)
    expect(issues.some((i) => i.includes('against an external host'))).toBe(true)
  })

  it('flags an unknown provider referenced only in a helper module', () => {
    const files = [
      { path: 'index.js', code: entry },
      { path: 'lib/net.js', code: "export const load = (ctx) => ctx.data.history({ provider: 'nosuchvenue' })" }
    ]
    const issues = lintWidgetCode(entry, [{ id: 'binance', label: 'Binance' } as never], files)
    expect(issues.some((i) => i.includes("provider 'nosuchvenue'"))).toBe(true)
  })

  it('names the file a syntax error is in', () => {
    const files = [
      { path: 'index.js', code: entry },
      { path: 'lib/net.js', code: "export function load(){ return 'we don't' }" }
    ]
    const issues = lintWidgetCode(entry, [], files)
    expect(issues.some((i) => i.startsWith('lib/net.js is not valid JavaScript'))).toBe(true)
  })

  it('keeps the render-export check on the ENTRY — a render() in a helper is not an entry point', () => {
    const files = [
      { path: 'index.js', code: "import './lib/ui.js'\nexport const x = 1" },
      { path: 'lib/ui.js', code: 'export async function render(ctx){}' }
    ]
    const issues = lintWidgetCode(files[0]!.code, [], files)
    expect(issues.some((i) => i.includes('no `render` export'))).toBe(true)
  })

  it('catches a dangling import in a ONE-file tree — the exact state the bug report describes', () => {
    const code = "import { label } from './lib/sunMoon.js'\nexport async function render(ctx){ ctx.mount.textContent = label() }"
    const issues = lintWidgetCode(code, [], [{ path: 'index.js', code }])
    expect(issues.some((i) => i.includes('there is no lib/sunMoon.js'))).toBe(true)
  })
})

describe('widget theming', () => {
  const theme = (accent: ThemeDef['accent'], widgetAccent: string | null = null) =>
    ({ accent, surfaces: { bg: null, border: null }, text: { body: null }, widgets: { accent: widgetAccent, up: null, down: null, grid: null, bg: null, text: null } }) as unknown as ThemeDef

  it('widget accent falls back to the app accent, but an explicit widget accent wins', () => {
    expect(widgetColorsFor(theme({ type: 'palette', name: 'teal' }), false).accent).toBe('#14b8a6')
    expect(widgetColorsFor(theme({ type: 'custom', hex: '#123456' }), true).accent).toBe('#123456')
    expect(widgetColorsFor(theme({ type: 'palette', name: 'teal' }, '#ff0000'), false).accent).toBe('#ff0000')
  })

  it('flags hard-coded, off-theme styling and passes themed code', () => {
    expect(detectUnthemedStyling("root.style.cssText = 'background:#fff;color:#111'")).toBe(true)
    expect(detectUnthemedStyling("const c = ['#111111','#222222','#333333','#444444','#555555','#666666']")).toBe(true)
    expect(detectUnthemedStyling("el.style.background = 'var(--nexow-surface)'; x = '#fff'")).toBe(false)
    expect(detectUnthemedStyling('chart.applyOptions({ layout: { background: { color: ctx.theme.colors.background } } })')).toBe(false)
    expect(detectUnthemedStyling(WIDGET_STARTER_TEMPLATE)).toBe(false)
    expect(lintWidgetCode("export async function render(ctx){ ctx.mount.style.background = 'white' }").some((i) => i.includes('--nexow-text'))).toBe(true)
  })
})
