import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UPDATE_CHANNELS, type UpdateStatusEvent } from '@shared/ipc'

const state = vi.hoisted(() => ({
  isPackaged: true,
  version: '0.22.1',
  platform: 'linux' as NodeJS.Platform,
  appImage: '/opt/BotArk.AppImage' as string | undefined,
  hasUpdateConfig: true
}))

const autoUpdaterMock = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const emitter = new EventEmitter()
  return Object.assign(emitter, {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: true,
    logger: null as unknown,
    checkForUpdates: vi.fn(),
    quitAndInstall: vi.fn()
  })
})

const handlers = new Map<string, (...args: unknown[]) => unknown>()
const sentEvents: UpdateStatusEvent[] = []
const openExternal = vi.fn(async () => undefined)
const originalPlatform = process.platform
const originalResourcesPath = process.resourcesPath
const originalAppImage = process.env['APPIMAGE']
const originalFetch = globalThis.fetch

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    existsSync: (path: string) => String(path).endsWith('app-update.yml') ? state.hasUpdateConfig : actual.existsSync(path)
  }
})

vi.mock('electron', () => ({
  app: {
    get isPackaged() { return state.isPackaged },
    getVersion: () => state.version
  },
  BrowserWindow: {
    getAllWindows: () => [{
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (_channel: string, event: UpdateStatusEvent) => { sentEvents.push(event) }
      }
    }]
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler)
  },
  shell: { openExternal }
}))

vi.mock('electron-updater', () => ({ autoUpdater: autoUpdaterMock }))
vi.mock('./securityVault', () => ({ inspectMacCodeSignature: vi.fn(async () => ({ codeSigned: true })) }))

async function loadUpdater() {
  vi.resetModules()
  handlers.clear()
  autoUpdaterMock.removeAllListeners()
  autoUpdaterMock.checkForUpdates.mockReset()
  autoUpdaterMock.quitAndInstall.mockReset()
  const mod = await import('./updater')
  mod.registerUpdaterIpc()
  mod.startAutoUpdater()
  await Promise.resolve()
  await Promise.resolve()
  return mod
}

beforeEach(() => {
  sentEvents.length = 0
  openExternal.mockClear()
  state.isPackaged = true
  state.version = '0.22.1'
  state.platform = 'linux'
  state.appImage = '/opt/BotArk.AppImage'
  state.hasUpdateConfig = true
  Object.defineProperty(process, 'platform', { get: () => state.platform, configurable: true })
  Object.defineProperty(process, 'resourcesPath', { value: '/tmp/BotArk-resources', configurable: true })
  if (state.appImage === undefined) delete process.env['APPIMAGE']
  else process.env['APPIMAGE'] = state.appImage
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  Object.defineProperty(process, 'resourcesPath', { value: originalResourcesPath, configurable: true })
  if (originalAppImage === undefined) delete process.env['APPIMAGE']
  else process.env['APPIMAGE'] = originalAppImage
  globalThis.fetch = originalFetch
  vi.useRealTimers()
})

describe('updater', () => {
  it('offers the stable release to prerelease installs via the GitHub fallback on Linux deb', async () => {
    state.appImage = undefined
    delete process.env['APPIMAGE']
    state.version = '0.22.1-beta.1'
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({
      tag_name: 'v0.22.1',
      prerelease: false,
      draft: false,
      body: 'Stable release'
    }), { status: 200 })) as unknown as typeof fetch

    await loadUpdater()
    await handlers.get(UPDATE_CHANNELS.check)!({})

    expect(sentEvents).toContainEqual(expect.objectContaining({
      type: 'available',
      version: '0.22.1',
      manualInstall: true
    }))
  })

  it('falls back to manual download instead of staying stuck when AppImage install fails', async () => {
    await loadUpdater()
    autoUpdaterMock.emit('update-available', { version: '0.23.0', releaseNotes: 'notes' })
    autoUpdaterMock.emit('update-downloaded', { version: '0.23.0', releaseNotes: 'notes' })
    sentEvents.length = 0

    autoUpdaterMock.quitAndInstall.mockImplementationOnce(() => {
      autoUpdaterMock.emit('error', new Error("EACCES: permission denied, unlink '/opt/BotArk.AppImage'"))
    })
    await handlers.get(UPDATE_CHANNELS.install)!({})

    expect(sentEvents).toContainEqual(expect.objectContaining({
      type: 'available',
      version: '0.23.0',
      manualInstall: true
    }))

    // electron-updater latches quitAndInstallCalled after a failed install; the next
    // click must open the release page rather than invoking a latched no-op again.
    await handlers.get(UPDATE_CHANNELS.install)!({})
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
    expect(openExternal).toHaveBeenCalledWith('https://github.com/qybaihe/botark/releases/tag/v0.23.0')
  })

  it('surfaces background download failures so the banner does not stay stuck on downloading', async () => {
    vi.useFakeTimers()
    await loadUpdater()
    autoUpdaterMock.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdaterMock.emit('update-available', { version: '0.23.0' })
      const error = new Error('net::ERR_CONNECTION_RESET')
      autoUpdaterMock.emit('error', error)
      return {
        isUpdateAvailable: true,
        updateInfo: { version: '0.23.0' },
        downloadPromise: Promise.reject(error)
      }
    })
    await vi.advanceTimersByTimeAsync(8_000)
    for (let i = 0; i < 5; i++) await Promise.resolve()

    expect(sentEvents).toContainEqual(expect.objectContaining({
      type: 'error',
      message: expect.stringContaining('ERR_CONNECTION_RESET')
    }))

    // Download did not complete, so Install falls back to the release page rather than quitAndInstall.
    await handlers.get(UPDATE_CHANNELS.install)!({})
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    expect(openExternal).toHaveBeenCalledWith('https://github.com/qybaihe/botark/releases/tag/v0.23.0')
  })

  it.each(['linux', 'darwin'] as const)('keeps an already-downloaded update installable on %s when a later check fails transiently', async (platform) => {
    state.platform = platform
    await loadUpdater()
    autoUpdaterMock.emit('update-available', { version: '0.23.0' })
    autoUpdaterMock.emit('update-downloaded', { version: '0.23.0' })

    autoUpdaterMock.checkForUpdates.mockImplementationOnce(async () => {
      const error = new Error('HttpError: 403 rate limit on update manifest')
      autoUpdaterMock.emit('error', error)
      throw error
    })
    globalThis.fetch = vi.fn(async () => new Response('rate limited', { status: 403 })) as unknown as typeof fetch

    await handlers.get(UPDATE_CHANNELS.check)!({})
    expect(sentEvents).not.toContainEqual(expect.objectContaining({ type: 'available', manualInstall: true }))

    await handlers.get(UPDATE_CHANNELS.install)!({})
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('does not downgrade an already-downloaded native update when GitHub fallback reports the same version', async () => {
    await loadUpdater()
    autoUpdaterMock.emit('update-available', { version: '0.23.0' })
    autoUpdaterMock.emit('update-downloaded', { version: '0.23.0' })
    sentEvents.length = 0

    autoUpdaterMock.checkForUpdates.mockImplementationOnce(async () => {
      const error = new Error('net::ERR_CONNECTION_TIMED_OUT')
      autoUpdaterMock.emit('error', error)
      throw error
    })
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({
      tag_name: 'v0.23.0',
      prerelease: false,
      draft: false
    }), { status: 200 })) as unknown as typeof fetch

    await handlers.get(UPDATE_CHANNELS.check)!({})
    expect(sentEvents).not.toContainEqual(expect.objectContaining({ type: 'available', manualInstall: true }))
    expect(sentEvents.at(-1)).toEqual(expect.objectContaining({ type: 'downloaded', version: '0.23.0' }))

    await handlers.get(UPDATE_CHANNELS.install)!({})
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('does not pop a spurious error toast when a background manifest check fails and GitHub fallback succeeds', async () => {
    vi.useFakeTimers()
    await loadUpdater()
    autoUpdaterMock.checkForUpdates.mockImplementationOnce(async () => {
      const error = new Error('HttpError: 403 API rate limit exceeded for latest-linux.yml')
      autoUpdaterMock.emit('error', error)
      throw error
    })
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({
      tag_name: 'v0.22.1',
      prerelease: false,
      draft: false
    }), { status: 200 })) as unknown as typeof fetch

    await vi.advanceTimersByTimeAsync(8_000)
    for (let i = 0; i < 5; i++) await Promise.resolve()

    expect(globalThis.fetch).toHaveBeenCalledOnce()
    expect(sentEvents).not.toContainEqual(expect.objectContaining({ type: 'error' }))
  })
})
