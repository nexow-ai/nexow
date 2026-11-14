<script setup lang="ts">
// The widget attached to a draft post, shown the way the post will show it: the
// 9:16 phone card (main.css → "Phone cards") with the picture its mosaic card will carry (captured right after attaching), or — while
// that capture is still running, or if it never lands — the widget itself, live.
// Below it, where it is filed (category, required, the model's pick preselected) and
// the discovery fields readers search by.
import type { PostArtifact } from '~/types/profileFeed'
import { normalizeWidgetCategory } from '~/codegen/metaContract'
import { textTileBackground } from '~/utils/community/postVisual'

const props = withDefaults(defineProps<{
  artifact: PostArtifact
  /** The metadata model's category pick, marked in the picker. */
  suggestedCategory?: string | null
  /** Discovery metadata is still being generated. */
  metaPending?: boolean
  disabled?: boolean
}>(), {
  suggestedCategory: null,
  metaPending: false,
  disabled: false
})

const emit = defineEmits<{
  remove: []
  'update-meta': [patch: { description?: string; category?: string; tags?: string[] }]
}>()

const { t } = useI18n({ useScope: 'global' })

const category = computed(() => normalizeWidgetCategory(props.artifact.category))

function tagListFrom(raw: string): string[] {
  return [...new Set(raw.split(/[,;]/).map((s) => s.trim().toLowerCase().replace(/^#/, '')).filter(Boolean))].slice(0, 8)
}
</script>

<template>
  <div class="mt-2 overflow-hidden rounded-xl border border-default bg-elevated/30" data-testid="composer-widget">
    <!-- The phone-shaped (9:16) card the post will wear, on a wash of its own picture
         (generated art without one), so the composer keeps its width. -->
    <div
      class="relative flex justify-center overflow-hidden p-3"
      :style="artifact.thumbnail ? undefined : { background: textTileBackground(artifact.title || 'widget') }"
      data-testid="composer-widget-stage"
    >
      <img
        v-if="artifact.thumbnail"
        :src="artifact.thumbnail"
        alt=""
        aria-hidden="true"
        class="phone-backdrop pointer-events-none absolute inset-0 size-full object-cover"
      >
      <div class="composer-widget-phone relative aspect-[9/16] h-60 max-w-full overflow-hidden rounded-2xl bg-elevated">
        <template v-if="artifact.thumbnail">
          <img
            :src="artifact.thumbnail"
            alt=""
            aria-hidden="true"
            class="phone-backdrop pointer-events-none absolute inset-0 size-full object-cover"
          >
          <img
            :src="artifact.thumbnail"
            :alt="artifact.title"
            class="absolute inset-0 size-full object-contain"
            data-testid="composer-widget-picture"
          >
        </template>
        <CommunityWidgetPreview
          v-else
          post-id="compose-draft"
          :artifact="artifact"
          eager
          compact
          class="pointer-events-none size-full"
          data-testid="composer-widget-live"
        />
        <span class="phone-badge pointer-events-none absolute left-1.5 top-1.5 uppercase tracking-wide">
          <UIcon name="i-lucide-box" class="size-3" />
          {{ t('community.artifact.widget') }}
        </span>
        <button
          type="button"
          class="absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition-colors hover:bg-black/75 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-50"
          :disabled="disabled"
          :aria-label="t('community.compose.removeWidget')"
          @click="emit('remove')"
        >
          <UIcon name="i-lucide-x" class="size-3.5" />
        </button>
        <div class="phone-glass pointer-events-none absolute inset-x-1.5 bottom-1.5 rounded-xl px-2 py-1.5">
          <p class="line-clamp-2 text-xs font-semibold leading-4 text-white drop-shadow-sm">{{ artifact.title }}</p>
        </div>
      </div>
    </div>

    <!-- Where it is filed and how it is found. AI-prefilled, author-confirmed: what is
         chosen here is what the feed's category chips and post search will use. -->
    <div class="flex flex-col gap-2 p-2.5">
      <WidgetsCategoryPicker
        :model-value="category"
        :suggested="suggestedCategory"
        :pending="metaPending"
        :disabled="disabled"
        @update:model-value="emit('update-meta', { category: $event })"
      />
      <div v-if="metaPending" class="flex items-center gap-1.5 text-[11px] text-muted">
        <UIcon name="i-lucide-loader-circle" class="size-3 animate-spin" />
        {{ t('community.compose.metaGenerating') }}
      </div>
      <template v-else>
        <UTextarea
          :model-value="artifact.description ?? ''"
          :rows="2"
          autoresize
          size="xs"
          :disabled="disabled"
          :placeholder="t('community.compose.metaDescription')"
          @update:model-value="emit('update-meta', { description: String($event) })"
        />
        <UInput
          :model-value="(artifact.tags ?? []).join(', ')"
          size="xs"
          :disabled="disabled"
          :placeholder="t('community.compose.metaTags')"
          @update:model-value="emit('update-meta', { tags: tagListFrom(String($event)) })"
        />
      </template>
    </div>
  </div>
</template>

<style scoped>
/* The phone lifted off the blurred wash behind it. */
.composer-widget-phone {
  box-shadow:
    0 0 0 1px rgb(255 255 255 / 0.14),
    0 14px 32px -16px rgb(0 0 0 / 0.55);
}
</style>
