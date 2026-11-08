// @vitest-environment node
//
// Storing a glance (ctx.glance.set) for the native home screen widgets.
// What must hold:
//   * only the owner's widget gets one — a viewer running someone else's widget
//     writes nothing, anywhere;
//   * a payload no template can draw is a 400 and stores nothing;
//   * an identical payload is not written again, a new one is, and clearing
//     tombstones the doc;
//   * every row lands in the caller's own user_docs, collection `glance`,
//     keyed by the widget id.
import { describe, expect, it } from 'vitest'
import { writeWidgetGlance } from '~~/server/utils/widgetGlance'

interface Row {
  user_id: string
  collection: string
  doc_id: string
  data: unknown
  deleted: boolean
  origin?: string
}

function fakeDb(rows: Row[]) {
  const upserts: Row[] = []
  const db = {
    from: () => {
      const filters: Record<string, unknown> = {}
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          filters[column] = value
          return query
        },
        maybeSingle: async () => ({
          data: rows.find((r) => Object.entries(filters).every(([k, v]) => (r as unknown as Record<string, unknown>)[k] === v)) ?? null,
          error: null
        }),
        upsert: async (row: Row) => {
          upserts.push(row)
          const i = rows.findIndex((r) => r.user_id === row.user_id && r.collection === row.collection && r.doc_id === row.doc_id)
          if (i >= 0) rows[i] = row
          else rows.push(row)
          return { error: null }
        }
      }
      return query
    }
  }
  return { db: db as never, upserts }
}

const widget = (user: string, id: string, deleted = false): Row => ({
  user_id: user,
  collection: 'widget',
  doc_id: id,
  data: {},
  deleted
})

async function statusOf(p: Promise<unknown>): Promise<number> {
  try {
    await p
    return 200
  } catch (err) {
    return (err as { statusCode: number }).statusCode
  }
}

describe('writeWidgetGlance', () => {
  it("stores the owner's glance in their own user_docs, keyed by the widget", async () => {
    const { db, upserts } = fakeDb([widget('alice', 'w-water')])
    const result = await writeWidgetGlance(db, 'alice', 'w-water', { template: 'metric', value: 5, unit: 'glasses' }, 1000)
    expect(result.changed).toBe(true)
    expect(upserts).toHaveLength(1)
    expect(upserts[0]).toMatchObject({
      user_id: 'alice',
      collection: 'glance',
      doc_id: 'w-water',
      deleted: false,
      data: { v: 1, template: 'metric', value: '5', unit: 'glasses', updatedAt: 1000 }
    })
  })

  it("refuses a widget the caller doesn't own, or that was deleted", async () => {
    const { db, upserts } = fakeDb([widget('alice', 'w-1'), widget('bob', 'w-gone', true)])
    expect(await statusOf(writeWidgetGlance(db, 'bob', 'w-1', { template: 'metric', value: 1 }))).toBe(404)
    expect(await statusOf(writeWidgetGlance(db, 'bob', 'w-gone', { template: 'metric', value: 1 }))).toBe(404)
    expect(upserts).toHaveLength(0)
  })

  it('refuses what no template can draw, before touching the table', async () => {
    const { db, upserts } = fakeDb([widget('alice', 'w-1')])
    expect(await statusOf(writeWidgetGlance(db, 'alice', 'w-1', { template: 'html' }))).toBe(400)
    expect(upserts).toHaveLength(0)
  })

  it('skips a repeat, writes a change, and tombstones on clear', async () => {
    const { db, upserts } = fakeDb([widget('alice', 'w-1')])
    await writeWidgetGlance(db, 'alice', 'w-1', { template: 'metric', value: 1 }, 1000)
    const repeat = await writeWidgetGlance(db, 'alice', 'w-1', { template: 'metric', value: 1 }, 9000)
    expect(repeat.changed).toBe(false)
    expect(upserts).toHaveLength(1)

    await writeWidgetGlance(db, 'alice', 'w-1', { template: 'metric', value: 2 }, 9000)
    expect(upserts).toHaveLength(2)

    const cleared = await writeWidgetGlance(db, 'alice', 'w-1', null)
    expect(cleared).toEqual({ changed: true, glance: null })
    expect(upserts.at(-1)).toMatchObject({ collection: 'glance', deleted: true, data: null })

    const again = await writeWidgetGlance(db, 'alice', 'w-1', null)
    expect(again.changed).toBe(false)
    expect(upserts).toHaveLength(3)
  })
})
