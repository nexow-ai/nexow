// @vitest-environment nuxt
//
// Dictation feeds the app's text composers, and the thing that makes it usable
// rather than infuriating is the split this composable enforces: the engine emits
// a stream of REVISED guesses and a series of settled phrases, and only the
// settled ones may reach the textarea. Committing interim text makes the composer
// flicker and rewrite itself; showing nothing until the end makes it look broken.
// So `interim` vs `transcript`/onFinal is the first thing pinned here.
//
// The rest is about the mic button never lying:
//   * onend fires on the engine's own idle timeout as well as on stop(), and the
//     button must go dark either way;
//   * every SpeechRecognitionErrorEvent code maps to something explainable, and
//     'no-speech' specifically must NOT buzz — the engine gives up on silence
//     constantly and an error buzz there is just noise;
//   * an absent recognizer (every Firefox) reports 'unsupported' instead of
//     throwing on `new undefined()`;
//   * the recognizer follows the app's language — dictating Spanish into an en-US
//     engine produces confident nonsense rather than an error.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'

// A writable stand-in for the app locale — the only part of i18n this composable
// reads. Hoisted because mockNuxtImport's factory is lifted above the imports.
const { i18n } = vi.hoisted(() => ({
  i18n: {
    locale: { value: 'en' },
    locales: { value: [] as string[] },
    t: (key: string) => key,
    te: () => true,
    setLocale: async () => {}
  }
}))
mockNuxtImport('useI18n', () => () => i18n)

import { useVoiceInput, type VoiceInputError } from '~/composables/native/useVoiceInput'
import { useNativeCapabilities } from '~/composables/native/useNativeCapabilities'

type Api = ReturnType<typeof useVoiceInput>

/** Track what we bolt onto the happy-dom globals so each test can undo it. */
const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

/** Class globals are referenced bare AND probed via `'X' in window`; under vitest
 *  those are not always the same object. */
function stubGlobalClass(key: string, value: unknown) {
  stub(window, key, value)
  if ((globalThis as unknown as object) !== (window as unknown as object)) stub(globalThis, key, value)
}

const vibrate = vi.fn((_pattern: number | number[]) => true)

// --- the fake recognition engine ------------------------------------------

let startThrows = false
let stopThrows = false

class FakeRecognition {
  static instances: FakeRecognition[] = []

  lang = ''
  continuous = false
  interimResults = false
  maxAlternatives = 0
  onresult: ((event: SpeechRecognitionEvent) => unknown) | null = null
  onerror: ((event: SpeechRecognitionErrorEvent) => unknown) | null = null
  onend: ((event: Event) => unknown) | null = null

  start = vi.fn(() => { if (startThrows) throw new DOMException('already started', 'InvalidStateError') })
  stop = vi.fn(() => { if (stopThrows) throw new DOMException('not started', 'InvalidStateError') })

  constructor() {
    FakeRecognition.instances.push(this)
  }
}

function withSpeechEngine() {
  // Safari and Chrome both ship it prefixed; the prefixed one alone is enough.
  stubGlobalClass('webkitSpeechRecognition', FakeRecognition)
}

function engine(): FakeRecognition {
  return FakeRecognition.instances[FakeRecognition.instances.length - 1]!
}

/** One onresult payload. The engine re-sends everything from `resultIndex` on. */
function results(
  resultIndex: number,
  phrases: { text: string, final: boolean }[]
): SpeechRecognitionEvent {
  const list = phrases.map(p => Object.assign([{ transcript: p.text, confidence: 0.9 }], { isFinal: p.final }))
  return { resultIndex, results: list } as unknown as SpeechRecognitionEvent
}

function errorEvent(code: string): SpeechRecognitionErrorEvent {
  return { error: code, message: '' } as unknown as SpeechRecognitionErrorEvent
}

// --- harness --------------------------------------------------------------

let wrapper: VueWrapper | null = null

async function withVoice(): Promise<Api> {
  let api!: Api
  wrapper = await mountSuspended(defineComponent({
    setup() {
      // Re-probe so the shared capability cache reflects this test's stubs.
      useNativeCapabilities().refresh()
      api = useVoiceInput()
      return () => null
    }
  }))
  return api
}

beforeEach(() => {
  FakeRecognition.instances = []
  startThrows = false
  stopThrows = false
  i18n.locale.value = 'en'
  vibrate.mockClear()
  localStorage.clear()
  stub(navigator, 'vibrate', vibrate)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  while (added.length) {
    const { target, key } = added.pop()!
    delete target[key]
  }
})

describe('a browser without speech recognition', () => {
  it('reports unsupported and never constructs an engine', async () => {
    const api = await withVoice()
    expect(api.voiceSupported.value).toBe(false)

    expect(api.startListening()).toBe(false)
    expect(api.voiceError.value).toBe<VoiceInputError>('unsupported')
    expect(api.listening.value).toBe(false)
    expect(FakeRecognition.instances).toHaveLength(0)
  })

  it('reports unsupported when the probe passes but the constructor is missing', async () => {
    // Belt and braces for a browser that exposes the name without the class.
    stubGlobalClass('SpeechRecognition', undefined)
    const api = await withVoice()
    expect(api.voiceSupported.value).toBe(true)

    expect(api.startListening()).toBe(false)
    expect(api.voiceError.value).toBe<VoiceInputError>('unsupported')
  })
})

describe('starting dictation', () => {
  it('asks for continuous interim results in the app language', async () => {
    withSpeechEngine()
    const api = await withVoice()

    expect(api.startListening()).toBe(true)

    expect(engine().lang).toBe('en-US')
    expect(engine().continuous).toBe(true)
    expect(engine().interimResults).toBe(true)
    expect(engine().start).toHaveBeenCalled()
    expect(api.listening.value).toBe(true)
    expect(vibrate).toHaveBeenCalled()
  })

  it('follows the app into Spanish', async () => {
    // An es speaker dictating into an en-US recognizer gets confident nonsense,
    // not an error — which is far worse than a failure.
    withSpeechEngine()
    i18n.locale.value = 'es'
    const api = await withVoice()

    api.startListening()

    expect(engine().lang).toBe('es-ES')
  })

  it('treats a refused start as an unknown failure and keeps the button dark', async () => {
    withSpeechEngine()
    startThrows = true
    const api = await withVoice()

    expect(api.startListening()).toBe(false)
    expect(api.voiceError.value).toBe<VoiceInputError>('unknown')
    expect(api.listening.value).toBe(false)
  })

  it('clears the previous transcript and error when starting again', async () => {
    withSpeechEngine()
    const api = await withVoice()
    api.startListening()
    engine().onresult!(results(0, [{ text: 'first go', final: true }]))
    expect(api.transcript.value).toBe('first go')

    api.startListening()

    expect(api.transcript.value).toBe('')
    expect(api.interim.value).toBe('')
    expect(api.voiceError.value).toBeNull()
  })
})

describe('transcribing', () => {
  it('keeps the engine\'s guess out of the settled text', async () => {
    withSpeechEngine()
    const api = await withVoice()
    const onFinal = vi.fn((_text: string) => {})
    api.startListening(onFinal)

    engine().onresult!(results(0, [{ text: 'show me BTC fund', final: false }]))

    expect(api.interim.value).toBe('show me BTC fund')
    expect(api.transcript.value).toBe('')
    expect(onFinal).not.toHaveBeenCalled()
  })

  it('commits a settled phrase and drops the guess', async () => {
    withSpeechEngine()
    const api = await withVoice()
    const onFinal = vi.fn((_text: string) => {})
    api.startListening(onFinal)

    engine().onresult!(results(0, [{ text: 'show me BTC fund', final: false }]))
    engine().onresult!(results(0, [{ text: ' show me BTC funding rates ', final: true }]))

    expect(onFinal).toHaveBeenCalledWith('show me BTC funding rates')
    expect(api.transcript.value).toBe(' show me BTC funding rates ')
    expect(api.interim.value).toBe('')
  })

  it('accumulates the several phrases one utterance produces', async () => {
    // The engine settles in chunks; the composer appends each as it lands.
    withSpeechEngine()
    const api = await withVoice()
    const onFinal = vi.fn((_text: string) => {})
    api.startListening(onFinal)

    engine().onresult!(results(0, [{ text: 'open the ', final: true }]))
    engine().onresult!(results(1, [
      { text: 'open the ', final: true },
      { text: 'funding widget', final: true }
    ]))

    expect(onFinal).toHaveBeenCalledTimes(2)
    expect(api.transcript.value).toBe('open the funding widget')
  })

  it('reads only from resultIndex on, so re-sent phrases are not doubled', async () => {
    withSpeechEngine()
    const api = await withVoice()
    const onFinal = vi.fn((_text: string) => {})
    api.startListening(onFinal)

    // The engine repeats the whole list every time and points at what is new.
    engine().onresult!(results(1, [
      { text: 'already committed', final: true },
      { text: 'and the new part', final: true }
    ]))

    expect(api.transcript.value).toBe('and the new part')
  })
})

const errorCases: [string, VoiceInputError, boolean][] = [
  ['not-allowed', 'denied', true],
  ['service-not-allowed', 'denied', true],
  ['network', 'network', true],
  ['audio-capture', 'unknown', true],
  // The engine giving up on silence. Buzzing here would punish a pause.
  ['no-speech', 'noSpeech', false]
]

describe('errors', () => {
  it.each(errorCases)('maps %s onto %s', async (code, expected, buzzes) => {
    withSpeechEngine()
    const api = await withVoice()
    api.startListening()
    vibrate.mockClear()

    engine().onerror!(errorEvent(code))

    expect(api.voiceError.value).toBe(expected)
    expect(api.listening.value).toBe(false)
    expect(vibrate.mock.calls.length > 0).toBe(buzzes)
  })
})

describe('stopping', () => {
  it('stops the engine and clears the guess', async () => {
    withSpeechEngine()
    const api = await withVoice()
    api.startListening()
    engine().onresult!(results(0, [{ text: 'half a sen', final: false }]))

    api.stopListening()

    expect(engine().stop).toHaveBeenCalled()
    expect(api.listening.value).toBe(false)
    expect(api.interim.value).toBe('')
  })

  it('swallows a stop() on an engine that already stopped', async () => {
    withSpeechEngine()
    stopThrows = true
    const api = await withVoice()
    api.startListening()

    expect(() => api.stopListening()).not.toThrow()
    expect(api.listening.value).toBe(false)
  })

  it('is a no-op with nothing running', async () => {
    withSpeechEngine()
    const api = await withVoice()

    expect(() => api.stopListening()).not.toThrow()
    expect(FakeRecognition.instances).toHaveLength(0)
  })

  it('un-lights the button when the engine gives up on its own', async () => {
    // onend fires on the engine's idle timeout too. Without reflecting it the mic
    // stays lit over a dead recognizer, and the next tap "stops" nothing.
    withSpeechEngine()
    const api = await withVoice()
    api.startListening()
    expect(api.listening.value).toBe(true)

    engine().onend!(new Event('end'))

    expect(api.listening.value).toBe(false)
    expect(api.interim.value).toBe('')
  })

  it('toggles on and back off', async () => {
    withSpeechEngine()
    const api = await withVoice()

    api.toggleListening()
    expect(api.listening.value).toBe(true)

    api.toggleListening()
    expect(api.listening.value).toBe(false)
    expect(engine().stop).toHaveBeenCalled()
  })

  it('releases the microphone when the component goes away', async () => {
    // A recognizer left running holds the mic indicator on after the composer is
    // gone — the same class of problem as a live camera stream.
    withSpeechEngine()
    const api = await withVoice()
    api.startListening()

    wrapper!.unmount()
    wrapper = null

    expect(engine().stop).toHaveBeenCalled()
    expect(api.listening.value).toBe(false)
  })
})
