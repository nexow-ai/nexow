<script setup lang="ts">
import { computed } from 'vue'
import { getVenue } from '~/connections/connectionCatalog'

const { connectionsOpen, selectedVenueId } = useConnectionsPanel()
const { widthFor, panelOverlay, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('connectors')

// Master-detail within the panel: a selected venue swaps the catalog list for
// its detail (docs + accounts). Resolves to null if the id is unknown.
const selectedVenue = computed(() => (selectedVenueId.value ? getVenue(selectedVenueId.value) ?? null : null))
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      panelOverlay ? 'bg-default/80 backdrop-blur' : 'bg-default',
      connectionsOpen ? 'border-l border-default' : '',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: connectionsOpen ? widthFor('connectors') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'connectors'" />
    <UiPanelInfoMenu :panel-id="'connectors'" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('connectors') + 'px' }">
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-plug" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('connections.title') }}</span>
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('connections.close')"
          @click="connectionsOpen = false"
        />
      </header>

      <div class="relative min-h-0 flex-1 overflow-hidden">
        <div
          class="h-full overflow-y-auto p-2"
          :class="selectedVenue ? 'pointer-events-none' : undefined"
        >
          <ConnectionsCatalog />
        </div>

        <Transition name="venue-detail-slide">
          <div
            v-if="selectedVenue"
            :key="selectedVenue.id"
            class="absolute inset-0 overflow-y-auto bg-default p-2"
          >
            <ConnectionsVenueDetail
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
