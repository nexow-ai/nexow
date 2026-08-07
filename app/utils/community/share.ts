// Social sharing for public links (posts /p/<id>, profiles /<username>).
// Pure link building lives here; menu assembly (i18n labels, copy toast) is
// useShareMenu's job. WhatsApp has no separate url param so the link rides
// inside `text`; mailto navigates in place (a popup would leave a blank tab
// behind); every other target opens as a web intent in a new tab.

export interface SharePayload {
  /** Absolute public URL being shared. */
  url: string
  /** Short message that rides along on targets that support one. */
  text?: string
  /** Subject-style title (email subject, Reddit title, native sheet). */
  title?: string
}

export interface ShareTarget {
  id: 'whatsapp' | 'telegram' | 'x' | 'facebook' | 'linkedin' | 'reddit'
  label: string
  icon: string
  href: (payload: SharePayload) => string
}

const enc = encodeURIComponent

export const SHARE_TARGETS: ShareTarget[] = [
  {
    id: 'whatsapp',
    label: 'WhatsApp',
    icon: 'i-simple-icons-whatsapp',
    href: (p) => `https://wa.me/?text=${enc(p.text ? `${p.text}\n${p.url}` : p.url)}`
  },
  {
    id: 'telegram',
    label: 'Telegram',
    icon: 'i-simple-icons-telegram',
    href: (p) => `https://t.me/share/url?url=${enc(p.url)}${p.text ? `&text=${enc(p.text)}` : ''}`
  },
  {
    id: 'x',
    label: 'X',
    icon: 'i-simple-icons-x',
    href: (p) => `https://x.com/intent/post?url=${enc(p.url)}${p.text ? `&text=${enc(p.text)}` : ''}`
  },
  {
    id: 'facebook',
    label: 'Facebook',
    icon: 'i-simple-icons-facebook',
    href: (p) => `https://www.facebook.com/sharer/sharer.php?u=${enc(p.url)}`
  },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    icon: 'i-simple-icons-linkedin',
    href: (p) => `https://www.linkedin.com/sharing/share-offsite/?url=${enc(p.url)}`
  },
  {
    id: 'reddit',
    label: 'Reddit',
    icon: 'i-simple-icons-reddit',
    href: (p) => `https://www.reddit.com/submit?url=${enc(p.url)}${p.title ? `&title=${enc(p.title)}` : ''}`
  }
]

export function emailShareHref(p: SharePayload): string {
  return `mailto:?subject=${enc(p.title ?? '')}&body=${enc(p.text ? `${p.text}\n\n${p.url}` : p.url)}`
}

/** Web Share API — the OS sheet reaches every installed app (mobile browsers
 *  and some desktops); menus offer it first and fall back to web intents. */
export function canNativeShare(): boolean {
  return import.meta.client && typeof navigator !== 'undefined' && typeof navigator.share === 'function'
}

/** True when the payload was handed to the OS sheet; cancel or unsupported = false. */
export async function nativeShare(payload: SharePayload): Promise<boolean> {
  if (!canNativeShare()) return false
  try {
    await navigator.share({ url: payload.url, text: payload.text, title: payload.title })
    return true
  } catch {
    return false
  }
}

/**
 * Hand FILES to the OS share sheet — how a recording reaches Messages, Photos,
 * Slack or AirDrop without a round trip through the server.
 *
 * `canShare({ files })` is the only honest test: some Android builds expose
 * `navigator.share` but reject files at call time, and the sheet also refuses
 * types it doesn't recognise. Callers must hide the control when this returns
 * false rather than letting the user click into a silent no-op.
 */
export function canNativeShareFiles(files: File[]): boolean {
  if (!import.meta.client || typeof navigator === 'undefined') return false
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false
  try {
    return navigator.canShare({ files })
  } catch {
    return false
  }
}

/** True when the files were handed to the OS sheet; cancel or unsupported = false. */
export async function nativeShareFiles(
  files: File[],
  meta: { title?: string; text?: string } = {}
): Promise<boolean> {
  if (!canNativeShareFiles(files)) return false
  try {
    await navigator.share({ files, title: meta.title, text: meta.text })
    return true
  } catch {
    // AbortError (the user dismissed the sheet) is indistinguishable from a real
    // failure here, and neither is worth an error toast on a share action.
    return false
  }
}

export function openShareTarget(href: string): void {
  if (!import.meta.client) return
  if (href.startsWith('mailto:')) {
    window.location.href = href
    return
  }
  window.open(href, '_blank', 'noopener,noreferrer')
}
