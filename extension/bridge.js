// Page <-> extension bridge. Runs only on Nexow origins (see manifest).
// Requests are namespaced by `source` so no other script on the page is mistaken
// for either side.
const PAGE = 'nexow-page'
const EXT = 'nexow-ext'

function reply(message) {
  window.postMessage({ source: EXT, ...message }, window.location.origin)
}

window.addEventListener('message', async (event) => {
  if (event.source !== window || event.origin !== window.location.origin) return
  const data = event.data
  if (!data || data.source !== PAGE) return
  try {
    const result = await chrome.runtime.sendMessage({ type: data.type, host: data.host })
    reply({ type: `${data.type}:ok`, id: data.id, result })
  } catch (err) {
    reply({ type: `${data.type}:error`, id: data.id, error: String(err?.message || err) })
  }
})

// Service worker -> page (the OAuth tab opened / closed).
chrome.runtime.onMessage.addListener((message) => {
  if (message && message.to === 'page') reply(message.payload)
})

reply({ type: 'ready', version: chrome.runtime.getManifest().version })
