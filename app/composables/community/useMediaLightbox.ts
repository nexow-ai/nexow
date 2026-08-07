// Coordination between the fullscreen media lightbox and whatever modal layer
// sits underneath it. The lightbox is teleported to <body>, so to the post
// modal's dismissable layer every press in it is an "outside press" — hosts
// read this gate to suspend their own dismissal while a lightbox is up, so
// closing the lightbox (backdrop click, ✕, Esc) lands the user back on the
// post, never on the page behind it.

/** Count of currently-open media lightboxes (0 = none). */
export function useMediaLightboxDepth() {
  return useState<number>('nexow-media-lightbox-depth', () => 0)
}
