// The auto-naming contract — shared between the server proxy
// (server/api/widgets/title.post.ts) and the client-side "private mode" path
// (composables/useAnthropicStream.ts), so both produce identical titles.
//
// DOM-free so it stays safe to import from the Nitro server route.

// Keep titles short by design: a few words, no surrounding quotes/punctuation.
export const TITLE_SYSTEM_PROMPT = [
  'You name dashboard widgets. Given a description of a widget, reply with a short,',
  'human-friendly title for it — a few words at most (ideally 2–4, never more than 5).',
  'Use Title Case. Do not add quotes, punctuation, a trailing period, or any',
  'explanation. Reply with the title only.'
].join(' ')

/** The fast/cheap model used for the trivial title task. */
export const TITLE_MODEL = 'claude-haiku-4-5-20251001'

/** Trim the model output down to a clean, short title. */
export function sanitizeTitle(raw: string): string {
  // Collapse to the first line, then strip wrapping quotes and trailing sentence
  // punctuation (in either order, e.g. `"Title."`).
  let title = (raw.trim().split('\n')[0] ?? '').trim()
  title = title.replace(/^["'`]+/, '').replace(/["'`.!?]+$/, '').trim()
  // Hard cap as a safety net against an over-long response.
  if (title.length > 48) title = title.slice(0, 48).trim()
  return title
}
