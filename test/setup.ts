// Global test setup, loaded before every test file (see vitest.config.ts).

// happy-dom / node have no IndexedDB; the persistence layer (app/utils/widgetDb,
// connectionDb) talks to it via `idb`. Polyfill a real in-memory implementation
// so those modules work without mocking when a test exercises them directly.
import 'fake-indexeddb/auto'

import { afterEach, beforeEach } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { config } from '@vue/test-utils'
import { defineComponent, h } from 'vue'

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
    return () => h('div', attrs, slots.default?.())
  }
})

const slotPassthrough = defineComponent({
  name: 'SlotPassthrough',
  inheritAttrs: false,
  setup(_props, { slots, attrs }) {
    return () => h('span', attrs, slots.default?.())
  }
})

const linkStub = defineComponent({
  name: 'ULink',
  inheritAttrs: false,
  props: {
    to: { type: [String, Object], default: undefined },
    href: { type: String, default: undefined },
    custom: { type: Boolean, default: false }
  },
  setup(_props, { slots, attrs }) {
    return () => h('a', attrs, slots.default?.())
  }
})

config.global.stubs = {
  ...(config.global.stubs as Record<string, unknown>),
  UTooltip: tooltipStub,
  Tooltip: tooltipStub,
  UIcon: slotPassthrough,
  UKbd: slotPassthrough,
  ULink: linkStub,
  Link: linkStub
}

// Give each test a clean IndexedDB so persisted widgets/library/connectors from
// one test never leak into the next.
beforeEach(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(globalThis as any).indexedDB = new IDBFactory()
})

afterEach(() => {
  // Clear any timers a debounced flush / highlight may have left pending.
})
