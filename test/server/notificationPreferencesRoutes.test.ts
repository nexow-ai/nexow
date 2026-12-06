// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { DEFAULT_NOTIFICATION_PREFERENCES } from '~/native/notificationPreferences'

const state = vi.hoisted(() => ({
  user: 'owner' as string | null,
  body: {} as Record<string, unknown>,
  preferences: null as Record<string, boolean> | null,
  error: false,
  writes: [] as Record<string, unknown>[],
  reads: [] as string[]
}))
vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({
  requestUserId: async () => state.user,
  requestClient: async () => ({ from: (table: string) => {
    expect(table).toBe('user_notification_preferences')
    return {
      select: () => ({ eq: (_column: string, user: string) => {
        state.reads.push(user)
        return { maybeSingle: async () => ({ data: state.preferences ? { preferences: state.preferences } : null, error: state.error ? { message: 'offline' } : null }) }
      } }),
      upsert: async (row: Record<string, unknown>) => {
        state.writes.push(row)
        return { error: state.error ? { message: 'offline' } : null }
      }
    }
  } })
}))
let read: (event: never) => Promise<unknown>
let write: (event: never) => Promise<unknown>
beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', defineEventHandler)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('readBody', async () => state.body)
  vi.stubGlobal('setHeader', vi.fn())
  read = (await import('~~/server/api/push/preferences.get')).default as never
  write = (await import('~~/server/api/push/preferences.put')).default as never
})
beforeEach(() => {
  state.user = 'owner'; state.body = {}; state.preferences = null; state.error = false
  state.writes = []; state.reads = []
})
describe('account notification preferences HTTP surface', () => {
  it('requires a signed-in caller for reads and writes', async () => {
    state.user = null
    await expect(read({} as never)).rejects.toMatchObject({ statusCode: 401 })
    await expect(write({} as never)).rejects.toMatchObject({ statusCode: 401 })
    expect(state.writes).toHaveLength(0)
    expect(state.reads).toHaveLength(0)
  })
  it('loads defaults, retaining explicit opt-outs from the current account', async () => {
    state.preferences = { messages: false }
    await expect(read({} as never)).resolves.toMatchObject({ preferences: { messages: false, follows: false, builds: true } })
    expect(state.reads).toEqual(['owner'])
  })
  it('saves only the authenticated owner even when a body names somebody else', async () => {
    state.body = { userId: 'victim', preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, messages: false } }
    await expect(write({} as never)).resolves.toMatchObject({ preferences: { messages: false } })
    expect(state.writes[0]).toMatchObject({ user_id: 'owner' })
  })
  it('rejects malformed and incomplete preferences rather than erasing other switches', async () => {
    for (const preferences of [{ messages: false }, [], null, { ...DEFAULT_NOTIFICATION_PREFERENCES, likes: 'yes' }]) {
      state.body = { preferences }
      await expect(write({} as never)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(state.writes).toHaveLength(0)
  })
  it('reports unavailable storage instead of pretending an opt-out was saved', async () => {
    state.error = true
    await expect(read({} as never)).rejects.toMatchObject({ statusCode: 503 })
    state.body = { preferences: DEFAULT_NOTIFICATION_PREFERENCES }
    await expect(write({} as never)).rejects.toMatchObject({ statusCode: 503 })
  })
})
