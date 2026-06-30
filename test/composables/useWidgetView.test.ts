import { describe, it, expect } from 'vitest'
import { useWidgetView } from '~/composables/widgets/useWidgetView'

describe('useWidgetView', () => {
  it('defaults to ui, sets, toggles, and clears per widget', () => {
    const v = useWidgetView()
    expect(v.get('a')).toBe('ui')

    v.set('a', 'prompt')
    expect(v.get('a')).toBe('prompt')

    v.toggle('a')
    expect(v.get('a')).toBe('ui')
    v.toggle('a')
    expect(v.get('a')).toBe('prompt')

    // Independent per id.
    expect(v.get('b')).toBe('ui')

    v.clear('a')
    expect(v.get('a')).toBe('ui')
  })

  it('shares state across composable instances (so a group can fan out)', () => {
    const a = useWidgetView()
    const b = useWidgetView()
    a.set('w1', 'prompt')
    expect(b.get('w1')).toBe('prompt')
  })
})
