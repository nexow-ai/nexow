// @vitest-environment node
//
// POST /api/widgets/glance/token hands out a credential that outlives the
// session it was minted from, so it asks the auth server whether that session
// is still alive. A JWT alone stays valid for up to an hour after sign-out.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, defineEventHandler, type H3Event } from 'h3'

const mocks = vi.hoisted(() => ({ live: vi.fn(), jwtOnly: vi.fn(), issue: vi.fn() }))

vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({ requestLiveUserId: mocks.live, requestUserId: mocks.jwtOnly }))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => ({}) }))
vi.mock('~~/server/utils/glanceFeed', () => ({ issueGlanceFeedToken: mocks.issue }))
vi.mock('h3', async (original) => ({
  ...await original<typeof import('h3')>(),
  readBody: async () => ({ label: 'iPhone', replaces: null })
}))

type Handler = (event: H3Event) => Promise<{ token: string }>
let route: Handler

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  route = (await import('~~/server/api/widgets/glance/token.post')).default as unknown as Handler
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.issue.mockResolvedValue('ngf_token')
})

const event = () => ({ headers: new Headers({ authorization: 'Bearer access' }) }) as unknown as H3Event

describe('glance feed token route', () => {
  it('mints for a live session, keeping the response shape the app reads', async () => {
    mocks.live.mockResolvedValue('user-1')
    await expect(route(event())).resolves.toEqual({ token: 'ngf_token' })
    expect(mocks.issue).toHaveBeenCalledWith(expect.anything(), 'user-1', { label: 'iPhone', replaces: null })
  })

  it('refuses a session that was signed out, and never settles for the JWT alone', async () => {
    mocks.live.mockResolvedValue(null)
    await expect(route(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(mocks.jwtOnly).not.toHaveBeenCalled()
    expect(mocks.issue).not.toHaveBeenCalled()
  })
})
