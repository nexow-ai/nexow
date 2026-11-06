// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { widgetAppManifest, widgetAppPath, isWidgetAppRoute, widgetInstallId } from '~/widgets/pwa/contract'
import { widgetEmbedFromDocs } from '~~/server/utils/widgetEmbed'

describe('individual widget PWA identity', () => {
  it('keeps identity stable through renames and separates two installed widgets', () => {
    const a = widgetAppManifest('widget-123', 'Markets')
    const renamed = widgetAppManifest('widget-123', 'Trading')
    const b = widgetAppManifest('widget-456', 'Markets')
    expect(a.id).toBe(renamed.id)
    expect(a.id).not.toBe(b.id)
    expect(a).toMatchObject({ start_url: a.id, scope: a.id, display: 'standalone', name: 'Markets' })
    expect(a.start_url).not.toBe('/')
    expect(a.icons.map(i => i.sizes)).toEqual(['192x192', '512x512'])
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
  it('uses the existing chosen widget icon, never its state or code in the manifest', () => {
    const embed = widgetEmbedFromDocs('widget-123', { data: {
      title: 'Private chart', activeVersionId: 'v1',
      icon: { kind: 'image', url: 'https://cdn.example/icon.jpg' },
    } }, [{ data: { version: { id: 'v1', code: 'privateCode()', createdAt: 1 } } }])!
    const manifest = widgetAppManifest(embed.id, embed.title, embed.icon?.url)
    expect(manifest.icons[0]?.src).toBe('https://cdn.example/icon.jpg')
    expect(JSON.stringify(manifest)).not.toContain('privateCode')
    expect(manifest).not.toHaveProperty('state')
  })
  it('recognizes both app entry routes without excluding the ordinary dashboard', () => {
    expect(isWidgetAppRoute('/widget-install')).toBe(true)
    expect(isWidgetAppRoute('/widget-app/widget-123/')).toBe(true)
    expect(isWidgetAppRoute('/')).toBe(false)
  })
})
