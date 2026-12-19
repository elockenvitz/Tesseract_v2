/**
 * Types for `org-scope-scan.mjs`.
 *
 * The scanner is plain ESM JavaScript on purpose: `npm run guard:org-scope`
 * runs it directly with `node`, with no build step, so it must stay runnable
 * without TypeScript. That left every `import ... from '../org-scope-scan.mjs'`
 * raising TS7016 ("implicitly has an 'any' type"), which the diagnostics
 * baseline carried for the two existing importers. A third importer arrived
 * with the list-scoping work and `guard:types:new` correctly refused it.
 *
 * These signatures are deliberately permissive. The return rows are declared
 * `any[]` rather than a structural type because the callers already narrow
 * with their own `as Array<{...}>` casts (see desktop-tenant-scoping.test.ts),
 * and a stricter shape here would either fight those casts or encode a
 * contract the .mjs does not actually promise. Widening to `any` changes no
 * runtime behaviour and no inference the callers relied on -- it only stops
 * the module itself from being untyped.
 */

/** Tables that must carry an organization predicate. */
export declare const ORG_SCOPED_TABLES: readonly string[];

/** Scan one file's source. Returns a row per unscoped `.from('<table>')`. */
export declare function scanFile(path: string, source: string): any[];

/** Walk a directory and scan every file under it. Defaults to `src`. */
export declare function scanTree(root?: string): any[];
