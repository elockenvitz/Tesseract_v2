/**
 * Types for the Netlify quote function, so the agreement test can import it.
 *
 * ── Why this file exists ──────────────────────────────────────────────────
 *
 * `src/lib/security/__tests__/provider-symbol.test.ts` imports BOTH Yahoo
 * egress implementations and asserts they behave identically — the Deno one
 * in `supabase/functions/_shared/provider-symbol.ts` and the Node one here.
 * That test is the reason the share-class mapping (`BRK.B` -> `BRK-B`) cannot
 * drift between the two runtimes, and it earned its place: the first version
 * of that regex also rewrote `BP.L` and `7203.T`, and this test is what
 * caught it.
 *
 * But `quote.mjs` is plain JavaScript, so importing it from a `.ts` file is
 * `TS7016: Could not find a declaration file`. The alternatives were worse:
 *
 *   - `// @ts-expect-error` on the import hides any future breakage of that
 *     import, including the import disappearing entirely.
 *   - `allowJs` in the app tsconfig pulls every `.mjs` and `.js` in the repo
 *     into a program that already carries thousands of diagnostics.
 *   - Duplicating the function in TypeScript defeats the entire point of a
 *     test whose job is to prove there is no second copy that can drift.
 *
 * So the module gets a declaration instead. This is a type-only file with no
 * runtime presence; the `.mjs` remains the single source of truth for the
 * behaviour, and if its exported shape changes this file stops matching and
 * the test stops compiling, which is the correct failure.
 *
 * ── The extension is `.d.ts`, and it has to be ────────────────────────────
 *
 * It was `.d.mts`, and that silently broke EVERY Netlify deploy preview:
 *
 *   Incorrect function names. Name should consist of only alphanumeric
 *   characters, hyphen & underscores
 *
 * Netlify treats every file in its functions directory as a function, and
 * `.mts` is a function extension, so this file was read as a function named
 * `quote.d` -- illegal because of the dot. The build SUCCEEDED and the deploy
 * failed afterwards, which is why it looked like an infrastructure problem
 * rather than a filename. Netlify skips `*.d.ts` declarations; it does not
 * skip `*.d.mts`.
 *
 * TypeScript resolves this for `./quote.mjs` under this repo's resolution
 * settings -- verified: `provider-symbol.test.ts` compiles and its 28 tests
 * pass with `.d.ts`. If a future `moduleResolution` change breaks that, the
 * fix is NOT to rename this back to `.d.mts`; it is to move the declaration
 * out of the functions directory entirely, because Netlify's rule will not
 * change.
 */

/**
 * Map a canonical symbol to the spelling Yahoo expects at egress.
 *
 * Mirrors `toYahooSymbol` in `supabase/functions/_shared/provider-symbol.ts`.
 * Only a single-letter A/B/C share class is rewritten; an exchange suffix
 * such as `BP.L` or `7203.T` is passed through untouched.
 */
export declare const toYahooSymbol: (symbol: string) => string

/** The Netlify function handler. Typed loosely on purpose: the agreement
 *  test never calls it, and narrowing it here would duplicate Netlify's own
 *  types for no benefit. */
export declare const handler: (event: unknown) => Promise<unknown>
