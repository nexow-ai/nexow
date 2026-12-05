// @vitest-environment node
//
// The single SSRF host gate behind the open-HTTP proxy, web embeds, link previews and the
// database proxies. Every spelling of a private address must be refused, and nothing that
// merely looks adjacent to a private range may be.

import { describe, it, expect } from 'vitest'
import { isLoopbackHost, isPrivateHost } from '~~/server/utils/net/privateHost'

describe('isPrivateHost', () => {
  it.each([
    'localhost', 'LOCALHOST', 'localhost.', 'api.localhost', 'printer.local', 'anything.internal',
    'metadata.google.internal', 'metadata', 'instance-data',
    '127.0.0.1', '127.1', '2130706433', '0x7f000001', '0177.0.0.1', '127.0.0.1.',
    '0.0.0.0', '10.1.2.3', '172.16.0.1', '172.31.255.254', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '224.0.0.1', '255.255.255.255',
    '::1', '[::1]', '::', '[fd00::1]', 'fc00::1', '[fe80::1]', 'fec0::1', 'ff02::1',
    '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '::ffff:169.254.169.254', '[::ffff:a9fe:a9fe]', '::7f00:1',
    // Not a host at all: fail closed rather than hand it to a socket.
    '', '   ', '127.0.0.1:5432', 'user@127.0.0.1', 'a/b', 'exa mple.com'
  ])('refuses %j', (host) => {
    expect(isPrivateHost(host)).toBe(true)
  })

  it.each([
    'example.com', 'db.example.com', '8.8.8.8', '172.32.0.1', '192.169.1.1', '11.0.0.1', '100.128.0.1',
    '[::ffff:8.8.8.8]', '2606:4700:4700::1111', '[::abcd:1234]', 'local.example.com', 'internal.example.com'
  ])('allows %j', (host) => {
    expect(isPrivateHost(host)).toBe(false)
  })
})

describe('isLoopbackHost', () => {
  it.each(['localhost', 'gw.localhost', '127.0.0.1', '127.5.6.7', '[::1]', '0.0.0.0', '2130706433'])('accepts %j', (host) => {
    expect(isLoopbackHost(host)).toBe(true)
  })

  it.each(['10.0.0.1', '192.168.1.1', 'example.com', '[::ffff:127.0.0.1]', '', '127.0.0.1:4002'])('rejects %j', (host) => {
    expect(isLoopbackHost(host)).toBe(false)
  })
})
