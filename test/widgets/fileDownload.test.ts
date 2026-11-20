// ctx.files.download, host half: a widget's file reaches the viewer's device — saved
// at once on a live click, offered behind a Save button when the click has expired,
// handed to the mobile app inside its WebView — and refused when it is not a file.
import { describe, expect, it, vi } from 'vitest'
import { FileDownloadError, MAX_DOWNLOAD_BYTES, MOBILE_DOWNLOAD_HANDLER, deliverDownload, safeDownloadName } from '~/widgets/fileDownload'
import { registerNotifySink, type AppNotice } from '~/utils/notify'

const fit = () => new Blob([new Uint8Array([14, 16, 0x46, 0x49, 0x54])], { type: 'application/octet-stream' })

describe('safeDownloadName', () => {
  it('keeps a plain name', () => {
    expect(safeDownloadName('ride-2026-11-20.fit')).toBe('ride-2026-11-20.fit')
  })

  it('drops folders and characters a device refuses', () => {
    expect(safeDownloadName('../../etc/a:b?.fit')).toBe('a_b_.fit')
    expect(safeDownloadName('C:\\Users\\x\\ride.fit')).toBe('ride.fit')
  })

  it('names a nameless file', () => {
    expect(safeDownloadName('')).toBe('download')
    expect(safeDownloadName(undefined)).toBe('download')
    expect(safeDownloadName('...')).toBe('download')
  })

  it('cuts a long name but keeps its extension', () => {
    const name = safeDownloadName(`${'a'.repeat(300)}.fit`)
    expect(name.length).toBe(120)
    expect(name.endsWith('.fit')).toBe(true)
  })
})

describe('deliverDownload in a browser', () => {
  it('saves at once while the click is live, owner or not', async () => {
    const saveInBrowser = vi.fn()
    const how = await deliverDownload(fit(), 'ride.fit', { win: {} as never, saveInBrowser, userActive: () => true })
    expect(how).toBe('saved')
    expect(saveInBrowser).toHaveBeenCalledTimes(1)
    expect(saveInBrowser.mock.calls[0]![1]).toBe('ride.fit')
  })

  it('offers a Save button when the click has expired, and saves only on it', async () => {
    const notices: AppNotice[] = []
    registerNotifySink((n) => notices.push(n))
    const saveInBrowser = vi.fn()
    const how = await deliverDownload(fit(), 'ride.fit', { win: {} as never, saveInBrowser, userActive: () => false })
    expect(how).toBe('offered')
    expect(saveInBrowser).not.toHaveBeenCalled()
    const notice = notices.at(-1)!
    expect(notice.title).toBe('ride.fit is ready')
    expect(notice.duration).toBe(0)
    notice.actions![0]!.onClick()
    expect(saveInBrowser).toHaveBeenCalledTimes(1)
  })

  it('refuses an empty or oversized file, and anything that is not one', async () => {
    const env = { win: {} as never, saveInBrowser: vi.fn(), userActive: () => true }
    await expect(deliverDownload(new Blob([]), 'a.fit', env)).rejects.toBeInstanceOf(FileDownloadError)
    const big = { size: MAX_DOWNLOAD_BYTES + 1, type: '' }
    Object.setPrototypeOf(big, Blob.prototype)
    await expect(deliverDownload(big as Blob, 'a.fit', env)).rejects.toThrow(/up to 50 MB/)
    await expect(deliverDownload('nope' as never, 'a.fit', env)).rejects.toThrow(/needs the file contents/)
    expect(env.saveInBrowser).not.toHaveBeenCalled()
  })
})

describe('deliverDownload in the mobile app', () => {
  it('hands the bytes to the app, base64, with the name and type', async () => {
    const callHandler = vi.fn(async () => ({ ok: true }))
    const saveInBrowser = vi.fn()
    const how = await deliverDownload(fit(), 'ride.fit', { win: { flutter_inappwebview: { callHandler } } as never, saveInBrowser })
    expect(how).toBe('saved')
    expect(saveInBrowser).not.toHaveBeenCalled()
    expect(callHandler).toHaveBeenCalledWith(MOBILE_DOWNLOAD_HANDLER, {
      name: 'ride.fit',
      mime: 'application/octet-stream',
      data: btoa(String.fromCharCode(14, 16, 0x46, 0x49, 0x54))
    })
  })

  it("says so when the app is too old to know the handler", async () => {
    const callHandler = vi.fn(async () => null)
    await expect(deliverDownload(fit(), 'ride.fit', { win: { flutter_inappwebview: { callHandler } } as never }))
      .rejects.toThrow(/Update the app/)
  })

  it("passes on the app's own refusal", async () => {
    const callHandler = vi.fn(async () => ({ ok: false, error: 'No space left on the phone.' }))
    await expect(deliverDownload(fit(), 'ride.fit', { win: { flutter_inappwebview: { callHandler } } as never }))
      .rejects.toThrow('No space left on the phone.')
  })
})
