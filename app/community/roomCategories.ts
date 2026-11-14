// What a community room is about: a short list made for conversations (not the widget
// categories). The database enforces the same list (0210's chat_rooms_category_check), and
// test/server/roomCategoriesMigration.test.ts keeps the two in step.

export const ROOM_CATEGORIES = [
  'trading', 'markets', 'crypto', 'news', 'tech', 'ai', 'builders', 'gaming', 'creators', 'learning', 'social', 'other'
] as const

export type RoomCategory = (typeof ROOM_CATEGORIES)[number]

export const ROOM_CATEGORY_ICONS: Record<RoomCategory, string> = {
  trading: 'i-lucide-candlestick-chart',
  markets: 'i-lucide-line-chart',
  crypto: 'i-lucide-bitcoin',
  news: 'i-lucide-newspaper',
  tech: 'i-lucide-cpu',
  ai: 'i-lucide-sparkles',
  builders: 'i-lucide-hammer',
  gaming: 'i-lucide-gamepad-2',
  creators: 'i-lucide-palette',
  learning: 'i-lucide-graduation-cap',
  social: 'i-lucide-users',
  other: 'i-lucide-shapes'
}

export function isRoomCategory(value: unknown): value is RoomCategory {
  return typeof value === 'string' && (ROOM_CATEGORIES as readonly string[]).includes(value)
}
