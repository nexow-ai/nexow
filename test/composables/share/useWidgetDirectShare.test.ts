// A widget sent privately, recipient side (0156). The row is readable by its two
// parties only, so "nothing came back" is an ANSWER (taken back, or not yours),
// not an error; and the failures that are errors must be told apart, because the
// page words them differently: a backend without 0156 is not a flaky network.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import {
  useWidgetDirectShare,
  widgetShareProblemOf,
  WidgetShareError
} from '~/composables/share/useWidgetDirectShare'

const ID = '11111111-2222-4333-8444-555555555555'

const state = vi.hoisted(() => ({
  viewer: 'me' as string | null,
  shareRow: null as Record<string, unknown> | null,
  shareError: null as { code?: string, message?: string } | null,
  profiles: {} as Record<string, Record<string, unknown>>,
  rpc: vi.fn(),
  tables: [] as string[]
}))

function client() {
  return {
    from(table: string) {
      state.tables.push(table)
      let id = ''
      const chain = {
        select: () => chain,
        eq: (_c: string, v: string) => { id = v; return chain },
        maybeSingle: async () => table === 'widget_direct_shares'
          ? { data: state.shareError ? null : state.shareRow, error: state.shareError }
          : { data: state.profiles[id] ?? null, error: null }
      }
      return chain
    },
    rpc: state.rpc
  }
}

mockNuxtImport('useSupabaseClient', () => () => client())
mockNuxtImport('useAuth', () => () => ({ userId: ref(state.viewer), isAuthenticated: ref(!!state.viewer) }))

const row = (over: Record<string, unknown> = {}) => ({
  id: ID,
  sender_id: 'alice',
  recipient_id: 'me',
  title: 'Revenue monitor',
  prompt: 'A revenue chart',
  code: 'export function render() {}',
  files: [],
  created_at: '2026-09-28T10:00:00Z',
  accepted_at: null,
  accepted_widget_id: null,
  ...over
})

describe('useWidgetDirectShare', () => {
  beforeEach(() => {
    state.viewer = 'me'
    state.shareRow = row()
    state.shareError = null
    state.tables = []
    state.profiles = {
      alice: { id: 'alice', username: 'alice', display_name: 'Alice', avatar_url: 'https://a/x.png' },
      me: { id: 'me', username: 'me', display_name: 'Me', avatar_url: null }
    }
    state.rpc.mockReset()
  })

  it('loads a share with its sender, through the viewer\'s own session', async () => {
    const share = await useWidgetDirectShare().load(ID)
    expect(share).toMatchObject({
      id: ID,
      title: 'Revenue monitor',
      prompt: 'A revenue chart',
      acceptedWidgetId: null,
      sender: { display_name: 'Alice' },
      recipient: null
    })
  })

  it('names the recipient only for the sender', async () => {
    state.viewer = 'alice'
    const share = await useWidgetDirectShare().load(ID)
    expect(share?.recipient?.display_name).toBe('Me')
  })

  it('reads nothing as "not available", and never asks for a malformed id', async () => {
    state.shareRow = null
    expect(await useWidgetDirectShare().load(ID)).toBeNull()
    state.tables = []
    expect(await useWidgetDirectShare().load('not-a-uuid')).toBeNull()
    expect(state.tables).toEqual([])
  })

  it('tells a backend without 0156 apart from other failures', async () => {
    state.shareError = { code: 'PGRST205', message: 'Could not find the table' }
    await expect(useWidgetDirectShare().load(ID)).rejects.toMatchObject({ problem: 'unavailable' })
  })

  it('accepts through the RPC and returns the new widget id', async () => {
    state.rpc.mockResolvedValue({ data: 'widget-9', error: null })
    expect(await useWidgetDirectShare().accept(ID)).toBe('widget-9')
    expect(state.rpc).toHaveBeenCalledWith('accept_widget_share', { p_share_id: ID })
  })

  it('reports the RPC\'s refusals as problems the page can word', async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: 'P0002', message: 'this share is not for you' } })
    const error = await useWidgetDirectShare().accept(ID).catch((e) => e)
    expect(error).toBeInstanceOf(WidgetShareError)
    expect(error.problem).toBe('notFound')

    state.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } })
    await expect(useWidgetDirectShare().accept(ID)).rejects.toMatchObject({ problem: 'unavailable' })

    state.rpc.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(useWidgetDirectShare().accept(ID)).rejects.toMatchObject({ problem: 'network' })
  })
})

describe('widgetShareProblemOf', () => {
  it('classifies server codes and transport failures', () => {
    expect(widgetShareProblemOf({ code: '42883' })).toBe('unavailable')
    expect(widgetShareProblemOf({ code: '42P01' })).toBe('unavailable')
    expect(widgetShareProblemOf({ code: '42501' })).toBe('signedOut')
    expect(widgetShareProblemOf({ code: 'P0002' })).toBe('notFound')
    expect(widgetShareProblemOf({ message: 'TypeError: Failed to fetch' })).toBe('network')
    expect(widgetShareProblemOf({ code: 'XX000', message: 'boom' })).toBe('other')
  })
})
