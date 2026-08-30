<script setup lang="ts">
// The badge wall: every achievement, rare medal and legendary medal as one
// filterable grid. Shared by the Reputation panel and Account → Profile, so a
// badge looks and reads the same wherever it is found.
//
// Two things this adds over a row of medallions: a card says WHEN it was earned
// (folded out of the unlock log — see unlockDatesFromNotices), and tapping one
// expands it IN PLACE across the grid to say what it means, why it matters, how
// it was earned, and which tier landed on which day. Nothing navigates away, so
// reading three badges in a row costs three taps, not three round trips through
// a modal.
//
// Badges earned before the unlock log existed have no date. That is "earned
// earlier", never "not earned" — the tier the summary computes is the truth
// about ownership; the log only ever adds the date.
import type {
  AchievementState,
  AchievementTier,
  PrestigeState,
  ReputationSummary
} from '~/utils/reputation'
import { badgeRewardCredits, badgeRewardKey } from '~/utils/reputation'
import { unlockDatesFromNotices, type BadgeUnlockDates } from '~/utils/achievementTimeline'
import type { BadgeRewardLedger } from '~/composables/account/useBadgeRewards'

const props = defineProps<{
  summary: ReputationSummary
  /**
   * What the credit ledger has paid per (badge, tier). Optional: without it the
   * wall still prices every tier, it just cannot say which ones have been paid.
   */
  rewards?: BadgeRewardLedger
}>()

const { t, locale } = useI18n({ useScope: 'global' })
const history = useNoticeHistory()
const { relativeTime } = useRelativeTime(() => t('account.notices.now'), { locale: () => locale.value })

// The dates live in the notice log, which every reputation surface shares.
onMounted(() => {
  void history.load()
})

const unlockDates = computed(() => unlockDatesFromNotices(history.entries.value))

type BadgeKind = 'tiered' | 'rare' | 'legendary'
type HexVariant = 'locked' | 'bronze' | 'silver' | 'gold' | 'rare' | 'legend'

interface BadgeCard {
  id: string
  icon: string
  kind: BadgeKind
  /** 0 = locked; prestige medals are 0 or 3. */
  tier: AchievementTier
  earned: boolean
  value: number
  progress: number
  /** Tiered badges: the bar still to clear (null at gold). */
  nextThreshold: number | null
  tiers?: readonly [number, number, number]
  /** Prestige medals: the single bar. */
  threshold?: number
  /** First recorded unlock, or null when it predates the log. */
  since: number | null
  tierDates: BadgeUnlockDates['tiers']
}

const TIER_LEVEL_IDS = ['', 'bronze', 'silver', 'gold'] as const
const TIER_VARIANTS = ['locked', 'bronze', 'silver', 'gold'] as const

function datesFor(id: string): BadgeUnlockDates | undefined {
  return unlockDates.value.get(id)
}

function fromAchievement(badge: AchievementState): BadgeCard {
  const dates = datesFor(badge.id)
  return {
    id: badge.id,
    icon: badge.icon,
    kind: 'tiered',
    tier: badge.tier,
    earned: badge.tier > 0,
    value: badge.value,
    progress: badge.progress,
    nextThreshold: badge.nextThreshold,
    tiers: badge.tiers,
    since: dates?.first ?? null,
    tierDates: dates?.tiers ?? {}
  }
}

function fromPrestige(medal: PrestigeState, kind: 'rare' | 'legendary'): BadgeCard {
  const dates = datesFor(medal.id)
  return {
    id: medal.id,
    icon: medal.icon,
    kind,
    tier: medal.earned ? 3 : 0,
    earned: medal.earned,
    value: medal.value,
    progress: medal.progress,
    nextThreshold: medal.earned ? null : medal.threshold,
    threshold: medal.threshold,
    since: dates?.first ?? null,
    tierDates: dates?.tiers ?? {}
  }
}

const filter = ref<'all' | 'earned' | 'locked'>('all')
const query = ref('')
const expandedId = ref<string | null>(null)

const filterItems = computed(() => [
  { value: 'all', label: t('account.reputation.grid.all'), icon: 'i-lucide-layout-grid' },
  { value: 'earned', label: t('account.reputation.grid.earned'), icon: 'i-lucide-badge-check' },
  { value: 'locked', label: t('account.reputation.grid.locked'), icon: 'i-lucide-lock' }
])

function title(id: string): string {
  return t(`account.reputation.achievements.${id}.title`)
}

function desc(id: string): string {
  return t(`account.reputation.achievements.${id}.desc`)
}

/** The `how` string needs its own thresholds interpolated. */
function howText(card: BadgeCard): string {
  if (card.tiers) {
    return t(`account.reputation.achievements.${card.id}.how`, {
      bronze: card.tiers[0].toLocaleString(),
      silver: card.tiers[1].toLocaleString(),
      gold: card.tiers[2].toLocaleString()
    })
  }
  return t(`account.reputation.achievements.${card.id}.how`, {
    threshold: (card.threshold ?? 0).toLocaleString()
  })
}

function matches(card: BadgeCard): boolean {
  if (filter.value === 'earned' && !card.earned) return false
  if (filter.value === 'locked' && card.earned) return false
  const term = query.value.trim().toLowerCase()
  if (!term) return true
  return title(card.id).toLowerCase().includes(term) || desc(card.id).toLowerCase().includes(term)
}

/**
 * Earned first, most recently earned at the top — the wall reads as a history.
 * Undated badges (earned before the log) sort after the dated ones but still
 * ahead of anything locked; locked badges race by how close they are.
 */
function compareCards(a: BadgeCard, b: BadgeCard): number {
  if (a.earned !== b.earned) return a.earned ? -1 : 1
  if (a.earned) {
    if (a.since != null && b.since != null) return b.since - a.since
    if (a.since != null) return -1
    if (b.since != null) return 1
    return b.tier - a.tier
  }
  return b.progress - a.progress
}

interface BadgeSection {
  key: BadgeKind
  label: string
  cards: BadgeCard[]
  earned: number
  total: number
}

const sections = computed<BadgeSection[]>(() => {
  const tiered = props.summary.achievements.map(fromAchievement)
  const rare = props.summary.rare.map((medal) => fromPrestige(medal, 'rare'))
  const legendary = props.summary.legendary.map((medal) => fromPrestige(medal, 'legendary'))
  return [
    { key: 'tiered' as const, label: t('account.reputation.badges'), all: tiered },
    { key: 'rare' as const, label: t('account.reputation.rare'), all: rare },
    { key: 'legendary' as const, label: t('account.reputation.legendary'), all: legendary }
  ].map(({ key, label, all }) => ({
    key,
    label,
    cards: all.filter(matches).sort(compareCards),
    // The counts describe the WHOLE family, not the filtered view — "3/18
    // earned" must not change because someone typed in the search box.
    earned: all.filter((card) => card.earned).length,
    total: all.length
  }))
})

/** Families with something left to draw — an empty one keeps its heading out of the way. */
const visibleSections = computed(() => sections.value.filter((section) => section.cards.length))

function variantFor(card: BadgeCard): HexVariant {
  if (card.kind === 'legendary') return card.earned ? 'legend' : 'locked'
  if (card.kind === 'rare') return card.earned ? 'rare' : 'locked'
  return TIER_VARIANTS[card.tier] ?? 'locked'
}

function tierLabel(card: BadgeCard): string {
  if (card.kind === 'legendary') return t('account.reputation.level.legend')
  if (card.kind === 'rare') return t('account.reputation.rare')
  if (card.tier <= 0) return t('account.reputation.grid.locked')
  return t(`account.reputation.level.${TIER_LEVEL_IDS[card.tier]}`)
}

function dateLabel(at: number): string {
  return new Date(at).toLocaleDateString(locale.value, {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  })
}

/** The one-line "since" a card face carries; null when there is nothing to say. */
function sinceLabel(card: BadgeCard): string | null {
  if (!card.earned) return null
  if (card.since == null) return t('account.reputation.sinceUnknown')
  return t('account.reputation.since', { date: dateLabel(card.since) })
}

interface LadderRow {
  tier: AchievementTier
  label: string
  threshold: number
  reached: boolean
  at: number | null
  /** Credits this tier pays into the balance. */
  credits: number
  /** The ledger has paid it (only knowable when `rewards` was passed). */
  paid: boolean
}

function isPaid(card: BadgeCard, tier: AchievementTier): boolean {
  return props.rewards?.has(badgeRewardKey(card.id, tier)) ?? false
}

/** Bronze → silver → gold (or the single prestige bar) with the day each landed. */
function ladderRows(card: BadgeCard): LadderRow[] {
  if (card.tiers) {
    return ([1, 2, 3] as const).map((tier) => ({
      tier: tier as AchievementTier,
      label: t(`account.reputation.level.${TIER_LEVEL_IDS[tier]}`),
      threshold: card.tiers![tier - 1]!,
      reached: card.tier >= tier,
      at: card.tierDates[tier] ?? null,
      credits: badgeRewardCredits(card.id, tier),
      paid: isPaid(card, tier)
    }))
  }
  return [{
    tier: 3,
    label: tierLabel(card),
    threshold: card.threshold ?? 0,
    reached: card.earned,
    at: card.tierDates[3] ?? card.since,
    credits: badgeRewardCredits(card.id, 3),
    paid: isPaid(card, 3)
  }]
}

/** What the NEXT bar pays — the face's nudge on a card that is not maxed. */
function nextReward(card: BadgeCard): number {
  if (card.nextThreshold == null) return 0
  const nextTier = (card.kind === 'tiered' ? card.tier + 1 : 3) as AchievementTier
  return badgeRewardCredits(card.id, nextTier)
}

/** Credits this badge has paid so far (ledger when known, else what its tiers are worth). */
function earnedReward(card: BadgeCard): number {
  return ladderRows(card)
    .filter((row) => row.reached && (props.rewards ? row.paid : true))
    .reduce((sum, row) => sum + row.credits, 0)
}

function creditsText(n: number): string {
  return t('account.reputation.reward.credits', { n: n.toLocaleString() })
}

function ariaFor(card: BadgeCard): string {
  const state = card.earned
    ? `${tierLabel(card)}. ${sinceLabel(card) ?? ''}`
    : t('account.reputation.grid.notEarnedYet')
  const action = expandedId.value === card.id
    ? t('account.reputation.grid.collapse')
    : t('account.reputation.grid.expand')
  return `${title(card.id)}. ${state} ${action}`.replace(/\s+/g, ' ').trim()
}

function toggle(card: BadgeCard, event: MouseEvent) {
  const opening = expandedId.value !== card.id
  expandedId.value = opening ? card.id : null
  if (!opening) return
  // An expanding card grows to the full grid width and shoves its neighbours
  // down — keep the thing that was just tapped in view.
  const el = event.currentTarget
  if (!(el instanceof HTMLElement)) return
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  void nextTick(() => {
    el.scrollIntoView?.({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' })
  })
}

function setFilter(next: string | null) {
  filter.value = next === 'earned' || next === 'locked' ? next : 'all'
}

function clearFilters() {
  filter.value = 'all'
  query.value = ''
}

// A filter change can hide the open card; nothing should stay expanded offscreen.
watch([filter, query], () => {
  if (!expandedId.value) return
  const stillVisible = sections.value.some((section) =>
    section.cards.some((card) => card.id === expandedId.value)
  )
  if (!stillVisible) expandedId.value = null
})
</script>

<template>
  <!-- @container, not viewport breakpoints: this wall lives in a ~320px side
       panel on a 1500px screen, and `lg:` would give it three columns there. -->
  <div class="badge-grid @container flex flex-col gap-3" @keydown.esc="expandedId = null">
    <!-- Filter + search -->
    <div class="flex flex-wrap items-center gap-1.5">
      <!-- fill: in a thin panel the three filters share the row and collapse to
           icon-only (with tooltips) rather than overflowing it. -->
      <UiSegmentedControl
        fill
        :model-value="filter"
        :items="filterItems"
        size="xs"
        class="min-w-0 flex-1 basis-40"
        @update:model-value="setFilter"
      />
      <UInput
        v-model="query"
        size="xs"
        icon="i-lucide-search"
        class="ms-auto min-w-28 flex-1 @md:max-w-44"
        :placeholder="t('account.reputation.grid.search')"
        :aria-label="t('account.reputation.grid.search')"
      />
    </div>

    <!-- Nothing left after filtering -->
    <div
      v-if="!visibleSections.length"
      class="flex flex-col items-center gap-2 rounded-xl border border-dashed border-default bg-elevated/20 px-4 py-8 text-center"
    >
      <UIcon name="i-lucide-search-x" class="size-6 text-dimmed" />
      <p class="text-sm text-muted">{{ t('account.reputation.grid.empty') }}</p>
      <UButton
        size="xs"
        color="neutral"
        variant="soft"
        :label="t('account.reputation.grid.clearFilters')"
        @click="clearFilters"
      />
    </div>

    <template v-for="section in visibleSections" :key="section.key">
      <section class="flex flex-col gap-2">
        <div class="flex items-center justify-between px-0.5">
          <p class="text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">
            {{ section.label }}
          </p>
          <span class="text-[11px] tabular-nums text-dimmed">
            {{ t('account.reputation.earnedCount', { earned: section.earned, total: section.total }) }}
          </span>
        </div>

        <!-- One column under ~288px: two cards there leave ~100px each, which is
             narrower than the badge titles they have to carry. -->
        <ul class="grid list-none grid-cols-1 gap-2 p-0 @2xs:grid-cols-2 @lg:grid-cols-3 @3xl:grid-cols-4">
          <li
            v-for="(card, index) in section.cards"
            :key="card.id"
            class="badge-cell flex"
            :class="expandedId === card.id ? 'col-span-full' : ''"
            :style="{ '--d': `${Math.min(index, 12) * 40}ms` }"
          >
            <div
              class="badge-card flex w-full flex-col overflow-hidden rounded-xl border border-default bg-elevated/30 transition-[border-color,background-color,box-shadow] duration-200"
              :class="[
                card.earned ? `badge-card--${variantFor(card)}` : 'badge-card--locked',
                expandedId === card.id ? 'badge-card--open' : ''
              ]"
            >
              <!-- Face: the whole card until it is opened -->
              <button
                type="button"
                class="badge-face group flex w-full items-center gap-2 px-2 py-3 text-center transition-transform duration-200 hover:bg-elevated/40 active:scale-[0.99]"
                :class="expandedId === card.id ? 'text-start' : 'flex-col justify-center'"
                :aria-expanded="expandedId === card.id"
                :aria-label="ariaFor(card)"
                @click="toggle(card, $event)"
              >
                <AccountReputationHex
                  :icon="card.icon"
                  :variant="variantFor(card)"
                  class="transition-transform duration-200 group-hover:scale-105"
                />
                <span class="flex min-w-0 flex-1 flex-col gap-1" :class="expandedId === card.id ? '' : 'items-center'">
                  <span
                    class="text-[12px] font-semibold leading-tight"
                    :class="card.earned ? 'text-highlighted' : 'text-muted'"
                  >
                    {{ title(card.id) }}
                  </span>

                  <!-- Tier pips: a tiered badge's ladder at a glance -->
                  <span v-if="card.kind === 'tiered'" class="flex items-center gap-1" aria-hidden="true">
                    <span
                      v-for="pip in 3"
                      :key="pip"
                      class="size-1.5 rounded-full"
                      :class="card.tier >= pip ? `pip--${pip}` : 'bg-elevated'"
                    />
                  </span>
                  <UBadge
                    v-else
                    :color="card.earned ? 'primary' : 'neutral'"
                    variant="subtle"
                    size="sm"
                    class="w-fit !px-1.5 !py-0 !text-[10px]"
                  >
                    {{ tierLabel(card) }}
                  </UBadge>

                  <!-- Earned: when. Locked: how close. -->
                  <span
                    v-if="card.earned"
                    class="flex items-center gap-1 text-[10px] leading-tight text-dimmed"
                    :class="expandedId === card.id ? '' : 'justify-center'"
                  >
                    <UIcon name="i-lucide-calendar-check" class="size-3 shrink-0" />
                    <span class="truncate">{{ sinceLabel(card) }}</span>
                  </span>
                  <template v-else>
                    <span class="h-1 w-full max-w-24 overflow-hidden rounded-full bg-elevated">
                      <span
                        class="block h-full rounded-full bg-primary/35"
                        :style="{ width: `${Math.round(card.progress * 100)}%` }"
                      />
                    </span>
                    <span class="text-[10px] tabular-nums text-dimmed">
                      {{ t('account.reputation.progressOf', {
                        value: card.value.toLocaleString(),
                        next: (card.nextThreshold ?? card.threshold ?? 0).toLocaleString()
                      }) }}
                    </span>
                    <span
                      v-if="nextReward(card) > 0"
                      class="inline-flex items-center gap-0.5 text-[10px] font-semibold tabular-nums text-primary/80"
                      data-testid="badge-next-reward"
                    >
                      <UIcon name="i-lucide-coins" class="size-3 shrink-0" />
                      {{ creditsText(nextReward(card)) }}
                    </span>
                  </template>
                </span>
                <UIcon
                  v-if="expandedId === card.id"
                  name="i-lucide-chevron-up"
                  class="size-4 shrink-0 text-dimmed"
                />
              </button>

              <!-- Detail: what it means, why it matters, how it was earned, when -->
              <div v-if="expandedId === card.id" class="badge-detail flex flex-col gap-2.5 px-3 pb-3">
                <p
                  v-if="card.earned"
                  class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-lg bg-elevated/50 px-2.5 py-1.5 text-[11px]"
                >
                  <UIcon name="i-lucide-calendar-check" class="size-3.5 shrink-0 text-primary/80" />
                  <span class="font-medium text-highlighted">{{ sinceLabel(card) }}</span>
                  <span v-if="card.since != null" class="tabular-nums text-dimmed">
                    · {{ relativeTime(card.since) }}
                  </span>
                </p>

                <!-- The money: what this badge has paid, and what the next bar pays -->
                <p
                  class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-lg border border-primary/20 bg-primary/5 px-2.5 py-1.5 text-[11px]"
                  data-testid="badge-reward-line"
                >
                  <UIcon name="i-lucide-coins" class="size-3.5 shrink-0 text-primary/80" />
                  <span v-if="card.earned" class="font-medium tabular-nums text-highlighted">
                    {{ t('account.reputation.reward.earnedFromBadge', { n: earnedReward(card).toLocaleString() }) }}
                  </span>
                  <span v-if="nextReward(card) > 0" class="tabular-nums text-muted">
                    <template v-if="card.earned">· </template>{{ t('account.reputation.reward.nextTier', { n: nextReward(card).toLocaleString() }) }}
                  </span>
                </p>

                <div class="grid gap-2 @lg:grid-cols-2">
                  <section class="rounded-lg border border-default bg-elevated/25 px-2.5 py-2 text-start">
                    <p class="text-[10px] font-semibold uppercase tracking-[0.12em] text-dimmed">
                      {{ t('account.reputation.badgeModal.what') }}
                    </p>
                    <p class="mt-0.5 text-[12px] leading-snug text-default">{{ desc(card.id) }}</p>
                  </section>
                  <section class="rounded-lg border border-default bg-elevated/25 px-2.5 py-2 text-start">
                    <p class="text-[10px] font-semibold uppercase tracking-[0.12em] text-dimmed">
                      {{ t('account.reputation.badgeModal.why') }}
                    </p>
                    <p class="mt-0.5 text-[12px] leading-snug text-default">
                      {{ t(`account.reputation.achievements.${card.id}.why`) }}
                    </p>
                  </section>
                  <section class="rounded-lg border border-default bg-elevated/25 px-2.5 py-2 text-start @lg:col-span-2">
                    <p class="text-[10px] font-semibold uppercase tracking-[0.12em] text-dimmed">
                      {{ card.earned
                        ? t('account.reputation.badgeModal.how')
                        : t('account.reputation.badgeModal.howEarn') }}
                    </p>
                    <p class="mt-0.5 text-[12px] leading-snug text-default">{{ howText(card) }}</p>
                  </section>
                </div>

                <!-- Tier ladder: which bar, cleared when -->
                <section class="rounded-lg border border-default bg-elevated/25 px-2.5 py-2">
                  <p class="text-[10px] font-semibold uppercase tracking-[0.12em] text-dimmed">
                    {{ t('account.reputation.grid.ladder') }}
                  </p>
                  <ul class="mt-1.5 flex list-none flex-col gap-1 p-0">
                    <li
                      v-for="row in ladderRows(card)"
                      :key="row.tier"
                      class="flex items-center gap-2 text-[11px]"
                      :class="row.reached ? '' : 'opacity-60'"
                    >
                      <UIcon
                        :name="row.reached ? 'i-lucide-circle-check' : 'i-lucide-circle-dashed'"
                        class="size-3.5 shrink-0"
                        :class="row.reached ? 'text-primary/80' : 'text-dimmed'"
                      />
                      <span class="w-14 shrink-0 font-medium" :class="row.reached ? 'text-highlighted' : 'text-muted'">
                        {{ row.label }}
                      </span>
                      <span class="shrink-0 tabular-nums text-dimmed">
                        {{ t('account.reputation.grid.reach', { n: row.threshold.toLocaleString() }) }}
                      </span>
                      <span
                        class="inline-flex shrink-0 items-center gap-0.5 tabular-nums"
                        :class="row.reached ? (row.paid || !rewards ? 'text-primary/80' : 'text-warning') : 'text-dimmed'"
                        :title="row.reached && rewards && !row.paid ? t('account.reputation.reward.pending') : undefined"
                        data-testid="ladder-reward"
                      >
                        <UIcon
                          :name="row.reached && rewards && !row.paid ? 'i-lucide-clock' : 'i-lucide-coins'"
                          class="size-3 shrink-0"
                        />
                        {{ creditsText(row.credits) }}
                      </span>
                      <span class="ms-auto truncate text-end tabular-nums text-dimmed">
                        <template v-if="row.reached && row.at != null">{{ dateLabel(row.at) }}</template>
                        <template v-else-if="row.reached">{{ t('account.reputation.grid.earlier') }}</template>
                        <template v-else>{{ t('account.reputation.grid.notEarnedYet') }}</template>
                      </span>
                    </li>
                  </ul>
                </section>

                <!-- Progress toward whatever is still ahead -->
                <div v-if="card.nextThreshold != null" class="flex flex-col gap-1">
                  <span class="h-1.5 overflow-hidden rounded-full bg-elevated">
                    <span
                      class="block h-full rounded-full bg-primary/70 transition-[width] duration-500"
                      :style="{ width: `${Math.round(card.progress * 100)}%` }"
                    />
                  </span>
                  <span class="text-[10px] tabular-nums text-dimmed">
                    {{ t('account.reputation.progressOf', {
                      value: card.value.toLocaleString(),
                      next: card.nextThreshold.toLocaleString()
                    }) }}
                  </span>
                </div>
                <p v-else-if="card.kind === 'tiered'" class="text-[10px] font-medium text-primary/80">
                  {{ t('account.reputation.maxTiers') }}
                </p>
              </div>
            </div>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>

<style scoped>
.badge-cell {
  animation: badge-rise 0.45s cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: var(--d, 0ms);
}

.badge-card:hover {
  border-color: color-mix(in oklch, var(--ui-primary) 35%, var(--ui-border));
}

.badge-card--locked {
  opacity: 0.85;
}

.badge-card--rare {
  border-color: color-mix(in oklch, #2f6fd6 45%, var(--ui-border));
  background: linear-gradient(180deg, color-mix(in oklch, #2f6fd6 14%, transparent), transparent 70%);
}

.badge-card--legend {
  border-color: color-mix(in oklch, #7c4dd8 45%, var(--ui-border));
  background: linear-gradient(180deg, color-mix(in oklch, #7c4dd8 14%, transparent), transparent 70%);
}

.badge-card--gold {
  border-color: color-mix(in oklch, #e0b23e 40%, var(--ui-border));
}

.badge-card--open {
  border-color: color-mix(in oklch, var(--ui-primary) 45%, var(--ui-border));
  box-shadow: 0 6px 20px -12px color-mix(in oklch, var(--ui-primary) 60%, transparent);
}

.badge-detail {
  animation: badge-detail-in 0.35s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.badge-face:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--ui-primary) 70%, transparent);
  outline-offset: -2px;
}

.pip--1 { background: #b07a44; }
.pip--2 { background: #aab4c2; }
.pip--3 { background: #e0b23e; }

@keyframes badge-rise {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@keyframes badge-detail-in {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .badge-cell,
  .badge-detail {
    animation: none;
  }
}
</style>
