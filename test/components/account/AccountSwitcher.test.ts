// The on-device account switcher. Its promises are identity (each row must name
// the right account, and the live one must be unmistakable), safety (removing an
// account from the device asks first, and says so when it fails), and honesty
// about parked accounts — friends/reputation are owner-only, so a parked row
// keeps its cached number instead of being blanked to a false 0, and a transient
// stats error must never empty a card either.
//
// The registry, the stats fetch and the credits balance are mocked: each has its
// own suite, and mounting the real ones would open IndexedDB and hit Supabase.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import AccountSwitcher from '~/components/account/AccountSwitcher.vue'
import type { StoredAccount, StoredAccountStats } from '~/accounts/db'
import type { PlanKey } from '~/billing/plans'

const { putAccountMock, fetchStatsMock, notifyMock } = vi.hoisted(() => ({
  putAccountMock: vi.fn(async (_row: unknown): Promise<void> => {}),
  fetchStatsMock: vi.fn(
    async (
      _client: unknown,
      _userId: string,
      _opts: { owner: boolean, createdAt?: string | null }
    ): Promise<StoredAccountStats> => ({
      posts: 0, followers: 0, likes: 0, friends: 0, reputation: 0
    })
  ),
  notifyMock: vi.fn((_notice: { level?: string, title?: string, description?: string }) => {})
}))

vi.mock('~/accounts/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/accounts/db')>()),
  putAccount: putAccountMock
}))
vi.mock('~/accounts/cardStats', () => ({ fetchAccountCardStats: fetchStatsMock }))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

const registry = {
  accounts: ref<StoredAccount[]>([]),
  activeId: ref<string | null>('u1'),
  busy: ref(false),
  switchTo: vi.fn(async (_userId: string): Promise<void> => {}),
  beginAddAccount: vi.fn(async (): Promise<void> => {}),
  removeAccount: vi.fn(async (_userId: string): Promise<void> => {})
}

const auth = { userId: ref<string | null>('u1') }
const credits = {
  loaded: ref(true),
  plan: ref<PlanKey>('sponsor'),
  load: vi.fn(async (): Promise<void> => {})
}

mockNuxtImport('useAccounts', () => () => ({
  ...registry,
  labelFor: (a: Pick<StoredAccount, 'username' | 'displayName' | 'email'> | null | undefined) => {
    if (!a) return 'account'
    if (a.username) return `@${a.username}`
    return a.displayName || a.email || 'account'
  }
}))
mockNuxtImport('useAuth', () => () => auth)
mockNuxtImport('useCredits', () => () => credits)

function account(over: Partial<StoredAccount> = {}): StoredAccount {
  return {
    userId: 'u1',
    email: 'ada@example.com',
    username: 'ada',
    displayName: 'Ada Lovelace',
    avatarUrl: null,
    lastActiveAt: 1,
    ...over
  }
}

function stats(over: Partial<StoredAccountStats> = {}): StoredAccountStats {
  return { posts: 0, followers: 0, likes: 0, friends: 0, reputation: 0, ...over }
}

const mount = (props: { embedded?: boolean } = {}) =>
  mountSuspended(AccountSwitcher, { props })

/** Teleported modal buttons live on the document, not in the wrapper. */
const bodyButton = (text: string): HTMLButtonElement | undefined =>
  ([...document.body.querySelectorAll('button')] as HTMLButtonElement[])
    .find((b) => (b.textContent ?? '').trim() === text)

beforeEach(() => {
  document.body.innerHTML = ''
  registry.accounts.value = [
    account(),
    account({ userId: 'u2', username: 'bob', displayName: null, email: 'bob@example.com' })
  ]
  registry.activeId.value = 'u1'
  registry.busy.value = false
  auth.userId.value = 'u1'
  credits.loaded.value = true
  credits.plan.value = 'sponsor'
  vi.clearAllMocks()
  fetchStatsMock.mockResolvedValue(stats())
})

describe('AccountSwitcher — the list', () => {
  it('titles each row by display name, with the @handle beneath', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Ada Lovelace')
    expect(wrapper.text()).toContain('@ada')
    // Bob has no display name, so the handle is promoted to the title and the
    // email becomes the second line.
    expect(wrapper.text()).toContain('@bob')
    expect(wrapper.text()).toContain('bob@example.com')
  })

  it('falls back to the email, then to a generic label, when an account is nameless', async () => {
    registry.accounts.value = [
      account({ userId: 'u3', username: null, displayName: null, email: 'nobody@example.com' }),
      account({ userId: 'u4', username: null, displayName: null, email: null })
    ]
    const wrapper = await mount()
    expect(wrapper.text()).toContain('nobody@example.com')
    expect(wrapper.text()).toContain('Account')
  })

  it('counts the accounts in the header', async () => {
    const wrapper = await mount()
    const toggle = wrapper.find('button[aria-label="Hide accounts on this device"]')
    expect(toggle.exists()).toBe(true)
    expect(toggle.text()).toContain('Accounts on this device')
    expect(toggle.text()).toContain('2')
  })

  it('marks the live account and refuses to "switch" to it', async () => {
    const wrapper = await mount()
    const rows = wrapper.findAll('button[aria-current="true"]')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.text()).toContain('Ada Lovelace')

    await rows[0]!.trigger('click')
    expect(registry.switchTo).not.toHaveBeenCalled()
  })

  it('switches when another stored account is chosen', async () => {
    const wrapper = await mount()
    const bob = wrapper.findAll('button').find((b) => b.text().includes('@bob'))!
    await bob.trigger('click')
    expect(registry.switchTo).toHaveBeenCalledWith('u2')
  })

  it('follows the live session when it disagrees with the stored active id', async () => {
    // activeId is only a fallback — the signed-in user wins.
    auth.userId.value = 'u2'
    registry.activeId.value = 'u1'
    const wrapper = await mount()
    expect(wrapper.find('button[aria-current="true"]').text()).toContain('@bob')
  })
})

describe('AccountSwitcher — disclosure and busy state', () => {
  it('collapses the list and takes its controls out of the tab order', async () => {
    const wrapper = await mount()
    await wrapper.find('button[aria-label="Hide accounts on this device"]').trigger('click')

    const toggle = wrapper.find('button[aria-label="Show accounts on this device"]')
    expect(toggle.exists()).toBe(true)
    expect(toggle.attributes('aria-expanded')).toBe('false')

    const bob = wrapper.findAll('button').find((b) => b.text().includes('@bob'))!
    expect(bob.attributes('disabled')).toBeDefined()
    expect(bob.attributes('tabindex')).toBe('-1')
    expect(wrapper.find('.accounts-slot').attributes('aria-hidden')).toBe('true')
  })

  it('locks every control while a switch is in flight', async () => {
    registry.busy.value = true
    const wrapper = await mount()
    const bob = wrapper.findAll('button').find((b) => b.text().includes('@bob'))!
    expect(bob.attributes('disabled')).toBeDefined()

    const add = wrapper.findAll('button').find((b) => b.text().includes('Add account'))!
    expect(add.attributes('disabled')).toBeDefined()
    await add.trigger('click')
    expect(registry.beginAddAccount).not.toHaveBeenCalled()
  })

  it('gets a bordered body row when embedded in the panel chrome', async () => {
    const wrapper = await mount({ embedded: true })
    expect(wrapper.find('.accounts-body').classes()).toContain('border-b')
    expect(wrapper.find('button[aria-label="Hide accounts on this device"]').exists()).toBe(true)
  })

  it('starts the add-account flow', async () => {
    const wrapper = await mount()
    const add = wrapper.findAll('button').find((b) => b.text().includes('Add account'))!
    await add.trigger('click')
    expect(registry.beginAddAccount).toHaveBeenCalledTimes(1)
  })
})

describe('AccountSwitcher — removing an account from this device', () => {
  it('offers no remove control when this is the only account left', async () => {
    registry.accounts.value = [account()]
    const wrapper = await mount()
    expect(wrapper.find('button[aria-label^="Remove"]').exists()).toBe(false)
  })

  it('asks first, naming the account, and only removes on confirm', async () => {
    const wrapper = await mount()
    await wrapper.find('button[aria-label="Remove @bob from this device"]').trigger('click')

    expect(document.body.textContent).toContain('Remove from this device?')
    expect(document.body.textContent).toContain('Remove @bob from this device.')
    expect(document.body.textContent).toContain('Your cloud data stays safe')
    expect(registry.removeAccount).not.toHaveBeenCalled()

    bodyButton('Remove')!.click()
    await vi.waitFor(() => expect(registry.removeAccount).toHaveBeenCalledWith('u2'))
    await vi.waitFor(() =>
      expect(notifyMock).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'success', title: 'Account removed from this device' })
      )
    )
  })

  it('cancel closes the confirm without removing anything', async () => {
    const wrapper = await mount()
    await wrapper.find('button[aria-label="Remove @bob from this device"]').trigger('click')
    bodyButton('Cancel')!.click()
    await wrapper.vm.$nextTick()
    expect(registry.removeAccount).not.toHaveBeenCalled()
  })

  it('reports a failed removal instead of pretending it worked', async () => {
    registry.removeAccount.mockRejectedValueOnce(new Error('IndexedDB is full'))
    const wrapper = await mount()
    await wrapper.find('button[aria-label="Remove @bob from this device"]').trigger('click')
    bodyButton('Remove')!.click()

    await vi.waitFor(() =>
      expect(notifyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          level: 'error',
          title: 'Could not remove account',
          description: 'IndexedDB is full'
        })
      )
    )
    // The confirm stays up — the account is still on the device.
    expect(document.body.textContent).toContain('Remove from this device?')
  })
})

describe('AccountSwitcher — social stats', () => {
  it('shows friends, followers, likes and posts on each row', async () => {
    fetchStatsMock.mockRejectedValue(new Error('offline'))
    registry.accounts.value = [
      account({
        stats: stats({ friends: 12, followers: 1400, likes: 89, posts: 5, reputation: 100 })
      }),
      account({
        userId: 'u2',
        username: 'bob',
        displayName: null,
        stats: stats({ friends: 3, followers: 2400, likes: 10, posts: 2, reputation: 50 })
      })
    ]
    const wrapper = await mount()
    const text = wrapper.text()
    expect(text).toContain('12')
    expect(text).toContain('1.4k')
    expect(text).toContain('89')
    expect(text).toContain('5')
    expect(text).toContain('2.4k')
    expect(wrapper.find('[aria-label="Friends: 12"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Followers: 1.4k"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Likes: 89"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Posts: 5"]').exists()).toBe(true)
  })

  it('keeps a parked row\'s cached friends rather than writing the owner-only 0', async () => {
    registry.accounts.value = [
      account(),
      account({
        userId: 'u2',
        username: 'bob',
        displayName: null,
        stats: stats({ friends: 7, reputation: 1500 })
      })
    ]
    fetchStatsMock.mockImplementation(async (_client, userId) =>
      userId === 'u1'
        ? stats({ friends: 11, reputation: 9999 })
        : stats({ friends: 0, reputation: 0 })
    )
    const wrapper = await mount()
    await vi.waitFor(() => expect(wrapper.find('[aria-label="Friends: 11"]').exists()).toBe(true))
    expect(wrapper.find('[aria-label="Friends: 7"]').exists()).toBe(true)
  })
})

describe('AccountSwitcher — plan and reputation', () => {
  it('shows the live plan for the signed-in account and the cached one for parked rows', async () => {
    registry.accounts.value = [
      account({ planKey: 'free' }), // stale cache — the live balance wins
      account({ userId: 'u2', username: 'bob', displayName: null, planKey: 'supporter' })
    ]
    const wrapper = await mount()
    expect(wrapper.find('[aria-label="Sponsor"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Supporter"]').exists()).toBe(true)
  })

  it('falls back to Free for a parked account that never cached a plan', async () => {
    credits.loaded.value = false
    registry.accounts.value = [account({ userId: 'u9', username: 'zed', displayName: null })]
    auth.userId.value = 'u9'
    const wrapper = await mount()
    expect(wrapper.find('[aria-label="Free"]').exists()).toBe(true)
  })

  it('formats reputation compactly and colours the medallion by level', async () => {
    // A transient stats error must leave the seeded numbers on screen.
    fetchStatsMock.mockRejectedValue(new Error('offline'))
    registry.accounts.value = [
      account({ userId: 'u1', username: 'a', displayName: null, stats: stats({ reputation: 0 }) }),
      account({ userId: 'u2', username: 'b', displayName: null, stats: stats({ reputation: 1500 }) }),
      account({ userId: 'u3', username: 'c', displayName: null, stats: stats({ reputation: 25_000 }) }),
      account({ userId: 'u4', username: 'd', displayName: null, stats: stats({ reputation: 2_500_000 }) })
    ]
    const wrapper = await mount()
    const text = wrapper.text()
    expect(text).toContain('1.5k')
    expect(text).toContain('25k')
    expect(text).toContain('2.5M')

    const levels = wrapper.findAll('.hex').map((h) =>
      h.classes().find((c) => c.startsWith('hex--'))
    )
    expect(levels).toEqual(['hex--bronze', 'hex--gold', 'hex--legend', 'hex--legend'])
  })

  it('keeps a parked row\'s cached reputation rather than writing the owner-only 0', async () => {
    registry.accounts.value = [
      account(),
      account({ userId: 'u2', username: 'bob', displayName: null, stats: stats({ reputation: 1500 }) })
    ]
    // What a non-owner read actually returns for a parked account.
    fetchStatsMock.mockImplementation(async (_client, userId) =>
      userId === 'u1' ? stats({ reputation: 9999 }) : stats({ reputation: 0 })
    )
    const wrapper = await mount()
    // Owner values land for the live account…
    await vi.waitFor(() => expect(wrapper.text()).toContain('10k'))
    // …and the parked account keeps its cached number.
    expect(wrapper.text()).toContain('1.5k')
  })

  it('writes refreshed counts back to the registry, and leaves unchanged rows alone', async () => {
    registry.accounts.value = [account({ stats: stats({ reputation: 5 }), planKey: 'sponsor' })]
    fetchStatsMock.mockResolvedValue(stats({ reputation: 5 }))
    await mount()
    await vi.waitFor(() => expect(fetchStatsMock).toHaveBeenCalled())
    expect(putAccountMock).not.toHaveBeenCalled()

    document.body.innerHTML = ''
    vi.clearAllMocks()
    registry.accounts.value = [account({ userId: 'u5', stats: stats({ reputation: 5 }), planKey: 'sponsor' })]
    auth.userId.value = 'u5'
    fetchStatsMock.mockResolvedValue(stats({ reputation: 42 }))
    await mount()
    await vi.waitFor(() =>
      expect(putAccountMock).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u5', stats: expect.objectContaining({ reputation: 42 }) })
      )
    )
  })
})
