<script setup lang="ts">
// Profile theme picker: built-in presets plus the user's own themes. Emits a
// ProfileThemeSelection — presets carry their id (back-compat column) AND a
// resolved snapshot; user themes carry a canonical snapshot only, frozen at
// save time (later edits to the source theme don't retro-change the profile).
// Uses the same template gallery + card grid as Settings → Themes. Anything the
// account can't render — a premium template, or a saved theme authored on a
// higher plan / installed / kept through a lapsed subscription — is locked here
// (its card opens the upgrade): a profile override is shown to every visitor
// UNGATED, so letting it through would hand out the paid look for free.
import type { ThemeGridItem } from '~/themes/themeCard'
import { TIER_LOOKS } from '~/themes/tiers'
import type { AppearanceTier } from '~/billing/entitlements'
import {
  useAppearance, canonicalLook, sanitizePrefs, sameLook, requiredTier,
  type UserTheme
} from '~/composables/settings/useAppearance'
import { applyPreset, presetLooks } from '~/utils/appearance/appearancePresets'
import { resolveProfileThemePreset, type ProfileThemeSelection } from '~/utils/profile/theme'

const model = defineModel<ProfileThemeSelection>({ required: true })

const { userThemes } = useAppearance()
const { t } = useI18n({ useScope: 'global' })
const { has, promptUpgrade } = usePremiumUi()

// A preset is highlighted when explicitly chosen — or as the resolved default
// when the profile has neither a preset nor a snapshot (legacy rows).
const selectedPresetId = computed(() => {
  if (model.value.preset) return resolveProfileThemePreset(model.value.preset)
  return model.value.snapshot ? null : resolveProfileThemePreset(null)
})

// A user theme is highlighted when the stored snapshot still IS that theme's
// look (sameLook) — a frozen snapshot of a since-edited theme matches nothing.
const selectedUserThemeId = computed(() => {
  if (model.value.preset || !model.value.snapshot) return null
  const snap = sanitizePrefs(model.value.snapshot)
  return userThemes.value.find(th => sameLook(snap, th.prefs))?.id ?? null
})

function pickPreset(id: string) {
  model.value = { preset: id, snapshot: canonicalLook(applyPreset(id)) }
}

function pickUserTheme(theme: UserTheme) {
  model.value = { preset: null, snapshot: canonicalLook(theme.prefs) }
}

function onSelect(id: string) {
  const theme = userThemes.value.find(th => th.id === id)
  if (theme) pickUserTheme(theme)
  else pickPreset(id)
}

/** The locking upgrade marker for a look this account can't render, else null. */
function lockFor(tier: AppearanceTier): ThemeGridItem['tier'] {
  if (tier === 'free' || has(tier)) return null
  return {
    accent: TIER_LOOKS[tier].accent,
    mark: tier,
    label: t('themes.unlockWith', { tier: t(`themes.editor.tier.${tier}`) }),
    onClick: () => promptUpgrade(),
    locks: true
  }
}

const presetItems = computed<ThemeGridItem[]>(() =>
  presetLooks().map(look => ({
    id: look.id,
    label: look.label,
    prefs: look.prefs,
    collection: look.collection,
    selected: selectedPresetId.value === look.id,
    tier: lockFor(look.tier)
  }))
)

const userThemeItems = computed<ThemeGridItem[]>(() =>
  userThemes.value.map(theme => ({
    id: theme.id,
    label: theme.name,
    prefs: theme.prefs,
    tier: lockFor(requiredTier(theme.prefs)),
    selected: selectedUserThemeId.value === theme.id
  }))
)
</script>

<template>
  <div class="flex flex-col gap-2">
    <ThemesPresetGallery :items="presetItems" @select="onSelect" />

    <template v-if="userThemes.length">
      <p class="text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ t('themes.myThemes') }}</p>
      <ThemesThemeGrid :items="userThemeItems" @select="onSelect" />
    </template>
  </div>
</template>
