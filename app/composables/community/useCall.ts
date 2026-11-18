// DM calls — the browser side. One call per tab, a module-level singleton like useRoomLive:
// the Messages surface mounts and unmounts, the call goes on.
//
//   caller:  start(target, media) ── POST start ── (ringing) ── connect(): token ── LiveKit
//   callee:  accept(id, video)    ── POST answer ── connect()
//
// The server (RPCs) authorizes everything; LiveKit carries the media. A 30 s heartbeat keeps
// the call open; `pagehide` sends a leave beacon, and calls:tick closes a call that went quiet.
// A ring nobody answers for 45 s is cancelled. livekit-client loads on demand, never in boot.
//
// Kwami (the AI) is a LiveKit participant dispatched by the server (setKwami): it shows up as
// an ordinary remote participant flagged `kwami`, and the UI always says it is there.

import { computed, ref, shallowRef } from 'vue'
import type { Room as LiveKitRoom, Track } from 'livekit-client'
import {
  answerCall, callToken, CallApiError, endCall, heartbeatCall, leaveCall, leaveCallBeacon,
  setKwami as apiSetKwami, startCall,
  type CallErrorCode, type CallMedia, type KwamiMode
} from '~/community/calls/callApi'
import type { Database } from '~/types/database.types'

type LiveKitModule = typeof import('livekit-client')

export type CallPhase = 'idle' | 'ringing' | 'connecting' | 'active' | 'ended' | 'error'

export interface CallTile {
  id: string
  kwami: boolean
  speaking: boolean
  micOn: boolean
  video: MediaStreamTrack | null
  screen: MediaStreamTrack | null
  local: boolean
}

export interface CallPeerInfo { id: string, name: string, avatarUrl: string | null }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEARTBEAT_MS = 30_000
const RING_TIMEOUT_MS = 45_000

const phase = ref<CallPhase>('idle')
const error = ref<CallErrorCode | null>(null)
const callId = ref<string | null>(null)
const media = ref<CallMedia>('audio')
const kind = ref<'dm' | 'group'>('dm')
const isCaller = ref(false)
const kwamiMode = ref<KwamiMode>('off')
const micOn = ref(true)
const cameraOn = ref(false)
const screenOn = ref(false)
const tiles = ref<CallTile[]>([])
const people = ref<Record<string, CallPeerInfo>>({})
const startedAt = ref<number | null>(null)
/** Kwami's private answers to ME (notes/silent modes never speak): shown in the panel only. */
const kwamiReplies = ref<{ id: number, text: string }[]>([])
let replySeq = 0

const room = shallowRef<LiveKitRoom | null>(null)
let lk: LiveKitModule | null = null
let heartbeat: ReturnType<typeof setInterval> | null = null
let ringTimer: ReturnType<typeof setTimeout> | null = null
let audioEls = new Map<string, HTMLMediaElement>()
let pagehideBound = false

function clearTimers(all = true): void {
  if (ringTimer) clearTimeout(ringTimer)
  ringTimer = null
  if (!all) return
  if (heartbeat) clearInterval(heartbeat)
  heartbeat = null
}

function rebuildTiles(): void {
  const r = room.value
  if (!r) { tiles.value = []; return }
  const mk = (p: import('livekit-client').Participant, local: boolean): CallTile => {
    const cam = p.getTrackPublication('camera' as Track.Source)
    const scr = p.getTrackPublication('screen_share' as Track.Source)
    const mic = p.getTrackPublication('microphone' as Track.Source)
    return {
      id: p.identity,
      kwami: !UUID_RE.test(p.identity),
      speaking: p.isSpeaking,
      micOn: !!mic && !mic.isMuted,
      video: cam && !cam.isMuted ? (cam.track?.mediaStreamTrack ?? null) : null,
      screen: scr?.track?.mediaStreamTrack ?? null,
      local
    }
  }
  tiles.value = [mk(r.localParticipant, true), ...Array.from(r.remoteParticipants.values()).map((p) => mk(p, false))]
  void resolveUnknown()
}

// Names for people who joined that we were not told about (group calls): one profiles query.
const asked = new Set<string>()
async function resolveUnknown(): Promise<void> {
  const missing = tiles.value.filter((t) => !t.local && !t.kwami && !people.value[t.id] && !asked.has(t.id)).map((t) => t.id)
  if (!missing.length) return
  for (const id of missing) asked.add(id)
  try {
    const { data } = await useSupabaseClient<Database>().from('profiles').select('id, display_name, username, avatar_url').in('id', missing)
    const next = { ...people.value }
    for (const p of data ?? []) next[p.id] = { id: p.id, name: p.display_name || p.username || '', avatarUrl: p.avatar_url }
    people.value = next
  } catch { /* tiles fall back to "Unnamed" */ }
}

function teardown(next: CallPhase = 'idle'): void {
  clearTimers()
  for (const el of audioEls.values()) { el.remove() }
  audioEls = new Map()
  const r = room.value
  room.value = null
  try { void r?.disconnect() } catch { /* already gone */ }
  tiles.value = []
  micOn.value = true
  cameraOn.value = false
  screenOn.value = false
  phase.value = next
  if (next === 'idle') {
    asked.clear()
    callId.value = null
    kwamiReplies.value = []
    kwamiMode.value = 'off'
    startedAt.value = null
    error.value = null
  }
}

function fail(code: CallErrorCode): void {
  const id = callId.value
  if (id && isCaller.value) void leaveCall(id).catch(() => {})
  teardown('error')
  error.value = code
}

async function connect(id: string, video: boolean): Promise<void> {
  phase.value = 'connecting'
  const join = await callToken(id)
  lk ??= await import('livekit-client')
  const r = new lk.Room({ adaptiveStream: true, dynacast: true })
  const { RoomEvent, Track: T } = lk
  const refresh = () => {
    rebuildTiles()
    // The caller sits in 'ringing' until someone else is actually in the room.
    if (phase.value === 'ringing' && r.remoteParticipants.size > 0) {
      clearTimers(false)
      phase.value = 'active'
      startedAt.value = Date.now()
    }
  }
  r.on(RoomEvent.TrackSubscribed, (track, _pub, participant) => {
    if (track.kind === T.Kind.Audio) {
      const el = track.attach()
      el.style.display = 'none'
      document.body.appendChild(el)
      audioEls.set(`${participant.identity}:${track.sid}`, el)
    }
    refresh()
  })
  r.on(RoomEvent.TrackUnsubscribed, (track, _pub, participant) => {
    const key = `${participant.identity}:${track.sid}`
    audioEls.get(key)?.remove()
    audioEls.delete(key)
    track.detach()
    refresh()
  })
  for (const ev of [RoomEvent.ParticipantConnected, RoomEvent.ParticipantDisconnected, RoomEvent.ActiveSpeakersChanged,
    RoomEvent.TrackMuted, RoomEvent.TrackUnmuted, RoomEvent.LocalTrackPublished, RoomEvent.LocalTrackUnpublished]) {
    r.on(ev, refresh)
  }
  r.on(RoomEvent.DataReceived, (payload, _p, _kind, topic) => {
    if (topic !== 'kwami-reply') return
    try {
      const msg = JSON.parse(new TextDecoder().decode(payload)) as { text?: unknown }
      if (typeof msg.text === 'string' && msg.text.trim()) kwamiReplies.value = [...kwamiReplies.value, { id: ++replySeq, text: msg.text.trim().slice(0, 2000) }].slice(-5)
    } catch { /* ignore malformed */ }
  })
  r.on(RoomEvent.Disconnected, () => {
    // Server-side end (the other side hung up, or the room was deleted).
    if (room.value === r) teardown(phase.value === 'active' || phase.value === 'connecting' ? 'ended' : 'idle')
  })
  await r.connect(join.url, join.token)
  room.value = r
  kwamiMode.value = join.kwamiMode
  try {
    await r.localParticipant.setMicrophoneEnabled(true)
    if (video) await r.localParticipant.setCameraEnabled(true)
    cameraOn.value = video
  } catch {
    // No mic/camera permission: stay in the call to listen, say so.
    micOn.value = false
    error.value = 'mediaDenied'
  }
  rebuildTiles()
  const waiting = isCaller.value && r.remoteParticipants.size === 0
  startedAt.value = waiting ? null : Date.now()
  phase.value = waiting ? 'ringing' : 'active'
  heartbeat = setInterval(() => { if (callId.value) void heartbeatCall(callId.value).catch(() => {}) }, HEARTBEAT_MS)
  if (!pagehideBound) {
    pagehideBound = true
    window.addEventListener('pagehide', () => { if (callId.value && phase.value !== 'idle') leaveCallBeacon(callId.value) })
  }
}

/** The UI language, so Kwami greets in it. Never throws (no i18n in a bare test). */
function currentLocale(): string | undefined {
  try { return String(useNuxtApp().$i18n.locale.value) } catch { return undefined }
}

export function callsConfigured(): boolean {
  return !!useRuntimeConfig().public.livekitUrl
}

export function useCall() {
  const busy = computed(() => phase.value !== 'idle' && phase.value !== 'ended' && phase.value !== 'error')

  /** Ring someone (or a group). Resolves once the call row exists; media connects after. */
  async function start(target: { peerId: string } | { groupId: string }, mediaKind: CallMedia, info: CallPeerInfo[] = []): Promise<void> {
    if (busy.value) return
    error.value = null
    isCaller.value = true
    media.value = mediaKind
    kind.value = 'peerId' in target ? 'dm' : 'group'
    people.value = Object.fromEntries(info.map((p) => [p.id, p]))
    phase.value = 'ringing'
    try {
      const res = await startCall(target, mediaKind)
      callId.value = res.id
      await connect(res.id, mediaKind === 'video')
      if (phase.value === 'ringing') {
        ringTimer = setTimeout(() => {
          // Nobody else joined in time: cancel the ring.
          if (phase.value === 'ringing' && callId.value) void hangup()
        }, RING_TIMEOUT_MS)
      }
    } catch (e) {
      fail(e instanceof CallApiError ? e.code : 'connectFailed')
    }
  }

  /** Answer an incoming ring (the incoming listener supplies id + who is calling). */
  async function accept(id: string, video: boolean, info: CallPeerInfo[] = [], callKind: 'dm' | 'group' = 'dm'): Promise<void> {
    if (busy.value) return
    error.value = null
    isCaller.value = false
    callId.value = id
    kind.value = callKind
    media.value = video ? 'video' : 'audio'
    people.value = { ...people.value, ...Object.fromEntries(info.map((p) => [p.id, p])) }
    phase.value = 'connecting'
    try {
      await answerCall(id, video)
      await connect(id, video)
    } catch (e) {
      fail(e instanceof CallApiError ? e.code : 'connectFailed')
    }
  }

  /** Hang up. A 1:1 call ends for both; in a group only the starter ends it for everyone. */
  async function hangup(): Promise<void> {
    const id = callId.value
    if (!id) return teardown('idle')
    const end = kind.value === 'dm' || isCaller.value
    try { await (end ? endCall(id) : leaveCall(id)) } catch { /* the tick closes it */ }
    teardown('ended')
  }

  async function toggleMic(): Promise<void> {
    const r = room.value
    if (!r) return
    micOn.value = !micOn.value
    await r.localParticipant.setMicrophoneEnabled(micOn.value).catch(() => { micOn.value = !micOn.value })
    rebuildTiles()
  }
  async function toggleCamera(): Promise<void> {
    const r = room.value
    if (!r) return
    const want = !cameraOn.value
    try { await r.localParticipant.setCameraEnabled(want); cameraOn.value = want } catch { error.value = 'mediaDenied' }
    rebuildTiles()
  }
  async function toggleScreen(): Promise<void> {
    const r = room.value
    if (!r) return
    const want = !screenOn.value
    try { await r.localParticipant.setScreenShareEnabled(want); screenOn.value = want } catch { screenOn.value = false }
    rebuildTiles()
  }

  async function setKwamiMode(mode: KwamiMode): Promise<void> {
    const id = callId.value
    if (!id) return
    const prev = kwamiMode.value
    kwamiMode.value = mode
    try { await apiSetKwami(id, mode, currentLocale()) } catch (e) {
      kwamiMode.value = prev
      error.value = e instanceof CallApiError ? e.code : 'failed'
    }
  }

  function dismiss(): void { teardown('idle') }

  return {
    phase, error, callId, media, kind, isCaller, kwamiMode, micOn, cameraOn, screenOn, tiles, people, startedAt, busy, kwamiReplies,
    start, accept, hangup, toggleMic, toggleCamera, toggleScreen, setKwamiMode, dismiss
  }
}
