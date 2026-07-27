// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import {
  __resetAppBoot,
  isSettledBoot,
  setBootState,
  useAppBoot
} from '~/composables/account/useAppBoot'

afterEach(() => {
  __resetAppBoot()
})

describe('isSettledBoot', () => {
  it('is true only for surfaces the splash can fade into', () => {
    expect(isSettledBoot('pending')).toBe(false)
    expect(isSettledBoot('hydrating')).toBe(false)
    expect(isSettledBoot('wall')).toBe(true)
    expect(isSettledBoot('ready')).toBe(true)
    expect(isSettledBoot('error')).toBe(true)
  })
})

describe('useAppBoot', () => {
  it('starts pending and accepts settled transitions', () => {
    const { bootState, bootError } = useAppBoot()
    expect(bootState.value).toBe('pending')
    expect(bootError.value).toBeNull()

    setBootState('hydrating')
    expect(bootState.value).toBe('hydrating')

    setBootState('ready')
    expect(bootState.value).toBe('ready')
    expect(isSettledBoot(bootState.value)).toBe(true)
  })

  it('records an error message on the error surface', () => {
    setBootState('error', 'cloud unreachable')
    const { bootState, bootError } = useAppBoot()
    expect(bootState.value).toBe('error')
    expect(bootError.value).toBe('cloud unreachable')
  })
})
