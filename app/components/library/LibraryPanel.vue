<script setup lang="ts">
// The library side panel shell: header, the Widgets / Groups / Links tab bar, and
// the active tab body. Each tab (LibraryWidgetsTab / LibraryGroupsTab /
// LibraryLinksTab) owns its own data + actions; this file only loads the persisted
// stores when the panel opens and switches between them.
const { libraryOpen, loadLibrary } = useWidgetLibrary()
const { widthFor, panelOverlay, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('library')
const { loadGroupLibrary } = useGroupLibrary()
const { load: loadLinks } = useLinks()
const { t } = useI18n()

const tab = ref<'widgets' | 'groups' | 'links'>('widgets')
const tabItems = computed(() => [
  { value: 'widgets', label: t('library.tabWidgets'), icon: 'i-lucide-box' },
  { value: 'groups', label: t('library.tabGroups'), icon: 'i-lucide-group' },
  { value: 'links', label: t('library.tabLinks'), icon: 'i-lucide-link' }
])

// Refresh every persisted store whenever the panel is opened.
watch(libraryOpen, (v) => {
  if (v) {
    void loadLibrary()
    void loadGroupLibrary()
    void loadLinks()
  }
})
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      panelOverlay ? 'bg-default/80 backdrop-blur' : 'bg-default',
      libraryOpen ? 'border-l border-default' : '',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: libraryOpen ? widthFor('library') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'library'" />
    <UiPanelInfoMenu :panel-id="'library'" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('library') + 'px' }">
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-library" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('library.title') }}</span>
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('library.close')"
          @click="libraryOpen = false"
        />
      </header>

      <!-- Tabs -->
      <div class="shrink-0 border-b border-default px-3 py-1.5">
        <UiSegmentedControl :model-value="tab" :items="tabItems" @update:model-value="tab = $event as typeof tab" />
      </div>

      <!-- Active tab body. Each tab reads the shared stores loaded above. -->
      <div class="min-h-0 flex-1 overflow-y-auto p-2">
        <LibraryWidgetsTab v-if="tab === 'widgets'" />
        <LibraryGroupsTab v-else-if="tab === 'groups'" />
        <LibraryLinksTab v-else />
      </div>
    </div>
  </aside>
</template>
