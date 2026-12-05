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
import { useAiModel } from '~/composables/ai/useAiModel'
import { useCopilot } from '~/composables/copilot/useCopilot'
import { useKwamiVoiceSettings } from '~/composables/kwami/useKwamiVoiceSettings'
import { isCloudMode } from '~/sync/mode'
import { notify } from '~/utils/notify'
import type { CopilotEvent, CopilotMessage } from '~/copilot/copilotTypes'
import { browserSpeechSupport, openBrowserConnection, openRealtimeConnection, withElevenMouth, type VoiceConnection, type VoiceConnectionHandlers } from '~/kwami/voice/connections'
import { pickVoiceEngine, type VoiceEngineId } from '~/kwami/voice/engines'
import { realtimeSessionConfig, speechLanguage } from '~/kwami/voice/realtime'
import { soulAddendum, soulTtsStyle } from '~/kwami/voice/soul'
import { createSpeechChunker, textDelta, type SpeechChunker } from '~/kwami/voice/speech'
import { INITIAL_VOICE_STATE, voicePhase, voiceReducer, type VoiceAction, type VoiceErrorCode, type VoiceState } from '~/kwami/voice/voiceMachine'
import { pushTiming, summarizeTimings, turnTiming, type VoiceTurnMarks, type VoiceTurnTiming } from '~/kwami/voice/voiceMetrics'
import { DEFAULT_VOICE_SETTINGS, sanitizeVoiceSettings, ttsInstructions, voiceBcp47, VOICE_QUICK_MODEL, type KwamiVoiceSettings } from '~/kwami/voice/voiceSettings'
import { isElevenVoice, isOpenAiVoice } from '~/kwami/voice/voicePersonas'
import { overallLevel } from '~/kwami/voice/bandLevels'
import { matchIntent } from '~/kwami/voice/voiceIntents'
import { acceptsAnswer, matchAnswer, isConfirmationRevision, readBack, voiceConfirmLocale, type ReadBackRequest } from '~/kwami/voice/voiceConfirm'
import { runFastPath } from '~/composables/kwami/kwamiFastPath'
import { recordVoiceAction, useCopilotAppDeps } from '~/composables/copilot/useCopilotAppDeps'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { useWidgetBuildFailures } from '~/composables/widgets/useWidgetBuildJobs'
import { noteAppActivity, onAppLocked } from '~/composables/account/useAppLock'
import { getWidgetRecord } from '~/widgets/db'
import { kwamiVoiceLive } from '~/kwami/voice/voiceLive'

/** A silent session ends itself after this long (Settings → idleMinutes overrides). */
export const VOICE_IDLE_END_MS = 10 * 60_000
/** How often background builds Kwami started are checked for "ready". */
const BUILD_ANNOUNCE_POLL_MS = 4_000
/** A build not done after this long is no longer announced. */
const BUILD_ANNOUNCE_MAX_MS = 20 * 60_000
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
let speechLimitTimer: ReturnType<typeof setTimeout> | null = null
export const MAX_SPEECH_MS = 60_000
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
/** The conversation Kwami talks in — its OWN thread, whatever is on screen. Set at
 *  start (the thread in view) or by the first turn's bind; kept until the session ends. */
const voiceConversation = ref<string | null>(null)
/** The thread Kwami last talked in, kept across calls and reloads: what the Live view
 *  shows between calls, whatever Copilot has opened since (a New chat, another thread). */
const LAST_THREAD_KEY = 'nexow-kwami-thread'
const lastVoiceConversation = ref<string | null>(readLastThread())
function readLastThread(): string | null {
  try { return import.meta.client ? localStorage.getItem(LAST_THREAD_KEY) : null } catch { return null }
}
function rememberThread(id: string): void {
  lastVoiceConversation.value = id
  try { localStorage.setItem(LAST_THREAD_KEY, id) } catch { /* private mode: this tab only */ }
}
/** Hang up once the current line has been spoken ("goodbye"). */
let endAfterSpeech = false
let endFallback: ReturnType<typeof setTimeout> | null = null
/** When the user last started speaking — a spoken yes must START after the read-back. */
let lastSpeechStartAt = 0
/** Said in the same breath as the wake word ("Hey Nexow, open settings"): handled as
 *  the first utterance once the session is ready. */
let firstUtterance = ''
/** A confirmation Kwami read back and is listening for a yes/no to. */
interface VoiceConfirmState {
  id: number
  /** When the read-back audio finished; null while it plays. */
  readBackEndedAt: number | null
  asks: number
}
let confirmAsk: VoiceConfirmState | null = null
/** Widget-raised confirmations already pointed out (they stay click-only). */
const widgetConfirmsNoted = new Set<number>()
/** Background builds Kwami started: widget id → { title, since }. */
const pendingBuilds = new Map<string, { title: string, since: number }>()
let buildPoll: ReturnType<typeof setInterval> | null = null

function dispatch(a: VoiceAction) {
  voiceState.value = voiceReducer(voiceState.value, a)
  kwamiVoiceLive.value = voiceState.value.status === 'on' || voiceState.value.status === 'starting'
}

const uid = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '')

// ─────────────────────────────── composable ───────────────────────────────

let _wired = false

export function useKwamiVoice() {
  const copilot = useCopilot()
  const { voiceSettings } = useKwamiVoiceSettings()
  // Kwami speaks through the Copilot: its pick decides platform vs own key.
  const { isPlatform } = useAiModel('copilot')
  // Outside a component (an account-switch continuation, a test harness) useI18n()
  // throws; the app has no component-local messages, so the global instance is the same.
  const i18n = getCurrentInstance()
    ? useI18n({ useScope: 'global' })
    : (useNuxtApp().$i18n as unknown as { t: (key: string, named?: Record<string, unknown>) => string, locale: { value: string } })
  const t = i18n.t as (key: string, named?: Record<string, unknown>) => string
  const locale = i18n.locale as { value: string }
  const timings = usePersistedJsonState<VoiceTurnTiming[]>(METRICS_KEY, () => [], Array.isArray)
  // Captured in the caller's context: the fast path and the build announcements run
  // from audio callbacks and timers, where no component is current.
  const dashboards = useDashboards()
  const appDeps = useCopilotAppDeps()
  const buildFailures = useWidgetBuildFailures()

  const phase = computed(() => voicePhase(voiceState.value))
  const active = computed(() => voiceState.value.status === 'on' || voiceState.value.status === 'starting')
  const summary = computed(() => summarizeTimings(timings.value))

  // ── the followed answer ──
  /** The transcript Kwami follows: its own conversation, else the one on screen. */
  function voiceMessages(): CopilotMessage[] {
    const id = voiceConversation.value
    return id ? copilot.messagesOf(id) : copilot.messages.value
  }
  /** Whether Kwami's conversation has a turn running. */
  function voiceTurnRunning(): boolean {
    const id = voiceConversation.value
    return id ? copilot.isRunning(id) : copilot.isStreaming.value
  }

  const followedMessage = computed<CopilotMessage | null>(() => {
    const id = followedId.value
    if (!id) return null
    return voiceMessages().find((m) => m.id === id) ?? null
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

  /** Stop the audio and drop what is queued WITHOUT silencing the followed answer —
   *  for a line that must be said now (a confirmation read-back); the answer resumes
   *  speaking what comes after it. */
  function cutIn(lines: string[]) {
    conn?.silence()
    queue = []
    inFlight = null
    saying.value = ''
    closeAudioSpan()
    enqueue(lines)
  }

  function hush() {
    if (speechLimitTimer) clearTimeout(speechLimitTimer)
    speechLimitTimer = null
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
    const minutes = settings().idleMinutes
    // 0 = never while the app is visible; a hidden tab still hangs up after the default.
    const ms = minutes > 0 ? minutes * 60_000 : VOICE_IDLE_END_MS
    idleTimer = setTimeout(() => {
      if (!active.value) return
      const s = voiceState.value
      if (s.turn !== 'idle' || s.speaking || s.ear !== 'idle') return armIdle()
      // A build Kwami promised to announce is still on its way, or a confirmation is
      // waiting: hanging up now would break that promise.
      if (pendingBuilds.size || confirmAsk) return armIdle()
      if (minutes === 0 && typeof document !== 'undefined' && document.visibilityState === 'visible') return armIdle()
      notify({ level: 'info', title: t('kwami.voice.endedIdle', { minutes: Math.round(ms / 60_000) }), record: false })
      end()
    }, ms)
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
    trackBuilds(follow.msgId)
    // A long voice conversation folds its history now, in the quiet after the answer,
    // instead of making the next spoken turn wait on a summary first.
    const conv = voiceConversation.value
    if (conv) void copilot.compactIfFull(conv).catch(() => {})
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
    const all = voiceMessages()
    let m = f.msgId ? all.find((x) => x.id === f.msgId) ?? null : null
    if (!m) {
      const msgs = all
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
      // A turn that ended in an error (no credits, sign-in needed, the AI down) used to
      // settle in silence — someone not looking at the screen heard nothing at all.
      if (!f.silenced && !f.marks.firstText && m.status === 'error') {
        const gate = events.some((e) => e.type === 'auth_gate')
        enqueue([gate ? t('kwami.voice.signInNeeded') : t('kwami.voice.turnFailed')])
      }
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
    const mine = follow
    void copilot
      .send(text, {
        via: 'voice',
        ...(quick ? { model: VOICE_QUICK_MODEL, reasoningLevel: 'fast' as const } : {}),
        spoken: { persona: soulAddendum(s.soul) },
        // Kwami's own thread, whatever is on screen; never the composer's attachments.
        ...(voiceConversation.value ? { conversationId: voiceConversation.value } : {}),
        takePending: false,
        onBound: ({ conversationId, assistantId }) => {
          voiceConversation.value = conversationId
          rememberThread(conversationId)
          // Follow exactly the answer this turn bound — not "the latest one", which a
          // turn from another device into the same thread would also be.
          if (follow === mine && mine) {
            mine.msgId = assistantId
            followedId.value = assistantId
            followTick.value++
          }
        }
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

  async function handleTranscript(text: string) {
    nextMarks.transcript = Date.now()
    if (!text) {
      dispatch({ type: 'heardNothing' })
      heard.value = ''
      return
    }
    heard.value = text
    heardFinal.value = { text, at: Date.now() }
    noteAppActivity()

    // 1. stop / mute / goodbye always win — even over a pending confirmation or a turn.
    const intent = settings().fastPath ? matchIntent(text, locale.value) : null
    const control = intent && (intent.kind === 'stop' || intent.kind === 'goodbye' || intent.kind === 'mute' || intent.kind === 'unmute')
    if (intent && control && await fastPath(intent)) return
    // 2. a yes/no to the confirmation Kwami just read back.
    if (answerConfirm(text)) return
    // 3. simple commands, at once, on the device.
    if (intent && !control && await fastPath(intent)) return
    // 4. everything else is a Copilot turn (held while one is still running).
    const busy = voiceState.value.turn !== 'idle' || voiceTurnRunning()
    if (busy) {
      held = held ? `${held} ${text}` : text
      dispatch({ type: 'queue' })
      return
    }
    sendUtterance(text)
  }

  /** Run a fast-path intent. False = not certain; let the Copilot handle the words. */
  async function fastPath(intent: NonNullable<ReturnType<typeof matchIntent>>): Promise<boolean> {
    try {
      const out = await runFastPath(intent, {
        app: () => appDeps.buildAppDeps(),
        t,
        stop: () => interrupt(),
        setMuted: (m) => setMuted(m),
        undo: () => {
          if (!dashboards.canUndo.value) return false
          dashboards.undo()
          return true
        }
      })
      if (!out) return false
      dispatch({ type: 'heardNothing' })
      if (out.record) recordVoiceAction(out.record)
      if (out.hangUp) {
        endAfterSpeech = true
        if (endFallback) clearTimeout(endFallback)
        // The goodbye line ends the session when its audio stops; this is the backstop.
        endFallback = setTimeout(() => { if (endAfterSpeech) end() }, 6_000)
      }
      if (out.say) cutIn([out.say])
      else if (out.hangUp) end()
      return true
    } catch (err) {
      console.warn('[kwami-voice] fast path failed — handing it to the Copilot', err)
      return false
    }
  }

  // ── spoken confirmations ──
  const confirmQueue = useOrderConfirm()

  /** Read a Copilot confirmation back and start listening for the yes/no. */
  function beginConfirm(req: { id: number } & Record<string, unknown>) {
    if (confirmAsk?.id === req.id) return
    const text = voiceConfirmLocale(locale.value) ? readBack(req as unknown as ReadBackRequest, locale.value) : null
    if (!text) {
      // A language without a yes/no table: the dialog is the only way to answer.
      confirmAsk = null
      confirmQueue.voiceListening.value = false
      cutIn([t('kwami.voice.confirmOnScreen')])
      return
    }
    confirmAsk = { id: req.id, readBackEndedAt: null, asks: 0 }
    confirmQueue.voiceListening.value = true
    cutIn([text])
  }

  function endConfirm() {
    confirmAsk = null
    confirmQueue.voiceListening.value = false
    // A request said while the question was open goes out now — or, when the question
    // came from a turn still running (the usual case), when that turn settles.
    if (held && active.value && !voiceTurnRunning() && voiceState.value.turn === 'idle') {
      const text = held
      held = ''
      sendUtterance(text)
    }
  }

  /** Consume an utterance as the answer to the read-back. True = it was (or was noise
   *  over the read-back, which is dropped). */
  function answerConfirm(text: string): boolean {
    const req = confirmQueue.voicePending.value
    if (!confirmAsk || !req || req.id !== confirmAsk.id) return false
    const answer = matchAnswer(text, locale.value)
    if (req.kind === 'copilotAction' && isConfirmationRevision(text)) {
      hush()
      const correction = `Revise the cancelled draft (${req.title}; text: ${req.detail ?? ''}). User correction: ${text}. Ask for confirmation of the revised message before sending.`
      held = held ? `${held} ${correction}` : correction
      confirmQueue.settle(req.id, false)
      endConfirm()
      return true
    }
    // Declining is always safe, including a person interrupting the read-back.
    if (answer === 'no') {
      confirmQueue.settle(req.id, false)
      endConfirm()
      cutIn([t('kwami.voice.cancelled')])
      return true
    }
    // Said over (or right after) the read-back: never an answer — Kwami's own voice
    // must not be able to confirm what it is reading out. But a real person who
    // answered a beat early must not be ignored in silence either: ask again, and
    // count only what is said after that.
    if (!acceptsAnswer({ speechStartedAt: lastSpeechStartAt, readBackEndedAt: confirmAsk.readBackEndedAt })) {
      if (answer !== 'unclear' && confirmAsk.readBackEndedAt != null) {
        confirmAsk.readBackEndedAt = null
        cutIn([t('kwami.voice.sayAgain')])
      }
      return true
    }
    if (answer === 'yes') {
      confirmQueue.settle(req.id, true)
      endConfirm()
      cutIn([t('kwami.voice.confirmed')])
      recordVoiceAction('confirmed by voice')
      return true
    }
    // Not a yes or a no. A new request ("buy a thousand euro dollar…") is not thrown
    // away: it waits until this question is answered, then goes to the Copilot — and
    // it is never taken as an answer to this one.
    const isRequest = text.trim().split(/\s+/).length > 3
    if (isRequest) held = held ? `${held} ${text}` : text
    confirmAsk.asks++
    if (confirmAsk.asks >= 3) {
      endConfirm()
      cutIn([t('kwami.voice.confirmOnScreen')])
      return true
    }
    confirmAsk.readBackEndedAt = null
    cutIn([isRequest ? t('kwami.voice.answerFirst') : t('kwami.voice.sayYesOrNo')])
    return true
  }

  // ── background builds Kwami promised to announce ──
  /** Collect the background builds a settled voice turn started. */
  function trackBuilds(msgId: string | null) {
    if (!msgId) return
    const m = voiceMessages().find((x) => x.id === msgId)
    for (const e of m?.events ?? []) {
      if (e.type !== 'tool' || e.status === 'error') continue
      const meta = (e.meta ?? {}) as { widgets?: Array<{ id?: string, title?: string }>, background?: boolean, id?: string, title?: string }
      if (e.name === 'build_dashboard') {
        for (const w of meta.widgets ?? []) if (w.id) pendingBuilds.set(w.id, { title: w.title ?? '', since: Date.now() })
      } else if (e.name === 'create_widget' && e.input?.background === true) {
        const id = e.build?.widgetId ?? meta.id
        if (id) pendingBuilds.set(id, { title: e.build?.title ?? meta.title ?? '', since: Date.now() })
      }
    }
    if (pendingBuilds.size && !buildPoll) buildPoll = setInterval(() => void pollBuilds(), BUILD_ANNOUNCE_POLL_MS)
  }

  async function pollBuilds() {
    if (!pendingBuilds.size || !active.value) {
      if (buildPoll) clearInterval(buildPoll)
      buildPoll = null
      if (!active.value) pendingBuilds.clear()
      return
    }
    const failures = buildFailures.value
    const titleOf = (id: string, fallback: string) =>
      dashboards.workspaces.value.flatMap((w) => w.dashboards).flatMap((d) => d.widgets).find((w) => w.id === id)?.title || fallback || t('kwami.voice.yourWidget')
    for (const [id, info] of [...pendingBuilds]) {
      if (failures[id]) {
        pendingBuilds.delete(id)
        enqueue([t('kwami.voice.buildFailed', { title: titleOf(id, info.title) })])
        continue
      }
      const record = await getWidgetRecord(id).catch(() => undefined)
      const built = !!record?.versions?.some((v) => (v.code ?? '').trim() || (v.files ?? []).some((f) => f.code.trim()))
      if (built) {
        pendingBuilds.delete(id)
        enqueue([t('kwami.voice.buildReady', { title: titleOf(id, info.title) })])
      } else if (Date.now() - info.since > BUILD_ANNOUNCE_MAX_MS) {
        pendingBuilds.delete(id)
      }
    }
  }

  // ── connection handlers ──
  const handlers: VoiceConnectionHandlers = {
    onReady() {
      if (speechLimitTimer) clearTimeout(speechLimitTimer)
      speechLimitTimer = null
      if (readyTimer) clearTimeout(readyTimer)
      readyTimer = null
      dispatch({ type: 'ready' })
      if (firstUtterance) {
        const text = firstUtterance
        firstUtterance = ''
        void handleTranscript(text)
      }
    },
    onSpeechStart() {
      lastSpeechStartAt = Date.now()
      noteAppActivity()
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
      void handleTranscript(text)
    },
    onChunkDone(chunkId) {
      if (chunkId && chunkId === inFlight) {
        inFlight = null
        speakNext()
      }
      if (!inFlight && !queue.length && follow && !follow.settled) {
        const m = follow.msgId ? voiceMessages().find((x) => x.id === follow!.msgId) : null
        if (m && m.status && m.status !== 'running') settleTurn()
      }
    },
    onAudioStart() {
      if (!speechLimitTimer) speechLimitTimer = setTimeout(() => { hush() }, MAX_SPEECH_MS)
      armIdle()
      if (follow) {
        follow.marks.firstAudio ??= Date.now()
        follow.audioOnAt ??= Date.now()
      }
      dispatch({ type: 'speakStart' })
    },
    onAudioStop() {
      if (inFlight || queue.length) return
      // The read-back has been heard in full: from now (plus the echo gap) a yes counts.
      if (confirmAsk && confirmAsk.readBackEndedAt == null) confirmAsk.readBackEndedAt = Date.now()
      if (endAfterSpeech) {
        end()
        return
      }
      if (speechLimitTimer) clearTimeout(speechLimitTimer)
      speechLimitTimer = null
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
  async function start(opts: { firstUtterance?: string } = {}) {
    if (active.value) return
    firstUtterance = (opts.firstUtterance ?? '').trim().slice(0, 500)
    dispatch({ type: 'start' })
    const s = sanitizeVoiceSettings(voiceSettings.value)
    settingsSnapshot = s
    heard.value = ''
    saying.value = ''
    held = ''
    // Kwami talks in the thread that is open now (or a fresh one on the first turn),
    // and stays in it whatever the user opens on screen afterwards.
    voiceConversation.value = copilot.activeId.value ?? null
    try {
      const connections = useConnections()
      await connections.ensureLoaded?.().catch(() => {})
      const key = connections.runtimeConnFor('openai')
      const userKey = key && !key.credentialsUnavailable ? key.apiKey : ''
      const support = browserSpeechSupport()
      const pick = pickVoiceEngine({
        mode: isPlatform.value ? 'platform' : 'private',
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
        const micNow = (mic = await openMic())
        micStream.value = micNow
        attachMeter(micNow, 'mic')
        const delivery = ttsInstructions(s, soulTtsStyle(s.soul))
        // The app's language is the voice's default accent ('auto' still reads each text
        // in its own language's accent).
        const uiLanguage = speechLanguage(locale.value.slice(0, 2).toLowerCase())
        // An ElevenLabs voice is a platform mouth: the realtime session (the ears, and the
        // mouth on a private key) gets the default voice.
        const realtimeVoice = isOpenAiVoice(s.voice) ? s.voice : DEFAULT_VOICE_SETTINGS.voice
        const voiceOpts = { voice: realtimeVoice, speed: s.speed, delivery, language: s.language, ...(uiLanguage ? { uiLanguage } : {}), mode: s.mode }
        if (pick.engine === 'platform') {
          const sid = (sessionId = uid())
          const minted = await $fetch<{ value: string, prepaidMinutes: number }>('/api/copilot/voice/session', {
            method: 'POST',
            body: { sessionId: sid, ...voiceOpts }
          })
          const openEars = (h: VoiceConnectionHandlers) => openRealtimeConnection({ token: minted.value, mic: micNow, handlers: h, engine: 'platform' })
          conn = isElevenVoice(s.voice)
            ? await withElevenMouth(openEars, {
                voice: s.voice,
                speed: s.speed,
                handlers,
                speakChunk: (chunk, signal) =>
                  $fetch<Blob>('/api/copilot/voice/speak', { method: 'POST', body: { sessionId: sid, ...chunk, language: s.language }, signal, responseType: 'blob' })
              })
            : await openEars(handlers)
          startTicks(minted.prepaidMinutes)
        } else {
          conn = await openRealtimeConnection({ token: userKey, session: realtimeSessionConfig(voiceOpts), mic: micNow, handlers, engine: 'openai-direct' })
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
    const id = voiceConversation.value
    if (id ? copilot.isRunning(id) : copilot.isStreaming.value) copilot.stop(id ?? undefined)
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
        const msgs = voiceMessages()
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
    // Kwami no longer ends with the Copilot panel: opening any other panel closes it
    // (panel switcher, phones), and a hands-free session must survive that. The
    // floating orb (KwamiOrb) is its face while the panel is closed.

    // A Copilot confirmation (an app action, a trade): read it back, listen for yes/no.
    watch(
      () => confirmQueue.voicePending.value?.id,
      (id) => {
        if (id == null) {
          endConfirm()
          return
        }
        const req = confirmQueue.voicePending.value
        if (req && voiceState.value.status === 'on') beginConfirm(req as unknown as { id: number } & Record<string, unknown>)
      }
    )
    // A request a WIDGET raised stays click-only — say where to answer it, once.
    watch(
      () => confirmQueue.current.value?.id,
      (id) => {
        const cur = confirmQueue.current.value
        if (id == null || !cur || cur.voiceConfirmable || voiceState.value.status !== 'on' || widgetConfirmsNoted.has(id)) return
        widgetConfirmsNoted.add(id)
        enqueue([t('kwami.voice.widgetConfirmOnScreen')])
      }
    )
    // A locked app neither listens nor acts.
    onAppLocked(() => endKwamiVoice())
    // The browser engine recognises ONE language, picked at start from the UI locale
    // when the setting is "auto" (the realtime engine detects it by itself): follow a
    // language change by reconnecting, so "cambia el idioma a español" keeps working.
    watch(() => locale.value, (next, prev) => {
      if (next === prev || engine.value !== 'browser' || !active.value || settings().language !== 'auto') return
      end()
      void start()
    })
    // Held while a TYPED turn was running (no followed voice turn to settle): send it
    // once that turn ends.
    watch(() => voiceTurnRunning(), (streaming) => {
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
    /** The conversation Kwami talks in (null until the first turn binds one). */
    conversationId: computed(() => voiceConversation.value),
    /** The thread Kwami last talked in (survives the call and a reload). */
    lastConversationId: computed(() => lastVoiceConversation.value),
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
    stopSpeaking: hush,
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
  kwamiVoiceLive.value = false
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
  if (speechLimitTimer) clearTimeout(speechLimitTimer)
  speechLimitTimer = null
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
  voiceConversation.value = null
  firstUtterance = ''
  endAfterSpeech = false
  if (endFallback) clearTimeout(endFallback)
  endFallback = null
  confirmAsk = null
  try {
    useOrderConfirm().voiceListening.value = false
  } catch {
    /* outside a Nuxt context (tests) */
  }
  pendingBuilds.clear()
  if (buildPoll) clearInterval(buildPoll)
  buildPoll = null
}
