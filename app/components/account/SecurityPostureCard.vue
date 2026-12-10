<script setup lang="ts">
// The Security tab's summary: one ring, one sentence, one button, and a labelled
// checklist of every control with its state.
//
// The ring only counts controls EVERY account has (see securityPosture.ts) — a
// meter that reads 55% because you don't subscribe is a sales pitch wearing a
// security badge, and it teaches people to ignore the number. The paid guards
// appear to its right as "extra hardening" marks that can only add.
//
// Clicking a checklist row (or the next-step button) scrolls to the control it
// stands for, so the summary is a map of the page rather than a decoration on top
// of it. The rows used to be bare icon chips; nobody could tell what they meant.
import { computed } from 'vue'
import { POSTURE_COLORS, type PostureCheck } from '~/utils/security/securityPosture'

const { t } = useI18n({ useScope: 'global' })
const security = useSecurityCenter()

const emit = defineEmits<{ focus: [id: PostureCheck['id']] }>()

const posture = computed(() => security.posture.value)
const accent = computed(() => POSTURE_COLORS[posture.value.level])

const core = computed(() => posture.value.checks.filter((c) => !c.premium))
const extras = computed(() => posture.value.checks.filter((c) => c.premium))

/** Circumference of the r=30 ring, so the dash offset can be a plain percentage. */
const RING = 2 * Math.PI * 30
const dash = computed(() => `${(posture.value.score / 100) * RING} ${RING}`)

/** The single most useful next step — the highest-weight unmet core check. */
const nextUp = computed(() => {
  const missing = core.value
    .filter((c) => c.applicable && !c.passed)
    .sort((a, b) => b.weight - a.weight)
  return missing[0] ?? null
})

type RowState = 'on' | 'off' | 'na'
function stateOf(check: PostureCheck): RowState {
  if (!check.applicable) return 'na'
  return check.passed ? 'on' : 'off'
}
</script>

<template>
  <section
    class="posture flex flex-col gap-4 rounded-2xl border border-default p-4 sm:p-5"
    :style="{ '--a': accent }"
  >
    <!-- Score, verdict, and the one thing to do next. -->
    <div class="flex flex-wrap items-center gap-x-4 gap-y-3">
      <div class="relative shrink-0">
        <svg width="76" height="76" viewBox="0 0 76 76" aria-hidden="true">
          <circle cx="38" cy="38" r="30" fill="none" stroke="var(--ui-border)" stroke-width="6" />
          <circle
            class="ring"
            cx="38"
            cy="38"
            r="30"
            fill="none"
            stroke="var(--a)"
            stroke-width="6"
            stroke-linecap="round"
            :stroke-dasharray="dash"
            transform="rotate(-90 38 38)"
          />
        </svg>
        <span class="absolute inset-0 grid place-items-center text-xl font-semibold tabular-nums text-highlighted">
          {{ posture.score }}
        </span>
      </div>

      <div class="min-w-0 flex-1 basis-56">
        <p class="text-xs font-medium uppercase tracking-wide text-dimmed">{{ t('account.security.posture.title') }}</p>
        <p class="text-lg font-semibold leading-tight" :style="{ color: 'var(--a)' }">
          {{ t(`account.security.posture.level.${posture.level}`) }}
        </p>
        <p class="mt-0.5 text-sm text-muted">
          {{ nextUp
            ? t('account.security.posture.next', { control: t(`account.security.posture.check.${nextUp.id}`) })
            : t('account.security.posture.allSet') }}
        </p>
      </div>

      <UButton
        v-if="nextUp"
        :label="t('account.security.posture.cta')"
        trailing-icon="i-lucide-arrow-right"
        color="primary"
        size="md"
        class="next-step shrink-0"
        @click="emit('focus', nextUp.id)"
      />
    </div>

    <!-- The checklist: every control by name, with its state. Core first, then the
         paid extras under their own heading — they can only add to the score. -->
    <div class="flex flex-col gap-3">
      <ul class="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        <li v-for="check in core" :key="check.id">
          <button
            type="button"
            class="check-row"
            :class="`check-row--${stateOf(check)}`"
            @click="emit('focus', check.id)"
          >
            <UIcon :name="check.icon" class="check-row__icon size-4 shrink-0" />
            <span class="min-w-0 flex-1 truncate text-start text-sm text-highlighted">
              {{ t(`account.security.posture.check.${check.id}`) }}
            </span>
            <span class="check-row__state">
              <span class="check-row__dot" aria-hidden="true" />
              {{ t(`account.security.posture.state.${stateOf(check)}`) }}
            </span>
            <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 text-dimmed" />
          </button>
        </li>
      </ul>

      <template v-if="extras.length">
        <p class="extras-heading flex items-center gap-1.5 text-xs font-medium text-dimmed">
          <UIcon name="i-lucide-sparkles" class="size-3.5" />
          {{ t('account.security.posture.extras') }}
        </p>
        <ul class="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          <li v-for="check in extras" :key="check.id">
            <button
              type="button"
              class="check-row check-row--premium"
              :class="`check-row--${stateOf(check)}`"
              @click="emit('focus', check.id)"
            >
              <UIcon :name="check.icon" class="check-row__icon size-4 shrink-0" />
              <span class="min-w-0 flex-1 truncate text-start text-sm text-highlighted">
                {{ t(`account.security.posture.check.${check.id}`) }}
              </span>
              <span class="check-row__state">
                <span class="check-row__dot" aria-hidden="true" />
                {{ t(`account.security.posture.state.${stateOf(check)}`) }}
              </span>
              <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 text-dimmed" />
            </button>
          </li>
        </ul>
      </template>
    </div>
  </section>
</template>

<style scoped>
.posture {
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--a) 9%, transparent), transparent 75%),
    color-mix(in oklch, var(--ui-bg-elevated) 30%, transparent);
  border-color: color-mix(in oklch, var(--a) 28%, var(--ui-border));
}

.ring {
  transition: stroke-dasharray 0.5s cubic-bezier(0.2, 0.7, 0.2, 1);
}

.check-row {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 0.625rem;
  min-height: 2.5rem;
  padding: 0.5rem 0.75rem;
  border-radius: 0.625rem;
  border: 1px solid var(--ui-border);
  background: color-mix(in oklch, var(--ui-bg) 55%, transparent);
  transition: border-color 0.2s, background-color 0.2s;
}
.check-row:hover {
  border-color: color-mix(in oklch, var(--a) 45%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-bg-elevated) 60%, transparent);
}
.check-row:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--a) 70%, transparent);
  outline-offset: 2px;
}
.check-row--premium {
  border-style: dashed;
}

.check-row__icon {
  color: var(--ui-text-muted);
}
.check-row--on .check-row__icon {
  color: var(--ui-success);
}

/* The state pill: coloured dot + word, so it never relies on colour alone. */
.check-row__state {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.375rem;
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--ui-text-muted);
}
.check-row__dot {
  width: 0.4375rem;
  height: 0.4375rem;
  border-radius: 999px;
  background: var(--ui-text-dimmed);
}
.check-row--on .check-row__state { color: var(--ui-success); }
.check-row--on .check-row__dot { background: var(--ui-success); }
.check-row--off:not(.check-row--premium) .check-row__state { color: var(--ui-warning); }
.check-row--off:not(.check-row--premium) .check-row__dot { background: var(--ui-warning); }
/* Not applicable yet (recovery codes with no factor) — present but not judged. */
.check-row--na { opacity: 0.6; }

@media (prefers-reduced-motion: reduce) {
  .ring { transition: none; }
}
</style>
