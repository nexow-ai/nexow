import { COUNTRIES, countryFlagEmoji } from '~/utils/profile/country'

// Emoji + sticker catalogue for the DM chat (Account → Messages).
//
// Stickers ride the plain-text `body` column: a sticker IS its emoji art, sent
// as an ordinary message. `jumboBody` recognises an emoji-only message coming
// back out so the thread can drop the bubble chrome and paint it large — the
// same trick the big chat apps use, with no schema change, no upload path, and
// a preview that still reads correctly in the inbox list.

export interface EmojiGroup {
  /** i18n leaf under account.messages.emoji.groups */
  id: string
  icon: string
  emojis: string[]
}

export interface StickerPack {
  /** i18n leaf under account.messages.emoji.packs */
  id: string
  stickers: string[]
}

/** The hover quick-bar over a bubble; the picker covers everything else. */
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '🔥', '🎉', '😮', '😢', '🙏'] as const

export const EMOJI_GROUPS: EmojiGroup[] = [
  {
    id: 'smileys',
    icon: 'i-lucide-smile',
    emojis: [
      '😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '🙃', '😉', '😊', '😇', '🥰', '😍', '🤩',
      '😘', '😗', '😚', '😙', '🥲', '😋', '😛', '😜', '🤪', '😝', '🤗', '🤭', '🤫', '🤔', '🤐', '🤨',
      '😐', '😑', '😶', '😏', '😒', '🙄', '😬', '😌', '😔', '😪', '🤤', '😴', '😷', '🤒', '🤕', '🤢',
      '🤮', '🥵', '🥶', '😵', '🤯', '🤠', '🥳', '🥸', '😎', '🤓', '🧐', '😕', '😟', '🙁', '😮', '😯',
      '😲', '😳', '🥺', '😦', '😨', '😰', '😥', '😢', '😭', '😱', '😖', '😣', '😞', '😓', '😩', '😫',
      '🥱', '😤', '😡', '😠', '🤬', '😈', '👿', '💀', '☠️', '👻', '👽', '🤖', '🎃', '😺', '😹', '😻',
      '😼', '😽', '🙀', '😿', '😾'
    ]
  },
  {
    id: 'gestures',
    icon: 'i-lucide-hand',
    emojis: [
      '👋', '🤚', '🖐️', '✋', '🖖', '👌', '🤌', '🤏', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆',
      '👇', '☝️', '👍', '👎', '✊', '👊', '🤛', '🤜', '👏', '🙌', '👐', '🤲', '🤝', '🙏', '✍️', '💅',
      '🤳', '💪', '🦾', '🦿', '🦵', '🦶', '👣', '👂', '🦻', '👃', '🧠', '🫀', '🫁', '🦷', '🦴', '👀',
      '👁️', '👅', '👄', '💋', '🩸', '🫡', '🫶', '🫰', '🫵', '🧑', '👶', '🧓', '💃', '🕺', '🧘', '🤷',
      '🤦', '🙋', '🙆', '🙅', '💁', '🙎', '🙍', '🧑‍💻', '🕵️', '💂', '🥷', '🧙', '🧚', '🦸', '🦹', '👮'
    ]
  },
  {
    id: 'hearts',
    icon: 'i-lucide-heart',
    emojis: [
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕', '💞', '💓', '💗', '💖',
      '💘', '💝', '💟', '♥️', '💌', '💐', '🌹', '🌺', '🌸', '🌼', '🌻', '🌷', '🥀', '✨', '💫', '⭐',
      '🌟', '🎇', '🎆', '💥', '🔥', '💦', '💨', '🫂', '💑', '💏', '👩‍❤️‍👨', '👩‍❤️‍👩', '👨‍❤️‍👨'
    ]
  },
  {
    id: 'animals',
    icon: 'i-lucide-paw-print',
    emojis: [
      '🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼', '🐨', '🐯', '🦁', '🐮', '🐷', '🐸', '🐵', '🙈',
      '🙉', '🙊', '🐒', '🐔', '🐧', '🐦', '🐤', '🦆', '🦅', '🦉', '🦇', '🐺', '🐗', '🐴', '🦄', '🐝',
      '🐛', '🦋', '🐌', '🐞', '🐜', '🕷️', '🦂', '🐢', '🐍', '🦎', '🐙', '🦑', '🦐', '🦞', '🦀', '🐡',
      '🐠', '🐟', '🐬', '🐳', '🐋', '🦈', '🐊', '🐅', '🐆', '🦓', '🦍', '🐘', '🦛', '🦏', '🐪', '🦒',
      '🦘', '🐄', '🐎', '🐖', '🐑', '🦙', '🐐', '🦌', '🐕', '🐈', '🦃', '🦚', '🦜', '🦢', '🕊️', '🐇',
      '🦝', '🦦', '🦥', '🐿️', '🦔', '🌵', '🌲', '🌳', '🌴', '🍀', '🍁', '🍂', '🌊', '🌍', '🌙', '☀️'
    ]
  },
  {
    id: 'food',
    icon: 'i-lucide-utensils',
    emojis: [
      '🍏', '🍎', '🍐', '🍊', '🍋', '🍌', '🍉', '🍇', '🍓', '🫐', '🍒', '🍑', '🥭', '🍍', '🥥', '🥝',
      '🍅', '🍆', '🥑', '🥦', '🥬', '🥒', '🌶️', '🌽', '🥕', '🧄', '🧅', '🥔', '🥐', '🥖', '🥨', '🧀',
      '🥚', '🍳', '🥞', '🧇', '🥓', '🥩', '🍗', '🍖', '🌭', '🍔', '🍟', '🍕', '🥪', '🌮', '🌯', '🥗',
      '🥘', '🍝', '🍜', '🍲', '🍛', '🍣', '🍱', '🥟', '🍤', '🍙', '🍚', '🍥', '🍢', '🍡', '🍧', '🍨',
      '🍦', '🥧', '🧁', '🍰', '🎂', '🍮', '🍭', '🍬', '🍫', '🍿', '🍩', '🍪', '☕', '🍵', '🧃', '🥤',
      '🍺', '🍻', '🥂', '🍷', '🥃', '🍸', '🍹', '🧉', '🍾', '🧊', '🧂', '🥡'
    ]
  },
  {
    id: 'activity',
    icon: 'i-lucide-dumbbell',
    emojis: [
      '⚽', '🏀', '🏈', '⚾', '🥎', '🎾', '🏐', '🏉', '🥏', '🎱', '🪀', '🏓', '🏸', '🏒', '🏑', '🥍',
      '🏏', '🥅', '⛳', '🪁', '🏹', '🎣', '🤿', '🥊', '🥋', '🎽', '🛹', '🛼', '🛷', '⛸️', '🥌', '🎿',
      '⛷️', '🏂', '🏋️', '🤼', '🤸', '⛹️', '🤺', '🤾', '🏌️', '🏇', '🧘', '🏄', '🏊', '🚴', '🚵', '🎯',
      '🎮', '🕹️', '🎲', '♟️', '🧩', '🎰', '🎳', '🏆', '🥇', '🥈', '🥉', '🏅', '🎖️', '🎫', '🎪', '🎭',
      '🎨', '🎬', '🎤', '🎧', '🎼', '🎹', '🥁', '🎷', '🎺', '🎸', '🪕', '🎻', '🎵', '🎶'
    ]
  },
  {
    id: 'travel',
    icon: 'i-lucide-plane',
    emojis: [
      '🚗', '🚕', '🚙', '🚌', '🏎️', '🚓', '🚑', '🚒', '🚐', '🚚', '🚛', '🚜', '🛴', '🚲', '🛵', '🏍️',
      '🚨', '🚔', '🚂', '🚆', '🚇', '🚊', '🚉', '🚄', '🚅', '✈️', '🛫', '🛬', '💺', '🛰️', '🚀', '🛸',
      '🚁', '⛵', '🚤', '🛳️', '⛴️', '🚢', '⚓', '⛽', '🚧', '🚦', '🗺️', '🗿', '🗽', '🗼', '🏰', '🏯',
      '🏟️', '🎡', '🎢', '🎠', '⛲', '🏖️', '🏝️', '🏜️', '🌋', '⛰️', '🏔️', '🗻', '🏕️', '⛺', '🏠', '🏡',
      '🏘️', '🏗️', '🏭', '🏢', '🏬', '🏥', '🏦', '🏨', '🏪', '🏫', '⛪', '🕌', '🛕', '⛩️', '🌁', '🌃',
      '🏙️', '🌄', '🌅', '🌆', '🌇', '🌉'
    ]
  },
  {
    id: 'objects',
    icon: 'i-lucide-lightbulb',
    emojis: [
      '⌚', '📱', '💻', '⌨️', '🖥️', '🖨️', '🖱️', '💾', '💿', '📷', '📸', '📹', '🎥', '📞', '☎️', '📟',
      '📠', '📺', '📻', '🎙️', '🧭', '⏱️', '⏰', '⌛', '⏳', '📡', '🔋', '🔌', '💡', '🔦', '🕯️', '🧯',
      '🛢️', '🧰', '🪛', '🔧', '🔨', '⚒️', '🛠️', '⛏️', '🔩', '⚙️', '🧱', '⛓️', '🧲', '💣', '🧨', '🔪',
      '🛡️', '🔮', '📿', '🧿', '⚗️', '🔭', '🔬', '🩹', '🩺', '💊', '💉', '🧬', '🦠', '🧪', '🌡️', '🧹',
      '🧺', '🧼', '🪣', '🛎️', '🔑', '🗝️', '🚪', '🪑', '🛋️', '🛏️', '🧸', '🖼️', '🛍️', '🛒', '🎁', '🎈',
      '🎀', '🎊', '🎉', '🏮', '🧧', '✉️', '📩', '📧', '📥', '📤', '📦', '🏷️', '📮', '📜', '📄', '📑',
      '🧾', '🗒️', '🗓️', '📆', '🗑️', '🗃️', '🗄️', '📋', '📁', '📂', '🗞️', '📰', '📓', '📔', '📕', '📗',
      '📘', '📙', '📚', '📖', '🔖', '🔗', '📎', '📐', '📏', '🧮', '📌', '📍', '✂️', '🖊️', '✒️', '🖌️',
      '🖍️', '📝', '✏️', '🔍', '🔎', '🔐', '🔒', '🔓'
    ]
  },
  {
    id: 'markets',
    icon: 'i-lucide-trending-up',
    emojis: [
      '📈', '📉', '📊', '💹', '💱', '💲', '💵', '💴', '💶', '💷', '💰', '💸', '🪙', '💳', '🏦', '🧾',
      '🧮', '🤑', '🐂', '🐻', '🚀', '🌕', '💎', '🙌', '🔔', '⏰', '📌', '🎯', '🏁', '⚖️', '🛡️', '🔒',
      '🔓', '⚡', '🧠', '🤖', '⛏️', '🔥', '❄️', '🥶', '🥵', '😱', '🤝', '🕯️', '📅', '🔮', '🧊', '⏳'
    ]
  },
  {
    id: 'symbols',
    icon: 'i-lucide-hash',
    emojis: [
      '✅', '❌', '❎', '✔️', '☑️', '❓', '❔', '❕', '❗', '‼️', '⁉️', '💯', '🔥', '⚡', '💥', '💫',
      '💦', '💨', '⚠️', '🚫', '⛔', '📵', '🔞', '☢️', '☣️', '♻️', '✳️', '❇️', '✴️', '🆕', '🆒', '🆗',
      '🆙', '🆓', '🔝', '🔜', '🔙', '🔛', '🔚', '🔄', '🔃', '🔀', '🔁', '🔂', '▶️', '⏸️', '⏹️', '⏺️',
      '⏭️', '⏮️', '⏩', '⏪', '🔼', '🔽', '➕', '➖', '➗', '✖️', '♾️', '™️', '©️', '®️', '〰️', '➰',
      '➿', '🔠', '🔡', '🔢', '🔣', '🔤', '🆘', '🆔', '⚛️', '☯️', '🛐', '⛎', '♈', '♉', '♊', '♋',
      '♌', '♍', '♎', '♏', '♐', '♑', '♒', '♓'
    ]
  },
  {
    id: 'flags',
    icon: 'i-lucide-flag',
    emojis: COUNTRIES.map(([code]) => countryFlagEmoji(code))
  }
]

/** Sticker "art": short emoji combos that read as one gesture when blown up.
 *  Keep every entry at or under JUMBO_MAX_GRAPHEMES so it lands jumbo. */
export const STICKER_PACKS: StickerPack[] = [
  {
    id: 'reactions',
    stickers: [
      '😂💀', '🤯🔥', '😭💔', '🥳🎉', '👀☕', '🙃💅', '😴💤', '🫡🎖️',
      '🤝✨', '👏👏👏', '🚨🚨🚨', '🤔💭', '😅🙏', '💯💯', '🐐🏆', '🙈🙉🙊'
    ]
  },
  {
    id: 'markets',
    stickers: [
      '🚀🌕', '📈💚', '📉🩸', '🐂🔥', '🐻❄️', '💎🙌', '🤑💸', '🧠📊',
      '⏰🔔', '🎯💰', '🪙⚡', '😱📉', '🤖📈', '🕯️👀', '⚖️🧾', '🏦🔒'
    ]
  },
  {
    id: 'vibes',
    stickers: [
      '☕🌅', '🌙😴', '🎧🎶', '🍕🎮', '🌴😎', '🔥💪', '🧘✨', '🍻🥳',
      '🌧️☔', '❄️⛄', '🌈🦄', '📚🧠', '🛠️💻', '🎬🍿', '🐶🦴', '🌻🌞'
    ]
  },
  {
    id: 'love',
    stickers: [
      '🥰💖', '😘💋', '🤗💞', '🫶✨', '💐🌹', '🐶❤️', '👀💘', '🥺🙏',
      '💌💕', '🫂❤️', '😍🔥', '💍✨'
    ]
  }
]

/** Longest emoji-only message still rendered as sticker art. */
export const JUMBO_MAX_GRAPHEMES = 6

// Everything an emoji-only body may legally contain: pictographs, flag halves,
// skin-tone modifiers, ZWJ / variation-selector / keycap glue, and whitespace.
const EMOJI_ONLY_RE = /^[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200D\uFE0F\u20E3\s]+$/u
// …and at least one real glyph, so "42" or a lone variation selector never qualifies.
const HAS_EMOJI_RE = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u

type SegmenterCtor = new (
  locales?: string,
  options?: { granularity: 'grapheme' }
) => { segment: (input: string) => Iterable<{ segment: string }> }

/** User-perceived character count — ZWJ families and skin tones count as one. */
export function graphemeCount(text: string): number {
  const ctor = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter
  if (ctor) return [...new ctor(undefined, { granularity: 'grapheme' }).segment(text)].length
  // No Intl.Segmenter: drop the glue so a ZWJ sequence at least undercounts less.
  return [...text.replace(/[\u200D\uFE0F\u{1F3FB}-\u{1F3FF}]/gu, '')].length
}

/** The message body when it is short emoji art worth painting large, else null. */
export function jumboBody(body: string): string | null {
  const text = body.trim()
  if (!text || text.length > 64) return null
  if (!HAS_EMOJI_RE.test(text) || !EMOJI_ONLY_RE.test(text)) return null
  return graphemeCount(text) <= JUMBO_MAX_GRAPHEMES ? text : null
}
