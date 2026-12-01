// @vitest-environment node
//
// Kwami's local fast path. The bar is CONSERVATIVE: a pattern matches the whole
// utterance or nothing — anything carrying more content than the command itself
// must fall through (null) to the Copilot.
import { describe, expect, it } from 'vitest'
import { matchIntent, normaliseUtterance, type VoiceIntent } from '~/kwami/voice/voiceIntents'

function expectAll(locale: string, rows: Array<[string, VoiceIntent | null]>) {
  for (const [said, want] of rows) {
    expect(matchIntent(said, locale), said).toEqual(want)
  }
}

describe('normaliseUtterance', () => {
  it('keeps accents in display and strips them in key, at the same length', () => {
    const u = normaliseUtterance('  ¿Ve a la pantalla Fórex?  ')
    expect(u.display).toBe('ve a la pantalla fórex')
    expect(u.key).toBe('ve a la pantalla forex')
    expect(u.key.length).toBe(u.display.length)
  })

  it('drops apostrophes and turns punctuation into spaces', () => {
    expect(normaliseUtterance("That's enough!").key).toBe('thats enough')
    expect(normaliseUtterance('open—settings,now').key).toBe('open settings now')
  })
})

describe('matchIntent: voice control', () => {
  it('stop', () => {
    expectAll('en', [
      ['stop', { kind: 'stop' }],
      ['Stop!', { kind: 'stop' }],
      ['stop now', { kind: 'stop' }],
      ['be quiet', { kind: 'stop' }],
      ['shh', { kind: 'stop' }],
      ['silence', { kind: 'stop' }],
      ["that's enough", { kind: 'stop' }],
      ['stop, kwami', { kind: 'stop' }]
    ])
    expectAll('es', [
      ['para', { kind: 'stop' }],
      ['Para.', { kind: 'stop' }],
      ['para ya', { kind: 'stop' }],
      ['cállate', { kind: 'stop' }],
      ['calla', { kind: 'stop' }],
      ['silencio', { kind: 'stop' }],
      ['ya basta', { kind: 'stop' }]
    ])
  })

  it('mute and unmute', () => {
    expectAll('en', [
      ['mute', { kind: 'mute' }],
      ['mute the mic', { kind: 'mute' }],
      ['mute my microphone', { kind: 'mute' }],
      ['turn off the mic', { kind: 'mute' }],
      ['unmute', { kind: 'unmute' }],
      ['unmute the mic', { kind: 'unmute' }],
      ['turn on the microphone', { kind: 'unmute' }]
    ])
    expectAll('es', [
      ['silencia el micro', { kind: 'mute' }],
      ['apaga el micrófono', { kind: 'mute' }],
      ['mutea', { kind: 'mute' }],
      ['activa el micro', { kind: 'unmute' }],
      ['enciende el micrófono', { kind: 'unmute' }]
    ])
  })

  it('goodbye, including a closing "kwami"', () => {
    expectAll('en', [
      ['goodbye', { kind: 'goodbye' }],
      ['Good bye!', { kind: 'goodbye' }],
      ['bye kwami', { kind: 'goodbye' }],
      ['see ya', { kind: 'goodbye' }],
      ['see you later', { kind: 'goodbye' }],
      ['hang up', { kind: 'goodbye' }],
      ['end the call', { kind: 'goodbye' }]
    ])
    expectAll('es', [
      ['adiós', { kind: 'goodbye' }],
      ['adiós kwami', { kind: 'goodbye' }],
      ['hasta luego', { kind: 'goodbye' }],
      ['chao', { kind: 'goodbye' }],
      ['nos vemos', { kind: 'goodbye' }]
    ])
  })
})

describe('matchIntent: screens and workspaces', () => {
  it('next and previous', () => {
    expectAll('en', [
      ['next screen', { kind: 'screen', ref: 'next' }],
      ['go to the next screen', { kind: 'screen', ref: 'next' }],
      ['show me the next screen', { kind: 'screen', ref: 'next' }],
      ['previous screen', { kind: 'screen', ref: 'previous' }],
      ['go back a screen', { kind: 'screen', ref: 'previous' }],
      ['back one screen', { kind: 'screen', ref: 'previous' }]
    ])
    expectAll('es', [
      ['siguiente pantalla', { kind: 'screen', ref: 'next' }],
      ['pantalla siguiente', { kind: 'screen', ref: 'next' }],
      ['ve a la siguiente pantalla', { kind: 'screen', ref: 'next' }],
      ['próxima pantalla', { kind: 'screen', ref: 'next' }],
      ['pantalla anterior', { kind: 'screen', ref: 'previous' }],
      ['vuelve a la pantalla anterior', { kind: 'screen', ref: 'previous' }]
    ])
  })

  it('a named screen keeps the spoken name for the caller to resolve', () => {
    expectAll('en', [
      ['go to screen trading', { kind: 'screen', ref: 'trading' }],
      ['switch to the forex screen', { kind: 'screen', ref: 'forex' }],
      ['go to the second screen', { kind: 'screen', ref: 'second' }],
      ['open screen 2', { kind: 'screen', ref: '2' }],
      ['go to screen number 3', { kind: 'screen', ref: '3' }],
      ['take me to my crypto desk screen', { kind: 'screen', ref: 'crypto desk' }]
    ])
    expectAll('es', [
      ['ve a la pantalla Fórex', { kind: 'screen', ref: 'fórex' }],
      ['cambia a la pantalla 2', { kind: 'screen', ref: '2' }],
      ['ve a la segunda pantalla', { kind: 'screen', ref: 'segunda' }],
      ['muéstrame la pantalla de trading', { kind: 'screen', ref: 'trading' }]
    ])
  })

  it('workspaces', () => {
    expectAll('en', [
      ['go to workspace crypto', { kind: 'workspace', ref: 'crypto' }],
      ['switch to the crypto workspace', { kind: 'workspace', ref: 'crypto' }],
      ['switch to my Forex Desk workspace', { kind: 'workspace', ref: 'forex desk' }]
    ])
    expectAll('es', [
      ['ve al espacio de trabajo cripto', { kind: 'workspace', ref: 'cripto' }],
      ['cambia al espacio de trabajo Fórex', { kind: 'workspace', ref: 'fórex' }]
    ])
  })

  it('compound requests fall through to the Copilot', () => {
    expectAll('en', [
      ['go to screen BTC and build a chart', null],
      ['switch to the forex screen then open settings', null],
      ['go to the screen with the biggest chart in the whole workspace', null],
      ['go to workspace crypto and make a screen', null]
    ])
    expectAll('es', [
      ['ve a la pantalla forex y crea un gráfico', null]
    ])
  })
})

describe('matchIntent: panels', () => {
  it('opens a surface by any of its names', () => {
    expectAll('en', [
      ['open settings', { kind: 'open', surface: 'settings' }],
      ['show me the marketplace', { kind: 'open', surface: 'marketplace' }],
      ['open notifications', { kind: 'open', surface: 'notifications' }],
      ['open my messages', { kind: 'open', surface: 'messages' }],
      ['open kwami', { kind: 'open', surface: 'kwami' }],
      ['open nexow', { kind: 'open', surface: 'kwami' }],
      ['open the copilot', { kind: 'open', surface: 'copilot' }],
      ['open connections', { kind: 'open', surface: 'connectors' }],
      ['open the widgets library', { kind: 'open', surface: 'library' }],
      ['open my account', { kind: 'open', surface: 'account' }],
      ['open my profile', { kind: 'open', surface: 'account' }],
      ['open community', { kind: 'open', surface: 'community' }],
      ['open the settings panel', { kind: 'open', surface: 'settings' }],
      ['Hey Kwami, please open settings.', { kind: 'open', surface: 'settings' }],
      ['Hey Nexow, please open settings.', { kind: 'open', surface: 'settings' }],
      ['open settings nexow', { kind: 'open', surface: 'settings' }],
      ['can you open the marketplace please', { kind: 'open', surface: 'marketplace' }]
    ])
    expectAll('es', [
      ['abre ajustes', { kind: 'open', surface: 'settings' }],
      ['abre la configuración', { kind: 'open', surface: 'settings' }],
      ['abre las notificaciones', { kind: 'open', surface: 'notifications' }],
      ['abre mis mensajes', { kind: 'open', surface: 'messages' }],
      ['muéstrame el mercado', { kind: 'open', surface: 'marketplace' }],
      ['abre la biblioteca', { kind: 'open', surface: 'library' }],
      ['abre las conexiones', { kind: 'open', surface: 'connectors' }],
      ['abre el copiloto por favor', { kind: 'open', surface: 'copilot' }],
      ['ve a la comunidad', { kind: 'open', surface: 'community' }]
    ])
  })

  it('closes one surface or everything; "close that" is ambiguous', () => {
    expectAll('en', [
      ['close settings', { kind: 'close', surface: 'settings' }],
      ['hide the marketplace', { kind: 'close', surface: 'marketplace' }],
      ['close everything', { kind: 'close', surface: 'all' }],
      ['close all panels', { kind: 'close', surface: 'all' }],
      ['close all', { kind: 'close', surface: 'all' }],
      ['close that', null],
      ['close it', null]
    ])
    expectAll('es', [
      ['cierra el marketplace', { kind: 'close', surface: 'marketplace' }],
      ['cierra los ajustes', { kind: 'close', surface: 'settings' }],
      ['cierra todo', { kind: 'close', surface: 'all' }],
      ['ciérralo todo', { kind: 'close', surface: 'all' }],
      ['cierra todos los paneles', { kind: 'close', surface: 'all' }]
    ])
  })
})

describe('matchIntent: undo and color mode', () => {
  it('undo', () => {
    expectAll('en', [
      ['undo', { kind: 'undo' }],
      ['undo that', { kind: 'undo' }],
      ['undo the last change', { kind: 'undo' }],
      ['revert that', { kind: 'undo' }]
    ])
    expectAll('es', [
      ['deshaz eso', { kind: 'undo' }],
      ['deshacer', { kind: 'undo' }],
      ['deshazlo', { kind: 'undo' }]
    ])
  })

  it('dark and light', () => {
    expectAll('en', [
      ['dark mode', { kind: 'mode', mode: 'dark' }],
      ['switch to dark mode', { kind: 'mode', mode: 'dark' }],
      ['turn on night mode', { kind: 'mode', mode: 'dark' }],
      ['light mode', { kind: 'mode', mode: 'light' }],
      ['use the light theme', { kind: 'mode', mode: 'light' }]
    ])
    expectAll('es', [
      ['modo oscuro', { kind: 'mode', mode: 'dark' }],
      ['pon el modo oscuro', { kind: 'mode', mode: 'dark' }],
      ['modo claro', { kind: 'mode', mode: 'light' }],
      ['activa el tema claro', { kind: 'mode', mode: 'light' }]
    ])
  })
})

describe('matchIntent: tidy', () => {
  it('matches only the whole plain request', () => {
    expectAll('en', [
      ['tidy up', { kind: 'tidy' }],
      ['tidy up the screen', { kind: 'tidy' }],
      ['please organize the canvas', { kind: 'tidy' }],
      ['arrange my dashboard', { kind: 'tidy' }],
      ['tidy up the screen and add a chart', null],
      ['arrange the notes in a row', null],
      ['organize the widgets by size', null]
    ])
    expectAll('es', [
      ['ordena la pantalla', { kind: 'tidy' }],
      ['organiza el lienzo', { kind: 'tidy' }],
      ['ordena las notas en una fila', null]
    ])
  })
})

describe('matchIntent: everything else is the Copilot\'s', () => {
  it('returns null for content-bearing or partial requests', () => {
    expectAll('en', [
      ['open settings and change the theme to dark', null],
      ['stop the bot', null],
      ['open my BTC widget', null],
      ['make it dark', null],
      ['next', null],
      ['dark', null],
      ['undo the screen I made yesterday and rebuild it', null],
      ['what is on my screen', null],
      ['build me a dashboard', null]
    ])
  })

  it('returns null for empty, filler-only or non-string input', () => {
    expect(matchIntent('', 'en')).toBeNull()
    expect(matchIntent('   ', 'en')).toBeNull()
    expect(matchIntent('ok', 'en')).toBeNull()
    expect(matchIntent('kwami', 'en')).toBeNull()
    expect(matchIntent('hey kwami', 'en')).toBeNull()
    expect(matchIntent('hey nexow', 'en')).toBeNull()
    expect(matchIntent('nexo', 'en')).toBeNull()
    expect(matchIntent(undefined as unknown as string, 'en')).toBeNull()
  })

  it('tries both languages whatever the locale', () => {
    expect(matchIntent('abre ajustes', 'en')).toEqual({ kind: 'open', surface: 'settings' })
    expect(matchIntent('open settings', 'es')).toEqual({ kind: 'open', surface: 'settings' })
    expect(matchIntent('next screen', 'fr')).toEqual({ kind: 'screen', ref: 'next' })
    expect(matchIntent('modo oscuro', '')).toEqual({ kind: 'mode', mode: 'dark' })
  })
})

describe('board zoom intents', () => {
  it.each([
    ['zoom to fit', 'en', 'fit'],
    ['show everything', 'en', 'fit'],
    ['Zoom in', 'en', 'in'],
    ['zoom out a bit', 'en', 'out'],
    ['muéstrame todo', 'es', 'fit'],
    ['acerca un poco', 'es', 'in'],
    ['aleja', 'es', 'out']
  ])('"%s" (%s) zooms %s', (said, locale, to) => {
    expect(matchIntent(said, locale)).toEqual({ kind: 'zoom', to })
  })

  it('leaves longer requests to the Copilot', () => {
    expect(matchIntent('zoom into the chart about sales', 'en')).toBeNull()
  })
})
