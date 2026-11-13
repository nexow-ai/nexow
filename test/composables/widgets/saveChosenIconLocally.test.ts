// Changing a widget's icon where nothing can be uploaded (privacy mode, signed out): the choice
// is kept as the widget's PENDING icon — what this device shows and what the first browser that
// can upload draws — and it replaces an uploaded icon, because the person's latest choice is the
// icon. A photo cannot wait like that, so it is refused by name.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PHOTO_NEEDS_UPLOAD, saveChosenIconLocally } from '~/composables/widgets/useWidgetAutoIcon'
import { parseIconPending } from '~/widgets/iconChoice'

const db = vi.hoisted(() => ({
  record: null as Record<string, unknown> | null,
  pending: [] as unknown[],
  icons: [] as unknown[]
}))

vi.mock('~/widgets/db', () => ({
  getWidgetRecord: vi.fn(async () => db.record),
  setWidgetIconPending: vi.fn(async (_id: string, p: unknown) => { db.pending.push(p) }),
  setWidgetIcon: vi.fn(async (_id: string, icon: unknown) => { db.icons.push(icon) })
}))

beforeEach(() => {
  db.record = { widgetId: 'w1', versions: [] }
  db.pending = []
  db.icons = []
})

describe('saveChosenIconLocally', () => {
  it('keeps an emoji or a symbol as the pending icon', async () => {
    const pending = await saveChosenIconLocally('w1', { kind: 'glyph', glyph: 'activity', background: '#111827' }, 42)
    expect(pending).toEqual({ kind: 'glyph', glyph: 'activity', background: '#111827', at: 42 })
    expect(db.pending).toEqual([pending])
    // A greys-palette colour is a person's choice, and it must survive being read back.
    expect(parseIconPending(pending)).toEqual(pending)
    expect(db.icons).toEqual([])
  })

  it('replaces an uploaded icon — the latest choice is the icon', async () => {
    db.record = { widgetId: 'w1', versions: [], icon: { kind: 'emoji', url: 'https://x.io/i.png' } }
    await saveChosenIconLocally('w1', { kind: 'emoji', emoji: '🌊', background: '#2563EB' }, 1)
    expect(db.icons).toEqual([null])
  })

  it('refuses a photo, by name', async () => {
    await expect(saveChosenIconLocally('w1', { kind: 'image', url: 'blob:x' })).rejects.toThrow(PHOTO_NEEDS_UPLOAD)
    expect(db.pending).toEqual([])
  })
})
