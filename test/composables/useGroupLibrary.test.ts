import { describe, it, expect } from 'vitest'
import { useGroupLibrary } from '~/composables/library/useGroupLibrary'
import { addVersion, setWidgetState, putWidgetDataItem } from '~/widgets/db'

// Unique titles so assertions survive the module-global useState + the cached
// IndexedDB connection that persists across cases.
let n = 0
const uniq = () => `grp-${Date.now()}-${n++}`

describe('useGroupLibrary', () => {
  it('archives only members that have generated code, then can rename/remove', async () => {
    const lib = useGroupLibrary()
    const title = uniq()
    // m1 has a version; m2 has none → it's skipped in the archive.
    await addVersion('m1-' + title, { prompt: 'p', code: 'CODE' })
    await lib.archiveGroup({
      title,
      layout: 'group',
      members: [
        { id: 'm1-' + title, title: 'Member 1', fx: 0, fy: 0, fw: 0.5, fh: 1 },
        { id: 'm2-' + title, title: 'Member 2', fx: 0.5, fy: 0, fw: 0.5, fh: 1 }
      ]
    })

    const entry = lib.groupLibrary.value.find((e) => e.title === title)
    expect(entry).toBeTruthy()
    expect(entry!.members).toHaveLength(1)
    expect(entry!.members[0]!.title).toBe('Member 1')
    expect(entry).not.toHaveProperty('resumeSources')

    await lib.renameGroupLibrary(entry!.id, 'New name')
    expect(lib.groupLibrary.value.find((e) => e.id === entry!.id)?.title).toBe('New name')

    await lib.removeFromGroupLibrary(entry!.id)
    expect(lib.groupLibrary.value.some((e) => e.id === entry!.id)).toBe(false)
  })

  it('does not archive a group whose members have no code', async () => {
    const lib = useGroupLibrary()
    const title = uniq()
    await lib.archiveGroup({ title, layout: 'group', members: [{ id: 'nope-' + title, title: 'X', fx: 0, fy: 0, fw: 1, fh: 1 }] })
    expect(lib.groupLibrary.value.some((e) => e.title === title)).toBe(false)
  })

  it('keeps original source pointers and a private recovery backup only for an automatic close', async () => {
    const id = uniq(), title = uniq()
    await addVersion(id, { prompt: 'Tasks', code: 'export function render() {}' })
    await setWidgetState(id, { draft: 'Keep input', enabled: false })
    await putWidgetDataItem({ widgetId: id, key: 'task', value: { done: true }, updatedAt: 123 })
    const lib = useGroupLibrary()
    await lib.archiveGroup({ title, layout: 'tabs', members: [{ id, title: 'Tasks', fx: 0, fy: 0, fw: 1, fh: 1 }] }, { resumeSources: true })
    const entry = lib.groupLibrary.value.find(item => item.title === title)!
    expect(entry.resumeSources).toEqual([{ ref: '0', sourceWidgetId: id, runtimeData: {
      state: { draft: 'Keep input', enabled: false }, items: [{ key: 'task', value: { done: true }, updatedAt: 123 }]
    } }])
    expect(entry.members[0]).not.toHaveProperty('runtimeData')
    expect(entry.members[0]).not.toHaveProperty('dataSession')
  })
})
