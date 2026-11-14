// The Data tab of a widget without a backend: what its Public API stored.
//
// Driven through a stubbed $fetch so useWidgetApiRecords runs for real against the
// route's contract (server/api/widgets/api/records.post.ts, pinned in its own suite).
// The table and inspector are the app Data tab's, stubbed to what this tab hands them
// and what they emit. Pinned: every state the route can answer is drawn as itself —
// never an empty table standing in for "not yours" or "never published" — and a delete
// or an edit goes out with the row's KEY and is followed by a re-read.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import ApiRecordsTab from '~/components/widgets/ApiRecordsTab.vue'
import type { WidgetApiSpec } from '~/widgets/apiSpec'

const state = vi.hoisted(() => ({
  setTab: vi.fn(),
  answers: {} as Record<string, unknown>,
  calls: [] as Record<string, unknown>[],
  fail: null as string | null
}))

vi.mock('~/composables/widgets/useWidgetEditorTab', () => ({
  useWidgetEditorTab: () => ({ set: state.setTab, get: () => 'data', open: vi.fn(), clear: vi.fn(), tabs: { value: {} } })
}))

const fetchMock = vi.fn(async (_url: string, opts: { body: Record<string, unknown> }) => {
  state.calls.push(opts.body)
  const op = String(opts.body.op)
  if (state.fail === op) throw Object.assign(new Error('boom'), { data: { statusMessage: 'Could not read this widget\'s API' } })
  return state.answers[op]
})

const SPEC: WidgetApiSpec = {
  version: 1,
  controllers: [{
    name: 'list',
    endpoints: [{
      name: 'join', method: 'POST', auth: 'public',
      steps: [{ op: 'records.put', as: 'r', collection: 'waitlist', data: { email: { $ref: 'input.email' } } }]
    }]
  }]
}

const ROWS = [
  { id: 'k2', data: { email: 'b@x.io' }, created_by: null, created_at: '2026-11-02T00:00:00Z', updated_at: '2026-11-02T00:00:00Z' },
  { id: 'k1', data: { email: 'a@x.io', plan: 'pro' }, created_by: null, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' }
]

const stubs = {
  WidgetsAppDataTable: {
    props: ['collection', 'rows', 'total', 'fields', 'live', 'error', 'emptyHint'],
    emits: ['select', 'refresh'],
    template: '<div class="table-stub" :data-collection="collection" :data-total="total" :data-fields="(fields || []).join(\',\')" :data-live="String(live)" :data-error="error || \'\'" :data-hint="emptyHint">'
      + '<button v-for="r in rows" :key="r.id" class="row" :data-id="r.id" @click="$emit(\'select\', r)">{{ r.id }}</button>'
      + '<button class="refresh" @click="$emit(\'refresh\')">refresh</button></div>'
  },
  WidgetsAppRowInspector: {
    props: ['open', 'row', 'canEdit', 'deleteDescription'],
    emits: ['save', 'delete'],
    template: '<div v-if="open" class="inspector-stub" :data-can-edit="String(canEdit)" :data-delete="deleteDescription">'
      + '<button class="save" @click="$emit(\'save\', { email: \'fixed@x.io\' })">save</button>'
      + '<button class="del" @click="$emit(\'delete\')">delete</button></div>'
  }
}

async function mount(props: { lineageId?: string, spec?: WidgetApiSpec | null } = { lineageId: 'lin-1', spec: SPEC }) {
  const wrapper = await mountSuspended(ApiRecordsTab, { props: { widgetId: 'w1', ...props }, global: { stubs } })
  await flushPromises()
  return wrapper
}

function opsCalled(): string[] {
  return state.calls.map((c) => String(c.op))
}

describe('ApiRecordsTab', () => {
  beforeEach(() => {
    vi.stubGlobal('$fetch', fetchMock)
    fetchMock.mockClear()
    state.setTab.mockReset()
    state.calls = []
    state.fail = null
    state.answers = {
      collections: { state: 'ok', collections: [{ name: 'waitlist', count: 2 }, { name: 'old_votes', count: 1 }] },
      list: { rows: ROWS, total: 2 },
      put: { ok: true },
      delete: { ok: true }
    }
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('asks for nothing until the lineage is known, and shows a skeleton', async () => {
    const wrapper = await mount({ spec: SPEC })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true)
  })

  it('sends the spec\'s collections, lists what comes back with counts, and opens the first', async () => {
    const wrapper = await mount()
    expect(state.calls[0]).toEqual({ lineageId: 'lin-1', op: 'collections', declared: ['waitlist'] })
    const names = wrapper.findAll('[data-collection]').filter((b) => b.element.tagName === 'BUTTON')
    expect(names.map((b) => b.attributes('data-collection'))).toEqual(['waitlist', 'old_votes'])
    expect(names[0]!.text()).toContain('2')
    const table = wrapper.get('.table-stub')
    expect(table.attributes('data-collection')).toBe('waitlist')
    expect(table.attributes('data-total')).toBe('2')
    expect(table.attributes('data-fields')).toBe('email,plan')
    expect(table.attributes('data-live')).toBe('false')
    expect(table.attributes('data-hint')).toMatch(/public api/i)
    expect(state.calls.find((c) => c.op === 'list')).toMatchObject({ collection: 'waitlist', page: 0 })
    expect(wrapper.text()).toMatch(/only you can see/i)
  })

  it('switching collection reads that one', async () => {
    const wrapper = await mount()
    await wrapper.get('button[data-collection="old_votes"]').trigger('click')
    await flushPromises()
    expect(state.calls.filter((c) => c.op === 'list').at(-1)).toMatchObject({ collection: 'old_votes', page: 0 })
  })

  it('an installed copy says the records are its author\'s — no table, no row read', async () => {
    state.answers.collections = { state: 'forbidden', collections: [] }
    const wrapper = await mount()
    expect(wrapper.text()).toMatch(/only the author sees this data/i)
    expect(wrapper.find('.table-stub').exists()).toBe(false)
    expect(opsCalled()).toEqual(['collections'])
  })

  it('never published: says so and offers the Backend tab, where publishing lives', async () => {
    state.answers.collections = { state: 'unpublished', collections: [] }
    const wrapper = await mount()
    expect(wrapper.text()).toMatch(/nothing stored yet/i)
    await wrapper.findAll('button').find((b) => /open backend/i.test(b.text()))!.trigger('click')
    expect(state.setTab).toHaveBeenCalledWith('w1', 'backend')
  })

  it('a failed read says so and Retry asks again', async () => {
    state.fail = 'collections'
    const wrapper = await mount()
    expect(wrapper.text()).toMatch(/couldn't read this widget's data/i)
    state.fail = null
    await wrapper.findAll('button').find((b) => /retry/i.test(b.text()))!.trigger('click')
    await flushPromises()
    expect(wrapper.find('.table-stub').exists()).toBe(true)
  })

  it('delete and edit go out with the row key, then re-read', async () => {
    const wrapper = await mount()
    await wrapper.get('.row[data-id="k1"]').trigger('click')
    expect(wrapper.get('.inspector-stub').attributes('data-can-edit')).toBe('true')
    expect(wrapper.get('.inspector-stub').attributes('data-delete')).toMatch(/can't be undone/i)

    state.calls = []
    await wrapper.get('.save').trigger('click')
    await flushPromises()
    expect(state.calls[0]).toEqual({ lineageId: 'lin-1', op: 'put', collection: 'waitlist', key: 'k1', data: { email: 'fixed@x.io' } })
    expect(opsCalled()).toEqual(['put', 'collections', 'list'])

    await wrapper.get('.row[data-id="k2"]').trigger('click')
    state.calls = []
    await wrapper.get('.del').trigger('click')
    await flushPromises()
    expect(state.calls[0]).toEqual({ lineageId: 'lin-1', op: 'delete', collection: 'waitlist', key: 'k2' })
    expect(opsCalled()).toEqual(['delete', 'collections', 'list'])
  })

  it('a full widget reads as a sentence on the table', async () => {
    state.answers.put = { ok: false, error: 'full' }
    const wrapper = await mount()
    await wrapper.get('.row[data-id="k1"]').trigger('click')
    await wrapper.get('.save').trigger('click')
    await flushPromises()
    expect(wrapper.get('.table-stub').attributes('data-error')).toMatch(/10,000/)
    expect(wrapper.find('.inspector-stub').exists()).toBe(true)
  })
})
