<script setup lang="ts">
// Choose where a widget is filed — the category it shows up under in the Community
// filter rail and the Marketplace deck. Every publish door asks with this picker
// (the free community post, the paid listing, the composer's widget attachment), so
// a category is a decision the author SAW, not a model's guess that rode along.
//
// The model's pick (`suggested`) is preselected by the caller and wears a sparkle; the
// author can change it with one tap. Exactly one is always chosen — there is no "none".
import { WIDGET_CATEGORIES, normalizeWidgetCategory } from '~/codegen/metaContract'

const model = defineModel<string>({ required: true })

const props = withDefaults(defineProps<{
  /** The metadata model's pick, if there is one. */
  suggested?: string | null
  /** The suggestion is still being generated. */
  pending?: boolean
  disabled?: boolean
  /** Hide the "Category" heading (the caller labels it). */
  hideLabel?: boolean
}>(), {
  suggested: null,
  pending: false,
  disabled: false,
  hideLabel: false
})

const { t } = useI18n({ useScope: 'global' })

const selected = computed(() => normalizeWidgetCategory(model.value))
const suggestedSlug = computed(() => (props.suggested ? normalizeWidgetCategory(props.suggested) : null))

function pick(slug: string) {
  if (props.disabled) return
  model.value = slug
}
</script>

<template>
  <div class="flex flex-col gap-1.5" role="radiogroup" :aria-label="t('marketplace.publish.categoryLabel')">
    <div v-if="!hideLabel" class="flex items-center gap-1.5">
      <p class="text-[11px] font-medium uppercase tracking-wide text-dimmed">
        {{ t('marketplace.publish.categoryLabel') }}
      </p>
      <span v-if="pending" class="flex items-center gap-1 text-[11px] text-dimmed">
        <UIcon name="i-lucide-loader-circle" class="size-3 animate-spin" />
        {{ t('marketplace.publish.categorySuggesting') }}
      </span>
    </div>
    <div class="flex flex-wrap gap-1.5">
      <WidgetsCategoryChip
        v-for="slug in WIDGET_CATEGORIES"
        :key="slug"
        :category="slug"
        :pressed="selected === slug"
        :suggested="suggestedSlug === slug"
        :disabled="disabled"
        radio
        @click="pick(slug)"
      />
    </div>
  </div>
</template>
