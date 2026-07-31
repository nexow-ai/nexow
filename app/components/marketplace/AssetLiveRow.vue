<script setup lang="ts">
// The live row under a listing: how many have looked, how many have installed, and
// who is here right now.
//
// The first two are persisted history and the third is presence, which is why they
// are drawn differently — a total that has accumulated over weeks and a green dot
// meaning "someone is reading this with you" are not the same kind of fact, and
// showing them identically would flatten one into the other.
//
// Faces, not a number, for presence: "3 viewing now" is a statistic, whereas three
// avatars are three people you can click through to.
import { useAssetSocial } from '~/composables/marketplace/useAssetSocial'

const props = defineProps<{ assetId: string | null }>()

const { t } = useI18n({ useScope: 'global' })
const { viewCount, installCount, otherViewers } = useAssetSocial(() => props.assetId)

/** Presence is capped in the row; the rest become "+N". */
const SHOWN = 4
const shown = computed(() => otherViewers.value.slice(0, SHOWN))
const overflow = computed(() => Math.max(0, otherViewers.value.length - SHOWN))

function compact(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}m`
}
</script>

<template>
  <div class="asset-live">
    <UTooltip :text="t('marketplace.social.viewsHint')">
      <span class="asset-live-stat">
        <UIcon name="i-lucide-eye" class="size-3.5" />
        <span class="tabular-nums">{{ compact(viewCount) }}</span>
      </span>
    </UTooltip>

    <UTooltip :text="t('marketplace.social.installsHint')">
      <span class="asset-live-stat">
        <UIcon name="i-lucide-download" class="size-3.5" />
        <span class="tabular-nums">{{ compact(installCount) }}</span>
      </span>
    </UTooltip>

    <!-- Presence: only ever the people who are here NOW, and never you. -->
    <UTooltip v-if="otherViewers.length" :text="t('marketplace.social.viewingNow', { count: otherViewers.length })">
      <span class="asset-live-presence">
        <span class="asset-live-dot" aria-hidden="true" />
        <span class="asset-live-faces">
          <UAvatar
            v-for="viewer in shown"
            :key="viewer.userId"
            :src="viewer.avatar ?? undefined"
            :alt="viewer.username ?? ''"
            size="3xs"
            class="asset-live-face"
          />
        </span>
        <span v-if="overflow" class="asset-live-more">+{{ overflow }}</span>
      </span>
    </UTooltip>
  </div>
</template>

<style scoped>
.asset-live {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
  font-size: 11px;
  color: var(--ui-text-dimmed);
}

.asset-live-stat {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  font-weight: 550;
}

/* Presence reads as ALIVE — accent-coloured and pulsing — against the neutral
   historical totals beside it. */
.asset-live-presence {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  border-radius: 9999px;
  border: 1px solid color-mix(in oklch, var(--ui-primary) 35%, transparent);
  background: color-mix(in oklch, var(--ui-primary) 10%, transparent);
  padding: 0.1rem 0.4rem 0.1rem 0.35rem;
  color: var(--ui-primary);
}

.asset-live-dot {
  height: 5px;
  width: 5px;
  border-radius: 9999px;
  background: var(--ui-primary);
  animation: asset-live-pulse 2s ease-in-out infinite;
}

@keyframes asset-live-pulse {
  0%, 100% { opacity: 0.45; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1); }
}

/* Overlapped faces: a crowd, not a list. */
.asset-live-faces {
  display: inline-flex;
  align-items: center;
}

.asset-live-face + .asset-live-face {
  margin-left: -0.3rem;
}

.asset-live-more {
  font-size: 9.5px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}

@media (prefers-reduced-motion: reduce) {
  .asset-live-dot {
    animation: none;
    opacity: 0.9;
  }
}
</style>
