import { randomUUID } from 'node:crypto'
import type {
  DispatchAgentTarget,
  DispatchGrokAgentOption,
  DispatchPlatform
} from '@shared/dispatchMcp'
import { streamChat as streamGeminiChat, stopRun as stopGeminiRun } from '../gemini/geminiClient'
import {
  credentials as loadGeminiCredentials,
  listAccounts as listGeminiAccountIds,
  publicConfig as publicGeminiConfig
} from '../gemini/geminiStore'
import { sendHermesMessage, stopHermesRun } from '../hermes/hermesClient'
import { hermesHandleFromUrl, listHermesAccountRecords } from '../hermes/hermesStore'
import { listGrokAgentsForAccounts, runDelegatedGrokTask } from './dispatchGrok'
import { canonicalDispatchAgentId } from './dispatchServer'

const HERMES_ACCOUNT_PREFIX = 'hermes.'
const GEMINI_ACCOUNT_PREFIX = 'gemini.'

export interface DispatchProvider {
  readonly platform: DispatchPlatform
  matchesTarget(target: DispatchAgentTarget): boolean
  listAgents(targets?: readonly DispatchAgentTarget[]): Promise<DispatchGrokAgentOption[]>
  runTask(target: DispatchAgentTarget, task: string, signal: AbortSignal): Promise<string>
}

export function encodeProviderAccountId(platform: Exclude<DispatchPlatform, 'grok'>, rawAccountId: string): string {
  const clean = rawAccountId.trim()
  const prefix = platform === 'hermes' ? HERMES_ACCOUNT_PREFIX : GEMINI_ACCOUNT_PREFIX
  return `${prefix}${clean}`
}

export function decodeProviderAccountId(
  platform: Exclude<DispatchPlatform, 'grok'>,
  encodedAccountId: string
): string | undefined {
  const prefix = platform === 'hermes' ? HERMES_ACCOUNT_PREFIX : GEMINI_ACCOUNT_PREFIX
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
    return (
      !target.accountId.startsWith(HERMES_ACCOUNT_PREFIX) &&
      !target.accountId.startsWith(GEMINI_ACCOUNT_PREFIX)
    )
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
    return target.accountId.startsWith(HERMES_ACCOUNT_PREFIX)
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
    return target.accountId.startsWith(GEMINI_ACCOUNT_PREFIX)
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
        /* skip unreadable credential records without failing other providers */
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

const BUILTIN_PROVIDERS: readonly DispatchProvider[] = [
  grokDispatchProvider,
  hermesDispatchProvider,
  geminiDispatchProvider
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
