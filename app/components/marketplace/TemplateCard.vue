<script setup lang="ts">
// ONE TEMPLATE, AS A CARD — the Marketplace's Templates tab.
//
// Not MarketplaceAssetCard: that one is a catalogue row (author, counters, lineage,
// price, Save / Fork, a live preview) and the registry sends none of it. A template is
// a picture, a name, the shelf it is on, and one thing to do with it — Install.
// Same shape as the phone app's card: a landscape cover, then the text under it.
//
// The card itself only OPENS the listing (where it can be tried, adding nothing);
// Install asks which screen before anything lands (TemplatesShelf).
//
// The picture is the listing's cover; failing that the cover bundled with the pack
// (same slug); failing that generated art keyed on the slug, with the shelf's glyph.
// The whole card opens the listing's page, where the description, the history and the
// connectors are.
import { textTileBackground } from '~/utils/community/postVisual'
import { templateShelf, templateShelfLabelKey, type WidgetTemplate } from '~/marketplace/widgetTemplates'

const props = defineProps<{
  template: WidgetTemplate
  /** The pack's own cover for this slug, when the listing has no picture. */
  fallbackCover?: string | null
  /** This card's copy is being made. */
  adding?: boolean
  /** Another card's is: one install at a time. */
  disabled?: boolean
}>()

const emit = defineEmits<{ open: []; add: [] }>()

const { t } = useI18n({ useScope: 'global' })

const shelf = computed(() => templateShelf(props.template.shelf))
const shelfLabel = computed(() => t(templateShelfLabelKey(props.template.shelf)))

// A cover that fails to load steps down to the next picture rather than leaving a
// broken image: listing cover → bundled cover → generated art.
const broken = ref<string[]>([])
const picture = computed(
  () => [props.template.thumbnail, props.fallbackCover].find((url) => !!url && !broken.value.includes(url)) ?? null
)
function onPictureError() {
  if (picture.value) broken.value = [...broken.value, picture.value]
}
const generatedArt = computed(() => textTileBackground(props.template.slug))
</script>

<template>
  <article
    class="template-card relative flex min-w-0 flex-col overflow-hidden rounded-2xl bg-elevated/50 ring-1 ring-default"
    :style="{ '--chip-hue': String(shelf.hue) }"
    data-testid="template-card"
    :data-template="template.slug"
  >
    <div class="relative aspect-[1/0.62] w-full shrink-0 overflow-hidden">
      <img
        v-if="picture"
        :src="picture"
        alt=""
        class="absolute inset-0 size-full object-cover"
        loading="lazy"
        decoding="async"
        @error="onPictureError"
      >
      <div
        v-else
        class="absolute inset-0 flex items-center justify-center"
        :style="{ background: generatedArt }"
        data-testid="template-card-art"
      >
        <span class="flex size-11 items-center justify-center rounded-full bg-white/18 ring-1 ring-white/35 backdrop-blur-sm">
          <UIcon :name="shelf.icon" class="size-5 text-white" />
        </span>
      </div>
    </div>

    <!-- The whole card is the way to the listing's page; Add sits above it. -->
    <button
      type="button"
      class="absolute inset-0 z-[1] rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
      :aria-label="t('marketplace.templates.open', { title: template.title })"
      @click="emit('open')"
    />

    <div class="flex min-w-0 flex-1 flex-col gap-1.5 p-2.5">
      <div class="min-w-0">
        <h3 class="truncate text-xs font-semibold text-highlighted" :title="template.title">{{ template.title }}</h3>
        <p class="template-shelf mt-0.5 flex min-w-0 items-center gap-1 text-[10px] font-medium">
          <UIcon :name="shelf.icon" class="size-3 shrink-0" />
          <span class="truncate">{{ shelfLabel }}</span>
        </p>
      </div>
      <UButton
        :label="adding ? t('marketplace.templates.installing') : t('marketplace.templates.install')"
        icon="i-lucide-download"
        color="primary"
        variant="soft"
        size="xs"
        block
        class="relative z-[2] mt-auto"
        :loading="adding"
        :disabled="adding || disabled"
        data-action="add-template"
        @click="emit('add')"
      />
    </div>
  </article>
</template>

<style scoped>
/* The shelf's own colour, mixed with the theme's text so it holds in light and dark —
   the same recipe as the filter chips above the grid. */
.template-shelf {
  color: color-mix(in oklch, oklch(0.7 0.16 var(--chip-hue, 250)) 70%, var(--ui-text-muted));
}
</style>
