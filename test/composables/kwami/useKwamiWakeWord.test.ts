// useKwamiWakeWord: off by default and device-local; armed by the setting's click;
// a wake starts the voice session with what followed the name; it stands down while a
// session is live and re-arms after.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'

const h = vi.hoisted(() => ({
  handlers: null as null | { onWake: (m: { rest: string }) => void, onUnavailable: (r: string) => void },
  starts: 0,
  stops: 0,
  woke: [] as Array<string | undefined>
}))

vi.mock('~/kwami/voice/wakeWordBrowser', () => ({
  browserRecognitionCtor: () => function Fake() {},
  createBrowserWakeWordEngine: (o: { handlers: typeof h.handlers }) => {
    h.handlers = o.handlers
    return { kind: 'browser', start: () => { h.starts++ }, stop: () => { h.stops++ } }
  }
}))

vi.mock('~/kwami/voice/voiceLive', async () => {
  const { shallowRef } = await import('vue')
  return {
    kwamiVoiceLive: shallowRef(false),
    kwamiWakeArmed: shallowRef(false),
    startKwamiVoice: async (first?: string) => { h.woke.push(first) }
  }
})

const { useKwamiWakeWord, __resetKwamiWakeWord } = await import('~/composables/kwami/useKwamiWakeWord')
const live = await import('~/kwami/voice/voiceLive')

const flush = async () => {
  for (let i = 0; i < 5; i++) await nextTick()
}

beforeEach(() => {
  __resetKwamiWakeWord()
  localStorage.removeItem('nexow-kwami-wake')
  live.kwamiVoiceLive.value = false
  h.handlers = null
  h.starts = 0
  h.stops = 0
  h.woke = []
})

describe('useKwamiWakeWord', () => {
  it('is off by default and arms on the toggle (a click)', async () => {
    const wake = useKwamiWakeWord()
    expect(wake.enabled.value).toBe(false)
    expect(wake.state.value).toBe('off')
    wake.setEnabled(true)
    await flush()
    expect(h.starts).toBe(1)
    expect(wake.state.value).toBe('armed')
    expect(live.kwamiWakeArmed.value).toBe(true)
  })

  it('a wake starts the voice session with what followed the name', async () => {
    const wake = useKwamiWakeWord()
    wake.setEnabled(true)
    await flush()
    h.handlers!.onWake({ rest: 'open settings' })
    await flush()
    expect(h.woke).toEqual(['open settings'])
    expect(live.kwamiWakeArmed.value).toBe(false)
  })

  it('stands down while a session is live and re-arms after', async () => {
    const wake = useKwamiWakeWord()
    wake.setEnabled(true)
    await flush()
    live.kwamiVoiceLive.value = true
    await flush()
    expect(wake.state.value).toBe('paused')
    expect(h.stops).toBeGreaterThan(0)
    live.kwamiVoiceLive.value = false
    await flush()
    expect(wake.state.value).toBe('armed')
    expect(h.starts).toBe(2)
  })

  it('turning it off stops listening', async () => {
    const wake = useKwamiWakeWord()
    wake.setEnabled(true)
    await flush()
    wake.setEnabled(false)
    await flush()
    expect(wake.state.value).toBe('off')
    expect(live.kwamiWakeArmed.value).toBe(false)
  })

  it('reports a blocked microphone', async () => {
    const wake = useKwamiWakeWord()
    wake.setEnabled(true)
    await flush()
    h.handlers!.onUnavailable('denied')
    expect(wake.state.value).toBe('denied')
  })
})
