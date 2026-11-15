// Vivid: loud accents on dark ground — neon, molten, tropical, electric. Still
// free tier: the punch comes from colour, not from gated effects.
import { hex, theme, type AppearancePreset } from '~/themes/presets/build'

export const VIVID_PRESETS: AppearancePreset[] = [
  {
    // Loud: near-black, magenta and cyan, tight tracking, a strong vignette.
    id: 'neon',
    label: 'Neon',
    collection: 'vivid',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#c026d3'),
          neutral: 'zinc',
          neutralCustom: '#9b7fb5',
          surfaces: { bg: '#fbf7ff', elevated: '#f3ebff', border: '#e6d8f7' },
          text: { heading: '#1a0b26', body: '#3d2450', muted: '#7a5c94' },
          canvas: { bg: '#f7f0ff', grid: '#dcc6f2' }
        }),
        dark: theme({
          accent: hex('#ff2bd6'),
          neutral: 'zinc',
          neutralCustom: '#4a2f6b',
          surfaces: { bg: '#07060d', elevated: '#100c1c', border: '#2a1b46' },
          text: { heading: '#f7e9ff', body: '#d6c5ee', muted: '#8b76ad' },
          canvas: { bg: '#05040a', grid: '#3b1d63' },
          widgets: { up: '#00ffc6', down: '#ff2bd6', grid: '#2a1b46', accent: '#22d3ee' }
        })
      },
      radius: 'sm',
      widgetRadius: 'sm',
      density: 'compact',
      fonts: { sans: 'sora', mono: 'jetbrains-mono' },
      letterSpacing: 'wide',
      glass: 'heavy',
      canvasPatternScale: 'sm',
      canvasVignette: 'strong',
      splashLoader: 'bars'
    })
  },
  {
    // Retro terminal warmth: mustard on bark, compact, faintly 1980s.
    id: 'vintage',
    label: 'Vintage',
    collection: 'vivid',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#b57614'),
          neutral: 'stone',
          neutralCustom: '#a89984',
          surfaces: { bg: '#fbf1c7', elevated: '#f2e5bc', border: '#e0cfa9' },
          text: { heading: '#3c3836', body: '#504945', muted: '#7c6f64' },
          canvas: { bg: '#f7ebbe', grid: '#ddcba4' },
          widgets: { up: '#79740e', down: '#9d0006' }
        }),
        dark: theme({
          accent: hex('#fabd2f'),
          neutral: 'stone',
          neutralCustom: '#665c54',
          surfaces: { bg: '#282828', elevated: '#3c3836', border: '#504945' },
          text: { heading: '#fbf1c7', body: '#ebdbb2', muted: '#a89984' },
          canvas: { bg: '#1d2021', grid: '#3c3836' },
          widgets: { up: '#b8bb26', down: '#fb4934', accent: '#fabd2f' }
        })
      },
      radius: 'sm',
      widgetRadius: 'sm',
      density: 'compact',
      fonts: { sans: 'ibm-plex-sans', mono: 'fira-code' },
      glass: 'off',
      canvasPatternScale: 'md',
      splashLoader: 'bars'
    })
  },
  {
    // Outrun night: hot pink accent, cyan gains, a violet horizon.
    id: 'synthwave',
    label: 'Synthwave',
    collection: 'vivid',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#a21caf'),
          neutral: 'zinc',
          neutralCustom: '#a98fc0',
          surfaces: { bg: '#fdf4ff', elevated: '#f8e8ff', border: '#ecd2f7' },
          text: { heading: '#2a0b3d', body: '#4a1f63', muted: '#815b99' },
          canvas: { bg: '#faeeff', grid: '#e2c3f2' },
          widgets: { up: '#0e7490', down: '#c026d3' }
        }),
        dark: theme({
          accent: hex('#ff4fd8'),
          neutral: 'zinc',
          neutralCustom: '#3d2463',
          surfaces: { bg: '#1a0b2e', elevated: '#24113f', border: '#3b1d63' },
          text: { heading: '#fff0fd', body: '#e3cdf5', muted: '#a184c4' },
          canvas: { bg: '#13072a', grid: '#4a1d7a' },
          widgets: { up: '#00f0ff', down: '#ff4fd8', grid: '#3b1d63', accent: '#ffb84f' }
        })
      },
      radius: 'md',
      widgetRadius: 'lg',
      density: 'comfortable',
      fonts: { sans: 'outfit', mono: 'fira-code' },
      letterSpacing: 'wide',
      glass: 'heavy',
      canvasPatternScale: 'md',
      canvasVignette: 'strong',
      splashLoader: 'bars'
    })
  },
  {
    // Molten orange on charcoal — a forge, tight and hot at the edges.
    id: 'ember',
    label: 'Ember',
    collection: 'vivid',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#c2410c'),
          neutral: 'stone',
          neutralCustom: '#b39a8c',
          surfaces: { bg: '#fff7f2', elevated: '#ffede3', border: '#f6d6c4' },
          text: { heading: '#2e1308', body: '#53291a', muted: '#8e5d47' },
          canvas: { bg: '#fff2ea', grid: '#f0c9b3' },
          widgets: { up: '#15803d', down: '#b91c1c' }
        }),
        dark: theme({
          accent: hex('#ff6b2c'),
          neutral: 'stone',
          neutralCustom: '#45302a',
          surfaces: { bg: '#120c09', elevated: '#1c1410', border: '#33231b' },
          text: { heading: '#fff1e8', body: '#ecd2c2', muted: '#a8836e' },
          canvas: { bg: '#0d0806', grid: '#3a2418' },
          widgets: { up: '#fbbf24', down: '#ef4444', accent: '#ff8a4c' }
        })
      },
      radius: 'sm',
      widgetRadius: 'md',
      density: 'compact',
      fonts: { sans: 'dm-sans', mono: 'jetbrains-mono' },
      glass: 'medium',
      canvasPatternScale: 'sm',
      canvasVignette: 'strong'
    })
  },
  {
    // Tropical shallows: aqua over a deep reef, coral for the losses.
    id: 'lagoon',
    label: 'Lagoon',
    collection: 'vivid',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#0891b2'),
          neutral: 'slate',
          neutralCustom: '#86aab0',
          surfaces: { bg: '#f0fdfa', elevated: '#e2f8f4', border: '#c4ebe4' },
          text: { heading: '#062a30', body: '#164a52', muted: '#4b7a81' },
          canvas: { bg: '#e8faf6', grid: '#b3e2da' },
          widgets: { up: '#0d9488', down: '#e8573f' }
        }),
        dark: theme({
          accent: hex('#22d3ee'),
          neutral: 'slate',
          neutralCustom: '#1f4552',
          surfaces: { bg: '#031c24', elevated: '#082833', border: '#123b49' },
          text: { heading: '#e6fcff', body: '#bfe4ec', muted: '#6fa0ad' },
          canvas: { bg: '#021419', grid: '#0f3a47' },
          widgets: { up: '#34d399', down: '#ff7f6e', accent: '#22d3ee' }
        })
      },
      radius: 'xl',
      widgetRadius: 'xl',
      density: 'spacious',
      fonts: { sans: 'figtree', mono: 'source-code-pro' },
      glass: 'medium',
      canvasPatternScale: 'lg',
      canvasVignette: 'soft'
    })
  },
  {
    // Lime zest on near-black: the sharpest green in the set.
    id: 'citrus',
    label: 'Citrus',
    collection: 'vivid',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#4d7c0f'),
          neutral: 'neutral',
          neutralCustom: '#a3a582',
          surfaces: { bg: '#fbfde8', elevated: '#f4f8d6', border: '#e2eab4' },
          text: { heading: '#1f2a05', body: '#3a4a12', muted: '#65733a' },
          canvas: { bg: '#f8fbe0', grid: '#d6e29a' },
          widgets: { up: '#4d7c0f', down: '#c2410c' }
        }),
        dark: theme({
          accent: hex('#a3e635'),
          neutral: 'neutral',
          neutralCustom: '#3a3f26',
          surfaces: { bg: '#121408', elevated: '#1a1d0e', border: '#2d3317' },
          text: { heading: '#f7fee7', body: '#d9e6b8', muted: '#8f9a6a' },
          canvas: { bg: '#0d0f05', grid: '#2c3313' },
          widgets: { up: '#a3e635', down: '#fb923c', accent: '#facc15' }
        })
      },
      radius: 'md',
      widgetRadius: 'lg',
      density: 'comfortable',
      fonts: { sans: 'public-sans', mono: 'roboto-mono' },
      letterSpacing: 'tight',
      glass: 'light',
      canvasPatternScale: 'md',
      canvasVignette: 'off'
    })
  }
]
