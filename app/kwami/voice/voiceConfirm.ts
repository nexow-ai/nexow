// Spoken confirmations — pure.
//
// When a Copilot action needs the user's approval (a DM, a post, deleting a screen,
// a trade), Kwami reads the action back and listens for a plain yes or no. Two
// things make that safe enough to approve a trade:
//
//   - The read-back says EVERYTHING the dialog says: side, size, instrument, order
//     type, price, venue, account. A yes approves what was heard, not a summary.
//   - Only a WHOLE-utterance answer counts. "Yes but wait", "maybe", "I think so",
//     "yes and also open settings" are 'unclear', never yes; the caller asks again
//     once and then leaves the dialog on screen. And an answer only counts if the
//     speech STARTED a beat after the read-back finished playing (acceptsAnswer), so
//     Kwami's own voice — echo-cancelled or not — can never confirm itself.
//
// Read-backs exist for English and Spanish; in any other UI language voice
// confirmation is off (readBack → null) and the dialog is answered on screen. The
// answer matcher still knows both tables, since people switch languages freely.

import { normaliseUtterance } from './voiceIntents'

export interface BrokerReadBackRequest {
  kind: 'order' | 'closePosition'
  venue: string
  account?: string
  symbol: string
  side?: string
  units?: number
  type?: string
  price?: number
}

export interface ActionReadBackRequest {
  kind: 'copilotAction'
  title: string
  detail?: string
  danger?: boolean
}

export type ReadBackRequest = BrokerReadBackRequest | ActionReadBackRequest

/** Speech that starts within this long after the read-back ends is not an answer
 *  (it is most likely the tail of Kwami's own voice, or a reflex mid-sentence). */
export const CONFIRM_ECHO_GAP_MS = 600

/** The read-back language for a UI locale, or null when voice confirmation is
 *  screen-only there. */
export function voiceConfirmLocale(locale: string): 'en' | 'es' | 'fr' | null {
  const l = (locale || '').toLowerCase()
  if (l.startsWith('en')) return 'en'
  if (l.startsWith('es')) return 'es'
  if (l.startsWith('fr')) return 'fr'
  return null
}

// ───────────────────────────── read-back ─────────────────────────────────

function numberFormat(locale: string, value: number): string {
  try {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 8 }).format(value)
  } catch {
    return String(value)
  }
}

/** "EUR_USD" / "BTC-USD" → "EUR/USD"; "BTCUSDT" stays as it is. */
export function humaniseInstrument(symbol: string): string {
  const s = symbol.trim()
  return /^[A-Za-z0-9]+[_-][A-Za-z0-9]+$/.test(s) ? s.replace(/[_-]/, '/') : s
}

/** "oanda" → "OANDA" (short ids are acronyms); "binance" → "Binance";
 *  "interactive_brokers" → "Interactive brokers"; a name with capitals is kept. */
export function humaniseVenue(venue: string): string {
  const v = venue.trim().replace(/[_-]+/g, ' ')
  if (!v) return v
  if (/[A-Z]/.test(v)) return v
  if (!v.includes(' ') && v.length <= 5) return v.toUpperCase()
  return v.charAt(0).toUpperCase() + v.slice(1)
}

/** Strip a sentence's closing punctuation so a template can add its own. */
/** A sentence written for the screen, made for the ear: a "Crypto › Overview" path
 *  is read as "Crypto, Overview", and quotation marks are not pronounced. The detail
 *  (a message the user dictated) is read verbatim — it is what they confirm. */
function speakable(text: string): string {
  return text.replace(/\s*›\s*/gu, ', ').replace(/["“”«»]/gu, '')
}

function clause(text: string): string {
  return text.trim().replace(/[.!?:;,\s]+$/u, '')
}

function brokerEn(req: BrokerReadBackRequest, locale: string): string {
  const instrument = humaniseInstrument(req.symbol)
  const where = `on ${humaniseVenue(req.venue)}${req.account ? `, account ${req.account}` : ''}`
  if (req.kind === 'closePosition') {
    const side = req.side === 'long' || req.side === 'short' ? `${req.side} ` : ''
    const size = req.units != null && req.units > 0
      ? `${numberFormat(locale, req.units)} ${req.units === 1 ? 'unit' : 'units'} of your ${side}${instrument} position`
      : `your ${side}${instrument} position`
    return `Close ${size} ${where}. Say yes to close it, or no to cancel.`
  }
  const verb = req.side === 'sell' ? 'Sell' : 'Buy'
  const size = req.units != null && req.units > 0
    ? `${numberFormat(locale, req.units)} ${req.units === 1 ? 'unit' : 'units'} of ${instrument}`
    : instrument
  const how = req.type === 'limit'
    ? req.price != null ? `with a limit at ${numberFormat(locale, req.price)}` : 'with a limit order'
    : 'at market'
  return `${verb} ${size} ${how} ${where}. Say yes to place it, or no to cancel.`
}

function brokerEs(req: BrokerReadBackRequest, locale: string): string {
  const instrument = humaniseInstrument(req.symbol)
  const where = `en ${humaniseVenue(req.venue)}${req.account ? `, cuenta ${req.account}` : ''}`
  if (req.kind === 'closePosition') {
    const side = req.side === 'long' ? ' larga' : req.side === 'short' ? ' corta' : ''
    const size = req.units != null && req.units > 0
      ? `${numberFormat(locale, req.units)} ${req.units === 1 ? 'unidad' : 'unidades'} de tu posición${side} de ${instrument}`
      : `tu posición${side} de ${instrument}`
    return `Cerrar ${size} ${where}. Di sí para cerrarla o no para cancelar.`
  }
  const verb = req.side === 'sell' ? 'Vender' : 'Comprar'
  const size = req.units != null && req.units > 0
    ? `${numberFormat(locale, req.units)} ${req.units === 1 ? 'unidad' : 'unidades'} de ${instrument}`
    : instrument
  const how = req.type === 'limit'
    ? req.price != null ? `con límite a ${numberFormat(locale, req.price)}` : 'con una orden límite'
    : 'a mercado'
  return `${verb} ${size} ${how} ${where}. Di sí para enviarla o no para cancelar.`
}

/**
 * What Kwami says before listening for the answer, or null when this locale's
 * confirmations are screen-only.
 */
export function readBack(req: ReadBackRequest, locale: string): string | null {
  const lang = voiceConfirmLocale(locale)
  if (!lang) return null
  if (req.kind === 'copilotAction') {
    const title = clause(speakable(req.title))
    const detail = req.detail ? clause(req.detail) : ''
    const body = detail ? `${title}: ${detail}` : title
    return lang === 'fr' ? `${body}. Dis oui pour confirmer ou non pour annuler.` : lang === 'es' ? `${body}. ¿Confirmas? Di sí o no.` : `${body}. Say yes or no.`
  }
  if (lang === 'fr') {
    const instrument = humaniseInstrument(req.symbol)
    const where = `sur ${humaniseVenue(req.venue)}${req.account ? `, compte ${req.account}` : ''}`
    const size = req.units != null && req.units > 0 ? `${numberFormat(locale, req.units)} unités de ` : ''
    if (req.kind === 'closePosition') return `Fermer ${size}la position ${req.side ?? ''} ${instrument} ${where}. Dis oui pour confirmer ou non pour annuler.`
    const how = req.type === 'limit' ? `avec limite à ${req.price != null ? numberFormat(locale, req.price) : 'préciser'}` : 'au marché'
    return `${req.side === 'sell' ? 'Vendre' : 'Acheter'} ${size}${instrument} ${how} ${where}. Dis oui pour confirmer ou non pour annuler.`
  }
  return lang === 'es' ? brokerEs(req, locale) : brokerEn(req, locale)
}

// ───────────────────────────── the answer ────────────────────────────────

const YES = new Set([
  // English
  'yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'okey', 'confirm', 'confirmed', 'i confirm',
  'do it', 'go ahead', 'go for it', 'send it', 'place it', 'close it', 'post it', 'delete it',
  'yes please', 'yes confirm', 'yes confirmed', 'yes do it', 'yes go ahead', 'yes send it',
  'yes place it', 'yes close it', 'correct', 'affirmative', 'absolutely', 'of course', 'please do',
  'oui', 'ouais', 'confirme', 'je confirme', 'oui confirme', 'oui envoie', 'envoie', 'envoie le', 'oui vas y', 'vas y', 'd accord',
  // Spanish (accent-free keys)
  'si', 'vale', 'claro', 'confirmo', 'confirmar', 'confirma', 'confirmado', 'adelante', 'hazlo',
  'envialo', 'enviala', 'cierrala', 'publicalo', 'borralo', 'si confirma', 'si confirmo',
  'si por favor', 'si hazlo', 'si adelante', 'si envialo', 'si enviala', 'si claro',
  'por supuesto', 'de acuerdo', 'correcto', 'dale', 'venga'
])

const NO = new Set([
  // English
  'no', 'nope', 'nah', 'cancel', 'cancel it', 'cancel that', 'stop', 'dont', 'do not', 'dont do it',
  'wait', 'hold on', 'never mind', 'nevermind', 'no thanks', 'no thank you', 'no cancel',
  'no dont', 'no stop', 'no wait', 'abort', 'negative',
  'non', 'annule', 'annuler', 'non annule', 'non merci', 'ne fais pas ca', 'attends', 'arrete', 'stoppe',
  // Spanish
  'cancela', 'cancelalo', 'cancelala', 'cancelar', 'espera', 'para', 'dejalo', 'no gracias',
  'no lo hagas', 'ni hablar', 'no cancela', 'mejor no', 'alto', 'no espera', 'no para'
])

/** Fillers that may wrap an answer without changing it ("yes, nexow"). */
const ANSWER_FILLER_LEAD = /^(?:(?:hey|oye) )?(?:nexow|nexo|kwami)\s+/
const ANSWER_FILLER_TRAIL = /\s+(?:nexow|nexo|kwami)$/

/**
 * Classify a transcript heard while a confirmation is pending. The WHOLE utterance
 * must be one answer phrase: anything mixed, hedged or longer is 'unclear'.
 */
export function matchAnswer(transcript: string, _locale: string): 'yes' | 'no' | 'unclear' {
  if (typeof transcript !== 'string') return 'unclear'
  let key = normaliseUtterance(transcript).key
  key = key.replace(ANSWER_FILLER_LEAD, '').replace(ANSWER_FILLER_TRAIL, '').trim()
  if (!key) return 'unclear'
  // "yes yes", "no no no" — a repeated single word is still that word.
  const words = key.split(' ')
  const collapsed = words.filter((w, i) => i === 0 || w !== words[i - 1]).join(' ')
  if (YES.has(collapsed)) return 'yes'
  if (NO.has(collapsed)) return 'no'
  return 'unclear'
}

/**
 * Whether an utterance may answer the pending confirmation: only once the read-back
 * has finished playing, and only when the speech began at least CONFIRM_ECHO_GAP_MS
 * after that.
 */
export function acceptsAnswer(t: { speechStartedAt: number, readBackEndedAt: number | null }): boolean {
  if (t.readBackEndedAt == null) return false
  if (!Number.isFinite(t.speechStartedAt) || !Number.isFinite(t.readBackEndedAt)) return false
  return t.speechStartedAt - t.readBackEndedAt >= CONFIRM_ECHO_GAP_MS
}

/** A correction declines the old draft. It is never permission to send it. */
export function isConfirmationRevision(text: string): boolean {
  const key = normaliseUtterance(text).key
  return /\b(change|modify|edit|instead|replace|modifie|modifie le|remplace|plutot|corrige|cambia|modifica|edita|mejor)\b/.test(key)
}
