import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsGeneral from '~/components/settings/SettingsGeneral.vue'

// Drive the AI-key composable from the test so no IndexedDB / network is touched.
const mode = ref<'platform' | 'private'>('private')
const model = ref('claude-opus-4-8')
const apiKey = ref('')
const hasKey = ref(false)
const isAuthenticated = ref(false)
const setKey = vi.fn(async () => {})
const clearKey = vi.fn(async () => {})
const validateKey = vi.fn(async () => {})
const setMode = vi.fn((m: 'platform' | 'private') => { mode.value = m })
const setModel = vi.fn((m: string) => { model.value = m })

vi.mock('~/composables/codegen/useApiKey', () => ({
  useApiKey: () => ({ mode, model, apiKey, hasKey, setKey, clearKey, validateKey, setMode, setModel })
}))

vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ isAuthenticated })
}))

beforeEach(() => {
  mode.value = 'private'
  model.value = 'claude-opus-4-8'
  apiKey.value = ''
  hasKey.value = false
  isAuthenticated.value = false
  vi.clearAllMocks()
})

describe('SettingsGeneral', () => {
  it('renders the language and AI provider sections with the key field in private mode', async () => {
    const wrapper = await mountSuspended(SettingsGeneral)
    expect(wrapper.text()).toContain('Language')
    expect(wrapper.text()).toContain('AI provider')
    expect(wrapper.text()).toContain('Nexow on the web')
    expect(wrapper.find('input[type="password"]').exists()).toBe(true)
  })

  it('mirrors a stored key into the field so it renders as dots, and disables Save when unchanged', async () => {
    apiKey.value = 'sk-ant-stored'
    const wrapper = await mountSuspended(SettingsGeneral)
    const input = wrapper.find('input[type="password"]')
    expect((input.element as HTMLInputElement).value).toBe('sk-ant-stored')
    // Field equals the stored key — nothing to save.
    const save = wrapper.findAll('button').find((b) => b.text() === 'Save')!
    expect(save.attributes('disabled')).toBeDefined()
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

  it('renders the model selector and its hint', async () => {
    const wrapper = await mountSuspended(SettingsGeneral)
    expect(wrapper.find('#anthropic-model').exists()).toBe(true)
    expect(wrapper.text()).toContain('Model')
    // The hint reflects the currently-selected model from the composable.
    expect(wrapper.text()).toContain('Most capable')
  })

  it('shows platform keys as disabled with sign-in hint when signed out', async () => {
    const wrapper = await mountSuspended(SettingsGeneral)
    const platformBtn = wrapper.findAll('button').find(b => b.text().includes('Platform keys'))!
    expect(platformBtn.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('Sign in — coming soon')
  })

  it('enables platform keys and switches mode when signed in', async () => {
    isAuthenticated.value = true
    const wrapper = await mountSuspended(SettingsGeneral)
    const platformBtn = wrapper.findAll('button').find(b => b.text().includes('Platform keys'))!
    expect(platformBtn.attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).toContain('Uses Nexow\'s free AI credits')
    await platformBtn.trigger('click')
    expect(setMode).toHaveBeenCalledWith('platform')
  })

  it('selecting a model emits setModel', async () => {
    const wrapper = await mountSuspended(SettingsGeneral)
    // Two USelects render (language + model) — pick the one offering model ids.
    const modelSelect = wrapper.findAllComponents({ name: 'USelect' }).find(
      s => (s.props('items') as { value: string }[] | undefined)?.some(i => i.value === 'claude-opus-4-8')
    )!
    expect(modelSelect).toBeTruthy()
    modelSelect.vm.$emit('update:modelValue', 'claude-sonnet-4-6')
    expect(setModel).toHaveBeenCalledWith('claude-sonnet-4-6')
  })
})
