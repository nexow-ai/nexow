// Segments for the highlight layer drawn over a draft input (MentionHighlight):
// the draft split into plain runs and @mention / #hashtag runs, using the SAME
// tokenizer that renders the posted body (RichText), so what lights up while
// typing is exactly what will be linked once published.
//
// Invariant the overlay depends on: the segments concatenate back to the input,
// character for character — any drift would misplace every glyph after it.
// Links stay plain here (they are not what the user tags).

import { tokenizeSocialText } from '~/utils/community/textTokens'

export type HighlightKind = 'text' | 'mention' | 'hashtag'

export interface HighlightSegment {
  text: string
  kind: HighlightKind
}

export function highlightSegments(draft: string): HighlightSegment[] {
  const out: HighlightSegment[] = []
  if (!draft) return out
  for (const token of tokenizeSocialText(draft)) {
    const kind: HighlightKind = token.type === 'mention' || token.type === 'hashtag' ? token.type : 'text'
    const last = out[out.length - 1]
    if (kind === 'text' && last?.kind === 'text') last.text += token.text
    else out.push({ text: token.text, kind })
  }
  return out
}

/** True when the draft holds anything worth highlighting (skip the overlay otherwise). */
export function hasHighlight(segments: HighlightSegment[]): boolean {
  return segments.some((s) => s.kind !== 'text')
}
