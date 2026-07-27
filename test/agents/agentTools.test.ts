// The agent tool surface: which defs the grants expose per run mode, and the
// executor's layering (memory/signals handled here, everything else grant-checked
// and delegated). The properties that matter:
//
//   * STRUCTURAL safety — a tool that isn't granted isn't visible, deployed runs
//     never see browser-only tools, and unattended order tools require the
//     explicit opt-in + a broker connection.
//   * The executor re-checks grants before delegating (belt-and-braces).
//   * emit_signal caps its payload; memory tools go through the injected deps.

import { describe, it, expect, vi } from 'vitest'
import {
  AGENT_SIGNAL_MAX_PAYLOAD_CHARS,
  agentClientTools,
  agentServerTools,
  agentToolKind,
  agentToolTitle,
  makeAgentExecutor,
  type AgentToolDeps
} from '~/agents/agentTools'
import { noGrants, normalizeToolGrants, type AgentToolsConfig } from '~/agents/deployContract'

function cfgWith(grants: Partial<Record<string, boolean>>, patch: Partial<AgentToolsConfig> = {}): AgentToolsConfig {
  const base = normalizeToolGrants(undefined)
  return {
    ...base,
    ...patch,
    grants: { ...noGrants(), ...grants } as AgentToolsConfig['grants']
  }
}

function names(cfg: AgentToolsConfig, interactive: boolean, memory = false): string[] {
  return agentClientTools(cfg, { interactive, memory }).map((t) => t.name)
}

function makeDeps(patch: Partial<AgentToolDeps> = {}): AgentToolDeps {
  return {
    delegate: vi.fn(async (name: string) => ({ content: `ran ${name}` })),
    readMemory: vi.fn(async () => 'notes'),
    writeMemory: vi.fn(async (_m: 'append' | 'replace', text: string) => text),
    emitSignal: vi.fn(async () => {}),
    ...patch
  }
}

describe('agentServerTools', () => {
  it('offers web_search only under the web grant', () => {
    expect(agentServerTools(cfgWith({ web: true })).map((t) => t.name)).toEqual(['web_search'])
    expect(agentServerTools(cfgWith({}))).toEqual([])
  })
})

describe('agentClientTools composition', () => {
  it('exposes nothing (but memory) with all grants off', () => {
    expect(names(cfgWith({}), true)).toEqual([])
    expect(names(cfgWith({}), true, true)).toEqual(['memory_read', 'memory_write'])
  })

  it('interactive: connector grants map to their tools + list_connections', () => {
    const got = names(cfgWith({ market: true, db: true }), true)
    expect(got).toContain('market_history')
    expect(got).toContain('query_database')
    expect(got).toContain('list_connections')
    expect(got).not.toContain('social_feed')
    expect(got).not.toContain('place_order')
  })

  it('deployed: browser-only families are structurally absent', () => {
    const cfg = cfgWith({ market: true, social: true, vector: true, widgets: true })
    const got = names(cfg, false)
    expect(got).toEqual(['market_history'])
  })

  it('deployed db/account tools require their cloud connection id', () => {
    expect(names(cfgWith({ db: true, account: true }), false)).toEqual([])
    const wired = cfgWith({ db: true, account: true }, { dbConnectionId: 'db1', brokerConnectionId: 'br1' })
    const got = names(wired, false)
    expect(got).toContain('query_database')
    expect(got).toContain('account_snapshot')
  })

  it('interactive trading is offered on the grant alone (confirm dialog gates it)', () => {
    const got = names(cfgWith({ trading: true }), true)
    expect(got).toContain('place_order')
    expect(got).toContain('close_position')
  })

  it('deployed order tools require unattended opt-in AND a broker connection', () => {
    expect(names(cfgWith({ trading: true }), false)).toEqual([])
    expect(names(cfgWith({ trading: true }, { unattendedTrading: true }), false)).toEqual([])
    const armed = cfgWith({ trading: true }, { unattendedTrading: true, brokerConnectionId: 'br1' })
    expect(names(armed, false)).toEqual(['place_order', 'close_position'])
  })

  it('signals grant appends emit_signal in both modes', () => {
    expect(names(cfgWith({ signals: true }), true)).toContain('emit_signal')
    expect(names(cfgWith({ signals: true }), false)).toContain('emit_signal')
  })
})

describe('makeAgentExecutor', () => {
  it('serves memory_read/memory_write through the injected deps', async () => {
    const deps = makeDeps()
    const exec = makeAgentExecutor(cfgWith({}), deps)
    const read = await exec('memory_read', {}, 't1')
    expect(read.content).toContain('notes')
    const write = await exec('memory_write', { mode: 'replace', text: 'new note' }, 't2')
    expect(deps.writeMemory).toHaveBeenCalledWith('replace', 'new note')
    expect(write.isError).toBeUndefined()
  })

  it('memory_write defaults to append and rejects empty text', async () => {
    const deps = makeDeps()
    const exec = makeAgentExecutor(cfgWith({}), deps)
    await exec('memory_write', { text: 'note' }, 't')
    expect(deps.writeMemory).toHaveBeenCalledWith('append', 'note')
    const bad = await exec('memory_write', { text: '   ' }, 't')
    expect(bad.isError).toBe(true)
  })

  it('emit_signal routes delivery and replaces an oversized payload', async () => {
    const deps = makeDeps()
    const exec = makeAgentExecutor(cfgWith({ signals: true }), deps)
    await exec('emit_signal', { topic: 'alert', delivery: 'bus', payload: { a: 1 } }, 't')
    expect(deps.emitSignal).toHaveBeenCalledWith('alert', { a: 1 }, 'bus')

    const huge = { blob: 'x'.repeat(AGENT_SIGNAL_MAX_PAYLOAD_CHARS + 100) }
    await exec('emit_signal', { topic: 'big', payload: huge }, 't')
    const [, payload, delivery] = (deps.emitSignal as ReturnType<typeof vi.fn>).mock.calls[1]!
    expect(delivery).toBe('notify')
    expect(JSON.stringify(payload).length).toBeLessThan(AGENT_SIGNAL_MAX_PAYLOAD_CHARS)
  })

  it('re-checks the grant before delegating (a def-composition bug is not a leak)', async () => {
    const deps = makeDeps()
    const exec = makeAgentExecutor(cfgWith({ market: true }), deps)
    const denied = await exec('place_order', { symbol: 'EUR_USD', side: 'buy', units: 1 }, 't')
    expect(denied.isError).toBe(true)
    expect(deps.delegate).not.toHaveBeenCalled()
    const ok = await exec('market_history', { symbol: 'BTCUSDT' }, 't')
    expect(ok.content).toBe('ran market_history')
  })

  it('errors politely when there is no delegate (deployed run, browser tool)', async () => {
    const exec = makeAgentExecutor(cfgWith({ widgets: true }), makeDeps({ delegate: null }))
    const res = await exec('list_widgets', {}, 't')
    expect(res.isError).toBe(true)
  })

  it('folds a throwing dep into an isError result (the loop never sees a throw)', async () => {
    const exec = makeAgentExecutor(
      cfgWith({ signals: true }),
      makeDeps({ emitSignal: vi.fn(async () => { throw new Error('realtime down') }) })
    )
    const res = await exec('emit_signal', { topic: 'x' }, 't')
    expect(res.isError).toBe(true)
    expect(res.content).toContain('realtime down')
  })
})

describe('timeline labels', () => {
  it('labels agent tools and falls through to the copilot map', () => {
    expect(agentToolTitle('memory_write')).toBe('memory.write')
    expect(agentToolTitle('emit_signal')).toBe('signal.emit')
    expect(agentToolTitle('market_history')).toBe('market.history')
    expect(agentToolKind('memory_read')).toBe('memory')
    expect(agentToolKind('emit_signal')).toBe('signal')
    expect(agentToolKind('query_database')).toBe('db')
  })
})
