// @vitest-environment node
//
// `server/api/widgets/{ack,cancel,meta}.post.ts`.
//
// ack and cancel are the two halves of the deliberate-stop / durable-handoff protocol
// around the widgets:build sweep, and both are written to FAIL SOFT on purpose. That
// makes them easy to break silently, because a broken one still returns 200:
//
//   * cancel says "this Stop was deliberate", so the sweep does not re-run the turn and
//     charge the user a second time. If the RPC errors the route must still answer
//     { cancelled: false } — never throw — because the local abort has already happened
//     and is what the user sees; the fallback is the old re-run behaviour, which
//     persistBuildResult's turn-id idempotency makes safe;
//   * ack says "the result is durably stored". A missing ack must leave the lease to
//     expire so the sweep RESCUES the turn, so `acked` has to reflect the RPC's own
//     boolean rather than merely "no error";
//   * both address the turn by turnId — the client never learns the job id — and both go
//     through security-definer RPCs filtered on auth.uid(), so the caller's own client is
//     used, NOT the service role.
//
// meta is a paid model proxy: it must open a credit gate before spending, and REFUND in
// full when the model call throws.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

const rpc = vi.hoisted(() => ({
  calls: [] as { fn: string, args: Record<string, unknown> }[],
  result: { data: true as unknown, error: null as { message: string } | null }
}))

const cfgState = vi.hoisted(() => ({ runtimeConfig: { openrouterApiKey: 'sk-test' } as Record<string, unknown> }))

vi.mock('#app/nuxt', () => ({
  useRuntimeConfig: () => cfgState.runtimeConfig
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseClient: async () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpc.calls.push({ fn, args })
      return rpc.result
    }
  })
}))

const auth = vi.hoisted(() => ({ userId: 'user-1' as string | null }))

vi.mock('~~/server/utils/requestUser', async () =>
  (await import('./requestUserMock')).withRequireUserId({ requestUserId: async () => auth.userId }))

const gateState = vi.hoisted(() => ({
  opened: [] as Record<string, unknown>[],
  finished: [] as Record<string, unknown>[]
}))

vi.mock('~~/server/utils/billing/credits', () => ({
  estimateTokens: (chars: number) => Math.ceil(Math.max(0, chars) / 3.5),
  openCreditGate: vi.fn(async (_event: unknown, opts: Record<string, unknown>) => {
    gateState.opened.push(opts)
    return {
      userId: 'test-user',
      holdId: 'test-hold',
      granted: 999_999,
      cappedMaxTokens: opts.maxTokens as number,
      finish: vi.fn(async (r: Record<string, unknown>) => { gateState.finished.push(r) })
    }
  })
}))

const sdk = vi.hoisted(() => ({
  createArgs: undefined as unknown,
  throwOnCreate: null as Error | null,
  text: '{"description":"A BTC ticker","category":"markets","tags":["btc","price"]}'
}))

vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    messages = {
      create: async (args: unknown) => {
        sdk.createArgs = args
        if (sdk.throwOnCreate) throw sdk.throwOnCreate
        return {
          content: [{ type: 'text', text: sdk.text }],
          usage: { input_tokens: 100, output_tokens: 20 }
        }
      }
    }
  }
  return { default: FakeAnthropic }
})

// ---- Nitro auto-import shims ---------------------------------------------------

let bodyToReturn: unknown

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  const { useRuntimeConfig } = await import('#app/nuxt')
  g.useRuntimeConfig = useRuntimeConfig
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

type Handler = (event: unknown) => Promise<any>
let ack: Handler
let cancel: Handler
let meta: Handler

beforeAll(async () => {
  ack = (await import('~~/server/api/widgets/ack.post')).default as unknown as Handler
  cancel = (await import('~~/server/api/widgets/cancel.post')).default as unknown as Handler
  meta = (await import('~~/server/api/widgets/meta.post')).default as unknown as Handler
})

const event = () => ({}) as unknown

beforeEach(() => {
  auth.userId = 'user-1'
  rpc.calls = []
  rpc.result = { data: true, error: null }
  gateState.opened = []
  gateState.finished = []
  sdk.createArgs = undefined
  sdk.throwOnCreate = null
  sdk.text = '{"description":"A BTC ticker","category":"markets","tags":["btc","price"]}'
  cfgState.runtimeConfig = { openrouterApiKey: 'sk-test' }
})

describe('POST /api/widgets/cancel', () => {
  it('refuses an anonymous caller before touching the RPC', async () => {
    auth.userId = null
    bodyToReturn = { turnId: 'turn-1' }
    await expect(cancel(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(rpc.calls).toHaveLength(0)
  })

  it('cancels the turn by its idempotency key', async () => {
    bodyToReturn = { turnId: 'turn-1' }
    expect(await cancel(event())).toEqual({ cancelled: true })
    expect(rpc.calls).toEqual([{ fn: 'cancel_widget_build', args: { p_turn_id: 'turn-1' } }])
  })

  it('reports cancelled: false when the RPC found no such turn', async () => {
    rpc.result = { data: false, error: null }
    bodyToReturn = { turnId: 'turn-gone' }
    expect(await cancel(event())).toEqual({ cancelled: false })
  })

  it('never fails the user\'s Stop over bookkeeping', async () => {
    // The local abort has already happened; throwing here would surface an error for
    // something the user experienced as working.
    rpc.result = { data: null, error: { message: 'rpc exploded' } }
    bodyToReturn = { turnId: 'turn-1' }
    await expect(cancel(event())).resolves.toEqual({ cancelled: false })
  })

  it('requires a turnId, and bounds its length', async () => {
    for (const turnId of [undefined, '', '   ', 42, 'x'.repeat(201)]) {
      bodyToReturn = { turnId }
      await expect(cancel(event()), String(turnId)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(rpc.calls).toHaveLength(0)
  })
})

describe('POST /api/widgets/ack', () => {
  it('refuses an anonymous caller before touching the RPC', async () => {
    auth.userId = null
    bodyToReturn = { turnId: 'turn-1' }
    await expect(ack(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(rpc.calls).toHaveLength(0)
  })

  it('acks a stored turn, passing the version it committed', async () => {
    bodyToReturn = { turnId: 'turn-1', versionId: 'v-9' }
    expect(await ack(event())).toEqual({ acked: true })
    expect(rpc.calls).toEqual([
      { fn: 'ack_widget_build', args: { p_turn_id: 'turn-1', p_version_id: 'v-9' } }
    ])
  })

  it('sends a null version rather than junk when the client has none', async () => {
    for (const versionId of [undefined, '', 42, 'x'.repeat(201)]) {
      rpc.calls = []
      bodyToReturn = { turnId: 'turn-1', versionId }
      await ack(event())
      expect(rpc.calls[0]!.args.p_version_id, String(versionId)).toBeNull()
    }
  })

  it('reports acked: false when the RPC says it changed nothing', async () => {
    // Load-bearing: `acked` must track the RPC's boolean, not merely "no error" —
    // a false ack is what leaves the lease to expire so the sweep rescues the turn.
    rpc.result = { data: false, error: null }
    bodyToReturn = { turnId: 'turn-1' }
    expect(await ack(event())).toEqual({ acked: false })
  })

  it('swallows an RPC failure — the user already has their widget', async () => {
    rpc.result = { data: null, error: { message: 'rpc exploded' } }
    bodyToReturn = { turnId: 'turn-1' }
    await expect(ack(event())).resolves.toEqual({ acked: false })
  })

  it('requires a turnId', async () => {
    for (const turnId of [undefined, '', 42, 'x'.repeat(201)]) {
      bodyToReturn = { turnId }
      await expect(ack(event()), String(turnId)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(rpc.calls).toHaveLength(0)
  })
})

describe('POST /api/widgets/meta', () => {
  it('returns sanitized metadata and settles the credit hold with what was spent', async () => {
    bodyToReturn = { title: 'BTC ticker', prompt: 'a btc price widget', code: 'export function render(){}' }
    const res = await meta(event())

    expect(res.meta).toMatchObject({ description: 'A BTC ticker', category: 'markets' })
    expect(gateState.opened[0]).toMatchObject({ route: '/api/widgets/meta', kind: 'title', rounds: 1 })
    expect(gateState.finished).toHaveLength(1)
    expect(gateState.finished[0]!.usage).toMatchObject({ inputTokens: 100, outputTokens: 20 })
  })

  it('opens the gate BEFORE calling the model', async () => {
    bodyToReturn = { title: 'BTC ticker' }
    await meta(event())
    // If the model were called first, an out-of-credit user would get a free call.
    expect(gateState.opened).toHaveLength(1)
    expect(sdk.createArgs).toBeTruthy()
  })

  it('refunds in full when the model call throws', async () => {
    sdk.throwOnCreate = new Error('upstream 529')
    bodyToReturn = { title: 'BTC ticker' }

    await expect(meta(event())).rejects.toThrow('upstream 529')
    // Nothing was spent, so the hold must be settled at zero rather than left open.
    expect(gateState.finished).toHaveLength(1)
    expect(gateState.finished[0]!.usage).toMatchObject({ inputTokens: 0, outputTokens: 0 })
  })

  it('caps title, prompt and code before they reach the model', async () => {
    bodyToReturn = { title: 'T'.repeat(500), prompt: 'P'.repeat(9000), code: 'C'.repeat(40_000) }
    await meta(event())

    const sent = (sdk.createArgs as { messages: { content: string }[] }).messages[0]!.content
    expect(sent).toContain('T'.repeat(200))
    expect(sent).not.toContain('T'.repeat(201))
    expect(sent).toContain('P'.repeat(4000))
    expect(sent).not.toContain('P'.repeat(4001))
    expect(sent).toContain('C'.repeat(16_000))
    expect(sent).not.toContain('C'.repeat(16_001))
  })

  it('rejects a request with no widget content at all, before spending anything', async () => {
    bodyToReturn = { title: '   ', prompt: '', code: '' }
    await expect(meta(event())).rejects.toMatchObject({ statusCode: 400 })
    expect(gateState.opened).toHaveLength(0)
  })

  it('502s when the model returns nothing usable', async () => {
    sdk.text = 'I am afraid I cannot do that.'
    bodyToReturn = { title: 'BTC ticker' }
    await expect(meta(event())).rejects.toMatchObject({ statusCode: 502 })
    // Still settled — the tokens were genuinely spent even though the answer was junk.
    expect(gateState.finished).toHaveLength(1)
  })

  it('500s when the deployment has no Anthropic key, before opening a gate', async () => {
    cfgState.runtimeConfig = {}
    const savedEnv = process.env.NUXT_OPENROUTER_API_KEY
    delete process.env.NUXT_OPENROUTER_API_KEY
    try {
      bodyToReturn = { title: 'BTC ticker' }
      await expect(meta(event())).rejects.toMatchObject({ statusCode: 500 })
      expect(gateState.opened).toHaveLength(0)
    } finally {
      if (savedEnv !== undefined) process.env.NUXT_OPENROUTER_API_KEY = savedEnv
    }
  })
})
