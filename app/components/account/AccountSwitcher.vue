<script setup lang="ts">
// On-device account switcher: list stored accounts, switch silently, add another,
// or remove one from this device. Shown in AccountPanel and optionally in the
// header quick-switch popover.
import { notify } from '~/utils/notify'

withDefaults(
  defineProps<{
    /** Panel chrome row: toggle matches `.chrome-panel-subheader` height; list sits below. */
    embedded?: boolean
  }>(),
  { embedded: false }
)

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const {
  accounts,
  activeId,
  busy,
  switchTo,
  beginAddAccount,
  removeAccount,
  labelFor
} = useAccounts()

const removeOpen = ref(false)
const removeTarget = ref<string | null>(null)
const expanded = ref(true)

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
  await switchTo(userId)
}

async function onAdd() {
  if (busy.value) return
  await beginAddAccount()
}

function requestRemove(userId: string) {
  removeTarget.value = userId
  removeOpen.value = true
}

async function confirmRemove() {
  const id = removeTarget.value
  if (!id || busy.value) return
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
  <div
    class="flex shrink-0 flex-col"
    :class="embedded ? '' : 'gap-1'"
  >
    <UiPanelSubheader v-if="embedded" class="!items-center">
      <button
        type="button"
        class="flex h-4 w-full min-w-0 px-2 rounded-lg items-center justify-between gap-2 text-left transition-colors hover:bg-elevated/50"
        :aria-expanded="expanded"
        :aria-label="expanded ? t('account.switcher.collapse') : t('account.switcher.expand')"
        @click="expanded = !expanded"
      >
        <span class="flex min-w-0 items-center gap-1 px-2">
          <UIcon
            :name="expanded ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
            class="size-3 shrink-0 text-dimmed"
          />
          <span class="text-[10px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('account.switcher.title') }}
          </span>
        </span>
        <span class="shrink-0 text-[10px] font-semibold tabular-nums text-dimmed">
          {{ accounts.length }}
        </span>
      </button>
    </UiPanelSubheader>
    <button
      v-else
      type="button"
      class="flex w-full items-center justify-between gap-2 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-elevated/50"
      :aria-expanded="expanded"
      :aria-label="expanded ? t('account.switcher.collapse') : t('account.switcher.expand')"
      @click="expanded = !expanded"
    >
      <span class="flex min-w-0 items-center gap-1">
        <UIcon
          :name="expanded ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
          class="size-3 shrink-0 text-dimmed"
        />
        <span class="text-[10px] font-semibold uppercase tracking-wide text-dimmed">
          {{ t('account.switcher.title') }}
        </span>
      </span>
      <span class="shrink-0 text-[10px] font-semibold tabular-nums text-dimmed">
        {{ accounts.length }}
      </span>
    </button>

    <div
      v-show="expanded"
      class="flex flex-col gap-0.5"
      :class="embedded ? 'border-b border-default px-2 py-1' : ''"
    >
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
          size="xs"
          square
          class="opacity-0 transition-opacity group-hover:opacity-100"
          :aria-label="t('account.switcher.removeFromDevice', { account: accountLabel(a) })"
          :disabled="busy"
          @click="requestRemove(a.userId)"
        />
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
    </div>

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
