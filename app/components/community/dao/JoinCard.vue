<script setup lang="ts">
// Membership: join with a Phantom wallet, see the voting power your reputation
// earns, re-sync it after a level-up, or leave.
//
// Voting power is soulbound NXREP minted by Nexow from reputation — the card says
// so before anyone signs, along with the one thing joining makes public: votes are
// on the Solana chain, tied to the wallet.
import { notify } from '~/utils/notify'
import { explorerAddressUrl, shortAddress } from '~/marketplace/usdc'
import { DAO_MIN_ACCOUNT_AGE_DAYS, DAO_WEIGHT_BY_LEVEL } from '~/dao/weight'

const { t } = useI18n({ useScope: 'global' })
const dao = useDao()
const auth = useAuth()
const wallet = useSolanaWallet()
const { openAuth } = useAuthModal()

const m = computed(() => dao.membership.value)
const cluster = computed(() => dao.config.value?.cluster ?? 'mainnet-beta')
const levels = Object.entries(DAO_WEIGHT_BY_LEVEL)

const reasonText = computed(() => {
  const r = m.value?.reason
  if (r === 'too_new') {
    return m.value?.eligibleAt
      ? t('community.dao.join.tooNewUntil', { date: new Date(m.value.eligibleAt).toLocaleDateString() })
      : t('community.dao.join.tooNew', { n: DAO_MIN_ACCOUNT_AGE_DAYS })
  }
  if (r === 'bronze') return t('community.dao.join.bronze')
  return ''
})

function fail(code: string | null) {
  if (!code) return
  if (code === 'rejected') return
  notify({ level: 'error', title: t(`community.dao.errors.${code}`, t('community.dao.errors.unknown')) })
}

async function join() {
  fail(await dao.join())
}
async function leave() {
  fail(await dao.leave())
}
async function sync() {
  fail(await dao.syncPower())
}
</script>

<template>
  <div class="rounded-xl border border-default bg-elevated/30 p-3">
    <div class="flex items-center gap-2">
      <span class="flex size-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
        <UIcon name="i-lucide-badge-check" class="size-4" />
      </span>
      <p class="text-[12px] font-semibold text-highlighted">{{ t('community.dao.join.title') }}</p>
      <UBadge v-if="m?.isCouncil" color="warning" variant="subtle" size="sm" class="ml-auto">{{ t('community.dao.join.council') }}</UBadge>
    </div>

    <!-- Signed out -->
    <template v-if="!auth.isAuthenticated.value">
      <p class="mt-2 text-[12px] leading-snug text-muted">{{ t('community.dao.join.signedOut') }}</p>
      <UButton class="mt-2" size="xs" :label="t('community.dao.join.signIn')" @click="openAuth('email')" />
    </template>

    <template v-else-if="m">
      <!-- Power: what you hold and what your reputation earns -->
      <div class="mt-2.5 flex items-end gap-3">
        <div>
          <p class="text-xl font-semibold tabular-nums text-highlighted">{{ m.linked ? m.mintedWeight : m.targetWeight }}</p>
          <p class="text-[10px] text-dimmed">{{ m.linked ? t('community.dao.join.votesHeld') : t('community.dao.join.votesEarned') }}</p>
        </div>
        <div class="min-w-0 flex-1 text-[11px] leading-snug text-muted">
          <p>{{ t('community.dao.join.level', { level: t(`account.reputation.levels.${m.level}`, m.level), points: m.points.toLocaleString() }) }}</p>
          <p v-if="m.linked && m.targetWeight !== m.mintedWeight" class="text-primary">{{ t('community.dao.join.pending', { n: m.targetWeight }) }}</p>
          <p v-if="reasonText" class="text-warning">{{ reasonText }}</p>
        </div>
      </div>

      <!-- Linked -->
      <template v-if="m.linked && m.wallet">
        <div class="mt-2.5 flex items-center justify-between gap-2 rounded-lg bg-elevated/60 px-2.5 py-1.5">
          <a
            :href="explorerAddressUrl(m.wallet, cluster)"
            target="_blank"
            rel="noopener"
            class="flex min-w-0 items-center gap-1.5 text-[11px] text-muted hover:text-highlighted"
          >
            <UiPhantomMark class="size-3.5 shrink-0" />
            <span class="truncate tabular-nums">{{ shortAddress(m.wallet, 6, 6) }}</span>
          </a>
          <div class="flex shrink-0 items-center gap-1">
            <UButton
              size="2xs"
              variant="ghost"
              color="neutral"
              icon="i-lucide-refresh-cw"
              :loading="dao.busy.value === 'sync'"
              :label="t('community.dao.join.sync')"
              @click="sync"
            />
            <UButton
              size="2xs"
              variant="ghost"
              color="neutral"
              :loading="dao.busy.value === 'leave'"
              :label="t('community.dao.join.leave')"
              @click="leave"
            />
          </div>
        </div>
        <p v-if="m.syncError" class="mt-1.5 text-[10px] text-error">{{ t('community.dao.join.syncError') }}</p>
      </template>

      <!-- Not linked -->
      <template v-else>
        <p class="mt-2.5 text-[11px] leading-snug text-muted">{{ t('community.dao.join.explain') }}</p>
        <ul class="mt-2 grid grid-cols-5 gap-1 text-center">
          <li v-for="[level, weight] in levels" :key="level" class="rounded-md bg-elevated/60 px-1 py-1" :class="level === m.level ? 'ring-1 ring-primary/60' : ''">
            <p class="text-[11px] font-semibold tabular-nums text-highlighted">{{ weight }}</p>
            <p class="truncate text-[9px] text-dimmed">{{ t(`account.reputation.levels.${level}`, level) }}</p>
          </li>
        </ul>
        <p class="mt-2 flex items-start gap-1.5 text-[10px] leading-snug text-dimmed">
          <UIcon name="i-lucide-eye" class="mt-px size-3 shrink-0" />
          {{ t('community.dao.join.publicNotice') }}
        </p>
        <div class="mt-2.5">
          <UButton
            v-if="wallet.installed.value"
            size="xs"
            icon="i-lucide-wallet"
            :loading="dao.busy.value === 'join'"
            :label="t('community.dao.join.cta')"
            @click="join"
          />
          <UButton
            v-else-if="wallet.canHandOff.value"
            size="xs"
            icon="i-lucide-smartphone"
            :label="t('community.dao.join.openInPhantom')"
            @click="wallet.openInPhantom()"
          />
          <UButton
            v-else
            size="xs"
            icon="i-lucide-download"
            to="https://phantom.app/download"
            target="_blank"
            :label="t('community.dao.join.installPhantom')"
          />
        </div>
      </template>
    </template>

    <div v-else class="flex justify-center py-3">
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
    </div>
  </div>
</template>
