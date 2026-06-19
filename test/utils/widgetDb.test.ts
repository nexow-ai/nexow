// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  addVersion,
  getActiveVersion,
  getWidgetRecord,
  updateVersionCode,
  setActiveVersion,
  deleteWidgetRecord,
  createWidgetRecord,
  saveVersionLogs,
  getVersionLogs,
  clearVersionLogs,
  saveToLibrary,
  getLibrary,
  renameLibraryEntry,
  deleteLibraryEntry
} from '~/utils/widgetDb'

// Unique ids per test so the module's cached IndexedDB connection (which isn't
// reset between cases) never causes cross-test interference.
let n = 0
const wid = () => `w-${Date.now()}-${n++}`

describe('widgetDb — versions', () => {
  it('appends versions, makes the newest active, and reads it back', async () => {
    const id = wid()
    const v1 = await addVersion(id, { prompt: 'a', code: 'CODE_A' })
    const v2 = await addVersion(id, { prompt: 'b', code: 'CODE_B' })
    const rec = await getWidgetRecord(id)
    expect(rec?.versions.map((v) => v.id)).toEqual([v1.id, v2.id])
    expect(rec?.activeVersionId).toBe(v2.id)
    expect((await getActiveVersion(id))?.code).toBe('CODE_B')
  })

  it('updateVersionCode overwrites in place; setActiveVersion rolls back', async () => {
    const id = wid()
    const v1 = await addVersion(id, { prompt: 'a', code: 'A' })
    await addVersion(id, { prompt: 'b', code: 'B' })
    await updateVersionCode(id, v1.id, 'A2')
    await setActiveVersion(id, v1.id)
    expect((await getActiveVersion(id))?.code).toBe('A2')
  })

  it('deleteWidgetRecord removes the record', async () => {
    const id = wid()
    await addVersion(id, { prompt: 'a', code: 'A' })
    await deleteWidgetRecord(id)
    expect(await getWidgetRecord(id)).toBeUndefined()
  })

  it('createWidgetRecord clones versions with fresh ids', async () => {
    const srcId = wid()
    const v1 = await addVersion(srcId, { prompt: 'a', code: 'A' })
    const copyId = wid()
    await createWidgetRecord(copyId, [v1], v1.id)
    const copy = await getWidgetRecord(copyId)
    expect(copy?.versions[0]?.code).toBe('A')
    expect(copy?.versions[0]?.id).not.toBe(v1.id) // re-keyed
    expect(copy?.activeVersionId).toBe(copy?.versions[0]?.id)
  })
})

describe('widgetDb — logs', () => {
  it('saves, limits, and clears per-version logs', async () => {
    const vId = `v-${Date.now()}-${n++}`
    const entries = Array.from({ length: 5 }, (_, i) => ({ level: 'log' as const, message: `m${i}`, time: i }))
    await saveVersionLogs(vId, entries)
    expect(await getVersionLogs(vId)).toHaveLength(5)
    // limit returns only the most recent N
    const recent = await getVersionLogs(vId, 2)
    expect(recent.map((e) => e.message)).toEqual(['m3', 'm4'])
    await clearVersionLogs(vId)
    expect(await getVersionLogs(vId)).toEqual([])
  })
})

describe('widgetDb — library', () => {
  it('saves, lists, renames, and deletes entries', async () => {
    const v = { id: 'lv1', prompt: 'p', code: 'C', createdAt: 1 }
    const entry = await saveToLibrary({ title: 'My widget', versions: [v], activeVersionId: 'lv1' })
    const list = await getLibrary()
    expect(list.some((e) => e.id === entry.id && e.title === 'My widget')).toBe(true)

    await renameLibraryEntry(entry.id, 'Renamed')
    expect((await getLibrary()).find((e) => e.id === entry.id)?.title).toBe('Renamed')

    await deleteLibraryEntry(entry.id)
    expect((await getLibrary()).some((e) => e.id === entry.id)).toBe(false)
  })
})
