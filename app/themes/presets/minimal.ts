// Minimal: restrained chrome where the data does the talking — square or near-
// square corners, dense type, one accent. Free tier, every one.
import { pal, hex, theme, type AppearancePreset } from '~/themes/presets/build'

export const MINIMAL_PRESETS: AppearancePreset[] = [
  {
    id: 'nexow',
    label: 'Nexow',
    collection: 'minimal',
    patch: () => ({
      themes: {
        light: theme({ accent: pal('teal'), neutral: 'zinc' }),
        dark: theme({ accent: pal('green'), neutral: 'zinc' })
      },
      radius: 'md',
      widgetRadius: 'lg',
      density: 'comfortable'
    })
  },
  {
    id: 'terminal',
    label: 'Terminal',
    collection: 'minimal',
    patch: () => ({
      themes: {
        light: theme({ accent: pal('green'), neutral: 'gray' }),
        dark: theme({ accent: pal('green'), neutral: 'neutral', surfaces: { bg: '#0a0a0a' } })
      },
      radius: 'none',
      widgetRadius: 'none',
      density: 'compact',
      fonts: { sans: 'default', mono: 'jetbrains-mono' }
    })
  },
  {
    // Zero chroma. Square corners, dense type, the accent is a shade of grey.
    id: 'mono',
    label: 'Mono',
    collection: 'minimal',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#525252'),
          neutral: 'neutral',
          surfaces: { bg: '#ffffff', elevated: '#f5f5f5', border: '#d4d4d4' },
          text: { heading: '#0a0a0a', body: '#262626', muted: '#737373' },
          canvas: { bg: '#fafafa', grid: '#d4d4d4' },
          widgets: { up: '#171717', down: '#a3a3a3', grid: '#e5e5e5' }
        }),
        dark: theme({
          accent: hex('#d4d4d4'),
          neutral: 'neutral',
          surfaces: { bg: '#0a0a0a', elevated: '#171717', border: '#2e2e2e' },
          text: { heading: '#fafafa', body: '#d4d4d4', muted: '#8a8a8a' },
          canvas: { bg: '#050505', grid: '#262626' },
          widgets: { up: '#fafafa', down: '#525252', grid: '#262626' }
        })
      },
      radius: 'none',
      widgetRadius: 'none',
      density: 'compact',
      fonts: { sans: 'geist', mono: 'geist-mono' },
      letterSpacing: 'tight',
      glass: 'off',
      canvasPattern: 'none',
      splashLoader: 'horizontal'
    })
  },
  {
    // Cool pro graphite: the trading-desk dark, blue accent, tight and quiet.
    id: 'graphite',
    label: 'Graphite',
    collection: 'minimal',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#2563eb'),
          neutral: 'zinc',
          neutralCustom: '#8a8f98',
          surfaces: { bg: '#f6f7f9', elevated: '#ffffff', border: '#dfe2e7' },
          text: { heading: '#111317', body: '#2b2f36', muted: '#6b7280' },
          canvas: { bg: '#eef0f3', grid: '#c9ced6' },
          widgets: { up: '#16a34a', down: '#dc2626' }
        }),
        dark: theme({
          accent: hex('#3b82f6'),
          neutral: 'zinc',
          neutralCustom: '#3a3f47',
          surfaces: { bg: '#111317', elevated: '#191c21', border: '#262a31' },
          text: { heading: '#f3f4f6', body: '#d1d5db', muted: '#8b919b' },
          canvas: { bg: '#0c0e11', grid: '#23272e' },
          widgets: { up: '#22c55e', down: '#ef4444', accent: '#60a5fa' }
        })
      },
      radius: 'sm',
      widgetRadius: 'md',
      density: 'compact',
      fonts: { sans: 'geist', mono: 'geist-mono' },
      glass: 'light',
      canvasPatternScale: 'sm',
      canvasVignette: 'soft'
    })
  },
  {
    // Amber phosphor on a dead-black tube: a CRT, warm and glowing at the edges.
    id: 'phosphor',
    label: 'Phosphor',
    collection: 'minimal',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#b45309'),
          neutral: 'stone',
          neutralCustom: '#a8916a',
          surfaces: { bg: '#fffaf0', elevated: '#fbf1dc', border: '#ead9b5' },
          text: { heading: '#2b1d05', body: '#4a3510', muted: '#87672f' },
          canvas: { bg: '#fdf5e4', grid: '#e3cf9f' },
          widgets: { up: '#a16207', down: '#b91c1c' }
        }),
        dark: theme({
          accent: hex('#ffb000'),
          neutral: 'stone',
          neutralCustom: '#4a3a1c',
          surfaces: { bg: '#0c0a06', elevated: '#15110a', border: '#2e2410' },
          text: { heading: '#ffd27a', body: '#f0b955', muted: '#a07a3a' },
          canvas: { bg: '#080703', grid: '#3a2c10' },
          widgets: { up: '#ffb000', down: '#ff5a36', grid: '#2e2410', accent: '#ffd27a' }
        })
      },
      radius: 'none',
      widgetRadius: 'none',
      density: 'compact',
      fonts: { sans: 'ibm-plex-sans', mono: 'jetbrains-mono' },
      letterSpacing: 'wider',
      glass: 'off',
      canvasPatternScale: 'sm',
      canvasVignette: 'strong',
      splashLoader: 'bars'
    })
  },
  {
    // Drafting paper: square corners, a fine dot pitch, mono everywhere, and the
    // wide tracking of a technical drawing.
    id: 'blueprint',
    label: 'Blueprint',
    collection: 'minimal',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#0e7490'),
          neutral: 'slate',
          neutralCustom: '#7089a8',
          surfaces: { bg: '#eaf1f8', elevated: '#dfe9f4', border: '#c2d4e8' },
          text: { heading: '#0b2540', body: '#1d3d5c', muted: '#5b7896' },
          canvas: { bg: '#e4edf7', grid: '#a9c3e0' }
        }),
        dark: theme({
          accent: hex('#38bdf8'),
          neutral: 'slate',
          neutralCustom: '#3f5a75',
          surfaces: { bg: '#0b1a2b', elevated: '#112336', border: '#1c3350' },
          text: { heading: '#dbeafe', body: '#b6cde4', muted: '#6f8ba8' },
          canvas: { bg: '#081726', grid: '#173250' },
          widgets: { up: '#38bdf8', down: '#f472b6', grid: '#1c3350' }
        })
      },
      radius: 'none',
      widgetRadius: 'none',
      density: 'compact',
      fonts: { sans: 'ibm-plex-sans', mono: 'ibm-plex-mono' },
      letterSpacing: 'wide',
      glass: 'off',
      canvasPatternScale: 'sm',
      canvasVignette: 'off',
      splashLoader: 'horizontal'
    })
  },
  {
    // Maximum legibility: pure black/white surfaces, hard borders, no blur, no
    // pattern. The accent carries the only colour on screen.
    id: 'contrast',
    label: 'Contrast',
    collection: 'minimal',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#0b57d0'),
          neutral: 'gray',
          surfaces: { bg: '#ffffff', elevated: '#ffffff', border: '#000000' },
          text: { heading: '#000000', body: '#000000', muted: '#3a3a3a' },
          canvas: { bg: '#ffffff', grid: '#000000' },
          panels: { bg: '#ffffff', border: '#000000', header: '#ffffff' },
          modal: { bg: '#ffffff', border: '#000000', overlay: '#3a3a3a' },
          widgets: { up: '#0f7b0f', down: '#c00000', grid: '#000000' }
        }),
        dark: theme({
          accent: hex('#ffd400'),
          neutral: 'gray',
          // Hard light-gray strokes — still high-contrast, never pure white.
          surfaces: { bg: '#000000', elevated: '#000000', border: '#a3a3a3' },
          text: { heading: '#ffffff', body: '#ffffff', muted: '#d0d0d0' },
          canvas: { bg: '#000000', grid: '#a3a3a3' },
          panels: { bg: '#000000', border: '#a3a3a3', header: '#000000' },
          modal: { bg: '#000000', border: '#a3a3a3', overlay: '#000000' },
          widgets: { up: '#00e676', down: '#ff5252', grid: '#a3a3a3' }
        })
      },
      radius: 'none',
      widgetRadius: 'none',
      density: 'comfortable',
      fonts: { sans: 'public-sans', mono: 'roboto-mono' },
      glass: 'off',
      canvasPattern: 'none',
      canvasVignette: 'off',
      splashLoader: 'bars'
    })
  }
]
