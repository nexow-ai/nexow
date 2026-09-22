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
// SCOPE. These knobs are the subset of kwami's BlobPresetState that the panel
// actually drives through the renderer's setters. A preset carries more than that
// (amplitude, time, breathing, cursor/touch); the rest is deliberately left at the
// library's own defaults rather than mirrored into a second source of truth that
// would then have to be kept in step with every kwami release.

import type { AvatarBlobPreset, BlobSkinType } from 'kwami'

export interface Vec3 { x: number, y: number, z: number }

export interface KwamiBlobConfig {
  skin: BlobSkinType
  colors: { x: string, y: string, z: string }
  scale: number
  spikes: Vec3
  rotation: Vec3
  shininess: number
  opacity: number
  wireframe: boolean
}

export interface Limit { min: number, max: number, step: number }

/** Slider bounds. Taken from the library's OWN randomizer ranges (see
 *  kwami/src/avatar/randomizer.ts) so a hand-dragged blob can only land somewhere
 *  the library would have put it itself — except `rotation`, whose ceiling is 0.02
 *  because that is what the fastest shipped preset (RGB Pulse) spins at, and
 *  clamping a preset on the way in would quietly redraw it. */
export const BLOB_LIMITS: Record<'scale' | 'spikes' | 'rotation' | 'shininess' | 'opacity', Limit> = {
  scale: { min: 1.5, max: 5, step: 0.1 },
  spikes: { min: 0, max: 3, step: 0.05 },
  rotation: { min: 0, max: 0.02, step: 0.001 },
  shininess: { min: 0, max: 150, step: 1 },
  opacity: { min: 0.1, max: 1, step: 0.01 }
}

export const DEFAULT_BLOB_CONFIG: KwamiBlobConfig = {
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

/**
 * Clamp an arbitrary record into a well-formed config. Everything that reaches the
 * renderer goes through here — restored localStorage, a cloud-synced settings doc, a
 * hand-edited key, a preset — so no out-of-range number or non-hex color can reach
 * a shader uniform. Missing fields fall back to the default rather than rejecting
 * the whole record: a config that lost one key should cost the user that key, not
 * their whole blob.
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
  const colors = o.colors && typeof o.colors === 'object'
    ? o.colors as Record<string, unknown>
    : {}
  const d = DEFAULT_BLOB_CONFIG
  return {
    skin: typeof o.skin === 'string' && o.skin ? o.skin as BlobSkinType : d.skin,
    colors: {
      x: hexColor(colors.x, d.colors.x),
      y: hexColor(colors.y, d.colors.y),
      z: hexColor(colors.z, d.colors.z)
    },
    scale: clampNum(o.scale, BLOB_LIMITS.scale, d.scale),
    spikes: clampVec3(o.spikes, BLOB_LIMITS.spikes, d.spikes),
    rotation: clampVec3(o.rotation, BLOB_LIMITS.rotation, d.rotation),
    shininess: clampNum(o.shininess, BLOB_LIMITS.shininess, d.shininess),
    opacity: clampNum(o.opacity, BLOB_LIMITS.opacity, d.opacity),
    wireframe: typeof o.wireframe === 'boolean' ? o.wireframe : d.wireframe
  }
}

/** One of the library's shipped blob presets, flattened onto our knobs. */
export function blobConfigFromPreset(preset: AvatarBlobPreset): KwamiBlobConfig {
  const { skin, shape, animation } = preset.blob
  return sanitizeBlobConfig({
    skin: skin?.type,
    colors: skin?.colors,
    scale: shape?.scale,
    spikes: shape?.spikes,
    rotation: animation?.rotation,
    shininess: skin?.shininess,
    opacity: skin?.opacity,
    wireframe: skin?.wireframe
  })
}

/** The renderer surface this module drives — structural, so the mapping can be
 *  tested without a WebGL context. `BlobXyz` satisfies it. */
export interface BlobSetters {
  setSkin(skin: BlobSkinType): void
  setColors(x: string, y: string, z: string): void
  setScale(scale: number): void
  setSpikes(x: number, y: number, z: number): void
  setRotation(x: number, y: number, z: number): void
  setShininess(value: number): void
  setOpacity(value: number): void
  setWireframe(enabled: boolean): void
}

/**
 * Push a whole config at the renderer.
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
  blob.setRotation(config.rotation.x, config.rotation.y, config.rotation.z)
  blob.setShininess(config.shininess)
  blob.setOpacity(config.opacity)
  blob.setWireframe(config.wireframe)
}
