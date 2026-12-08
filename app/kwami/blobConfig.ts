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
// SCOPE. Two halves, kept apart on purpose:
//
// - The LOOK (KwamiBlobLook): everything in kwami's BlobPresetState that changes how
//   the blob looks — skin, the noise field that shapes it (spikes = frequency,
//   amplitude = depth, time = how fast it flows), the spin and starting pose, the
//   idle breathing, the rim glow (lightIntensity) and the mesh density. A preset IS
//   a look, so applying one replaces this half and nothing else. The first version
//   of this panel kept only skin/colors/scale/spikes/spin/surface, and that is why
//   it read as a flat disc; the defaults and slider ranges are kwami-app's.
// - The BEHAVIOUR (KwamiInteraction): what clicking, hovering, dragging and poking
//   the blob does. kwami-app stores the same sections, but only half of them reach
//   its renderer — hover and drag are saved and never read. Here every field is
//   wired (KwamiBody), and a preset never touches them: picking "Lava" must not
//   turn off your right-click.
//
// Still left at the library's defaults: glass mode (it only toggles a stencil write
// that kwami-app's scene-background compositor reads — nothing here reads it, so it
// would be a switch that does nothing) and the audio-reactivity tuning.

import type { AvatarBlobPreset, BlobSkinType } from 'kwami'

export interface Vec3 { x: number, y: number, z: number }

export interface KwamiBlobLook {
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

/** What a click on the blob can do. kwami-app's list minus `switchRenderer` (there
 *  is one renderer here), `moveToClick` (it walks the blob off a panel-sized stage
 *  the fit below has just centred it on) and start/stop listening (the toggle covers
 *  both, and they would bypass the mic state the stage shows). */
export const BLOB_ACTIONS = ['none', 'pulse', 'toggleListening', 'think', 'randomize'] as const
export type BlobAction = typeof BLOB_ACTIONS[number]

export const BLOB_CURSORS = ['pointer', 'grab', 'crosshair', 'default'] as const
export type BlobCursor = typeof BLOB_CURSORS[number]

export interface BlobClickBinding { enabled: boolean, action: BlobAction }

export interface KwamiInteraction {
  click: BlobClickBinding
  doubleClick: BlobClickBinding
  rightClick: BlobClickBinding
  doubleRightClick: BlobClickBinding
  /** Cursor over the blob, and an optional glow while the pointer is on it. */
  hover: { enabled: boolean, highlight: boolean, cursor: BlobCursor }
  /** Turning the blob by dragging it. */
  drag: { enabled: boolean, sensitivity: number }
  /** The dent a poke leaves (BlobXyz touch points). */
  touch: { strength: number, duration: number, maxPoints: number }
  /** The blob turns to look at the pointer (this overrides spin and pose while on). */
  cursorFollow: { enabled: boolean, sensitivity: number }
}

export interface KwamiBlobConfig extends KwamiBlobLook {
  interaction: KwamiInteraction
  /** Which default this record was written against (see BLOB_CONFIG_REV). */
  rev: number
}

/**
 * Bumped when the DEFAULT look changes, so a record that still sits on the old
 * default can be moved to the new one exactly once. Without it the move could
 * only key on "looks like the old default" — and then nobody could ever pick
 * that look again: sanitize runs on every slider tick and would keep swapping it.
 *   2 → the radial look (kwami-app's default), up to 2026-11-01
 *   3 → Plasma Storm with a soft rim glow
 */
export const BLOB_CONFIG_REV = 3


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
 *    32–512. The mesh is re-displaced on the CPU every frame, on the main thread,
 *    and that cost is linear in the vertex count — measured with rendering stubbed
 *    out: ~6ms a frame at 120, ~11ms at 160, ~13ms at 180, ~24ms at 220. Ice's 280
 *    would buy no visible smoothness at panel size for a main thread with no frame
 *    budget left.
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

/** kwami-app's interaction slider ranges (BlobXyzSettings.vue). The follow range is
 *  also what BlobXyz.setCursorFollowSensitivity clamps to. */
export const INTERACTION_LIMITS = {
  dragSensitivity: { min: 0.1, max: 3, step: 0.1 },
  touchStrength: { min: 0.1, max: 3, step: 0.1 },
  touchDuration: { min: 100, max: 3000, step: 100 },
  touchPoints: { min: 1, max: 20, step: 1 },
  followSensitivity: { min: 0.1, max: 2.5, step: 0.05 }
} satisfies Record<string, Limit>

/** What a poke's strength is multiplied by on its way to the library. Its dent caps
 *  its depth (-0.7) and at strength 1 only reaches that at the very point clicked,
 *  so a click barely dimpled the blob; more strength widens the squish instead. */
const TOUCH_GAIN = 2.5

/** kwami-app's defaults (stores/avatar.blob-xyz.ts getDefaultClickEvents /
 *  getDefaultCursorTouch), with the double right-click — kwami-app's renderer
 *  switch — given the thinking swirl instead. */
export const DEFAULT_INTERACTION: KwamiInteraction = {
  click: { enabled: true, action: 'pulse' },
  doubleClick: { enabled: true, action: 'toggleListening' },
  rightClick: { enabled: true, action: 'randomize' },
  doubleRightClick: { enabled: true, action: 'think' },
  hover: { enabled: true, highlight: false, cursor: 'pointer' },
  drag: { enabled: true, sensitivity: 1 },
  touch: { strength: 1, duration: 1100, maxPoints: 5 },
  cursorFollow: { enabled: false, sensitivity: 1 }
}

/** kwami-app's blob defaults (stores/avatar.blob-xyz.ts), with two deliberate
 *  departures:
 *  - the skin and glow. kwami-app opens on `radial`, an UNLIT color wheel: on the
 *    panel stage it read as a flat cut-out ("disgusting" was the word). The lit
 *    single-color skins (gloss, metal, chrome, jade) only use the X color, so with
 *    these colors they render as a red ball. Plasma keeps all three colors and,
 *    with a little rim glow, reads as a lit orb — side-by-side renders of a dozen
 *    candidates in the default colors were the deciding evidence.
 *  - the resolution: kwami-app's workspace uses 180, but that is ~24% more
 *    main-thread time every frame than 160 (see BLOB_LIMITS) for a difference the
 *    2× supersampled panel stage doesn't show. */
export const DEFAULT_BLOB_CONFIG: KwamiBlobConfig = {
  skin: 'plasma',
  colors: { x: '#ff0066', y: '#00ff66', z: '#6600ff' },
  scale: 3.2,
  spikes: { x: 3.1, y: 3.6, z: 2.8 },
  amplitude: { x: 0.95, y: 1, z: 0.88 },
  time: { x: 1, y: 1, z: 1 },
  rotation: { x: 0.002, y: 0.003, z: 0.001 },
  orientation: { x: 0, y: 0, z: 0 },
  breathing: 0.035,
  shininess: 50,
  lightIntensity: 1.5,
  opacity: 1,
  wireframe: false,
  resolution: 160,
  interaction: DEFAULT_INTERACTION,
  rev: BLOB_CONFIG_REV
}

/** The rev-2 default look: everything as now, but the radial skin with no glow. */
const REV2_DEFAULT_LOOK: KwamiBlobLook = {
  ...blobLookOf(DEFAULT_BLOB_CONFIG),
  skin: 'radial',
  lightIntensity: 0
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
  const o = asRecord(v)
  return {
    x: clampNum(o.x, limit, fallback.x),
    y: clampNum(o.y, limit, fallback.y),
    z: clampNum(o.z, limit, fallback.z)
  }
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? v as T : fallback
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

function sanitizeBinding(v: unknown, fallback: BlobClickBinding): BlobClickBinding {
  const o = asRecord(v)
  return { enabled: bool(o.enabled, fallback.enabled), action: oneOf(o.action, BLOB_ACTIONS, fallback.action) }
}

/** The behaviour half, key by key — a record from before it existed gets the defaults. */
export function sanitizeInteraction(input: unknown): KwamiInteraction {
  const o = asRecord(input)
  const d = DEFAULT_INTERACTION
  const L = INTERACTION_LIMITS
  const hover = asRecord(o.hover)
  const drag = asRecord(o.drag)
  const touch = asRecord(o.touch)
  const follow = asRecord(o.cursorFollow)
  return {
    click: sanitizeBinding(o.click, d.click),
    doubleClick: sanitizeBinding(o.doubleClick, d.doubleClick),
    rightClick: sanitizeBinding(o.rightClick, d.rightClick),
    doubleRightClick: sanitizeBinding(o.doubleRightClick, d.doubleRightClick),
    hover: {
      enabled: bool(hover.enabled, d.hover.enabled),
      highlight: bool(hover.highlight, d.hover.highlight),
      cursor: oneOf(hover.cursor, BLOB_CURSORS, d.hover.cursor)
    },
    drag: {
      enabled: bool(drag.enabled, d.drag.enabled),
      sensitivity: clampNum(drag.sensitivity, L.dragSensitivity, d.drag.sensitivity)
    },
    touch: {
      strength: clampNum(touch.strength, L.touchStrength, d.touch.strength),
      duration: Math.round(clampNum(touch.duration, L.touchDuration, d.touch.duration)),
      maxPoints: Math.round(clampNum(touch.maxPoints, L.touchPoints, d.touch.maxPoints))
    },
    cursorFollow: {
      enabled: bool(follow.enabled, d.cursorFollow.enabled),
      sensitivity: clampNum(follow.sensitivity, L.followSensitivity, d.cursorFollow.sensitivity)
    }
  }
}

/**
 * Clamp an arbitrary record into a well-formed config. Everything that reaches the
 * renderer goes through here — restored localStorage, a cloud-synced settings doc, a
 * hand-edited key, a preset — so no out-of-range number or non-hex color can reach
 * a shader uniform. Missing fields fall back to the default rather than rejecting
 * the whole record: a config that lost one key should cost the user that key, not
 * their whole blob. The same rule is what carries a record written by an older
 * version of this panel forward — its knobs survive and the new ones arrive at
 * their defaults — with the one exception of the untouched first-version default,
 * which is replaced outright (see LEGACY_DEFAULT).
 *
 * The skin is checked as a non-empty string only, because the catalogue lives in
 * the library and importing it here would undo the chunking above. An unknown name
 * is a SAFE failure by construction: BlobXyz.setSkin looks the name up in its
 * pre-built material map and returns without touching the mesh when it misses, so
 * a stale skin leaves the previous one on screen rather than breaking the render.
 */
export function sanitizeBlobConfig(input: unknown): KwamiBlobConfig {
  const o = asRecord(input)
  const d = DEFAULT_BLOB_CONFIG
  if (isLegacyDefault(o)) return structuredClone(d)
  const out = sanitizeFields(o)
  // A record from before rev 3 that still sits exactly on the old default look was
  // never customised: move its look to the new default, keep its interactions.
  const rev = typeof o.rev === 'number' ? o.rev : 0
  if (rev < BLOB_CONFIG_REV && JSON.stringify(blobLook(out)) === JSON.stringify(REV2_DEFAULT_LOOK)) {
    return { ...structuredClone(blobLook(d)), interaction: out.interaction, rev: BLOB_CONFIG_REV }
  }
  return out
}

function sanitizeFields(o: Record<string, unknown>): KwamiBlobConfig {
  const d = DEFAULT_BLOB_CONFIG
  const colors = asRecord(o.colors)
  const pose = asRecord(o.orientation)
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
    resolution: Math.round(clampNum(o.resolution, BLOB_LIMITS.resolution, d.resolution) / 10) * 10,
    interaction: sanitizeInteraction(o.interaction),
    rev: BLOB_CONFIG_REV
  }
}

/** The look half of a config — what a preset sets and what "is this preset the one
 *  you're on" compares. */
export function blobLook(config: KwamiBlobConfig): KwamiBlobLook {
  return blobLookOf(config)
}

// A function declaration, so it is hoisted above REV2_DEFAULT_LOOK, which needs it.
function blobLookOf(config: KwamiBlobConfig): KwamiBlobLook {
  const { interaction: _behaviour, rev: _rev, ...look } = config
  return look
}

/** One of the library's shipped blob presets, as a look. Apply it over the current
 *  config (`{ ...current, ...look }`) so the interaction settings survive. */
export function blobConfigFromPreset(preset: AvatarBlobPreset): KwamiBlobLook {
  const { skin, shape, animation } = preset.blob
  return blobLook(sanitizeBlobConfig({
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
  }))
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
  setTouchStrength(strength: number): void
  setTouchDuration(duration: number): void
  setMaxTouchPoints(max: number): void
  setCursorFollowEnabled(enabled: boolean): void
  setCursorFollowSensitivity(value: number): void
  /** The idle swell has no setter; the displacement loop re-reads this every frame. */
  audioEffects: { breathing?: number }
}

/**
 * Push a whole config at the renderer — the first paint, and any change of skin.
 *
 * NOT here, on purpose: `resolution` and `orientation`. A resolution change rebuilds
 * the geometry (~150ms at 160), and the orientation overwrites the pose the spin has
 * carried the mesh to — run on every slider tick, one would hitch and the other
 * would snap the blob back. The panel applies each only when that field changes.
 *
 * SKIN GOES FIRST, and that ordering is load-bearing: `setSkin` swaps the mesh's
 * material for another pre-built one and carries the CURRENT color/opacity/
 * shininess/wireframe across (see BlobXyz.setSkin) — and it reads the shininess off
 * the OUTGOING material, falling back to 50 when that skin has no such uniform.
 * Applied last it would stamp those values back over everything set in the same pass.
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
  applyBlobTouch(blob, config.interaction)
}

function applyBlobTouch(blob: BlobSetters, i: KwamiInteraction): void {
  blob.setTouchStrength(i.touch.strength * TOUCH_GAIN)
  blob.setTouchDuration(i.touch.duration)
  blob.setMaxTouchPoints(i.touch.maxPoints)
  blob.setCursorFollowSensitivity(i.cursorFollow.sensitivity)
  blob.setCursorFollowEnabled(i.cursorFollow.enabled)
}

const sameVec = (a: Vec3, b: Vec3) => a.x === b.x && a.y === b.y && a.z === b.z

/**
 * Push only what changed between two configs. This is the per-tick path: a slider
 * drag writes the config on every step, and `applyBlobConfig` would then call all
 * of the setters — three of which (skin, opacity, glow) flag every one of the 22
 * pre-built skin materials `needsUpdate`, so three.js re-resolves the program on
 * every frame you drag. A skin change still goes through the full apply, because
 * setSkin carries state over from the outgoing material (see applyBlobConfig).
 *
 * `prev` null means "nothing applied yet" — the full apply.
 */
export function applyBlobConfigDiff(blob: BlobSetters, prev: KwamiBlobConfig | null, next: KwamiBlobConfig): void {
  if (!prev || prev.skin !== next.skin) {
    applyBlobConfig(blob, next)
    return
  }
  const c = next.colors
  if (c.x !== prev.colors.x || c.y !== prev.colors.y || c.z !== prev.colors.z) blob.setColors(c.x, c.y, c.z)
  if (next.scale !== prev.scale) blob.setScale(next.scale)
  if (!sameVec(next.spikes, prev.spikes)) blob.setSpikes(next.spikes.x, next.spikes.y, next.spikes.z)
  if (!sameVec(next.amplitude, prev.amplitude)) blob.setAmplitude(next.amplitude.x, next.amplitude.y, next.amplitude.z)
  if (!sameVec(next.time, prev.time)) blob.setTime(next.time.x, next.time.y, next.time.z)
  if (!sameVec(next.rotation, prev.rotation)) blob.setRotation(next.rotation.x, next.rotation.y, next.rotation.z)
  if (next.shininess !== prev.shininess) blob.setShininess(next.shininess)
  if (next.lightIntensity !== prev.lightIntensity) blob.setLightIntensity(next.lightIntensity)
  if (next.opacity !== prev.opacity) blob.setOpacity(next.opacity)
  if (next.wireframe !== prev.wireframe) blob.setWireframe(next.wireframe)
  if (next.breathing !== prev.breathing) blob.audioEffects.breathing = next.breathing
  const a = next.interaction
  const b = prev.interaction
  if (a.touch.strength !== b.touch.strength) blob.setTouchStrength(a.touch.strength * TOUCH_GAIN)
  if (a.touch.duration !== b.touch.duration) blob.setTouchDuration(a.touch.duration)
  if (a.touch.maxPoints !== b.touch.maxPoints) blob.setMaxTouchPoints(a.touch.maxPoints)
  if (a.cursorFollow.sensitivity !== b.cursorFollow.sensitivity) blob.setCursorFollowSensitivity(a.cursorFollow.sensitivity)
  if (a.cursorFollow.enabled !== b.cursorFollow.enabled) blob.setCursorFollowEnabled(a.cursorFollow.enabled)
}

/**
 * The panel's camera, handed to the library's Scene (`fov`, `cameraPosition`).
 *
 * NOT the library's default 100° at z = 6. That is a fisheye: a blob of radius 3.2
 * sits barely 3 units from the lens, so its near side balloons, its silhouette is
 * mostly the lobes closest to the camera, and every lit skin reads as a flat cut-out
 * with smeared edges. A 40° lens from 14 units away frames the same blob at the same
 * size with a fraction of the distortion — side-by-side renders of the shipped
 * presets were the deciding evidence (lobes read as volume, specular reads as a
 * highlight instead of a streak).
 */
export const BLOB_CAMERA = { fov: 40, distance: 14 } as const

/** Most pixels the blob's drawing buffer may hold. Measured on an Intel UHD (CML GT2)
 *  with the panel maximized (1030×876 CSS px): 2× (3.6 Mpx) dropped frames, 1.6×
 *  (2.3 Mpx) held 60fps. */
export const STAGE_PIXEL_BUDGET = 2_400_000
/** The supersampling factor the panel aims for on a 1× screen. */
const STAGE_SUPERSAMPLE = 2

/**
 * Drawing-buffer density for a stage of this CSS size. Supersampled to 2× even on a
 * 1× screen: the blob is one mesh of cheap fragment shaders, and at 1× its lobed
 * silhouette and the halftone/stepped/hologram skins alias into stair-steps and
 * moiré. But fill cost grows with the stage, so a big (maximized) stage tapers
 * toward the pixel budget instead — never below the screen's own density, which
 * would blur it, and never above 3×.
 */
export function stagePixelRatio(devicePixelRatio: number, width: number, height: number): number {
  const native = Math.max(1, devicePixelRatio)
  const area = width * height
  const affordable = area > 0 ? Math.sqrt(STAGE_PIXEL_BUDGET / area) : STAGE_SUPERSAMPLE
  const target = Math.min(STAGE_SUPERSAMPLE, affordable)
  return Math.min(3, Math.max(native, target))
}

const CAMERA_HALF_FOV = (BLOB_CAMERA.fov / 2) * (Math.PI / 180)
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
 * a sphere of radius R at distance d spans asin(R/d) of the view, not R/d.
 */
export function fittedBlobScale(scale: number, width: number, height: number): number {
  if (width <= 0 || height <= 0) return scale
  // The silhouette's allowed half-angle on the tighter axis…
  const room = Math.atan(STAGE_FILL * Math.tan(CAMERA_HALF_FOV) * Math.min(1, width / height))
  // …and the radius whose outline subtends exactly that from the camera.
  return Math.min(scale, (BLOB_CAMERA.distance * Math.sin(room)) / LOBE_REACH)
}

/** Turn the mesh to a config's pose. Structural for the same reason as BlobSetters. */
export function applyBlobOrientation(
  mesh: { rotation: { set(x: number, y: number, z: number): unknown } },
  degrees: Vec3
): void {
  const rad = Math.PI / 180
  mesh.rotation.set(degrees.x * rad, degrees.y * rad, degrees.z * rad)
}

/** The mesh's current pose as a config orientation (whole degrees, 0–359) — what a
 *  drag leaves behind, so the next reload opens on the angle you turned it to. */
export function orientationFromRadians(rotation: Vec3): Vec3 {
  const deg = (r: number) => ((Math.round((r * 180) / Math.PI) % 360) + 360) % 360
  return { x: deg(rotation.x), y: deg(rotation.y), z: deg(rotation.z) }
}

/** Past this much pointer travel a press is a drag, and its trailing click must not poke. */
export const DRAG_CLICK_SLOP_PX = 4

/** The library's own drag factor (BlobXyz.enableClickInteraction), times the user's sensitivity. */
const DRAG_RADIANS_PER_PX = 0.01

/** Turn an object by one pointer-move of a drag, the way the library's mouse drag does. */
export function turnByDrag(rotation: Vec3, dx: number, dy: number, sensitivity: number): void {
  const k = DRAG_RADIANS_PER_PX * sensitivity
  rotation.y += dx * k
  rotation.x += dy * k
  rotation.z += (Math.abs(dx) > Math.abs(dy) ? dx : -dy) * k * 0.5
}
