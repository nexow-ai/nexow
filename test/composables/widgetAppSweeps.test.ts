import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

// A widget installed as an app must outlive the canvas: its icon on someone's phone points at
// this record, so closing it here, or the orphan sweep finding it on no screen, must not delete it.

const state = vi.hoisted(() => ({ records: new Map<string, unknown>(), deleted: [] as string[], notified: [] as string[] }))
vi.mock('~/widgets/db', async (original) => ({
  ...await original<typeof import('~/widgets/db')>(),
  getWidgetRecord: async (id: string) => state.records.get(id),
  getAllWidgetIds: async () => [...state.records.keys()],
  deleteWidgetRecord: async (id: string) => { state.deleted.push(id) },
  saveToLibrary: async () => ({ id: 'entry-1' }),
  getLibrary: async () => [],
  mergeLibraryEntryHistory: async () => undefined,
  copyThumbnail: async () => undefined
}))
vi.mock('~/utils/notify', async (original) => ({
  ...await original<typeof import('~/utils/notify')>(),
  notify: (input: { title?: string }) => { state.notified.push(input.title ?? '') }
}))
mockNuxtImport('usePersistedBooleanState', () => () => ({ value: false }))

const version = { id: 'v1', code: 'x', prompt: 'p', createdAt: 1 }
const icons = { any192: 'https://x/1.png', any512: 'https://x/2.png', maskable512: 'https://x/3.png', apple180: 'https://x/4.png' }
const withApp = { widgetId: 'app-1', versions: [version], activeVersionId: 'v1', pwa: { name: 'App', shortName: 'App', accent: '#000000', icons, installedAt: 1, updatedAt: 1 } }
const plain = { widgetId: 'plain-1', versions: [version], activeVersionId: 'v1' }

beforeEach(() => {
  state.records.clear()
  state.deleted.length = 0
  state.notified.length = 0
  state.records.set('app-1', withApp)
  state.records.set('plain-1', plain)
})

describe('a widget with an installed app', () => {
  it('keeps its record when closed, and says the app keeps working', async () => {
    const { useWidgetLibrary } = await import('~/composables/library/useWidgetLibrary')
    await useWidgetLibrary().archiveWidget({ id: 'app-1', title: 'App' })
    expect(state.deleted).toEqual([])
    expect(state.notified).toHaveLength(1)
  })

  it('still deletes an ordinary widget on close', async () => {
    const { useWidgetLibrary } = await import('~/composables/library/useWidgetLibrary')
    await useWidgetLibrary().archiveWidget({ id: 'plain-1', title: 'Plain' })
    expect(state.deleted).toEqual(['plain-1'])
    expect(state.notified).toHaveLength(0)
  })

  it('is left alone by the orphan sweep, while a real orphan is still rescued', async () => {
    const { useWidgetLibrary } = await import('~/composables/library/useWidgetLibrary')
    await useWidgetLibrary().recoverOrphans([])
    expect(state.deleted).toEqual(['plain-1'])
  })
})
