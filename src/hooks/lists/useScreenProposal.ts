/**
 * Ask ACT AI for screening criteria, through the one AI backend there is.
 *
 * ── Why a raw fetch to `ai-chat` ─────────────────────────────────────────
 *
 * Same reason `useAssetBriefing` does it: `ai-chat` already verifies the
 * caller, builds a caller-scoped client from their own session token, and
 * applies the organisation's AI configuration and cost controls. Adding a
 * second path to a model would be a second place for authorization and
 * spend to be got wrong.
 *
 * RLS posture: nothing new. The request carries the reader's own session
 * token; this file reads no table and involves no policy. The model is
 * sent the FIELD REGISTRY and the reader's sentence — never rows, never
 * proprietary values, never another organisation's data.
 *
 * ── Nothing is spent unless the reader asks ──────────────────────────────
 *
 * A mutation, not a query: it fires on submit and never on render, focus,
 * or retry. A failed proposal shows its error with the reader's own words
 * still in the box, because a silent second model call is money they did
 * not agree to spend.
 */

import { useMutation } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { screenPrompt, parseScreenReply } from '../../lib/lists/screen-ai-prompt'
import {
  validateProposal,
  type ValidatedProposal,
  type ProposalContext,
} from '../../lib/lists/screen-ai-proposal'
import type { ScreenCriteria } from '../../lib/lists/screen-types'

export interface ScreenProposalResult extends ValidatedProposal {
  /** What the model said, shown above the proposed conditions. */
  prose: string
  /** The sentence that produced this, so the reader can see what was asked. */
  request: string
}

export interface AskScreenInput {
  request: string
  criteria: ScreenCriteria | null
  /** Bumped by the caller on every criteria change; see the stale check. */
  revision: number
  organizationId: string | null
  workspaceId: string | null
}

function newRequestId(): string {
  return (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : `req-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

export function useScreenProposal() {
  return useMutation<ScreenProposalResult, Error, AskScreenInput>({
    retry: false,
    mutationFn: async (input): Promise<ScreenProposalResult> => {
      const trimmed = input.request.trim()
      if (!trimmed) throw new Error('Describe the screen you want in a sentence.')

      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error('Not signed in')

      /*
       * The id and revision are issued HERE and echoed by the model. The
       * check that matters happens below against the context captured at
       * send time, so a model that echoes the wrong one, or a reader who
       * edits the screen while it thinks, is caught rather than applied.
       */
      const requestId = newRequestId()

      const res = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/ai-chat`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({
            message: screenPrompt({
              request: trimmed,
              criteria: input.criteria,
              requestId,
              revision: input.revision,
            }),
            purpose: 'analysis',
            /* One turn. A screen request carries its own current criteria,
               so an unrelated thread would only change the answer. */
            conversationHistory: [],
          }),
        },
      )

      if (!res.ok) {
        let detail = `ACT AI could not answer (${res.status}).`
        try {
          const body = await res.json()
          if (body?.error) detail = String(body.error)
        } catch { /* a status code is not something to show a PM */ }
        throw new Error(detail)
      }

      const body = await res.json()
      const text: string = body?.response ?? body?.message ?? ''
      const parsed = parseScreenReply(String(text))

      const context: ProposalContext = {
        requestId,
        currentRevision: input.revision,
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        criteria: input.criteria,
      }

      if (!parsed.raw) {
        /*
         * Prose but no readable block. The reader still sees what the
         * model understood, and nothing is applied — which is the right
         * outcome for "it could not express this", the most common reason
         * a block is absent.
         */
        return {
          prose: parsed.prose,
          request: trimmed,
          accepted: [],
          rejected: [],
          refused: {
            reason: 'malformed',
            message: parsed.problem === 'no-block'
              ? 'ACT AI did not propose any conditions for this request.'
              : 'ACT AI’s proposed conditions could not be read.',
          },
        }
      }

      const validated = validateProposal(
        {
          /*
           * The model's echo is NOT trusted as identity. These are the
           * values this call issued; if the model echoed something else,
           * the mismatch below is the point. Organisation and workspace
           * are never taken from the model at all — a model-supplied
           * organisation id would be a caller-controlled authority claim.
           */
          requestId: parsed.raw.requestId === requestId ? requestId : String(parsed.raw.requestId ?? ''),
          basedOnRevision: typeof parsed.raw.basedOnRevision === 'number'
            ? parsed.raw.basedOnRevision
            : input.revision,
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          changes: parsed.raw.changes,
        },
        context,
      )

      return { ...validated, prose: parsed.prose, request: trimmed }
    },
  })
}
