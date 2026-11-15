// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
afterEach(() => { vi.restoreAllMocks(); vi.resetModules() })
describe('profile video stills', () => {
  it('serializes visible frame extraction without playing and frees each decoder', async () => {
    const original = document.createElement.bind(document)
    const videos: HTMLVideoElement[] = []
    const pause = vi.fn(), load = vi.fn(), play = vi.fn()
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = original(tag)
      if (tag === 'video') {
        const video = el as HTMLVideoElement
        video.pause = pause; video.load = load; video.play = play
        Object.defineProperties(video, { videoWidth: { value: 1920 }, videoHeight: { value: 1080 }, duration: { value: 10 } })
        videos.push(video)
      }
      if (tag === 'canvas') {
        const canvas = el as HTMLCanvasElement
        canvas.getContext = vi.fn(() => ({ drawImage: vi.fn() })) as unknown as HTMLCanvasElement['getContext']
        canvas.toDataURL = vi.fn(() => 'data:image/jpeg;base64,poster')
      }
      return el
    }) as typeof document.createElement)
    const { profileVideoPoster } = await import('~/utils/community/videoPoster')
    const signal = new AbortController().signal
    const first = profileVideoPoster('https://example.test/one.mp4', 'viewer', signal)
    const second = profileVideoPoster('https://example.test/two.mp4', 'viewer', signal)
    await vi.waitFor(() => expect(videos).toHaveLength(1))
    videos[0]!.dispatchEvent(new Event('loadedmetadata'))
    videos[0]!.dispatchEvent(new Event('seeked'))
    await expect(first).resolves.toContain('data:image/jpeg')
    await vi.waitFor(() => expect(videos).toHaveLength(2))
    videos[1]!.dispatchEvent(new Event('loadedmetadata'))
    videos[1]!.dispatchEvent(new Event('seeked'))
    await second
    expect(play).not.toHaveBeenCalled()
    expect(pause).toHaveBeenCalledTimes(2)
    expect(load).toHaveBeenCalledTimes(2)
    expect(videos.every(video => !video.getAttribute('src'))).toBe(true)
    await profileVideoPoster('https://example.test/one.mp4', 'viewer', signal)
    expect(videos).toHaveLength(2)
  })
  it('does not request an offscreen or aborted thumbnail', async () => {
    const create = vi.spyOn(document, 'createElement')
    const controller = new AbortController(); controller.abort()
    const { profileVideoPoster } = await import('~/utils/community/videoPoster')
    await expect(profileVideoPoster('https://example.test/never.mp4', 'viewer', controller.signal)).resolves.toBeNull()
    expect(create).not.toHaveBeenCalled()
  })
})
