// Supabase schema types for the tables + RPCs this app uses. Hand-written (kept
// in step with supabase/migrations/*.sql) rather than generated, so typecheck
// works without a live project connection. The @nuxtjs/supabase module wires this
// into useSupabaseClient() / serverSupabaseServiceRole() via #supabase/database.
//
// If the schema grows, regenerate with:
//   supabase gen types typescript --project-id <ref> > app/types/database.types.ts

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
      notification_push_outbox: {
        Row: { id: string; user_id: string; actor_id: string | null; source_key: string; category: string; title: string; url: string; data: Json; attempts: number; available_at: string; lease_until: string | null; delivered_at: string | null; created_at: string }
        Insert: { user_id: string; source_key: string; category: string; title: string; url: string; actor_id?: string | null; data?: Json }
        Update: { lease_until?: string | null; delivered_at?: string | null; available_at?: string }
        Relationships: []
      }

      user_notification_preferences: {
        Row: { user_id: string; preferences: Json; updated_at: string }
        Insert: { user_id: string; preferences?: Json; updated_at?: string }
        Update: { preferences?: Json; updated_at?: string }
        Relationships: []
      }

      profiles: {
        Row: {
          id: string
          display_name: string | null
          description: string | null
          avatar_url: string | null
          banner_url: string | null
          username: string | null
          country_code: string | null
          accent_color: string | null
          show_country_on_posts: boolean
          show_accent_on_posts: boolean
          default_post_visibility: string
          profile_theme_preset: string | null
          // `unknown`, not Json, on the read side: the recursive Json type
          // makes ref/spread instantiation over profile rows explode (TS2589),
          // and readers sanitize the snapshot anyway. Insert/Update keep Json.
          profile_theme: unknown
          showcase_badges: unknown
          storage_mode: string
          /** Official Nexow account (the @nexow replier). Service-role managed (0176). */
          is_official: boolean
          payout_wallet: string | null
          marketplace_terms_version: number | null
          marketplace_terms_wallet: string | null
          marketplace_terms_signature: string | null
          marketplace_terms_signed_at: string | null
          updated_at: string
        }
        Insert: {
          id: string
          display_name?: string | null
          description?: string | null
          avatar_url?: string | null
          banner_url?: string | null
          username?: string | null
          country_code?: string | null
          accent_color?: string | null
          show_country_on_posts?: boolean
          show_accent_on_posts?: boolean
          default_post_visibility?: string
          profile_theme_preset?: string | null
          profile_theme?: Json | null
          showcase_badges?: Json
          storage_mode?: string
          is_official?: boolean
          payout_wallet?: string | null
          marketplace_terms_version?: number | null
          marketplace_terms_wallet?: string | null
          marketplace_terms_signature?: string | null
          marketplace_terms_signed_at?: string | null
          updated_at?: string
        }
        Update: {
          id?: string
          display_name?: string | null
          description?: string | null
          avatar_url?: string | null
          banner_url?: string | null
          username?: string | null
          country_code?: string | null
          accent_color?: string | null
          show_country_on_posts?: boolean
          show_accent_on_posts?: boolean
          default_post_visibility?: string
          profile_theme_preset?: string | null
          profile_theme?: Json | null
          showcase_badges?: Json
          storage_mode?: string
          is_official?: boolean
          payout_wallet?: string | null
          marketplace_terms_version?: number | null
          marketplace_terms_wallet?: string | null
          marketplace_terms_signature?: string | null
          marketplace_terms_signed_at?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      profile_posts: {
        Row: {
          id: string
          profile_id: string
          body: string | null
          kind: string
          artifact: Json | null
          visibility: string
          like_count: number
          comment_count: number
          install_count: number
          /** Distinct viewers who have OPENED this post (permalink, post modal,
           *  focus panel) — not feed impressions. Maintained by record_post_view. */
          view_count: number
          /** False for listing-backing posts that must not be advertised in the
           *  discover feed (bots/agents/themes, withdrawn listings). They stay
           *  readable, likeable and commentable on the listing itself. */
          feed_listed: boolean
          pinned_at: string | null
          created_at: string
          updated_at: string
          /** Emoji → reactor count (0197; a key is removed at 0). Optional: deploys
           *  ship before migrations, so an unmigrated database omits it. */
          reaction_counts?: Json
          /** Sum of reaction_counts (0197). */
          reaction_total?: number
          /** Bumped whenever any counter on the row changes (0197); keep the copy
           *  with the higher rev. */
          counts_rev?: number
        }
        Insert: {
          id?: string
          profile_id: string
          body?: string | null
          kind?: string
          artifact?: Json | null
          visibility?: string
          like_count?: number
          comment_count?: number
          install_count?: number
          view_count?: number
          feed_listed?: boolean
          pinned_at?: string | null
          created_at?: string
          updated_at?: string
          reaction_counts?: Json
          reaction_total?: number
          counts_rev?: number
        }
        Update: {
          id?: string
          profile_id?: string
          body?: string | null
          kind?: string
          artifact?: Json | null
          visibility?: string
          like_count?: number
          comment_count?: number
          install_count?: number
          view_count?: number
          feed_listed?: boolean
          pinned_at?: string | null
          created_at?: string
          updated_at?: string
          reaction_counts?: Json
          reaction_total?: number
          counts_rev?: number
        }
        Relationships: []
      }
      shared_screens: {
        Row: {
          id: string
          profile_id: string
          screen_id: string
          slug: string
          title: string
          payload: Json
          widget_meta: Json
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          profile_id: string
          screen_id: string
          slug: string
          title: string
          payload: Json
          widget_meta?: Json
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          profile_id?: string
          screen_id?: string
          slug?: string
          title?: string
          payload?: Json
          widget_meta?: Json
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      profile_boards: {
        Row: {
          id: string
          profile_id: string
          title: string
          description: string | null
          visibility: string
          position: number
          cover_url: string | null
          is_featured: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          profile_id: string
          title: string
          description?: string | null
          visibility?: string
          position?: number
          cover_url?: string | null
          is_featured?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          profile_id?: string
          title?: string
          description?: string | null
          visibility?: string
          position?: number
          cover_url?: string | null
          is_featured?: boolean
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      profile_board_items: {
        Row: {
          id: string
          board_id: string
          profile_id: string
          kind: string
          url: string | null
          storage_path: string | null
          artifact: Json | null
          meta: Json | null
          post_id: string | null
          position: number
          span_x: number
          span_y: number
          created_at: string
        }
        Insert: {
          id?: string
          board_id: string
          profile_id: string
          kind: string
          url?: string | null
          storage_path?: string | null
          artifact?: Json | null
          meta?: Json | null
          post_id?: string | null
          position?: number
          span_x?: number
          span_y?: number
          created_at?: string
        }
        Update: {
          id?: string
          board_id?: string
          profile_id?: string
          kind?: string
          url?: string | null
          storage_path?: string | null
          artifact?: Json | null
          meta?: Json | null
          post_id?: string | null
          position?: number
          span_x?: number
          span_y?: number
          created_at?: string
        }
        Relationships: []
      }
      profile_follows: {
        Row: {
          follower_id: string
          following_id: string
          created_at: string
        }
        Insert: {
          follower_id: string
          following_id: string
          created_at?: string
        }
        Update: {
          follower_id?: string
          following_id?: string
          created_at?: string
        }
        Relationships: []
      }
      profile_post_likes: {
        Row: {
          post_id: string
          profile_id: string
          created_at: string
        }
        Insert: {
          post_id: string
          profile_id: string
          created_at?: string
        }
        Update: {
          post_id?: string
          profile_id?: string
          created_at?: string
        }
        Relationships: []
      }
      profile_post_comment_likes: {
        Row: {
          comment_id: string
          profile_id: string
          created_at: string
        }
        Insert: {
          comment_id: string
          profile_id: string
          created_at?: string
        }
        Update: {
          comment_id?: string
          profile_id?: string
          created_at?: string
        }
        Relationships: []
      }
      profile_post_reactions: {
        Row: {
          post_id: string
          profile_id: string
          emoji: string
          created_at: string
        }
        Insert: {
          post_id: string
          profile_id: string
          emoji: string
          created_at?: string
        }
        Update: {
          post_id?: string
          profile_id?: string
          emoji?: string
          created_at?: string
        }
        Relationships: []
      }
      profile_post_comments: {
        Row: {
          id: string
          post_id: string
          profile_id: string
          parent_id: string | null
          body: string
          // A widget attached to the comment (0174), sanitized at rest.
          artifact: Json | null
          media: Json
          like_count: number
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          post_id: string
          profile_id: string
          parent_id?: string | null
          body: string
          artifact?: Json | null
          media?: Json
          like_count?: number
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          post_id?: string
          profile_id?: string
          parent_id?: string | null
          body?: string
          artifact?: Json | null
          media?: Json
          like_count?: number
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      community_reports: {
        Row: {
          id: string
          // Nulled when the reporter deletes their account (0157).
          reporter_id: string | null
          target_kind: 'post' | 'comment' | 'profile' | 'room' | 'room_message'
          post_id: string | null
          comment_id: string | null
          profile_id: string | null
          // Room reports (0208), filed through report_chat_room_content.
          chat_room_id: string | null
          chat_room_message_id: string | null
          reason: 'spam' | 'harassment' | 'illegal' | 'sexual' | 'other'
          detail: string | null
          status: 'open' | 'reviewed' | 'dismissed' | 'actioned'
          created_at: string
        }
        Insert: {
          id?: string
          reporter_id: string
          target_kind: 'post' | 'comment' | 'profile' | 'room' | 'room_message'
          post_id?: string | null
          comment_id?: string | null
          profile_id?: string | null
          chat_room_id?: string | null
          chat_room_message_id?: string | null
          reason: 'spam' | 'harassment' | 'illegal' | 'sexual' | 'other'
          detail?: string | null
          status?: 'open' | 'reviewed' | 'dismissed' | 'actioned'
          created_at?: string
        }
        Update: {
          id?: string
          reporter_id?: string
          target_kind?: 'post' | 'comment' | 'profile' | 'room' | 'room_message'
          post_id?: string | null
          comment_id?: string | null
          profile_id?: string | null
          chat_room_id?: string | null
          chat_room_message_id?: string | null
          reason?: 'spam' | 'harassment' | 'illegal' | 'sexual' | 'other'
          detail?: string | null
          status?: 'open' | 'reviewed' | 'dismissed' | 'actioned'
          created_at?: string
        }
        Relationships: []
      }
      workspace_layouts: {
        Row: {
          user_id: string
          layout: Json
          rev: number
          origin: string | null
          updated_at: string
        }
        Insert: {
          user_id: string
          layout: Json
          rev?: number
          origin?: string | null
          updated_at?: string
        }
        Update: {
          user_id?: string
          layout?: Json
          rev?: number
          origin?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      profile_notifications: {
        Row: {
          id: string
          recipient_id: string
          actor_id: string
          type: 'like' | 'comment' | 'follow' | 'mention' | 'reply' | 'install' | 'connection_request' | 'connection_accepted' | 'comment_like' | 'collab_invite' | 'dao_result' | 'dao_bounty' | 'dao_alert' | 'room_live' | 'room_mention' | 'room_reply' | 'room_live_soon'
          post_id: string | null
          comment_id: string | null
          request_id: string | null
          collab_session_id: string | null
          dao_proposal_id: string | null
          chat_room_id: string | null
          chat_room_message_id: string | null
          read: boolean
          created_at: string
        }
        Insert: {
          id?: string
          recipient_id: string
          actor_id: string
          type: 'like' | 'comment' | 'follow' | 'mention' | 'reply' | 'install' | 'connection_request' | 'connection_accepted' | 'comment_like' | 'collab_invite' | 'dao_result' | 'dao_bounty' | 'dao_alert' | 'room_live' | 'room_mention' | 'room_reply' | 'room_live_soon'
          post_id?: string | null
          comment_id?: string | null
          request_id?: string | null
          collab_session_id?: string | null
          dao_proposal_id?: string | null
          chat_room_id?: string | null
          chat_room_message_id?: string | null
          read?: boolean
          created_at?: string
        }
        Update: {
          id?: string
          recipient_id?: string
          actor_id?: string
          type?: 'like' | 'comment' | 'follow' | 'mention' | 'reply' | 'install' | 'connection_request' | 'connection_accepted' | 'comment_like' | 'collab_invite' | 'dao_result' | 'dao_bounty' | 'dao_alert' | 'room_live' | 'room_mention' | 'room_reply' | 'room_live_soon'
          post_id?: string | null
          comment_id?: string | null
          request_id?: string | null
          collab_session_id?: string | null
          dao_proposal_id?: string | null
          chat_room_id?: string | null
          chat_room_message_id?: string | null
          read?: boolean
          created_at?: string
        }
        Relationships: []
      }
      profile_connection_requests: {
        Row: {
          id: string
          requester_id: string
          recipient_id: string
          note: string | null
          contact_email: string | null
          status: 'pending' | 'accepted' | 'declined' | 'cancelled'
          created_at: string
          responded_at: string | null
        }
        Insert: {
          id?: string
          requester_id: string
          recipient_id: string
          note?: string | null
          contact_email?: string | null
          status?: 'pending' | 'accepted' | 'declined' | 'cancelled'
          created_at?: string
          responded_at?: string | null
        }
        Update: {
          id?: string
          requester_id?: string
          recipient_id?: string
          note?: string | null
          contact_email?: string | null
          status?: 'pending' | 'accepted' | 'declined' | 'cancelled'
          created_at?: string
          responded_at?: string | null
        }
        Relationships: []
      }
      profile_post_media: {
        Row: {
          id: string
          post_id: string
          profile_id: string
          url: string
          storage_path: string
          media_type: 'image' | 'video'
          /** Missing on a database that predates 20261122120000. */
          poster_url?: string | null
          position: number
          created_at: string
        }
        Insert: {
          id?: string
          post_id: string
          profile_id: string
          url: string
          storage_path: string
          media_type: 'image' | 'video'
          poster_url?: string | null
          position?: number
          created_at?: string
        }
        Update: {
          id?: string
          post_id?: string
          profile_id?: string
          url?: string
          storage_path?: string
          media_type?: 'image' | 'video'
          poster_url?: string | null
          position?: number
          created_at?: string
        }
        Relationships: []
      }
      user_sync: {
        Row: {
          user_id: string
          revision: number
          updated_at: string | null
          device_id: string | null
          includes_secrets: boolean
          storage_path: string | null
          checksum: string | null
          bundle_version: number | null
        }
        Insert: {
          user_id: string
          revision?: number
          updated_at?: string | null
          device_id?: string | null
          includes_secrets?: boolean
          storage_path?: string | null
          checksum?: string | null
          bundle_version?: number | null
        }
        Update: {
          user_id?: string
          revision?: number
          updated_at?: string | null
          device_id?: string | null
          includes_secrets?: boolean
          storage_path?: string | null
          checksum?: string | null
          bundle_version?: number | null
        }
        Relationships: []
      }
      sync_credentials: {
        Row: {
          id: string
          user_id: string
          ciphertext: string
          iv: string
          created_at: string
        }
        Insert: {
          id?: string
          user_id: string
          ciphertext: string
          iv: string
          created_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          ciphertext?: string
          iv?: string
          created_at?: string
        }
        Relationships: []
      }
      user_docs: {
        Row: {
          user_id: string
          collection: string
          doc_id: string
          data: Json | null
          deleted: boolean
          origin: string | null
          updated_at: string
        }
        Insert: {
          user_id: string
          collection: string
          doc_id: string
          data?: Json | null
          deleted?: boolean
          origin?: string | null
          updated_at?: string
        }
        Update: {
          user_id?: string
          collection?: string
          doc_id?: string
          data?: Json | null
          deleted?: boolean
          origin?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      google_accounts: {
        Row: {
          user_id: string
          email: string
          scopes: string[]
          refresh_ct: string
          refresh_iv: string
          access_ct: string | null
          access_iv: string | null
          expires_at: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          user_id: string
          email: string
          scopes?: string[]
          refresh_ct: string
          refresh_iv: string
          access_ct?: string | null
          access_iv?: string | null
          expires_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          user_id?: string
          email?: string
          scopes?: string[]
          refresh_ct?: string
          refresh_iv?: string
          access_ct?: string | null
          access_iv?: string | null
          expires_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      whatsapp_links: {
        Row: { user_id: string; phone: string; name: string; linked_at: string; updated_at: string }
        Insert: { user_id: string; phone?: string; name?: string; linked_at?: string; updated_at?: string }
        Update: { user_id?: string; phone?: string; name?: string; linked_at?: string; updated_at?: string }
        Relationships: []
      }
      whatsapp_chats: {
        Row: { user_id: string; wa_id: string; name: string; is_group: boolean; last_message_at: string | null; last_preview: string }
        Insert: { user_id: string; wa_id: string; name?: string; is_group?: boolean; last_message_at?: string | null; last_preview?: string }
        Update: { user_id?: string; wa_id?: string; name?: string; is_group?: boolean; last_message_at?: string | null; last_preview?: string }
        Relationships: []
      }
      whatsapp_messages: {
        Row: { id: number; user_id: string; wa_id: string; wamid: string; from_me: boolean; author: string; author_name: string; type: string; body: string; status: string | null; sent_at: string }
        Insert: { id?: number; user_id: string; wa_id: string; wamid: string; from_me: boolean; author?: string; author_name?: string; type?: string; body?: string; status?: string | null; sent_at: string }
        Update: { id?: number; user_id?: string; wa_id?: string; wamid?: string; from_me?: boolean; author?: string; author_name?: string; type?: string; body?: string; status?: string | null; sent_at?: string }
        Relationships: []
      }
      user_secrets: {
        Row: {
          user_id: string
          name: string
          ciphertext: string
          iv: string
          key_version: number
          key_fingerprint: string | null
          updated_at: string
        }
        Insert: {
          user_id: string
          name: string
          ciphertext: string
          iv: string
          key_version?: number
          key_fingerprint?: string | null
          updated_at?: string
        }
        Update: {
          user_id?: string
          name?: string
          ciphertext?: string
          iv?: string
          key_version?: number
          key_fingerprint?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      nexow_replies: {
        Row: {
          id: string
          post_id: string
          source_comment_id: string | null
          requester_id: string
          status: 'queued' | 'running' | 'done' | 'error' | 'skipped'
          error_code: string | null
          attempts: number
          manual_retries: number
          lease_until: string | null
          reply_comment_id: string | null
          model: string | null
          usage: Json | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          post_id: string
          source_comment_id?: string | null
          requester_id: string
          status?: 'queued' | 'running' | 'done' | 'error' | 'skipped'
          error_code?: string | null
          attempts?: number
          manual_retries?: number
          lease_until?: string | null
          reply_comment_id?: string | null
          model?: string | null
          usage?: Json | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          post_id?: string
          source_comment_id?: string | null
          requester_id?: string
          status?: 'queued' | 'running' | 'done' | 'error' | 'skipped'
          error_code?: string | null
          attempts?: number
          manual_retries?: number
          lease_until?: string | null
          reply_comment_id?: string | null
          model?: string | null
          usage?: Json | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      widget_build_jobs: {
        Row: {
          id: string
          user_id: string
          widget_id: string
          status: string
          payload: Json
          phase: string | null
          progress: Json | null
          pending_tool: Json | null
          error: string | null
          attempts: number
          lease_until: string | null
          version_id: string | null
          turn_id: string | null
          byok: boolean
          payer_id: string | null
          collab_session_id: string | null
          cancelled_at: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          user_id: string
          widget_id: string
          status?: string
          payload: Json
          phase?: string | null
          progress?: Json | null
          pending_tool?: Json | null
          error?: string | null
          attempts?: number
          lease_until?: string | null
          version_id?: string | null
          turn_id?: string | null
          byok?: boolean
          payer_id?: string | null
          collab_session_id?: string | null
          cancelled_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          widget_id?: string
          status?: string
          payload?: Json
          phase?: string | null
          progress?: Json | null
          pending_tool?: Json | null
          error?: string | null
          attempts?: number
          lease_until?: string | null
          version_id?: string | null
          turn_id?: string | null
          byok?: boolean
          payer_id?: string | null
          collab_session_id?: string | null
          cancelled_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      glance_feed_tokens: {
        Row: {
          id: string
          user_id: string
          token_hash: string
          label: string | null
          created_at: string
          last_used_at: string | null
          revoked_at: string | null
        }
        Insert: {
          id?: string
          user_id: string
          token_hash: string
          label?: string | null
          created_at?: string
          last_used_at?: string | null
          revoked_at?: string | null
        }
        Update: {
          id?: string
          user_id?: string
          token_hash?: string
          label?: string | null
          created_at?: string
          last_used_at?: string | null
          revoked_at?: string | null
        }
        Relationships: []
      }
      widget_build_reports: {
        Row: {
          id: string
          reporter_id: string
          widget_id: string
          message_id: string | null
          turn_id: string | null
          version_id: string | null
          message: string
          include_debug: boolean
          debug_payload: Json | null
          status: string
          created_at: string
        }
        Insert: {
          id?: string
          reporter_id: string
          widget_id: string
          message_id?: string | null
          turn_id?: string | null
          version_id?: string | null
          message: string
          include_debug?: boolean
          debug_payload?: Json | null
          status?: string
          created_at?: string
        }
        Update: {
          id?: string
          reporter_id?: string
          widget_id?: string
          message_id?: string | null
          turn_id?: string | null
          version_id?: string | null
          message?: string
          include_debug?: boolean
          debug_payload?: Json | null
          status?: string
          created_at?: string
        }
        Relationships: []
      }
      widget_build_likes: {
        Row: {
          id: string
          liker_id: string
          widget_id: string
          message_id: string | null
          turn_id: string | null
          version_id: string
          created_at: string
        }
        Insert: {
          id?: string
          liker_id: string
          widget_id: string
          message_id?: string | null
          turn_id?: string | null
          version_id: string
          created_at?: string
        }
        Update: {
          id?: string
          liker_id?: string
          widget_id?: string
          message_id?: string | null
          turn_id?: string | null
          version_id?: string
          created_at?: string
        }
        Relationships: []
      }
      /** The curated starter pack: which published assets ship as the built-in
       *  examples (0136). Written only by `bun run starter:seed` (service role);
       *  the client reads it to resolve slug → asset id for the environment it is
       *  actually running against. */
      widget_templates: {
        Row: {
          slug: string
          asset_id: string
          root_id: string
          version: number
          code_hash: string
          screen: string
          sort: number
          starter: boolean
          enabled: boolean
          updated_at: string
        }
        Insert: {
          slug: string
          asset_id: string
          root_id: string
          version?: number
          code_hash?: string
          screen?: string
          sort?: number
          starter?: boolean
          enabled?: boolean
          updated_at?: string
        }
        Update: {
          slug?: string
          asset_id?: string
          root_id?: string
          version?: number
          code_hash?: string
          screen?: string
          sort?: number
          starter?: boolean
          enabled?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      /** Copilot chat turn reports — "Report a problem" (0130). */
      copilot_turn_reports: {
        Row: {
          id: string
          reporter_id: string
          conversation_id: string
          message_id: string
          message: string
          include_debug: boolean
          debug_payload: Json | null
          status: string
          created_at: string
        }
        Insert: {
          id?: string
          reporter_id: string
          conversation_id: string
          message_id: string
          message: string
          include_debug?: boolean
          debug_payload?: Json | null
          status?: string
          created_at?: string
        }
        Update: {
          id?: string
          reporter_id?: string
          conversation_id?: string
          message_id?: string
          message?: string
          include_debug?: boolean
          debug_payload?: Json | null
          status?: string
          created_at?: string
        }
        Relationships: []
      }
      /** Copilot chat turn likes — "Went well" (0130). */
      copilot_turn_likes: {
        Row: {
          id: string
          liker_id: string
          conversation_id: string
          message_id: string
          created_at: string
        }
        Insert: {
          id?: string
          liker_id: string
          conversation_id: string
          message_id: string
          created_at?: string
        }
        Update: {
          id?: string
          liker_id?: string
          conversation_id?: string
          message_id?: string
          created_at?: string
        }
        Relationships: []
      }
      /** Durable Copilot runs — one server-owned assistant turn per row (0150). */
      copilot_runs: {
        Row: {
          id: string
          user_id: string
          conversation_id: string
          turn_id: string
          status: string
          payload: Json
          progress: Json | null
          pending_confirm: Json | null
          error: string | null
          attempts: number
          lease_until: string | null
          cancelled_at: string | null
          created_at: string
          updated_at: string
          layout_before: Json | null
          layout_after_rev: number | null
        }
        Insert: {
          id?: string
          user_id: string
          conversation_id: string
          turn_id: string
          status?: string
          payload: Json
          progress?: Json | null
          pending_confirm?: Json | null
          error?: string | null
          attempts?: number
          lease_until?: string | null
          cancelled_at?: string | null
          created_at?: string
          updated_at?: string
          layout_before?: Json | null
          layout_after_rev?: number | null
        }
        Update: {
          id?: string
          user_id?: string
          conversation_id?: string
          turn_id?: string
          status?: string
          payload?: Json
          progress?: Json | null
          pending_confirm?: Json | null
          error?: string | null
          attempts?: number
          lease_until?: string | null
          cancelled_at?: string | null
          created_at?: string
          updated_at?: string
          layout_before?: Json | null
          layout_after_rev?: number | null
        }
        Relationships: []
      }
      /** Browser calls of a Copilot server run + the resume ledger (0203): service role
       *  only — see server/utils/copilotBrowserCalls.ts. */
      copilot_run_calls: {
        Row: {
          run_id: string
          call_id: string
          user_id: string
          name: string
          input_hash: string
          asked_at: string
          claimed_at: string | null
          result: Json | null
          answered_at: string | null
        }
        Insert: {
          run_id: string
          call_id: string
          user_id: string
          name: string
          input_hash: string
          asked_at?: string
          claimed_at?: string | null
          result?: Json | null
          answered_at?: string | null
        }
        Update: {
          run_id?: string
          call_id?: string
          user_id?: string
          name?: string
          input_hash?: string
          asked_at?: string
          claimed_at?: string | null
          result?: Json | null
          answered_at?: string | null
        }
        Relationships: []
      }
      /** Per-lane Stop for crews (0190): service role only — see crewLaneStops.ts. */
      crew_lane_stops: {
        Row: {
          run_kind: string
          run_id: string
          lane_id: string
          user_id: string
          created_at: string
        }
        Insert: {
          run_kind: string
          run_id: string
          lane_id: string
          user_id: string
          created_at?: string
        }
        Update: {
          run_kind?: string
          run_id?: string
          lane_id?: string
          user_id?: string
          created_at?: string
        }
        Relationships: []
      }
      /** Web embeds (0214): the SHARED list of hosts that refuse to be framed, and of
       *  hosts that only let a cloud browser in through the residential proxy. Hosts and
       *  verdicts only, never who asked. Service role only (server/utils/webBrowserMemory). */
      web_embed_sites: {
        Row: {
          host: string
          verdict: 'blocked' | 'framable' | 'mixed' | null
          block: Json | null
          needs_proxy: boolean
          checked_at: string | null
          updated_at: string
        }
        Insert: {
          host: string
          verdict?: 'blocked' | 'framable' | 'mixed' | null
          block?: Json | null
          needs_proxy?: boolean
          checked_at?: string | null
          updated_at?: string
        }
        Update: {
          host?: string
          verdict?: 'blocked' | 'framable' | 'mixed' | null
          block?: Json | null
          needs_proxy?: boolean
          checked_at?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      /** Web embeds (0214): each widget's cloud browser — the Browserbase context holding
       *  its sign-ins, per (account, widget, key scope), and the page it was last on.
       *  Service role only; a context id never leaves the server. */
      web_browser_sessions: {
        Row: {
          user_id: string
          widget_id: string
          scope: 'platform' | 'own'
          context_id: string
          start_url: string | null
          last_url: string | null
          /** Title of the page it was last on (20261124100000), for the history list. */
          last_title: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          user_id: string
          widget_id: string
          scope: 'platform' | 'own'
          context_id: string
          start_url?: string | null
          last_url?: string | null
          last_title?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          user_id?: string
          widget_id?: string
          scope?: 'platform' | 'own'
          context_id?: string
          start_url?: string | null
          last_url?: string | null
          last_title?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      /** Phones: a Genymotion cloud Android device, with or without a Twilio number
       *  (0170; number optional since 0182 — `country_code` null means no number). */
      phones: {
        Row: {
          id: string
          user_id: string
          status: string
          phase: string | null
          power: string
          rent_epoch: number
          label: string | null
          country_code: string | null
          number_type: string | null
          phone_number: string | null
          twilio_number_sid: string | null
          geny_image_uuid: string | null
          geny_recipe_uuid: string | null
          geny_instance_uuid: string | null
          instance_state: string | null
          online_since: string | null
          last_saved_at: string | null
          last_seen_at: string | null
          billed_until: string | null
          rent_paid_until: string | null
          rent_grace_until: string | null
          pause_reason: string | null
          error: string | null
          attempts: number
          lease_until: string | null
          next_run_at: string
          terms_version: string
          terms_accepted_at: string
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          user_id: string
          status?: string
          phase?: string | null
          power?: string
          rent_epoch?: number
          label?: string | null
          country_code?: string | null
          number_type?: string | null
          phone_number?: string | null
          twilio_number_sid?: string | null
          geny_image_uuid?: string | null
          geny_recipe_uuid?: string | null
          geny_instance_uuid?: string | null
          instance_state?: string | null
          online_since?: string | null
          last_saved_at?: string | null
          last_seen_at?: string | null
          billed_until?: string | null
          rent_paid_until?: string | null
          rent_grace_until?: string | null
          pause_reason?: string | null
          error?: string | null
          attempts?: number
          lease_until?: string | null
          next_run_at?: string
          terms_version: string
          terms_accepted_at?: string
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          status?: string
          phase?: string | null
          power?: string
          rent_epoch?: number
          label?: string | null
          country_code?: string | null
          number_type?: string | null
          phone_number?: string | null
          twilio_number_sid?: string | null
          geny_image_uuid?: string | null
          geny_recipe_uuid?: string | null
          geny_instance_uuid?: string | null
          instance_state?: string | null
          online_since?: string | null
          last_saved_at?: string | null
          last_seen_at?: string | null
          billed_until?: string | null
          rent_paid_until?: string | null
          rent_grace_until?: string | null
          pause_reason?: string | null
          error?: string | null
          attempts?: number
          lease_until?: string | null
          next_run_at?: string
          terms_version?: string
          terms_accepted_at?: string
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      /** Inbound SMS to a phone's number (0170). */
      phone_messages: {
        Row: {
          id: string
          phone_id: string
          user_id: string
          direction: string
          from_number: string
          to_number: string
          body: string
          num_media: number
          provider_sid: string
          delivered_to_device_at: string | null
          delivery_attempts: number
          delivery_error: string | null
          created_at: string
        }
        Insert: {
          id?: string
          phone_id: string
          user_id: string
          direction: string
          from_number: string
          to_number: string
          body: string
          num_media?: number
          provider_sid: string
          delivered_to_device_at?: string | null
          delivery_attempts?: number
          delivery_error?: string | null
          created_at?: string
        }
        Update: {
          id?: string
          phone_id?: string
          user_id?: string
          direction?: string
          from_number?: string
          to_number?: string
          body?: string
          num_media?: number
          provider_sid?: string
          delivered_to_device_at?: string | null
          delivery_attempts?: number
          delivery_error?: string | null
          created_at?: string
        }
        Relationships: []
      }
      /** Public-widget live rooms: per-lineage shared board config (0127). */
      widget_rooms: {
        Row: {
          lineage_id: string
          owner_id: string
          enabled: boolean
          audience: string
          audience_tag: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          lineage_id: string
          owner_id: string
          enabled?: boolean
          audience?: string
          audience_tag?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          lineage_id?: string
          owner_id?: string
          enabled?: boolean
          audience?: string
          audience_tag?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      /** Shared mutable key/value board behind ctx.room (0127). Removals are
       *  tombstones (deleted = true), never row deletes — Realtime does not
       *  apply RLS to DELETE events. */
      widget_room_items: {
        Row: {
          lineage_id: string
          key: string
          value: Json
          author_id: string
          updated_by: string | null
          deleted: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          lineage_id: string
          key: string
          value: Json
          author_id: string
          updated_by?: string | null
          deleted?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          lineage_id?: string
          key?: string
          value?: Json
          author_id?: string
          updated_by?: string | null
          deleted?: boolean
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      /** One live screen-collaboration session (0129). Ended sessions are
       *  tombstones (status = 'ended'), never row deletes — a cascade would fan
       *  the whole screen's doc-key namespace out to every subscriber. */
      screen_collab_sessions: {
        Row: {
          id: string
          owner_id: string
          dashboard_id: string
          workspace_id: string
          title: string
          status: string
          allow_edit: boolean
          guest_ai_enabled: boolean
          ai_budget_credits: number
          ai_spent_credits: number
          created_at: string
          updated_at: string
          ended_at: string | null
        }
        Insert: {
          id?: string
          owner_id: string
          dashboard_id: string
          workspace_id: string
          title?: string
          status?: string
          allow_edit?: boolean
          guest_ai_enabled?: boolean
          ai_budget_credits?: number
          ai_spent_credits?: number
          created_at?: string
          updated_at?: string
          ended_at?: string | null
        }
        Update: {
          title?: string
          status?: string
          allow_edit?: boolean
          guest_ai_enabled?: boolean
          ai_budget_credits?: number
          ai_spent_credits?: number
          updated_at?: string
          ended_at?: string | null
        }
        Relationships: []
      }
      screen_collab_members: {
        Row: {
          session_id: string
          profile_id: string
          role: string
          added_by: string | null
          created_at: string
        }
        Insert: {
          session_id: string
          profile_id: string
          role?: string
          added_by?: string | null
          created_at?: string
        }
        Update: {
          role?: string
        }
        Relationships: []
      }
      /** The shared screen's geometry, CAS'd on `rev`. `origin` identifies the
       *  WRITER (device:tab) so a client recognises its own echo by identity
       *  rather than by number — the 0062 lesson. */
      screen_collab_layout: {
        Row: {
          session_id: string
          layout: Json
          rev: number
          origin: string | null
          updated_at: string
        }
        Insert: {
          session_id: string
          layout: Json
          rev?: number
          origin?: string | null
          updated_at?: string
        }
        Update: {
          layout?: Json
          rev?: number
          origin?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      /** Per-entity projection of the shared screen's widgets, mirroring
       *  user_docs. Removals are tombstones (deleted = true). */
      screen_collab_docs: {
        Row: {
          session_id: string
          collection: string
          doc_id: string
          data: Json | null
          deleted: boolean
          origin: string | null
          author_id: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          session_id: string
          collection: string
          doc_id: string
          data?: Json | null
          deleted?: boolean
          origin?: string | null
          author_id?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          data?: Json | null
          deleted?: boolean
          origin?: string | null
          author_id?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      screen_collab_claims: {
        Row: {
          session_id: string
          claim_key: string
          holder_id: string
          expires_at: string
          updated_at: string
        }
        Insert: {
          session_id: string
          claim_key: string
          holder_id: string
          expires_at: string
          updated_at?: string
        }
        Update: {
          holder_id?: string
          expires_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      bots: {
        Row: {
          id: string
          user_id: string
          title: string
          kind: string
          spec: Json
          code: string | null
          versions: Json
          active_version: string | null
          trigger_type: string
          schedule: string
          enabled: boolean
          delivery: string[]
          db_sink: Json | null
          webhook_sink: Json | null
          state: Json
          last_run_at: string | null
          last_status: string | null
          last_error: string | null
          last_ok_at: string | null
          next_run_at: string
          lease_until: string | null
          attempts: number
          consecutive_failures: number
          pause_reason: string | null
          migrated_to: string | null
          paused_at: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          user_id: string
          title?: string
          kind?: string
          spec?: Json
          code?: string | null
          versions?: Json
          active_version?: string | null
          trigger_type?: string
          schedule?: string
          enabled?: boolean
          delivery?: string[]
          db_sink?: Json | null
          webhook_sink?: Json | null
          state?: Json
          last_run_at?: string | null
          last_status?: string | null
          last_error?: string | null
          last_ok_at?: string | null
          next_run_at?: string
          lease_until?: string | null
          attempts?: number
          consecutive_failures?: number
          pause_reason?: string | null
          migrated_to?: string | null
          paused_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          title?: string
          kind?: string
          spec?: Json
          code?: string | null
          versions?: Json
          active_version?: string | null
          trigger_type?: string
          schedule?: string
          enabled?: boolean
          delivery?: string[]
          db_sink?: Json | null
          webhook_sink?: Json | null
          state?: Json
          last_run_at?: string | null
          last_status?: string | null
          last_error?: string | null
          last_ok_at?: string | null
          next_run_at?: string
          lease_until?: string | null
          attempts?: number
          consecutive_failures?: number
          pause_reason?: string | null
          migrated_to?: string | null
          paused_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      agent_deployments: {
        Row: {
          id: string
          user_id: string
          snapshot: Json
          enabled: boolean
          pause_reason: string | null
          migrated_to: string | null
          next_run_at: string | null
          lease_until: string | null
          attempts: number
          manual_requested: boolean
          last_run_at: string | null
          last_status: string | null
          last_error: string | null
          deployed_at: string
          created_at: string
          updated_at: string
        }
        Insert: {
          id: string
          user_id: string
          snapshot: Json
          enabled?: boolean
          pause_reason?: string | null
          migrated_to?: string | null
          next_run_at?: string | null
          lease_until?: string | null
          attempts?: number
          manual_requested?: boolean
          last_run_at?: string | null
          last_status?: string | null
          last_error?: string | null
          deployed_at?: string
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          snapshot?: Json
          enabled?: boolean
          pause_reason?: string | null
          migrated_to?: string | null
          next_run_at?: string | null
          lease_until?: string | null
          attempts?: number
          manual_requested?: boolean
          last_run_at?: string | null
          last_status?: string | null
          last_error?: string | null
          deployed_at?: string
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      agent_runs: {
        Row: {
          id: string
          agent_id: string
          user_id: string
          kind: string
          status: string
          started_at: string
          finished_at: string | null
          duration_ms: number | null
          model: string | null
          summary: string | null
          events: Json
          usage: Json | null
          error: string | null
        }
        Insert: {
          id?: string
          agent_id: string
          user_id: string
          kind?: string
          status?: string
          started_at?: string
          finished_at?: string | null
          duration_ms?: number | null
          model?: string | null
          summary?: string | null
          events?: Json
          usage?: Json | null
          error?: string | null
        }
        Update: {
          id?: string
          agent_id?: string
          user_id?: string
          kind?: string
          status?: string
          started_at?: string
          finished_at?: string | null
          duration_ms?: number | null
          model?: string | null
          summary?: string | null
          events?: Json
          usage?: Json | null
          error?: string | null
        }
        Relationships: []
      }
      agent_signals: {
        Row: {
          id: string
          agent_id: string
          user_id: string
          topic: string
          payload: Json
          delivery: string
          created_at: string
        }
        Insert: {
          id?: string
          agent_id: string
          user_id: string
          topic: string
          payload?: Json
          delivery?: string
          created_at?: string
        }
        Update: {
          id?: string
          agent_id?: string
          user_id?: string
          topic?: string
          payload?: Json
          delivery?: string
          created_at?: string
        }
        Relationships: []
      }
      // A bot's commit history (migration 0145). Append-only by policy: there is no
      // UPDATE grant on this table, so `Update` is declared for shape completeness only
      // — PostgREST rejects a PATCH against it. Amending a version means committing a
      // superseding one (origin 'amend'), the same rule the widget path follows.
      bot_versions: {
        Row: {
          id: string
          bot_id: string
          user_id: string
          prompt: string
          /** Serialized bot.json. TEXT, not jsonb — the version's identity is the hash
           *  of this exact string and jsonb would reorder its keys. */
          code: string
          parent_id: string | null
          usage: Json | null
          provenance: Json
          created_at: string
        }
        Insert: {
          id?: string
          bot_id: string
          user_id: string
          prompt?: string
          code: string
          parent_id?: string | null
          usage?: Json | null
          provenance?: Json
          created_at?: string
        }
        Update: {
          id?: string
          bot_id?: string
          user_id?: string
          prompt?: string
          code?: string
          parent_id?: string | null
          usage?: Json | null
          provenance?: Json
          created_at?: string
        }
        Relationships: []
      }
      // A bot's build conversation (migration 0145). `version_id` names the commit a turn
      // produced; nullable and not a FK so pruning a version never deletes the message
      // that explains it.
      bot_messages: {
        Row: {
          id: string
          bot_id: string
          user_id: string
          role: string
          content: string
          version_id: string | null
          usage: Json | null
          meta: Json
          created_at: string
        }
        Insert: {
          id?: string
          bot_id: string
          user_id: string
          role: string
          content?: string
          version_id?: string | null
          usage?: Json | null
          meta?: Json
          created_at?: string
        }
        Update: {
          id?: string
          bot_id?: string
          user_id?: string
          role?: string
          content?: string
          version_id?: string | null
          usage?: Json | null
          meta?: Json
          created_at?: string
        }
        Relationships: []
      }
      bot_runs: {
        Row: {
          id: string
          bot_id: string
          user_id: string
          started_at: string
          finished_at: string | null
          status: string
          duration_ms: number | null
          logs: Json
          usage: Json | null
          error: string | null
        }
        Insert: {
          id?: string
          bot_id: string
          user_id: string
          started_at?: string
          finished_at?: string | null
          status?: string
          duration_ms?: number | null
          logs?: Json
          usage?: Json | null
          error?: string | null
        }
        Update: {
          id?: string
          bot_id?: string
          user_id?: string
          started_at?: string
          finished_at?: string | null
          status?: string
          duration_ms?: number | null
          logs?: Json
          usage?: Json | null
          error?: string | null
        }
        Relationships: []
      }
      bot_signals: {
        Row: {
          id: string
          bot_id: string
          user_id: string
          topic: string
          payload: Json
          delivery: string
          created_at: string
        }
        Insert: {
          id?: string
          bot_id: string
          user_id: string
          topic: string
          payload?: Json
          delivery?: string
          created_at?: string
        }
        Update: {
          id?: string
          bot_id?: string
          user_id?: string
          topic?: string
          payload?: Json
          delivery?: string
          created_at?: string
        }
        Relationships: []
      }
      bot_connections: {
        Row: {
          id: string
          user_id: string
          provider_id: string
          label: string
          environment: string | null
          account_id: string | null
          meta: Json
          secret_ciphertext: string
          secret_iv: string
          created_at: string
        }
        Insert: {
          id?: string
          user_id: string
          provider_id: string
          label?: string
          environment?: string | null
          account_id?: string | null
          meta?: Json
          secret_ciphertext: string
          secret_iv: string
          created_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          provider_id?: string
          label?: string
          environment?: string | null
          account_id?: string | null
          meta?: Json
          secret_ciphertext?: string
          secret_iv?: string
          created_at?: string
        }
        Relationships: []
      }
      // One row per completed account deletion (0157). Service role only, and
      // deliberately names nobody: no user id, email or IP.
      account_deletion_log: {
        Row: {
          id: string
          deleted_at: string
          surface: 'web' | 'mobile'
          second_factor: boolean
          subscriptions_cancelled: number
          stripe_customer_removed: boolean
          storage_objects_removed: number
        }
        Insert: {
          id?: string
          deleted_at?: string
          surface: 'web' | 'mobile'
          second_factor?: boolean
          subscriptions_cancelled?: number
          stripe_customer_removed?: boolean
          storage_objects_removed?: number
        }
        Update: Record<string, never>
        Relationships: []
      }
      badge_rewards: {
        Row: {
          user_id: string
          badge_id: string
          tier: number
          credits: number
          lot_id: string | null
          granted_at: string
        }
        Insert: {
          user_id: string
          badge_id: string
          tier: number
          credits: number
          lot_id?: string | null
          granted_at?: string
        }
        Update: {
          user_id?: string
          badge_id?: string
          tier?: number
          credits?: number
          lot_id?: string | null
          granted_at?: string
        }
        Relationships: []
      }
      billing_transactions: {
        Row: {
          id: string
          user_id: string
          kind: string
          status: string
          amount_cents: number
          currency: string
          credits: number
          description: string | null
          plan_key: string | null
          invoice_url: string | null
          stripe_ref: string | null
          created_at: string
        }
        Insert: {
          id: string
          user_id: string
          kind: string
          status?: string
          amount_cents?: number
          currency?: string
          credits?: number
          description?: string | null
          plan_key?: string | null
          invoice_url?: string | null
          stripe_ref?: string | null
          created_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          kind?: string
          status?: string
          amount_cents?: number
          currency?: string
          credits?: number
          description?: string | null
          plan_key?: string | null
          invoice_url?: string | null
          stripe_ref?: string | null
          created_at?: string
        }
        Relationships: []
      }
      credit_accounts: {
        Row: {
          user_id: string
          balance: number
          held: number
          stripe_customer_id: string | null
          plan_key: string
          subscription_status: string | null
          current_period_end: string | null
          cancel_at_period_end: boolean
          updated_at: string
          vm_terms_version: number | null
          vm_terms_accepted_at: string | null
        }
        Insert: {
          user_id: string
          balance?: number
          held?: number
          stripe_customer_id?: string | null
          plan_key?: string
          subscription_status?: string | null
          current_period_end?: string | null
          cancel_at_period_end?: boolean
          updated_at?: string
          vm_terms_version?: number | null
          vm_terms_accepted_at?: string | null
        }
        Update: {
          user_id?: string
          balance?: number
          held?: number
          stripe_customer_id?: string | null
          plan_key?: string
          subscription_status?: string | null
          current_period_end?: string | null
          cancel_at_period_end?: boolean
          updated_at?: string
          vm_terms_version?: number | null
          vm_terms_accepted_at?: string | null
        }
        Relationships: []
      }
      credit_lots: {
        Row: {
          id: string
          user_id: string
          source: string
          amount: number
          remaining: number
          priority: number
          granted_at: string
          expires_at: string | null
          stripe_ref: string | null
          idempotency_key: string
          meta: Json
        }
        Insert: {
          id?: string
          user_id: string
          source: string
          amount: number
          remaining: number
          priority?: number
          granted_at?: string
          expires_at?: string | null
          stripe_ref?: string | null
          idempotency_key: string
          meta?: Json
        }
        Update: {
          id?: string
          user_id?: string
          source?: string
          amount?: number
          remaining?: number
          priority?: number
          granted_at?: string
          expires_at?: string | null
          stripe_ref?: string | null
          idempotency_key?: string
          meta?: Json
        }
        Relationships: []
      }
      credit_holds: {
        Row: {
          id: string
          user_id: string
          amount: number
          status: string
          route: string
          created_at: string
          expires_at: string
          pending_actual: number | null
          pending_usage: Json | null
          settled_amount: number | null
          settled_at: string | null
          idempotency_key: string
          meta: Json
        }
        Insert: {
          id?: string
          user_id: string
          amount: number
          status?: string
          route: string
          created_at?: string
          expires_at: string
          pending_actual?: number | null
          pending_usage?: Json | null
          settled_amount?: number | null
          settled_at?: string | null
          idempotency_key: string
          meta?: Json
        }
        Update: {
          id?: string
          user_id?: string
          amount?: number
          status?: string
          route?: string
          created_at?: string
          expires_at?: string
          pending_actual?: number | null
          pending_usage?: Json | null
          settled_amount?: number | null
          settled_at?: string | null
          idempotency_key?: string
          meta?: Json
        }
        Relationships: []
      }
      credit_ledger: {
        Row: {
          id: string
          user_id: string
          type: string
          amount: number
          hold_id: string | null
          lot_id: string | null
          balance_after: number
          usage: Json | null
          idempotency_key: string | null
          created_at: string
          meta: Json
        }
        Insert: {
          id?: string
          user_id: string
          type: string
          amount: number
          hold_id?: string | null
          lot_id?: string | null
          balance_after: number
          usage?: Json | null
          idempotency_key?: string | null
          created_at?: string
          meta?: Json
        }
        Update: {
          id?: string
          user_id?: string
          type?: string
          amount?: number
          hold_id?: string | null
          lot_id?: string | null
          balance_after?: number
          usage?: Json | null
          idempotency_key?: string | null
          created_at?: string
          meta?: Json
        }
        Relationships: []
      }
      ai_usage_events: {
        Row: {
          id: string
          user_id: string
          kind: string
          mode: string
          model: string
          label: string | null
          usage: Json
          credits: number
          hold_id: string | null
          ledger_id: string | null
          created_at: string
        }
        Insert: {
          id?: string
          user_id: string
          kind: string
          mode?: string
          model: string
          label?: string | null
          usage: Json
          credits: number
          hold_id?: string | null
          ledger_id?: string | null
          created_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          kind?: string
          mode?: string
          model?: string
          label?: string | null
          usage?: Json
          credits?: number
          hold_id?: string | null
          ledger_id?: string | null
          created_at?: string
        }
        Relationships: []
      }
      stripe_events: {
        Row: {
          id: string
          type: string
          received_at: string
          processed_at: string | null
        }
        Insert: {
          id: string
          type: string
          received_at?: string
          processed_at?: string | null
        }
        Update: {
          id?: string
          type?: string
          received_at?: string
          processed_at?: string | null
        }
        Relationships: []
      }
      profile_friends: {
        Row: {
          profile_a: string
          profile_b: string
          created_at: string
        }
        Insert: {
          profile_a: string
          profile_b: string
          created_at?: string
        }
        Update: {
          profile_a?: string
          profile_b?: string
          created_at?: string
        }
        Relationships: []
      }
      profile_friend_tags: {
        Row: {
          owner_id: string
          friend_id: string
          tag: string
          created_at: string
        }
        Insert: {
          owner_id: string
          friend_id: string
          tag: string
          created_at?: string
        }
        Update: {
          owner_id?: string
          friend_id?: string
          tag?: string
          created_at?: string
        }
        Relationships: []
      }
      profile_blocks: {
        Row: {
          blocker_id: string
          blocked_id: string
          created_at: string
        }
        Insert: {
          blocker_id: string
          blocked_id: string
          created_at?: string
        }
        Update: {
          blocker_id?: string
          blocked_id?: string
          created_at?: string
        }
        Relationships: []
      }
      dm_conversations: {
        Row: {
          id: string
          profile_a: string
          profile_b: string
          last_message_at: string | null
          last_message_body: string | null
          last_message_sender_id: string | null
          created_at: string
        }
        Insert: {
          id?: string
          profile_a: string
          profile_b: string
          last_message_at?: string | null
          last_message_body?: string | null
          last_message_sender_id?: string | null
          created_at?: string
        }
        Update: {
          id?: string
          profile_a?: string
          profile_b?: string
          last_message_at?: string | null
          last_message_body?: string | null
          last_message_sender_id?: string | null
          created_at?: string
        }
        Relationships: []
      }
      dm_messages: {
        Row: {
          id: string
          conversation_id: string
          sender_id: string
          recipient_id: string
          body: string
          attachments: Json
          read_at: string | null
          created_at: string
          edited_at: string | null
          deleted_at: string | null
        }
        Insert: {
          id?: string
          conversation_id: string
          sender_id: string
          recipient_id: string
          body: string
          attachments?: Json
          read_at?: string | null
          created_at?: string
          edited_at?: string | null
          deleted_at?: string | null
        }
        Update: {
          id?: string
          conversation_id?: string
          sender_id?: string
          recipient_id?: string
          body?: string
          attachments?: Json
          read_at?: string | null
          created_at?: string
          edited_at?: string | null
          deleted_at?: string | null
        }
        Relationships: []
      }
      dm_message_hides: {
        Row: {
          profile_id: string
          message_id: string | null
          group_message_id: string | null
          hidden_at: string
        }
        Insert: {
          profile_id: string
          message_id?: string | null
          group_message_id?: string | null
          hidden_at?: string
        }
        Update: {
          profile_id?: string
          message_id?: string | null
          group_message_id?: string | null
          hidden_at?: string
        }
        Relationships: []
      }
      dm_thread_states: {
        Row: {
          id: string
          profile_id: string
          conversation_id: string | null
          group_id: string | null
          archived_at: string | null
          cleared_at: string | null
          updated_at: string
        }
        Insert: {
          id?: string
          profile_id: string
          conversation_id?: string | null
          group_id?: string | null
          archived_at?: string | null
          cleared_at?: string | null
          updated_at?: string
        }
        Update: {
          id?: string
          profile_id?: string
          conversation_id?: string | null
          group_id?: string | null
          archived_at?: string | null
          cleared_at?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      dm_message_reactions: {
        Row: {
          message_id: string
          user_id: string
          emoji: string
          created_at: string
        }
        Insert: {
          message_id: string
          user_id: string
          emoji: string
          created_at?: string
        }
        Update: {
          message_id?: string
          user_id?: string
          emoji?: string
          created_at?: string
        }
        Relationships: []
      }
      dm_group_message_reactions: {
        Row: {
          message_id: string
          group_id: string
          user_id: string
          emoji: string
          created_at: string
        }
        Insert: {
          message_id: string
          /** Filled from the message by a trigger; any value sent is replaced. */
          group_id: string
          user_id: string
          emoji: string
          created_at?: string
        }
        Update: {
          message_id?: string
          group_id?: string
          user_id?: string
          emoji?: string
          created_at?: string
        }
        Relationships: []
      }
      dm_groups: {
        Row: {
          id: string
          creator_id: string
          title: string
          created_at: string
          last_message_at: string
          last_message_preview: string | null
          last_message_sender_id: string | null
        }
        Insert: {
          id?: string
          creator_id: string
          title: string
          created_at?: string
          last_message_at?: string
          last_message_preview?: string | null
          last_message_sender_id?: string | null
        }
        Update: {
          id?: string
          creator_id?: string
          title?: string
          created_at?: string
          last_message_at?: string
          last_message_preview?: string | null
          last_message_sender_id?: string | null
        }
        Relationships: []
      }
      widget_app_tickets: {
        Row: {
          id: string
          token_hash: string
          user_id: string
          widget_id: string
          kind: string
          session_id: string
          created_at: string
          expires_at: string
          consumed_at: string | null
        }
        Insert: {
          id?: string
          token_hash: string
          user_id: string
          widget_id: string
          kind: string
          session_id: string
          created_at?: string
          expires_at: string
          consumed_at?: string | null
        }
        Update: {
          consumed_at?: string | null
        }
        Relationships: []
      }
      dm_group_events: {
        Row: {
          id: string
          group_id: string
          creator_id: string
          title: string
          note: string | null
          all_day: boolean
          starts_on: string
          ends_on: string
          starts_at: string | null
          ends_at: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          group_id: string
          creator_id: string
          title: string
          note?: string | null
          all_day?: boolean
          starts_on: string
          ends_on: string
          starts_at?: string | null
          ends_at?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          title?: string
          note?: string | null
          all_day?: boolean
          starts_on?: string
          ends_on?: string
          starts_at?: string | null
          ends_at?: string | null
        }
        Relationships: []
      }
      dm_group_event_attendees: {
        Row: {
          event_id: string
          profile_id: string
          created_at: string
        }
        Insert: {
          event_id: string
          profile_id: string
          created_at?: string
        }
        Update: {
          event_id?: string
          profile_id?: string
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'dm_group_event_attendees_event_id_fkey'
            columns: ['event_id']
            isOneToOne: false
            referencedRelation: 'dm_group_events'
            referencedColumns: ['id']
          }
        ]
      }
      dm_group_members: {
        Row: {
          group_id: string
          profile_id: string
          added_by: string | null
          joined_at: string
          last_read_at: string | null
          left_at: string | null
          removed_by: string | null
        }
        Insert: {
          group_id: string
          profile_id: string
          added_by?: string | null
          joined_at?: string
          last_read_at?: string | null
          left_at?: string | null
          removed_by?: string | null
        }
        Update: {
          group_id?: string
          profile_id?: string
          added_by?: string | null
          joined_at?: string
          last_read_at?: string | null
          left_at?: string | null
          removed_by?: string | null
        }
        Relationships: []
      }
      dm_group_messages: {
        Row: {
          id: string
          group_id: string
          sender_id: string
          body: string
          attachments: Json
          created_at: string
          edited_at: string | null
          deleted_at: string | null
        }
        Insert: {
          id?: string
          group_id: string
          sender_id: string
          body: string
          attachments?: Json
          created_at?: string
          edited_at?: string | null
          deleted_at?: string | null
        }
        Update: {
          id?: string
          group_id?: string
          sender_id?: string
          body?: string
          attachments?: Json
          created_at?: string
          edited_at?: string | null
          deleted_at?: string | null
        }
        Relationships: []
      }
      chat_rooms: {
        Row: {
          id: string
          kind: string
          title: string
          description: string | null
          creator_id: string | null
          member_count: number
          cover_url: string | null
          cover_kind: string | null
          message_count: number
          asset_count: number
          created_at: string
          last_message_at: string
          last_message_preview: string | null
          last_message_sender_id: string | null
          live_session_id: string | null
          live_started_at: string | null
          slow_mode_seconds: number
          // 0210: one of ROOM_CATEGORIES (app/community/roomCategories.ts).
          category: string | null
          // 0211: the next announced live, for the card's countdown.
          next_live_at: string | null
          next_live_schedule_id: string | null
          // 0212: a live screen pinned to the room.
          screen_session_id: string | null
          screen_attached_at: string | null
        }
        Insert: {
          id?: string
          kind: string
          title: string
          description?: string | null
          creator_id?: string | null
          member_count?: number
          cover_url?: string | null
          cover_kind?: string | null
          message_count?: number
          asset_count?: number
          created_at?: string
          last_message_at?: string
          last_message_preview?: string | null
          last_message_sender_id?: string | null
          live_session_id?: string | null
          live_started_at?: string | null
          slow_mode_seconds?: number
          category?: string | null
          next_live_at?: string | null
          next_live_schedule_id?: string | null
          screen_session_id?: string | null
          screen_attached_at?: string | null
        }
        Update: {
          id?: string
          kind?: string
          title?: string
          description?: string | null
          creator_id?: string | null
          member_count?: number
          cover_url?: string | null
          cover_kind?: string | null
          message_count?: number
          asset_count?: number
          created_at?: string
          last_message_at?: string
          last_message_preview?: string | null
          last_message_sender_id?: string | null
          live_session_id?: string | null
          live_started_at?: string | null
          slow_mode_seconds?: number
          category?: string | null
          next_live_at?: string | null
          next_live_schedule_id?: string | null
          screen_session_id?: string | null
          screen_attached_at?: string | null
        }
        Relationships: []
      }
      chat_room_message_reactions: {
        Row: {
          message_id: string
          room_id: string
          user_id: string
          emoji: string
          created_at: string
        }
        Insert: {
          message_id: string
          // Set by a trigger from the message; any value is overwritten.
          room_id?: string
          user_id: string
          emoji: string
          created_at?: string
        }
        Update: {
          message_id?: string
          room_id?: string
          user_id?: string
          emoji?: string
          created_at?: string
        }
        Relationships: []
      }
      chat_room_live_schedules: {
        Row: {
          id: string
          room_id: string
          host_id: string
          title: string
          starts_at: string
          created_at: string
          canceled_at: string | null
          reminded_at: string | null
          session_id: string | null
          rsvp_count: number
        }
        Insert: never
        Update: never
        Relationships: []
      }
      chat_room_live_rsvps: {
        Row: { schedule_id: string; profile_id: string; created_at: string }
        Insert: never
        Update: never
        Relationships: []
      }
      chat_room_live_stage: {
        Row: { session_id: string; profile_id: string; room_id: string; state: string; updated_at: string }
        Insert: never
        Update: never
        Relationships: []
      }
      chat_room_restrictions: {
        Row: {
          room_id: string
          profile_id: string
          kind: string
          reason: string | null
          expires_at: string | null
          created_by: string | null
          created_at: string
        }
        Insert: {
          room_id: string
          profile_id: string
          kind: string
          reason?: string | null
          expires_at?: string | null
          created_by?: string | null
          created_at?: string
        }
        Update: {
          room_id?: string
          profile_id?: string
          kind?: string
          reason?: string | null
          expires_at?: string | null
          created_by?: string | null
          created_at?: string
        }
        Relationships: []
      }
      chat_room_invites: {
        // token_hash is never readable by clients (column grant); it is left out on purpose.
        Row: {
          id: string
          room_id: string
          created_by: string | null
          label: string | null
          created_at: string
          expires_at: string
          max_uses: number | null
          uses: number
          revoked_at: string | null
        }
        Insert: never
        Update: never
        Relationships: []
      }
      chat_room_mod_log: {
        Row: {
          id: string
          room_id: string
          actor_id: string | null
          action: string
          target_profile_id: string | null
          target_message_id: string | null
          detail: unknown
          created_at: string
        }
        Insert: {
          id?: string
          room_id: string
          actor_id?: string | null
          action: string
          target_profile_id?: string | null
          target_message_id?: string | null
          detail?: Json
          created_at?: string
        }
        Update: {
          id?: string
          room_id?: string
          actor_id?: string | null
          action?: string
          target_profile_id?: string | null
          target_message_id?: string | null
          detail?: Json
          created_at?: string
        }
        Relationships: []
      }
      calls: {
        Row: {
          id: string
          kind: string
          peer_id: string | null
          group_id: string | null
          initiator_id: string
          media: string
          status: string
          started_at: string
          answered_at: string | null
          ended_at: string | null
          ended_reason: string | null
          heartbeat_at: string
          kwami_mode: string
          kwami_invited_by: string | null
        }
        Insert: {
          id?: string
          kind: string
          peer_id?: string | null
          group_id?: string | null
          initiator_id: string
          media?: string
          status?: string
          started_at?: string
          answered_at?: string | null
          ended_at?: string | null
          ended_reason?: string | null
          heartbeat_at?: string
          kwami_mode?: string
          kwami_invited_by?: string | null
        }
        Update: {
          id?: string
          kind?: string
          peer_id?: string | null
          group_id?: string | null
          initiator_id?: string
          media?: string
          status?: string
          started_at?: string
          answered_at?: string | null
          ended_at?: string | null
          ended_reason?: string | null
          heartbeat_at?: string
          kwami_mode?: string
          kwami_invited_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "calls_peer_id_fkey"
            columns: ["peer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "calls_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "dm_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "calls_initiator_id_fkey"
            columns: ["initiator_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "calls_kwami_invited_by_fkey"
            columns: ["kwami_invited_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      call_participants: {
        Row: {
          call_id: string
          user_id: string
          state: string
          with_video: boolean
          invited_at: string
          joined_at: string | null
          left_at: string | null
        }
        Insert: {
          call_id: string
          user_id: string
          state?: string
          with_video?: boolean
          invited_at?: string
          joined_at?: string | null
          left_at?: string | null
        }
        Update: {
          call_id?: string
          user_id?: string
          state?: string
          with_video?: boolean
          invited_at?: string
          joined_at?: string | null
          left_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "call_participants_call_id_fkey"
            columns: ["call_id"]
            isOneToOne: false
            referencedRelation: "calls"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "call_participants_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      call_summaries: {
        Row: {
          call_id: string
          summary: string
          action_items: Json
          created_at: string
        }
        Insert: {
          call_id: string
          summary: string
          action_items?: Json
          created_at?: string
        }
        Update: {
          call_id?: string
          summary?: string
          action_items?: Json
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "call_summaries_call_id_fkey"
            columns: ["call_id"]
            isOneToOne: true
            referencedRelation: "calls"
            referencedColumns: ["id"]
          }
        ]
      }
      call_transcript_segments: {
        Row: {
          id: number
          call_id: string
          speaker_id: string | null
          is_kwami: boolean
          text: string
          t_offset_ms: number
          created_at: string
        }
        Insert: {
          id?: number
          call_id: string
          speaker_id?: string | null
          is_kwami?: boolean
          text: string
          t_offset_ms?: number
          created_at?: string
        }
        Update: {
          id?: number
          call_id?: string
          speaker_id?: string | null
          is_kwami?: boolean
          text?: string
          t_offset_ms?: number
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "call_transcript_segments_call_id_fkey"
            columns: ["call_id"]
            isOneToOne: false
            referencedRelation: "calls"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "call_transcript_segments_speaker_id_fkey"
            columns: ["speaker_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          }
        ]
      }
      chat_room_live_sessions: {
        Row: {
          id: string
          room_id: string
          host_id: string
          started_at: string
          heartbeat_at: string
          ended_at: string | null
          sources: unknown
          recording: boolean
          recording_url: string | null
          message_id: string | null
          peak_viewers: number
        }
        Insert: {
          id?: string
          room_id: string
          host_id: string
          started_at?: string
          heartbeat_at?: string
          ended_at?: string | null
          sources?: Json
          recording?: boolean
          recording_url?: string | null
          message_id?: string | null
          peak_viewers?: number
        }
        Update: {
          id?: string
          room_id?: string
          host_id?: string
          started_at?: string
          heartbeat_at?: string
          ended_at?: string | null
          sources?: Json
          recording?: boolean
          recording_url?: string | null
          message_id?: string | null
          peak_viewers?: number
        }
        Relationships: []
      }
      chat_room_presence: {
        Row: {
          room_id: string
          profile_id: string
          last_active_at: string
        }
        Insert: {
          room_id: string
          profile_id: string
          last_active_at?: string
        }
        Update: {
          room_id?: string
          profile_id?: string
          last_active_at?: string
        }
        Relationships: []
      }
      chat_room_members: {
        Row: {
          room_id: string
          profile_id: string
          role: string
          added_by: string | null
          joined_at: string
          last_read_at: string | null
          notify_level: string
        }
        Insert: {
          room_id: string
          profile_id: string
          role?: string
          added_by?: string | null
          joined_at?: string
          last_read_at?: string | null
          notify_level?: string
        }
        Update: {
          room_id?: string
          profile_id?: string
          role?: string
          added_by?: string | null
          joined_at?: string
          last_read_at?: string | null
          notify_level?: string
        }
        Relationships: []
      }
      chat_room_messages: {
        Row: {
          id: string
          room_id: string
          sender_id: string
          kind: string
          body: string | null
          media_url: string | null
          // `unknown`, not Json, on the read side: the recursive Json type
          // makes ref/spread instantiation over message rows explode
          // (TS2589) once held in a Vue ref — see profiles.profile_theme for
          // the same workaround. Insert/Update keep Json.
          media_meta: unknown
          created_at: string
          deleted_at: string | null
          // 0208: who deleted it (the sender, or a moderator), and pins.
          deleted_by: string | null
          pinned_at: string | null
          pinned_by: string | null
          // 0209: replies, edits, reactions ({emoji: count}).
          reply_to_id: string | null
          edited_at: string | null
          reaction_counts: unknown
        }
        Insert: {
          id?: string
          room_id: string
          sender_id: string
          kind: string
          body?: string | null
          media_url?: string | null
          media_meta?: Json | null
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          pinned_at?: string | null
          pinned_by?: string | null
          reply_to_id?: string | null
          edited_at?: string | null
          reaction_counts?: Json
        }
        Update: {
          id?: string
          room_id?: string
          sender_id?: string
          kind?: string
          body?: string | null
          media_url?: string | null
          media_meta?: Json | null
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          pinned_at?: string | null
          pinned_by?: string | null
          reply_to_id?: string | null
          edited_at?: string | null
          reaction_counts?: Json
        }
        Relationships: []
      }
      shared_themes: {
        Row: {
          id: string
          profile_id: string
          name: string
          description: string | null
          prefs: Json
          install_count: number
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          profile_id: string
          name: string
          description?: string | null
          prefs: Json
          install_count?: number
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          profile_id?: string
          name?: string
          description?: string | null
          prefs?: Json
          install_count?: number
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      user_theme_installs: {
        Row: {
          id: string
          user_id: string
          theme_id: string
          installed_at: string
        }
        Insert: {
          id?: string
          user_id: string
          theme_id: string
          installed_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          theme_id?: string
          installed_at?: string
        }
        Relationships: []
      }
      // Append-only publication history for shareable assets (widget / screen /
      // workspace). Rows are immutable apart from install_count, unlisted and the
      // announcement-post pointer — hence the narrow Update shape.
      marketplace_activity: {
        Row: {
          id: string
          /** 'published' | 'installed' | 'forked' */
          kind: string
          asset_id: string | null
          /** Denormalized so an event survives its asset being withdrawn. */
          lineage_id: string | null
          actor_id: string | null
          actor_username: string
          title: string
          /** The asset kind the event is about ('widget' | 'screen' | …). */
          kind_of: string
          /** For 'forked'/'installed': whose work it was. */
          origin_username: string
          /** For 'forked': the lineage that was forked, so an open catalogue can
           *  bump the source listing's fork counter live. */
          origin_lineage_id: string | null
          created_at: string
        }
        Insert: {
          id?: string
          kind: string
          asset_id?: string | null
          lineage_id?: string | null
          actor_id?: string | null
          actor_username?: string
          title?: string
          kind_of?: string
          origin_username?: string
          origin_lineage_id?: string | null
          created_at?: string
        }
        Update: {
          id?: string
          kind?: string
          asset_id?: string | null
          lineage_id?: string | null
          actor_id?: string | null
          actor_username?: string
          title?: string
          kind_of?: string
          origin_username?: string
          origin_lineage_id?: string | null
          created_at?: string
        }
        Relationships: []
      }
      marketplace_assets: {
        Row: {
          id: string
          kind: string
          root_id: string
          parent_id: string | null
          version: number
          author_id: string | null
          author_username: string
          origin_author_id: string | null
          origin_author_username: string
          title: string
          description: string
          category: string
          subcategory: string
          tags: Json
          connectors: Json
          payload: Json
          media: Json
          install_count: number
          view_count: number
          unlisted: boolean
          post_id: string | null
          published_at: string
          price_usdc: number
          seller_wallet: string
          /** The widget lineage this listing publishes (0103) — indexed, so forks are
           *  a lookup rather than a jsonb scan. Null for kinds with no widget lineage. */
          lineage_id: string | null
          forked_from_lineage_id: string | null
        }
        Insert: {
          id?: string
          kind: string
          root_id: string
          parent_id?: string | null
          version?: number
          author_id?: string | null
          author_username?: string
          origin_author_id?: string | null
          origin_author_username?: string
          title?: string
          description?: string
          category?: string
          subcategory?: string
          tags?: Json
          connectors?: Json
          payload: Json
          media?: Json
          install_count?: number
          unlisted?: boolean
          post_id?: string | null
          published_at?: string
          price_usdc?: number
          seller_wallet?: string
        }
        // The freeze trigger rejects everything else. What stays mutable is how a
        // listing is PRESENTED and priced — never what it is.
        Update: {
          unlisted?: boolean
          price_usdc?: number
          seller_wallet?: string
          media?: Json
          subcategory?: string
        }
        Relationships: []
      }
      marketplace_orders: {
        Row: {
          id: string
          asset_id: string
          root_id: string
          kind: string
          title: string
          seller_id: string | null
          seller_wallet: string
          // Nulled when the buyer deletes their account (0157): a paid order outlives them.
          buyer_id: string | null
          amount_usdc: number
          currency: string
          chain: string
          status: string
          tx_signature: string | null
          failure: string | null
          created_at: string
          paid_at: string | null
          expires_at: string
        }
        // Orders are opened by create_marketplace_order and settled by the verify
        // endpoint (service role) — never inserted from a client.
        Insert: {
          id?: string
          asset_id: string
          root_id: string
          kind: string
          title?: string
          seller_id?: string | null
          seller_wallet: string
          buyer_id: string
          amount_usdc: number
          currency?: string
          chain?: string
          status?: string
          tx_signature?: string | null
          failure?: string | null
          created_at?: string
          paid_at?: string | null
          expires_at?: string
        }
        Update: {
          status?: string
          tx_signature?: string | null
          failure?: string | null
          paid_at?: string | null
        }
        Relationships: []
      }
      // The legs of one payment (0111): the seller's remainder plus one row per
      // upstream author owed a royalty. Written by create_marketplace_order and read
      // back by the verifier — never inserted or amended from a client, because a
      // buyer who could describe their own split could cancel a royalty by omitting it.
      marketplace_order_payouts: {
        Row: {
          id: string
          order_id: string
          kind: string
          recipient_id: string | null
          recipient_username: string
          recipient_wallet: string
          amount_usdc: number
          bps: number
          depth: number
          created_at: string
        }
        Insert: {
          id?: string
          order_id: string
          kind: string
          recipient_id?: string | null
          recipient_username?: string
          recipient_wallet: string
          amount_usdc: number
          bps?: number
          depth?: number
          created_at?: string
        }
        Update: Record<string, never>
        Relationships: []
      }
      // Settings → Devices (0086). Owner-readable, service-role-written: every
      // location/IP column is derived from the request, so no client Update shape.
      user_devices: {
        Row: {
          id: string
          user_id: string
          device_key: string
          platform: string | null
          device_type: string | null
          os_version: string | null
          browser: string | null
          browser_version: string | null
          user_agent: string | null
          last_ip: string | null
          last_city: string | null
          last_region: string | null
          last_country: string | null
          last_country_code: string | null
          last_latitude: number | null
          last_longitude: number | null
          last_timezone: string | null
          last_org: string | null
          first_seen_at: string
          last_seen_at: string
          last_login_at: string
          login_count: number
          revoked_at: string | null
          revoked_reason: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          user_id: string
          device_key: string
          platform?: string | null
          device_type?: string | null
          os_version?: string | null
          browser?: string | null
          browser_version?: string | null
          user_agent?: string | null
          last_ip?: string | null
          last_city?: string | null
          last_region?: string | null
          last_country?: string | null
          last_country_code?: string | null
          last_latitude?: number | null
          last_longitude?: number | null
          last_timezone?: string | null
          last_org?: string | null
          first_seen_at?: string
          last_seen_at?: string
          last_login_at?: string
          login_count?: number
          revoked_at?: string | null
          revoked_reason?: string | null
        }
        Update: {
          platform?: string | null
          device_type?: string | null
          os_version?: string | null
          browser?: string | null
          browser_version?: string | null
          user_agent?: string | null
          last_ip?: string | null
          last_city?: string | null
          last_region?: string | null
          last_country?: string | null
          last_country_code?: string | null
          last_latitude?: number | null
          last_longitude?: number | null
          last_timezone?: string | null
          last_org?: string | null
          last_seen_at?: string
          last_login_at?: string
          login_count?: number
          revoked_at?: string | null
          revoked_reason?: string | null
        }
        Relationships: []
      }
      user_device_logins: {
        Row: {
          id: string
          user_id: string
          device_id: string
          occurred_at: string
          kind: string
          ip: string | null
          city: string | null
          region: string | null
          country: string | null
          country_code: string | null
          latitude: number | null
          longitude: number | null
          timezone: string | null
          org: string | null
          user_agent: string | null
          session_id: string | null
        }
        Insert: {
          id?: string
          user_id: string
          device_id: string
          occurred_at?: string
          kind?: string
          ip?: string | null
          city?: string | null
          region?: string | null
          country?: string | null
          country_code?: string | null
          latitude?: number | null
          longitude?: number | null
          timezone?: string | null
          org?: string | null
          user_agent?: string | null
          session_id?: string | null
        }
        // Append-only: the trim trigger is the only thing that ever removes a row.
        Update: never
        Relationships: []
      }
      // Anonymous error reports (0200, service role only). No identifying columns by design.
      error_events: {
        Row: {
          id: number
          created_at: string
          build: string
          device: string | null
          kind: string
          message: string
          fingerprint: string
          frames: string
          count: number
        }
        Insert: {
          id?: number
          created_at?: string
          build: string
          device?: string | null
          kind: string
          message: string
          fingerprint: string
          frames?: string
          count?: number
        }
        Update: never
        Relationships: []
      }
      // Per-widget activity (0206): sampled per-event detail for the Stats tab. Owner-read via RLS;
      // written only by the log_widget_activity RPC (service role).
      widget_activity: {
        Row: {
          id: string
          user_id: string
          scope: string
          widget_id: string | null
          lineage_id: string | null
          deployment_id: string | null
          invocation_id: string | null
          parent_invocation_id: string | null
          category: string
          kind: string
          name: string | null
          status: string
          http_status: number | null
          duration_ms: number | null
          wa_calls: number | null
          model: string | null
          tokens: Json | null
          credits: number
          mode: string | null
          caller_id: string | null
          caller_username: string | null
          caller_role: string | null
          summary: string | null
          details: Json | null
          created_at: string
        }
        Insert: never
        Update: never
        Relationships: []
      }
      // Exact per-minute / per-hour activity totals behind the Stats tab charts (0206).
      widget_activity_rollups: {
        Row: {
          user_id: string
          scope: string
          grain: string
          bucket: string
          category: string
          kind: string
          n: number
          errors: number
          kept: number
          kept_err: number
          tokens: number
          credits: number
          ms_sum: number
          ms_max: number
        }
        Insert: never
        Update: never
        Relationships: []
      }
      // Anonymous performance samples (0163, service role only). No identity columns by design.
      perf_samples: {
        Row: {
          id: number
          created_at: string
          build: string
          device: string
          cores: string
          mem: string
          net: string
          boot: string
          boot_ms: number | null
          migrate_ms: number | null
          hydrate_ms: number | null
          layout_ms: number | null
          mount_ms: number | null
          widgets_ms: number | null
          posters_ms: number | null
          lcp_ms: number | null
          cls: number | null
          inp_ms: number | null
          long_tasks: number
          long_task_ms: number
        }
        Insert: {
          id?: number
          created_at?: string
          build: string
          device: string
          cores: string
          mem: string
          net: string
          boot: string
          boot_ms?: number | null
          migrate_ms?: number | null
          hydrate_ms?: number | null
          layout_ms?: number | null
          mount_ms?: number | null
          widgets_ms?: number | null
          posters_ms?: number | null
          lcp_ms?: number | null
          cls?: number | null
          inp_ms?: number | null
          long_tasks?: number
          long_task_ms?: number
        }
        Update: never
        Relationships: []
      }
      // Public-form inbound rows (0199, service role only: insert + select).
      contact_messages: {
        Row: {
          id: string
          received_at: string
          inbox: string
          type: string
          name: string
          email: string
          message: string
          user_agent: string | null
          origin: string | null
        }
        Insert: {
          id?: string
          received_at?: string
          inbox: string
          type: string
          name: string
          email: string
          message: string
          user_agent?: string | null
          origin?: string | null
        }
        Update: never
        Relationships: []
      }
      app_bug_reports: {
        Row: {
          id: string
          received_at: string
          title: string
          description: string
          version: string | null
          diagnostics: string | null
          user_agent: string | null
        }
        Insert: {
          id?: string
          received_at?: string
          title: string
          description: string
          version?: string | null
          diagnostics?: string | null
          user_agent?: string | null
        }
        Update: never
        Relationships: []
      }
      newsletter_signups: {
        Row: {
          id: string
          received_at: string
          email: string
          /** Generated: lower(email). Unique — the upsert's conflict target. */
          email_norm: string
          source: string
          user_agent: string | null
          origin: string | null
        }
        Insert: {
          id?: string
          received_at?: string
          email: string
          source: string
          user_agent?: string | null
          origin?: string | null
        }
        Update: never
        Relationships: []
      }
      // Confirmed PWA installs (0128). Append-only — the count is `count(*)`.
      user_preferences: {
        Row: {
          user_id: string
          locale: string | null
          updated_at: string
        }
        Insert: {
          user_id: string
          locale?: string | null
          updated_at?: string
        }
        Update: {
          user_id?: string
          locale?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      user_pwa_installs: {
        Row: {
          id: string
          user_id: string
          installed_at: string
          platform: string | null
          user_agent: string | null
        }
        Insert: {
          id?: string
          user_id: string
          installed_at?: string
          platform?: string | null
          user_agent?: string | null
        }
        Update: never
        Relationships: []
      }
      user_ip_blocks: {
        Row: {
          id: string
          user_id: string
          ip: string
          note: string | null
          created_at: string
        }
        Insert: {
          id?: string
          user_id: string
          ip: string
          note?: string | null
          created_at?: string
        }
        Update: never
        Relationships: []
      }
      // Web Push endpoints per browser (0089). endpoint is globally unique — a
      // subscription belongs to a service-worker registration, not an account —
      // so subscribe() re-owns the row rather than inserting a second one.
      user_push_subscriptions: {
        Row: {
          id: string
          user_id: string
          // Web: the push service URL. Native: the FCM registration token (0152).
          endpoint: string
          // Null on a native row — a registration token carries no key material.
          // A CHECK keeps both required when platform is 'web'.
          p256dh: string | null
          auth: string | null
          platform: string
          device_key: string | null
          user_agent: string | null
          topics: string[]
          created_at: string
          last_used_at: string | null
          last_failure_at: string | null
          failure_count: number
        }
        Insert: {
          id?: string
          user_id: string
          endpoint: string
          p256dh?: string | null
          auth?: string | null
          platform?: string
          device_key?: string | null
          user_agent?: string | null
          topics?: string[]
          created_at?: string
          last_used_at?: string | null
          last_failure_at?: string | null
          failure_count?: number
        }
        Update: {
          topics?: string[]
          last_used_at?: string | null
          last_failure_at?: string | null
          failure_count?: number
        }
        Relationships: []
      }
      // Settings → Security (0090). Hashed single-use recovery codes; the owner
      // reads the bookkeeping, only the service role writes.
      user_mfa_recovery_codes: {
        Row: {
          id: string
          user_id: string
          code_hash: string
          batch_id: string
          created_at: string
          used_at: string | null
        }
        Insert: {
          id?: string
          user_id: string
          code_hash: string
          batch_id: string
          created_at?: string
          used_at?: string | null
        }
        Update: {
          used_at?: string | null
        }
        Relationships: []
      }
      user_security_events: {
        Row: {
          id: string
          user_id: string
          occurred_at: string
          kind: string
          severity: string
          ip: string | null
          city: string | null
          country: string | null
          country_code: string | null
          subject: string | null
          device_id: string | null
        }
        Insert: {
          id?: string
          user_id: string
          occurred_at?: string
          kind: string
          severity?: string
          ip?: string | null
          city?: string | null
          country?: string | null
          country_code?: string | null
          subject?: string | null
          device_id?: string | null
        }
        // Append-only: the trim trigger is the only thing that rewrites rows.
        Update: never
        Relationships: []
      }
      user_security_policy: {
        Row: {
          user_id: string
          alerts_enabled: boolean
          allowed_countries: string[]
          require_mfa_for_vault: boolean
          updated_at: string
        }
        Insert: {
          user_id: string
          alerts_enabled?: boolean
          allowed_countries?: string[]
          require_mfa_for_vault?: boolean
          updated_at?: string
        }
        Update: {
          alerts_enabled?: boolean
          allowed_countries?: string[]
          require_mfa_for_vault?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      /** Widget apps: one deployed backend per (lineage, deployer) — status, the
       *  manifest snapshot the host enforces, plan limits, sweep lease/health (0166).
       *  Deployer-read only; every write is the service role's. */
      virtual_machines: {
        Row: {
          id: string
          user_id: string
          vm_key: string
          os: string
          size: string
          provider: string
          region: string
          status: string
          suspend_mode: string
          server_id: string | null
          snapshot_id: string | null
          snapshot_size_gb: number | null
          ipv4: string | null
          price_cents_per_hour: number
          running_since: string | null
          last_metered_at: string | null
          session_charged: number
          lease_until: string | null
          attempts: number
          consecutive_failures: number
          last_error: string | null
          pause_reason: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          user_id: string
          vm_key: string
          os: string
          size: string
          provider: string
          region: string
          status?: string
          suspend_mode?: string
          server_id?: string | null
          snapshot_id?: string | null
          snapshot_size_gb?: number | null
          ipv4?: string | null
          price_cents_per_hour: number
          running_since?: string | null
          last_metered_at?: string | null
          session_charged?: number
          lease_until?: string | null
          attempts?: number
          consecutive_failures?: number
          last_error?: string | null
          pause_reason?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          user_id?: string
          vm_key?: string
          os?: string
          size?: string
          provider?: string
          region?: string
          status?: string
          suspend_mode?: string
          server_id?: string | null
          snapshot_id?: string | null
          snapshot_size_gb?: number | null
          ipv4?: string | null
          price_cents_per_hour?: number
          running_since?: string | null
          last_metered_at?: string | null
          session_charged?: number
          lease_until?: string | null
          attempts?: number
          consecutive_failures?: number
          last_error?: string | null
          pause_reason?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      widget_app_deployments: {
        Row: {
          id: string
          lineage_id: string
          deployer_id: string
          widget_id: string | null
          slug: string
          manifest: Json
          version_id: string | null
          tree_hash: string | null
          script_name: string
          status: string
          status_error: string | null
          plan_key: string | null
          limits: Json | null
          enabled: boolean
          pause_reason: string | null
          consecutive_failures: number
          lease_until: string | null
          attempts: number
          last_run_at: string | null
          last_ok_at: string | null
          last_status: string | null
          last_error: string | null
          created_at: string
          updated_at: string
          deployed_at: string | null
        }
        Insert: {
          id?: string
          lineage_id: string
          deployer_id: string
          widget_id?: string | null
          slug: string
          manifest: Json
          version_id?: string | null
          tree_hash?: string | null
          status?: string
          status_error?: string | null
          plan_key?: string | null
          limits?: Json | null
          enabled?: boolean
          pause_reason?: string | null
          consecutive_failures?: number
          lease_until?: string | null
          attempts?: number
          last_run_at?: string | null
          last_ok_at?: string | null
          last_status?: string | null
          last_error?: string | null
          created_at?: string
          updated_at?: string
          deployed_at?: string | null
        }
        Update: {
          lineage_id?: string
          deployer_id?: string
          widget_id?: string | null
          slug?: string
          manifest?: Json
          version_id?: string | null
          tree_hash?: string | null
          status?: string
          status_error?: string | null
          plan_key?: string | null
          limits?: Json | null
          enabled?: boolean
          pause_reason?: string | null
          consecutive_failures?: number
          lease_until?: string | null
          attempts?: number
          last_run_at?: string | null
          last_ok_at?: string | null
          last_status?: string | null
          last_error?: string | null
          updated_at?: string
          deployed_at?: string | null
        }
        Relationships: []
      }
      /** One row per declared job of a widget app: its own cadence and claim (0166). */
      widget_app_jobs: {
        Row: {
          deployment_id: string
          name: string
          schedule: string
          interval_ms: number
          enabled: boolean
          next_run_at: string | null
          lease_until: string | null
          attempts: number
          consecutive_failures: number
          pause_reason: string | null
          last_run_at: string | null
          last_ok_at: string | null
          last_status: string | null
          last_error: string | null
        }
        Insert: {
          deployment_id: string
          name: string
          schedule: string
          interval_ms: number
          enabled?: boolean
          next_run_at?: string | null
          lease_until?: string | null
          attempts?: number
          consecutive_failures?: number
          pause_reason?: string | null
          last_run_at?: string | null
          last_ok_at?: string | null
          last_status?: string | null
          last_error?: string | null
        }
        Update: {
          schedule?: string
          interval_ms?: number
          enabled?: boolean
          next_run_at?: string | null
          lease_until?: string | null
          attempts?: number
          consecutive_failures?: number
          pause_reason?: string | null
          last_run_at?: string | null
          last_ok_at?: string | null
          last_status?: string | null
          last_error?: string | null
        }
        Relationships: []
      }
      /** Widget app invocations — the Logs tab (0166). Deployer-read; in the realtime
       *  publication. */
      widget_app_runs: {
        Row: {
          id: string
          deployment_id: string
          deployer_id: string
          trigger: string
          name: string
          status: string
          started_at: string
          finished_at: string | null
          duration_ms: number | null
          wa_calls: number
          logs: Json
          error: string | null
          caller_id: string | null
          summary: string | null
          events: Json | null
          usage: Json | null
          model: string | null
        }
        Insert: {
          id?: string
          deployment_id: string
          deployer_id: string
          trigger: string
          name: string
          status: string
          started_at?: string
          finished_at?: string | null
          duration_ms?: number | null
          wa_calls?: number
          logs?: Json
          error?: string | null
          caller_id?: string | null
          summary?: string | null
          events?: Json | null
          usage?: Json | null
          model?: string | null
        }
        Update: {
          finished_at?: string | null
          duration_ms?: number | null
          wa_calls?: number
          logs?: Json
          error?: string | null
          summary?: string | null
          events?: Json | null
          usage?: Json | null
          model?: string | null
        }
        Relationships: []
      }
      /** ctx.db documents (0166). Reads are RLS-gated by the collection's declared
       *  audience (private.can_read_app_rows); writes only via widget_app_rows_put /
       *  widget_app_rows_delete. Removals are tombstones. */
      widget_app_rows: {
        Row: {
          deployment_id: string
          collection: string
          id: string
          data: Json
          created_by: string | null
          deleted: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          deployment_id: string
          collection: string
          id: string
          data?: Json
          created_by?: string | null
          deleted?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          data?: Json
          created_by?: string | null
          deleted?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      /** Live-row ledger per widget app, maintained by the rows RPCs (0166). */
      widget_app_quota: {
        Row: {
          deployment_id: string
          rows: number
        }
        Insert: {
          deployment_id: string
          rows?: number
        }
        Update: {
          rows?: number
        }
        Relationships: []
      }
      /** Widget app roster (0166): status flips, never deletes. Self or deployer reads. */
      widget_app_members: {
        Row: {
          deployment_id: string
          user_id: string
          role: string
          status: string
          joined_at: string
          updated_at: string
        }
        Insert: {
          deployment_id: string
          user_id: string
          role?: string
          status?: string
          joined_at?: string
          updated_at?: string
        }
        Update: {
          role?: string
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      /** Per-deployment sealed secrets (0166). Service role only — no client policy. */
      widget_app_secrets: {
        Row: {
          deployment_id: string
          name: string
          ciphertext: string
          iv: string
          key_fingerprint: string | null
          updated_at: string
        }
        Insert: {
          deployment_id: string
          name: string
          ciphertext: string
          iv: string
          key_fingerprint?: string | null
          updated_at?: string
        }
        Update: {
          ciphertext?: string
          iv?: string
          key_fingerprint?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      /** ctx.wallet payment intents (0166); `id` is the on-chain memo. */
      widget_app_payments: {
        Row: {
          id: string
          deployment_id: string
          payer_id: string | null
          to_wallet: string
          amount_base: number
          signature: string | null
          slot: number | null
          status: string
          reason: string | null
          created_at: string
          verified_at: string | null
        }
        Insert: {
          id?: string
          deployment_id: string
          payer_id?: string | null
          to_wallet: string
          amount_base: number
          signature?: string | null
          slot?: number | null
          status?: string
          reason?: string | null
          created_at?: string
          verified_at?: string | null
        }
        Update: {
          signature?: string | null
          slot?: number | null
          status?: string
          reason?: string | null
          verified_at?: string | null
        }
        Relationships: []
      }
      /** Per-day widget app metering (0166), written through widget_app_usage_bump. */
      widget_app_usage: {
        Row: {
          deployment_id: string
          day: string
          trigger: string
          invocations: number
          errors: number
          wall_ms: number
          wa_calls: number
          ai_tokens: number
        }
        Insert: {
          deployment_id: string
          day?: string
          trigger: string
          invocations?: number
          errors?: number
          wall_ms?: number
          wa_calls?: number
          ai_tokens?: number
        }
        Update: {
          invocations?: number
          errors?: number
          wall_ms?: number
          wa_calls?: number
          ai_tokens?: number
        }
        Relationships: []
      }
      /** ctx.notify / ctx.emit delivery to the deployer's devices (0166) — the
       *  agent_signals shape; recipient-read, in the realtime publication. */
      widget_app_signals: {
        Row: {
          id: string
          deployment_id: string
          user_id: string
          topic: string
          payload: Json
          delivery: string
          created_at: string
        }
        Insert: {
          id?: string
          deployment_id: string
          user_id: string
          topic: string
          payload?: Json
          delivery?: string
          created_at?: string
        }
        Update: {
          payload?: Json
          delivery?: string
        }
        Relationships: []
      }
      /** Camera widget photos and videos (0167). Bytes live in the private camera-roll bucket. */
      camera_roll: {
        Row: {
          id: string
          user_id: string
          kind: string
          source: string
          filter_id: string
          mime: string
          storage_path: string
          width: number
          height: number
          duration_ms: number
          bytes: number
          created_at: string
        }
        Insert: {
          id: string
          user_id: string
          kind: string
          source: string
          filter_id?: string
          mime: string
          storage_path: string
          width?: number
          height?: number
          duration_ms?: number
          bytes: number
          created_at?: string
        }
        Update: {
          filter_id?: string
          storage_path?: string
        }
        Relationships: []
      }
      /** Nexow DAO members (0179): a Nexow account proven to own a Solana wallet. Server-written. */
      dao_members: {
        Row: {
          id: string
          user_id: string | null
          wallet: string
          link_version: number
          link_signature: string
          linked_at: string
          unlinked_at: string | null
          is_council: boolean
          reputation_points: number
          level: string
          target_weight: number
          minted_weight: number
          weight_eligible_at: string | null
          token_owner_record: string | null
          last_synced_at: string | null
          sync_error: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          user_id?: string | null
          wallet: string
          link_version?: number
          link_signature: string
          linked_at?: string
          unlinked_at?: string | null
          is_council?: boolean
          reputation_points?: number
          level?: string
          target_weight?: number
          minted_weight?: number
          weight_eligible_at?: string | null
          token_owner_record?: string | null
          last_synced_at?: string | null
          sync_error?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          user_id?: string | null
          link_version?: number
          link_signature?: string
          linked_at?: string
          unlinked_at?: string | null
          is_council?: boolean
          reputation_points?: number
          level?: string
          target_weight?: number
          minted_weight?: number
          weight_eligible_at?: string | null
          token_owner_record?: string | null
          last_synced_at?: string | null
          sync_error?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      /** Nexow DAO proposals (0179): index of on-chain Realms proposals + committed content. */
      dao_proposals: {
        Row: {
          id: string
          kind: 'roadmap' | 'bounty' | 'grant' | 'revenue_share' | 'bounty_payout'
          governance: 'treasury' | 'bounty'
          author_id: string | null
          author_wallet: string
          title: string
          body: string
          payload: Json
          payload_hash: string
          description_link: string
          proposal_seed: string
          onchain_pubkey: string
          token_owner_record: string
          state: 'draft' | 'submitting' | 'voting' | 'cooloff' | 'succeeded' | 'defeated' | 'vetoed' | 'executing' | 'completed' | 'cancelled' | 'tampered' | 'failed'
          tampered_reason: string | null
          yes_weight: number
          no_weight: number
          veto_weight: number
          voter_count: number
          voting_at: string | null
          voting_ends_at: string | null
          cooloff_ends_at: string | null
          tx_signatures: Json
          post_id: string | null
          last_synced_at: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          kind: 'roadmap' | 'bounty' | 'grant' | 'revenue_share' | 'bounty_payout'
          governance?: 'treasury' | 'bounty'
          author_id?: string | null
          author_wallet: string
          title: string
          body?: string
          payload: Json
          payload_hash: string
          description_link: string
          proposal_seed: string
          onchain_pubkey: string
          token_owner_record: string
          state?: 'draft' | 'submitting' | 'voting' | 'cooloff' | 'succeeded' | 'defeated' | 'vetoed' | 'executing' | 'completed' | 'cancelled' | 'tampered' | 'failed'
          tampered_reason?: string | null
          yes_weight?: number
          no_weight?: number
          veto_weight?: number
          voter_count?: number
          voting_at?: string | null
          voting_ends_at?: string | null
          cooloff_ends_at?: string | null
          tx_signatures?: Json
          post_id?: string | null
          last_synced_at?: string | null
        }
        Update: {
          state?: 'draft' | 'submitting' | 'voting' | 'cooloff' | 'succeeded' | 'defeated' | 'vetoed' | 'executing' | 'completed' | 'cancelled' | 'tampered' | 'failed'
          tampered_reason?: string | null
          yes_weight?: number
          no_weight?: number
          veto_weight?: number
          voter_count?: number
          voting_at?: string | null
          voting_ends_at?: string | null
          cooloff_ends_at?: string | null
          tx_signatures?: Json
          post_id?: string | null
          last_synced_at?: string | null
        }
        Relationships: []
      }
      /** Votes cast through Nexow (0179) — a mirror of on-chain VoteRecords. */
      dao_votes: {
        Row: {
          id: string
          proposal_id: string
          voter_id: string | null
          wallet: string
          choice: 'approve' | 'deny' | 'veto'
          weight: number
          message_sha256: string | null
          built_at: string
          status: 'built' | 'sent' | 'confirmed' | 'failed'
          tx_signature: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          proposal_id: string
          voter_id?: string | null
          wallet: string
          choice: 'approve' | 'deny' | 'veto'
          weight?: number
          message_sha256?: string | null
          built_at?: string
          status?: 'built' | 'sent' | 'confirmed' | 'failed'
          tx_signature?: string | null
        }
        Update: {
          wallet?: string
          choice?: 'approve' | 'deny' | 'veto'
          weight?: number
          message_sha256?: string | null
          built_at?: string
          status?: 'built' | 'sent' | 'confirmed' | 'failed'
          tx_signature?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      /** Off-chain effects of passed proposals, each applied once (0179). */
      dao_effects: {
        Row: {
          id: string
          proposal_id: string
          effect_key: string
          kind: 'credits' | 'param' | 'bounty_open' | 'bounty_paid'
          status: 'pending' | 'applied' | 'failed'
          detail: Json
          error: string | null
          applied_at: string | null
          created_at: string
        }
        Insert: {
          id?: string
          proposal_id: string
          effect_key: string
          kind: 'credits' | 'param' | 'bounty_open' | 'bounty_paid'
          status?: 'pending' | 'applied' | 'failed'
          detail?: Json
          error?: string | null
          applied_at?: string | null
        }
        Update: {
          status?: 'pending' | 'applied' | 'failed'
          detail?: Json
          error?: string | null
          applied_at?: string | null
        }
        Relationships: []
      }
      /** Governance-set parameters (0179); dao_fee_bps capped at 500 in SQL. */
      dao_params: {
        Row: { key: 'dao_fee_bps' | 'treasury_owner'; value: Json; set_by_proposal: string | null; updated_at: string }
        Insert: { key: 'dao_fee_bps' | 'treasury_owner'; value: Json; set_by_proposal?: string | null; updated_at?: string }
        Update: { value?: Json; set_by_proposal?: string | null; updated_at?: string }
        Relationships: []
      }
      dao_leases: {
        Row: { name: string; holder: string; expires_at: string }
        Insert: { name: string; holder: string; expires_at: string }
        Update: { holder?: string; expires_at?: string }
        Relationships: []
      }
      /** The DAO credits pool (0180): one row. */
      dao_credit_pool: {
        Row: { id: number; balance: number; reserved: number; updated_at: string }
        Insert: { id?: number; balance?: number; reserved?: number; updated_at?: string }
        Update: { balance?: number; reserved?: number; updated_at?: string }
        Relationships: []
      }
      dao_credit_pool_ledger: {
        Row: {
          id: string
          kind: 'contribution' | 'payout' | 'reserve' | 'release'
          user_id: string | null
          proposal_id: string | null
          amount: number
          balance_after: number
          reserved_after: number
          idempotency_key: string
          created_at: string
        }
        Insert: {
          id?: string
          kind: 'contribution' | 'payout' | 'reserve' | 'release'
          user_id?: string | null
          proposal_id?: string | null
          amount: number
          balance_after: number
          reserved_after: number
          idempotency_key: string
          created_at?: string
        }
        Update: Record<string, never>
        Relationships: []
      }
      /** Funded DAO bounties (0181). */
      dao_bounties: {
        Row: {
          id: string
          proposal_id: string
          status: 'funding' | 'open' | 'claimed' | 'submitted' | 'paying' | 'paid' | 'cancelled'
          usdc_cents: number
          credits: number
          deadline: string
          claimant_id: string | null
          claimant_wallet: string | null
          claimed_at: string | null
          submission_url: string | null
          submission_asset_id: string | null
          submission_note: string | null
          submitted_at: string | null
          payout_proposal_id: string | null
          payout_tx: string | null
          paid_at: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          proposal_id: string
          status?: 'funding' | 'open' | 'claimed' | 'submitted' | 'paying' | 'paid' | 'cancelled'
          usdc_cents?: number
          credits?: number
          deadline: string
        }
        Update: {
          status?: 'funding' | 'open' | 'claimed' | 'submitted' | 'paying' | 'paid' | 'cancelled'
          claimant_id?: string | null
          claimant_wallet?: string | null
          claimed_at?: string | null
          submission_url?: string | null
          submission_asset_id?: string | null
          submission_note?: string | null
          submitted_at?: string | null
          payout_proposal_id?: string | null
          payout_tx?: string | null
          paid_at?: string | null
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      create_limited_collab_session: {
        Args: { p_owner: string; p_dashboard: string; p_workspace: string; p_title: string; p_allow_edit: boolean; p_session_limit: number }
        Returns: string
      }

      profile_follow_counts: {
        Args: { p_profiles: string[] }
        Returns: { profile_id: string; followers_count: number }[]
      }

      claim_notification_push: {
        Args: { p_limit?: number }
        Returns: Database['public']['Tables']['notification_push_outbox']['Row'][]
      }

      mutual_profile_connections: {
        Args: { p_profiles: string[] }
        Returns: { profile_id: string; friends: Json; friends_count: number; followed_by: Json; followed_by_count: number }[]
      }

      debit_credits: {
        Args: {
          p_user_id: string
          p_amount: number
          p_kind: string
          p_model: string
          p_label: string
          p_usage: Json
          p_idempotency_key: string
        }
        Returns: number
      }
      accept_vm_terms: {
        Args: { p_user: string; p_version: number }
        Returns: boolean
      }

      /** Delete anonymous performance samples older than the retention (0163, service role
       *  only; 7-day floor). Returns how many rows it removed. */
      widget_app_session_alive: {
        Args: { p_session: string }
        Returns: boolean
      }
      purge_old_perf_samples: {
        Args: { p_older_than?: string; p_limit?: number }
        Returns: number
      }
      /** Delete anonymous error reports older than the retention (0200, service role only;
       *  7-day floor). Returns how many rows it removed. */
      purge_old_error_events: {
        Args: { p_older_than?: string; p_limit?: number }
        Returns: number
      }
      /** Write a batch (≤500) of widget activity rows: exact rollups + capped detail (0206,
       *  service role only). Returns how many detail rows were kept. */
      log_widget_activity: {
        Args: { p_rows: Json }
        Returns: number
      }
      /** The caller's own activity totals for the Stats tab charts, re-bucketed (0206). */
      widget_activity_series: {
        Args: { p_scopes: string[]; p_since: string; p_until: string; p_bucket_secs: number }
        Returns: {
          bucket: string
          category: string
          kind: string
          n: number
          errors: number
          tokens: number
          credits: number
          ms_sum: number
          ms_max: number
        }[]
      }
      /** Widget activity retention (0206, service role only; 7-day floor on detail rows). */
      purge_old_widget_activity: {
        Args: { p_older_than?: string; p_limit?: number }
        Returns: number
      }
      /** Account deletion (0157, service role only): drop the leaving account's
       *  unpaid orders and blank its handle on payout rows the FKs keep. */
      prepare_account_deletion: {
        Args: { p_user: string }
        Returns: Json
      }
      /** Account deletion (0157, service role only): a page of every Storage
       *  object the account leaves behind, across buckets. */
      account_storage_objects: {
        Args: { p_user: string; p_limit?: number }
        Returns: { bucket_id: string; name: string }[]
      }
      email_lookup: {
        Args: { p_email: string }
        Returns: { exists: boolean; providers: string[] }[]
      }
      email_confirmed: {
        Args: { p_email: string }
        Returns: boolean
      }
      username_available: {
        Args: { p_username: string }
        Returns: boolean
      }
      post_nexow_reply: {
        Args: { p_job: string; p_body: string; p_model?: string | null; p_usage?: Json | null; p_error_code?: string | null }
        Returns: string | null
      }
      retry_nexow_reply: {
        Args: { p_id: string }
        Returns: boolean
      }
      set_post_pinned: {
        Args: { p_post_id: string; p_pinned: boolean }
        Returns: undefined
      }
      community_backfill_widget_thumbnail: {
        Args: { p_post_id: string; p_thumbnail: string }
        Returns: boolean
      }
      sync_push: {
        Args: {
          p_expected: number
          p_path: string
          p_checksum: string
          p_device: string
          p_includes_secrets: boolean
          p_bundle_version: number
        }
        Returns: number
      }
      user_docs_wipe: {
        Args: Record<string, never>
        Returns: undefined
      }
      // --- live screen collaboration (0129) ---
      // create_collab_session / add_collab_member / set_collab_status /
      // collab_note_ai_spend are SERVICE-ROLE ONLY (the paid gate lives in
      // server/utils/collabAccess.ts), so they take the actor explicitly —
      // there is no auth.uid() on a service-role call.
      create_collab_session: {
        Args: {
          p_owner: string
          p_dashboard: string
          p_workspace: string
          p_title?: string
          p_allow_edit?: boolean
        }
        Returns: string
      }
      add_collab_member: {
        Args: { p_actor: string; p_session: string; p_profile: string }
        Returns: undefined
      }
      set_collab_role: {
        Args: { p_session: string; p_profile: string; p_role: string }
        Returns: undefined
      }
      set_collab_settings: {
        Args: {
          p_session: string
          p_allow_edit?: boolean | null
          p_guest_ai?: boolean | null
          p_ai_budget?: number | null
        }
        Returns: undefined
      }
      remove_collab_member: {
        Args: { p_session: string; p_profile: string }
        Returns: undefined
      }
      leave_collab_session: {
        Args: { p_session: string }
        Returns: undefined
      }
      end_collab_session: {
        Args: { p_session: string }
        Returns: undefined
      }
      set_collab_status: {
        Args: { p_session: string; p_status: string }
        Returns: undefined
      }
      collab_session_info: {
        Args: { p_session: string }
        Returns: Json
      }
      list_collab_sessions: {
        Args: Record<string, never>
        Returns: Json
      }
      push_collab_layout: {
        Args: {
          p_session: string
          p_layout: Json
          p_expected_rev: number
          p_origin?: string | null
        }
        Returns: { layout: Json; rev: number; origin: string | null; won: boolean }[]
      }
      collab_docs_put: {
        Args: { p_session: string; p_rows: Json; p_origin?: string | null }
        Returns: number
      }
      collab_claim: {
        Args: { p_session: string; p_key: string; p_ttl_s?: number }
        Returns: Json
      }
      collab_release: {
        Args: { p_session: string; p_key: string }
        Returns: undefined
      }
      collab_note_ai_spend: {
        Args: { p_session: string; p_credits: number }
        Returns: undefined
      }
      community_feed: {
        Args: {
          p_mode?: string
          p_before?: string | null
          p_limit?: number
          p_kind?: string | null
          p_media_type?: string | null
          p_tag?: string | null
          p_friend_tag?: string | null
          p_category?: string | null
        }
        Returns: {
          id: string
          profile_id: string
          body: string | null
          kind: string
          artifact: Json | null
          visibility: string
          created_at: string
          updated_at: string
          like_count: number
          comment_count: number
          install_count: number
          view_count: number
          author_username: string | null
          author_display_name: string | null
          author_avatar_url: string | null
          author_country_code: string | null
          author_accent_color: string | null
          // unknown, not Json: recursive Json trips TS2589 in row consumers.
          author_profile_theme: unknown
          liked_by_viewer: boolean
          following_author: boolean
          media: Json
          /** 0197 counters — optional until the migration is applied. */
          reaction_counts?: Json
          reaction_total?: number
          counts_rev?: number
        }[]
      }
      /** 0197: the last 72 h of the discover feed by decayed engagement. */
      community_trending: {
        Args: {
          p_limit?: number
        }
        Returns: {
          id: string
          profile_id: string
          body: string | null
          kind: string
          artifact: Json | null
          visibility: string
          created_at: string
          updated_at: string
          like_count: number
          comment_count: number
          install_count: number
          view_count: number
          author_username: string | null
          author_display_name: string | null
          author_avatar_url: string | null
          author_country_code: string | null
          author_accent_color: string | null
          // unknown, not Json: recursive Json trips TS2589 in row consumers.
          author_profile_theme: unknown
          liked_by_viewer: boolean
          following_author: boolean
          media: Json
          reaction_counts?: Json
          reaction_total?: number
          counts_rev?: number
          trend_score?: number
        }[]
      }
      /** 0197: hashtags on public feed posts in the last p_hours, by distinct posts. */
      community_trending_tags: {
        Args: {
          p_hours?: number
          p_limit?: number
        }
        Returns: {
          tag: string
          post_count: number
          last_used_at: string
        }[]
      }
      /** 0197: `{ enabled, v }` — whether to join the `community:live` topic. */
      community_live_config: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      search_posts: {
        Args: {
          p_query: string
          p_limit?: number
        }
        Returns: {
          id: string
          profile_id: string
          body: string | null
          kind: string
          artifact: Json | null
          visibility: string
          created_at: string
          updated_at: string
          like_count: number
          comment_count: number
          install_count: number
          view_count: number
          author_username: string | null
          author_display_name: string | null
          author_avatar_url: string | null
          author_country_code: string | null
          author_accent_color: string | null
          // unknown, not Json: recursive Json trips TS2589 in row consumers.
          author_profile_theme: unknown
          liked_by_viewer: boolean
          following_author: boolean
          media: Json
        }[]
      }
      community_widget_import: {
        Args: {
          p_post_id: string
        }
        Returns: Json
      }
      browse_widget_connectors: {
        Args: Record<string, never>
        Returns: {
          connector: string
          n: number
        }[]
      }
      browse_widget_posts: {
        Args: {
          p_query?: string | null
          p_category?: string | null
          p_connector?: string | null
          p_sort?: string
          p_limit?: number
          p_offset?: number
        }
        Returns: {
          post_id: string
          title: string | null
          description: string | null
          category: string | null
          tags: Json
          connectors: Json
          install_count: number
          created_at: string
          author_username: string | null
          author_display_name: string | null
          author_avatar_url: string | null
          artifact: Json
        }[]
      }
      search_widget_posts: {
        Args: {
          p_query: string
          p_limit?: number
        }
        Returns: {
          post_id: string
          title: string | null
          description: string | null
          category: string | null
          tags: Json
          connectors: Json
          install_count: number
          created_at: string
          author_username: string | null
          author_display_name: string | null
          author_avatar_url: string | null
          artifact: Json
        }[]
      }
      // ---- Marketplace assets (widget / screen / workspace lineage) ----
      start_byok_widget_build: {
        Args: {
          p_widget_id: string
          p_turn_id: string
          p_lease_seconds?: number
        }
        Returns: boolean
      }
      reap_expired_byok_builds: {
        Args: Record<string, never>
        Returns: number
      }
      cancel_widget_build: {
        Args: {
          p_turn_id: string
        }
        Returns: boolean
      }
      ack_widget_build: {
        Args: {
          p_turn_id: string
          p_version_id?: string | null
        }
        Returns: boolean
      }
      push_workspace_layout: {
        Args: {
          p_layout: Json
          p_expected_rev: number
          p_origin?: string | null
        }
        Returns: {
          layout: Json
          rev: number
          origin: string | null
          won: boolean
        }[]
      }
      publish_marketplace_asset: {
        Args: {
          p_kind: string
          p_payload: Json
          p_description?: string
          p_category?: string
          p_tags?: Json
          p_connectors?: Json
          p_parent_id?: string | null
          p_source_post_id?: string | null
          p_body?: string | null
          p_share_to_feed?: boolean
          p_price_usdc?: number
          p_seller_wallet?: string | null
          p_media?: Json
          p_subcategory?: string
          /** Basis points (0-3000) this author collects on sales of listings descended
           *  from this one. Clamped server-side; frozen once published. */
          p_royalty_bps?: number
          /** False creates an unlisted asset (off the Marketplace shelf). */
          p_list_in_marketplace?: boolean
          /** Audience for the announcement post. */
          p_visibility?: string
        }
        Returns: {
          asset_id: string
          post_id: string | null
          version: number
          root_id: string
          published_at: string
        }[]
      }
      browse_marketplace_assets: {
        Args: {
          p_kind?: string | null
          p_query?: string | null
          p_category?: string | null
          p_connector?: string | null
          p_sort?: string
          p_limit?: number
          p_offset?: number
          p_price?: string | null
        }
        Returns: {
          asset_id: string
          kind: string
          root_id: string
          parent_id: string | null
          version: number
          title: string
          description: string
          category: string
          subcategory: string
          tags: Json
          connectors: Json
          install_count: number
          view_count: number
          fork_count: number
          like_count: number
          comment_count: number
          published_at: string
          author_id: string | null
          author_username: string | null
          author_display_name: string | null
          author_avatar_url: string | null
          origin_author_username: string
          is_remake: boolean
          lineage_size: number
          lineage_id: string | null
          preview: Json
          post_id: string | null
          price_usdc: number
          seller_wallet: string
          owned: boolean
          cover: Json
        }[]
      }
      marketplace_asset_detail: {
        Args: { p_asset_id: string }
        Returns: {
          asset_id: string
          kind: string
          root_id: string
          parent_id: string | null
          version: number
          title: string
          description: string
          category: string
          subcategory: string
          tags: Json
          connectors: Json
          media: Json
          install_count: number
          view_count: number
          published_at: string
          unlisted: boolean
          author_id: string | null
          author_username: string | null
          author_display_name: string | null
          author_avatar_url: string | null
          author_about: string | null
          origin_author_username: string
          is_remake: boolean
          lineage_size: number
          lineage_id: string | null
          forked_from_lineage_id: string | null
          fork_count: number
          preview: Json
          post_id: string | null
          price_usdc: number
          seller_wallet: string
          owned: boolean
        }[]
      }
      create_marketplace_order: {
        Args: { p_asset_id: string }
        Returns: Json
      }
      /** service_role ONLY (0139). Callable from /api/marketplace/terms, which
       *  verifies the ed25519 signature against the claimed wallet first; the
       *  identity comes in as `p_user` because the service role has no auth.uid().
       *  The signature cannot be checked in SQL, so this must never be granted to
       *  `authenticated` again. */
      accept_marketplace_terms: {
        Args: { p_version: number; p_wallet: string; p_signature: string; p_user: string }
        Returns: boolean
      }
      marketplace_has_asset_access: {
        Args: { p_asset_id: string }
        Returns: boolean
      }
      marketplace_my_listings: {
        Args: Record<string, never>
        Returns: {
          asset_id: string
          kind: string
          root_id: string
          version: number
          title: string
          category: string
          price_usdc: number
          seller_wallet: string
          install_count: number
          unlisted: boolean
          published_at: string
          sales_count: number
          /** The seller's OWN take — less than the sale price whenever the sale owed a
           *  royalty upstream (0111). */
          earned_usdc: number
          royalty_bps: number
        }[]
      }
      /** Settled royalty income for the caller: sales of OTHER people's remakes of
       *  their work. Capped at 200 rows — use marketplace_royalties_total for a sum. */
      marketplace_royalties_earned: {
        Args: Record<string, never>
        Returns: {
          order_id: string
          asset_id: string
          title: string
          kind: string
          amount_usdc: number
          bps: number
          depth: number
          buyer_id: string | null
          seller_username: string
          paid_at: string | null
          tx_signature: string | null
        }[]
      }
      marketplace_royalties_total: {
        Args: Record<string, never>
        Returns: number
      }
      marketplace_my_purchases: {
        Args: Record<string, never>
        Returns: {
          order_id: string
          asset_id: string
          root_id: string
          kind: string
          title: string
          amount_usdc: number
          status: string
          tx_signature: string | null
          seller_name: string
          created_at: string
          paid_at: string | null
        }[]
      }
      browse_marketplace_connectors: {
        Args: { p_kind?: string | null }
        Returns: {
          connector: string
          n: number
        }[]
      }
      marketplace_asset_history: {
        Args: { p_asset_id: string }
        Returns: {
          asset_id: string
          parent_id: string | null
          root_id: string
          kind: string
          version: number
          title: string
          author_id: string | null
          author_username: string | null
          author_display_name: string | null
          author_avatar_url: string | null
          install_count: number
          unlisted: boolean
          published_at: string
        }[]
      }
      marketplace_asset_install: {
        Args: { p_asset_id: string }
        Returns: Json
      }
      /** The caller's OWN payout wallet + seller-terms state. Those columns are not
       *  selectable from `profiles` (0138) — a column grant is role-wide and cannot
       *  say "your own row", so the owner reads them through here. `{}` when signed
       *  out; the terms signature itself is never returned. */
      my_marketplace_identity: {
        Args: Record<string, never>
        Returns: Json
      }
      /** Idempotent per viewer; returns the resulting total (0103). Since 0135 it
       *  also records a view on the listing's backing post. */
      record_asset_view: {
        Args: { p_asset_id: string; p_viewer_key?: string | null }
        Returns: number
      }
      /** Idempotent per viewer; returns the resulting total. Counts post OPENS,
       *  never feed impressions (0135). */
      record_post_view: {
        Args: { p_post_id: string; p_viewer_key?: string | null }
        Returns: number
      }
      /** ctx.usage.record — upserts the caller's own row; false when the
       *  lineage isn't published (0118). */
      record_widget_usage: {
        Args: { p_lineage_id: string; p_data: Json }
        Returns: boolean
      }
      /** ctx.usage.list — every recorded entry for a published widget lineage,
       *  joined with the recording player's public profile fields (0118). */
      widget_usage_list: {
        Args: { p_lineage_id: string; p_limit?: number }
        Returns: {
          user_id: string
          username: string | null
          display_name: string | null
          avatar_url: string | null
          data: Json
          updated_at: string
        }[]
      }
      /** ctx.scores.submit — the caller's score for a game key (0174). Expected
       *  refusals are `{ ok: false, reason }`, never errors. */
      submit_game_score: {
        Args: { p_game: string; p_score: number }
        Returns: Json
      }
      /** ctx.scores top + me in one read: `{ period, total, top, me }` (0174). */
      game_scores_board: {
        Args: { p_game: string; p_period?: string; p_limit?: number }
        Returns: Json
      }
      /** The top N of a game's board alone (0174). */
      game_scores_top: {
        Args: { p_game: string; p_period?: string; p_limit?: number }
        Returns: Json
      }
      /** The caller's own place on a game's board (0174). */
      game_scores_me: {
        Args: { p_game: string; p_period?: string }
        Returns: Json
      }
      /** ctx.room — room config + the caller's standing, audience_tag withheld
       *  from non-owners (0127). */
      widget_room_info: {
        Args: { p_lineage: string }
        Returns: Json
      }
      /** Enable/retune/disable a public widget's live room; author-only,
       *  raises exact-string errors mapped to i18n (0127). */
      widget_room_configure: {
        Args: { p_lineage: string; p_enabled: boolean; p_audience: string; p_tag?: string | null }
        Returns: Json
      }
      /** ctx.room.put — upsert one shared key; false when it did not apply (0127). */
      widget_room_put: {
        Args: { p_lineage: string; p_key: string; p_value: Json }
        Returns: boolean
      }
      /** ctx.room.delete — remove one shared key; false when it did not apply (0127). */
      widget_room_delete: {
        Args: { p_lineage: string; p_key: string }
        Returns: boolean
      }
      /** Every published version of a widget lineage, plus everything forked off it. */
      widget_lineage: {
        Args: { p_lineage_id: string }
        Returns: {
          asset_id: string
          kind: string
          title: string
          version: number
          author_id: string | null
          author_username: string
          lineage_id: string | null
          forked_from: string | null
          install_count: number
          view_count: number
          price_usdc: number
          published_at: string
          /** 'version' (same lineage) | 'fork' (descended from it) */
          relation: string
        }[]
      }
      profile_activity: {
        Args: {
          p_profile_id: string
          p_before?: string | null
          p_limit?: number
          p_type?: string | null
        }
        Returns: {
          activity_type: string
          activity_at: string
          activity_id: string
          comment_body: string | null
          post_id: string
          post_body: string | null
          post_kind: string
          // unknown, not Json: recursive Json trips TS2589 in row consumers.
          post_artifact: unknown
          post_visibility: string
          post_created_at: string
          like_count: number
          comment_count: number
          view_count: number
          is_own_post: boolean
          author_id: string
          author_username: string | null
          author_display_name: string | null
          author_avatar_url: string | null
          author_country_code: string | null
          author_accent_color: string | null
          // unknown, not Json: recursive Json trips TS2589 in row consumers.
          author_profile_theme: unknown
          media: Json
        }[]
      }
      search_profiles: {
        Args: {
          p_query: string
          p_limit?: number
        }
        Returns: {
          id: string
          username: string | null
          display_name: string | null
          avatar_url: string | null
          following: boolean
          relation: string | null
        }[]
      }
      suggested_profiles: {
        Args: {
          p_limit?: number
        }
        Returns: {
          id: string
          username: string | null
          display_name: string | null
          avatar_url: string | null
          following: boolean
          relation: string | null
        }[]
      }
      shared_themes_feed: {
        Args: {
          p_before?: string | null
          p_limit?: number
        }
        Returns: {
          id: string
          profile_id: string
          name: string
          description: string | null
          prefs: Json
          install_count: number
          created_at: string
          author_username: string | null
          author_display_name: string | null
          author_avatar_url: string | null
          is_installed: boolean
        }[]
      }
      install_shared_theme: {
        Args: { p_theme_id: string }
        Returns: Json
      }
      uninstall_shared_theme: {
        Args: { p_theme_id: string }
        Returns: boolean
      }
      get_user_installed_themes: {
        Args: Record<string, never>
        Returns: {
          id: string
          profile_id: string
          name: string
          description: string | null
          prefs: Json
          install_count: number
          created_at: string
          author_username: string | null
          author_display_name: string | null
          author_avatar_url: string | null
        }[]
      }
      reserve_credits: {
        Args: {
          p_user_id: string
          p_estimate: number
          p_min: number
          p_idempotency_key: string
          p_route: string
          p_ttl_seconds?: number
        }
        Returns: { hold_id: string | null; granted: number }[]
      }
      record_pending: {
        Args: {
          p_hold_id: string
          p_actual: number
          p_usage: Json
          p_model: string
          p_kind: string
          p_label: string
        }
        Returns: undefined
      }
      settle_credits: {
        Args: { p_hold_id: string }
        Returns: number
      }
      release_hold: {
        Args: { p_hold_id: string }
        Returns: number
      }
      claim_badge_rewards: {
        Args: { p_user_id: string; p_rewards: Json }
        Returns: { badge_id: string; tier: number; credits: number; granted: boolean; lot_id: string | null }[]
      }
      reputation_widgets_built: {
        Args: { p_user_id: string }
        Returns: number
      }
      user_docs_by_prefix: {
        Args: { p_user: string; p_collection: string; p_prefix: string; p_after?: string; p_limit?: number; p_live_only?: boolean }
        Returns: Array<{ collection: string; doc_id: string; data: Json | null; deleted: boolean; updated_at: string }>
      }
      grant_credits: {
        Args: {
          p_user_id: string
          p_amount: number
          p_source: string
          p_priority: number
          p_expires_at: string | null
          p_idempotency_key: string
          p_stripe_ref?: string | null
          p_meta?: Json
        }
        Returns: string
      }
      reset_plan_credits: {
        Args: {
          p_user_id: string
          p_amount: number
          p_expires_at: string | null
          p_idempotency_key: string
          p_stripe_ref?: string | null
        }
        Returns: string
      }
      expire_lots: {
        Args: { p_now?: string }
        Returns: number
      }
      release_stale_holds: {
        Args: { p_now?: string }
        Returns: number
      }
      purge_user_doc_tombstones: {
        Args: { p_older_than?: string; p_limit?: number }
        Returns: number
      }
      can_dm: {
        Args: { p_sender: string; p_recipient: string }
        Returns: boolean
      }
      send_direct_message: {
        Args: { p_recipient: string; p_body: string }
        Returns: {
          id: string
          conversation_id: string
          sender_id: string
          recipient_id: string
          body: string
          attachments: Json
          read_at: string | null
          created_at: string
        }
      }
      send_direct_message_media: {
        Args: { p_recipient: string; p_body: string; p_attachments: Json }
        Returns: {
          id: string
          conversation_id: string
          sender_id: string
          recipient_id: string
          body: string
          attachments: Json
          read_at: string | null
          created_at: string
        }
      }
      create_dm_group: {
        Args: { p_title: string; p_members: string[] }
        Returns: string
      }
      create_dm_group_event: {
        Args: {
          p_group: string
          p_title: string
          p_starts_on: string
          p_ends_on: string
          p_all_day?: boolean
          p_starts_at?: string | null
          p_ends_at?: string | null
          p_note?: string | null
          p_announce?: boolean
        }
        Returns: string
      }
      send_dm_group_message: {
        Args: { p_group: string; p_body: string }
        Returns: string
      }
      edit_direct_message: {
        Args: { p_message: string; p_body: string }
        Returns: {
          id: string
          conversation_id: string
          sender_id: string
          recipient_id: string
          body: string
          attachments: Json
          read_at: string | null
          created_at: string
          edited_at: string | null
          deleted_at: string | null
        }
      }
      delete_direct_message: {
        Args: { p_message: string; p_for_everyone?: boolean }
        Returns: Json
      }
      edit_dm_group_message: {
        Args: { p_message: string; p_body: string }
        Returns: {
          id: string
          group_id: string
          sender_id: string
          body: string
          attachments: Json
          created_at: string
          edited_at: string | null
          deleted_at: string | null
        }
      }
      delete_dm_group_message: {
        Args: { p_message: string; p_for_everyone?: boolean }
        Returns: Json
      }
      leave_dm_group: {
        Args: { p_group: string }
        Returns: undefined
      }
      set_dm_thread_archived: {
        Args: { p_conversation?: string | null; p_group?: string | null; p_archived?: boolean }
        Returns: undefined
      }
      delete_dm_thread_for_me: {
        Args: { p_conversation?: string | null; p_group?: string | null }
        Returns: undefined
      }
      dm_inbox_groups: {
        Args: Record<PropertyKey, never>
        Returns: {
          id: string
          creator_id: string
          title: string
          last_message_at: string | null
          last_message_preview: string | null
          last_message_sender_id: string | null
          joined_at: string
          left_at: string | null
          removed: boolean
          last_read_at: string | null
          unread_count: number
          archived_at: string | null
        }[]
      }
      send_dm_group_message_media: {
        Args: { p_group: string; p_body: string; p_attachments: Json }
        Returns: string
      }
      create_chat_room: {
        Args: {
          p_kind: string
          p_title: string
          p_description?: string | null
          p_member_ids?: string[]
          p_cover_url?: string | null
          p_cover_kind?: string | null
          p_category?: string | null
        }
        Returns: string
      }
      join_public_room: {
        Args: { p_room: string }
        Returns: undefined
      }
      add_private_room_member: {
        Args: { p_room: string; p_profile: string }
        Returns: undefined
      }
      touch_room_presence: {
        Args: { p_room: string }
        Returns: undefined
      }
      set_chat_message_pinned: {
        Args: { p_message: string; p_pinned: boolean }
        Returns: boolean
      }
      set_chat_room_member_role: {
        Args: { p_room: string; p_profile: string; p_role: string }
        Returns: undefined
      }
      transfer_chat_room_ownership: {
        Args: { p_room: string; p_profile: string }
        Returns: undefined
      }
      mute_chat_room_member: {
        Args: { p_room: string; p_profile: string; p_minutes?: number | null; p_reason?: string | null }
        Returns: undefined
      }
      unmute_chat_room_member: {
        Args: { p_room: string; p_profile: string }
        Returns: undefined
      }
      ban_chat_room_member: {
        Args: { p_room: string; p_profile: string; p_reason?: string | null; p_days?: number | null }
        Returns: undefined
      }
      unban_chat_room_member: {
        Args: { p_room: string; p_profile: string }
        Returns: undefined
      }
      kick_chat_room_member: {
        Args: { p_room: string; p_profile: string }
        Returns: undefined
      }
      set_chat_room_slow_mode: {
        Args: { p_room: string; p_seconds: number }
        Returns: undefined
      }
      report_chat_room_content: {
        Args: { p_room: string; p_message?: string | null; p_reason?: string; p_detail?: string | null }
        Returns: undefined
      }
      chat_room_open_reports: {
        Args: { p_room: string }
        Returns: {
          message_id: string | null
          report_count: number
          reasons: string[]
          last_reported_at: string
        }[]
      }
      dismiss_chat_room_reports: {
        Args: { p_room: string; p_message?: string | null }
        Returns: number
      }
      start_room_live: {
        Args: { p_room_id: string; p_sources: Json; p_recording?: boolean }
        Returns: string
      }
      heartbeat_room_live: {
        Args: { p_session_id: string }
        Returns: boolean
      }
      end_room_live: {
        Args: { p_session_id: string; p_recording_url?: string | null; p_peak_viewers?: number | null }
        Returns: boolean
      }
      start_call: {
        Args: { p_peer?: string | null; p_group?: string | null; p_media?: string }
        Returns: Json
      }
      answer_call: {
        Args: { p_call: string; p_video?: boolean }
        Returns: Json
      }
      decline_call: {
        Args: { p_call: string }
        Returns: boolean
      }
      leave_call: {
        Args: { p_call: string }
        Returns: boolean
      }
      end_call: {
        Args: { p_call: string }
        Returns: boolean
      }
      heartbeat_call: {
        Args: { p_call: string }
        Returns: boolean
      }
      set_call_kwami: {
        Args: { p_call: string; p_mode: string }
        Returns: Json
      }
      call_status: {
        Args: { p_call: string }
        Returns: {
          id: string
          kind: string
          media: string
          status: string
          initiator_id: string
          kwami_mode: string
          kwami_invited_by: string | null
          started_at: string
          answered_at: string | null
          my_state: string
        }[]
      }
      close_stale_calls: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      webhook_close_call: {
        Args: { p_call: string, p_reason?: string }
        Returns: undefined
      }
      room_live_status: {
        Args: { p_room_id: string }
        Returns: {
          session_id: string
          host_id: string
          started_at: string
          sources: unknown
          recording: boolean
        }[]
      }
      create_chat_room_invite: {
        Args: { p_room: string; p_expires_hours?: number; p_max_uses?: number | null; p_label?: string | null }
        Returns: { invite_id: string; token: string; expires_at: string }[]
      }
      revoke_chat_room_invite: {
        Args: { p_invite: string }
        Returns: undefined
      }
      chat_room_invite_preview: {
        Args: { p_token: string }
        Returns: {
          status: string
          room_id: string | null
          title: string | null
          description: string | null
          cover_url: string | null
          cover_kind: string | null
          member_count: number | null
          inviter_name: string | null
          inviter_avatar: string | null
        }[]
      }
      redeem_chat_room_invite: {
        Args: { p_token: string }
        Returns: string
      }
      chat_room_directory: {
        Args: { p_sort?: string; p_category?: string | null; p_query?: string | null; p_limit?: number; p_offset?: number }
        Returns: {
          id: string
          title: string
          description: string | null
          category: string | null
          member_count: number
          cover_url: string | null
          cover_kind: string | null
          message_count: number
          asset_count: number
          created_at: string
          last_message_at: string
          live_started_at: string | null
          live_now: boolean
          is_member: boolean
        }[]
      }
      schedule_room_live: {
        Args: { p_room: string; p_title: string; p_starts_at: string }
        Returns: string
      }
      cancel_room_live_schedule: {
        Args: { p_schedule: string }
        Returns: undefined
      }
      set_room_live_rsvp: {
        Args: { p_schedule: string; p_going: boolean }
        Returns: number
      }
      rooms_tick: {
        Args: Record<string, never>
        Returns: Json
      }
      live_rooms_now: {
        Args: { p_limit?: number }
        Returns: {
          room_id: string
          title: string
          cover_url: string | null
          cover_kind: string | null
          category: string | null
          member_count: number
          live_started_at: string
          host_id: string
          host_username: string | null
          host_name: string | null
          host_avatar: string | null
        }[]
      }
      raise_live_hand: {
        Args: { p_session: string; p_raised: boolean }
        Returns: string
      }
      invite_to_live_stage: {
        Args: { p_session: string; p_profile: string }
        Returns: undefined
      }
      respond_live_stage: {
        Args: { p_session: string; p_accept: boolean }
        Returns: string
      }
      remove_from_live_stage: {
        Args: { p_session: string; p_profile: string }
        Returns: string
      }
      room_live_stage_role: {
        Args: { p_session: string }
        Returns: string
      }
      send_live_reaction: {
        Args: { p_session: string; p_emoji: string; p_count?: number }
        Returns: boolean
      }
      attach_room_screen: {
        Args: { p_room: string; p_session: string }
        Returns: undefined
      }
      detach_room_screen: {
        Args: { p_room: string }
        Returns: undefined
      }
      room_screen_snapshot: {
        Args: { p_room: string }
        Returns: Json
      }
      room_screen_docs: {
        Args: { p_room: string; p_keys: Json }
        Returns: Json
      }
      edit_chat_message: {
        Args: { p_message: string; p_body: string }
        Returns: Database['public']['Tables']['chat_room_messages']['Row']
      }
      send_chat_message: {
        Args: {
          p_room: string
          p_kind: string
          p_body?: string | null
          p_media_url?: string | null
          p_media_meta?: Json | null
          p_reply_to?: string | null
        }
        Returns: {
          id: string
          room_id: string
          sender_id: string
          kind: string
          body: string | null
          media_url: string | null
          media_meta: unknown
          created_at: string
          deleted_at: string | null
        }
      }
      delete_chat_message: {
        Args: { p_message: string }
        Returns: undefined
      }
      send_connection_request: {
        Args: { p_recipient: string; p_note?: string | null; p_email?: string | null }
        Returns: string
      }
      respond_connection_request: {
        Args: { p_request: string; p_accept: boolean }
        Returns: string
      }
      cancel_connection_request: {
        Args: { p_request: string }
        Returns: string
      }
      /** The canonical deployment of a widget lineage — the marketplace originator's
       *  when live, else the oldest — or null (0166, service role). */
      widget_app_canonical: {
        Args: { p_lineage: string }
        Returns: string | null
      }
      /** owner / admin / member / user / anon for one viewer of one app (0166, service role). */
      widget_app_role: {
        Args: { p_deployment: string; p_viewer: string | null }
        Returns: string
      }
      /** The ACTIVE deployment id under /<username>/apps/<slug>, or null (0166, service role). */
      resolve_widget_app: {
        Args: { p_username: string; p_slug: string }
        Returns: string | null
      }
      /** ctx.app.join — the one authenticated write; honours membership.join and raises
       *  notSignedIn / notDeployed / joinClosed / banned (0166). */
      widget_app_join: {
        Args: { p_deployment: string }
        Returns: Json
      }
      /** Discovery for /<username>/apps/<slug>: name, join mode, canonical flag and the
       *  caller's standing; `{found:false}` when nothing is live (0166). */
      widget_app_info: {
        Args: { p_username: string; p_slug: string }
        Returns: Json
      }
      /** ctx.db write: upsert one document under the plan's row cap; null when the cap
       *  refuses a new row (0166, service role). */
      widget_app_rows_put: {
        Args: {
          p_deployment: string
          p_collection: string
          p_id: string
          p_data: Json
          p_created_by: string | null
          p_row_cap: number
        }
        Returns: Json
      }
      /** ctx.db delete: tombstone one document; false when nothing was live (0166). */
      widget_app_rows_delete: {
        Args: { p_deployment: string; p_collection: string; p_id: string }
        Returns: boolean
      }
      /** ctx.db find: live documents matching the bounded where DSL (0166). */
      widget_app_rows_find: {
        Args: {
          p_deployment: string
          p_collection: string
          p_where: Json | null
          p_sort: string | null
          p_limit: number | null
          p_offset: number | null
        }
        Returns: Json
      }
      /** ctx.db count over the same where DSL (0166). */
      widget_app_rows_count: {
        Args: { p_deployment: string; p_collection: string; p_where: Json | null }
        Returns: number
      }
      /** Upsert-add today's metering counters for one trigger kind (0166, service role). */
      widget_app_usage_bump: {
        Args: {
          p_deployment: string
          p_trigger: string
          p_invocations: number
          p_errors: number
          p_wall_ms: number
          p_wa_calls: number
          p_ai_tokens: number
        }
        Returns: undefined
      }
      dao_set_param: {
        Args: { p_key: string; p_value: Json; p_proposal: string | null }
        Returns: undefined
      }
      dao_take_lease: {
        Args: { p_name: string; p_holder: string; p_seconds: number }
        Returns: boolean
      }
      dao_contribute_credits: {
        Args: { p_user_id: string; p_amount: number; p_key: string }
        Returns: number
      }
      dao_pool_reserve: {
        Args: { p_proposal: string | null; p_amount: number; p_key: string }
        Returns: boolean
      }
      dao_pool_release: {
        Args: { p_proposal: string | null; p_amount: number; p_key: string }
        Returns: boolean
      }
      dao_pool_payout: {
        Args: { p_proposal: string | null; p_user_id: string; p_amount: number; p_key: string; p_from_reserved?: boolean }
        Returns: string | null
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}
