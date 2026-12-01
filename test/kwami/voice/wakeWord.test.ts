// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { isWakeName, matchWakeWord } from '~/kwami/voice/wakeWord'
import { WAKE_MAX_RESTARTS, WAKE_TAIL_MS, createBrowserWakeWordEngine, type RecognitionLike } from '~/kwami/voice/wakeWordBrowser'

describe('matchWakeWord', () => {
  it('wakes on "Hey Nexow", however the recogniser spells it', () => {
    expect(matchWakeWord('Hey Nexow')).toEqual({ rest: '' })
    expect(matchWakeWord('Nexow')).toEqual({ rest: '' })
    expect(matchWakeWord('hey nexo')).toEqual({ rest: '' })
    expect(matchWakeWord('Oye Nexo')).toEqual({ rest: '' })
    expect(matchWakeWord('Hey Nexow, open settings.')).toEqual({ rest: 'open settings.' })
    expect(isWakeName('nexoww')).toBe(true)
  })

  it('never wakes on "next" (a command word)', () => {
    expect(matchWakeWord('next screen')).toBeNull()
    expect(matchWakeWord('hey next')).toBeNull()
  })

  it('still wakes on the old name "Kwami", alone or after a greeting, in both languages', () => {
    expect(matchWakeWord('Kwami')).toEqual({ rest: '' })
    expect(matchWakeWord('Hey Kwami')).toEqual({ rest: '' })
    expect(matchWakeWord('hey quami')).toEqual({ rest: '' })
    expect(matchWakeWord('Oye Kuami')).toEqual({ rest: '' })
    expect(matchWakeWord('ok hey kwame')).toEqual({ rest: '' })
  })

  it('carries what was said after the name', () => {
    expect(matchWakeWord('Hey Kwami, open settings.')).toEqual({ rest: 'open settings.' })
    expect(matchWakeWord('Hola Cuami abre los ajustes')).toEqual({ rest: 'abre los ajustes' })
  })

  it('does not wake on talk ABOUT Kwami or on look-alike words', () => {
    expect(matchWakeWord('I told Kwami yesterday')).toBeNull()
    expect(matchWakeWord('a tsunami warning')).toBeNull()
    expect(matchWakeWord('hey swami')).toBeNull()
    expect(matchWakeWord('kami')).toBeNull()
    expect(matchWakeWord('')).toBeNull()
  })

  it('tolerates one slip in the spelling', () => {
    expect(isWakeName('kwamii')).toBe(true)
    expect(isWakeName('kwuami')).toBe(true)
    expect(isWakeName('kw')).toBe(false)
  })
})

/** A fake recogniser the test drives by hand. */
function fakeRecognition() {
  const made: Array<RecognitionLike & { started: boolean, aborted: boolean }> = []
  class Fake {
    lang = ''
    continuous = false
    interimResults = false
    onresult: RecognitionLike['onresult'] = null
    onerror: RecognitionLike['onerror'] = null
    onend: RecognitionLike['onend'] = null
    started = false
    aborted = false
    constructor() { made.push(this as never) }
    start() { this.started = true }
    stop() { this.onend?.() }
    abort() { this.aborted = true }
  }
  const say = (r: RecognitionLike, text: string, isFinal: boolean) =>
    r.onresult?.({ resultIndex: 0, results: [{ isFinal, 0: { transcript: text } }] as never })
  return { Ctor: Fake as never, made, say }
}

describe('createBrowserWakeWordEngine', () => {
  it('wakes on a final line with the rest of it, and stops listening', () => {
    const { Ctor, made, say } = fakeRecognition()
    const onWake = vi.fn()
    const engine = createBrowserWakeWordEngine({ lang: 'en-US', Ctor, handlers: { onWake, onUnavailable: vi.fn() } })
    engine.start()
    expect(made[0]!.started && made[0]!.continuous && made[0]!.interimResults).toBe(true)
    say(made[0]!, 'hey kwami go to the forex screen', true)
    expect(onWake).toHaveBeenCalledWith({ rest: 'go to the forex screen' })
    expect(made[0]!.aborted).toBe(true)
  })

  it('wakes from an interim line after a short wait for the rest', () => {
    vi.useFakeTimers()
    const { Ctor, made, say } = fakeRecognition()
    const onWake = vi.fn()
    const engine = createBrowserWakeWordEngine({ lang: 'en-US', Ctor, handlers: { onWake, onUnavailable: vi.fn() } })
    engine.start()
    say(made[0]!, 'hey kwami', false)
    expect(onWake).not.toHaveBeenCalled()
    vi.advanceTimersByTime(WAKE_TAIL_MS)
    expect(onWake).toHaveBeenCalledWith({ rest: '' })
    vi.useRealTimers()
  })

  it('restarts when the browser ends the session, and gives up on a recogniser that keeps failing', () => {
    vi.useFakeTimers()
    const { Ctor, made } = fakeRecognition()
    const onUnavailable = vi.fn()
    const engine = createBrowserWakeWordEngine({ lang: 'en-US', Ctor, handlers: { onWake: vi.fn(), onUnavailable }, now: () => 0 })
    engine.start()
    for (let i = 0; i <= WAKE_MAX_RESTARTS; i++) {
      made.at(-1)!.onend?.()
      vi.advanceTimersByTime(3_000)
    }
    expect(onUnavailable).toHaveBeenCalledWith('failed')
    vi.useRealTimers()
  })

  it('reports a denied microphone and an unsupported browser', () => {
    const { Ctor, made } = fakeRecognition()
    const onUnavailable = vi.fn()
    createBrowserWakeWordEngine({ lang: 'en-US', Ctor, handlers: { onWake: vi.fn(), onUnavailable } }).start()
    made[0]!.onerror?.({ error: 'not-allowed' })
    expect(onUnavailable).toHaveBeenCalledWith('denied')
    const none = vi.fn()
    createBrowserWakeWordEngine({ lang: 'en-US', Ctor: null, handlers: { onWake: vi.fn(), onUnavailable: none } }).start()
    expect(none).toHaveBeenCalledWith('unsupported')
  })

  it('stop() ends listening and never wakes afterwards', () => {
    const { Ctor, made, say } = fakeRecognition()
    const onWake = vi.fn()
    const engine = createBrowserWakeWordEngine({ lang: 'en-US', Ctor, handlers: { onWake, onUnavailable: vi.fn() } })
    engine.start()
    const r = made[0]!
    engine.stop()
    expect(r.aborted).toBe(true)
    say(r, 'hey kwami', true)
    r.onend?.()
    expect(made).toHaveLength(1)
  })
})
