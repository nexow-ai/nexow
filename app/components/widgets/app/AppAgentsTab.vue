<script setup lang="ts">
// The Agents tab — the widget's declared agents (app.json `agents`), each with its brief,
// tools, schedule, team, memory and run history, and the widget's auto-trade consent.
//
// The agents themselves are code: the list comes from the ACTIVE version's manifest (what
// a deploy ships), and they are changed by asking the builder in chat. What lives here is
// what the platform keeps for them: memory, runs, Run now, whether they may trade, and the
// owner's model pick for each (WidgetRecord.agentModels — it wins over the manifest's).
import type { WidgetFile } from '~/widgets/files'
import { appManifestOf } from '~/widgets/apps/tree'
import { agentDisplayName, type AgentSpec } from '~/widgets/apps/manifest'
import type { RunJobResponse } from '~/widgets/apps/api'
import { useWidgetApp } from '~/composables/widgets/useWidgetApp'
import { DEFAULT_MODELS, modelRef, NEXOW_SOURCE, parseModelRef } from '~/ai/models'
import { getWidgetRecord, setWidgetAgentModels } from '~/widgets/db'

const props = defineProps<{
  widgetId: string
  /** The ACTIVE version's whole tree. */
  files: WidgetFile[]
  lineageId?: string
}>()
const emit = defineEmits<{ chat: [] }>()

const { t } = useI18n({ useScope: 'global' })
const app = useWidgetApp(() => props.widgetId, () => props.lineageId)

const manifest = computed(() => {
  const v = appManifestOf(props.files)
  return v?.ok ? v.manifest : null
})
const agents = computed(() => Object.entries(manifest.value?.agents ?? {}) as [string, AgentSpec][])
const live = computed(() => app.status.value === 'live')
const booting = computed(() => agents.value.length > 0 && (!props.lineageId || (!app.loaded.value && !app.error.value)))

// The owner's per-agent picks; an agent without one shows the manifest's model.
const picks = ref<Record<string, string>>({})
watch(() => props.widgetId, async (id) => {
  picks.value = (await getWidgetRecord(id).catch(() => undefined))?.agentModels ?? {}
}, { immediate: true })
function modelOf(key: string, spec: AgentSpec): string {
  if (picks.value[key]) return picks.value[key]!
  const ref = parseModelRef(spec.model || DEFAULT_MODELS.text)
  return ref.source === NEXOW_SOURCE ? modelRef(NEXOW_SOURCE, ref.model) : spec.model!
}
function setModel(key: string, ref: string) {
  picks.value = { ...picks.value, [key]: ref }
  void setWidgetAgentModels(props.widgetId, picks.value)
}

const results = ref<Record<string, RunJobResponse | null>>({})
async function onRun(key: string) {
  results.value = { ...results.value, [key]: await app.runAgent(key) }
}

function runsOf(key: string) {
  return app.agentRuns.value.filter((r) => r.name === key)
}
function memoryOf(key: string): string {
  return app.agentMemory.value.find((m) => m.agent === key)?.text ?? ''
}
function nameOf(key: string): string {
  const spec = manifest.value?.agents?.[key]
  return spec ? agentDisplayName(key, spec) : key
}
function chips(spec: AgentSpec): string[] {
  return [
    spec.schedule ? t('widget.agents.every', { schedule: spec.schedule }) : t('widget.agents.onRequest'),
    ...(spec.tools ?? []).map((tool) => tool === 'trading' ? t('widget.agents.tradingTool') : tool)
  ]
}
</script>

<template>
  <div class="app-agents-tab flex h-full flex-col gap-2.5 overflow-y-auto p-2.5 text-sm [&>*]:shrink-0">
    <!-- No agents yet: how to get some. -->
    <div v-if="!agents.length" class="flex flex-col items-center gap-2 px-4 py-10 text-center">
      <UIcon name="i-lucide-bot" class="size-7 text-dimmed" />
      <p class="text-sm font-medium text-highlighted">{{ t('widget.agents.emptyTitle') }}</p>
      <p class="max-w-[340px] text-xs leading-snug text-muted">{{ t('widget.agents.emptyBody') }}</p>
      <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-message-square" :label="t('widget.tabs.prompt')" @click="emit('chat')" />
    </div>

    <div v-else-if="booting" class="flex flex-col gap-2.5" :aria-label="t('widget.app.loading')" aria-busy="true">
      <div v-for="n in 2" :key="n" class="flex flex-col gap-2 rounded-lg border border-default p-2.5">
        <USkeleton class="h-3 w-24" />
        <USkeleton class="h-7 w-full" />
      </div>
    </div>

    <template v-else>
      <UAlert
        v-if="!live"
        color="neutral"
        variant="subtle"
        icon="i-lucide-server-off"
        :title="t('widget.agents.notLive')"
      />

      <!-- The one consent that lets any of them trade (WidgetRecord.autoTrade). -->
      <WidgetsAppSection v-if="app.trades.value" icon="i-lucide-shield-alert" :title="t('widget.autoTrade.section')">
        <template #actions>
          <UButton
            v-if="app.autoTrade.value"
            size="xs"
            color="neutral"
            variant="soft"
            icon="i-lucide-octagon-x"
            :label="t('widget.autoTrade.stop')"
            @click="app.stopAutoTrading()"
          />
          <UButton
            v-else
            size="xs"
            color="warning"
            variant="soft"
            icon="i-lucide-shield-check"
            :label="t('widget.autoTrade.allow')"
            @click="app.allowAutoTrading()"
          />
        </template>
        <p class="text-[11px] leading-snug" :class="app.autoTrade.value ? 'text-warning' : 'text-muted'">
          {{ app.autoTrade.value ? t('widget.autoTrade.on') : t('widget.autoTrade.off') }}
        </p>
      </WidgetsAppSection>

      <WidgetsAppSection
        v-for="[key, spec] in agents"
        :key="key"
        icon="i-lucide-bot"
        :title="nameOf(key)"
        :count="runsOf(key).length || null"
      >
        <template #actions>
          <UButton
            size="xs"
            color="primary"
            variant="soft"
            icon="i-lucide-play"
            :label="t('widget.agents.runNow')"
            :disabled="!live"
            :loading="app.busy.value === `agent:${key}`"
            @click="onRun(key)"
          />
        </template>

        <div class="flex flex-wrap gap-1">
          <span v-for="chip in chips(spec)" :key="chip" class="rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted">{{ chip }}</span>
        </div>
        <AiModelSelect
          :model-value="modelOf(key, spec)"
          variant="subtle"
          class="w-full max-w-64"
          @update:model-value="(v: string) => setModel(key, v)"
        />
        <p v-if="spec.consults?.length" class="text-[11px] text-muted">
          {{ t('widget.agents.consults', { names: spec.consults.map(nameOf).join(', ') }) }}
        </p>
        <p class="line-clamp-3 whitespace-pre-wrap text-[11px] leading-snug text-default" :title="spec.instructions">{{ spec.instructions }}</p>

        <div v-if="spec.memory !== false" class="rounded-md bg-elevated/50 px-2 py-1.5">
          <div class="flex items-center gap-1.5">
            <UIcon name="i-lucide-brain" class="size-3 text-muted" />
            <span class="text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ t('widget.agents.memory') }}</span>
            <UButton
              v-if="memoryOf(key)"
              class="ml-auto"
              size="xs"
              color="neutral"
              variant="link"
              :label="t('widget.agents.clearMemory')"
              :loading="app.busy.value === `memory:${key}`"
              @click="app.clearAgentMemory(key)"
            />
          </div>
          <p class="mt-1 line-clamp-4 whitespace-pre-wrap text-[11px] leading-snug" :class="memoryOf(key) ? 'text-default' : 'text-dimmed'">
            {{ memoryOf(key) || t('widget.agents.memoryEmpty') }}
          </p>
        </div>

        <p v-if="results[key] && !results[key]!.ok" class="text-[11px] text-error">{{ results[key]!.error }}</p>
        <WidgetsAppAgentRuns :runs="runsOf(key)" />
      </WidgetsAppSection>

      <p class="px-1 text-[11px] text-dimmed">{{ t('widget.agents.editHint') }}</p>
    </template>
  </div>
</template>
