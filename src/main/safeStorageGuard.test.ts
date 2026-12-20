import { beforeEach, describe, expect, it, vi } from 'vitest'

const getLocale = vi.hoisted(() => vi.fn<() => string>(() => 'en-US'))
vi.mock('electron', () => ({ app: { getLocale } }))

import {
  isLinuxBasicTextBackend,
  isSafeStorageBackendAvailable,
  isSafeStorageEncryptionAvailable,
  keychainUnavailableMessage,
  linuxBasicTextUnavailableMessage,
  rejectLinuxBasicTextBackend
} from './safeStorageGuard'
import { setNativeDisplayLocale } from './nativeDisplayCopy'

beforeEach(() => {
  setNativeDisplayLocale('en')
})

describe('safeStorageGuard', () => {
  it('rejects basic_text for writes while allowing recovery reads of existing ciphertext', async () => {
    const ss = {
      isEncryptionAvailable: () => true,
      isAsyncEncryptionAvailable: async () => true,
      getSelectedStorageBackend: () => 'basic_text'
    }
    expect(isLinuxBasicTextBackend(ss)).toBe(true)
    expect(await isSafeStorageEncryptionAvailable(ss)).toBe(false)
    expect(await isSafeStorageBackendAvailable(ss)).toBe(true)
    expect(() => rejectLinuxBasicTextBackend(ss)).toThrow(/Secret Service|gnome-keyring|KWallet/)
    expect(() => rejectLinuxBasicTextBackend(ss)).toThrow(/safeStorage/)
  })

  it('accepts real OS keyring backends and tolerates missing or throwing backend probes', async () => {
    for (const backend of ['keychain', 'dpapi', 'gnome_libsecret', 'kwallet6']) {
      const ss = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => backend }
      expect(isLinuxBasicTextBackend(ss)).toBe(false)
      expect(await isSafeStorageEncryptionAvailable(ss)).toBe(true)
      expect(() => rejectLinuxBasicTextBackend(ss)).not.toThrow()
    }
    expect(isLinuxBasicTextBackend({ isEncryptionAvailable: () => true })).toBe(false)
    expect(isLinuxBasicTextBackend({
      getSelectedStorageBackend: () => { throw new Error('app not ready') }
    })).toBe(false)
  })

  it('localizes the Linux basic_text and generic keychain-unavailable guidance', () => {
    expect(linuxBasicTextUnavailableMessage()).not.toMatch(/\p{Script=Han}/u)
    expect(keychainUnavailableMessage()).not.toMatch(/\p{Script=Han}/u)
    setNativeDisplayLocale('zh')
    expect(linuxBasicTextUnavailableMessage()).toContain('Secret Service')
    expect(linuxBasicTextUnavailableMessage()).toContain('密钥环')
    expect(keychainUnavailableMessage()).toContain('safeStorage')
  })
})
