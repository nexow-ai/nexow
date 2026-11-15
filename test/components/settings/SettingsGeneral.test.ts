import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SettingsGeneral from '~/components/settings/SettingsGeneral.vue'

// The AI provider controls moved to Connections → AI → Claude (see
// test/components/connections/ClaudeKeySettings.test.ts); General keeps a pointer.
const { openVenueConnector } = vi.hoisted(() => ({ openVenueConnector: vi.fn((_venueId: string) => {}) }))

vi.mock('~/composables/connections/useVenueConnectorLink', () => ({
  useVenueConnectorLink: () => ({ openVenueConnector })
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

  it('points the AI provider at the Claude connector', async () => {
    const wrapper = await mountSuspended(SettingsGeneral)
    expect(wrapper.text()).toContain('AI provider')
    expect(wrapper.text()).toContain('Connectors → AI → Claude')
    const open = wrapper.findAll('button').find((b) => b.text() === 'Open Claude')
    expect(open).toBeTruthy()
    await open!.trigger('click')
    expect(openVenueConnector).toHaveBeenCalledWith('anthropic')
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
