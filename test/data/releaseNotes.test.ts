// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { releaseNotesFor } from '~/data/releaseNotes'

describe('releaseNotes', () => {
  it('returns notes for a known version', () => {
    const notes = releaseNotesFor('0.4.0-dev.5')
    expect(notes?.version).toBe('0.4.0-dev.5')
    expect(notes?.features.length).toBeGreaterThan(0)
  })

  it('returns undefined for unknown versions', () => {
    expect(releaseNotesFor('0.0.0')).toBeUndefined()
  })
})
