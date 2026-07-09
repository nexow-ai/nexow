<script setup lang="ts">
import { COPILOT_ICON } from '~/composables/ui-chrome/useCopilotPanel'

const { copilotOpen, copilotTab, copilotCrt } = useCopilotPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('copilot')
const { isEmpty, isStreaming, clearConversation } = useCopilot()
const { t } = useI18n()

const tabItems = computed(() => [
  { value: 'chat', label: t('copilot.tabChat'), icon: 'i-lucide-message-circle' },
  { value: 'history', label: t('copilot.tabHistory'), icon: 'i-lucide-history' },
  { value: 'prompts', label: t('copilot.tabPrompts'), icon: 'i-lucide-scroll-text' }
])
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      copilotOpen ? 'border-l border-default' : '',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: copilotOpen ? widthFor('copilot') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'copilot'" />
    <UiPanelInfoMenu :panel-id="'copilot'" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('copilot') + 'px' }">
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon :name="COPILOT_ICON" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('copilot.title') }}</span>
          <UBadge :label="$t('copilot.soon')" color="primary" variant="subtle" size="sm" />
        </div>
        <div class="flex items-center gap-0.5">
          <UButton
            v-if="copilotTab === 'chat' && !isEmpty"
            icon="i-lucide-eraser"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('copilot.clearChat')"
            @click="clearConversation()"
          />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('copilot.close')"
            @click="() => { copilotOpen = false }"
          />
        </div>
      </header>

      <!-- Tabs -->
      <div class="shrink-0 border-b border-default px-3 py-1.5">
        <UiSegmentedControl
          fill
          :model-value="copilotTab"
          :items="tabItems"
          @update:model-value="copilotTab = $event as typeof copilotTab"
        />
      </div>

      <div class="min-h-0 flex-1 overflow-hidden">
        <Transition name="copilot-tab" mode="out-in">
          <div :key="copilotTab" class="h-full overflow-hidden">
            <CopilotChatTab v-if="copilotTab === 'chat'" />
            <CopilotPlaceholderTab
              v-else-if="copilotTab === 'history'"
              icon="i-lucide-history"
              title-key="copilot.tabHistoryComingSoon"
              body-key="copilot.tabHistoryComingSoonDesc"
            />
            <CopilotPlaceholderTab
              v-else
              icon="i-lucide-scroll-text"
              title-key="copilot.tabPromptsComingSoon"
              body-key="copilot.tabPromptsComingSoonDesc"
            />
          </div>
        </Transition>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.copilot-tab-enter-active,
.copilot-tab-leave-active {
  transition:
    opacity 0.16s ease,
    transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

.copilot-tab-enter-from {
  opacity: 0;
  transform: translateX(-12px);
}

.copilot-tab-leave-to {
  opacity: 0;
  transform: translateX(12px);
}

@media (prefers-reduced-motion: reduce) {
  .copilot-tab-enter-active,
  .copilot-tab-leave-active {
    transition: opacity 0.01s linear;
  }

  .copilot-tab-enter-from,
  .copilot-tab-leave-to {
    transform: none;
  }
}
</style>
