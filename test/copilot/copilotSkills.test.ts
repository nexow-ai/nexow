// Pure logic for the Skills tab: the built-in library's shape, the validator that
// guards a localStorage-loaded custom-skill list, and the search/category filter.

import { describe, it, expect } from 'vitest'
import {
  BUILTIN_SKILLS,
  SKILL_CATEGORIES,
  filterSkills,
  isCopilotSkillCategory,
  isCopilotSkillList,
  type CopilotSkill
} from '~/copilot/copilotSkills'

describe('BUILTIN_SKILLS', () => {
  it('gives every skill a unique id', () => {
    const ids = BUILTIN_SKILLS.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('only uses categories from SKILL_CATEGORIES', () => {
    const known = new Set(SKILL_CATEGORIES.map((c) => c.value))
    for (const s of BUILTIN_SKILLS) expect(known.has(s.category)).toBe(true)
  })

  it('is marked builtin so the tab never offers to delete it', () => {
    expect(BUILTIN_SKILLS.every((s) => s.builtin === true)).toBe(true)
  })

  it('covers every category at least once', () => {
    const covered = new Set(BUILTIN_SKILLS.map((s) => s.category))
    for (const c of SKILL_CATEGORIES) expect(covered.has(c.value)).toBe(true)
  })
})

describe('isCopilotSkillCategory', () => {
  it('accepts a known category', () => {
    expect(isCopilotSkillCategory('widgets')).toBe(true)
  })

  it('rejects anything else', () => {
    expect(isCopilotSkillCategory('nonsense')).toBe(false)
    expect(isCopilotSkillCategory(42)).toBe(false)
  })
})

describe('isCopilotSkillList', () => {
  const valid: CopilotSkill = {
    id: 's1',
    category: 'widgets',
    icon: 'i-lucide-sparkles',
    title: 'My skill',
    description: 'Does a thing',
    prompt: 'Do the thing',
    builtin: false
  }

  it('accepts a well-formed list, including empty', () => {
    expect(isCopilotSkillList([])).toBe(true)
    expect(isCopilotSkillList([valid])).toBe(true)
  })

  it('rejects a non-array', () => {
    expect(isCopilotSkillList({})).toBe(false)
    expect(isCopilotSkillList(null)).toBe(false)
  })

  it('rejects an entry missing a required field', () => {
    const { prompt: _prompt, ...missingPrompt } = valid
    expect(isCopilotSkillList([missingPrompt])).toBe(false)
  })

  it('rejects an entry with an invalid category', () => {
    expect(isCopilotSkillList([{ ...valid, category: 'not-a-category' }])).toBe(false)
  })
})

describe('filterSkills', () => {
  const skills: CopilotSkill[] = [
    { id: 'a', category: 'widgets', icon: 'i', title: 'Price chart', description: 'Chart BTC vs ETH', prompt: 'chart btc eth', builtin: true },
    { id: 'b', category: 'web', icon: 'i', title: 'Research a topic', description: 'Web summary', prompt: 'search the web', builtin: true },
    { id: 'c', category: 'widgets', icon: 'i', title: 'Watchlist', description: 'Live prices for a few assets', prompt: 'watchlist btc eth sol', builtin: true }
  ]

  it('returns everything with no query and "all" category', () => {
    expect(filterSkills(skills, '', 'all')).toHaveLength(3)
  })

  it('filters by category', () => {
    const result = filterSkills(skills, '', 'web')
    expect(result.map((s) => s.id)).toEqual(['b'])
  })

  it('matches the query against title, description, and prompt — case-insensitively', () => {
    expect(filterSkills(skills, 'CHART', 'all').map((s) => s.id)).toEqual(['a'])
    expect(filterSkills(skills, 'assets', 'all').map((s) => s.id)).toEqual(['c'])
    expect(filterSkills(skills, 'btc', 'all').map((s) => s.id).sort()).toEqual(['a', 'c'])
  })

  it('combines category and query filters', () => {
    expect(filterSkills(skills, 'btc', 'web')).toHaveLength(0)
    expect(filterSkills(skills, 'btc', 'widgets').map((s) => s.id).sort()).toEqual(['a', 'c'])
  })

  it('returns nothing for a query that matches no skill', () => {
    expect(filterSkills(skills, 'nonexistent-term', 'all')).toHaveLength(0)
  })
})
