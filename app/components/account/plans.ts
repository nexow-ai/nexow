// Visual + pricing metadata for the Account → Plans cards. Copy (names, taglines,
// feature bullets, stat labels) lives in i18n under `account.plans.*`; this file
// holds only the non-localised bits: the icon, an accent hue (drives the glowing
// card — same trick as benefits.ts), the hard prices/quotas, and which plan each
// one builds on. Keeping pricing here means one place to edit when it changes.
export type PlanKey = 'free' | 'supporter' | 'sponsor' | 'partner'
export type PlanCta = 'signup' | 'upgrade' | 'contact'

export interface PlanStat {
  icon: string
  /** i18n leaf under `account.plans.stats` */
  labelKey: string
  /** Display value — locale-neutral on purpose (e.g. "10K", "300", "∞"). */
  value: string
}

export interface PlanMeta {
  key: PlanKey
  icon: string
  accent: string
  /** Monthly USD price; null = free or custom (Partner). Yearly = 2 months free. */
  monthly: number | null
  cta: PlanCta
  featured?: boolean
  /** Plan this one builds on — powers the "Everything in X, plus:" line. */
  inherits?: PlanKey
  stats: PlanStat[]
  /** i18n leaf keys under `account.plans.items.<key>.features`, in display order. */
  features: string[]
}

// Where the Partner "Contact us" button points. Placeholder — swap for the real inbox.
export const PARTNER_CONTACT = 'mailto:partners@nexow.ai'

export const PLANS: PlanMeta[] = [
  {
    key: 'free',
    icon: 'i-lucide-rocket',
    accent: '#22d3ee',
    monthly: null,
    cta: 'signup',
    stats: [
      { icon: 'i-lucide-coins', labelKey: 'creditsSignup', value: '10K' },
      { icon: 'i-lucide-bot', labelKey: 'bots', value: '10' },
      { icon: 'i-lucide-orbit', labelKey: 'agents', value: '3' }
    ],
    features: ['unlimited', 'connections', 'sync', 'credits', 'copilot', 'security', 'community']
  },
  {
    key: 'supporter',
    icon: 'i-lucide-heart',
    accent: '#b072ff',
    monthly: 9.99,
    cta: 'upgrade',
    inherits: 'free',
    stats: [
      { icon: 'i-lucide-coins', labelKey: 'creditsMonthly', value: '50K' },
      { icon: 'i-lucide-bot', labelKey: 'bots', value: '30' },
      { icon: 'i-lucide-orbit', labelKey: 'agents', value: '10' }
    ],
    features: ['credits', 'limits', 'copilot', 'gradient', 'ui']
  },
  {
    key: 'sponsor',
    icon: 'i-lucide-gem',
    accent: '#22c55e',
    monthly: 69.99,
    cta: 'upgrade',
    featured: true,
    inherits: 'supporter',
    stats: [
      { icon: 'i-lucide-coins', labelKey: 'creditsMonthly', value: '800K' },
      { icon: 'i-lucide-bot', labelKey: 'bots', value: '300' },
      { icon: 'i-lucide-orbit', labelKey: 'agents', value: '100' }
    ],
    features: ['credits', 'limits', 'builder', 'copilot', 'logo', 'ui']
  },
  {
    key: 'partner',
    icon: 'i-lucide-handshake',
    accent: '#f6c25a',
    monthly: null,
    cta: 'contact',
    stats: [],
    features: ['infra', 'setup', 'dev', 'personalization', 'support']
  }
]
