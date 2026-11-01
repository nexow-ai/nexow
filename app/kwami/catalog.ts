// The Kwami panel's pickers, as data: the skin families kwami-app groups its skin
// grid into, a CSS preview for every skin, and lucide icons for the library's
// presets. Pure and free of `kwami` at runtime (see the header of ./blobConfig);
// the skin labels themselves still come from the library's BLOB_SKIN_LABELS.

export type SkinFamily = 'core' | 'material' | 'stylized'
export type SkinFilter = 'all' | SkinFamily

/** kwami-app's grid order and families (BlobXyzSettings.vue SKINS / SKIN_CATEGORIES).
 *  A skin the library adds later falls into `core` and still shows under "All". */
export const SKIN_FAMILIES: Record<string, SkinFamily> = {
  'radial': 'core',
  'banded': 'core',
  'striped': 'core',
  'marble': 'core',
  'fresnel': 'core',
  'iridescent': 'core',
  'spiral': 'core',
  'plasma': 'core',
  'gradient': 'core',
  'matte': 'material',
  'glossy': 'material',
  'metallic': 'material',
  'subsurface': 'material',
  'chrome': 'material',
  'clay': 'material',
  'jade': 'material',
  'toon-matcap': 'stylized',
  'hologram': 'stylized',
  'flat': 'stylized',
  'stepped': 'stylized',
  'halftone': 'stylized',
  'outlined': 'stylized'
}

export const SKIN_FILTERS: readonly SkinFilter[] = ['all', 'core', 'material', 'stylized']

export function skinFamily(skin: string): SkinFamily {
  return SKIN_FAMILIES[skin] ?? 'core'
}

/** Skins in kwami-app's order, then any the library has that it doesn't know. */
export function orderSkins(available: readonly string[]): string[] {
  const known = Object.keys(SKIN_FAMILIES).filter(s => available.includes(s))
  return [...known, ...available.filter(s => !(s in SKIN_FAMILIES))]
}

/** A CSS background that hints at each skin in the blob's own colors — kwami-app's
 *  skinGradient, with an inset highlight so every tile reads as a little sphere. */
export function skinSwatch(skin: string, c: { x: string, y: string, z: string }): string {
  const { x, y, z } = c
  const shine = 'radial-gradient(circle at 32% 28%, rgb(255 255 255 / 0.45), transparent 42%)'
  const base: Record<string, string> = {
    'radial': `conic-gradient(${x}, ${y}, ${z}, ${x})`,
    'banded': `linear-gradient(180deg, ${x} 0%, ${y} 50%, ${z} 100%)`,
    'striped': `repeating-linear-gradient(45deg, ${x} 0 4px, ${y} 4px 8px, ${z} 8px 12px)`,
    'marble': `radial-gradient(ellipse at 30% 40%, ${x}, ${y} 50%, ${z})`,
    'fresnel': `radial-gradient(circle, #0b0b12 30%, ${x} 62%, ${y} 80%, ${z})`,
    'iridescent': `linear-gradient(135deg, ${x}, ${y}, ${z}, ${x})`,
    'spiral': `conic-gradient(from 45deg, ${x}, ${y}, ${z}, ${x}, ${y}, ${z})`,
    'plasma': `radial-gradient(circle at 30% 70%, ${x}, transparent 60%), radial-gradient(circle at 70% 30%, ${y}, transparent 60%), radial-gradient(circle at 50% 50%, ${z}, ${z})`,
    'gradient': `linear-gradient(180deg, ${x} 0%, ${y} 50%, ${z} 100%)`,
    'matte': `linear-gradient(135deg, ${x}, ${x}dd)`,
    'glossy': `radial-gradient(circle at 35% 35%, #fff 0%, ${x} 40%, ${x}88 100%)`,
    'metallic': `linear-gradient(160deg, ${x}44, ${x}, #fff, ${x}, ${x}44)`,
    'subsurface': `radial-gradient(circle, ${x}88, ${x}, ${x}cc)`,
    'chrome': 'linear-gradient(160deg, #333, #eee, #999, #fff, #666)',
    'clay': 'linear-gradient(135deg, #c4956a, #d4a574, #e8c9a8)',
    'jade': 'radial-gradient(circle, #6ee7a0, #2ecc71, #1a9c52)',
    'toon-matcap': `linear-gradient(180deg, ${x}, ${x}88, ${x}44)`,
    'hologram': 'linear-gradient(135deg, #ff6b6b, #feca57, #48dbfb, #ff9ff3, #54a0ff)',
    'flat': `linear-gradient(180deg, ${x} 50%, ${x}66 50%)`,
    'stepped': `linear-gradient(180deg, ${x} 25%, ${y} 25%, ${y} 50%, ${x}88 50%, ${x}88 75%, ${x}44 75%)`,
    'halftone': `radial-gradient(circle, ${x} 30%, ${y} 30%)`,
    'outlined': `linear-gradient(135deg, ${x}22, ${x}, ${x}22)`
  }
  return `${shine}, ${base[skin] ?? `linear-gradient(135deg, ${x}, ${y}, ${z})`}`
}

/** The library's presets name Phosphor icons (`ph:*-duotone`); Nexow bundles lucide. */
const PRESET_ICON_MAP: Record<string, string> = {
  'lightning': 'i-lucide-zap',
  'waves': 'i-lucide-waves',
  'sun-horizon': 'i-lucide-sunset',
  'star': 'i-lucide-sparkles',
  'fire-simple': 'i-lucide-flame',
  'fire': 'i-lucide-flame',
  'cloud': 'i-lucide-cloud',
  'moon': 'i-lucide-moon',
  'skull': 'i-lucide-skull',
  'crown': 'i-lucide-crown',
  'snowflake': 'i-lucide-snowflake',
  'tree': 'i-lucide-trees',
  'planet': 'i-lucide-orbit',
  'circle': 'i-lucide-circle'
}

export function presetIcon(icon: string | undefined): string {
  const name = (icon ?? '').replace(/^ph:/, '').replace(/-(duotone|bold|fill|light|thin|regular)$/, '')
  return PRESET_ICON_MAP[name] ?? 'i-lucide-sparkle'
}
