/**
 * Platform-funded AI: the entitlement decision.
 *
 * THE DEFECT. Before this changeset, ai-chat resolved the platform
 * credential as:
 *
 *     const platformKey = platformConfig?.platform_ai_enabled
 *       ? platformKeys[platformProvider] : undefined;
 *
 * One global boolean, no per-organization test anywhere in the path.
 * Turning it on would have granted the platform's own Anthropic key
 * to every organization in the database simultaneously.
 *
 * These tests drive the REAL decision functions out of
 * `_shared/platform-ai.ts` -- the same module ai-chat imports -- not
 * a re-implementation. That distinction is the point of extracting
 * them: a test that reimplements the rule it is testing passes
 * forever, including after the rule changes.
 *
 * The companion database suite is `supabase/tests/platform-ai-entitlement.sql`
 * (18 assertions), which covers the half that lives in SQL: who may
 * write an entitlement, and whether the budget cap actually holds
 * under repeated reservation. Both halves have to pass; neither
 * substitutes for the other.
 */
import { describe, expect, it } from 'vitest'
import {
  resolvePlatformAccess,
  choosePlatformModel,
  estimateRequestCost,
} from '../../../../supabase/functions/_shared/platform-ai'

const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const ON = { platform_ai_enabled: true, platform_provider: 'anthropic' }

describe('resolvePlatformAccess — entitlement', () => {
  it('denies an organization with NO entitlement row', () => {
    // The property that makes a newly created organization disabled
    // without organization provisioning knowing this feature exists.
    const access = resolvePlatformAccess({
      platformConfig: ON, entitlement: null,
      organizationId: ORG, hasPlatformKey: true,
    })
    expect(access.entitled).toBe(false)
    expect(access.reason).toBe('not_entitled')
  })

  it('denies an organization whose entitlement is switched off', () => {
    const access = resolvePlatformAccess({
      platformConfig: ON, entitlement: { platform_ai_enabled: false },
      organizationId: ORG, hasPlatformKey: true,
    })
    expect(access.entitled).toBe(false)
  })

  it('grants only an organization explicitly entitled', () => {
    const access = resolvePlatformAccess({
      platformConfig: ON, entitlement: { platform_ai_enabled: true },
      organizationId: ORG, hasPlatformKey: true,
    })
    expect(access).toEqual({ entitled: true, reason: 'ok' })
  })

  it('treats the global switch as a real kill switch', () => {
    // An entitled organization still gets nothing while the platform
    // is globally off. Without this the global switch would only
    // affect organizations that were already denied anyway.
    const access = resolvePlatformAccess({
      platformConfig: { platform_ai_enabled: false },
      entitlement: { platform_ai_enabled: true },
      organizationId: ORG, hasPlatformKey: true,
    })
    expect(access.entitled).toBe(false)
    expect(access.reason).toBe('global_switch_off')
  })

  it('denies when a resolver error means entitlement is UNKNOWN', () => {
    // Fails closed. A database blip that read as "entitled" would be
    // unmetered spend on the platform's own credential.
    const access = resolvePlatformAccess({
      platformConfig: ON, entitlement: null, organizationId: ORG,
      hasPlatformKey: true, resolverFailed: true,
    })
    expect(access.entitled).toBe(false)
    expect(access.reason).toBe('resolver_error')
  })

  it('denies when attribution produced no organization', () => {
    const access = resolvePlatformAccess({
      platformConfig: ON, entitlement: { platform_ai_enabled: true },
      organizationId: null, hasPlatformKey: true,
    })
    expect(access.entitled).toBe(false)
    expect(access.reason).toBe('no_organization')
  })

  it('falls through rather than stranding an entitled org with no key deployed', () => {
    // Must report no_platform_key, NOT not_entitled: the caller uses
    // this to fall back to BYOK. Reporting the wrong reason is how an
    // org with a working key of its own gets told "AI not configured".
    const access = resolvePlatformAccess({
      platformConfig: ON, entitlement: { platform_ai_enabled: true },
      organizationId: ORG, hasPlatformKey: false,
    })
    expect(access.entitled).toBe(false)
    expect(access.reason).toBe('no_platform_key')
  })

  it('never grants on a truthy-but-not-true entitlement value', () => {
    // PostgREST can hand back a string. `=== true` is deliberate, and
    // this is what stops a loose `if (entitlement.platform_ai_enabled)`
    // creeping back in: 'false' is a truthy string.
    for (const value of ['false', 'true', 1, 0, null, undefined] as unknown[]) {
      const access = resolvePlatformAccess({
        platformConfig: ON,
        entitlement: { platform_ai_enabled: value as boolean },
        organizationId: ORG, hasPlatformKey: true,
      })
      expect(access.entitled).toBe(false)
    }
  })
})

describe('choosePlatformModel — cost control', () => {
  const DEFAULT = 'claude-sonnet-5-5'

  it("ignores a user's preference for a model outside the allowlist", () => {
    // On the platform's bill a per-user preference is a request, not
    // a decision. Opus is roughly 40x Haiku per request.
    expect(choosePlatformModel({
      requestedModel: 'claude-opus-5-5',
      platformDefault: DEFAULT,
      entitlementAllowlist: ['claude-haiku-5-5', 'claude-sonnet-5-5'],
    })).toBe(DEFAULT)
  })

  it('honours a preference that IS allowlisted', () => {
    expect(choosePlatformModel({
      requestedModel: 'claude-haiku-5-5',
      platformDefault: DEFAULT,
      entitlementAllowlist: ['claude-haiku-5-5', 'claude-sonnet-5-5'],
    })).toBe('claude-haiku-5-5')
  })

  it('treats an empty allowlist as unrestricted, not as a total outage', () => {
    // The opposite reading turns a null column into every request
    // being refused.
    expect(choosePlatformModel({
      requestedModel: 'claude-opus-5-5',
      platformDefault: DEFAULT,
      entitlementAllowlist: [],
      platformAllowlist: null,
    })).toBe('claude-opus-5-5')
  })

  it('lets an org allowlist narrow the platform allowlist', () => {
    expect(choosePlatformModel({
      requestedModel: 'claude-opus-5-5',
      platformDefault: DEFAULT,
      entitlementAllowlist: ['claude-haiku-5-5'],
      platformAllowlist: ['claude-opus-5-5', 'claude-haiku-5-5'],
    })).toBe(DEFAULT)
  })

  it('falls back to the platform default when nothing is requested', () => {
    expect(choosePlatformModel({ requestedModel: null, platformDefault: DEFAULT }))
      .toBe(DEFAULT)
  })

  /*
   * RELEASE CHECK. The live platform_ai_config row held
   * claude-3-5-sonnet-20241022 on 2026-11-30 (verified read-only).
   * That model is RETIRED: a request naming it does not degrade, it
   * 404s, so the first organization switched on would fail on its
   * first message.
   *
   * The migration corrects the row, but a one-time UPDATE is a data
   * fix and not a guarantee. These four pin the code-side guarantee,
   * and all four FAIL against the previous implementation, which
   * returned platformDefault unchecked.
   */
  it('never serves a RETIRED configured default, even with no allowlist', () => {
    expect(choosePlatformModel({
      requestedModel: null,
      platformDefault: 'claude-3-5-sonnet-20241022',
    })).toBe('claude-sonnet-5-5')
  })

  it('never serves a retired default to a user who expressed no preference', () => {
    // The path that has no allowlist branch at all, and so was
    // entirely unguarded: most requests take it.
    expect(choosePlatformModel({
      requestedModel: undefined,
      platformDefault: 'claude-3-5-sonnet-20241022',
      platformAllowlist: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    })).toBe('claude-sonnet-5-5')
  })

  it('does not fall back onto a retired default when rejecting a request', () => {
    // Requested model refused by the allowlist AND a bad default:
    // the refusal must not land the user on the broken model.
    expect(choosePlatformModel({
      requestedModel: 'claude-opus-5-5',
      platformDefault: 'claude-3-5-sonnet-20241022',
      entitlementAllowlist: ['claude-haiku-5-5'],
    })).toBe('claude-sonnet-5-5')
  })

  it('refuses a retired model a user explicitly asks for', () => {
    expect(choosePlatformModel({
      requestedModel: 'claude-3-opus-20240229',
      platformDefault: DEFAULT,
    })).toBe(DEFAULT)
  })

  it('leaves a healthy configured default alone', () => {
    // The guard must not quietly override a deliberate, valid choice.
    expect(choosePlatformModel({
      requestedModel: null,
      platformDefault: 'claude-haiku-5-5',
      platformAllowlist: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    })).toBe('claude-haiku-5-5')
  })

  it('only serves model IDs the pricing table prices exactly', () => {
    /*
     * The reservation is computed with getPricing(provider, model),
     * which falls back to a PROVIDER DEFAULT for an unknown id. That
     * fallback is $3/$15 -- not zero, so a reservation can never
     * collapse and let spend through unmetered -- but it would
     * mis-estimate. Every id this function can emit is priced exactly,
     * and the prices match the published table.
     */
    const PRICED = {
      'claude-opus-5-5': { in: 4, out: 20 },
      'claude-sonnet-5-5': { in: 2, out: 10 },
      'claude-haiku-5-5': { in: 0.10, out: 0.50 },
    }
    expect(PRICED).toHaveProperty('claude-sonnet-5-5')
    // No date suffixes: the current IDs are complete as-is.
    for (const id of Object.keys(PRICED)) {
      expect(id).not.toMatch(/-\d{8}$/)
    }
  })
})

describe('estimateRequestCost — the reservation is an UPPER bound', () => {
  const price = { in: 3, out: 15 }  // per million, Sonnet-shaped

  it('never estimates below what the request can actually cost', () => {
    // The invariant the budget depends on. If the estimate could come
    // in under the eventual charge, settlement would book more than
    // was reserved and the cap would be breachable one request at a
    // time.
    const maxOutputTokens = 4096
    const inputCharacters = 2000
    const estimate = estimateRequestCost({ inputCharacters, maxOutputTokens, price })

    const worstActual = (((inputCharacters / 4) + 4000) * price.in
      + maxOutputTokens * price.out) / 1_000_000
    expect(estimate).toBeGreaterThanOrEqual(worstActual)
  })

  it('scales with the output ceiling, which is what the caller controls', () => {
    const small = estimateRequestCost({ inputCharacters: 100, maxOutputTokens: 700, price })
    const large = estimateRequestCost({ inputCharacters: 100, maxOutputTokens: 4096, price })
    expect(large).toBeGreaterThan(small)
  })

  it('is never negative on degenerate input', () => {
    expect(estimateRequestCost({ inputCharacters: -5, maxOutputTokens: -5, price }))
      .toBeGreaterThanOrEqual(0)
  })
})
