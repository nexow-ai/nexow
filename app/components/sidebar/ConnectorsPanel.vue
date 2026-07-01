<script setup lang="ts">
import { computed } from 'vue'
import { getVenue } from '~/connectors/connectionCatalog'

const { connectorsOpen, selectedVenueId } = useConnectorsPanel()

// Master-detail within the panel: a selected venue swaps the catalog list for
// its detail (docs + accounts). Resolves to null if the id is unknown.
const selectedVenue = computed(() => (selectedVenueId.value ? getVenue(selectedVenueId.value) ?? null : null))
</script>

<template>
  <aside
    class="h-full shrink-0 overflow-hidden bg-default transition-[width] duration-200 ease-out"
    :class="connectorsOpen ? 'w-96 border-l border-default' : 'w-0'"
  >
    <div class="flex h-full w-96 flex-col">
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-plug" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('connectors.title') }}</span>
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('connectors.close')"
          @click="connectorsOpen = false"
        />
      </header>

      <div class="relative min-h-0 flex-1 overflow-hidden">
        <div
          class="h-full overflow-y-auto p-2"
          :class="selectedVenue ? 'pointer-events-none' : undefined"
        >
          <SidebarConnectorsCatalog />
        </div>

        <Transition name="venue-detail-slide">
          <div
            v-if="selectedVenue"
            :key="selectedVenue.id"
            class="absolute inset-0 overflow-y-auto bg-default p-2"
          >
            <SidebarVenueDetail
              :venue="selectedVenue"
              @back="selectedVenueId = null"
            />
          </div>
        </Transition>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.venue-detail-slide-enter-active,
.venue-detail-slide-leave-active {
  transition:
    opacity 0.16s ease,
    transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

.venue-detail-slide-enter-from,
.venue-detail-slide-leave-to {
  opacity: 0;
  transform: translateX(28px);
}

@media (prefers-reduced-motion: reduce) {
  .venue-detail-slide-enter-active,
  .venue-detail-slide-leave-active {
    transition: opacity 0.01s linear;
  }

  .venue-detail-slide-enter-from,
  .venue-detail-slide-leave-to {
    transform: none;
  }
}
</style>
