/**
 * Where a process finds its stages.
 *
 * Driven through a fake client rather than a mocked `useQuery`, because the
 * defect was in the resolution order itself: a run with a null
 * `template_version_id` and no `workflow_stages` rows of its own resolved to
 * NOTHING, so "This process has no stages" was the answer for 7 of 12
 * workflows on staging -- including the one NVDA's Work tab tells the reader
 * to Resume while reporting "2 of 9 requirements done this cycle".
 *
 * The fake records which tables were read, so a test can assert that the
 * parent was consulted and not merely that some rows came back.
 */
import { describe, it, expect } from 'vitest'
import { loadWorkflowStages } from '../workflow-stages'

type Row = Record<string, unknown>

/**
 * A client over a fixed set of tables.
 *
 * `workflow_stages` is keyed by workflow id so a run and its parent can hold
 * different rows -- which is the whole subject here.
 */
function fakeClient(opts: {
  workflow: Row | null
  workflowError?: boolean
  stagesByWorkflow?: Record<string, Row[]>
  versionStages?: unknown[]
}) {
  const reads: string[] = []

  const makeStages = () => {
    let wanted: string | null = null
    const api: any = {
      select: () => api,
      order: () => Promise.resolve({
        data: opts.stagesByWorkflow?.[wanted ?? ''] ?? [],
        error: null,
      }),
      eq: (_col: string, value: string) => { wanted = value; reads.push(`workflow_stages:${value}`); return api },
    }
    return api
  }

  const client = {
    from: (table: string) => {
      if (table === 'workflows') {
        const api: any = {
          select: () => api,
          eq: () => api,
          single: () => Promise.resolve({
            data: opts.workflow,
            error: opts.workflowError ? { message: 'denied' } : null,
          }),
        }
        reads.push('workflows')
        return api
      }
      if (table === 'workflow_template_versions') {
        const api: any = {
          select: () => api,
          eq: () => api,
          single: () => Promise.resolve({ data: { stages: opts.versionStages ?? [] }, error: null }),
        }
        reads.push('workflow_template_versions')
        return api
      }
      if (table === 'workflow_stages') return makeStages()
      throw new Error(`unexpected table ${table}`)
    },
  }

  return { client, reads }
}

/* The shape staging actually holds: a live run, parented, no pinned version. */
const RUN = {
  template_version_id: null,
  parent_workflow_id: 'wf-template',
  status: 'active',
  archived: false,
  deleted: false,
}

const PARENT_STAGES = [
  { stage_key: 'pe-restate', stage_label: 'Restate the case', sort_order: 0 },
  { stage_key: 'pe-expectations', stage_label: 'Set expectations', sort_order: 1 },
  { stage_key: 'pe-after', stage_label: 'Read the print', sort_order: 2 },
]

describe('a run with no stages of its own', () => {
  it('shows the stages its parent template defines', async () => {
    const { client } = fakeClient({
      workflow: RUN,
      stagesByWorkflow: { 'wf-run': [], 'wf-template': PARENT_STAGES },
    })
    const stages = await loadWorkflowStages(client, 'wf-run')
    expect(stages.map(s => s.stage_key))
      .toEqual(['pe-restate', 'pe-expectations', 'pe-after'])
  })

  it('reads the parent, not a second copy of its own empty list', async () => {
    const { client, reads } = fakeClient({
      workflow: RUN,
      stagesByWorkflow: { 'wf-run': [], 'wf-template': PARENT_STAGES },
    })
    await loadWorkflowStages(client, 'wf-run')
    expect(reads).toContain('workflow_stages:wf-run')
    expect(reads).toContain('workflow_stages:wf-template')
  })

  it('still returns nothing when the parent has no stages either', async () => {
    const { client } = fakeClient({
      workflow: RUN,
      stagesByWorkflow: { 'wf-run': [], 'wf-template': [] },
    })
    expect(await loadWorkflowStages(client, 'wf-run')).toEqual([])
  })
})

describe('the orders that already worked, unchanged', () => {
  it('prefers the run\'s own stages over the parent\'s', async () => {
    const own = [{ stage_key: 'own-1', stage_label: 'Its own stage', sort_order: 0 }]
    const { client, reads } = fakeClient({
      workflow: RUN,
      stagesByWorkflow: { 'wf-run': own, 'wf-template': PARENT_STAGES },
    })
    const stages = await loadWorkflowStages(client, 'wf-run')
    expect(stages.map(s => s.stage_key)).toEqual(['own-1'])
    expect(reads).not.toContain('workflow_stages:wf-template')
  })

  it('prefers a pinned template version over any stage rows', async () => {
    const { client, reads } = fakeClient({
      workflow: { ...RUN, template_version_id: 'v-7' },
      stagesByWorkflow: { 'wf-run': [], 'wf-template': PARENT_STAGES },
      versionStages: [{ key: 'v-restate', name: 'Restate the case', order_index: 0 }],
    })
    const stages = await loadWorkflowStages(client, 'wf-run')
    expect(stages.map(s => s.stage_key)).toEqual(['v-restate'])
    expect(stages[0].stage_label).toBe('Restate the case')
    expect(reads).toContain('workflow_template_versions')
    expect(reads).not.toContain('workflow_stages:wf-template')
  })

  it('draws no rail for a workflow that is over', async () => {
    for (const over of [{ archived: true }, { deleted: true }, { status: 'ended' }]) {
      const { client } = fakeClient({
        workflow: { ...RUN, ...over },
        stagesByWorkflow: { 'wf-run': [], 'wf-template': PARENT_STAGES },
      })
      expect(await loadWorkflowStages(client, 'wf-run')).toEqual([])
    }
  })

  it('draws no rail when the workflow cannot be read', async () => {
    const { client } = fakeClient({ workflow: null, workflowError: true })
    expect(await loadWorkflowStages(client, 'wf-run')).toEqual([])
  })

  it('asks for nothing at all without a workflow id', async () => {
    const { client, reads } = fakeClient({ workflow: RUN })
    expect(await loadWorkflowStages(client, null)).toEqual([])
    expect(reads).toEqual([])
  })

  /*
   * A template is not a run: it has no parent, so an empty stage list is the
   * honest answer and the fallback must not fire.
   */
  it('does not look for a parent that a template does not have', async () => {
    const { client, reads } = fakeClient({
      workflow: { ...RUN, parent_workflow_id: null },
      stagesByWorkflow: { 'wf-template': [] },
    })
    expect(await loadWorkflowStages(client, 'wf-template')).toEqual([])
    expect(reads.filter(r => r.startsWith('workflow_stages:'))).toEqual(['workflow_stages:wf-template'])
  })
})
