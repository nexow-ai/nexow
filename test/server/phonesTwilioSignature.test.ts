// @vitest-environment node
//
// The X-Twilio-Signature check (server/utils/phones/twilio.ts) — the only thing
// authenticating the inbound-SMS webhook. Pinned against node:crypto's HMAC and
// against Twilio's own documented vector, and checked for the properties that
// matter: the canonical URL is what is signed (not whatever Host the request
// arrived on), params are sorted, and a tampered body or token fails.

import { describe, it, expect } from 'vitest'
import { createHmac } from 'node:crypto'
import { parseTwilioForm, twilioSignature, validateTwilioSignature } from '~~/server/utils/phones/twilio'

const TOKEN = '12345'
const URL = 'https://mycompany.com/myapp.php?foo=1&bar=2'
const PARAMS = {
  CallSid: 'CA1234567890ABCDE',
  Caller: '+12349013030',
  Digits: '1234',
  From: '+12349013030',
  To: '+18005551212'
}

function nodeSignature(token: string, url: string, params: Record<string, string>): string {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('')
  return createHmac('sha1', token).update(data).digest('base64')
}

describe('twilioSignature', () => {
  it("matches Twilio's documented vector", async () => {
    expect(await twilioSignature(TOKEN, URL, PARAMS)).toBe('0/KCTR6DLpKmkAf8muzZqo1nDgQ=')
  })

  it('matches node:crypto for arbitrary params, sorted by key', async () => {
    const params = { b: '2', a: '1', Body: 'hello world', From: '+15550001111' }
    expect(await twilioSignature('tok', 'https://x.test/api/phones/twilio/sms', params)).toBe(
      nodeSignature('tok', 'https://x.test/api/phones/twilio/sms', params)
    )
  })
})

describe('validateTwilioSignature', () => {
  it('accepts the right signature and refuses a tampered body or token', async () => {
    const sig = await twilioSignature(TOKEN, URL, PARAMS)
    expect(await validateTwilioSignature(TOKEN, URL, PARAMS, sig)).toBe(true)
    expect(await validateTwilioSignature(TOKEN, URL, { ...PARAMS, Digits: '9999' }, sig)).toBe(false)
    expect(await validateTwilioSignature('other', URL, PARAMS, sig)).toBe(false)
    expect(await validateTwilioSignature(TOKEN, URL, PARAMS, null)).toBe(false)
    expect(await validateTwilioSignature('', URL, PARAMS, sig)).toBe(false)
  })

  it('is bound to the canonical URL, not the host the request arrived on', async () => {
    const sig = await twilioSignature(TOKEN, 'https://x.nexow.ai/api/phones/twilio/sms', PARAMS)
    expect(await validateTwilioSignature(TOKEN, 'https://x.nexow.ai/api/phones/twilio/sms', PARAMS, sig)).toBe(true)
    expect(await validateTwilioSignature(TOKEN, 'https://nexow.workers.dev/api/phones/twilio/sms', PARAMS, sig)).toBe(false)
  })

  it('tolerates surrounding whitespace on the header but nothing else', async () => {
    const sig = await twilioSignature(TOKEN, URL, PARAMS)
    expect(await validateTwilioSignature(TOKEN, URL, PARAMS, ` ${sig}\n`)).toBe(true)
    expect(await validateTwilioSignature(TOKEN, URL, PARAMS, sig.slice(0, -1))).toBe(false)
  })
})

describe('parseTwilioForm', () => {
  it('decodes a form body the way Twilio encodes it (+ for space, %2B for plus)', () => {
    expect(parseTwilioForm('From=%2B15550001111&Body=hello+world&NumMedia=0')).toEqual({
      From: '+15550001111',
      Body: 'hello world',
      NumMedia: '0'
    })
  })

  it('round-trips through the signature', async () => {
    const params = parseTwilioForm('From=%2B15550001111&To=%2B15550002222&Body=code+123456&MessageSid=SM1')
    const sig = await twilioSignature(TOKEN, URL, params)
    expect(sig).toBe(nodeSignature(TOKEN, URL, params))
  })
})
