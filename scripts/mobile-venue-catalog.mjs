// Emit the mobile app's venue catalog (nexow-mobile lib/src/features/connections/
// venue_catalog_data.dart) from connections_venues.json: every venue whose status
// is `available`, with what its connect form collects. The phone connects a venue
// with the same fields, environments and API-key link the web's VenueDetail shows,
// and this is what keeps the two from drifting.
//
//   node scripts/mobile-venue-catalog.mjs > ../nexow-mobile/lib/src/features/connections/venue_catalog_data.dart
//   (cd ../nexow-mobile && dart format lib/src/features/connections/venue_catalog_data.dart)

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const raw = JSON.parse(readFileSync(join(root, 'app/assets/connections/connections_venues.json'), 'utf8'))
const venues = (raw.venues ?? raw).filter((v) => v.status === 'available')

const q = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\$/g, '\\$')}'`

const lines = [
  "// GENERATED from nexow's app/assets/connections/connections_venues.json —",
  '// the venues whose catalog status is `available`, with what their connect',
  '// form collects. Regenerate rather than edit; venue_catalog.dart reads it.',
  '//',
  '// Regenerate from the nexow repo root:',
  '//   node scripts/mobile-venue-catalog.mjs > ../nexow-mobile/lib/src/features/connections/venue_catalog_data.dart',
  '//   dart format lib/src/features/connections/venue_catalog_data.dart',
  '',
  "import 'venue_catalog.dart';",
  '',
  'const connectableVenueData = <VenueSpec>['
]

for (const x of venues) {
  const fields = (x.auth.fields ?? []).map((f) => {
    const parts = [`key: ${q(f.key)}`, `label: ${q(f.label)}`]
    if (f.type && f.type !== 'text') parts.push(`type: VenueFieldType.${f.type}`)
    if (f.placeholder) parts.push(`placeholder: ${q(f.placeholder)}`)
    if (f.optional) parts.push('optional: true')
    if (f.value) parts.push(`initialValue: ${q(f.value)}`)
    if (f.options) parts.push(`options: [${f.options.map((o) => `VenueOption(${q(o.value)}, ${q(o.label)})`).join(', ')}]`)
    return `      VenueField(${parts.join(', ')}),`
  })
  const envs = (x.auth.environments ?? []).map((e) => `VenueEnvironment(${q(e.value)}, ${q(e.label)})`)
  lines.push('  VenueSpec(')
  lines.push(`    id: ${q(x.id)},`)
  lines.push(`    name: ${q(x.name)},`)
  lines.push(`    kind: VenueKind.${x.kind ?? 'market'},`)
  lines.push(`    type: ${q(x.venue_type)},`)
  if (fields.length) lines.push('    fields: [', ...fields, '    ],')
  if (envs.length) lines.push(`    environments: [${envs.join(', ')}],`)
  if (x.auth.multiAccount) lines.push('    multiAccount: true,')
  if (x.links?.apiKey?.url) lines.push(`    apiKeyUrl: ${q(x.links.apiKey.url)},`)
  if (x.links?.apiKey?.label) lines.push(`    apiKeyLabel: ${q(x.links.apiKey.label)},`)
  if (x.links?.website?.url) lines.push(`    websiteUrl: ${q(x.links.website.url)},`)
  lines.push('  ),')
}
lines.push('];')
process.stdout.write(lines.join('\n') + '\n')
