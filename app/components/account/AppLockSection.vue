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
  <div class="flex flex-col gap-2.5 rounded-md border border-default p-3">
    <div class="flex items-start gap-2">
      <UIcon name="i-lucide-lock-keyhole" class="mt-0.5 size-4 shrink-0 text-muted" />
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2">
          <p class="text-xs font-medium text-highlighted">{{ t('account.appLock.title') }}</p>
          <UBadge :color="appLock.enabled.value ? 'success' : 'neutral'" variant="subtle" size="sm">
            {{ appLock.enabled.value ? t('account.appLock.statusOn') : t('account.appLock.statusOff') }}
          </UBadge>
        </div>
        <p class="mt-0.5 text-[11px] leading-relaxed text-dimmed">{{ t('account.appLock.description') }}</p>
      </div>
    </div>

    <!-- What the PIN actually is. Four digits sounds like a screen saver, so the
         card says outright that it is a KEY: while locked, the secrets on this
         device are ciphertext with nothing on disk that can open them. Without
         that sentence people either dismiss the feature or over-trust it. -->
    <ol class="flex flex-col gap-1.5 rounded-md border border-default bg-default/40 p-2.5">
      <li v-for="n in 3" :key="n" class="flex items-start gap-2 text-[11px] leading-relaxed text-dimmed">
        <span class="mt-px grid size-4 shrink-0 place-items-center rounded-full bg-elevated text-[9px] font-semibold text-muted">
          {{ n }}
        </span>
        <span>{{ t(`account.appLock.how.step${n}`) }}</span>
      </li>
    </ol>

    <!-- And what it is not. Both lines matter: the first stops someone treating the
         PIN as an account password, the second is the trade-off they must accept
         BEFORE choosing four digits they might forget. -->
    <p class="flex items-start gap-1.5 text-[11px] text-dimmed">
      <UIcon name="i-lucide-minus" class="mt-0.5 size-3 shrink-0 text-dimmed" />
      <span>{{ t('account.appLock.scope') }}</span>
    </p>
    <p class="flex items-start gap-1.5 text-[11px] text-dimmed">
      <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-3 shrink-0 text-warning" />
      <span>{{ t('account.appLock.forgetWarning') }}</span>
    </p>
    <p class="flex items-start gap-1.5 text-[11px] text-dimmed">
      <UIcon name="i-lucide-timer" class="mt-0.5 size-3 shrink-0 text-muted" />
      <span>{{ t('account.appLock.throttle') }}</span>
    </p>

    <!-- Auto-lock: the case the lock actually exists for (a walked-away device). -->
    <div v-if="appLock.enabled.value" class="flex items-center justify-between gap-2">
      <div class="min-w-0">
        <p class="text-[11px] font-medium text-highlighted">{{ t('account.appLock.autoLock.label') }}</p>
        <p class="text-[11px] text-dimmed">{{ t('account.appLock.autoLock.hint') }}</p>
      </div>
      <USelect
        v-model="autoLock"
        :items="autoLockItems"
        size="xs"
        class="w-32 shrink-0"
        :disabled="appLock.busy.value"
      />
    </div>

    <div class="flex flex-wrap items-center gap-1.5">
      <UButton
        v-if="!appLock.enabled.value"
        :label="t('account.appLock.enable')"
        icon="i-lucide-lock-keyhole"
        color="primary"
        variant="subtle"
        size="xs"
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
            size="xs"
            :disabled="appLock.busy.value"
            @click="lockNow()"
          />
        </UTooltip>
        <UButton
          :label="t('account.appLock.changePin')"
          icon="i-lucide-key-round"
          color="neutral"
          variant="subtle"
          size="xs"
          :disabled="appLock.busy.value"
          @click="openDialog('change')"
        />
        <UButton
          :label="t('account.appLock.disable')"
          icon="i-lucide-lock-open"
          color="error"
          variant="ghost"
          size="xs"
          :disabled="appLock.busy.value"
          @click="openDialog('disable')"
        />
      </template>
    </div>

    <AccountAppLockPinDialog v-model:open="dialogOpen" :mode="dialogMode" @done="onDone" />
  </div>
</template>
