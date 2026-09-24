// useCopilotRuns.refresh is fired and forgotten (`void refresh(…)`) from start(),
// the wake handler and realtime. A query that THROWS instead of returning
// `{ error }` must leave the mirror as it was — never an unhandled rejection. It was
// one, in the app and in 54 test files whose mocked client stops short of `.or()`,
// which kept the full suite red with every test passing.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useCopilotRuns, useCopilotRunsReady } from '~/composables/copilot/useCopilotRuns'

const state = { throwOnOr: true, rows: [] as unknown[] }

const channelMock = { on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis() }
const client = {
  from: vi.fn(() => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      or: () => {
        if (state.throwOnOr) throw new TypeError('or is not a function')
        return chain
      },
      order: () => Promise.resolve({ data: state.rows, error: null })
    }
    return chain
  }),
  channel: vi.fn(() => channelMock),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)

afterEach(() => useCopilotRuns().stop())

describe('useCopilotRuns.refresh', () => {
  it('swallows a query that throws, and leaves the mirror unready', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      state.throwOnOr = true
      useCopilotRuns().start('user-1')
      await new Promise((r) => setTimeout(r, 0))
      expect(unhandled).not.toHaveBeenCalled()
      expect(useCopilotRunsReady().value).toBe(false)
      expect(warn).toHaveBeenCalledWith('[nexow] copilot runs refresh failed', expect.any(TypeError))
    } finally {
      process.off('unhandledRejection', unhandled)
      warn.mockRestore()
    }
  })

  it('still mirrors the runs when the query answers', async () => {
    state.throwOnOr = false
    state.rows = []
    useCopilotRuns().start('user-2')
    await new Promise((r) => setTimeout(r, 0))
    expect(useCopilotRunsReady().value).toBe(true)
  })
})
