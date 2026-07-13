<script setup lang="ts">
// The Agents side panel — a top-level panel between Bots and Copilot. Agents are
// richer AI entities than Bots: each carries a harness (memory / skills / model /
// tools / knowledge / triggers) shown as a radial around a central entity. This pass
// is local-first (IndexedDB via useAgents) and has NO auth gate; the Cloudflare
// Worker runtime is deferred, so "Deploy" is a coming-soon nudge (like Bots/Plans).
// Panel-shell wiring (aside width / resize handle / info menu) mirrors BotsPanel.
import {
  makeAgent,
  configuredCount,
  HARNESSES,
  AGENT_ACCENTS,
  AGENT_ICONS,
  type Agent,
  type HarnessConfig,
  type HarnessKey
} from '~/agents/contract'
import { AGENTS_ICON } from '~/composables/ui-chrome/useAgentsPanel'
import { notify } from '~/utils/notify'

const { t } = useI18n()
const { agentsOpen } = useAgentsPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('agents')
const store = useAgents()
const { agents, loaded } = store

const activeId = ref<string | null>(null)
const selectedHarness = ref<HarnessKey | null>(null)
const newName = ref('')
const creating = ref(false)
const renameDraft = ref('')
const instructionsDraft = ref('')

// Build (configure the harness) vs Test (chat with the agent as configured).
type AgentTab = 'build' | 'test'
const tab = ref<AgentTab>('build')
const tabItems = computed(() => [
  { value: 'build', label: t('agents.tabs.build'), icon: 'i-lucide-sliders-horizontal' },
  { value: 'test', label: t('agents.tabs.test'), icon: 'i-lucide-messages-square' }
])

function refresh() {
  void store.load()
}
onMounted(refresh)
watch(agentsOpen, (v) => { if (v) refresh() })

const activeAgent = computed(() => agents.value.find((a) => a.id === activeId.value) ?? null)
const wiredCount = computed(() => (activeAgent.value ? configuredCount(activeAgent.value.spec) : 0))

// Keep the active selection valid as the list loads / changes.
watch(agents, (list) => {
  if (!list.length) { activeId.value = null; return }
  if (!list.some((a) => a.id === activeId.value)) activeId.value = list[0]!.id
}, { immediate: true })

// Switching agents closes the harness drawer and reseeds the editable drafts.
watch(activeAgent, (a) => {
  selectedHarness.value = null
  renameDraft.value = a?.name ?? ''
  instructionsDraft.value = a?.spec.instructions ?? ''
}, { immediate: true })

async function createAgent() {
  creating.value = true
  try {
    const a = await store.create(newName.value)
    newName.value = ''
    activeId.value = a.id
    selectedHarness.value = null
  } finally {
    creating.value = false
  }
}

function onSelect(key: HarnessKey) {
  selectedHarness.value = selectedHarness.value === key ? null : key
}

async function onHarnessChange(e: { key: HarnessKey; cfg: Partial<HarnessConfig> }) {
  if (activeId.value) await store.setHarness(activeId.value, e.key, e.cfg)
}

function commitRename() {
  const a = activeAgent.value
  const name = renameDraft.value.trim()
  if (a && name && name !== a.name) void store.update(a.id, { name })
}

function commitInstructions() {
  const a = activeAgent.value
  if (a && instructionsDraft.value !== (a.spec.instructions ?? '')) {
    void store.setInstructions(a.id, instructionsDraft.value)
  }
}

// Identity pickers — accent tint + center glyph, both persisted immediately.
const accents = AGENT_ACCENTS
const icons = AGENT_ICONS
function setAccent(accent: string) {
  const a = activeAgent.value
  if (a && a.accent !== accent) void store.update(a.id, { accent })
}
function setIcon(icon: string) {
  const a = activeAgent.value
  if (a && a.icon !== icon) void store.update(a.id, { icon })
}

async function removeActive() {
  if (activeId.value) await store.remove(activeId.value)
  selectedHarness.value = null
}

function onDeploy() {
  notify({ level: 'info', title: t('agents.comingSoonTitle'), description: t('agents.deploySoon') })
}

function chipStyle(a: Agent) {
  return {
    borderColor: `color-mix(in oklch, ${a.accent} 55%, transparent)`,
    backgroundColor: `color-mix(in oklch, ${a.accent} 14%, transparent)`
  }
}

// Decorative agent for the empty-state hero (three harnesses pre-lit to show off
// the rings + connectors). Not persisted, not interactive.
const demoAgent = (() => {
  const a = makeAgent('preview', 'Aurora', 0, 0)
  a.spec.harness.model.enabled = true
  a.spec.harness.memory.enabled = true
  a.spec.harness.skills.enabled = true
  return a
})()
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      agentsOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: agentsOpen ? widthFor('agents') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'agents'" />
    <UiPanelInfoMenu :panel-id="'agents'" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('agents') + 'px' }">
      <header class="chrome-panel-header flex h-7 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon :name="AGENTS_ICON" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('agents.title') }}</span>
          <UBadge :label="$t('agents.soon')" color="primary" variant="subtle" size="sm" />
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('agents.close')"
          @click="agentsOpen = false"
        />
      </header>

      <!-- Empty state: a lit-up preview orbit + create form. -->
      <div v-if="loaded && !agents.length" class="min-h-0 flex-1 overflow-y-auto">
        <div class="flex flex-col items-center gap-4 px-4 py-6 text-center">
          <div class="pointer-events-none w-full max-w-[260px] opacity-90">
            <AgentsRadial :agent="demoAgent" preview />
          </div>
          <div class="flex flex-col gap-1">
            <h3 class="text-base font-semibold text-highlighted">{{ $t('agents.empty.title') }}</h3>
            <p class="text-[13px] leading-snug text-muted">{{ $t('agents.empty.subtitle') }}</p>
          </div>
          <div class="flex w-full max-w-[300px] items-center gap-2">
            <UInput
              v-model="newName"
              size="sm"
              class="flex-1"
              :placeholder="$t('agents.namePlaceholder')"
              @keydown.enter="createAgent"
            />
            <UButton
              :label="$t('agents.empty.cta')"
              icon="i-lucide-plus"
              color="primary"
              size="sm"
              :loading="creating"
              @click="createAgent"
            />
          </div>
        </div>
      </div>

      <!-- Agent view. -->
      <template v-else-if="activeAgent">
        <!-- Agent picker -->
        <div class="flex shrink-0 items-center gap-1.5 border-b border-default px-2 py-1.5">
          <div class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            <button
              v-for="a in agents"
              :key="a.id"
              type="button"
              class="flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-1 text-xs transition"
              :class="a.id === activeId ? 'font-medium text-highlighted' : 'border-default text-muted hover:text-highlighted'"
              :style="a.id === activeId ? chipStyle(a) : {}"
              @click="activeId = a.id"
            >
              <span class="size-2 rounded-full" :style="{ backgroundColor: a.accent }" />
              <span class="max-w-[8rem] truncate">{{ a.name }}</span>
            </button>
          </div>
          <UButton
            icon="i-lucide-plus"
            color="neutral"
            variant="soft"
            size="xs"
            square
            :aria-label="$t('agents.addAgent')"
            :loading="creating"
            @click="createAgent"
          />
        </div>

        <!-- Build ↔ Test -->
        <div class="shrink-0 border-b border-default px-2 py-1.5">
          <UiSegmentedControl :model-value="tab" :items="tabItems" @update:model-value="tab = $event as AgentTab" />
        </div>

        <!-- Build: configure identity + harness. -->
        <div v-if="tab === 'build'" class="min-h-0 flex-1 overflow-y-auto">
          <!-- Name + wired summary -->
          <div class="flex items-center gap-2 px-3 pt-3">
            <span class="size-2.5 shrink-0 rounded-full" :style="{ backgroundColor: activeAgent.accent }" />
            <UInput
              v-model="renameDraft"
              size="sm"
              class="flex-1 font-semibold"
              :placeholder="$t('agents.namePlaceholder')"
              @blur="commitRename"
              @keydown.enter="commitRename"
            />
            <UBadge color="neutral" variant="subtle" size="sm">
              {{ $t('agents.wired', { n: wiredCount, total: HARNESSES.length }) }}
            </UBadge>
          </div>

          <!-- Identity: accent tint + center glyph -->
          <div class="flex flex-col gap-1.5 px-3 pt-3">
            <span class="text-[11px] font-medium text-muted">{{ $t('agents.appearance.label') }}</span>
            <div class="flex flex-wrap items-center gap-1.5">
              <button
                v-for="c in accents"
                :key="c"
                type="button"
                class="size-5 rounded-full border transition"
                :class="activeAgent.accent === c ? 'scale-110' : 'border-transparent opacity-70 hover:opacity-100'"
                :style="{
                  backgroundColor: c,
                  borderColor: activeAgent.accent === c ? c : 'transparent',
                  boxShadow: activeAgent.accent === c ? `0 0 0 2px color-mix(in oklch, ${c} 45%, transparent)` : 'none'
                }"
                :aria-label="$t('agents.appearance.accent')"
                :aria-pressed="activeAgent.accent === c"
                @click="setAccent(c)"
              />
            </div>
            <div class="flex flex-wrap items-center gap-1">
              <button
                v-for="ic in icons"
                :key="ic"
                type="button"
                class="flex size-7 items-center justify-center rounded-lg border transition"
                :class="activeAgent.icon === ic ? '' : 'border-default text-muted hover:text-highlighted'"
                :style="activeAgent.icon === ic ? {
                  color: activeAgent.accent,
                  borderColor: `color-mix(in oklch, ${activeAgent.accent} 55%, transparent)`,
                  backgroundColor: `color-mix(in oklch, ${activeAgent.accent} 12%, transparent)`
                } : {}"
                :aria-label="$t('agents.appearance.icon')"
                :aria-pressed="activeAgent.icon === ic"
                @click="setIcon(ic)"
              >
                <UIcon :name="ic" class="size-4" />
              </button>
            </div>
          </div>

          <!-- Instructions (the agent's system prompt / persona) -->
          <div class="flex flex-col gap-1 px-3 pt-3">
            <span class="text-[11px] font-medium text-muted">{{ $t('agents.instructions.label') }}</span>
            <UTextarea
              v-model="instructionsDraft"
              :rows="3"
              :maxrows="8"
              autoresize
              size="sm"
              :placeholder="$t('agents.instructions.placeholder')"
              @blur="commitInstructions"
            />
          </div>

          <!-- The radial -->
          <div class="px-3 py-3">
            <AgentsRadial :agent="activeAgent" :selected="selectedHarness" @select="onSelect" />
            <p v-if="!selectedHarness" class="mt-1 text-center text-[11px] text-dimmed">
              {{ $t('agents.selectHint') }}
            </p>
          </div>

          <!-- Selected harness config -->
          <AgentsHarnessDrawer
            :agent="activeAgent"
            :harness-key="selectedHarness"
            @change="onHarnessChange"
            @close="selectedHarness = null"
          />
        </div>

        <!-- Test: chat with the agent as configured (runs locally, BYOK). -->
        <AgentsRunChat v-else :agent="activeAgent" class="min-h-0 flex-1" />

        <!-- Footer -->
        <div class="flex shrink-0 items-center gap-2 border-t border-default px-3 py-2">
          <UButton
            icon="i-lucide-trash-2"
            color="error"
            variant="ghost"
            size="xs"
            :label="$t('agents.delete')"
            @click="removeActive"
          />
          <UButton
            class="ml-auto"
            icon="i-lucide-cloud-upload"
            color="primary"
            variant="subtle"
            size="xs"
            :label="$t('agents.deploy')"
            @click="onDeploy"
          />
        </div>
      </template>
    </div>
  </aside>
</template>
