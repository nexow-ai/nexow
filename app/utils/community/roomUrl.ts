// Canonical public URL for a chat room permalink (/r/<id>), sharing the same
// origin resolution as profile/post links (see postUrl.ts / profile/publicUrl.ts).

import { publicShareOrigin } from '~/utils/profile/publicUrl'

export function publicRoomPath(roomId: string): string {
  return `/r/${roomId}`
}

export function publicRoomUrl(roomId: string): string {
  const origin = publicShareOrigin() || (import.meta.client ? window.location.origin : '')
  return `${origin}${publicRoomPath(roomId)}`
}
