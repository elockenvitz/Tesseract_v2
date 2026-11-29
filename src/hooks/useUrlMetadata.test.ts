/**
 * Links keep working while automatic metadata fetching is disabled.
 *
 * `fetch-url-metadata` ships OFF (DNS rebinding is not closeable in the Deno
 * runtime, so the feature waits for an implementation that closes it). The
 * deployed function therefore answers **503** to every request. That is only
 * an acceptable posture if the editor degrades instead of breaking, so this
 * suite pins the degradation rather than taking the hook's catch block on
 * trust:
 *
 *   - a 503 must still return metadata, so RichTextEditor inserts the link;
 *   - the title must fall back to the hostname and the favicon to the
 *     origin's /favicon.ico, which is what the user sees;
 *   - `isLoading` must come back down, or the editor's spinner never stops;
 *   - a genuinely malformed URL must still be rejected, so the fallback is
 *     not swallowing real input errors.
 *
 * RichTextEditor.tsx consumes `fetchMetadata` for its link embeds and is the
 * only consumer of this hook.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const invoke = vi.fn()

vi.mock('../lib/supabase', () => ({
  supabase: { functions: { invoke: (...args: unknown[]) => invoke(...args) } },
}))

import { useUrlMetadata } from './useUrlMetadata'

/** What a disabled function actually returns, as supabase-js surfaces it. */
const DISABLED = {
  data: null,
  error: Object.assign(new Error('Edge Function returned a non-2xx status code'), {
    name: 'FunctionsHttpError',
    context: { status: 503 },
  }),
}

describe('useUrlMetadata while the function is disabled', () => {
  beforeEach(() => {
    invoke.mockReset()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  it('still returns usable metadata on a 503, so the link is inserted', async () => {
    invoke.mockResolvedValue(DISABLED)
    const { result } = renderHook(() => useUrlMetadata())

    let got: Awaited<ReturnType<typeof result.current.fetchMetadata>> = null
    await act(async () => {
      got = await result.current.fetchMetadata('https://www.ft.com/content/abc-123')
    })

    expect(got).not.toBeNull()
    expect(got!.url).toBe('https://www.ft.com/content/abc-123')
    expect(got!.title).toBe('www.ft.com')
    expect(got!.faviconUrl).toBe('https://www.ft.com/favicon.ico')
    expect(got!.siteName).toBe('www.ft.com')
    expect(got!.type).toBe('website')
  })

  it('stops loading, so the editor does not spin forever', async () => {
    invoke.mockResolvedValue(DISABLED)
    const { result } = renderHook(() => useUrlMetadata())

    await act(async () => {
      await result.current.fetchMetadata('https://example.com/a')
    })

    expect(result.current.isLoading).toBe(false)
    expect(result.current.metadata?.title).toBe('example.com')
    // The error is recorded for diagnostics but is NOT what the editor acts on:
    // it acts on the returned fallback.
    expect(result.current.error).toBeTruthy()
  })

  it('degrades the same way when the call rejects outright', async () => {
    invoke.mockRejectedValue(new Error('Failed to fetch'))
    const { result } = renderHook(() => useUrlMetadata())

    let got: Awaited<ReturnType<typeof result.current.fetchMetadata>> = null
    await act(async () => {
      got = await result.current.fetchMetadata('https://sec.gov/filing/1')
    })

    expect(got!.title).toBe('sec.gov')
    expect(result.current.isLoading).toBe(false)
  })

  it('still rejects a malformed URL, so the fallback is not hiding real input errors', async () => {
    const { result } = renderHook(() => useUrlMetadata())

    let got: Awaited<ReturnType<typeof result.current.fetchMetadata>> = null
    await act(async () => {
      got = await result.current.fetchMetadata('not a url')
    })

    expect(got).toBeNull()
    expect(result.current.error).toBe('Invalid URL format')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('uses real metadata when the function is enabled, so the fallback is not the only path', async () => {
    invoke.mockResolvedValue({
      data: {
        url: 'https://example.com/a',
        title: 'A real title',
        description: 'A real description',
        siteName: 'Example',
      },
      error: null,
    })
    const { result } = renderHook(() => useUrlMetadata())

    let got: Awaited<ReturnType<typeof result.current.fetchMetadata>> = null
    await act(async () => {
      got = await result.current.fetchMetadata('https://example.com/a')
    })

    expect(got!.title).toBe('A real title')
    expect(got!.siteName).toBe('Example')
    expect(result.current.error).toBeNull()
  })
})
