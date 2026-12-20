import type { Bot, ChatMessage } from '@/types'
import type { DraftAttachment } from './attachmentDraft'

export type ComposerDraftSnapshot = {
  text: string
  attachments: DraftAttachment[]
}

export type ComposerDraftStore = ReturnType<typeof createComposerDraftStore>

interface DraftEntry {
  key: string
  botId: string
  accountId?: string
  snapshot: ComposerDraftSnapshot
  bytes: number
}

interface BotDraftSessionState {
  scopeKey: string
  draftKey: string
  instanceSeq: number
  freshSeq: number
  hasLocalTurn: boolean
  lastSessionId: string | undefined
  lastBotRef: Bot
  lastMessages: ChatMessage[]
  boundSessionIds: Set<string>
}

export interface ResolveDraftInput {
  bot: Bot
  messages: ChatMessage[]
  typing: boolean
}

const DEFAULT_MAX_ENTRIES = 32
const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024
const DEFAULT_MAX_ENTRY_BYTES = 24 * 1024 * 1024

function estimateSnapshotBytes(snapshot: ComposerDraftSnapshot): number {
  let bytes = snapshot.text.length * 2
  for (const entry of snapshot.attachments) {
    const { file } = entry
    bytes += 64 + file.name.length * 2 + (file.mimeType?.length ?? 0) + (file.dataBase64?.length ?? 0)
  }
  return bytes
}

function sessionSlot(scopeKey: string, sessionId: string): string {
  return `${scopeKey}|s:${JSON.stringify(sessionId)}`
}

function freshSlot(scopeKey: string, seq: number): string {
  return `${scopeKey}|fresh:${seq}`
}

export function createComposerDraftStore(opts: {
  maxEntries?: number
  maxTotalBytes?: number
  maxEntryBytes?: number
} = {}) {
  const maxEntries = Math.max(1, opts.maxEntries ?? DEFAULT_MAX_ENTRIES)
  const maxTotalBytes = Math.max(1, opts.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES)
  const maxEntryBytes = Math.min(maxTotalBytes, Math.max(1, opts.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES))
  const entries = new Map<string, DraftEntry>()
  const sessions = new Map<string, BotDraftSessionState>()
  let totalBytes = 0

  const remove = (key: string): void => {
    const existing = entries.get(key)
    if (!existing) return
    entries.delete(key)
    totalBytes -= existing.bytes
  }

  const evictFor = (incomingBytes: number, keepKey: string): void => {
    for (const [oldestKey] of entries) {
      if (entries.size < maxEntries && totalBytes + incomingBytes <= maxTotalBytes) break
      if (oldestKey === keepKey) continue
      remove(oldestKey)
    }
  }

  const store = {
    get size(): number {
      return entries.size
    },
    get bytes(): number {
      return totalBytes
    },
    has(key: string): boolean {
      return entries.has(key)
    },
    get(key: string): ComposerDraftSnapshot | undefined {
      const entry = entries.get(key)
      if (!entry) return undefined
      entries.delete(key)
      entries.set(key, entry)
      return entry.snapshot
    },
    set(key: string, owner: { botId: string; accountId?: string }, snapshot: ComposerDraftSnapshot): void {
      remove(key)
      if (!snapshot.text && snapshot.attachments.length === 0) return
      const bytes = estimateSnapshotBytes(snapshot)
      if (bytes > maxEntryBytes) return
      evictFor(bytes, key)
      entries.set(key, { key, botId: owner.botId, accountId: owner.accountId, snapshot, bytes })
      totalBytes += bytes
    },
    delete: remove,
    rekey(fromKey: string, toKey: string, owner: { botId: string; accountId?: string }): void {
      if (fromKey === toKey) return
      const from = entries.get(fromKey)
      remove(fromKey)
      if (!from) return
      remove(toKey)
      evictFor(from.bytes, toKey)
      entries.set(toKey, { key: toKey, botId: owner.botId, accountId: owner.accountId, snapshot: from.snapshot, bytes: from.bytes })
      totalBytes += from.bytes
    },
    prune(live: { botIds: ReadonlySet<string>; accountIds: ReadonlySet<string> }): void {
      for (const [key, entry] of entries) {
        if (!live.botIds.has(entry.botId) || (entry.accountId && !live.accountIds.has(entry.accountId))) {
          remove(key)
        }
      }
      for (const botId of sessions.keys()) {
        if (!live.botIds.has(botId)) sessions.delete(botId)
      }
    },
    resolveDraftTarget({ bot, messages, typing }: ResolveDraftInput): { draftKey: string; instanceKey: string } {
      const scopeKey = JSON.stringify([bot.id, bot.activeAccountId, bot.hermesSessionKey, bot.selectedAgentId])
      const sessionId = bot.activeSessionId
      const owner = { botId: bot.id, accountId: bot.activeAccountId }
      let state = sessions.get(bot.id)

      if (!state || state.scopeKey !== scopeKey) {
        const freshSeq = sessionId ? 0 : 1
        state = {
          scopeKey,
          draftKey: sessionId ? sessionSlot(scopeKey, sessionId) : freshSlot(scopeKey, freshSeq),
          instanceSeq: 1,
          freshSeq,
          hasLocalTurn: !sessionId && (typing || messages.length > 0),
          lastSessionId: sessionId,
          lastBotRef: bot,
          lastMessages: messages,
          boundSessionIds: new Set(sessionId ? [sessionId] : [])
        }
        sessions.set(bot.id, state)
        return { draftKey: state.draftKey, instanceKey: `${scopeKey}|inst:${state.instanceSeq}` }
      }

      if (sessionId) {
        if (state.lastSessionId === undefined) {
          const alreadyBound = state.boundSessionIds.has(sessionId)
          const nextKey = sessionSlot(scopeKey, sessionId)
          if (!alreadyBound || state.hasLocalTurn) {
            store.rekey(state.draftKey, nextKey, owner)
          } else {
            state.instanceSeq += 1
          }
          state.draftKey = nextKey
          state.boundSessionIds.add(sessionId)
        } else if (state.lastSessionId !== sessionId) {
          state.draftKey = sessionSlot(scopeKey, sessionId)
          state.boundSessionIds.add(sessionId)
          state.instanceSeq += 1
        }
        state.hasLocalTurn = false
      } else {
        const freshReset =
          state.lastSessionId === undefined &&
          messages !== state.lastMessages &&
          messages.length === 0 &&
          bot !== state.lastBotRef
        if (state.lastSessionId !== undefined || freshReset) {
          state.freshSeq += 1
          state.draftKey = freshSlot(scopeKey, state.freshSeq)
          state.instanceSeq += 1
          state.hasLocalTurn = false
        } else if (typing || messages.length > 0) {
          state.hasLocalTurn = true
        }
      }

      state.lastSessionId = sessionId
      state.lastBotRef = bot
      state.lastMessages = messages
      return { draftKey: state.draftKey, instanceKey: `${scopeKey}|inst:${state.instanceSeq}` }
    }
  }

  return store
}
