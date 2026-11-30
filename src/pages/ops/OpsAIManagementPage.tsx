/**
 * OpsAIManagementPage — platform-funded ACT AI: provider status,
 * global switch, and per-organization entitlement.
 *
 * This page is the ONLY way to grant an organization access to the
 * platform's Anthropic credential. It is deliberately separate from
 * OpsAIUsagePage, which reports what was spent: this one decides who
 * may spend.
 *
 * ─── What this page cannot do, by construction ──────────────────────
 *
 * It cannot display the credential, because the credential is not in
 * the database. It is an edge function secret (ANTHROPIC_API_KEY) set
 * with `supabase secrets set`, and nothing in the browser, the API or
 * this component can read it. The only credential facts here are
 * timestamps: when it was last rotated, and when a platform-funded
 * call last succeeded.
 *
 * That distinction matters for reading the status tile. "Configured"
 * on this page means the platform row says AI is on and a model is
 * chosen. It does NOT mean a working key is deployed -- the only
 * honest evidence of that is `credential_last_success_at`, which the
 * edge function stamps after a real call, so the tile reports the two
 * facts separately rather than merging them into one green light.
 *
 * ─── Why every write is an RPC ──────────────────────────────────────
 *
 * organization_ai_entitlements has RLS enabled with SELECT-only
 * policies and no write grant, so these tables cannot be written from
 * the browser at all. Each mutation below calls a SECURITY DEFINER
 * function that re-checks is_platform_admin() server-side and writes
 * an audit_events row. OpsGuard gating this route is a convenience
 * for the operator, not the security boundary -- a user who reached
 * this component without being a platform admin would still be
 * refused by the database.
 */

import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Sparkles, Shield, KeyRound, Loader2, AlertCircle, CheckCircle2,
  Building2, RefreshCw, Power,
} from 'lucide-react'
import { clsx } from 'clsx'
import { supabase } from '../../lib/supabase'

type PlatformConfig = {
  id: string
  platform_ai_enabled: boolean | null
  platform_provider: string | null
  platform_model: string | null
  platform_model_allowlist: string[] | null
  allow_byok: boolean | null
  default_org_monthly_budget_usd: number | null
  max_tokens_per_request: number | null
  credential_rotated_at: string | null
  credential_last_success_at: string | null
  updated_at: string | null
}

type OrgEntitlement = {
  organization_id: string
  organization_name: string | null
  platform_ai_enabled: boolean
  monthly_budget_usd: number | null
  monthly_request_limit: number | null
  activated_at: string | null
  notes: string | null
  reserved_usd: number | null
  actual_usd: number | null
  request_count: number | null
  unsettled_count: number | null
  member_count: number | null
}

/**
 * The generated Supabase types are produced from the LIVE database,
 * and these four functions do not exist there until the migration is
 * applied, so `supabase.rpc('ops_...', args)` types its argument as
 * `undefined` and refuses every call site.
 *
 * A local signature rather than `as any`: the call sites below stay
 * type-checked against something, and when the migration lands and
 * types are regenerated this binding can be deleted in one edit
 * instead of hunting five casts.
 */
type OpsRpc = <T>(
  fn: string,
  args?: Record<string, unknown>,
) => Promise<{ data: T | null; error: { message: string } | null }>

const opsRpc = supabase.rpc.bind(supabase) as unknown as OpsRpc

function fmtUsd(n: number | null | undefined): string {
  const v = Number(n ?? 0)
  if (v === 0) return '$0.00'
  if (v < 0.01) return '< $0.01'
  return `$${v.toFixed(2)}`
}

function fmtDate(s: string | null): string {
  if (!s) return 'never'
  return new Date(s).toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
}

export function OpsAIManagementPage() {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<string | null>(null)
  const [draftBudget, setDraftBudget] = useState('')
  const [draftRequests, setDraftRequests] = useState('')
  const [draftNotes, setDraftNotes] = useState('')
  const [actionError, setActionError] = useState<string | null>(null)

  const { data: config, isLoading: configLoading } = useQuery<PlatformConfig | null>({
    queryKey: ['ops-platform-ai-config'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('platform_ai_config')
        .select('*')
        .maybeSingle()
      if (error) throw error
      return data
    },
  })

  const { data: orgs = [], isLoading: orgsLoading } = useQuery<OrgEntitlement[]>({
    queryKey: ['ops-org-ai-entitlements'],
    queryFn: async () => {
      const { data, error } = await opsRpc<OrgEntitlement[]>('ops_list_org_ai_entitlements')
      if (error) throw error
      return data || []
    },
  })

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['ops-org-ai-entitlements'] })
    queryClient.invalidateQueries({ queryKey: ['ops-platform-ai-config'] })
  }

  const setConfigM = useMutation({
    mutationFn: async (args: {
      p_platform_ai_enabled?: boolean
      p_platform_model?: string
      p_default_org_monthly_budget_usd?: number
    }) => {
      const { error } = await opsRpc('ops_set_platform_ai_config', args)
      if (error) throw error
    },
    onSuccess: () => { setActionError(null); invalidate() },
    onError: (e: Error) => setActionError(e.message),
  })

  const setEntitlementM = useMutation({
    mutationFn: async (args: {
      p_org_id: string
      p_enabled: boolean
      p_monthly_budget_usd?: number | null
      p_monthly_request_limit?: number | null
      p_notes?: string | null
    }) => {
      const { error } = await opsRpc('ops_set_org_ai_entitlement', args)
      if (error) throw error
    },
    onSuccess: () => { setActionError(null); setEditing(null); invalidate() },
    onError: (e: Error) => setActionError(e.message),
  })

  const rotateM = useMutation({
    mutationFn: async () => {
      const { error } = await opsRpc('ops_record_ai_credential_rotation')
      if (error) throw error
    },
    onSuccess: () => { setActionError(null); invalidate() },
    onError: (e: Error) => setActionError(e.message),
  })

  const globalOn = config?.platform_ai_enabled === true
  const activeCount = orgs.filter(o => o.platform_ai_enabled).length
  const totalSpend = orgs.reduce((s, o) => s + Number(o.actual_usd ?? 0), 0)
  const leaked = orgs.reduce((s, o) => s + Number(o.unsettled_count ?? 0), 0)

  if (configLoading) {
    return (
      <div className="p-6 flex justify-center">
        <Loader2 className="w-5 h-5 animate-spin text-gray-400" />
      </div>
    )
  }

  return (
    <div className="p-4 md:p-6 max-w-5xl space-y-8">
      <div>
        <h1 className="text-xl font-bold text-gray-900 dark:text-white">AI Management</h1>
        <p className="text-sm text-gray-500 mt-1 dark:text-gray-400">
          Platform-funded ACT AI: provider status, the global switch, and which
          organizations may use the platform credential
        </p>
      </div>

      {actionError && (
        <div className="flex items-start gap-2 p-3 rounded-lg bg-red-50 border border-red-200 dark:bg-red-950/40 dark:border-red-900">
          <AlertCircle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
          <p className="text-sm text-red-700 dark:text-red-300">{actionError}</p>
        </div>
      )}

      {/* ── Provider status ───────────────────────────────────── */}
      <section>
        <div className="flex items-center gap-2 mb-4">
          <KeyRound className="w-5 h-5 text-indigo-600" />
          <h2 className="text-base font-semibold text-gray-900 dark:text-white">Platform provider</h2>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
          <div className="border border-gray-200 rounded-lg p-3 dark:border-gray-700">
            <p className="text-xs text-gray-500 dark:text-gray-400">Provider</p>
            <p className="text-sm font-semibold text-gray-900 mt-1 dark:text-white">
              {config?.platform_provider || 'anthropic'}
            </p>
          </div>
          <div className="border border-gray-200 rounded-lg p-3 dark:border-gray-700">
            <p className="text-xs text-gray-500 dark:text-gray-400">Active organizations</p>
            <p className="text-sm font-semibold text-gray-900 mt-1 dark:text-white">
              {activeCount} of {orgs.length}
            </p>
          </div>
          <div className="border border-gray-200 rounded-lg p-3 dark:border-gray-700">
            <p className="text-xs text-gray-500 dark:text-gray-400">Spend this month</p>
            <p className="text-sm font-semibold text-gray-900 mt-1 dark:text-white">{fmtUsd(totalSpend)}</p>
          </div>
          <div className="border border-gray-200 rounded-lg p-3 dark:border-gray-700">
            {/*
              Surfaced rather than hidden. A reservation is released when a
              request settles; one that never settles (a crash, an aborted
              stream) stays committed and quietly shrinks that org's budget
              until the month rolls. A number climbing here is the signal
              that settlement is failing, and there is no other symptom.
            */}
            <p className="text-xs text-gray-500 dark:text-gray-400">Unsettled requests</p>
            <p className={clsx(
              'text-sm font-semibold mt-1',
              leaked > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-white',
            )}>{leaked}</p>
          </div>
        </div>

        {/* Credential status. Two facts, deliberately not merged. */}
        <div className="border border-gray-200 rounded-lg p-4 space-y-3 dark:border-gray-700">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-gray-900 dark:text-white">Credential</p>
              <p className="text-xs text-gray-500 mt-1 dark:text-gray-400">
                The API key is an edge function secret. It is never stored in the
                database and cannot be displayed here. Rotate it with{' '}
                <code className="px-1 rounded bg-gray-100 dark:bg-gray-800">supabase secrets set</code>,
                then record the rotation below.
              </p>
            </div>
            <button
              onClick={() => rotateM.mutate()}
              disabled={rotateM.isPending}
              className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800"
            >
              {rotateM.isPending
                ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                : <RefreshCw className="w-3.5 h-3.5" />}
              Record rotation
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3 pt-2 border-t border-gray-100 dark:border-gray-800">
            <div>
              <p className="text-xs text-gray-500 dark:text-gray-400">Last rotated</p>
              <p className="text-sm text-gray-900 mt-0.5 dark:text-white">{fmtDate(config?.credential_rotated_at ?? null)}</p>
            </div>
            <div>
              <p className="text-xs text-gray-500 dark:text-gray-400">Last successful call</p>
              <p className="text-sm text-gray-900 mt-0.5 dark:text-white">{fmtDate(config?.credential_last_success_at ?? null)}</p>
              {!config?.credential_last_success_at && (
                <p className="text-xs text-amber-600 mt-0.5 dark:text-amber-400">
                  No platform-funded call has succeeded yet, so a working key is unproven
                </p>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ── Global switch + model ─────────────────────────────── */}
      <section>
        <div className="flex items-center gap-2 mb-4">
          <Power className="w-5 h-5 text-indigo-600" />
          <h2 className="text-base font-semibold text-gray-900 dark:text-white">Global switch</h2>
        </div>

        <div className="border border-gray-200 rounded-lg p-4 space-y-4 dark:border-gray-700">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-gray-900 dark:text-white">
                Platform-funded AI {globalOn ? 'enabled' : 'disabled'}
              </p>
              <p className="text-xs text-gray-500 mt-1 dark:text-gray-400">
                Necessary but not sufficient. With this on, an organization still
                needs its own entitlement below. Turning it off stops every
                platform-funded request immediately and does not affect
                organizations using their own key.
              </p>
            </div>
            <button
              onClick={() => setConfigM.mutate({ p_platform_ai_enabled: !globalOn })}
              disabled={setConfigM.isPending}
              className={clsx(
                'shrink-0 px-3 py-1.5 rounded-lg text-xs font-medium disabled:opacity-50',
                globalOn
                  ? 'bg-red-50 text-red-700 border border-red-200 hover:bg-red-100 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900'
                  : 'bg-indigo-600 text-white hover:bg-indigo-700',
              )}
            >
              {globalOn ? 'Disable' : 'Enable'}
            </button>
          </div>

          <div className="pt-3 border-t border-gray-100 dark:border-gray-800">
            <label className="block text-xs text-gray-500 mb-1.5 dark:text-gray-400">
              Default model
            </label>
            <select
              value={config?.platform_model ?? ''}
              onChange={(e) => setConfigM.mutate({ p_platform_model: e.target.value })}
              disabled={setConfigM.isPending}
              className="w-full md:w-80 px-3 py-1.5 rounded-lg border border-gray-300 text-sm bg-white text-gray-900 disabled:opacity-50 dark:bg-gray-900 dark:border-gray-600 dark:text-white"
            >
              {/*
                Options come from the database allowlist, and the RPC
                re-checks membership of it server-side. The live row named a
                RETIRED model (claude-3-5-sonnet-20241022) before this
                changeset, which would have sent every platform request to a
                model that does not exist and looked like a broken feature
                rather than a stale setting.
              */}
              {(config?.platform_model_allowlist ?? []).map(m => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs text-gray-500 mb-1.5 dark:text-gray-400">
              Default monthly budget per organization (USD)
            </label>
            <input
              type="number" min="0" step="1"
              defaultValue={config?.default_org_monthly_budget_usd ?? 50}
              onBlur={(e) => {
                const v = Number(e.target.value)
                if (Number.isFinite(v) && v !== Number(config?.default_org_monthly_budget_usd)) {
                  setConfigM.mutate({ p_default_org_monthly_budget_usd: v })
                }
              }}
              className="w-full md:w-40 px-3 py-1.5 rounded-lg border border-gray-300 text-sm bg-white text-gray-900 dark:bg-gray-900 dark:border-gray-600 dark:text-white"
            />
            <p className="text-xs text-gray-500 mt-1 dark:text-gray-400">
              Applied to any entitled organization that has no budget of its own.
            </p>
          </div>
        </div>
      </section>

      {/* ── Per-organization entitlement ──────────────────────── */}
      <section>
        <div className="flex items-center gap-2 mb-2">
          <Shield className="w-5 h-5 text-indigo-600" />
          <h2 className="text-base font-semibold text-gray-900 dark:text-white">Organization access</h2>
        </div>
        <p className="text-xs text-gray-500 mb-4 dark:text-gray-400">
          Every organization is disabled until activated here, including new ones.
          Figures are month to date. Spend is reconciled from actual token
          counts; committed includes requests still in flight.
        </p>

        <div className="border border-gray-200 rounded-lg divide-y divide-gray-100 dark:border-gray-700 dark:divide-gray-800">
          {orgsLoading ? (
            <div className="p-4 flex justify-center">
              <Loader2 className="w-4 h-4 animate-spin text-gray-400" />
            </div>
          ) : orgs.length === 0 ? (
            <div className="p-4 text-center text-sm text-gray-400">No organizations</div>
          ) : orgs.map(org => {
            const isEditing = editing === org.organization_id
            return (
              <div key={org.organization_id} className="px-4 py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Building2 className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                      <p className="text-sm font-medium text-gray-900 dark:text-white">
                        {org.organization_name || 'Unnamed'}
                      </p>
                      {org.platform_ai_enabled ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300">
                          <CheckCircle2 className="w-3 h-3" /> ACTIVE
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400">
                          DISABLED
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-gray-500 mt-1 dark:text-gray-400">
                      {org.member_count ?? 0} member{org.member_count === 1 ? '' : 's'}
                      {' · '}budget {fmtUsd(org.monthly_budget_usd)}
                      {org.monthly_request_limit != null && ` · max ${org.monthly_request_limit} requests`}
                      {' · '}spent {fmtUsd(org.actual_usd)}
                      {' · '}committed {fmtUsd(org.reserved_usd)}
                      {' · '}{org.request_count ?? 0} request{org.request_count === 1 ? '' : 's'}
                      {org.activated_at && ` · active since ${fmtDate(org.activated_at)}`}
                    </p>
                    {org.notes && (
                      <p className="text-xs text-gray-400 mt-0.5 italic">{org.notes}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => {
                        setEditing(isEditing ? null : org.organization_id)
                        setDraftBudget(String(org.monthly_budget_usd ?? ''))
                        setDraftRequests(String(org.monthly_request_limit ?? ''))
                        setDraftNotes(org.notes ?? '')
                      }}
                      className="px-2.5 py-1 rounded-lg text-xs font-medium border border-gray-300 text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800"
                    >
                      {isEditing ? 'Cancel' : 'Limits'}
                    </button>
                    <button
                      onClick={() => setEntitlementM.mutate({
                        p_org_id: org.organization_id,
                        p_enabled: !org.platform_ai_enabled,
                        p_monthly_budget_usd: org.monthly_budget_usd,
                        p_monthly_request_limit: org.monthly_request_limit,
                        p_notes: org.notes,
                      })}
                      disabled={setEntitlementM.isPending}
                      className={clsx(
                        'px-2.5 py-1 rounded-lg text-xs font-medium disabled:opacity-50',
                        org.platform_ai_enabled
                          ? 'bg-red-50 text-red-700 border border-red-200 hover:bg-red-100 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900'
                          : 'bg-indigo-600 text-white hover:bg-indigo-700',
                      )}
                    >
                      {org.platform_ai_enabled ? 'Deactivate' : 'Activate'}
                    </button>
                  </div>
                </div>

                {isEditing && (
                  <div className="mt-3 pt-3 border-t border-gray-100 flex flex-wrap items-end gap-3 dark:border-gray-800">
                    <div>
                      <label className="block text-[11px] text-gray-500 mb-1 dark:text-gray-400">
                        Monthly budget (USD)
                      </label>
                      <input
                        type="number" min="0" step="1" value={draftBudget}
                        onChange={(e) => setDraftBudget(e.target.value)}
                        placeholder={String(config?.default_org_monthly_budget_usd ?? 50)}
                        className="w-full sm:w-32 px-2.5 py-1.5 rounded-lg border border-gray-300 text-sm bg-white text-gray-900 dark:bg-gray-900 dark:border-gray-600 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-gray-500 mb-1 dark:text-gray-400">
                        Monthly request cap
                      </label>
                      <input
                        type="number" min="0" step="1" value={draftRequests}
                        onChange={(e) => setDraftRequests(e.target.value)}
                        placeholder="unlimited"
                        className="w-full sm:w-32 px-2.5 py-1.5 rounded-lg border border-gray-300 text-sm bg-white text-gray-900 dark:bg-gray-900 dark:border-gray-600 dark:text-white"
                      />
                    </div>
                    <div className="flex-1 min-w-[12rem]">
                      <label className="block text-[11px] text-gray-500 mb-1 dark:text-gray-400">Note</label>
                      <input
                        type="text" value={draftNotes}
                        onChange={(e) => setDraftNotes(e.target.value)}
                        placeholder="why this organization, and until when"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-gray-300 text-sm bg-white text-gray-900 dark:bg-gray-900 dark:border-gray-600 dark:text-white"
                      />
                    </div>
                    <button
                      onClick={() => setEntitlementM.mutate({
                        p_org_id: org.organization_id,
                        p_enabled: org.platform_ai_enabled,
                        // An empty field means "use the platform default",
                        // which is null -- NOT zero. Zero is a real value and
                        // means no spend is permitted.
                        p_monthly_budget_usd: draftBudget.trim() === '' ? null : Number(draftBudget),
                        p_monthly_request_limit: draftRequests.trim() === '' ? null : Number(draftRequests),
                        p_notes: draftNotes.trim() === '' ? null : draftNotes.trim(),
                      })}
                      disabled={setEntitlementM.isPending}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      {setEntitlementM.isPending ? 'Saving...' : 'Save limits'}
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <p className="text-xs text-gray-400 mt-3 flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5" />
          Every change here is recorded in the audit log with the administrator who made it.
        </p>
      </section>
    </div>
  )
}
