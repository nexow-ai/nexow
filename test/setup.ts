// Global test setup, loaded before every test file (see vitest.config.ts).

// happy-dom / node have no IndexedDB; the persistence layer (app/utils/widgetDb,
// connectorDb) talks to it via `idb`. Polyfill a real in-memory implementation
// so those modules work without mocking when a test exercises them directly.
import 'fake-indexeddb/auto'

import { afterEach, beforeEach } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'

// Give each test a clean IndexedDB so persisted widgets/library/connectors from
// one test never leak into the next.
beforeEach(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(globalThis as any).indexedDB = new IDBFactory()
})

afterEach(() => {
  // Clear any timers a debounced flush / highlight may have left pending.
})
