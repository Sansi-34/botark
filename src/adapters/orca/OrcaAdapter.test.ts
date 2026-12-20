import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcaMainEvent, OrcaRpcRequest, OrcaRpcResponse } from '@shared/ipc'
import type { AdapterEvent } from '../types'
import { OrcaAdapter } from './OrcaAdapter'

describe('OrcaAdapter', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window
  })

  function installBridge(rpcImpl: (req: OrcaRpcRequest) => Promise<OrcaRpcResponse>) {
    const listeners = new Set<(event: OrcaMainEvent) => void>()
    const authStatus = vi.fn().mockResolvedValue({
      accountId: 'acc_orca1',
      signedIn: true,
      botName: 'scout',
      displayName: 'scout',
      handle: 'scout @ local'
    })
    const clearAuth = vi.fn().mockResolvedValue({ accountId: 'acc_orca1', signedIn: false })
    const rpc = vi.fn(rpcImpl)
    ;(globalThis as { window?: unknown }).window = {
      electron: {
        orca: {
          authStatus,
          clearAuth,
          rpc,
          onEvent: (fn: (ev: OrcaMainEvent) => void) => {
            listeners.add(fn)
            return () => listeners.delete(fn)
          }
        }
      }
    }
    return {
      rpc,
      authStatus,
      emit: (ev: OrcaMainEvent) => {
        for (const fn of listeners) fn(ev)
      }
    }
  }

  it('connects, caches bots, sends, and emits the reply message', async () => {
    const bridge = installBridge(async (req) => {
      if (req.op === 'listBots') {
        return { ok: true, data: [{ name: 'scout', model: 'anthropic/claude' }] }
      }
      if (req.op === 'sendMessage') {
        bridge.emit({ type: 'accepted', accountId: req.accountId, requestId: req.requestId! })
        bridge.emit({
          type: 'stream',
          accountId: req.accountId,
          requestId: req.requestId,
          conversationId: req.botId,
          sessionId: 'sess-1',
          messageId: 'm-1',
          text: 'All green.',
          done: true
        })
        return {
          ok: true,
          data: { messageId: 'req-1', sessionId: 'sess-1', replyText: 'All green.', noReply: false }
        }
      }
      return { ok: true, data: {} }
    })
    const adapter = new OrcaAdapter()
    const events: AdapterEvent[] = []
    adapter.subscribe((event) => events.push(event))

    await expect(adapter.connect('acc_orca1')).resolves.toBe('online')
    expect(adapter.listCachedBots('acc_orca1')).toEqual([
      { name: 'scout', model: 'anthropic/claude' }
    ])
    await expect(adapter.listAccounts()).resolves.toMatchObject([
      { id: 'acc_orca1', platformId: 'orca', handle: 'scout @ local' }
    ])

    const onAccepted = vi.fn()
    const receipt = await adapter.sendMessage({
      accountId: 'acc_orca1',
      conversationId: 'bot-1',
      text: 'status?',
      onAccepted
    })
    expect(onAccepted).toHaveBeenCalledTimes(1)
    expect(receipt).toMatchObject({ messageId: 'req-1', sessionId: 'sess-1' })
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'message',
        message: expect.objectContaining({ text: 'All green.', conversationId: 'bot-1' })
      })
    )
  })

  it('maps a post-acceptance failure to no-reply (never re-send)', async () => {
    const bridge = installBridge(async (req) => {
      if (req.op === 'sendMessage') {
        bridge.emit({ type: 'accepted', accountId: req.accountId, requestId: req.requestId! })
        return { ok: false, status: 502, code: 'no-reply', message: 'turn refused' }
      }
      return { ok: true, data: [] }
    })
    const adapter = new OrcaAdapter()
    await adapter.connect('acc_orca1')
    await expect(
      adapter.sendMessage({ accountId: 'acc_orca1', conversationId: 'bot-1', text: 'hi' })
    ).rejects.toMatchObject({ code: 'no-reply' })
  })

  it('rejects attachments as unsupported in this slice', async () => {
    installBridge(async () => ({ ok: true, data: [] }))
    const adapter = new OrcaAdapter()
    await expect(
      adapter.sendMessage({
        accountId: 'acc_orca1',
        conversationId: 'bot-1',
        text: 'see file',
        attachments: [{ id: 'a1', name: 'x.txt', size: 1, mimeType: 'text/plain' }]
      })
    ).rejects.toMatchObject({ code: 'unsupported' })
  })

  it('reports offline without the Electron bridge', async () => {
    const adapter = new OrcaAdapter()
    await expect(adapter.connect('acc_orca1')).resolves.toBe('offline')
    expect(adapter.getStatus('acc_orca1')).toBe('offline')
  })

  it('passes requestId to stopRun when the caller aborts an in-flight send', async () => {
    let sendRequestId: string | undefined
    const bridge = installBridge(async (req) => {
      if (req.op === 'sendMessage') {
        sendRequestId = req.requestId
        return await new Promise<OrcaRpcResponse>(() => undefined)
      }
      if (req.op === 'stopRun') return { ok: true, data: { stopped: true } }
      return { ok: true, data: [] }
    })
    const adapter = new OrcaAdapter()
    const controller = new AbortController()
    const pending = adapter.sendMessage({
      accountId: 'acc_orca1',
      conversationId: 'bot-1',
      text: 'hello',
      signal: controller.signal
    })
    controller.abort()
    await vi.waitFor(() => {
      expect(bridge.rpc).toHaveBeenCalledWith({
        accountId: 'acc_orca1',
        op: 'stopRun',
        requestId: sendRequestId
      })
    })
    expect(sendRequestId).toBeTruthy()
    pending.catch(() => undefined)
  })

  it('maps CLI invalid-input (400) to unsupported without flipping the account to error', async () => {
    installBridge(async (req) => {
      if (req.op === 'sendMessage') {
        return { ok: false, status: 400, code: 'invalid-input', message: 'Leading -- is not allowed' }
      }
      return { ok: true, data: [] }
    })
    const adapter = new OrcaAdapter()
    await expect(
      adapter.sendMessage({ accountId: 'acc_orca1', conversationId: 'bot-1', text: '--now' })
    ).rejects.toMatchObject({ code: 'unsupported', message: 'Leading -- is not allowed' })
    expect(adapter.getStatus('acc_orca1')).toBe('online')
  })

  it('isolates cached session IDs per account when a conversation switches Orca accounts', async () => {
    const sentSessions: Array<{ accountId: string; sessionId?: string }> = []
    const bridge = installBridge(async (req) => {
      if (req.op === 'sendMessage') {
        sentSessions.push({ accountId: req.accountId, sessionId: req.sessionId })
        const sessionId = req.accountId === 'acc_orca1' ? 'sess-host-a' : 'sess-host-b'
        return { ok: true, data: { messageId: 'req-1', sessionId, replyText: 'ok', noReply: false } }
      }
      return { ok: true, data: [] }
    })
    const adapter = new OrcaAdapter()
    await adapter.connect('acc_orca1')
    await adapter.connect('acc_orca2')

    await adapter.sendMessage({ accountId: 'acc_orca1', conversationId: 'bot-1', text: 'first' })
    await adapter.sendMessage({ accountId: 'acc_orca2', conversationId: 'bot-1', text: 'second' })
    bridge.emit({
      type: 'stream',
      accountId: 'acc_orca1',
      conversationId: 'bot-1',
      sessionId: 'sess-host-a-late',
      messageId: 'm-late',
      text: 'late',
      done: true
    })
    await adapter.sendMessage({ accountId: 'acc_orca2', conversationId: 'bot-1', text: 'third' })

    expect(sentSessions).toEqual([
      { accountId: 'acc_orca1', sessionId: undefined },
      { accountId: 'acc_orca2', sessionId: undefined },
      { accountId: 'acc_orca2', sessionId: 'sess-host-b' }
    ])
  })

  it('clears cached sessions on clearAuth sign-out and when the account handle changes', async () => {
    const sentSessions: Array<string | undefined> = []
    let nextSession = 'sess-1'
    const bridge = installBridge(async (req) => {
      if (req.op === 'sendMessage') {
        sentSessions.push(req.sessionId)
        return { ok: true, data: { messageId: 'req-1', sessionId: nextSession, replyText: 'ok', noReply: false } }
      }
      return { ok: true, data: [] }
    })
    const adapter = new OrcaAdapter()
    await adapter.connect('acc_orca1')

    await adapter.sendMessage({ accountId: 'acc_orca1', conversationId: 'bot-1', text: 'first' })
    bridge.emit({ type: 'login', accountId: 'acc_orca1', signedIn: false })
    await adapter.disconnect('acc_orca1')
    nextSession = 'sess-2'
    await adapter.sendMessage({ accountId: 'acc_orca1', conversationId: 'bot-1', text: 'after clearAuth' })

    bridge.emit({
      type: 'login',
      accountId: 'acc_orca1',
      signedIn: true,
      handle: 'scout @ other-host',
      displayName: 'scout'
    })
    nextSession = 'sess-3'
    await adapter.sendMessage({ accountId: 'acc_orca1', conversationId: 'bot-1', text: 'after host switch' })

    bridge.emit({
      type: 'login',
      accountId: 'acc_orca1',
      signedIn: true,
      handle: 'scout @ other-host',
      displayName: 'scout renamed'
    })
    await adapter.sendMessage({ accountId: 'acc_orca1', conversationId: 'bot-1', text: 'same host again' })

    bridge.authStatus.mockResolvedValue({
      accountId: 'acc_orca1',
      signedIn: true,
      botName: 'scout',
      displayName: 'scout',
      handle: 'scout @ other-host'
    })
    await adapter.connect('acc_orca1')
    await adapter.sendMessage({ accountId: 'acc_orca1', conversationId: 'bot-1', text: 'reconnect same host' })

    bridge.authStatus.mockResolvedValue({
      accountId: 'acc_orca1',
      signedIn: true,
      botName: 'scout',
      displayName: 'scout',
      handle: 'scout @ third-host'
    })
    await adapter.connect('acc_orca1')
    await adapter.sendMessage({ accountId: 'acc_orca1', conversationId: 'bot-1', text: 'reconnect new host' })

    expect(sentSessions).toEqual([undefined, undefined, undefined, 'sess-3', 'sess-3', undefined])
  })

  it('does not retain ephemeral room-turn session IDs', async () => {
    const bridge = installBridge(async (req) => {
      if (req.op === 'sendMessage') {
        bridge.emit({
          type: 'stream',
          accountId: req.accountId,
          requestId: req.requestId,
          conversationId: req.botId,
          sessionId: 'sess-room',
          messageId: 'm-room',
          text: 'ok',
          done: true
        })
        return { ok: true, data: { messageId: 'req-room', sessionId: 'sess-room', replyText: 'ok', noReply: false } }
      }
      return { ok: true, data: [] }
    })
    const adapter = new OrcaAdapter()
    await adapter.connect('acc_orca1')
    await adapter.sendMessage({ accountId: 'acc_orca1', conversationId: 'room-turn-ephemeral', text: 'hi' })

    const sessions = (adapter as unknown as { sessionsByAccount: Map<string, Map<string, string>> }).sessionsByAccount
    expect(sessions.get('acc_orca1')?.has('room-turn-ephemeral')).toBeFalsy()
  })
})
