// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  buildPushPayload,
  clampPushText,
  isPushTopic,
  DEFAULT_PUSH_TOPICS,
  PUSH_TITLE_MAX,
  PUSH_BODY_MAX
} from '~/native/pushContract'

describe('clampPushText', () => {
  it('flattens newlines and control characters', () => {
    // A notification body is one line on the lock screen; Android renders a raw
    // \n as a break mid-banner and iOS shows it literally.
    expect(clampPushText('BTC\nfunding\tspiked', 100)).toBe('BTC funding spiked')
    expect(clampPushText('a\u0001b\u0002c\u0003d', 100)).toBe('a b c d')
  })

  it('collapses runs of whitespace', () => {
    expect(clampPushText('  too    many   spaces  ', 100)).toBe('too many spaces')
  })

  it('truncates with an ellipsis at the cap', () => {
    const out = clampPushText('x'.repeat(50), 10)
    expect(out).toHaveLength(10)
    expect(out.endsWith('…')).toBe(true)
  })

  it('leaves text at exactly the cap alone', () => {
    expect(clampPushText('x'.repeat(10), 10)).toBe('x'.repeat(10))
  })

  it('returns empty for non-strings', () => {
    // Bot payloads are arbitrary JSON; a number or an object must not reach the
    // OS as "[object Object]".
    expect(clampPushText(undefined, 10)).toBe('')
    expect(clampPushText({ a: 1 }, 10)).toBe('')
    expect(clampPushText(42, 10)).toBe('')
  })
})

describe('isPushTopic', () => {
  it('accepts the four known topics and nothing else', () => {
    expect(isPushTopic('alerts')).toBe(true)
    expect(isPushTopic('system')).toBe(true)
    expect(isPushTopic('everything')).toBe(false)
    expect(isPushTopic(null)).toBe(false)
  })
})

describe('DEFAULT_PUSH_TOPICS', () => {
  it('leaves community activity opt-in', () => {
    // Likes and follows are the topic that turns into noise; a new subscription
    // must not start by sending them.
    expect(DEFAULT_PUSH_TOPICS).not.toContain('community')
    expect(DEFAULT_PUSH_TOPICS).toContain('alerts')
  })
})

describe('buildPushPayload', () => {
  it('normalizes and stamps a payload', () => {
    const payload = buildPushPayload({
      title: '  BTC alert  ',
      body: 'crossed\n30k',
      topic: 'alerts',
      tag: 'bot:1',
      url: '/?account=notices'
    })
    expect(payload).toMatchObject({
      title: 'BTC alert',
      body: 'crossed 30k',
      topic: 'alerts',
      tag: 'bot:1',
      url: '/?account=notices'
    })
    expect(typeof payload!.at).toBe('number')
  })

  it('returns null when nothing usable is left of the title', () => {
    // A titleless notification renders as the bare app name, which tells the
    // user nothing — better to send none at all.
    expect(buildPushPayload({ title: '   ', topic: 'alerts' })).toBeNull()
    expect(buildPushPayload({ title: undefined, topic: 'alerts' })).toBeNull()
  })

  it('omits the body entirely rather than sending an empty one', () => {
    const payload = buildPushPayload({ title: 'Hi', topic: 'system' })
    expect(payload).not.toHaveProperty('body')
  })

  it('clamps a hostile title and body to the caps', () => {
    const payload = buildPushPayload({
      title: 'T'.repeat(500),
      body: 'B'.repeat(5000),
      topic: 'alerts'
    })
    expect(payload!.title).toHaveLength(PUSH_TITLE_MAX)
    expect(payload!.body).toHaveLength(PUSH_BODY_MAX)
  })

  it('keeps a caller-supplied timestamp', () => {
    expect(buildPushPayload({ title: 'x', topic: 'system', at: 1234 })!.at).toBe(1234)
  })
})
