<script setup lang="ts">
// One <video>/<audio> element for a room live session: a REMOTE LiveKit track (viewers) is
// attached with track.attach(), which also handles LiveKit's adaptive-stream sizing; a LOCAL
// MediaStreamTrack (the host's own preview) is just set as the element's source. Detached on
// change and on unmount, so a track never stays bound to a dead element.
import type { RemoteTrack } from 'livekit-client'

const props = withDefaults(defineProps<{
  remote?: RemoteTrack | null
  local?: MediaStreamTrack | null
  kind?: 'video' | 'audio'
  /** Mirror (the host's own camera, like a mirror). */
  mirror?: boolean
  fit?: 'contain' | 'cover'
}>(), { remote: null, local: null, kind: 'video', mirror: false, fit: 'contain' })

const el = ref<HTMLMediaElement | null>(null)
let attached: RemoteTrack | null = null

function bind(): void {
  const node = el.value
  if (!node) return
  if (attached && attached !== props.remote) {
    attached.detach(node)
    attached = null
  }
  if (props.remote) {
    if (attached !== props.remote) {
      props.remote.attach(node)
      attached = props.remote
    }
    return
  }
  const current = node.srcObject as MediaStream | null
  if (current && typeof current.getTracks === 'function' && current.getTracks()[0] === props.local) return
  if (!props.local || typeof MediaStream !== 'function') {
    node.srcObject = null
    return
  }
  try {
    node.srcObject = new MediaStream([props.local])
    void node.play()?.catch(() => {})
  } catch {
    // Not a live track (an ended one, or a test double): nothing to show.
    node.srcObject = null
  }
}

watch(() => [props.remote, props.local, el.value] as const, bind, { flush: 'post' })
onMounted(bind)
onBeforeUnmount(() => {
  if (attached && el.value) attached.detach(el.value)
  attached = null
  if (el.value) el.value.srcObject = null
})
</script>

<template>
  <audio v-if="kind === 'audio'" ref="el" autoplay class="hidden" />
  <video
    v-else
    ref="el"
    autoplay
    muted
    playsinline
    class="size-full"
    :class="[fit === 'cover' ? 'object-cover' : 'object-contain', mirror ? '-scale-x-100' : '']"
  />
</template>
