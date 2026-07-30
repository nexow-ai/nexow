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
  <div class="flex flex-col gap-2.5 rounded-md border border-default p-3">
    <div class="flex items-start gap-2">
      <UIcon name="i-lucide-smartphone" class="mt-0.5 size-4 shrink-0 text-muted" />
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2">
          <p class="text-xs font-medium text-highlighted">{{ t('account.mfa.title') }}</p>
          <UBadge :color="mfa.enrolled.value ? 'success' : 'neutral'" variant="subtle" size="sm">
            {{ mfa.enrolled.value ? t('account.mfa.statusOn') : t('account.mfa.statusOff') }}
          </UBadge>
        </div>
        <p class="mt-0.5 text-[11px] leading-relaxed text-dimmed">{{ t('account.mfa.description') }}</p>
      </div>
    </div>

    <!-- What it does and does not cover, in one line each. -->
    <ul class="flex flex-col gap-1 rounded-md border border-default bg-default/40 p-2.5">
      <li class="flex items-start gap-1.5 text-[11px] text-dimmed">
        <UIcon name="i-lucide-check" class="mt-0.5 size-3 shrink-0 text-success" />
        <span>{{ t('account.mfa.covers.signIn') }}</span>
      </li>
      <li class="flex items-start gap-1.5 text-[11px] text-dimmed">
        <UIcon name="i-lucide-check" class="mt-0.5 size-3 shrink-0 text-success" />
        <span>{{ t('account.mfa.covers.vault') }}</span>
      </li>
      <li class="flex items-start gap-1.5 text-[11px] text-dimmed">
        <UIcon name="i-lucide-minus" class="mt-0.5 size-3 shrink-0 text-dimmed" />
        <span>{{ t('account.mfa.covers.notDevice') }}</span>
      </li>
    </ul>

    <!-- Recovery codes: only meaningful once a factor exists. -->
    <div
      v-if="mfa.enrolled.value"
      class="flex items-center justify-between gap-2 rounded-md border p-2.5"
      :class="recoveryExhausted ? 'border-warning/40 bg-warning/5' : 'border-default bg-default/40'"
    >
      <div class="min-w-0">
        <p class="flex items-center gap-1.5 text-[11px] font-medium text-highlighted">
          <UIcon name="i-lucide-life-buoy" class="size-3 shrink-0" :class="recoveryExhausted ? 'text-warning' : 'text-muted'" />
          {{ t('account.mfa.recovery.title') }}
        </p>
        <p class="text-[11px] text-dimmed">
          {{ recoveryExhausted
            ? t('account.mfa.recovery.none')
            : t('account.mfa.recovery.remaining', { n: recovery.remaining, total: recovery.total }) }}
        </p>
      </div>
      <UButton
        :label="recovery.remaining ? t('account.mfa.recovery.regenerate') : t('account.mfa.recovery.generate')"
        icon="i-lucide-list-restart"
        :color="recoveryExhausted ? 'warning' : 'neutral'"
        variant="subtle"
        size="3xs"
        :loading="generating"
        @click="generateCodes()"
      />
    </div>

    <p v-else class="flex items-start gap-1.5 text-[11px] text-dimmed">
      <UIcon name="i-lucide-info" class="mt-0.5 size-3 shrink-0 text-muted" />
      <span>{{ t('account.mfa.recovery.explainer') }}</span>
    </p>

    <div class="flex flex-wrap items-center gap-1.5">
      <UButton
        v-if="!mfa.enrolled.value"
        :label="t('account.mfa.enable')"
        icon="i-lucide-shield-check"
        color="primary"
        variant="subtle"
        size="xs"
        :disabled="mfa.busy.value"
        @click="enrolOpen = true"
      />
      <UButton
        v-else
        :label="t('account.mfa.disable')"
        icon="i-lucide-shield-off"
        color="error"
        variant="ghost"
        size="xs"
        :disabled="mfa.busy.value"
        @click="disableOpen = true"
      />
    </div>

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
  </div>
</template>
