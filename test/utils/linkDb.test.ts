// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  addLink,
  addLinkVersion,
  getLink,
  getLinksForWidget,
  setLinkEnabled,
  activeLinkCode
} from '~/widgets/db/linkDb'
import { deleteWidgetRecord } from '~/widgets/db'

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
})
