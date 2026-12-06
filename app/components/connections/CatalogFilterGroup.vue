<script setup lang="ts">
// One facet group of the catalogue's filters: a <details> of toggle chips, each with its
// hover hint. ConnectionsCatalog builds the options; the chips only report a pick.

export interface CatalogFilterOption {
  id: string
  label: string
  description: string
  icon?: string
  count?: number
  /** No venue in view would match: the chip stays visible but cannot be picked. */
  disabled?: boolean
}

const props = defineProps<{
  open: boolean
  /** The facet's colour dot (CATALOG_FACET_COLORS[…].dot). */
  dot: string
  title: string
  selected: readonly string[]
  options: CatalogFilterOption[]
}>()

const emit = defineEmits<{
  toggle: [event: Event]
  pick: [id: string]
}>()

function chipClass(active: boolean) {
  return [
    'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] leading-4 transition disabled:cursor-not-allowed disabled:opacity-30',
    active
      ? 'border-primary/30 bg-primary/10 text-primary'
      : 'border-transparent bg-elevated/30 text-toned hover:border-default hover:bg-elevated'
  ]
}
</script>

<template>
  <details class="catalog-filter-group" :open="props.open" @toggle="emit('toggle', $event)">
    <summary class="catalog-filter-summary">
      <span class="flex min-w-0 items-center gap-1.5">
        <span class="size-1.5 shrink-0 rounded-full" :class="props.dot" />
        <span class="truncate">{{ props.title }}</span>
      </span>
      <span class="flex items-center gap-1.5">
        <span
          v-if="props.selected.length"
          class="rounded bg-primary/10 px-1 text-[10px] text-primary"
        >{{ props.selected.length }}</span>
        <UIcon name="i-lucide-chevron-down" class="catalog-filter-chevron size-3 text-dimmed" />
      </span>
    </summary>
    <div class="flex flex-wrap gap-1 px-1 pb-1 pt-0.5">
      <ConnectionsCatalogFacetHint
        v-for="option in props.options"
        :key="option.id"
        :label="option.label"
        :description="option.description"
        :icon="option.icon"
        :count="option.count"
      >
        <span class="inline-flex" :class="option.disabled ? 'cursor-not-allowed' : undefined">
          <button
            type="button"
            :disabled="option.disabled"
            :class="chipClass(props.selected.includes(option.id))"
            @click="emit('pick', option.id)"
          >
            <UIcon v-if="option.icon" :name="option.icon" class="size-3 shrink-0" />
            {{ option.label }}
          </button>
        </span>
      </ConnectionsCatalogFacetHint>
    </div>
  </details>
</template>
