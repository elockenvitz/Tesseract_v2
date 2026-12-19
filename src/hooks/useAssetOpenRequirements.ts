/**
 * The requirements of one process run on one asset, for a surface that is not
 * the Work surface.
 *
 * ── Why this is a new key rather than a shared one ───────────────────────
 *
 * `InvestmentTimeline` owns `['asset-workflow-checklist', assetId,
 * workflowId]` and selects `*` plus a completed-by join, because it renders
 * and edits every item. `useAssetProcessSummary` subscribes to that key with
 * `queryFn: skipToken` precisely so it cannot become a second fetcher on it --
 * the hazard that module documents at length.
 *
 * The Overview needs the same rows with none of that: it is never mounted at
 * the same time as the Work surface (the asset page renders one mode at a
 * time), so a narrow projection under its own key duplicates no in-flight
 * request and cannot hand the Work surface a shape it did not ask for.
 *
 * ── Permission scope ─────────────────────────────────────────────────────
 *
 * RLS posture, verified against the live database rather than the migrations:
 * `asset_checklist_items` has RLS enabled with policies TO `authenticated`
 * only, and its SELECT policy is `organization_id = current_org_id() AND
 * is_active_member_of_current_org()`. So this read is both caller-scoped and
 * org-scoped by the server, and nothing here widens it: no RPC, no definer,
 * no service role, the reader's own client.
 *
 * Because the rows are org-scoped SERVER-side, `currentOrgId` leads the query
 * key. A key without it caches one organization's requirements and serves
 * them after an org switch -- the same defect that had the AI pane showing a
 * previous organization's BYOK configuration.
 *
 * ── The second read: workflow_checklist_templates ────────────────────────
 *
 * This hook also reads `workflow_checklist_templates`, because the
 * requirement LABEL lives there and not on the checklist row.
 *
 * RLS posture, verified on the live database rather than from the
 * migrations: RLS is ENABLED. Its SELECT policy ("Users can read workflow
 * checklist templates") admits a row when the owning workflow
 * `is_public = true`, or was created by the caller, or the caller holds a
 * `workflow_collaborations` row for it.
 *
 * Two things that posture is NOT, stated plainly rather than assumed:
 *   - it is NOT org-scoped. Visibility follows workflow ownership and the
 *     `is_public` flag, not `current_org_id()`, unlike the checklist rows
 *     above.
 *   - the policy carries NO role restriction, so it applies to `public`,
 *     which includes `anon`.
 *
 * Neither is introduced here and neither is widened here. The Work surface
 * already issues this same read against this same table
 * (components/asset/work/useProcessReport.ts), so this adds no exposure path
 * that the asset page did not already have -- it stops the Overview being
 * the one surface that declined to resolve a label it was entitled to read.
 * Both observations are recorded in the backlog as pre-existing.
 */

import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { supabase } from '../lib/supabase'
import { useOrganization } from '../contexts/OrganizationContext'

export interface OpenRequirement {
  id: string
  /** `item_text`. May be absent on a row created from a template edit. */
  text: string | null
  stageId: string | null
  completed: boolean
  dueDate: string | null
  assigneeName: string | null
}

export interface AssetRequirements {
  /** Every requirement on the run, in the order the process defines. */
  all: OpenRequirement[]
  /** The ones still owed. */
  open: OpenRequirement[]
  doneCount: number
  isLoading: boolean
}

const EMPTY: AssetRequirements = { all: [], open: [], doneCount: 0, isLoading: false }

const personName = (u: { first_name?: string | null; last_name?: string | null; email?: string | null } | null): string | null =>
  u ? ([u.first_name, u.last_name].filter(Boolean).join(' ').trim() || u.email || null) : null

export function useAssetOpenRequirements(
  assetId: string | null | undefined,
  workflowId: string | null | undefined,
  enabled = true,
): AssetRequirements {
  const { currentOrgId } = useOrganization()
  const on = enabled && !!assetId && !!workflowId && !!currentOrgId

  const { data, isLoading } = useQuery({
    queryKey: ['asset-open-requirements', currentOrgId, assetId, workflowId],
    queryFn: async (): Promise<OpenRequirement[]> => {
      const { data: rows, error } = await supabase
        .from('asset_checklist_items')
        .select(`
          id, item_text, stage_id, item_id, workflow_id, completed, due_date,
          assignee:users!asset_checklist_items_assignee_id_fkey(id, email, first_name, last_name)
        `)
        .eq('asset_id', assetId!)
        .eq('workflow_id', workflowId!)
        .order('sort_order', { ascending: true })
      if (error) throw error
      /* Named at the boundary: an untyped Supabase select infers `never[]`
         for the row here, as most queries in this app do. */
      const items = ((rows ?? []) as unknown as Array<{
        id: string; item_text: string | null; stage_id: string | null
        item_id: string | null; workflow_id: string | null
        completed: boolean | null; due_date: string | null
        assignee: { first_name?: string | null; last_name?: string | null; email?: string | null } | null
      }>)

      /*
       * The label lives in the TEMPLATE, not on the row.
       *
       * `asset_checklist_items.item_text` is NULL on untouched rows and STAYS
       * null on rows that have been worked, so reading it alone renders a
       * fully labelled process as "Untitled requirement". Measured on
       * staging: all three of NVDA's items have `item_text` null, while the
       * template carries "Confirm the current bull / base / bear are still
       * the published ..." for the outstanding one. The Work surface already
       * resolves this correctly through the template spine
       * (components/asset/work/useProcessReport.ts); only this narrow
       * Overview projection skipped it, so the SAME requirement read as
       * named in one place and unnamed in the other.
       *
       * Keyed on the COMPLETE authoritative identity -- the requirement's own
       * (workflow_id, stage_id, item_id) -- taken from the row rather than
       * from the asset's currently selected workflow. A requirement belongs
       * to the workflow that created it, and that association is what
       * determines its template; the two are not guaranteed to agree, and on
       * NVDA they do not (`assets.workflow_id` is NULL while the items carry
       * a workflow of their own).
       *
       * Deliberately NOT keyed on item_id alone. Two workflows here share the
       * `pe-restate` stage and item keys -- "Pre-earnings review" and
       * "Pre-earnings review -- Q4 2026" -- and the same item_id under a
       * different workflow is not guaranteed to mean the same thing.
       * Resolving across them would swap an honest blank for a plausible
       * WRONG label on a requirement someone is about to act on.
       */
      const workflowIds = [...new Set(items.map(i => i.workflow_id).filter(Boolean))] as string[]
      const templateText = new Map<string, string>()
      if (workflowIds.length > 0) {
        const { data: tmpl, error: tmplErr } = await supabase
          .from('workflow_checklist_templates')
          .select('workflow_id, stage_id, item_id, item_text')
          .in('workflow_id', workflowIds)
        if (tmplErr) throw tmplErr
        for (const t of (tmpl ?? []) as unknown as Array<{
          workflow_id: string | null; stage_id: string | null
          item_id: string | null; item_text: string | null
        }>) {
          if (!t.item_text) continue
          templateText.set(`${t.workflow_id}\u0000${t.stage_id}\u0000${t.item_id}`, t.item_text)
        }
      }

      return items.map(r => ({
        id: r.id,
        /* Template label first; the row's own is null on real data. Matches
           the precedence the Work surface already uses, so one requirement
           cannot read differently on two surfaces. */
        text: templateText.get(`${r.workflow_id}\u0000${r.stage_id}\u0000${r.item_id}`)
          ?? r.item_text
          ?? null,
        stageId: r.stage_id ?? null,
        completed: r.completed === true,
        dueDate: r.due_date ?? null,
        assigneeName: personName(r.assignee ?? null),
      }))
    },
    enabled: on,
    staleTime: 30_000,
  })

  return useMemo(() => {
    if (!on) return EMPTY
    const all = data ?? []
    const open = all.filter(r => !r.completed)
    return { all, open, doneCount: all.length - open.length, isLoading }
  }, [on, data, isLoading])
}
