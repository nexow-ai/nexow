<script setup lang="ts">
// Account → Usage charts: three compact reads over the active area's history.
// The area sub-tab bar above is the only filter — every chart here re-derives
// from the same `events` slice, so the numbers always agree with the totals card.
//
//   1. Daily spend  — credits per local day over the last fortnight (columns).
//   2. Token mix    — input / output / cache as one part-to-whole bar.
//   3. By model     — which models the credits went to (bar list, top 4 + Other).
//
// All three are one measure (credits or tokens), so they are single-hue: the
// accent at full strength for marks, stepped toward the panel background for the
// mix's three parts. Identity never rests on colour alone — the mix has a legend,
// the bar list is directly labelled, and the columns carry an aria-label plus a
// readout line that hover, keyboard focus and tap all drive.
import type { UsageEvent } from '~/account/usageDb'
import { addUsage, formatTokens, shortModel, zeroUsage } from '~/codegen/usage'
import { creditsFor } from '~/codegen/credits'

const props = defineProps<{ events: UsageEvent[] }>()

const { t, locale } = useI18n({ useScope: 'global' })

// ───────────────────────────── daily spend ─────────────────────────────
const DAYS = 14

/** Local-calendar day key — stepping a Date by -1 day keeps DST shifts honest. */
function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

const days = computed(() => {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const slots = []
  for (let i = DAYS - 1; i >= 0; i--) {
    const d = new Date(today)
    d.setDate(d.getDate() - i)
    slots.push({ key: dayKey(d), date: d, credits: 0, count: 0 })
  }
  const byKey = new Map(slots.map(s => [s.key, s]))
  for (const e of props.events) {
    const slot = byKey.get(dayKey(new Date(e.time)))
    if (!slot) continue
    slot.credits += creditsFor(e.usage, e.model)
    slot.count++
  }
  return slots
})

const peakCredits = computed(() => Math.max(0, ...days.value.map(d => d.credits)))

/** Column height as a % of the plot. Floored at 6% so a one-credit day still
 *  reads as "something happened" instead of vanishing into the baseline. */
function barPct(credits: number): number {
  if (!credits || peakCredits.value <= 0) return 0
  return Math.max(6, (credits / peakCredits.value) * 100)
}

// Hover and focus preview a day; a tap pins it, which is the only way to read a
// column on touch. The readout replaces the axis labels in a fixed-height row,
// so nothing below it moves.
const hoveredDay = ref<number | null>(null)
const pinnedDay = ref<number | null>(null)
const activeDay = computed(() => hoveredDay.value ?? pinnedDay.value)

function dayLabel(d: Date): string {
  return d.toLocaleDateString(locale.value, { month: 'short', day: 'numeric' })
}

function dayDetail(index: number): string {
  const slot = days.value[index]
  if (!slot) return ''
  const when = dayKey(slot.date) === dayKey(new Date())
    ? t('account.usage.charts.today')
    : dayLabel(slot.date)
  const spend = t('account.usage.creditsShort', { n: formatTokens(slot.credits) })
  return `${when} · ${spend} · ${t('account.usage.generations', slot.count)}`
}

// ───────────────────────────── token mix ─────────────────────────────
type MixKey = 'input' | 'output' | 'cache'

const mix = computed(() => {
  const totals = props.events.reduce((acc, e) => addUsage(acc, e.usage), zeroUsage())
  const rows: Array<{ key: MixKey, label: string, value: number }> = [
    { key: 'input', label: 'account.usage.input', value: totals.inputTokens },
    { key: 'output', label: 'account.usage.output', value: totals.outputTokens },
    { key: 'cache', label: 'account.usage.cache', value: totals.cacheReadTokens + totals.cacheWriteTokens }
  ]
  const total = rows.reduce((sum, r) => sum + r.value, 0)
  return rows.map(r => ({ ...r, pct: total ? (r.value / total) * 100 : 0 }))
})

/** Zero buckets are dropped: a zero-width segment would leave a stray surface gap. */
const mixSegments = computed(() => mix.value.filter(r => r.value > 0))
const hoveredMix = ref<MixKey | null>(null)

// ───────────────────────────── by model ─────────────────────────────
const TOP_MODELS = 4

const models = computed(() => {
  const byModel = new Map<string, { credits: number, count: number }>()
  for (const e of props.events) {
    const row = byModel.get(e.model) ?? { credits: 0, count: 0 }
    row.credits += creditsFor(e.usage, e.model)
    row.count++
    byModel.set(e.model, row)
  }
  const sorted = [...byModel.entries()]
    .map(([model, row]) => ({ key: model, label: shortModel(model), ...row }))
    .sort((a, b) => b.credits - a.credits)

  const top = sorted.slice(0, TOP_MODELS)
  const rest = sorted.slice(TOP_MODELS)
  if (rest.length) {
    top.push({
      key: '__other',
      label: t('account.usage.charts.otherModels', { n: rest.length }),
      credits: rest.reduce((sum, r) => sum + r.credits, 0),
      count: rest.reduce((sum, r) => sum + r.count, 0)
    })
  }
  return top
})

const modelPeak = computed(() => Math.max(0, ...models.value.map(m => m.credits)))

function modelPct(credits: number): number {
  if (!credits || modelPeak.value <= 0) return 0
  return Math.max(2, (credits / modelPeak.value) * 100)
}
</script>

<template>
  <div v-if="events.length" class="usage-charts flex flex-col gap-2">
    <!-- Daily spend: one column per local day, oldest → today. -->
    <section class="rounded-md border border-default p-2">
      <div class="mb-1.5 flex items-baseline justify-between gap-2">
        <h3 class="text-xs font-medium text-muted">{{ $t('account.usage.charts.dailyTitle') }}</h3>
        <span v-if="peakCredits > 0" class="shrink-0 text-[10px] text-dimmed">
          {{ $t('account.usage.charts.peak', { n: $t('account.usage.creditsShort', { n: formatTokens(peakCredits) }) }) }}
        </span>
      </div>

      <div
        class="flex h-16 items-end gap-[2px] border-b border-default"
        @mouseleave="hoveredDay = null"
      >
        <button
          v-for="(d, i) in days"
          :key="d.key"
          type="button"
          class="flex h-full flex-1 items-end justify-center"
          :aria-label="dayDetail(i)"
          :aria-pressed="pinnedDay === i"
          @mouseenter="hoveredDay = i"
          @focus="hoveredDay = i"
          @blur="hoveredDay = null"
          @click="pinnedDay = pinnedDay === i ? null : i"
        >
          <span
            v-if="d.credits > 0"
            class="day-bar w-full max-w-[18px] rounded-t-[4px]"
            :class="{ 'is-active': activeDay === i }"
            :style="{ height: `${barPct(d.credits)}%` }"
          />
          <span v-else class="day-zero w-full max-w-[18px]" />
        </button>
      </div>

      <!-- Axis, or the active day's readout. Fixed height: no jump on hover. -->
      <div class="mt-1 flex h-4 items-center justify-between gap-2 text-[10px] text-dimmed">
        <template v-if="activeDay !== null">
          <span class="truncate text-muted">{{ dayDetail(activeDay) }}</span>
        </template>
        <template v-else>
          <span>{{ days[0] ? dayLabel(days[0].date) : '' }}</span>
          <span>{{ $t('account.usage.charts.today') }}</span>
        </template>
      </div>
    </section>

    <!-- Token mix: one stacked bar, values carried by the legend below it. -->
    <section v-if="mixSegments.length" class="rounded-md border border-default p-2">
      <h3 class="mb-1.5 text-xs font-medium text-muted">{{ $t('account.usage.charts.mixTitle') }}</h3>

      <div class="flex h-2.5 w-full gap-[2px]" @mouseleave="hoveredMix = null">
        <span
          v-for="(seg, i) in mixSegments"
          :key="seg.key"
          class="mix-seg"
          :class="[
            `mix-${seg.key}`,
            hoveredMix === seg.key ? 'is-active' : '',
            i === 0 ? 'rounded-l-[4px]' : '',
            i === mixSegments.length - 1 ? 'rounded-r-[4px]' : ''
          ]"
          :style="{ flexGrow: seg.value }"
          @mouseenter="hoveredMix = seg.key"
        />
      </div>

      <ul class="mt-1.5 flex flex-col gap-0.5">
        <li
          v-for="row in mix"
          :key="row.key"
          class="flex items-center gap-1.5 rounded px-1 py-0.5 text-[11px] transition-colors"
          :class="hoveredMix === row.key ? 'bg-elevated/60' : ''"
          @mouseenter="hoveredMix = row.key"
          @mouseleave="hoveredMix = null"
        >
          <span class="mix-swatch size-2 shrink-0 rounded-[2px]" :class="`mix-${row.key}`" />
          <span class="min-w-0 flex-1 truncate text-muted">{{ $t(row.label) }}</span>
          <span class="shrink-0 tabular-nums text-highlighted">{{ formatTokens(row.value) }}</span>
          <span class="w-8 shrink-0 text-right tabular-nums text-dimmed">{{ Math.round(row.pct) }}%</span>
        </li>
      </ul>
    </section>

    <!-- By model: a bar list — every value is directly labelled, so no tooltip. -->
    <section v-if="models.length > 1" class="rounded-md border border-default p-2">
      <h3 class="mb-1.5 text-xs font-medium text-muted">{{ $t('account.usage.charts.modelsTitle') }}</h3>

      <ul class="flex flex-col gap-1.5">
        <li v-for="m in models" :key="m.key" class="flex flex-col gap-1">
          <div class="flex items-baseline justify-between gap-2 text-[11px]">
            <span class="min-w-0 truncate text-muted">{{ m.label }}</span>
            <span class="shrink-0 tabular-nums text-highlighted">
              {{ $t('account.usage.creditsShort', { n: formatTokens(m.credits) }) }}
            </span>
          </div>
          <span class="flex h-1.5 w-full">
            <span class="model-bar rounded-r-[4px]" :style="{ width: `${modelPct(m.credits)}%` }" />
          </span>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
/* One hue, three steps, taken from the accent's own generated ramp
   (--ui-color-primary-*, which useAppearance rewrites for any accent the user
   picks). Separation is by lightness alone, so it survives every kind of
   colour-vision deficiency.
   Two things this deliberately is NOT:
   - not a tint toward --ui-bg: color-mix(in oklch, …) interpolates the hue
     angle too, and against a faintly blue dark surface that walks a green
     accent through teal to blue — a rainbow ramp by accident;
   - not one ramp flipped for dark mode: each mode picks its own steps, so the
     faintest one still clears the surface it sits on (a 30%-alpha tint of a
     light accent is invisible on white). Step 1 is always the step furthest
     from the surface. */
.usage-charts {
  --u-mark: var(--ui-color-primary-600);
  --u-mark-hi: var(--ui-color-primary-700);
  --u-step-1: var(--ui-color-primary-900);
  --u-step-2: var(--ui-color-primary-700);
  --u-step-3: var(--ui-color-primary-500);
}

html.dark .usage-charts {
  --u-mark: var(--ui-color-primary-400);
  --u-mark-hi: var(--ui-color-primary-300);
  --u-step-1: var(--ui-color-primary-300);
  --u-step-2: var(--ui-color-primary-500);
  --u-step-3: var(--ui-color-primary-700);
}

.day-bar {
  background: var(--u-mark);
  transition: background-color 0.15s ease;
}
.day-bar.is-active {
  background: var(--u-mark-hi);
}

/* A day with no spend: a hairline stub on the baseline, so "nothing" is visibly
   different from "no data at all". */
.day-zero {
  height: 2px;
  border-radius: 1px;
  background: color-mix(in oklch, var(--ui-text-dimmed) 35%, transparent);
}

.mix-seg {
  flex-basis: 0;
  min-width: 3px;
  transition: filter 0.15s ease;
}
.mix-seg.is-active {
  filter: brightness(1.15);
}
.mix-input,
.mix-swatch.mix-input {
  background: var(--u-step-1);
}
.mix-output,
.mix-swatch.mix-output {
  background: var(--u-step-2);
}
.mix-cache,
.mix-swatch.mix-cache {
  background: var(--u-step-3);
}

.model-bar {
  background: var(--u-mark);
}
</style>
