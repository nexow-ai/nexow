// What one version of a widget looks like — ONE answer for every place that shows it: the
// version rail's hover cards, the repo tree, the Docs banner.
//
// Sources, best first:
//   1. this device's own picture of that commit (~/widgets/versionPictures) — every version
//      this device saw running, in every storage mode;
//   2. the hosted picture its author's browser uploaded (~/widgets/versionThumbs) — a derived
//      URL, so it may 404; a broken one is remembered and skipped;
//   3. the caller's `fallback` — the widget's stored preview, which a caller passes ONLY for the
//      version the widget is running: that preview is of the running build, so it would be a
//      lie under any other version.
//
// Reactive: a capture that lands while a rail is open fills the card in place (remember()).

import { readVersionPicture, writeVersionPicture } from '~/widgets/versionPictures'
import { isCommitId } from '~/widgets/commitId'
import { useVersionThumbUrl } from '~/composables/widgets/useVersionThumbUrl'

export interface VersionPictureInput {
  commitId?: string | null
  authorId?: string | null
  /** Last resort (the widget's own preview, for the version it is running). */
  fallback?: string | null
}

export function useVersionPictures() {
  // commitId → picture (string), known-missing on this device (null). Absent = not read yet.
  const local = useState<Record<string, string | null>>('nexow-version-pictures', () => ({}))
  // Hosted pictures that answered with an error: a version nobody uploaded a picture for.
  const brokenHosted = useState<Record<string, true>>('nexow-version-pictures-broken', () => ({}))
  const hostedUrl = useVersionThumbUrl()
  const reading = new Set<string>()

  function load(commitId: string): void {
    if (commitId in local.value || reading.has(commitId) || !import.meta.client) return
    reading.add(commitId)
    void readVersionPicture(commitId).then((pic) => {
      reading.delete(commitId)
      // A picture remembered meanwhile wins over the (older) read.
      if (local.value[commitId]) return
      local.value = { ...local.value, [commitId]: pic }
    })
  }

  /** The best picture of a version, or null when nothing has one (yet). */
  function pictureFor(input: VersionPictureInput): string | null {
    const commitId = isCommitId(input.commitId) ? input.commitId : null
    if (commitId) {
      load(commitId)
      const mine = local.value[commitId]
      if (mine) return mine
      if (!brokenHosted.value[commitId]) {
        const hosted = hostedUrl(input.authorId, commitId)
        if (hosted) return hosted
      }
    }
    return input.fallback ?? null
  }

  /** The hosted picture of `commitId` failed to load: stop offering it. */
  function markBroken(commitId: string | null | undefined): void {
    if (!isCommitId(commitId) || brokenHosted.value[commitId]) return
    brokenHosted.value = { ...brokenHosted.value, [commitId]: true }
  }

  /** Keep `dataUrl` as this device's picture of `commitId` (and show it everywhere now). */
  async function remember(commitId: string | null | undefined, dataUrl: string): Promise<void> {
    if (!isCommitId(commitId)) return
    local.value = { ...local.value, [commitId]: dataUrl }
    await writeVersionPicture(commitId, dataUrl)
  }

  return { pictureFor, markBroken, remember }
}
