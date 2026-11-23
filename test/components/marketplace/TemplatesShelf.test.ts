// The Marketplace's Templates tab.
//
// What is protected: the tab shows the registry's templates in the registry's order,
// each card with its picture, name and shelf; search and the shelf chips narrow it
// locally; opening a card adds nothing; Install asks which screen and only then goes
// through the ONE install path every listing takes, onto THAT screen, with the button
// busy and every other one disabled until it lands; a failure says so
// in a toast; and loading, an unreadable registry, an empty one and a search with no
// match are four different views, not one grey line.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import TemplatesShelf from '~/components/marketplace/TemplatesShelf.vue'

const { registry, installOrPrice, openMarketItem, notify } = vi.hoisted(() => ({
  registry: { answer: (): Promise<{ data: unknown; error: unknown }> => Promise.resolve({ data: [], error: null }) },
  installOrPrice: vi.fn(),
  openMarketItem: vi.fn(),
  notify: vi.fn()
}))

mockNuxtImport('useSupabaseClient', () => () => {
  const builder: Record<string, unknown> = {
    then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
      registry.answer().then(resolve, reject)
  }
  for (const method of ['select', 'eq', 'order']) builder[method] = () => builder
  return { from: () => builder }
})
mockNuxtImport('useAssetInstall', () => () => ({ installOrPrice }))
mockNuxtImport('useDashboards', () => () => ({
  workspaces: ref([
    { id: 'ws-1', name: 'Home', dashboards: [{ id: 'screen-a', name: 'Main' }, { id: 'screen-b', name: 'Charts' }] }
  ])
}))
mockNuxtImport('useMarketplacePanel', () => () => ({ openMarketItem }))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify
}))

function row(slug: string, sort: number, asset: Record<string, unknown> = {}) {
  return {
    slug,
    asset_id: `asset-${slug}`,
    root_id: `root-${slug}`,
    version: 1,
    sort,
    starter: true,
    asset: { id: `asset-${slug}`, kind: 'widget', title: slug, description: '', category: 'other', tags: [], connectors: [], media: [], price_usdc: 0, ...asset }
  }
}

const ROWS = [
  row('fx-board', 2, { title: 'FX board', category: 'economy' }),
  row('snake-game', 1, { title: 'Snake', category: 'games', media: [{ type: 'image', url: 'https://cdn.example.com/snake.jpg' }] }),
  row('task-list', 0, { title: 'Task list', category: 'productivity', description: 'Things to do' })
]

const answerWith = (data: unknown, error: unknown = null) => {
  registry.answer = () => Promise.resolve({ data, error })
}

// The screen picker has its own suite (InstallTargetModal.test.ts): here it only has to
// be asked, and to answer with a screen.
const PickerStub = defineComponent({
  props: { open: Boolean, title: String, busy: Boolean },
  emits: ['update:open', 'confirm'],
  setup(props, { emit }) {
    const pick = ref('')
    return () => props.open
      ? h('div', { 'data-testid': 'install-target-stub', 'data-title': props.title }, [
          h('input', { 'data-screen': '', onInput: (e: Event) => { pick.value = (e.target as HTMLInputElement).value } }),
          h('button', { 'data-action': 'confirm-install', onClick: () => emit('confirm', pick.value) }),
          h('button', { 'data-action': 'cancel-install', onClick: () => emit('update:open', false) })
        ])
      : null
  }
})

async function mount() {
  const wrapper = await mountSuspended(TemplatesShelf, { global: { stubs: { MarketplaceInstallTargetModal: PickerStub } } })
  await flushPromises()
  return wrapper
}

type Wrapper = Awaited<ReturnType<typeof mount>>
const cards = (wrapper: Wrapper) => wrapper.findAll('[data-testid="template-card"]')
const slugs = (wrapper: Wrapper) => cards(wrapper).map((c) => c.attributes('data-template'))
const addButton = (wrapper: Wrapper, slug: string) =>
  wrapper.find(`[data-template="${slug}"] [data-action="add-template"]`)
const picker = (wrapper: Wrapper) => wrapper.find('[data-testid="install-target-stub"]')
async function confirmOn(wrapper: Wrapper, screenId: string) {
  await picker(wrapper).find('input[data-screen]').setValue(screenId)
  await picker(wrapper).find('[data-action="confirm-install"]').trigger('click')
}
const chip = (wrapper: Wrapper, label: string) =>
  wrapper.findAll('button.filter-chip').find((b) => b.text().trim() === label)!

describe('MarketplaceTemplatesShelf', () => {
  beforeEach(() => {
    useState('nexow-widget-templates').value = null
    installOrPrice.mockReset()
    openMarketItem.mockReset()
    notify.mockReset()
    answerWith(ROWS)
  })

  it('lists the templates in the registry’s order, each with its name and shelf', async () => {
    const wrapper = await mount()
    expect(slugs(wrapper)).toEqual(['task-list', 'snake-game', 'fx-board'])
    const [tasks, snake, fx] = cards(wrapper)
    expect(tasks!.text()).toContain('Task list')
    expect(tasks!.text()).toContain('Productivity')
    expect(snake!.text()).toContain('Games')
    // "economy" is the catalogue's word; the shelf is Markets, as on the phone.
    expect(fx!.text()).toContain('Markets')
  })

  it('draws the listing’s cover, and generated art for a template with no picture', async () => {
    const wrapper = await mount()
    expect(wrapper.find('[data-template="snake-game"] img').attributes('src')).toBe('https://cdn.example.com/snake.jpg')
    const bare = wrapper.find('[data-template="fx-board"]')
    expect(bare.find('img').exists()).toBe(false)
    expect(bare.find('[data-testid="template-card-art"]').exists()).toBe(true)
  })

  it('offers the twelve shelves as chips, in the phone app’s order, with no sort or price', async () => {
    const wrapper = await mount()
    expect(wrapper.findAll('button.filter-chip').map((b) => b.text().trim())).toEqual([
      'Productivity', 'Habits & Health', 'Journal', 'Money', 'Markets', 'Games',
      'Sport', 'News', 'Weather & World', 'Learning', 'Tools', 'Fun'
    ])
    expect(wrapper.find('.sort-switch').exists()).toBe(false)
  })

  it('a shelf chip narrows the grid, and lifts on a second press', async () => {
    const wrapper = await mount()
    await chip(wrapper, 'Games').trigger('click')
    expect(slugs(wrapper)).toEqual(['snake-game'])
    await chip(wrapper, 'Games').trigger('click')
    expect(slugs(wrapper)).toHaveLength(3)
  })

  it('search follows the typing and reads titles, descriptions and shelves', async () => {
    const wrapper = await mount()
    const input = wrapper.find('input')
    expect(input.attributes('placeholder')).toBe('Search templates…')
    await input.setValue('things')
    expect(slugs(wrapper)).toEqual(['task-list'])
    await input.setValue('markets')
    expect(slugs(wrapper)).toEqual(['fx-board'])
  })

  it('a search with no match shows the filters to lift, and clearing brings the grid back', async () => {
    const wrapper = await mount()
    await wrapper.find('input').setValue('zzz')
    await chip(wrapper, 'Games').trigger('click')
    expect(cards(wrapper)).toHaveLength(0)
    expect(wrapper.text()).toContain('Nothing matches those filters')
    expect(wrapper.find('button[aria-label="Remove the Games filter"]').exists()).toBe(true)
    // Nothing here for a visitor to publish.
    expect(wrapper.text()).not.toContain('Publish a widget')

    const clear = wrapper.findAll('button').find((b) => b.text().trim() === 'Clear filters')!
    await clear.trigger('click')
    expect(cards(wrapper)).toHaveLength(3)
  })

  it('shows card ghosts while the first read is out', async () => {
    let land!: (value: { data: unknown; error: unknown }) => void
    registry.answer = () => new Promise((resolve) => { land = resolve })
    const wrapper = await mount()
    expect(wrapper.find('[data-testid="templates-loading"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Loading templates')
    expect(cards(wrapper)).toHaveLength(0)

    land({ data: ROWS, error: null })
    await flushPromises()
    expect(wrapper.find('[data-testid="templates-loading"]').exists()).toBe(false)
    expect(cards(wrapper)).toHaveLength(3)
  })

  it('says the registry could not be read, and Retry reads it again', async () => {
    answerWith(null, new Error('offline'))
    const wrapper = await mount()
    expect(wrapper.find('[data-testid="templates-error"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Couldn’t load the templates')

    answerWith(ROWS)
    await wrapper.find('[data-action="retry-templates"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="templates-error"]').exists()).toBe(false)
    expect(cards(wrapper)).toHaveLength(3)
  })

  it('keeps the templates already shown when a later read fails', async () => {
    const first = await mount()
    expect(cards(first)).toHaveLength(3)
    first.unmount()

    answerWith(null, new Error('offline'))
    const wrapper = await mount()
    expect(wrapper.find('[data-testid="templates-error"]').exists()).toBe(false)
    expect(cards(wrapper)).toHaveLength(3)
  })

  it('says so when the registry holds no templates', async () => {
    answerWith([])
    const wrapper = await mount()
    expect(wrapper.find('[data-testid="templates-empty"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('No templates yet')
    expect(wrapper.text()).not.toContain('Clear filters')
  })

  it('Install asks which screen first, and adds nothing until one is confirmed', async () => {
    const wrapper = await mount()
    expect(addButton(wrapper, 'snake-game').text()).toContain('Install')
    await addButton(wrapper, 'snake-game').trigger('click')
    expect(picker(wrapper).exists()).toBe(true)
    expect(picker(wrapper).attributes('data-title')).toBe('Snake')
    expect(installOrPrice).not.toHaveBeenCalled()
    // Backing out installs nothing.
    await picker(wrapper).find('[data-action="cancel-install"]').trigger('click')
    expect(picker(wrapper).exists()).toBe(false)
    expect(installOrPrice).not.toHaveBeenCalled()
  })

  it('installs onto the chosen screen, busy until it lands', async () => {
    let land!: (value: { kind?: string }) => void
    installOrPrice.mockImplementation(() => new Promise((resolve) => { land = resolve }))
    const wrapper = await mount()

    await addButton(wrapper, 'snake-game').trigger('click')
    await confirmOn(wrapper, 'screen-b')
    expect(installOrPrice).toHaveBeenCalledExactlyOnceWith('asset-snake-game', 'canvas', { screenId: 'screen-b' })
    // This card's button is working; every button waits its turn.
    expect(addButton(wrapper, 'snake-game').text()).toContain('Installing…')
    expect(addButton(wrapper, 'snake-game').attributes('disabled')).toBeDefined()
    expect(addButton(wrapper, 'task-list').attributes('disabled')).toBeDefined()

    // A second press while it is out starts nothing.
    await addButton(wrapper, 'task-list').trigger('click')
    expect(installOrPrice).toHaveBeenCalledTimes(1)

    land({ kind: 'widget' })
    await flushPromises()
    expect(addButton(wrapper, 'snake-game').attributes('disabled')).toBeUndefined()
    expect(picker(wrapper).exists()).toBe(false)
    expect(notify).toHaveBeenCalledExactlyOnceWith({ level: 'success', title: 'Snake installed on Charts' })
  })

  it('a failed install says so in a toast and frees the buttons', async () => {
    installOrPrice.mockRejectedValue(new Error('boom'))
    const wrapper = await mount()
    await addButton(wrapper, 'task-list').trigger('click')
    await confirmOn(wrapper, 'screen-a')
    await flushPromises()
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      level: 'error',
      title: 'Couldn’t install Task list.'
    })
    expect(addButton(wrapper, 'task-list').attributes('disabled')).toBeUndefined()
  })

  it('an install that returns nothing is a failure, not a silent success', async () => {
    installOrPrice.mockResolvedValue({})
    const wrapper = await mount()
    await addButton(wrapper, 'task-list').trigger('click')
    await confirmOn(wrapper, 'screen-a')
    await flushPromises()
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }))
  })

  it('a priced template opens its listing — where buying happens — instead of failing', async () => {
    installOrPrice.mockResolvedValue({ payment: { priceUsdc: 5 } })
    const wrapper = await mount()
    await addButton(wrapper, 'fx-board').trigger('click')
    await confirmOn(wrapper, 'screen-a')
    await flushPromises()
    expect(openMarketItem).toHaveBeenCalledExactlyOnceWith('asset-fx-board')
    expect(notify).not.toHaveBeenCalled()
  })

  it('opening a card (to look at it or try it) adds nothing', async () => {
    const wrapper = await mount()
    await wrapper.find('[data-template="snake-game"] button[aria-label="Open Snake"]').trigger('click')
    expect(openMarketItem).toHaveBeenCalledExactlyOnceWith('asset-snake-game')
    expect(installOrPrice).not.toHaveBeenCalled()
  })
})
