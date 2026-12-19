/**
 * Which stages a process shows, and where their definition lives.
 *
 * Lifted out of `InvestmentTimeline`'s inline `queryFn` so the resolution
 * order can be asserted against a fake client. The component's behaviour is
 * unchanged apart from the parent fallback documented below.
 *
 * ── Three places a stage list can come from ──────────────────────────────
 *
 *   1. A run with a pinned template version -> that version's `stages` jsonb.
 *   2. Any workflow with its own `workflow_stages` rows -> those rows.
 *   3. A run with neither -> its PARENT's `workflow_stages` rows.
 *
 * ── Why (3) exists ──────────────────────────────────────────────────────
 *
 * Run creation (`WorkflowsPage`) sets `template_version_id` to
 * `activeVersion?.id || null`, and a template with no
 * `workflow_template_versions` row has no active version. All five
 * Brightwater templates are in that state: they hold their stages in
 * `workflow_stages`, not in a version. So every run branched from them gets
 * a null version AND no stage rows of its own, because run creation does not
 * write `workflow_stages` for the run either.
 *
 * Measured on staging: 7 of 12 workflows had no stages, including the one
 * NVDA's Work tab invites the reader to Resume -- on a page that at the same
 * time reports "2 of 9 requirements done this cycle". Clicking Resume landed
 * on "This process has no stages". A dead end in the middle of the
 * idea-to-recommendation lifecycle, reached on the common path.
 *
 * The parent is the authority, and the data already says so: the run's
 * `parent_workflow_id` points at it, and the run's own
 * `workflow_checklist_templates` rows are filed under the parent's
 * `stage_key` values, so those requirements already belong to these stages.
 * This reads them. It writes nothing, invents nothing, and a run that has
 * stages of its own never reaches the fallback.
 *
 * RLS posture: unchanged. Three reads on `workflows`, `workflow_stages` and
 * `workflow_template_versions`, all of which the caller could already read
 * through the identical queries this replaces. No new table, no new policy,
 * nothing widened.
 */

/** Just enough of the Supabase client to run the three reads. */
export interface StageQueryClient {
  from: (table: string) => any
}

export interface WorkflowStageRow {
  stage_key: string
  stage_label?: string | null
  stage_description?: string | null
  stage_color?: string | null
  stage_icon?: string | null
  sort_order?: number | null
  checklist?: unknown[]
  [key: string]: unknown
}

/**
 * The stages to draw for `workflowId`, or `[]` when there is nothing to draw.
 *
 * Returns `[]` rather than throwing for an archived, ended or deleted
 * workflow — the caller renders an empty rail for those on purpose.
 */
export async function loadWorkflowStages(
  client: StageQueryClient,
  workflowId: string | null | undefined,
): Promise<WorkflowStageRow[]> {
  if (!workflowId) return []

  const { data: workflow, error: workflowError } = await client
    .from('workflows')
    .select('template_version_id, parent_workflow_id, status, archived, deleted')
    .eq('id', workflowId)
    .single()

  // A workflow that is over does not get a rail, whatever its stages say.
  if (workflowError || !workflow || workflow.archived || workflow.status === 'ended' || workflow.deleted) {
    return []
  }

  if (workflow.parent_workflow_id && workflow.template_version_id) {
    const { data: templateVersion, error } = await client
      .from('workflow_template_versions')
      .select('stages')
      .eq('id', workflow.template_version_id)
      .single()

    if (error) throw error

    // The version stores a stage under different key names.
    return ((templateVersion?.stages ?? []) as any[]).map(stage => ({
      stage_key: stage.key || stage.stage_key,
      stage_label: stage.name || stage.stage_label,
      stage_description: stage.description || stage.stage_description,
      stage_color: stage.color || stage.stage_color,
      stage_icon: stage.icon || stage.stage_icon,
      sort_order: stage.order_index || stage.sort_order,
      checklist: stage.checklist || [],
    }))
  }

  const { data, error } = await client
    .from('workflow_stages')
    .select('*')
    .eq('workflow_id', workflowId)
    .order('sort_order')

  if (error) throw error
  if (data && data.length > 0) return data as WorkflowStageRow[]

  if (workflow.parent_workflow_id) {
    const { data: parentStages, error: parentError } = await client
      .from('workflow_stages')
      .select('*')
      .eq('workflow_id', workflow.parent_workflow_id)
      .order('sort_order')

    if (parentError) throw parentError
    return (parentStages ?? []) as WorkflowStageRow[]
  }

  return (data ?? []) as WorkflowStageRow[]
}
