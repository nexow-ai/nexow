<script setup lang="ts">
// The DAO at a glance: the on-chain USDC treasury, the credits pool, voting members
// and the caller's own voting power.
import { formatUsdc, fromBaseUnits } from '~/marketplace/usdc'

const { t } = useI18n({ useScope: 'global' })
const dao = useDao()

const usdc = computed(() => fromBaseUnits(dao.overview.value?.treasury.usdcUnits ?? '0'))
const credits = computed(() => dao.overview.value?.pool.balance ?? 0)
const members = computed(() => dao.overview.value?.members ?? 0)
const myWeight = computed(() => dao.membership.value?.mintedWeight ?? 0)
const isDevnet = computed(() => dao.config.value?.cluster === 'devnet')
</script>

<template>
  <div class="px-3 pb-3 pt-3">
    <div class="flex items-center justify-between gap-2">
      <div class="flex min-w-0 items-center gap-2">
        <span class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <UIcon name="i-lucide-landmark" class="size-4" />
        </span>
        <div class="min-w-0">
          <p class="truncate text-sm font-semibold text-highlighted">{{ t('community.dao.title') }}</p>
          <p class="truncate text-[11px] text-muted">{{ t('community.dao.live.subtitle') }}</p>
        </div>
      </div>
      <UBadge v-if="isDevnet" color="warning" variant="subtle" size="sm">{{ t('community.dao.live.devnet') }}</UBadge>
    </div>
    <div class="mt-3 grid grid-cols-4 gap-1.5">
      <div class="stat">
        <p class="stat-value">{{ formatUsdc(usdc) }}</p>
        <p class="stat-label">{{ t('community.dao.stats.treasury') }}</p>
      </div>
      <div class="stat">
        <p class="stat-value">{{ credits.toLocaleString() }}</p>
        <p class="stat-label">{{ t('community.dao.stats.pool') }}</p>
      </div>
      <div class="stat">
        <p class="stat-value">{{ members.toLocaleString() }}</p>
        <p class="stat-label">{{ t('community.dao.stats.members') }}</p>
      </div>
      <div class="stat">
        <p class="stat-value text-primary">{{ myWeight }}</p>
        <p class="stat-label">{{ t('community.dao.stats.yourVotes') }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.stat {
  border-radius: 0.6rem;
  border: 1px solid var(--ui-border);
  background: color-mix(in oklch, var(--ui-bg-elevated) 40%, transparent);
  padding: 0.4rem 0.45rem;
  min-width: 0;
}

.stat-value {
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-text-highlighted);
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stat-label {
  margin-top: 1px;
  font-size: 10px;
  color: var(--ui-text-dimmed);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
