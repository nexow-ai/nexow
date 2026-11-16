import { afterEach, describe, it, expect, vi } from 'vitest'
import { useScreenLibrary } from '~/composables/library/useScreenLibrary'
import { addVersion, getScreenLibrary, putWidgetDataItem, setWidgetState, type WidgetMeta } from '~/widgets/db'
import * as capture from '~/marketplace/capture'
import type { Dashboard, Widget } from '~/composables/widgets/useDashboards'
import type { AssetOrigin, ScreenPayload } from '~/marketplace/assetTypes'

// Saved screens. The store runs against the REAL widget DB (fake-indexeddb) the
// way useGroupLibrary's suite does, because the interesting behaviour is exactly
// what capture pulls out of it: a screen is worth an entry only when something on
// it actually runs, and a widget with no generated code is not that.
//
// Unique ids per case: the useState list and the IndexedDB connection are
// module-global and survive between tests in a file.
let n = 0
const uniq = (p: string) => `${p}-${n++}-${Math.round(performance.now())}`

function widget(id: string, over: Partial<Widget> = {}): Widget {
  return { id, fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'W', ...over }
}

function dashboard(name: string, widgets: Widget[]): Dashboard {
  return { id: uniq('d'), name, widgets }
}

function payload(over: Partial<ScreenPayload> = {}): ScreenPayload {
  return { title: 'Payload', widgets: [], groups: [], links: [], ...over }
}

const ORIGIN: AssetOrigin = {
  kind: 'screen',
  assetId: 'a1',
  rootId: 'r1',
  version: 2,
  authorId: 'u1',
  authorUsername: 'ada',
  originAuthorUsername: 'ada',
  installedAt: 1_754_000_000_000
}
const META: WidgetMeta = { description: 'A saved screen', category: 'markets', tags: ['btc'] }

afterEach(() => vi.restoreAllMocks())

describe('useScreenLibrary', () => {
  it('does not persist captured screen data after the originating account changes', async () => {
    const lib = useScreenLibrary()
    let finish!: (screen: ScreenPayload) => void
    const captured = new Promise<ScreenPayload>(resolve => { finish = resolve })
    vi.spyOn(capture, 'captureScreen').mockReturnValueOnce(captured)
    let current = true
    const title = uniq('cancelled-save')
    const pending = lib.saveScreen(dashboard(title, []), { assertCurrent: () => { if (!current) throw new Error('account changed') } })
    current = false
    finish(payload({ title }))
    await expect(pending).rejects.toThrow('account changed')
    expect((await getScreenLibrary()).some(entry => entry.title === title)).toBe(false)
    expect(lib.screenLibrary.value.some(entry => entry.title === title)).toBe(false)
  })
  it('captures a screen with runnable widgets and lists it', async () => {
    const lib = useScreenLibrary()
    const wid = uniq('w')
    await addVersion(wid, { prompt: 'p', code: 'export function render(){}' })

    const name = uniq('screen')
    const entry = await lib.saveScreen(dashboard(name, [widget(wid, { title: 'Chart' })]))

    expect(entry).toBeTruthy()
    expect(entry!.title).toBe(name)
    expect(entry!.screen.widgets).toHaveLength(1)
    expect(entry!.screen.widgets[0]).toMatchObject({ ref: wid, title: 'Chart' })
    expect(lib.screenLibrary.value.some(e => e.id === entry!.id)).toBe(true)
    expect(entry).not.toHaveProperty('resumeSources')
  })

  it('keeps source pointers and a private recovery backup only for an automatic close', async () => {
    const id = uniq('closed-source')
    await addVersion(id, { prompt: 'Tasks', code: 'export function render(){}' })
    await setWidgetState(id, { draft: 'Keep my input', enabled: false, progress: 0 })
    await putWidgetDataItem({ widgetId: id, key: 'task', value: { text: 'Keep', done: true }, updatedAt: 123 })
    const entry = (await useScreenLibrary().saveScreen(dashboard(uniq('closed-screen'), [widget(id)]), { resumeSources: true }))!
    expect(entry.resumeSources).toEqual([{ ref: id, sourceWidgetId: id, runtimeData: {
      state: { draft: 'Keep my input', enabled: false, progress: 0 },
      items: [{ key: 'task', value: { text: 'Keep', done: true }, updatedAt: 123 }]
    } }])
    // The publishable/exportable ScreenPayload remains code-only. Private
    // recovery data belongs only to its owner's screen-library entry.
    expect(entry.screen.widgets[0]).not.toHaveProperty('runtimeData')
    expect(entry.screen.widgets[0]).not.toHaveProperty('sourceWidgetId')
    expect(entry.screen).not.toHaveProperty('resumeSources')
    expect((await getScreenLibrary()).find(saved => saved.id === entry.id)!.resumeSources).toEqual(entry.resumeSources)
  })

  // An empty screen is not worth an entry — saving one would put a dead tile in
  // the library that installs to nothing.
  it('refuses a screen with nothing runnable on it', async () => {
    const lib = useScreenLibrary()
    const name = uniq('empty')

    const entry = await lib.saveScreen(dashboard(name, [widget(uniq('never-built'))]))

    expect(entry).toBeNull()
    expect(lib.screenLibrary.value.some(e => e.title === name)).toBe(false)
  })

  it('drops the widgets that have no code and keeps the rest', async () => {
    const lib = useScreenLibrary()
    const built = uniq('w')
    await addVersion(built, { prompt: 'p', code: 'CODE' })

    const entry = await lib.saveScreen(dashboard(uniq('mixed'), [
      widget(built, { title: 'Kept' }),
      widget(uniq('blank'), { title: 'Dropped' })
    ]))

    expect(entry!.screen.widgets.map(w => w.title)).toEqual(['Kept'])
  })

  it('stores an already-built payload (a marketplace install)', async () => {
    const lib = useScreenLibrary()
    const title = uniq('installed')

    const entry = await lib.addScreenEntry({
      title,
      screen: payload({ widgets: [{ ref: 'r1', title: 'T', fx: 0, fy: 0, fw: 1, fh: 1, code: 'CODE' }] })
    })

    expect(entry.title).toBe(title)
    expect(lib.screenLibrary.value.some(e => e.id === entry.id)).toBe(true)
  })

  it('renames an entry in both the store and the live list', async () => {
    const lib = useScreenLibrary()
    const entry = await lib.addScreenEntry({ title: uniq('before'), screen: payload() })

    await lib.renameScreenEntry(entry.id, '  Renamed  ')
    expect(lib.screenLibrary.value.find(e => e.id === entry.id)?.title).toBe('Renamed')

    await lib.loadScreenLibrary()
    expect(lib.screenLibrary.value.find(e => e.id === entry.id)?.title).toBe('Renamed')
  })

  // A blank rename is a cancelled inline edit, not a request to erase the name.
  it('ignores a blank rename', async () => {
    const lib = useScreenLibrary()
    const title = uniq('keepme')
    const entry = await lib.addScreenEntry({ title, screen: payload() })

    await lib.renameScreenEntry(entry.id, '   ')
    expect(lib.screenLibrary.value.find(e => e.id === entry.id)?.title).toBe(title)
  })

  // Origin is what makes a REpublish an update of the same asset rather than a
  // second listing, so it has to survive a reload.
  it('stamps the publish origin and persists it', async () => {
    const lib = useScreenLibrary()
    const entry = await lib.addScreenEntry({ title: uniq('published'), screen: payload() })

    await lib.stampScreenOrigin(entry.id, ORIGIN, META)
    expect(lib.screenLibrary.value.find(e => e.id === entry.id)?.origin).toEqual(ORIGIN)

    await lib.loadScreenLibrary()
    const reloaded = lib.screenLibrary.value.find(e => e.id === entry.id)
    expect(reloaded?.origin).toEqual(ORIGIN)
    expect(reloaded?.meta).toEqual(META)
  })

  it('stamping without meta leaves the existing meta alone', async () => {
    const lib = useScreenLibrary()
    const entry = await lib.addScreenEntry({ title: uniq('meta'), screen: payload(), meta: META })

    await lib.stampScreenOrigin(entry.id, ORIGIN)
    await lib.loadScreenLibrary()
    expect(lib.screenLibrary.value.find(e => e.id === entry.id)?.meta).toEqual(META)
  })

  it('removes an entry from the store and the live list', async () => {
    const lib = useScreenLibrary()
    const entry = await lib.addScreenEntry({ title: uniq('doomed'), screen: payload() })

    await lib.removeScreenEntry(entry.id)
    expect(lib.screenLibrary.value.some(e => e.id === entry.id)).toBe(false)

    await lib.loadScreenLibrary()
    expect(lib.screenLibrary.value.some(e => e.id === entry.id)).toBe(false)
  })

  it('removing an unknown id leaves the list alone', async () => {
    const lib = useScreenLibrary()
    await lib.loadScreenLibrary()
    const before = lib.screenLibrary.value.length

    await lib.removeScreenEntry('not-an-entry')
    expect(lib.screenLibrary.value).toHaveLength(before)
  })

  it('shares one list across composable instances', async () => {
    const entry = await useScreenLibrary().addScreenEntry({ title: uniq('shared'), screen: payload() })
    expect(useScreenLibrary().screenLibrary.value.some(e => e.id === entry.id)).toBe(true)
  })
})
