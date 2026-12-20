import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { join as posixJoin, resolve as posixResolve } from 'node:path/posix'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  homeDir: '',
  xdgQueryDefault: '' as string,
  xdgDefaultError: null as Error | null,
  execFile: vi.fn(
    (
      file: string,
      args: readonly string[],
      _opts: { timeout?: number },
      cb: (err: Error | null, stdout: string, stderr: string) => void
    ) => {
      if (file === 'xdg-mime' && args[0] === 'query') {
        cb(null, state.xdgQueryDefault ? `${state.xdgQueryDefault}\n` : '', '')
        return
      }
      if (state.xdgDefaultError) {
        cb(state.xdgDefaultError, '', state.xdgDefaultError.message)
        return
      }
      cb(null, '', '')
    }
  )
}))

const persistCueTokens = vi.fn(async (accountId: string, tokens: Record<string, unknown>, opts?: { shouldSave: () => boolean }) => ({
  accountId,
  handle: tokens['handle'],
  displayName: tokens['displayName'],
  accountSlot: tokens['accountSlot'],
  ...(opts?.shouldSave() === false ? { accountId: '' } : {})
}))
const openExternal = vi.fn(async (_url: string) => undefined)
const isDefaultProtocolClient = vi.fn((..._args: unknown[]) => true)
const setAsDefaultProtocolClient = vi.fn((_scheme: string, _path?: string, _args?: string[]) => false)
const setDesktopName = vi.fn((_name: string) => undefined)
const credentialRevision = Symbol()
const originalPlatform = process.platform
const originalExecPath = process.execPath
const originalAppImage = process.env['APPIMAGE']
const originalXdgDataHome = process.env['XDG_DATA_HOME']
const originalDefaultApp = (process as { defaultApp?: boolean }).defaultApp
const originalArgv1 = process.argv[1]

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  homedir: () => state.homeDir
}))
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: state.execFile
}))
vi.mock('electron', () => ({
  app: {
    isDefaultProtocolClient: (...args: unknown[]) => isDefaultProtocolClient(...args),
    setAsDefaultProtocolClient: (...args: [string, string?, string[]?]) => setAsDefaultProtocolClient(...args),
    setDesktopName: (name: string) => setDesktopName(name)
  },
  shell: { openExternal: (url: string) => openExternal(url) }
}))
vi.mock('./cueAuth', () => ({
  decodeJwtClaims: () => ({ handle: 'me@example.com', displayName: 'me' }),
  getCueCredentialRevision: () => credentialRevision,
  persistCueTokens: (...args: Parameters<typeof persistCueTokens>) => persistCueTokens(...args)
}))

const mod = await import('./cueDesktopHandoff')

let tempRoot = ''
let xdgDataHome = ''

function desktopPath(base = xdgDataHome): string {
  return posixJoin(base, 'applications', 'botark-cuedev.desktop')
}

describe('Cue system-browser login hand-off', () => {
  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'cue-handoff-test-')).replace(/\\/g, '/')
    state.homeDir = posixJoin(tempRoot, 'home')
    xdgDataHome = posixJoin(tempRoot, 'xdg-data')
    state.xdgQueryDefault = ''
    state.xdgDefaultError = null
    state.execFile.mockClear()
    persistCueTokens.mockClear()
    openExternal.mockClear()
    isDefaultProtocolClient.mockReset()
    isDefaultProtocolClient.mockReturnValue(true)
    setAsDefaultProtocolClient.mockReset()
    setAsDefaultProtocolClient.mockReturnValue(false)
    setDesktopName.mockClear()
    delete (process as { defaultApp?: boolean }).defaultApp
    delete process.env['APPIMAGE']
    process.env['XDG_DATA_HOME'] = xdgDataHome
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    Object.defineProperty(process, 'execPath', { value: originalExecPath, configurable: true })
    if (originalAppImage === undefined) delete process.env['APPIMAGE']
    else process.env['APPIMAGE'] = originalAppImage
    if (originalXdgDataHome === undefined) delete process.env['XDG_DATA_HOME']
    else process.env['XDG_DATA_HOME'] = originalXdgDataHome
    if (originalDefaultApp === undefined) delete (process as { defaultApp?: boolean }).defaultApp
    else (process as { defaultApp?: boolean }).defaultApp = originalDefaultApp
    process.argv[1] = originalArgv1 ?? ''
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('writes a spec-escaped user desktop entry under XDG_DATA_HOME and registers it via xdg-mime on Linux AppImage', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    Object.defineProperty(process, 'execPath', { value: '/tmp/.mount_BotArk8x2q1/botark', configurable: true })
    process.env['APPIMAGE'] = '/opt/My Apps/BotArk 100% $HOME `dev` "Pro" \\Edition.AppImage'

    await mod.startCueBrowserLogin('appimage-acc')

    const file = desktopPath()
    expect(existsSync(file)).toBe(true)
    const raw = readFileSync(file, 'utf8')
    expect(raw).toContain('[Desktop Entry]\n')
    expect(raw).toContain('Type=Application\n')
    expect(raw).toContain('Name=BotArk\n')
    expect(raw).toContain('NoDisplay=true\n')
    expect(raw).toContain('MimeType=x-scheme-handler/cuedev;\n')
    expect(raw).toContain(
      'Exec="/opt/My Apps/BotArk 100%% \\\\$HOME \\\\`dev\\\\` \\\\"Pro\\\\" \\\\\\\\Edition.AppImage" %u\n'
    )
    expect(raw).not.toContain('/tmp/.mount_')
    expect(state.execFile).toHaveBeenCalledWith(
      'xdg-mime',
      ['default', 'botark-cuedev.desktop', 'x-scheme-handler/cuedev'],
      expect.objectContaining({ timeout: expect.any(Number) }),
      expect.any(Function)
    )
    expect(setDesktopName).not.toHaveBeenCalled()
    expect(openExternal).toHaveBeenCalledOnce()
  })

  it('falls back to ~/.local/share/applications when XDG_DATA_HOME is unset or relative', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    process.env['APPIMAGE'] = '/opt/BotArk.AppImage'

    delete process.env['XDG_DATA_HOME']
    await mod.startCueBrowserLogin('appimage-unset-xdg')
    const expectedHomeFile = desktopPath(posixJoin(state.homeDir, '.local', 'share'))
    expect(existsSync(expectedHomeFile)).toBe(true)
    expect(readFileSync(expectedHomeFile, 'utf8')).toContain('Exec="/opt/BotArk.AppImage" %u\n')

    process.env['XDG_DATA_HOME'] = 'relative/data-dir'
    process.env['APPIMAGE'] = '/opt/BotArk-RelativeXdg.AppImage'
    await mod.startCueBrowserLogin('appimage-relative-xdg')
    expect(readFileSync(expectedHomeFile, 'utf8')).toContain('Exec="/opt/BotArk-RelativeXdg.AppImage" %u\n')
  })

  it('rewrites the desktop entry and re-registers when the AppImage path moves, and skips when already current', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    process.env['APPIMAGE'] = '/opt/BotArk-v1.AppImage'

    await mod.startCueBrowserLogin('v1')
    expect(readFileSync(desktopPath(), 'utf8')).toContain('Exec="/opt/BotArk-v1.AppImage" %u\n')
    expect(state.execFile.mock.calls.filter(([, args]) => args[0] === 'default')).toHaveLength(1)

    state.execFile.mockClear()
    state.xdgQueryDefault = 'botark-cuedev.desktop'
    await mod.startCueBrowserLogin('v1-again')
    expect(state.execFile.mock.calls.filter(([, args]) => args[0] === 'default')).toHaveLength(0)

    process.env['APPIMAGE'] = '/opt/BotArk-v2.AppImage'
    await mod.startCueBrowserLogin('v2')
    expect(readFileSync(desktopPath(), 'utf8')).toContain('Exec="/opt/BotArk-v2.AppImage" %u\n')
    expect(state.execFile.mock.calls.filter(([, args]) => args[0] === 'default')).toHaveLength(1)
  })

  it('writes both escaped execPath and entrypoint for Linux development runs and registers via xdg-mime', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    Object.defineProperty(process, 'execPath', { value: '/opt/Dev Tools/electron$bin', configurable: true })
    ;(process as { defaultApp?: boolean }).defaultApp = true
    process.argv[1] = 'out/main/index.js'

    await mod.startCueBrowserLogin('dev-acc')

    const raw = readFileSync(desktopPath(), 'utf8')
    expect(raw).toContain(
      `Exec="/opt/Dev Tools/electron\\\\$bin" ${mod.quoteDesktopExecArg(posixResolve('out/main/index.js'))} %u\n`
    )
    expect(raw).toContain(posixResolve('out/main/index.js'))
    expect(raw).toContain('MimeType=x-scheme-handler/cuedev;\n')
    expect(state.execFile).toHaveBeenCalledWith(
      'xdg-mime',
      ['default', 'botark-cuedev.desktop', 'x-scheme-handler/cuedev'],
      expect.any(Object),
      expect.any(Function)
    )
    expect(setAsDefaultProtocolClient).not.toHaveBeenCalled()
    expect(setDesktopName).not.toHaveBeenCalled()
  })

  it('keeps packaged Linux .deb installs on the existing Electron botark.desktop flow', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    Object.defineProperty(process, 'execPath', { value: '/opt/BotArk/botark', configurable: true })
    isDefaultProtocolClient.mockReturnValue(false)
    setAsDefaultProtocolClient.mockReturnValue(true)

    await mod.startCueBrowserLogin('deb-acc')

    expect(setAsDefaultProtocolClient).toHaveBeenCalledWith('cuedev')
    expect(state.execFile).not.toHaveBeenCalled()
    expect(existsSync(desktopPath())).toBe(false)
  })

  it('fails closed before opening the browser when xdg-mime registration fails on Linux AppImage', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    process.env['APPIMAGE'] = '/opt/BotArk.AppImage'
    state.xdgDefaultError = new Error('xdg-mime: command not found')

    await expect(mod.startCueBrowserLogin('xdg-missing')).rejects.toThrow('无法注册')
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('escapes Desktop Entry Exec arguments per spec and rejects newline injection', () => {
    expect(mod.quoteDesktopExecArg('/plain/path')).toBe('"/plain/path"')
    expect(mod.quoteDesktopExecArg('/a b/"q"/$v/`t`/\\x/100%')).toBe(
      '"/a b/\\\\"q\\\\"/\\\\$v/\\\\`t\\\\`/\\\\\\\\x/100%%"'
    )
    expect(() => mod.quoteDesktopExecArg('/bad\nMimeType=x-scheme-handler/evil;')).toThrow(/newline/i)
  })

  it("builds cue.im's desktop login URL with the cuedev scheme and nonce", () => {
    const url = new URL(mod.buildCueBrowserLoginUrl('abc123'))
    expect(url.origin + url.pathname).toBe('https://cue.im/login')
    expect(url.searchParams.get('from')).toBe('desktop')
    expect(url.searchParams.get('desktopAgents')).toBe('1')
    expect(url.searchParams.get('agentsScheme')).toBe('cuedev')
    expect(url.searchParams.get('nonce')).toBe('abc123')
    const redirect = new URL(url.searchParams.get('redirectUrl')!)
    expect(redirect.pathname).toBe('/login-success')
    expect(redirect.searchParams.get('nonce')).toBe('abc123')
  })

  const cb = (scheme: string, route: string, q: Record<string, string>) =>
    `${scheme}://${route}?${new URLSearchParams(q).toString()}`

  it('parses only well-formed desktop callbacks', () => {
    expect(mod.parseCueDesktopCallback(cb('cuedev', 'oauth/desktop-callback', { token: 'T.k', nonce: 'n1' }))).toEqual({
      token: 'T.k',
      nonce: 'n1'
    })
    expect(mod.parseCueDesktopCallback(cb('cue', 'oauth/desktop-callback', { token: 'T', nonce: 'n' }))).toBeNull()
    expect(mod.parseCueDesktopCallback(cb('cuedev', 'other', { token: 'T', nonce: 'n' }))).toBeNull()
    expect(mod.parseCueDesktopCallback(cb('cuedev', 'oauth/desktop-callback', { token: 'T' }))).toBeNull()
    expect(mod.findCueCallbackArg(['BotArk.exe', '--flag', 'cuedev://oauth/desktop-callback?x=1'])).toBe(
      'cuedev://oauth/desktop-callback?x=1'
    )
  })

  it('opens the browser and signs the right account in when the callback returns', async () => {
    const events: unknown[] = []
    mod.onCueHandoffSignedIn((ev) => events.push(ev))
    await mod.startCueBrowserLogin('acc_cue_1')
    expect(openExternal).toHaveBeenCalledTimes(1)
    const issued = new URL(String(openExternal.mock.calls[0]![0])).searchParams.get('nonce')!
    const callback = cb('cuedev', 'oauth/desktop-callback', { token: 'jwt.token.value', nonce: issued })
    expect(await mod.handleCueDesktopCallbackUrl(callback)).toBe(true)
    expect(persistCueTokens).toHaveBeenCalledWith(
      'acc_cue_1',
      expect.objectContaining({
        accessToken: 'jwt.token.value',
        cookies: [
          { name: 'cue_session_id', value: 'jwt.token.value', domain: '.cue.im', path: '/' },
          { name: 'session_id', value: 'jwt.token.value', domain: '.manus.im', path: '/' }
        ]
      }),
      expect.objectContaining({ shouldSave: expect.any(Function) })
    )
    expect(events).toEqual([expect.objectContaining({ accountId: 'acc_cue_1', signedIn: true, handle: 'me@example.com' })])
    // A nonce works once only.
    expect(await mod.handleCueDesktopCallbackUrl(callback)).toBe(false)
  })

  it('rejects callbacks with unknown or expired nonces', async () => {
    expect(await mod.handleCueDesktopCallbackUrl(cb('cuedev', 'oauth/desktop-callback', { token: 'T', nonce: 'nope' }))).toBe(false)
    const old = mod.issueCueLoginNonce('acc_old', 0)
    expect(mod.consumeCueLoginNonce(old, 31 * 60 * 1000)).toBeNull()
    expect(persistCueTokens).not.toHaveBeenCalled()
  })

  it('reports protocol registration failure before opening the browser and revokes failed launches', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    isDefaultProtocolClient.mockReturnValueOnce(false)
    await expect(mod.startCueBrowserLogin('launch-fixture')).rejects.toThrow('无法注册')
    expect(openExternal).not.toHaveBeenCalled()

    openExternal.mockRejectedValueOnce(new Error('Cannot launch browser'))
    await expect(mod.startCueBrowserLogin('launch-fixture')).rejects.toThrow('Cannot launch browser')
    const nonce = new URL(openExternal.mock.calls[0]![0]).searchParams.get('nonce')!
    expect(await mod.handleCueDesktopCallbackUrl(cb('cuedev', 'oauth/desktop-callback', { token: 'T', nonce }))).toBe(false)
    expect(persistCueTokens).not.toHaveBeenCalled()
  })

  it('rechecks that the claimed nonce is active before saving credentials', async () => {
    const nonce = mod.issueCueLoginNonce('cancel-fixture')
    let commit!: () => void
    persistCueTokens.mockImplementationOnce((accountId, _tokens, opts) => new Promise((resolve, reject) => {
      commit = () => {
        if (opts?.shouldSave()) resolve({ accountId, handle: undefined, displayName: undefined, accountSlot: undefined })
        else reject(new Error('Revoked'))
      }
    }))
    const result = mod.handleCueDesktopCallbackUrl(cb('cuedev', 'oauth/desktop-callback', { nonce, token: 'T' }))
    mod.revokeCueLoginNonce('cancel-fixture')
    commit()
    expect(await result).toBe(false)
  })
})
