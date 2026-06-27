<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { widgetTheme } from '~/utils/widgetContract'
import { SANDBOX_SRCDOC, frameKey as buildFrameKey } from '~/utils/widgetSandbox'
import type { WidgetLogEntry } from '~/utils/widgetDb'
import { useConnectors } from '~/composables/useConnectors'
import { useWidgetBridge } from '~/composables/useWidgetBridge'

const props = defineProps<{ code: string; widgetId: string; zoom?: number }>()

// Right-clicks land inside the sandboxed iframe document, so they can't reach
// the host's DOM. The iframe forwards them and we re-emit in viewport
// coordinates for WidgetBox to open its context menu. The iframe also forwards
// its console output / runtime errors so the host can show them in a log view.
const emit = defineEmits<{
  contextmenu: [{ x: number; y: number }]
  dblclick: []
  log: [WidgetLogEntry]
}>()

const { ensureLoaded } = useConnectors()
onMounted(ensureLoaded)

const colorMode = useColorMode()
const dark = computed(() => colorMode.value === 'dark')

// Tint the widget palette from the active appearance theme: explicit widget
// colors win, then per-mode surfaces/text carry through so widgets match the app
// — bg and body text directly, and the surface border as the grid color (grid
// lines read as borders) unless the widget sets its own grid. Omitted fields fall
// back to widgetTheme's built-in light/dark defaults.
const { activeTheme } = useAppearance()
const theme = computed(() => {
  const w = activeTheme.value.widgets
  const sf = activeTheme.value.surfaces
  return widgetTheme(dark.value, {
    up: w.up ?? undefined,
    down: w.down ?? undefined,
    grid: w.grid ?? sf.border ?? undefined,
    accent: w.accent ?? undefined,
    background: sf.bg ?? undefined,
    text: activeTheme.value.text.body ?? undefined
  })
})

const iframeEl = ref<HTMLIFrameElement | null>(null)

// Recreate the iframe (fresh, clean document) whenever the code or theme changes.
// The theme-color part is debounced: editing a color in Appearance arrives as a
// rapid stream (picker drag), and each intermediate value would otherwise tear
// down and rebuild the iframe — re-importing the module, refetching CDN libs and
// re-subscribing data every frame. Coalesce so the rebuild lands once the color
// settles. Mode (dark) and code changes bypass the debounce — they're discrete
// and should apply at once — and flush any pending color change so we never
// rebuild twice for one toggle. The bridge still reads the live `theme` on init,
// so a rebuild always carries the latest colors.
const debouncedColors = ref(theme.value.colors)
let colorsTimer: ReturnType<typeof setTimeout> | null = null
function flushColors() {
  if (colorsTimer) { clearTimeout(colorsTimer); colorsTimer = null }
  debouncedColors.value = theme.value.colors
}
watch(() => theme.value.colors, () => {
  if (colorsTimer) clearTimeout(colorsTimer)
  colorsTimer = setTimeout(flushColors, 150)
})
watch(dark, flushColors)

const frameKey = computed(() => buildFrameKey(props.code, dark.value, debouncedColors.value))

// Interior zoom: scale the iframe from its top-left and shrink its element to
// 1/zoom of the container so it still exactly fills the body after scaling — the
// inner document lays out at the smaller logical size, then is magnified (zoom in)
// or laid out larger then shrunk (zoom out). Absolute-positioned while zoomed so
// the over/under-sized element never disturbs the body's layout; the outer shell
// clips the overflow. At 1× we keep the plain flow layout (no regression).
const zoomStyle = computed(() => {
  const z = props.zoom ?? 1
  if (z === 1) return undefined
  const pct = `${100 / z}%`
  return {
    position: 'absolute',
    top: '0',
    left: '0',
    width: pct,
    height: pct,
    transform: `scale(${z})`,
    transformOrigin: 'top left'
  } as const
})

// Bridge owns the postMessage protocol (data requests, subscriptions, the ready
// handshake). We hand it accessors for the live iframe/code/theme and wire its
// callbacks straight to our emits.
const bridge = useWidgetBridge({
  iframe: () => iframeEl.value,
  widgetId: () => props.widgetId,
  code: () => props.code,
  theme: () => theme.value,
  onContextMenu: (p) => emit('contextmenu', p),
  onDblClick: () => emit('dblclick'),
  onLog: (e) => emit('log', e),
})

if (import.meta.client) {
  window.addEventListener('message', bridge.onMessage)
}

// When the iframe is recreated (key change), Vue swaps the element — clear the
// old document's host subscriptions; the new document re-handshakes via 'ready'.
watch(frameKey, () => bridge.clearSubs())

onBeforeUnmount(() => {
  if (colorsTimer) clearTimeout(colorsTimer)
  bridge.dispose()
  if (import.meta.client) window.removeEventListener('message', bridge.onMessage)
})

</script>

<template>
  <iframe
    :key="frameKey"
    ref="iframeEl"
    :srcdoc="SANDBOX_SRCDOC"
    sandbox="allow-scripts"
    class="h-full w-full border-0 bg-transparent"
    :style="zoomStyle"
    :title="$t('widget.iframeTitle')"
  />
</template>
