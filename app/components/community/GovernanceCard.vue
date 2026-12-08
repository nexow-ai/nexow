<script setup lang="ts">
// The way into the Nexow DAO from the Community's Home. The DAO is not one of the
// community's five places — it is where the platform is steered, not where people
// talk — so it is a card (and, `compact`, one line at the foot of the wide panel's
// list) rather than a tab. Account → Reputation carries the same door.
defineProps<{
  /** One line: an icon, the name, a chevron. */
  compact?: boolean
}>()
const emit = defineEmits<{ open: [] }>()
const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <button
    v-if="compact"
    type="button"
    class="flex h-9 w-full shrink-0 items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium text-muted outline-none transition-colors hover:bg-elevated hover:text-highlighted focus-visible:ring-2 focus-visible:ring-primary"
    data-testid="community-governance"
    @click="emit('open')"
  >
    <UIcon name="i-lucide-landmark" class="size-4 shrink-0" />
    <span class="min-w-0 flex-1 truncate">{{ t('community.governance.title') }}</span>
    <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 text-dimmed" />
  </button>
  <div
    v-else
    class="flex flex-wrap items-center gap-3 rounded-2xl border border-default bg-elevated/40 p-3"
    data-testid="community-governance"
  >
    <span class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
      <UIcon name="i-lucide-landmark" class="size-5" />
    </span>
    <div class="min-w-0 flex-1 basis-40">
      <p class="text-sm font-semibold text-highlighted">{{ t('community.governance.title') }}</p>
      <p class="text-xs leading-5 text-muted">{{ t('community.governance.body') }}</p>
    </div>
    <UButton
      :label="t('community.governance.open')"
      trailing-icon="i-lucide-arrow-right"
      color="neutral"
      variant="subtle"
      size="xs"
      class="shrink-0"
      @click="emit('open')"
    />
  </div>
</template>
