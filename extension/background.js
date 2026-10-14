// "Save to Nexow" — the desktop half of inbound sharing.
//
// Web Share Target (manifest.share_target) only fires from an OS share sheet,
// which desktop browsers barely use: nobody hits "share" on youtube.com in a
// tab. This extension is the desktop equivalent — a toolbar button and a
// right-click entry that open the SAME /share route the phone share sheet does.
// It holds no credentials and talks to no API: it opens a URL, and the web app
// does the rest.

const DEFAULT_BASE_URL = 'https://nexow.ai'

const MENUS = [
  { id: 'nexow-save-page', title: 'Save page to Nexow', contexts: ['page', 'selection'] },
  { id: 'nexow-save-link', title: 'Save link to Nexow', contexts: ['link'] },
  { id: 'nexow-save-media', title: 'Save to Nexow', contexts: ['image', 'video', 'audio'] }
]

async function baseUrl() {
  try {
    const stored = await chrome.storage.sync.get('baseUrl')
    const value = typeof stored?.baseUrl === 'string' ? stored.baseUrl.trim().replace(/\/+$/, '') : ''
    return value || DEFAULT_BASE_URL
  } catch {
    return DEFAULT_BASE_URL
  }
}

function shareUrl(base, url, title) {
  const target = new URL('/share', base)
  target.searchParams.set('url', url)
  if (title) target.searchParams.set('title', title)
  return target.toString()
}

async function openShare(url, title) {
  if (!url || !/^https?:\/\//i.test(url)) return
  chrome.tabs.create({ url: shareUrl(await baseUrl(), url, title) })
}

chrome.runtime.onInstalled.addListener(() => {
  // removeAll first: onInstalled also fires on update, and creating a menu that
  // already exists throws.
  chrome.contextMenus.removeAll(() => {
    for (const menu of MENUS) chrome.contextMenus.create(menu)
  })
})

chrome.contextMenus.onClicked.addListener((info, tab) => {
  // Prefer the thing actually right-clicked; fall back to the page it is on.
  const url = info.linkUrl || info.srcUrl || info.pageUrl || tab?.url
  void openShare(url, info.linkUrl || info.srcUrl ? '' : tab?.title || '')
})

// Toolbar click saves the current tab. `activeTab` grants url/title access for
// exactly this click, so the extension never needs standing host permissions.
chrome.action.onClicked.addListener((tab) => {
  void openShare(tab?.url, tab?.title || '')
})

// ---------------------------------------------------------------------------
// OAuth hand-off. A sign-in page inside a widget frame is the wrong place to
// authenticate (providers refuse it, and the user can't see the address). A frame
// navigating to one is opened in a real tab instead; the page reloads the frame
// when that tab closes.
// ---------------------------------------------------------------------------
const OAUTH_PATH = /\/(oauth2?|authorize|openid)(\/|$)|\/o\/oauth2\/|\/login\/oauth|\/dialog\/oauth/i

function looksLikeOAuth(raw) {
  let url
  try { url = new URL(raw) } catch { return false }
  if (!/^https?:$/.test(url.protocol)) return false
  const q = url.searchParams
  if (q.has('client_id') && (q.has('response_type') || q.has('redirect_uri') || q.has('scope'))) return true
  return OAUTH_PATH.test(url.pathname) && q.has('redirect_uri')
}

async function sessionMap(key) {
  return (await chrome.storage.session.get(key))[key] || {}
}

chrome.webNavigation.onBeforeNavigate.addListener(async (details) => {
  if (details.frameId === 0 || !looksLikeOAuth(details.url)) return
  if (!(await sessionMap('embedTabs'))[details.tabId]) return
  const tab = await chrome.tabs.create({ url: details.url, openerTabId: details.tabId, active: true })
  const oauthTabs = await sessionMap('oauthTabs')
  oauthTabs[tab.id] = details.tabId
  await chrome.storage.session.set({ oauthTabs })
  chrome.tabs.sendMessage(details.tabId, { to: 'page', payload: { type: 'oauth:opened', url: details.url } }).catch(() => {})
})

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const oauthTabs = await sessionMap('oauthTabs')
  const opener = oauthTabs[tabId]
  if (opener === undefined) return
  delete oauthTabs[tabId]
  await chrome.storage.session.set({ oauthTabs })
  chrome.tabs.sendMessage(opener, { to: 'page', payload: { type: 'oauth:done' } }).catch(() => {})
})

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || sender.id !== chrome.runtime.id || sender.tab?.id === undefined) return
  if (message.type === 'embed:allow') {
    void (async () => {
      const tabs = await sessionMap('embedTabs')
      tabs[sender.tab.id] = true
      await chrome.storage.session.set({ embedTabs: tabs })
    })().then(() => sendResponse({ ok: true }))
    return true
  }
})
