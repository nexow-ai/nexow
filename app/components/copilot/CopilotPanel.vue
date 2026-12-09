<script setup lang="ts">
// The Copilot side panel: Chat / History / Skills, and Kwami — the 3D companion
// from the npm `kwami` library, which was a top-level panel of its own until
// 2026-11-01 and moved in here as a tab (its header button with it).
import { COPILOT_ICON } from '~/composables/ui-chrome/useCopilotPanel'
import { KWAMI_ICON } from '~/composables/ui-chrome/useKwamiPanel'

const { copilotOpen, copilotTab } = useCopilotPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// A page of the app shell (/copilot) instead of a side panel — see usePanelPage.
const { page: pagePanel, columnClass: pageColumnClass } = usePanelPage()
// Two columns once the column is wide enough — page, maximized or dragged wide (usePanelWide).
const { el: panelColumn, wide: panelWide } = usePanelWide()
/** On screen: open as a side panel, or always as a page. */
const copilotOpenShown = computed(() => pagePanel || copilotOpen.value)
// Maximized: this panel's column is lifted into a fullscreen sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
const expanded = computed(() => !pagePanel && copilotOpen.value && isPanelExpanded('copilot'))
const panelInfo = usePanelInfoMenu('copilot')
// anyStreaming (not just the visible thread) so the pulse stays lit while a
// backgrounded conversation is still building.
const { anyStreaming, newChat } = useCopilot()
const { kbdsFor } = useShortcutConfig()
const { t } = useI18n({ useScope: 'global' })

const newChatKbds = computed(() => kbdsFor('copilot-new-chat'))

const tabItems = computed(() => [
  { value: 'kwami', label: t('copilot.tabKwami'), icon: KWAMI_ICON },
  { value: 'chat', label: t('copilot.tabChat'), icon: 'i-lucide-message-circle' },
  { value: 'history', label: t('copilot.tabHistory'), icon: 'i-lucide-history' },
  { value: 'skills', label: t('copilot.tabSkills'), icon: 'i-lucide-scroll-text' }
])
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="pagePanel ? 'w-full bg-transparent' : [
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      copilotOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="pagePanel ? undefined : { width: copilotOpen ? widthFor('copilot') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded && !pagePanel" :panel-id="'copilot'" />
    <UiPanelInfoMenu :panel-id="'copilot'" />
    <div
      class="flex min-h-0 flex-col overflow-hidden"
      ref="panelColumn"
      :class="[expanded ? 'chrome-panel-expanded' : ['h-full', pageColumnClass], { 'panel-wide': panelWide, 'panel-wide--nav': panelWide && !pagePanel }]"
      :style="expanded || pagePanel ? undefined : { width: widthFor('copilot') + 'px' }"
    >
      <header class="chrome-panel-header">
        <UiPanelTitle :icon="COPILOT_ICON" :title="$t('copilot.title')" panel-id="copilot">
          <!-- Live "AI active" pulse while any run is streaming (visible or backgrounded). -->
          <span v-if="anyStreaming" class="relative flex size-2 shrink-0" :aria-label="$t('copilot.active')">
            <span class="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-75" />
            <span class="relative inline-flex size-2 rounded-full bg-primary" />
          </span>
        </UiPanelTitle>
        <div class="flex items-center gap-0.5">
          <UTooltip v-if="copilotTab === 'chat'" :text="$t('copilot.newChat')" :kbds="newChatKbds">
            <UButton
              icon="i-lucide-plus"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="$t('copilot.newChat')"
              @click="newChat()"
            />
          </UTooltip>
          <!-- Claude Code, Codex, Cursor… onto this account's Nexow MCP. -->
          <McpConnectButton />
          <UiPanelExpandButton :panel-id="'copilot'" />
          <UButton
            v-if="!pagePanel"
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

      <UiPanelTabs v-model="copilotTab" :items="tabItems" :vertical="panelWide && !pagePanel" />

      <div class="relative min-h-0 flex-1 overflow-hidden" :class="pagePanel && copilotTab !== 'chat' && copilotTab !== 'kwami' ? 'panel-page-body' : ''">
        <Transition name="copilot-tab" mode="out-in">
          <div :key="copilotTab" class="h-full min-h-0 overflow-hidden">
            <CopilotChatTab v-if="copilotTab === 'chat'" />
            <CopilotHistoryTab v-else-if="copilotTab === 'history'" />
            <CopilotSkillsTab v-else-if="copilotTab === 'skills'" />
            <!-- Kwami creates a WebGL context and drives a requestAnimationFrame loop
                 for as long as it is mounted, so it exists only while the panel is
                 OPEN on this tab — the stack warms every panel at boot, and a closed
                 one must not hold a GL context or paint frames. Same DOM when
                 maximized (never a remount), which matters here: a remount would
                 drop the GL context. -->
            <KwamiBody v-else-if="copilotOpenShown" class="h-full" :expanded="expanded" />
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
