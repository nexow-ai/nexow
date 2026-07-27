<script setup lang="ts">
// The Discover feed's scope pill: everyone / contacts (mutual follows) /
// following. Signed-in only — callers hide it for anonymous viewers.
import type { FeedScope } from '~/composables/community/useCommunityFeed'

defineProps<{ modelValue: FeedScope }>()
const emit = defineEmits<{ 'update:modelValue': [value: FeedScope] }>()

const { t } = useI18n({ useScope: 'global' })

const SCOPES = [
  { value: 'discover', icon: 'i-lucide-globe', labelKey: 'community.feed.scopeEveryone' },
  { value: 'contacts', icon: 'i-lucide-users', labelKey: 'community.tabs.contacts' },
  { value: 'following', icon: 'i-lucide-orbit', labelKey: 'community.tabs.following' }
] as const satisfies readonly { value: FeedScope, icon: string, labelKey: string }[]
</script>

<template>
  <div
    class="flex shrink-0 justify-center px-3 pt-2"
    role="group"
    :aria-label="t('community.feed.scopeLabel')"
  >
    <div class="flex items-center gap-0.5 rounded-full bg-elevated/50 p-0.5 ring-1 ring-inset ring-default">
      <button
        v-for="s in SCOPES"
        :key="s.value"
        type="button"
        class="flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        :class="modelValue === s.value
          ? 'bg-default text-highlighted shadow-xs'
          : 'text-muted hover:text-highlighted'"
        :aria-pressed="modelValue === s.value"
        @click="emit('update:modelValue', s.value)"
      >
        <UIcon :name="s.icon" class="size-3.5 shrink-0" />
        <span>{{ t(s.labelKey) }}</span>
      </button>
    </div>
  </div>
</template>
