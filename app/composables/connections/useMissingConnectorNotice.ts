// The follow-up notice for a widget install that landed WITHOUT its data.
//
// A published widget declares the venues it reads from (`artifact.connectors`).
// Installing it never requires those connections — the copy is yours either way —
// but a fresh install with none of them connected renders as an empty frame, and
// "why is this widget blank" used to be something the user discovered alone on
// the canvas. This is the one place every install surface (marketplace card,
// asset page, post attachment, community feed) answers that question the moment
// the install succeeds: an info toast naming the missing venues, with a shortcut
// straight to the connectors panel. It informs; it never blocks or fails the
// install that already happened.

import { getVenue } from '~/connections/connectionCatalog'
import { notify } from '~/utils/notify'

/**
 * Pure half, split out for tests: the declared connector ids the viewer has not
 * connected. Order-preserving and de-duplicated; non-string junk from an
 * untrusted payload is dropped rather than crashing the notice.
 */
export function missingConnectorIds(
  connectors: readonly unknown[] | undefined,
  isVenueConnected: (venueId: string) => boolean
): string[] {
  const seen = new Set<string>()
  const missing: string[] = []
  for (const id of connectors ?? []) {
    if (typeof id !== 'string' || !id.trim() || seen.has(id)) continue
    seen.add(id)
    if (!isVenueConnected(id)) missing.push(id)
  }
  return missing
}

export function useMissingConnectorNotice() {
  // Instance-safe translator (same pattern as useCopilot): install flows also run
  // from async continuations where vue-i18n's useI18n() would throw.
  const t = getCurrentInstance()
    ? useI18n({ useScope: 'global' }).t
    : (useNuxtApp().$i18n as { t: (key: string, named?: Record<string, unknown>) => string }).t
  const { ensureLoaded, isVenueConnected } = useConnections()
  const { openVenueConnector } = useVenueConnectorLink()

  /** Post-install check: if any declared connector is missing, say so. Safe to
   *  fire-and-forget — a failure to *notice* must never surface as an install error. */
  async function notifyMissingConnectors(connectors: readonly string[] | undefined): Promise<void> {
    if (!connectors?.length) return
    try {
      // Connections may not be hydrated yet on surfaces that never opened the
      // dashboard (public feed, permalink) — load them first so a venue the user
      // HAS connected is never flagged as missing.
      await ensureLoaded()
      const missing = missingConnectorIds(connectors, isVenueConnected)
      if (!missing.length) return
      // Venue ids the catalog doesn't know keep their raw id — better an odd name
      // than a silently shorter list.
      const names = missing.map((id) => getVenue(id)?.name ?? id)
      notify({
        level: 'info',
        kind: 'tip',
        source: 'marketplace',
        title: t('community.artifact.missingConnectionsTitle'),
        description: t('community.artifact.missingConnections', { names: names.join(', ') }),
        // The user is being asked to act; don't vanish before they've read it.
        duration: 8000,
        actions: [{
          label: t('community.artifact.connect'),
          onClick: () => openVenueConnector(missing[0]!)
        }]
      })
    } catch {
      // The install already succeeded; a broken notice stays silent by design.
    }
  }

  return { notifyMissingConnectors }
}
