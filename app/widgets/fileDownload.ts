// ctx.files.download — the host half of "save this file on my device".
//
// A widget runs in a sandbox="allow-scripts" iframe: no allow-downloads, no popups. The
// browser silently drops every download it starts — `<a download href="blob:…">`, even
// on a real click, and window.open. allow-downloads is deliberately NOT added: any
// widget in the feed could then drop files on a viewer who only scrolled past it. The
// frame hands the bytes up instead, and the HOST saves them, where it can check that
// the user asked for it:
//
//   - in the mobile app's WebView, the app takes the file (the `nexowFileDownload`
//     handler, nexow-mobile widget_frame.dart) and opens the system sheet — Save to
//     Files, Drive, AirDrop. A WebView cannot save a blob: download itself;
//   - in a browser, right away when the click that asked for it is still live
//     (user activation propagates from the frame to the host page), otherwise behind
//     a "Save" button on a toast — so a widget can convert for a minute after the
//     click and still deliver, but can never save a file nobody asked for.

import { notify } from '~/utils/notify'

/** The app's WebView handler (nexow-mobile). */
export const MOBILE_DOWNLOAD_HANDLER = 'nexowFileDownload'

/** Over this, a file is not a widget export. Keeps a runaway loop from filling a disk
 *  (and the base64 hop to the app from a huge string). */
export const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024

/** How long an older app gets to answer before it is taken not to know the handler. */
const MOBILE_ANSWER_MS = 8000

export class FileDownloadError extends Error {}

/** A file name a device can save: no folders, no control or reserved characters, an
 *  extension kept when the name has to be cut. */
export function safeDownloadName(raw: unknown): string {
  const base = (typeof raw === 'string' ? raw : '').split(/[/\\]/).pop() ?? ''
  // eslint-disable-next-line no-control-regex
  let name = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '')
  if (!name) name = 'download'
  if (name.length > 120) {
    const dot = name.lastIndexOf('.')
    const ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : ''
    name = name.slice(0, 120 - ext.length) + ext
  }
  return name
}

interface InAppWebViewBridge {
  callHandler?: (name: string, ...args: unknown[]) => unknown
}

interface DownloadEnv {
  win?: Window & { flutter_inappwebview?: InAppWebViewBridge }
  /** Tests: the anchor click, and the user-activation read. */
  saveInBrowser?: (blob: Blob, name: string) => void
  userActive?: () => boolean
  /** The app's translator (files.widgetDownload.*); English without one. */
  t?: (key: string, named?: Record<string, unknown>) => string
}

const ENGLISH: Record<string, string> = {
  'files.widgetDownload.ready': '{name} is ready',
  'files.widgetDownload.readyBody': 'Your widget prepared a file to save on this device.',
  'files.widgetDownload.save': 'Save'
}

function base64Of(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

function anchorSave(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Safari reads the blob after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

function browserUserActive(win: Window | undefined): boolean {
  const ua = (win?.navigator as Navigator & { userActivation?: { isActive: boolean } } | undefined)?.userActivation
  // No API (older Safari): the browser's own popup/download rules decide.
  return ua ? ua.isActive : true
}

/**
 * Save [blob] as [rawName] on the user's device. Resolves with how it went:
 * 'saved' (handed to the browser or the app), 'offered' (a toast holds a Save button
 * because the click that asked for it had expired).
 */
export async function deliverDownload(blob: Blob, rawName: unknown, env: DownloadEnv = {}): Promise<'saved' | 'offered'> {
  const win = env.win ?? (typeof window === 'undefined' ? undefined : window as DownloadEnv['win'])
  if (!(blob instanceof Blob)) throw new FileDownloadError('ctx.files.download needs the file contents (a Blob, ArrayBuffer, typed array or string).')
  if (!blob.size) throw new FileDownloadError('ctx.files.download: the file is empty.')
  if (blob.size > MAX_DOWNLOAD_BYTES) {
    throw new FileDownloadError(`ctx.files.download: the file is ${(blob.size / 1048576).toFixed(1)} MB; a widget can save up to ${MAX_DOWNLOAD_BYTES / 1048576} MB.`)
  }
  const name = safeDownloadName(rawName)

  const bridge = win?.flutter_inappwebview
  if (bridge && typeof bridge.callHandler === 'function') {
    const data = base64Of(new Uint8Array(await blob.arrayBuffer()))
    const answer = await Promise.race([
      Promise.resolve(bridge.callHandler(MOBILE_DOWNLOAD_HANDLER, { name, mime: blob.type || 'application/octet-stream', data })).catch(() => null),
      new Promise((resolve) => setTimeout(() => resolve(null), MOBILE_ANSWER_MS))
    ])
    if (answer && typeof answer === 'object' && (answer as { ok?: unknown }).ok === true) return 'saved'
    const reason = answer && typeof answer === 'object' && typeof (answer as { error?: unknown }).error === 'string'
      ? (answer as { error: string }).error
      : 'This version of the app cannot save files from a widget yet. Update the app, or open the widget on the web.'
    throw new FileDownloadError(reason)
  }

  const save = env.saveInBrowser ?? anchorSave
  const active = env.userActive ?? (() => browserUserActive(win))
  if (active()) {
    save(blob, name)
    return 'saved'
  }
  // The click is too far back for the browser to accept a download: let the user give
  // a fresh one. Kept up until acted on — the file is what they were waiting for.
  const t = env.t ?? ((key: string, named?: Record<string, unknown>) =>
    (ENGLISH[key] ?? key).replace(/\{(\w+)\}/g, (_, k: string) => String(named?.[k] ?? '')))
  notify({
    level: 'info',
    title: t('files.widgetDownload.ready', { name }),
    description: t('files.widgetDownload.readyBody'),
    source: 'widget',
    record: false,
    duration: 0,
    force: true,
    actions: [{ label: t('files.widgetDownload.save'), onClick: () => save(blob, name) }]
  })
  return 'offered'
}
