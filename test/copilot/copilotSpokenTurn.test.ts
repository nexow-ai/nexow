// @vitest-environment node
//
// A turn the user SPOKE to Kwami: the Copilot answers for the ear. The addendum must
// ride as its own, uncached system block AFTER the cached prompt (so the cache prefix
// is byte-identical for typed and spoken turns), and the run body must carry it.
import { describe, expect, it } from 'vitest'
import { cachedSystem } from '~/codegen/config'
import { buildCopilotSpokenAddendum, COPILOT_SPOKEN_PERSONA_MAX, withSpokenTurn } from '~/copilot/copilotContract'
import { validateCopilotRunBody } from '~/copilot/copilotRun'

describe('withSpokenTurn', () => {
  const base = cachedSystem('STABLE PROMPT')

  it('leaves a typed turn exactly as it was', () => {
    expect(withSpokenTurn(base, undefined)).toEqual(base)
  })

  it('appends the spoken addendum as a second, uncached block', () => {
    const blocks = withSpokenTurn(base, { persona: 'Persona: speak as Kwami.' })
    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toEqual(base[0])
    expect(blocks[1]).toEqual({ type: 'text', text: expect.stringContaining('SPOKEN TURN') })
    expect(blocks[1]).not.toHaveProperty('cache_control')
    expect((blocks[1] as { text: string }).text).toContain('Persona: speak as Kwami.')
  })

  it('caps the persona', () => {
    const text = buildCopilotSpokenAddendum('x'.repeat(5000))
    expect(text.length).toBeLessThan(COPILOT_SPOKEN_PERSONA_MAX + 1400)
  })
})

describe('validateCopilotRunBody · spoken', () => {
  const body = {
    conversationId: 'c1',
    turnId: 't1',
    history: [{ role: 'user', content: 'hi' }],
    userMessage: { id: 'u1', role: 'user', via: 'voice' },
    model: 'claude-sonnet-5-5',
    reasoningLevel: 'fast'
  }

  it('carries the spoken persona, clamped', () => {
    const r = validateCopilotRunBody({ ...body, spoken: { persona: 'p'.repeat(9000) } })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.payload.spoken?.persona.length).toBe(COPILOT_SPOKEN_PERSONA_MAX)
  })

  it('a typed turn has no spoken field', () => {
    const r = validateCopilotRunBody(body)
    expect(r.ok && r.payload.spoken).toBeFalsy()
  })
})
