// The AbortControllers for in-flight Test-tab agent runs, split out of useAgentRun.
//
// Split so a caller can STOP a run without importing the agent runtime. useAgentRun
// pulls in the tool executors, both AI clients, credits and the memory store; App
// Lock needs none of that and sits on the first-paint path, so importing the
// composable just to reach a Map would drag the whole agent stack into the boot
// bundle. Same reason copilotSessions.ts is a module of its own.
//
// Module scope rather than useState: an AbortController is neither serializable nor
// something to wrap in a reactive proxy (native object, internal slots), and a run
// outlives the component that started it. Reactivity the UI needs rides on the
// per-agent status in useAgentRun.

const controllers = new Map<string, AbortController>()

/** Register the controller driving an agent's current turn (replaces any prior). */
export function setAgentRunController(id: string, controller: AbortController): void {
  controllers.set(id, controller)
}

/** Forget an agent's controller once its turn has settled. */
export function clearAgentRunController(id: string): void {
  controllers.delete(id)
}

/** Cancel the in-flight turn for one agent. */
export function abortAgentRun(id: string): void {
  controllers.get(id)?.abort()
}

/**
 * Cancel every in-flight turn — App Lock's hook.
 *
 * This is the Stop button applied to every agent at once, not a discard: each run's
 * own catch tests `signal.aborted`, keeps whatever text already streamed, records
 * the tokens it spent and drops the agent back to 'idle'. Nothing is resumed on
 * unlock, deliberately — a half-finished turn the user can read and re-send beats
 * one that silently continues acting through their tool grants while they're away.
 */
export function abortAllAgentRuns(): void {
  for (const c of controllers.values()) c.abort()
}
