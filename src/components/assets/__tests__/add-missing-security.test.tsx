/**
 * The dropdown row that lets a user add a security Tesseract does not hold.
 *
 * Reproduced on staging from the Brightwater PM seat before this existed:
 * typing `NVDA` rendered `NVDA NVIDIA Corporation`; typing `ANT` rendered
 * nothing at all, and the asset field is the only way to set `asset_id`.
 *
 * Two of these are about the FORM, not the dropdown. This component is
 * mounted inside the Trade Idea form, so a control that submits, or an Enter
 * key that bubbles, posts a half-filled idea and loses everything the user
 * typed. That is the failure the brief named as "preservation of entered idea
 * content", and it is a property of this file, not of the parent.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const rpc = vi.fn()
/*
 * `rpc` is a real METHOD here, not an arrow function, and it checks `this`.
 *
 * The previous mock was `rpc: (...a) => fn(...a)`. An arrow function ignores
 * `this`, so a caller that detached the method -- `const f = supabase.rpc` --
 * works in the test and is wrong in the browser. That is worth enforcing on
 * its own merits; it was NOT, however, the defect that reached the user. That
 * one was in the SQL and no amount of mocking could have found it, which is
 * what `scripts/test-register-research-subject.mjs` now exists for.
 *
 * A mock that cannot distinguish a bound call from a detached one cannot test
 * a method at all, so this one throws the same class of error the real client
 * throws.
 *
 * The client is built INSIDE the factory. `vi.mock` is hoisted, so a
 * top-level `const supabaseMock` is in its temporal dead zone when the factory
 * runs and the whole file fails to collect with "Cannot access 'supabaseMock'
 * before initialization". The `rpc` spy above survives only because it is
 * dereferenced when the method is CALLED, not while the factory builds its
 * return value.
 */
vi.mock('../../../lib/supabase', () => {
  const client = {
    rpc(this: unknown, ...args: unknown[]) {
      if (this !== client) {
        throw new TypeError('supabase.rpc called detached from the client: `this` is lost')
      }
      return rpc(...args)
    },
  }
  return { supabase: client }
})

const resolveMock = vi.fn()
vi.mock('../../../lib/market-data/eodhd-client', () => ({
  eodhdResolve: (...args: unknown[]) => resolveMock(...args),
}))

import { AddMissingSecurity } from '../AddMissingSecurity'

function renderIn(
  props: Partial<React.ComponentProps<typeof AddMissingSecurity>> = {},
  onSubmit = vi.fn(),
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onRegistered = props.onRegistered ?? vi.fn()
  const utils = render(
    <QueryClientProvider client={client}>
      {/* The real mounting context: inside a form. */}
      <form onSubmit={onSubmit}>
        <AddMissingSecurity
          query="ANT"
          localCount={0}
          isSearching={false}
          {...props}
          onRegistered={onRegistered}
        />
      </form>
    </QueryClientProvider>,
  )
  return { ...utils, onRegistered, onSubmit }
}

beforeEach(() => {
  rpc.mockReset()
  resolveMock.mockReset()
  rpc.mockResolvedValue({
    data: [{ asset_id: 'new-asset', symbol: 'ANT', created: true, provisional: true, conflict: null }],
    error: null,
  })
  // The common case: the seat has no market-data entitlement.
  resolveMock.mockResolvedValue({ kind: 'unavailable' })
})

describe('AddMissingSecurity', () => {
  it('renders nothing when the local search answered', () => {
    const { container } = renderIn({ query: 'NVDA', localCount: 1 })
    expect(container.querySelector('form')!.textContent).toBe('')
  })

  it('renders nothing while the local search is still in flight', () => {
    // Offering to add a ticker that is about to appear is how a duplicate
    // gets made.
    const { container } = renderIn({ isSearching: true })
    expect(container.querySelector('form')!.textContent).toBe('')
  })

  it('offers to add ANT when nothing local matched', () => {
    renderIn()
    expect(screen.getByText('Add ANT')).toBeTruthy()
    expect(screen.getByText(/Not in Tesseract yet/)).toBeTruthy()
  })

  it('says so without offering a registration for a query that cannot be a ticker', () => {
    renderIn({ query: 'why is amazon down' })
    expect(screen.getByText(/No security matches/)).toBeTruthy()
    expect(screen.queryByText(/^Add /)).toBeNull()
  })

  it('registers the security and hands the parent the asset to select', async () => {
    const { onRegistered } = renderIn()
    fireEvent.click(screen.getByText('Add ANT'))

    const name = await screen.findByPlaceholderText(/Security name/)
    fireEvent.change(name, { target: { value: 'Anthropic, PBC' } })
    fireEvent.change(screen.getByPlaceholderText(/Exchange/), { target: { value: 'NASDAQ' } })
    fireEvent.click(screen.getByText('Add ANT'))

    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1))
    expect(rpc).toHaveBeenCalledWith('register_research_subject', expect.objectContaining({
      p_symbol: 'ANT',
      p_company_name: 'Anthropic, PBC',
      p_exchange: 'NASDAQ',
    }))
    await waitFor(() => expect(onRegistered).toHaveBeenCalledWith(
      expect.objectContaining({ assetId: 'new-asset', symbol: 'ANT', provisional: true }),
      'Anthropic, PBC',
    ))
  })

  it('calls rpc as a METHOD, so the client keeps its `this`', async () => {
    /*
     * The regression that shipped. `supabase.rpc` was detached by a cast:
     *
     *   const rpc = supabase.rpc as unknown as (...) => ...
     *
     * which loses `this`, throws inside the client before a request is built,
     * and surfaces as "the security could not be added" with NOTHING in the
     * network log. The old mock was an arrow function, so it could not tell
     * the two apart.
     *
     * This asserts the observable consequence rather than the binding: the
     * call reached the mock at all, and no failure was rendered. Remove the
     * `.bind(supabase)` and the mock throws a TypeError, `commit` catches it,
     * and the generic failure appears -- which is exactly what a user saw.
     */
    renderIn()
    fireEvent.click(screen.getByText('Add ANT'))
    fireEvent.change(await screen.findByPlaceholderText(/Security name/), {
      target: { value: 'Anthropic, PBC' },
    })
    fireEvent.click(screen.getByText('Add ANT'))

    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1))
    expect(screen.queryByText(/could not be added/)).toBeNull()
  })

  it('sends NO price, sector or classification the user did not supply', async () => {
    renderIn()
    fireEvent.click(screen.getByText('Add ANT'))
    fireEvent.change(await screen.findByPlaceholderText(/Security name/), {
      target: { value: 'Anthropic, PBC' },
    })
    fireEvent.click(screen.getByText('Add ANT'))
    await waitFor(() => expect(rpc).toHaveBeenCalled())
    const args = rpc.mock.calls[0][1] as Record<string, unknown>
    expect(args.p_asset_type).toBeNull()
    expect(args.p_currency).toBeNull()
    expect(args.p_identity_source).toBeNull()
    expect(Object.keys(args)).not.toContain('p_sector')
    expect(Object.keys(args)).not.toContain('p_price')
  })

  it('NEVER submits the form it is mounted in', async () => {
    // Every control is type="button" for this reason. A bare <button> inside
    // a form submits it, posting an idea with no asset and losing the
    // rationale the user typed.
    const { onSubmit } = renderIn()
    fireEvent.click(screen.getByText('Add ANT'))
    fireEvent.change(await screen.findByPlaceholderText(/Security name/), {
      target: { value: 'Anthropic, PBC' },
    })
    fireEvent.click(screen.getByText('Add ANT'))
    await waitFor(() => expect(rpc).toHaveBeenCalled())
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('does not let Enter in the name field submit the form either', async () => {
    const { onSubmit } = renderIn()
    fireEvent.click(screen.getByText('Add ANT'))
    const name = await screen.findByPlaceholderText(/Security name/)
    fireEvent.change(name, { target: { value: 'Anthropic, PBC' } })
    fireEvent.keyDown(name, { key: 'Enter', code: 'Enter' })
    await waitFor(() => expect(rpc).toHaveBeenCalled())
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('refuses a name too short to be a security, before any round trip', async () => {
    renderIn()
    fireEvent.click(screen.getByText('Add ANT'))
    fireEvent.change(await screen.findByPlaceholderText(/Security name/), { target: { value: 'A' } })
    fireEvent.click(screen.getByText('Add ANT'))
    expect(await screen.findByText(/2 to 200 characters/)).toBeTruthy()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('offers the provider candidates when the seat IS entitled', async () => {
    resolveMock.mockResolvedValue({
      ok: true,
      data: [
        { symbol: 'ANT.US', name: 'Anthropic, PBC', exchangeLabel: 'NASDAQ', currency: 'USD', mic: 'XNAS' },
      ],
    })
    renderIn()
    fireEvent.click(screen.getByText('Add ANT'))
    expect(await screen.findByText('Select the security')).toBeTruthy()
    expect(screen.getByText('Anthropic, PBC')).toBeTruthy()
  })

  it('strips the venue suffix, so ANT.US and a later ANT are not two rows', async () => {
    resolveMock.mockResolvedValue({
      ok: true,
      data: [{ symbol: 'ANT.US', name: 'Anthropic, PBC', exchangeLabel: 'NASDAQ', currency: 'USD', mic: 'XNAS' }],
    })
    renderIn()
    fireEvent.click(screen.getByText('Add ANT'))
    fireEvent.click(await screen.findByText('Anthropic, PBC'))
    await waitFor(() => expect(rpc).toHaveBeenCalled())
    expect((rpc.mock.calls[0][1] as Record<string, unknown>).p_symbol).toBe('ANT')
  })

  it('falls through to the manual form when the seat is not entitled', async () => {
    // The COMMON case: the EODHD allowlist is per user. Telling that user
    // "market data is unavailable" where they asked to add a security would
    // read as a refusal of the thing they asked for.
    renderIn()
    fireEvent.click(screen.getByText('Add ANT'))
    expect(await screen.findByPlaceholderText(/Security name/)).toBeTruthy()
    expect(screen.queryByText(/not entitled|unavailable/i)).toBeNull()
  })

  it('reports the rate limit in words a person can act on', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'rate_limited', hint: '' } })
    renderIn()
    fireEvent.click(screen.getByText('Add ANT'))
    fireEvent.change(await screen.findByPlaceholderText(/Security name/), {
      target: { value: 'Anthropic, PBC' },
    })
    fireEvent.click(screen.getByText('Add ANT'))
    expect(await screen.findByText(/Ten new securities in 24 hours/)).toBeTruthy()
  })
})
