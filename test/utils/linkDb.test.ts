// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest'
import {
  addLink,
  addLinkVersion,
  getLink,
  getLinksForWidget,
  setLinkEnabled,
  activeLinkCode
} from '~/widgets/db/linkDb'
import { deleteWidgetRecord, restoreWidgetFromRecycle, snapshotWidgetForRecycle, createWidgetRecord } from '~/widgets/db'
import { onStoreChange, __resetCrossTabChannel } from '~/utils/persistence/crossTab'

// Unique ids per test so the module's cached IndexedDB connection (not reset
// between cases) never causes cross-test interference. Mirrors widgetDb.test.ts.
let n = 0
const wid = () => `w-${Date.now()}-${n++}`

describe('linkDb', () => {
  it('creates a link, appends a code version, and reads it back per widget', async () => {
    const a = wid()
    const b = wid()
    const link = await addLink({ sourceWidgetId: a, targetWidgetId: b, title: 'sync symbol' })
    expect(activeLinkCode(link)).toBe('')

    await addLinkVersion(link.id, { prompt: 'mirror symbol', code: 'export function connect(){}' })
    const stored = await getLink(link.id)
    expect(stored?.versions).toHaveLength(1)
    expect(activeLinkCode(stored!)).toBe('export function connect(){}')

    // Reachable from either endpoint.
    expect((await getLinksForWidget(a)).map((l) => l.id)).toContain(link.id)
    expect((await getLinksForWidget(b)).map((l) => l.id)).toContain(link.id)
  })

  it('toggles enabled', async () => {
    const link = await addLink({ sourceWidgetId: wid(), targetWidgetId: wid() })
    await setLinkEnabled(link.id, false)
    expect((await getLink(link.id))?.enabled).toBe(false)
  })

  it('cascade-deletes a widget’s links when its record is removed', async () => {
    const a = wid()
    const b = wid()
    const c = wid()
    const ab = await addLink({ sourceWidgetId: a, targetWidgetId: b })
    const bc = await addLink({ sourceWidgetId: b, targetWidgetId: c })

    // Deleting widget B should remove both links that touch it.
    await deleteWidgetRecord(b)

    expect(await getLink(ab.id)).toBeUndefined()
    expect(await getLink(bc.id)).toBeUndefined()
    expect(await getLinksForWidget(b)).toHaveLength(0)
  })

  // useLinks holds the wire list in memory and reloads it on this signal. Without it a
  // closed widget's wire kept running (and its partner pointed at "Unknown widget"),
  // and an undo restored wires that did not route until a reload.
  describe('telling the in-memory wire list', () => {
    afterEach(() => __resetCrossTabChannel())

    it('signals when a removal cascades wires away, and when an undo brings them back', async () => {
      const a = wid()
      const b = wid()
      await createWidgetRecord(b, [{ id: `v-${b}`, prompt: 'p', code: 'export function render(){}', createdAt: 0 }], `v-${b}`)
      await addLink({ sourceWidgetId: a, targetWidgetId: b })
      let pings = 0
      onStoreChange('links', () => { pings++ })

      const snap = await snapshotWidgetForRecycle(b)
      await deleteWidgetRecord(b)
      expect(pings).toBe(1)

      await restoreWidgetFromRecycle(snap!)
      expect(pings).toBe(2)
      expect(await getLinksForWidget(b)).toHaveLength(1)
    })

    it('stays quiet when the removed widget had no wires', async () => {
      let pings = 0
      onStoreChange('links', () => { pings++ })
      await deleteWidgetRecord(wid())
      expect(pings).toBe(0)
    })
  })
})
