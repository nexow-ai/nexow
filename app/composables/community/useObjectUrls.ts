// Object URLs for a changing list of Files — what a composer needs to SHOW picked
// images and videos before anything is uploaded.
//
// One URL per File, made the first time it is asked for. A File that leaves the list
// gets its URL revoked straight away (a big video would otherwise stay pinned in
// memory until the page closes), and every URL still held is revoked when the
// calling scope is disposed. The draft list itself is shared app-wide (useState), so
// each mounted composer keeps its own URLs and cleans up after itself.
import type { Ref } from 'vue'

export function useObjectUrls(files: Ref<readonly File[]>) {
  const urls = new Map<File, string>()

  function urlFor(file: File): string {
    const existing = urls.get(file)
    if (existing) return existing
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return ''
    let url: string
    try {
      url = URL.createObjectURL(file)
    } catch {
      // Not a Blob this environment can address — no preview rather than a crash.
      return ''
    }
    urls.set(file, url)
    return url
  }

  function revoke(file: File) {
    const url = urls.get(file)
    if (!url) return
    urls.delete(file)
    URL.revokeObjectURL?.(url)
  }

  watch(files, (next) => {
    const keep = new Set(next)
    for (const file of [...urls.keys()]) {
      if (!keep.has(file)) revoke(file)
    }
  }, { flush: 'sync' })

  onScopeDispose(() => {
    for (const file of [...urls.keys()]) revoke(file)
  })

  return { urlFor }
}
