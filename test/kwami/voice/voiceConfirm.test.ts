// @vitest-environment node
//
// Spoken confirmations. A spoken yes can place a trade, so the matcher only takes a
// WHOLE-utterance answer, the read-back says everything the dialog says, and nothing
// heard while (or just after) Kwami speaks counts as an answer.
import { describe, expect, it } from 'vitest'
import {
  CONFIRM_ECHO_GAP_MS,
  acceptsAnswer,
  humaniseInstrument,
  humaniseVenue,
  matchAnswer,
  isConfirmationRevision,
  readBack,
  voiceConfirmLocale
} from '~/kwami/voice/voiceConfirm'

describe('voiceConfirmLocale', () => {
  it('reads back in English, Spanish and French', () => {
    expect(voiceConfirmLocale('en')).toBe('en')
    expect(voiceConfirmLocale('en-GB')).toBe('en')
    expect(voiceConfirmLocale('es')).toBe('es')
    expect(voiceConfirmLocale('es-MX')).toBe('es')
    expect(voiceConfirmLocale('fr')).toBe('fr')
    expect(voiceConfirmLocale('ja')).toBeNull()
    expect(voiceConfirmLocale('')).toBeNull()
  })
})

describe('humanise helpers', () => {
  it('instruments', () => {
    expect(humaniseInstrument('EUR_USD')).toBe('EUR/USD')
    expect(humaniseInstrument('BTC-USD')).toBe('BTC/USD')
    expect(humaniseInstrument('BTCUSDT')).toBe('BTCUSDT')
    expect(humaniseInstrument(' AAPL ')).toBe('AAPL')
  })

  it('venues', () => {
    expect(humaniseVenue('oanda')).toBe('OANDA')
    expect(humaniseVenue('binance')).toBe('Binance')
    expect(humaniseVenue('interactive_brokers')).toBe('Interactive brokers')
    expect(humaniseVenue('Kraken Pro')).toBe('Kraken Pro')
  })
})

describe('readBack: trades', () => {
  it('a market buy says side, size, instrument, type and venue', () => {
    expect(readBack({ kind: 'order', venue: 'oanda', symbol: 'EUR_USD', side: 'buy', units: 1000, type: 'market' }, 'en'))
      .toBe('Buy 1,000 units of EUR/USD at market on OANDA. Say yes to place it, or no to cancel.')
  })

  it('a limit sell says the price and the account', () => {
    expect(readBack({ kind: 'order', venue: 'binance', symbol: 'BTCUSDT', side: 'sell', units: 0.5, type: 'limit', price: 65000.5, account: 'main' }, 'en'))
      .toBe('Sell 0.5 units of BTCUSDT with a limit at 65,000.5 on Binance, account main. Say yes to place it, or no to cancel.')
  })

  it('one unit is singular; a missing type means market', () => {
    expect(readBack({ kind: 'order', venue: 'oanda', symbol: 'EUR_USD', side: 'buy', units: 1 }, 'en'))
      .toBe('Buy 1 unit of EUR/USD at market on OANDA. Say yes to place it, or no to cancel.')
  })

  it('closing a position names the side when known', () => {
    expect(readBack({ kind: 'closePosition', venue: 'oanda', symbol: 'EUR_USD', side: 'long' }, 'en'))
      .toBe('Close your long EUR/USD position on OANDA. Say yes to close it, or no to cancel.')
    expect(readBack({ kind: 'closePosition', venue: 'oanda', symbol: 'EUR_USD', units: 500 }, 'en'))
      .toBe('Close 500 units of your EUR/USD position on OANDA. Say yes to close it, or no to cancel.')
  })

  it('Spanish read-backs use the locale\'s number format', () => {
    expect(readBack({ kind: 'order', venue: 'oanda', symbol: 'EUR_USD', side: 'buy', units: 10000, type: 'limit', price: 1.085 }, 'es-ES'))
      .toBe('Comprar 10.000 unidades de EUR/USD con límite a 1,085 en OANDA. Di sí para enviarla o no para cancelar.')
    expect(readBack({ kind: 'order', venue: 'oanda', symbol: 'EUR_USD', side: 'sell', units: 1 }, 'es'))
      .toBe('Vender 1 unidad de EUR/USD a mercado en OANDA. Di sí para enviarla o no para cancelar.')
    expect(readBack({ kind: 'closePosition', venue: 'oanda', symbol: 'EUR_USD', side: 'short', units: 500 }, 'es'))
      .toBe('Cerrar 500 unidades de tu posición corta de EUR/USD en OANDA. Di sí para cerrarla o no para cancelar.')
  })
})

describe('readBack: app actions', () => {
  it('title plus detail, without doubled punctuation', () => {
    expect(readBack({ kind: 'copilotAction', title: 'Send a message to Alice (@alice).', detail: '"see you at 5"' }, 'en'))
      .toBe('Send a message to Alice (@alice): "see you at 5". Say yes or no.')
    expect(readBack({ kind: 'copilotAction', title: 'Delete the workspace Crypto', danger: true }, 'en'))
      .toBe('Delete the workspace Crypto. Say yes or no.')
    expect(readBack({ kind: 'copilotAction', title: 'Enviar un mensaje a Alice' }, 'es'))
      .toBe('Enviar un mensaje a Alice. ¿Confirmas? Di sí o no.')
  })

  it('is screen-only (null) outside supported read-back languages', () => {
    expect(readBack({ kind: 'copilotAction', title: 'x' }, 'fr')).toContain('Dis oui')
    // A screen path and quotes are written for the screen, not the ear.
    expect(readBack({ kind: 'copilotAction', title: 'Remove every widget from "Workspace 1 › Overview"?' }, 'en'))
      .toBe('Remove every widget from Workspace 1, Overview. Say yes or no.')
    expect(readBack({ kind: 'order', venue: 'oanda', symbol: 'EUR_USD', side: 'buy', units: 1 }, 'de')).toBeNull()
  })
})

describe('matchAnswer', () => {
  it('accepts whole-utterance yes in both languages', () => {
    for (const said of ['yes', 'Yes!', 'yeah', 'yep', 'sure', 'ok', 'okay', 'confirm', 'do it', 'go ahead', 'send it', 'place it', 'yes please', 'yes, confirm', 'yes yes', 'kwami yes', 'yes kwami', 'nexow yes', 'yes nexow', 'hey nexow yes']) {
      expect(matchAnswer(said, 'en'), said).toBe('yes')
    }
    for (const said of ['sí', 'Sí.', 'si', 'vale', 'claro', 'confirmo', 'confirmar', 'adelante', 'hazlo', 'envíalo', 'sí, confirma', 'sí por favor', 'de acuerdo']) {
      expect(matchAnswer(said, 'es'), said).toBe('yes')
    }
  })

  it('accepts whole-utterance no in both languages', () => {
    for (const said of ['no', 'No.', 'nope', 'cancel', 'stop', "don't", 'wait', 'hold on', 'never mind', 'no thanks', 'no no']) {
      expect(matchAnswer(said, 'en'), said).toBe('no')
    }
    for (const said of ['no', 'cancela', 'cancelar', 'espera', 'para', 'déjalo', 'no gracias', 'mejor no']) {
      expect(matchAnswer(said, 'es'), said).toBe('no')
    }
  })

  it('anything mixed, hedged or longer is unclear', () => {
    for (const said of ['yes but wait', 'no yes', 'maybe', 'I think so', 'yes and also open settings', 'sí pero espera', 'what?', 'buy 1000', '', '   ']) {
      expect(matchAnswer(said, 'en'), said).toBe('unclear')
    }
  })

  it('uses both tables whatever the locale', () => {
    expect(matchAnswer('sí', 'en')).toBe('yes')
    expect(matchAnswer('yes', 'es')).toBe('yes')
    expect(matchAnswer('oui', 'fr')).toBe('yes')
    expect(matchAnswer('no', 'ja')).toBe('no')
  })

  it('never throws on bad input', () => {
    expect(matchAnswer(undefined as unknown as string, 'en')).toBe('unclear')
  })
})

describe('acceptsAnswer', () => {
  it('rejects anything while the read-back has not finished', () => {
    expect(acceptsAnswer({ speechStartedAt: 10_000, readBackEndedAt: null })).toBe(false)
  })

  it(`requires speech to start at least ${CONFIRM_ECHO_GAP_MS} ms after the read-back ended`, () => {
    expect(acceptsAnswer({ speechStartedAt: 1_000, readBackEndedAt: 1_000 })).toBe(false)
    expect(acceptsAnswer({ speechStartedAt: 1_000 + CONFIRM_ECHO_GAP_MS - 1, readBackEndedAt: 1_000 })).toBe(false)
    expect(acceptsAnswer({ speechStartedAt: 1_000 + CONFIRM_ECHO_GAP_MS, readBackEndedAt: 1_000 })).toBe(true)
    // Speech that began BEFORE the read-back ended (barge-in over it) never counts.
    expect(acceptsAnswer({ speechStartedAt: 500, readBackEndedAt: 1_000 })).toBe(false)
  })

  it('rejects non-finite timestamps', () => {
    expect(acceptsAnswer({ speechStartedAt: Number.NaN, readBackEndedAt: 1 })).toBe(false)
  })
})

 describe('French decisions and draft revisions', () => {
  it('accepts plain French refusal and never approves qualified agreement', () => {
    expect(matchAnswer('non', 'fr')).toBe('no')
    expect(matchAnswer('oui', 'fr')).toBe('yes')
    expect(matchAnswer('oui mais change le message', 'fr')).toBe('unclear')
    expect(isConfirmationRevision('non, change le texte pour demain')).toBe(true)
    expect(isConfirmationRevision('yes but modify the message')).toBe(true)
    expect(readBack({kind:'copilotAction',title:'Envoyer à Alice',detail:'À demain'},'fr')).toContain('À demain')
  })
})
