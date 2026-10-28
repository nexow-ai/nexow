// The Kwami panel's blob settings: the persisted shape, its defaults, and the pure
// mappings around it (stored JSON → config, library preset → config, config → the
// renderer's setters).
//
// PURE, AND RUNTIME-FREE OF `kwami` ON PURPOSE. Every import from the library here
// is type-only, so it erases at build time. That is load-bearing, not tidiness:
// `kwami`'s entry point does a bare `import "three"` (a side-effect import, and the
// package declares no `sideEffects: false`), so ONE runtime import of it anywhere
// pulls three.js and livekit-client — some 2.5MB before three's own weight — into
// whatever chunk did the importing. This module is reached from useKwamiPanel,
// which the header strip, the deep links and usePanelBehavior all touch, i.e. the
// entry chunk. So the library is loaded in exactly one place: KwamiBody, behind a
// dynamic import, when the panel is actually opened. See the boot-weight note at
// the top of components/ui/PanelStack.vue for why that matters here.
//
// SCOPE. Everything in kwami's BlobPresetState that changes how the blob LOOKS:
// skin, the noise field that shapes it (spikes = frequency, amplitude = depth,
// time = how fast it flows), the spin and starting pose, the idle breathing, the
// rim glow (lightIntensity) and the mesh density. The first version of this panel
// kept only skin/colors/scale/spikes/spin/surface, and that is why it read as a flat
// disc: with amplitude and time left at the renderer's own defaults and spikes at
// 0.3 the noise is too low-frequency to put a single bump on the sphere, and every
// preset lost its glow, depth and pose on the way in (Midnight and Forest arrived
// nearly black). The defaults and the slider ranges below are kwami-app's, the
// original app this panel is modelled on.
//
// Still left at the library's defaults: glass mode (it only toggles a stencil write
// that kwami-app's scene-background compositor reads — nothing here reads it, so it
// would be a switch that does nothing), cursor/touch tuning and audio reactivity.

import type { AvatarBlobPreset, BlobSkinType } from 'kwami'

export interface Vec3 { x: number, y: number, z: number }

export interface KwamiBlobConfig {
  skin: BlobSkinType
  colors: { x: string, y: string, z: string }
  scale: number
  /** Noise frequency per axis — how many lobes the surface grows. */
  spikes: Vec3
  /** Noise depth per axis — how far those lobes push in and out. */
  amplitude: Vec3
  /** Noise speed per axis — how fast the surface flows. */
  time: Vec3
  /** Spin speed per axis, radians per 60Hz frame. */
  rotation: Vec3
  /** Starting pose in degrees (a preset's `shape.position`). The spin moves on from it. */
  orientation: Vec3
  /** Idle swell while no audio plays. */
  breathing: number
  shininess: number
  /** Rim glow. */
  lightIntensity: number
  opacity: number
  wireframe: boolean
  /** Mesh segments per axis. */
  resolution: number
}

export interface Limit { min: number, max: number, step: number }

type ScalarKnob = 'scale' | 'breathing' | 'shininess' | 'lightIntensity' | 'opacity' | 'resolution'
type VectorKnob = 'spikes' | 'amplitude' | 'time' | 'rotation' | 'orientation'

/** Slider bounds — kwami-app's own, widened only where a preset the library ships
 *  sits outside them, because clamping a preset on the way in quietly redraws it:
 *  amplitude reaches 3.6 (Cotton Candy) and 0 (Aurora), time 14 (RGB Pulse's z) and
 *  0 (Ice). Three deliberate exceptions:
 *  - `lightIntensity` stops at 7.5 although Sunset ships 10.4 and Midnight 200.5:
 *    every skin's shader reads it as `clamp(lightIntensity / 2.5, 0, 3)`, so 7.5 is
 *    already full glow and anything above it renders identically.
 *  - `resolution` is the library's own 120–220 (blob-xyz config), not kwami-app's
 *    32–512. The mesh is re-displaced on the CPU every frame, and Ice's 280 would
 *    be ~2.7× the vertices of the 160 default for a ~380px-wide stage.
 *  - `scale` stays at the randomizer's 1.5–5: past 5 the blob leaves the stage. */
export const BLOB_LIMITS: Record<ScalarKnob | VectorKnob, Limit> = {
  scale: { min: 1.5, max: 5, step: 0.1 },
  spikes: { min: 0, max: 8, step: 0.05 },
  amplitude: { min: 0, max: 4, step: 0.05 },
  time: { min: 0, max: 15, step: 0.1 },
  rotation: { min: 0, max: 0.02, step: 0.001 },
  orientation: { min: 0, max: 360, step: 1 },
  breathing: { min: 0, max: 0.2, step: 0.005 },
  shininess: { min: 0, max: 200, step: 1 },
  lightIntensity: { min: 0, max: 7.5, step: 0.1 },
  opacity: { min: 0.1, max: 1, step: 0.01 },
  resolution: { min: 120, max: 220, step: 10 }
}

/** kwami-app's blob defaults (stores/avatar.blob-xyz.ts), except the resolution,
 *  which is its login screen's 160 rather than the workspace's 180 (see BLOB_LIMITS). */
export const DEFAULT_BLOB_CONFIG: KwamiBlobConfig = {
  skin: 'radial',
  colors: { x: '#ff0066', y: '#00ff66', z: '#6600ff' },
  scale: 3.2,
  spikes: { x: 3.1, y: 3.6, z: 2.8 },
  amplitude: { x: 0.95, y: 1, z: 0.88 },
  time: { x: 1, y: 1, z: 1 },
  rotation: { x: 0.002, y: 0.003, z: 0.001 },
  orientation: { x: 0, y: 0, z: 0 },
  breathing: 0.035,
  shininess: 50,
  lightIntensity: 0,
  opacity: 1,
  wireframe: false,
  resolution: 160
}

/** The first version's default, field for field. A stored record that still IS this
 *  — and predates the knobs added since — was never customised, so it moves to the
 *  new default rather than keeping the flat disc it was stuck on. */
const LEGACY_DEFAULT = {
  skin: 'radial',
  colors: { x: '#ff0066', y: '#00ff66', z: '#6600ff' },
  scale: 3.2,
  spikes: { x: 0.3, y: 0.3, z: 0.3 },
  rotation: { x: 0.002, y: 0.003, z: 0.001 },
  shininess: 80,
  opacity: 1,
  wireframe: false
}

const HEX = /^#[0-9a-f]{6}$/i

function clampNum(v: unknown, limit: Limit, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return Math.min(limit.max, Math.max(limit.min, v))
}

function hexColor(v: unknown, fallback: string): string {
  return typeof v === 'string' && HEX.test(v) ? v : fallback
}

function clampVec3(v: unknown, limit: Limit, fallback: Vec3): Vec3 {
  const o = v && typeof v === 'object' ? v as Record<string, unknown> : {}
  return {
    x: clampNum(o.x, limit, fallback.x),
    y: clampNum(o.y, limit, fallback.y),
    z: clampNum(o.z, limit, fallback.z)
  }
}

/** Degrees wrap rather than clamp: -10° is 350°, and a preset pose of 360 is 0. */
function wrapDegrees(v: unknown, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return ((Math.round(v) % 360) + 360) % 360
}

function isLegacyDefault(o: Record<string, unknown>): boolean {
  if ('amplitude' in o || 'time' in o || 'lightIntensity' in o) return false
  // Rebuilt in LEGACY_DEFAULT's key order, so a record whose keys were written in
  // another order (a synced doc, a hand edit) still compares equal.
  const vec = (v: unknown) => {
    const r = (v ?? {}) as Record<string, unknown>
    return { x: r.x, y: r.y, z: r.z }
  }
  const shaped = {
    skin: o.skin,
    colors: vec(o.colors),
    scale: o.scale,
    spikes: vec(o.spikes),
    rotation: vec(o.rotation),
    shininess: o.shininess,
    opacity: o.opacity,
    wireframe: o.wireframe
  }
  return JSON.stringify(shaped) === JSON.stringify(LEGACY_DEFAULT)
}

/**
 * Clamp an arbitrary record into a well-formed config. Everything that reaches the
 * renderer goes through here — restored localStorage, a cloud-synced settings doc, a
 * hand-edited key, a preset — so no out-of-range number or non-hex color can reach
 * a shader uniform. Missing fields fall back to the default rather than rejecting
 * the whole record: a config that lost one key should cost the user that key, not
 * their whole blob. The same rule is what carries a record written by the first
 * version of this panel forward — its eight knobs survive and the new ones arrive
 * at their defaults — with the one exception of the untouched old default, which
 * is replaced outright (see LEGACY_DEFAULT).
 *
 * The skin is checked as a non-empty string only, because the catalogue lives in
 * the library and importing it here would undo the chunking above. An unknown name
 * is a SAFE failure by construction: BlobXyz.setSkin looks the name up in its
 * pre-built material map and returns without touching the mesh when it misses, so
 * a stale skin leaves the previous one on screen rather than breaking the render.
 */
export function sanitizeBlobConfig(input: unknown): KwamiBlobConfig {
  const o = input && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown>
    : {}
  const d = DEFAULT_BLOB_CONFIG
  if (isLegacyDefault(o)) return structuredClone(d)
  const colors = o.colors && typeof o.colors === 'object'
    ? o.colors as Record<string, unknown>
    : {}
  const pose = o.orientation && typeof o.orientation === 'object'
    ? o.orientation as Record<string, unknown>
    : {}
  return {
    skin: typeof o.skin === 'string' && o.skin ? o.skin as BlobSkinType : d.skin,
    colors: {
      x: hexColor(colors.x, d.colors.x),
      y: hexColor(colors.y, d.colors.y),
      z: hexColor(colors.z, d.colors.z)
    },
    scale: clampNum(o.scale, BLOB_LIMITS.scale, d.scale),
    spikes: clampVec3(o.spikes, BLOB_LIMITS.spikes, d.spikes),
    amplitude: clampVec3(o.amplitude, BLOB_LIMITS.amplitude, d.amplitude),
    time: clampVec3(o.time, BLOB_LIMITS.time, d.time),
    rotation: clampVec3(o.rotation, BLOB_LIMITS.rotation, d.rotation),
    orientation: {
      x: wrapDegrees(pose.x, d.orientation.x),
      y: wrapDegrees(pose.y, d.orientation.y),
      z: wrapDegrees(pose.z, d.orientation.z)
    },
    breathing: clampNum(o.breathing, BLOB_LIMITS.breathing, d.breathing),
    shininess: clampNum(o.shininess, BLOB_LIMITS.shininess, d.shininess),
    lightIntensity: clampNum(o.lightIntensity, BLOB_LIMITS.lightIntensity, d.lightIntensity),
    opacity: clampNum(o.opacity, BLOB_LIMITS.opacity, d.opacity),
    wireframe: typeof o.wireframe === 'boolean' ? o.wireframe : d.wireframe,
    // Snapped to the slider's step as well as clamped: every distinct value is a
    // geometry rebuild, so a synced 163 should not cost one the slider can't undo.
    resolution: Math.round(clampNum(o.resolution, BLOB_LIMITS.resolution, d.resolution) / 10) * 10
  }
}

/** One of the library's shipped blob presets, as a full panel config. */
export function blobConfigFromPreset(preset: AvatarBlobPreset): KwamiBlobConfig {
  const { skin, shape, animation } = preset.blob
  return sanitizeBlobConfig({
    skin: skin?.type,
    colors: skin?.colors,
    scale: shape?.scale,
    spikes: shape?.spikes,
    amplitude: shape?.amplitude,
    time: animation?.time,
    rotation: animation?.rotation,
    orientation: shape?.position,
    breathing: animation?.breathing,
    shininess: skin?.shininess,
    lightIntensity: skin?.lightIntensity,
    opacity: skin?.opacity,
    wireframe: skin?.wireframe,
    resolution: skin?.resolution
  })
}

/** The renderer surface this module drives — structural, so the mapping can be
 *  tested without a WebGL context. `BlobXyz` satisfies it. */
export interface BlobSetters {
  setSkin(skin: BlobSkinType): void
  setColors(x: string, y: string, z: string): void
  setScale(scale: number): void
  setSpikes(x: number, y: number, z: number): void
  setAmplitude(x: number, y: number, z: number): void
  setTime(x: number, y: number, z: number): void
  setRotation(x: number, y: number, z: number): void
  setShininess(value: number): void
  setLightIntensity(intensity: number): void
  setOpacity(value: number): void
  setWireframe(enabled: boolean): void
  /** The idle swell has no setter; the displacement loop re-reads this every frame. */
  audioEffects: { breathing?: number }
}

/**
 * Push a whole config at the renderer. Every call here is cheap and idempotent, so
 * the panel can run it on any change.
 *
 * NOT here, on purpose: `resolution` and `orientation`. A resolution change rebuilds
 * the geometry (~150ms at 160), and the orientation overwrites the pose the spin has
 * carried the mesh to — run on every slider tick, one would hitch and the other
 * would snap the blob back. The panel applies each only when that field changes.
 *
 * SKIN GOES FIRST, and that ordering is load-bearing: `setSkin` swaps the mesh's
 * material for another pre-built one and carries the CURRENT color/opacity/
 * shininess/wireframe across (see BlobXyz.setSkin). Applied last it would stamp the
 * outgoing material's values back over everything set in the same pass.
 */
export function applyBlobConfig(blob: BlobSetters, config: KwamiBlobConfig): void {
  blob.setSkin(config.skin)
  blob.setColors(config.colors.x, config.colors.y, config.colors.z)
  blob.setScale(config.scale)
  blob.setSpikes(config.spikes.x, config.spikes.y, config.spikes.z)
  blob.setAmplitude(config.amplitude.x, config.amplitude.y, config.amplitude.z)
  blob.setTime(config.time.x, config.time.y, config.time.z)
  blob.setRotation(config.rotation.x, config.rotation.y, config.rotation.z)
  blob.setShininess(config.shininess)
  blob.setLightIntensity(config.lightIntensity)
  blob.setOpacity(config.opacity)
  blob.setWireframe(config.wireframe)
  blob.audioEffects.breathing = config.breathing
}

/** The library's default camera (Scene.createCamera: `fov || 100`, z = 6). */
const CAMERA_HALF_FOV = (100 / 2) * (Math.PI / 180)
const CAMERA_DISTANCE = 6
/** How much of the stage's shorter half-extent the blob's outline may reach. */
const STAGE_FILL = 0.9
/** How far past `scale` the idle lobes typically reach: the displacement is
 *  1 + 0.14 · depth · noise, so about 1.2 at the default depth. */
const LOBE_REACH = 1.2

/**
 * The scale the blob is DRAWN at on a stage of this size: the saved size, capped so
 * the whole blob stays in view — kwami-app's fitKwamiInView. The saved value is not
 * touched; widen the panel again and the blob grows back to it. Without the cap a
 * narrow panel crops a default-sized blob at both sides.
 *
 * Perspective-correct, unlike kwami-app's (which divides the visible plane at z=0):
 * at this 100° field of view a big blob sits close enough to the camera to look far
 * larger than its scale — a sphere of radius R at distance d spans asin(R/d) of the
 * view, not R/d — and that is what cropped Midnight in a narrow panel.
 */
export function fittedBlobScale(scale: number, width: number, height: number): number {
  if (width <= 0 || height <= 0) return scale
  // The silhouette's allowed half-angle on the tighter axis…
  const room = Math.atan(STAGE_FILL * Math.tan(CAMERA_HALF_FOV) * Math.min(1, width / height))
  // …and the radius whose outline subtends exactly that from the camera.
  return Math.min(scale, (CAMERA_DISTANCE * Math.sin(room)) / LOBE_REACH)
}

/** Turn the mesh to a config's pose. Structural for the same reason as BlobSetters. */
export function applyBlobOrientation(
  mesh: { rotation: { set(x: number, y: number, z: number): unknown } },
  degrees: Vec3
): void {
  const rad = Math.PI / 180
  mesh.rotation.set(degrees.x * rad, degrees.y * rad, degrees.z * rad)
}
