import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsGeneral from '~/components/settings/SettingsGeneral.vue'

// Drive the AI-key composable from the test so no IndexedDB / network is touched.
const mode = ref<'platform' | 'private'>('private')
const hasKey = ref(false)
const setKey = vi.fn(async () => {})
const clearKey = vi.fn(async () => {})
const validateKey = vi.fn(async () => {})
const setMode = vi.fn((m: 'platform' | 'private') => { mode.value = m })

vi.mock('~/composables/useApiKey', () => ({
  useApiKey: () => ({ mode, hasKey, setKey, clearKey, validateKey, setMode })
}))

beforeEach(() => {
  mode.value = 'private'
  hasKey.value = false
  vi.clearAllMocks()
})

describe('SettingsGeneral', () => {
  it('renders the language and AI provider sections with the key field in private mode', async () => {
    const wrapper = await mountSuspended(SettingsGeneral)
    expect(wrapper.text()).toContain('Language')
    expect(wrapper.text()).toContain('AI provider')
    expect(wrapper.find('input[type="password"]').exists()).toBe(true)
  })

  it('saves a typed key through setKey', async () => {
    const wrapper = await mountSuspended(SettingsGeneral)
    await wrapper.find('input[type="password"]').setValue('sk-ant-test')
    const save = wrapper.findAll('button').find((b) => b.text() === 'Save')!
    expect(save).toBeTruthy()
    await save.trigger('click')
    expect(setKey).toHaveBeenCalledWith('sk-ant-test')
  })

  it('hides the key field when not in private mode', async () => {
    mode.value = 'platform'
    const wrapper = await mountSuspended(SettingsGeneral)
    expect(wrapper.find('input[type="password"]').exists()).toBe(false)
  })
})
