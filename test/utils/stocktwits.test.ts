// @vitest-environment node
//
// Pure-logic tests for the StockTwits connector: the stream → SocialPost feed
// mapper (sentiment prefix, stream symbol as channel), cashtag normalization,
// and the URL builder. No network — reads go through the shared open-HTTP
// proxy, covered in test/server/openHttp.test.ts.

import { describe, it, expect } from 'vitest'
import {
  mapStocktwitsMessages,
  normalizeCashtag,
  stocktwitsFeedUrl
} from '~/connections/providers/stocktwits'

const stream = {
  symbol: { symbol: 'AAPL' },
  messages: [
    {
      id: 555,
      body: 'loading up before earnings',
      created_at: '2024-03-10T08:00:00Z',
      user: { username: 'bull4life', name: 'Bull' },
      symbols: [{ symbol: 'AAPL' }],
      likes: { total: 12 },
      entities: { sentiment: { basic: 'Bullish' } }
    },
    {
      id: 556,
      body: 'meh',
      created_at: '2024-03-10T07:00:00Z',
      user: { username: 'quietone' },
      entities: { sentiment: null }
    }
  ]
}

describe('mapStocktwitsMessages', () => {
  it('maps messages to SocialPosts in the order returned (newest first)', () => {
    const posts = mapStocktwitsMessages(stream)
    expect(posts.map((p) => p.id)).toEqual(['555', '556'])
    expect(posts[0]).toMatchObject({
      provider: 'stocktwits',
      author: 'Bull',
      handle: 'bull4life',
      channel: 'AAPL',
      createdAt: 1710057600,
      url: 'https://stocktwits.com/bull4life/message/555'
    })
  })

  it('prefixes the author sentiment tag to the text; untagged messages stay bare', () => {
    const [a, b] = mapStocktwitsMessages(stream)
    expect(a!.text).toBe('[Bullish] loading up before earnings')
    expect(b!.text).toBe('meh')
  })

  it('uses the stream symbol as channel, falling back to the first message symbol', () => {
    const noStream = { messages: [{ id: 1, symbols: [{ symbol: 'BTC.X' }] }] }
    expect(mapStocktwitsMessages(noStream)[0]!.channel).toBe('BTC.X')
  })

  it('maps likes.total to metrics and omits metrics when absent', () => {
    const [a, b] = mapStocktwitsMessages(stream)
    expect(a!.metrics).toEqual({ likes: 12 })
    expect(b!.metrics).toBeUndefined()
  })

  it('honours the limit and clamps to the API page cap', () => {
    expect(mapStocktwitsMessages(stream, { limit: 1 })).toHaveLength(1)
    expect(mapStocktwitsMessages(stream, { limit: 0 })).toHaveLength(1)
  })

  it('tolerates a null / empty / partial response', () => {
    expect(mapStocktwitsMessages(null)).toEqual([])
    expect(mapStocktwitsMessages(undefined)).toEqual([])
    expect(mapStocktwitsMessages({})).toEqual([])
    expect(mapStocktwitsMessages({ messages: [{}] })).toEqual([])
  })
})

describe('normalizeCashtag', () => {
  it('strips $ and whitespace and uppercases', () => {
    expect(normalizeCashtag(' $aapl ')).toBe('AAPL')
    expect(normalizeCashtag('btc.x')).toBe('BTC.X')
    expect(normalizeCashtag(undefined)).toBe('')
  })
})

describe('stocktwitsFeedUrl', () => {
  it("builds a symbol stream URL from a channel", () => {
    expect(stocktwitsFeedUrl({ channel: '$AAPL', limit: 10 })).toBe(
      'https://api.stocktwits.com/api/2/streams/symbol/AAPL.json?limit=10'
    )
  })

  it('defaults to the trending stream', () => {
    expect(stocktwitsFeedUrl({})).toBe('https://api.stocktwits.com/api/2/streams/trending.json?limit=25')
  })

  it('clamps the limit to the API page cap [1, 30]', () => {
    expect(stocktwitsFeedUrl({ limit: 999 })).toContain('limit=30')
    expect(stocktwitsFeedUrl({ limit: 0 })).toContain('limit=1')
  })
})
