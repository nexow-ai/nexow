// @vitest-environment node
// Previews run under synthetic widget ids that only live in this browser. The
// desktop persistence layer must never ask the server for them: the embed route
// refuses them with a 400, which surfaced as "saved data could not be restored"
// on every shared preview.
import { describe, it, expect } from 'vitest'
import { isSyntheticPreviewId } from '~/composables/widgets/useDesktopWidgetPersistence'

describe('isSyntheticPreviewId', () => {
  it('leaves account widget ids to the server', () => {
    expect(isSyntheticPreviewId('7c9e6679-7425-40de-944b-e07fc1f90ae7')).toBe(false)
    expect(isSyntheticPreviewId('w_abc123')).toBe(false)
  })

  it('spots the ids previews run under', () => {
    expect(isSyntheticPreviewId('community:3475318b-0618-4ec5-ab6d-5758aa39e4b9')).toBe(true)
    expect(isSyntheticPreviewId('7c9e6679-7425-40de-944b-e07fc1f90ae7:page')).toBe(true)
  })
})
