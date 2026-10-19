// useAiProviderPrompt owns module-level singleton state, so each test starts from a
// fresh module via vi.resetModules() + dynamic import.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'

const isAuthenticated = ref(false)
const authModalOpen = ref(false)
const hasKey = ref(false)
const mode = ref<'private' | 'platform'>('private')
const setMode = vi.fn((m: 'private' | 'platform') => { mode.value = m })

vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ isAuthenticated })
}))

vi.mock('~/composables/account/useAuthModal', () => ({
  useAuthModal: () => ({
    open: authModalOpen,
    step: ref('email'),
    presetEmail: ref(''),
    openAuth: vi.fn(),
    closeAuth: vi.fn()
  })
}))

vi.mock('~/composables/codegen/useApiKey', () => ({
  useApiKey: () => ({
    hasKey,
    mode,
    setMode,
    whenHydrated: () => Promise.resolve()
  })
}))

async function freshModule() {
  vi.resetModules()
  return import('~/composables/codegen/useAiProviderPrompt')
}

beforeEach(() => {
  localStorage.clear()
  isAuthenticated.value = false
  authModalOpen.value = false
  hasKey.value = false
  mode.value = 'private'
  setMode.mockClear()
})

describe('useAiProviderPrompt', () => {
  it('defaults to platform on first sign-in when no local key exists', async () => {
    const { useAiProviderPrompt } = await freshModule()
    isAuthenticated.value = true
    useAiProviderPrompt().queueOnSignIn()
    await vi.waitFor(() => expect(setMode).toHaveBeenCalledWith('platform'))
    expect(localStorage.getItem('nexow-ai-provider-resolved')).toBe('1')
    expect(useAiProviderPrompt().open.value).toBe(false)
  })

  it('opens the choice modal when a local key exists', async () => {
    const { useAiProviderPrompt } = await freshModule()
    isAuthenticated.value = true
    hasKey.value = true
    useAiProviderPrompt().queueOnSignIn()
    await vi.waitFor(() => expect(useAiProviderPrompt().open.value).toBe(true))
    expect(setMode).not.toHaveBeenCalled()
  })

  it('still switches to platform when already resolved but private mode has no key', async () => {
    localStorage.setItem('nexow-ai-provider-resolved', '1')
    localStorage.setItem('nexow-ai-mode', 'private')
    const { useAiProviderPrompt } = await freshModule()
    isAuthenticated.value = true
    useAiProviderPrompt().queueOnSignIn()
    await vi.waitFor(() => expect(setMode).toHaveBeenCalledWith('platform'))
    expect(useAiProviderPrompt().open.value).toBe(false)
  })

  it('settleAiMode moves a signed-in user with no key onto platform before a turn', async () => {
    localStorage.setItem('nexow-ai-mode', 'private')
    const { settleAiMode } = await freshModule()
    isAuthenticated.value = true
    await settleAiMode()
    expect(setMode).toHaveBeenCalledWith('platform')
  })

  it('settleAiMode leaves a real private key alone', async () => {
    const { settleAiMode } = await freshModule()
    isAuthenticated.value = true
    hasKey.value = true
    mode.value = 'private'
    await settleAiMode()
    expect(setMode).not.toHaveBeenCalled()
  })

  it('switches to platform when private mode was saved but no local key exists', async () => {
    localStorage.setItem('nexow-ai-mode', 'private')
    const { useAiProviderPrompt, ensurePlatformAiWhenSignedIn } = await freshModule()
    isAuthenticated.value = true
    await ensurePlatformAiWhenSignedIn()
    expect(setMode).toHaveBeenCalledWith('platform')
    expect(useAiProviderPrompt().open.value).toBe(false)
  })

  it('queueOnSignIn switches to platform even when private mode was already saved', async () => {
    localStorage.setItem('nexow-ai-mode', 'private')
    const { useAiProviderPrompt } = await freshModule()
    isAuthenticated.value = true
    useAiProviderPrompt().queueOnSignIn()
    await vi.waitFor(() => expect(setMode).toHaveBeenCalledWith('platform'))
    expect(localStorage.getItem('nexow-ai-provider-resolved')).toBe('1')
    expect(useAiProviderPrompt().open.value).toBe(false)
  })

  it('choose persists the mode and marks resolved', async () => {
    const { useAiProviderPrompt } = await freshModule()
    isAuthenticated.value = true
    hasKey.value = true
    const prompt = useAiProviderPrompt()
    prompt.queueOnSignIn()
    await vi.waitFor(() => expect(prompt.open.value).toBe(true))

    prompt.choose('private')
    expect(setMode).toHaveBeenCalledWith('private')
    expect(localStorage.getItem('nexow-ai-provider-resolved')).toBe('1')
    expect(prompt.open.value).toBe(false)
  })

  it('waits until the blocking auth modal closes before opening the choice modal', async () => {
    const { useAiProviderPrompt, initAiProviderPrompt } = await freshModule()
    initAiProviderPrompt()
    isAuthenticated.value = true
    hasKey.value = true
    authModalOpen.value = true
    useAiProviderPrompt().queueOnSignIn()
    await new Promise(r => setTimeout(r, 20))
    expect(useAiProviderPrompt().open.value).toBe(false)

    authModalOpen.value = false
    await vi.waitFor(() => expect(useAiProviderPrompt().open.value).toBe(true))
  })
})
