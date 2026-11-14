// @vitest-environment node
//
// `server/routes/sitemap.xml.ts` — the list handed to search engines.
//
// It reads on the SERVICE ROLE, so its filters are the privacy boundary: what
// this file asserts is mostly what must NOT be in it — followers-only, friends
// and private posts, posts that only back a marketplace listing, private rooms,
// dashboards of an account with no handle. And that what is in it is valid XML
// with every URL escaped.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

type Row = Record<string, any>

const tables = vi.hoisted(() => ({
  data: {} as Record<string, Row[]>,
  failOn: null as string | null
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseServiceRole: () => ({
    from(table: string) {
      const eqs: [string, unknown][] = []
      const ins: [string, unknown[]][] = []
      const notNull: string[] = []
      let limitN: number | null = null
      const run = () => {
        if (tables.failOn === table) return { data: null, error: { message: `${table} failed` } }
        let out = (tables.data[table] ?? []).filter((r) =>
          eqs.every(([c, v]) => r[c] === v)
          && ins.every(([c, list]) => list.includes(r[c]))
          && notNull.every((c) => r[c] != null)
        )
        if (limitN != null) out = out.slice(0, limitN)
        return { data: out, error: null }
      }
      const builder = {
        select() { return builder },
        eq(c: string, v: unknown) { eqs.push([c, v]); return builder },
        in(c: string, list: unknown[]) { ins.push([c, list]); return builder },
        not(c: string, op: string, v: unknown) {
          if (op === 'is' && v === null) notNull.push(c)
          return builder
        },
        order() { return builder },
        limit(n: number) { limitN = n; return builder },
        then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
          return Promise.resolve(run()).then(resolve, reject)
        }
      }
      return builder
    }
  })
}))

const headers: Record<string, string> = {}

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.getRequestURL = () => new URL('https://x.nexow.ai/sitemap.xml')
  g.setHeader = (_e: unknown, k: string, v: string) => { headers[k] = v }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

type Handler = (event: unknown) => Promise<string>
let sitemap: Handler

beforeAll(async () => {
  sitemap = (await import('~~/server/routes/sitemap.xml')).default as unknown as Handler
})

beforeEach(() => {
  tables.failOn = null
  tables.data = {
    profiles: [
      { id: 'p1', username: 'ada', updated_at: '2026-09-01T10:00:00Z' },
      { id: 'p2', username: null, updated_at: '2026-09-02T10:00:00Z' }
    ],
    profile_posts: [
      { id: 'post-public', visibility: 'public', feed_listed: true, updated_at: '2026-09-03T10:00:00Z' },
      { id: 'post-followers', visibility: 'followers', feed_listed: true },
      { id: 'post-friends', visibility: 'friends', feed_listed: true },
      { id: 'post-private', visibility: 'private', feed_listed: true },
      { id: 'post-listing', visibility: 'public', feed_listed: false }
    ],
    shared_screens: [
      { profile_id: 'p1', slug: 'desk & co', updated_at: '2026-09-04T10:00:00Z' },
      { profile_id: 'p2', slug: 'no-handle' }
    ],
    marketplace_assets: [
      // newest first, as the route asks for them
      { id: 'asset-v2', root_id: 'root-a', author_id: 'p1', unlisted: false, published_at: '2026-09-06T10:00:00Z' },
      { id: 'asset-v1', root_id: 'root-a', author_id: 'p1', unlisted: false, published_at: '2026-09-01T10:00:00Z' },
      { id: 'asset-remix', root_id: 'root-a', author_id: 'p2', unlisted: false, published_at: '2026-09-02T10:00:00Z' },
      { id: 'asset-unlisted', root_id: 'root-b', author_id: 'p1', unlisted: true, published_at: '2026-09-03T10:00:00Z' }
    ],
    chat_rooms: [
      { id: 'room-main', kind: 'main', created_at: '2026-01-01T00:00:00Z', last_message_at: '2026-09-05T10:00:00Z' },
      { id: 'room-public', kind: 'public', created_at: '2026-02-01T00:00:00Z', last_message_at: null },
      { id: 'room-private', kind: 'private', created_at: '2026-03-01T00:00:00Z' }
    ]
  }
})

describe('GET /sitemap.xml', () => {
  it('is XML, cached, and lists the static pages', async () => {
    const xml = await sitemap({})
    expect(headers['content-type']).toContain('application/xml')
    expect(headers['cache-control']).toContain('max-age')
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true)
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')
    for (const path of ['/', '/community', '/docs', '/docs/privacy', '/docs/changelog']) {
      expect(xml).toContain(`<loc>https://x.nexow.ai${path}</loc>`)
    }
  })

  it('lists profiles with a handle and public listed posts only', async () => {
    const xml = await sitemap({})
    expect(xml).toContain('<loc>https://x.nexow.ai/ada</loc><lastmod>2026-09-01T10:00:00.000Z</lastmod>')
    expect(xml).toContain('<loc>https://x.nexow.ai/p/post-public</loc>')
    for (const hidden of ['post-followers', 'post-friends', 'post-private', 'post-listing']) {
      expect(xml).not.toContain(hidden)
    }
    expect(xml).not.toContain('/r/')
    expect(xml).not.toContain('/ws/')
  })

  it('lists shared dashboards under their owner handle, escaped', async () => {
    const xml = await sitemap({})
    expect(xml).toContain('<loc>https://x.nexow.ai/ada/d/desk%20%26%20co</loc>')
    expect(xml).not.toContain('no-handle')
  })

  // Listings are server-rendered at /m/<id> with their docs — the point of indexing them.
  it('lists each listed marketplace listing once: the newest version per lineage and author', async () => {
    const xml = await sitemap({})
    expect(xml).toContain('<loc>https://x.nexow.ai/m/asset-v2</loc><lastmod>2026-09-06T10:00:00.000Z</lastmod>')
    expect(xml).toContain('<loc>https://x.nexow.ai/m/asset-remix</loc>')
    expect(xml).not.toContain('asset-v1')
    expect(xml).not.toContain('asset-unlisted')
  })

  it('fails loudly rather than serving a partial list', async () => {
    tables.failOn = 'profile_posts'
    await expect(sitemap({})).rejects.toMatchObject({ statusCode: 500 })
  })
})
