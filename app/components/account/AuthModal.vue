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
import { useUsernameAvailability, useUsernameFeedback, checkUsernameFormat, normalizeUsername } from '~/composables/account/useUsername'

const { t } = useI18n()
const { open, step, presetEmail, closeAuth } = useAuthModal()
const auth = useAuth()

const email = ref('')
const username = ref('')
const password = ref('')
const confirmPassword = ref('')
const busy = ref(false)
const error = ref<string | null>(null)

// Live "@handle is available / taken" state, driven by the username field.
const { status: usernameStatus } = useUsernameAvailability(username)

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MIN_PASSWORD = 8

// Reset transient fields whenever the modal opens, seeding the email if provided.
watch(open, (isOpen) => {
  if (!isOpen) return
  email.value = presetEmail.value || ''
  username.value = ''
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

async function onSignUp() {
  const uname = normalizeUsername(username.value)
  const fmt = checkUsernameFormat(uname)
  if (fmt !== 'ok') {
    error.value = t(fmt === 'empty' ? 'account.auth.username.required' : `account.auth.username.invalid.${fmt}`)
    return
  }
  if (usernameStatus.value.state === 'taken') {
    error.value = t('account.auth.username.taken')
    return
  }
  // 'checking' / 'error' — make them wait for a definitive answer.
  if (usernameStatus.value.state !== 'available') {
    error.value = t('account.auth.username.checkFirst')
    return
  }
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
  const { error: err, needsConfirmation } = await auth.signUp(email.value, password.value, uname)
  busy.value = false
  if (err) { error.value = err; return }
  if (needsConfirmation) {
    step.value = 'check-email'
  } else {
    notify({ level: 'success', title: t('account.auth.accountCreated') })
    closeAuth()
  }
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
    case 'reset': return t('account.auth.sendReset')
    case 'set-password': return t('account.auth.updatePassword')
    case 'check-email': return t('account.auth.done')
    default: return ''
  }
})

// Hold "Create account" until we have a definitely-free handle.
const primaryDisabled = computed(() => step.value === 'signup' && usernameStatus.value.state !== 'available')

// Presentational bits for the @handle field (shared with the profile editor).
const {
  message: usernameMessage,
  toneClass: usernameToneClass,
  color: usernameColor,
  icon: usernameIcon
} = useUsernameFeedback(usernameStatus)
</script>

<template>
  <UModal v-model:open="open" :title="title" :description="description">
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
            <UInput
              :model-value="username"
              autocomplete="username"
              autocapitalize="none"
              spellcheck="false"
              autofocus
              :placeholder="$t('account.auth.username.placeholder')"
              :color="usernameColor"
              :highlight="usernameStatus.state === 'taken' || usernameStatus.state === 'invalid'"
              size="md"
              class="w-full"
              @update:model-value="username = String($event).toLowerCase()"
            >
              <template #leading>
                <span class="text-sm text-dimmed">@</span>
              </template>
              <template #trailing>
                <UIcon v-if="usernameIcon" :name="usernameIcon.name" :class="usernameIcon.class" />
              </template>
            </UInput>
            <p class="mt-1 text-xs" :class="usernameToneClass">{{ usernameMessage.text }}</p>
          </UFormField>
          <UFormField :label="$t('account.auth.passwordLabel')" name="password">
            <UInput v-model="password" type="password" autocomplete="new-password" size="md" class="w-full" />
          </UFormField>
          <UFormField :label="$t('account.auth.confirmPasswordLabel')" name="confirmPassword">
            <UInput v-model="confirmPassword" type="password" autocomplete="new-password" size="md" class="w-full" />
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
