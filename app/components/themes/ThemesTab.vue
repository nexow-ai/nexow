<script setup lang="ts">
// Settings → Themes: the home of the app's full appearance configuration — the
// library (starting-point presets + up to MAX_THEMES user themes, one synced
// localStorage key each) and the full theme editor. Selecting a theme applies it
// live; edits mutate the live prefs and surface a Save / Revert bar until written
// back.
//
// This was the body of a top-level Themes panel until 2026-11-01, when it folded
// into Settings to thin the header strip. Its old "Discover" tab was only a
// pointer to the marketplace's Themes shelf, so it became a title-bar button in
// SettingsPanel rather than a second row of tabs here.
//
// LAYOUT. A full-height column of its own: one scroller, and the Save / Revert bar
// pinned under it — Settings hands this tab the height (no shared scroller) so the
// bar cannot scroll away from the edit it is about.
const { t } = useI18n({ useScope: 'global' })

const {
  prefs, editingTheme, isEditingDirty,
  updateUserTheme, revertActiveTheme, patchUserTheme,
} = useAppearance()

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
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <!-- Library + metadata + the full appearance editor -->
    <div class="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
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

    <!-- Save / Revert bar for unsaved edits to the theme under edit -->
    <div
      v-if="isEditingDirty && editingTheme"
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
</template>
