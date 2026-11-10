// The crew vocabulary shared by every surface that runs a director with sub-agent lanes
// (the Copilot's run_agents, the widget builder's teams). DOM-free and SDK-free, like
// app/codegen/usage.ts, so the browser, the server run engine and the tests all speak
// the same shape. Surface-specific payloads (a Copilot lane's own timeline, a build
// lane's owned files) extend CrewLane where they are used.

import type { TokenUsage } from '~/codegen/usage'

/** Most lanes one crew runs at once — the "up to 8 parallel sessions" contract. */
export const MAX_CREW = 8

/**
 * waiting  — accepted, not started yet (staggered behind lane 0's first byte)
 * working  — its loop is running
 * done     — finished and reported
 * failed   — ended on an error (credits, model, tool) — the rest of the crew is unaffected
 * stopped  — the user stopped it, or its run was cancelled
 */
export type CrewLaneStatus = 'waiting' | 'working' | 'done' | 'failed' | 'stopped'

export interface CrewWidgetRef {
  id: string
  title?: string
}

/** One sub-agent session, as every board renders it. */
export interface CrewLane {
  /** Unique across the run: `<director tool_use id>~<index>`. */
  id: string
  index: number
  title: string
  /** The brief the director wrote for this lane. */
  task: string
  status: CrewLaneStatus
  /** The model the lane runs on (the crew model, not necessarily the director's). */
  model?: string
  startedAt?: number
  firstByteAt?: number
  endedAt?: number
  /** Model calls the lane made. */
  rounds: number
  /** Client tool calls the lane made (searches are counted too). */
  toolCount: number
  usage?: TokenUsage
  /** Platform credits the lane spent (absent on the user's own key). */
  credits?: number
  /** The lane's current step, one line, for the board row. */
  live?: string
  /** Widgets the lane created or refined. */
  widgets?: CrewWidgetRef[]
  /** The lane's final report — what the director reads back. */
  report?: string
  /** Why it failed or stopped, when it did. */
  error?: string
}

/** A crew's header data. */
export interface CrewMeta {
  title?: string
  startedAt: number
  endedAt?: number
}

export function laneId(directorUseId: string, index: number): string {
  return `${directorUseId}~${index}`
}

export function isLaneSettled(status: CrewLaneStatus): boolean {
  return status === 'done' || status === 'failed' || status === 'stopped'
}
