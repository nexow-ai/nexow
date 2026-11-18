// Kwami in a Nexow call — a LiveKit agent (Node), dispatched BY NAME ("nexow-kwami-call") when a
// participant invites it (server/api/calls/[id]/kwami.post.ts). Job metadata:
// {callId, mode, invokerId}.
//
//   ears   one Realtime transcription socket per remote speaker (transcriber.ts) → finished
//          utterances → transcript batches to Nexow (batcher.ts) — every mode
//   brain  an utterance that addresses Kwami (wake.ts) is an ORDER: Nexow runs a Copilot turn AS
//          THE SPEAKER (server/api/calls/agent/order.post.ts) and returns the reply
//   mouth  `talk` mode: the reply is spoken into the call (speech.ts); `notes`/`silent`: it is
//          sent as a private data message to the speaker only, never spoken
//   meter  one POST a minute charges whoever invited Kwami; out of credits → leave
//   end    flush the transcript, ask Nexow for the summary, leave
//
// Modes change over the data channel (topic "kwami") and are re-read from Nexow every 30 s,
// which is the source of truth. This process holds no user data beyond the call, no model key
// except OpenAI's (ears + mouth), and never acts with more authority than the speaker has.
//
// Run: `bun src/agent.ts dev` (LiveKit Cloud Agents deploys the same entry). Env:
//   LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET   (the worker)
//   NEXOW_BASE_URL, NUXT_KWAMI_AGENT_SECRET              (Nexow's server)
//   OPENAI_API_KEY                                        (transcription + speech)

import { type JobContext, WorkerOptions, cli, defineAgent } from '@livekit/agents'
import { AudioFrame, AudioSource, AudioStream, LocalAudioTrack, RoomEvent, TrackKind, TrackPublishOptions, TrackSource, type RemoteParticipant, type RemoteTrack } from '@livekit/rtc-node'
import { fileURLToPath } from 'node:url'
import { SegmentBatcher } from './batcher'
import { NexowClient } from './nexow'
import { frames, synthesize } from './speech'
import { SAMPLE_RATE, Transcriber } from './transcriber'
import { greetingFor } from './greeting'
import { forSpeech, isAddressedToKwami, modeBehavior, type KwamiMode } from './wake'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const STATE_POLL_MS = 30_000
const ALONE_GRACE_MS = 30_000

export const AGENT_NAME = 'nexow-kwami-call'
const DATA_TOPIC = 'kwami'
const REPLY_TOPIC = 'kwami-reply'

function env(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is not set`)
  return v
}

export default defineAgent({
  entry: async (ctx: JobContext) => {
    await ctx.connect()
    const room = ctx.room
    const meta = JSON.parse(ctx.job.metadata || '{}') as { callId?: string, mode?: KwamiMode, invokerId?: string, locale?: string }
    const callId = meta.callId
    if (!callId) return ctx.shutdown('no_call')

    const nexow = new NexowClient(env('NEXOW_BASE_URL'), env('NUXT_KWAMI_AGENT_SECRET'))
    const openaiKey = env('OPENAI_API_KEY')

    // A call that is gone (404), or Nexow unreachable, is a clean exit — not a crash.
    let state: Awaited<ReturnType<NexowClient['state']>>
    try {
      state = await nexow.state(callId)
    } catch (err) {
      console.error('[kwami] cannot read call state, leaving', err instanceof Error ? err.message : err)
      return ctx.shutdown('state_unavailable')
    }
    if (!state.open || state.mode === 'off') return ctx.shutdown('not_invited')
    let mode: KwamiMode = state.mode
    let locale = meta.locale
    const names = new Map(state.participants.map((p) => [p.id, p.name]))
    const t0 = Date.now()
    let finished = false

    const batcher = new SegmentBatcher((batch) => nexow.transcript(callId, batch).then(() => undefined))
    batcher.start()

    // ── mouth ────────────────────────────────────────────────────────────────────────
    let source: AudioSource | null = null
    let lastKwamiSpokeAt: number | null = null
    let lastReplyTo: string | null = null

    async function ensureTrack(): Promise<AudioSource> {
      if (source) return source
      source = new AudioSource(SAMPLE_RATE, 1)
      const track = LocalAudioTrack.createAudioTrack('kwami', source)
      await room.localParticipant?.publishTrack(track, new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }))
      return source
    }

    async function speak(text: string): Promise<void> {
      const out = await ensureTrack()
      const pcm = await synthesize(openaiKey, text)
      for (const chunk of frames(pcm)) await out.captureFrame(new AudioFrame(chunk, SAMPLE_RATE, 1, chunk.length))
      await out.waitForPlayout()
    }

    function privately(to: string, text: string): void {
      const data = new TextEncoder().encode(JSON.stringify({ text }))
      void room.localParticipant?.publishData(data, { reliable: true, topic: REPLY_TOPIC, destination_identities: [to] })
    }

    // The hello: once per call, the first time Kwami is ready AND allowed to speak (talk mode).
    // Switching to talk later in the call greets then; notes / silent never do.
    let greeted = false
    function greet(): void {
      if (greeted || finished || !modeBehavior(mode).speaks) return
      greeted = true
      const text = greetingFor(locale)
      queue = queue.then(async () => {
        if (finished) return
        batcher.push({ isKwami: true, text, tOffsetMs: Date.now() - t0 })
        lastKwamiSpokeAt = Date.now()
        lastReplyTo = null
        await speak(text).catch((err) => console.error('[kwami] greeting', err))
      })
    }

    // ── orders (one at a time, in the order they were said) ───────────────────────────
    let queue: Promise<void> = Promise.resolve()
    function order(speakerId: string, text: string): void {
      queue = queue.then(async () => {
        if (finished) return
        try {
          const res = await nexow.order(callId!, speakerId, text)
          const how = modeBehavior(mode).replies
          if (!res.reply || how === 'none') return
          batcher.push({ isKwami: true, text: res.reply, tOffsetMs: Date.now() - t0 })
          if (how === 'voice') {
            lastKwamiSpokeAt = Date.now()
            lastReplyTo = speakerId
            await speak(forSpeech(res.reply))
          } else {
            privately(speakerId, res.reply)
          }
        } catch (err) {
          console.error('[kwami] order failed', err)
        }
      })
    }

    // ── ears ─────────────────────────────────────────────────────────────────────────
    const transcribers = new Map<string, Transcriber>()

    function listen(track: RemoteTrack, p: RemoteParticipant): void {
      if (track.kind !== TrackKind.KIND_AUDIO || !UUID_RE.test(p.identity) || transcribers.has(p.identity)) return
      const speakerId = p.identity
      const t = new Transcriber({
        apiKey: openaiKey,
        onError: (err) => console.error('[kwami] transcriber', err),
        onUtterance: (text) => {
          if (finished || !modeBehavior(mode).transcribes) return
          batcher.push({ speakerId, text, tOffsetMs: Date.now() - t0 })
          if (isAddressedToKwami({ text, speakerId, mode, lastKwamiSpokeAt, lastReplyTo, now: Date.now() })) order(speakerId, text)
        }
      })
      transcribers.set(speakerId, t)
      t.open()
      void (async () => {
        try {
          for await (const frame of new AudioStream(track, { sampleRate: SAMPLE_RATE, numChannels: 1 })) t.push(frame.data)
        } catch { /* track ended */ }
      })()
    }

    room.on(RoomEvent.TrackSubscribed, (track, _pub, p) => listen(track, p))
    for (const p of room.remoteParticipants.values()) {
      for (const pub of p.trackPublications.values()) if (pub.track) listen(pub.track, p)
    }

    // ── mode changes (data channel) ──────────────────────────────────────────────────
    room.on(RoomEvent.DataReceived, (payload, _p, _kind, topic) => {
      if (topic !== DATA_TOPIC) return
      try {
        const msg = JSON.parse(new TextDecoder().decode(payload)) as { mode?: KwamiMode, locale?: string }
        if (typeof msg.locale === 'string') locale = msg.locale
        if (msg.mode === 'off') void finish('sent_away')
        else if (msg.mode === 'talk' || msg.mode === 'notes' || msg.mode === 'silent') {
          mode = msg.mode
          greet()
        }
      } catch { /* ignore malformed */ }
    })

    // ── meter, state poll, alone-in-room ─────────────────────────────────────────────
    let minute = 0
    async function bill(): Promise<void> {
      try {
        const res = await nexow.billing(callId!, minute++)
        if (res.stop) {
          if (modeBehavior(mode).speaks) await speak('I have to leave now. There are not enough credits to stay.').catch(() => {})
          await finish(res.reason ?? 'no_credits')
        }
      } catch (err) { console.error('[kwami] billing', err) }
    }
    await bill()
    greet()
    const billTimer = setInterval(() => { void bill() }, 60_000)

    let aloneSince: number | null = null
    const pollTimer = setInterval(() => {
      void (async () => {
        try {
          state = await nexow.state(callId!)
          if (!state.open || state.mode === 'off') return void finish(state.open ? 'sent_away' : 'call_ended')
          mode = state.mode
          for (const p of state.participants) names.set(p.id, p.name)
        } catch (err) { console.error('[kwami] state', err) }
        const humans = [...room.remoteParticipants.values()].filter((p) => UUID_RE.test(p.identity)).length
        if (humans === 0) {
          aloneSince ??= Date.now()
          if (Date.now() - aloneSince > ALONE_GRACE_MS) void finish('alone')
        } else aloneSince = null
      })()
    }, STATE_POLL_MS)

    room.on(RoomEvent.Disconnected, () => { void finish('disconnected') })

    // ── end ──────────────────────────────────────────────────────────────────────────
    async function finish(reason: string): Promise<void> {
      if (finished) return
      finished = true
      clearInterval(billTimer)
      clearInterval(pollTimer)
      for (const t of transcribers.values()) t.close()
      await queue.catch(() => {})
      await batcher.stop().catch(() => {})
      await nexow.summary(callId!).catch((err) => console.error('[kwami] summary', err))
      ctx.shutdown(reason)
    }

    // Anything the framework tears down on its own still flushes what was said.
    ctx.addShutdownCallback(async () => {
      if (!finished) {
        finished = true
        clearInterval(billTimer)
        clearInterval(pollTimer)
        for (const t of transcribers.values()) t.close()
        await batcher.stop().catch(() => {})
        await nexow.summary(callId).catch(() => {})
      }
    })
  }
})

cli.runApp(new WorkerOptions({ agent: fileURLToPath(import.meta.url), agentName: AGENT_NAME }))
