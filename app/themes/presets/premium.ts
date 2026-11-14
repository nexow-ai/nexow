// Premium: the one shelf allowed above the free tier. Each template is built to
// show off a different slice of what Supporter / Sponsor buys — aurora, gradient
// accents, frosted glass, lit panel edges, RGB — so the shelf doubles as a tour
// of the paid controls.
//
// Cards paint these in full whatever the account can render (the look IS the
// pitch); applying one is gated in the picker, which opens the plans upgrade
// instead of applying a folded-back version. `requiredTier()` is the source of
// each template's tier — it is never stored, so the price can't drift from the
// tables in ~/themes/tiers.
import { hex, grad, theme, type AppearancePreset } from '~/themes/presets/build'

export const PREMIUM_PRESETS: AppearancePreset[] = [
  {
    // Supporter — the signature look: aurora gradient accent drifting over a
    // deep navy canvas, frosted panels, soft shadows.
    id: 'aurora',
    label: 'Aurora',
    collection: 'premium',
    patch: () => ({
      themes: {
        light: theme({
          accent: grad('aurora'),
          neutral: 'slate',
          neutralCustom: '#8c95c4',
          surfaces: { bg: '#f5f7ff', elevated: '#ffffff', border: '#dde3f7' },
          text: { heading: '#121a3d', body: '#2e3966', muted: '#69739f' },
          canvas: { bg: '#eef2ff', grid: '#c4cdf0' },
          widgets: { up: '#0891b2', down: '#db2777' }
        }),
        dark: theme({
          accent: grad('aurora'),
          neutral: 'slate',
          neutralCustom: '#2a3358',
          surfaces: { bg: '#070b18', elevated: '#0e1428', border: '#1c2440' },
          text: { heading: '#eef2ff', body: '#c7cff0', muted: '#7d88b3' },
          canvas: { bg: '#050814', grid: '#1a2142' },
          widgets: { up: '#22d3ee', down: '#f472b6', accent: '#b072ff' }
        })
      },
      radius: 'lg',
      widgetRadius: 'xl',
      density: 'comfortable',
      fonts: { sans: 'sora', mono: 'geist-mono' },
      glass: 'heavy',
      elevation: 'soft',
      canvasPatternScale: 'lg',
      canvasAurora: true,
      canvasVignette: 'medium',
      panelGlass: 'medium',
      splashLoader: 'shimmer'
    })
  },
  {
    // Supporter — ice: glass widget shells over an isometric lattice, heavy
    // frosted panels, a glacier gradient.
    id: 'frost',
    label: 'Frost',
    collection: 'premium',
    patch: () => ({
      themes: {
        light: theme({
          accent: grad('glacier'),
          neutral: 'slate',
          neutralCustom: '#93a9c2',
          surfaces: { bg: '#f2f8fc', elevated: '#ffffff', border: '#d4e4f0' },
          text: { heading: '#0c2236', body: '#24425e', muted: '#5e7d99' },
          canvas: { bg: '#e9f3fa', grid: '#c2d9ea' },
          widgets: { up: '#0284c7', down: '#e11d48' }
        }),
        dark: theme({
          accent: grad('glacier'),
          neutral: 'slate',
          neutralCustom: '#2f4a63',
          surfaces: { bg: '#0a1520', elevated: '#10202e', border: '#1e3448' },
          text: { heading: '#e8f6ff', body: '#bfd6e8', muted: '#7896b0' },
          canvas: { bg: '#07111a', grid: '#1b3247' },
          widgets: { up: '#67e8f9', down: '#fda4af', accent: '#a5b4fc' }
        })
      },
      radius: 'xl',
      widgetRadius: 'xl',
      density: 'spacious',
      fonts: { sans: 'inter', mono: 'geist-mono' },
      letterSpacing: 'wide',
      glass: 'heavy',
      elevation: 'soft',
      canvasPattern: 'iso',
      canvasPatternScale: 'lg',
      canvasVignette: 'off',
      widgetSurface: 'glass',
      panelGlass: 'heavy',
      splashLoader: 'pulse'
    })
  },
  {
    // Supporter — a drive into the sunset: sunset gradient, a perspective-ready
    // grid floor, aurora haze, a strong vignette.
    id: 'sunset-drive',
    label: 'Sunset Drive',
    collection: 'premium',
    patch: () => ({
      themes: {
        light: theme({
          accent: grad('sunset'),
          neutral: 'stone',
          neutralCustom: '#c49aa8',
          surfaces: { bg: '#fff6f2', elevated: '#ffece6', border: '#f6d3cb' },
          text: { heading: '#3a0f22', body: '#5c2338', muted: '#955b6d' },
          canvas: { bg: '#fff0ea', grid: '#f1c4c8' },
          widgets: { up: '#0f766e', down: '#e11d48' }
        }),
        dark: theme({
          accent: grad('sunset'),
          neutral: 'zinc',
          neutralCustom: '#3f2350',
          surfaces: { bg: '#140a1f', elevated: '#1f1030', border: '#3a1d4f' },
          text: { heading: '#fff1f6', body: '#ecc9dc', muted: '#a77f99' },
          canvas: { bg: '#10071a', grid: '#4a1f5e' },
          widgets: { up: '#2dd4bf', down: '#f43f5e', accent: '#fb7185' }
        })
      },
      radius: 'md',
      widgetRadius: 'lg',
      density: 'comfortable',
      fonts: { sans: 'manrope', mono: 'fira-code' },
      letterSpacing: 'wide',
      glass: 'medium',
      canvasPattern: 'grid',
      canvasPatternScale: 'lg',
      canvasAurora: true,
      canvasVignette: 'strong',
      panelGlass: 'soft',
      splashLoader: 'pulse'
    })
  },
  {
    // Sponsor — deep space: a dusk gradient, a vivid aurora storm over orbital
    // rings, panels blooming with the accent, dramatic depth.
    id: 'nebula',
    label: 'Nebula',
    collection: 'premium',
    patch: () => ({
      themes: {
        light: theme({
          accent: grad('dusk'),
          neutral: 'zinc',
          neutralCustom: '#9d97c4',
          surfaces: { bg: '#f7f5ff', elevated: '#ffffff', border: '#e0dcf5' },
          text: { heading: '#1b1640', body: '#352f66', muted: '#6f68a0' },
          canvas: { bg: '#f1eeff', grid: '#cfc8f0' },
          widgets: { up: '#16a34a', down: '#e11d48' }
        }),
        dark: theme({
          accent: grad('dusk'),
          neutral: 'slate',
          neutralCustom: '#2d2a55',
          surfaces: { bg: '#080718', elevated: '#100e26', border: '#221e45' },
          text: { heading: '#f1edff', body: '#cdc6f0', muted: '#8a82b8' },
          canvas: { bg: '#060512', grid: '#231f4a' },
          widgets: { up: '#4ade80', down: '#fb7185', accent: '#f0abfc' }
        })
      },
      radius: 'xl',
      widgetRadius: 'xl',
      density: 'comfortable',
      fonts: { sans: 'dm-sans', mono: 'jetbrains-mono' },
      glass: 'heavy',
      elevation: 'dramatic',
      canvasPattern: 'rings',
      canvasPatternScale: 'md',
      canvasAurora: true,
      auroraMotion: 'vivid',
      canvasVignette: 'strong',
      panelGlass: 'medium',
      panelGlow: true,
      splashLoader: 'orbit'
    })
  },
  {
    // Sponsor — the machine room: phosphor green on a circuit board, outlined
    // widget shells that glow under the pointer, a beam running down the panel.
    id: 'mainframe',
    label: 'Mainframe',
    collection: 'premium',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#047857'),
          neutral: 'neutral',
          neutralCustom: '#8aa596',
          surfaces: { bg: '#f2faf5', elevated: '#e6f5ec', border: '#c6e5d3' },
          text: { heading: '#062b18', body: '#16452c', muted: '#4f7a62' },
          canvas: { bg: '#ebf7f0', grid: '#b5dcc5' },
          widgets: { up: '#047857', down: '#be123c' }
        }),
        dark: theme({
          accent: hex('#39ff88'),
          neutral: 'neutral',
          neutralCustom: '#1f3a2a',
          surfaces: { bg: '#030a06', elevated: '#07130c', border: '#123020' },
          text: { heading: '#dcffe9', body: '#a8e6c0', muted: '#5f9a76' },
          canvas: { bg: '#020703', grid: '#0f3a22' },
          widgets: { up: '#39ff88', down: '#ff4d6d', grid: '#123020', accent: '#00e5ff' }
        })
      },
      radius: 'none',
      widgetRadius: 'sm',
      density: 'compact',
      fonts: { sans: 'geist', mono: 'jetbrains-mono' },
      letterSpacing: 'wide',
      glass: 'light',
      canvasPattern: 'circuit',
      canvasPatternScale: 'md',
      canvasVignette: 'medium',
      widgetSurface: 'outline',
      widgetHover: 'glow',
      panelAccentBorder: true,
      panelEdgeBeam: true,
      splashLoader: 'comet'
    })
  },
  {
    // Sponsor — everything at once: a prism gradient that cycles the spectrum
    // (RGB mode), glass widgets that lift, lit and glowing panel edges.
    id: 'prism',
    label: 'Prism',
    collection: 'premium',
    patch: () => ({
      themes: {
        light: theme({
          accent: grad('prism'),
          neutral: 'zinc',
          neutralCustom: '#a0a0b8',
          surfaces: { bg: '#fafaff', elevated: '#ffffff', border: '#e2e2f0' },
          text: { heading: '#111122', body: '#2e2e48', muted: '#6a6a8a' },
          canvas: { bg: '#f4f4fc', grid: '#d0d0e6' },
          widgets: { up: '#16a34a', down: '#dc2626' }
        }),
        dark: theme({
          accent: grad('prism'),
          neutral: 'zinc',
          neutralCustom: '#2a2a3a',
          surfaces: { bg: '#09090f', elevated: '#12121c', border: '#24243a' },
          text: { heading: '#ffffff', body: '#d4d4e8', muted: '#8c8cab' },
          canvas: { bg: '#06060b', grid: '#22223a' },
          widgets: { up: '#4ade80', down: '#f87171', accent: '#c084fc' }
        })
      },
      radius: 'lg',
      widgetRadius: 'lg',
      density: 'comfortable',
      fonts: { sans: 'geist', mono: 'geist-mono' },
      glass: 'heavy',
      elevation: 'dramatic',
      canvasPattern: 'diamonds',
      canvasPatternScale: 'sm',
      canvasVignette: 'medium',
      widgetSurface: 'glass',
      widgetHover: 'lift',
      panelGlass: 'soft',
      panelGlow: true,
      panelEdgeBeam: true,
      rgbMode: true,
      splashLoader: 'ripple'
    })
  }
]
