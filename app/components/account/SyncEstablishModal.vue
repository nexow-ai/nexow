<script setup lang="ts">
// Scenario 1 — this device holds work made while signed out, and the account you just
// signed into has no cloud snapshot yet. Seeding the cloud from here makes THIS device the
// source of truth every other device will pull, so we ask instead of uploading silently.
//
// Deliberately not dismissable by Esc / backdrop: closing is a decision (we remember a
// "no" so we never nag again), so it must be made on a button. Driven by
// useSync().establish; settings-only devices never see this — they seed silently.
import { useI18n } from '#imports'

const { t } = useI18n()
const sync = useSync()

const busy = ref(false)

/** What's actually at stake, so "save my work" isn't an abstraction. */
const counts = computed(() => {
  const b = sync.establish.value?.bundle
  if (!b) return { widgets: 0, library: 0, groups: 0, connections: 0 }
  return {
    widgets: b.widgets?.widgets?.length ?? 0,
    library: b.widgets?.library?.length ?? 0,
    groups: b.widgets?.groups?.length ?? 0,
    connections: b.connections?.length ?? 0
  }
})

const lines = computed(() =>
  (
    [
      { key: 'widgets', icon: 'i-lucide-box', n: counts.value.widgets },
      { key: 'library', icon: 'i-lucide-bookmark', n: counts.value.library },
      { key: 'groups', icon: 'i-lucide-layers', n: counts.value.groups },
      { key: 'connections', icon: 'i-lucide-plug', n: counts.value.connections }
    ] as const
  ).filter((l) => l.n > 0)
)

async function save() {
  busy.value = true
  await sync.confirmEstablish()
  busy.value = false
}

function keepLocal() {
  sync.dismissEstablish()
}
</script>

<template>
  <UiModal
    :open="sync.establishOpen.value"
    :dismissible="false"
    :close="false"
    :title="t('account.security.sync.establish.title')"
    :description="t('account.security.sync.establish.description')"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <ul class="flex flex-col gap-2 rounded-md border border-default p-3">
          <li v-for="l in lines" :key="l.key" class="flex items-center gap-2 text-sm">
            <UIcon :name="l.icon" class="size-4 shrink-0 text-muted" />
            <span class="flex-1 text-highlighted">{{ t(`header.sync.domains.${l.key === 'library' || l.key === 'groups' ? 'widgets' : l.key}`) }}</span>
            <span class="text-xs text-dimmed">{{ t(`account.security.sync.establish.count.${l.key}`, { n: l.n }) }}</span>
          </li>
        </ul>

        <UButton
          :label="t('account.security.sync.establish.save')"
          icon="i-lucide-cloud-upload"
          color="primary"
          block
          :loading="busy"
          @click="save"
        />

        <div class="flex flex-col items-center gap-1">
          <button
            type="button"
            class="text-[11px] text-dimmed underline-offset-2 hover:underline disabled:opacity-50"
            :disabled="busy"
            @click="keepLocal"
          >
            {{ t('account.security.sync.establish.keepLocal') }}
          </button>
          <p class="text-center text-[11px] text-dimmed">{{ t('account.security.sync.establish.keepLocalHint') }}</p>
        </div>
      </div>
    </template>
  </UiModal>
</template>
