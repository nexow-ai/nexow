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

// ---- phase 2: per-widget (item-level) resolution of a widgets conflict ------
const COLS = ['widgets', 'library', 'groups'] as const
const COL_ICON = { widgets: 'i-lucide-box', library: 'i-lucide-bookmark', groups: 'i-lucide-layers' } as const

const itemStates = computed(() => sync.merge.value?.itemStates)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function itemLabel(col: (typeof COLS)[number], id: string): string {
  const m = sync.merge.value
  if (!m) return id
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const nameFrom = (b: any): string | undefined => {
    const dump = b?.widgets
    if (col === 'widgets') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = dump?.widgets?.find((x: any) => x.widgetId === id)
      return w?.title ?? w?.name
    }
    const arr = col === 'library' ? dump?.library : dump?.groups
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const e = arr?.find((x: any) => x.id === id)
    return e?.name ?? e?.title
  }
  return nameFrom(m.local) ?? nameFrom(m.cloud) ?? id.slice(0, 8)
}

// The items that need a user decision (conflicts), across the three collections.
const conflictItems = computed(() => {
  const st = itemStates.value
  if (!st) return []
  const out: { collection: (typeof COLS)[number]; id: string; label: string; choice: 'local' | 'cloud' }[] = []
  for (const col of COLS) {
    for (const [id, state] of Object.entries(st[col] ?? {})) {
      if (state === 'conflict') {
        out.push({ collection: col, id, label: itemLabel(col, id), choice: sync.merge.value?.itemChoices?.[col]?.[id] ?? 'local' })
      }
    }
  }
  return out
})
// Items resolved automatically (only one side touched them) — shown as a count.
const autoMergedCount = computed(() => {
  const st = itemStates.value
  if (!st) return 0
  let n = 0
  for (const col of COLS) for (const s of Object.values(st[col] ?? {})) if (s === 'local-only' || s === 'cloud-only') n++
  return n
})
function pickItem(collection: (typeof COLS)[number], id: string, choice: 'local' | 'cloud') {
  sync.setItemChoice(collection, id, choice)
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

            <!-- Conflict -->
            <template v-if="r.state === 'conflict'">
              <!-- Widgets domain → resolve individual widgets / library / groups -->
              <div v-if="r.domain === 'widgets' && itemStates" class="flex flex-col gap-1.5">
                <p v-if="autoMergedCount" class="text-[11px] text-dimmed">
                  {{ t('account.security.sync.merge.autoMerged', { n: autoMergedCount }) }}
                </p>
                <div v-for="it in conflictItems" :key="it.collection + ':' + it.id" class="flex items-center gap-2">
                  <UIcon :name="COL_ICON[it.collection]" class="size-3.5 shrink-0 text-dimmed" />
                  <span class="min-w-0 flex-1 truncate text-xs text-highlighted">{{ it.label }}</span>
                  <div class="flex shrink-0 overflow-hidden rounded-md border border-default">
                    <button
                      type="button"
                      class="px-2 py-1 text-[11px] transition"
                      :class="it.choice === 'local' ? 'bg-primary/15 text-primary' : 'text-muted hover:bg-elevated'"
                      @click="pickItem(it.collection, it.id, 'local')"
                    >
                      {{ t('account.security.sync.merge.thisDevice') }}
                    </button>
                    <button
                      type="button"
                      class="border-l border-default px-2 py-1 text-[11px] transition"
                      :class="it.choice === 'cloud' ? 'bg-primary/15 text-primary' : 'text-muted hover:bg-elevated'"
                      @click="pickItem(it.collection, it.id, 'cloud')"
                    >
                      {{ t('account.security.sync.merge.cloud') }}
                    </button>
                  </div>
                </div>
              </div>

              <!-- Other domains → choose the whole side -->
              <div v-else class="grid grid-cols-2 gap-2">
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
            </template>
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
