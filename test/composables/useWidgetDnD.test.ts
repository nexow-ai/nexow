// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { encodeWidgetDnd, decodeWidgetDnd, WIDGET_DND_MIME } from '~/composables/widgets/useWidgetDnD'

describe('widget DnD payload', () => {
  it('round-trips library and open payloads', () => {
    expect(decodeWidgetDnd(encodeWidgetDnd('library', 'abc'))).toEqual({ kind: 'library', id: 'abc' })
    expect(decodeWidgetDnd(encodeWidgetDnd('open', 'w-1'))).toEqual({ kind: 'open', id: 'w-1' })
  })

  it('keeps ids that themselves contain a colon', () => {
    // Only the first colon separates kind from id.
    expect(decodeWidgetDnd('library:a:b:c')).toEqual({ kind: 'library', id: 'a:b:c' })
  })

  it('rejects malformed or foreign payloads', () => {
    expect(decodeWidgetDnd(null)).toBeNull()
    expect(decodeWidgetDnd('')).toBeNull()
    expect(decodeWidgetDnd('noseparator')).toBeNull()
    expect(decodeWidgetDnd('bogus:123')).toBeNull()
    expect(decodeWidgetDnd('library:')).toBeNull()
  })

  it('exposes a stable MIME type', () => {
    expect(WIDGET_DND_MIME).toBe('application/x-nexow-widget')
  })
})
