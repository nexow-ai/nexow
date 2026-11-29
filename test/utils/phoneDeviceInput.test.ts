// @vitest-environment node
//
// The handset's own chrome speaks the Genymotion player's protocol: these are the
// exact messages its plugins send (read from @genymotion/device-web-player 4.3.1).
import { describe, it, expect } from 'vitest'
import { buttonMessages, dragPath, oneTimeCode, pasteMessages, rotateMessage, simCommands, toVideoPoint, touchDown, touchUp, utf8Base64 } from '~/utils/phones/deviceInput'

describe('touch (the Copilot\'s hands)', () => {
  it('taps as the player\'s mouse plugin does, on whole video pixels', () => {
    expect([touchDown(10.4, 20.6), touchUp(10, 21)]).toEqual([
      { type: 'MOUSE_PRESS', x: 10, y: 21 },
      { type: 'MOUSE_RELEASE', x: 10, y: 21 }
    ])
  })

  it('drags in even steps that end exactly on the target', () => {
    const path = dragPath(0, 100, 0, 0, 4)
    expect(path.map((m) => [m.type, m.x, m.y])).toEqual([
      ['MOUSE_MOVE', 0, 75], ['MOUSE_MOVE', 0, 50], ['MOUSE_MOVE', 0, 25], ['MOUSE_MOVE', 0, 0]
    ])
  })

  it('maps screenshot pixels to video pixels, clamped on screen', () => {
    const shot = { w: 705, h: 1568 }
    const video = { w: 1080, h: 2400 }
    expect(toVideoPoint({ x: 352.5, y: 784 }, shot, video)).toEqual({ x: 540, y: 1200 })
    expect(toVideoPoint({ x: 9999, y: -5 }, shot, video)).toEqual({ x: 1079, y: 0 })
  })

  it('has an Enter key for submitting a typed field', () => {
    expect(buttonMessages('enter').map((m) => m.keycode)).toEqual([0x01000004, 0x01000004])
  })
})

describe('device keys', () => {
  it('presses and releases one key per button', () => {
    expect(buttonMessages('back')).toEqual([
      { type: 'KEYBOARD_PRESS', keychar: '', keycode: 0x01000061 },
      { type: 'KEYBOARD_RELEASE', keychar: '', keycode: 0x01000061 }
    ])
    expect(buttonMessages('recents').map((m) => m.keycode)).toEqual([0x010000be, 0x010000be])
    expect(buttonMessages('volumeUp').map((m) => m.keycode)).toEqual([0x01000072, 0x01000072])
  })

  it('sends HOME as the Meta+Enter chord, released in reverse', () => {
    expect(buttonMessages('home').map((m) => [m.type, m.keycode])).toEqual([
      ['KEYBOARD_PRESS', 0x01000022],
      ['KEYBOARD_PRESS', 0x01000005],
      ['KEYBOARD_RELEASE', 0x01000005],
      ['KEYBOARD_RELEASE', 0x01000022]
    ])
  })

  it('rotates with the ROTATE event', () => {
    expect(rotateMessage()).toEqual({ type: 'ROTATE' })
  })
})

describe('paste', () => {
  it('sets the device clipboard (UTF-8 base64) then presses Paste', () => {
    const msgs = pasteMessages('héllo 👋')!
    expect(msgs[0]).toEqual({ channel: 'framework', messages: [`set_device_clipboard ${utf8Base64('héllo 👋')}`] })
    expect(new TextDecoder().decode(Uint8Array.from(atob(utf8Base64('héllo 👋')), (c) => c.charCodeAt(0)))).toBe('héllo 👋')
    expect(msgs.slice(1).map((m) => [m.type, m.keycode])).toEqual([['KEYBOARD_PRESS', 0x010000e2], ['KEYBOARD_RELEASE', 0x010000e2]])
  })

  it('sends nothing for nothing', () => {
    expect(pasteMessages('')).toBeNull()
  })
})

describe('SIM', () => {
  it("carries the phone's number with an operator from its country", () => {
    expect(simCommands({ phoneNumber: '+44 7700 900123', countryCode: 'GB' })).toEqual([
      'network operator 23415',
      'sim operator 23415',
      'network operator_name Nexow',
      'sim operator_name Nexow',
      'sim phone_number +447700900123'
    ])
  })

  it('stamps only the number and name for a country without a known operator', () => {
    expect(simCommands({ phoneNumber: '+81 90 1234 5678', countryCode: 'JP' })).toEqual([
      'network operator_name Nexow',
      'sim operator_name Nexow',
      'sim phone_number +819012345678'
    ])
  })

  it('leaves a phone without a number alone', () => {
    expect(simCommands({ phoneNumber: null, countryCode: null })).toEqual([])
  })
})

describe('oneTimeCode', () => {
  it('finds the code in a typical verification text', () => {
    expect(oneTimeCode('Your WhatsApp code: 123-456. Don\'t share it.')).toBe('123456')
    expect(oneTimeCode('G-482913 is your Google verification code.')).toBe('482913')
    expect(oneTimeCode('Tu código es 9031')).toBe('9031')
  })

  it('picks the run nearest the "code" word when there are several', () => {
    expect(oneTimeCode('Order 88812345 shipped. Your verification code is 5521.')).toBe('5521')
  })

  it('answers null when there is no code, or no way to tell which', () => {
    expect(oneTimeCode('See you at 10')).toBeNull()
    expect(oneTimeCode('Rooms 1234 and 5678 are free')).toBeNull()
    expect(oneTimeCode('Call +15550001111 now')).toBeNull()
  })
})
