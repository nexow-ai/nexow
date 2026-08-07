// The one-way door from the projection into the canvas.
//
// `useDashboards` registers a callback here; `collabLayoutSync` and the session
// bootstrap call it. A tiny module of its own rather than a direct import in
// either direction, for the same reason `registerWorkspacesAdopter` exists: the
// canvas store and the sync engine must not import each other, or every test that
// touches one drags in the whole of the other.

import type { CollabScreenNode } from '~/sync/collabLayoutSync'

type Adopter = (sessionId: string, node: CollabScreenNode) => void

let _adopt: Adopter | null = null

/** Called once, by useDashboards' persistence block. */
export function registerCollabAdopter(fn: Adopter): void {
  _adopt = fn
}

/** Hand a session's authoritative screen node to the canvas. A no-op before the
 *  canvas store has bound — which is a real state during boot, and not an error:
 *  the layout row is re-read when the screen is actually mounted. */
export function adoptCollabScreen(sessionId: string, node: CollabScreenNode): void {
  try {
    _adopt?.(sessionId, node)
  } catch (err) {
    console.error('[nexow] collab adopt', err)
  }
}

/** Test/teardown hook. */
export function __resetCollabAdopt(): void {
  _adopt = null
}
