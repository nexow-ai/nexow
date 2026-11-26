// Which cloud phones are on screen on this device, and how to drive each one.
//
// A phone's player lives inside its PhoneEmbed (the stream, the data channel, the
// <video>), so the Copilot's `phone` tool finds it here by PHONE ID: every mounted embed
// registers a small handle and removes it when it unmounts. Same idea as
// widgets/cloudBrowserRegistry. A leaf module on purpose — plain state, no store imports.

import type { VmMessage } from '~/utils/phones/deviceInput'

export interface PhoneControlHandle {
  widgetId: string
  /** The stream is up in THIS mount — sends reach the device. */
  live: () => boolean
  /** Another tab/view holds the stream; streamHere() takes it over. */
  heldElsewhere: () => boolean
  streamHere: () => void
  /** Raw player messages; false when the stream is not up. */
  send: (messages: VmMessage[]) => boolean
  /** The stream's <video>, for a screenshot. */
  video: () => HTMLVideoElement | null
  /** Someone is using the phone (the Copilot counts): hold off the idle prompt. */
  touch: () => void
  /** Show / hide the "Copilot is using this phone" pill. */
  setDriven: (on: boolean) => void
}

const handles = new Map<string, Set<PhoneControlHandle>>()

/** Register a mount's handle; returns the function that removes it. */
export function registerPhoneControl(phoneId: string, handle: PhoneControlHandle): () => void {
  let set = handles.get(phoneId)
  if (!set) handles.set(phoneId, (set = new Set()))
  set.add(handle)
  return () => {
    set!.delete(handle)
    if (!set!.size && handles.get(phoneId) === set) handles.delete(phoneId)
  }
}

/** The phone's handle on this device — the live mount first — or null when none is mounted. */
export function phoneControlFor(phoneId: string): PhoneControlHandle | null {
  const set = handles.get(phoneId)
  if (!set?.size) return null
  const all = [...set]
  return all.find((h) => h.live()) ?? all[all.length - 1]!
}
