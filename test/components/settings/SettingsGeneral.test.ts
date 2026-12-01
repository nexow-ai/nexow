import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsGeneral from '~/components/settings/SettingsGeneral.vue'

// General holds the default AI models; own keys live in Connections → AI.
const { openConnectorsTab } = vi.hoisted(() => ({ openConnectorsTab: vi.fn((_tab: string) => {}) }))

vi.mock('~/composables/connections/useVenueConnectorLink', () => ({
  useVenueConnectorLink: () => ({ openVenueConnector: vi.fn(), openConnectorsTab })
}))

// Replaying the tour: General only closes Settings and calls restart() — the flow
// itself is covered by the useOnboarding tests.
const { restart } = vi.hoisted(() => ({ restart: vi.fn() }))
vi.mock('~/composables/account/useOnboarding', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/composables/account/useOnboarding')>()
  return { ...actual, useOnboarding: () => ({ ...actual.useOnboarding(), restart }) }
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('SettingsGeneral', () => {
  it('renders the language section and the community links', async () => {
    const wrapper = await mountSuspended(SettingsGeneral)
    expect(wrapper.text()).toContain('Language')
    expect(wrapper.text()).toContain('Nexow on the web')
  })

  it('no longer carries the Anthropic key field or the model picker', async () => {
    const wrapper = await mountSuspended(SettingsGeneral)
    expect(wrapper.find('input[type="password"]').exists()).toBe(false)
    expect(wrapper.find('#anthropic-model').exists()).toBe(false)
  })

  it('offers a default model per category and a way to add own keys', async () => {
    const wrapper = await mountSuspended(SettingsGeneral)
    expect(wrapper.text()).toContain('AI models')
    for (const label of ['Text & agents', 'Images', 'Video']) expect(wrapper.text()).toContain(label)
    const add = wrapper.findAll('button').find((b) => b.text() === 'Add a key')
    expect(add).toBeTruthy()
    await add!.trigger('click')
    expect(openConnectorsTab).toHaveBeenCalledWith('ai')
  })

  it('replays the onboarding tour from its button and gets Settings out of the way', async () => {
    const { settingsOpen } = useSettings()
    settingsOpen.value = true
    const wrapper = await mountSuspended(SettingsGeneral)
    const replay = wrapper.findAll('button').find((b) => b.text() === 'Replay the tour')
    expect(replay, 'replay button').toBeTruthy()
    await replay!.trigger('click')
    expect(restart).toHaveBeenCalledTimes(1)
    expect(settingsOpen.value).toBe(false)
  })
})
