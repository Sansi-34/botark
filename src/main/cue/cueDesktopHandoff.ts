/**
 * System-browser login hand-off for Cue (`cue.im`), using Cue's own desktop login flow.
 *
 * cue.im supports a "sign in from the desktop app" mode: open
 * `/login?from=desktop&desktopAgents=1&agentsScheme=<scheme>&nonce=<n>` in a normal browser,
 * and after a successful sign-in its `/login-success` page navigates to
 * `<scheme>://oauth/desktop-callback` with the session token and the same nonce in its query.
 *
 * The page only accepts `cue` (the official Cue desktop app) and `cuedev`. BotArk registers
 * itself for `cuedev` so it never takes over the official app's `cue://` links, and accepts a
 * callback only when it carries a nonce that BotArk issued for a pending login.
 *
 * On Linux AppImage and unpackaged dev runs, Electron's `setAsDefaultProtocolClient` ignores
 * `path`/`args` and looks up `CHROME_DESKTOP` (`botark.desktop`), which is absent outside `.deb`
 * installs. Instead we write `botark-cuedev.desktop` under `$XDG_DATA_HOME/applications` (or
 * `~/.local/share/applications`) and register it via `xdg-mime default` without a shell, avoiding
 * `app.setDesktopName` (which must run before `ready` and changes `WM_CLASS`/`app_id`, dock
 * grouping, notifications, and xdg-desktop-portal identity).
 */
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { dirname as posixDirname, isAbsolute as posixIsAbsolute, join as posixJoin, resolve as posixResolve } from 'node:path/posix'
import { isAbsolute as win32IsAbsolute } from 'node:path/win32'
import { app, shell } from 'electron'
import { decodeJwtClaims, getCueCredentialRevision, persistCueTokens } from './cueAuth'

export const CUE_DESKTOP_SCHEME = 'cuedev'
const CUE_LINUX_DESKTOP_FILE = 'botark-cuedev.desktop'
const CUE_LINUX_MIME_TYPE = `x-scheme-handler/${CUE_DESKTOP_SCHEME}`
const XDG_MIME_TIMEOUT_MS = 5_000
const CUE_WEB = 'https://cue.im'
const PENDING_TTL_MS = 30 * 60 * 1000

type Pending = { accountId: string; expiresAt: number; claimed?: boolean }
const pending = new Map<string, Pending>()

export type CueHandoffSignedIn = {
  accountId: string
  signedIn: true
  handle?: string
  displayName?: string
  accountSlot?: string
}

export function buildCueBrowserLoginUrl(nonce: string, scheme = CUE_DESKTOP_SCHEME): string {
  const flow = new URLSearchParams({ desktopAgents: '1', agentsScheme: scheme, nonce })
  const params = new URLSearchParams({
    from: 'desktop',
    desktopAgents: '1',
    agentsScheme: scheme,
    nonce,
    redirectUrl: `${CUE_WEB}/login-success?${flow.toString()}`
  })
  return `${CUE_WEB}/login?${params.toString()}`
}

export function parseCueDesktopCallback(
  raw: string,
  scheme = CUE_DESKTOP_SCHEME
): { token: string; nonce: string } | null {
  if (typeof raw !== 'string' || !raw.toLowerCase().startsWith(`${scheme}://`)) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== `${scheme}:`) return null
    const route = `${url.hostname}${url.pathname}`.replace(/\/+$/, '').toLowerCase()
    if (route !== 'oauth/desktop-callback') return null
    const token = url.searchParams.get('token')?.trim() ?? ''
    const nonce = url.searchParams.get('nonce')?.trim() ?? ''
    if (!token || !nonce || /\s/.test(token)) return null
    return { token, nonce }
  } catch {
    return null
  }
}

/** Remember a pending browser login and return its one-time nonce. */
export function issueCueLoginNonce(accountId: string, now = Date.now()): string {
  revokeCueLoginNonce(accountId)
  for (const [key, value] of pending) {
    if (value.expiresAt <= now) pending.delete(key)
  }
  const nonce = randomBytes(16).toString('hex')
  pending.set(nonce, { accountId, expiresAt: now + PENDING_TTL_MS })
  return nonce
}

export function revokeCueLoginNonce(accountId: string): void {
  for (const [nonce, entry] of pending) {
    if (accountId === '*' || entry.accountId === accountId) pending.delete(nonce)
  }
}

/** Consume a nonce once; returns the account it was issued for, or null if unknown/expired. */
export function consumeCueLoginNonce(nonce: string, now = Date.now()): string | null {
  const entry = pending.get(nonce)
  if (!entry || entry.claimed) return null
  pending.delete(nonce)
  return entry.expiresAt > now ? entry.accountId : null
}

export function findCueCallbackArg(argv: readonly string[] | undefined): string | undefined {
  return argv?.find((arg) => typeof arg === 'string' && arg.toLowerCase().startsWith(`${CUE_DESKTOP_SCHEME}://`))
}

/**
 * Quote one argument for a Desktop Entry `Exec=` line.
 * Applies the spec's two escaping layers: `Exec` double-quote escaping (`\`, `"`, `$`, `` ` ``)
 * followed by general desktop-entry string escaping (`\` -> `\\`), plus `%%` for literal `%`.
 */
export function quoteDesktopExecArg(arg: string): string {
  if (/[\0\r\n]/.test(arg)) {
    throw new Error('Desktop entry Exec argument cannot contain NUL or newline characters')
  }
  const execQuoted = arg
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\$/g, '\\$')
    .replace(/`/g, '\\`')
  const entryEscaped = execQuoted
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '%%')
  return `"${entryEscaped}"`
}

export function resolveCueLinuxApplicationsDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir()
): string {
  const xdgDataHome = env['XDG_DATA_HOME']?.trim()
  const isAbs = xdgDataHome ? posixIsAbsolute(xdgDataHome) || win32IsAbsolute(xdgDataHome) : false
  const dataHome = xdgDataHome && isAbs
    ? xdgDataHome.replace(/\\/g, '/')
    : posixJoin(home.replace(/\\/g, '/'), '.local', 'share')
  return posixJoin(dataHome, 'applications')
}

export function buildCueLinuxDesktopEntry(command: readonly string[]): string {
  if (command.length === 0 || !command[0]) {
    throw new Error('Desktop entry Exec command is required')
  }
  const execLine = [...command.map(quoteDesktopExecArg), '%u'].join(' ')
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=BotArk',
    'NoDisplay=true',
    'Terminal=false',
    `Exec=${execLine}`,
    `MimeType=${CUE_LINUX_MIME_TYPE};`,
    ''
  ].join('\n')
}

function linuxCustomHandlerCommand(): string[] | null {
  if (process.platform !== 'linux') return null
  if (process.defaultApp && process.argv[1]) {
    return [process.execPath, posixResolve(process.argv[1])]
  }
  const appImage = process.env['APPIMAGE']?.trim()
  if (appImage) return [appImage]
  return null
}

function writeDesktopEntryIfChanged(filePath: string, contents: string, existing: string | null): void {
  if (existing === contents) return
  mkdirSync(posixDirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, contents, { encoding: 'utf8', mode: 0o644 })
    try {
      chmodSync(tmp, 0o644)
    } catch {
      /* best effort */
    }
    renameSync(tmp, filePath)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      /* best effort */
    }
    throw error
  }
}

function runXdgMime(args: readonly string[]): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile('xdg-mime', [...args], { timeout: XDG_MIME_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      if (error) rejectPromise(error)
      else resolvePromise(stdout.trim())
    })
  })
}

async function registerLinuxCustomProtocol(command: readonly string[]): Promise<void> {
  const contents = buildCueLinuxDesktopEntry(command)
  const desktopPath = posixJoin(resolveCueLinuxApplicationsDir(), CUE_LINUX_DESKTOP_FILE)
  let existing: string | null = null
  try {
    existing = readFileSync(desktopPath, 'utf8')
  } catch {
    /* not written yet */
  }
  if (existing === contents) {
    const current = await runXdgMime(['query', 'default', CUE_LINUX_MIME_TYPE]).catch(() => '')
    if (current === CUE_LINUX_DESKTOP_FILE) return
  }
  writeDesktopEntryIfChanged(desktopPath, contents, existing)
  await runXdgMime(['default', CUE_LINUX_DESKTOP_FILE, CUE_LINUX_MIME_TYPE])
}

async function ensureProtocolRegistered(): Promise<void> {
  const message = '无法注册 Cue 浏览器登录回调，请在 BotArk 登录窗口中完成登录'
  try {
    const linuxCommand = linuxCustomHandlerCommand()
    if (linuxCommand) {
      await registerLinuxCustomProtocol(linuxCommand)
      return
    }
    if (app.isDefaultProtocolClient?.(CUE_DESKTOP_SCHEME)) return
    const registered = process.defaultApp && process.argv[1]
      ? app.setAsDefaultProtocolClient(CUE_DESKTOP_SCHEME, process.execPath, [resolve(process.argv[1])])
      : app.setAsDefaultProtocolClient(CUE_DESKTOP_SCHEME)
    if (registered) return
  } catch (cause) {
    throw new Error(message, { cause })
  }
  throw new Error(message)
}

/** Open cue.im in the user's default browser; the session comes back through `cuedev://`. */
export async function startCueBrowserLogin(accountId: string): Promise<void> {
  revokeCueLoginNonce(accountId)
  await ensureProtocolRegistered()
  const nonce = issueCueLoginNonce(accountId)
  try {
    await shell.openExternal(buildCueBrowserLoginUrl(nonce))
  } catch (error) {
    pending.delete(nonce)
    throw error
  }
}

let signedInListener: ((event: CueHandoffSignedIn) => void) | undefined

export function onCueHandoffSignedIn(listener: (event: CueHandoffSignedIn) => void): void {
  signedInListener = listener
}

/** Handle a `cuedev://oauth/desktop-callback` URL. Returns true when it signed an account in. */
export async function handleCueDesktopCallbackUrl(raw: string): Promise<boolean> {
  const parsed = parseCueDesktopCallback(raw)
  if (!parsed) return false
  const attempt = pending.get(parsed.nonce)
  if (!attempt || attempt.claimed || attempt.expiresAt <= Date.now()) {
    console.warn('[cue] ignored a desktop callback with an unknown or expired login request')
    return false
  }
  attempt.claimed = true
  const { accountId } = attempt
  const revision = getCueCredentialRevision(accountId)
  const stillPending = () => pending.get(parsed.nonce) === attempt && attempt.expiresAt > Date.now()
  const claims = decodeJwtClaims(parsed.token)
  try {
    const auth = await persistCueTokens(accountId, {
      accessToken: parsed.token,
      cookieHeader: `cue_session_id=${parsed.token}`,
      cookieNames: ['cue_session_id'],
      cookies: [
        { name: 'cue_session_id', value: parsed.token, domain: '.cue.im', path: '/' },
        { name: 'session_id', value: parsed.token, domain: '.manus.im', path: '/' }
      ],
      handle: claims.handle,
      displayName: claims.displayName,
      accountSlot: claims.handle,
      expiresAtMs: claims.expiresAtMs,
      authKind: 'session'
    }, { shouldSave: () => stillPending() && revision === getCueCredentialRevision(accountId) })
    if (!stillPending()) return false
    signedInListener?.({
      accountId,
      signedIn: true,
      handle: auth.handle,
      displayName: auth.displayName,
      accountSlot: auth.accountSlot
    })
    return true
  } catch (error) {
    if (stillPending() && revision === getCueCredentialRevision(accountId)) throw error
    return false
  } finally {
    pending.delete(parsed.nonce)
  }
}
