<script setup lang="ts">
// Headless host for the Logs tab's Terminal: it owns a hidden sandbox iframe
// booted in mode:'repl'.
//
// Why a frame of its own. View.vue renders the prompt panel (which contains the
// Logs tab) and WidgetsRuntime as mutually exclusive branches, so while the tab
// is open the widget's real iframe is NOT mounted — there is nothing live to
// evaluate against. And even where there were, driving the widget's own frame
// would mean the console shared a realm with the running widget.
//
// What makes it safe is the boot mode, not this component: a 'repl' frame builds
// the same ctx a widget gets and stops — it never imports the widget module and
// never calls render(). So opening the terminal cannot double a data
// subscription, re-run a side effect, or race the widget's own state writes.
//
// The bridge underneath is the SAME one widgets use, deliberately: every
// data/store/room/wallet request the terminal makes is answered with the same
// gating, including the order and wallet confirmation modals. A narrower host
// would be a second path to those calls with different checks.
import { computed, onBeforeUnmount, ref } from 'vue'
import { widgetColorsFor, type WidgetTheme } from '~/widgets/theme'
import { sandboxSrcdoc, replFrameKey } from '~/widgets/sandbox'
import { registerFrameHandler } from '~/widgets/hostMessageRouter'
import { remoteFrame, frameOrigin } from '~/widgets/sandbox/origin'
import type { WidgetLogEntry } from '~/widgets/db'
import { useWidgetBridge, type WidgetEvalResult } from '~/composables/widgets/useWidgetBridge'

const props = defineProps<{
  widgetId: string
  /** Display title for the consent/approval modals ctx.room/ctx.wallet raise. */
  title?: string
}>()

const emit = defineEmits<{
  log: [WidgetLogEntry]
  ready: []
}>()

const colorMode = useColorMode()
const dark = computed(() => colorMode.value === 'dark')
const { activeTheme } = useAppearance()
const theme = computed<WidgetTheme>(() => ({
  dark: dark.value,
  colors: widgetColorsFor(activeTheme.value, dark.value)
}))

const iframeEl = ref<HTMLIFrameElement | null>(null)

// Bumping this swaps the document, which is the only way back from a wedged
// session — a typed `while(true)` cannot be cancelled, only thrown away.
const restarts = ref(0)
// Own origin on the sandbox host when on + reachable; null = srcdoc. Distinct label from the
// widget's own frame: a terminal is a separate document with its own storage.
const remote = computed(() => remoteFrame(`repl:${props.widgetId}`))
const frameKey = computed(() => replFrameKey(props.widgetId, restarts.value))

const bridge = useWidgetBridge({
  iframe: () => iframeEl.value,
  widgetId: () => props.widgetId,
  mode: () => 'repl',
  // A repl frame never imports the module — boot() returns before linking — so there is
  // nothing to link and an empty tree is honest.
  files: () => [],
  theme: () => theme.value,
  title: () => props.title ?? '',
  // Nothing here is on screen, so an embed has no surface to render into and
  // neither the plan gate nor the embeddability preflight has anything to guard.
  inertEmbeds: () => true,
  // console.* from the terminal's own frame is surfaced in its scrollback. It is
  // deliberately NOT routed into useWidgetLogs: that persists to IndexedDB, and
  // terminal output routinely contains balances, positions and query rows.
  onLog: (e) => emit('log', e),
  onContextMenu: () => {},
  onFocus: () => {},
  onShortcutKey: () => {},
  onEmbed: () => {}
})

let unregisterMsg: (() => void) | null = null
if (import.meta.client) {
  unregisterMsg = registerFrameHandler({
    matches: (w) => w === iframeEl.value?.contentWindow,
    origin: () => frameOrigin(iframeEl.value),
    handle: (e) => {
      bridge.onMessage(e)
      // 'ready' fires before init, but the terminal only needs to know a document
      // is alive so it can stop saying "starting".
      const data = e.data as { __nexow?: boolean; type?: string } | null
      if (data?.__nexow === true && data.type === 'ready') emit('ready')
    }
  })
}

onBeforeUnmount(() => {
  bridge.dispose()
  unregisterMsg?.()
})

/** Run one command in the terminal's sandbox. */
function run(source: string): Promise<WidgetEvalResult> {
  return bridge.evaluate(source)
}

/** Throw the document away and boot a fresh one. */
function restart(): void {
  restarts.value++
}

// Declared as top-level bindings, not inline in the object: only then do they
// land in setupState, which is how a test reaches them off the wrapper.
defineExpose({ run, restart })
</script>

<template>
  <!-- Off-screen with a REAL size rather than `hidden`: ctx.mount is the frame's
       #root, and a zero-sized document makes getBoundingClientRect() and any
       layout maths a pasted snippet does return nonsense. -->
  <iframe
    :key="remote ? `${frameKey}:r` : frameKey"
    ref="iframeEl"
    :src="remote?.src"
    :srcdoc="remote ? undefined : sandboxSrcdoc()"
    :sandbox="remote ? remote.sandbox : 'allow-scripts'"
    aria-hidden="true"
    tabindex="-1"
    class="pointer-events-none fixed left-0 top-0 h-[360px] w-[480px] -translate-x-full border-0 opacity-0"
  />
</template>
