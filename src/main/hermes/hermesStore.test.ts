import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  dir: '',
  backend: 'gnome_libsecret' as string,
  encrypt: vi.fn((plain: string) => Buffer.from(`enc:${plain}`, 'utf8'))
}))

vi.mock('electron', () => ({
  app: { getPath: () => state.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => state.backend,
    encryptString: state.encrypt,
    decryptString: (buf: Buffer) => {
      const raw = buf.toString('utf8')
      if (!raw.startsWith('enc:')) throw new Error('bad ciphertext')
      return raw.slice(4)
    }
  }
}))

const {
  clearHermesAccount,
  getHermesAccount,
  getHermesAccountRevision,
  saveHermesAccount
} = await import('./hermesStore')

beforeEach(() => {
  state.dir = mkdtempSync(join(tmpdir(), 'hermes-store-test-'))
  state.backend = 'gnome_libsecret'
  state.encrypt.mockClear()
})

afterEach(async () => {
  await clearHermesAccount('*')
  rmSync(state.dir, { recursive: true, force: true })
})

describe('hermesStore safeStorage backend guard', () => {
  it('rejects Linux basic_text weak encryption with actionable Secret Service guidance and writes nothing', async () => {
    state.backend = 'basic_text'
    await expect(saveHermesAccount({
      accountId: 'hermes-linux',
      baseUrl: 'http://127.0.0.1:8642',
      apiKey: 'TOP_SECRET_HERMES_KEY',
      expectedRevision: getHermesAccountRevision('hermes-linux')
    })).rejects.toThrow(/Secret Service|gnome-keyring|KWallet/)

    const file = join(state.dir, 'hermes-accounts.json')
    const raw = existsSync(file) ? readFileSync(file, 'utf8') : '{}'
    expect(state.encrypt).not.toHaveBeenCalled()
    expect(raw).not.toContain('TOP_SECRET_HERMES_KEY')
    expect(JSON.parse(raw)).not.toHaveProperty('hermes-linux')
  })

  it('still encrypts and decrypts API keys when a real OS keyring backend is selected', async () => {
    await saveHermesAccount({
      accountId: 'hermes-keyring',
      baseUrl: 'http://127.0.0.1:8642',
      apiKey: 'keyring-secret',
      expectedRevision: getHermesAccountRevision('hermes-keyring')
    })
    expect(getHermesAccount('hermes-keyring')?.apiKey).toBe('keyring-secret')
    expect(readFileSync(join(state.dir, 'hermes-accounts.json'), 'utf8')).not.toContain('keyring-secret')
  })

  it('allows reading legacy ciphertext for recovery without encrypting new secrets', () => {
    writeFileSync(join(state.dir, 'hermes-accounts.json'), JSON.stringify({
      legacy: {
        baseUrl: 'http://127.0.0.1:8642',
        apiKeyEnc: Buffer.from('enc:legacy-key', 'utf8').toString('base64'),
        updatedAtMs: 1
      }
    }))
    state.backend = 'basic_text'
    expect(getHermesAccount('legacy')?.apiKey).toBe('legacy-key')
    expect(state.encrypt).not.toHaveBeenCalled()
  })
})
