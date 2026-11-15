<script setup lang="ts">
// Email-first auth modal. One email field decides the path:
//   email → Continue → checkEmail →
//     registered with a password → 'password' (sign in)
//     registered only via OAuth     → 'google-only'
//     not registered              → 'signup' (create, double-confirm password)
// Plus: OAuth providers (Google / Apple / GitHub), password reset, post-signup
// notice, and the password-recovery "set new password" step (opened by the auth
// plugin on the ?mode=reset deep link).
//
// Open-state + initial step come from useAuthModal() so any surface can pop it;
// the actions live in useAuth().
import { notify } from '~/utils/notify'
import { checkUsernameFormat, normalizeUsername, suggestUsername, type UsernameStatus } from '~/composables/account/useUsername'
import { matchesEvent } from '~/composables/shortcuts/useShortcutConfig'
import { isOAuthProviderId, OAUTH_PROVIDER_SHORTCUTS, type OAuthProviderId } from '~/composables/account/useLastOAuthProvider'
import type { AuthStep } from '~/composables/account/useAuthModal'
import { useAuthViewport } from '~/composables/account/useAuthViewport'

const { t } = useI18n({ useScope: 'global' })
const { open, step, presetEmail, wallMode, closeAuth } = useAuthModal()
const auth = useAuth()
const mfa = useMfa()
const onboarding = useOnboarding()
const { lastUsed: lastUsedAuth, markUsed: markLastAuth } = useLastOAuthProvider()

const email = ref('')
const username = ref('')
const password = ref('')
const confirmPassword = ref('')
const busy = ref(false)
const oauthBusy = ref<OAuthProviderId | null>(null)
const error = ref<string | null>(null)
const registeredOAuthProviders = ref<OAuthProviderId[]>([])
const panel = ref<HTMLElement | null>(null)
const { viewportStyle } = useAuthViewport(open, panel)
const errorId = useId()

// Live "@handle is available / taken" state, reported up by the UsernameField child.
const usernameStatus = ref<UsernameStatus>({ state: 'idle' })

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MIN_PASSWORD = 8

// Reset transient fields whenever the modal opens, seeding the email if provided.
watch(open, (isOpen) => {
  if (import.meta.client) {
    if (isOpen) document.addEventListener('keydown', onAuthKeyDown)
    else document.removeEventListener('keydown', onAuthKeyDown)
  }
  if (!isOpen) return
  email.value = presetEmail.value || ''
  // On the pick-a-handle gate, prefill a suggestion from the Google display name
  // / email so most people can claim in one click; the live check + unique index
  // still guard collisions, and they can edit it.
  username.value = step.value === 'claim-username'
    ? suggestUsername(auth.profile.value?.display_name, auth.email.value)
    : ''
  password.value = ''
  confirmPassword.value = ''
  totp.value = ''
  recoveryCode.value = ''
  error.value = null
  busy.value = false
  oauthBusy.value = null
  registeredOAuthProviders.value = []
})
// Clear the error line on any step change.
watch(step, () => { error.value = null })

function oauthProviderLabel(id: OAuthProviderId): string {
  return t(`account.auth.providers.${id}`)
}

const title = computed(() => {
  if (step.value === 'google-only') {
    const ids = registeredOAuthProviders.value
    if (ids.length === 1) {
      return t('account.auth.oauthOnlyTitleOne', { provider: oauthProviderLabel(ids[0]!) })
    }
    return t('account.auth.oauthOnlyTitle')
  }
  return t(`account.auth.${camel(step.value)}Title`)
})

const description = computed(() => {
  if (step.value === 'check-email') {
    return t('account.auth.checkEmailDescription', { email: email.value })
  }
  if (step.value === 'google-only') {
    const ids = registeredOAuthProviders.value
    if (ids.length === 1) {
      const provider = oauthProviderLabel(ids[0]!)
      return t('account.auth.oauthOnlyDescriptionOne', { provider })
    }
    const names = ids.map(oauthProviderLabel).join(', ')
    return t('account.auth.oauthOnlyDescription', { providers: names })
  }
  return t(`account.auth.${camel(step.value)}Description`)
})

function camel(s: string): string {
  return s.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
}

function goBack() {
  step.value = 'email'
}

async function onContinue() {
  const value = email.value.trim().toLowerCase()
  if (!EMAIL_RE.test(value)) {
    error.value = t('account.auth.emailInvalid')
    return
  }
  markLastAuth('email')
  busy.value = true
  error.value = null
  try {
    const { exists, providers } = await auth.checkEmail(value)
    // Remember the account's OAuth identities either way: a mixed account
    // (password + Google) gets its provider buttons on the password step too.
    registeredOAuthProviders.value = providers.filter(isOAuthProviderId)
    if (!exists) {
      step.value = 'signup'
    } else if (providers.includes('email') || providers.length === 0) {
      step.value = 'password'
    } else {
      step.value = 'google-only'
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}

async function onSignIn() {
  busy.value = true
  error.value = null
  const { error: err } = await auth.signInWithPassword(email.value, password.value)
  busy.value = false
  if (err) { error.value = err; return }
  // The password only got this session to aal1. If the account carries a verified
  // factor, Supabase reports nextLevel 'aal2' and the session stays half-signed-in
  // until a code clears it — so the modal must NOT close here.
  if (await needsSecondFactor()) {
    step.value = 'mfa'
    return
  }
  notify({ level: 'success', title: t('account.auth.welcome') })
  closeAuth()
}

// ---- second factor ---------------------------------------------------------
// The code step is part of SIGNING IN, not a thing that happens afterwards: an
// aal1 session can't read the vault (with step-up on) and shouldn't be treated as
// "in". Closing the modal from here without a code leaves the session where it is;
// the Security tab and the boot gate both read the same needsChallenge state.

const totp = ref('')
const recoveryCode = ref('')

async function needsSecondFactor(): Promise<boolean> {
  try {
    await mfa.refresh()
    return mfa.needsChallenge.value
  } catch {
    // If we can't tell, don't strand the user on a code prompt they may not owe.
    return false
  }
}

const canSubmitTotp = computed(() => /^\d{6}$/.test(totp.value.replace(/\D/g, '')))

async function onVerifyTotp() {
  if (!canSubmitTotp.value) return
  busy.value = true
  error.value = null
  const { error: err } = await mfa.verifySignIn(totp.value)
  busy.value = false
  if (err) { error.value = err; totp.value = ''; return }
  notify({ level: 'success', title: t('account.auth.welcome') })
  closeAuth()
}

/**
 * The lost-authenticator path. A recovery code does not raise this session's
 * assurance level — it REMOVES the factor, which is all a static string should
 * ever buy. So on success the modal closes into a signed-in, 2FA-off account and
 * says so, rather than pretending the second factor was satisfied.
 */
async function onSpendRecovery() {
  busy.value = true
  error.value = null
  const { error: err } = await mfa.spendRecoveryCode(recoveryCode.value)
  busy.value = false
  if (err) { error.value = err; return }
  notify({
    level: 'warn',
    title: t('account.auth.mfa.recovered'),
    description: t('account.auth.mfa.recoveredBody'),
    duration: 0,
    force: true
  })
  closeAuth()
}

/** Validate the claimed @handle (format + availability). Returns an i18n error
 *  string, or null when it's good to submit. Shared by sign-up and the gate. */
function usernameError(): string | null {
  const uname = normalizeUsername(username.value)
  const fmt = checkUsernameFormat(uname)
  if (fmt !== 'ok') {
    return t(fmt === 'empty' ? 'account.auth.username.required' : `account.auth.username.invalid.${fmt}`)
  }
  if (usernameStatus.value.state === 'taken') return t('account.auth.username.taken')
  // 'checking' / 'error' — make them wait for a definitive answer.
  if (usernameStatus.value.state !== 'available') return t('account.auth.username.checkFirst')
  return null
}

async function onSignUp() {
  const uErr = usernameError()
  if (uErr) { error.value = uErr; return }
  if (password.value.length < MIN_PASSWORD) {
    error.value = t('account.auth.passwordTooShort')
    return
  }
  if (password.value !== confirmPassword.value) {
    error.value = t('account.auth.passwordMismatch')
    return
  }
  busy.value = true
  error.value = null
  const { error: err, needsConfirmation } = await auth.signUp(email.value, password.value, normalizeUsername(username.value))
  busy.value = false
  if (err) { error.value = err; return }
  if (needsConfirmation) {
    step.value = 'check-email'
  } else {
    // Confirmations are off: this IS the new account, signed in immediately (no
    // risk of it being some OTHER account already live in this browser — see the
    // check-email path below, where that risk is real). Greet it with the tour
    // once the workspace mounts.
    onboarding.markNewAccount()
    notify({ level: 'success', title: t('account.auth.accountCreated') })
    closeAuth()
  }
}

// ---- check-email waiting room ---------------------------------------------
// After sign-up the modal doesn't just echo the address: it polls the server for
// the confirmation (the browser has no session yet, so it can't ask Supabase
// directly) and signs the user straight in with the password still held in the
// form refs. Works across devices: click the link on your phone, the desktop
// tab notices within a poll tick.
const RESEND_COOLDOWN_S = 60
const CONFIRM_POLL_MS = 5_000
const resendIn = ref(0)
const resendBusy = ref(false)
const confirmed = ref(false)
let pollTimer: ReturnType<typeof setInterval> | null = null
let cooldownTimer: ReturnType<typeof setInterval> | null = null
let autoSignInStarted = false

function stopWaitingRoom() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
  if (cooldownTimer) { clearInterval(cooldownTimer); cooldownTimer = null }
  resendIn.value = 0
  confirmed.value = false
  autoSignInStarted = false
}

function startResendCooldown() {
  resendIn.value = RESEND_COOLDOWN_S
  if (cooldownTimer) clearInterval(cooldownTimer)
  cooldownTimer = setInterval(() => {
    resendIn.value -= 1
    if (resendIn.value <= 0 && cooldownTimer) {
      clearInterval(cooldownTimer)
      cooldownTimer = null
    }
  }, 1_000)
}

async function onResend() {
  if (resendIn.value > 0 || resendBusy.value) return
  resendBusy.value = true
  error.value = null
  const { error: err } = await auth.resendConfirmation(email.value)
  resendBusy.value = false
  if (err) { error.value = err; return }
  notify({ level: 'success', title: t('account.auth.checkEmailResent'), force: true })
  startResendCooldown()
}

async function onEmailConfirmed() {
  if (autoSignInStarted) return
  autoSignInStarted = true
  confirmed.value = true
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
  // The signup password is still in the form refs — sign in without re-asking.
  if (password.value) {
    const { error: err } = await auth.signInWithPassword(email.value, password.value)
    if (!err) {
      // The server-side poll (checkEmailConfirmed) just confirmed THIS address, and
      // signInWithPassword above only succeeds for it — so, unlike the cross-tab
      // watcher below, no identity check is needed here.
      onboarding.markNewAccount()
      notify({ level: 'success', title: t('account.auth.welcome') })
      closeAuth()
      return
    }
  }
  // Password ref gone (or rejected) — fall back to the ordinary sign-in step.
  step.value = 'password'
}

watch([step, open], ([s, isOpen]) => {
  if (s === 'check-email' && isOpen) {
    if (pollTimer) return
    // The sign-up just sent an email — the resend button starts on cooldown.
    startResendCooldown()
    pollTimer = setInterval(async () => {
      try {
        const { confirmed: ok } = await auth.checkEmailConfirmed(email.value)
        if (ok) void onEmailConfirmed()
      } catch {
        /* transient network/rate-limit error — the next tick retries */
      }
    }, CONFIRM_POLL_MS)
  } else {
    stopWaitingRoom()
  }
})

// The link may complete in another tab of THIS browser: the session syncs over
// (shared cookie), so skip the poll round-trip and finish immediately.
//
// auth.user gets a brand-new object reference on every claims refresh/token
// rotation — including a plain tab-focus refresh of an account that was ALREADY
// signed in behind this modal (e.g. mid "Add account" flow, or a stale/reused
// confirmation link that GoTrue deliberately leaves the old session in place
// for). A bare reference-change here used to treat that as "the new account
// confirmed" and close the modal over the WRONG, already-live account — so this
// only fires once `u` is actually the address being confirmed. If it's someone
// else's refresh, this is a no-op and the poll above keeps waiting.
watch(auth.user, (u) => {
  if (!u || step.value !== 'check-email' || !open.value) return
  if ((u.email ?? '').trim().toLowerCase() !== email.value.trim().toLowerCase()) return
  stopWaitingRoom()
  onboarding.markNewAccount()
  notify({ level: 'success', title: t('account.auth.welcome') })
  closeAuth()
})

// The gate: a signed-in user with no handle yet (e.g. a Google sign-up) must
// claim one before continuing. The modal is non-dismissible on this step; the
// only ways out are claiming a handle or signing out.
async function onClaimUsername() {
  const uErr = usernameError()
  if (uErr) { error.value = uErr; return }
  busy.value = true
  error.value = null
  const { error: err } = await auth.updateProfile({ username: normalizeUsername(username.value) })
  busy.value = false
  if (err) { error.value = err; return }
  notify({ level: 'success', title: t('account.auth.username.claimed') })
  // The handle gate only opens for accounts created THIS sign-in (e.g. a fresh
  // Google sign-up) — claiming it is the OAuth path's "account created" moment.
  onboarding.markNewAccount()
  closeAuth()
}

async function onSignOutFromGate() {
  busy.value = true
  await auth.signOut()
  busy.value = false
  closeAuth()
}

async function onReset() {
  busy.value = true
  error.value = null
  const { error: err } = await auth.resetPassword(email.value)
  busy.value = false
  if (err) { error.value = err; return }
  notify({ level: 'success', title: t('account.auth.resetSent') })
  closeAuth()
}

async function onSetPassword() {
  if (password.value.length < MIN_PASSWORD) {
    error.value = t('account.auth.passwordTooShort')
    return
  }
  busy.value = true
  error.value = null
  const { error: err } = await auth.updatePassword(password.value)
  busy.value = false
  if (err) { error.value = err; return }
  notify({ level: 'success', title: t('account.auth.passwordUpdated') })
  closeAuth()
}

async function onOAuth(provider: OAuthProviderId) {
  busy.value = true
  oauthBusy.value = provider
  error.value = null
  markLastAuth(provider)
  const { error: err } = await auth.signInWithOAuth(provider)
  // On success the browser navigates away; only reachable on error.
  busy.value = false
  oauthBusy.value = null
  if (err) error.value = err
}

// Dispatch the primary action for the current step (footer button + Enter key).
function onPrimary() {
  if (busy.value) return
  switch (step.value) {
    case 'email': return onContinue()
    case 'password': return onSignIn()
    case 'signup': return onSignUp()
    case 'claim-username': return onClaimUsername()
    case 'reset': return onReset()
    case 'set-password': return onSetPassword()
    case 'check-email': return closeAuth()
    case 'mfa': return onVerifyTotp()
    case 'mfa-recovery': return onSpendRecovery()
    default: return
  }
}

const primaryLabel = computed(() => {
  switch (step.value) {
    case 'email': return t('account.auth.continue')
    case 'password': return t('account.auth.signInAction')
    case 'signup': return t('account.auth.createAccount')
    case 'claim-username': return t('account.auth.username.claim')
    case 'reset': return t('account.auth.sendReset')
    case 'set-password': return t('account.auth.updatePassword')
    case 'check-email': return t('account.auth.done')
    case 'mfa': return t('account.auth.mfa.verify')
    case 'mfa-recovery': return t('account.auth.mfa.useCode')
    default: return ''
  }
})

// Steps whose block primary button shows the meta+enter shortcut hint.
const showPrimaryKbds = computed(() => step.value === 'email' || step.value === 'password')

// Steps that carry the @handle field. On these the primary button waits for a
// definitely-free handle before it enables.
const needsUsername = computed(() => step.value === 'signup' || step.value === 'claim-username')
const primaryDisabled = computed(() => {
  if (needsUsername.value) return usernameStatus.value.state !== 'available'
  if (step.value === 'mfa') return !canSubmitTotp.value
  if (step.value === 'mfa-recovery') return recoveryCode.value.replace(/[^0-9A-Za-z]/g, '').length < 10
  return false
})

// Per-step visual identity: the hero glyph, its accent hue (drives the glowing
// icon tile + the soft top glow) and an optional icon on the primary button.
// Keeps the header expressive without duplicating any of the copy, which still
// comes from i18n via `title` / `description`.
interface StepVisual { icon: string, accent: string, action?: string }
const STEP_VISUALS: Record<AuthStep, StepVisual> = {
  'email': { icon: 'i-lucide-sparkles', accent: '#5b8cff', action: 'i-lucide-arrow-right' },
  'password': { icon: 'i-lucide-lock-keyhole', accent: '#22d3ee', action: 'i-lucide-log-in' },
  'signup': { icon: 'i-lucide-user-round-plus', accent: '#b072ff', action: 'i-lucide-sparkles' },
  'claim-username': { icon: 'i-lucide-at-sign', accent: '#2dd4bf', action: 'i-lucide-check' },
  'reset': { icon: 'i-lucide-key-round', accent: '#f6c25a', action: 'i-lucide-send' },
  'check-email': { icon: 'i-lucide-mail-check', accent: '#35e6b0', action: 'i-lucide-check' },
  'set-password': { icon: 'i-lucide-shield-check', accent: '#22d3ee', action: 'i-lucide-check' },
  'google-only': { icon: 'i-lucide-fingerprint', accent: '#5b8cff' },
  'mfa': { icon: 'i-lucide-smartphone', accent: '#35e6b0', action: 'i-lucide-shield-check' },
  'mfa-recovery': { icon: 'i-lucide-life-buoy', accent: '#f6c25a', action: 'i-lucide-unlock' }
}
const visual = computed<StepVisual>(() => STEP_VISUALS[step.value] ?? STEP_VISUALS.email)

// A short, truthful reassurance line under the primary action — only where we're
// asking someone to commit to creating an account.
const showReassure = computed(() => step.value === 'email' || step.value === 'signup')

function onAuthKeyDown(e: KeyboardEvent) {
  if (!open.value || busy.value) return
  if (e.isComposing || e.keyCode === 229) return

  if (matchesEvent('meta_enter', e)) {
    e.preventDefault()
    onPrimary()
    return
  }

  if (step.value !== 'email' && step.value !== 'google-only' && step.value !== 'password') return

  for (const [provider, combo] of Object.entries(OAUTH_PROVIDER_SHORTCUTS) as [OAuthProviderId, string][]) {
    if (!matchesEvent(combo, e)) continue
    // Off the email step only the account's own providers are offered.
    if (step.value !== 'email' && !registeredOAuthProviders.value.includes(provider)) continue
    e.preventDefault()
    onOAuth(provider)
    return
  }
}

onBeforeUnmount(() => {
  if (import.meta.client) document.removeEventListener('keydown', onAuthKeyDown)
  stopWaitingRoom()
})
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="title"
    :description="description"
    :dismissible="!wallMode && step !== 'claim-username'"
    :content="{ style: viewportStyle }"
    :ui="{
      overlay: wallMode ? 'bg-transparent backdrop-blur-none' : undefined,
      content: 'auth-dialog ring-0 shadow-none bg-transparent divide-y-0 w-[calc(100vw-1.5rem)] max-w-md sm:w-[calc(100vw-2rem)]'
    }"
  >
    <template #content>
      <section ref="panel" class="auth-panel modal-glass" :style="{ '--a': visual.accent }">
        <!-- Soft accent glow bleeding from behind the hero glyph. -->
        <span class="glow" aria-hidden="true" />

        <!-- Close (hidden on the non-dismissible pick-a-handle gate). -->
        <button
          v-if="!wallMode && step !== 'claim-username'"
          type="button"
          class="close"
          :aria-label="t('common.close')"
          @click="closeAuth"
        >
          <UIcon name="i-lucide-x" class="size-4" />
        </button>

        <!-- a11y: mirror the visible hero for screen readers. -->
        <h2 class="sr-only">{{ title }}</h2>
        <p class="sr-only">{{ description }}</p>

        <!-- Hero — swaps with the step. -->
        <Transition name="hero" mode="out-in">
          <div :key="step" class="hero" aria-hidden="true">
            <span class="tile" :class="{ 'tile--brand': step === 'email' }">
              <UiNexowMarkIcon v-if="step === 'email'" size="lg" />
              <UIcon v-else :name="visual.icon" class="size-7" />
            </span>
            <h3 class="hero-title">{{ title }}</h3>
            <p class="hero-desc">{{ description }}</p>
          </div>
        </Transition>

        <form class="auth-form flex flex-col gap-3" :aria-busy="busy" :aria-describedby="error ? errorId : undefined" @submit.prevent="onPrimary">
          <!-- Step-specific fields, cross-faded on change. -->
          <Transition name="step" mode="out-in">
            <div :key="step" class="flex flex-col gap-3">
              <!-- Chosen-email pill (sign-in + sign-up). The whole row goes back to
                   the email step so the address stays editable. -->
              <button
                v-if="step === 'password' || step === 'signup'"
                type="button"
                class="auth-change-email group flex min-w-0 items-center gap-2 rounded-xl border border-default bg-elevated/40 px-3 py-2 text-left transition hover:border-primary/40 hover:bg-elevated"
                @click="goBack"
              >
                <UIcon name="i-lucide-mail" class="size-4 shrink-0 text-dimmed" />
                <span class="min-w-0 flex-1 truncate text-sm text-highlighted">{{ email }}</span>
                <span class="shrink-0 text-xs font-medium text-primary">{{ t('account.auth.change') }}</span>
              </button>

              <!-- The same full-width field and explicit primary action work
                   with touch, a software keyboard and a desktop keyboard. -->
              <template v-if="step === 'email'">
                <UFormField :label="t('account.auth.emailLabel')" name="email">
                  <template #label>
                    <span class="auth-email-label">
                      <span>{{ t('account.auth.emailLabel') }}</span>
                      <span v-if="lastUsedAuth === 'email'" class="auth-last-used bg-primary/10 text-primary">
                        {{ t('account.auth.lastUsed') }}
                      </span>
                    </span>
                  </template>
                  <UInput
                    v-model="email"
                    type="email"
                    inputmode="email"
                    autocomplete="email"
                    autocapitalize="none"
                    :spellcheck="false"
                    enterkeyhint="go"
                    autofocus
                    leading-icon="i-lucide-mail"
                    :placeholder="t('account.auth.emailPlaceholder')"
                    :disabled="busy"
                    :aria-invalid="error ? true : undefined"
                    :aria-describedby="error ? errorId : undefined"
                    size="lg"
                    class="w-full"
                    :ui="{ base: 'rounded-xl' }"
                  />
                </UFormField>
              </template>

              <!-- Password (sign in) -->
              <template v-else-if="step === 'password'">
                <UFormField :label="t('account.auth.passwordLabel')" name="password">
                  <AccountPasswordField
                    v-model="password"
                    autocomplete="current-password"
                    autofocus
                    :placeholder="t('account.auth.passwordPlaceholder')"
                  />
                </UFormField>
                <button type="button" class="auth-text-action w-fit text-sm text-primary hover:underline" @click="step = 'reset'">
                  {{ t('account.auth.forgot') }}
                </button>
              </template>

              <!-- Sign up: claim a community @handle, then set + confirm a password. -->
              <template v-else-if="step === 'signup'">
                <UFormField :label="t('account.auth.username.label')" name="username">
                  <AccountUsernameField v-model="username" autofocus @update:status="usernameStatus = $event" />
                </UFormField>
                <UFormField :label="t('account.auth.passwordLabel')" name="password">
                  <AccountPasswordField v-model="password" autocomplete="new-password" />
                </UFormField>
                <UFormField :label="t('account.auth.confirmPasswordLabel')" name="confirmPassword">
                  <AccountPasswordField v-model="confirmPassword" autocomplete="new-password" />
                </UFormField>
              </template>

              <!-- Pick-a-handle gate: signed in but no @handle yet (e.g. a Google
                   sign-up). Non-dismissible; the escape hatch is "sign out" below. -->
              <template v-else-if="step === 'claim-username'">
                <UFormField :label="t('account.auth.username.label')" name="username">
                  <AccountUsernameField v-model="username" autofocus @update:status="usernameStatus = $event" />
                </UFormField>
              </template>

              <!-- Reset password -->
              <template v-else-if="step === 'reset'">
                <UFormField :label="t('account.auth.emailLabel')" name="email">
                  <UInput
                    v-model="email"
                    type="email"
                    inputmode="email"
                    autocomplete="email"
                    autocapitalize="none"
                    :spellcheck="false"
                    enterkeyhint="go"
                    leading-icon="i-lucide-mail"
                    size="md"
                    class="w-full"
                  />
                </UFormField>
              </template>

              <!-- Set new password (recovery) -->
              <template v-else-if="step === 'set-password'">
                <UFormField :label="t('account.auth.newPasswordLabel')" name="password">
                  <AccountPasswordField v-model="password" autocomplete="new-password" autofocus />
                </UFormField>
              </template>

              <!-- Second factor: the six digits that finish the sign-in. -->
              <template v-else-if="step === 'mfa'">
                <UFormField :label="t('account.auth.mfa.codeLabel')" name="totp">
                  <UInput
                    v-model="totp"
                    inputmode="numeric"
                    autocomplete="one-time-code"
                    maxlength="7"
                    enterkeyhint="go"
                    :aria-invalid="error ? true : undefined"
                    :aria-describedby="error ? errorId : undefined"
                    autofocus
                    :placeholder="t('account.mfa.codePlaceholder')"
                    size="md"
                    class="w-full text-center font-mono tracking-[0.4em]"
                  />
                </UFormField>
                <button type="button" class="auth-text-action w-fit text-sm text-primary hover:underline" @click="step = 'mfa-recovery'">
                  {{ t('account.auth.mfa.lost') }}
                </button>
              </template>

              <!-- Lost the authenticator: spend a recovery code to remove it. -->
              <template v-else-if="step === 'mfa-recovery'">
                <UFormField :label="t('account.auth.mfa.recoveryLabel')" name="recoveryCode">
                  <UInput
                    v-model="recoveryCode"
                    autocomplete="off"
                    autocapitalize="characters"
                    :spellcheck="false"
                    enterkeyhint="go"
                    autofocus
                    :placeholder="t('account.auth.mfa.recoveryPlaceholder')"
                    size="md"
                    class="w-full text-center font-mono tracking-widest uppercase"
                  />
                </UFormField>
                <p class="flex items-start gap-1.5 text-xs text-dimmed">
                  <UIcon name="i-lucide-info" class="mt-0.5 size-3 shrink-0" />
                  <span>{{ t('account.auth.mfa.recoveryHint') }}</span>
                </p>
              </template>

              <!-- Check email (post sign-up): waiting room. Echo the address, show
                   the live "waiting for the click" state, offer a resend. The poll
                   signs the user in the moment the link is used. -->
              <template v-else-if="step === 'check-email'">
                <div class="flex min-w-0 items-center gap-2 rounded-xl border border-default bg-elevated/40 px-3 py-2">
                  <UIcon name="i-lucide-mail" class="size-4 shrink-0 text-primary" />
                  <span class="min-w-0 flex-1 truncate text-sm text-highlighted">{{ email }}</span>
                </div>
                <p class="flex items-center justify-center gap-1.5 text-xs" :class="confirmed ? 'text-success' : 'text-muted'">
                  <UIcon
                    :name="confirmed ? 'i-lucide-check-circle' : 'i-lucide-loader-circle'"
                    class="size-3.5 shrink-0"
                    :class="{ 'animate-spin': !confirmed }"
                  />
                  {{ confirmed ? t('account.auth.checkEmailConfirmed') : t('account.auth.checkEmailWaiting') }}
                </p>
                <UButton
                  type="button"
                  color="neutral"
                  variant="soft"
                  block
                  icon="i-lucide-rotate-cw"
                  class="justify-center rounded-xl"
                  :disabled="resendIn > 0"
                  :loading="resendBusy"
                  @click="onResend"
                >
                  {{ resendIn > 0
                    ? t('account.auth.checkEmailResendIn', { s: resendIn })
                    : t('account.auth.checkEmailResend') }}
                </UButton>
              </template>
            </div>
          </Transition>

          <!-- Inline error -->
          <Transition name="step">
            <p v-if="error" :id="errorId" role="alert" class="auth-error flex items-start gap-2 text-sm text-error">
              <UIcon name="i-lucide-triangle-alert" class="mt-px size-3.5 shrink-0" />
              <span>{{ error }}</span>
            </p>
          </Transition>

          <!-- An explicit label remains visible on every device. -->
          <UButton
            v-if="step !== 'google-only'"
            type="submit"
            :label="showPrimaryKbds ? undefined : primaryLabel"
            :icon="showPrimaryKbds ? undefined : visual.action"
            :aria-label="primaryLabel"
            color="primary"
            size="lg"
            block
            class="auth-primary justify-center rounded-xl font-medium"
            :loading="busy"
            :disabled="primaryDisabled || busy"
          >
            <span v-if="showPrimaryKbds" class="flex items-center justify-center gap-2">
              <UIcon v-if="visual.action" :name="visual.action" class="size-4 shrink-0" />
              <span>{{ primaryLabel }}</span>
              <span class="auth-keyboard-hint" aria-hidden="true">
                <UKbd value="meta" size="sm" />
                <UKbd value="enter" size="sm" />
              </span>
            </span>
          </UButton>

          <!-- Gate escape hatch: leave by signing out rather than claiming a handle. -->
          <button
            v-if="step === 'claim-username'"
            type="button"
            class="auth-text-action mx-auto w-fit text-sm text-muted hover:text-highlighted"
            :disabled="busy"
            @click="onSignOutFromGate"
          >
            {{ t('account.auth.username.signOutInstead') }}
          </button>

          <!-- OAuth providers; shown on the email + oauth-only steps, and on the
               password step when the account also has OAuth identities linked. -->
          <template v-if="step === 'email' || step === 'google-only' || (step === 'password' && registeredOAuthProviders.length)">
            <div v-if="step !== 'google-only'" class="flex items-center gap-3 py-0.5">
              <span class="h-px flex-1 bg-default" />
              <span class="text-[11px] uppercase tracking-wide text-dimmed">{{ t('account.auth.or') }}</span>
              <span class="h-px flex-1 bg-default" />
            </div>
            <AccountOAuthProviders
              :enabled="step === 'email' ? undefined : registeredOAuthProviders"
              :loading="busy"
              :loading-provider="oauthBusy"
              @select="onOAuth"
            />
          </template>

          <!-- Back link on branched steps. (Password + signup steps get their own
               "change email" pill above, so they're excluded here.) -->
          <button
            v-if="['reset', 'google-only'].includes(step)"
            type="button"
            class="auth-text-action mx-auto flex w-fit items-center gap-1 text-sm text-muted transition hover:text-highlighted"
            @click="goBack"
          >
            <UIcon name="i-lucide-arrow-left" class="size-3.5" />
            {{ t('account.auth.back') }}
          </button>

          <!-- Back from the recovery step goes to the CODE prompt, not the email
               field: the password has already been accepted and re-entering it
               would be a step backwards for no reason. -->
          <button
            v-if="step === 'mfa-recovery'"
            type="button"
            class="auth-text-action mx-auto flex w-fit items-center gap-1 text-sm text-muted transition hover:text-highlighted"
            @click="step = 'mfa'"
          >
            <UIcon name="i-lucide-arrow-left" class="size-3.5" />
            {{ t('account.auth.mfa.backToCode') }}
          </button>

          <!-- Reassurance at the bottom of account-creation flows. -->
          <p v-if="showReassure" class="auth-reassure flex items-center justify-center gap-1.5 pt-1 text-xs text-dimmed">
            <UIcon name="i-lucide-shield-check" class="size-3.5 shrink-0" />
            <span>{{ t('account.auth.securityHint') }}</span>
          </p>
        </form>
      </section>
    </template>
  </UiModal>
</template>

<style scoped>
/* DialogContent is teleported. The named class keeps these viewport rules local
   to auth while preserving the existing dialog's focus trap and dismissal. */
:global(.auth-dialog) {
  top: calc(var(--auth-viewport-top, 0px) + var(--auth-viewport-height, 100dvh) / 2);
  max-width: min(28rem, calc(100vw - max(12px, env(safe-area-inset-left)) - max(12px, env(safe-area-inset-right))));
  max-height: calc(var(--auth-viewport-height, 100dvh) - max(12px, env(safe-area-inset-top)) - max(12px, env(safe-area-inset-bottom)));
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  scroll-padding-block: 12px;
  border-radius: 20px;
  -webkit-overflow-scrolling: touch;
}

/* Auth card layout — glass surface comes from the shared .modal-glass class. */
.auth-panel {
  position: relative;
  overflow: hidden;
  flex-shrink: 0;
  min-width: 0;
  padding: clamp(20px, 4vw, 30px);
  animation: panel-in 0.4s cubic-bezier(0.2, 0.7, 0.2, 1) both;
}
.auth-form > *, .auth-form :deep([data-slot="root"]) { min-width: 0; }
.auth-primary { min-height: 48px; }
.auth-email-label { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
.auth-last-used { padding: 3px 8px; border-radius: 9999px; font-size: 0.6875rem; font-weight: 500; line-height: 1.35; }
.auth-error, .hero-desc { overflow-wrap: anywhere; }
.auth-keyboard-hint { display: none; align-items: center; gap: 2px; }
.auth-text-action { display: inline-flex; align-items: center; min-height: 44px; max-width: 100%; text-align: center; }
.auth-reassure { text-align: center; line-height: 1.5; }
@media (min-width: 640px) and (hover: hover) and (pointer: fine) {
  .auth-keyboard-hint { display: flex; }
}

/* Accent glow behind the hero glyph — recoloured per step via --a. */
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

.close {
  position: absolute;
  z-index: 2;
  top: 14px;
  right: 14px;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 9999px;
  color: var(--ui-text-dimmed);
  background: transparent;
  border: none;
  transition: color 0.2s, background-color 0.2s;
}
.close:hover {
  color: var(--ui-text-highlighted);
  background: color-mix(in oklch, var(--ui-bg-elevated) 20%, transparent);
}
.close:focus-visible {
  outline: 2px solid var(--a);
  outline-offset: 2px;
}

.hero {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 6px;
  margin-bottom: 20px;
}

/* Accent-tinted icon tile with a gentle float + inner highlight. */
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
  animation: tile-float 4.5s ease-in-out infinite;
}
.tile :deep(svg) {
  filter: drop-shadow(0 0 8px color-mix(in oklch, var(--a) 55%, transparent));
}
.tile--brand {
  color: inherit;
  background: color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent);
  border-color: color-mix(in oklch, var(--ui-border) 82%, transparent);
  box-shadow:
    0 10px 24px -16px color-mix(in oklch, var(--a) 45%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 18%, transparent);
}
.tile--brand :deep(svg) {
  filter: none;
}

.hero-title {
  font-size: 1.05rem;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--ui-text-highlighted);
}
.hero-desc {
  max-width: 22rem;
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--ui-text-muted);
}

@media (max-width: 639px), (hover: none) and (pointer: coarse) {
  .auth-panel {
    padding: 24px 20px 20px;
    border-radius: 20px;
    box-shadow: 0 16px 44px -24px rgb(0 0 0 / 0.35);
  }
  .hero { gap: 8px; margin-bottom: 24px; }
  .hero-title { font-size: 1.25rem; line-height: 1.3; }
  .hero-desc { font-size: 0.875rem; line-height: 1.5; }
  .close { top: 10px; right: 10px; width: 44px; height: 44px; }
  .auth-form :deep(input) { min-height: 48px; font-size: 1rem; }
  .auth-form :deep([data-slot="label"]) { font-size: 0.875rem; line-height: 1.5; }
  .auth-form :deep([data-slot="trailing"] button) { min-width: 44px; min-height: 44px; }
  .auth-change-email { min-height: 48px; }
}

@media (max-height: 540px) {
  .auth-panel { padding-block: 16px; }
  .hero { gap: 4px; margin-bottom: 16px; }
  .tile { width: 40px; height: 40px; margin-bottom: 2px; border-radius: 12px; }
  .hero-title { font-size: 1.0625rem; }
}

/* Entrance + step transitions. */
@keyframes panel-in {
  from { opacity: 0; transform: translateY(12px) scale(0.985); }
  to { opacity: 1; transform: none; }
}
@keyframes tile-float {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-4px); }
}

.hero-enter-active, .hero-leave-active,
.step-enter-active, .step-leave-active {
  transition: opacity 0.26s ease, transform 0.26s cubic-bezier(0.2, 0.7, 0.2, 1);
}
.hero-enter-from, .step-enter-from { opacity: 0; transform: translateY(8px); }
.hero-leave-to, .step-leave-to { opacity: 0; transform: translateY(-8px); }

@media (prefers-reduced-motion: reduce) {
  :global(.auth-dialog) { animation: none !important; }
  .auth-panel, .tile { animation: none !important; }
  .hero-enter-active, .hero-leave-active,
  .step-enter-active, .step-leave-active {
    transition: opacity 0.2s ease;
  }
  .hero-enter-from, .step-enter-from,
  .hero-leave-to, .step-leave-to { transform: none; }
}
</style>
