<script setup lang="ts">
// You in the DAO: the membership you hold (votes, wallet, re-sync after a level-up,
// leave), how reputation turns into votes — the five levels, with you on the ladder —
// and the proposals you wrote. Joining itself is the card at the top of the tab.
import type { DaoProposalView } from '~/dao/types'
import { daoFetch } from '~/composables/dao/useDao'
import { explorerAddressUrl, shortAddress } from '~/marketplace/usdc'
import { DAO_MIN_ACCOUNT_AGE_DAYS, DAO_PROPOSE_MIN_WEIGHT, DAO_WEIGHT_BY_LEVEL } from '~/dao/weight'
import { notify } from '~/utils/notify'

defineProps<{ now: number }>()
const emit = defineEmits<{ open: [id: string]; compose: [] }>()
const { t } = useI18n({ useScope: 'global' })
const dao = useDao()
const auth = useAuth()
const mine = ref<DaoProposalView[]>([])

const m = computed(() => dao.membership.value)
const cluster = computed(() => dao.config.value?.cluster ?? 'mainnet-beta')
const levels = Object.entries(DAO_WEIGHT_BY_LEVEL) as [string, number][]
const levelName = (id: string) => t(`account.reputation.level.${id}`, id)

async function loadMine() {
  if (!auth.isAuthenticated.value) {
    mine.value = []
    return
  }
  try {
    mine.value = await daoFetch<DaoProposalView[]>('/api/dao/proposals', { query: { filter: 'mine', limit: 30 } })
  } catch {
    mine.value = []
  }
}

onMounted(loadMine)
watch(() => auth.isAuthenticated.value, loadMine)

function fail(code: string | null) {
  if (!code || code === 'rejected') return
  notify({ level: 'error', title: t(`community.dao.errors.${code}`, t('community.dao.errors.unknown')) })
}

const confirmLeave = ref(false)
async function leave() {
  confirmLeave.value = false
  fail(await dao.leave())
}
async function sync() {
  fail(await dao.syncPower())
}
</script>

<template>
  <div class="grid gap-3 @4xl/dao:grid-cols-2 @4xl/dao:items-start">
    <!-- Your membership -->
    <section v-if="m?.linked && m.wallet" class="dao-panel rounded-2xl p-3.5" data-testid="dao-you-member">
      <div class="flex items-center gap-3">
        <div class="dao-you__votes flex size-14 shrink-0 flex-col items-center justify-center rounded-xl text-primary">
          <span class="text-2xl font-bold tabular-nums leading-none">{{ m.mintedWeight }}</span>
          <span class="mt-0.5 text-[9px] font-semibold uppercase tracking-wider">{{ t('dao.onboard.votesLabel', m.mintedWeight) }}</span>
        </div>
        <div class="min-w-0 flex-1">
          <p class="flex items-center gap-1.5 text-[13px] font-semibold text-highlighted">
            {{ t('dao.you.memberSince') }}
            <UBadge v-if="m.isCouncil" color="warning" variant="subtle" size="sm">{{ t('community.dao.join.council') }}</UBadge>
          </p>
          <p class="text-[11.5px] text-muted">{{ t('community.dao.join.level', { level: levelName(m.level), points: m.points.toLocaleString() }) }}</p>
          <p v-if="m.targetWeight !== m.mintedWeight" class="text-[11px] text-primary">{{ t('community.dao.join.pending', { n: m.targetWeight }) }}</p>
        </div>
      </div>

      <div class="mt-3 flex items-center justify-between gap-2 rounded-lg bg-elevated/60 px-2.5 py-1.5">
        <a
          :href="explorerAddressUrl(m.wallet, cluster)"
          target="_blank"
          rel="noopener"
          class="flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted hover:text-highlighted"
        >
          <UiPhantomMark class="size-3.5 shrink-0" />
          <span class="truncate tabular-nums">{{ shortAddress(m.wallet, 6, 6) }}</span>
          <UIcon name="i-lucide-external-link" class="size-3 shrink-0" />
        </a>
        <div class="flex shrink-0 items-center gap-1">
          <UButton
            size="xs"
            variant="ghost"
            color="neutral"
            icon="i-lucide-refresh-cw"
            :loading="dao.busy.value === 'sync'"
            :label="t('community.dao.join.sync')"
            @click="sync"
          />
          <UPopover v-model:open="confirmLeave">
            <UButton size="xs" variant="ghost" color="neutral" :label="t('community.dao.join.leave')" />
            <template #content>
              <div class="flex max-w-60 flex-col gap-2 p-3">
                <p class="text-[12px] font-semibold text-highlighted">{{ t('dao.you.leaveTitle') }}</p>
                <p class="text-[11px] leading-snug text-muted">{{ t('dao.you.leaveBody') }}</p>
                <div class="flex justify-end gap-1.5">
                  <UButton size="xs" variant="ghost" color="neutral" :label="t('dao.you.leaveCancel')" @click="confirmLeave = false" />
                  <UButton size="xs" color="error" :loading="dao.busy.value === 'leave'" :label="t('community.dao.join.leave')" @click="leave" />
                </div>
              </div>
            </template>
          </UPopover>
        </div>
      </div>
      <p v-if="m.syncError" class="mt-1.5 text-[10.5px] text-error">{{ t('community.dao.join.syncError') }}</p>
    </section>

    <!-- How reputation becomes votes -->
    <section class="dao-panel rounded-2xl p-3.5">
      <p class="text-[12px] font-semibold text-highlighted">{{ t('dao.you.ladderTitle') }}</p>
      <p class="mt-0.5 text-[11px] leading-snug text-muted">{{ t('dao.you.ladderBody', { days: DAO_MIN_ACCOUNT_AGE_DAYS, n: DAO_PROPOSE_MIN_WEIGHT }) }}</p>
      <ol class="mt-3 grid grid-cols-5 gap-1">
        <li
          v-for="[level, weight] in levels"
          :key="level"
          class="dao-rung flex flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-center"
          :class="m && level === m.level ? 'dao-rung--you' : ''"
        >
          <span class="text-[14px] font-bold tabular-nums leading-none text-highlighted">{{ weight }}</span>
          <span class="w-full truncate text-[9.5px] text-dimmed">{{ levelName(level) }}</span>
          <span v-if="m && level === m.level" class="mt-0.5 rounded-full bg-primary px-1.5 text-[8.5px] font-bold uppercase tracking-wider text-inverted">{{ t('dao.you.here') }}</span>
          <span v-else-if="weight >= DAO_PROPOSE_MIN_WEIGHT" class="mt-0.5 text-[8.5px] font-semibold uppercase tracking-wider text-primary/70">{{ t('dao.you.canPropose') }}</span>
        </li>
      </ol>
    </section>

    <!-- What you proposed -->
    <section class="flex flex-col gap-2">
      <div class="flex items-center justify-between gap-2 px-0.5">
        <p class="text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">{{ t('community.dao.you.mine') }}</p>
        <UButton v-if="m?.canPropose && !m.activeProposalId" size="xs" variant="soft" icon="i-lucide-plus" :label="t('community.dao.list.new')" @click="emit('compose')" />
      </div>
      <CommunityDaoProposalCard v-for="p in mine" :key="p.id" :proposal="p" :now="now" @open="emit('open', $event)" />
      <p v-if="!mine.length" class="rounded-xl border border-dashed border-default px-3 py-4 text-center text-[11.5px] text-dimmed">{{ t('dao.you.noProposals') }}</p>
    </section>
  </div>
</template>

<style scoped>
.dao-panel {
  background: color-mix(in oklch, var(--ui-bg-elevated) 38%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.dao-you__votes {
  background: color-mix(in oklch, var(--ui-primary) 13%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 30%, transparent);
}

.dao-rung {
  background: color-mix(in oklch, var(--ui-bg) 70%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.dao-rung--you {
  background: color-mix(in oklch, var(--ui-primary) 10%, var(--ui-bg));
  box-shadow: inset 0 0 0 1.5px var(--ui-primary);
}
</style>
