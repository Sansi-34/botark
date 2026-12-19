import { randomUUID } from 'node:crypto'
import type {
  DispatchAgentTarget,
  DispatchGrokAgentOption,
  DispatchPlatform
} from '@shared/dispatchMcp'
import { cancelDotTurn, listDots, sendAndWatchDotRoomReply } from '../dot/dotClient'
import { listStoredDotAccounts } from '../dot/dotAuth'
import { streamChat as streamGeminiChat, stopRun as stopGeminiRun } from '../gemini/geminiClient'
import {
  credentials as loadGeminiCredentials,
  listAccounts as listGeminiAccountIds,
  publicConfig as publicGeminiConfig
} from '../gemini/geminiStore'
import { sendHermesMessage, stopHermesRun } from '../hermes/hermesClient'
import { hermesHandleFromUrl, listHermesAccountRecords } from '../hermes/hermesStore'
import { getPrimaryMuseManager } from '../muse/museIpc'
import { proxyFetch } from '../proxyTransport'
import { listGrokAgentsForAccounts, runDelegatedGrokTask } from './dispatchGrok'
import { canonicalDispatchAgentId } from './dispatchServer'

export type PrefixedDispatchPlatform = Exclude<DispatchPlatform, 'grok'>

const PLATFORM_PREFIXES: Record<PrefixedDispatchPlatform, string> = {
  hermes: 'hermes.',
  gemini: 'gemini.',
  dot: 'dot.',
  muse: 'muse.',
  doubao: 'doubao.'
}

const DOUBAO_DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'
const DOUBAO_DEFAULT_ACCOUNT_ID = 'default'

const ALL_PREFIXES = Object.values(PLATFORM_PREFIXES)

export interface DispatchProvider {
  readonly platform: DispatchPlatform
  matchesTarget(target: DispatchAgentTarget): boolean
  listAgents(targets?: readonly DispatchAgentTarget[]): Promise<DispatchGrokAgentOption[]>
  runTask(target: DispatchAgentTarget, task: string, signal: AbortSignal): Promise<string>
}

export function encodeProviderAccountId(platform: PrefixedDispatchPlatform, rawAccountId: string): string {
  return `${PLATFORM_PREFIXES[platform]}${rawAccountId.trim()}`
}

export function decodeProviderAccountId(
  platform: PrefixedDispatchPlatform,
  encodedAccountId: string
): string | undefined {
  const prefix = PLATFORM_PREFIXES[platform]
  if (!encodedAccountId.startsWith(prefix)) return undefined
  const raw = encodedAccountId.slice(prefix.length).trim()
  return raw || undefined
}

function targetKey(target: DispatchAgentTarget): string {
  return `${target.accountId}:${target.agentId}`
}

function filterToTargets(
  agents: DispatchGrokAgentOption[],
  targets?: readonly DispatchAgentTarget[]
): DispatchGrokAgentOption[] {
  if (!targets) return agents
  const allowed = new Set(targets.map(targetKey))
  return agents.filter((agent) => allowed.has(targetKey(agent)))
}

function abortError(message: string): Error {
  return new Error(message)
}

export const grokDispatchProvider: DispatchProvider = {
  platform: 'grok',
  matchesTarget(target) {
    return !ALL_PREFIXES.some((prefix) => target.accountId.startsWith(prefix))
  },
  async listAgents(targets) {
    const accountIds = targets
      ? [...new Set(targets.filter((t) => grokDispatchProvider.matchesTarget(t)).map((t) => t.accountId))]
      : undefined
    if (accountIds && accountIds.length === 0) return []
    const agents = await listGrokAgentsForAccounts(accountIds)
    return filterToTargets(
      agents.map((agent) => ({ ...agent, platform: 'grok' as const })),
      targets
    )
  },
  runTask: runDelegatedGrokTask
}

export const hermesDispatchProvider: DispatchProvider = {
  platform: 'hermes',
  matchesTarget(target) {
    return target.accountId.startsWith(PLATFORM_PREFIXES.hermes)
  },
  async listAgents(targets) {
    const records = listHermesAccountRecords()
    const options: DispatchGrokAgentOption[] = records.map((rec) => {
      const accountId = encodeProviderAccountId('hermes', rec.accountId)
      const agentId = 'hermes'
      const handle = hermesHandleFromUrl(rec.baseUrl, rec.model)
      const label = rec.displayName?.trim() || handle || rec.accountId
      const desc = [rec.model ? `Model: ${rec.model}` : '', handle].filter(Boolean).join(' · ')
      return {
        platform: 'hermes',
        accountId,
        agentId,
        id: canonicalDispatchAgentId(accountId, agentId),
        name: label,
        description: desc || 'Hermes Agent gateway',
        accountLabel: label
      }
    })
    return filterToTargets(options, targets)
  },
  async runTask(target, task, signal) {
    const rawAccountId = decodeProviderAccountId('hermes', target.accountId)
    if (!rawAccountId) throw new Error('Invalid Hermes dispatch account ID')
    signal.throwIfAborted()

    const requestId = `dispatch_hermes_${randomUUID()}`
    const onAbort = (): void => {
      void stopHermesRun(rawAccountId, requestId).catch(() => undefined)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const result = await sendHermesMessage({
        accountId: rawAccountId,
        requestId,
        sessionKey: `dispatch-${randomUUID()}`,
        text: task,
        callbacks: { onDelta: () => undefined }
      })
      signal.throwIfAborted()
      const text = result.text?.trim() ?? ''
      if (!text) throw new Error('The Hermes agent did not return a text reply.')
      return text
    } catch (error) {
      if (signal.aborted) throw abortError('Timed out waiting for the agent reply.')
      throw error
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

export const geminiDispatchProvider: DispatchProvider = {
  platform: 'gemini',
  matchesTarget(target) {
    return target.accountId.startsWith(PLATFORM_PREFIXES.gemini)
  },
  async listAgents(targets) {
    const rawIds = listGeminiAccountIds()
    const options: DispatchGrokAgentOption[] = []
    for (const rawId of rawIds) {
      const accountId = encodeProviderAccountId('gemini', rawId)
      const agentId = 'gemini'
      if (targets && !targets.some((t) => t.accountId === accountId && t.agentId === agentId)) {
        continue
      }
      let name = `Gemini (${rawId})`
      let description = 'Google Gemini API'
      try {
        const creds = await loadGeminiCredentials(rawId)
        if (!creds) continue
        const cfg = publicGeminiConfig(creds)
        if (cfg.model) {
          name = `Gemini ${cfg.model}`
          description = `Google Gemini API · ${cfg.model}`
        }
      } catch {
        continue
      }
      options.push({
        platform: 'gemini',
        accountId,
        agentId,
        id: canonicalDispatchAgentId(accountId, agentId),
        name,
        description,
        accountLabel: rawId
      })
    }
    return filterToTargets(options, targets)
  },
  async runTask(target, task, signal) {
    const rawAccountId = decodeProviderAccountId('gemini', target.accountId)
    if (!rawAccountId) throw new Error('Invalid Gemini dispatch account ID')
    signal.throwIfAborted()

    const requestId = `dispatch_gemini_${randomUUID()}`
    const conversationId = `dispatch:${randomUUID()}`
    const onAbort = (): void => {
      stopGeminiRun(rawAccountId, { requestId })
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const result = await streamGeminiChat(
        {
          accountId: rawAccountId,
          requestId,
          conversationId,
          text: task
        },
        () => undefined
      )
      signal.throwIfAborted()
      const text = result.message.text?.trim() ?? ''
      if (!text) throw new Error('The Gemini agent did not return a text reply.')
      return text
    } catch (error) {
      if (signal.aborted) throw abortError('Timed out waiting for the agent reply.')
      throw error
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

export const dotDispatchProvider: DispatchProvider = {
  platform: 'dot',
  matchesTarget(target) {
    return target.accountId.startsWith(PLATFORM_PREFIXES.dot)
  },
  async listAgents(targets) {
    const accounts = listStoredDotAccounts()
    const options: DispatchGrokAgentOption[] = []
    for (const acc of accounts) {
      if (!acc.accessToken) continue
      const accountId = encodeProviderAccountId('dot', acc.accountId)
      if (targets && !targets.some((t) => t.accountId === accountId)) continue
      const accountLabel = acc.email?.trim() || acc.displayName?.trim() || acc.accountId
      let profiles
      try {
        const listed = await listDots(acc.accountId)
        profiles = listed.items
      } catch {
        continue
      }
      for (const profile of profiles) {
        const dotId = profile.id?.trim()
        if (!dotId || dotId.includes(':')) continue
        options.push({
          platform: 'dot',
          accountId,
          agentId: dotId,
          id: canonicalDispatchAgentId(accountId, dotId),
          name: profile.displayName?.trim() || 'ChatGPT Dot',
          description: `ChatGPT Dot · persistent room (${accountLabel})`,
          accountLabel
        })
      }
    }
    return filterToTargets(options, targets)
  },
  async runTask(target, task, signal) {
    const rawAccountId = decodeProviderAccountId('dot', target.accountId)
    if (!rawAccountId) throw new Error('Invalid Dot dispatch account ID')
    signal.throwIfAborted()

    const turnId = `dispatch_dot_${randomUUID()}`
    const onAbort = (): void => {
      void cancelDotTurn(rawAccountId, target.agentId, turnId).catch(() => undefined)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const result = await sendAndWatchDotRoomReply(rawAccountId, {
        dotId: target.agentId,
        turnId,
        text: task,
        timeoutMs: 115_000
      })
      signal.throwIfAborted()
      const parts = result.replies.map((msg) => msg.text?.trim() ?? '').filter(Boolean)
      const text = parts.join('\n\n')
      if (!text) throw new Error('The Dot agent did not return a text reply.')
      return text
    } catch (error) {
      if (signal.aborted) throw abortError('Timed out waiting for the agent reply.')
      throw error
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

export const museDispatchProvider: DispatchProvider = {
  platform: 'muse',
  matchesTarget(target) {
    return target.accountId.startsWith(PLATFORM_PREFIXES.muse)
  },
  async listAgents(targets) {
    const manager = getPrimaryMuseManager()
    if (!manager) return []
    const options: DispatchGrokAgentOption[] = manager
      .listActiveSessions()
      .filter((session) => session.signedIn)
      .map((session) => {
        const accountId = encodeProviderAccountId('muse', session.accountId)
        const agentId = 'muse'
        const status = session.ready ? 'ready' : session.phaseDetail || 'connecting'
        return {
          platform: 'muse',
          accountId,
          agentId,
          id: canonicalDispatchAgentId(accountId, agentId),
          name: `Meta Muse (${session.accountId})`,
          description: `Meta Muse · ${status}`,
          accountLabel: session.accountId
        }
      })
    return filterToTargets(options, targets)
  },
  async runTask(target, task, signal) {
    const rawAccountId = decodeProviderAccountId('muse', target.accountId)
    if (!rawAccountId) throw new Error('Invalid Muse dispatch account ID')
    const manager = getPrimaryMuseManager()
    if (!manager) throw new Error('Meta Muse session manager is not active on this server.')
    signal.throwIfAborted()
    try {
      return await manager.sendIsolatedTextTurn(rawAccountId, task, signal)
    } catch (error) {
      if (signal.aborted) throw abortError('Timed out waiting for the agent reply.')
      throw error
    }
  }
}

export interface DoubaoEnvConfig {
  baseUrl: string
  apiKey: string
  models: string[]
  name?: string
  systemPrompt?: string
  proxyUrl?: string
}

function normalizeDoubaoBaseUrl(raw: string | undefined): string | null {
  const candidate = raw?.trim() || DOUBAO_DEFAULT_BASE_URL
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    return null
  }
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) || url.username || url.password || url.search || url.hash) {
    return null
  }
  return url.href.replace(/\/+$/, '')
}

/**
 * Read Volcano Ark / Doubao OpenAI-compatible API settings from env.
 * Returns `null` unless both an API key and at least one model/endpoint ID (`ep-...`) are configured.
 */
export function readDoubaoEnvConfig(
  env: Readonly<Record<string, string | undefined>> = process.env
): DoubaoEnvConfig | null {
  const apiKey = env['BOTARK_DOUBAO_API_KEY']?.trim()
  if (!apiKey || /[^!-~]/.test(apiKey)) return null
  const baseUrl = normalizeDoubaoBaseUrl(env['BOTARK_DOUBAO_BASE_URL'])
  if (!baseUrl) return null
  const models = (env['BOTARK_DOUBAO_MODEL'] ?? '')
    .split(',')
    .map((m) => m.trim())
    .filter((m) => Boolean(m) && !m.includes(':') && m.length <= 256)
  if (models.length === 0) return null
  const name = env['BOTARK_DOUBAO_NAME']?.trim() || undefined
  const systemPrompt = env['BOTARK_DOUBAO_SYSTEM_PROMPT']?.trim() || undefined
  const proxyUrl = env['BOTARK_DOUBAO_PROXY']?.trim() || undefined
  return { baseUrl, apiKey, models: [...new Set(models)], name, systemPrompt, proxyUrl }
}

function extractChatCompletionText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const choices = (payload as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return ''
  const first = choices[0] as { message?: { content?: unknown } } | undefined
  const content = first?.message?.content
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (!part || typeof part !== 'object') return ''
        const text = (part as { text?: unknown }).text
        return typeof text === 'string' ? text.trim() : ''
      })
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

export function createDoubaoDispatchProvider(
  deps: {
    getEnv?: () => Readonly<Record<string, string | undefined>>
    fetchImpl?: (proxyUrl: string | undefined, input: string, init?: RequestInit) => Promise<Response>
  } = {}
): DispatchProvider {
  const getEnv = deps.getEnv ?? (() => process.env)
  const doFetch = deps.fetchImpl ?? proxyFetch
  return {
    platform: 'doubao',
    matchesTarget(target) {
      return target.accountId.startsWith(PLATFORM_PREFIXES.doubao)
    },
    async listAgents(targets) {
      const cfg = readDoubaoEnvConfig(getEnv())
      if (!cfg) return []
      const accountId = encodeProviderAccountId('doubao', DOUBAO_DEFAULT_ACCOUNT_ID)
      const options: DispatchGrokAgentOption[] = cfg.models.map((modelId) => {
        const label =
          cfg.models.length === 1 && cfg.name ? cfg.name : `Doubao (${modelId})`
        return {
          platform: 'doubao',
          accountId,
          agentId: modelId,
          id: canonicalDispatchAgentId(accountId, modelId),
          name: label,
          description: `Doubao / Volcano Ark API · ${modelId}`,
          accountLabel: DOUBAO_DEFAULT_ACCOUNT_ID
        }
      })
      return filterToTargets(options, targets)
    },
    async runTask(target, task, signal) {
      const rawAccountId = decodeProviderAccountId('doubao', target.accountId)
      if (!rawAccountId) throw new Error('Invalid Doubao dispatch account ID')
      const cfg = readDoubaoEnvConfig(getEnv())
      if (!cfg) throw new Error('Doubao API is not configured (set BOTARK_DOUBAO_API_KEY and BOTARK_DOUBAO_MODEL).')
      const modelId = target.agentId.trim()
      if (!cfg.models.includes(modelId)) {
        throw new Error('Requested Doubao model/endpoint is not configured in BOTARK_DOUBAO_MODEL.')
      }
      signal.throwIfAborted()

      const messages: Array<{ role: 'system' | 'user'; content: string }> = []
      if (cfg.systemPrompt) messages.push({ role: 'system', content: cfg.systemPrompt })
      messages.push({ role: 'user', content: task })

      try {
        const res = await doFetch(cfg.proxyUrl, `${cfg.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ model: modelId, messages, stream: false }),
          signal
        })
        if (!res.ok) {
          throw new Error(`Doubao API request failed (HTTP ${res.status})`)
        }
        const data: unknown = await res.json()
        signal.throwIfAborted()
        const text = extractChatCompletionText(data)
        if (!text) throw new Error('The Doubao agent did not return a text reply.')
        return text
      } catch (error) {
        if (signal.aborted) throw abortError('Timed out waiting for the agent reply.')
        throw error
      }
    }
  }
}

export const doubaoDispatchProvider: DispatchProvider = createDoubaoDispatchProvider()

const BUILTIN_PROVIDERS: readonly DispatchProvider[] = [
  grokDispatchProvider,
  hermesDispatchProvider,
  geminiDispatchProvider,
  dotDispatchProvider,
  museDispatchProvider,
  doubaoDispatchProvider
]

/**
 * List dispatchable agents across all registered providers.
 * Errors from one provider are isolated so healthy providers remain visible.
 */
export async function listAllDispatchAgents(
  targets?: readonly DispatchAgentTarget[],
  providers: readonly DispatchProvider[] = BUILTIN_PROVIDERS
): Promise<DispatchGrokAgentOption[]> {
  if (targets && targets.length === 0) return []
  const selected = targets
    ? providers.filter((provider) => targets.some((target) => provider.matchesTarget(target)))
    : providers
  const batches = await Promise.all(
    selected.map((provider) => provider.listAgents(targets).catch(() => []))
  )
  return filterToTargets(batches.flat(), targets)
}

/** Route a delegated task to the matching platform provider. */
export async function runDelegatedTask(
  target: DispatchAgentTarget,
  task: string,
  signal: AbortSignal,
  providers: readonly DispatchProvider[] = BUILTIN_PROVIDERS
): Promise<string> {
  const provider = providers.find((item) => item.matchesTarget(target))
  if (!provider) {
    throw new Error(`No dispatch provider registered for target ${target.accountId}:${target.agentId}`)
  }
  return provider.runTask(target, task, signal)
}
