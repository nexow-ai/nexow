<script setup lang="ts">
// The Themes side panel — the home of the app's full appearance configuration.
// "My themes" holds the library (starting-point presets + up to MAX_THEMES user
// themes, one synced localStorage key each) and the full theme editor; "Discover"
// is the community marketplace. Selecting a theme applies it live; edits mutate
// the live prefs and surface a Save / Revert bar until written back.
import { MAX_THEMES } from '~/themes/contract'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const { themesOpen } = useThemesPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('themes')
const store = useThemes()
const { sharedThemes, sharedLoaded, atCap } = store
const auth = useAuth()
const { openAuth } = useAuthModal()

const {
  prefs, editingTheme, isEditingDirty,
  updateUserTheme, revertActiveTheme, patchUserTheme,
  resetAll, isDefault
} = useAppearance()

// Reset the whole appearance to defaults — this panel owns the look, so the
// reset affordance (formerly on the Settings → Appearance tab) lives here.
const resetOpen = ref(false)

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

// Discover tab: load shared themes lazily.
const installing = ref<string | null>(null)
async function loadDiscover() {
  if (!store.sharedLoaded.value) {
    await store.loadSharedThemes()
  }
}
async function install(id: string) {
  if (!auth.userId.value) return openAuth('email')
  if (atCap.value) {
    notify({ level: 'warn', title: t('themes.capReached'), description: t('themes.capReachedHint', { max: MAX_THEMES }) })
    return
  }
  installing.value = id
  try {
    const installed = await store.installSharedTheme(id)
    if (installed) {
      notify({ level: 'success', title: t('themes.installed'), description: t('themes.installedDescription', { name: installed.name }) })
    }
  } finally {
    installing.value = null
  }
}
async function uninstall(id: string) {
  if (!auth.userId.value) return openAuth('email')
  await store.uninstallSharedTheme(id)
}

watch(tab, (v) => { if (v === 'discover') void loadDiscover() })
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      themesOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: themesOpen ? widthFor('themes') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable" panel-id="themes" />
    <UiPanelInfoMenu panel-id="themes" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('themes') + 'px' }">
      <header class="chrome-panel-header">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-swatch-book" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ t('themes.title') }}</span>
        </div>
        <div class="flex items-center gap-1">
          <UButton
            v-if="!isDefault"
            :label="t('settings.reset.appearance')"
            icon="i-lucide-rotate-ccw"
            color="neutral"
            variant="ghost"
            size="xs"
            :ui="{ leadingIcon: 'size-3' }"
            @click="resetOpen = true"
          />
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
      <div v-if="tab === 'my'" class="min-h-0 flex-1 overflow-y-auto">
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

      <!-- Discover: community marketplace -->
      <div v-else class="min-h-0 flex-1 overflow-y-auto">
        <div v-if="!sharedLoaded" class="flex items-center justify-center py-10">
          <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
        </div>
        <div v-else-if="!sharedThemes.length" class="flex flex-col items-center gap-2 px-4 py-10 text-center">
          <UIcon name="i-lucide-sparkles" class="size-10 text-dimmed opacity-50" />
          <p class="text-sm text-dimmed">{{ t('themes.discoverEmpty') }}</p>
        </div>
        <div v-else class="flex flex-col gap-2 p-2">
          <div
            v-for="shared in sharedThemes"
            :key="shared.id"
            class="flex flex-col gap-2 rounded-lg border border-default p-2.5"
          >
            <div class="flex items-center gap-2">
              <ThemesThemeSwatch :light="shared.prefs.themes.light" :dark="shared.prefs.themes.dark" />
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm font-medium text-default">{{ shared.name }}</p>
                <p class="truncate text-[11px] text-dimmed">
                  {{ t('themes.byAuthor', { name: shared.authorDisplayName || shared.authorUsername }) }}
                </p>
              </div>
              <UButton
                v-if="!shared.isInstalled"
                :label="t('themes.install')"
                icon="i-lucide-download"
                color="primary"
                variant="subtle"
                size="xs"
                :loading="installing === shared.id"
                @click="install(shared.id)"
              />
              <UButton
                v-else
                :label="t('themes.uninstall')"
                icon="i-lucide-check"
                color="neutral"
                variant="ghost"
                size="xs"
                @click="uninstall(shared.id)"
              />
            </div>
            <p v-if="shared.description" class="text-xs leading-snug text-muted">{{ shared.description }}</p>
            <p class="text-[11px] text-dimmed">{{ t('themes.installCount', { count: shared.installCount }, shared.installCount) }}</p>
          </div>
        </div>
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

    <UiConfirmModal
      v-model:open="resetOpen"
      :title="t('settings.reset.appearanceTitle')"
      :description="t('settings.reset.appearanceDescription')"
      :confirm-label="t('settings.reset.confirm')"
      confirm-icon="i-lucide-rotate-ccw"
      @confirm="resetAll()"
    />
  </aside>
</template>
