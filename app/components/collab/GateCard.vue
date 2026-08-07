<script setup lang="ts">
// What a free-tier owner sees where the collaborator picker would be.
//
// The tab menu's "Collaborate live…" is deliberately NOT disabled, so this is
// where that click lands. A disabled menu item teaches nothing and answers
// nothing; this shows the feature working, names its price, and — via
// TierGate's shield — is one big click target onto the plans.
//
// The preview is a real (tiny) canvas with two cursors drifting over it rather
// than a screenshot, for the reason TierGate itself argues: the point of showing
// a paid feature to someone who hasn't bought it is that they can see what it
// does.
//
// The most important line on this card is the last one. "You never need a plan
// to join — only to host" is what turns a wall into a gate: a free user reading
// this still gets everything when a friend invites them, and knowing that is the
// difference between "this app is trying to charge me" and "this is what hosting
// costs".

import { COLLAB_SEATS } from '~/billing/collabTiers'
import { CURSOR_COLORS } from '~/utils/liveCursor'

const { t } = useI18n({ useScope: 'global' })

const bullets = [
  { icon: 'i-lucide-mouse-pointer-2', key: 'collab.gate.bulletCursors' },
  { icon: 'i-lucide-shield-check', key: 'collab.gate.bulletRoles' },
  { icon: 'i-lucide-sparkles', key: 'collab.gate.bulletPrompt' }
] as const

// Two of the seven live-room hues, so the preview's cursors look like cursors
// people have actually seen rather than like decoration.
const ghostA = CURSOR_COLORS[0]
const ghostB = CURSOR_COLORS[2]
</script>

<template>
  <ThemesTierGate tier="supporter" :title="t('collab.gate.title')">
    <div class="flex flex-col gap-2.5">
      <p class="text-xs leading-relaxed text-muted">{{ t('collab.gate.body') }}</p>

      <!-- A mock screen: three boxes, two cursors. aria-hidden because it says
           nothing the copy beneath doesn't. -->
      <div class="collab-preview" aria-hidden="true">
        <span class="collab-preview__box" style="left: 6%; top: 12%; width: 40%; height: 44%" />
        <span class="collab-preview__box" style="left: 52%; top: 12%; width: 42%; height: 22%" />
        <span class="collab-preview__box" style="left: 52%; top: 40%; width: 42%; height: 46%" />
        <span class="collab-preview__box" style="left: 6%; top: 62%; width: 40%; height: 24%" />
        <span class="collab-preview__cursor collab-preview__cursor--a" :style="{ '--c': ghostA }" />
        <span class="collab-preview__cursor collab-preview__cursor--b" :style="{ '--c': ghostB }" />
      </div>

      <ul class="flex flex-col gap-1 text-[11px] text-dimmed">
        <li v-for="b in bullets" :key="b.key" class="flex items-center gap-1.5">
          <UIcon :name="b.icon" class="size-3 shrink-0" />
          <span>{{ t(b.key) }}</span>
        </li>
      </ul>

      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
        <span class="inline-flex items-center gap-1">
          <ThemesTierMark tier="supporter" :size="12" />
          {{ t('collab.gate.seatsSupporter', { count: COLLAB_SEATS.supporter }) }}
        </span>
        <span class="inline-flex items-center gap-1">
          <ThemesTierMark tier="sponsor" :size="12" />
          {{ t('collab.gate.seatsSponsor', { count: COLLAB_SEATS.sponsor }) }}
        </span>
      </div>

      <p class="text-[10px] leading-snug text-dimmed">{{ t('collab.gate.guestFree') }}</p>
    </div>
  </ThemesTierGate>
</template>

<style scoped>
.collab-preview {
  position: relative;
  height: 7rem;
  overflow: hidden;
  border-radius: 0.5rem;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg-elevated);
}

.collab-preview__box {
  position: absolute;
  border-radius: 0.25rem;
  border: 1px solid var(--ui-border-accented);
  background: var(--ui-bg);
}

.collab-preview__cursor {
  position: absolute;
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 9999px;
  background: var(--c);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 25%, transparent);
}

.collab-preview__cursor--a {
  animation: collab-drift-a 7s ease-in-out infinite;
}

.collab-preview__cursor--b {
  animation: collab-drift-b 9s ease-in-out infinite;
}

@keyframes collab-drift-a {
  0%, 100% { left: 18%; top: 28%; }
  35%      { left: 38%; top: 46%; }
  70%      { left: 24%; top: 70%; }
}

@keyframes collab-drift-b {
  0%, 100% { left: 72%; top: 62%; }
  40%      { left: 62%; top: 24%; }
  75%      { left: 84%; top: 48%; }
}

/* Two dots circling forever is exactly the motion this setting is about. Park
   them apart so the picture still reads as "two people on one screen". */
@media (prefers-reduced-motion: reduce) {
  .collab-preview__cursor {
    animation: none;
  }
  .collab-preview__cursor--a { left: 24%; top: 40%; }
  .collab-preview__cursor--b { left: 72%; top: 58%; }
}
</style>
