import { describe, expect, it, beforeEach } from 'vitest'
import { useWidgetVersionPick } from '~/composables/widgets/useWidgetVersionPick'

// The READING head: which version of a widget the builder is showing, as opposed to
// which one the widget is running. Splitting the two is what lets the Chat rail, the
// Wires tab and the Code tab agree on a version without any of them swapping the code
// under a widget that is on screen.
describe('useWidgetVersionPick', () => {
  beforeEach(() => {
    const pick = useWidgetVersionPick()
    pick.clear('w1')
    pick.clear('w2')
  })

  it('starts out following the running version', () => {
    expect(useWidgetVersionPick().pickedId('w1')).toBeNull()
    expect(useWidgetVersionPick().get('w1')).toBeNull()
  })

  it('is shared: a second caller sees the first one\'s pick', () => {
    useWidgetVersionPick().pick('w1', 'v4')
    // A second instance is the whole point — the rail and the Code tab are different
    // components, and each used to resolve "the current version" on its own.
    expect(useWidgetVersionPick().pickedId('w1')).toBe('v4')
  })

  it('keeps each widget\'s head separate', () => {
    const pick = useWidgetVersionPick()
    pick.pick('w1', 'v4')
    expect(pick.pickedId('w2')).toBeNull()
  })

  it('follows the running version again when cleared', () => {
    const pick = useWidgetVersionPick()
    pick.pick('w1', 'v4')
    pick.clear('w1')
    expect(pick.pickedId('w1')).toBeNull()
  })

  it('treats a null pick as "follow what is running"', () => {
    const pick = useWidgetVersionPick()
    pick.pick('w1', 'v4')
    pick.pick('w1', null)
    expect(pick.pickedId('w1')).toBeNull()
  })

  // The run prompt fires once per pick. Without the flag it would re-ask on every
  // single return to the Widget tab — including right after the user chose "Run v4",
  // which is the app arguing with a decision it just took.
  it('remembers that the run prompt was answered for this pick', () => {
    const pick = useWidgetVersionPick()
    pick.pick('w1', 'v4')
    expect(pick.get('w1')?.answered).toBeFalsy()
    pick.markAnswered('w1')
    expect(pick.get('w1')?.answered).toBe(true)
  })

  it('keeps the answer when the same version is re-picked', () => {
    const pick = useWidgetVersionPick()
    pick.pick('w1', 'v4')
    pick.markAnswered('w1')
    pick.pick('w1', 'v4')
    expect(pick.get('w1')?.answered).toBe(true)
  })

  // A DIFFERENT version is a different question, so it gets asked again.
  it('re-opens the question when the head moves to another version', () => {
    const pick = useWidgetVersionPick()
    pick.pick('w1', 'v4')
    pick.markAnswered('w1')
    pick.pick('w1', 'v6')
    expect(pick.get('w1')?.answered).toBeFalsy()
  })

  it('has nothing to answer when no version is picked', () => {
    const pick = useWidgetVersionPick()
    pick.markAnswered('w1')
    expect(pick.get('w1')).toBeNull()
  })
})
