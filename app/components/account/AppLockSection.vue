<script setup lang="ts">
// Settings → Security card for App Lock: the 4-digit PIN glass that PIN-wraps
// the device vault key. This card only opens the flows — all PIN entry happens
// in AccountAppLockPinDialog so every entry surface shares one keypad and one
// attempt throttle.
import { computed, ref } from 'vue'
import { AUTO_LOCK_CHOICES } from '~/utils/security/appLock'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const appLock = useAppLock()
const { kbdsFor } = useShortcutConfig()

const dialogOpen = ref(false)
const dialogMode = ref<'enable' | 'change' | 'disable'>('enable')

const autoLockItems = computed(() =>
  AUTO_LOCK_CHOICES.map((ms) => ({
    value: ms,
    label: ms === 0 ? t('account.appLock.autoLock.never') : t('account.appLock.autoLock.after', { m: ms / 60_000 })
  }))
)

const autoLock = computed({
  get: () => appLock.autoLockMs.value,
  set: (ms: number) => void appLock.setAutoLock(ms)
})

function openDialog(mode: 'enable' | 'change' | 'disable'): void {
  dialogMode.value = mode
  dialogOpen.value = true
}

function onDone(): void {
  const key =
    dialogMode.value === 'enable' ? 'enabledToast' : dialogMode.value === 'change' ? 'changedToast' : 'disabledToast'
  notify({ level: 'success', title: t(`account.appLock.${key}`), force: true })
}

async function lockNow(): Promise<void> {
  await appLock.lockNow()
}
</script>

<template>
  <AccountSecurityControl
    icon="i-lucide-lock-keyhole"
    :title="t('account.appLock.title')"
    :summary="t('account.appLock.summary')"
    :active="appLock.enabled.value"
    :status="appLock.enabled.value
      ? { label: t('account.appLock.statusOn'), color: 'success' }
      : { label: t('account.appLock.statusOff'), color: 'neutral' }"
  >
    <template #actions>
      <UButton
        v-if="!appLock.enabled.value"
        :label="t('account.appLock.enable')"
        icon="i-lucide-lock-keyhole"
        color="primary"
        size="sm"
        :disabled="appLock.status.value === 'unknown' || appLock.busy.value"
        @click="openDialog('enable')"
      />
      <template v-else>
        <UTooltip :text="t('account.appLock.lockNow')" :kbds="kbdsFor('lock-app')">
          <UButton
            :label="t('account.appLock.lockNow')"
            icon="i-lucide-lock"
            color="neutral"
            variant="subtle"
            size="sm"
            :disabled="appLock.busy.value"
            @click="lockNow()"
          />
        </UTooltip>
        <UButton
          :label="t('account.appLock.changePin')"
          icon="i-lucide-key-round"
          color="neutral"
          variant="subtle"
          size="sm"
          :disabled="appLock.busy.value"
          @click="openDialog('change')"
        />
        <UButton
          :label="t('account.appLock.disable')"
          icon="i-lucide-lock-open"
          color="error"
          variant="ghost"
          size="sm"
          :disabled="appLock.busy.value"
          @click="openDialog('disable')"
        />
      </template>
    </template>

    <!-- The trade-off people must accept BEFORE choosing four digits they might
         forget — so it stays in view until the lock is on, not in the fold. -->
    <p v-if="!appLock.enabled.value" class="flex items-start gap-2 text-xs text-muted">
      <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-3.5 shrink-0 text-warning" />
      <span>{{ t('account.appLock.forgetWarning') }}</span>
    </p>

    <!-- Auto-lock: the case the lock actually exists for (a walked-away device). -->
    <div
      v-if="appLock.enabled.value"
      class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border border-default bg-default/40 px-3 py-2.5"
    >
      <div class="min-w-0 flex-1 basis-48">
        <p class="text-sm font-medium text-highlighted">{{ t('account.appLock.autoLock.label') }}</p>
        <p class="text-xs text-muted">{{ t('account.appLock.autoLock.hint') }}</p>
      </div>
      <USelect
        v-model="autoLock"
        :items="autoLockItems"
        size="sm"
        class="w-36 shrink-0"
        :disabled="appLock.busy.value"
      />
    </div>

    <template #details>
      <p>{{ t('account.appLock.description') }}</p>
      <!-- What the PIN actually is. Four digits sounds like a screen saver, so the
           card says outright that it is a KEY: while locked, the secrets on this
           device are ciphertext with nothing on disk that can open them. -->
      <ol class="flex flex-col gap-1.5">
        <li v-for="n in 3" :key="n" class="flex items-start gap-2">
          <span class="mt-px grid size-4 shrink-0 place-items-center rounded-full bg-elevated text-[10px] font-semibold text-muted">
            {{ n }}
          </span>
          <span>{{ t(`account.appLock.how.step${n}`) }}</span>
        </li>
      </ol>
      <!-- And what it is not: the PIN is not an account password. -->
      <p class="flex items-start gap-1.5">
        <UIcon name="i-lucide-minus" class="mt-0.5 size-3.5 shrink-0 text-dimmed" />
        <span>{{ t('account.appLock.scope') }}</span>
      </p>
      <p v-if="appLock.enabled.value" class="flex items-start gap-1.5">
        <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-3.5 shrink-0 text-warning" />
        <span>{{ t('account.appLock.forgetWarning') }}</span>
      </p>
      <p class="flex items-start gap-1.5">
        <UIcon name="i-lucide-timer" class="mt-0.5 size-3.5 shrink-0" />
        <span>{{ t('account.appLock.throttle') }}</span>
      </p>
    </template>

    <AccountAppLockPinDialog v-model:open="dialogOpen" :mode="dialogMode" @done="onDone" />
  </AccountSecurityControl>
</template>
