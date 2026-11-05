// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'

const state = vi.hoisted(() => ({ userId: null as string | null, authError: null as Error | null }))
vi.mock('~~/server/utils/requestUser', () => ({
  requestUserId: vi.fn(async () => {
    if (state.authError) throw state.authError
    return state.userId
  }),
  requestClient: vi.fn()
}))
vi.mock('~~/server/utils/copilotRunner', () => ({
  cancelDetachedCopilotRun: vi.fn(),
  createCopilotRun: vi.fn(), executeCopilotRun: vi.fn(), requeueCopilotRun: vi.fn(), runWasCancelled: vi.fn(),
  COPILOT_RUN_LEASE_MS: 60000
}))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: vi.fn(() => { throw new Error('Must authenticate before database access') }) }))

beforeAll(() => {
  Object.assign(globalThis, {
    defineEventHandler: (handler: unknown) => handler,
    createError,
    useRuntimeConfig: () => ({ anthropicApiKey: 'server-test-key' }),
    setHeader: vi.fn()
  })
})
beforeEach(() => { state.userId = null; state.authError = null })

const routes = [
  () => import('~~/server/api/copilot/config.get'),
  () => import('~~/server/api/copilot/run.post'),
  () => import('~~/server/api/copilot/runs/[id]/cancel.post'),
  () => import('~~/server/api/copilot/runs/[id]/confirm.post')
]

describe('Copilot native authentication', () => {
  for (const [index, load] of routes.entries()) {
    it(`route ${index} rejects a caller without a verified session`, async () => {
      const { default: handler } = await load()
      await expect((handler as Function)({})).rejects.toMatchObject({ statusCode: 401 })
    })
    it(`route ${index} preserves invalid bearer refusal`, async () => {
      state.authError = createError({ statusCode: 401, statusMessage: 'Invalid mobile session token' })
      const { default: handler } = await load()
      await expect((handler as Function)({})).rejects.toMatchObject({ statusCode: 401 })
    })
  }
  it('returns the canonical selector contract for a verified mobile user', async () => {
    state.userId = 'mobile-user'
    const { default: handler } = await routes[0]!()
    const result = await (handler as Function)({})
    const { COPILOT_MODELS, DEFAULT_COPILOT_MODEL } = await import('~/copilot/copilotContract')
    expect(result.models).toEqual(COPILOT_MODELS)
    expect(result.defaultModel).toBe(DEFAULT_COPILOT_MODEL)
  })
})
