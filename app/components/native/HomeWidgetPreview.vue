<script setup lang="ts">
// Draw the native summary so the owner can inspect it before preparing it on
// mobile. Palette, sizes and template layout follow nexow-mobile's SwiftUI
// views (ios/NexowWidget/NexowWidget.swift). Rules live in glancePreview.ts.
import type { Glance } from '~/native/glanceContract'
import {
  HOME_WIDGET_POINTS, countdownText, glanceAccent, isGlanceStale, listRows, progressFraction,
  progressText, sparkPath, updatedLine, type HomeWidgetSize
} from '~/native/glancePreview'

const props = defineProps<{
  title: string
  size: HomeWidgetSize
  dark: boolean
  glance: Glance | null
  /** Explicit readiness/error text, never a screenshot of the running widget. */
  placeholder?: string
  now?: number
}>()

const clock = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => { timer = setInterval(() => { clock.value = Date.now() }, 60_000) })
onScopeDispose(() => { if (timer) clearInterval(timer) })
const now = computed(() => props.now ?? clock.value)
const { t } = useI18n()
const points = computed(() => HOME_WIDGET_POINTS[props.size])
const small = computed(() => props.size === 'small')
const large = computed(() => props.size === 'large')
const accent = computed(() => glanceAccent(props.glance?.accent, props.dark))
const stale = computed(() => !!props.glance && isGlanceStale(props.glance, now.value))

const palette = computed(() => props.dark
  ? { surface: '#18181B', elevated: '#27272A', heading: '#FAFAFA', muted: '#A1A1AA' }
  : { surface: '#FFFFFF', elevated: '#F4F4F5', heading: '#18181B', muted: '#71717A' })

const GOOD = '#22B968'
const BAD = '#EF4444'
const WARN = '#F59E0B'

function deltaColor(d: { trend: string, good?: boolean }): string {
  if (d.trend === 'flat') return palette.value.muted
  return (d.good ?? d.trend !== 'down') ? GOOD : BAD
}
function stateColor(state?: string): string {
  return state === 'good' ? GOOD : state === 'bad' ? BAD : state === 'warn' ? WARN : palette.value.muted
}
const bigSize = (s: number, m: number, l: number) => (small.value ? s : large.value ? l : m)
</script>

<template>
  <div
    class="relative overflow-hidden shadow-lg"
    :style="{
      width: `${points.w}px`,
      height: `${points.h}px`,
      borderRadius: '22px',
      background: palette.surface,
      color: palette.heading
    }"
    role="img"
    :aria-label="title"
  >
    <!-- A screenshot cannot stand in for native content that does not exist. -->
    <div v-if="!glance" class="flex h-full flex-col justify-center gap-2 p-4" :style="{ background: palette.elevated }" data-testid="home-widget-placeholder">
      <UIcon name="i-lucide-layout-grid" class="size-6 shrink-0" :style="{ color: palette.muted }" />
      <p class="line-clamp-2 text-[13px] font-semibold">{{ title }}</p>
      <p class="text-[12px] leading-snug" :style="{ color: palette.muted }">{{ placeholder ?? t('widget.homeWidget.notReady') }}</p>
    </div>

    <div
      v-else
      class="flex h-full flex-col"
      :class="small || glance.template === 'list' ? 'p-3.5' : 'p-4'"
      :style="{ opacity: stale ? 0.72 : 1 }"
    >
      <div class="flex items-center gap-1.5">
        <span class="size-[7px] shrink-0 rounded-full" :style="{ background: accent }" />
        <span class="truncate font-semibold" :class="small ? 'text-[12px]' : 'text-[13px]'" :style="{ color: palette.muted }">
          {{ ('title' in glance && glance.title) || title }}
        </span>
      </div>

      <div class="mt-2 flex min-h-0 flex-1 flex-col overflow-hidden">
        <!-- metric -->
        <template v-if="glance.template === 'metric'">
          <div class="mt-auto" />
          <p class="truncate font-bold leading-none tracking-tight" :style="{ fontSize: `${bigSize(30, 40, 52)}px` }">
            {{ glance.value }}<span v-if="glance.unit" class="ml-1 font-semibold" :style="{ fontSize: '0.42em', color: palette.muted }">{{ glance.unit }}</span>
          </p>
          <span
            v-if="glance.delta"
            class="mt-1 inline-flex w-fit items-center gap-0.5 rounded-full px-[7px] py-[3px] text-[12px] font-semibold"
            :style="{ color: deltaColor(glance.delta), background: `${deltaColor(glance.delta)}24` }"
          >
            <UIcon :name="glance.delta.trend === 'up' ? 'i-lucide-arrow-up-right' : glance.delta.trend === 'down' ? 'i-lucide-arrow-down-right' : 'i-lucide-arrow-right'" class="size-3" />
            {{ glance.delta.text }}
          </span>
          <p v-if="glance.subtitle" class="mt-1" :class="[small ? 'line-clamp-2 text-[12px]' : 'line-clamp-2 text-[13px]']" :style="{ color: palette.muted }">
            {{ glance.subtitle }}
          </p>
        </template>

        <!-- progress -->
        <template v-else-if="glance.template === 'progress'">
          <template v-if="glance.style === 'bar' || size === 'medium'">
            <div class="mt-auto" />
            <p class="font-bold leading-none" :style="{ fontSize: `${bigSize(26, 34, 44)}px` }">
              {{ progressText(glance.value, glance.goal) }}<span v-if="glance.unit" class="ml-1 font-semibold" :style="{ fontSize: '0.42em', color: palette.muted }">{{ glance.unit }}</span>
            </p>
            <div class="mt-2 overflow-hidden rounded-full" :style="{ height: small ? '8px' : '10px', background: `${accent}2e` }">
              <div class="h-full rounded-full" :style="{ width: `${Math.max(4, progressFraction(glance.value, glance.goal) * 100)}%`, background: accent }" />
            </div>
            <p v-if="glance.label" class="mt-2 line-clamp-2 text-[12px]" :style="{ color: palette.muted }">{{ glance.label }}</p>
          </template>
          <div v-else class="relative mx-auto aspect-square h-full">
            <svg viewBox="0 0 100 100" class="size-full -rotate-90">
              <circle cx="50" cy="50" r="42" fill="none" :stroke="`${accent}2e`" :stroke-width="small ? 11 : 9" />
              <circle
                cx="50" cy="50" r="42" fill="none" :stroke="accent" :stroke-width="small ? 11 : 9" stroke-linecap="round"
                :stroke-dasharray="`${progressFraction(glance.value, glance.goal) * 263.9} 263.9`"
              />
            </svg>
            <p class="absolute inset-0 flex items-center justify-center font-bold" :style="{ fontSize: `${small ? 18 : 30}px` }">
              {{ progressText(glance.value, glance.goal) }}
            </p>
          </div>
        </template>

        <!-- list -->
        <ul v-else-if="glance.template === 'list'" :class="large ? 'space-y-3' : 'space-y-[3px]'">
          <li v-for="(item, i) in glance.items.slice(0, listRows(size))" :key="i" class="flex items-center gap-2" :style="{ fontSize: `${bigSize(11.5, 13, 15)}px` }">
            <UIcon v-if="item.state === 'done'" name="i-lucide-circle-check" class="size-3 shrink-0" :style="{ color: accent }" />
            <span v-else class="size-1.5 shrink-0 rounded-full" :style="{ background: !item.state || item.state === 'neutral' ? accent : stateColor(item.state) }" />
            <span class="min-w-0 flex-1 truncate font-medium" :class="item.state === 'done' ? 'line-through' : ''" :style="{ color: item.state === 'done' ? palette.muted : palette.heading }">{{ item.label }}</span>
            <span v-if="item.value" class="shrink-0 font-semibold" :style="{ color: item.state ? stateColor(item.state) : palette.heading }">{{ item.value }}</span>
          </li>
        </ul>

        <!-- sparkline -->
        <template v-else-if="glance.template === 'sparkline'">
          <p v-if="glance.value" class="truncate font-bold leading-none" :style="{ fontSize: `${bigSize(24, 30, 40)}px` }">
            {{ glance.value }}<span v-if="glance.unit" class="ml-1 font-semibold" :style="{ fontSize: '0.42em', color: palette.muted }">{{ glance.unit }}</span>
          </p>
          <span
            v-if="glance.delta"
            class="mt-1 inline-flex w-fit items-center rounded-full px-[7px] py-[3px] text-[12px] font-semibold"
            :style="{ color: deltaColor(glance.delta), background: `${deltaColor(glance.delta)}24` }"
          >{{ glance.delta.text }}</span>
          <svg class="mt-1.5 min-h-0 w-full flex-1" viewBox="0 0 100 40" preserveAspectRatio="none">
            <path :d="sparkPath(glance.points, 100, 40)" fill="none" :stroke="accent" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round" />
          </svg>
        </template>

        <!-- countdown -->
        <template v-else-if="glance.template === 'countdown'">
          <div class="mt-auto" />
          <p class="truncate font-bold leading-none" :style="{ fontSize: `${bigSize(30, 40, 52)}px` }">{{ countdownText(glance.target, now) }}</p>
          <p v-if="glance.label" class="mt-1 line-clamp-2 text-[12px]" :style="{ color: palette.muted }">{{ glance.label }}</p>
        </template>

        <!-- quote -->
        <template v-else-if="glance.template === 'quote'">
          <p class="font-medium leading-snug" :class="[small ? 'line-clamp-5 text-[13px]' : large ? 'line-clamp-[12] text-[15px]' : 'line-clamp-4 text-[15px]']">“{{ glance.text }}”</p>
          <p v-if="glance.author" class="mt-auto truncate text-[12px]" :style="{ color: palette.muted }">— {{ glance.author }}</p>
        </template>
      </div>

      <p v-if="stale || large" class="mt-1.5 truncate text-[11px]" :style="{ color: stale ? WARN : palette.muted }">
        {{ updatedLine(glance.updatedAt, now) }}
      </p>
    </div>
  </div>
</template>
