// The looks of Kwami's non-blob avatars — black hole, eye, particle face, Jarvis, Eleven — as
// FIELD TABLES. Pure; `kwami` is imported for types only.
//
// The blob has its own hand-written config (./blobConfig) because it carries far more
// than looks (interaction bindings, mesh detail, a CPU fallback). The others are
// plain lists of knobs, each with the library setter that applies it, so ONE generic
// sanitizer, ONE diff applier and ONE settings component cover all of them:
//
//   - a look is a flat record keyed by field (numbers, booleans, colors, choices);
//   - `applyLookDiff` calls only the setters whose field changed — several of these
//     setters rebuild uniforms or materials, so re-applying a whole look per slider tick
//     would stutter;
//   - setters a kwami version doesn't have are skipped (Jarvis's panels/grid/depth
//     arrived in 2.3), so an older library just ignores the knob.
//
// Defaults are the library's own (kwami 2.1–2.3 config.ts), so an untouched look draws
// exactly what kwami.io draws.

export type LookValue = number | boolean | string
export type Look = Record<string, LookValue>

export type LookRendererId = 'black-hole' | 'eye-iris' | 'particles-face' | 'jarvis' | 'eleven'

export interface LookField {
  key: string
  /** Section the field is shown in (i18n `kwami.looks.sections.<section>`). */
  section: string
  kind: 'number' | 'boolean' | 'color' | 'choice' | 'text'
  /** Library setter. `colors` fields go through a setter taking a partial colors object. */
  setter: string
  /** For `colors`-style setters: the property of the object passed. */
  colorKey?: string
  default: LookValue
  min?: number
  max?: number
  step?: number
  /** UI shows degrees for a value stored in radians. */
  degrees?: boolean
  options?: readonly string[]
  maxLength?: number
}

const n = (section: string, key: string, setter: string, def: number, min: number, max: number, step: number, extra: Partial<LookField> = {}): LookField =>
  ({ section, key, kind: 'number', setter, default: def, min, max, step, ...extra })
const b = (section: string, key: string, setter: string, def: boolean): LookField => ({ section, key, kind: 'boolean', setter, default: def })
const c = (section: string, key: string, setter: string, def: string, colorKey?: string): LookField => ({ section, key, kind: 'color', setter, default: def, colorKey })
const ch = (section: string, key: string, setter: string, def: string, options: readonly string[]): LookField => ({ section, key, kind: 'choice', setter, default: def, options })

// ── black hole ──
export const BLACK_HOLE_SCHEMES = ['classic', 'fire', 'ice', 'nebula', 'void'] as const
const BLACK_HOLE_SCHEME_COLORS: Record<(typeof BLACK_HOLE_SCHEMES)[number], Record<'hot' | 'mid1' | 'mid2' | 'mid3' | 'outer', string>> = {
  classic: { hot: '#ffffff', mid1: '#ff7733', mid2: '#ff4477', mid3: '#7744ff', outer: '#4477ff' },
  fire: { hot: '#ffffff', mid1: '#ffcc00', mid2: '#ff6600', mid3: '#ff3300', outer: '#990000' },
  ice: { hot: '#ffffff', mid1: '#aaffff', mid2: '#66ccff', mid3: '#3399ff', outer: '#0066cc' },
  nebula: { hot: '#ffccff', mid1: '#ff66ff', mid2: '#cc33ff', mid3: '#6633cc', outer: '#330066' },
  void: { hot: '#666666', mid1: '#444444', mid2: '#333333', mid3: '#222222', outer: '#111111' }
}

const BLACK_HOLE_FIELDS: readonly LookField[] = [
  ch('colors', 'colorScheme', 'setColorScheme', 'classic', BLACK_HOLE_SCHEMES),
  c('colors', 'hot', 'setColors', '#ffffff', 'hot'),
  c('colors', 'mid1', 'setColors', '#ff7733', 'mid1'),
  c('colors', 'mid2', 'setColors', '#ff4477', 'mid2'),
  c('colors', 'mid3', 'setColors', '#7744ff', 'mid3'),
  c('colors', 'outer', 'setColors', '#4477ff', 'outer'),
  n('core', 'coreRadius', 'setCoreRadius', 1.3, 0.5, 3, 0.05),
  n('core', 'glowIntensity', 'setGlowIntensity', 1, 0, 3, 0.05),
  n('core', 'pulseSpeed', 'setPulseSpeed', 2.5, 0, 6, 0.1),
  n('disk', 'diskOuterRadius', 'setDiskOuterRadius', 8, 3, 14, 0.1),
  n('disk', 'diskInnerRadius', 'setDiskInnerRadius', 0.2, 0, 2, 0.05),
  n('disk', 'diskTiltAngle', 'setDiskTiltAngle', Math.PI / 3, 0, Math.PI / 2, Math.PI / 180, { degrees: true }),
  n('disk', 'diskFlowSpeed', 'setDiskFlowSpeed', 0.22, 0, 1, 0.01),
  n('disk', 'diskNoiseScale', 'setDiskNoiseScale', 2.5, 0.5, 6, 0.1),
  n('disk', 'diskDensity', 'setDiskDensity', 1.3, 0.2, 3, 0.05),
  n('effects', 'bloomIntensity', 'setBloomIntensity', 0.8, 0, 3, 0.05),
  n('effects', 'bloomThreshold', 'setBloomThreshold', 0.8, 0, 1, 0.01),
  n('effects', 'bloomRadius', 'setBloomRadius', 0.7, 0, 1.5, 0.05),
  n('effects', 'lensingStrength', 'setLensingStrength', 0.12, 0, 0.5, 0.01),
  n('effects', 'lensingRadius', 'setLensingRadius', 0.3, 0, 1, 0.01),
  n('effects', 'chromaticAberration', 'setChromaticAberration', 0.005, 0, 0.03, 0.001),
  b('motion', 'autoRotate', 'setAutoRotate', false),
  n('motion', 'diskRotationSpeed', 'setDiskRotationSpeed', 0.005, 0, 0.05, 0.001),
  n('motion', 'starsRotationSpeed', 'setStarsRotationSpeed', 0.003, 0, 0.02, 0.001),
  n('motion', 'twinkleSpeed', 'setTwinkleSpeed', 2.5, 0, 6, 0.1),
  b('audio', 'audioEnabled', 'setAudioEnabled', true),
  n('audio', 'audioReactivity', 'setAudioReactivity', 1, 0, 3, 0.05),
  n('size', 'scale', 'setScale', 1, 0.3, 2, 0.05),
  // The pose a drag leaves it at, in whole degrees like the blob's orientation. Set by
  // turning it on the stage, never a slider: no setter (applyLookDiff skips it; see
  // blackHolePose), and the settings and the randomizer leave the section out.
  n('pose', 'orientX', '', 0, 0, 359, 1),
  n('pose', 'orientY', '', 0, 0, 359, 1),
  n('pose', 'orientZ', '', 0, 0, 359, 1)
]

/** The black hole's saved pose, for applyBlobOrientation on its group. */
export function blackHolePose(look: Look): { x: number, y: number, z: number } {
  return { x: Number(look.orientX) || 0, y: Number(look.orientY) || 0, z: Number(look.orientZ) || 0 }
}

// ── eye ──
export const EYE_PALETTES = ['light-brown', 'hazel', 'blue-grey', 'green-blue'] as const
export const EYE_PALETTE_SWATCH: Record<(typeof EYE_PALETTES)[number], string[]> = {
  'light-brown': ['#8f4b24', '#b06a34', '#e2a24d'],
  'hazel': ['#6b4b23', '#a37229', '#d0a73c'],
  'blue-grey': ['#5f7692', '#9bb6cc', '#dceaf7'],
  'green-blue': ['#2f8f84', '#4ac1aa', '#a1e75c']
}

const EYE_FIELDS: readonly LookField[] = [
  ch('colors', 'palettePreset', 'setPalettePreset', 'hazel', EYE_PALETTES),
  n('geometry', 'irisRadius', 'setIrisRadius', 0.94, 0.5, 1.2, 0.01),
  n('geometry', 'pupilRadius', 'setPupilRadius', 0.22, 0.08, 0.5, 0.01),
  n('geometry', 'limbalRingWidth', 'setLimbalRingWidth', 0.06, 0, 0.2, 0.005),
  n('detail', 'fiberDensity', 'setFiberDensity', 168, 40, 320, 1),
  n('detail', 'fiberSharpness', 'setFiberSharpness', 1, 0, 3, 0.05),
  n('detail', 'radialStreakStrength', 'setRadialStreakStrength', 0.98, 0, 2, 0.02),
  n('detail', 'collaretteStrength', 'setCollaretteStrength', 0.72, 0, 2, 0.02),
  n('detail', 'limbalIntensity', 'setLimbalIntensity', 1.02, 0, 2, 0.02),
  n('detail', 'noiseStrength', 'setNoiseStrength', 0.28, 0, 1, 0.01),
  n('detail', 'cryptStrength', 'setCryptStrength', 0.9, 0, 2, 0.02),
  n('detail', 'furrowStrength', 'setFurrowStrength', 0.72, 0, 2, 0.02),
  n('detail', 'ringContrast', 'setRingContrast', 0.82, 0, 2, 0.02),
  n('detail', 'sectorMix', 'setSectorMix', 0.56, 0, 1, 0.01),
  n('detail', 'pigmentMottleStrength', 'setPigmentMottleStrength', 0.95, 0, 2, 0.02),
  n('detail', 'spokesStrength', 'setSpokesStrength', 0.9, 0, 2, 0.02),
  n('detail', 'innerRingStrength', 'setInnerRingStrength', 0.92, 0, 2, 0.02),
  n('motion', 'shimmerSpeed', 'setShimmerSpeed', 0.16, 0, 1, 0.01),
  n('motion', 'shimmerStrength', 'setShimmerStrength', 0.1, 0, 0.5, 0.01),
  n('motion', 'patternFlow', 'setPatternFlow', 0.24, 0, 1, 0.01),
  n('motion', 'patternRotation', 'setPatternRotation', 0.08, 0, 0.5, 0.01),
  b('follow', 'followEnabled', 'setFollowEnabled', true),
  n('follow', 'followSensitivity', 'setFollowSensitivity', 1, 0, 3, 0.05),
  b('follow', 'followPupilMotion', 'setFollowPupilMotion', true),
  n('follow', 'followPupilMotionStrength', 'setFollowPupilMotionStrength', 0.12, 0, 0.4, 0.01),
  b('audio', 'audioEnabled', 'setAudioEnabled', true),
  n('audio', 'audioReactivity', 'setAudioReactivity', 1, 0, 3, 0.05),
  n('audio', 'pupilResponse', 'setPupilResponse', 0.22, 0, 1, 0.01),
  n('audio', 'shimmerResponse', 'setShimmerResponse', 0.35, 0, 1, 0.01),
  n('audio', 'audioSmoothing', 'setAudioSmoothing', 0.82, 0, 0.99, 0.01),
  n('size', 'scale', 'setScale', 5, 2, 8, 0.1)
]

// ── particle face ──
const PARTICLES_FIELDS: readonly LookField[] = [
  c('colors', 'color', 'setColor', '#aaccff'),
  c('colors', 'secondaryColor', 'setSecondaryColor', '#7744dd'),
  n('appearance', 'particleSize', 'setParticleSize', 0.1, 0.02, 0.3, 0.005),
  n('appearance', 'opacity', 'setOpacity', 0.9, 0.2, 1, 0.01),
  n('appearance', 'faceScale', 'setFaceScale', 2.8, 1.5, 4, 0.05),
  n('appearance', 'depthSpread', 'setDepthSpread', 1.1, 0.2, 2, 0.05),
  n('speaking', 'mouthAmplitude', 'setMouthAmplitude', 0.7, 0, 2, 0.05),
  n('speaking', 'speakingReactivity', 'setSpeakingReactivity', 1.6, 0, 3, 0.05),
  n('motion', 'breathingSpeed', 'setBreathingSpeed', 1, 0, 3, 0.05),
  n('motion', 'breathingAmplitude', 'setBreathingAmplitude', 0.006, 0, 0.03, 0.001),
  n('motion', 'driftSpeed', 'setDriftSpeed', 0.18, 0, 1, 0.01),
  n('motion', 'driftAmplitude', 'setDriftAmplitude', 0.002, 0, 0.01, 0.0005),
  n('motion', 'listeningPulse', 'setListeningPulse', 0.35, 0, 1, 0.01),
  n('motion', 'thinkingSpeed', 'setThinkingSpeed', 1.8, 0, 4, 0.05),
  n('ambient', 'ambientParticles', 'setAmbientParticles', 40, 0, 200, 1),
  n('ambient', 'ambientRadius', 'setAmbientRadius', 4.2, 2, 8, 0.1),
  n('size', 'scale', 'setScale', 1, 0.5, 2, 0.05)
]

// ── Jarvis (kwami ≥2.2; panels/grid/depth ≥2.3) ──
export const JARVIS_PALETTES = ['holo-cyan', 'neon-violet', 'arc-white', 'alert-amber'] as const
export const JARVIS_PALETTE_COLORS: Record<(typeof JARVIS_PALETTES)[number], Record<'primary' | 'secondary' | 'accent' | 'alert', string>> = {
  'holo-cyan': { primary: '#3ef2ff', secondary: '#127f8c', accent: '#e8ffff', alert: '#ff3d6e' },
  'neon-violet': { primary: '#46c4ff', secondary: '#9a35ff', accent: '#d4f6ff', alert: '#ff3fc0' },
  'arc-white': { primary: '#a8e2ff', secondary: '#2f6fa8', accent: '#ffffff', alert: '#ffb347' },
  'alert-amber': { primary: '#ffb23d', secondary: '#8f4c14', accent: '#fff2d8', alert: '#ff3b30' }
}
export const JARVIS_TITLE_MAX = 24

const JARVIS_FIELDS: readonly LookField[] = [
  ch('colors', 'palettePreset', 'setPalettePreset', 'holo-cyan', JARVIS_PALETTES),
  c('colors', 'primary', 'setColors', '#3ef2ff', 'primary'),
  c('colors', 'secondary', 'setColors', '#127f8c', 'secondary'),
  c('colors', 'accent', 'setColors', '#e8ffff', 'accent'),
  c('colors', 'alert', 'setColors', '#ff3d6e', 'alert'),
  n('behaviour', 'intensity', 'setIntensity', 1, 0, 2, 0.05),
  n('behaviour', 'reactivity', 'setReactivity', 1, 0, 3, 0.05),
  n('behaviour', 'rotationSpeed', 'setRotationSpeed', 1, 0, 3, 0.05),
  n('behaviour', 'parallax', 'setParallax', 1, 0, 2, 0.05),
  n('behaviour', 'depth', 'setDepth', 1, 0, 2, 0.05),
  { section: 'interface', key: 'title', kind: 'text', setter: 'setTitle', default: 'J.A.R.V.I.S.', maxLength: JARVIS_TITLE_MAX },
  b('interface', 'labels', 'setLabels', true),
  b('interface', 'backdrop', 'setBackdrop', true),
  b('interface', 'panels', 'setPanels', true),
  b('interface', 'grid', 'setGrid', true),
  ch('interface', 'quality', 'setQuality', 'high', ['low', 'medium', 'high']),
  n('size', 'scale', 'setScale', 1, 0.5, 2, 0.05)
]

// ── Eleven, the ElevenLabs orb (kwami ≥2.4): a pair of colours, set as one list ──
export const ELEVEN_PALETTES = ['eleven', 'sand', 'silver', 'ocean', 'sunset', 'mint', 'violet', 'rose'] as const
export const ELEVEN_PALETTE_COLORS: Record<(typeof ELEVEN_PALETTES)[number], { darker: string, lighter: string }> = {
  eleven: { darker: '#cadcfc', lighter: '#a0b9d1' },
  sand: { darker: '#f6e7d8', lighter: '#e0cfc2' },
  silver: { darker: '#e5e7eb', lighter: '#9ca3af' },
  ocean: { darker: '#1e6fd9', lighter: '#7cc4ff' },
  sunset: { darker: '#f97316', lighter: '#fcd34d' },
  mint: { darker: '#10b981', lighter: '#a7f3d0' },
  violet: { darker: '#7c3aed', lighter: '#c4b5fd' },
  rose: { darker: '#e11d48', lighter: '#fda4af' }
}

const ELEVEN_FIELDS: readonly LookField[] = [
  ch('colors', 'palettePreset', 'setPalettePreset', 'eleven', ELEVEN_PALETTES),
  c('colors', 'darker', 'setColors', '#cadcfc', '0'),
  c('colors', 'lighter', 'setColors', '#a0b9d1', '1'),
  n('size', 'fill', 'setFill', 0.66, 0.2, 1, 0.01)
]

export const LOOK_FIELDS: Record<LookRendererId, readonly LookField[]> = {
  'black-hole': BLACK_HOLE_FIELDS,
  'eye-iris': EYE_FIELDS,
  'particles-face': PARTICLES_FIELDS,
  'jarvis': JARVIS_FIELDS,
  'eleven': ELEVEN_FIELDS
}

const HEX = /^#[0-9a-f]{6}$/i

function sanitizeValue(f: LookField, v: unknown): LookValue {
  switch (f.kind) {
    case 'number': {
      const x = typeof v === 'number' && Number.isFinite(v) ? v : (f.default as number)
      return Math.min(f.max ?? x, Math.max(f.min ?? x, x))
    }
    case 'boolean':
      return typeof v === 'boolean' ? v : (f.default as boolean)
    case 'color':
      return typeof v === 'string' && HEX.test(v) ? v.toLowerCase() : (f.default as string)
    case 'choice':
      return typeof v === 'string' && f.options?.includes(v) ? v : (f.default as string)
    case 'text':
      return typeof v === 'string' ? v.replace(/\s+/g, ' ').slice(0, f.maxLength ?? 40) : (f.default as string)
  }
}

export function defaultLook(renderer: LookRendererId): Look {
  return Object.fromEntries(LOOK_FIELDS[renderer].map((f) => [f.key, f.default]))
}

export function sanitizeLook(renderer: LookRendererId, input: unknown): Look {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  return Object.fromEntries(LOOK_FIELDS[renderer].map((f) => [f.key, sanitizeValue(f, o[f.key])]))
}

/**
 * Picking a palette/scheme brings its colors along (the library does the same when it
 * applies a scheme) — so the color pickers show what is drawn.
 */
export function withChoice(renderer: LookRendererId, look: Look, key: string, value: string): Look {
  const next: Look = { ...look, [key]: value }
  if (renderer === 'black-hole' && key === 'colorScheme') Object.assign(next, BLACK_HOLE_SCHEME_COLORS[value as keyof typeof BLACK_HOLE_SCHEME_COLORS] ?? {})
  if (renderer === 'jarvis' && key === 'palettePreset') Object.assign(next, JARVIS_PALETTE_COLORS[value as keyof typeof JARVIS_PALETTE_COLORS] ?? {})
  if (renderer === 'eleven' && key === 'palettePreset') Object.assign(next, ELEVEN_PALETTE_COLORS[value as keyof typeof ELEVEN_PALETTE_COLORS] ?? {})
  return sanitizeLook(renderer, next)
}

type SetterTarget = Record<string, unknown>

/**
 * Push what changed between `prev` and `next` to a renderer (prev null = everything).
 * A palette/scheme setter re-colors the whole renderer, so when it fires the color
 * fields are re-applied after it even if they didn't change.
 */
export function applyLookDiff(renderer: LookRendererId, target: object, prev: Look | null, next: Look): void {
  const t = target as SetterTarget
  const fields = LOOK_FIELDS[renderer]
  const call = (setter: string, arg: unknown) => {
    const fn = t[setter]
    if (typeof fn === 'function') (fn as (a: unknown) => void).call(target, arg)
  }
  let recolor = false
  for (const f of fields) {
    if (f.kind !== 'choice' || (prev && prev[f.key] === next[f.key])) continue
    call(f.setter, next[f.key])
    if (f.section === 'colors') recolor = true
  }
  const colorPatch: Record<string, Record<string, unknown>> = {}
  for (const f of fields) {
    if (f.kind === 'choice') continue
    const changed = !prev || prev[f.key] !== next[f.key]
    if (!changed && !(recolor && f.kind === 'color')) continue
    if (f.colorKey) {
      ;(colorPatch[f.setter] ??= {})[f.colorKey] = next[f.key]
      continue
    }
    call(f.setter, next[f.key])
  }
  for (const [setter, patch] of Object.entries(colorPatch)) {
    // A setter that takes its colours as a list (Eleven's pair) gets all of them, in order.
    const list = fields.filter((f) => f.setter === setter && /^\d+$/.test(f.colorKey ?? ''))
    call(setter, list.length ? list.map((f) => next[f.key]) : patch)
  }
}

// ── presets (kwami's own, mapped onto the flat looks) ──

interface BlackHolePresetLike {
  colorScheme?: { preset?: string }
  colors?: Record<string, string>
  core?: Record<string, number>
  disk?: Record<string, number>
  effects?: Record<string, number>
  animation?: Record<string, number | boolean>
}

export function blackHoleLookFromPreset(p: BlackHolePresetLike, base: Look): Look {
  const scheme = p.colorScheme?.preset
  const next: Look = { ...base }
  if (scheme) Object.assign(next, { colorScheme: scheme }, BLACK_HOLE_SCHEME_COLORS[scheme as keyof typeof BLACK_HOLE_SCHEME_COLORS] ?? {})
  Object.assign(next, p.colors ?? {})
  const core = p.core ?? {}
  if (core.radius !== undefined) next.coreRadius = core.radius
  if (core.glowIntensity !== undefined) next.glowIntensity = core.glowIntensity
  if (core.pulseSpeed !== undefined) next.pulseSpeed = core.pulseSpeed
  const disk = p.disk ?? {}
  const diskMap: Record<string, string> = { outerRadius: 'diskOuterRadius', innerRadius: 'diskInnerRadius', tiltAngle: 'diskTiltAngle', flowSpeed: 'diskFlowSpeed', noiseScale: 'diskNoiseScale', density: 'diskDensity' }
  for (const [k, v] of Object.entries(disk)) if (diskMap[k]) next[diskMap[k]] = v
  Object.assign(next, p.effects ?? {})
  const anim = p.animation ?? {}
  for (const k of ['autoRotate', 'diskRotationSpeed', 'starsRotationSpeed'] as const) if (anim[k] !== undefined) next[k] = anim[k]
  return sanitizeLook('black-hole', next)
}

interface EyePresetLike {
  palettePreset?: string
  geometry?: Record<string, number>
  detail?: Record<string, number>
  animation?: Record<string, number>
  scale?: number
}

export function eyeLookFromPreset(p: EyePresetLike, base: Look): Look {
  return sanitizeLook('eye-iris', {
    ...base,
    ...(p.palettePreset ? { palettePreset: p.palettePreset } : {}),
    ...p.geometry,
    ...p.detail,
    ...p.animation,
    ...(p.scale !== undefined ? { scale: p.scale } : {})
  })
}

/** Random look inside each field's range (colors and choices included). */
export function randomLook(renderer: LookRendererId, base: Look, rand: () => number = Math.random): Look {
  const next: Look = { ...base }
  for (const f of LOOK_FIELDS[renderer]) {
    if (f.section === 'size' || f.section === 'pose' || f.kind === 'text' || f.key === 'quality' || f.section === 'audio' || f.section === 'follow') continue
    if (f.kind === 'number') {
      const lo = f.min ?? 0
      const hi = f.max ?? 1
      // Stay in the middle 60% of the range — the ends of most knobs look broken.
      const v = lo + (hi - lo) * (0.2 + rand() * 0.6)
      next[f.key] = f.step ? Math.round(v / f.step) * f.step : v
    } else if (f.kind === 'color') {
      next[f.key] = `#${Math.floor(rand() * 0xffffff).toString(16).padStart(6, '0')}`
    } else if (f.kind === 'choice') {
      next[f.key] = f.options![Math.floor(rand() * f.options!.length)]!
    } else if (f.kind === 'boolean' && f.section === 'motion') {
      next[f.key] = rand() > 0.5
    }
  }
  if (renderer === 'black-hole' || renderer === 'jarvis' || renderer === 'eleven') {
    // A random scheme/palette with random colors on top reads as mud; keep the palette's.
    const key = renderer === 'black-hole' ? 'colorScheme' : 'palettePreset'
    return withChoice(renderer, next, key, next[key] as string)
  }
  return sanitizeLook(renderer, next)
}
