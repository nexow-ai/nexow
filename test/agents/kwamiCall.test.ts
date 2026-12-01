// @vitest-environment node
//
// The pure parts of the Kwami call agent (agents/kwami-call): who is being addressed, what each
// mode may do, how transcript batches flush, and the client's auth + routes. The LiveKit glue
// (agent.ts) needs a LiveKit project and is exercised by hand — see the verification notes.
import { describe, expect, it, vi } from 'vitest'
import { FOLLOW_UP_MS, forSpeech, isAddressedToKwami, mentionsKwami, modeBehavior } from '../../agents/kwami-call/src/wake'
import { MAX_BATCH, SegmentBatcher } from '../../agents/kwami-call/src/batcher'
import { NexowApiError, NexowClient } from '../../agents/kwami-call/src/nexow'
import { frames } from '../../agents/kwami-call/src/speech'
import { GREETINGS, greetingFor, greetingLocale } from '../../agents/kwami-call/src/greeting'

const base = { speakerId: 'u1', mode: 'talk' as const, lastKwamiSpokeAt: null, lastReplyTo: null, now: 1_000_000 }

describe('wake', () => {
  it('hears the name however the transcriber spells it', () => {
    for (const t of ['Nexow, add a task', 'hey nexow', 'Kwami, add a task', 'hey kuami', 'ok Quami do it']) expect(mentionsKwami(t)).toBe(true)
    expect(mentionsKwami('we should ask Kwamin about it')).toBe(false)
    expect(mentionsKwami('nothing here')).toBe(false)
    expect(mentionsKwami('el nexo entre los dos mercados')).toBe(false)
  })

  it('needs the name, except for a quick follow-up from the same person in talk mode', () => {
    expect(isAddressedToKwami({ ...base, text: 'add a task' })).toBe(false)
    expect(isAddressedToKwami({ ...base, text: 'kwami add a task' })).toBe(true)
    const spoke = { lastKwamiSpokeAt: base.now - 5_000, lastReplyTo: 'u1' }
    expect(isAddressedToKwami({ ...base, ...spoke, text: 'and the second one too' })).toBe(true)
    expect(isAddressedToKwami({ ...base, ...spoke, speakerId: 'u2', text: 'and the second one too' })).toBe(false)
    expect(isAddressedToKwami({ ...base, lastKwamiSpokeAt: base.now - FOLLOW_UP_MS - 1, lastReplyTo: 'u1', text: 'and more' })).toBe(false)
    expect(isAddressedToKwami({ ...base, ...spoke, mode: 'notes', text: 'and the second one too' })).toBe(false)
  })

  it('never reacts when sent away', () => {
    expect(isAddressedToKwami({ ...base, mode: 'off', text: 'kwami hi' })).toBe(false)
  })

  it('only talk mode speaks; notes and silent answer privately; off does nothing', () => {
    expect(modeBehavior('talk')).toEqual({ speaks: true, transcribes: true, replies: 'voice' })
    expect(modeBehavior('notes').speaks).toBe(false)
    expect(modeBehavior('silent')).toEqual({ speaks: false, transcribes: true, replies: 'private' })
    expect(modeBehavior('off')).toEqual({ speaks: false, transcribes: false, replies: 'none' })
  })

  it('keeps spoken replies short and plain', () => {
    expect(forSpeech('**Done.** Added `task`.')).toBe('Done. Added task.')
    const long = 'Sentence one is here. '.repeat(100)
    const out = forSpeech(long, 300)
    expect(out.length).toBeLessThanOrEqual(300)
    expect(out.endsWith('.')).toBe(true)
  })
})

describe('SegmentBatcher', () => {
  it('flushes in batches no larger than the server cap, in order', async () => {
    const sent: number[][] = []
    const b = new SegmentBatcher(async (batch) => { sent.push(batch.map((s) => s.tOffsetMs)) })
    for (let i = 0; i < MAX_BATCH + 5; i++) b.push({ text: `t${i}`, tOffsetMs: i, speakerId: 'u1' })
    await b.stop()
    expect(sent.flat()).toEqual(Array.from({ length: MAX_BATCH + 5 }, (_, i) => i))
    expect(Math.max(...sent.map((x) => x.length))).toBeLessThanOrEqual(MAX_BATCH)
  })

  it('keeps the segments when a send fails and retries them next flush', async () => {
    let fail = true
    const sent: string[] = []
    const b = new SegmentBatcher(async (batch) => {
      if (fail) throw new Error('down')
      sent.push(...batch.map((s) => s.text))
    })
    b.push({ text: 'a', tOffsetMs: 1, speakerId: 'u1' })
    await b.flush()
    expect(b.size).toBe(1)
    fail = false
    await b.flush()
    expect(sent).toEqual(['a'])
    expect(b.size).toBe(0)
  })

  it('ignores empty text', async () => {
    const send = vi.fn(async () => {})
    const b = new SegmentBatcher(send)
    b.push({ text: '   ', tOffsetMs: 0 })
    await b.stop()
    expect(send).not.toHaveBeenCalled()
  })
})

describe('NexowClient', () => {
  it('sends the shared secret and maps failures', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ reply: 'ok', status: 'done' }), { status: 200 }))
    const c = new NexowClient('https://nexow.test/', 's3cret', fetchMock as unknown as typeof fetch)
    expect(await c.order('call', 'u1', 'kwami hi')).toEqual({ reply: 'ok', status: 'done' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string>, body: string }]
    expect(url).toBe('https://nexow.test/api/calls/agent/order')
    expect(init.headers['x-nexow-agent-secret']).toBe('s3cret')
    expect(JSON.parse(init.body)).toEqual({ callId: 'call', speakerId: 'u1', text: 'kwami hi' })

    const bad = new NexowClient('https://nexow.test', 'x', (async () => new Response('', { status: 409 })) as unknown as typeof fetch)
    await expect(bad.state('c')).rejects.toBeInstanceOf(NexowApiError)
  })
})

describe('speech frames', () => {
  it('splits PCM into whole 10 ms frames, padding the tail', () => {
    const out = [...frames(new Int16Array(500))]
    expect(out.map((f) => f.length)).toEqual([240, 240, 240])
  })
})

describe('greeting', () => {
  it('speaks in the inviter\'s language, with a base-language match and an English fallback', () => {
    expect(greetingFor('es')).toBe(GREETINGS.es)
    expect(greetingLocale('pt-BR')).toBe('pt')
    expect(greetingLocale('ZH_cn')).toBe('zh')
    expect(greetingFor('xx')).toBe(GREETINGS.en)
    expect(greetingFor(undefined)).toBe(GREETINGS.en)
  })

  it('has a hello for every language Nexow ships', () => {
    for (const l of ['en', 'es', 'pt', 'fr', 'de', 'zh', 'ja']) expect(GREETINGS[l]).toBeTruthy()
  })
})
