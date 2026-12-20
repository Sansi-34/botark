import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { DISPATCH_MCP_CHANNEL, type DispatchMcpRequest, type DispatchMcpStateView } from '@shared/dispatchMcp'

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  handle: vi.fn(),
  userDataDir: '',
  runGrokRpc: vi.fn(),
  startTunnel: vi.fn()
}))

vi.mock('./cloudflaredTunnel', () => ({
  startCloudflaredQuickTunnel: mocks.startTunnel
}))

vi.mock('electron', () => ({
  BrowserWindow: {},
  ipcMain: { handle: mocks.handle },
  dialog: { showMessageBox: mocks.confirm },
  app: { getPath: () => mocks.userDataDir, getLocale: () => 'en-US', isReady: () => false }
}))

vi.mock('../grok/grokRpc', () => ({ runGrokRpc: mocks.runGrokRpc }))
vi.mock('../grok/grokSandAuth', () => ({
  listGrokAccountIds: () => ['acc-1'],
  loadGrokCredential: async () => ({ tokens: { accessToken: 'tok', selectedTeamId: 'team-1' } }),
  extractAccountHandleFromJwt: () => 'alice@example.com'
}))

import {
  hashDispatchToken
} from './dispatchServer'
import {
  maybeStartDispatchConnectorFromEnv,
  readDispatchServerEnvConfig,
  registerDispatchMcpIpc,
  resetDispatchMcpForTests,
  setDispatchIdleTimeoutMs,
  setDispatchTunnelEnabled,
  stopDispatchConnector
} from './dispatchIpc'

const sender = { mainFrame: {} }
const win = { webContents: sender, isDestroyed: () => false }

let registeredHandler: ((event: unknown, request: DispatchMcpRequest) => Promise<unknown>) | undefined

function ipc(
  request: DispatchMcpRequest,
  eventOverride?: { sender: unknown; senderFrame: unknown }
): Promise<DispatchMcpStateView> {
  registeredHandler ??= mocks.handle.mock.calls.find((call) => call[0] === DISPATCH_MCP_CHANNEL)?.[1]
  if (!registeredHandler) throw new Error('IPC handler not registered')
  return registeredHandler(eventOverride ?? { sender, senderFrame: sender.mainFrame }, request) as Promise<DispatchMcpStateView>
}

describe('dispatch MCP IPC controller', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'botark-dispatch-ipc-'))
    mocks.userDataDir = tempDir
    mocks.handle.mockReset()
    mocks.confirm.mockReset()
    mocks.confirm.mockResolvedValue({ response: 1 })
    mocks.runGrokRpc.mockReset()
    mocks.startTunnel.mockReset()
    resetDispatchMcpForTests()
    setDispatchTunnelEnabled(false)
    setDispatchIdleTimeoutMs(15 * 60 * 1000)
    registerDispatchMcpIpc(() => win as unknown as BrowserWindow)
  })

  afterEach(async () => {
    setDispatchIdleTimeoutMs(15 * 60 * 1000)
    await stopDispatchConnector()
    resetDispatchMcpForTests()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('rejects IPC calls from non-main frames or foreign senders', async () => {
    await expect(ipc({ op: 'getState' }, { sender: {}, senderFrame: sender.mainFrame })).rejects.toThrow(
      'Desktop window required'
    )
    await expect(ipc({ op: 'getState' }, { sender, senderFrame: {} })).rejects.toThrow('Desktop window required')
  })

  it('requires an allowlist and user consent before starting, and auto-closes when idle', async () => {
    const empty = await ipc({ op: 'start' })
    expect(empty.runtime.running).toBe(false)
    expect(empty.runtime.error).toBeTruthy()
    expect(mocks.confirm).not.toHaveBeenCalled()

    await ipc({ op: 'setAllowlist', targets: [{ accountId: 'acc-1', agentId: 'agent-1' }] })
    setDispatchTunnelEnabled(true)
    mocks.confirm.mockResolvedValueOnce({ response: 0 })
    const canceled = await ipc({ op: 'start' })
    expect(canceled.runtime.running).toBe(false)
    expect(mocks.confirm).toHaveBeenCalledTimes(1)

    setDispatchTunnelEnabled(false)
    setDispatchIdleTimeoutMs(80)
    const started = await ipc({ op: 'start' })
    expect(started.runtime.running).toBe(true)
    expect(started.runtime.mcpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    expect(started.token).toMatch(/^[A-Za-z0-9_-]{43}$/)

    await new Promise((resolve) => setTimeout(resolve, 150))
    const after = await ipc({ op: 'getState' })
    expect(after.runtime.running).toBe(false)
  })

  it('rotates tokens and invalidates the previous token immediately', async () => {
    await ipc({ op: 'setAllowlist', targets: [{ accountId: 'acc-1', agentId: 'agent-1' }] })
    const started = await ipc({ op: 'start' })
    const firstToken = started.token!

    const beforeRotate = await fetch(started.runtime.mcpUrl!, {
      method: 'POST',
      headers: { Authorization: `Bearer ${firstToken}` },
      body: '{}'
    })
    expect(beforeRotate.status).not.toBe(401)

    const rotated = await ipc({ op: 'rotateToken' })
    expect(rotated.token).toBeTruthy()
    expect(rotated.token).not.toBe(firstToken)

    const oldTokenRes = await fetch(started.runtime.mcpUrl!, {
      method: 'POST',
      headers: { Authorization: `Bearer ${firstToken}` },
      body: '{}'
    })
    expect(oldTokenRes.status).toBe(401)

    const revealed = await ipc({ op: 'revealToken' })
    expect(revealed.token).toBe(rotated.token)
  })

  it('parses server-mode env config safely and rejects invalid ports or short tokens', () => {
    const defaults = readDispatchServerEnvConfig({})
    expect(defaults).toEqual({
      autostart: false,
      persistent: false,
      tunnel: false,
      host: '127.0.0.1',
      port: 0
    })

    const rawToken = 'super-secret-server-token-123456'
    const custom = readDispatchServerEnvConfig({
      BOTARK_DISPATCH_AUTOSTART: 'true',
      BOTARK_DISPATCH_PERSISTENT: '1',
      BOTARK_DISPATCH_HOST: '127.0.0.1',
      BOTARK_DISPATCH_PORT: '18765',
      BOTARK_DISPATCH_TOKEN: rawToken
    })
    expect(custom.autostart).toBe(true)
    expect(custom.persistent).toBe(true)
    expect(custom.tunnel).toBe(false)
    expect(custom.port).toBe(18765)
    expect(custom.tokenSha256).toBe(hashDispatchToken(rawToken))

    const idleZero = readDispatchServerEnvConfig({
      BOTARK_DISPATCH_IDLE_TIMEOUT_MS: '0',
      BOTARK_DISPATCH_PORT: '99999',
      BOTARK_DISPATCH_TOKEN: 'short'
    })
    expect(idleZero.persistent).toBe(true)
    expect(idleZero.port).toBe(0)
    expect(idleZero.tokenSha256).toBeUndefined()
    expect(idleZero.tokenWarning).toBeTruthy()
  })

  it('autostarts persistently from env without closing on idle and refuses to start without a token', async () => {
    expect(await maybeStartDispatchConnectorFromEnv({})).toBeNull()

    await ipc({ op: 'setAllowlist', targets: [{ accountId: 'acc-1', agentId: 'agent-1' }] })
    const missingToken = await maybeStartDispatchConnectorFromEnv({
      BOTARK_DISPATCH_AUTOSTART: '1',
      BOTARK_DISPATCH_PERSISTENT: '1'
    })
    expect(missingToken?.runtime.running).toBe(false)
    expect(missingToken?.runtime.error).toContain('BOTARK_DISPATCH_TOKEN_SHA256')

    setDispatchIdleTimeoutMs(50)
    const serverToken = 'server-mode-bearer-token-abcdef123456'
    const started = await maybeStartDispatchConnectorFromEnv({
      BOTARK_DISPATCH_AUTOSTART: '1',
      BOTARK_DISPATCH_PERSISTENT: '1',
      BOTARK_DISPATCH_TOKEN_SHA256: hashDispatchToken(serverToken)
    })
    expect(started?.runtime.running).toBe(true)
    expect(started?.runtime.expiresAt).toBeUndefined()
    expect(started?.token).toBeUndefined()

    await new Promise((resolve) => setTimeout(resolve, 120))
    const stillRunning = await ipc({ op: 'getState' })
    expect(stillRunning.runtime.running).toBe(true)
    expect(stillRunning.runtime.expiresAt).toBeUndefined()

    const healthUrl = started!.runtime.mcpUrl!.replace(/\/mcp$/, '/healthz')
    expect((await fetch(healthUrl)).status).toBe(200)

    const authCheck = await fetch(started!.runtime.mcpUrl!, {
      method: 'POST',
      headers: { Authorization: `Bearer ${serverToken}` },
      body: '{}'
    })
    expect(authCheck.status).not.toBe(401)
  })

  it('does not leave the connector running when stopped while tunnel startup is pending', async () => {
    await ipc({ op: 'setAllowlist', targets: [{ accountId: 'acc-1', agentId: 'agent-1' }] })
    setDispatchTunnelEnabled(true)
    let resolveConfirm!: (value: { response: number }) => void
    mocks.confirm.mockImplementationOnce(() => new Promise((resolve) => { resolveConfirm = resolve }))

    const startingDuringConfirm = ipc({ op: 'start' })
    await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1))
    await ipc({ op: 'stop' })
    resolveConfirm({ response: 1 })
    expect((await startingDuringConfirm).runtime.running).toBe(false)
    expect(mocks.startTunnel).not.toHaveBeenCalled()

    const kill = vi.fn()
    let resolveTunnel!: (handle: unknown) => void
    mocks.startTunnel.mockImplementationOnce(() => new Promise((resolve) => { resolveTunnel = resolve }))
    const startingDuringTunnel = ipc({ op: 'start' })
    await vi.waitFor(() => expect(mocks.startTunnel).toHaveBeenCalledTimes(1))
    const stopped = await ipc({ op: 'stop' })
    expect(stopped.runtime.running).toBe(false)

    resolveTunnel({
      publicUrl: 'https://fixture.trycloudflare.com',
      proc: { kill, once: vi.fn(), exitCode: null }
    })
    const late = await startingDuringTunnel
    expect(late.runtime.running).toBe(false)
    expect(kill).toHaveBeenCalledTimes(1)
    expect((await ipc({ op: 'getState' })).runtime.running).toBe(false)
  })
})
