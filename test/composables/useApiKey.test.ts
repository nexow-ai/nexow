// useApiKey owns module-level singleton state (mode + key), so each test starts
// from a fresh module via vi.resetModules() + dynamic import. IndexedDB is reset
// per-test by test/setup.ts; localStorage is cleared here.

import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock the Anthropic SDK so validateKey/createBrowserAnthropic make no network
// call — just record how the client was constructed.
const createFn = vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }))
const ctorArgs = vi.fn()
vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    messages = { create: createFn }
    constructor(args: unknown) { ctorArgs(args) }
  }
  return { default: FakeAnthropic }
})

async function freshModule() {
  vi.resetModules()
  return import('~/composables/useApiKey')
}

beforeEach(() => {
  localStorage.clear()
  createFn.mockClear()
  ctorArgs.mockClear()
})

describe('useApiKey', () => {
  it('defaults to platform mode and persists mode changes to localStorage', async () => {
    const { useApiKey } = await freshModule()
    const api = useApiKey()
    expect(api.mode.value).toBe('platform')

    api.setMode('private')
    expect(api.mode.value).toBe('private')
    expect(localStorage.getItem('nexow-ai-mode')).toBe('private')
  })

  it('restores a previously saved mode on first use', async () => {
    localStorage.setItem('nexow-ai-mode', 'private')
    const { useApiKey } = await freshModule()
    expect(useApiKey().mode.value).toBe('private')
  })

  it('trims, stores, and clears the key; hasKey tracks state', async () => {
    const { useApiKey } = await freshModule()
    const api = useApiKey()
    expect(api.hasKey.value).toBe(false)

    await api.setKey('  sk-ant-xyz  ')
    expect(api.apiKey.value).toBe('sk-ant-xyz')
    expect(api.hasKey.value).toBe(true)

    await api.clearKey()
    expect(api.apiKey.value).toBe('')
    expect(api.hasKey.value).toBe(false)
  })

  it('hydrates a saved key from IndexedDB on first use', async () => {
    // Seed within the same post-reset module graph so useApiKey reads the very
    // settingsDb instance the key was written through.
    vi.resetModules()
    const { setSecret } = await import('~/utils/settingsDb')
    await setSecret('anthropic', 'sk-persisted')

    const { useApiKey } = await import('~/composables/useApiKey')
    const api = useApiKey()
    await vi.waitFor(() => expect(api.apiKey.value).toBe('sk-persisted'))
  })

  it('validateKey constructs a browser client with dangerouslyAllowBrowser', async () => {
    const { useApiKey } = await freshModule()
    await useApiKey().validateKey('sk-ant-test')
    expect(ctorArgs).toHaveBeenCalledWith({ apiKey: 'sk-ant-test', dangerouslyAllowBrowser: true })
    expect(createFn).toHaveBeenCalledTimes(1)
  })

  it('validateKey rejects when no key is available', async () => {
    const { useApiKey } = await freshModule()
    await expect(useApiKey().validateKey('')).rejects.toThrow()
    expect(createFn).not.toHaveBeenCalled()
  })
})
