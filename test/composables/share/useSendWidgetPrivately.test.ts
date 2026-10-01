// A widget sent privately, sender side (0156). The share is made by the server
// from what is in the cloud, then announced by a DM in the exact shape the
// mobile app writes — so a message sent from the web is the same card on both
// clients. A DM that cannot be sent takes the share back.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import {
  privateShareTitle,
  sendWidgetProblemOf,
  usePrivateWidgetSender,
  SendWidgetError
} from '~/composables/share/useSendWidgetPrivately'

const SHARE = '11111111-2222-4333-8444-555555555555'

const state = vi.hoisted(() => ({
  viewer: 'me' as string | null,
  cloud: true,
  rpc: vi.fn(),
  deleted: [] as Array<{ table: string, id: string }>,
  flush: vi.fn(async () => true)
}))

vi.mock('~/sync/mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/sync/mode')>()),
  isCloudMode: () => state.cloud
}))
vi.mock('~/sync/outbox', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/sync/outbox')>()),
  flushOutbox: state.flush
}))

// App plugins boot against this client too (agent deployments, presence…), so
// every other query is a harmless empty answer rather than a crash.
function emptyQuery(): unknown {
  const result = { data: [], error: null }
  const chain: Record<string, unknown> = new Proxy({}, {
    get: (_t, key) => {
      if (key === 'then') return (resolve: (v: unknown) => void) => resolve(result)
      return () => chain
    }
  })
  return chain
}

function client() {
  return {
    rpc: state.rpc,
    channel: () => emptyQuery(),
    removeChannel: () => {},
    from(table: string) {
      if (table !== 'widget_direct_shares') return emptyQuery()
      return {
        delete: () => ({
          eq: async (_c: string, id: string) => {
            state.deleted.push({ table, id })
            return { error: null }
          }
        })
      }
    }
  }
}

mockNuxtImport('useSupabaseClient', () => () => client())
mockNuxtImport('useAuth', () => () => ({ userId: ref(state.viewer), isAuthenticated: ref(!!state.viewer) }))

function rpcAnswers(share: unknown, dm: unknown = { data: { id: 'm1' }, error: null }) {
  state.rpc.mockImplementation(async (name: string) => (name === 'share_widget_direct' ? share : dm))
}

describe('usePrivateWidgetSender', () => {
  beforeEach(() => {
    state.viewer = 'me'
    state.cloud = true
    state.deleted = []
    state.rpc.mockReset()
    state.flush.mockClear()
  })

  it('shares, then messages the link in the mobile app\'s exact format', async () => {
    rpcAnswers({ data: SHARE, error: null })
    const id = await usePrivateWidgetSender().send({ recipientId: 'bob', widgetId: 'w1', title: '  Revenue monitor ' })
    expect(id).toBe(SHARE)
    expect(state.flush).toHaveBeenCalled()
    expect(state.rpc).toHaveBeenNthCalledWith(1, 'share_widget_direct', {
      p_recipient: 'bob',
      p_widget_id: 'w1',
      p_title: 'Revenue monitor'
    })
    expect(state.rpc).toHaveBeenNthCalledWith(2, 'send_direct_message', {
      p_recipient: 'bob',
      p_body: `Revenue monitor\nhttps://x.nexow.ai/ws/${SHARE}`
    })
    expect(state.deleted).toEqual([])
  })

  it('takes the share back when the message is refused', async () => {
    rpcAnswers({ data: SHARE, error: null }, { data: null, error: { code: '42501', message: 'not allowed' } })
    const error = await usePrivateWidgetSender().send({ recipientId: 'bob', widgetId: 'w1', title: 'W' }).catch((e) => e)
    expect(error).toBeInstanceOf(SendWidgetError)
    expect(error.problem).toBe('messageFailed')
    expect(state.deleted).toEqual([{ table: 'widget_direct_shares', id: SHARE }])
  })

  it('reports the server\'s refusals without sending any message', async () => {
    rpcAnswers({ data: null, error: { code: '42501', message: 'you can only send a widget to someone who follows you' } })
    await expect(usePrivateWidgetSender().send({ recipientId: 'bob', widgetId: 'w1', title: 'W' }))
      .rejects.toMatchObject({ problem: 'notFollower' })
    expect(state.rpc).toHaveBeenCalledTimes(1)
  })

  it('does not ask the server when it has nothing to snapshot', async () => {
    state.cloud = false
    await expect(usePrivateWidgetSender().send({ recipientId: 'bob', widgetId: 'w1', title: 'W' }))
      .rejects.toMatchObject({ problem: 'localOnly' })
    state.cloud = true
    state.viewer = null
    await expect(usePrivateWidgetSender().send({ recipientId: 'bob', widgetId: 'w1', title: 'W' }))
      .rejects.toMatchObject({ problem: 'signedOut' })
    expect(state.rpc).not.toHaveBeenCalled()
  })
})

describe('sendWidgetProblemOf', () => {
  it('maps every error share_widget_direct raises', () => {
    expect(sendWidgetProblemOf({ code: '42501' })).toBe('notFollower')
    expect(sendWidgetProblemOf({ code: 'P0002' })).toBe('notBuilt')
    expect(sendWidgetProblemOf({ code: '22023' })).toBe('notBuilt')
    expect(sendWidgetProblemOf({ code: '54000' })).toBe('tooMany')
    expect(sendWidgetProblemOf({ code: 'PGRST202' })).toBe('unavailable')
    expect(sendWidgetProblemOf({ code: '42883' })).toBe('unavailable')
    expect(sendWidgetProblemOf(new TypeError('Failed to fetch'))).toBe('network')
    expect(sendWidgetProblemOf({ code: 'XX000', message: 'boom' })).toBe('other')
  })
})

describe('privateShareTitle', () => {
  it('keeps to the row\'s limits so the message and the card agree', () => {
    expect(privateShareTitle('  Chart  ')).toBe('Chart')
    expect(privateShareTitle('')).toBe('Widget')
    expect(privateShareTitle(null)).toBe('Widget')
    expect(privateShareTitle('x'.repeat(200))).toHaveLength(120)
  })
})
