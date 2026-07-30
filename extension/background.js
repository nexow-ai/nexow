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
