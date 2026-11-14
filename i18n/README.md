# Internationalization (i18n)

Nexow uses [@nuxtjs/i18n](https://i18n.nuxtjs.org/) (Vue I18n) for all user-facing copy. The app is a single-screen SPA with **no locale prefixes in URLs** — language is chosen in **Settings → General** and persisted in a cookie.

## How it works

```
i18n/locale-manifest.ts     ← namespace list, APP_LOCALES, BUNDLED_LOCALE, localeFiles()
i18n/locales/en/*.json      ← source of truth (English, one file per namespace)
i18n/locales/es/*.json      ← translated copy (must mirror en/ keys exactly)
i18n/locales/{pt,fr,de,zh,ja}/*.json ← machine translations (may lag en/; never extra keys)
i18n/i18n.config.ts         ← vue-i18n runtime options (fallbackLocale: 'en')
        ↓
nuxt.config.ts              ← registers locales + browser detection
        ↓
@nuxtjs/i18n v10            ← compiles en/ into the build
modules/remote-locales      ← every other locale → /i18n/<code>.<hash>.json, downloaded
                              on the first switch to it (i18n:beforeLocaleSwitch)
        ↓
$t() / t() / <i18n-t>       ← components resolve strings at runtime
```

### Source locale

**`i18n/locales/en/`** is the canonical message catalog. Each JSON file holds one top-level namespace (`header.json` → `{ "header": { … } }`). Every new UI string is added to the matching namespace file in `en/` first. Other locale folders are translations of the same nested key tree. There are two classes:

- **Strict** (`en`, `es`): exactly the same keys, no more and no less. A new string lands in both in the same change.
- **Lagging** (`pt`, `fr`, `de`, `zh`, `ja`): machine translations that may be missing keys added after they were generated. A missing key renders the English string through `fallbackLocale: 'en'` (`i18n/i18n.config.ts`; @nuxtjs/i18n defaults it to `false`, which would show the raw key path). They must never carry a key `en/` doesn't have, and never change a `{placeholder}` or `@:linked` key.

The namespace list lives in **`i18n/locale-manifest.ts`** (`LOCALE_NAMESPACES`). Add a namespace there when introducing a new root key.

Keys use dot notation at runtime, e.g. `settings.general.language.title` (file: `settings.json`).

### Runtime configuration

Configured in `nuxt.config.ts`:

| Option | Value | Purpose |
|--------|-------|---------|
| `langDir` | `locales` | Directory under `i18n/` containing locale folders |
| `strategy` | `no_prefix` | No `/en/` or `/es/` route segments |
| `defaultLocale` | `en` | Initial locale before detection |
| `fallbackLocale` (in `i18n/i18n.config.ts`) | `en` | Renders English for a key a lagging locale lacks |
| `detectBrowserLanguage.useCookie` | `true` | Remember the user's choice |
| `detectBrowserLanguage.cookieKey` | `nexow-locale` | Cookie name |

Only `BUNDLED_LOCALE` (`en`) is compiled into the build. Every other locale is listed with an empty placeholder file (`i18n/locales/remote.json`; the module requires one) so detection, the cookie and the pickers know it:

```ts
locales: APP_LOCALES.map(l => ({
  code: l.code,
  name: l.name,
  files: l.code === BUNDLED_LOCALE ? localeFiles(l.code) : ['remote.json']
}))
```

**Why not bundle them all:** @nuxtjs/i18n precompiles every bundled locale into the client, SSR and Nitro bundles. With seven bundled locales the Nitro step of `nuxt build` ran out of a 12 GB heap, and the CI deploy went from ~10 to ~85 minutes.

**Downloaded locales:** `modules/remote-locales` merges `i18n/locales/<code>/*.json` into one content-hashed file per locale, served from `/i18n/` (immutable cache; the service worker caches it cache-first for offline use). Its plugin downloads the file in `i18n:beforeLocaleSwitch`, which the module awaits before any switch, the initial one from the cookie included. The messages are compiled at runtime by vue-i18n's message compiler. On the server (SSR'd public pages) a downloaded locale renders through the English fallback.

### Using strings in code

**Templates** — `$t('key.path')`:

```vue
<div>{{ $t('settings.title') }}</div>
<UButton :aria-label="$t('settings.close')" />
```

**Script** — `useI18n()`:

```ts
const { t, locale, locales, setLocale } = useI18n()
const label = t('settings.appearance.light')
```

**Interpolation** — `{placeholder}` in JSON, values passed as the second argument:

```json
"remove": "Remove {name}"
```

```vue
{{ $t('screens.remove', { name: screenName }) }}
```

**Rich text / embedded markup** — `<i18n-t>` with named slots:

```vue
<i18n-t keypath="themes.editor.editingTheme" tag="span">
  <template #theme>
    <span class="font-medium">{{ activeKey }}</span>
  </template>
</i18n-t>
```

Some modules expose **i18n key constants** (e.g. connector capability labels) so the UI resolves them with `$t(key)` — the JSON values stay in locale files, not in TypeScript.

### Language switcher

`SettingsGeneral.vue`, the onboarding setup and `account/LanguagePrompt.vue` switch through `useLocalePreference().choose()`, which also stores the choice on the account (`public.user_preferences.locale`, 0216) so it follows the account to every device. An account with no stored choice is asked once, at its next sign-in, by `LanguagePrompt.vue`. Options come from `APP_LOCALES` (`name` is shown, `code` is stored).

### CI guard

`test/i18n/locale-parity.test.ts` uses `mergeLocale()` to shallow-merge all namespace files for every folder under `i18n/locales/`, then:

- requires exact key parity with `en` for the strict locales (`STRICT_LOCALES`);
- rejects keys `en` doesn't have in any locale;
- requires every translated string to keep the same `{placeholders}` and `@:linked` keys as its English source;
- resolves every static `t('…')` key in app source against the strict locales.

A new locale folder is picked up automatically; add it to `STRICT_LOCALES` only if it will be kept in lockstep with `en`.

---

## Adding or changing strings

1. Add or edit the key in the matching namespace file under **`i18n/locales/en/`** (e.g. `connectors.json` for `connectors.*` keys).
2. Mirror the same key path in **`es/`** (translate the value, keep the key). Adding it to the lagging locales too is welcome but not required; until then they show the English string.
3. Reference the key in Vue/TS via `$t()` / `t()` / `<i18n-t>`.
4. Run tests — parity checks catch drift immediately.

Do not hard-code user-visible English in components; if copy is not in `en/` yet, it is not i18n-ready.

## Adding a new namespace

1. Add the name to `LOCALE_NAMESPACES` in **`i18n/locale-manifest.ts`**.
2. Create `{namespace}.json` in **`i18n/locales/en/`** and every other locale folder.
3. No `$t()` path changes needed if the root key matches the filename.

---

## Adding a new locale

1. Copy `i18n/locales/en/` → `i18n/locales/{code}/` and translate all values (keep keys identical).
2. Add it to `APP_LOCALES` in `i18n/locale-manifest.ts`. It is downloaded on demand, so it costs the build nothing.

   For RTL languages (Arabic, Urdu), also set `dir: 'rtl'` on the locale entry in `nuxt.config.ts`.

3. `locale-parity.test.ts` picks the folder up automatically (as a lagging locale).
4. Add the language to the boot splash copy in `app/spa-loading-template.html` (`COPY`, `STATUS_TEXT`, `STATUS_LINES`; it runs before i18n exists) and to `app/utils/ui/localeTags.ts` (BCP-47 tag for speech).
5. Smoke-test in **Settings → General** and spot-check layouts (RTL, long strings, `{placeholders}`).

---

## Release translation plan

At platform release, **translate automatically from `i18n/locales/en/`** into the locales below, then run a human review pass on settings, errors, and legal/privacy copy.

### Workflow

1. **Freeze** `i18n/locales/en/` for the release branch (no new keys during bulk translation).
2. **Batch-translate** each target locale from `en/` (machine translation or LLM batch job). Preserve:
   - JSON structure and key names unchanged
   - `{placeholders}` exactly as in English (`{name}`, `{count}`, …)
   - Product terms that should stay Latin (`Nexow`, `Anthropic`, `IndexedDB`, API key prefixes)
3. **Write** `i18n/locales/{code}/*.json` for each language.
4. **Register** every locale in `nuxt.config.ts` via `localeFiles('{code}')`.
5. **Extend** `locale-parity.test.ts` to cover all locale folders.
6. **Review** Tier 1 locales manually; spot-check Tier 2.
7. **Verify** RTL locales (`ar`, `ur`) in the UI.

Suggested automation shape (adapt to your tooling):

```bash
# Pseudocode — replace with your MT/LLM pipeline
for code in zh hi fr ar bn pt ru ur id de ja tr vi ko …; do
  translate-locale --source i18n/locales/en --target "i18n/locales/${code}" --lang "$code"
done
bun run test:ci   # parity + unit tests must pass
```

### Target languages

Prioritized by **total speakers** (native + second language), the set most platforms ship first.  
**Done** = locale file exists today.

#### Tier 1 — ship at launch (top ~15)

| Code | Language | Native name | Folder | Status |
|------|----------|-------------|--------|--------|
| `en` | English | English | `en/` | Done (source) |
| `zh` | Chinese (Mandarin) | 中文 | `zh/` | Done (machine-translated) |
| `hi` | Hindi | हिन्दी | `hi/` | Planned |
| `es` | Spanish | Español | `es/` | Done |
| `fr` | French | Français | `fr/` | Done (machine-translated) |
| `ar` | Arabic | العربية | `ar/` | Planned (RTL) |
| `bn` | Bengali | বাংলা | `bn/` | Planned |
| `pt` | Portuguese | Português | `pt/` | Done (machine-translated) |
| `ru` | Russian | Русский | `ru/` | Planned |
| `ur` | Urdu | اردو | `ur/` | Planned (RTL) |
| `id` | Indonesian | Bahasa Indonesia | `id/` | Planned |
| `de` | German | Deutsch | `de/` | Done (machine-translated) |
| `ja` | Japanese | 日本語 | `ja/` | Done (machine-translated) |
| `sw` | Swahili | Kiswahili | `sw/` | Planned |
| `vi` | Vietnamese | Tiếng Việt | `vi/` | Planned |

#### Tier 2 — next wave (~10)

| Code | Language | Native name | Folder | Status |
|------|----------|-------------|--------|--------|
| `tr` | Turkish | Türkçe | `tr/` | Planned |
| `ta` | Tamil | தமிழ் | `ta/` | Planned |
| `te` | Telugu | తెలుగు | `te/` | Planned |
| `mr` | Marathi | मराठी | `mr/` | Planned |
| `ko` | Korean | 한국어 | `ko/` | Planned |
| `it` | Italian | Italiano | `it/` | Planned |
| `th` | Thai | ไทย | `th/` | Planned |
| `pl` | Polish | Polski | `pl/` | Planned |
| `uk` | Ukrainian | Українська | `uk/` | Planned |
| `nl` | Dutch | Nederlands | `nl/` | Planned |

#### Tier 3 — optional expansion

| Code | Language | Native name | Folder |
|------|----------|-------------|--------|
| `fa` | Persian | فارسی | `fa/` |
| `ms` | Malay | Bahasa Melayu | `ms/` |
| `pa` | Punjabi | ਪੰਜਾਬੀ | `pa/` |
| `ro` | Romanian | Română | `ro/` |
| `el` | Greek | Ελληνικά | `el/` |
| `cs` | Czech | Čeština | `cs/` |
| `sv` | Swedish | Svenska | `sv/` |
| `hu` | Hungarian | Magyar | `hu/` |
| `he` | Hebrew | עברית | `he/` |

Use simple ISO 639-1 codes unless a regional variant is required (e.g. `pt-BR` vs `pt-PT` — pick one default at launch, split later if needed).

### Translation notes for automation

- **Tone**: concise UI copy, not marketing prose. Match English brevity (buttons, labels, hints).
- **Placeholders**: never translate `{name}`, `{count}`, `{theme}`, etc.
- **Quotes**: English uses curly quotes in some strings (`"…"`); other languages may use « », 「」, or guillemets — that is fine.
- **Glossary** (keep consistent across locales): *workspace*, *screen*, *widget*, *dashboard*, *connector*, *link*.
- **Do not translate**: `Nexow`, `Anthropic`, `Claude`, `IndexedDB`, `sk-ant-…`, keyboard shortcut names where they are literal keys.

---

## Current status

| Locales live | Locales registered | Parity test |
|--------------|-------------------|-------------|
| `en`, `es`, `pt`, `fr`, `de`, `zh`, `ja` | all seven | strict `en` ↔ `es`; lagging `pt`, `fr`, `de`, `zh`, `ja` |

`pt` (Brazilian, "você"), `fr` ("vous"), `de` ("du"), `zh` (Simplified) and `ja` (です/ます) were machine-translated from `en/` on 2026-11-12 and still need a native-speaker review pass. The remaining Tier 1 / Tier 2 languages are planned.
