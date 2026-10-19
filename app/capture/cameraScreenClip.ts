// A screen or window take started from the camera widget.
//
// The widget unmounts when its screen leaves the live set. The recorder does
// not: it is a page-level singleton. If the "file this into the gallery" note
// lived on the component, switching screens would drop it, and the clip would
// never show up when the user came back.
import { effectScope, watch } from 'vue'
import type { CameraFilterId } from '~/capture/cameraFilters'
import type { CameraRollSource } from '~/capture/cameraRoll'
import { screenRecorderPhase } from '~/composables/ui-chrome/useScreenRecorder'

export interface PendingScreenClip {
  source: Extract<CameraRollSource, 'canvas' | 'window'>
  filterId: CameraFilterId
}

let pending: PendingScreenClip | null = null
let fileClip: ((clip: PendingScreenClip) => Promise<void>) | null = null
let armed = false

export function bindScreenClipFiler(filer: (clip: PendingScreenClip) => Promise<void>): void {
  fileClip = filer
}

export function rememberScreenClip(clip: PendingScreenClip): void {
  pending = clip
  if (armed) return
  armed = true
  // Detached: the camera widget that started the take must not take this
  // watch with it when its screen unmounts.
  effectScope(true).run(() => {
    watch(screenRecorderPhase(), (phase) => {
      if (!pending) return
      if (phase === 'reviewing') {
        const clip = pending
        pending = null
        void fileClip?.(clip)
      } else if (phase === 'idle') {
        pending = null
      }
    })
  })
}

export function hasPendingScreenClip(): boolean {
  return pending !== null
}

/** A start() that bailed never leaves `idle`. Don't file the next recording. */
export function cancelScreenClipIfStillIdle(source: PendingScreenClip['source'], phase: string): void {
  if (pending?.source === source && phase === 'idle') pending = null
}

/** Test hook. */
export function __resetScreenClipForTests(): void {
  pending = null
  fileClip = null
}
