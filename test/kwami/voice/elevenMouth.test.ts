// @vitest-environment happy-dom
//
// withElevenMouth: the realtime ears stay, ElevenLabs reads. What must hold: chunks play in
// the order they were asked for, a chunk is "done" once its audio arrived (so the next is
// fetched while it plays), audio that lands after a silence is dropped, a 402 hangs up,
// and the ears never surface their own (silent) voice.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { withElevenMouth, type VoiceConnection, type VoiceConnectionHandlers } from '~/kwami/voice/connections'

class FakeAudioContext {
  destination = {}
  createMediaStreamDestination() {
    return { stream: { id: 'eleven-out' } }
  }
  createMediaElementSource() {
    return { connect: vi.fn() }
  }
  resume() {
    return Promise.resolve()
  }
  close() {
    return Promise.resolve()
  }
}

function handlers() {
  const log: string[] = []
  const h: VoiceConnectionHandlers = {
    onReady: () => log.push('ready'),
    onSpeechStart: () => {},
    onSpeechStop: () => {},
    onTranscriptDelta: () => {},
    onTranscript: () => {},
    onChunkDone: (id, status) => log.push(`done:${id}:${status}`),
    onAudioStart: () => log.push('audio:on'),
    onAudioStop: () => log.push('audio:off'),
    onRemoteStream: (s) => log.push(`stream:${(s as unknown as { id: string }).id}`),
    onError: (code) => log.push(`error:${code}`)
  }
  return { h, log }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

let el: HTMLAudioElement
let played: string[]
beforeEach(() => {
  vi.stubGlobal('AudioContext', FakeAudioContext)
  let n = 0
  URL.createObjectURL = vi.fn(() => `blob:chunk-${++n}`)
  URL.revokeObjectURL = vi.fn()
  played = []
  const create = Document.prototype.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const node = create(tag)
    if (tag === 'audio') {
      el = node as HTMLAudioElement
      el.play = vi.fn(async () => {
        played.push(el.src)
      })
      el.pause = vi.fn()
    }
    return node
  }) as typeof document.createElement)
})

async function open(speakChunk: (c: { chunkId: string }) => Promise<Blob>) {
  const { h, log } = handlers()
  let earsHandlers: VoiceConnectionHandlers | null = null
  const ears = { engine: 'platform', speak: vi.fn(), silence: vi.fn(), pressStart: vi.fn(), pressEnd: vi.fn(), setMuted: vi.fn(), close: vi.fn() } satisfies VoiceConnection
  const conn = await withElevenMouth(
    async (eh) => {
      earsHandlers = eh
      return ears
    },
    { voice: '7ilYbYb99yBZGMUUKSaf', speed: 1.2, handlers: h, speakChunk }
  )
  return { conn, log, ears, earsHandlers: earsHandlers! }
}

describe('withElevenMouth', () => {
  it('plays chunks in order and calls a chunk done once its audio is in', async () => {
    const { conn, log, ears, earsHandlers } = await open(async () => new Blob(['mp3']))
    // The ears' own voice and chunk events never reach the session.
    earsHandlers.onRemoteStream({ id: 'openai' } as unknown as MediaStream)
    earsHandlers.onAudioStart()
    expect(log).toEqual(['stream:eleven-out'])

    conn.speak('k1', 'Hola.')
    await tick()
    expect(log).toEqual(['stream:eleven-out', 'done:k1:completed', 'audio:on'])
    expect(el.playbackRate).toBe(1.2)
    conn.speak('k2', '¿Qué tal?')
    await tick()
    expect(played).toEqual(['blob:chunk-1'])
    el.onended!(new Event('ended'))
    expect(played).toEqual(['blob:chunk-1', 'blob:chunk-2'])
    el.onended!(new Event('ended'))
    expect(log.slice(-2)).toEqual(['done:k2:completed', 'audio:off'])
    expect(ears.speak).not.toHaveBeenCalled()
  })

  it('drops audio that arrives after a silence', async () => {
    let resolve!: (b: Blob) => void
    const { conn, log } = await open(() => new Promise<Blob>((r) => { resolve = r }))
    conn.speak('k1', 'Hola.')
    conn.silence()
    resolve(new Blob(['late']))
    await tick()
    expect(log).toEqual(['stream:eleven-out'])
    expect(played).toEqual([])
  })

  it('hangs up on a 402 and skips a chunk that failed otherwise', async () => {
    const { conn, log } = await open(async (c) => {
      throw Object.assign(new Error('x'), { statusCode: c.chunkId === 'k1' ? 500 : 402 })
    })
    conn.speak('k1', 'a')
    conn.speak('k2', 'b')
    await tick()
    expect(log).toEqual(['stream:eleven-out', 'done:k1:failed', 'error:noCredits'])
  })

  it('passes the ear controls through and closes both', async () => {
    const { conn, ears } = await open(async () => new Blob(['mp3']))
    conn.setMuted(true)
    conn.pressStart()
    conn.close()
    expect(ears.setMuted).toHaveBeenCalledWith(true)
    expect(ears.pressStart).toHaveBeenCalled()
    expect(ears.close).toHaveBeenCalled()
  })
})
