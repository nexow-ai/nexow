// A widget's first icon, picked by its first build and drawn by the first browser that can.
//
// The naming call returns a CHOICE — a symbol or an emoji on a colour (~/widgets/iconChoice).
// Turning it into the `icon` every reader uses (an https square — the contract the phone
// depends on, ~/widgets/widgetIcon) needs a canvas and the emoji font, which only a browser
// has. So:
//
//   - signed in, cloud storage: draw the 512px square, upload it under the owner's folder
//     (the bucket the icon editors already use) and file it as `icon`;
//   - anywhere it cannot be uploaded (privacy mode, signed out, a shared screen), or when a
//     server build made the choice: park it as `iconPending`, which the UI previews in memory
//     and the next capable browser draws.
//
// An icon someone already chose is NEVER replaced: the auto icon is a default, not a
// decision.

import { getWidgetRecord, setWidgetIcon, setWidgetIconPending } from '~/widgets/db'
import { iconChoiceOf, parseIconPending, type WidgetIconPending } from '~/widgets/iconChoice'
import type { WidgetIconChoice } from '~/widgets/pwa/iconPalette'
import type { WidgetIconSpec } from '~/widgets/widgetIcon'
import { isCloudMode } from '~/sync/mode'

/** The slice of the storage client this needs (tests stand in for it). */
export interface AutoIconStorage {
  from(bucket: string): {
    upload(path: string, file: Blob, options: { contentType: string; cacheControl: string; upsert: boolean }): Promise<{ error: unknown }>
    getPublicUrl(path: string): { data: { publicUrl: string } }
  }
}

export interface AutoIconDeps {
  userId: string | null
  storage: AutoIconStorage | null
  /** Whether this device may upload (cloud storage, not privacy mode). */
  canUpload: boolean
  /** Draws the square; injected so node tests need no canvas. */
  render?: (choice: Omit<WidgetIconPending, 'at'>) => Promise<Blob>
  now?: () => number
}

async function renderSquare(choice: Omit<WidgetIconPending, 'at'>): Promise<Blob> {
  const { renderWidgetIconSquare } = await import('~/widgets/pwa/iconRender')
  return renderWidgetIconSquare(iconChoiceOf(choice))
}

/**
 * Give a widget its first icon, if it has none. Returns what was filed: the icon, the
 * pending choice, or null when the widget already had one (or does not exist).
 */
export async function applyAutoIcon(
  widgetId: string,
  choice: Omit<WidgetIconPending, 'at'>,
  deps: AutoIconDeps
): Promise<WidgetIconSpec | WidgetIconPending | null> {
  const record = await getWidgetRecord(widgetId)
  if (!record || record.icon) return null
  const now = deps.now?.() ?? Date.now()
  if (!deps.canUpload || !deps.userId || !deps.storage) {
    if (record.iconPending) return null
    const pending: WidgetIconPending = { ...choice, at: now }
    await setWidgetIconPending(widgetId, pending)
    return pending
  }
  const blob = await (deps.render ?? renderSquare)(choice)
  const bucket = deps.storage.from('profile-posts')
  // Same folder and naming as the icon editors (uploadWidgetIcons): owner-foldered writes,
  // public reads (0012), and a new file per choice so no cache can keep showing an old one.
  const path = `${deps.userId}/widget-icons/${widgetId}-${now}-auto-512.png`
  const { error } = await bucket.upload(path, blob, { contentType: 'image/png', cacheControl: '31536000', upsert: false })
  if (error) throw new Error('Could not upload the icon')
  const url = bucket.getPublicUrl(path).data.publicUrl
  // Re-read: a person may have picked an icon while this one was being drawn.
  const latest = await getWidgetRecord(widgetId)
  if (!latest || latest.icon) return null
  const icon: WidgetIconSpec = {
    kind: choice.kind,
    url,
    ...(choice.kind === 'emoji' ? { emoji: choice.emoji } : { glyph: choice.glyph }),
    background: choice.background,
    updatedAt: now
  }
  await setWidgetIcon(widgetId, icon)
  if (latest.iconPending) await setWidgetIconPending(widgetId, null)
  return icon
}

/**
 * File the icon a PERSON chose (the editor): drawn, uploaded and set, replacing whatever the
 * widget had — unlike the auto icon, this is a decision. Returns the filed icon.
 */
export async function saveChosenIcon(
  widgetId: string,
  choice: WidgetIconChoice,
  deps: AutoIconDeps & { renderChoice?: (choice: WidgetIconChoice) => Promise<Blob> }
): Promise<WidgetIconSpec> {
  if (!deps.canUpload || !deps.userId || !deps.storage) throw new Error('Sign in to set an icon')
  const now = deps.now?.() ?? Date.now()
  const render = deps.renderChoice ?? (async (c: WidgetIconChoice) => {
    const { renderWidgetIconSquare } = await import('~/widgets/pwa/iconRender')
    return renderWidgetIconSquare(c)
  })
  const blob = await render(choice)
  const bucket = deps.storage.from('profile-posts')
  const path = `${deps.userId}/widget-icons/${widgetId}-${now}-square-512.png`
  const { error } = await bucket.upload(path, blob, { contentType: 'image/png', cacheControl: '31536000', upsert: false })
  if (error) throw new Error('Could not upload the icon')
  const url = bucket.getPublicUrl(path).data.publicUrl
  const icon: WidgetIconSpec = {
    kind: choice.kind,
    url,
    ...(choice.kind === 'emoji' ? { emoji: choice.emoji, background: choice.background } : {}),
    ...(choice.kind === 'glyph' ? { glyph: choice.glyph, background: choice.background } : {}),
    updatedAt: now
  }
  await setWidgetIcon(widgetId, icon)
  const record = await getWidgetRecord(widgetId)
  if (record?.iconPending) await setWidgetIconPending(widgetId, null)
  return icon
}

/**
 * File the icon a PERSON chose where nothing can be uploaded (privacy mode, signed out): kept
 * as the pending choice — what this device shows, and what the first browser that can upload
 * draws (consumePendingIcon). It replaces an uploaded icon too: the person's latest choice is
 * the icon. A photo cannot wait like that (its pixels live nowhere the record can point to).
 */
export async function saveChosenIconLocally(
  widgetId: string,
  choice: WidgetIconChoice,
  now = Date.now()
): Promise<WidgetIconPending> {
  if (choice.kind === 'image') throw new Error(PHOTO_NEEDS_UPLOAD)
  const pending: WidgetIconPending = choice.kind === 'emoji'
    ? { kind: 'emoji', emoji: choice.emoji, background: choice.background, at: now }
    : { kind: 'glyph', glyph: choice.glyph, background: choice.background, at: now }
  await setWidgetIconPending(widgetId, pending)
  const record = await getWidgetRecord(widgetId)
  if (record?.icon) await setWidgetIcon(widgetId, null)
  return pending
}

/** saveChosenIconLocally's refusal of a photo, so the editor can say why. */
export const PHOTO_NEEDS_UPLOAD = 'photo-icon-needs-upload'

/** Draw a choice a server build (or a device that could not upload) left pending. */
export async function consumePendingIcon(widgetId: string, deps: AutoIconDeps): Promise<WidgetIconSpec | null> {
  if (!deps.canUpload) return null
  const record = await getWidgetRecord(widgetId)
  if (!record || record.icon) {
    if (record?.icon && record.iconPending) await setWidgetIconPending(widgetId, null)
    return null
  }
  const pending = parseIconPending(record.iconPending)
  if (!pending) return null
  const { at: _at, ...choice } = pending
  const filed = await applyAutoIcon(widgetId, choice, deps)
  return filed && 'url' in filed ? filed : null
}

/** The live dependencies: the signed-in user, the storage client, the storage mode. */
export function useWidgetAutoIcon() {
  const client = useSupabaseClient()
  const user = useSupabaseUser()
  const deps = (): AutoIconDeps => {
    const userId = (user.value as { sub?: string; id?: string } | null)?.sub
      ?? (user.value as { id?: string } | null)?.id
      ?? null
    return {
      userId,
      storage: client.storage as unknown as AutoIconStorage,
      canUpload: isCloudMode() && !!userId
    }
  }
  // The rows, header and tile read icons from this map (useWidgetThumbnails), loaded once a
  // session — so whatever is filed here is mirrored into it straight away.
  const icons = useState<Record<string, string>>('nexow-widget-icons', () => ({}))
  const previews = useState<Record<string, string>>('nexow-widget-icon-previews', () => ({}))
  const remember = (widgetId: string, filed: WidgetIconSpec | WidgetIconPending | null) => {
    if (filed && 'url' in filed) {
      icons.value = { ...icons.value, [widgetId]: filed.url }
      if (previews.value[widgetId]) {
        const next = { ...previews.value }
        delete next[widgetId]
        previews.value = next
      }
    }
    return filed
  }
  /** A choice kept pending on purpose: shown from memory, over any uploaded icon. */
  const rememberPending = async (widgetId: string, pending: WidgetIconPending) => {
    const nextIcons = { ...icons.value }
    delete nextIcons[widgetId]
    icons.value = nextIcons
    try {
      const { previewWidgetIcon } = await import('~/widgets/pwa/iconRender')
      previews.value = { ...previews.value, [widgetId]: (await previewWidgetIcon(iconChoiceOf(pending))).icon }
    } catch {
      // No canvas: the choice is still filed, and shows after the next load.
    }
    return pending
  }
  return {
    canUpload: () => deps().canUpload,
    apply: async (widgetId: string, choice: Omit<WidgetIconPending, 'at'>) =>
      remember(widgetId, await applyAutoIcon(widgetId, choice, deps())),
    consumePending: async (widgetId: string) =>
      remember(widgetId, await consumePendingIcon(widgetId, deps())),
    /** A person's choice: uploaded where this device can, otherwise kept pending (and shown). */
    save: async (widgetId: string, choice: WidgetIconChoice): Promise<WidgetIconSpec | WidgetIconPending> => {
      const d = deps()
      if (d.canUpload) return remember(widgetId, await saveChosenIcon(widgetId, choice, d)) as WidgetIconSpec
      return rememberPending(widgetId, await saveChosenIconLocally(widgetId, choice))
    }
  }
}
