import { describe, it, expect } from 'vitest'
import {
  COPILOT_THREAD_MIN,
  copilotPromptCeiling,
  fitCopilotPromptHeight
} from '~/copilot/copilotComposer'

const base = {
  tabs: 36,
  chrome: 80,
  wanted: 96,
  min: 56,
  max: 280
}

describe('fitCopilotPromptHeight', () => {
  it('leaves a normal panel at the wanted height', () => {
    expect(fitCopilotPromptHeight({ ...base, room: 800 })).toBe(96)
  })

  it('treats an unmeasured room as unknown, not tiny', () => {
    expect(fitCopilotPromptHeight({ ...base, room: 0 })).toBe(96)
    expect(copilotPromptCeiling({ ...base, room: 0 })).toBe(280)
  })

  it('shrinks the field so the send row still fits on a short panel', () => {
    // leftover 200-36-80 = 84; minus a thread sliver (48) → 36, below min
    expect(fitCopilotPromptHeight({ ...base, room: 200 })).toBe(36)
  })

  it('collapses the field entirely when chrome alone fills the column', () => {
    expect(fitCopilotPromptHeight({ ...base, room: 116 })).toBe(0)
  })

  it('gives leftover to the prompt when a thread sliver would hide it', () => {
    // leftover 20, less than THREAD_MIN — keep the 20px of field, not 0
    expect(fitCopilotPromptHeight({
      ...base,
      room: 136,
      wanted: 96,
      threadMin: COPILOT_THREAD_MIN
    })).toBe(20)
  })

  it('never paints taller than max, even in a huge panel', () => {
    expect(fitCopilotPromptHeight({ ...base, room: 4000, wanted: 999 })).toBe(280)
  })
})
