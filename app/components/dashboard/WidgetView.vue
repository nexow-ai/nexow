<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Widget } from '~/composables/widgets/useDashboards'
import { useWidgetLogs } from '~/composables/widgets/useWidgetLogs'
import { useWidgetCode } from '~/composables/widgets/useWidgetCode'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetGeneration } from '~/composables/ai-codegen/useWidgetGeneration'
import { useLinkPick } from '~/composables/links/useLinkPick'
import { useWidgetFocus } from '~/composables/widgets/useWidgetFocus'

// The widget BODY: the agentic runtime (active generated code) or the codegen /
// version-history / logs editor. Extracted from WidgetBox so it can be hosted in
// two places — standalone inside a WidgetBox (with its own drag header), and as a
// member inside a GroupBox (tab or mosaic tile, no own header). The frame around
// it (geometry, drag, header, resize handle, context menu) lives in the host.
const props = withDefaults(
  defineProps<{
    widget: Widget
    isLocked?: boolean
    maximized?: boolean
    siblings?: Widget[]
  }>(),
  { isLocked: false, maximized: false, siblings: () => [] }
)

const emit = defineEmits<{
  update: [patch: Partial<Widget>]
  toggleHeader: []
  remove: []
  requestMaximize: []
  contextmenu: [{ x: number; y: number }]
}>()

// View mode lives in shared state so the host header button / context menu and a
// Group's fan-out toggle can all drive it without prop-drilling.
const view = useWidgetView()
const viewMode = computed(() => view.get(props.widget.id))

const { saveWidgetToLibrary } = useWidgetLibrary()

// The active generated code lives in IndexedDB (keyed by widget id).
const code = useWidgetCode()
const activeCode = code.activeCode

// False when this widget's screen (or workspace) is off-screen — render a
// placeholder instead of mounting the heavy sandboxed iframe runtime
// (SCALABILITY_FINDINGS #13). On reactivation the runtime mounts and restores
// persisted state via the bridge; the shared data hub makes its re-subscribe cheap.
const widgetsActive = useWidgetsActive()

// A global concurrency cap on top of the screen gate: even on the visible screen,
// only up to a fixed number of runtimes go live at once (the rest fall through to
// the placeholder). `isLive` is the screen gate ANDed with a granted budget slot.
const runtimeLive = useWidgetRuntimeBudget(() => props.widget.id, widgetsActive)

// Locking forces the widget back to its running view, so unlocking later doesn't
// drop the user straight into the prompt editor they were in when they locked.
watch(
  () => props.isLocked,
  (locked) => {
    if (locked && viewMode.value === 'prompt') view.set(props.widget.id, 'ui')
  }
)

// ---- Linking gestures (context-menu "Link to…" + drag from the link handle) ----
// The host's context menu calls linkPick.start(widget.id); we watch for this
// widget becoming the source with a chosen target, then open its Links tab.
const linkPick = useLinkPick()
const isPickSource = computed(() => linkPick.sourceId.value === props.widget.id)
const linkTargetId = ref<string | undefined>(undefined)

watch(
  () => linkPick.targetId.value,
  (tid) => {
    if (tid && isPickSource.value) {
      linkTargetId.value = tid
      view.set(props.widget.id, 'prompt')
      linkPick.reset()
    }
  }
)

// Console output / runtime errors streamed up from WidgetRuntime, buffered + each
// version's history persisted to IndexedDB.
const { logs, onLog, clearLogs, flushLogs, hydrateFor } = useWidgetLogs()

async function loadCode() {
  // Persist the outgoing version's buffered logs before switching away.
  await flushLogs()
  const vid = await code.loadCode(props.widget.id)
  // Hydrate the most recent logs for this version so a refresh keeps history;
  // the running iframe appends new lines on top.
  await hydrateFor(vid)
}

// After generating or restoring a version, show the result in UI mode. A real
// code change (not a plain restore) is also snapshotted into the widget library.
async function onGenerated(opts?: { savedVersion?: boolean }) {
  await loadCode()
  view.set(props.widget.id, 'ui')
  if (opts?.savedVersion) void saveWidgetToLibrary(props.widget.id, props.widget.title)
}

onMounted(loadCode)
watch(() => props.widget.id, loadCode)

// A generation completing is independent of the prompt panel's lifecycle: if the
// user toggles to this UI view (or another panel instance) while a modify prompt
// is still streaming, the panel that started it unmounts, so its `generated` emit
// can't reload the running code. `revision` bumps once the new version is
// persisted — react to it here (the stable host) so the result always lands.
const generation = useWidgetGeneration(props.widget.id)
watch(
  () => generation.revision.value,
  async () => {
    await loadCode()
    view.set(props.widget.id, 'ui')
  }
)

// Keyboard shortcut actions dispatched by useAppShortcuts (one handler per id).
const { registerHandler, unregisterHandler } = useWidgetFocus()

function handleShortcutAction(action: import('~/composables/widgets/useWidgetFocus').WidgetAction) {
  switch (action) {
    case 'toggle-edit':
      if (!props.isLocked) view.toggle(props.widget.id)
      break
    case 'toggle-maximize':
      emit('requestMaximize')
      break
    case 'toggle-header':
      emit('toggleHeader')
      break
    case 'remove':
      if (!props.isLocked) emit('remove')
      break
  }
}

onMounted(() => registerHandler(props.widget.id, handleShortcutAction))
onBeforeUnmount(() => unregisterHandler(props.widget.id))
watch(
  () => props.widget.id,
  (newId, oldId) => {
    unregisterHandler(oldId)
    registerHandler(newId, handleShortcutAction)
  }
)
</script>

<template>
  <!-- Body: agentic widget runtime, or the prompt / codegen / logs editor -->
  <div class="relative min-h-0 flex-1">
    <DashboardWidgetPromptPanel
      v-if="viewMode === 'prompt' && !isLocked"
      :widget-id="widget.id"
      :widget-title="widget.title"
      :logs="logs"
      :siblings="siblings"
      :link-target-id="linkTargetId"
      @generated="onGenerated"
      @rename="emit('update', { title: $event })"
      @clear-logs="clearLogs"
      @link-consumed="linkTargetId = undefined"
      @link-generated="view.set(widget.id, 'ui')"
    />
    <DashboardWidgetRuntime
      v-else-if="activeCode && runtimeLive"
      :code="activeCode"
      :widget-id="widget.id"
      :zoom="widget.contentZoom"
      @contextmenu="emit('contextmenu', $event)"
      @dblclick="emit('requestMaximize')"
      @log="onLog"
    />
    <!-- Off-screen workspace: keep the box/layout but don't mount the live iframe.
         Only briefly visible during the workspace slide before it activates. -->
    <div
      v-else-if="activeCode"
      class="pointer-events-none flex h-full w-full items-center justify-center text-dimmed"
    >
      <UIcon name="i-lucide-layout-dashboard" class="size-5 opacity-30" />
    </div>
    <button
      v-else
      :disabled="isLocked"
      class="flex h-full w-full flex-col items-center justify-center gap-2 select-none text-xs text-dimmed transition-colors enabled:hover:text-muted disabled:cursor-default"
      @click="view.set(widget.id, 'prompt')"
    >
      <UIcon name="i-lucide-wand-sparkles" class="size-5" />
      <span>{{ isLocked ? $t('widget.locked') : $t('widget.describeThisWidget') }}</span>
    </button>
  </div>
</template>
