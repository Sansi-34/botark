import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adapterRegistry } from '@adapters/registry'
import { flushWorkspacePersistence, useBotStore } from '@/store/botStore'
import type { Bot, BotAccount } from '@/types'

function seedAccount(platformId: Bot['platformId'], accountId: string) {
  const bot: Bot = {
    id: `bot_${platformId}`,
    name: platformId,
    emoji: '',
    description: '',
    platformId,
    groupId: 'g1',
    accountIds: [accountId],
    activeAccountId: accountId,
    activeSessionId: 'sess_1',
    memory: [],
    notes: '',
    createdAt: 1,
    unread: 0
  }
  const account: BotAccount = {
    id: accountId,
    platformId,
    status: 'online',
    handle: '@user',
    displayName: 'User'
  }
  useBotStore.setState({
    bots: [bot],
    accounts: { [accountId]: account },
    selectedBotId: bot.id,
    messages: {},
    typing: {},
    activity: {}
  })
  return { bot, account }
}

describe('cleanupAccount per-account proxy credential hygiene', () => {
  beforeEach(() => {
    vi.spyOn(adapterRegistry, 'get').mockReturnValue(undefined)
    vi.stubGlobal('localStorage', {
      length: 0,
      key: () => null,
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {}
    })
  })

  afterEach(() => {
    flushWorkspacePersistence()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('clears stored Muse proxy credentials on signOutAccount', async () => {
    const { account } = seedAccount('meta-muse', 'acc_muse_proxy')
    const signOut = vi.fn(async () => undefined)
    const setProxy = vi.fn(async () => ({ mode: 'direct' as const, hasPassword: false }))
    const clearPartition = vi.fn(async () => undefined)
    vi.stubGlobal('window', { electron: { muse: { signOut, setProxy }, webViews: { clearPartition } } })

    await useBotStore.getState().signOutAccount(account.id)

    expect(signOut).toHaveBeenCalledExactlyOnceWith(account.id)
    expect(setProxy).toHaveBeenCalledExactlyOnceWith(account.id, { mode: 'direct' })
    expect(useBotStore.getState().accounts[account.id]).toMatchObject({ status: 'offline', pending: false })
  })

  it('clears stored Muse proxy credentials when an account is deleted via removeAndClearAccount or removeBot', async () => {
    const { bot, account } = seedAccount('meta-muse', 'acc_muse_delete')
    const keepAccount: BotAccount = { id: 'acc_muse_keep', platformId: 'meta-muse', status: 'online', handle: '@keep', displayName: 'Keep' }
    useBotStore.setState((s) => ({
      bots: s.bots.map((b) => (b.id === bot.id ? { ...b, accountIds: [keepAccount.id, account.id] } : b)),
      accounts: { ...s.accounts, [keepAccount.id]: keepAccount }
    }))
    const signOut = vi.fn(async () => undefined)
    const setProxy = vi.fn(async () => ({ mode: 'direct' as const, hasPassword: false }))
    vi.stubGlobal('window', { electron: { muse: { signOut, setProxy } } })

    await useBotStore.getState().removeAndClearAccount(bot.id, account.id)

    expect(signOut).toHaveBeenCalledExactlyOnceWith(account.id)
    expect(setProxy).toHaveBeenCalledExactlyOnceWith(account.id, { mode: 'direct' })
    expect(useBotStore.getState().accounts[account.id]).toBeUndefined()
    expect(useBotStore.getState().accounts[keepAccount.id]).toBeDefined()

    await useBotStore.getState().removeBot(bot.id)

    expect(signOut).toHaveBeenCalledTimes(2)
    expect(signOut).toHaveBeenLastCalledWith(keepAccount.id)
    expect(setProxy).toHaveBeenCalledTimes(2)
    expect(setProxy).toHaveBeenLastCalledWith(keepAccount.id, { mode: 'direct' })
  })

  it('clears shared per-account proxy credentials for non-Muse accounts on sign-out', async () => {
    const { account } = seedAccount('hark', 'acc_hark_proxy')
    const clearAuth = vi.fn(async () => ({ signedIn: false as const }))
    const clearPartition = vi.fn(async () => undefined)
    const setProxy = vi.fn(async () => ({ mode: 'direct' as const, hasPassword: false }))
    vi.stubGlobal('window', {
      electron: { hark: { clearAuth }, webViews: { clearPartition }, muse: { setProxy } }
    })

    await useBotStore.getState().signOutAccount(account.id)

    expect(clearAuth).toHaveBeenCalledExactlyOnceWith(account.id)
    expect(setProxy).toHaveBeenCalledExactlyOnceWith(account.id, { mode: 'direct' })
  })

  it('still completes sign-out and clears pending when proxy cleanup rejects', async () => {
    const { account } = seedAccount('meta-muse', 'acc_muse_proxy_err')
    const signOut = vi.fn(async () => undefined)
    const setProxy = vi.fn(async () => { throw new Error('proxy store locked') })
    vi.stubGlobal('window', { electron: { muse: { signOut, setProxy } } })

    await useBotStore.getState().signOutAccount(account.id)

    expect(setProxy).toHaveBeenCalledExactlyOnceWith(account.id, { mode: 'direct' })
    const updated = useBotStore.getState().accounts[account.id]
    expect(updated?.status).toBe('offline')
    expect(updated?.pending).toBeFalsy()
  })

  it('clears Muse proxy credentials in finally even when muse.signOut rejects', async () => {
    const { account } = seedAccount('meta-muse', 'acc_muse_signout_err')
    const signOut = vi.fn(async () => { throw new Error('muse signOut IPC failed') })
    const setProxy = vi.fn(async () => ({ mode: 'direct' as const, hasPassword: false }))
    vi.stubGlobal('window', { electron: { muse: { signOut, setProxy } } })

    await useBotStore.getState().signOutAccount(account.id)

    expect(signOut).toHaveBeenCalledExactlyOnceWith(account.id)
    expect(setProxy).toHaveBeenCalledExactlyOnceWith(account.id, { mode: 'direct' })
    const updated = useBotStore.getState().accounts[account.id]
    expect(updated?.statusDetail).toContain('muse signOut IPC failed')
    expect(updated?.pending).toBeFalsy()
  })

  it('clears shared proxy credentials in finally even when platform clearAuth rejects', async () => {
    const { account } = seedAccount('hark', 'acc_hark_clearauth_err')
    const clearAuth = vi.fn(async () => { throw new Error('hark clearAuth failed') })
    const clearPartition = vi.fn(async () => undefined)
    const setProxy = vi.fn(async () => ({ mode: 'direct' as const, hasPassword: false }))
    vi.stubGlobal('window', {
      electron: { hark: { clearAuth }, webViews: { clearPartition }, muse: { setProxy } }
    })

    await useBotStore.getState().signOutAccount(account.id)

    expect(clearAuth).toHaveBeenCalledExactlyOnceWith(account.id)
    expect(clearPartition).toHaveBeenCalledExactlyOnceWith(account.id)
    expect(setProxy).toHaveBeenCalledExactlyOnceWith(account.id, { mode: 'direct' })
    const updated = useBotStore.getState().accounts[account.id]
    expect(updated?.statusDetail).toContain('hark clearAuth failed')
    expect(updated?.pending).toBeFalsy()
  })
})
