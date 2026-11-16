// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nativeWidgetLocaleResources, prepareNativeWidgetShell } from '~/widgets/mobileOfflineShell'

vi.mock('#build/remote-locales.mjs', () => ({ remoteLocaleUrls: { fr: '/i18n/fr.0123456789.json' } }))
const assets = { prefix: '/_i18n', hashes: { en: '1234abcd', fr: 'abc12345' }, remote: { fr: '/i18n/fr.0123456789.json' } }
afterEach(() => vi.unstubAllGlobals())

describe('native shell public language assets', () => {
  it('prepares the active framework/remote locale and English fallback without requiring prior resource entries', () => {
    expect(nativeWidgetLocaleResources(['fr', 'fr'], assets)).toEqual([
      '/_i18n/abc12345/fr/messages.json', '/i18n/fr.0123456789.json', '/_i18n/1234abcd/en/messages.json'
    ])
    expect(nativeWidgetLocaleResources([], assets)).toEqual(['/_i18n/1234abcd/en/messages.json'])
  })

  it('rejects unsupported, unhashed, private or incomplete locale metadata', () => {
    expect(() => nativeWidgetLocaleResources(['unknown'], assets)).toThrow('metadata')
    for (const invalid of [
      { ...assets, prefix: '/api/private' },
      { ...assets, hashes: { ...assets.hashes, fr: 'latest' } },
      { ...assets, remote: {} },
      ...['/api/private', '/i18n/fr.0123456789.json?token=secret', 'https://evil.test/i18n/fr.0123456789.json', '/i18n/es.0123456789.json'].map(fr => ({ ...assets, remote: { fr } }))
    ]) expect(() => nativeWidgetLocaleResources(['fr'], invalid)).toThrow('metadata')
  })

  it('sends current/default public messages on the first warm even when SSR supplied every translation', async () => {
    let resources: string[] = []
    const active = { state: 'activated', postMessage: vi.fn((message: { resources: string[] }, ports: Array<{ answer(): void }>) => {
      resources = message.resources
      queueMicrotask(() => ports[0]!.answer())
    }) }
    class Channel {
      port1 = { onmessage: null as ((event: { data: { ok: boolean } }) => void) | null, close() {} }
      port2 = { answer: () => this.port1.onmessage?.({ data: { ok: true } }) }
    }
    vi.stubGlobal('__I18N_SERVER_ROUTE__', '/_i18n')
    vi.stubGlobal('__I18N_LOCALE_HASHES__', assets.hashes)
    vi.stubGlobal('MessageChannel', Channel)
    vi.stubGlobal('location', new URL('https://x.nexow.ai/embed/mobile/widget'))
    vi.stubGlobal('navigator', { serviceWorker: { register: vi.fn(async () => ({ active })) } })
    vi.stubGlobal('performance', { getEntriesByType: () => [] })
    await prepareNativeWidgetShell(['fr'])
    expect(resources).toEqual(expect.arrayContaining([
      expect.stringMatching(/^\/_i18n\/[a-f0-9]{8}\/fr\/messages\.json$/),
      expect.stringMatching(/^\/_i18n\/[a-f0-9]{8}\/en\/messages\.json$/),
      '/i18n/fr.0123456789.json'
    ]))
    expect(resources).toHaveLength(3)
  })
})
