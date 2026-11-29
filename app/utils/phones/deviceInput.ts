// What the handset's own chrome sends to the Android device, over the Genymotion
// web player's data channel (`api.VM_communication.sendData`).
//
// The player ships its own toolbar for these (navbar, volume, rotate, power,
// clipboard, baseband), but its UI lives in a 378 KB stylesheet we do not load,
// and its buttons are not ours to style or translate. So the handset draws its
// own buttons and speaks the same protocol — the messages below are exactly what
// the player's plugins send (read from @genymotion/device-web-player 4.3.1):
//
//   * keys: {type: KEYBOARD_PRESS|KEYBOARD_RELEASE, keychar, keycode} with Qt key
//     codes; HOME is the Meta+Enter chord;
//   * rotate: {type: ROTATE};
//   * clipboard: framework channel `set_device_clipboard <utf-8 base64>`, then the
//     Paste key — the text lands in whatever field has focus;
//   * baseband: raw modem lines — the SIM's number and operator, incoming SMS.
//
// Pure + DOM-free, so every message is unit-tested.

export type VmMessage = Record<string, unknown>

/** Qt key codes the device understands (the player's own constants). */
export const DEVICE_KEYCODES = {
  back: 0x01000061,
  recents: 0x010000be,
  power: 0x0100010b,
  volumeUp: 0x01000072,
  volumeDown: 0x01000070,
  /** HOME is Meta + Enter, pressed in that order and released in reverse. */
  homeMeta: 0x01000022,
  homeEnter: 0x01000005,
  paste: 0x010000e2,
  enter: 0x01000004
} as const

export type DeviceButton = 'back' | 'home' | 'recents' | 'power' | 'volumeUp' | 'volumeDown' | 'enter'

const press = (keycode: number, keychar = ''): VmMessage => ({ type: 'KEYBOARD_PRESS', keychar, keycode })
const release = (keycode: number, keychar = ''): VmMessage => ({ type: 'KEYBOARD_RELEASE', keychar, keycode })

/** Press-and-release of one hardware/navigation button. */
export function buttonMessages(button: DeviceButton): VmMessage[] {
  if (button === 'home') {
    const { homeMeta, homeEnter } = DEVICE_KEYCODES
    return [press(homeMeta), press(homeEnter), release(homeEnter), release(homeMeta)]
  }
  const code = DEVICE_KEYCODES[button]
  return [press(code), release(code)]
}

// Touch, as the player's mouse plugin sends it: {MOUSE_PRESS|MOUSE_MOVE|MOUSE_RELEASE, x, y}
// in VIDEO pixels (the stream's videoWidth × videoHeight — the player maps client
// coordinates by videoWidth / offsetWidth before sending). Used by the Copilot's phone
// tool; a person's touches go through the player's own plugins.

const point = (type: string, x: number, y: number): VmMessage => ({ type, x: Math.round(x), y: Math.round(y) })

/** A finger down at (x, y). Release it with touchUp — a tap is the pair back to back. */
export function touchDown(x: number, y: number): VmMessage {
  return point('MOUSE_PRESS', x, y)
}

export function touchUp(x: number, y: number): VmMessage {
  return point('MOUSE_RELEASE', x, y)
}

/** The moves of a drag from (x1, y1) to (x2, y2), excluding the start, ending exactly
 *  at the end point. Send them spaced out — Android reads speed as fling vs scroll. */
export function dragPath(x1: number, y1: number, x2: number, y2: number, steps = 12): VmMessage[] {
  const n = Math.max(1, Math.floor(steps))
  return Array.from({ length: n }, (_, i) => point('MOUSE_MOVE', x1 + ((x2 - x1) * (i + 1)) / n, y1 + ((y2 - y1) * (i + 1)) / n))
}

/** Map a point from a w×h screenshot to the stream's video pixels, clamped on screen. */
export function toVideoPoint(
  p: { x: number; y: number },
  shot: { w: number; h: number },
  video: { w: number; h: number }
): { x: number; y: number } {
  const clamp = (v: number, max: number) => Math.min(Math.max(0, v), Math.max(0, max - 1))
  return {
    x: clamp(Math.round((p.x * video.w) / Math.max(1, shot.w)), video.w),
    y: clamp(Math.round((p.y * video.h) / Math.max(1, shot.h)), video.h)
  }
}

export function rotateMessage(): VmMessage {
  return { type: 'ROTATE' }
}

/** UTF-8 safe base64 (btoa alone mangles anything outside Latin-1). */
export function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

/** Put `text` on the device clipboard and paste it into the focused field. Null
 *  for nothing to send. */
export function pasteMessages(text: string): VmMessage[] | null {
  const value = String(text ?? '')
  if (!value) return null
  return [
    { channel: 'framework', messages: [`set_device_clipboard ${utf8Base64(value)}`] },
    press(DEVICE_KEYCODES.paste),
    release(DEVICE_KEYCODES.paste)
  ]
}

/** A plausible home operator per country, so the SIM's country matches its
 *  number's (some apps compare the two). MCC + MNC, 5–6 digits. */
const OPERATOR_BY_COUNTRY: Record<string, string> = {
  US: '310260',
  CA: '302720',
  GB: '23415',
  ES: '21407',
  DE: '26201',
  FR: '20801',
  IT: '22210',
  NL: '20416',
  MX: '334020',
  BR: '72405'
}

export const SIM_OPERATOR_NAME = 'Nexow'

/**
 * The baseband lines that make the device's SIM carry the phone's real number
 * (Settings → About phone shows it, apps reading the line number see it), with
 * an operator from the number's country. Empty for a phone without a number.
 */
export function simCommands(input: { phoneNumber: string | null; countryCode: string | null }): string[] {
  const number = String(input.phoneNumber ?? '').replace(/[^0-9+]/g, '')
  if (!number) return []
  const lines: string[] = []
  const operator = OPERATOR_BY_COUNTRY[String(input.countryCode ?? '').toUpperCase()]
  if (operator) {
    lines.push(`network operator ${operator}`, `sim operator ${operator}`)
  }
  lines.push(`network operator_name ${SIM_OPERATOR_NAME}`, `sim operator_name ${SIM_OPERATOR_NAME}`, `sim phone_number ${number}`)
  return lines
}

/**
 * The one-time code in a message, if it carries one: the 4–8 digit run (dashes
 * or a single space allowed inside, "123-456", "123 456") nearest a "code" word,
 * else the only such run. Null when there is none or it is ambiguous.
 */
export function oneTimeCode(body: string): string | null {
  const text = String(body ?? '')
  const runs = [...text.matchAll(/(?<![\d+])(\d{3,4}[- ]\d{3,4}|\d{4,8})(?!\d)/g)].map((m) => ({
    code: m[1]!.replace(/[- ]/g, ''),
    at: m.index ?? 0
  })).filter((r) => r.code.length >= 4 && r.code.length <= 8)
  if (!runs.length) return null
  if (runs.length === 1) return runs[0]!.code
  const keyword = text.search(/code|c[oó]digo|pin|otp|verif|password|contraseña|passcode/i)
  if (keyword < 0) return null
  return runs.reduce((best, r) => (Math.abs(r.at - keyword) < Math.abs(best.at - keyword) ? r : best)).code
}
