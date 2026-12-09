<script setup lang="ts">
// Settings → Security card for two-factor authentication.
//
// This card only opens flows and reports state; every code entry happens in
// AccountMfaEnrollDialog so the enrolment, the sign-in challenge and the disable
// confirmation share one keypad and one set of error strings.
//
// The card is deliberately opinionated about recovery codes: enrolment isn't
// presented as finished until a batch exists, and an account with 2FA on but no
// codes left gets a warning rather than a quiet zero. Losing an authenticator with
// no codes is the failure mode that turns "I enabled 2FA" into a support ticket.
import { computed, ref } from 'vue'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const mfa = useMfa()
const security = useSecurityCenter()

const enrolOpen = ref(false)
const disableOpen = ref(false)
const codesOpen = ref(false)
const generatedCodes = ref<string[]>([])
const generating = ref(false)

const recovery = computed(() => security.recovery.value)
/** 2FA is on but there is nothing left to recover with — the state worth shouting
 *  about, because it only becomes visible at the worst possible moment. */
const recoveryExhausted = computed(() => mfa.enrolled.value && recovery.value.remaining === 0)

async function generateCodes(): Promise<void> {
  if (generating.value) return
  generating.value = true
  const { codes, error } = await mfa.generateRecoveryCodes()
  generating.value = false
  if (error || !codes) {
    notify({ level: 'error', title: t('account.mfa.recovery.failed'), description: error })
    return
  }
  generatedCodes.value = codes
  codesOpen.value = true
  await security.refreshRecovery()
}

function onEnrolled(): void {
  notify({ level: 'success', title: t('account.mfa.enabledToast'), force: true })
  // Straight into the codes: an enrolment that stops here is the one people regret.
  void generateCodes()
}

async function confirmDisable(): Promise<void> {
  const { error } = await mfa.disable()
  if (error) {
    notify({ level: 'error', title: t('account.mfa.disableFailed'), description: error })
    return
  }
  await security.refreshRecovery()
  notify({ level: 'warn', title: t('account.mfa.disabledToast'), force: true })
}
</script>

<template>
  <AccountSecurityControl
    icon="i-lucide-smartphone"
    :title="t('account.mfa.title')"
    :summary="t('account.mfa.summary')"
    :active="mfa.enrolled.value"
    :status="mfa.enrolled.value
      ? { label: t('account.mfa.statusOn'), color: 'success' }
      : { label: t('account.mfa.statusOff'), color: 'neutral' }"
  >
    <template #actions>
      <UButton
        v-if="!mfa.enrolled.value"
        :label="t('account.mfa.enable')"
        icon="i-lucide-shield-check"
        color="primary"
        size="sm"
        :disabled="mfa.busy.value"
        @click="enrolOpen = true"
      />
      <UButton
        v-else
        :label="t('account.mfa.disable')"
        icon="i-lucide-shield-off"
        color="error"
        variant="ghost"
        size="sm"
        :disabled="mfa.busy.value"
        @click="disableOpen = true"
      />
    </template>

    <!-- Recovery codes: only meaningful once a factor exists, and the one piece of
         live state here worth keeping in view (an exhausted set is a lock-out). -->
    <div
      v-if="mfa.enrolled.value"
      class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border px-3 py-2.5"
      :class="recoveryExhausted ? 'border-warning/40 bg-warning/5' : 'border-default bg-default/40'"
    >
      <div class="flex min-w-0 flex-1 basis-56 items-start gap-2">
        <UIcon
          name="i-lucide-life-buoy"
          class="mt-0.5 size-4 shrink-0"
          :class="recoveryExhausted ? 'text-warning' : 'text-muted'"
        />
        <div class="min-w-0">
          <p class="text-sm font-medium text-highlighted">{{ t('account.mfa.recovery.title') }}</p>
          <p class="text-xs text-muted">
            {{ recoveryExhausted
              ? t('account.mfa.recovery.none')
              : t('account.mfa.recovery.remaining', { n: recovery.remaining, total: recovery.total }) }}
          </p>
        </div>
      </div>
      <UButton
        :label="recovery.remaining ? t('account.mfa.recovery.regenerate') : t('account.mfa.recovery.generate')"
        icon="i-lucide-list-restart"
        :color="recoveryExhausted ? 'warning' : 'neutral'"
        variant="subtle"
        size="xs"
        :loading="generating"
        @click="generateCodes()"
      />
    </div>

    <template #details>
      <p>{{ t('account.mfa.description') }}</p>
      <!-- What it does and does not cover, in one line each. -->
      <ul class="flex flex-col gap-1">
        <li class="flex items-start gap-1.5">
          <UIcon name="i-lucide-check" class="mt-0.5 size-3.5 shrink-0 text-success" />
          <span>{{ t('account.mfa.covers.signIn') }}</span>
        </li>
        <li class="flex items-start gap-1.5">
          <UIcon name="i-lucide-check" class="mt-0.5 size-3.5 shrink-0 text-success" />
          <span>{{ t('account.mfa.covers.vault') }}</span>
        </li>
        <li class="flex items-start gap-1.5">
          <UIcon name="i-lucide-minus" class="mt-0.5 size-3.5 shrink-0 text-dimmed" />
          <span>{{ t('account.mfa.covers.notDevice') }}</span>
        </li>
      </ul>
      <p v-if="!mfa.enrolled.value" class="flex items-start gap-1.5">
        <UIcon name="i-lucide-life-buoy" class="mt-0.5 size-3.5 shrink-0" />
        <span>{{ t('account.mfa.recovery.explainer') }}</span>
      </p>
    </template>

    <AccountMfaEnrollDialog v-model:open="enrolOpen" @done="onEnrolled" />

    <UiConfirmModal
      v-model:open="disableOpen"
      :title="t('account.mfa.disableTitle')"
      :description="t('account.mfa.disableBody')"
      :confirm-label="t('account.mfa.disableConfirm')"
      confirm-color="error"
      confirm-icon="i-lucide-shield-off"
      @confirm="confirmDisable()"
    />

    <AccountRecoveryCodesDialog v-model:open="codesOpen" :codes="generatedCodes" />
  </AccountSecurityControl>
</template>
