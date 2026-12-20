export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export interface Database {
  public: {
    Tables: {
      /**
       * ACT AI project folders: a named shelf for conversations, owned by one
       * reader inside one organization.
       *
       * `user_id` and `organization_id` are required on Insert and absent
       * from Update: the policies check both on every verb, and the stamp is
       * set at write time rather than derived from a mutable current-org at
       * read time, so the type refuses the change before the database has to.
       *
       * Declared here because this file is the hand-maintained contract, not
       * a generated one. A table missing from it resolves to `never`, which
       * is why `.insert({...})` against one reads as "not assignable to
       * parameter of type never" rather than as an obvious missing type.
       */
      ai_project_folders: {
        Row: {
          id: string
          user_id: string
          organization_id: string
          name: string
          is_archived: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          user_id: string
          organization_id: string
          name: string
          is_archived?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          name?: string
          is_archived?: boolean
        }
        /* Required, not decorative: without it supabase-js v2's generic
           collapses and every write on the table resolves to `never`. See
           the longer note on `files` below. */
        Relationships: []
      }
      /**
       * The Files V1 repository. Bytes live in the private `assets` bucket
       * under `<organization_id>/files/<file_id>/<name>`; this row is the
       * metadata, and the thing RLS actually guards.
       *
       * `organization_id` and `uploaded_by` are required on Insert and absent
       * from Update deliberately: the policies and the trigger refuse to let
       * either change, so the type refuses before the database has to.
       */
      files: {
        Row: {
          id: string
          organization_id: string
          name: string
          original_name: string
          storage_bucket: string
          storage_path: string
          mime_type: string | null
          size_bytes: number | null
          uploaded_by: string
          created_at: string
          updated_at: string
          deleted_at: string | null
        }
        Insert: {
          id?: string
          organization_id: string
          name: string
          original_name: string
          storage_bucket?: string
          storage_path: string
          mime_type?: string | null
          size_bytes?: number | null
          uploaded_by: string
          created_at?: string
          updated_at?: string
          deleted_at?: string | null
        }
        Update: {
          // Rename and archive are the only mutations V1 has. Every other
          // column is forced back to its old value by
          // `files_enforce_admin_archive_only`, so offering it here would be
          // offering something that silently does nothing.
          name?: string
          deleted_at?: string | null
          updated_at?: string
        }
        /**
         * `Relationships` is required by supabase-js v2's type resolution.
         * Without it the generic collapses and every Insert/Update on the
         * table resolves to `never` — which is exactly why every write in
         * this application currently produces a TS2769 or TS2345: no table
         * in this hand-maintained file declares it. The Files tables do, so
         * their writes type correctly; the rest of the file is pre-existing
         * debt this lane is not rewriting.
         */
        Relationships: []
      }
      /**
       * A link from a repository file to an asset or a project. `research` is
       * deliberately absent — see 20260925090300_file_links.sql.
       */
      file_links: {
        Row: {
          id: string
          organization_id: string
          file_id: string
          target_type: 'asset' | 'project'
          target_id: string
          created_by: string
          created_at: string
        }
        Insert: {
          id?: string
          organization_id: string
          file_id: string
          target_type: 'asset' | 'project'
          target_id: string
          created_by: string
          created_at?: string
        }
        // A link has no mutable field, and the table has no UPDATE policy.
        // Repointing one is delete-then-create, which keeps `created_by` and
        // `created_at` honest.
        Update: Record<string, never>
        Relationships: []
      }
      asset_notes: {
        Row: {
          id: string
          asset_id: string
          title: string
          content: string
          note_type: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general' | null
          is_shared: boolean | null
          created_at: string | null
          updated_at: string | null
          created_by: string | null
          is_deleted: boolean | null
        }
        Insert: {
          id?: string
          asset_id: string
          title?: string
          content?: string
          note_type?: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general' | null
          is_shared?: boolean | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
          is_deleted?: boolean | null
        }
        Update: {
          id?: string
          asset_id?: string
          title?: string
          content?: string
          note_type?: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general' | null
          is_shared?: boolean | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
          is_deleted?: boolean | null
        }
      }
      portfolio_notes: {
        Row: {
          id: string
          portfolio_id: string
          title: string
          content: string
          note_type: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general' | null
          is_shared: boolean | null
          created_at: string | null
          updated_at: string | null
          created_by: string | null
          is_deleted: boolean | null
        }
        Insert: {
          id?: string
          portfolio_id: string
          title?: string
          content?: string
          note_type?: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general' | null
          is_shared?: boolean | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
          is_deleted?: boolean | null
        }
        Update: {
          id?: string
          portfolio_id?: string
          title?: string
          content?: string
          note_type?: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general' | null
          is_shared?: boolean | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
          is_deleted?: boolean | null
        }
      }
      theme_notes: {
        Row: {
          id: string
          theme_id: string
          title: string
          content: string
          note_type: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general' | null
          is_shared: boolean | null
          created_at: string | null
          updated_at: string | null
          created_by: string | null
          is_deleted: boolean | null
        }
        Insert: {
          id?: string
          theme_id: string
          title?: string
          content?: string
          note_type?: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general' | null
          is_shared?: boolean | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
          is_deleted?: boolean | null
        }
        Update: {
          id?: string
          theme_id?: string
          title?: string
          content?: string
          note_type?: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general' | null
          is_shared?: boolean | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
          is_deleted?: boolean | null
        }
      }
      custom_notebook_notes: {
        Row: {
          id: string
          custom_notebook_id: string
          title: string
          content: string
          note_type: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general' | null
          is_shared: boolean | null
          created_at: string | null
          updated_at: string | null
          created_by: string | null
          is_deleted: boolean | null
        }
        Insert: {
          id?: string
          custom_notebook_id: string
          title?: string
          content?: string
          note_type?: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general' | null
          is_shared?: boolean | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
          is_deleted?: boolean | null
        }
        Update: {
          id?: string
          custom_notebook_id?: string
          title?: string
          content?: string
          note_type?: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general' | null
          is_shared?: boolean | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
          is_deleted?: boolean | null
        }
      }
      custom_notebooks: {
        Row: {
          id: string
          name: string
          description: string | null
          color: string | null
          created_at: string | null
          updated_at: string | null
          created_by: string | null
        }
        Insert: {
          id?: string
          name: string
          description?: string | null
          color?: string | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
        }
        Update: {
          id?: string
          name?: string
          description?: string | null
          color?: string | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
        }
      }
      asset_lists: {
        Row: {
          id: string
          name: string
          description: string | null
          color: string | null
          is_default: boolean | null
          list_type: 'mutual' | 'collaborative'
          portfolio_id: string | null
          content_mode: 'manual' | 'screen'
          screen_criteria: Record<string, unknown> | null
          created_at: string | null
          updated_at: string | null
          created_by: string | null
          updated_by: string | null
        }
        Insert: {
          id?: string
          name: string
          description?: string | null
          color?: string | null
          is_default?: boolean | null
          list_type?: 'mutual' | 'collaborative'
          portfolio_id?: string | null
          content_mode?: 'manual' | 'screen'
          screen_criteria?: Record<string, unknown> | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
          updated_by?: string | null
        }
        Update: {
          id?: string
          name?: string
          description?: string | null
          color?: string | null
          is_default?: boolean | null
          list_type?: 'mutual' | 'collaborative'
          portfolio_id?: string | null
          content_mode?: 'manual' | 'screen'
          screen_criteria?: Record<string, unknown> | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
          updated_by?: string | null
        }
      }
      asset_list_activity: {
        Row: {
          id: string
          list_id: string
          actor_id: string | null
          activity_type: 'item_added' | 'item_removed' | 'metadata_updated' | 'collaborator_added' | 'collaborator_removed'
          metadata: Record<string, unknown>
          created_at: string
        }
        Insert: {
          id?: string
          list_id: string
          actor_id?: string | null
          activity_type: 'item_added' | 'item_removed' | 'metadata_updated' | 'collaborator_added' | 'collaborator_removed'
          metadata?: Record<string, unknown>
          created_at?: string
        }
        Update: {
          id?: string
          list_id?: string
          actor_id?: string | null
          activity_type?: 'item_added' | 'item_removed' | 'metadata_updated' | 'collaborator_added' | 'collaborator_removed'
          metadata?: Record<string, unknown>
          created_at?: string
        }
      }
      asset_list_user_state: {
        Row: {
          list_id: string
          user_id: string
          last_opened_at: string
        }
        Insert: {
          list_id: string
          user_id: string
          last_opened_at?: string
        }
        Update: {
          list_id?: string
          user_id?: string
          last_opened_at?: string
        }
      }
      asset_list_suggestions: {
        Row: {
          id: string
          list_id: string
          asset_id: string
          suggestion_type: 'add' | 'remove'
          suggested_by: string
          target_user_id: string
          status: 'pending' | 'accepted' | 'rejected'
          notes: string | null
          created_at: string | null
          responded_at: string | null
          response_notes: string | null
        }
        Insert: {
          id?: string
          list_id: string
          asset_id: string
          suggestion_type: 'add' | 'remove'
          suggested_by: string
          target_user_id: string
          status?: 'pending' | 'accepted' | 'rejected'
          notes?: string | null
          created_at?: string | null
          responded_at?: string | null
          response_notes?: string | null
        }
        Update: {
          id?: string
          list_id?: string
          asset_id?: string
          suggestion_type?: 'add' | 'remove'
          suggested_by?: string
          target_user_id?: string
          status?: 'pending' | 'accepted' | 'rejected'
          notes?: string | null
          created_at?: string | null
          responded_at?: string | null
          response_notes?: string | null
        }
      }
      asset_list_items: {
        Row: {
          id: string
          list_id: string
          asset_id: string
          added_at: string | null
          added_by: string | null
          notes: string | null
          sort_order: number | null
          group_id: string | null
        }
        Insert: {
          id?: string
          list_id: string
          asset_id: string
          added_at?: string | null
          added_by?: string | null
          notes?: string | null
          sort_order?: number | null
          group_id?: string | null
        }
        Update: {
          id?: string
          list_id?: string
          asset_id?: string
          added_at?: string | null
          added_by?: string | null
          notes?: string | null
          sort_order?: number | null
          group_id?: string | null
        }
      }
      asset_list_groups: {
        Row: {
          id: string
          list_id: string
          name: string
          color: string | null
          sort_order: number | null
          is_collapsed: boolean | null
          created_at: string | null
          created_by: string | null
        }
        Insert: {
          id?: string
          list_id: string
          name: string
          color?: string | null
          sort_order?: number | null
          is_collapsed?: boolean | null
          created_at?: string | null
          created_by?: string | null
        }
        Update: {
          id?: string
          list_id?: string
          name?: string
          color?: string | null
          sort_order?: number | null
          is_collapsed?: boolean | null
          created_at?: string | null
          created_by?: string | null
        }
      }
      asset_list_favorites: {
        Row: {
          id: string
          list_id: string
          user_id: string
          created_at: string | null
        }
        Insert: {
          id?: string
          list_id: string
          user_id: string
          created_at?: string | null
        }
        Update: {
          id?: string
          list_id?: string
          user_id?: string
          created_at?: string | null
        }
      }
      asset_list_collaborations: {
        Row: {
          id: string
          list_id: string
          user_id: string
          // read | write only. An 'admin' tier was in one CHECK constraint and
          // excluded by a second, so it was never storable; migration
          // 20261027013936 removed it from the vocabulary. Re-adding it is a
          // product decision that must also say what admin may do that write
          // may not. `note_collaborations` below is a different table — its
          // 'admin' is not governed by this.
          permission: 'read' | 'write'
          invited_by: string | null
          created_at: string | null
          updated_at: string | null
        }
        Insert: {
          id?: string
          list_id: string
          user_id: string
          permission?: 'read' | 'write'
          invited_by?: string | null
          created_at?: string | null
          updated_at?: string | null
        }
        Update: {
          id?: string
          list_id?: string
          user_id?: string
          permission?: 'read' | 'write'
          invited_by?: string | null
          created_at?: string | null
          updated_at?: string | null
        }
      }
      portfolios: {
        Row: {
          id: string
          name: string
          benchmark: string | null
          description: string | null
          created_at: string | null
          updated_at: string | null
          created_by: string | null
          holdings_source: 'live_feed' | 'manual_eod' | 'paper'
        }
        Insert: {
          id?: string
          name: string
          benchmark?: string | null
          description?: string | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
          holdings_source?: 'live_feed' | 'manual_eod' | 'paper'
        }
        Update: {
          id?: string
          name?: string
          benchmark?: string | null
          description?: string | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
          holdings_source?: 'live_feed' | 'manual_eod' | 'paper'
        }
      }
      themes: {
        Row: {
          id: string
          name: string
          theme_type: 'sector' | 'geography' | 'strategy' | 'macro' | 'general' | null
          color: string | null
          description: string | null
          lifecycle_status: 'emerging' | 'active' | 'playing_out' | 'played_out' | 'invalidated'
          is_archived: boolean
          is_public: boolean | null
          organization_id: string
          created_at: string | null
          created_by: string | null
          updated_at: string | null
          updated_by: string | null
        }
        Insert: {
          id?: string
          name: string
          theme_type?: 'sector' | 'geography' | 'strategy' | 'macro' | 'general' | null
          color?: string | null
          description?: string | null
          lifecycle_status?: 'emerging' | 'active' | 'playing_out' | 'played_out' | 'invalidated'
          is_archived?: boolean
          is_public?: boolean | null
          organization_id: string
          created_at?: string | null
          created_by?: string | null
          updated_at?: string | null
          updated_by?: string | null
        }
        Update: {
          id?: string
          name?: string
          theme_type?: 'sector' | 'geography' | 'strategy' | 'macro' | 'general' | null
          color?: string | null
          description?: string | null
          lifecycle_status?: 'emerging' | 'active' | 'playing_out' | 'played_out' | 'invalidated'
          is_archived?: boolean
          is_public?: boolean | null
          organization_id?: string
          created_at?: string | null
          created_by?: string | null
          updated_at?: string | null
          updated_by?: string | null
        }
      }
      theme_assets: {
        Row: {
          id: string
          theme_id: string
          asset_id: string
          added_by: string | null
          added_at: string | null
          notes: string | null
          created_at: string | null
          updated_at: string | null
        }
        Insert: {
          id?: string
          theme_id: string
          asset_id: string
          added_by?: string | null
          added_at?: string | null
          notes?: string | null
          created_at?: string | null
          updated_at?: string | null
        }
        Update: {
          id?: string
          theme_id?: string
          asset_id?: string
          added_by?: string | null
          added_at?: string | null
          notes?: string | null
          created_at?: string | null
          updated_at?: string | null
        }
      }
      users: {
        Row: {
          id: string
          email: string | null
          first_name: string | null
          last_name: string | null
          created_at: string | null
          updated_at: string | null
        }
        Insert: {
          id: string
          email?: string | null
          first_name?: string | null
          last_name?: string | null
          created_at?: string | null
          updated_at?: string | null
        }
        Update: {
          id?: string
          email?: string | null
          first_name?: string | null
          last_name?: string | null
          created_at?: string | null
          updated_at?: string | null
        }
      }
      assets: {
        Row: {
          id: string
          symbol: string
          company_name: string
          current_price: number | null
          market_cap: string | null
          sector: string | null
          priority: 'high' | 'medium' | 'low' | null
          process_stage: 'research' | 'analysis' | 'monitoring' | 'review' | 'archived' | null
          thesis: string | null
          bull_case: string | null
          bear_case: string | null
          base_case: string | null
          where_different: string | null
          risks_to_thesis: string | null
          created_at: string | null
          updated_at: string | null
          created_by: string | null
        }
        Insert: {
          id?: string
          symbol: string
          company_name: string
          current_price?: number | null
          market_cap?: string | null
          sector?: string | null
          priority?: 'high' | 'medium' | 'low' | null
          process_stage?: 'research' | 'analysis' | 'monitoring' | 'review' | 'archived' | null
          thesis?: string | null
          bull_case?: string | null
          bear_case?: string | null
          base_case?: string | null
          where_different?: string | null
          risks_to_thesis?: string | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
        }
        Update: {
          id?: string
          symbol?: string
          company_name?: string
          current_price?: number | null
          market_cap?: string | null
          sector?: string | null
          priority?: 'high' | 'medium' | 'low' | null
          process_stage?: 'research' | 'analysis' | 'monitoring' | 'review' | 'archived' | null
          thesis?: string | null
          bull_case?: string | null
          bear_case?: string | null
          base_case?: string | null
          where_different?: string | null
          risks_to_thesis?: string | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
        }
      }
      price_targets: {
        Row: {
          id: string
          asset_id: string
          type: 'bull' | 'base' | 'bear'
          price: number
          timeframe: string | null
          reasoning: string | null
          created_at: string | null
          updated_at: string | null
          created_by: string | null
        }
        Insert: {
          id?: string
          asset_id: string
          type: 'bull' | 'base' | 'bear'
          price: number
          timeframe?: string | null
          reasoning?: string | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
        }
        Update: {
          id?: string
          asset_id?: string
          type?: 'bull' | 'base' | 'bear'
          price?: number
          timeframe?: string | null
          reasoning?: string | null
          created_at?: string | null
          updated_at?: string | null
          created_by?: string | null
        }
      }
      user_actions: {
        Row: {
          id: string
          user_id: string
          asset_id: string | null
          action_type: 'thesis_edit' | 'bull_case_edit' | 'bear_case_edit' | 'base_case_edit' | 'price_target_add' | 'price_target_edit' | 'price_target_delete' | 'priority_change' | 'status_change' | 'note_add' | 'note_edit' | 'note_delete'
          field_name: string | null
          old_value: string | null
          new_value: string | null
          metadata: Json | null
          created_at: string | null
        }
        Insert: {
          id?: string
          user_id: string
          asset_id?: string | null
          action_type: 'thesis_edit' | 'bull_case_edit' | 'bear_case_edit' | 'base_case_edit' | 'price_target_add' | 'price_target_edit' | 'price_target_delete' | 'priority_change' | 'status_change' | 'note_add' | 'note_edit' | 'note_delete'
          field_name?: string | null
          old_value?: string | null
          new_value?: string | null
          metadata?: Json | null
          created_at?: string | null
        }
        Update: {
          id?: string
          user_id?: string
          asset_id?: string | null
          action_type?: 'thesis_edit' | 'bull_case_edit' | 'bear_case_edit' | 'base_case_edit' | 'price_target_add' | 'price_target_edit' | 'price_target_delete' | 'priority_change' | 'status_change' | 'note_add' | 'note_edit' | 'note_delete'
          field_name?: string | null
          old_value?: string | null
          new_value?: string | null
          metadata?: Json | null
          created_at?: string | null
        }
      }
      coverage: {
        Row: {
          id: string
          asset_id: string
          user_id: string
          analyst_name: string
          created_at: string | null
          updated_at: string | null
        }
        Insert: {
          id?: string
          asset_id: string
          user_id: string
          analyst_name?: string
          created_at?: string | null
          updated_at?: string | null
        }
        Update: {
          id?: string
          asset_id?: string
          user_id?: string
          analyst_name?: string
          created_at?: string | null
          updated_at?: string | null
        }
      }
      messages: {
        Row: {
          id: string
          content: string
          user_id: string
          context_type: 'asset' | 'portfolio' | 'theme' | 'note' | 'field'
          context_id: string
          field_name: string | null
          cited_content: string | null
          reply_to: string | null
          is_pinned: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          content: string
          user_id: string
          context_type: 'asset' | 'portfolio' | 'theme' | 'note' | 'field'
          context_id: string
          field_name?: string | null
          cited_content?: string | null
          reply_to?: string | null
          is_pinned?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          content?: string
          user_id?: string
          context_type?: 'asset' | 'portfolio' | 'theme' | 'note' | 'field'
          context_id?: string
          field_name?: string | null
          cited_content?: string | null
          reply_to?: string | null
          is_pinned?: boolean
          created_at?: string
          updated_at?: string
        }
      }
      conversations: {
        Row: {
          id: string
          name: string | null
          description: string
          is_group: boolean
          created_by: string | null
          created_at: string
          updated_at: string
          last_message_at: string
        }
        Insert: {
          id?: string
          name?: string | null
          description?: string
          is_group?: boolean
          created_by?: string | null
          created_at?: string
          updated_at?: string
          last_message_at?: string
        }
        Update: {
          id?: string
          name?: string | null
          description?: string
          is_group?: boolean
          created_by?: string | null
          created_at?: string
          updated_at?: string
          last_message_at?: string
        }
      }
      conversation_participants: {
        Row: {
          id: string
          conversation_id: string
          user_id: string
          joined_at: string
          last_read_at: string
          is_admin: boolean
        }
        Insert: {
          id?: string
          conversation_id: string
          user_id: string
          joined_at?: string
          last_read_at?: string
          is_admin?: boolean
        }
        Update: {
          id?: string
          conversation_id?: string
          user_id?: string
          joined_at?: string
          last_read_at?: string
          is_admin?: boolean
        }
      }
      conversation_messages: {
        Row: {
          id: string
          conversation_id: string
          user_id: string
          content: string
          reply_to: string | null
          is_edited: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          conversation_id: string
          user_id: string
          content: string
          reply_to?: string | null
          is_edited?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          conversation_id?: string
          user_id?: string
          content?: string
          reply_to?: string | null
          is_edited?: boolean
          created_at?: string
          updated_at?: string
        }
      }
      note_collaborations: {
        Row: {
          id: string
          note_id: string
          note_type: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general'
          user_id: string
          permission: 'read' | 'write' | 'admin'
          invited_by: string | null
          created_at: string | null
          updated_at: string | null
        }
        Insert: {
          id?: string
          note_id: string
          note_type: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general'
          user_id: string
          permission?: 'read' | 'write' | 'admin'
          invited_by?: string | null
          created_at?: string | null
          updated_at?: string | null
        }
        Update: {
          id?: string
          note_id?: string
          note_type?: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general'
          user_id?: string
          permission?: 'read' | 'write' | 'admin'
          invited_by?: string | null
          created_at?: string | null
          updated_at?: string | null
        }
      }
      notifications: {
        Row: {
          id: string
          user_id: string
          type: 'asset_field_change' | 'asset_priority_change' | 'asset_stage_change' | 'note_shared' | 'note_created' | 'price_target_change'
          title: string
          message: string
          context_type: 'asset' | 'note' | 'portfolio' | 'theme'
          context_id: string
          context_data: any
          is_read: boolean
          created_at: string
          read_at: string | null
        }
        Insert: {
          id?: string
          user_id: string
          type: 'asset_field_change' | 'asset_priority_change' | 'asset_stage_change' | 'note_shared' | 'note_created' | 'price_target_change'
          title: string
          message: string
          context_type: 'asset' | 'note' | 'portfolio' | 'theme'
          context_id: string
          context_data?: any
          is_read?: boolean
          created_at?: string
          read_at?: string | null
        }
        Update: {
          id?: string
          user_id?: string
          type?: 'asset_field_change' | 'asset_priority_change' | 'asset_stage_change' | 'note_shared' | 'note_created' | 'price_target_change'
          title?: string
          message?: string
          context_type?: 'asset' | 'note' | 'portfolio' | 'theme'
          context_id?: string
          context_data?: any
          is_read?: boolean
          created_at?: string
          read_at?: string | null
        }
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      /**
       * The transactional execution boundary (20261219220000).
       *
       * Declared here for the same reason as the three below: without an entry
       * the call falls through to the untyped overload, which narrows the
       * argument object to `undefined` and errors. Declaring it means a typo in
       * a parameter name is caught at compile time instead of arriving as a
       * runtime "function does not exist" during an approval.
       *
       * Note what is ABSENT from Args and cannot be supplied: portfolio_id,
       * organization_id, asset_id, the share count, the price and the NAV. The
       * server derives every one of them from the decision record. The numbers
       * that ARE here (p_expected_price, p_expected_delta_shares, p_book_digest)
       * are the preview's claim about what the PM saw, which the server checks
       * and refuses on disagreement — they are evidence, not instructions.
       */
      execute_decision_trade: {
        Args: {
          p_decision_request_id: string
          p_expected_price?: number | null
          p_expected_delta_shares?: number | null
          p_book_digest?: string | null
          p_price_override?: number | null
          p_price_override_reason?: string | null
          p_corrects_accepted_trade_id?: string | null
          p_decision_status?: string
          p_decision_note?: string | null
        }
        /** The committed trade and the figures it was committed on. */
        Returns: {
          accepted_trade_id: string
          action: string
          current_shares: number
          target_shares: number
          delta_shares: number
          price: number
          price_basis: string
          price_as_of: string | null
          notional: number
          current_weight: number
          target_weight: number
          weight_after: number
          nav_before: number
          nav_after: number
          funding: string
          decision_status: string
          book_digest: string
        }
      }
      portfolio_book_digest: {
        Args: { p_portfolio_id: string }
        /** null when the caller is outside the portfolio's organization. */
        Returns: string | null
      }
      /**
       * Security Release B. These three replace call sites that used to write
       * `messages` and `audit_events` directly; `authenticated` no longer holds
       * the UPDATE / INSERT grants those needed.
       *
       * They are declared here so the calls are checked rather than falling
       * through to the untyped overload — the rest of this file predates the
       * RPCs the app uses and does not describe them.
       */
      mark_messages_read: {
        Args: { p_message_ids: string[] }
        /** Rows acknowledged. Rows outside the caller's organization are skipped. */
        Returns: number
      }
      set_message_pinned: {
        Args: { p_message_id: string; p_pinned: boolean }
        /** false when the message is outside the caller's organization. */
        Returns: boolean
      }
      record_audit_event: {
        // No actor_id, org_id, actor_email, actor_name or checksum: those are
        // derived server-side and a caller must not be able to state them.
        Args: {
          p_entity_type: string
          p_entity_id: string
          p_action_type: string
          p_action_category: string
          p_entity_display_name?: string | null
          p_parent_entity_type?: string | null
          p_parent_entity_id?: string | null
          p_from_state?: Json | null
          p_to_state?: Json | null
          p_changed_fields?: string[] | null
          p_metadata?: Json
          p_asset_symbol?: string | null
          p_team_id?: string | null
        }
        /** The new event's id. */
        Returns: string
      }
      /**
       * The Ops console's client portfolio read.
       *
       * ── READ THIS BEFORE TRUSTING ANY DECLARATION IN THIS BLOCK ─────────
       *
       * The comment above says these are "declared here so the calls are
       * checked". That is not true today, and was measured on 2026-12-16:
       * the typecheck baseline already contains TS2345 "not assignable to
       * parameter of type 'undefined'" for `set_message_pinned` in
       * MessagingSection (2) and TradeIdeaDiscussion (1), and three more in
       * OpsClientDetailPage. Those are precisely the calls this block claims
       * to type. Every one of them falls through to the untyped overload
       * anyway, so the declarations are documentation, not enforcement.
       *
       * The likely cause is a `Database` shape that no longer satisfies what
       * the installed supabase-js requires of a typed client, so the generic
       * silently degrades. Diagnosing that is a separate piece of work and is
       * NOT done here.
       *
       * So: this entry records the RPC's real contract, which is worth having
       * written down. It does not make the call site safe, and the call site
       * says so rather than implying a check that is not running.
       *
       * SECURITY DEFINER, raises 'Platform admin required' unless
       * is_platform_admin(), and EXECUTE-granted to `authenticated` only.
       * Already deployed to staging and production. This is the authorized
       * substitute for a direct read of `portfolios`, whose SELECT policy has
       * no is_platform_admin() disjunct and therefore returns nothing for any
       * organization but the operator's own.
       */
      ops_client_portfolios: {
        Args: { p_org_id: string }
        Returns: {
          id: string
          name: string
          is_active: boolean | null
          created_at: string | null
        }[]
      }
      /**
       * Organization provider API key custody. Declared here for the same
       * reason as the three above: an undeclared RPC falls through to an
       * overload whose Args is `undefined`, so a call that passes arguments
       * does not typecheck.
       *
       * Note what is NOT here and cannot be: there is no RPC that returns a
       * key. `set_org_ai_api_key` writes into Vault and returns void;
       * `resolve_org_ai_config` is the only reader and is granted to
       * `service_role` alone, so it is unreachable from this client by design.
       * `get_org_ai_config_summary` reports `is_configured` instead.
       */
      set_org_ai_api_key: {
        /** The provider key, as typed by an org admin. Never read back. */
        Args: { p_key: string }
        /**
         * void. PostgREST sends `null` as the body; `unknown` rather than
         * `undefined` because postgrest-js reads `Returns` back out into the
         * builder's row type, and an `undefined` there makes the whole entry
         * fail to match `GenericFunction` -- at which point the call falls
         * through to the untyped overload whose args parameter is `undefined`,
         * and rejects the very argument this entry exists to describe.
         */
        Returns: unknown
      }
      clear_org_ai_api_key: {
        Args: Record<string, never>
        Returns: null
      }
      /**
       * Replaces the ops portal's two-statement delete, which removed
       * memberships and the organization in separate PostgREST transactions
       * and so destroyed the memberships whenever the second statement failed.
       * Memberships cascade from the organization, so the caller must not
       * delete them. Requires `is_platform_admin()` — the same predicate as
       * the DELETE policy on `organizations`.
       */
      delete_organization: {
        Args: { p_organization_id: string }
        /** The deleted organization's id. */
        Returns: string
      }
      /**
       * Security Release C. The only way to change a contribution's audience.
       * `authenticated` lost INSERT/UPDATE/DELETE on
       * contribution_visibility_targets and a BEFORE UPDATE trigger pins
       * asset_contributions.visibility and team_id, so the direct writes this
       * replaces are refused or silently inert.
       *
       * No user id: the caller is read from auth.uid() server-side, so
       * possessing a contribution id grants nothing.
       */
      set_contribution_audience: {
        Args: {
          p_contribution_id: string
          p_visibility: string
          p_node_ids?: string[]
        }
        /**
         * What was actually stored:
         * { contribution_id, visibility, node_ids, node_count }.
         * Returned so the client confirms rather than assumes.
         */
        Returns: Json
      }
    }
    Enums: {
      priority_level: 'high' | 'medium' | 'low'
      process_stage: 'research' | 'analysis' | 'monitoring' | 'review' | 'archived'
      price_target_type: 'bull' | 'base' | 'bear'
      action_type: 'thesis_edit' | 'bull_case_edit' | 'bear_case_edit' | 'base_case_edit' | 'price_target_add' | 'price_target_edit' | 'price_target_delete' | 'priority_change' | 'status_change' | 'note_add' | 'note_edit' | 'note_delete' | 'notebook_create' | 'notebook_edit' | 'notebook_delete' | 'theme_create' | 'theme_edit' | 'theme_delete' | 'portfolio_create' | 'portfolio_edit' | 'portfolio_delete'
      note_type: 'meeting' | 'call' | 'research' | 'idea' | 'analysis' | 'general'
      theme_type: 'sector' | 'geography' | 'strategy' | 'macro' | 'general'
      collaboration_permission: 'read' | 'write' | 'admin'
      notebook_type: 'asset' | 'theme' | 'portfolio' | 'custom'
      notification_type: 'asset_field_change' | 'asset_priority_change' | 'asset_stage_change' | 'note_shared' | 'note_created' | 'price_target_change' | 'price_target_expired' | 'list_suggestion_received' | 'list_suggestion_accepted' | 'list_suggestion_rejected' | 'new_message' | 'list_collaboration' | 'mention' | 'task_assigned' | 'stage_assigned' | 'workflow_invitation' | 'workflow_access_request' | 'simulation_shared' | 'share' | 'coverage_request' | 'trade_idea_created'
      list_type: 'mutual' | 'collaborative'
      suggestion_type: 'add' | 'remove'
      suggestion_status: 'pending' | 'accepted' | 'rejected'
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}