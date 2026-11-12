// What a widget IS, read from its active code: a program the builder wrote (or anyone
// edited past a starter), or one of the starters the empty widget offers — a website,
// a photo, an uploaded file (video, audio, PDF, Word, Excel), a camera, a phone, a
// desktop — or nothing yet.
//
// Only a 'code' widget has a builder worth reaching from its chrome: the editor tabs in
// its footer (Chat, Wires, Docs, Code, Backend, …) are about the program. A starter is a
// viewer of one thing, edited in its own way (the embed editor, the phone's settings) or
// not at all.
//
// Separate from widgetPublishKind (which decides what Share opens) on purpose: that one
// predates the file, desktop and empty kinds, and changing it would change publishing.

import { readCameraWidget } from './cameraWidget'
import { readEmbedWidget } from './embedWidget'
import { readImageWidget } from './imageWidget'
import { readMediaWidget } from './mediaWidget'
import { readFileWidget } from './fileWidget'
import { readPcWidget } from './pcWidget'
import { readPhoneWidget } from './phoneWidget'
import { tryResolveMediaEmbed } from '~/widgets/embedMedia'

export type WidgetContentKind =
  | 'code'
  | 'empty'
  | 'website'
  | 'media'
  | 'image'
  | 'file'
  | 'camera'
  | 'phone'
  | 'pc'

export function widgetContentKind(code: string | null | undefined): WidgetContentKind {
  if (!code?.trim()) return 'empty'
  if (readPhoneWidget(code)) return 'phone'
  if (readPcWidget(code)) return 'pc'
  if (readImageWidget(code)) return 'image'
  if (readMediaWidget(code)) return 'file'
  // The File widget (ctx.embed.file over one of its own uploaded files) — edited in the
  // file viewer, not the builder.
  if (readFileWidget(code)) return 'file'
  if (readCameraWidget(code)) return 'camera'
  const embed = readEmbedWidget(code)
  if (embed) return tryResolveMediaEmbed(embed.url) ? 'media' : 'website'
  return 'code'
}
