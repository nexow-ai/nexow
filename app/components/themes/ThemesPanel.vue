<script setup lang="ts">
// The Themes side panel — a top-level panel for creating, managing, and discovering themes.
// Similar structure to AgentsPanel: local-first (IndexedDB), with cloud marketplace for sharing.
// Each theme is a full appearance experience (colors, fonts, radius, density, logo, etc.)
// that can be published to community or installed from community.

import { makeTheme, isValidThemeName, type Theme } from '~/themes/contract'
import { notify } from '~/utils/notify'

const { t } = useI18n()
const { themesOpen } = useThemesPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('themes')
const store = useThemes()
const { themes, loaded } = store

const { prefs: currentAppearance, applyUserTheme } = useAppearance()

const activeId = ref<string | null>(null)
const newName = ref('')
const creating = ref(false)
const renameDraft = ref('')
const descriptionDraft = ref('')

// Tabs: My themes (local + shared), Discover (marketplace)
type ThemesTab = 'my' | 'discover'
const tab = ref<ThemesTab>('my')
const tabItems = computed(() => [
  { value: 'my', label: t('themes.tabs.myThemes'), icon: 'i-lucide-swatch-book' },
  { value: 'discover', label: t('themes.tabs.discover'), icon: 'i-lucide-sparkles' }
])

function refresh() {
  void store.load()
}
onMounted(refresh)
watch(themesOpen, (v) => { if (v) refresh() })

const activeTheme = computed(() => themes.value.find((t) => t.id === activeId.value) ?? null)

// Delete confirmation state
const deleteTarget = ref<Theme | null>(null)
const deleteOpen = ref(false)

// Keep the active selection valid as the list loads / changes.
watch(themes, (list) => {
  if (!list.length) { activeId.value = null; return }
  if (!list.some((t) => t.id === activeId.value)) activeId.value = list[0]!.id
}, { immediate: true })

// Switching themes reseeds the editable drafts.
watch(activeTheme, (t) => {
  renameDraft.value = t?.name ?? ''
  descriptionDraft.value = t?.description ?? ''
}, { immediate: true })

async function createTheme() {
  creating.value = true
  try {
    const t = await store.create(newName.value)
    if (t) {
      newName.value = ''
      activeId.value = t.id
    }
  } finally {
    creating.value = false
  }
}

function commitRename() {
  const t = activeTheme.value
  const name = renameDraft.value.trim()
  if (t && name && name !== t.name) void store.rename(t.id, name)
}

function commitDescription() {
  const t = activeTheme.value
  if (t && descriptionDraft.value !== (t.description ?? '')) {
    void store.setDescription(t.id, descriptionDraft.value)
  }
}

function applyTheme(theme: Theme) {
  // Apply the theme's full appearance prefs to the app by deep merging
  Object.assign(currentAppearance.value, JSON.parse(JSON.stringify(theme.prefs)))
  activeId.value = theme.id
}

async function duplicateActive() {
  if (activeTheme.value) {
    const dup = await store.duplicate(activeTheme.value.id, `${activeTheme.value.name} (copy)`)
    if (dup) activeId.value = dup.id
  }
}

function askDelete(theme: Theme) {
  deleteTarget.value = theme
  deleteOpen.value = true
}

function confirmDelete() {
  if (deleteTarget.value) {
    void store.remove(deleteTarget.value.id)
  }
  deleteTarget.value = null
}

async function publishActive() {
  if (activeTheme.value) {
    const published = await store.publishTheme(activeTheme.value.id, descriptionDraft.value)
    if (published) {
      notify({
        level: 'success',
        title: t('themes.published'),
        description: t('themes.publishedDescription', { name: activeTheme.value.name })
      })
    }
  }
}

// Discover tab: load shared themes
async function loadDiscover() {
  if (!store.sharedLoaded.value) {
    await store.loadSharedThemes()
  }
}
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
      <header class="chrome-panel-header flex h-7 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-swatch-book" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('themes.title') }}</span>
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('themes.close')"
          @click="themesOpen = false"
        />
      </header>

      <!-- Empty state with create form. -->
      <div v-if="loaded && !themes.length" class="min-h-0 flex-1 overflow-y-auto">
        <div class="flex flex-col items-center gap-4 px-4 py-6 text-center">
          <UIcon name="i-lucide-swatch-book" class="size-16 text-dimmed opacity-50" />
          <div class="flex flex-col gap-1">
            <h3 class="text-base font-semibold text-highlighted">{{ $t('themes.empty.title') }}</h3>
            <p class="text-[13px] leading-snug text-muted">{{ $t('themes.empty.subtitle') }}</p>
          </div>
          <div class="flex w-full max-w-[300px] items-center gap-2">
            <UInput
              v-model="newName"
              size="sm"
              class="flex-1"
              :placeholder="$t('themes.namePlaceholder')"
              @keydown.enter="createTheme"
            />
            <UButton
              :label="$t('themes.empty.cta')"
              icon="i-lucide-plus"
              color="primary"
              size="sm"
              :loading="creating"
              @click="createTheme"
            />
          </div>
        </div>
      </div>

      <!-- Theme view. -->
      <template v-else-if="activeTheme">
        <!-- Tabs: My Themes / Discover -->
        <div class="shrink-0 border-b border-default px-2 py-1.5">
          <UiSegmentedControl
            :model-value="tab"
            :items="tabItems"
            @update:model-value="(v) => { tab = v as ThemesTab; if (v === 'discover') loadDiscover() }"
          />
        </div>

        <!-- My Themes tab -->
        <div v-if="tab === 'my'" class="min-h-0 flex-1 overflow-y-auto">
          <!-- Theme list with chips -->
          <div class="flex shrink-0 items-center gap-1.5 border-b border-default px-2 py-1.5">
            <div class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
              <button
                v-for="t in themes"
                :key="t.id"
                type="button"
                class="flex shrink-0 items-center gap-1.5 rounded-full border border-default px-2 py-1 text-xs transition hover:text-highlighted"
                :class="t.id === activeId ? 'font-medium text-highlighted bg-elevated' : 'text-muted'"
                @click="activeId = t.id"
              >
                <span class="max-w-[8rem] truncate">{{ t.name }}</span>
                <span v-if="t.isShared" class="size-1.5 shrink-0 rounded-full bg-primary" :title="$t('themes.shared')" />
              </button>
            </div>
            <UButton
              icon="i-lucide-plus"
              color="neutral"
              variant="soft"
              size="xs"
              square
              :aria-label="$t('themes.addTheme')"
              :loading="creating"
              @click="createTheme"
            />
          </div>

          <!-- Edit current theme -->
          <div class="flex flex-col gap-3 overflow-y-auto p-3">
            <!-- Name -->
            <div class="flex flex-col gap-1.5">
              <span class="text-[11px] font-medium text-muted">{{ $t('themes.name') }}</span>
              <UInput
                v-model="renameDraft"
                size="sm"
                @blur="commitRename"
                @keydown.enter="commitRename"
              />
            </div>

            <!-- Description -->
            <div class="flex flex-col gap-1.5">
              <span class="text-[11px] font-medium text-muted">{{ $t('themes.description') }}</span>
              <UTextarea
                v-model="descriptionDraft"
                :rows="2"
                :maxrows="4"
                autoresize
                size="sm"
                :placeholder="$t('themes.descriptionPlaceholder')"
                @blur="commitDescription"
              />
            </div>

            <!-- Preview swatch -->
            <div class="flex flex-col gap-1.5">
              <span class="text-[11px] font-medium text-muted">{{ $t('themes.preview') }}</span>
              <SettingsAppearanceThemeSwatch
                :light="activeTheme.prefs.themes.light"
                :dark="activeTheme.prefs.themes.dark"
              />
            </div>

            <!-- Action buttons -->
            <div class="flex gap-2 pt-2">
              <UButton
                icon="i-lucide-check"
                :label="$t('themes.apply')"
                color="primary"
                size="sm"
                @click="applyTheme(activeTheme)"
              />
              <UButton
                icon="i-lucide-copy"
                :label="$t('themes.duplicate')"
                color="neutral"
                variant="soft"
                size="sm"
                @click="duplicateActive"
              />
            </div>

            <!-- Publish button (if not already shared) -->
            <div v-if="!activeTheme.isShared" class="border-t border-default pt-2">
              <UButton
                icon="i-lucide-share-2"
                :label="$t('themes.publish')"
                color="primary"
                variant="subtle"
                size="sm"
                class="w-full"
                @click="publishActive"
              />
              <p class="mt-1 text-[11px] text-dimmed">{{ $t('themes.publishHint') }}</p>
            </div>
          </div>
        </div>

        <!-- Discover tab -->
        <div v-else class="min-h-0 flex-1 overflow-y-auto">
          <!-- TODO: Implement theme discovery/marketplace view -->
          <div class="flex items-center justify-center h-full">
            <p class="text-sm text-dimmed">{{ $t('themes.discoverComingSoon') }}</p>
          </div>
        </div>

        <!-- Footer -->
        <div class="flex shrink-0 items-center gap-2 border-t border-default px-3 py-2">
          <UButton
            icon="i-lucide-trash-2"
            color="error"
            variant="ghost"
            size="xs"
            :label="$t('themes.delete')"
            @click="activeTheme && askDelete(activeTheme)"
          />
        </div>

        <!-- Delete confirmation -->
        <UiConfirmModal
          v-model:open="deleteOpen"
          :title="$t('themes.deleteConfirm', { name: deleteTarget?.name || '' })"
          :description="deleteTarget ? $t('themes.deleteConfirmDescription') : ''"
          :confirm-label="$t('themes.delete')"
          @confirm="confirmDelete()"
        />
      </template>
    </div>
  </aside>
</template>
