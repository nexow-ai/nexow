// How Nexow asks the browser for a screen, a camera and a mic — ONE definition shared by the
// screen recorder (~/composables/ui-chrome/useScreenRecorder) and room live sessions
// (~/composables/community/useRoomLive), so the hard-won picker rules can't drift apart:
//
//   - whole screens (monitors) only reach the picker when a whole screen is the request
//     (`monitorTypeSurfaces`) — capturing them is what OOM-killed Chrome on Ubuntu, and
//     when they ARE asked for, the capture side is bounded (MONITOR_CAPTURE_MAX);
//   - `selfBrowserSurface: 'include'` is required (Chrome's default hides this very tab);
//   - `preferCurrentTab` is omitted (not false) for whole-screen requests — some option
//     combinations are spec TypeErrors;
//   - a CaptureController keeps focus where it is when the picker returns.
//
// The ORDER of the prompts lives with each caller and is the same everywhere: screen first
// (getDisplayMedia needs the click's user activation), then the mic, then the camera.

import { MONITOR_CAPTURE_MAX } from '~/capture/recorderLimits'

export interface DisplayRequest {
  /** A whole screen may be picked (and is capture-bounded). */
  wholeScreen: boolean
  /** Ask for the tab's / system audio too. */
  withAudio: boolean
  /** Let the user switch the shared surface while sharing (live sessions: yes; a recording
   *  with a fixed canvas: no). */
  allowSurfaceSwitch?: boolean
  controller?: CaptureController
}

/** A CaptureController that won't steal focus, where the browser has one. */
export function newCaptureController(): CaptureController | undefined {
  if (typeof CaptureController !== 'function') return undefined
  const controller = new CaptureController()
  try {
    controller.setFocusBehavior('no-focus-change')
  } catch {
    // Only settable before capture starts on some builds; harmless.
  }
  return controller
}

/** The getDisplayMedia options for `r`. Pure. */
export function displayMediaOptions(r: DisplayRequest): DisplayMediaStreamOptions & Record<string, unknown> {
  return {
    video: r.wholeScreen
      // Capture-side bound, the half `applyConstraints` cannot give us. `max` rather than
      // `ideal`: a memory ceiling, not a preference.
      ? {
          frameRate: { ideal: 30, max: 30 },
          width: { max: MONITOR_CAPTURE_MAX.width },
          height: { max: MONITOR_CAPTURE_MAX.height }
        }
      : { frameRate: { ideal: 30, max: 30 } },
    audio: r.withAudio,
    ...(r.wholeScreen ? {} : { preferCurrentTab: true }),
    monitorTypeSurfaces: r.wholeScreen ? 'include' : 'exclude',
    selfBrowserSurface: 'include',
    surfaceSwitching: r.allowSurfaceSwitch ? 'include' : 'exclude',
    systemAudio: 'include',
    ...(r.controller ? { controller: r.controller } : {})
  }
}

/** A clean voice: the browser's own processing on. */
export const MIC_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true
}

/** The front camera at `width`×`height` (an ideal, not a demand). */
export function cameraConstraints(width: number, height: number): MediaTrackConstraints {
  return { facingMode: { ideal: 'user' }, width: { ideal: width }, height: { ideal: height } }
}
