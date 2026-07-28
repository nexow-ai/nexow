<script setup lang="ts">
// The post-signup tour: three quick cards (workspace & widgets → bots &
// connections → community & marketplace) so a brand-new account isn't dropped
// into an empty canvas with no map. Opens once per new account when the
// workspace first mounts — the signup flows mark the account as new via
// useOnboarding().markNewAccount(); existing accounts never see it.
const { t } = useI18n()
const { seen, open, pendingNewAccount, dismiss } = useOnboarding()
const { bootState } = useAppBoot()

const stepIndex = ref(0)

interface TourStep { key: string, icon: string, accent: string }
const STEPS: TourStep[] = [
  { key: 'workspace', icon: 'i-lucide-layout-dashboard', accent: '#5b8cff' },
  { key: 'bots', icon: 'i-lucide-bot', accent: '#b072ff' },
  { key: 'community', icon: 'i-lucide-users', accent: '#2dd4bf' }
]
const current = computed(() => STEPS[stepIndex.value] ?? STEPS[0]!)
const isLast = computed(() => stepIndex.value === STEPS.length - 1)

// Open once the fresh account's workspace has painted (a beat after 'ready' so
// the tour greets a visible canvas, not the splash).
watch(
  () => [bootState.value, pendingNewAccount.value] as const,
  ([state, pending]) => {
    if (state !== 'ready' || !pending || seen.value || open.value) return
    stepIndex.value = 0
    setTimeout(() => {
      if (pendingNewAccount.value && !seen.value) open.value = true
    }, 800)
  },
  { immediate: true }
)

// Any close (overlay click, Esc, Skip) counts as "seen" — never nag twice.
watch(open, (isOpen, wasOpen) => {
  if (wasOpen && !isOpen && !seen.value) dismiss()
})

function onNext() {
  if (isLast.value) dismiss()
  else stepIndex.value += 1
}
function onBack() {
  if (stepIndex.value > 0) stepIndex.value -= 1
}
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="t(`account.onboarding.steps.${current.key}.title`)"
    :description="t(`account.onboarding.steps.${current.key}.description`)"
    :ui="{
      content: 'ring-0 shadow-none bg-transparent divide-y-0 overflow-visible w-[calc(100vw-2rem)] max-w-md'
    }"
  >
    <template #content>
      <section class="tour-panel modal-glass" :style="{ '--a': current.accent }">
        <span class="glow" aria-hidden="true" />

        <button type="button" class="skip" @click="dismiss">
          {{ t('account.onboarding.skip') }}
        </button>

        <Transition name="card" mode="out-in">
          <div :key="current.key" class="card">
            <span class="tile" aria-hidden="true">
              <UIcon :name="current.icon" class="size-7" />
            </span>
            <h3 class="card-title">{{ t(`account.onboarding.steps.${current.key}.title`) }}</h3>
            <p class="card-desc">{{ t(`account.onboarding.steps.${current.key}.description`) }}</p>
          </div>
        </Transition>

        <!-- Progress dots -->
        <div class="dots" role="tablist" :aria-label="t('account.onboarding.stepLabel', { n: stepIndex + 1, total: STEPS.length })">
          <button
            v-for="(s, i) in STEPS"
            :key="s.key"
            type="button"
            class="dot"
            :class="{ 'dot--active': i === stepIndex }"
            :aria-label="t(`account.onboarding.steps.${s.key}.title`)"
            @click="stepIndex = i"
          />
        </div>

        <div class="mt-4 flex items-center gap-2">
          <UButton
            v-if="stepIndex > 0"
            type="button"
            color="neutral"
            variant="soft"
            icon="i-lucide-arrow-left"
            class="rounded-xl"
            :aria-label="t('account.onboarding.back')"
            @click="onBack"
          />
          <UButton
            type="button"
            color="primary"
            size="lg"
            block
            class="justify-center rounded-xl font-medium"
            :trailing-icon="isLast ? 'i-lucide-sparkles' : 'i-lucide-arrow-right'"
            @click="onNext"
          >
            {{ isLast ? t('account.onboarding.start') : t('account.onboarding.next') }}
          </UButton>
        </div>
      </section>
    </template>
  </UiModal>
</template>

<style scoped>
/* Same glass card language as the auth panel (AuthModal.vue). */
.tour-panel {
  position: relative;
  overflow: hidden;
  padding: clamp(20px, 4vw, 30px);
  animation: panel-in 0.4s cubic-bezier(0.2, 0.7, 0.2, 1) both;
}

.glow {
  position: absolute;
  top: -70px;
  left: 50%;
  width: 220px;
  height: 220px;
  transform: translateX(-50%);
  border-radius: 50%;
  background: radial-gradient(circle, color-mix(in oklch, var(--a) 40%, transparent), transparent 68%);
  filter: blur(18px);
  opacity: 0.7;
  pointer-events: none;
  transition: background 0.4s ease;
}

.skip {
  position: absolute;
  z-index: 2;
  top: 14px;
  right: 14px;
  font-size: 0.72rem;
  color: var(--ui-text-dimmed);
  background: transparent;
  border: none;
  cursor: pointer;
  transition: color 0.2s;
}
.skip:hover {
  color: var(--ui-text-highlighted);
}
.skip:focus-visible {
  outline: 2px solid var(--a);
  outline-offset: 2px;
}

.card {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 6px;
  margin-bottom: 16px;
  min-height: 10.5rem;
}

.tile {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  margin-bottom: 6px;
  border-radius: 17px;
  color: var(--a);
  background: radial-gradient(120% 120% at 30% 20%, color-mix(in oklch, var(--a) 22%, transparent), color-mix(in oklch, var(--a) 6%, transparent));
  border: 1px solid color-mix(in oklch, var(--a) 34%, transparent);
  box-shadow:
    inset 0 1px 0 color-mix(in oklch, white 22%, transparent),
    0 12px 30px -12px color-mix(in oklch, var(--a) 70%, transparent);
}
.tile :deep(svg) {
  filter: drop-shadow(0 0 8px color-mix(in oklch, var(--a) 55%, transparent));
}

.card-title {
  font-size: 1.05rem;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--ui-text-highlighted);
}
.card-desc {
  max-width: 24rem;
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--ui-text-muted);
}

.dots {
  display: flex;
  justify-content: center;
  gap: 8px;
}
.dot {
  width: 8px;
  height: 8px;
  padding: 0;
  border: none;
  border-radius: 9999px;
  cursor: pointer;
  background: color-mix(in oklch, var(--ui-text-dimmed) 40%, transparent);
  transition: background 0.2s, transform 0.2s;
}
.dot--active {
  background: var(--a);
  transform: scale(1.25);
}
.dot:focus-visible {
  outline: 2px solid var(--a);
  outline-offset: 2px;
}

@keyframes panel-in {
  from { opacity: 0; transform: translateY(12px) scale(0.985); }
  to { opacity: 1; transform: none; }
}

.card-enter-active, .card-leave-active {
  transition: opacity 0.26s ease, transform 0.26s cubic-bezier(0.2, 0.7, 0.2, 1);
}
.card-enter-from { opacity: 0; transform: translateY(8px); }
.card-leave-to { opacity: 0; transform: translateY(-8px); }

@media (prefers-reduced-motion: reduce) {
  .tour-panel { animation: none !important; }
  .card-enter-active, .card-leave-active { transition: opacity 0.2s ease; }
  .card-enter-from, .card-leave-to { transform: none; }
}
</style>
