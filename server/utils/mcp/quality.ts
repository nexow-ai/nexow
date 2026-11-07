// The phone-first quality bar for widgets an MCP client (Claude) writes itself, and a
// static check of a submitted tree against it.
//
// The bar is the one the 82 template-library widgets (starter/templates/) were built
// to — every one of them is `// nexow:mobile-ready`, pads for the safe areas, sets
// touch-action, honours reduced motion, pauses with ctx.onPause, and so on — where the
// widgets the builder generates usually do none of it and lean on the phone host's
// fallback stylesheet. The check is deliberately cheap: plain string tests, no AI, no
// headless browser, so it costs nothing per call. It flags what is MISSING; it cannot
// prove a layout looks right, which is why the result is advice, never a refusal.

import type { WidgetFile } from '~/widgets/files'

export const PHONE_FIRST_BAR = `PHONE-FIRST QUALITY BAR (what Nexow's template library is built to — meet all of it)
- Put \`// nexow:mobile-ready\` on the first line of index.js, and EARN it: the widget handles phone layout itself, so the host's fallback stylesheet is switched off.
- Layout: beautiful full-screen on a phone (360–430 px wide) AND as a dashboard card (~360×300), light and dark. Watch ctx.mount's size with a ResizeObserver and switch to a compact card layout when it is small. Pad with env(safe-area-inset-top/bottom/left/right). Set overscroll-behavior: contain on your scrollers.
- Touch: touch-action on interactive surfaces (manipulation, or none for drags/canvases), -webkit-tap-highlight-color: transparent, pointer events (pointerdown/move/up, with setPointerCapture) instead of mouse events, passive: true on touchstart/touchmove/wheel listeners you add. Tap targets ≥ 44 px; inputs, selects and textareas at 16 px font so iOS does not zoom.
- Motion: honour prefers-reduced-motion (skip or shorten animations). Animate transform/opacity, not layout properties.
- Lifecycle: register everything you start in ctx.onCleanup. Stop requestAnimationFrame loops (cancelAnimationFrame) and clear timers in ctx.onPause, restart them in ctx.onResume, skip periodic work while ctx.paused, and never poll while paused. Re-apply colours in ctx.onThemeChange.
- Data: the user's records in ctx.store (one key per record, so two devices never overwrite each other), UI preferences in ctx.state. Loading, empty and error states are all designed, never a blank box or an endless spinner.
- First launch is alive: clearly labelled example data, removable in one tap, rather than an empty screen asking the user to type.
- One visual identity per widget (its own accent and palette derived from ctx.theme), not a generic look.`

const has = (src: string, ...needles: (string | RegExp)[]) =>
  needles.some(n => (typeof n === 'string' ? src.includes(n) : n.test(src)))

/**
 * What a submitted tree is missing from the bar. Empty means nothing obvious is missing.
 * Each entry is one actionable sentence the model can fix in its next update.
 */
export function widgetQualityIssues(files: readonly WidgetFile[]): string[] {
  const all = files.map(f => f.code).join('\n')
  const entry = files.find(f => f.path === 'index.js')?.code ?? ''
  const issues: string[] = []

  if (!/^\s*\/\/\s*nexow:mobile-ready\b/m.test(entry.split('\n').slice(0, 5).join('\n'))) {
    issues.push('No `// nexow:mobile-ready` line at the top of index.js: once the phone layout is handled (safe areas, tap sizes, scrolling), add it so the host fallback stylesheet stops overriding the widget.')
  }
  if (!has(all, 'safe-area-inset')) issues.push('No safe-area padding: pad the root with env(safe-area-inset-*) so content clears the notch and the home bar.')
  if (!has(all, 'touch-action')) issues.push('No touch-action: set it on interactive surfaces (manipulation, or none for drags and canvases) to remove the tap delay and stop accidental page pans.')
  if (!has(all, 'prefers-reduced-motion')) issues.push('prefers-reduced-motion is never checked: skip or shorten animations when the user asked for less motion.')
  if (!has(all, 'overscroll-behavior')) issues.push('No overscroll-behavior: set it to contain on scrollers so the page does not rubber-band behind the widget.')
  if (!has(all, 'tap-highlight')) issues.push('No -webkit-tap-highlight-color: transparent — taps flash a grey box on iOS.')
  if (!has(all, 'ctx.onCleanup')) issues.push('ctx.onCleanup is never used: register every listener, observer, timer and loop there.')

  const animates = has(all, 'requestAnimationFrame')
  const times = has(all, /\bset(Interval|Timeout)\s*\(/)
  // A one-shot frame (measure after layout) needs no cancel; a loop does. Without a
  // cancel AND without any pause handling, it is a loop nobody stops.
  if (animates && !has(all, 'cancelAnimationFrame') && !has(all, 'ctx.onPause', 'ctx.paused')) issues.push('requestAnimationFrame is never cancelled: stop the loop in ctx.onPause and ctx.onCleanup so it does not drain the battery.')
  if (has(all, 'setInterval') && !has(all, 'clearInterval')) issues.push('setInterval is never cleared: clear it in ctx.onPause and ctx.onCleanup.')
  if ((animates || times) && !has(all, 'ctx.onPause', 'ctx.paused')) issues.push('Loops or timers run but ctx.onPause / ctx.paused is never used: pause them while the screen is off-view and resume in ctx.onResume.')

  if (has(all, /['"`]mouse(down|move|up)['"`]/) && !has(all, /['"`]pointer(down|move|up)['"`]/)) {
    issues.push('Mouse events only: use pointer events (pointerdown/move/up) so touch works the same as a mouse.')
  }
  if (has(all, /addEventListener\(\s*['"`](touchstart|touchmove|wheel)['"`]/) && !has(all, 'passive')) {
    issues.push('touchstart/touchmove/wheel listeners without { passive: true }: they block scrolling while they run.')
  }
  if (has(all, /<(input|textarea|select)\b/, /createElement\(\s*['"`](input|textarea|select)['"`]/) && !has(all, /font(-size)?:[^;'"`}]*\b(1[6-9]|[2-9]\d)px/, /fontSize\s*=\s*['"`](1[6-9]|[2-9]\d)px/, /font(-size)?:[^;'"`}]*\b1(\.\d+)?rem/)) {
    issues.push('Form fields without a 16 px font: iOS zooms the page when one is focused.')
  }
  if (has(all, /<button\b/, /createElement\(\s*['"`]button['"`]/) && !has(all, /(min-)?(height|width|block-size|inline-size):\s*(4[4-9]|[5-9]\d)px/)) {
    issues.push('No 44 px tap targets found: buttons and tappable rows should be at least 44 px tall.')
  }
  if (!has(all, 'ResizeObserver', '@container', 'container-type', /@media[^{]*width/, 'matchMedia(\'(max-width', 'clientWidth', 'getBoundingClientRect')) {
    issues.push('The layout never reacts to the mount size: watch ctx.mount with a ResizeObserver and switch to a compact card layout when it is small.')
  }
  return issues
}
