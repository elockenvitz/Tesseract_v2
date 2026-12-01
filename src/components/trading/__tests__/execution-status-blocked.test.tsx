/**
 * The execution-status control, when the trade cannot make the transition.
 *
 * ── Why the control has to know, and not only the service ────────────────
 *
 * Gating the write alone leaves the PM pressing an option that is accepted
 * by the UI and refused by the server. That is what production did: the MSFT
 * row's dropdown offered "In Progress", the press went through, and the only
 * trace was an auto-comment asserting a status change. After the service gate
 * the press would be refused instead -- better, but still an action offered
 * and then taken away.
 *
 * So the option stays visible, states its reason in place, and is not
 * pressable. Visible rather than removed because a PM who cannot find
 * "Complete" has no way to learn why; in place rather than only as a
 * `title` because a tooltip is invisible on a phone and to anyone who does
 * not hover.
 *
 * And Cancel must stay pressable in the same menu. It is the only way out of
 * a trade that can neither start nor finish, and hiding it behind the blocked
 * option would make the gate a trap.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ExecutionStatusDropdown } from '../ExecutionStatusDropdown'
import { assessExecutionTransition } from '../../../lib/trade-book/execution-transition'
import type { ExecutionStatus } from '../../../types/trading'

/** The production MSFT row's sizing: intent recorded, shares never resolved. */
const UNSIZEABLE = {
  target_shares: null,
  delta_shares: null,
  sizing_input: '+0.5',
  asset: { symbol: 'MSFT' },
}

/** The AAPL control: a trim that resolved its sizing and completed. */
const SIZEABLE = {
  target_shares: 8138,
  delta_shares: -13563,
  sizing_input: '0.9000288731100725',
  asset: { symbol: 'AAPL' },
}

/**
 * The same adapter both call sites use, so this suite exercises the real rule
 * rather than a hand-written map that could drift from the service's.
 */
const blockedFor = (trade: typeof UNSIZEABLE | typeof SIZEABLE) => {
  const reason = (to: ExecutionStatus) => {
    const v = assessExecutionTransition(trade, to)
    return v.ok ? null : v.reason
  }
  return { in_progress: reason('in_progress'), complete: reason('complete') }
}

function setup(trade: typeof UNSIZEABLE | typeof SIZEABLE, status: ExecutionStatus) {
  const onChange = vi.fn()
  render(
    <ExecutionStatusDropdown
      status={status}
      onChange={onChange}
      blocked={blockedFor(trade)}
    />,
  )
  return { onChange, user: userEvent.setup() }
}

describe('a trade with no executable quantity, at not_started', () => {
  it('shows In Progress as blocked, with the reason on screen', async () => {
    const { user } = setup(UNSIZEABLE, 'not_started')
    await user.click(screen.getByRole('button'))

    const blocked = screen.getByTestId('execution-status-blocked-in_progress')
    expect(blocked.textContent).toContain('In Progress')
    expect(blocked.textContent).toContain('no executable share quantity')
    /* The reason names the asset and the sizing that was never resolved, so
       the PM can see the decision was not lost. */
    expect(blocked.textContent).toContain('MSFT')
    expect(blocked.textContent).toContain('"+0.5"')
  })

  it('does not offer it as a pressable option', async () => {
    const { user } = setup(UNSIZEABLE, 'not_started')
    await user.click(screen.getByRole('button'))
    expect(screen.queryByTestId('execution-status-option-in_progress')).toBeNull()
  })

  it('does not fire onChange when the blocked entry is clicked', async () => {
    const { onChange, user } = setup(UNSIZEABLE, 'not_started')
    await user.click(screen.getByRole('button'))
    await user.click(screen.getByTestId('execution-status-blocked-in_progress'))
    expect(onChange).not.toHaveBeenCalled()
  })

  /**
   * The same assertion addressed by what the reader SEES rather than by a
   * test id.
   *
   * Deliberately duplicated. Every id in this file is new, so a test that
   * finds an element by id fails on the old markup for the wrong reason --
   * "id not found" rather than "the press went through". Clicking the
   * visible label works against both versions: before the change it is a
   * pressable button and `onChange` fires; after it, it is not pressable and
   * nothing happens. That is what makes this suite able to observe its own
   * failure mode.
   */
  it('does not act on a press of the visible In Progress label', async () => {
    const { onChange, user } = setup(UNSIZEABLE, 'not_started')
    await user.click(screen.getByRole('button'))
    /* Two nodes read "In Progress" once the menu is open: the trigger, which
       shows the current status, and the menu entry. The entry is the last. */
    const labels = screen.getAllByText('In Progress')
    await user.click(labels[labels.length - 1]!)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('keeps Cancel pressable, because it is the only way out', async () => {
    const { onChange, user } = setup(UNSIZEABLE, 'not_started')
    await user.click(screen.getByRole('button'))
    await user.click(screen.getByTestId('execution-status-option-cancelled'))
    expect(onChange).toHaveBeenCalledWith('cancelled')
  })
})

describe('the stuck trade, already in_progress', () => {
  it('shows Complete as blocked and still offers Cancel', async () => {
    const { onChange, user } = setup(UNSIZEABLE, 'in_progress')
    await user.click(screen.getByRole('button'))

    expect(screen.getByTestId('execution-status-blocked-complete').textContent)
      .toContain('no executable share quantity')
    expect(screen.queryByTestId('execution-status-option-complete')).toBeNull()

    await user.click(screen.getByTestId('execution-status-option-cancelled'))
    expect(onChange).toHaveBeenCalledWith('cancelled')
  })
})

describe('a trade that states a quantity', () => {
  it('offers In Progress normally', async () => {
    const { onChange, user } = setup(SIZEABLE, 'not_started')
    await user.click(screen.getByRole('button'))

    expect(screen.queryByTestId('execution-status-blocked-in_progress')).toBeNull()
    await user.click(screen.getByTestId('execution-status-option-in_progress'))
    expect(onChange).toHaveBeenCalledWith('in_progress')
  })

  it('offers Complete normally once it is in progress', async () => {
    const { onChange, user } = setup(SIZEABLE, 'in_progress')
    await user.click(screen.getByRole('button'))
    await user.click(screen.getByTestId('execution-status-option-complete'))
    expect(onChange).toHaveBeenCalledWith('complete')
  })
})

describe('with no blocked map at all', () => {
  it('behaves exactly as before, so every other caller is unaffected', async () => {
    const onChange = vi.fn()
    render(<ExecutionStatusDropdown status="not_started" onChange={onChange} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button'))
    await user.click(screen.getByTestId('execution-status-option-in_progress'))
    expect(onChange).toHaveBeenCalledWith('in_progress')
  })
})
