/**
 * A saved screen is not a static list, and the pane must not say it is.
 *
 * Source-text assertions, comments stripped first — the pattern
 * lists-pane.test.tsx established, because a comment explaining a removed
 * defect otherwise satisfies the assertion that the defect is gone.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8')

/** Block comments, line comments and JSX comments, in that order. */
const strip = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const PANE = strip(read('src/components/lists/ListsPane.tsx'))
const SURFACES = read('src/hooks/lists/useListSurfaces.ts')

describe('the type carries the mode the row already had', () => {
  it('declares content_mode on ListSurface', () => {
    // The column was always in the row — this query selects `*`. It was
    // missing from the TYPE, so every consumer treated a screen as a list.
    expect(strip(SURFACES)).toMatch(/content_mode:\s*'manual'\s*\|\s*'screen'\s*\|\s*null/)
  })

  it('still selects the whole row, so the column arrives', () => {
    expect(SURFACES).toMatch(/\.select\(`\s*\n\s*\*,/)
  })
})

describe('a screen does not report a membership count it does not have', () => {
  it('suppresses the count for a screen in every section', () => {
    // item_count reads asset_list_items, which a screen has none of, so the
    // number was 0 however many securities it matched. A blank states
    // nothing; a 0 states something false.
    expect(PANE).toMatch(/!group\.countless\s*&&\s*list\.content_mode\s*!==\s*'screen'/)
  })

  it('does not reach the count through the section alone', () => {
    // Guarding only by section would print 0 for a favourited screen, which
    // sits in Favourites beside static lists.
    const countGuards = PANE.match(/!group\.countless.{0,60}/gs) ?? []
    expect(countGuards).toHaveLength(1)
    expect(countGuards[0]).toContain('content_mode')
  })
})

describe('a screen is marked by its row, not by its position', () => {
  it('draws a filter glyph for a screen and a colour dot otherwise', () => {
    expect(PANE).toMatch(/list\.content_mode === 'screen' \? \(\s*<Filter/)
  })

  it('imports the glyph it draws', () => {
    expect(read('src/components/lists/ListsPane.tsx')).toMatch(/import \{[^}]*\bFilter\b[^}]*\} from 'lucide-react'/)
  })

  it('keeps the marker on the row so a favourited screen is still a screen', () => {
    // The ternary is inside the row button, below `active`, not inside a
    // section-level branch.
    const rowStart = PANE.indexOf('onClick={() => openList(list)}')
    const marker = PANE.indexOf("list.content_mode === 'screen' ?")
    expect(rowStart).toBeGreaterThan(-1)
    expect(marker).toBeGreaterThan(rowStart)
  })
})

describe('screens are lifted out of the list sections', () => {
  it('gives them a section of their own', () => {
    expect(PANE).toMatch(/label: 'Saved screens'/)
    expect(PANE).toMatch(/key: 'screens'[\s\S]{0,120}countless: true/)
  })

  it('removes them from my lists, collaborative and shared', () => {
    // Otherwise a screen appears twice: once as a list, once as a screen.
    const excluded = PANE.match(/!favIds\.has\(l\.id\) && notScreen\(l\)/g) ?? []
    expect(excluded).toHaveLength(3)
  })

  it('leaves a favourited screen in favourites', () => {
    // The reader put it there. It is still drawn as a screen by the row
    // marker above.
    expect(PANE).toMatch(/isScreen\(l\) && !favIds\.has\(l\.id\)/)
    expect(PANE).toMatch(/key: 'fav', label: 'Favourites', icon: Star, lists: favs/)
  })

  it('identifies a screen by its stored mode and nothing else', () => {
    // Not by name, not by colour, not by an empty item_count — all three
    // would misclassify an ordinary empty list.
    expect(PANE).toMatch(/const isScreen = \(l: ListSurface\) => l\.content_mode === 'screen'/)
  })
})
