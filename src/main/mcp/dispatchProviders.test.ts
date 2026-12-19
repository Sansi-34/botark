import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DispatchAgentTarget } from '@shared/dispatchMcp'
import { sanitizeDispatchTargets } from './dispatchStore'

const mocks = vi.hoisted(() => ({
  listGrokAgentsForAccounts: vi.fn(),
  runDelegatedGrokTask: vi.fn(),
  listHermesAccountRecords: vi.fn(),
  sendHermesMessage: vi.fn(),
  stopHermesRun: vi.fn(),
  listGeminiAccountIds: vi.fn(),
  loadGeminiCredentials: vi.fn(),
  streamGeminiChat: vi.fn(),
  stopGeminiRun: vi.fn(),
  listStoredDotAccounts: vi.fn(),
  listDots: vi.fn(),
  sendAndWatchDotRoomReply: vi.fn(),
  cancelDotTurn: vi.fn(),
  getPrimaryMuseManager: vi.fn()
}))

vi.mock('../dot/dotAuth', () => ({
  listStoredDotAccounts: mocks.listStoredDotAccounts
}))

vi.mock('../dot/dotClient', () => ({
  listDots: mocks.listDots,
  sendAndWatchDotRoomReply: mocks.sendAndWatchDotRoomReply,
  cancelDotTurn: mocks.cancelDotTurn
}))

vi.mock('../muse/museIpc', () => ({
  getPrimaryMuseManager: mocks.getPrimaryMuseManager
}))

vi.mock('./dispatchGrok', () => ({
  listGrokAgentsForAccounts: mocks.listGrokAgentsForAccounts,
  runDelegatedGrokTask: mocks.runDelegatedGrokTask
}))

vi.mock('../hermes/hermesStore', () => ({
  listHermesAccountRecords: mocks.listHermesAccountRecords,
  hermesHandleFromUrl: (url: string, model?: string) => (model ? `${model}@host` : url)
}))

vi.mock('../hermes/hermesClient', () => ({
  sendHermesMessage: mocks.sendHermesMessage,
  stopHermesRun: mocks.stopHermesRun
}))

vi.mock('../gemini/geminiStore', () => ({
  listAccounts: mocks.listGeminiAccountIds,
  credentials: mocks.loadGeminiCredentials,
  publicConfig: ({ apiKey: _secret, ...rest }: Record<string, unknown>) => rest
}))

vi.mock('../gemini/geminiClient', () => ({
  streamChat: mocks.streamGeminiChat,
  stopRun: mocks.stopGeminiRun
}))

import {
  createDoubaoDispatchProvider,
  decodeProviderAccountId,
  encodeProviderAccountId,
  listAllDispatchAgents,
  readDoubaoEnvConfig,
  runDelegatedTask
} from './dispatchProviders'

describe('dispatchProviders', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listGrokAgentsForAccounts.mockResolvedValue([])
    mocks.listHermesAccountRecords.mockReturnValue([])
    mocks.listGeminiAccountIds.mockReturnValue([])
    mocks.listStoredDotAccounts.mockReturnValue([])
    mocks.getPrimaryMuseManager.mockReturnValue(undefined)
    mocks.stopHermesRun.mockResolvedValue(undefined)
    mocks.cancelDotTurn.mockResolvedValue({ ok: true })
  })

  it('encodes provider account IDs without colons so dispatchStore accepts them', () => {
    const hermesId = encodeProviderAccountId('hermes', 'main-gw')
    const geminiId = encodeProviderAccountId('gemini', 'prod-key')
    const dotId = encodeProviderAccountId('dot', 'openai-1')
    const museId = encodeProviderAccountId('muse', 'meta-1')
    expect(hermesId).toBe('hermes.main-gw')
    expect(geminiId).toBe('gemini.prod-key')
    expect(dotId).toBe('dot.openai-1')
    expect(museId).toBe('muse.meta-1')
    expect(decodeProviderAccountId('hermes', hermesId)).toBe('main-gw')
    expect(decodeProviderAccountId('gemini', geminiId)).toBe('prod-key')
    expect(decodeProviderAccountId('dot', dotId)).toBe('openai-1')
    expect(decodeProviderAccountId('muse', museId)).toBe('meta-1')
    expect(decodeProviderAccountId('hermes', geminiId)).toBeUndefined()

    const sanitized = sanitizeDispatchTargets([
      { accountId: hermesId, agentId: 'hermes' },
      { accountId: geminiId, agentId: 'gemini' },
      { accountId: dotId, agentId: 'tbo-1' },
      { accountId: museId, agentId: 'muse' },
      { accountId: 'grok-1', agentId: 'agent-1' }
    ])
    expect(sanitized).toHaveLength(5)
  })

  it('aggregates Grok, Hermes, and Gemini agents without leaking secrets and isolates provider failures', async () => {
    mocks.listGrokAgentsForAccounts.mockRejectedValue(new Error('grok offline'))
    mocks.listHermesAccountRecords.mockReturnValue([
      {
        accountId: 'gw-1',
        baseUrl: 'https://hermes.example.com',
        displayName: 'Ops Hermes',
        model: 'hermes-4',
        updatedAtMs: 1
      }
    ])
    mocks.listGeminiAccountIds.mockReturnValue(['g-1', 'g-broken'])
    mocks.loadGeminiCredentials.mockImplementation(async (id: string) => {
      if (id === 'g-broken') throw new Error('decrypt failed')
      return { apiKey: 'AIza-secret-must-not-leak', model: 'gemini-2.5-pro', baseUrl: 'https://generativelanguage.googleapis.com' }
    })

    const agents = await listAllDispatchAgents()
    expect(agents).toHaveLength(2)
    expect(agents[0]).toMatchObject({
      platform: 'hermes',
      accountId: 'hermes.gw-1',
      agentId: 'hermes',
      id: 'hermes.gw-1:hermes',
      name: 'Ops Hermes'
    })
    expect(agents[1]).toMatchObject({
      platform: 'gemini',
      accountId: 'gemini.g-1',
      agentId: 'gemini',
      id: 'gemini.g-1:gemini',
      name: 'Gemini gemini-2.5-pro'
    })
    expect(JSON.stringify(agents)).not.toContain('AIza-secret-must-not-leak')
  })

  it('filters mixed allowlists to only matching providers', async () => {
    mocks.listGrokAgentsForAccounts.mockResolvedValue([
      { accountId: 'acc-1', agentId: 'a1', id: 'acc-1:a1', name: 'Alpha', description: '', accountLabel: 'a' }
    ])
    mocks.listHermesAccountRecords.mockReturnValue([
      { accountId: 'gw-1', baseUrl: 'https://h.example', displayName: 'H1', model: 'm1', updatedAtMs: 1 },
      { accountId: 'gw-2', baseUrl: 'https://h2.example', displayName: 'H2', model: 'm2', updatedAtMs: 1 }
    ])
    const allowlist: DispatchAgentTarget[] = [
      { accountId: 'acc-1', agentId: 'a1' },
      { accountId: 'hermes.gw-2', agentId: 'hermes' }
    ]

    const listed = await listAllDispatchAgents(allowlist)
    expect(listed.map((a) => a.id)).toEqual(['acc-1:a1', 'hermes.gw-2:hermes'])
    expect(mocks.listGrokAgentsForAccounts).toHaveBeenCalledWith(['acc-1'])
    expect(mocks.listGeminiAccountIds).not.toHaveBeenCalled()
  })

  it('routes delegated tasks to Grok, Hermes, and Gemini with stripped IDs and abort forwarding', async () => {
    mocks.runDelegatedGrokTask.mockResolvedValue('grok reply')
    mocks.sendHermesMessage.mockResolvedValue({ text: '  hermes reply  ', messageId: 'm1', sessionId: 's1' })
    mocks.streamGeminiChat.mockResolvedValue({
      sessionId: 'gs1',
      message: { id: 'gm1', role: 'bot', text: '  gemini reply  ', createdAt: 1 }
    })

    const ac = new AbortController()
    expect(await runDelegatedTask({ accountId: 'acc-1', agentId: 'a1' }, 't1', ac.signal)).toBe('grok reply')
    expect(mocks.runDelegatedGrokTask).toHaveBeenCalledWith({ accountId: 'acc-1', agentId: 'a1' }, 't1', ac.signal)

    expect(await runDelegatedTask({ accountId: 'hermes.gw-1', agentId: 'hermes' }, 't2', ac.signal)).toBe('hermes reply')
    expect(mocks.sendHermesMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'gw-1',
        text: 't2',
        sessionKey: expect.stringMatching(/^dispatch-/)
      })
    )

    expect(await runDelegatedTask({ accountId: 'gemini.g-1', agentId: 'gemini' }, 't3', ac.signal)).toBe('gemini reply')
    expect(mocks.streamGeminiChat).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'g-1',
        text: 't3',
        conversationId: expect.stringMatching(/^dispatch:/)
      }),
      expect.any(Function)
    )

    let releaseHermes!: () => void
    mocks.sendHermesMessage.mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        releaseHermes = () => reject(new Error('cancelled'))
      })
    )
    const abortCtrl = new AbortController()
    const pending = runDelegatedTask({ accountId: 'hermes.gw-1', agentId: 'hermes' }, 'slow', abortCtrl.signal)
    abortCtrl.abort()
    expect(mocks.stopHermesRun).toHaveBeenCalledWith('gw-1', expect.stringMatching(/^dispatch_hermes_/))
    releaseHermes()
    await expect(pending).rejects.toThrow('Timed out waiting for the agent reply.')
  })

  it('lists and routes ChatGPT Dot and Meta Muse safely with abort forwarding', async () => {
    mocks.listStoredDotAccounts.mockReturnValue([
      { accountId: 'd-1', accessToken: 'dot-secret-token', email: 'dot@example.com' },
      { accountId: 'd-empty', accessToken: '' }
    ])
    mocks.listDots.mockResolvedValue({
      items: [
        { id: 'tbo-alpha', displayName: 'Work Dot' },
        { id: 'bad:id', displayName: 'Invalid' }
      ]
    })
    mocks.sendAndWatchDotRoomReply.mockResolvedValue({
      roomId: 'room-1',
      sentMessage: { id: 'u1', text: 'hi' },
      replies: [{ id: 'b1', text: ' Dot part 1 ' }, { id: 'b2', text: 'Dot part 2' }]
    })

    const sendIsolatedTextTurn = vi.fn(async () => 'muse reply')
    mocks.getPrimaryMuseManager.mockReturnValue({
      listActiveSessions: () => [
        { accountId: 'm-1', signedIn: true, ready: true },
        { accountId: 'm-out', signedIn: false, ready: false }
      ],
      sendIsolatedTextTurn
    })

    const listed = await listAllDispatchAgents()
    expect(listed.map((a) => a.id)).toEqual(['dot.d-1:tbo-alpha', 'muse.m-1:muse'])
    expect(listed[0]).toMatchObject({ platform: 'dot', name: 'Work Dot' })
    expect(listed[1]).toMatchObject({ platform: 'muse', name: 'Meta Muse (m-1)' })
    expect(JSON.stringify(listed)).not.toContain('dot-secret-token')

    const ac = new AbortController()
    expect(await runDelegatedTask({ accountId: 'dot.d-1', agentId: 'tbo-alpha' }, 'check status', ac.signal))
      .toBe('Dot part 1\n\nDot part 2')
    expect(mocks.sendAndWatchDotRoomReply).toHaveBeenCalledWith(
      'd-1',
      expect.objectContaining({ dotId: 'tbo-alpha', text: 'check status', timeoutMs: 115_000 })
    )

    expect(await runDelegatedTask({ accountId: 'muse.m-1', agentId: 'muse' }, 'draft note', ac.signal))
      .toBe('muse reply')
    expect(sendIsolatedTextTurn).toHaveBeenCalledWith('m-1', 'draft note', ac.signal)

    let releaseDot!: () => void
    mocks.sendAndWatchDotRoomReply.mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        releaseDot = () => reject(new Error('dot cancelled'))
      })
    )
    const dotAbort = new AbortController()
    const pendingDot = runDelegatedTask({ accountId: 'dot.d-1', agentId: 'tbo-alpha' }, 'slow', dotAbort.signal)
    dotAbort.abort()
    expect(mocks.cancelDotTurn).toHaveBeenCalledWith('d-1', 'tbo-alpha', expect.stringMatching(/^dispatch_dot_/))
    releaseDot()
    await expect(pendingDot).rejects.toThrow('Timed out waiting for the agent reply.')

    mocks.getPrimaryMuseManager.mockReturnValue(undefined)
    expect(await listAllDispatchAgents([{ accountId: 'muse.m-1', agentId: 'muse' }])).toEqual([])
    await expect(runDelegatedTask({ accountId: 'muse.m-1', agentId: 'muse' }, 'hi', ac.signal))
      .rejects.toThrow('Meta Muse session manager is not active')
  })

  it('validates Doubao/Ark env config, keeps secrets hidden, and calls chat/completions', async () => {
    expect(readDoubaoEnvConfig({})).toBeNull()
    expect(readDoubaoEnvConfig({
      BOTARK_DOUBAO_API_KEY: 'ark-secret-123',
      BOTARK_DOUBAO_MODEL: 'ep-1',
      BOTARK_DOUBAO_BASE_URL: 'http://remote.example.com/api/v3'
    })).toBeNull()

    const loopback = readDoubaoEnvConfig({
      BOTARK_DOUBAO_API_KEY: 'ark-secret-123',
      BOTARK_DOUBAO_MODEL: 'ep-1, bad:id, ep-2, ep-1',
      BOTARK_DOUBAO_BASE_URL: 'http://127.0.0.1:9000/api/v3/'
    })
    expect(loopback).toMatchObject({
      baseUrl: 'http://127.0.0.1:9000/api/v3',
      models: ['ep-1', 'ep-2']
    })

    const env = {
      BOTARK_DOUBAO_API_KEY: 'ark-secret-key-must-not-leak',
      BOTARK_DOUBAO_MODEL: 'ep-2026-main',
      BOTARK_DOUBAO_NAME: '小豆助手',
      BOTARK_DOUBAO_SYSTEM_PROMPT: '你是简洁的运维助手。'
    }
    const fetchImpl = vi.fn(async (_proxy: string | undefined, url: string, init?: RequestInit) => {
      expect(url).toBe('https://ark.cn-beijing.volces.com/api/v3/chat/completions')
      expect((init?.headers as Record<string, string>)['Authorization']).toBe('Bearer ark-secret-key-must-not-leak')
      const body = JSON.parse(String(init?.body)) as { model: string; messages: Array<{ role: string; content: string }>; stream: boolean }
      expect(body.model).toBe('ep-2026-main')
      expect(body.stream).toBe(false)
      expect(body.messages).toEqual([
        { role: 'system', content: '你是简洁的运维助手。' },
        { role: 'user', content: '总结一下部署步骤' }
      ])
      return new Response(JSON.stringify({ choices: [{ message: { content: '  1. 构建 2. 启动  ' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    })
    const provider = createDoubaoDispatchProvider({ getEnv: () => env, fetchImpl })

    const agents = await listAllDispatchAgents(undefined, [provider])
    expect(agents).toEqual([
      {
        platform: 'doubao',
        accountId: 'doubao.default',
        agentId: 'ep-2026-main',
        id: 'doubao.default:ep-2026-main',
        name: '小豆助手',
        description: 'Doubao / Volcano Ark API · ep-2026-main',
        accountLabel: 'default'
      }
    ])
    expect(JSON.stringify(agents)).not.toContain('ark-secret-key-must-not-leak')

    const ac = new AbortController()
    expect(await runDelegatedTask({ accountId: 'doubao.default', agentId: 'ep-2026-main' }, '总结一下部署步骤', ac.signal, [provider]))
      .toBe('1. 构建 2. 启动')

    fetchImpl.mockResolvedValueOnce(new Response('ark-secret-key-must-not-leak echoed', { status: 401 }))
    await expect(
      runDelegatedTask({ accountId: 'doubao.default', agentId: 'ep-2026-main' }, 'hi', ac.signal, [provider])
    ).rejects.toThrow('Doubao API request failed (HTTP 401)')
  })
})
