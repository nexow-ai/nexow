// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
const state = vi.hoisted(() => ({ screens: 0, widgets: 0, error: null as null | { message: string } }))
vi.mock('#supabase/server', () => ({ serverSupabaseUser: vi.fn() }))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => ({ from: (table: string) => {
  const chain = { select: () => chain, eq: () => chain, neq: () => chain,
    then: (resolve: (value: unknown) => unknown) => Promise.resolve({ count: table === 'screen_collab_sessions' ? state.screens : state.widgets, error: state.error }).then(resolve) }
  return chain
} }) }))
import { requireCollabSessionSlot } from '~~/server/utils/collabAccess'
beforeEach(() => { state.screens = 0; state.widgets = 0; state.error = null; vi.stubGlobal('createError', createError) })
describe('combined collaboration hosting limits', () => {
  it.each([[1, 0], [0, 1]])('counts both existing session kinds (%s screens/%s private widgets)', async (screens, widgets) => {
    state.screens = screens; state.widgets = widgets
    await expect(requireCollabSessionSlot({} as never, 'owner', 'supporter')).rejects.toMatchObject({ statusCode: 402 })
  })
  it('applies the same Elite total across both kinds', async () => {
    state.screens = 2; state.widgets = 2
    await expect(requireCollabSessionSlot({} as never, 'owner', 'sponsor')).resolves.toBeUndefined()
    state.widgets = 3
    await expect(requireCollabSessionSlot({} as never, 'owner', 'sponsor')).rejects.toMatchObject({ statusCode: 402 })
  })
  it('fails closed when either counter cannot be read', async () => {
    state.error = { message: 'unavailable' }
    await expect(requireCollabSessionSlot({} as never, 'owner', 'sponsor')).rejects.toMatchObject({ statusCode: 503 })
  })
})
