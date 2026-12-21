// The "we hold this connection but can't read its secrets" boundary.
//
// A connection's metadata and its secrets travel separately: metadata replicates
// through user_docs, secrets live in the cloud vault (user_secrets, AES-GCM under
// the deployment's NUXT_SECRETS_KEY) or, in privacy mode, under a per-device seal.
// Either half can arrive without the other. When the secrets half fails —
// vault unreachable, row encrypted by a DIFFERENT deployment's key, device key
// rotated — the persistence driver still lists the connection, with `credentials`
// degraded to `{}`.
//
// That empty map used to flow straight through `toRuntimeConn` into a live request,
// and every connector proxy answers a credential-less call the same way:
// `400 "Missing <Venue> API key"`. From the widget that is indistinguishable from
// the venue rejecting the account — which is exactly how an OANDA outage on a
// deployment with a mismatched NUXT_SECRETS_KEY read as "OANDA is blocking our
// domain". The request was never going to succeed; only the diagnosis was in doubt.
//
// So: refuse it here, once, for every venue, with an error that names the real
// cause and the real remedy. This is the host-side gate — the widget iframe never
// sees credentials, so it can only ever see the message we choose.

import type { ProviderConnection } from '~/connections/providers/lib/types'

/** Thrown instead of issuing a request whose credentials we know we don't have.
 *  Distinct class so callers can tell it apart from a genuine venue rejection. */
export class CredentialsUnavailableError extends Error {
  readonly venueName: string

  constructor(venueName: string) {
    super(
      `${venueName} credentials could not be read on this device. The connection still exists — `
      + `reopen Connections and re-enter its key to restore it.`
    )
    this.name = 'CredentialsUnavailableError'
    this.venueName = venueName
  }
}

/**
 * Thrown when a keyed venue has no connection on this device at all.
 *
 * Carries the venue id so a caller can do something better than surface the
 * message — specifically, fall back to the widget author's published data feed
 * (see useWidgetDataFeed). The message is unchanged from the bare Error this
 * replaced, because it is what the widget, its logs and the agent reading them
 * have always seen.
 */
export class ConnectRequiredError extends Error {
  readonly venueId: string

  constructor(venueId: string, venueName: string) {
    super(`Connect ${venueName} to use this data`)
    this.name = 'ConnectRequiredError'
    this.venueId = venueId
  }
}

/** Whether a resolved runtime connection is known to be missing its secrets. */
export function credentialsUnavailable(conn: ProviderConnection | null | undefined): boolean {
  return conn?.credentialsUnavailable === true
}

/**
 * Gate every host-side provider call. Throws `CredentialsUnavailableError` when the
 * connection exists but its secrets are unreadable; a no-op otherwise (including
 * for keyless venues, which legitimately resolve to `null`).
 */
export function assertCredentialsAvailable(venueName: string, conn: ProviderConnection | null | undefined): void {
  if (credentialsUnavailable(conn)) throw new CredentialsUnavailableError(venueName)
}

/**
 * What a connection's "Access" setting allows, for venues that can change data (GitHub):
 *  - `read`: reads only. Also every connection made before the setting existed.
 *  - `write`: a widget may write, and the host asks the user before each change.
 *  - `auto`: as `write`, and widget backends and agents may write with nobody watching.
 * The owner picks it in the connect form, so no widget, manifest or model can raise it.
 */
export type ConnectionAccess = 'read' | 'write' | 'auto'

export function connectionAccess(conn: Pick<ProviderConnection, 'meta'> | null | undefined): ConnectionAccess {
  const access = conn?.meta?.access
  return access === 'write' || access === 'auto' ? access : 'read'
}

/** Refuse a change the connection's owner has not allowed. `unattended`: nobody can confirm it. */
export function assertWriteAccess(venueName: string, conn: Pick<ProviderConnection, 'meta'> | null | undefined, unattended = false): void {
  const access = connectionAccess(conn)
  if (access === 'read') {
    throw new Error(`This ${venueName} connection is read-only. To allow changes, reconnect ${venueName} in Connections with Access set to "Read and write".`)
  }
  if (unattended && access !== 'auto') {
    throw new Error(`This ${venueName} connection asks its owner before each change, so nothing can change data in the background. To allow it, reconnect ${venueName} in Connections with Access set to "Read and write, also in the background".`)
  }
}
