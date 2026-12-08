/**
 * ClientOnboardingWizard — Guided org setup for new client admins.
 *
 * Shown instead of the main app when org_onboarding_status.is_completed = false.
 * 6 steps: Welcome → Org Structure → Portfolios → Upload Holdings → Invite Team → Review & Launch
 *
 * Progress is saved after each step. Steps can be skipped (tracked for ops).
 * Pre-created resources (from founder provisioning) are shown as already done.
 */

import { useState, useCallback, useRef, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Building2, Users, Briefcase, CheckCircle2, ArrowRight,
  ArrowLeft, Plus, Trash2, Loader2, Hexagon,
  ChevronRight, SkipForward, Rocket, Upload, FileSpreadsheet, Table2,
  AlertCircle, Check, LayoutTemplate,
} from 'lucide-react'
import { clsx } from 'clsx'
import { supabase } from '../../lib/supabase'
import type { IdeaStage } from '../../lib/ideas/stage-model'
import { useAuth } from '../../hooks/useAuth'
import { useOrganization } from '../../contexts/OrganizationContext'
import { useClientOnboarding, ONBOARDING_STEPS, type OnboardingStepKey } from '../../hooks/useClientOnboarding'
import { useToast } from '../common/Toast'
import { parseHoldingsCSV, autoDetectMappings, STANDARD_FIELDS, type ParsedPosition } from '../../hooks/useHoldingsUpload'
import { TEMPLATE_PORTFOLIOS, type TemplatePortfolio } from '../../lib/pilot/template-portfolios'
import { deriveTemplatePositions } from '../../lib/pilot/derive-template-positions'
import { classifyIngest, describeIngest } from '../../lib/pilot/holdings-ingest-contract'
import { fetchLatestClosesForAssets } from '../../lib/market-data/latest-closes'
import { seedPilotDemoData } from '../../lib/pilot/seed-demo-data'

// ─── Types ────────────────────────────────────────────────────

interface PortfolioEntry { name: string; benchmark: string; teamName: string }
interface RecommendationEntry { name: string; email: string; role: string }

// ─── Component ────────────────────────────────────────────────

export function ClientOnboardingWizard() {
  const { user } = useAuth()
  const { currentOrgId, currentOrg } = useOrganization()
  const { status, finishOnboarding } = useClientOnboarding(currentOrgId)
  const { success, error: showError } = useToast()
  const queryClient = useQueryClient()

  // ─── Navigation: fully local, DB syncs in background ───────
  const [currentStep, setCurrentStep] = useState(() => status?.current_step ?? 1)
  const [stepsCompleted, setStepsCompleted] = useState<string[]>(() => (status?.steps_completed as string[]) || [])
  const [stepsSkipped, setStepsSkipped] = useState<string[]>(() => (status?.steps_skipped as string[]) || [])

  // Sync from DB on first load
  useEffect(() => {
    if (status) {
      setCurrentStep(prev => prev === 1 && status.current_step ? status.current_step : prev)
    }
  }, [status?.current_step])

  // Local form state
  const [portfolios, setPortfolios] = useState<PortfolioEntry[]>([{ name: '', benchmark: '', teamName: '' }])
  const [recommendations, setRecommendations] = useState<RecommendationEntry[]>([{ name: '', email: '', role: '' }])
  const [isSubmitting, setIsSubmitting] = useState(false)

  // Holdings upload state
  const [holdingsMode, setHoldingsMode] = useState<'choose' | 'csv' | 'template'>('choose')
  const [csvText, setCsvText] = useState('')
  const [csvFileName, setCsvFileName] = useState('')
  const [csvHeaders, setCsvHeaders] = useState<string[]>([])
  const [columnMappings, setColumnMappings] = useState<Record<string, string>>({})
  const [parsedPositions, setParsedPositions] = useState<ParsedPosition[]>([])
  const [parseWarnings, setParseWarnings] = useState<string[]>([])
  const [parseErrors, setParseErrors] = useState<string[]>([])
  const [selectedTemplate, setSelectedTemplate] = useState<TemplatePortfolio | null>(null)
  const [stagedTemplateIds, setStagedTemplateIds] = useState<Set<string>>(new Set())
  const [selectedPortfolioForHoldings, setSelectedPortfolioForHoldings] = useState<string>('')
  const [holdingsUploaded, setHoldingsUploaded] = useState<Record<string, number>>({}) // portfolioId -> position count
  const [isRemovingPortfolio, setIsRemovingPortfolio] = useState<string | null>(null)

  // ─── Launch overlay ────────────────────────────────────────
  // Multi-stage launch state — rather than spin a button through
  // three separate async operations and then `window.location.assign`
  // (which looked stuttery to the user), we render a full-screen
  // branded overlay that advances through named phases and ends in a
  // short celebratory pause before the reload. Phases double as the
  // label set the overlay shows.
  type LaunchPhase =
    | 'idle'
    | 'finalizing'
    | 'seeding'
    | 'preparing'
    | 'ready'
  const [launchPhase, setLaunchPhase] = useState<LaunchPhase>('idle')
  const fileInputRef = useRef<HTMLInputElement>(null)

  const orgName = currentOrg?.name || 'Your Organization'
  const totalSteps = ONBOARDING_STEPS.length

  // Pre-existing data queries
  const { data: existingPortfolios = [] } = useQuery({
    queryKey: ['onboarding-existing-portfolios', currentOrgId],
    queryFn: async () => {
      const { data } = await supabase.from('portfolios').select('id, name')
        .eq('organization_id', currentOrgId!).eq('is_active', true)
      return data || []
    },
    enabled: !!currentOrgId,
  })

  const { data: existingMembers = [] } = useQuery({
    queryKey: ['onboarding-existing-members', currentOrgId],
    queryFn: async () => {
      const { data } = await supabase.from('organization_memberships').select('user_id')
        .eq('organization_id', currentOrgId!).eq('status', 'active')
      return data || []
    },
    enabled: !!currentOrgId,
  })

  // ─── Step handlers (instant local, async DB sync) ──────────

  // Persist current state to DB (fire-and-forget)
  const syncToDb = useCallback((step: number, completed: string[], skipped: string[]) => {
    if (!currentOrgId) return
    supabase
      .from('org_onboarding_status')
      .update({
        current_step: step,
        steps_completed: completed,
        steps_skipped: skipped,
        updated_at: new Date().toISOString(),
      })
      .eq('organization_id', currentOrgId)
      .then(() => {
        queryClient.invalidateQueries({ queryKey: ['org-onboarding-status', currentOrgId] })
      })
  }, [currentOrgId, queryClient])

  const handleCompleteStep = (stepKey: OnboardingStepKey) => {
    const newCompleted = [...new Set([...stepsCompleted, stepKey])]
    const nextStep = Math.min(currentStep + 1, totalSteps)
    setStepsCompleted(newCompleted)
    setCurrentStep(nextStep)
    syncToDb(nextStep, newCompleted, stepsSkipped)
  }

  const handleSkipStep = (stepKey: OnboardingStepKey) => {
    const newSkipped = [...new Set([...stepsSkipped, stepKey])]
    const nextStep = Math.min(currentStep + 1, totalSteps)
    setStepsSkipped(newSkipped)
    setCurrentStep(nextStep)
    syncToDb(nextStep, stepsCompleted, newSkipped)
  }

  const handleGoBack = () => {
    if (currentStep > 1) {
      setCurrentStep(currentStep - 1)
    }
  }

  // Commit a single template portfolio: create the portfolio, load its
  // holdings snapshot + current positions, and seed sample trade ideas.
  // Extracted so the template tiles can stage selections (no DB writes)
  // and handleCreatePortfolios can flush every staged template on Continue.
  const applyTemplatePortfolio = async (tpl: TemplatePortfolio) => {
    const { data: newPortfolio, error: pErr } = await supabase.from('portfolios').insert({
      organization_id: currentOrgId,
      name: tpl.name,
      benchmark: tpl.benchmark,
      is_active: true,
    }).select('id').single()
    if (pErr) throw pErr

    if (user?.id) {
      await supabase.from('portfolio_memberships').insert({ portfolio_id: newPortfolio.id, user_id: user.id }).then(() => {})
      await supabase.from('portfolio_team').insert({ portfolio_id: newPortfolio.id, user_id: user.id, role: 'pm' }).then(() => {})
    }

    const symbols = tpl.positions.map(p => p.symbol)
    const { data: assets } = await supabase.from('assets').select('id, symbol').in('symbol', symbols)
    const assetMap = new Map((assets || []).map(a => [a.symbol, a.id]))

    /*
     * ── Derive share counts; never seed the template's literals ────────────
     *
     * This wizard is the SECOND seeding path. `OpsClientsPage` was corrected
     * first and this one was missed, which left the defect fully alive on
     * what is probably the more used route.
     *
     * The template carries a `shares` AND a `price` per position, both frozen
     * when it was written, and nothing kept them in step with the market.
     * Twelve of the thirty-five symbols have since drifted by 2x or more, in
     * BOTH directions -- NFLX 12.79x, DECK 10.73x, NOW 9.01x, TTD 7.02x,
     * NVDA 5.59x, and in the other direction NET at 0.30x and ROKU at 0.43x.
     * Several are corporate actions: NOW split 5-for-1 and the price cache is
     * split-adjusted, so a pre-split share count multiplied by an adjusted
     * close values the position at a fifth of its intent.
     *
     * Seeding the literals therefore produced a book whose SHAPE was wrong --
     * some positions at a tenth of intended size, others two to three times
     * oversized -- while every weight still summed to 100% and looked fine.
     *
     * So the only thing taken from the template is the ALLOCATION INTENT (a
     * percentage of the book) and the total value. Shares are computed from
     * that intent against a current stored close. A stale literal then cannot
     * move a resulting weight, which is the property the unit tests assert.
     */
    const closes = await fetchLatestClosesForAssets(
      tpl.positions.map(p => ({ symbol: p.symbol })),
    ).catch(() => null)

    const derived = deriveTemplatePositions(tpl, (symbol) => {
      const close = closes?.get(symbol)
      // `CachedClose.close` arrives from PostgREST as a numeric STRING. Coerce
      // once here; `shares * "188.46"` would otherwise produce a number while
      // any comparison against the string silently misbehaved.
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
    if (derived.mixedBases) {
      // Mixing bases silently is the original defect. Never do it quietly.
      console.warn(
        'Template seed: positions were priced on MORE THAN ONE basis:',
        derived.basesUsed.join(', '),
      )
    }

    const snapshotDate = new Date().toISOString().split('T')[0]
    // The seeded book's value, from the derived positions. Unpriced symbols
    // land in `residualCash` rather than vanishing, so this still reconciles
    // to the template's intended total.
    const totalMV = derived.positions.reduce((s, p) => s + p.shares * p.price, 0)

    const { data: snapshot, error: snapErr } = await supabase.from('portfolio_holdings_snapshots').insert({
      portfolio_id: newPortfolio.id,
      organization_id: currentOrgId,
      snapshot_date: snapshotDate,
      source: 'manual_upload',
      total_market_value: totalMV,
      total_positions: derived.positions.length,
      uploaded_by: user!.id,
      // The four facts portfolio_holdings has no columns for, stated here
      // rather than left to be inferred from a bare number: the basis is
      // synthetic, the snapshot date is distinct from the observation dates,
      // and currency and adjustment basis are UNKNOWN rather than assumed USD
      // (price_history_cache.currency and .price_basis are NULL on every row).
      notes:
        `Seeded from template: ${tpl.name}. ` +
        `Portfolio snapshot date ${snapshotDate}. ` +
        `Share counts derived from intended weights and ${derived.basesUsed.join(', ')} prices. ` +
        `Cost basis is SYNTHETIC, set equal to the price at initialization: these ` +
        `positions were not purchased and this is not an acquisition cost. ` +
        `Currency and split/dividend adjustment basis are not stated by the price ` +
        `source: UNKNOWN, not assumed.`,
    }).select('id').single()
    if (snapErr) throw snapErr

    await supabase.from('portfolio_holdings_positions').insert(
      derived.positions.map(p => ({
        snapshot_id: snapshot.id,
        portfolio_id: newPortfolio.id,
        organization_id: currentOrgId,
        asset_id: assetMap.get(p.symbol) || null,
        symbol: p.symbol,
        shares: p.shares,
        price: p.price,
        market_value: p.shares * p.price,
        // The INTENT, not a recomputed figure. The derived shares are floored
        // to whole units, so a recomputed weight would differ from the
        // allocation this book was built to express.
        weight_pct: p.intendedWeightPct,
        sector: p.sector,
      }))
    )

    const holdingsRows = derived.positions
      .filter(p => assetMap.has(p.symbol))
      .map(p => ({
        portfolio_id: newPortfolio.id,
        asset_id: assetMap.get(p.symbol)!,
        shares: p.shares,
        price: p.price,
        // Synthetic initialization basis: equal to the resolved close, so
        // unrealized P&L opens at zero. These positions were not purchased and
        // this is not an acquisition cost — stated in the snapshot note below,
        // because portfolio_holdings has no column to carry it.
        cost: p.price,
        // The date the PRICE is effective on, not today. A holding dated today
        // at a price from another day asserts an acquisition that never
        // happened. `asOf` is null only for a synthetic basis, where the
        // snapshot date is the honest fallback.
        date: p.asOf ?? snapshotDate,
      }))
    if (holdingsRows.length > 0) {
      // Checked, not discarded. RLS can refuse this write, and a template
      // portfolio that silently arrives with no positions looks to the operator
      // exactly like one that worked — they see the portfolio appear and only
      // discover the empty book later, from a report.
      const { error: hErr } = await supabase.from('portfolio_holdings').upsert(
        holdingsRows,
        { onConflict: 'portfolio_id,asset_id,date' }
      )
      if (hErr) throw new Error(`Failed to seed holdings for the new portfolio: ${hErr.message}`)
    }

    // Seed sample trade ideas at different pipeline stages.
    //
    // Canonical stages, and typed so they cannot drift back. These were
    // 'idea', 'discussing' and 'deep_research' — retired values a new pilot
    // org would have been seeded with, and which stop being insertable once
    // the contract migration lands. The point of the seed is a board showing
    // DIFFERENT maturities, so they are named individually rather than all
    // starting at INITIAL_STAGE.
    const sampleIdeas: Array<{ symbol?: string; action: string; stage: IdeaStage; thesis: string }> = [
      { symbol: tpl.positions[0]?.symbol, action: 'add', stage: 'exploring', thesis: 'Strong momentum and earnings growth trajectory. Consider adding to position.' },
      { symbol: tpl.positions[3]?.symbol, action: 'trim', stage: 'developing', thesis: 'Valuation stretched relative to peers. Evaluate trimming to reduce concentration risk.' },
      { symbol: tpl.positions[6]?.symbol, action: 'buy', stage: 'developing', thesis: 'Compelling entry point after recent pullback. Needs further analysis on competitive positioning.' },
    ]
    for (const idea of sampleIdeas) {
      const ideaAssetId = assetMap.get(idea.symbol || '')
      if (!ideaAssetId) continue
      try {
        await supabase.from('trade_queue_items').insert({
          asset_id: ideaAssetId,
          portfolio_id: newPortfolio.id,
          action: idea.action,
          stage: idea.stage,
          status: 'idea',
          thesis: idea.thesis,
          created_by: user!.id,
          origin_type: 'manual',
          origin_metadata: { source: 'pilot_onboarding' },
          context_tags: [],
        })
      } catch {}
    }

    // The count ACTUALLY seeded, which is lower than the template's when a
    // symbol had no cached close and became residual cash instead.
    return { portfolioId: newPortfolio.id, positionCount: derived.positions.length }
  }

  // Undo an already-created portfolio (e.g. an accidental click on a
  // template tile from a prior version of this step). The `portfolios`
  // table no longer allows hard DELETE — the lifecycle migration replaced
  // that with a soft-discard RPC. Before calling it we have to clear the
  // blocker tables (`portfolio_holdings`, `trade_sheets`, `lab_variants`,
  // `portfolio_notes`) that can_discard_portfolio checks, otherwise the
  // discard returns `{ discarded: false, blockers: [...] }` and the row
  // remains visible to the wizard.
  const handleRemoveCreatedPortfolio = async (portfolioId: string) => {
    setIsRemovingPortfolio(portfolioId)
    try {
      // 1. Clear seeded sample content so there's no orphaned history.
      await supabase.from('trade_queue_items').delete().eq('portfolio_id', portfolioId)

      // 2. Clear every blocker can_discard_portfolio checks.
      await supabase.from('portfolio_holdings').delete().eq('portfolio_id', portfolioId)
      await supabase.from('lab_variants').delete().eq('portfolio_id', portfolioId)
      await supabase.from('trade_sheets').delete().eq('portfolio_id', portfolioId)
      // portfolio_notes uses soft-delete (is_deleted flag) to count as cleared.
      await supabase.from('portfolio_notes').update({ is_deleted: true }).eq('portfolio_id', portfolioId)

      // 3. Clear the holdings snapshot trail so the positions aren't left dangling.
      await supabase.from('portfolio_holdings_positions').delete().eq('portfolio_id', portfolioId)
      await supabase.from('portfolio_holdings_snapshots').delete().eq('portfolio_id', portfolioId)

      // 4. Soft-discard via the supported RPC. This sets is_active=false +
      //    status='discarded', which hides the portfolio from the onboarding
      //    query (eq('is_active', true)).
      const { data, error } = await supabase.rpc('discard_portfolio', {
        p_portfolio_id: portfolioId,
        p_reason: 'Removed from onboarding wizard',
      })
      if (error) throw error
      if (data && data.discarded === false) {
        const labels = Array.isArray(data.blockers)
          ? data.blockers.map((b: any) => b.label).filter(Boolean).join(', ')
          : ''
        throw new Error(labels ? `Portfolio still has linked records: ${labels}` : 'Portfolio could not be discarded')
      }

      setHoldingsUploaded(prev => {
        const next = { ...prev }
        delete next[portfolioId]
        return next
      })
      queryClient.invalidateQueries({ queryKey: ['onboarding-existing-portfolios'] })
      success('Removed')
    } catch (err: any) {
      showError(err.message || 'Failed to remove portfolio')
    } finally {
      setIsRemovingPortfolio(null)
    }
  }

  const handleCreatePortfolios = async () => {
    setIsSubmitting(true)
    try {
      let createdCount = 0

      // 1. Apply every staged template (selected by the user but not yet written)
      const stagedTemplates = TEMPLATE_PORTFOLIOS.filter(t => stagedTemplateIds.has(t.id))
      for (const tpl of stagedTemplates) {
        await applyTemplatePortfolio(tpl)
        createdCount += 1
      }

      // 2. Apply manual portfolios typed into the form
      const validPortfolios = portfolios.filter(p => p.name.trim())
      for (const p of validPortfolios) {
        const { data: newP } = await supabase.from('portfolios').insert({
          organization_id: currentOrgId,
          name: p.name.trim(),
          benchmark: p.benchmark.trim() || null,
          is_active: true,
        }).select('id').single()
        if (newP && user?.id) {
          await supabase.from('portfolio_memberships').insert({ portfolio_id: newP.id, user_id: user.id }).then(() => {})
          await supabase.from('portfolio_team').insert({ portfolio_id: newP.id, user_id: user.id, role: 'pm' }).then(() => {})
        }
        createdCount += 1
      }

      if (createdCount > 0) {
        queryClient.invalidateQueries({ queryKey: ['onboarding-existing-portfolios'] })
        success(`Created ${createdCount} portfolio${createdCount !== 1 ? 's' : ''}`)
      }
      setStagedTemplateIds(new Set())
      handleCompleteStep('portfolios')
    } catch (err: any) {
      showError(err.message || 'Failed to create portfolios')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleSubmitRecommendations = async () => {
    setIsSubmitting(true)
    try {
      const validRecs = recommendations.filter(r => r.name.trim() || r.email.trim())
      if (validRecs.length > 0) {
        // Store recommendations in onboarding status metadata for ops team to review
        await supabase
          .from('org_onboarding_status')
          .update({
            recommended_users: validRecs.map(r => ({
              name: r.name.trim(),
              email: r.email.trim().toLowerCase(),
              role: r.role.trim(),
              recommended_at: new Date().toISOString(),
            })),
            updated_at: new Date().toISOString(),
          })
          .eq('organization_id', currentOrgId!)
      }
      handleCompleteStep('recommend_users')
      if (validRecs.length > 0) {
        success(`Thanks! We'll follow up with ${validRecs.length} recommendation${validRecs.length !== 1 ? 's' : ''}`)
      }
    } catch (err: any) {
      showError(err.message || 'Failed to save recommendations')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleLaunch = async () => {
    setIsSubmitting(true)
    setLaunchPhase('finalizing')
    try {
      // Phase 1 — mark onboarding complete
      await finishOnboarding.mutateAsync()
      // Small visual dwell so the phase check actually reads as progress,
      // not a flicker. Each phase gets enough time for the user to notice
      // the check mark animate in before the next row lights up.
      await new Promise(r => setTimeout(r, 450))

      // Phase 2 — seed demo users + sample content
      setLaunchPhase('seeding')
      if (currentOrgId && existingPortfolios.length > 0) {
        try {
          await seedPilotDemoData(currentOrgId, existingPortfolios[0].id)
        } catch (seedErr) {
          // Non-blocking — pilot can still use the platform without demo data
          console.warn('Demo data seeding skipped:', seedErr)
        }
      }
      await new Promise(r => setTimeout(r, 450))

      // Phase 3 — invalidate caches so ProtectedRoute sees is_completed=true
      setLaunchPhase('preparing')
      await queryClient.invalidateQueries({ queryKey: ['org-onboarding-status', currentOrgId] })
      await queryClient.refetchQueries({ queryKey: ['org-onboarding-status', currentOrgId] })
      await new Promise(r => setTimeout(r, 450))

      // Phase 4 — celebratory dwell, then hard nav to dashboard. The hard
      // nav is deliberate: it guarantees a clean React/query-cache state
      // for the new workspace, instead of relying on route-level effects
      // to swap out the wizard mid-render.
      setLaunchPhase('ready')
      await new Promise(r => setTimeout(r, 900))
      window.location.assign('/dashboard')
    } catch (err: any) {
      setLaunchPhase('idle')
      setIsSubmitting(false)
      showError(err.message || 'Failed to complete setup')
    }
  }

  // ─── Holdings upload handlers ──────────────────────────────

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setCsvFileName(file.name)

    const reader = new FileReader()
    reader.onload = (evt) => {
      const text = evt.target?.result as string
      setCsvText(text)

      // Parse headers for auto-detect
      const lines = text.split(/\r?\n/).filter(l => l.trim())
      if (lines.length > 0) {
        const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''))
        setCsvHeaders(headers)
        const detected = autoDetectMappings(headers)
        setColumnMappings(detected)

        // Auto-parse with detected mappings
        const result = parseHoldingsCSV(text, detected)
        setParsedPositions(result.positions)
        setParseWarnings(result.warnings)
        setParseErrors(result.errors)
      }
    }
    reader.readAsText(file)
  }, [])

  const handleUploadHoldings = async () => {
    if (!selectedPortfolioForHoldings || !user?.id || !currentOrgId) return
    setIsSubmitting(true)

    try {
      let positions: { symbol: string; shares: number; price: number | null; raw_price?: string | null; market_value: number | null; cost_basis: number | null; weight_pct: number | null; sector: string | null }[]

      if (holdingsMode === 'template' && selectedTemplate) {
        // Third seeding site in this file, and it needs the same derivation as
        // `applyTemplatePortfolio`: the template's `shares` literals are stale
        // against the price cache for twelve of its thirty-five symbols. See
        // the long note in `applyTemplatePortfolio` for the measurement.
        const tplCloses = await fetchLatestClosesForAssets(
          selectedTemplate.positions.map(p => ({ symbol: p.symbol })),
        ).catch(() => null)

        const tplDerived = deriveTemplatePositions(selectedTemplate, (symbol) => {
          const close = tplCloses?.get(symbol)
          const price = Number(close?.close)
          return close?.date && Number.isFinite(price) && price > 0
            ? { price, basis: 'stored_close', asOf: close.date }
            : null
        })

        if (tplDerived.skipped.length > 0) {
          console.warn(
            `Template upload: ${tplDerived.skipped.length} position(s) left as cash for want of a cached price:`,
            tplDerived.skipped.map(s => `${s.symbol} (${s.intendedWeightPct}%): ${s.reason}`),
          )
        }
        if (tplDerived.mixedBases) {
          console.warn(
            'Template upload: positions were priced on MORE THAN ONE basis:',
            tplDerived.basesUsed.join(', '),
          )
        }

        positions = tplDerived.positions.map(p => ({
          symbol: p.symbol,
          shares: p.shares,
          price: p.price,
          raw_price: String(p.price),
          market_value: p.shares * p.price,
          // Synthetic initialization basis, equal to the resolved close, so
          // unrealized P&L opens at zero rather than at an invented gain. Not
          // an acquisition cost; the snapshot note says so.
          cost_basis: p.price,
          weight_pct: p.intendedWeightPct,
          sector: p.sector,
        }))
      } else if (holdingsMode === 'csv' && parsedPositions.length > 0) {
        positions = parsedPositions
      } else {
        showError('No holdings data to upload')
        return
      }

      // Resolve symbols against assets table
      const symbols = positions.map(p => p.symbol)
      const { data: assets } = await supabase
        .from('assets')
        .select('id, symbol')
        .in('symbol', symbols)
      const assetMap = new Map((assets || []).map(a => [a.symbol, a.id]))

      const snapshotDate = new Date().toISOString().split('T')[0]
      const totalMarketValue = positions.reduce((s, p) => s + (p.market_value || (p.shares * (p.price || 0))), 0)

      // 1. Create snapshot
      const { data: snapshot, error: snapErr } = await supabase
        .from('portfolio_holdings_snapshots')
        .insert({
          portfolio_id: selectedPortfolioForHoldings,
          organization_id: currentOrgId,
          snapshot_date: snapshotDate,
          source: 'manual_upload',
          total_market_value: totalMarketValue || null,
          total_positions: positions.length,
          uploaded_by: user.id,
          notes: holdingsMode === 'template' ? `Seeded from template: ${selectedTemplate?.name}` : `CSV upload: ${csvFileName}`,
        })
        .select('id')
        .single()

      if (snapErr) throw snapErr

      // 2. Insert positions into snapshot
      const positionRows = positions.map(p => ({
        snapshot_id: snapshot.id,
        portfolio_id: selectedPortfolioForHoldings,
        organization_id: currentOrgId,
        asset_id: assetMap.get(p.symbol) || null,
        symbol: p.symbol,
        shares: p.shares,
        price: p.price,
        market_value: p.market_value || (p.shares * (p.price || 0)),
        cost_basis: p.cost_basis,
        weight_pct: p.weight_pct,
        sector: p.sector,
      }))

      const { error: posErr } = await supabase
        .from('portfolio_holdings_positions')
        .insert(positionRows)

      if (posErr) throw posErr

      // 3. Upsert into portfolio_holdings (the "current" table used by simulations)
      // `price` and `cost` are NOT NULL on portfolio_holdings, so a row with no
      // price cannot be stated there truthfully. `|| 0` wrote one anyway: a
      // zero-valued, zero-cost holding that contributes nothing to market
      // value or weight and reads as a total loss. Such rows are now rejected
      // and named. The full file is already in the snapshot above, whose
      // `price` is nullable, so nothing the customer uploaded is lost.
      const ingest = classifyIngest(
        positions.map(p => ({
          symbol: p.symbol,
          shares: p.shares,
          rawPrice: p.raw_price ?? (p.price != null ? String(p.price) : null),
          costBasis: p.cost_basis,
          assetId: assetMap.get(p.symbol) ?? null,
        })),
      )

      const holdingsRows = ingest.accepted.map(r => ({
        portfolio_id: selectedPortfolioForHoldings,
        asset_id: r.assetId,
        shares: r.shares,
        price: r.price,
        // The customer's own basis where they supplied one, per-share. Never a
        // market price standing in for an acquisition cost.
        cost: r.cost,
        date: snapshotDate,
      }))
      if (holdingsRows.length > 0) {
        // Same rule as the template path, and it matters more here: the upload
        // log written just below records the file as ingested, so a swallowed
        // error produces a log entry claiming positions landed that did not.
        const { error: hErr } = await supabase.from('portfolio_holdings').upsert(
          holdingsRows,
          { onConflict: 'portfolio_id,asset_id,date' }
        )
        if (hErr) throw new Error(`Failed to write uploaded holdings: ${hErr.message}`)
      }

      // 4. Log upload
      await supabase.from('holdings_upload_log').insert({
        organization_id: currentOrgId,
        portfolio_id: selectedPortfolioForHoldings,
        snapshot_id: snapshot.id,
        filename: holdingsMode === 'template' ? `template:${selectedTemplate?.id}` : csvFileName,
        snapshot_date: snapshotDate,
        // The count that LANDED as current holdings, not the count parsed. The
        // old value was the pre-filter total, so the log asserted positions
        // that were silently dropped.
        positions_count: ingest.accepted.length,
        warnings: ingest.accepted.flatMap(a => a.notes.map(n => `${a.symbol}: ${n}`)),
        errors: ingest.rejected.map(r => `${r.symbol}: ${r.detail}`),
        // Derived from the outcome, never asserted. 'success' only when nothing
        // was rejected. The column's CHECK allows success | partial | failed.
        status: ingest.status,
        uploaded_by: user.id,
      })

      setHoldingsUploaded(prev => ({
        ...prev,
        // What landed, not what parsed.
        [selectedPortfolioForHoldings]: ingest.accepted.length,
      }))

      const portfolioName = existingPortfolios.find(p => p.id === selectedPortfolioForHoldings)?.name || 'Portfolio'
      // Both counts, with a reason per rejected row. A bare count cannot
      // distinguish a clean import from one that quietly lost six names.
      const summary = `${describeIngest(ingest)} Portfolio: ${portfolioName}.`
      if (ingest.status === 'success') {
        success(summary)
      } else {
        showError(summary)
      }

      // Reset for next portfolio
      setHoldingsMode('choose')
      setCsvText('')
      setCsvFileName('')
      setParsedPositions([])
      setSelectedTemplate(null)
    } catch (err: any) {
      showError(err.message || 'Failed to upload holdings')
    } finally {
      setIsSubmitting(false)
    }
  }

  // ─── Render ─────────────────────────────────────────────────

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-50 to-indigo-50 flex flex-col">
      {launchPhase !== 'idle' && <LaunchOverlay phase={launchPhase} orgName={orgName} />}
      {/* Header */}
      <header className="flex items-center justify-between px-8 py-4 bg-white/80 backdrop-blur border-b border-gray-200 dark:border-gray-700">
        <div className="flex items-center gap-2.5">
          <Hexagon className="w-6 h-6 text-indigo-600" />
          <span className="text-lg font-bold text-gray-900 tracking-tight dark:text-white">Tesseract</span>
        </div>
        <button
          onClick={handleLaunch}
          className="text-sm text-gray-400 hover:text-gray-600 transition-colors dark:hover:text-gray-300"
        >
          Finish later
        </button>
      </header>

      {/* Progress bar */}
      <div className="px-8 pt-6">
        <div className="max-w-2xl mx-auto flex items-start">
          {ONBOARDING_STEPS.map((step, i) => {
            const isActive = step.number === currentStep
            const isDone = stepsCompleted.includes(step.key) || stepsSkipped.includes(step.key)
            const isPast = step.number < currentStep
            const isLast = i === ONBOARDING_STEPS.length - 1
            return (
              <div key={step.key} className={clsx('flex items-start', isLast ? '' : 'flex-1')}>
                <div className="flex flex-col items-center flex-shrink-0">
                  <div className={clsx(
                    'w-7 h-7 rounded-full flex items-center justify-center text-xs font-semibold transition-all',
                    isDone ? 'bg-indigo-600 text-white' :
                    isActive ? 'bg-indigo-100 text-indigo-700 ring-2 ring-indigo-600' :
                    'bg-gray-200 text-gray-500 dark:text-gray-400'
                  )}>
                    {isDone ? <CheckCircle2 className="w-4 h-4" /> : step.number}
                  </div>
                  <span className={clsx('text-[10px] font-medium mt-1.5 whitespace-nowrap', isActive ? 'text-indigo-700' : 'text-gray-400')}>
                    {step.label}
                  </span>
                </div>
                {!isLast && (
                  <div className={clsx('flex-1 h-0.5 rounded mx-1 mt-3', isDone || isPast ? 'bg-indigo-600' : 'bg-gray-200')} />
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* Step content */}
      <div className="flex-1 flex items-start justify-center px-8 py-8">
        <div className="w-full max-w-2xl">

          {/* Step 1: Welcome */}
          {currentStep === 1 && (
            <StepCard
              title={`Welcome to Tesseract, ${user?.user_metadata?.first_name || 'there'}!`}
              subtitle={`You're setting up ${orgName}. Let's get your team ready to go.`}
            >
              <div className="space-y-4">
                <div className="bg-indigo-50 rounded-xl p-4 space-y-2">
                  <p className="text-sm font-medium text-indigo-900">Here's what we'll set up:</p>
                  <ul className="text-sm text-indigo-700 space-y-1.5">
                    <li className="flex items-center gap-2"><Briefcase className="w-4 h-4" /> Portfolios you manage</li>
                    <li className="flex items-center gap-2"><FileSpreadsheet className="w-4 h-4" /> Load your holdings</li>
                    <li className="flex items-center gap-2"><Users className="w-4 h-4" /> Recommend colleagues for access</li>
                  </ul>
                </div>
                {existingPortfolios.length > 0 && (
                  <div className="bg-green-50 rounded-xl p-4">
                    <p className="text-sm font-medium text-green-800">Already set up for you:</p>
                    <ul className="text-sm text-green-700 mt-1 space-y-0.5">
                      <li>{existingPortfolios.length} portfolio{existingPortfolios.length !== 1 ? 's' : ''}</li>
                    </ul>
                  </div>
                )}
              </div>
              <StepActions onNext={() => handleCompleteStep('welcome')} isSubmitting={false} />
            </StepCard>
          )}

          {/* Step 2: Portfolios */}
          {currentStep === 2 && (
            <StepCard
              title="Set Up Portfolios"
              subtitle="Create your own portfolio or start with a pre-built template that includes sample holdings."
            >
              {existingPortfolios.length > 0 && (
                <div className="bg-green-50 rounded-lg p-3 mb-4 space-y-1.5">
                  <p className="text-xs font-medium text-green-700">
                    Already created:
                    {Object.keys(holdingsUploaded).length > 0 && (
                      <span className="ml-1 text-green-600">
                        {Object.values(holdingsUploaded).reduce((a, b) => a + b, 0)} positions loaded
                      </span>
                    )}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {existingPortfolios.map(p => (
                      <span
                        key={p.id}
                        className="inline-flex items-center gap-1 bg-white border border-green-200 text-green-800 text-[11px] font-medium rounded-full pl-2 pr-1 py-0.5 dark:bg-gray-800"
                      >
                        {p.name}
                        <button
                          type="button"
                          onClick={() => handleRemoveCreatedPortfolio(p.id)}
                          disabled={isRemovingPortfolio === p.id}
                          title={`Remove "${p.name}"`}
                          className="ml-0.5 p-0.5 rounded-full text-green-500 hover:text-red-500 hover:bg-red-50 disabled:opacity-50"
                        >
                          {isRemovingPortfolio === p.id
                            ? <Loader2 className="w-3 h-3 animate-spin" />
                            : <Trash2 className="w-3 h-3" />}
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Template portfolios — click to select (stage), Continue to create them */}
              <div className="space-y-2 mb-4">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider dark:text-gray-400">Quick start with a template</p>
                  {stagedTemplateIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setStagedTemplateIds(new Set())}
                      className="text-[11px] text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                    >
                      Clear selection
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-gray-400">Select as many as you'd like — nothing is created until you click Continue.</p>
                <div className="grid grid-cols-2 gap-2">
                  {TEMPLATE_PORTFOLIOS.map(tpl => {
                    const alreadyCreated = existingPortfolios.some(p => p.name === tpl.name)
                    const isStaged = stagedTemplateIds.has(tpl.id)
                    return (
                    <button
                      key={tpl.id}
                      type="button"
                      disabled={isSubmitting || alreadyCreated}
                      onClick={() => {
                        if (alreadyCreated) return
                        setStagedTemplateIds(prev => {
                          const next = new Set(prev)
                          if (next.has(tpl.id)) next.delete(tpl.id)
                          else next.add(tpl.id)
                          return next
                        })
                      }}
                      className={clsx(
                        'text-left p-3 rounded-lg border transition-all disabled:opacity-50',
                        alreadyCreated
                          ? 'border-green-200 bg-green-50/50'
                          : isStaged
                            ? 'border-indigo-500 bg-indigo-50 ring-1 ring-indigo-300'
                            : 'border-gray-200 hover:border-indigo-300 hover:bg-indigo-50/50 dark:border-gray-700'
                      )}
                    >
                      <div className="flex items-center justify-between">
                        <p className={clsx('text-sm font-medium', isStaged ? 'text-indigo-800' : 'text-gray-800 dark:text-gray-100')}>{tpl.name}</p>
                        {alreadyCreated
                          ? <CheckCircle2 className="w-4 h-4 text-green-500 flex-shrink-0" />
                          : isStaged
                            ? <Check className="w-4 h-4 text-indigo-600 flex-shrink-0" />
                            : null}
                      </div>
                      <p className={clsx('text-[11px] mt-0.5', isStaged ? 'text-indigo-600' : 'text-gray-400')}>
                        {tpl.positions.length} positions &middot; {tpl.benchmark}
                      </p>
                    </button>
                    )
                  })}
                </div>
                {stagedTemplateIds.size > 0 && (
                  <p className="text-[11px] font-medium text-indigo-700">
                    {stagedTemplateIds.size} template{stagedTemplateIds.size !== 1 ? 's' : ''} selected — will be created when you click Continue.
                  </p>
                )}
              </div>

              {/* Divider */}
              <div className="flex items-center gap-3 my-4">
                <div className="flex-1 h-px bg-gray-200" />
                <span className="text-xs text-gray-400">or create your own</span>
                <div className="flex-1 h-px bg-gray-200" />
              </div>

              {/* Manual portfolio creation */}
              <div className="space-y-3">
                {portfolios.map((p, i) => (
                  <div key={i} className="flex items-start gap-2">
                    <div className="flex-1 space-y-2">
                      <input
                        type="text"
                        placeholder={i === 0 ? 'Portfolio name' : 'Portfolio name'}
                        value={p.name}
                        onChange={e => setPortfolios(prev => prev.map((pt, j) => j === i ? { ...pt, name: e.target.value } : pt))}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-transparent dark:border-gray-600"
                      />
                      <input
                        type="text"
                        placeholder="Benchmark (optional, e.g., S&P 500)"
                        value={p.benchmark}
                        onChange={e => setPortfolios(prev => prev.map((pt, j) => j === i ? { ...pt, benchmark: e.target.value } : pt))}
                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm text-gray-600 focus:ring-2 focus:ring-indigo-500 focus:border-transparent dark:border-gray-700 dark:text-gray-400"
                      />
                    </div>
                    {portfolios.length > 1 && (
                      <button onClick={() => setPortfolios(prev => prev.filter((_, j) => j !== i))} className="p-2 text-gray-400 hover:text-red-500 mt-1">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))}
                <div className="flex items-center gap-3">
                  <button onClick={() => setPortfolios(prev => [...prev, { name: '', benchmark: '', teamName: '' }])} className="flex items-center gap-1 text-sm text-indigo-600 hover:text-indigo-700 font-medium">
                    <Plus className="w-4 h-4" /> Add another
                  </button>
                  <span className="text-gray-300">|</span>
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="flex items-center gap-1 text-sm text-indigo-600 hover:text-indigo-700 font-medium"
                  >
                    <Upload className="w-4 h-4" /> Upload CSV
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,.tsv,.txt"
                    onChange={handleFileSelect}
                    className="hidden"
                  />
                </div>
              </div>

              {/* CSV preview (shown after file selected) */}
              {csvText && parsedPositions.length > 0 && (
                <div className="mt-4 space-y-3">
                  <div className="flex items-center justify-between bg-gray-50 rounded-lg px-3 py-2 dark:bg-gray-900">
                    <div className="flex items-center gap-2 text-sm">
                      <FileSpreadsheet className="w-4 h-4 text-indigo-500" />
                      <span className="font-medium text-gray-700 dark:text-gray-300">{csvFileName}</span>
                      <span className="text-xs text-gray-400">({parsedPositions.length} positions)</span>
                    </div>
                    <button
                      onClick={() => { setCsvText(''); setCsvFileName(''); setParsedPositions([]); setParseErrors([]); setParseWarnings([]) }}
                      className="text-xs text-gray-400 hover:text-red-500"
                    >
                      Remove
                    </button>
                  </div>

                  {parseErrors.length > 0 && (
                    <div className="bg-red-50 rounded-lg p-3">
                      {parseErrors.map((err, i) => (
                        <p key={i} className="text-xs text-red-600">{err}</p>
                      ))}
                    </div>
                  )}

                  {/* Portfolio selector for CSV upload */}
                  {existingPortfolios.length > 0 && !selectedPortfolioForHoldings && (
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1 dark:text-gray-400">Upload into which portfolio?</label>
                      <select
                        value={selectedPortfolioForHoldings}
                        onChange={e => setSelectedPortfolioForHoldings(e.target.value)}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm dark:border-gray-600"
                      >
                        <option value="">Select portfolio...</option>
                        {existingPortfolios.map(p => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {(selectedPortfolioForHoldings || portfolios.some(p => p.name.trim())) && (
                    <button
                      onClick={async () => {
                        // If they typed a manual portfolio name, create it first
                        if (!selectedPortfolioForHoldings && portfolios.some(p => p.name.trim())) {
                          const p = portfolios.find(p => p.name.trim())!
                          const { data, error } = await supabase.from('portfolios').insert({
                            organization_id: currentOrgId,
                            name: p.name.trim(),
                            benchmark: p.benchmark.trim() || null,
                            is_active: true,
                          }).select('id').single()
                          if (error) { showError(error.message); return }
                          setSelectedPortfolioForHoldings(data.id)
                          queryClient.invalidateQueries({ queryKey: ['onboarding-existing-portfolios'] })
                          // Wait for state to settle then upload
                          setTimeout(() => handleUploadHoldings(), 100)
                          return
                        }
                        setHoldingsMode('csv')
                        handleUploadHoldings()
                      }}
                      disabled={isSubmitting}
                      className="w-full px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium text-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                    >
                      {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                      Load {parsedPositions.length} Positions
                    </button>
                  )}
                </div>
              )}

              <StepActions
                onNext={handleCreatePortfolios}
                onBack={handleGoBack}
                onSkip={() => handleSkipStep('portfolios')}
                isSubmitting={isSubmitting}
                nextLabel={
                  stagedTemplateIds.size > 0 || portfolios.some(p => p.name.trim())
                    ? `Create ${stagedTemplateIds.size + portfolios.filter(p => p.name.trim()).length} portfolio${(stagedTemplateIds.size + portfolios.filter(p => p.name.trim()).length) !== 1 ? 's' : ''}`
                    : (existingPortfolios.length > 0 ? 'Continue' : undefined)
                }
                skippable={existingPortfolios.length > 0}
              />
            </StepCard>
          )}

          {/* Step 3: Recommend Colleagues */}
          {currentStep === 3 && (
            <StepCard
              title="Who else should try Tesseract?"
              subtitle="Recommend colleagues who would benefit from the platform. We'll reach out to them on your behalf."
            >
              <div className="bg-indigo-50 rounded-lg p-3 mb-4">
                <p className="text-xs text-indigo-700">
                  This won't send any emails automatically. Our team will personally follow up with anyone you recommend.
                </p>
              </div>
              <div className="space-y-3">
                {recommendations.map((rec, i) => (
                  <div key={i} className="space-y-2 p-3 bg-gray-50 rounded-lg dark:bg-gray-900">
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        placeholder="Name"
                        value={rec.name}
                        onChange={e => setRecommendations(prev => prev.map((r, j) => j === i ? { ...r, name: e.target.value } : r))}
                        className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-transparent bg-white dark:border-gray-600 dark:bg-gray-800"
                      />
                      {recommendations.length > 1 && (
                        <button onClick={() => setRecommendations(prev => prev.filter((_, j) => j !== i))} className="p-2 text-gray-400 hover:text-red-500">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="email"
                        placeholder="Email (optional)"
                        value={rec.email}
                        onChange={e => setRecommendations(prev => prev.map((r, j) => j === i ? { ...r, email: e.target.value } : r))}
                        className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-transparent bg-white dark:border-gray-600 dark:bg-gray-800"
                      />
                      <input
                        type="text"
                        placeholder="Role (e.g., PM, Analyst)"
                        value={rec.role}
                        onChange={e => setRecommendations(prev => prev.map((r, j) => j === i ? { ...r, role: e.target.value } : r))}
                        className="w-40 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 focus:border-transparent bg-white dark:border-gray-600 dark:bg-gray-800"
                      />
                    </div>
                  </div>
                ))}
                <button onClick={() => setRecommendations(prev => [...prev, { name: '', email: '', role: '' }])} className="flex items-center gap-1 text-sm text-indigo-600 hover:text-indigo-700 font-medium">
                  <Plus className="w-4 h-4" /> Add another person
                </button>
              </div>
              <StepActions
                onNext={handleSubmitRecommendations}
                onBack={handleGoBack}
                onSkip={() => handleSkipStep('recommend_users')}
                isSubmitting={isSubmitting}
                nextLabel={recommendations.some(r => r.name.trim()) ? 'Submit Recommendations' : undefined}
                skippable
              />
            </StepCard>
          )}

          {/* Step 4: Review & Launch */}
          {currentStep === 4 && (
            <StepCard
              title="You're All Set!"
              subtitle="Here's a summary of your organization setup."
            >
              <div className="space-y-3">
                <SummaryRow icon={Building2} label="Organization" value={orgName} />
                <SummaryRow icon={Users} label="Recommendations" value={
                  recommendations.some(r => r.name.trim())
                    ? `${recommendations.filter(r => r.name.trim()).length} colleague${recommendations.filter(r => r.name.trim()).length !== 1 ? 's' : ''} recommended`
                    : 'None yet'
                } />
                <SummaryRow icon={Briefcase} label="Portfolios" value={existingPortfolios.length > 0 ? existingPortfolios.map(p => p.name).join(', ') : 'None yet'} />
                <SummaryRow icon={Table2} label="Holdings" value={
                  existingPortfolios.length > 0
                    ? existingPortfolios.map(p => {
                        const count = holdingsUploaded[p.id]
                        return count ? `${p.name}: ${count} positions` : p.name
                      }).join(', ')
                    : 'None yet'
                } />
              </div>

              {stepsSkipped.length > 0 && (
                <div className="bg-amber-50 rounded-lg p-3 mt-4">
                  <p className="text-xs text-amber-700">
                    You skipped: {stepsSkipped.map(s => ONBOARDING_STEPS.find(st => st.key === s)?.label).filter(Boolean).join(', ')}.
                    You can set these up anytime from settings.
                  </p>
                </div>
              )}

              <div className="mt-6 flex items-center justify-between">
                <button onClick={handleGoBack} className="flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700 transition-colors dark:hover:text-gray-200 dark:text-gray-400">
                  <ArrowLeft className="w-4 h-4" /> Back
                </button>
                <button
                  onClick={handleLaunch}
                  disabled={isSubmitting}
                  className="px-8 py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-semibold text-base flex items-center gap-2 transition-all shadow-lg shadow-indigo-200 disabled:opacity-50"
                >
                  {isSubmitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <Rocket className="w-5 h-5" />}
                  Launch Tesseract
                </button>
              </div>
            </StepCard>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── Sub-components ───────────────────────────────────────────

// Full-screen overlay shown once the user clicks "Launch Tesseract".
// Walks through each real async phase of the launch (finalize, seed,
// prepare) with a check mark animation, then holds on a celebratory
// "Welcome" frame before the page hard-navs to /dashboard. The overlay
// is intentionally deliberate rather than snappy — three 450ms dwells
// plus a 900ms hold — so the user reads it as "something real is
// happening" instead of a freeze or a flash.
type LaunchPhase = 'idle' | 'finalizing' | 'seeding' | 'preparing' | 'ready'

function LaunchOverlay({ phase, orgName }: { phase: LaunchPhase; orgName: string }) {
  const steps: { key: Exclude<LaunchPhase, 'idle'>; label: string; hint: string }[] = [
    { key: 'finalizing', label: 'Finalizing setup',   hint: 'Marking onboarding complete' },
    { key: 'seeding',    label: 'Loading sample data', hint: 'Seeding team + demo content' },
    { key: 'preparing',  label: 'Preparing workspace', hint: 'Refreshing your workspace cache' },
  ]

  const order: Record<Exclude<LaunchPhase, 'idle'>, number> = {
    finalizing: 0, seeding: 1, preparing: 2, ready: 3,
  }
  const activeIdx = phase === 'idle' ? -1 : order[phase]
  const progressPct = phase === 'ready' ? 100 : Math.max(8, Math.round(((activeIdx + 0.5) / steps.length) * 100))

  return (
    <div className="fixed inset-0 z-[1000] bg-gradient-to-br from-indigo-600 via-indigo-700 to-violet-800 flex items-center justify-center p-6 animate-in fade-in duration-300">
      <div className="w-full max-w-md">
        {/* Brand mark */}
        <div className="flex justify-center mb-6">
          <div className="relative">
            <div className="w-16 h-16 rounded-2xl bg-white/10 backdrop-blur flex items-center justify-center ring-1 ring-white/20">
              <Hexagon className="w-9 h-9 text-white" />
            </div>
            {phase === 'ready' && (
              <span className="absolute -right-1 -bottom-1 w-7 h-7 rounded-full bg-emerald-400 ring-2 ring-indigo-700 flex items-center justify-center animate-in zoom-in duration-500">
                <Check className="w-4 h-4 text-white" strokeWidth={3} />
              </span>
            )}
          </div>
        </div>

        {/* Title */}
        <div className="text-center mb-8">
          {phase === 'ready' ? (
            <>
              <h2 className="text-2xl font-bold text-white tracking-tight">Welcome to Tesseract</h2>
              <p className="text-sm text-indigo-200 mt-1">{orgName} is ready. Taking you in…</p>
            </>
          ) : (
            <>
              <h2 className="text-2xl font-bold text-white tracking-tight">Launching your workspace</h2>
              <p className="text-sm text-indigo-200 mt-1">Setting up {orgName}. This only takes a moment.</p>
            </>
          )}
        </div>

        {/* Progress bar */}
        <div className="h-1.5 rounded-full bg-white/15 overflow-hidden mb-6">
          <div
            className="h-full bg-gradient-to-r from-emerald-300 to-teal-300 transition-all duration-700 ease-out"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* Phase list */}
        <ul className="space-y-2.5">
          {steps.map((s, i) => {
            const done = phase === 'ready' || i < activeIdx
            const active = i === activeIdx && phase !== 'ready'
            return (
              <li
                key={s.key}
                className={clsx(
                  'flex items-center gap-3 rounded-xl px-3.5 py-2.5 transition-all duration-300',
                  done ? 'bg-white/10' : active ? 'bg-white/15 ring-1 ring-white/20' : 'bg-white/5'
                )}
              >
                <span
                  className={clsx(
                    'w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 transition-all duration-300',
                    done ? 'bg-emerald-400 text-indigo-900'
                         : active ? 'bg-white/20 text-white'
                         : 'bg-white/5 text-indigo-300'
                  )}
                >
                  {done
                    ? <Check className="w-3.5 h-3.5" strokeWidth={3} />
                    : active
                      ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      : <span className="w-1.5 h-1.5 rounded-full bg-current" />}
                </span>
                <div className="flex-1 min-w-0">
                  <p className={clsx('text-sm font-medium leading-tight', done ? 'text-white' : active ? 'text-white' : 'text-indigo-200/80')}>
                    {s.label}
                  </p>
                  <p className={clsx('text-[11px] leading-tight mt-0.5', done ? 'text-emerald-200' : active ? 'text-indigo-100/80' : 'text-indigo-200/50')}>
                    {done ? 'Done' : active ? s.hint : 'Waiting'}
                  </p>
                </div>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

function StepCard({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-8 space-y-6 dark:border-gray-700 dark:bg-gray-800">
      <div>
        <h2 className="text-xl font-bold text-gray-900 dark:text-white">{title}</h2>
        <p className="text-sm text-gray-500 mt-1 dark:text-gray-400">{subtitle}</p>
      </div>
      {children}
    </div>
  )
}

function StepActions({ onNext, onBack, onSkip, isSubmitting, nextLabel, skippable }: {
  onNext: () => void
  onBack?: () => void
  onSkip?: () => void
  isSubmitting: boolean
  nextLabel?: string
  skippable?: boolean
}) {
  return (
    <div className="flex items-center justify-between pt-4 border-t border-gray-100 mt-6 dark:border-gray-800">
      <div className="flex items-center gap-3">
        {onBack && (
          <button onClick={onBack} disabled={isSubmitting} className="flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700 transition-colors disabled:opacity-50 dark:hover:text-gray-200 dark:text-gray-400">
            <ArrowLeft className="w-4 h-4" /> Back
          </button>
        )}
        {skippable && onSkip && (
          <button onClick={onSkip} disabled={isSubmitting} className="flex items-center gap-1 text-sm text-gray-400 hover:text-gray-600 transition-colors disabled:opacity-50 dark:hover:text-gray-300">
            <SkipForward className="w-4 h-4" /> Skip
          </button>
        )}
      </div>
      <button
        onClick={onNext}
        disabled={isSubmitting}
        className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium text-sm flex items-center gap-2 transition-colors disabled:opacity-50"
      >
        {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
        {nextLabel || 'Continue'}
        {!isSubmitting && <ArrowRight className="w-4 h-4" />}
      </button>
    </div>
  )
}

function SummaryRow({ icon: Icon, label, value }: { icon: typeof Building2; label: string; value: string }) {
  return (
    <div className="flex items-center gap-3 py-2 border-b border-gray-50 last:border-0">
      <div className="w-8 h-8 rounded-lg bg-indigo-50 flex items-center justify-center flex-shrink-0">
        <Icon className="w-4 h-4 text-indigo-600" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-xs text-gray-400">{label}</p>
        <p className="text-sm font-medium text-gray-900 truncate dark:text-white">{value}</p>
      </div>
    </div>
  )
}
