<script setup lang="ts">
// The header's sidebar panel toggles (Account / Community / Marketplace / Copilot / …),
// moved out of HeaderBar. At the second collapse stage (sidebarCollapsed)
// the visible buttons merge into a single trigger + popover; the trigger carries an
// active dot when any panel is open. Each button can be hidden/shown from the strip's
// right-click menu (all shown by default). Selecting a panel from the popover toggles
// it and closes the popover (a panel toggle resizes the app column, header included,
// unless overlay mode floats the panels over the canvas instead).
import type { ContextMenuItem } from '@nuxt/ui'
import { AGENTS_ICON } from '~/composables/ui-chrome/useAgentsPanel'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import { COPILOT_ICON } from '~/composables/ui-chrome/useCopilotPanel'

const { connectionsOpen } = useConnectionsPanel()
const { libraryOpen } = useWidgetLibrary()
// Pulses the Library toggle when a widget's thumbnail lands in it (ghost fly / a
// re-generated preview while the panel is closed).
const { landing: libraryLanding } = useWidgetFly()
const { botsOpen } = useBotsPanel()
const { themesOpen } = useThemesPanel()
const { agentsOpen } = useAgentsPanel()
const { copilotOpen } = useCopilotPanel()
const { accountOpen } = useAccount()
const auth = useAuth()
const accounts = useAccounts()
const { communityOpen } = useCommunity()
const { marketplaceOpen } = useMarketplacePanel()
const { settingsOpen } = useSettings()
const { kbdsFor } = useShortcutConfig()
const { t } = useI18n({ useScope: 'global' })

const { isVisible, toggle, visiblePanels } = usePanels()
const { behaviorItems } = usePanelBehaviorMenuItems()
const { sidebarCollapsed, reportChromeEls, lock, unlock } = useHeaderResponsive()
const showPanelLabels = usePersistedBooleanState('nexow-panel-button-labels', false)

interface PanelDesc {
  id: string
  icon: string
  label: string
  kbds: string[]
  isOpen: () => boolean
  toggle: () => void
}

function panelButton(id: string): PanelDesc | null {
  switch (id) {
    case 'connectors':
      return {
        id,
        icon: 'i-lucide-plug',
        label: t('header.connectors'),
        kbds: kbdsFor('toggle-connectors'),
        isOpen: () => connectionsOpen.value,
        toggle: () => { connectionsOpen.value = !connectionsOpen.value }
      }
    case 'library':
      return {
        id,
        icon: 'i-lucide-box',
        label: t('header.library'),
        kbds: kbdsFor('toggle-library'),
        isOpen: () => libraryOpen.value,
        toggle: () => { libraryOpen.value = !libraryOpen.value }
      }
    case 'bots':
      return {
        id,
        icon: 'i-lucide-bot',
        label: t('header.bots'),
        kbds: kbdsFor('toggle-bots'),
        isOpen: () => botsOpen.value,
        toggle: () => { botsOpen.value = !botsOpen.value }
      }
    case 'themes':
      return {
        id,
        icon: 'i-lucide-swatch-book',
        label: t('header.themes'),
        kbds: kbdsFor('toggle-themes'),
        isOpen: () => themesOpen.value,
        toggle: () => { themesOpen.value = !themesOpen.value }
      }
    case 'agents':
      return {
        id,
        icon: AGENTS_ICON,
        label: t('header.agents'),
        kbds: kbdsFor('toggle-agents'),
        isOpen: () => agentsOpen.value,
        toggle: () => { agentsOpen.value = !agentsOpen.value }
      }
    case 'copilot':
      return {
        id,
        icon: COPILOT_ICON,
        label: t('header.copilot'),
        kbds: kbdsFor('toggle-copilot'),
        isOpen: () => copilotOpen.value,
        toggle: () => { copilotOpen.value = !copilotOpen.value }
      }
    case 'account':
      return {
        id,
        icon: 'i-lucide-circle-user',
        label: t('header.account'),
        kbds: kbdsFor('toggle-account'),
        isOpen: () => accountOpen.value,
        toggle: () => { accountOpen.value = !accountOpen.value }
      }
    case 'community':
      return {
        id,
        icon: COMMUNITY_ICON,
        label: t('header.community'),
        kbds: kbdsFor('toggle-community'),
        isOpen: () => communityOpen.value,
        toggle: () => { communityOpen.value = !communityOpen.value }
      }
    case 'marketplace':
      return {
        id,
        icon: 'i-lucide-store',
        label: t('header.marketplace'),
        kbds: kbdsFor('toggle-marketplace'),
        isOpen: () => marketplaceOpen.value,
        toggle: () => { marketplaceOpen.value = !marketplaceOpen.value }
      }
    case 'settings':
      return {
        id,
        icon: 'i-lucide-settings',
        label: t('header.settings'),
        kbds: kbdsFor('toggle-settings'),
        isOpen: () => settingsOpen.value,
        toggle: () => { settingsOpen.value = !settingsOpen.value }
      }
  }
  return null
}

const panels = computed(() =>
  visiblePanels.value
    .map(a => panelButton(a.id))
    .filter((p): p is PanelDesc => p !== null)
)

type StripItem =
  | { kind: 'panel', panel: PanelDesc }
  | { kind: 'divider', key: string }

/** Inline strip: panel toggles interleaved with group dividers. */
const stripItems = computed(() => {
  const items: StripItem[] = []
  let prevGroup = -1
  for (const p of panels.value) {
    const group = panelGroupIndex(p.id)
    if (prevGroup >= 0 && group > prevGroup) {
      items.push({ kind: 'divider', key: `div-${prevGroup}-${group}` })
    }
    items.push({ kind: 'panel', panel: p })
    prevGroup = group
  }
  return items
})

// Every panel toggle, including hidden ones — used by the empty-state popover.
const allPanels = computed(() =>
  PANEL_ACTIONS
    .map(a => panelButton(a.id))
    .filter((p): p is PanelDesc => p !== null)
)

const panelsEmpty = computed(() => panels.value.length === 0)

const anyOpen = computed(() => panels.value.some(p => p.isOpen()))

// Merge into a single popover only when collapsed AND ≥2 buttons (a 1-item popover
// would save no width). 0/1 buttons keep their inline look.
const merged = computed(() => sidebarCollapsed.value && panels.value.length >= 2)

// Right-click menu: a checkbox per button that hides or shows it.
const {
  open: panelsMenuOpen,
  x: panelsMenuX,
  y: panelsMenuY,
  show: showPanelsMenu,
  close: closePanelsMenu
} = useScopedOverlayContextMenu('header-panels')

const panelsMenuItems = computed<ContextMenuItem[][]>(() => [
  [
    {
      label: t('header.panelButtons.showLabels'),
      icon: 'i-lucide-text',
      type: 'checkbox' as const,
      checked: showPanelLabels.value,
      onSelect: () => { showPanelLabels.value = !showPanelLabels.value }
    }
  ],
  PANEL_ACTIONS.map(a => ({
    label: t(`header.${a.labelKey}`),
    icon: a.icon,
    type: 'checkbox' as const,
    checked: isVisible(a.id),
    onSelect: () => toggle(a.id)
  })),
  behaviorItems.value
])

function onPanelsContextMenu(e: MouseEvent) {
  showPanelsMenu(e.clientX, e.clientY)
}

// Popover open state drives the interaction lock so a resize can't un-merge the
// anchor while its popover is open.
const popoverOpen = ref(false)
const accountSwitchOpen = ref(false)
watch(popoverOpen, (open) => { open ? lock() : unlock() })
watch(accountSwitchOpen, (open) => { open ? lock() : unlock() })

function selectPanel(p: PanelDesc) {
  p.toggle()
  popoverOpen.value = false
}

// Report the group root so the composable can measure its natural (expanded) width
// for the staged collapse decision.
const rootEl = ref<HTMLElement | null>(null)
onMounted(() => reportChromeEls({ sidebar: rootEl.value }))
onBeforeUnmount(() => {
  if (popoverOpen.value) unlock()
  if (accountSwitchOpen.value) unlock()
})
</script>

<template>
  <!-- `items-center` keeps panel toggles vertically centred in the header, like the toolbar. -->
  <div
    ref="rootEl"
    class="flex h-full shrink-0 items-center self-stretch transition-[width,opacity,padding] duration-200 ease-out"
    :class="panelsEmpty ? '' : 'px-1.5'"
    @contextmenu.capture.prevent.stop="onPanelsContextMenu"
  >
    <!-- Merged: one trigger (active dot when any panel is open) + popover. -->
    <UPopover v-if="merged" v-model:open="popoverOpen" :content="{ side: 'bottom', align: 'end' }">
      <div
        class="chrome-tab-panel"
        data-panel-toggle="panels"
        :class="[anyOpen ? 'chrome-tab-panel--active' : '', libraryLanding ? 'panel-toggle-pulse' : '']"
      >
        <UButton
          icon="i-lucide-panel-right"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('header.panels')"
          :class="popoverOpen && !anyOpen ? 'bg-elevated' : ''"
        />
        <span
          v-if="anyOpen"
          class="pointer-events-none absolute right-0.5 top-0.5 size-1.5 rounded-full bg-primary"
        />
      </div>

      <template #content>
        <div class="flex w-52 flex-col p-1">
          <button
            v-for="p in panels"
            :key="p.id"
            type="button"
            class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors"
            :class="p.isOpen()
              ? 'border border-primary/50 bg-elevated text-highlighted'
              : 'border border-transparent text-default hover:bg-elevated'"
            @click="selectPanel(p)"
          >
            <div class="relative shrink-0">
              <UIcon :name="p.icon" class="size-4" />
              <span
                v-if="p.id === 'account'"
                class="pointer-events-none absolute -right-0.5 -top-0.5 size-1.5 rounded-full"
                :class="auth.isAuthenticated.value ? 'bg-success' : 'bg-error'"
              />
            </div>
            <span class="flex-1 truncate">{{ p.label }}</span>
            <span v-if="p.kbds.length" class="flex shrink-0 items-center gap-0.5">
              <UKbd v-for="(key, ki) in p.kbds" :key="ki" :value="key" size="sm" />
            </span>
          </button>
        </div>
      </template>
    </UPopover>

    <!-- Inline: the visible panel toggles, grouped by vertical dividers. -->
    <template v-else-if="panels.length">
      <template v-for="item in stripItems" :key="item.kind === 'panel' ? item.panel.id : item.key">
        <div
          v-if="item.kind === 'divider'"
          class="mx-1 h-6 w-px shrink-0 bg-border"
          aria-hidden="true"
        />

        <template v-else>
          <UPopover
            v-if="item.panel.id === 'account' && auth.isAuthenticated.value && accounts.hasOtherAccounts.value"
            v-model:open="accountSwitchOpen"
            mode="hover"
            enable-touch
            :open-delay="200"
            :close-delay="200"
            :content="{ side: 'bottom', align: 'end' }"
          >
            <div
              class="chrome-tab-panel"
              :class="[
                item.panel.isOpen() ? 'chrome-tab-panel--active' : '',
                showPanelLabels ? 'chrome-tab-panel--labeled' : ''
              ]"
            >
              <button
                v-if="showPanelLabels"
                type="button"
                class="panel-labeled-button"
                :aria-label="item.panel.label"
                :class="accountSwitchOpen && !item.panel.isOpen() ? 'bg-elevated' : ''"
                @click="item.panel.toggle()"
              >
                <!-- Labeled mode: the auth dot anchors to the icon, not the
                     container corner (which sits far from the icon here). -->
                <span class="relative shrink-0">
                  <UIcon :name="item.panel.icon" class="size-3 shrink-0" />
                  <span class="pointer-events-none absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-success" />
                </span>
                <span class="panel-button-label">{{ item.panel.label }}</span>
              </button>
              <template v-else>
                <UButton
                  :icon="item.panel.icon"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  square
                  :aria-label="item.panel.label"
                  :class="accountSwitchOpen && !item.panel.isOpen() ? 'bg-elevated' : ''"
                  @click="item.panel.toggle()"
                />
                <span
                  class="pointer-events-none absolute right-0.5 top-0.5 size-1.5 rounded-full bg-success"
                />
              </template>
            </div>
            <template #content>
              <div class="w-56 p-2">
                <AccountSwitcher />
              </div>
            </template>
          </UPopover>

          <UTooltip v-else :text="item.panel.label" :kbds="item.panel.kbds">
            <div
              class="chrome-tab-panel"
              :data-panel-toggle="item.panel.id"
              :class="[
                item.panel.isOpen() ? 'chrome-tab-panel--active' : '',
                item.panel.id === 'library' && libraryLanding ? 'panel-toggle-pulse' : '',
                showPanelLabels ? 'chrome-tab-panel--labeled' : ''
              ]"
            >
              <UButton
                v-if="!showPanelLabels"
                :icon="item.panel.icon"
                color="neutral"
                variant="ghost"
                size="xs"
                square
                :aria-label="item.panel.label"
                @click="item.panel.toggle()"
              />
              <button
                v-else
                type="button"
                class="panel-labeled-button"
                :aria-label="item.panel.label"
                @click="item.panel.toggle()"
              >
                <!-- Labeled mode: auth dot anchored to the icon (see above). -->
                <span class="relative shrink-0">
                  <UIcon :name="item.panel.icon" class="size-3 shrink-0" />
                  <span
                    v-if="item.panel.id === 'account'"
                    class="pointer-events-none absolute -right-0.5 -top-0.5 size-1.5 rounded-full"
                    :class="auth.isAuthenticated.value ? 'bg-success' : 'bg-error'"
                  />
                </span>
                <span class="panel-button-label">{{ item.panel.label }}</span>
              </button>
              <span
                v-if="item.panel.id === 'account' && !showPanelLabels"
                class="pointer-events-none absolute right-0.5 top-0.5 size-1.5 rounded-full"
                :class="auth.isAuthenticated.value ? 'bg-success' : 'bg-error'"
              />
            </div>
          </UTooltip>
        </template>
      </template>
    </template>

    <!-- Every button hidden: popover lists all panels (click), right-click toggles
         visibility via the root handler above. -->
    <UPopover v-else v-model:open="popoverOpen" :content="{ side: 'bottom', align: 'end' }">
      <UButton
        icon="i-lucide-panel-right"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        class="opacity-40"
        :aria-label="$t('header.panelButtons.empty')"
        :class="popoverOpen ? 'bg-elevated ring-1 ring-inset ring-primary/50' : ''"
      />

      <template #content>
        <div class="flex w-52 flex-col p-1">
          <button
            v-for="p in allPanels"
            :key="p.id"
            type="button"
            class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors"
            :class="p.isOpen()
              ? 'border border-primary/50 bg-elevated text-highlighted'
              : 'border border-transparent text-default hover:bg-elevated'"
            @click="selectPanel(p)"
          >
            <div class="relative shrink-0">
              <UIcon :name="p.icon" class="size-4" />
              <span
                v-if="p.id === 'account'"
                class="pointer-events-none absolute -right-0.5 -top-0.5 size-1.5 rounded-full"
                :class="auth.isAuthenticated.value ? 'bg-success' : 'bg-error'"
              />
            </div>
            <span class="flex-1 truncate">{{ p.label }}</span>
            <span v-if="p.kbds.length" class="flex shrink-0 items-center gap-0.5">
              <UKbd v-for="(key, ki) in p.kbds" :key="ki" :value="key" size="sm" />
            </span>
          </button>
        </div>
      </template>
    </UPopover>

    <!-- Panel button show/hide menu -->
    <UiContextMenu
      :open="panelsMenuOpen"
      :x="panelsMenuX"
      :y="panelsMenuY"
      :items="panelsMenuItems"
      @close="closePanelsMenu"
    />
  </div>
</template>

<style scoped>
/* Pulse the Library toggle when a widget's thumbnail lands in it (ghost fly or a
   re-generated preview while the panel is closed), so the update is noticeable.
   The radius comes from the tab it pulses on, so the halo follows its shape. */
.panel-toggle-pulse {
  animation: panel-toggle-pulse 1.3s ease-out 2;
}

.chrome-tab-panel--active :deep(button) {
  color: var(--ui-primary);
}

.chrome-tab-panel--labeled {
  align-self: stretch;
  align-items: stretch;
  padding-inline: 1px;
}

.panel-labeled-button {
  display: flex;
  min-width: 2.65rem;
  max-width: 3.75rem;
  height: 100%;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  border-radius: var(--nexow-chrome-radius) var(--nexow-chrome-radius) 0 0;
  padding: 2px 4px 1px;
  color: var(--ui-text-muted);
  line-height: 1;
  outline: none;
  transition: color 120ms ease, background-color 120ms ease;
}

.panel-labeled-button:hover,
.panel-labeled-button:focus-visible {
  color: var(--ui-text-highlighted);
}

.panel-button-label {
  max-width: 100%;
  overflow: hidden;
  font-size: 8px;
  font-weight: 500;
  line-height: 1;
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@keyframes panel-toggle-pulse {
  0% {
    box-shadow: 0 0 0 0 color-mix(in oklch, var(--ui-primary) 60%, transparent);
  }
  70% {
    box-shadow: 0 0 0 6px color-mix(in oklch, var(--ui-primary) 0%, transparent);
  }
  100% {
    box-shadow: 0 0 0 0 color-mix(in oklch, var(--ui-primary) 0%, transparent);
  }
}

@media (prefers-reduced-motion: reduce) {
  .panel-toggle-pulse {
    animation: none;
  }
}
</style>
