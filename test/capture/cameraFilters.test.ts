// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { CAMERA_FILTERS, cameraFilterCss, isCameraFilterId } from '~/capture/cameraFilters'

describe('camera filters', () => {
  it('has a real css filter for every id except none', () => {
    expect(cameraFilterCss('none')).toBe('none')
    for (const filter of CAMERA_FILTERS) {
      if (filter.id === 'none') continue
      expect(cameraFilterCss(filter.id)).toContain('(')
      expect(isCameraFilterId(filter.id)).toBe(true)
    }
  })

  it('treats an unknown id as no filter', () => {
    expect(isCameraFilterId('vintage')).toBe(false)
    expect(cameraFilterCss('vintage')).toBe('none')
  })
})
