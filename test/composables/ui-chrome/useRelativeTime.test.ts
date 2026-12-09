// useNowTick / useRelativeTime — the one shared clock behind every "2m ago" label.
//
// The bug this replaced: each surface read Date.now() at RENDER time, so on a quiet
// screen (an open DM, the notifications list) a label froze at whatever it said when
// it last rendered. So the property under test is not the formatting (that lives in
// utils/relativeTime) but the CLOCK:
//  - a mounted label advances on its own, with nothing else changing;
//  - the interval is ref-counted: it survives one of two labels unmounting and stops
//    when the last one goes, so a screen with no labels costs nothing;
//  - a label mounting after a long idle stretch shows the right age immediately
//    instead of waiting out a tick;
//  - a caller that is set up but never MOUNTED (a discarded suspense branch) must not
//    decrement someone else's subscriber count — that is the comment in the source,
//    and losing it silently freezes every label on the page;
//  - the nowLabel getter and the locale/coarsest options are actually threaded into
//    the formatter, which is how a label follows a language switch.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import { defineComponent, effectScope, h, nextTick, ref, type Ref } from 'vue'
import { useNowTick, useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'

const TICK_MS = 30_000

type Api = ReturnType<typeof useRelativeTime>

enableAutoUnmount(afterEach)

/** A component that renders one relative-time label and nothing else — the shape of
 *  every real caller (PostCard, MessagesConversations, NoticesTab, …). The return
 *  type is left inferred: mountSuspended is generic, so annotating the wrapper is
 *  how these suites lose their types. */
async function mountLabel(
  at: Ref<string | number | null | undefined>,
  nowLabel: Ref<string> = ref('just now'),
  options: Parameters<typeof useRelativeTime>[1] = {}
) {
  let api!: Api
  const wrapper = await mountSuspended(defineComponent({
    setup() {
      api = useRelativeTime(nowLabel, options)
      return () => h('span', api.relativeTime(at.value))
    }
  }))
  await nextTick()
  return { wrapper, api }
}

beforeEach(() => {
  // Only the clock: leaving setTimeout real keeps mountSuspended's own awaits alive.
  // Faking Date is what lets the interval's `now.value = Date.now()` follow the
  // advanced clock, exactly as it would after real minutes on a quiet screen.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
})

afterEach(() => {
  vi.useRealTimers()
})

/** The fallback the formatter draws past its last rung: day + short month, plus
 *  the year when it is not this one. */
function shortDate(ms: number, locale?: string) {
  const d = new Date(ms)
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString(locale, sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' })
}

describe('the shared clock', () => {
  it('re-renders a mounted label as time passes, with nothing else changing', async () => {
    const at = ref<string | number | null | undefined>(Date.now())
    const { wrapper } = await mountLabel(at)
    expect(wrapper.text()).toBe('just now')

    // Two ticks of a wall clock nobody touched.
    vi.advanceTimersByTime(TICK_MS * 2)
    await nextTick()

    expect(wrapper.text()).toBe('1m')
  })

  it('keeps ticking while any label is left, and stops when the last one unmounts', async () => {
    const at = ref<string | number | null | undefined>(Date.now())
    const first = await mountLabel(at)
    const second = await mountLabel(at)
    const start = second.api.now.value

    // One of two labels goes away: the interval belongs to the survivor too.
    first.wrapper.unmount()
    vi.advanceTimersByTime(TICK_MS)
    await nextTick()
    expect(second.api.now.value).toBe(start + TICK_MS)

    // The last one goes: the interval must be cleared, not left running forever.
    second.wrapper.unmount()
    const frozen = second.api.now.value
    vi.advanceTimersByTime(TICK_MS * 10)
    await nextTick()
    expect(second.api.now.value).toBe(frozen)
  })

  it('shows the right age immediately when a label mounts after a long idle stretch', async () => {
    const at = ref<string | number | null | undefined>(Date.now())

    // Something was on screen, then wasn't — the clock is stopped and stale.
    const warm = await mountLabel(at)
    warm.wrapper.unmount()
    vi.advanceTimersByTime(5 * 60_000)

    const fresh = await mountLabel(at)

    // Not "just now": the mount seeds the clock rather than waiting out a tick.
    expect(fresh.api.now.value).toBe(Date.now())
    expect(fresh.wrapper.text()).toBe('5m')
    fresh.wrapper.unmount()
  })

  it('a caller set up but never mounted must not decrement a real subscriber', async () => {
    const at = ref<string | number | null | undefined>(Date.now())
    const live = await mountLabel(at)
    const start = live.api.now.value

    // A discarded suspense branch: setup ran (so onScopeDispose is registered) but
    // onMounted never fired. Without the `counted` flag this dispose would take the
    // live label's subscription with it and freeze the page.
    const discarded = effectScope(true)
    discarded.run(() => { useNowTick() })
    discarded.stop()

    vi.advanceTimersByTime(TICK_MS)
    await nextTick()

    expect(live.api.now.value).toBe(start + TICK_MS)
    live.wrapper.unmount()
  })

  it('drives every label on the page from the one clock', async () => {
    const at = ref<string | number | null | undefined>(Date.now())
    const a = await mountLabel(at)
    const b = await mountLabel(at)

    // One interval, two labels: both must move on the same tick. (Identity of the
    // ref is not the test — useState hands back a fresh toRef each call — the point
    // is that a single interval repaints everything.)
    vi.advanceTimersByTime(TICK_MS * 4)
    await nextTick()

    expect(a.api.now.value).toBe(b.api.now.value)
    expect(a.wrapper.text()).toBe('2m')
    expect(b.wrapper.text()).toBe('2m')

    a.wrapper.unmount()
    b.wrapper.unmount()
  })
})

describe('relativeTime binding', () => {
  it('formats against the ticking clock rather than a captured instant', async () => {
    const at = ref<string | number | null | undefined>(Date.now())
    const { api, wrapper } = await mountLabel(at)

    expect(api.relativeTime(at.value)).toBe('just now')
    vi.advanceTimersByTime(3 * 60_000)
    expect(api.relativeTime(at.value)).toBe('3m')
    vi.advanceTimersByTime(3 * 3600_000)
    expect(api.relativeTime(at.value)).toBe('3h')

    wrapper.unmount()
  })

  it('accepts ISO strings and answers empty for nothing to show', async () => {
    const at = ref<string | number | null | undefined>(null)
    const { api, wrapper } = await mountLabel(at)

    expect(api.relativeTime(new Date(Date.now() - 5 * 60_000).toISOString())).toBe('5m')
    expect(api.relativeTime(null)).toBe('')
    expect(api.relativeTime(undefined)).toBe('')
    expect(api.relativeTime('')).toBe('')
    expect(api.relativeTime('not a date')).toBe('')

    wrapper.unmount()
  })

  it('follows a language switch through the nowLabel getter', async () => {
    // nowLabel is a MaybeRefOrGetter precisely so `t('community.time.now')` tracks
    // the active locale; a captured string would leave English labels behind.
    const nowLabel = ref('just now')
    const at = ref<string | number | null | undefined>(Date.now())
    const { api, wrapper } = await mountLabel(at, nowLabel)

    expect(api.relativeTime(at.value)).toBe('just now')
    nowLabel.value = 'ahora'
    expect(api.relativeTime(at.value)).toBe('ahora')

    wrapper.unmount()
  })

  it('threads coarsest through: hour drops to a date after a day, day shows 1d–6d', async () => {
    const at = ref<string | number | null | undefined>(Date.now())
    const then = Date.now() - 30 * 3600_000
    const dayScale = await mountLabel(at)
    const hourScale = await mountLabel(at, ref('just now'), { coarsest: 'hour' })

    expect(dayScale.api.relativeTime(then)).toBe('1d')
    // CommentNode uses 'hour': a comment older than a day gets a date, not "1d".
    expect(hourScale.api.relativeTime(then)).toBe(shortDate(then))

    dayScale.wrapper.unmount()
    hourScale.wrapper.unmount()
  })

  it('threads the locale option into the fallback date', async () => {
    const at = ref<string | number | null | undefined>(Date.now())
    const then = Date.now() - 40 * 24 * 3600_000
    const locale = ref('de-DE')
    const { api, wrapper } = await mountLabel(at, ref('just now'), { locale: () => locale.value })

    expect(api.relativeTime(then)).toBe(shortDate(then, 'de-DE'))
    // Dropping the option would silently fall back to the runtime default.
    expect(api.relativeTime(then)).not.toBe(shortDate(then, 'en-US'))

    locale.value = 'en-US'
    expect(api.relativeTime(then)).toBe(shortDate(then, 'en-US'))

    wrapper.unmount()
  })
})
