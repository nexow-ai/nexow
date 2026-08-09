#!/usr/bin/env node
/**
 * Regenerate the Public APIs directory connector data from the community
 * public-apis list (our fork: https://github.com/nexow-ai/public-apis).
 *
 *   bun scripts/generate-public-apis.mjs             # fetch the fork's README
 *   bun scripts/generate-public-apis.mjs <path|url>  # parse a local/remote README
 *
 * Keeps only entries a widget can actually call through ctx.data.http():
 * Auth column "No" (truly keyless — `apiKey`/`OAuth`/header-token rows are
 * dropped) AND HTTPS "Yes" (the open-HTTP proxy refuses plaintext http).
 *
 * Emits, deterministically (same input -> byte-identical output):
 *   app/assets/connections/public_apis_directory.json         machine-readable directory
 *   app/assets/connections/docs/public_apis/PUBLIC_APIS.md    venue brief + category index
 *   app/assets/connections/docs/public_apis/categories/*.md   one API table per category
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE_REPO = 'https://github.com/nexow-ai/public-apis'
const DEFAULT_URLS = [
  'https://raw.githubusercontent.com/nexow-ai/public-apis/master/README.md',
  'https://raw.githubusercontent.com/nexow-ai/public-apis/main/README.md'
]
const JSON_OUT = join(ROOT, 'app/assets/connections/public_apis_directory.json')
const DOCS_DIR = join(ROOT, 'app/assets/connections/docs/public_apis')

async function loadReadme() {
  const arg = process.argv[2]
  if (arg && !/^https?:/.test(arg)) return readFileSync(arg, 'utf8')
  const urls = arg ? [arg] : DEFAULT_URLS
  for (const url of urls) {
    const res = await fetch(url)
    if (res.ok) return await res.text()
  }
  throw new Error(`Could not fetch the README from: ${urls.join(', ')}`)
}

function slugify(name) {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** Strip backticks/whitespace from an Auth/HTTPS/CORS cell; drop stray trailing pipes
 *  (a handful of source rows carry a doubled column separator). */
function cleanCell(cell) {
  return cell.replace(/\|/g, ' ').replace(/`/g, '').trim()
}

const readme = await loadReadme()

// | [Name](url) | Description | Auth | HTTPS | CORS |
// The URL group tolerates the trailing-space typos present in a few source rows.
const ROW_RE = /^\|\s*\[([^\]]+)\]\(([^)]+)\)\s*\|\s*(.*?)\s*\|\s*(.*?)\s*\|\s*(.*?)\s*\|\s*(.*?)\s*\|?\s*$/

const apis = []
let category = null
let keyless = 0
let droppedHttp = 0
for (const line of readme.split('\n')) {
  const heading = /^### (.+?)\s*$/.exec(line)
  if (heading) {
    category = heading[1]
    continue
  }
  if (!category || !line.startsWith('| [')) continue
  const m = ROW_RE.exec(line)
  if (!m) continue
  const [, name, rawUrl, description, rawAuth, rawHttps, rawCors] = m
  if (cleanCell(rawAuth).toLowerCase() !== 'no') continue
  keyless++
  if (cleanCell(rawHttps).toLowerCase() !== 'yes') {
    droppedHttp++
    continue
  }
  const cors = cleanCell(rawCors).toLowerCase()
  apis.push({
    name: name.trim(),
    description: description.replace(/\\\|/g, '|').trim(),
    url: rawUrl.trim(),
    category: slugify(category),
    categoryName: category,
    cors: cors === 'yes' || cors === 'no' ? cors : 'unknown'
  })
}

if (apis.length < 500) {
  throw new Error(`Parsed only ${apis.length} keyless https APIs — the README format likely changed`)
}

const categories = []
for (const api of apis) {
  const last = categories[categories.length - 1]
  if (last?.id === api.category) last.count++
  else categories.push({ id: api.category, name: api.categoryName, count: 1 })
}

// --- public_apis_directory.json ---------------------------------------------
const directory = {
  source: SOURCE_REPO,
  criteria: { auth: 'none', https: true },
  count: apis.length,
  categories,
  apis: apis.map(({ categoryName, ...rest }) => rest)
}
writeFileSync(JSON_OUT, JSON.stringify(directory, null, 2) + '\n')

// --- docs -------------------------------------------------------------------
// Rebuild ONLY what this script owns. The categories tree is replaced wholesale, so
// a category that disappears upstream leaves no stale doc behind — but DOCS_DIR also
// holds HAND-AUTHORED files (POPULAR_ENDPOINTS.md, curated verified endpoints that
// PUBLIC_APIS.md points at), and the blanket recursive delete of DOCS_DIR itself that
// this replaces removed them silently on every regeneration.
rmSync(join(DOCS_DIR, 'categories'), { recursive: true, force: true })
mkdirSync(join(DOCS_DIR, 'categories'), { recursive: true })

const categoryFlow = categories.map((c) => `${c.id} (${c.count})`).join(' · ')
const brief = `# Public APIs — keyless directory

The community [public-apis](${SOURCE_REPO}) list filtered to the ${apis.length} APIs that need **no authentication** and speak **https** — the only kind a widget can call. Every one of them is reachable right now via \`ctx.data.http()\`; none needs a Connection credential.

## How to call one

- \`ctx.data.http({ url, as: 'json', cacheSeconds })\` — GET, https-only, keyless, size/time-capped, briefly cached. A non-2xx status is RETURNED (\`status\`), not thrown — render a real message for it.
- The links in the category tables are documentation/homepage pages, NOT endpoint URLs. Derive the real endpoint from what you know of the API; when unsure, say so in the widget instead of guessing wildly.
- Ignore the CORS column for fetching — requests go through the server proxy, so CORS never blocks a widget. It only matters for future browser-direct modes.
- This is a community-curated list: an entry can be stale, moved, or rate-limited. Handle failures gracefully and prefer a connected venue when one covers the same data.

## Start with the verified shortlist

\`public_apis/POPULAR_ENDPOINTS.md\` (in the doc index) carries the most-requested keyless APIs
with their REAL endpoints and response shapes — crypto prices, countries, ISS position, TV/books/art,
GitHub repos, test data — plus the dedicated-venue topics to prefer. Check it before deriving an
endpoint from a docs link, and verify anything else with probe_url.

## Categories

Each category has a reference doc at \`public_apis/categories/<slug>.md\` (all listed in the doc index) with the per-API table: name, description, docs link, CORS.

${categoryFlow}
`
writeFileSync(join(DOCS_DIR, 'PUBLIC_APIS.md'), brief)

const escapeCell = (s) => s.replace(/\|/g, '\\|')
for (const cat of categories) {
  const rows = apis.filter((a) => a.category === cat.id)
  const table = rows
    .map((a) => `| ${escapeCell(a.name)} | ${escapeCell(a.description)} | ${a.cors} | [docs](${a.url}) |`)
    .join('\n')
  const doc = `# ${cat.name} — keyless public APIs

${rows.length} authentication-free https APIs from the [public-apis directory](${SOURCE_REPO}). Call them with \`ctx.data.http()\`. The Docs links are documentation pages, not endpoints.

| API | Description | CORS | Docs |
|---|---|---|---|
${table}
`
  writeFileSync(join(DOCS_DIR, 'categories', `${cat.id}.md`), doc)
}

console.log(
  `public_apis: ${apis.length} keyless https APIs in ${categories.length} categories ` +
    `(${keyless} keyless total, ${droppedHttp} dropped as http-only)`
)
console.log(`brief: ${brief.length} chars (loadBrief cap is 3000)`)
