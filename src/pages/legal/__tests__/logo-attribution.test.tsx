import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { LegalPageShell } from '../LegalPageShell'

/**
 * The logo provider's free plan requires a link back, and is specific about
 * placement: a public page, reachable without signing in, on production.
 * Every surface that actually shows a logo is behind auth, so the obligation
 * lives on these legal pages and nowhere else.
 *
 * This is a licensing obligation, not a design choice. If it silently stops
 * rendering, the product is using the logos outside the terms that make them
 * free -- and nothing in the UI would show it.
 */
describe('the required logo attribution', () => {
  it('appears on a public legal page', () => {
    render(<LegalPageShell><p>Terms</p></LegalPageShell>)
    const link = screen.getByTestId('logo-attribution')
    expect(link).toBeInTheDocument()
    expect(link).toHaveTextContent(/logo\.dev/i)
  })

  it('links to the provider', () => {
    render(<LegalPageShell><p>Terms</p></LegalPageShell>)
    expect(screen.getByTestId('logo-attribution')).toHaveAttribute('href', 'https://logo.dev')
  })

  it('renders even when no logo is on the page', () => {
    /* The obligation is project-level. Gating it on logos being visible
       would drop it exactly when a build ships images with an empty
       manifest. */
    render(<LegalPageShell><p>No logos here at all</p></LegalPageShell>)
    expect(screen.getByTestId('logo-attribution')).toBeInTheDocument()
  })
})
