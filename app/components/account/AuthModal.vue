<script setup lang="ts">
// Email-first auth modal. One email field decides the path:
//   email → Continue → checkEmail →
//     registered with a password → 'password' (sign in)
//     registered only via Google  → 'google-only'
//     not registered              → 'signup' (create, double-confirm password)
// Plus: Google OAuth (login == signup), password reset, post-signup confirm-email
// notice, and the password-recovery "set new password" step (opened by the auth
// plugin on the ?mode=reset deep link).
//
// Open-state + initial step come from useAuthModal() so any surface can pop it;
// the actions live in useAuth().
import { notify } from '~/utils/notify'
import { checkUsernameFormat, normalizeUsername, suggestUsername, type UsernameStatus } from '~/composables/account/useUsername'

const { t } = useI18n()
const { open, step, presetEmail, closeAuth } = useAuthModal()
const auth = useAuth()

const email = ref('')
const username = ref('')
const password = ref('')
const confirmPassword = ref('')
const busy = ref(false)
const error = ref<string | null>(null)

// Live "@handle is available / taken" state, reported up by the UsernameField child.
const usernameStatus = ref<UsernameStatus>({ state: 'idle' })

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MIN_PASSWORD = 8

// Reset transient fields whenever the modal opens, seeding the email if provided.
watch(open, (isOpen) => {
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
  error.value = null
  busy.value = false
})
// Clear the error line on any step change.
watch(step, () => { error.value = null })

const title = computed(() => t(`account.auth.${step.value === 'google-only' ? 'googleOnlyTitle' : `${camel(step.value)}Title`}`))
const description = computed(() =>
  step.value === 'check-email'
    ? t('account.auth.checkEmailDescription', { email: email.value })
    : t(`account.auth.${step.value === 'google-only' ? 'googleOnlyDescription' : `${camel(step.value)}Description`}`)
)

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
  busy.value = true
  error.value = null
  try {
    const { exists, providers } = await auth.checkEmail(value)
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
  notify({ level: 'success', title: t('account.auth.welcome') })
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
    notify({ level: 'success', title: t('account.auth.accountCreated') })
    closeAuth()
  }
}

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

async function onGoogle() {
  busy.value = true
  error.value = null
  const { error: err } = await auth.signInWithGoogle()
  // On success the browser navigates away; only reachable on error.
  busy.value = false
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
    default: return ''
  }
})

// Steps that carry the @handle field. On these the primary button waits for a
// definitely-free handle before it enables.
const needsUsername = computed(() => step.value === 'signup' || step.value === 'claim-username')
const primaryDisabled = computed(() => needsUsername.value && usernameStatus.value.state !== 'available')
</script>

<template>
  <UModal
    v-model:open="open"
    :title="title"
    :description="description"
    :dismissible="step !== 'claim-username'"
    :close="step !== 'claim-username'"
  >
    <template #body>
      <form class="flex flex-col gap-3" @submit.prevent="onPrimary">
        <!-- Chosen-email pill (sign-in + sign-up). The whole row goes back to the
             email step so the address stays editable. -->
        <button
          v-if="step === 'password' || step === 'signup'"
          type="button"
          class="flex items-center gap-2 rounded-lg border border-default px-3 py-2 text-left transition hover:bg-elevated"
          @click="goBack"
        >
          <UIcon name="i-lucide-mail" class="size-4 shrink-0 text-dimmed" />
          <span class="min-w-0 flex-1 truncate text-sm text-highlighted">{{ email }}</span>
          <span class="shrink-0 text-xs font-medium text-primary">{{ $t('account.auth.change') }}</span>
        </button>

        <!-- Email step -->
        <template v-if="step === 'email'">
          <UFormField :label="$t('account.auth.emailLabel')" name="email">
            <UInput
              v-model="email"
              type="email"
              autocomplete="email"
              autofocus
              :placeholder="$t('account.auth.emailPlaceholder')"
              size="md"
              class="w-full"
            />
          </UFormField>
        </template>

        <!-- Password (sign in) -->
        <template v-else-if="step === 'password'">
          <UFormField :label="$t('account.auth.passwordLabel')" name="password">
            <UInput
              v-model="password"
              type="password"
              autocomplete="current-password"
              autofocus
              :placeholder="$t('account.auth.passwordPlaceholder')"
              size="md"
              class="w-full"
            />
          </UFormField>
          <button type="button" class="w-fit text-xs text-primary hover:underline" @click="step = 'reset'">
            {{ $t('account.auth.forgot') }}
          </button>
        </template>

        <!-- Sign up: claim a community @handle, then set + confirm a password. -->
        <template v-else-if="step === 'signup'">
          <UFormField :label="$t('account.auth.username.label')" name="username">
            <AccountUsernameField v-model="username" autofocus @update:status="usernameStatus = $event" />
          </UFormField>
          <UFormField :label="$t('account.auth.passwordLabel')" name="password">
            <UInput v-model="password" type="password" autocomplete="new-password" size="md" class="w-full" />
          </UFormField>
          <UFormField :label="$t('account.auth.confirmPasswordLabel')" name="confirmPassword">
            <UInput v-model="confirmPassword" type="password" autocomplete="new-password" size="md" class="w-full" />
          </UFormField>
        </template>

        <!-- Pick-a-handle gate: signed in but no @handle yet (e.g. a Google
             sign-up). Non-dismissible; the escape hatch is "sign out" below. -->
        <template v-else-if="step === 'claim-username'">
          <UFormField :label="$t('account.auth.username.label')" name="username">
            <AccountUsernameField v-model="username" autofocus @update:status="usernameStatus = $event" />
          </UFormField>
        </template>

        <!-- Reset password -->
        <template v-else-if="step === 'reset'">
          <UFormField :label="$t('account.auth.emailLabel')" name="email">
            <UInput v-model="email" type="email" autocomplete="email" size="md" class="w-full" />
          </UFormField>
        </template>

        <!-- Set new password (recovery) -->
        <template v-else-if="step === 'set-password'">
          <UFormField :label="$t('account.auth.newPasswordLabel')" name="password">
            <UInput v-model="password" type="password" autocomplete="new-password" autofocus size="md" class="w-full" />
          </UFormField>
        </template>

        <!-- Check email (post sign-up) -->
        <template v-else-if="step === 'check-email'">
          <div class="flex flex-col items-center gap-2 py-2 text-center">
            <UIcon name="i-lucide-mail-check" class="size-8 text-primary" />
          </div>
        </template>

        <!-- Inline error -->
        <p v-if="error" class="text-xs text-error">{{ error }}</p>

        <!-- Primary action -->
        <UButton
          v-if="step !== 'google-only'"
          type="submit"
          :label="primaryLabel"
          color="primary"
          size="md"
          block
          :loading="busy"
          :disabled="primaryDisabled"
        />

        <!-- Gate escape hatch: leave by signing out rather than claiming a handle. -->
        <button
          v-if="step === 'claim-username'"
          type="button"
          class="mx-auto w-fit text-xs text-muted hover:text-highlighted"
          :disabled="busy"
          @click="onSignOutFromGate"
        >
          {{ $t('account.auth.username.signOutInstead') }}
        </button>

        <!-- Google (login == signup); shown on the email + google-only steps -->
        <template v-if="step === 'email' || step === 'google-only'">
          <div v-if="step === 'email'" class="flex items-center gap-2 py-0.5">
            <span class="h-px flex-1 bg-default" />
            <span class="text-[11px] uppercase text-dimmed">{{ $t('account.auth.or') }}</span>
            <span class="h-px flex-1 bg-default" />
          </div>
          <UButton
            :label="$t('account.auth.google')"
            icon="i-simple-icons-google"
            color="neutral"
            variant="subtle"
            size="md"
            block
            :loading="busy"
            @click="onGoogle"
          />
        </template>

        <!-- Back link on branched steps. (Password + signup steps get their own
             "change email" pill above, so they're excluded here.) -->
        <button
          v-if="['reset', 'google-only'].includes(step)"
          type="button"
          class="mx-auto w-fit text-xs text-muted hover:text-highlighted"
          @click="goBack"
        >
          {{ $t('account.auth.back') }}
        </button>
      </form>
    </template>
  </UModal>
</template>
