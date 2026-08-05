// The Copilot Skills library — reusable prompt templates for the Skills tab. Pure,
// DOM-free data + helpers (mirrors copilotTypes.ts/copilotContract.ts) so the
// component, the composable and any future test agree on the same shapes.
//
// A "skill" is nothing but a canned prompt with a title/description/category for
// browsing — clicking one loads its `prompt` into the composer (see
// useCopilotSkills.ts's `loadSkill`). Built-ins ship in BUILTIN_SKILLS below; the
// user's own saved skills live alongside them, tagged `builtin: false`.

export type CopilotSkillCategory = 'widgets' | 'data' | 'markets' | 'web' | 'dashboard'

export interface CopilotSkill {
  id: string
  category: CopilotSkillCategory
  /** Lucide icon for the card. */
  icon: string
  title: string
  description: string
  /** The text loaded into the composer when the skill is used. */
  prompt: string
  /** Absent/false for a user-saved skill — only those can be deleted/edited. */
  builtin?: boolean
}

export const SKILL_CATEGORIES: readonly { value: CopilotSkillCategory, icon: string }[] = [
  { value: 'widgets', icon: 'i-lucide-layout-dashboard' },
  { value: 'data', icon: 'i-lucide-database' },
  { value: 'markets', icon: 'i-lucide-candlestick-chart' },
  { value: 'web', icon: 'i-lucide-globe' },
  { value: 'dashboard', icon: 'i-lucide-layout-grid' }
]

export function isCopilotSkillCategory(v: unknown): v is CopilotSkillCategory {
  return SKILL_CATEGORIES.some((c) => c.value === v)
}

/** Validates a `usePersistedJsonState`-loaded value before it's trusted as saved skills. */
export function isCopilotSkillList(v: unknown): v is CopilotSkill[] {
  return Array.isArray(v) && v.every((s) => {
    const r = s as Partial<CopilotSkill> | null
    return !!r && typeof r === 'object'
      && typeof r.id === 'string'
      && typeof r.title === 'string'
      && typeof r.description === 'string'
      && typeof r.prompt === 'string'
      && typeof r.icon === 'string'
      && isCopilotSkillCategory(r.category)
  })
}

export const BUILTIN_SKILLS: readonly CopilotSkill[] = [
  // ── Widgets ──────────────────────────────────────────────────────────────
  {
    id: 'widget-price-chart',
    category: 'widgets',
    icon: 'i-lucide-candlestick-chart',
    title: 'Price chart',
    description: 'Build a candlestick chart comparing two assets.',
    prompt: 'Build a widget charting BTC vs ETH over the last 30 days, with candles and volume.',
    builtin: true
  },
  {
    id: 'widget-portfolio-tracker',
    category: 'widgets',
    icon: 'i-lucide-wallet',
    title: 'Portfolio tracker',
    description: "Track total value and today's P&L in one card.",
    prompt: "Build a widget that tracks my portfolio's total value and today's P&L.",
    builtin: true
  },
  {
    id: 'widget-news-feed',
    category: 'widgets',
    icon: 'i-lucide-newspaper',
    title: 'News feed',
    description: 'A self-refreshing feed of market headlines.',
    prompt: 'Build a widget showing the latest crypto and markets news headlines, refreshing every few minutes.',
    builtin: true
  },
  {
    id: 'widget-watchlist',
    category: 'widgets',
    icon: 'i-lucide-list-checks',
    title: 'Watchlist',
    description: 'Live prices and 24h change for a few assets.',
    prompt: 'Build a watchlist widget for BTC, ETH, and SOL with live prices and 24h change.',
    builtin: true
  },
  {
    id: 'widget-refine',
    category: 'widgets',
    icon: 'i-lucide-paintbrush',
    title: 'Restyle a widget',
    description: "Ask for a cleaner look on something you've already built.",
    prompt: 'Refine [widget name] to use a cleaner layout and a dark theme.',
    builtin: true
  },

  // ── Data & connections ───────────────────────────────────────────────────
  {
    id: 'data-query-db',
    category: 'data',
    icon: 'i-lucide-database',
    title: 'Query my database',
    description: 'Pull recent rows and get a plain-language summary.',
    prompt: 'Query my database for the latest 50 rows and summarize what changed.',
    builtin: true
  },
  {
    id: 'data-list-connections',
    category: 'data',
    icon: 'i-lucide-plug',
    title: 'What can I connect to?',
    description: 'List connected sources and what each one can do.',
    prompt: 'List my connected data sources and what each one can do.',
    builtin: true
  },
  {
    id: 'data-vector-search',
    category: 'data',
    icon: 'i-lucide-network',
    title: 'Search a vector store',
    description: 'Find the most similar entries to a topic.',
    prompt: 'Search my vector store for the entries most similar to [topic].',
    builtin: true
  },
  {
    id: 'data-check-wallet',
    category: 'data',
    icon: 'i-lucide-wallet',
    title: 'Check a wallet',
    description: 'Balance and recent activity, at a glance.',
    prompt: 'Check the balance and recent activity on my connected wallet.',
    builtin: true
  },

  // ── Markets & trading ────────────────────────────────────────────────────
  {
    id: 'markets-pulse',
    category: 'markets',
    icon: 'i-lucide-activity',
    title: "Today's market pulse",
    description: 'A web-search summary of what moved markets today.',
    prompt: 'Search the web: what moved markets today, and why?',
    builtin: true
  },
  {
    id: 'markets-compare',
    category: 'markets',
    icon: 'i-lucide-git-compare',
    title: 'Compare two assets',
    description: 'Side-by-side performance over a recent window.',
    prompt: 'Compare BTC and ETH performance over the last week.',
    builtin: true
  },
  {
    id: 'markets-trade-idea',
    category: 'markets',
    icon: 'i-lucide-arrow-left-right',
    title: 'Trade idea',
    description: 'A reasoned suggestion — always confirmed before it executes.',
    prompt: 'Suggest a trade based on current market conditions. Walk me through your reasoning before executing anything.',
    builtin: true
  },
  {
    id: 'markets-risk-check',
    category: 'markets',
    icon: 'i-lucide-shield-alert',
    title: 'Risk check',
    description: 'Flag anything unusually risky in open positions.',
    prompt: 'Review my open positions and flag anything unusually risky.',
    builtin: true
  },

  // ── Web research ─────────────────────────────────────────────────────────
  {
    id: 'web-research-topic',
    category: 'web',
    icon: 'i-lucide-search',
    title: 'Research a topic',
    description: 'A concise, web-sourced summary.',
    prompt: 'Search the web and give me a concise summary of [topic].',
    builtin: true
  },
  {
    id: 'web-recent-news',
    category: 'web',
    icon: 'i-lucide-rss',
    title: 'Find recent news',
    description: 'The latest coverage on a company or asset.',
    prompt: 'Find the most recent news about [company or asset] and summarize the key points.',
    builtin: true
  },
  {
    id: 'web-compare-sources',
    category: 'web',
    icon: 'i-lucide-scale',
    title: 'Compare viewpoints',
    description: 'Surface disagreement across sources on a topic.',
    prompt: 'Search the web for differing opinions on [topic] and summarize the disagreement.',
    builtin: true
  },

  // ── Dashboard ────────────────────────────────────────────────────────────
  {
    id: 'dashboard-summarize',
    category: 'dashboard',
    icon: 'i-lucide-layout-dashboard',
    title: 'Summarize my dashboard',
    description: "What's on screen, in a few sentences.",
    prompt: 'Summarize the widgets on my dashboard and what each one currently shows.',
    builtin: true
  },
  {
    id: 'dashboard-tidy',
    category: 'dashboard',
    icon: 'i-lucide-layout-grid',
    title: 'Tidy my layout',
    description: 'A cleaner arrangement for the current screen.',
    prompt: 'Look at my current screen and suggest a cleaner layout.',
    builtin: true
  },
  {
    id: 'dashboard-new-screen',
    category: 'dashboard',
    icon: 'i-lucide-monitor',
    title: 'New themed screen',
    description: 'Spin up a screen around a topic, pre-populated.',
    prompt: 'Create a new screen focused on [theme] and add a few relevant widgets to it.',
    builtin: true
  },
  {
    id: 'dashboard-daily-briefing',
    category: 'dashboard',
    icon: 'i-lucide-sunrise',
    title: 'Daily briefing',
    description: 'Markets, portfolio, and connections — one summary.',
    prompt: 'Give me a daily briefing: a markets overview, my portfolio status, and anything notable across my connections.',
    builtin: true
  }
] as const

/** Search + category filter over a skill list. Matches on title, description and
 *  the underlying prompt text, so "BTC" finds the price-chart skill even though
 *  "BTC" isn't in its title. */
export function filterSkills(
  skills: readonly CopilotSkill[],
  query: string,
  category: CopilotSkillCategory | 'all'
): CopilotSkill[] {
  const q = query.trim().toLowerCase()
  return skills.filter((s) => {
    if (category !== 'all' && s.category !== category) return false
    if (!q) return true
    return (
      s.title.toLowerCase().includes(q)
      || s.description.toLowerCase().includes(q)
      || s.prompt.toLowerCase().includes(q)
    )
  })
}
