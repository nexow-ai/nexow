// A number that counts to its value instead of jumping there — the treasury landing,
// your votes arriving. One-shot per change (requestAnimationFrame, ~0.9 s ease-out),
// never a loop, and instant under prefers-reduced-motion.

export function useCountUp(source: Ref<number | null> | ComputedRef<number | null>, ms = 900): Readonly<Ref<number | null>> {
  const shown = ref<number | null>(source.value)
  if (!import.meta.client) return readonly(shown)

  let frame = 0
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

  function run(from: number, to: number) {
    cancelAnimationFrame(frame)
    if (reduced || from === to) {
      shown.value = to
      return
    }
    const start = performance.now()
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / ms)
      const eased = 1 - (1 - k) ** 3
      shown.value = from + (to - from) * eased
      if (k < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
  }

  watch(source, (to, from) => {
    if (to == null) {
      cancelAnimationFrame(frame)
      shown.value = null
      return
    }
    run(typeof from === 'number' ? from : 0, to)
  }, { immediate: true })

  if (getCurrentInstance()) onBeforeUnmount(() => cancelAnimationFrame(frame))
  return readonly(shown)
}
