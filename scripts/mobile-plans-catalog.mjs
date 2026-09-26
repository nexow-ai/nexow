// Emit the mobile app's plan catalog (nexow-mobile lib/src/features/billing/
// plans_data.dart) from the billing source of truth — app/billing/plans.ts for
// the prices and the DERIVED monthly credit grants, app/components/account/
// plans.ts for the card structure, i18n/locales/{en,es}/account.json for the
// copy — so the Plans screen on the phone quotes exactly what the web quotes.
//
//   node scripts/mobile-plans-catalog.mjs > ../nexow-mobile/lib/src/features/billing/plans_data.dart
//   (cd ../nexow-mobile && dart format lib/src/features/billing/plans_data.dart)

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createJiti } from 'jiti'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = createJiti(import.meta.url, { alias: { '~': join(root, 'app') } })
const billing = await jiti.import(join(root, 'app/billing/plans.ts'))
const pricing = await jiti.import(join(root, 'app/billing/pricing.ts'))
const cards = await jiti.import(join(root, 'app/components/account/plans.ts'))

const locales = ['en', 'es']
const copy = Object.fromEntries(
  locales.map((l) => [l, JSON.parse(readFileSync(join(root, `i18n/locales/${l}/account.json`), 'utf8')).account.plans])
)
const q = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\$/g, '\\$')}'`

const plans = cards.buildPlans(pricing.DEFAULT_CREDIT_MARGIN_PCT)
const lines = [
  "// GENERATED from nexow's app/billing/plans.ts, app/components/account/plans.ts",
  '// and i18n/locales/*/account.json by scripts/mobile-plans-catalog.mjs.',
  '// Regenerate rather than edit; plans_screen.dart reads it.',
  '//',
  '// Regenerate from the nexow repo root:',
  '//   node scripts/mobile-plans-catalog.mjs > ../nexow-mobile/lib/src/features/billing/plans_data.dart',
  '//   dart format lib/src/features/billing/plans_data.dart',
  '',
  "import 'plans.dart';",
  '',
  '/// Months paid on a yearly plan — two free against twelve monthly.',
  `const yearlyMonthsPaid = ${billing.YEARLY_MONTHS_PAID};`,
  `const signupBonusCredits = ${billing.SIGNUP_BONUS_CREDITS};`,
  `const partnerContact = ${q(cards.PARTNER_CONTACT)};`,
  '',
  '/// The four cards, in order, with the credit grants derived at the',
  '/// deployment\'s default margin — the amount the invoice actually grants.',
  'const planData = <PlanDef>['
]
for (const p of plans) {
  const stats = p.stats.map((s) => `PlanStat(${q(s.labelKey)}, ${q(s.value)})`).join(', ')
  lines.push('  PlanDef(')
  lines.push(`    key: ${q(p.key)},`)
  lines.push(`    accent: ${q(p.accent)},`)
  lines.push(`    monthlyUsd: ${p.monthly == null ? 'null' : p.monthly},`)
  lines.push(`    cta: ${q(p.cta)},`)
  if (p.featured) lines.push('    featured: true,')
  if (p.inherits) lines.push(`    inherits: ${q(p.inherits)},`)
  lines.push(`    stats: [${stats}],`)
  lines.push(`    features: [${p.features.map(q).join(', ')}],`)
  lines.push('  ),')
}
lines.push('];')
lines.push('')
lines.push('/// Names, taglines, calls to action and feature lines per locale —')
lines.push('/// `account.plans.items.<key>` and `account.plans.stats`.')
lines.push('const planCopyData = <String, Map<String, PlanCopy>>{')
for (const l of locales) {
  lines.push(`  ${q(l)}: {`)
  for (const p of plans) {
    const c = copy[l].items[p.key]
    const features = Object.entries(c.features).map(([k, v]) => `${q(k)}: ${q(v)}`).join(', ')
    lines.push(`    ${q(p.key)}: PlanCopy(${q(c.name)}, ${q(c.tagline)}, ${q(c.cta)}, {${features}}),`)
  }
  lines.push('  },')
}
lines.push('};')
lines.push('')
lines.push('const planStatLabelData = <String, Map<String, String>>{')
for (const l of locales) {
  lines.push(`  ${q(l)}: {${Object.entries(copy[l].stats).map(([k, v]) => `${q(k)}: ${q(v)}`).join(', ')}},`)
}
lines.push('};')
process.stdout.write(lines.join('\n') + '\n')
