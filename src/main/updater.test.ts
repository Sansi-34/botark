import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UPDATE_CHANNELS, type UpdateStatusEvent } from '@shared/ipc'
import {
  UPDATE_CHECK_PREFERENCES_FILE,
  UPDATE_PREFERENCES_FILE,
  UPDATE_WINDOW_CHANNELS,
  type UpdatePromptInfo
} from '@shared/updatePrompt'

const mocks = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')

  class FakeWebContents extends EventEmitter {
    readonly mainFrame = { id: 'main' }
    destroyed = false
    sent: Array<{ channel: string; payload: unknown }> = []
    isDestroyed(): boolean {
      return this.destroyed
    }
    setWindowOpenHandler(): void {}
    send(channel: string, payload: unknown): void {
      this.sent.push({ channel, payload })
    }
  }

  class FakeBrowserWindow extends EventEmitter {
    static popups: FakeBrowserWindow[] = []
    readonly webContents = new FakeWebContents()
    destroyed = false
    visible = false
    constructor(readonly options: Record<string, unknown> = {}) {
      super()
      FakeBrowserWindow.popups.push(this)
    }
    isDestroyed(): boolean {
      return this.destroyed
    }
    isVisible(): boolean {
      return this.visible
    }
    show(): void {
      this.visible = true
    }
    focus(): void {}
    setAlwaysOnTop(): void {}
    setTitle(): void {}
    async loadFile(): Promise<void> {}
    async loadURL(): Promise<void> {}
    close(): void {
      if (this.destroyed) return
      this.emit('close', { preventDefault: () => undefined })
      this.destroy()
    }
    destroy(): void {
      if (this.destroyed) return
      this.destroyed = true
      this.webContents.destroyed = true
      this.emit('closed')
    }
  }

  const emitter = new EventEmitter()
  const autoUpdater = Object.assign(emitter, {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: true,
    logger: null as unknown,
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(async () => undefined),
    quitAndInstall: vi.fn()
  })

  return {
    FakeBrowserWindow,
    autoUpdater,
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    sentEvents: [] as UpdateStatusEvent[],
    openExternal: vi.fn(async () => undefined),
    state: {
      isPackaged: true,
      version: '0.22.1',
      platform: 'linux' as NodeJS.Platform,
      appImage: '/opt/BotArk.AppImage' as string | undefined,
      hasUpdateConfig: true,
      userDataDir: ''
    },
    mainWindow: { webContents: { mainFrame: { id: 'primary-main' }, isDestroyed: () => false }, isDestroyed: () => false }
  }
})

const { autoUpdater: autoUpdaterMock, handlers, sentEvents, openExternal, state } = mocks
const originalPlatform = process.platform
const originalResourcesPath = process.resourcesPath
const originalAppImage = process.env['APPIMAGE']
const originalFetch = globalThis.fetch

const mainEvent = () => ({ sender: mocks.mainWindow.webContents, senderFrame: mocks.mainWindow.webContents.mainFrame })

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
    getVersion: () => state.version,
    getName: () => 'BotArk',
    getLocale: () => 'en-US',
    getPath: () => state.userDataDir
  },
  BrowserWindow: Object.assign(mocks.FakeBrowserWindow, {
    getAllWindows: () => [{
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (_channel: string, event: UpdateStatusEvent) => { sentEvents.push(event) }
      }
    }]
  }),
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel)
  },
  shell: { openExternal },
  nativeImage: undefined
}))

vi.mock('electron-updater', () => ({ autoUpdater: autoUpdaterMock }))
vi.mock('./securityVault', () => ({ inspectMacCodeSignature: vi.fn(async () => ({ codeSigned: true })) }))

async function loadUpdater() {
  vi.resetModules()
  handlers.clear()
  mocks.FakeBrowserWindow.popups = []
  autoUpdaterMock.removeAllListeners()
  autoUpdaterMock.checkForUpdates.mockReset()
  autoUpdaterMock.downloadUpdate.mockReset()
  autoUpdaterMock.downloadUpdate.mockResolvedValue(undefined)
  autoUpdaterMock.quitAndInstall.mockReset()
  const mod = await import('./updater')
  mod.registerUpdaterIpc(() => mocks.mainWindow as unknown as Electron.BrowserWindow)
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
  state.userDataDir = mkdtempSync(join(tmpdir(), 'botark-updater-test-'))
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
  rmSync(state.userDataDir, { recursive: true, force: true })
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
    await handlers.get(UPDATE_CHANNELS.check)!(mainEvent())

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
    await handlers.get(UPDATE_CHANNELS.install)!(mainEvent())

    expect(sentEvents).toContainEqual(expect.objectContaining({
      type: 'available',
      version: '0.23.0',
      manualInstall: true
    }))

    // electron-updater latches quitAndInstallCalled after a failed install; the next
    // click must open the release page rather than invoking a latched no-op again.
    await handlers.get(UPDATE_CHANNELS.install)!(mainEvent())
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
    await handlers.get(UPDATE_CHANNELS.install)!(mainEvent())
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

    await handlers.get(UPDATE_CHANNELS.check)!(mainEvent())
    expect(sentEvents).not.toContainEqual(expect.objectContaining({ type: 'available', manualInstall: true }))

    await handlers.get(UPDATE_CHANNELS.install)!(mainEvent())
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

    await handlers.get(UPDATE_CHANNELS.check)!(mainEvent())
    expect(sentEvents).not.toContainEqual(expect.objectContaining({ type: 'available', manualInstall: true }))
    expect(sentEvents.at(-1)).toEqual(expect.objectContaining({ type: 'downloaded', version: '0.23.0' }))

    await handlers.get(UPDATE_CHANNELS.install)!(mainEvent())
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

  it('opens the dedicated popup once per version per session with sanitized release notes', async () => {
    const { getUpdateWindow } = await import('./updateWindow')
    await loadUpdater()
    autoUpdaterMock.emit('update-available', {
      version: '0.23.0',
      releaseNotes: '<h2>New</h2><script>alert(1)</script><ul><li>Popup window</li></ul>'
    })

    expect(mocks.FakeBrowserWindow.popups).toHaveLength(1)
    const popup = mocks.FakeBrowserWindow.popups[0]!
    const info = (await handlers.get(UPDATE_WINDOW_CHANNELS.getInfo)!({
      sender: popup.webContents,
      senderFrame: popup.webContents.mainFrame
    })) as UpdatePromptInfo
    expect(info).toMatchObject({ appName: 'BotArk', currentVersion: '0.22.1', version: '0.23.0', manualInstall: false })
    expect(info.releaseNotes).not.toContain('alert')
    expect(info.releaseNotes).toContain('- Popup window')

    // Closing via X snoozes ("Remind me later"); a periodic re-check must not reopen it.
    popup.close()
    expect(getUpdateWindow()).toBeNull()
    autoUpdaterMock.emit('update-available', { version: '0.23.0' })
    expect(mocks.FakeBrowserWindow.popups).toHaveLength(1)
    const prefs = JSON.parse(readFileSync(join(state.userDataDir, UPDATE_PREFERENCES_FILE), 'utf8'))
    expect(prefs.snoozedVersion).toBe('0.23.0')
  })

  it('persists "Skip this version", suppresses that version on background checks, but manual checks still show it', async () => {
    await loadUpdater()
    autoUpdaterMock.emit('update-available', { version: '0.23.0', releaseNotes: 'notes' })
    const popup = mocks.FakeBrowserWindow.popups[0]!
    await handlers.get(UPDATE_WINDOW_CHANNELS.skipVersion)!({
      sender: popup.webContents,
      senderFrame: popup.webContents.mainFrame
    })
    expect(popup.isDestroyed()).toBe(true)
    expect(JSON.parse(readFileSync(join(state.userDataDir, UPDATE_PREFERENCES_FILE), 'utf8'))).toEqual({
      skippedVersion: '0.23.0'
    })

    // Background check for the skipped version: no popup.
    autoUpdaterMock.emit('update-available', { version: '0.23.0' })
    expect(mocks.FakeBrowserWindow.popups).toHaveLength(1)

    // Manual check still surfaces the skipped update with a "previously skipped" flag.
    autoUpdaterMock.checkForUpdates.mockImplementationOnce(async () => {
      autoUpdaterMock.emit('update-available', { version: '0.23.0', releaseNotes: 'notes' })
      return { isUpdateAvailable: true, updateInfo: { version: '0.23.0' }, downloadPromise: Promise.resolve([]) }
    })
    await handlers.get(UPDATE_CHANNELS.check)!(mainEvent())
    expect(mocks.FakeBrowserWindow.popups).toHaveLength(2)
    const reopened = mocks.FakeBrowserWindow.popups[1]!
    const info = (await handlers.get(UPDATE_WINDOW_CHANNELS.getInfo)!({
      sender: reopened.webContents,
      senderFrame: reopened.webContents.mainFrame
    })) as UpdatePromptInfo
    expect(info.wasSkipped).toBe(true)

    // A newer version prompts again even in a fresh session.
    reopened.close()
    const mod = await loadUpdater()
    void mod
    autoUpdaterMock.emit('update-available', { version: '0.24.0' })
    expect(mocks.FakeBrowserWindow.popups).toHaveLength(1)
  })

  it('does not carry stale release notes from a previous version into a release without notes', async () => {
    await loadUpdater()
    autoUpdaterMock.emit('update-available', { version: '0.28.0', releaseNotes: '<p>0.28 highlights</p>' })
    const first = mocks.FakeBrowserWindow.popups[0]!
    const firstInfo = (await handlers.get(UPDATE_WINDOW_CHANNELS.getInfo)!({
      sender: first.webContents,
      senderFrame: first.webContents.mainFrame
    })) as UpdatePromptInfo
    expect(firstInfo.releaseNotes).toBe('0.28 highlights')
    first.close()

    autoUpdaterMock.emit('update-available', { version: '0.29.0' })
    expect(mocks.FakeBrowserWindow.popups).toHaveLength(2)
    const second = mocks.FakeBrowserWindow.popups[1]!
    const secondInfo = (await handlers.get(UPDATE_WINDOW_CHANNELS.getInfo)!({
      sender: second.webContents,
      senderFrame: second.webContents.mainFrame
    })) as UpdatePromptInfo
    expect(secondInfo).toMatchObject({ version: '0.29.0', releaseNotes: '', releaseNotesTruncated: false })
  })

  it('validates the primary window sender on every primary update IPC handler', async () => {
    await loadUpdater()
    const channels = [
      UPDATE_CHANNELS.check,
      UPDATE_CHANNELS.install,
      UPDATE_CHANNELS.version,
      UPDATE_CHANNELS.openPrompt,
      UPDATE_CHANNELS.getAutoCheck,
      UPDATE_CHANNELS.setAutoCheck
    ]
    for (const channel of channels) {
      const handler = handlers.get(channel)!
      for (const bad of [
        { sender: mocks.mainWindow.webContents, senderFrame: { id: 'subframe' } },
        { sender: mocks.mainWindow.webContents, senderFrame: undefined },
        { sender: {}, senderFrame: mocks.mainWindow.webContents.mainFrame }
      ]) {
        await expect(Promise.resolve().then(() => handler(bad)), channel).rejects.toThrow('Desktop window required')
      }
    }
    expect(await handlers.get(UPDATE_CHANNELS.version)!(mainEvent())).toBe('0.22.1')
    expect(sentEvents).toEqual([])
  })

  it('rejects non-boolean payloads on setAutoCheck', async () => {
    await loadUpdater()
    const handler = handlers.get(UPDATE_CHANNELS.setAutoCheck)!
    for (const bad of ['false', 0, null, undefined, {}]) {
      expect(() => handler(mainEvent(), bad)).toThrow('autoCheckForUpdates must be a boolean')
    }
    expect(await handlers.get(UPDATE_CHANNELS.getAutoCheck)!(mainEvent())).toEqual({ autoCheckForUpdates: true })
  })

  describe('automatic update check opt-out', () => {
    const listenerCounts = () => ({
      available: autoUpdaterMock.listenerCount('update-available'),
      progress: autoUpdaterMock.listenerCount('download-progress'),
      downloaded: autoUpdaterMock.listenerCount('update-downloaded'),
      error: autoUpdaterMock.listenerCount('error')
    })

    it('defaults to enabled, schedules one startup timer, and transitions to one periodic timer', async () => {
      vi.useFakeTimers()
      await loadUpdater()
      expect(await handlers.get(UPDATE_CHANNELS.getAutoCheck)!(mainEvent())).toEqual({ autoCheckForUpdates: true })
      expect(vi.getTimerCount()).toBe(1)

      autoUpdaterMock.checkForUpdates.mockResolvedValue({
        isUpdateAvailable: false,
        updateInfo: { version: '0.22.1' }
      })
      await vi.advanceTimersByTimeAsync(8_000)
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(1)

      await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('schedules zero timers and makes no background check when disabled before launch', async () => {
      writeFileSync(
        join(state.userDataDir, UPDATE_CHECK_PREFERENCES_FILE),
        JSON.stringify({ version: 1, autoCheckForUpdates: false })
      )
      vi.useFakeTimers()
      await loadUpdater()

      expect(await handlers.get(UPDATE_CHANNELS.getAutoCheck)!(mainEvent())).toEqual({ autoCheckForUpdates: false })
      expect(vi.getTimerCount()).toBe(0)

      await vi.advanceTimersByTimeAsync(8 * 60 * 60 * 1000)
      expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled()
      expect(mocks.FakeBrowserWindow.popups).toHaveLength(0)
      expect(sentEvents).toEqual([])
    })

    it('still runs manual "Check for updates" and shows the popup while disabled (native and GitHub fallback)', async () => {
      writeFileSync(
        join(state.userDataDir, UPDATE_CHECK_PREFERENCES_FILE),
        JSON.stringify({ version: 1, autoCheckForUpdates: false })
      )
      vi.useFakeTimers()
      await loadUpdater()

      autoUpdaterMock.checkForUpdates.mockImplementationOnce(async () => {
        autoUpdaterMock.emit('update-available', { version: '0.23.0', releaseNotes: 'notes' })
        return { isUpdateAvailable: true, updateInfo: { version: '0.23.0' }, downloadPromise: Promise.resolve([]) }
      })
      await handlers.get(UPDATE_CHANNELS.check)!(mainEvent())
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)
      expect(autoUpdaterMock.autoDownload).toBe(true)
      expect(mocks.FakeBrowserWindow.popups).toHaveLength(1)
      expect(vi.getTimerCount()).toBe(0)

      // GitHub API fallback path (e.g. .deb / unsigned build) also works manually while disabled.
      mocks.FakeBrowserWindow.popups[0]!.close()
      state.appImage = undefined
      delete process.env['APPIMAGE']
      globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({
        tag_name: 'v0.24.0',
        prerelease: false,
        draft: false,
        body: 'Manual check release'
      }), { status: 200 })) as unknown as typeof fetch

      await handlers.get(UPDATE_CHANNELS.check)!(mainEvent())
      expect(globalThis.fetch).toHaveBeenCalledTimes(1)
      expect(mocks.FakeBrowserWindow.popups).toHaveLength(2)
      expect(sentEvents).toContainEqual(expect.objectContaining({ type: 'available', version: '0.24.0' }))
    })

    it('cancels pending timers when disabled and survives 10 rapid toggles without duplicate timers or leaked listeners', async () => {
      vi.useFakeTimers()
      await loadUpdater()
      const baselineListeners = listenerCounts()
      expect(baselineListeners).toEqual({ available: 1, progress: 1, downloaded: 1, error: 1 })
      expect(vi.getTimerCount()).toBe(1)

      autoUpdaterMock.checkForUpdates.mockResolvedValue({
        isUpdateAvailable: false,
        updateInfo: { version: '0.22.1' }
      })

      const setAuto = (enabled: boolean) => handlers.get(UPDATE_CHANNELS.setAutoCheck)!(mainEvent(), enabled)

      // 10 rapid toggles starting from enabled (ends on enabled): at most one active timer, no extra listeners.
      for (let i = 0; i < 10; i += 1) {
        const next = i % 2 === 1
        expect(setAuto(next)).toEqual({ autoCheckForUpdates: next })
        expect(vi.getTimerCount()).toBeLessThanOrEqual(1)
        expect(listenerCounts()).toEqual(baselineListeners)
      }
      expect(await handlers.get(UPDATE_CHANNELS.getAutoCheck)!(mainEvent())).toEqual({ autoCheckForUpdates: true })
      expect(vi.getTimerCount()).toBe(1)
      expect(JSON.parse(readFileSync(join(state.userDataDir, UPDATE_CHECK_PREFERENCES_FILE), 'utf8'))).toEqual({
        version: 1,
        autoCheckForUpdates: true
      })

      // Disabling cancels the pending startup check entirely.
      expect(setAuto(false)).toEqual({ autoCheckForUpdates: false })
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(8 * 60 * 60 * 1000)
      expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled()

      // Re-enabling resumes periodic checking without an app restart.
      expect(setAuto(true)).toEqual({ autoCheckForUpdates: true })
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(8_000)
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(1)
      expect(listenerCounts()).toEqual(baselineListeners)

      // Disabling again tears down the periodic timer too.
      expect(setAuto(false)).toEqual({ autoCheckForUpdates: false })
      expect(vi.getTimerCount()).toBe(0)
      expect(listenerCounts()).toEqual(baselineListeners)
    })

    it('disabling mid-flight suppresses the background popup and auto-download from a native check', async () => {
      vi.useFakeTimers()
      await loadUpdater()
      let resolveCheck!: (value: unknown) => void
      autoUpdaterMock.checkForUpdates.mockImplementationOnce(
        () => new Promise((resolve) => { resolveCheck = resolve })
      )

      await vi.advanceTimersByTimeAsync(8_000)
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)
      expect(autoUpdaterMock.autoDownload).toBe(true)

      expect(handlers.get(UPDATE_CHANNELS.setAutoCheck)!(mainEvent(), false)).toEqual({ autoCheckForUpdates: false })
      expect(autoUpdaterMock.autoDownload).toBe(false)
      expect(vi.getTimerCount()).toBe(0)

      autoUpdaterMock.emit('update-available', { version: '0.23.0', releaseNotes: 'notes' })
      resolveCheck({ isUpdateAvailable: true, updateInfo: { version: '0.23.0' } })
      for (let i = 0; i < 5; i++) await Promise.resolve()

      expect(mocks.FakeBrowserWindow.popups).toHaveLength(0)
      expect(sentEvents).not.toContainEqual(expect.objectContaining({ type: 'available' }))
    })

    it('disabling mid-flight aborts the GitHub fallback check and prevents the popup even if a response arrives', async () => {
      state.appImage = undefined
      delete process.env['APPIMAGE']
      vi.useFakeTimers()
      await loadUpdater()

      let capturedSignal: AbortSignal | undefined
      let resolveFetch!: (res: Response) => void
      globalThis.fetch = vi.fn((_url, init) => {
        capturedSignal = init?.signal ?? undefined
        return new Promise<Response>((resolve) => { resolveFetch = resolve })
      }) as unknown as typeof fetch

      await vi.advanceTimersByTimeAsync(8_000)
      expect(globalThis.fetch).toHaveBeenCalledTimes(1)
      expect(capturedSignal?.aborted).toBe(false)

      expect(handlers.get(UPDATE_CHANNELS.setAutoCheck)!(mainEvent(), false)).toEqual({ autoCheckForUpdates: false })
      expect(capturedSignal?.aborted).toBe(true)

      // Even if an already-buffered response resolves after disabling, no popup or banner appears.
      resolveFetch(new Response(JSON.stringify({
        tag_name: 'v0.25.0',
        prerelease: false,
        draft: false,
        body: 'Should stay quiet'
      }), { status: 200 }))
      for (let i = 0; i < 5; i++) await Promise.resolve()

      expect(mocks.FakeBrowserWindow.popups).toHaveLength(0)
      expect(sentEvents).toEqual([])
    })

    it('does not abort a background GitHub fetch that was promoted to a manual check when auto-check is then disabled', async () => {
      state.appImage = undefined
      delete process.env['APPIMAGE']
      vi.useFakeTimers()
      await loadUpdater()

      let capturedSignal: AbortSignal | undefined
      let resolveFetch!: (res: Response) => void
      globalThis.fetch = vi.fn((_url, init) => {
        capturedSignal = init?.signal ?? undefined
        return new Promise<Response>((resolve) => { resolveFetch = resolve })
      }) as unknown as typeof fetch

      await vi.advanceTimersByTimeAsync(8_000)
      expect(globalThis.fetch).toHaveBeenCalledTimes(1)

      // User clicks "Check for updates" while the background fetch is in flight, then turns off auto-check.
      const manualDone = handlers.get(UPDATE_CHANNELS.check)!(mainEvent()) as Promise<unknown>
      expect(handlers.get(UPDATE_CHANNELS.setAutoCheck)!(mainEvent(), false)).toEqual({ autoCheckForUpdates: false })
      expect(capturedSignal?.aborted).toBe(false)

      resolveFetch(new Response(JSON.stringify({
        tag_name: 'v0.26.0',
        prerelease: false,
        draft: false,
        body: 'Promoted manual check'
      }), { status: 200 }))
      await manualDone

      expect(mocks.FakeBrowserWindow.popups).toHaveLength(1)
      expect(sentEvents).toContainEqual(expect.objectContaining({ type: 'available', version: '0.26.0' }))
      expect(sentEvents).not.toContainEqual(expect.objectContaining({ type: 'error' }))
    })

    it('starts a fresh manual fetch instead of adopting a background attempt just cancelled by setAutoCheck(false)', async () => {
      state.appImage = undefined
      delete process.env['APPIMAGE']
      vi.useFakeTimers()
      await loadUpdater()

      const signals: AbortSignal[] = []
      globalThis.fetch = vi.fn((_url, init) => {
        const signal = init?.signal
        if (signal) signals.push(signal)
        if (signals.length === 1) {
          return new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted', 'AbortError')))
          })
        }
        return Promise.resolve(new Response(JSON.stringify({
          tag_name: 'v0.27.0',
          prerelease: false,
          draft: false,
          body: 'Fresh manual check'
        }), { status: 200 }))
      }) as unknown as typeof fetch

      await vi.advanceTimersByTimeAsync(8_000)
      expect(globalThis.fetch).toHaveBeenCalledTimes(1)

      // Disable auto-check (cancels + aborts attempt 1), then immediately run a manual check.
      expect(handlers.get(UPDATE_CHANNELS.setAutoCheck)!(mainEvent(), false)).toEqual({ autoCheckForUpdates: false })
      expect(signals[0]?.aborted).toBe(true)

      await handlers.get(UPDATE_CHANNELS.check)!(mainEvent())
      for (let i = 0; i < 5; i++) await Promise.resolve()

      expect(globalThis.fetch).toHaveBeenCalledTimes(2)
      expect(signals[1]?.aborted).toBe(false)
      expect(mocks.FakeBrowserWindow.popups).toHaveLength(1)
      expect(sentEvents).toContainEqual(expect.objectContaining({ type: 'available', version: '0.27.0' }))
      expect(sentEvents).not.toContainEqual(expect.objectContaining({ type: 'error' }))
    })

    it('keeps a promoted manual native check downloadable after setAutoCheck(false) and never opens a dead downloading popup', async () => {
      vi.useFakeTimers()
      await loadUpdater()

      let resolveNative!: (value: unknown) => void
      autoUpdaterMock.checkForUpdates.mockImplementationOnce(async () => {
        autoUpdaterMock.emit('update-available', { version: '0.30.0', releaseNotes: 'notes' })
        return new Promise((resolve) => { resolveNative = resolve })
      })

      await vi.advanceTimersByTimeAsync(8_000)
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)

      // Promote the in-flight native check to manual, then disable auto-check.
      const manualDone = handlers.get(UPDATE_CHANNELS.check)!(mainEvent()) as Promise<unknown>
      expect(handlers.get(UPDATE_CHANNELS.setAutoCheck)!(mainEvent(), false)).toEqual({ autoCheckForUpdates: false })
      expect(autoUpdaterMock.autoDownload).toBe(true)

      resolveNative({ isUpdateAvailable: true, updateInfo: { version: '0.30.0' }, downloadPromise: Promise.resolve([]) })
      await manualDone

      expect(mocks.FakeBrowserWindow.popups).toHaveLength(1)
      const popup = mocks.FakeBrowserWindow.popups[0]!
      const info = (await handlers.get(UPDATE_WINDOW_CHANNELS.getInfo)!({
        sender: popup.webContents,
        senderFrame: popup.webContents.mainFrame
      })) as UpdatePromptInfo
      expect(info.phase).toBe('downloading')

      // Also verify that if update-available arrives while autoDownload is false on an auto-install build,
      // the popup opens in "available" phase and "Update now" actually triggers downloadUpdate().
      popup.close()
      const mod = await loadUpdater()
      void mod
      expect(handlers.get(UPDATE_CHANNELS.setAutoCheck)!(mainEvent(), false)).toEqual({ autoCheckForUpdates: false })
      autoUpdaterMock.checkForUpdates.mockImplementationOnce(async () => {
        autoUpdaterMock.autoDownload = false
        autoUpdaterMock.emit('update-available', { version: '0.31.0', releaseNotes: 'notes' })
        return { isUpdateAvailable: true, updateInfo: { version: '0.31.0' } }
      })
      await handlers.get(UPDATE_CHANNELS.check)!(mainEvent())
      const secondPopup = mocks.FakeBrowserWindow.popups[0]!
      const secondInfo = (await handlers.get(UPDATE_WINDOW_CHANNELS.getInfo)!({
        sender: secondPopup.webContents,
        senderFrame: secondPopup.webContents.mainFrame
      })) as UpdatePromptInfo
      expect(secondInfo.phase).toBe('available')

      await handlers.get(UPDATE_WINDOW_CHANNELS.updateNow)!({
        sender: secondPopup.webContents,
        senderFrame: secondPopup.webContents.mainFrame
      })
      expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledTimes(1)
    })

    it('does not let a hung cancelled native check swallow the startup check after re-enabling auto-check', async () => {
      vi.useFakeTimers()
      await loadUpdater()

      // First native check hangs indefinitely.
      autoUpdaterMock.checkForUpdates
        .mockImplementationOnce(() => new Promise(() => undefined))
        .mockResolvedValueOnce({ isUpdateAvailable: false, updateInfo: { version: '0.22.1' } })

      await vi.advanceTimersByTimeAsync(8_000)
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)

      // Disable then re-enable while the first native check is still hung.
      expect(handlers.get(UPDATE_CHANNELS.setAutoCheck)!(mainEvent(), false)).toEqual({ autoCheckForUpdates: false })
      expect(handlers.get(UPDATE_CHANNELS.setAutoCheck)!(mainEvent(), true)).toEqual({ autoCheckForUpdates: true })
      expect(vi.getTimerCount()).toBe(1)

      await vi.advanceTimersByTimeAsync(8_000)
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(1)
    })
  })
})
