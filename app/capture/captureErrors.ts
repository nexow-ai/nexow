// What went wrong when a screen capture didn't start.
//
// Kept separate from useCamera's `classifyCameraError` on purpose: the two APIs
// throw the same DOMException names to mean different things, and collapsing them
// produces messages that are actively misleading.
//
// The one that matters: `getDisplayMedia` throws `NotAllowedError` BOTH when the
// user dismisses the picker and when the capture is blocked by policy. There is
// no way to tell those apart, and it does not matter — neither is worth an error
// toast, because in both cases the user did not end up sharing anything. So they
// share a 'cancelled' verdict and the UI stays quiet.
//
// The two that are worth naming are developer errors that would otherwise arrive
// as a generic "could not record":
//   * TypeError — contradictory option bag (the spec rejects
//     `monitorTypeSurfaces: 'exclude'` together with `displaySurface: 'monitor'`,
//     and `selfBrowserSurface: 'exclude'` together with `preferCurrentTab`).
//   * InvalidStateError — transient user activation expired, which happens if
//     anything is awaited between the click and getDisplayMedia. That is why the
//     recorder asks for the screen FIRST and the camera and microphone after.

export type DisplayCaptureError =
  | 'cancelled'
  | 'unsupported'
  | 'notFound'
  | 'inUse'
  | 'invalidOptions'
  | 'lostGesture'
  | 'unknown'

export function classifyDisplayCaptureError(e: unknown): DisplayCaptureError {
  if (e instanceof TypeError) return 'invalidOptions'
  const name = e instanceof DOMException ? e.name : ''
  switch (name) {
    case 'NotAllowedError':
    case 'AbortError':
      return 'cancelled'
    case 'InvalidStateError':
      return 'lostGesture'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'notFound'
    case 'NotReadableError':
      return 'inUse'
    case 'NotSupportedError':
      return 'unsupported'
    default:
      return 'unknown'
  }
}

/** True for the outcomes the user chose and shouldn't be scolded about. */
export function isSilentCaptureError(error: DisplayCaptureError): boolean {
  return error === 'cancelled'
}
