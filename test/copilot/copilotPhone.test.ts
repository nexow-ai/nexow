// @vitest-environment node
//
// The Copilot's `phone` tool over fake deps: who asks the user what, and that every
// device action reaches the player in video pixels and answers with a screenshot.
import { beforeEach, describe, expect, it } from 'vitest'
import { __resetPhoneGrants, makePhoneExecutor, type PhoneDeps, type PhoneHandle, type PhoneSummary } from '~/copilot/copilotPhone'
import type { AppConfirmRequest } from '~/copilot/copilotAppTools'
import type { VmMessage } from '~/utils/phones/deviceInput'

const PHONE: PhoneSummary = { id: 'p1', title: 'Android device', state: 'online', number: null, onScreen: true }

function setup(opts: { phones?: PhoneSummary[], live?: boolean, mounted?: boolean, answer?: boolean } = {}) {
  const sent: VmMessage[][] = []
  const asked: AppConfirmRequest[] = []
  const calls: string[] = []
  let live = opts.live ?? true
  const handle: PhoneHandle = {
    live: () => live,
    heldElsewhere: () => false,
    streamHere: () => {},
    send: (m) => { sent.push(m); return live },
    touch: () => {},
    setDriven: () => {}
  }
  const deps: PhoneDeps = {
    list: async () => opts.phones ?? [PHONE],
    handle: () => (opts.mounted === false ? null : handle),
    capture: async () => ({ image: { mediaType: 'image/jpeg', data: 'AAAA' }, width: 540, height: 1200, videoWidth: 1080, videoHeight: 2400 }),
    power: async (id, on) => { calls.push(`power:${id}:${on}`); if (on) live = true },
    create: async () => { calls.push('create'); return { phoneId: 'p2', widgetId: 'w2', title: 'Android device' } },
    quote: async () => ({ minute: 3, monthly: null }),
    wait: async () => {}
  }
  const exec = makePhoneExecutor({
    phone: deps,
    confirm: async (req) => { asked.push(req); return opts.answer ?? true }
  })
  return { exec, sent, asked, calls, setLive: (v: boolean) => { live = v } }
}

beforeEach(() => __resetPhoneGrants())

describe('phone tool', () => {
  it('asks to operate a phone once, then acts freely', async () => {
    const { exec, asked } = setup()
    await exec({ op: 'screenshot' })
    await exec({ op: 'tap', x: 10, y: 10 })
    await exec({ op: 'key', key: 'home' })
    expect(asked.map((a) => a.action)).toEqual(['phoneControl'])
  })

  it('does nothing on the device when the user declines', async () => {
    const { exec, sent } = setup({ answer: false })
    await exec({ op: 'screenshot' })
    const r = await exec({ op: 'tap', x: 10, y: 10 })
    expect(r.meta).toMatchObject({ declined: true })
    expect(sent).toEqual([])
  })

  it('taps in video pixels and answers with a fresh screenshot', async () => {
    const { exec, sent } = setup()
    await exec({ op: 'screenshot' })
    const r = await exec({ op: 'tap', x: 270, y: 600 })
    expect(sent[0]).toEqual([{ type: 'MOUSE_PRESS', x: 540, y: 1200 }, { type: 'MOUSE_RELEASE', x: 540, y: 1200 }])
    expect(r.images).toHaveLength(1)
  })

  it('needs a screenshot before the first coordinate', async () => {
    const { exec } = setup()
    await expect(exec({ op: 'tap', x: 1, y: 1 })).rejects.toThrow(/screenshot/)
  })

  it('types through the clipboard and submits with Enter', async () => {
    const { exec, sent } = setup()
    await exec({ op: 'type', text: 'spotify', submit: true })
    expect(sent.flat().some((m) => m.channel === 'framework')).toBe(true)
    expect(sent.at(-1)!.map((m) => m.keycode)).toEqual([0x01000004, 0x01000004])
  })

  it('explains a phone that is not on screen', async () => {
    const { exec } = setup({ mounted: false })
    await expect(exec({ op: 'screenshot' })).rejects.toThrow(/not on the user's screen/)
  })

  it('says to power on an off phone instead of hanging', async () => {
    const { exec } = setup({ live: false, phones: [{ ...PHONE, state: 'off' }] })
    await expect(exec({ op: 'screenshot' })).rejects.toThrow(/power it on/)
  })

  it('asks before powering on (billed), every time', async () => {
    const { exec, asked, calls } = setup({ live: false, phones: [{ ...PHONE, state: 'off' }] })
    await exec({ op: 'power', on: true })
    expect(asked.map((a) => a.action)).toEqual(['phonePower'])
    expect(calls).toEqual(['power:p1:true'])
  })

  it('creates nothing when the user declines a new phone', async () => {
    const { exec, calls } = setup({ answer: false })
    const r = await exec({ op: 'create' })
    expect(r.meta).toMatchObject({ declined: true })
    expect(calls).toEqual([])
  })

  it('spawns a phone after the yes, covering its first control without asking again', async () => {
    const { exec, asked, calls } = setup({ phones: [PHONE, { ...PHONE, id: 'p2' }] })
    const r = await exec({ op: 'create' })
    expect(calls).toEqual(['create'])
    expect(r.images).toHaveLength(1)
    await exec({ op: 'key', phone: 'p2', key: 'home' })
    expect(asked.map((a) => a.action)).toEqual(['phoneCreate'])
  })

  it('needs a country to rent a number', async () => {
    const { exec } = setup()
    await expect(exec({ op: 'create', withNumber: true })).rejects.toThrow(/country/)
  })
})
