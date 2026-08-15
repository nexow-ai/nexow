import { describe, expect, it } from 'vitest'
import { cameraWidgetCode, cameraWidgetTitle, readCameraWidget } from '~/utils/dashboard/cameraWidget'

describe('cameraWidget', () => {
  it('names the starter Camera', () => {
    expect(cameraWidgetTitle()).toBe('Camera')
  })

  it('round-trips the empty-hero tile', () => {
    expect(readCameraWidget(cameraWidgetCode())).toEqual({ title: 'Camera' })
    expect(readCameraWidget(cameraWidgetCode({ facingMode: 'user' })))
      .toEqual({ title: 'Camera', facingMode: 'user' })
  })

  it('returns null once the generated module is edited', () => {
    expect(readCameraWidget(cameraWidgetCode() + '\n// edited')).toBeNull()
    expect(readCameraWidget('export function render(){}')).toBeNull()
  })
})
