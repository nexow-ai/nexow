// The live speech connections behind a Kwami voice session — browser-only.
//
// Two engines behind one small interface (VoiceConnection), so the session logic in
// useKwamiVoice never knows which one it is driving:
//
//   realtime  an OpenAI Realtime session over WebRTC (see ./realtime.ts for the protocol).
//             Platform mode connects with a short-lived secret the server minted, already
//             carrying the session config; private mode connects with the user's own key
//             and sends the config INLINE with the SDP offer (multipart `sdp` + `session`),
//             so the session never runs on the default config — which WOULD answer on its
//             own — for even a moment.
//   browser   SpeechRecognition + speechSynthesis. No key, no cost, OS-dependent quality.
//             speechSynthesis has no echo cancellation, so the ear is closed while Kwami
//             speaks (no barge-in) and its voice has no audio stream — a synthetic envelope
//             stream stands in so the avatar still moves while it talks.

import type { VoiceEngineId } from './engines'
import type { VoiceErrorCode } from './voiceMachine'
import {
  isBenignRealtimeError,
  pressEndEvent,
  pressStartEvent,
  readRealtimeEvent,
  REALTIME_CALLS_URL,
  REALTIME_EVENTS_CHANNEL,
  createSilenceTracker,
  speakEvent,
  forgetItemEvent
} from './realtime'

export interface VoiceConnectionHandlers {
  onReady(): void
  onSpeechStart(): void
  onSpeechStop(): void
  /** Words heard so far: an increment, or (`replace`) the whole interim line. */
  onTranscriptDelta(delta: string, replace?: boolean): void
  onTranscript(text: string): void
  /** A chunk finished GENERATING (its audio may still be playing). */
  onChunkDone(chunkId: string | null, status: string): void
  onAudioStart(): void
  onAudioStop(): void
  /** Kwami's voice as a stream (the avatar listens to it). */
  onRemoteStream(stream: MediaStream): void
  onError(code: VoiceErrorCode, detail?: string): void
}

export interface VoiceConnection {
  readonly engine: VoiceEngineId
  speak(chunkId: string, text: string): void
  /** Stop speaking now and drop what is buffered. */
  silence(): void
  pressStart(): void
  pressEnd(): void
  setMuted(muted: boolean): void
  close(): void
}

// ─────────────────────────────── realtime (WebRTC) ───────────────────────────────

export interface RealtimeConnectOptions {
  /** A minted client secret (platform) or the user's own API key (private). */
  token: string
  /** Private mode (a plain API key): the session config, sent with the offer. */
  session?: Record<string, unknown>
  mic: MediaStream
  handlers: VoiceConnectionHandlers
  engine: VoiceEngineId
}

const CONNECT_TIMEOUT_MS = 15_000

export async function openRealtimeConnection(o: RealtimeConnectOptions): Promise<VoiceConnection> {
  const h = o.handlers
  const pc = new RTCPeerConnection()
  const audioEl = document.createElement('audio')
  audioEl.autoplay = true
  let closed = false
  const micTrack = o.mic.getAudioTracks()[0]
  if (!micTrack) throw new Error('micMissing')
  let userMuted = false
  const applyMic = () => {
    micTrack.enabled = !userMuted
  }
  applyMic()

  pc.ontrack = (e) => {
    const stream = e.streams[0] ?? new MediaStream([e.track])
    audioEl.srcObject = stream
    void audioEl.play().catch(() => {})
    h.onRemoteStream(stream)
  }
  pc.addTrack(micTrack, o.mic)
  const dc = pc.createDataChannel(REALTIME_EVENTS_CHANNEL)

  const send = (ev: Record<string, unknown>) => {
    if (dc.readyState === 'open') dc.send(JSON.stringify(ev))
  }
  // Talking over Kwami must stop a chunk even if it hadn't started yet (createSilenceTracker).
  const silences = createSilenceTracker()

  dc.onmessage = (msg) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(String(msg.data))
    } catch {
      return
    }
    const guard = silences.onServerEvent(parsed)
    for (const ev of guard.send) send(ev)
    if (guard.suppress) return
    const sig = readRealtimeEvent(parsed)
    if (!sig) return
    switch (sig.kind) {
      case 'ready':
        if ((parsed as { type?: string }).type === 'session.created') h.onReady()
        return
      case 'speechStarted':
        return h.onSpeechStart()
      case 'speechStopped':
        return h.onSpeechStop()
      case 'transcriptDelta':
        return h.onTranscriptDelta(sig.delta)
      case 'transcript':
        // Nothing reads the session's own context — keep it empty.
        if (sig.itemId) send(forgetItemEvent(sig.itemId))
        return h.onTranscript(sig.text)
      case 'transcriptFailed':
        return h.onTranscript('')
      case 'responseDone':
        return h.onChunkDone(sig.chunkId, sig.status)
      case 'audioStarted':
        return h.onAudioStart()
      case 'audioStopped':
        return h.onAudioStop()
      case 'error':
        if (isBenignRealtimeError(sig.code)) return
        console.warn('[kwami-voice] realtime error', sig.code, sig.message)
        return h.onError(/insufficient|quota|billing/i.test(sig.code) ? 'noCredits' : 'unknown', sig.message)
    }
  }
  pc.onconnectionstatechange = () => {
    if (closed) return
    if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected' || pc.connectionState === 'closed') {
      h.onError('unknown', `connection ${pc.connectionState}`)
    }
  }

  const offer = await pc.createOffer()
  await pc.setLocalDescription(offer)
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), CONNECT_TIMEOUT_MS)
  let answer: string
  try {
    let body: BodyInit = offer.sdp ?? ''
    const headers: Record<string, string> = { Authorization: `Bearer ${o.token}` }
    if (o.session) {
      const form = new FormData()
      form.set('sdp', offer.sdp ?? '')
      form.set('session', JSON.stringify(o.session))
      body = form
    } else {
      headers['Content-Type'] = 'application/sdp'
    }
    const res = await fetch(REALTIME_CALLS_URL, { method: 'POST', body, headers, signal: ctl.signal })
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200)
      throw new Error(`realtime ${res.status} ${detail}`)
    }
    answer = await res.text()
  } catch (err) {
    pc.close()
    throw err
  } finally {
    clearTimeout(timer)
  }
  await pc.setRemoteDescription({ type: 'answer', sdp: answer })

  return {
    engine: o.engine,
    speak(chunkId, text) {
      silences.sent(chunkId)
      send(speakEvent(chunkId, text))
    },
    silence() {
      for (const ev of silences.silence()) send(ev)
    },
    pressStart() {
      send(pressStartEvent())
    },
    pressEnd() {
      send(pressEndEvent())
    },
    setMuted(muted) {
      userMuted = muted
      applyMic()
    },
    close() {
      if (closed) return
      closed = true
      try {
        dc.close()
      } catch {}
      pc.getSenders().forEach((s) => s.track?.stop())
      pc.close()
      audioEl.srcObject = null
    }
  }
}

// ─────────────────────────────── ElevenLabs mouth ───────────────────────────────
//
// An ElevenLabs voice on the platform engine: the realtime session stays as the ears
// (it never speaks: `speak` is never called on it, and its turn detection never
// answers), each chunk is read by /api/copilot/voice/speak and played here, in order.
// A chunk is "done" once its audio has arrived, as a realtime chunk is once generated,
// so the session fetches the next one while this one plays.

export interface ElevenMouthOptions {
  voice: string
  /** Applied as playbackRate (pitch kept): ElevenLabs v4 ignores a speed. */
  speed: number
  handlers: VoiceConnectionHandlers
  /** Reads one chunk aloud (the server route); rejects with `statusCode` on an HTTP error. */
  speakChunk(chunk: { chunkId: string, voice: string, text: string }, signal: AbortSignal): Promise<Blob>
}

export async function withElevenMouth(openEars: (h: VoiceConnectionHandlers) => Promise<VoiceConnection>, o: ElevenMouthOptions): Promise<VoiceConnection> {
  const h = o.handlers
  const el = document.createElement('audio')
  el.preservesPitch = true
  el.defaultPlaybackRate = o.speed
  // Through Web Audio, so the avatar gets the voice as a stream like any other engine's.
  const ctx = new AudioContext()
  const dest = ctx.createMediaStreamDestination()
  const source = ctx.createMediaElementSource(el)
  source.connect(ctx.destination)
  source.connect(dest)

  let ears: VoiceConnection
  try {
    ears = await openEars({ ...h, onRemoteStream() {}, onAudioStart() {}, onAudioStop() {}, onChunkDone() {} })
  } catch (err) {
    void ctx.close().catch(() => {})
    throw err
  }
  h.onRemoteStream(dest.stream)

  /** Bumped by silence/close: audio of an older chunk that arrives late is dropped. */
  let gen = 0
  let ctl = new AbortController()
  const ready: string[] = []
  let playing = false
  let closed = false

  const drop = (url: string) => {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url)
  }
  const playNext = () => {
    const url = ready.shift()
    if (!url) {
      if (playing) {
        playing = false
        h.onAudioStop()
      }
      return
    }
    el.src = url
    el.playbackRate = o.speed
    if (!playing) {
      playing = true
      h.onAudioStart()
    }
    void ctx.resume().catch(() => {})
    el.play().catch(() => {
      drop(url)
      playNext()
    })
  }
  el.onended = el.onerror = () => {
    drop(el.src)
    playNext()
  }
  const stop = () => {
    gen++
    ctl.abort()
    ctl = new AbortController()
    ready.splice(0).forEach(drop)
    el.pause()
    drop(el.src)
    playing = false
  }

  return {
    engine: ears.engine,
    speak(chunkId, text) {
      const mine = gen
      o.speakChunk({ chunkId, voice: o.voice, text }, ctl.signal).then(
        (blob) => {
          if (mine !== gen || closed) return
          ready.push(URL.createObjectURL(blob))
          h.onChunkDone(chunkId, 'completed')
          if (!playing) playNext()
        },
        (err: { statusCode?: number, status?: number, message?: string }) => {
          if (mine !== gen || closed) return
          if ((err?.statusCode ?? err?.status) === 402) return h.onError('noCredits')
          console.warn('[kwami-voice] eleven chunk failed', err?.message ?? err)
          h.onChunkDone(chunkId, 'failed')
        }
      )
    },
    silence: stop,
    pressStart: () => ears.pressStart(),
    pressEnd: () => ears.pressEnd(),
    setMuted: (muted) => ears.setMuted(muted),
    close() {
      if (closed) return
      closed = true
      stop()
      ears.close()
      void ctx.close().catch(() => {})
    }
  }
}

// ─────────────────────────────── browser speech ───────────────────────────────

interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: { resultIndex: number, results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onspeechstart: (() => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

type RecognitionCtor = new () => SpeechRecognitionLike

export function browserSpeechSupport(): { stt: boolean, tts: boolean } {
  if (typeof window === 'undefined') return { stt: false, tts: false }
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor, webkitSpeechRecognition?: RecognitionCtor }
  return { stt: !!(w.SpeechRecognition ?? w.webkitSpeechRecognition), tts: 'speechSynthesis' in window }
}

export interface BrowserConnectOptions {
  /** BCP-47 tag for recognition and the default voice. */
  lang: string
  voiceURI: string
  speed: number
  handlers: VoiceConnectionHandlers
}

export function openBrowserConnection(o: BrowserConnectOptions): VoiceConnection {
  const h = o.handlers
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor, webkitSpeechRecognition?: RecognitionCtor }
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition
  if (!Ctor || !('speechSynthesis' in window)) throw new Error('unsupported')
  const synth = window.speechSynthesis
  let closed = false
  let muted = false
  let speaking = 0
  let hearing = false

  // The avatar needs a stream to move with: a quiet noise source whose gain follows the
  // utterance (word boundaries pulse it). Never reaches the speakers.
  const ctx = new AudioContext()
  const dest = ctx.createMediaStreamDestination()
  const noise = ctx.createBufferSource()
  const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate)
  const data = buf.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
  noise.buffer = buf
  noise.loop = true
  const band = ctx.createBiquadFilter()
  band.type = 'bandpass'
  band.frequency.value = 900
  band.Q.value = 0.8
  const gain = ctx.createGain()
  gain.gain.value = 0
  noise.connect(band).connect(gain).connect(dest)
  noise.start()
  h.onRemoteStream(dest.stream)
  let pulseTimer: ReturnType<typeof setInterval> | null = null
  const envelope = (on: boolean) => {
    if (pulseTimer) clearInterval(pulseTimer)
    pulseTimer = null
    if (!on) {
      gain.gain.setTargetAtTime(0, ctx.currentTime, 0.05)
      return
    }
    // A syllable-ish wobble while the OS speaks (boundary events are sparse and
    // missing on some voices).
    pulseTimer = setInterval(() => {
      gain.gain.setTargetAtTime(0.25 + Math.random() * 0.55, ctx.currentTime, 0.04)
    }, 90)
  }

  const rec = new Ctor()
  rec.lang = o.lang
  rec.continuous = true
  rec.interimResults = true
  rec.onspeechstart = () => {
    if (speaking || muted) return
    hearing = true
    h.onSpeechStart()
  }
  rec.onresult = (e) => {
    if (speaking || muted) return
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]!
      const text = r[0]?.transcript ?? ''
      if (r.isFinal) {
        if (!hearing) h.onSpeechStart()
        hearing = false
        h.onSpeechStop()
        h.onTranscript(text.trim())
      } else {
        if (!hearing) {
          hearing = true
          h.onSpeechStart()
        }
        h.onTranscriptDelta(text, true)
      }
    }
  }
  rec.onerror = (e) => {
    if (e.error === 'no-speech' || e.error === 'aborted') return
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') return h.onError('micDenied')
    console.warn('[kwami-voice] recognition error', e.error)
  }
  // Recognition ends itself after silence or a network blip — restart while live.
  rec.onend = () => {
    if (!closed && !muted && !speaking) {
      try {
        rec.start()
      } catch {}
    }
  }
  try {
    rec.start()
  } catch {}
  queueMicrotask(() => h.onReady())

  const pickVoice = (): SpeechSynthesisVoice | null => {
    const voices = synth.getVoices()
    return voices.find((v) => v.voiceURI === o.voiceURI) ?? voices.find((v) => v.lang.toLowerCase().startsWith(o.lang.slice(0, 2).toLowerCase())) ?? null
  }

  return {
    engine: 'browser',
    speak(chunkId, text) {
      const u = new SpeechSynthesisUtterance(text)
      const v = pickVoice()
      if (v) u.voice = v
      u.lang = v?.lang ?? o.lang
      u.rate = o.speed
      u.onstart = () => {
        speaking++
        // Close the ear: the OS voice would be transcribed as the user.
        try {
          rec.abort()
        } catch {}
        envelope(true)
        h.onAudioStart()
      }
      const done = (status: string) => () => {
        speaking = Math.max(0, speaking - 1)
        h.onChunkDone(chunkId, status)
        if (!speaking && !synth.pending) {
          envelope(false)
          h.onAudioStop()
          if (!closed && !muted) {
            try {
              rec.start()
            } catch {}
          }
        }
      }
      u.onend = done('completed')
      u.onerror = done('cancelled')
      synth.speak(u)
    },
    silence() {
      synth.cancel()
    },
    pressStart() {},
    pressEnd() {},
    setMuted(m) {
      muted = m
      if (m) {
        try {
          rec.abort()
        } catch {}
      } else if (!speaking) {
        try {
          rec.start()
        } catch {}
      }
    },
    close() {
      if (closed) return
      closed = true
      synth.cancel()
      envelope(false)
      try {
        rec.abort()
      } catch {}
      try {
        noise.stop()
      } catch {}
      void ctx.close().catch(() => {})
    }
  }
}
