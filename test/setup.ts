// Global test setup, loaded before every test file (see vitest.config.ts).

// happy-dom / node have no IndexedDB; the persistence layer (app/utils/widgetDb,
// connectionDb) talks to it via `idb`. Polyfill a real in-memory implementation
// so those modules work without mocking when a test exercises them directly.
import 'fake-indexeddb/auto'

import { afterEach, beforeEach } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { config } from '@vue/test-utils'

// @nuxt/ui's UTooltip injects reka-ui's TooltipProviderContext, which is only
// provided by <UApp>. Component tests mount widgets/headers directly (no UApp),
// so a real UTooltip throws "must be used within TooltipProvider". Stub it to a
// transparent wrapper that just renders its trigger slot — tooltip internals are
// not under test, and this keeps every component suite mountable.
config.global.stubs = {
  ...(config.global.stubs as Record<string, unknown>),
  UTooltip: { template: '<div><slot /></div>' }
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
