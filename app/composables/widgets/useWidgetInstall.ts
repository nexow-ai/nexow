// "Install as app", dashboard side.
//
// The sheet is hoisted to ONE host (components/widgets/install/Sheet.vue, mounted in
// AppWorkspace), the same stance as useSendWidgetPrivately: a widget box is transient and
// numerous, so it hands a request over instead of carrying a modal of its own. No useI18n
// here for the same reason: every widget box calls this, and the words belong to the sheet.

import { createWidgetRecord, getWidgetRecord, setWidgetIcon, setWidgetPwa, type LibraryEntry, type WidgetRecord } from '~/widgets/db'
import { flushOutbox, pendingWrites } from '~/sync/outbox'
import { isCloudMode } from '~/sync/mode'
import { widgetCollabId } from '~/sync/collabRouting'
import { hasCookieConsent } from '~/utils/cookieConsent'
import { deviceKey } from '~/devices/deviceIdentity'
import { WIDGET_ICON_GLYPH_NAMES } from '~/widgets/pwa/glyphs'
import { widgetAppOrigin } from '~/widgets/pwa/origin'
import { WIDGET_PWA_DEFAULT_ACCENT, cleanAppName, shortAppName, type WidgetPwaIdentity } from '~/widgets/pwa/identity'
import { defaultWidgetIconChoice, renderWidgetIcons, uploadWidgetIcons, type IconStorage, type WidgetIconChoice } from '~/widgets/pwa/iconRender'
import { widgetAppPath } from '~/widgets/pwa/contract'
import type { WidgetIconSpec } from '~/widgets/widgetIcon'

export interface WidgetInstallTarget {
  title: string
  /** A live widget, or… */
  widgetId?: string
  /** …a saved one, which gets a record of its own at the moment it is installed. */
  entry?: LibraryEntry
}

/** Why a widget can't be installed from here, in terms the sheet can word. */
export type WidgetInstallBlock = 'privacy' | 'empty' | null

export type WidgetAppTicketKind = 'same-device' | 'other-device'

/** Message the install page sends back to the sheet that opened it. */
export const WIDGET_APP_INSTALLED_MESSAGE = 'nexow:widget-app-installed'

export function useWidgetInstall() {
  const target = useState<WidgetInstallTarget | null>('nexow-widget-install-target', () => null)

  function start(next: WidgetInstallTarget): void {
    target.value = next
  }
  function close(): void {
    target.value = null
  }
  /** A shared screen's widgets aren't in the owner's docs, which is the only place an
   *  installed app can read from, so the option isn't shown for them at all. */
  function isOffered(widgetId: string): boolean {
    return !widgetCollabId(widgetId)
  }
  return { target, start, close, isOffered }
}

/** What stops this widget being installed, if anything. Installed apps read from the cloud,
 *  so a privacy-mode account's widgets, which live only on this device, can't reach one. */
export function widgetInstallBlock(record: Pick<WidgetRecord, 'versions'> | null | undefined, entry?: LibraryEntry): WidgetInstallBlock {
  if (!isCloudMode()) return 'privacy'
  const versions = entry?.versions ?? record?.versions
  return versions?.length ? null : 'empty'
}

/** The icon the sheet opens on: the widget's own, else a symbol on a colour. */
export function initialIconChoice(seed: string, icon: WidgetIconSpec | undefined): WidgetIconChoice {
  if (icon?.kind === 'emoji' && icon.emoji && icon.background) return { kind: 'emoji', emoji: icon.emoji, background: icon.background }
  if (icon?.kind === 'glyph' && icon.glyph && icon.background) return { kind: 'glyph', glyph: icon.glyph, background: icon.background }
  if (icon?.url) return { kind: 'image', url: icon.url }
  return defaultWidgetIconChoice(seed, WIDGET_ICON_GLYPH_NAMES)
}

/** The flush below reports success while an earlier flush is in the air, without having sent
 *  our writes (single-flight), so this keeps going until the queue is actually empty. */
async function drainOutbox(): Promise<void> {
  for (let attempt = 0; attempt < 12; attempt++) {
    await flushOutbox()
    if (pendingWrites() === 0) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

export interface PrepareWidgetAppInput {
  target: WidgetInstallTarget
  name: string
  choice: WidgetIconChoice
  /** False when the sheet's icon is unchanged, so it isn't drawn and uploaded again. */
  redraw: boolean
  accent?: string | null
  userId: string
  storage: IconStorage
  thumbnailFrom?: (fromId: string, toId: string) => Promise<void>
}

/**
 * Draw the icons, write the identity, and make sure the server has it all. The install page
 * and the sign-in link read from the server, so neither can run ahead of this. Returns the id
 * the app will run from.
 */
export async function prepareWidgetApp(input: PrepareWidgetAppInput): Promise<string> {
  const { target, userId, choice } = input
  const entry = target.entry
  // Minted first, because the upload needs a name for its files. The record itself waits below.
  const widgetId = target.widgetId ?? crypto.randomUUID()
  const isNewRecord = !target.widgetId
  if (isNewRecord && !entry) throw new Error('Nothing to install')

  const record = isNewRecord ? null : await getWidgetRecord(widgetId)
  const currentIcon = record?.icon ?? entry?.icon
  const name = cleanAppName(input.name) || 'Widget'
  const now = Date.now()
  let icons = record?.pwa?.icons
  let accent = input.accent ?? record?.pwa?.accent ?? null
  let source = record?.pwa?.source
  let newIcon: WidgetIconSpec | null = null

  if (input.redraw || !icons) {
    const rendered = await renderWidgetIcons(choice)
    const uploaded = await uploadWidgetIcons(input.storage, userId, widgetId, rendered, now)
    icons = uploaded.icons
    accent ??= rendered.accent
    // A picture that already is the widget's icon stays its icon. Anything else becomes it,
    // so the phone and the Library show the same picture as the home screen.
    if (choice.kind === 'image' && choice.url === currentIcon?.url) {
      source = currentIcon.url
    } else {
      source = uploaded.square512
      newIcon = {
        kind: choice.kind,
        url: uploaded.square512,
        ...(choice.kind === 'emoji' ? { emoji: choice.emoji, background: choice.background } : {}),
        ...(choice.kind === 'glyph' ? { glyph: choice.glyph, background: choice.background } : {}),
        updatedAt: now
      }
    }
  }

  const identity: WidgetPwaIdentity = {
    name,
    shortName: shortAppName(name),
    accent: accent ?? WIDGET_PWA_DEFAULT_ACCENT,
    icons,
    ...(source ? { source } : {}),
    installedAt: record?.pwa?.installedAt || now,
    updatedAt: now
  }

  // A saved widget has no record: this one belongs to the app, on no screen until someone adds
  // it to one. `pwa` is all that keeps the orphan sweeps from collecting it, so nothing may be
  // written before the slow work above is done, and the record and its marker leave for the
  // server in the same flush. Another device can't catch the record without it.
  if (isNewRecord && entry) {
    await createWidgetRecord(widgetId, entry.versions, entry.activeVersionId, entry.meta, entry.lineage, entry.ancestry, entry.origin, entry.api, newIcon ?? entry.icon)
  } else if (newIcon) {
    await setWidgetIcon(widgetId, newIcon)
  }
  await setWidgetPwa(widgetId, identity)
  await drainOutbox()
  if (isNewRecord && entry) await input.thumbnailFrom?.(entry.id, widgetId).catch(() => undefined)
  return widgetId
}

/** A one-time link to this widget's install page on the apps host. */
export async function mintWidgetAppLink(widgetId: string, kind: WidgetAppTicketKind): Promise<{ url: string; expiresAt: string }> {
  const { ticket, expiresAt } = await $fetch<{ ticket: string; expiresAt: string }>('/api/widget-app/tickets', {
    method: 'POST',
    body: { widgetId, kind }
  })
  // In the fragment, so it never reaches a server log or a Referer. Consent travels too: this
  // person already answered it, on this site. So does which device this is, but only on a link
  // for this same browser: a link to a real other device has to be announced as one.
  const consent = hasCookieConsent() ? '&c=1' : ''
  const device = kind === 'same-device' ? deviceKey() : null
  return {
    url: `${widgetAppOrigin(window.location.origin)}${widgetAppPath(widgetId)}?install=1#t=${ticket}${consent}${device ? `&d=${device}` : ''}`,
    expiresAt
  }
}
