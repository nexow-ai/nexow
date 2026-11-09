// @vitest-environment node
//
// /widget-install on the main host: hand a session this browser already has there over to the
// apps host, or fall through to signing in there. Never stop on the way.
import { describe, expect, it, vi } from 'vitest'
import { widgetAppLinkUrl } from '~/widgets/pwa/contract'
import { widgetInstallHandoff, type WidgetInstallHandoff } from '~/widgets/pwa/installEntry'

const context = (over: Partial<WidgetInstallHandoff> = {}): WidgetInstallHandoff => ({
  origin: 'https://x.nexow.ai',
  hash: '#widget=widget-123',
  signedIn: async () => true,
  mintTicket: async () => 'T'.repeat(43),
  consent: true,
  device: () => 'device-key-1234',
  ...over
})

describe('install entry on the main host', () => {
  it('hands a signed-in browser over with a same-browser link, so nobody signs in twice', async () => {
    const mintTicket = vi.fn(async () => 'T'.repeat(43))
    const next = await widgetInstallHandoff('widget-123', context({ mintTicket }))
    expect(mintTicket).toHaveBeenCalledWith('widget-123')
    expect(next).toBe(`https://apps.nexow.ai/widget-app/widget-123/?install=1#t=${'T'.repeat(43)}&c=1&d=device-key-1234`)
  })

  it('maps each environment to its own apps host', async () => {
    expect(await widgetInstallHandoff('widget-123', context({ origin: 'https://x-dev.nexow.ai' }))).toMatch(/^https:\/\/apps-dev\.nexow\.ai\//)
    expect(await widgetInstallHandoff('widget-123', context({ origin: 'http://x.localhost:3100' }))).toMatch(/^http:\/\/apps\.localhost:3100\//)
  })

  it('sends a signed-out browser to sign in on the apps host, keeping the fragment and consent', async () => {
    const mintTicket = vi.fn()
    const device = vi.fn(() => 'device-key-1234')
    const next = await widgetInstallHandoff('widget-123', context({ signedIn: async () => false, mintTicket, device, hash: '#widget=widget-123&x=1' }))
    expect(next).toBe('https://apps.nexow.ai/widget-install#widget=widget-123&x=1&c=1')
    expect(mintTicket).not.toHaveBeenCalled()
    // A signed-out visit never mints a device key here.
    expect(device).not.toHaveBeenCalled()
  })

  it('falls through when the server refuses a link: another account, a second factor owed, offline', async () => {
    const next = await widgetInstallHandoff('widget-123', context({ mintTicket: async () => { throw Object.assign(new Error('nope'), { statusCode: 404 }) } }))
    expect(next).toBe('https://apps.nexow.ai/widget-install#widget=widget-123&c=1')
  })

  it('reads the legacy ?widget= link the same way, and carries no consent it was not given', async () => {
    const next = await widgetInstallHandoff('widget-123', context({ hash: '', signedIn: async () => false, consent: false }))
    expect(next).toBe('https://apps.nexow.ai/widget-install#widget=widget-123')
  })

  it('does nothing on the apps host, or on a host with no sibling', async () => {
    expect(await widgetInstallHandoff('widget-123', context({ origin: 'https://apps.nexow.ai' }))).toBeNull()
    expect(await widgetInstallHandoff('widget-123', context({ origin: 'http://localhost:3000' }))).toBeNull()
  })

  it('refuses an id that could widen the path, before asking for anything', async () => {
    const signedIn = vi.fn(async () => true)
    await expect(widgetInstallHandoff('../evil', context({ signedIn }))).rejects.toThrow()
    expect(signedIn).not.toHaveBeenCalled()
  })
})

describe('sign-in link', () => {
  it('keeps the ticket in the fragment and drops a device key that is not one', () => {
    const url = widgetAppLinkUrl('https://apps.nexow.ai', 'widget-123', 'abc', { consent: false, device: 'bad key!' })
    expect(url).toBe('https://apps.nexow.ai/widget-app/widget-123/?install=1#t=abc')
  })
})
