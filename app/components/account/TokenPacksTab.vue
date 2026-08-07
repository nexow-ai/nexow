<script setup lang="ts">
// Account → Plans → Packs. Gamified one-time credit top-ups built on CREDIT_PACKS +
// Stripe checkout (same rail as BuyCreditsModal). Each tier gets its own animated
// SVG loot art, accent, and staggered card entrance — PlansTab energy, pack shop form.
import { CREDIT_PACKS, packCredits, packDiscount, type CreditPack } from '~/billing/plans'
import { formatTokens } from '~/codegen/usage'
import { useCreditMargin } from '~/composables/account/useCreditMargin'
import { useCredits } from '~/composables/account/useCredits'
import { notify } from '~/utils/notify'

type PackTier = 'starter' | 'boost' | 'power' | 'legend'

interface PackView {
  pack: CreditPack
  tier: PackTier
  accent: string
  credits: number
  discountPct: number
}

const TIER_BY_ID: Record<string, PackTier> = {
  cr20k: 'starter',
  cr75k: 'boost',
  cr250k: 'power',
  cr750k: 'legend'
}

const ACCENT_BY_TIER: Record<PackTier, string> = {
  starter: '#a78bfa',
  boost: '#38bdf8',
  power: '#f6c25a',
  legend: '#f472b6'
}

const { t, locale } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const credits = useCredits()
const margin = useCreditMargin()

onMounted(() => { void credits.load() })

const busy = ref<string | null>(null)

const packs = computed<PackView[]>(() =>
  CREDIT_PACKS.map((pack) => {
    const tier = TIER_BY_ID[pack.id] ?? 'starter'
    return {
      pack,
      tier,
      accent: ACCENT_BY_TIER[tier],
      credits: packCredits(pack, margin),
      discountPct: Math.round(packDiscount(pack) * 100)
    }
  })
)

function usd(cents: number): string {
  return (cents / 100).toLocaleString(locale.value, { style: 'currency', currency: 'USD' })
}

function perK(view: PackView): string {
  const per1k = view.pack.priceCents / 100 / (view.credits / 1000)
  return per1k.toLocaleString(locale.value, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 3
  })
}

async function buy(view: PackView): Promise<void> {
  if (busy.value) return
  if (!auth.isAuthenticated.value) {
    openAuth('email')
    return
  }
  busy.value = view.pack.id
  try {
    const { url } = await $fetch<{ url: string | null }>('/api/billing/checkout-credits', {
      method: 'POST',
      body: { packId: view.pack.id }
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
  <div class="packs-tab flex flex-col gap-3 p-2.5">
    <!-- Hero vault -->
    <div class="packs-hero relative overflow-hidden rounded-2xl border px-3 pb-3 pt-4">
      <span class="hero-glow hero-glow--gold" />
      <span class="hero-glow hero-glow--violet" />

      <UTooltip v-if="credits.loaded.value" :text="t('account.tokenPacks.balance')">
        <div class="balance-chip">
          <UIcon name="i-lucide-coins" class="size-3" />
          {{ formatTokens(credits.available.value) }}
        </div>
      </UTooltip>

      <div class="relative flex flex-col items-center gap-2 text-center">
        <div class="vault-stage" aria-hidden="true">
          <svg class="vault-svg" viewBox="0 0 160 96" fill="none">
            <!-- Orbit rings -->
            <ellipse class="orbit" cx="80" cy="52" rx="58" ry="22" />
            <ellipse class="orbit orbit--slow" cx="80" cy="52" rx="40" ry="14" />

            <!-- Floating coins -->
            <g class="coin coin--a">
              <circle cx="28" cy="28" r="7" class="coin-face" />
              <text x="28" y="31" text-anchor="middle" class="coin-mark">₦</text>
            </g>
            <g class="coin coin--b">
              <circle cx="132" cy="34" r="6" class="coin-face" />
              <text x="132" y="37" text-anchor="middle" class="coin-mark">₦</text>
            </g>
            <g class="coin coin--c">
              <circle cx="118" cy="70" r="5" class="coin-face" />
              <text x="118" y="72.5" text-anchor="middle" class="coin-mark">₦</text>
            </g>

            <!-- Chest body -->
            <g class="chest">
              <rect x="48" y="44" width="64" height="36" rx="8" class="chest-body" />
              <path d="M48 56h64" class="chest-seam" />
              <rect x="54" y="30" width="52" height="18" rx="6" class="chest-lid" />
              <circle cx="80" cy="58" r="5" class="chest-lock" />
              <rect x="78" y="52" width="4" height="8" rx="1" class="chest-keyhole" />
              <!-- Shine sweep -->
              <rect x="48" y="44" width="64" height="36" rx="8" class="chest-shine" />
            </g>

            <!-- Sparkles -->
            <path class="spark spark--1" d="M42 22l1.4 3.2 3.2 1.4-3.2 1.4-1.4 3.2-1.4-3.2-3.2-1.4 3.2-1.4z" />
            <path class="spark spark--2" d="M120 18l1.1 2.6 2.6 1.1-2.6 1.1-1.1 2.6-1.1-2.6-2.6-1.1 2.6-1.1z" />
            <path class="spark spark--3" d="M96 78l1 2.2 2.2 1-2.2 1-1 2.2-1-2.2-2.2-1 2.2-1z" />
          </svg>
        </div>

        <h3 class="packs-heading text-xl font-bold tracking-tight">
          {{ t('account.tokenPacks.heading') }}
        </h3>
        <p class="mx-auto max-w-[17rem] text-xs leading-relaxed text-muted">
          {{ t('account.tokenPacks.subheading') }}
        </p>
      </div>
    </div>

    <!-- Pack cards -->
    <div class="flex flex-col gap-2.5">
      <button
        v-for="(view, i) in packs"
        :key="view.pack.id"
        type="button"
        class="pack-card relative flex flex-col gap-2.5 rounded-2xl border p-3 text-left"
        :class="{ 'pack-card--featured': view.pack.featured }"
        :style="{ '--a': view.accent, animationDelay: `${i * 70}ms` }"
        :disabled="!!busy"
        @click="buy(view)"
      >
        <span v-if="view.pack.featured" class="best-ribbon">
          <UIcon name="i-lucide-flame" class="size-3" />
          {{ t('account.tokenPacks.bestValue') }}
        </span>
        <span v-else-if="view.discountPct > 0" class="bonus-chip">
          {{ t('account.tokenPacks.bonus', { pct: view.discountPct }) }}
        </span>

        <div class="flex items-center gap-3">
          <!-- Per-tier loot art -->
          <span class="pack-art shrink-0" aria-hidden="true">
            <svg v-if="view.tier === 'starter'" class="art-svg" viewBox="0 0 56 56" fill="none">
              <circle cx="28" cy="28" r="24" class="art-halo" />
              <path d="M16 24c0-6 5-10 12-10s12 4 12 10v14c0 4-4 8-12 8s-12-4-12-8V24z" class="art-fill" />
              <path d="M16 28h24" class="art-stroke" />
              <circle cx="28" cy="34" r="3.5" class="art-gem" />
              <path class="art-spark" d="M40 16l1 2.4 2.4 1-2.4 1-1 2.4-1-2.4-2.4-1 2.4-1z" />
            </svg>
            <svg v-else-if="view.tier === 'boost'" class="art-svg" viewBox="0 0 56 56" fill="none">
              <circle cx="28" cy="28" r="24" class="art-halo" />
              <path d="M18 22h20l3 8v12c0 3-3 6-13 6s-13-3-13-6V30l3-8z" class="art-fill" />
              <path d="M18 30h20" class="art-stroke" />
              <path d="M24 18c2-4 6-4 8 0" class="art-stroke" stroke-linecap="round" />
              <path d="M28 34l-3 5h6l-3-5z" class="art-gem" />
              <g class="art-orbit-dots">
                <circle cx="14" cy="20" r="1.6" />
                <circle cx="42" cy="18" r="1.4" />
                <circle cx="44" cy="36" r="1.2" />
              </g>
            </svg>
            <svg v-else-if="view.tier === 'power'" class="art-svg art-svg--power" viewBox="0 0 56 56" fill="none">
              <circle cx="28" cy="28" r="24" class="art-halo" />
              <rect x="14" y="26" width="28" height="18" rx="5" class="art-fill" />
              <path d="M16 22h24l2 6H14l2-6z" class="art-lid" />
              <circle cx="28" cy="34" r="3.5" class="art-gem" />
              <path class="art-spark art-spark--a" d="M12 16l1.2 2.8 2.8 1.2-2.8 1.2-1.2 2.8-1.2-2.8-2.8-1.2 2.8-1.2z" />
              <path class="art-spark art-spark--b" d="M42 12l1 2.4 2.4 1-2.4 1-1 2.4-1-2.4-2.4-1 2.4-1z" />
              <rect x="14" y="26" width="28" height="18" rx="5" class="art-shine" />
            </svg>
            <svg v-else class="art-svg art-svg--legend" viewBox="0 0 56 56" fill="none">
              <circle cx="28" cy="28" r="24" class="art-halo art-halo--pulse" />
              <path d="M18 20h20v8l4 4v12c0 3-4 6-14 6s-14-3-14-6V32l4-4v-8z" class="art-fill" />
              <path d="M22 20v-4c0-3 2.5-5 6-5s6 2 6 5v4" class="art-stroke" />
              <circle cx="28" cy="34" r="4" class="art-gem" />
              <path class="art-crystal" d="M28 10l3 6-3 2-3-2 3-6z" />
              <path class="art-spark art-spark--a" d="M10 28l1 2.2 2.2 1-2.2 1-1 2.2-1-2.2-2.2-1 2.2-1z" />
              <path class="art-spark art-spark--b" d="M46 22l1.1 2.4 2.4 1.1-2.4 1.1-1.1 2.4-1.1-2.4-2.4-1.1 2.4-1.1z" />
            </svg>
          </span>

          <div class="min-w-0 flex-1">
            <h4 class="text-sm font-semibold text-highlighted">
              {{ t(`account.tokenPacks.tiers.${view.pack.id}.name`) }}
            </h4>
            <p class="text-[11px] leading-snug text-dimmed">
              {{ t(`account.tokenPacks.tiers.${view.pack.id}.tagline`) }}
            </p>
          </div>
        </div>

        <div class="flex items-end justify-between gap-2">
          <div>
            <div class="flex items-baseline gap-1.5">
              <span class="credits-big text-highlighted">{{ formatTokens(view.credits) }}</span>
              <span class="text-[11px] font-medium text-muted">{{ t('account.tokenPacks.credits') }}</span>
            </div>
            <p class="mt-0.5 text-[10px] text-dimmed">
              {{ t('account.tokenPacks.perK', { price: perK(view) }) }}
            </p>
          </div>
          <div class="flex flex-col items-end gap-1">
            <span class="price-tag">{{ usd(view.pack.priceCents) }}</span>
            <span class="cta-pill">
              <UIcon
                :name="busy === view.pack.id ? 'i-lucide-loader-circle' : 'i-lucide-zap'"
                class="size-3"
                :class="{ 'animate-spin': busy === view.pack.id }"
              />
              {{ busy === view.pack.id
                ? t('account.tokenPacks.buying')
                : (auth.isAuthenticated.value ? t('account.tokenPacks.buy') : t('account.tokenPacks.signIn')) }}
            </span>
          </div>
        </div>
      </button>
    </div>

    <p class="px-1 text-[10px] leading-relaxed text-dimmed">
      {{ t('account.tokenPacks.footnote') }}
    </p>
  </div>
</template>

<style scoped>
.packs-tab {
  position: relative;
  overflow: hidden;
  border: 1px solid color-mix(in oklch, var(--ui-border) 86%, transparent);
  border-radius: 1.35rem;
  background:
    radial-gradient(circle at 12% -8%, color-mix(in oklch, #f6c25a 16%, transparent), transparent 34%),
    radial-gradient(circle at 94% 6%, color-mix(in oklch, #a855f7 12%, transparent), transparent 30%),
    color-mix(in oklch, var(--ui-bg-elevated) 70%, transparent);
  box-shadow:
    0 18px 48px -34px color-mix(in oklch, #f6c25a 45%, black),
    inset 0 1px 0 color-mix(in oklch, white 12%, transparent);
}

.packs-hero {
  border-color: color-mix(in oklch, #f6c25a 28%, var(--ui-border));
  background:
    linear-gradient(135deg, color-mix(in oklch, #f6c25a 12%, transparent), transparent 52%),
    color-mix(in oklch, var(--ui-bg) 80%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklch, white 15%, transparent);
}

.hero-glow {
  position: absolute;
  width: 96px;
  height: 96px;
  border-radius: 999px;
  opacity: .45;
  filter: blur(26px);
  pointer-events: none;
}
.hero-glow--gold { left: -34px; top: -40px; background: #f6c25a; }
.hero-glow--violet { right: -40px; bottom: -46px; background: #a855f7; }

.balance-chip {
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
  color: #f6c25a;
  background: color-mix(in oklch, #f6c25a 16%, var(--ui-bg));
  border: 1px solid color-mix(in oklch, #f6c25a 34%, transparent);
  box-shadow: 0 4px 14px -8px color-mix(in oklch, #f6c25a 70%, black);
}

.packs-heading {
  font-size: 1.375rem;
  line-height: 1.2;
  background: linear-gradient(
    90deg,
    #f6c25a 0%,
    #a78bfa 25%,
    #38bdf8 50%,
    #f472b6 75%,
    #f6c25a 100%
  );
  background-size: 300% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  animation: packs-heading-shine 5s linear infinite;
}

/* Hero vault SVG */
.vault-stage { width: 160px; height: 96px; }
.vault-svg { width: 100%; height: 100%; color: #f6c25a; }
.orbit {
  stroke: color-mix(in oklch, #f6c25a 35%, var(--ui-border));
  stroke-width: 1;
  stroke-dasharray: 3 6;
  animation: orbit-spin 18s linear infinite;
  transform-origin: 80px 52px;
}
.orbit--slow { animation-duration: 28s; animation-direction: reverse; opacity: .7; }
.chest-body {
  fill: color-mix(in oklch, #f6c25a 28%, var(--ui-bg-elevated));
  stroke: color-mix(in oklch, #f6c25a 55%, transparent);
  stroke-width: 1.5;
}
.chest-lid {
  fill: color-mix(in oklch, #f6c25a 38%, var(--ui-bg-elevated));
  stroke: color-mix(in oklch, #f6c25a 60%, transparent);
  stroke-width: 1.5;
  transform-origin: 80px 48px;
  animation: lid-bob 3.2s ease-in-out infinite;
}
.chest-seam {
  stroke: color-mix(in oklch, #f6c25a 40%, transparent);
  stroke-width: 1.2;
}
.chest-lock {
  fill: color-mix(in oklch, #f6c25a 55%, white);
  stroke: color-mix(in oklch, #f6c25a 70%, transparent);
  stroke-width: 1;
}
.chest-keyhole { fill: var(--ui-bg); opacity: .7; }
.chest-shine {
  fill: url(#none);
  fill: color-mix(in oklch, white 18%, transparent);
  opacity: 0;
  animation: shine-sweep 3.6s ease-in-out infinite;
}
.coin-face {
  fill: color-mix(in oklch, #f6c25a 55%, white);
  stroke: color-mix(in oklch, #f6c25a 70%, transparent);
  stroke-width: 1;
}
.coin-mark {
  fill: color-mix(in oklch, #92400e 70%, black);
  font-size: 8px;
  font-weight: 800;
  font-family: ui-sans-serif, system-ui, sans-serif;
}
.coin { animation: coin-float 3s ease-in-out infinite; }
.coin--a { animation-delay: 0s; }
.coin--b { animation-delay: .7s; }
.coin--c { animation-delay: 1.3s; }
.spark {
  fill: #f6c25a;
  animation: spark-twinkle 2.2s ease-in-out infinite;
}
.spark--1 { animation-delay: 0s; }
.spark--2 { animation-delay: .5s; }
.spark--3 { animation-delay: 1.1s; }

/* Pack cards */
.pack-card {
  border-color: color-mix(in oklch, var(--a) 18%, var(--ui-border));
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--a) 8%, transparent), transparent 60%),
    color-mix(in oklch, var(--ui-bg) 74%, transparent);
  box-shadow: 0 1px 0 color-mix(in oklch, white 10%, transparent) inset;
  transition: border-color .25s, box-shadow .25s, transform .25s;
  animation: card-in .45s ease both;
  cursor: pointer;
}
.pack-card:hover:not(:disabled) {
  border-color: color-mix(in oklch, var(--a) 48%, transparent);
  box-shadow: 0 16px 34px -20px color-mix(in oklch, var(--a) 75%, transparent);
  transform: translateY(-2px);
}
.pack-card:disabled { opacity: .65; cursor: default; }
.pack-card--featured {
  border-color: color-mix(in oklch, var(--a) 52%, transparent);
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--a) 14%, transparent), transparent 55%),
    color-mix(in oklch, var(--ui-bg-elevated) 82%, transparent);
  box-shadow:
    0 20px 44px -26px color-mix(in oklch, var(--a) 85%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 14%, transparent);
}

.best-ribbon {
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
.bonus-chip {
  position: absolute;
  top: 10px;
  right: 10px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: .03em;
  text-transform: uppercase;
  color: #059669;
  background: color-mix(in oklch, #16c79a 14%, transparent);
  border: 1px solid color-mix(in oklch, #16c79a 26%, transparent);
}

.pack-art {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  border-radius: 1rem;
  color: var(--a);
  background:
    linear-gradient(135deg, color-mix(in oklch, var(--a) 22%, transparent), color-mix(in oklch, var(--a) 6%, transparent));
  border: 1px solid color-mix(in oklch, var(--a) 36%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklch, white 16%, transparent);
}
.art-svg { width: 44px; height: 44px; }
.art-halo {
  fill: color-mix(in oklch, var(--a) 10%, transparent);
  stroke: color-mix(in oklch, var(--a) 22%, transparent);
  stroke-width: 1;
}
.art-halo--pulse { animation: halo-pulse 2.4s ease-in-out infinite; }
.art-fill {
  fill: color-mix(in oklch, var(--a) 32%, var(--ui-bg-elevated));
  stroke: color-mix(in oklch, var(--a) 55%, transparent);
  stroke-width: 1.4;
}
.art-lid {
  fill: color-mix(in oklch, var(--a) 42%, var(--ui-bg-elevated));
  stroke: color-mix(in oklch, var(--a) 60%, transparent);
  stroke-width: 1.3;
  transform-origin: 28px 24px;
  animation: lid-bob 2.8s ease-in-out infinite;
}
.art-stroke {
  stroke: color-mix(in oklch, var(--a) 70%, transparent);
  stroke-width: 1.5;
  fill: none;
}
.art-gem {
  fill: color-mix(in oklch, var(--a) 70%, white);
  stroke: color-mix(in oklch, var(--a) 80%, transparent);
  stroke-width: 1;
  animation: gem-pulse 2s ease-in-out infinite;
}
.art-crystal {
  fill: color-mix(in oklch, var(--a) 75%, white);
  animation: spark-twinkle 2s ease-in-out infinite;
}
.art-spark {
  fill: var(--a);
  animation: spark-twinkle 2.2s ease-in-out infinite;
}
.art-spark--a { animation-delay: .3s; }
.art-spark--b { animation-delay: .9s; }
.art-shine {
  fill: color-mix(in oklch, white 16%, transparent);
  opacity: 0;
  animation: shine-sweep 3.2s ease-in-out infinite;
}
.art-orbit-dots circle {
  fill: var(--a);
  animation: spark-twinkle 2.4s ease-in-out infinite;
}
.art-orbit-dots circle:nth-child(2) { animation-delay: .4s; }
.art-orbit-dots circle:nth-child(3) { animation-delay: .8s; }
.art-svg--power .art-halo { animation: halo-pulse 2.8s ease-in-out infinite; }
.art-svg--legend .art-fill { animation: legend-glow 3s ease-in-out infinite; }

.credits-big {
  font-size: 1.45rem;
  font-weight: 800;
  line-height: 1;
  letter-spacing: -.02em;
}
.price-tag {
  font-size: .95rem;
  font-weight: 800;
  color: var(--a);
  letter-spacing: -.01em;
}
.cta-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: .03em;
  color: white;
  background: linear-gradient(135deg, color-mix(in oklch, var(--a) 85%, white), var(--a));
  box-shadow: 0 8px 18px -12px color-mix(in oklch, var(--a) 80%, black);
}

@keyframes card-in {
  from { opacity: 0; transform: translateY(12px); }
  to { opacity: 1; transform: none; }
}
@keyframes packs-heading-shine {
  0% { background-position: 0% 50%; }
  100% { background-position: 100% 50%; }
}
@keyframes orbit-spin {
  to { transform: rotate(360deg); }
}
@keyframes lid-bob {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-2px); }
}
@keyframes coin-float {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-4px); }
}
@keyframes spark-twinkle {
  0%, 100% { opacity: .35; transform: scale(.85); }
  50% { opacity: 1; transform: scale(1.1); }
}
@keyframes shine-sweep {
  0%, 70%, 100% { opacity: 0; }
  40% { opacity: .35; }
}
@keyframes gem-pulse {
  0%, 100% { opacity: .85; }
  50% { opacity: 1; filter: drop-shadow(0 0 3px color-mix(in oklch, var(--a) 60%, transparent)); }
}
@keyframes halo-pulse {
  0%, 100% { opacity: .7; }
  50% { opacity: 1; }
}
@keyframes legend-glow {
  0%, 100% { filter: drop-shadow(0 0 0 transparent); }
  50% { filter: drop-shadow(0 0 6px color-mix(in oklch, var(--a) 55%, transparent)); }
}

@media (prefers-reduced-motion: reduce) {
  .pack-card,
  .packs-heading,
  .orbit,
  .chest-lid,
  .coin,
  .spark,
  .art-lid,
  .art-spark,
  .art-shine,
  .art-gem,
  .art-crystal,
  .art-halo--pulse,
  .art-svg--power .art-halo,
  .art-svg--legend .art-fill,
  .art-orbit-dots circle,
  .chest-shine {
    animation: none !important;
  }
  .pack-card:hover:not(:disabled) { transform: none; }
}
</style>
