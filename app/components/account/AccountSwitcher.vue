<script setup lang="ts">
// On-device account switcher: list stored accounts, switch silently, add another,
// or remove one from this device. Shown in AccountPanel and optionally in the
// header quick-switch popover.
import { notify } from '~/utils/notify'

const { t } = useI18n()
const auth = useAuth()
const {
  accounts,
  activeId,
  switchTo,
  beginAddAccount,
  removeAccount,
  labelFor
} = useAccounts()

const removeOpen = ref(false)
const removeTarget = ref<string | null>(null)
const busy = ref(false)

const currentId = computed(() => auth.userId.value ?? activeId.value)

function accountLabel(a: (typeof accounts.value)[number]): string {
  if (a.username) return `@${a.username}`
  return a.displayName || a.email || t('account.switcher.unnamed')
}

function isActive(userId: string): boolean {
  return userId === currentId.value
}

async function onSwitch(userId: string) {
  if (isActive(userId) || busy.value) return
  busy.value = true
  try {
    await switchTo(userId)
  } finally {
    busy.value = false
  }
}

async function onAdd() {
  if (busy.value) return
  busy.value = true
  try {
    await beginAddAccount()
  } finally {
    busy.value = false
  }
}

function requestRemove(userId: string) {
  removeTarget.value = userId
  removeOpen.value = true
}

async function confirmRemove() {
  const id = removeTarget.value
  if (!id || busy.value) return
  busy.value = true
  try {
    await removeAccount(id)
    removeOpen.value = false
    removeTarget.value = null
    notify({ level: 'success', title: t('account.switcher.removed') })
  } catch (e) {
    notify({
      level: 'error',
      title: t('account.switcher.removeFailed'),
      description: e instanceof Error ? e.message : String(e)
    })
  } finally {
    busy.value = false
  }
}

const removeLabel = computed(() => {
  const id = removeTarget.value
  if (!id) return ''
  const row = accounts.value.find((a) => a.userId === id)
  return row ? labelFor(row) : ''
})
</script>

<template>
  <div class="flex flex-col gap-1">
    <p class="px-1 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
      {{ t('account.switcher.title') }}
    </p>

    <div class="flex flex-col gap-0.5">
      <div
        v-for="a in accounts"
        :key="a.userId"
        class="group flex items-center gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-elevated"
        :class="isActive(a.userId) ? 'bg-elevated/60' : ''"
      >
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-2 text-left"
          :disabled="busy"
          @click="onSwitch(a.userId)"
        >
          <UAvatar
            :src="a.avatarUrl ?? undefined"
            :alt="accountLabel(a)"
            size="2xs"
          />
          <span class="min-w-0 flex-1 truncate text-sm text-highlighted">
            {{ accountLabel(a) }}
          </span>
          <UIcon
            v-if="isActive(a.userId)"
            name="i-lucide-check"
            class="size-3.5 shrink-0 text-primary"
          />
        </button>
        <UButton
          v-if="accounts.length > 1"
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="2xs"
          square
          class="opacity-0 transition-opacity group-hover:opacity-100"
          :aria-label="t('account.switcher.removeFromDevice', { account: accountLabel(a) })"
          :disabled="busy"
          @click="requestRemove(a.userId)"
        />
      </div>
    </div>

    <button
      type="button"
      class="flex items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-sm text-default transition-colors hover:bg-elevated disabled:opacity-60"
      :disabled="busy"
      @click="onAdd"
    >
      <UIcon name="i-lucide-plus" class="size-4 shrink-0 text-muted" />
      <span>{{ t('account.switcher.addAccount') }}</span>
    </button>

    <UiModal
      :open="removeOpen"
      :title="t('account.switcher.removeTitle')"
      :description="t('account.switcher.removeDescription', { account: removeLabel })"
      @update:open="(v: boolean) => { removeOpen = v; if (!v) removeTarget = null }"
    >
      <template #body>
        <div class="flex justify-end gap-2">
          <UButton
            :label="t('account.switcher.removeCancel')"
            color="neutral"
            variant="ghost"
            size="sm"
            :disabled="busy"
            @click="removeOpen = false"
          />
          <UButton
            :label="t('account.switcher.removeConfirm')"
            color="error"
            variant="subtle"
            size="sm"
            :loading="busy"
            @click="confirmRemove"
          />
        </div>
      </template>
    </UiModal>
  </div>
</template>
