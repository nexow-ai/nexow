// The device's anonymous viewer token.
//
// Signed-in viewers are deduped by their profile id; everyone else is deduped by
// this. Minted once and kept, so a refresh, a second tab and a back-button return
// all count as the same person. It is deliberately weak — it makes a view count
// resistant to reloads, not to someone determined to inflate it.
//
// Shared by listings (useAssetSocial) and posts (useRecordPostView) on purpose:
// one device is one viewer, whichever surface it looks at.

const VIEWER_KEY_STORAGE = 'nexow-viewer-key'

/** The token, or '' when there is no storage to keep one in. */
export function viewerKey(): string {
  if (!import.meta.client) return ''
  try {
    const existing = localStorage.getItem(VIEWER_KEY_STORAGE)
    if (existing) return existing
    const minted = (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2)).replace(/-/g, '')
    localStorage.setItem(VIEWER_KEY_STORAGE, minted)
    return minted
  } catch {
    // Private-mode storage refusal. The view still counts for signed-in viewers;
    // an anonymous one is simply not RECORDED (the RPC inserts nothing without
    // either identity). Better than throwing on the way into a page.
    return ''
  }
}
