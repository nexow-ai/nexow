// The reactive layer over attachmentDb.ts: load() populates the shared list, and
// every mutation reloads it afterward so every composable instance (picker, "My
// wiring" list) sees the same state without a manual refresh.
import { describe, it, expect, beforeEach } from 'vitest'
import { useWidgetAttachments } from '~/composables/links/useWidgetAttachments'

let n = 0
const wid = () => `w-${Date.now()}-${n++}`

describe('useWidgetAttachments', () => {
  beforeEach(async () => {
    // Fresh reactive state per test — the underlying store is a useState singleton.
    const store = useWidgetAttachments()
    await store.load()
  })

  it('creates an attachment and reflects it in the reactive list', async () => {
    const store = useWidgetAttachments()
    const w = wid()

    const created = await store.create({ widgetId: w, kind: 'bot', targetId: 'bot-1', label: 'Price Alert' })

    expect(store.attachments.value.some((a) => a.id === created.id)).toBe(true)
    expect(store.attachmentsFor(w).value.map((a) => a.id)).toEqual([created.id])
  })

  it('attachmentsFor only returns rows for that widget', async () => {
    const store = useWidgetAttachments()
    const a = wid()
    const b = wid()
    await store.create({ widgetId: a, kind: 'connection', targetId: 'binance', label: 'Binance' })
    await store.create({ widgetId: b, kind: 'agent', targetId: 'agent-1', label: 'Research' })

    expect(store.attachmentsFor(a).value).toHaveLength(1)
    expect(store.attachmentsFor(a).value[0]?.kind).toBe('connection')
  })

  it('setEnabled toggles and reloads', async () => {
    const store = useWidgetAttachments()
    const w = wid()
    const created = await store.create({ widgetId: w, kind: 'bot', targetId: 'bot-1', label: 'Price Alert' })

    await store.setEnabled(created.id, false)

    expect(store.attachments.value.find((a) => a.id === created.id)?.enabled).toBe(false)
  })

  it('remove drops it from the reactive list', async () => {
    const store = useWidgetAttachments()
    const w = wid()
    const created = await store.create({ widgetId: w, kind: 'bot', targetId: 'bot-1', label: 'Price Alert' })

    await store.remove(created.id)

    expect(store.attachments.value.some((a) => a.id === created.id)).toBe(false)
  })

  // (widgetId, kind, targetId) is the identity of an attachment: rebuilding a widget
  // against the same bot twice teaches its code the same thing twice, it does not
  // create a second wire. Inserting blindly left "My wiring" with duplicate rows whose
  // switches each governed half the truth.
  it('re-attaching the same source upserts instead of duplicating', async () => {
    const store = useWidgetAttachments()
    const w = wid()
    const first = await store.create({ widgetId: w, kind: 'bot', targetId: 'bot-1', label: 'Price Alert' })

    const again = await store.create({ widgetId: w, kind: 'bot', targetId: 'bot-1', label: 'Price Alert' })

    expect(again.id).toBe(first.id)
    expect(store.attachmentsFor(w).value).toHaveLength(1)
  })

  it('re-attaching refreshes the label snapshot and re-enables a disabled row', async () => {
    const store = useWidgetAttachments()
    const w = wid()
    const first = await store.create({ widgetId: w, kind: 'bot', targetId: 'bot-1', label: 'Old name' })
    await store.setEnabled(first.id, false)

    await store.create({ widgetId: w, kind: 'bot', targetId: 'bot-1', label: 'New name' })

    const row = store.attachmentsFor(w).value[0]!
    expect(row.label).toBe('New name')
    expect(row.enabled).toBe(true)
  })

  it('keeps attachments to different targets apart', async () => {
    const store = useWidgetAttachments()
    const w = wid()
    await store.create({ widgetId: w, kind: 'bot', targetId: 'bot-1', label: 'One' })
    await store.create({ widgetId: w, kind: 'bot', targetId: 'bot-2', label: 'Two' })
    await store.create({ widgetId: w, kind: 'agent', targetId: 'bot-1', label: 'Same id, other kind' })

    expect(store.attachmentsFor(w).value).toHaveLength(3)
  })

  it('refreshLabel re-snapshots a renamed target', async () => {
    const store = useWidgetAttachments()
    const w = wid()
    const created = await store.create({ widgetId: w, kind: 'agent', targetId: 'a-1', label: 'Research' })

    await store.refreshLabel(created.id, 'Deep research')

    expect(store.attachments.value.find((a) => a.id === created.id)?.label).toBe('Deep research')
  })

  it('removeForWidget clears every attachment for that widget only', async () => {
    const store = useWidgetAttachments()
    const a = wid()
    const b = wid()
    await store.create({ widgetId: a, kind: 'bot', targetId: 'bot-1', label: 'Bot 1' })
    const kept = await store.create({ widgetId: b, kind: 'bot', targetId: 'bot-2', label: 'Bot 2' })

    await store.removeForWidget(a)

    expect(store.attachmentsFor(a).value).toHaveLength(0)
    expect(store.attachments.value.some((x) => x.id === kept.id)).toBe(true)
  })
})
