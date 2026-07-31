// useCanvasLink — the "Copy link" menu item on a screen, a workspace and a widget.
//
// What this protects:
//  - the link is built from the NAMES it is handed, never read off the address bar.
//    That is the whole reason copying from the workspace rail gives you a link to
//    THAT workspace while you are looking at a different one;
//  - it goes through the deep-link contract (`/?w=…&screen=…&widget=…`), absolute,
//    so what lands on the clipboard is pasteable into a chat;
//  - a clipboard that refuses (insecure origin, denied permission) still SHOWS the
//    link — the source's comment calls out that failing silently is the bug here.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { useCanvasLink } from '~/composables/ui-chrome/useCanvasLink'
import { notify } from '~/utils/notify'

// Only `notify` is swapped: a client plugin registers the real sink at boot, and a
// module missing `registerNotifySink` would abort the whole plugin chain (which is
// also what installs i18n — see vitest.config.ts).
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...await importOriginal<typeof import('~/utils/notify')>(),
  notify: vi.fn()
}))

const notified = vi.mocked(notify)
const writeText = vi.fn(async (_text: string) => {})

type CanvasLink = ReturnType<typeof useCanvasLink>

enableAutoUnmount(afterEach)

/** useI18n must run inside a setup(), so the composable is bound from a harness. */
async function mountCanvasLink(): Promise<CanvasLink> {
  let api!: CanvasLink
  await mountSuspended(defineComponent({
    setup() {
      api = useCanvasLink()
      return () => h('div')
    }
  }))
  return api
}

function lastNotice() {
  const call = notified.mock.calls.at(-1)
  return call![0]
}

beforeEach(() => {
  notified.mockClear()
  writeText.mockClear()
  writeText.mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    writable: true,
    value: { writeText }
  })
})

afterEach(() => {
  window.history.replaceState({}, '', '/')
})

describe('useCanvasLink', () => {
  it('builds the link from the names it is given, not from the address bar', async () => {
    const { copyCanvasLink } = await mountCanvasLink()
    // The user is LOOKING at a different workspace/screen than the one they
    // right-clicked in the rail.
    window.history.replaceState({}, '', '/?w=Crypto&screen=Elsewhere')

    await copyCanvasLink('Forex', 'Oanda')

    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0]![0]).toBe(`${window.location.origin}/?w=Forex&screen=Oanda`)
  })

  it('omits the screen and widget when there is nothing to point at', async () => {
    const { copyCanvasLink } = await mountCanvasLink()

    await copyCanvasLink('My Desk')
    // Spaces ride as '+', which is what URLSearchParams emits and reads better than
    // %20 in a pasted link.
    expect(writeText.mock.calls[0]![0]).toBe(`${window.location.origin}/?w=My+Desk`)

    await copyCanvasLink('My Desk', null, null)
    expect(writeText.mock.calls[1]![0]).toBe(`${window.location.origin}/?w=My+Desk`)
  })

  it('points at one widget when a title is given', async () => {
    const { copyCanvasLink } = await mountCanvasLink()

    await copyCanvasLink('Forex', 'Oanda', 'EUR Chart')

    expect(writeText.mock.calls[0]![0])
      .toBe(`${window.location.origin}/?w=Forex&screen=Oanda&widget=EUR+Chart`)
  })

  it('confirms the copy with the link itself', async () => {
    const { copyCanvasLink } = await mountCanvasLink()

    await copyCanvasLink('Forex', 'Oanda')

    expect(notified).toHaveBeenCalledTimes(1)
    const notice = lastNotice()
    expect(notice.level).toBe('success')
    expect(notice.title).toBe('Link copied')
    // The description carries the link so it is readable even from the toast.
    expect(notice.description).toBe(`${window.location.origin}/?w=Forex&screen=Oanda`)
  })

  it('still shows the link when the clipboard refuses', async () => {
    // No clipboard permission, or an insecure origin: the menu item must not look
    // like it did nothing.
    writeText.mockRejectedValueOnce(new Error('NotAllowedError'))
    const { copyCanvasLink } = await mountCanvasLink()

    await expect(copyCanvasLink('Forex', 'Oanda')).resolves.toBeUndefined()

    const notice = lastNotice()
    expect(notice.level).toBe('info')
    expect(notice.description).toBe(`${window.location.origin}/?w=Forex&screen=Oanda`)
  })

  it('survives a browser with no clipboard API at all', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      writable: true,
      value: undefined
    })
    const { copyCanvasLink } = await mountCanvasLink()

    await expect(copyCanvasLink('Forex', 'Oanda')).resolves.toBeUndefined()

    expect(lastNotice().level).toBe('info')
  })
})
