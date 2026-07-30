// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { linkArtifactDomain, parsePostLinkArtifact } from '../../app/utils/community/postLink'

describe('parsePostLinkArtifact', () => {
  it('parses a stored link snapshot', () => {
    const parsed = parsePostLinkArtifact({
      kind: 'link',
      url: 'https://www.investir.ch/2026/07/warsh-a-parle/',
      provider: 'web',
      title: 'Warsh a parlé',
      description: 'Le marché a fait un malaise.',
      thumbnailUrl: 'https://www.investir.ch/cover.jpg',
      siteName: 'Investir.ch'
    })
    expect(parsed).toMatchObject({ kind: 'link', title: 'Warsh a parlé', provider: 'web' })
  })

  it('rejects non-link shapes and non-https URLs', () => {
    expect(parsePostLinkArtifact(null)).toBeNull()
    expect(parsePostLinkArtifact({ kind: 'widget', url: 'https://a.ch' })).toBeNull()
    expect(parsePostLinkArtifact({ kind: 'link', url: 'javascript:alert(1)' })).toBeNull()
    expect(parsePostLinkArtifact({ kind: 'link', url: 'http://a.ch/x' })).toBeNull()
  })

  it('drops unsafe thumbnail/canonical URLs but keeps the card', () => {
    const parsed = parsePostLinkArtifact({
      kind: 'link',
      url: 'https://a.ch/x',
      provider: 'web',
      thumbnailUrl: 'javascript:alert(1)',
      canonicalUrl: 'data:text/html,x'
    })
    expect(parsed).toMatchObject({ url: 'https://a.ch/x' })
    expect(parsed?.thumbnailUrl).toBeUndefined()
    expect(parsed?.canonicalUrl).toBeUndefined()
  })
})

describe('linkArtifactDomain', () => {
  it('prefers the canonical URL and strips www', () => {
    expect(linkArtifactDomain({ url: 'https://t.co/abc', canonicalUrl: 'https://www.investir.ch/x' }))
      .toBe('investir.ch')
    expect(linkArtifactDomain({ url: 'https://www.investir.ch/x' })).toBe('investir.ch')
  })
})
