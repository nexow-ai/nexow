/** Floor of thread kept above the composer when the panel still has room. */
export const COPILOT_THREAD_MIN = 48

export type CopilotPromptFit = {
  /** Chat column height. 0 means unmeasured (SSR, tests, a dormant panel). */
  room: number
  tabs: number
  /** Composer chrome that is NOT the prompt field (send row, controls, padding). */
  chrome: number
  wanted: number
  min: number
  max: number
  threadMin?: number
}

/**
 * Tallest the prompt field may be while the send row + controls still sit
 * inside the panel. Unmeasured room (0) is "unknown", not "tiny" — a dormant
 * panel measures 0×0 and must not collapse the composer.
 */
export function copilotPromptCeiling(input: Omit<CopilotPromptFit, 'wanted'>): number {
  const { room, tabs, chrome, min, max } = input
  const threadMin = input.threadMin ?? COPILOT_THREAD_MIN
  if (room <= 0) return max
  const leftover = Math.max(0, room - Math.max(0, tabs) - Math.max(0, chrome))
  if (leftover > threadMin) return Math.min(max, leftover - threadMin)
  // Too short for a thread sliver: keep the send row, let the transcript collapse.
  return leftover
}

/** Prompt-field height that actually gets painted. */
export function fitCopilotPromptHeight(input: CopilotPromptFit): number {
  const cap = copilotPromptCeiling(input)
  if (cap <= 0) return 0
  if (cap < input.min) return cap
  return Math.min(cap, Math.max(input.min, input.wanted))
}
