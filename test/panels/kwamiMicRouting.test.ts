// @vitest-environment node
//
// kwami ≤2.2.0 wires its analyser to the speakers and then plugs the mic into that same
// analyser, so voice mode played your own voice back. These pin the panel's guard: it cuts
// exactly that edge, and stays quiet on a kwami where the edge is already gone.
import { describe, it, expect } from 'vitest'
import { keepAnalyserOffSpeakers } from '~/kwami/micRouting'

/** An analyser with real-Web-Audio disconnect semantics: unknown edges throw. */
function analyser(connectedToSpeakers: boolean) {
  const destination = { kind: 'speakers' }
  const outputs = new Set<unknown>(connectedToSpeakers ? [destination] : [])
  return {
    outputs,
    destination,
    context: { destination },
    disconnect(node: unknown) {
      if (!outputs.has(node)) throw new DOMException('not connected', 'InvalidAccessError')
      outputs.delete(node)
    }
  }
}

describe('keepAnalyserOffSpeakers', () => {
  it('cuts the analyser → speakers edge kwami 2.1.1 builds', () => {
    const a = analyser(true)
    expect(keepAnalyserOffSpeakers(a)).toBe(true)
    expect(a.outputs.has(a.destination)).toBe(false)
  })

  it('is a no-op where the edge is already gone (fixed kwami, or a second call)', () => {
    const fixed = analyser(false)
    expect(keepAnalyserOffSpeakers(fixed)).toBe(false)
    const cut = analyser(true)
    keepAnalyserOffSpeakers(cut)
    expect(keepAnalyserOffSpeakers(cut)).toBe(false)
  })

  it('tolerates a missing analyser', () => {
    expect(keepAnalyserOffSpeakers(null)).toBe(false)
    expect(keepAnalyserOffSpeakers(undefined)).toBe(false)
  })
})
