import { describe, it, expect } from 'vitest'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'

// Regression: the prompt panel is rendered with v-if and unmounts the moment the
// user toggles to the running-widget view. If a modify prompt is mid-stream, the
// generation must NOT reset — so the live state is keyed by widget id in shared
// useState and a second (remounted) reader sees the SAME refs, not fresh ones.
describe('useWidgetGeneration', () => {
  it('shares generation state between callers for the same widget id', () => {
    const a = useWidgetGeneration('w-shared')
    a.generating.value = true
    a.streamedCode.value = 'half-written code'

    // A fresh call (e.g. a remounted panel instance) for the same id observes the
    // in-flight generation rather than an idle default.
    const b = useWidgetGeneration('w-shared')
    expect(b.generating.value).toBe(true)
    expect(b.streamedCode.value).toBe('half-written code')

    // ...and writes flow both ways: they are the one shared ref.
    b.streamedCode.value = 'more code'
    expect(a.streamedCode.value).toBe('more code')
  })

  it('isolates state across different widget ids', () => {
    const a = useWidgetGeneration('w-a')
    const b = useWidgetGeneration('w-b')
    a.generating.value = true
    expect(b.generating.value).toBe(false)
  })
})


describe('the live timeline fields', () => {
  it('start empty and are cleared with the rest on removal', async () => {
    const { useWidgetGeneration, clearWidgetGeneration } = await import('~/composables/codegen/useWidgetGeneration')
    const g = useWidgetGeneration('w-events')
    expect(g.startedAt.value).toBeNull()
    expect(g.events.value).toEqual([])
    expect(g.outputChars.value).toBe(0)
    g.startedAt.value = 1
    g.events.value = [{ id: 'x', type: 'text', text: 'hi', done: true }]
    g.outputChars.value = 9
    clearWidgetGeneration('w-events')
    expect(g.startedAt.value).toBeNull()
    expect(g.events.value).toEqual([])
    expect(g.outputChars.value).toBe(0)
  })
})
