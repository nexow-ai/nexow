<script setup lang="ts">
// /embed/kwami — Kwami's avatar, full frame, for the mobile app's WebView.
//
// No session, no token, no account: the app owns the settings and the voice call, and
// drives this page over a message bridge (~/kwami/embedBridge):
//
//   app → page   window.nexowKwami.post({ type: 'config' | 'state' | 'level', … })
//   page → app   the `nexowKwami` JavaScript handler: { type: 'ready' | 'error' | 'tap' | 'catalog' }
//
// Opened in a plain browser it simply shows the default Kwami, which is also how it is
// looked at during development.
import { defaultAvatarConfig } from '~/kwami/avatarConfig'
import { EMBED_BRIDGE_NAME, embedConfig, readEmbedMessage, type EmbedOutbound, type EmbedPreset } from '~/kwami/embedBridge'
import type { KwamiRendererId } from '~/kwami/avatarConfig'
import type { AvatarVoiceState } from '~/kwami/voice/voiceMachine'

definePageMeta({ layout: false })
useHead({
  title: 'Kwami · Nexow',
  meta: [
    { name: 'viewport', content: 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover' },
    { name: 'referrer', content: 'no-referrer' },
    { name: 'robots', content: 'noindex, nofollow' }
  ],
  // The app's own surface shows through a `transparent` scene.
  style: [{ innerHTML: 'html,body,#__nuxt{background:transparent!important;margin:0;height:100%;overflow:hidden;overscroll-behavior:none}' }]
})

type Handler = { callHandler?: (name: string, ...args: unknown[]) => unknown }
type Host = Window & { flutter_inappwebview?: Handler } & Record<string, unknown>

const initial = embedConfig(undefined, defaultAvatarConfig())
const blob = shallowRef(initial.blob)
const avatar = shallowRef(initial.avatar)
const state = ref<AvatarVoiceState>('idle')
const level = ref(0)
/** The last thing the page has to say, repeated when the app's bridge comes up late. */
let lastStatus: EmbedOutbound | null = null

function send(message: EmbedOutbound) {
  try {
    void (window as unknown as Host).flutter_inappwebview?.callHandler?.(EMBED_BRIDGE_NAME, message)
  } catch {}
}

function report(message: EmbedOutbound) {
  lastStatus = message
  send(message)
}

function post(raw: unknown) {
  const message = readEmbedMessage(raw)
  if (!message) return false
  if (message.type === 'config') {
    blob.value = message.blob
    avatar.value = message.avatar
  } else if (message.type === 'state') {
    state.value = message.state
  } else {
    level.value = message.level
  }
  return true
}

/** Kept for the same reason as the status: the library can load before the bridge. */
let catalog: EmbedOutbound | null = null
function onCatalog(presets: EmbedPreset[]) {
  catalog = { type: 'catalog', presets }
  send(catalog)
}

const onBridgeReady = () => {
  if (catalog) send(catalog)
  if (lastStatus) send(lastStatus)
}

onMounted(() => {
  ;(window as unknown as Host)[EMBED_BRIDGE_NAME] = { post }
  window.addEventListener('flutterInAppWebViewPlatformReady', onBridgeReady)
})

onBeforeUnmount(() => {
  window.removeEventListener('flutterInAppWebViewPlatformReady', onBridgeReady)
  delete (window as unknown as Host)[EMBED_BRIDGE_NAME]
})

const onReady = (renderer: KwamiRendererId, path: 'gl' | 'cpu') => report({ type: 'ready', renderer, path })
const onFailed = (reason: string) => report({ type: 'error', reason })
</script>

<template>
  <main class="kwami-embed" aria-label="Kwami">
    <ClientOnly>
      <KwamiEmbedStage
        :blob="blob"
        :avatar="avatar"
        :state="state"
        :level="level"
        @ready="onReady"
        @failed="onFailed"
        @catalog="onCatalog"
        @tap="send({ type: 'tap' })"
      />
    </ClientOnly>
  </main>
</template>

<style scoped>
.kwami-embed {
  position: fixed;
  inset: 0;
  background: transparent;
}
</style>
