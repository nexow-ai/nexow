// The state of one runWidgetToolLoop call, shared by the parts of the loop that live in
// their own modules (round, dispatch, subagents, verifier). The loop was one closure over
// these bindings; each field keeps its binding's name, so `loop.x` reads as `x` did. What
// each one means is documented where runWidgetToolLoop initializes it.

import type { TeamMode } from '../teamMode'
import type { TeamState } from '../turnPlanner'
import type { widgetRequestBase } from './request'
import type {
  LoopCheckpoint,
  LoopInternals,
  MessageParam,
  RoundBudget,
  ServerToolSpec,
  ToolDef,
  ToolPolicy,
  ToolResultBlock,
  WidgetToolLoopOptions
} from './types'

export interface LoopRun {
  opts: WidgetToolLoopOptions
  designRecorded: boolean
  /** A tool call cut off by the output cap was already handed back once this turn. */
  truncationRecovered?: boolean
  isChat: boolean
  depth: number
  teamMode: TeamMode | undefined
  agentWidth: number
  agentLifetime: number
  researchCap: number
  historyLen: number
  messages: MessageParam[]
  lastTurnText: string
  budget: RoundBudget
  buildBudget: RoundBudget
  reserve: number
  policy: ToolPolicy | null
  timeLeft: () => number
  roundNo: number
  spawned: number
  spawnedBuild: number
  runningBuild: number
  teamState: TeamState | null
  teamWidth: number
  lastTodos: string | null
  ownership: Map<string, string>
  base: ReturnType<typeof widgetRequestBase>
  tools: (ToolDef | ServerToolSpec)[]
  searchesEmitted: Set<string>
  thoughtBefore: boolean
  probed: string[]
  touched: Set<string>
  noteTouched: (name: string, input: Record<string, unknown>) => void
  writtenCode: string | null
  verifiedKey: string | null
  verifyRun: Promise<string[]> | null
  verifierVerdicts: Map<string, string | null>
  verifierProbeNo: number
  roundAgents: Map<string, Promise<ToolResultBlock>>
  /** runWidgetToolLoop itself: a subagent is a nested loop. Carried here so the lane
   *  modules need not import the facade (which imports them). */
  runNested: (opts: WidgetToolLoopOptions, internals?: LoopInternals) => Promise<string>
}

/** The resumable state at a round boundary (see LoopCheckpoint). */
export const checkpoint = (loop: LoopRun, rounds: number): LoopCheckpoint => ({
  v: 1,
  tail: loop.messages.slice(loop.historyLen),
  rounds,
  roundNo: loop.roundNo,
  budget: loop.budget.remaining,
  buildBudget: loop.buildBudget.remaining,
  spawned: loop.spawned,
  spawnedBuild: loop.spawnedBuild,
  lastTodos: loop.lastTodos,
  lastTurnText: loop.lastTurnText,
  probed: [...loop.probed],
  thoughtBefore: loop.thoughtBefore,
  ...(loop.teamState ? { team: loop.teamState } : {}),
  ...(loop.touched.size ? { touched: [...loop.touched] } : {})
})
