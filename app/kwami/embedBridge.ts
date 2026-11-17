// The message bridge of /embed/kwami — the avatar the mobile app shows in a WebView. Pure.
//
// The page has NO session: it never reads the account, the settings documents or a token.
// The native app owns all of that and tells the page what to draw:
//
//   config  the three looks (blob, avatar, scene) — the same documents the web syncs
//           (`nexow-kwami-blob`, `nexow-kwami-avatar`), sent as they are stored
//   state   what Kwami is doing: idle · listening · thinking · speaking
//   level   0..1 loudness of whoever is talking (the mic, or Kwami's voice)
//
// Whatever arrives is sanitised here with the SAME functions that read those documents on
// the web, so a hand-built message can do no more than a hand-edited settings document.
//
// The app has the audio, the page has the avatar — and the library only reacts to an
// AnalyserNode. Opening an AudioContext in a WebView would fight the app's own call audio
// (one audio session per app on iOS), so the page hands the avatar a stand-in analyser
// instead (`levelSpectrum`): a speech-shaped spectrum scaled by the level the app sends.

import { sanitizeAvatarConfig, type KwamiAvatarConfig } from './avatarConfig'
import { sanitizeBlobConfig, type KwamiBlobConfig, type KwamiBlobLook } from './blobConfig'
import type { AvatarVoiceState } from './voice/voiceMachine'

/** `window.<name>.post(message)` on the page; the JavaScript handler name in the app. */
export const EMBED_BRIDGE_NAME = 'nexowKwami'

/** A message is a small JSON object; anything bigger is not one of ours. */
export const EMBED_MESSAGE_MAX = 64_000

/** Phones re-shape the blob on a slower CPU than the desktops the panel was measured on. */
export const EMBED_MAX_RESOLUTION = 100

export const EMBED_STATES = ['idle', 'listening', 'thinking', 'speaking'] as const satisfies readonly AvatarVoiceState[]

export type EmbedInbound =
  | { type: 'config', blob: KwamiBlobConfig, avatar: KwamiAvatarConfig }
  | { type: 'state', state: AvatarVoiceState }
  | { type: 'level', level: number }

/** One of the library's ready-made blobs, as a look the app can write into the blob
 *  document (the library's catalog only exists where the library runs — here). */
export interface EmbedPreset {
  id: string
  name: string
  look: KwamiBlobLook
}

export type EmbedOutbound =
  | { type: 'ready', renderer: string, path: 'gl' | 'cpu' }
  | { type: 'error', reason: string }
  | { type: 'tap' }
  | { type: 'catalog', presets: EmbedPreset[] }

/** The library's blob presets, mapped like the panel maps them. Structural: `preset.blob`
 *  is whatever the library ships, and a preset this build cannot read is skipped. */
export function embedPresets(presets: readonly unknown[] | null | undefined, toLook: (preset: never) => KwamiBlobLook): EmbedPreset[] {
  const out: EmbedPreset[] = []
  for (const raw of presets ?? []) {
    const p = rec(raw)
    if (!p || typeof p.id !== 'string' || !p.id || !rec(p.blob)) continue
    try {
      out.push({ id: p.id.slice(0, 64), name: (typeof p.name === 'string' && p.name ? p.name : p.id).slice(0, 64), look: toLook(raw as never) })
    } catch {}
  }
  return out.slice(0, 48)
}

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

export function clampLevel(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0
}

/** The blob and avatar documents, as the page draws them. */
export function embedConfig(blob: unknown, avatar: unknown): { blob: KwamiBlobConfig, avatar: KwamiAvatarConfig } {
  const b = sanitizeBlobConfig(blob)
  return {
    blob: { ...b, resolution: Math.min(b.resolution, EMBED_MAX_RESOLUTION) },
    avatar: sanitizeAvatarConfig(avatar)
  }
}

/** Read one message from the app: an object, or its JSON. Null = not ours, ignore it. */
export function readEmbedMessage(raw: unknown): EmbedInbound | null {
  let value = raw
  if (typeof raw === 'string') {
    if (raw.length > EMBED_MESSAGE_MAX) return null
    try {
      value = JSON.parse(raw)
    } catch {
      return null
    }
  }
  const o = rec(value)
  if (!o) return null
  switch (o.type) {
    case 'config':
      return { type: 'config', ...embedConfig(o.blob, o.avatar) }
    case 'state':
      return (EMBED_STATES as readonly unknown[]).includes(o.state) ? { type: 'state', state: o.state as AvatarVoiceState } : null
    case 'level':
      return { type: 'level', level: clampLevel(o.level) }
    default:
      return null
  }
}

/**
 * Fill `out` with the spectrum of a voice at `level` (0..1), at time `t` (ms).
 *
 * Shaped like speech — most of the energy in the low and middle bins, little at the top —
 * with a slow shimmer so the surface keeps moving on a held note. Silence is all zeros:
 * the avatar's own idle breathing takes over.
 */
export function levelSpectrum(out: Uint8Array, level: number, t: number): Uint8Array {
  const n = out.length
  const l = clampLevel(level)
  if (!n) return out
  if (l <= 0.004) {
    out.fill(0)
    return out
  }
  for (let i = 0; i < n; i++) {
    const x = i / n
    // A hump around the low-mid bins, falling off towards the top.
    const shape = Math.exp(-((x - 0.12) ** 2) / 0.035) + 0.35 * Math.exp(-((x - 0.42) ** 2) / 0.06)
    const shimmer = 0.82 + 0.18 * Math.sin(t * 0.011 + i * 0.37)
    out[i] = Math.min(255, Math.round(255 * l * shape * shimmer))
  }
  return out
}

/** Follow the level the app sends between its messages (~20 a second) — fast up, slower down. */
export function createLevelFollower(attack = 0.5, release = 0.12) {
  let target = 0
  let shown = 0
  return {
    set(level: number) {
      target = clampLevel(level)
    },
    /** One animation frame closer to the target. */
    step(): number {
      shown += (target - shown) * (target > shown ? attack : release)
      if (shown < 0.002) shown = 0
      return shown
    },
    get value() {
      return shown
    }
  }
}

/** What the avatar's audio object is asked for (see ~/kwami/displacementThrottle). */
export interface EmbedAudioTarget {
  getAnalyser(): unknown
  getFrequencyData(): Uint8Array
}

/**
 * Make an avatar's audio object answer from the app's level instead of a real analyser.
 * Call it BEFORE `throttleDisplacement`, which wraps `getAnalyser` again. Returns the bins
 * (the black hole is pushed its bands from them).
 */
export function installLevelAnalyser(audio: EmbedAudioTarget, level: () => number, now: () => number = () => performance.now(), bins = 256): Uint8Array {
  const data = new Uint8Array(bins)
  const fill = (out: Uint8Array) => levelSpectrum(out, level(), now())
  const analyser = {
    frequencyBinCount: bins,
    fftSize: bins * 2,
    getByteFrequencyData: (out: Uint8Array) => {
      fill(out)
    }
  }
  audio.getAnalyser = () => analyser
  audio.getFrequencyData = () => fill(data)
  return data
}
