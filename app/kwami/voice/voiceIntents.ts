// Kwami's local fast path — pure.
//
// A handful of spoken commands are so plain that a model round (~2–3 s) only adds
// latency: "stop", "next screen", "open settings", "dark mode". This module
// recognises THOSE and nothing else, so the device can act on them at once; every
// other utterance returns null and goes to the Copilot as a normal turn.
//
// Conservative by construction: a pattern must match the WHOLE utterance (after a
// little normalisation), never a prefix. "open settings and change the theme" is not
// "open settings" with noise — it is a request the Copilot should read. When in
// doubt the answer is null; a missed fast path costs a second, a wrong one does
// something the user did not ask for.
//
// Screen and workspace names come back as the spoken text (lowercased, accents
// kept): resolving "second", "2", "forex" or "fórex" against the real layout is the
// caller's job (see app/copilot/appActions.ts), and a name that does not resolve
// uniquely should fall through to the Copilot rather than guess.

export type VoiceSurface =
  | 'copilot'
  | 'kwami'
  | 'account'
  | 'community'
  | 'marketplace'
  | 'library'
  | 'connectors'
  | 'settings'
  | 'notifications'
  | 'messages'

export type VoiceIntent =
  | { kind: 'stop' }
  | { kind: 'mute' }
  | { kind: 'unmute' }
  | { kind: 'goodbye' }
  | { kind: 'screen', ref: 'next' | 'previous' | string }
  | { kind: 'workspace', ref: string }
  | { kind: 'open', surface: VoiceSurface }
  | { kind: 'close', surface: VoiceSurface | 'all' }
  | { kind: 'undo' }
  | { kind: 'mode', mode: 'dark' | 'light' }
  | { kind: 'tidy' }
  | { kind: 'zoom', to: 'in' | 'out' | 'fit' }

// ───────────────────────────── normalisation ─────────────────────────────

/** One utterance in two aligned forms: `display` (lowercased, punctuation gone,
 *  accents kept) and `key` (the same with accents stripped). Both have the same
 *  length, so an offset found by matching `key` slices the spoken text out of
 *  `display`. */
interface Utterance {
  display: string
  key: string
}

/** Strip a single UTF-16 unit's diacritics without changing the string's length. */
function stripUnit(ch: string): string {
  const code = ch.charCodeAt(0)
  // Surrogate halves (astral letters) pass through untouched — they have no
  // precomposed accent to drop, and splitting them would break the alignment.
  if (code >= 0xd800 && code <= 0xdfff) return ch
  const base = ch.normalize('NFD').replace(/\p{M}/gu, '')
  return base.length === 1 ? base : ch
}

/** Lowercase, drop apostrophes ("that's" → "thats"), turn every other non-letter,
 *  non-digit into a space, collapse spaces. Shared by the confirm matcher. */
export function normaliseUtterance(text: string): { display: string, key: string } {
  const display = text
    .normalize('NFC')
    .toLowerCase()
    .replace(/['’`´]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const key = display.split('').map(stripUnit).join('')
  return { display, key }
}

/** Cut `n` leading and `m` trailing characters from both forms. */
function cut(u: Utterance, start: number, end: number): Utterance {
  return { display: u.display.slice(start, end).trim(), key: u.key.slice(start, end).trim() }
}

/** Openers people put before a command: wake words, politeness, "can you". Removed
 *  repeatedly ("hey nexow, please, open settings"). */
const LEADING_FILLER = /^(?:nexow|nexo|kwami|hey|hi|hello|oye|hola|ok|okay|okey|please|por favor|can you|could you|would you|will you|puedes|podrias|quiero que|me puedes)\s+/

/** Closers: politeness and "now". The name at the END is handled separately because
 *  "open nexow" names a surface. */
const TRAILING_FILLER = /\s+(?:please|por favor|thanks|thank you|gracias|now|ahora|ya)$/

function stripLeading(u: Utterance): Utterance {
  let cur = u
  for (;;) {
    // The trailing space lets a lone filler ("ok", "nexow") strip to nothing.
    const lead = LEADING_FILLER.exec(`${cur.key} `)
    if (!lead) return cur
    cur = cut(cur, Math.min(lead[0].length, cur.key.length), cur.key.length)
    if (!cur.key) return cur
  }
}

function stripTrailing(u: Utterance): Utterance {
  let cur = u
  for (;;) {
    const trail = TRAILING_FILLER.exec(cur.key)
    if (!trail) return cur
    cur = cut(cur, 0, cur.key.length - trail[0].length)
  }
}

/**
 * The forms an utterance is tried in, most literal first:
 *   1. openers removed ("see ya" must keep its "ya");
 *   2. closers removed too ("stop now" → "stop");
 *   3. a closing name vocative removed ("bye nexow" → "bye") — tried last because
 *      "open nexow" names the Nexow tab.
 */
function candidates(text: string): Utterance[] {
  const lead = stripLeading(normaliseUtterance(text))
  if (!lead.key) return []
  const out: Utterance[] = [lead]
  const both = stripTrailing(lead)
  if (both.key && both.key !== lead.key) out.push(both)
  const name = /\s+(?:nexow|nexo|kwami)$/.exec(both.key)
  if (name) {
    const vocative = stripTrailing(stripLeading(cut(both, 0, both.key.length - name[0].length)))
    if (vocative.key) out.push(vocative)
  }
  return out
}

// ───────────────────────────── surfaces ──────────────────────────────────

/** Spoken names → surface, matched on the accent-free key. Longest first so the
 *  alternation never stops at a shorter prefix. */
const SURFACE_WORDS: Record<string, VoiceSurface> = {
  // English
  'settings': 'settings',
  'preferences': 'settings',
  'marketplace': 'marketplace',
  'market place': 'marketplace',
  'market': 'marketplace',
  'store': 'marketplace',
  'shop': 'marketplace',
  'notifications': 'notifications',
  'notification': 'notifications',
  'messages': 'messages',
  'message': 'messages',
  'direct messages': 'messages',
  'dms': 'messages',
  'chats': 'messages',
  'connections': 'connectors',
  'connection': 'connectors',
  'connectors': 'connectors',
  'integrations': 'connectors',
  'widget library': 'library',
  'widgets library': 'library',
  'library': 'library',
  'widgets': 'library',
  'account': 'account',
  'profile': 'account',
  'community': 'community',
  'community feed': 'community',
  'copilot': 'copilot',
  'co pilot': 'copilot',
  'nexow': 'kwami',
  'nexo': 'kwami',
  'kwami': 'kwami',
  // Spanish (accent-free keys)
  'ajustes': 'settings',
  'configuracion': 'settings',
  'preferencias': 'settings',
  'mercado': 'marketplace',
  'tienda': 'marketplace',
  'notificaciones': 'notifications',
  'avisos': 'notifications',
  'mensajes': 'messages',
  'conexiones': 'connectors',
  'conectores': 'connectors',
  'biblioteca': 'library',
  'libreria': 'library',
  'biblioteca de widgets': 'library',
  'cuenta': 'account',
  'perfil': 'account',
  'comunidad': 'community',
  'copiloto': 'copilot'
}

const SURFACE_ALT = Object.keys(SURFACE_WORDS)
  .sort((a, b) => b.length - a.length)
  .join('|')

// ───────────────────────────── patterns ──────────────────────────────────

type Build = (groups: Record<string, string>, u: Utterance, m: RegExpExecArray) => VoiceIntent | null

interface Pattern {
  re: RegExp
  build: Build
}

/** Words that mean "this is a sentence, not a name": a captured screen/workspace
 *  name containing one is a compound request and falls through to the Copilot. */
const COMPOUND = new Set(['and', 'then', 'also', 'with', 'plus', 'but', 'y', 'e', 'luego', 'despues', 'tambien', 'con', 'pero'])

const NEXT_WORDS = new Set(['next', 'siguiente', 'proxima'])
const PREVIOUS_WORDS = new Set(['previous', 'prior', 'anterior'])

/** The spoken name a pattern captured, sliced from the accented display form.
 *  The pattern puts everything before the name in `pre`. */
function capturedRef(u: Utterance, m: RegExpExecArray): string | null {
  const pre = m.groups?.pre ?? ''
  const refKey = m.groups?.ref ?? ''
  if (!refKey) return null
  const start = pre.length
  let ref = u.display.slice(start, start + refKey.length).trim()
  let key = refKey.trim()
  // "screen number 2", "pantalla número 2" — the number is the name.
  const numbered = /^(?:number|numero|num|no) (.+)$/.exec(key)
  if (numbered) {
    const drop = key.length - numbered[1]!.length
    key = key.slice(drop)
    ref = ref.slice(drop)
  }
  const words = key.split(' ').filter(Boolean)
  if (!words.length || words.length > 4) return null
  if (words.some((w) => COMPOUND.has(w))) return null
  if (words.length === 1 && NEXT_WORDS.has(words[0]!)) return 'next'
  if (words.length === 1 && PREVIOUS_WORDS.has(words[0]!)) return 'previous'
  return ref
}

function screenRef(_g: Record<string, string>, u: Utterance, m: RegExpExecArray): VoiceIntent | null {
  const ref = capturedRef(u, m)
  return ref ? { kind: 'screen', ref } : null
}

function workspaceRef(_g: Record<string, string>, u: Utterance, m: RegExpExecArray): VoiceIntent | null {
  const ref = capturedRef(u, m)
  if (!ref || ref === 'next' || ref === 'previous') return null
  return { kind: 'workspace', ref }
}

function openSurface(g: Record<string, string>): VoiceIntent | null {
  const surface = SURFACE_WORDS[g.s ?? '']
  return surface ? { kind: 'open', surface } : null
}

function closeSurface(g: Record<string, string>): VoiceIntent | null {
  const surface = SURFACE_WORDS[g.s ?? '']
  return surface ? { kind: 'close', surface } : null
}

const fixed = (intent: VoiceIntent): Build => () => intent

// English ----------------------------------------------------------------

const EN_GO = '(?:go to|go|switch to|switch|move to|jump to|take me to|change to|show me|show|open|bring up|pull up)'
const EN_OPEN = '(?:open up|open|show me|show|go to|take me to|bring up|pull up|display|launch|view|check)'
const EN_CLOSE = '(?:close|hide|dismiss|shut|exit)'
const EN_TAIL = '(?: (?:panel|tab|page|window|popup))?'

const EN: Pattern[] = [
  { re: /^(?:stop|stop it|stop talking|stop speaking|be quiet|quiet|silence|shh+|shush|hush|enough|thats enough|shut up)$/, build: fixed({ kind: 'stop' }) },
  { re: /^(?:mute|mute (?:the |my )?(?:mic|microphone)|turn off (?:the |my )?(?:mic|microphone))$/, build: fixed({ kind: 'mute' }) },
  { re: /^(?:unmute|unmute (?:the |my )?(?:mic|microphone)|turn on (?:the |my )?(?:mic|microphone))$/, build: fixed({ kind: 'unmute' }) },
  { re: /^(?:good ?bye|bye|bye bye|see you|see you later|see ya|hang up|end (?:the )?(?:call|conversation|session))$/, build: fixed({ kind: 'goodbye' }) },
  { re: /^(?:undo|undo (?:that|it|this)|undo (?:the )?last (?:change|action|thing)|revert (?:that|it)|revert (?:the )?last change)$/, build: fixed({ kind: 'undo' }) },
  {
    re: /^(?:(?:switch to|turn on|enable|use|set|change to|activate|go to) )?(?:the )?(?<m>dark|night|light|day) (?:mode|theme)$/,
    build: (g) => ({ kind: 'mode', mode: g.m === 'dark' || g.m === 'night' ? 'dark' : 'light' })
  },
  { re: /^(?:tidy|clean|organi[sz]e|arrange|sort|straighten) (?:up )?(?:the |this |my )?(?:screen|canvas|board|layout|dashboard|everything)(?: up)?$|^(?:tidy|clean) (?:it |this |everything )?up$/, build: fixed({ kind: 'tidy' }) },
  { re: /^zoom (?:(?:the |this |my )?(?:board|canvas|screen) )?(?:to fit|to fit everything|out to fit|to everything)$|^(?:fit|show) (?:everything|it all|the (?:whole|entire) (?:board|canvas))(?: on (?:the )?screen)?$/, build: fixed({ kind: 'zoom', to: 'fit' }) },
  { re: /^zoom (?:in|closer)(?: (?:a bit|a little|more))?$/, build: fixed({ kind: 'zoom', to: 'in' }) },
  { re: /^zoom (?:out|back)(?: (?:a bit|a little|more))?$/, build: fixed({ kind: 'zoom', to: 'out' }) },
  { re: new RegExp(`^(?:${EN_GO} )?(?:the )?next screen$`), build: fixed({ kind: 'screen', ref: 'next' }) },
  {
    re: new RegExp(`^(?:(?:${EN_GO} )?(?:the )?previous screen|(?:go )?back (?:a|one) screen|(?:${EN_GO} )?the screen before)$`),
    build: fixed({ kind: 'screen', ref: 'previous' })
  },
  { re: new RegExp(`^${EN_CLOSE} (?:everything|it all|all|all of them|all (?:the )?(?:panels|windows|tabs)|(?:the )?panels)$`), build: fixed({ kind: 'close', surface: 'all' }) },
  { re: new RegExp(`^${EN_CLOSE} (?:the |my )?(?<s>${SURFACE_ALT})${EN_TAIL}$`), build: closeSurface },
  { re: new RegExp(`^(?<pre>${EN_GO} (?:the )?screen )(?<ref>.+)$`), build: screenRef },
  { re: new RegExp(`^(?<pre>${EN_GO} (?:the |my )?)(?<ref>.+?) screen$`), build: screenRef },
  { re: new RegExp(`^(?<pre>${EN_GO} (?:the )?workspace )(?<ref>.+)$`), build: workspaceRef },
  { re: new RegExp(`^(?<pre>${EN_GO} (?:the |my )?)(?<ref>.+?) workspace$`), build: workspaceRef },
  { re: new RegExp(`^${EN_OPEN} (?:the |my |your )?(?<s>${SURFACE_ALT})${EN_TAIL}$`), build: openSurface }
]

// Spanish (matched on accent-free keys) ------------------------------------

const ES_ART = '(?: (?:la|el|los|las|mi|mis|tu|tus))?'
const ES_GO = `(?:(?:ve|vete|ir|vamos|llevame|cambia|cambiar|pasa|salta|regresa|vuelve) (?:a${ES_ART}|al))`
const ES_SHOW = `(?:(?:abre|abreme|abrir|muestrame|ensename|mostrar|pon|ponme)${ES_ART})`
const ES_PREFIX = `(?:${ES_GO}|${ES_SHOW})`
const ES_CLOSE = `(?:cierra|cerrar|oculta|quita|esconde)${ES_ART}`

const ES: Pattern[] = [
  { re: /^(?:para|parate|detente|calla|callate|silencio|basta|ya basta|shh+|deja de hablar|no hables)$/, build: fixed({ kind: 'stop' }) },
  { re: /^(?:mutea|(?:silencia|mutea|apaga|desactiva) (?:el |mi )?(?:micro|microfono|mic))$/, build: fixed({ kind: 'mute' }) },
  { re: /^(?:desmutea|quita el silencio|(?:activa|enciende|desmutea|reactiva) (?:el |mi )?(?:micro|microfono|mic))$/, build: fixed({ kind: 'unmute' }) },
  { re: /^(?:adios|hasta luego|hasta pronto|hasta la proxima|chao|chau|nos vemos|cuelga|termina la (?:llamada|conversacion|sesion))$/, build: fixed({ kind: 'goodbye' }) },
  { re: /^(?:deshaz|deshacer|deshazlo|revierte|revertir)(?: (?:eso|esto|lo ultimo|el ultimo cambio))?$/, build: fixed({ kind: 'undo' }) },
  {
    re: /^(?:(?:pon|ponme|activa|usa|usar|cambia a|cambia al|cambiar a|cambiar al) )?(?:el )?(?:modo|tema) (?<m>oscuro|nocturno|noche|claro|dia)$/,
    build: (g) => ({ kind: 'mode', mode: g.m === 'claro' || g.m === 'dia' ? 'light' : 'dark' })
  },
  { re: /^(?:ordena|ordenar|organiza|organizar|acomoda|acomodar|arregla|limpia|alinea)(?: (?:la|el|mi|esta))? (?:pantalla|lienzo|canvas|tablero|diseno|escritorio)$|^(?:ordena|organiza|acomoda|limpia)(?:lo)?(?: todo)?$/, build: fixed({ kind: 'tidy' }) },
  { re: /^(?:muestra|ensena|ajusta)(?:me)? (?:todo|todo el (?:tablero|lienzo)|el (?:tablero|lienzo) entero)(?: en (?:la )?pantalla)?$|^(?:zoom|ajusta) para ver todo$/, build: fixed({ kind: 'zoom', to: 'fit' }) },
  { re: /^(?:acerca|acercar|amplia|ampliar|aumenta el zoom|haz zoom)(?: (?:un poco|mas))?$/, build: fixed({ kind: 'zoom', to: 'in' }) },
  { re: /^(?:aleja|alejar|reduce el zoom|quita zoom)(?: (?:un poco|mas))?$/, build: fixed({ kind: 'zoom', to: 'out' }) },
  { re: new RegExp(`^(?:${ES_PREFIX} )?(?:la )?(?:siguiente pantalla|pantalla siguiente|proxima pantalla|pantalla proxima)$`), build: fixed({ kind: 'screen', ref: 'next' }) },
  { re: new RegExp(`^(?:${ES_PREFIX} )?(?:la )?(?:pantalla anterior|anterior pantalla)$`), build: fixed({ kind: 'screen', ref: 'previous' }) },
  { re: /^(?:cierra|cerrar|oculta|quita|esconde)(?:lo)? todo$|^cierra(?:los)? todos(?: los paneles)?$|^(?:cierra|cerrar|oculta) (?:todos )?los paneles$/, build: fixed({ kind: 'close', surface: 'all' }) },
  { re: new RegExp(`^${ES_CLOSE} (?:(?:panel|pestana) de(?: la| el| los| las)? )?(?<s>${SURFACE_ALT})$`), build: closeSurface },
  { re: new RegExp(`^(?<pre>${ES_PREFIX} pantalla (?:de |del )?)(?<ref>.+)$`), build: screenRef },
  { re: new RegExp(`^(?<pre>${ES_PREFIX} )(?<ref>\\S+) pantalla$`), build: screenRef },
  { re: new RegExp(`^(?<pre>${ES_PREFIX} (?:espacio de trabajo|espacio|area de trabajo|workspace) (?:de |del )?)(?<ref>.+)$`), build: workspaceRef },
  { re: new RegExp(`^${ES_PREFIX} (?:(?:panel|pestana) de(?: la| el| los| las)? )?(?<s>${SURFACE_ALT})$`), build: openSurface }
]

/** Which language's phrase table to try first. Every utterance is tried against
 *  both: people switch languages mid-session, and the two tables never overlap. */
function tablesFor(locale: string): Pattern[][] {
  return locale.toLowerCase().startsWith('es') ? [ES, EN] : [EN, ES]
}

/**
 * The local command this utterance is, or null when it is anything else (which
 * then goes to the Copilot). Never throws.
 */
export function matchIntent(transcript: string, locale: string): VoiceIntent | null {
  if (typeof transcript !== 'string' || !transcript.trim()) return null
  for (const u of candidates(transcript)) {
    for (const table of tablesFor(locale || 'en')) {
      for (const p of table) {
        const m = p.re.exec(u.key)
        if (!m) continue
        const intent = p.build(m.groups ?? {}, u, m)
        if (intent) return intent
      }
    }
  }
  return null
}
