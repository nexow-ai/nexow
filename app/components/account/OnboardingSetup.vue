<script setup lang="ts">
// Act 1 — the setup. A few clicks, no typing required:
//
//   you        name (prefilled from the account), a colour, a language. Each tap is
//              applied to real app state immediately (useOnboardingApply), so the app
//              repaints under the dialog while the user is still choosing.
//   interests  the big category grid (TemplateCategoryPicker): what are you into?
//   building   the picks become an Examples workspace, one screen per category,
//              ticked off as each lands (useStarterPack).
//   ready      the payoff — the app is already showing their new screens behind the
//              dialog — and the choice of a one-minute tour or just diving in.
//
// It replaced a CRT terminal where NEXO typed questions a character at a time and the
// user typed answers back: charming once, slow every time after, and three questions
// in it still had not put anything on the canvas.

import { COLOR_CHOICES } from '~/onboarding/script'
import { countExamples, DEFAULT_CATEGORY_IDS, normalizeCategoryIds, TEMPLATE_CATEGORIES } from '~/onboarding/templateCategories'

/** `tour` / `done` leave from the last step; `skip` bails out before the user chose
 *  anything, which the host answers with the default examples (see OnboardingTour). */
const emit = defineEmits<{ tour: [], done: [], skip: [] }>()

const { t, locale, locales } = useI18n({ useScope: 'global' })
const { answers, setAnswer } = useOnboarding()
const { applyName, applyColor, applyLocale } = useOnboardingApply()
const { profile } = useAuth()
const { seedStarterPack } = useStarterPack()
const { workspaces, setActiveWorkspace } = useDashboards()

type Step = 'you' | 'interests' | 'building' | 'ready'
const step = ref<Step>('you')

const accent = computed(() => answers.value.color)

// ---- you ----------------------------------------------------------------------

/** Prefilled from what the account already knows, so most people never type. */
const name = ref(answers.value.name || profile.value?.display_name || profile.value?.username || '')

function pickColor(hex: string) {
  setAnswer('color', hex)
  void applyColor(hex)
}

const localeChips = computed(() =>
  (locales.value as { code: string, name?: string }[]).map(l => ({ code: l.code, label: l.name ?? l.code }))
)

/** The locale switch lazy-loads its messages; hold the chips until it lands so a
 *  second tap can't start a rival switch. */
const switching = ref(false)
async function pickLocale(code: string) {
  if (switching.value || code === locale.value) return
  switching.value = true
  setAnswer('locale', code)
  try {
    await applyLocale(code)
  }
  finally {
    switching.value = false
  }
}

function confirmYou() {
  const trimmed = name.value.trim().slice(0, 60)
  if (trimmed && trimmed !== answers.value.name) {
    setAnswer('name', trimmed)
    void applyName(trimmed)
  }
  step.value = 'interests'
}

// ---- interests ----------------------------------------------------------------

/** Pre-ticked so "Build" is one click for someone who doesn't want to choose; a
 *  replay starts from what they picked last time. */
const picks = ref<string[]>(
  answers.value.categories?.length ? normalizeCategoryIds(answers.value.categories) : [...DEFAULT_CATEGORY_IDS]
)

const widgetCount = computed(() => countExamples(picks.value))

// ---- building -----------------------------------------------------------------

const built = ref(0)
const failed = ref(false)
/** What actually landed — the ready step reports it, not what was asked for. */
const result = reactive({ screens: 0, widgets: 0 })

const buildList = computed(() => TEMPLATE_CATEGORIES.filter(c => picks.value.includes(c.id)))

async function build() {
  const categories = normalizeCategoryIds(picks.value)
  setAnswer('categories', categories)
  if (!categories.length) {
    step.value = 'ready'
    return
  }
  step.value = 'building'
  built.value = 0
  failed.value = false
  // Forced: the user picked these and pressed Build. The once-per-account gate is
  // for the unattended path (Skip), not for an explicit ask.
  const workspaceId = await seedStarterPack({
    force: true,
    categories,
    onProgress: (done) => { built.value = done }
  }).catch(() => null)
  const workspace = workspaceId ? workspaces.value.find(w => w.id === workspaceId) : undefined
  if (workspace) {
    // Land them on it: the dialog's last step sits over their new screens.
    setActiveWorkspace(workspace.id)
    result.screens = workspace.dashboards.length
    result.widgets = workspace.dashboards.reduce((n, d) => n + d.widgets.length, 0)
  }
  else {
    failed.value = true
  }
  step.value = 'ready'
}

/** "Skip, start empty": no examples, straight to the end. */
function skipExamples() {
  setAnswer('categories', [])
  picks.value = []
  step.value = 'ready'
}

// ---- chrome -------------------------------------------------------------------

const displayName = computed(() => answers.value.name || t('account.onboarding.friend'))

const robotState = computed(() => {
  if (step.value === 'building') return 'thinking'
  if (step.value === 'ready') return 'happy'
  if (switching.value) return 'thinking'
  return 'idle'
})

const STEPS = ['you', 'interests', 'build'] as const
const stepIndex = computed(() => (step.value === 'you' ? 0 : step.value === 'interests' ? 1 : 2))

const big = computed(() => step.value === 'interests')

/** Esc bails out, matching the tour and every modal in the app — except while the
 *  workspace is being written, where leaving would strand a half-built pack. Past
 *  that point the choice has been made, so it is a plain close, not a skip. */
function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' || step.value === 'building') return
  e.preventDefault()
  if (step.value === 'ready') emit('done')
  else emit('skip')
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <section
    class="obs"
    :class="{ 'obs--big': big }"
    :style="accent ? { '--a': accent } : undefined"
    role="dialog"
    aria-modal="true"
    :aria-label="t('account.onboarding.setup.title')"
    :aria-busy="step === 'building'"
  >
    <header class="obs-bar">
      <ol class="obs-steps" :aria-label="t('account.onboarding.stepLabel', { n: stepIndex + 1, total: STEPS.length })">
        <li
          v-for="(s, i) in STEPS"
          :key="s"
          class="obs-step"
          :class="{ 'is-on': i === stepIndex, 'is-done': i < stepIndex }"
        >
          <span class="obs-step-dot">
            <UIcon v-if="i < stepIndex" name="i-lucide-check" class="size-3" />
            <template v-else>{{ i + 1 }}</template>
          </span>
          <span class="obs-step-label">{{ t(`account.onboarding.setup.steps.${s}`) }}</span>
        </li>
      </ol>
      <button v-if="step !== 'building' && step !== 'ready'" type="button" class="obs-skip" @click="emit('skip')">
        {{ t('account.onboarding.skip') }}
      </button>
    </header>

    <!-- ── 1 · you ──────────────────────────────────────────────────────── -->
    <div v-if="step === 'you'" class="obs-body obs-you">
      <div class="obs-hero">
        <AccountOnboardingRobot :state="robotState" :accent="accent" :size="112" />
        <div>
          <h2 class="obs-title">{{ t('account.onboarding.setup.greet') }}</h2>
          <p class="obs-sub">{{ t('account.onboarding.setup.intro') }}</p>
        </div>
      </div>

      <label class="obs-field">
        <span class="obs-label">{{ t('account.onboarding.setup.nameLabel') }}</span>
        <UInput
          v-model="name"
          size="lg"
          maxlength="60"
          icon="i-lucide-user"
          :placeholder="t('account.onboarding.setup.namePh')"
          class="w-full"
          @keydown.enter.prevent="confirmYou"
        />
      </label>

      <div class="obs-field">
        <span class="obs-label">
          {{ t('account.onboarding.setup.colorLabel') }}
          <span class="obs-hint">{{ t('account.onboarding.setup.colorHint') }}</span>
        </span>
        <div class="obs-swatches" role="radiogroup" :aria-label="t('account.onboarding.setup.colorLabel')">
          <UTooltip v-for="c in COLOR_CHOICES" :key="c.id" :text="t(`account.onboarding.colors.${c.id}`)">
            <button
              type="button"
              role="radio"
              class="obs-swatch"
              :class="{ 'is-on': accent === c.hex }"
              :style="{ '--s': c.hex }"
              :aria-checked="accent === c.hex"
              :aria-label="t(`account.onboarding.colors.${c.id}`)"
              :data-color="c.id"
              @click="pickColor(c.hex)"
            >
              <UIcon v-if="accent === c.hex" name="i-lucide-check" class="size-4" />
            </button>
          </UTooltip>
        </div>
      </div>

      <div class="obs-field">
        <span class="obs-label">{{ t('account.onboarding.setup.languageLabel') }}</span>
        <div class="obs-chips">
          <button
            v-for="l in localeChips"
            :key="l.code"
            type="button"
            class="obs-chip"
            :class="{ 'is-on': locale === l.code }"
            :disabled="switching"
            :aria-pressed="locale === l.code"
            :data-locale="l.code"
            @click="pickLocale(l.code)"
          >
            {{ l.label }}
          </button>
        </div>
      </div>

      <footer class="obs-foot">
        <span />
        <UButton
          color="primary"
          size="lg"
          class="rounded-xl font-medium"
          trailing-icon="i-lucide-arrow-right"
          data-action="continue"
          @click="confirmYou"
        >
          {{ t('account.onboarding.setup.continue') }}
        </UButton>
      </footer>
    </div>

    <!-- ── 2 · interests: the big grid ──────────────────────────────────── -->
    <div v-else-if="step === 'interests'" class="obs-body obs-interests">
      <div class="obs-hero obs-hero--row">
        <span class="obs-hero-bot">
          <AccountOnboardingRobot :state="picks.length ? 'happy' : 'idle'" :accent="accent" :size="78" />
        </span>
        <div>
          <h2 class="obs-title">{{ t('account.templateCategories.title') }}</h2>
          <p class="obs-sub">{{ t('account.templateCategories.subtitle') }}</p>
        </div>
      </div>

      <div class="obs-scroll">
        <AccountTemplateCategoryPicker v-model="picks" />
      </div>

      <footer class="obs-foot obs-foot--sticky">
        <UButton
          color="neutral"
          variant="ghost"
          size="md"
          icon="i-lucide-arrow-left"
          class="rounded-xl"
          :aria-label="t('account.onboarding.back')"
          @click="step = 'you'"
        />
        <p class="obs-summary" aria-live="polite">
          <template v-if="picks.length">
            {{ t('account.templateCategories.summary', { screens: picks.length, widgets: widgetCount }, picks.length) }}
          </template>
          <template v-else>{{ t('account.templateCategories.none') }}</template>
        </p>
        <UButton
          color="neutral"
          variant="ghost"
          size="lg"
          class="obs-skip-examples rounded-xl"
          data-action="skip-examples"
          @click="skipExamples"
        >
          {{ t('account.onboarding.setup.skipExamples') }}
        </UButton>
        <UButton
          color="primary"
          size="lg"
          class="rounded-xl font-medium"
          trailing-icon="i-lucide-sparkles"
          :disabled="!picks.length"
          data-action="build"
          @click="build"
        >
          {{ t('account.onboarding.setup.build') }}
        </UButton>
      </footer>
    </div>

    <!-- ── 3 · building ─────────────────────────────────────────────────── -->
    <div v-else-if="step === 'building'" class="obs-body obs-center">
      <AccountOnboardingRobot :state="robotState" :accent="accent" :size="120" />
      <h2 class="obs-title">{{ t('account.onboarding.setup.building') }}</h2>
      <p class="obs-sub">{{ t('account.onboarding.setup.buildingHint') }}</p>
      <ul class="obs-build">
        <li
          v-for="(category, i) in buildList"
          :key="category.id"
          class="obs-build-item"
          :class="{ 'is-done': i < built, 'is-now': i === built }"
          :style="{ '--h': category.hue }"
        >
          <span class="obs-build-icon"><UIcon :name="category.icon" class="size-3.5" /></span>
          <span class="obs-build-name">{{ t(`account.templateCategories.${category.id}.name`) }}</span>
          <UIcon v-if="i < built" name="i-lucide-check" class="obs-build-state size-4" />
          <UIcon v-else-if="i === built" name="i-lucide-loader-circle" class="obs-build-state size-4 animate-spin" />
        </li>
      </ul>
    </div>

    <!-- ── 4 · ready ────────────────────────────────────────────────────── -->
    <div v-else class="obs-body obs-center">
      <AccountOnboardingRobot :state="robotState" :accent="accent" :size="128" />
      <template v-if="result.screens">
        <h2 class="obs-title">{{ t('account.onboarding.setup.readyTitle', { name: displayName }) }}</h2>
        <p class="obs-sub">
          {{ t('account.onboarding.setup.readyBody', { screens: result.screens, widgets: result.widgets }) }}
        </p>
      </template>
      <template v-else>
        <h2 class="obs-title">{{ t('account.onboarding.setup.emptyTitle', { name: displayName }) }}</h2>
        <p class="obs-sub">
          {{ failed ? t('account.onboarding.setup.buildFailed') : t('account.onboarding.setup.emptyBody') }}
        </p>
      </template>
      <div class="obs-cta">
        <UButton
          color="primary"
          size="lg"
          block
          class="justify-center rounded-xl font-medium"
          trailing-icon="i-lucide-arrow-right"
          data-action="tour"
          @click="emit('tour')"
        >
          {{ t('account.onboarding.setup.tourCta') }}
        </UButton>
        <UButton
          color="neutral"
          variant="ghost"
          size="md"
          block
          class="justify-center rounded-xl"
          data-action="explore"
          @click="emit('done')"
        >
          {{ t('account.onboarding.setup.exploreCta') }}
        </UButton>
      </div>
    </div>
  </section>
</template>

<style scoped>
.obs {
  --a: var(--ui-primary);

  display: flex;
  width: min(100vw - 2rem, 34rem);
  max-height: min(100dvh - 2rem, 46rem);
  flex-direction: column;
  border: 1px solid color-mix(in oklch, var(--a) 30%, var(--ui-border));
  border-radius: 22px;
  background: var(--ui-bg);
  box-shadow:
    0 40px 90px -40px rgb(0 0 0 / 75%),
    inset 0 0 110px -50px color-mix(in oklch, var(--a) 55%, transparent);
  transition:
    width 0.35s cubic-bezier(0.2, 0.7, 0.2, 1),
    max-height 0.35s cubic-bezier(0.2, 0.7, 0.2, 1),
    border-color 0.3s ease;
  animation: obs-rise 0.42s cubic-bezier(0.2, 0.7, 0.2, 1) both;
}

/* The interests step is the big one: most of the screen, so the whole catalogue of
   categories reads at a glance instead of through a letterbox. */
.obs--big {
  width: min(100vw - 2rem, 72rem);
  height: min(100dvh - 2rem, 54rem);
  max-height: none;
}

.obs-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px 0;
}

.obs-steps {
  display: flex;
  align-items: center;
  gap: 6px;
}

.obs-step {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.72rem;
  color: var(--ui-text-dimmed);
}
.obs-step + .obs-step::before {
  content: '';
  width: 18px;
  height: 1px;
  margin-right: 2px;
  background: var(--ui-border-accented);
}
.obs-step-dot {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border: 1px solid var(--ui-border-accented);
  border-radius: 9999px;
  font-size: 0.66rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.obs-step.is-on { color: var(--ui-text-highlighted); }
.obs-step.is-on .obs-step-dot,
.obs-step.is-done .obs-step-dot {
  border-color: var(--a);
  background: var(--a);
  color: #fff;
}

.obs-skip {
  font-size: 0.75rem;
  color: var(--ui-text-dimmed);
}
.obs-skip:hover { color: var(--ui-text-highlighted); }

.obs-body {
  display: flex;
  min-height: 0;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 16px;
  padding: 16px 22px 20px;
}

.obs-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  text-align: center;
}
.obs-hero--row {
  flex-direction: row;
  gap: 14px;
  text-align: left;
}

.obs-title {
  font-size: 1.2rem;
  font-weight: 650;
  letter-spacing: -0.015em;
  color: var(--ui-text-highlighted);
  text-wrap: balance;
}

.obs-sub {
  max-width: 36rem;
  margin-top: 3px;
  font-size: 0.84rem;
  line-height: 1.5;
  color: var(--ui-text-muted);
  text-wrap: pretty;
}

.obs-field {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.obs-label {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
.obs-hint {
  font-weight: 400;
  color: var(--ui-text-dimmed);
}

.obs-swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.obs-swatch {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 9999px;
  background: var(--s);
  color: #fff;
  box-shadow: inset 0 0 0 1px rgb(0 0 0 / 12%);
  transition: transform 0.18s cubic-bezier(0.3, 1.6, 0.5, 1), box-shadow 0.18s ease;
}
.obs-swatch:hover { transform: scale(1.1); }
.obs-swatch.is-on {
  box-shadow:
    0 0 0 2px var(--ui-bg),
    0 0 0 4px var(--s);
  transform: scale(1.06);
}
.obs-swatch:focus-visible {
  outline: 2px solid var(--s);
  outline-offset: 3px;
}

.obs-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.obs-chip {
  padding: 6px 14px;
  border: 1px solid var(--ui-border-accented);
  border-radius: 9999px;
  font-size: 0.8rem;
  color: var(--ui-text);
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.obs-chip:hover:not(:disabled) { border-color: var(--a); }
.obs-chip.is-on {
  border-color: var(--a);
  background: color-mix(in oklch, var(--a) 14%, transparent);
  color: var(--ui-text-highlighted);
}
.obs-chip:disabled { opacity: 0.5; }
.obs-chip:focus-visible {
  outline: 2px solid var(--a);
  outline-offset: 2px;
}

.obs-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 4px;
}

.obs-interests {
  padding-bottom: 0;
}

.obs-scroll {
  min-height: 0;
  flex: 1 1 auto;
  margin: 0 -22px;
  padding: 2px 22px 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.obs-foot--sticky {
  margin: 0 -22px;
  padding: 12px 22px 16px;
  border-top: 1px solid var(--ui-border);
}

.obs-summary {
  min-width: 0;
  flex: 1 1 auto;
  font-size: 0.8rem;
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-muted);
}

.obs-center {
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding-top: 10px;
  text-align: center;
}

.obs-build {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
  max-width: 28rem;
  margin-top: 14px;
}
.obs-build-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px 4px 4px;
  border: 1px solid var(--ui-border);
  border-radius: 9999px;
  font-size: 0.76rem;
  color: var(--ui-text-dimmed);
  transition: border-color 0.2s ease, color 0.2s ease;
}
.obs-build-item.is-now,
.obs-build-item.is-done {
  border-color: color-mix(in oklch, var(--h) 60%, var(--ui-border));
  color: var(--ui-text-highlighted);
}
.obs-build-icon {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--h) 18%, transparent);
  color: var(--h);
}
.obs-build-state { color: var(--h); }

.obs-cta {
  display: flex;
  width: min(100%, 20rem);
  flex-direction: column;
  gap: 4px;
  margin-top: 18px;
}

@keyframes obs-rise {
  from { opacity: 0; transform: translateY(16px) scale(0.98); }
  to { opacity: 1; transform: none; }
}

@media (max-width: 640px) {
  .obs,
  .obs--big {
    width: 100%;
    border-radius: 20px;
  }
  .obs--big { height: calc(100dvh - 2rem); }
  .obs-step-label { display: none; }
  .obs-body { padding: 12px 16px 16px; }
  .obs-scroll,
  .obs-foot--sticky {
    margin: 0 -16px;
    padding-right: 16px;
    padding-left: 16px;
  }
  .obs-hero-bot { display: none; }
  .obs-skip-examples { display: none; }
  .obs-summary { font-size: 0.72rem; }
}

@media (prefers-reduced-motion: reduce) {
  .obs { animation: none; transition: none; }
  .obs-swatch { transition: none; }
}
</style>
