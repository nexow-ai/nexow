// How the Copilot reaches the screen recorder.
//
// The recorder is one singleton per document (useScreenRecorder), but its composable needs
// a component's setup context, and the Copilot's app deps are built outside any component.
// So the always-mounted recorder HUD registers this small control surface here and removes
// it when it unmounts. A leaf module on purpose — plain state, no store imports.

export type RecorderPhase = 'idle' | 'starting' | 'recording' | 'paused' | 'finalizing' | 'reviewing'
export type RecorderScopeChoice = 'canvas' | 'tab' | 'screen'

export interface RecorderPrefs {
  scope?: RecorderScopeChoice
  mic?: boolean
  tabAudio?: boolean
  camera?: boolean
}

export interface RecorderTake {
  durationMs: number
  bytes: number
  name: string
}

export interface RecorderControl {
  supported: () => boolean
  state: () => RecorderPhase
  elapsedMs: () => number
  bytes: () => number
  /** The finished take waiting in the review panel, if any. */
  take: () => RecorderTake | null
  /** Apply pre-flight choices for the next take. Returns a function that puts the
   *  user's own saved choices back (the toolbar remembers them across sessions). */
  configure: (prefs: RecorderPrefs) => () => void
  /** Start a take. The browser's screen picker needs a fresh click: the caller must be
   *  running right after one (see the Copilot's click-only confirmation). */
  start: () => Promise<void>
  stop: () => Promise<void>
  pause: () => void
  resume: () => void
}

let control: RecorderControl | null = null

/** Register the recorder's control; returns the function that removes it (only if still its own). */
export function registerRecorderControl(c: RecorderControl): () => void {
  control = c
  return () => {
    if (control === c) control = null
  }
}

export function recorderControl(): RecorderControl | null {
  return control
}
