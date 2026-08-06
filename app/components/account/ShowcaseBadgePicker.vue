<script setup lang="ts">
// Profile-editor control: pick up to SHOWCASE_BADGES_MAX earned badges to pin
// on the public profile. Order is selection order; tap to toggle.
import {
  earnedShowcaseCandidates,
  refreshShowcaseFromSummary,
  SHOWCASE_BADGES_MAX,
  showcaseFromSummary,
  showcaseHexVariant,
  type ShowcaseBadge
} from '~/utils/profile/showcaseBadges'

const selected = defineModel<ShowcaseBadge[]>({ default: () => [] })

const { t } = useI18n({ useScope: 'global' })
const { openAccountTab } = useAccount()
const auth = useAuth()
const { summary, loading, load } = useReputation()

watch(
  () => [auth.isAuthenticated.value, auth.userId.value] as const,
  ([authed]) => {
    if (!import.meta.client) return
    if (authed) void load()
  },
  { immediate: true }
)

// Drop badges that are no longer earned; refresh tiers from the live summary.
watch(summary, (next) => {
  if (!next) return
  const refreshed = refreshShowcaseFromSummary(selected.value, next)
  if (JSON.stringify(refreshed) !== JSON.stringify(selected.value)) {
    selected.value = refreshed
  }
})

const candidates = computed(() => earnedShowcaseCandidates(summary.value))
const selectedIds = computed(() => new Set(selected.value.map((b) => b.id)))
const atCap = computed(() => selected.value.length >= SHOWCASE_BADGES_MAX)

function isSelected(id: string) {
  return selectedIds.value.has(id)
}

function toggle(id: string) {
  if (isSelected(id)) {
    selected.value = selected.value.filter((b) => b.id !== id)
    return
  }
  if (atCap.value) return
  const entry = showcaseFromSummary(summary.value, id)
  if (entry) selected.value = [...selected.value, entry]
}

function labelFor(id: string) {
  return t(`account.reputation.achievements.${id}.title`)
}

function openReputation() {
  openAccountTab('reputation')
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <p class="text-[11px] leading-snug text-dimmed">
      {{ t('account.profile.showcase.hint', { max: SHOWCASE_BADGES_MAX }) }}
    </p>

    <div v-if="loading && !summary" class="flex flex-wrap gap-1.5">
      <USkeleton v-for="n in 4" :key="n" class="size-11 rounded-md" />
    </div>

    <div
      v-else-if="!candidates.length"
      class="rounded-md border border-dashed border-default px-3 py-3 text-center"
    >
      <p class="text-xs text-muted">{{ t('account.profile.showcase.empty') }}</p>
      <UButton
        class="mt-2"
        size="xs"
        color="neutral"
        variant="soft"
        icon="i-lucide-award"
        :label="t('account.profile.showcase.openReputation')"
        @click="openReputation"
      />
    </div>

    <template v-else>
      <!-- Selected order preview -->
      <div
        v-if="selected.length"
        class="flex flex-wrap items-center gap-1.5 rounded-md bg-elevated/50 px-2 py-1.5"
      >
        <span class="text-[10px] font-medium uppercase tracking-wide text-dimmed">
          {{ t('account.profile.showcase.showing', { n: selected.length, max: SHOWCASE_BADGES_MAX }) }}
        </span>
        <AccountReputationHex
          v-for="badge in selected"
          :key="`sel-${badge.id}`"
          :icon="candidates.find((c) => c.id === badge.id)?.icon ?? 'i-lucide-award'"
          :variant="showcaseHexVariant(badge)"
          size="sm"
        />
      </div>

      <div
        class="@container/picker grid grid-cols-3 gap-1.5 @xs/picker:grid-cols-4"
        role="listbox"
        :aria-label="t('account.profile.showcase.label')"
        aria-multiselectable="true"
      >
        <button
          v-for="badge in candidates"
          :key="badge.id"
          type="button"
          role="option"
          class="flex flex-col items-center gap-1 rounded-md border px-1.5 py-2 text-center transition"
          :class="isSelected(badge.id)
            ? 'border-primary/50 bg-primary/10'
            : atCap ? 'border-transparent opacity-50' : 'border-transparent hover:bg-elevated'"
          :aria-selected="isSelected(badge.id)"
          :aria-label="labelFor(badge.id)"
          :disabled="atCap && !isSelected(badge.id)"
          @click="toggle(badge.id)"
        >
          <AccountReputationHex
            :icon="badge.icon"
            :variant="showcaseHexVariant(badge)"
            size="md"
          />
          <span class="line-clamp-2 w-full text-[10px] leading-tight text-muted">
            {{ labelFor(badge.id) }}
          </span>
        </button>
      </div>
    </template>
  </div>
</template>
