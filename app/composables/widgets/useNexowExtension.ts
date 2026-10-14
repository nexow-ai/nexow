// Page side of the Nexow browser extension (see extension/bridge.js).
//
// The extension is optional. `present` flips true once its bridge announces itself;
// without it everything here is a no-op and the embed ladder behaves as before.
import { ref, readonly } from 'vue'

const PAGE = 'nexow-page'
const EXT = 'nexow-ext'

const present = ref(false)
/** Bumped each time the user's OAuth tab closes — embeds watch it to reload. */
const oauthDoneTick = ref(0)
let listening = false

function onMessage(event: MessageEvent): void {
  if (event.source !== window || event.origin !== window.location.origin) return
  const data = event.data as { source?: string; type?: string } | null
  if (!data || data.source !== EXT) return
  if (data.type === 'ready') present.value = true
  else if (data.type === 'oauth:done') oauthDoneTick.value++
}

function listen(): void {
  if (listening || typeof window === 'undefined') return
  listening = true
  window.addEventListener('message', onMessage)
}

export function useNexowExtension() {
  listen()
  /** Tell the extension this tab holds an embed, so OAuth hops out of its frames. */
  function registerEmbed(host: string): void {
    if (!present.value || typeof window === 'undefined') return
    window.postMessage({ source: PAGE, type: 'embed:allow', id: host, host }, window.location.origin)
  }
  return { present: readonly(present), oauthDoneTick: readonly(oauthDoneTick), registerEmbed }
}
