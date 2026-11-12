import { describe, it, expect, vi, afterEach } from 'vitest'
import { announce } from '~/utils/ui/announce'

const region = () => document.querySelector<HTMLElement>('[data-nexow-announcer]')

afterEach(() => {
  vi.useRealTimers()
})

describe('announce', () => {
  it('creates one hidden polite live region and fills it after a quiet moment', () => {
    vi.useFakeTimers()
    announce('Chart moved to 8, 0')
    const el = region()!
    expect(el.getAttribute('aria-live')).toBe('polite')
    expect(el.getAttribute('role')).toBe('status')
    expect(el.textContent).toBe('')
    vi.advanceTimersByTime(300)
    expect(el.textContent).toBe('Chart moved to 8, 0')
    announce('again')
    expect(document.querySelectorAll('[data-nexow-announcer]')).toHaveLength(1)
  })

  it('a burst of messages (an arrow key held down) announces only the last', () => {
    vi.useFakeTimers()
    announce('moved to 8, 0')
    vi.advanceTimersByTime(100)
    announce('moved to 16, 0')
    vi.advanceTimersByTime(100)
    announce('moved to 24, 0')
    vi.advanceTimersByTime(300)
    expect(region()!.textContent).toBe('moved to 24, 0')
  })

  it('ignores an empty message', () => {
    vi.useFakeTimers()
    announce('kept')
    vi.advanceTimersByTime(300)
    announce('')
    vi.advanceTimersByTime(300)
    expect(region()!.textContent).toBe('kept')
  })
})
