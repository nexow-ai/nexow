import { describe, expect, it } from 'vitest'
import { useMediaLightboxDepth } from '~/composables/community/useMediaLightbox'

// The depth is the ONLY thing standing between "close the lightbox" and "close
// the post modal underneath it": the lightbox teleports to <body>, so every
// press inside it reads as an outside-press to the modal's dismissable layer.
// A host suspends its own dismissal while depth > 0.
describe('useMediaLightboxDepth', () => {
  it('starts closed and is shared across callers', () => {
    const depth = useMediaLightboxDepth()
    expect(depth.value).toBe(0)

    // The lightbox opens; the post modal underneath must see that immediately,
    // through its OWN call of the composable.
    depth.value++
    expect(useMediaLightboxDepth().value).toBe(1)

    depth.value = 0
  })

  it('counts nested lightboxes so the innermost close does not unlock the host', () => {
    const outer = useMediaLightboxDepth()
    outer.value = 0

    outer.value++
    useMediaLightboxDepth().value++
    expect(outer.value).toBe(2)

    // One closes — the host is still gated, because another is still up.
    outer.value--
    expect(outer.value).toBe(1)

    outer.value--
    expect(outer.value).toBe(0)
  })
})
