<script setup lang="ts">
// The DAO in charts: votes cast per day, who holds the votes, how decisions have gone,
// what gets proposed, and the credits pool over time. Each card leads with its one
// number, then the chart; every chart has a hover/focus tooltip and a hidden table.
// Forms follow the data's job — daily counts as columns, an ordinal split as one tall
// segmented bar on a single ramp, a few parts compared as ranked bars, a balance over
// time as an area — and colour comes last, from the validated --dao-c-* tokens.
import { compact } from '~/dao/charts'

const { t, locale } = useI18n({ useScope: 'global' })
const dao = useDao()
const s = computed(() => dao.stats.value)

const dayLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(locale.value, { month: 'short', day: 'numeric', timeZone: 'UTC' })

// --- votes per day ----------------------------------------------------------------
const votePoints = computed(() => (s.value?.votesByDay ?? []).map(d => ({
  label: dayLabel(d.day),
  value: d.votes,
  detail: t('dao.insights.votesTip', { day: dayLabel(d.day), weight: d.weight.toLocaleString() })
})))
const votesTotal = computed(() => votePoints.value.reduce((n, p) => n + p.value, 0))

// --- who holds the votes ---------------------------------------------------------
const RAMP: Record<string, { color: string; ink: 'light' | 'dark' }> = {
  silver: { color: 'var(--dao-c-seq-1)', ink: 'dark' },
  gold: { color: 'var(--dao-c-seq-2)', ink: 'dark' },
  platinum: { color: 'var(--dao-c-seq-3)', ink: 'light' },
  legend: { color: 'var(--dao-c-seq-4)', ink: 'light' }
}
const levelParts = computed(() => (s.value?.powerByLevel ?? [])
  .filter(l => l.level !== 'bronze')
  .map(l => ({
    key: l.level,
    label: t(`account.reputation.level.${l.level}`, l.level),
    value: l.weight,
    color: RAMP[l.level]?.color ?? 'var(--dao-c-accent)',
    ink: RAMP[l.level]?.ink ?? 'light',
    detail: t('dao.insights.levelTip', { level: t(`account.reputation.level.${l.level}`, l.level), n: l.members }, l.members)
  })))
const powerTotal = computed(() => levelParts.value.reduce((n, p) => n + p.value, 0))
const memberTotal = computed(() => (s.value?.powerByLevel ?? []).reduce((n, l) => n + l.members, 0))

// --- decisions -------------------------------------------------------------------
const outcomeRows = computed(() => {
  const o = s.value?.outcomes
  if (!o) return []
  return [
    { key: 'passed', label: t('dao.insights.outcomes.passed'), value: o.passed, icon: 'i-lucide-check-circle-2' },
    { key: 'defeated', label: t('dao.insights.outcomes.defeated'), value: o.defeated, icon: 'i-lucide-x-circle' },
    { key: 'vetoed', label: t('dao.insights.outcomes.vetoed'), value: o.vetoed, icon: 'i-lucide-shield-x' },
    { key: 'cancelled', label: t('dao.insights.outcomes.cancelled'), value: o.cancelled, icon: 'i-lucide-circle-slash' }
  ]
})
const decided = computed(() => outcomeRows.value.reduce((n, r) => n + r.value, 0))
const passRate = computed(() => (decided.value ? Math.round(((s.value?.outcomes.passed ?? 0) / decided.value) * 100) : null))

// --- what gets proposed ----------------------------------------------------------
const kindRows = computed(() => Object.entries(s.value?.byKind ?? {})
  .filter(([kind]) => kind !== 'bounty_payout')
  .map(([kind, n]) => ({ key: kind, label: t(`community.dao.kinds.${kind}`), value: n })))
const proposedTotal = computed(() => kindRows.value.reduce((n, r) => n + r.value, 0))

// --- credits pool ----------------------------------------------------------------
const poolPoints = computed(() => (s.value?.poolSeries ?? []).map(p => ({ t: Date.parse(p.at), value: p.balance })))
const poolNow = computed(() => dao.overview.value?.pool.balance ?? 0)
</script>

<template>
  <div class="flex flex-col gap-3" data-testid="dao-insights">
    <div v-if="!s" class="flex flex-col gap-3" aria-busy="true">
      <div v-for="i in 3" :key="i" class="dao-skel h-36 rounded-2xl" />
    </div>

    <template v-else>
      <!-- Votes cast per day -->
      <section class="dao-insight rounded-2xl p-3.5">
        <header class="flex items-end justify-between gap-2">
          <div class="min-w-0">
            <p class="text-[12.5px] font-semibold text-highlighted">{{ t('dao.insights.votesTitle') }}</p>
            <p class="text-[11px] text-dimmed">{{ t('dao.insights.last14') }}</p>
          </div>
          <p class="dao-insight__figure text-[22px] font-bold leading-none text-highlighted">{{ compact(votesTotal) }}</p>
        </header>
        <div class="mt-3">
          <CommunityDaoChartColumns :points="votePoints" :title="t('dao.insights.votesTitle')" :empty-label="t('dao.insights.votesEmpty')" />
        </div>
      </section>

      <!-- Who holds the votes -->
      <section class="dao-insight rounded-2xl p-3.5">
        <header class="flex items-end justify-between gap-2">
          <div class="min-w-0">
            <p class="text-[12.5px] font-semibold text-highlighted">{{ t('dao.insights.powerTitle') }}</p>
            <p class="text-[11px] text-dimmed">{{ t('dao.insights.powerSub', { members: memberTotal.toLocaleString() }, memberTotal) }}</p>
          </div>
          <p class="dao-insight__figure text-[22px] font-bold leading-none text-highlighted">{{ compact(powerTotal) }}</p>
        </header>
        <div class="mt-3">
          <CommunityDaoChartSegmented :parts="levelParts" :title="t('dao.insights.powerTitle')" :empty-label="t('dao.insights.powerEmpty')" />
        </div>
      </section>

      <!-- Decisions + what gets proposed -->
      <section class="dao-insight rounded-2xl p-3.5">
        <header class="flex items-end justify-between gap-2">
          <div class="min-w-0">
            <p class="text-[12.5px] font-semibold text-highlighted">{{ t('dao.insights.decisionsTitle') }}</p>
            <p class="text-[11px] text-dimmed">{{ t('dao.insights.decisionsSub', { n: decided }, decided) }}</p>
          </div>
          <p v-if="passRate !== null" class="text-right">
            <span class="dao-insight__figure block text-[22px] font-bold leading-none text-highlighted">{{ passRate }}%</span>
            <span class="text-[10px] text-dimmed">{{ t('dao.insights.passRate') }}</span>
          </p>
        </header>
        <div class="mt-3">
          <CommunityDaoChartRanked v-if="decided" :rows="outcomeRows" :title="t('dao.insights.decisionsTitle')" />
          <p v-else class="rounded-lg border border-dashed border-default px-3 py-3 text-center text-[11px] text-dimmed">{{ t('dao.insights.decisionsEmpty') }}</p>
        </div>
        <template v-if="proposedTotal">
          <p class="mt-4 text-[11px] font-semibold uppercase tracking-[0.08em] text-dimmed">{{ t('dao.insights.kindsTitle', { n: proposedTotal }, proposedTotal) }}</p>
          <div class="mt-2">
            <CommunityDaoChartRanked :rows="kindRows" :title="t('dao.insights.kindsTitle', { n: proposedTotal }, proposedTotal)" />
          </div>
        </template>
      </section>

      <!-- Credits pool -->
      <section class="dao-insight rounded-2xl p-3.5">
        <header class="flex items-end justify-between gap-2">
          <div class="min-w-0">
            <p class="text-[12.5px] font-semibold text-highlighted">{{ t('dao.insights.poolTitle') }}</p>
            <p class="text-[11px] text-dimmed">{{ t('dao.insights.poolSub') }}</p>
          </div>
          <p class="dao-insight__figure text-[22px] font-bold leading-none text-highlighted">{{ compact(poolNow) }}</p>
        </header>
        <div class="mt-3">
          <CommunityDaoChartArea :points="poolPoints" :title="t('dao.insights.poolTitle')" :empty-label="t('dao.insights.poolEmpty')" />
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.dao-insight {
  background: color-mix(in oklch, var(--ui-bg-elevated) 38%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.dao-insight__figure {
  font-family: var(--nexow-font-display, inherit);
  letter-spacing: -0.02em;
}

.dao-skel {
  background: linear-gradient(90deg, var(--ui-bg-elevated) 0%, color-mix(in oklch, var(--ui-bg-elevated) 40%, transparent) 50%, var(--ui-bg-elevated) 100%);
  background-size: 200% 100%;
  animation: dao-skel 1.4s ease-in-out infinite;
  opacity: 0.6;
}

@keyframes dao-skel { to { background-position: -200% 0; } }

@media (prefers-reduced-motion: reduce) {
  .dao-skel { animation: none; }
}
</style>
