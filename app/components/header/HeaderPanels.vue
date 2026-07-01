<script setup lang="ts">
// The header's sidebar panel toggles (Connectors / Library / Account / Community /
// Settings), moved out of HeaderBar. At the second collapse stage (sidebarCollapsed)
// the five buttons merge into a single trigger + popover; the trigger carries an active dot when any
// panel is open. Selecting a panel from the popover toggles it and closes the
// popover (a panel toggle also resizes the app column).
const { connectorsOpen } = useConnectorsPanel()
const { libraryOpen } = useWidgetLibrary()
const { accountOpen } = useAccount()
const { communityOpen } = useCommunity()
const { settingsOpen } = useSettings()
const { kbdsFor } = useShortcutConfig()
const { t } = useI18n()

const { sidebarCollapsed, reportChromeEls, lock, unlock } = useHeaderResponsive()

interface PanelDesc {
  id: string
  icon: string
  label: string
  kbds: string[]
  isOpen: () => boolean
  toggle: () => void
}

const panels = computed<PanelDesc[]>(() => [
  {
    id: 'connectors',
    icon: 'i-lucide-plug',
    label: t('header.connectors'),
    kbds: kbdsFor('toggle-connectors'),
    isOpen: () => connectorsOpen.value,
    toggle: () => { connectorsOpen.value = !connectorsOpen.value }
  },
  {
    id: 'library',
    icon: 'i-lucide-library',
    label: t('header.library'),
    kbds: kbdsFor('toggle-library'),
    isOpen: () => libraryOpen.value,
    toggle: () => { libraryOpen.value = !libraryOpen.value }
  },
  {
    id: 'account',
    icon: 'i-lucide-circle-user',
    label: t('header.account'),
    kbds: kbdsFor('toggle-account'),
    isOpen: () => accountOpen.value,
    toggle: () => { accountOpen.value = !accountOpen.value }
  },
  {
    id: 'community',
    icon: 'i-lucide-users',
    label: t('header.community'),
    kbds: kbdsFor('toggle-community'),
    isOpen: () => communityOpen.value,
    toggle: () => { communityOpen.value = !communityOpen.value }
  },
  {
    id: 'settings',
    icon: 'i-lucide-settings',
    label: t('header.settings'),
    kbds: kbdsFor('toggle-settings'),
    isOpen: () => settingsOpen.value,
    toggle: () => { settingsOpen.value = !settingsOpen.value }
  }
])

const anyOpen = computed(() => panels.value.some(p => p.isOpen()))

// Popover open state drives the interaction lock so a resize can't un-merge the
// anchor while its popover is open.
const popoverOpen = ref(false)
watch(popoverOpen, (open) => { open ? lock() : unlock() })

function selectPanel(p: PanelDesc) {
  p.toggle()
  popoverOpen.value = false
}

// Report the group root so the composable can measure its natural (expanded) width
// for the staged collapse decision.
const rootEl = ref<HTMLElement | null>(null)
onMounted(() => reportChromeEls({ sidebar: rootEl.value }))
onBeforeUnmount(() => { if (popoverOpen.value) unlock() })
</script>

<template>
  <div ref="rootEl" class="flex shrink-0 items-center gap-1">
    <!-- Merged: one trigger (active dot when any panel is open) + popover. -->
    <UPopover v-if="sidebarCollapsed" v-model:open="popoverOpen" :content="{ side: 'bottom', align: 'end' }">
      <div class="relative">
        <UButton
          icon="i-lucide-panel-right"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="$t('header.panels')"
          :class="popoverOpen || anyOpen ? 'bg-elevated' : ''"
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
              ? 'bg-elevated text-highlighted'
              : 'text-default hover:bg-elevated'"
            @click="selectPanel(p)"
          >
            <UIcon :name="p.icon" class="size-4 shrink-0" />
            <span class="flex-1 truncate">{{ p.label }}</span>
            <span v-if="p.kbds.length" class="flex shrink-0 items-center gap-0.5">
              <UKbd v-for="(key, ki) in p.kbds" :key="ki" :value="key" size="sm" />
            </span>
          </button>
        </div>
      </template>
    </UPopover>

    <!-- Inline: the five panel toggles. -->
    <template v-else>
      <UTooltip v-for="p in panels" :key="p.id" :text="p.label" :kbds="p.kbds">
        <UButton
          :icon="p.icon"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="p.label"
          :class="p.isOpen() ? 'bg-elevated' : ''"
          @click="p.toggle()"
        />
      </UTooltip>
    </template>
  </div>
</template>
