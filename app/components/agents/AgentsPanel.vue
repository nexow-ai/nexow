<script setup lang="ts">
// The Agents side panel — a top-level panel between Bots and Copilot. Agents are
// richer AI entities than Bots: each carries a harness (memory / skills / model /
// tools / knowledge / triggers) shown as a radial around a central entity. Config
// replicates via the 'agent' doc collection; Test runs the real tool loop in the
// browser; Deploy pushes a validated snapshot to agent_deployments, where the
// agents:tick sweep runs it on its trigger cadence with platform credits. Panel-
// shell wiring (aside width / resize handle / info menu) mirrors BotsPanel.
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
import { buildDeploySpec, TOOL_GRANT_KEYS } from '~/agents/deployContract'
import { AgentQuotaError } from '~/composables/agents/useAgentDeployments'
import { AGENTS_ICON } from '~/composables/ui-chrome/useAgentsPanel'
import { isCloudMode } from '~/sync/mode'
import { agentAssetPayload } from '~/marketplace/agentAssets'
import type { ShareMeta } from '~/composables/marketplace/useShareDialog'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const { agentsOpen, activeAgentId } = useAgentsPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// Maximized: this panel's column is lifted into a fullscreen sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
const expanded = computed(() => agentsOpen.value && isPanelExpanded('agents'))
const panelInfo = usePanelInfoMenu('agents')
const store = useAgents()
const { agents, loaded } = store
const auth = useAuth()
const deployments = useAgentDeployments()

// Shared with useAgentsPanel so `/?agents=<id>` can both drive and read it.
const activeId = activeAgentId
const selectedHarness = ref<HarnessKey | null>(null)
const newName = ref('')
const creating = ref(false)
const renameDraft = ref('')
const instructionsDraft = ref('')

// Build (configure) vs Test (chat with the agent) vs Runs (deployed run history).
type AgentTab = 'build' | 'test' | 'runs'
const tab = ref<AgentTab>('build')
const tabItems = computed(() => [
  { value: 'build', label: t('agents.tabs.build'), icon: 'i-lucide-sliders-horizontal' },
  { value: 'test', label: t('agents.tabs.test'), icon: 'i-lucide-messages-square' },
  { value: 'runs', label: t('agents.tabs.runs'), icon: 'i-lucide-history' }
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

// The picker is a one-line scroll rail, so a selection made from outside it
// (deep link, or a freshly created agent appended past the right edge) has to be
// pulled back into view or the click reads as a no-op.
const pillEls = new Map<string, HTMLElement>()
function setPillRef(id: string, el: unknown) {
  if (el instanceof HTMLElement) pillEls.set(id, el)
  else pillEls.delete(id)
}
watch(activeId, async (id) => {
  if (!id) return
  await nextTick()
  pillEls.get(id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
})

// A chrome-height rail has no room for a scrollbar, and a plain wheel doesn't move
// a horizontal-only scroller — without this the overflow is unreachable on a mouse.
// Only claims the event while the rail can still travel, so the panel body keeps
// scrolling once the picker hits an end.
function onPickerWheel(e: WheelEvent) {
  const el = e.currentTarget as HTMLElement
  const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
  const max = el.scrollWidth - el.clientWidth
  if (max <= 0 || !delta) return
  const next = Math.min(max, Math.max(0, el.scrollLeft + delta))
  if (next === el.scrollLeft) return
  e.preventDefault()
  el.scrollLeft = next
}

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
  if (!activeId.value) return
  // Undeploy first (best-effort) so a deleted agent doesn't keep running.
  if (deployments.infoFor(activeId.value)) {
    await deployments.undeploy(activeId.value).catch(() => {})
  }
  await store.remove(activeId.value)
  selectedHarness.value = null
}

// ── Publish to the marketplace ──
// An agent ships as its DESCRIPTIVE harness (agentAssetPayload): model,
// instructions, skills, which tool families it uses, cadence and the author's
// notes. The author's cloud connections, their accumulated memory and their
// unattended-trading consent never travel — installers wire in their own.
const { publish, publishing } = useAssetPublish()
const { savedWallet, requireAccount } = useShareDialog()
const shareOpen = ref(false)

function openShare() {
  if (!activeAgent.value || !requireAccount()) return
  shareOpen.value = true
}

/** One line describing what a published copy would contain. */
const shareSummary = computed(() => {
  const a = activeAgent.value
  if (!a) return ''
  const payload = agentAssetPayload(a)
  if (!payload) return t('agents.share.nothing')
  return t('agents.share.summary', {
    harnesses: payload.harnesses.length,
    total: HARNESSES.length,
    tools: payload.grants.length
  })
})

const canShare = computed(() => !!activeAgent.value && !!agentAssetPayload(activeAgent.value))

async function onShare(meta: ShareMeta) {
  const a = activeAgent.value
  if (!a) return
  const payload = agentAssetPayload(a)
  if (!payload) {
    notify({ level: 'error', title: t('agents.share.nothing') })
    return
  }
  const { result, error } = await publish({
    kind: 'agent',
    payload,
    description: meta.description,
    category: meta.category,
    subcategory: meta.subcategory,
    tags: meta.tags,
    listInMarketplace: true,
    shareToFeed: false,
    priceUsdc: meta.priceUsdc,
    sellerWallet: meta.sellerWallet,
    media: meta.media,
    royaltyBps: meta.royaltyBps
  })
  if (error || !result) {
    notify({
      level: 'error',
      title: t(`marketplace.publish.error.${error ?? 'failed'}`, t('marketplace.publish.failed'))
    })
    return
  }
  shareOpen.value = false
  notify({ level: 'success', title: t('marketplace.publish.published', { version: result.version }) })
}

// ── Deploy (real): validated snapshot → agent_deployments → agents:tick. ──

const deployInfo = computed(() => (activeAgent.value ? deployments.infoFor(activeAgent.value.id) : null))
/** Deploy needs an account + cloud storage (privacy mode keeps everything local). */
const canDeploy = computed(() => !!auth.userId.value && isCloudMode())
const deployModalOpen = ref(false)
const deployBusy = ref(false)

/** Human summary of what the confirm dialog is about to push live. */
const deployPreview = computed(() => {
  const a = activeAgent.value
  if (!a) return null
  const spec = buildDeploySpec(a)
  return {
    cadence: spec.cadence === 'manual' ? t('agents.trigger.manual') : spec.cadence,
    model: spec.model.replace(/^claude-/, ''),
    grants: TOOL_GRANT_KEYS.filter((k) => spec.tools.grants[k]).map((k) => t('agents.toolsCfg.grant.' + k)),
    memory: spec.memoryEnabled,
    unattendedTrading: spec.tools.unattendedTrading
  }
})

/** The live snapshot is older than the builder doc — offer "push update". */
const deployNeedsUpdate = computed(() => {
  const a = activeAgent.value
  const info = deployInfo.value
  return !!a && !!info && a.updatedAt > info.deployedAt
})

async function confirmDeploy() {
  const a = activeAgent.value
  if (!a) return
  deployBusy.value = true
  try {
    await deployments.deploy(a)
    deployModalOpen.value = false
    notify({ level: 'success', title: t('agents.deployCtl.deployedTitle'), description: t('agents.deployCtl.deployedBody', { name: a.name }) })
  } catch (err) {
    if (err instanceof AgentQuotaError) {
      notify({ level: 'error', title: t('agents.deployCtl.quotaTitle'), description: t('agents.deployCtl.quotaBody', { limit: err.limit }) })
    } else {
      notify({ level: 'error', title: t('agents.deployCtl.failedTitle'), description: err instanceof Error ? err.message : String(err) })
    }
  } finally {
    deployBusy.value = false
  }
}

const deployStatus = computed(() => {
  const info = deployInfo.value
  if (!info) return null
  if (info.enabled) return { key: 'live', color: 'success' as const }
  if (info.pauseReason === 'credits') return { key: 'pausedCredits', color: 'warning' as const }
  return { key: 'paused', color: 'neutral' as const }
})

const deployMenuItems = computed(() => {
  const a = activeAgent.value
  const info = deployInfo.value
  if (!a || !info) return []
  const id = a.id
  const items: { label: string, icon: string, color?: 'error', onSelect: () => void }[] = []
  if (info.enabled) {
    items.push({ label: t('agents.deployCtl.runNow'), icon: 'i-lucide-play', onSelect: () => { void deployments.runNow(id) } })
    items.push({ label: t('agents.deployCtl.pause'), icon: 'i-lucide-pause', onSelect: () => { void deployments.pause(id) } })
  } else {
    items.push({ label: t('agents.deployCtl.resume'), icon: 'i-lucide-play', onSelect: () => { void deployments.resume(id) } })
  }
  items.push({ label: t('agents.deployCtl.update'), icon: 'i-lucide-cloud-upload', onSelect: () => { deployModalOpen.value = true } })
  items.push({ label: t('agents.deployCtl.undeploy'), icon: 'i-lucide-cloud-off', color: 'error', onSelect: () => { void deployments.undeploy(id) } })
  return [items]
})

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
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      agentsOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: agentsOpen ? widthFor('agents') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded" :panel-id="'agents'" />
    <UiPanelInfoMenu :panel-id="'agents'" />
    <div
      class="flex flex-col"
      :class="expanded ? 'chrome-panel-expanded' : 'h-full'"
      :style="expanded ? undefined : { width: widthFor('agents') + 'px' }"
    >
      <header class="chrome-panel-header">
        <div class="flex items-center gap-2">
          <UIcon :name="AGENTS_ICON" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('agents.title') }}</span>
        </div>
        <div class="flex items-center gap-1">
          <UiPanelExpandButton :panel-id="'agents'" />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('agents.close')"
            @click="agentsOpen = false"
          />
        </div>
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
        <UiPanelSubheader class="agents-picker-subheader gap-1.5">
          <div
            class="rail-x flex min-w-0 flex-1 snap-x scroll-px-3 items-center gap-1 overflow-x-auto"
            @wheel="onPickerWheel"
          >
            <button
              v-for="a in agents"
              :key="a.id"
              :ref="(el) => setPillRef(a.id, el)"
              type="button"
              class="flex shrink-0 snap-start items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs leading-4 transition"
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
            class="shrink-0"
            :aria-label="$t('agents.addAgent')"
            :loading="creating"
            @click="createAgent"
          />
        </UiPanelSubheader>

        <!-- Not flush: the agent picker row sits above these tabs. -->
        <UiPanelTabs v-model="tab" :items="tabItems" :flush="false" />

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

        <!-- Test: the real tool loop, right here in the browser. -->
        <AgentsRunChat v-else-if="tab === 'test'" :agent="activeAgent" class="min-h-0 flex-1" />

        <!-- Runs: deployed + test run history. -->
        <AgentsRunsTimeline v-else :agent="activeAgent" class="min-h-0 flex-1" />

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

          <!-- Share: the same dialog every other shareable thing uses. -->
          <UTooltip :text="canShare ? $t('agents.share.tooltip') : $t('agents.share.nothing')">
            <UButton
              icon="i-lucide-share-2"
              color="neutral"
              variant="ghost"
              size="xs"
              :label="$t('common.publish')"
              :disabled="!canShare"
              @click="openShare"
            />
          </UTooltip>

          <!-- Deployed: status pill + management menu. -->
          <template v-if="deployInfo && deployStatus">
            <UBadge
              class="ml-auto"
              :color="deployStatus.color"
              variant="subtle"
              size="sm"
              :label="t('agents.deployCtl.' + deployStatus.key) + (deployNeedsUpdate ? ' · ' + t('agents.deployCtl.stale') : '')"
            />
            <UDropdownMenu :items="deployMenuItems">
              <UButton
                icon="i-lucide-settings-2"
                color="neutral"
                variant="soft"
                size="xs"
                square
                :aria-label="t('agents.deployCtl.manage')"
              />
            </UDropdownMenu>
          </template>

          <!-- Not deployed: the real Deploy action (cloud accounts only). -->
          <UTooltip v-else :text="canDeploy ? '' : (auth.userId.value ? t('agents.deployCtl.needsCloud') : t('agents.deployCtl.needsAuth'))" :disabled="canDeploy">
            <UButton
              class="ml-auto"
              icon="i-lucide-cloud-upload"
              color="primary"
              variant="subtle"
              size="xs"
              :label="$t('agents.deploy')"
              :disabled="!canDeploy"
              @click="deployModalOpen = true"
            />
          </UTooltip>
        </div>

        <!-- Deploy confirm: what goes live, on what cadence, on whose dime. -->
        <UiModal
          v-model:open="deployModalOpen"
          :title="t('agents.deployCtl.confirmTitle', { name: activeAgent.name })"
          :description="t('agents.deployCtl.confirmBody')"
        >
          <template #body>
            <div v-if="deployPreview" class="flex flex-col gap-2 text-[13px]">
              <div class="flex items-center gap-2">
                <UIcon name="i-lucide-zap" class="size-3.5 text-muted" />
                <span class="text-muted">{{ t('agents.deployCtl.cadence') }}</span>
                <span class="ml-auto font-medium text-highlighted">{{ deployPreview.cadence }}</span>
              </div>
              <div class="flex items-center gap-2">
                <UIcon name="i-lucide-cpu" class="size-3.5 text-muted" />
                <span class="text-muted">{{ t('agents.deployCtl.model') }}</span>
                <span class="ml-auto font-mono text-[12px] text-highlighted">{{ deployPreview.model }}</span>
              </div>
              <div class="flex items-start gap-2">
                <UIcon name="i-lucide-wrench" class="mt-0.5 size-3.5 text-muted" />
                <span class="text-muted">{{ t('agents.deployCtl.tools') }}</span>
                <span class="ml-auto max-w-[60%] text-right text-highlighted">
                  {{ deployPreview.grants.length ? deployPreview.grants.join(', ') : t('agents.deployCtl.noTools') }}
                </span>
              </div>
              <p class="rounded-lg bg-elevated/60 px-2.5 py-2 text-[12px] leading-snug text-muted">
                {{ t('agents.deployCtl.creditsNote') }}
              </p>
              <p
                v-if="deployPreview.unattendedTrading"
                class="rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-2 text-[12px] leading-snug text-warning"
              >
                {{ t('agents.deployCtl.tradingWarning') }}
              </p>
            </div>
          </template>
          <template #footer>
            <div class="flex w-full items-center justify-end gap-2">
              <UButton color="neutral" variant="ghost" size="sm" :label="t('agents.deployCtl.cancel')" @click="deployModalOpen = false" />
              <UButton
                color="primary"
                size="sm"
                icon="i-lucide-cloud-upload"
                :label="deployInfo ? t('agents.deployCtl.update') : $t('agents.deploy')"
                :loading="deployBusy"
                @click="confirmDeploy"
              />
            </div>
          </template>
        </UiModal>

        <!-- Publish this agent: the one dialog, with the harness summary as its
             subtitle. Agents have no feed card, so it lists in the marketplace. -->
        <MarketplaceShareAssetModal
          v-model:open="shareOpen"
          kind="agent"
          :title="activeAgent.name"
          :widget-count="0"
          :summary="shareSummary"
          :description="activeAgent.spec.instructions?.slice(0, 200) ?? ''"
          category="productivity"
          :saved-wallet="savedWallet"
          :publishing="publishing"
          @publish="onShare"
        />
      </template>
    </div>
  </aside>
</template>

<style scoped>
/* Agent picker is not a tab strip — keep the chrome rule, drop the primary glow.
   Two lit rules stacked read as a mistake; the Build/Test/Runs row below owns it. */
:deep(.agents-picker-subheader) {
  border-bottom-color: var(--ui-border);
  box-shadow: none;
}
</style>
