<script setup lang="ts">
// Both treasuries:
//   * the on-chain USDC treasury — a Realms native treasury no key controls; only a
//     passed proposal can move it. Anyone can donate to it from Phantom.
//   * the credits pool — Nexow credits members contribute; passed grants, bounties
//     and creator reward rounds pay out of it.
// Plus the treasury's USDC over time (from the chain) with its latest movements, the
// bounty board and the recent on-chain activity. Wide: the money on the left, the
// pool, fee and bounties on the right.
import type { DaoBountyView, DaoTreasuryHistory } from '~/dao/types'
import { daoErrorCode, daoFetch } from '~/composables/dao/useDao'
import { lamportsToSol, usdcUnitsLabel } from '~/dao/display'
import { explorerAddressUrl, explorerTxUrl, formatUsdc, parsePrice, shortAddress } from '~/marketplace/usdc'
import { PayError, payWithWallet } from '~/marketplace/solana'
import { notify } from '~/utils/notify'

const emit = defineEmits<{ open: [id: string] }>()

const { t } = useI18n({ useScope: 'global' })
const dao = useDao()
const auth = useAuth()
const wallet = useSolanaWallet()
const { openAuth } = useAuthModal()

const cluster = computed(() => dao.config.value?.cluster ?? 'mainnet-beta')
const ov = computed(() => dao.overview.value)
const treasuryUsdc = computed(() => usdcUnitsLabel(ov.value?.treasury.usdcUnits))
const escrowUsdc = computed(() => usdcUnitsLabel(ov.value?.escrow.usdcUnits))
const feePct = computed(() => (ov.value?.feeBps ?? 0) / 100)

const contribution = ref('')
const donation = ref('')
const donating = ref(false)
const bounties = ref<(DaoBountyView & { title: string })[]>([])

async function loadBounties() {
  try {
    bounties.value = await daoFetch('/api/dao/bounties', { query: { status: 'active' } })
  } catch {
    bounties.value = []
  }
}
const history = ref<DaoTreasuryHistory | null>(null)
async function loadHistory() {
  try {
    history.value = await daoFetch<DaoTreasuryHistory>('/api/dao/treasury/history')
  } catch {
    history.value = { series: [], flows: [] }
  }
}
const historyPoints = computed(() => (history.value?.series ?? []).map(p => ({ t: p.t, value: p.usdc })))
const inflow30 = computed(() => {
  const since = Date.now() - 30 * 86_400_000
  return (history.value?.flows ?? []).filter(f => f.direction === 'in' && f.t >= since).reduce((n, f) => n + f.usdc, 0)
})
const ago = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

onMounted(() => {
  void dao.loadOverview()
  void loadBounties()
  void loadHistory()
})

async function contribute() {
  if (!auth.isAuthenticated.value) return openAuth('email')
  const amount = Math.floor(Number(contribution.value))
  if (!Number.isFinite(amount) || amount <= 0) return
  const code = await dao.contribute(amount)
  if (code) notify({ level: 'error', title: t(`community.dao.errors.${code}`, t('community.dao.errors.unknown')) })
  else {
    contribution.value = ''
    notify({ level: 'success', title: t('community.dao.treasury.contributed', { n: amount.toLocaleString() }) })
  }
}

async function donate() {
  const amount = parsePrice(donation.value)
  const treasury = dao.config.value?.treasury.native
  const mint = dao.config.value?.usdcMint
  if (!amount || !treasury || !mint) return
  donating.value = true
  try {
    // Closing the picker is a cancel — never a silent fall back to another wallet.
    if (!(await wallet.connect())) throw new PayError('rejected')
    const signature = await payWithWallet({ sellerWallet: treasury, amount, orderId: 'dao-donation', mint })
    donation.value = ''
    notify({
      level: 'success',
      title: t('community.dao.treasury.donated', { amount: formatUsdc(amount) }),
      actions: [{ label: t('community.dao.detail.viewTx'), onClick: () => window.open(explorerTxUrl(signature, cluster.value), '_blank', 'noopener') }]
    })
    setTimeout(() => void dao.loadOverview(), 4000)
  } catch (err) {
    if (err instanceof PayError && err.code === 'rejected') return
    notify({ level: 'error', title: t(`community.dao.errors.${daoErrorCode(err)}`, t('community.dao.errors.unknown')) })
  } finally {
    donating.value = false
  }
}

function when(blockTime: number | null): string {
  return blockTime ? new Date(blockTime * 1000).toLocaleString() : ''
}
</script>

<template>
  <div class="grid gap-3 @4xl/dao:grid-cols-2 @4xl/dao:items-start">
    <div class="flex flex-col gap-3">
    <!-- On-chain USDC: the money only a passed proposal can move. -->
    <section class="dao-vault relative overflow-hidden rounded-2xl p-3.5">
      <div class="dao-vault__glow pointer-events-none absolute inset-0" aria-hidden="true" />
      <div class="relative flex items-center justify-between gap-2">
        <p class="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-primary/80">
          <UIcon name="i-lucide-vault" class="size-3.5" />
          {{ t('community.dao.treasury.usdcTitle') }}
        </p>
        <a
          v-if="dao.config.value?.treasury.native"
          :href="explorerAddressUrl(dao.config.value.treasury.native, cluster)"
          target="_blank"
          rel="noopener"
          class="flex items-center gap-1 text-[10.5px] tabular-nums text-dimmed hover:text-highlighted"
        >
          {{ shortAddress(dao.config.value.treasury.native, 4, 4) }}
          <UIcon name="i-lucide-external-link" class="size-3" />
        </a>
      </div>
      <p class="dao-display relative mt-1 text-[28px] font-bold tabular-nums leading-tight text-highlighted">{{ treasuryUsdc }}</p>
      <div class="relative mt-1.5 flex flex-wrap gap-1.5 text-[10.5px] tabular-nums">
        <span class="rounded-full bg-elevated/70 px-2 py-0.5 text-muted">{{ t('dao.treasury.sol', { sol: lamportsToSol(ov ? ov.treasury.sol : 0) }) }}</span>
        <span class="rounded-full bg-elevated/70 px-2 py-0.5 text-muted">{{ t('dao.treasury.escrow', { amount: escrowUsdc }) }}</span>
      </div>
      <p class="relative mt-2 flex items-start gap-1.5 text-[11px] leading-snug text-muted">
        <UIcon name="i-lucide-lock" class="mt-px size-3 shrink-0" />
        {{ t('dao.treasury.lockedNote') }}
      </p>
      <div class="relative mt-3 flex items-center gap-1.5">
        <UInput v-model="donation" size="sm" inputmode="decimal" class="min-w-0 flex-1" placeholder="0.00">
          <template #trailing><span class="text-[10px] font-semibold text-dimmed">USDC</span></template>
        </UInput>
        <UButton
          size="sm"
          icon="i-lucide-heart-handshake"
          :loading="donating"
          :disabled="!wallet.installed.value || !parsePrice(donation)"
          :label="t('community.dao.treasury.donate')"
          @click="donate"
        />
      </div>
      <p v-if="!wallet.installed.value" class="relative mt-1 text-[10.5px] text-dimmed">{{ t('community.dao.treasury.needsPhantom') }}</p>
    </section>

    <!-- The treasury over time, and what moved it -->
    <section class="dao-panel rounded-2xl p-3.5" data-testid="dao-treasury-history">
      <header class="flex items-end justify-between gap-2">
        <div class="min-w-0">
          <p class="text-[12.5px] font-semibold text-highlighted">{{ t('dao.treasury.historyTitle') }}</p>
          <p class="text-[11px] text-dimmed">{{ t('dao.treasury.historySub') }}</p>
        </div>
        <p v-if="inflow30" class="text-right">
          <span class="dao-display block text-[16px] font-bold leading-none text-primary">+{{ formatUsdc(inflow30) }}</span>
          <span class="text-[10px] text-dimmed">{{ t('dao.treasury.in30') }}</span>
        </p>
      </header>
      <div v-if="!history" class="dao-skel mt-3 h-[120px] rounded-xl" aria-busy="true" />
      <div v-else-if="historyPoints.length < 2" class="flex flex-col items-center gap-1 py-2 text-center">
        <CommunityDaoArtEmpty variant="history" />
        <p class="max-w-[32ch] text-[11.5px] leading-snug text-muted">{{ t('dao.treasury.historyEmpty') }}</p>
      </div>
      <div v-else class="mt-3">
        <CommunityDaoChartArea :points="historyPoints" :title="t('dao.treasury.historyTitle')" />
      </div>
      <ul v-if="history?.flows.length" class="mt-3 flex flex-col">
        <li v-for="f in history.flows.slice(0, 5)" :key="f.signature">
          <a :href="explorerTxUrl(f.signature, cluster)" target="_blank" rel="noopener" class="flex items-center gap-2 rounded-lg px-1.5 py-1.5 text-[11.5px] hover:bg-elevated/60">
            <span class="flex size-6 shrink-0 items-center justify-center rounded-md" :class="f.direction === 'in' ? 'bg-primary/12 text-primary' : 'bg-warning/12 text-warning'">
              <UIcon :name="f.direction === 'in' ? 'i-lucide-arrow-down-left' : 'i-lucide-arrow-up-right'" class="size-3.5" />
            </span>
            <span class="min-w-0 flex-1 text-muted">{{ f.direction === 'in' ? t('dao.treasury.flowIn') : t('dao.treasury.flowOut') }}</span>
            <span class="font-semibold tabular-nums" :class="f.direction === 'in' ? 'text-primary' : 'text-highlighted'">{{ f.direction === 'in' ? '+' : '−' }}{{ formatUsdc(f.usdc) }}</span>
            <span class="w-12 shrink-0 text-right text-[10px] text-dimmed">{{ ago(f.t) }}</span>
          </a>
        </li>
      </ul>
    </section>
    </div>

    <div class="flex flex-col gap-3">

    <!-- Credits pool -->
    <section class="dao-panel rounded-2xl p-3.5">
      <p class="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">
        <UIcon name="i-lucide-coins" class="size-3.5" />
        {{ t('community.dao.treasury.poolTitle') }}
      </p>
      <p class="mt-1 text-xl font-bold tabular-nums text-highlighted">{{ (ov?.pool.balance ?? 0).toLocaleString() }} <span class="text-[11px] font-medium text-dimmed">{{ t('dao.treasury.credits') }}</span></p>
      <p class="text-[11px] leading-snug text-muted">{{ t('community.dao.treasury.poolBody', { reserved: (ov?.pool.reserved ?? 0).toLocaleString() }) }}</p>
      <div class="mt-3 flex items-center gap-1.5">
        <UInput v-model="contribution" size="sm" inputmode="numeric" class="min-w-0 flex-1" :placeholder="t('community.dao.treasury.contributePlaceholder')" />
        <UButton
          size="sm"
          variant="soft"
          icon="i-lucide-coins"
          :loading="dao.busy.value === 'contribute'"
          :disabled="!(Number(contribution) > 0)"
          :label="t('community.dao.treasury.contribute')"
          @click="contribute"
        />
      </div>
    </section>

    <!-- Governance-set marketplace fee -->
    <section class="dao-panel flex items-center justify-between gap-3 rounded-2xl px-3.5 py-3">
      <div class="min-w-0">
        <p class="text-[12px] font-semibold text-highlighted">{{ t('community.dao.treasury.feeTitle') }}</p>
        <p class="text-[11px] leading-snug text-muted">{{ t('community.dao.treasury.feeBody') }}</p>
      </div>
      <span class="shrink-0 rounded-lg bg-primary/10 px-2 py-1 text-sm font-bold tabular-nums text-primary">{{ feePct }}%</span>
    </section>

    <!-- Bounty board -->
    <section v-if="bounties.length" class="flex flex-col gap-1.5">
      <p class="px-0.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">{{ t('community.dao.treasury.bounties') }}</p>
      <button
        v-for="b in bounties"
        :key="b.id"
        type="button"
        class="dao-panel dao-tone--amber flex items-center gap-2.5 rounded-xl px-3 py-2 text-left"
        @click="emit('open', b.proposalId)"
      >
        <span class="dao-bounty__icon flex size-7 shrink-0 items-center justify-center rounded-lg">
          <UIcon name="i-lucide-target" class="size-3.5" />
        </span>
        <span class="min-w-0 flex-1">
          <span class="block truncate text-[12px] font-medium text-highlighted">{{ b.title }}</span>
          <span class="flex items-center gap-1.5 text-[10.5px] tabular-nums text-muted">
            <span v-if="b.usdcCents">{{ formatUsdc(b.usdcCents / 100) }}</span>
            <span v-if="b.credits">{{ t('community.dao.credits', { n: b.credits.toLocaleString() }) }}</span>
          </span>
        </span>
        <UBadge size="sm" variant="subtle" color="neutral" class="shrink-0">{{ t(`community.dao.bounty.status.${b.status}`) }}</UBadge>
      </button>
    </section>

    <!-- Activity -->
    <section v-if="ov?.activity.length" class="flex flex-col gap-1">
      <p class="px-0.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">{{ t('community.dao.treasury.activity') }}</p>
      <a
        v-for="a in ov.activity"
        :key="a.signature"
        :href="explorerTxUrl(a.signature, cluster)"
        target="_blank"
        rel="noopener"
        class="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[11px] text-muted hover:bg-elevated/60 hover:text-highlighted"
      >
        <span class="flex min-w-0 items-center gap-2">
          <span class="flex size-5 shrink-0 items-center justify-center rounded-md" :class="a.ok ? 'bg-primary/10 text-primary' : 'bg-error/10 text-error'">
            <UIcon :name="a.ok ? 'i-lucide-arrow-left-right' : 'i-lucide-circle-x'" class="size-3" />
          </span>
          <span class="truncate tabular-nums">{{ shortAddress(a.signature, 6, 6) }}</span>
        </span>
        <span class="shrink-0 text-[10px] text-dimmed">{{ when(a.blockTime) }}</span>
      </a>
    </section>
    </div>
  </div>
</template>

<style scoped>
.dao-vault {
  background: linear-gradient(150deg, color-mix(in oklch, var(--ui-primary) 13%, var(--ui-bg)), color-mix(in oklch, var(--ui-bg-elevated) 50%, transparent));
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 26%, transparent);
}

.dao-vault__glow {
  background: radial-gradient(90% 70% at 100% 0%, color-mix(in oklch, var(--ui-primary) 14%, transparent), transparent 65%);
}

.dao-skel {
  background: linear-gradient(90deg, var(--ui-bg-elevated) 0%, color-mix(in oklch, var(--ui-bg-elevated) 40%, transparent) 50%, var(--ui-bg-elevated) 100%);
  background-size: 200% 100%;
  animation: dao-treasury-skel 1.4s ease-in-out infinite;
  opacity: 0.6;
}

@keyframes dao-treasury-skel { to { background-position: -200% 0; } }

@media (prefers-reduced-motion: reduce) {
  .dao-skel { animation: none; }
}

.dao-panel {
  background: color-mix(in oklch, var(--ui-bg-elevated) 38%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

button.dao-panel:hover {
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--dao-tone, var(--ui-primary)) 45%, var(--ui-border));
}

.dao-bounty__icon {
  color: var(--dao-tone);
  background: color-mix(in oklch, var(--dao-tone) 14%, transparent);
}
</style>
