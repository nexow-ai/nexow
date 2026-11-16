// @vitest-environment node
//
// The two deep-link association files, which are the difference between a
// shared link opening the app and opening the browser next to it.
//
// Both fail SILENTLY when they are wrong — iOS and Android simply decline to
// open the app, with no error anywhere — so the things worth pinning down are
// the ones nobody would notice: the content type Apple insists on, the paths
// the app is allowed to claim, and an Android fingerprint that is absent rather
// than wrong.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

const config = vi.hoisted(() => ({
  value: {
    mobileApp: {
      appleAppId: 'TEAMID123.ai.nexow.nexowMobile',
      androidPackage: 'ai.nexow.app',
      androidCertSha256: ''
    }
  }
}))

// A bare useRuntimeConfig() resolves to #app/nuxt under vitest.
vi.mock('#imports', () => ({ useRuntimeConfig: () => config.value }))
vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => config.value }))

const headers: Record<string, string> = {}

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.setHeader = (_event: unknown, name: string, value: string) => {
    headers[name] = value
  }
})

type Handler = (event: unknown) => any
let aasa: Handler
let assetlinks: Handler

beforeAll(async () => {
  aasa = (await import('~~/server/routes/.well-known/apple-app-site-association.get')).default as unknown as Handler
  assetlinks = (await import('~~/server/routes/.well-known/assetlinks.json.get')).default as unknown as Handler
})

beforeEach(() => {
  for (const key of Object.keys(headers)) delete headers[key]
  config.value.mobileApp.androidCertSha256 = ''
})

const FINGERPRINT = 'AB:CD:' + '12:'.repeat(29) + 'EF'

describe('apple-app-site-association', () => {
  it('is served as application/json', () => {
    // The file has no extension, so a static server would call it
    // application/octet-stream and iOS would ignore the whole association.
    aasa({})
    expect(headers['content-type']).toBe('application/json')
  })

  it('claims the shared links and nothing else', () => {
    const body = aasa({})
    const components = body.applinks.details[0].components as { '/': string, '?'?: Record<string, string>, exclude?: boolean }[]
    const claimed = components.filter((c) => !c.exclude && !c['?']).map((c) => c['/'])

    expect(claimed).toEqual(['/p/*', '/@*', '/ws/*'])
    // No wildcard: the canvas, the panels and everything else stay in the
    // browser, where the session and the sandbox already live.
    expect(claimed).not.toContain('/*')
  })

  it('opens Kwami in the app, and leaves the rest of the home page to the browser', () => {
    const components = aasa({}).applinks.details[0].components as { '/': string, '?'?: Record<string, string>, exclude?: boolean }[]
    const withQuery = components.filter((c) => c['?'])
    // The home page is claimed ONLY with this exact query: a bare `/`, or any other
    // panel link, never leaves the browser.
    expect(withQuery).toHaveLength(1)
    expect(withQuery[0]).toMatchObject({ '/': '/', '?': { copilot: 'kwami' } })
    expect(withQuery[0]!.exclude).toBeFalsy()
    expect(components.some((c) => c['/'] === '/' && !c['?'])).toBe(false)
  })

  it('opens a widget sent privately in the app', () => {
    // The mobile app's "Send privately" messages /ws/<share-id>; the recipient's
    // tap must reach WidgetShareScreen, not Safari.
    const body = aasa({})
    const components = body.applinks.details[0].components as { '/': string, exclude?: boolean, comment?: string }[]
    const ws = components.find((c) => c['/'] === '/ws/*')
    expect(ws).toBeDefined()
    expect(ws?.exclude).toBeFalsy()
    expect(ws?.comment).toBeTruthy()
  })

  it('keeps sign-in redirects in the browser', () => {
    const body = aasa({})
    const components = body.applinks.details[0].components as { '/': string, exclude?: boolean }[]
    const auth = components.find((c) => c['/'] === '/auth/*')

    // A PKCE callback captured by the app mid-flight is a sign-in that ends
    // nowhere: the browser that started it is the one holding the verifier.
    expect(auth?.exclude).toBe(true)
  })

  it('keeps widget PWA launches and installation in the browser', () => {
    const components = aasa({}).applinks.details[0].components as { '/': string, exclude?: boolean }[]
    expect(components.find(c => c['/'] === '/widget-app/*')?.exclude).toBe(true)
    expect(components.find(c => c['/'] === '/widget-install*')?.exclude).toBe(true)
  })

  it('names the app id from config', () => {
    const body = aasa({})
    expect(body.applinks.details[0].appIDs).toEqual(['TEAMID123.ai.nexow.nexowMobile'])
    expect(body.webcredentials.apps).toEqual(['TEAMID123.ai.nexow.nexowMobile'])
  })
})

describe('assetlinks.json', () => {
  it('is absent until a signing fingerprint is configured', () => {
    // 404 rather than an association that verifies nothing: a published file
    // with no usable fingerprint looks configured and works less well than
    // nothing at all.
    expect(() => assetlinks({})).toThrowError(expect.objectContaining({ statusCode: 404 }))
  })

  it('publishes the configured fingerprint', () => {
    config.value.mobileApp.androidCertSha256 = FINGERPRINT
    const body = assetlinks({})

    expect(body[0].target.package_name).toBe('ai.nexow.app')
    expect(body[0].target.sha256_cert_fingerprints).toEqual([FINGERPRINT])
    expect(body[0].relation).toContain('delegate_permission/common.handle_all_urls')
    expect(headers['content-type']).toBe('application/json')
  })

  it('publishes several during a key rotation', () => {
    const second = 'FF:' + '00:'.repeat(30) + '11'
    config.value.mobileApp.androidCertSha256 = `${FINGERPRINT}, ${second}`

    expect(assetlinks({})[0].target.sha256_cert_fingerprints).toEqual([FINGERPRINT, second])
  })

  it('accepts a lowercase fingerprint, as keytool prints it', () => {
    config.value.mobileApp.androidCertSha256 = FINGERPRINT.toLowerCase()
    expect(assetlinks({})[0].target.sha256_cert_fingerprints).toEqual([FINGERPRINT])
  })

  it('refuses to publish a malformed fingerprint', () => {
    // A truncated paste is the likely mistake, and it would leave the file
    // present and the association broken.
    config.value.mobileApp.androidCertSha256 = 'AB:CD:EF'
    expect(() => assetlinks({})).toThrowError(expect.objectContaining({ statusCode: 404 }))
  })
})
