<script setup lang="ts">
// The focus (asset modal) stage of a widget post (PostCard): the marketplace gallery's
// expandable phone-shaped (9:16) preview, or — for a listing not yet bought — its price
// and the way to buy it. There is no code on a locked post, so nothing to preview.
import { formatUsdc } from '~/marketplace/usdc'
import type { WidgetArtifact } from '~/types/profileFeed'

defineProps<{
  postId: string
  artifact: WidgetArtifact
  locked: boolean
  priceUsdc: number
}>()

const emit = defineEmits<{ purchase: [target: 'canvas' | 'library'] }>()

const { t } = useI18n({ useScope: 'global' })
/** Shrunk, the preview pauses: the stage stays a thumbnail beside the thread. */
const previewExpanded = ref(true)
</script>

<template>
  <div
    class="relative overflow-hidden rounded-lg border border-[color-mix(in_oklch,gray_40%,transparent)] bg-elevated/40"
  >
    <div
      v-if="locked"
      class="flex aspect-square flex-col items-center justify-center gap-2 bg-primary/5 px-6 py-8 text-center"
    >
      <span class="flex size-10 items-center justify-center rounded-full bg-primary/10">
        <UIcon name="i-lucide-lock" class="size-5 text-primary" />
      </span>
      <p class="flex items-center gap-1.5 text-sm font-semibold text-highlighted">
        <UiSolanaMark :size="13" />
        {{ formatUsdc(priceUsdc) }}
      </p>
      <p class="max-w-xs text-[11px] leading-4 text-muted">{{ t('marketplace.lockedPostHint') }}</p>
      <div class="flex items-center gap-1.5">
        <UButton
          :label="t('community.artifact.add')"
          icon="i-lucide-bookmark"
          color="neutral"
          variant="soft"
          size="xs"
          @click="emit('purchase', 'library')"
        />
        <UButton
          :label="t('community.artifact.addToCanvas')"
          icon="i-lucide-git-fork"
          color="primary"
          variant="soft"
          size="xs"
          @click="emit('purchase', 'canvas')"
        />
      </div>
    </div>
    <template v-else>
      <div
        class="relative mx-auto w-full transition-[max-width] duration-300 ease-out motion-reduce:transition-none"
        :class="previewExpanded ? 'max-w-[min(100%,45vh)]' : 'max-w-[min(100%,25vh)]'"
      >
        <div class="aspect-[9/16] w-full overflow-hidden rounded-2xl">
          <CommunityWidgetPreview
            :post-id="postId"
            :artifact="artifact"
            compact
            eager
            :paused="!previewExpanded"
            class="size-full"
          />
        </div>
        <UTooltip
          :text="previewExpanded
            ? t('marketplace.item.minimizePreview')
            : t('marketplace.item.expandPreview')"
        >
          <UButton
            :icon="previewExpanded ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2'"
            color="neutral"
            variant="soft"
            size="xs"
            square
            class="absolute right-2 top-2 z-10 shadow-sm"
            :aria-label="previewExpanded
              ? t('marketplace.item.minimizePreview')
              : t('marketplace.item.expandPreview')"
            @click="previewExpanded = !previewExpanded"
          />
        </UTooltip>
      </div>
    </template>
    <div
      v-if="locked"
      class="pointer-events-none absolute left-2 top-2 flex items-center gap-1 rounded-full bg-default/90 px-2 py-1 text-[10px] font-semibold text-primary shadow-sm backdrop-blur"
    >
      <UIcon name="i-lucide-lock" class="size-3" />
      {{ t('marketplace.item.lockedBadge') }}
    </div>
  </div>
</template>
