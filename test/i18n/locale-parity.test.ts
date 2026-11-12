// @vitest-environment node
// Guards i18n against silent drift: locale files must be loaded by the manifest,
// wrapped under the expected namespace, kept in EN/ES parity, and resolve every
// static key used by app source instead of rendering a raw key path at runtime.
// The machine-translated locales may lag behind en (see STRICT_LOCALES) but can
// never carry a key en lacks or change a placeholder.
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { LOCALE_NAMESPACES } from '@@/i18n/locale-manifest'
import { mergeLocale } from '@@/i18n/mergeLocale'

type Json = { [k: string]: unknown }

const APP_DIR = join(process.cwd(), 'app')
const LOCALES_DIR = join(process.cwd(), 'i18n/locales')

// Locales held to exact key parity with en: every new UI string lands in both in
// the same change. The others (pt, fr, de, zh, ja) are machine translations that
// may lag new keys; i18n/i18n.config.ts falls back to en for a missing one.
const STRICT_LOCALES = new Set(['en', 'es'])

// `{name}` interpolations, literal escapes like `{'@'}`, and `@:linked.keys`.
const MESSAGE_TOKEN_RE = /\{[^{}]*\}|@(?:\.[a-z]+)?:[A-Za-z0-9_.-]+/g
const STATIC_I18N_CALL_RE =
  /(?:\$t|\bt)\(\s*(['"`])([A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+)\1/g

const EXTRA_ROOT_KEYS_BY_NAMESPACE: Record<string, string[]> = {
  // The screenshot menu is still stored in header.json and loaded with it, as is
  // the capture tool it grew into (the recorder's popover, HUD and review).
  header: ['screenshot', 'capture']
}

const GLOBAL_CONTEXT_MENU_I18N_FILES = [
  'app/components/account/ProfileContextMenu.vue',
  'app/components/dashboard/DashboardCanvas.vue',
  'app/components/dashboard/GroupBox.vue',
  'app/components/dashboard/WidgetBox.vue',
  'app/components/header/HeaderBar.vue',
  'app/components/header/HeaderPanels.vue',
  'app/components/header/HeaderToolbar.vue',
  'app/components/header/ScreenTabs.vue',
  'app/components/ui/ContextMenu.vue',
  'app/components/ui/PanelInfoMenu.vue',
  'app/components/widgets/PromptChat.vue',
  'app/components/workspace/WorkspaceRail.vue',
  'app/composables/ui-chrome/usePanelBehaviorMenuItems.ts'
]

/** All dot-joined leaf key paths in a nested message object. */
function leafKeys(obj: Json, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([k, v]) => {
    const path = prefix ? `${prefix}.${k}` : k
    return v && typeof v === 'object' && !Array.isArray(v)
      ? leafKeys(v as Json, path)
      : [path]
  })
}

/** Every string leaf (array items included) by dot path. */
function leafStrings(obj: unknown, prefix = '', out = new Map<string, string>()): Map<string, string> {
  if (typeof obj === 'string') out.set(prefix, obj)
  else if (Array.isArray(obj)) obj.forEach((v, i) => leafStrings(v, `${prefix}[${i}]`, out))
  else if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) leafStrings(v, prefix ? `${prefix}.${k}` : k, out)
  }
  return out
}

function messageTokens(message: string): string {
  return [...new Set(message.match(MESSAGE_TOKEN_RE) ?? [])].sort().join(' ')
}

function localeCodes(): string[] {
  return readdirSync(LOCALES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
}

function readJson(path: string): Json {
  return JSON.parse(readFileSync(path, 'utf-8')) as Json
}

function hasKey(obj: Json, key: string): boolean {
  let cursor: unknown = obj

  for (const segment of key.split('.')) {
    if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) {
      return false
    }

    if (!Object.prototype.hasOwnProperty.call(cursor, segment)) {
      return false
    }

    cursor = (cursor as Json)[segment]
  }

  return true
}

function walkSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    const stats = statSync(path)

    if (stats.isDirectory()) {
      return walkSourceFiles(path)
    }

    return path.endsWith('.vue') || path.endsWith('.ts') ? [path] : []
  })
}

function staticI18nKeys(): Map<string, string[]> {
  const refs = new Map<string, string[]>()

  for (const path of walkSourceFiles(APP_DIR)) {
    const source = readFileSync(path, 'utf-8')

    for (const match of source.matchAll(STATIC_I18N_CALL_RE)) {
      const key = match[2]!
      const file = relative(process.cwd(), path)
      refs.set(key, [...(refs.get(key) ?? []), file])
    }
  }

  return refs
}

describe('i18n locale parity', () => {
  const codes = localeCodes()
  const messagesByCode = Object.fromEntries(
    codes.map((code) => [code, mergeLocale(code) as Json])
  )
  const keysByCode = Object.fromEntries(
    codes.map((code) => [code, leafKeys(messagesByCode[code]!).sort()])
  )

  it('keeps every locale file declared in the manifest', () => {
    const declared = new Set<string>(LOCALE_NAMESPACES)

    for (const code of codes) {
      const namespaces = readdirSync(join(LOCALES_DIR, code))
        .filter((name) => name.endsWith('.json'))
        .map((name) => name.replace(/\.json$/, ''))
        .sort()

      expect(
        namespaces.filter((namespace) => !declared.has(namespace)),
        `${code} locale files missing from LOCALE_NAMESPACES`
      ).toEqual([])

      expect(
        LOCALE_NAMESPACES.filter((namespace) => !namespaces.includes(namespace)),
        `${code} manifest namespaces without locale files`
      ).toEqual([])
    }
  })

  it('wraps each locale file under its namespace root', () => {
    for (const code of codes) {
      for (const namespace of LOCALE_NAMESPACES) {
        const path = join(LOCALES_DIR, code, `${namespace}.json`)
        const chunk = readJson(path)
        const allowedRoots = new Set([
          namespace,
          ...(EXTRA_ROOT_KEYS_BY_NAMESPACE[namespace] ?? [])
        ])

        expect(
          Object.prototype.hasOwnProperty.call(chunk, namespace),
          `${code}/${namespace}.json must expose the "${namespace}" root key`
        ).toBe(true)

        expect(
          Object.keys(chunk).filter((key) => !allowedRoots.has(key)),
          `${code}/${namespace}.json has unexpected top-level keys`
        ).toEqual([])
      }
    }
  })

  it('keeps all locales in key parity with en', () => {
    const enKeys = keysByCode.en ?? []

    const enSet = new Set(enKeys)

    for (const code of codes.filter((locale) => locale !== 'en')) {
      const localeKeys = keysByCode[code]!
      const localeSet = new Set(localeKeys)
      if (STRICT_LOCALES.has(code)) {
        expect(
          enKeys.filter((key) => !localeSet.has(key)),
          `${code} is missing keys from en`
        ).toEqual([])
      }

      // Even a lagging locale must not keep a key en dropped: it would never render.
      expect(
        localeKeys.filter((key) => !enSet.has(key)),
        `${code} has keys missing from en`
      ).toEqual([])
    }
  })

  it('keeps every translation\'s placeholders and linked keys identical to en', () => {
    const enStrings = leafStrings(messagesByCode.en)

    for (const code of codes.filter((locale) => locale !== 'en')) {
      const mismatched = [...leafStrings(messagesByCode[code]).entries()]
        .filter(([path, message]) => {
          const source = enStrings.get(path)
          return source !== undefined && messageTokens(source) !== messageTokens(message)
        })
        .map(([path, message]) => `${path}: "${message}" vs en "${enStrings.get(path)}"`)

      expect(mismatched, `${code} changed placeholders`).toEqual([])
    }
  })

  it('resolves every static i18n key used by app source', () => {
    const refsByKey = staticI18nKeys()

    // Lagging locales resolve a missing key through the en fallback.
    for (const code of codes.filter((locale) => STRICT_LOCALES.has(locale))) {
      const messages = messagesByCode[code]!
      const missing = [...refsByKey.entries()]
        .filter(([key]) => !hasKey(messages, key))
        .map(([key, refs]) => `${key} <- ${refs[0]}`)
        .sort()

      expect(missing, `${code} is missing static app i18n keys`).toEqual([])
    }
  })

  it('uses global i18n scope for context menu labels', () => {
    for (const relativePath of GLOBAL_CONTEXT_MENU_I18N_FILES) {
      const path = join(process.cwd(), relativePath)

      expect(existsSync(path), `${relativePath} should exist`).toBe(true)
      expect(
        readFileSync(path, 'utf-8'),
        `${relativePath} should read menu labels from the global i18n scope`
      ).toMatch(/useI18n\(\s*\{\s*useScope:\s*['"]global['"]\s*\}\s*\)/)
    }
  })
})
