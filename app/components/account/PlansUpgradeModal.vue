<script setup lang="ts">
// Lite vs Elite — one-page plan compare opened from the credits Free chip.
// Free keeps its legal name (small) and markets as Lite; Sponsor markets as Elite.
// Elite offers monthly + yearly Stripe checkout side-by-side so both prices are
// one tap away.
import { YEARLY_MONTHS_PAID, subscriptionMonthlyUsd } from '~/billing/plans'
import { TIER_LOOKS } from '~/themes/tiers'
import { notify } from '~/utils/notify'
import { useCredits } from '~/composables/account/useCredits'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const { t, locale } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const credits = useCredits()

const busy = ref<'monthly' | 'yearly' | null>(null)

const ROW_KEYS = ['credits', 'bots', 'agents', 'copilot', 'connections', 'ui'] as const

const isOnLite = computed(() => (credits.plan.value || 'free') === 'free')
const isOnElite = computed(() => {
  const p = credits.plan.value
  return p === 'sponsor' || p === 'partner'
})

const monthlyUsd = subscriptionMonthlyUsd('sponsor')
const yearlyTotal = monthlyUsd * YEARLY_MONTHS_PAID
const yearlyPerMonth = Math.round((yearlyTotal / 12) * 100) / 100

function fmt(n: number): string {
  return n.toLocaleString(locale.value, { style: 'currency', currency: 'USD' })
}

const monthlyLabel = computed(() => fmt(monthlyUsd))
const yearlyPerMonthLabel = computed(() => fmt(yearlyPerMonth))
const yearlyTotalLabel = computed(() => fmt(yearlyTotal))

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
    :description="t('header.credits.upgrade.subtitle')"
    :ui="{ content: 'w-[calc(100vw-1.5rem)] max-w-2xl sm:max-w-3xl' }"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div class="upgrade flex flex-col gap-3">
        <!-- Column headers: plan name (small) + marketing name (big) + price -->
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
          <!-- Lite / Free -->
          <div
            class="plan-card plan-card--lite flex flex-col gap-2 rounded-2xl border p-3.5"
            :style="{ '--a': TIER_LOOKS.free.accent }"
          >
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <p class="text-[10px] font-semibold uppercase tracking-wider text-muted">
                  {{ t('account.plans.items.free.name') }}
                </p>
                <h3 class="marketing-title text-2xl font-black tracking-tight text-highlighted sm:text-3xl">
                  {{ t('header.credits.upgrade.marketing.free') }}
                </h3>
              </div>
              <span
                v-if="isOnLite"
                class="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide"
                style="color: var(--a); background: color-mix(in oklch, var(--a) 16%, transparent)"
              >
                {{ t('header.credits.upgrade.current') }}
              </span>
            </div>
            <button
              type="button"
              class="buy-btn buy-btn--lite mt-auto"
              disabled
            >
              <span class="buy-btn-price">
                <span class="text-base font-black leading-none">{{ t('header.credits.upgrade.freePrice') }}</span>
                <span class="text-[10px] font-semibold opacity-80">{{ t('header.credits.upgrade.freeForever') }}</span>
              </span>
              <span class="buy-btn-label">
                <UIcon name="i-lucide-check" class="size-3.5" />
                {{ t('header.credits.upgrade.ctaLite') }}
              </span>
            </button>
          </div>

          <!-- Elite / Sponsor -->
          <div
            class="plan-card plan-card--elite relative flex flex-col gap-2 overflow-hidden rounded-2xl border p-3.5"
            :style="{ '--a': TIER_LOOKS.sponsor.accent }"
          >
            <span class="popular-ribbon">{{ t('header.credits.upgrade.mostPopular') }}</span>
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <p class="text-[10px] font-semibold uppercase tracking-wider text-muted">
                  {{ t('account.plans.items.sponsor.name') }}
                </p>
                <h3 class="marketing-title text-2xl font-black tracking-tight text-highlighted sm:text-3xl">
                  {{ t('header.credits.upgrade.marketing.sponsor') }}
                </h3>
              </div>
              <span
                v-if="isOnElite"
                class="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide"
                style="color: var(--a); background: color-mix(in oklch, var(--a) 16%, transparent)"
              >
                {{ t('header.credits.upgrade.current') }}
              </span>
            </div>

            <div class="grid grid-cols-1 gap-2 min-[380px]:grid-cols-2">
              <button
                type="button"
                class="buy-btn buy-btn--elite"
                :disabled="!!busy || isOnElite"
                @click="buyElite('monthly')"
              >
                <span class="buy-btn-price">
                  <span class="text-base font-black leading-none">{{ monthlyLabel }}</span>
                  <span class="text-[10px] font-semibold opacity-80">{{ t('header.credits.upgrade.perMonth') }}</span>
                </span>
                <span class="buy-btn-label">
                  <UIcon
                    :name="busy === 'monthly' ? 'i-lucide-loader-circle' : 'i-lucide-zap'"
                    class="size-3.5"
                    :class="{ 'animate-spin': busy === 'monthly' }"
                  />
                  {{ busy === 'monthly' ? t('header.credits.upgrade.ctaBusy') : t('header.credits.upgrade.ctaEliteMonthly') }}
                </span>
                <span class="text-[9px] font-medium opacity-70">{{ t('header.credits.upgrade.billedMonthly') }}</span>
              </button>

              <button
                type="button"
                class="buy-btn buy-btn--elite buy-btn--featured"
                :disabled="!!busy || isOnElite"
                @click="buyElite('yearly')"
              >
                <span class="save-chip">{{ t('header.credits.upgrade.yearlySave') }}</span>
                <span class="buy-btn-price">
                  <span class="text-base font-black leading-none">{{ yearlyPerMonthLabel }}</span>
                  <span class="text-[10px] font-semibold opacity-80">{{ t('header.credits.upgrade.perMonth') }}</span>
                </span>
                <span class="buy-btn-label">
                  <UIcon
                    :name="busy === 'yearly' ? 'i-lucide-loader-circle' : 'i-lucide-sparkles'"
                    class="size-3.5"
                    :class="{ 'animate-spin': busy === 'yearly' }"
                  />
                  {{ busy === 'yearly' ? t('header.credits.upgrade.ctaBusy') : t('header.credits.upgrade.ctaEliteYearly') }}
                </span>
                <span class="text-[9px] font-medium opacity-70">
                  {{ t('header.credits.upgrade.billedYearly', { total: yearlyTotalLabel }) }}
                </span>
              </button>
            </div>
          </div>
        </div>

        <!-- One-page comparison table — stacks cleanly; always fits the modal -->
        <div class="compare overflow-x-auto rounded-xl border border-default">
          <table class="w-full min-w-[18rem] border-collapse text-left text-[11px] sm:text-xs">
            <thead>
              <tr class="border-b border-default bg-elevated/60">
                <th class="px-2.5 py-2 font-semibold text-muted sm:px-3" />
                <th class="px-2.5 py-2 font-bold text-highlighted sm:px-3">
                  {{ t('header.credits.upgrade.marketing.free') }}
                </th>
                <th class="px-2.5 py-2 font-bold text-highlighted sm:px-3">
                  {{ t('header.credits.upgrade.marketing.sponsor') }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="key in ROW_KEYS"
                :key="key"
                class="border-b border-default/70 last:border-0"
              >
                <th class="whitespace-nowrap px-2.5 py-2 font-medium text-muted sm:px-3">
                  {{ t(`header.credits.upgrade.rows.${key}`) }}
                </th>
                <td class="px-2.5 py-2 text-dimmed sm:px-3">
                  {{ t(`header.credits.upgrade.lite.${key}`) }}
                </td>
                <td class="px-2.5 py-2 font-medium text-highlighted sm:px-3">
                  {{ t(`header.credits.upgrade.elite.${key}`) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </UiModal>
</template>

<style scoped>
.plan-card {
  border-color: color-mix(in oklch, var(--a) 28%, var(--ui-border));
  background:
    linear-gradient(165deg, color-mix(in oklch, var(--a) 10%, transparent), transparent 55%),
    color-mix(in oklch, var(--ui-bg-elevated) 70%, transparent);
}
.plan-card--elite {
  border-color: color-mix(in oklch, var(--a) 48%, var(--ui-border));
  box-shadow: 0 18px 40px -28px color-mix(in oklch, var(--a) 70%, transparent);
}
.marketing-title {
  background: linear-gradient(120deg, var(--ui-text-highlighted), color-mix(in oklch, var(--a) 55%, var(--ui-text-highlighted)));
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.popular-ribbon {
  position: absolute;
  top: 10px;
  inset-inline-end: -2px;
  padding: 2px 10px 2px 8px;
  border-radius: 999px 0 0 999px;
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: white;
  background: linear-gradient(135deg, color-mix(in oklch, var(--a) 85%, white), var(--a));
  box-shadow: 0 6px 14px -8px color-mix(in oklch, var(--a) 80%, transparent);
}

.buy-btn {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  width: 100%;
  padding: 10px 12px;
  border-radius: 14px;
  border: 1px solid transparent;
  text-align: left;
  transition: transform 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease, filter 0.18s ease;
}
.buy-btn:disabled {
  cursor: default;
  opacity: 0.85;
}
.buy-btn--lite {
  color: color-mix(in oklch, var(--a) 75%, var(--ui-text-highlighted));
  background:
    linear-gradient(135deg, color-mix(in oklch, var(--a) 18%, transparent), color-mix(in oklch, var(--a) 8%, transparent));
  border-color: color-mix(in oklch, var(--a) 32%, transparent);
  animation: lite-pulse 3.2s ease-in-out infinite;
}
.buy-btn--elite {
  color: white;
  background: linear-gradient(135deg, color-mix(in oklch, var(--a) 88%, white), var(--a) 55%, color-mix(in oklch, var(--a) 70%, black));
  background-size: 160% 160%;
  animation: elite-shimmer 4.5s ease-in-out infinite;
  box-shadow:
    0 12px 28px -16px color-mix(in oklch, var(--a) 85%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 28%, transparent);
}
.buy-btn--elite:not(:disabled):hover {
  transform: translateY(-1px) scale(1.01);
  filter: brightness(1.06);
  box-shadow: 0 16px 32px -14px color-mix(in oklch, var(--a) 90%, transparent);
}
.buy-btn--elite:not(:disabled):active {
  transform: translateY(0) scale(0.99);
}
.buy-btn--featured {
  outline: 1px solid color-mix(in oklch, white 22%, transparent);
}
.buy-btn-price {
  display: flex;
  align-items: baseline;
  gap: 3px;
}
.buy-btn-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.01em;
  text-transform: uppercase;
}
.save-chip {
  position: absolute;
  top: -7px;
  inset-inline-end: 8px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 8px;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #064e3b;
  background: #a7f3d0;
}

.compare {
  background: color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
}

@keyframes elite-shimmer {
  0%, 100% { background-position: 0% 50%; }
  50% { background-position: 100% 50%; }
}
@keyframes lite-pulse {
  0%, 100% { box-shadow: 0 0 0 0 color-mix(in oklch, var(--a) 0%, transparent); }
  50% { box-shadow: 0 0 0 4px color-mix(in oklch, var(--a) 18%, transparent); }
}

@media (prefers-reduced-motion: reduce) {
  .buy-btn--elite,
  .buy-btn--lite { animation: none; }
  .buy-btn--elite:not(:disabled):hover { transform: none; }
}
</style>
