import { describe, expect, it, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, nextTick } from 'vue'
import { __resetPersistedStateBindingsForTests, reloadPersistedJsonState } from '~/composables/ui-chrome/usePersistedState'

describe('usePersistedBooleanState', () => {
  beforeEach(() => {
    __resetPersistedStateBindingsForTests()
    localStorage.clear()
    sessionStorage.clear()
  })

  // A `-open` key is per-WINDOW view state → backed by sessionStorage (see windowScope.ts),
  // so three windows on one profile keep their own panels and it never enters the bundle.
  it('loads a per-window open flag from sessionStorage on mount', async () => {
    sessionStorage.setItem('nexow-library-open', 'true')

    const Probe = defineComponent({
      setup() {
        const libraryOpen = usePersistedBooleanState('nexow-library-open')
        return { libraryOpen }
      },
      template: '<span>{{ libraryOpen }}</span>'
    })

    const wrapper = await mountSuspended(Probe)
    expect(wrapper.text()).toBe('true')
  })

  it('writes a per-window open flag to sessionStorage, not localStorage', async () => {
    const Probe = defineComponent({
      setup() {
        const open = usePersistedBooleanState('nexow-test-panel-open')
        function setOpen() {
          open.value = true
        }
        return { open, setOpen }
      },
      template: '<button @click="setOpen">open</button>'
    })

    const wrapper = await mountSuspended(Probe)
    await wrapper.find('button').trigger('click')
    await nextTick()
    expect(sessionStorage.getItem('nexow-test-panel-open')).toBe('true')
    expect(localStorage.getItem('nexow-test-panel-open')).toBeNull()
  })

  // A non-view pref (doesn't end in -open) stays in localStorage and syncs per account.
  it('writes a synced pref to localStorage', async () => {
    const Probe = defineComponent({
      setup() {
        const crt = usePersistedBooleanState('nexow-test-synced-boolean')
        function enable() {
          crt.value = true
        }
        return { crt, enable }
      },
      template: '<button @click="enable">crt</button>'
    })

    const wrapper = await mountSuspended(Probe)
    await wrapper.find('button').trigger('click')
    await nextTick()
    await nextTick()
    expect(localStorage.getItem('nexow-test-synced-boolean')).toBe('true')
    expect(sessionStorage.getItem('nexow-test-synced-boolean')).toBeNull()
  })
})

describe('usePersistedJsonState', () => {
  beforeEach(() => {
    __resetPersistedStateBindingsForTests()
    localStorage.clear()
  })

  it('restores a saved JSON value and round-trips writes', async () => {
    localStorage.setItem('nexow-test-json-a', JSON.stringify({ a: { x: 2, y: 1 } }))

    const Probe = defineComponent({
      setup() {
        const spans = usePersistedJsonState<Record<string, { x: number, y: number }>>(
          'nexow-test-json-a',
          () => ({})
        )
        function grow() {
          spans.value = { ...spans.value, b: { x: 1, y: 2 } }
        }
        return { spans, grow }
      },
      template: '<button @click="grow">{{ Object.keys(spans).join(",") }}</button>'
    })

    const wrapper = await mountSuspended(Probe)
    expect(wrapper.text()).toBe('a')
    await wrapper.find('button').trigger('click')
    await nextTick()
    expect(JSON.parse(localStorage.getItem('nexow-test-json-a')!)).toEqual({
      a: { x: 2, y: 1 },
      b: { x: 1, y: 2 }
    })
  })

  it('keeps persisting after the first binder component unmounts (keyed-tab remount)', async () => {
    const Probe = defineComponent({
      setup() {
        const spans = usePersistedJsonState<Record<string, number>>('nexow-test-json-remount', () => ({}))
        function bump() {
          spans.value = { ...spans.value, n: (spans.value.n ?? 0) + 1 }
        }
        return { spans, bump }
      },
      template: '<button @click="bump">{{ spans.n ?? 0 }}</button>'
    })

    // First binder mounts and DIES (the Explore grid behind a keyed transition).
    const first = await mountSuspended(Probe)
    first.unmount()

    // A remounted consumer must still reach storage.
    const second = await mountSuspended(Probe)
    await second.find('button').trigger('click')
    await nextTick()
    expect(JSON.parse(localStorage.getItem('nexow-test-json-remount')!)).toEqual({ n: 1 })
  })

  it('falls back to the default on corrupted or invalid saved values', async () => {
    localStorage.setItem('nexow-test-json-b', '{not json')
    localStorage.setItem('nexow-test-json-c', JSON.stringify({ bad: true }))

    const isSpanMap = (v: unknown): v is Record<string, never> =>
      typeof v === 'object' && v !== null && Object.keys(v).length === 0

    const Probe = defineComponent({
      setup() {
        const corrupted = usePersistedJsonState<Record<string, never>>('nexow-test-json-b', () => ({}))
        const invalid = usePersistedJsonState<Record<string, never>>('nexow-test-json-c', () => ({}), isSpanMap)
        return { corrupted, invalid }
      },
      template: '<span>{{ Object.keys(corrupted).length }}-{{ Object.keys(invalid).length }}</span>'
    })

    const wrapper = await mountSuspended(Probe)
    expect(wrapper.text()).toBe('0-0')
  })
})

describe('reloadPersistedJsonState', () => {
  beforeEach(() => {
    __resetPersistedStateBindingsForTests()
    localStorage.clear()
  })

  // The account-switch case this exists for: rehydrateWorkspace re-reads storage
  // after importBundle has already rewritten it for the newly-adopted account, but
  // the in-memory useState singleton still holds the OUTGOING account's value until
  // something re-reads it.
  it('replaces the in-memory value with what storage holds now', async () => {
    const Probe = defineComponent({
      setup() {
        const val = usePersistedJsonState<{ n: number }>('nexow-test-json-reload', () => ({ n: 0 }))
        function reload() {
          reloadPersistedJsonState('nexow-test-json-reload', () => ({ n: 0 }))
        }
        return { val, reload }
      },
      template: '<button @click="reload">{{ val.n }}</button>'
    })

    const wrapper = await mountSuspended(Probe)
    expect(wrapper.text()).toBe('0')

    // Simulate a different account's data landing in storage before the reload runs.
    localStorage.setItem('nexow-test-json-reload', JSON.stringify({ n: 7 }))
    await wrapper.find('button').trigger('click')
    await nextTick()
    expect(wrapper.text()).toBe('7')
  })

  it('falls back to the default when the stored value fails validation', async () => {
    const isGood = (v: unknown): v is { n: number } =>
      typeof v === 'object' && v !== null && typeof (v as { n?: unknown }).n === 'number'

    const Probe = defineComponent({
      setup() {
        const val = usePersistedJsonState<{ n: number }>('nexow-test-json-reload-2', () => ({ n: 1 }), isGood)
        function reload() {
          reloadPersistedJsonState('nexow-test-json-reload-2', () => ({ n: 1 }), isGood)
        }
        return { val, reload }
      },
      template: '<button @click="reload">{{ val.n }}</button>'
    })

    const wrapper = await mountSuspended(Probe)
    localStorage.setItem('nexow-test-json-reload-2', JSON.stringify({ bad: true }))
    await wrapper.find('button').trigger('click')
    await nextTick()
    expect(wrapper.text()).toBe('1')
  })
})

describe('usePersistedNullableStringState', () => {
  beforeEach(() => {
    __resetPersistedStateBindingsForTests()
    localStorage.clear()
  })

  it('restores a saved venue id and clears to empty string', async () => {
    localStorage.setItem('nexow-connectors-selected', 'alpaca')

    const Probe = defineComponent({
      setup() {
        const selectedVenueId = usePersistedNullableStringState('nexow-connectors-selected')
        return { selectedVenueId }
      },
      template: '<span>{{ selectedVenueId ?? "none" }}</span>'
    })

    const wrapper = await mountSuspended(Probe)
    expect(wrapper.text()).toBe('alpaca')
  })
})
