<script setup lang="ts">
// The signed-out wall's ambient pitch: the account benefits, rendered as glass
// cards drifting in the left/right margins *around* the centred auth modal (not
// behind it, where the old column sat under the overlay and read as a grey blur).
// Each card enters from its edge, then breathes on a gentle infinite drift. Copy
// lives in i18n under `account.benefits.items.<key>`; icon/accent/status come from
// the shared BENEFITS meta, layout position is the only thing added here.
//
// lg-and-up only: below that the modal fills the viewport and there is no margin
// to float into, so the layer hides rather than colliding with the form.
import { BENEFITS } from './benefits'

const { t } = useI18n({ useScope: 'global' })

interface FloatPos {
  side: 'left' | 'right'
  top: string
  dur: number
  delay: number
}

// Four cards hug each margin — spread down the height in percentages so the
// arrangement scales with the viewport. `dur`/`delay` desync the drift so
// nothing bobs in lockstep. Tops stay clear of the bottom edge so the
// infinite drift never pushes a card past the clip.
const POS: Record<string, FloatPos> = {
  sync: { side: 'left', top: '12%', dur: 7, delay: 0 },
  community: { side: 'left', top: '34%', dur: 8, delay: 0.35 },
  backends: { side: 'left', top: '56%', dur: 6.5, delay: 0.15 },
  signupCredits: { side: 'left', top: '78%', dur: 7.2, delay: 0.45 },
  credits: { side: 'right', top: '12%', dur: 7.5, delay: 0.1 },
  marketplace: { side: 'right', top: '34%', dur: 6, delay: 0.4 },
  strategies: { side: 'right', top: '56%', dur: 8.5, delay: 0.25 },
  rewards: { side: 'right', top: '78%', dur: 7, delay: 0.5 },
}

const floats = BENEFITS.flatMap((b, i) => {
  const pos = POS[b.key]
  return pos ? [{ ...b, ...pos, i }] : []
})
</script>

<template>
  <div class="benefits-float pointer-events-none fixed inset-0 hidden overflow-hidden lg:block">
    <div
      v-for="f in floats"
      :key="f.key"
      class="float-slot absolute"
      :class="`float-slot--${f.side}`"
      :style="{ top: f.top, '--from-x': f.side === 'left' ? '-22px' : '22px', animationDelay: `${f.i * 90}ms` }"
    >
      <div
        class="float-card"
        :class="{ 'float-card--featured': f.featured }"
        :style="{
          '--a': f.accent,
          '--dur': `${f.dur}s`,
          '--drift-delay': `${f.delay}s`,
          '--rot': f.side === 'left' ? '0.6deg' : '-0.6deg',
        }"
      >
        <span class="tile-ico flex size-9 shrink-0 items-center justify-center rounded-xl">
          <UIcon :name="f.icon" class="size-4" />
        </span>
        <div class="min-w-0 flex-1">
          <span class="float-title">{{ t(`account.benefits.items.${f.key}.title`) }}</span>
          <p class="float-desc">{{ t(`account.benefits.items.${f.key}.desc`) }}</p>
        </div>
        <UTooltip v-if="f.status === 'live'" :text="t('account.benefits.live')">
          <span
            class="status-badge status-badge--live"
            :aria-label="t('account.benefits.live')"
          >
            <span class="live-dot" />
            {{ t('account.benefits.live') }}
          </span>
        </UTooltip>
        <span v-else class="status-badge status-badge--soon">
          {{ t('account.benefits.soon') }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.float-slot {
  width: clamp(11rem, 15vw, 15rem);
  animation: slot-in 0.7s cubic-bezier(0.2, 0.7, 0.3, 1) both;
}
.float-slot--left {
  left: clamp(1rem, 4vw, 5rem);
}
.float-slot--right {
  right: clamp(1rem, 4vw, 5rem);
}

/* Glass chip — accent-tinted, near-opaque so the copy stays legible against the
   wall's glows. Drifts forever once it has settled in. */
.float-card {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.6rem 0.7rem;
  border-radius: 1.1rem;
  border: 1px solid color-mix(in oklch, var(--a) 22%, var(--ui-border));
  background:
    linear-gradient(135deg, color-mix(in oklch, var(--a) 11%, transparent), transparent 62%),
    color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent);
  box-shadow:
    0 22px 48px -30px color-mix(in oklch, var(--a) 70%, black),
    0 2px 10px -6px color-mix(in oklch, black 34%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 14%, transparent);
  backdrop-filter: blur(12px) saturate(160%);
  animation: card-drift var(--dur, 7s) ease-in-out var(--drift-delay, 0s) infinite;
}
.float-card--featured {
  border-color: color-mix(in oklch, var(--a) 42%, transparent);
  box-shadow:
    0 26px 58px -26px color-mix(in oklch, var(--a) 85%, black),
    0 2px 10px -6px color-mix(in oklch, black 34%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 18%, transparent);
}

/* Accent icon tile — mirrors the one in SignInBenefits. */
.tile-ico {
  color: var(--a);
  background: linear-gradient(135deg, color-mix(in oklch, var(--a) 22%, transparent), color-mix(in oklch, var(--a) 8%, transparent));
  border: 1px solid color-mix(in oklch, var(--a) 34%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklch, white 14%, transparent);
}

.float-title {
  display: block;
  font-size: 0.8rem;
  font-weight: 600;
  line-height: 1.2;
  color: var(--ui-text-highlighted);
}
.float-desc {
  margin-top: 2px;
  font-size: 0.68rem;
  line-height: 1.3;
  color: var(--ui-text-dimmed);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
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
  letter-spacing: 0.04em;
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
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #16c79a;
  animation: live-pulse 2.4s ease-out infinite;
}

@keyframes slot-in {
  from {
    opacity: 0;
    transform: translate(var(--from-x, 0), 22px) scale(0.94);
  }
  to {
    opacity: 1;
    transform: translate(0, 0) scale(1);
  }
}
/* Individual `translate`/`rotate` props so the drift never fights the slot's
   entrance `transform` (they live on different elements anyway, but this keeps
   the two concerns cleanly separated). */
@keyframes card-drift {
  0%, 100% {
    translate: 0 0;
    rotate: 0deg;
  }
  50% {
    translate: 0 -8px;
    rotate: var(--rot, 0deg);
  }
}
@keyframes live-pulse {
  0% {
    box-shadow: 0 0 0 0 color-mix(in oklch, #16c79a 55%, transparent);
  }
  70%, 100% {
    box-shadow: 0 0 0 6px transparent;
  }
}

@media (prefers-reduced-motion: reduce) {
  .float-slot {
    animation: none !important;
    opacity: 1 !important;
  }
  .float-card {
    animation: none !important;
    translate: none !important;
    rotate: none !important;
  }
  .live-dot {
    animation: none !important;
  }
}
</style>
