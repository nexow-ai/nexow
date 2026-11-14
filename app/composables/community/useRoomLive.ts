// Live sessions in community rooms — the browser side. One session per tab, as the HOST
// (the room's owner, broadcasting) or a VIEWER (anyone who can read the room).
//
//   host:   goLive() ── screen picker FIRST (the click's user activation), then mic, then
//           camera (~/capture/mediaSources, the recorder's own rules) ── POST start ──
//           connect to LiveKit ── publish screen / camera / mic as separate tracks.
//           A 30 s heartbeat keeps the session open; a tab that vanishes stops it and the
//           server closes the session 90 s later. `pagehide` sends an end beacon anyway.
//           end() closes LiveKit's room (every viewer drops) and, when the host chose to
//           record, uploads the recording and stamps it on the session's `live` message.
//   viewer: watch() ── POST token (the server checks the viewer may read the room) ──
//           connect ── subscribe; the stage attaches the tracks it gets.
//
// livekit-client is loaded on demand (prepare()), never in the boot bundle. The singleton
// state lives at module level, like useScreenRecorder: the room thread mounts and unmounts,
// the broadcast goes on.

import { computed, ref, shallowRef } from 'vue'
import type { LocalTrackPublication, RemoteParticipant, RemoteTrack, RemoteTrackPublication, Room as LiveKitRoom } from 'livekit-client'
import { isRecorderBusy, setRoomLiveBusy } from '~/capture/captureLock'
import { classifyDisplayCaptureError } from '~/capture/captureErrors'
import { cameraConstraints, displayMediaOptions, MIC_CONSTRAINTS, newCaptureController } from '~/capture/mediaSources'
import { extensionForMime } from '~/capture/recorderCodecs'
import { uploadResumable } from '~/capture/resumableUpload'
import {
  endLive,
  endLiveBeacon,
  heartbeatLive,
  joinLive,
  LiveApiError,
  startLive,
  type LiveErrorCode,
  type LiveSources
} from '~/community/live/liveApi'
import { startLiveRecording, type LiveRecording, type LiveRecordingLimit } from '~/community/live/liveRecording'
import type { Database } from '~/types/database.types'

type LiveKitModule = typeof import('livekit-client')

export type LivePhase = 'idle' | 'starting' | 'live' | 'ending' | 'ended' | 'error'
export type LiveRole = 'host' | 'viewer'

/** Everything the live UI can say went wrong (community.chat.live.errors.*). */
export type LiveError =
  | LiveErrorCode
  | 'unsupported'
  | 'recorderBusy'
  | 'screenFailed'
  | 'connectFailed'
  | 'connectionLost'

/** A heads-up that doesn't stop the session (community.chat.live.notices.*). */
export type LiveNotice = 'micUnavailable' | 'cameraUnavailable' | 'recordingUnsupported' | 'recordingLimit'

export interface RemoteMedia {
  id: string
  source: 'screen' | 'camera' | 'audio'
  track: RemoteTrack
  muted: boolean
  /** Whose it is: the host's picture leads the stage, co-hosts' cameras get tiles (0211). */
  participantId: string
}

/** One person's place on the stage of a session (0211's chat_room_live_stage). */
export interface StageEntry {
  profileId: string
  state: 'raised' | 'invited' | 'on_stage' | 'left' | 'removed' | 'declined'
  name: string | null
  avatarUrl: string | null
}

/** A reaction floating over the stream. */
export interface LiveBurst {
  id: number
  emoji: string
  count: number
}

interface LocalMedia {
  screen: MediaStreamTrack | null
  screenAudio: MediaStreamTrack | null
  camera: MediaStreamTrack | null
  mic: MediaStreamTrack | null
}

export type RecordingState =
  | { state: 'off' }
  | { state: 'recording' }
  | { state: 'uploading'; bytes: number; sent: number }
  | { state: 'posted'; url: string }
  | { state: 'failed'; blobUrl: string; fileName: string }

const HEARTBEAT_MS = 30_000
const COUNT_MS = 5_000
const NO_LOCAL: LocalMedia = { screen: null, screenAudio: null, camera: null, mic: null }

const phase = ref<LivePhase>('idle')
const role = ref<LiveRole | null>(null)
const roomId = ref<string | null>(null)
const sessionId = ref<string | null>(null)
const startedAt = ref<number | null>(null)
const viewers = ref(0)
const error = ref<LiveError | null>(null)
const notice = ref<LiveNotice | null>(null)
const audioBlocked = ref(false)
const local = shallowRef<LocalMedia>(NO_LOCAL)
const muted = ref({ camera: false, mic: false })
const remote = shallowRef<RemoteMedia[]>([])
const endedInfo = ref<{ durationMs: number } | null>(null)
const recording = shallowRef<RecordingState>({ state: 'off' })
/** The signed-in user's OWN session in this room, opened by another tab (or before a reload). */
const hostElsewhere = ref<{ roomId: string; sessionId: string } | null>(null)
/** The session's host (a viewer learns it from /live/token). */
const hostId = ref<string | null>(null)
/** This viewer was brought on stage and publishes camera + mic (0211). */
const isCohost = ref(false)
const stage = shallowRef<StageEntry[]>([])
const bursts = shallowRef<LiveBurst[]>([])
let stageChannel: { unsubscribe: () => unknown } | null = null
let reactionChannel: { unsubscribe: () => unknown } | null = null
let burstSeq = 0
let pendingReaction: { emoji: string, count: number, timer: ReturnType<typeof setTimeout> } | null = null

let lk: LiveKitModule | null = null
let lkLoading: Promise<LiveKitModule> | null = null
let room: LiveKitRoom | null = null
let epoch = 0
let peak = 0
let heartbeatTimer: ReturnType<typeof setInterval> | null = null
let countTimer: ReturnType<typeof setInterval> | null = null
let recorder: LiveRecording | null = null
let pagehideArmed = false

// Captured from the first useRoomLive() call (setup context); the actions run later, from
// clicks and timers, where Nuxt's composables can't be called.
let supabase: ReturnType<typeof useSupabaseClient<Database>> | null = null
let currentUserId: () => string | null = () => null
let wake: { requestHold: (tag: string) => void; releaseHold: (tag: string) => void } | null = null
let publicConfig: { supabase?: { url?: string; key?: string } } | null = null

/** Load livekit-client ahead of the click (a slow import between the click and the screen
 *  picker would cost the picker its user activation). */
export function prepareRoomLive(): Promise<LiveKitModule> {
  if (lk) return Promise.resolve(lk)
  lkLoading ??= import('livekit-client').then((m) => (lk = m))
  return lkLoading
}

function isActive(): boolean {
  return phase.value === 'starting' || phase.value === 'live' || phase.value === 'ending'
}

function setHosting(on: boolean): void {
  setRoomLiveBusy(on)
  if (on) wake?.requestHold('room-live')
  else wake?.releaseHold('room-live')
}

function stopTracks(media: LocalMedia): void {
  for (const t of [media.screen, media.screenAudio, media.camera, media.mic]) t?.stop()
}

async function openTrack(kind: 'mic' | 'camera'): Promise<MediaStreamTrack | null> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia(
      kind === 'mic' ? { audio: MIC_CONSTRAINTS, video: false } : { audio: false, video: cameraConstraints(1280, 720) }
    )
    return (kind === 'mic' ? stream.getAudioTracks() : stream.getVideoTracks())[0] ?? null
  } catch {
    notice.value = kind === 'mic' ? 'micUnavailable' : 'cameraUnavailable'
    return null
  }
}

function updateViewers(): void {
  // Viewers join HIDDEN (their tokens say so — see server/utils/livekit.ts): nobody sees them
  // in remoteParticipants, so an audience of N costs N updates, not N². The count is the
  // server's instead — everyone in the room but the host. It lands a few seconds after
  // joining (LiveKit's room updates, no event: hence the poll); until then a viewer counts
  // themself.
  if (!room) {
    viewers.value = 0
    return
  }
  const n = room.numParticipants
  viewers.value = n > 0 ? Math.max(0, n - 1) : role.value === 'viewer' ? 1 : 0
  if (role.value === 'host') peak = Math.max(peak, viewers.value)
}

function stopCounting(): void {
  if (countTimer) clearInterval(countTimer)
  countTimer = null
}

function startCounting(): void {
  stopCounting()
  updateViewers()
  countTimer = setInterval(updateViewers, COUNT_MS)
}

function sourceOf(publication: RemoteTrackPublication): RemoteMedia['source'] | null {
  if (!lk) return null
  switch (publication.source) {
    case lk.Track.Source.ScreenShare: return 'screen'
    case lk.Track.Source.Camera: return 'camera'
    case lk.Track.Source.Microphone:
    case lk.Track.Source.ScreenShareAudio: return 'audio'
    default: return null
  }
}

function setRemoteMuted(publication: { trackSid: string }, isMuted: boolean): void {
  remote.value = remote.value.map((m) => (m.id === publication.trackSid ? { ...m, muted: isMuted } : m))
}

function wireRoom(r: LiveKitRoom, mine: number): void {
  const E = lk!.RoomEvent
  r.on(E.TrackSubscribed, (track: RemoteTrack, publication: RemoteTrackPublication, participant: RemoteParticipant) => {
    const source = sourceOf(publication)
    if (!source) return
    remote.value = [
      ...remote.value.filter((m) => m.id !== publication.trackSid),
      { id: publication.trackSid, source, track, muted: publication.isMuted, participantId: participant?.identity ?? '' }
    ]
  })
  r.on(E.TrackUnsubscribed, (track: RemoteTrack, publication: RemoteTrackPublication) => {
    track.detach()
    remote.value = remote.value.filter((m) => m.id !== publication.trackSid)
  })
  r.on(E.TrackMuted, (publication, participant) => {
    if (participant !== r.localParticipant) setRemoteMuted(publication, true)
  })
  r.on(E.TrackUnmuted, (publication, participant) => {
    if (participant !== r.localParticipant) setRemoteMuted(publication, false)
  })
  r.on(E.ParticipantConnected, (_p: RemoteParticipant) => updateViewers())
  r.on(E.ParticipantDisconnected, (_p: RemoteParticipant) => updateViewers())
  r.on(E.AudioPlaybackStatusChanged, () => {
    audioBlocked.value = !r.canPlaybackAudio
  })
  r.on(E.Disconnected, () => {
    // Our own disconnect() bumped the epoch first; anything else is the session ending
    // under us (the host ended, the room was closed, the network gave up).
    if (mine !== epoch) return
    if (role.value === 'host') void finishHost('connectionLost')
    else if (isCohost.value && roomId.value) {
      // Taken off the stage (the server dropped the publishing connection): watch again, as
      // a viewer, if the session's still on.
      const rid = roomId.value
      finishViewer()
      void watch(rid)
    } else finishViewer()
  })
}

function clearHeartbeat(): void {
  if (heartbeatTimer) clearInterval(heartbeatTimer)
  heartbeatTimer = null
  stopCounting()
}

function onPagehide(): void {
  if (role.value === 'host' && roomId.value && sessionId.value) endLiveBeacon(roomId.value, sessionId.value, peak)
}

function armPagehide(on: boolean): void {
  if (typeof window === 'undefined' || on === pagehideArmed) return
  pagehideArmed = on
  if (on) window.addEventListener('pagehide', onPagehide)
  else window.removeEventListener('pagehide', onPagehide)
}

function reset(): void {
  stopCounting()
  stopStageAndReactions()
  hostId.value = null
  isCohost.value = false
  role.value = null
  roomId.value = null
  sessionId.value = null
  startedAt.value = null
  viewers.value = 0
  remote.value = []
  local.value = NO_LOCAL
  muted.value = { camera: false, mic: false }
  audioBlocked.value = false
  peak = 0
}

// ── Host ──────────────────────────────────────────────────────────────────────────────

export interface GoLiveOptions {
  roomId: string
  screen: boolean
  camera: boolean
  mic: boolean
  record: boolean
}

/**
 * Go live. Call it straight from the click — the screen picker must be the first thing
 * awaited — after prepareRoomLive() has resolved. Resolves true once broadcasting.
 */
async function goLive(o: GoLiveOptions): Promise<boolean> {
  if (isActive()) return false
  if (!lk || typeof navigator === 'undefined' || !navigator.mediaDevices) {
    error.value = 'unsupported'
    phase.value = 'error'
    return false
  }
  if (!o.screen && !o.camera) {
    error.value = 'noSources'
    phase.value = 'error'
    return false
  }
  if (isRecorderBusy()) {
    error.value = 'recorderBusy'
    phase.value = 'error'
    return false
  }
  const mine = ++epoch
  reset()
  phase.value = 'starting'
  role.value = 'host'
  roomId.value = o.roomId
  error.value = null
  notice.value = null
  endedInfo.value = null
  hostElsewhere.value = null
  recording.value = { state: 'off' }
  setHosting(true)

  const media: LocalMedia = { ...NO_LOCAL }
  const fail = (code: LiveError | null) => {
    stopTracks(media)
    setHosting(false)
    if (mine !== epoch) return false
    reset()
    error.value = code
    phase.value = code ? 'error' : 'idle'
    return false
  }

  if (o.screen) {
    try {
      const display = await navigator.mediaDevices.getDisplayMedia(displayMediaOptions({
        wholeScreen: true,
        withAudio: true,
        allowSurfaceSwitch: true,
        controller: newCaptureController()
      }))
      media.screen = display.getVideoTracks()[0] ?? null
      media.screenAudio = display.getAudioTracks()[0] ?? null
      if (media.screen) media.screen.contentHint = 'detail'
    } catch (e) {
      return fail(classifyDisplayCaptureError(e) === 'cancelled' ? null : 'screenFailed')
    }
  }
  if (o.mic) media.mic = await openTrack('mic')
  if (o.camera) media.camera = await openTrack('camera')
  if (!media.screen && !media.camera) return fail('noSources')
  if (mine !== epoch) return fail(null)
  local.value = { ...media }

  let join
  try {
    join = await startLive(o.roomId, { screen: !!media.screen, camera: !!media.camera, mic: !!media.mic }, o.record)
  } catch (e) {
    return fail(e instanceof LiveApiError ? e.code : 'failed')
  }
  if (mine !== epoch) {
    void endLive(o.roomId, join.sessionId).catch(() => {})
    return fail(null)
  }
  sessionId.value = join.sessionId

  const r = new lk.Room({ adaptiveStream: true, dynacast: true })
  room = r
  wireRoom(r, mine)
  try {
    await r.connect(join.url, join.token)
    const S = lk.Track.Source
    if (media.screen) await r.localParticipant.publishTrack(media.screen, { source: S.ScreenShare, simulcast: true, name: 'screen' })
    if (media.screenAudio) await r.localParticipant.publishTrack(media.screenAudio, { source: S.ScreenShareAudio, name: 'screen-audio' })
    if (media.camera) await r.localParticipant.publishTrack(media.camera, { source: S.Camera, simulcast: true, name: 'camera' })
    if (media.mic) await r.localParticipant.publishTrack(media.mic, { source: S.Microphone, name: 'mic' })
  } catch {
    epoch++
    void r.disconnect()
    room = null
    void endLive(o.roomId, join.sessionId).catch(() => {})
    return fail('connectFailed')
  }
  if (mine !== epoch) return false

  media.screen?.addEventListener('ended', onScreenEnded)
  phase.value = 'live'
  startedAt.value = Date.now()
  startCounting()
  armPagehide(true)
  heartbeatTimer = setInterval(() => void beat(mine), HEARTBEAT_MS)
  if (o.record) startRecordingNow()
  return true
}

async function beat(mine: number): Promise<void> {
  if (mine !== epoch || !roomId.value || !sessionId.value) return
  try {
    const live = await heartbeatLive(roomId.value, sessionId.value)
    if (!live && mine === epoch) void finishHost(null)
  } catch {
    // A missed beat is fine (the server allows three); the next one retries.
  }
}

function startRecordingNow(): void {
  const audio = [local.value.mic, local.value.screenAudio].filter((t): t is MediaStreamTrack => !!t)
  recorder = startLiveRecording({ screen: local.value.screen, camera: local.value.camera }, audio, (_limit: LiveRecordingLimit) => {
    notice.value = 'recordingLimit'
  })
  if (!recorder) {
    notice.value = 'recordingUnsupported'
    return
  }
  recording.value = { state: 'recording' }
}

function publication(source: 'mic' | 'camera'): LocalTrackPublication | undefined {
  if (!room || !lk) return undefined
  return room.localParticipant.getTrackPublication(source === 'mic' ? lk.Track.Source.Microphone : lk.Track.Source.Camera)
}

/** Mute / unmute the mic; opens it when the session started without one. */
async function toggleMic(): Promise<void> {
  if (role.value !== 'host' || phase.value !== 'live' || !room || !lk) return
  if (!local.value.mic) {
    const track = await openTrack('mic')
    if (!track || !room) return
    local.value = { ...local.value, mic: track }
    await room.localParticipant.publishTrack(track, { source: lk.Track.Source.Microphone, name: 'mic' })
    muted.value = { ...muted.value, mic: false }
    return
  }
  const pub = publication('mic')
  if (!pub) return
  if (muted.value.mic) await pub.unmute()
  else await pub.mute()
  muted.value = { ...muted.value, mic: !muted.value.mic }
}

/** Camera off / on; opens it when the session started without one. */
async function toggleCamera(): Promise<void> {
  if (role.value !== 'host' || phase.value !== 'live' || !room || !lk) return
  if (!local.value.camera) {
    const track = await openTrack('camera')
    if (!track || !room) return
    local.value = { ...local.value, camera: track }
    await room.localParticipant.publishTrack(track, { source: lk.Track.Source.Camera, simulcast: true, name: 'camera' })
    muted.value = { ...muted.value, camera: false }
    recorder?.setSources({ screen: local.value.screen, camera: track })
    return
  }
  // Turning the camera off when it is the only picture would leave viewers on black.
  if (!muted.value.camera && !local.value.screen) return
  const pub = publication('camera')
  if (!pub) return
  if (muted.value.camera) await pub.unmute()
  else await pub.mute()
  muted.value = { ...muted.value, camera: !muted.value.camera }
}

/** Stop sharing the screen, or share one (the click opens the picker). */
async function toggleScreen(): Promise<void> {
  if (role.value !== 'host' || phase.value !== 'live' || !room || !lk) return
  if (local.value.screen) {
    if (!local.value.camera || muted.value.camera) return
    await dropScreen()
    return
  }
  let display: MediaStream
  try {
    display = await navigator.mediaDevices.getDisplayMedia(displayMediaOptions({
      wholeScreen: true,
      withAudio: false,
      allowSurfaceSwitch: true,
      controller: newCaptureController()
    }))
  } catch {
    return
  }
  const track = display.getVideoTracks()[0]
  if (!track || !room) {
    track?.stop()
    return
  }
  track.contentHint = 'detail'
  track.addEventListener('ended', onScreenEnded)
  local.value = { ...local.value, screen: track }
  await room.localParticipant.publishTrack(track, { source: lk.Track.Source.ScreenShare, simulcast: true, name: 'screen' })
  recorder?.setSources({ screen: track, camera: local.value.camera })
}

async function dropScreen(): Promise<void> {
  const track = local.value.screen
  if (!track) return
  track.removeEventListener('ended', onScreenEnded)
  local.value = { ...local.value, screen: null }
  recorder?.setSources({ screen: null, camera: local.value.camera })
  await room?.localParticipant.unpublishTrack(track, true).catch(() => undefined)
  track.stop()
}

/** The browser's own "Stop sharing": keep going on the camera, or end when that was all. */
function onScreenEnded(): void {
  if (role.value !== 'host' || phase.value !== 'live') return
  if (local.value.camera && !muted.value.camera) void dropScreen()
  else void end()
}

/** End the broadcast (host). */
function end(): Promise<void> {
  return finishHost(null)
}

async function finishHost(reason: LiveError | null): Promise<void> {
  if (role.value !== 'host' || !isActive() || phase.value === 'ending') return
  const rid = roomId.value
  const sid = sessionId.value
  epoch++
  phase.value = 'ending'
  clearHeartbeat()
  armPagehide(false)

  const r = room
  room = null
  void r?.disconnect()
  const durationMs = startedAt.value ? Date.now() - startedAt.value : 0
  if (rid && sid) await endLive(rid, sid, { peakViewers: peak }).catch(() => undefined)

  const rec = recorder
  recorder = null
  const blob = rec ? await rec.stop() : null
  stopTracks(local.value)
  local.value = NO_LOCAL
  setHosting(false)
  endedInfo.value = { durationMs }
  error.value = reason
  phase.value = 'ended'
  if (blob && rid && sid) await postRecording(blob, rid, sid)
}

async function postRecording(blob: Blob, rid: string, sid: string): Promise<void> {
  const uid = currentUserId()
  const mime = blob.type || 'video/webm'
  const fileName = `nexow-live-${sid.slice(0, 8)}.${extensionForMime(mime)}`
  const fallback = () => {
    recording.value = { state: 'failed', blobUrl: URL.createObjectURL(blob), fileName }
  }
  const project = publicConfig?.supabase
  if (!uid || !supabase || !project?.url) return fallback()
  const accessToken = (await supabase.auth.getSession()).data.session?.access_token
  if (!accessToken) return fallback()
  recording.value = { state: 'uploading', bytes: blob.size, sent: 0 }
  const path = `${uid}/room-live/${sid}.${extensionForMime(mime)}`
  // Resumable (TUS, 6 MB chunks): a recording runs to hundreds of MB, and one dropped
  // request shouldn't cost the whole upload.
  try {
    await uploadResumable({
      supabaseUrl: project.url,
      apiKey: project.key,
      accessToken,
      bucket: 'profile-posts',
      objectName: path,
      file: blob,
      contentType: mime.split(';')[0]!,
      cacheControl: '31536000',
      upsert: true,
      onProgress: (sent) => {
        recording.value = { state: 'uploading', bytes: blob.size, sent }
      }
    })
  } catch {
    return fallback()
  }
  const url = supabase.storage.from('profile-posts').getPublicUrl(path).data.publicUrl
  try {
    await endLive(rid, sid, { recordingUrl: url })
    recording.value = { state: 'posted', url }
  } catch {
    fallback()
  }
}

// ── Viewer ────────────────────────────────────────────────────────────────────────────

/** Watch `rid`'s live session. Quietly does nothing when the room isn't live. */
async function watch(rid: string): Promise<void> {
  if (role.value === 'host' && isActive()) return
  if (role.value === 'viewer' && roomId.value === rid && isActive()) return
  if (role.value === 'viewer') leave()
  const mine = ++epoch
  reset()
  phase.value = 'starting'
  role.value = 'viewer'
  roomId.value = rid
  error.value = null
  endedInfo.value = null
  hostElsewhere.value = null

  let join
  try {
    join = await joinLive(rid)
  } catch (e) {
    if (mine !== epoch) return
    const code = e instanceof LiveApiError ? e.code : 'failed'
    reset()
    error.value = code === 'notLive' ? null : code
    phase.value = code === 'notLive' ? 'idle' : 'error'
    return
  }
  if (mine !== epoch) return
  if (join.role === 'host') {
    // Our own session from another tab or before a reload: nothing to watch here, but
    // the stage can offer to end it.
    reset()
    hostElsewhere.value = { roomId: rid, sessionId: join.sessionId }
    phase.value = 'idle'
    return
  }

  let mod: LiveKitModule
  try {
    mod = await prepareRoomLive()
  } catch {
    if (mine === epoch) { reset(); error.value = 'unsupported'; phase.value = 'error' }
    return
  }
  if (mine !== epoch) return
  sessionId.value = join.sessionId
  hostId.value = join.hostId
  startedAt.value = Date.parse(join.startedAt) || Date.now()
  const r = new mod.Room({ adaptiveStream: true, dynacast: true })
  room = r
  wireRoom(r, mine)
  try {
    await r.connect(join.url, join.token)
  } catch {
    if (mine !== epoch) return
    room = null
    reset()
    error.value = 'connectFailed'
    phase.value = 'error'
    return
  }
  if (mine !== epoch) {
    void r.disconnect()
    return
  }
  phase.value = 'live'
  audioBlocked.value = !r.canPlaybackAudio
  startCounting()
  startStageAndReactions(rid, join.sessionId)
  // On stage: the token publishes camera and mic only (0211).
  if (join.role === 'cohost') {
    isCohost.value = true
    const camera = await openTrack('camera')
    const mic = await openTrack('mic')
    if (mine !== epoch || !room) {
      camera?.stop()
      mic?.stop()
      return
    }
    local.value = { ...NO_LOCAL, camera, mic }
    try {
      if (camera) await r.localParticipant.publishTrack(camera, { source: mod.Track.Source.Camera, simulcast: true, name: 'camera' })
      if (mic) await r.localParticipant.publishTrack(mic, { source: mod.Track.Source.Microphone, name: 'mic' })
    } catch {
      notice.value = 'cameraUnavailable'
    }
  }
}

// ── The stage and reactions (0211) ─────────────────────────────────────────────────────

function stopStageAndReactions(): void {
  void stageChannel?.unsubscribe()
  void reactionChannel?.unsubscribe()
  stageChannel = null
  reactionChannel = null
  stage.value = []
  bursts.value = []
  if (pendingReaction) clearTimeout(pendingReaction.timer)
  pendingReaction = null
}

type StageRow = { profile_id: string, state: StageEntry['state'] }

async function stageNames(rows: StageRow[]): Promise<StageEntry[]> {
  const ids = rows.map((r) => r.profile_id)
  const people = new Map<string, { name: string | null, avatar: string | null }>()
  if (ids.length && supabase) {
    const { data } = await supabase.from('profiles').select('id, username, display_name, avatar_url').in('id', ids)
    for (const p of data ?? []) people.set(p.id, { name: p.display_name || p.username, avatar: p.avatar_url })
  }
  return rows.map((r) => ({ profileId: r.profile_id, state: r.state, name: people.get(r.profile_id)?.name ?? null, avatarUrl: people.get(r.profile_id)?.avatar ?? null }))
}

function startStageAndReactions(rid: string, sid: string): void {
  if (!supabase || !import.meta.client) return
  stopStageAndReactions()
  // Extras on top of watching: whatever goes wrong here (0211 not applied yet, realtime
  // down) must never cost the viewer the stream.
  try {
    subscribeStageAndReactions(rid, sid)
  } catch (err) {
    console.warn('[room-live] stage/reactions unavailable', err)
  }
}

function subscribeStageAndReactions(rid: string, sid: string): void {
  if (!supabase) return
  const db = supabase
  const mine = epoch
  void db.from('chat_room_live_stage').select('profile_id, state').eq('session_id', sid).then(async ({ data, error: err }) => {
    if (err || mine !== epoch) return
    stage.value = await stageNames((data ?? []) as StageRow[])
  })
  stageChannel = db
    .channel(`room-live-stage-${sid}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_room_live_stage', filter: `session_id=eq.${sid}` }, (payload) => {
      const row = payload.new as StageRow | null
      if (!row?.profile_id || mine !== epoch) return
      void stageNames([row]).then(([entry]) => {
        if (!entry || mine !== epoch) return
        stage.value = [...stage.value.filter((e) => e.profileId !== entry.profileId), entry]
        // Accepted on another device, or invited and accepted here: join with the new token.
        if (entry.profileId === currentUserId() && entry.state === 'on_stage' && role.value === 'viewer' && !isCohost.value) void rejoin()
      })
    })
    .subscribe()
  reactionChannel = db
    .channel(`room-live:${rid}`, { config: { private: true } })
    .on('broadcast', { event: 'reaction' }, (payload) => {
      const p = payload.payload as { emoji?: unknown, count?: unknown } | undefined
      if (typeof p?.emoji !== 'string' || mine !== epoch) return
      const burst: LiveBurst = { id: ++burstSeq, emoji: p.emoji, count: Math.min(10, Math.max(1, Number(p.count) || 1)) }
      bursts.value = [...bursts.value.slice(-39), burst]
      setTimeout(() => { bursts.value = bursts.value.filter((b) => b.id !== burst.id) }, 2600)
    })
    .subscribe()
}

/** Watch the same session again (a new token: on stage, or back to the audience). */
async function rejoin(): Promise<void> {
  const rid = roomId.value
  if (!rid) return
  leave()
  await watch(rid)
}

async function stageRpc(fn: string, args: Record<string, unknown>): Promise<{ error?: string }> {
  if (!supabase) return { error: 'failed' }
  const { error: err } = await (supabase.rpc as unknown as (f: string, a: Record<string, unknown>) => Promise<{ error: { message?: string } | null }>)(fn, args)
  if (!err) return {}
  const message = err.message ?? ''
  if (message.includes('stage_full')) return { error: 'stageFull' }
  if (message.includes('rate_limited')) return { error: 'rateLimited' }
  if (message.includes('not_allowed')) return { error: 'notAllowed' }
  return { error: 'failed' }
}

/** A viewer raises (or lowers) a hand to speak. */
function raiseHand(raised: boolean): Promise<{ error?: string }> {
  return stageRpc('raise_live_hand', { p_session: sessionId.value, p_raised: raised })
}

/** The host brings someone on stage (they're asked first). */
function inviteToStage(profileId: string): Promise<{ error?: string }> {
  return stageRpc('invite_to_live_stage', { p_session: sessionId.value, p_profile: profileId })
}

/** The invitee's answer; yes reconnects with a publishing token. */
async function answerStage(accept: boolean): Promise<{ error?: string }> {
  const res = await stageRpc('respond_live_stage', { p_session: sessionId.value, p_accept: accept })
  if (!res.error && accept) await rejoin()
  return res
}

/** Off the stage: the host takes someone off, or a co-host steps down (then rejoins as a viewer). */
async function leaveStage(profileId?: string): Promise<{ error?: string }> {
  const rid = roomId.value
  const sid = sessionId.value
  if (!rid || !sid) return { error: 'failed' }
  try {
    await $fetch<unknown>(`/api/rooms/${encodeURIComponent(rid)}/live/stage`, { method: 'POST', body: { sessionId: sid, ...(profileId ? { profileId } : {}) } })
  } catch {
    return { error: 'failed' }
  }
  if (!profileId && isCohost.value) await rejoin()
  return {}
}

/** Send an emoji over the stream. Taps within 400 ms go out as one (count up to 10). */
function sendReaction(emoji: string): void {
  const sid = sessionId.value
  if (!sid || !supabase) return
  if (pendingReaction && pendingReaction.emoji === emoji && pendingReaction.count < 10) {
    pendingReaction.count++
    return
  }
  if (pendingReaction) {
    clearTimeout(pendingReaction.timer)
    flushReaction(sid)
  }
  pendingReaction = { emoji, count: 1, timer: setTimeout(() => flushReaction(sid), 400) }
}

function flushReaction(sid: string): void {
  const p = pendingReaction
  pendingReaction = null
  if (!p || !supabase) return
  void supabase.rpc('send_live_reaction', { p_session: sid, p_emoji: p.emoji, p_count: p.count })
}

function finishViewer(): void {
  const durationMs = startedAt.value ? Date.now() - startedAt.value : 0
  epoch++
  room = null
  for (const m of remote.value) m.track.detach()
  const rid = roomId.value
  reset()
  roomId.value = rid
  endedInfo.value = { durationMs }
  phase.value = 'ended'
}

/** Stop watching. */
function leave(): void {
  if (role.value !== 'viewer') return
  epoch++
  const r = room
  room = null
  for (const m of remote.value) m.track.detach()
  void r?.disconnect()
  reset()
  phase.value = 'idle'
}

/** Unblock audio (browsers hold it until a click). */
async function startAudio(): Promise<void> {
  if (!room) return
  await room.startAudio().catch(() => undefined)
  audioBlocked.value = !room.canPlaybackAudio
}

/** End the user's own session that another tab (or a reload) left open. */
async function endElsewhere(): Promise<void> {
  const open = hostElsewhere.value
  if (!open) return
  hostElsewhere.value = null
  await endLive(open.roomId, open.sessionId).catch(() => undefined)
}

/** Back to idle after the ended / error card is dismissed. */
function dismiss(): void {
  if (isActive()) return
  const rec = recording.value
  if (rec.state === 'failed') URL.revokeObjectURL(rec.blobUrl)
  recording.value = { state: 'off' }
  reset()
  error.value = null
  notice.value = null
  endedInfo.value = null
  phase.value = 'idle'
}

/**
 * Account switch: the broadcast (or the watching) belongs to the account that started it.
 * Ends a host's session without uploading the recording.
 */
export function abortRoomLive(): void {
  if (role.value === 'host' && isActive()) {
    const rid = roomId.value
    const sid = sessionId.value
    epoch++
    clearHeartbeat()
    armPagehide(false)
    const r = room
    room = null
    void r?.disconnect()
    if (rid && sid) void endLive(rid, sid, { peakViewers: peak }).catch(() => undefined)
    const rec = recorder
    recorder = null
    void rec?.stop()
    stopTracks(local.value)
    setHosting(false)
  } else if (role.value === 'viewer') {
    leave()
  }
  reset()
  error.value = null
  notice.value = null
  endedInfo.value = null
  hostElsewhere.value = null
  recording.value = { state: 'off' }
  phase.value = 'idle'
}

/** LiveKit is configured on this deploy (no URL → no "Go live", no stage). */
export function roomLiveConfigured(): boolean {
  const url = useRuntimeConfig().public.livekitUrl
  return typeof url === 'string' && url.length > 0
}

export function useRoomLive() {
  if (!supabase && import.meta.client) {
    supabase = useSupabaseClient<Database>()
    const auth = useAuth()
    currentUserId = () => auth.userId.value ?? null
    wake = useWakeLock()
    publicConfig = useRuntimeConfig().public as typeof publicConfig
  }
  // The host's picture leads; co-hosts' cameras are tiles beside it.
  const fromHost = (m: RemoteMedia) => !hostId.value || !m.participantId || m.participantId === hostId.value
  const screenTrack = computed(() => remote.value.find((m) => m.source === 'screen' && !m.muted && fromHost(m)) ?? null)
  const cameraTrack = computed(() => remote.value.find((m) => m.source === 'camera' && !m.muted && fromHost(m)) ?? null)
  const cohostCameras = computed(() => remote.value.filter((m) => m.source === 'camera' && !m.muted && !fromHost(m)))
  const myStage = computed(() => stage.value.find((e) => e.profileId === currentUserId()) ?? null)
  const raisedHands = computed(() => stage.value.filter((e) => e.state === 'raised'))
  const onStage = computed(() => stage.value.filter((e) => e.state === 'on_stage' || e.state === 'invited'))
  const audioTracks = computed(() => remote.value.filter((m) => m.source === 'audio'))
  return {
    phase,
    role,
    roomId,
    sessionId,
    startedAt,
    viewers,
    error,
    notice,
    audioBlocked,
    local,
    muted,
    remote,
    screenTrack,
    cameraTrack,
    audioTracks,
    endedInfo,
    recording,
    hostElsewhere,
    hostId,
    isCohost,
    stage,
    myStage,
    raisedHands,
    onStage,
    cohostCameras,
    bursts,
    raiseHand,
    inviteToStage,
    answerStage,
    leaveStage,
    sendReaction,
    prepare: prepareRoomLive,
    goLive,
    toggleMic,
    toggleCamera,
    toggleScreen,
    end,
    watch,
    leave,
    startAudio,
    endElsewhere,
    dismiss
  }
}

export type { LiveSources }
