// Which Kwami avatar is on stage, the looks of the non-blob ones, and the stage's scene
// — the `nexow-kwami-avatar` settings document (synced per account). Pure.
//
// The blob keeps its own document (`nexow-kwami-blob`, ./blobConfig) untouched: this
// one only adds what the other renderers need, so no existing blob is ever migrated.

import { defaultLook, sanitizeLook, type Look, type LookRendererId } from './looks'

export const AVATAR_CONFIG_KEY = 'nexow-kwami-avatar'
export const AVATAR_CONFIG_REV = 1

/** Every renderer kwami ships, in the picker's order (kwami.io's AvatarPanel order). */
export const KWAMI_RENDERERS = ['blob-xyz', 'black-hole', 'eye-iris', 'jarvis', 'eleven', 'particles-face'] as const
export type KwamiRendererId = (typeof KWAMI_RENDERERS)[number]

export const RENDERER_ICONS: Record<KwamiRendererId, string> = {
  'blob-xyz': 'i-lucide-circle-dashed',
  'black-hole': 'i-lucide-disc-3',
  'eye-iris': 'i-lucide-eye',
  'jarvis': 'i-lucide-crosshair',
  'eleven': 'i-lucide-contrast',
  'particles-face': 'i-lucide-scan-face'
}

export const SCENE_BACKGROUNDS = ['stage', 'transparent', 'gradient', 'image', 'video'] as const
export type SceneBackgroundKind = (typeof SCENE_BACKGROUNDS)[number]

export const SCENE_GRADIENTS = {
  aurora: ['#0f2027', '#203a43', '#2c5364'],
  dusk: ['#141e30', '#243b55', '#4b2c5e'],
  ember: ['#1a0a00', '#4a1c06', '#8a3b12'],
  ocean: ['#000428', '#004e92', '#00203f'],
  void: ['#000000', '#0b0b14', '#16162a']
} as const
export type SceneGradientId = keyof typeof SCENE_GRADIENTS

export interface KwamiScene {
  /** `stage` = Nexow's own dark stage behind a transparent scene (the default). */
  background: SceneBackgroundKind
  gradient: SceneGradientId
  /** https:// image or video for those kinds. */
  url: string
  opacity: number
  fit: 'cover' | 'contain'
  stars: boolean
  starCount: number
  twinkle: number
}

export interface KwamiAvatarConfig {
  rev: number
  renderer: KwamiRendererId
  looks: Record<LookRendererId, Look>
  scene: KwamiScene
}

export const DEFAULT_SCENE: KwamiScene = {
  background: 'stage',
  gradient: 'aurora',
  url: '',
  opacity: 1,
  fit: 'cover',
  stars: false,
  starCount: 1200,
  twinkle: 1
}

export const SCENE_LIMITS = { starCount: { min: 200, max: 4000 }, twinkle: { min: 0, max: 4 }, opacity: { min: 0.1, max: 1 } } as const

const LOOK_IDS: readonly LookRendererId[] = ['black-hole', 'eye-iris', 'particles-face', 'jarvis', 'eleven']

export function defaultAvatarConfig(): KwamiAvatarConfig {
  return {
    rev: AVATAR_CONFIG_REV,
    renderer: 'blob-xyz',
    looks: Object.fromEntries(LOOK_IDS.map((id) => [id, defaultLook(id)])) as Record<LookRendererId, Look>,
    scene: { ...DEFAULT_SCENE }
  }
}

export function isKwamiRenderer(v: unknown): v is KwamiRendererId {
  return typeof v === 'string' && (KWAMI_RENDERERS as readonly string[]).includes(v)
}

const clamp = (v: unknown, lim: { min: number, max: number }, fallback: number) => {
  const x = typeof v === 'number' && Number.isFinite(v) ? v : fallback
  return Math.min(lim.max, Math.max(lim.min, x))
}

/** Only https media — a scene URL is fetched by the page, never a data:/javascript: URL. */
export function safeMediaUrl(v: unknown): string {
  if (typeof v !== 'string') return ''
  const s = v.trim()
  if (!s || s.length > 2048) return ''
  try {
    return new URL(s).protocol === 'https:' ? s : ''
  } catch {
    return ''
  }
}

export function sanitizeScene(input: unknown): KwamiScene {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const d = DEFAULT_SCENE
  const background = (SCENE_BACKGROUNDS as readonly string[]).includes(o.background as string) ? (o.background as SceneBackgroundKind) : d.background
  const url = safeMediaUrl(o.url)
  return {
    // An image/video background without a usable URL falls back to the stage.
    background: (background === 'image' || background === 'video') && !url ? 'stage' : background,
    gradient: typeof o.gradient === 'string' && o.gradient in SCENE_GRADIENTS ? (o.gradient as SceneGradientId) : d.gradient,
    url,
    opacity: clamp(o.opacity, SCENE_LIMITS.opacity, d.opacity),
    fit: o.fit === 'contain' ? 'contain' : 'cover',
    stars: typeof o.stars === 'boolean' ? o.stars : d.stars,
    starCount: Math.round(clamp(o.starCount, SCENE_LIMITS.starCount, d.starCount)),
    twinkle: clamp(o.twinkle, SCENE_LIMITS.twinkle, d.twinkle)
  }
}

export function sanitizeAvatarConfig(input: unknown): KwamiAvatarConfig {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const looksIn = (o.looks && typeof o.looks === 'object' ? o.looks : {}) as Record<string, unknown>
  return {
    rev: AVATAR_CONFIG_REV,
    renderer: isKwamiRenderer(o.renderer) ? o.renderer : 'blob-xyz',
    looks: Object.fromEntries(LOOK_IDS.map((id) => [id, sanitizeLook(id, looksIn[id])])) as Record<LookRendererId, Look>,
    scene: sanitizeScene(o.scene)
  }
}

/** The library's scene background config for a scene (null = leave it transparent). */
export function sceneBackgroundConfig(s: KwamiScene): Record<string, unknown> | null {
  switch (s.background) {
    case 'gradient':
      return { type: 'gradient', gradient: { colors: [...SCENE_GRADIENTS[s.gradient]], direction: 'radial', opacity: s.opacity } }
    case 'image':
      return s.url ? { type: 'image', image: { url: s.url, fit: s.fit, opacity: s.opacity } } : null
    case 'video':
      return s.url ? { type: 'video', video: { url: s.url, fit: s.fit, opacity: s.opacity, autoplay: true, loop: true, muted: true } } : null
    case 'transparent':
    case 'stage':
      return { type: 'transparent' }
  }
}
