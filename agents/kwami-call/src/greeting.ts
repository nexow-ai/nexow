// What Kwami says when it is ready in a call (talk mode only — notes and silent never speak):
// a short hello in the language the person who invited it uses in Nexow.

export const GREETINGS: Record<string, string> = {
  en: 'Hey, it\'s Kwami. I\'m here — just say my name if you need me.',
  es: 'Hola, soy Kwami. Ya estoy aquí; si me necesitas, solo di mi nombre.',
  pt: 'Olá, sou o Kwami. Já estou aqui; se precisar de mim, é só dizer o meu nome.',
  fr: 'Salut, c\'est Kwami. Je suis là — dites mon nom si vous avez besoin de moi.',
  de: 'Hallo, hier ist Kwami. Ich bin da — sag einfach meinen Namen, wenn du mich brauchst.',
  zh: '你好，我是 Kwami。我已经在这里了，需要我的时候叫我的名字就行。',
  ja: 'こんにちは、Kwami です。ここにいます。必要なときは名前を呼んでください。'
}

/** "es-MX" / "es_MX" / "ES" → "es"; anything unknown → "en". */
export function greetingLocale(raw: unknown): string {
  const base = typeof raw === 'string' ? raw.trim().toLowerCase().split(/[-_]/)[0] ?? '' : ''
  return base in GREETINGS ? base : 'en'
}

export function greetingFor(raw: unknown): string {
  return GREETINGS[greetingLocale(raw)]!
}
