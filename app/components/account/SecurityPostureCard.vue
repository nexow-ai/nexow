<script setup lang="ts">
// The Security tab's summary: one ring, one sentence, and a row of marks.
//
// The ring only counts controls EVERY account has (see securityPosture.ts) — a
// meter that reads 55% because you don't subscribe is a sales pitch wearing a
// security badge, and it teaches people to ignore the number. The paid guards
// appear to its right as "extra hardening" marks that can only add.
//
// Clicking a mark scrolls to the control it stands for, so the summary is a map of
// the page rather than a decoration on top of it.
import { computed } from 'vue'
import { POSTURE_COLORS, type PostureCheck } from '~/utils/security/securityPosture'

const { t } = useI18n({ useScope: 'global' })
const security = useSecurityCenter()

const emit = defineEmits<{ focus: [id: PostureCheck['id']] }>()

const posture = computed(() => security.posture.value)
const accent = computed(() => POSTURE_COLORS[posture.value.level])

const core = computed(() => posture.value.checks.filter((c) => !c.premium))
const extras = computed(() => posture.value.checks.filter((c) => c.premium))

/** Circumference of the r=26 ring, so the dash offset can be a plain percentage. */
const RING = 2 * Math.PI * 26
const dash = computed(() => `${(posture.value.score / 100) * RING} ${RING}`)

/** The single most useful next step — the highest-weight unmet core check. */
const nextUp = computed(() => {
  const missing = core.value
    .filter((c) => c.applicable && !c.passed)
    .sort((a, b) => b.weight - a.weight)
  return missing[0] ?? null
})
</script>

<template>
  <section
    class="posture flex items-center gap-3 rounded-xl border border-default p-3"
    :style="{ '--a': accent }"
  >
    <!-- Ring -->
    <div class="relative shrink-0">
      <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r="26" fill="none" stroke="var(--ui-border)" stroke-width="5" />
        <circle
          class="ring"
          cx="32"
          cy="32"
          r="26"
          fill="none"
          stroke="var(--a)"
          stroke-width="5"
          stroke-linecap="round"
          :stroke-dasharray="dash"
          transform="rotate(-90 32 32)"
        />
      </svg>
      <span class="absolute inset-0 grid place-items-center text-sm font-semibold text-highlighted">
        {{ posture.score }}
      </span>
    </div>

    <div class="min-w-0 flex-1">
      <p class="text-xs font-semibold" :style="{ color: 'var(--a)' }">
        {{ t(`account.security.posture.level.${posture.level}`) }}
      </p>
      <p class="mt-0.5 text-[11px] leading-relaxed text-dimmed">
        {{ nextUp
          ? t('account.security.posture.next', { control: t(`account.security.posture.check.${nextUp.id}`) })
          : t('account.security.posture.allSet') }}
      </p>

      <!-- Marks. Core first, then the paid extras behind a divider. -->
      <div class="mt-1.5 flex flex-wrap items-center gap-1">
        <UTooltip
          v-for="check in core"
          :key="check.id"
          :text="t(`account.security.posture.check.${check.id}`)"
        >
          <button
            type="button"
            class="mark"
            :class="{ 'mark--on': check.passed, 'mark--na': !check.applicable }"
            :aria-label="t(`account.security.posture.check.${check.id}`)"
            @click="emit('focus', check.id)"
          >
            <UIcon :name="check.icon" class="size-3" />
          </button>
        </UTooltip>

        <span v-if="extras.length" class="mx-0.5 h-3.5 w-px bg-default" aria-hidden="true" />

        <UTooltip
          v-for="check in extras"
          :key="check.id"
          :text="t(`account.security.posture.check.${check.id}`)"
        >
          <button
            type="button"
            class="mark mark--premium"
            :class="{ 'mark--on': check.passed }"
            :aria-label="t(`account.security.posture.check.${check.id}`)"
            @click="emit('focus', check.id)"
          >
            <UIcon :name="check.icon" class="size-3" />
          </button>
        </UTooltip>
      </div>
    </div>
  </section>
</template>

<style scoped>
.posture {
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--a) 8%, transparent), transparent 70%),
    color-mix(in oklch, var(--ui-bg-elevated) 30%, transparent);
  border-color: color-mix(in oklch, var(--a) 26%, var(--ui-border));
}

.ring {
  transition: stroke-dasharray 0.5s cubic-bezier(0.2, 0.7, 0.2, 1);
}

.mark {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  color: var(--ui-text-dimmed);
  background: color-mix(in oklch, var(--ui-bg-elevated) 45%, transparent);
  border: 1px solid var(--ui-border);
  transition: color 0.2s, background-color 0.2s, border-color 0.2s;
}
.mark:hover {
  border-color: color-mix(in oklch, var(--a) 50%, var(--ui-border));
}
.mark--on {
  color: var(--a);
  background: color-mix(in oklch, var(--a) 14%, transparent);
  border-color: color-mix(in oklch, var(--a) 42%, transparent);
}
/* Not applicable yet (recovery codes with no factor) — present but not judged. */
.mark--na {
  opacity: 0.45;
}
.mark--premium {
  border-style: dashed;
}

@media (prefers-reduced-motion: reduce) {
  .ring { transition: none; }
}
</style>
