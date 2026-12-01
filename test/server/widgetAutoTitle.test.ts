// @vitest-environment node
//
// server/utils/widgetAutoTitle.ts — the name a widget gets when the server finishes its
// first build alone. Two guarantees matter more than the title itself:
//   * A NAME ALREADY THERE IS NEVER REPLACED — the user's rename (from any device), or a
//     title a client filed first. The write is a compare-and-set on the head row.
//   * A model that fails or answers with a refusal writes NOTHING, so a prompt-derived
//     fallback is never frozen in as the widget's name.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type Anthropic from '@anthropic-ai/sdk'

interface HeadRow {
  user_id: string
  collection: string
  doc_id: string
  data: Record<string, unknown> | null
  deleted: boolean
  updated_at: string
  origin?: string
}

const store = vi.hoisted(() => ({
  rows: [] as HeadRow[],
  clock: 0,
  /** Runs once, between the read and the write — a concurrent writer. */
  beforeUpdate: null as null | (() => void),
  gateFinish: vi.fn(async () => {}),
  gateOpen: vi.fn()
}))

vi.mock('#imports', () => ({ useRuntimeConfig: () => ({ openrouterApiKey: '' }) }))
vi.mock('~~/server/utils/billing/credits', () => ({
  estimateTokens: (n: number) => Math.ceil(n / 4),
  openCreditGateForUser: async (...args: unknown[]) => {
    store.gateOpen(...args)
    return { userId: 'u1', holdId: 'h', granted: 1, cappedMaxTokens: 32, finish: store.gateFinish }
  }
}))

function tick(): string {
  store.clock += 1
  return `2026-10-02T00:00:0${store.clock}Z`
}

function makeDb() {
  return {
    from(table: string) {
      if (table !== 'user_docs') throw new Error(`unexpected table ${table}`)
      const filters: [string, unknown][] = []
      let patch: Partial<HeadRow> | null = null
      const matches = (r: HeadRow) => filters.every(([c, v]) => (r as unknown as Record<string, unknown>)[c] === v)
      const api = {
        select() { return api },
        update(p: Partial<HeadRow>) { patch = p; return api },
        eq(col: string, val: unknown) { filters.push([col, val]); return api },
        async maybeSingle() {
          const hit = store.rows.find(matches)
          return { data: hit ? structuredClone(hit) : null, error: null }
        },
        then(resolve: (v: { data: { doc_id: string }[]; error: null }) => unknown) {
          if (store.beforeUpdate) {
            const run = store.beforeUpdate
            store.beforeUpdate = null
            run()
          }
          const hits = store.rows.filter(matches)
          for (const r of hits) Object.assign(r, patch, { updated_at: tick() })
          return Promise.resolve({ data: hits.map((r) => ({ doc_id: r.doc_id })), error: null }).then(resolve)
        }
      }
      return api
    }
  } as never
}

function seedHead(data: Record<string, unknown> | null, over: Partial<HeadRow> = {}): HeadRow {
  const row: HeadRow = {
    user_id: 'u1',
    collection: 'widget',
    doc_id: 'w1',
    data,
    deleted: false,
    updated_at: tick(),
    ...over
  }
  store.rows.push(row)
  return row
}

function reply(text: string): Anthropic.Message {
  return {
    content: [{ type: 'text', text }],
    usage: { input_tokens: 40, output_tokens: 6 }
  } as unknown as Anthropic.Message
}

const PROMPT = "fais moi un widget qui affiche le prix de l'eur usd en temps réel stp"

beforeEach(() => {
  store.rows = []
  store.clock = 0
  store.beforeUpdate = null
  store.gateFinish.mockClear()
  store.gateOpen.mockClear()
})

describe('headHasTitle / withAutoTitle', () => {
  it('reads every rung of the name ladder clients read', async () => {
    const { headHasTitle } = await import('~~/server/utils/widgetAutoTitle')
    expect(headHasTitle({ title: 'A' })).toBe(true)
    expect(headHasTitle({ meta: { title: 'B' } })).toBe(true)
    expect(headHasTitle({ meta: { name: 'C' } })).toBe(true)
    expect(headHasTitle({ meta: { title: '   ', description: 'x' } })).toBe(false)
    expect(headHasTitle(null)).toBe(false)
  })

  it('files the title in meta.title and keeps the rest of the head', async () => {
    const { withAutoTitle } = await import('~~/server/utils/widgetAutoTitle')
    const head = { widgetId: 'w1', activeVersionId: 'v1', meta: { description: 'd', tags: ['fx'] } }
    expect(withAutoTitle(head, 'Prix EUR/USD En Direct')).toEqual({
      widgetId: 'w1',
      activeVersionId: 'v1',
      meta: { description: 'd', tags: ['fx'], title: 'Prix EUR/USD En Direct' }
    })
    expect(withAutoTitle({ meta: { title: 'Mine' } }, 'Other')).toBeNull()
  })
})

describe('nameUnnamedWidget', () => {
  it('names an unnamed head with the model title, metered as a title call', async () => {
    const { nameUnnamedWidget } = await import('~~/server/utils/widgetAutoTitle')
    seedHead({ widgetId: 'w1', activeVersionId: 'v1' })
    const call = vi.fn(async () => reply('Prix EUR/USD en direct'))

    const title = await nameUnnamedWidget(makeDb(), { userId: 'u1', widgetId: 'w1', prompt: PROMPT, call })

    expect(title).toBe('Prix EUR/USD en direct')
    expect(store.rows[0]!.data).toEqual({ widgetId: 'w1', activeVersionId: 'v1', meta: { title: 'Prix EUR/USD en direct' } })
    expect(store.rows[0]!.origin).toBe('server:widget-build')
    // 64: the same call also picks the widget's icon on a second line.
    expect(store.gateOpen).toHaveBeenCalledWith('u1', expect.objectContaining({ kind: 'title', maxTokens: 64 }))
    expect(store.gateFinish).toHaveBeenCalled()
  })

  it('parks the icon the model picked as iconPending, for a browser to draw', async () => {
    const { nameUnnamedWidget } = await import('~~/server/utils/widgetAutoTitle')
    seedHead({ widgetId: 'w1', activeVersionId: 'v1' })
    const call = vi.fn(async () => reply('FX Ticker\nicon: glyph trending-up #2563EB'))

    await nameUnnamedWidget(makeDb(), { userId: 'u1', widgetId: 'w1', prompt: PROMPT, call })

    const data = store.rows[0]!.data as { meta: { title: string }, iconPending?: Record<string, unknown>, icon?: unknown }
    expect(data.meta.title).toBe('FX Ticker')
    expect(data.iconPending).toMatchObject({ kind: 'glyph', glyph: 'trending-up', background: '#2563EB' })
    // Never a URL-less `icon`: the phone reads `icon.url` as always present.
    expect(data.icon).toBeUndefined()
  })

  it('refuses an icon off the editors\' lists and still names the widget', async () => {
    const { nameUnnamedWidget } = await import('~~/server/utils/widgetAutoTitle')
    seedHead({ widgetId: 'w1', activeVersionId: 'v1' })
    const call = vi.fn(async () => reply('FX Ticker\nicon: glyph skull #123456'))

    await nameUnnamedWidget(makeDb(), { userId: 'u1', widgetId: 'w1', prompt: PROMPT, call })

    const data = store.rows[0]!.data as { meta: { title: string }, iconPending?: unknown }
    expect(data.meta.title).toBe('FX Ticker')
    expect(data.iconPending).toBeUndefined()
  })

  it('bills the payer of the turn, not the owner, on a shared screen', async () => {
    const { nameUnnamedWidget } = await import('~~/server/utils/widgetAutoTitle')
    seedHead({ widgetId: 'w1' })
    await nameUnnamedWidget(makeDb(), {
      userId: 'u1', payerId: 'host', widgetId: 'w1', prompt: PROMPT, call: async () => reply('FX Ticker')
    })
    expect(store.gateOpen).toHaveBeenCalledWith('host', expect.anything())
  })

  it('never replaces a name the user already gave — and does not even ask the model', async () => {
    const { nameUnnamedWidget } = await import('~~/server/utils/widgetAutoTitle')
    seedHead({ widgetId: 'w1', meta: { title: 'My FX board' } })
    const call = vi.fn(async () => reply('Prix EUR/USD'))

    expect(await nameUnnamedWidget(makeDb(), { userId: 'u1', widgetId: 'w1', prompt: PROMPT, call })).toBeNull()
    expect(call).not.toHaveBeenCalled()
    expect((store.rows[0]!.data as { meta: { title: string } }).meta.title).toBe('My FX board')
  })

  it('a rename that lands WHILE the title is generated wins', async () => {
    const { nameUnnamedWidget } = await import('~~/server/utils/widgetAutoTitle')
    const row = seedHead({ widgetId: 'w1' })
    // The user renames between our read and our write: the compare-and-set misses,
    // the re-read sees the name, and nothing is written over it.
    store.beforeUpdate = () => {
      row.data = { widgetId: 'w1', meta: { title: 'Renamed by me' } }
      row.updated_at = tick()
    }

    const title = await nameUnnamedWidget(makeDb(), {
      userId: 'u1', widgetId: 'w1', prompt: PROMPT, call: async () => reply('Prix EUR/USD')
    })

    expect(title).toBeNull()
    expect((row.data as { meta: { title: string } }).meta.title).toBe('Renamed by me')
  })

  it('a concurrent write that is not a name is retried once on the fresh head', async () => {
    const { nameUnnamedWidget } = await import('~~/server/utils/widgetAutoTitle')
    const row = seedHead({ widgetId: 'w1', activeVersionId: 'v1' })
    store.beforeUpdate = () => {
      row.data = { widgetId: 'w1', activeVersionId: 'v2' }
      row.updated_at = tick()
    }

    const title = await nameUnnamedWidget(makeDb(), {
      userId: 'u1', widgetId: 'w1', prompt: PROMPT, call: async () => reply('FX Ticker')
    })

    expect(title).toBe('FX Ticker')
    // The newer pointer is kept: the name was filed on the head as it now is.
    expect(row.data).toEqual({ widgetId: 'w1', activeVersionId: 'v2', meta: { title: 'FX Ticker' } })
  })

  it('writes nothing when the model refuses, fails or times out', async () => {
    const { nameUnnamedWidget } = await import('~~/server/utils/widgetAutoTitle')
    seedHead({ widgetId: 'w1' })

    expect(await nameUnnamedWidget(makeDb(), {
      userId: 'u1', widgetId: 'w1', prompt: PROMPT, call: async () => reply("I'm sorry, I can't help with that.")
    })).toBeNull()
    expect(await nameUnnamedWidget(makeDb(), {
      userId: 'u1', widgetId: 'w1', prompt: PROMPT, call: async () => { throw new Error('overloaded') }
    })).toBeNull()

    expect(store.rows[0]!.data).toEqual({ widgetId: 'w1' })
    // The failed call is refunded rather than left holding credits.
    expect(store.gateFinish).toHaveBeenCalledWith({ usage: expect.anything() })
  })

  it('leaves a deleted or missing widget alone', async () => {
    const { nameUnnamedWidget } = await import('~~/server/utils/widgetAutoTitle')
    seedHead(null, { deleted: true })
    const call = vi.fn(async () => reply('X'))
    expect(await nameUnnamedWidget(makeDb(), { userId: 'u1', widgetId: 'w1', prompt: PROMPT, call })).toBeNull()
    expect(await nameUnnamedWidget(makeDb(), { userId: 'u1', widgetId: 'nope', prompt: PROMPT, call })).toBeNull()
    expect(call).not.toHaveBeenCalled()
  })
})
