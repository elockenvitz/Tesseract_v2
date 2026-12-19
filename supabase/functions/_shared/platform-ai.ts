/**
 * Platform-funded AI: the entitlement decision, as pure functions.
 *
 * This is extracted rather than inlined in ai-chat for the reason
 * `_shared/outbound-url.ts` and calendar-sync's `authorize.ts` were:
 * the decision is the security property, and a security property that
 * can only be tested by re-implementing it in the test is not tested.
 * A re-implementation drifts silently and keeps passing.
 *
 * Everything here is deliberately pure and synchronous. The IO -- the
 * two RPCs -- stays in the handler, so these can be driven directly
 * over every shape of input including the ones that are hard to
 * provoke against a live database.
 *
 * WHAT THIS MODULE DOES NOT DO: it never sees, returns or logs a
 * credential. It answers "is this organization entitled, and to which
 * model", and the handler selects the key afterwards. Keeping the key
 * out of this file is what makes it safe to test exhaustively.
 */

export interface PlatformAIConfig {
  platform_ai_enabled?: boolean | null
  platform_provider?: string | null
  platform_model?: string | null
  allow_byok?: boolean | null
  platform_model_allowlist?: string[] | null
}

export interface PlatformEntitlement {
  platform_ai_enabled?: boolean | null
  monthly_budget_usd?: number | null
  monthly_request_limit?: number | null
  model_allowlist?: string[] | null
}

export type EntitlementDenial =
  | 'global_switch_off'
  | 'no_organization'
  | 'not_entitled'
  | 'resolver_error'
  | 'no_platform_key'

export interface PlatformAccess {
  entitled: boolean
  reason: EntitlementDenial | 'ok'
}

/**
 * Is this organization allowed to spend the platform's money?
 *
 * Five separate ways to say no, each named, because "false" with no
 * reason is what makes an entitlement bug take a day to find. Every
 * one of them is a DEFAULT: the function returns entitled only on the
 * single path where every condition is explicitly satisfied.
 *
 * `resolverFailed` is a parameter rather than an exception because a
 * failed lookup must be a refusal, not a pass and not a crash. A
 * database blip that read as "entitled" would be unmetered spend; one
 * that read as a 500 would take ACT AI down for organizations that
 * are entitled and are nowhere near their budget.
 */
export function resolvePlatformAccess(args: {
  platformConfig: PlatformAIConfig | null | undefined
  entitlement: PlatformEntitlement | null | undefined
  organizationId: string | null | undefined
  hasPlatformKey: boolean
  resolverFailed?: boolean
}): PlatformAccess {
  const { platformConfig, entitlement, organizationId, hasPlatformKey, resolverFailed } = args

  // The global switch is necessary but NOT sufficient. It is checked
  // first so that an organization with an entitlement row still gets
  // nothing while the platform is globally off, which is what makes
  // the global switch a real kill switch.
  if (platformConfig?.platform_ai_enabled !== true) {
    return { entitled: false, reason: 'global_switch_off' }
  }
  // Attribution produced no organization. There is nothing to charge
  // and nothing to check, so there is no grant.
  if (!organizationId) {
    return { entitled: false, reason: 'no_organization' }
  }
  if (resolverFailed) {
    return { entitled: false, reason: 'resolver_error' }
  }
  // Absence and explicit-false are the same answer on purpose: a
  // newly created organization has no row, and must behave exactly
  // like one that was switched off.
  if (entitlement?.platform_ai_enabled !== true) {
    return { entitled: false, reason: 'not_entitled' }
  }
  // An entitled org with no key deployed must fall through to BYOK
  // rather than be told "AI not configured" about a key it has.
  if (!hasPlatformKey) {
    return { entitled: false, reason: 'no_platform_key' }
  }
  return { entitled: true, reason: 'ok' }
}

/**
 * Which model this request may use on the platform's bill.
 *
 * A per-user preference is a REQUEST here, not a decision. When an
 * organization pays its own Anthropic account it may pick anything;
 * when the platform pays, Opus is roughly 40x Haiku per request and
 * the difference lands on us.
 *
 * An absent or empty allowlist means "no restriction configured",
 * never "nothing permitted". The opposite reading would turn a null
 * column into a total outage.
 */
/**
 * Models that are gone from the provider. A request naming one of
 * these does not degrade, it 404s, so an organization switched on
 * against one fails on its very first message and it looks like a
 * broken product rather than a stale setting.
 *
 * This list exists because the live `platform_ai_config` row held
 * `claude-3-5-sonnet-20241022` on 2026-11-30, verified read-only. The
 * migration corrects that row, but a one-time UPDATE is a data fix,
 * not a guarantee: it only fires on that exact string, it cannot help
 * if the value is changed again, and it does not constrain the window
 * between the function deploying and the migration being applied.
 */
const RETIRED_MODELS = new Set([
  'claude-3-5-sonnet-20241022',
  'claude-3-5-sonnet-20240620',
  'claude-3-opus-20240229',
  'claude-3-sonnet-20240229',
  'claude-3-haiku-20240307',
])

/**
 * The model used when the configured default is itself unusable.
 * Current, mid-priced, and present in the function's pricing table,
 * so a fallback cannot silently produce a mis-estimated reservation.
 */
const SAFE_PLATFORM_MODEL = 'claude-sonnet-5-5'

export function choosePlatformModel(args: {
  requestedModel?: string | null
  platformDefault: string
  entitlementAllowlist?: string[] | null
  platformAllowlist?: string[] | null
}): string {
  const { requestedModel, entitlementAllowlist, platformAllowlist } = args
  const allowed = (entitlementAllowlist && entitlementAllowlist.length > 0)
    ? entitlementAllowlist
    : (platformAllowlist && platformAllowlist.length > 0 ? platformAllowlist : null)

  /*
   * The configured default is DATA, and data can be wrong. Earlier
   * this function returned it unchecked on both of its fallback
   * paths, so a bad value in one column meant every platform-funded
   * request in the system failed -- including requests from users who
   * had expressed no preference at all and so never went near the
   * allowlist branch below.
   *
   * Validate it the same way a user's request is validated, and fall
   * back to a known-good model when it does not hold up. An allowlist
   * that is absent cannot judge membership, so the explicit retired
   * list is what catches a bad default in that case; after the
   * migration `platform_model_allowlist` is NOT NULL, so the
   * membership test is the one that normally applies.
   */
  const configuredDefault = args.platformDefault
  const defaultIsUsable =
    Boolean(configuredDefault)
    && !RETIRED_MODELS.has(configuredDefault)
    && (!allowed || allowed.includes(configuredDefault))
  const platformDefault = defaultIsUsable ? configuredDefault : SAFE_PLATFORM_MODEL

  if (!requestedModel) return platformDefault
  if (RETIRED_MODELS.has(requestedModel)) return platformDefault
  if (!allowed) return requestedModel
  if (allowed.includes(requestedModel)) return requestedModel
  return platformDefault
}

/**
 * The upper bound this request may cost.
 *
 * Reserved before the provider is called, so it HAS to be an upper
 * bound: a request can only ever reserve more than it spends, and
 * settlement returns the difference. Reserving the actual cost is not
 * possible -- it is unknown until the provider answers, which is
 * precisely why the previous usage-log check could not enforce
 * anything.
 *
 * `inputCharacters` is the request body, converted at the usual ~4
 * characters per token, plus a fixed allowance for the context blocks
 * the handler assembles. The allowance is generous on purpose; being
 * wrong high costs a little headroom for the length of one call,
 * being wrong low lets a request slip past the cap.
 */
export function estimateRequestCost(args: {
  inputCharacters: number
  maxOutputTokens: number
  contextTokenAllowance?: number
  price: { in: number; out: number }
}): number {
  const { inputCharacters, maxOutputTokens, contextTokenAllowance = 4000, price } = args
  const inputTokens = Math.ceil(Math.max(0, inputCharacters) / 4) + contextTokenAllowance
  return ((inputTokens * price.in) + (Math.max(0, maxOutputTokens) * price.out)) / 1_000_000
}

// ─── Why a refusal was a refusal ───────────────────────────────────────────

/**
 * The reasons `reserve_platform_ai_budget` can return.
 *
 * These are the RPC's own strings, not an interpretation of them. Keeping the
 * list exact is the whole point: the defect this type exists to prevent was a
 * `reason === 'budget_exhausted' ? A : B` ternary that collapsed every other
 * reason — including `request_limit_reached` — into B.
 */
export type ReservationReason =
  | 'ok'
  | 'not_entitled'
  | 'budget_exhausted'
  | 'request_limit_reached'
  | 'invalid_estimate'

export interface ReservationVerdict {
  allowed?: boolean | null
  reason?: string | null
  reserved_usd?: number | string | null
  budget_usd?: number | string | null
}

export interface RefusalPresentation {
  status: number
  code: string
  message: string
  details: Record<string, unknown>
}

/**
 * Turn a refusal into something true that a portfolio manager can act on.
 *
 * ── The defect this replaces ──────────────────────────────────────────────
 *
 * Observed live on 2026-12-19. Brightwater had used 40 of its 40 monthly
 * requests and $0.79 of its $2.00 budget. The database said, correctly,
 * `request_limit_reached`. The application said:
 *
 *     "AI features are not enabled for your organization."
 *
 * Every refusal that was not `budget_exhausted` was reported as a missing
 * entitlement. The database already names which ceiling was hit — its own
 * source comments say "Denied with no reason is what makes an entitlement
 * problem take a day to diagnose" — and the Edge Function threw that away.
 *
 * During a pilot this sends an administrator hunting an entitlement problem
 * that does not exist, while the real answer is "wait for the 1st, or ask for
 * a higher allowance".
 *
 * ── What is and is not disclosed ──────────────────────────────────────────
 *
 * The budget and request ceilings ARE disclosed: they are the organization's
 * own commercial limits, the administrator is the person who would raise them,
 * and a limit you cannot see is one you cannot plan around.
 *
 * Nothing about the platform is. No provider name, model, key state, upstream
 * status or internal configuration appears in any branch — including the
 * unknown-reason fallback, which is the branch most likely to be reached by
 * some future database change nobody remembered to map here.
 */
export function presentReservationRefusal(
  verdict: ReservationVerdict | null,
  opts: { resolverFailed?: boolean } = {},
): RefusalPresentation {
  const num = (v: unknown): number => {
    const n = Number(v)
    return Number.isFinite(n) ? n : 0
  }

  /*
   * A failed lookup is a refusal, not a diagnosis. It is reported as a
   * temporary unavailability rather than as an entitlement problem, because
   * telling an entitled firm they are not entitled is the same error this
   * function exists to stop — just with a different cause.
   */
  if (opts.resolverFailed || !verdict) {
    return {
      status: 503,
      code: 'ai_unavailable',
      message: 'ACT AI is temporarily unavailable. Please try again shortly.',
      details: { kind: 'reservation_unavailable' },
    }
  }

  switch (verdict.reason) {
    case 'budget_exhausted':
      return {
        status: 429,
        code: 'org_budget_exceeded',
        message:
          `Your organization has reached its monthly AI budget `
          + `($${num(verdict.budget_usd).toFixed(2)}). It resets on the 1st. `
          + `Your administrator can request a higher limit.`,
        details: {
          kind: 'org_monthly_budget',
          used: num(verdict.reserved_usd),
          limit: num(verdict.budget_usd),
        },
      }

    case 'request_limit_reached':
      /*
       * Deliberately does NOT mention the budget. The spend is typically well
       * under it when this fires — $0.79 of $2.00 in the observed case — and
       * saying "budget" would send the reader to the wrong number.
       */
      return {
        status: 429,
        code: 'org_request_limit_reached',
        message:
          'Your organization has used all of its AI requests for this month. '
          + 'The allowance resets on the 1st. Your administrator can request a '
          + 'higher limit.',
        details: { kind: 'org_monthly_request_limit' },
      }

    case 'not_entitled':
      return {
        status: 403,
        code: 'org_not_entitled',
        message: 'AI features are not enabled for your organization.',
        details: { kind: 'org_entitlement' },
      }

    case 'invalid_estimate':
      return {
        status: 400,
        code: 'ai_request_invalid',
        message: 'That request could not be priced and was not sent.',
        details: { kind: 'invalid_estimate' },
      }

    default:
      /*
       * An unmapped reason. Reported as unavailable, never as "not enabled":
       * the entitlement message is a claim about the firm's account, and
       * guessing it wrong is exactly the failure being fixed.
       */
      return {
        status: 503,
        code: 'ai_unavailable',
        message: 'ACT AI is temporarily unavailable. Please try again shortly.',
        details: { kind: 'unmapped_reservation_reason' },
      }
  }
}
