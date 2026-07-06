<script setup lang="ts">
// A playful, vertical pitch for what a Nexow account unlocks. Reused in the
// signed-out Account tabs and the first-run welcome modal.
//   - `compact`  tightens spacing for the narrow account panel.
//   - `showCta`  renders the primary "Create free account" button (hosts that
//                own their own footer — e.g. the welcome modal — pass false).
// Each row's icon lives in a gradient chip with a gentle idle animation; the
// list staggers in. `status: 'soon'` gets a small "Soon" pill so the copy stays
// honest while a feature is still on the roadmap (flip to 'live' as they ship).
const { openAuth } = useAuthModal()

withDefaults(defineProps<{ compact?: boolean, showCta?: boolean }>(), {
  compact: false,
  showCta: true
})

type Benefit = {
  key: string
  icon: string
  grad: string
  anim: string
  status: 'live' | 'soon'
}

// Full class strings (not built by interpolation) so Tailwind detects them.
const benefits: Benefit[] = [
  { key: 'credits', icon: 'i-lucide-sparkles', grad: 'from-violet-500 to-fuchsia-500', anim: 'anim-wiggle', status: 'soon' },
  { key: 'sync', icon: 'i-lucide-refresh-cw', grad: 'from-cyan-400 to-blue-500', anim: 'anim-spin', status: 'live' },
  { key: 'community', icon: 'i-lucide-globe', grad: 'from-sky-400 to-indigo-500', anim: 'anim-float', status: 'soon' },
  { key: 'marketplace', icon: 'i-lucide-store', grad: 'from-amber-400 to-orange-500', anim: 'anim-bob', status: 'soon' },
  { key: 'server', icon: 'i-lucide-bot', grad: 'from-emerald-400 to-teal-500', anim: 'anim-wiggle', status: 'soon' },
  { key: 'strategies', icon: 'i-lucide-radio-tower', grad: 'from-rose-400 to-pink-500', anim: 'anim-float', status: 'soon' },
  { key: 'rewards', icon: 'i-lucide-trophy', grad: 'from-yellow-400 to-amber-500', anim: 'anim-bob', status: 'soon' }
]
</script>

<template>
  <div class="flex flex-col" :class="compact ? 'gap-3' : 'gap-4'">
    <!-- Header -->
    <div class="flex flex-col items-center gap-1.5 text-center">
      <span class="benefit-hero flex size-11 items-center justify-center rounded-2xl bg-linear-to-br from-cyan-400 via-sky-500 to-violet-500 text-white shadow-lg">
        <UIcon name="i-lucide-sparkles" class="anim-bob size-6" />
      </span>
      <h3 class="text-sm font-semibold text-highlighted">{{ $t('account.benefits.title') }}</h3>
      <p class="max-w-[15rem] text-xs text-muted">{{ $t('account.benefits.subtitle') }}</p>
    </div>

    <!-- Benefit rows -->
    <ul class="flex flex-col gap-1.5">
      <li
        v-for="(b, i) in benefits"
        :key="b.key"
        class="benefit-row group flex items-center gap-3 rounded-xl border border-default bg-elevated p-2 transition-[border-color,box-shadow,background-color] duration-200 hover:border-primary hover:bg-accented hover:shadow-md"
        :style="{ animationDelay: `${i * 55}ms` }"
      >
        <span
          class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-linear-to-br text-white shadow-sm transition-transform duration-200 group-hover:scale-110"
          :class="b.grad"
        >
          <UIcon :name="b.icon" class="size-4.5" :class="b.anim" />
        </span>
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5">
            <span class="text-[13px] font-medium text-highlighted">{{ $t(`account.benefits.items.${b.key}.title`) }}</span>
            <span
              v-if="b.status === 'soon'"
              class="shrink-0 rounded-full bg-amber-400/15 px-1.5 py-px text-[9px] font-semibold uppercase tracking-wide text-amber-600 dark:text-amber-400"
            >{{ $t('account.benefits.soon') }}</span>
          </div>
          <p class="text-[11px] leading-snug text-dimmed">{{ $t(`account.benefits.items.${b.key}.desc`) }}</p>
        </div>
      </li>
    </ul>

    <!-- Call to action -->
    <div v-if="showCta" class="flex flex-col items-center gap-1.5">
      <UButton
        :label="$t('account.benefits.cta')"
        icon="i-lucide-sparkles"
        color="primary"
        block
        @click="openAuth('email')"
      />
      <p class="text-[11px] text-dimmed">{{ $t('account.benefits.ctaHint') }}</p>
    </div>
  </div>
</template>

<style scoped>
/* Rows fade + rise in, staggered by inline animation-delay. `both` keeps the
   pre-start (hidden) state during the delay and the settled state after. Hover
   never animates transform (only border/shadow/bg), so it can't fight this. */
.benefit-row {
  animation: benefit-in 0.4s ease both;
}
@keyframes benefit-in {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}

/* Idle icon motion — each on its own element (the chip's inner icon), so it
   never collides with the chip's group-hover scale. */
.anim-float { animation: bf-float 3s ease-in-out infinite; }
.anim-bob { animation: bf-bob 2.4s ease-in-out infinite; }
.anim-wiggle { animation: bf-wiggle 2.6s ease-in-out infinite; transform-origin: 50% 65%; }
.anim-spin { animation: bf-spin 6s linear infinite; }

@keyframes bf-float { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-2.5px); } }
@keyframes bf-bob { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.14); } }
@keyframes bf-wiggle { 0%, 100% { transform: rotate(-8deg); } 50% { transform: rotate(8deg); } }
@keyframes bf-spin { to { transform: rotate(360deg); } }

/* Soft breathing glow on the hero chip. */
.benefit-hero { animation: bf-glow 3.5s ease-in-out infinite; }
@keyframes bf-glow {
  0%, 100% { box-shadow: 0 6px 18px -6px color-mix(in oklch, var(--ui-primary) 55%, transparent); }
  50% { box-shadow: 0 10px 26px -4px color-mix(in oklch, var(--ui-primary) 80%, transparent); }
}

@media (prefers-reduced-motion: reduce) {
  .benefit-row,
  .benefit-hero,
  .anim-float,
  .anim-bob,
  .anim-wiggle,
  .anim-spin {
    animation: none !important;
  }
}
</style>
