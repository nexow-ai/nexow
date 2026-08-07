<script setup lang="ts">
// The theme library: built-in starting points (presets) + the user's themes
// (capped at MAX_THEMES), each with a live preview swatch, an active marker and
// per-theme actions. Selecting a theme APPLIES it — selection and "theme under
// edit" are the same thing — so switching away from unsaved edits asks first
// (save / discard / cancel). Creating a theme snapshots the current look.
import { useAppearance, canonicalLook, requiredTier, type UserTheme } from '~/composables/settings/useAppearance'
import { TIER_LOOKS } from '~/themes/tiers'
import { MAX_THEMES } from '~/themes/contract'
import { PRESETS, applyPreset, exportAppearance } from '~/utils/appearance/appearancePresets'
import { themeAssetPayload } from '~/marketplace/themeAssets'
import type { ShareMeta } from '~/composables/marketplace/useShareDialog'
import { notify } from '~/utils/notify'

const {
  prefs, isDefault, userThemes, editingThemeId, editingTheme, isEditingDirty,
  applyUserTheme, addUserTheme, updateUserTheme, renameUserTheme,
  duplicateUserTheme, deleteUserTheme, revertActiveTheme, patchUserTheme
} = useAppearance()
const { t } = useI18n()

const atCap = computed(() => userThemes.value.length >= MAX_THEMES)

// A saved theme can ask for more than the account currently has — it was authored
// on a higher plan, installed from the marketplace, or the subscription lapsed.
// The look is kept verbatim either way (gating is render-time), so the row says
// which plan brings it back rather than pretending the theme changed.
const { has, promptUpgrade } = usePremiumUi()
function themeTier(theme: UserTheme) {
  const needed = requiredTier(theme.prefs)
  if (needed === 'free' || has(needed)) return null
  return { tier: needed, accent: TIER_LOOKS[needed].accent }
}

// Presets resolve over the defaults (applyPreset), so the swatch previews
// exactly what applying one produces.
const presetLooks = computed(() =>
  PRESETS.map(p => ({ id: p.id, label: p.label, themes: applyPreset(p.id).themes }))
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
function presetMenu(preset: { id: string, label: string }) {
  return [[{
    label: t('themes.customize'),
    icon: 'i-lucide-copy',
    onSelect: () => openDuplicate(preset.id, preset.label)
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
  <div class="flex flex-col gap-3 p-2">
    <!-- Starting points (built-in presets) -->
    <div class="flex flex-col gap-0.5">
      <p class="px-1 pb-0.5 text-[10px] font-medium uppercase tracking-wide text-dimmed">
        {{ t('themes.startingPoints') }}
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
          <ThemesThemeSwatch :light="preset.themes.light" :dark="preset.themes.dark" />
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
            :aria-label="t('themes.themeActions', { name: preset.label })"
          />
        </UDropdownMenu>
      </div>
    </div>

    <!-- My themes -->
    <div class="flex flex-col gap-0.5">
      <div class="flex items-center justify-between gap-2 px-1 pb-0.5">
        <p class="text-[10px] font-medium uppercase tracking-wide text-dimmed">
          {{ t('themes.myThemes') }}
          <span class="ml-1 normal-case tracking-normal">{{ t('themes.cap', { n: userThemes.length, max: MAX_THEMES }) }}</span>
        </p>
        <div class="flex items-center gap-1">
          <ThemesThemeImportExport />
          <UTooltip :text="atCap ? t('themes.capReachedHint', { max: MAX_THEMES }) : t('themes.newTheme')">
            <UButton
              icon="i-lucide-plus"
              size="xs"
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
      <p v-if="!userThemes.length" class="px-1.5 py-1 text-xs text-dimmed">
        {{ t('themes.empty.subtitle') }}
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
          @click="selectTheme(theme.id)"
        >
          <ThemesThemeSwatch :light="theme.prefs.themes.light" :dark="theme.prefs.themes.dark" />
          <span class="truncate text-sm text-default">{{ theme.name }}</span>
          <UTooltip v-if="theme.isShared" :text="t('themes.shared')">
            <span class="size-1.5 shrink-0 rounded-full bg-primary" />
          </UTooltip>
          <UTooltip v-if="isThemeActive(theme.id) && isEditingDirty" :text="t('themes.unsavedShort')">
            <span
              class="size-1.5 shrink-0 rounded-full bg-warning"
            />
          </UTooltip>
          <UIcon v-else-if="isThemeActive(theme.id)" name="i-lucide-check" class="size-4 shrink-0 text-primary" />
        </button>
        <UTooltip
          v-if="themeTier(theme)"
          :text="t('themes.needsTier', { tier: t(`themes.editor.tier.${themeTier(theme)!.tier}`) })"
        >
          <button
            type="button"
            class="theme-tier-badge"
            :style="{ '--tier': themeTier(theme)!.accent }"
            :aria-label="t('themes.needsTier', { tier: t(`themes.editor.tier.${themeTier(theme)!.tier}`) })"
            @click.stop="promptUpgrade()"
          >
            <ThemesTierMark :tier="themeTier(theme)!.tier" :size="10" :animated="false" />
          </button>
        </UTooltip>
        <UDropdownMenu :items="themeMenu(theme)" :content="{ align: 'end' }">
          <UButton
            icon="i-lucide-ellipsis-vertical"
            size="xs"
            color="neutral"
            variant="ghost"
            square
            :aria-label="t('themes.themeActions', { name: theme.name })"
          />
        </UDropdownMenu>
      </div>

      <!-- Custom, unsaved look not tied to a theme -->
      <div
        v-if="showCustomHint"
        class="mt-1 flex items-center justify-between gap-2 rounded-md border border-dashed border-default px-2 py-1.5"
      >
        <span class="min-w-0 truncate text-xs text-dimmed">{{ t('themes.customUnsaved') }}</span>
        <UButton
          :label="t('themes.saveAsNew')"
          icon="i-lucide-plus"
          size="xs"
          color="neutral"
          variant="subtle"
          class="shrink-0"
          :disabled="atCap"
          @click="openNew()"
        />
      </div>
    </div>

    <!-- Name modal: New / Rename / Duplicate / preset fork -->
    <UiModal v-model:open="nameModal.open" :title="nameModalTitle">
      <template #body>
        <form @submit.prevent="confirmName()">
          <UInput
            v-model="nameModal.value"
            autofocus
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
/* The "needs a plan" marker on a saved theme row: quiet (the theme still applies,
   it just renders folded back), but its own tier's colour so it matches the gate
   the user will land on. */
.theme-tier-badge {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 1.125rem;
  height: 1.125rem;
  border-radius: 999px;
  background: color-mix(in oklch, var(--tier) 14%, transparent);
  border: 1px solid color-mix(in oklch, var(--tier) 34%, transparent);
  transition: background-color 0.15s;
}
.theme-tier-badge:hover {
  background: color-mix(in oklch, var(--tier) 28%, transparent);
}
</style>
