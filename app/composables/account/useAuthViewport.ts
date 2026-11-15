import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

/** The keyboard can shrink Safari's visual viewport without changing 100dvh. */
export function useAuthViewport(open: Ref<boolean>, panel: Ref<HTMLElement | null>) {
  const height = ref<number | null>(null)
  const top = ref(0)
  const viewportStyle = computed(() => height.value === null ? {} : {
    '--auth-viewport-height': `${height.value}px`,
    '--auth-viewport-top': `${top.value}px`
  })
  let viewport: VisualViewport | null = null
  let frame: number | undefined

  function keepFieldVisible() {
    frame = undefined
    const field = document.activeElement
    const dialog = panel.value?.closest<HTMLElement>('[role="dialog"]')
    if (!open.value || !dialog || !(field instanceof HTMLElement) || !panel.value?.contains(field)) return
    const visible = dialog.getBoundingClientRect()
    const bounds = field.getBoundingClientRect()
    const padding = 12
    if (bounds.bottom > visible.bottom - padding) dialog.scrollTop += bounds.bottom - visible.bottom + padding
    else if (bounds.top < visible.top + padding) dialog.scrollTop -= visible.top + padding - bounds.top
  }

  function update() {
    if (!open.value) return
    const available = viewport?.height ?? window.innerHeight
    height.value = Number.isFinite(available) && available > 0 ? available : window.innerHeight
    const offset = viewport?.offsetTop ?? 0
    top.value = Number.isFinite(offset) ? Math.max(0, offset) : 0
    if (frame !== undefined) cancelAnimationFrame(frame)
    // Wait for the new viewport bounds to reach the dialog before adjusting its
    // own scroller. Scrolling the document here would pan Safari a second time.
    frame = requestAnimationFrame(keepFieldVisible)
  }

  const stop = watch(open, isOpen => {
    if (!import.meta.client) return
    if (isOpen) update()
    else {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      height.value = null
      top.value = 0
    }
  })

  onMounted(() => {
    viewport = window.visualViewport
    viewport?.addEventListener('resize', update)
    viewport?.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    document.addEventListener('focusin', update)
    update()
  })
  onBeforeUnmount(() => {
    stop()
    viewport?.removeEventListener('resize', update)
    viewport?.removeEventListener('scroll', update)
    window.removeEventListener('resize', update)
    document.removeEventListener('focusin', update)
    if (frame !== undefined) cancelAnimationFrame(frame)
  })

  return { viewportStyle }
}
