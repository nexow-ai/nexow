// The background shooter behind the Screens tab's picture cards.
//
// A shot is expensive (a sandbox capture per widget plus a DOM rasterization), so what
// these cases pin is WHEN it shoots: once per burst of edits, never mid-gesture, never
// in a hidden tab or on the phone layout, never twice for an unchanged screen, never
// storing a shot the screen moved under — and that saved screens get their pictures.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { Dashboard } from '~/widgets/dashboards/types'

const h = vi.hoisted(() => ({
  thumbnails: null as unknown as { value: Record<string, string> },
  setThumbnail: vi.fn(),
  removeThumbnail: vi.fn(async (_key: string) => {}),
  copyThumbnailTo: vi.fn(),
  loaded: Promise.resolve() as Promise<void>,
  capturable: ((_id: string) => true) as (id: string) => boolean,
  shot: vi.fn(),
  gesturing: false,
  busy: null as unknown as { value: boolean },
  idle: null as unknown as { value: boolean },
  phone: null as unknown as { value: boolean },
  state: null as unknown as { screens: Dashboard[]; activeId: string },
  library: [] as { id: string }[],
  workspaceLibrary: [] as { id: string }[],
  compose: vi.fn(async () => 'data:image/jpeg;base64,ZHJhd24=' as string | null),
  mosaic: vi.fn(async (_cells: unknown) => 'data:image/jpeg;base64,bW9zYWlj' as string | null)
}))

vi.mock('~/composables/widgets/useWidgetThumbnails', () => ({
  useWidgetThumbnails: () => ({
    thumbnails: h.thumbnails,
    setThumbnail: h.setThumbnail,
    removeThumbnail: h.removeThumbnail,
    copyThumbnailTo: h.copyThumbnailTo,
    ensureThumbnailsLoaded: () => h.loaded,
    isFresh: () => false,
    thumbnailFor: (id: string) => h.thumbnails.value[id]
  })
}))
vi.mock('~/composables/widgets/useWidgetCapture', () => ({
  useWidgetCapture: () => ({
    isCapturable: (id: string) => h.capturable(id),
    renderDashboardShot: h.shot
  })
}))
vi.mock('~/composables/widgets/useDashboards', async () => {
  const { computed: c, ref: r } = await import('vue')
  return {
    useDashboards: () => ({
      activeDashboard: c(() => h.state.screens.find((d) => d.id === h.state.activeId)),
      workspaces: c(() => [{ id: 'ws1', dashboards: h.state.screens }]),
      canvasSize: r({ w: 1600, h: 900 }),
      isGesturing: () => h.gesturing
    })
  }
})
vi.mock('~/composables/ui-chrome/useChromeBusy', () => ({ useChromeBusy: () => h.busy, useChromeIdle: () => h.idle }))
vi.mock('~/composables/ui-chrome/usePhoneLayout', () => ({ usePhoneLayout: () => ({ isPhone: h.phone }) }))
vi.mock('~/composables/settings/useAppearance', async () => {
  const { ref: r } = await import('vue')
  return { useAppearancePrefs: () => r({ theme: 'midnight' }) }
})
vi.mock('~/utils/idle', () => ({ whenIdleAsync: async () => {} }))
vi.mock('~/marketplace/layoutPicture', () => ({ composeLayoutPicture: h.compose, composeMosaicPicture: h.mosaic }))
vi.mock('~/widgets/db', () => ({
  getScreenLibrary: async () => h.library,
  getWorkspaceLibrary: async () => h.workspaceLibrary
}))
mockNuxtImport('useColorMode', () => () => ({ value: 'dark' }))

import {
  resetScreenPictures,
  startScreenPictures,
  useScreenPictures,
  SCREEN_SHOT_DEBOUNCE_MS,
  SCREEN_SHOT_REFRESH_MS,
  SCREEN_SHOT_REFRESH_WINDOW_MS,
  SCREEN_SHOT_SETTLE_MS,
  SCREEN_SHOT_THROTTLE_MS
} from '~/composables/library/useScreenPictures'

const PICTURE = 'data:image/jpeg;base64,c2hvdA=='

function widget(id: string, fx = 0) {
  return { id, title: id, fx, fy: 0, fw: 0.5, fh: 1 }
}

function dashboard(id: string, over: Partial<Dashboard> = {}): Dashboard {
  return { id, name: id, widgets: [widget(`${id}-w1`), widget(`${id}-w2`, 0.5)], groups: [], boardElements: [], ...over }
}

const RECT = { left: 0, top: 0, right: 1600, bottom: 900, width: 1600, height: 900, x: 0, y: 0, toJSON: () => ({}) }

const canvases: Record<string, HTMLElement & { scrollTop: number }> = {}

/** The canvas the shooter finds on the page, with its widget boxes on screen. */
function mountCanvas(d: Dashboard) {
  const el = document.createElement('div') as HTMLElement & { scrollTop: number }
  let scrollTop = 0
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = v } })
  canvases[d.id] = el
  el.setAttribute('data-nexow-dashboard-canvas', '')
  el.setAttribute('data-dashboard-id', d.id)
  el.getBoundingClientRect = () => RECT as DOMRect
  for (const w of d.widgets) {
    const box = document.createElement('div')
    box.dataset.widgetId = w.id
    box.getBoundingClientRect = () => ({ ...RECT, right: 800, width: 800 }) as DOMRect
    el.appendChild(box)
  }
  document.body.appendChild(el)
}

function canvasOf(url: string) {
  return { toDataURL: () => url }
}

let visibility: DocumentVisibilityState = 'visible'

/** Long enough for the debounce, the settle and the shot itself. */
const SHOT_MS = SCREEN_SHOT_DEBOUNCE_MS + SCREEN_SHOT_SETTLE_MS + 50

async function start() {
  startScreenPictures()
  await vi.advanceTimersByTimeAsync(0)
}

const storedKeys = () => h.setThumbnail.mock.calls.map((c) => c[0])

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  document.body.innerHTML = ''
  resetScreenPictures()
  h.thumbnails = ref({})
  h.busy = ref(false)
  h.idle = ref(true)
  h.phone = ref(false)
  h.gesturing = false
  h.capturable = () => true
  h.loaded = Promise.resolve()
  h.library = []
  h.workspaceLibrary = []
  h.mosaic.mockClear()
  h.state = reactive({ screens: [dashboard('d1'), dashboard('d2')], activeId: 'd1' })
  h.setThumbnail.mockReset().mockImplementation(async (key: string, url: string) => {
    h.thumbnails.value = { ...h.thumbnails.value, [key]: url }
  })
  h.removeThumbnail.mockClear()
  h.copyThumbnailTo.mockReset().mockImplementation(async (from: string, to: string) => {
    h.thumbnails.value = { ...h.thumbnails.value, [to]: h.thumbnails.value[from]! }
  })
  h.shot.mockReset().mockImplementation(async () => canvasOf(PICTURE))
  h.compose.mockClear()
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  for (const d of h.state.screens) mountCanvas(d)
})

afterEach(() => {
  resetScreenPictures()
  vi.useRealTimers()
})

describe('the background shooter', () => {
  it('photographs the active screen once things are quiet, not before', async () => {
    await start()
    await vi.advanceTimersByTimeAsync(SCREEN_SHOT_DEBOUNCE_MS - 100)
    expect(h.shot).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(SCREEN_SHOT_SETTLE_MS + 200)
    expect(h.shot).toHaveBeenCalledTimes(1)
    // Thumbnail-sized: small widget rasters, nothing scrolled off the viewport.
    expect(h.shot).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      720,
      { widgetPixelRatio: 0.5, visibleOnly: true }
    )
    expect(h.setThumbnail).toHaveBeenCalledWith('screen:d1', PICTURE)
  })

  it('takes one shot for a burst of edits', async () => {
    await start()
    for (let i = 1; i <= 5; i++) {
      h.state.screens[0]!.widgets[0]!.fx = i / 100
      await vi.advanceTimersByTimeAsync(500)
    }
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(1)
  })

  it('retakes the picture after the screen changes', async () => {
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(1)

    h.state.screens[0]!.widgets[0]!.fw = 0.3
    await vi.advanceTimersByTimeAsync(SCREEN_SHOT_THROTTLE_MS + SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(2)
  })

  // A widget rebuilt: the preview pipeline retakes ITS picture, and that is the change.
  it('retakes the picture when a widget on it gets a new preview', async () => {
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    h.thumbnails.value = { ...h.thumbnails.value, 'd1-w1': 'data:image/jpeg;base64,bmV3' }
    await vi.advanceTimersByTimeAsync(SCREEN_SHOT_THROTTLE_MS + SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(2)
  })

  it('does not reshoot for a screen rename', async () => {
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    h.state.screens[0]!.name = 'Renamed'
    await vi.advanceTimersByTimeAsync(SCREEN_SHOT_THROTTLE_MS + SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(1)
  })

  it('waits at least the throttle between two shots of the same screen', async () => {
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    h.state.screens[0]!.widgets[0]!.fw = 0.3
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(SCREEN_SHOT_THROTTLE_MS)
    expect(h.shot).toHaveBeenCalledTimes(2)
  })

  it('holds the shot while a gesture is live, and takes it after', async () => {
    h.gesturing = true
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS * 2)
    expect(h.shot).not.toHaveBeenCalled()

    h.gesturing = false
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(1)
  })

  it('holds the shot while the chrome is busy', async () => {
    h.busy.value = true
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS * 2)
    expect(h.shot).not.toHaveBeenCalled()

    h.busy.value = false
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(1)
  })

  it('never shoots in a hidden tab; looks again when it comes back', async () => {
    visibility = 'hidden'
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS * 2)
    expect(h.shot).not.toHaveBeenCalled()

    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(1)
  })

  // A phone shoots what it shows (its stacked layout), into its own key: the desktop's
  // landscape shot and the phone's portrait one never overwrite each other.
  it('shoots the phone layout into its own key', async () => {
    h.phone.value = true
    h.thumbnails.value = { 'screen:d1': 'data:image/jpeg;base64,ZGVzaw==' }
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(storedKeys()).toEqual(['screen-m:d1'])
    expect(h.thumbnails.value['screen:d1']).toBe('data:image/jpeg;base64,ZGVzaw==')
  })

  // The picture is the top of the stack; scrolled down, it waits until the stack is back up.
  it('waits for a phone stack scrolled away from its top', async () => {
    h.phone.value = true
    canvases.d1!.scrollTop = 400
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS * 3)
    expect(h.shot).not.toHaveBeenCalled()

    canvases.d1!.scrollTop = 0
    canvases.d1!.dispatchEvent(new Event('scroll'))
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(storedKeys()).toEqual(['screen-m:d1'])
  })

  // Rearranging on a phone touches only the phone-only fields: the desktop picture stays.
  it('does not reshoot the desktop picture for a phone rearrange', async () => {
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    h.state.screens[0]!.mobileOrder = ['d1-w2', 'd1-w1']
    await vi.advanceTimersByTimeAsync(SCREEN_SHOT_THROTTLE_MS + SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(1)
  })

  it('skips an empty screen and a screen shared with this account', async () => {
    h.state.screens[0]!.widgets = []
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(h.shot).not.toHaveBeenCalled()

    h.state.screens[1]!.collabId = 's1'
    h.state.activeId = 'd2'
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(h.shot).not.toHaveBeenCalled()
  })

  it('waits for the widgets on screen to be capturable', async () => {
    let ready = false
    h.capturable = () => ready
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS + 2000)
    expect(h.shot).not.toHaveBeenCalled()

    ready = true
    await vi.advanceTimersByTimeAsync(SCREEN_SHOT_SETTLE_MS + 500)
    expect(h.shot).toHaveBeenCalledTimes(1)
  })

  it('throws away a shot the user switched screens under', async () => {
    h.shot.mockImplementationOnce(async () => {
      h.state.activeId = 'd2'
      return canvasOf(PICTURE)
    })
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(storedKeys()).not.toContain('screen:d1')

    // The screen it switched to gets its own turn.
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(storedKeys()).toContain('screen:d2')
  })

  it('throws away a shot the screen was edited under, and retakes it', async () => {
    h.shot.mockImplementationOnce(async () => {
      h.state.screens[0]!.widgets[0]!.fx = 0.2
      return canvasOf(PICTURE)
    })
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(storedKeys()).not.toContain('screen:d1')

    await vi.advanceTimersByTimeAsync(SCREEN_SHOT_THROTTLE_MS + SHOT_MS)
    expect(storedKeys()).toContain('screen:d1')
  })

  // A visit is not a change: an unchanged screen keeps its picture.
  it('does not reshoot a screen visited again unchanged, only one changed while away', async () => {
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    h.state.activeId = 'd2'
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(2)

    h.state.activeId = 'd1'
    await vi.advanceTimersByTimeAsync(SCREEN_SHOT_THROTTLE_MS + SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(2)

    // The Copilot (or another device) rearranges d2 while it is hidden.
    h.state.screens[1]!.widgets[1]!.fh = 0.5
    h.state.activeId = 'd2'
    await vi.advanceTimersByTimeAsync(SCREEN_SHOT_THROTTLE_MS + SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(3)
  })

  it('gives up on a screen whose shots come back empty, until it changes', async () => {
    h.shot.mockImplementation(async () => canvasOf('data:,'))
    await start()
    await vi.advanceTimersByTimeAsync((SCREEN_SHOT_THROTTLE_MS + SHOT_MS) * 4)
    expect(h.shot).toHaveBeenCalledTimes(2)
    expect(h.setThumbnail).not.toHaveBeenCalled()

    h.state.screens[0]!.widgets[0]!.fx = 0.1
    await vi.advanceTimersByTimeAsync(SCREEN_SHOT_THROTTLE_MS + SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(3)
  })

  it('waits for the stored pictures before deciding anything', async () => {
    let land!: () => void
    h.loaded = new Promise<void>((r) => { land = r })
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS * 2)
    expect(h.shot).not.toHaveBeenCalled()

    land()
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(1)
  })

  it('shoots sooner when the Screens tab asks', async () => {
    await start()
    useScreenPictures().requestShot()
    await vi.advanceTimersByTimeAsync(800 + SCREEN_SHOT_SETTLE_MS + 50)
    expect(h.shot).toHaveBeenCalledTimes(1)
  })
})

describe('housekeeping', () => {
  it('drops the pictures of screens and saved screens that are gone', async () => {
    h.thumbnails.value = {
      'screen:d1': PICTURE,
      'screen:deleted': PICTURE,
      'screen-lib:e1': PICTURE,
      'screen-lib:gone': PICTURE,
      'd1-w1': PICTURE
    }
    h.library = [{ id: 'e1' }]
    await start()
    expect(h.removeThumbnail.mock.calls.map((c) => c[0]).sort()).toEqual(['screen-lib:gone', 'screen:deleted'])
  })

  // An empty tree is "not loaded", never "everything is an orphan".
  it('never sweeps against an empty tree', async () => {
    h.thumbnails.value = { 'screen:d1': PICTURE }
    h.state.screens = []
    await start()
    expect(h.removeThumbnail).not.toHaveBeenCalled()
  })
})

describe('saved screens', () => {
  it('copies the live screen\'s picture onto a freshly-saved entry', async () => {
    h.thumbnails.value = { 'screen:d1': PICTURE }
    await useScreenPictures().copyToEntry('d1', 'e1')
    expect(h.copyThumbnailTo).toHaveBeenCalledWith('screen:d1', 'screen-lib:e1')
  })

  it('shoots a screen never photographed for the entry, and keeps it for the screen too', async () => {
    await start()
    const copied = useScreenPictures().copyToEntry('d1', 'e1')
    await vi.advanceTimersByTimeAsync(SCREEN_SHOT_SETTLE_MS + 50)
    await copied
    expect(storedKeys()).toEqual(['screen-lib:e1', 'screen:d1'])
  })

  it('draws a picture for an entry that has none, once', async () => {
    const entry = { id: 'e1', title: 'Saved', screen: { title: 'S', widgets: [], groups: [], links: [] } }
    const { backfillEntry } = useScreenPictures()
    await Promise.all([backfillEntry(entry as never), backfillEntry(entry as never)])
    expect(h.compose).toHaveBeenCalledTimes(1)
    expect(h.setThumbnail).toHaveBeenCalledWith('screen-lib:e1', 'data:image/jpeg;base64,ZHJhd24=')
  })

  // The real shot can land while the drawing is being made: the drawing must not win.
  it('never paints the drawing over a picture that landed meanwhile', async () => {
    h.compose.mockImplementationOnce(async () => {
      h.thumbnails.value = { ...h.thumbnails.value, 'screen-lib:e1': PICTURE }
      return 'data:image/jpeg;base64,ZHJhd24='
    })
    const entry = { id: 'e1', title: 'Saved', screen: { title: 'S', widgets: [], groups: [], links: [] } }
    await useScreenPictures().backfillEntry(entry as never)
    expect(h.setThumbnail).not.toHaveBeenCalled()
  })

  it('deletes a deleted entry\'s picture', async () => {
    await useScreenPictures().removeEntryPicture('e1')
    expect(h.removeThumbnail).toHaveBeenCalledWith('screen-lib:e1')
  })
})

describe('refreshing for live data', () => {
  const REFRESH_MS = SCREEN_SHOT_REFRESH_MS + SCREEN_SHOT_SETTLE_MS + 100

  it('re-shoots the screen being looked at every quarter hour, storing only a changed picture', async () => {
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    expect(h.shot).toHaveBeenCalledTimes(1)

    // The data did not move: same picture, nothing stored (nothing uploaded).
    await vi.advanceTimersByTimeAsync(REFRESH_MS)
    expect(h.shot).toHaveBeenCalledTimes(2)
    expect(h.setThumbnail).toHaveBeenCalledTimes(1)

    // It moved: the new picture is stored.
    h.shot.mockImplementation(async () => canvasOf('data:image/jpeg;base64,bW92ZWQ='))
    await vi.advanceTimersByTimeAsync(REFRESH_MS)
    expect(h.shot).toHaveBeenCalledTimes(3)
    expect(h.thumbnails.value['screen:d1']).toBe('data:image/jpeg;base64,bW92ZWQ=')
  })

  it('waits for the user to pause before refreshing', async () => {
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    h.idle.value = false
    await vi.advanceTimersByTimeAsync(REFRESH_MS + 60_000)
    expect(h.shot).toHaveBeenCalledTimes(1)

    h.idle.value = true
    await vi.advanceTimersByTimeAsync(30_000 + SCREEN_SHOT_SETTLE_MS + 100)
    expect(h.shot).toHaveBeenCalledTimes(2)
  })

  // A dashboard left open overnight stops shooting; the next input resumes it.
  it('stops an hour after the last input, and resumes on the next one', async () => {
    await start()
    await vi.advanceTimersByTimeAsync(SCREEN_SHOT_REFRESH_WINDOW_MS + 2 * SCREEN_SHOT_REFRESH_MS)
    const shotsInTheHour = h.shot.mock.calls.length
    await vi.advanceTimersByTimeAsync(4 * SCREEN_SHOT_REFRESH_MS)
    expect(h.shot).toHaveBeenCalledTimes(shotsInTheHour)

    h.idle.value = false
    await vi.advanceTimersByTimeAsync(0)
    h.idle.value = true
    await vi.advanceTimersByTimeAsync(REFRESH_MS)
    expect(h.shot).toHaveBeenCalledTimes(shotsInTheHour + 1)
  })
})

describe('what the cards show', () => {
  it('prefers this device\'s own kind of picture, then the other\'s', () => {
    h.thumbnails.value = { 'screen:d1': 'desk', 'screen-m:d1': 'phone', 'screen-m:d2': 'phone-only' }
    const pictures = useScreenPictures()
    expect(pictures.pictureForScreen('d1')).toBe('desk')
    expect(pictures.pictureForScreen('d2')).toBe('phone-only')
    h.phone.value = true
    expect(pictures.pictureForScreen('d1')).toBe('phone')
  })

  // Only a device that took the picture knows what it showed.
  it('marks a screen changed since this device shot it, and nothing else', async () => {
    await start()
    await vi.advanceTimersByTimeAsync(SHOT_MS)
    const { isScreenOutdated } = useScreenPictures()
    expect(isScreenOutdated(h.state.screens[0]!)).toBe(false)

    h.state.activeId = 'd2'
    await vi.advanceTimersByTimeAsync(0)
    h.state.screens[0]!.widgets[0]!.fw = 0.25
    expect(isScreenOutdated(h.state.screens[0]!)).toBe(true)

    // Synced from another device, never shot here: no claim either way.
    h.thumbnails.value = { ...h.thumbnails.value, 'screen:d3': PICTURE }
    expect(isScreenOutdated(dashboard('d3'))).toBe(false)
  })
})

describe('saved workspaces', () => {
  it('saves a workspace\'s screens\' pictures as one mosaic', async () => {
    h.thumbnails.value = { 'screen:d1': PICTURE }
    const workspace = { id: 'ws1', name: 'Desk', activeDashboardId: 'd1', dashboards: [...h.state.screens, dashboard('empty', { widgets: [] })] }
    await useScreenPictures().saveWorkspacePicture(workspace as never, 'w1')
    expect(h.mosaic).toHaveBeenCalledWith([
      { picture: PICTURE, title: 'd1' },
      { picture: null, title: 'd2' }
    ])
    expect(h.setThumbnail).toHaveBeenCalledWith('workspace-lib:w1', 'data:image/jpeg;base64,bW9zYWlj')
  })

  it('draws an older saved workspace once, and deletes a deleted one\'s picture', async () => {
    const entry = { id: 'w1', title: 'Old', screens: [{ title: 'S', widgets: [], groups: [], links: [] }] }
    const pictures = useScreenPictures()
    await Promise.all([pictures.backfillWorkspaceEntry(entry as never), pictures.backfillWorkspaceEntry(entry as never)])
    expect(h.compose).toHaveBeenCalledTimes(1)
    expect(h.setThumbnail).toHaveBeenCalledWith('workspace-lib:w1', 'data:image/jpeg;base64,ZHJhd24=')

    await pictures.removeWorkspaceEntryPicture('w1')
    expect(h.removeThumbnail).toHaveBeenCalledWith('workspace-lib:w1')
  })

  it('sweeps a saved workspace\'s picture once the workspace is gone', async () => {
    h.thumbnails.value = { 'workspace-lib:w1': PICTURE, 'workspace-lib:gone': PICTURE, 'screen-m:gone': PICTURE }
    h.workspaceLibrary = [{ id: 'w1' }]
    await start()
    expect(h.removeThumbnail.mock.calls.map((c) => c[0]).sort()).toEqual(['screen-m:gone', 'workspace-lib:gone'])
  })
})

