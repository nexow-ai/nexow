// Domain-level 3-way merge for cloud sync.
//
// When both this device and the cloud changed since the last-synced baseline, we
// resolve at the granularity of the four domains (widgets / layout / settings /
// connections): a domain only ONE side touched is auto-taken from that side; a
// domain BOTH sides touched is a conflict the user resolves by picking a side in the
// merge sheet. Ephemeral device chrome is always kept local.
//
// Deletions survive by construction: with a baseline ancestor, a domain that one
// side removed content from and the other left untouched classifies as *-only and is
// taken from the changed side, so the deletion is NOT resurrected.
//
// Pure module (type imports + the domain helpers) — unit-tested like decideReconcile.

import type { BackupBundle } from '~/backup'
import { DOMAIN_ORDER, domainHashes, pickLocal, pickEphemeralLocal, type SyncDomain } from './domains'
import type { SyncBaseline } from './baseline'

export type DomainState = 'unchanged' | 'local-only' | 'cloud-only' | 'conflict'
export type DomainChoice = 'local' | 'cloud'

// Mirror app/backup BUNDLE_FORMAT / BUNDLE_VERSION as literals so this module stays
// free of the backup module's runtime import graph (keeps it node-pure). Kept in
// sync with app/backup/index.ts.
const BUNDLE_FORMAT = 'nexow-backup' as const
const BUNDLE_VERSION = 1
const EMPTY_WIDGETS = { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] }

/**
 * Classify each domain as unchanged / local-only / cloud-only / conflict via a 3-way
 * compare against the shared baseline. A null baseline (a genuine first link with no
 * common ancestor) can't tell who is authoritative, so every DIFFERING domain is a
 * conflict.
 */
export function classifyDomains(
  base: SyncBaseline | null,
  local: BackupBundle,
  cloud: BackupBundle
): Record<SyncDomain, DomainState> {
  const lh = domainHashes(local)
  const ch = domainHashes(cloud)
  const out = {} as Record<SyncDomain, DomainState>
  for (const d of DOMAIN_ORDER) {
    if (lh[d] === ch[d]) {
      out[d] = 'unchanged'
      continue
    }
    if (!base) {
      out[d] = 'conflict'
      continue
    }
    const localChanged = lh[d] !== base.domains[d]
    const cloudChanged = ch[d] !== base.domains[d]
    out[d] =
      localChanged && cloudChanged
        ? 'conflict'
        : localChanged
          ? 'local-only'
          : cloudChanged
            ? 'cloud-only'
            : 'unchanged'
  }
  return out
}

/** The side to auto-take for a NON-conflict domain (the caller supplies explicit
 *  choices for conflicts). cloud-only → cloud; everything else → local. */
export function autoChoice(state: DomainState): DomainChoice {
  return state === 'cloud-only' ? 'cloud' : 'local'
}

/** Default per-domain choices: auto-resolve non-conflicts, default conflicts to local
 *  (the merge sheet lets the user flip each conflicting domain). */
export function defaultChoices(states: Record<SyncDomain, DomainState>): Record<SyncDomain, DomainChoice> {
  const out = {} as Record<SyncDomain, DomainChoice>
  for (const d of DOMAIN_ORDER) out[d] = autoChoice(states[d])
  return out
}

/**
 * Assemble a merged bundle from per-domain source choices. Ephemeral device chrome is
 * always kept from local. The result is a PLAINTEXT (unsealed) BackupBundle ready for
 * buildSnapshot/checksum + push. `includesSecrets` follows the LOCAL device's policy;
 * the caller forces the connections choice to 'local' when credential sync is off, so
 * a secrets-off device never adopts the cloud's credentials.
 */
export function buildMergedBundle(
  local: BackupBundle,
  cloud: BackupBundle,
  choices: Record<SyncDomain, DomainChoice>
): BackupBundle {
  const widgetsSrc = choices.widgets === 'cloud' ? cloud : local
  const connSrc = choices.connections === 'cloud' ? cloud : local
  const layoutSrc = choices.layout === 'cloud' ? cloud : local
  const settingsSrc = choices.settings === 'cloud' ? cloud : local

  const mergedLocal: Record<string, string> = {
    ...pickEphemeralLocal(local.local ?? {}),
    ...pickLocal(layoutSrc.local ?? {}, 'layout'),
    ...pickLocal(settingsSrc.local ?? {}, 'settings')
  }

  return {
    format: BUNDLE_FORMAT,
    bundleVersion: BUNDLE_VERSION,
    exportedAt: 0,
    includesSecrets: local.includesSecrets,
    local: mergedLocal,
    widgets: widgetsSrc.widgets ?? EMPTY_WIDGETS,
    connections: connSrc.connections ?? [],
    secrets: connSrc.secrets ?? []
  }
}
