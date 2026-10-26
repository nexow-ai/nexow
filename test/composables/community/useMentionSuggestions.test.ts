// @vitest-environment node
//
// useMentionSuggestions: @mention autocomplete for a composer/comment draft.
//
// Two jobs, one composable, and they are easy to confuse. The POPUP is about the
// token still being typed at the caret; `mentionedProfiles` is about every
// COMPLETE token in the draft, resolved against real profiles so the UI can show
// which mentions actually registered. The trailing token must belong to exactly
// one of those — counted as "already mentioned" it would filter itself out of its
// own suggestions, and confirmed as complete it would flash a half-typed handle
// as a real person. These tests pin that split, the debounce + sequence guards,
// the negative-result cache (an unknown handle is queried once), the draft
// rewrite on pick, and the keyboard contract that tells the host whether the
// event was consumed.

import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest'
import { nextTick, ref, type Ref } from 'vue'

type Row = Record<string, unknown>
type RpcResult = { data: Row[] | null, error: { message: string } | null }

const state = {
  rpcCalls: [] as Array<Record<string, unknown> | undefined>,
  rpcRows: [] as Row[],
  rpcError: null as { message: string } | null,
  manualRpc: false,
  pendingRpc: [] as Array<(result: RpcResult) => void>,
  profiles: [] as Row[],
  profileLookups: [] as string[][],
  /** The official @nexow row (`eq('username','nexow').eq('is_official',true)`). */
  official: null as Row | null
}

const client = {
  rpc: vi.fn((_fn: string, args?: Record<string, unknown>): Promise<RpcResult> => {
    state.rpcCalls.push(args)
    if (state.manualRpc) return new Promise<RpcResult>((r) => { state.pendingRpc.push(r) })
    return Promise.resolve({ data: state.rpcRows, error: state.rpcError })
  }),
  from: vi.fn((_table: string) => ({
    select: (_columns?: string) => {
      const chain: Record<string, unknown> = {
        eq: () => chain,
        maybeSingle: () => Promise.resolve({ data: state.official, error: null }),
        in: (_column: string, values: string[]) => {
          state.profileLookups.push(values)
          const rows = state.profiles.filter((p) => values.includes(String(p.username)))
          return Promise.resolve({ data: rows, error: null })
        }
      }
      return chain
    }
  }))
}

vi.mock(
  '../../../node_modules/@nuxtjs/supabase/dist/runtime/composables/useSupabaseClient',
  () => ({ useSupabaseClient: () => client })
)

function suggestion(id: string, username: string | null): Row {
  return { id, username, display_name: username, avatar_url: null }
}

interface FakeKey {
  key: string
  preventDefault: Mock
  stopPropagation: Mock
}

function key(name: string): FakeKey {
  return { key: name, preventDefault: vi.fn(), stopPropagation: vi.fn() }
}

let text: Ref<string>
let api: Awaited<ReturnType<typeof build>>

async function build() {
  const { useMentionSuggestions } = await import('~/composables/community/useMentionSuggestions')
  return useMentionSuggestions(text)
}

/** Type a whole draft and let both debounces elapse. */
async function type(value: string): Promise<void> {
  text.value = value
  await nextTick()
  await vi.advanceTimersByTimeAsync(250)
}

describe('useMentionSuggestions', () => {
  beforeEach(async () => {
    state.rpcCalls = []
    state.rpcRows = []
    state.rpcError = null
    state.manualRpc = false
    state.pendingRpc = []
    state.profiles = []
    state.profileLookups = []
    state.official = null
    vi.clearAllMocks()
    vi.useFakeTimers()
    text = ref('')
    api = await build()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens on a trailing @token of two or more characters', async () => {
    state.rpcRows = [suggestion('u1', 'ada'), suggestion('u2', 'adam')]

    await type('hey @ad')

    expect(state.rpcCalls[0]).toEqual({ p_query: 'ad', p_limit: 6 })
    expect(api.open.value).toBe(true)
    expect(api.suggestions.value.map((s) => s.username)).toEqual(['ada', 'adam'])
    expect(api.highlighted.value).toBe(0)
  })

  it('stays quiet below two characters and for a token that is not at the caret', async () => {
    await type('hey @a')
    expect(state.rpcCalls).toHaveLength(0)
    expect(api.open.value).toBe(false)

    // Mid-sentence mention: the caret has moved on, so there is nothing to complete.
    await type('hey @ada there')
    expect(state.rpcCalls).toHaveLength(0)
    expect(api.open.value).toBe(false)
  })

  it('debounces the lookup rather than querying per keystroke', async () => {
    text.value = 'hi @a'
    await nextTick()
    text.value = 'hi @ad'
    await nextTick()
    text.value = 'hi @ada'
    await nextTick()
    expect(state.rpcCalls).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(250)
    expect(state.rpcCalls).toHaveLength(1)
    expect(state.rpcCalls[0]).toMatchObject({ p_query: 'ada' })
  })

  it('will not suggest someone the draft has already mentioned', async () => {
    state.rpcRows = [suggestion('u1', 'ada'), suggestion('u2', 'adam'), suggestion('u3', null)]

    await type('cc @ada and @ad')

    // 'ada' is a COMPLETE mention already in the draft; the row with no username
    // can never be applied, so it is dropped too.
    expect(api.suggestions.value.map((s) => s.username)).toEqual(['adam'])
    expect(api.open.value).toBe(true)
  })

  it('closes when the lookup fails or comes back empty', async () => {
    state.rpcRows = [suggestion('u1', 'ada')]
    await type('@ad')
    expect(api.open.value).toBe(true)

    state.rpcRows = []
    await type('@ada')
    expect(api.open.value).toBe(false)
    expect(api.suggestions.value).toEqual([])

    state.rpcRows = [suggestion('u1', 'ada')]
    state.rpcError = { message: 'timeout' }
    await type('@adam')
    expect(api.open.value).toBe(false)
  })

  it('an abandoned lookup cannot reopen the popup after the user backspaced away', async () => {
    state.manualRpc = true
    await type('@ad')
    expect(state.pendingRpc).toHaveLength(1)

    // Down to one character: the composable bumps its sequence and closes.
    await type('@a')
    state.pendingRpc[0]!({ data: [suggestion('u1', 'ada')], error: null })
    await vi.advanceTimersByTimeAsync(0)

    expect(api.open.value).toBe(false)
    expect(api.suggestions.value).toEqual([])
  })

  it('picking rewrites only the trailing token and leaves a trailing space', async () => {
    state.rpcRows = [suggestion('u1', 'adam')]
    await type('cc @ada plus @ad')

    api.apply(api.suggestions.value[0]!)

    expect(text.value).toBe('cc @ada plus @adam ')
    expect(api.open.value).toBe(false)
    expect(api.suggestions.value).toEqual([])
  })

  it('a suggestion with no username is not applicable', async () => {
    text.value = 'cc @ad'
    api.apply({ id: 'u9', username: null, display_name: null, avatar_url: null })
    expect(text.value).toBe('cc @ad')
  })

  it('a picked mention is confirmed from cache, without another profile query', async () => {
    state.rpcRows = [suggestion('u1', 'adam')]
    await type('cc @ad')
    api.apply(api.suggestions.value[0]!)

    state.profileLookups = []
    await type(text.value)

    expect(state.profileLookups).toEqual([])
    expect(api.mentionedProfiles.value.map((p) => p.username)).toEqual(['adam'])
  })

  it('resolves complete tokens against real profiles and remembers the misses', async () => {
    state.profiles = [suggestion('u1', 'ada')]

    await type('hi @ada and @ghost ')

    expect(state.profileLookups).toEqual([['ada', 'ghost']])
    // Only the handle that exists is shown as a registered mention.
    expect(api.mentionedProfiles.value.map((p) => p.username)).toEqual(['ada'])

    // Both answers are cached — including the miss — so editing on does not re-query.
    await type('hi @ada and @ghost again')
    expect(state.profileLookups).toHaveLength(1)
    expect(api.mentionedProfiles.value.map((p) => p.username)).toEqual(['ada'])
  })

  it('excludes the token still being typed from the confirmed list', async () => {
    state.profiles = [suggestion('u1', 'ada'), suggestion('u2', 'adam')]

    await type('hi @ada @adam')

    // 'adam' trails the caret — it belongs to the popup, not to the confirmed set.
    expect(state.profileLookups).toEqual([['ada']])
    expect(api.mentionedProfiles.value.map((p) => p.username)).toEqual(['ada'])
  })

  it('deduplicates a handle mentioned twice', async () => {
    state.profiles = [suggestion('u1', 'ada')]

    await type('@ada and @Ada again ')

    expect(state.profileLookups).toEqual([['ada']])
    expect(api.mentionedProfiles.value.map((p) => p.id)).toEqual(['u1'])
  })

  it('keyboard: arrows wrap, Enter/Tab pick, Escape closes — all reported as consumed', async () => {
    state.rpcRows = [suggestion('u1', 'ada'), suggestion('u2', 'adam'), suggestion('u3', 'adele')]
    await type('@ad')

    const down = key('ArrowDown')
    expect(api.handleKeydown(down as unknown as KeyboardEvent)).toBe(true)
    expect(down.preventDefault).toHaveBeenCalled()
    expect(down.stopPropagation).toHaveBeenCalled()
    expect(api.highlighted.value).toBe(1)

    const up = key('ArrowUp')
    api.handleKeydown(up as unknown as KeyboardEvent)
    expect(api.highlighted.value).toBe(0)
    // Wraps to the end rather than sticking at the top.
    api.handleKeydown(key('ArrowUp') as unknown as KeyboardEvent)
    expect(api.highlighted.value).toBe(2)

    const enter = key('Enter')
    expect(api.handleKeydown(enter as unknown as KeyboardEvent)).toBe(true)
    expect(text.value).toBe('@adele ')
    expect(api.open.value).toBe(false)
  })

  it('Tab picks the highlighted row too', async () => {
    state.rpcRows = [suggestion('u1', 'ada'), suggestion('u2', 'adam')]
    await type('@ad')
    api.handleKeydown(key('ArrowDown') as unknown as KeyboardEvent)

    expect(api.handleKeydown(key('Tab') as unknown as KeyboardEvent)).toBe(true)
    expect(text.value).toBe('@adam ')
  })

  it('Escape closes without touching the draft', async () => {
    state.rpcRows = [suggestion('u1', 'ada')]
    await type('@ad')

    expect(api.handleKeydown(key('Escape') as unknown as KeyboardEvent)).toBe(true)
    expect(api.open.value).toBe(false)
    expect(text.value).toBe('@ad')
  })

  it('reports every key as unconsumed while the popup is closed, so Enter still submits', async () => {
    expect(api.handleKeydown(key('Enter') as unknown as KeyboardEvent)).toBe(false)
    expect(api.handleKeydown(key('ArrowDown') as unknown as KeyboardEvent)).toBe(false)

    state.rpcRows = [suggestion('u1', 'ada')]
    await type('@ad')
    // …and an unrelated key is passed straight through even when it is open.
    expect(api.handleKeydown(key('a') as unknown as KeyboardEvent)).toBe(false)
  })

  it('close() can be driven by the host (blur / outside click)', async () => {
    state.rpcRows = [suggestion('u1', 'ada')]
    await type('@ad')
    expect(api.open.value).toBe(true)

    api.close()

    expect(api.open.value).toBe(false)
    expect(api.suggestions.value).toEqual([])
  })

  it('pins the official @nexow first from @n, below the two-character floor', async () => {
    state.official = suggestion('nx', 'nexow')
    await type('hey @n')
    expect(state.rpcCalls).toHaveLength(0) // search_profiles still needs two characters
    expect(api.open.value).toBe(true)
    expect(api.suggestions.value.map((s) => s.username)).toEqual(['nexow'])

    state.rpcRows = [suggestion('u1', 'nelly'), suggestion('nx', 'nexow')]
    await type('hey @ne')
    expect(api.suggestions.value.map((s) => s.username)).toEqual(['nexow', 'nelly'])
  })

  it('pins nothing once the query leaves the handle, or while the account does not exist', async () => {
    state.official = suggestion('nx', 'nexow')
    state.rpcRows = [suggestion('u1', 'nelly')]
    await type('hey @nel')
    expect(api.suggestions.value.map((s) => s.username)).toEqual(['nelly'])

    state.official = null
    api = await build()
    await type('hey @n')
    expect(api.open.value).toBe(false)
  })
})
