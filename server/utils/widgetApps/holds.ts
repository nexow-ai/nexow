// What an AUTOMATIC deploy may not switch on by itself.
//
// A backend the builder wrote deploys with its commit, with nobody at the keyboard. Two things
// in it need the owner's yes first, because they act with what is theirs: a scheduled job in an
// app with AI spends their credits unattended, and a route that is not owner-only, in an app
// holding one of their connections, puts their account behind a URL. Routes cannot be told
// apart by what they read, so the rule covers every such route in the app.
//
// Holds live in the state itself, so no new column is needed and nothing can disagree about
// them: a held job is a paused job (`pause_reason: approval`), and a held route is served
// owner-only, with the tier it asked for kept beside it in the stored manifest.

import type { AppManifest } from '~/widgets/apps/manifest'
import { isKeylessProvider } from '~/connections/keylessProviders'
import { isWalletBotProvider } from '~/widgets/apps/processors'

export const JOB_APPROVAL_PAUSE = 'approval'

/** A "connection id" that is really a public venue or wallet provider: the converted
 *  bots declare `binance` / `metamask` in permissions.connections and call it like a
 *  connection, exactly as the bot runner read keyless sources. No account of the owner's
 *  stands behind one. */
export function isKeylessConnectionId(id: string): boolean {
  return isKeylessProvider(id) || isWalletBotProvider(id)
}

/** The stored manifest of a deployment with routes waiting: route name → the tier it asked for. */
export type HeldManifest = AppManifest & { heldRoutes?: Record<string, string> }

/** A scheduled AI job or a scheduled agent spends credits with nobody watching. */
export function jobsNeedApproval(manifest: AppManifest): boolean {
  if (!manifest.permissions?.ai) return false
  return Object.keys(manifest.jobs ?? {}).length > 0 || Object.values(manifest.agents ?? {}).some((a) => !!a.schedule)
}

function holdsOwnerAccounts(manifest: AppManifest): boolean {
  return (manifest.permissions?.connections ?? []).some((id) => !isKeylessConnectionId(id))
}

/**
 * The manifest to store for an automatic deploy. A route already open at the tier it asks for
 * has had its yes, and later builds do not close it again; a new route, or a wider tier, asks.
 * Pure: returns a copy.
 */
export function applyRouteHolds(manifest: AppManifest, previous: HeldManifest | null | undefined): HeldManifest {
  if (!holdsOwnerAccounts(manifest)) return manifest
  const api: NonNullable<AppManifest['api']> = {}
  const heldRoutes: Record<string, string> = {}
  for (const [name, route] of Object.entries(manifest.api ?? {})) {
    const wasOpen = previous?.api?.[name]?.auth === route.auth && !previous?.heldRoutes?.[name]
    if (route.auth === 'owner' || wasOpen) {
      api[name] = route
      continue
    }
    api[name] = { ...route, auth: 'owner' }
    heldRoutes[name] = route.auth
  }
  return { ...manifest, api, ...(Object.keys(heldRoutes).length ? { heldRoutes } : {}) }
}

/** The owner said yes: every held route gets the tier it asked for. Pure. */
export function openHeldRoutes(manifest: HeldManifest): AppManifest {
  const { heldRoutes, ...rest } = manifest
  if (!heldRoutes) return rest
  const api = { ...rest.api }
  for (const [name, auth] of Object.entries(heldRoutes)) {
    const route = api[name]
    if (route) api[name] = { ...route, auth: auth as typeof route.auth }
  }
  return { ...rest, api }
}
