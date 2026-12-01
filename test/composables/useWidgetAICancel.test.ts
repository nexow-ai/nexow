// Stop on a platform build has to mark the turn cancelled on the server, or the disconnect
// the local abort causes is read as a dropped connection: the turn is handed over to its
// next slice and keeps building. The two race, so the cancel is sent again once the
// disconnect has landed — and it goes straight to the RPC, the route only as a fallback.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useApiKey } from '~/composables/codegen/useApiKey'
import { CANCEL_FOLLOW_UP_MS, useWidgetAI } from '~/composables/codegen/useWidgetAI'

const rpc = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ data: true, error: null as { message: string } | null })))
mockNuxtImport('useSupabaseClient', () => () => ({ rpc }))

const fetchMock = vi.fn(async (..._args: unknown[]) => ({ cancelled: true }))

beforeEach(() => {
  vi.useFakeTimers()
  rpc.mockReset()
  rpc.mockResolvedValue({ data: true, error: null })
  fetchMock.mockClear()
  vi.stubGlobal('$fetch', fetchMock)
  // The default builder pick is a Nexow model, so builds run on the platform.
  expect(useApiKey().mode.value).toBe('platform')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const cancelCalls = () => rpc.mock.calls.filter(([fn]) => fn === 'cancel_widget_build')

describe('useWidgetAI.abort — Stop on a platform build', () => {
  it('cancels the turn at once, then again after the disconnect has landed', async () => {
    useWidgetAI('w-cancel').abort('turn-9')
    await vi.advanceTimersByTimeAsync(0)
    expect(cancelCalls()).toEqual([['cancel_widget_build', { p_turn_id: 'turn-9' }]])

    await vi.advanceTimersByTimeAsync(CANCEL_FOLLOW_UP_MS)
    expect(cancelCalls()).toHaveLength(2)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('falls back to the cancel route when the browser cannot make the call', async () => {
    rpc.mockResolvedValue({ data: false, error: { message: 'JWT expired' } })
    useWidgetAI('w-cancel').abort('turn-10')
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledWith('/api/widgets/cancel', { method: 'POST', body: { turnId: 'turn-10' } })
  })

  it('sends nothing to the server without a turn to name', async () => {
    useWidgetAI('w-cancel').abort()
    await vi.advanceTimersByTimeAsync(CANCEL_FOLLOW_UP_MS)
    expect(cancelCalls()).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
