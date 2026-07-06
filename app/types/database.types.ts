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
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}
