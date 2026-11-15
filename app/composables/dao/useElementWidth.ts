// An element's rendered width in px, kept current with a ResizeObserver — so a chart
// can draw in real pixels (viewBox width = its box) and its 9–10px text stays 9–10px
// in a side panel and a full-width modal alike, instead of scaling with the SVG.
export function useElementWidth(el: Ref<HTMLElement | null>, fallback = 320): Ref<number> {
  const width = ref(fallback)
  if (!import.meta.client) return width
  let observer: ResizeObserver | null = null
  const read = () => {
    const w = el.value?.clientWidth
    if (w && w > 0) width.value = Math.round(w)
  }
  onMounted(() => {
    read()
    if (!el.value || typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver(read)
    observer.observe(el.value)
  })
  onBeforeUnmount(() => observer?.disconnect())
  return width
}
