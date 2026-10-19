// Shared metadata for the sign-in benefit list. Copy (titles/descriptions) lives
// in i18n under `account.benefits.items.<key>`; this holds only the visual bits:
// the icon, an accent colour (drives the glowing tiles), roadmap status, and which
// one is featured — Sync is highlighted in the hero pitch.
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
  { key: 'credits', icon: 'i-lucide-sparkles', accent: '#b072ff', status: 'live' },
  { key: 'community', icon: 'i-lucide-globe', accent: '#5b8cff', status: 'live' },
  { key: 'marketplace', icon: 'i-lucide-store', accent: '#38bdf8', status: 'live' },
  { key: 'backends', icon: 'i-lucide-server', accent: '#2dd4bf', status: 'live' },
  { key: 'strategies', icon: 'i-lucide-radio-tower', accent: '#6d8bff', status: 'live' },
  { key: 'rewards', icon: 'i-lucide-trophy', accent: '#f6c25a', status: 'live' },
  { key: 'signupCredits', icon: 'i-lucide-gift', accent: '#34d399', status: 'live' }
]
