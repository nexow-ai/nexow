<script setup lang="ts">
const { communityOpen } = useCommunity()
const { widthFor, panelOverlay, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('community')
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      panelOverlay ? 'bg-default/80 backdrop-blur' : 'bg-default',
      communityOpen ? 'border-l border-default' : '',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: communityOpen ? widthFor('community') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'community'" />
    <UiPanelInfoMenu :panel-id="'community'" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('community') + 'px' }">
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-users" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('community.title') }}</span>
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('community.close')"
          @click="communityOpen = false"
        />
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto">
        <div class="flex flex-col items-center justify-center gap-2 p-6 text-center">
          <UIcon name="i-lucide-users" class="size-8 text-dimmed" />
          <p class="text-sm text-muted">{{ $t('community.comingSoon') }}</p>
        </div>
      </div>
    </div>
  </aside>
</template>
