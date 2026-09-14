// Search index over the DM emoji/sticker catalogue. The picker is a grid of
// glyphs with no names on the buttons, so a query has to hit something else:
// the glyph itself, the group/pack label (localized by the caller), a small
// English keyword list, and — for stickers — any of those on a constituent
// emoji. Empty / one-letter text queries return nothing so "a" does not dump
// the whole catalogue.

import { COUNTRIES, countryFlagEmoji } from '~/utils/profile/country'
import { EMOJI_GROUPS, STICKER_PACKS } from './chatEmoji'

export interface EmojiSearchLabels {
  groups: Record<string, string>
  packs: Record<string, string>
}

export interface EmojiSearchHits {
  emojis: string[]
  stickers: string[]
}

const GROUP_KEYWORDS: Record<string, string> = {
  smileys: 'smile smiley face emotion mood',
  gestures: 'hand gesture body',
  people: 'people person family role job',
  hearts: 'heart love romance',
  animals: 'animal pet mammal bird',
  nature: 'nature plant flower tree',
  food: 'food drink eat meal',
  activity: 'sport activity medal event',
  games: 'game gaming toy puzzle chess',
  travel: 'travel place vehicle city',
  weather: 'weather sky sun rain clock time',
  clothing: 'clothing clothes fashion dress',
  music: 'music instrument sound',
  objects: 'object thing tool',
  markets: 'market finance trade',
  symbols: 'symbol sign mark',
  flags: 'flag country nation'
}

const FLAG_TERMS = new Map(
  COUNTRIES.map(([code, name]) => [
    countryFlagEmoji(code),
    `${code} ${name}`.toLocaleLowerCase()
  ])
)

/** Distinctive names the group list does not already cover. Space-separated. */
const EMOJI_KEYWORDS: Record<string, string> = {
  '😀': 'grin',
  '😂': 'laugh lol joy tears',
  '🤣': 'rofl laugh',
  '😍': 'love crush',
  '🤩': 'star struck wow',
  '😘': 'kiss',
  '🤔': 'think thinking hmm',
  '😴': 'sleep tired',
  '🥳': 'party celebrate',
  '😎': 'cool sunglasses',
  '🤓': 'nerd glasses',
  '😭': 'cry sob',
  '😡': 'angry mad rage',
  '🤬': 'swear angry',
  '💀': 'skull dead',
  '☠️': 'skull death',
  '👻': 'ghost',
  '👽': 'alien',
  '🤖': 'robot bot',
  '🫠': 'melt melting',
  '🫡': 'salute',
  '🥹': 'tears proud',
  '🫥': 'invisible dotted',
  '💩': 'poop poo',
  '🤡': 'clown',
  '🎃': 'pumpkin halloween',
  '👋': 'wave hello hi bye',
  '👌': 'ok okay',
  '✌️': 'peace victory',
  '🤞': 'luck hope',
  '👍': 'thumb up like yes',
  '👎': 'thumb down dislike no',
  '👏': 'clap applause',
  '🙌': 'hands raise',
  '🤝': 'handshake deal',
  '🙏': 'pray please thanks',
  '💪': 'muscle strong flex',
  '👀': 'eyes look',
  '💋': 'kiss lips',
  '🫶': 'heart hands',
  '🧑‍💻': 'dev code laptop',
  '🥷': 'ninja',
  '🦸': 'hero',
  '❤️': 'heart red love',
  '💔': 'heartbreak broken',
  '🔥': 'fire flame lit hot',
  '✨': 'sparkle shine',
  '⭐': 'star',
  '💥': 'boom explode',
  '🐶': 'dog puppy',
  '🐱': 'cat kitten',
  '🦊': 'fox',
  '🐻': 'bear bearish',
  '🐼': 'panda',
  '🦁': 'lion',
  '🐸': 'frog',
  '🐵': 'monkey',
  '🦄': 'unicorn',
  '🐝': 'bee',
  '🐙': 'octopus',
  '🐬': 'dolphin',
  '🦈': 'shark',
  '🌍': 'earth globe world',
  '🌙': 'moon night',
  '☀️': 'sun sunny',
  '🌊': 'wave ocean sea',
  '🍀': 'clover luck',
  '🍎': 'apple',
  '🍌': 'banana',
  '🍕': 'pizza',
  '🍔': 'burger',
  '🍟': 'fries',
  '🍣': 'sushi',
  '🍰': 'cake',
  '🎂': 'cake birthday',
  '☕': 'coffee tea cafe',
  '🍺': 'beer drink',
  '🍷': 'wine',
  '🍾': 'champagne celebrate',
  '⚽': 'soccer football',
  '🏀': 'basketball',
  '🎮': 'game gaming controller',
  '🕹️': 'joystick arcade',
  '🎲': 'dice',
  '🧩': 'puzzle',
  '♟️': 'chess',
  '🧸': 'teddy bear toy',
  '🪩': 'disco ball',
  '🏆': 'trophy win',
  '🎯': 'target bullseye',
  '🎨': 'art paint',
  '🎬': 'movie film',
  '🎧': 'headphones music',
  '🎸': 'guitar',
  '🎵': 'music note',
  '🚗': 'car',
  '🚕': 'taxi cab',
  '🚌': 'bus',
  '✈️': 'plane flight airport',
  '🚀': 'rocket moon launch',
  '🛸': 'ufo alien',
  '🏠': 'house home',
  '🏦': 'bank',
  '📱': 'phone mobile',
  '💻': 'laptop computer',
  '💡': 'idea bulb light',
  '🔑': 'key',
  '🎁': 'gift present',
  '🎉': 'party popper celebrate',
  '📧': 'email mail',
  '📦': 'package box',
  '📅': 'calendar date',
  '📌': 'pin',
  '🔒': 'lock locked',
  '🔓': 'unlock',
  '📈': 'chart up bull gain green',
  '📉': 'chart down bear loss red',
  '📊': 'chart bars stats',
  '💰': 'money bag cash',
  '💸': 'money fly cash',
  '🪙': 'coin crypto',
  '💳': 'card credit',
  '💵': 'dollar cash',
  '🤑': 'money face rich',
  '🐂': 'bull bullish',
  '🌕': 'moon full',
  '💎': 'diamond gem',
  '⚡': 'zap lightning energy',
  '❄️': 'cold snow ice',
  '✅': 'check yes done',
  '❌': 'x no cross',
  '❓': 'question',
  '❗': 'exclaim',
  '💯': 'hundred 100',
  '⚠️': 'warning',
  '🚫': 'forbidden no',
  '🆕': 'new',
  '🆗': 'ok okay',
  '♾️': 'infinity'
}

interface IndexedEmoji {
  emoji: string
  groupIds: string[]
  keywords: string[]
}

const index: IndexedEmoji[] = (() => {
  const map = new Map<string, { groupIds: string[], keywords: Set<string> }>()
  for (const group of EMOJI_GROUPS) {
    const groupTerms = splitTerms(GROUP_KEYWORDS[group.id] ?? '')
    for (const emoji of group.emojis) {
      const row = map.get(emoji) ?? { groupIds: [], keywords: new Set<string>() }
      row.groupIds.push(group.id)
      row.keywords.add(group.id)
      for (const term of groupTerms) row.keywords.add(term)
      for (const term of splitTerms(EMOJI_KEYWORDS[emoji] ?? '')) row.keywords.add(term)
      for (const term of splitTerms(FLAG_TERMS.get(emoji) ?? '')) row.keywords.add(term)
      map.set(emoji, row)
    }
  }
  return [...map.entries()].map(([emoji, row]) => ({
    emoji,
    groupIds: row.groupIds,
    keywords: [...row.keywords]
  }))
})()

const byEmoji = new Map(index.map((row) => [row.emoji, row]))

function splitTerms(raw: string): string[] {
  return raw.split(/\s+/).filter(Boolean)
}

function normalize(raw: string): string {
  return raw.trim().toLocaleLowerCase()
}

function hasEmojiGlyph(text: string): boolean {
  return /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(text)
}

function matchesRow(
  row: IndexedEmoji,
  q: string,
  groupLabels: Record<string, string>
): boolean {
  if (row.emoji.includes(q) || q.includes(row.emoji)) return true
  if (q.length < 2 && !hasEmojiGlyph(q)) return false
  for (const term of row.keywords) {
    // Two-letter queries are ISO codes / short keywords — substring would
    // light up Australia for "us". Longer names still prefix/contain match.
    if (q.length <= 2) {
      if (term === q) return true
      continue
    }
    if (term.includes(q) || (term.length >= 3 && q.includes(term))) return true
  }
  for (const id of row.groupIds) {
    const label = normalize(groupLabels[id] ?? '')
    if (label && (label.includes(q) || q.includes(label))) return true
  }
  return false
}

/** `null` means "not searching" — the caller should show the active category. */
export function searchEmojiCatalogue(
  query: string,
  opts: { stickers?: boolean, labels?: EmojiSearchLabels } = {}
): EmojiSearchHits | null {
  const q = normalize(query)
  if (!q) return null

  const groupLabels: Record<string, string> = {}
  for (const [id, label] of Object.entries(opts.labels?.groups ?? {})) {
    groupLabels[id] = normalize(label)
  }

  const emojis = index
    .filter((row) => matchesRow(row, q, groupLabels))
    .map((row) => row.emoji)

  if (!opts.stickers) return { emojis, stickers: [] }

  const matched = new Set(emojis)
  const packLabels: Record<string, string> = {}
  for (const [id, label] of Object.entries(opts.labels?.packs ?? {})) {
    packLabels[id] = normalize(label)
  }

  const stickers: string[] = []
  for (const pack of STICKER_PACKS) {
    const packHit = pack.id.includes(q)
      || (packLabels[pack.id] ?? '').includes(q)
      || q.includes(pack.id)
    for (const sticker of pack.stickers) {
      if (sticker.includes(q) || q.includes(sticker) || packHit) {
        stickers.push(sticker)
        continue
      }
      for (const [emoji] of byEmoji) {
        if (sticker.includes(emoji) && matched.has(emoji)) {
          stickers.push(sticker)
          break
        }
      }
    }
  }

  return { emojis, stickers }
}

/** Test / debug: every catalogue glyph is in the index. */
export function indexedEmojis(): string[] {
  return index.map((row) => row.emoji)
}
