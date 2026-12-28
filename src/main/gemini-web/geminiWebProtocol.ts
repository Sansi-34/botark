/**
 * Pure protocol layer for Gemini Web (`https://gemini.google.com/`).
 *
 * Speaks BardChatUi's own bootstrap (`WIZ_global_data`: `SNlM0e` = `at`,
 * `cfb2h` = `bl`, `FdrFJe` = `f.sid`, + `AF_initDataCallback`), `batchexecute`
 * RPCs (`MaZiqc`, `hNvQHb`, `MUAZcd`, `GzXR5e`), and the dedicated
 * `StreamGenerate` endpoint, authenticated with Google first-party cookies
 * (including host-only `OSID` on `gemini.google.com`) + `at` token.
 *
 * Zero Electron imports so every parser, encoder, and stream accumulator is
 * unit-testable with recorded-shape fixtures.
 */

import type { GeminiWebRichWidgetView, MuseMediaPartView, MuseRichWidgetView, MuseToolCallView } from '@shared/ipc'
import {
  buildSapisidAuthHeader,
  googleAuthUserFromUrl,
  mergeGoogleCookies
} from '../googleFirstPartyAuth'
import { buildGeminiWebAttachmentTuple, type GeminiWebAttachmentRef } from './geminiWebAttachments'

export * from './geminiWebAttachments'

export const GEMINI_WEB_ORIGIN = 'https://gemini.google.com'
export const GEMINI_WEB_APP_PATH = '/app'
export const GEMINI_WEB_APP_URL = `${GEMINI_WEB_ORIGIN}${GEMINI_WEB_APP_PATH}`
export const GEMINI_WEB_BATCH_EXECUTE_PATH = '/_/BardChatUi/data/batchexecute'
export const GEMINI_WEB_STREAM_GENERATE_PATH = '/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate'
export const GEMINI_WEB_COOKIE_ORIGINS = [
  'https://accounts.google.com',
  'https://www.google.com',
  'https://content-push.googleapis.com',
  GEMINI_WEB_ORIGIN
] as const

const ALLOWED_DOMAINS = [
  'gemini.google.com',
  'google.com',
  'googleusercontent.com',
  'gstatic.com',
  'googleapis.com',
  'youtube.com',
  'chromiumapp.org'
] as const

export const GEMINI_WEB_RPC_IDS = {
  STREAM_GENERATE: 'StreamGenerate',
  LIST_CONVERSATIONS: 'MaZiqc',
  GET_CONVERSATION: 'hNvQHb',
  RENAME_CONVERSATION: 'MUAZcd',
  DELETE_CONVERSATION: 'GzXR5e'
} as const

export const GEMINI_WEB_BATCH_EXTENSION_HEADERS = {
  'x-goog-ext-525001261-jspb': '[1,null,null,null,null,null,null,null,[4,5,6,8],null,null,null,null,null,null,null]',
  'x-goog-ext-73010989-jspb': '[0]'
} as const

export interface GeminiWebUserProfile {
  email?: string
  displayName?: string
  planDisplayName?: string
}

export interface GeminiWebBootstrap {
  signedIn: boolean
  atToken?: string
  buildLabel?: string
  sessionId?: string
  serverRevision?: string
  outerPath?: string
  language?: string
  authUser?: string
  profile: GeminiWebUserProfile
  conversations: GeminiWebConversationSummary[]
  initData: Array<{ key?: string; data: unknown }>
}

export interface GeminiWebConversationSummary {
  conversationId: string
  title: string
  updatedAtMs: number
  createdAtMs?: number
  messageCount?: number
  gemId?: string
  pinned?: boolean
}

export interface GeminiWebTurnCursor {
  conversationId: string
  responseId: string
  candidateId: string
}

export interface GeminiWebTranscriptMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  createdAt: number
  thought?: string
  tools?: MuseToolCallView[]
  media?: MuseMediaPartView[]
  richWidgets?: GeminiWebRichWidgetView[]
}

export interface GeminiWebConversationTranscript {
  conversationId: string
  title?: string
  messages: GeminiWebTranscriptMessage[]
  lastTurn?: GeminiWebTurnCursor
}

export interface GeminiWebTurnSnapshot {
  conversationId: string
  responseId: string
  candidateId: string
  text: string
  thought?: string
  tools: MuseToolCallView[]
  media: MuseMediaPartView[]
  richWidgets: GeminiWebRichWidgetView[]
}

export interface GeminiWebFollowUp {
  label: string
  query: string
}

export type GeminiWebTurnEvent = import('@shared/ipc').GeminiWebMainEvent & {
  error?: { status: number; message: string }
}

function matchesHostSuffix(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`)
}

export function isAllowedGeminiWebUrl(url: string): boolean {
  if (!url || url === 'about:blank') return true
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    const host = u.hostname.toLowerCase()
    return ALLOWED_DOMAINS.some((domain) => matchesHostSuffix(host, domain))
  } catch {
    return false
  }
}

export function isGeminiWebAppUrl(url: string): boolean {
  try {
    const u = new URL(url)
    if (u.origin !== GEMINI_WEB_ORIGIN) return false
    return u.pathname === '/' || u.pathname.startsWith('/app') || u.pathname.startsWith('/gem/') || /^\/u\/\d+\//.test(u.pathname)
  } catch {
    return false
  }
}

export function geminiWebAuthUserFromUrl(rawUrl: string): string | undefined {
  return googleAuthUserFromUrl(rawUrl, [GEMINI_WEB_ORIGIN, 'https://accounts.google.com', 'https://content-push.googleapis.com'])
}

export function buildGeminiWebSapisidHeader(
  cookies: ReadonlyArray<{ name: string; value: string }>,
  nowSec?: number
): string | null {
  return buildSapisidAuthHeader(cookies, GEMINI_WEB_ORIGIN, nowSec)
}

export const mergeGeminiWebCookies = mergeGoogleCookies

export function geminiWebAppUrl(conversationId?: string, authUser?: string, gemId?: string): string {
  const base = authUser && authUser !== '0'
    ? `${GEMINI_WEB_ORIGIN}/u/${encodeURIComponent(authUser)}`
    : GEMINI_WEB_ORIGIN
  const bareConversationId = conversationId?.trim().replace(/^c_/, '')
  const path = gemId
    ? `/gem/${encodeURIComponent(gemId)}`
    : bareConversationId
      ? `${GEMINI_WEB_APP_PATH}/${encodeURIComponent(bareConversationId)}`
      : GEMINI_WEB_APP_PATH
  const url = new URL(base + path)
  if (authUser && authUser !== '0') url.searchParams.set('authuser', authUser)
  return url.href
}

export function geminiWebSourcePath(sourcePath: string | undefined, authUser?: string): string {
  const clean = sourcePath || GEMINI_WEB_APP_PATH
  if (!authUser || authUser === '0' || /^\/u\/\d+(?:\/|$)/.test(clean)) return clean
  return `/u/${encodeURIComponent(authUser)}${clean.startsWith('/') ? clean : `/${clean}`}`
}

// --- Safe JS literal parser for WIZ_global_data & AF_initDataCallback (no eval) ---

const MAX_LITERAL_CHARS = 16 * 1024 * 1024

export function parseJsLiteral(source: string, start = 0): { value: unknown; end: number } {
  if (source.length - start > MAX_LITERAL_CHARS) throw new Error('Gemini Web bootstrap literal too large')
  let i = start

  const skipWs = () => {
    while (i < source.length && /\s/.test(source[i]!)) i++
  }

  const parseString = (quote: string): string => {
    i++
    let out = ''
    while (i < source.length) {
      const ch = source[i++]!
      if (ch === quote) return out
      if (ch !== '\\') {
        out += ch
        continue
      }
      const esc = source[i++]
      if (esc === undefined) break
      switch (esc) {
        case 'n': out += '\n'; break
        case 'r': out += '\r'; break
        case 't': out += '\t'; break
        case 'b': out += '\b'; break
        case 'f': out += '\f'; break
        case 'v': out += '\v'; break
        case '0': out += '\0'; break
        case '\n': break
        case '\r': if (source[i] === '\n') i++; break
        case 'x': {
          const hex = source.slice(i, i + 2)
          if (/^[0-9a-fA-F]{2}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 2 }
          else out += 'x'
          break
        }
        case 'u': {
          if (source[i] === '{') {
            const close = source.indexOf('}', i + 1)
            const hex = close > 0 ? source.slice(i + 1, close) : ''
            if (/^[0-9a-fA-F]+$/.test(hex)) { out += String.fromCodePoint(parseInt(hex, 16)); i = close + 1 }
            else out += 'u'
          } else {
            const hex = source.slice(i, i + 4)
            if (/^[0-9a-fA-F]{4}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 4 }
            else out += 'u'
          }
          break
        }
        default: out += esc
      }
    }
    throw new Error('Unterminated string in Gemini Web bootstrap')
  }

  const parseValue = (): unknown => {
    skipWs()
    const ch = source[i]
    if (ch === '"' || ch === "'") return parseString(ch)
    if (ch === '[') {
      i++
      const arr: unknown[] = []
      for (;;) {
        skipWs()
        if (i >= source.length) throw new Error('Unterminated array in Gemini Web bootstrap')
        if (source[i] === ']') { i++; return arr }
        if (source[i] === ',') { arr.push(null); i++; continue }
        arr.push(parseValue())
        skipWs()
        if (source[i] === ',') { i++; continue }
        if (source[i] === ']') { i++; return arr }
        throw new Error('Invalid array separator in Gemini Web bootstrap')
      }
    }
    if (ch === '{') {
      i++
      const obj: Record<string, unknown> = {}
      for (;;) {
        skipWs()
        if (i >= source.length) throw new Error('Unterminated object in Gemini Web bootstrap')
        if (source[i] === '}') { i++; return obj }
        let key: string
        if (source[i] === '"' || source[i] === "'") key = parseString(source[i]!)
        else {
          const m = /^(?:[A-Za-z_$][\w$]*|\d+)/.exec(source.slice(i, i + 128))
          if (!m) throw new Error('Invalid object key in Gemini Web bootstrap')
          key = m[0]
          i += key.length
        }
        skipWs()
        if (source[i] !== ':') throw new Error('Expected colon in Gemini Web bootstrap')
        i++
        const fieldValue = parseValue()
        Object.defineProperty(obj, key, {
          value: fieldValue,
          enumerable: true,
          writable: true,
          configurable: true
        })
        skipWs()
        if (source[i] === ',') { i++; continue }
        if (source[i] === '}') { i++; return obj }
        throw new Error('Invalid object separator in Gemini Web bootstrap')
      }
    }
    if (source.startsWith('void 0', i)) { i += 6; return null }
    if (source.startsWith('undefined', i)) { i += 9; return undefined }
    if (source.startsWith('null', i)) { i += 4; return null }
    if (source.startsWith('true', i)) { i += 4; return true }
    if (source.startsWith('false', i)) { i += 5; return false }
    if (source.startsWith('!0', i)) { i += 2; return true }
    if (source.startsWith('!1', i)) { i += 2; return false }
    if (source.startsWith('NaN', i)) { i += 3; return null }
    const hex = /^-?0[xX][0-9a-fA-F]+/.exec(source.slice(i, i + 64))
    if (hex) {
      i += hex[0].length
      return Number(hex[0])
    }
    const num = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(source.slice(i, i + 64))
    if (num) {
      i += num[0].length
      return Number(num[0])
    }
    throw new Error('Unsupported token in Gemini Web bootstrap')
  }

  const value = parseValue()
  return { value, end: i }
}

function asArr(v: unknown): unknown[] | undefined {
  return Array.isArray(v) ? v : undefined
}

function asStr(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

function nonEmptyStr(v: unknown): string | undefined {
  const s = asStr(v)?.trim()
  return s || undefined
}

// Epoch-ms values below 2001-09-09 are not real chat timestamps: Gemini's
// candidate tuples sometimes carry small stray numbers (e.g. 2) before the
// [seconds, micros] pair, and parseTimestampMs would otherwise turn them into
// 1970-01-01 timestamps that sort above every real message.
const MIN_PLAUSIBLE_MS = 1_000_000_000_000

function parseTimestampMs(raw: unknown): number {
  const arr = asArr(raw)
  if (arr) {
    const sec = Number(arr[0])
    const sub = Number(arr[1] ?? 0)
    if (!Number.isFinite(sec) || sec <= 0) return 0
    const micros = Number.isFinite(sub) ? Math.floor(sub / 1000) : 0
    // [seconds, micros] or [seconds, nanos]
    const fracMs = Math.abs(sub) >= 1_000_000 ? Math.floor(sub / 1_000_000) : micros
    const ms = Math.floor(sec * 1000 + fracMs)
    return ms >= MIN_PLAUSIBLE_MS ? ms : 0
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const ms = raw > 1e12 ? Math.floor(raw) : Math.floor(raw * 1000)
    return ms >= MIN_PLAUSIBLE_MS ? ms : 0
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw)) {
    const n = Number(raw)
    if (Number.isFinite(n) && n > 0) {
      const ms = n > 1e12 ? Math.floor(n) : Math.floor(n * 1000)
      return ms >= MIN_PLAUSIBLE_MS ? ms : 0
    }
  }
  return 0
}

function scanBalancedObjectEnd(html: string, openBrace: number): number {
  let depth = 0
  let quote = ''
  let escaped = false
  const limit = Math.min(html.length, openBrace + MAX_LITERAL_CHARS)
  for (let i = openBrace; i < limit; i++) {
    const ch = html[i]!
    if (quote) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '{') depth++
    else if (ch === '}' && --depth === 0) return i + 1
  }
  return limit
}

function extractEmbeddedObject(
  html: string,
  marker: RegExp
): { value?: Record<string, unknown>; raw: string } | undefined {
  marker.lastIndex = 0
  const match = marker.exec(html)
  if (!match) return undefined
  const openBrace = html.indexOf('{', match.index + match[0].length - (match[0].endsWith('{') ? 1 : 0))
  if (openBrace < 0 || openBrace - match.index > 256) return undefined
  try {
    const parsed = parseJsLiteral(html, openBrace)
    return {
      value: parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)
        ? parsed.value as Record<string, unknown>
        : undefined,
      raw: html.slice(openBrace, parsed.end)
    }
  } catch {
    // WIZ_global_data is routinely >150 KiB when signed in; never truncate the fallback at 64 KiB.
    return { raw: html.slice(openBrace, scanBalancedObjectEnd(html, openBrace)) }
  }
}

function ownField(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined
}

export function extractGeminiWebInitData(html: string, limit = 32): Array<{ key?: string; data: unknown }> {
  const out: Array<{ key?: string; data: unknown }> = []
  const marker = /AF_initDataCallback\s*\(/g
  let match: RegExpExecArray | null
  while (out.length < limit && (match = marker.exec(html))) {
    const brace = html.indexOf('{', match.index + match[0].length)
    if (brace < 0 || brace - match.index > 64) continue
    try {
      const { value, end } = parseJsLiteral(html, brace)
      marker.lastIndex = Math.max(marker.lastIndex, end)
      if (value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, 'data')) {
        const record = value as Record<string, unknown>
        const key = nonEmptyStr(ownField(record, 'key'))
        out.push({ key, data: record.data })
      }
    } catch {
      marker.lastIndex = match.index + match[0].length
    }
  }
  return out
}

export function isGeminiWebSignInHtml(html: string, finalUrl?: string): boolean {
  if (finalUrl) {
    try {
      const url = new URL(finalUrl)
      const host = url.hostname.toLowerCase()
      if (host === 'accounts.google.com' && /\/(?:v3\/signin|signin|ServiceLogin|AccountChooser|AddSession|InteractiveLogin|CookieMismatch|CheckCookie)\b/i.test(url.pathname)) {
        return true
      }
      if ((host === 'www.google.com' || host === 'google.com') && url.pathname.startsWith('/sorry')) {
        return true
      }
    } catch {
      /* fall through to body check */
    }
  }
  // Never match `accounts.google.com/ServiceLogin` links: signed-in Google pages carry them
  // in the OneBar account switcher ("Add another account"). Only match actual sign-in DOM/flow
  // markers, since Google's own sign-in page also embeds a WIZ_global_data SNlM0e token.
  return /GlifWebSignIn|id=["']identifierId["']|<title>\s*(?:Sign in - Google|登录 - Google|登入 - Google)|Sign in to continue to Gemini|登录以继续使用 Gemini/i.test(html)
}

export function extractGeminiWebBootstrap(html: string, sourceUrl: string = GEMINI_WEB_APP_URL): GeminiWebBootstrap {
  const wizBlock = extractEmbeddedObject(html, /(?:window\.)?WIZ_global_data\s*=\s*\{?/)
  const wiz = wizBlock?.value
  const fallbackSource = !wiz && wizBlock && !wizBlock.raw.includes('__proto__') ? wizBlock.raw : ''
  const fallbackField = (field: string) => fallbackSource ? matchJsonStringField(fallbackSource, field) : undefined
  const wizField = (field: string) => (wiz ? nonEmptyStr(ownField(wiz, field)) : undefined) ?? fallbackField(field)
  const initData = extractGeminiWebInitData(html)
  const atToken = wizField('SNlM0e')
  const serverRevision = wizField('cfb2h')
  const buildLabel = serverRevision
  const sessionId = wizField('FdrFJe') ?? wizField('qNYULb') ?? wizField('S06Grb')
  const outerPath = wizField('eptZe')
  const language = wizField('TuX5cc')
  const rawProfile = [wizField('oPEP7c'), wizField('opf0pb'), wizField('SDkWtc')]
  const email = rawProfile.find((s): s is string => Boolean(s && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))) ??
    extractEmailFromHtml(html)
  const displayName = email ? email.split('@')[0] : undefined
  const planDisplayName = extractPlanDisplayName(html)
  const nonGeminiWizApp = Boolean(outerPath && outerPath !== '/_/BardChatUi/' && !outerPath.startsWith('/_/BardChatUi'))
  const signInPage = nonGeminiWizApp || isGeminiWebSignInHtml(html, sourceUrl)
  const conversations = parseGeminiWebConversations(initData.map((d) => d.data)).conversations

  return {
    signedIn: !signInPage && Boolean(atToken),
    atToken,
    buildLabel,
    sessionId,
    serverRevision,
    outerPath,
    language,
    authUser: geminiWebAuthUserFromUrl(sourceUrl),
    profile: { email, displayName, planDisplayName },
    conversations,
    initData
  }
}

function matchJsonStringField(html: string, field: string): string | undefined {
  const re = new RegExp(`(?:"${field}"|'${field}')\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*')`)
  const m = re.exec(html)
  if (!m) return undefined
  try {
    if (m[1]!.startsWith('"')) return nonEmptyStr(JSON.parse(m[1]!))
    const parsed = parseJsLiteral(m[1]!)
    return nonEmptyStr(parsed.value)
  } catch {
    return undefined
  }
}

function extractEmailFromHtml(html: string): string | undefined {
  const direct = /(?:data-email\s*=\s*["']|aria-label\s*=\s*["'][^"']*?)\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/.exec(html)
  if (direct) return direct[1]
  return undefined
}

function extractPlanDisplayName(html: string): string | undefined {
  if (/Google AI Ultra/i.test(html)) return 'Google AI Ultra'
  if (/Google AI Pro|Gemini Advanced/i.test(html)) return 'Google AI Pro'
  return undefined
}

// --- batchexecute request builders ---

export function buildGeminiWebBatchexecuteUrl(opts: {
  rpcId: string
  bootstrap: Pick<GeminiWebBootstrap, 'sessionId' | 'buildLabel' | 'authUser' | 'language'>
  sourcePath?: string
  authUser?: string
  requestId?: number
}): string {
  const authUser = opts.authUser ?? opts.bootstrap.authUser
  const prefix = authUser && authUser !== '0' ? `/u/${encodeURIComponent(authUser)}` : ''
  const url = new URL(GEMINI_WEB_ORIGIN + prefix + GEMINI_WEB_BATCH_EXECUTE_PATH)
  url.searchParams.set('rpcids', opts.rpcId)
  url.searchParams.set('source-path', geminiWebSourcePath(opts.sourcePath, authUser))
  if (opts.bootstrap.sessionId) url.searchParams.set('f.sid', opts.bootstrap.sessionId)
  if (opts.bootstrap.buildLabel) url.searchParams.set('bl', opts.bootstrap.buildLabel)
  url.searchParams.set('hl', opts.bootstrap.language || 'en')
  if (opts.requestId !== undefined) url.searchParams.set('_reqid', String(Math.max(100000, Math.floor(opts.requestId))))
  url.searchParams.set('rt', 'c')
  if (authUser && authUser !== '0') url.searchParams.set('authuser', authUser)
  return url.href
}

export function buildGeminiWebStreamGenerateUrl(opts: {
  bootstrap: Pick<GeminiWebBootstrap, 'sessionId' | 'buildLabel' | 'authUser' | 'language'>
  authUser?: string
  requestId?: number
}): string {
  const authUser = opts.authUser ?? opts.bootstrap.authUser
  const prefix = authUser && authUser !== '0' ? `/u/${encodeURIComponent(authUser)}` : ''
  const url = new URL(GEMINI_WEB_ORIGIN + prefix + GEMINI_WEB_STREAM_GENERATE_PATH)
  if (opts.bootstrap.sessionId) url.searchParams.set('f.sid', opts.bootstrap.sessionId)
  if (opts.bootstrap.buildLabel) url.searchParams.set('bl', opts.bootstrap.buildLabel)
  url.searchParams.set('hl', opts.bootstrap.language || 'en')
  if (opts.requestId !== undefined) url.searchParams.set('_reqid', String(Math.max(100000, Math.floor(opts.requestId))))
  url.searchParams.set('rt', 'c')
  if (authUser && authUser !== '0') url.searchParams.set('authuser', authUser)
  return url.href
}

export function buildBatchexecuteBody(
  calls: ReadonlyArray<{ rpcId: string; payload: unknown }>,
  atToken?: string
): string {
  const freq = calls.map((call) => [call.rpcId, JSON.stringify(call.payload ?? null), null, 'generic'])
  const params = new URLSearchParams()
  params.set('f.req', JSON.stringify([freq]))
  if (atToken) params.set('at', atToken)
  return params.toString() + '&'
}

export function buildStreamGenerateBody(
  innerPayload: unknown,
  atToken?: string
): string {
  const params = new URLSearchParams()
  params.set('f.req', JSON.stringify([null, JSON.stringify(innerPayload)]))
  if (atToken) params.set('at', atToken)
  return params.toString() + '&'
}

export function buildStreamGeneratePayload(opts: {
  text: string
  attachments?: ReadonlyArray<Pick<GeminiWebAttachmentRef, 'fileId'>>
  conversationId?: string
  responseId?: string
  candidateId?: string
  gemId?: string
  language?: string
  clientTurnId?: string
}): unknown[] {
  const inner: unknown[] = new Array(69).fill(null)
  inner[0] = [opts.text, 0, null, buildGeminiWebAttachmentTuple(opts.attachments), null, null, 0]
  inner[1] = [opts.language || 'en']
  inner[2] = [
    opts.conversationId || '',
    opts.responseId || '',
    opts.candidateId || '',
    null, null, null, null, null, null, ''
  ]
  inner[6] = [1]
  inner[7] = 1
  inner[10] = 1
  inner[11] = 0
  inner[17] = [[0]]
  inner[18] = 0
  if (opts.gemId) inner[19] = opts.gemId
  inner[27] = 1
  inner[30] = [4]
  inner[41] = [1]
  inner[53] = 0
  if (opts.clientTurnId) inner[59] = opts.clientTurnId
  inner[61] = []
  inner[68] = 1
  return inner
}

export function buildListConversationsPayload(pageSize = 30, pageToken?: string): unknown[] {
  return [Math.max(1, Math.min(100, Math.floor(pageSize))), null, pageToken || null]
}

export function buildGetConversationPayload(conversationId: string, limit = 50): unknown[] {
  return [conversationId, Math.max(1, Math.min(200, Math.floor(limit))), null, 1, [1], [4], null, 1]
}

export function buildRenameConversationPayload(conversationId: string, title: string): unknown[] {
  return [null, [['title']], [conversationId, title.trim()]]
}

export function buildDeleteConversationPayload(conversationId: string): unknown[] {
  return [conversationId]
}

// --- Incremental batchexecute response framing ---

export type BatchexecuteEvent =
  | { kind: 'rpc'; rpcId: string; payload: unknown }
  | { kind: 'error'; code: number; rpcId?: string; message: string }

const XSSI_PREFIX = ")]}'"
const LENGTH_LINE_RE = /^[ \t]*(\d{1,9})[ \t]*\r?\n/
const PARTIAL_LENGTH_LINE_RE = /^[ \t]*\d{0,9}[ \t]*\r?$/
const MAX_HEADER_BUFFER_CHARS = 64

export class GeminiWebBatchexecuteParser {
  private buffer = ''
  private strippedXssi = false
  private sawFrame = false

  constructor(private readonly maxFrameChars = 8 * 1024 * 1024) {}

  push(chunk: string): BatchexecuteEvent[] {
    if (chunk) this.buffer += chunk
    const events: BatchexecuteEvent[] = []

    if (!this.strippedXssi) {
      if (this.buffer.length < XSSI_PREFIX.length && XSSI_PREFIX.startsWith(this.buffer.trimStart())) {
        return events
      }
      const trimmed = this.buffer.trimStart()
      if (trimmed.startsWith(XSSI_PREFIX)) {
        this.buffer = trimmed.slice(XSSI_PREFIX.length).replace(/^\r?\n+/, '')
      } else {
        this.buffer = trimmed
      }
      this.strippedXssi = true
    }

    for (;;) {
      this.buffer = this.buffer.replace(/^\s+/, '')
      if (!this.buffer) break
      const m = LENGTH_LINE_RE.exec(this.buffer)
      if (!m) {
        if (this.buffer.length <= MAX_HEADER_BUFFER_CHARS && PARTIAL_LENGTH_LINE_RE.test(this.buffer)) break
        throw new Error('Invalid Gemini Web batchexecute frame header')
      }
      const len = Number(m[1])
      if (len > this.maxFrameChars) throw new Error('Gemini Web batchexecute frame exceeds its size limit')
      const bodyStart = m[0].length
      if (this.buffer.length - bodyStart < len) break
      const rawFrame = this.buffer.slice(bodyStart, bodyStart + len)
      this.buffer = this.buffer.slice(bodyStart + len)
      this.sawFrame = true
      this.decodeFrame(rawFrame, events)
    }
    return events
  }

  private decodeFrame(rawFrame: string, events: BatchexecuteEvent[]): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(rawFrame)
    } catch {
      // Some proxies count UTF-8 bytes instead of UTF-16 code units; recover up to the line end.
      const lineEnd = rawFrame.indexOf('\n')
      if (lineEnd > 0) {
        const recovered = rawFrame.slice(0, lineEnd)
        this.buffer = rawFrame.slice(lineEnd + 1) + this.buffer
        try {
          parsed = JSON.parse(recovered)
        } catch {
          throw new Error('Invalid JSON in Gemini Web batchexecute frame')
        }
      } else {
        throw new Error('Invalid JSON in Gemini Web batchexecute frame')
      }
    }
    const rows = asArr(parsed)
    if (!rows) return
    for (const row of rows) {
      const envelope = asArr(row)
      if (!envelope) continue
      if (envelope[0] === 'wrb.fr') {
        const rpcId = asStr(envelope[1]) ?? ''
        const inner = envelope[2]
        if (typeof inner === 'string') {
          try {
            events.push({ kind: 'rpc', rpcId, payload: JSON.parse(inner) })
          } catch {
            throw new Error('Invalid inner JSON in Gemini Web batchexecute response')
          }
        } else if (inner === null && typeof envelope[5] === 'number') {
          const code = envelope[5]
          events.push({ kind: 'error', code, rpcId, message: `Gemini Web RPC ${rpcId || 'unknown'} returned no payload (HTTP ${code})` })
        }
      } else if (envelope[0] === 'e' && typeof envelope[1] === 'number') {
        events.push({ kind: 'error', code: envelope[1], message: `Gemini Web batchexecute error ${envelope[1]}` })
      }
    }
  }

  finish(): BatchexecuteEvent[] {
    const trailing = this.buffer.trim() ? this.push('\n') : []
    if (this.buffer.trim()) throw new Error('Truncated Gemini Web batchexecute response')
    return trailing
  }

  get hasFrames(): boolean {
    return this.sawFrame
  }
}

// --- Media, thought, and tool extraction ---

export const GEMINI_WEB_MEDIA_HOSTS = [
  'googleusercontent.com',
  'ggpht.com',
  'gstatic.com',
  'storage.googleapis.com'
] as const

export function isAllowedGeminiWebMediaUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false
  try {
    const url = new URL(rawUrl.trim())
    if (url.protocol !== 'https:' || url.username || url.password) return false
    const host = url.hostname.toLowerCase()
    return GEMINI_WEB_MEDIA_HOSTS.some((domain) => matchesHostSuffix(host, domain))
  } catch {
    return false
  }
}

function isHttpMediaUrl(value: unknown): value is string {
  return typeof value === 'string' && isAllowedGeminiWebMediaUrl(value)
}

function inferMimeFromUrl(url: string, name?: string): string {
  const target = (name || url).toLowerCase()
  if (/\.png(?:[?/=]|$)/.test(target) || /[=/.-]png(?:[?&=]|$)/.test(target)) return 'image/png'
  if (/\.webp(?:[?/=]|$)/.test(target) || /[=/.-]webp(?:[?&=]|$)/.test(target)) return 'image/webp'
  if (/\.gif(?:[?/=]|$)/.test(target)) return 'image/gif'
  if (/\.pdf(?:[?/=]|$)/.test(target)) return 'application/pdf'
  if (/\.(txt|md|csv|json|py|ts|js)(?:[?/=]|$)/.test(target)) return 'text/plain'
  return 'image/jpeg'
}

function looksLikeImageTuple(arr: unknown[]): boolean {
  const first = arr[0]
  if (!isHttpMediaUrl(first)) return false
  if (arr.length === 1) return true
  // Image tuples in BardChatUi carry [fullUrl, ...dims/metadata] or nested [[fullUrl, w, h], [thumbUrl, w, h]]
  return arr.slice(1, 4).some((v) => typeof v === 'number' || v === null || isHttpMediaUrl(v) || Array.isArray(v))
}

function collectMediaFromTree(
  node: unknown,
  media: Map<string, MuseMediaPartView>,
  depth = 0
): void {
  if (depth > 12 || node === null || node === undefined) return
  if (typeof node === 'string') return
  const arr = asArr(node)
  if (!arr) return

  if (looksLikeImageTuple(arr)) {
    const url = arr[0] as string
    const label = arr.slice(1).find((v): v is string => typeof v === 'string' && /^[\w .-]{1,120}\.(?:png|jpe?g|webp|gif|pdf)$/i.test(v))
    const mimeType = inferMimeFromUrl(url, label)
    if (!media.has(url)) {
      media.set(url, {
        kind: mimeType.startsWith('image/') ? 'image' : 'file',
        path: url,
        name: label || url.split('/').pop()?.split('?')[0] || 'image',
        mimeType
      })
    }
    return
  }

  // File attachment tuple: [fileId, fileName, mimeType, ...] or [[url], fileName, ...]
  if (arr.length >= 2 && typeof arr[1] === 'string' && /\.[A-Za-z0-9]{1,8}$/.test(arr[1])) {
    const name = arr[1]
    const url = arr.find(isHttpMediaUrl)
    const explicitMime = arr.find((v): v is string => typeof v === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(v))
    if (url || explicitMime) {
      const path = url || `geminiweb-file://${encodeURIComponent(name)}`
      if (!media.has(path)) {
        const mimeType = explicitMime ?? inferMimeFromUrl(path, name)
        media.set(path, {
          kind: mimeType.startsWith('image/') ? 'image' : 'file',
          path,
          name,
          mimeType
        })
      }
    }
  }

  for (const item of arr) collectMediaFromTree(item, media, depth + 1)
}

function collectThoughtFromCandidate(candidate: unknown[]): string | undefined {
  // Thought summary tuple in Gemini Web responses: [thoughtText, ...] under known thought slots
  // (fields 37/38/44 on the candidate wrapper, or [null, [text], ...] thought blocks).
  const thoughts: string[] = []
  for (const idx of [37, 38, 44]) {
    const slot = candidate[idx]
    const arr = asArr(slot)
    const text = nonEmptyStr(slot) ?? nonEmptyStr(arr?.[0])
    if (text && text.length > 1) thoughts.push(text)
  }
  return thoughts.length > 0 ? thoughts.join('\n\n') : undefined
}

function collectToolsFromCandidate(
  candidate: unknown[],
  conversationId: string,
  candidateId: string,
  done: boolean
): MuseToolCallView[] {
  const tools: MuseToolCallView[] = []
  const thought = collectThoughtFromCandidate(candidate)
  if (thought) {
    tools.push({
      id: `geminiweb_thought_${candidateId}`,
      name: 'Thinking',
      status: done ? 'completed' : 'running',
      summary: thought
    })
  }
  // Search / tool tuples: ["search_query" or "Google Search", ...] in tool metadata slots
  const seenQueries = new Set<string>()
  const walkToolMeta = (node: unknown, depth: number) => {
    if (depth > 8) return
    const arr = asArr(node)
    if (!arr) return
    if (arr.length >= 2 && typeof arr[0] === 'string' && arr[0].length >= 2 && arr[0].length <= 160) {
      const label = arr[0]
      const hasSearchLink = arr.some((v) => typeof v === 'string' && /^https?:\/\/(?:www\.)?google\.com\/search/i.test(v))
      const isToolTag = /^(?:Google Search|Searching|Search|Code execution|Python|Workspace|Gmail|Drive|Maps|YouTube)$/i.test(label)
      if ((hasSearchLink || isToolTag) && !seenQueries.has(label)) {
        seenQueries.add(label)
        tools.push({
          id: `geminiweb_tool_${candidateId}_${tools.length}`,
          name: isToolTag ? label : 'Google Search',
          status: done ? 'completed' : 'running',
          summary: isToolTag ? undefined : label
        })
        if (tools.length >= 16) return
      }
    }
    for (const item of arr) walkToolMeta(item, depth + 1)
  }
  for (const idx of [7, 8, 9, 12, 22, 23, 34]) {
    if (candidate[idx] !== undefined) walkToolMeta(candidate[idx], 0)
  }
  void conversationId
  return tools
}

function isTurnMetaTuple(value: unknown): value is unknown[] {
  const arr = asArr(value)
  if (!arr || arr.length < 2) return false
  const a = asStr(arr[0])
  const b = asStr(arr[1])
  const c = asStr(arr[2])
  return Boolean((a?.startsWith('c_') || a === '') && (b?.startsWith('r_') || b === '') && (c === undefined || c.startsWith('rc_') || c === ''))
}

function extractCandidateFromNode(node: unknown): {
  conversationId: string
  responseId: string
  candidateId: string
  createdAt: number
  text: string
  raw: unknown[]
} | null {
  const tuple = asArr(node)
  if (!tuple) return null
  // StreamGenerate shape: [[convId, respId, candId, ..., [sec, nanos]], [markdownText], ...]
  // (also tolerates a single-element wrapper [[[convId, respId, candId]], [markdownText], ...])
  const rawMeta = isTurnMetaTuple(tuple[0]) ? tuple[0]
    : Array.isArray(tuple[0]) && tuple[0].length === 1 && isTurnMetaTuple(tuple[0][0]) ? tuple[0][0]
      : undefined
  if (rawMeta) {
    const meta = rawMeta
    const parts = asArr(tuple[1])
    const hasInlineText = typeof parts?.[0] === 'string'
    const hasCandidateId = Boolean(asStr(meta[2])?.startsWith('rc_'))
    // ListConversationTurns (hNvQHb) wraps [[cid, rid], ts, [[userText]], [[[rcid, [reply]]]]];
    // do not swallow those turn containers as empty StreamGenerate candidates.
    if (!hasInlineText && !hasCandidateId) return null
    const text = hasInlineText ? parts![0] as string : ''
    const ts = meta.slice(3).map(parseTimestampMs).find((n) => n > 0) ?? 0
    return {
      conversationId: asStr(meta[0]) || '',
      responseId: asStr(meta[1]) || '',
      candidateId: asStr(meta[2]) || '',
      createdAt: ts,
      text,
      raw: tuple
    }
  }
  // History / AF_initDataCallback candidate shape: [candId, [markdownText], ..., [sec, nanos], ...]
  const first = asStr(tuple[0])
  const parts = asArr(tuple[1])
  if (first?.startsWith('rc_') && parts && typeof parts[0] === 'string') {
    const ts = tuple.slice(2).map(parseTimestampMs).find((n) => n > 0) ?? 0
    return {
      conversationId: '',
      responseId: '',
      candidateId: first,
      createdAt: ts,
      text: parts[0],
      raw: tuple
    }
  }
  return null
}

function mergeStreamText(previous: string, incoming: string): string {
  if (!incoming || incoming === previous) return previous
  if (!previous) return incoming
  if (incoming.startsWith(previous) || previous.startsWith(incoming)) {
    return incoming.length >= previous.length ? incoming : previous
  }
  return previous + incoming
}

interface CandidateAccum {
  conversationId: string
  responseId: string
  candidateId: string
  text: string
  thought?: string
  media: Map<string, MuseMediaPartView>
  latestRaw: unknown[]
}

/**
 * Reassembles streamed `StreamGenerate` (`hNvQHb`) frames across candidates.
 * Gemini Web emits cumulative candidate snapshots (and occasionally delta chunks);
 * selecting the primary candidate yields a monotonic reply text.
 */
const ANON_PRIMARY_CANDIDATE_KEY = 'anon'

const MAX_FOLLOW_UPS = 12
const MAX_FOLLOW_UP_TAG_CHARS = 4_096
const MAX_FOLLOW_UP_LABEL_CHARS = 240
const MAX_FOLLOW_UP_QUERY_CHARS = 1_000
// Matches C0 controls (excluding \t/\n/\r which are collapsed by whitespace normalization),
// DEL, and Unicode bidi override / isolate controls.
// eslint-disable-next-line no-control-regex
const FOLLOW_UP_CONTROL_AND_BIDI_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g
const FOLLOW_UP_LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

function decodeFollowUpEntities(raw: string): string {
  return raw
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;|&#60;/gi, '<')
    .replace(/&gt;|&#62;/gi, '>')
    .replace(/&amp;|&#38;/gi, '&')
}

function truncateFollowUpSafe(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  let end = maxChars
  const code = text.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end--
  return text.slice(0, end).trimEnd()
}

function sanitizeFollowUpText(raw: string, maxChars: number): string {
  const cleaned = decodeFollowUpEntities(raw)
    .replace(FOLLOW_UP_LONE_SURROGATE_RE, '')
    .replace(FOLLOW_UP_CONTROL_AND_BIDI_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
  return truncateFollowUpSafe(cleaned, maxChars)
}

function parseFollowUpAttrs(rawAttrs: string): { label?: string; query?: string } {
  const attrs: { label?: string; query?: string } = {}
  let i = 0
  while (i < rawAttrs.length) {
    while (i < rawAttrs.length && /\s/.test(rawAttrs[i]!)) i++
    const nameStart = i
    while (i < rawAttrs.length && /[A-Za-z0-9_:-]/.test(rawAttrs[i]!)) i++
    if (i === nameStart) {
      i++
      continue
    }
    const name = rawAttrs.slice(nameStart, i).toLowerCase()
    while (i < rawAttrs.length && /\s/.test(rawAttrs[i]!)) i++
    if (rawAttrs[i] !== '=') continue
    i++
    while (i < rawAttrs.length && /\s/.test(rawAttrs[i]!)) i++
    let value = ''
    const quote = rawAttrs[i]
    if (quote === '"' || quote === "'") {
      i++
      const valStart = i
      while (i < rawAttrs.length && rawAttrs[i] !== quote) i++
      value = rawAttrs.slice(valStart, i)
      if (i < rawAttrs.length && rawAttrs[i] === quote) i++
    } else {
      const valStart = i
      while (i < rawAttrs.length && !/[\s/>]/.test(rawAttrs[i]!)) i++
      value = rawAttrs.slice(valStart, i)
    }
    if (name === 'label') {
      const cleaned = sanitizeFollowUpText(value, MAX_FOLLOW_UP_LABEL_CHARS)
      if (cleaned) attrs.label = cleaned
    } else if (name === 'query') {
      const cleaned = sanitizeFollowUpText(value, MAX_FOLLOW_UP_QUERY_CHARS)
      if (cleaned) attrs.query = cleaned
    }
  }
  return attrs
}

function isFollowUpTagStart(text: string, index: number): boolean {
  if (text[index] !== '<') return false
  if (text.slice(index + 1, index + 9).toLowerCase() !== 'followup') return false
  const next = text[index + 9]
  return next === undefined || /[\s/>]/.test(next)
}

function isFenceAtLineStart(text: string, lineStart: number): boolean {
  let indent = lineStart
  while (indent < text.length && indent - lineStart < 3 && text[indent] === ' ') indent++
  const ch = text[indent]
  if (ch !== '`' && ch !== '~') return false
  let count = 0
  while (indent + count < text.length && text[indent + count] === ch) count++
  return count >= 3
}

function findTagClose(text: string, start: number): { closeIdx: number; scannedEnd: number } {
  let quote = ''
  const limit = Math.min(text.length, start + MAX_FOLLOW_UP_TAG_CHARS)
  for (let i = start; i < limit; i++) {
    const ch = text[i]!
    if (ch === '\n') {
      const nextLine = i + 1
      if (nextLine < text.length && (text[nextLine] === '\n' || text[nextLine] === '\r' || isFenceAtLineStart(text, nextLine))) {
        return { closeIdx: -1, scannedEnd: i }
      }
    }
    if (quote) {
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '>') return { closeIdx: i, scannedEnd: i + 1 }
    else if (ch === '<') return { closeIdx: -1, scannedEnd: i }
  }
  return { closeIdx: -1, scannedEnd: limit }
}

/**
 * Matches a paired `</FollowUp>` closing tag only on the same line and without
 * nested `<` tags or backticks so stray `<FollowUp>` mentions in prose can never
 * swallow paragraphs or code fences.
 */
function findClosingFollowUpTag(text: string, from: number): { start: number; end: number } | null {
  const limit = Math.min(text.length, from + MAX_FOLLOW_UP_TAG_CHARS)
  for (let i = from; i < limit; i++) {
    const ch = text[i]!
    if (ch === '\n' || ch === '\r' || ch === '`') return null
    if (ch === '<') {
      if (text.slice(i + 1, i + 10).toLowerCase() !== '/followup') return null
      let j = i + 10
      while (j < limit && (text[j] === ' ' || text[j] === '\t')) j++
      if (j < limit && text[j] === '>') return { start: i, end: j + 1 }
      return null
    }
  }
  return null
}

/** True when `text.slice(from)` could still complete into a valid single-line `</FollowUp>` chunk while streaming. */
function couldBeIncompletePairedFollowUp(text: string, from: number): boolean {
  if (text.length - from > MAX_FOLLOW_UP_TAG_CHARS) return false
  for (let i = from; i < text.length; i++) {
    const ch = text[i]!
    if (ch === '\n' || ch === '\r' || ch === '`') return false
    if (ch === '<') {
      const tail = text.slice(i + 1).toLowerCase()
      return '/followup'.startsWith(tail) || /^\/followup[ \t]*$/.test(tail)
    }
  }
  return true
}

/**
 * Removes trailing blank lines and line endings directly preceding a stripped
 * standalone tag at the end of a message, while preserving trailing spaces on
 * the last non-blank content line (e.g. Markdown hard breaks or fenced code).
 */
function stripTrailingBlankLines(text: string): string {
  let end = text.length
  while (end > 0) {
    let nlStart = end
    if (text[nlStart - 1] === '\n') {
      nlStart--
      if (nlStart > 0 && text[nlStart - 1] === '\r') nlStart--
    } else {
      break
    }
    end = nlStart
    let lineStart = end
    while (lineStart > 0 && text[lineStart - 1] !== '\n') lineStart--
    let onlySpaces = true
    for (let k = lineStart; k < end; k++) {
      if (text[k] !== ' ' && text[k] !== '\t') {
        onlySpaces = false
        break
      }
    }
    if (onlySpaces) end = lineStart
    else break
  }
  return text.slice(0, end)
}

function skipLeadingBlankLines(text: string, from: number): number {
  let cursor = from
  while (cursor < text.length) {
    let p = cursor
    while (p < text.length && (text[p] === ' ' || text[p] === '\t')) p++
    if (p < text.length && text[p] === '\r' && text[p + 1] === '\n') {
      cursor = p + 2
      continue
    }
    if (p < text.length && text[p] === '\n') {
      cursor = p + 1
      continue
    }
    break
  }
  return cursor
}

function isOnlyWhitespaceFrom(text: string, from: number): boolean {
  for (let i = from; i < text.length; i++) {
    const ch = text[i]!
    if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') return false
  }
  return true
}

function endsWithBlankLine(text: string): boolean {
  if (!text.endsWith('\n')) return false
  let p = text.length - 1
  if (p > 0 && text[p - 1] === '\r') p--
  let lineStart = p
  while (lineStart > 0 && text[lineStart - 1] !== '\n') lineStart--
  for (let k = lineStart; k < p; k++) {
    if (text[k] !== ' ' && text[k] !== '\t') return false
  }
  return lineStart > 0
}

/**
 * Strips Gemini Web's inline `<FollowUp label="..." query="..."/>` prompt-suggestion
 * tags from assistant prose and returns them as structured follow-up items while
 * preserving literal tags, whitespace, and hard breaks inside Markdown fenced or
 * inline code blocks and surrounding prose.
 */
export function extractGeminiWebFollowUps(
  rawText: string,
  opts?: { streaming?: boolean }
): { text: string; followUps: GeminiWebFollowUp[] } {
  if (!rawText || !/<followup(?=$|[\s/>])/i.test(rawText)) {
    return { text: rawText, followUps: [] }
  }

  const streaming = opts?.streaming === true
  const followUps: GeminiWebFollowUp[] = []
  const seen = new Set<string>()
  let out = ''
  let strippedAny = false
  let i = 0
  let atLineStart = true
  let nextGt = rawText.indexOf('>')

  const recordFollowUp = (label?: string, query?: string) => {
    // Inputs are already entity-decoded and sanitized by parseFollowUpAttrs / innerText;
    // only apply fallback length capping here so entities like &amp;lt; are never double-decoded.
    const finalLabel = truncateFollowUpSafe((label || query || '').trim(), MAX_FOLLOW_UP_LABEL_CHARS)
    const finalQuery = truncateFollowUpSafe((query || label || '').trim(), MAX_FOLLOW_UP_QUERY_CHARS)
    if (!finalLabel && !finalQuery) return
    const key = `${finalLabel}\0${finalQuery}`
    if (seen.has(key) || followUps.length >= MAX_FOLLOW_UPS) return
    seen.add(key)
    followUps.push({ label: finalLabel, query: finalQuery })
  }

  // Cleans only whitespace immediately adjacent to a stripped tag at `[i, tagEnd)`,
  // leaving fenced code blocks and prose hard breaks elsewhere untouched.
  const stripTagRange = (tagEnd: number): boolean => {
    strippedAny = true
    const lastNl = out.lastIndexOf('\n')
    const linePrefixStart = lastNl < 0 ? 0 : lastNl + 1
    let prefixBlank = true
    for (let k = linePrefixStart; k < out.length; k++) {
      if (out[k] !== ' ' && out[k] !== '\t') {
        prefixBlank = false
        break
      }
    }

    let afterSpaces = tagEnd
    while (afterSpaces < rawText.length && (rawText[afterSpaces] === ' ' || rawText[afterSpaces] === '\t')) {
      afterSpaces++
    }
    const afterIsNewline =
      afterSpaces < rawText.length &&
      (rawText[afterSpaces] === '\n' || (rawText[afterSpaces] === '\r' && rawText[afterSpaces + 1] === '\n'))
    const afterNewlineEnd = !afterIsNewline
      ? afterSpaces
      : rawText[afterSpaces] === '\r' ? afterSpaces + 2 : afterSpaces + 1
    const afterIsEof = afterSpaces === rawText.length
    const trailingOnlyWs = isOnlyWhitespaceFrom(rawText, tagEnd)

    if (prefixBlank && (afterIsNewline || afterIsEof)) {
      out = out.slice(0, linePrefixStart)
      if (trailingOnlyWs) {
        out = stripTrailingBlankLines(out)
        i = rawText.length
        atLineStart = false
        return true
      }
      let next = afterNewlineEnd
      if (out.length === 0 || endsWithBlankLine(out)) {
        next = skipLeadingBlankLines(rawText, next)
      }
      i = next
      atLineStart = true
      return false
    }

    if (prefixBlank) {
      out = out.slice(0, linePrefixStart)
      i = afterSpaces
      atLineStart = false
      return false
    }

    if (afterIsNewline || afterIsEof) {
      let trimEnd = out.length
      while (trimEnd > linePrefixStart && (out[trimEnd - 1] === ' ' || out[trimEnd - 1] === '\t')) {
        trimEnd--
      }
      out = out.slice(0, trimEnd)
      i = afterSpaces
      atLineStart = false
      return false
    }

    const prevSpace = out.length > linePrefixStart && (out[out.length - 1] === ' ' || out[out.length - 1] === '\t')
    i = prevSpace ? afterSpaces : tagEnd
    atLineStart = false
    return false
  }

  while (i < rawText.length) {
    // Preserve Markdown fenced code blocks (``` or ~~~).
    if (atLineStart) {
      let indent = i
      while (indent < rawText.length && indent - i < 3 && rawText[indent] === ' ') indent++
      const fenceCh = rawText[indent]
      if (fenceCh === '`' || fenceCh === '~') {
        let count = 0
        while (indent + count < rawText.length && rawText[indent + count] === fenceCh) count++
        if (count >= 3) {
          const lineEnd = rawText.indexOf('\n', indent + count)
          if (lineEnd < 0) {
            out += rawText.slice(i)
            break
          }
          let cursor = lineEnd + 1
          let closed = false
          while (cursor < rawText.length) {
            const nextNl = rawText.indexOf('\n', cursor)
            const endOfLine = nextNl < 0 ? rawText.length : nextNl
            const line = rawText.slice(cursor, endOfLine).replace(/\r$/, '')
            const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
            cursor = nextNl < 0 ? rawText.length : nextNl + 1
            if (closeMatch && closeMatch[1]![0] === fenceCh && closeMatch[1]!.length >= count) {
              closed = true
              break
            }
          }
          out += rawText.slice(i, cursor)
          i = cursor
          atLineStart = true
          if (!closed) break
          continue
        }
      }
    }

    // Preserve inline code spans (`...`).
    if (rawText[i] === '`') {
      let ticks = 0
      while (i + ticks < rawText.length && rawText[i + ticks] === '`') ticks++
      const delim = '`'.repeat(ticks)
      let closeIdx = rawText.indexOf(delim, i + ticks)
      while (closeIdx >= 0) {
        const after = closeIdx + ticks
        if (rawText[after] !== '`') break
        while (closeIdx < rawText.length && rawText[closeIdx] === '`') closeIdx++
        closeIdx = rawText.indexOf(delim, closeIdx)
      }
      if (closeIdx >= 0) {
        const segment = rawText.slice(i, closeIdx + ticks)
        out += segment
        i = closeIdx + ticks
        atLineStart = segment.endsWith('\n')
        continue
      }
      out += delim
      i += ticks
      atLineStart = false
      continue
    }

    if (isFollowUpTagStart(rawText, i)) {
      if (nextGt >= 0 && nextGt < i + 9) {
        nextGt = rawText.indexOf('>', i + 9)
      }
      if (!streaming && nextGt < 0) {
        // No closing '>' exists anywhere in the remainder of the text.
        out += rawText.slice(i)
        break
      }
      if (!streaming && nextGt >= i + 9 + MAX_FOLLOW_UP_TAG_CHARS) {
        // Next '>' lies outside the max tag window; advance past `<FollowUp` in O(1)
        // without skipping over any intervening code fences or backticks.
        const end = Math.min(rawText.length, i + 9)
        out += rawText.slice(i, end)
        atLineStart = false
        i = end
        continue
      }
      const { closeIdx, scannedEnd } = findTagClose(rawText, i + 9)
      if (closeIdx < 0) {
        if (streaming && scannedEnd === rawText.length && rawText.length - i <= MAX_FOLLOW_UP_TAG_CHARS) {
          // Hide an incomplete trailing `<FollowUp ...` chunk while streaming.
          stripTagRange(rawText.length)
          break
        }
        // Advance past the scanned window instead of 1 char to avoid repeated 4 KiB rescans,
        // but never jump across a newline or backtick that may open a code fence/span.
        let end = Math.max(i + 9, scannedEnd)
        for (let k = i + 9; k < end; k++) {
          const ch = rawText[k]!
          if (ch === '\n' || ch === '`') {
            end = k
            break
          }
        }
        end = Math.max(i + 1, Math.min(end, rawText.length))
        out += rawText.slice(i, end)
        atLineStart = rawText[end - 1] === '\n'
        i = end
        continue
      }
      const beforeClose = rawText.slice(i + 9, closeIdx)
      const selfClosing = /\/\s*$/.test(beforeClose)
      const rawAttrs = selfClosing ? beforeClose.replace(/\/\s*$/, '') : beforeClose
      const attrs = parseFollowUpAttrs(rawAttrs)
      if (selfClosing) {
        recordFollowUp(attrs.label, attrs.query)
        if (stripTagRange(closeIdx + 1)) break
        continue
      }
      const closing = findClosingFollowUpTag(rawText, closeIdx + 1)
      if (closing) {
        const innerText = sanitizeFollowUpText(rawText.slice(closeIdx + 1, closing.start), MAX_FOLLOW_UP_QUERY_CHARS)
        recordFollowUp(attrs.label || innerText, attrs.query || innerText)
        if (stripTagRange(closing.end)) break
        continue
      }
      if (streaming && couldBeIncompletePairedFollowUp(rawText, closeIdx + 1)) {
        stripTagRange(rawText.length)
        break
      }
      // Malformed unclosed `<FollowUp ...>` once done: strip only the opening tag if it had valid attrs.
      if (attrs.label || attrs.query) {
        recordFollowUp(attrs.label, attrs.query)
        if (stripTagRange(closeIdx + 1)) break
        continue
      }
    }

    const ch = rawText[i++]!
    out += ch
    atLineStart = ch === '\n'
  }

  if (!strippedAny) return { text: rawText, followUps: [] }
  return { text: out, followUps }
}

export function buildGeminiWebFollowUpWidget(
  id: string,
  followUps: readonly GeminiWebFollowUp[]
): MuseRichWidgetView | undefined {
  if (followUps.length === 0) return undefined
  return {
    kind: 'generic_list',
    widgetId: `geminiweb_followup_${id}`,
    items: followUps.map((item, idx) => ({
      id: `followup_${idx}`,
      title: item.label || item.query,
      ...(item.label && item.query && item.query !== item.label ? { subtitle: item.query } : {}),
      sendText: item.query || item.label
    }))
  }
}

export class GeminiWebStreamAccumulator {
  private readonly candidates = new Map<string, CandidateAccum>()
  private primaryId: string | undefined
  private fallbackConversationId = ''
  private fallbackResponseId = ''
  private seq = 0

  push(payload: unknown): GeminiWebTurnSnapshot | null {
    let found = false
    let seenAnon = false
    const visit = (node: unknown, depth: number) => {
      if (depth > 8) return
      const candidate = extractCandidateFromNode(node)
      if (candidate) {
        found = true
        if (!candidate.candidateId) {
          if (seenAnon) return
          seenAnon = true
        }
        if (candidate.conversationId) this.fallbackConversationId = candidate.conversationId
        if (candidate.responseId) this.fallbackResponseId = candidate.responseId
        const upgradingAnon = Boolean(candidate.candidateId && this.primaryId === ANON_PRIMARY_CANDIDATE_KEY)
        const anon = upgradingAnon ? this.candidates.get(ANON_PRIMARY_CANDIDATE_KEY) : undefined
        const key = candidate.candidateId || ANON_PRIMARY_CANDIDATE_KEY
        const existing = this.candidates.get(key)
        const text = mergeStreamText(existing?.text ?? anon?.text ?? '', candidate.text)
        const media = existing?.media ?? anon?.media ?? new Map<string, MuseMediaPartView>()
        collectMediaFromTree(candidate.raw, media)
        const thought = collectThoughtFromCandidate(candidate.raw) ?? existing?.thought ?? anon?.thought
        this.candidates.set(key, {
          conversationId: candidate.conversationId || existing?.conversationId || anon?.conversationId || this.fallbackConversationId,
          responseId: candidate.responseId || existing?.responseId || anon?.responseId || this.fallbackResponseId,
          candidateId: key,
          text,
          thought,
          media,
          latestRaw: candidate.raw
        })
        if (upgradingAnon) this.candidates.delete(ANON_PRIMARY_CANDIDATE_KEY)
        if (!this.primaryId || upgradingAnon) this.primaryId = key
        return
      }
      const arr = asArr(node)
      if (!arr) return
      // Conversation-level frame wrapper can carry conversation/response IDs at the front.
      if (typeof arr[0] === 'string' && arr[0].startsWith('c_')) this.fallbackConversationId = arr[0]
      if (typeof arr[1] === 'string' && arr[1].startsWith('r_')) this.fallbackResponseId = arr[1]
      for (const child of arr) visit(child, depth + 1)
    }
    visit(payload, 0)
    if (!found && this.candidates.size === 0) return null
    this.seq++
    return this.snapshot(false)
  }

  snapshot(done: boolean): GeminiWebTurnSnapshot | null {
    const primary = (this.primaryId ? this.candidates.get(this.primaryId) : undefined) ?? this.candidates.values().next().value
    if (!primary && !this.fallbackConversationId) return null
    const candidateId = primary?.candidateId || 'rc_pending'
    const conversationId = primary?.conversationId || this.fallbackConversationId
    const responseId = primary?.responseId || this.fallbackResponseId
    const raw = primary?.latestRaw ?? []
    const tools = primary ? collectToolsFromCandidate(raw, conversationId, candidateId, done) : []
    const extracted = extractGeminiWebFollowUps(primary?.text ?? '', { streaming: !done })
    const followUpWidget = buildGeminiWebFollowUpWidget(candidateId, extracted.followUps)
    return {
      conversationId,
      responseId,
      candidateId,
      text: extracted.text,
      thought: primary?.thought,
      tools,
      media: primary ? [...primary.media.values()] : [],
      richWidgets: followUpWidget ? [followUpWidget] : []
    }
  }

  get frameCount(): number {
    return this.seq
  }
}

// --- Conversation list & transcript normalization ---

function isConversationId(value: unknown): value is string {
  return typeof value === 'string' && /^(?:c_[\w-]+|[\w-]{16,})$/.test(value) && !value.startsWith('r_') && !value.startsWith('rc_')
}

function parseConversationEntry(entry: unknown[]): GeminiWebConversationSummary | null {
  const idIdx = entry.findIndex((v, idx) => idx < 3 && isConversationId(v))
  if (idIdx < 0) return null
  const rawId = entry[idIdx] as string
  const conversationId = rawId.startsWith('c_') ? rawId : `c_${rawId}`
  const title = entry.slice(0, 4).find((v, idx): v is string =>
    idx !== idIdx && typeof v === 'string' && v.trim().length > 0 &&
    !v.startsWith('c_') && !v.startsWith('r_') && !v.startsWith('rc_') && !/^gem_[\w-]+$/.test(v)
  )?.trim()
  const timestamps = entry.map(parseTimestampMs).filter((n) => n > 0)
  const updatedAtMs = timestamps.length > 0 ? Math.max(...timestamps) : 0
  const createdAtMs = timestamps.length > 1 ? Math.min(...timestamps) : undefined
  const gemId = entry.find((v): v is string => typeof v === 'string' && /^gem_[\w-]+$/.test(v))
  return {
    conversationId,
    title: title || 'Untitled conversation',
    updatedAtMs,
    createdAtMs,
    gemId
  }
}

export function parseGeminiWebConversations(raw: unknown): {
  conversations: GeminiWebConversationSummary[]
  nextPageToken?: string
} {
  const byId = new Map<string, GeminiWebConversationSummary>()
  let nextPageToken: string | undefined
  let nodesVisited = 0

  const visit = (node: unknown, depth: number) => {
    if (depth > 10 || ++nodesVisited > 20_000) return
    const arr = asArr(node)
    if (!arr) return
    const entry = parseConversationEntry(arr)
    if (entry) {
      const prev = byId.get(entry.conversationId)
      if (!prev || (prev.title === 'Untitled conversation' && entry.title !== 'Untitled conversation')) {
        byId.set(entry.conversationId, entry)
      }
      return
    }
    // Next page token in MaZiqc: [[...items], "token"]
    if (Array.isArray(arr[0]) && typeof arr[1] === 'string' && arr[1].length > 4 && !isConversationId(arr[1])) {
      nextPageToken = arr[1]
    }
    for (const child of arr) visit(child, depth + 1)
  }
  visit(raw, 0)

  const conversations = [...byId.values()].sort((a, b) => b.updatedAtMs - a.updatedAtMs)
  return { conversations, nextPageToken }
}

function isTextPartsArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value) || typeof value[0] !== 'string') return false
  const first = value[0]
  if (first.startsWith('r_') || first.startsWith('rc_') || first.startsWith('c_')) return false
  return !isTurnMetaTuple(value)
}

function extractUserPromptNode(node: unknown): {
  id: string
  text: string
  createdAt: number
  raw: unknown[]
} | null {
  const arr = asArr(node)
  if (!arr || arr.length < 1) return null
  if (isTurnMetaTuple(arr[0]) || (typeof arr[0] === 'string' && arr[0].startsWith('rc_'))) return null
  // User turn in AF_initDataCallback: ["r_<reqId>", ["<prompt>", ...attachments], ..., [sec, nanos]]
  // or [["<prompt>", ...], ..., "r_<reqId>", ...]
  const reqIdx = arr.findIndex((v, i) => i < 4 && typeof v === 'string' && v.startsWith('r_') && !v.startsWith('rc_'))
  const partsIdx = arr.findIndex((v, i) => i < 2 && isTextPartsArray(v))
  if (partsIdx < 0) return null
  const parts = arr[partsIdx] as unknown[]
  const text = typeof parts[0] === 'string' ? parts[0] : ''
  if (!text.trim()) {
    const mediaMap = new Map<string, MuseMediaPartView>()
    collectMediaFromTree(parts.slice(1), mediaMap)
    if (mediaMap.size === 0) return null
  }
  const id = reqIdx >= 0 ? (arr[reqIdx] as string) : ''
  const createdAt = arr.map(parseTimestampMs).find((n) => n > 0) ?? 0
  if (!id && createdAt === 0) return null
  return { id, text, createdAt, raw: arr }
}

function isListConversationTurnTuple(arr: unknown[]): boolean {
  return isTurnMetaTuple(arr[0]) && Array.isArray(arr[2]) && Array.isArray(arr[3]) &&
    Array.isArray((arr[2] as unknown[])[0])
}

export function parseGeminiWebConversation(raw: unknown, conversationId: string): GeminiWebConversationTranscript {
  const messages: GeminiWebTranscriptMessage[] = []
  const rpcTurns: Array<{
    user?: GeminiWebTranscriptMessage
    assistant?: GeminiWebTranscriptMessage
    cursor: GeminiWebTurnCursor
  }> = []
  let lastTurn: GeminiWebTurnCursor | undefined
  let pendingUser: { id: string; text: string; createdAt: number; media: MuseMediaPartView[] } | null = null
  let pendingAssistant: {
    responseId: string
    candidateId: string
    text: string
    createdAt: number
    thought?: string
    media: Map<string, MuseMediaPartView>
    latestRaw: unknown[]
  } | null = null
  let turnSeq = 0
  let nodesVisited = 0
  let currentUserId = ''
  let currentUserCreatedAt = 0

  const flushAssistant = () => {
    if (!pendingAssistant) return
    const candId = pendingAssistant.candidateId || `turn_${turnSeq}`
    const extracted = extractGeminiWebFollowUps(pendingAssistant.text)
    const text = extracted.text.trim()
    const followUpWidget = buildGeminiWebFollowUpWidget(candId, extracted.followUps)
    const richWidgets: GeminiWebRichWidgetView[] = followUpWidget ? [followUpWidget] : []
    const tools = collectToolsFromCandidate(pendingAssistant.latestRaw, conversationId, candId, true)
    if (text || tools.length > 0 || pendingAssistant.media.size > 0 || richWidgets.length > 0) {
      messages.push({
        id: pendingAssistant.candidateId || `geminiweb_${conversationId}_a_${turnSeq}`,
        role: 'assistant',
        text,
        createdAt: pendingAssistant.createdAt || (currentUserCreatedAt ? currentUserCreatedAt + 1000 : Date.now()),
        thought: pendingAssistant.thought,
        tools: tools.length > 0 ? tools : undefined,
        media: pendingAssistant.media.size > 0 ? [...pendingAssistant.media.values()] : undefined,
        richWidgets: richWidgets.length > 0 ? richWidgets : undefined
      })
    }
    lastTurn = {
      conversationId,
      responseId: pendingAssistant.responseId || currentUserId,
      candidateId: pendingAssistant.candidateId
    }
    pendingAssistant = null
  }

  const flushUser = () => {
    if (!pendingUser) return
    turnSeq++
    currentUserId = pendingUser.id
    currentUserCreatedAt = pendingUser.createdAt
    messages.push({
      id: pendingUser.id || `geminiweb_${conversationId}_u_${turnSeq}`,
      role: 'user',
      text: pendingUser.text.trim(),
      createdAt: pendingUser.createdAt || Date.now(),
      media: pendingUser.media.length > 0 ? pendingUser.media : undefined
    })
    pendingUser = null
  }

  const visit = (node: unknown, depth: number) => {
    if (depth > 14 || ++nodesVisited > 30_000) return
    const arr = asArr(node)
    if (!arr) return

    if (isListConversationTurnTuple(arr)) {
      const meta = arr[0] as unknown[]
      const rid = asStr(meta[1]) || asStr(meta[0]) || ''
      const ts = parseTimestampMs(arr[1]) || meta.slice(2).map(parseTimestampMs).find((n) => n > 0) || 0
      const userParts = asArr((arr[2] as unknown[])[0])
      const userText = asStr(userParts?.[0])?.trim() ?? ''
      let userMsg: GeminiWebTranscriptMessage | undefined
      const mediaMap = new Map<string, MuseMediaPartView>()
      collectMediaFromTree(arr[2], mediaMap)
      if (userText || mediaMap.size > 0) {
        userMsg = {
          id: rid || `geminiweb_${conversationId}_u_rpc_${rpcTurns.length}`,
          role: 'user',
          text: userText,
          createdAt: ts || Date.now(),
          media: mediaMap.size > 0 ? [...mediaMap.values()] : undefined
        }
      }
      const candidates = asArr((arr[3] as unknown[])[0]) ?? []
      const candRaw = candidates.find((c) => Boolean(extractCandidateFromNode(c)))
      const candidate = candRaw ? extractCandidateFromNode(candRaw) : null
      let assistantMsg: GeminiWebTranscriptMessage | undefined
      if (candidate && candRaw) {
        const candId = candidate.candidateId
        const extracted = extractGeminiWebFollowUps(candidate.text)
        const text = extracted.text.trim()
        const followUpWidget = buildGeminiWebFollowUpWidget(candId || `rpc_${rpcTurns.length}`, extracted.followUps)
        const richWidgets: GeminiWebRichWidgetView[] = followUpWidget ? [followUpWidget] : []
        const tools = collectToolsFromCandidate(candidate.raw, conversationId, candId, true)
        const media = new Map<string, MuseMediaPartView>()
        collectMediaFromTree(candidate.raw, media)
        if (text || tools.length > 0 || media.size > 0 || richWidgets.length > 0) {
          assistantMsg = {
            id: candId || `geminiweb_${conversationId}_a_rpc_${rpcTurns.length}`,
            role: 'assistant',
            text,
            createdAt: candidate.createdAt || ts || Date.now(),
            thought: collectThoughtFromCandidate(candidate.raw),
            tools: tools.length > 0 ? tools : undefined,
            media: media.size > 0 ? [...media.values()] : undefined,
            richWidgets: richWidgets.length > 0 ? richWidgets : undefined
          }
        }
      }
      rpcTurns.push({
        user: userMsg,
        assistant: assistantMsg,
        cursor: {
          conversationId: asStr(meta[0]) || conversationId,
          responseId: rid,
          candidateId: candidate?.candidateId || ''
        }
      })
      return
    }

    const user = extractUserPromptNode(arr)
    if (user) {
      flushAssistant()
      flushUser()
      const mediaMap = new Map<string, MuseMediaPartView>()
      collectMediaFromTree(user.raw, mediaMap)
      pendingUser = { id: user.id, text: user.text, createdAt: user.createdAt, media: [...mediaMap.values()] }
      return
    }

    const candidate = extractCandidateFromNode(arr)
    if (candidate) {
      const key = candidate.candidateId || `turn_${turnSeq}`
      const sameTurn = pendingAssistant && pendingAssistant.candidateId === key
      if (!pendingAssistant || (!sameTurn && pendingAssistant.candidateId && candidate.candidateId !== pendingAssistant.candidateId)) {
        // First candidate of a turn wins; alternate drafts for the same user prompt are ignored once one is collected.
        if (!pendingAssistant) {
          flushUser()
          const media = new Map<string, MuseMediaPartView>()
          collectMediaFromTree(candidate.raw, media)
          pendingAssistant = {
            responseId: candidate.responseId,
            candidateId: candidate.candidateId,
            text: candidate.text,
            createdAt: candidate.createdAt,
            thought: collectThoughtFromCandidate(candidate.raw),
            media,
            latestRaw: candidate.raw
          }
        }
      } else {
        pendingAssistant.text = mergeStreamText(pendingAssistant.text, candidate.text)
        collectMediaFromTree(candidate.raw, pendingAssistant.media)
        pendingAssistant.thought = collectThoughtFromCandidate(candidate.raw) ?? pendingAssistant.thought
        pendingAssistant.latestRaw = candidate.raw
      }
      return
    }

    for (const child of arr) visit(child, depth + 1)
  }

  const sources = Array.isArray(raw) && raw.every((item) => item && typeof item === 'object' && !Array.isArray(item) && 'data' in item)
    ? (raw as Array<{ data: unknown }>).map((d) => d.data)
    : [raw]
  for (const source of sources) visit(source, 0)
  flushAssistant()
  flushUser()
  if (rpcTurns.length > 0 && messages.length === 0) {
    // ListConversationTurns returns turns newest-first.
    for (const turn of [...rpcTurns].reverse()) {
      if (turn.user) messages.push(turn.user)
      if (turn.assistant) messages.push(turn.assistant)
    }
    lastTurn = rpcTurns[0]!.cursor
  }

  // Deduplicate trailing assistant if the final user prompt has no reply yet.
  if (!lastTurn && messages.length > 0) {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user')
    lastTurn = { conversationId, responseId: lastUser?.id ?? '', candidateId: '' }
  }

  const title = messages.find((m) => m.role === 'user' && m.text.trim())?.text.split('\n')[0]?.slice(0, 80) ||
    messages.find((m) => m.role === 'user' && m.media?.length)?.media?.[0]?.name
  return { conversationId, title, messages, lastTurn }
}
