// The Kwami voice session — talk to the Copilot, hear it answer.
//
// ONE session per app (a module-level singleton, like the Copilot's session registry):
// it must outlive the Kwami tab, which unmounts the moment you switch to Chat, and the
// chat's voice bar drives the same session. Nothing here is rendered; KwamiStage and the
// voice bar read it.
//
// The loop:
//   ears   the connection (./connections) hears an utterance and transcribes it;
//   brain  the transcript goes to the Copilot as a normal turn (`via: 'voice'`, the
//          spoken-turn addendum + Kwami's soul, optionally the quick model) — it lands in
//          the active conversation like any typed message, with every tool and every
//          confirmation the Copilot has;
//   mouth  the answer's text is followed as it streams (live or mirrored from another
//          device) and cut into speakable chunks (~/kwami/voice/speech), which the
//          connection reads aloud one after another.
//
// Talking over Kwami stops the speech at once (barge-in). If the turn is still running,
// what you said is HELD and sent when it settles — a cough never cancels a widget build.
// Interrupt (the button, Esc) stops the speech AND the turn.
//
// Billing (platform engine): the server charges the first minutes when it mints the
// session; this ticks once a minute for the rest and hangs up on a 402. A session left
// silent for VOICE_IDLE_END_MS ends itself — an open mic should not cost credits forever.

import { shallowRef, ref, computed, watch, effectScope, getCurrentInstance } from 'vue'
import { VOICE_MAX_SESSION_MINUTES } from '~/codegen/credits'
import { useApiKey } from '~/composables/codegen/useApiKey'
import { useCopilot } from '~/composables/copilot/useCopilot'
import { useKwamiVoiceSettings } from '~/composables/kwami/useKwamiVoiceSettings'
import { isCloudMode } from '~/sync/mode'
import { notify } from '~/utils/notify'
import type { CopilotEvent, CopilotMessage } from '~/copilot/copilotTypes'
import { browserSpeechSupport, openBrowserConnection, openRealtimeConnection, type VoiceConnection, type VoiceConnectionHandlers } from '~/kwami/voice/connections'
import { pickVoiceEngine, type VoiceEngineId } from '~/kwami/voice/engines'
import { realtimeSessionConfig } from '~/kwami/voice/realtime'
import { soulAddendum, soulTtsStyle } from '~/kwami/voice/soul'
import { createSpeechChunker, textDelta, type SpeechChunker } from '~/kwami/voice/speech'
import { INITIAL_VOICE_STATE, voicePhase, voiceReducer, type VoiceAction, type VoiceErrorCode, type VoiceState } from '~/kwami/voice/voiceMachine'
import { pushTiming, summarizeTimings, turnTiming, type VoiceTurnMarks, type VoiceTurnTiming } from '~/kwami/voice/voiceMetrics'
import { sanitizeVoiceSettings, ttsInstructions, voiceBcp47, VOICE_QUICK_MODEL, type KwamiVoiceSettings } from '~/kwami/voice/voiceSettings'
import { overallLevel } from '~/kwami/voice/bandLevels'

/** A silent session ends itself after this long. */
export const VOICE_IDLE_END_MS = 3 * 60_000
/** The connection must say it is ready within this. */
const READY_TIMEOUT_MS = 12_000
const METRICS_KEY = 'nexow-kwami-voice-metrics'

// ─────────────────────────────── module state ───────────────────────────────

const voiceState = shallowRef<VoiceState>(INITIAL_VOICE_STATE)
/** 0..1 loudness: yours while listening, Kwami's while speaking. */
const level = ref(0)
/** What you are saying / last said (interim words while hearing). */
const heard = ref('')
/** Bumped on every final transcript (the Jarvis HUD logs it). */
const heardFinal = shallowRef<{ text: string, at: number } | null>(null)
/** The chunk Kwami is saying. */
const saying = ref('')
const engine = ref<VoiceEngineId | null>(null)
const outputStream = shallowRef<MediaStream | null>(null)
const micStream = shallowRef<MediaStream | null>(null)
/** The assistant message the voice is following (its events feed the HUD). */
const followedId = ref<string | null>(null)

let conn: VoiceConnection | null = null
let mic: MediaStream | null = null
let sessionId = ''
let tickTimer: ReturnType<typeof setInterval> | null = null
let idleTimer: ReturnType<typeof setTimeout> | null = null
let readyTimer: ReturnType<typeof setTimeout> | null = null
let meterRaf = 0
let meterCtx: AudioContext | null = null
let micAnalyser: AnalyserNode | null = null
let outAnalyser: AnalyserNode | null = null

interface SpeechChunk {
  id: string
  text: string
}
let queue: SpeechChunk[] = []
let inFlight: string | null = null
let chunkSeq = 0

interface FollowedTurn {
  startedAt: number
  msgId: string | null
  chunker: SpeechChunker
  /** The text already fed to the chunker. */
  fed: string
  asked: Set<string>
  /** Barge-in or interrupt: say nothing more of this answer. */
  silenced: boolean
  settled: boolean
  marks: VoiceTurnMarks
  spokenMs: number
  audioOnAt: number | null
  /** The metrics entry, once settled — its spoken time is finished when the audio stops. */
  timingId: string | null
}
let follow: FollowedTurn | null = null
/** `follow` is a plain variable (its chunker is not reactive-safe); this ref is what tells
 *  the watcher a new turn is being followed. */
const followTick = ref(0)
/** Marks of the utterance being transcribed (they belong to the NEXT turn). */
let nextMarks: VoiceTurnMarks = {}
/** Said while a turn was running — sent when it settles. */
let held = ''
let settingsSnapshot: KwamiVoiceSettings | null = null

function dispatch(a: VoiceAction) {
  voiceState.value = voiceReducer(voiceState.value, a)
}

const uid = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '')

// ─────────────────────────────── composable ───────────────────────────────

let _wired = false

export function useKwamiVoice() {
  const copilot = useCopilot()
  const { voiceSettings } = useKwamiVoiceSettings()
  const { mode } = useApiKey()
  // Outside a component (an account-switch continuation, a test harness) useI18n()
  // throws; the app has no component-local messages, so the global instance is the same.
  const i18n = getCurrentInstance()
    ? useI18n({ useScope: 'global' })
    : (useNuxtApp().$i18n as unknown as { t: (key: string, named?: Record<string, unknown>) => string, locale: { value: string } })
  const t = i18n.t as (key: string, named?: Record<string, unknown>) => string
  const locale = i18n.locale as { value: string }
  const timings = usePersistedJsonState<VoiceTurnTiming[]>(METRICS_KEY, () => [], Array.isArray)

  const phase = computed(() => voicePhase(voiceState.value))
  const active = computed(() => voiceState.value.status === 'on' || voiceState.value.status === 'starting')
  const summary = computed(() => summarizeTimings(timings.value))

  // ── the followed answer ──
  const followedMessage = computed<CopilotMessage | null>(() => {
    const id = followedId.value
    if (!id) return null
    return copilot.messages.value.find((m) => m.id === id) ?? null
  })
  const followedEvents = computed<CopilotEvent[]>(() => followedMessage.value?.events ?? [])

  function settings(): KwamiVoiceSettings {
    return settingsSnapshot ?? sanitizeVoiceSettings(voiceSettings.value)
  }

  // ── speaking queue ──
  function speakNext() {
    if (!conn || inFlight || !queue.length) return
    const next = queue.shift()!
    inFlight = next.id
    saying.value = next.text
    conn.speak(next.id, next.text)
  }

  function enqueue(chunks: string[]) {
    if (!chunks.length || !conn) return
    for (const text of chunks) {
      if (!text.trim()) continue
      queue.push({ id: `k${++chunkSeq}`, text })
      if (follow && !follow.marks.firstChunk) follow.marks.firstChunk = Date.now()
    }
    speakNext()
  }

  function hush() {
    conn?.silence()
    queue = []
    inFlight = null
    saying.value = ''
    if (voiceState.value.speaking) dispatch({ type: 'speakEnd' })
    if (follow) {
      follow.silenced = true
      closeAudioSpan()
    }
  }

  function closeAudioSpan() {
    if (follow?.audioOnAt != null) {
      follow.spokenMs += Date.now() - follow.audioOnAt
      follow.audioOnAt = null
    }
  }

  // ── idle + billing ──
  function armIdle() {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      if (!active.value) return
      const s = voiceState.value
      if (s.turn !== 'idle' || s.speaking || s.ear !== 'idle') return armIdle()
      notify({ level: 'info', title: t('kwami.voice.endedIdle'), record: false })
      end()
    }, VOICE_IDLE_END_MS)
  }

  function startTicks(prepaid: number) {
    let minutes = 0
    tickTimer = setInterval(() => {
      minutes++
      if (minutes < prepaid) return
      const minute = minutes + 1
      if (minute > VOICE_MAX_SESSION_MINUTES) {
        end()
        return
      }
      $fetch<unknown>('/api/copilot/voice/tick', { method: 'POST', body: { sessionId, minute } }).catch((err: { statusCode?: number }) => {
        if (err?.statusCode === 402) fail('noCredits')
      })
    }, 60_000)
  }

  // ── level meter ──
  function attachMeter(stream: MediaStream, which: 'mic' | 'out') {
    try {
      meterCtx ??= new AudioContext()
      const node = meterCtx.createAnalyser()
      node.fftSize = 256
      node.smoothingTimeConstant = 0.6
      meterCtx.createMediaStreamSource(stream).connect(node)
      if (which === 'mic') micAnalyser = node
      else outAnalyser = node
      if (!meterRaf) meterRaf = requestAnimationFrame(meterTick)
    } catch (err) {
      console.warn('[kwami-voice] meter unavailable', err)
    }
  }

  const bins = new Uint8Array(128)
  function meterTick() {
    meterRaf = 0
    if (!active.value) return
    const node = voiceState.value.speaking ? outAnalyser : micAnalyser
    if (node) {
      node.getByteFrequencyData(bins)
      const next = overallLevel(bins)
      // Ease toward the target — a meter that jumps per frame looks broken.
      level.value = level.value + (next - level.value) * 0.35
    }
    meterRaf = requestAnimationFrame(meterTick)
  }

  // ── turn following ──
  function speakableSource(m: CopilotMessage): string {
    return (m.events ?? [])
      .filter((e): e is Extract<CopilotEvent, { type: 'text' }> => e.type === 'text')
      .map((e) => e.text)
      .join('\n\n')
  }

  function settleTurn() {
    if (!follow || follow.settled) return
    follow.settled = true
    // A turn settles when its text is done GENERATING — the voice usually still plays.
    // The entry is written now and its spoken time completed when the audio stops.
    const id = follow.msgId ?? uid()
    follow.timingId = id
    const playing = follow.audioOnAt != null ? Date.now() - follow.audioOnAt : 0
    timings.value = pushTiming(timings.value, turnTiming(id, follow.startedAt, follow.marks, (follow.spokenMs + playing) / 1000))
    dispatch({ type: 'turnSettled' })
    armIdle()
    if (held && active.value) {
      const text = held
      held = ''
      dispatch({ type: 'dequeued' })
      sendUtterance(text, true)
    }
  }

  function onFollowedChange() {
    const f = follow
    if (!f || f.settled) return
    let m = f.msgId ? copilot.messages.value.find((x) => x.id === f.msgId) ?? null : null
    if (!m) {
      const msgs = copilot.messages.value
      for (let i = msgs.length - 1; i >= 0; i--) {
        const x = msgs[i]!
        if (x.role === 'assistant' && (x.createdAt ?? 0) >= f.startedAt) {
          m = x
          break
        }
        if ((x.createdAt ?? 0) < f.startedAt) break
      }
      if (!m) return
      f.msgId = m.id
      followedId.value = m.id
    }
    const text = speakableSource(m)
    const { delta, reset } = textDelta(f.fed, text)
    f.fed = text
    if (!reset && delta) {
      if (!f.marks.firstText) {
        f.marks.firstText = Date.now()
        dispatch({ type: 'answerText' })
      }
      if (!f.silenced) enqueue(f.chunker.push(delta))
    }
    const events = m.events ?? []
    const last = events[events.length - 1]
    // A tool started after some text: say that text now instead of waiting the tool out.
    if (!f.silenced && last && last.type !== 'text' && last.type !== 'thinking') enqueue(f.chunker.flush())
    for (const ev of events) {
      if (ev.type === 'tool' && ev.ask && !ev.ask.selected && !f.asked.has(ev.id)) {
        f.asked.add(ev.id)
        if (!f.silenced) enqueue([`${ev.ask.question} ${ev.ask.options.join(', ')}.`])
      }
    }
    if (m.status && m.status !== 'running') {
      if (!f.silenced) enqueue(f.chunker.flush())
      if (!f.marks.firstText) dispatch({ type: 'answerText' })
      // Settled once nothing more is queued for it (or right away when it says nothing).
      if (!inFlight && !queue.length) settleTurn()
    }
  }

  function sendUtterance(text: string, fromHold = false) {
    const s = settings()
    follow = {
      startedAt: Date.now() - 1,
      msgId: null,
      chunker: createSpeechChunker({ tail: t('kwami.voice.restInChat') }),
      fed: '',
      asked: new Set(),
      silenced: false,
      settled: false,
      marks: { ...nextMarks },
      spokenMs: 0,
      audioOnAt: null,
      timingId: null
    }
    nextMarks = {}
    followedId.value = null
    followTick.value++
    if (!fromHold) dispatch({ type: 'sent' })
    const quick = s.replyModel === 'quick'
    void copilot
      .send(text, {
        via: 'voice',
        ...(quick ? { model: VOICE_QUICK_MODEL, reasoningLevel: 'fast' as const } : {}),
        spoken: { persona: soulAddendum(s.soul) }
      })
      .then((accepted) => {
        if (accepted || !active.value) return
        // Refused (the thread is busy): hold it for the next settle.
        follow = null
        held = held ? `${held} ${text}` : text
        dispatch({ type: 'turnSettled' })
        dispatch({ type: 'queue' })
      })
  }

  function handleTranscript(text: string) {
    nextMarks.transcript = Date.now()
    if (!text) {
      dispatch({ type: 'heardNothing' })
      heard.value = ''
      return
    }
    heard.value = text
    heardFinal.value = { text, at: Date.now() }
    const busy = voiceState.value.turn !== 'idle' || copilot.isStreaming.value
    if (busy) {
      held = held ? `${held} ${text}` : text
      dispatch({ type: 'queue' })
      return
    }
    sendUtterance(text)
  }

  // ── connection handlers ──
  const handlers: VoiceConnectionHandlers = {
    onReady() {
      if (readyTimer) clearTimeout(readyTimer)
      readyTimer = null
      dispatch({ type: 'ready' })
    },
    onSpeechStart() {
      armIdle()
      if ((voiceState.value.speaking || inFlight || queue.length) && settings().bargeIn) hush()
      heard.value = ''
      dispatch({ type: 'speechStart' })
    },
    onSpeechStop() {
      nextMarks.speechEnd = Date.now()
      dispatch({ type: 'speechEnd' })
    },
    onTranscriptDelta(delta, replace) {
      heard.value = replace ? delta : heard.value + delta
    },
    onTranscript(text) {
      handleTranscript(text)
    },
    onChunkDone(chunkId) {
      if (chunkId && chunkId === inFlight) {
        inFlight = null
        speakNext()
      }
      if (!inFlight && !queue.length && follow && !follow.settled) {
        const m = follow.msgId ? copilot.messages.value.find((x) => x.id === follow!.msgId) : null
        if (m && m.status && m.status !== 'running') settleTurn()
      }
    },
    onAudioStart() {
      armIdle()
      if (follow) {
        follow.marks.firstAudio ??= Date.now()
        follow.audioOnAt ??= Date.now()
      }
      dispatch({ type: 'speakStart' })
    },
    onAudioStop() {
      if (inFlight || queue.length) return
      closeAudioSpan()
      const f = follow
      if (f?.settled && f.timingId) {
        const spokenSec = Math.round((f.spokenMs / 1000) * 10) / 10
        timings.value = timings.value.map((x) => (x.id === f.timingId ? { ...x, spokenSec } : x))
      }
      saying.value = ''
      dispatch({ type: 'speakEnd' })
    },
    onRemoteStream(stream) {
      outputStream.value = stream
      attachMeter(stream, 'out')
    },
    onError(code) {
      fail(code)
    }
  }

  // ── lifecycle ──
  async function start() {
    if (active.value) return
    dispatch({ type: 'start' })
    const s = sanitizeVoiceSettings(voiceSettings.value)
    settingsSnapshot = s
    heard.value = ''
    saying.value = ''
    held = ''
    try {
      const connections = useConnections()
      await connections.ensureLoaded?.().catch(() => {})
      const key = connections.runtimeConnFor('openai')
      const userKey = key && !key.credentialsUnavailable ? key.apiKey : ''
      const support = browserSpeechSupport()
      const pick = pickVoiceEngine({
        mode: mode.value,
        cloud: isCloudMode(),
        hasOpenAiKey: !!userKey,
        preference: s.engine,
        browserStt: support.stt,
        browserTts: support.tts
      })
      if (pick.engine === 'unavailable') return fail('unsupported')
      readyTimer = setTimeout(() => {
        if (voiceState.value.status === 'starting') fail('unknown')
      }, READY_TIMEOUT_MS)

      if (pick.engine === 'browser') {
        conn = openBrowserConnection({ lang: voiceBcp47(s.language, locale.value), voiceURI: s.browserVoice, speed: s.speed, handlers })
      } else {
        mic = await openMic()
        micStream.value = mic
        attachMeter(mic, 'mic')
        const delivery = ttsInstructions(s, soulTtsStyle(s.soul))
        const voiceOpts = { voice: s.voice, speed: s.speed, delivery, language: s.language, mode: s.mode }
        if (pick.engine === 'platform') {
          sessionId = uid()
          const minted = await $fetch<{ value: string, prepaidMinutes: number }>('/api/copilot/voice/session', {
            method: 'POST',
            body: { sessionId, ...voiceOpts }
          })
          conn = await openRealtimeConnection({ token: minted.value, mic, handlers, engine: 'platform' })
          startTicks(minted.prepaidMinutes)
        } else {
          conn = await openRealtimeConnection({ token: userKey, session: realtimeSessionConfig(voiceOpts), mic, handlers, engine: 'openai-direct' })
        }
      }
      engine.value = pick.engine
      // A session ended while we were connecting (panel closed, Esc): close what opened.
      if (voiceState.value.status !== 'starting' && voiceState.value.status !== 'on') {
        cleanup()
        return
      }
      armIdle()
    } catch (err) {
      console.warn('[kwami-voice] could not start', err instanceof Error ? err.message : err)
      fail(errorCode(err))
    }
  }

  function fail(code: VoiceErrorCode) {
    cleanup()
    dispatch({ type: 'fail', code })
  }

  function end() {
    cleanup()
    dispatch({ type: 'end' })
  }

  function toggle() {
    if (active.value) end()
    else void start()
  }

  /** Stop the speech AND the turn. */
  function interrupt() {
    held = ''
    hush()
    if (copilot.isStreaming.value) copilot.stop()
  }

  function setMuted(muted: boolean) {
    conn?.setMuted(muted)
    dispatch({ type: 'mute', muted })
  }

  function pressStart() {
    if (!conn || settings().mode !== 'pushToTalk') return
    if (voiceState.value.speaking || inFlight || queue.length) hush()
    conn.pressStart()
    dispatch({ type: 'speechStart' })
  }

  function pressEnd() {
    if (!conn || settings().mode !== 'pushToTalk' || voiceState.value.ear !== 'hearing') return
    conn.pressEnd()
    nextMarks.speechEnd = Date.now()
    dispatch({ type: 'speechEnd' })
  }

  function clearMetrics() {
    timings.value = []
  }

  // Wired once per app, in a DETACHED scope: the first caller is a component that will
  // unmount (the Kwami tab), and its scope would take these watchers with it.
  if (import.meta.client && !_wired) {
    _wired = true
    effectScope(true).run(() => wire())
  }

  function wire() {
    watch(
      () => {
        // Read the reactive sources FIRST, unconditionally: a getter that returns early
        // on `!follow` would track nothing on its first run and never run again.
        const msgs = copilot.messages.value
        void followTick.value
        if (!follow) return null
        const id = follow.msgId
        const m = id ? msgs.find((x) => x.id === id) : msgs[msgs.length - 1]
        if (!m) return msgs.length
        // Cheap signature: text length, event count, status, unanswered asks.
        let textLen = 0
        for (const e of m.events ?? []) if (e.type === 'text') textLen += e.text.length
        return `${m.id}:${textLen}:${m.events?.length ?? 0}:${m.status}`
      },
      () => onFollowedChange()
    )
    const { copilotOpen } = useCopilotPanel()
    watch(copilotOpen, (open) => {
      if (!open && active.value) end()
    })
    const { current } = useOrderConfirm()
    watch(
      () => current.value?.id,
      (id) => {
        if (id != null && voiceState.value.status === 'on') enqueue([t('kwami.voice.confirmOnScreen')])
      }
    )
    // Held while a TYPED turn was running (no followed voice turn to settle): send it
    // once that turn ends.
    watch(copilot.isStreaming, (streaming) => {
      if (streaming || !held || follow || voiceState.value.status !== 'on' || voiceState.value.turn !== 'idle') return
      const text = held
      held = ''
      dispatch({ type: 'dequeued' })
      sendUtterance(text, true)
    })
  }

  return {
    state: computed(() => voiceState.value),
    phase,
    active,
    level,
    heard,
    heardFinal,
    saying,
    engine,
    outputStream,
    micStream,
    followedEvents,
    timings,
    summary,
    start,
    end,
    toggle,
    interrupt,
    setMuted,
    pressStart,
    pressEnd,
    clearMetrics
  }
}

/** End any voice session (account switch, sign-out). Safe to call when none is live. */
export function endKwamiVoice() {
  cleanup()
  voiceState.value = voiceReducer(voiceState.value, { type: 'end' })
}

async function openMic(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported')
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
}

function errorCode(err: unknown): VoiceErrorCode {
  const e = err as { name?: string, message?: string, statusCode?: number, status?: number }
  const status = e?.statusCode ?? e?.status
  if (status === 402) return 'noCredits'
  if (status === 503) return 'unsupported'
  if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') return 'micDenied'
  if (e?.name === 'NotFoundError' || e?.message === 'micMissing') return 'micMissing'
  if (e?.message === 'unsupported') return 'unsupported'
  return 'unknown'
}

function cleanup() {
  if (readyTimer) clearTimeout(readyTimer)
  if (tickTimer) clearInterval(tickTimer)
  if (idleTimer) clearTimeout(idleTimer)
  readyTimer = tickTimer = idleTimer = null
  conn?.close()
  conn = null
  mic?.getTracks().forEach((tr) => tr.stop())
  mic = null
  micStream.value = null
  outputStream.value = null
  if (meterRaf) cancelAnimationFrame(meterRaf)
  meterRaf = 0
  micAnalyser = outAnalyser = null
  void meterCtx?.close().catch(() => {})
  meterCtx = null
  level.value = 0
  queue = []
  inFlight = null
  follow = null
  followedId.value = null
  held = ''
  nextMarks = {}
  saying.value = ''
  engine.value = null
  settingsSnapshot = null
  sessionId = ''
}
