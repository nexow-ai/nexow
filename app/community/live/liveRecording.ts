// The host's optional recording of a room live session, made in the host's own browser.
//
// The live session publishes the screen and the camera as SEPARATE tracks (viewers lay them
// out themselves), so a recording has to put them back together: a canvas paints the screen
// letterboxed, with the camera as a circle in the corner (or the camera alone when there is
// no screen), clocked by the recorder's Worker frame ticker so a backgrounded tab keeps
// recording. The mic and any shared tab audio are mixed into one track.
//
// It stops on its own at LIVE_RECORDING_MAX_MS / _BYTES — the live session goes on — because
// the file is held in memory until the upload, and the upload is one request.

import { startFrameTicker, type FrameTicker } from '~/capture/frameTicker'
import { withRepairedDuration } from '~/capture/mp4Duration'
import { containRect } from '~/capture/pipLayout'
import { pickRecorderMime } from '~/capture/recorderCodecs'
import { AUDIO_BITS_PER_SECOND } from '~/capture/recorderLimits'

export const LIVE_RECORDING_MAX_MS = 30 * 60 * 1000
export const LIVE_RECORDING_MAX_BYTES = 280 * 1024 * 1024

/** 720p at ~1 Mbit/s: screen content compresses well, and 30 minutes stays near 230 MB. */
export const LIVE_RECORDING_PROFILE = { width: 1280, height: 720, frameRate: 30, videoBitsPerSecond: 1_000_000 } as const

export type LiveRecordingLimit = 'duration' | 'size'

export interface LiveRecordingSources {
  screen: MediaStreamTrack | null
  camera: MediaStreamTrack | null
}

export interface LiveRecording {
  readonly mimeType: string
  bytes: () => number
  /** Swap the pictured sources (the screen re-picked, the camera turned on). */
  setSources: (sources: LiveRecordingSources) => void
  /** Finish and hand back the file (null when nothing was recorded). */
  stop: () => Promise<Blob | null>
}

/** Where the camera circle sits on a W×H frame: bottom-right, a fifth of the short edge. Pure. */
export function cameraCircle(width: number, height: number): { x: number; y: number; d: number } {
  const short = Math.min(width, height)
  const d = Math.round(short * 0.22)
  const inset = Math.round(short * 0.04)
  return { x: width - d - inset, y: height - d - inset, d }
}

/** The source crop that makes a `sw×sh` picture COVER a `d×d` square. Pure. */
export function coverSquare(sw: number, sh: number): { sx: number; sy: number; size: number } {
  const size = Math.min(sw, sh)
  return { sx: (sw - size) / 2, sy: (sh - size) / 2, size }
}

function videoFor(track: MediaStreamTrack | null): HTMLVideoElement | null {
  if (!track) return null
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = new MediaStream([track])
  void video.play().catch(() => {})
  return video
}

function drop(video: HTMLVideoElement | null): void {
  if (!video) return
  video.pause()
  video.srcObject = null
}

/**
 * Start recording `sources` with `audio` mixed in. Null when this browser can't record
 * (no MediaRecorder / no codec / no canvas capture).
 */
export function startLiveRecording(
  sources: LiveRecordingSources,
  audio: MediaStreamTrack[],
  onLimit: (limit: LiveRecordingLimit) => void
): LiveRecording | null {
  if (typeof MediaRecorder === 'undefined' || typeof document === 'undefined') return null
  const requested = pickRecorderMime()
  if (!requested) return null

  const { width: W, height: H, frameRate } = LIVE_RECORDING_PROFILE
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx || typeof canvas.captureStream !== 'function') return null

  let screen = { track: sources.screen, video: videoFor(sources.screen) }
  let camera = { track: sources.camera, video: videoFor(sources.camera) }

  const showing = (s: { track: MediaStreamTrack | null; video: HTMLVideoElement | null }) =>
    !!s.track && !!s.video && s.track.readyState === 'live' && s.track.enabled && s.video.videoWidth > 0

  function draw(): void {
    if (!ctx) return
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, W, H)
    const screenOn = showing(screen)
    const cameraOn = showing(camera)
    if (screenOn) {
      const v = screen.video!
      const r = containRect(v.videoWidth, v.videoHeight, W, H)
      ctx.drawImage(v, r.x, r.y, r.width, r.height)
    }
    if (cameraOn && !screenOn) {
      const v = camera.video!
      const r = containRect(v.videoWidth, v.videoHeight, W, H)
      ctx.drawImage(v, r.x, r.y, r.width, r.height)
    } else if (cameraOn) {
      const v = camera.video!
      const c = cameraCircle(W, H)
      const crop = coverSquare(v.videoWidth, v.videoHeight)
      ctx.save()
      ctx.beginPath()
      ctx.arc(c.x + c.d / 2, c.y + c.d / 2, c.d / 2, 0, Math.PI * 2)
      ctx.closePath()
      ctx.clip()
      ctx.drawImage(v, crop.sx, crop.sy, crop.size, crop.size, c.x, c.y, c.d, c.d)
      ctx.restore()
    }
  }

  const canvasStream = canvas.captureStream(frameRate)
  const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()]

  let audioContext: AudioContext | null = null
  const liveAudio = audio.filter((t) => t.readyState === 'live')
  if (liveAudio.length && typeof AudioContext !== 'undefined') {
    audioContext = new AudioContext()
    const destination = audioContext.createMediaStreamDestination()
    for (const t of liveAudio) audioContext.createMediaStreamSource(new MediaStream([t])).connect(destination)
    tracks.push(...destination.stream.getAudioTracks())
  }

  let recorder: MediaRecorder
  try {
    recorder = new MediaRecorder(new MediaStream(tracks), {
      mimeType: requested,
      videoBitsPerSecond: LIVE_RECORDING_PROFILE.videoBitsPerSecond,
      audioBitsPerSecond: AUDIO_BITS_PER_SECOND
    })
  } catch {
    for (const t of tracks) t.stop()
    void audioContext?.close()
    return null
  }

  const chunks: Blob[] = []
  let bytes = 0
  const startedAt = Date.now()
  let limited = false
  let ticker: FrameTicker | null = startFrameTicker(frameRate, draw)

  function cleanup(): void {
    ticker?.stop()
    ticker = null
    drop(screen.video)
    drop(camera.video)
    for (const t of tracks) t.stop()
    void audioContext?.close().catch(() => {})
    audioContext = null
  }

  let finished: Promise<Blob | null> | null = null
  function stop(): Promise<Blob | null> {
    if (finished) return finished
    finished = new Promise<Blob | null>((resolve) => {
      const mime = recorder.mimeType || requested!
      const done = () => {
        cleanup()
        if (!bytes) return resolve(null)
        const blob = new Blob(chunks, { type: mime })
        chunks.length = 0
        if (mime.startsWith('video/mp4')) void withRepairedDuration(blob).then(resolve, () => resolve(blob))
        else resolve(blob)
      }
      if (recorder.state === 'inactive') return done()
      recorder.addEventListener('stop', done, { once: true })
      try {
        recorder.stop()
      } catch {
        done()
      }
    })
    return finished
  }

  recorder.ondataavailable = (e) => {
    if (!e.data?.size) return
    chunks.push(e.data)
    bytes += e.data.size
    if (limited) return
    const limit: LiveRecordingLimit | null = bytes >= LIVE_RECORDING_MAX_BYTES
      ? 'size'
      : Date.now() - startedAt >= LIVE_RECORDING_MAX_MS ? 'duration' : null
    if (limit) {
      limited = true
      void stop()
      onLimit(limit)
    }
  }
  recorder.start(1000)

  return {
    get mimeType() {
      return recorder.mimeType || requested
    },
    bytes: () => bytes,
    setSources(next) {
      if (next.screen !== screen.track) {
        drop(screen.video)
        screen = { track: next.screen, video: videoFor(next.screen) }
      }
      if (next.camera !== camera.track) {
        drop(camera.video)
        camera = { track: next.camera, video: videoFor(next.camera) }
      }
    },
    stop
  }
}
