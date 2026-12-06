import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import LibraryInstalledApps from '~/components/library/LibraryInstalledApps.vue'

// The installed apps head the Library tab (they were the Apps tab until 2026-12-06):
// closing a widget keeps its app running, and this is where an app on no screen is
// found again. The widget records are the storage suites' business; only the two
// reads this section makes are stubbed.
const db = vi.hoisted(() => ({ records: {} as Record<string, unknown> }))
vi.mock('~/widgets/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/widgets/db')>()),
  getAllWidgetIds: async () => Object.keys(db.records),
  getWidgetRecord: async (id: string) => db.records[id]
}))

const icon = 'https://example.com/icon.png'
const app = (name: string) => ({
  versions: [],
  pwa: { name, icons: { any192: icon, any512: icon, maskable512: icon, apple180: icon } }
})

async function mount() {
  const wrapper = await mountSuspended(LibraryInstalledApps)
  await flushPromises()
  return wrapper
}

describe('LibraryInstalledApps', () => {
  beforeEach(() => {
    db.records = {}
  })

  it('shows nothing while no widget is installed as an app', async () => {
    db.records = { plain: { versions: [] } }
    const wrapper = await mount()
    expect(wrapper.find('section').exists()).toBe(false)
  })

  it('lists the installed apps by name, and offers to put one on no screen back', async () => {
    db.records = { a: app('Zeta clock'), b: app('Alpha feed'), plain: { versions: [] } }
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Installed apps')
    const names = wrapper.findAll('p.font-medium').map((p) => p.text())
    expect(names).toEqual(['Alpha feed', 'Zeta clock'])
    // Neither is on a screen in a fresh store, so each can be added back.
    expect(wrapper.findAll('button[aria-label="Add to this screen"]')).toHaveLength(2)
  })

  it('folds away and stays folded', async () => {
    db.records = { a: app('Alpha feed') }
    const wrapper = await mount()
    await wrapper.find('button[aria-expanded]').trigger('click')
    expect(wrapper.find('button[aria-expanded]').attributes('aria-expanded')).toBe('false')
    expect(wrapper.text()).not.toContain('Alpha feed')
    expect(usePersistedBooleanState('nexow-library-apps-open', true).value).toBe(false)
    usePersistedBooleanState('nexow-library-apps-open', true).value = true
  })
})
