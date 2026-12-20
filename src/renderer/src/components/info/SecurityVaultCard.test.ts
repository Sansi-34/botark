import { afterEach, describe, expect, it } from 'vitest'
import { usePrefsStore } from '@/store/prefsStore'
import { keychainEncryptionLabel } from './SecurityVaultCard'

const originalLocale = usePrefsStore.getState().locale

afterEach(() => {
  usePrefsStore.setState({ locale: originalLocale })
})

describe('SecurityVaultCard keychainEncryptionLabel', () => {
  it('labels a Linux basic_text fallback as keyring-unavailable instead of browser preview mode', () => {
    usePrefsStore.setState({ locale: 'en' })
    const label = keychainEncryptionLabel({
      keychainAvailable: false,
      cipherSuite:
        'Linux Secret Service keyring (gnome-keyring / KWallet) unavailable; refusing plaintext-equivalent basic_text encryption'
    })
    expect(label).not.toBe('Browser preview mode')
    expect(label).toMatch(/keyring unavailable/i)
  })

  it('localizes keyring-unavailable copy for generic and Linux basic_text states', () => {
    usePrefsStore.setState({ locale: 'zh' })
    const linuxLabel = keychainEncryptionLabel({
      keychainAvailable: false,
      cipherSuite: 'Linux 未启用 Secret Service 密钥环（gnome-keyring / KWallet），拒绝 basic_text 明文等效加密'
    })
    const genericLabel = keychainEncryptionLabel({
      keychainAvailable: false,
      cipherSuite: '钥匙串未就绪（拒绝明文落盘）'
    })
    expect(linuxLabel).not.toBe('浏览器预览模式')
    expect(linuxLabel).toMatch(/密钥环|钥匙串/)
    expect(genericLabel).not.toBe('浏览器预览模式')
    expect(genericLabel).toMatch(/钥匙串/)
  })

  it('reserves browser preview copy for missing status and active copy for an available keychain', () => {
    usePrefsStore.setState({ locale: 'en' })
    expect(keychainEncryptionLabel(null)).toBe('Browser preview mode')
    expect(keychainEncryptionLabel(undefined)).toBe('Browser preview mode')
    expect(
      keychainEncryptionLabel({
        keychainAvailable: true,
        cipherSuite: 'OS Keychain · AES-256-GCM (safeStorage)'
      })
    ).toBe('AES-256-GCM active')
  })
})
