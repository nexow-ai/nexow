// The screen recorder (~/composables/ui-chrome/useScreenRecorder) and a room live session
// (~/composables/community/useRoomLive) both hold the screen, the camera and the mic — and a
// second getDisplayMedia picker on top of a live one is a mess for everyone. One at a time.
//
// A leaf module on purpose: each side asks about the OTHER without importing it (the
// recorder drags the capture pipeline, the live session drags LiveKit), so the recorder
// registers its idle check here when its module loads, and the live session flags itself.

let recorderIdle: (() => boolean) | null = null
let roomLiveBusy = false

/** Called once by the recorder's module. */
export function registerRecorderIdle(check: () => boolean): void {
  recorderIdle = check
}

/** A recording is starting, running or waiting to be saved. False when the recorder never loaded. */
export function isRecorderBusy(): boolean {
  return recorderIdle ? !recorderIdle() : false
}

export function setRoomLiveBusy(busy: boolean): void {
  roomLiveBusy = busy
}

/** This tab is broadcasting a room live session (or starting / ending one). */
export function isRoomLiveBusy(): boolean {
  return roomLiveBusy
}
