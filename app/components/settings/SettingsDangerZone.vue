<script setup lang="ts">
// Settings → General → Danger zone: delete the account for real.
//
// The dialog is a small state machine around POST /api/account/delete:
//
//   confirm  explain what goes, type DELETE / @username.
//   reauth   the server wants a recent sign-in: the password again, or — for an
//            OAuth-only account — a round trip through the provider, after which
//            the intent flag reopens this dialog.
//   stepUp   the server wants the second factor: the six digits, in place.
//
// Each of the last two retries the deletion as soon as it succeeds, with the
// confirmation already typed. On success the device is cleaned
// (signOutAfterDeletion) and the browser lands on the public deletion page, which
// confirms it. Nothing here decides who may delete: the server does.

import { signOutAfterDeletion } from '~/accounts/logout'
import type { OAuthProviderId } from '~/composables/account/useLastOAuthProvider'
import {
  ACCOUNT_DELETION_WORD,
  deletionConfirmationMatches,
  requestAccountDeletion,
  setDeleteAccountIntent,
  takeDeleteAccountIntent
} from '~/composables/account/useAccountDeletion'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const mfa = useMfa()

const open = ref(false)
const phase = ref<'confirm' | 'reauth' | 'stepUp'>('confirm')
const typed = ref('')
const password = ref('')
const code = ref('')
const busy = ref(false)
const error = ref<string | null>(null)

const username = computed(() => auth.profile?.value?.username ?? null)
const handle = computed(() => (username.value ? `@${username.value}` : null))
const canConfirm = computed(() => deletionConfirmationMatches(typed.value, username.value))
const hasPassword = computed(() => auth.hasPassword?.value ?? false)
const oauthProvider = computed<OAuthProviderId | null>(() => {
  const list = auth.providers?.value ?? []
  return (list.find((p) => p === 'google' || p === 'apple' || p === 'github') as OAuthProviderId | undefined) ?? null
})
const providerLabel = computed(() => {
  const p = oauthProvider.value ?? ''
  return p.charAt(0).toUpperCase() + p.slice(1)
})

function openDialog() {
  phase.value = 'confirm'
  typed.value = ''
  password.value = ''
  code.value = ''
  error.value = null
  open.value = true
}

// Arrived from the public deletion page, or back from an OAuth re-sign-in.
onMounted(() => {
  if (takeDeleteAccountIntent()) openDialog()
})

async function attempt() {
  busy.value = true
  error.value = null
  try {
    const outcome = await requestAccountDeletion(typed.value.trim())
    if (outcome.ok) {
      await signOutAfterDeletion(auth.userId?.value ?? null)
      return
    }
    switch (outcome.reason) {
      case 'reauth':
        phase.value = 'reauth'
        break
      case 'stepUp':
        phase.value = 'stepUp'
        break
      case 'confirm':
        phase.value = 'confirm'
        error.value = t('account.deletion.errorConfirm')
        break
      case 'auth':
        error.value = t('account.deletion.errorAuth')
        break
      case 'network':
        error.value = t('account.deletion.errorNetwork')
        break
      default:
        error.value = outcome.step === 'billing' ? t('account.deletion.errorBilling') : t('account.deletion.errorServer')
    }
  } finally {
    busy.value = false
  }
}

async function reauthWithPassword() {
  const email = auth.email?.value
  if (!email || !password.value) return
  busy.value = true
  error.value = null
  const res = await auth.signInWithPassword(email, password.value)
  password.value = ''
  busy.value = false
  if (res.error) {
    error.value = res.error
    return
  }
  await attempt()
}

async function reauthWithProvider() {
  const provider = oauthProvider.value
  if (!provider) return
  // The provider sends the browser away; the flag brings this dialog back.
  setDeleteAccountIntent()
  busy.value = true
  const res = await auth.signInWithOAuth(provider)
  if (res.error) {
    busy.value = false
    error.value = res.error
  }
}

async function verifyCode() {
  const digits = code.value.trim()
  if (!/^\d{6}$/.test(digits)) return
  busy.value = true
  error.value = null
  const res = await mfa.verifySignIn(digits)
  code.value = ''
  busy.value = false
  if (res.error) {
    error.value = res.error
    return
  }
  await attempt()
}
</script>

<template>
  <section class="flex flex-col gap-2" data-testid="settings-danger-zone">
    <h3 class="settings-heading !text-error">
      <UIcon name="i-lucide-triangle-alert" class="size-4" />
      {{ t('account.deletion.dangerTitle') }}
    </h3>
    <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-error/30 bg-error/5 px-4 py-3">
      <p class="min-w-0 flex-1 basis-56 text-sm text-muted">{{ t('account.deletion.dangerHint') }}</p>
      <UButton
        :label="t('account.deletion.action')"
        icon="i-lucide-trash-2"
        size="sm"
        color="error"
        variant="soft"
        class="shrink-0"
        @click="openDialog"
      />
    </div>

    <UiModal
      v-model:open="open"
      :dismissible="!busy"
      :title="phase === 'stepUp'
        ? t('account.deletion.stepUpTitle')
        : phase === 'reauth'
          ? t('account.deletion.reauthTitle')
          : t('account.deletion.modalTitle')"
    >
      <template #body>
        <!-- 1. What goes, and the typed confirmation -->
        <div v-if="phase === 'confirm'" class="flex flex-col gap-3 text-sm">
          <p class="text-muted">{{ t('account.deletion.modalDescription') }}</p>
          <ul class="flex list-disc flex-col gap-1 pl-5 text-highlighted">
            <li>{{ t('account.deletion.whatData') }}</li>
            <li>{{ t('account.deletion.whatWorkspace') }}</li>
            <li>{{ t('account.deletion.whatBilling') }}</li>
            <li>{{ t('account.deletion.whatWallet') }}</li>
          </ul>
          <p class="text-xs text-dimmed">{{ t('account.deletion.kept') }}</p>
          <label class="text-xs font-medium text-muted" for="delete-account-confirm">
            {{ handle
              ? t('account.deletion.typeLabel', { word: ACCOUNT_DELETION_WORD, handle })
              : t('account.deletion.typeLabelNoHandle', { word: ACCOUNT_DELETION_WORD }) }}
          </label>
          <UInput
            id="delete-account-confirm"
            v-model="typed"
            autocomplete="off"
            :placeholder="ACCOUNT_DELETION_WORD"
            class="w-full font-mono"
            @keydown.enter="canConfirm && !busy && attempt()"
          />
        </div>

        <!-- 2. A recent sign-in -->
        <div v-else-if="phase === 'reauth'" class="flex flex-col gap-3 text-sm">
          <template v-if="hasPassword">
            <p class="text-muted">{{ t('account.deletion.reauthPassword') }}</p>
            <label class="text-xs font-medium text-muted" for="delete-account-password">
              {{ t('account.deletion.passwordLabel') }}
            </label>
            <UInput
              id="delete-account-password"
              v-model="password"
              type="password"
              autocomplete="current-password"
              class="w-full"
              @keydown.enter="reauthWithPassword()"
            />
          </template>
          <p v-else-if="oauthProvider" class="text-muted">
            {{ t('account.deletion.reauthOAuth', { provider: providerLabel }) }}
          </p>
        </div>

        <!-- 3. The second factor -->
        <div v-else class="flex flex-col gap-3 text-sm">
          <p class="text-muted">{{ t('account.deletion.stepUpBody') }}</p>
          <label class="text-xs font-medium text-muted" for="delete-account-code">
            {{ t('account.deletion.codeLabel') }}
          </label>
          <UInput
            id="delete-account-code"
            v-model="code"
            inputmode="numeric"
            autocomplete="one-time-code"
            maxlength="6"
            class="w-full font-mono tracking-widest"
            @keydown.enter="verifyCode()"
          />
        </div>

        <p v-if="error" class="mt-3 flex items-start gap-1 text-xs text-error" role="alert">
          <UIcon name="i-lucide-circle-x" class="mt-px size-3.5 shrink-0" />
          <span>{{ error }}</span>
        </p>
      </template>

      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            :label="t('account.deletion.cancel')"
            color="neutral"
            variant="soft"
            :disabled="busy"
            @click="open = false"
          />
          <UButton
            v-if="phase === 'confirm'"
            :label="t('account.deletion.confirm')"
            color="error"
            icon="i-lucide-trash-2"
            :loading="busy"
            :disabled="!canConfirm"
            data-testid="delete-account-confirm"
            @click="attempt()"
          />
          <UButton
            v-else-if="phase === 'reauth' && hasPassword"
            :label="t('account.deletion.continue')"
            color="error"
            :loading="busy"
            :disabled="!password"
            @click="reauthWithPassword()"
          />
          <UButton
            v-else-if="phase === 'reauth' && oauthProvider"
            :label="t('account.deletion.reauthOAuthAction', { provider: providerLabel })"
            color="error"
            :loading="busy"
            @click="reauthWithProvider()"
          />
          <UButton
            v-else-if="phase === 'stepUp'"
            :label="t('account.deletion.continue')"
            color="error"
            :loading="busy"
            :disabled="code.trim().length !== 6"
            @click="verifyCode()"
          />
        </div>
      </template>
    </UiModal>
  </section>
</template>
