// @vitest-environment node
//
// Pure-logic tests for app/connections/scanWidgetCode.ts: the static heuristics
// that flag generated widget code doomed to fail under the sandbox CSP (direct
// network calls, a raw external image src) or that touch a cross-player /
// consent-gated surface — ctx.usage.record, the public-widget ctx.room board,
// and ctx.wallet proposals — which drive the header disclosure badge. No Nuxt
// environment needed — the `~` alias still resolves (see vitest.config.ts).

import { describe, it, expect } from 'vitest'
import {
  detectBlockedStylesheetHost,
  detectBrowserStorage,
  detectDirectNetworkCalls,
  detectHtmlImportedFromPreact,
  detectHardcodedMapAssetUrl,
  detectLeafletWithoutStylesheet,
  detectRawExternalImageSrc,
  detectRawExternalVideoSrc,
  detectTileTemplateThroughImageProxy,
  detectVectorMapLibraryUsage,
  detectsRoomUsage,
  detectsUsageRecording,
  detectsWalletUsage,
  scanWidgetCode
} from '~/connections/scanWidgetCode'

describe('detectDirectNetworkCalls', () => {
  it('flags fetch/XHR/WebSocket/EventSource/sendBeacon', () => {
    expect(detectDirectNetworkCalls("fetch('https://api.example.com')")).toEqual(['fetch()'])
    expect(detectDirectNetworkCalls('new WebSocket(url)')).toEqual(['WebSocket()'])
    expect(detectDirectNetworkCalls('navigator.sendBeacon(url, data)')).toEqual(['navigator.sendBeacon()'])
  })

  it('ignores a CDN import() and clean code', () => {
    expect(detectDirectNetworkCalls("await import('https://esm.sh/lightweight-charts@4')")).toEqual([])
    expect(detectDirectNetworkCalls('ctx.data.history({ provider: "binance" })')).toEqual([])
    expect(detectDirectNetworkCalls('')).toEqual([])
  })

  it('allows a same-origin fetch of our OWN fetchable proxy URLs', () => {
    // connect-src allows the app's own origin, so reading image BYTES (a canvas
    // composite, a WebGL texture upload) works and must not cost a repair round.
    expect(detectDirectNetworkCalls('const blob = await fetch(ctx.image(url)).then(r => r.blob())')).toEqual([])
    expect(detectDirectNetworkCalls('await fetch(ctx.map.streetViewUrl({ lat, lng }))')).toEqual([])
    // ...but an external host is still a defect, even in the same module.
    expect(detectDirectNetworkCalls("fetch(ctx.image(u)); fetch('https://api.example.com')")).toEqual(['fetch()'])
  })

  it('still flags a fetch of ctx.map.tileUrl() — it is a TEMPLATE, not a URL', () => {
    // Same-origin, so no longer a CSP problem, but still a real defect: the literal
    // {z}/{x}/{y} tokens are never substituted, so the tile route is asked for zoom
    // level "{z}" and always 400s.
    expect(detectDirectNetworkCalls('await fetch(ctx.map.tileUrl())')).toEqual(['fetch()'])
  })
})

describe('scanWidgetCode', () => {
  it('caches an empty, null, or undefined source instead of scanning it again', () => {
    const empty = scanWidgetCode('')
    expect(empty).toEqual({ venueIds: [], openApis: [], custom: null })
    expect(scanWidgetCode('')).toBe(empty)
    expect(scanWidgetCode(null)).toBe(empty)
    expect(scanWidgetCode(undefined)).toBe(empty)
  })

  it('collects explicit provider literals', () => {
    const out = scanWidgetCode("ctx.data.history({ provider: 'binance' }); ctx.data.query({ provider: 'clickhouse' })")
    expect(out.venueIds).toEqual(['binance', 'clickhouse'])
    expect(out.custom).toBeNull()
  })

  it('flags a custom fetch and names its non-CDN host once', () => {
    const out = scanWidgetCode("fetch('https://api.example.com/x'); fetch('https://api.example.com/y')")
    expect(out.custom).toEqual({ hosts: ['api.example.com'] })
  })

  it('does not attribute a module CDN host as a custom data source', () => {
    const out = scanWidgetCode("fetch('https://esm.sh/pkg'); fetch('https://api.example.com')")
    expect(out.custom?.hosts).toEqual(['api.example.com'])
  })

  // PUBLIC APIS. ctx.data.http() needs no venue, no key and no connection row, so a
  // widget built entirely on open data used to report no data sources whatsoever —
  // the Wires tab said "nothing wired up" about a widget that is nothing but wiring.
  it('names the public API hosts read through ctx.data.http()', () => {
    const out = scanWidgetCode(
      "const BASE = 'https://api.frankfurter.app'\nconst r = await ctx.data.http({ url: `${BASE}/latest?from=${cur}` })"
    )
    expect(out.openApis.map((a) => a.host)).toEqual(['api.frankfurter.app'])
    // Not a raw fetch — it goes through our own proxy, so it is not the blocked kind.
    expect(out.custom).toBeNull()
  })

  it('covers ctx.data.asset() and lists each host once', () => {
    const out = scanWidgetCode(
      "await ctx.data.asset({ url: 'https://cdn.data.gov/a.csv' }); await ctx.data.asset({ url: 'https://cdn.data.gov/b.csv' })"
    )
    expect(out.openApis).toEqual([{ host: 'cdn.data.gov', url: 'https://cdn.data.gov/a.csv' }])
  })

  it('does not list a module CDN or an allowed asset host as a public API', () => {
    const out = scanWidgetCode(
      "import x from 'https://esm.sh/htm'\nel.src = 'https://fonts.gstatic.com/f.woff2'\nawait ctx.data.http({ url: 'https://api.example.com/v1' })"
    )
    expect(out.openApis.map((a) => a.host)).toEqual(['api.example.com'])
  })

  // The model routinely echoes the prompt's "never fetch X directly" rule back as a
  // comment beside the correct code; a host it was warned OFF is not a data source.
  it('ignores a URL that only appears in a comment', () => {
    const out = scanWidgetCode(
      "// never call https://tile.openstreetmap.org directly\nawait ctx.data.http({ url: 'https://api.example.com' })"
    )
    expect(out.openApis.map((a) => a.host)).toEqual(['api.example.com'])
  })

  it('lists nothing when the widget never calls the open proxy', () => {
    expect(scanWidgetCode("const doc = 'https://api.example.com'").openApis).toEqual([])
  })
})

describe('detectRawExternalImageSrc', () => {
  it('flags a literal external URL in a src attribute', () => {
    expect(detectRawExternalImageSrc('el.innerHTML = \'<img src="https://photos.example.com/cat.jpg">\'')).toBe(true)
  })

  it('flags a literal external URL assigned to .src', () => {
    expect(detectRawExternalImageSrc("img.src = 'https://photos.example.com/cat.jpg'")).toBe(true)
  })

  it('does not flag ctx.image(url) usage', () => {
    expect(detectRawExternalImageSrc('img.src = ctx.image(url)')).toBe(false)
    expect(detectRawExternalImageSrc('el.innerHTML = `<img src="${ctx.image(url)}">`')).toBe(false)
  })

  it('does not flag data:/blob: URLs', () => {
    expect(detectRawExternalImageSrc('img.src = "data:image/png;base64,AAAA"')).toBe(false)
    expect(detectRawExternalImageSrc('img.src = blobUrl')).toBe(false)
  })

  it('does not flag a host already allowed in img-src', () => {
    expect(detectRawExternalImageSrc('img.src = "https://fonts.gstatic.com/x.woff2"')).toBe(false)
  })

  it('is false for empty code', () => {
    expect(detectRawExternalImageSrc('')).toBe(false)
  })
})

describe('detectRawExternalVideoSrc', () => {
  it('flags a literal external URL in a <video>/<source> src attribute', () => {
    expect(detectRawExternalVideoSrc('el.innerHTML = \'<video src="https://cdn.example.com/clip.mp4">\'')).toBe(true)
    expect(detectRawExternalVideoSrc('el.innerHTML = \'<source src="https://cdn.example.com/clip.webm">\'')).toBe(true)
  })

  it('flags a literal external URL assigned to a video/player-named .src', () => {
    expect(detectRawExternalVideoSrc("videoEl.src = 'https://cdn.example.com/clip.mp4'")).toBe(true)
    expect(detectRawExternalVideoSrc("player.src = 'https://cdn.example.com/clip.mp4'")).toBe(true)
  })

  it('does not flag ctx.video(url) usage', () => {
    expect(detectRawExternalVideoSrc('videoEl.src = ctx.video(url)')).toBe(false)
    expect(detectRawExternalVideoSrc('el.innerHTML = `<video src="${ctx.video(url)}">`')).toBe(false)
  })

  it('does not flag an unrelated .src assignment (e.g. an <img>)', () => {
    expect(detectRawExternalVideoSrc("img.src = 'https://photos.example.com/cat.jpg'")).toBe(false)
  })

  it('does not flag data:/blob: URLs or a host already allowed in media-src', () => {
    expect(detectRawExternalVideoSrc('videoEl.src = "data:video/mp4;base64,AAAA"')).toBe(false)
    expect(detectRawExternalVideoSrc('el.innerHTML = \'<video src="https://esm.sh/x.mp4">\'')).toBe(false)
  })

  it('is false for empty code', () => {
    expect(detectRawExternalVideoSrc('')).toBe(false)
  })
})

describe('detectHardcodedMapAssetUrl', () => {
  it('flags a hard-coded tile host handed to L.tileLayer', () => {
    expect(detectHardcodedMapAssetUrl("L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png').addTo(map)")).toBe(true)
    expect(detectHardcodedMapAssetUrl('const t = L.tileLayer("https://api.mapbox.com/styles/v1/{z}/{x}/{y}", opts)')).toBe(true)
  })

  it('flags a GeoJSON URL string handed to registerMap instead of a parsed object', () => {
    expect(detectHardcodedMapAssetUrl("echarts.registerMap('world', 'https://cdn.example.com/world.geo.json')")).toBe(true)
  })

  it('does not flag the blessed ctx.map.tileUrl() pattern', () => {
    expect(detectHardcodedMapAssetUrl('L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution }).addTo(map)')).toBe(false)
  })

  it('does not flag registerMap with an already-parsed GeoJSON object', () => {
    expect(detectHardcodedMapAssetUrl("echarts.registerMap('world', geoJson)")).toBe(false)
  })

  it('is false for empty or unrelated code', () => {
    expect(detectHardcodedMapAssetUrl('')).toBe(false)
    expect(detectHardcodedMapAssetUrl('ctx.data.history({ provider: "binance" })')).toBe(false)
  })

  it('does not false-positive on a comment echoing the forbidden pattern next to CORRECT code', () => {
    // The system prompt tells the model, almost verbatim, "NEVER write
    // L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png')" — a model
    // that explains itself commonly echoes that exact string back as a
    // "don't do X" comment right next to the correct call. That comment alone
    // must never trip the detector on code that never actually made the call.
    const code = [
      "// Don't hard-code a tile host like L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png') — use ctx.map instead.",
      'const tiles = L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution }).addTo(map);'
    ].join('\n')
    expect(detectHardcodedMapAssetUrl(code)).toBe(false)
  })

  it('does not false-positive on a block comment with the same warning', () => {
    const code = [
      '/* Avoid: echarts.registerMap("world", "https://cdn.example.com/world.geo.json") */',
      'echarts.registerMap("world", geoJson);'
    ].join('\n')
    expect(detectHardcodedMapAssetUrl(code)).toBe(false)
  })

  it('still flags the real call when it sits right after an unrelated comment', () => {
    const code = [
      '// fetch the world outline once and cache it',
      "L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png').addTo(map);"
    ].join('\n')
    expect(detectHardcodedMapAssetUrl(code)).toBe(true)
  })

  it('does not corrupt a URL string containing a double-slash while stripping comments', () => {
    // A naive `//`-based comment stripper would treat the `//` inside the URL
    // string itself as a comment start and eat the rest of the (offending) line.
    expect(detectHardcodedMapAssetUrl("L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png').addTo(map)")).toBe(true)
  })
})

describe('detectVectorMapLibraryUsage', () => {
  it('flags a Mapbox GL / MapLibre GL map pointed at a third-party style host', () => {
    expect(detectVectorMapLibraryUsage("new mapboxgl.Map({ container: el, style: 'mapbox://styles/mapbox/streets-v12' })")).toBe(true)
    expect(detectVectorMapLibraryUsage("new maplibregl.Map({ container: el, style: 'https://demotiles.maplibre.org/style.json' })")).toBe(true)
  })

  it('allows a vector map built on an INLINE style over our own tiles', () => {
    // This works now: connect-src allows the app's own origin, so MapLibre can fetch
    // its raster tiles from ctx.map.tileUrl(). It is how a widget offers a tilted /
    // rotated view, which Leaflet cannot do.
    const code = "new maplibregl.Map({ container: el, style: { version: 8, sources: { base: { type: 'raster', tiles: [ctx.map.tileUrl('hybrid')] } }, layers: [] }, pitch: 60 })"
    expect(detectVectorMapLibraryUsage(code)).toBe(false)
  })

  it('does not flag Leaflet or unrelated code', () => {
    expect(detectVectorMapLibraryUsage('L.map(mapDiv).setView([lat, lng], zoom)')).toBe(false)
    expect(detectVectorMapLibraryUsage('')).toBe(false)
  })

  it('does not false-positive on a comment warning against a foreign mapboxgl style', () => {
    const code = [
      "// Do NOT point maplibregl at style: 'https://demotiles.maplibre.org/style.json' — it is blocked.",
      'const map = L.map(mapDiv).setView([lat, lng], zoom);'
    ].join('\n')
    expect(detectVectorMapLibraryUsage(code)).toBe(false)
  })
})

describe('detectTileTemplateThroughImageProxy', () => {
  it('flags a tile template wrapped in ctx.image()', () => {
    // The workaround a model invents once it knows ctx.image() bypasses img-src but
    // has not connected that ctx.map.tileUrl() exists. ctx.image() percent-encodes its
    // argument immediately, so the {z} tokens never reach Leaflet's substitution.
    expect(detectTileTemplateThroughImageProxy(
      "L.tileLayer(ctx.image('https://a.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png'))"
    )).toBe(true)
    expect(detectTileTemplateThroughImageProxy(
      'const url = ctx.image(base + "/{z}/{x}/{y}.png");'
    )).toBe(true)
  })

  it('does not flag a correct tile layer or an ordinary ctx.image() call', () => {
    expect(detectTileTemplateThroughImageProxy('L.tileLayer(ctx.map.tileUrl(), { attribution: ctx.map.attribution })')).toBe(false)
    expect(detectTileTemplateThroughImageProxy("img.src = ctx.image(row.photoUrl)")).toBe(false)
    expect(detectTileTemplateThroughImageProxy('')).toBe(false)
  })

  it('does not false-positive on a comment describing the mistake', () => {
    const code = [
      "// Never write ctx.image('https://host/{z}/{x}/{y}.png') — tiles have their own capability.",
      'const tiles = L.tileLayer(ctx.map.tileUrl());'
    ].join('\n')
    expect(detectTileTemplateThroughImageProxy(code)).toBe(false)
  })
})

describe('detectHtmlImportedFromPreact', () => {
  it('flags `html` imported from preact or react', () => {
    // Neither exports it — the module dies on load and the tile stays blank.
    expect(detectHtmlImportedFromPreact("import { html, render } from 'https://esm.sh/preact@10.19.3/compat'")).toBe(true)
    expect(detectHtmlImportedFromPreact("import { html } from 'https://esm.sh/preact'")).toBe(true)
    expect(detectHtmlImportedFromPreact("import { useState, html } from 'https://esm.sh/react@18'")).toBe(true)
  })

  it('does not flag htm, which actually exports it', () => {
    expect(detectHtmlImportedFromPreact("import { html } from 'https://esm.sh/htm/preact'")).toBe(false)
    expect(detectHtmlImportedFromPreact("import { render } from 'https://esm.sh/preact'")).toBe(false)
    expect(detectHtmlImportedFromPreact('')).toBe(false)
  })
})

describe('detectBrowserStorage', () => {
  it('flags every way a model reaches for browser storage', () => {
    // The sandbox is an opaque origin: each of these throws, and a try/catch hides it.
    expect(detectBrowserStorage("try { localStorage.setItem('best', s) } catch {}")).toEqual(['localStorage'])
    expect(detectBrowserStorage("const v = window.localStorage.getItem('k')")).toEqual(['localStorage'])
    expect(detectBrowserStorage("const ls = window.localStorage; ls.getItem('k')")).toEqual(['localStorage'])
    expect(detectBrowserStorage("const ls = self['localStorage']")).toEqual(['localStorage'])
    expect(detectBrowserStorage("sessionStorage['draft'] = t; const req = indexedDB.open('x', 1)")).toEqual(['sessionStorage', 'indexedDB'])
  })

  it('does not flag ctx.store, look-alike names, comments or prose', () => {
    expect(detectBrowserStorage("await ctx.store.put('k', v)")).toEqual([])
    expect(detectBrowserStorage('const myLocalStorage = {}; myLocalStorage.get()')).toEqual([])
    expect(detectBrowserStorage("// was localStorage.getItem('k')\nawait ctx.store.get('k')")).toEqual([])
    expect(detectBrowserStorage("el.textContent = 'not saved in localStorage'")).toEqual([])
    expect(detectBrowserStorage('')).toEqual([])
  })
})

describe('detectBlockedStylesheetHost', () => {
  it('flags a Google Fonts stylesheet, in either form', () => {
    // The reflex of every front-end developer, and the one thing style-src cannot
    // allow: fonts.gstatic.com (the font files) is allowed, fonts.googleapis.com (the
    // stylesheet) is not — so the widget renders fine and logs a CSP error.
    expect(detectBlockedStylesheetHost(
      `root.innerHTML = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter&display=swap">'`
    )).toBe(true)
    expect(detectBlockedStylesheetHost(
      "const l = document.createElement('link'); l.rel = 'stylesheet';"
      + " l.href = 'https://fonts.googleapis.com/css2?family=Inter'; document.head.appendChild(l);"
    )).toBe(true)
    expect(detectBlockedStylesheetHost("style.textContent = \"@import url('https://fonts.googleapis.com/css2?family=Inter');\"")).toBe(true)
  })

  it('flags any other non-CDN stylesheet host', () => {
    expect(detectBlockedStylesheetHost(
      `el.innerHTML = '<link rel="stylesheet" href="https://cdn.example.com/theme.css">'`
    )).toBe(true)
    expect(detectBlockedStylesheetHost("link.href = 'https://example.org/assets/app.css'")).toBe(true)
  })

  it('does not flag a stylesheet from the module CDN the library came from', () => {
    expect(detectBlockedStylesheetHost(
      "link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';"
    )).toBe(false)
    expect(detectBlockedStylesheetHost(
      `root.innerHTML = '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css">'`
    )).toBe(false)
  })

  it('does not flag an ordinary outbound link', () => {
    // A navigation is not a resource load — flagging every <a href> would make the
    // rule useless in exactly the widgets (readers, feeds) that link out constantly.
    expect(detectBlockedStylesheetHost(
      `row.innerHTML = '<a href="https://news.ycombinator.com/item?id=1" target="_blank">read</a>'`
    )).toBe(false)
    expect(detectBlockedStylesheetHost('ctx.data.feed({ provider: "hackernews" })')).toBe(false)
    expect(detectBlockedStylesheetHost('')).toBe(false)
  })
})

describe('detectLeafletWithoutStylesheet', () => {
  it('flags a Leaflet map built without leaflet.css', () => {
    // Mounts, pans and zooms perfectly while rendering a blank box — that stylesheet
    // is what positions the tile layer.
    const code = [
      "const L = (await import('https://esm.sh/leaflet@1.9.4')).default;",
      'const map = L.map(div).setView([0, 0], 2);'
    ].join('\n')
    expect(detectLeafletWithoutStylesheet(code)).toBe(true)
  })

  it('does not flag a map that loads the stylesheet', () => {
    const code = [
      "const L = (await import('https://esm.sh/leaflet@1.9.4')).default;",
      "const link = document.createElement('link');",
      "link.rel = 'stylesheet'; link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';",
      'document.head.appendChild(link);',
      'const map = L.map(div).setView([0, 0], 2);'
    ].join('\n')
    expect(detectLeafletWithoutStylesheet(code)).toBe(false)
  })

  it('does not flag code that never builds a Leaflet map', () => {
    expect(detectLeafletWithoutStylesheet('ctx.data.history({ provider: "binance" })')).toBe(false)
    expect(detectLeafletWithoutStylesheet('')).toBe(false)
  })
})

describe('detectsUsageRecording', () => {
  it('flags a ctx.usage.record( call, with or without spacing', () => {
    expect(detectsUsageRecording('await ctx.usage.record({ score })')).toBe(true)
    expect(detectsUsageRecording('ctx.usage . record( data )')).toBe(true)
  })

  it('does not flag ctx.usage.list or unrelated code', () => {
    expect(detectsUsageRecording('await ctx.usage.list({ limit: 10 })')).toBe(false)
    expect(detectsUsageRecording('ctx.store.put("x", 1)')).toBe(false)
    expect(detectsUsageRecording('')).toBe(false)
  })
})

describe('detectsRoomUsage', () => {
  it('flags any ctx.room member access, with or without spacing', () => {
    expect(detectsRoomUsage("await ctx.room.put('score', 42)")).toBe(true)
    expect(detectsRoomUsage('const rows = await ctx .room .list({ limit: 20 })')).toBe(true)
  })

  it('does not flag empty code or widgets that stay on private surfaces', () => {
    expect(detectsRoomUsage('')).toBe(false)
    expect(detectsRoomUsage('await ctx.store.put("x", 1); await ctx.usage.record({ score: 1 })')).toBe(false)
  })

  it('does not flag the word "room" without a ctx. prefix', () => {
    expect(detectsRoomUsage('const room = {}; room.put = () => {}')).toBe(false)
    expect(detectsRoomUsage('el.textContent = "join the room.lobby channel"')).toBe(false)
  })

  it('flags a ctx.room call inside a comment — detection is lexical by design', () => {
    // Accepted tradeoff, same as detectsUsageRecording: the scan is a display
    // heuristic feeding a disclosure badge, so over-disclosing on commented-out
    // code is preferable to parsing JS to under-disclose.
    expect(detectsRoomUsage('// ctx.room.put("score", 42) — re-enable later')).toBe(true)
  })
})

describe('detectsWalletUsage', () => {
  it('flags any ctx.wallet member access, with or without spacing', () => {
    expect(detectsWalletUsage('const addr = await ctx.wallet.address()')).toBe(true)
    expect(detectsWalletUsage("await ctx.wallet.proposeTransfer({ to, amountUsdc: 1.5, memo: 'tip' })")).toBe(true)
    expect(detectsWalletUsage('await ctx . wallet . proposeTransfer(p)')).toBe(true)
  })

  it('does not flag empty code or widgets that stay on private surfaces', () => {
    expect(detectsWalletUsage('')).toBe(false)
    expect(detectsWalletUsage('await ctx.store.put("x", 1); await ctx.usage.record({ score: 1 })')).toBe(false)
  })

  it('does not flag the word "wallet" without a ctx. prefix', () => {
    expect(detectsWalletUsage('const short = myWallet.address.slice(0, 4)')).toBe(false)
    expect(detectsWalletUsage('el.textContent = "connect your wallet to continue"')).toBe(false)
  })

  it('flags a ctx.wallet call inside a comment — detection is lexical by design', () => {
    // Same accepted tradeoff as detectsRoomUsage/detectsUsageRecording: the badge
    // may over-disclose on dead code, never under-disclose on live code.
    expect(detectsWalletUsage('/* ctx.wallet.proposeTransfer(p) */')).toBe(true)
  })
})
