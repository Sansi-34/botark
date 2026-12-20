import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  proxyFetch: vi.fn(),
  wakeSpy: vi.fn(),
  waitSpy: vi.fn(),
  wakeCallsAtFinish: -1,
  replaceCredentials: vi.fn(async (accountId: string, resolver: () => unknown, opts?: { committed?: (cred: unknown) => void }) => {
    state.wakeCallsAtFinish = state.wakeSpy.mock.calls.length
    const tokens = resolver()
    const cred = { accountId, tokens }
    opts?.committed?.(cred)
    return cred
  })
}))

class FakeBrowserWindow extends EventEmitter {
  static instances: FakeBrowserWindow[] = []
  destroyed = false
  webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: vi.fn(),
    executeJavaScript: vi.fn(async () => ''),
    getURL: vi.fn(() => 'https://cursor.com/loginDeepControl'),
    isDestroyed: () => this.destroyed
  })

  constructor(_opts?: unknown) {
    super()
    FakeBrowserWindow.instances.push(this)
  }

  isDestroyed() {
    return this.destroyed
  }

  async loadURL(_url: string) {}

  close() {
    if (this.destroyed) return
    this.destroyed = true
    this.emit('closed')
  }

  show() {}
  focus() {}
}

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/botark-grok-login-test' },
  BrowserWindow: FakeBrowserWindow,
  session: {
    fromPartition: () => ({
      cookies: { get: vi.fn(async () => []) }
    })
  },
  shell: { openExternal: vi.fn(async () => undefined) }
}))
vi.mock('../appIcon', () => ({ getAppWindowIcon: () => undefined }))
vi.mock('../googleOAuthUaGuard', () => ({
  attachGoogleOAuthWebContentsGuard: () => undefined,
  buildGoogleFallbackBannerScript: () => '',
  GOOGLE_BLOCK_CHECK_SCRIPT: '',
  installGoogleOAuthHeaderGuard: () => undefined,
  isGoogleBlockedOrPasskeyText: () => false
}))
vi.mock('../muse/accountProxy', () => ({
  loadAccountProxyUrl: async () => undefined,
  applyProxyToPartition: async () => undefined,
  ProxyConfigUnreadableError: class ProxyConfigUnreadableError extends Error {}
}))
vi.mock('../proxyTransport', () => ({
  proxyFetch: state.proxyFetch,
  proxyWsAgent: () => undefined
}))
vi.mock('./grokMachineId', () => ({ getOrCreateGrokMachineId: () => 'machine-fixture' }))
vi.mock('./grokSandAuth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./grokSandAuth')>()
  return {
    ...actual,
    createSandPollWake: () => {
      const wake = actual.createSandPollWake()
      return {
        wake: () => {
          state.wakeSpy()
          wake.wake()
        },
        wait: (ms: number) => {
          state.waitSpy(ms)
          return wake.wait(ms)
        }
      }
    },
    replaceGrokCredentials: state.replaceCredentials
  }
})

const { cancelGrokLogin, openGrokLoginWindow } = await import('./grokLogin')

beforeEach(() => {
  FakeBrowserWindow.instances.length = 0
  state.wakeSpy.mockClear()
  state.waitSpy.mockClear()
  state.wakeCallsAtFinish = -1
  state.replaceCredentials.mockClear()
  state.proxyFetch.mockReset()
  state.proxyFetch.mockImplementation((_proxy: unknown, _url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      if (!init?.signal) return
      init.signal.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
    })
  )
})

afterEach(() => {
  for (const win of FakeBrowserWindow.instances) win.close()
  vi.useRealTimers()
})

describe('openGrokLoginWindow poll cancellation', () => {
  it('aborts an in-flight /auth/poll request immediately when the login window closes', async () => {
    const events: unknown[] = []
    const { onGrokAuthCaptured } = await import('./grokLogin')
    const off = onGrokAuthCaptured((ev) => events.push(ev))
    try {
      await openGrokLoginWindow('acc-window-close')
      await vi.waitFor(() => expect(state.proxyFetch).toHaveBeenCalledOnce())
      const signal = state.proxyFetch.mock.calls[0]![2]?.signal
      expect(signal?.aborted).toBe(false)

      const win = FakeBrowserWindow.instances[0]!
      win.close()

      await vi.waitFor(() => expect(signal?.aborted).toBe(true), { timeout: 150 })
      expect(events).toEqual([{ accountId: 'acc-window-close', signedIn: false, windowClosed: true }])
    } finally {
      off()
    }
  })

  it('aborts an in-flight /auth/poll request immediately on cancelGrokLogin', async () => {
    await openGrokLoginWindow('acc-cancel')
    await vi.waitFor(() => expect(state.proxyFetch).toHaveBeenCalledOnce())
    const signal = state.proxyFetch.mock.calls[0]![2]?.signal
    expect(signal?.aborted).toBe(false)

    cancelGrokLogin('acc-cancel')

    await vi.waitFor(() => expect(signal?.aborted).toBe(true), { timeout: 150 })
  })

  it('wakes the poll backoff wait inside finish() so no wake timer stays pending after login completes', async () => {
    vi.useFakeTimers()
    const events: unknown[] = []
    const { onGrokAuthCaptured } = await import('./grokLogin')
    const off = onGrokAuthCaptured((ev) => events.push(ev))
    const jwt = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ sub: 'u-finish', email: 'finish@grok.com' })).toString('base64url')}.signature_padding_value_for_valid_length_12345`
    let calls = 0
    state.proxyFetch.mockImplementation(async () => {
      calls += 1
      if (calls === 1) return new Response('not ready', { status: 404 })
      return Response.json({ accessToken: jwt, refreshToken: 'rt-finish' })
    })

    try {
      await openGrokLoginWindow('acc-finish-wake', undefined, { openInBrowser: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(state.waitSpy).toHaveBeenCalledOnce()
      expect(state.wakeSpy).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1_100)

      expect(events).toEqual([expect.objectContaining({ accountId: 'acc-finish-wake', signedIn: true })])
      expect(state.wakeCallsAtFinish).toBe(1)
      expect(state.wakeSpy).toHaveBeenCalledOnce()
    } finally {
      off()
    }
  })
})
