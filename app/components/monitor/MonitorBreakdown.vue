<script setup lang="ts">
// Generic breakdown list used by Connectors / Widgets / Screens / Workspaces.
// Presentational: the body maps domain rows into this shape so the four tabs
// share one empty state, bar, and tag treatment.
export interface MonitorBreakdownRow {
  id: string
  title: string
  primary: string
  secondary?: string
  barPct?: number
  warn?: boolean
  tag?: string
}

defineProps<{
  rows: MonitorBreakdownRow[]
  empty: string
}>()
</script>

<template>
  <ul v-if="rows.length" class="flex flex-col gap-1">
    <li
      v-for="row in rows"
      :key="row.id"
      class="flex flex-col gap-1 rounded-lg border border-default px-2.5 py-1.5"
    >
      <div class="flex items-baseline justify-between gap-2">
        <span class="flex min-w-0 items-center gap-1.5">
          <span class="min-w-0 truncate text-[11px] text-default">{{ row.title }}</span>
          <span
            v-if="row.tag"
            class="shrink-0 rounded-full border border-default px-1.5 text-[9px] text-dimmed"
          >{{ row.tag }}</span>
        </span>
        <span
          class="shrink-0 text-[11px] tabular-nums"
          :class="row.warn ? 'text-error' : 'text-muted'"
        >{{ row.primary }}</span>
      </div>
      <div v-if="row.secondary" class="truncate text-[10px] text-dimmed">{{ row.secondary }}</div>
      <div v-if="row.barPct != null" class="h-0.5 overflow-hidden rounded-full bg-elevated" aria-hidden="true">
        <div
          class="h-full rounded-full"
          :class="row.warn ? 'bg-error' : ''"
          :style="row.warn ? { width: `${Math.min(100, row.barPct)}%` } : { width: `${Math.min(100, row.barPct)}%`, background: 'var(--stat-cpu)' }"
        />
      </div>
    </li>
  </ul>
  <p v-else class="rounded-lg border border-default px-2.5 py-2 text-[11px] leading-snug text-dimmed">
    {{ empty }}
  </p>
</template>
