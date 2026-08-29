<script setup lang="ts">
// Lite vs Elite — the one-page upgrade sheet opened from the credits plan chip.
// Free keeps its legal name (small) and markets as Lite; Sponsor markets as Elite.
//
// This screen has one job: make Elite worth buying in the first two seconds. So the
// Elite side is the hero (offer first on mobile), the headline is the CREDIT GRANT
// rather than the price, the yearly tile carries the savings anchor, and both prices
// stay one tap from Stripe — no billing toggle to discover first.
//
// Credit amounts are DERIVED at the deployment's margin (planCredits / the signup
// bonus), never hardcoded, so the pitch matches what the invoice actually grants.
import {
  YEARLY_MONTHS_PAID,
  SIGNUP_BONUS_CREDITS,
  creditsLabel,
  planCredits,
  subscriptionMonthlyUsd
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

const busy = ref<'monthly' | 'yearly' | null>(null)

const ROW_KEYS = ['credits', 'bots', 'agents', 'copilot', 'connections', 'ui'] as const
const CHIP_KEYS = ['bots', 'agents', 'copilot', 'ui'] as const

const isOnLite = computed(() => (credits.plan.value || 'free') === 'free')
const isOnElite = computed(() => {
  const p = credits.plan.value
  return p === 'sponsor' || p === 'partner'
})

const eliteCredits = computed(() => planCredits('sponsor', margin))
const eliteCreditsLabel = computed(() => creditsLabel(eliteCredits.value))
const liteCreditsLabel = computed(() => creditsLabel(SIGNUP_BONUS_CREDITS))
/** How many Lite sign-up grants fit in one Elite month — the value line. */
const creditsMultiplier = computed(() =>
  Math.max(2, Math.round(eliteCredits.value / SIGNUP_BONUS_CREDITS))
)

const monthlyUsd = subscriptionMonthlyUsd('sponsor')
const yearlyTotal = monthlyUsd * YEARLY_MONTHS_PAID
const yearlyPerMonth = Math.round((yearlyTotal / 12) * 100) / 100
const yearlySaving = Math.round((monthlyUsd * 12 - yearlyTotal) * 100) / 100

function fmt(n: number): string {
  return n.toLocaleString(locale.value, { style: 'currency', currency: 'USD' })
}

const monthlyLabel = computed(() => fmt(monthlyUsd))
const yearlyPerMonthLabel = computed(() => fmt(yearlyPerMonth))
const yearlyTotalLabel = computed(() => fmt(yearlyTotal))
const savingLabel = computed(() => fmt(yearlySaving))

watch(() => props.open, (v) => {
  if (v) void credits.refresh()
})

async function buyElite(interval: 'monthly' | 'yearly'): Promise<void> {
  if (busy.value || isOnElite.value) return
  if (!auth.isAuthenticated.value) {
    emit('update:open', false)
    openAuth('email')
    return
  }
  busy.value = interval
  try {
    const { url } = await $fetch<{ url: string | null }>('/api/billing/checkout', {
      method: 'POST',
      body: { plan: 'sponsor', interval }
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
    :description="t('header.credits.upgrade.subtitle', { n: eliteCreditsLabel })"
    :ui="{ content: 'w-[calc(100vw-1.5rem)] max-w-2xl sm:max-w-3xl' }"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div class="flex flex-col gap-3.5">
        <!-- Offer first on mobile; Lite sits left on desktop as the anchor. -->
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,0.82fr)_minmax(0,1.18fr)]">
          <!-- ── Elite / Sponsor — the hero ───────────────────────────────── -->
          <div
            class="plan-card plan-card--elite relative order-first flex flex-col gap-3 overflow-hidden rounded-2xl border p-4 sm:order-last"
            :style="{ '--a': TIER_LOOKS.sponsor.accent }"
          >
            <span class="aurora aurora--one" aria-hidden="true" />
            <span class="aurora aurora--two" aria-hidden="true" />
            <span class="popular-ribbon">{{ t('header.credits.upgrade.mostPopular') }}</span>

            <div class="relative flex items-start gap-2.5">
              <span class="tier-badge flex size-9 shrink-0 items-center justify-center rounded-xl">
                <ThemesTierMark tier="sponsor" :size="18" />
              </span>
              <div class="min-w-0">
                <p class="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                  {{ t('account.plans.items.sponsor.name') }}
                </p>
                <h3 class="marketing-title text-3xl font-black leading-none tracking-tight sm:text-4xl">
                  {{ t('header.credits.upgrade.marketing.sponsor') }}
                </h3>
              </div>
              <span v-if="isOnElite" class="current-badge ms-auto">
                {{ t('header.credits.upgrade.current') }}
              </span>
            </div>

            <!-- The hook: credits, not price -->
            <div class="relative">
              <p class="hook-line text-lg font-bold leading-tight text-highlighted sm:text-xl">
                {{ t('header.credits.upgrade.eliteHook', { n: eliteCreditsLabel }) }}
              </p>
              <p class="mt-0.5 text-[11px] leading-snug text-muted">
                {{ t('header.credits.upgrade.eliteHookSub', { x: creditsMultiplier }) }}
              </p>
            </div>

            <div class="relative flex flex-wrap gap-1.5">
              <span v-for="key in CHIP_KEYS" :key="key" class="perk-chip">
                <UIcon name="i-lucide-check" class="size-3" />
                {{ t(`header.credits.upgrade.chips.${key}`) }}
              </span>
            </div>

            <!-- Price, anchored against the monthly rate -->
            <div class="relative mt-auto flex flex-col gap-2">
              <div class="flex flex-wrap items-end gap-x-2 gap-y-1">
                <span class="price-big">{{ yearlyPerMonthLabel }}</span>
                <span class="pb-0.5 text-xs font-semibold text-muted">{{ t('header.credits.upgrade.perMonth') }}</span>
                <s class="pb-1 text-xs font-medium text-dimmed">{{ monthlyLabel }}</s>
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="save-pill">
                  <UIcon name="i-lucide-gift" class="size-3" />
                  {{ t('header.credits.upgrade.yearlySave') }} · {{ t('header.credits.upgrade.save', { amount: savingLabel }) }}
                </span>
                <span class="text-[10px] font-medium text-dimmed">
                  {{ t('header.credits.upgrade.billedYearly', { total: yearlyTotalLabel }) }}
                </span>
              </div>

              <button
                type="button"
                class="cta-hero buy-btn--elite buy-btn--yearly"
                :disabled="!!busy || isOnElite"
                @click="buyElite('yearly')"
              >
                <UIcon
                  :name="busy === 'yearly' ? 'i-lucide-loader-circle' : 'i-lucide-sparkles'"
                  class="size-4 shrink-0"
                  :class="{ 'animate-spin': busy === 'yearly' }"
                />
                <span class="cta-hero-label">
                  {{ busy === 'yearly' ? t('header.credits.upgrade.ctaBusy') : t('header.credits.upgrade.ctaEliteYearly') }}
                </span>
                <UIcon name="i-lucide-arrow-right" class="cta-arrow size-4 shrink-0" />
              </button>

              <button
                type="button"
                class="cta-alt buy-btn--elite buy-btn--monthly"
                :disabled="!!busy || isOnElite"
                @click="buyElite('monthly')"
              >
                <UIcon
                  v-if="busy === 'monthly'"
                  name="i-lucide-loader-circle"
                  class="size-3.5 shrink-0 animate-spin"
                />
                {{ busy === 'monthly'
                  ? t('header.credits.upgrade.ctaBusy')
                  : t('header.credits.upgrade.ctaEliteMonthly', { price: monthlyLabel }) }}
              </button>
            </div>
          </div>

          <!-- ── Lite / Free — the anchor ─────────────────────────────────── -->
          <div
            class="plan-card plan-card--lite flex flex-col gap-3 rounded-2xl border p-4"
            :style="{ '--a': TIER_LOOKS.free.accent }"
          >
            <div class="flex items-start gap-2.5">
              <span class="tier-badge flex size-9 shrink-0 items-center justify-center rounded-xl">
                <ThemesTierMark tier="free" :size="18" />
              </span>
              <div class="min-w-0">
                <p class="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">
                  {{ t('account.plans.items.free.name') }}
                </p>
                <h3 class="text-2xl font-black leading-none tracking-tight text-dimmed sm:text-3xl">
                  {{ t('header.credits.upgrade.marketing.free') }}
                </h3>
              </div>
              <span v-if="isOnLite" class="current-badge ms-auto">
                {{ t('header.credits.upgrade.current') }}
              </span>
            </div>

            <div>
              <p class="text-sm font-semibold leading-tight text-muted">
                {{ t('header.credits.upgrade.liteHook', { n: liteCreditsLabel }) }}
              </p>
              <p class="mt-0.5 text-[11px] leading-snug text-dimmed">
                {{ t('header.credits.upgrade.liteHookSub') }}
              </p>
            </div>

            <div class="mt-auto flex flex-col gap-2">
              <div class="flex items-end gap-1.5">
                <span class="text-2xl font-bold leading-none text-muted">{{ t('header.credits.upgrade.freePrice') }}</span>
                <span class="text-[11px] text-dimmed">{{ t('header.credits.upgrade.freeForever') }}</span>
              </div>
              <button type="button" class="cta-lite" disabled>
                <UIcon name="i-lucide-check" class="size-3.5" />
                {{ t('header.credits.upgrade.ctaLite') }}
              </button>
            </div>
          </div>
        </div>

        <!-- One-page comparison — Elite column carries the accent -->
        <div
          class="compare overflow-hidden rounded-xl border border-default"
          :style="{ '--a': TIER_LOOKS.sponsor.accent }"
        >
          <table class="w-full border-collapse text-left text-[11px] sm:text-xs">
            <thead>
              <tr class="border-b border-default bg-elevated/60">
                <th class="px-2.5 py-2 text-[10px] font-semibold uppercase tracking-wider text-dimmed sm:px-3">
                  {{ t('header.credits.upgrade.compareTitle') }}
                </th>
                <th class="px-2.5 py-2 font-bold text-muted sm:px-3">
                  {{ t('header.credits.upgrade.marketing.free') }}
                </th>
                <th class="elite-col px-2.5 py-2 font-bold sm:px-3">
                  {{ t('header.credits.upgrade.marketing.sponsor') }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="key in ROW_KEYS" :key="key" class="border-b border-default/60 last:border-0">
                <th class="whitespace-nowrap px-2.5 py-1.5 font-medium text-muted sm:px-3">
                  {{ t(`header.credits.upgrade.rows.${key}`) }}
                </th>
                <td class="px-2.5 py-1.5 text-dimmed sm:px-3">
                  {{ t(`header.credits.upgrade.lite.${key}`, { n: liteCreditsLabel }) }}
                </td>
                <td class="elite-col px-2.5 py-1.5 font-semibold sm:px-3">
                  {{ t(`header.credits.upgrade.elite.${key}`, { n: eliteCreditsLabel }) }}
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
  border-color: color-mix(in oklch, var(--a) 22%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
}
.plan-card--lite {
  opacity: 0.92;
}
.plan-card--elite {
  border-color: color-mix(in oklch, var(--a) 55%, var(--ui-border));
  background:
    linear-gradient(165deg, color-mix(in oklch, var(--a) 14%, transparent), transparent 60%),
    color-mix(in oklch, var(--ui-bg-elevated) 78%, transparent);
  box-shadow:
    0 24px 50px -30px color-mix(in oklch, var(--a) 75%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 8%, transparent);
}

/* Soft accent light behind the hero card — depth without noise. */
.aurora {
  position: absolute;
  border-radius: 999px;
  filter: blur(34px);
  pointer-events: none;
}
.aurora--one {
  top: -30%;
  inset-inline-end: -12%;
  width: 62%;
  aspect-ratio: 1;
  background: color-mix(in oklch, var(--a) 30%, transparent);
}
.aurora--two {
  bottom: -28%;
  inset-inline-start: -14%;
  width: 52%;
  aspect-ratio: 1;
  background: color-mix(in oklch, var(--a) 18%, transparent);
}

.tier-badge {
  color: var(--a);
  background: color-mix(in oklch, var(--a) 14%, transparent);
  border: 1px solid color-mix(in oklch, var(--a) 30%, transparent);
}
.marketing-title {
  background: linear-gradient(115deg, var(--ui-text-highlighted) 15%, color-mix(in oklch, var(--a) 70%, white));
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.current-badge {
  flex-shrink: 0;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--a);
  background: color-mix(in oklch, var(--a) 16%, transparent);
  border: 1px solid color-mix(in oklch, var(--a) 32%, transparent);
}
.popular-ribbon {
  position: absolute;
  top: 12px;
  inset-inline-end: -3px;
  z-index: 1;
  padding: 3px 10px 3px 9px;
  border-radius: 999px 0 0 999px;
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: white;
  background: linear-gradient(135deg, color-mix(in oklch, var(--a) 80%, white), var(--a));
  box-shadow: 0 8px 18px -10px color-mix(in oklch, var(--a) 85%, transparent);
}
.hook-line {
  text-wrap: balance;
}

.perk-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  color: color-mix(in oklch, var(--a) 55%, var(--ui-text-highlighted));
  background: color-mix(in oklch, var(--a) 12%, transparent);
  border: 1px solid color-mix(in oklch, var(--a) 24%, transparent);
}

.price-big {
  font-size: 2.5rem;
  font-weight: 900;
  line-height: 0.9;
  letter-spacing: -0.03em;
  color: var(--ui-text-highlighted);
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

/* Hero CTA: one obvious thing to press. Gradient + slow shine sweep + lift. */
.cta-hero {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  overflow: hidden;
  padding: 12px 16px;
  border-radius: 14px;
  border: 1px solid color-mix(in oklch, white 18%, transparent);
  font-size: 14px;
  font-weight: 800;
  letter-spacing: 0.01em;
  color: white;
  background: linear-gradient(135deg, color-mix(in oklch, var(--a) 80%, white), var(--a) 60%, color-mix(in oklch, var(--a) 72%, black));
  box-shadow:
    0 14px 30px -14px color-mix(in oklch, var(--a) 85%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 32%, transparent);
  transition: transform 0.18s ease, box-shadow 0.18s ease, filter 0.18s ease;
}
.cta-hero::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(105deg, transparent 38%, color-mix(in oklch, white 40%, transparent) 50%, transparent 62%);
  transform: translateX(-120%);
  animation: cta-shine 3.6s ease-in-out infinite;
  pointer-events: none;
}
.cta-hero:not(:disabled):hover {
  transform: translateY(-1.5px);
  filter: brightness(1.07);
  box-shadow: 0 20px 38px -14px color-mix(in oklch, var(--a) 90%, transparent);
}
.cta-hero:not(:disabled):hover .cta-arrow {
  transform: translateX(3px);
}
.cta-hero:not(:disabled):active {
  transform: translateY(0) scale(0.99);
}
.cta-hero:disabled {
  cursor: default;
  opacity: 0.6;
}
.cta-hero:disabled::after {
  animation: none;
  opacity: 0;
}
.cta-arrow {
  transition: transform 0.18s ease;
}

/* Secondary buy: still one click, deliberately quieter than the hero. */
.cta-alt {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  padding: 7px 12px;
  border-radius: 11px;
  font-size: 11px;
  font-weight: 700;
  color: color-mix(in oklch, var(--a) 60%, var(--ui-text-highlighted));
  background: color-mix(in oklch, var(--a) 8%, transparent);
  border: 1px solid color-mix(in oklch, var(--a) 26%, transparent);
  transition: border-color 0.16s ease, background 0.16s ease;
}
.cta-alt:not(:disabled):hover {
  background: color-mix(in oklch, var(--a) 14%, transparent);
  border-color: color-mix(in oklch, var(--a) 45%, transparent);
}
.cta-alt:disabled {
  cursor: default;
  opacity: 0.6;
}

.cta-lite {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  padding: 9px 12px;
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
.elite-col {
  color: var(--ui-text-highlighted);
  background: color-mix(in oklch, var(--a) 9%, transparent);
}

@keyframes cta-shine {
  0% { transform: translateX(-120%); }
  58%, 100% { transform: translateX(120%); }
}

@media (prefers-reduced-motion: reduce) {
  .cta-hero::after { animation: none; opacity: 0; }
  .cta-hero:not(:disabled):hover { transform: none; }
}
</style>
