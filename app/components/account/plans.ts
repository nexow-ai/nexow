// Visual metadata for the Account → Plans cards. Copy (names, taglines, feature
// bullets, stat labels) lives in i18n under `account.plans.*`; this file holds only
// the non-localised bits: icon, accent hue, quotas, and which plan each builds on.
// Dollar amounts come from ~/billing/plans (Stripe sync source of truth).
import { AGENTS_ICON } from '~/composables/ui-chrome/useAgentsPanel'
import {
  planCredits,
  SIGNUP_BONUS_CREDITS,
  creditsLabel,
  subscriptionMonthlyUsd,
  type PlanKey
} from '~/billing/plans'

export type { PlanKey }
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

/** Build the plan cards at a given credit margin (the coins stat shows the DERIVED monthly
 *  grant, so it always matches what the invoice will grant). Callers pass useCreditMargin();
 *  the non-credit stats (bots/agents quotas) are static. */
export function buildPlans(marginPct: number): PlanMeta[] {
  return [
    {
      key: 'free',
      icon: 'i-lucide-rocket',
      accent: '#22d3ee',
      monthly: null,
      cta: 'signup',
      stats: [
        { icon: 'i-lucide-coins', labelKey: 'creditsSignup', value: creditsLabel(SIGNUP_BONUS_CREDITS) },
        { icon: 'i-lucide-bot', labelKey: 'bots', value: '10' },
        { icon: AGENTS_ICON, labelKey: 'agents', value: '3' }
      ],
      features: ['unlimited', 'connections', 'sync', 'credits', 'copilot', 'security', 'community']
    },
    {
      key: 'supporter',
      icon: 'i-lucide-heart',
      accent: '#b072ff',
      monthly: subscriptionMonthlyUsd('supporter'),
      cta: 'upgrade',
      inherits: 'free',
      stats: [
        { icon: 'i-lucide-coins', labelKey: 'creditsMonthly', value: creditsLabel(planCredits('supporter', marginPct)) },
        { icon: 'i-lucide-bot', labelKey: 'bots', value: '30' },
        { icon: AGENTS_ICON, labelKey: 'agents', value: '10' }
      ],
      features: ['credits', 'limits', 'copilot', 'gradient', 'ui']
    },
    {
      key: 'sponsor',
      icon: 'i-lucide-gem',
      accent: '#22c55e',
      monthly: subscriptionMonthlyUsd('sponsor'),
      cta: 'upgrade',
      featured: true,
      inherits: 'supporter',
      stats: [
        { icon: 'i-lucide-coins', labelKey: 'creditsMonthly', value: creditsLabel(planCredits('sponsor', marginPct)) },
        { icon: 'i-lucide-bot', labelKey: 'bots', value: '300' },
        { icon: AGENTS_ICON, labelKey: 'agents', value: '100' }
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
}
