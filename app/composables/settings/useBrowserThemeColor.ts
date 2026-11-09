// The browser/OS chrome color: `<meta name="theme-color">`.
//
// This is what paints the title bar of an INSTALLED PWA (the Android status bar,
// the desktop Chromium window strip) and the address-bar tint in mobile browsers.
// It used to be pinned to the brand green, which framed the whole app in a color
// that appears nowhere in the UI itself. Instead we track the app's own page
// surface (`--ui-bg`) so the OS chrome disappears into the app: near-black in
// dark mode, white — or the chosen neutral's lightest shade — in light mode, and
// whatever a custom theme (or a public profile's theme) sets it to.
//
// EXACTLY ONE tag, deliberately. The obvious-looking alternative — a static
// `media="(prefers-color-scheme: …)"` pair in nuxt.config so a cold start is
// already right — is a trap twice over. Two tags of the same `name` only survive
// unhead's dedupe if they carry distinct `key`s, and a keyed tag in `app.head`
// renders server-side WITHOUT the `data-hid` marker that unhead hydrates by
// (see the elMap build in unhead/dist/client.mjs), so the client cannot match
// the rendered elements and appends a second pair instead: four tags, of which
// the browser honours the FIRST match — the stale static one. And the pair is
// pointless anyway: the app's light/dark switch is its own setting and need not
// agree with `prefers-color-scheme`, so both tags would have to carry the same
// live value regardless. One unkeyed tag hydrates cleanly into the one declared
// in nuxt.config and is patched in place from here.

import { ref, useHead } from '#imports'

/** The cold-start value in nuxt.config, and the floor if the live surface can't
 *  be resolved: Nuxt UI's default `--ui-bg` per mode (light `#fff`, dark
 *  `zinc-900`). */
export const FALLBACK_THEME_COLOR = { light: '#ffffff', dark: '#18181b' } as const

const themeColor = ref<string>(FALLBACK_THEME_COLOR.dark)
/** Set on an installed widget: its title bar is its own colour, not the theme's surface. */
let pinnedColor: string | null = null

/** Hold the OS chrome on this colour, whatever the theme does next. */
export function pinBrowserThemeColor(color: string) {
  pinnedColor = color
  themeColor.value = color
}

/** Read `--ui-bg` as an actual color. Reading the custom property directly hands
 *  back whatever the theme author (or Tailwind) wrote — `oklch(…)`,
 *  `color-mix(…)`, `var(…)` chains. Painting it onto a throwaway element and
 *  reading the COMPUTED background collapses all of that to a single resolved
 *  color. */
function readSurfaceColor(): string | null {
  const host = document.body ?? document.documentElement
  if (!host) return null
  const probe = document.createElement('div')
  probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden;pointer-events:none;background-color:var(--ui-bg)'
  let color: string
  try {
    host.appendChild(probe)
    color = getComputedStyle(probe).backgroundColor
  }
  finally {
    probe.remove()
  }
  // Unset var / no style engine (happy-dom) → transparent or empty: keep the
  // per-mode fallback rather than painting the chrome see-through black.
  if (!color || color === 'transparent' || /^rgba\(.*,\s*0\s*\)$/.test(color)) return null
  return color
}

/** Flatten any resolved color to an sRGB hex string. Chrome keeps a computed
 *  color in its authored space, so a themed surface comes back as literal
 *  `oklch(…)` — which the OS chrome is not guaranteed to parse (and which the
 *  manifest's own color fields reject outright). Painting one pixel and reading
 *  it back converts through the engine's own color pipeline, no math here. The
 *  fallback is pre-loaded as the fill so an unparseable color degrades to it
 *  rather than to canvas's default black. */
function toSrgbHex(color: string, fallback: string): string {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return color
  ctx.fillStyle = fallback
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 1, 1)
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
  return `#${[r, g, b].map(c => (c ?? 0).toString(16).padStart(2, '0')).join('')}`
}

/** Point the OS chrome at the surface the active theme actually paints. Called
 *  from the appearance apply layer, so it re-runs on every theme edit, mode flip
 *  and profile-theme override. */
export function syncBrowserThemeColor(activeKey: 'light' | 'dark') {
  if (!import.meta.client || pinnedColor) return
  const fallback = FALLBACK_THEME_COLOR[activeKey]
  try {
    const surface = readSurfaceColor()
    themeColor.value = surface ? toSrgbHex(surface, fallback) : fallback
  }
  catch (err) {
    // Swallowed on purpose: this runs inside the appearance apply layer, and a
    // cosmetic tint on the OS chrome must never be able to take the theme down.
    console.warn('[nexow] could not resolve the surface color for theme-color', err)
    themeColor.value = fallback
  }
}

/** Take over the `theme-color` tag declared in nuxt.config. Client-only: on the
 *  server there is no DOM to read a surface from, and the static tag is already
 *  the right answer until the app's own theme is known. */
export function useBrowserThemeColor() {
  if (!import.meta.client) return
  syncBrowserThemeColor(document.documentElement.classList.contains('dark') ? 'dark' : 'light')
  // No `key`: the default dedupe key (`meta:theme-color`) is what lets unhead
  // match the server-rendered element and patch it in place instead of adding a
  // second one. See the note at the top of this file.
  useHead({ meta: [{ name: 'theme-color', content: themeColor }] })
}
