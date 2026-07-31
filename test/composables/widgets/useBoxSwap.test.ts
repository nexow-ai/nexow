// Protects the shared "drop here" contract behind the arrange gesture. The box being
// dragged writes source/target here from its own useWidgetDrag instance, while EVERY
// other box on the canvas reads the same state to paint the highlight — so the two
// invariants that matter are (a) the state really is one shared store, not a per-call
// copy, and (b) a null source can never leave a stale target highlighted on the canvas
// after the gesture ends.
import { describe, it, expect, beforeEach } from 'vitest'
import { useBoxSwap } from '~/composables/widgets/useBoxSwap'

describe('useBoxSwap', () => {
  beforeEach(() => {
    useBoxSwap().clearSwap()
  })

  it('starts empty', () => {
    const { sourceId, targetId } = useBoxSwap()
    expect(sourceId.value).toBeNull()
    expect(targetId.value).toBeNull()
  })

  it('setSwap records the dragged box and the box under the pointer', () => {
    const { sourceId, targetId, setSwap } = useBoxSwap()
    setSwap('w-a', 'w-b')
    expect(sourceId.value).toBe('w-a')
    expect(targetId.value).toBe('w-b')
  })

  it('keeps the source while the pointer is over open canvas (no target)', () => {
    const { sourceId, targetId, setSwap } = useBoxSwap()
    setSwap('w-a', 'w-b')
    setSwap('w-a', null)
    expect(sourceId.value).toBe('w-a')
    expect(targetId.value).toBeNull()
  })

  it('a null source drops the target too — no orphan highlight survives the drop', () => {
    // The dragging box ends its gesture with setSwap(null, …). If the target
    // survived that, the box it was last hovering would stay lit for the rest of
    // the session, since nothing else ever clears it.
    const { sourceId, targetId, setSwap } = useBoxSwap()
    setSwap('w-a', 'w-b')
    setSwap(null, 'w-b')
    expect(sourceId.value).toBeNull()
    expect(targetId.value).toBeNull()
  })

  it('clearSwap resets both ends', () => {
    const { sourceId, targetId, setSwap, clearSwap } = useBoxSwap()
    setSwap('w-a', 'w-b')
    clearSwap()
    expect(sourceId.value).toBeNull()
    expect(targetId.value).toBeNull()
  })

  it('is one shared store: what the dragging box writes, every other box reads', () => {
    // The whole point of the composable — the writer and the readers are different
    // component instances, so a per-call ref would silently paint no highlight.
    const dragger = useBoxSwap()
    const observer = useBoxSwap()
    dragger.setSwap('w-a', 'w-b')
    expect(observer.sourceId.value).toBe('w-a')
    expect(observer.targetId.value).toBe('w-b')

    observer.clearSwap()
    expect(dragger.sourceId.value).toBeNull()
    expect(dragger.targetId.value).toBeNull()
  })
})
