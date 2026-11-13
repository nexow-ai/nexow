// The icon a widget's first build picks for itself, before anyone has drawn it.
//
// The naming call (titleContract) answers with a title AND an icon line — a symbol from the
// set the icon editors offer, on one of their colours. That is a CHOICE, not a picture: the
// Worker cannot draw it (no canvas, no emoji font), and the contract every reader relies on
// says `icon.url` is always present (~/widgets/widgetIcon, shared with the mobile app). So a
// choice made where nothing can draw it is parked on the head as `iconPending`, a separate
// field no existing reader looks at, and the next browser that opens the widget renders it,
// uploads it and files it as the real `icon`.
//
// Pure, so the server route, the server build path and node tests share it.

import { WIDGET_ICON_GLYPH_NAMES } from '~/widgets/pwa/glyphs'
import { WIDGET_ICON_BACKGROUNDS, type WidgetIconChoice } from '~/widgets/pwa/iconPalette'

export interface WidgetIconPending {
  kind: 'emoji' | 'glyph'
  emoji?: string
  glyph?: string
  /** `#RRGGBB`, one of the editor's colours. */
  background: string
  /** When it was chosen. */
  at: number
}

/** The colours the model may pick from: the editor's saturated ones (the last three are
 *  greys meant for a person choosing deliberately, not for a default). */
export const AUTO_ICON_BACKGROUNDS: readonly string[] = WIDGET_ICON_BACKGROUNDS.slice(0, 10)

/** One emoji, possibly with modifiers and joiners — never text that merely contains one. */
const SINGLE_EMOJI = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator})(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|‍|️)*$/u

function cleanBackground(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const hex = value.trim().toUpperCase()
  return AUTO_ICON_BACKGROUNDS.includes(hex) ? hex : null
}

/** A pending choice may also be a PERSON's (the icon editor where nothing can be uploaded,
 *  ~/composables/widgets/useWidgetAutoIcon), so it takes every colour the editor offers. */
function cleanPendingBackground(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const hex = value.trim().toUpperCase()
  return WIDGET_ICON_BACKGROUNDS.includes(hex) ? hex : null
}

function cleanEmoji(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const emoji = value.trim()
  return emoji && emoji.length <= 16 && SINGLE_EMOJI.test(emoji) ? emoji : null
}

function cleanGlyph(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const glyph = value.trim().toLowerCase()
  return WIDGET_ICON_GLYPH_NAMES.includes(glyph) ? glyph : null
}

/**
 * Parse the model's icon line: `icon: glyph trending-up #2563EB` or `icon: emoji 📈 #DB2777`.
 * Anything off-list — an unknown symbol, a colour the editors don't offer, text pretending to
 * be an emoji — is refused whole, and the caller falls back to the default choice.
 */
export function parseIconLine(line: string): Omit<WidgetIconPending, 'at'> | null {
  const match = /^\s*icon\s*[:=-]\s*(emoji|glyph)\s+(\S+)\s+(#[0-9a-f]{6})\s*$/iu.exec(line)
  if (!match) return null
  const background = cleanBackground(match[3])
  if (!background) return null
  if (match[1]!.toLowerCase() === 'emoji') {
    const emoji = cleanEmoji(match[2])
    return emoji ? { kind: 'emoji', emoji, background } : null
  }
  const glyph = cleanGlyph(match[2])
  return glyph ? { kind: 'glyph', glyph, background } : null
}

/** A pending choice read off a head (replicated data — checked like any other). */
export function parseIconPending(raw: unknown): WidgetIconPending | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const background = cleanPendingBackground(r.background)
  if (!background) return null
  const at = typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : 0
  if (r.kind === 'emoji') {
    const emoji = cleanEmoji(r.emoji)
    return emoji ? { kind: 'emoji', emoji, background, at } : null
  }
  if (r.kind === 'glyph') {
    const glyph = cleanGlyph(r.glyph)
    return glyph ? { kind: 'glyph', glyph, background, at } : null
  }
  return null
}

/** What the renderer draws for it. */
export function iconChoiceOf(pending: Omit<WidgetIconPending, 'at'>): WidgetIconChoice {
  return pending.kind === 'emoji'
    ? { kind: 'emoji', emoji: pending.emoji!, background: pending.background }
    : { kind: 'glyph', glyph: pending.glyph!, background: pending.background }
}

/** The instructions the naming model gets for the icon line — the lists it may pick from. */
export function iconInstructions(): string {
  return [
    'On a second line, pick an icon for it as `icon: glyph <name> <colour>` or',
    '`icon: emoji <one emoji> <colour>`.',
    `Glyph names: ${WIDGET_ICON_GLYPH_NAMES.join(', ')}.`,
    `Colours: ${AUTO_ICON_BACKGROUNDS.join(', ')}.`,
    'Prefer a glyph when one fits the subject; use an emoji for subjects no glyph names.'
  ].join(' ')
}
