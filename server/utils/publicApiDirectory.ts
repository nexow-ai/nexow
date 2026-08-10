// Server-side reader for the generated Public APIs directory
// (app/assets/connections/public_apis_directory.json), so platform-mode codegen and
// the widgets:build sweep can answer `search_public_apis` without a round trip to the
// browser. Backend counterpart to loadPublicApiDirectory() in
// app/connections/publicApiDirectory.ts — same file on disk, different read mechanism.
//
// The import is DYNAMIC and memoized for the same reason the client's is: ~154KB of
// JSON that most requests never touch has no business loading at module init, and
// server/utils/** is auto-imported into every Nitro route.

import type { PublicApiDirectory } from '~/connections/publicApiDirectory'

let cache: Promise<PublicApiDirectory> | null = null

/** Load (once per worker) the generated directory. */
export function loadServerPublicApiDirectory(): Promise<PublicApiDirectory> {
  cache ??= import('../../app/assets/connections/public_apis_directory.json').then(
    (m) => (m.default ?? m) as unknown as PublicApiDirectory
  )
  return cache
}

/** Test seam: drop the memoized module so a fresh import is taken next time. */
export function __resetServerPublicApiDirectory(): void {
  cache = null
}
