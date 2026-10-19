// What the widget share button should open: the marketplace publish dialog, or a
// community post preview.
//
// Code widgets (anything the model wrote, or the author edited past a starter)
// can be listed on the shelf. The empty-hero starters — a website, a photo, a
// camera, a media link — are not original programs, so they share as a post.

import { readCameraWidget } from './cameraWidget'
import { readEmbedWidget } from './embedWidget'
import { readImageWidget } from './imageWidget'
import { readPhoneWidget } from './phoneWidget'
import { tryResolveMediaEmbed } from '~/widgets/embedMedia'

/** `phone` is a billed resource bound to one account — never publishable. */
export type WidgetPublishKind = 'code' | 'website' | 'media' | 'image' | 'phone' | 'other'

export function widgetPublishKind(code: string | null | undefined): WidgetPublishKind {
  if (!code?.trim()) return 'other'
  if (readPhoneWidget(code)) return 'phone'
  if (readImageWidget(code)) return 'image'
  const embed = readEmbedWidget(code)
  if (embed) return tryResolveMediaEmbed(embed.url) ? 'media' : 'website'
  if (readCameraWidget(code)) return 'other'
  return 'code'
}

export function isCodeWidget(code: string | null | undefined): boolean {
  return widgetPublishKind(code) === 'code'
}
