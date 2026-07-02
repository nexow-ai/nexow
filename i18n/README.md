# Internationalization (i18n)

Nexow uses [@nuxtjs/i18n](https://i18n.nuxtjs.org/) (Vue I18n) for all user-facing copy. The app is a single-screen SPA with **no locale prefixes in URLs** — language is chosen in **Settings → General** and persisted in a cookie.

## How it works

```
i18n/locale-manifest.ts     ← namespace list + localeFiles() for nuxt.config
i18n/locales/en/*.json      ← source of truth (English, one file per namespace)
i18n/locales/es/*.json      ← translated copy (must mirror en/ keys)
        ↓
nuxt.config.ts              ← registers locales + browser detection
        ↓
@nuxtjs/i18n v10            ← lazy-loads active locale files; merges at runtime
        ↓
$t() / t() / <i18n-t>       ← components resolve strings at runtime
```

### Source locale

**`i18n/locales/en/`** is the canonical message catalog. Each JSON file holds one top-level namespace (`header.json` → `{ "header": { … } }`). Every new UI string is added to the matching namespace file in `en/` first. Other locale folders are translations of the same nested key tree — they must contain **exactly the same keys** (no more, no less).

The namespace list lives in **`i18n/locale-manifest.ts`** (`LOCALE_NAMESPACES`). Add a namespace there when introducing a new root key.

Keys use dot notation at runtime, e.g. `settings.general.language.title` (file: `settings.json`).

### Runtime configuration

Configured in `nuxt.config.ts`:

| Option | Value | Purpose |
|--------|-------|---------|
| `langDir` | `locales` | Directory under `i18n/` containing locale folders |
| `strategy` | `no_prefix` | No `/en/` or `/es/` route segments |
| `defaultLocale` | `en` | Fallback when a key is missing |
| `detectBrowserLanguage.useCookie` | `true` | Remember the user's choice |
| `detectBrowserLanguage.cookieKey` | `nexow-locale` | Cookie name |

Each locale entry maps a BCP 47 code to multiple namespace files (merged at load time):

```ts
import { localeFiles } from './i18n/locale-manifest'

{ code: 'en', name: 'English', files: localeFiles('en') },
{ code: 'es', name: 'Español', files: localeFiles('es') }
```

**Lazy loading:** @nuxtjs/i18n v10 always dynamically imports locale files — only the active language at startup, others when the user switches. There is no `lazy: true` option (removed in v10). Multiple `files` for one locale are loaded in parallel and shallow-merged.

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
<i18n-t keypath="settings.appearance.editingTheme" tag="span">
  <template #theme>
    <span class="font-medium">{{ activeKey }}</span>
  </template>
</i18n-t>
```

Some modules expose **i18n key constants** (e.g. connector capability labels) so the UI resolves them with `$t(key)` — the JSON values stay in locale files, not in TypeScript.

### Language switcher

`SettingsGeneral.vue` binds `USelect` to `setLocale()`. Options come from `locales` in `nuxt.config.ts` (`name` is shown in the dropdown, `code` is stored).

### CI guard

`test/i18n/locale-parity.test.ts` uses `mergeLocale()` to shallow-merge all namespace files per locale, then compares leaf keys between `en` and every other locale. A key added to one locale but not another fails CI instead of showing a raw key path in the UI.

When adding a locale, extend that test to call `mergeLocale('{code}')` and assert parity against `en`.

---

## Adding or changing strings

1. Add or edit the key in the matching namespace file under **`i18n/locales/en/`** (e.g. `connectors.json` for `connectors.*` keys).
2. Mirror the same key path in **every other locale folder** (translate the value, keep the key).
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
2. Register in `nuxt.config.ts`:

   ```ts
   { code: 'fr', name: 'Français', files: localeFiles('fr') }
   ```

   For RTL languages (Arabic, Urdu), also set `dir: 'rtl'` on the locale entry.

3. Extend `locale-parity.test.ts` to merge and compare the new locale against `en`.
4. Smoke-test in **Settings → General** and spot-check layouts (RTL, long strings, `{placeholders}`).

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
| `zh` | Chinese (Mandarin) | 中文 | `zh/` | Planned |
| `hi` | Hindi | हिन्दी | `hi/` | Planned |
| `es` | Spanish | Español | `es/` | Done |
| `fr` | French | Français | `fr/` | Planned |
| `ar` | Arabic | العربية | `ar/` | Planned (RTL) |
| `bn` | Bengali | বাংলা | `bn/` | Planned |
| `pt` | Portuguese | Português | `pt/` | Planned |
| `ru` | Russian | Русский | `ru/` | Planned |
| `ur` | Urdu | اردو | `ur/` | Planned (RTL) |
| `id` | Indonesian | Bahasa Indonesia | `id/` | Planned |
| `de` | German | Deutsch | `de/` | Planned |
| `ja` | Japanese | 日本語 | `ja/` | Planned |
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
| `en`, `es` | `en`, `es` | `en` ↔ `es` |

All Tier 1 / Tier 2 folders above are **planned for automatic translation from `i18n/locales/en/` before release**; only English and Spanish exist in the repo today.
