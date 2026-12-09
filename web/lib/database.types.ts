export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.17"
  }
  public: {
    Tables: {
      absences: {
        Row: {
          created_at: string
          created_by: string | null
          ends_at: string
          id: string
          reason: string | null
          starts_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          ends_at: string
          id?: string
          reason?: string | null
          starts_at: string
          user_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          ends_at?: string
          id?: string
          reason?: string | null
          starts_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "absences_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "absences_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      advisor_idle_marks: {
        Row: {
          cleared_at: string | null
          cleared_by: string | null
          country: string
          created_at: string
          id: string
          minutes: number
          released: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          cleared_at?: string | null
          cleared_by?: string | null
          country: string
          created_at?: string
          id?: string
          minutes: number
          released?: number
          user_id: string
        }
        Update: {
          cleared_at?: string | null
          cleared_by?: string | null
          country?: string
          created_at?: string
          id?: string
          minutes?: number
          released?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "advisor_idle_marks_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_profiles: {
        Row: {
          active: boolean
          brand: string | null
          country: string
          created_at: string
          created_by: string | null
          id: string
          model: string
          settings: NonNullable<Json>
          system_prompt: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          brand?: string | null
          country: string
          created_at?: string
          created_by?: string | null
          id?: string
          model?: string
          settings?: NonNullable<Json>
          system_prompt?: string | null
          version?: number
        }
        Update: {
          active?: boolean
          brand?: string | null
          country?: string
          created_at?: string
          created_by?: string | null
          id?: string
          model?: string
          settings?: NonNullable<Json>
          system_prompt?: string | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "ai_profiles_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "ai_profiles_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "ai_profiles_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_runs: {
        Row: {
          brand: string | null
          conversation_id: string | null
          cost_usd: number
          country: string
          created_at: string
          error: string | null
          guard_flags: string[]
          id: string
          intent: string | null
          latency_ms: number | null
          model: string | null
          outcome: string | null
          profile_version: number | null
          stage_key: string | null
          tokens_cache_read: number
          tokens_cache_write: number
          tokens_in: number
          tokens_out: number
          tools: Json | null
          vertical: string | null
        }
        ComputedFields: never
        Insert: {
          brand?: string | null
          conversation_id?: string | null
          cost_usd?: number
          country: string
          created_at?: string
          error?: string | null
          guard_flags?: string[]
          id?: string
          intent?: string | null
          latency_ms?: number | null
          model?: string | null
          outcome?: string | null
          profile_version?: number | null
          stage_key?: string | null
          tokens_cache_read?: number
          tokens_cache_write?: number
          tokens_in?: number
          tokens_out?: number
          tools?: Json | null
          vertical?: string | null
        }
        Update: {
          brand?: string | null
          conversation_id?: string | null
          cost_usd?: number
          country?: string
          created_at?: string
          error?: string | null
          guard_flags?: string[]
          id?: string
          intent?: string | null
          latency_ms?: number | null
          model?: string | null
          outcome?: string | null
          profile_version?: number | null
          stage_key?: string | null
          tokens_cache_read?: number
          tokens_cache_write?: number
          tokens_in?: number
          tokens_out?: number
          tools?: Json | null
          vertical?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ai_runs_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "ai_runs_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ai_runs_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      analytics_digests: {
        Row: {
          cost_usd: number | null
          country: string
          created_at: string
          created_by: string | null
          data: NonNullable<Json>
          date_from: string
          date_to: string
          email_status: string | null
          emailed_to: string[]
          id: string
          model: string | null
          narrative: Json | null
        }
        ComputedFields: never
        Insert: {
          cost_usd?: number | null
          country: string
          created_at?: string
          created_by?: string | null
          data: NonNullable<Json>
          date_from: string
          date_to: string
          email_status?: string | null
          emailed_to?: string[]
          id?: string
          model?: string | null
          narrative?: Json | null
        }
        Update: {
          cost_usd?: number | null
          country?: string
          created_at?: string
          created_by?: string | null
          data?: NonNullable<Json>
          date_from?: string
          date_to?: string
          email_status?: string | null
          emailed_to?: string[]
          id?: string
          model?: string | null
          narrative?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "analytics_digests_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      announcements: {
        Row: {
          active: boolean
          brand: string | null
          country: string
          created_at: string
          created_by: string | null
          details: string
          ends_on: string | null
          id: string
          kind: string
          starts_on: string
          title: string
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          brand?: string | null
          country: string
          created_at?: string
          created_by?: string | null
          details: string
          ends_on?: string | null
          id?: string
          kind: string
          starts_on: string
          title: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          active?: boolean
          brand?: string | null
          country?: string
          created_at?: string
          created_by?: string | null
          details?: string
          ends_on?: string | null
          id?: string
          kind?: string
          starts_on?: string
          title?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "announcements_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "announcements_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "announcements_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      asistente_sesiones: {
        Row: {
          created_at: string
          session_id: string
          titulo: string
          ultimo_contexto: string | null
          ultimo_uso: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          session_id: string
          titulo?: string
          ultimo_contexto?: string | null
          ultimo_uso?: string
          user_id: string
        }
        Update: {
          created_at?: string
          session_id?: string
          titulo?: string
          ultimo_contexto?: string | null
          ultimo_uso?: string
          user_id?: string
        }
        Relationships: []
      }
      assignment_events: {
        Row: {
          actor_id: string | null
          conversation_id: string
          country: string | null
          created_at: string
          detail: Json | null
          eligible_count: number
          id: string
          queue_id: string | null
          reason: string
          result: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          actor_id?: string | null
          conversation_id: string
          country?: string | null
          created_at?: string
          detail?: Json | null
          eligible_count?: number
          id?: string
          queue_id?: string | null
          reason: string
          result: string
          user_id?: string | null
        }
        Update: {
          actor_id?: string | null
          conversation_id?: string
          country?: string | null
          created_at?: string
          detail?: Json | null
          eligible_count?: number
          id?: string
          queue_id?: string | null
          reason?: string
          result?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "assignment_events_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "assignment_events_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "assignment_events_queue_id_fkey"
            columns: ["queue_id"]
            isOneToOne: false
            referencedRelation: "queues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "assignment_events_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      audiences: {
        Row: {
          brand: string | null
          count_breakdown: Json | null
          country: string
          created_at: string
          created_by: string | null
          csv_path: string | null
          definition: NonNullable<Json>
          description: string | null
          estimated_cost_usd: number | null
          estimated_count: number | null
          extra_exclusions: NonNullable<Json>
          frequency_cap_days: number
          id: string
          kind: string
          last_counted_at: string | null
          mandatory_exclusions: string[]
          name: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          brand?: string | null
          count_breakdown?: Json | null
          country: string
          created_at?: string
          created_by?: string | null
          csv_path?: string | null
          definition?: NonNullable<Json>
          description?: string | null
          estimated_cost_usd?: number | null
          estimated_count?: number | null
          extra_exclusions?: NonNullable<Json>
          frequency_cap_days?: number
          id?: string
          kind?: string
          last_counted_at?: string | null
          mandatory_exclusions?: string[]
          name: string
          updated_at?: string
        }
        Update: {
          brand?: string | null
          count_breakdown?: Json | null
          country?: string
          created_at?: string
          created_by?: string | null
          csv_path?: string | null
          definition?: NonNullable<Json>
          description?: string | null
          estimated_cost_usd?: number | null
          estimated_count?: number | null
          extra_exclusions?: NonNullable<Json>
          frequency_cap_days?: number
          id?: string
          kind?: string
          last_counted_at?: string | null
          mandatory_exclusions?: string[]
          name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "audiences_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "audiences_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "audiences_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_log: {
        Row: {
          action: string
          actor_id: string | null
          created_at: string
          detail: NonNullable<Json>
          entity: string | null
          entity_id: string | null
          id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          created_at?: string
          detail?: NonNullable<Json>
          entity?: string | null
          entity_id?: string | null
          id?: string
        }
        Update: {
          action?: string
          actor_id?: string | null
          created_at?: string
          detail?: NonNullable<Json>
          entity?: string | null
          entity_id?: string | null
          id?: string
        }
        Relationships: []
      }
      brands: {
        Row: {
          code: string
          created_at: string
          name: string
        }
        ComputedFields: never
        Insert: {
          code: string
          created_at?: string
          name: string
        }
        Update: {
          code?: string
          created_at?: string
          name?: string
        }
        Relationships: []
      }
      business_holidays: {
        Row: {
          country: string
          created_at: string
          date: string
          id: string
          name: string
        }
        ComputedFields: never
        Insert: {
          country: string
          created_at?: string
          date: string
          id?: string
          name: string
        }
        Update: {
          country?: string
          created_at?: string
          date?: string
          id?: string
          name?: string
        }
        Relationships: [
          {
            foreignKeyName: "business_holidays_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      business_hours: {
        Row: {
          brand: string | null
          close_time: string
          country: string
          created_at: string
          id: string
          open_time: string
          weekday: number
        }
        ComputedFields: never
        Insert: {
          brand?: string | null
          close_time: string
          country: string
          created_at?: string
          id?: string
          open_time: string
          weekday: number
        }
        Update: {
          brand?: string | null
          close_time?: string
          country?: string
          created_at?: string
          id?: string
          open_time?: string
          weekday?: number
        }
        Relationships: [
          {
            foreignKeyName: "business_hours_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "business_hours_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      campaign_clicks: {
        Row: {
          created_at: string
          id: string
          recipient_id: string
          ua_hash: string | null
          url: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          recipient_id: string
          ua_hash?: string | null
          url?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          recipient_id?: string
          ua_hash?: string | null
          url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "campaign_clicks_recipient_id_fkey"
            columns: ["recipient_id"]
            isOneToOne: false
            referencedRelation: "campaign_recipients"
            referencedColumns: ["id"]
          },
        ]
      }
      campaign_recipients: {
        Row: {
          attempts: number
          attributed_amount_usd: number | null
          attributed_at: string | null
          attributed_order_ref: string | null
          billable: boolean | null
          bsuid: string | null
          campaign_id: string
          click_token: string | null
          clicks: number
          contact_id: string
          conversation_id: string | null
          cost_usd: number | null
          country: string
          created_at: string
          delivered_at: string | null
          error_code: number | null
          error_detail: string | null
          error_es: string | null
          error_title: string | null
          failed_at: string | null
          first_click_at: string | null
          id: string
          message_id: string | null
          next_attempt_at: string | null
          phone_e164: string | null
          pricing_category: string | null
          read_at: string | null
          replied_at: string | null
          send_path: string | null
          sent_at: string | null
          skip_reason: string | null
          status: string
          updated_at: string
          variables: NonNullable<Json>
          variant_id: string | null
          wa_id: string | null
          wamid: string | null
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          attributed_amount_usd?: number | null
          attributed_at?: string | null
          attributed_order_ref?: string | null
          billable?: boolean | null
          bsuid?: string | null
          campaign_id: string
          click_token?: string | null
          clicks?: number
          contact_id: string
          conversation_id?: string | null
          cost_usd?: number | null
          country: string
          created_at?: string
          delivered_at?: string | null
          error_code?: number | null
          error_detail?: string | null
          error_es?: string | null
          error_title?: string | null
          failed_at?: string | null
          first_click_at?: string | null
          id?: string
          message_id?: string | null
          next_attempt_at?: string | null
          phone_e164?: string | null
          pricing_category?: string | null
          read_at?: string | null
          replied_at?: string | null
          send_path?: string | null
          sent_at?: string | null
          skip_reason?: string | null
          status?: string
          updated_at?: string
          variables?: NonNullable<Json>
          variant_id?: string | null
          wa_id?: string | null
          wamid?: string | null
        }
        Update: {
          attempts?: number
          attributed_amount_usd?: number | null
          attributed_at?: string | null
          attributed_order_ref?: string | null
          billable?: boolean | null
          bsuid?: string | null
          campaign_id?: string
          click_token?: string | null
          clicks?: number
          contact_id?: string
          conversation_id?: string | null
          cost_usd?: number | null
          country?: string
          created_at?: string
          delivered_at?: string | null
          error_code?: number | null
          error_detail?: string | null
          error_es?: string | null
          error_title?: string | null
          failed_at?: string | null
          first_click_at?: string | null
          id?: string
          message_id?: string | null
          next_attempt_at?: string | null
          phone_e164?: string | null
          pricing_category?: string | null
          read_at?: string | null
          replied_at?: string | null
          send_path?: string | null
          sent_at?: string | null
          skip_reason?: string | null
          status?: string
          updated_at?: string
          variables?: NonNullable<Json>
          variant_id?: string | null
          wa_id?: string | null
          wamid?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "campaign_recipients_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaign_recipients_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaign_recipients_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaign_recipients_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "campaign_recipients_variant_id_fkey"
            columns: ["variant_id"]
            isOneToOne: false
            referencedRelation: "campaign_variants"
            referencedColumns: ["id"]
          },
        ]
      }
      campaign_settings: {
        Row: {
          consent_rule: string
          country: string
          frequency_days: number
          marketing_cost_usd: number | null
          quiet_from: string
          quiet_to: string
          updated_at: string
          updated_by: string | null
          utility_cost_usd: number | null
        }
        ComputedFields: never
        Insert: {
          consent_rule?: string
          country: string
          frequency_days?: number
          marketing_cost_usd?: number | null
          quiet_from?: string
          quiet_to?: string
          updated_at?: string
          updated_by?: string | null
          utility_cost_usd?: number | null
        }
        Update: {
          consent_rule?: string
          country?: string
          frequency_days?: number
          marketing_cost_usd?: number | null
          quiet_from?: string
          quiet_to?: string
          updated_at?: string
          updated_by?: string | null
          utility_cost_usd?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "campaign_settings_country_fkey"
            columns: ["country"]
            isOneToOne: true
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "campaign_settings_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      campaign_variants: {
        Row: {
          campaign_id: string
          created_at: string
          id: string
          label: string
          template_id: string
          var_overrides: NonNullable<Json>
          weight_pct: number
        }
        ComputedFields: never
        Insert: {
          campaign_id: string
          created_at?: string
          id?: string
          label?: string
          template_id: string
          var_overrides?: NonNullable<Json>
          weight_pct?: number
        }
        Update: {
          campaign_id?: string
          created_at?: string
          id?: string
          label?: string
          template_id?: string
          var_overrides?: NonNullable<Json>
          weight_pct?: number
        }
        Relationships: [
          {
            foreignKeyName: "campaign_variants_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaign_variants_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "wa_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      campaigns: {
        Row: {
          actual_cost_usd: number
          approved_at: string | null
          approved_by: string | null
          attribution_window_h: number
          audience_frozen_at: string | null
          audience_id: string | null
          brand: string | null
          budget_usd: number | null
          channel_account_id: string
          country: string
          created_at: string
          created_by: string
          est_cost_usd: number | null
          finished_at: string | null
          holdout_pct: number
          id: string
          max_recipients: number | null
          name: string
          objective: string | null
          paused_reason: string | null
          quiet_hours: Json | null
          rate_limit_mps: number
          recurrence: Json | null
          rejection_reason: string | null
          scheduled_at: string | null
          send_mode: string
          started_at: string | null
          stats: NonNullable<Json>
          status: string
          submitted_at: string | null
          template_id: string | null
          timezone: string | null
          updated_at: string
          var_bindings: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          actual_cost_usd?: number
          approved_at?: string | null
          approved_by?: string | null
          attribution_window_h?: number
          audience_frozen_at?: string | null
          audience_id?: string | null
          brand?: string | null
          budget_usd?: number | null
          channel_account_id: string
          country: string
          created_at?: string
          created_by?: string
          est_cost_usd?: number | null
          finished_at?: string | null
          holdout_pct?: number
          id?: string
          max_recipients?: number | null
          name: string
          objective?: string | null
          paused_reason?: string | null
          quiet_hours?: Json | null
          rate_limit_mps?: number
          recurrence?: Json | null
          rejection_reason?: string | null
          scheduled_at?: string | null
          send_mode?: string
          started_at?: string | null
          stats?: NonNullable<Json>
          status?: string
          submitted_at?: string | null
          template_id?: string | null
          timezone?: string | null
          updated_at?: string
          var_bindings?: NonNullable<Json>
        }
        Update: {
          actual_cost_usd?: number
          approved_at?: string | null
          approved_by?: string | null
          attribution_window_h?: number
          audience_frozen_at?: string | null
          audience_id?: string | null
          brand?: string | null
          budget_usd?: number | null
          channel_account_id?: string
          country?: string
          created_at?: string
          created_by?: string
          est_cost_usd?: number | null
          finished_at?: string | null
          holdout_pct?: number
          id?: string
          max_recipients?: number | null
          name?: string
          objective?: string | null
          paused_reason?: string | null
          quiet_hours?: Json | null
          rate_limit_mps?: number
          recurrence?: Json | null
          rejection_reason?: string | null
          scheduled_at?: string | null
          send_mode?: string
          started_at?: string | null
          stats?: NonNullable<Json>
          status?: string
          submitted_at?: string | null
          template_id?: string | null
          timezone?: string | null
          updated_at?: string
          var_bindings?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "campaigns_approved_by_fkey"
            columns: ["approved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaigns_audience_id_fkey"
            columns: ["audience_id"]
            isOneToOne: false
            referencedRelation: "audiences"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaigns_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "campaigns_channel_account_id_fkey"
            columns: ["channel_account_id"]
            isOneToOne: false
            referencedRelation: "channel_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaigns_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "campaigns_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaigns_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "wa_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      cashea_orders: {
        Row: {
          amount: number | null
          brand: string
          cancellation_origin: string | null
          cancellation_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          channel: string | null
          country: string
          created_at: string
          delivery_status: string | null
          delivery_type: string | null
          order_id: number
          products: NonNullable<Json>
          status: string | null
          store: string | null
          synced_at: string
        }
        ComputedFields: never
        Insert: {
          amount?: number | null
          brand: string
          cancellation_origin?: string | null
          cancellation_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          channel?: string | null
          country?: string
          created_at: string
          delivery_status?: string | null
          delivery_type?: string | null
          order_id: number
          products?: NonNullable<Json>
          status?: string | null
          store?: string | null
          synced_at?: string
        }
        Update: {
          amount?: number | null
          brand?: string
          cancellation_origin?: string | null
          cancellation_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          channel?: string | null
          country?: string
          created_at?: string
          delivery_status?: string | null
          delivery_type?: string | null
          order_id?: number
          products?: NonNullable<Json>
          status?: string | null
          store?: string | null
          synced_at?: string
        }
        Relationships: []
      }
      catalog_products: {
        Row: {
          brand: string | null
          connection_id: string
          country: string
          description_text: string | null
          family_code: string | null
          handle: string | null
          id: string
          image_url: string | null
          product_gid: string
          product_type: string | null
          search_text: string | null
          search_tsv: unknown
          specs: NonNullable<Json>
          status: string | null
          tags: string[]
          title: string
          updated_at: string
          url: string | null
          vendor: string | null
        }
        ComputedFields: never
        Insert: {
          brand?: string | null
          connection_id: string
          country: string
          description_text?: string | null
          family_code?: string | null
          handle?: string | null
          id?: string
          image_url?: string | null
          product_gid: string
          product_type?: string | null
          search_text?: string | null
          search_tsv?: unknown
          specs?: NonNullable<Json>
          status?: string | null
          tags?: string[]
          title: string
          updated_at?: string
          url?: string | null
          vendor?: string | null
        }
        Update: {
          brand?: string | null
          connection_id?: string
          country?: string
          description_text?: string | null
          family_code?: string | null
          handle?: string | null
          id?: string
          image_url?: string | null
          product_gid?: string
          product_type?: string | null
          search_text?: string | null
          search_tsv?: unknown
          specs?: NonNullable<Json>
          status?: string | null
          tags?: string[]
          title?: string
          updated_at?: string
          url?: string | null
          vendor?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "catalog_products_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "catalog_products_connection_id_fkey"
            columns: ["connection_id"]
            isOneToOne: false
            referencedRelation: "commerce_connections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "catalog_products_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      catalog_variants: {
        Row: {
          available: boolean
          color_es: string | null
          compare_at_usd: number | null
          id: string
          image_url: string | null
          legacy_id: number | null
          low_stock: boolean
          options: NonNullable<Json>
          price_usd: number | null
          product_id: string
          sku: string | null
          title: string | null
          updated_at: string
          variant_gid: string
        }
        ComputedFields: never
        Insert: {
          available?: boolean
          color_es?: string | null
          compare_at_usd?: number | null
          id?: string
          image_url?: string | null
          legacy_id?: number | null
          low_stock?: boolean
          options?: NonNullable<Json>
          price_usd?: number | null
          product_id: string
          sku?: string | null
          title?: string | null
          updated_at?: string
          variant_gid: string
        }
        Update: {
          available?: boolean
          color_es?: string | null
          compare_at_usd?: number | null
          id?: string
          image_url?: string | null
          legacy_id?: number | null
          low_stock?: boolean
          options?: NonNullable<Json>
          price_usd?: number | null
          product_id?: string
          sku?: string | null
          title?: string | null
          updated_at?: string
          variant_gid?: string
        }
        Relationships: [
          {
            foreignKeyName: "catalog_variants_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "catalog_products"
            referencedColumns: ["id"]
          },
        ]
      }
      channel_accounts: {
        Row: {
          brand: string | null
          config: NonNullable<Json>
          country: string
          created_at: string
          external_id: string | null
          id: string
          kind: string
          name: string
          status: string
          token_secret_name: string | null
          updated_at: string
          waba_id: string | null
        }
        ComputedFields: never
        Insert: {
          brand?: string | null
          config?: NonNullable<Json>
          country: string
          created_at?: string
          external_id?: string | null
          id?: string
          kind: string
          name: string
          status?: string
          token_secret_name?: string | null
          updated_at?: string
          waba_id?: string | null
        }
        Update: {
          brand?: string | null
          config?: NonNullable<Json>
          country?: string
          created_at?: string
          external_id?: string | null
          id?: string
          kind?: string
          name?: string
          status?: string
          token_secret_name?: string | null
          updated_at?: string
          waba_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "channel_accounts_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "channel_accounts_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      chat_links: {
        Row: {
          active: boolean
          brand: string | null
          country: string
          created_at: string
          created_by: string | null
          id: string
          inbox_id: string
          prechat: NonNullable<Json>
          slug: string
          source: string | null
          title: string | null
          updated_at: string
          utm: NonNullable<Json>
          welcome_text: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          brand?: string | null
          country: string
          created_at?: string
          created_by?: string | null
          id?: string
          inbox_id: string
          prechat?: NonNullable<Json>
          slug: string
          source?: string | null
          title?: string | null
          updated_at?: string
          utm?: NonNullable<Json>
          welcome_text?: string | null
        }
        Update: {
          active?: boolean
          brand?: string | null
          country?: string
          created_at?: string
          created_by?: string | null
          id?: string
          inbox_id?: string
          prechat?: NonNullable<Json>
          slug?: string
          source?: string | null
          title?: string | null
          updated_at?: string
          utm?: NonNullable<Json>
          welcome_text?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "chat_links_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "chat_links_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "chat_links_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_links_inbox_id_fkey"
            columns: ["inbox_id"]
            isOneToOne: false
            referencedRelation: "inboxes"
            referencedColumns: ["id"]
          },
        ]
      }
      commerce_connections: {
        Row: {
          base_url: string
          brand: string | null
          config: NonNullable<Json>
          country: string
          created_at: string
          id: string
          kind: string
          last_sync_at: string | null
          name: string
          read_only: boolean
          secret_prefix: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          base_url: string
          brand?: string | null
          config?: NonNullable<Json>
          country: string
          created_at?: string
          id?: string
          kind: string
          last_sync_at?: string | null
          name: string
          read_only?: boolean
          secret_prefix: string
          status?: string
          updated_at?: string
        }
        Update: {
          base_url?: string
          brand?: string | null
          config?: NonNullable<Json>
          country?: string
          created_at?: string
          id?: string
          kind?: string
          last_sync_at?: string | null
          name?: string
          read_only?: boolean
          secret_prefix?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "commerce_connections_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "commerce_connections_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      consents: {
        Row: {
          brand: string | null
          captured_by: string | null
          channel: string
          contact_id: string
          country: string
          created_at: string
          evidence: NonNullable<Json>
          id: string
          purpose: string
          source: string
          status: string
          text_shown: string | null
        }
        ComputedFields: never
        Insert: {
          brand?: string | null
          captured_by?: string | null
          channel?: string
          contact_id: string
          country: string
          created_at?: string
          evidence?: NonNullable<Json>
          id?: string
          purpose?: string
          source: string
          status: string
          text_shown?: string | null
        }
        Update: {
          brand?: string | null
          captured_by?: string | null
          channel?: string
          contact_id?: string
          country?: string
          created_at?: string
          evidence?: NonNullable<Json>
          id?: string
          purpose?: string
          source?: string
          status?: string
          text_shown?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "consents_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "consents_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consents_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      contact_identities: {
        Row: {
          channel_account_id: string
          contact_id: string
          created_at: string
          external_id: string
          id: string
          verified_level: number
        }
        ComputedFields: never
        Insert: {
          channel_account_id: string
          contact_id: string
          created_at?: string
          external_id: string
          id?: string
          verified_level?: number
        }
        Update: {
          channel_account_id?: string
          contact_id?: string
          created_at?: string
          external_id?: string
          id?: string
          verified_level?: number
        }
        Relationships: [
          {
            foreignKeyName: "contact_identities_channel_account_id_fkey"
            columns: ["channel_account_id"]
            isOneToOne: false
            referencedRelation: "channel_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contact_identities_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
        ]
      }
      contact_memory: {
        Row: {
          contact_id: string
          country: string
          facts: NonNullable<Json>
          id: string
          summary: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          contact_id: string
          country: string
          facts?: NonNullable<Json>
          id?: string
          summary?: string | null
          updated_at?: string
        }
        Update: {
          contact_id?: string
          country?: string
          facts?: NonNullable<Json>
          id?: string
          summary?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "contact_memory_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: true
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contact_memory_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      contact_template_vars: {
        Row: {
          contact_id: string
          template_id: string
          updated_at: string
          updated_by: string | null
          vars: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          contact_id: string
          template_id: string
          updated_at?: string
          updated_by?: string | null
          vars?: NonNullable<Json>
        }
        Update: {
          contact_id?: string
          template_id?: string
          updated_at?: string
          updated_by?: string | null
          vars?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "contact_template_vars_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contact_template_vars_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "wa_templates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "contact_template_vars_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      contacts: {
        Row: {
          attrs: NonNullable<Json>
          country: string
          created_at: string
          doc_last4: string | null
          doc_number: string | null
          email: string | null
          id: string
          merged_into: string | null
          name: string | null
          odoo_partner_id: number | null
          phone_digits: string | null
          phone_e164: string | null
          shopify_customer_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          attrs?: NonNullable<Json>
          country: string
          created_at?: string
          doc_last4?: string | null
          doc_number?: string | null
          email?: string | null
          id?: string
          merged_into?: string | null
          name?: string | null
          odoo_partner_id?: number | null
          phone_digits?: never
          phone_e164?: string | null
          shopify_customer_id?: string | null
          updated_at?: string
        }
        Update: {
          attrs?: NonNullable<Json>
          country?: string
          created_at?: string
          doc_last4?: string | null
          doc_number?: string | null
          email?: string | null
          id?: string
          merged_into?: string | null
          name?: string | null
          odoo_partner_id?: number | null
          phone_digits?: never
          phone_e164?: string | null
          shopify_customer_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "contacts_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "contacts_merged_into_fkey"
            columns: ["merged_into"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
        ]
      }
      conversation_cart_items: {
        Row: {
          added_by: string
          brand: string | null
          connection_id: string | null
          conversation_id: string
          country: string
          created_at: string
          id: string
          image_url: string | null
          legacy_id: number
          price_usd: number | null
          product_title: string
          qty: number
          updated_at: string
          variant_gid: string
          variant_title: string | null
        }
        ComputedFields: never
        Insert: {
          added_by: string
          brand?: string | null
          connection_id?: string | null
          conversation_id: string
          country: string
          created_at?: string
          id?: string
          image_url?: string | null
          legacy_id: number
          price_usd?: number | null
          product_title: string
          qty: number
          updated_at?: string
          variant_gid: string
          variant_title?: string | null
        }
        Update: {
          added_by?: string
          brand?: string | null
          connection_id?: string | null
          conversation_id?: string
          country?: string
          created_at?: string
          id?: string
          image_url?: string | null
          legacy_id?: number
          price_usd?: number | null
          product_title?: string
          qty?: number
          updated_at?: string
          variant_gid?: string
          variant_title?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "conversation_cart_items_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "conversation_cart_items_connection_id_fkey"
            columns: ["connection_id"]
            isOneToOne: false
            referencedRelation: "commerce_connections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversation_cart_items_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversation_cart_items_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      conversation_channels: {
        Row: {
          channel_kind: string
          conversation_id: string
          first_at: string
          inbox_id: string
          last_at: string
        }
        ComputedFields: never
        Insert: {
          channel_kind: string
          conversation_id: string
          first_at?: string
          inbox_id: string
          last_at?: string
        }
        Update: {
          channel_kind?: string
          conversation_id?: string
          first_at?: string
          inbox_id?: string
          last_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "conversation_channels_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversation_channels_inbox_id_fkey"
            columns: ["inbox_id"]
            isOneToOne: false
            referencedRelation: "inboxes"
            referencedColumns: ["id"]
          },
        ]
      }
      conversation_label_defs: {
        Row: {
          active: boolean
          auto_rule: string | null
          color: string
          country: string
          created_at: string
          description: string | null
          id: string
          key: string
          name: string
          position: number
          sees_unlabeled: boolean
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          auto_rule?: string | null
          color?: string
          country: string
          created_at?: string
          description?: string | null
          id?: string
          key: string
          name: string
          position?: number
          sees_unlabeled?: boolean
          updated_at?: string
        }
        Update: {
          active?: boolean
          auto_rule?: string | null
          color?: string
          country?: string
          created_at?: string
          description?: string | null
          id?: string
          key?: string
          name?: string
          position?: number
          sees_unlabeled?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "conversation_label_defs_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      conversation_orders: {
        Row: {
          conversation_id: string
          linked_at: string
          linked_by: string | null
          odoo_order_id: number | null
          ref: string
          source: string
          summary: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          conversation_id: string
          linked_at?: string
          linked_by?: string | null
          odoo_order_id?: number | null
          ref: string
          source?: string
          summary?: NonNullable<Json>
        }
        Update: {
          conversation_id?: string
          linked_at?: string
          linked_by?: string | null
          odoo_order_id?: number | null
          ref?: string
          source?: string
          summary?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "conversation_orders_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      conversations: {
        Row: {
          agent_due_at: string | null
          agent_lock_until: string | null
          ai_paused: boolean
          ai_seen_until: string | null
          assigned_at: string | null
          assignee_user_id: string | null
          awaiting_advisor: boolean | null
          brand: string | null
          campaign_id: string | null
          campaign_recipient_id: string | null
          channel_kind: string
          chat_link_id: string | null
          contact_id: string
          cost_ai_usd: number
          country: string
          created_at: string
          first_reply_at: string | null
          handled_by: string
          human_replied_at: string | null
          id: string
          identity_level: number
          inbox_id: string
          intent: string | null
          labels: string[]
          last_inbound_at: string | null
          last_message_at: string | null
          last_message_author_type: string | null
          last_message_direction: string | null
          last_message_kind: string | null
          last_message_preview: string | null
          last_meta_inbound_at: string | null
          number: number
          order_refs: string[]
          outcome: string | null
          products: string[]
          queue_id: string | null
          resolved_at: string | null
          sentiment: string | null
          snoozed_until: string | null
          stage_actor: string | null
          stage_entered_at: string | null
          stage_id: string | null
          status: string
          summary: string | null
          updated_at: string
          vertical: string | null
          window_expires_at: string | null
        }
        ComputedFields: never
        Insert: {
          agent_due_at?: string | null
          agent_lock_until?: string | null
          ai_paused?: boolean
          ai_seen_until?: string | null
          assigned_at?: string | null
          assignee_user_id?: string | null
          awaiting_advisor?: never
          brand?: string | null
          campaign_id?: string | null
          campaign_recipient_id?: string | null
          channel_kind: string
          chat_link_id?: string | null
          contact_id: string
          cost_ai_usd?: number
          country: string
          created_at?: string
          first_reply_at?: string | null
          handled_by?: string
          human_replied_at?: string | null
          id?: string
          identity_level?: number
          inbox_id: string
          intent?: string | null
          labels?: string[]
          last_inbound_at?: string | null
          last_message_at?: string | null
          last_message_author_type?: string | null
          last_message_direction?: string | null
          last_message_kind?: string | null
          last_message_preview?: string | null
          last_meta_inbound_at?: string | null
          number?: number
          order_refs?: string[]
          outcome?: string | null
          products?: string[]
          queue_id?: string | null
          resolved_at?: string | null
          sentiment?: string | null
          snoozed_until?: string | null
          stage_actor?: string | null
          stage_entered_at?: string | null
          stage_id?: string | null
          status?: string
          summary?: string | null
          updated_at?: string
          vertical?: string | null
          window_expires_at?: string | null
        }
        Update: {
          agent_due_at?: string | null
          agent_lock_until?: string | null
          ai_paused?: boolean
          ai_seen_until?: string | null
          assigned_at?: string | null
          assignee_user_id?: string | null
          awaiting_advisor?: never
          brand?: string | null
          campaign_id?: string | null
          campaign_recipient_id?: string | null
          channel_kind?: string
          chat_link_id?: string | null
          contact_id?: string
          cost_ai_usd?: number
          country?: string
          created_at?: string
          first_reply_at?: string | null
          handled_by?: string
          human_replied_at?: string | null
          id?: string
          identity_level?: number
          inbox_id?: string
          intent?: string | null
          labels?: string[]
          last_inbound_at?: string | null
          last_message_at?: string | null
          last_message_author_type?: string | null
          last_message_direction?: string | null
          last_message_kind?: string | null
          last_message_preview?: string | null
          last_meta_inbound_at?: string | null
          number?: number
          order_refs?: string[]
          outcome?: string | null
          products?: string[]
          queue_id?: string | null
          resolved_at?: string | null
          sentiment?: string | null
          snoozed_until?: string | null
          stage_actor?: string | null
          stage_entered_at?: string | null
          stage_id?: string | null
          status?: string
          summary?: string | null
          updated_at?: string
          vertical?: string | null
          window_expires_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "conversations_assignee_user_id_fkey"
            columns: ["assignee_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversations_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "conversations_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversations_campaign_recipient_id_fkey"
            columns: ["campaign_recipient_id"]
            isOneToOne: false
            referencedRelation: "campaign_recipients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversations_chat_link_id_fkey"
            columns: ["chat_link_id"]
            isOneToOne: false
            referencedRelation: "chat_links"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversations_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversations_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "conversations_inbox_id_fkey"
            columns: ["inbox_id"]
            isOneToOne: false
            referencedRelation: "inboxes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversations_queue_id_fkey"
            columns: ["queue_id"]
            isOneToOne: false
            referencedRelation: "queues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversations_stage_id_fkey"
            columns: ["stage_id"]
            isOneToOne: false
            referencedRelation: "pipeline_stages"
            referencedColumns: ["id"]
          },
        ]
      }
      countries: {
        Row: {
          active: boolean
          ai_enabled: boolean
          code: string
          created_at: string
          currency: string
          locale: string
          marketing_enabled: boolean
          name: string
          timezone: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          ai_enabled?: boolean
          code: string
          created_at?: string
          currency: string
          locale: string
          marketing_enabled?: boolean
          name: string
          timezone: string
          updated_at?: string
        }
        Update: {
          active?: boolean
          ai_enabled?: boolean
          code?: string
          created_at?: string
          currency?: string
          locale?: string
          marketing_enabled?: boolean
          name?: string
          timezone?: string
          updated_at?: string
        }
        Relationships: []
      }
      country_brands: {
        Row: {
          active: boolean
          brand: string
          country: string
          created_at: string
          store_domain: string | null
          store_url: string | null
          updated_at: string
          whatsapp_public: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          brand: string
          country: string
          created_at?: string
          store_domain?: string | null
          store_url?: string | null
          updated_at?: string
          whatsapp_public?: string | null
        }
        Update: {
          active?: boolean
          brand?: string
          country?: string
          created_at?: string
          store_domain?: string | null
          store_url?: string | null
          updated_at?: string
          whatsapp_public?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "country_brands_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "country_brands_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      csat_insights: {
        Row: {
          brand: string
          cost_usd: number | null
          country: string
          created_at: string
          created_by: string | null
          days: number | null
          id: string
          model: string | null
          n_comments: number
          result: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          brand?: string
          cost_usd?: number | null
          country: string
          created_at?: string
          created_by?: string | null
          days?: number | null
          id?: string
          model?: string | null
          n_comments: number
          result: NonNullable<Json>
        }
        Update: {
          brand?: string
          cost_usd?: number | null
          country?: string
          created_at?: string
          created_by?: string | null
          days?: number | null
          id?: string
          model?: string | null
          n_comments?: number
          result?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "csat_insights_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      csat_surveys: {
        Row: {
          answered_at: string | null
          assignee_user_id: string | null
          brand: string | null
          channel_kind: string
          close_kind: string
          comment: string | null
          contact_id: string | null
          conversation_id: string
          country: string
          created_at: string
          due_at: string
          handled_by: string | null
          id: string
          is_test: boolean
          message_id: string | null
          score: number | null
          sent_at: string | null
          skip_reason: string | null
          stage_key: string | null
          stage_name: string | null
          status: string
          token: string
        }
        ComputedFields: never
        Insert: {
          answered_at?: string | null
          assignee_user_id?: string | null
          brand?: string | null
          channel_kind: string
          close_kind: string
          comment?: string | null
          contact_id?: string | null
          conversation_id: string
          country: string
          created_at?: string
          due_at: string
          handled_by?: string | null
          id?: string
          is_test?: boolean
          message_id?: string | null
          score?: number | null
          sent_at?: string | null
          skip_reason?: string | null
          stage_key?: string | null
          stage_name?: string | null
          status?: string
          token?: string
        }
        Update: {
          answered_at?: string | null
          assignee_user_id?: string | null
          brand?: string | null
          channel_kind?: string
          close_kind?: string
          comment?: string | null
          contact_id?: string | null
          conversation_id?: string
          country?: string
          created_at?: string
          due_at?: string
          handled_by?: string | null
          id?: string
          is_test?: boolean
          message_id?: string | null
          score?: number | null
          sent_at?: string | null
          skip_reason?: string | null
          stage_key?: string | null
          stage_name?: string | null
          status?: string
          token?: string
        }
        Relationships: [
          {
            foreignKeyName: "csat_surveys_assignee_user_id_fkey"
            columns: ["assignee_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "csat_surveys_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      dispatch_labels: {
        Row: {
          bytes: number | null
          country: string
          created_at: string
          dispatch_id: number
          label_at: string
          ocr_cost_usd: number
          ocr_model: string | null
          ocr_status: string
          storage_path: string
          tracking_number: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          bytes?: number | null
          country: string
          created_at?: string
          dispatch_id: number
          label_at: string
          ocr_cost_usd?: number
          ocr_model?: string | null
          ocr_status?: string
          storage_path: string
          tracking_number?: string | null
          updated_at?: string
        }
        Update: {
          bytes?: number | null
          country?: string
          created_at?: string
          dispatch_id?: number
          label_at?: string
          ocr_cost_usd?: number
          ocr_model?: string | null
          ocr_status?: string
          storage_path?: string
          tracking_number?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "dispatch_labels_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      fx_rates: {
        Row: {
          country: string
          created_at: string
          fetched_at: string
          id: string
          rate: number
          source: string
          valid_on: string
        }
        ComputedFields: never
        Insert: {
          country: string
          created_at?: string
          fetched_at?: string
          id?: string
          rate: number
          source: string
          valid_on: string
        }
        Update: {
          country?: string
          created_at?: string
          fetched_at?: string
          id?: string
          rate?: number
          source?: string
          valid_on?: string
        }
        Relationships: [
          {
            foreignKeyName: "fx_rates_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      handoffs: {
        Row: {
          ai_run_id: string | null
          conversation_id: string
          country: string
          created_at: string
          id: string
          reason: string | null
          summary: string | null
          taken_at: string | null
          taken_by: string | null
        }
        ComputedFields: never
        Insert: {
          ai_run_id?: string | null
          conversation_id: string
          country: string
          created_at?: string
          id?: string
          reason?: string | null
          summary?: string | null
          taken_at?: string | null
          taken_by?: string | null
        }
        Update: {
          ai_run_id?: string | null
          conversation_id?: string
          country?: string
          created_at?: string
          id?: string
          reason?: string | null
          summary?: string | null
          taken_at?: string | null
          taken_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "handoffs_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "handoffs_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "handoffs_taken_by_fkey"
            columns: ["taken_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      inboxes: {
        Row: {
          active: boolean
          ai_mode: string
          brand: string | null
          channel_account_id: string
          country: string
          created_at: string
          debounce_ms: number
          id: string
          name: string
          queue_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          ai_mode?: string
          brand?: string | null
          channel_account_id: string
          country: string
          created_at?: string
          debounce_ms?: number
          id?: string
          name: string
          queue_id?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          ai_mode?: string
          brand?: string | null
          channel_account_id?: string
          country?: string
          created_at?: string
          debounce_ms?: number
          id?: string
          name?: string
          queue_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "inboxes_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "inboxes_channel_account_id_fkey"
            columns: ["channel_account_id"]
            isOneToOne: false
            referencedRelation: "channel_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inboxes_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "inboxes_queue_id_fkey"
            columns: ["queue_id"]
            isOneToOne: false
            referencedRelation: "queues"
            referencedColumns: ["id"]
          },
        ]
      }
      incidents: {
        Row: {
          country: string | null
          created_at: string
          detail: NonNullable<Json>
          id: string
          kind: string
          resolved_at: string | null
          severity: string
        }
        ComputedFields: never
        Insert: {
          country?: string | null
          created_at?: string
          detail?: NonNullable<Json>
          id?: string
          kind: string
          resolved_at?: string | null
          severity?: string
        }
        Update: {
          country?: string | null
          created_at?: string
          detail?: NonNullable<Json>
          id?: string
          kind?: string
          resolved_at?: string | null
          severity?: string
        }
        Relationships: [
          {
            foreignKeyName: "incidents_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      kb_assets: {
        Row: {
          bytes: number | null
          created_at: string
          document_id: string
          id: string
          kind: string
          mime: string | null
          section_id: string | null
          send_caption: string | null
          storage_path: string
          title: string | null
        }
        ComputedFields: never
        Insert: {
          bytes?: number | null
          created_at?: string
          document_id: string
          id?: string
          kind: string
          mime?: string | null
          section_id?: string | null
          send_caption?: string | null
          storage_path: string
          title?: string | null
        }
        Update: {
          bytes?: number | null
          created_at?: string
          document_id?: string
          id?: string
          kind?: string
          mime?: string | null
          section_id?: string | null
          send_caption?: string | null
          storage_path?: string
          title?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "kb_assets_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "kb_documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_assets_section_id_fkey"
            columns: ["section_id"]
            isOneToOne: false
            referencedRelation: "kb_sections"
            referencedColumns: ["id"]
          },
        ]
      }
      kb_documents: {
        Row: {
          brand: string | null
          country: string | null
          created_at: string
          description: string | null
          id: string
          slug: string
          source_file: string | null
          source_kind: string | null
          status: string
          title: string
          updated_at: string
          updated_by: string | null
          vertical: string | null
        }
        ComputedFields: never
        Insert: {
          brand?: string | null
          country?: string | null
          created_at?: string
          description?: string | null
          id?: string
          slug: string
          source_file?: string | null
          source_kind?: string | null
          status?: string
          title: string
          updated_at?: string
          updated_by?: string | null
          vertical?: string | null
        }
        Update: {
          brand?: string | null
          country?: string | null
          created_at?: string
          description?: string | null
          id?: string
          slug?: string
          source_file?: string | null
          source_kind?: string | null
          status?: string
          title?: string
          updated_at?: string
          updated_by?: string | null
          vertical?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "kb_documents_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "kb_documents_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "kb_documents_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      kb_gap_insights: {
        Row: {
          brand: string | null
          cost_usd: number | null
          country: string
          created_at: string
          created_by: string | null
          date_from: string
          date_to: string
          id: string
          model: string | null
          n_items: number
          result: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          brand?: string | null
          cost_usd?: number | null
          country: string
          created_at?: string
          created_by?: string | null
          date_from: string
          date_to: string
          id?: string
          model?: string | null
          n_items: number
          result: NonNullable<Json>
        }
        Update: {
          brand?: string | null
          cost_usd?: number | null
          country?: string
          created_at?: string
          created_by?: string | null
          date_from?: string
          date_to?: string
          id?: string
          model?: string | null
          n_items?: number
          result?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "kb_gap_insights_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      kb_section_versions: {
        Row: {
          archived_at: string
          audience: string | null
          body_md: string | null
          change_note: string | null
          edited_at: string | null
          edited_by: string | null
          heading: string | null
          id: string
          section_id: string
          status: string | null
          tags: string[] | null
          version: number
        }
        ComputedFields: never
        Insert: {
          archived_at?: string
          audience?: string | null
          body_md?: string | null
          change_note?: string | null
          edited_at?: string | null
          edited_by?: string | null
          heading?: string | null
          id?: string
          section_id: string
          status?: string | null
          tags?: string[] | null
          version: number
        }
        Update: {
          archived_at?: string
          audience?: string | null
          body_md?: string | null
          change_note?: string | null
          edited_at?: string | null
          edited_by?: string | null
          heading?: string | null
          id?: string
          section_id?: string
          status?: string | null
          tags?: string[] | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "kb_section_versions_edited_by_fkey"
            columns: ["edited_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_section_versions_section_id_fkey"
            columns: ["section_id"]
            isOneToOne: false
            referencedRelation: "kb_sections"
            referencedColumns: ["id"]
          },
        ]
      }
      kb_sections: {
        Row: {
          audience: string
          body_md: string
          change_note: string | null
          created_at: string
          document_id: string
          heading: string | null
          id: string
          key: string | null
          position: number
          search_tsv: unknown
          status: string
          tags: string[]
          updated_at: string
          updated_by: string | null
          verified_at: string | null
          verified_by: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          audience?: string
          body_md?: string
          change_note?: string | null
          created_at?: string
          document_id: string
          heading?: string | null
          id?: string
          key?: string | null
          position?: number
          search_tsv?: unknown
          status?: string
          tags?: string[]
          updated_at?: string
          updated_by?: string | null
          verified_at?: string | null
          verified_by?: string | null
          version?: number
        }
        Update: {
          audience?: string
          body_md?: string
          change_note?: string | null
          created_at?: string
          document_id?: string
          heading?: string | null
          id?: string
          key?: string | null
          position?: number
          search_tsv?: unknown
          status?: string
          tags?: string[]
          updated_at?: string
          updated_by?: string | null
          verified_at?: string | null
          verified_by?: string | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "kb_sections_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "kb_documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_sections_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_sections_verified_by_fkey"
            columns: ["verified_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      learned_rules: {
        Row: {
          brand: string | null
          country: string
          decided_at: string | null
          decided_by: string | null
          evidence: NonNullable<Json>
          expires_at: string | null
          id: string
          proposed_at: string
          rule: string
          status: string
          vertical: string | null
        }
        ComputedFields: never
        Insert: {
          brand?: string | null
          country: string
          decided_at?: string | null
          decided_by?: string | null
          evidence?: NonNullable<Json>
          expires_at?: string | null
          id?: string
          proposed_at?: string
          rule: string
          status?: string
          vertical?: string | null
        }
        Update: {
          brand?: string | null
          country?: string
          decided_at?: string | null
          decided_by?: string | null
          evidence?: NonNullable<Json>
          expires_at?: string | null
          id?: string
          proposed_at?: string
          rule?: string
          status?: string
          vertical?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "learned_rules_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "learned_rules_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "learned_rules_decided_by_fkey"
            columns: ["decided_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      media: {
        Row: {
          bytes: number | null
          conversation_id: string
          country: string
          created_at: string
          duration_s: number | null
          id: string
          kind: string | null
          message_id: string | null
          mime: string | null
          purge_after: string | null
          source: string | null
          storage_path: string | null
          stt_confidence: number | null
          stt_error: string | null
          stt_model: string | null
          stt_ms: number | null
          stt_status: string | null
          transcript: string | null
          transcript_lang: string | null
        }
        ComputedFields: never
        Insert: {
          bytes?: number | null
          conversation_id: string
          country: string
          created_at?: string
          duration_s?: number | null
          id?: string
          kind?: string | null
          message_id?: string | null
          mime?: string | null
          purge_after?: string | null
          source?: string | null
          storage_path?: string | null
          stt_confidence?: number | null
          stt_error?: string | null
          stt_model?: string | null
          stt_ms?: number | null
          stt_status?: string | null
          transcript?: string | null
          transcript_lang?: string | null
        }
        Update: {
          bytes?: number | null
          conversation_id?: string
          country?: string
          created_at?: string
          duration_s?: number | null
          id?: string
          kind?: string | null
          message_id?: string | null
          mime?: string | null
          purge_after?: string | null
          source?: string | null
          storage_path?: string | null
          stt_confidence?: number | null
          stt_error?: string | null
          stt_model?: string | null
          stt_ms?: number | null
          stt_status?: string | null
          transcript?: string | null
          transcript_lang?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "media_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "media_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      memberships: {
        Row: {
          active: boolean
          brands: string[] | null
          country: string | null
          created_at: string
          id: string
          labels: string[] | null
          max_concurrent: number
          role: string
          role_id: string | null
          updated_at: string
          user_id: string
          verticals: string[] | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          brands?: string[] | null
          country?: string | null
          created_at?: string
          id?: string
          labels?: string[] | null
          max_concurrent?: number
          role: string
          role_id?: string | null
          updated_at?: string
          user_id: string
          verticals?: string[] | null
        }
        Update: {
          active?: boolean
          brands?: string[] | null
          country?: string | null
          created_at?: string
          id?: string
          labels?: string[] | null
          max_concurrent?: number
          role?: string
          role_id?: string | null
          updated_at?: string
          user_id?: string
          verticals?: string[] | null
        }
        Relationships: [
          {
            foreignKeyName: "memberships_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "memberships_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "memberships_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      messages: {
        Row: {
          ai_run_id: string | null
          author_id: string | null
          author_type: string
          body: string | null
          campaign_recipient_id: string | null
          channel_kind: string | null
          client_msg_id: string | null
          conversation_id: string
          country: string
          created_at: string
          delivery_status: string | null
          direction: string
          external_id: string | null
          id: string
          is_private: boolean
          kind: string
          payload: Json | null
        }
        ComputedFields: never
        Insert: {
          ai_run_id?: string | null
          author_id?: string | null
          author_type: string
          body?: string | null
          campaign_recipient_id?: string | null
          channel_kind?: string | null
          client_msg_id?: string | null
          conversation_id: string
          country: string
          created_at?: string
          delivery_status?: string | null
          direction: string
          external_id?: string | null
          id?: string
          is_private?: boolean
          kind?: string
          payload?: Json | null
        }
        Update: {
          ai_run_id?: string | null
          author_id?: string | null
          author_type?: string
          body?: string | null
          campaign_recipient_id?: string | null
          channel_kind?: string | null
          client_msg_id?: string | null
          conversation_id?: string
          country?: string
          created_at?: string
          delivery_status?: string | null
          direction?: string
          external_id?: string | null
          id?: string
          is_private?: boolean
          kind?: string
          payload?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "messages_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "messages_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      order_cashea_map: {
        Row: {
          cashea_order_id: number | null
          checked_at: string
          odoo_state: string | null
          ref: string
        }
        ComputedFields: never
        Insert: {
          cashea_order_id?: number | null
          checked_at?: string
          odoo_state?: string | null
          ref: string
        }
        Update: {
          cashea_order_id?: number | null
          checked_at?: string
          odoo_state?: string | null
          ref?: string
        }
        Relationships: []
      }
      order_lookups: {
        Row: {
          connection_id: string | null
          conversation_id: string | null
          country: string
          created_at: string
          found: boolean | null
          id: string
          identity_level: number
          query: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          connection_id?: string | null
          conversation_id?: string | null
          country: string
          created_at?: string
          found?: boolean | null
          id?: string
          identity_level?: number
          query?: NonNullable<Json>
        }
        Update: {
          connection_id?: string | null
          conversation_id?: string | null
          country?: string
          created_at?: string
          found?: boolean | null
          id?: string
          identity_level?: number
          query?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "order_lookups_connection_id_fkey"
            columns: ["connection_id"]
            isOneToOne: false
            referencedRelation: "commerce_connections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_lookups_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_lookups_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      order_notifications: {
        Row: {
          attempts: number
          brand: string | null
          contact_id: string | null
          conversation_id: string | null
          cost_usd: number | null
          country: string
          created_at: string
          delivered_at: string | null
          dispatch_id: number | null
          error: string | null
          error_code: number | null
          kind: string
          message_id: string | null
          next_attempt_at: string | null
          odoo_name: string | null
          order_key: string
          order_number: string | null
          phone_e164: string | null
          read_at: string | null
          replied_at: string | null
          sent_at: string | null
          skip_reason: string | null
          status: string
          template_id: string | null
          variables: NonNullable<Json>
          wamid: string | null
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          brand?: string | null
          contact_id?: string | null
          conversation_id?: string | null
          cost_usd?: number | null
          country: string
          created_at?: string
          delivered_at?: string | null
          dispatch_id?: number | null
          error?: string | null
          error_code?: number | null
          kind?: string
          message_id?: string | null
          next_attempt_at?: string | null
          odoo_name?: string | null
          order_key: string
          order_number?: string | null
          phone_e164?: string | null
          read_at?: string | null
          replied_at?: string | null
          sent_at?: string | null
          skip_reason?: string | null
          status?: string
          template_id?: string | null
          variables?: NonNullable<Json>
          wamid?: string | null
        }
        Update: {
          attempts?: number
          brand?: string | null
          contact_id?: string | null
          conversation_id?: string | null
          cost_usd?: number | null
          country?: string
          created_at?: string
          delivered_at?: string | null
          dispatch_id?: number | null
          error?: string | null
          error_code?: number | null
          kind?: string
          message_id?: string | null
          next_attempt_at?: string | null
          odoo_name?: string | null
          order_key?: string
          order_number?: string | null
          phone_e164?: string | null
          read_at?: string | null
          replied_at?: string | null
          sent_at?: string | null
          skip_reason?: string | null
          status?: string
          template_id?: string | null
          variables?: NonNullable<Json>
          wamid?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "order_notifications_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_notifications_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_notifications_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "order_notifications_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "wa_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      order_notify_settings: {
        Row: {
          agencies: string[]
          country: string
          daily_cap: number
          enabled: boolean
          received_enabled: boolean
          received_start_at: string
          received_templates: NonNullable<Json>
          start_at: string
          templates: NonNullable<Json>
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          agencies?: string[]
          country: string
          daily_cap?: number
          enabled?: boolean
          received_enabled?: boolean
          received_start_at?: string
          received_templates?: NonNullable<Json>
          start_at?: string
          templates?: NonNullable<Json>
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          agencies?: string[]
          country?: string
          daily_cap?: number
          enabled?: boolean
          received_enabled?: boolean
          received_start_at?: string
          received_templates?: NonNullable<Json>
          start_at?: string
          templates?: NonNullable<Json>
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "order_notify_settings_country_fkey"
            columns: ["country"]
            isOneToOne: true
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "order_notify_settings_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      order_queue: {
        Row: {
          agency: string | null
          amount: number | null
          brand: string | null
          cashea_delivery: string | null
          cashea_order_id: number | null
          cashea_ref: string | null
          cashea_status: string | null
          channel: string
          client_ref: string | null
          country: string
          currency: string | null
          customer_name: string | null
          customer_vat: string | null
          delivery_address: string | null
          dispatch_date: string | null
          dispatch_id: number | null
          dispatch_name: string | null
          email: string | null
          followups: number
          key: string
          label_at: string | null
          odoo_delivery: string | null
          odoo_id: number | null
          odoo_name: string | null
          odoo_state: string | null
          odoo_write_at: string | null
          ordered_at: string | null
          paid: boolean | null
          phone: string | null
          phone_e164: string | null
          shipped: boolean
          shop_financial_status: string | null
          shop_gateways: string[] | null
          source: string | null
          stage: string
          stage_since: string
          synced_at: string
          tracking_code: string | null
          tracking_status: string | null
          urgent: boolean
          wms_state: string | null
        }
        ComputedFields: never
        Insert: {
          agency?: string | null
          amount?: number | null
          brand?: string | null
          cashea_delivery?: string | null
          cashea_order_id?: number | null
          cashea_ref?: string | null
          cashea_status?: string | null
          channel?: string
          client_ref?: string | null
          country?: string
          currency?: string | null
          customer_name?: string | null
          customer_vat?: string | null
          delivery_address?: string | null
          dispatch_date?: string | null
          dispatch_id?: number | null
          dispatch_name?: string | null
          email?: string | null
          followups?: number
          key: string
          label_at?: string | null
          odoo_delivery?: string | null
          odoo_id?: number | null
          odoo_name?: string | null
          odoo_state?: string | null
          odoo_write_at?: string | null
          ordered_at?: string | null
          paid?: boolean | null
          phone?: string | null
          phone_e164?: string | null
          shipped?: boolean
          shop_financial_status?: string | null
          shop_gateways?: string[] | null
          source?: string | null
          stage?: string
          stage_since?: string
          synced_at?: string
          tracking_code?: string | null
          tracking_status?: string | null
          urgent?: boolean
          wms_state?: string | null
        }
        Update: {
          agency?: string | null
          amount?: number | null
          brand?: string | null
          cashea_delivery?: string | null
          cashea_order_id?: number | null
          cashea_ref?: string | null
          cashea_status?: string | null
          channel?: string
          client_ref?: string | null
          country?: string
          currency?: string | null
          customer_name?: string | null
          customer_vat?: string | null
          delivery_address?: string | null
          dispatch_date?: string | null
          dispatch_id?: number | null
          dispatch_name?: string | null
          email?: string | null
          followups?: number
          key?: string
          label_at?: string | null
          odoo_delivery?: string | null
          odoo_id?: number | null
          odoo_name?: string | null
          odoo_state?: string | null
          odoo_write_at?: string | null
          ordered_at?: string | null
          paid?: boolean | null
          phone?: string | null
          phone_e164?: string | null
          shipped?: boolean
          shop_financial_status?: string | null
          shop_gateways?: string[] | null
          source?: string | null
          stage?: string
          stage_since?: string
          synced_at?: string
          tracking_code?: string | null
          tracking_status?: string | null
          urgent?: boolean
          wms_state?: string | null
        }
        Relationships: []
      }
      order_queue_lines: {
        Row: {
          country: string
          lines: NonNullable<Json>
          odoo_id: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          country?: string
          lines?: NonNullable<Json>
          odoo_id: number
          updated_at?: string
        }
        Update: {
          country?: string
          lines?: NonNullable<Json>
          odoo_id?: number
          updated_at?: string
        }
        Relationships: []
      }
      order_queue_meta: {
        Row: {
          backfill_until: string | null
          changed: number
          country: string
          cursor: NonNullable<Json>
          last_error: string | null
          running_until: string | null
          synced_at: string | null
        }
        ComputedFields: never
        Insert: {
          backfill_until?: string | null
          changed?: number
          country: string
          cursor?: NonNullable<Json>
          last_error?: string | null
          running_until?: string | null
          synced_at?: string | null
        }
        Update: {
          backfill_until?: string | null
          changed?: number
          country?: string
          cursor?: NonNullable<Json>
          last_error?: string | null
          running_until?: string | null
          synced_at?: string | null
        }
        Relationships: []
      }
      pipeline_stages: {
        Row: {
          active: boolean
          color: string | null
          created_at: string
          id: string
          key: string
          kind: string
          name: string
          pipeline_id: string
          position: number
          sla_minutes: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          color?: string | null
          created_at?: string
          id?: string
          key: string
          kind?: string
          name: string
          pipeline_id: string
          position: number
          sla_minutes?: number | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          color?: string | null
          created_at?: string
          id?: string
          key?: string
          kind?: string
          name?: string
          pipeline_id?: string
          position?: number
          sla_minutes?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "pipeline_stages_pipeline_id_fkey"
            columns: ["pipeline_id"]
            isOneToOne: false
            referencedRelation: "pipelines"
            referencedColumns: ["id"]
          },
        ]
      }
      pipelines: {
        Row: {
          active: boolean
          country: string
          created_at: string
          id: string
          name: string
          updated_at: string
          version: number
          vertical: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          country: string
          created_at?: string
          id?: string
          name: string
          updated_at?: string
          version?: number
          vertical: string
        }
        Update: {
          active?: boolean
          country?: string
          created_at?: string
          id?: string
          name?: string
          updated_at?: string
          version?: number
          vertical?: string
        }
        Relationships: [
          {
            foreignKeyName: "pipelines_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      presence_slots: {
        Row: {
          slot: string
          status: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          slot: string
          status: string
          user_id: string
        }
        Update: {
          slot?: string
          status?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "presence_slots_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          active: boolean
          avatar_url: string | null
          created_at: string
          email: string | null
          full_name: string | null
          id: string
          is_platform_admin: boolean
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          avatar_url?: string | null
          created_at?: string
          email?: string | null
          full_name?: string | null
          id: string
          is_platform_admin?: boolean
          updated_at?: string
        }
        Update: {
          active?: boolean
          avatar_url?: string | null
          created_at?: string
          email?: string | null
          full_name?: string | null
          id?: string
          is_platform_admin?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      queue_members: {
        Row: {
          active: boolean
          created_at: string
          id: string
          last_assigned_at: string | null
          queue_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          last_assigned_at?: string | null
          queue_id: string
          user_id: string
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          last_assigned_at?: string | null
          queue_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "queue_members_queue_id_fkey"
            columns: ["queue_id"]
            isOneToOne: false
            referencedRelation: "queues"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queue_members_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      queues: {
        Row: {
          active: boolean
          brand: string | null
          channel_kind: string | null
          country: string
          created_at: string
          id: string
          name: string
          sla_first_reply_min: number | null
          updated_at: string
          vertical: string | null
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          brand?: string | null
          channel_kind?: string | null
          country: string
          created_at?: string
          id?: string
          name: string
          sla_first_reply_min?: number | null
          updated_at?: string
          vertical?: string | null
        }
        Update: {
          active?: boolean
          brand?: string | null
          channel_kind?: string | null
          country?: string
          created_at?: string
          id?: string
          name?: string
          sla_first_reply_min?: number | null
          updated_at?: string
          vertical?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "queues_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "queues_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      quick_replies: {
        Row: {
          active: boolean
          body: string
          brand: string | null
          country: string
          created_at: string
          created_by: string | null
          id: string
          last_used_at: string | null
          shortcut: string
          title: string
          updated_at: string
          updated_by: string | null
          uses: number
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          body: string
          brand?: string | null
          country: string
          created_at?: string
          created_by?: string | null
          id?: string
          last_used_at?: string | null
          shortcut: string
          title: string
          updated_at?: string
          updated_by?: string | null
          uses?: number
        }
        Update: {
          active?: boolean
          body?: string
          brand?: string | null
          country?: string
          created_at?: string
          created_by?: string | null
          id?: string
          last_used_at?: string | null
          shortcut?: string
          title?: string
          updated_at?: string
          updated_by?: string | null
          uses?: number
        }
        Relationships: [
          {
            foreignKeyName: "quick_replies_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "quick_replies_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "quick_replies_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quick_replies_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      roles: {
        Row: {
          base_role: string
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          is_system: boolean
          key: string | null
          name: string
          permissions: NonNullable<Json>
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          base_role?: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_system?: boolean
          key?: string | null
          name: string
          permissions?: NonNullable<Json>
          updated_at?: string
        }
        Update: {
          base_role?: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_system?: boolean
          key?: string | null
          name?: string
          permissions?: NonNullable<Json>
          updated_at?: string
        }
        Relationships: []
      }
      settings: {
        Row: {
          key: string
          updated_at: string
          value: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          key: string
          updated_at?: string
          value?: NonNullable<Json>
        }
        Update: {
          key?: string
          updated_at?: string
          value?: NonNullable<Json>
        }
        Relationships: []
      }
      shifts: {
        Row: {
          created_at: string
          end_time: string
          id: string
          start_time: string
          user_id: string
          weekday: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          end_time: string
          id?: string
          start_time: string
          user_id: string
          weekday: number
        }
        Update: {
          created_at?: string
          end_time?: string
          id?: string
          start_time?: string
          user_id?: string
          weekday?: number
        }
        Relationships: [
          {
            foreignKeyName: "shifts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      shopify_order_refs: {
        Row: {
          brand: string
          cashea_order_id: number | null
          country: string
          financial_status: string | null
          gateways: string[] | null
          name: string
          shop_created_at: string | null
          shop_updated_at: string | null
          synced_at: string
        }
        ComputedFields: never
        Insert: {
          brand: string
          cashea_order_id?: number | null
          country?: string
          financial_status?: string | null
          gateways?: string[] | null
          name: string
          shop_created_at?: string | null
          shop_updated_at?: string | null
          synced_at?: string
        }
        Update: {
          brand?: string
          cashea_order_id?: number | null
          country?: string
          financial_status?: string | null
          gateways?: string[] | null
          name?: string
          shop_created_at?: string | null
          shop_updated_at?: string | null
          synced_at?: string
        }
        Relationships: []
      }
      stage_events: {
        Row: {
          actor: string
          actor_id: string | null
          conversation_id: string
          country: string
          created_at: string
          from_key: string | null
          from_stage: string | null
          id: string
          reason: string | null
          to_key: string | null
          to_stage: string
        }
        ComputedFields: never
        Insert: {
          actor: string
          actor_id?: string | null
          conversation_id: string
          country: string
          created_at?: string
          from_key?: string | null
          from_stage?: string | null
          id?: string
          reason?: string | null
          to_key?: string | null
          to_stage: string
        }
        Update: {
          actor?: string
          actor_id?: string | null
          conversation_id?: string
          country?: string
          created_at?: string
          from_key?: string | null
          from_stage?: string | null
          id?: string
          reason?: string | null
          to_key?: string | null
          to_stage?: string
        }
        Relationships: [
          {
            foreignKeyName: "stage_events_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stage_events_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      tool_calls: {
        Row: {
          ai_run_id: string | null
          args: Json | null
          conversation_id: string | null
          country: string
          created_at: string
          id: string
          latency_ms: number | null
          ok: boolean | null
          result_summary: string | null
          tool: string
        }
        ComputedFields: never
        Insert: {
          ai_run_id?: string | null
          args?: Json | null
          conversation_id?: string | null
          country: string
          created_at?: string
          id?: string
          latency_ms?: number | null
          ok?: boolean | null
          result_summary?: string | null
          tool: string
        }
        Update: {
          ai_run_id?: string | null
          args?: Json | null
          conversation_id?: string | null
          country?: string
          created_at?: string
          id?: string
          latency_ms?: number | null
          ok?: boolean | null
          result_summary?: string | null
          tool?: string
        }
        Relationships: [
          {
            foreignKeyName: "tool_calls_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tool_calls_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      tutorial_videos: {
        Row: {
          created_at: string
          description: string | null
          duration_s: number | null
          file_path: string
          id: string
          module: string
          position: number
          poster_path: string | null
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          description?: string | null
          duration_s?: number | null
          file_path: string
          id?: string
          module: string
          position?: number
          poster_path?: string | null
          title: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          description?: string | null
          duration_s?: number | null
          file_path?: string
          id?: string
          module?: string
          position?: number
          poster_path?: string | null
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      user_invitations: {
        Row: {
          accepted_at: string | null
          attempts: number
          country: string | null
          created_at: string
          email: string
          error: string | null
          full_name: string | null
          id: string
          invited_by: string | null
          link_issued_at: string | null
          link_type: string
          max_concurrent: number
          queues: string[]
          resend_id: string | null
          role: string
          sent_at: string | null
          status: string
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          accepted_at?: string | null
          attempts?: number
          country?: string | null
          created_at?: string
          email: string
          error?: string | null
          full_name?: string | null
          id?: string
          invited_by?: string | null
          link_issued_at?: string | null
          link_type?: string
          max_concurrent?: number
          queues?: string[]
          resend_id?: string | null
          role: string
          sent_at?: string | null
          status?: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          accepted_at?: string | null
          attempts?: number
          country?: string | null
          created_at?: string
          email?: string
          error?: string | null
          full_name?: string | null
          id?: string
          invited_by?: string | null
          link_issued_at?: string | null
          link_type?: string
          max_concurrent?: number
          queues?: string[]
          resend_id?: string | null
          role?: string
          sent_at?: string | null
          status?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "user_invitations_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "user_invitations_invited_by_fkey"
            columns: ["invited_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_invitations_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_presence: {
        Row: {
          last_seen_at: string
          status: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          last_seen_at?: string
          status?: string
          user_id: string
        }
        Update: {
          last_seen_at?: string
          status?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_presence_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      wa_template_events: {
        Row: {
          created_at: string
          id: string
          kind: string
          payload: NonNullable<Json>
          template_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          kind: string
          payload?: NonNullable<Json>
          template_id: string
        }
        Update: {
          created_at?: string
          id?: string
          kind?: string
          payload?: NonNullable<Json>
          template_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "wa_template_events_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "wa_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      wa_templates: {
        Row: {
          auth_options: Json | null
          body_examples: Json | null
          body_text: string
          brand: string | null
          buttons: NonNullable<Json>
          cards: Json | null
          category: string
          category_current: string | null
          channel_account_id: string
          components: Json | null
          copied_from_id: string | null
          country: string
          created_at: string
          created_by: string | null
          decided_at: string | null
          footer_text: string | null
          header_example: Json | null
          header_format: string
          header_media_handle: string | null
          header_media_path: string | null
          header_text: string | null
          id: string
          language: string
          last_edited_at: string | null
          last_synced_at: string | null
          lto: Json | null
          meta_template_id: string | null
          name: string
          parameter_format: string
          pause_count: number
          quality_rating: string | null
          reason_info: string | null
          recommendation_info: string | null
          rejected_reason: string | null
          status: string
          sub_category: string | null
          submitted_at: string | null
          template_type: string
          ttl_seconds: number | null
          updated_at: string
          var_bindings: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          auth_options?: Json | null
          body_examples?: Json | null
          body_text: string
          brand?: string | null
          buttons?: NonNullable<Json>
          cards?: Json | null
          category: string
          category_current?: string | null
          channel_account_id: string
          components?: Json | null
          copied_from_id?: string | null
          country: string
          created_at?: string
          created_by?: string | null
          decided_at?: string | null
          footer_text?: string | null
          header_example?: Json | null
          header_format?: string
          header_media_handle?: string | null
          header_media_path?: string | null
          header_text?: string | null
          id?: string
          language?: string
          last_edited_at?: string | null
          last_synced_at?: string | null
          lto?: Json | null
          meta_template_id?: string | null
          name: string
          parameter_format?: string
          pause_count?: number
          quality_rating?: string | null
          reason_info?: string | null
          recommendation_info?: string | null
          rejected_reason?: string | null
          status?: string
          sub_category?: string | null
          submitted_at?: string | null
          template_type?: string
          ttl_seconds?: number | null
          updated_at?: string
          var_bindings?: NonNullable<Json>
        }
        Update: {
          auth_options?: Json | null
          body_examples?: Json | null
          body_text?: string
          brand?: string | null
          buttons?: NonNullable<Json>
          cards?: Json | null
          category?: string
          category_current?: string | null
          channel_account_id?: string
          components?: Json | null
          copied_from_id?: string | null
          country?: string
          created_at?: string
          created_by?: string | null
          decided_at?: string | null
          footer_text?: string | null
          header_example?: Json | null
          header_format?: string
          header_media_handle?: string | null
          header_media_path?: string | null
          header_text?: string | null
          id?: string
          language?: string
          last_edited_at?: string | null
          last_synced_at?: string | null
          lto?: Json | null
          meta_template_id?: string | null
          name?: string
          parameter_format?: string
          pause_count?: number
          quality_rating?: string | null
          reason_info?: string | null
          recommendation_info?: string | null
          rejected_reason?: string | null
          status?: string
          sub_category?: string | null
          submitted_at?: string | null
          template_type?: string
          ttl_seconds?: number | null
          updated_at?: string
          var_bindings?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "wa_templates_brand_fkey"
            columns: ["brand"]
            isOneToOne: false
            referencedRelation: "brands"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "wa_templates_channel_account_id_fkey"
            columns: ["channel_account_id"]
            isOneToOne: false
            referencedRelation: "channel_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wa_templates_copied_from_id_fkey"
            columns: ["copied_from_id"]
            isOneToOne: false
            referencedRelation: "wa_templates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "wa_templates_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "wa_templates_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      warehouse_odoo_snapshots: {
        Row: {
          data: NonNullable<Json>
          model: string
          res_id: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          data: NonNullable<Json>
          model: string
          res_id: number
          updated_at?: string
        }
        Update: {
          data?: NonNullable<Json>
          model?: string
          res_id?: number
          updated_at?: string
        }
        Relationships: []
      }
      warehouse_request_events: {
        Row: {
          author_id: string | null
          body: string | null
          created_at: string
          from_status: string | null
          id: string
          kind: string
          request_id: string
          to_status: string | null
        }
        ComputedFields: never
        Insert: {
          author_id?: string | null
          body?: string | null
          created_at?: string
          from_status?: string | null
          id?: string
          kind: string
          request_id: string
          to_status?: string | null
        }
        Update: {
          author_id?: string | null
          body?: string | null
          created_at?: string
          from_status?: string | null
          id?: string
          kind?: string
          request_id?: string
          to_status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "warehouse_request_events_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_request_events_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "warehouse_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      warehouse_requests: {
        Row: {
          brand: string | null
          changes: NonNullable<Json>
          conversation_id: string | null
          country: string
          created_at: string
          created_by: string | null
          detail: string | null
          direction: string
          id: string
          kind: string
          notes: NonNullable<Json>
          number: number
          odoo_author: string | null
          odoo_message_ids: number[]
          odoo_model: string | null
          odoo_order_id: number | null
          odoo_res_id: number | null
          order_ref: string | null
          source: string
          status: string
          status_at: string | null
          status_by: string | null
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          brand?: string | null
          changes?: NonNullable<Json>
          conversation_id?: string | null
          country: string
          created_at?: string
          created_by?: string | null
          detail?: string | null
          direction?: string
          id?: string
          kind?: string
          notes?: NonNullable<Json>
          number?: never
          odoo_author?: string | null
          odoo_message_ids?: number[]
          odoo_model?: string | null
          odoo_order_id?: number | null
          odoo_res_id?: number | null
          order_ref?: string | null
          source: string
          status?: string
          status_at?: string | null
          status_by?: string | null
          title: string
          updated_at?: string
        }
        Update: {
          brand?: string | null
          changes?: NonNullable<Json>
          conversation_id?: string | null
          country?: string
          created_at?: string
          created_by?: string | null
          detail?: string | null
          direction?: string
          id?: string
          kind?: string
          notes?: NonNullable<Json>
          number?: never
          odoo_author?: string | null
          odoo_message_ids?: number[]
          odoo_model?: string | null
          odoo_order_id?: number | null
          odoo_res_id?: number | null
          order_ref?: string | null
          source?: string
          status?: string
          status_at?: string | null
          status_by?: string | null
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "warehouse_requests_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_requests_country_fkey"
            columns: ["country"]
            isOneToOne: false
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "warehouse_requests_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "warehouse_requests_status_by_fkey"
            columns: ["status_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      warehouse_settings: {
        Row: {
          country: string
          last_message_id: number | null
          merge_minutes: number
          odoo_enabled: boolean
          odoo_models: string[]
          odoo_users: NonNullable<Json>
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          country: string
          last_message_id?: number | null
          merge_minutes?: number
          odoo_enabled?: boolean
          odoo_models?: string[]
          odoo_users?: NonNullable<Json>
          updated_at?: string
        }
        Update: {
          country?: string
          last_message_id?: number | null
          merge_minutes?: number
          odoo_enabled?: boolean
          odoo_models?: string[]
          odoo_users?: NonNullable<Json>
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "warehouse_settings_country_fkey"
            columns: ["country"]
            isOneToOne: true
            referencedRelation: "countries"
            referencedColumns: ["code"]
          },
        ]
      }
      watchdog_audits: {
        Row: {
          audited_at: string
          audited_through: string
          conversation_id: string
          cost_usd: number
          model: string | null
          result: NonNullable<Json>
          signals: string[]
          status: string
        }
        ComputedFields: never
        Insert: {
          audited_at?: string
          audited_through: string
          conversation_id: string
          cost_usd?: number
          model?: string | null
          result?: NonNullable<Json>
          signals?: string[]
          status: string
        }
        Update: {
          audited_at?: string
          audited_through?: string
          conversation_id?: string
          cost_usd?: number
          model?: string | null
          result?: NonNullable<Json>
          signals?: string[]
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "watchdog_audits_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: true
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      watchdog_events: {
        Row: {
          action: string
          anchor_at: string
          conversation_id: string
          country: string
          created_at: string
          detail: NonNullable<Json>
          id: string
          kind: string
          resolution: string | null
          resolved_at: string | null
          resolved_by: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          anchor_at: string
          conversation_id: string
          country: string
          created_at?: string
          detail?: NonNullable<Json>
          id?: string
          kind: string
          resolution?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
        }
        Update: {
          action?: string
          anchor_at?: string
          conversation_id?: string
          country?: string
          created_at?: string
          detail?: NonNullable<Json>
          id?: string
          kind?: string
          resolution?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "watchdog_events_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      webchat_sessions: {
        Row: {
          chat_link_id: string
          contact_id: string | null
          conversation_id: string | null
          created_at: string
          id: string
          last_seen_at: string
          token_hash: string
          user_agent: string | null
        }
        ComputedFields: never
        Insert: {
          chat_link_id: string
          contact_id?: string | null
          conversation_id?: string | null
          created_at?: string
          id?: string
          last_seen_at?: string
          token_hash: string
          user_agent?: string | null
        }
        Update: {
          chat_link_id?: string
          contact_id?: string | null
          conversation_id?: string | null
          created_at?: string
          id?: string
          last_seen_at?: string
          token_hash?: string
          user_agent?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "webchat_sessions_chat_link_id_fkey"
            columns: ["chat_link_id"]
            isOneToOne: false
            referencedRelation: "chat_links"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "webchat_sessions_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "webchat_sessions_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      admin_ai_usage: {
        Args: { p_brand: string; p_country: string; p_days: number }
        Returns: Json
      }
      admin_alert_settings: { Args: { p_country: string }; Returns: Json }
      admin_alert_settings_set: {
        Args: { p_country: string; p_values: Json }
        Returns: undefined
      }
      admin_alerts: { Args: { p_country: string }; Returns: Json }
      admin_analytics: {
        Args: {
          p_brand: string
          p_country: string
          p_from: string
          p_to: string
        }
        Returns: Json
      }
      admin_assign_queued: { Args: { p_country: string }; Returns: number }
      admin_delete_contacts: {
        Args: { p_contact_ids: string[] }
        Returns: Json
      }
      admin_directory: {
        Args: { p_country: string }
        Returns: {
          avatar_url: string
          full_name: string
          user_id: string
        }[]
      }
      admin_inbox_counts: {
        Args: {
          p_assignee?: string
          p_brand?: string
          p_channel?: string
          p_country: string
          p_label?: string
          p_stage_id?: string
          p_vertical?: string
        }
        Returns: {
          ai: number
          all: number
          mine: number
          unassigned: number
          waiting: number
        }[]
      }
      admin_kb_gaps: {
        Args: {
          p_brand: string
          p_country: string
          p_from: string
          p_limit?: number
          p_to: string
        }
        Returns: Json
      }
      admin_lost_reasons: {
        Args: {
          p_brand: string
          p_country: string
          p_from: string
          p_to: string
          p_vertical: string
        }
        Returns: {
          n: number
          reason: string
        }[]
      }
      admin_release_user: {
        Args: { p_country: string; p_user_id: string }
        Returns: Json
      }
      admin_round_robin: {
        Args: { p_country: string }
        Returns: {
          absent: boolean
          eligible: boolean
          email: string
          full_name: string
          has_shifts: boolean
          in_shift: boolean
          last_assigned_at: string
          last_seen_at: string
          max_concurrent: number
          next_pos: number
          online: boolean
          open_count: number
          queues_active: number
          queues_total: number
          reason: string
          role: string
          rr_active: boolean
          user_id: string
        }[]
      }
      admin_round_robin_queues: {
        Args: { p_country: string }
        Returns: {
          brand: string
          eligible: number
          free_slots: number
          member_ids: string[]
          members: number
          members_online: number
          name: string
          next_names: string[]
          oldest_wait_at: string
          queue_id: string
          vertical: string
          waiting: number
        }[]
      }
      admin_set_round_robin: {
        Args: { p_active: boolean; p_country: string; p_user_id: string }
        Returns: number
      }
      admin_stage_counts: {
        Args: {
          p_brand?: string
          p_country: string
          p_label?: string
          p_owner?: string
          p_vertical?: string
        }
        Returns: {
          ai_count: number
          oldest_entered_at: string
          open_count: number
          stage_id: string
          waiting_count: number
        }[]
      }
      admin_stage_funnel: {
        Args: {
          p_brand: string
          p_country: string
          p_from: string
          p_to: string
          p_vertical: string
        }
        Returns: {
          kind: string
          position: number
          reached: number
          reached_by_ai: number
          reached_by_rule: number
          reached_by_user: number
          stage_id: string
          stage_key: string
          stage_name: string
        }[]
      }
      admin_team_breakdown: { Args: { p_country: string }; Returns: Json }
      admin_team_load: {
        Args: { p_country: string }
        Returns: {
          open_count: number
          user_id: string
        }[]
      }
      admin_team_settings_set: {
        Args: { p_key: string; p_minutes: number }
        Returns: undefined
      }
      asistente_columnas_ocultas: {
        Args: Record<PropertyKey, never>
        Returns: {
          columna: string
          tabla: string
        }[]
      }
      asistente_consultar: {
        Args: { p_limite?: number; p_sql: string }
        Returns: Json
      }
      asistente_esquema: { Args: { p_tablas?: string[] }; Returns: Json }
      asistente_puede: { Args: Record<PropertyKey, never>; Returns: boolean }
      asistente_revisar_consulta: {
        Args: { p_envuelta: string; p_original: string }
        Returns: undefined
      }
      assign_conversation: {
        Args: { p_conversation_id: string; p_reason?: string }
        Returns: string
      }
      audience_preview: {
        Args: { p_brand: string; p_country: string; p_definition: Json }
        Returns: Json
      }
      business_hours_info: {
        Args: { p_at?: string; p_brand?: string; p_country: string }
        Returns: Json
      }
      business_hours_rows: {
        Args: { p_brand: string; p_country: string }
        Returns: {
          brand: string | null
          close_time: string
          country: string
          created_at: string
          id: string
          open_time: string
          weekday: number
        }[]
        SetofOptions: {
          from: "*"
          to: "business_hours"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      campaign_approve: { Args: { p_id: string }; Returns: Json }
      campaign_save: { Args: { p: Json }; Returns: string }
      campaign_set_status: {
        Args: { p_action: string; p_id: string; p_reason?: string }
        Returns: undefined
      }
      campaign_stats: { Args: { p_id: string }; Returns: Json }
      campaign_submit: { Args: { p_id: string }; Returns: undefined }
      cards_cashea: {
        Args: { p_ids: string[] }
        Returns: {
          cancellation_origin: string
          conversation_id: string
          delivery_status: string
          odoo_ref: string
          odoo_state: string
          order_id: number
          orders: number
          status: string
          synced_at: string
        }[]
      }
      cashea_map_pending: { Args: { p_limit?: number }; Returns: string[] }
      close_conversation: {
        Args: {
          p_conversation_id: string
          p_reason?: string
          p_stage_key?: string
        }
        Returns: Json
      }
      contact_private: { Args: { p_contact_id: string }; Returns: Json }
      conversation_change_brand: {
        Args: { p_brand: string; p_conversation_id: string }
        Returns: undefined
      }
      conversation_transfer_targets: {
        Args: { p_conversation_id: string }
        Returns: {
          absent: boolean
          full_name: string
          is_current: boolean
          online: boolean
          open_count: number
          role: string
          user_id: string
        }[]
      }
      conversation_use_channel: {
        Args: { p_channel_kind: string; p_conversation_id: string }
        Returns: boolean
      }
      csat_dispatch: { Args: { p_limit?: number }; Returns: number }
      csat_get: { Args: { p_token: string }; Returns: Json }
      csat_responses: {
        Args: {
          p_brand?: string
          p_country: string
          p_days?: number
          p_include_test?: boolean
        }
        Returns: {
          answered_at: string
          assignee_name: string
          brand: string
          channel_kind: string
          close_kind: string
          comment: string
          contact_name: string
          conversation_id: string
          conversation_number: number
          handled_by: string
          id: string
          score: number
          stage_name: string
        }[]
      }
      csat_stats: {
        Args: {
          p_brand?: string
          p_country: string
          p_days?: number
          p_include_test?: boolean
        }
        Returns: Json
      }
      csat_submit: {
        Args: { p_comment: string; p_score: number; p_token: string }
        Returns: Json
      }
      current_fx_rate: { Args: { p_country?: string }; Returns: Json }
      fx_incident: {
        Args: {
          p_country: string
          p_detail: Json
          p_kind: string
          p_severity: string
        }
        Returns: string
      }
      fx_refresh: {
        Args: { p_body?: Json; p_timeout_ms?: number }
        Returns: number
      }
      fx_resolve_incidents: {
        Args: { p_country: string; p_kinds: string[] }
        Returns: number
      }
      fx_store_rate: {
        Args: {
          p_country: string
          p_rate: number
          p_source: string
          p_valid_on: string
        }
        Returns: string
      }
      idle_mark_clear: { Args: { p_user_id?: string }; Returns: number }
      integrations_overview: { Args: { p_country: string }; Returns: Json }
      is_business_open: {
        Args: { p_at?: string; p_brand?: string; p_country: string }
        Returns: boolean
      }
      kb_search: {
        Args: {
          p_brand: string
          p_country: string
          p_limit?: number
          p_query: string
          p_vertical?: string
        }
        Returns: {
          audience: string
          body_md: string
          document_id: string
          document_slug: string
          document_title: string
          heading: string
          id: string
          rank: number
          tags: string[]
          vertical: string
        }[]
      }
      link_conversation_order: {
        Args: {
          p_conversation_id: string
          p_odoo_order_id: number
          p_ref: string
          p_summary?: Json
        }
        Returns: Json
      }
      motor_ai_budget: { Args: { p_conversation_id: string }; Returns: Json }
      motor_analytics_build: {
        Args: { p_country: string; p_from: string; p_to: string }
        Returns: Json
      }
      motor_attribution_candidates: { Args: { p_days?: number }; Returns: Json }
      motor_call: {
        Args: { p_body?: Json; p_function: string; p_timeout_ms?: number }
        Returns: number
      }
      motor_campaign_claim: { Args: { p_limit?: number }; Returns: Json[] }
      motor_campaign_sent: {
        Args: {
          p_error: string
          p_error_code: number
          p_recipient: string
          p_wamid: string
        }
        Returns: undefined
      }
      motor_campaign_status: {
        Args: {
          p_billable: boolean
          p_error: string
          p_error_code: number
          p_pricing_category: string
          p_status: string
          p_ts: string
          p_wamid: string
        }
        Returns: undefined
      }
      motor_cart_change: {
        Args: {
          p_added_by: string
          p_conversation_id: string
          p_mode: string
          p_qty: number
          p_variant_gid: string
        }
        Returns: Json
      }
      motor_cart_items: { Args: { p_conversation_id: string }; Returns: Json }
      motor_cart_variant: {
        Args: { p_conversation_id: string; p_variant_gid: string }
        Returns: Json
      }
      motor_catalog_finish: {
        Args: { p_connection_id: string; p_seen: string[] }
        Returns: Json
      }
      motor_catalog_upsert: {
        Args: { p_connection_id: string; p_items: Json }
        Returns: number
      }
      motor_claim: {
        Args: {
          p_conversation_id?: string
          p_limit?: number
          p_lock_seconds?: number
        }
        Returns: {
          conversation_id: string
          due_at: string
        }[]
      }
      motor_contact_open_conversation: {
        Args: { p_brand: string; p_contact_id: string; p_country: string }
        Returns: string
      }
      motor_context: { Args: { p_conversation_id: string }; Returns: Json }
      motor_conversation_use_channel: {
        Args: {
          p_channel_kind: string
          p_conversation_id: string
          p_inbox_id: string
          p_reason?: string
        }
        Returns: boolean
      }
      motor_functions_base: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      motor_fx_rate: { Args: { p_country: string }; Returns: Json }
      motor_ingest: {
        Args: {
          p_body: string
          p_client_msg_id?: string
          p_conversation_id: string
          p_external_id?: string
          p_external_key: string
          p_kind: string
          p_payload?: Json
          p_source: string
        }
        Returns: Json
      }
      motor_link_order_auto: {
        Args: {
          p_conversation_id: string
          p_odoo_order_id: number
          p_ref: string
          p_summary: Json
        }
        Returns: boolean
      }
      motor_notice_conversation: {
        Args: { p_contact_id: string; p_inbox_id: string }
        Returns: string
      }
      motor_order_notify_candidates: {
        Args: { p_dry?: boolean; p_limit?: number }
        Returns: Json[]
      }
      motor_order_notify_claim: {
        Args: {
          p_brand: string
          p_country: string
          p_key: string
          p_kind: string
        }
        Returns: boolean
      }
      motor_order_notify_record: { Args: { p: Json }; Returns: undefined }
      motor_order_received_candidates: {
        Args: { p_dry?: boolean; p_limit?: number }
        Returns: Json[]
      }
      motor_outbox_claim: {
        Args: { p_limit?: number }
        Returns: unknown[]
        SetofOptions: {
          from: "*"
          to: "outbox"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      motor_outbox_done: {
        Args: {
          p_error?: string
          p_external_id?: string
          p_id: string
          p_ok: boolean
        }
        Returns: undefined
      }
      motor_outbox_enqueue: {
        Args: {
          p_channel_kind: string
          p_conversation_id: string
          p_message_created_at: string
          p_message_id: string
          p_payload: Json
        }
        Returns: string
      }
      motor_rate_hit: {
        Args: { p_key: string; p_max: number; p_window_s: number }
        Returns: boolean
      }
      motor_release: {
        Args: { p_conversation_id: string; p_reason?: string }
        Returns: undefined
      }
      motor_save_turn: { Args: { p: Json }; Returns: Json }
      motor_sweep: { Args: Record<PropertyKey, never>; Returns: number }
      motor_template_event: {
        Args: { p_field: string; p_meta_id: string; p_value: Json }
        Returns: undefined
      }
      motor_warehouse_cursor: {
        Args: { p_country: string; p_last: number }
        Returns: undefined
      }
      motor_warehouse_odoo_upsert: { Args: { p: Json }; Returns: Json }
      motor_warehouse_seed: { Args: { p_rows: Json }; Returns: number }
      motor_warehouse_snapshot: {
        Args: { p_model: string; p_res_id: number }
        Returns: Json
      }
      motor_warehouse_snapshot_set: {
        Args: { p_data: Json; p_model: string; p_res_id: number }
        Returns: undefined
      }
      motor_webchat_poll: {
        Args: { p_after?: string; p_limit?: number; p_token_hash: string }
        Returns: Json
      }
      motor_webchat_send: {
        Args: { p_client_msg_id: string; p_text: string; p_token_hash: string }
        Returns: Json
      }
      motor_webchat_send_media: {
        Args: {
          p_client_msg_id: string
          p_duration_s?: number
          p_kind: string
          p_storage_path: string
          p_text?: string
          p_token_hash: string
        }
        Returns: Json
      }
      motor_webchat_session: { Args: { p_token_hash: string }; Returns: Json }
      motor_webchat_start: {
        Args: {
          p_name?: string
          p_phone?: string
          p_slug: string
          p_test?: boolean
          p_token_hash: string
          p_user_agent?: string
        }
        Returns: Json
      }
      motor_webchat_use_channel: {
        Args: { p_token_hash: string }
        Returns: undefined
      }
      motor_webhook_done: {
        Args: { p_error?: string; p_id: string }
        Returns: undefined
      }
      motor_webhook_pending: {
        Args: { p_limit?: number }
        Returns: {
          body: Json
          id: string
        }[]
      }
      motor_webhook_store: {
        Args: { p_body: Json; p_source: string }
        Returns: string
      }
      move_stage: {
        Args: {
          p_actor?: string
          p_conversation_id: string
          p_reason?: string
          p_stage_key: string
          p_vertical?: string
        }
        Returns: string
      }
      my_idle_mark: { Args: Record<PropertyKey, never>; Returns: Json }
      my_permissions: { Args: { p_country: string }; Returns: Json }
      next_business_open: {
        Args: { p_at?: string; p_brand?: string; p_country: string }
        Returns: string
      }
      next_eligible: {
        Args: { p_n?: number; p_queue_id: string }
        Returns: {
          full_name: string
          last_assigned_at: string
          max_concurrent: number
          open_count: number
          pos: number
          user_id: string
        }[]
      }
      order_notify_overview: { Args: { p_country?: string }; Returns: Json }
      order_notify_set: {
        Args: { p_country: string; p_enabled: boolean }
        Returns: undefined
      }
      order_queue_apply: {
        Args: { p_dispatches: Json; p_orders: Json }
        Returns: Json
      }
      order_queue_apply_shopify: { Args: { p_rows: Json }; Returns: number }
      order_queue_find: { Args: { p_ref: string }; Returns: Json }
      order_queue_get: { Args: { p_key: string }; Returns: Json }
      order_queue_lines_missing: {
        Args: { p_country: string; p_limit?: number }
        Returns: number[]
      }
      order_queue_set_lines: { Args: { p_rows: Json }; Returns: number }
      order_queue_sync_cashea: { Args: { p_country?: string }; Returns: number }
      orders_products: {
        Args: {
          p_brand?: string
          p_channel?: string
          p_country?: string
          p_q?: string
          p_stage?: string
        }
        Returns: Json
      }
      orders_queue: {
        Args: {
          p_brand?: string
          p_channel?: string
          p_country?: string
          p_limit?: number
          p_q?: string
          p_stage?: string
        }
        Returns: {
          agency: string
          amount: number
          assignee_name: string
          brand: string
          cashea_order_id: number
          channel: string
          client_ref: string
          conversation_id: string
          conversation_number: number
          conversation_status: string
          currency: string
          customer_name: string
          customer_vat: string
          delivery_address: string
          dispatch_name: string
          email: string
          followups: number
          key: string
          label_at: string
          notice_at: string
          notice_conversation_id: string
          notice_guide: string
          notice_replied: boolean
          notice_status: string
          odoo_id: number
          odoo_name: string
          odoo_state: string
          ordered_at: string
          paid: boolean
          phone: string
          shipped: boolean
          shop_financial_status: string
          shop_gateways: string[]
          source: string
          stage: string
          stage_since: string
          synced_at: string
          tracking_code: string
          tracking_status: string
          urgent: boolean
        }[]
      }
      orders_queue_summary: {
        Args: { p_brand?: string; p_channel?: string; p_country?: string }
        Returns: {
          n: number
          oldest: string
          over_48h: number
          stage: string
        }[]
      }
      quick_reply_used: { Args: { p_id: string }; Returns: undefined }
      reassign_conversation: {
        Args: { p_conversation_id: string; p_user_id: string }
        Returns: string
      }
      reopen_conversation: {
        Args: { p_conversation_id: string }
        Returns: Json
      }
      request_contact_merge: {
        Args: { p_contact_id: string; p_note?: string; p_other_id: string }
        Returns: string
      }
      role_delete: { Args: { p_id: string }; Returns: undefined }
      role_save: {
        Args: {
          p_description: string
          p_id: string
          p_name: string
          p_permissions: Json
        }
        Returns: string
      }
      roles_list: { Args: Record<PropertyKey, never>; Returns: Json }
      search: {
        Args: { p_filters?: Json; p_limit?: number; p_q: string }
        Returns: Json
      }
      search_orders: {
        Args: { p_country?: string; p_limit?: number; p_q: string }
        Returns: Json
      }
      take_conversation: {
        Args: { p_conversation_id: string }
        Returns: string
      }
      team_popups: { Args: { p_country: string }; Returns: Json }
      unlink_conversation_order: {
        Args: { p_conversation_id: string; p_ref: string }
        Returns: Json
      }
      update_contact: {
        Args: { p_contact_id: string; p_patch: Json }
        Returns: Json
      }
      update_conversation_meta: {
        Args: { p_conversation_id: string; p_patch: Json }
        Returns: Json
      }
      wa_templates_list: { Args: { p_country?: string }; Returns: Json }
      warehouse_request_comment: {
        Args: { p_body: string; p_id: string }
        Returns: {
          author_id: string | null
          body: string | null
          created_at: string
          from_status: string | null
          id: string
          kind: string
          request_id: string
          to_status: string | null
        }
        SetofOptions: {
          from: "*"
          to: "warehouse_request_events"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      warehouse_request_counts: {
        Args: { p_country: string; p_direction?: string }
        Returns: Json
      }
      warehouse_request_create: {
        Args: {
          p_conversation_id: string
          p_detail: string
          p_kind: string
          p_order_ref?: string
        }
        Returns: {
          brand: string | null
          changes: NonNullable<Json>
          conversation_id: string | null
          country: string
          created_at: string
          created_by: string | null
          detail: string | null
          direction: string
          id: string
          kind: string
          notes: NonNullable<Json>
          number: number
          odoo_author: string | null
          odoo_message_ids: number[]
          odoo_model: string | null
          odoo_order_id: number | null
          odoo_res_id: number | null
          order_ref: string | null
          source: string
          status: string
          status_at: string | null
          status_by: string | null
          title: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "warehouse_requests"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      warehouse_request_set_status: {
        Args: { p_comment?: string; p_id: string; p_status: string }
        Returns: {
          brand: string | null
          changes: NonNullable<Json>
          conversation_id: string | null
          country: string
          created_at: string
          created_by: string | null
          detail: string | null
          direction: string
          id: string
          kind: string
          notes: NonNullable<Json>
          number: number
          odoo_author: string | null
          odoo_message_ids: number[]
          odoo_model: string | null
          odoo_order_id: number | null
          odoo_res_id: number | null
          order_ref: string | null
          source: string
          status: string
          status_at: string | null
          status_by: string | null
          title: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "warehouse_requests"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      warehouse_request_to_sales: {
        Args: { p_detail: string; p_kind: string; p_order_key: string }
        Returns: {
          brand: string | null
          changes: NonNullable<Json>
          conversation_id: string | null
          country: string
          created_at: string
          created_by: string | null
          detail: string | null
          direction: string
          id: string
          kind: string
          notes: NonNullable<Json>
          number: number
          odoo_author: string | null
          odoo_message_ids: number[]
          odoo_model: string | null
          odoo_order_id: number | null
          odoo_res_id: number | null
          order_ref: string | null
          source: string
          status: string
          status_at: string | null
          status_by: string | null
          title: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "warehouse_requests"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      watchdog_audit_candidates: {
        Args: { p_limit?: number; p_since?: string }
        Returns: {
          conversation_id: string
          last_at: string
          signals: string[]
        }[]
      }
      watchdog_resolve: { Args: { p_event_id: string }; Returns: undefined }
      watchdog_sweep: { Args: Record<PropertyKey, never>; Returns: Json }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
