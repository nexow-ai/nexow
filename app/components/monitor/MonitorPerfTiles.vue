<script setup lang="ts">
// Compact tile grid for derived performance stats. Presentational — the body
// formats numbers and owns the i18n keys; this only lays the tiles out.
export interface MonitorPerfTile {
  id: string
  label: string
  hint: string
  value: string
  sub?: string
  warn?: boolean
}

defineProps<{ tiles: MonitorPerfTile[] }>()
</script>

<template>
  <div class="grid grid-cols-2 gap-1.5">
    <div
      v-for="tile in tiles"
      :key="tile.id"
      class="flex min-w-0 flex-col gap-0.5 rounded-lg border border-default bg-elevated/40 px-2 py-1.5"
    >
      <div class="flex items-center gap-1">
        <span class="min-w-0 truncate text-[10px] font-medium text-muted">{{ tile.label }}</span>
        <MonitorHint :text="tile.hint" />
      </div>
      <span
        class="text-[13px] font-semibold tabular-nums leading-tight text-highlighted"
        :class="tile.warn ? 'text-error' : ''"
        :aria-label="`${tile.label}: ${tile.value}`"
      >{{ tile.value }}</span>
      <span v-if="tile.sub" class="truncate text-[10px] text-dimmed">{{ tile.sub }}</span>
    </div>
  </div>
</template>
