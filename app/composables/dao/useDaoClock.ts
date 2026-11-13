// One shared second-hand for every DAO countdown on screen.
//
// Votes on a test realm last minutes, so "12m left" is too coarse to watch a ballot
// close; every card ticking its own interval would be N timers for one clock. This is
// ONE interval, running only while some subscriber is actually on screen: the
// Community panel can stay mounted behind a closed drawer, and an idle panel must not
// keep re-rendering (an idle render loop is exactly what made the app feel slow before).

const now = ref(Date.now())
const visible = new Set<symbol>()
let timer: ReturnType<typeof setInterval> | null = null
let docWired = false

function sync(): void {
  const want = visible.size > 0 && (typeof document === 'undefined' || document.visibilityState === 'visible')
  if (want && !timer) {
    now.value = Date.now()
    timer = setInterval(() => { now.value = Date.now() }, 1000)
  } else if (!want && timer) {
    clearInterval(timer)
    timer = null
  }
}

/**
 * The current time, ticking every second while `target` is on screen (and the tab is
 * visible). The target may appear after mount — DaoTab's live surface only renders
 * once the config has loaded — so it is followed, not read once. Without a target it
 * ticks whenever the calling component is mounted.
 */
export function useDaoClock(target?: Ref<HTMLElement | null | undefined>): Readonly<Ref<number>> {
  if (!import.meta.client || !getCurrentInstance()) return readonly(now)
  const id = Symbol('dao-clock')
  let observer: IntersectionObserver | null = null

  function observe(el: HTMLElement | null | undefined): void {
    observer?.disconnect()
    observer = null
    visible.delete(id)
    if (!el) {
      sync()
      return
    }
    if (typeof IntersectionObserver === 'undefined') {
      visible.add(id)
      sync()
      return
    }
    observer = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting)) visible.add(id)
      else visible.delete(id)
      sync()
    })
    observer.observe(el)
  }

  onMounted(() => {
    if (!docWired) {
      docWired = true
      document.addEventListener('visibilitychange', sync)
    }
    if (!target) {
      visible.add(id)
      sync()
      return
    }
    observe(target.value)
  })

  if (target) watch(target, el => observe(el))

  onBeforeUnmount(() => {
    observer?.disconnect()
    visible.delete(id)
    sync()
  })

  return readonly(now)
}
