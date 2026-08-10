<script setup lang="ts">
// Pluggable colour-swatch grid for picking a theme. Same density language as the
// accent palette (flex-wrap circles + selection ring); parents own apply / dirty
// / share logic and pass menu items + badges per cell.
import type { ThemeDef } from '~/composables/settings/useAppearance'
import type { PlanTierKey } from '~/themes/tiers'

export interface ThemeGridItem {
  id: string
  label: string
  light: ThemeDef
  dark: ThemeDef
  selected?: boolean
  shared?: boolean
  dirty?: boolean
  /** When set, a quiet plan marker sits on the cell and opens the upgrade flow. */
  tier?: { accent: string, label: string, mark: PlanTierKey, onClick: () => void } | null
  /** UDropdownMenu items for the hover kebab. */
  menu?: Array<Array<Record<string, unknown>>>
}

withDefaults(defineProps<{
  items: ThemeGridItem[]
  /** Show the name under each swatch (profile tiles) vs tooltip-only (panel grid). */
  labeled?: boolean
  size?: 'sm' | 'md' | 'lg'
}>(), {
  labeled: false,
  size: 'lg'
})

const emit = defineEmits<{
  select: [id: string]
}>()
</script>

<template>
  <div
    class="flex flex-wrap"
    :class="labeled ? 'gap-2' : 'gap-1.5 px-1'"
  >
    <div
      v-for="item in items"
      :key="item.id"
      class="group relative"
      :class="labeled
        ? [
          'flex min-w-[6.5rem] max-w-[8rem] flex-col items-center gap-1 rounded-lg border px-2 py-2 transition',
          item.selected
            ? 'border-primary bg-primary/5 shadow-[0_0_0_1px_color-mix(in_oklch,var(--ui-primary)_35%,transparent)]'
            : 'border-default bg-elevated/20 hover:bg-elevated/45'
        ]
        : ''"
    >
      <UTooltip :text="item.label" :disabled="labeled">
        <button
          type="button"
          class="relative rounded-full ring-offset-2 ring-offset-default transition focus:outline-none focus-visible:ring-1 focus-visible:ring-primary"
          :class="labeled ? '' : (item.selected ? 'ring-1 ring-primary' : 'hover:scale-110')"
          :aria-label="item.label"
          :aria-pressed="!!item.selected"
          @click="emit('select', item.id)"
        >
          <ThemesThemeSwatch :light="item.light" :dark="item.dark" :size="size" />
          <UIcon
            v-if="item.selected && !labeled"
            name="i-lucide-check"
            class="pointer-events-none absolute -bottom-0.5 -right-0.5 size-3 rounded-full bg-default text-primary"
          />
        </button>
      </UTooltip>

      <div
        v-if="item.shared || item.dirty || item.tier"
        class="absolute z-[1] flex items-center gap-0.5"
        :class="labeled ? 'left-1 top-1' : '-left-0.5 -top-0.5'"
      >
        <UTooltip v-if="item.shared" :text="$t('themes.shared')">
          <span class="size-1.5 rounded-full bg-primary" />
        </UTooltip>
        <UTooltip v-if="item.dirty" :text="$t('themes.unsavedShort')">
          <span class="size-1.5 rounded-full bg-warning" />
        </UTooltip>
        <UTooltip v-if="item.tier" :text="item.tier.label">
          <button
            type="button"
            class="theme-tier-badge"
            :style="{ '--tier': item.tier.accent }"
            :aria-label="item.tier.label"
            @click.stop="item.tier!.onClick()"
          >
            <ThemesTierMark :tier="item.tier.mark" :size="8" :animated="false" />
          </button>
        </UTooltip>
      </div>

      <div
        v-if="item.menu"
        class="absolute z-[1] opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
        :class="labeled ? 'right-0.5 top-0.5' : '-right-1 -top-1'"
      >
        <UDropdownMenu :items="item.menu" :content="{ align: 'end' }">
          <button
            type="button"
            class="theme-menu-btn"
            :aria-label="$t('themes.themeActions', { name: item.label })"
          >
            <UIcon name="i-lucide-ellipsis" class="size-3" />
          </button>
        </UDropdownMenu>
      </div>

      <span
        v-if="labeled"
        class="w-full truncate text-center text-[11px] font-medium text-highlighted"
      >
        {{ item.label }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.theme-tier-badge {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 0.875rem;
  height: 0.875rem;
  border-radius: 999px;
  background: color-mix(in oklch, var(--tier) 14%, transparent);
  border: 1px solid color-mix(in oklch, var(--tier) 34%, transparent);
  transition: background-color 0.15s;
}
.theme-tier-badge:hover {
  background: color-mix(in oklch, var(--tier) 28%, transparent);
}

/* Tiny kebab on the swatch: grid-center so the lucide ellipsis sits dead
   middle — UButton's xs padding/gap fight a forced size-5 circle. */
.theme-menu-btn {
  display: grid;
  place-items: center;
  width: 1.25rem;
  height: 1.25rem;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: var(--ui-bg-inverted);
  color: var(--ui-text-inverted);
  line-height: 0;
  cursor: pointer;
}
.theme-menu-btn:hover {
  opacity: 0.92;
}
.theme-menu-btn:focus-visible {
  outline: 1px solid var(--ui-primary);
  outline-offset: 1px;
}
</style>
