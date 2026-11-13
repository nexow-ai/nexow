// Moody: deep, saturated darks with a single bright accent cutting through —
// the after-hours shelf. Free tier, every one.
import { hex, theme, type AppearancePreset } from '~/themes/presets/build'

export const MOODY_PRESETS: AppearancePreset[] = [
  {
    // Deep indigo night: soft edges, heavy glass, a vignette pulling the widgets
    // forward off the canvas.
    id: 'midnight',
    label: 'Midnight',
    collection: 'moody',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#4f46e5'),
          neutral: 'slate',
          neutralCustom: '#8592b5',
          surfaces: { bg: '#f5f7fc', elevated: '#ffffff', border: '#dde3f0' },
          text: { heading: '#141b33', body: '#33405e', muted: '#7381a3' },
          canvas: { bg: '#eef2fa', grid: '#c3cde3' }
        }),
        dark: theme({
          accent: hex('#818cf8'),
          neutral: 'slate',
          neutralCustom: '#3b466b',
          surfaces: { bg: '#0b1020', elevated: '#141a30', border: '#232b45' },
          text: { heading: '#e6ecff', body: '#c3cbe4', muted: '#7c88a8' },
          canvas: { bg: '#080c1a', grid: '#1f2745' },
          widgets: { up: '#4ade80', down: '#fb7185', accent: '#818cf8' }
        })
      },
      radius: 'lg',
      widgetRadius: 'lg',
      density: 'comfortable',
      fonts: { sans: 'inter', mono: 'geist-mono' },
      glass: 'heavy',
      canvasPatternScale: 'lg',
      canvasVignette: 'medium'
    })
  },
  {
    // Violet after dark, with the classic green/pink data pair on widgets.
    id: 'nocturne',
    label: 'Nocturne',
    collection: 'moody',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#7c3aed'),
          neutral: 'zinc',
          neutralCustom: '#8d81ab',
          surfaces: { bg: '#f7f5ff', elevated: '#efeaff', border: '#ded4f7' },
          text: { heading: '#241a3d', body: '#3f3163', muted: '#7d70a3' },
          canvas: { bg: '#f3efff', grid: '#d8cdf2' }
        }),
        dark: theme({
          accent: hex('#bd93f9'),
          neutral: 'zinc',
          neutralCustom: '#44475a',
          surfaces: { bg: '#282a36', elevated: '#343746', border: '#44475a' },
          text: { heading: '#f8f8f2', body: '#e2e2dc', muted: '#9aa0b8' },
          canvas: { bg: '#21222c', grid: '#3a3d4e' },
          widgets: { up: '#50fa7b', down: '#ff5555', accent: '#ff79c6' }
        })
      },
      radius: 'md',
      widgetRadius: 'lg',
      density: 'comfortable',
      fonts: { sans: 'dm-sans', mono: 'jetbrains-mono' },
      glass: 'medium',
      canvasVignette: 'soft'
    })
  },
  {
    id: 'solarized',
    label: 'Solarized',
    collection: 'moody',
    patch: () => ({
      themes: {
        light: theme({ accent: hex('#268bd2'), neutral: 'stone', surfaces: { bg: '#fdf6e3' } }),
        dark: theme({ accent: hex('#268bd2'), neutral: 'slate', surfaces: { bg: '#002b36' } })
      },
      radius: 'lg',
      widgetRadius: 'md',
      density: 'comfortable'
    })
  },
  {
    // Deep water: teal light falling through a near-black sea.
    id: 'abyss',
    label: 'Abyss',
    collection: 'moody',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#0f766e'),
          neutral: 'slate',
          neutralCustom: '#7c9a9c',
          surfaces: { bg: '#eefaf9', elevated: '#e1f4f2', border: '#c5e4e1' },
          text: { heading: '#0b2b2e', body: '#1f4548', muted: '#557679' },
          canvas: { bg: '#e7f6f4', grid: '#b5d9d5' },
          widgets: { up: '#0f766e', down: '#be123c' }
        }),
        dark: theme({
          accent: hex('#2dd4bf'),
          neutral: 'slate',
          neutralCustom: '#24434d',
          surfaces: { bg: '#04141a', elevated: '#0a1f27', border: '#143440' },
          text: { heading: '#e0fbf7', body: '#b4d9d6', muted: '#6a9a9b' },
          canvas: { bg: '#020e13', grid: '#12323c' },
          widgets: { up: '#2dd4bf', down: '#fb7185', accent: '#5eead4' }
        })
      },
      radius: 'lg',
      widgetRadius: 'xl',
      density: 'comfortable',
      fonts: { sans: 'manrope', mono: 'jetbrains-mono' },
      glass: 'medium',
      canvasPatternScale: 'lg',
      canvasVignette: 'medium'
    })
  },
  {
    // Navy and signal yellow: the high-visibility terminal palette.
    id: 'cobalt',
    label: 'Cobalt',
    collection: 'moody',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#1e40af'),
          neutral: 'slate',
          neutralCustom: '#7f8fb8',
          surfaces: { bg: '#f3f6ff', elevated: '#e8eeff', border: '#cfd9f5' },
          text: { heading: '#0b1a45', body: '#22346b', muted: '#5a6b9c' },
          canvas: { bg: '#edf2ff', grid: '#bccbf0' },
          widgets: { up: '#047857', down: '#b91c1c' }
        }),
        dark: theme({
          accent: hex('#facc15'),
          neutral: 'slate',
          neutralCustom: '#2b3a66',
          surfaces: { bg: '#0a1633', elevated: '#112048', border: '#1d2f5e' },
          text: { heading: '#f1f5ff', body: '#c9d4f2', muted: '#8291bd' },
          canvas: { bg: '#071028', grid: '#1c2c58' },
          widgets: { up: '#34d399', down: '#f87171', accent: '#facc15' }
        })
      },
      radius: 'md',
      widgetRadius: 'md',
      density: 'comfortable',
      fonts: { sans: 'inter', mono: 'roboto-mono' },
      letterSpacing: 'tight',
      glass: 'medium',
      canvasVignette: 'medium'
    })
  },
  {
    // Wine-dark and velvet, with a rose accent like a lit cigarette.
    id: 'crimson',
    label: 'Crimson',
    collection: 'moody',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#be123c'),
          neutral: 'stone',
          neutralCustom: '#b08a93',
          surfaces: { bg: '#fff5f6', elevated: '#ffeaee', border: '#f5d0d8' },
          text: { heading: '#3b0a16', body: '#5e1a2b', muted: '#955566' },
          canvas: { bg: '#fff0f2', grid: '#efc5ce' },
          widgets: { up: '#15803d', down: '#be123c' }
        }),
        dark: theme({
          accent: hex('#f43f5e'),
          neutral: 'stone',
          neutralCustom: '#4a2a33',
          surfaces: { bg: '#170a0e', elevated: '#221016', border: '#3a1a24' },
          text: { heading: '#ffe9ee', body: '#e9c4cd', muted: '#a8798a' },
          canvas: { bg: '#12070b', grid: '#3a1823' },
          widgets: { up: '#34d399', down: '#f43f5e', accent: '#fb7185' }
        })
      },
      radius: 'md',
      widgetRadius: 'lg',
      density: 'comfortable',
      fonts: { sans: 'sora', mono: 'fira-code' },
      glass: 'medium',
      canvasVignette: 'medium'
    })
  },
  {
    // Moss and bark: a green-grey chrome with earthy up/down colours.
    id: 'forest',
    label: 'Forest',
    collection: 'moody',
    patch: () => ({
      themes: {
        light: theme({
          accent: hex('#0f8a55'),
          neutral: 'stone',
          neutralCustom: '#7d8b78',
          surfaces: { bg: '#f3f7f1', elevated: '#e9f0e6', border: '#d3e0cd' },
          text: { heading: '#1b2b20', body: '#33463a', muted: '#6f8375' },
          canvas: { bg: '#eff5ec', grid: '#cbdcc4' },
          widgets: { up: '#15803d', down: '#b45309' }
        }),
        dark: theme({
          accent: hex('#4ade80'),
          neutral: 'stone',
          neutralCustom: '#3e4f45',
          surfaces: { bg: '#0f1a14', elevated: '#17251c', border: '#22362a' },
          text: { heading: '#e8f5ec', body: '#c6d9cc', muted: '#7e9487' },
          canvas: { bg: '#0b140f', grid: '#1d2f24' },
          widgets: { up: '#4ade80', down: '#e8894a', accent: '#4ade80' }
        })
      },
      radius: 'lg',
      widgetRadius: 'lg',
      density: 'comfortable',
      fonts: { sans: 'manrope', mono: 'source-code-pro' },
      glass: 'light',
      canvasPatternScale: 'lg',
      canvasVignette: 'soft'
    })
  }
]
