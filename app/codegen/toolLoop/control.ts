// What bounds a widget loop's lane: the shared round budget, the tool policies (plan mode,
// a subagent's whitelist) and the slice hand-over.

import { SUBAGENT_TOOLS, ownedPath, type SubagentRole } from '../agentBrief'
import type { LoopCheckpoint, RoundBudget, ToolPolicy } from './types'

export function createRoundBudget(total: number): RoundBudget {
  let remaining = Math.max(0, Math.floor(total))
  return {
    take(reserve = 0) {
      if (remaining - reserve <= 0) return false
      remaining--
      return true
    },
    get remaining() {
      return remaining
    }
  }
}

/** Thrown by runWidgetToolLoop when `slice.shouldYield` asks it to stop: not a failure —
 *  the turn continues in the next slice from `checkpoint`. */
export class LoopYield extends Error {
  constructor(public readonly checkpoint: LoopCheckpoint) {
    super('widget build slice yielded')
    this.name = 'LoopYield'
  }
}

const WRITE_TOOL_NAMES = new Set(['write_file', 'edit_file', 'delete_file', 'move_file', 'write_widget', 'write_api_spec'])

/** Plan mode: nothing that changes the widget. */
export function planModePolicy(name: string, _input?: Record<string, unknown>): string | null {
  return WRITE_TOOL_NAMES.has(name)
    ? 'Plan mode: this turn plans and does not change files. Put this change in set_todos and the approach; the user will answer "Build it" to run it.'
    : null
}

/** A subagent lane: its role's whitelist, never delegation or todos — and for a build
 *  agent, writes only inside the files it owns. */
export function rolePolicy(role: SubagentRole, owned: readonly string[] = []): ToolPolicy {
  const allowed = SUBAGENT_TOOLS[role]
  return (name, input) => {
    if (name === 'run_agent' || name === 'run_agents') return 'Agents cannot delegate. Finish your own task and report.'
    if (!allowed.includes(name)) {
      return `Tool '${name}' is not available to the ${role} agent. Use only: ${allowed.join(', ')}. If you already have what you need, reply with your report now.`
    }
    if (role === 'build' && (name === 'write_file' || name === 'edit_file')) {
      const path = typeof input.path === 'string' ? input.path : ''
      if (!ownedPath(owned, path)) {
        return `You do not own ${path || 'that file'} — another agent or the builder does. You may write only: ${owned.join(', ')}. Note what you need from ${path || 'it'} in your report instead.`
      }
    }
    return null
  }
}
