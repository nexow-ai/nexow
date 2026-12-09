// The auto-naming contract — shared between the server proxy
// (server/api/widgets/title.post.ts) and the client-side "private mode" path
// (composables/useAnthropicStream.ts), so both produce identical titles.
//
// DOM-free so it stays safe to import from the Nitro server route.

import { iconInstructions, parseIconLine, parseIconPending, type WidgetIconPending } from '~/widgets/iconChoice'

// Keep titles short by design: a few words, no surrounding quotes/punctuation.
// The last two sentences matter as much as the first: asked to name a widget it
// would decline to BUILD, a model answers with a refusal instead of a title, and
// that sentence used to land on the canvas as the widget's name.
export const TITLE_SYSTEM_PROMPT = [
  'You name dashboard widgets. Given a description of a widget, reply with a short,',
  'human-friendly title for it — a few words at most (ideally 2–4, never more than 5).',
  'Write it in the language of the description. In English use Title Case; in any other',
  'language capitalise it as that language does (Spanish: "Contador de clics", not',
  '"Contador De Clics"). Name the thing, never the request: no "make me", "hazme",',
  '"create" or the like. Do not add quotes, punctuation, a trailing period, or any',
  'explanation. Reply with the title only.',
  'You are labelling a card, not deciding whether it can be built: always answer with',
  'a title naming the subject, even when the description looks impossible, unclear or',
  'like something you would not build. Never reply with a refusal, apology or question.'
].join(' ')

/**
 * The same naming task with the widget's icon picked in the same breath (~/widgets/iconChoice):
 * line 1 is the title, exactly as TITLE_SYSTEM_PROMPT asks for it, line 2 the icon. One call,
 * one round trip, a dozen more output tokens — and every reader that only wants the title
 * still gets it from the first line.
 */
export const NAME_AND_ICON_SYSTEM_PROMPT = [
  TITLE_SYSTEM_PROMPT.replace('Reply with the title only.', 'Put the title alone on the first line.'),
  iconInstructions(),
  'Reply with exactly those two lines and nothing else.'
].join(' ')

/** Room for the title line plus the icon line. */
export const NAME_AND_ICON_MAX_TOKENS = 64

/**
 * Every naming call sends this. Claude Haiku 5.5 thinks by default (adaptive) when a
 * request leaves `thinking` out, and on a 32–64 token budget that thinking used every
 * token: the reply came back with no text, so each widget fell back to its prompt's own
 * words ("Hazme Un Contador De Clics"). Naming is a one-line job; the planner turns
 * thinking off on the same model for the same reason (turnPlanner.ts).
 */
export const TITLE_REQUEST_OPTIONS = { thinking: { type: 'disabled' } } as const

/** The fast/cheap model used for the trivial title task. */
export const TITLE_MODEL = 'anthropic/claude-haiku-5.5'

/** Longest title we keep; anything longer is truncated to this. */
const MAX_TITLE_LENGTH = 48

/** Past this, the reply is prose (a refusal or an explanation), not a title. */
const MAX_TITLE_WORDS = 8

/**
 * First words that only ever open a refusal, an apology or a conversational
 * lead-in. Matched on the whole first word, so "Surety Bonds" survives while
 * "Sure, here's a title" does not. Deliberately short: words that also start
 * real widget names here ("Note Taking Panel", "CAN Bus Monitor") are left out
 * and handled by the anchored phrases below instead.
 */
const NON_TITLE_OPENERS = new Set([
  'i', 'im', 'sorry', 'apologies', 'unfortunately', 'sure', 'certainly',
  'okay', 'ok', 'please', 'untitled', 'none', 'null', 'na'
])

/** Phrases that mean the reply talks ABOUT the widget instead of naming it. */
const NON_TITLE_PHRASES = [
  /\b(?:cannot|can ?not|can'?t|won'?t|will not|couldn'?t|wouldn'?t|shouldn'?t|don'?t|do not|doesn'?t)\b/i,
  /\b(?:un)?able to\b/i,
  /\bas an ai\b/i,
  /\blanguage model\b/i,
  /\b(?:this|the|your|a|an) widget\b/i,
  /\bi (?:am|can|will|would|do|need|cannot)\b/i,
  /\bsorry\b|\bapolog/i,
  // Anchored: only a refusal when it OPENS the reply, so "Here Maps Traffic" and
  // "Note Taking Panel" stay valid names.
  /^here(?:'s| is| are)\b/i,
  /^(?:can|could|would|should|will|shall) (?:you|i|we|they)\b/i,
  /^(?:we|you) (?:can|could|need|should|will|must|may)\b/i,
  /^note\s*:/i
]

/** Strip the label a model sometimes prepends, plus wrapping quotes/markdown. */
function cleanTitleLine(raw: string): string {
  let title = (raw.trim().split('\n')[0] ?? '').trim()
  // "Title: BTC Chart" is a formatting slip, not a bad title — drop the label.
  title = title.replace(/^(?:title|name)\s*[:\-–]\s*/i, '')
  // Strip wrapping quotes/markdown and trailing sentence punctuation, in either
  // order (e.g. `"Title."`).
  title = title.replace(/^["'`*]+/, '').replace(/["'`*.!?,;:]+$/, '').trim()
  return title
}

/**
 * Is this something we'd be happy to show as a widget's name? Rejects refusals,
 * explanations, prose, and our own "Widget N" placeholder — everything that made
 * a box read like an error message instead of a label.
 */
export function isUsableTitle(title: string): boolean {
  const t = title.trim()
  if (t.length < 2) return false
  if (!/\p{L}/u.test(t)) return false // digits or punctuation only
  if (/^widget\s*\d*$/i.test(t)) return false // our own placeholder
  const words = t.split(/\s+/)
  if (words.length > MAX_TITLE_WORDS) return false
  const opener = fold(words[0] ?? '')
  if (NON_TITLE_OPENERS.has(opener)) return false
  return !NON_TITLE_PHRASES.some((re) => re.test(t))
}

/**
 * Trim the model output down to a clean, short title. Returns '' when the reply
 * isn't a title at all, which every caller already reads as "keep the name you
 * have" — so a refusal can no longer be adopted as one.
 */
export function sanitizeTitle(raw: string): string {
  const title = cleanTitleLine(raw)
  // Validate BEFORE truncating: `max_tokens` cuts a refusal off mid-sentence, and
  // slicing it to 48 chars first would disguise it as a plausible short title.
  if (!isUsableTitle(title)) return ''
  return title.length > MAX_TITLE_LENGTH ? title.slice(0, MAX_TITLE_LENGTH).trim() : title
}

/**
 * Words that only ever open a request ("create a…", "montre-moi un…") and say
 * nothing about the subject, so a prompt-derived title skips them. Covers the
 * languages users actually prompt in here (en/fr/es).
 */
const PROMPT_LEAD_INS = new Set([
  // English
  'a', 'an', 'the', 'me', 'my', 'our', 'please', 'i', 'we', 'want', 'need',
  'would', 'like', 'can', 'could', 'you', 'add', 'create', 'make', 'build',
  'generate', 'design', 'show', 'display', 'draw', 'plot', 'render', 'give',
  'get', 'new', 'widget', 'that', 'which', 'with', 'of', 'to', 'for', 'some',
  // French
  'un', 'une', 'le', 'la', 'les', 'des', 'du', 'de', 'mon', 'ma', 'mes', 'je',
  'veux', 'voudrais', 'peux', 'tu', 'svp', 'stp', 'cree', 'creer', 'fais',
  'faire', 'ajoute', 'ajouter', 'genere', 'generer', 'montre', 'montrer',
  'affiche', 'afficher', 'donne', 'donner', 'nouveau', 'nouvelle', 'qui',
  'avec', 'pour', 'moi',
  // Spanish — the verb often carries its pronoun ("hazme", "créame", "muéstrame")
  'el', 'los', 'las', 'crea', 'crear', 'haz', 'hacer', 'muestra', 'mostrar',
  'dame', 'quiero', 'nuevo', 'nueva', 'que', 'con', 'para', 'hazme', 'hazmelo',
  'hacerme', 'creame', 'crearme', 'muestrame', 'mostrarme', 'ponme', 'pon',
  'genera', 'generame', 'disena', 'disename', 'construye', 'construyeme',
  'programame', 'anade', 'agrega', 'necesito', 'quisiera',
  'puedes', 'podrias', 'por', 'favor', 'porfa', 'mi', 'mis', 'unos', 'unas'
])

/** Lowercase and strip accents/punctuation so "Crée," matches its entry. */
function fold(word: string): string {
  return word
    .normalize('NFD')
    .replace(/\p{M}/gu, '') // combining accents, split off by NFD
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
}

/** Joining words a title keeps lower-case after its first word (en/fr/es). */
const TITLE_JOINERS = new Set([
  'a', 'an', 'and', 'of', 'the', 'to', 'for', 'in', 'on', 'or', 'with', 'vs',
  'de', 'del', 'la', 'el', 'los', 'las', 'y', 'e', 'o', 'u', 'en', 'con', 'para', 'por', 'al',
  'du', 'des', 'le', 'les', 'et', 'pour', 'avec', 'au', 'aux', 'sur'
])

/** Title Case one word, leaving short all-caps tokens (BTC, ETH, P&L) alone. */
function titleCaseWord(word: string): string {
  if (word.length <= 4 && word === word.toLocaleUpperCase() && /\p{L}/u.test(word)) return word
  const lower = word.toLocaleLowerCase()
  return lower.charAt(0).toLocaleUpperCase() + lower.slice(1)
}

/**
 * A title built from the user's own words. Used when the model's answer is
 * unusable or the call never happened at all (offline, no key, no credits), so a
 * widget is never left as "Widget 3" just because naming failed. Costs nothing
 * and is always about the subject the user asked for.
 */
export function titleFromPrompt(prompt: string): string {
  const firstLine = prompt.trim().split(/\r?\n/)[0] ?? ''
  const sentence = (firstLine.split(/[.;!?]/)[0] ?? '').trim() || firstLine.trim()
  // "Hazme un contador de clics: un botón grande…" — before a colon is the subject, after
  // it the details. Only when the part before names two words or more, so
  // "BTC: price chart" still reads the whole line.
  const head = sentence.includes(':') ? titleFromSentence(sentence.split(':')[0] ?? '') : ''
  return head.split(' ').length >= 2 ? head : titleFromSentence(sentence)
}

function titleFromSentence(sentence: string): string {
  const words = sentence.replace(/[`"'*_#[\]{}()<>]/g, ' ').split(/\s+/).filter(Boolean)

  let start = 0
  while (start < words.length && PROMPT_LEAD_INS.has(fold(words[start] ?? ''))) start++

  const kept: string[] = []
  for (const word of words.slice(start)) {
    // Keep %, &, / and +- inside a token (P&L, 24h, EUR/USD); drop the rest.
    const clean = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}%&/+-]+$/gu, '')
    if (!clean) continue
    // Small joining words stay lower-case inside a title, in any of these languages:
    // "Contador de Clics", "Price of Gold" — never "Contador De Clics".
    kept.push(kept.length > 0 && TITLE_JOINERS.has(fold(clean)) ? clean.toLocaleLowerCase() : titleCaseWord(clean))
    if (kept.length === 5) break
  }

  const title = kept.join(' ')
  if (!title) return ''
  const capped = title.length > MAX_TITLE_LENGTH ? title.slice(0, MAX_TITLE_LENGTH).trim() : title
  // The prompt itself can be prose we'd reject as a name ("should this widget…").
  return isUsableTitle(capped) ? capped : ''
}

/**
 * The title a widget should actually take: what the model produced when it named
 * the thing, the user's own words when it didn't. '' only when neither yields
 * anything usable, and then the numbered placeholder stands.
 */
export function resolveWidgetTitle(raw: string, prompt: string): string {
  return sanitizeTitle(raw) || titleFromPrompt(prompt)
}

/**
 * Split a name-and-icon reply: the title (resolved exactly as resolveWidgetTitle does, so a
 * refusal still never becomes a name) and the icon choice, or null when the icon line is
 * missing or names something the editors don't offer.
 */
export function parseNameAndIcon(
  raw: string,
  prompt: string
): { title: string; icon: Omit<WidgetIconPending, 'at'> | null } {
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const iconLine = lines.find((line) => /^icon\s*[:=-]/i.test(line))
  const titleLine = lines.find((line) => line !== iconLine) ?? ''
  return {
    title: resolveWidgetTitle(titleLine, prompt),
    icon: iconLine ? parseIconLine(iconLine) : null
  }
}

/** Same split for the server-side namer, which must not fall back to the prompt's words. */
export function parseNameAndIconStrict(raw: string): { title: string; icon: Omit<WidgetIconPending, 'at'> | null } {
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const iconLine = lines.find((line) => /^icon\s*[:=-]/i.test(line))
  const titleLine = lines.find((line) => line !== iconLine) ?? ''
  return { title: sanitizeTitle(titleLine), icon: iconLine ? parseIconLine(iconLine) : null }
}

/** An icon choice that arrived as JSON (the title route's `icon`), or null. */
export function parseIconFromReply(raw: unknown): Omit<WidgetIconPending, 'at'> | null {
  const parsed = parseIconPending(raw && typeof raw === 'object' ? { ...(raw as object), at: 0 } : raw)
  if (!parsed) return null
  const { at: _at, ...choice } = parsed
  return choice
}
