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
  <div class="sign-in-benefits flex flex-col" :class="[compact ? 'gap-3 p-2.5' : 'gap-4 p-3.5']">
    <!-- Hero -->
    <div class="hero-card relative overflow-hidden rounded-2xl border px-3 py-4 text-center">
      <span class="hero-glow hero-glow--cyan" />
      <span class="hero-glow hero-glow--violet" />
      <div class="relative flex flex-col items-center gap-2">
        <span class="hero-chip flex size-12 items-center justify-center rounded-2xl">
          <UiNexowMarkIcon size="lg" />
        </span>
        <div class="space-y-1">
          <h3 class="text-base font-semibold tracking-tight text-highlighted">{{ $t('account.benefits.title') }}</h3>
          <p class="mx-auto max-w-[15rem] text-xs leading-relaxed text-muted">{{ $t('account.benefits.subtitle') }}</p>
        </div>
      </div>
    </div>

    <!-- Benefits -->
    <ul class="flex flex-col gap-2">
      <li
        v-for="(b, i) in BENEFITS"
        :key="b.key"
        class="b-tile flex items-center gap-3 rounded-2xl border p-2.5"
        :style="{ '--a': b.accent, animationDelay: `${i * 50}ms` }"
      >
        <span class="tile-ico flex size-9 shrink-0 items-center justify-center rounded-xl">
          <UIcon :name="b.icon" class="size-4" />
        </span>
        <div class="min-w-0 flex-1">
          <span class="text-[13px] font-semibold text-highlighted">{{ $t(`account.benefits.items.${b.key}.title`) }}</span>
          <p class="text-[11px] leading-snug text-dimmed">{{ $t(`account.benefits.items.${b.key}.desc`) }}</p>
        </div>
        <span
          v-if="b.status === 'live'"
          class="status-badge status-badge--live"
          :aria-label="$t('account.benefits.live')"
          :title="$t('account.benefits.live')"
        >
          <span class="live-dot" />
          {{ $t('account.benefits.live') }}
        </span>
        <span v-else class="status-badge status-badge--soon">
          {{ $t('account.benefits.soon') }}
        </span>
      </li>
    </ul>

    <!-- CTA -->
    <div v-if="showCta" class="cta-card flex flex-col items-center gap-2 rounded-2xl border p-2.5">
      <UButton
        :label="$t('account.benefits.cta')"
        icon="i-lucide-sparkles"
        color="primary"
        size="sm"
        block
        class="create-account-button"
        @click="openAuth('email')"
      />
      <p class="text-center text-[11px] leading-snug text-dimmed">{{ $t('account.benefits.ctaHint') }}</p>
    </div>
  </div>
</template>

<style scoped>
.sign-in-benefits {
  position: relative;
  overflow: hidden;
  border: 1px solid color-mix(in oklch, var(--ui-border) 86%, transparent);
  border-radius: 1.35rem;
  background:
    radial-gradient(circle at 20% 0%, color-mix(in oklch, var(--ui-primary) 16%, transparent), transparent 34%),
    radial-gradient(circle at 90% 10%, color-mix(in oklch, #a855f7 13%, transparent), transparent 30%),
    color-mix(in oklch, var(--ui-bg-elevated) 72%, transparent);
  box-shadow:
    0 18px 48px -34px color-mix(in oklch, var(--ui-primary) 60%, black),
    inset 0 1px 0 color-mix(in oklch, white 13%, transparent);
}
.hero-card {
  border-color: color-mix(in oklch, var(--ui-primary) 26%, var(--ui-border));
  background:
    linear-gradient(135deg, color-mix(in oklch, var(--ui-primary) 13%, transparent), transparent 48%),
    color-mix(in oklch, var(--ui-bg) 82%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklch, white 16%, transparent);
}
.hero-glow {
  position: absolute;
  width: 96px;
  height: 96px;
  border-radius: 999px;
  opacity: .52;
  filter: blur(26px);
  pointer-events: none;
}
.hero-glow--cyan {
  left: -34px;
  top: -42px;
  background: #22d3ee;
}
.hero-glow--violet {
  right: -42px;
  bottom: -48px;
  background: #a855f7;
}
.hero-chip {
  background: color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent);
  border: 1px solid color-mix(in oklch, var(--ui-border) 82%, transparent);
  box-shadow:
    0 10px 24px -16px color-mix(in oklch, var(--ui-primary) 45%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 18%, transparent);
}
/* Accent tile — translucent tint over the card so it reads on light and dark. */
.tile-ico {
  color: var(--a);
  background:
    linear-gradient(135deg, color-mix(in oklch, var(--a) 22%, transparent), color-mix(in oklch, var(--a) 8%, transparent));
  border: 1px solid color-mix(in oklch, var(--a) 34%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklch, white 14%, transparent);
}
.b-tile {
  border-color: color-mix(in oklch, var(--a) 16%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-bg) 72%, transparent);
  box-shadow: 0 1px 0 color-mix(in oklch, white 12%, transparent) inset;
  transition: border-color .25s, box-shadow .25s, background-color .25s, transform .25s;
  animation: tile-in .4s ease both;
}
.b-tile:hover {
  border-color: color-mix(in oklch, var(--a) 55%, transparent);
  box-shadow: 0 10px 24px -14px color-mix(in oklch, var(--a) 80%, transparent);
  transform: translateY(-1px);
}
.status-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  border-radius: 999px;
  padding: 3px 6px;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: .04em;
  line-height: 1;
  text-transform: uppercase;
}
.status-badge--live {
  color: #059669;
  background: color-mix(in oklch, #16c79a 13%, transparent);
  border: 1px solid color-mix(in oklch, #16c79a 28%, transparent);
}
.status-badge--soon {
  color: var(--ui-text-dimmed);
  background: color-mix(in oklch, var(--ui-bg-elevated) 80%, transparent);
  border: 1px solid var(--ui-border);
}
.live-dot {
  flex: none; width: 6px; height: 6px; border-radius: 50%;
  background: #16c79a;
  animation: live-pulse 2.4s ease-out infinite;
}
.cta-card {
  border-color: color-mix(in oklch, var(--ui-primary) 24%, var(--ui-border));
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--ui-primary) 9%, transparent), transparent),
    color-mix(in oklch, var(--ui-bg-elevated) 86%, transparent);
}
.create-account-button {
  box-shadow: 0 10px 22px -14px color-mix(in oklch, var(--ui-primary) 90%, black);
}
@keyframes tile-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes live-pulse {
  0% { box-shadow: 0 0 0 0 color-mix(in oklch, #16c79a 55%, transparent); }
  70%, 100% { box-shadow: 0 0 0 6px transparent; }
}
@media (prefers-reduced-motion: reduce) {
  .b-tile, .live-dot { animation: none !important; }
  .b-tile:hover { transform: none; }
}
</style>
