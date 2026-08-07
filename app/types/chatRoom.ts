// SSR payload of the /r/<id> room permalink page (server/api/public-room/[id].get.ts).
// Only ever describes a main/public room — see that route's own comment for why
// private rooms are excluded entirely rather than filtered by a visibility tier.
export interface PublicRoomSnapshot {
  room: {
    id: string
    kind: 'main' | 'public'
    title: string
    description: string | null
    coverUrl: string | null
    coverKind: 'image' | 'video' | null
    memberCount: number
    messageCount: number
    assetCount: number
    onlineCount: number
    createdAt: string
  } | null
  creator: { username: string | null, display_name: string | null, avatar_url: string | null } | null
}
