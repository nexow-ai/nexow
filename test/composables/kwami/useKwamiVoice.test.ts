// useKwamiVoice as a hands-free controller of the app. The connection is faked (the
// handlers it would drive are captured and called by hand); the Copilot is faked too.
// What has to hold:
//   * closing the Copilot panel does NOT end the session (other panels close it);
//   * simple commands run on the device and never reach the Copilot;
//   * other words become a turn in Kwami's OWN conversation, never taking the
//     composer's attachments;
//   * a Copilot confirmation is read back and answered by a spoken yes — but never by
//     anything said while (or right after) Kwami was reading it;
//   * a widget's confirmation stays click-only.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, computed } from 'vue'
import type { VoiceConnectionHandlers } from '~/kwami/voice/connections'

const h = vi.hoisted(() => ({
  handlers: null as VoiceConnectionHandlers | null,
  spoken: [] as Array<{ id: string, text: string }>,
  sends: [] as Array<{ text: string, opts: Record<string, unknown> }>,
  openSurface: [] as unknown[],
  stops: [] as unknown[]
}))

vi.mock('~/kwami/voice/connections', () => ({
  browserSpeechSupport: () => ({ stt: true, tts: true }),
  openRealtimeConnection: vi.fn(),
  openBrowserConnection: (o: { handlers: VoiceConnectionHandlers }) => {
    h.handlers = o.handlers
    return {
      engine: 'browser',
      speak: (id: string, text: string) => h.spoken.push({ id, text }),
      silence: vi.fn(),
      pressStart: vi.fn(),
      pressEnd: vi.fn(),
      setMuted: vi.fn(),
      close: vi.fn()
    }
  }
}))

vi.mock('~/composables/copilot/useCopilot', () => {
  const messages = ref<unknown[]>([])
  const activeId = ref<string | null>('thread-on-screen')
  return {
    useCopilot: () => ({
      messages,
      activeId,
      isStreaming: computed(() => false),
      isRunning: () => false,
      messagesOf: () => [],
      compactIfFull: async () => {},
      stop: (id?: string) => h.stops.push(id),
      send: async (text: string, opts: Record<string, unknown>) => {
        h.sends.push({ text, opts })
        ;(opts.onBound as ((b: { conversationId: string, assistantId: string }) => void) | undefined)?.({ conversationId: (opts.conversationId as string) ?? 'new-thread', assistantId: 'a1' })
        return true
      }
    })
  }
})

vi.mock('~/composables/copilot/useCopilotAppDeps', () => ({
  useCopilotAppDeps: () => ({
    buildAppDeps: () => ({
      tree: () => ({ workspaces: [{ id: 'w1', name: 'Main', screens: [{ id: 's1', name: 'Overview' }, { id: 's2', name: 'Forex' }] }], activeWorkspaceId: 'w1', activeScreenId: 's1' }),
      openSurface: async (...args: unknown[]) => { h.openSurface.push(args) },
      closeSurface: () => {},
      goToScreen: async () => {},
      applySettings: async () => 'ok'
    }),
    snapshot: () => ({})
  }),
  recordVoiceAction: () => {}
}))

vi.mock('~/composables/codegen/useApiKey', () => ({
  useApiKey: () => ({ mode: ref('private') })
}))

const { useKwamiVoice, endKwamiVoice } = await import('~/composables/kwami/useKwamiVoice')
const { useOrderConfirm } = await import('~/composables/widgets/useOrderConfirm')

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

async function startLive() {
  const voice = useKwamiVoice()
  await voice.start()
  h.handlers!.onReady()
  return voice
}

function say(text: string) {
  h.handlers!.onSpeechStart()
  h.handlers!.onSpeechStop()
  h.handlers!.onTranscript(text)
}

/** Let Kwami finish speaking everything it queued. */
function finishSpeaking() {
  for (let i = 0; i < 10; i++) {
    const last = h.spoken.at(-1)
    if (!last) break
    h.handlers!.onChunkDone(last.id, 'completed')
  }
  h.handlers!.onAudioStop()
}

let unhost: (() => void) | undefined

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  h.handlers = null
  h.spoken = []
  h.sends = []
  h.openSurface = []
  h.stops = []
  unhost = useOrderConfirm().registerConfirmHost()
})

afterEach(() => {
  endKwamiVoice()
  const q = useOrderConfirm()
  while (q.current.value) q.resolveCurrent(false)
  unhost?.()
  vi.useRealTimers()
})

describe('useKwamiVoice — the session', () => {
  it('survives the Copilot panel closing', async () => {
    const voice = await startLive()
    const { copilotOpen } = useCopilotPanel()
    copilotOpen.value = true
    await flush()
    copilotOpen.value = false
    await flush()
    expect(voice.active.value).toBe(true)
  })
})

describe('useKwamiVoice — woken by name', () => {
  it('acts on what followed "Hey Kwami" as soon as the session is ready', async () => {
    const voice = useKwamiVoice()
    await voice.start({ firstUtterance: 'open settings' })
    expect(h.openSurface).toEqual([])
    h.handlers!.onReady()
    await flush()
    expect(h.openSurface).toEqual([['settings', {}]])
  })
})

describe('useKwamiVoice — what it does with words', () => {
  it('runs a simple command on the device without the Copilot', async () => {
    await startLive()
    say('open settings')
    await flush()
    expect(h.openSurface).toEqual([['settings', {}]])
    expect(h.sends).toEqual([])
  })

  it('sends anything else into its own thread, never with the composer\'s attachments', async () => {
    const voice = await startLive()
    say('how is bitcoin doing today')
    await flush()
    expect(h.sends).toHaveLength(1)
    expect(h.sends[0]!.opts).toMatchObject({ via: 'voice', conversationId: 'thread-on-screen', takePending: false })
    expect(voice.conversationId.value).toBe('thread-on-screen')
  })
})

describe('useKwamiVoice — spoken confirmations', () => {
  it('declines the old draft and dispatches an idle spoken revision for a new confirmation',async()=>{
    await startLive()
    const confirm=useOrderConfirm()
    const answer=confirm.requestOrderConfirm({kind:'copilotAction',title:'Send to Alice',detail:'old text',origin:'copilot',voiceConfirmable:true})
    await flush()
    say('oui mais change le message pour demain')
    await flush()
    await expect(answer).resolves.toBe(false)
    expect(h.sends).toHaveLength(1)
    expect(h.sends[0]!.text).toContain('Ask for confirmation of the revised message before sending')
    expect(h.sends[0]!.text).toContain('change le message pour demain')
  })
  it('a French no interrupts the read-back and declines the request immediately', async () => {
    await startLive()
    const confirm=useOrderConfirm()
    const answer=confirm.requestOrderConfirm({kind:'copilotAction',title:'Send to Alice',origin:'copilot',voiceConfirmable:true})
    await flush()
    say('non')
    await flush()
    await expect(answer).resolves.toBe(false)
    expect(h.sends).toEqual([])
  })

  it('stops long speech without stopping the current operation', async () => {
    const voice=await startLive()
    h.handlers!.onAudioStart()
    expect(voice.state.value.speaking).toBe(true)
    vi.advanceTimersByTime(60_001)
    expect(voice.state.value.speaking).toBe(false)
    expect(h.stops).toEqual([])
  })

  it('reads a Copilot confirmation back and takes a spoken yes after it', async () => {
    await startLive()
    const confirm = useOrderConfirm()
    const answer = confirm.requestOrderConfirm({ kind: 'copilotAction', title: 'Send a message to @ana', detail: 'see you at 5', origin: 'copilot', voiceConfirmable: true })
    await flush()
    expect(h.spoken.at(-1)!.text).toMatch(/Send a message to @ana/)
    expect(confirm.voiceListening.value).toBe(true)

    finishSpeaking()
    vi.advanceTimersByTime(1_000)
    say('yes')
    await flush()
    await expect(answer).resolves.toBe(true)
    expect(h.sends).toEqual([])
  })

  it('asks again when a yes came a beat too early, then takes the next one', async () => {
    await startLive()
    const confirm = useOrderConfirm()
    const answer = confirm.requestOrderConfirm({ kind: 'copilotAction', title: 'Send a message to @ana', origin: 'copilot', voiceConfirmable: true })
    await flush()
    // The yes starts right as the read-back ends: dropped, and asked again.
    h.handlers!.onSpeechStart()
    finishSpeaking()
    h.handlers!.onSpeechStop()
    h.handlers!.onTranscript('yes')
    await flush()
    expect(h.spoken.at(-1)!.text).toBe("I didn't catch that. Please say yes or no again.")
    finishSpeaking()
    vi.advanceTimersByTime(1_000)
    say('yes')
    await flush()
    await expect(answer).resolves.toBe(true)
  })

  it('holds a new request said while a question is open, and sends it after', async () => {
    await startLive()
    const confirm = useOrderConfirm()
    const answer = confirm.requestOrderConfirm({ kind: 'copilotAction', title: 'Send a message to @ana', origin: 'copilot', voiceConfirmable: true })
    await flush()
    finishSpeaking()
    vi.advanceTimersByTime(1_000)
    say('buy a thousand units of euro dollar')
    await flush()
    expect(h.spoken.at(-1)!.text).toMatch(/First, please say yes or no/)
    expect(h.sends).toEqual([])
    finishSpeaking()
    vi.advanceTimersByTime(1_000)
    say('yes')
    await flush()
    await expect(answer).resolves.toBe(true)
    expect(h.sends.map((s) => s.text)).toEqual(['buy a thousand units of euro dollar'])
  })

  it('never takes a yes said over the read-back', async () => {
    await startLive()
    const confirm = useOrderConfirm()
    let settled: boolean | null = null
    void confirm.requestOrderConfirm({ kind: 'copilotAction', title: 'Delete the workspace Crypto', origin: 'copilot', voiceConfirmable: true }).then((v) => { settled = v })
    await flush()
    say('yes') // the read-back is still playing
    await flush()
    expect(settled).toBeNull()
    expect(h.sends).toEqual([])
  })

  it('leaves a widget\'s request to the screen', async () => {
    await startLive()
    const confirm = useOrderConfirm()
    let settled: boolean | null = null
    void confirm.requestOrderConfirm({ kind: 'walletAddress', widgetTitle: 'Tip jar' }).then((v) => { settled = v })
    await flush()
    expect(h.spoken.at(-1)?.text).toBe('A widget is asking for your approval on screen.')
    finishSpeaking()
    vi.advanceTimersByTime(1_000)
    say('yes')
    await flush()
    expect(settled).toBeNull()
    confirm.resolveCurrent(false)
  })
})
