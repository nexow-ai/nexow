// The Data tab: picks the first visible collection, asks the data composable for its
// first page, re-queries on collection / page / sort / filter changes, opens a row in
// the inspector, routes Save / Delete to the composable, and exports through a Blob
// download. The table itself is stubbed (UTable is covered by Nuxt UI); the inspector
// is stubbed to a button pair so the write wiring can be asserted.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { computed, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import AppDataTab from '~/components/widgets/app/AppDataTab.vue'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'

const APP = JSON.parse(readFileSync(join(process.cwd(), 'i18n/locales/en/widget.json'), 'utf8')).widget.app
const EN = APP.data

const appState = {
  deploymentId: ref<string | null>('dep-1'),
  loaded: ref(true),
  loading: ref(false),
  error: ref<string | null>(null)
}
const retry = vi.fn(async () => {})
vi.mock('~/composables/widgets/useWidgetApp', () => ({
  useWidgetApp: () => ({
    own: computed(() => (appState.deploymentId.value ? { id: appState.deploymentId.value } : null)),
    deploymentId: computed(() => appState.deploymentId.value),
    loaded: appState.loaded,
    loading: appState.loading,
    error: appState.error,
    load: vi.fn(async () => {}),
    retry
  })
}))

const ROWS = [
  { id: 'r1', data: { symbol: 'BTC', price: 1 }, created_by: null, created_at: '2026-10-19T10:00:00Z', updated_at: '2026-10-19T10:00:00Z' },
  { id: 'r2', data: { symbol: 'ETH', price: 2 }, created_by: null, created_at: '2026-10-19T10:00:00Z', updated_at: '2026-10-19T10:00:00Z' }
]
const data = {
  rows: ref(ROWS),
  total: ref(2),
  loading: ref(false),
  error: ref<string | null>(null),
  live: ref(true),
  liveRev: ref(0),
  counts: ref<Record<string, number>>({ quotes: 2, notes: 0 }),
  query: vi.fn(async () => ({ rows: ROWS, total: 2 })),
  loadCounts: vi.fn(async () => {}),
  updateRow: vi.fn(async () => true),
  deleteRow: vi.fn(async () => true),
  exportCsv: vi.fn(async () => 'id\r\nr1'),
  refetch: vi.fn(async () => {}),
  start: vi.fn(),
  stop: vi.fn()
}
vi.mock('~/composables/widgets/useWidgetAppData', async (importOriginal) => {
  const original = await importOriginal<typeof import('~/composables/widgets/useWidgetAppData')>()
  return {
    ...original,
    useWidgetAppData: (_dep: unknown, manifest: () => { collections?: Record<string, { read: string; schema?: Record<string, string> }> } | null) => ({
      ...data,
      collections: computed(() => original.visibleCollections(manifest() as never))
    })
  }
})

const MANIFEST = {
  version: 1, slug: 'btc-desk', name: 'BTC Desk',
  collections: { quotes: { read: 'public', schema: { symbol: 'string', price: 'number' } }, notes: { read: 'members' } }
}
const FILES = [
  { path: 'index.js', code: 'export function render(){}' },
  { path: 'app.json', code: JSON.stringify(MANIFEST) },
  { path: 'backend/index.js', code: 'export default {}' }
]

const stubs = {
  WidgetsAppDataTable: {
    props: ['rows', 'total', 'page', 'sort', 'filter', 'fields', 'live'],
    emits: ['update:sort', 'update:filter', 'update:page', 'select', 'export'],
    template: '<div class="table-stub" :data-fields="fields.join(\',\')" :data-total="total" :data-live="live">'
      + '<button class="pick" @click="$emit(\'select\', rows[0])">pick</button>'
      + '<button class="sort" @click="$emit(\'update:sort\', { field: \'price\', dir: \'asc\' })">sort</button>'
      + '<button class="filter" @click="$emit(\'update:filter\', { field: \'symbol\', value: \'BTC\' })">filter</button>'
      + '<button class="next" @click="$emit(\'update:page\', 1)">next</button>'
      + '<button class="export" @click="$emit(\'export\')">export</button>'
      + '</div>'
  },
  WidgetsAppRowInspector: {
    props: ['open', 'row', 'canEdit', 'busy'],
    emits: ['save', 'delete', 'update:open'],
    template: '<div v-if="open" class="inspector-stub" :data-row="row && row.id" :data-can-edit="canEdit">'
      + '<button class="save" @click="$emit(\'save\', { symbol: \'BTC\', price: 9 })">save</button>'
      + '<button class="del" @click="$emit(\'delete\')">del</button>'
      + '</div>'
  }
}

async function mount(props: Record<string, unknown> = {}) {
  const w = await mountSuspended(AppDataTab, {
    props: { widgetId: 'w1', files: FILES, lineageId: 'lin-1', ...props },
    global: { stubs }
  })
  await flushPromises()
  return w
}

beforeEach(() => {
  appState.deploymentId.value = 'dep-1'
  appState.loaded.value = true
  appState.loading.value = false
  appState.error.value = null
  retry.mockClear()
  for (const fn of [data.query, data.loadCounts, data.updateRow, data.deleteRow, data.exportCsv]) fn.mockClear()
})

describe('WidgetsAppDataTab', () => {
  it('lists the collections with counts and opens the first', async () => {
    const w = await mount()
    const names = w.findAll('.app-data-collections button').map((b) => b.attributes('data-collection'))
    expect(names).toEqual(['quotes', 'notes'])
    expect(w.find('[data-collection="quotes"]').attributes('aria-pressed')).toBe('true')
    expect(w.find('[data-collection="quotes"]').text()).toContain('2')
    expect(data.query).toHaveBeenCalledWith(expect.objectContaining({ collection: 'quotes', page: 0, pageSize: 50 }))
    // Schema columns lead when declared.
    expect(w.find('.table-stub').attributes('data-fields')).toBe('symbol,price')
    expect(w.find('.app-data-read').text()).toBe(EN.readBy.public)
  })

  it('switching collection resets paging and filter and re-queries', async () => {
    const w = await mount()
    await w.find('.table-stub .next').trigger('click')
    await flushPromises()
    expect(data.query).toHaveBeenLastCalledWith(expect.objectContaining({ collection: 'quotes', page: 1 }))
    await w.find('[data-collection="notes"]').trigger('click')
    await flushPromises()
    expect(data.query).toHaveBeenLastCalledWith(expect.objectContaining({ collection: 'notes', page: 0, where: null }))
  })

  it('sort and filter changes go back to page 0 with the new terms', async () => {
    const w = await mount()
    await w.find('.table-stub .sort').trigger('click')
    await flushPromises()
    expect(data.query).toHaveBeenLastCalledWith(expect.objectContaining({ sort: { field: 'price', dir: 'asc' }, page: 0 }))
    await w.find('.table-stub .filter').trigger('click')
    await flushPromises()
    expect(data.query).toHaveBeenLastCalledWith(expect.objectContaining({ where: { field: 'symbol', value: 'BTC' }, page: 0 }))
  })

  it('a row click opens the inspector; Save / Delete write through the composable', async () => {
    const w = await mount()
    expect(w.find('.inspector-stub').exists()).toBe(false)
    await w.find('.table-stub .pick').trigger('click')
    const inspector = w.find('.inspector-stub')
    expect(inspector.attributes('data-row')).toBe('r1')
    expect(inspector.attributes('data-can-edit')).toBe('true')

    await inspector.find('.save').trigger('click')
    await flushPromises()
    expect(data.updateRow).toHaveBeenCalledWith('quotes', 'r1', { symbol: 'BTC', price: 9 })
    expect(w.find('.inspector-stub').exists()).toBe(false)

    await w.find('.table-stub .pick').trigger('click')
    await w.find('.inspector-stub .del').trigger('click')
    await flushPromises()
    expect(data.deleteRow).toHaveBeenCalledWith('quotes', 'r1')
  })

  it('Export CSV downloads the collection through a Blob URL', async () => {
    const created: Blob[] = []
    const createObjectURL = vi.fn((b: Blob) => { created.push(b); return 'blob:x' })
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const w = await mount()
    await w.find('.table-stub .export').trigger('click')
    await flushPromises()
    expect(data.exportCsv).toHaveBeenCalledWith('quotes', expect.objectContaining({ where: null }))
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(created[0]!.type).toContain('text/csv')
    expect(click).toHaveBeenCalledTimes(1)
    click.mockRestore()
  })

  it('without a deployment it says so instead of querying, with the way to the Backend tab', async () => {
    appState.deploymentId.value = null
    const w = await mount()
    expect(w.text()).toContain(EN.notDeployed)
    expect(w.find('.table-stub').exists()).toBe(false)
    await w.findAll('button').find((b) => b.text().trim() === APP.openBackend)!.trigger('click')
    expect(useWidgetEditorTab().get('w1')).toBe('backend')
  })

  // The record is read after the tab mounts: no lineage yet is "loading", never a verdict.
  it('shows a skeleton while the lineage / first status read are on their way', async () => {
    const early = await mount({ lineageId: undefined })
    expect(early.find('[aria-busy="true"]').exists()).toBe(true)
    expect(early.text()).not.toContain(EN.notDeployed)

    appState.loaded.value = false
    const reading = await mount()
    expect(reading.find('[aria-busy="true"]').exists()).toBe(true)
    expect(reading.find('.table-stub').exists()).toBe(false)
  })

  // It used to fall through to an empty table with nothing saying why.
  it('a failed status read shows the error and Retry instead of an empty table', async () => {
    appState.loaded.value = false
    appState.error.value = 'Could not read the deployment: timeout'
    const w = await mount()
    expect(w.text()).toContain(APP.loadFailed)
    expect(w.text()).toContain('Could not read the deployment: timeout')
    expect(w.find('.table-stub').exists()).toBe(false)
    await w.findAll('button').find((b) => b.text().trim() === APP.retry)!.trigger('click')
    expect(retry).toHaveBeenCalled()
  })
})
