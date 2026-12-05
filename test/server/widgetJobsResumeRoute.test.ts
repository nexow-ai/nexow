// @vitest-environment node
//
// POST /api/widgets/jobs/resume — the chat's Retry on a failed or stopped build. The work
// lives on the job row; this route only decides WHO may continue WHICH turn (the caller,
// their own turn id) and hands the rest to resumeBuildJob (covered in widgetBuildSlices).
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, defineEventHandler, type H3Event } from 'h3'

const mocks = vi.hoisted(() => ({ userId: vi.fn(), resume: vi.fn(), body: null as unknown }))

vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({ requestUserId: mocks.userId }))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => ({ db: true }) }))
vi.mock('~~/server/utils/widgetBuildJobs', () => ({ resumeBuildJob: mocks.resume }))

type Handler = (event: H3Event) => Promise<unknown>
let route: Handler

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = async () => mocks.body
  route = (await import('~~/server/api/widgets/jobs/resume.post')).default as unknown as Handler
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.body = { turnId: 'turn-1' }
  mocks.userId.mockResolvedValue('user-1')
  mocks.resume.mockResolvedValue({ status: 'resumed', jobId: 'job-1', events: [], createdAt: 1 })
})

const event = () => ({}) as unknown as H3Event

describe('widget build resume route', () => {
  it('continues the caller’s own turn and answers what to follow', async () => {
    await expect(route(event())).resolves.toEqual({ status: 'resumed', jobId: 'job-1', events: [], createdAt: 1 })
    expect(mocks.resume).toHaveBeenCalledWith({ db: true }, 'user-1', 'turn-1')
  })

  it('refuses a signed-out caller and a missing or oversized turn id', async () => {
    mocks.userId.mockResolvedValueOnce(null)
    await expect(route(event())).rejects.toMatchObject({ statusCode: 401 })
    for (const body of [null, {}, { turnId: 7 }, { turnId: 'x'.repeat(201) }]) {
      mocks.body = body
      await expect(route(event())).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(mocks.resume).not.toHaveBeenCalled()
  })

  it('says it could not resume, without leaking why', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.resume.mockRejectedValueOnce(new Error('build read failed: connection refused'))
    await expect(route(event())).rejects.toMatchObject({ statusCode: 500, statusMessage: 'Could not resume the build' })
    quiet.mockRestore()
  })
})
