// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  addAttachment,
  deleteAttachment,
  deleteAttachmentsForWidget,
  getAllAttachments,
  getAttachmentsForWidget,
  setAttachmentEnabled
} from '~/widgets/db/attachmentDb'
import { deleteWidgetRecord } from '~/widgets/db'

// Unique ids per test so the module's cached IndexedDB connection (not reset
// between cases) never causes cross-test interference. Mirrors linkDb.test.ts.
let n = 0
const wid = () => `w-${Date.now()}-${n++}`

describe('attachmentDb', () => {
  it('creates an attachment and reads it back per widget', async () => {
    const w = wid()
    const a = await addAttachment({ widgetId: w, kind: 'bot', targetId: 'bot-1', label: 'Price Alert' })

    expect(a.enabled).toBe(true)
    const rows = await getAttachmentsForWidget(w)
    expect(rows.map((r) => r.id)).toContain(a.id)
    expect(rows[0]?.kind).toBe('bot')
    expect(rows[0]?.targetId).toBe('bot-1')
  })

  it('does not leak another widget\'s attachments', async () => {
    const a = wid()
    const b = wid()
    await addAttachment({ widgetId: a, kind: 'connection', targetId: 'binance', label: 'Binance' })
    await addAttachment({ widgetId: b, kind: 'agent', targetId: 'agent-1', label: 'Research' })

    const rowsForA = await getAttachmentsForWidget(a)
    expect(rowsForA).toHaveLength(1)
    expect(rowsForA[0]?.kind).toBe('connection')
  })

  it('toggles enabled', async () => {
    const row = await addAttachment({ widgetId: wid(), kind: 'bot', targetId: 'bot-1', label: 'Price Alert' })
    await setAttachmentEnabled(row.id, false)

    const all = await getAllAttachments()
    expect(all.find((r) => r.id === row.id)?.enabled).toBe(false)
  })

  it('removes a single attachment', async () => {
    const w = wid()
    const row = await addAttachment({ widgetId: w, kind: 'bot', targetId: 'bot-1', label: 'Price Alert' })
    await deleteAttachment(row.id)

    expect(await getAttachmentsForWidget(w)).toHaveLength(0)
  })

  it('deletes every attachment for a widget', async () => {
    const w = wid()
    await addAttachment({ widgetId: w, kind: 'bot', targetId: 'bot-1', label: 'Bot 1' })
    await addAttachment({ widgetId: w, kind: 'agent', targetId: 'agent-1', label: 'Agent 1' })

    await deleteAttachmentsForWidget(w)

    expect(await getAttachmentsForWidget(w)).toHaveLength(0)
  })

  it('cascade-deletes a widget\'s attachments when its record is removed', async () => {
    const w = wid()
    const row = await addAttachment({ widgetId: w, kind: 'connection', targetId: 'oanda', label: 'OANDA' })

    await deleteWidgetRecord(w)

    expect(await getAttachmentsForWidget(w)).toHaveLength(0)
    expect((await getAllAttachments()).find((r) => r.id === row.id)).toBeUndefined()
  })
})
