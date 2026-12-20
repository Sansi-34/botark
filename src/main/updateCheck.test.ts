import { describe, expect, it } from 'vitest'
import { canPlatformAutoInstall, checkFailedMessage, interpretLatestRelease, isNewerVersion } from './updateCheck'

const newer = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) > 0

describe('interpretLatestRelease', () => {
  it('says "up to date" only when GitHub really says so', () => {
    expect(interpretLatestRelease({ status: 404, ok: false }, null, '1.0.0', newer)).toEqual({ type: 'not-available' })
    expect(interpretLatestRelease({ status: 200, ok: true }, { tag_name: 'v1.0.0' }, '1.0.0', newer)).toEqual({ type: 'not-available' })
  })
  it('reports rate limits and server errors as errors', () => {
    expect(interpretLatestRelease({ status: 403, ok: false }, null, '1.0.0', newer).type).toBe('error')
    expect(interpretLatestRelease({ status: 502, ok: false }, null, '1.0.0', newer).type).toBe('error')
  })
  it('finds a newer release', () => {
    expect(interpretLatestRelease({ status: 200, ok: true }, { tag_name: 'v1.2.0', body: 'n' }, '1.0.0', newer)).toEqual({
      type: 'available',
      version: '1.2.0',
      releaseNotes: 'n'
    })
  })

  it.each([
    null,
    [],
    'v2.0.0',
    {},
    { tag_name: 2, name: 'v2.0.0' },
    { tag_name: 'v2.0.garbage' },
    { tag_name: 'v2.0.0', prerelease: 'false' },
    { tag_name: 'v2.0.0', body: ['invalid'] },
    { draft: true }
  ].map((payload) => ({ payload })))('rejects malformed successful responses ($payload)', ({ payload }) => {
    expect(interpretLatestRelease({ status: 200, ok: true }, payload, '1.0.0', newer).type).toBe('error')
  })

  it('ignores valid drafts and prereleases', () => {
    const ok = { status: 200, ok: true }
    expect(interpretLatestRelease(ok, { tag_name: 'v2.0.0', draft: true }, '1.0.0', newer).type).toBe('not-available')
    expect(interpretLatestRelease(ok, { tag_name: 'v2.0.0-rc.1', prerelease: true }, '1.0.0', newer).type).toBe('not-available')
  })

  it('rejects semver prerelease tags even when the GitHub prerelease checkbox was left unset', () => {
    const ok = { status: 200, ok: true }
    expect(interpretLatestRelease(ok, { tag_name: 'v2.0.0-beta.1', prerelease: false }, '1.0.0', newer)).toEqual({ type: 'not-available' })
    expect(interpretLatestRelease(ok, { tag_name: 'v2.0.0-rc.2+build.5' }, '1.0.0', newer)).toEqual({ type: 'not-available' })
  })

  it('orders stable releases ahead of prereleases of the same version and compares prerelease identifiers numerically', () => {
    expect(isNewerVersion('0.22.1', '0.22.1-beta.1')).toBe(true)
    expect(isNewerVersion('0.22.1-rc.1', '0.22.1')).toBe(false)
    expect(isNewerVersion('0.22.1-rc.10', '0.22.1-rc.2')).toBe(true)
    expect(isNewerVersion('0.22.1-rc.2', '0.22.1-rc.10')).toBe(false)
    expect(isNewerVersion('0.22.1+build.2', '0.22.1+build.1')).toBe(false)
    expect(isNewerVersion('v0.23.0', '0.22.9')).toBe(true)
  })

  it('words network failures', () => {
    expect(checkFailedMessage(new Error('The operation was aborted due to timeout'))).toContain('超时')
  })
})

describe('canPlatformAutoInstall', () => {
  it('requires code signing on macOS', () => {
    expect(canPlatformAutoInstall('darwin', {}, false)).toBe(false)
    expect(canPlatformAutoInstall('darwin', {}, true)).toBe(true)
  })

  it('enables auto-install on Linux only when running from an AppImage', () => {
    expect(canPlatformAutoInstall('linux', {}, false)).toBe(false)
    expect(canPlatformAutoInstall('linux', { APPIMAGE: '   ' }, false)).toBe(false)
    expect(canPlatformAutoInstall('linux', { APPIMAGE: '/opt/BotArk.AppImage' }, false)).toBe(true)
  })

  it('keeps auto-install enabled on Windows', () => {
    expect(canPlatformAutoInstall('win32', {}, false)).toBe(true)
  })
})
