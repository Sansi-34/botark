import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  spawn: vi.fn(),
  existsSync: vi.fn(() => true)
}))

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: state.spawn
}))
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  existsSync: state.existsSync
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/botark-cloudflared-test' }
}))

const { startCloudflaredQuickTunnel } = await import('./cloudflaredTunnel')

function fakeProcess() {
  const proc = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => true)
  })
  state.spawn.mockReturnValue(proc)
  return proc
}

beforeEach(() => {
  state.spawn.mockReset()
  state.existsSync.mockReset()
  state.existsSync.mockReturnValue(true)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('startCloudflaredQuickTunnel', () => {
  it('detects a quick-tunnel URL split across multiple stderr chunks', async () => {
    const proc = fakeProcess()
    const pending = startCloudflaredQuickTunnel('http://127.0.0.1:8797')

    proc.stderr.write('2026-12-19T00:00:00Z INF |  Your quick Tunnel has been created! Visit it at:\n')
    proc.stderr.write('2026-12-19T00:00:00Z INF |  https://split-chunk-')
    await new Promise((resolve) => setTimeout(resolve, 5))
    proc.stderr.write('host.trycloud')
    await new Promise((resolve) => setTimeout(resolve, 5))
    proc.stderr.write('flare.com  |\n')

    await expect(pending).resolves.toMatchObject({
      publicUrl: 'https://split-chunk-host.trycloudflare.com',
      proc
    })
    expect(proc.kill).not.toHaveBeenCalled()
  })

  it('bounds buffered tunnel output while still matching a URL emitted after verbose logs', async () => {
    const proc = fakeProcess()
    const pending = startCloudflaredQuickTunnel('http://127.0.0.1:8797')

    for (let i = 0; i < 300; i++) {
      proc.stdout.write(`2026-12-19T00:00:00Z INF verbose diagnostic line ${i} ${'x'.repeat(512)}\n`)
    }
    proc.stdout.write('prefix https://after-verbose-logs.try')
    proc.stdout.write('cloudflare.com suffix')

    await expect(pending).resolves.toMatchObject({
      publicUrl: 'https://after-verbose-logs.trycloudflare.com'
    })
  })
})
