/**
 * OpsClientsPage — Client organization list and provisioning.
 */

import { useState, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Building2, Plus, Search, Users, ChevronRight, Loader2 } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { inviteUrl } from '../../lib/invites'
import { useToast } from '../../components/common/Toast'
import { TEMPLATE_PORTFOLIOS } from '../../lib/pilot/template-portfolios'
import { deriveTemplatePositions, describeSkippedWeight } from '../../lib/pilot/derive-template-positions'
import { fetchLatestClosesForAssets } from '../../lib/market-data/latest-closes'

interface ClientOrg {
  id: string
  name: string
  slug: string
  created_at: string
  member_count: number
  portfolio_count: number
}

export function OpsClientsPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { success, error: showError } = useToast()
  const [searchTerm, setSearchTerm] = useState('')
  const [showProvision, setShowProvision] = useState(false)
  const [form, setForm] = useState({ name: '', slug: '', email: '', isPilot: true })

  const { data: clients = [], isLoading } = useQuery({
    queryKey: ['ops-clients'],
    queryFn: async () => {
      const { data: orgs, error } = await supabase
        .from('organizations')
        .select('id, name, slug, created_at')
        .order('name')
      if (error) throw error

      // Get member counts
      const { data: memberships } = await supabase
        .from('organization_memberships')
        .select('organization_id')
        .eq('status', 'active')

      const memberCounts = new Map<string, number>()
      for (const m of memberships || []) {
        memberCounts.set(m.organization_id, (memberCounts.get(m.organization_id) || 0) + 1)
      }

      // Get portfolio counts
      const { data: portfolios } = await supabase
        .from('portfolios')
        .select('organization_id')
        .eq('is_active', true)

      const portfolioCounts = new Map<string, number>()
      for (const p of portfolios || []) {
        if (p.organization_id) portfolioCounts.set(p.organization_id, (portfolioCounts.get(p.organization_id) || 0) + 1)
      }

      return (orgs || []).map((org): ClientOrg => ({
        ...org,
        member_count: memberCounts.get(org.id) || 0,
        portfolio_count: portfolioCounts.get(org.id) || 0,
      }))
    },
  })

  const filtered = useMemo(() => {
    if (!searchTerm.trim()) return clients
    const term = searchTerm.toLowerCase()
    return clients.filter(c => c.name.toLowerCase().includes(term) || c.slug.toLowerCase().includes(term))
  }, [clients, searchTerm])

  const provisionMutation = useMutation({
    mutationFn: async () => {
      // Set by the template seeding block below, read by onSuccess so the
      // operator is told on screen how much of the intended allocation could
      // not be priced. Declared here because the seeding block is nested.
      let seedGap: ReturnType<typeof describeSkippedWeight> | null = null
      const email = form.email.trim().toLowerCase()
      // Catch typos like "name@domain,com" (comma-for-dot) before they reach
      // the RPC. Prior incident: an org was provisioned with a comma-typo
      // email, so no user matched and no membership was created — the org
      // became invisible to everyone. The server RPC now validates too, but
      // we fail fast here for a nicer error.
      if (!/^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/.test(email)) {
        throw new Error(`Admin email "${form.email}" isn't a valid address`)
      }
      const { data, error } = await supabase.rpc('provision_client_org', {
        p_name: form.name.trim(),
        p_slug: form.slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-'),
        p_admin_email: email,
        p_settings: form.isPilot ? { pilot_mode: true } : {},
      })
      if (error) throw error

      // Auto-seed the Tech & Consumer Growth template into every new pilot
      // org. The interactive onboarding wizard has been retired — pilots
      // now land in a fully-populated workspace immediately. The first
      // login's `ensure_pilot_scenario_for_user` call owns the preloaded
      // recommendation + companion idea; the seed RPC only creates the
      // portfolio + holdings so it doesn't compete with that system.
      if (form.isPilot && data?.organization_id) {
        const tpl = TEMPLATE_PORTFOLIOS.find(t => t.id === 'tpl-tech-consumer-growth')
        if (tpl) {
          /*
           * Derive the share counts. Do NOT seed the template's literals.
           *
           * The template declared `shares`, `price`, `weight_pct` and a
           * portfolio `total_value` -- three of which are redundant, and the
           * redundancy rotted. `{ NOW, shares: 1500, price: 815.70 }` is
           * internally exact and sits on a PRE-SPLIT ServiceNow price; NOW
           * split 5-for-1 on 2025-12-17 and the price cache is split-adjusted.
           * Every new pilot org was therefore seeded with a NOW position the
           * application then valued at one fifth of its intended weight --
           * 0.49% against 2.45%, and 33 such rows exist across ~30 orgs.
           *
           * `weight_pct` and `total_value` are the intent and do not go stale.
           * Prices come from the project's OWN `price_history_cache`, never a
           * live provider request: automated onboarding is not an authorized
           * consumer of licensed market data. All 35 template symbols have a
           * cached close (verified 2026-12-02), and a symbol without one is
           * skipped rather than seeded from the stale literal -- its
           * allocation stays as cash.
           *
           * Existing organizations are untouched. This changes what a NEW
           * pilot org is seeded with, and performs no historical correction.
           */
          const closes = await fetchLatestClosesForAssets(
            tpl.positions.map(p => ({ symbol: p.symbol })),
          ).catch(() => null)

          const derived = deriveTemplatePositions(tpl, (symbol) => {
            const close = closes?.get(symbol)
            // `CachedClose.close` is typed `string | number | null` because it
            // comes back from PostgREST as a numeric string. Coerce once here
            // rather than letting a string reach the arithmetic, where
            // `shares * "188.46"` would silently produce a number and a
            // comparison against it would not.
            const price = Number(close?.close)
            return close?.date && Number.isFinite(price) && price > 0
              ? { price, basis: 'stored_close', asOf: close.date }
              : null
          })

          if (derived.skipped.length > 0) {
            console.warn(
              `Template seed: ${derived.skipped.length} position(s) left as cash for want of a cached price:`,
              derived.skipped.map(s => `${s.symbol} (${s.intendedWeightPct}%): ${s.reason}`),
            )
          }
          // Carried out to the toast. A console warning is invisible to the
          // operator provisioning the org, and the figure is not small:
          // measured 2026-12-08, Concentrated Value loses 23.22% of its
          // intended weight to cash and US Large Cap Growth 13.58%, because
          // 16 template symbols have no cached close and two are stale. The
          // first thing a prospective customer would have seen is a book a
          // quarter in cash with nothing explaining it.
          seedGap = describeSkippedWeight(derived)
          if (derived.mixedBases) {
            // Mixing bases silently is the original defect. Never do it quietly.
            console.warn(
              'Template seed: positions were priced on MORE THAN ONE basis:',
              derived.basesUsed.join(', '),
            )
          }

          const positions = derived.positions.map(p => ({
            symbol: p.symbol,
            shares: p.shares,
            price: p.price,
            weight_pct: p.intendedWeightPct,
            sector: p.sector,
          }))

          const { data: seeded, error: seedErr } = await supabase.rpc('seed_pilot_template_portfolio', {
            p_org_id: data.organization_id,
            p_name: tpl.name,
            p_benchmark: tpl.benchmark,
            p_positions: positions,
            p_pm_user_id: data.admin_user_id ?? null,
          })
          if (seedErr) {
            // Non-fatal — the org still exists and can be managed. Surface the
            // error so the operator knows to re-run the seed if needed.
            console.warn('Template seed failed for new org:', seedErr)
          }

          /*
           * The benchmark FILE, not just the label.
           *
           * `seed_pilot_template_portfolio` sets `portfolios.benchmark` and
           * stops there, so every pilot book has carried a label pointing at
           * nothing and zero rows in `portfolio_benchmark_weights`. Portfolio's
           * benchmark comparison, Active Weight and the Trade Lab and Outcomes
           * benchmark views all resolve through those rows, so all four had
           * nothing to read.
           *
           * The RPC copies the newest canonical snapshot of the named index
           * onto this portfolio; it invents no numbers, and writes nothing at
           * all if no file for that index exists yet. Idempotent, so re-seeding
           * an org is safe. Non-fatal for the same reason as the seed above —
           * the nightly capture job now also targets portfolios by their
           * declared benchmark, so a failure here self-heals.
           */
          /*
           * Which template names could not be resolved to an asset.
           *
           * The seed joins `assets` on symbol with an INNER join, so a symbol
           * with no asset row is dropped silently -- and it reports the full
           * template length regardless, so nothing downstream could tell. That
           * is why 25 of the 26 pilot books hold 34 of the template's 35 names:
           * DUOL's asset row was created after they were seeded, and no one
           * was told. Surfacing it here is the difference between a book that
           * is quietly short a position and one an operator can fix.
           */
          const { data: unresolved } = await supabase.rpc(
            'seed_pilot_unresolved_symbols' as never,
            { p_positions: positions } as never,
          )
          const missing = (unresolved as string[] | null) ?? []
          if (missing.length > 0) {
            console.warn(
              `Pilot seed: ${missing.length} template symbol(s) had no asset row and were NOT added to ${tpl.name}: ${missing.join(', ')}`,
            )
          }

          const seededPortfolioId = (seeded as { portfolio_id?: string } | null)?.portfolio_id
          // Read through a cast for the same reason: `data` types as `never`
          // here, so every property access on it is an error in this file.
          const seededOrgId = (data as { organization_id?: string } | null)?.organization_id
          if (seededPortfolioId) {
            // `as never` on both arguments for the same reason the seed call
            // above needs it: these RPCs are not in the generated Supabase
            // types, so the client types the name as a known-function union and
            // the args as `undefined`. Casting here rather than regenerating
            // keeps the repo type count flat.
            const { data: benchRows, error: benchErr } = await supabase.rpc(
              'seed_pilot_benchmark_weights' as never,
              {
                p_portfolio_id: seededPortfolioId,
                p_org_id: seededOrgId,
                p_index_name: tpl.benchmark,
              } as never,
            )
            if (benchErr) {
              console.warn('Benchmark seed failed for new org:', benchErr)
            } else if (!benchRows) {
              console.warn(`No ${tpl.benchmark} file to seed; nightly capture will fill it.`)
            }
          }
        }
      }

      // Cast before spreading: the generated Supabase types resolve this RPC's
      // return to `never`, and a spread of `never` is a type error even behind
      // `?? {}`. `onSuccess` already takes `data: any` for the same reason.
      const provisioned = (data ?? {}) as Record<string, unknown>
      return { ...provisioned, seedGap }
    },
    onSuccess: async (data: any) => {
      const pilotSuffix = form.isPilot ? ' (pilot mode on, Tech & Consumer Growth seeded)' : ''

      /*
       * Tell the operator what the seeded book is actually missing.
       *
       * A template position with no resolvable close is left as cash, which is
       * right: seeding the stale literal is the defect
       * `deriveTemplatePositions` exists to prevent, and seeding zero shares
       * would claim a holding that is not there. But until now the only record
       * was a `console.warn`, so the operator handed a client a book that did
       * not match the template's stated allocation and had no way to know.
       *
       * Raised as an ERROR toast rather than folded into the success message
       * because it needs a decision: re-seed once the cache fills, or pick a
       * template the cache can price. Provisioning itself succeeded, and the
       * success toast still fires, so this adds information without implying
       * the org was not created.
       */
      const gap = data?.seedGap
      if (gap && gap.count > 0) {
        const named = gap.symbols.slice(0, 8).join(', ')
        const more = gap.symbols.length > 8 ? ` and ${gap.symbols.length - 8} more` : ''
        showError(
          `${gap.weightPct}% of the template allocation could not be priced`,
          `${gap.count} position(s) were left as cash because no recent close was available: ${named}${more}. ` +
            `The book is internally consistent but does not match the template's intended weights. Re-seed once prices are cached.`,
        )
      }

      // Provisioning an org for someone without an account creates their
      // invitation, and that link is now the only way in — nothing joins them
      // automatically on signup any more. Put it on the clipboard immediately
      // so the founder can send it without going hunting for it.
      if (data?.invite_token) {
        try {
          await navigator.clipboard.writeText(inviteUrl(data.invite_token))
          success(
            `"${form.name}" provisioned${pilotSuffix}`,
            `Invitation link copied — send it to ${form.email.trim().toLowerCase()}.`
          )
        } catch {
          // Clipboard can be refused (permissions, insecure context). The link
          // is still retrievable from the client's Members tab.
          success(
            `"${form.name}" provisioned${pilotSuffix}`,
            'Copy the invitation link from the Members tab to send it.'
          )
        }
      } else {
        success(
          `"${form.name}" provisioned${pilotSuffix}`,
          'That address already had an account — they were added directly.'
        )
      }

      queryClient.invalidateQueries({ queryKey: ['ops-clients'] })
      /*
       * The operator's own membership list is a ten-minute cache, so a new org
       * they just provisioned would not appear in the header selector — and
       * the selector is the only canonical way into it, because provisioning
       * deliberately does not switch anybody's active org.
       *
       * Refreshing the list is NOT a switch. It makes the org selectable; the
       * reader still chooses it, and `switchOrg` still writes
       * `current_organization_id` before any org-scoped query runs.
       */
      queryClient.invalidateQueries({ queryKey: ['user-organizations'] })
      setShowProvision(false)
      setForm({ name: '', slug: '', email: '', isPilot: true })
      if (data?.organization_id) navigate(`/ops/clients/${data.organization_id}`)
    },
    onError: (err: any) => showError(err.message || 'Failed to provision'),
  })

  return (
    <div className="max-w-4xl mx-auto p-4 md:p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-gray-900 dark:text-white">Clients</h1>
          <p className="text-sm text-gray-500 mt-0.5 dark:text-gray-400">{clients.length} organization{clients.length !== 1 ? 's' : ''}</p>
        </div>
        <button
          onClick={() => setShowProvision(!showProvision)}
          className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white transition-colors shrink-0 whitespace-nowrap"
        >
          <Plus className="w-4 h-4" />
          New Client
        </button>
      </div>

      {/* Provision Form */}
      {showProvision && (
        <div className="bg-white border border-indigo-200 rounded-xl p-5 space-y-4 shadow-sm dark:bg-gray-800">
          <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-100">Provision New Client Organization</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1 dark:text-gray-400">Organization Name</label>
              <input
                type="text"
                placeholder="Acme Capital"
                value={form.name}
                onChange={(e) => {
                  const name = e.target.value
                  setForm(prev => ({
                    ...prev,
                    name,
                    slug: prev.slug === prev.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')
                      ? name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')
                      : prev.slug,
                  }))
                }}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-transparent dark:border-gray-600"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1 dark:text-gray-400">URL Slug</label>
              <input
                type="text"
                placeholder="acme-capital"
                value={form.slug}
                onChange={(e) => setForm(prev => ({ ...prev, slug: e.target.value }))}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-transparent font-mono dark:border-gray-600"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1 dark:text-gray-400">Admin Email</label>
              <input
                type="email"
                placeholder="admin@acmecapital.com"
                value={form.email}
                onChange={(e) => setForm(prev => ({ ...prev, email: e.target.value }))}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-transparent dark:border-gray-600"
              />
            </div>
          </div>
          <label className="flex items-start gap-2.5 p-3 rounded-lg border border-gray-200 bg-gray-50/60 hover:bg-gray-50 cursor-pointer dark:hover:bg-gray-800 dark:border-gray-700">
            <input
              type="checkbox"
              checked={form.isPilot}
              onChange={(e) => setForm(prev => ({ ...prev, isPilot: e.target.checked }))}
              className="mt-0.5 w-4 h-4 text-indigo-600 border-gray-300 rounded focus:ring-indigo-500 dark:border-gray-600"
            />
            <div className="flex-1">
              <div className="text-sm font-medium text-gray-800 dark:text-gray-100">Create as pilot org</div>
              <p className="text-xs text-gray-500 mt-0.5 dark:text-gray-400">
                Enables <span className="font-medium text-amber-700">pilot_mode</span> on the new org so every active member lands in the focused pilot experience. You can toggle this off later from the Pilot panel.
              </p>
            </div>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => provisionMutation.mutate()}
              disabled={!form.name.trim() || !form.slug.trim() || !form.email.trim() || provisionMutation.isPending}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 transition-colors"
            >
              {provisionMutation.isPending ? <><Loader2 className="w-4 h-4 animate-spin inline mr-1.5" />Provisioning...</> : `Create ${form.isPilot ? 'Pilot ' : ''}Organization`}
            </button>
            <button onClick={() => setShowProvision(false)} className="px-3 py-2 text-sm text-gray-500 hover:text-gray-700 dark:hover:text-gray-200 dark:text-gray-400">Cancel</button>
          </div>
        </div>
      )}

      {/* Search */}
      <div className="relative max-w-sm">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
        <input
          type="text"
          placeholder="Search clients..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-transparent text-sm dark:border-gray-600"
        />
      </div>

      {/* Client List */}
      {isLoading ? (
        <div className="text-center py-12">
          <div className="w-5 h-5 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
          <p className="text-sm text-gray-500 dark:text-gray-400">Loading clients...</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-12 bg-white rounded-xl border border-gray-200 dark:border-gray-700 dark:bg-gray-800">
          <Building2 className="w-10 h-10 text-gray-300 mx-auto mb-3" />
          <p className="text-sm text-gray-500 dark:text-gray-400">{searchTerm ? 'No clients match your search' : 'No clients yet'}</p>
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-xl divide-y divide-gray-100 overflow-hidden dark:border-gray-700 dark:divide-gray-800 dark:bg-gray-800">
          {filtered.map((client) => (
            <button
              key={client.id}
              onClick={() => navigate(`/ops/clients/${client.id}`)}
              className="w-full px-4 md:px-5 py-4 flex items-center justify-between gap-3 hover:bg-gray-50 transition-colors text-left dark:hover:bg-gray-800"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-indigo-50 flex items-center justify-center flex-shrink-0">
                  <Building2 className="w-4 h-4 text-indigo-600" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-gray-900 break-words md:truncate dark:text-white">{client.name}</p>
                  <p className="text-xs text-gray-400 break-all">{client.slug}</p>
                  {/* Phone: the counts the desktop row lays out to the right. */}
                  <p className="md:hidden mt-0.5 text-[11px] text-gray-500 dark:text-gray-400">
                    {client.member_count} member{client.member_count !== 1 ? 's' : ''} · {client.portfolio_count} portfolio{client.portfolio_count !== 1 ? 's' : ''} · {new Date(client.created_at).toLocaleDateString()}
                  </p>
                </div>
              </div>
              <ChevronRight className="md:hidden w-4 h-4 text-gray-300 shrink-0" />
              <div className="hidden md:flex items-center gap-5 flex-shrink-0">
                <div className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
                  <Users className="w-3.5 h-3.5" />
                  {client.member_count}
                </div>
                <div className="text-xs text-gray-400">
                  {client.portfolio_count} portfolio{client.portfolio_count !== 1 ? 's' : ''}
                </div>
                <div className="text-[10px] text-gray-400">
                  {new Date(client.created_at).toLocaleDateString()}
                </div>
                <ChevronRight className="w-4 h-4 text-gray-300" />
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
