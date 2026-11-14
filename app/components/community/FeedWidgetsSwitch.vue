<script setup lang="ts">
// The Only widgets switch: a pill holding a small track, a box icon and the label.
// `compact` draws only the track, and the label moves into a tooltip and the
// accessible name. The community panel uses this when its Discover toolbar runs narrow.
//
// A widget category picked elsewhere implies widgets, so the switch shows on while one
// is in force. Turning it off then lifts the category too.
//
// Presentation only: the host owns the filter (v-model) and the reloading.
import { showsWidgetsOnly, type FeedFilter } from '~/utils/community/feedFilter'

defineOptions({ inheritAttrs: false })

const filter = defineModel<FeedFilter>({ required: true })

withDefaults(defineProps<{
  /** Just the track. The label moves into a tooltip. */
  compact?: boolean
}>(), { compact: false })

const { t } = useI18n({ useScope: 'global' })

const widgetsOn = computed(() => showsWidgetsOnly(filter.value))

function toggleWidgets() {
  // With a category picked the switch is implied; lifting it lifts the category too.
  if (filter.value.category) {
    filter.value = { widgetsOnly: false, category: null }
    return
  }
  filter.value = { widgetsOnly: !filter.value.widgetsOnly, category: null }
}
</script>

<template>
  <UTooltip :text="t('community.filters.onlyWidgets')" :disabled="!compact">
    <button
      v-bind="$attrs"
      type="button"
      class="widgets-switch flex shrink-0 items-center gap-1.5 rounded-full text-[11px] font-semibold transition-colors"
      :class="[widgetsOn ? 'is-on' : '', compact ? 'px-1.5' : 'pl-1 pr-2.5']"
      role="switch"
      :aria-checked="widgetsOn"
      :aria-label="compact ? t('community.filters.onlyWidgets') : undefined"
      data-testid="feed-filter-widgets"
      @click="toggleWidgets"
    >
      <span class="widgets-switch-track" aria-hidden="true">
        <span class="widgets-switch-thumb" />
      </span>
      <template v-if="!compact">
        <UIcon name="i-lucide-box" class="size-3.5" />
        {{ t('community.filters.onlyWidgets') }}
      </template>
    </button>
  </UTooltip>
</template>

<style scoped>
.widgets-switch {
  color: var(--ui-text-muted);
  background: color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.widgets-switch:hover {
  color: var(--ui-text-highlighted);
}

.widgets-switch.is-on {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 12%, var(--ui-bg));
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 50%, transparent);
}

.widgets-switch:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--ui-primary) 60%, transparent);
  outline-offset: 1px;
}

.widgets-switch-track {
  position: relative;
  display: inline-block;
  flex-shrink: 0;
  width: 1.6rem;
  height: 1rem;
  border-radius: 9999px;
  background: var(--ui-bg-accented);
  transition: background-color 0.18s ease;
}

.widgets-switch-thumb {
  position: absolute;
  top: 0.125rem;
  left: 0.125rem;
  width: 0.75rem;
  height: 0.75rem;
  border-radius: 9999px;
  background: var(--ui-bg);
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.25);
  transition: transform 0.2s cubic-bezier(0.34, 1.3, 0.64, 1);
}

.widgets-switch.is-on .widgets-switch-track {
  background: var(--ui-primary);
}

.widgets-switch.is-on .widgets-switch-thumb {
  transform: translateX(0.6rem);
}

@media (prefers-reduced-motion: reduce) {
  .widgets-switch-track,
  .widgets-switch-thumb {
    transition: none;
  }
}
</style>
