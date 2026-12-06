// A test that mocks ~~/server/utils/requestUser replaces the whole module, so it must also
// supply requireUserId. This derives it from that test's own mocked requestUserId, exactly as
// the real one behaves: the caller's id, or a 401 with the caller's message. It calls the mock
// at request time, so per-test mockResolvedValue / state changes still apply.
//
//   vi.mock('~~/server/utils/requestUser', async () =>
//     (await import('./requestUserMock')).withRequireUserId({ requestUserId: vi.fn(...) }))

import { createError } from 'h3'

type RequestUserMock = Record<string, unknown> & { requestUserId?: (event: unknown) => Promise<string | null | undefined> }

export function withRequireUserId<T extends RequestUserMock>(mock: T) {
  return {
    ...mock,
    requireUserId: async (event: unknown, message = 'Sign in first'): Promise<string> => {
      const id = mock.requestUserId ? await mock.requestUserId(event) : null
      if (!id) throw createError({ statusCode: 401, statusMessage: message })
      return id
    }
  }
}
