// Soft: low-contrast materials — paper, petals, clay, tea — with big radii and
// room to breathe. Free tier, every one.
import { pal, hex, theme, type AppearancePreset } from '~/themes/presets/build'

export const SOFT_PRESETS: AppearancePreset[] = [
  {
    // Warm print stock: ink on cream, no grid, no glass, nothing shiny.
    id: 'paper',
    label: 'Paper',
    collection: 'soft',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#8a5a2b'),
          neutral: 'stone',
          surfaces: { bg: '#faf6ee', elevated: '#f3ece0', border: '#e2d8c6' },
          text: { heading: '#241f1a', body: '#3d362d', muted: '#8a8072' },
          canvas: { bg: '#f6f1e7', grid: '#ded4c2' },
          panels: { bg: '#f8f3ea', border: '#e2d8c6', header: '#f1e9db' }
        }),
        dark: theme({
          accent: hex('#d9a066'),
          neutral: 'stone',
          surfaces: { bg: '#191714', elevated: '#221f1a', border: '#332e27' },
          text: { heading: '#f4efe6', body: '#ddd5c8', muted: '#948b7c' },
          canvas: { bg: '#151310', grid: '#2a251f' },
          panels: { bg: '#1c1a16', border: '#332e27', header: '#221f1a' }
        })
      },
      radius: 'sm',
      widgetRadius: 'sm',
      density: 'comfortable',
      fonts: { sans: 'ibm-plex-sans', mono: 'ibm-plex-mono' },
      glass: 'off',
      canvasPattern: 'none',
      canvasVignette: 'off',
      splashLoader: 'horizontal'
    })
  },
  {
    id: 'rosewater',
    label: 'Rosé',
    collection: 'soft',
    patch: () => ({
      themes: {
        light: theme({ accent: pal('rose'), neutral: 'stone' }),
        dark: theme({ accent: pal('rose'), neutral: 'zinc' })
      },
      radius: 'xl',
      widgetRadius: 'lg',
      density: 'spacious'
    })
  },
  {
    // Blossom: the airiest template — spacious rhythm, big radii, wide tracking.
    id: 'sakura',
    label: 'Sakura',
    collection: 'soft',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#e05a8a'),
          neutral: 'stone',
          neutralCustom: '#b98a97',
          surfaces: { bg: '#fff6f8', elevated: '#ffeef2', border: '#f6dae2' },
          text: { heading: '#3d1f2b', body: '#5c3644', muted: '#9c7280' },
          canvas: { bg: '#fff1f5', grid: '#f3d2dc' }
        }),
        dark: theme({
          accent: hex('#f7a8c4'),
          neutral: 'stone',
          neutralCustom: '#6b4a55',
          surfaces: { bg: '#1a1016', elevated: '#251720', border: '#3a2430' },
          text: { heading: '#ffeef4', body: '#e8ccd7', muted: '#a8808f' },
          canvas: { bg: '#150c11', grid: '#33202b' }
        })
      },
      radius: 'xl',
      widgetRadius: 'xl',
      density: 'spacious',
      fonts: { sans: 'figtree', mono: 'default' },
      letterSpacing: 'wide',
      glass: 'medium',
      canvasPatternScale: 'xl',
      canvasVignette: 'soft'
    })
  },
  {
    // Cold north: blue-grey slate, low contrast, everything a half-step softer.
    id: 'arctic',
    label: 'Arctic',
    collection: 'soft',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#5e81ac'),
          neutral: 'slate',
          neutralCustom: '#8b98ad',
          surfaces: { bg: '#eceff4', elevated: '#e5e9f0', border: '#d3dae6' },
          text: { heading: '#2e3440', body: '#3b4252', muted: '#6b7789' },
          canvas: { bg: '#e8ecf3', grid: '#c7d0de' }
        }),
        dark: theme({
          accent: hex('#88c0d0'),
          neutral: 'slate',
          neutralCustom: '#4c566a',
          surfaces: { bg: '#2e3440', elevated: '#3b4252', border: '#4c566a' },
          text: { heading: '#eceff4', body: '#d8dee9', muted: '#8f9cb3' },
          canvas: { bg: '#272c36', grid: '#3f4859' },
          widgets: { up: '#a3be8c', down: '#bf616a', accent: '#88c0d0' }
        })
      },
      radius: 'md',
      widgetRadius: 'md',
      density: 'comfortable',
      fonts: { sans: 'inter', mono: 'default' },
      glass: 'light',
      canvasPatternScale: 'md',
      canvasVignette: 'soft'
    })
  },
  {
    // Terracotta and sand: the warmest, roundest thing in the list.
    id: 'sandstone',
    label: 'Sandstone',
    collection: 'soft',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#c2410c'),
          neutral: 'stone',
          neutralCustom: '#b09a86',
          surfaces: { bg: '#fdf7f1', elevated: '#f7ece1', border: '#ecd9c6' },
          text: { heading: '#3b241a', body: '#5b3d2c', muted: '#96786a' },
          canvas: { bg: '#fbf3ea', grid: '#e8d3bd' }
        }),
        dark: theme({
          accent: hex('#f2864a'),
          neutral: 'stone',
          neutralCustom: '#6b584a',
          surfaces: { bg: '#1e1611', elevated: '#2a201a', border: '#3d2e24' },
          text: { heading: '#fbeee3', body: '#e3d0c1', muted: '#a58b78' },
          canvas: { bg: '#181210', grid: '#33261e' }
        })
      },
      radius: 'xl',
      widgetRadius: 'xl',
      density: 'comfortable',
      fonts: { sans: 'outfit', mono: 'default' },
      glass: 'medium',
      canvasPatternScale: 'lg'
    })
  },
  {
    // Whisked green tea on rice paper: muted leaf, very round, very calm.
    id: 'matcha',
    label: 'Matcha',
    collection: 'soft',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#5b7a2e'),
          neutral: 'stone',
          neutralCustom: '#98a283',
          surfaces: { bg: '#f4f6ea', elevated: '#ebefdc', border: '#d8dfc2' },
          text: { heading: '#1f2a12', body: '#3a4826', muted: '#6a7754' },
          canvas: { bg: '#f0f3e3', grid: '#cfd8b3' },
          widgets: { up: '#4d7c0f', down: '#b45309' }
        }),
        dark: theme({
          accent: hex('#a3c47a'),
          neutral: 'stone',
          neutralCustom: '#3f4a33',
          surfaces: { bg: '#141a10', elevated: '#1c2417', border: '#2c3824' },
          text: { heading: '#eef5e3', body: '#ccd9bb', muted: '#8a9a77' },
          canvas: { bg: '#10150c', grid: '#283322' },
          widgets: { up: '#a3c47a', down: '#e0a458', accent: '#c5dd9c' }
        })
      },
      radius: 'xl',
      widgetRadius: 'xl',
      density: 'spacious',
      fonts: { sans: 'dm-sans', mono: 'default' },
      glass: 'light',
      canvasPatternScale: 'xl',
      canvasVignette: 'off'
    })
  },
  {
    // Coffee-house browns with a caramel accent — warm, but darker than Sandstone.
    id: 'mocha',
    label: 'Mocha',
    collection: 'soft',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#8b5e34'),
          neutral: 'stone',
          neutralCustom: '#a89282',
          surfaces: { bg: '#f8f1ea', elevated: '#f0e5d8', border: '#e2d0bd' },
          text: { heading: '#2a1b10', body: '#4a3423', muted: '#84684f' },
          canvas: { bg: '#f4ebe1', grid: '#dcc7b0' },
          widgets: { up: '#3f7d4e', down: '#b4452c' }
        }),
        dark: theme({
          accent: hex('#d4a373'),
          neutral: 'stone',
          neutralCustom: '#4f3f35',
          surfaces: { bg: '#1b1411', elevated: '#251c17', border: '#3a2c24' },
          text: { heading: '#f7ece2', body: '#dcc8b8', muted: '#9c8473' },
          canvas: { bg: '#161009', grid: '#33271f' },
          widgets: { up: '#8fbf7f', down: '#e07a5f', accent: '#e6b98a' }
        })
      },
      radius: 'lg',
      widgetRadius: 'lg',
      density: 'comfortable',
      fonts: { sans: 'figtree', mono: 'ibm-plex-mono' },
      glass: 'medium',
      canvasPatternScale: 'md',
      canvasVignette: 'soft'
    })
  },
  {
    // Pastel lavender, frosted: the gentlest violet on the shelf.
    id: 'lilac',
    label: 'Lilac',
    collection: 'soft',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#8b5cf6'),
          neutral: 'zinc',
          neutralCustom: '#a89bc4',
          surfaces: { bg: '#faf7ff', elevated: '#f3edff', border: '#e4daf8' },
          text: { heading: '#22183a', body: '#3e3260', muted: '#76689a' },
          canvas: { bg: '#f6f1ff', grid: '#dccff5' },
          widgets: { up: '#0d9488', down: '#db2777' }
        }),
        dark: theme({
          accent: hex('#c4b5fd'),
          neutral: 'zinc',
          neutralCustom: '#433a5c',
          surfaces: { bg: '#17121f', elevated: '#201a2b', border: '#312842' },
          text: { heading: '#f4efff', body: '#d8cff0', muted: '#9488b3' },
          canvas: { bg: '#120e19', grid: '#2d2540' },
          widgets: { up: '#5eead4', down: '#f9a8d4', accent: '#c4b5fd' }
        })
      },
      radius: 'xl',
      widgetRadius: 'xl',
      density: 'spacious',
      fonts: { sans: 'outfit', mono: 'default' },
      letterSpacing: 'wide',
      glass: 'heavy',
      canvasPatternScale: 'lg',
      canvasVignette: 'soft'
    })
  }
]
