import { describe, it, expect } from 'vitest'
import { postListingAssetId } from '~/utils/community/postAssetId'

describe('postListingAssetId', () => {
  it('reads the listing id from widget / screen / workspace artifacts', () => {
    expect(postListingAssetId({ kind: 'widget', artifact: { assetId: 'a1' } })).toBe('a1')
    expect(postListingAssetId({ kind: 'screen', artifact: { assetId: 's1' } })).toBe('s1')
    expect(postListingAssetId({ kind: 'workspace', artifact: { assetId: 'w1' } })).toBe('w1')
  })

  it('ignores text/media/link posts and blank or missing ids', () => {
    expect(postListingAssetId({ kind: 'text', artifact: { assetId: 'a1' } })).toBeNull()
    expect(postListingAssetId({ kind: 'link', artifact: { assetId: 'a1' } })).toBeNull()
    expect(postListingAssetId({ kind: 'widget', artifact: null })).toBeNull()
    expect(postListingAssetId({ kind: 'widget', artifact: { title: 'x' } })).toBeNull()
    expect(postListingAssetId({ kind: 'widget', artifact: { assetId: '' } })).toBeNull()
  })
})
