import nacl from 'tweetnacl'
import { STARTER_PERSISTENCE_PATCHES, type StarterPersistencePatch } from './starterPersistencePatches'

const byLength = new Map<number, StarterPersistencePatch[]>()
for (const patch of STARTER_PERSISTENCE_PATCHES) {
  const entries = byLength.get(patch.inputLength) ?? []
  entries.push(patch)
  byLength.set(patch.inputLength, entries)
}

function fingerprint(source: string): string {
  return Array.from(nacl.hash(new TextEncoder().encode(source)), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** An execution-only fix for exact, unmodified older starters. Stored source,
 * version history, shared source identity and every saved value stay untouched. */
export function applyStarterPersistenceCompatibility(source: string, registry: readonly StarterPersistencePatch[] = STARTER_PERSISTENCE_PATCHES): string {
  const candidates = registry === STARTER_PERSISTENCE_PATCHES
    ? byLength.get(source.length)
    : registry.filter(patch => patch.inputLength === source.length)
  if (!candidates?.length) return source
  const hash = fingerprint(source)
  const patch = candidates.find(candidate => candidate.inputHash === hash)
  if (!patch) return source
  const fail = () => new Error('The persistence fix for this older starter could not be verified. Its saved data has been kept. Update Nexow before reopening it.')
  const lines = source.split('\n')
  for (const [start, count, replacement] of [...patch.hunks].reverse()) {
    if (!Number.isInteger(start) || !Number.isInteger(count) || start < 0 || count < 0 || start + count > lines.length) throw fail()
    lines.splice(start, count, ...replacement)
  }
  const fixed = lines.join('\n')
  if (fixed.length !== patch.outputLength || fingerprint(fixed) !== patch.outputHash) throw fail()
  return fixed
}
