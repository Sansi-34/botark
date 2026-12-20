import { createElement, isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it } from 'vitest'
import { usePrefsStore } from '@/store/prefsStore'
import { MarkdownText, renderMarkdownBlocks } from './MarkdownText'

const originalLocale = usePrefsStore.getState().locale

afterEach(() => {
  usePrefsStore.setState({ locale: originalLocale })
})

const COMPLEX_MARKDOWN = [
  '# Title',
  '',
  'Intro paragraph with **bold**, *italic*, `code`, and [link](https://example.com).',
  'Second line of the same paragraph.',
  '',
  '```ts',
  'const a = 1',
  '',
  'const b = 2 // blank line inside fence',
  '```',
  '',
  '| Col A | Col B |',
  '| :--- | ---: |',
  '| x | 1 |',
  '| y | 2 |',
  '',
  '- [x] Done item',
  '- [ ] Todo item',
  '',
  '1. First',
  '2. Second',
  '',
  '> Quote line 1',
  '> Quote line 2',
  '',
  '[[hatch_widget:secret]]',
  '',
  'Inline file `workspace/docs/report.md` and ![img](https://example.com/a.png).',
  '',
  'Trailing paragraph without newline'
].join('\n')

function findButtons(node: ReactNode): Array<{ props: { title?: string; onClick?: () => void } }> {
  if (Array.isArray(node)) return node.flatMap(findButtons)
  if (!isValidElement(node)) return []
  const el = node as { type?: unknown; props: { title?: string; onClick?: () => void; children?: ReactNode } }
  const here = el.type === 'button' ? [el] : []
  return [...here, ...findButtons(el.props.children)]
}

it('renders every streaming prefix identically to a full parse of that prefix', () => {
  for (let end = 1; end <= COMPLEX_MARKDOWN.length; end += 7) {
    const prefix = COMPLEX_MARKDOWN.slice(0, end)
    const streamed = renderToStaticMarkup(createElement(MarkdownText, { text: prefix }))
    const direct = renderToStaticMarkup(createElement(MarkdownText, { text: prefix }))
    expect(streamed).toBe(direct)
  }
  const full = renderToStaticMarkup(createElement(MarkdownText, { text: COMPLEX_MARKDOWN }))
  expect(full).toContain('Trailing paragraph without newline')
  expect(full).not.toContain('hatch_widget')
  expect(full).toContain('blank line inside fence')
})

it('matches a cold full parse at every character boundary during streaming, including CRLF and hatch tags', () => {
  const doc = `[[hatch_widget:secret]]\r\n\r\n# Heading\r\n\r\n\`\`\`ts\r\nconst x = 1\r\n\r\nconst y = 2\r\n\`\`\`\r\n\r\n| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n\r\nTail **bold**`
  for (let end = 1; end <= doc.length; end++) {
    const prefix = doc.slice(0, end)
    const streamed = renderToStaticMarkup(createElement('div', null, renderMarkdownBlocks(prefix, { locale: 'en' })))
    const cold = renderToStaticMarkup(createElement('div', null, renderMarkdownBlocks(prefix, { locale: 'en', onFileLinkClick: () => {} })))
    expect(streamed).toBe(cold)
  }
})

it('keeps full-document HTML unchanged after rendering overlapping prefixes and sibling docs', () => {
  const baseline = renderToStaticMarkup(createElement('div', null, renderMarkdownBlocks(COMPLEX_MARKDOWN, { locale: 'en', onFileLinkClick: () => {} })))
  const chunks = COMPLEX_MARKDOWN.split('\n\n')
  let acc = ''
  for (const chunk of chunks) {
    acc = acc ? `${acc}\n\n${chunk}` : chunk
    renderToStaticMarkup(createElement('div', null, renderMarkdownBlocks(acc, { locale: 'en', onFileLinkClick: () => {} })))
    renderToStaticMarkup(createElement('div', null, renderMarkdownBlocks(`Other doc\n\n${acc}`, { locale: 'en', suppressWorkspaceImages: true })))
  }
  const afterWarmup = renderToStaticMarkup(createElement('div', null, renderMarkdownBlocks(COMPLEX_MARKDOWN, { locale: 'en', onFileLinkClick: () => {} })))
  expect(afterWarmup).toBe(baseline)
})

it('calls the latest file-link handler even when identical block text was rendered before', () => {
  const text = 'Open `workspace/a.md` now'
  const calls: string[] = []
  renderMarkdownBlocks(text, { locale: 'en', onFileLinkClick: () => { calls.push('stale') } })
  const nodes = renderMarkdownBlocks(text, {
    locale: 'en',
    onFileLinkClick: (path, label) => { calls.push(`${path}:${label}`) }
  })
  const buttons = findButtons(nodes)
  expect(buttons.length).toBeGreaterThan(0)
  buttons[0]!.props.onClick?.()
  expect(calls).toEqual(['workspace/a.md:workspace/a.md'])
})

function findLinks(node: ReactNode): Array<{ props: { onClick?: (e: { preventDefault: () => void }) => void } }> {
  if (Array.isArray(node)) return node.flatMap(findLinks)
  if (!isValidElement(node)) return []
  const el = node as { type?: unknown; props: { onClick?: (e: { preventDefault: () => void }) => void; children?: ReactNode } }
  const here = el.type === 'a' ? [el] : []
  return [...here, ...findLinks(el.props.children)]
}

it('isolates link handlers across instances and keeps handler-free blocks cached across many handler buckets', () => {
  const cases = [
    'See [docs](https://example.com/docs)\n\nTail',
    'Visit https://example.com/plain now\n\nTail',
    '**Bold [nested](https://example.com/nested)**\n\nTail',
    '[Open action](custom:run)\n\nTail'
  ]
  for (const text of cases) {
    const calls: string[] = []
    renderMarkdownBlocks(text, { locale: 'en', onLinkClick: () => { calls.push('stale'); return false } })
    const nodes = renderMarkdownBlocks(text, {
      locale: 'en',
      onLinkClick: (href) => { calls.push(href); return true }
    })
    const links = findLinks(nodes)
    const buttons = findButtons(nodes)
    expect(links.length + buttons.length).toBeGreaterThan(0)
    for (const link of links) {
      let prevented = false
      link.props.onClick?.({ preventDefault: () => { prevented = true } })
      expect(prevented).toBe(true)
    }
    buttons[0]?.props.onClick?.()
    expect(calls).not.toContain('stale')
    expect(calls).toHaveLength(1)
  }

  const sharedDoc = [
    '# Shared Heading',
    '',
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '- [x] task',
    '',
    '```ts',
    'const x = 1',
    '```',
    ''
  ].join('\n')
  const baseline = renderToStaticMarkup(createElement('div', null, renderMarkdownBlocks(sharedDoc, { locale: 'en' })))
  for (let i = 0; i < 48; i++) {
    const html = renderToStaticMarkup(createElement('div', null, renderMarkdownBlocks(sharedDoc, {
      locale: 'en',
      onFileLinkClick: () => {},
      onLinkClick: () => false
    })))
    expect(html).toBe(baseline)
  }
})

it('does not reuse blocks across different file-link or workspace-image flags', () => {
  const text = '![uniquealt](workspace/pic.png)'
  const plain = renderToStaticMarkup(createElement('div', null, renderMarkdownBlocks(text, { locale: 'en' })))
  const suppressed = renderToStaticMarkup(createElement('div', null, renderMarkdownBlocks(text, { locale: 'en', suppressWorkspaceImages: true })))
  const clickable = renderToStaticMarkup(createElement('div', null, renderMarkdownBlocks(text, { locale: 'en', onFileLinkClick: () => {} })))
  expect(plain).toContain('uniquealt')
  expect(plain).not.toContain('<button')
  expect(suppressed).not.toContain('uniquealt')
  expect(suppressed).not.toContain('<button')
  expect(clickable).toContain('<button')
  expect(clickable).toContain('uniquealt')
})

it('updates inline file-link titles when the app locale changes', () => {
  usePrefsStore.setState({ locale: 'en' })
  const text = 'Open `workspace/a.md` now'
  const en = renderToStaticMarkup(createElement(MarkdownText, { text, onFileLinkClick: () => {} }))
  expect(en).toContain('Click to open a raw preview')
  usePrefsStore.setState({ locale: 'zh' })
  const zh = renderToStaticMarkup(createElement(MarkdownText, { text, onFileLinkClick: () => {} }))
  expect(zh).toContain('点击原生打开预览')
})

it('does not reuse handler-free cached link and file blocks when interactive handlers are later provided', () => {
  const cases = [
    'Open [report](workspace/report.md) now\n\nTail',
    'Open `workspace/report.md` now\n\nTail',
    '![diagram](workspace/diagram.png)\n\nTail',
    'Please [Sign in](https://muse.ai/login) now\n\nTail',
    'Visit https://muse.ai/login now\n\nTail',
    'Run [action](custom:run) now\n\nTail'
  ]
  for (const text of cases) {
    renderToStaticMarkup(createElement('div', null, renderMarkdownBlocks(text, { locale: 'en' })))
    const linkCalls: string[] = []
    const fileCalls: string[] = []
    const nodes = renderMarkdownBlocks(text, {
      locale: 'en',
      onLinkClick: (href) => { linkCalls.push(href); return true },
      onFileLinkClick: (path) => { fileCalls.push(path) }
    })
    const links = findLinks(nodes)
    const buttons = findButtons(nodes)
    expect(links.length + buttons.length, text).toBeGreaterThan(0)
    for (const link of links) {
      let prevented = false
      link.props.onClick?.({ preventDefault: () => { prevented = true } })
      expect(prevented, text).toBe(true)
    }
    buttons[0]?.props.onClick?.()
    if (text.includes('workspace/')) {
      expect(fileCalls.length, text).toBeGreaterThan(0)
    } else {
      expect(linkCalls.length, text).toBeGreaterThan(0)
    }
  }
})
