<script setup lang="ts">
// The post / asset modals' comments column (CommunityPostAssetModal, MarketplaceAssetPage):
// the post's thread BESIDE the asset on a wide screen (lg+), UNDER it on a narrow one.
// Beside, the column is as tall as the modal: the thread scrolls inside it and the
// composer stays pinned at its bottom (CommunityComments' rail layout). Under, it simply
// follows the post and the overlay scrolls.
defineProps<{
  postId: string
  /** The post's comment count, when the host knows it. */
  count?: number | null
}>()

const { t } = useI18n({ useScope: 'global' })
const thread = ref<{ focusComposer: () => void } | null>(null)

/** The host's comment button lands in the composer (focusing it scrolls it into view
 *  when the column sits under the post). */
function focusComposer() {
  thread.value?.focusComposer()
}

defineExpose({ focusComposer })
</script>

<template>
  <aside
    class="flex min-h-0 flex-col border-t border-[color-mix(in_oklch,var(--ui-color-neutral-500)_30%,transparent)] lg:w-[clamp(320px,32vw,400px)] lg:shrink-0 lg:border-l lg:border-t-0"
    :aria-label="t('community.comments.title')"
    data-testid="post-comments-rail"
  >
    <header class="flex shrink-0 items-center gap-1.5 border-b border-[color-mix(in_oklch,var(--ui-color-neutral-500)_30%,transparent)] px-3 py-2">
      <UIcon name="i-lucide-message-circle" class="size-3.5 shrink-0 text-muted" />
      <h3 class="text-xs font-semibold text-highlighted">{{ t('community.comments.title') }}</h3>
      <span v-if="count" class="text-[11px] tabular-nums text-dimmed">{{ count }}</span>
    </header>
    <CommunityComments
      :key="postId"
      ref="thread"
      :post-id="postId"
      layout="rail"
      class="min-h-0 flex-1"
    />
  </aside>
</template>
