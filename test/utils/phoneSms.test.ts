// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { basebandSmsCommand } from '~/utils/phones/sms'

describe('basebandSmsCommand', () => {
  it('builds the player\'s own baseband line', () => {
    expect(basebandSmsCommand('+15550009999', 'Your code is 123456')).toBe('sms send +15550009999 Your code is 123456')
  })

  it('flattens newlines and strips control characters — the line IS the protocol', () => {
    expect(basebandSmsCommand('+1555', 'line one\r\nline two\tend\u0000')).toBe('sms send +1555 line one line two end')
  })

  it('keeps only digits and + in the number', () => {
    expect(basebandSmsCommand('(555) 000-9999', 'hi')).toBe('sms send 5550009999 hi')
  })

  it('answers null when there is nothing to send', () => {
    expect(basebandSmsCommand('', 'hi')).toBeNull()
    expect(basebandSmsCommand('+1555', '   \n ')).toBeNull()
  })
})
