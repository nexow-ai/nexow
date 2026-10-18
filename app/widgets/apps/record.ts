// Per-COPY app state kept on the widget head (WidgetRecord.app).
//
// The manifest travels in the version tree and is the same on every copy of a widget;
// what differs per canvas copy is WHICH deployment it talks to and what that deployment was
// last seen doing. That is this record. It is head-only (like `api` and `icon`), written
// through the three-backend dispatch in ~/widgets/db, never archived into a library entry
// and never copied by createWidgetRecord: an installed copy starts on the canonical target
// with no status, because the deployment is a fact about an ACCOUNT, not about the code.

/** Which backend a copy talks to: the author's canonical deployment, or this account's own. */
export type WidgetAppTarget = 'canonical' | 'own'

export type WidgetAppStatusState = 'none' | 'deploying' | 'live' | 'error' | 'paused'

export interface WidgetAppStatus {
  state: WidgetAppStatusState
  /** The version the deployment was built from (what the Backend tab compares against the
   *  active version to say "v3 deployed, v4 active"). */
  versionId?: string
  error?: string
  /** When this snapshot was taken. Advisory — the Backend tab refreshes it. */
  at: number
}

export interface WidgetAppState {
  target: WidgetAppTarget
  /** The account's own deployment of this lineage, when target === 'own'. */
  deploymentId?: string
  status?: WidgetAppStatus
}

/** Normalise an untrusted/partial value into a state the head may carry, or null to
 *  clear it. Total: a malformed value (an older client, a hand-edited backup) reads as
 *  "no app state" rather than throwing inside a db write. */
export function normalizeWidgetAppState(value: unknown): WidgetAppState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  const target: WidgetAppTarget = v.target === 'own' ? 'own' : 'canonical'
  const out: WidgetAppState = { target }
  if (target === 'own' && typeof v.deploymentId === 'string' && v.deploymentId) out.deploymentId = v.deploymentId
  const s = v.status
  if (s && typeof s === 'object' && !Array.isArray(s)) {
    const st = s as Record<string, unknown>
    const state = st.state
    if (state === 'none' || state === 'deploying' || state === 'live' || state === 'error' || state === 'paused') {
      out.status = {
        state,
        at: typeof st.at === 'number' && Number.isFinite(st.at) ? st.at : Date.now(),
        ...(typeof st.versionId === 'string' && st.versionId ? { versionId: st.versionId } : {}),
        ...(typeof st.error === 'string' && st.error ? { error: st.error.slice(0, 500) } : {})
      }
    }
  }
  return out
}
