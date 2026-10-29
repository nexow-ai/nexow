// Reactive view over the persisted token-usage history, plus recordUsage() — the
// single entry point the AI composables call after a completed generation.
// Module-level refs make it a singleton (like useApiKey) so the Account panel and
// the recorders share one list without a provider.

import { computed, ref } from 'vue'
import { addUsageEvent, clearUsageEvents, getUsageEvents, type UsageEvent } from '~/account/usageDb'
import { addUsage, zeroUsage } from '~/codegen/usage'
import { registerCollectionApplier } from '~/sync/replicator'
import { builderUsageModel } from '~/codegen/builderProviderState'

const _events = ref<UsageEvent[]>([])
const _loaded = ref(false)
// One registration per tab (the replicator keeps a single applier per collection).
let _remoteApplierRegistered = false

/**
 * Persist one generation's token spend. Fire-and-forget by design: accounting
 * must never break or delay the generation that produced it, so failures only
 * warn. Prepends to the reactive list when the panel has already loaded it.
 */
export async function recordUsage(input: Omit<UsageEvent, 'id' | 'time'>): Promise<void> {
  if (!import.meta.client) return
  try {
    // A private-mode turn on another builder provider (DeepSeek, Grok, OpenRouter)
    // ran THAT model, whatever Claude id the caller named — record it, and record no
    // Nexow credits: the Claude rate card would price someone else's bill.
    const elsewhere = input.mode === 'private' && !input.credits ? builderUsageModel() : null
    const event = await addUsageEvent(elsewhere ? { ...input, model: elsewhere, credits: 0 } : input)
    if (_loaded.value) _events.value = [event, ..._events.value]
  } catch (err) {
    console.warn('[nexow] could not record token usage', err)
  }
}

export function useUsage() {
  async function load(): Promise<void> {
    if (!import.meta.client) return
    _events.value = await getUsageEvents()
    _loaded.value = true
  }

  // Cloud mode: usage events are per-account accounting, and the spend that matters
  // most is often the OTHER device's (a phone generating a widget, or a background
  // build). The events replicate as `usage` docs, but nothing re-read them — so an
  // open Usage tab showed a total that stopped moving. Re-read only once something
  // has loaded the list; the tab's own load() reads the fresh cache otherwise.
  if (import.meta.client && !_remoteApplierRegistered) {
    _remoteApplierRegistered = true
    registerCollectionApplier('usage', () => {
      if (_loaded.value) void load()
    })
  }

  async function clear(): Promise<void> {
    await clearUsageEvents()
    _events.value = []
  }

  /** Lifetime totals across the retained history. */
  const totals = computed(() => _events.value.reduce((acc, e) => addUsage(acc, e.usage), zeroUsage()))

  return { events: _events, loaded: _loaded, load, clear, totals }
}
