// @vitest-environment node
// The template registry, as the Marketplace's Templates tab reads it.
//
// The tab is the phone app's (nexow-mobile, features/widgets/templates), and what is
// pinned here is the part the two must agree on: the twelve shelves and their order,
// which shelf a listing is filed on, which rows are templates at all, the order they
// come out in, and what a search matches. A template that sits on Markets on the phone
// and on Tools here is the regression this file exists to catch.

import { describe, it, expect, vi } from 'vitest'
import {
  TEMPLATE_CATALOGUE_SELECT,
  TEMPLATE_SHELVES,
  fetchTemplateCatalogue,
  fetchTemplateRefs,
  filterTemplates,
  parseTemplateRow,
  parseTemplateRows,
  templateShelfFor
} from '~/marketplace/widgetTemplates'

function row(slug: string, over: Record<string, unknown> = {}, asset: Record<string, unknown> = {}) {
  return {
    slug,
    asset_id: `asset-${slug}`,
    root_id: `root-${slug}`,
    version: 2,
    sort: 0,
    starter: true,
    asset: {
      id: `asset-${slug}`,
      kind: 'widget',
      title: `Title ${slug}`,
      description: `About ${slug}`,
      category: 'other',
      tags: [],
      connectors: [],
      media: [],
      price_usdc: 0,
      ...asset
    },
    ...over
  }
}

describe('template shelves', () => {
  it('are the phone app’s twelve, in its order', () => {
    expect(TEMPLATE_SHELVES.map((s) => s.slug)).toEqual([
      'productivity',
      'habits-health',
      'journal',
      'money',
      'markets',
      'games',
      'sport',
      'news',
      'weather-world',
      'learning',
      'tools',
      'fun'
    ])
  })

  it('a category naming a shelf wins over everything else', () => {
    expect(templateShelfFor('Habits-Health', ['crypto'])).toBe('habits-health')
  })

  it('maps the catalogue’s free-text categories', () => {
    expect(templateShelfFor('utility')).toBe('tools')
    expect(templateShelfFor('science')).toBe('weather-world')
    expect(templateShelfFor('economy')).toBe('markets')
    expect(templateShelfFor('reference')).toBe('learning')
    expect(templateShelfFor('social')).toBe('news')
  })

  it('reads the tags when the category says nothing: a shelf name first, then keywords', () => {
    expect(templateShelfFor('other', ['quiz', 'journal'])).toBe('journal')
    expect(templateShelfFor('', ['Prediction Markets'])).toBe('markets')
    expect(templateShelfFor('other', ['sleep'])).toBe('habits-health')
    // A keyword is a whole tag or a word of one — "time" is not in "timeline".
    expect(templateShelfFor('other', ['timerline'])).toBe('tools')
  })

  it('files what nothing places under tools, and is not fooled by object keys', () => {
    expect(templateShelfFor(null)).toBe('tools')
    expect(templateShelfFor('constructor')).toBe('tools')
  })
})

describe('parseTemplateRow', () => {
  it('reads a row and its listing', () => {
    const t = parseTemplateRow(
      row('todo', { sort: 4 }, {
        title: '  To-do  ',
        category: 'productivity',
        tags: ['todo', 7],
        connectors: ['binance'],
        media: [
          { type: 'video', url: 'https://cdn.example.com/a.mp4' },
          { type: 'image', url: 'https://cdn.example.com/a.jpg' }
        ],
        price_usdc: '2.5'
      })
    )
    expect(t).toMatchObject({
      slug: 'todo',
      assetId: 'asset-todo',
      rootId: 'root-todo',
      version: 2,
      sort: 4,
      starter: true,
      title: 'To-do',
      rawCategory: 'productivity',
      tags: ['todo'],
      connectors: ['binance'],
      shelf: 'productivity',
      priceUsdc: 2.5,
      // The cover is the first PICTURE of the gallery, not its first entry.
      thumbnail: 'https://cdn.example.com/a.jpg'
    })
  })

  it('falls back to the slug for a title and to no picture', () => {
    const t = parseTemplateRow(row('bare', {}, { title: ' ', media: null }))
    expect(t?.title).toBe('bare')
    expect(t?.thumbnail).toBeNull()
  })

  it('drops a row with no listing, a listing that is not a widget, and the hidden slugs', () => {
    expect(parseTemplateRow(row('gone', { asset: null }))).toBeNull()
    expect(parseTemplateRow(row('theme', {}, { kind: 'theme' }))).toBeNull()
    expect(parseTemplateRow(row('kalshi-events'))).toBeNull()
    expect(parseTemplateRow('nope')).toBeNull()
  })
})

describe('parseTemplateRows', () => {
  it('orders by sort then slug, and keeps a slug once', () => {
    const out = parseTemplateRows([
      row('b', { sort: 1 }),
      row('z', { sort: 0 }),
      row('a', { sort: 1 }),
      row('a', { sort: 9 }, { title: 'duplicate' }),
      row('kalshi-events', { sort: -1 })
    ])
    expect(out.map((t) => t.slug)).toEqual(['z', 'a', 'b'])
    expect(out[1]!.title).toBe('Title a')
  })

  it('is empty for anything that is not a list', () => {
    expect(parseTemplateRows(null)).toEqual([])
  })
})

describe('filterTemplates', () => {
  const all = parseTemplateRows([
    row('todo', { sort: 0 }, { title: 'To-do', category: 'productivity', tags: ['lists'] }),
    row('snake', { sort: 1 }, { title: 'Snake', category: 'games', description: 'Eat and grow' }),
    row('fx', { sort: 2 }, { title: 'FX rates', category: 'economy' })
  ])

  it('narrows to a shelf', () => {
    expect(filterTemplates(all, { shelf: 'markets' }).map((t) => t.slug)).toEqual(['fx'])
    expect(filterTemplates(all, { shelf: null })).toHaveLength(3)
  })

  it('needs every word, found in the title, description, tags, category or shelf', () => {
    expect(filterTemplates(all, { query: 'EAT grow' }).map((t) => t.slug)).toEqual(['snake'])
    expect(filterTemplates(all, { query: 'lists' }).map((t) => t.slug)).toEqual(['todo'])
    expect(filterTemplates(all, { query: 'economy' }).map((t) => t.slug)).toEqual(['fx'])
    expect(filterTemplates(all, { query: 'markets' }).map((t) => t.slug)).toEqual(['fx'])
    expect(filterTemplates(all, { query: 'snake todo' })).toEqual([])
  })

  it('matches the shelf’s name in the reader’s language', () => {
    const shelfLabel = (shelf: string) => (shelf === 'games' ? 'Juegos' : shelf)
    expect(filterTemplates(all, { query: 'juegos', shelfLabel }).map((t) => t.slug)).toEqual(['snake'])
  })

  it('combines shelf and search', () => {
    expect(filterTemplates(all, { shelf: 'games', query: 'to-do' })).toEqual([])
  })
})

// A recording stand-in for the PostgREST builder: every call is kept, and awaiting it
// answers with `result`.
function fakeClient(result: { data: unknown; error: unknown }) {
  const calls: [string, ...unknown[]][] = []
  const builder: Record<string, unknown> = {
    then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve)
  }
  for (const method of ['select', 'eq', 'order']) {
    builder[method] = vi.fn((...args: unknown[]) => {
      calls.push([method, ...args])
      return builder
    })
  }
  const from = vi.fn((table: string) => {
    calls.push(['from', table])
    return builder
  })
  return { client: { from } as never, calls }
}

describe('registry reads', () => {
  it('the catalogue asks for every enabled row with its listing, in the registry’s order', async () => {
    const { client, calls } = fakeClient({ data: [row('b', { sort: 2 }), row('a', { sort: 1 })], error: null })
    const out = await fetchTemplateCatalogue(client)
    expect(calls).toEqual([
      ['from', 'widget_templates'],
      ['select', TEMPLATE_CATALOGUE_SELECT],
      ['eq', 'enabled', true],
      ['order', 'sort'],
      ['order', 'slug']
    ])
    expect(out.map((t) => t.slug)).toEqual(['a', 'b'])
    // The product is not the client's to read.
    expect(TEMPLATE_CATALOGUE_SELECT).not.toContain('payload')
  })

  it('the catalogue throws when the read fails, so the tab can say so', async () => {
    const { client } = fakeClient({ data: null, error: new Error('offline') })
    await expect(fetchTemplateCatalogue(client)).rejects.toThrow('offline')
  })

  it('the pointers come back by slug, or as nothing when the registry is empty', async () => {
    const refs = [{ slug: 'todo', asset_id: 'a', root_id: 'r', version: 3 }]
    const full = fakeClient({ data: refs, error: null })
    expect((await fetchTemplateRefs(full.client))?.get('todo')).toEqual(refs[0])
    expect(full.calls).toEqual([
      ['from', 'widget_templates'],
      ['select', 'slug, asset_id, root_id, version'],
      ['eq', 'enabled', true]
    ])

    expect(await fetchTemplateRefs(fakeClient({ data: [], error: null }).client)).toBeUndefined()
    expect(await fetchTemplateRefs(fakeClient({ data: null, error: new Error('x') }).client)).toBeUndefined()
  })
})
