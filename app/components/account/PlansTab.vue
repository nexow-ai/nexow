<script setup lang="ts">
// Account → Plans. Four animated, accent-tinted plan cards (Free · Supporter ·
// Sponsor · Partner) sharing the glowing-tile aesthetic of SignInBenefits: per-card
// --a accent driving tint/border/hover-glow, a single staggered entrance, a live
// "Most popular" ribbon on the featured tier. Prices/quotas come from plans.ts,
// copy from i18n. Billing (monthly/yearly) toggles the headline price; yearly is
// "2 months free" (pay for 10). A paid CTA opens the auth modal when signed out;
// signed in, it starts Stripe Checkout (/api/billing/checkout) and redirects. A
// deploy without Stripe configured answers 503, which shows a "coming soon" notice.
import { YEARLY_MONTHS_PAID, planCredits } from '~/billing/plans'
import { buildPlans, PARTNER_CONTACT, type PlanMeta, type PlanKey } from './plans'
import { notify } from '~/utils/notify'
import { useCredits } from '~/composables/account/useCredits'
import { useCreditMargin } from '~/composables/account/useCreditMargin'

const { t, locale } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const credits = useCredits()

// Load the current plan/balance when the tab mounts (no-op / defaults when signed out).
onMounted(() => { void credits.load() })

// Which plan's checkout is redirecting right now (disables that card's CTA).
const busy = ref<PlanKey | null>(null)

// Sub-view: plan cards, credit packs, or billing/invoice history.
type PlansView = 'plans' | 'packs' | 'billing'
const view = ref<PlansView>('plans')
const viewItems = computed(() => [
  { value: 'plans', label: t('account.plans.tabPlans'), icon: 'i-lucide-sparkles' },
  { value: 'packs', label: t('account.plans.tabPacks'), icon: 'i-lucide-package' },
  { value: 'billing', label: t('account.plans.tabBilling'), icon: 'i-lucide-receipt' }
])

// Deep links (`/?account=tokenPacks`) and other surfaces can land on a subtab.
const { plansSectionRequest, clearPlansSectionRequest } = useAccount()
watch(plansSectionRequest, (request) => {
  if (!request) return
  view.value = request.section
  clearPlansSectionRequest()
}, { immediate: true })

const billing = ref<'monthly' | 'yearly'>('yearly')
const billingItems = computed(() => [
  { value: 'monthly', label: t('account.plans.billing.monthly') },
  { value: 'yearly', label: t('account.plans.billing.yearly') }
])

function fmt(n: number): string {
  return '$' + n.toLocaleString(locale.value, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

interface PriceView { big: string, period?: string, sub?: string }
function priceOf(p: PlanMeta): PriceView {
  if (p.key === 'free') return { big: t('account.plans.free'), sub: t('account.plans.freeForever') }
  if (p.monthly == null) return { big: t('account.plans.custom'), sub: t('account.plans.partnerPrice') }
  if (billing.value === 'yearly') {
    const annual = p.monthly * YEARLY_MONTHS_PAID
    const eff = Math.round((annual / 12) * 100) / 100
    return { big: fmt(eff), period: t('account.plans.perMonth'), sub: t('account.plans.billedYearly', { total: fmt(annual) }) }
  }
  return { big: fmt(p.monthly), period: t('account.plans.perMonth'), sub: t('account.plans.billedMonthly') }
}

// Plan cards, with the monthly-credit stat derived at the deployment's margin (matches the
// amount the invoice grants). buildPlans is pure; the margin is a build-time constant.
const plans = computed(() => buildPlans(useCreditMargin()))

// meta + resolved price in one pass; recomputes on billing/locale change.
const cards = computed(() => plans.value.map(p => ({ meta: p, price: priceOf(p) })))

/** The monthly grant a paid plan's "{n} credits every month" feature line names — the
 *  DERIVED amount (price ÷ credit sale price), never a number typed into the locale,
 *  so the copy can't drift from what the invoice grants. */
function featureCredits(meta: PlanMeta): string {
  return planCredits(meta.key, useCreditMargin()).toLocaleString()
}

// The live plan from the credit account (defaults to 'free' when signed out / unloaded).
const currentPlanKey = computed<PlanKey>(() => (credits.plan.value as PlanKey) || 'free')
const currentPlanMeta = computed(() => plans.value.find(p => p.key === currentPlanKey.value) ?? plans.value[0]!)

const isCurrent = (p: PlanMeta) => p.key === currentPlanKey.value && auth.isAuthenticated.value

function ctaLabel(p: PlanMeta): string {
  return isCurrent(p) ? t('account.plans.currentPlan') : t(`account.plans.items.${p.key}.cta`)
}
function ctaIcon(p: PlanMeta): string {
  if (isCurrent(p)) return 'i-lucide-check'
  return p.cta === 'contact' ? 'i-lucide-mail' : 'i-lucide-arrow-right'
}
function ctaColor(p: PlanMeta): 'primary' | 'neutral' {
  return isCurrent(p) || p.cta === 'contact' ? 'neutral' : 'primary'
}
function ctaVariant(p: PlanMeta): 'solid' | 'subtle' | 'outline' | 'soft' {
  if (isCurrent(p)) return 'soft'
  if (p.featured) return 'solid'
  if (p.cta === 'contact') return 'outline'
  return 'subtle'
}
// Locally remap the button's `primary` token to the card accent so each CTA wears
// its own card colour (Supporter → purple, Free → cyan…). Neutral CTAs (contact,
// current-plan) keep the theme neutral.
function ctaStyle(p: PlanMeta): Record<string, string> {
  return ctaColor(p) === 'primary' ? { '--ui-primary': p.accent } : {}
}

async function onCta(p: PlanMeta): Promise<void> {
  if (isCurrent(p) || busy.value) return
  if (p.cta === 'contact') {
    if (import.meta.client) window.location.href = PARTNER_CONTACT
    return
  }
  if (!auth.isAuthenticated.value) {
    openAuth('email')
    return
  }
  // Signed in + paid tier → start Stripe Checkout and redirect to it.
  busy.value = p.key
  try {
    const { url } = await $fetch<{ url: string | null }>('/api/billing/checkout', {
      method: 'POST',
      body: { plan: p.key, interval: billing.value }
    })
    if (url && import.meta.client) {
      window.location.href = url
      return // navigating away; keep the button disabled through the redirect
    }
    throw new Error('no checkout url')
  } catch (err) {
    const status = (err as { statusCode?: number; status?: number })?.statusCode
      ?? (err as { response?: { status?: number } })?.response?.status
    if (status === 503) {
      // Billing backend isn't configured on this deploy — keep the friendly nudge.
      notify({ level: 'info', kind: 'promo', source: 'plans', title: t('account.plans.soonTitle'), description: t('account.plans.soonBody') })
    } else {
      notify({ level: 'error', source: 'plans', title: t('account.plans.soonTitle'), description: t('account.plans.soonBody') })
    }
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <UiSegmentedControl
      :model-value="view"
      :items="viewItems"
      size="sm"
      class="mx-auto"
      @update:model-value="view = ($event as PlansView)"
    />

    <AccountTokenPacksTab v-if="view === 'packs'" />
    <AccountBillingHistory v-else-if="view === 'billing'" />
    <div v-else class="plans-tab flex flex-col gap-3 p-2.5">
    <!-- Hero + billing toggle -->
    <div class="plans-hero relative overflow-hidden rounded-2xl border px-3 py-3 pt-6">
      <span class="hero-glow hero-glow--cyan" />
      <span class="hero-glow hero-glow--violet" />
      <UTooltip :text="t('account.plans.currentPlan')">
        <span
          class="current-plan-chip"
          :style="{ '--a': currentPlanMeta.accent }"
          :aria-label="t('account.plans.currentPlan')"
        >
          <ThemesTierMark :tier="currentPlanMeta.key" :size="12" />
          {{ t(`account.plans.items.${currentPlanMeta.key}.name`) }}
        </span>
      </UTooltip>
      <div class="relative flex flex-col items-center gap-2 text-center">
        <h3 class="plans-heading text-xl font-bold tracking-tight">{{ t('account.plans.heading') }}</h3>
        <div class="tier-icons flex items-center justify-center gap-1.5">
          <UTooltip
            v-for="p in plans"
            :key="p.key"
            :text="t(`account.plans.items.${p.key}.name`)"
          >
            <span
              class="tier-ico flex size-6 shrink-0 items-center justify-center rounded-lg"
              :style="{ '--a': p.accent }"
              :aria-label="t(`account.plans.items.${p.key}.name`)"
            >
              <ThemesTierMark :tier="p.key" :size="13" />
            </span>
          </UTooltip>
        </div>
        <div class="flex flex-col gap-1">
          <p class="mx-auto max-w-[16rem] text-xs leading-relaxed text-muted">{{ t('account.plans.subheading') }}</p>
          <p class="mx-auto max-w-[16rem] text-xs leading-relaxed text-muted">{{ t('account.plans.subheading2') }}</p>
        </div>
        <div class="mt-1 flex flex-col items-center">
          <UiSegmentedControl
            :model-value="billing"
            :items="billingItems"
            size="sm"
            @update:model-value="billing = ($event as typeof billing)"
          />
          <!-- Only on Yearly: collapses its own height + fades, so the cards below don't jump. -->
          <div class="chip-slot" :class="{ 'chip-slot--open': billing === 'yearly' }">
            <div class="chip-slot-inner">
              <span class="save-note">
                <UIcon name="i-lucide-gift" class="size-3" />
                {{ t('account.plans.yearlySave') }}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Plan cards -->
    <div class="flex flex-col gap-2.5">
      <div
        v-for="(c, i) in cards"
        :key="c.meta.key"
        class="plan-card relative flex flex-col gap-2.5 rounded-2xl border p-3"
        :class="{ 'plan-card--featured': c.meta.featured }"
        :style="{ '--a': c.meta.accent, animationDelay: `${i * 70}ms` }"
      >
        <span v-if="c.meta.featured" class="popular-ribbon">
          <UIcon name="i-lucide-trending-up" class="size-3" />
          {{ t('account.plans.popular') }}
        </span>
        <span
          v-if="c.meta.key === currentPlanKey"
          class="current-card-chip"
        >
          <UIcon name="i-lucide-check" class="size-3" />
          {{ t('account.plans.currentPlanBadge') }}
        </span>

        <!-- Header -->
        <div class="flex items-center gap-2.5">
          <span class="plan-ico flex size-9 shrink-0 items-center justify-center rounded-xl">
            <ThemesTierMark :tier="c.meta.key" :size="19" />
          </span>
          <div class="min-w-0 flex-1">
            <h4 class="text-sm font-semibold text-highlighted">{{ t(`account.plans.items.${c.meta.key}.name`) }}</h4>
            <p class="text-[11px] leading-snug text-dimmed">{{ t(`account.plans.items.${c.meta.key}.tagline`) }}</p>
          </div>
        </div>

        <!-- Price -->
        <div>
          <div class="flex items-baseline gap-1">
            <span class="price-big text-highlighted">{{ c.price.big }}</span>
            <span v-if="c.price.period" class="text-xs font-medium text-muted">{{ c.price.period }}</span>
          </div>
          <p v-if="c.price.sub" class="mt-0.5 text-[11px] text-dimmed">{{ c.price.sub }}</p>
        </div>

        <!-- Stat pills -->
        <div v-if="c.meta.stats.length" class="grid grid-cols-3 gap-1.5">
          <div
            v-for="s in c.meta.stats"
            :key="s.labelKey"
            class="stat flex flex-col items-center gap-0.5 rounded-xl border px-1 py-1.5"
          >
            <UIcon :name="s.icon" class="stat-ico size-3.5" />
            <span class="text-[13px] font-bold leading-none text-highlighted">{{ s.value }}</span>
            <span class="text-center text-[8px] font-semibold uppercase leading-tight tracking-wide text-dimmed">
              {{ t(`account.plans.stats.${s.labelKey}`) }}
            </span>
          </div>
        </div>

        <!-- CTA -->
        <UButton
          :label="ctaLabel(c.meta)"
          :icon="ctaIcon(c.meta)"
          :color="ctaColor(c.meta)"
          :variant="ctaVariant(c.meta)"
          :disabled="isCurrent(c.meta) || (!!busy && busy !== c.meta.key)"
          :loading="busy === c.meta.key"
          :style="ctaStyle(c.meta)"
          size="sm"
          block
          class="plan-cta"
          @click="onCta(c.meta)"
        />

        <!-- Features -->
        <div class="flex flex-col gap-1.5">
          <p v-if="c.meta.inherits" class="inherits-label">
            {{ t('account.plans.everythingIn', { plan: t(`account.plans.items.${c.meta.inherits}.name`) }) }}
          </p>
          <ul class="flex flex-col gap-1">
            <li
              v-for="f in c.meta.features"
              :key="f"
              class="flex items-start gap-1.5 text-[11px] leading-snug text-muted"
            >
              <UIcon name="i-lucide-check" class="feat-check mt-0.5 size-3 shrink-0" />
              <span>{{ t(`account.plans.items.${c.meta.key}.features.${f}`, { n: featureCredits(c.meta) }) }}</span>
            </li>
          </ul>
        </div>
      </div>
    </div>
    </div>
  </div>
</template>

<style scoped>
.plans-tab {
  position: relative;
  overflow: hidden;
  border: 1px solid color-mix(in oklch, var(--ui-border) 86%, transparent);
  border-radius: 1.35rem;
  background:
    radial-gradient(circle at 15% -5%, color-mix(in oklch, var(--ui-primary) 15%, transparent), transparent 32%),
    radial-gradient(circle at 92% 4%, color-mix(in oklch, #a855f7 12%, transparent), transparent 30%),
    color-mix(in oklch, var(--ui-bg-elevated) 70%, transparent);
  box-shadow:
    0 18px 48px -34px color-mix(in oklch, var(--ui-primary) 55%, black),
    inset 0 1px 0 color-mix(in oklch, white 12%, transparent);
}
.plans-hero {
  border-color: color-mix(in oklch, var(--ui-primary) 24%, var(--ui-border));
  background:
    linear-gradient(135deg, color-mix(in oklch, var(--ui-primary) 12%, transparent), transparent 50%),
    color-mix(in oklch, var(--ui-bg) 80%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklch, white 15%, transparent);
}
.hero-glow {
  position: absolute;
  width: 96px;
  height: 96px;
  border-radius: 999px;
  opacity: .5;
  filter: blur(26px);
  pointer-events: none;
}
.hero-glow--cyan { left: -34px; top: -40px; background: #22d3ee; }
.hero-glow--violet { right: -40px; bottom: -46px; background: #a855f7; }
.current-plan-chip {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: .03em;
  color: var(--a);
  background: color-mix(in oklch, var(--a) 16%, var(--ui-bg));
  border: 1px solid color-mix(in oklch, var(--a) 34%, transparent);
  box-shadow: 0 4px 14px -8px color-mix(in oklch, var(--a) 70%, black);
}
.plans-heading {
  font-size: 1.375rem;
  line-height: 1.2;
  background: linear-gradient(
    90deg,
    #22d3ee 0%,
    #b072ff 25%,
    #22c55e 50%,
    #f6c25a 75%,
    #22d3ee 100%
  );
  background-size: 300% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  animation: plans-heading-shine 5s linear infinite;
}
.tier-ico {
  color: var(--a);
  background:
    linear-gradient(135deg, color-mix(in oklch, var(--a) 24%, transparent), color-mix(in oklch, var(--a) 8%, transparent));
  border: 1px solid color-mix(in oklch, var(--a) 36%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklch, white 16%, transparent);
}
/* Height-collapsing slot: 0fr → 1fr animates the row height, so showing/hiding the
   chip glides instead of snapping the layout. */
.chip-slot {
  display: grid;
  grid-template-rows: 0fr;
  margin-top: 0;
  opacity: 0;
  transition: grid-template-rows .28s ease, opacity .22s ease, margin-top .28s ease;
}
.chip-slot--open {
  grid-template-rows: 1fr;
  margin-top: .375rem;
  opacity: 1;
}
.chip-slot-inner {
  min-height: 0;
  overflow: hidden;
}
.save-note {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: .03em;
  color: #059669;
  background: color-mix(in oklch, #16c79a 12%, transparent);
  border: 1px solid color-mix(in oklch, #16c79a 26%, transparent);
}

/* Accent card — translucent tint over the surface so it reads on light and dark. */
.plan-card {
  border-color: color-mix(in oklch, var(--a) 18%, var(--ui-border));
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--a) 6%, transparent), transparent 60%),
    color-mix(in oklch, var(--ui-bg) 74%, transparent);
  box-shadow: 0 1px 0 color-mix(in oklch, white 10%, transparent) inset;
  transition: border-color .25s, box-shadow .25s, transform .25s;
  animation: card-in .45s ease both;
}
.plan-card:hover {
  border-color: color-mix(in oklch, var(--a) 48%, transparent);
  box-shadow: 0 16px 34px -20px color-mix(in oklch, var(--a) 75%, transparent);
  transform: translateY(-2px);
}
.plan-card--featured {
  border-color: color-mix(in oklch, var(--a) 52%, transparent);
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--a) 13%, transparent), transparent 55%),
    color-mix(in oklch, var(--ui-bg-elevated) 82%, transparent);
  box-shadow:
    0 20px 44px -26px color-mix(in oklch, var(--a) 85%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 14%, transparent);
}
.popular-ribbon {
  position: absolute;
  top: -9px;
  right: 12px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 9px;
  font-weight: 800;
  letter-spacing: .05em;
  text-transform: uppercase;
  color: white;
  background: linear-gradient(135deg, color-mix(in oklch, var(--a) 88%, white), var(--a));
  border: 1px solid color-mix(in oklch, white 30%, transparent);
  box-shadow: 0 6px 16px -8px color-mix(in oklch, var(--a) 90%, black);
}
.current-card-chip {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: .04em;
  text-transform: uppercase;
  color: var(--ui-text-muted);
  background: color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent);
  border: 1px solid color-mix(in oklch, var(--ui-border) 92%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklch, white 10%, transparent);
}
.plan-ico {
  color: var(--a);
  background:
    linear-gradient(135deg, color-mix(in oklch, var(--a) 24%, transparent), color-mix(in oklch, var(--a) 8%, transparent));
  border: 1px solid color-mix(in oklch, var(--a) 36%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklch, white 16%, transparent);
}
.price-big {
  font-size: 1.6rem;
  font-weight: 800;
  line-height: 1;
  letter-spacing: -.02em;
}
.stat {
  border-color: color-mix(in oklch, var(--a) 16%, var(--ui-border));
  background: color-mix(in oklch, var(--a) 6%, transparent);
}
.stat-ico { color: var(--a); }
.inherits-label {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: .04em;
  text-transform: uppercase;
  color: color-mix(in oklch, var(--a) 65%, var(--ui-text-muted));
}
.feat-check { color: var(--a); }
.plan-cta { box-shadow: 0 10px 22px -14px color-mix(in oklch, var(--a) 55%, black); }

@keyframes card-in {
  from { opacity: 0; transform: translateY(12px); }
  to { opacity: 1; transform: none; }
}
@keyframes plans-heading-shine {
  0% { background-position: 0% 50%; }
  100% { background-position: 100% 50%; }
}
@media (prefers-reduced-motion: reduce) {
  .plan-card { animation: none !important; }
  .plan-card:hover { transform: none; }
  .chip-slot { transition: opacity .15s ease; }
  .plans-heading { animation: none; background-position: 0% 50%; }
}
</style>
