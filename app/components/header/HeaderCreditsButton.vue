<script setup lang="ts">
// Header credits button: shows the live platform-credit balance and opens a popover
// to top up via Stripe Checkout. Mirrors HeaderSyncButton's layout (title row, body,
// primary action). Hidden until billing is configured and the balance has loaded.
// Free-plan chip opens PlansUpgradeModal (Lite vs Elite) for a one-tap Sponsor buy.
import { CREDIT_PACKS, packCredits, packDiscount, type CreditPack } from '~/billing/plans'
import { formatTokens } from '~/codegen/usage'
import { TIER_LOOKS } from '~/themes/tiers'
import { useCredits } from '~/composables/account/useCredits'
import { useCreditMargin } from '~/composables/account/useCreditMargin'
import { notify } from '~/utils/notify'

const { t, locale } = useI18n({ useScope: 'global' })
const user = useSupabaseUser()
const credits = useCredits()

const signedIn = computed(() => !!(user.value?.sub ?? user.value?.id))

watch(signedIn, (v) => {
  if (v) void credits.load()
  else credits.reset()
}, { immediate: true })

const open = ref(false)
const upgradeOpen = ref(false)
watch(open, (v) => { if (v) credits.refresh() })

const availableLabel = computed(() =>
  t('header.credits.tip', { n: formatTokens(credits.available.value) })
)

const planKey = computed(() => credits.plan.value || 'free')
const isFreePlan = computed(() => planKey.value === 'free')
const isSponsorPlan = computed(() => planKey.value === 'sponsor' || planKey.value === 'partner')

const planLabel = computed(() =>
  t(`account.plans.items.${planKey.value}.name`)
)

/** Marketing name under the legal plan title for Free → Lite / Sponsor → Elite. */
const planMarketing = computed(() => {
  if (isFreePlan.value) return t('header.credits.upgrade.marketing.free')
  if (isSponsorPlan.value) return t('header.credits.upgrade.marketing.sponsor')
  return null
})

const planAccent = computed(() =>
  TIER_LOOKS[planKey.value as keyof typeof TIER_LOOKS]?.accent ?? TIER_LOOKS.free.accent
)

/** Free (and Supporter) can open the Lite → Elite upgrade sheet. */
const canUpgrade = computed(() => !isSponsorPlan.value)

function openUpgrade(): void {
  if (!canUpgrade.value) return
  open.value = false
  upgradeOpen.value = true
}

/** Balance colour on the toolbar chip: critical <1k, low <5k, high >50k. */
const LOW_CREDITS = 5_000
const CRITICAL_CREDITS = 1_000
const HIGH_CREDITS = 50_000

type BalanceTone = 'critical' | 'low' | 'high' | 'normal'

const balanceTone = computed<BalanceTone>(() => {
  const n = credits.available.value
  if (n < CRITICAL_CREDITS) return 'critical'
  if (n < LOW_CREDITS) return 'low'
  if (n > HIGH_CREDITS) return 'high'
  return 'normal'
})

const lowBalance = computed(() => balanceTone.value === 'critical' || balanceTone.value === 'low')

const buttonToneClass = computed(() => {
  switch (balanceTone.value) {
    case 'critical': return 'text-error'
    case 'low': return 'text-warning'
    case 'high': return 'text-success'
    default: return 'text-dimmed'
  }
})

const busy = ref<string | null>(null)

function usd(cents: number): string {
  return (cents / 100).toLocaleString(locale.value, { style: 'currency', currency: 'USD' })
}

const margin = useCreditMargin()

function packCreditsLabel(pack: CreditPack): string {
  return packCredits(pack, margin).toLocaleString(locale.value)
}

function discountPct(pack: CreditPack): number {
  return Math.round(packDiscount(pack) * 100)
}

async function buy(pack: CreditPack): Promise<void> {
  if (busy.value) return
  busy.value = pack.id
  try {
    const { url } = await $fetch<{ url: string | null }>('/api/billing/checkout-credits', {
      method: 'POST',
      body: { packId: pack.id }
    })
    if (url && import.meta.client) {
      window.location.href = url
      return
    }
    throw new Error('no checkout url')
  } catch (err) {
    const status = (err as { statusCode?: number })?.statusCode
    notify({
      level: status === 503 ? 'info' : 'error',
      title: t('account.credits.buyTitle'),
      description: t('account.credits.checkoutError')
    })
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <UPopover
    v-if="signedIn && credits.loaded.value"
    v-model:open="open"
    :content="{ side: 'bottom', align: 'end' }"
  >
    <UTooltip :text="availableLabel">
      <div class="relative">
        <UButton
          icon="i-lucide-coins"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="availableLabel"
          :class="['!p-0.5', open ? 'bg-elevated' : '', buttonToneClass]"
        />
        <!-- Subtle ping when running low (orange) or critical (red). -->
        <span
          v-if="lowBalance"
          class="pointer-events-none absolute right-0.5 top-0.5 flex size-1.5"
          aria-hidden="true"
        >
          <span
            class="credits-ping absolute inline-flex size-full rounded-full opacity-50"
            :class="balanceTone === 'critical' ? 'bg-error' : 'bg-warning'"
          />
          <span
            class="relative inline-flex size-1.5 rounded-full"
            :class="balanceTone === 'critical' ? 'bg-error' : 'bg-warning'"
          />
        </span>
      </div>
    </UTooltip>

    <template #content>
      <div class="flex w-80 flex-col gap-2 p-3">
        <!-- Header -->
        <div class="flex items-center justify-between gap-2">
          <span class="flex items-center gap-1.5 text-xs font-semibold text-highlighted">
            <UIcon name="i-lucide-coins" class="size-3.5" />
            {{ t('header.credits.title') }}
          </span>
          <!-- Plan chip: Free → Lite (opens upgrade), Sponsor → Elite; others stay quiet. -->
          <UTooltip :text="canUpgrade ? t('header.credits.planTip') : planLabel">
            <button
              type="button"
              class="credits-plan"
              :class="{
                'credits-plan--free': isFreePlan,
                'credits-plan--sponsor': isSponsorPlan,
                'credits-plan--action': canUpgrade
              }"
              :style="{ '--a': planAccent }"
              :aria-label="canUpgrade ? t('header.credits.planTip') : planLabel"
              :disabled="!canUpgrade"
              @click="openUpgrade"
            >
              <span class="credits-plan-legal">{{ planLabel }}</span>
              <span v-if="planMarketing" class="credits-plan-marketing">{{ planMarketing }}</span>
            </button>
          </UTooltip>
        </div>

        <!-- Balance -->
        <div class="credits-balance flex items-center gap-2.5 rounded-lg border border-default px-2.5 py-2">
          <span class="credits-ico flex size-8 shrink-0 items-center justify-center rounded-lg">
            <UIcon name="i-lucide-sparkles" class="size-4" />
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex items-baseline gap-1.5">
              <span class="text-xl font-bold leading-none text-highlighted">
                {{ formatTokens(credits.available.value) }}
              </span>
              <span class="text-[11px] text-muted">{{ t('account.usage.creditsAvailable') }}</span>
            </div>
            <p class="mt-0.5 text-[11px] text-dimmed">
              {{ t('account.usage.creditsTitle') }}
              <template v-if="credits.held.value > 0">
                · {{ t('account.usage.creditsReserved', { n: formatTokens(credits.held.value) }) }}
              </template>
            </p>
          </div>
        </div>

        <p
          v-if="lowBalance"
          class="flex items-start gap-1.5 text-[11px]"
          :class="balanceTone === 'critical' ? 'text-error' : 'text-warning'"
        >
          <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-3.5 shrink-0" />
          {{ t('header.credits.lowBalance') }}
        </p>

        <!-- Top-up packs -->
        <div class="flex flex-col gap-1.5">
          <span class="text-[11px] font-semibold text-muted">{{ t('header.credits.topUp') }}</span>
          <button
            v-for="pack in CREDIT_PACKS"
            :key="pack.id"
            type="button"
            class="pack relative flex items-center gap-2.5 rounded-lg border px-2 py-1.5 text-left transition"
            :class="{ 'pack--featured': pack.featured }"
            :disabled="!!busy"
            @click="buy(pack)"
          >
            <span class="pack-ico flex size-7 shrink-0 items-center justify-center rounded-md">
              <UIcon name="i-lucide-coins" class="size-3.5" />
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1">
                <span class="text-xs font-bold text-highlighted">{{ packCreditsLabel(pack) }}</span>
                <span class="text-[10px] text-muted">{{ t('account.credits.credits') }}</span>
                <span v-if="pack.featured" class="best-badge">{{ t('account.credits.bestValue') }}</span>
                <span v-else-if="discountPct(pack) > 0" class="off-badge">
                  {{ t('account.credits.off', { pct: discountPct(pack) }) }}
                </span>
              </div>
            </div>
            <div class="flex shrink-0 items-center gap-1.5">
              <span class="text-xs font-semibold text-highlighted">{{ usd(pack.priceCents) }}</span>
              <UIcon
                :name="busy === pack.id ? 'i-lucide-loader-circle' : 'i-lucide-arrow-right'"
                class="size-3.5 text-muted"
                :class="{ 'animate-spin': busy === pack.id }"
              />
            </div>
          </button>
          <p class="text-[10px] leading-relaxed text-dimmed">{{ t('account.credits.buyFootnote') }}</p>
        </div>
      </div>
    </template>
  </UPopover>

  <AccountPlansUpgradeModal v-model:open="upgradeOpen" />
</template>

<style scoped>
/* Softer / slower than Tailwind's animate-ping so the chip doesn't shout. */
.credits-ping {
  animation: credits-ping 2.2s cubic-bezier(0, 0, 0.2, 1) infinite;
}
@keyframes credits-ping {
  75%, 100% {
    transform: scale(2.2);
    opacity: 0;
  }
}
.credits-balance {
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--ui-primary) 6%, transparent), transparent 70%),
    color-mix(in oklch, var(--ui-bg-elevated) 60%, transparent);
}
.credits-ico {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 14%, transparent);
  border: 1px solid color-mix(in oklch, var(--ui-primary) 26%, transparent);
}
.credits-plan {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0;
  padding: 3px 9px 4px;
  border-radius: 10px;
  line-height: 1.05;
  color: var(--ui-text-muted);
  background: color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent);
  border: 1px solid color-mix(in oklch, var(--ui-border) 90%, transparent);
  transition: border-color 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease;
}
.credits-plan:disabled {
  cursor: default;
}
.credits-plan-legal {
  font-size: 8px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  opacity: 0.75;
}
.credits-plan-marketing {
  font-size: 12px;
  font-weight: 800;
  letter-spacing: -0.01em;
  color: var(--ui-text-highlighted);
}
.credits-plan--free,
.credits-plan--sponsor {
  color: color-mix(in oklch, var(--a) 80%, var(--ui-text-highlighted));
  background:
    linear-gradient(160deg, color-mix(in oklch, var(--a) 16%, transparent), transparent 70%),
    color-mix(in oklch, var(--ui-bg-elevated) 80%, transparent);
  border-color: color-mix(in oklch, var(--a) 40%, transparent);
}
.credits-plan--free .credits-plan-marketing,
.credits-plan--sponsor .credits-plan-marketing {
  background: linear-gradient(120deg, var(--ui-text-highlighted), color-mix(in oklch, var(--a) 60%, var(--ui-text-highlighted)));
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.credits-plan--action {
  cursor: pointer;
  animation: free-chip-glow 2.8s ease-in-out infinite;
}
.credits-plan--action:hover {
  transform: translateY(-1px);
  border-color: color-mix(in oklch, var(--a) 65%, transparent);
  box-shadow: 0 10px 22px -16px color-mix(in oklch, var(--a) 75%, transparent);
}
@keyframes free-chip-glow {
  0%, 100% { box-shadow: 0 0 0 0 color-mix(in oklch, var(--a) 0%, transparent); }
  50% { box-shadow: 0 0 0 3px color-mix(in oklch, var(--a) 22%, transparent); }
}
@media (prefers-reduced-motion: reduce) {
  .credits-plan--action { animation: none; }
}
.pack {
  border-color: color-mix(in oklch, var(--ui-border) 88%, transparent);
  background: color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
}
.pack:hover:not(:disabled) {
  border-color: color-mix(in oklch, var(--ui-primary) 45%, transparent);
  box-shadow: 0 10px 22px -18px color-mix(in oklch, var(--ui-primary) 70%, transparent);
}
.pack:disabled { opacity: 0.6; cursor: default; }
.pack--featured {
  border-color: color-mix(in oklch, var(--ui-primary) 50%, transparent);
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--ui-primary) 10%, transparent), transparent 60%),
    color-mix(in oklch, var(--ui-bg-elevated) 70%, transparent);
}
.pack-ico {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 14%, transparent);
  border: 1px solid color-mix(in oklch, var(--ui-primary) 26%, transparent);
}
.best-badge, .off-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 8px;
  font-weight: 700;
  letter-spacing: .03em;
  text-transform: uppercase;
}
.best-badge {
  color: white;
  background: linear-gradient(135deg, color-mix(in oklch, var(--ui-primary) 85%, white), var(--ui-primary));
}
.off-badge {
  color: #059669;
  background: color-mix(in oklch, #16c79a 14%, transparent);
  border: 1px solid color-mix(in oklch, #16c79a 26%, transparent);
}
</style>
