// How many OFF-SCREEN widgets of the visible workspace may keep a live sandbox.
//
// The workspace pane keeps every screen mounted so a horizontal screen switch is an
// instant slide with no reload. Until now that meant every widget on every screen of the
// visible workspace held a live iframe — a document, a JS realm, its imports and its
// timers — whether anyone would ever slide to it. The starter pack alone is ten screens
// and 36 widgets, so a brand-new account booted 36 sandboxes to show four, and an
// account with a dozen screens ran 70+ realms on one main thread at idle: measured on a
// production build, a 32% busy main thread doing nothing, GC alone a third of that, and
// frames dropping at rest.
//
// So a screen you are not looking at keeps its runtimes only while it fits in a budget.
// The budget is spent most-recently-shown first (the screens you flip between stay warm),
// then on the neighbours of the one on display (the next tab over is the likeliest
// switch), in widgets rather than screens so a screen of one widget costs one. A screen
// outside the budget renders its boxes with placeholders — the widget's last still
// appears the moment it is slid to, and its sandbox boots behind it through the mount
// queue, exactly as every widget does on a cold boot. The screen on display never counts
// against anything: it always mounts.
//
// Pure: the pane owns recency and the clock; this only answers "which screens".

export interface ScreenLoad {
  id: string
  /** Widgets that would mount a runtime on this screen. */
  widgets: number
}

/** Widgets' worth of off-screen runtimes this device keeps live. */
export function defaultLiveBudget(nav: Partial<Navigator> & { deviceMemory?: number } = typeof navigator === 'undefined' ? {} : (navigator as Navigator & { deviceMemory?: number })): number {
  const cores = nav.hardwareConcurrency ?? 4
  const memory = nav.deviceMemory ?? 4
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
  if (coarse || cores <= 4 || memory <= 4) return 6
  if (cores >= 8 && memory >= 8) return 24
  return 12
}

/**
 * The screens whose widgets stay mounted: the active one, then the budget spent on the
 * most recently shown screens, then on the active screen's neighbours by distance.
 *
 * `recent` is most-recent-first and may name screens that no longer exist. A screen
 * with no widgets is free and always kept. Greedy: a screen that does not fit is
 * skipped, not the ones after it, so one large screen cannot starve two small ones.
 */
export function pickLiveScreens(screens: ScreenLoad[], activeId: string, recent: string[], budget: number): Set<string> {
  const byId = new Map(screens.map((s) => [s.id, s]))
  const live = new Set<string>()
  let spent = 0
  const consider = (id: string) => {
    if (live.has(id)) return
    const s = byId.get(id)
    if (!s) return
    if (s.widgets === 0) { live.add(id); return }
    if (spent + s.widgets > budget) return
    spent += s.widgets
    live.add(id)
  }
  // The screen on display is not a candidate — it mounts whatever the budget says — so
  // it is marked live without being charged.
  if (byId.has(activeId)) live.add(activeId)
  for (const id of recent) if (id !== activeId) consider(id)
  const at = screens.findIndex((s) => s.id === activeId)
  if (at !== -1) {
    for (let d = 1; d < screens.length; d++) {
      const next = screens[at + d]
      const prev = screens[at - d]
      if (next) consider(next.id)
      if (prev) consider(prev.id)
    }
  }
  return live
}
