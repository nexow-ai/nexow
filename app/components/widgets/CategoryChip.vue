<script setup lang="ts">
// One widget category as a toggle chip: its icon in its own hue, its label, and the
// whole chip taking that hue when pressed. Shared by the publish picker
// (WidgetsCategoryPicker) and the community filter rail, so a category looks the same
// where it is chosen and where it is browsed. The marketplace deck has the same look.
import { categoryHueStyle, categoryIcon, categoryLabelKey } from '~/widgets/categoryStyle'

const props = withDefaults(defineProps<{
  category: string
  pressed?: boolean
  /** The metadata model's pick — a small sparkle says so. */
  suggested?: boolean
  /** Custom label (e.g. a count suffix); defaults to the category's name. */
  label?: string
  /** One of a single-choice group (a radio), rather than an independent toggle. */
  radio?: boolean
}>(), {
  pressed: false,
  suggested: false,
  label: undefined,
  radio: false
})

const { t } = useI18n({ useScope: 'global' })

const text = computed(() => props.label ?? t(categoryLabelKey(props.category), props.category))
</script>

<template>
  <button
    type="button"
    class="category-chip"
    :class="{ 'is-pressed': pressed }"
    :style="categoryHueStyle(category)"
    :role="radio ? 'radio' : undefined"
    :aria-checked="radio ? pressed : undefined"
    :aria-pressed="radio ? undefined : pressed"
  >
    <UIcon :name="categoryIcon(category)" class="category-chip-icon size-3.5" />
    <span class="truncate">{{ text }}</span>
    <UIcon
      v-if="suggested"
      name="i-lucide-sparkles"
      class="category-chip-suggested size-3"
      :aria-label="t('marketplace.publish.categorySuggested')"
    />
  </button>
</template>

<style scoped>
/* One hue per chip (--chip-hue). Resting: the icon carries the colour, the label stays
   quiet. Pressed: the whole chip takes the hue — tinted fill, ring and a soft halo —
   mixed with the theme's own text so it holds in light and dark. No hover motion. */
.category-chip {
  --chip: oklch(0.7 0.16 var(--chip-hue, 250));
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.3rem;
  max-width: 12rem;
  height: 1.75rem;
  padding: 0 0.65rem 0 0.5rem;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  color: var(--ui-text-muted);
  background: color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
  transition:
    color 0.15s ease,
    background 0.15s ease,
    box-shadow 0.2s ease;
}

.category-chip:hover {
  color: var(--ui-text-highlighted);
  background: color-mix(in oklch, var(--chip) 8%, var(--ui-bg-elevated));
}

.category-chip:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--chip) 70%, transparent);
  outline-offset: 1px;
}

.category-chip-icon {
  flex-shrink: 0;
  color: var(--chip);
}

.category-chip-suggested {
  flex-shrink: 0;
  color: var(--chip);
  opacity: 0.85;
}

.category-chip.is-pressed {
  font-weight: 600;
  color: color-mix(in oklch, var(--chip) 62%, var(--ui-text-highlighted));
  background: color-mix(in oklch, var(--chip) 16%, var(--ui-bg));
  box-shadow:
    inset 0 0 0 1px color-mix(in oklch, var(--chip) 55%, transparent),
    0 0 0 3px color-mix(in oklch, var(--chip) 12%, transparent);
}

.category-chip:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

@media (prefers-reduced-motion: reduce) {
  .category-chip {
    transition: none;
  }
}
</style>
