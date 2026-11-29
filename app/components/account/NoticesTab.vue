<script setup lang="ts">
// Account → Notices: everything the platform has ever told this account — badge
// unlocks, promos, tips, toasts, alerts and errors — read from the durable notice
// store (app/account/noticeDb.ts), so the history is the account's and not the
// device's.
//
// Three layers, coarse to fine: headline tiles (what the account has collected), an
// activity chart (when it happened, split by kind), then the log itself (what was
// said). The kind chips are BOTH the chart's legend and the one filter row — they
// scope the chart and the log together, so the two can never disagree. The range
// control scopes only the chart, and sits in the chart's own header where that is
// unambiguous: the log stays complete, because a history you can only read a window
// of is not a history.
//
// Charts follow the house pattern established by UsageCharts.vue: columns are real
// buttons (hover, keyboard focus and tap all drive the same readout), the axis row
// swaps to that readout at a fixed height so nothing below it moves, and the marks
// take their colour from CSS variables declared once per mode.
import { localizedTradeNotice } from '~/account/tradeNotice'
import type { NoticeEvent, NoticeKind } from '~/account/noticeDb'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'

const { t, te, locale } = useI18n({ useScope: 'global' })
const { relativeTime } = useRelativeTime(() => t('account.notices.now'))
const { entries, loaded, load, clear, markSeen } = useNoticeHistory()

// Opening the tab is reading it: the alert watermark moves (the app-icon badge
// counts alerts newer than it), once the rows are in so nothing lands "unseen".
onMounted(() => { void load().then(markSeen) })

/**
 * Stack + legend order. This IS the palette's safety mechanism, not a preference:
 * only neighbours touch in a stack, and this order was chosen by enumerating every
 * ordering of the six hues and taking the one with the widest adjacent separation.
 * The result validates in BOTH modes (light on #ffffff, dark on #18181b) — lightness
 * band, worst adjacent CVD ΔE 9.6 (over the ≥8 target), normal-vision ΔE 19.1 and
 * contrast ≥3:1 all pass — which is why one set of steps serves both modes here
 * instead of the two-step-sets pattern UsageCharts needs. Do not reorder to taste.
 */
const KIND_ORDER: NoticeKind[] = ['achievement', 'tip', 'promo', 'alert', 'system', 'error']

const KIND_ICON: Record<NoticeKind, string> = {
  achievement: 'i-lucide-award',
  tip: 'i-lucide-lightbulb',
  promo: 'i-lucide-gift',
  alert: 'i-lucide-triangle-alert',
  system: 'i-lucide-info',
  error: 'i-lucide-circle-alert'
}

function kindLabel(kind: NoticeKind): string {
  return t(`account.notices.kinds.${kind}`)
}

/** A row written by a build that knew a kind this one doesn't falls back to 'system'
 *  rather than vanishing from the chart. */
function kindOf(entry: NoticeEvent): NoticeKind {
  return KIND_ORDER.includes(entry.kind) ? entry.kind : 'system'
}

/** The app slug a backend alert came from (ctx.notify writes it into meta) — shown
 *  as a chip so an alert raised by a deployed backend reads apart from the
 *  platform's own. */
/** A trade row in the reader's language (the server wrote it in English); others as stored. */
function wordsOf(entry: NoticeEvent): { title: string; description?: string } {
  return localizedTradeNotice(entry, (key, named) => (te(key) ? t(key, named ?? {}) : key))
}

function appOf(entry: NoticeEvent): string | null {
  if (entry.source !== 'widget-app') return null
  const slug = entry.meta?.app
  return typeof slug === 'string' && slug ? slug : t('account.notices.sourceApp')
}

// ---------------------------------------------------------------------------------
// Filters — one row, scoping the chart and the log together.
// ---------------------------------------------------------------------------------

const activeKinds = ref<Set<NoticeKind>>(new Set())

function toggleKind(kind: NoticeKind) {
  const next = new Set(activeKinds.value)
  if (next.has(kind)) next.delete(kind)
  else next.add(kind)
  activeKinds.value = next
}

/** No chip selected means "everything" — the slice the tab opens on. */
const shown = computed(() =>
  activeKinds.value.size
    ? entries.value.filter((e) => activeKinds.value.has(kindOf(e)))
    : entries.value
)

// Counts are over the WHOLE history, not the filtered slice: a chip has to keep
// saying how much it would bring back, or turning one off would zero its own label.
const countByKind = computed(() => {
  const counts = Object.fromEntries(KIND_ORDER.map((k) => [k, 0])) as Record<NoticeKind, number>
  for (const e of entries.value) counts[kindOf(e)]++
  return counts
})

/** Only offer a chip for a kind the account has actually seen — a row of six filters
 *  on a fresh account is chrome pretending to be data. */
const chips = computed(() => KIND_ORDER.filter((k) => countByKind.value[k] > 0))

// ---------------------------------------------------------------------------------
// Headline tiles
// ---------------------------------------------------------------------------------

function compact(n: number): string {
  return n >= 10_000 ? `${Math.round(n / 1000)}K` : n.toLocaleString(locale.value)
}

/** `kind` picks the tile's swatch from the same variables the columns use, so a tile
 *  and its columns read as the same thing. The all-notices tile has no swatch — it is
 *  every hue at once. */
const tiles = computed<{ key: string, value: number, label: string, kind?: NoticeKind }[]>(() => {
  const c = countByKind.value
  return [
    { key: 'all', value: entries.value.length, label: t('account.notices.statAll') },
    { key: 'achievements', value: c.achievement, label: t('account.notices.statAchievements'), kind: 'achievement' },
    { key: 'attention', value: c.alert + c.error, label: t('account.notices.statAttention'), kind: 'error' },
    { key: 'tips', value: c.tip + c.promo, label: t('account.notices.statTips'), kind: 'tip' }
  ]
})

// ---------------------------------------------------------------------------------
// The activity chart — stacked columns, one per bucket, split by kind.
// ---------------------------------------------------------------------------------

type Range = '7d' | '30d' | '1y'
const range = ref<Range>('30d')

const rangeItems = computed(() => ([
  { value: '7d', label: t('account.notices.range.7d') },
  { value: '30d', label: t('account.notices.range.30d') },
  { value: '1y', label: t('account.notices.range.1y') }
]))

interface Bucket {
  start: number
  end: number
  label: string
  /** The compact form used at the two ends of the axis. */
  short: string
  counts: Record<NoticeKind, number>
  total: number
}

/**
 * The empty buckets for the active range, oldest → newest. Built by stepping the
 * local calendar (not `now - n * 86400000`) so a DST shift can't slide a day's worth
 * of notices into its neighbour.
 */
function buildBuckets(now: Date): Bucket[] {
  const empty = () => Object.fromEntries(KIND_ORDER.map((k) => [k, 0])) as Record<NoticeKind, number>
  const out: Bucket[] = []
  if (range.value === '1y') {
    for (let i = 0; i < 12; i++) {
      const start = new Date(now.getFullYear(), now.getMonth() - 11 + i, 1)
      const end = new Date(now.getFullYear(), now.getMonth() - 10 + i, 1)
      out.push({
        start: start.getTime(),
        end: end.getTime(),
        label: start.toLocaleDateString(locale.value, { month: 'long', year: 'numeric' }),
        short: start.toLocaleDateString(locale.value, { month: 'short' }),
        counts: empty(),
        total: 0
      })
    }
    return out
  }
  const days = range.value === '7d' ? 7 : 30
  for (let i = 0; i < days; i++) {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1) + i)
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 2) + i)
    out.push({
      start: start.getTime(),
      end: end.getTime(),
      label: start.toLocaleDateString(locale.value, { weekday: 'short', day: 'numeric', month: 'short' }),
      short: start.toLocaleDateString(locale.value, { day: 'numeric', month: 'short' }),
      counts: empty(),
      total: 0
    })
  }
  return out
}

const buckets = computed<Bucket[]>(() => {
  const out = buildBuckets(new Date())
  const first = out[0]?.start ?? 0
  for (const e of shown.value) {
    if (e.at < first) continue
    // Buckets run oldest → newest and notices arrive newest-first, so walk from the end.
    for (let i = out.length - 1; i >= 0; i--) {
      const b = out[i]!
      if (e.at >= b.start && e.at < b.end) {
        b.counts[kindOf(e)]++
        b.total++
        break
      }
    }
  }
  return out
})

const peak = computed(() => Math.max(0, ...buckets.value.map((b) => b.total)))
const chartTotal = computed(() => buckets.value.reduce((n, b) => n + b.total, 0))

/**
 * The stacked segments of one column, as percentages of the peak column.
 *
 * The 2px separator is a transparent border INSIDE each segment (background clipped
 * to the padding box), not a flex gap: a flex gap makes the segments shrink to fit
 * the column, so every multi-kind column would render a few percent short — a chart
 * that quietly misstates its own values. `min-height` then keeps a count of 1 visible
 * beside a tall peak; it overstates the smallest segments by a pixel or two, which is
 * the accepted cost of not drawing them as nothing. The readout and the log below
 * carry the exact counts either way.
 */
function segments(bucket: Bucket) {
  const kinds = KIND_ORDER.filter((k) => bucket.counts[k] > 0)
  return kinds.map((k, i) => ({
    kind: k,
    height: peak.value > 0 ? (bucket.counts[k] / peak.value) * 100 : 0,
    /** The bottom-most segment stands on the baseline and needs no gap under it. */
    gap: i < kinds.length - 1
  }))
}

// Hover and focus preview a bucket; a tap pins it, which is the only way to read a
// column on touch.
const hoveredBucket = ref<number | null>(null)
const pinnedBucket = ref<number | null>(null)
const activeBucket = computed(() => hoveredBucket.value ?? pinnedBucket.value)

/** The active column as one line: when, how many, and of what. */
function bucketDetail(index: number): string {
  const b = buckets.value[index]
  if (!b) return ''
  const parts = KIND_ORDER
    .filter((k) => b.counts[k] > 0)
    .map((k) => `${b.counts[k]} ${kindLabel(k).toLocaleLowerCase(locale.value)}`)
  const head = `${b.label} · ${t('account.notices.chartCount', { n: b.total })}`
  return parts.length ? `${head} · ${parts.join(', ')}` : head
}

// ---------------------------------------------------------------------------------
// The log
// ---------------------------------------------------------------------------------

// Clearing the log is destructive → the button asks once (reverts after 3s).
const confirmingClear = ref(false)
let confirmTimer: ReturnType<typeof setTimeout> | null = null
function onClear() {
  if (!confirmingClear.value) {
    confirmingClear.value = true
    confirmTimer = setTimeout(() => {
      confirmingClear.value = false
      confirmTimer = null
    }, 3000)
    return
  }
  if (confirmTimer) clearTimeout(confirmTimer)
  confirmTimer = null
  confirmingClear.value = false
  void clear()
}
onBeforeUnmount(() => {
  if (confirmTimer) clearTimeout(confirmTimer)
})
</script>

<template>
  <div class="notice-history flex flex-col gap-2">
    <div class="flex items-start justify-between gap-2 px-1">
      <p class="text-xs text-muted">{{ t('account.notices.hint') }}</p>
      <UTooltip v-if="entries.length" :text="t('account.notices.clear')">
        <UButton
          icon="i-lucide-trash-2"
          :label="confirmingClear ? t('account.notices.clearConfirm') : undefined"
          :color="confirmingClear ? 'error' : 'neutral'"
          :variant="confirmingClear ? 'soft' : 'ghost'"
          size="3xs"
          :square="!confirmingClear"
          :aria-label="t('account.notices.clear')"
          @click="onClear"
        />
      </UTooltip>
    </div>

    <div v-if="!entries.length && !loaded" class="flex flex-col gap-3 p-2" aria-busy="true">
      <div class="grid grid-cols-4 gap-1.5">
        <USkeleton v-for="n in 4" :key="n" class="h-12 rounded-md" />
      </div>
      <USkeleton class="h-24 w-full rounded-lg" />
      <UiLoadingSkeleton :rows="4" />
    </div>

    <div v-else-if="!entries.length" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
      <UIcon name="i-lucide-bell-off" class="size-8 text-dimmed" />
      <p class="text-sm text-muted">{{ t('account.notices.empty') }}</p>
    </div>

    <template v-else>
      <!-- Headline tiles: what the account has collected, all time. -->
      <dl class="grid grid-cols-4 gap-1.5">
        <div v-for="tile in tiles" :key="tile.key" class="rounded-md border border-default px-2 py-1.5">
          <dt class="flex items-center gap-1 text-[10px] leading-tight text-dimmed">
            <span v-if="tile.kind" class="size-1.5 shrink-0 rounded-full" :class="`k-${tile.kind}`" />
            <span class="min-w-0 truncate">{{ tile.label }}</span>
          </dt>
          <dd class="text-sm font-semibold text-highlighted">{{ compact(tile.value) }}</dd>
        </div>
      </dl>

      <!-- One filter row above everything it scopes; doubles as the chart legend. -->
      <div v-if="chips.length > 1" class="flex flex-wrap items-center gap-1 px-0.5">
        <button
          v-for="kind in chips"
          :key="kind"
          type="button"
          class="flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] transition-colors"
          :class="!activeKinds.size || activeKinds.has(kind)
            ? 'border-accented text-default'
            : 'border-default text-dimmed opacity-60'"
          :aria-pressed="!activeKinds.size || activeKinds.has(kind)"
          @click="toggleKind(kind)"
        >
          <span class="size-2 shrink-0 rounded-[2px]" :class="`k-${kind}`" />
          {{ kindLabel(kind) }}
          <span class="tabular-nums text-dimmed">{{ countByKind[kind] }}</span>
        </button>
      </div>

      <!-- Activity: one stacked column per bucket, split by kind. -->
      <section class="rounded-md border border-default p-2">
        <div class="mb-1.5 flex items-center justify-between gap-2">
          <h3 class="min-w-0 truncate text-xs font-medium text-muted">
            {{ t('account.notices.chartTitle') }}
          </h3>
          <UiSegmentedControl
            :model-value="range"
            :items="rangeItems"
            size="xs"
            class="shrink-0"
            @update:model-value="range = ($event as Range) ?? '30d'; pinnedBucket = null"
          />
        </div>

        <div class="flex h-16 items-end gap-[2px] border-b border-default" @mouseleave="hoveredBucket = null">
          <button
            v-for="(bucket, i) in buckets"
            :key="bucket.start"
            type="button"
            class="flex h-full min-w-0 flex-1 items-end justify-center"
            :aria-label="bucketDetail(i)"
            :aria-pressed="pinnedBucket === i"
            @mouseenter="hoveredBucket = i"
            @focus="hoveredBucket = i"
            @blur="hoveredBucket = null"
            @click="pinnedBucket = pinnedBucket === i ? null : i"
          >
            <span
              v-if="bucket.total"
              class="flex h-full w-full max-w-[18px] flex-col justify-end"
              :class="{ 'is-active': activeBucket === i }"
            >
              <span
                v-for="(seg, s) in segments(bucket)"
                :key="seg.kind"
                class="notice-seg block w-full shrink-0"
                :class="[`k-${seg.kind}`, s === 0 ? 'rounded-t-[4px]' : '']"
                :style="{
                  height: `${seg.height}%`,
                  borderBottomWidth: seg.gap ? '2px' : '0'
                }"
              />
            </span>
            <span v-else class="notice-zero w-full max-w-[18px]" />
          </button>
        </div>

        <!-- Axis, or the active column's readout. Fixed height: no jump on hover.
             The axis names its two ENDS rather than labelling every column: at 30
             columns in a side panel each slot is ~10px, and a per-column date would
             truncate to nothing. -->
        <div class="mt-1 flex h-4 items-center justify-between gap-2 text-[10px] text-dimmed">
          <span v-if="activeBucket !== null" class="min-w-0 flex-1 truncate text-muted">
            {{ bucketDetail(activeBucket) }}
          </span>
          <template v-else-if="chartTotal">
            <span class="min-w-0 truncate">{{ buckets[0]?.short }}</span>
            <span class="min-w-0 shrink-0 truncate">{{ buckets.at(-1)?.short }}</span>
          </template>
          <span v-else class="min-w-0 flex-1 truncate">{{ t('account.notices.chartEmpty') }}</span>
        </div>
      </section>

      <ul class="flex flex-col">
        <li
          v-for="entry in shown"
          :key="entry.id"
          class="flex items-start gap-2 border-b border-default px-1 py-2.5 last:border-b-0"
        >
          <UIcon :name="KIND_ICON[kindOf(entry)]" class="mt-0.5 size-3.5 shrink-0" :class="`k-ink-${kindOf(entry)}`" />
          <div class="min-w-0 flex-1">
            <p class="text-xs font-medium leading-5 text-highlighted">{{ wordsOf(entry).title }}</p>
            <p v-if="wordsOf(entry).description" class="text-xs leading-5 text-muted">{{ wordsOf(entry).description }}</p>
            <p class="flex items-center gap-1 text-[10px] leading-4 text-dimmed">
              <span>{{ kindLabel(kindOf(entry)) }}</span>
              <span
                v-if="appOf(entry)"
                class="inline-flex items-center gap-0.5 rounded-sm border border-default px-1 text-[9px] leading-3.5 text-muted"
              >
                <UIcon name="i-lucide-server" class="size-2.5" />
                {{ appOf(entry) }}
              </span>
            </p>
          </div>
          <span class="shrink-0 pt-0.5 text-[10px] text-dimmed">{{ relativeTime(entry.at) }}</span>
        </li>
      </ul>

      <p v-if="!shown.length" class="p-6 text-center text-xs text-muted">
        {{ t('account.notices.emptyFiltered') }}
      </p>
    </template>
  </div>
</template>

<style scoped>
/* Fixed hues, NOT the account's accent: the accent is a user setting, and a chart
   whose series repaint when someone changes their theme stops meaning anything.
   Colour follows the kind, always.

   Validated with the dataviz six checks against both surfaces (see KIND_ORDER):
   lightness band, chroma floor, adjacent CVD separation, normal-vision floor and
   ≥3:1 contrast all pass in light and dark — so one set of steps is a deliberate
   selection here, not an unchecked flip.

   `system` is the one slot deliberately below the chroma floor: it is the routine
   chatter everything else has to stand out against, so it must not compete for the
   identity channel. It still clears CVD separation and contrast against its
   neighbours — it recedes, it does not disappear. */
.notice-history {
  --k-achievement: #00a63e;
  --k-tip: #2b7fff;
  --k-promo: #f6339a;
  --k-alert: #e17100;
  --k-system: #71717b;
  --k-error: #fb2c36;
}

.k-achievement { background: var(--k-achievement); }
.k-tip { background: var(--k-tip); }
.k-promo { background: var(--k-promo); }
.k-alert { background: var(--k-alert); }
.k-system { background: var(--k-system); }
.k-error { background: var(--k-error); }

/* The log's row icons are marks, not text, so they may carry the kind's hue. */
.k-ink-achievement { color: var(--k-achievement); }
.k-ink-tip { color: var(--k-tip); }
.k-ink-promo { color: var(--k-promo); }
.k-ink-alert { color: var(--k-alert); }
.k-ink-system { color: var(--k-system); }
.k-ink-error { color: var(--k-error); }

/* The separator is the surface showing through a transparent border, never a stroke
   drawn around the fill (see segments()). */
.notice-seg {
  min-height: 4px;
  border-bottom-style: solid;
  border-color: transparent;
  background-clip: padding-box;
  transition: filter 0.15s ease;
}
.is-active .notice-seg {
  filter: brightness(1.12);
}

/* A bucket with nothing in it: a hairline stub on the baseline, so "nothing
   happened" is visibly different from "no data at all". */
.notice-zero {
  height: 2px;
  border-radius: 1px;
  background: color-mix(in oklch, var(--ui-text-dimmed) 35%, transparent);
}
</style>
