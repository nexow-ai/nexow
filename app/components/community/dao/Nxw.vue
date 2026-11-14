<script setup lang="ts">
// The NXW minting panel. NXW is the DAO's token, minted 1:1 for USDC up to a 10M open
// mint. Leads with the one number — NXW minted so far — and how far into the cap that
// is, then the supply over time as a line chart (the history is read from the chain),
// the mint itself (presets, pay in USDC or SOL, what you get, one button — and a
// celebration when it lands), the devnet faucet for test USDC, the biggest holders,
// and the latest mints. Wide (panel maximized): mint on the left, the token's story on
// the right.
import { daoFaceAlt } from '~/dao/display'
import { compact } from '~/dao/charts'
import { explorerAddressUrl, explorerTxUrl, shortAddress } from '~/marketplace/usdc'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const wallet = useSolanaWallet()
const { openAuth } = useAuthModal()
const nxw = useNxw()
const info = computed(() => nxw.info.value)

onMounted(() => {
  void nxw.load()
  void wallet.restore()
})

const supplyShown = useCountUp(computed(() => info.value?.supply ?? 0))
const capPct = computed(() => (info.value?.cap ? Math.min(100, (info.value.supply / info.value.cap) * 100) : 0))
const capLabel = computed(() => (capPct.value > 0 && capPct.value < 0.01 ? '<0.01' : capPct.value.toLocaleString(undefined, { maximumFractionDigits: 2 })))

const PRESETS = [10, 100, 1000]
const amount = ref<number>(100)
const amountText = computed({
  get: () => String(amount.value || ''),
  set: (v: string) => { amount.value = Math.max(0, Math.floor(Number(v.replace(/[^\d]/g, '')) || 0)) }
})
const valid = computed(() => !!info.value && amount.value >= 1 && amount.value <= info.value.maxPerMint && (currency.value === 'usdc' || info.value.priceSol != null))

// Pay in USDC (1:1) or SOL (the server quotes SOL per NXW; the build locks it in).
const currency = ref<'usdc' | 'sol'>('usdc')
const solAvailable = computed(() => info.value?.priceSol != null)
watch(solAvailable, (ok) => { if (!ok) currency.value = 'usdc' })
const currencyItems = computed(() => [
  { value: 'usdc', label: 'USDC' },
  { value: 'sol', label: 'SOL' }
])
const payLabel = computed(() => {
  if (currency.value === 'sol') {
    const sol = amount.value * (info.value?.priceSol ?? 0)
    return `≈ ${sol.toLocaleString(undefined, { maximumFractionDigits: sol < 1 ? 4 : 3 })} SOL`
  }
  return `${(amount.value * (info.value?.priceUsdc ?? 1)).toLocaleString()} USDC`
})

// The biggest holders, with your own wallet marked.
const holders = computed(() => info.value?.holders ?? [])
const topHolding = computed(() => Math.max(1, ...holders.value.map(h => h.amount)))
const isMine = (w: string) => !!wallet.address.value && wallet.address.value === w

// The celebration: the coin spins, confetti bursts, and the amount counts up into view.
const justMinted = ref<number | null>(null)
let mintedTimer: ReturnType<typeof setTimeout> | null = null
onBeforeUnmount(() => { if (mintedTimer) clearTimeout(mintedTimer) })

const celebrate = ref(0)
const busy = computed(() => nxw.step.value !== null)
const stepLabel = computed(() => (nxw.step.value ? t(`dao.nxw.busy.${nxw.step.value}`) : ''))

function fail(code: string) {
  if (code === 'rejected') return
  notify({ level: 'error', title: t(`dao.nxw.errors.${code}`, t(`community.dao.errors.${code}`, t('community.dao.errors.unknown'))) })
}

async function mint() {
  if (!auth.isAuthenticated.value) return openAuth('email')
  const res = await nxw.mint(amount.value, currency.value)
  if ('code' in res) return fail(res.code)
  celebrate.value++
  justMinted.value = amount.value
  if (mintedTimer) clearTimeout(mintedTimer)
  mintedTimer = setTimeout(() => { justMinted.value = null }, 5200)
  const cluster = info.value?.cluster ?? 'devnet'
  notify({
    level: 'success',
    title: t('dao.nxw.minted', { n: amount.value.toLocaleString() }),
    actions: [{ label: t('community.dao.detail.viewTx'), onClick: () => window.open(explorerTxUrl(res.signature, cluster), '_blank', 'noopener') }]
  })
}

async function faucet() {
  if (!auth.isAuthenticated.value) return openAuth('email')
  const res = await nxw.faucet()
  if ('code' in res) return fail(res.code)
  notify({ level: 'success', title: t('dao.nxw.fauceted', { n: info.value?.faucetUsdc ?? 0 }) })
}

const ago = (ms: number) => {
  const s = Math.max(1, Math.round((Date.now() - ms) / 1000))
  if (s < 60) return t('dao.nxw.ago.s', { n: s })
  if (s < 3600) return t('dao.nxw.ago.m', { n: Math.round(s / 60) })
  if (s < 86_400) return t('dao.nxw.ago.h', { n: Math.round(s / 3600) })
  return t('dao.nxw.ago.d', { n: Math.round(s / 86_400) })
}
</script>

<template>
  <div class="grid gap-3 @4xl/dao:grid-cols-2 @4xl/dao:items-start" data-testid="dao-nxw">
    <div v-if="!info" class="dao-nxw-skel h-64 rounded-2xl" aria-busy="true" />

    <section v-else-if="!info.live" class="dao-nxw-card rounded-2xl p-4 text-center">
      <CommunityDaoCoin class="mx-auto" :size="52" />
      <p class="dao-display mt-2 text-[14px] font-semibold text-highlighted">{{ t('dao.nxw.offTitle') }}</p>
      <p class="mt-1 text-[11.5px] leading-snug text-muted">{{ t('dao.nxw.offBody') }}</p>
    </section>

    <template v-else>
      <div class="flex flex-col gap-3">
      <!-- What's been minted -->
      <section class="dao-nxw-card relative overflow-hidden rounded-2xl p-3.5">
        <div class="dao-nxw-card__glow pointer-events-none absolute inset-0" aria-hidden="true" />
        <div class="relative flex items-center gap-3">
          <CommunityDaoCoin :size="46" :spin="celebrate" />
          <div class="min-w-0 flex-1">
            <p class="dao-display flex items-center gap-1.5 text-[14px] font-semibold text-highlighted">
              {{ t('dao.nxw.title') }}
              <UBadge v-if="info.cluster === 'devnet'" color="warning" variant="subtle" size="sm">{{ t('dao.hero.devnet') }}</UBadge>
            </p>
            <p class="text-[11px] leading-snug text-muted">{{ t('dao.nxw.subtitle', { price: info.priceUsdc }) }}</p>
          </div>
          <a v-if="info.mint" :href="explorerAddressUrl(info.mint, info.cluster)" target="_blank" rel="noopener" class="shrink-0 text-dimmed hover:text-highlighted" :aria-label="t('dao.nxw.onChain')">
            <UIcon name="i-lucide-external-link" class="size-3.5" />
          </a>
        </div>

        <div class="relative mt-3 flex items-end justify-between gap-2">
          <div>
            <p class="text-[10px] font-semibold uppercase tracking-[0.1em] text-dimmed">{{ t('dao.nxw.mintedLabel') }}</p>
            <p class="flex items-baseline gap-1.5" data-testid="dao-nxw-supply">
              <span class="dao-nxw__figure text-[28px] font-bold leading-none text-highlighted">{{ Math.round(supplyShown ?? 0).toLocaleString() }}</span>
              <span class="text-[12px] font-semibold text-muted">NXW</span>
            </p>
          </div>
          <p class="text-right text-[10.5px] leading-tight text-dimmed">
            <span class="block font-semibold tabular-nums text-highlighted">{{ capLabel }}%</span>
            {{ t('dao.nxw.ofCap', { cap: compact(info.cap) }) }}
          </p>
        </div>
        <div class="dao-nxw-meter relative mt-1.5 h-2 overflow-hidden rounded-full" role="meter" :aria-valuenow="capPct" aria-valuemin="0" aria-valuemax="100" :aria-label="t('dao.nxw.capMeter')">
          <div class="dao-nxw-meter__fill h-full rounded-full" :style="{ width: `${Math.max(capPct, info.supply > 0 ? 0.8 : 0)}%` }" />
        </div>
        <dl class="relative mt-3 grid grid-cols-3 gap-1.5 text-center">
          <div class="dao-nxw-stat rounded-lg px-1 py-1.5">
            <dt class="text-[9.5px] uppercase tracking-[0.08em] text-dimmed">{{ t('dao.nxw.statMints') }}</dt>
            <dd class="dao-display text-[14px] font-bold tabular-nums text-highlighted">{{ compact(info.mintCount) }}</dd>
          </div>
          <div class="dao-nxw-stat rounded-lg px-1 py-1.5">
            <dt class="text-[9.5px] uppercase tracking-[0.08em] text-dimmed">{{ t('dao.nxw.statHolders') }}</dt>
            <dd class="dao-display text-[14px] font-bold tabular-nums text-highlighted">{{ holders.length >= 10 ? '10+' : holders.length }}</dd>
          </div>
          <div class="dao-nxw-stat rounded-lg px-1 py-1.5">
            <dt class="text-[9.5px] uppercase tracking-[0.08em] text-dimmed">{{ t('dao.nxw.statPrice') }}</dt>
            <dd class="dao-display text-[14px] font-bold tabular-nums text-highlighted">${{ info.priceUsdc }}</dd>
          </div>
        </dl>
      </section>

      <!-- Mint (first in the left column when wide) -->
      <section class="dao-nxw-card dao-nxw-card--mint relative rounded-2xl p-3.5">
        <div class="flex items-center justify-between gap-2">
          <p class="dao-display text-[13.5px] font-semibold text-highlighted">{{ t('dao.nxw.mintTitle') }}</p>
          <UiSegmentedControl v-if="solAvailable" v-model="currency" :items="currencyItems" size="xs" data-testid="dao-nxw-currency" />
        </div>
        <div class="mt-2 flex items-center gap-1.5">
          <UInput v-model="amountText" size="lg" inputmode="numeric" class="min-w-0 flex-1" :aria-label="t('dao.nxw.amount')">
            <template #trailing><span class="text-[11px] font-semibold text-dimmed">NXW</span></template>
          </UInput>
          <UButton
            v-for="p in PRESETS"
            :key="p"
            size="sm"
            :variant="amount === p ? 'soft' : 'ghost'"
            :color="amount === p ? 'primary' : 'neutral'"
            :label="compact(p)"
            @click="amount = p"
          />
        </div>
        <div class="dao-nxw-swap mt-2.5 flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-[12px]">
          <span class="text-muted">{{ t('dao.nxw.youPay') }} <strong class="tabular-nums text-highlighted" data-testid="dao-nxw-pay">{{ payLabel }}</strong></span>
          <UIcon name="i-lucide-arrow-right" class="size-3.5 text-dimmed" />
          <span class="text-muted">{{ t('dao.nxw.youGet') }} <strong class="tabular-nums text-highlighted">{{ amount.toLocaleString() }} NXW</strong></span>
        </div>
        <p v-if="currency === 'sol'" class="mt-1 text-[10.5px] text-dimmed">{{ t('dao.nxw.solQuote', { sol: (info.priceSol ?? 0).toLocaleString(undefined, { maximumFractionDigits: 6 }) }) }}</p>
        <p v-if="amount > info.maxPerMint" class="mt-1 text-[10.5px] text-warning">{{ t('dao.nxw.tooMuch', { n: info.maxPerMint.toLocaleString() }) }}</p>

        <div class="relative mt-3">
          <CommunityDaoBurst :trigger="celebrate" :count="28" />
          <Transition name="dao-minted">
            <div v-if="justMinted" class="dao-minted mb-2 flex items-center gap-3 rounded-xl px-3 py-2.5" role="status" data-testid="dao-nxw-minted">
              <CommunityDaoCoin :size="34" :spin="celebrate" still />
              <div class="min-w-0">
                <p class="dao-display text-[16px] font-bold leading-tight text-highlighted">+{{ justMinted.toLocaleString() }} NXW</p>
                <p class="text-[11px] text-muted">{{ t('dao.nxw.yours') }}</p>
              </div>
            </div>
          </Transition>
          <UButton
            v-if="wallet.installed.value || !wallet.canHandOff.value"
            block
            size="lg"
            class="dao-cta"
            icon="i-lucide-sparkles"
            :loading="busy"
            :disabled="!valid || busy"
            :label="busy && stepLabel ? stepLabel : t('dao.nxw.mintCta', { n: amount.toLocaleString() })"
            data-testid="dao-nxw-mint"
            @click="mint"
          />
          <UButton
            v-else
            block
            size="lg"
            icon="i-lucide-smartphone"
            :label="t('dao.onboard.openInPhantom')"
            @click="wallet.openInPhantom()"
          />
        </div>
        <ul class="mt-2.5 flex flex-col gap-1 text-[10.5px] leading-snug text-dimmed">
          <li class="flex items-start gap-1.5"><UIcon name="i-lucide-shield-check" class="mt-px size-3 shrink-0 text-primary/70" />{{ t('dao.nxw.atomic') }}</li>
          <li class="flex items-start gap-1.5"><UIcon name="i-lucide-sparkles" class="mt-px size-3 shrink-0 text-primary/70" />{{ t('dao.nxw.sponsored') }}</li>
        </ul>

        <div v-if="info.faucetUsdc && currency === 'usdc'" class="mt-3 flex items-center justify-between gap-2 rounded-xl border border-dashed border-warning/40 px-3 py-2">
          <p class="min-w-0 text-[11px] leading-snug text-muted">{{ t('dao.nxw.faucetBody') }}</p>
          <UButton size="xs" variant="soft" color="warning" icon="i-lucide-droplets" :loading="nxw.faucetBusy.value" :label="t('dao.nxw.faucetCta', { n: info.faucetUsdc })" @click="faucet" />
        </div>
        <div v-else-if="info.cluster === 'devnet' && currency === 'sol'" class="mt-3 flex items-center justify-between gap-2 rounded-xl border border-dashed border-warning/40 px-3 py-2">
          <p class="min-w-0 text-[11px] leading-snug text-muted">{{ t('dao.nxw.solFaucetBody') }}</p>
          <UButton size="xs" variant="soft" color="warning" icon="i-lucide-droplets" to="https://faucet.solana.com" target="_blank" :label="t('dao.nxw.solFaucetCta')" />
        </div>
      </section>
      </div>

      <div class="flex flex-col gap-3">
      <!-- Minted over time -->
      <section class="dao-nxw-card rounded-2xl p-3.5">
        <header class="flex items-end justify-between gap-2">
          <div class="min-w-0">
            <p class="text-[12.5px] font-semibold text-highlighted">{{ t('dao.nxw.historyTitle') }}</p>
            <p class="text-[11px] text-dimmed">{{ t('dao.nxw.historySub') }}</p>
          </div>
          <p class="text-[11px] tabular-nums text-dimmed">{{ t('dao.nxw.mints', { n: info.mintCount }, info.mintCount) }}</p>
        </header>
        <div class="mt-3" data-testid="dao-nxw-history">
          <CommunityDaoChartArea :points="info.history" :title="t('dao.nxw.historyTitle')" :empty-label="t('dao.nxw.historyEmpty')" />
        </div>
      </section>

      <!-- The biggest holders -->
      <section class="dao-nxw-card rounded-2xl p-3.5" data-testid="dao-nxw-holders">
        <p class="text-[12.5px] font-semibold text-highlighted">{{ t('dao.nxw.holdersTitle') }}</p>
        <div v-if="!holders.length" class="flex flex-col items-center gap-1 py-2 text-center">
          <CommunityDaoArtEmpty variant="holders" />
          <p class="text-[11.5px] text-muted">{{ t('dao.nxw.holdersEmpty') }}</p>
        </div>
        <ol v-else class="mt-2 flex flex-col">
          <li v-for="(h, i) in holders" :key="h.wallet" class="dao-holder flex items-center gap-2.5 rounded-lg px-1.5 py-1.5" :class="isMine(h.wallet) ? 'dao-holder--me' : ''">
            <span class="w-4 shrink-0 text-right text-[11px] font-semibold tabular-nums text-dimmed">{{ i + 1 }}</span>
            <UAvatar :src="h.avatarUrl ?? undefined" :alt="daoFaceAlt({ username: h.username, wallet: h.wallet })" size="xs" />
            <div class="min-w-0 flex-1">
              <p class="truncate text-[12px] font-medium text-highlighted">
                {{ h.username ? `@${h.username}` : shortAddress(h.wallet, 4, 4) }}
                <span v-if="isMine(h.wallet)" class="ms-1 text-[10px] font-semibold text-primary">{{ t('dao.people.you') }}</span>
              </p>
              <div class="mt-1 h-1 overflow-hidden rounded-full bg-elevated">
                <div class="dao-holder__bar h-full rounded-full" :style="{ width: `${Math.max(3, (h.amount / topHolding) * 100)}%` }" />
              </div>
            </div>
            <span class="shrink-0 text-[12px] font-semibold tabular-nums text-highlighted">{{ compact(h.amount) }}</span>
          </li>
        </ol>
      </section>

      <!-- Latest mints -->
      <section v-if="info.recent.length" class="flex flex-col gap-1">
        <p class="px-0.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">{{ t('dao.nxw.recent') }}</p>
        <a
          v-for="m in info.recent"
          :key="m.signature"
          :href="explorerTxUrl(m.signature, info.cluster)"
          target="_blank"
          rel="noopener"
          class="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[11.5px] hover:bg-elevated/60"
        >
          <span class="flex min-w-0 items-center gap-2">
            <CommunityDaoCoin :size="18" still />
            <span class="font-semibold tabular-nums text-highlighted">+{{ m.amount.toLocaleString() }}</span>
            <span class="truncate tabular-nums text-dimmed">{{ m.wallet ? shortAddress(m.wallet, 4, 4) : '' }}</span>
          </span>
          <span class="shrink-0 text-[10.5px] text-dimmed">{{ ago(m.t) }}</span>
        </a>
      </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.dao-nxw-card {
  background: color-mix(in oklch, var(--ui-bg-elevated) 38%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.dao-nxw-card__glow {
  background: radial-gradient(90% 80% at 0% 0%, color-mix(in oklch, var(--dao-c-accent) 16%, transparent), transparent 65%);
}

.dao-nxw-card--mint {
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 28%, var(--ui-border));
}

.dao-nxw-stat {
  background: color-mix(in oklch, var(--ui-bg) 65%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-border) 80%, transparent);
}

.dao-holder--me {
  background: color-mix(in oklch, var(--ui-primary) 8%, transparent);
}

.dao-holder__bar {
  background: linear-gradient(90deg, color-mix(in oklch, var(--dao-c-accent) 40%, transparent), var(--dao-c-accent));
}

.dao-minted {
  background:
    radial-gradient(120% 140% at 0% 50%, color-mix(in oklch, var(--dao-c-accent) 22%, transparent), transparent 70%),
    color-mix(in oklch, var(--ui-bg) 70%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--dao-c-accent) 45%, transparent);
}

.dao-minted-enter-active {
  transition: opacity 0.35s ease, transform 0.5s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.dao-minted-leave-active {
  transition: opacity 0.4s ease, transform 0.4s ease;
}

.dao-minted-enter-from,
.dao-minted-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.96);
}

.dao-nxw__figure {
  font-family: var(--dao-font-display, inherit);
  letter-spacing: -0.02em;
}

.dao-nxw-meter {
  background: color-mix(in oklch, var(--dao-c-accent) 16%, transparent);
}

.dao-nxw-meter__fill {
  background: var(--dao-c-accent);
  transition: width 0.8s cubic-bezier(0.22, 1, 0.36, 1);
}

.dao-nxw-swap {
  background: color-mix(in oklch, var(--ui-bg) 70%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.dao-cta {
  box-shadow: 0 10px 24px -12px color-mix(in oklch, var(--ui-primary) 75%, transparent);
}

.dao-nxw-skel {
  background: linear-gradient(90deg, var(--ui-bg-elevated) 0%, color-mix(in oklch, var(--ui-bg-elevated) 40%, transparent) 50%, var(--ui-bg-elevated) 100%);
  background-size: 200% 100%;
  animation: dao-nxw-skel 1.4s ease-in-out infinite;
  opacity: 0.6;
}

@keyframes dao-nxw-skel { to { background-position: -200% 0; } }

@media (prefers-reduced-motion: reduce) {
  .dao-nxw-skel { animation: none; }
  .dao-nxw-meter__fill { transition: none; }
  .dao-minted-enter-active,
  .dao-minted-leave-active { transition: none; }
}
</style>
