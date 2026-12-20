import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushWorkspacePersistence, useBotStore } from '@/store/botStore'
import { usePrefsStore } from '@/store/prefsStore'
import type { Bot, BotAccount, ChatMediaPart, ChatMessage } from '@/types'
import { MediaPreview } from './MediaPreview'
import { MessageBubble } from './MessageBubble'
import { DocumentCanvasPane } from './NativeDocumentDialog'

vi.hoisted(() => {
  class FakeEvent {
    type: string
    bubbles: boolean
    defaultPrevented = false
    propagationStopped = false
    target: unknown = null
    currentTarget: unknown = null

    constructor(type: string, init: { bubbles?: boolean } = {}) {
      this.type = type
      this.bubbles = init.bubbles ?? true
    }

    preventDefault() {
      this.defaultPrevented = true
    }

    stopPropagation() {
      this.propagationStopped = true
    }
  }

  class FakeNode {
    nodeType: number
    nodeName: string
    tagName: string
    namespaceURI = 'http://www.w3.org/1999/xhtml'
    ownerDocument: FakeNode
    parentNode: FakeNode | null = null
    childNodes: FakeNode[] = []
    nodeValue = ''
    attributes: Record<string, string> = {}
    listeners: Record<string, Array<(event: FakeEvent) => void>> = {}
    style: Record<string, unknown> & { setProperty: (name: string, value: string) => void } = Object.assign(
      {},
      {
        setProperty(this: Record<string, unknown>, name: string, value: string) {
          this[name] = value
        }
      }
    )
    disabled = false
    private currentValue = ''

    constructor(nodeType: number, nodeName: string, ownerDocument: FakeNode) {
      this.nodeType = nodeType
      this.nodeName = nodeName
      this.tagName = nodeName
      this.ownerDocument = ownerDocument
    }

    get value(): string {
      return this.currentValue
    }

    set value(next: string) {
      this.currentValue = String(next)
    }

    get parentElement(): FakeNode | null {
      return this.parentNode?.nodeType === 1 ? this.parentNode : null
    }

    get firstChild(): FakeNode | null {
      return this.childNodes[0] ?? null
    }

    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null
      const index = this.parentNode.childNodes.indexOf(this)
      return this.parentNode.childNodes[index + 1] ?? null
    }

    get textContent(): string {
      return this.childNodes.map((child) => (child.nodeType === 3 ? child.nodeValue : child.textContent)).join('')
    }

    set textContent(next: string) {
      for (const child of this.childNodes) child.parentNode = null
      this.childNodes = []
      if (next !== '') this.appendChild(this.ownerDocument.createTextNode(next))
    }

    appendChild(child: FakeNode): FakeNode {
      return this.insertBefore(child, null)
    }

    insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode {
      if (child.parentNode) child.parentNode.removeChild(child)
      const index = ref ? this.childNodes.indexOf(ref) : -1
      this.childNodes.splice(index < 0 ? this.childNodes.length : index, 0, child)
      child.parentNode = this
      return child
    }

    removeChild(child: FakeNode): FakeNode {
      const index = this.childNodes.indexOf(child)
      if (index >= 0) this.childNodes.splice(index, 1)
      child.parentNode = null
      return child
    }

    setAttribute(name: string, value: unknown) {
      this.attributes[name] = String(value)
    }

    removeAttribute(name: string) {
      delete this.attributes[name]
    }

    getAttribute(name: string): string | null {
      return this.attributes[name] ?? null
    }

    hasAttribute(name: string): boolean {
      return Object.hasOwn(this.attributes, name)
    }

    addEventListener(type: string, listener: (event: FakeEvent) => void) {
      ;(this.listeners[type] ??= []).push(listener)
    }

    removeEventListener(type: string, listener: (event: FakeEvent) => void) {
      this.listeners[type] = (this.listeners[type] ?? []).filter((fn) => fn !== listener)
    }

    dispatchEvent(event: FakeEvent): boolean {
      event.target = this
      const path: FakeNode[] = []
      let cursor: FakeNode | null = this
      while (cursor) {
        path.push(cursor)
        cursor = cursor.parentNode
      }
      for (const node of path) {
        event.currentTarget = node
        for (const listener of [...(node.listeners[event.type] ?? [])]) listener.call(node, event)
        if (event.propagationStopped) break
      }
      return !event.defaultPrevented
    }

    contains(other: FakeNode | null): boolean {
      let cursor = other
      while (cursor) {
        if (cursor === this) return true
        cursor = cursor.parentNode
      }
      return false
    }

    focus() {}
    blur() {}

    createElement(tag: string): FakeNode {
      return new FakeNode(1, tag.toUpperCase(), this.ownerDocument)
    }

    createElementNS(_ns: string, tag: string): FakeNode {
      return new FakeNode(1, tag.toUpperCase(), this.ownerDocument)
    }

    createTextNode(text: string): FakeNode {
      const node = new FakeNode(3, '#text', this.ownerDocument)
      node.nodeValue = String(text)
      return node
    }
  }

  const doc = new FakeNode(9, '#document', null as unknown as FakeNode)
  doc.ownerDocument = doc
  const html = doc.createElement('html')
  const body = doc.createElement('body')
  html.appendChild(body)
  doc.appendChild(html)
  Object.assign(doc, { documentElement: html, body, activeElement: body, compatMode: 'CSS1Compat', oninput: undefined })

  const win: Record<string, unknown> = {
    document: doc,
    HTMLIFrameElement: class {},
    HTMLElement: FakeNode,
    Node: FakeNode,
    Event: FakeEvent,
    addEventListener() {},
    removeEventListener() {}
  }
  Object.assign(doc, { defaultView: win })
  const storage = new Map<string, string>()
  const localStorage = {
    get length() { return storage.size },
    key: (index: number) => [...storage.keys()][index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(String(key), String(value)) },
    removeItem: (key: string) => { storage.delete(key) },
    clear: () => { storage.clear() }
  }
  win.localStorage = localStorage
  Object.assign(globalThis, {
    window: win,
    document: doc,
    localStorage,
    Event: FakeEvent,
    HTMLElement: FakeNode,
    Node: FakeNode,
    IS_REACT_ACT_ENVIRONMENT: true
  })
})

type TestNode = {
  nodeName: string
  childNodes: TestNode[]
  attributes: Record<string, string>
  textContent: string
}

function allNodes(root: TestNode): TestNode[] {
  return [root, ...root.childNodes.flatMap(allNodes)]
}

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII='

describe('MediaPreview streaming stability & document preview routing', () => {
  const originalLocale = usePrefsStore.getState().locale
  let container: TestNode
  let root: Root
  let bridge: Record<string, unknown>

  beforeEach(() => {
    usePrefsStore.setState({ locale: 'en' })
    bridge = {}
    ;(globalThis.window as unknown as Record<string, unknown>).electron = bridge
    useBotStore.setState({
      accounts: {
        acc_muse: { id: 'acc_muse', platformId: 'meta-muse', status: 'online', handle: '', displayName: 'Muse' } as BotAccount,
        acc_gw: { id: 'acc_gw', platformId: 'gemini-web', status: 'online', handle: '', displayName: 'Gemini Web' } as BotAccount,
        acc_cue: { id: 'acc_cue', platformId: 'cue', status: 'online', handle: '', displayName: 'Cue' } as BotAccount
      }
    })
    container = document.createElement('div') as unknown as TestNode
    document.body.appendChild(container as unknown as Node)
    root = createRoot(container as unknown as Element)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    ;(container as unknown as Node).parentNode?.removeChild(container as unknown as Node)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    flushWorkspacePersistence()
    usePrefsStore.setState({ locale: originalLocale })
  })

  it('does not discard an in-flight image preview fetch when scope object identity changes during streaming', async () => {
    let resolveFetch!: (value: { path: string; mimeType: string; dataBase64: string; byteLength: number }) => void
    const previewWorkspaceFile = vi.fn(() => new Promise<{ path: string; mimeType: string; dataBase64: string; byteLength: number }>((resolve) => {
      resolveFetch = resolve
    }))
    bridge.muse = { previewWorkspaceFile }
    const part: ChatMediaPart = { kind: 'image', path: 'workspace/chart.png', name: 'chart.png', mimeType: 'image/png' }

    await act(async () => {
      root.render(createElement(MediaPreview, {
        accountId: 'acc_muse',
        parts: [part],
        scope: { agentId: 'agent_1', sessionId: 'sess_1' }
      }))
    })
    expect(previewWorkspaceFile).toHaveBeenCalledTimes(1)

    await act(async () => {
      root.render(createElement(MediaPreview, {
        accountId: 'acc_muse',
        parts: [{ ...part }],
        scope: { agentId: 'agent_1', sessionId: 'sess_1' }
      }))
    })

    await act(async () => {
      resolveFetch({ path: 'workspace/chart.png', mimeType: 'image/png', dataBase64: PNG_BASE64, byteLength: 68 })
      await Promise.resolve()
    })

    expect(previewWorkspaceFile).toHaveBeenCalledTimes(1)
    expect(allNodes(container).some((n) => n.nodeName === 'IMG')).toBe(true)
  })

  it('calls previewWorkspaceFile only once in MessageBubble across streaming text-delta re-renders', async () => {
    let resolveFetch!: (value: { path: string; mimeType: string; dataBase64: string; byteLength: number }) => void
    const previewWorkspaceFile = vi.fn(() => new Promise<{ path: string; mimeType: string; dataBase64: string; byteLength: number }>((resolve) => {
      resolveFetch = resolve
    }))
    bridge.muse = { previewWorkspaceFile }
    const bot: Bot = {
      id: 'bot_muse',
      name: 'Muse',
      emoji: '',
      description: '',
      platformId: 'meta-muse',
      groupId: 'g1',
      accountIds: ['acc_muse'],
      activeAccountId: 'acc_muse',
      activeSessionId: 'sess_1',
      selectedAgentId: 'agent_1',
      memory: [],
      notes: '',
      createdAt: 1,
      unread: 0
    }
    const baseMessage: ChatMessage = {
      id: 'msg_stream',
      botId: bot.id,
      accountId: 'acc_muse',
      agentId: 'agent_1',
      role: 'bot',
      text: 'Generating',
      createdAt: 1,
      media: [{ kind: 'image', path: 'workspace/chart.png', name: 'chart.png', mimeType: 'image/png' }]
    }
    const renderDelta = (text: string) => {
      root.render(createElement(MessageBubble, {
        bot,
        message: { ...baseMessage, text },
        isFirstInRun: true,
        isLastInRun: true
      }))
    }

    await act(async () => {
      renderDelta('Generating')
    })
    expect(previewWorkspaceFile).toHaveBeenCalledTimes(1)

    await act(async () => {
      renderDelta('Generating the chart')
    })
    await act(async () => {
      renderDelta('Generating the chart\n![chart](workspace/chart.png)')
    })
    expect(previewWorkspaceFile).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveFetch({ path: 'workspace/chart.png', mimeType: 'image/png', dataBase64: PNG_BASE64, byteLength: 68 })
      await Promise.resolve()
    })
    await act(async () => {
      renderDelta('Generating the chart\n![chart](workspace/chart.png)\nDone.')
    })

    expect(previewWorkspaceFile).toHaveBeenCalledTimes(1)
    expect(allNodes(container).filter((n) => n.nodeName === 'IMG')).toHaveLength(1)
  })

  it('keeps proxied audio blob URLs alive across streaming re-renders with identical scope values', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:audio-1')
    bridge.muse = {
      previewWorkspaceFile: vi.fn(async () => ({
        path: 'workspace/voice.mp3',
        mimeType: 'audio/mpeg',
        dataBase64: Buffer.from('audio').toString('base64'),
        byteLength: 5
      }))
    }
    const part: ChatMediaPart = { kind: 'file', path: 'workspace/voice.mp3', name: 'voice.mp3', mimeType: 'audio/mpeg' }

    await act(async () => {
      root.render(createElement(MediaPreview, {
        accountId: 'acc_muse',
        parts: [part],
        scope: { agentId: 'agent_1', sessionId: 'sess_1' }
      }))
    })
    expect(allNodes(container).some((n) => n.nodeName === 'AUDIO')).toBe(true)

    await act(async () => {
      root.render(createElement(MediaPreview, {
        accountId: 'acc_muse',
        parts: [{ ...part }],
        scope: { agentId: 'agent_1', sessionId: 'sess_1' }
      }))
    })

    expect(revoke).not.toHaveBeenCalled()
    expect(allNodes(container).find((n) => n.nodeName === 'AUDIO')?.attributes.src).toBe('blob:audio-1')
  })

  it('previews Gemini Web and Cue remote documents through their authenticated media bridges', async () => {
    const geminiRpc = vi.fn(async () => ({
      ok: true as const,
      status: 200,
      data: { dataBase64: Buffer.from('Gemini notes body').toString('base64'), mimeType: 'text/plain', filename: 'notes.txt' }
    }))
    const cueRpc = vi.fn(async () => ({
      ok: true as const,
      status: 200,
      data: { dataBase64: Buffer.from('Cue report body').toString('base64'), mimeType: 'text/plain', filename: 'report.txt' }
    }))
    bridge.geminiWeb = { rpc: geminiRpc }
    bridge.cue = { rpc: cueRpc }

    await act(async () => {
      root.render(createElement(DocumentCanvasPane, {
        target: {
          accountId: 'acc_gw',
          platformId: 'gemini-web',
          title: 'notes.txt',
          path: 'https://storage.googleapis.com/bucket/notes.txt',
          mimeType: 'text/plain'
        },
        onClose: () => {}
      }))
    })
    expect(geminiRpc).toHaveBeenCalledOnce()
    expect(container.textContent).toContain('Gemini notes body')
    expect(container.textContent).not.toContain('Document preview is unavailable')

    await act(async () => {
      root.render(createElement(DocumentCanvasPane, {
        target: {
          accountId: 'acc_cue',
          platformId: 'cue',
          title: 'report.txt',
          path: 'https://cue.im/files/report.txt',
          mimeType: 'text/plain'
        },
        onClose: () => {}
      }))
    })
    expect(cueRpc).toHaveBeenCalledOnce()
    expect(container.textContent).toContain('Cue report body')
  })
})
