// What a discovery-metadata write keeps from the meta it replaces (all three storage
// drivers merge through withKeptTitle): the widget's NAME, and a category the AUTHOR
// picked at publish time — a regenerated meta carries the model's guess, which must not
// quietly re-file a widget its author already filed.
import { describe, expect, it } from 'vitest'
import { withAuthorCategory, withKeptTitle } from '~/widgets/db/meta'

const generated = { description: 'New', category: 'markets', tags: ['x'] }

describe('withKeptTitle', () => {
  it('keeps the name and the author\'s category through a regeneration', () => {
    const current = { description: 'Old', category: 'fun', tags: [], title: 'Dice', categoryByAuthor: true }
    expect(withKeptTitle(generated, current)).toEqual({ ...generated, title: 'Dice', category: 'fun', categoryByAuthor: true })
  })

  it('lets the model\'s category through when nobody picked one', () => {
    expect(withKeptTitle(generated, { description: 'Old', category: 'other', tags: [] })).toEqual(generated)
  })

  it('takes a new author pick over the old one', () => {
    const current = { description: 'Old', category: 'fun', tags: [], categoryByAuthor: true }
    const next = withAuthorCategory(current, 'news')
    expect(withKeptTitle(next, current)).toMatchObject({ category: 'news', categoryByAuthor: true })
  })
})

describe('withAuthorCategory', () => {
  it('keeps the other details and flags the category as the author\'s', () => {
    expect(withAuthorCategory({ description: 'D', category: 'other', tags: ['a'], title: 'T' }, 'data'))
      .toEqual({ description: 'D', category: 'data', tags: ['a'], title: 'T', categoryByAuthor: true })
  })

  it('builds a meta for a widget that had none', () => {
    expect(withAuthorCategory(undefined, 'fun')).toEqual({ description: '', tags: [], category: 'fun', categoryByAuthor: true })
  })
})
