/**
 * The guard that stops a unit test reaching production.
 *
 * Driven against a fake global rather than the real one, so these assertions
 * do not depend on the runner's own network state and cannot be satisfied by
 * the installer having already run.
 */
import { describe, it, expect, vi } from 'vitest'

import {
  installNoNetwork,
  isLocalUrl,
  blockedMessage,
  ALLOW_NETWORK_VAR,
} from '../no-network'

const PRODUCTION = 'https://wfcebeagznzgeuyysbnt.supabase.co/rest/v1/assets?id=in.(a1)'

/** A global object shaped like the parts the installer touches. */
function fakeGlobal() {
  const realFetch = vi.fn(async () => 'real response')
  class FakeXHR {
    static opened: Array<[string, string]> = []
    open(method: string, url: string) {
      FakeXHR.opened.push([method, url])
    }
  }
  return {
    fetch: realFetch,
    XMLHttpRequest: FakeXHR as unknown as { prototype: { open?: unknown } },
    realFetch,
    FakeXHR,
  }
}

describe('isLocalUrl', () => {
  it.each([
    'http://localhost:5190/x',
    'http://127.0.0.1:54321/rest/v1/assets',
    'http://app.localhost/x',
    'https://thing.test/x',
    '/api/relative',
    'data:text/plain,hello',
  ])('clears %s', (url) => {
    expect(isLocalUrl(url)).toBe(true)
  })

  it.each([
    PRODUCTION,
    'https://query1.finance.yahoo.com/v8/finance/chart/AAPL',
    'https://api.github.com/x',
    // The trap: a hostname that merely CONTAINS localhost.
    'https://localhost.evil.example/x',
  ])('refuses %s', (url) => {
    expect(isLocalUrl(url)).toBe(false)
  })
})

describe('installNoNetwork', () => {
  it('throws on a request to production, naming the URL', () => {
    const g = fakeGlobal()
    installNoNetwork(g, () => undefined)

    expect(() => (g.fetch as (u: string) => unknown)(PRODUCTION)).toThrow(
      /Blocked a real network request/,
    )
    expect(() => (g.fetch as (u: string) => unknown)(PRODUCTION)).toThrow(/id=in\.\(a1\)/)
    expect(g.realFetch).not.toHaveBeenCalled()
  })

  it('lets a localhost request through to the real fetch', async () => {
    const g = fakeGlobal()
    installNoNetwork(g, () => undefined)

    await expect(
      (g.fetch as (u: string) => Promise<unknown>)('http://localhost:5190/x'),
    ).resolves.toBe('real response')
    expect(g.realFetch).toHaveBeenCalledTimes(1)
  })

  it('reads the URL off a Request-like object as well as a string', () => {
    const g = fakeGlobal()
    installNoNetwork(g, () => undefined)

    expect(() =>
      (g.fetch as (u: unknown) => unknown)({ url: PRODUCTION }),
    ).toThrow(/Blocked a real network request/)
  })

  it('blocks XMLHttpRequest too, not only fetch', () => {
    const g = fakeGlobal()
    installNoNetwork(g, () => undefined)

    const xhr = new (g.FakeXHR as unknown as new () => { open: (m: string, u: string) => void })()
    expect(() => xhr.open('POST', PRODUCTION)).toThrow(/Blocked a real network request/)
    expect(g.FakeXHR.opened).toHaveLength(0)

    xhr.open('GET', 'http://localhost:5190/x')
    expect(g.FakeXHR.opened).toEqual([['GET', 'http://localhost:5190/x']])
  })

  it('does nothing when the opt-out is set, and says so', () => {
    const g = fakeGlobal()
    const result = installNoNetwork(g, (n) => (n === ALLOW_NETWORK_VAR ? '1' : undefined))

    expect(result.installed).toBe(false)
    expect(g.fetch).toBe(g.realFetch)
  })

  it('names the opt-out in the failure, so nobody deletes the guard to get past it', () => {
    expect(blockedMessage('GET', PRODUCTION)).toContain(ALLOW_NETWORK_VAR)
    expect(blockedMessage('GET', PRODUCTION)).toContain("vi.mock('../../lib/supabase'")
  })
})
