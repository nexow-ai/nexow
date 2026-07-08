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
      profiles: {
        Row: {
          id: string
          display_name: string | null
          description: string | null
          avatar_url: string | null
          banner_url: string | null
          username: string | null
          updated_at: string
        }
        Insert: {
          id: string
          display_name?: string | null
          description?: string | null
          avatar_url?: string | null
          banner_url?: string | null
          username?: string | null
          updated_at?: string
        }
        Update: {
          id?: string
          display_name?: string | null
          description?: string | null
          avatar_url?: string | null
          banner_url?: string | null
          username?: string | null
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
          like_count: number
          comment_count: number
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          profile_id: string
          body?: string | null
          kind?: string
          artifact?: Json | null
          like_count?: number
          comment_count?: number
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          profile_id?: string
          body?: string | null
          kind?: string
          artifact?: Json | null
          like_count?: number
          comment_count?: number
          created_at?: string
          updated_at?: string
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
      profile_post_comments: {
        Row: {
          id: string
          post_id: string
          profile_id: string
          parent_id: string | null
          body: string
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          post_id: string
          profile_id: string
          parent_id?: string | null
          body: string
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          post_id?: string
          profile_id?: string
          parent_id?: string | null
          body?: string
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      profile_notifications: {
        Row: {
          id: string
          recipient_id: string
          actor_id: string
          type: 'like' | 'comment' | 'follow'
          post_id: string | null
          comment_id: string | null
          read: boolean
          created_at: string
        }
        Insert: {
          id?: string
          recipient_id: string
          actor_id: string
          type: 'like' | 'comment' | 'follow'
          post_id?: string | null
          comment_id?: string | null
          read?: boolean
          created_at?: string
        }
        Update: {
          id?: string
          recipient_id?: string
          actor_id?: string
          type?: 'like' | 'comment' | 'follow'
          post_id?: string | null
          comment_id?: string | null
          read?: boolean
          created_at?: string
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
          state: Json
          last_run_at: string | null
          last_status: string | null
          last_error: string | null
          next_run_at: string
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
          state?: Json
          last_run_at?: string | null
          last_status?: string | null
          last_error?: string | null
          next_run_at?: string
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
          state?: Json
          last_run_at?: string | null
          last_status?: string | null
          last_error?: string | null
          next_run_at?: string
          created_at?: string
          updated_at?: string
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
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      email_lookup: {
        Args: { p_email: string }
        Returns: { exists: boolean; providers: string[] }[]
      }
      username_available: {
        Args: { p_username: string }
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
      community_feed: {
        Args: {
          p_mode?: string
          p_before?: string | null
          p_limit?: number
          p_kind?: string | null
        }
        Returns: {
          id: string
          profile_id: string
          body: string | null
          kind: string
          artifact: Json | null
          created_at: string
          updated_at: string
          like_count: number
          comment_count: number
          author_username: string | null
          author_display_name: string | null
          author_avatar_url: string | null
          liked_by_viewer: boolean
          following_author: boolean
          media: Json
        }[]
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
