// Find-in-document state for the PDF viewer: runs a query over the pages' text (fetched
// once per page and shared with the text layer), page by page so the first hits show while
// a long document is still being searched.
//
// Hits are found per SOURCE page and ordered by where those pages sit now, so reordering
// or deleting pages re-sorts the hits instead of searching again.
import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import type { TextContent, TextItem } from 'pdfjs-dist/types/src/display/api'
import type { PageSlot } from './pdfPageOps'
import { searchPage, type SearchHit } from './pdfSearch'

export function usePdfSearch(slots: Ref<PageSlot[]>, getText: () => ((source: number) => Promise<TextContent>) | null) {
  const query = ref('')
  const found = shallowRef<SearchHit[]>([])
  const index = ref(-1)
  const busy = ref(false)
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  /** The hits in the pages' current order (deleted pages' hits dropped). */
  const hits = computed(() => {
    const order = new Map(slots.value.map((s, i) => [s.source, i]))
    return found.value
      .map((h, i) => ({ h, i, at: order.get(h.page) }))
      .filter((x) => x.at !== undefined)
      .sort((a, b) => a.at! - b.at! || a.i - b.i)
      .map((x) => x.h)
  })

  async function run() {
    const mine = ++generation
    const q = query.value.trim()
    const get = getText()
    found.value = []
    index.value = -1
    if (!q || !get) {
      busy.value = false
      return
    }
    busy.value = true
    const out: SearchHit[] = []
    const pages = slots.value.map((s) => s.source)
    for (let i = 0; i < pages.length; i++) {
      let content: TextContent
      try {
        content = await get(pages[i]!)
      } catch {
        continue
      }
      if (mine !== generation) return
      const runs = content.items.filter((it): it is TextItem => 'str' in it)
      out.push(...searchPage(pages[i]!, runs, q))
      // Show progress on long documents without re-rendering on every page.
      if (out.length && (index.value < 0 || i % 16 === 15)) {
        found.value = out.slice()
        if (index.value < 0) index.value = 0
      }
    }
    if (mine !== generation) return
    found.value = out
    if (index.value < 0 && out.length) index.value = 0
    busy.value = false
  }

  watch(query, () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void run(), 220)
  })

  // A page op can shrink the list under the cursor.
  watch(hits, (list) => {
    if (index.value >= list.length) index.value = list.length - 1
  })

  function step(dir: 1 | -1) {
    const n = hits.value.length
    if (!n) return
    index.value = ((index.value < 0 ? 0 : index.value + dir) % n + n) % n
  }

  function clear() {
    generation++
    if (timer) clearTimeout(timer)
    query.value = ''
    found.value = []
    index.value = -1
    busy.value = false
  }

  return { query, hits, index, busy, step, clear }
}
