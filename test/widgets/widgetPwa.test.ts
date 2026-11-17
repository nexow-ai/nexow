// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { widgetAppManifest, widgetAppPath, isWidgetAppRoute, widgetInstallId } from '~/widgets/pwa/contract'
import { parseWidgetPwa, shortAppName, widgetPwaIconsStale, type WidgetPwaIdentity } from '~/widgets/pwa/identity'
import { accentFromPixels, centeredCrop, iconInk } from '~/widgets/pwa/iconRender'
import { WIDGET_ICON_GLYPH_NAMES, widgetIconGlyphSvg } from '~/widgets/pwa/glyphs'
import { widgetEmbedFromDocs } from '~~/server/utils/widgetEmbed'

const icons = {
  any192: 'https://cdn.example/a192.png',
  any512: 'https://cdn.example/a512.png',
  maskable512: 'https://cdn.example/m512.png',
  apple180: 'https://cdn.example/i180.png'
}
const identity: WidgetPwaIdentity = {
  name: 'Markets', shortName: 'Markets', accent: '#0D9488', icons, installedAt: 1, updatedAt: 2
}

describe('individual widget PWA identity', () => {
  it('keeps identity stable through renames and separates two installed widgets', () => {
    const a = widgetAppManifest('widget-123', 'Markets')
    const renamed = widgetAppManifest('widget-123', 'Trading')
    const b = widgetAppManifest('widget-456', 'Markets')
    expect(a.id).toBe(renamed.id)
    expect(a.id).not.toBe(b.id)
    expect(a).toMatchObject({ start_url: a.id, scope: a.id, display: 'standalone', name: 'Markets' })
    expect(a.start_url).not.toBe('/')
  })

  it('reads the install id from the fragment, falling back to the legacy query', () => {
    expect(widgetInstallId('#widget=widget-123', undefined)).toBe('widget-123')
    expect(widgetInstallId('#widget=widget-123', 'other-456')).toBe('widget-123')
    expect(widgetInstallId('', 'widget-123')).toBe('widget-123')
    expect(widgetInstallId('', ['a', 'b'])).toBe('')
  })

  it('rejects invalid ids rather than widening the worker scope', () => {
    for (const id of ['../other', '', 'x?a=b', 'a/b', 'x#x']) expect(() => widgetAppPath(id)).toThrow()
  })

  it('recognizes both app entry routes without excluding the ordinary dashboard', () => {
    expect(isWidgetAppRoute('/widget-install')).toBe(true)
    expect(isWidgetAppRoute('/widget-app/widget-123/')).toBe(true)
    expect(isWidgetAppRoute('/')).toBe(false)
  })
})

describe('widget app manifest', () => {
  it('declares typed PNG icons at real sizes, which is what Chromium requires', () => {
    const manifest = widgetAppManifest('widget-123', 'ignored', { pwa: identity })
    expect(manifest.icons).toEqual([
      { src: icons.any192, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: icons.any512, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: icons.maskable512, sizes: '512x512', type: 'image/png', purpose: 'maskable' }
    ])
  })

  it('paints the launch in the accent colour and uses the chosen name', () => {
    const manifest = widgetAppManifest('widget-123', 'prompt text', { pwa: identity })
    expect(manifest).toMatchObject({ name: 'Markets', theme_color: '#0D9488', background_color: '#0D9488' })
  })

  it('still answers with a valid, installable manifest before an identity exists', () => {
    const manifest = widgetAppManifest('widget-123', 'Markets')
    expect(manifest.icons.map((i) => i.sizes)).toEqual(['192x192', '512x512'])
    expect(manifest.icons.every((i) => i.type === 'image/png')).toBe(true)
  })

  it('leads with the phone icon or last still before an identity exists, keeping the PNG sizes', () => {
    const still = '/widget-app/widget-123/icon?u=user-1&sig=abc'
    const manifest = widgetAppManifest('widget-123', 'Markets', { fallbackIcon: { src: still } })
    expect(manifest.icons[0]).toEqual({ src: still, sizes: 'any', purpose: 'any' })
    expect(manifest.icons.slice(1).map((i) => i.sizes)).toEqual(['192x192', '512x512'])
    // Drawn icons replace it entirely.
    const drawn = widgetAppManifest('widget-123', 'Markets', { pwa: identity, fallbackIcon: { src: still } })
    expect(drawn.icons.map((i) => i.src)).not.toContain(still)
  })

  it('puts a launch ticket in start_url only, so it never changes the identity', () => {
    const ticket = 'a'.repeat(43)
    const manifest = widgetAppManifest('widget-123', 'Markets', { launch: ticket })
    expect(manifest.start_url).toBe(`/widget-app/widget-123/?launch=${ticket}`)
    expect(manifest.id).toBe('/widget-app/widget-123/')
    expect(manifest.scope).toBe('/widget-app/widget-123/')
  })

  it('carries the consent answer with a launch ticket, so first launch has no banner', () => {
    const launch = 'a'.repeat(43)
    expect(widgetAppManifest('widget-123', 'M', { launch, consent: true }).start_url).toBe(`/widget-app/widget-123/?launch=${launch}&c=1`)
    expect(widgetAppManifest('widget-123', 'M', { launch, consent: false }).start_url).toBe(`/widget-app/widget-123/?launch=${launch}`)
    expect(widgetAppManifest('widget-123', 'M', { consent: true }).start_url).toBe('/widget-app/widget-123/')
  })

  it('carries the device key with a launch ticket, and never without one', () => {
    const launch = 'a'.repeat(43)
    expect(widgetAppManifest('widget-123', 'M', { launch, device: 'device-key-1234' }).start_url).toBe(`/widget-app/widget-123/?launch=${launch}&d=device-key-1234`)
    expect(widgetAppManifest('widget-123', 'M', { device: 'device-key-1234' }).start_url).toBe('/widget-app/widget-123/')
    expect(widgetAppManifest('widget-123', 'M', { launch, device: '"><script>' }).start_url).toBe(`/widget-app/widget-123/?launch=${launch}`)
  })

  it.each(['short', 'a"b'.repeat(20), 'x/../../evil'.repeat(4), '<script>'.repeat(6)])('refuses to echo %s into start_url', (launch) => {
    expect(widgetAppManifest('widget-123', 'Markets', { launch }).start_url).toBe('/widget-app/widget-123/')
  })

  it('carries no widget code or state', () => {
    const embed = widgetEmbedFromDocs('widget-123', { data: { activeVersionId: 'v1', pwa: identity } }, [
      { data: { version: { id: 'v1', code: 'privateCode()', createdAt: 1 } } }
    ], { data: { state: { secret: true } }, updated_at: '2026-11-16T12:00:00.000001Z' })!
    const text = JSON.stringify(widgetAppManifest(embed.id, embed.title, { pwa: embed.pwa }))
    expect(text).not.toMatch(/privateCode|secret/)
  })
})

describe('parseWidgetPwa', () => {
  it('reads a complete identity', () => {
    expect(parseWidgetPwa(identity)).toEqual(identity)
  })

  it('treats a partial icon set as no identity, so it gets redrawn', () => {
    expect(parseWidgetPwa({ ...identity, icons: { ...icons, maskable512: undefined } })).toBeNull()
  })

  it.each(['javascript:alert(1)', 'data:image/png;base64,AAAA', 'http://cdn.example/a.png', ''])('refuses the icon url %s', (url) => {
    expect(parseWidgetPwa({ ...identity, icons: { ...icons, any512: url } })).toBeNull()
  })

  it('tolerates a bad colour and a missing short name', () => {
    const parsed = parseWidgetPwa({ ...identity, accent: 'red', shortName: undefined, name: 'Portfolio tracker' })
    expect(parsed?.accent).toBe('#18181B')
    expect(parsed?.shortName).toBe('Portfolio')
  })

  it.each([null, undefined, 'x', [], {}, { name: '  ', icons }])('reads %j as nothing', (raw) => {
    expect(parseWidgetPwa(raw)).toBeNull()
  })

  it('notices when the widget has a newer picture than its icons were drawn from', () => {
    const drawn = { ...identity, source: 'https://cdn.example/one.jpg' }
    expect(widgetPwaIconsStale(drawn, 'https://cdn.example/one.jpg')).toBe(false)
    expect(widgetPwaIconsStale(drawn, 'https://cdn.example/two.jpg')).toBe(true)
    expect(widgetPwaIconsStale(drawn, null)).toBe(false)
    expect(widgetPwaIconsStale(null, null)).toBe(true)
  })

  it('shortens names for the launcher', () => {
    expect(shortAppName('Markets')).toBe('Markets')
    expect(shortAppName('Crypto portfolio tracker')).toBe('Crypto')
    expect(shortAppName('Supercalifragilistic')).toBe('Supercalifra')
  })
})

describe('icon drawing helpers', () => {
  it('picks readable ink, on the same threshold as the mobile editor', () => {
    expect(iconInk('#F8FAFC')).toBe('#111827')
    expect(iconInk('#111827')).toBe('#FFFFFF')
    expect(iconInk('#0D9488')).toBe('#FFFFFF')
  })

  it('lets a colourful subject win over a grey background', () => {
    const pixels: number[] = []
    for (let i = 0; i < 90; i++) pixels.push(128, 128, 128, 255)
    for (let i = 0; i < 10; i++) pixels.push(220, 20, 20, 255)
    const accent = accentFromPixels(pixels)
    expect(parseInt(accent.slice(1, 3), 16)).toBeGreaterThan(parseInt(accent.slice(3, 5), 16) + 40)
  })

  it('ignores transparent pixels and falls back when there is nothing to read', () => {
    expect(accentFromPixels([255, 0, 0, 255, 0, 255, 0, 0])).toBe('#FF0000')
    expect(accentFromPixels([0, 0, 0, 0])).toBe('#18181B')
  })

  it('crops the centred square of any image', () => {
    expect(centeredCrop(200, 100)).toEqual({ x: 0.25, y: 0, width: 0.5, height: 1 })
    expect(centeredCrop(100, 100)).toEqual({ x: 0, y: 0, width: 1, height: 1 })
  })

  it('offers the symbols the mobile editor does, as drawable SVG', () => {
    expect(WIDGET_ICON_GLYPH_NAMES).toContain('trending-up')
    expect(WIDGET_ICON_GLYPH_NAMES.length).toBe(32)
    expect(widgetIconGlyphSvg('trending-up', '#FFFFFF')).toContain('viewBox="0 0 24 24"')
    expect(widgetIconGlyphSvg('not-a-glyph', '#FFFFFF')).toBeNull()
    expect(widgetIconGlyphSvg('bell', '"><script>')).toBeNull()
  })
})
