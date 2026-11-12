// What the widget share button should open: the marketplace publish dialog, or a
// community post preview.
//
// Code widgets (anything the model wrote, or the author edited past a starter)
// can be listed on the shelf. The empty-hero starters — a website, a photo, an
// uploaded file, a camera, a media link — are not original programs: they share as
// a post and are never sold. A phone or a PC is a billed resource bound to one
// account, so it is neither.
//
// Read off widgetContentKind, the one classifier for what a widget IS, so Share and
// the widget's chrome (footer toolbar, header edit button) never disagree.

import { widgetContentKind } from './widgetContentKind'

export type WidgetPublishKind = 'code' | 'website' | 'media' | 'image' | 'file' | 'phone' | 'pc' | 'other'

export function widgetPublishKind(code: string | null | undefined): WidgetPublishKind {
  const kind = widgetContentKind(code)
  // Nothing to show of its own: posted as a plain widget post.
  if (kind === 'empty' || kind === 'camera') return 'other'
  return kind
}

export function isCodeWidget(code: string | null | undefined): boolean {
  return widgetPublishKind(code) === 'code'
}
