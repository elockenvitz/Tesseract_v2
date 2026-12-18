/**
 * The screen a process with no stages puts you on, and the way off it.
 *
 * ── Why this exists ─────────────────────────────────────────────────────
 *
 * Found by clicking Resume on NVDA's Work tab, signed in against staging.
 * The entire rendered surface was one card reading "This process has no
 * stages — Pick another process above, or add stages to this one." There
 * was nothing above it. The early return that draws the card was returning
 * before `headerSlot`, and `headerSlot` is what holds BOTH the return to
 * the work overview and the process switcher that the card's own sentence
 * tells the reader to use. The exit was being withheld on the one screen
 * that has no other.
 *
 * This is not a corner case. The branch is reached whenever a workflow has
 * no `workflow_stages` rows, which on staging is 7 of 12 workflows.
 *
 * ── What is asserted ────────────────────────────────────────────────────
 *
 * That the empty state renders its header slot. Asserted through the
 * rendered DOM rather than against the source text, because the defect was
 * precisely that a branch did not render something the source plainly
 * mentioned a few lines away.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

/*
 * `useQuery` is mocked rather than the Supabase client beneath it. The
 * branch under test turns on one fact — the stage list came back empty —
 * and routing that fact through a fake transport would test the fake.
 */
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: [], isLoading: false, error: null }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), setQueryData: vi.fn(), getQueryData: vi.fn() }),
}))
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'me' } }) }))
vi.mock('../../../contexts/OrganizationContext', () => ({
  useOrganization: () => ({ currentOrganization: { id: 'org-1' } }),
}))
vi.mock('../../../lib/supabase', () => ({ supabase: { from: () => ({}) } }))
vi.mock('../../common/toast-context', () => ({ useToastOptional: () => null }))

import { InvestmentTimeline } from '../../ui/InvestmentTimeline'

const renderEmptyProcess = (over: Record<string, unknown> = {}) =>
  render(
    <InvestmentTimeline
      currentStage="pe-restate"
      onStageChange={vi.fn()}
      onStageClick={vi.fn()}
      assetId="asset-1"
      assetSymbol="NVDA"
      /* Truthy, so this is the "process exists, stages do not" branch and
         not the "no process at all" one. */
      workflowId="wf-1"
      headerSlot={<button data-testid="back-to-work-overview">All work</button>}
      headerActions={<button data-testid="work-actions-trigger">Process actions</button>}
      {...over}
    />,
  )

describe('a process whose stages are missing', () => {
  beforeEach(() => vi.clearAllMocks())

  it('still says the stages are missing', () => {
    renderEmptyProcess()
    /* The phrase appears in the heading and again in the body copy, so
       this pins the heading specifically. */
    expect(
      screen.getByRole('heading', { name: /this process has no stages/i }),
    ).toBeInTheDocument()
  })

  it('keeps the way back to the work overview on screen', () => {
    renderEmptyProcess()
    expect(
      screen.queryByTestId('back-to-work-overview'),
      'the empty state is a dead end without the return to the work overview',
    ).toBeInTheDocument()
  })

  it('keeps the process switcher its own message tells the reader to use', () => {
    renderEmptyProcess()
    /* The card says "Pick another process above". `headerSlot` is what
       holds the switcher, so the sentence is only true while it renders. */
    const copy = screen.getByText(/Pick another process above/i)
    expect(copy).toBeInTheDocument()
    expect(
      screen.queryByTestId('back-to-work-overview'),
      'the card names a control above it, so something must be above it',
    ).toBeInTheDocument()
  })

  it('keeps the process actions menu reachable', () => {
    renderEmptyProcess()
    expect(screen.queryByTestId('work-actions-trigger')).toBeInTheDocument()
  })
})
