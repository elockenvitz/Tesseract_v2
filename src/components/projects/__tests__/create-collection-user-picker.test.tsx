/**
 * The people filter in the collection modal, which has never worked.
 *
 * ── What was wrong ───────────────────────────────────────────────────────
 *
 * The query asked for `profiles`. That relation does not exist in this
 * database and never has -- it is the Supabase starter-template convention,
 * so the query was boilerplate nobody adapted. PostgREST answers a missing
 * relation with 404 / PGRST205, `throw error` sent the query to its error
 * state, and the list fell through to "No users found".
 *
 * Which is why it stayed invisible: a BROKEN query and an EMPTY organization
 * rendered identically. There was no state in which this looked wrong.
 *
 * ── What these tests assert ──────────────────────────────────────────────
 *
 * The table actually asked for, and the three fallback states telling each
 * other apart. Not the source text: the mock records what the component
 * requests at runtime, so renaming a variable cannot make these pass while
 * the query stays broken.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

/** Every table the component asks for, in order. */
const asked: string[] = []

const behaviour = vi.hoisted(() => ({
  /** 'ok' | 'missing-relation' | 'pending' */
  mode: 'ok' as 'ok' | 'missing-relation' | 'pending',
  rows: [] as Array<{ id: string; full_name: string | null; email: string }>,
}))

vi.mock('../../../lib/supabase', () => {
  const chain = (table: string) => {
    const result = () => {
      if (behaviour.mode === 'pending') return new Promise(() => {})
      if (behaviour.mode === 'missing-relation') {
        // The real PostgREST answer for a relation that does not exist.
        return Promise.resolve({
          data: null,
          error: {
            code: 'PGRST205',
            message: `Could not find the table 'public.${table}' in the schema cache`,
          },
        })
      }
      return Promise.resolve({ data: behaviour.rows, error: null })
    }
    const self: Record<string, unknown> = {}
    for (const m of ['select', 'order', 'eq', 'in', 'neq', 'limit']) {
      self[m] = () => self
    }
    self.then = (...args: unknown[]) =>
      (result() as Promise<unknown>).then(...(args as []))
    return self
  }
  return {
    supabase: {
      from: (table: string) => {
        asked.push(table)
        return chain(table)
      },
      /*
       * The modal pulls in useAuth transitively, which calls
       * supabase.auth.getSession().then(...).finally(...) on mount. Without
       * these the first render throws inside a passive effect and all six
       * tests fail on a stack trace that says nothing about the people
       * filter. Signed out is enough: nothing under test reads the session.
       */
      auth: {
        getSession: () =>
          Promise.resolve({ data: { session: null }, error: null }),
        getUser: () =>
          Promise.resolve({ data: { user: null }, error: null }),
        onAuthStateChange: () => ({
          data: { subscription: { unsubscribe: () => {} } },
        }),
      },
    },
  }
})

const { CreateCollectionModal } = await import('../CreateCollectionModal')

function renderModal() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <CreateCollectionModal isOpen onClose={() => {}} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  asked.length = 0
  behaviour.mode = 'ok'
  behaviour.rows = []
})

describe('which table the people filter reads', () => {
  it('asks for `users`, and NEVER for `profiles`', async () => {
    behaviour.rows = [
      { id: 'u1', full_name: 'Ada Lovelace', email: 'ada@example.com' },
    ]
    renderModal()
    await screen.findByText('Ada Lovelace')

    expect(asked).toContain('users')
    // The whole defect. `profiles` does not exist in this database.
    expect(asked).not.toContain('profiles')
  })

  it('renders a member by full name, falling back to email', async () => {
    behaviour.rows = [
      { id: 'u1', full_name: 'Ada Lovelace', email: 'ada@example.com' },
      { id: 'u2', full_name: null, email: 'grace@example.com' },
    ]
    renderModal()

    expect(await screen.findByText('Ada Lovelace')).toBeTruthy()
    expect(await screen.findByText('grace@example.com')).toBeTruthy()
  })
})

describe('the three states, which used to be one', () => {
  it('says it is LOADING while the query is in flight', async () => {
    behaviour.mode = 'pending'
    renderModal()
    expect(await screen.findByText(/Loading team members/i)).toBeTruthy()
  })

  it('says it FAILED when the relation is missing, not "no users"', async () => {
    behaviour.mode = 'missing-relation'
    renderModal()

    expect(await screen.findByText(/Could not load team members/i)).toBeTruthy()
    // The old behaviour, which is what hid this for the life of the feature.
    expect(screen.queryByText(/No other team members/i)).toBeNull()
  })

  it('says the ORG IS EMPTY when the query succeeds with no rows', async () => {
    behaviour.rows = []
    renderModal()

    expect(await screen.findByText(/No other team members/i)).toBeTruthy()
    expect(screen.queryByText(/Could not load/i)).toBeNull()
  })

  it('PROVES failure and emptiness are now distinguishable', async () => {
    // Guards the actual regression: if the error branch is ever collapsed
    // back into the empty branch, these two messages become one and this
    // fails. Asserting them separately above is not enough -- a single
    // message containing both substrings would satisfy both tests.
    behaviour.mode = 'missing-relation'
    const failed = renderModal()
    const failureText = (await screen.findByText(/Could not load team members/i))
      .textContent
    failed.unmount()

    behaviour.mode = 'ok'
    behaviour.rows = []
    renderModal()
    const emptyText = (await screen.findByText(/No other team members/i))
      .textContent

    expect(failureText).not.toBe(emptyText)
  })
})
