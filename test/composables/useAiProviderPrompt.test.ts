// useAiProviderPrompt owns module-level singleton state, so each test starts from a
// fresh module via vi.resetModules() + dynamic import.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'

const isAuthenticated = ref(false)
const authModalOpen = ref(false)
// The sync gate is the per-domain merge sheet (was the old reconcile modal).
const merge = ref<unknown>(null)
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

vi.mock('~/composables/account/useSync', () => ({
  useSync: () => ({ merge })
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
  merge.value = null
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

  it('skips when already resolved on this browser', async () => {
    localStorage.setItem('nexow-ai-provider-resolved', '1')
    const { useAiProviderPrompt } = await freshModule()
    isAuthenticated.value = true
    useAiProviderPrompt().queueOnSignIn()
    await new Promise(r => setTimeout(r, 20))
    expect(setMode).not.toHaveBeenCalled()
    expect(useAiProviderPrompt().open.value).toBe(false)
  })

  it('skips when an explicit mode was already saved', async () => {
    localStorage.setItem('nexow-ai-mode', 'private')
    const { useAiProviderPrompt } = await freshModule()
    isAuthenticated.value = true
    useAiProviderPrompt().queueOnSignIn()
    await new Promise(r => setTimeout(r, 20))
    expect(setMode).not.toHaveBeenCalled()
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

  it('waits until blocking auth and sync modals close', async () => {
    const { useAiProviderPrompt, initAiProviderPrompt } = await freshModule()
    initAiProviderPrompt()
    isAuthenticated.value = true
    authModalOpen.value = true
    useAiProviderPrompt().queueOnSignIn()
    await new Promise(r => setTimeout(r, 20))
    expect(setMode).not.toHaveBeenCalled()

    authModalOpen.value = false
    await vi.waitFor(() => expect(setMode).toHaveBeenCalledWith('platform'))
  })
})
