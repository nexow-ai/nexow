import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useHomeWidgetPreview } from '~/composables/widgets/useHomeWidgetPreview'
import { setStorageMode } from '~/sync/mode'
import { isGlanceStale } from '~/native/glancePreview'

interface QueryResult {
  data: { data: unknown, deleted: boolean } | null
  error: { message: string } | null
}
const owner = ref<string | null>('owner-a')
const read = vi.fn((): Promise<QueryResult> => Promise.resolve({ data: null, error: null }))
const filters: [string, unknown][] = []
const client = {
  from: vi.fn((_table: string) => {
    const chain = {
      select: vi.fn((_columns: string) => chain),
      eq: (column: string, value: unknown) => { filters.push([column, value]); return chain },
      maybeSingle: read
    }
    return chain
  })
}
mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => ({ userId: owner }))

const at = Date.UTC(2026, 10, 12, 9)
const metric = { v: 1, template: 'metric', value: '42', updatedAt: at, staleAfter: 60 }
let scope: EffectScope
let sheet: ReturnType<typeof useHomeWidgetPreview>
const preview = () => sheet
const stored = (data: unknown): QueryResult => ({ data: { data, deleted: false }, error: null })

beforeEach(() => {
  scope = effectScope()
  owner.value = 'owner-a'
  setStorageMode('cloud')
  filters.length = 0
  read.mockReset().mockResolvedValue({ data: null, error: null })
  client.from.mockClear()
  sheet = scope.run(() => useHomeWidgetPreview())!
})
afterEach(() => {
  preview().close()
  scope.stop()
  setStorageMode('local')
})

describe('useHomeWidgetPreview', () => {
  it('reads only this owner’s stored summary and preserves its original age', async () => {
    read.mockResolvedValue(stored({ ...metric, title: '  Actual\n data  ' }))
    const glance = await preview().loadGlance('widget-a')
    expect(client.from).toHaveBeenCalledWith('user_docs')
    expect(filters).toEqual([['user_id', 'owner-a'], ['collection', 'glance'], ['doc_id', 'widget-a']])
    expect(glance).toMatchObject({ title: 'Actual data', value: '42', updatedAt: at })
    expect(isGlanceStale(glance!, at + 120_000)).toBe(true)
  })

  it.each([
    null, [], 'data', 42, true,
    { ...metric, v: undefined }, { ...metric, v: 2 }, { ...metric, v: '1' },
    { ...metric, updatedAt: undefined }, { ...metric, updatedAt: '123' },
    { ...metric, updatedAt: 0 }, { ...metric, updatedAt: -1 },
    { ...metric, updatedAt: NaN }, { ...metric, updatedAt: Infinity },
    { ...metric, template: 'unknown' }, { ...metric, value: '' },
    { v: 1, template: 'list', items: [], updatedAt: at },
    { v: 1, template: 'progress', value: 4, goal: 0, updatedAt: at },
    { v: 1, template: 'sparkline', points: [1], updatedAt: at }
  ].map((raw) => ({ raw })))('does not present an invalid stored payload as native data: $raw', async ({ raw }) => {
    read.mockResolvedValue(stored(raw))
    expect(await preview().loadGlance('widget-a')).toBeNull()
  })

  it('treats missing or deleted summaries as not ready', async () => {
    const sheet = preview()
    expect(await sheet.loadGlance('widget-a')).toBeNull()
    read.mockResolvedValue({ data: { data: metric, deleted: true }, error: null })
    expect(await sheet.loadGlance('widget-a')).toBeNull()
  })

  it('keeps local mode and sign-in unavailability distinct from absent data', async () => {
    const sheet = preview()
    setStorageMode('local')
    expect(sheet.unavailableReason.value).toBe('local')
    expect(await sheet.loadGlance('widget-a')).toBeNull()
    setStorageMode('cloud')
    owner.value = null
    expect(sheet.unavailableReason.value).toBe('signedOut')
    expect(await sheet.loadGlance('widget-a')).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it('surfaces backend and network failures instead of calling them absent data', async () => {
    const sheet = preview()
    read.mockResolvedValue({ data: null, error: { message: 'Permission denied' } })
    await expect(sheet.loadGlance('widget-a')).rejects.toMatchObject({ message: 'Permission denied' })
    read.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(sheet.loadGlance('widget-a')).rejects.toThrow('Failed to fetch')
  })

  it('discards an old account response even after A → B → A', async () => {
    let resolve!: (result: QueryResult) => void
    read.mockReturnValue(new Promise((done) => { resolve = done }))
    const sheet = preview()
    const pending = sheet.loadGlance('widget-a')
    owner.value = 'owner-b'
    owner.value = 'owner-a'
    expect(sheet.contextVersion.value).toBe(2)
    resolve(stored(metric))
    expect(await pending).toBeNull()
  })

  it('discards a cloud response when storage switches away and back', async () => {
    let resolve!: (result: QueryResult) => void
    read.mockReturnValue(new Promise((done) => { resolve = done }))
    const sheet = preview()
    const pending = sheet.loadGlance('widget-a')
    setStorageMode('local')
    setStorageMode('cloud')
    resolve(stored(metric))
    expect(await pending).toBeNull()
  })
})
