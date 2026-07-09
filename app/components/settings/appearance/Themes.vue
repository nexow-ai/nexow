<script setup lang="ts">
// The Themes manager: an inline, at-a-glance list of every theme — built-in
// presets and the user's own — with a live preview swatch, an active marker,
// and per-theme actions (apply / rename / duplicate / export / delete). Creating
// a theme snapshots the current look; editing a saved theme surfaces a "Save
// changes" affordance so themes can be refined in place instead of forked away.
// A "theme" is a full appearance snapshot (both Light + Dark); mode is separate.
import { useAppearance, defaultAppearance, type SavedTheme } from '~/composables/settings/useAppearance'
import { PRESETS, applyPreset, exportAppearance } from '~/utils/appearance/appearancePresets'

const {
  prefs, isDefault, userThemes, editingThemeId, editingTheme, isEditingDirty,
  applyUserTheme, addUserTheme, updateUserTheme, renameUserTheme,
  duplicateUserTheme, revertActiveTheme, deleteUserTheme
} = useAppearance()
const { t } = useI18n()

// Presets are deep-partial patches; resolve each to a full Light/Dark pair so the
// swatch can preview it exactly as applying it would look.
const presetLooks = computed(() =>
  PRESETS.map(p => ({ id: p.id, label: p.label, themes: applyPreset(defaultAppearance(), p.id).themes }))
)

function isPresetActive(id: string) {
  return prefs.value.activePreset === id
}
function isThemeActive(id: string) {
  return editingThemeId.value === id
}
// A custom, unsaved look not tied to any preset or saved theme — offer to keep it.
const showCustomHint = computed(() =>
  prefs.value.activePreset === null && editingThemeId.value === null && !isDefault.value
)

function applyPresetRow(id: string) {
  prefs.value = applyPreset(prefs.value, id)
  editingThemeId.value = null
}
function saveChanges() {
  if (editingTheme.value) updateUserTheme(editingTheme.value.id, prefs.value)
}

// --- naming modal (shared by New / Rename / Duplicate) ---
const nameModal = reactive({ open: false, mode: 'new' as 'new' | 'rename' | 'duplicate', targetId: '', value: '' })
const nameModalTitle = computed(() => ({
  new: t('settings.appearance.newTheme'),
  rename: t('settings.appearance.rename'),
  duplicate: t('settings.appearance.duplicate')
}[nameModal.mode]))

function openNew() {
  nameModal.mode = 'new'
  nameModal.targetId = ''
  nameModal.value = ''
  nameModal.open = true
}
function openRename(theme: SavedTheme) {
  nameModal.mode = 'rename'
  nameModal.targetId = theme.id
  nameModal.value = theme.name
  nameModal.open = true
}
// `id` may be a preset id or a user theme id; the confirm handler resolves which.
function openDuplicate(id: string, baseName: string) {
  nameModal.mode = 'duplicate'
  nameModal.targetId = id
  nameModal.value = t('settings.appearance.duplicateSuffix', { name: baseName })
  nameModal.open = true
}
function confirmName() {
  const name = nameModal.value.trim()
  if (!name) return
  if (nameModal.mode === 'new') {
    applyUserTheme(addUserTheme(name, prefs.value).id)
  }
  else if (nameModal.mode === 'rename') {
    renameUserTheme(nameModal.targetId, name)
  }
  else if (PRESETS.some(p => p.id === nameModal.targetId)) {
    // Fork a built-in preset into an editable saved theme.
    applyUserTheme(addUserTheme(name, applyPreset(defaultAppearance(), nameModal.targetId)).id)
  }
  else {
    const dup = duplicateUserTheme(nameModal.targetId, name)
    if (dup) applyUserTheme(dup.id)
  }
  nameModal.open = false
}

// --- per-theme export (direct JSON download) ---
function exportTheme(theme: SavedTheme) {
  const safe = theme.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'nexow-theme'
  const url = URL.createObjectURL(new Blob([exportAppearance(theme.prefs)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${safe}.json`
  a.click()
  URL.revokeObjectURL(url)
}

// --- delete confirmation ---
const deleteTarget = ref<SavedTheme | null>(null)
const deleteOpen = ref(false)
function askDelete(theme: SavedTheme) {
  deleteTarget.value = theme
  deleteOpen.value = true
}
function confirmDelete() {
  if (deleteTarget.value) deleteUserTheme(deleteTarget.value.id)
  deleteTarget.value = null
}

// --- kebab menus ---
function presetMenu(preset: { id: string, label: string }) {
  return [[{
    label: t('settings.appearance.duplicate'),
    icon: 'i-lucide-copy',
    onSelect: () => openDuplicate(preset.id, preset.label)
  }]]
}
function themeMenu(theme: SavedTheme) {
  return [
    [
      { label: t('settings.appearance.apply'), icon: 'i-lucide-check', onSelect: () => applyUserTheme(theme.id) },
      { label: t('settings.appearance.rename'), icon: 'i-lucide-pencil', onSelect: () => openRename(theme) },
      { label: t('settings.appearance.duplicate'), icon: 'i-lucide-copy', onSelect: () => openDuplicate(theme.id, theme.name) },
      { label: t('settings.appearance.export'), icon: 'i-lucide-download', onSelect: () => exportTheme(theme) }
    ],
    [
      { label: t('settings.appearance.delete'), icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: () => askDelete(theme) }
    ]
  ]
}
</script>

<template>
  <SettingsAppearanceSection :title="$t('settings.appearance.themesTitle')" icon="i-lucide-swatch-book">
    <template #actions>
      <UButton
        icon="i-lucide-plus"
        :label="$t('settings.appearance.newTheme')"
        size="xs"
        color="neutral"
        variant="subtle"
        @click="openNew()"
      />
      <SettingsAppearanceThemeImportExport />
    </template>

    <div class="flex flex-col gap-3">
      <!-- Presets -->
      <div class="flex flex-col gap-0.5">
        <p class="px-1 pb-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
          {{ $t('settings.appearance.presets') }}
        </p>
        <div
          v-for="preset in presetLooks"
          :key="preset.id"
          class="flex items-center gap-1 rounded-md pl-1.5 pr-1 transition hover:bg-elevated/50"
          :class="isPresetActive(preset.id) ? 'bg-elevated/60' : ''"
        >
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left"
            :aria-pressed="isPresetActive(preset.id)"
            @click="applyPresetRow(preset.id)"
          >
            <SettingsAppearanceThemeSwatch :light="preset.themes.light" :dark="preset.themes.dark" />
            <span class="truncate text-sm text-default">{{ preset.label }}</span>
            <UIcon v-if="isPresetActive(preset.id)" name="i-lucide-check" class="size-4 shrink-0 text-primary" />
          </button>
          <UDropdownMenu :items="presetMenu(preset)" :content="{ align: 'end' }">
            <UButton
              icon="i-lucide-ellipsis-vertical"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              :aria-label="$t('settings.appearance.themeActions', { name: preset.label })"
            />
          </UDropdownMenu>
        </div>
      </div>

      <!-- My themes -->
      <div v-if="userThemes.length" class="flex flex-col gap-0.5">
        <p class="px-1 pb-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
          {{ $t('settings.appearance.myThemes') }}
        </p>
        <div
          v-for="theme in userThemes"
          :key="theme.id"
          class="flex items-center gap-1 rounded-md pl-1.5 pr-1 transition hover:bg-elevated/50"
          :class="isThemeActive(theme.id) ? 'bg-elevated/60' : ''"
        >
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left"
            :aria-pressed="isThemeActive(theme.id)"
            @click="applyUserTheme(theme.id)"
          >
            <SettingsAppearanceThemeSwatch :light="theme.prefs.themes.light" :dark="theme.prefs.themes.dark" />
            <span class="truncate text-sm text-default">{{ theme.name }}</span>
            <span
              v-if="isThemeActive(theme.id) && isEditingDirty"
              class="size-1.5 shrink-0 rounded-full bg-warning"
              :title="$t('settings.appearance.unsavedShort')"
            />
            <UIcon v-else-if="isThemeActive(theme.id)" name="i-lucide-check" class="size-4 shrink-0 text-primary" />
          </button>
          <UDropdownMenu :items="themeMenu(theme)" :content="{ align: 'end' }">
            <UButton
              icon="i-lucide-ellipsis-vertical"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              :aria-label="$t('settings.appearance.themeActions', { name: theme.name })"
            />
          </UDropdownMenu>
        </div>
      </div>

      <!-- Unsaved-changes banner for the theme under edit -->
      <div
        v-if="isEditingDirty && editingTheme"
        class="flex items-center justify-between gap-2 rounded-md border border-dashed border-default bg-elevated/40 px-2 py-1.5"
      >
        <span class="min-w-0 truncate text-xs text-muted">
          <i18n-t keypath="settings.appearance.unsavedChanges" tag="span">
            <template #name>
              <span class="font-medium text-default">{{ editingTheme.name }}</span>
            </template>
          </i18n-t>
        </span>
        <div class="flex shrink-0 gap-1">
          <UButton :label="$t('settings.appearance.saveChanges')" icon="i-lucide-save" size="xs" color="primary" @click="saveChanges()" />
          <UButton :label="$t('settings.appearance.revert')" size="xs" color="neutral" variant="ghost" @click="revertActiveTheme()" />
        </div>
      </div>

      <!-- Custom, unsaved look not tied to a theme -->
      <div
        v-else-if="showCustomHint"
        class="flex items-center justify-between gap-2 rounded-md border border-dashed border-default px-2 py-1.5"
      >
        <span class="min-w-0 truncate text-xs text-dimmed">{{ $t('settings.appearance.customUnsaved') }}</span>
        <UButton
          :label="$t('settings.appearance.saveAsNew')"
          icon="i-lucide-plus"
          size="xs"
          color="neutral"
          variant="subtle"
          class="shrink-0"
          @click="openNew()"
        />
      </div>
    </div>

    <!-- Name modal: New / Rename / Duplicate -->
    <UiModal v-model:open="nameModal.open" :title="nameModalTitle">
      <template #body>
        <form @submit.prevent="confirmName()">
          <UInput
            v-model="nameModal.value"
            autofocus
            size="sm"
            class="w-full"
            icon="i-lucide-tag"
            :placeholder="$t('settings.appearance.namePlaceholder')"
          />
        </form>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton :label="$t('settings.appearance.close')" color="neutral" variant="ghost" size="sm" @click="nameModal.open = false" />
          <UButton
            :label="$t('settings.appearance.save')"
            icon="i-lucide-check"
            color="primary"
            size="sm"
            :disabled="!nameModal.value.trim()"
            @click="confirmName()"
          />
        </div>
      </template>
    </UiModal>

    <!-- Delete confirmation -->
    <UiConfirmModal
      v-model:open="deleteOpen"
      :title="$t('settings.appearance.deleteThemeTitle')"
      :description="deleteTarget ? $t('settings.appearance.deleteThemeBody', { name: deleteTarget.name }) : ''"
      :confirm-label="$t('settings.appearance.delete')"
      @confirm="confirmDelete()"
    />
  </SettingsAppearanceSection>
</template>
