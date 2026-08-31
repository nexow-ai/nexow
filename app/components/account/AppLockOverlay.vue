<script setup lang="ts">
// The App Lock glass: a full-viewport frosted pane that sits ABOVE everything —
// including the boot splash (z 2147483000, see spa-loading-template.html) — so a
// locked boot never paints usable UI and never hides the keypad. It mounts at
// the app root (app.vue) and renders whenever useAppLock says 'locked'.
//
// "Can't be removed" has two layers: the pane itself only unmounts when the
// status leaves 'locked' (unlock, sibling-tab unlock, or the destructive
// forgot-PIN wipe), and — the part that actually matters — while locked the
// device vault key exists only PIN-wrapped on disk, so ripping the DOM out with
// DevTools yields an app whose stored secrets are still ciphertext.
//
// While visible, a window-level CAPTURE keydown handler swallows every key
// before the app's shortcut layers (they bind on document / window-bubble, which
// run after window-capture) and routes digits into the pad.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { SKIP_LOCK_CHOICES } from '~/utils/security/appLock'

const { t } = useI18n({ useScope: 'global' })
const appLock = useAppLock()
const auth = useAuth()

const SKIP_LABEL: Record<(typeof SKIP_LOCK_CHOICES)[number], string> = {
  [15 * 60_000]: 'm15',
  [30 * 60_000]: 'm30',
  [60 * 60_000]: 'h1',
  [4 * 60 * 60_000]: 'h4',
  [24 * 60 * 60_000]: 'd1',
  [7 * 24 * 60 * 60_000]: 'w1'
}

const skipItems = computed(() =>
  SKIP_LOCK_CHOICES.map((ms) => ({
    ms,
    label: t(`account.appLock.skip.${SKIP_LABEL[ms]}`)
  }))
)

function toggleSkip(ms: number): void {
  void appLock.setSkipPreference(appLock.skipMs.value === ms ? null : ms)
}

// The lock state is device-local and client-only, but app.vue also backs SSR'd
// routes (public profiles) — rendering the glass on the client's FIRST pass there
// while the server sent none is a hydration mismatch. Gating on mount keeps both
// passes agreeing. It costs no visible frame: the flag flips during mount, so the
// re-render still lands before the browser paints.
const mounted = ref(false)
onMounted(() => (mounted.value = true))

// Plain ref (useTemplateRef breaks mountSuspended); typed to the pad's exposed API.
const pad = ref<{ handleKey: (e: KeyboardEvent) => boolean; reset: () => void; shake: () => void } | null>(null)
const visible = computed(() => mounted.value && appLock.locked.value)
const verifying = ref(false)
const wrongOnce = ref(false)
const forgotOpen = ref(false)
const wiping = ref(false)

// ---- cooldown countdown ------------------------------------------------------
const now = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | null = null
const cooldownLeft = computed(() => Math.max(0, Math.ceil((appLock.cooldownUntil.value - now.value) / 1000)))
const coolingDown = computed(() => cooldownLeft.value > 0)

function startTicker(): void {
  if (!ticker) ticker = setInterval(() => (now.value = Date.now()), 500)
}
function stopTicker(): void {
  if (ticker) clearInterval(ticker)
  ticker = null
}

// ---- keyboard: swallow everything, feed the pad ------------------------------
function onWindowKeydown(e: KeyboardEvent): void {
  // Nothing below the glass may see a key while locked. stopImmediatePropagation
  // also silences later window-capture listeners; document-level shortcut
  // handlers never run because capture-at-window precedes them in every phase.
  e.stopImmediatePropagation()
  if (forgotOpen.value) {
    if (e.key === 'Escape') forgotOpen.value = false
    e.preventDefault()
    return
  }
  const consumed = pad.value?.handleKey(e) ?? false
  // Swallow focus traversal too — the glass is a keypad, not a form.
  if (consumed || e.key === 'Tab' || e.key === 'Escape') e.preventDefault()
}

/**
 * Park the boot splash's animations while the glass is up.
 *
 * The pane below is a full-viewport backdrop-blur, and the splash sits directly
 * behind it running a particle canvas and a progress readout on requestAnimationFrame
 * — so every one of its frames forces the browser to re-blur the whole viewport for
 * an animation nobody can see. That cost lands on the main thread the keypad needs.
 * (The app itself doesn't boot at all while locked — see utils/security/appLockGate.)
 */
function setSplashAnimating(on: boolean): void {
  const win = window as Window & { nexowSplashPause?: () => void; nexowSplashResume?: () => void }
  // Absent once the splash has been removed from the DOM — a lock that engages
  // mid-session has nothing to park.
  if (on) win.nexowSplashResume?.()
  else win.nexowSplashPause?.()
}

watch(
  visible,
  (v) => {
    // `immediate` runs during setup — which happens on the SERVER too for the
    // SSR'd routes app.vue also backs, where `window` doesn't exist.
    if (!import.meta.client) return
    if (v) {
      window.addEventListener('keydown', onWindowKeydown, true)
      startTicker()
      setSplashAnimating(false)
      wrongOnce.value = false
      forgotOpen.value = false
    } else {
      window.removeEventListener('keydown', onWindowKeydown, true)
      stopTicker()
      setSplashAnimating(true)
    }
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown, true)
  stopTicker()
  // Never leave the splash parked behind us — it may still be the only thing on
  // screen (the boot resumes the moment the glass drops).
  if (import.meta.client) setSplashAnimating(true)
})

// ---- unlock ------------------------------------------------------------------
async function onSubmit(pin: string): Promise<void> {
  if (verifying.value) return
  verifying.value = true
  try {
    const res = await appLock.unlock(pin)
    if (!res.ok) {
      wrongOnce.value = true
      now.value = Date.now()
      pad.value?.shake()
    }
  } catch {
    pad.value?.shake()
  } finally {
    verifying.value = false
  }
}

const subtitle = computed(() => {
  if (coolingDown.value) return t('account.appLock.overlay.cooldown', { s: cooldownLeft.value })
  if (wrongOnce.value) return t('account.appLock.overlay.wrong')
  return t('account.appLock.overlay.subtitle')
})

// ---- forgot PIN (destructive, never a bypass) --------------------------------
async function wipeAndSignOut(): Promise<void> {
  if (wiping.value) return
  wiping.value = true
  try {
    await appLock.wipeAndDisable()
    // The lock is gone because the secrets are gone; the live session must not
    // outlive it. A failed network sign-out still clears the local session.
    await auth.signOut().catch(() => {})
  } finally {
    window.location.reload()
  }
}
</script>

<template>
  <Teleport to="body">
    <Transition name="applock-glass" appear>
      <div
        v-if="visible"
        class="fixed inset-0 z-[2147483400] flex items-center justify-center overflow-hidden"
        role="dialog"
        aria-modal="true"
        :aria-label="t('account.appLock.overlay.title')"
      >
        <!-- frosted pane over whatever the app is showing -->
        <div class="absolute inset-0 bg-black/50 backdrop-blur-3xl backdrop-saturate-150" />
        <!-- ambient glow, top sheen -->
        <div class="pointer-events-none absolute -left-24 -top-32 size-96 rounded-full bg-primary/20 blur-[130px]" />
        <div class="pointer-events-none absolute -bottom-40 -right-24 size-[30rem] rounded-full bg-indigo-500/15 blur-[150px]" />

        <!-- the glass card -->
        <div
          class="relative mx-4 w-full max-w-[22rem] rounded-3xl border border-neutral-400/20 bg-neutral-400/[0.06] px-8 pb-8 pt-10 shadow-2xl shadow-black/50 ring-1 ring-black/30 backdrop-blur-2xl"
        >
          <div
            class="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-neutral-300/40 to-transparent"
          />

          <!-- unlock view -->
          <div v-if="!forgotOpen" class="flex flex-col items-center">
            <div
              class="flex size-14 items-center justify-center rounded-2xl border border-neutral-400/20 bg-neutral-400/[0.07] shadow-[0_0_28px_rgba(163,163,163,0.12)]"
            >
              <UIcon name="i-lucide-lock-keyhole" class="size-6 text-white/85" />
            </div>
            <h1 class="mt-5 text-lg font-semibold tracking-tight text-white">
              {{ t('account.appLock.overlay.title') }}
            </h1>
            <p
              class="mt-1.5 min-h-5 text-center text-[13px] transition-colors duration-200"
              :class="coolingDown ? 'text-amber-300/90' : wrongOnce ? 'text-red-300/90' : 'text-white/55'"
              aria-live="polite"
            >
              {{ subtitle }}
            </p>

            <AccountAppLockPinPad
              ref="pad"
              class="mt-6"
              :disabled="coolingDown || wiping"
              :verifying="verifying"
              @submit="onSubmit"
            >
              <template #bottom-left>
                <button
                  type="button"
                  class="rounded-md px-2 py-1 text-[11px] text-white/40 transition-colors hover:text-white/75"
                  @click="forgotOpen = true"
                >
                  {{ t('account.appLock.overlay.forgot') }}
                </button>
              </template>
            </AccountAppLockPinPad>

            <!-- Persistent "don't ask again" window. Empty (none selected) writes
                 skipUntil as null on the next unlock, so the usual idle lock returns. -->
            <fieldset class="mt-6 w-full">
              <legend class="mb-2 w-full text-center text-[11px] text-white/45">
                {{ t('account.appLock.skip.label') }}
              </legend>
              <div class="grid grid-cols-3 gap-1.5" role="radiogroup" :aria-label="t('account.appLock.skip.label')">
                <button
                  v-for="opt in skipItems"
                  :key="opt.ms"
                  type="button"
                  role="radio"
                  :aria-checked="appLock.skipMs.value === opt.ms"
                  class="rounded-full border px-2 py-1.5 text-[11px] tabular-nums transition-colors"
                  :class="
                    appLock.skipMs.value === opt.ms
                      ? 'border-neutral-200/50 bg-neutral-200/15 text-white'
                      : 'border-neutral-400/20 text-white/50 hover:border-neutral-300/35 hover:text-white/80'
                  "
                  @click="toggleSkip(opt.ms)"
                >
                  {{ opt.label }}
                </button>
              </div>
            </fieldset>
          </div>

          <!-- forgot-PIN view: destructive reset, deliberately not an unlock -->
          <div v-else class="flex flex-col items-center">
            <div
              class="flex size-14 items-center justify-center rounded-2xl border border-red-400/20 bg-red-400/10 shadow-[0_0_28px_rgba(248,113,113,0.15)]"
            >
              <UIcon name="i-lucide-shield-alert" class="size-6 text-red-300" />
            </div>
            <h2 class="mt-5 text-lg font-semibold tracking-tight text-white">
              {{ t('account.appLock.overlay.forgotTitle') }}
            </h2>
            <p class="mt-2 text-center text-[13px] leading-relaxed text-white/60">
              {{ t('account.appLock.overlay.forgotBody') }}
            </p>
            <ul class="mt-4 w-full space-y-1.5 text-[12px] text-white/55">
              <li class="flex items-start gap-2">
                <UIcon name="i-lucide-key-round" class="mt-0.5 size-3.5 shrink-0 text-red-300/80" />
                <span>{{ t('account.appLock.overlay.forgotLoseKeys') }}</span>
              </li>
              <li class="flex items-start gap-2">
                <UIcon name="i-lucide-log-out" class="mt-0.5 size-3.5 shrink-0 text-red-300/80" />
                <span>{{ t('account.appLock.overlay.forgotSignOut') }}</span>
              </li>
            </ul>
            <button
              type="button"
              class="mt-6 w-full rounded-xl border border-red-400/30 bg-red-400/15 px-4 py-2.5 text-sm font-medium text-red-200 transition-all hover:bg-red-400/25 active:scale-[0.98] disabled:opacity-50"
              :disabled="wiping"
              @click="wipeAndSignOut"
            >
              {{ wiping ? t('account.appLock.overlay.forgotWiping') : t('account.appLock.overlay.forgotConfirm') }}
            </button>
            <button
              type="button"
              class="mt-2.5 w-full rounded-xl px-4 py-2 text-[13px] text-white/50 transition-colors hover:text-white/80"
              :disabled="wiping"
              @click="forgotOpen = false"
            >
              {{ t('account.appLock.overlay.forgotCancel') }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.applock-glass-enter-active,
.applock-glass-leave-active {
  transition: opacity 0.3s ease;
}
.applock-glass-enter-active > div:last-child,
.applock-glass-leave-active > div:last-child {
  transition:
    transform 0.3s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.3s ease;
}
.applock-glass-enter-from,
.applock-glass-leave-to {
  opacity: 0;
}
.applock-glass-enter-from > div:last-child {
  transform: scale(0.96) translateY(6px);
  opacity: 0;
}
.applock-glass-leave-to > div:last-child {
  transform: scale(1.02);
  opacity: 0;
}
</style>
