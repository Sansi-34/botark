import { describe, expect, it } from 'vitest'
import type { Bot, ChatMessage } from '@/types'
import type { DraftAttachment } from './attachmentDraft'
import { createComposerDraftStore } from './composerDraftStore'

function makeBot(id: string, accountId = 'acc_1', activeSessionId: string | undefined = undefined): Bot {
  return {
    id,
    name: id,
    emoji: '',
    description: '',
    platformId: 'gemini-web',
    groupId: 'g1',
    accountIds: [accountId],
    activeAccountId: accountId,
    activeSessionId,
    memory: [],
    notes: '',
    createdAt: 1,
    unread: 0
  }
}

function attachment(name: string, base64Length: number): DraftAttachment {
  return {
    status: 'ready',
    file: {
      id: `att_${name}`,
      name,
      size: base64Length,
      mimeType: 'application/octet-stream',
      dataBase64: 'A'.repeat(base64Length)
    }
  }
}

const msg = (id: string): ChatMessage => ({ id, botId: 'bot_1', accountId: 'acc_1', role: 'user', text: id, createdAt: 1 })

describe('createComposerDraftStore bounds, pruning & session resolution', () => {
  it('evicts least-recently-used drafts beyond maxEntries and refreshes recency on get/set', () => {
    const store = createComposerDraftStore({ maxEntries: 2 })
    const owner = { botId: 'bot_1', accountId: 'acc_1' }
    store.set('k1', owner, { text: 'one', attachments: [] })
    store.set('k2', owner, { text: 'two', attachments: [] })
    expect(store.get('k1')?.text).toBe('one') // k2 is now oldest

    store.set('k3', owner, { text: 'three', attachments: [] })
    expect(store.has('k2')).toBe(false)
    expect(store.has('k1')).toBe(true)
    expect(store.has('k3')).toBe(true)
    expect(store.size).toBe(2)

    store.set('k1', owner, { text: '', attachments: [] })
    expect(store.has('k1')).toBe(false)
    expect(store.bytes).toBeGreaterThan(0)
  })

  it('enforces total and per-entry byte budgets for large base64 attachments', () => {
    const store = createComposerDraftStore({ maxEntries: 10, maxTotalBytes: 2000, maxEntryBytes: 900 })
    const owner = { botId: 'bot_1', accountId: 'acc_1' }
    store.set('big1', owner, { text: '', attachments: [attachment('a.bin', 600)] })
    store.set('big2', owner, { text: '', attachments: [attachment('b.bin', 600)] })
    expect(store.size).toBe(2)

    store.set('big3', owner, { text: '', attachments: [attachment('c.bin', 600)] })
    expect(store.has('big1')).toBe(false)
    expect(store.has('big2')).toBe(true)
    expect(store.has('big3')).toBe(true)
    expect(store.bytes).toBeLessThanOrEqual(2000)

    store.set('huge', owner, { text: '', attachments: [attachment('huge.bin', 5000)] })
    expect(store.has('huge')).toBe(false)
  })

  it('prunes drafts and session trackers for deleted bots and deleted accounts', () => {
    const store = createComposerDraftStore()
    store.set('keep', { botId: 'bot_live', accountId: 'acc_live' }, { text: 'keep', attachments: [] })
    store.set('gone-bot', { botId: 'bot_deleted', accountId: 'acc_live' }, { text: 'drop bot', attachments: [] })
    store.set('gone-acc', { botId: 'bot_live', accountId: 'acc_deleted' }, { text: 'drop acc', attachments: [] })
    store.resolveDraftTarget({ bot: makeBot('bot_deleted', 'acc_live', 's1'), messages: [], typing: false })

    store.prune({ botIds: new Set(['bot_live']), accountIds: new Set(['acc_live']) })

    expect(store.has('keep')).toBe(true)
    expect(store.has('gone-bot')).toBe(false)
    expect(store.has('gone-acc')).toBe(false)
    expect(store.size).toBe(1)
  })

  it('re-keys an active fresh draft to its resolved session id without changing instanceKey', () => {
    const store = createComposerDraftStore()
    const freshBot = makeBot('bot_1', 'acc_1', undefined)
    const empty: ChatMessage[] = []
    const first = store.resolveDraftTarget({ bot: freshBot, messages: empty, typing: false })
    store.set(first.draftKey, { botId: 'bot_1', accountId: 'acc_1' }, { text: 'follow-up', attachments: [] })

    const resolvedBot = { ...freshBot, activeSessionId: 'sess_new' }
    const second = store.resolveDraftTarget({ bot: resolvedBot, messages: [msg('u1')], typing: true })
    expect(second.instanceKey).toBe(first.instanceKey)
    expect(second.draftKey).not.toBe(first.draftKey)
    expect(store.has(first.draftKey)).toBe(false)
    expect(store.get(second.draftKey)?.text).toBe('follow-up')

    // A subsequent fresh reset gets a brand-new token and never collides with the old undefined slot.
    const resetBot = { ...resolvedBot, activeSessionId: undefined }
    const third = store.resolveDraftTarget({ bot: resetBot, messages: [], typing: false })
    expect(third.draftKey).not.toBe(first.draftKey)
    expect(third.instanceKey).not.toBe(second.instanceKey)
    expect(store.get(third.draftKey)).toBeUndefined()
  })

  it('does not rekey an unsubmitted empty fresh draft over an already-bound session with messages', () => {
    const store = createComposerDraftStore()
    const owner = { botId: 'bot_1', accountId: 'acc_1' }
    const sessA = makeBot('bot_1', 'acc_1', 'sess_a')
    const sessAMessages = [msg('a1')]
    const aTarget = store.resolveDraftTarget({ bot: sessA, messages: sessAMessages, typing: false })
    store.set(aTarget.draftKey, owner, { text: 'Draft for A', attachments: [] })

    const freshBot = { ...sessA, activeSessionId: undefined }
    const empty: ChatMessage[] = []
    const freshTarget = store.resolveDraftTarget({ bot: freshBot, messages: empty, typing: false })
    store.set(freshTarget.draftKey, owner, { text: 'Unsent new-chat draft', attachments: [] })

    const backToA = store.resolveDraftTarget({ bot: sessA, messages: sessAMessages, typing: false })
    expect(backToA.draftKey).toBe(aTarget.draftKey)
    expect(backToA.instanceKey).not.toBe(freshTarget.instanceKey)
    expect(store.get(backToA.draftKey)?.text).toBe('Draft for A')
    expect(store.get(freshTarget.draftKey)?.text).toBe('Unsent new-chat draft')
  })

  it('still rekeys when the fresh scope itself sent a turn that resolves to an already-bound session id', () => {
    const store = createComposerDraftStore()
    const owner = { botId: 'bot_1', accountId: 'acc_1' }
    const roomBot = makeBot('bot_1', 'acc_1', 'room_main')
    store.resolveDraftTarget({ bot: roomBot, messages: [msg('old')], typing: false })

    const freshBot = { ...roomBot, activeSessionId: undefined }
    const freshTarget = store.resolveDraftTarget({ bot: freshBot, messages: [], typing: false })
    const sentMessages = [msg('u_live')]
    store.resolveDraftTarget({ bot: freshBot, messages: sentMessages, typing: true })
    store.set(freshTarget.draftKey, owner, { text: 'Live follow-up', attachments: [] })

    const resolved = store.resolveDraftTarget({ bot: roomBot, messages: sentMessages, typing: true })
    expect(resolved.instanceKey).toBe(freshTarget.instanceKey)
    expect(store.has(freshTarget.draftKey)).toBe(false)
    expect(store.get(resolved.draftKey)?.text).toBe('Live follow-up')
  })
})
