// Emit the mobile app's reputation catalog (nexow-mobile lib/src/features/
// reputation/reputation_data.dart) from the one source of truth: the badge
// definitions, thresholds and rewards in app/utils/reputation.ts, and the badge
// copy in i18n/locales/{en,es}/account.json. The phone computes the same score
// with the same engine, so this is what keeps the two walls from drifting.
//
//   node scripts/mobile-reputation-catalog.mjs > ../nexow-mobile/lib/src/features/reputation/reputation_data.dart
//   (cd ../nexow-mobile && dart format lib/src/features/reputation/reputation_data.dart)

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createJiti } from 'jiti'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = createJiti(import.meta.url, { alias: { '~': join(root, 'app') } })
const rep = await jiti.import(join(root, 'app/utils/reputation.ts'))

const locales = ['en', 'es']
const copy = Object.fromEntries(
  locales.map((l) => [l, JSON.parse(readFileSync(join(root, `i18n/locales/${l}/account.json`), 'utf8')).account.reputation])
)

const q = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\$/g, '\\$')}'`
/** 'i-lucide-square-pen' → 'squarePen', the lucide_icons_flutter identifier. */
const icon = (s) => s.replace(/^i-lucide-/, '').replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase())

const lines = [
  "// GENERATED from nexow's app/utils/reputation.ts and i18n/locales/*/account.json",
  '// by scripts/mobile-reputation-catalog.mjs. Regenerate rather than edit;',
  '// reputation.dart is the engine that reads it.',
  '//',
  '// Regenerate from the nexow repo root:',
  '//   node scripts/mobile-reputation-catalog.mjs > ../nexow-mobile/lib/src/features/reputation/reputation_data.dart',
  '//   dart format lib/src/features/reputation/reputation_data.dart',
  '',
  "import 'package:lucide_icons_flutter/lucide_icons.dart';",
  '',
  "import 'reputation.dart';",
  ''
]

lines.push('/// Bronze / silver / gold credits for a regular tiered badge.')
lines.push(`const tierRewardCredits = [${rep.TIER_REWARD_CREDITS.join(', ')}];`)
lines.push(`const rareRewardCredits = ${rep.RARE_REWARD_CREDITS};`)
lines.push(`const legendaryRewardCredits = ${rep.LEGENDARY_REWARD_CREDITS};`)
lines.push('')
lines.push('const reputationLevelData = <ReputationLevel>[')
for (const l of rep.REPUTATION_LEVELS) lines.push(`  ReputationLevel(${q(l.id)}, ${l.min}),`)
lines.push('];')
lines.push('')
lines.push('const achievementData = <BadgeDef>[')
for (const a of rep.ACHIEVEMENTS) {
  const rewards = a.rewards ? `, rewards: [${a.rewards.join(', ')}]` : ''
  lines.push(`  BadgeDef.tiered(${q(a.id)}, LucideIcons.${icon(a.icon)}, ${q(a.stat)}, [${a.tiers.join(', ')}]${rewards}),`)
}
lines.push('];')
lines.push('')
lines.push('const rareData = <BadgeDef>[')
for (const m of rep.RARE_ACHIEVEMENTS) {
  const reward = m.reward ? `, reward: ${m.reward}` : ''
  lines.push(`  BadgeDef.rare(${q(m.id)}, LucideIcons.${icon(m.icon)}, ${q(m.stat)}, ${m.threshold}${reward}),`)
}
lines.push('];')
lines.push('')
lines.push('const legendaryData = <BadgeDef>[')
for (const m of rep.LEGENDARY_ACHIEVEMENTS) {
  const reward = m.reward ? `, reward: ${m.reward}` : ''
  lines.push(`  BadgeDef.legendary(${q(m.id)}, LucideIcons.${icon(m.icon)}, ${q(m.stat)}, ${m.threshold}${reward}),`)
}
lines.push('];')
lines.push('')
lines.push('/// What each badge is called and means, per locale — the web\'s')
lines.push('/// `account.reputation.achievements.<id>.{title,desc,how}`.')
lines.push('const badgeCopyData = <String, Map<String, BadgeCopy>>{')
for (const l of locales) {
  lines.push(`  ${q(l)}: {`)
  for (const [id, c] of Object.entries(copy[l].achievements)) {
    lines.push(`    ${q(id)}: BadgeCopy(${q(c.title)}, ${q(c.desc)}, ${q(c.how ?? '')}),`)
  }
  lines.push('  },')
}
lines.push('};')
lines.push('')
lines.push('/// Level names per locale — `account.reputation.level.<id>`.')
lines.push('const levelNameData = <String, Map<String, String>>{')
for (const l of locales) {
  lines.push(`  ${q(l)}: {${Object.entries(copy[l].level).map(([k, v]) => `${q(k)}: ${q(v)}`).join(', ')}},`)
}
lines.push('};')
process.stdout.write(lines.join('\n') + '\n')
