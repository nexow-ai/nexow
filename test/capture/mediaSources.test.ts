// @vitest-environment node
//
// ~/capture/mediaSources — the picker rules the screen recorder and room live sessions share.
// The ones that matter: whole screens reach the picker ONLY when a whole screen is the
// request (and then capture-bounded), this tab is always pickable, and `preferCurrentTab`
// is omitted — not false — for a whole-screen request.

import { describe, expect, it } from 'vitest'
import { cameraConstraints, displayMediaOptions, MIC_CONSTRAINTS } from '~/capture/mediaSources'
import { MONITOR_CAPTURE_MAX } from '~/capture/recorderLimits'

describe('displayMediaOptions', () => {
  it('keeps monitors out of a this-tab request', () => {
    const o = displayMediaOptions({ wholeScreen: false, withAudio: false })
    expect(o.monitorTypeSurfaces).toBe('exclude')
    expect(o.preferCurrentTab).toBe(true)
    expect(o.selfBrowserSurface).toBe('include')
    expect(o.video).toEqual({ frameRate: { ideal: 30, max: 30 } })
  })

  it('bounds a whole-screen capture and omits preferCurrentTab', () => {
    const o = displayMediaOptions({ wholeScreen: true, withAudio: true })
    expect(o.monitorTypeSurfaces).toBe('include')
    expect(o).not.toHaveProperty('preferCurrentTab')
    expect(o.audio).toBe(true)
    expect(o.video).toMatchObject({ width: { max: MONITOR_CAPTURE_MAX.width }, height: { max: MONITOR_CAPTURE_MAX.height } })
  })

  it('lets a live session switch surfaces, never a recording', () => {
    expect(displayMediaOptions({ wholeScreen: true, withAudio: false, allowSurfaceSwitch: true }).surfaceSwitching).toBe('include')
    expect(displayMediaOptions({ wholeScreen: true, withAudio: false }).surfaceSwitching).toBe('exclude')
  })

  it('passes a capture controller through only when there is one', () => {
    expect(displayMediaOptions({ wholeScreen: false, withAudio: false })).not.toHaveProperty('controller')
    const controller = {} as CaptureController
    expect(displayMediaOptions({ wholeScreen: false, withAudio: false, controller }).controller).toBe(controller)
  })
})

describe('camera and mic', () => {
  it('asks for the front camera at an ideal size, and a processed voice', () => {
    expect(cameraConstraints(1280, 720)).toEqual({ facingMode: { ideal: 'user' }, width: { ideal: 1280 }, height: { ideal: 720 } })
    expect(MIC_CONSTRAINTS).toEqual({ echoCancellation: true, noiseSuppression: true, autoGainControl: true })
  })
})
