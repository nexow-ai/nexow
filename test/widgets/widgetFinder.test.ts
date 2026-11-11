// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { foldForSearch, searchWidgets, type FinderWorkspace } from '~/widgets/widgetFinder'

const workspaces: FinderWorkspace[] = [
  {
    id: 'ws1',
    name: 'Perso',
    dashboards: [
      { id: 's1', name: 'Accueil', widgets: [{ id: 'a', title: 'Météo Lausanne' }, { id: 'b', title: 'Tâches du jour' }] },
      { id: 's2', name: 'Finances', widgets: [{ id: 'c', title: 'Bitcoin — cours' }, { id: 'd', title: 'Budget mensuel' }] }
    ]
  },
  {
    id: 'ws2',
    name: 'Work',
    dashboards: [{ id: 's3', name: 'Sprint', widgets: [{ id: 'e', title: 'Daily Pilates Routine' }] }]
  }
]

describe('widget finder', () => {
  it('folds case, accents and punctuation', () => {
    expect(foldForSearch('  Météo — Lausanne! ')).toBe('meteo lausanne')
    expect(foldForSearch('Œuvre')).toBe('oeuvre')
  })

  it('finds nothing for an empty query', () => {
    expect(searchWidgets(workspaces, '   ')).toEqual([])
  })

  it('finds without accents and says where the widget is', () => {
    const [hit] = searchWidgets(workspaces, 'meteo')
    expect(hit).toMatchObject({ widgetId: 'a', workspaceId: 'ws1', dashboardId: 's1', location: 'Accueil · Perso' })
  })

  it('needs every word, each anywhere in the title', () => {
    expect(searchWidgets(workspaces, 'cours bitcoin').map((h) => h.widgetId)).toEqual(['c'])
    expect(searchWidgets(workspaces, 'cours lausanne')).toEqual([])
  })

  it('matches the screen and workspace below the title', () => {
    expect(searchWidgets(workspaces, 'finances').map((h) => h.widgetId).sort()).toEqual(['c', 'd'])
  })

  it('takes letters in order within one word, never across words', () => {
    expect(searchWidgets(workspaces, 'mto').map((h) => h.widgetId)).toEqual(['a'])
    expect(searchWidgets(workspaces, 'plan')).toEqual([])
  })
})
