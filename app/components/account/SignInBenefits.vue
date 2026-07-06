<script setup lang="ts">
// The quiet, theme-aware take on the sign-in pitch — used in signed-out Account
// tabs (narrow 320px panel). The loud, immersive version lives in
// WelcomeExperience. Accent-tinted icon tiles (one hue each, not gradient candy),
// a live dot on the one shipped feature, muted "Soon" on the roadmap. Motion is
// restrained: a single staggered entrance + hover, nothing perpetually moving.
import { BENEFITS } from './benefits'

withDefaults(defineProps<{ compact?: boolean, showCta?: boolean }>(), {
  compact: false,
  showCta: true
})

const { openAuth } = useAuthModal()
</script>

<template>
  <div class="flex flex-col" :class="compact ? 'gap-3.5' : 'gap-4'">
    <!-- Hero -->
    <div class="flex flex-col items-center gap-1.5 text-center">
      <span class="hero-chip flex size-11 items-center justify-center rounded-2xl text-white">
        <UIcon name="i-lucide-sparkles" class="size-6" />
      </span>
      <h3 class="text-sm font-semibold text-highlighted">{{ $t('account.benefits.title') }}</h3>
      <p class="max-w-[15rem] text-xs text-muted">{{ $t('account.benefits.subtitle') }}</p>
    </div>

    <!-- Benefits -->
    <ul class="flex flex-col gap-1.5">
      <li
        v-for="(b, i) in BENEFITS"
        :key="b.key"
        class="b-tile flex items-center gap-3 rounded-xl border border-default bg-elevated p-2"
        :style="{ '--a': b.accent, animationDelay: `${i * 50}ms` }"
      >
        <span class="tile-ico flex size-8 shrink-0 items-center justify-center rounded-lg">
          <UIcon :name="b.icon" class="size-4" />
        </span>
        <div class="min-w-0 flex-1">
          <span class="text-[13px] font-medium text-highlighted">{{ $t(`account.benefits.items.${b.key}.title`) }}</span>
          <p class="text-[11px] leading-snug text-dimmed">{{ $t(`account.benefits.items.${b.key}.desc`) }}</p>
        </div>
        <span
          v-if="b.status === 'live'"
          class="live-dot"
          :aria-label="$t('account.benefits.live')"
          :title="$t('account.benefits.live')"
        />
        <span v-else class="shrink-0 text-[9px] font-semibold uppercase tracking-wide text-dimmed">
          {{ $t('account.benefits.soon') }}
        </span>
      </li>
    </ul>

    <!-- CTA -->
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
.hero-chip {
  background: linear-gradient(135deg, #22d3ee, #3b82f6 55%, #a855f7);
  box-shadow: 0 8px 22px -8px color-mix(in oklch, var(--ui-primary) 70%, transparent);
}
/* Accent tile — translucent tint over the card so it reads on light and dark. */
.tile-ico {
  color: var(--a);
  background: color-mix(in oklch, var(--a) 16%, transparent);
  border: 1px solid color-mix(in oklch, var(--a) 32%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklch, white 14%, transparent);
}
.b-tile {
  transition: border-color .25s, box-shadow .25s, background-color .25s;
  animation: tile-in .4s ease both;
}
.b-tile:hover {
  border-color: color-mix(in oklch, var(--a) 55%, transparent);
  box-shadow: 0 10px 24px -14px color-mix(in oklch, var(--a) 80%, transparent);
}
.live-dot {
  flex: none; width: 7px; height: 7px; border-radius: 50%;
  background: #16c79a;
  animation: live-pulse 2.4s ease-out infinite;
}
@keyframes tile-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes live-pulse {
  0% { box-shadow: 0 0 0 0 color-mix(in oklch, #16c79a 55%, transparent); }
  70%, 100% { box-shadow: 0 0 0 6px transparent; }
}
@media (prefers-reduced-motion: reduce) {
  .b-tile, .live-dot { animation: none !important; }
}
</style>
