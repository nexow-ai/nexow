<script setup lang="ts">
// Host-side consent modal for broker actions requested by (untrusted, LLM-authored)
// widget code — see useOrderConfirm / SCALABILITY_BACKLOG #6. Mounted ONCE at the app
// root; it renders in the host chrome (never inside a widget iframe), so a widget can
// neither fake nor bypass it. It is deliberately non-dismissible with no close button:
// the only exits are Cancel or the confirm button, and both resolve the pending
// promise, so a request can't be left hanging.
import { computed } from 'vue'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'

const { current, hasPending, resolveCurrent } = useOrderConfirm()

const isClose = computed(() => current.value?.kind === 'closePosition')

const rows = computed(() => {
  const r = current.value
  if (!r) return [] as { label: string; value: string }[]
  const out: { label: string; value: string }[] = [{ label: 'Venue', value: r.venue }]
  if (r.account) out.push({ label: 'Account', value: r.account })
  out.push({ label: 'Symbol', value: r.symbol })
  if (r.side) out.push({ label: 'Side', value: r.side })
  if (r.units != null) out.push({ label: 'Units', value: String(r.units) })
  if (r.type) out.push({ label: 'Type', value: r.type })
  if (r.price != null) out.push({ label: 'Price', value: String(r.price) })
  return out
})

// Defensive: any close path that isn't the confirm button counts as a decline, so the
// pending promise always resolves (dismissible/close are off, so this rarely fires).
function onOpenChange(open: boolean) {
  if (!open) resolveCurrent(false)
}
</script>

<template>
  <UiModal
    :open="hasPending"
    :dismissible="false"
    :close="false"
    :title="isClose ? 'Confirm close position' : 'Confirm order'"
    @update:open="onOpenChange"
  >
    <template #body>
      <p class="mb-3 text-sm text-muted">
        A widget is requesting to
        {{ isClose ? 'close a position' : 'place a live order' }} on your connected account. This runs
        with <span class="font-medium text-highlighted">real funds</span> — confirm only if you
        initiated it.
      </p>
      <dl v-if="current" class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <template v-for="row in rows" :key="row.label">
          <dt class="text-muted">{{ row.label }}</dt>
          <dd class="font-medium text-highlighted">{{ row.value }}</dd>
        </template>
      </dl>
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton label="Cancel" color="neutral" variant="soft" @click="resolveCurrent(false)" />
        <UButton
          :label="isClose ? 'Close position' : 'Place order'"
          :color="isClose ? 'warning' : 'primary'"
          icon="i-lucide-shield-check"
          :ui="{ leadingIcon: 'size-4' }"
          @click="resolveCurrent(true)"
        />
      </div>
    </template>
  </UiModal>
</template>
