# The authoritative database schema: a measured candidate, NOT merged

This branch (`types/authoritative-candidate`) replaces `src/types/database.ts`
with the schema generated from production. **It is not merged and should not
be merged as it stands.** It exists so the measurement can be repeated.

## What was generated, and how

Generated 2026-12-10 through the Supabase management API's type generation
for schema `public`. That is a read. The session was verified
`transaction_read_only = on` before the call and no statement was executed
against production other than that check.

Nothing was deployed, no migration was applied, and the production schema was
not altered to make generation easier.

## The gap, measured

|                           | in the repo | authoritative |
|---------------------------|-------------|---------------|
| file size                 | 40 KB       | 702 KB        |
| tables and views          | **30**      | **316**       |
| `Relationships` keys      | 3           | 314           |
| `Views` block             | absent      | present       |
| `Functions` block         | absent      | present       |
| `Enums` block             | absent      | present       |

## This corrects the explanation that has been in the tracker

The standing account of the 8,406 repo-wide diagnostics was that
`database.ts` **omits the `Relationships` key**, so the schema fails
`GenericSchema` in `@supabase/postgrest-js` and every selected row types as
`never`.

That is true and it is not the main thing. The file also **describes 30 of
316 relations** — under 10% of the database. Most queries in the application
name a table the type file has never heard of.

This explains a result that was previously just noted as odd: supplying
`Relationships` to the existing 30-table file took diagnostics from 8,412 to
**9,952**. Adding the key switches on strict checking against a schema that
is mostly absent, so it makes things worse. It was read as "regeneration is
its own change", which was the right conclusion from the wrong reason.

## What is NOT known: the diagnostic count

**There is no measurement of what the authoritative schema does to the
8,406.** The `tsc` run was still going after ten minutes, and while it ran I
stashed this file and switched branches to edit documentation — pulling its
input out from under it mid-read. The run was stopped rather than reported.

Repeating it needs a worktree nothing else is touching:

```
NODE_OPTIONS=--max-old-space-size=8192 npx tsc -p tsconfig.app.json --noEmit
```

Do not run it in a tree you intend to edit while it runs. This is the second
time in one session a real check was run against the wrong tree; see
`feedback_measure_against_the_writers_epoch` in the session memory and the
"8412, unchanged" correction in the overnight handoff.

## The question to settle BEFORE spending a day on this

Typechecking a 702 KB type file was slow for the whole ten minutes it ran.
If it is too slow for CI — where the repo typecheck already needs
`--max-old-space-size=8192` to avoid an OOM — then the fix is not "generate
the schema". It is **generate the tables the application actually queries**,
which is a design decision about scope, not a regeneration.

Settle that first. Integrating 316 tables and then discovering CI cannot
afford them wastes the whole effort.

## What merging this would require

Per the overnight mandate's §6, in order:

1. A completed diagnostic measurement, cleanly run.
2. A decision on scope (all 316, or the queried subset).
3. Proof the benefit appears through **the actual application client** —
   `src/lib/supabase.ts` and a real query — not a disconnected sample.
4. No weakening of `guard:types:new`, and no silent baseline regeneration. A
   higher count here may be improved visibility rather than regression, but
   that case has to be made per diagnostic, not assumed wholesale.
5. No bulk mechanical casts.
