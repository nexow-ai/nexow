// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { CHAT_COMMANDS, filterCommands, findCommand, parseSlash, type ChatCommandContext } from '~/widgets/chatCommands'

function ctx(mode: 'build' | 'plan' = 'build'): ChatCommandContext & { calls: string[] } {
  const calls: string[] = []
  let m = mode
  return {
    calls,
    chat: {
      compact: () => { calls.push('compact') },
      reset: () => { calls.push('reset') },
      retry: () => { calls.push('retry') },
      stop: () => { calls.push('stop') }
    },
    prefs: {
      toggle: (k) => { calls.push(`toggle:${k}`) },
      setReasoning: (l) => { calls.push(`reasoning:${l}`) },
      toggleReasoning: () => { calls.push('reasoning:toggle') }
    },
    mode: () => m,
    setMode: (next) => { m = next; calls.push(`mode:${next}`) },
    ui: {
      openAttach: () => { calls.push('attach') },
      openConnections: (q) => { calls.push(`connections:${q ?? ''}`) },
      setTab: (t) => { calls.push(`tab:${t}`) },
      note: (k) => { calls.push(`note:${k}`) },
      confirm: vi.fn(async () => true)
    }
  }
}

describe('parseSlash', () => {
  it('parses a single-line command with its argument, and nothing else', () => {
    expect(parseSlash('/reasoning deep')?.arg).toBe('deep')
    expect(parseSlash('/reasoning deep')?.command.name).toBe('reasoning')
    expect(parseSlash('  /web ')?.command.name).toBe('web')
    expect(parseSlash('/nope')).toBeNull()
    expect(parseSlash('/web\nand more')).toBeNull()
    expect(parseSlash('add /web to it')).toBeNull()
  })
})

describe('commands', () => {
  it('every command runs through the context', async () => {
    const c = ctx()
    for (const cmd of CHAT_COMMANDS) await cmd.run(c, '')
    expect(c.calls).toEqual(expect.arrayContaining(['compact', 'reset', 'retry', 'stop', 'toggle:turbo', 'toggle:webSearch', 'reasoning:toggle', 'connections:', 'attach', 'note:cost', 'note:help', 'tab:docs', 'tab:links', 'tab:code', 'tab:stats', 'mode:plan']))
  })
  it('/reasoning validates its argument', async () => {
    const c = ctx()
    await findCommand('reasoning')!.run(c, 'deep')
    await findCommand('reasoning')!.run(c, 'bogus')
    expect(c.calls).toEqual(['reasoning:deep', 'reasoning:toggle'])
  })
  it('/clear asks first and does nothing on a refusal', async () => {
    const c = ctx()
    ;(c.ui.confirm as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false)
    await findCommand('clear')!.run(c, '')
    expect(c.calls).toEqual([])
    await findCommand('clear')!.run(c, '')
    expect(c.calls).toEqual(['reset'])
  })
  it('/plan toggles the mode, /connect passes the query', async () => {
    const c = ctx('plan')
    await findCommand('plan')!.run(c, '')
    await findCommand('connect')!.run(c, ' open meteo ')
    expect(c.calls).toEqual(['mode:build', 'connections:open meteo'])
  })
})

describe('filterCommands', () => {
  it('prefix matches first, then substring, capped', () => {
    expect(filterCommands('co').map((c) => c.name)).toEqual(['compact', 'connect', 'cost', 'code'])
    expect(filterCommands('ta').map((c) => c.name)).toEqual(['attach', 'stats', 'data'])
    expect(filterCommands('')).toHaveLength(10)
  })
})
