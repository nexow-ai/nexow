<script setup lang="ts">
// Runs ONE Link's code inside the same sandboxed iframe used for widgets, but in
// 'link' mode (the module exports connect(ctx) instead of render(ctx)). The
// iframe is invisible — a Link only wires events, it has no UI. We register a
// `feed` with the routing hub so the hub can push source events in, and forward
// the Link's toA/toB outputs back to the hub for delivery into the target widget.
import { computed, onBeforeUnmount, ref } from 'vue'
import { SANDBOX_SRCDOC, hash } from '~/utils/widgetSandbox'
import { registerFrameHandler } from '~/utils/hostMessageRouter'
import { useWidgetBus } from '~/composables/links/useWidgetBus'
import { useLinkLogs } from '~/composables/links/useLinkLogs'

const props = defineProps<{ linkId: string; code: string }>()

const bus = useWidgetBus()
const linkLogs = useLinkLogs()
const iframeEl = ref<HTMLIFrameElement | null>(null)

// Recreate the iframe whenever the Link code changes (fresh, clean document).
// length + hash avoids a 32-bit hash collision sharing a key across two bodies.
const frameKey = computed(() => `${props.code.length}.${hash(props.code)}`)

function post(msg: Record<string, unknown>) {
  iframeEl.value?.contentWindow?.postMessage({ __nexow: true, ...msg }, '*')
}

// Push a source-side event into the Link iframe; its connect() handlers run it.
function feed(from: 'A' | 'B', topic: string, payload: unknown) {
  post({ type: 'link:in', from, topic, payload })
}

function onMessage(e: MessageEvent) {
  if (e.source !== iframeEl.value?.contentWindow) return
  const m = e.data
  if (!m || m.__nexow !== true) return
  if (m.type === 'ready') {
    // Fresh document: (re)register and boot the Link code in link mode.
    bus.registerLink(props.linkId, feed)
    post({ type: 'init', code: props.code, theme: null, mode: 'link' })
  } else if (m.type === 'link:out') {
    bus.emitFromLink(props.linkId, m.to === 'B' ? 'B' : 'A', String(m.topic), m.payload)
  } else if (m.type === 'log' || m.type === 'error') {
    // Capture the Link's console output / runtime errors so its editor (LinksTab)
    // can show them — the iframe is hidden, so this is the only way to see them.
    const level = m.type === 'error' ? 'error' : m.level === 'warn' || m.level === 'error' ? m.level : 'log'
    linkLogs.append(props.linkId, { level, message: String(m.message ?? ''), time: Date.now() })
  }
}

// One shared host listener routes messages to this iframe (see hostMessageRouter).
let unregisterMsg: (() => void) | null = null
if (import.meta.client) {
  unregisterMsg = registerFrameHandler({
    matches: (w) => w === iframeEl.value?.contentWindow,
    handle: onMessage
  })
}

// On code change Vue swaps the iframe (frameKey); the new document re-handshakes
// via 'ready' and re-registers its feed. Nothing extra to clear here.

onBeforeUnmount(() => {
  bus.unregisterLink(props.linkId)
  unregisterMsg?.()
})
</script>

<template>
  <iframe
    :key="frameKey"
    ref="iframeEl"
    :srcdoc="SANDBOX_SRCDOC"
    sandbox="allow-scripts"
    class="hidden"
    :title="$t('links.iframeTitle')"
  />
</template>
