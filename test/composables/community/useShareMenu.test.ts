// @vitest-environment node
//
// useShareMenu: the one builder every "share this link" surface uses — dropdown
// groups, `children` submenus and UiContextMenu flyouts all render the same
// {label, icon, onSelect} rows.
//
// The details that make it correct rather than merely present: the native OS
// sheet row only exists where the browser HAS one (offering a dead row on
// desktop would be a broken menu item), the payload is a GETTER so a menu built
// inside a computed shares the freshest URL — this is the bug the source comment
// is guarding against — mailto navigates in place while every other target opens
// a tab, and copy-link is opt-out with an overridable toast title. A browser with
// no clipboard must stay quiet rather than claim it copied.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { registerNotifySink, type AppNotice } from '~/utils/notify'
import type { SharePayload } from '~/utils/community/share'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

const opened: Array<[string, string?, string?]> = []
const notices: AppNotice[] = []
const writeText = vi.fn(async (_text: string) => {})
const share = vi.fn(async (_data: ShareData) => {})
let location: { href: string }

function installBrowser(opts: { share?: boolean, clipboard?: boolean } = {}): void {
  location = { href: 'about:blank' }
  vi.stubGlobal('window', {
    open: (url: string, target?: string, features?: string) => { opened.push([url, target, features]) },
    location
  })
  vi.stubGlobal('navigator', {
    ...(opts.share === false ? {} : { share }),
    ...(opts.clipboard === false ? {} : { clipboard: { writeText } })
  })
}

async function shareMenu() {
  const { useShareMenu } = await import('~/composables/community/useShareMenu')
  return useShareMenu()
}

const payload: SharePayload = {
  url: 'https://nexow.ai/p/abc',
  text: 'look at this',
  title: 'A post'
}

describe('useShareMenu', () => {
  beforeEach(() => {
    opened.length = 0
    notices.length = 0
    writeText.mockClear()
    share.mockClear()
    registerNotifySink((n) => { notices.push(n) })
    installBrowser()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('offers the OS sheet first, but only where the browser has one', async () => {
    const { shareMenuItems } = await shareMenu()

    const withSheet = shareMenuItems(() => payload)
    expect(withSheet[0]!.label).toBe('community.share.native')
    expect(withSheet[0]!.icon).toBe('i-lucide-share')

    installBrowser({ share: false })
    const withoutSheet = shareMenuItems(() => payload)
    expect(withoutSheet.map((i) => i.label)).not.toContain('community.share.native')
    // …and the rest of the menu is unchanged apart from that row.
    expect(withoutSheet).toHaveLength(withSheet.length - 1)
  })

  it('hands the OS sheet the url, text and title', async () => {
    const { shareMenuItems } = await shareMenu()

    shareMenuItems(() => payload)[0]!.onSelect()

    expect(share).toHaveBeenCalledWith({
      url: 'https://nexow.ai/p/abc',
      text: 'look at this',
      title: 'A post'
    })
  })

  it('reads the payload at SELECT time, so a menu built in a computed shares the fresh link', async () => {
    const { shareMenuItems } = await shareMenu()
    const live = { ...payload }

    // A distinct copied-title keeps this out of notify()'s identical-title
    // throttle, which would otherwise swallow the toast the next case asserts.
    const items = shareMenuItems(() => live, { copiedTitle: 'fresh-link-copied' })
    // The post got its permanent permalink after the menu was assembled.
    live.url = 'https://nexow.ai/p/final'

    items.find((i) => i.label === 'WhatsApp')!.onSelect()
    expect(opened[0]![0]).toContain(encodeURIComponent('https://nexow.ai/p/final'))

    items.find((i) => i.label === 'community.share.copyLink')!.onSelect()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('https://nexow.ai/p/final'))
  })

  it('opens every web intent in a new, opener-less tab', async () => {
    const { shareMenuItems } = await shareMenu()
    const items = shareMenuItems(() => payload)

    for (const label of ['WhatsApp', 'Telegram', 'X', 'Facebook', 'LinkedIn', 'Reddit']) {
      items.find((i) => i.label === label)!.onSelect()
    }

    expect(opened).toHaveLength(6)
    expect(opened.every(([, target, features]) => target === '_blank' && features === 'noopener,noreferrer')).toBe(true)
    expect(opened.map(([url]) => new URL(url).host)).toEqual([
      'wa.me', 't.me', 'x.com', 'www.facebook.com', 'www.linkedin.com', 'www.reddit.com'
    ])
  })

  it('navigates in place for email, so no blank tab is left behind', async () => {
    const { shareMenuItems } = await shareMenu()

    shareMenuItems(() => payload).find((i) => i.label === 'community.share.email')!.onSelect()

    expect(opened).toHaveLength(0)
    expect(location.href.startsWith('mailto:?subject=')).toBe(true)
    expect(location.href).toContain(encodeURIComponent('A post'))
    expect(location.href).toContain(encodeURIComponent('https://nexow.ai/p/abc'))
  })

  it('copy-link is last, copies, and toasts — with an overridable title', async () => {
    const { shareMenuItems } = await shareMenu()

    const items = shareMenuItems(() => payload)
    expect(items.at(-1)!.label).toBe('community.share.copyLink')
    items.at(-1)!.onSelect()

    await vi.waitFor(() => expect(notices).toHaveLength(1))
    expect(writeText).toHaveBeenCalledWith('https://nexow.ai/p/abc')
    expect(notices[0]).toMatchObject({ level: 'success', title: 'community.share.linkCopied' })

    const custom = shareMenuItems(() => payload, { copiedTitle: 'Profile link copied' })
    custom.at(-1)!.onSelect()
    await vi.waitFor(() => expect(notices).toHaveLength(2))
    expect(notices[1]!.title).toBe('Profile link copied')
  })

  it('copy-link can be left out for surfaces that already have their own', async () => {
    const { shareMenuItems } = await shareMenu()

    const items = shareMenuItems(() => payload, { copyLink: false })

    expect(items.map((i) => i.label)).not.toContain('community.share.copyLink')
    expect(items.at(-1)!.label).toBe('community.share.email')
  })

  it('a browser with no clipboard stays quiet instead of claiming it copied', async () => {
    installBrowser({ clipboard: false })
    const { copyShareLink } = await shareMenu()

    await expect(copyShareLink('https://nexow.ai/p/abc', 'no-clipboard-here')).resolves.toBeUndefined()

    expect(writeText).not.toHaveBeenCalled()
    expect(notices.some((n) => n.title === 'no-clipboard-here')).toBe(false)
  })

  it('every row carries a label and an icon, whatever menu renders it', async () => {
    const { shareMenuItems } = await shareMenu()

    for (const item of shareMenuItems(() => payload)) {
      expect(item.label.length).toBeGreaterThan(0)
      expect(item.icon).toMatch(/^i-/)
      expect(typeof item.onSelect).toBe('function')
    }
  })
})
