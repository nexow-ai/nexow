// A ticking clock behind every relative-time label in the app.
//
// The hand-rolled copies this replaces all read Date.now() at render time, so
// "2m" stayed "2m" until something unrelated happened to re-render the
// component — on a quiet screen (an open DM, the notification list) the labels
// silently rotted. One shared interval drives them all instead: client-only,
// ref-counted so it stops when the last label unmounts, and coarse enough
// (30s) that it costs nothing.

import { onMounted, onScopeDispose, toValue, type MaybeRefOrGetter, type Ref } from 'vue'
import { formatRelativeTime } from '~/utils/relativeTime'

const TICK_MS = 30_000

let timer: ReturnType<typeof setInterval> | null = null
let subscribers = 0

/** Shared "now", refreshed while at least one component is watching it. */
export function useNowTick(): Ref<number> {
  const now = useState<number>('nexow-now-tick', () => Date.now())
  if (!import.meta.client) return now

  // Tracked per caller: a component that is set up but never mounted (a
  // discarded suspense branch) must not decrement someone else's count.
  let counted = false

  onMounted(() => {
    counted = true
    subscribers += 1
    // A label mounting after a long idle stretch shouldn't wait out a tick.
    now.value = Date.now()
    timer ??= setInterval(() => { now.value = Date.now() }, TICK_MS)
  })

  onScopeDispose(() => {
    if (!counted) return
    counted = false
    subscribers -= 1
    if (subscribers <= 0 && timer) {
      clearInterval(timer)
      timer = null
    }
  })

  return now
}

/**
 * `relativeTime(value)` bound to the ticking clock.
 *
 * @param nowLabel  i18n string for "less than a minute ago" — pass a getter so
 *                  it follows the active locale.
 */
export function useRelativeTime(
  nowLabel: MaybeRefOrGetter<string>,
  options: {
    locale?: MaybeRefOrGetter<string | undefined>
    coarsest?: 'hour' | 'day'
  } = {}
) {
  const now = useNowTick()
  // Most callers pass no locale; they still want the app's language ("3j",
  // "20 nov."), not the browser default. Read once from the Nuxt i18n instance
  // when it is there (it isn't in some unit tests).
  let appLocale: { value: string } | undefined
  try {
    appLocale = (useNuxtApp().$i18n as { locale?: { value: string } } | undefined)?.locale
  } catch {
    appLocale = undefined
  }

  function relativeTime(value: string | number | null | undefined): string {
    return formatRelativeTime(value, now.value, {
      now: toValue(nowLabel),
      locale: (options.locale ? toValue(options.locale) : undefined) ?? appLocale?.value,
      coarsest: options.coarsest
    })
  }

  return { now, relativeTime }
}
