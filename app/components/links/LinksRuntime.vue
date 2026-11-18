<script setup lang="ts">
// Runs ONE Link's code inside the same sandboxed iframe used for widgets, but in
// 'link' mode (the module exports connect(ctx) instead of render(ctx)). The
// iframe is invisible — a Link only wires events, it has no UI. We register a
// `feed` with the routing hub so the hub can push source events in, and forward
// the Link's toA/toB outputs back to the hub for delivery into the target widget.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { SANDBOX_VERSION, sandboxSrcdoc, hash } from '~/widgets/sandbox'
import { ENTRY_PATH } from '~/widgets/files'
import { linkWidgetFiles } from '~/widgets/moduleGraph'
import { registerFrameHandler } from '~/widgets/hostMessageRouter'
import { remoteFrame, frameOrigin, frameTarget } from '~/widgets/sandbox/origin'
import { useWidgetBus } from '~/composables/links/useWidgetBus'
import { useLinkLogs } from '~/composables/links/useLinkLogs'

const props = defineProps<{ linkId: string; code: string }>()

const bus = useWidgetBus()
const linkLogs = useLinkLogs()
const iframeEl = ref<HTMLIFrameElement | null>(null)

// Recreate the iframe whenever the Link code changes (fresh, clean document).
// length + hash avoids a 32-bit hash collision sharing a key across two bodies.
//
// SANDBOX_VERSION is part of the key for the same reason it is part of the widget
// frameKey (see its docstring in ~/widgets/sandbox): changing the srcdoc glue must
// recreate ALREADY-MOUNTED frames, even when the Link's code is untouched. Without
// it a long-lived session kept running old glue against a new init contract, and
// only a full reload fixed it.
const remote = computed(() => remoteFrame(`link:${props.linkId}`))
const frameKey = computed(() => `${SANDBOX_VERSION}:${props.code.length}.${hash(props.code)}`)

function post(msg: Record<string, unknown>) {
  iframeEl.value?.contentWindow?.postMessage({ __nexow: true, ...msg }, frameTarget(iframeEl.value))
}

// A wire's iframe is not usable the moment it exists. Until the srcdoc document loads,
// `contentWindow` is still the initial about:blank and anything posted there is gone;
// and once it does load, its module is imported asynchronously, so connect() has not
// registered a handler yet. Two queues cover the two halves — this one, and the
// sandbox's own (see SANDBOX_VERSION v32) — so from the moment the hub knows about this
// wire, nothing aimed at it is dropped.
//
// This is why the hub registration below happens at SETUP rather than on 'ready': the
// event that most needs to survive is the very first one, fired by a user going
// straight from generating a wire to trying it out, while the frame is still booting.
// Registering late meant the hub had no runtime to route to and the event went nowhere
// — which reads exactly like a wire that does not work.
let frameReady = false
const queued: [from: 'A' | 'B', topic: string, payload: unknown, trace: string | undefined][] = []

// Push a source-side event into the Wire iframe; its connect() handlers run it. The
// trace rides along so that whatever connect() sends back out is recognised as the same
// propagation (see the loop-guard note in useWidgetBus).
function feed(from: 'A' | 'B', topic: string, payload: unknown, trace?: string) {
  if (!frameReady) {
    // Bounded: a wire whose frame never boots must not grow this without limit.
    if (queued.length < 200) queued.push([from, topic, payload, trace])
    return
  }
  post({ type: 'link:in', from, topic, payload, trace })
}

// A code change swaps the iframe, so the next document has to re-handshake before it
// can be posted to — anything sent in between would go to a frame that is on its way out.
watch(frameKey, () => {
  frameReady = false
})

bus.registerLink(props.linkId, feed)

function onMessage(e: MessageEvent) {
  if (e.source !== iframeEl.value?.contentWindow) return
  const m = e.data
  if (!m || m.__nexow !== true) return
  if (m.type === 'ready') {
    // Fresh document: boot the wire's code in link mode, then release the backlog.
    // A Wire is one module by construction, so it links to a bare entry URL with no
    // import map — the same path a single-file widget takes.
    const linked = linkWidgetFiles([{ path: ENTRY_PATH, code: props.code }], 'link')
    post({
      type: 'init',
      mode: 'link',
      theme: null,
      ...(linked.ok ? { entryUrl: linked.linked.entryUrl } : { linkError: linked.error })
    })
    frameReady = true
    const backlog = queued.splice(0, queued.length)
    for (const [from, topic, payload, trace] of backlog) feed(from, topic, payload, trace)
  } else if (m.type === 'link:out') {
    const trace = typeof m.trace === 'string' && m.trace ? m.trace : undefined
    bus.emitFromLink(props.linkId, m.to === 'B' ? 'B' : 'A', String(m.topic), m.payload, trace)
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
    origin: () => frameOrigin(iframeEl.value),
    handle: onMessage
  })
}

// On code change Vue swaps the iframe (frameKey); the new document re-handshakes via
// 'ready' and is re-initialised. The hub registration is on the COMPONENT, not the
// document, so it survives the swap untouched — and the frameReady watcher above parks
// events for the moment the two frames overlap.

onBeforeUnmount(() => {
  // By identity: LinksHost elects one owner, but an ownership hand-over mounts the
  // replacement before this teardown runs, and unregistering by id alone would drop
  // the feed that just replaced ours.
  bus.unregisterLink(props.linkId, feed)
  unregisterMsg?.()
})
</script>

<template>
  <iframe
    :key="remote ? `${frameKey}:r` : frameKey"
    ref="iframeEl"
    :src="remote?.src"
    :srcdoc="remote ? undefined : sandboxSrcdoc()"
    :sandbox="remote ? remote.sandbox : 'allow-scripts'"
    class="hidden"
    :title="$t('links.iframeTitle')"
  />
</template>
