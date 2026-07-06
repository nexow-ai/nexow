// Shared metadata for the sign-in benefit list. Copy (titles/descriptions) lives
// in i18n under `account.benefits.items.<key>`; this holds only the visual bits:
// the icon, an accent colour (drives the glowing tiles), roadmap status, and which
// one is featured — Sync, the single benefit that actually ships today.
export type BenefitStatus = 'live' | 'soon'

export interface BenefitMeta {
  key: string
  icon: string
  accent: string
  status: BenefitStatus
  featured?: boolean
}

export const BENEFITS: BenefitMeta[] = [
  { key: 'sync', icon: 'i-lucide-refresh-cw', accent: '#22d3ee', status: 'live', featured: true },
  { key: 'credits', icon: 'i-lucide-sparkles', accent: '#b072ff', status: 'soon' },
  { key: 'community', icon: 'i-lucide-globe', accent: '#5b8cff', status: 'soon' },
  { key: 'marketplace', icon: 'i-lucide-store', accent: '#38bdf8', status: 'soon' },
  { key: 'server', icon: 'i-lucide-bot', accent: '#2dd4bf', status: 'soon' },
  { key: 'strategies', icon: 'i-lucide-radio-tower', accent: '#6d8bff', status: 'soon' },
  { key: 'rewards', icon: 'i-lucide-trophy', accent: '#f6c25a', status: 'soon' }
]
