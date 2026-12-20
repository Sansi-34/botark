import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
  clearDsBotAccount,
  getDsBotAccount,
  getDsBotAccountRevision,
  saveDsBotAccount
} = await import('./dsBotStore')

beforeEach(() => {
  state.dir = mkdtempSync(join(tmpdir(), 'dsbot-store-test-'))
  state.backend = 'gnome_libsecret'
  state.encrypt.mockClear()
})

afterEach(async () => {
  await clearDsBotAccount('*')
  rmSync(state.dir, { recursive: true, force: true })
})

describe('dsBotStore safeStorage backend guard', () => {
  it('rejects Linux basic_text weak encryption with actionable Secret Service guidance and writes nothing', async () => {
    state.backend = 'basic_text'
    await expect(saveDsBotAccount({
      accountId: 'dsbot-linux',
      mode: 'mcp',
      baseUrl: 'http://127.0.0.1:8797/mcp',
      secret: 'TOP_SECRET_DSBOT_TOKEN',
      expectedRevision: getDsBotAccountRevision('dsbot-linux')
    })).rejects.toThrow(/Secret Service|gnome-keyring|KWallet/)

    expect(state.encrypt).not.toHaveBeenCalled()
    const file = join(state.dir, 'dsbot-accounts.json')
    const diskRaw = existsSync(file) ? readFileSync(file, 'utf8') : '{}'
    expect(diskRaw).not.toContain('TOP_SECRET_DSBOT_TOKEN')
    expect(JSON.parse(diskRaw)).not.toHaveProperty('dsbot-linux')
  })

  it('rejects basic_text when saving relay private keys and access tokens', async () => {
    state.backend = 'basic_text'
    await expect(saveDsBotAccount({
      accountId: 'dsbot-relay',
      mode: 'relay',
      privateKey: 'RELAY_PRIVATE_KEY',
      accessToken: 'RELAY_ACCESS_TOKEN',
      expectedRevision: getDsBotAccountRevision('dsbot-relay')
    })).rejects.toThrow(/Secret Service|gnome-keyring|KWallet/)
    expect(state.encrypt).not.toHaveBeenCalled()
  })

  it('still encrypts and decrypts secrets when a real OS keyring backend is selected', async () => {
    await saveDsBotAccount({
      accountId: 'dsbot-keyring',
      mode: 'mcp',
      baseUrl: 'http://127.0.0.1:8797/mcp',
      secret: 'keyring-dsbot-secret',
      expectedRevision: getDsBotAccountRevision('dsbot-keyring')
    })
    expect(getDsBotAccount('dsbot-keyring')?.secret).toBe('keyring-dsbot-secret')
    expect(readFileSync(join(state.dir, 'dsbot-accounts.json'), 'utf8')).not.toContain('keyring-dsbot-secret')
  })
})
