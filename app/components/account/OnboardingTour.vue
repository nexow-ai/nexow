<script setup lang="ts">
// The onboarding host: runs the click-through setup (colour, language, example
// categories → an Examples workspace), then the guided tour, then the send-off.
// Mounted once in AppWorkspace; the setup itself is a lazy component, so the
// category grid and its catalogue never ride the boot path.
//
// It opens on its own only for genuinely NEW accounts (the signup flows call
// markNewAccount(); see useOnboarding) once the workspace has painted. Anyone
// else reaches it from Settings → General → replay.
//
// While the tour runs, this component drives the real side panels through
// useOnboardingStage and — critically — restores whatever the user had open when
// the tour ends by ANY route (finish, skip, Esc, unmount). The tour borrows the
// workspace; it doesn't get to redecorate it.

import { TOUR_STOPS } from '~/onboarding/script'
import { countryFlagEmoji, countryName } from '~/utils/profile/country'

const { t } = useI18n({ useScope: 'global' })
const {
  seen,
  answers,
  phase,
  stepIndex,
  stop,
  pendingNewAccount,
  markNewAccount,
  start,
  beginTour,
  nextStop,
  prevStop,
  dismiss
} = useOnboarding()
const { bootState } = useAppBoot()
const stage = useOnboardingStage()
const { starterPrompt, createStarterWidget } = useOnboardingStarter()
// Resolved here, in setup: the composable reads i18n, so it cannot be built inside the
// handlers below (which run long after this component's setup has returned).
const { seedStarterPack } = useStarterPack()
const dashboards = useDashboards()
const signupBonus = useSignupBonus()

const accent = computed(() => answers.value.color)
const displayName = computed(() => answers.value.name || t('account.onboarding.friend'))

// markNewAccount() only reaches the tab that ran the signup. The email-confirmation
// link lands in a NEW tab (or on another device), which booted with no flag: no
// setup, no examples, just the legacy language prompt. So a brand-new account also
// counts by its age — old accounts that never saw the tour are still left alone.
const FRESH_ACCOUNT_MS = 7 * 24 * 60 * 60 * 1000
const supabase = useSupabaseClient()
async function isFreshAccount(): Promise<boolean> {
  const { data } = await supabase.auth.getSession()
  return Date.now() - Date.parse(data.session?.user?.created_at ?? '') < FRESH_ACCOUNT_MS
}

// Open once the fresh account's workspace has painted (a beat after 'ready' so
// the robot greets a visible canvas, not the splash).
watch(
  () => [bootState.value, pendingNewAccount.value] as const,
  async ([state, pending]) => {
    if (state !== 'ready' || seen.value || phase.value !== 'idle') return
    // Marking re-runs this watcher with pending set (and keeps LanguagePrompt away).
    if (!pending) {
      if (await isFreshAccount()) markNewAccount()
      return
    }
    setTimeout(() => {
      if (pendingNewAccount.value && !seen.value && phase.value === 'idle') start()
    }, 800)
  },
  { immediate: true }
)

// The workspace the user was on when the setup opened — their own, empty one. The
// setup switches to the new Examples workspace so they see what they picked; the
// send-off's "build my first widget" goes back HERE, because a box squeezed onto a
// full examples screen is not a first widget anyone wants.
const homeWorkspaceId = ref<string | null>(null)
watch(phase, (now) => {
  if (now === 'setup') homeWorkspaceId.value = dashboards.activeWorkspaceId.value
}, { immediate: true })

/** Bailed out of the setup before choosing anything: they still get the default
 *  examples, so nobody's first account is a blank canvas — quietly, in a workspace
 *  of their own in the rail, not switched to. useStarterPack owns the gates (once per
 *  account, only while the layout is untouched). Fire and forget: a pack that fails
 *  to seed must never hold up closing the dialog. */
function skipSetup() {
  void seedStarterPack()
  skip()
}

// ---- act 2: drive the chrome --------------------------------------------

watch(phase, (now, before) => {
  if (now === 'tour' && before !== 'tour') {
    stage.snapshot()
    // Clear the stage explicitly. The per-stop watcher below can't do it: the
    // first two stops have no panel, so its source goes undefined → undefined and
    // it never fires — leaving whatever the user had open covering the canvas the
    // robot is busy describing.
    stage.closeAll()
  }
  // Every exit from the walkthrough puts the panels back.
  if (before === 'tour' && now !== 'tour') {
    if (now === 'finale') stage.closeAll()
    else stage.restore()
  }
})

// Each stop opens its panel (and closes the previous one), on its tab if it names one.
// The source is a primitive on purpose: a panel-less stop must read undefined →
// undefined and NOT fire (see the explicit closeAll above), which a fresh
// [panel, tab] tuple per evaluation would break.
watch(
  () => {
    if (phase.value !== 'tour' || !stop.value?.panel) return undefined
    return stop.value.tab ? `${stop.value.panel}:${stop.value.tab}` : stop.value.panel
  },
  () => {
    if (phase.value !== 'tour') return
    const s = stop.value
    if (s?.panel && s.tab) stage.showOnly(s.panel, s.tab)
    else stage.showOnly(s?.panel)
  },
  { immediate: true }
)

// The dock folds into its puck after a few idle seconds, so the stop that talks
// about it was spotlighting a lone circle. Hold it open while that stop is up and
// fold it back afterwards if that's how the user had it.
const dock = useDock()
let dockWasFolded: boolean | null = null
function releaseDock() {
  if (dockWasFolded === null) return
  dock.hold(false)
  if (dockWasFolded) dock.minimize()
  dockWasFolded = null
}
watch(() => phase.value === 'tour' && stop.value?.id === 'toolbar', (on) => {
  if (!on) return releaseDock()
  dockWasFolded = dock.collapsed.value
  dock.hold(true)
  dock.wake()
}, { immediate: true })

/** Close onboarding and, for a genuinely new account, open the signup-credit
 *  celebration. Capture `pendingNewAccount` BEFORE dismiss clears it. */
function endOnboarding() {
  const celebrate = pendingNewAccount.value
  dismiss()
  if (celebrate) signupBonus.offer()
}

/** The send-off is over — put the chrome back and close for good. */
function finish() {
  stage.restore()
  endOnboarding()
}

/** The payoff: drop a box on the canvas with its composer already describing what
 *  this user said they wanted, then get out of the way. If the canvas won't take it
 *  (locked screen), close quietly rather than claiming we built something. */
function buildFirstWidget() {
  stage.restore()
  const home = homeWorkspaceId.value
  if (home && home !== dashboards.activeWorkspaceId.value && dashboards.workspaces.value.some(w => w.id === home)) {
    dashboards.setActiveWorkspace(home)
  }
  createStarterWidget(answers.value.picks, answers.value.categories)
  endOnboarding()
}

/** Shown on the send-off so the user sees what would be written before agreeing. */
const firstWidgetPrompt = computed(() => starterPrompt(answers.value.picks, answers.value.categories))

/** Bail out from anywhere. */
function skip() {
  stage.restore()
  endOnboarding()
}

// A tab close or a route change mid-tour must not strand the user's panels.
onBeforeUnmount(() => {
  if (phase.value === 'tour' || phase.value === 'finale') stage.restore()
  releaseDock()
})

// ---- the send-off summary ------------------------------------------------

interface Applied { icon: string, label: string }

const applied = computed<Applied[]>(() => {
  const a = answers.value
  const out: Applied[] = []
  if (a.name) out.push({ icon: 'i-lucide-user', label: a.name })
  if (a.color) out.push({ icon: 'i-lucide-palette', label: a.color.toUpperCase() })
  if (a.countryCode) {
    out.push({
      icon: 'i-lucide-map-pin',
      label: `${countryFlagEmoji(a.countryCode)} ${countryName(a.countryCode) ?? a.countryCode}`
    })
  }
  if (a.locale) out.push({ icon: 'i-lucide-languages', label: t(`account.onboarding.langNames.${a.locale}`) })
  // The other languages they said they speak — shown so the question they answered
  // visibly counted for something.
  for (const code of a.spoken ?? []) {
    if (code === a.locale) continue
    out.push({ icon: 'i-lucide-message-circle', label: t(`account.onboarding.langNames.${code}`) })
  }
  return out
})
</script>

<template>
  <!-- Act 1: the setup — a few clicks, then the category grid. -->
  <Teleport v-if="phase === 'setup'" to="body">
    <div class="ob-backdrop">
      <LazyAccountOnboardingSetup @tour="beginTour" @done="skip" @skip="skipSetup" />
    </div>
  </Teleport>

  <!-- Act 2: the walkthrough. One stop on screen at a time; keyed so each stop
       re-anchors and re-narrates from scratch. -->
  <AccountOnboardingSpotlight
    v-if="phase === 'tour' && stop"
    :key="stop.id"
    :stop="stop"
    :index="stepIndex"
    :total="TOUR_STOPS.length"
    :name="displayName"
    :accent="accent"
    @next="nextStop"
    @back="prevStop"
    @skip="skip"
  />

  <!-- Act 3: the send-off. -->
  <Teleport v-if="phase === 'finale'" to="body">
    <div class="ob-backdrop">
      <section class="ob-finale" :style="accent ? { '--a': accent } : undefined">
        <AccountOnboardingRobot state="happy" :accent="accent" :size="146" />

        <h3 class="ob-finale-title">
          {{ t('account.onboarding.finale.title', { name: displayName }) }}
        </h3>
        <p class="ob-finale-body">{{ t('account.onboarding.finale.body') }}</p>

        <ul v-if="applied.length" class="ob-applied">
          <li v-for="item in applied" :key="item.label" class="ob-applied-item">
            <UIcon :name="item.icon" class="size-3.5" />
            <span>{{ item.label }}</span>
          </li>
        </ul>

        <!-- The payoff: a box on the canvas with this user's own prompt already in
             it. Shown verbatim so they know exactly what they're agreeing to — and
             it's a draft, not a generation, so nothing is spent until they send. -->
        <p class="ob-seed-label">{{ t('account.onboarding.finale.seedLabel') }}</p>
        <p class="ob-seed">“{{ firstWidgetPrompt }}”</p>

        <UButton
          color="primary"
          size="lg"
          block
          class="mt-3 justify-center rounded-xl font-medium"
          trailing-icon="i-lucide-sparkles"
          @click="buildFirstWidget"
        >
          {{ t('account.onboarding.finale.buildCta') }}
        </UButton>
        <UButton
          color="neutral"
          variant="ghost"
          size="sm"
          block
          class="mt-1 justify-center rounded-xl"
          @click="finish"
        >
          {{ t('account.onboarding.finale.cta') }}
        </UButton>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.ob-backdrop {
  position: fixed;
  inset: 0;
  z-index: 200;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: rgb(4 6 12 / 68%);
  backdrop-filter: blur(6px);
  animation: ob-fade 0.3s ease both;
}

.ob-finale {
  --a: var(--ui-primary);

  display: flex;
  width: min(100vw - 2rem, 26rem);
  flex-direction: column;
  align-items: center;
  padding: 26px 24px 22px;
  border: 1px solid color-mix(in oklch, var(--a) 32%, transparent);
  border-radius: 20px;
  background: color-mix(in oklch, var(--ui-bg) 88%, #05070d);
  text-align: center;
  box-shadow:
    0 34px 80px -34px rgb(0 0 0 / 75%),
    inset 0 0 90px -34px color-mix(in oklch, var(--a) 60%, transparent);
  animation: ob-rise 0.42s cubic-bezier(0.2, 0.7, 0.2, 1) both;
}

.ob-finale-title {
  margin-top: 6px;
  font-size: 1.1rem;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--ui-text-highlighted);
}

.ob-finale-body {
  max-width: 22rem;
  margin-top: 6px;
  font-size: 0.82rem;
  line-height: 1.55;
  color: var(--ui-text-muted);
  text-wrap: pretty;
}

.ob-applied {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
  margin-top: 16px;
}

.ob-seed-label {
  margin-top: 18px;
  font-size: 0.66rem;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--ui-text-dimmed);
}

.ob-seed {
  width: 100%;
  margin-top: 6px;
  padding: 9px 12px;
  border: 1px dashed color-mix(in oklch, var(--a) 34%, transparent);
  border-radius: 12px;
  background: color-mix(in oklch, var(--a) 6%, transparent);
  font-size: 0.78rem;
  line-height: 1.45;
  color: var(--ui-text-highlighted);
  text-wrap: pretty;
}

.ob-applied-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  border: 1px solid color-mix(in oklch, var(--a) 30%, transparent);
  border-radius: 9999px;
  background: color-mix(in oklch, var(--a) 8%, transparent);
  font-size: 0.72rem;
  color: var(--ui-text-highlighted);
}

@keyframes ob-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes ob-rise {
  from { opacity: 0; transform: translateY(16px) scale(0.98); }
  to { opacity: 1; transform: none; }
}

/* Phones: a full-screen backdrop-filter is one of the most expensive things a
   mobile GPU can be asked for, and it re-runs behind every typewriter repaint.
   A slightly darker plain veil reads the same and costs nothing. Content also
   anchors to the BOTTOM there: that's where thumbs are, and it keeps the
   terminal's composer next to the virtual keyboard instead of centred behind it. */
@media (max-width: 640px) {
  .ob-backdrop {
    place-items: end center;
    padding-bottom: max(1rem, env(safe-area-inset-bottom));
    background: rgb(4 6 12 / 82%);
    backdrop-filter: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ob-backdrop,
  .ob-finale { animation: none; }
}
</style>
