/**
 * The Overview's requirement read is org-scoped, and its CACHE has to be too.
 *
 * ── The defect class this pins ───────────────────────────────────────────
 *
 * `asset_checklist_items` is org-scoped by the server: RLS enabled, SELECT
 * policy `organization_id = current_org_id() AND
 * is_active_member_of_current_org()`. So the query sends no organisation
 * filter of its own, and a query key that omits the organisation looks
 * harmless -- right up to an org switch, when React Query serves the previous
 * organisation's rows from cache and no request is made to correct them.
 *
 * That is not hypothetical: two AI reads in this codebase resolved their org
 * server-side, cached without it, and showed a previous organisation's BYOK
 * configuration and admin flag after a switch.
 *
 * The fake database below enforces the policy the real one does -- it returns
 * only rows of the active organisation -- so a key missing the org id shows
 * up here as one organisation reading the other's requirements, exactly as it
 * would in the product.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

type Row = Record<string, unknown>

const env = vi.hoisted(() => ({
  orgId: 'org-a' as string | null,
  rows: [] as Row[],
  /* The label lives in the template, not on the checklist row, so the hook
     issues a SECOND read. Modelled separately because it is a different
     table with a different policy: template visibility follows workflow
     ownership and `is_public`, NOT `current_org_id()`. */
  templates: [] as Row[],
  reads: 0,
}))

vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const filters: Array<[string, unknown]> = []
      const ins: Array<[string, unknown[]]> = []
      const chain: Record<string, unknown> = {}
      chain.select = () => chain
      chain.eq = (col: string, val: unknown) => { filters.push([col, val]); return chain }
      chain.in = (col: string, vals: unknown[]) => { ins.push([col, vals]); return chain }
      chain.order = () => chain
      chain.then = (resolve: (v: unknown) => unknown) => {
        if (table === 'workflow_checklist_templates') {
          /* NOT org-filtered, deliberately: this table's policy does not
             scope on the organization, and pretending otherwise here would
             make the test assert a boundary the server does not enforce. */
          const data = env.templates.filter(r =>
            ins.every(([col, vals]) => vals.includes(r[col])))
          return Promise.resolve({ data, error: null }).then(resolve)
        }
        env.reads += 1
        /* The server's own policy, applied here: rows of the ACTIVE org only.
           Nothing in the query asks for this, which is the whole point. */
        const visible = env.rows.filter(r => r.organization_id === env.orgId)
        const data = visible.filter(r => filters.every(([col, val]) => r[col] === val))
        return Promise.resolve({ data, error: null }).then(resolve)
      }
      return chain
    },
  },
}))
vi.mock('../../contexts/OrganizationContext', () => ({
  useOrganization: () => ({ currentOrgId: env.orgId }),
}))

import { useAssetOpenRequirements } from '../useAssetOpenRequirements'

const requirement = (org: string, id: string, text: string): Row => ({
  organization_id: org,
  id,
  item_text: text,
  stage_id: 's-1',
  completed: false,
  due_date: null,
  assignee: null,
  asset_id: 'a-1',
  workflow_id: 'wf-1',
})

/** One client across both renders, so the cache is shared as it is in the app. */
let client: QueryClient
const wrap = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
)

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  env.orgId = 'org-a'
  env.reads = 0
  env.rows = [
    requirement('org-a', 'ci-a', 'Interview two channel partners'),
    requirement('org-b', 'ci-b', 'Read the 10-K'),
  ]
  env.templates = []
})

describe('the requirement read', () => {
  it('reads the active organisation only', async () => {
    const { result } = renderHook(() => useAssetOpenRequirements('a-1', 'wf-1'), { wrapper: wrap })
    await waitFor(() => expect(result.current.open).toHaveLength(1))
    expect(result.current.open[0].text).toBe('Interview two channel partners')
  })

  it('does not read anything before an organisation is resolved', async () => {
    /* `currentOrgId` is null for the first renders of a session. A read then
       is a read with no org context at all, and the answer it caches is the
       one the next render would serve. */
    env.orgId = null
    const { result } = renderHook(() => useAssetOpenRequirements('a-1', 'wf-1'), { wrapper: wrap })
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(env.reads).toBe(0)
    expect(result.current.all).toEqual([])
  })

  it('does not serve the previous organisation after a switch', async () => {
    const first = renderHook(() => useAssetOpenRequirements('a-1', 'wf-1'), { wrapper: wrap })
    await waitFor(() => expect(first.result.current.open).toHaveLength(1))
    expect(first.result.current.open[0].id).toBe('ci-a')

    /* The same asset, the same run, a different organisation. With the org
       absent from the key this serves `ci-a` from cache and never asks. */
    env.orgId = 'org-b'
    const second = renderHook(() => useAssetOpenRequirements('a-1', 'wf-1'), { wrapper: wrap })
    await waitFor(() => expect(second.result.current.open).toHaveLength(1))
    expect(second.result.current.open[0].id).toBe('ci-b')
    expect(env.reads).toBe(2)
  })

  it('separates what is owed from what is done', async () => {
    env.rows = [
      requirement('org-a', 'ci-a', 'Interview two channel partners'),
      { ...requirement('org-a', 'ci-c', 'Build the revenue model'), completed: true },
    ]
    const { result } = renderHook(() => useAssetOpenRequirements('a-1', 'wf-1'), { wrapper: wrap })
    await waitFor(() => expect(result.current.all).toHaveLength(2))
    expect(result.current.open.map(r => r.id)).toEqual(['ci-a'])
    expect(result.current.doneCount).toBe(1)
  })

  it('reads nothing when no run was named', async () => {
    /* The general Overview on a name with no process: the block is not
       rendered, and the hook must not fetch for want of an argument. */
    const { result } = renderHook(() => useAssetOpenRequirements('a-1', null), { wrapper: wrap })
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(env.reads).toBe(0)
  })
})

/**
 * Where the requirement's LABEL comes from.
 *
 * The defect these pin: this hook read `item_text` off the checklist row and
 * nothing else. That column is NULL on untouched rows and STAYS null on rows
 * that have been worked, so a fully labelled process rendered as "Untitled
 * requirement" on the Overview while the Work surface -- which resolves the
 * same requirement through the template -- showed its real text. Measured on
 * staging: all three of NVDA's items carry `item_text` null, and the template
 * for the outstanding one reads "Confirm the current bull / base / bear...".
 */
describe('the requirement label', () => {
  const template = (workflowId: string, stageId: string, itemId: string, text: string): Row => ({
    workflow_id: workflowId, stage_id: stageId, item_id: itemId, item_text: text,
  })

  it('prefers the template label over the row, which is null on real data', async () => {
    env.rows = [{ ...requirement('org-a', 'ci-a', 'x'), item_text: null, item_id: 'pe-targets' }]
    env.templates = [template('wf-1', 's-1', 'pe-targets', 'Confirm the current bull / base / bear')]

    const { result } = renderHook(() => useAssetOpenRequirements('a-1', 'wf-1'), { wrapper: wrap })
    await waitFor(() => expect(result.current.open).toHaveLength(1))
    expect(result.current.open[0].text).toBe('Confirm the current bull / base / bear')
  })

  it('matches on the requirement\'s OWN workflow, not the one passed in', async () => {
    /* The row's workflow is the authoritative one. On NVDA `assets.workflow_id`
       is NULL while the items carry a workflow of their own, so a template
       keyed on the asset's selected workflow resolves nothing. */
    env.rows = [{
      ...requirement('org-a', 'ci-a', 'x'),
      item_text: null, item_id: 'pe-targets', workflow_id: 'wf-owning',
    }]
    env.templates = [template('wf-owning', 's-1', 'pe-targets', 'The owning workflow label')]

    const { result } = renderHook(() => useAssetOpenRequirements('a-1', 'wf-owning'), { wrapper: wrap })
    await waitFor(() => expect(result.current.open).toHaveLength(1))
    expect(result.current.open[0].text).toBe('The owning workflow label')
  })

  it('does NOT borrow a label from another workflow that shares the item id', async () => {
    /*
     * Two workflows here share the `pe-restate` stage and item keys
     * ("Pre-earnings review" and "Pre-earnings review -- Q4 2026"). The same
     * item_id under a different workflow is not guaranteed to mean the same
     * thing, and a plausible WRONG label on a requirement someone is about to
     * act on is worse than an honest blank.
     *
     * WHAT ENFORCES THIS, stated precisely, because I got it wrong once.
     *
     * Two mechanisms, and only one of them is reachable here. The item query
     * filters `.eq('workflow_id', workflowId)`, so every row shares one
     * workflow and `workflowIds` has exactly one member; the template fetch
     * is then scoped `.in('workflow_id', workflowIds)` and a foreign
     * workflow's template is never loaded at all. The triple key
     * (workflow, stage, item) is defence in depth behind that scope -- with
     * the rows all sharing a workflow its first component is constant, so it
     * cannot be the thing this test discriminates.
     *
     * I first wrote this believing it tested the KEY, and proved otherwise:
     * dropping the workflow from the key left all nine tests green, because
     * the foreign template was never fetched for the key to match against.
     * The honest claim is the one made here -- a label is never resolved
     * from a workflow the requirements do not belong to -- and the injection
     * that falsifies it is removing the `.in` scope, not editing the key.
     */
    env.rows = [{
      ...requirement('org-a', 'ci-a', 'x'),
      item_text: null, item_id: 'pe-targets', workflow_id: 'wf-mine',
    }]
    env.templates = [template('wf-SOMEONE-ELSES', 's-1', 'pe-targets', 'A different workflow\'s wording')]

    const { result } = renderHook(() => useAssetOpenRequirements('a-1', 'wf-mine'), { wrapper: wrap })
    await waitFor(() => expect(result.current.open).toHaveLength(1))
    expect(result.current.open[0].text).toBeNull()
  })

  it('falls back to the row\'s own text when no template carries one', async () => {
    env.rows = [{ ...requirement('org-a', 'ci-a', 'Written on the row'), item_id: 'pe-targets' }]
    env.templates = []

    const { result } = renderHook(() => useAssetOpenRequirements('a-1', 'wf-1'), { wrapper: wrap })
    await waitFor(() => expect(result.current.open).toHaveLength(1))
    expect(result.current.open[0].text).toBe('Written on the row')
  })
})
