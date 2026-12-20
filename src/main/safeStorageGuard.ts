import { nativeDisplayCopy } from './nativeDisplayCopy'

export interface SafeStorageLike {
  isEncryptionAvailable?: () => boolean
  isAsyncEncryptionAvailable?: () => Promise<boolean>
  getSelectedStorageBackend?: () => string
}

export function isLinuxBasicTextBackend(ss?: SafeStorageLike | null): boolean {
  try {
    return ss?.getSelectedStorageBackend?.() === 'basic_text'
  } catch {
    return false
  }
}

export function linuxBasicTextUnavailableMessage(): string {
  return nativeDisplayCopy(
    'Linux 系统密钥环（Secret Service，如 gnome-keyring 或 KWallet）未运行或未解锁，safeStorage 已回退为 basic_text 固定密钥，已拒绝明文落盘。请安装并解锁系统密钥环后重试',
    'Linux system keyring (Secret Service, such as gnome-keyring or KWallet) is not running or unlocked; safeStorage fell back to the fixed-key basic_text backend, so BotArk refused to save secrets in plaintext. Install and unlock a system keyring, then retry.'
  )
}

export function keychainUnavailableMessage(): string {
  return nativeDisplayCopy(
    '系统钥匙串加密（safeStorage）当前不可用，已拒绝明文落盘',
    'OS keychain encryption (safeStorage) is unavailable; unlock your keyring and retry. Refused to save secrets in plaintext.'
  )
}

/** Underlying backend availability, still allowing recovery decryption of existing ciphertexts. */
export async function isSafeStorageBackendAvailable(ss?: SafeStorageLike | null): Promise<boolean> {
  if (!ss) return false
  try {
    return typeof ss.isAsyncEncryptionAvailable === 'function'
      ? Boolean(await ss.isAsyncEncryptionAvailable())
      : Boolean(ss.isEncryptionAvailable?.())
  } catch {
    return false
  }
}

/** Fail-closed write availability: Linux `basic_text` uses a hardcoded key and is never acceptable. */
export async function isSafeStorageEncryptionAvailable(ss?: SafeStorageLike | null): Promise<boolean> {
  return !isLinuxBasicTextBackend(ss) && (await isSafeStorageBackendAvailable(ss))
}

export function rejectLinuxBasicTextBackend(ss?: SafeStorageLike | null): void {
  if (isLinuxBasicTextBackend(ss)) {
    throw new Error(linuxBasicTextUnavailableMessage())
  }
}
