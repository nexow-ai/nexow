<script setup lang="ts">
// Per-domain merge sheet — replaces the old binary "use this device / use the cloud"
// reconcile modal. Shown when this device and the cloud both changed since the last
// sync. Domains only one side touched are auto-merged (shown read-only); domains both
// sides touched are conflicts the user resolves by picking a side. Master shortcuts keep
// the old all-or-nothing choices. Driven by useSync().merge.
import { DOMAIN_ORDER, type SyncDomain } from '~/sync/domains'

const { t } = useI18n()
const sync = useSync()

const open = computed(() => !!sync.merge.value)
const busy = ref(false)

const DOMAIN_ICON: Record<SyncDomain, string> = {
  widgets: 'i-lucide-box',
  layout: 'i-lucide-layout-dashboard',
  settings: 'i-lucide-settings-2',
  connections: 'i-lucide-plug'
}

// The domains worth showing (skip unchanged), in fixed order, with their state + choice.
const rows = computed(() => {
  const m = sync.merge.value
  if (!m) return []
  return DOMAIN_ORDER.filter((d) => m.states[d] !== 'unchanged').map((d) => ({
    domain: d,
    state: m.states[d],
    choice: m.choices[d]
  }))
})
const conflictCount = computed(() => rows.value.filter((r) => r.state === 'conflict').length)

function pick(domain: SyncDomain, choice: 'local' | 'cloud') {
  sync.setMergeChoice(domain, choice)
}

async function apply() {
  busy.value = true
  await sync.applyMerge() // reloads on success
  busy.value = false
}
async function allLocal() {
  busy.value = true
  await sync.resolveUseThisDevice()
  busy.value = false
}
async function allCloud() {
  busy.value = true
  await sync.resolveUseCloud() // reloads on success
  busy.value = false
}
</script>

<template>
  <UiModal
    :open="open"
    :title="t('account.security.sync.merge.title')"
    :description="conflictCount ? t('account.security.sync.merge.descConflicts', { n: conflictCount }) : t('account.security.sync.merge.descClean')"
    @update:open="(v: boolean) => { if (!v) sync.cancelMerge() }"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <ul class="flex flex-col gap-2">
          <li
            v-for="r in rows"
            :key="r.domain"
            class="flex flex-col gap-2 rounded-md border p-3"
            :class="r.state === 'conflict' ? 'border-warning/50 bg-warning/5' : 'border-default'"
          >
            <div class="flex items-center gap-2">
              <UIcon :name="DOMAIN_ICON[r.domain]" class="size-4 shrink-0 text-muted" />
              <span class="flex-1 text-sm font-medium text-highlighted">{{ t(`header.sync.domains.${r.domain}`) }}</span>
              <!-- Auto-merged domains: read-only outcome -->
              <span v-if="r.state === 'local-only'" class="flex items-center gap-1 text-[11px] text-dimmed">
                <UIcon name="i-lucide-monitor" class="size-3" />{{ t('account.security.sync.merge.keptLocal') }}
              </span>
              <span v-else-if="r.state === 'cloud-only'" class="flex items-center gap-1 text-[11px] text-dimmed">
                <UIcon name="i-lucide-cloud" class="size-3" />{{ t('account.security.sync.merge.tookCloud') }}
              </span>
            </div>

            <!-- Conflict: choose a side -->
            <div v-if="r.state === 'conflict'" class="grid grid-cols-2 gap-2">
              <button
                type="button"
                class="flex items-center gap-1.5 rounded-md border p-2 text-left text-xs transition"
                :class="r.choice === 'local' ? 'border-primary bg-primary/10 text-highlighted' : 'border-default text-muted hover:border-primary/50'"
                @click="pick(r.domain, 'local')"
              >
                <UIcon name="i-lucide-monitor" class="size-3.5 shrink-0" />
                <span class="flex-1">{{ t('account.security.sync.merge.thisDevice') }}</span>
                <UIcon v-if="r.choice === 'local'" name="i-lucide-check" class="size-3.5 shrink-0 text-primary" />
              </button>
              <button
                type="button"
                class="flex items-center gap-1.5 rounded-md border p-2 text-left text-xs transition"
                :class="r.choice === 'cloud' ? 'border-primary bg-primary/10 text-highlighted' : 'border-default text-muted hover:border-primary/50'"
                @click="pick(r.domain, 'cloud')"
              >
                <UIcon name="i-lucide-cloud" class="size-3.5 shrink-0" />
                <span class="flex-1">{{ t('account.security.sync.merge.cloud') }}</span>
                <UIcon v-if="r.choice === 'cloud'" name="i-lucide-check" class="size-3.5 shrink-0 text-primary" />
              </button>
            </div>
          </li>
        </ul>

        <!-- Primary action -->
        <UButton
          :label="t('account.security.sync.merge.apply')"
          icon="i-lucide-git-merge"
          color="primary"
          block
          :loading="busy"
          @click="apply"
        />

        <!-- Master shortcuts -->
        <div class="flex items-center justify-center gap-3 text-[11px]">
          <button type="button" class="text-dimmed underline-offset-2 hover:underline disabled:opacity-50" :disabled="busy" @click="allLocal">
            {{ t('account.security.sync.merge.allLocal') }}
          </button>
          <span class="text-dimmed">·</span>
          <button type="button" class="text-dimmed underline-offset-2 hover:underline disabled:opacity-50" :disabled="busy" @click="allCloud">
            {{ t('account.security.sync.merge.allCloud') }}
          </button>
        </div>
      </div>
    </template>
  </UiModal>
</template>
