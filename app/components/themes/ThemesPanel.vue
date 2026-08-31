<script setup lang="ts">
// The Themes side panel — the home of the app's full appearance configuration.
// "My themes" holds the library (starting-point presets + up to MAX_THEMES user
// themes, one synced localStorage key each) and the full theme editor; "Discover"
// is the community marketplace. Selecting a theme applies it live; edits mutate
// the live prefs and surface a Save / Revert bar until written back.
const { t } = useI18n({ useScope: 'global' })
const { themesOpen } = useThemesPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// Maximized: this panel's column is lifted into a fullscreen sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
const expanded = computed(() => themesOpen.value && isPanelExpanded('themes'))
const panelInfo = usePanelInfoMenu('themes')

const {
  prefs, editingTheme, isEditingDirty,
  updateUserTheme, revertActiveTheme, patchUserTheme,
} = useAppearance()

// Tabs: My themes (library + editor), Discover (marketplace)
type ThemesTab = 'my' | 'discover'
const tab = ref<ThemesTab>('my')
const tabItems = computed(() => [
  { value: 'my', label: t('themes.tabs.myThemes'), icon: 'i-lucide-swatch-book' },
  { value: 'discover', label: t('themes.tabs.discover'), icon: 'i-lucide-sparkles' }
])

// Metadata drafts for the theme under edit (committed on blur/enter).
const renameDraft = ref('')
const descriptionDraft = ref('')
watch(editingTheme, (th) => {
  renameDraft.value = th?.name ?? ''
  descriptionDraft.value = th?.description ?? ''
}, { immediate: true })

function commitRename() {
  const th = editingTheme.value
  const name = renameDraft.value.trim()
  if (th && name && name !== th.name) patchUserTheme(th.id, { name })
}
function commitDescription() {
  const th = editingTheme.value
  if (th && descriptionDraft.value !== (th.description ?? '')) {
    patchUserTheme(th.id, { description: descriptionDraft.value.trim() || null })
  }
}

function saveChanges() {
  if (editingTheme.value) updateUserTheme(editingTheme.value.id, prefs.value)
}

// Discover sends people to the marketplace's Themes shelf — one catalogue for
// everything shareable, rather than a second list that drifts.
const { openMarketplace } = useMarketplacePanel()
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      themesOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: themesOpen ? widthFor('themes') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded" panel-id="themes" />
    <UiPanelInfoMenu panel-id="themes" />
    <div
      class="flex flex-col"
      :class="expanded ? 'chrome-panel-expanded' : 'h-full'"
      :style="expanded ? undefined : { width: widthFor('themes') + 'px' }"
    >
      <header class="chrome-panel-header">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-swatch-book" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ t('themes.title') }}</span>
        </div>
        <div class="flex items-center gap-1">
          <UiPanelExpandButton :panel-id="'themes'" />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('themes.close')"
            @click="themesOpen = false"
          />
        </div>
      </header>

      <UiPanelTabs v-model="tab" :items="tabItems" />

      <!-- My Themes: library + metadata + the full appearance editor -->
      <div v-if="tab === 'my'" class="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
        <ThemesThemeList />

        <div v-if="editingTheme" class="border-t border-default">
          <div class="flex flex-col gap-3 p-3">
            <div class="flex flex-col gap-1.5">
              <span class="text-[11px] font-medium text-muted">{{ t('themes.name') }}</span>
              <UInput
                v-model="renameDraft"
                size="sm"
                @blur="commitRename"
                @keydown.enter="commitRename"
              />
            </div>
            <div class="flex flex-col gap-1.5">
              <span class="text-[11px] font-medium text-muted">{{ t('themes.description') }}</span>
              <UTextarea
                v-model="descriptionDraft"
                :rows="2"
                :maxrows="4"
                autoresize
                size="sm"
                :placeholder="t('themes.descriptionPlaceholder')"
                @blur="commitDescription"
              />
            </div>
          </div>
        </div>

        <div class="border-t border-default">
          <ThemesThemeEditor />
        </div>
      </div>

      <!-- Discover: community themes now live in the ONE catalogue with everything
           else — same cards, same lineage, same option to carry a price — so this
           tab points there instead of keeping a second, diverging shelf. -->
      <div v-else class="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <span class="flex size-14 items-center justify-center rounded-2xl bg-primary/10">
          <UIcon name="i-lucide-store" class="size-7 text-primary" />
        </span>
        <p class="text-sm font-semibold text-highlighted">{{ t('themes.discoverMovedTitle') }}</p>
        <p class="max-w-[24rem] text-[12px] leading-snug text-muted">{{ t('themes.discoverMovedBody') }}</p>
        <UButton
          :label="t('themes.browseMarketplace')"
          icon="i-lucide-store"
          color="primary"
          variant="soft"
          size="sm"
          @click="openMarketplace('theme')"
        />
      </div>

      <!-- Save / Revert bar for unsaved edits to the theme under edit -->
      <div
        v-if="tab === 'my' && isEditingDirty && editingTheme"
        class="flex shrink-0 items-center justify-between gap-2 border-t border-default bg-elevated/40 px-3 py-2"
      >
        <span class="min-w-0 truncate text-xs text-muted">
          <i18n-t keypath="themes.unsavedChanges" tag="span">
            <template #name>
              <span class="font-medium text-default">{{ editingTheme.name }}</span>
            </template>
          </i18n-t>
        </span>
        <div class="flex shrink-0 gap-1">
          <UButton :label="t('themes.saveChanges')" icon="i-lucide-save" size="xs" color="primary" @click="saveChanges()" />
          <UButton :label="t('themes.revert')" size="xs" color="neutral" variant="ghost" @click="revertActiveTheme()" />
        </div>
      </div>
    </div>
  </aside>
</template>
