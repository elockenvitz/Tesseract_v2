/**
 * useColumnContentSource - Hook for managing dynamic content sources for table columns
 *
 * Allows users to choose content source for fields like thesis:
 * - Default: Asset's own field value
 * - Our View: AI-summarized team consensus from contributions
 * - Individual: Specific analyst's contribution
 * - Combined: AI-summarized selection of multiple analysts
 */

import { useCallback, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { useAuth } from './useAuth'
import {
  writeColumnContentSource,
  clearColumnContentSource,
} from '../lib/lists/column-content-source-write'
import { sectionReadKeys } from '../lib/research/contribution-sections'

/*
 * A column names a SECTION, and a section has had more than one name. Every
 * read below matched `section` exactly, so a Lists column pointed at "where
 * we differ" came back empty on the 14 of 22 staging assets whose prose is
 * filed under the older `differentiated_view`. An empty cell in a table
 * states that an analyst wrote nothing, which was not true.
 *
 * `sectionReadKeys` is the same alias table the Research tab and the
 * Overview resolve through, canonical key first.
 *
 * One author can hold rows under both names. Picking by this order rather
 * than by recency keeps the canonical row, and keeps it per AUTHOR, so one
 * analyst's older prose can never displace another's current prose.
 */
const preferCanonical = <T extends { section?: string | null }>(rows: T[], keys: string[]): T[] => {
  const best = new Map<string, T>()
  for (const r of rows) {
    const who = String((r as { created_by?: string }).created_by ?? '')
    const held = best.get(who)
    const rank = (x: T) => {
      const i = keys.indexOf(String(x.section ?? ''))
      return i === -1 ? keys.length : i
    }
    if (!held || rank(r) < rank(held)) best.set(who, r)
  }
  return [...best.values()]
}

export type ContentSourceType = 'default' | 'our_view' | 'individual' | 'combined'

export interface ContentSourceConfig {
  id: string
  user_id: string
  list_id: string | null
  column_id: string
  source_type: ContentSourceType
  source_user_ids: string[]
  created_at: string
  updated_at: string
}

export interface ContentSourceOptions {
  columnId: string
  listId?: string | null
}

export interface SetContentSourceParams {
  columnId: string
  listId?: string | null
  sourceType: ContentSourceType
  sourceUserIds?: string[]
}

export function useColumnContentSource(listId?: string | null) {
  const { user } = useAuth()
  const queryClient = useQueryClient()

  // Fetch all content source configs for current user
  const { data: configs = [], isLoading } = useQuery({
    queryKey: ['column-content-sources', user?.id, listId],
    queryFn: async () => {
      if (!user?.id) return []

      let query = supabase
        .from('table_column_content_sources')
        .select('*')
        .eq('user_id', user.id)

      // If listId provided, get configs for that list OR global configs
      if (listId) {
        query = query.or(`list_id.eq.${listId},list_id.is.null`)
      } else {
        query = query.is('list_id', null)
      }

      const { data, error } = await query
      if (error) throw error
      return data as ContentSourceConfig[]
    },
    enabled: !!user?.id,
    staleTime: 5 * 60 * 1000,
  })

  // Create a map for quick lookups
  const configsMap = useMemo(() => {
    const map = new Map<string, ContentSourceConfig>()
    configs.forEach(config => {
      // Key format: columnId or columnId:listId
      const key = config.list_id ? `${config.column_id}:${config.list_id}` : config.column_id
      map.set(key, config)
    })
    return map
  }, [configs])

  // Get config for a column
  const getConfig = useCallback((columnId: string, specificListId?: string | null): ContentSourceConfig | undefined => {
    // First check for list-specific config
    if (specificListId) {
      const listConfig = configsMap.get(`${columnId}:${specificListId}`)
      if (listConfig) return listConfig
    }
    // Fall back to global config
    return configsMap.get(columnId)
  }, [configsMap])

  // Get source type for a column
  const getSourceType = useCallback((columnId: string, specificListId?: string | null): ContentSourceType => {
    const config = getConfig(columnId, specificListId)
    return config?.source_type || 'default'
  }, [getConfig])

  // Get source user IDs for a column
  const getSourceUserIds = useCallback((columnId: string, specificListId?: string | null): string[] => {
    const config = getConfig(columnId, specificListId)
    return config?.source_user_ids || []
  }, [getConfig])

  // Set content source mutation
  const setSourceMutation = useMutation({
    mutationFn: async ({ columnId, listId: targetListId, sourceType, sourceUserIds = [] }: SetContentSourceParams) => {
      if (!user?.id) throw new Error('Not authenticated')

      // Both halves live in `src/lib/lists/column-content-source-write.ts`.
      // The write used to be an upsert with `onConflict:
      // 'user_id,list_id,column_id'`, which names no index -- the real one has
      // COALESCE(list_id, ...) as its second key -- so every save returned 400
      // and the table held zero rows. See that file for the full account.
      if (sourceType === 'default') {
        await clearColumnContentSource({
          userId: user.id,
          columnId,
          listId: targetListId || null,
        })
      } else {
        await writeColumnContentSource({
          userId: user.id,
          columnId,
          listId: targetListId || null,
          sourceType,
          sourceUserIds,
        })
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['column-content-sources', user?.id] })
    }
  })

  // Set content source for a column
  const setContentSource = useCallback((params: SetContentSourceParams) => {
    setSourceMutation.mutate(params)
  }, [setSourceMutation])

  // Check if a column has a custom source
  const hasCustomSource = useCallback((columnId: string, specificListId?: string | null): boolean => {
    const sourceType = getSourceType(columnId, specificListId)
    return sourceType !== 'default'
  }, [getSourceType])

  return {
    configs,
    configsMap,
    isLoading,
    getConfig,
    getSourceType,
    getSourceUserIds,
    setContentSource,
    hasCustomSource,
    isMutating: setSourceMutation.isPending,
  }
}

/**
 * Hook to fetch content based on source type for a specific asset/column
 */
export function useColumnContent(
  assetId: string,
  columnId: string,
  sourceType: ContentSourceType,
  sourceUserIds: string[] = []
) {
  // No `useAuth()` here on purpose: this hook reads content, and every query
  // below is filtered by asset and section rather than by caller. The unused
  // `const { user } = useAuth()` that used to sit here read as an authority
  // check that was never applied -- RLS on `asset_contributions` and
  // `contribution_summaries` is the actual boundary.

  // Fetch the appropriate content based on source type
  const { data: content, isLoading } = useQuery({
    queryKey: ['column-content', assetId, columnId, sourceType, sourceUserIds],
    queryFn: async () => {
      if (!assetId || sourceType === 'default') return null

      if (sourceType === 'our_view') {
        // Fetch AI-summarized team consensus
        const { data: summary, error } = await supabase
          .from('contribution_summaries')
          .select('summary')
          // maybeSingle: an absent summary is normal, not a 406. Filter is
          // the unique key (asset_id, section); guard kept for the >1 case.
          .eq('asset_id', assetId)
          .eq('section', columnId)
          .maybeSingle()

        if (error && error.code !== 'PGRST116') throw error
        return summary?.summary || null
      }

      if (sourceType === 'individual' && sourceUserIds.length > 0) {
        // Fetch specific analyst's contribution
        /* `.single()` would now be a 406 whenever this analyst holds a row
           under both the current and the older name, which is the ordinary
           shape on 8 of the 22 staging assets. Fetch both and choose. */
        const keys = sectionReadKeys(columnId)
        const { data: contributions, error } = await supabase
          .from('asset_contributions')
          .select('content, section, created_by')
          .eq('asset_id', assetId)
          .in('section', keys)
          .eq('created_by', sourceUserIds[0])

        if (error && error.code !== 'PGRST116') throw error
        return preferCanonical(contributions ?? [], keys)[0]?.content || null
      }

      if (sourceType === 'combined' && sourceUserIds.length > 0) {
        // For combined, we need to generate AI summary - return contributions for now
        const keys = sectionReadKeys(columnId)
        const { data: contributions, error } = await supabase
          .from('asset_contributions')
          .select('content, section, created_by')
          .eq('asset_id', assetId)
          .in('section', keys)
          .in('created_by', sourceUserIds)

        if (error) throw error

        /* One paragraph per analyst, as before. Without the collapse an
           analyst holding both names would appear twice in the joined
           text -- the superseded prose printed beside its replacement,
           which is the defect this change exists to avoid. */
        const chosen = preferCanonical(contributions ?? [], keys)
        if (chosen.length > 0) {
          return chosen.map(c => c.content).join('\n\n---\n\n')
        }
        return null
      }

      return null
    },
    enabled: !!assetId && sourceType !== 'default',
    staleTime: 2 * 60 * 1000,
  })

  return {
    content,
    isLoading,
  }
}

/**
 * Hook to fetch analysts who have contributions for a specific column/section
 */
export function useContributingAnalysts(assetId: string, columnId: string) {
  const { data: analysts = [], isLoading } = useQuery({
    queryKey: ['contributing-analysts', assetId, columnId],
    queryFn: async () => {
      if (!assetId) return []

      const { data, error } = await supabase
        .from('asset_contributions')
        .select(`
          created_by,
          users:created_by (
            id,
            first_name,
            last_name
          )
        `)
        .eq('asset_id', assetId)
        /* An analyst who wrote under the older name is still an analyst who
           contributed to this section, and was being offered as though they
           had written nothing. The Map below already dedupes, so a person
           holding both names still appears once. */
        .in('section', sectionReadKeys(columnId))

      if (error) throw error

      // Transform to unique analysts
      const uniqueAnalysts = new Map<string, { id: string; name: string }>()
      data?.forEach(d => {
        const userData = d.users as any
        if (userData && !uniqueAnalysts.has(userData.id)) {
          uniqueAnalysts.set(userData.id, {
            id: userData.id,
            name: `${userData.first_name || ''} ${userData.last_name || ''}`.trim() || 'Unknown'
          })
        }
      })

      return Array.from(uniqueAnalysts.values())
    },
    enabled: !!assetId,
    staleTime: 5 * 60 * 1000,
  })

  return {
    analysts,
    isLoading,
  }
}

export default useColumnContentSource
