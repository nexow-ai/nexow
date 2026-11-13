<script setup lang="ts">
// The theme library: the user's themes (capped at MAX_THEMES) first, then the
// built-in templates in a shelved gallery — every one a ThemeCard painted in its
// own colours. Selecting a theme APPLIES it — selection and "theme under edit"
// are the same thing — so switching away from unsaved edits asks first (save /
// discard / cancel). Creating a theme snapshots the current look.
//
// Premium templates the account can't render are LOCKED: the card still paints
// the full look, but picking it opens the plans upgrade rather than applying a
// folded-back version of it.
import { useAppearance, canonicalLook, requiredTier, type UserTheme } from '~/composables/settings/useAppearance'
import { TIER_LOOKS } from '~/themes/tiers'
import { MAX_THEMES } from '~/themes/contract'
import { PRESETS, applyPreset, exportAppearance, presetLooks, type PresetLook } from '~/utils/appearance/appearancePresets'
import { themeAssetPayload } from '~/marketplace/themeAssets'
import type { ShareMeta } from '~/composables/marketplace/useShareDialog'
import type { ThemeGridItem } from '~/themes/themeCard'
import { notify } from '~/utils/notify'
import { selectRenameField } from '~/composables/ui-chrome/useInlineRename'

const {
  prefs, isDefault, userThemes, editingThemeId, editingTheme, isEditingDirty, activeKey,
  applyUserTheme, addUserTheme, updateUserTheme, renameUserTheme,
  duplicateUserTheme, deleteUserTheme, revertActiveTheme, patchUserTheme
} = useAppearance()
const { t } = useI18n({ useScope: 'global' })

// Fold away like the editor preview so the colour editor gets the panel height.
const libraryOpen = ref(true)

const atCap = computed(() => userThemes.value.length >= MAX_THEMES)

// A saved theme can ask for more than the account currently has — it was authored
// on a higher plan, installed from the marketplace, or the subscription lapsed.
// The look is kept verbatim either way (gating is render-time), so the cell says
// which plan brings it back rather than pretending the theme changed.
const { has, promptUpgrade } = usePremiumUi()
function themeTier(theme: UserTheme) {
  const needed = requiredTier(theme.prefs)
  if (needed === 'free' || has(needed)) return null
  return { tier: needed, accent: TIER_LOOKS[needed].accent }
}

// Presets resolve over the defaults (applyPreset, memoised in presetLooks), so
// each card previews exactly what applying it produces.
const looks = presetLooks()

/** A premium template this account can't render yet. */
function presetLocked(look: PresetLook) {
  return look.tier !== 'free' && !has(look.tier)
}

const presetItems = computed<ThemeGridItem[]>(() =>
  looks.map((look) => {
    const locked = presetLocked(look)
    return {
      id: look.id,
      label: look.label,
      prefs: look.prefs,
      collection: look.collection,
      selected: isPresetActive(look.id),
      tier: locked
        ? {
            accent: TIER_LOOKS[look.tier].accent,
            mark: look.tier,
            label: t('themes.unlockWith', { tier: t(`themes.editor.tier.${look.tier}`) }),
            onClick: () => promptUpgrade(),
            locks: true
          }
        : null,
      menu: presetMenu(look, locked)
    }
  })
)

const userThemeItems = computed<ThemeGridItem[]>(() =>
  userThemes.value.map((theme) => {
    const tier = themeTier(theme)
    return {
      id: theme.id,
      label: theme.name,
      // The theme under edit shows the LIVE look, so its card follows the editor.
      prefs: isThemeActive(theme.id) ? prefs.value : theme.prefs,
      selected: isThemeActive(theme.id),
      shared: theme.isShared,
      dirty: isThemeActive(theme.id) && isEditingDirty.value,
      tier: tier
        ? {
            accent: tier.accent,
            mark: tier.tier,
            label: t('themes.needsTier', { tier: t(`themes.editor.tier.${tier.tier}`) }),
            onClick: () => promptUpgrade()
          }
        : null,
      menu: themeMenu(theme)
    }
  })
)

const activeLibrarySwatch = computed(() => {
  if (editingTheme.value) {
    return {
      light: editingTheme.value.prefs.themes.light,
      dark: editingTheme.value.prefs.themes.dark
    }
  }
  const preset = looks.find(p => isPresetActive(p.id))
  if (preset) return { light: preset.prefs.themes.light, dark: preset.prefs.themes.dark }
  return null
})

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
const customItem = computed<ThemeGridItem>(() => ({
  id: '__custom',
  label: t('themes.customUnsaved'),
  prefs: prefs.value,
  selected: true,
  menu: [[{ label: t('themes.saveAsNew'), icon: 'i-lucide-plus', onSelect: () => openNew() }]]
}))

function capToast() {
  notify({ level: 'warn', title: t('themes.capReached'), description: t('themes.capReachedHint', { max: MAX_THEMES }) })
}

// --- unsaved-changes guard: switching the applied look while dirty asks first ---
const unsaved = reactive({ open: false, action: null as null | (() => void) })
function guarded(action: () => void) {
  if (isEditingDirty.value && editingTheme.value) {
    unsaved.action = action
    unsaved.open = true
  } else {
    action()
  }
}
function runPending(after: () => void) {
  const run = unsaved.action
  unsaved.action = null
  unsaved.open = false
  after()
  run?.()
}
function unsavedSave() {
  runPending(() => { if (editingTheme.value) updateUserTheme(editingTheme.value.id, prefs.value) })
}
function unsavedDiscard() {
  runPending(() => revertActiveTheme())
}

function applyPresetRow(id: string) {
  guarded(() => {
    // A preset is a look, not a mode — resolve it over the defaults (so earlier
    // customizations don't bleed through) but keep the current light/dark mode.
    const next = applyPreset(id)
    next.mode = prefs.value.mode
    prefs.value = next
    editingThemeId.value = null
  })
}
function selectTheme(id: string) {
  if (isThemeActive(id)) return
  guarded(() => applyUserTheme(id))
}

// --- naming modal (shared by New / Rename / Duplicate / preset fork) ---
const nameModal = reactive({ open: false, mode: 'new' as 'new' | 'rename' | 'duplicate', targetId: '', value: '' })
const nameModalTitle = computed(() => ({
  new: t('themes.newTheme'),
  rename: t('themes.rename'),
  duplicate: t('themes.duplicate')
}[nameModal.mode]))

function openNew() {
  if (atCap.value) return capToast()
  nameModal.mode = 'new'
  nameModal.targetId = ''
  nameModal.value = ''
  nameModal.open = true
}
function openRename(theme: UserTheme) {
  nameModal.mode = 'rename'
  nameModal.targetId = theme.id
  nameModal.value = theme.name
  nameModal.open = true
}
// `id` may be a preset id or a user theme id; the confirm handler resolves which.
function openDuplicate(id: string, baseName: string) {
  if (atCap.value) return capToast()
  nameModal.mode = 'duplicate'
  nameModal.targetId = id
  nameModal.value = t('themes.duplicateSuffix', { name: baseName })
  nameModal.open = true
}
function confirmName() {
  const name = nameModal.value.trim()
  if (!name) return
  if (nameModal.mode === 'new') {
    // Snapshot of the current look — applying it doesn't change what's on screen.
    const added = addUserTheme(name, prefs.value)
    if (!added) return capToast()
    applyUserTheme(added.id)
  }
  else if (nameModal.mode === 'rename') {
    renameUserTheme(nameModal.targetId, name)
  }
  else if (PRESETS.some(p => p.id === nameModal.targetId)) {
    // Fork a built-in preset into an editable saved theme. Created, not applied —
    // auto-applying would clobber unsaved edits without asking.
    if (!addUserTheme(name, applyPreset(nameModal.targetId))) return capToast()
  }
  else if (!duplicateUserTheme(nameModal.targetId, name)) {
    return capToast()
  }
  nameModal.open = false
}

// --- per-theme export (direct JSON download of the saved snapshot) ---
function exportTheme(theme: UserTheme) {
  const safe = theme.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'nexow-theme'
  const url = URL.createObjectURL(new Blob([exportAppearance(canonicalLook(theme.prefs))], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${safe}.json`
  a.click()
  URL.revokeObjectURL(url)
}

// --- share to the marketplace ---
// Themes go through the SAME share dialog as widgets, screens, workspaces, bots
// and agents, into the same catalogue and the same lineage — which is also what
// lets a theme carry a USDC price. The look travels; a browsing card only ever
// sees the four-colour swatch until it is free or bought.
const { publish, publishing } = useAssetPublish()
const { savedWallet, requireAccount } = useShareDialog()

const shareTarget = ref<UserTheme | null>(null)
const shareOpen = ref(false)

function openShare(theme: UserTheme) {
  if (!requireAccount()) return
  shareTarget.value = theme
  shareOpen.value = true
}

async function onShare(meta: ShareMeta) {
  const theme = shareTarget.value
  if (!theme) return
  const payload = themeAssetPayload(theme)
  if (!payload) {
    notify({ level: 'error', title: t('marketplace.publish.failed') })
    return
  }
  const { result, error } = await publish({
    kind: 'theme',
    payload,
    description: meta.description,
    category: meta.category,
    subcategory: meta.subcategory,
    tags: meta.tags,
    listInMarketplace: true,
    shareToFeed: false,
    priceUsdc: meta.priceUsdc,
    sellerWallet: meta.sellerWallet,
    media: meta.media,
    royaltyBps: meta.royaltyBps
  })
  if (error || !result) {
    notify({
      level: 'error',
      title: t(`marketplace.publish.error.${error ?? 'failed'}`, t('marketplace.publish.failed'))
    })
    return
  }
  // Mark it shared so the list shows the dot and the menu offers "Share update".
  patchUserTheme(theme.id, { isShared: true })
  shareOpen.value = false
  notify({
    level: 'success',
    title: t('themes.published'),
    description: t('themes.publishedDescription', { name: theme.name })
  })
}

// --- delete confirmation ---
const deleteTarget = ref<UserTheme | null>(null)
const deleteOpen = ref(false)
function askDelete(theme: UserTheme) {
  deleteTarget.value = theme
  deleteOpen.value = true
}
function confirmDelete() {
  if (deleteTarget.value) deleteUserTheme(deleteTarget.value.id)
  deleteTarget.value = null
}

// --- kebab menus ---
function presetMenu(look: PresetLook, locked: boolean) {
  if (locked) {
    return [[{
      label: t('themes.unlockWith', { tier: t(`themes.editor.tier.${look.tier}`) }),
      icon: 'i-lucide-sparkles',
      onSelect: () => promptUpgrade()
    }]]
  }
  return [[{
    label: t('themes.customize'),
    icon: 'i-lucide-copy',
    onSelect: () => openDuplicate(look.id, look.label)
  }]]
}
function themeMenu(theme: UserTheme) {
  const actions = [
    { label: t('themes.rename'), icon: 'i-lucide-pencil', onSelect: () => openRename(theme) },
    { label: t('themes.duplicate'), icon: 'i-lucide-copy', onSelect: () => openDuplicate(theme.id, theme.name) },
    { label: t('themes.export'), icon: 'i-lucide-download', onSelect: () => exportTheme(theme) }
  ]
  actions.push({
    label: theme.isShared ? t('themes.shareUpdate') : t('themes.publish'),
    icon: 'i-lucide-share-2',
    onSelect: () => openShare(theme)
  })
  return [
    actions,
    [
      { label: t('themes.delete'), icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: () => askDelete(theme) }
    ]
  ]
}
</script>

<template>
  <div class="flex flex-col gap-2 p-2">
    <div class="flex items-center justify-between gap-2 px-1">
      <button
        type="button"
        class="flex min-w-0 items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-dimmed transition hover:text-muted"
        :aria-expanded="libraryOpen"
        :aria-label="libraryOpen ? t('themes.libraryCollapse') : t('themes.libraryExpand')"
        @click="libraryOpen = !libraryOpen"
      >
        <UIcon :name="libraryOpen ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3 shrink-0" />
        <span>{{ t('themes.library') }}</span>
        <ThemesThemeSwatch
          v-if="!libraryOpen && activeLibrarySwatch"
          :light="activeLibrarySwatch.light"
          :dark="activeLibrarySwatch.dark"
          size="sm"
        />
        <span v-if="!libraryOpen" class="truncate normal-case tracking-normal text-muted">
          {{ editingTheme?.name
            || looks.find(p => isPresetActive(p.id))?.label
            || t('themes.customUnsaved') }}
        </span>
      </button>
      <div class="flex items-center gap-1">
        <ThemesThemeImportExport />
        <!-- Collapsed only: open, the dashed New theme card does this job. -->
        <UTooltip v-if="!libraryOpen" :text="atCap ? t('themes.capReachedHint', { max: MAX_THEMES }) : t('themes.newTheme')">
          <UButton
            icon="i-lucide-plus"
            size="3xs"
            color="neutral"
            variant="subtle"
            square
            :disabled="atCap"
            :aria-label="t('themes.newTheme')"
            @click="openNew()"
          />
        </UTooltip>
      </div>
    </div>

    <div v-if="libraryOpen" class="flex flex-col gap-4">
      <!-- My themes — first: they're yours, and there are at most MAX_THEMES. -->
      <section class="flex flex-col gap-1.5">
        <p class="px-1 text-[10px] font-medium uppercase tracking-wide text-dimmed">
          {{ t('themes.myThemes') }}
          <span class="ml-1 normal-case tracking-normal">{{ t('themes.cap', { n: userThemes.length, max: MAX_THEMES }) }}</span>
        </p>
        <p v-if="!userThemes.length" class="px-1 text-xs text-dimmed">
          {{ t('themes.empty.subtitle') }}
        </p>
        <ThemesThemeGrid :items="userThemeItems" @select="selectTheme">
          <template #after>
            <!-- The live look when it isn't a saved theme or a template: shown as
                 its own card so "save this" has something to point at. -->
            <ThemesThemeCard
              v-if="showCustomHint"
              :item="customItem"
              :mode="activeKey"
              @select="openNew()"
            />
            <button
              type="button"
              class="new-card"
              :disabled="atCap"
              :aria-label="t('themes.newTheme')"
              :title="atCap ? t('themes.capReachedHint', { max: MAX_THEMES }) : undefined"
              @click="openNew()"
            >
              <span class="new-card__plus">
                <UIcon name="i-lucide-plus" class="size-4" />
              </span>
              <span class="text-[11px] font-medium text-default">{{ t('themes.newTheme') }}</span>
              <span class="text-[10px] text-dimmed">{{ t('themes.cap', { n: userThemes.length, max: MAX_THEMES }) }}</span>
            </button>
          </template>
        </ThemesThemeGrid>
      </section>

      <!-- Templates: built-in looks, shelved -->
      <section class="flex flex-col gap-1.5">
        <p class="px-1 text-[10px] font-medium uppercase tracking-wide text-dimmed">
          {{ t('themes.templates') }}
        </p>
        <ThemesPresetGallery :items="presetItems" @select="applyPresetRow" />
      </section>
    </div>

    <!-- Name modal: New / Rename / Duplicate / preset fork -->
    <UiModal v-model:open="nameModal.open" :title="nameModalTitle" :content="{ onOpenAutoFocus: selectRenameField }">
      <template #body>
        <form @submit.prevent="confirmName()">
          <UInput
            v-model="nameModal.value"
            data-rename-field
            size="sm"
            class="w-full"
            icon="i-lucide-tag"
            :placeholder="t('themes.namePlaceholder')"
          />
        </form>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton :label="t('themes.io.close')" color="neutral" variant="ghost" size="sm" @click="nameModal.open = false" />
          <UButton
            :label="t('themes.io.save')"
            icon="i-lucide-check"
            color="primary"
            size="sm"
            :disabled="!nameModal.value.trim()"
            @click="confirmName()"
          />
        </div>
      </template>
    </UiModal>

    <!-- Unsaved-changes guard: save / discard / cancel before switching -->
    <UiModal v-model:open="unsaved.open" :title="t('themes.unsaved.title')">
      <template #body>
        <p class="text-sm text-muted">
          {{ t('themes.unsaved.body', { name: editingTheme?.name ?? '' }) }}
        </p>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-between gap-2">
          <UButton
            :label="t('themes.unsaved.discard')"
            color="error"
            variant="ghost"
            size="sm"
            @click="unsavedDiscard()"
          />
          <div class="flex gap-2">
            <UButton
              :label="t('themes.unsaved.cancel')"
              color="neutral"
              variant="ghost"
              size="sm"
              @click="unsaved.open = false; unsaved.action = null"
            />
            <UButton
              :label="t('themes.unsaved.saveContinue')"
              icon="i-lucide-save"
              color="primary"
              size="sm"
              @click="unsavedSave()"
            />
          </div>
        </div>
      </template>
    </UiModal>

    <!-- Delete confirmation -->
    <UiConfirmModal
      v-model:open="deleteOpen"
      :title="t('themes.deleteConfirm', { name: deleteTarget?.name || '' })"
      :description="deleteTarget ? t('themes.deleteConfirmDescription') : ''"
      :confirm-label="t('themes.delete')"
      @confirm="confirmDelete()"
    />

    <!-- Share a theme: the same dialog every other shareable thing uses, so a
         theme can be listed free or priced in USDC like anything else. -->
    <MarketplaceShareAssetModal
      v-model:open="shareOpen"
      kind="theme"
      :title="shareTarget?.name ?? ''"
      :widget-count="0"
      :summary="t('themes.shareSummary')"
      :description="shareTarget?.description ?? ''"
      category="other"
      :saved-wallet="savedWallet"
      :publishing="publishing"
      @publish="onShare"
    />
  </div>
</template>

<style scoped>
/* The "New theme" tile: same footprint as a card, dashed like an empty slot. */
.new-card {
  display: flex;
  min-height: 5.25rem;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
  border-radius: 0.625rem;
  border: 1px dashed var(--ui-border-accented);
  color: var(--ui-text-muted);
  transition: border-color 0.15s, background-color 0.15s;
  cursor: pointer;
}
.new-card:hover:not(:disabled) {
  border-color: var(--ui-primary);
  background: color-mix(in srgb, var(--ui-primary) 5%, transparent);
}
.new-card:focus-visible {
  outline: 2px solid var(--ui-primary);
  outline-offset: 2px;
}
.new-card:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.new-card__plus {
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: 999px;
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}
</style>
