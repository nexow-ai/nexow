<script setup lang="ts">
// Confirmation chips under a draft input: one pill per @mention that resolved
// to a real profile (avatar + bold handle + check). This is the "your mention
// registered and will notify them" signal — unresolved @tokens get no chip.
import type { MentionSuggestion } from '~/composables/community/useMentionSuggestions'

defineProps<{ profiles: MentionSuggestion[] }>()

const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <div class="mt-1.5 flex flex-wrap gap-1">
    <UTooltip
      v-for="profile in profiles"
      :key="profile.id"
      :text="t('community.compose.mentionConfirmed', { name: profile.username ?? '' })"
    >
      <span
        class="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 py-0.5 pl-0.5 pr-1.5 text-[11px] text-primary"
      >
        <UAvatar :src="profile.avatar_url ?? undefined" :alt="profile.username ?? ''" size="3xs" />
        <span class="font-semibold">@{{ profile.username }}</span>
        <UIcon name="i-lucide-check" class="size-3" />
      </span>
    </UTooltip>
  </div>
</template>
