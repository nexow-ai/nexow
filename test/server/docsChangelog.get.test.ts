// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, beforeAll } from 'vitest'
import { defineEventHandler, setResponseHeader } from 'h3'
import { CHANGELOG_PAGE_SIZE, paginateChangelog } from '~/utils/parseChangelog'

let handler: (event: unknown) => unknown
let query: Record<string, string> = {}

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.setResponseHeader = setResponseHeader
  g.getQuery = () => query
  handler = ((await import('~~/server/api/docs/changelog.get')).default) as typeof handler
})

function fakeEvent() {
  const headers: Record<string, string> = {}
  return {
    event: { node: { res: { setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v } } } },
    headers
  }
}

describe('GET /api/docs/changelog', () => {
  it('exports a handler', () => {
    expect(typeof handler).toBe('function')
  })

  it('returns the first page, not the whole CHANGELOG', () => {
    query = {}
    const { event, headers } = fakeEvent()
    const result = handler(event) as {
      markdown: string
      total: number
      hasMore: boolean
      limit: number
    }

    const root = fileURLToPath(new URL('../..', import.meta.url))
    const full = readFileSync(`${root}/CHANGELOG.md`, 'utf8')
    expect(result.total).toBeGreaterThan(CHANGELOG_PAGE_SIZE)
    expect(result.hasMore).toBe(true)
    expect(result.limit).toBe(CHANGELOG_PAGE_SIZE)
    expect(result.markdown.length).toBeLessThan(full.length / 4)
    expect(headers['cache-control']).toContain('max-age=60')
  })

  it('matches paginateChangelog for a later offset', () => {
    query = { offset: '8', limit: '4' }
    const { event } = fakeEvent()
    const result = handler(event) as ReturnType<typeof paginateChangelog>
    const root = fileURLToPath(new URL('../..', import.meta.url))
    const full = readFileSync(`${root}/CHANGELOG.md`, 'utf8')
    expect(result).toEqual(paginateChangelog(full, 8, 4))
  })
})
