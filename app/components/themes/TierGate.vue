<script setup lang="ts">
// The coloured wrapper around a block of appearance controls that belong to a
// paid tier. One component answers three questions at a glance:
//
//   what tier is this?   the hue + the animated mark (violet Supporter, green
//                        Sponsor) — the same pair used on the plans cards.
//   do I have it?        unlocked draws a live accent ring and a "yours" chip;
//                        locked dims to a resting tint and shows the padlock.
//   how do I get it?     a locked gate is one big click target onto the plans, so
//                        a lock is never a dead end.
//
// Locked controls stay fully VISIBLE and keep animating — the point of showing a
// Sponsor pattern to a free account is that they can see what it does. What the
// gate takes away is the ability to SELECT it silently: the shield intercepts the
// click and routes it to the upgrade instead of letting a pick land somewhere the
// apply layer would only refuse to render.
import { FEATURE_TIER, TIER_LOOKS, type GatedFeature } from '~/themes/tiers'
import type { AppearanceTier } from '~/billing/entitlements'

const props = defineProps<{
  /** The capability being gated — resolves its tier from the one registry. */
  feature?: GatedFeature
  /** Explicit tier, for groups that aren't a single named feature (a picker whose
   *  tiles are individually priced takes the tier of its cheapest paid tile). */
  tier?: AppearanceTier
  /** Section heading rendered inside the gate's own chrome. Omit when the gate
   *  sits inside an EditorSection that already carries the title. */
  title?: string
  /** Tighter padding, for a gate wrapping a single row. */
  dense?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
const { tier: current, has, promptUpgrade } = usePremiumUi()

const required = computed<AppearanceTier>(() => props.tier ?? (props.feature ? FEATURE_TIER[props.feature] : 'supporter'))
const locked = computed(() => !has(required.value))
const look = computed(() => TIER_LOOKS[required.value])
const tierName = computed(() => t(`themes.editor.tier.${required.value}`))
const hint = computed(() => (locked.value
  ? t('themes.editor.tier.lockedHint', { tier: tierName.value })
  : t('themes.editor.tier.unlockedHint', { tier: tierName.value })))
</script>

<template>
  <div
    class="tier-gate relative rounded-xl border transition"
    :class="[locked ? 'tier-gate--locked' : 'tier-gate--owned', dense ? 'p-2 pt-6' : 'p-2.5 pt-7']"
    :style="{ '--tier': look.accent }"
  >
    <!-- Tier chip, straddling the top border like a card ribbon. -->
    <span class="tier-chip">
      <ThemesTierMark :tier="required" :size="12" :animated="!locked" />
      <span>{{ tierName }}</span>
      <UIcon
        :name="locked ? 'i-lucide-lock' : 'i-lucide-check'"
        class="size-2.5 shrink-0"
      />
    </span>

    <p v-if="title" class="mb-1.5 px-0.5 text-xs font-medium text-highlighted">{{ title }}</p>

    <slot />

    <p class="mt-1.5 px-0.5 text-[10px] leading-snug" :class="locked ? 'tier-hint' : 'text-dimmed'">
      {{ hint }}
    </p>

    <!-- Locked: the whole block is the upgrade affordance. A real button so it's
         reachable by keyboard and announces where it goes; transparent so the
         controls underneath keep showing what they'd do. -->
    <button
      v-if="locked"
      type="button"
      class="tier-shield absolute inset-0 rounded-xl"
      :aria-label="t('themes.editor.tier.lockedHint', { tier: tierName })"
      @click.stop="promptUpgrade()"
    />
  </div>
</template>

<style scoped>
.tier-gate {
  border-color: color-mix(in oklch, var(--tier) 28%, var(--ui-border));
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--tier) 9%, transparent), transparent 62%),
    color-mix(in oklch, var(--ui-bg-elevated) 40%, transparent);
}

/* Owned — the tier's colour is live: a faint bloom, and the ring brightens on
   hover so the block reads as active rather than as a notice. */
.tier-gate--owned {
  box-shadow:
    inset 0 1px 0 color-mix(in oklch, white 12%, transparent),
    0 8px 24px -20px color-mix(in oklch, var(--tier) 80%, transparent);
}
.tier-gate--owned:hover {
  border-color: color-mix(in oklch, var(--tier) 48%, transparent);
}

/* Locked — the same hue, held back: desaturated tint, dashed edge, and a sheen
   that travels the top border so the block still feels alive (and clickable). */
.tier-gate--locked {
  border-style: dashed;
  border-color: color-mix(in oklch, var(--tier) 34%, var(--ui-border));
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--tier) 6%, transparent), transparent 70%),
    color-mix(in oklch, var(--ui-bg-elevated) 26%, transparent);
}
.tier-gate--locked::before {
  content: "";
  position: absolute;
  inset: -1px -1px auto -1px;
  height: 2px;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    transparent 0%,
    color-mix(in oklch, var(--tier) 85%, transparent) 45%,
    color-mix(in oklch, white 60%, var(--tier)) 50%,
    color-mix(in oklch, var(--tier) 85%, transparent) 55%,
    transparent 100%
  );
  background-size: 240% 100%;
  opacity: 0.75;
  animation: tier-sweep 4.5s ease-in-out infinite;
  pointer-events: none;
}
.tier-gate--locked:hover {
  border-color: color-mix(in oklch, var(--tier) 62%, transparent);
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--tier) 11%, transparent), transparent 70%),
    color-mix(in oklch, var(--ui-bg-elevated) 34%, transparent);
}

.tier-chip {
  position: absolute;
  top: -8px;
  left: 10px;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  white-space: nowrap;
  color: color-mix(in oklch, var(--tier) 72%, var(--ui-text-highlighted));
  background: color-mix(in oklch, var(--tier) 14%, var(--ui-bg));
  border: 1px solid color-mix(in oklch, var(--tier) 40%, transparent);
  box-shadow: 0 3px 12px -8px color-mix(in oklch, var(--tier) 90%, black);
  pointer-events: none;
}

.tier-hint {
  color: color-mix(in oklch, var(--tier) 62%, var(--ui-text-muted));
}

/* Above the controls it covers, but below the chip. Focus is drawn on the gate's
   edge rather than as a box inside it, so the affordance matches the click area. */
.tier-shield {
  z-index: 2;
  cursor: pointer;
  background: transparent;
}
.tier-shield:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--tier) 70%, transparent);
  outline-offset: 2px;
}

@keyframes tier-sweep {
  0%, 100% { background-position: 140% 0; }
  50% { background-position: -40% 0; }
}

@media (prefers-reduced-motion: reduce) {
  .tier-gate--locked::before { animation: none; background-position: 50% 0; }
}
</style>
