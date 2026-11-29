// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { BACKEND_CONTRACT_PROMPT } from '~/codegen/backendPrompt'
import { PROCESSORS } from '~/widgets/apps/processors'
import { validateManifest } from '~/widgets/apps/manifest'

describe('BACKEND_CONTRACT_PROMPT', () => {
  it('names every backend ctx member the prelude provides', () => {
    for (const m of ['ctx.db.insert', 'ctx.state.get', 'ctx.secrets.get', 'ctx.connections.history', 'ctx.http(', 'ctx.ai.chat', 'ctx.ai.agent', 'ctx.notify', 'ctx.emit', 'ctx.realtime.publish', 'ctx.members.list', 'ctx.wallet.createIntent', 'ctx.wallet.verify', 'ctx.auth', 'ctx.app', 'ctx.log', 'ctx.deadline']) {
      expect(BACKEND_CONTRACT_PROMPT, m).toContain(m)
    }
  })

  it('lists every processor kind of the built-in library', () => {
    for (const kind of Object.keys(PROCESSORS)) expect(BACKEND_CONTRACT_PROMPT).toContain(kind)
    expect(BACKEND_CONTRACT_PROMPT).toContain("'@nexow/processors'")
  })

  it('shows a manifest example that validates as written', () => {
    const start = BACKEND_CONTRACT_PROMPT.indexOf('{\n      "version": 1')
    const end = BACKEND_CONTRACT_PROMPT.indexOf('\n    }\n', start) + 6
    // replaceAll: the example now names its broker twice — in permissions.connections
    // and as the trader agent's connections.broker — and both must be the same id.
    const text = BACKEND_CONTRACT_PROMPT.slice(start, end)
      .replaceAll('"<connectionId>"', '"conn-1"')
      .replace('"<solana address>"', '"7EqQdEULxWcraVx3mXKFjc84LhCkMGZCkRuDpvcMwJeK"')
    const r = validateManifest(JSON.parse(text))
    expect(r.ok, JSON.stringify(r.issues)).toBe(true)
  })

  it('is stable text with no per-turn content', () => {
    expect(BACKEND_CONTRACT_PROMPT).not.toMatch(/\$\{(?!MANIFEST|BACKEND)/)
  })
})
