// Looks applied to the camera widget's live preview, and baked into the photos
// and camera-videos it saves.
//
// The preview is a CSS `filter` on the <video>. A photo (and a camera recording)
// redraws the raw frames onto a canvas with the same filter string, because
// drawImage does not see CSS on the element — without the second application the
// saved file would be the unfiltered camera while the screen showed the filter.
// Screen and window recordings don't need that: the filtered element is already
// in the captured pixels.

export const CAMERA_FILTERS = [
  { id: 'none', css: 'none' },
  { id: 'mono', css: 'grayscale(1)' },
  { id: 'sepia', css: 'sepia(0.9)' },
  { id: 'warm', css: 'sepia(0.35) saturate(1.35) hue-rotate(-12deg)' },
  { id: 'cool', css: 'saturate(0.85) hue-rotate(18deg) brightness(1.05)' },
  { id: 'vivid', css: 'saturate(1.65) contrast(1.08)' },
  { id: 'noir', css: 'grayscale(1) contrast(1.35) brightness(0.92)' },
  { id: 'fade', css: 'contrast(0.88) saturate(0.72) brightness(1.08)' }
] as const

export type CameraFilterId = (typeof CAMERA_FILTERS)[number]['id']

export function isCameraFilterId(id: string): id is CameraFilterId {
  return CAMERA_FILTERS.some((filter) => filter.id === id)
}

/** CSS filter for a stored id. An unknown id (a stale preference) is no filter. */
export function cameraFilterCss(id: string): string {
  return CAMERA_FILTERS.find((filter) => filter.id === id)?.css ?? 'none'
}
