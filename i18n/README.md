# Internationalization (i18n)

Nexow uses [@nuxtjs/i18n](https://i18n.nuxtjs.org/) (Vue I18n) for all user-facing copy. The app is a single-screen SPA with **no locale prefixes in URLs** — language is chosen in **Settings → General** and persisted in a cookie.

## How it works

```
i18n/locales/en.json   ← source of truth (English)
i18n/locales/es.json   ← translated copy (must mirror en.json keys)
        ↓
nuxt.config.ts         ← registers locales + browser detection
        ↓
$t() / t() / <i18n-t>  ← components resolve strings at runtime
```

### Source locale

**`i18n/locales/en.json`** is the canonical message catalog. Every new UI string is added here first. Other locale files are translations of the same nested key tree — they must contain **exactly the same keys** (no more, no less).

Keys are grouped by feature area (`header`, `settings`, `connectors`, `widgets`, …) and use dot notation at runtime, e.g. `settings.general.language.title`.

### Runtime configuration

Configured in `nuxt.config.ts`:

| Option | Value | Purpose |
|--------|-------|---------|
| `strategy` | `no_prefix` | No `/en/` or `/es/` route segments |
| `defaultLocale` | `en` | Fallback when a key is missing |
| `detectBrowserLanguage.useCookie` | `true` | Remember the user's choice |
| `detectBrowserLanguage.cookieKey` | `nexow-locale` | Cookie name |

Each locale entry maps a BCP 47 code to a JSON file:

```ts
{ code: 'en', name: 'English', file: 'en.json' },
{ code: 'es', name: 'Español', file: 'es.json' }
```

Locale files live in `i18n/locales/` (Nuxt i18n default layout).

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

`test/i18n/locale-parity.test.ts` compares leaf keys between `en.json` and every other locale file. A key added to one file but not another fails CI instead of showing a raw key path in the UI.

When adding a locale, extend that test to import the new JSON and assert parity against `en`.

---

## Adding or changing strings

1. Add or edit the key in **`i18n/locales/en.json`** only.
2. Mirror the same key path in **every other locale file** (translate the value, keep the key).
3. Reference the key in Vue/TS via `$t()` / `t()` / `<i18n-t>`.
4. Run tests — parity checks catch drift immediately.

Do not hard-code user-visible English in components; if copy is not in `en.json` yet, it is not i18n-ready.

---

## Adding a new locale

1. Copy `en.json` → `i18n/locales/{code}.json` and translate all values (keep keys identical).
2. Register in `nuxt.config.ts`:

   ```ts
   { code: 'fr', name: 'Français', file: 'fr.json' }
   ```

   For RTL languages (Arabic, Urdu), also set `dir: 'rtl'` on the locale entry.

3. Add the locale to `test/i18n/locale-parity.test.ts`.
4. Smoke-test in **Settings → General** and spot-check layouts (RTL, long strings, `{placeholders}`).

---

## Release translation plan

At platform release, **translate automatically from `en.json`** into the locales below, then run a human review pass on settings, errors, and legal/privacy copy.

### Workflow

1. **Freeze** `en.json` for the release branch (no new keys during bulk translation).
2. **Batch-translate** each target file from `en.json` (machine translation or LLM batch job). Preserve:
   - JSON structure and key names unchanged
   - `{placeholders}` exactly as in English (`{name}`, `{count}`, …)
   - Product terms that should stay Latin (`Nexow`, `Anthropic`, `IndexedDB`, API key prefixes)
3. **Write** `i18n/locales/{code}.json` for each language.
4. **Register** every locale in `nuxt.config.ts`.
5. **Extend** `locale-parity.test.ts` to cover all locale files.
6. **Review** Tier 1 locales manually; spot-check Tier 2.
7. **Verify** RTL locales (`ar`, `ur`) in the UI.

Suggested automation shape (adapt to your tooling):

```bash
# Pseudocode — replace with your MT/LLM pipeline
for code in zh hi fr ar bn pt ru ur id de ja tr vi ko …; do
  translate-locale --source i18n/locales/en.json --target "i18n/locales/${code}.json" --lang "$code"
done
bun run test:ci   # parity + unit tests must pass
```

### Target languages

Prioritized by **total speakers** (native + second language), the set most platforms ship first.  
**Done** = locale file exists today.

#### Tier 1 — ship at launch (top ~15)

| Code | Language | Native name | File | Status |
|------|----------|-------------|------|--------|
| `en` | English | English | `en.json` | Done (source) |
| `zh` | Chinese (Mandarin) | 中文 | `zh.json` | Planned |
| `hi` | Hindi | हिन्दी | `hi.json` | Planned |
| `es` | Spanish | Español | `es.json` | Done |
| `fr` | French | Français | `fr.json` | Planned |
| `ar` | Arabic | العربية | `ar.json` | Planned (RTL) |
| `bn` | Bengali | বাংলা | `bn.json` | Planned |
| `pt` | Portuguese | Português | `pt.json` | Planned |
| `ru` | Russian | Русский | `ru.json` | Planned |
| `ur` | Urdu | اردو | `ur.json` | Planned (RTL) |
| `id` | Indonesian | Bahasa Indonesia | `id.json` | Planned |
| `de` | German | Deutsch | `de.json` | Planned |
| `ja` | Japanese | 日本語 | `ja.json` | Planned |
| `sw` | Swahili | Kiswahili | `sw.json` | Planned |
| `vi` | Vietnamese | Tiếng Việt | `vi.json` | Planned |

#### Tier 2 — next wave (~10)

| Code | Language | Native name | File | Status |
|------|----------|-------------|------|--------|
| `tr` | Turkish | Türkçe | `tr.json` | Planned |
| `ta` | Tamil | தமிழ் | `ta.json` | Planned |
| `te` | Telugu | తెలుగు | `te.json` | Planned |
| `mr` | Marathi | मराठी | `mr.json` | Planned |
| `ko` | Korean | 한국어 | `ko.json` | Planned |
| `it` | Italian | Italiano | `it.json` | Planned |
| `th` | Thai | ไทย | `th.json` | Planned |
| `pl` | Polish | Polski | `pl.json` | Planned |
| `uk` | Ukrainian | Українська | `uk.json` | Planned |
| `nl` | Dutch | Nederlands | `nl.json` | Planned |

#### Tier 3 — optional expansion

| Code | Language | Native name | File |
|------|----------|-------------|------|
| `fa` | Persian | فارسی | `fa.json` |
| `ms` | Malay | Bahasa Melayu | `ms.json` |
| `pa` | Punjabi | ਪੰਜਾਬੀ | `pa.json` |
| `ro` | Romanian | Română | `ro.json` |
| `el` | Greek | Ελληνικά | `el.json` |
| `cs` | Czech | Čeština | `cs.json` |
| `sv` | Swedish | Svenska | `sv.json` |
| `hu` | Hungarian | Magyar | `hu.json` |
| `he` | Hebrew | עברית | `he.json` |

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

All Tier 1 / Tier 2 files above are **planned for automatic translation from `en.json` before release**; only English and Spanish exist in the repo today.
