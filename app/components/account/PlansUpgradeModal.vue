<script setup lang="ts">
// The three-tier upgrade sheet opened from the credits plan chip: Free · Lite
// (supporter) · Elite (sponsor). Plan KEYS stay `supporter`/`sponsor` — Stripe and
// the DB know them by those names — while every label comes from i18n, so the
// rebrand lives in one place.
//
// This screen has one job: make the paid rungs worth buying in the first two
// seconds. So each card leads with its CREDIT GRANT rather than its price, Elite
// is the visual hero, and the billing toggle defaults to yearly (the better deal)
// with the saving spelled out — one tap from Stripe, no wizard.
//
// Credit amounts are DERIVED at the deployment's margin, never hardcoded, so the
// pitch matches what the invoice will actually grant.
import {
  YEARLY_MONTHS_PAID,
  SIGNUP_BONUS_CREDITS,
  creditsLabel,
  planCredits,
  subscriptionMonthlyUsd,
  type PlanKey
} from '~/billing/plans'
import { TIER_LOOKS } from '~/themes/tiers'
import { notify } from '~/utils/notify'
import { useCredits } from '~/composables/account/useCredits'
import { useCreditMargin } from '~/composables/account/useCreditMargin'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const { t, locale } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const credits = useCredits()
const margin = useCreditMargin()

type PaidKey = 'supporter' | 'sponsor'
type TierKey = 'free' | PaidKey

const TIER_KEYS: readonly TierKey[] = ['free', 'supporter', 'sponsor']
const ROW_KEYS = ['credits', 'backends', 'aiBackends', 'copilot', 'connections', 'ui'] as const

/** Upgrade order, so a tier at or below the current plan is never "buyable". */
const RANK: Record<string, number> = { free: 0, supporter: 1, sponsor: 2, partner: 3 }

const billing = ref<'monthly' | 'yearly'>('yearly')
const billingItems = computed(() => [
  { value: 'monthly', label: t('header.credits.upgrade.billing.monthly') },
  { value: 'yearly', label: t('header.credits.upgrade.billing.yearly') }
])

const busy = ref<PaidKey | null>(null)

const currentPlan = computed<PlanKey>(() => (credits.plan.value as PlanKey) || 'free')
const currentRank = computed(() => RANK[currentPlan.value] ?? 0)

function fmt(n: number): string {
  return n.toLocaleString(locale.value, { style: 'currency', currency: 'USD' })
}

/** Credits a tier grants: the one-time signup bonus for Free, the monthly grant otherwise. */
function tierCredits(key: TierKey): number {
  return key === 'free' ? SIGNUP_BONUS_CREDITS : planCredits(key, margin)
}

interface TierView {
  key: TierKey
  accent: string
  featured: boolean
  isCurrent: boolean
  canBuy: boolean
  name: string
  creditsLabel: string
  /** Headline price for the selected interval, always expressed per month. */
  priceLabel: string
  /** The monthly rate, struck through when yearly beats it. */
  anchorLabel: string | null
  savingLabel: string | null
  billedLabel: string | null
}

const tiers = computed<TierView[]>(() => TIER_KEYS.map((key) => {
  const isCurrent = key === currentPlan.value
  const paid = key !== 'free'
  const monthly = paid ? subscriptionMonthlyUsd(key) : 0
  const yearlyTotal = monthly * YEARLY_MONTHS_PAID
  const yearly = billing.value === 'yearly'

  return {
    key,
    accent: TIER_LOOKS[key].accent,
    featured: key === 'sponsor',
    isCurrent,
    canBuy: paid && (RANK[key] ?? 0) > currentRank.value,
    name: t(`account.plans.items.${key}.name`),
    creditsLabel: creditsLabel(tierCredits(key)),
    priceLabel: paid
      ? fmt(yearly ? Math.round((yearlyTotal / 12) * 100) / 100 : monthly)
      : t('header.credits.upgrade.freePrice'),
    anchorLabel: paid && yearly ? fmt(monthly) : null,
    savingLabel: paid && yearly ? fmt(Math.round((monthly * 12 - yearlyTotal) * 100) / 100) : null,
    billedLabel: paid
      ? yearly
        ? t('header.credits.upgrade.billedYearly', { total: fmt(yearlyTotal) })
        : t('header.credits.upgrade.billedMonthly')
      : t('header.credits.upgrade.freeForever')
  }
}))

watch(() => props.open, (v) => {
  if (v) void credits.refresh()
})

async function buy(key: TierKey): Promise<void> {
  if (key === 'free' || busy.value) return
  if (!auth.isAuthenticated.value) {
    emit('update:open', false)
    openAuth('email')
    return
  }
  busy.value = key
  try {
    const { url } = await $fetch<{ url: string | null }>('/api/billing/checkout', {
      method: 'POST',
      body: { plan: key, interval: billing.value }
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
      kind: 'promo',
      source: 'plans',
      title: t('account.plans.soonTitle'),
      description: t('account.plans.soonBody')
    })
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <UiModal
    :open="props.open"
    :title="t('header.credits.upgrade.title')"
    :description="t('header.credits.upgrade.subtitle')"
    :ui="{ content: 'w-[calc(100vw-1.5rem)] max-w-2xl sm:max-w-3xl' }"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div class="flex flex-col gap-3.5">
        <!-- Billing interval — yearly first, because it's the better deal -->
        <div class="flex flex-col items-center gap-1.5">
          <UiSegmentedControl
            :model-value="billing"
            :items="billingItems"
            size="sm"
            @update:model-value="billing = ($event as typeof billing)"
          />
          <span v-if="billing === 'yearly'" class="save-pill">
            <UIcon name="i-lucide-gift" class="size-3" />
            {{ t('header.credits.upgrade.yearlySave') }}
          </span>
        </div>

        <!-- The ladder: Free → Lite → Elite -->
        <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <div
            v-for="tier in tiers"
            :key="tier.key"
            class="plan-card relative flex flex-col gap-2.5 overflow-hidden rounded-2xl border p-3"
            :class="{
              'plan-card--featured': tier.featured,
              'plan-card--muted': tier.key === 'free'
            }"
            :style="{ '--a': tier.accent }"
            :data-plan="tier.key"
          >
            <template v-if="tier.featured">
              <span class="aurora aurora--one" aria-hidden="true" />
              <span class="aurora aurora--two" aria-hidden="true" />
              <span class="popular-ribbon">{{ t('header.credits.upgrade.mostPopular') }}</span>
            </template>

            <div class="relative flex items-center gap-2">
              <span class="tier-badge flex size-8 shrink-0 items-center justify-center rounded-xl">
                <ThemesTierMark :tier="tier.key" :size="16" />
              </span>
              <h3
                class="min-w-0 flex-1 truncate text-xl font-black leading-none tracking-tight"
                :class="tier.featured ? 'featured-title' : 'text-highlighted'"
              >
                {{ tier.name }}
              </h3>
              <span v-if="tier.isCurrent" class="current-badge">
                {{ t('header.credits.upgrade.current') }}
              </span>
            </div>

            <!-- The hook: credits, not price -->
            <div class="relative">
              <p class="text-[13px] font-bold leading-tight text-highlighted">
                {{ t(`header.credits.upgrade.hooks.${tier.key}`, { n: tier.creditsLabel }) }}
              </p>
              <p class="mt-0.5 text-[10px] leading-snug text-muted">
                {{ t(`header.credits.upgrade.hookSubs.${tier.key}`) }}
              </p>
            </div>

            <!-- Price, anchored against the monthly rate on yearly -->
            <div class="relative mt-auto flex flex-col gap-1.5">
              <div class="flex flex-wrap items-end gap-x-1.5">
                <span class="price-big" :class="{ 'price-big--muted': tier.key === 'free' }">
                  {{ tier.priceLabel }}
                </span>
                <span v-if="tier.key !== 'free'" class="pb-0.5 text-[11px] font-semibold text-muted">
                  {{ t('header.credits.upgrade.perMonth') }}
                </span>
                <s v-if="tier.anchorLabel" class="pb-0.5 text-[11px] font-medium text-dimmed">
                  {{ tier.anchorLabel }}
                </s>
              </div>
              <p class="text-[9px] font-medium leading-tight text-dimmed">
                {{ tier.billedLabel }}
                <template v-if="tier.savingLabel">
                  · {{ t('header.credits.upgrade.save', { amount: tier.savingLabel }) }}
                </template>
              </p>

              <button
                v-if="tier.canBuy"
                type="button"
                class="cta-buy"
                :class="{ 'cta-buy--hero': tier.featured }"
                :data-buy="tier.key"
                :disabled="!!busy"
                @click="buy(tier.key)"
              >
                <UIcon
                  :name="busy === tier.key ? 'i-lucide-loader-circle' : tier.featured ? 'i-lucide-sparkles' : 'i-lucide-zap'"
                  class="size-3.5 shrink-0"
                  :class="{ 'animate-spin': busy === tier.key }"
                />
                <span class="truncate">
                  {{ busy === tier.key
                    ? t('header.credits.upgrade.ctaBusy')
                    : t('header.credits.upgrade.ctaBuy', { plan: tier.name }) }}
                </span>
                <UIcon name="i-lucide-arrow-right" class="cta-arrow size-3.5 shrink-0" />
              </button>
              <button v-else type="button" class="cta-inert" disabled>
                <UIcon v-if="tier.isCurrent" name="i-lucide-check" class="size-3.5" />
                {{ tier.isCurrent ? t('header.credits.upgrade.ctaCurrent') : t('header.credits.upgrade.freePrice') }}
              </button>
            </div>
          </div>
        </div>

        <!-- One-page comparison — each paid column wears its own tier hue -->
        <div class="compare overflow-x-auto rounded-xl border border-default">
          <table class="w-full min-w-[20rem] border-collapse text-left text-[11px] sm:text-xs">
            <thead>
              <tr class="border-b border-default bg-elevated/60">
                <th class="px-2.5 py-2 text-[10px] font-semibold uppercase tracking-wider text-dimmed sm:px-3">
                  {{ t('header.credits.upgrade.compareTitle') }}
                </th>
                <th
                  v-for="tier in tiers"
                  :key="tier.key"
                  class="px-2.5 py-2 font-bold sm:px-3"
                  :class="tier.key === 'free' ? 'text-muted' : 'plan-col'"
                  :style="{ '--a': tier.accent }"
                >
                  {{ tier.name }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in ROW_KEYS" :key="row" class="border-b border-default/60 last:border-0">
                <th class="whitespace-nowrap px-2.5 py-1.5 font-medium text-muted sm:px-3">
                  {{ t(`header.credits.upgrade.rows.${row}`) }}
                </th>
                <td
                  v-for="tier in tiers"
                  :key="tier.key"
                  class="px-2.5 py-1.5 sm:px-3"
                  :class="tier.key === 'free' ? 'text-dimmed' : ['plan-col', tier.featured ? 'font-semibold' : 'font-medium']"
                  :style="{ '--a': tier.accent }"
                >
                  {{ t(`header.credits.upgrade.cells.${tier.key}.${row}`, { n: tier.creditsLabel }) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- Trust row: the three things people check before paying -->
        <div class="flex flex-wrap items-center justify-center gap-x-3.5 gap-y-1 text-[10px] font-medium text-dimmed">
          <span class="inline-flex items-center gap-1">
            <UIcon name="i-lucide-lock" class="size-3" />
            {{ t('header.credits.upgrade.trustStripe') }}
          </span>
          <span class="inline-flex items-center gap-1">
            <UIcon name="i-lucide-rotate-ccw" class="size-3" />
            {{ t('header.credits.upgrade.trustCancel') }}
          </span>
          <span class="inline-flex items-center gap-1">
            <UIcon name="i-lucide-zap" class="size-3" />
            {{ t('header.credits.upgrade.trustInstant') }}
          </span>
        </div>
      </div>
    </template>
  </UiModal>
</template>

<style scoped>
.plan-card {
  border-color: color-mix(in oklch, var(--a) 24%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-bg-elevated) 58%, transparent);
}
.plan-card--muted {
  opacity: 0.9;
}
.plan-card--featured {
  border-color: color-mix(in oklch, var(--a) 55%, var(--ui-border));
  background:
    linear-gradient(165deg, color-mix(in oklch, var(--a) 14%, transparent), transparent 62%),
    color-mix(in oklch, var(--ui-bg-elevated) 80%, transparent);
  box-shadow:
    0 22px 46px -30px color-mix(in oklch, var(--a) 75%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 8%, transparent);
}

/* Soft accent light behind the hero card — depth without noise. */
.aurora {
  position: absolute;
  border-radius: 999px;
  filter: blur(30px);
  pointer-events: none;
}
.aurora--one {
  top: -32%;
  inset-inline-end: -16%;
  width: 66%;
  aspect-ratio: 1;
  background: color-mix(in oklch, var(--a) 28%, transparent);
}
.aurora--two {
  bottom: -30%;
  inset-inline-start: -18%;
  width: 55%;
  aspect-ratio: 1;
  background: color-mix(in oklch, var(--a) 16%, transparent);
}

.tier-badge {
  color: var(--a);
  background: color-mix(in oklch, var(--a) 14%, transparent);
  border: 1px solid color-mix(in oklch, var(--a) 30%, transparent);
}
.featured-title {
  background: linear-gradient(115deg, var(--ui-text-highlighted) 15%, color-mix(in oklch, var(--a) 70%, white));
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.current-badge {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 8px;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--a);
  background: color-mix(in oklch, var(--a) 16%, transparent);
  border: 1px solid color-mix(in oklch, var(--a) 32%, transparent);
}
.popular-ribbon {
  position: absolute;
  top: 10px;
  inset-inline-end: -3px;
  z-index: 1;
  padding: 2px 8px;
  border-radius: 999px 0 0 999px;
  font-size: 8px;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: white;
  background: linear-gradient(135deg, color-mix(in oklch, var(--a) 80%, white), var(--a));
  box-shadow: 0 8px 18px -10px color-mix(in oklch, var(--a) 85%, transparent);
}

.price-big {
  font-size: 1.85rem;
  font-weight: 900;
  line-height: 0.9;
  letter-spacing: -0.03em;
  color: var(--ui-text-highlighted);
}
.price-big--muted {
  font-size: 1.5rem;
  color: var(--ui-text-muted);
}
.save-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 800;
  color: #064e3b;
  background: linear-gradient(135deg, #a7f3d0, #6ee7b7);
}

/* Buy CTA. The featured one adds a slow shine sweep so the eye lands there first. */
.cta-buy {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: 100%;
  overflow: hidden;
  padding: 9px 10px;
  border-radius: 12px;
  border: 1px solid color-mix(in oklch, white 16%, transparent);
  font-size: 11.5px;
  font-weight: 800;
  color: white;
  background: linear-gradient(135deg, color-mix(in oklch, var(--a) 82%, white), var(--a) 62%, color-mix(in oklch, var(--a) 74%, black));
  box-shadow:
    0 12px 26px -14px color-mix(in oklch, var(--a) 82%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 30%, transparent);
  transition: transform 0.18s ease, box-shadow 0.18s ease, filter 0.18s ease;
}
.cta-buy--hero::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(105deg, transparent 38%, color-mix(in oklch, white 40%, transparent) 50%, transparent 62%);
  transform: translateX(-120%);
  animation: cta-shine 3.6s ease-in-out infinite;
  pointer-events: none;
}
.cta-buy:not(:disabled):hover {
  transform: translateY(-1.5px);
  filter: brightness(1.07);
  box-shadow: 0 18px 34px -14px color-mix(in oklch, var(--a) 90%, transparent);
}
.cta-buy:not(:disabled):hover .cta-arrow {
  transform: translateX(3px);
}
.cta-buy:not(:disabled):active {
  transform: translateY(0) scale(0.99);
}
.cta-buy:disabled {
  cursor: default;
  opacity: 0.6;
}
.cta-arrow {
  transition: transform 0.18s ease;
}

.cta-inert {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: 100%;
  padding: 8px 10px;
  border-radius: 12px;
  font-size: 11px;
  font-weight: 700;
  cursor: default;
  color: var(--ui-text-dimmed);
  background: color-mix(in oklch, var(--ui-bg-elevated) 70%, transparent);
  border: 1px dashed color-mix(in oklch, var(--ui-border) 100%, transparent);
}

.compare {
  background: color-mix(in oklch, var(--ui-bg-elevated) 45%, transparent);
}
/* A paid column is tinted with its own tier hue — violet Lite, green Elite — so the
   table reads as the same ladder the cards above it drew. */
.plan-col {
  color: var(--ui-text-highlighted);
  background: color-mix(in oklch, var(--a) 9%, transparent);
}

@keyframes cta-shine {
  0% { transform: translateX(-120%); }
  58%, 100% { transform: translateX(120%); }
}

@media (prefers-reduced-motion: reduce) {
  .cta-buy--hero::after { animation: none; opacity: 0; }
  .cta-buy:not(:disabled):hover { transform: none; }
}
</style>
