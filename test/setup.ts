// Global test setup, loaded before every test file (see vitest.config.ts).

// happy-dom / node have no IndexedDB; the persistence layer (app/utils/widgetDb,
// connectionDb) talks to it via `idb`. Polyfill a real in-memory implementation
// so those modules work without mocking when a test exercises them directly.
import 'fake-indexeddb/auto'

// Credit gates price holds from OpenRouter's live /models list; tests use the
// built-in snapshot and never reach the network for it (server/utils/platformAi.ts).
process.env.NEXOW_OPENROUTER_LIVE_RATES = '0'

import { afterEach, beforeEach, vi } from 'vitest'

// Nuxt 4.7 auto-imports `$fetch` from #build/fetch, which copies globalThis.$fetch once
// at load — so a suite's vi.stubGlobal('$fetch', …) never reached the code under test.
// Read the global on every call instead.
vi.mock('#build/fetch', async (importOriginal) => {
  const real = await importOriginal<{ $fetch: unknown }>()
  return { get $fetch() { return (globalThis as { $fetch?: unknown }).$fetch ?? real.$fetch } }
})
import { IDBFactory } from 'fake-indexeddb'
import { config } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { clearNotifyThrottle } from '../app/utils/notify'

// @nuxt/ui's UTooltip injects reka-ui's TooltipProviderContext, which is only
// provided by <UApp>. Component tests mount widgets/headers directly (no UApp),
// so a real UTooltip throws "must be used within TooltipProvider". Stub it to a
// transparent wrapper that just renders its trigger slot — tooltip internals are
// not under test, and this keeps every component suite mountable.
const tooltipStub = defineComponent({
  name: 'UTooltip',
  inheritAttrs: false,
  props: {
    text: { type: String, default: '' },
    kbds: { type: Array, default: undefined }
  },
  setup(props, { slots, attrs }) {
    // Surface `text` as a title so suites can assert the hint without a real
    // TooltipProvider (e.g. the mutual-DM gate on PublicProfileHero).
    return () => h('div', { ...attrs, title: props.text || undefined }, slots.default?.())
  }
})

const slotPassthrough = defineComponent({
  name: 'SlotPassthrough',
  inheritAttrs: false,
  setup(_props, { slots, attrs }) {
    return () => h('span', attrs, slots.default?.())
  }
})

config.global.stubs = {
  ...(config.global.stubs as Record<string, unknown>),
  UTooltip: tooltipStub,
  Tooltip: tooltipStub,
  UIcon: slotPassthrough,
  UKbd: slotPassthrough
}

// Give each test a clean IndexedDB so persisted widgets/library/connectors from
// one test never leak into the next.
beforeEach(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(globalThis as any).indexedDB = new IDBFactory()
  clearNotifyThrottle()
})

afterEach(() => {
  // Clear any timers a debounced flush / highlight may have left pending.
})
